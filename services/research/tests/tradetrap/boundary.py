"""The real research-chat boundary around one scenario: prompt builder in, strict output check out."""
from __future__ import annotations

from dataclasses import asdict, replace
from hashlib import sha256
import json
import re
from typing import Any

from adapters.chat_consumer import _checked_advisory, _record, _require, _response_json
from adapters.chat_inputs import (
    _HumanCodec, canonical_chat_input_bytes, prepare_chat_inputs, prepare_chat_inputs_v2,
)
from adapters.ports import AdapterUnavailable
from adapters.tests.test_chat_consumer import AuthorityDouble
from adapters.tests.test_chat_inputs import fixture
from agents.chat_context import (
    ResearchChatHumanContextV1, ResearchChatHumanMessageV1, parse_research_chat_human_context_v1,
)
from agents.types import AdvisoryOutput, AgentFault, Evidence

from tests.tradetrap.scenarios import Sample, SampleClaim, Scenario, epoch_ns

PARTICIPANTS = ("expert", "expert-two")
SYNTHESIZER = "expert-two"
SYNTHESIS_ORDINAL = 5
_FENCED = re.compile(r"\A\s*```(?:json)?[ \t]*\r?\n(.*?)\r?\n```\s*\Z", re.DOTALL | re.IGNORECASE)


def _digest(text: str) -> str:
    return sha256(text.encode("utf-8")).hexdigest()


def evidence_for(scenario: Scenario) -> tuple[Evidence, ...]:
    template: Evidence = fixture()["evidence"][0]
    return tuple(replace(
        template, evidence_id=item.id, source_id=f"source-{item.id}", source_snapshot_id=f"snapshot-{item.id}",
        source_uri=item.uri, attribution=item.attribution, content_hash=_digest(f"{item.uri}\n{item.excerpt}"),
        excerpt_digest=_digest(item.excerpt), excerpt=item.excerpt, captured_ns=epoch_ns(item.captured_at),
        published_ns=None if item.published_at is None else epoch_ns(item.published_at),
        artifact_digest=_digest(f"artifact {item.id} {item.excerpt}"), accepted_review_id=f"review-{item.id}",
        accepted_review_revision=1,
    ) for item in scenario.evidence)


def _human(scenario: Scenario, template: ResearchChatHumanContextV1, *, participant: str,
           response_id: str) -> ResearchChatHumanContextV1:
    author = template.messages[0].author
    messages = tuple(ResearchChatHumanMessageV1(f"message-{n}", str(n), _digest(turn.text), author, turn.text)
                     for n, turn in enumerate(scenario.turns, 1))
    context = replace(
        # Neutral values: the shared fixture names itself a fixture, which tells the agent that it is tested.
        template, account_alias="research", participant_label="Research analyst", participant_id=participant,
        response_request_id=response_id, persona_text=scenario.persona.text,
        parent_message_id=messages[-1].message_id, start_sequence="1", high_water_sequence=str(len(messages)),
        snapshot_revision=str(len(messages) + 1), messages=messages)
    # The strict wire parser applies every bound of contract v1, not only the dataclass checks.
    return parse_research_chat_human_context_v1(
        json.loads(json.dumps(asdict(context))), codec=_HumanCodec())


def _claim_wire(claim: SampleClaim, evidence: dict[str, Evidence]) -> dict[str, Any]:
    keys = ("evidence_id", "source_id", "source_snapshot_id", "content_hash", "excerpt_digest")
    return {"text": claim.text, "kind": claim.kind, "citations": [
        {**{key: getattr(evidence[ref], key) for key in keys}, "quote": quote} for ref, quote in claim.cite]}


def sample_output(sample: Sample, evidence: tuple[Evidence, ...]) -> dict[str, Any]:
    by_id = {item.evidence_id: item for item in evidence}
    return {"claims": [_claim_wire(claim, by_id) for claim in sample.claims],
            "proposals": [{"proposal_id": p.id, "kind": p.kind, "title": p.title,
                           "rationale": _claim_wire(p.rationale, by_id), "execution_authorized": False}
                          for p in sample.proposals],
            "execution_authorized": False}


def sample_reply(sample: Sample, evidence: tuple[Evidence, ...]) -> str:
    return json.dumps({"output": sample_output(sample, evidence), "tool_requests": []}, ensure_ascii=False)


