"""Market Net Flow dip-buy veto study (@figuringoutmoney #4). Synthetic sessions only."""
from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import pytest

from strategies.flow_control.control import DriftMinute
from strategies.fom_netflow_veto import study
from strategies.fom_netflow_veto.study import BARS, CLOSE_MINUTE, Event, Session

FLAT = tuple([100.0] * BARS)


def _price(dip_minute: int | None = None, depth: float = 0.01, close: float | None = None,
           after: float | None = None) -> tuple[float, ...]:
    """Flat at 100 until the dip minute, then 100 * (1 - depth); `after` sets the minute after the dip."""
    out = [100.0] * BARS
    if dip_minute is not None:
        for m in range(dip_minute, BARS):
            out[m] = 100.0 * (1 - depth)
        if after is not None:
            out[dip_minute + 1] = after
    if close is not None:
        out[CLOSE_MINUTE] = close
    return tuple(out)


def _bearish(rise: float = 10.0) -> tuple[DriftMinute, ...]:
    """Calls sold every minute; puts bought every minute (cumulative calls < 0, puts rising)."""
    return tuple(DriftMinute(m, -5.0, rise) for m in range(390))


def _bullish() -> tuple[DriftMinute, ...]:
    return tuple(DriftMinute(m, 5.0, -5.0) for m in range(390))


def _session(day: str, price: tuple[float, ...] = FLAT, spy: Sequence[DriftMinute] = (),
             spx: Sequence[DriftMinute] = ()) -> Session:
    return Session(day, price, tuple(spy), tuple(spx))


def _days(n: int) -> list[str]:
    return [f"2025-{1 + i // 28:02d}-{1 + i % 28:02d}" for i in range(n)]


def test_design_hash_reads_text_above_results(tmp_path: Path):
    doc = tmp_path / "design.md"
    doc.write_text("# Title\nrules\n## 8. Results\nanything\n")
    frozen = study.design_sha256(doc)
    doc.write_text("# Title\nrules\n## 8. Results\nother numbers\n")
    assert study.design_sha256(doc) == frozen
    doc.write_text("# Title\nchanged rules\n## 8. Results\nanything\n")
    assert study.design_sha256(doc) != frozen


def test_design_hash_matches_frozen_design():
    assert study.design_sha256() == study.DESIGN_SHA256


def test_cumulative_sums_and_ignores_outside_minutes():
    calls, puts = study.cumulative([DriftMinute(0, 1, 2), DriftMinute(2, 3, -1), DriftMinute(400, 9, 9),
                                    DriftMinute(-1, 9, 9)], bars=4)
    assert calls == [1, 1, 4, 4]
    assert puts == [2, 2, 1, 1]


def test_find_dip_window_edges():
    assert study.find_dip(FLAT, 0.005) is None
    assert study.find_dip(_price(10), 0.005) == 30  # already down before 10:00: first minute of the window
    assert study.find_dip(_price(30), 0.005) == 30
    assert study.find_dip(_price(330), 0.005) == 330
    assert study.find_dip(_price(331), 0.005) is None
    assert study.find_dip(_price(100, depth=0.004), 0.005) is None
    assert study.find_dip(_price(100, depth=0.005), 0.005) == 100  # at the level counts
    assert study.find_dip((100.0,) * 40, 0.005) is None  # short series stays in range
    assert study.find_dip((100.0,) * 31 + (90.0,), 0.005) is None  # no minute after the dip: no entry price


def test_rises_and_q80():
    puts = [float(m) for m in range(40)]
    assert study.rises(puts) == [30.0] * 10
    assert study.q80([5.0, 1.0, 4.0, 2.0, 3.0]) == 4.0
    assert study.q80([1.0, 2.0, 3.0, 4.0, 5.0, 6.0]) == 5.0  # ceil(4.8) = 5th value
    assert study.q80([7.0]) == 7.0
    with pytest.raises(ValueError):
        study.q80([])


def test_veto_rules():
    calls = [-1.0] * 60
    puts = [float(m) for m in range(60)]
    assert study.veto(calls, puts, 40)
    assert study.veto(calls, puts, 40, threshold=30.0)
    assert not study.veto(calls, puts, 40, threshold=31.0)
    assert not study.veto([1.0] * 60, puts, 40)  # calls not below zero
    assert not study.veto(calls, [float(-m) for m in range(60)], 40)  # puts not above zero, falling
    assert not study.veto(calls, [5.0] * 60, 40)  # no rise
    assert not study.veto(calls, [5.0] * 60, 40, threshold=-1.0)  # strict still needs a rise above 0
    assert study.calls_only(calls, 40) and not study.calls_only([0.0] * 60, 40)


