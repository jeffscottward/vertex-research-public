"""Unit tests for the causal 'Sell the Double' options backtest engine.

Verifies:
- Strictly causal indicators and signals (zero look-ahead under future mutation).
- Exact integer contract math, even-lot rounding, 100% capital recovery at +100%,
  and remaining runner P&L accounting.
- Vertex standing options exit rule (losers closed 3 trading days before expiry;
  winners run to expiry day closeout).
- Stop-loss, full-exit, runner trailing-stop, and paired bootstrap behavior.
"""
from __future__ import annotations

import math
from datetime import date, timedelta

import pytest

from backtest import (
    Bar,
    ContractSpec,
    CostConfig,
    ExitPolicy,
    causal_atm_iv,
    compute_causal_indicators,
    detect_base_breakout_52w,
    detect_donchian_uptrend,
    paired_block_bootstrap,
    simulate_trade,
    size_even_contracts,
)


def _make_bars(prices: list[float], start: date = date(2020, 1, 2)) -> list[Bar]:
    """Generate synthetic trading-day bars (skipping weekends)."""
    bars: list[Bar] = []
    d = start
    for p in prices:
        while d.weekday() >= 5:
            d += timedelta(days=1)
        bars.append(
            Bar(
                date=d.isoformat(),
                open=p,
                high=p * 1.01,
                low=p * 0.99,
                close=p,
                adj_close=p,
                volume=1_000_000.0,
            )
        )
        d += timedelta(days=1)
    return bars


def test_zero_lookahead_indicators_and_signals() -> None:
    """Mutating bars after index t must never alter any indicator or signal at <= t."""
    base_prices = [100.0 + 0.05 * i + 2.0 * math.sin(i / 7.0) for i in range(420)]
    # Create a clean 52-week base breakout at index 300
    for i in range(240, 300):
        base_prices[i] = 110.0 + 1.0 * math.sin(i / 5.0)
    base_prices[220] = 115.0  # prior 52-week peak >= 60 days before idx 300
    base_prices[300] = 118.0  # breakout bar

    bars_orig = _make_bars(base_prices)
    mutated_prices = list(base_prices)
    for i in range(301, len(mutated_prices)):
        mutated_prices[i] = 500.0 if i % 2 == 0 else 10.0
    bars_mut = _make_bars(mutated_prices)

    vix = {b.date: 18.0 for b in bars_orig}
    irx = {b.date: 4.0 for b in bars_orig}

    ind_orig = compute_causal_indicators(bars_orig, vix, irx)
    ind_mut = compute_causal_indicators(bars_mut, vix, irx)

    for idx in (252, 280, 299, 300):
        assert ind_orig["hv20"][idx] == ind_mut["hv20"][idx]
        assert ind_orig["hv60"][idx] == ind_mut["hv60"][idx]
        assert ind_orig["hv252"][idx] == ind_mut["hv252"][idx]
        assert ind_orig["sma200"][idx] == ind_mut["sma200"][idx]
        assert causal_atm_iv(idx, 49, ind_orig) == causal_atm_iv(idx, 49, ind_mut)
        assert detect_base_breakout_52w(bars_orig, idx) == detect_base_breakout_52w(bars_mut, idx)
        assert detect_donchian_uptrend(bars_orig, idx, ind_orig, 50) == detect_donchian_uptrend(
            bars_mut, idx, ind_mut, 50
        )

    assert detect_base_breakout_52w(bars_orig, 300, base_days=60) is True
    assert detect_base_breakout_52w(bars_orig, 299, base_days=60) is False


def test_even_lot_contract_rounding() -> None:
    """Sell the Double enforces even lots when >= 2 contracts fit; never exceeds NLV budget."""
    assert size_even_contracts(5000.0, 1112.0, require_even_if_possible=True) == 4
    assert size_even_contracts(5000.0, 1500.0, require_even_if_possible=True) == 2
    assert size_even_contracts(5000.0, 1500.0, require_even_if_possible=False) == 3
    assert size_even_contracts(2000.0, 1500.0, require_even_if_possible=True) == 1
    assert size_even_contracts(1000.0, 1500.0, require_even_if_possible=True) == 0


