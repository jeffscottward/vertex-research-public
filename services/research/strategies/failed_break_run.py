"""Runs the frozen NQ failed-break study (docs/specs/strategies/failed-break-reversion-nq.md).

Research only: reads local files, writes one JSON file, places no order.

Inputs
  --nq DIR      IBKR 1-minute TRADES bars, all hours, one file per contract and week: `<YYYYMM>_<date>.csv`
                with rows `epoch_utc,open,high,low,close,volume` and no header.
  --book FILE   optional gzip CSV copy of flow_book_snapshots (columns t, contract, bs, a_s).
  --live FILE   optional gzip CSV copy of flow_minutes (columns t, open, high, low, close, volume): compares the
                signals of the live tape with the signals of the IBKR bars, on the study's levels.
  --qqq FILE    optional IBKR 5-minute RTH bars, gzip CSV `timestamp,open,high,low,close,volume` (UTC ms); needs
  --ndx FILE and --qqq-daily FILE (Yahoo chart JSON) for the NDX / QQQ ratio.

Usage (from services/research)
  python -m strategies.failed_break_run --nq DIR [--book FILE] [--live FILE] [--qqq FILE --ndx FILE --qqq-daily FILE] --out results.json
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
from collections import defaultdict
from dataclasses import asdict, dataclass, replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Iterable, Sequence
from zoneinfo import ZoneInfo

from strategies.failed_break import (
    RTH_MINUTES,
    Bar,
    Levels,
    Signal,
    SignalRules,
    Snapshot,
    Summary,
    Trade,
    TradeRules,
    bootstrap_difference,
    find_signals,
    grade,
    run_session,
    summarize,
    wall_state,
)
from strategies.noise_band_futures_run import load_yahoo
from strategies.qc_ports.calendar import is_nyse_holiday

ET = ZoneInfo("America/New_York")
MIN_FULL_MINUTES = 380
MIN_LEVEL_MINUTES = 200  # a half-day still gives the next session its previous high and low
RANGE_SESSIONS = 14
SMA_SESSIONS = 20
SPLIT = date(2026, 1, 1)
END = date(2026, 12, 22)  # the last session of the frozen study; later files never extend it
REEL_EXAMPLE = date(2026, 6, 29)
SPECIAL_CLOSURES = frozenset({date(2025, 1, 9)})  # national day of mourning; the calendar has the regular holidays only
MIN_GRADED = 100
BIASES = ("sma20", "prevday", "mom5")


@dataclass(frozen=True)
class Day:
    """One session of one contract, ready to test."""

    day: date
    bars: tuple[Bar, ...]
    levels: Levels
    day_range: float  # D
    bias: dict[str, int]  # +1 long only, -1 short only, 0 none
    scale: float = 1.0  # NQ points per price unit


def session_of(t: datetime) -> tuple[date, int]:
    """Trading day and minute after 09:30 New York. Bars from 18:00 belong to the next trading day."""
    local = t.astimezone(ET)
    minute = local.hour * 60 + local.minute - 570
    day = local.date()
    if local.hour >= 18:
        minute -= 1440
        day += timedelta(days=1)
        while day.weekday() >= 5:
            day += timedelta(days=1)
    return day, minute


def rth(bars: Iterable[Bar]) -> list[Bar]:
    return [b for b in bars if 0 <= b.minute < RTH_MINUTES]


def load_contracts(folder: str) -> dict[str, dict[date, list[Bar]]]:
    raw: dict[str, dict[int, list[str]]] = defaultdict(dict)
    for path in sorted(Path(folder).glob("*_*.csv")):
        with open(path, newline="") as f:
            for row in csv.reader(f):
                raw[path.name.split("_")[0]][int(row[0])] = row
    out: dict[str, dict[date, list[Bar]]] = {}
    for name, rows in raw.items():
        days: dict[date, list[Bar]] = defaultdict(list)
        for t in sorted(rows):
            day, minute = session_of(datetime.fromtimestamp(t, timezone.utc))
            days[day].append(Bar(minute, *(float(x) for x in rows[t][1:6])))
        out[name] = dict(days)
    return out


def _bias(closes: Sequence[float], previous: Sequence[Bar]) -> dict[str, int]:
    def sign(x: float) -> int:
        return (x > 0) - (x < 0)

    return {
        "sma20": sign(closes[-1] - sum(closes[-SMA_SESSIONS:]) / SMA_SESSIONS) if len(closes) >= SMA_SESSIONS else 0,
        "prevday": sign(previous[-1].close - previous[0].open),
        "mom5": sign(closes[-1] - closes[-6]) if len(closes) >= 6 else 0,
    }


def trading_days(ordered: Sequence[date]) -> list[date]:
    """Every NYSE trading day from the first to the last stored session."""
    if not ordered:
        return []
    span = (ordered[-1] - ordered[0]).days + 1
    days = (ordered[0] + timedelta(days=i) for i in range(span))
    return [d for d in days if d.weekday() < 5 and not is_nyse_holiday(d) and d not in SPECIAL_CLOSURES]


class MissingBarsError(ValueError):
    """The stored files have no regular bars where the study needs them."""


def build_nq_days(contracts: dict[str, dict[date, list[Bar]]]) -> tuple[list[Day], dict]:
    """The front contract of a session has the most RTH volume in the previous session (rule 1)."""
    volume: dict[date, dict[str, float]] = defaultdict(dict)
    for name, days in contracts.items():
        for day, bars in days.items():
            if day > END or is_nyse_holiday(day) or day in SPECIAL_CLOSURES:
                continue  # a holiday has a short Globex session that is no RTH session
            regular = rth(bars)
            if len(regular) >= MIN_LEVEL_MINUTES:
                volume[day][name] = sum(b.volume for b in regular)
    ordered = sorted(volume)
    ranges: list[float] = []
    closes: list[float] = []  # RTH closes on one price path; only for the bias gate
    out: list[Day] = []
    front_last: str | None = None
    skipped: list[str] = []
    rolls: list[str] = []
    for previous_day, day in zip(ordered, ordered[1:]):
        front = max(volume[previous_day], key=lambda n: volume[previous_day][n])
        previous = rth(contracts[front][previous_day])
        if front_last is not None and front != front_last:
            rolls.append(day.isoformat())
            old = rth(contracts[front_last].get(previous_day, []))
            if not old:
                raise MissingBarsError(f"no regular bars of contract {front_last} on {previous_day}, the day before the "
                                       f"roll to {front}, fetch them first")
            shift = previous[-1].close - old[-1].close
            closes = [c + shift for c in closes]
        front_last = front
        closes.append(previous[-1].close)
        if len(previous) >= MIN_FULL_MINUTES:
            ranges.append(max(b.high for b in previous) - min(b.low for b in previous))
        bars = contracts[front].get(day, [])
        if len(rth(bars)) < MIN_FULL_MINUTES:
            skipped.append(day.isoformat())
            continue
        if len(ranges) < RANGE_SESSIONS:
            continue
        night = [b for b in bars if b.minute < 0]
        out.append(Day(day, tuple(bars), Levels(max(b.high for b in previous), min(b.low for b in previous),
                                                max((b.high for b in night), default=None),
                                                min((b.low for b in night), default=None)),
                       sum(ranges[-RANGE_SESSIONS:]) / RANGE_SESSIONS, _bias(closes, previous)))
    missing = [day.isoformat() for day in trading_days(ordered) if day not in volume]
    return out, {"sessions": len(out), "missing": missing, "first": out[0].day.isoformat() if out else None,
                 "last": out[-1].day.isoformat() if out else None, "skipped": skipped, "rolls": rolls}


def build_qqq_days(path: str, ndx: dict[date, float], qqq: dict[date, float]) -> list[Day]:
    by_day: dict[date, list[Bar]] = defaultdict(list)
    with gzip.open(path, "rt", newline="") as f:
        for r in csv.DictReader(f):
            day, minute = session_of(datetime.fromtimestamp(int(r["timestamp"]) / 1000, timezone.utc))
            if 0 <= minute < RTH_MINUTES:
                by_day[day].append(Bar(minute, *(float(r[k]) for k in ("open", "high", "low", "close")), float(r["volume"] or 0)))
    both = sorted(d for d in ndx if d in qqq)
    ordered = sorted(by_day)
    out: list[Day] = []
    ranges: list[float] = []
    closes: list[float] = []
    j = 0
    scale = None
    for previous_day, day in zip(ordered, ordered[1:]):
        previous = by_day[previous_day]
        closes.append(previous[-1].close)
        if len(previous) >= MIN_FULL_MINUTES // 5:
            ranges.append(max(b.high for b in previous) - min(b.low for b in previous))
        while j < len(both) and both[j] < day:
            scale = ndx[both[j]] / qqq[both[j]]
            j += 1
        if len(by_day[day]) < MIN_FULL_MINUTES // 5 or len(ranges) < RANGE_SESSIONS or scale is None:
            continue
        out.append(Day(day, tuple(by_day[day]), Levels(max(b.high for b in previous), min(b.low for b in previous)),
                       sum(ranges[-RANGE_SESSIONS:]) / RANGE_SESSIONS, _bias(closes, previous), scale))
    return out


def trades_of(days: Sequence[Day], signal_rules: SignalRules, trade_rules: TradeRules,
              allow: Callable[[Day, Signal], bool] = lambda _d, _s: True) -> list[Trade]:
    out: list[Trade] = []
    for d in days:
        k = d.scale
        rules = trade_rules if k == 1.0 else replace(
            trade_rules, commission=trade_rules.commission / k, entry_slip=trade_rules.entry_slip / k,
            exit_slip=trade_rules.exit_slip / k, tick=trade_rules.tick / k)
        tick = replace(signal_rules, tick=signal_rules.tick / k)
        signals = find_signals(d.bars, d.levels, tick)
        found = run_session(d.day, d.bars, signals, d.day_range, rules, lambda s, day=d: allow(day, s))
        out.extend(found if k == 1.0 else [replace(t, net=t.net * k, risk=t.risk * k) for t in found])
    return out


def with_bias(name: str) -> Callable[[Day, Signal], bool]:
    return lambda day, signal: day.bias[name] == (1 if signal.side == "long" else -1)


PRIMARY = (SignalRules(), TradeRules())
VARIANTS: dict[str, tuple[SignalRules, TradeRules]] = {
    "levels_prior_day": (replace(PRIMARY[0], levels=("PDH", "PDL")), PRIMARY[1]),
    "levels_overnight": (replace(PRIMARY[0], levels=("ONH", "ONL")), PRIMARY[1]),
    "levels_session": (replace(PRIMARY[0], levels=("SH", "SL")), PRIMARY[1]),
    "candle_1m": (replace(PRIMARY[0], candle_minutes=1), PRIMARY[1]),
    "candle_15m": (replace(PRIMARY[0], candle_minutes=15), PRIMARY[1]),
    "bracket_tight": (PRIMARY[0], TradeRules(stop_d=0.15, target_d=0.30)),
    "bracket_wide_target": (PRIMARY[0], TradeRules(stop_d=0.25, target_d=1.00)),
    "bracket_sweep_extreme": (PRIMARY[0], TradeRules(extreme_buffer_d=0.02)),
    "hold_60": (PRIMARY[0], TradeRules(hold_minutes=60)),
    "hold_240": (PRIMARY[0], TradeRules(hold_minutes=240)),
    "hold_none": (PRIMARY[0], TradeRules(hold_minutes=None)),
}
DIAGNOSTICS: dict[str, tuple[SignalRules, TradeRules]] = {
    "no_costs": (PRIMARY[0], TradeRules(commission=0, entry_slip=0, exit_slip=0)),
    "costs_doubled": (PRIMARY[0], TradeRules(commission=0.45, entry_slip=1.0, exit_slip=1.0)),
    "reversed": (PRIMARY[0], TradeRules(reverse=True)),
}


def windows(days: Sequence[Day]) -> tuple[list[Day], list[Day]]:
    return [d for d in days if d.day < SPLIT], [d for d in days if d.day >= SPLIT]


def _row(trades: Sequence[Trade], days: Sequence[Day], resamples: int) -> dict:
    parts: list[Summary] = []
    for window in windows(days):
        keys = {d.day for d in window}
        parts.append(summarize([t for t in trades if t.day in keys], sorted(keys), resamples))
    return {"in_sample": asdict(parts[0]), "out_of_sample": asdict(parts[1]), "grade": grade(parts[0], parts[1], MIN_GRADED)}


def _book_group(nets: Sequence[float]) -> dict:
    return {"trades": len(nets), "mean": sum(nets) / len(nets) if nets else None}


def _gate_effect(days: Sequence[Day], everything: Sequence[Trade], name: str, resamples: int) -> dict:
    """Trades the gate keeps against the trades it removes, on the ungated trade list. Sessions without a
    bias (too little history, or exactly flat) are left out."""
    bias = {d.day: d.bias[name] for d in days}
    out = {}
    for label, window in zip(("in_sample", "out_of_sample"), windows(days)):
        keys = sorted(d.day for d in window)
        inside = [t for t in everything if t.day in set(keys) and bias[t.day] != 0]
        kept = [t for t in inside if bias[t.day] == (1 if t.side == "long" else -1)]
        removed = [t for t in inside if bias[t.day] != (1 if t.side == "long" else -1)]
        out[label] = {"kept": len(kept), "removed": len(removed),
                      "kept_mean": sum(t.net for t in kept) / len(kept) if kept else None,
                      "removed_mean": sum(t.net for t in removed) / len(removed) if removed else None,
                      "difference_interval": bootstrap_difference(kept, removed, keys, resamples)}
    return out


def load_book(path: str) -> dict[date, tuple[str, list[Snapshot]]]:
    """Snapshots per session with the contract of the session's last snapshot; other contracts are dropped."""
    rows: dict[date, list[tuple[str, Snapshot]]] = defaultdict(list)
    with gzip.open(path, "rt", newline="") as f:
        for r in csv.DictReader(f):
            t = datetime.fromtimestamp(int(r["t"]), timezone.utc)
            day, minute = session_of(t)
            rows[day].append((r["contract"], Snapshot(minute + t.second / 60, tuple(float(x) for x in r["bs"].split()),
                                                      tuple(float(x) for x in r["a_s"].split()))))
    return {day: (found[-1][0], [s for name, s in found if name == found[-1][0]]) for day, found in rows.items()}


