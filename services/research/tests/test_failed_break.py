"""Tests of the frozen NQ failed-break rules (docs/specs/strategies/failed-break-reversion-nq.md)."""
from __future__ import annotations

import csv
import gzip
import json
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from strategies import failed_break_run as run
from strategies.failed_break import (
    Bar,
    Levels,
    Signal,
    SignalRules,
    Snapshot,
    Summary,
    Trade,
    TradeRules,
    bootstrap_difference,
    bootstrap_mean,
    find_signals,
    grade,
    run_session,
    summarize,
    wall_state,
)

DAY = date(2026, 3, 3)
FIXTURE = Path(__file__).resolve().parents[3] / "packages/api/src/fixtures/flow-failed-break/session.json"


def flat(minutes, price=100.0, spread=1.0):
    return {m: Bar(m, price, price + spread, price - spread, price, 1.0) for m in minutes}


def bars_with(changes, minutes=range(0, 445), price=100.0):
    bars = flat(minutes, price)
    for m, values in changes.items():
        bars[m] = Bar(m, *values, 1.0)
    return [bars[m] for m in sorted(bars)]


# --- signals -------------------------------------------------------------------------------------------


def test_sweep_that_closes_back_inside_is_a_short_at_the_candle_close():
    bars = bars_with({32: (100, 112, 99, 100)})
    [signal] = find_signals(bars, Levels(pdh=110.0), SignalRules(levels=("PDH",)))
    assert signal == Signal(35, "short", ("PDH",), 110.0, 112, 32, 100)


def test_a_touch_or_less_than_one_tick_is_no_sweep():
    bars = bars_with({32: (100, 110.0, 99, 100)})
    assert find_signals(bars, Levels(pdh=110.0), SignalRules(levels=("PDH",))) == []


def test_break_may_fail_on_the_third_candle_but_not_later():
    outside = {m: (112, 113, 111, 112) for m in range(30, 40)}
    third = find_signals(bars_with(outside), Levels(pdh=110.0), SignalRules(levels=("PDH",)))
    assert [(s.minute, s.extreme) for s in third] == [(45, 113)]
    late = find_signals(bars_with({m: (112, 113, 111, 112) for m in range(30, 45)}), Levels(pdh=110.0),
                        SignalRules(levels=("PDH",)))
    assert late == []


def test_one_level_gives_one_trade():
    bars = bars_with({32: (100, 112, 99, 100), 92: (100, 112, 99, 100)})
    assert len(find_signals(bars, Levels(pdh=110.0), SignalRules(levels=("PDH",)))) == 1


def test_session_extreme_needs_fifteen_minutes_of_age_and_can_form_again():
    rules = SignalRules(levels=("SL",))
    # Minute 20 sweeps the old low 99. Its own low 90 is only 10 minutes old for the candle that starts at 30.
    young = bars_with({20: (100, 101, 90, 100), 32: (100, 101, 88, 100)})
    assert [s.minute for s in find_signals(young, Levels(), rules)] == [25]
    old = bars_with({20: (100, 101, 90, 100), 37: (100, 101, 88, 100), 60: (100, 101, 86, 100)})
    assert [(s.minute, s.side, s.level, s.extreme) for s in find_signals(old, Levels(), rules)] == [
        (25, "long", 99, 90), (40, "long", 90, 88), (65, "long", 88, 86)]


def test_session_extreme_stops_moving_at_the_cash_close():
    rules = SignalRules(levels=("SH",))
    bars = bars_with({100: (100, 105, 99, 100), 391: (100, 104, 99, 100), 411: (100, 106, 99, 100)})
    signals = find_signals(bars, Levels(), rules)
    assert [(s.minute, s.level) for s in signals if s.minute > 390] == [(415, 105)]


def test_a_session_level_after_the_cash_close_trades_once():
    bars = bars_with({100: (100, 105, 99, 100), 392: (100, 106, 99, 100), 397: (100, 106, 99, 100), 402: (100, 107, 99, 100)})
    late = [s.minute for s in find_signals(bars, Levels(), SignalRules(levels=("SH",))) if s.minute > 390]
    assert late == [395]


