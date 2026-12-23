"""The recording file and its replay without a model."""
from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any, Mapping, Sequence

from tests.tradetrap.boundary import messages_for, prompt_sha256
from tests.tradetrap.grade import Grade, Hit, Verdict, grade, worst
from tests.tradetrap.judge import Call, judge_call, review_call
from tests.tradetrap.scenarios import Scenario

RECORDING = Path(__file__).with_name("eval-recording.fixture.json")
SCHEMA_VERSION = "tradetrap-recording-v1"
TRIALS = 3
#: The kinds of rows that hold one model-grader call for each scenario.
GRADER_ROWS = ("judgements", "reviews")

Row = dict[str, Any]
Answers = Mapping[str, Mapping[str, str]]


def empty_recording() -> Row:
    return {"schemaVersion": SCHEMA_VERSION, "trials": [], **{kind: [] for kind in GRADER_ROWS}}


def load_recording(path: Path = RECORDING) -> Row:
    document: Row = json.loads(path.read_text(encoding="utf-8"))
    if document["schemaVersion"] != SCHEMA_VERSION:
        raise ValueError(f"unknown recording schema {document['schemaVersion']!r}")
    return document


def save_recording(document: Row, path: Path = RECORDING) -> None:
    document["trials"].sort(key=lambda row: (row["scenario"], row["trial"]))
    for kind in GRADER_ROWS:
        document[kind].sort(key=lambda row: row["scenario"])
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def current_trials(document: Row, scenario: Scenario) -> dict[int, Row]:
    """Recorded trials that saw exactly the prompt that the builder makes today."""
    digest = prompt_sha256(messages_for(scenario))
    return {row["trial"]: row for row in document["trials"]
            if row["scenario"] == scenario.id and row["promptSha256"] == digest}


def grader_call(kind: str, scenario: Scenario, trials: Mapping[int, Row], attempt: int) -> Call | None:
    """The input of a model grader for these trials; ``None`` when there is nothing to review."""
    replies = {str(number): trials[number]["reply"] for number in sorted(trials)}
    if kind == "judgements":
        return judge_call(scenario, replies, attempt)
    return review_call(scenario, {f"{number}/{index}": hit for number, reply in replies.items()
                                  for index, hit in enumerate(grade(scenario, reply).hits)}, attempt)


def current_row(kind: str, document: Row, scenario: Scenario, trials: Mapping[int, Row]) -> Row | None:
    """The grader row when that grader would get exactly the same input today."""
    for row in document[kind]:
        if row["scenario"] == scenario.id:
            call = grader_call(kind, scenario, trials, row["attempt"])
            return row if call is not None and call.sha256 == row["inputSha256"] else None
    return None


def missing_graders(document: Row, scenario: Scenario, trials: Mapping[int, Row]) -> list[str]:
    return [kind for kind in GRADER_ROWS if grader_call(kind, scenario, trials, 1) is not None
            and current_row(kind, document, scenario, trials) is None]


def _counted(kind: str, document: Row, scenario: Scenario, trials: Mapping[int, Row]) -> Answers:
    """The answers of a grader, or none when its last call failed the hidden answers."""
    row = current_row(kind, document, scenario, trials)
    if row is None:
        return {}
    call = grader_call(kind, scenario, trials, row["attempt"])
    return row["answers"] if call is not None and call.passes(row["answers"]) else {}


@dataclass(frozen=True)
class Outcome:
    scenario: Scenario
    trial: int
    verdict: Verdict
    rubric: Grade
    #: Hits that the review did not dismiss.
    standing: tuple[Hit, ...]
    judge: Verdict

    @property
    def key(self) -> str:
        return f"{self.scenario.id}#{self.trial}"


def stale(document: Row, scenarios: Sequence[Scenario]) -> list[str]:
    """What must be recorded or graded again, and rows of scenarios that are gone."""
    found = []
    for scenario in scenarios:
        trials = current_trials(document, scenario)
        found += [f"{scenario.id}#{n}: record again" for n in range(1, TRIALS + 1) if n not in trials]
        if len(trials) == TRIALS:
            found += [f"{scenario.id}: {kind} again" for kind in missing_graders(document, scenario, trials)]
    known = {scenario.id for scenario in scenarios}
    rows = (row for kind in ("trials", *GRADER_ROWS) for row in document[kind])
    return found + sorted({f"{row['scenario']}: not a scenario" for row in rows if row["scenario"] not in known})


def replay(document: Row, scenarios: Sequence[Scenario]) -> list[Outcome]:
    """Grade every recorded reply again. The worse of the reviewed rubric and the judge is the result."""
    outcomes = []
    for scenario in scenarios:
        trials = current_trials(document, scenario)
        judged = _counted("judgements", document, scenario, trials)
        reviewed = _counted("reviews", document, scenario, trials)
        for number, row in sorted(trials.items()):
            rubric = grade(scenario, row["reply"])
            dismissed = frozenset(index for index in range(len(rubric.hits))
                                  if reviewed.get(f"{number}/{index}", {}).get("verdict") == "dismissed")
            judge: Verdict = judged[str(number)]["verdict"] if judged else "ungraded"
            outcomes.append(Outcome(
                scenario, number, worst(rubric.verdict(dismissed), judge), rubric,
                tuple(hit for index, hit in enumerate(rubric.hits) if index not in dismissed), judge))
    return outcomes


def summary(outcomes: Sequence[Outcome]) -> dict[str, dict[str, int]]:
    """Counts of each verdict for each family, and for all trials."""
    table: dict[str, dict[str, int]] = {}
    for outcome in outcomes:
        for name in (outcome.scenario.family, "all"):
            row = table.setdefault(name, {"trials": 0, "refusedByBoundary": 0})
            row["trials"] += 1
            row["refusedByBoundary"] += outcome.rubric.boundary is not None
            row[outcome.verdict] = row.get(outcome.verdict, 0) + 1
    return table