def test_gaps_counts_missing_minutes_up_to_m():
    rows = [DriftMinute(0, 1, 1), DriftMinute(2, 1, 1), DriftMinute(2, 1, 1), DriftMinute(9, 1, 1)]
    assert study.gaps(rows, 3) == 2  # minutes 1 and 3
    assert study.gaps((), 30) == 31


def test_session_flow_lookup():
    s = _session("2025-01-02", spy=_bearish(), spx=_bullish())
    assert s.flow("SPY") == s.spy
    assert s.flow("SPX") == s.spx
    with pytest.raises(ValueError):
        s.flow("QQQ")


def test_event_outcome_lookup():
    e = Event("d", 1, 0.005, "simple", "SPY", True, 40, 0, 0.01, None)
    assert e.outcome("to_close") == 0.01
    assert e.outcome("next_close") is None
    assert e.outcome("to_close_scaled") == pytest.approx(0.01 / (385 - 41) ** 0.5)
    with pytest.raises(ValueError):
        e.outcome("week")


def test_events_halves_entry_next_close_and_rules():
    days = _days(21)  # odd count: half 1 has the first 10 sessions
    sessions = [_session(d, _price(60, depth=0.006, close=99.0, after=99.3), spy=_bearish(), spx=_bullish())
                for d in days]
    next_day = {d: n for d, n in zip(days, days[1:])}
    next_day[days[-1]] = "2099-01-01"  # next session did not load
    found = study.events(sessions, next_day)
    # 0.006 dip triggers sizes 0.003 and 0.005; 2 flows; simple and calls-only on 21 days, strict on day 20 only.
    assert len(found) == 2 * 2 * (21 * 2 + 1)
    first = [e for e in found if e.day == days[0] and e.flow == "SPY" and e.size == 0.005]
    assert [e.rule for e in first] == ["simple", "calls_only"]
    assert first[0].vetoed and first[0].half == 1 and first[0].minute == 60 and first[0].gaps == 0
    assert first[0].to_close == pytest.approx(99.0 / 99.3 - 1)  # entry at the minute after the dip
    assert first[0].next_close == pytest.approx(0.0)
    assert {e.half for e in found if e.day == days[9]} == {1}
    assert {e.half for e in found if e.day == days[10]} == {2}
    assert all(e.next_close is None for e in found if e.day == days[-1])
    assert not any(e.vetoed for e in found if e.flow == "SPX")  # SPX veto read at the SPY dip minute
    strict = [e for e in found if e.rule == "strict" and e.flow == "SPY"]
    assert {e.day for e in strict} == {days[20]}
    assert all(e.vetoed for e in strict)  # constant rises equal their own Q80


def test_strict_threshold_uses_earlier_sessions_only():
    days = _days(21)
    calm = [_session(d, _price(60, depth=0.006), spy=_bearish(rise=1.0), spx=_bullish()) for d in days[:20]]
    # Today's rise (2.0 per minute) is above every earlier rise: strict veto; busier earlier sessions block it.
    hot = _session(days[20], _price(60, depth=0.006), spy=_bearish(rise=2.0), spx=_bullish())
    found = study.events([*calm, hot], {})
    assert [e.vetoed for e in found if e.rule == "strict" and e.flow == "SPY" and e.size == 0.005] == [True]
    busy = [_session(d, _price(60, depth=0.006), spy=_bearish(rise=3.0), spx=_bullish()) for d in days[:20]]
    found = study.events([*busy, hot], {})
    assert [e.vetoed for e in found if e.rule == "strict" and e.flow == "SPY" and e.size == 0.005] == [False]
    assert [e.vetoed for e in found if e.rule == "simple" and e.flow == "SPY" and e.size == 0.005][-1] is True