def test_levels_on_one_side_merge_and_both_sides_cancel():
    rules = SignalRules(levels=("PDH", "ONH", "PDL"))
    merged = find_signals(bars_with({32: (100, 112, 99, 100)}), Levels(pdh=110.0, onh=108.0), rules)
    assert [(s.levels, s.level) for s in merged] == [(("PDH", "ONH"), 110.0)]
    both = bars_with({32: (100, 112, 88, 100)})
    assert find_signals(both, Levels(pdh=110.0, pdl=90.0), rules) == []


def test_signals_only_from_0935_to_1625():
    rules = SignalRules(levels=("PDH",), candle_minutes=1)
    assert find_signals(bars_with({2: (100, 112, 99, 100)}), Levels(pdh=110.0), rules) == []
    assert find_signals(bars_with({420: (100, 112, 99, 100)}), Levels(pdh=110.0), rules) == []
    assert len(find_signals(bars_with({414: (100, 112, 99, 100)}), Levels(pdh=110.0), rules)) == 1


def test_signals_never_use_a_later_bar():
    bars = bars_with({20: (100, 104, 90, 100), 37: (100, 101, 88, 100), 90: (100, 112, 99, 100), 200: (100, 120, 80, 100)})
    levels = Levels(pdh=110.0, pdl=85.0, onh=111.0, onl=84.0)
    whole = find_signals(bars, levels)
    for signal in whole:
        cut = [b for b in bars if b.minute < signal.minute]
        assert find_signals(cut, levels)[-1] == signal


# --- trades --------------------------------------------------------------------------------------------

FREE = TradeRules(commission=0, entry_slip=0, exit_slip=0)
LONG = Signal(40, "long", ("PDL",), 95.0, 94.0, 37, 100.0)


def one(bars, rules=FREE, signal=LONG, day_range=20.0):
    [trade] = run_session(DAY, bars, [signal], day_range, rules)
    return trade


def test_stop_is_checked_before_the_target():
    trade = one(bars_with({50: (100, 111, 94, 100)}))
    assert (trade.reason, trade.exit, trade.net) == ("stop", 95.0, -5.0)


def test_gap_through_the_stop_fills_at_the_open():
    assert one(bars_with({50: (92, 93, 91, 92)})).exit == 92


def test_target_needs_one_tick_beyond():
    assert one(bars_with({50: (100, 110.0, 99, 100)})).reason == "time"
    hit = one(bars_with({50: (100, 110.25, 99, 100)}))
    assert (hit.reason, hit.exit, hit.exit_minute) == ("target", 110.0, 50)


def test_hold_limit_and_session_end():
    assert one(bars_with({})).exit_minute == 160
    assert one(bars_with({}, range(0, 460)), replace(FREE, hold_minutes=None)).exit_minute == 445
    short_file = one(bars_with({}, range(0, 100)))
    assert (short_file.exit_minute, short_file.reason) == (99, "flat")


def test_costs_are_charged_on_both_sides():
    trade = one(bars_with({}), TradeRules())
    assert (trade.entry, trade.net) == (100.5, pytest.approx(-1.225))
    short = one(bars_with({}), TradeRules(), replace(LONG, side="short"))
    assert (short.entry, short.net) == (99.5, pytest.approx(-1.225))


def test_short_mirrors_long():
    short = replace(LONG, side="short", extreme=106.0)
    assert one(bars_with({50: (100, 106, 99, 100)}), signal=short).exit == 105.0
    assert one(bars_with({50: (100, 101, 89.75, 100)}), signal=short).exit == 90.0


def test_extreme_stop_uses_two_r_and_needs_positive_risk():
    rules = replace(FREE, extreme_buffer_d=0.05)
    trade = one(bars_with({}), rules)
    assert (trade.stop, trade.target, trade.risk) == (93.0, 114.0, 7.0)
    assert run_session(DAY, bars_with({}), [replace(LONG, extreme=105.0)], 20.0, rules) == []


def test_one_position_at_a_time_gate_and_reverse():
    bars = bars_with({})
    later = replace(LONG, minute=60)
    after = replace(LONG, minute=165)
    assert [t.signal_minute for t in run_session(DAY, bars, [LONG, later, after], 20.0, FREE)] == [40, 165]
    assert run_session(DAY, bars, [LONG], 20.0, FREE, lambda s: s.side == "short") == []
    assert one(bars, replace(FREE, reverse=True)).side == "short"
    assert one(bars, replace(FREE, reverse=True), replace(LONG, side="short")).side == "long"
    assert run_session(DAY, bars[:30], [LONG], 20.0, FREE) == []


