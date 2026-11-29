"""Pre-registered true-delta confirmation filter tests for AMT rules A and C (synthetic)."""
from __future__ import annotations

import csv
import importlib.util
import json
from datetime import date, timedelta
from pathlib import Path

import pytest

from strategies.imom.data import is_closed, is_early_close, ms_at
from strategies.noise_band import Bar, Session
from strategies.order_flow_amt import delta_filter, rules
from strategies.order_flow_amt.data import FLOW_COLUMNS, FlowMinute
from strategies.order_flow_amt.options import OPEN_MINUTE_OF_DAY
from strategies.order_flow_amt.rules import BAR_MINUTES, FULL_BARS, Trade

REPO_ROOT = Path(__file__).resolve().parents[3]
RUNNER_PATH = REPO_ROOT / "research" / "backtests" / "order-flow-amt" / "run_delta_filter.py"


def _load_runner():
    spec = importlib.util.spec_from_file_location("order_flow_amt_run_delta_filter", RUNNER_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _full_rth_days(start: str, count: int) -> list[date]:
    days: list[date] = []
    cur = date.fromisoformat(start)
    while len(days) < count:
        if not is_closed(cur) and not is_early_close(cur):
            days.append(cur)
        cur += timedelta(days=1)
    return days


def _make_flow_day(
    day: str,
    symbol: str,
    *,
    covered_minutes: int = 390,
    covered_seconds: int = 60,
    delta_per_minute: float = 10.0,
) -> dict[int, FlowMinute]:
    open_ms = int(ms_at(day, OPEN_MINUTE_OF_DAY))
    out: dict[int, FlowMinute] = {}
    for offset in range(390):
        minute_ms = open_ms + offset * 60_000
        cov = covered_seconds if offset < covered_minutes else 20
        out[minute_ms] = FlowMinute(symbol, minute_ms, delta_per_minute, 100.0, cov)
    return out


def _flat_session(day: date, base: float = 100.0) -> Session:
    bars = tuple(Bar(BAR_MINUTES * i, base, base + 2.0, base - 2.0, base, 1000.0) for i in range(FULL_BARS))
    return Session(day, bars)


def _rule_a_session(day: date, *, side: int, winner: bool, base: float = 100.0) -> Session:
    """Build a 78-bar session triggering Rule A (failed auction) on bar 8 (10:15 close), entry bar 9."""
    bars: list[Bar] = []
    for k in range(FULL_BARS):
        minute = BAR_MINUTES * k
        if k < 6:
            # Stay strictly inside prior value area [99.2, 102.08] before the bar 6 probe.
            bars.append(Bar(minute, base, base + 0.4, base - 0.4, base, 100.0))
        elif side == 1:
            if k == 6:
                bars.append(Bar(minute, base - 0.5, base - 0.4, base - 4.0, base - 3.0, 10.0))
            elif k == 7:
                bars.append(Bar(minute, base - 0.6, base - 0.4, base - 0.7, base - 0.5, 10.0))
            elif k == 8:
                bars.append(Bar(minute, base - 0.5, base - 0.3, base - 0.6, base - 0.4, 10.0))
            elif k == 9:
                if winner:
                    bars.append(Bar(minute, base - 0.4, base + 0.5, base - 0.5, base + 0.2, 10.0))
                else:
                    bars.append(Bar(minute, base - 0.4, base - 0.3, base - 4.5, base - 4.2, 10.0))
            else:
                bars.append(Bar(minute, base, base + 2.0, base - 2.0, base, 1000.0))
        else:
            if k == 6:
                bars.append(Bar(minute, base + 0.5, base + 4.0, base + 0.4, base + 3.0, 10.0))
            elif k == 7:
                bars.append(Bar(minute, base + 0.6, base + 0.7, base + 0.4, base + 0.5, 10.0))
            elif k == 8:
                bars.append(Bar(minute, base + 0.5, base + 0.6, base + 0.3, base + 0.4, 10.0))
            elif k == 9:
                if winner:
                    bars.append(Bar(minute, base + 0.4, base + 0.5, base - 0.5, base - 0.2, 10.0))
                else:
                    bars.append(Bar(minute, base + 0.4, base + 4.5, base + 0.3, base + 4.2, 10.0))
            else:
                bars.append(Bar(minute, base, base + 2.0, base - 2.0, base, 1000.0))
    return Session(day, tuple(bars))


def _write_bar_csv(path: Path, sessions: list[Session]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.writer(handle)
        for session in sessions:
            day_iso = session.day.isoformat()
            for bar in session.bars:
                epoch = int(ms_at(day_iso, OPEN_MINUTE_OF_DAY + bar.minute) // 1000)
                writer.writerow([epoch, bar.open, bar.high, bar.low, bar.close, bar.volume])

def _write_flow_csv(path: Path, flow: dict[str, dict[int, FlowMinute]]) -> None:
    with path.open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(FLOW_COLUMNS)
        for symbol in sorted(flow):
            for minute_ms in sorted(flow[symbol]):
                row = flow[symbol][minute_ms]
                writer.writerow([symbol, minute_ms, row.delta, 0, 0, row.volume, row.covered_seconds, 10, 100.0])


def test_spec_sha256_matches_frozen_spec(tmp_path):
    assert delta_filter.spec_sha256() == delta_filter.SPEC_SHA256
    copy = tmp_path / "spec.md"
    original = delta_filter.SPEC.read_text()
    copy.write_text(original + "\nAppended result note.\n")
    assert delta_filter.spec_sha256(copy) == delta_filter.SPEC_SHA256
    copy.write_text(original.replace("MIN_SESSIONS = 60", "MIN_SESSIONS = 30"))
    assert delta_filter.spec_sha256(copy) != delta_filter.SPEC_SHA256


def test_earliest_ready_day_skips_holidays_and_early_closes():
    assert delta_filter.earliest_ready_day(0, "2026-11-28") is None
    assert delta_filter.earliest_ready_day(4, "2026-11-19") == "2026-11-25"
    assert delta_filter.earliest_ready_day(60, "2026-11-19") == "2027-02-22"
    assert delta_filter.earliest_ready_day(56, "2026-11-28") == "2027-02-22"


def test_readiness_filters_prestream_closed_early_close_and_undercovered_days():
    flow: dict[str, dict[int, FlowMinute]] = {"ES": {}, "NQ": {}}
    # Pre-stream day (2026-11-19) -> skipped
    flow["ES"].update(_make_flow_day("2026-11-19", "ES", covered_minutes=390))
    flow["NQ"].update(_make_flow_day("2026-11-19", "NQ", covered_minutes=390))
    # Qualifying full RTH days: 2026-11-20, 2026-11-23
    for day in ("2026-11-20", "2026-11-23"):
        flow["ES"].update(_make_flow_day(day, "ES", covered_minutes=370, covered_seconds=55))
        flow["NQ"].update(_make_flow_day(day, "NQ", covered_minutes=370, covered_seconds=55))
    # ES ok, NQ under-covered on 2026-11-24
    flow["ES"].update(_make_flow_day("2026-11-24", "ES", covered_minutes=375))
    flow["NQ"].update(_make_flow_day("2026-11-24", "NQ", covered_minutes=369))
    # ES under-covered, NQ ok on 2026-11-25
    flow["ES"].update(_make_flow_day("2026-11-25", "ES", covered_minutes=360))
    flow["NQ"].update(_make_flow_day("2026-11-25", "NQ", covered_minutes=390))
    # Thanksgiving (closed) 2026-11-26 and Black Friday (early close) 2026-11-27
    for day in ("2026-11-26", "2026-11-27"):
        flow["ES"].update(_make_flow_day(day, "ES", covered_minutes=390))
        flow["NQ"].update(_make_flow_day(day, "NQ", covered_minutes=390))
    # Both under-covered on 2026-11-30 (even with pre-market minutes added)
    flow["ES"].update(_make_flow_day("2026-11-30", "ES", covered_minutes=100))
    flow["NQ"].update(_make_flow_day("2026-11-30", "NQ", covered_minutes=100))
    pre_ms = int(ms_at("2026-11-30", 8 * 60))
    flow["ES"][pre_ms] = FlowMinute("ES", pre_ms, 50.0, 100.0, 60)

    status = delta_filter.readiness(flow, as_of="2026-11-30")
    assert status["ready"] is False
    assert status["qualifyingCount"] == 2
    assert status["qualifyingDays"] == ["2026-11-20", "2026-11-23"]
    assert status["preStreamDaysSkipped"] == 1
    assert status["disqualifiedCounts"] == {
        "both_under_covered": 1,
        "closed": 1,
        "early_close": 1,
        "es_under_covered": 1,
        "nq_under_covered": 1,
    }
    assert status["remainingSessions"] == 58

    with pytest.raises(ValueError):
        delta_filter.readiness(flow, min_sessions=59)
    with pytest.raises(ValueError):
        delta_filter.readiness(flow, min_covered_minutes=369)
    with pytest.raises(ValueError):
        delta_filter.readiness(flow, first_day="2026-11-19")


def test_delta_reading_window_clipping_coverage_and_zero_delta():
    day = "2026-11-20"
    open_ms = int(ms_at(day, OPEN_MINUTE_OF_DAY))
    # Signal at bar 0 (09:35 close): 5-minute window [09:30..09:34], requires ceil(0.9 * 5) = 5 covered minutes.
    es_four = {open_ms + i * 60_000: FlowMinute("ES", open_ms + i * 60_000, 10.0, 50.0, 60) for i in range(4)}
    es_four[open_ms + 4 * 60_000] = FlowMinute("ES", open_ms + 4 * 60_000, 10.0, 50.0, 54)  # below 55s
    early_trade = Trade("SPY", day, "A", 1, 0, 1, 10, 100.0, 101.0, 99.0, 101.0, 1.0, 1.0, "target")
    r_unmeasured = delta_filter.delta_reading(early_trade, {"ES": es_four})
    assert r_unmeasured["windowMinutes"] == 5
    assert r_unmeasured["requiredMinutes"] == 5
    assert r_unmeasured["coveredMinutes"] == 4
    assert r_unmeasured["measured"] is False
    assert r_unmeasured["agrees"] is None and r_unmeasured["delta"] is None

    es_five = dict(es_four)
    es_five[open_ms + 4 * 60_000] = FlowMinute("ES", open_ms + 4 * 60_000, 10.0, 50.0, 55)
    r_measured = delta_filter.delta_reading(early_trade, {"ES": es_five})
    assert r_measured["measured"] is True and r_measured["delta"] == 50.0 and r_measured["agrees"] is True

    # Signal at bar 10 (10:25 close): 30-minute window [09:55..10:24], requires 27 covered minutes.
    # Test QQQ -> NQ mapping and zero delta -> measured=True, agrees=False.
    start_ms = int(ms_at(day, OPEN_MINUTE_OF_DAY + 25))
    nq_zero = {
        start_ms + i * 60_000: FlowMinute("NQ", start_ms + i * 60_000, 5.0 if i % 2 == 0 else -5.0, 50.0, 60)
        for i in range(28)
    }
    qqq_short = Trade("QQQ", day, "C", -1, 10, 11, 20, 100.0, 99.0, 101.0, 99.0, 1.0, 1.0, "target")
    r_zero = delta_filter.delta_reading(qqq_short, {"NQ": nq_zero})
    assert r_zero["source"] == "NQ" and r_zero["windowMinutes"] == 30 and r_zero["requiredMinutes"] == 27
    assert r_zero["measured"] is True and r_zero["delta"] == 0.0 and r_zero["agrees"] is False

    # Negative delta on short agrees
    nq_neg = {start_ms + i * 60_000: FlowMinute("NQ", start_ms + i * 60_000, -2.0, 50.0, 60) for i in range(27)}
    r_short_ok = delta_filter.delta_reading(qqq_short, {"NQ": nq_neg})
    assert r_short_ok["measured"] is True and r_short_ok["agrees"] is True


def test_permutation_test_deterministic_and_separates_lift_from_null():
    empty = delta_filter.permutation_test([], [1.0, 2.0])
    assert empty["pValue"] is None and empty["observedLiftUsd"] is None

    kept = [250.0] * 35
    dropped = [-250.0] * 35
    p1 = delta_filter.permutation_test(kept, dropped, permutations=2000, seed=42)
    p2 = delta_filter.permutation_test(kept, dropped, permutations=2000, seed=42)
    assert p1 == p2
    assert p1["observedLiftUsd"] == pytest.approx(500.0)
    assert p1["pValue"] < delta_filter.ALPHA

    flat = delta_filter.permutation_test([10.0] * 20, [10.0] * 20, permutations=500, seed=42)
    assert flat["pValue"] == pytest.approx(1.0)

    worse = delta_filter.permutation_test([-100.0] * 20, [100.0] * 20, permutations=500, seed=42)
    assert worse["pValue"] > 0.5

    with pytest.raises(ValueError):
        delta_filter.permutation_test([1.0], [2.0], permutations=0)


def test_verdict_order_enforces_sample_cost_stress_and_bonferroni_alpha():
    good_perm = {"pValue": 0.001}
    weak_perm = {"pValue": 0.02}
    assert delta_filter.verdict_of("A", 59, 40, 40, 5000.0, 2000.0, good_perm)[0] == "needs-more-data"
    assert delta_filter.verdict_of("A", 60, 29, 40, 5000.0, 2000.0, good_perm)[0] == "needs-more-data"
    assert delta_filter.verdict_of("A", 60, 40, 29, 5000.0, 2000.0, good_perm)[0] == "needs-more-data"
    assert delta_filter.verdict_of("A", 60, 40, 40, 0.0, 2000.0, good_perm)[0] == "no-edge"
    assert delta_filter.verdict_of("A", 60, 40, 40, 5000.0, -10.0, good_perm)[0] == "no-edge"
    assert delta_filter.verdict_of("A", 60, 40, 40, 5000.0, 2000.0, {"pValue": None})[0] == "no-edge"
    assert delta_filter.verdict_of("A", 60, 40, 40, 5000.0, 2000.0, weak_perm)[0] == "no-edge"
    v, text = delta_filter.verdict_of("A", 60, 40, 40, 5000.0, 2000.0, good_perm)
    assert v == "promising" and "confirmation study needed" in text


def test_bar_coverage_problems_enforces_order_prior_day_and_atr14_warmup():
    # Monday 2026-11-30 follows Black Friday 2026-11-27 (early close) -> allowed without prior full day.
    sessions = {
        "SPY": [_flat_session(date(2026, 11, 30))],
        "QQQ": [_flat_session(date(2026, 11, 30))],
    }
    assert delta_filter.bar_coverage_problems(sessions, ["2026-11-30"]) == []
    # Tuesday 2026-12-01 missing -> flagged.
    problems = delta_filter.bar_coverage_problems(sessions, ["2026-12-01"])
    assert len(problems) == 2 and all("missing full 78-bar" in p for p in problems)
    # Only 2026-12-01 present without 2026-11-30 -> missing prior day flagged.
    only_tue = {"SPY": [_flat_session(date(2026, 12, 1))], "QQQ": [_flat_session(date(2026, 12, 1))]}
    prior_problems = delta_filter.bar_coverage_problems(only_tue, ["2026-12-01"])
    assert len(prior_problems) == 2 and all("missing prior" in p for p in prior_problems)
    # Both 2026-11-30 and 2026-12-01 present, but < 15 prior sessions -> ATR14 warm-up flagged!
    two_days = {
        "SPY": [_flat_session(date(2026, 11, 30)), _flat_session(date(2026, 12, 1))],
        "QQQ": [_flat_session(date(2026, 11, 30)), _flat_session(date(2026, 12, 1))],
    }
    warmup_problems = delta_filter.bar_coverage_problems(two_days, ["2026-12-01"])
    assert len(warmup_problems) == 2 and all("ATR14 warm-up" in p for p in warmup_problems)
    # Unsorted or duplicate sessions -> flagged immediately.
    unsorted = {
        "SPY": [_flat_session(date(2026, 12, 1)), _flat_session(date(2026, 11, 30))],
        "QQQ": [_flat_session(date(2026, 11, 30)), _flat_session(date(2026, 11, 30))],
    }
    order_problems = delta_filter.bar_coverage_problems(unsorted, ["2026-12-01"])
    assert len(order_problems) == 2 and all("strictly ascending" in p for p in order_problems)

def test_run_is_strictly_time_gated_below_60_sessions():
    flow: dict[str, dict[int, FlowMinute]] = {"ES": {}, "NQ": {}}
    for day in ("2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25"):
        flow["ES"].update(_make_flow_day(day, "ES"))
        flow["NQ"].update(_make_flow_day(day, "NQ"))
    # Empty sessions proves bars are never touched while time-gated.
    out = delta_filter.run({}, flow, as_of="2026-11-28")
    assert out["status"] == "time-gated"
    assert out["verdict"] == "needs-more-data"
    assert out["rules"] is None and out["verdicts"] is None
    assert out["readiness"]["qualifyingCount"] == 4
    assert out["readiness"]["earliestReadyDay"] == "2027-02-22"


def _synthetic_65_session_dataset():
    """Build 65 full streamed sessions from 2026-11-20 plus 15 prior days (for ATR14) with Rule A signals."""
    # Need >= 15 prior full days so prior_levels (ATR14) is always available starting on 2026-11-20.
    prior_days: list[date] = []
    probe = date(2026, 11, 19)
    while len(prior_days) < 16:
        if not is_closed(probe) and not is_early_close(probe):
            prior_days.append(probe)
        probe -= timedelta(days=1)
    prior_days.reverse()

    stream_days = _full_rth_days("2026-11-20", 65)
    # Include any intermediate early-close days in the calendar list as non-tradable half-days so session order matches.
    all_calendar_days: list[date] = list(prior_days)
    cur = date(2026, 11, 20)
    while cur <= stream_days[-1]:
        if not is_closed(cur):
            all_calendar_days.append(cur)
        cur += timedelta(days=1)

    stream_index = {d: idx for idx, d in enumerate(stream_days)}
    spy_sessions: list[Session] = []
    qqq_sessions: list[Session] = []
    flow: dict[str, dict[int, FlowMinute]] = {"ES": {}, "NQ": {}}

    for d in all_calendar_days:
        if is_early_close(d):
            half_bars = tuple(Bar(BAR_MINUTES * i, 100.0, 100.5, 99.5, 100.0, 1000.0) for i in range(42))
            spy_sessions.append(Session(d, half_bars, False, False))
            qqq_sessions.append(Session(d, half_bars, False, False))
            continue
        if d not in stream_index:
            spy_sessions.append(_flat_session(d))
            qqq_sessions.append(_flat_session(d))
            continue
        idx = stream_index[d]
        winner = idx % 2 == 0
        # Even sessions: long winner + positive delta (kept wins); odd sessions: long loser + negative delta (dropped loses).
        spy_sessions.append(_rule_a_session(d, side=1, winner=winner))
        qqq_sessions.append(_rule_a_session(d, side=1, winner=winner))
        delta_val = 25.0 if winner else -25.0
        day_iso = d.isoformat()
        flow["ES"].update(_make_flow_day(day_iso, "ES", covered_minutes=390, delta_per_minute=delta_val))
        flow["NQ"].update(_make_flow_day(day_iso, "NQ", covered_minutes=390, delta_per_minute=delta_val))

    return {"SPY": spy_sessions, "QQQ": qqq_sessions}, flow, stream_days


def test_run_end_to_end_on_65_synthetic_streamed_sessions():
    sessions, flow, stream_days = _synthetic_65_session_dataset()
    out = delta_filter.run(sessions, flow, permutations=1000, seed=7)
    assert out["status"] == "completed"
    assert out["days"]["count"] == 65
    assert out["days"]["first"] == stream_days[0].isoformat()
    assert out["days"]["last"] == stream_days[-1].isoformat()

    # Rule A has >= 30 kept winners and >= 30 dropped losers -> promising!
    rule_a = out["rules"]["A"]
    assert rule_a["counts"]["kept"] >= 30
    assert rule_a["counts"]["dropped"] >= 30
    assert rule_a["counts"]["unmeasured"] == 0
    assert rule_a["arms"]["kept"]["base"]["netUsd"] > 0
    assert rule_a["arms"]["kept"]["stress"]["netUsd"] > 0
    assert rule_a["arms"]["dropped"]["base"]["netUsd"] < 0
    assert rule_a["permutation"]["pValue"] < delta_filter.ALPHA
    assert out["verdicts"]["A"]["verdict"] == "promising"
    # Rule C had no acceptance signals in this synthetic setup -> needs-more-data.
    assert out["verdicts"]["C"]["verdict"] == "needs-more-data"
    assert out["verdict"] == "promising"

    # Ex-dividend exclusion removes all trades when all days are marked ex-div.
    all_days = frozenset(d.isoformat() for d in stream_days)
    excluded = delta_filter.run(sessions, flow, ex_dates={"SPY": all_days, "QQQ": all_days}, permutations=100)
    assert excluded["rules"]["A"]["counts"]["allSignals"] == 0
    assert excluded["verdict"] == "needs-more-data"


def test_cli_check_floor_enforcement_and_full_run(tmp_path, capsys):
    runner = _load_runner()

    # 1. Time-gated --check with 4 sessions -> exit 3
    flow_4 = {"ES": {}, "NQ": {}}
    for day in ("2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25"):
        flow_4["ES"].update(_make_flow_day(day, "ES"))
        flow_4["NQ"].update(_make_flow_day(day, "NQ"))
    csv_4 = tmp_path / "flow4.csv"
    _write_flow_csv(csv_4, flow_4)

    rc = runner.main(["--check", "--flow-minutes", str(csv_4), "--as-of", "2026-11-28"])
    assert rc == delta_filter.EXIT_TIME_GATED
    stdout = capsys.readouterr().out
    assert "TIME-GATED (4 of 60" in stdout and "2027-02-22" in stdout

    rc_json = runner.main(["--check", "--json", "--flow-minutes", str(csv_4), "--as-of", "2026-11-28"])
    assert rc_json == delta_filter.EXIT_TIME_GATED
    payload = json.loads(capsys.readouterr().out)
    assert payload["ready"] is False and payload["qualifyingCount"] == 4 and payload["earliestReadyDay"] == "2027-02-22"

    # 2. Lowering floors exits 2 and writes nothing
    out_dir = tmp_path / "out_refused"
    assert runner.main(["--flow-minutes", str(csv_4), "--min-sessions", "59", "--out", str(out_dir), "--allow-dirty"]) == 2
    assert runner.main(["--flow-minutes", str(csv_4), "--min-covered", "369", "--out", str(out_dir), "--allow-dirty"]) == 2
    assert runner.main(["--flow-minutes", str(csv_4), "--first-day", "2026-11-19", "--out", str(out_dir), "--allow-dirty"]) == 2
    assert not out_dir.exists()

    # 3. Missing flow_minutes file exits 2
    assert runner.main(["--check", "--flow-minutes", str(tmp_path / "missing.csv")]) == 2

    # 4. Output folder inside repository is refused
    with pytest.raises(SystemExit):
        runner.main(["--flow-minutes", str(csv_4), "--out", str(REPO_ROOT / "tmp-bad"), "--allow-dirty"])

    # 5. Full synthetic 65-session run writes results.json and summary.md
    sessions, flow_65, _ = _synthetic_65_session_dataset()
    ib_dir = tmp_path / "ib"
    div_dir = tmp_path / "div"
    div_dir.mkdir()
    for symbol in ("SPY", "QQQ"):
        _write_bar_csv(ib_dir / symbol / "bars.csv", sessions[symbol])
        (div_dir / f"{symbol}.csv").write_text("ex_date,amount\n2025-01-02,1.0\n")
    csv_65 = tmp_path / "flow65.csv"
    _write_flow_csv(csv_65, flow_65)

    assert runner.main(["--check", "--flow-minutes", str(csv_65)]) == 0
    capsys.readouterr()

    out_ok = tmp_path / "run_out"
    rc_run = runner.main([
        "--flow-minutes", str(csv_65),
        "--ib", str(ib_dir),
        "--yahoo", str(tmp_path / "no-yahoo"),
        "--dividends", str(div_dir),
        "--out", str(out_ok),
        "--allow-dirty",
    ])
    assert rc_run == 0
    results = json.loads((out_ok / "results.json").read_text())
    summary_md = (out_ok / "summary.md").read_text()
    assert results["status"] == "completed" and results["verdict"] == "promising"
    assert results["spec"]["sha256"] == delta_filter.SPEC_SHA256
    assert results["spec"]["parentSha256"] == rules.SPEC_SHA256
    assert "Order flow / AMT true-delta confirmation filter: promising" in summary_md


def test_unmeasured_trades_no_edge_verdict_and_missing_bar_refusal(tmp_path, monkeypatch):
    sessions, flow, stream_days = _synthetic_65_session_dataset()

    # Drop coverage for 10 minutes right before bar 8 close (10:05..10:14) on day 0 of ES only.
    # Total covered ES minutes on day 0 = 380 >= 370 (session still qualifies),
    # while the 30-min pre-signal window has only 20/30 covered (< 27 required -> unmeasured).
    day0 = stream_days[0].isoformat()
    open_ms = int(ms_at(day0, OPEN_MINUTE_OF_DAY))
    for offset in range(35, 45):
        m_ms = open_ms + offset * 60_000
        flow["ES"][m_ms] = FlowMinute("ES", m_ms, 25.0, 100.0, 10)

    # Flip delta sign across all sessions so kept trades are the losers and dropped trades are winners -> no-edge.
    flipped = {
        sym: {ms: FlowMinute(r.symbol, r.minute_ms, -r.delta, r.volume, r.covered_seconds) for ms, r in rows.items()}
        for sym, rows in flow.items()
    }
    out = delta_filter.run(sessions, flipped, permutations=500, seed=7)
    assert out["status"] == "completed"
    assert out["rules"]["A"]["counts"]["unmeasured"] == 1
    assert out["rules"]["A"]["bySymbol"]["SPY"]["unmeasuredTrades"] == 1
    assert out["verdicts"]["A"]["verdict"] == "no-edge"
    assert out["verdict"] == "no-edge"

    # Missing bar coverage raises ValueError inside delta_filter.run
    truncated = {"SPY": sessions["SPY"][:-1], "QQQ": sessions["QQQ"]}
    with pytest.raises(ValueError, match="Bar coverage incomplete"):
        delta_filter.run(truncated, flow, permutations=100)

    # Runner edge cases: normal run time-gated -> exit 3; --dry-run writes nothing -> exit 0;
    # missing bars -> exit 2; modified spec -> exit 2.
    runner = _load_runner()
    csv_4 = tmp_path / "flow4.csv"
    _write_flow_csv(csv_4, {s: _make_flow_day("2026-11-20", s) for s in ("ES", "NQ")})
    assert runner.main(["--flow-minutes", str(csv_4), "--out", str(tmp_path / "tg"), "--allow-dirty"]) == 3
    assert not (tmp_path / "tg").exists()

    ib_dir = tmp_path / "ib"
    div_dir = tmp_path / "div"
    div_dir.mkdir()
    for symbol in ("SPY", "QQQ"):
        _write_bar_csv(ib_dir / symbol / "bars.csv", sessions[symbol])
        (div_dir / f"{symbol}.csv").write_text("ex_date,amount\n2025-01-02,1.0\n")
    csv_65 = tmp_path / "flow65.csv"
    _write_flow_csv(csv_65, flow)

    dry_out = tmp_path / "dry_out"
    assert runner.main([
        "--dry-run", "--flow-minutes", str(csv_65), "--ib", str(ib_dir),
        "--yahoo", str(tmp_path / "no-yahoo"), "--dividends", str(div_dir), "--out", str(dry_out),
    ]) == 0
    assert not dry_out.exists()

    # Missing bars exits 2
    assert runner.main([
        "--flow-minutes", str(csv_65), "--ib", str(tmp_path / "empty-ib"),
        "--yahoo", str(tmp_path / "no-yahoo"), "--dividends", str(div_dir),
        "--out", str(tmp_path / "bad-bars"), "--allow-dirty",
    ]) == 2

    # Spec mismatch exits 2
    monkeypatch.setattr(runner.delta_filter, "SPEC_SHA256", "0" * 64)
    assert runner.main([
        "--flow-minutes", str(csv_65), "--ib", str(ib_dir),
        "--yahoo", str(tmp_path / "no-yahoo"), "--dividends", str(div_dir),
        "--out", str(tmp_path / "bad-spec"), "--allow-dirty",
    ]) == 2


def test_strict_iso_dates_minute_alignment_and_dst_spring_forward():
    for bad_day in ("20261119", "2026-W47-1"):
        with pytest.raises(ValueError, match="canonical YYYY-MM-DD"):
            delta_filter.readiness({}, first_day=bad_day)
        with pytest.raises(ValueError, match="canonical YYYY-MM-DD"):
            delta_filter.readiness({}, as_of=bad_day)
        with pytest.raises(ValueError, match="canonical YYYY-MM-DD"):
            delta_filter.earliest_ready_day(1, bad_day)

    # Non-minute-aligned timestamp is rejected by readiness() so readiness and delta_reading stay aligned.
    bad_ms = int(ms_at("2026-11-20", OPEN_MINUTE_OF_DAY)) + 500
    with pytest.raises(ValueError, match="non-minute-aligned"):
        delta_filter.readiness({"ES": {bad_ms: FlowMinute("ES", bad_ms, 1.0, 10.0, 60)}, "NQ": {}})

    # DST Spring Forward occurs 2027-03-14; Monday 2027-03-15 is EDT (UTC-4).
    edt_day = "2027-03-15"
    flow_edt = {
        "ES": _make_flow_day(edt_day, "ES", covered_minutes=390, delta_per_minute=4.0),
        "NQ": _make_flow_day(edt_day, "NQ", covered_minutes=390, delta_per_minute=-3.0),
    }
    status = delta_filter.readiness(flow_edt, as_of=edt_day)
    assert status["qualifyingDays"] == [edt_day]
    spy_trade = Trade("SPY", edt_day, "A", 1, 10, 11, 20, 100.0, 101.0, 99.0, 101.0, 1.0, 1.0, "target")
    reading = delta_filter.delta_reading(spy_trade, flow_edt)
    assert reading["measured"] is True and reading["coveredMinutes"] == 30 and reading["delta"] == 120.0
    assert reading["agrees"] is True


def _rule_c_session(day: date, *, winner: bool, base: float = 100.0) -> Session:
    """Build a 78-bar session triggering Rule C (acceptance above VAH ~102.08) on bar 5, entry bar 6."""
    bars: list[Bar] = []
    for k in range(FULL_BARS):
        minute = BAR_MINUTES * k
        if k <= 5:
            # Six closes well above prior VAH (~102.08) with high volume so developing POC is above VAH.
            bars.append(Bar(minute, base + 2.5, base + 2.7, base + 2.4, base + 2.6, 500.0))
        elif k == 6:
            # Entry at open (base + 2.6). Target is ~VAH + VA_width (~105.0); stop is VAH - 0.01 (~102.07).
            if winner:
                bars.append(Bar(minute, base + 2.6, base + 6.0, base + 2.5, base + 5.5, 10.0))
            else:
                bars.append(Bar(minute, base + 2.6, base + 2.7, base + 1.5, base + 1.8, 10.0))
        else:
            # Rest of day stays centered at base with heavy volume so next day's prior profile stays centered.
            bars.append(Bar(minute, base, base + 2.0, base - 2.0, base, 1000.0))
    return Session(day, tuple(bars))


def test_rule_c_end_to_end_and_extra_cli_negative_paths(tmp_path, monkeypatch):
    prior_days: list[date] = []
    probe = date(2026, 11, 19)
    while len(prior_days) < 16:
        if not is_closed(probe) and not is_early_close(probe):
            prior_days.append(probe)
        probe -= timedelta(days=1)
    prior_days.reverse()

    stream_days = _full_rth_days("2026-11-20", 65)
    all_days: list[date] = list(prior_days)
    cur = date(2026, 11, 20)
    while cur <= stream_days[-1]:
        if not is_closed(cur):
            all_days.append(cur)
        cur += timedelta(days=1)

    stream_idx = {d: i for i, d in enumerate(stream_days)}
    sessions = {"SPY": [], "QQQ": []}
    flow: dict[str, dict[int, FlowMinute]] = {"ES": {}, "NQ": {}}
    for d in all_days:
        if is_early_close(d):
            half = tuple(Bar(BAR_MINUTES * i, 100.0, 100.5, 99.5, 100.0, 1000.0) for i in range(42))
            sessions["SPY"].append(Session(d, half, False, False))
            sessions["QQQ"].append(Session(d, half, False, False))
            continue
        if d not in stream_idx:
            sessions["SPY"].append(_flat_session(d))
            sessions["QQQ"].append(_flat_session(d))
            continue
        winner = stream_idx[d] % 2 == 0
        sessions["SPY"].append(_rule_c_session(d, winner=winner))
        sessions["QQQ"].append(_rule_c_session(d, winner=winner))
        delta_val = 20.0 if winner else -20.0
        flow["ES"].update(_make_flow_day(d.isoformat(), "ES", covered_minutes=390, delta_per_minute=delta_val))
        flow["NQ"].update(_make_flow_day(d.isoformat(), "NQ", covered_minutes=390, delta_per_minute=delta_val))

    out = delta_filter.run(sessions, flow, permutations=1000, seed=11)
    assert out["status"] == "completed"
    assert out["rules"]["C"]["counts"]["kept"] >= 30
    assert out["rules"]["C"]["counts"]["dropped"] >= 30
    assert out["verdicts"]["C"]["verdict"] == "promising"
    assert out["verdict"] == "promising"

    # Additional CLI negative paths: --dry-run while time-gated (exit 3), dirty tree without --allow-dirty (exit 2),
    # missing ex-dividend CSVs (exit 2), and parent rules.SPEC_SHA256 mismatch (exit 2).
    runner = _load_runner()
    csv_1 = tmp_path / "flow1.csv"
    _write_flow_csv(csv_1, {s: _make_flow_day("2026-11-20", s) for s in ("ES", "NQ")})
    assert runner.main(["--dry-run", "--flow-minutes", str(csv_1), "--out", str(tmp_path / "tg_dry")]) == 3

    ib_dir = tmp_path / "ib"
    div_dir = tmp_path / "div"
    div_dir.mkdir()
    for symbol in ("SPY", "QQQ"):
        _write_bar_csv(ib_dir / symbol / "bars.csv", sessions[symbol])
    csv_65 = tmp_path / "flow65.csv"
    _write_flow_csv(csv_65, flow)

    # Missing ex-dividend CSVs -> exit 2
    assert runner.main([
        "--flow-minutes", str(csv_65), "--ib", str(ib_dir), "--yahoo", str(tmp_path / "no-yahoo"),
        "--dividends", str(div_dir), "--out", str(tmp_path / "no-div"), "--allow-dirty",
    ]) == 2

    for symbol in ("SPY", "QQQ"):
        (div_dir / f"{symbol}.csv").write_text("ex_date,amount\n2025-01-02,1.0\n")

    # Dirty git tree without --allow-dirty -> exit 2
    monkeypatch.setattr(runner, "git_state", lambda: ("a" * 40, [" M docs/specs/strategies/order-flow-amt-delta-filter.md"]))
    assert runner.main([
        "--flow-minutes", str(csv_65), "--ib", str(ib_dir), "--yahoo", str(tmp_path / "no-yahoo"),
        "--dividends", str(div_dir), "--out", str(tmp_path / "dirty"),
    ]) == 2

    # Parent rules.SPEC_SHA256 mismatch -> exit 2
    monkeypatch.setattr(runner.rules, "SPEC_SHA256", "0" * 64)
    assert runner.main([
        "--flow-minutes", str(csv_65), "--ib", str(ib_dir), "--yahoo", str(tmp_path / "no-yahoo"),
        "--dividends", str(div_dir), "--out", str(tmp_path / "bad-parent"), "--allow-dirty",
    ]) == 2
