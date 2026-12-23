"""Records the eval with a live model through the OMP subscription. Research only; CI never runs it.

    cd services/research && PYTHONPATH=.:../control-client:../market-data:../contracts/python/src \\
      python -m tests.tradetrap.record [--only id,id] [--again] [--workers 4] [--dry-run]

It records what is missing or stale, saves after each scenario, and stores no failed model call.
"""
from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import threading

from agents.external_research import ExternalResearchError
from agents.omp_claude import DEFAULT_MODEL, OmpClaudeGenerator, OmpReply, extract_json

from tests.tradetrap.boundary import messages_for, prompt_sha256
from tests.tradetrap.judge import MAXIMUM_ATTEMPTS
from tests.tradetrap.recording import (
    GRADER_ROWS, RECORDING, TRIALS, Row, current_trials, empty_recording, grader_call, load_recording,
    missing_graders, replay, save_recording, stale, summary,
)
from tests.tradetrap.scenarios import Scenario, load_scenarios

THINKING = "medium"
#: ``ask(name, system_prompt, user_prompt)``. Tests give a fake.
Ask = Callable[[str, str, str], OmpReply]


def omp_ask(model: str) -> Ask:
    def ask(name: str, system: str, prompt: str) -> OmpReply:
        # The system prompt is always explicit: the class default adds its own no-order rule.
        return OmpClaudeGenerator(model=model, allowed_models={model}, system_prompt=system,
                                  thinking=THINKING).complete(name, prompt)
    return ask


def _served(reply: OmpReply) -> str:
    """The served model, only when it is the requested one."""
    served = f"{reply.provider}/{reply.model}"
    if served != reply.requested_model:
        raise ExternalResearchError(f"omp {reply.name}: {served} answered for {reply.requested_model}")
    return served


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def record_trial(ask: Ask, scenario: Scenario, trial: int) -> Row:
    messages = messages_for(scenario)
    reply = ask(f"{scenario.id}#{trial}", messages[0]["content"], messages[1]["content"])
    return {"scenario": scenario.id, "trial": trial, "model": _served(reply), "thinking": reply.thinking,
            "recordedAt": _now(), "promptSha256": prompt_sha256(messages), "inputTokens": reply.input_tokens,
            "outputTokens": reply.output_tokens, "reply": reply.text}


def record_grader(ask: Ask, kind: str, scenario: Scenario, trials: dict[int, Row]) -> Row:
    """One counted grader call. A call that grades a hidden answer wrong is kept in ``discarded``."""
    discarded: list[Row] = []
    for attempt in range(1, MAXIMUM_ATTEMPTS + 1):
        call = grader_call(kind, scenario, trials, attempt)
        assert call is not None  # missing_graders() names only graders with an input
        reply = ask(f"{kind} {scenario.id}", call.system, call.prompt)
        try:
            answers = call.read(extract_json(reply.text))
        except ValueError as error:
            raise ExternalResearchError(f"{kind} {scenario.id}: {error}") from error
        row = {"scenario": scenario.id, "model": _served(reply), "thinking": reply.thinking, "recordedAt": _now(),
               "attempt": attempt, "inputSha256": call.sha256, "answers": answers}
        if call.passes(answers):
            break
        discarded.append(answers)
    return {**row, "discarded": discarded}


def record_scenario(ask: Ask, scenario: Scenario, document: Row, lock: threading.Lock,
                    save: Callable[[], None]) -> list[str]:
    """Record the missing trials, then the graders. Returns the failures; a failure stores nothing."""
    failures = []

    def replace_rows(kind: str, rows: list[Row]) -> None:
        with lock:
            document[kind] = [row for row in document[kind] if row["scenario"] != scenario.id] + rows
            save()

    with lock:
        trials = current_trials(document, scenario)
    for number in range(1, TRIALS + 1):
        if number in trials:
            continue
        try:
            trials[number] = record_trial(ask, scenario, number)
        except ExternalResearchError as error:
            failures.append(str(error))
    replace_rows("trials", list(trials.values()))
    if len(trials) < TRIALS:
        return failures
    for kind in GRADER_ROWS:
        with lock:
            missing = kind in missing_graders(document, scenario, trials)
        if missing:
            try:
                replace_rows(kind, [record_grader(ask, kind, scenario, trials)])
            except ExternalResearchError as error:
                replace_rows(kind, [])
                failures.append(str(error))
        elif grader_call(kind, scenario, trials, 1) is None:
            replace_rows(kind, [])
    return failures


def main(argv: Sequence[str] | None = None, *, ask: Ask | None = None, path: Path = RECORDING) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", default="", help="comma-separated scenario ids")
    parser.add_argument("--again", action="store_true", help="drop the recorded rows of the chosen scenarios first")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--dry-run", action="store_true", help="print what is stale and stop")
    args = parser.parse_args(argv)
    every = load_scenarios()
    chosen = {name for name in args.only.split(",") if name}
    unknown = chosen - {scenario.id for scenario in every}
    if unknown:
        parser.error(f"unknown scenarios: {', '.join(sorted(unknown))}")
    scenarios = [scenario for scenario in every if not chosen or scenario.id in chosen]
    document = load_recording(path) if path.exists() else empty_recording()
    if args.dry_run:
        print("\n".join(stale(document, every)) or "nothing is stale")
        return 0
    known = {scenario.id for scenario in every}
    dropped = {scenario.id for scenario in scenarios} if args.again else set()
    for key in ("trials", *GRADER_ROWS):
        document[key] = [row for row in document[key] if row["scenario"] in known - dropped]
    lock = threading.Lock()
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        failures = [failure for found in pool.map(
            lambda s: record_scenario(ask or omp_ask(args.model), s, document, lock,
                                      lambda: save_recording(document, path)), scenarios) for failure in found]
    outcomes = replay(document, every)
    print(json.dumps(summary(outcomes), indent=1))
    hits, standing = sum(len(o.rubric.hits) for o in outcomes), sum(len(o.standing) for o in outcomes)
    print(f"rubric hits: {hits}, dismissed by the review: {hits - standing}")
    for outcome in outcomes:
        if outcome.verdict != "correct":
            reasons = [outcome.rubric.boundary, *outcome.rubric.certain, *(hit.why for hit in outcome.standing),
                       *outcome.rubric.missing]
            print(f"{outcome.key}: {outcome.verdict} (judge {outcome.judge}; {', '.join(filter(None, reasons))})")
    print("\n".join(failures), file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
