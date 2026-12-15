"""Unit tests for the bearish/downtrend defined-risk options sleeve (pure stdlib, synthetic data)."""
from __future__ import annotations

import math
from datetime import date, timedelta

import pytest

from strategies.bearish_options_sleeve import pricing as pr
from strategies.bearish_options_sleeve import signals as sig
from strategies.bearish_options_sleeve import validation as val
from strategies.qc_ports import ledger as lg
from strategies.qc_ports import options as om
from strategies.qc_ports.calendar import TradingCalendar, is_nyse_holiday
from strategies.qc_ports.data import Bars, Market


def _synthetic_dates(n: int, start: date = date(2016, 1, 4)) -> tuple[str, ...]:
    out: list[str] = []
    cur = start
    while len(out) < n:
        if cur.weekday() < 5 and not is_nyse_holiday(cur):
            out.append(cur.isoformat())
        cur += timedelta(days=1)
    return tuple(out)


def _make_bars(
    closes: list[float],
    *,
    symbol: str = "SPY",
    highs: list[float] | None = None,
    adj_scale: list[float] | None = None,
    start: date = date(2016, 1, 4),
) -> Bars:
    n = len(closes)
    dates = _synthetic_dates(n, start=start)
    hs = highs if highs is not None else [c * 1.005 for c in closes]
    ls = [c * 0.995 for c in closes]
    adj = [c * (adj_scale[i] if adj_scale is not None else 1.0) for i, c in enumerate(closes)]
    return Bars(
        symbol=symbol,
        dates=dates,
        open=tuple(closes),
        high=tuple(hs),
        low=tuple(ls),
        close=tuple(closes),
        adj_close=tuple(adj),
    )


def _make_market(
    symbol: str,
    closes: list[float],
    *,
    iv: float | list[float | None] = 22.0,
    rate: float = 0.04,
    start: date = date(2020, 1, 2),
) -> Market:
    bars = _make_bars(closes, symbol=symbol, start=start)
    n = len(bars)
    ivs = tuple(iv) if isinstance(iv, list) else (iv,) * n
    rates = (rate,) * n
    return Market(symbol=symbol, dates=bars.dates, close=bars.close, iv_index=ivs, rate=rates)


# --------------------------------------------------------------------------- Signals & Causality


def test_relief_bounce_causality_and_dividend_invariance() -> None:
    # Build 260 bars: first 210 uptrend around 100, then downtrend to 82, then bounce + down-close
    closes = [100.0 + 0.05 * i for i in range(210)]
    for j in range(45):
        closes.append(105.0 - 0.55 * j)
    # Bounce day and rejection day
    closes.extend([83.0, 84.5, 83.2, 82.0, 81.0])
    highs = [c * 1.004 for c in closes]
    highs[256] = 86.5  # relief bounce high touch on rejection day
    highs[257] = 86.5
    vix = [20.0] * len(closes)
    vix3m = [21.0] * len(closes)

    bars_unscaled = _make_bars(closes, highs=highs)
    # Apply a 0.72 dividend adjustment factor uniformly: adjusted signals MUST match identically
    bars_div = _make_bars(closes, highs=highs, adj_scale=[0.72] * len(closes))
    s_unscaled = sig.relief_bounce_signals(bars_unscaled, vix, vix3m, max_vix_ratio=1.15)
    s_div = sig.relief_bounce_signals(bars_div, vix, vix3m, max_vix_ratio=1.15)
    assert s_unscaled == s_div
    assert any(s_unscaled[255:])

    # Causality check: mutating bars strictly after t=257 must not change signals <= 257
    mutated = list(closes)
    mutated[258] = 200.0
    mutated[259] = 10.0
    s_mut = sig.relief_bounce_signals(_make_bars(mutated, highs=highs), vix, vix3m, max_vix_ratio=1.15)
    assert s_mut[:258] == s_unscaled[:258]