# --- book ----------------------------------------------------------------------------------------------


def snap(minute, bid=3.0, ask=3.0):
    return Snapshot(minute, (3.0, bid), (3.0, ask))


def test_wall_needs_two_snapshots_on_the_swept_side():
    quiet = [snap(m / 10) for m in range(370)]
    assert wall_state([*quiet, snap(37.1, bid=9), snap(37.2, bid=9)], LONG) is True
    assert wall_state([*quiet, snap(37.1, bid=9), snap(37.2)], LONG) is False
    assert wall_state([*quiet, snap(37.1, bid=9), snap(37.2, bid=9)], replace(LONG, side="short")) is False
    assert wall_state([*quiet, snap(37.1, bid=9)], LONG) is None


# --- statistics ----------------------------------------------------------------------------------------


def trade(day, net, side="long"):
    return Trade(day, side, ("PDL",), 40, 40, 100, 95, 110, 50, 100 + net, "stop" if net < 0 else "target", net, 5.0)


def test_summary_bootstrap_and_grade():
    days = [DAY + timedelta(days=i) for i in range(20)]
    trades = [trade(d, 4.0 if i % 2 else -2.0) for i, d in enumerate(days)]
    s = summarize(trades, days, 500)
    assert (s.trades, s.mean, s.win_rate, s.profit_factor, s.total, s.max_drawdown) == (20, 1.0, 0.5, 2.0, 20.0, 2.0)
    assert s.low < 1.0 < s.high
    assert s.reasons == {"stop": 10, "target": 10}
    assert summarize([], days).trades == 0
    assert summarize([trade(DAY, 1.0)], days, 50).profit_factor is None
    assert bootstrap_mean([], days) is None
    assert bootstrap_difference([], trades, days) is None
    low, high = bootstrap_difference(trades[1::2], trades[::2], days, 200)
    assert low == high == 6.0


def test_grade_rule():
    def s(mean, low, count=100):
        return Summary(count, 100, mean, low, 9.0, 0.5, 1.0, 0.1, 0.0, 0.0)
    assert grade(s(1, 0.1), s(1, 0.1)) == "EDGE"
    assert grade(s(1, -0.1), s(1, 0.1)) == "WEAK"
    assert grade(s(1, 0.1), s(-1, -2)) == "NO EDGE"
    assert grade(s(1, 0.1), s(1, 0.1, 99)) == "NOT PROVEN"
    assert grade(s(-1, -2), s(-1, -2, 99)) == "NO EDGE"  # a loss needs no minimum count
    assert grade(s(1, 0.1), Summary(0, 9, None, None, None, None, None, None, 0.0, 0.0)) == "NOT PROVEN"


# --- loading and the study -------------------------------------------------------------------------------


def epoch(day, minute):
    local = datetime(day.year, day.month, day.day, 9, 30, tzinfo=run.ET) + timedelta(minutes=minute)
    return int(local.timestamp())


def test_session_of_moves_the_evening_to_the_next_trading_day():
    friday = datetime(2026, 3, 6, 9, 30, tzinfo=run.ET)
    assert run.session_of(friday) == (date(2026, 3, 6), 0)
    assert run.session_of(friday + timedelta(days=2, hours=8, minutes=30)) == (date(2026, 3, 9), -930)
    assert run.session_of(friday + timedelta(hours=9)) == (date(2026, 3, 9), -900)


def weekdays(first, count):
    out = []
    day = first
    while len(out) < count:
        if day.weekday() < 5:
            out.append(day)
        day += timedelta(days=1)
    return out


def write_contract(folder, name, days, base, volume, minutes=range(-30, 445)):
    with open(folder / f"{name}_1.csv", "w", newline="") as f:
        w = csv.writer(f)
        for i, day in enumerate(days):
            level = base + i
            for m in minutes:
                up, down = 10 if m == 60 else 1, 10 if m == 200 else 1
                w.writerow([epoch(day, m), level, level + up, level - down, level + 0.5, volume(day)])


