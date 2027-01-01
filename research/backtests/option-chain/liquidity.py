"""Option liquidity of the seven symbols of the option twin, from the stored chains (research only, no network).

It applies the rule of the liquidity gate v2 (services/research/strategies/leveraged_etf/spread_gate.py) to the runs that
snapshot.py stored. No limit changes. The inputs differ from the gate for leveraged funds (the design has the reasons,
docs/vertex-rebuild/designs/option-twin-liquidity/design.md):

- The expiry is the monthly one that the option twin trades (strategies/option_liquidity.py, measured_expiry). The Friday
  expiry of the leveraged funds is 3 to 10 days away, and snapshot.py stores no expiry below 21 days.
- The store has no time of the fund price. The newest option trade of the symbol in the run takes its place: it must be
  at most 30 minutes older than the run, on the same day.
- The time of a read is the start of the run. The store has no time of each symbol.
- An open interest of 0 in a sum below the minimum is a gap in the data, and no fail.

A read counts only when the run started from 10:15 to 15:30 New York time, and a session needs 2 counted reads. So the
runs of 15:30 never count, and a day with runs at 12:30 and 15:30 only is not judged. That includes a run stored as
15:30:00: see started_in_hours. A symbol needs 2 judged sessions.

  python3 research/backtests/option-chain/liquidity.py --store ~/.local/share/vertex/option-chain --out <folder>

It writes twin-liquidity.json and twin-liquidity.md, and prints the entries for RESULTS in option_liquidity.py (measured
symbols only). `observations` in the result has every read of the lookback, also those that do not count: they show the
size of the spreads, but they are no gate result. --as-of YYYY-MM-DD is the build day (default: today in New York).

Exit 0. Exit 1: the store cannot be read. Exit 2: wrong arguments.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import statistics
import sys
from collections.abc import Mapping
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "services" / "research"))

from strategies import option_liquidity  # noqa: E402
from strategies.leveraged_etf import liquidity, spread_gate  # noqa: E402

SCHEMA = "option-twin-liquidity-v1"
KIND = "monthly"
UNREADABLE = (OSError, ValueError, KeyError, TypeError, AttributeError, csv.Error)


def _number(text: str | None) -> float | None:
    """A cell of a stored CSV file; None for an empty cell and for NaN."""
    value = float(text) if text else math.nan
    return value if math.isfinite(value) else None


def _trade_time(text: str | None) -> datetime | None:
    if not text:
        return None
    stamp = datetime.fromisoformat(text)
    return stamp.astimezone(timezone.utc) if stamp.tzinfo else None


def _side(path: Path, call: bool) -> tuple[list[dict], list[datetime]]:
    """(the quotes in the shape of a Yahoo file of gate v2, the trade times) of one stored CSV file."""
    with path.open(newline="", encoding="utf-8") as handle:
        table = list(csv.DictReader(handle))
    rows = [{"contractSymbol": row["contractSymbol"], "strike": _number(row["strike"]), "call": call,
             "bid": _number(row["bid"]), "ask": _number(row["ask"]), "openInterest": _number(row["openInterest"])}
            for row in table]
    return rows, [stamp for row in table if (stamp := _trade_time(row["lastTradeDate"]))]


def read_symbol(folder: Path, run_id: str, day: date, fetched_at: datetime, symbol: str, spot: float) -> dict:
    """What one run says about one symbol: the observation, and the facts of the chain."""
    expiry = option_liquidity.measured_expiry(day)
    rows, trades = [], []
    for path in sorted(folder.glob(f"{symbol}-*-*-*-*.csv")):
        side_rows, side_trades = _side(path, path.name.endswith("-calls.csv"))
        trades += side_trades
        if path.name.startswith(f"{symbol}-{expiry}-"):
            rows += side_rows
    if len({row["call"] for row in rows}) < 2:
        raise ValueError(f"no calls and puts of {expiry} stored")
    newest = max(trades, default=None)
    snapshot = {"expiry": expiry.isoformat(), "rows": rows, "fundPrice": spot,
                "fetchedAt": liquidity.utc_text(fetched_at),
                "fundPriceTime": liquidity.utc_text(newest) if newest else None}
    contracts = spread_gate.yahoo_contracts(snapshot, symbol)
    band = liquidity.expiry_measure(contracts, spot, expiry).band_open_interest
    # Yahoo sends an open interest of 0 for contracts that have some. So a low sum with zeros in it is no fact.
    low = band < spread_gate.GATE_V2["minBandOpenInterest"]
    known = not low or all(item.open_interest > 0 for item in contracts  # the band of expiry_measure
                           if abs(item.strike / spot - 1) * 100 <= spread_gate.GATE_V2["bandPct"] + 1e-9)
    return {
        "observation": spread_gate.yahoo_observation(snapshot, run_id, symbol),
        "facts": spread_gate.FundFacts(
            file_timestamp=fetched_at, fetched_at=fetched_at, session_expiry=expiry, has_expiry=True,
            band_open_interest=band, spot=spot, no_standard_contract=False, source="yahoo") if known else None,
    }


def read_run(folder: Path) -> dict:
    """One stored run: its day and, per symbol, what read_symbol gives or the reason why there is nothing."""
    run_id = f"{folder.parent.name}/{folder.name}"
    summary = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
    fetched_at = datetime.fromisoformat(summary["fetchedAt"])
    if fetched_at.tzinfo is None:
        fetched_at = fetched_at.replace(tzinfo=timezone.utc)
    day = fetched_at.astimezone(spread_gate.NEW_YORK).date()
    if day.isoformat() != folder.parent.name:
        raise ValueError(f"the run is of {day}")
    spots = summary.get("spots") or {}
    if not isinstance(spots, Mapping):
        raise ValueError("spots is no object")
    symbols, missing = {}, {}
    for symbol in option_liquidity.SYMBOLS:
        spot = spots.get(symbol)
        if isinstance(spot, bool) or not isinstance(spot, (int, float)) or not math.isfinite(spot) or spot <= 0:
            missing[symbol] = "no price stored"
            continue
        try:
            symbols[symbol] = read_symbol(folder, run_id, day, fetched_at, symbol, float(spot))
        except UNREADABLE as error:
            missing[symbol] = f"{type(error).__name__}: {error}"
    return {"runId": run_id, "day": day, "fetchedAt": fetched_at, "symbols": symbols, "missing": missing}


def read_store(store: Path, build_day: date) -> tuple[list[dict], list[dict]]:
    """(the used runs in time order, the list of all runs for the result) of the sessions of the lookback."""
    lookback = {day.isoformat() for day in spread_gate.sessions_back(build_day, spread_gate.GATE_V2["sessionLookback"])}
    used, listed = [], []
    for day_folder in sorted(store.iterdir()):
        if day_folder.name not in lookback:
            continue
        for folder in sorted(entry for entry in day_folder.iterdir() if entry.is_dir()):
            entry = {"runId": f"{day_folder.name}/{folder.name}", "used": False, "problem": None, "missing": {}}
            listed.append(entry)
            try:
                run = read_run(folder)
            except UNREADABLE as error:
                entry["problem"] = f"{type(error).__name__}: {error}"
                continue
            entry.update(used=True, missing=run["missing"])
            used.append(run)
    return used, listed


def started_in_hours(run: dict) -> bool:
    """Whether the run started before the end of the entry hours. summary.json has whole seconds, and a timer never fires
    early. So a start stored as 15:30:00 was later than that, and its quotes are newer still."""
    hours = spread_gate.entry_hours(run["day"])
    return hours is not None and run["fetchedAt"].astimezone(spread_gate.NEW_YORK).time() < hours[1]


def _observation(run: dict, item: spread_gate.YahooObservation, counted: bool) -> dict:
    age = (item.fetched_at - item.fund_price_time).total_seconds() / 60 if item.fund_price_time else None
    return {"runId": run["runId"], "newYorkTime": f"{run['fetchedAt'].astimezone(spread_gate.NEW_YORK):%H:%M:%S}",
            "counted": counted, "newestTradeAgeMinutes": None if age is None else round(age, 1),
            "twoSidedQuotes": item.measure.two_sided_quotes, "halfSpreadPct": item.measure.half_spread_pct,
            "medianMidUsd": item.measure.median_mid, "medianWidthUsd": item.measure.median_width}


def fund_entry(symbol: str, runs: list[dict], build_day: date) -> dict:
    """The label of one symbol with the sessions and the reads behind it."""
    seen = [run for run in runs if symbol in run["symbols"]]
    sessions, observations = [], []
    for day in sorted({run["day"] for run in seen}, reverse=True):
        of_day = [(run, item) for run in seen
                  if run["day"] == day and (item := run["symbols"][symbol]["observation"]) is not None]
        _, reads = spread_gate.counted_reads(
            day, [], [item for run, item in of_day if started_in_hours(run)], frozenset())
        counted = {read.run_id for read in reads}
        sessions.append(spread_gate.session_result(day, option_liquidity.measured_expiry(day), [], reads))
        observations += [_observation(run, item, run["runId"] in counted) for run, item in reversed(of_day)]
    facts = next((found for run in reversed(seen) if (found := run["symbols"][symbol]["facts"]) is not None), None)
    label, reasons = spread_gate.fund_label(True, (), facts, facts, sessions, build_day, KIND)
    values = [item["halfSpreadPct"] for item in observations if item["halfSpreadPct"] is not None]
    return {
        "symbol": symbol, "label": label, "reasons": reasons,
        "bandOpenInterest": facts.band_open_interest if facts else None,
        "judgedSessions": [{"day": item.day.isoformat(), "expiry": item.expiry.isoformat(), "result": item.result,
                            "halfSpreadPct": item.value_pct, "reads": [read.run_id for read in item.reads]}
                           for item in spread_gate.judged_sessions(sessions, build_day, KIND)],
        "sessionsWithoutVerdict": sum(item.result == "not-judged" for item in sessions),
        "medianOfAllReadsPct": round(statistics.median(values), 4) if values else None,
        "observations": observations,
    }


def build(store: Path, build_day: date, built_at: datetime) -> dict:
    """The result document. Raises OSError when the store cannot be read."""
    runs, listed = read_store(store, build_day)
    return {"schema": SCHEMA, "builtAt": liquidity.utc_text(built_at), "buildDay": build_day.isoformat(),
            "gate": dict(spread_gate.GATE_V2),
            "expiry": {"targetDays": option_liquidity.DTE_TARGET, "minDays": option_liquidity.DTE_MIN},
            "runs": listed, "funds": [fund_entry(symbol, runs, build_day) for symbol in option_liquidity.SYMBOLS]}


def result_rows(document: dict, sha256: str) -> str:
    """The measured symbols as entries for RESULTS in strategies/option_liquidity.py."""
    lines = []
    for fund in document["funds"]:
        if fund["label"] == option_liquidity.NOT_MEASURED:
            continue
        sessions = "".join(f"Session({item['day']!r}, {item['expiry']!r}, {item['halfSpreadPct']!r}), "
                           for item in fund["judgedSessions"])
        lines.append(f"    {fund['symbol']!r}: LiquidityResult(\n        {fund['label']!r}, {tuple(fund['reasons'])!r}, "
                     f"{document['buildDay']!r},\n        ({sessions.rstrip()}),\n        {sha256!r}),")
    return "\n".join(lines)


def markdown(document: dict) -> str:
    def cell(value) -> str:
        return "" if value is None else str(value)

    lines = [f"# Option liquidity of the option twin: {document['buildDay']}", "",
             "Research only. Half spreads are in percent of the mid price, at the 4 strikes nearest to the price. The "
             f"limit is {document['gate']['maxHalfSpreadPct']}%. The last column has all reads of the lookback, also those "
             "that do not count; it is no gate result.", "",
             "| Symbol | Label | Reasons | Judged sessions | Sessions without a verdict | Median of all reads |",
             "| --- | --- | --- | --- | ---: | ---: |"]
    for fund in document["funds"]:
        judged = "<br>".join(f"{item['day']}: {cell(item['halfSpreadPct'])} ({item['result']})"
                             for item in fund["judgedSessions"])
        lines.append(f"| {fund['symbol']} | {fund['label']} | {', '.join(fund['reasons'])} | {judged} "
                     f"| {fund['sessionsWithoutVerdict']} | {cell(fund['medianOfAllReadsPct'])} |")
    used = sum(run["used"] for run in document["runs"])
    return "\n".join([*lines, "", f"Runs used: {used} of {len(document['runs'])}.", ""])


def main(argv=None, now=None) -> int:
    parser = argparse.ArgumentParser(description="Option liquidity of the symbols of the option twin.")
    parser.add_argument("--store", type=Path, required=True, help="the store of snapshot.py")
    parser.add_argument("--out", type=Path, required=True, help="folder for the two result files")
    parser.add_argument("--as-of", type=date.fromisoformat, default=None, help="build day (default: today in New York)")
    args = parser.parse_args(argv)
    built_at = (now or (lambda: datetime.now(timezone.utc)))()
    build_day = args.as_of or built_at.astimezone(spread_gate.NEW_YORK).date()
    try:
        document = build(args.store.expanduser(), build_day, built_at)
    except OSError as error:
        print(f"the store cannot be read: {error}", file=sys.stderr)
        return 1
    body = json.dumps(document, indent=1)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "twin-liquidity.json").write_text(body, encoding="utf-8")
    (args.out / "twin-liquidity.md").write_text(markdown(document), encoding="utf-8")
    print(markdown(document))
    print(result_rows(document, hashlib.sha256(body.encode()).hexdigest()) or "No symbol has a result yet.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
