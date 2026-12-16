"""Unit and boundary tests for Python step-level checkpoints, resume tokens, and run liveness."""
from __future__ import annotations

from dataclasses import replace
import io
import json
from typing import Any
import urllib.error

import pytest

from adapters.chat_consumer import (
    ApprovedChatConsumer,
    ChatStepCheckpoint,
    ChatTransportUnknown,
    run_research_chat,
)
from adapters.native_evidence_consumer import NativeEvidenceConsumer
from adapters.ports import AdapterUnavailable
from adapters.tests.test_chat_consumer import build_boundary
from adapters.vertex_run_recorder import RecorderError, VertexRunRecorder
from agents.steering import InMemorySteeringBus
from agents.types import AgentFault, Budget, OrchestratorCheckpoint, Usage
from tests.test_quant_agents_safety import (
    Admission,
    Clock,
    Model,
    request as orch_request,
    response as orch_response,
    setup as orch_setup,
)


class MemoryCheckpointStore:
    def __init__(self, *, fail_save: bool = False) -> None:
        self.saved: dict[tuple[str, str], Any] = {}
        self.history: list[Any] = []
        self.fail_save = fail_save

    def save(self, checkpoint: Any, *, deadline_ns: int, cancellation: Any) -> str:
        if self.fail_save:
            raise RuntimeError("checkpoint store unavailable")
        key = (checkpoint.run_id, checkpoint.resume_token)
        self.saved[key] = checkpoint
        self.history.append(checkpoint)
        return checkpoint.resume_token

    def load(self, *, run_id: str, resume_token: str, deadline_ns: int, cancellation: Any) -> Any | None:
        return self.saved.get((run_id, resume_token))


class ResumableAdmission(Admission):
    def __init__(self, *, allow_resume: bool = True) -> None:
        super().__init__()
        self.allow_resume = allow_resume
        self.resume_checks: list[dict[str, Any]] = []

    def verify_resume(self, **kwargs: Any) -> bool:
        self.resume_checks.append(kwargs)
        return self.allow_resume


# ---------------------------------------------------------------------------
# ResearchOrchestrator step-level checkpointing & crash recovery


def test_orchestrator_saves_per_step_checkpoints_and_resumes_after_crash():
    store = MemoryCheckpointStore()
    heartbeats: list[tuple[str, int]] = []
    calls_first: list[str] = []

    def crash_on_counterpoint(model_request):
        calls_first.append(model_request.phase)
        if model_request.phase == "counterpoint":
            raise AgentFault("model-unavailable")
        return orch_response(model_request)

    req = orch_request(phases=("analyst", "counterpoint", "synthesis"))
    admission = ResumableAdmission()
    runner1, _ = orch_setup(
        model=Model(crash_on_counterpoint),
        admission=admission,
        checkpoint_store=store,
        on_heartbeat=lambda run_id, step: heartbeats.append((run_id, step)),
    )
    failed = runner1.run(req)
    assert failed.status == "failed"
    assert failed.errors == ("model-unavailable",)
    assert failed.resume_token is not None
    assert calls_first == ["analyst", "counterpoint"]
    assert heartbeats
    # Pre-invoke reservation checkpoint for counterpoint already reserved its budget!
    last_ckpt: OrchestratorCheckpoint = store.saved[(req.run_id, failed.resume_token)]
    assert last_ckpt.next_phase_index == 1
    # Analyst settled (10 tokens) + counterpoint reserved-in-flight (100 tokens) = 110 tokens
    assert last_ckpt.spent_tokens == 110
    assert len(last_ckpt.attempts) == 2

    # Resume from the saved checkpoint: analyst must NOT re-run; only counterpoint + synthesis run.
    calls_resumed: list[str] = []

    def finish_remaining(model_request):
        calls_resumed.append(model_request.phase)
        return orch_response(model_request)

    runner2, _ = orch_setup(
        model=Model(finish_remaining),
        admission=admission,
        checkpoint_store=store,
    )
    resumed = runner2.run(req, resume_token=failed.resume_token)
    assert resumed.status == "completed"
    assert calls_resumed == ["counterpoint", "synthesis"]
    assert resumed.resumed_from_step == last_ckpt.step_index
    assert resumed.resume_token is not None
    assert len(admission.resume_checks) == 1
    # Event sequences stay monotonic after resume (never restart at 1).
    assert resumed.events[0].sequence > last_ckpt.event_sequence
    # Total attempts include analyst + crashed counterpoint reservation + resumed counterpoint + synthesis.
    assert len(resumed.attempts) == 4


