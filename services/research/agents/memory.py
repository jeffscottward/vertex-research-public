"""Explicit, policy-guarded, operator-accessible long-term agent memory and rollout client.

Agno SDK ambient memory (AgnoCall.memory_enabled) stays unconditionally False and
benchmark runners keep memory=False. Admitted memory entries are strictly read-only
by default, redacted against credentials/PII/IBKR account IDs, and delivered only
inside the untrusted user-data envelope of ModelRequest.
"""
from __future__ import annotations

from datetime import datetime, timezone
from dataclasses import dataclass
import re
from typing import Any, Callable, Mapping, Protocol, Sequence

from .evidence import identifier
from .types import AgentFault


# Aligned 1:1 with packages/api/src/agent-production-alerts.ts containsDisallowedAgentText.
_CREDENTIAL_PATTERN = re.compile(
    r"(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}"
    r"|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/=-]{16,}|Basic\s+[A-Za-z0-9+/=]{16,}"
    r"|-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----)",
    re.IGNORECASE,
)
_IBKR_ACCOUNT_PATTERN = re.compile(r"\b(?:DU|DF|U|F)\d{5,9}\b", re.IGNORECASE)
_EMAIL_PATTERN = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
_JWT_PATTERN = re.compile(
    r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"
)
_URL_USERINFO_PATTERN = re.compile(r"://[^/\s@]+:[^/\s@]+@")
_TAILNET_HOST_PATTERN = re.compile(r"\.ts\.net\b", re.IGNORECASE)
_CONTROL_OR_BIDI_PATTERN = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]"
)

_NAMESPACE_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_SCOPE_KEY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$")
_ENTRY_KEY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


def contains_sensitive_text(value: str) -> bool:
    """Return True if value contains credentials, IBKR IDs, emails, JWTs, or control/bidi chars."""
    if not isinstance(value, str):
        return True
    return bool(
        _CREDENTIAL_PATTERN.search(value)
        or _IBKR_ACCOUNT_PATTERN.search(value)
        or _EMAIL_PATTERN.search(value)
        or _JWT_PATTERN.search(value)
        or _URL_USERINFO_PATTERN.search(value)
        or _TAILNET_HOST_PATTERN.search(value)
        or _CONTROL_OR_BIDI_PATTERN.search(value)
    )


@dataclass(frozen=True)
class MemoryPolicy:
    """Explicit opt-in memory policy; defaults fail closed (disabled, read-only, no disclosure)."""

    enabled: bool = False
    allowed_namespaces: tuple[str, ...] = ()
    max_entries: int = 8
    max_total_chars: int = 4000
    allow_writes: bool = False
    allow_external_disclosure: bool = False
    require_redaction: bool = True

    def __post_init__(self) -> None:
        if type(self.enabled) is not bool or type(self.allow_writes) is not bool:
            raise AgentFault("memory-policy-denied")
        if type(self.allow_external_disclosure) is not bool or type(self.require_redaction) is not bool:
            raise AgentFault("memory-policy-denied")
        if type(self.max_entries) is not int or not 1 <= self.max_entries <= 32:
            raise AgentFault("memory-policy-denied")
        if type(self.max_total_chars) is not int or not 100 <= self.max_total_chars <= 16_000:
            raise AgentFault("memory-policy-denied")
        for ns in self.allowed_namespaces:
            if not isinstance(ns, str) or not _NAMESPACE_PATTERN.match(ns):
                raise AgentFault("memory-policy-denied")


@dataclass(frozen=True)
class MemoryEntry:
    entry_id: str
    namespace: str
    scope_key: str
    entry_key: str
    summary: str
    tags: tuple[str, ...] = ()
    confidence: float = 1.0
    expires_ns: int | None = None

    def to_untrusted_payload(self) -> dict[str, Any]:
        return {
            "entry_id": self.entry_id,
            "namespace": self.namespace,
            "scope_key": self.scope_key,
            "entry_key": self.entry_key,
            "summary": self.summary,
            "tags": list(self.tags),
            "confidence": self.confidence,
            "untrusted_content": True,
            "execution_authorized": False,
        }


class MemoryPort(Protocol):
    def read_entries(
        self,
        *,
        namespaces: tuple[str, ...],
        scope_key: str | None,
        now_ns: int,
        limit: int,
    ) -> tuple[MemoryEntry, ...]: ...

    def write_entry(self, entry: MemoryEntry) -> MemoryEntry: ...


