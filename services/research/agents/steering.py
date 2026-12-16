"""Dynamic parent-to-child steering port, in-memory bus, and HTTP control-plane bridge.

Directives stay strictly within the untrusted user-data envelope and never mutate
SYSTEM_INSTRUCTION, expand allowed_tools/scopes, or authorize execution.
"""
from __future__ import annotations

from dataclasses import dataclass
import threading
from typing import Any, Literal, Mapping, Protocol

from .evidence import identifier
from .memory import HttpJsonTransport, contains_sensitive_text
from .types import AgentFault

SteeringKind = Literal["focus", "constrain", "reprioritize", "pause", "cancel"]
SteeringAckStatus = Literal["acknowledged", "rejected"]

VALID_STEERING_KINDS: frozenset[str] = frozenset(
    {"focus", "constrain", "reprioritize", "pause", "cancel"}
)
MAX_STEERING_INSTRUCTION_CHARS = 1000


@dataclass(frozen=True)
class SteeringDirective:
    directive_id: str
    parent_run_id: str
    child_run_id: str
    seq: int
    kind: SteeringKind
    instruction: str
    expires_ns: int | None = None


@dataclass(frozen=True)
class SteeringAck:
    directive_id: str
    child_run_id: str
    seq: int
    status: SteeringAckStatus


class SteeringPort(Protocol):
    def poll(
        self,
        *,
        parent_run_id: str,
        child_run_id: str,
        after_seq: int,
        now_ns: int,
    ) -> tuple[SteeringDirective, ...]: ...

    def acknowledge(self, ack: SteeringAck) -> None: ...


def validate_steering_instruction(instruction: str) -> str:
    if (
        not isinstance(instruction, str)
        or not 1 <= len(instruction.strip()) <= MAX_STEERING_INSTRUCTION_CHARS
        or contains_sensitive_text(instruction)
    ):
        raise AgentFault("invalid-request")
    return instruction.strip()


class InMemorySteeringBus:
    """Thread-safe monotonic steering bus for deterministic unit tests and in-process subagents."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seq_by_parent: dict[str, int] = {}
        self._directives: list[SteeringDirective] = []
        self._acks: dict[str, SteeringAck] = {}

    def send(
        self,
        *,
        parent_run_id: str,
        child_run_id: str,
        kind: SteeringKind,
        instruction: str,
        expires_ns: int | None = None,
    ) -> SteeringDirective:
        identifier(parent_run_id)
        identifier(child_run_id)
        if kind not in VALID_STEERING_KINDS:
            raise AgentFault("invalid-request")
        cleaned = validate_steering_instruction(instruction)
        with self._lock:
            seq = self._seq_by_parent.get(parent_run_id, 0) + 1
            self._seq_by_parent[parent_run_id] = seq
            directive = SteeringDirective(
                directive_id=f"steer-{parent_run_id}-{seq}",
                parent_run_id=parent_run_id,
                child_run_id=child_run_id,
                seq=seq,
                kind=kind,
                instruction=cleaned,
                expires_ns=expires_ns,
            )
            self._directives.append(directive)
            return directive

    def poll(
        self,
        *,
        parent_run_id: str,
        child_run_id: str,
        after_seq: int,
        now_ns: int,
    ) -> tuple[SteeringDirective, ...]:
        with self._lock:
            matched = [
                item
                for item in self._directives
                if item.parent_run_id == parent_run_id
                and item.child_run_id == child_run_id
                and item.seq > after_seq
                and item.directive_id not in self._acks
                and (item.expires_ns is None or item.expires_ns > now_ns)
            ]
            matched.sort(key=lambda item: item.seq)
            return tuple(matched)

    def acknowledge(self, ack: SteeringAck) -> None:
        with self._lock:
            self._acks[ack.directive_id] = ack

    def acknowledgements(self) -> tuple[SteeringAck, ...]:
        with self._lock:
            return tuple(self._acks.values())


class HttpSteeringPort:
    """Injected-transport bridge from Python child runs to TypeScript agentProduction.steering.*."""

    def __init__(self, *, transport: HttpJsonTransport) -> None:
        self._transport = transport

    def poll(
        self,
        *,
        parent_run_id: str,
        child_run_id: str,
        after_seq: int,
        now_ns: int,
    ) -> tuple[SteeringDirective, ...]:
        del now_ns  # Server filters expired directives.
        identifier(parent_run_id)
        identifier(child_run_id)
        response = self._transport(
            "GET",
            "/api/openapi/agent-production/steering",
            {
                "parentRunId": parent_run_id,
                "childRunId": child_run_id,
                "status": "pending",
                "afterSeq": after_seq,
                "limit": 50,
            },
        )
        directives: list[SteeringDirective] = []
        for row in response.get("directives", ()):
            kind = str(row["kind"])
            if kind not in VALID_STEERING_KINDS:
                continue
            directive_id = identifier(str(row["id"]))
            row_parent = identifier(str(row["parentRunId"]))
            row_child = identifier(str(row["childRunId"]))
            seq = int(row["seq"])
            if (
                row_parent != parent_run_id
                or row_child != child_run_id
                or seq <= after_seq
            ):
                continue
            directives.append(
                SteeringDirective(
                    directive_id=directive_id,
                    parent_run_id=row_parent,
                    child_run_id=row_child,
                    seq=seq,
                    kind=kind,  # type: ignore[arg-type]
                    instruction=validate_steering_instruction(str(row["instruction"])),
                    expires_ns=None,
                )
            )
        directives.sort(key=lambda item: item.seq)
        return tuple(directives)

    def acknowledge(self, ack: SteeringAck) -> None:
        directive_id = identifier(ack.directive_id)
        child_run_id = identifier(ack.child_run_id)
        self._transport(
            "POST",
            f"/api/openapi/agent-production/steering/{directive_id}/acknowledge",
            {"acknowledgedBy": child_run_id},
        )