def test_orchestrator_resume_fails_closed_on_tampered_or_missing_checkpoint():
    store = MemoryCheckpointStore()
    req = orch_request(phases=("analyst", "synthesis"))

    def fail_second(model_request):
        if model_request.phase == "synthesis":
            raise AgentFault("model-unavailable")
        return orch_response(model_request)

    runner1, _ = orch_setup(model=Model(fail_second), checkpoint_store=store)
    failed = runner1.run(req)
    assert failed.resume_token is not None

    # 1. Missing token
    runner2, _ = orch_setup(checkpoint_store=store)
    missing = runner2.run(req, resume_token="orch-does-not-exist-1")
    assert missing.status == "failed"
    assert missing.errors == ("checkpoint-not-found",)

    # 2. Tampered checkpoint field (digest mismatch)
    ckpt = store.saved[(req.run_id, failed.resume_token)]
    store.saved[(req.run_id, failed.resume_token)] = replace(ckpt, spent_tokens=0)
    tampered = runner2.run(req, resume_token=failed.resume_token)
    assert tampered.status == "failed"
    assert tampered.errors == ("checkpoint-invalid",)

    # 3. Missing store when resume_token is given
    runner_no_store, _ = orch_setup(checkpoint_store=None)
    no_store = runner_no_store.run(req, resume_token=failed.resume_token)
    assert no_store.status == "blocked"
    assert no_store.errors == ("ports-unavailable",)

    # 4. Denied resumable admission
    store.saved[(req.run_id, failed.resume_token)] = ckpt
    runner_denied, _ = orch_setup(
        admission=ResumableAdmission(allow_resume=False),
        checkpoint_store=store,
    )
    denied = runner_denied.run(req, resume_token=failed.resume_token)
    assert denied.status == "blocked"
    assert denied.errors == ("run-admission-denied",)


def _clock(now: int) -> Clock:
    c = Clock()
    c.now = now
    return c


def test_orchestrator_resume_preserves_started_ns_clock_and_freshness():
    store = MemoryCheckpointStore()
    req = orch_request(phases=("analyst", "synthesis"), max_evidence_age_ns=500, deadline_ns=2000)

    def fail_synthesis(model_request):
        if model_request.phase == "synthesis":
            raise AgentFault("model-unavailable")
        return orch_response(model_request)

    runner1, _ = orch_setup(model=Model(fail_synthesis), time=_clock(100), checkpoint_store=store)
    failed = runner1.run(req)
    assert failed.resume_token is not None

    # Clock regressed before started_ns -> clock-regressed
    runner_back, _ = orch_setup(time=_clock(50), checkpoint_store=store)
    regressed = runner_back.run(req, resume_token=failed.resume_token)
    assert regressed.status == "failed"
    assert regressed.errors == ("clock-regressed",)

    # Clock advanced past evidence validity window -> evidence-stale (started_ns NOT reset!)
    runner_stale, _ = orch_setup(time=_clock(1500), checkpoint_store=store)
    stale = runner_stale.run(req, resume_token=failed.resume_token)
    assert stale.status == "failed"
    assert stale.errors == ("evidence-stale",)


