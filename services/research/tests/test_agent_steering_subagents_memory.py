"""Tests for Python steering bus, context-isolated subagents, memory policy, and HTTP bridges."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Any, Mapping

import pytest

from agents import (
    AgnoAdvisoryAdapter,
    AgnoCall,
    AgentFault,
    Budget,
    CitationRef,
    Claim,
    ExistingChatAdapter,
    HttpMemoryPort,
    HttpRolloutClient,
    HttpSteeringPort,
    InMemoryMemoryStore,
    InMemorySteeringBus,
    MAX_SUBAGENT_SUMMARY_CHARS,
    MemoryEntry,
    MemoryPolicy,
    ModelPricing,
    ModelRequest,
    ModelResponse,
    PolicyGuardedMemoryPort,
    Proposal,
    ResearchOrchestrator,
    RetrievalResult,
    RightsGrant,
    RunRequest,
    Scope,
    StagedCitation,
    SteeringAck,
    SubagentBrief,
    SubagentCoordinator,
    Usage,
    contains_sensitive_text,
)
from agents.types import AdvisoryOutput, AcceptedReview


class _Codec:
    def encode(self, value: Any) -> bytes:
        return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")

    def digest(self, value: Any) -> str:
        return hashlib.sha256(self.encode(value)).hexdigest()


class _Validator:
    def validate(self, contract_name: str, payload: Mapping[str, Any], schema_version: str = "1.0.0") -> bool:
        del contract_name, payload, schema_version
        return True


class _Clock:
    def __init__(self, start: int = 1_000_000_000) -> None:
        self._now = start

    def now_ns(self) -> int:
        self._now += 10
        return self._now

    def timestamp_ns(self, value: str) -> int:
        del value
        return 1_000_000_000


class _Cancel:
    def cancelled(self) -> bool:
        return False


class _Admission:
    def __init__(self) -> None:
        self.claimed: list[str] = []

    def claim(self, **kwargs: Any) -> bool:
        run_id = kwargs["run_id"]
        if run_id in self.claimed:
            return False
        self.claimed.append(run_id)
        return True


def _make_evidence(codec: _Codec, evidence_id: str, quote: str) -> StagedCitation:
    excerpt_digest = hashlib.sha256(quote.encode("utf-8")).hexdigest()
    payload = {
        "evidenceId": evidence_id,
        "collectionId": "col-1",
        "snapshotId": "snap-1",
        "sourceIdentity": {"sourceId": "src-1", "snapshotId": "snap-1"},
        "sourceUri": "https://research.example.test/doc",
        "sourceLocator": "p1",
        "attribution": "Research",
        "contentHash": excerpt_digest,
        "rightsPolicyId": "rp-1",
        "capturedAt": "2026-12-15T00:00:00Z",
        "publishedAt": None,
        "untrustedContent": True,
    }
    original_bytes = codec.encode(payload)
    return StagedCitation(
        evidence=payload,
        excerpt=quote,
        content_digest=excerpt_digest,
        original_bytes=original_bytes,
    )


class _Retrieval:
    def __init__(self, codec: _Codec, quote: str = "SPY volatility expanded in Q4.") -> None:
        self._citation = _make_evidence(codec, "ev-1", quote)

    def retrieve(self, *, collection_id: str, snapshot_id: str, **kwargs: Any) -> RetrievalResult:
        del kwargs
        return RetrievalResult("available", collection_id, snapshot_id, (self._citation,))


class _Rights:
    def authorize(self, *, actor_id: str, evidence: Mapping[str, Any], reference_ns: int, authorization: object) -> RightsGrant:
        del authorization
        return RightsGrant(
            actor_id=actor_id,
            evidence_id=evidence["evidenceId"],
            collection_id="col-1",
            snapshot_id="snap-1",
            content_hash=evidence["contentHash"],
            rights_policy_id="rp-1",
            permitted_use="research-advisory",
            valid_until_ns=reference_ns + 10_000_000_000,
            allow_excerpt=True,
            allow_model=True,
            allow_publication=True,
        )

    def resolve_current(self, **kwargs: Any) -> AcceptedReview:
        return AcceptedReview(
            review_id="rev-1",
            revision=1,
            actor_id=kwargs["actor_id"],
            account_alias=kwargs["account_alias"],
            environment=kwargs["environment"],
            collection_id=kwargs["collection_id"],
            snapshot_id=kwargs["snapshot_id"],
            evidence_id=kwargs["evidence_id"],
            artifact_digest=kwargs["artifact_digest"],
            rights_policy_id="rp-1",
            purpose=kwargs["purpose"],
            status="accepted",
            current=True,
            superseded=False,
            effective_ns=0,
            expires_ns=kwargs["reference_ns"] + 10_000_000_000,
            resolved_ns=kwargs["reference_ns"],
            rights_authorized=True,
            rights_valid_until_ns=kwargs["reference_ns"] + 10_000_000_000,
        )


class _RecordingModel:
    def __init__(self, *, on_invoke: Any = None, claim_text: str = "Observed SPY volatility.") -> None:
        self.requests: list[ModelRequest] = []
        self._on_invoke = on_invoke
        self._claim_text = claim_text

    def invoke(self, request: ModelRequest, *, cancellation: Any) -> ModelResponse:
        del cancellation
        self.requests.append(request)
        if self._on_invoke is not None:
            self._on_invoke(request)
        ev = request.untrusted_evidence[0]
        citation = CitationRef(
            ev.evidence_id,
            ev.source_id,
            ev.source_snapshot_id,
            ev.content_hash,
            ev.excerpt_digest,
            ev.excerpt,
        )
        claim = Claim(self._claim_text, "fact", (citation,))
        proposal = Proposal("prop-1", "strategy-hypothesis", "Vol study", claim, execution_authorized=False)
        return ModelResponse(
            run_id=request.run_id,
            trace_id=request.trace_id,
            attempt_id=request.attempt_id,
            model_version=request.model_version,
            usage=Usage(tokens=120, usd="0.005"),
            output=AdvisoryOutput(claims=(claim,), proposals=(proposal,), execution_authorized=False),
        )


def _parent_request() -> RunRequest:
    return RunRequest(
        run_id="run-parent-1",
        trace_id="trace-parent-1",
        actor_id="actor-1",
        task_contract="tc-1",
        task="Analyze SPY volatility regime",
        model_version="vllm-pinned-1",
        scopes=(Scope("col-1", "snap-1"),),
        budget=Budget(tokens=2000, usd="1", attempt_tokens=500, attempt_usd="0.25", max_attempts=6, max_retries=2, max_tool_calls=6),
        reference_ns=1_000_000_000,
        deadline_ns=9_000_000_000,
        per_attempt_timeout_ns=1_000_000_000,
        account_alias="research-acct",
        environment="research",
        allowed_tools=("read-evidence", "write-research-artifact"),
        phases=("analyst", "synthesis"),
    )


def test_contains_sensitive_text_parity() -> None:
    assert contains_sensitive_text("prompt: focus on NVDA Q3 margins") is False
    assert contains_sensitive_text("sk-proj-1234567890abcdef1234567890") is True
    assert contains_sensitive_text("DU1234567") is True
    assert contains_sensitive_text("DF987654") is True
    assert contains_sensitive_text("F123456") is True
    assert contains_sensitive_text("owner@example.com") is True
    assert contains_sensitive_text("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig1234567890") is True
    assert contains_sensitive_text("https://user:pass@host/api") is True
    assert contains_sensitive_text("host.tailnet.ts.net") is True
    assert contains_sensitive_text("bad\u202ebidi") is True


def test_steering_mid_run_focus_pause_cancel_and_chat_events() -> None:
    codec = _Codec()
    bus = InMemorySteeringBus()
    req = _parent_request()
    bus.send(parent_run_id=req.run_id, child_run_id=req.run_id, kind="focus", instruction="Prioritize implied vol skew")
    model = _RecordingModel()
    orch = ResearchOrchestrator(
        model=model, retrieval=_Retrieval(codec), validator=_Validator(),
        codec=codec, rights=_Rights(), time=_Clock(), cancellation=_Cancel(),
        authorization="auth", admission=_Admission(), steering=bus,
    )
    res = orch.run(req)
    assert res.status == "completed"
    assert model.requests[0].untrusted_steering == ("[focus#1] Prioritize implied vol skew",)
    assert len(bus.acknowledgements()) == 1
    chat_events = ExistingChatAdapter().events(thread_id="thread-1", result=res)
    assert any("Parent steering directive" in ev.text for ev in chat_events)

    # Pause directive halts cleanly as blocked
    bus_pause = InMemorySteeringBus()
    bus_pause.send(parent_run_id=req.run_id, child_run_id=req.run_id, kind="pause", instruction="Hold for check")
    orch_pause = ResearchOrchestrator(
        model=_RecordingModel(), retrieval=_Retrieval(codec), validator=_Validator(),
        codec=codec, rights=_Rights(), time=_Clock(), cancellation=_Cancel(),
        authorization="auth", admission=_Admission(), steering=bus_pause,
    )
    paused = orch_pause.run(req)
    assert paused.status == "blocked"
    assert paused.errors == ("steering-paused",)

    # Cancel directive cancels immediately even when combined with focus
    bus_cancel = InMemorySteeringBus()
    bus_cancel.send(parent_run_id=req.run_id, child_run_id=req.run_id, kind="focus", instruction="Note")
    bus_cancel.send(parent_run_id=req.run_id, child_run_id=req.run_id, kind="cancel", instruction="Abort run")
    orch_cancel = ResearchOrchestrator(
        model=_RecordingModel(), retrieval=_Retrieval(codec), validator=_Validator(),
        codec=codec, rights=_Rights(), time=_Clock(), cancellation=_Cancel(),
        authorization="auth", admission=_Admission(), steering=bus_cancel,
    )
    cancelled = orch_cancel.run(req)
    assert cancelled.status == "cancelled"
    assert cancelled.errors == ("cancelled",)

    with pytest.raises(AgentFault):
        bus.send(parent_run_id=req.run_id, child_run_id=req.run_id, kind="focus", instruction="DU1234567 secret")


def test_memory_policy_isolation_and_agno_memory_disabled_invariant() -> None:
    codec = _Codec()
    store = InMemoryMemoryStore([
        MemoryEntry("mem-1", "research-findings", "global", "vix-term", "VIX backwardation correlates with vol spikes.", ("vix",), 0.9, None),
        MemoryEntry("mem-2", "research-findings", "global", "expired", "Old note", (), 0.95, 500),
        MemoryEntry("mem-3", "other-ns", "global", "disallowed", "Should not appear", (), 1.0, None),
    ])

    # Policy requiring explicit allow_external_disclosure fails closed when False
    denied_policy = MemoryPolicy(enabled=True, allowed_namespaces=("research-findings",), allow_external_disclosure=False)
    orch_denied = ResearchOrchestrator(
        model=_RecordingModel(), retrieval=_Retrieval(codec), validator=_Validator(),
        codec=codec, rights=_Rights(), time=_Clock(), cancellation=_Cancel(),
        authorization="auth", admission=_Admission(), memory=store, memory_policy=denied_policy,
    )
    res_denied = orch_denied.run(_parent_request())
    assert res_denied.status == "failed"
    assert res_denied.errors == ("memory-policy-denied",)

    # Opt-in external disclosure admits redacted memory into untrusted envelope while keeping AgnoCall.memory_enabled=False
    policy = MemoryPolicy(
        enabled=True,
        allowed_namespaces=("research-findings",),
        max_entries=4,
        max_total_chars=500,
        allow_writes=False,
        allow_external_disclosure=True,
    )
    captured_calls: list[AgnoCall] = []

    class _Meter:
        def input_tokens(self, call: AgnoCall) -> int:
            captured_calls.append(call)
            return 50

    class _Transport:
        def run(self, call: AgnoCall, *, cancellation: Any) -> Mapping[str, Any]:
            del cancellation
            captured_calls.append(call)
            ev = call.untrusted_user_data["evidence"][0]
            return {
                "run_id": call.run_id,
                "trace_id": call.trace_id,
                "attempt_id": call.attempt_id,
                "model_version": call.model_version,
                "usage": {"input_tokens": 50, "output_tokens": 50, "cost_usd": "0.001"},
                "output": {
                    "claims": [{
                        "text": "Backed claim",
                        "kind": "fact",
                        "citations": [{
                            "evidence_id": ev["evidence_id"],
                            "source_id": ev["source_id"],
                            "source_snapshot_id": ev["source_snapshot_id"],
                            "content_hash": ev["content_hash"],
                            "excerpt_digest": ev["excerpt_digest"],
                            "quote": ev["excerpt"],
                        }],
                    }],
                    "proposals": [],
                    "execution_authorized": False,
                },
                "tool_requests": [],
            }

    adapter = AgnoAdvisoryAdapter(
        transport=_Transport(), meter=_Meter(), model_version="vllm-pinned-1",
        pricing=ModelPricing("1", "2"),
    )
    orch = ResearchOrchestrator(
        model=adapter, retrieval=_Retrieval(codec), validator=_Validator(),
        codec=codec, rights=_Rights(), time=_Clock(), cancellation=_Cancel(),
        authorization="auth", admission=_Admission(), memory=store, memory_policy=policy,
        memory_scope_key="SPY",
    )
    res = orch.run(_parent_request())
    assert res.status == "completed"
    assert len(captured_calls) >= 2
    for call in captured_calls:
        assert call.memory_enabled is False
        assert call.execute_tools is False
        assert call.external_retrieval_enabled is False
        assert len(call.untrusted_user_data["memories"]) == 1
        assert call.untrusted_user_data["memories"][0]["entry_key"] == "vix-term"

    # Write guard blocks writes when allow_writes=False and rejects secrets when allow_writes=True
    guarded_ro = PolicyGuardedMemoryPort(store=store, policy=policy)
    with pytest.raises(AgentFault):
        guarded_ro.write_entry(MemoryEntry("mem-w", "research-findings", "global", "k", "clean", (), 1.0, None))
    guarded_rw = PolicyGuardedMemoryPort(
        store=store,
        policy=MemoryPolicy(enabled=True, allowed_namespaces=("research-findings",), allow_writes=True, allow_external_disclosure=True),
    )
    with pytest.raises(AgentFault):
        guarded_rw.write_entry(MemoryEntry("mem-s", "research-findings", "global", "k", "owner@example.com", (), 1.0, None))


def test_subagent_coordinator_isolation_bounds_and_steering() -> None:
    codec = _Codec()
    bus = InMemorySteeringBus()
    parent = _parent_request()
    bus.send(parent_run_id=parent.run_id, child_run_id=f"{parent.run_id}-sub-vol", kind="constrain", instruction="Focus on 30d IV")

    coordinator = SubagentCoordinator(
        parent_request=parent,
        model=_RecordingModel(claim_text="A" * 1500),
        retrieval=_Retrieval(codec),
        validator=_Validator(),
        codec=codec,
        rights=_Rights(),
        time=_Clock(),
        cancellation=_Cancel(),
        authorization="auth",
        admission=_Admission(),
        steering=bus,
    )
    briefs = (
        SubagentBrief(
            subagent_id="vol",
            goal="Analyze 30d IV",
            scopes=(Scope("col-1", "snap-1"),),
            allowed_tools=("read-evidence",),
            budget=Budget(tokens=600, usd="0.3", attempt_tokens=300, attempt_usd="0.15", max_attempts=2, max_retries=1, max_tool_calls=2),
            deadline_ns=8_000_000_000,
            depth=1,
        ),
        SubagentBrief(
            subagent_id="macro",
            goal="Analyze macro rates",
            scopes=(Scope("col-1", "snap-1"),),
            allowed_tools=("read-evidence",),
            budget=Budget(tokens=600, usd="0.3", attempt_tokens=300, attempt_usd="0.15", max_attempts=2, max_retries=1, max_tool_calls=2),
            deadline_ns=8_000_000_000,
            depth=1,
        ),
    )
    results = coordinator.run_all(briefs)
    assert len(results) == 2
    assert results[0].status == "completed"
    assert results[0].execution_authorized is False
    assert results[0].acknowledged_steering_seqs == (1,)
    assert len(results[0].summary_text) <= MAX_SUBAGENT_SUMMARY_CHARS
    assert results[0].citation_ids == ("ev-1",)
    assert results[1].acknowledged_steering_seqs == ()

    # Depth validation rejects depth != 1 and bool
    with pytest.raises(AgentFault) as exc_depth:
        coordinator.run_all((SubagentBrief("d2", "g", parent.scopes, ("read-evidence",), briefs[0].budget, 8_000_000_000, depth=2),))
    assert exc_depth.value.code == "subagent-depth-exceeded"

    with pytest.raises(AgentFault) as exc_bool:
        coordinator.run_all((SubagentBrief("db", "g", parent.scopes, ("read-evidence",), briefs[0].budget, 8_000_000_000, depth=True),))  # type: ignore[arg-type]
    assert exc_bool.value.code == "subagent-depth-exceeded"

    # Scope widening denied
    with pytest.raises(AgentFault) as exc_scope:
        coordinator.run_all((SubagentBrief("sc", "g", (Scope("other", "snap"),), ("read-evidence",), briefs[0].budget, 8_000_000_000),))
    assert exc_scope.value.code == "subagent-scope-denied"

    # Cumulative budget exceeding parent cap denied
    with pytest.raises(AgentFault) as exc_budget:
        coordinator.run_all((
            SubagentBrief("b1", "g", parent.scopes, ("read-evidence",), Budget(1500, "0.6", 500, "0.2", 3, 1, 3), 8_000_000_000),
            SubagentBrief("b2", "g", parent.scopes, ("read-evidence",), Budget(1500, "0.6", 500, "0.2", 3, 1, 3), 8_000_000_000),
        ))
    assert exc_budget.value.code == "subagent-budget-exceeded"


def test_http_control_plane_bridges() -> None:
    calls: list[tuple[str, str, Mapping[str, Any] | None]] = []

    def transport(method: str, path: str, payload: Mapping[str, Any] | None) -> Mapping[str, Any]:
        calls.append((method, path, payload))
        if path.endswith("/steering") and method == "GET":
            return {"directives": [{"id": "d1", "parentRunId": "p1", "childRunId": "c1", "seq": 2, "kind": "focus", "instruction": "Check VIX"}]}
        if path.endswith("/acknowledge"):
            return {"directive": {"id": "d1", "status": "acknowledged"}}
        if path.endswith("/memory") and method == "GET":
            return {"entries": [{"id": "m1", "namespace": "research-findings", "scopeKey": "SPY", "entryKey": "k1", "summary": "Note", "tags": ["t1"], "confidence": 0.9}]}
        if path.endswith("/memory") and method == "POST":
            return {"entry": {"id": "m2", "namespace": "research-findings", "scopeKey": "SPY", "entryKey": "k2", "summary": "Saved", "tags": [], "confidence": 1.0}}
        if path.endswith("/rollouts/assign"):
            if payload and payload.get("targetFramework") == "none":
                return {"assignment": None}
            return {
                "assignment": {
                    "experimentKey": "exp-1",
                    "bucket": 1234,
                    "matchedOverride": False,
                    "variant": {"name": "candidate", "model": "opus", "promptVersion": "v2", "toolsetVersion": "t1"},
                }
            }
        raise AssertionError(f"Unexpected call {method} {path}")

    steering = HttpSteeringPort(transport=transport)
    polled = steering.poll(parent_run_id="p1", child_run_id="c1", after_seq=0, now_ns=100)
    assert len(polled) == 1 and polled[0].seq == 2
    steering.acknowledge(SteeringAck("d1", "c1", 2, "acknowledged"))

    memory = HttpMemoryPort(transport=transport)
    entries = memory.read_entries(namespaces=("research-findings",), scope_key="SPY", now_ns=100, limit=5)
    assert len(entries) == 1 and entries[0].entry_key == "k1"
    saved = memory.write_entry(MemoryEntry("m2", "research-findings", "SPY", "k2", "Saved", (), 1.0, None))
    assert saved.entry_id == "m2"

    rollout = HttpRolloutClient(transport=transport)
    assigned = rollout.assign(target_framework="tradingagents", subject_id="sub-1")
    assert assigned is not None and assigned.variant_name == "candidate" and assigned.prompt_version == "v2"
    assert rollout.assign(target_framework="none", subject_id="sub-1") is None


def test_review_hardening_orchestrator_subagents_steering_and_memory() -> None:
    # 1. Orchestrator enforces its own stricter memory_policy even when passed an already-wrapped port
    codec = _Codec()
    base_store = InMemoryMemoryStore()
    base_store.write_entry(MemoryEntry("m1", "research-findings", "SPY", "k1", "Redacted note", ("vol",), 0.9, None))
    looser = PolicyGuardedMemoryPort(
        store=base_store,
        policy=MemoryPolicy(enabled=True, allow_external_disclosure=True, max_entries=5, max_total_chars=2000),
    )
    stricter_policy = MemoryPolicy(enabled=True, allow_external_disclosure=False, max_entries=5, max_total_chars=2000)
    orch = ResearchOrchestrator(
        model=_RecordingModel(),
        retrieval=_Retrieval(codec),
        validator=_Validator(),
        codec=codec,
        rights=_Rights(),
        time=_Clock(),
        cancellation=_Cancel(),
        authorization="auth",
        admission=_Admission(),
        memory=looser,
        memory_policy=stricter_policy,
    )
    result = orch.run(_parent_request())
    assert result.status == "failed"
    assert "memory-policy-denied" in result.errors

    # 2. SubagentCoordinator rejects negative-budget cancellation trick BEFORE running Brief 1
    parent = _parent_request()
    model_calls = 0

    class CountingModel(_RecordingModel):
        def invoke(self, request, *, cancellation):  # type: ignore[override]
            nonlocal model_calls
            model_calls += 1
            return super().invoke(request, cancellation=cancellation)

    coordinator = SubagentCoordinator(
        parent_request=parent,
        model=CountingModel(),
        retrieval=_Retrieval(codec),
        validator=_Validator(),
        codec=codec,
        rights=_Rights(),
        time=_Clock(),
        cancellation=_Cancel(),
        authorization="auth",
        admission=_Admission(),
    )
    with pytest.raises(AgentFault):
        coordinator.run_all((
            SubagentBrief("a", "First", parent.scopes, ("read-evidence",), Budget(5000, "0.5", 500, "0.2", 2, 1, 2), 8_000_000_000),
            SubagentBrief("b", "Second", parent.scopes, ("read-evidence",), Budget(-4000, "0.5", 500, "0.2", 2, 1, 2), 8_000_000_000),
        ))
    assert model_calls == 0

    # 3. HttpSteeringPort rejects path traversal and skips mismatched / stale rows
    seen_paths: list[str] = []

    def steer_transport(method: str, path: str, payload: Mapping[str, Any] | None) -> Mapping[str, Any]:
        seen_paths.append(f"{method} {path}")
        return {
            "directives": [
                {"id": "d-old", "parentRunId": "p1", "childRunId": "c1", "seq": 1, "kind": "focus", "instruction": "Stale"},
                {"id": "d-wrong-child", "parentRunId": "p1", "childRunId": "c2", "seq": 3, "kind": "focus", "instruction": "Wrong"},
                {"id": "d-ok", "parentRunId": "p1", "childRunId": "c1", "seq": 4, "kind": "focus", "instruction": "Valid"},
            ]
        }

    http_steering = HttpSteeringPort(transport=steer_transport)
    polled = http_steering.poll(parent_run_id="p1", child_run_id="c1", after_seq=1, now_ns=100)
    assert [d.directive_id for d in polled] == ["d-ok"]
    with pytest.raises(AgentFault):
        http_steering.acknowledge(SteeringAck("../evil", "c1", 4, "acknowledged"))

    # 4. HttpMemoryPort: expiresAt round-trip, limit<=0 short-circuit, global scope parity, and confidence sort
    mem_calls: list[tuple[str, str, Mapping[str, Any] | None]] = []

    def mem_transport(method: str, path: str, payload: Mapping[str, Any] | None) -> Mapping[str, Any]:
        mem_calls.append((method, path, payload))
        if method == "POST":
            return {
                "entry": {
                    "id": "m-ttl",
                    "namespace": "research-findings",
                    "scopeKey": "SPY",
                    "entryKey": "k-ttl",
                    "summary": "With TTL",
                    "tags": ["t1"],
                    "confidence": 0.8,
                    "expiresAt": payload["expiresAt"] if payload else None,
                }
            }
        scope = payload.get("scopeKey") if payload else None
        if scope == "global":
            return {"entries": [{"id": "m-global", "namespace": "research-findings", "scopeKey": "global", "entryKey": "kg", "summary": "Global high", "tags": [], "confidence": 0.99, "expiresAt": None}]}
        return {"entries": [{"id": "m-spy", "namespace": "research-findings", "scopeKey": "SPY", "entryKey": "ks", "summary": "SPY lower", "tags": [], "confidence": 0.5, "expiresAt": "2099-01-01T00:00:00Z"}]}

    http_mem = HttpMemoryPort(transport=mem_transport)
    assert http_mem.read_entries(namespaces=("research-findings",), scope_key="SPY", now_ns=0, limit=0) == ()
    assert mem_calls == []
    merged = http_mem.read_entries(namespaces=("research-findings",), scope_key="SPY", now_ns=0, limit=1)
    assert [m.entry_id for m in merged] == ["m-global"]
    written = http_mem.write_entry(
        MemoryEntry("m-ttl", "research-findings", "SPY", "k-ttl", "With TTL", ("t1",), 0.8, 2_000_000_000_000_000_000)
    )
    assert written.expires_ns == 2_000_000_000_000_000_000
    assert mem_calls[-1][2] is not None and "expiresAt" in mem_calls[-1][2]

    # 5. Tag validation and full char accounting in PolicyGuardedMemoryPort
    bad_tag_store = InMemoryMemoryStore()
    bad_tag_store.write_entry(MemoryEntry("m-bad", "research-findings", "SPY", "k-bad", "Ok", ("x" * 49,), 1.0, None))
    guarded_bad = PolicyGuardedMemoryPort(
        store=bad_tag_store,
        policy=MemoryPolicy(enabled=True, allowed_namespaces=("research-findings",), allow_external_disclosure=True, max_entries=5, max_total_chars=500),
    )
    with pytest.raises(AgentFault) as exc_tag:
        guarded_bad.read_entries(namespaces=("research-findings",), scope_key="SPY", now_ns=0, limit=5)
    assert exc_tag.value.code == "memory-policy-denied"

    heavy_tag_store = InMemoryMemoryStore()
    heavy_tag_store.write_entry(MemoryEntry("m-heavy", "research-findings", "SPY", "k1", "Short", ("a" * 40, "b" * 40, "c" * 40), 1.0, None))
    guarded_budget = PolicyGuardedMemoryPort(
        store=heavy_tag_store,
        policy=MemoryPolicy(enabled=True, allowed_namespaces=("research-findings",), allow_external_disclosure=True, max_entries=5, max_total_chars=100),
    )
    assert guarded_budget.read_entries(namespaces=("research-findings",), scope_key="SPY", now_ns=0, limit=5) == ()