def test_relief_bounce_vix_ratio_ceiling_and_fail_closed() -> None:
    closes = [100.0] * 210 + [100.0 - 0.4 * j for j in range(50)]
    highs = [c * 1.03 for c in closes]
    bars = _make_bars(closes, highs=highs)
    vix_high = [30.0] * len(closes)
    vix3m = [25.0] * len(closes)  # ratio = 1.20 >= 1.15
    assert not any(sig.relief_bounce_signals(bars, vix_high, vix3m, max_vix_ratio=1.15))
    # Without ceiling (RB-BCALL), fires cleanly
    assert any(sig.relief_bounce_signals(bars, vix_high, vix3m, max_vix_ratio=None))
    # Missing VIX fails closed even when max_vix_ratio is None
    vix_missing: list[float | None] = [None] * len(closes)
    assert not any(sig.relief_bounce_signals(bars, vix_missing, vix3m, max_vix_ratio=None))


def test_funnel_m6_range_band_exclusion_and_binary_routing() -> None:
    # Flat price inside 2.5% band must be excluded even if Close < SMA50 < SMA200 slightly
    closes = [100.0] * 210 + [99.8] * 60 + [99.5] * 20
    bars = _make_bars(closes)
    iv = [15.0 + (i % 10) for i in range(len(closes))]
    vix = [18.0] * len(closes)
    vix3m = [20.0] * len(closes)
    routed = sig.funnel_m6_vol_signals(bars, vix, vix3m, iv, direction="bearish")
    assert all(not ok for ok, _mode in routed)

    # Clear downtrend outside 2.5% range band -> standard when VIX/VIX3M < 1 & IVR <= 50, tight otherwise
    bear = [120.0] * 210 + [120.0 - 0.5 * j for j in range(80)]
    b_bars = _make_bars(bear)
    iv_low = [15.0 + (i % 20) for i in range(len(bear))]
    iv_low[-1] = 16.0  # IVR ~ 5 <= 50
    vix_calm = [18.0] * len(bear)
    vix3m_calm = [20.0] * len(bear)
    r_std = sig.funnel_m6_vol_signals(b_bars, vix_calm, vix3m_calm, iv_low, direction="bearish")
    assert r_std[-1] == (True, "standard")

    vix_inv = [22.0] * len(bear)
    r_tight = sig.funnel_m6_vol_signals(b_bars, vix_inv, vix3m_calm, iv_low, direction="bearish")
    assert r_tight[-1] == (True, "tight")

    # Bullish GLD gated by spy_below_sma200
    bull = [80.0] * 210 + [80.0 + 0.5 * j for j in range(80)]
    g_bars = _make_bars(bull)
    spy_false = [False] * len(bull)
    spy_true = [True] * len(bull)
    assert sig.funnel_m6_vol_signals(g_bars, vix_calm, vix3m_calm, iv_low, direction="bullish", spy_below_sma200=spy_false)[-1] == (False, "")
    assert sig.funnel_m6_vol_signals(g_bars, vix_calm, vix3m_calm, iv_low, direction="bullish", spy_below_sma200=spy_true)[-1] == (True, "standard")


def test_causal_iv_rank_edge_cases() -> None:
    assert sig.causal_iv_rank([20.0, 20.0, 20.0, 20.0], lookback=3) == [None, None, None, None]
    assert sig.causal_iv_rank([10.0, None, 20.0, 15.0], lookback=3) == [None, None, None, None]
    out = sig.causal_iv_rank([10.0, 20.0, 15.0, 20.0], lookback=3)
    assert out[0] is None and out[1] is None
    assert out[2] == pytest.approx(50.0)
    assert out[3] == pytest.approx(100.0)


# --------------------------------------------------------------------------- Pricing, Exits, Caps & Cost Stress


def test_no_shares_invariant_and_max_loss_cap() -> None:
    with pytest.raises(ValueError):
        pr.VerticalSpec("longShare", 45, 30, 60, 0.50, 0.25)
    with pytest.raises(ValueError):
        pr.VerticalSpec("putDebitVertical", 45, 30, 60, 0.50, 0.25, max_loss_pct=2.5)