def book_study(days: Sequence[Day], book: dict[date, tuple[str, list[Snapshot]]]) -> dict:
    """The primary trades of the recorded sessions, split by the wall filter."""
    rows = []
    sessions = {}
    for d in days:
        if d.day not in book:
            continue
        contract, snapshots = book[d.day]
        sessions[d.day.isoformat()] = {"contract": contract, "rth_snapshots": sum(1 for s in snapshots if 0 <= s.minute < RTH_MINUTES)}
        signals = {s.minute: s for s in find_signals(d.bars, d.levels, PRIMARY[0])}
        for trade in run_session(d.day, d.bars, list(signals.values()), d.day_range, PRIMARY[1]):
            signal = signals[trade.signal_minute]
            rows.append({"day": d.day.isoformat(), "minute": signal.minute, "side": signal.side, "levels": signal.levels,
                         "extreme": signal.extreme, "wall": wall_state(snapshots, signal), "net": trade.net})
    groups = {name: _book_group([r["net"] for r in rows if r["wall"] is state])
              for name, state in (("wall", True), ("no_wall", False), ("book_not_recorded", None))}
    enough = min(groups["wall"]["trades"], groups["no_wall"]["trades"]) >= MIN_GRADED
    return {"sessions": sessions, "trades": len(rows), **groups, "enough_trades": enough, "rows": rows}