def test_sell_the_double_recovers_capital_and_protects_breakeven_floor() -> None:
    """When calls double then crash to $0 at expiry, Sell the Double finishes >= $0 (house money)."""
    # 260 warmup bars around $100 with ~20% vol, then entry at 260 ($100), surge to $116 by day 270
    # (calls easily > +100%), then collapse to $85 through expiry (day 295).
    prices = [100.0 + (0.8 if i % 2 == 0 else -0.8) for i in range(261)]
    # Rally from 100 to 116 over 10 days
    for step in range(1, 11):
        prices.append(100.0 + 1.6 * step)
    # Collapse back to 85 and stay there through expiry
    for step in range(1, 30):
        prices.append(max(85.0, 116.0 - 2.5 * step))

    bars = _make_bars(prices)
    vix = {b.date: 18.0 for b in bars}
    irx = {b.date: 4.0 for b in bars}
    ind = compute_causal_indicators(bars, vix, irx)

    spec = ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02)
    cost = CostConfig("0x_mid", spread_mult=0.0, commission_per_contract=0.0)
    pol_a = ExitPolicy("A1_sell_double", "Sell the Double", trim_trigger_ret=1.0, trim_fraction=0.50)
    pol_b = ExitPolicy("B_vertex_baseline", "Vertex Baseline")

    tr_a = simulate_trade(
        ticker="DIS",
        bars=bars,
        ind=ind,
        entry_idx=260,
        expiry_idx=295,
        entry_rule="base_52w",
        spec=spec,
        policy=pol_a,
        cost=cost,
    )
    tr_b = simulate_trade(
        ticker="DIS",
        bars=bars,
        ind=ind,
        entry_idx=260,
        expiry_idx=295,
        entry_rule="base_52w",
        spec=spec,
        policy=pol_b,
        cost=cost,
    )

    assert tr_a is not None and tr_b is not None
    assert tr_a.contracts_initial % 2 == 0
    assert tr_a.contracts_trimmed == tr_a.contracts_initial // 2
    assert tr_a.contracts_runner == tr_a.contracts_initial // 2
    assert tr_a.hit_double is True
    assert tr_a.trim_date is not None
    assert tr_a.capital_recovered_at_trim >= 1.0
    # Even though the stock crashed to $85, Sell the Double cannot lose money after trimming 50% at >= +100%
    assert tr_a.total_pnl_dollars >= 0.0
    assert tr_a.return_on_risk >= 0.0
    # Vertex baseline held 100% through the crash and lost almost everything
    assert tr_b.return_on_risk < -0.90


def test_sell_the_double_right_tail_convexity_tradeoff() -> None:
    """When a stock rallies relentlessly, Hold Full beats Sell the Double by exact half of post-double upside."""
    prices = [100.0 + (0.7 if i % 2 == 0 else -0.7) for i in range(261)]
    for step in range(1, 37):
        prices.append(100.0 + 1.2 * step)  # marches to ~$143 at expiry

    bars = _make_bars(prices)
    vix = {b.date: 18.0 for b in bars}
    irx = {b.date: 4.0 for b in bars}
    ind = compute_causal_indicators(bars, vix, irx)

    spec = ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02)
    cost = CostConfig("0x_mid", spread_mult=0.0, commission_per_contract=0.0)
    pol_a = ExitPolicy("A1_sell_double", "Sell the Double", trim_trigger_ret=1.0, trim_fraction=0.50)
    pol_b = ExitPolicy("B_vertex_baseline", "Vertex Baseline")
    pol_c = ExitPolicy("C_full_exit_double", "Full Exit @ +100%", trim_trigger_ret=1.0, trim_fraction=1.0)

    tr_a = simulate_trade(
        ticker="NVDA", bars=bars, ind=ind, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_a, cost=cost,
    )
    tr_b = simulate_trade(
        ticker="NVDA", bars=bars, ind=ind, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_b, cost=cost,
    )
    tr_c = simulate_trade(
        ticker="NVDA", bars=bars, ind=ind, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_c, cost=cost,
    )

    assert tr_a is not None and tr_b is not None and tr_c is not None
    # Exact ordering on a runaway winner: Hold Full (B) > Sell the Double (A) > Full Exit @ Double (C)
    assert tr_b.return_on_risk > tr_a.return_on_risk > tr_c.return_on_risk
    # Exact convexity identity: R_A = 0.5 * R_C + 0.5 * R_B (same fill day for C and A's trim)
    assert math.isclose(tr_a.return_on_risk, 0.5 * tr_c.return_on_risk + 0.5 * tr_b.return_on_risk, rel_tol=1e-4)
    assert tr_b.runner_exit_reason == "expiry_itm_close"


