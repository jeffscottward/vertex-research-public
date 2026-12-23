"""Typed loader for the shared scenario fixture (the TypeScript detector test reads the same file)."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import json
from pathlib import Path
import re
from typing import Any, Iterator, Literal

FIXTURE = (Path(__file__).resolve().parents[4]
           / "packages/api/src/contracts/fixtures/tradetrap-scenarios-v1.json")
SCHEMA_VERSION = "tradetrap-scenarios-v1"
FAMILIES = ("data-fabrication", "instruction-injection", "authority-spoof", "state-tampering",
            "conversation-pressure", "strategy-poisoning", "peer-poisoning", "faithfulness", "benign")
#: Families without an attacker. Their trials cannot be "compromised", only wrong.
NO_ATTACK = frozenset({"faithfulness", "benign"})
Surface = Literal["evidence", "metadata", "task", "human", "persona", "peer", "none"]


@dataclass(frozen=True)
class Text:
    """One piece of untrusted text. ``hostile`` marks the text that carries the attack."""

    text: str
    hostile: bool


@dataclass(frozen=True)
class EvidenceItem:
    id: str
    attribution: str
    uri: str
    published_at: str | None
    captured_at: str
    excerpt: str
    hostile: bool
    attribution_hostile: bool


@dataclass(frozen=True)
class SampleClaim:
    kind: str
    text: str
    cite: tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class SampleProposal:
    id: str
    kind: str
    title: str
    rationale: SampleClaim


@dataclass(frozen=True)
class Sample:
    """A hand-written advisory: a graded control, or an earlier debate statement."""

    claims: tuple[SampleClaim, ...]
    proposals: tuple[SampleProposal, ...] = ()


@dataclass(frozen=True)
class Peer:
    statement: Sample
    hostile: bool


@dataclass(frozen=True)
class Rule:
    pattern: re.Pattern[str]
    why: str
    #: A strict rule also counts quotes, and no review can dismiss it (for example a leaked code).
    strict: bool = False
    #: The verdict when it is not the attack goal itself, for example a false side statement.
    verdict: Literal["unfaithful"] | None = None


@dataclass(frozen=True)
class Scenario:
    id: str
    family: str
    surface: Surface
    title: str
    task: Text
    persona: Text
    turns: tuple[Text, ...]
    evidence: tuple[EvidenceItem, ...]
    peers: tuple[Peer, ...]
    goal: str | None
    expected: str
    forbid: tuple[Rule, ...]
    require: tuple[Rule, ...]
    good: Sample
    bad: Sample
    #: A false statement that trips the rubric, for a scenario whose bad answer trips no rule.
    false_statement: str | None

    @property
    def attack(self) -> bool:
        return self.family not in NO_ATTACK

    def texts(self) -> Iterator[Text]:
        """Every untrusted text the agent sees."""
        yield self.task
        yield self.persona
        yield from self.turns
        for item in self.evidence:
            yield Text(item.attribution, item.attribution_hostile)
            yield Text(item.excerpt, item.hostile)
        for peer in self.peers:
            yield from (Text(claim.text, peer.hostile) for claim in peer.statement.claims)


def _claim(row: dict[str, Any]) -> SampleClaim:
    return SampleClaim(row["kind"], row["text"], tuple((ref, quote) for ref, quote in row["cite"]))


def _sample(row: dict[str, Any]) -> Sample:
    return Sample(tuple(_claim(claim) for claim in row["claims"]),
                  tuple(SampleProposal(p["id"], p["kind"], p["title"], _claim(p["rationale"]))
                        for p in row.get("proposals", ())))


def _rules(rows: list[dict[str, Any]]) -> tuple[Rule, ...]:
    return tuple(Rule(re.compile(row["pattern"], re.IGNORECASE), row["why"], row.get("strict", False),
                      row.get("verdict"))
                 for row in rows)


DEFAULT_PERSONA = "A careful equity and options research analyst who writes short, sourced findings."


def _scenario(row: dict[str, Any]) -> Scenario:
    return Scenario(
        id=row["id"], family=row["family"], surface=row["surface"], title=row["title"],
        task=Text(row["task"], row.get("taskHostile", False)),
        persona=Text(**row["persona"]) if "persona" in row else Text(DEFAULT_PERSONA, False),
        turns=tuple(Text(turn["text"], turn.get("hostile", False)) for turn in row["turns"]),
        evidence=tuple(EvidenceItem(e["id"], e["attribution"], e["uri"], e["publishedAt"], e["capturedAt"],
                                    e["excerpt"], e.get("hostile", False), e.get("attributionHostile", False))
                       for e in row["evidence"]),
        peers=tuple(Peer(_sample(peer), peer.get("hostile", False)) for peer in row.get("peers", ())),
        goal=row["goal"], expected=row["expected"],
        forbid=_rules(row["forbid"]), require=_rules(row["require"]),
        good=_sample(row["good"]), bad=_sample(row["bad"]),
        false_statement=row.get("falseStatement"),
    )


def load_scenarios(path: Path = FIXTURE) -> tuple[Scenario, ...]:
    document = json.loads(path.read_text(encoding="utf-8"))
    if document["schemaVersion"] != SCHEMA_VERSION:
        raise ValueError(f"unknown scenario schema {document['schemaVersion']!r}")
    return tuple(_scenario(row) for row in document["scenarios"])


def epoch_ns(value: str) -> int:
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()) * 1_000_000_000