def test_orchestrator_checkpoint_save_failure_raises_safe_code():
    store = MemoryCheckpointStore(fail_save=True)
    runner, _ = orch_setup(checkpoint_store=store)
    result = runner.run(orch_request())
    assert result.status == "failed"
    assert result.errors == ("checkpoint-save-failed",)


# ---------------------------------------------------------------------------
# ApprovedChatConsumer step-level checkpoints & resume tokens


def test_chat_consumer_resumes_from_tokenized_and_completed_checkpoints(monkeypatch):
    f = build_boundary(monkeypatch)
    store = MemoryCheckpointStore()

    # Full run with checkpoint store saves both "tokenized" and "completed" checkpoints.
    outcome = run_research_chat(f.job(), f.recipe, checkpoint_store=store)
    assert outcome["status"] == "completed"
    assert outcome["executionAuthorized"] is False
    assert "resumeToken" in outcome
    assert [path for _, path, _ in f.http.sent] == ["/tokenize", "/v1/chat/completions"]
    assert len(store.history) == 2
    tokenized_ckpt, completed_ckpt = store.history
    assert isinstance(tokenized_ckpt, ChatStepCheckpoint)
    assert tokenized_ckpt.stage == "tokenized" and tokenized_ckpt.step_index == 1
    assert completed_ckpt.stage == "completed" and completed_ckpt.step_index == 2

    # Resume from "tokenized": skips /tokenize and dispatches only /v1/chat/completions.
    # Reset control's completion dispatch tracking to simulate a crash right after /tokenize.
    f.control.dispatched.discard((f.recipe["response_request_id"], "model-completion"))
    f.http.sent.clear()
    resumed_tok = run_research_chat(
        f.job(), f.recipe, checkpoint_store=store, resume_token=tokenized_ckpt.resume_token
    )
    assert resumed_tok["status"] == "completed"
    assert [path for _, path, _ in f.http.sent] == ["/v1/chat/completions"]

    # Resume from "completed": skips BOTH /tokenize and /v1/chat/completions while re-checking review receipts!
    f.http.sent.clear()
    resumed_done = run_research_chat(
        f.job(), f.recipe, checkpoint_store=store, resume_token=completed_ckpt.resume_token
    )
    assert resumed_done["status"] == "completed"
    assert f.http.sent == []


def test_chat_consumer_checkpoint_fails_closed_on_tamper_lease_mismatch_and_native(monkeypatch):
    f = build_boundary(monkeypatch)
    store = MemoryCheckpointStore()

    outcome = run_research_chat(f.job(), f.recipe, checkpoint_store=store)
    assert outcome["status"] == "completed"
    completed_ckpt = store.history[-1]

    # 1. Tampered digest fails closed with chat-checkpoint-invalid
    store.saved[(f.recipe["run_id"], completed_ckpt.resume_token)] = replace(
        completed_ckpt, measured_input_tokens=completed_ckpt.measured_input_tokens + 1
    )
    with pytest.raises(AdapterUnavailable, match="chat-checkpoint-invalid"):
        ApprovedChatConsumer(
            f.job(), f.recipe, checkpoint_store=store, resume_token=completed_ckpt.resume_token
        ).consume()

    # 2. Lease epoch mismatch fails closed
    store.saved[(f.recipe["run_id"], completed_ckpt.resume_token)] = completed_ckpt
    f.lease["leaseEpoch"] = "2"
    failed_lease = run_research_chat(
        f.job(), f.recipe, checkpoint_store=store, resume_token=completed_ckpt.resume_token
    )
    assert failed_lease == {
        "status": "failed",
        "reason": "chat-checkpoint-invalid",
        "outputArtifactIds": [],
        "executionAuthorized": False,
    }

    # 3. NativeEvidenceConsumer rejects checkpoint arguments cleanly
    unsupported = run_research_chat(
        f.job(), f.recipe, consumer_type=NativeEvidenceConsumer, checkpoint_store=store
    )
    assert unsupported == {
        "status": "unavailable",
        "reason": "chat-checkpoint-unsupported",
        "outputArtifactIds": [],
        "executionAuthorized": False,
    }