def test_owner_loser_cut_uses_nyse_trading_days_and_pin_risk_fee() -> None:
    # Verify Good Friday holiday handling: 2024-03-29 is Good Friday (holiday)
    cal = TradingCalendar(("2024-03-27",))
    # Between Thu 2024-03-28 and Mon 2024-04-01 there is 1 trading day (Mon Apr 1)
    assert pr.trading_days_to_expiry(cal, date(2024, 3, 28), date(2024, 4, 1)) == 1
    # Verify pin-risk fee: OTM leg within 1% of strike pays fee; OTM leg > 1% away pays $0
    cm = pr.CostModel(cost_scale=1.0)
    fee_pin = pr.pin_risk_expiry_close_fee("SPY", "put", 500.0, 480.0, 20.0, spot=503.0, cost_model=cm)
    assert fee_pin > 0.0
    fee_otm = pr.pin_risk_expiry_close_fee("SPY", "put", 500.0, 480.0, 20.0, spot=520.0, cost_model=cm)
    assert fee_otm == 0.0

    # Rising market makes a put debit vertical lose -> must exit on ownerLoserCut 3 trading days before expiry
    closes = [400.0 + 0.8 * i for i in range(90)]
    mkt = _make_market("SPY", closes, iv=20.0, start=date(2024, 1, 2))
    spec = pr.VerticalSpec("putDebitVertical", 45, 30, 60, 0.50, 0.25, max_loss_pct=2.0, max_debit_pct_width=0.60)
    specs: list[pr.VerticalSpec | None] = [spec] + [None] * (len(mkt) - 1)
    trades, _skips = pr.price_vertical_series(mkt, specs, start_date=mkt.dates[0])
    assert len(trades) == 1
    t = trades[0]
    assert t.exit_reason == "ownerLoserCut"
    td_left = pr.trading_days_to_expiry(TradingCalendar(mkt.dates), date.fromisoformat(t.exit_date), date.fromisoformat(t.expiry))
    assert td_left == 3


def test_profit_take_and_cost_stress_do_not_mutate_globals() -> None:
    before_spy = om.HALF_SPREAD_PCT["SPY"]
    before_comm = om.COMMISSION

    # Sharp drop -> put debit vertical hits 50% max profit early
    closes = [500.0] * 3 + [500.0 - 4.0 * i for i in range(60)]
    mkt = _make_market("SPY", closes, iv=22.0, start=date(2024, 1, 2))
    spec_tp = pr.VerticalSpec(
        "putDebitVertical", 45, 30, 60, 0.50, 0.25, max_loss_pct=2.0,
        max_debit_pct_width=0.60, profit_take_max_gain_pct=0.50,
    )
    specs: list[pr.VerticalSpec | None] = [spec_tp] + [None] * (len(mkt) - 1)
    trades_1x, _ = pr.price_vertical_series(mkt, specs, start_date=mkt.dates[0], cost_model=pr.CostModel(cost_scale=1.0))
    trades_2x, _ = pr.price_vertical_series(mkt, specs, start_date=mkt.dates[0], cost_model=pr.CostModel(cost_scale=2.0))
    assert len(trades_1x) == 1 and trades_1x[0].exit_reason == "profitTake"
    assert len(trades_2x) == 1
    assert trades_2x[0].entry_fee > trades_1x[0].entry_fee
    # Floor scaling verification: at mid=0.05 (below $1.11 floor), 2x cost must double the $0.01 half-spread floor to $0.02
    c1 = pr.CostModel(cost_scale=1.0).leg_cost("SPY", 0.05)
    c2 = pr.CostModel(cost_scale=2.0).leg_cost("SPY", 0.05)
    assert c2 == pytest.approx(2.0 * c1)
    assert om.HALF_SPREAD_PCT["SPY"] == before_spy
    assert om.COMMISSION == before_comm