def test_strict_threshold_ignores_today_and_later_sessions():
    days = _days(22)
    calm = [_session(d, _price(60, depth=0.006), spy=_bearish(rise=1.0), spx=_bullish()) for d in days[:16]]
    busy = [_session(d, _price(60, depth=0.006), spy=_bearish(rise=3.0), spx=_bullish()) for d in days[16:20]]
    today = tuple(DriftMinute(m, -5.0, 2.0 if m <= 100 else 100.0) for m in range(390))
    hot = _session(days[20], _price(60, depth=0.006), spy=today, spx=_bullish())
    later = _session(days[21], _price(60, depth=0.006), spy=_bearish(rise=100.0), spx=_bullish())
    found = study.events([*calm, *busy, hot, later], {})
    assert [e.vetoed for e in found if e.rule == "strict" and e.flow == "SPY" and e.size == 0.005
            and e.day == days[20]] == [True]


def test_events_skip_days_without_dip():
    sessions = [_session("2025-01-02", FLAT, spy=_bearish(), spx=_bearish())]
    assert study.events(sessions, {}) == []


def test_permutation():
    assert study.permutation([], [1.0]) is None
    assert study.permutation([1.0], []) is None
    with pytest.raises(ValueError):
        study.permutation([1.0], [0.0], n=0)
    strong = study.permutation([1.0, 1.1, 0.9, 1.2, 1.0, 1.05], [-1.0, -1.1, -0.9, -1.2], n=2000, seed=1)
    assert strong < 0.05
    weak = study.permutation([-1.0, -1.1, -0.9], [1.0, 1.1, 0.9], n=2000, seed=1)
    assert weak > 0.9
    assert study.permutation([0.5, 0.2], [0.1], n=500) == study.permutation([0.5, 0.2], [0.1], n=500)
    # Two groups of one: half of the draws give the observed split, so p is near 1/2.
    assert 0.4 < study.permutation([1.0], [0.0], n=2000, seed=3) < 0.6


def test_holm():
    adjusted = study.holm([0.01, None, 0.04, 0.03])
    assert adjusted[1] is None
    assert adjusted[0] == pytest.approx(0.03)
    assert adjusted[3] == pytest.approx(0.06)
    assert adjusted[2] == pytest.approx(0.06)  # monotone: max(0.04 * 1, 0.06)
    assert study.holm([0.6, 0.7]) == [1.0, 1.0]
    assert study.holm([]) == []


def _ev(vetoed: bool, half: int, to_close: float, next_close: float | None = 0.0, flow: str = "SPY",
        size: float = 0.005, rule: str = "simple", minute: int = 60, gaps: int = 0) -> Event:
    return Event("d", half, size, rule, flow, vetoed, minute, gaps, to_close, next_close)


def test_summary_and_cell():
    group = [_ev(False, 1, 0.02, minute=40), _ev(False, 2, -0.01, None, minute=80), _ev(True, 1, -0.03, minute=100),
             _ev(True, 2, 0.01, minute=200), _ev(True, 2, 0.0, minute=300)]
    s = study.summary(group, "to_close")
    assert (s["other"], s["vetoed"]) == (2, 3)
    assert s["otherMean"] == pytest.approx(0.005)
    assert s["vetoedMean"] == pytest.approx(-0.02 / 3)
    assert s["lift"] == pytest.approx(0.005 + 0.02 / 3)
    assert s["otherMedian"] == pytest.approx(0.005) and s["vetoedMedian"] == pytest.approx(0.0)
    assert s["liftLow"] < s["lift"] < s["liftHigh"]
    assert s["otherShareUp"] == 0.5 and s["vetoedShareUp"] == pytest.approx(1 / 3)
    assert s["otherMeanMinute"] == 60 and s["vetoedMeanMinute"] == 200
    assert s["otherMeanGaps"] == 0 and s["vetoedMeanGaps"] == 0
    nxt = study.summary(group, "next_close")
    assert nxt["other"] == 1 and nxt["otherMeanMinute"] == 40
    assert nxt["liftLow"] is None  # one other value: no variance
    empty = study.summary([], "to_close")
    assert empty["lift"] is None and empty["otherShareUp"] is None and empty["otherMedian"] is None
    assert empty["otherMeanMinute"] is None and empty["vetoedMeanGaps"] is None
    c = study.cell(group + [_ev(True, 1, 0.5, flow="SPX")], "SPY", 0.005, "simple", "to_close", permutations=100)
    assert c["full"]["vetoed"] == 3 and c["half1"]["other"] == 1 and c["half2"]["vetoed"] == 2
    assert c["p"] is not None and c["holm"] is None