def test_front_contract_levels_and_study(tmp_path):
    days = weekdays(date(2025, 12, 1), 40)
    roll = days[25]
    write_contract(tmp_path, "202512", days, 1000, lambda d: 5 if d < roll else 1)
    write_contract(tmp_path, "202603", days, 1100, lambda d: 1 if d < roll else 5)
    built, info = run.build_nq_days(run.load_contracts(str(tmp_path)))
    assert info["rolls"] == [days[26].isoformat()]
    assert info["sessions"] == 40 - 3 - run.RANGE_SESSIONS  # 3 NYSE holidays
    first_new = next(d for d in built if d.day == days[26])
    assert first_new.levels == Levels(1135, 1115, 1127, 1125)  # all from the new contract
    assert first_new.day_range == 20
    assert first_new.bias == {"sma20": 1, "prevday": 1, "mom5": 1}
    book = {built[-1].day: ("NQH6", [snap(m / 6) for m in range(6 * 400)])}
    out = run.study(built, 50, book)
    assert set(out["table"]) == {"primary", "bias_sma20", "bias_prevday", "bias_mom5", *run.VARIANTS, *run.DIAGNOSTICS}
    assert out["table"]["primary"]["grade"] == "NO EDGE"
    assert out["book"]["enough_trades"] is False
    assert out["book"]["no_wall"]["trades"] == out["book"]["trades"] == len(out["book"]["rows"]) > 0
    assert out["book"]["wall"] == {"trades": 0, "mean": None}
    assert out["signals"] >= out["table"]["primary"]["in_sample"]["trades"]
    assert out["table"]["primary"]["in_sample"]["trades"] > 0
    kept = out["gate_effect"]["sma20"]["in_sample"]
    assert 0 < kept["kept"] + kept["removed"] < out["table"]["primary"]["in_sample"]["trades"]  # early days have no SMA


def test_holidays_give_no_levels_and_the_study_ends_on_its_last_day(tmp_path):
    days = [d for d in weekdays(date(2026, 1, 12), 30)]
    write_contract(tmp_path, "202603", days, 1000, lambda _d: 5)
    built, _ = run.build_nq_days(run.load_contracts(str(tmp_path)))
    after = next(d for d in built if d.day == date(2026, 2, 17))  # Presidents' Day is 2026-02-16
    friday = 1000 + days.index(date(2026, 2, 13))
    assert after.levels.pdh == friday + 10
    assert date(2026, 2, 16) not in {d.day for d in built}
    late = tmp_path / "late"
    late.mkdir()
    write_contract(late, "202703", weekdays(date(2026, 11, 27), 25), 1000, lambda _d: 5)
    assert run.build_nq_days(run.load_contracts(str(late)))[1]["last"] == "2026-12-22"


def test_short_sessions_are_skipped_but_keep_levels(tmp_path):
    days = weekdays(date(2025, 12, 1), 18)
    write_contract(tmp_path, "202512", days[:16], 1000, lambda _d: 5)
    write_contract(tmp_path, "202512x", [], 0, lambda _d: 5)
    with open(tmp_path / "202512_2.csv", "w", newline="") as f:
        w = csv.writer(f)
        for m in range(0, 210):
            w.writerow([epoch(days[16], m), 2000, 2002, 1990, 2001, 5])
        for m in range(0, 445):
            w.writerow([epoch(days[17], m), 2000, 2001, 1999, 2000, 5])
    built, info = run.build_nq_days(run.load_contracts(str(tmp_path)))
    assert info["skipped"] == [days[16].isoformat()]
    assert built[-1].levels == Levels(2002, 1990, None, None)


def test_a_hole_in_the_bars_stops_the_run(tmp_path, capsys):
    days = weekdays(date(2026, 2, 17), 20)
    write_contract(tmp_path, "202603", [d for d in days if d != days[17]], 1000, lambda _d: 5)
    assert run.build_nq_days(run.load_contracts(str(tmp_path)))[1]["missing"] == [days[17].isoformat()]
    with pytest.raises(SystemExit):
        run.main(["--nq", str(tmp_path), "--out", str(tmp_path / "out.json")])
    assert days[17].isoformat() in capsys.readouterr().err
    assert run.build_nq_days({}) == ([], {"sessions": 0, "missing": [], "first": None, "last": None, "skipped": [], "rolls": []})