def load_live(path: str) -> dict[date, list[Bar]]:
    out: dict[date, list[Bar]] = defaultdict(list)
    with gzip.open(path, "rt", newline="") as f:
        for r in csv.DictReader(f):
            day, minute = session_of(datetime.fromtimestamp(int(r["t"]), timezone.utc))
            out[day].append(Bar(minute, *(float(r[k]) for k in ("open", "high", "low", "close", "volume"))))
    return {day: sorted(bars) for day, bars in out.items()}


def live_study(days: Sequence[Day], live: dict[date, list[Bar]]) -> dict:
    """The same rules and levels on the live tape and on the IBKR bars, for the sessions with a full tape."""
    out = {"sessions": 0, "same": 0, "only_live": 0, "only_ibkr": 0, "minutes": 0, "different_minutes": 0}
    for d in days:
        bars = live.get(d.day, [])
        if len(rth(bars)) < MIN_FULL_MINUTES:
            continue
        out["sessions"] += 1
        ibkr = {b.minute: b for b in rth(d.bars)}
        for bar in rth(bars):
            other = ibkr.get(bar.minute)
            if other is not None:
                out["minutes"] += 1
                out["different_minutes"] += (bar.high, bar.low, bar.close) != (other.high, other.low, other.close)
        found, expected = ({(s.minute, s.side, s.levels) for s in find_signals(x, d.levels)} for x in (bars, d.bars))
        out["same"] += len(found & expected)
        out["only_live"] += len(found - expected)
        out["only_ibkr"] += len(expected - found)
    return out


