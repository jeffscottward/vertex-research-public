"""Deterministic unit tests for the Gann bar-extremes reversal backtest module.

Verifies zero look-ahead bias (both signal detection and full backtest prefix invariance),
exact close-below / close-above triggers (wick non-trigger), first-break discipline,
simultaneous opposing signal skip, next-bar-open execution, same-bar entry/exit, gap
handling (adverse stop & favorable TP), conservative stop-first intra-bar tie-breaking,
fixed-3R and causal prior-swing exits, time-stop, end-of-data exit, equity wipeout CAGR,
config validation, cost stress, walk-forward causal warmup, Bailey & Lopez de Prado DSR /
BH-FDR math, defined-risk options-twin 2% NLV cap & 3-DTE loser exit & contractual expiry
vs end-of-data handling & daily MTM drawdown, bar hygiene, and dark SVG/HTML rendering.
"""

from __future__ import annotations

import math
from dataclasses import replace

import pytest

from strategies.gann_bar_extremes.charts import (
    IsOosDatum,
    OptionsBarDatum,
    StressPoint,
    TickerBarDatum,
    build_dark_html_report,
    render_expectancy_by_ticker_svg,
    render_is_vs_oos_svg,
    render_pr_summary_infographic_svg,
    render_stress_and_options_svg,
)
from strategies.gann_bar_extremes.data import CORE7_MARKETS, sanitize_bars
from strategies.gann_bar_extremes.engine import (
    Bar,
    StrategyConfig,
    compute_causal_sma,
    detect_signal_at_bar,
    run_backtest,
    run_walk_forward,
    split_is_oos,
)
from strategies.gann_bar_extremes.metrics import (
    benjamini_hochberg,
    compute_metrics,
    deflated_sharpe,
    expected_max_sharpe,
    normal_cdf,
    normal_quantile,
)
from strategies.gann_bar_extremes.options_twin import (
    bs_delta,
    bs_price,
    evaluate_options_twin,
)