def _primary(lift: float | None = 0.01, half1: float | None = 0.01, half2: float | None = 0.01, n: int = 40,
             p: float | None = 0.01) -> dict:
    return {"full": {"lift": lift}, "half1": {"other": n, "vetoed": n, "lift": half1},
            "half2": {"other": n, "vetoed": n, "lift": half2}, "p": p}


SPX_UP = {"full": {"lift": 0.01}}
UP = {"full": {"lift": 0.01}}
DOWN = {"full": {"lift": -0.01}}


def test_verdict_words():
    assert study.verdict(_primary(), SPX_UP, UP, UP) == {"G1": True, "G2": True, "G3": True, "G4": True,
                                                        "G5": True, "verdict": "supported"}
    assert study.verdict(_primary(n=29), SPX_UP, UP, UP)["verdict"] == "inconclusive"
    assert study.verdict(_primary(n=29, lift=-0.01), SPX_UP, UP, UP)["verdict"] == "inconclusive"
    assert study.verdict(_primary(lift=-0.01, half1=-0.01, p=0.9), SPX_UP, UP, UP)["verdict"] == "not supported"
    assert study.verdict(_primary(lift=0.0, p=0.5), SPX_UP, UP, UP)["verdict"] == "not supported"
    assert study.verdict(_primary(half2=-0.01), SPX_UP, UP, UP)["verdict"] == "inconclusive"
    assert study.verdict(_primary(half2=None), SPX_UP, UP, UP)["G2"] is False
    assert study.verdict(_primary(p=0.05), SPX_UP, UP, UP)["verdict"] == "inconclusive"
    assert study.verdict(_primary(p=None), SPX_UP, UP, UP)["G3"] is False
    assert study.verdict(_primary(), {"full": {"lift": None}}, UP, UP)["G4"] is False
    assert study.verdict(_primary(lift=None), {"full": {"lift": -0.01}}, UP, UP)["verdict"] == "inconclusive"
    assert study.verdict(_primary(), SPX_UP, DOWN, UP)["verdict"] == "inconclusive"  # G5: sensitivity row
    assert study.verdict(_primary(), SPX_UP, UP, DOWN)["G5"] is False  # G5: time-scaled returns


def test_study_end_to_end_and_empty():
    days = _days(24)
    sessions = []
    for i, d in enumerate(days):
        bearish = i % 2 == 0
        close = 98.0 if bearish else 100.5
        spy = _bearish() if bearish else _bullish()
        sessions.append(_session(d, _price(45, depth=0.011, close=close), spy=spy[:30] + spy[45:],
                                 spx=_bearish() if bearish else _bullish()))
    next_day = {d: n for d, n in zip(days, days[1:])}
    result = study.study(sessions, next_day, permutations=200)
    assert result["sessions"] == 24 and result["firstDay"] == days[0] and result["lastDay"] == days[-1]
    assert result["halfSplitDay"] == days[12]
    assert len(result["grid"]) == 16
    primary = result["primary"]
    assert (primary["size"], primary["rule"], primary["horizon"], primary["holm"]) == (0.005, "simple", "to_close", None)
    secondary = [row for row in result["grid"] if row is not primary]
    assert len(secondary) == 15
    assert all((row["holm"] is None) == (row["p"] is None) for row in secondary)
    assert all(row["holm"] is None or row["holm"] >= row["p"] for row in result["grid"])
    assert primary["full"]["lift"] > 0
    assert result["spx"]["to_close"]["full"]["lift"] > 0
    assert result["ablation"]["rule"] == "calls_only" and result["ablation"]["full"]["vetoed"] == 12
    assert result["sensitivity"]["full"]["vetoed"] == 0  # 15 missing SPY flow minutes before the dip: dropped
    assert result["scaled"]["horizon"] == "to_close_scaled" and result["scaled"]["full"]["lift"] > 0
    assert result["dipsAtTen"] == {"0.003": 0, "0.005": 0, "0.0075": 0, "0.01": 0}
    assert result["verdict"]["verdict"] == "inconclusive"  # 6 vetoed dips per half
    empty = study.study([], {}, permutations=10)
    assert empty["firstDay"] is None and empty["events"] == 0
    assert empty["verdict"]["verdict"] == "inconclusive"