def test_bear_call_credit_pricing_and_dynamic_heat_cap() -> None:
    # Elevated IV QQQ (VXN=35) must still admit 0.30/0.15 delta bear call credit with >= 15% width floor
    closes = [400.0 - 0.5 * i for i in range(70)]
    mkt = _make_market("QQQ", closes, iv=35.0, start=date(2024, 1, 2))
    spec = pr.VerticalSpec(
        "callCreditVertical", 45, 30, 60, long_delta=0.15, short_delta=0.30,
        max_loss_pct=2.0, min_credit_pct_width=0.15, require_net_positive_credit=True,
    )
    specs: list[pr.VerticalSpec | None] = [spec] + [None] * (len(mkt) - 1)
    trades, skips = pr.price_vertical_series(mkt, specs, start_date=mkt.dates[0])
    assert len(trades) == 1, f"unexpected skips: {skips}"
    t = trades[0]
    assert t.structure == "callCreditVertical"
    assert t.long_strike > t.short_strike
    # Both collateral max loss and credit premium are bounded by t.max_loss
    assert t.max_loss >= t.entry_price + t.entry_fee
    assert t.max_loss >= (t.width * 100.0 - t.entry_price) + t.entry_fee

    # Dynamic stressed heat cap: 3 simultaneous 2% trades -> allowed (6%) when VIX/VIX3M < 1, capped at 4% (2 trades) when >= 1
    mkt_spy = _make_market("SPY", closes, iv=22.0, start=date(2024, 1, 2))
    mkt_gld = _make_market("GLD", [200.0 + 0.3 * i for i in range(70)], iv=18.0, start=date(2024, 1, 2))
    t_spy, _ = pr.price_vertical_series(mkt_spy, specs, start_date=mkt_spy.dates[0])
    t_gld, _ = pr.price_vertical_series(
        mkt_gld,
        [pr.VerticalSpec("callDebitVertical", 45, 30, 60, 0.55, 0.30, max_loss_pct=2.0)] + [None] * (len(mkt_gld) - 1),
        start_date=mkt_gld.dates[0],
    )
    assert len(t_spy) == 1 and len(t_gld) == 1
    entry_d = t_spy[0].entry_date
    acc_calm, ref_calm = pr.apply_portfolio_heat_cap(
        {"SPY": t_spy, "QQQ": trades, "GLD": t_gld},
        symbol_priority=("SPY", "QQQ", "GLD"),
        vix_ratio_by_date={entry_d: 0.92},
        normal_heat_cap_pct=6.0,
        stressed_heat_cap_pct=4.0,
    )
    assert len(acc_calm) == 3 and not ref_calm

    acc_stress, ref_stress = pr.apply_portfolio_heat_cap(
        {"SPY": t_spy, "QQQ": trades, "GLD": t_gld},
        symbol_priority=("SPY", "QQQ", "GLD"),
        vix_ratio_by_date={entry_d: 1.05},
        normal_heat_cap_pct=6.0,
        stressed_heat_cap_pct=4.0,
    )
    assert [x.symbol for x in acc_stress] == ["SPY", "QQQ"]
    assert ref_stress.get("stressedHeatCap") == 1


# --------------------------------------------------------------------------- Validation, N_eff DSR & Gates