class InMemoryMemoryStore:
    """Deterministic in-memory MemoryPort for isolated tests and local composition."""

    def __init__(self, initial: Sequence[MemoryEntry] = ()) -> None:
        self._entries: dict[tuple[str, str, str], MemoryEntry] = {}
        for item in initial:
            self.write_entry(item)

    def read_entries(
        self,
        *,
        namespaces: tuple[str, ...],
        scope_key: str | None,
        now_ns: int,
        limit: int,
    ) -> tuple[MemoryEntry, ...]:
        allowed = set(namespaces)
        matches = [
            entry
            for entry in self._entries.values()
            if entry.namespace in allowed
            and (scope_key is None or entry.scope_key in {scope_key, "global"})
            and (entry.expires_ns is None or entry.expires_ns > now_ns)
        ]
        matches.sort(key=lambda item: (-item.confidence, item.entry_id))
        return tuple(matches[: max(0, limit)])

    def write_entry(self, entry: MemoryEntry) -> MemoryEntry:
        self._entries[(entry.namespace, entry.scope_key, entry.entry_key)] = entry
        return entry


def _validate_entry(entry: MemoryEntry, *, require_redaction: bool) -> None:
    identifier(entry.entry_id)
    if not _NAMESPACE_PATTERN.match(entry.namespace):
        raise AgentFault("memory-policy-denied")
    if not _SCOPE_KEY_PATTERN.match(entry.scope_key):
        raise AgentFault("memory-policy-denied")
    if not _ENTRY_KEY_PATTERN.match(entry.entry_key):
        raise AgentFault("memory-policy-denied")
    if not isinstance(entry.summary, str) or not 1 <= len(entry.summary.strip()) <= 2000:
        raise AgentFault("memory-policy-denied")
    if not isinstance(entry.confidence, (int, float)) or isinstance(entry.confidence, bool):
        raise AgentFault("memory-policy-denied")
    if not 0.0 <= float(entry.confidence) <= 1.0:
        raise AgentFault("memory-policy-denied")
    if len(entry.tags) > 12:
        raise AgentFault("memory-policy-denied")
    for tag in entry.tags:
        if not isinstance(tag, str) or not 1 <= len(tag.strip()) <= 48:
            raise AgentFault("memory-policy-denied")
    if require_redaction:
        if (
            contains_sensitive_text(entry.summary)
            or contains_sensitive_text(entry.scope_key)
            or contains_sensitive_text(entry.entry_key)
            or any(contains_sensitive_text(tag) for tag in entry.tags)
        ):
            raise AgentFault("memory-policy-denied")


class PolicyGuardedMemoryPort:
    """Enforces MemoryPolicy bounds, namespace allowlists, TTLs, and redaction."""

    def __init__(self, *, store: MemoryPort, policy: MemoryPolicy) -> None:
        self._store = store
        self.policy = policy

    def read_entries(
        self,
        *,
        namespaces: tuple[str, ...],
        scope_key: str | None,
        now_ns: int,
        limit: int,
    ) -> tuple[MemoryEntry, ...]:
        if not self.policy.enabled:
            return ()
        if not self.policy.allow_external_disclosure:
            raise AgentFault("memory-policy-denied")
        allowed = set(self.policy.allowed_namespaces)
        requested = tuple(ns for ns in namespaces if ns in allowed)
        if not requested:
            return ()
        effective_limit = min(max(0, limit), self.policy.max_entries)
        raw = self._store.read_entries(
            namespaces=requested,
            scope_key=scope_key,
            now_ns=now_ns,
            limit=effective_limit,
        )
        valid: list[MemoryEntry] = []
        for entry in raw:
            if entry.namespace not in allowed:
                raise AgentFault("memory-policy-denied")
            if entry.expires_ns is not None and entry.expires_ns <= now_ns:
                continue
            _validate_entry(entry, require_redaction=self.policy.require_redaction)
            valid.append(entry)
        valid.sort(key=lambda item: (-item.confidence, item.entry_id))
        admitted: list[MemoryEntry] = []
        used_chars = 0
        for entry in valid:
            if len(admitted) >= effective_limit:
                break
            item_chars = (
                len(entry.summary)
                + len(entry.entry_key)
                + len(entry.namespace)
                + len(entry.scope_key)
                + sum(len(tag) for tag in entry.tags)
            )
            if used_chars + item_chars > self.policy.max_total_chars:
                continue
            used_chars += item_chars
            admitted.append(entry)
        return tuple(admitted)

    def write_entry(self, entry: MemoryEntry) -> MemoryEntry:
        if not self.policy.enabled or not self.policy.allow_writes:
            raise AgentFault("memory-policy-denied")
        if entry.namespace not in set(self.policy.allowed_namespaces):
            raise AgentFault("memory-policy-denied")
        _validate_entry(entry, require_redaction=self.policy.require_redaction)
        return self._store.write_entry(entry)


