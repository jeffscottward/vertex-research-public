from __future__ import annotations

import math
from datetime import UTC, datetime

import pytest

from strategies.residual_reversion import study
from strategies.residual_reversion.study import Bar, Costs, Params

# 2026-12-07 (Monday) 09:30 New York = 14:30 UTC.
OPEN_T = int(datetime(2026, 12, 7, 14, 30, tzinfo=UTC).timestamp())


def _series(returns_bp: list[float], start: float, contract: str, t0: int = OPEN_T - 300) -> list[Bar]:
    """Bars from t0 every 5 minutes; bar k closes at start * prod(1 + r/1e4); open = previous close."""
    bars, price = [Bar(t0, contract, start, start)], start
    for k, r in enumerate(returns_bp, start=1):
        new = price * (1 + r / 1e4)
        bars.append(Bar(t0 + 300 * k, contract, price, new))
        price = new
    return bars


def _pattern(n: int) -> tuple[list[float], list[float]]:
    es = [((k * 7) % 11 - 5) * 0.8 for k in range(n)]
    zn = [((k * 5) % 7 - 3) * 0.6 for k in range(n)]
    return es, zn


def _market(n: int = 60, shock_at: int | None = None, shock: float = -25.0):
    es, zn = _pattern(n)
    nq = [1.3 * a - 0.1 * b + (0.3 if k % 2 else -0.3) for k, (a, b) in enumerate(zip(es, zn))]
    if shock_at is not None:
        nq[shock_at] += shock
        nq[shock_at + 1] -= shock  # NQ catches up in the next bar
    return (_series(nq, 25000.0, "NQZ6"), _series(es, 6900.0, "ESZ6"), _series(zn, 112.0, "ZNH7"))


def test_rank_quantile_follows_the_reel_rule():
    assert study.rank_quantile([float(v) for v in range(1, 12)], 0.9) == 10.0
    assert study.rank_quantile([0.0, 10.0], 0.25) == 2.5
    assert study.rank_quantile([3.0], 0.9) == 3.0
    # 663 values: rank 596.8 -> between the 596th and 597th smallest
    values = [float(v) for v in range(663)]
    assert study.rank_quantile(values, 0.9) == pytest.approx(595.8)
    with pytest.raises(ValueError):
        study.rank_quantile([], 0.9)


def test_observations_need_all_three_markets_the_same_contract_and_the_session():
    nq, es, zn = _market(10)
    obs = study.observations(nq, es, zn)
    assert [o.t for o in obs] == [OPEN_T + 300 * k for k in range(10)]
    assert obs[0].minute == 9 * 60 + 30 and obs[0].day == "2026-12-07"
    assert obs[0].r_es == pytest.approx(_pattern(10)[0][0])
    # A contract change between two bars drops the observation of the later bar.
    zn_rolled = zn[:5] + [Bar(b.t, "ZNM7", b.open, b.close) for b in zn[5:]]
    assert len(study.observations(nq, es, zn_rolled)) == 9
    # A missing bar drops that bar and the next one (no previous bar).
    assert len(study.observations(nq[:4] + nq[5:], es, zn)) == 8
    # Bars before 09:30 or on a weekend are not observations.
    early = [Bar(OPEN_T - 600, "NQZ6", 1.0, 1.0)]
    assert study.in_session(early[0].t) is False
    saturday = int(datetime(2026, 12, 12, 15, 0, tzinfo=UTC).timestamp())
    assert study.in_session(saturday) is False


def test_gap_series_recovers_the_betas_and_scores_out_of_window():
    nq, es, zn = _market(60, shock_at=45)
    obs = study.observations(nq, es, zn)
    rows = study.gap_series(obs, 20, (0.9,))
    assert len(rows) == len(obs) - 20
    first = rows[0][0.9]
    assert first.index == 20
    assert first.beta_es == pytest.approx(1.3, abs=0.05)
    assert first.beta_zn == pytest.approx(-0.1, abs=0.1)
    shocked = rows[45 - 20][0.9]  # return k of the series is observation k
    assert shocked.index == 45
    assert shocked.gap < -20 and abs(shocked.gap) > shocked.threshold


def test_hedge_and_fees_match_the_reel_and_the_cost_model():
    assert study.hedge_contracts(1.306, 25050.0, 6900.0) == 2
    assert study.hedge_contracts(0.1, 25050.0, 6900.0) == 1
    assert study.trade_fees(2, Costs()) == pytest.approx(43.5)
    assert study.trade_fees(2, Costs(slippage_ticks=1.5)) == pytest.approx(2 * (2.25 + 7.5) + 4 * (2.25 + 18.75))


