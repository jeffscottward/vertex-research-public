"""Sequential, isolated advisory orchestration with no ambient capabilities.

The model and retrieval ports are deliberately inert until explicitly injected.
They must implement transport timeouts; this module checks the supplied logical
clock before/after every call but does not launch threads or pretend to preempt I/O.
"""
from __future__ import annotations

from dataclasses import replace
from hashlib import sha256
from typing import Callable, Mapping

from .budget import BudgetLedger, integer, usd_text
from .evidence import EvidenceGate, canonical, check_freshness, check_output, check_proposal, identifier, text
from .memory import MemoryPolicy, MemoryPort, PolicyGuardedMemoryPort
from .ports import (
    Cancellation, CanonicalCodec, CheckpointStore, ModelPort, RetrievalPort,
    RightsPort, RunAdmission, TimePort, Validator,
)
from .steering import SteeringAck, SteeringPort
from .types import (
    ALLOWED_TOOLS, PHASES, SYSTEM_INSTRUCTION, AdvisoryOutput, AgentFault,
    AttemptRecord, Evidence, LifecycleEvent, ModelRequest, ModelResponse,
    OrchestratorCheckpoint, Proposal, RunRequest, RunResult, Scope,
    ToolRequest, ToolResult,
)
from .wire import internal_value


_SAFE_CODES = frozenset({
    "cancelled", "timeout", "model-timeout", "model-unavailable", "ports-unavailable",
    "invalid-budget", "invalid-bound", "budget-exhausted", "tool-budget-exhausted",
    "reservation-conflict", "invalid-usage", "invalid-identity", "invalid-text",
    "canonical-codec-mismatch", "evidence-unavailable", "evidence-bound-exceeded",
    "invalid-evidence", "duplicate-evidence", "evidence-scope-denied", "evidence-stale",
    "excerpt-integrity-failed", "rights-denied", "evidence-identity-conflict",
    "citation-not-in-evidence", "citation-identity-mismatch", "citation-quote-mismatch",
    "invalid-claim", "missing-citation", "duplicate-citation", "invalid-proposal",
    "invalid-output", "output-bound-exceeded", "duplicate-proposal", "invalid-request",
    "invalid-model-response", "model-identity-mismatch", "tool-denied", "invalid-tool",
    "duplicate-tool-call", "clock-regressed", "adapter-failed", "empty-evidence",
    "run-admission-denied", "steering-paused", "subagent-depth-exceeded",
    "subagent-budget-exceeded", "subagent-scope-denied", "memory-policy-denied",
    "checkpoint-not-found", "checkpoint-invalid", "checkpoint-save-failed",
})