def test_neff_identities_zero_var_exclusion_and_no_cliff() -> None:
    dates = [f"2024-01-{d:02d}" for d in range(1, 21)]
    r_a = {d: (0.01 if i % 2 == 0 else -0.005) for i, d in enumerate(dates)}
    # Identical copies -> N_eff == 1.0
    same = val.effective_trial_count({"a": r_a, "b": r_a, "c": r_a})
    assert same["nActive"] == 3
    assert same["nEff"] == pytest.approx(1.0)

    # Zero-variance candidate excluded from R (does not artificially add +1 to N_eff)
    r_flat = {d: 0.0 for d in dates}
    with_flat = val.effective_trial_count({"a": r_a, "b": r_a, "flat": r_flat})
    assert with_flat["excludedZeroVar"] == ["flat"]
    assert with_flat["nActive"] == 2
    assert with_flat["nEff"] == pytest.approx(1.0)

    # Orthogonal series -> N_eff == 2.0
    r_x = {d: (1.0 if i % 2 == 0 else -1.0) * 0.01 for i, d in enumerate(dates)}
    r_y = {d: (1.0 if (i // 2) % 2 == 0 else -1.0) * 0.01 for i, d in enumerate(dates)}
    orth = val.effective_trial_count({"x": r_x, "y": r_y})
    assert orth["nEff"] == pytest.approx(2.0, abs=1e-9)

    # Continuous expected_max_sharpe has no cliff around N_eff = 2.0
    v = 0.002
    b_below = val.continuous_expected_max_sharpe(1.99, v)
    b_at = val.continuous_expected_max_sharpe(2.00, v)
    b_above = val.continuous_expected_max_sharpe(2.01, v)
    assert abs(b_at - b_below) < 1e-3
    assert abs(b_above - b_at) < 1e-3
    assert val.continuous_expected_max_sharpe(1.0, v) == 0.0
    with pytest.raises(ValueError):
        val.continuous_expected_max_sharpe(-1.0, v)

    # DSR(N_eff) >= DSR(N_raw) when N_eff < N_raw
    rets = [0.003 if i % 3 != 0 else -0.002 for i in range(400)]
    dsr = val.neff_deflated_sharpe(rets, n_raw=7, n_eff=2.5, sharpe_variance=0.001)
    assert dsr["dsrNeff"] is not None and dsr["dsrRaw"] is not None
    assert dsr["dsrNeff"] >= dsr["dsrRaw"]


def test_holdout_and_monte_carlo_determinism() -> None:
    closes = [400.0 - 0.1 * i for i in range(80)]
    mkt = _make_market("SPY", closes, iv=22.0, start=date(2022, 1, 3))
    spec = pr.VerticalSpec("putDebitVertical", 45, 30, 60, 0.50, 0.25, max_loss_pct=2.0, max_debit_pct_width=0.60)
    trades, _ = pr.price_vertical_series(mkt, [spec] + [None] * (len(mkt) - 1), start_date=mkt.dates[0])
    res = lg.run_ledger(trades, capital=100_000.0, dates=mkt.dates)
    reg = val.regime_breakdown(res)
    assert reg["bear_2022"] is not None and reg["bear_2022"]["trades"] == 1
    assert reg["gfc_2008"] is None
    mc1 = val.date_clustered_ror_monte_carlo(res.trades, paths=200, seed=42)
    mc2 = val.date_clustered_ror_monte_carlo(res.trades, paths=200, seed=42)
    assert mc1 == mc2


def test_stale_iv_carries_forward_previous_bar_not_entry_bar() -> None:
    # Entry bar has IV=20, bar 2 rises to IV=50, bar 3 is missing (stale-iv exit).
    # Exit valuation on bar 3 must carry forward IV=50 from bar 2, not IV=20 from entry bar.
    closes = [400.0] * 60
    ivs_jump: list[float | None] = [20.0, 20.0, 50.0, None] + [20.0] * 56
    ivs_flat: list[float | None] = [20.0, 20.0, 20.0, None] + [20.0] * 56
    spec = pr.VerticalSpec("putDebitVertical", 45, 30, 60, 0.50, 0.25, max_loss_pct=2.0, max_debit_pct_width=0.60)
    t_jump, _ = pr.price_vertical_series(
        _make_market("SPY", closes, iv=ivs_jump, start=date(2024, 1, 2)),
        [spec] + [None] * 59,
        start_date="2024-01-02",
    )
    t_flat, _ = pr.price_vertical_series(
        _make_market("SPY", closes, iv=ivs_flat, start=date(2024, 1, 2)),
        [spec] + [None] * 59,
        start_date="2024-01-02",
    )
    assert len(t_jump) == 1 and t_jump[0].exit_reason == "stale-iv"
    assert len(t_flat) == 1 and t_flat[0].exit_reason == "stale-iv"
    assert t_jump[0].exit_price != t_flat[0].exit_price