def test_vertex_t3_loser_exit_rule() -> None:
    """Under Vertex's standing rule, losers close 3 trading days before expiry; winners run to T=0."""
    # Flat stock at $100 -> 2.5% OTM call ($103 strike) is at a loss by T-3.
    prices = [100.0 + (0.6 if i % 2 == 0 else -0.6) for i in range(300)]
    bars = _make_bars(prices)
    vix = {b.date: 18.0 for b in bars}
    irx = {b.date: 4.0 for b in bars}
    ind = compute_causal_indicators(bars, vix, irx)

    spec = ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02)
    cost = CostConfig("1x_observed", spread_mult=1.0)
    pol_b = ExitPolicy("B_vertex_baseline", "Vertex Baseline", vertex_t3_loser_exit=True)
    pol_b0 = ExitPolicy("B0_hold_expiry", "Hold to Expiry", vertex_t3_loser_exit=False)

    tr_b = simulate_trade(
        ticker="AAPL", bars=bars, ind=ind, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_b, cost=cost,
    )
    tr_b0 = simulate_trade(
        ticker="AAPL", bars=bars, ind=ind, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_b0, cost=cost,
    )

    assert tr_b is not None and tr_b0 is not None
    assert tr_b.runner_exit_reason == "vertex_t3_loser_close"
    assert tr_b.exit_date == bars[295 - 3].date
    assert tr_b0.runner_exit_reason == "expiry_otm_zero"
    assert tr_b0.exit_date == bars[295].date


def test_stop_loss_and_runner_trailing_stop() -> None:
    """Verify -50% stop loss triggers before expiry and runner trail stop locks in post-double gains."""
    # Drawdown test for D1 (-50% stop)
    prices_down = [100.0 + (0.6 if i % 2 == 0 else -0.6) for i in range(261)]
    for step in range(1, 37):
        prices_down.append(100.0 - 0.8 * step)
    bars_down = _make_bars(prices_down)
    vix = {b.date: 18.0 for b in bars_down}
    irx = {b.date: 4.0 for b in bars_down}
    ind_down = compute_causal_indicators(bars_down, vix, irx)

    spec = ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02)
    cost = CostConfig("1x_observed", spread_mult=1.0)
    pol_d1 = ExitPolicy("D1_stop50_hold", "-50% Stop", stop_loss_ret=-0.50)

    tr_d1 = simulate_trade(
        ticker="MSFT", bars=bars_down, ind=ind_down, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_d1, cost=cost,
    )
    assert tr_d1 is not None
    assert tr_d1.runner_exit_reason == "stop_loss"
    assert tr_d1.exit_date < bars_down[295 - 3].date

    # Surge -> pullback test for A2 (runner 35% trailing stop)
    prices_v = [100.0 + (0.6 if i % 2 == 0 else -0.6) for i in range(261)]
    for step in range(1, 13):
        prices_v.append(100.0 + 2.0 * step)  # reaches 124
    for step in range(1, 25):
        prices_v.append(max(95.0, 124.0 - 2.0 * step))  # drops back to 95
    bars_v = _make_bars(prices_v)
    ind_v = compute_causal_indicators(bars_v, {b.date: 18.0 for b in bars_v}, {b.date: 4.0 for b in bars_v})
    pol_a2 = ExitPolicy("A2_trail", "Trail", trim_trigger_ret=1.0, trim_fraction=0.50, runner_trail_dd=0.35)
    tr_a2 = simulate_trade(
        ticker="MSFT", bars=bars_v, ind=ind_v, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_a2, cost=cost,
    )
    assert tr_a2 is not None
    assert tr_a2.hit_double is True
    assert tr_a2.runner_exit_reason == "runner_trail_stop"
    assert tr_a2.total_pnl_dollars > 0.0


def test_paired_block_bootstrap_determinism() -> None:
    """Paired bootstrap is deterministic and reflects positive/negative delta direction."""
    from dataclasses import replace

    prices = [100.0 + (0.7 if i % 2 == 0 else -0.7) for i in range(261)] + [100.0 + 0.5 * s for s in range(1, 38)]
    bars = _make_bars(prices)
    ind = compute_causal_indicators(bars, {b.date: 18.0 for b in bars}, {b.date: 4.0 for b in bars})
    spec = ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02)
    cost = CostConfig("0x_mid", spread_mult=0.0, commission_per_contract=0.0)
    base_tr = simulate_trade(
        ticker="AAPL", bars=bars, ind=ind, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=ExitPolicy("A", "A"), cost=cost,
    )
    assert base_tr is not None

    a_trades = [replace(base_tr, entry_date=f"2020-01-{i+1:02d}", return_on_risk=0.50) for i in range(12)]
    b_trades = [replace(base_tr, entry_date=f"2020-01-{i+1:02d}", return_on_risk=0.20) for i in range(12)]
    r1 = paired_block_bootstrap(a_trades, b_trades, n_boot=500, seed=7)
    r2 = paired_block_bootstrap(a_trades, b_trades, n_boot=500, seed=7)
    assert r1 == r2
    assert r1["delta_mean"] == pytest.approx(0.30, abs=1e-6)
    assert r1["delta_ci90_lo"] > 0.0
    assert r1["p_a_gt_b"] == 1.0