def study(days: Sequence[Day], resamples: int = 10_000, book: dict[date, tuple[str, list[Snapshot]]] | None = None) -> dict:
    primary = trades_of(days, *PRIMARY)
    table = {"primary": _row(primary, days, resamples)}
    for name in BIASES:
        table[f"bias_{name}"] = _row(trades_of(days, *PRIMARY, with_bias(name)), days, resamples)
    for name, rules in (*VARIANTS.items(), *DIAGNOSTICS.items()):
        table[name] = _row(trades_of(days, *rules), days, resamples)
    by_level: dict[str, list[float]] = defaultdict(list)
    for t in primary:
        by_level["+".join(t.levels)].append(t.net)
    return {
        "table": table,
        "gate_effect": {name: _gate_effect(days, primary, name, resamples) for name in BIASES},
        "without_reel_example": _row([t for t in primary if t.day != REEL_EXAMPLE], days, resamples),
        "signals": sum(len(find_signals(d.bars, d.levels, PRIMARY[0])) for d in days),
        "by_level": {k: {"trades": len(v), "mean": sum(v) / len(v)} for k, v in sorted(by_level.items())},
        "book": None if book is None else book_study(days, book),
        "daily": [[d.isoformat(), sum(t.net for t in primary if t.day == d)] for d in sorted({t.day for t in primary})],
    }