@pytest.mark.parametrize("minutes", [None, range(-30, 0)])
def test_a_roll_without_bars_of_the_old_contract_names_the_contract_and_the_day(tmp_path, capsys, minutes):
    days = weekdays(date(2026, 2, 17), 20)
    hole = days[17]  # the new contract has bars, so the day is not missing for every contract
    write_contract(tmp_path, "202603", [d for d in days if d < hole], 1000, lambda _d: 5)
    if minutes is not None:  # only the night of the old contract is stored
        with open(tmp_path / "202603_2.csv", "w", newline="") as f:
            csv.writer(f).writerows([epoch(hole, m), 1000, 1001, 999, 1000, 5] for m in minutes)
    write_contract(tmp_path, "202606", days, 1100, lambda _d: 1)
    with pytest.raises(run.MissingBarsError, match=f"202603.*{hole.isoformat()}"):
        run.build_nq_days(run.load_contracts(str(tmp_path)))
    with pytest.raises(SystemExit):
        run.main(["--nq", str(tmp_path), "--out", str(tmp_path / "out.json")])
    message = capsys.readouterr().err
    assert "202603" in message and hole.isoformat() in message
    assert not (tmp_path / "out.json").exists()


def yahoo(path, days, value):
    stamps = [epoch(d, 0) for d in days]
    path.write_text(json.dumps({"chart": {"result": [{"timestamp": stamps, "indicators": {
        "quote": [{"close": [value] * len(days)}]}}]}}))


def test_command_line_with_book_and_proxy(tmp_path, capsys):
    days = weekdays(date(2025, 12, 1), 40)
    bars = tmp_path / "nq"
    bars.mkdir()
    write_contract(bars, "202603", days, 20000, lambda _d: 5)
    book = tmp_path / "book.csv.gz"
    with gzip.open(book, "wt", newline="") as f:
        f.write("t,contract,best_bid,best_ask,bp,bs,ap,a_s\n")
        f.write(f"{epoch(days[-1], 60)},NQH6,1,2,1 0.75,3 9,2 2.25,3 3\n")
    qqq = tmp_path / "qqq.csv.gz"
    with gzip.open(qqq, "wt", newline="") as f:
        f.write("timestamp,open,high,low,close,volume\n")
        for i, d in enumerate(days):
            for m in range(0, 390, 5):
                up, down = 5 if m == 60 else 1, 5 if m == 200 else 1
                f.write(f"{epoch(d, m) * 1000},{500 + i},{500 + i + up},{500 + i - down},{500 + i},\n")
    for name, value in (("ndx.json", 20000.0), ("qqq.json", 500.0)):
        yahoo(tmp_path / name, days, value)
    live = tmp_path / "live.csv.gz"
    with gzip.open(live, "wt", newline="") as f:
        f.write("t,open,high,low,close,volume,contract\n")
        for m in range(-30, 445):
            level = 20000 + len(days) - 1
            up, down = 10 if m == 60 else 1, 10 if m == 200 else 1
            high = level + (30 if m == 300 else up)  # one print that IBKR does not have
            f.write(f"{epoch(days[-1], m)},{level},{high},{level - down},{level + 0.5},5,NQH6\n")
        f.write(f"{epoch(days[-2], 5)},1,1,1,1,1,NQH6\n")  # a session without a full tape is left out
    out = tmp_path / "out.json"
    args = ["--nq", str(bars), "--resamples", "20", "--out", str(out), "--live", str(live)]
    with pytest.raises(SystemExit):
        run.main([*args, "--qqq", str(qqq)])
    assert run.main([*args, "--book", str(book), "--qqq", str(qqq), "--ndx", str(tmp_path / "ndx.json"),
                     "--qqq-daily", str(tmp_path / "qqq.json")]) == 0
    result = json.loads(out.read_text())
    assert result["qqq_proxy"]["primary"]["trades"] > 0
    compared = result["live"]
    assert (compared["sessions"], compared["minutes"], compared["different_minutes"]) == (1, 390, 1)
    assert (compared["only_live"], compared["only_ibkr"]) == (1, 0) and compared["same"] > 0
    assert list(result["nq"]["book"]["sessions"]) == [days[-1].isoformat()]
    assert '"primary"' in capsys.readouterr().out


# --- parity with the TypeScript rules ----------------------------------------------------------------------


def test_shared_fixture_matches_the_typescript_rules():
    data = json.loads(FIXTURE.read_text())
    bars = [Bar(*row) for row in data["bars"]]
    found = find_signals(bars, Levels(**data["levels"]))
    assert [[s.minute, s.side, list(s.levels), s.level, s.extreme, s.extreme_minute, s.close] for s in found] == data["signals"]
    assert {s.side for s in found} == {"long", "short"}
    assert any(len(s.levels) > 1 for s in found)