HttpJsonTransport = Callable[
    [str, str, Mapping[str, Any] | None], Mapping[str, Any]
]


def _ns_to_iso(ns: int | None) -> str | None:
    if ns is None:
        return None
    dt = datetime.fromtimestamp(ns / 1_000_000_000, tz=timezone.utc)
    return dt.isoformat().replace("+00:00", "Z")


def _iso_to_ns(raw: Any) -> int | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1_000_000_000)


class HttpMemoryPort:
    """Injected-transport bridge from Python workers to TypeScript agentProduction.memory.*."""

    def __init__(self, *, transport: HttpJsonTransport) -> None:
        self._transport = transport

    def read_entries(
        self,
        *,
        namespaces: tuple[str, ...],
        scope_key: str | None,
        now_ns: int,
        limit: int,
    ) -> tuple[MemoryEntry, ...]:
        del now_ns  # Server filters expired entries using authoritative clock.
        if limit <= 0 or not namespaces:
            return ()
        capped_limit = min(limit, 200)
        scope_queries: tuple[str | None, ...] = (
            (scope_key, "global")
            if scope_key is not None and scope_key != "global"
            else (scope_key,)
        )
        seen_ids: set[str] = set()
        entries: list[MemoryEntry] = []
        for namespace in namespaces:
            for query_scope in scope_queries:
                params: dict[str, Any] = {
                    "namespace": namespace,
                    "limit": capped_limit,
                }
                if query_scope is not None:
                    params["scopeKey"] = query_scope
                response = self._transport(
                    "GET", "/api/openapi/agent-production/memory", params
                )
                for row in response.get("entries", ()):
                    entry_id = str(row["id"])
                    if entry_id in seen_ids:
                        continue
                    seen_ids.add(entry_id)
                    entries.append(
                        MemoryEntry(
                            entry_id=entry_id,
                            namespace=str(row["namespace"]),
                            scope_key=str(row["scopeKey"]),
                            entry_key=str(row["entryKey"]),
                            summary=str(row["summary"]),
                            tags=tuple(str(t) for t in row.get("tags", ())),
                            confidence=float(row.get("confidence", 1.0)),
                            expires_ns=_iso_to_ns(row.get("expiresAt")),
                        )
                    )
        entries.sort(key=lambda item: (-item.confidence, item.entry_id))
        return tuple(entries[:limit])

    def write_entry(self, entry: MemoryEntry) -> MemoryEntry:
        payload: dict[str, Any] = {
            "namespace": entry.namespace,
            "scopeKey": entry.scope_key,
            "entryKey": entry.entry_key,
            "summary": entry.summary,
            "tags": list(entry.tags),
            "confidence": entry.confidence,
        }
        if entry.expires_ns is not None:
            payload["expiresAt"] = _ns_to_iso(entry.expires_ns)
        response = self._transport(
            "POST",
            "/api/openapi/agent-production/memory",
            payload,
        )
        row = response["entry"]
        return MemoryEntry(
            entry_id=str(row["id"]),
            namespace=str(row["namespace"]),
            scope_key=str(row["scopeKey"]),
            entry_key=str(row["entryKey"]),
            summary=str(row["summary"]),
            tags=tuple(str(t) for t in row.get("tags", ())),
            confidence=float(row.get("confidence", 1.0)),
            expires_ns=(
                _iso_to_ns(row.get("expiresAt"))
                if "expiresAt" in row
                else entry.expires_ns
            ),
        )


@dataclass(frozen=True)
class RolloutAssignment:
    experiment_key: str
    variant_name: str
    bucket: int
    matched_override: bool
    model: str | None = None
    prompt_version: str | None = None
    toolset_version: str | None = None


class HttpRolloutClient:
    """Injected-transport client resolving active Postgres A/B rollouts via agentProduction.rollouts.assign."""

    def __init__(self, *, transport: HttpJsonTransport) -> None:
        self._transport = transport

    def assign(
        self, *, target_framework: str, subject_id: str
    ) -> RolloutAssignment | None:
        response = self._transport(
            "POST",
            "/api/openapi/agent-production/rollouts/assign",
            {"targetFramework": target_framework, "subjectId": subject_id},
        )
        raw = response.get("assignment")
        if raw is None:
            return None
        variant = raw["variant"]
        return RolloutAssignment(
            experiment_key=str(raw["experimentKey"]),
            variant_name=str(variant["name"]),
            bucket=int(raw["bucket"]),
            matched_override=bool(raw["matchedOverride"]),
            model=variant.get("model"),
            prompt_version=variant.get("promptVersion"),
            toolset_version=variant.get("toolsetVersion"),
        )