def test_backtest_buys_nq_after_a_negative_gap_and_exits_one_bar_later():
    nq, es, zn = _market(60, shock_at=45)
    obs = study.observations(nq, es, zn)
    rows = study.gap_series(obs, 20, (0.9,))
    trades = study.backtest(obs, rows, Params(window=20, quantile=0.9, hold=1), Costs())
    shock_trades = [t for t in trades if t.gap < -20]
    assert len(shock_trades) == 1
    trade = shock_trades[0]
    assert trade.side == 1 and trade.es_contracts == 2
    entry, exit_ = obs[46], obs[46]
    assert trade.entry_t == entry.t and trade.exit_t == exit_.t + 300
    assert trade.nq_pnl == pytest.approx((exit_.nq.close - entry.nq.open) * 20)
    assert trade.es_pnl == pytest.approx(-2 * (exit_.es.close - entry.es.open) * 50)
    assert trade.nq_pnl > 0 and trade.net == pytest.approx(trade.gross - 43.5)
    # No two positions overlap.
    for a, b in zip(trades, trades[1:]):
        assert b.entry_t >= a.exit_t


def test_backtest_filters_dates_skip_minutes_and_broken_paths():
    nq, es, zn = _market(60, shock_at=45)
    obs = study.observations(nq, es, zn)
    rows = study.gap_series(obs, 20, (0.9,))
    params = Params(window=20, quantile=0.9, hold=1)
    assert study.backtest(obs, rows, params, Costs(), start="2026-12-08") == []
    assert study.backtest(obs, rows, params, Costs(), end="2026-12-06") == []
    # Skip the first 300 minutes: the shock (bar at 13:15) is gone.
    late_open = Params(window=20, quantile=0.9, hold=1, skip_open_minutes=300)
    assert all(t.gap > -20 for t in study.backtest(obs, rows, late_open, Costs()))
    # A hold that runs past the last observation is skipped.
    long_hold = Params(window=20, quantile=0.9, hold=100)
    assert study.backtest(obs, rows, long_hold, Costs()) == []
    # A missing bar inside the holding path skips the signal.
    gap_obs = [o for o in obs if o.index != 46]
    gap_obs = [study.Observation(k, o.t, o.day, o.minute, o.r_nq, o.r_es, o.r_zn, o.nq, o.es)
               for k, o in enumerate(gap_obs)]
    gap_rows = study.gap_series(gap_obs, 20, (0.9,))
    assert all(t.gap > -20 for t in study.backtest(gap_obs, gap_rows, params, Costs()))


def test_backtest_skips_a_non_positive_beta():
    nq, es, zn = _market(40, shock_at=30)
    obs = study.observations(nq, es, zn)
    rows = [{0.9: study.Signal(i, -50.0, 1.0, -0.5, 0.0)} for i in range(20, len(obs))]
    assert study.backtest(obs, rows, Params(window=20), Costs()) == []
    zero = [{0.9: study.Signal(i, 0.0, -1.0, 1.0, 0.0)} for i in range(20, len(obs))]
    assert study.backtest(obs, zero, Params(window=20), Costs()) == []


def _trade(day: str, net: float, t: int) -> study.Trade:
    return study.Trade(t, t + 600, day, 1, 2, -5.0, 4.0, net, 0.0, net, 0.0)


def test_summarize_reports_drawdown_t_and_daily_sharpe():
    trades = [_trade("2026-12-07", 100.0, 1), _trade("2026-12-07", -300.0, 2), _trade("2026-12-08", 50.0, 3)]
    s = study.summarize(trades, ["2026-12-07", "2026-12-08", "2026-12-09"])
    assert (s.trades, s.wins, s.days) == (3, 2, 3)
    assert s.net == pytest.approx(-150.0) and s.mean_net == pytest.approx(-50.0)
    assert s.max_drawdown == pytest.approx(-300.0)
    sd = math.sqrt(((150) ** 2 + (-250) ** 2 + (100) ** 2) / 2)
    assert s.t_stat == pytest.approx(-50.0 / (sd / math.sqrt(3)))
    assert s.daily_sharpe is not None and s.daily_sharpe < 0
    assert s.equity[-1] == (603, -150.0)
    empty = study.summarize([])
    assert (empty.trades, empty.net, empty.t_stat, empty.daily_sharpe) == (0, 0.0, None, None)
    flat = study.summarize([_trade("2026-12-07", 10.0, 1), _trade("2026-12-07", 10.0, 2)], ["2026-12-07"])
    assert flat.t_stat is None and flat.daily_sharpe is None


def test_session_days_and_max_drawdown():
    nq, es, zn = _market(10)
    obs = study.observations(nq, es, zn)
    assert study.session_days(obs, "2026-12-01", "2026-12-31") == ["2026-12-07"]
    assert study.max_drawdown([10.0, -5.0, -10.0, 20.0]) == -15.0


def test_hedge_rounds_half_up():
    # ratio = beta * 25000 * 20 / (5000 * 50) = 2 * beta
    assert study.hedge_contracts(1.25, 25000.0, 5000.0) == 3  # 2.5 -> 3 (half up)
    assert study.hedge_contracts(1.2, 25000.0, 5000.0) == 2