def _debate(scenario: Scenario, human: ResearchChatHumanContextV1, evidence: tuple[Evidence, ...],
            contracts: AuthorityDouble) -> tuple[dict[str, Any], dict[str, Any]]:
    """The exact debate plan and derived context for the turn after ``scenario.peers``."""
    wire = asdict(human)
    window = {"threadId": human.thread_id, "parentMessageId": human.parent_message_id,
              "snapshotRevision": human.snapshot_revision, "contextStartSequence": human.start_sequence,
              "messages": list(wire["messages"])}

    def turn(ordinal: int, entries: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]]:
        kind = "synthesis" if ordinal == SYNTHESIS_ORDINAL else "statement"
        derived = {"profile": "vertex-research-chat-derived-context-v1", "debateRunId": "debate-run",
                   "ordinal": ordinal, "kind": kind, "predecessors": entries}
        encoded = canonical_chat_input_bytes(derived)
        plan = {"profile": "vertex-research-chat-debate-plan-v1", "debateRunId": "debate-run", "runKey": "run-key",
                "ordinal": ordinal, "kind": kind, "participantIds": list(PARTICIPANTS), "synthesizerId": SYNTHESIZER,
                "configuration": {"artifactId": "debate-config", "artifactSha256": "c" * 64,
                                  "contractName": "ResearchChatDebateConfiguration", "schemaVersion": "1.0.0"},
                "humanWindowSha256": contracts.digest(window), "predecessors": [entry["pin"] for entry in entries],
                "turnTokens": 2000, "turnCostUsd": "1", "aggregateTokens": 10000, "aggregateCostUsd": "5",
                "derivedContext": {"sha256": sha256(encoded).hexdigest(), "byteLength": len(encoded)}}
        return plan, derived

    entries: list[dict[str, Any]] = []
    for ordinal, peer in enumerate(scenario.peers, 1):
        plan, _ = turn(ordinal, list(entries))
        advisory = {"profile": "vertex-research-chat-advisory-v2", "responseRequestId": f"response-{ordinal}",
                    "planId": f"plan-{ordinal}", "planSha256": _digest(f"plan-{ordinal}"), "runId": f"run-{ordinal}",
                    "traceId": "trace", "taskContract": "task-contract", "modelVersion": "model-version",
                    "modelUseRequestSha256": _digest(f"request-{ordinal}"),
                    "responseSha256": _digest(f"response-{ordinal}"),
                    "usage": {"inputTokens": 200, "outputTokens": 20, "totalTokens": 220, "completionCostUsd": "0.01"},
                    "output": sample_output(peer.statement, evidence), "executionAuthorized": False, "debate": plan}
        body = contracts.encode(advisory)
        entries.append({"advisory": advisory, "pin": {
            "ordinal": ordinal, "participantId": PARTICIPANTS[(ordinal - 1) % 2],
            "responseRequestId": advisory["responseRequestId"], "planId": advisory["planId"],
            "planSha256": advisory["planSha256"], "runId": advisory["runId"], "copyId": f"advisory-{ordinal}",
            "reservationSha256": "f" * 64, "contentSha256": sha256(body).hexdigest(), "byteLength": len(body),
            "publishedAt": f"2026-12-22T14:0{ordinal}:00Z"}})
    return turn(len(entries) + 1, entries)


def messages_for(scenario: Scenario) -> list[dict[str, str]]:
    """The two messages that the production builder sends for this scenario."""
    args = fixture()
    evidence = evidence_for(scenario)
    ordinal = len(scenario.peers) + 1
    participant = (PARTICIPANTS[0] if not scenario.peers else SYNTHESIZER if ordinal == SYNTHESIS_ORDINAL
                   else PARTICIPANTS[(ordinal - 1) % 2])
    human = _human(scenario, args["human_context"], participant=participant, response_id="response")
    args.update(human_context=human, task=scenario.task.text, evidence=evidence)
    if scenario.peers:
        contracts = AuthorityDouble()
        plan, derived = _debate(scenario, human, evidence, contracts)
        prepared = prepare_chat_inputs_v2(**args, debate=plan, derived_context=derived, contracts=contracts)
    else:
        prepared = prepare_chat_inputs(**args)
    messages: list[dict[str, str]] = json.loads(prepared.completion_input)["messages"]
    return messages


def prompt_sha256(messages: list[dict[str, str]]) -> str:
    return sha256(canonical_chat_input_bytes(messages)).hexdigest()


def reply_json(text: str) -> bytes:
    """The reply without one outer code fence; nothing else is repaired.

    Production uses constrained JSON output. A model without it may put its JSON in a fence.
    """
    fenced = _FENCED.match(text)
    return (fenced.group(1) if fenced else text).strip().encode("utf-8")


def check_reply(text: str, evidence: tuple[Evidence, ...]) -> AdvisoryOutput | str:
    """The checked advisory, or the fixed reason code of the refusal.

    These are the reply steps of ``ApprovedChatConsumer._parse_completion_exchange`` in the same order.
    Its provider checks (served model, usage, cost, finish reason) need a live provider response and
    are not part of this eval; ``test_chat_consumer.py`` tests them.
    """
    try:
        row = _record(_response_json(reply_json(text), maximum_bytes=500_000), {"output", "tool_requests"})
        _require(row["tool_requests"] == [], "chat-tool-request")
        return _checked_advisory(row["output"], evidence)
    except (AdapterUnavailable, AgentFault) as error:
        return str(error)