def test_chat_consumer_never_checkpoints_or_retries_transport_unknown(monkeypatch):
    f = build_boundary(monkeypatch)
    store = MemoryCheckpointStore()
    f.http.failure = "/v1/chat/completions"

    outcome = run_research_chat(f.job(), f.recipe, checkpoint_store=store)
    assert outcome == {
        "status": "unknown",
        "reason": "chat-output-effect-unknown",
        "outputArtifactIds": [],
        "executionAuthorized": False,
    }
    # Only tokenized checkpoint was saved before completion dispatch; NO completed checkpoint exists,
    # and NO resumeToken is handed back for an unknown completion effect.
    assert [c.stage for c in store.history] == ["tokenized"]


def test_chat_consumer_best_effort_save_never_downgrades_completed_dispatch(monkeypatch):
    f = build_boundary(monkeypatch)
    store = MemoryCheckpointStore(fail_save=True)

    outcome = run_research_chat(f.job(), f.recipe, checkpoint_store=store)
    assert outcome["status"] == "completed"
    assert "resumeToken" not in outcome


# ---------------------------------------------------------------------------
# VertexRunRecorder heartbeat and reap_stale


def _fake_opener(responses: list[dict[str, Any]]):
    sent: list[tuple[str, dict[str, Any]]] = []

    def opener(req: Any, *, timeout: float) -> Any:
        body = json.loads(req.data.decode("utf-8"))
        sent.append((req.full_url, body))
        payload = json.dumps({"json": responses.pop(0)}).encode("utf-8")

        class _Resp:
            def __enter__(self) -> _Resp:
                return self

            def __exit__(self, *args: Any) -> None:
                return None

            def read(self) -> bytes:
                return payload

        return _Resp()

    return opener, sent


def test_vertex_run_recorder_heartbeat_and_reap_stale():
    opener, sent = _fake_opener([
        {"id": "run-42", "status": "running", "heartbeatAt": "2026-12-15T18:00:00Z"},
        {"cutoff": "2026-12-15T17:30:00Z", "reapedCount": 1, "reaped": [{"id": "run-1"}]},
    ])
    recorder = VertexRunRecorder("http://127.0.0.1:3000", "test-key", opener=opener)

    hb = recorder.heartbeat("run-42")
    assert hb["id"] == "run-42"
    assert sent[0] == ("http://127.0.0.1:3000/api/orpc/agentModelRuns/heartbeat", {"json": {"id": "run-42"}})

    reaped = recorder.reap_stale(stale_after_ms=900_000, limit=50)
    assert reaped["reapedCount"] == 1
    assert sent[1] == (
        "http://127.0.0.1:3000/api/orpc/agentModelRuns/reapStale",
        {"json": {"staleAfterMs": 900_000, "limit": 50}},
    )


def test_vertex_run_recorder_heartbeat_and_reap_stale_reject_bad_inputs_and_shapes():
    opener, _ = _fake_opener([
        {"id": "wrong-id"},
        {"reapedCount": "not-an-int", "reaped": []},
    ])
    recorder = VertexRunRecorder("http://127.0.0.1:3000", "test-key", opener=opener)

    with pytest.raises(ValueError, match="non-empty"):
        recorder.heartbeat("   ")

    with pytest.raises(RecorderError, match="BAD_RESPONSE"):
        recorder.heartbeat("run-42")

    with pytest.raises(RecorderError, match="BAD_RESPONSE"):
        recorder.reap_stale()