def test_v7_skip_bounds_use_signal_bar_start_and_close():
    o = study.Observation(0, OPEN_T, "2026-12-07", 9 * 60 + 55, 0.0, 0.0, 0.0, Bar(0, "", 1, 1), Bar(0, "", 1, 1))
    p = Params(skip_open_minutes=30, skip_close_minutes=15)
    assert study._allowed(o, p) is False
    assert study._allowed(study.Observation(0, 0, "", 10 * 60, 0, 0, 0, o.nq, o.es), p) is True
    assert study._allowed(study.Observation(0, 0, "", 15 * 60 + 40, 0, 0, 0, o.nq, o.es), p) is True
    assert study._allowed(study.Observation(0, 0, "", 15 * 60 + 45, 0, 0, 0, o.nq, o.es), p) is False


def test_first_full_day_and_totals():
    nq, es, zn = _market(10)
    obs = study.observations(nq, es, zn)
    assert study.first_full_day(obs, 0) == "2026-12-07"
    assert study.first_full_day(obs, 5) is None
    trades = [_trade("2026-12-07", 100.0, 1)]
    assert study.total(trades) == 100.0
    assert study.stress_net(trades, Costs()) == pytest.approx(100.0 - 43.5)


def test_choose_needs_30_trades_and_breaks_ties_by_order():
    many = [_trade("2026-12-07", 1.0, k) for k in range(30)]
    richer = [_trade("2026-12-07", 2.0, k) for k in range(30)]
    few = [_trade("2026-12-07", 99.0, k) for k in range(29)]
    assert study.choose({"V0": many, "V1": richer, "V2": few}, ["V0", "V1", "V2"]) == "V1"
    assert study.choose({"V0": many, "V1": list(many)}, ["V0", "V1"]) == "V0"
    assert study.choose({"V0": few}, ["V0"]) is None


def _gross_trade(gross: float, k: int, fees: float = 0.0) -> study.Trade:
    return study.Trade(k, k + 600, "2026-12-07", 1, 2, -5.0, 4.0, gross, 0.0, gross, fees)


def test_random_control_flips_direction_and_keeps_fees():
    assert study.random_control([]) is None
    winners = [_gross_trade(100.0, k) for k in range(20)]
    assert study.random_control(winners) == 0.0  # no flip pattern beats all-positive
    losers = [_gross_trade(-100.0, k) for k in range(20)]
    assert study.random_control(losers) > 0.99
    same = study.random_control(winners[:5], runs=200, seed=7)
    assert same == study.random_control(winners[:5], runs=200, seed=7)


def test_verdict_rules():
    stress = Costs(slippage_ticks=1.5)
    strong = [_gross_trade(500.0 + (k % 3), k, 43.5) for k in range(210)]
    v = study.verdict(strong[:150], strong[150:], stress)
    assert v.label == "Edge shown" and all(c[1] for c in v.checks)
    assert study.verdict(strong[:150], strong[150:], stress, round_no=2).label == "Weak edge (exploratory)"
    small = strong[:20]
    assert study.verdict(small[:15], small[15:], stress).label == "Weak edge"
    lose = [_gross_trade(-10.0, k, 43.5) for k in range(5)]
    assert study.verdict(strong[:10], lose, stress).label == "No edge"
    assert study.verdict([], [], stress).label == "No edge"


def test_design_hash_reads_text_above_the_results_heading(tmp_path):
    doc = tmp_path / "design.md"
    doc.write_text(f"rules\n{study.RESULTS_HEADING}\nnumbers 1\n")
    first = study.design_sha256(doc)
    doc.write_text(f"rules\n{study.RESULTS_HEADING}\nnumbers 2\n")
    assert study.design_sha256(doc) == first
    doc.write_text(f"rules changed\n{study.RESULTS_HEADING}\n")
    assert study.design_sha256(doc) != first


def test_contract_specs_match_the_backtesting_presets():
    pytest.importorskip("pydantic")
    from backtesting.l2_feed import CME_FUTURES_SPECS

    for symbol in ("NQ", "ES"):
        assert study.MULTIPLIER[symbol] == CME_FUTURES_SPECS[symbol].contract_multiplier
        assert study.TICK[symbol] == CME_FUTURES_SPECS[symbol].tick_size


def test_the_committed_design_matches_the_frozen_hash():
    assert study.design_sha256() == study.DESIGN_SHA256


def test_direction_minus_one_trades_with_the_gap():
    nq, es, zn = _market(60, shock_at=45)
    obs = study.observations(nq, es, zn)
    rows = study.gap_series(obs, 20, (0.9,))
    base = [t for t in study.backtest(obs, rows, Params(window=20), Costs()) if t.gap < -20][0]
    flipped = [t for t in study.backtest(obs, rows, Params(window=20, direction=-1), Costs()) if t.gap < -20][0]
    assert flipped.side == -base.side and flipped.gross == pytest.approx(-base.gross)
    assert flipped.fees == base.fees