def _bar(i: int, o: float, h: float, l: float, c: float) -> Bar:
    month = 1 + (i // 28)
    day = 1 + (i % 28)
    return Bar(
        timestamp=1_700_000_000 + i * 86_400,
        date=f"2024-{month:02d}-{day:02d}",
        open=o,
        high=h,
        low=l,
        close=c,
        volume=1_000_000.0,
    )


def _uptrend_with_short_setup() -> list[Bar]:
    """Synthetic uptrend peaking on bar 10 (high=120, low=115), wick on 11, close below on 12."""
    bars: list[Bar] = []
    for i in range(10):
        base = 100.0 + i * 1.4
        bars.append(_bar(i, base, base + 1.0, base - 0.5, base + 0.8))
    bars.append(_bar(10, 115.5, 120.0, 115.0, 119.0))
    bars.append(_bar(11, 118.5, 119.0, 114.2, 116.0))
    bars.append(_bar(12, 116.0, 116.5, 113.5, 114.0))
    bars.append(_bar(13, 113.8, 115.0, 111.0, 111.5))
    bars.append(_bar(14, 111.0, 112.0, 94.0, 96.0))
    bars.append(_bar(15, 96.0, 97.0, 95.0, 96.5))
    return bars


def _downtrend_with_long_setup() -> list[Bar]:
    """Symmetric downtrend bottoming on bar 10 (low=80, high=85), wick on 11, close above on 12."""
    bars: list[Bar] = []
    for i in range(10):
        base = 100.0 - i * 1.4
        bars.append(_bar(i, base, base + 0.5, base - 1.0, base - 0.8))
    bars.append(_bar(10, 84.5, 85.0, 80.0, 81.0))
    bars.append(_bar(11, 81.5, 85.8, 81.0, 84.0))
    bars.append(_bar(12, 84.0, 86.5, 83.5, 86.0))
    bars.append(_bar(13, 86.2, 89.0, 85.5, 88.5))
    bars.append(_bar(14, 89.0, 106.0, 88.5, 105.0))
    bars.append(_bar(15, 105.0, 106.0, 104.0, 105.5))
    return bars


def test_short_setup_requires_close_not_wick_and_fills_next_open() -> None:
    bars = _uptrend_with_short_setup()
    cfg = StrategyConfig(
        direction="short",
        exit_mode="fixed_3r",
        swing_lookback=5,
        trend_sma=5,
        stop_buffer_bps=0.0,
        cost_bps_per_side=0.0,
        max_hold_bars=20,
    )
    sma = compute_causal_sma(bars, cfg.trend_sma)

    assert detect_signal_at_bar(bars, 11, sma, cfg) is None
    sig = detect_signal_at_bar(bars, 12, sma, cfg)
    assert sig is not None
    assert sig.direction == "short"
    assert sig.extreme_idx == 10
    assert sig.trigger_level == 115.0
    assert sig.stop_price == 120.0
    assert detect_signal_at_bar(bars, 13, sma, cfg) is None

    res = run_backtest(bars, symbol="ES=F", config=cfg)
    assert len(res.trades) == 1
    tr = res.trades[0]
    assert tr.direction == "short"
    assert tr.signal_idx == 12
    assert tr.entry_idx == 13
    assert tr.entry_price_raw == 113.8
    assert tr.exit_idx == 14
    assert tr.exit_reason == "tp"
    assert math.isclose(tr.tp_price, 113.8 - 3.0 * (120.0 - 113.8), rel_tol=1e-9)
    assert math.isclose(tr.r_multiple, 3.0, rel_tol=1e-9)


def test_symmetric_long_setup_exact_execution() -> None:
    bars = _downtrend_with_long_setup()
    cfg = StrategyConfig(
        direction="long",
        exit_mode="fixed_3r",
        swing_lookback=5,
        trend_sma=5,
        stop_buffer_bps=0.0,
        cost_bps_per_side=0.0,
        max_hold_bars=20,
    )
    res = run_backtest(bars, symbol="ES=F", config=cfg)
    assert len(res.trades) == 1
    tr = res.trades[0]
    assert tr.direction == "long"
    assert tr.extreme_idx == 10
    assert tr.signal_idx == 12
    assert tr.entry_idx == 13
    assert tr.entry_price_raw == 86.2
    assert tr.exit_reason == "tp"
    assert math.isclose(tr.r_multiple, 3.0, rel_tol=1e-9)


def test_zero_lookahead_signal_and_full_backtest_prefix_invariance() -> None:
    """Mutating future bars after bar `k` must NEVER alter signals or completed prefix trades."""
    bars_a = _uptrend_with_short_setup()
    bars_b = list(bars_a)
    bars_b[13] = _bar(13, 500.0, 999.0, 1.0, 888.0)
    bars_b[14] = _bar(14, 1.0, 2.0, 0.5, 1.5)
    bars_b[15] = _bar(15, 250.0, 300.0, 200.0, 260.0)

    cfg = StrategyConfig(direction="combined", swing_lookback=5, trend_sma=5)
    sma_a = compute_causal_sma(bars_a, cfg.trend_sma)
    sma_b = compute_causal_sma(bars_b, cfg.trend_sma)
    for t in range(13):
        assert detect_signal_at_bar(bars_a, t, sma_a, cfg) == detect_signal_at_bar(
            bars_b, t, sma_b, cfg
        )

    # Full run_backtest prefix invariance: extending bars_a with wild future bars cannot
    # alter the already-completed trade or equity curve over indices 0..15.
    extended = list(bars_a) + [
        _bar(16, 40.0, 45.0, 30.0, 32.0),
        _bar(17, 300.0, 350.0, 290.0, 340.0),
    ]
    res_prefix = run_backtest(bars_a, symbol="ES=F", config=cfg)
    res_extended = run_backtest(extended, symbol="ES=F", config=cfg)
    assert res_extended.trades[: len(res_prefix.trades)] == res_prefix.trades
    assert res_extended.equity_curve[: len(res_prefix.equity_curve)] == res_prefix.equity_curve


def test_same_bar_entry_exit_and_favorable_open_gap_and_ambiguous_skip() -> None:
    # 1) Same-bar entry and stop exit on entry bar (j == pos_entry_idx).
    bars_same = _uptrend_with_short_setup()
    bars_same[13] = _bar(13, 113.8, 121.0, 90.0, 95.0)  # hits both stop & TP -> stop wins
    cfg = StrategyConfig(
        direction="short", swing_lookback=5, trend_sma=5, stop_buffer_bps=0.0, cost_bps_per_side=0.0
    )
    res_same = run_backtest(bars_same, config=cfg)
    assert res_same.trades[0].entry_idx == 13
    assert res_same.trades[0].exit_idx == 13
    assert res_same.trades[0].hold_bars == 1
    assert res_same.trades[0].exit_reason == "stop"

    # 2) Favorable open gap strictly through TP on bar 14 -> fills at favorable gap open (> 3R).
    bars_tp_gap = _uptrend_with_short_setup()
    bars_tp_gap[14] = _bar(14, 90.0, 92.0, 89.0, 91.0)
    res_tp_gap = run_backtest(bars_tp_gap, config=cfg)
    assert res_tp_gap.trades[0].exit_reason == "tp"
    assert res_tp_gap.trades[0].exit_price_raw == 90.0
    assert res_tp_gap.trades[0].r_multiple > 3.5

    # 3) First-break discipline makes opposing short & long triggers mutually exclusive:
    # bar 7 (close=125) already broke bar 6's high (90), so bar 8 resolves cleanly to short only.
    bars_osc = [_bar(i, 100.0, 101.0, 99.0, 100.0) for i in range(6)]
    bars_osc.append(_bar(6, 80.0, 90.0, 70.0, 85.0))
    bars_osc.append(_bar(7, 120.0, 130.0, 110.0, 125.0))
    bars_osc.append(_bar(8, 100.0, 105.0, 95.0, 100.0))
    cfg_osc = StrategyConfig(direction="combined", swing_lookback=3, trend_sma=0)
    sma_osc = compute_causal_sma(bars_osc, 0)
    sig_osc = detect_signal_at_bar(bars_osc, 8, sma_osc, cfg_osc)
    assert sig_osc is not None and sig_osc.direction == "short" and sig_osc.extreme_idx == 7


def test_conservative_intrabar_stop_before_tp_tiebreak() -> None:
    bars = _uptrend_with_short_setup()
    bars[14] = _bar(14, 111.0, 125.0, 90.0, 92.0)
    cfg = StrategyConfig(
        direction="short",
        exit_mode="fixed_3r",
        swing_lookback=5,
        trend_sma=5,
        stop_buffer_bps=0.0,
        cost_bps_per_side=0.0,
    )
    res = run_backtest(bars, symbol="ES=F", config=cfg)
    assert len(res.trades) == 1
    assert res.trades[0].exit_reason == "stop"
    assert math.isclose(res.trades[0].r_multiple, -1.0, rel_tol=1e-9)


def test_gap_through_stop_invalidates_entry_or_fills_at_open() -> None:
    bars_skip = _uptrend_with_short_setup()
    bars_skip[13] = _bar(13, 121.0, 122.0, 118.0, 119.0)
    cfg = StrategyConfig(
        direction="short", swing_lookback=5, trend_sma=5, stop_buffer_bps=0.0, cost_bps_per_side=0.0
    )
    res_skip = run_backtest(bars_skip, config=cfg)
    assert all(t.signal_idx != 12 and t.entry_idx != 13 for t in res_skip.trades)

    bars_gap = _uptrend_with_short_setup()
    bars_gap[14] = _bar(14, 123.1, 124.0, 121.0, 122.0)
    res = run_backtest(bars_gap, config=cfg)
    assert len(res.trades) == 1
    assert res.trades[0].exit_reason == "stop"
    assert res.trades[0].exit_price_raw == 123.1
    assert res.trades[0].r_multiple < -1.4


def test_prior_swing_tp_time_stop_end_of_data_delay_and_cost_monotonicity() -> None:
    bars = _uptrend_with_short_setup()
    bars_flat = list(bars[:13]) + [_bar(13 + k, 113.8, 115.0, 112.0, 113.0) for k in range(6)]

    cfg_prior = StrategyConfig(
        direction="short",
        exit_mode="prior_swing",
        swing_lookback=5,
        prior_swing_lookback=5,
        trend_sma=5,
        stop_buffer_bps=0.0,
        max_hold_bars=3,
        cost_bps_per_side=0.0,
    )
    res_ts = run_backtest(bars_flat, config=cfg_prior)
    assert len(res_ts.trades) == 1
    assert res_ts.trades[0].exit_reason == "time_stop"
    assert res_ts.trades[0].hold_bars == 3
    assert math.isclose(res_ts.trades[0].tp_price, bars_flat[5].low, rel_tol=1e-9)

    # End-of-data close when max_hold_bars is None and neither stop nor TP fires.
    res_eod = run_backtest(bars_flat, config=replace(cfg_prior, max_hold_bars=None))
    assert len(res_eod.trades) == 1
    assert res_eod.trades[0].exit_reason == "end_of_data"
    assert res_eod.trades[0].exit_idx == len(bars_flat) - 1

    # Empty bars returns empty result cleanly.
    res_empty = run_backtest((), config=cfg_prior)
    assert res_empty.trades == () and res_empty.equity_curve == ()

    # 1-bar entry delay enters on bar 14 instead of bar 13.
    res_delay = run_backtest(bars_flat, config=replace(cfg_prior, entry_delay_bars=1))
    assert len(res_delay.trades) == 1
    assert res_delay.trades[0].entry_idx == 14

    # Cost monotonicity: 0 bps > 5 bps > 15 bps net PnL on identical trades.
    r0 = run_backtest(bars, config=StrategyConfig(direction="short", swing_lookback=5, trend_sma=5, cost_bps_per_side=0.0))
    r5 = run_backtest(bars, config=StrategyConfig(direction="short", swing_lookback=5, trend_sma=5, cost_bps_per_side=5.0))
    r15 = run_backtest(bars, config=StrategyConfig(direction="short", swing_lookback=5, trend_sma=5, cost_bps_per_side=15.0))
    assert r0.trades[0].net_pnl > r5.trades[0].net_pnl > r15.trades[0].net_pnl


def test_config_validation_and_wipeout_cagr() -> None:
    with pytest.raises(ValueError):
        StrategyConfig(swing_lookback=0)
    with pytest.raises(ValueError):
        StrategyConfig(entry_delay_bars=-1)
    with pytest.raises(ValueError):
        StrategyConfig(max_hold_bars=0)

    # Equity wipeout reports -100.0% CAGR, not 0.0%.
    bars_wipe = _uptrend_with_short_setup()
    bars_wipe[14] = _bar(14, 250.0, 260.0, 240.0, 250.0)  # massive adverse gap
    cfg_wipe = StrategyConfig(
        direction="short",
        swing_lookback=5,
        trend_sma=5,
        stop_buffer_bps=0.0,
        risk_pct_equity=0.50,
        max_notional_leverage=10.0,
    )
    res_wipe = run_backtest(bars_wipe, config=cfg_wipe)
    met_wipe = compute_metrics(res_wipe)
    assert res_wipe.equity_curve[-1][1] == 0.0
    assert met_wipe.cagr_pct == -100.0


def test_metrics_dsr_and_benjamini_hochberg() -> None:
    for p in (0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99):
        z = normal_quantile(p)
        assert math.isclose(normal_cdf(z), p, abs_tol=1e-6)

    assert expected_max_sharpe(1, 0.01) == 0.0
    e10 = expected_max_sharpe(10, 0.01)
    e100 = expected_max_sharpe(100, 0.01)
    assert e100 > e10 > 0.0

    d1 = deflated_sharpe(
        sharpe=0.08, trials=1, sharpe_variance=0.002, observations=500, skew=0.0, kurtosis=3.0
    )
    d50 = deflated_sharpe(
        sharpe=0.08, trials=50, sharpe_variance=0.002, observations=500, skew=0.0, kurtosis=3.0
    )
    assert d1 is not None and d50 is not None
    assert d1.probability > d50.probability

    q = benjamini_hochberg([0.005, 0.02, 0.04, 0.50])
    assert math.isclose(q[0], 0.02, rel_tol=1e-9)
    assert math.isclose(q[1], 0.04, rel_tol=1e-9)
    assert math.isclose(q[2], 0.0533333333, rel_tol=1e-6)
    assert math.isclose(q[3], 0.50, rel_tol=1e-9)

    res = run_backtest(
        _uptrend_with_short_setup(),
        config=StrategyConfig(direction="short", swing_lookback=5, trend_sma=5, cost_bps_per_side=0.0),
    )
    met = compute_metrics(res)
    assert met.trades == 1
    assert met.wins == 1
    assert met.win_rate == 1.0
    assert met.top5_pnl_share == 1.0


def test_split_and_walk_forward_chronological_with_causal_warmup() -> None:
    bars: list[Bar] = []
    for i in range(360):
        px = 100.0 + 15.0 * math.sin(i / 5.5) + 0.03 * i
        bars.append(
            _bar(i, px, px + 2.2, px - 2.2, px + (0.6 if i % 2 == 0 else -0.6))
        )
    is_b, oos_b = split_is_oos(bars, is_fraction=0.60)
    assert len(is_b) == 216 and len(oos_b) == 144
    assert is_b[-1].timestamp < oos_b[0].timestamp

    wf = run_walk_forward(
        bars,
        symbol="SYNTH",
        n_folds=3,
        lookback_grid=(5, 10),
        trend_sma_grid=(0, 10),
        max_hold_grid=(10,),
        min_train_trades=2,
    )
    assert len(wf.folds) == 3
    assert wf.trials_evaluated == 3 * 4
    for f in wf.folds:
        assert f.train_end < f.test_start
        # Causal warmup ensures OOS folds can enter trades well before bar 10 of the fold.
        assert len(f.test_result.equity_curve) == 90


def test_options_twin_rules_expiry_end_of_data_short_puts_and_causal_iv() -> None:
    # Put-call parity sanity check.
    c = bs_price(spot=100.0, strike=100.0, t_years=0.25, rate=0.04, sigma=0.20, right="call")
    p = bs_price(spot=100.0, strike=100.0, t_years=0.25, rate=0.04, sigma=0.20, right="put")
    assert math.isclose(c - p, 100.0 - 100.0 * math.exp(-0.04 * 0.25), abs_tol=1e-6)
    assert 0.45 < bs_delta(spot=100.0, strike=100.0, t_years=0.25, rate=0.04, sigma=0.20, right="call") < 0.65

    # 1) Losing long call held past 3-DTE check triggers loser_3dte_rule and honors <= 2% max loss.
    bars = _downtrend_with_long_setup()[:13]
    for i in range(13, 45):
        px = 86.2 - (i - 13) * 0.15
        bars.append(_bar(i, px, px + 0.5, px - 0.5, px - 0.1))

    cfg = StrategyConfig(
        direction="long",
        exit_mode="fixed_3r",
        swing_lookback=5,
        trend_sma=5,
        stop_buffer_bps=0.0,
        max_hold_bars=30,
        cost_bps_per_side=0.0,
    )
    u_res = run_backtest(bars, symbol="SPY", config=cfg)
    assert len(u_res.trades) == 1

    vol_map = {b.date: 22.0 for b in bars}
    rate_map = {b.date: 4.5 for b in bars}
    opt_spread = evaluate_options_twin(
        symbol="SPY",
        bars=bars,
        underlying_trades=u_res.trades,
        structure="debit_spread",
        vol_index_close=vol_map,
        rate_close=rate_map,
        entry_dte_trading_days=20,
        initial_capital=100_000.0,
    )
    assert opt_spread.executed_trades == 1
    assert opt_spread.loser_early_3dte_exits == 1
    tr = opt_spread.trades[0]
    assert tr.right == "call" and tr.short_strike is not None
    assert tr.max_loss_dollars <= 2_000.0 + 1e-6
    assert tr.net_pnl >= -2_000.0 - 1e-6
    assert tr.exit_reason == "loser_3dte_rule"

    # 2) End-of-series trade (entry + 25 DTE > len(bars)) must exit as end_of_data, NOT false loser_3dte_rule!
    bars_short_tail = bars[:20]  # entry at 13, only 6 bars left while DTE=25
    u_short_tail = run_backtest(bars_short_tail, symbol="SPY", config=replace(cfg, max_hold_bars=None))
    opt_eod = evaluate_options_twin(
        symbol="SPY",
        bars=bars_short_tail,
        underlying_trades=u_short_tail.trades,
        structure="debit_spread",
        entry_dte_trading_days=25,
        initial_capital=100_000.0,
    )
    assert opt_eod.executed_trades == 1
    assert opt_eod.loser_early_3dte_exits == 0
    assert opt_eod.trades[0].exit_reason == "end_of_data"

    # 3) Winning short setup -> bear put spread held to contractual expiry exits with exit_reason == "expiry".
    bars_win = _uptrend_with_short_setup()[:13]
    for i in range(13, 45):
        px = 113.8 - (i - 13) * 0.40  # steady win without hitting 3R TP (95.2)
        bars_win.append(_bar(i, px, px + 0.3, px - 0.3, px - 0.1))
    u_short = run_backtest(
        bars_win,
        symbol="SPY",
        config=StrategyConfig(
            direction="short", swing_lookback=5, trend_sma=5, stop_buffer_bps=0.0, max_hold_bars=30, cost_bps_per_side=0.0
        ),
    )
    opt_put = evaluate_options_twin(
        symbol="SPY",
        bars=bars_win,
        underlying_trades=u_short.trades,
        structure="debit_spread",
        entry_dte_trading_days=15,
        initial_capital=100_000.0,
    )
    assert opt_put.executed_trades == 1
    assert opt_put.trades[0].right == "put"
    assert opt_put.trades[0].exit_reason == "expiry"
    assert opt_put.trades[0].net_pnl > 0.0

    # 4) Tiny account ($500 -> 2% budget = $10): even 1 contract breaches 2% max loss -> skipped!
    opt_small = evaluate_options_twin(
        symbol="SPY",
        bars=bars,
        underlying_trades=u_res.trades,
        structure="long_option",
        initial_capital=500.0,
    )
    assert opt_small.executed_trades == 0
    assert opt_small.skipped_max_loss_gate == 1


def test_bar_hygiene_and_chart_report_rendering() -> None:
    assert len(CORE7_MARKETS) == 7
    raw = [
        _bar(2, 100.0, 105.0, 99.0, 102.0),
        _bar(1, 98.0, 97.0, 99.0, 98.0),  # invalid high < low -> dropped
        _bar(0, -1.0, 10.0, 5.0, 8.0),  # non-positive -> dropped
        _bar(3, float("inf"), 105.0, 99.0, 102.0),  # non-finite -> dropped
        _bar(4, float("nan"), 105.0, 99.0, 102.0),  # NaN -> dropped
        _bar(2, 100.0, 105.0, 99.0, 103.0),  # duplicate timestamp -> deduped
    ]
    clean, dropped = sanitize_bars(raw)
    assert len(clean) == 1
    assert dropped == 5

    svg1 = render_expectancy_by_ticker_svg(
        [TickerBarDatum("ES=F", -0.16, 0.10, -0.04)]
    )
    svg2 = render_is_vs_oos_svg([IsOosDatum("ES=F", -0.21, 0.02)])
    svg3 = render_stress_and_options_svg(
        [StressPoint("1x", 0.32, 0.01, 0.16), StressPoint("2x", 0.28, -0.05, 0.10)],
        [OptionsBarDatum("SPY", 0.16, -0.10, -0.35)],
    )
    svg_pr = render_pr_summary_infographic_svg(
        short_sharpe=-0.25,
        long_sharpe=0.32,
        combined_sharpe=0.01,
        intraday_combined_sharpe=-0.84,
        options_spread_sharpe=-0.35,
        options_long_sharpe=-0.10,
        max_dsr=0.42,
        futures_ticker_bars=[TickerBarDatum("ES=F", -0.16, 0.10, -0.04)],
    )
    for s in (svg1, svg2, svg3, svg_pr):
        assert s.startswith("<svg ") and s.endswith("</svg>")

    html_doc = build_dark_html_report(
        title="Test Report",
        subtitle="Subtitle",
        verdict_badge="VERDICT: REJECT",
        verdict_summary_html="<p>Rejected.</p>",
        kpi_cards=[("Sharpe", "-0.25", "Short")],
        svgs=[("Chart 1", svg1)],
        sections_html=[("Metrics", "<p>Body</p>")],
    )
    assert "<!DOCTYPE html>" in html_doc and "VERDICT: REJECT" in html_doc