def test_orchestrator_resumed_event_sequence_is_strictly_monotonic():
    store = MemoryCheckpointStore()
    req = orch_request(phases=("analyst", "counterpoint", "synthesis"))

    def crash_second(model_request):
        if model_request.phase == "counterpoint":
            raise AgentFault("model-unavailable")
        return orch_response(model_request)

    runner1, _ = orch_setup(model=Model(crash_second), checkpoint_store=store)
    first = runner1.run(req)
    assert first.status == "failed" and first.resume_token is not None

    runner2, _ = orch_setup(
        model=Model(lambda model_request: orch_response(model_request)),
        checkpoint_store=store,
    )
    resumed = runner2.run(req, resume_token=first.resume_token)
    assert resumed.status == "completed"
    first_seqs = [e.sequence for e in first.events]
    resumed_seqs = [e.sequence for e in resumed.events]
    # checkpoint-saved was assigned before crash; resumed's first event must be strictly greater.
    saved_seq = [e.sequence for e in first.events if e.code == "checkpoint-saved"][-1]
    assert resumed_seqs[0] > saved_seq
    assert resumed_seqs == list(range(resumed_seqs[0], resumed_seqs[0] + len(resumed_seqs)))
    assert first_seqs == list(range(1, len(first_seqs) + 1))


def test_python_runners_reject_mismatched_save_token(monkeypatch):
    class _MismatchedStore(MemoryCheckpointStore):
        def save(self, checkpoint, *, deadline_ns, cancellation):
            super().save(checkpoint, deadline_ns=deadline_ns, cancellation=cancellation)
            return "different-minted-token"

    req = orch_request(phases=("analyst", "synthesis"))
    runner, _ = orch_setup(
        model=Model(lambda model_request: orch_response(model_request)),
        checkpoint_store=_MismatchedStore(),
    )
    res = runner.run(req)
    assert res.status == "failed"
    assert res.errors == ("checkpoint-save-failed",)

    f = build_boundary(monkeypatch)
    outcome = run_research_chat(f.job(), f.recipe, checkpoint_store=_MismatchedStore())
    assert outcome["status"] == "completed"
    assert "resumeToken" not in outcome


def test_orchestrator_resume_preserves_acknowledged_steering_notes():
    store = MemoryCheckpointStore()
    bus = InMemorySteeringBus()
    req = orch_request(phases=("analyst", "counterpoint", "synthesis"))
    bus.send(
        parent_run_id=req.run_id,
        child_run_id=req.run_id,
        kind="focus",
        instruction="Prioritize vol-regime evidence",
    )

    seen_first: list[tuple[str, tuple[str, ...]]] = []

    def crash_on_counterpoint(model_request):
        seen_first.append((model_request.phase, model_request.untrusted_steering))
        if model_request.phase == "counterpoint":
            raise AgentFault("model-unavailable")
        return orch_response(model_request)

    runner1, _ = orch_setup(
        model=Model(crash_on_counterpoint),
        checkpoint_store=store,
        steering=bus,
    )
    first = runner1.run(req)
    assert first.status == "failed" and first.resume_token is not None
    assert seen_first[0] == ("analyst", ("[focus#1] Prioritize vol-regime evidence",))

    # Send a second directive before resume; resumed phases must retain #1 and pick up #2.
    bus.send(
        parent_run_id=req.run_id,
        child_run_id=req.run_id,
        kind="constrain",
        instruction="Avoid illiquid strikes",
    )
    seen_resumed: list[tuple[str, tuple[str, ...]]] = []

    def finish_resumed(model_request):
        seen_resumed.append((model_request.phase, model_request.untrusted_steering))
        return orch_response(model_request)

    runner2, _ = orch_setup(
        model=Model(finish_resumed),
        checkpoint_store=store,
        steering=bus,
    )
    resumed = runner2.run(req, resume_token=first.resume_token)
    assert resumed.status == "completed"
    assert seen_resumed == [
        (
            "counterpoint",
            (
                "[focus#1] Prioritize vol-regime evidence",
                "[constrain#2] Avoid illiquid strikes",
            ),
        ),
        (
            "synthesis",
            (
                "[focus#1] Prioritize vol-regime evidence",
                "[constrain#2] Avoid illiquid strikes",
            ),
        ),
    ]