def proxy_study(days: Sequence[Day], resamples: int = 10_000) -> dict:
    """QQQ bars from 2005: no overnight levels, last signal 15:30, flat at 16:00."""
    signal_rules = replace(PRIMARY[0], levels=("PDH", "PDL", "SH", "SL"), last_close=360)
    trade_rules = replace(PRIMARY[1], flat_minute=RTH_MINUTES)
    keys = [d.day for d in days]
    out = {}
    gates: dict[str, Callable[[Day, Signal], bool]] = {"primary": lambda _d, _s: True, **{f"bias_{b}": with_bias(b) for b in BIASES}}
    for name, gate in gates.items():
        found = trades_of(days, signal_rules, trade_rules, gate)
        out[name] = asdict(summarize(found, keys, resamples))
        if name == "primary":
            years: dict[int, list[float]] = defaultdict(list)
            for t in found:
                years[t.day.year].append(t.net)
            out["years"] = {y: {"trades": len(v), "mean": sum(v) / len(v)} for y, v in sorted(years.items())}
    free = trades_of(days, signal_rules, replace(trade_rules, commission=0, entry_slip=0, exit_slip=0))
    out["no_costs"] = asdict(summarize(free, keys, resamples))
    out["window"] = [keys[0].isoformat(), keys[-1].isoformat()]
    return out


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--nq", required=True)
    ap.add_argument("--book")
    ap.add_argument("--live")
    ap.add_argument("--qqq")
    ap.add_argument("--ndx")
    ap.add_argument("--qqq-daily")
    ap.add_argument("--resamples", type=int, default=10_000)
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    try:
        days, info = build_nq_days(load_contracts(a.nq))
    except MissingBarsError as error:
        ap.error(str(error))
    if info["missing"]:
        ap.error(f"no bars for {len(info['missing'])} trading days, fetch them first: {info['missing'][:10]}")
    result = {"spec": "docs/specs/strategies/failed-break-reversion-nq.md", "data": info,
              "nq": study(days, a.resamples, load_book(a.book) if a.book else None)}
    if a.live:
        result["live"] = live_study(days, load_live(a.live))
    if a.qqq:
        if not (a.ndx and a.qqq_daily):
            ap.error("--qqq needs --ndx and --qqq-daily")
        proxy = build_qqq_days(a.qqq, load_yahoo(a.ndx)[0], load_yahoo(a.qqq_daily)[0])
        result["qqq_proxy"] = proxy_study(proxy, a.resamples)
    Path(a.out).write_text(json.dumps(result, indent=1))
    print(json.dumps({"data": {k: info[k] for k in ("sessions", "first", "last")},
                      "grades": {k: v["grade"] for k, v in result["nq"]["table"].items()}}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