def test_execute_next_open_zero_lookahead_and_zirp_rate() -> None:
    """Under execute_next_open=True, mutating fill-day close/VIX/IRX must not alter entry IV/cost."""
    from dataclasses import replace

    prices = [100.0 + (0.7 if i % 2 == 0 else -0.7) for i in range(261)] + [102.0 + 0.5 * s for s in range(38)]
    bars_orig = _make_bars(prices)
    bars_mut = list(bars_orig)
    # Mutate close on fill day (entry_idx + 1 = 261) dramatically while keeping open identical
    bars_mut[261] = replace(bars_orig[261], close=160.0, high=162.0)

    # Use 0.0% IRX (ZIRP) to verify 0.0 is preserved rather than replaced by 2.0%
    vix_orig = {b.date: 18.0 for b in bars_orig}
    irx_orig = {b.date: 0.0 for b in bars_orig}
    vix_mut = dict(vix_orig)
    irx_mut = dict(irx_orig)
    vix_mut[bars_orig[261].date] = 65.0
    irx_mut[bars_orig[261].date] = 9.5

    ind_orig = compute_causal_indicators(bars_orig, vix_orig, irx_orig)
    ind_mut = compute_causal_indicators(bars_mut, vix_mut, irx_mut)

    spec = ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02)
    cost = CostConfig("0x_mid", spread_mult=0.0, commission_per_contract=0.0)
    pol = ExitPolicy("B_hold", "Hold")

    tr_orig = simulate_trade(
        ticker="AAPL", bars=bars_orig, ind=ind_orig, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol, cost=cost, execute_next_open=True,
    )
    tr_mut = simulate_trade(
        ticker="AAPL", bars=bars_mut, ind=ind_mut, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol, cost=cost, execute_next_open=True,
    )
    assert tr_orig is not None and tr_mut is not None
    assert tr_orig.entry_iv == tr_mut.entry_iv
    assert tr_orig.entry_delta == tr_mut.entry_delta
    assert tr_orig.entry_cost_per_contract == tr_mut.entry_cost_per_contract
    # Verify 0.0% rate produced strictly lower call price than 2.0% rate
    ind_2pct = compute_causal_indicators(bars_orig, vix_orig, {b.date: 2.0 for b in bars_orig})
    tr_2pct = simulate_trade(
        ticker="AAPL", bars=bars_orig, ind=ind_2pct, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol, cost=cost, execute_next_open=True,
    )
    assert tr_2pct is not None
    assert tr_orig.entry_cost_per_contract < tr_2pct.entry_cost_per_contract


def test_single_contract_partial_trim_fallback() -> None:
    """When budget fits exactly 1 contract, partial trim cannot split 1 contract and holds runner intact."""
    prices = [100.0 + (0.7 if i % 2 == 0 else -0.7) for i in range(261)] + [100.0 + 1.5 * s for s in range(1, 38)]
    bars = _make_bars(prices)
    ind = compute_causal_indicators(bars, {b.date: 18.0 for b in bars}, {b.date: 4.0 for b in bars})
    spec = ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02)
    cost = CostConfig("0x_mid", spread_mult=0.0, commission_per_contract=0.0)
    pol_a = ExitPolicy("A1_sell_double", "Sell the Double", trim_trigger_ret=1.0, trim_fraction=0.50)

    # Set reference_nlv so 2% budget buys exactly 1 contract (~$200-$300)
    tr = simulate_trade(
        ticker="DIS", bars=bars, ind=ind, entry_idx=260, expiry_idx=295,
        entry_rule="base_52w", spec=spec, policy=pol_a, cost=cost, reference_nlv=15_000.0,
    )
    assert tr is not None
    assert tr.contracts_initial == 1
    assert tr.contracts_trimmed == 0
    assert tr.contracts_runner == 1
    assert tr.hit_double is True
    assert tr.trim_date is None
    assert tr.trim_proceeds == 0.0
    assert tr.runner_exit_reason == "expiry_itm_close"