class ResearchOrchestrator:
    def __init__(self, *, model: ModelPort | None, retrieval: RetrievalPort | None,
                 validator: Validator | None, codec: CanonicalCodec | None,
                 rights: RightsPort | None, time: TimePort,
                 cancellation: Cancellation, authorization: object,
                 admission: RunAdmission | None = None,
                 checkpoint_store: CheckpointStore[OrchestratorCheckpoint] | None = None,
                 on_heartbeat: Callable[[str, int], None] | None = None,
                 steering: SteeringPort | None = None,
                 parent_run_id: str | None = None,
                 memory: MemoryPort | None = None,
                 memory_policy: MemoryPolicy | None = None,
                 memory_scope_key: str | None = None) -> None:
        self.model, self.retrieval = model, retrieval
        self.validator, self.codec, self.rights = validator, codec, rights
        self.time, self.cancellation, self.authorization = time, cancellation, authorization
        self.admission = admission
        self.checkpoint_store = checkpoint_store
        self.on_heartbeat = on_heartbeat
        self.steering = steering
        self.parent_run_id = parent_run_id
        self.memory = memory
        self.memory_policy = memory_policy
        self.memory_scope_key = memory_scope_key

    @staticmethod
    def _checkpoint_digest(checkpoint: OrchestratorCheckpoint, codec: CanonicalCodec) -> str:
        payload = internal_value(replace(checkpoint, resume_token="", checkpoint_digest=""))
        _, digest = canonical(payload, codec)
        return digest

    def run(self, request: RunRequest, *, resume_token: str | None = None) -> RunResult:
        # Mutable state belongs only to this invocation, never a module/global cache.
        events: list[LifecycleEvent] = []
        evidence: dict[str, Evidence] = {}
        ledger: BudgetLedger | None = None
        prior: list[AdvisoryOutput] = []
        tool_results: list[ToolResult] = []
        tool_ids: set[str] = set()
        proposals: dict[str, Proposal] = {}
        steering_notes: list[str] = []
        steering_after_seq = 0
        admitted_memories: list[Mapping[str, object]] = []
        started: int | None = None
        last_time: int | None = None
        event_offset = 0
        step_index = 0
        resumed_from_step = 0
        last_resume_token: str | None = None

        def event(kind: str, code: str, attempt_id: str | None = None, *,
                  input_digest: str | None = None, output_digest: str | None = None,
                  tool_name: str | None = None) -> None:
            events.append(LifecycleEvent(request.run_id, request.trace_id, event_offset + len(events) + 1,
                                         kind, code, attempt_id, tuple(sorted(evidence)),
                                         input_digest, output_digest, tool_name))

        def check() -> tuple[int, int]:
            nonlocal started, last_time
            if self.cancellation.cancelled() is not False:
                raise AgentFault("cancelled")
            now = self.time.now_ns()
            if type(now) is not int or last_time is not None and now < last_time:
                raise AgentFault("clock-regressed")
            last_time = now
            if started is None:
                started = now
            if now >= request.deadline_ns:
                raise AgentFault("timeout")
            return now, request.reference_ns + now - started

        def poll_steering(now_ns: int) -> None:
            nonlocal steering_after_seq
            if self.steering is None:
                return
            parent_id = self.parent_run_id or request.run_id
            batch = self.steering.poll(
                parent_run_id=parent_id,
                child_run_id=request.run_id,
                after_seq=steering_after_seq,
                now_ns=now_ns,
            )
            if not batch:
                return
            for item in batch:
                if item.seq > steering_after_seq:
                    steering_after_seq = item.seq
                self.steering.acknowledge(
                    SteeringAck(
                        directive_id=item.directive_id,
                        child_run_id=request.run_id,
                        seq=item.seq,
                        status="acknowledged",
                    )
                )
            if any(item.kind == "cancel" for item in batch):
                event("steering", "steering-cancelled", f"steering-seq-{steering_after_seq}")
                raise AgentFault("cancelled")
            if any(item.kind == "pause" for item in batch):
                event("steering", "steering-paused", f"steering-seq-{steering_after_seq}")
                raise AgentFault("steering-paused")
            for item in batch:
                steering_notes.append(f"[{item.kind}#{item.seq}] {item.instruction}")
                event("steering", "steering-applied", f"steering-seq-{item.seq}")

        def retrieve(scope: Scope, query: str, limit: int) -> tuple[str, ...]:
            now, _ = check()
            poll_steering(now)
            assert self.retrieval is not None
            deadline = min(request.deadline_ns, now + request.per_attempt_timeout_ns)
            result = self.retrieval.retrieve(
                collection_id=scope.collection_id, snapshot_id=scope.snapshot_id,
                query=query, limit=limit, authorization=self.authorization,
                deadline_ns=deadline, cancellation=self.cancellation,
            )
            now, reference = check()
            if now >= deadline:
                raise AgentFault("timeout")
            if len(result.citations) > limit:
                raise AgentFault("evidence-bound-exceeded")
            for item in gate.admit(result, scope=scope, request=request,
                                   reference_ns=reference, current=evidence):
                evidence[item.evidence_id] = item
            event("evidence", "evidence-admitted")
            return tuple(c.evidence["evidenceId"] for c in result.citations)

        def stage_proposal(proposal: Proposal) -> None:
            check_proposal(proposal, evidence)
            if proposal.proposal_id in proposals and proposals[proposal.proposal_id] != proposal:
                raise AgentFault("duplicate-proposal")
            if proposal.proposal_id not in proposals and len(proposals) >= 8:
                raise AgentFault("output-bound-exceeded")
            proposals[proposal.proposal_id] = proposal

        def tool(call: ToolRequest) -> ToolResult:
            now, _ = check()
            poll_steering(now)
            assert ledger is not None
            ledger.tool()
            if not isinstance(call, ToolRequest) or call.name not in request.allowed_tools:
                raise AgentFault("tool-denied")
            identifier(call.call_id)
            if call.call_id in tool_ids:
                raise AgentFault("duplicate-tool-call")
            tool_ids.add(call.call_id)
            args = call.arguments
            if not isinstance(args, Mapping):
                raise AgentFault("invalid-tool")
            if call.name == "read-evidence":
                if set(args) != {"evidence_id"} or args["evidence_id"] not in evidence:
                    raise AgentFault("evidence-scope-denied")
                return ToolResult(call.call_id, call.name, (args["evidence_id"],))
            if call.name == "search-authorized-corpus":
                if set(args) != {"collection_id", "snapshot_id", "query", "limit"}:
                    raise AgentFault("invalid-tool")
                scope = Scope(args["collection_id"], args["snapshot_id"])
                if scope not in request.scopes:
                    raise AgentFault("evidence-scope-denied")
                limit = integer(args["limit"], 1, request.max_evidence)
                ids = retrieve(scope, text(args["query"], 1000), limit)
                return ToolResult(call.call_id, call.name, ids)
            if call.name in {"propose-strategy", "request-backtest"}:
                if set(args) != {"proposal"}:
                    raise AgentFault("invalid-tool")
                proposal = args["proposal"]
                check_proposal(proposal, evidence)
                expected = "strategy-hypothesis" if call.name == "propose-strategy" else "backtest-request"
                if proposal.kind != expected:
                    raise AgentFault("invalid-proposal")
                stage_proposal(proposal)
                return ToolResult(call.call_id, call.name, proposal=proposal)
            if call.name == "write-research-artifact":
                # Stage only: no store access or public publication through model tools.
                if set(args) != {"output"}:
                    raise AgentFault("invalid-tool")
                check_output(args["output"], evidence)
                for proposal in args["output"].proposals:
                    stage_proposal(proposal)
                return ToolResult(call.call_id, call.name, tuple(sorted(evidence)))
            raise AgentFault("tool-denied")

        def save_checkpoint(next_phase_index: int, *,
                            pending_attempt: tuple[str, str] | None = None,
                            advance_step: bool = True) -> None:
            nonlocal step_index, last_resume_token
            if self.checkpoint_store is None:
                return
            assert ledger is not None and self.codec is not None and started is not None
            if advance_step:
                step_index += 1
            records = tuple(ledger.records)
            if pending_attempt is not None:
                pending_id, pending_phase = pending_attempt
                records = records + (AttemptRecord(
                    pending_id, pending_phase,
                    request.budget.attempt_tokens, request.budget.attempt_usd,
                    request.budget.attempt_tokens, request.budget.attempt_usd,
                    "reserved-in-flight", False,
                ),)
            draft = OrchestratorCheckpoint(
                schema_version="1.0.0",
                resume_token="",
                run_id=request.run_id,
                trace_id=request.trace_id,
                actor_id=request.actor_id,
                request_digest=request_digest,
                started_ns=started,
                step_index=step_index,
                next_phase_index=next_phase_index,
                evidence=tuple(evidence[k] for k in sorted(evidence)),
                prior=tuple(prior),
                tool_results=tuple(tool_results),
                tool_ids=tuple(sorted(tool_ids)),
                proposals=tuple(proposals[k] for k in sorted(proposals)),
                attempts=records,
                spent_tokens=ledger.tokens,
                spent_usd=usd_text(ledger.usd),
                tool_calls=ledger.tool_count,
                breached=ledger.breached,
                event_sequence=event_offset + len(events) + 1,
                checkpoint_digest="",
                steering_notes=tuple(steering_notes),
                steering_after_seq=steering_after_seq,
            )
            digest = self._checkpoint_digest(draft, self.codec)
            token = f"orch-{digest[:24]}-{step_index}"
            checkpoint = replace(draft, resume_token=token, checkpoint_digest=digest)
            try:
                confirmed = self.checkpoint_store.save(
                    checkpoint, deadline_ns=request.deadline_ns, cancellation=self.cancellation,
                )
            except AgentFault:
                raise
            except Exception:
                raise AgentFault("checkpoint-save-failed") from None
            if confirmed != token:
                raise AgentFault("checkpoint-save-failed")
            last_resume_token = confirmed
            event("checkpoint", "checkpoint-saved", output_digest=digest)
            if self.on_heartbeat is not None:
                try:
                    self.on_heartbeat(request.run_id, step_index)
                except Exception:
                    pass

        try:
            self._request(request)
            ledger = BudgetLedger(request.budget)
            check()
            if any(port is None for port in (self.model, self.retrieval, self.validator,
                                             self.codec, self.rights, self.admission)):
                raise AgentFault("ports-unavailable")
            assert self.validator is not None and self.codec is not None and self.rights is not None
            assert self.admission is not None
            _, request_digest = canonical(internal_value(request), self.codec)
            gate = EvidenceGate(validator=self.validator, codec=self.codec, rights=self.rights,
                                time=self.time, authorization=self.authorization)

            def load_admitted_memories() -> None:
                if (self.memory is not None and self.memory_policy is not None
                        and self.memory_policy.enabled):
                    now_mem, _ = check()
                    guarded = PolicyGuardedMemoryPort(
                        store=self.memory, policy=self.memory_policy
                    )
                    entries = guarded.read_entries(
                        namespaces=self.memory_policy.allowed_namespaces,
                        scope_key=self.memory_scope_key,
                        now_ns=now_mem,
                        limit=self.memory_policy.max_entries,
                    )
                    for entry in entries:
                        admitted_memories.append(entry.to_untrusted_payload())
                    if admitted_memories:
                        event("memory", "memory-admitted")

            start_phase_index = 0
            if resume_token is not None:
                if self.checkpoint_store is None:
                    raise AgentFault("ports-unavailable")
                identifier(resume_token)
                try:
                    loaded = self.checkpoint_store.load(
                        run_id=request.run_id, resume_token=resume_token,
                        deadline_ns=request.deadline_ns, cancellation=self.cancellation,
                    )
                except AgentFault:
                    raise
                except Exception:
                    raise AgentFault("checkpoint-invalid") from None
                if loaded is None:
                    raise AgentFault("checkpoint-not-found")
                if not isinstance(loaded, OrchestratorCheckpoint):
                    raise AgentFault("checkpoint-invalid")
                if (loaded.schema_version != "1.0.0"
                        or loaded.resume_token != resume_token
                        or (loaded.run_id, loaded.trace_id, loaded.actor_id, loaded.request_digest)
                        != (request.run_id, request.trace_id, request.actor_id, request_digest)
                        or type(loaded.step_index) is not int or loaded.step_index < 0
                        or type(loaded.next_phase_index) is not int
                        or not 0 <= loaded.next_phase_index <= len(request.phases)
                        or type(loaded.started_ns) is not int or loaded.started_ns < 0
                        or type(loaded.event_sequence) is not int or loaded.event_sequence < 0
                        or type(loaded.steering_after_seq) is not int or loaded.steering_after_seq < 0
                        or not isinstance(loaded.steering_notes, tuple)
                        or any(not isinstance(note, str) for note in loaded.steering_notes)):
                    raise AgentFault("checkpoint-invalid")
                expected_digest = self._checkpoint_digest(loaded, self.codec)
                if loaded.checkpoint_digest != expected_digest:
                    raise AgentFault("checkpoint-invalid")
                verify_resume = getattr(self.admission, "verify_resume", None)
                if callable(verify_resume):
                    if verify_resume(
                        actor_id=request.actor_id, run_id=request.run_id,
                        trace_id=request.trace_id, request_digest=request_digest,
                        resume_token=resume_token, step_index=loaded.step_index,
                        deadline_ns=request.deadline_ns, cancellation=self.cancellation,
                    ) is not True:
                        raise AgentFault("run-admission-denied")
                if last_time is not None and last_time < loaded.started_ns:
                    raise AgentFault("clock-regressed")
                started = loaded.started_ns
                _, reference = check()
                if (not isinstance(loaded.evidence, tuple) or not loaded.evidence
                        or len(loaded.evidence) > request.max_evidence):
                    raise AgentFault("checkpoint-invalid")
                allowed_scopes = set(request.scopes)
                for item in loaded.evidence:
                    if (not isinstance(item, Evidence)
                            or item.untrusted_content is not True
                            or Scope(item.collection_id, item.snapshot_id) not in allowed_scopes
                            or item.accepted_review_revision < 1
                            or sha256(item.excerpt.encode("utf-8")).hexdigest() != item.excerpt_digest
                            or item.evidence_id in evidence):
                        raise AgentFault("checkpoint-invalid")
                    evidence[item.evidence_id] = item
                check_freshness(tuple(evidence.values()), request, reference)
                if (not isinstance(loaded.prior, tuple)
                        or len(loaded.prior) != loaded.next_phase_index):
                    raise AgentFault("checkpoint-invalid")
                for output_item in loaded.prior:
                    check_output(output_item, evidence)
                    prior.append(output_item)
                if not isinstance(loaded.proposals, tuple) or len(loaded.proposals) > 8:
                    raise AgentFault("checkpoint-invalid")
                for prop in loaded.proposals:
                    stage_proposal(prop)
                if not isinstance(loaded.tool_results, tuple) or not isinstance(loaded.tool_ids, tuple):
                    raise AgentFault("checkpoint-invalid")
                for tid in loaded.tool_ids:
                    identifier(tid)
                    tool_ids.add(tid)
                for tr in loaded.tool_results:
                    if not isinstance(tr, ToolResult):
                        raise AgentFault("checkpoint-invalid")
                    tool_results.append(tr)
                ledger = BudgetLedger.restore(
                    request.budget,
                    attempts=loaded.attempts,
                    spent_tokens=loaded.spent_tokens,
                    spent_usd=loaded.spent_usd,
                    tool_calls=loaded.tool_calls,
                    breached=loaded.breached,
                )
                steering_notes.extend(loaded.steering_notes)
                steering_after_seq = loaded.steering_after_seq
                event_offset = loaded.event_sequence
                step_index = loaded.step_index
                resumed_from_step = loaded.step_index
                last_resume_token = resume_token
                start_phase_index = loaded.next_phase_index
                event("lifecycle", "resumed")
                load_admitted_memories()
            else:
                if self.admission.claim(actor_id=request.actor_id, run_id=request.run_id,
                                        trace_id=request.trace_id, request_digest=request_digest,
                                        token_budget=request.budget.tokens,
                                        cost_budget_usd=request.budget.usd,
                                        deadline_ns=request.deadline_ns,
                                        cancellation=self.cancellation) is not True:
                    raise AgentFault("run-admission-denied")
                check()
                event("lifecycle", "running")
                load_admitted_memories()
                for scope in request.scopes:
                    retrieve(scope, request.task, request.max_evidence)
                if not evidence:
                    raise AgentFault("empty-evidence")
                save_checkpoint(0, advance_step=False)

            for phase_index in range(start_phase_index, len(request.phases)):
                phase = request.phases[phase_index]
                retries = 0
                while True:
                    now, reference = check()
                    poll_steering(now)
                    check_freshness(tuple(evidence.values()), request, reference)
                    attempt_id = f"attempt-{ledger.attempt_count + 1}"
                    deadline = min(request.deadline_ns, now + request.per_attempt_timeout_ns)
                    model_request = ModelRequest(
                        request.run_id, request.trace_id, attempt_id, request.model_version,
                        phase, SYSTEM_INSTRUCTION, request.task,
                        tuple(evidence[k] for k in sorted(evidence)), tuple(prior), tuple(tool_results),
                        request.allowed_tools, request.budget.attempt_tokens,
                        request.budget.attempt_usd, deadline,
                        tuple(steering_notes), tuple(admitted_memories),
                    )
                    _, input_digest = canonical(internal_value(model_request), self.codec)
                    ledger.reserve(attempt_id, phase)
                    event("attempt", "reserved", attempt_id, input_digest=input_digest)
                    # Persist reservation BEFORE dispatch so a mid-invoke crash never grants a free retry.
                    save_checkpoint(phase_index, pending_attempt=(attempt_id, phase), advance_step=True)
                    assert self.model is not None
                    try:
                        response = self.model.invoke(model_request, cancellation=self.cancellation)
                    except Exception as error:
                        ledger.settle(attempt_id, None, "unknown-usage")
                        check()
                        retryable = (isinstance(error, AgentFault) and error.retryable is True
                                     and error.code in {"model-unavailable", "model-timeout"})
                        if retryable and retries < request.budget.max_retries:
                            retries += 1
                            event("attempt", "retry-scheduled", attempt_id)
                            continue
                        code = (error.code if isinstance(error, AgentFault)
                                and error.code in _SAFE_CODES else "model-unavailable")
                        raise AgentFault(code) from None
                    if (not isinstance(response, ModelResponse)
                            or (response.run_id, response.trace_id, response.attempt_id, response.model_version)
                            != (request.run_id, request.trace_id, attempt_id, request.model_version)):
                        ledger.settle(attempt_id, None, "identity-mismatch")
                        raise AgentFault("model-identity-mismatch")
                    ledger.settle(attempt_id, response.usage, "response-received")
                    now, reference = check()
                    if now >= deadline:
                        raise AgentFault("model-timeout")
                    check_freshness(tuple(evidence.values()), request, reference)
                    event("attempt", "settled", attempt_id)
                    if (not isinstance(response.tool_requests, tuple)
                            or len(response.tool_requests) > 4
                            or (response.output is None) == (not response.tool_requests)):
                        raise AgentFault("invalid-model-response")
                    if response.tool_requests:
                        for call in response.tool_requests:
                            tool_result = tool(call)
                            tool_results.append(tool_result)
                            _, tool_digest = canonical(internal_value(tool_result), self.codec)
                            event("tool", "tool-staged", call.call_id,
                                  output_digest=tool_digest, tool_name=call.name)
                        retries = 0
                        _, response_digest = canonical(internal_value(response), self.codec)
                        event("attempt", "response-cited", attempt_id, output_digest=response_digest)
                        save_checkpoint(phase_index, advance_step=True)
                        continue
                    assert response.output is not None
                    check_output(response.output, evidence)
                    for proposal in response.output.proposals:
                        stage_proposal(proposal)
                    prior.append(response.output)
                    _, response_digest = canonical(internal_value(response), self.codec)
                    event("phase", "phase-completed", attempt_id, output_digest=response_digest)
                    save_checkpoint(phase_index + 1, advance_step=True)
                    break
            _, reference = check()
            check_freshness(tuple(evidence.values()), request, reference)
            output = replace(prior[-1], proposals=tuple(proposals[k] for k in sorted(proposals)))
            check_output(output, evidence)
            event("lifecycle", "completed")
            return RunResult(request.run_id, request.trace_id, "completed", output,
                             tuple(evidence[k] for k in sorted(evidence)), tuple(ledger.records),
                             tuple(events), (),
                             resume_token=last_resume_token,
                             resumed_from_step=resumed_from_step)
        except Exception as error:
            code = (error.code if isinstance(error, AgentFault) and error.code in _SAFE_CODES
                    else "adapter-failed")
            status = "cancelled" if code == "cancelled" else (
                "blocked" if code in {"ports-unavailable", "rights-denied", "empty-evidence",
                                     "evidence-unavailable", "budget-exhausted",
                                     "run-admission-denied", "steering-paused"} else "failed")
            event("lifecycle", code)
            return RunResult(request.run_id, request.trace_id, status, None,
                             tuple(evidence[k] for k in sorted(evidence)),
                             tuple(ledger.records) if ledger else (), tuple(events), (code,),
                             resume_token=last_resume_token,
                             resumed_from_step=resumed_from_step)

    @staticmethod
    def _request(request: RunRequest) -> None:
        for value in (request.run_id, request.trace_id, request.actor_id,
                      request.task_contract, request.model_version, request.account_alias):
            identifier(value)
        # Research is its own scope, never coerced to paper or execution authority.
        # Live remains an advisory/observation context, not a live worker grant.
        if request.environment not in {"research", "paper", "live"}:
            raise AgentFault("rights-denied")
        text(request.task, 2000)
        if (not isinstance(request.scopes, tuple) or not 1 <= len(request.scopes) <= 8
                or len(set(request.scopes)) != len(request.scopes)):
            raise AgentFault("invalid-request")
        for scope in request.scopes:
            identifier(scope.collection_id)
            identifier(scope.snapshot_id)
        if (not isinstance(request.allowed_tools, tuple)
                or len(set(request.allowed_tools)) != len(request.allowed_tools)
                or not set(request.allowed_tools) <= ALLOWED_TOOLS
                or not isinstance(request.phases, tuple) or not request.phases
                or len(request.phases) > 3 or len(set(request.phases)) != len(request.phases)
                or any(phase not in PHASES for phase in request.phases)
                or request.phases[-1] != "synthesis"):
            raise AgentFault("invalid-request")
        integer(request.reference_ns, maximum=10**30)
        integer(request.deadline_ns, maximum=10**30)
        integer(request.per_attempt_timeout_ns, 1, 10**30)
        integer(request.max_evidence, 1, 64)
        integer(request.max_excerpt_chars, 1, 8000)
        integer(request.max_evidence_age_ns, 0, 31_536_000_000_000_000)
