"""Context-isolated research subagent coordinator with strict budget, scope, and depth bounds.

Each subagent runs sequentially inside a fresh ResearchOrchestrator invocation with:
- Zero parent transcript or sibling evidence bleed (strict context isolation).
- Strict subset of parent scopes and allowed tools.
- Cumulative integer deduction of tokens, USD (usd_units), attempts, retries, and tool calls.
- Hard depth=1 cap (no recursive subagent spawning).
- Compact cited handoff (SubagentResult) bounded to MAX_SUBAGENT_SUMMARY_CHARS.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Sequence

from .budget import BudgetLedger, usd_text, usd_units
from .evidence import identifier, text
from .memory import MemoryPolicy, MemoryPort
from .orchestrator import ResearchOrchestrator
from .ports import (
    Cancellation,
    CanonicalCodec,
    ModelPort,
    RetrievalPort,
    RightsPort,
    RunAdmission,
    TimePort,
    Validator,
)
from .steering import SteeringPort
from .types import (
    PHASES,
    AgentFault,
    Budget,
    Claim,
    Evidence,
    Proposal,
    RunRequest,
    RunResult,
    Scope,
)

MAX_SUBAGENTS_PER_RUN = 6
MAX_SUBAGENT_DEPTH = 1
MAX_SUBAGENT_SUMMARY_CHARS = 2000


@dataclass(frozen=True)
class SubagentBrief:
    subagent_id: str
    goal: str
    scopes: tuple[Scope, ...]
    allowed_tools: tuple[str, ...]
    budget: Budget
    deadline_ns: int
    depth: int = 1
    phases: tuple[str, ...] = ("analyst", "synthesis")
    memory_scope_key: str | None = None


@dataclass(frozen=True)
class SubagentResult:
    subagent_id: str
    run_id: str
    trace_id: str
    status: str
    summary_text: str
    claims: tuple[Claim, ...]
    proposals: tuple[Proposal, ...]
    citation_ids: tuple[str, ...]
    admitted_evidence: tuple[Evidence, ...]
    tokens_used: int
    cost_usd: str
    error_codes: tuple[str, ...]
    acknowledged_steering_seqs: tuple[int, ...]
    execution_authorized: bool = False


OrchestratorFactory = Callable[
    [SteeringPort | None, str, MemoryPort | None, MemoryPolicy | None, str | None],
    ResearchOrchestrator,
]


def _compact_summary(claims: tuple[Claim, ...], max_chars: int) -> str:
    if not claims:
        return ""
    parts: list[str] = []
    used = 0
    for claim in claims:
        piece = f"[{claim.kind}] {claim.text}"
        sep = "\n" if parts else ""
        if used + len(sep) + len(piece) > max_chars:
            remaining = max_chars - used - len(sep)
            if remaining > 3:
                parts.append(piece[: remaining - 3] + "...")
            break
        parts.append(piece)
        used += len(sep) + len(piece)
    return "\n".join(parts)


class SubagentCoordinator:
    """Dispatches bounded, context-isolated research subagents sequentially."""

    def __init__(
        self,
        *,
        parent_request: RunRequest,
        model: ModelPort | None,
        retrieval: RetrievalPort | None,
        validator: Validator | None,
        codec: CanonicalCodec | None,
        rights: RightsPort | None,
        time: TimePort,
        cancellation: Cancellation,
        authorization: object,
        admission: RunAdmission | None = None,
        steering: SteeringPort | None = None,
        memory: MemoryPort | None = None,
        memory_policy: MemoryPolicy | None = None,
        orchestrator_factory: OrchestratorFactory | None = None,
    ) -> None:
        self._parent = parent_request
        self._model = model
        self._retrieval = retrieval
        self._validator = validator
        self._codec = codec
        self._rights = rights
        self._time = time
        self._cancellation = cancellation
        self._authorization = authorization
        self._admission = admission
        self._steering = steering
        self._memory = memory
        self._memory_policy = memory_policy
        self._factory = orchestrator_factory

    def _build_orchestrator(
        self, memory_scope_key: str | None
    ) -> ResearchOrchestrator:
        if self._factory is not None:
            return self._factory(
                self._steering,
                self._parent.run_id,
                self._memory,
                self._memory_policy,
                memory_scope_key,
            )
        return ResearchOrchestrator(
            model=self._model,
            retrieval=self._retrieval,
            validator=self._validator,
            codec=self._codec,
            rights=self._rights,
            time=self._time,
            cancellation=self._cancellation,
            authorization=self._authorization,
            admission=self._admission,
            steering=self._steering,
            parent_run_id=self._parent.run_id,
            memory=self._memory,
            memory_policy=self._memory_policy,
            memory_scope_key=memory_scope_key,
        )

    def _validate_briefs(self, briefs: Sequence[SubagentBrief]) -> None:
        if len(briefs) == 0 or len(briefs) > MAX_SUBAGENTS_PER_RUN:
            raise AgentFault("subagent-budget-exceeded")
        parent_scopes = set(self._parent.scopes)
        parent_tools = set(self._parent.allowed_tools)
        parent_usd = usd_units(self._parent.budget.usd)
        seen_ids: set[str] = set()
        total_tokens = 0
        total_usd = 0
        total_tools = 0
        total_attempts = 0
        total_retries = 0
        for brief in briefs:
            identifier(brief.subagent_id)
            if brief.subagent_id in seen_ids:
                raise AgentFault("invalid-request")
            seen_ids.add(brief.subagent_id)
            if type(brief.depth) is not int or brief.depth != MAX_SUBAGENT_DEPTH:
                raise AgentFault("subagent-depth-exceeded")
            text(brief.goal, 1000)
            if not brief.scopes or not set(brief.scopes) <= parent_scopes:
                raise AgentFault("subagent-scope-denied")
            if not set(brief.allowed_tools) <= parent_tools:
                raise AgentFault("subagent-scope-denied")
            if (
                type(brief.deadline_ns) is not int
                or brief.deadline_ns > self._parent.deadline_ns
            ):
                raise AgentFault("subagent-budget-exceeded")
            if (
                not brief.phases
                or len(set(brief.phases)) != len(brief.phases)
                or any(phase not in PHASES for phase in brief.phases)
            ):
                raise AgentFault("invalid-request")
            identifier(f"{self._parent.run_id}-sub-{brief.subagent_id}")
            identifier(f"{self._parent.trace_id}-sub-{brief.subagent_id}")
            BudgetLedger(brief.budget)
            total_tokens += brief.budget.tokens
            total_usd += usd_units(brief.budget.usd)
            total_tools += brief.budget.max_tool_calls
            total_attempts += brief.budget.max_attempts
            total_retries += brief.budget.max_retries
        if (
            total_tokens > self._parent.budget.tokens
            or total_usd > parent_usd
            or total_tools > self._parent.budget.max_tool_calls
            or total_attempts > self._parent.budget.max_attempts
            or total_retries > self._parent.budget.max_retries
        ):
            raise AgentFault("subagent-budget-exceeded")

    def run_all(self, briefs: Sequence[SubagentBrief]) -> tuple[SubagentResult, ...]:
        self._validate_briefs(briefs)
        results: list[SubagentResult] = []
        for brief in briefs:
            child_run_id = f"{self._parent.run_id}-sub-{brief.subagent_id}"
            child_trace_id = f"{self._parent.trace_id}-sub-{brief.subagent_id}"
            child_request = RunRequest(
                run_id=child_run_id,
                trace_id=child_trace_id,
                actor_id=self._parent.actor_id,
                task_contract=self._parent.task_contract,
                task=brief.goal,
                model_version=self._parent.model_version,
                scopes=brief.scopes,
                budget=brief.budget,
                reference_ns=self._parent.reference_ns,
                deadline_ns=brief.deadline_ns,
                per_attempt_timeout_ns=min(
                    self._parent.per_attempt_timeout_ns,
                    max(1, brief.deadline_ns - self._time.now_ns()),
                ),
                account_alias=self._parent.account_alias,
                environment=self._parent.environment,
                allowed_tools=brief.allowed_tools,
                phases=brief.phases,
                max_evidence=self._parent.max_evidence,
                max_excerpt_chars=self._parent.max_excerpt_chars,
                max_evidence_age_ns=self._parent.max_evidence_age_ns,
            )
            orchestrator = self._build_orchestrator(brief.memory_scope_key)
            run_result: RunResult = orchestrator.run(child_request)
            tokens_used = sum(rec.charged_tokens for rec in run_result.attempts)
            cost_units = sum(usd_units(rec.charged_usd) for rec in run_result.attempts)
            claims = run_result.output.claims if run_result.output is not None else ()
            proposals = (
                run_result.output.proposals if run_result.output is not None else ()
            )
            citation_ids = tuple(
                sorted(
                    {
                        c.evidence_id
                        for claim in claims
                        for c in claim.citations
                    }
                )
            )
            acked_seqs = tuple(
                int(ev.attempt_id.split("steering-seq-", 1)[1])
                for ev in run_result.events
                if ev.attempt_id is not None
                and ev.attempt_id.startswith("steering-seq-")
            )
            results.append(
                SubagentResult(
                    subagent_id=brief.subagent_id,
                    run_id=child_run_id,
                    trace_id=child_trace_id,
                    status=run_result.status,
                    summary_text=_compact_summary(claims, MAX_SUBAGENT_SUMMARY_CHARS),
                    claims=claims,
                    proposals=proposals,
                    citation_ids=citation_ids,
                    admitted_evidence=run_result.evidence,
                    tokens_used=tokens_used,
                    cost_usd=usd_text(cost_units),
                    error_codes=run_result.errors,
                    acknowledged_steering_seqs=acked_seqs,
                    execution_authorized=False,
                )
            )
        return tuple(results)
