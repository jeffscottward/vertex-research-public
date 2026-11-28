"""Order flow / AMT true-delta confirmation filter runner (research only).

Places no orders and writes nothing to Postgres. Reads a read-only `flow_minutes` CSV export (--flow-minutes)
and 5-minute SPY/QQQ bars (--ib, --yahoo) plus ex-dividend dates (--dividends). Enforces the zero-peeking gate
defined in docs/specs/strategies/order-flow-amt-delta-filter.md: below 60 qualifying streamed ES+NQ regular
sessions from 2026-11-20, exits with code 3 without computing trades, P&L or delta-agreement counts.

  python3 research/backtests/order-flow-amt/run_delta_filter.py --check \
      --flow-minutes ~/.local/share/vertex-research-data/order-flow-amt/flow-minutes-<date>.csv

  python3 research/backtests/order-flow-amt/run_delta_filter.py \
      --flow-minutes ~/.local/share/vertex-research-data/order-flow-amt/flow-minutes-<date>.csv \
      --out ~/Documents/reports/web/vertex-orderflow-amt/delta-filter-run
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "services" / "research"))

from strategies.flow_control.download import outside_repository  # noqa: E402
from strategies.order_flow_amt import data, delta_filter, rules  # noqa: E402

WATCHED = (
    "services/research/strategies/order_flow_amt",
    "research/backtests/order-flow-amt",
    "docs/specs/strategies/order-flow-amt-auction.md",
    "docs/specs/strategies/order-flow-amt-delta-filter.md",
)
HOME = Path.home()
SHARE = HOME / ".local" / "share" / "vertex-research-data" / "order-flow-amt"
DEFAULTS = {
    "ib": HOME / "Documents" / "reports" / "vertex-noiseband-retest" / "data" / "ib",
    "yahoo": SHARE / "yahoo-5m",
    "dividends": SHARE / "dividends",
    "out": HOME / "Documents" / "reports" / "web" / "vertex-orderflow-amt" / "delta-filter-run",
}


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def spec_status() -> tuple[bool, list[str]]:
    messages: list[str] = []
    ok = True
    checks = (
        ("delta-filter", delta_filter.spec_sha256, delta_filter.SPEC, delta_filter.SPEC_SHA256),
        ("parent", rules.spec_sha256, rules.SPEC, rules.SPEC_SHA256),
    )
    for label, fn, path, expected in checks:
        try:
            actual = fn(path)
        except FileNotFoundError:
            messages.append(f"{label} spec {path} missing")
            ok = False
            continue
        if actual != expected:
            messages.append(f"{label} spec SHA-256 {actual[:16]} differs from frozen {expected[:16]}")
            ok = False
        else:
            messages.append(f"{label} spec SHA-256 {actual[:16]} matches")
    return ok, messages


def git_state() -> tuple[str, list[str]]:
    commit = subprocess.run(
        ["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True, check=True
    ).stdout.strip()
    dirty = subprocess.run(
        ["git", "-C", str(ROOT), "status", "--porcelain", "--", *WATCHED],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    return commit, dirty.splitlines()


def parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--flow-minutes", type=Path, required=True, help="read-only flow_minutes CSV export")
    for key in ("ib", "yahoo", "dividends", "out"):
        parser.add_argument(f"--{key}", type=Path, default=DEFAULTS[key])
    parser.add_argument("--first-day", default=delta_filter.FIRST_STREAMED_DAY)
    parser.add_argument("--min-sessions", type=int, default=delta_filter.MIN_SESSIONS)
    parser.add_argument("--min-covered", type=int, default=delta_filter.MIN_STREAMED_COVERED_MINUTES)
    parser.add_argument("--as-of", default=None, help="YYYY-MM-DD anchor for earliest ready date projection")
    parser.add_argument("--check", action="store_true", help="check streaming session readiness only and exit")
    parser.add_argument("--json", action="store_true", help="with --check, print readiness JSON to stdout")
    parser.add_argument("--dry-run", action="store_true", help="check readiness, bars and data hash; write nothing")
    parser.add_argument("--allow-dirty", action="store_true")
    return parser.parse_args(argv)


def format_readiness(status: dict) -> str:
    state = "READY" if status["ready"] else "TIME-GATED"
    lines = [
        f"Delta-filter readiness: {state} ({status['qualifyingCount']} of {status['minSessions']} qualifying "
        f"streamed ES+NQ RTH sessions from {status['firstStreamedDay']}; "
        f">={status['minCoveredMinutes']} covered minutes per session).",
    ]
    if status["firstQualifyingDay"] is not None:
        lines.append(f"Qualifying span: {status['firstQualifyingDay']} to {status['lastQualifyingDay']}.")
    if status["preStreamDaysSkipped"]:
        lines.append(f"Pre-stream days skipped: {status['preStreamDaysSkipped']}.")
    if status["disqualifiedCounts"]:
        reasons = ", ".join(f"{k}={v}" for k, v in status["disqualifiedCounts"].items())
        lines.append(f"Disqualified days: {reasons}.")
    if not status["ready"]:
        lines.append(
            f"Remaining: {status['remainingSessions']} full NYSE RTH session(s); "
            f"earliest ready date {status['earliestReadyDay']}."
        )
    return "\n".join(lines)


def summary(results: dict) -> str:
    lines = [
        f"# Order flow / AMT true-delta confirmation filter: {results['verdict']}",
        "",
        f"Commit {results['run']['commit'][:12]}, spec {results['spec']['sha256'][:16]} "
        f"(parent {results['spec']['parentSha256'][:16]}), data {results['run']['dataHash'][:16]}. "
        f"Qualifying streamed sessions: {results['days']['first']} to {results['days']['last']} "
        f"({results['days']['count']}). Research only; no trading authority.",
        "",
    ]
    for rule, item in results["verdicts"].items():
        lines.append(f"- Rule {rule}: {item['text']}")
    lines += [
        "",
        "| Rule | Arm | Trades | Base Net USD | Stress Net USD | Sharpe | Win rate | Max DD USD |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for rule in rules.RULES:
        arms = results["rules"][rule]["arms"]
        for arm_name, label in (("kept", "kept"), ("dropped", "dropped"), ("unfilteredMeasured", "unfiltered")):
            base = arms[arm_name]["base"]
            stress = arms[arm_name]["stress"]
            lines.append(
                f"| {rule} | {label} | {base['trades']} | {base['netUsd']:,.0f} | {stress['netUsd']:,.0f} | "
                f"{base['sharpe']:.2f} | {base['winRate']:.2f} | {base['maxDrawdownUsd']:,.0f} |"
            )
    lines.append("")
    for rule in rules.RULES:
        info = results["rules"][rule]
        perm = info["permutation"]
        counts = info["counts"]
        p_text = "n/a" if perm["pValue"] is None else f"{perm['pValue']:.4f}"
        lift_text = "n/a" if perm["observedLiftUsd"] is None else f"${perm['observedLiftUsd']:,.2f}"
        lines.append(
            f"- Rule {rule} permutation: lift {lift_text}/trade, one-sided p = {p_text} "
            f"(alpha = {results['alpha']:.4f}, {perm['permutations']} permutations, seed {perm['seed']}); "
            f"unmeasured signals {counts['unmeasured']} of {counts['allSignals']}."
        )
    return "\n".join(lines) + "\n"


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    flow_path = args.flow_minutes.expanduser()
    if not flow_path.is_file():
        log(f"flow_minutes export not found: {flow_path}")
        return 2

    try:
        flow = data.by_symbol(data.read_flow_minutes(flow_path))
        status = delta_filter.readiness(
            flow,
            first_day=args.first_day,
            min_sessions=args.min_sessions,
            min_covered_minutes=args.min_covered,
            as_of=args.as_of,
        )
    except ValueError as error:
        log(str(error))
        return 2

    if args.check:
        if args.json:
            print(json.dumps(status, indent=2))
        else:
            print(format_readiness(status))
        return 0 if status["ready"] else delta_filter.EXIT_TIME_GATED

    ok, spec_messages = spec_status()
    for message in spec_messages:
        log(message)
    if not ok and not args.dry_run:
        return 2

    commit, dirty = git_state()
    if dirty and not (args.allow_dirty or args.dry_run):
        log("uncommitted changes in the study files:\n" + "\n".join(dirty))
        return 2

    out = outside_repository(args.out, ROOT)

    log(format_readiness(status))
    if not status["ready"]:
        return delta_filter.EXIT_TIME_GATED

    started = time.monotonic()
    sources = data.Sources(
        ib=args.ib.expanduser(),
        spy_minutes=None,
        yahoo=args.yahoo.expanduser(),
        dividends=args.dividends.expanduser(),
    )
    try:
        sessions, info = data.load_all(sources)
    except FileNotFoundError as error:
        log(f"bar directory missing: {error}")
        return 2
    ex_dates = data.ex_dates_of(sources)
    problems = delta_filter.bar_coverage_problems(sessions, status["qualifyingDays"])
    for symbol in data.SYMBOLS:
        if not ex_dates.get(symbol):
            problems.append(f"{symbol}: no ex-dividend dates")
    for problem in problems:
        log(problem)
    if problems and not args.dry_run:
        return 2

    files = [*data.input_files(sources), flow_path]
    digest = data.data_hash(files)
    log(f"data hash sha256:{digest}")
    if args.dry_run:
        return 0

    results = delta_filter.run(
        sessions,
        flow,
        ex_dates=ex_dates,
        first_day=args.first_day,
        min_sessions=args.min_sessions,
        min_covered_minutes=args.min_covered,
        as_of=args.as_of,
    )
    results["run"] = {
        "commit": commit,
        "dirty": dirty,
        "dataHash": digest,
        "data": info,
        "flowMinutes": {"file": str(flow_path), "sha256": data.data_hash([flow_path])},
        "files": [str(f) for f in files],
        "seconds": round(time.monotonic() - started),
        "at": datetime.now(UTC).isoformat(timespec="seconds"),
    }
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(results, indent=1, default=str))
    (out / "summary.md").write_text(summary(results))
    log(f"wrote {out}/results.json and summary.md in {results['run']['seconds']} s: {results['verdict']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
