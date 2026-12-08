"""Unit tests proving strict causality, fill realism, cost deduction, and owner options rules
for the H.M. Gartley 222 backtest (`research/backtests/gartley-222/backtest.py`).
"""

from __future__ import annotations

import importlib.util
import math
import random
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

MODULE_PATH = Path(__file__).resolve().parent / "backtest.py"
SPEC = importlib.util.spec_from_file_location("gartley_222_backtest", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
BT = importlib.util.module_from_spec(SPEC)
sys.modules["gartley_222_backtest"] = BT
SPEC.loader.exec_module(BT)

OHLCBar = BT.OHLCBar
StrategyConfig = BT.StrategyConfig
detect_signals = BT.detect_signals
simulate_trades = BT.simulate_trades
compute_causal_atr = BT.compute_causal_atr
evaluate_options_twin = BT.evaluate_options_twin


def _make_bars_from_closes(
    closes: list[float],
    *,
    spread: float = 0.5,
    start_day: date = date(2020, 1, 2),
    discontinuous_at: set[int] | None = None,
) -> list[OHLCBar]:
    bars: list[OHLCBar] = []
    d = start_day
    disc = discontinuous_at or set()
    for i, c in enumerate(closes):
        while d.weekday() >= 5:
            d += timedelta(days=1)
        o = closes[i - 1] if (i > 0 and i not in disc) else c
        h = max(o, c) + spread
        lo = max(0.01, min(o, c) - spread)
        bars.append(
            OHLCBar(
                idx=i,
                day=d.isoformat(),
                start_minute=570,
                open=o,
                high=h,
                low=lo,
                close=c,
                volume=100_000.0,
                discontinuous_prev=(i in disc),
            )
        )
        d += timedelta(days=1)
    return bars


def _build_synthetic_gartley_bull_bars() -> list[OHLCBar]:
    """Build a clean bullish Gartley 222: X(low=100) -> A(high=120) -> B(low=111) -> C(high=116) -> D(low=106)."""
    # Anchor points with smooth monotonic legs so fractal k=2 detects exact X, A, B, C, D.
    pts = [
        106, 104, 102, 100,  # down into X=100 at idx 3
        104, 108, 112, 116, 120,  # thrust up into A=120 at idx 8
        117, 114, 111,  # wave 1 down into B=111 at idx 11 (AB=9, 45% of XA)
        113, 115, 116,  # wave 2 bounce into C=116 at idx 14 (BC=5, 55.6% of AB)
        113, 109, 106,  # wave 3 down into D=106 at idx 17 (D<B, D>X, ret=70% of XA, CD=10, CD/AB=1.11)
        108, 111, 114, 118, 122, 125,  # confirmation & follow-through rally
    ]
    bars: list[OHLCBar] = []
    d = date(2020, 1, 2)
    for i, p in enumerate(pts):
        while d.weekday() >= 5:
            d += timedelta(days=1)
        bars.append(
            OHLCBar(
                idx=i,
                day=d.isoformat(),
                start_minute=570,
                open=float(p),
                high=float(p) + 0.25,
                low=float(p) - 0.25,
                close=float(p),
                volume=100_000.0,
            )
        )
        d += timedelta(days=1)
    return bars


def _build_synthetic_fig27_short_bars() -> list[OHLCBar]:
    """Build exact Figure 27 bearish reversal: A(100) -> B(130) -> C(110) -> r1(118) -> r2(114) -> r3(124) < B."""
    pts = [
        104, 102, 100,  # A=100 at idx 2
        106, 112, 118, 124, 130,  # uptrend A->B=130 at idx 7
        123, 116, 110,  # sharp initial drop B->C=110 at idx 10
        113, 116, 118,  # r1=118 at idx 13
        116, 114,  # r2=114 at idx 15
        118, 121, 124,  # r3=124 at idx 18 (ret = (124-110)/(130-110) = 70%, < B=130)
        121, 118, 114, 110, 106, 102,  # breakdown after confirmation
    ]
    bars: list[OHLCBar] = []
    d = date(2020, 1, 2)
    for i, p in enumerate(pts):
        while d.weekday() >= 5:
            d += timedelta(days=1)
        bars.append(
            OHLCBar(
                idx=i,
                day=d.isoformat(),
                start_minute=570,
                open=float(p),
                high=float(p) + 0.25,
                low=float(p) - 0.25,
                close=float(p),
                volume=100_000.0,
            )
        )
        d += timedelta(days=1)
    return bars


@pytest.mark.parametrize(
    "variant,pivot_mode",
    [
        ("A_gartley_cont", "fractal"),
        ("A_gartley_strict", "fractal"),
        ("A_gartley_cont", "atr"),
        ("B_fig27_rev", "fractal"),
        ("B_fig27_rev", "atr"),
        ("C1_one_wave", "fractal"),
        ("C2_wyckoff", "fractal"),
    ],
)
def test_strict_causal_prefix_invariance(variant: str, pivot_mode: str) -> None:
    """Prove zero look-ahead: running on bars[:T] produces identical signals for confirm_idx < T."""
    rng = random.Random(42)
    price = 100.0
    closes: list[float] = []
    for i in range(180):
        # Mix sinusoidal swings with random noise so every pattern arm fires multiple times.
        wave = 6.0 * math.sin(i * 0.28) + 3.0 * math.sin(i * 0.71)
        price = max(20.0, 100.0 + wave + rng.uniform(-1.5, 1.5))
        closes.append(round(price, 2))
    bars = _make_bars_from_closes(closes, spread=0.6)
    cfg = StrategyConfig(
        variant=variant,
        pivot_mode=pivot_mode,
        pivot_k=2,
        atr_rev_mult=1.2,
        min_thrust_atr=1.0,
    )
    full_signals = detect_signals(bars, cfg)

    # Verify prefix invariance across checkpoints and confirm entry_idx > confirm_idx > pivot_idx.
    for sig in full_signals:
        assert sig.entry_idx >= sig.confirm_idx + 1, "Entry must occur strictly after confirmation bar"
        assert sig.confirm_idx > sig.pivot_idx, "Confirmation must occur strictly after pivot extreme"

    for cutoff in (25, 60, 100, 140, 179):
        prefix_signals = detect_signals(bars[:cutoff], cfg)
        expected = [s for s in full_signals if s.confirm_idx < cutoff]
        assert prefix_signals == expected, (
            f"Look-ahead leak in {variant}/{pivot_mode} at prefix {cutoff}: "
            f"got {len(prefix_signals)} vs expected {len(expected)}"
        )


def test_mutating_future_bars_cannot_change_past_signals_or_levels() -> None:
    """Proves retracement ratios, stops, targets, and ATR never leak from bars > confirm_idx."""
    bars = _build_synthetic_gartley_bull_bars()
    cfg = StrategyConfig(variant="A_gartley_cont", pivot_k=2, min_thrust_atr=1.5)
    sigs_orig = detect_signals(bars, cfg)
    assert len(sigs_orig) == 1
    sig = sigs_orig[0]
    assert sig.side == 1
    assert sig.pivot_idx == 17
    assert sig.confirm_idx == 19  # p + k = 17 + 2
    assert sig.entry_idx == 20  # strictly next bar open

    # Corrupt every bar strictly after confirm_idx=19 with huge crash prices.
    mutated = list(bars)
    for j in range(sig.confirm_idx + 1, len(mutated)):
        b = mutated[j]
        mutated[j] = OHLCBar(
            idx=b.idx,
            day=b.day,
            start_minute=b.start_minute,
            open=1.0,
            high=1.2,
            low=0.8,
            close=1.0,
            volume=b.volume,
        )
    sigs_mut = detect_signals(mutated, cfg)
    assert sigs_mut[0] == sig, "Future bar mutation altered an already-confirmed signal!"


def test_fig27_bearish_reversal_synthetic_detection_and_stop_at_B() -> None:
    """Exact Figure 27 graphic: SELL SHORT after 3-wave secondary rally r3<B with stop above B."""
    bars = _build_synthetic_fig27_short_bars()
    cfg = StrategyConfig(variant="B_fig27_rev", pivot_k=2, min_thrust_atr=1.5, stop_atr_buf=0.10)
    sigs = detect_signals(bars, cfg)
    assert len(sigs) == 1
    s = sigs[0]
    assert s.side == -1
    assert s.pivot_idx == 18
    assert s.confirm_idx == 20
    assert s.entry_idx == 21
    # Stop must sit strictly above swing high B (130.25).
    assert s.stop_price > 130.25
    assert s.target_structure == pytest.approx(109.75)


def test_conservative_intrabar_stop_before_target() -> None:
    """When one bar spans both stop and target, simulation MUST fill stop first."""
    bars = [
        OHLCBar(idx=0, day="2021-01-04", start_minute=570, open=100, high=101, low=99, close=100, volume=1000),
        OHLCBar(idx=1, day="2021-01-05", start_minute=570, open=100, high=115, low=90, close=112, volume=1000),
    ]
    sig = BT.Signal(
        variant="A_gartley_cont",
        side=1,
        confirm_idx=0,
        entry_idx=1,
        pivot_idx=0,
        stop_price=95.0,
        target_structure=110.0,
        atr_at_confirm=2.0,
        retrace_ratio=0.618,
        symmetry_ratio=1.0,
        label="test",
    )
    cfg = StrategyConfig(target_mode="fixed_2r", slippage_bps=0.25, cost_mult=1.0)
    trades = simulate_trades("SPY", bars, [sig], spread_bps=1.0, cfg=cfg)
    assert len(trades) == 1
    tr = trades[0]
    assert tr.exit_reason == "sl"
    assert tr.exit_price == pytest.approx(95.0)
    # Round-trip cost = 1.0 + 2 * 0.25 = 1.5 bps.
    assert tr.cost_bps == pytest.approx(1.5)
    assert tr.net_bps == pytest.approx(tr.gross_bps - 1.5)


def test_gap_through_stop_fills_at_worse_open_not_stop_price() -> None:
    """Overnight gap below long stop must execute at the worse open price (`sl_gap`)."""
    bars = [
        OHLCBar(idx=0, day="2021-01-04", start_minute=570, open=100, high=101, low=99, close=100, volume=1000),
        OHLCBar(idx=1, day="2021-01-05", start_minute=570, open=100, high=102, low=98, close=101, volume=1000),
        OHLCBar(idx=2, day="2021-01-06", start_minute=570, open=88, high=91, low=87, close=90, volume=1000),
    ]
    sig = BT.Signal(
        variant="A_gartley_cont",
        side=1,
        confirm_idx=0,
        entry_idx=1,
        pivot_idx=0,
        stop_price=95.0,
        target_structure=110.0,
        atr_at_confirm=2.0,
        retrace_ratio=0.618,
        symmetry_ratio=1.0,
        label="gap_test",
    )
    cfg = StrategyConfig(target_mode="fixed_2r")
    trades = simulate_trades("SPY", bars, [sig], spread_bps=1.0, cfg=cfg)
    assert len(trades) == 1
    assert trades[0].exit_reason == "sl_gap"
    assert trades[0].exit_price == pytest.approx(88.0)


def test_split_discontinuity_resets_pivots_and_exits_open_trade_prior_close() -> None:
    """Unadjusted split (e.g. IWM 2005-06-10) must exit open trades prior to gap and reset ATR."""
    bars = [
        OHLCBar(idx=0, day="2005-06-07", start_minute=570, open=124, high=125, low=123, close=124, volume=1000),
        OHLCBar(idx=1, day="2005-06-08", start_minute=570, open=124, high=125, low=123, close=123.5, volume=1000),
        OHLCBar(idx=2, day="2005-06-10", start_minute=570, open=62, high=63, low=61.5, close=62.5, volume=1000, discontinuous_prev=True),
    ]
    atrs = compute_causal_atr(bars, period=14)
    # ATR at idx 2 must reflect post-split true range (1.5), NOT pre-split gap (61.5).
    assert atrs[2] == pytest.approx(1.5)

    sig = BT.Signal(
        variant="A_gartley_cont",
        side=1,
        confirm_idx=0,
        entry_idx=1,
        pivot_idx=0,
        stop_price=118.0,
        target_structure=132.0,
        atr_at_confirm=2.0,
        retrace_ratio=0.5,
        symmetry_ratio=1.0,
        label="split_test",
    )
    trades = simulate_trades("IWM", bars, [sig], spread_bps=1.2, cfg=StrategyConfig())
    assert len(trades) == 1
    assert trades[0].exit_reason == "split_exit"
    assert trades[0].exit_idx == 1
    assert trades[0].exit_price == pytest.approx(123.5)


def test_options_twin_enforces_2pct_nlv_cap_and_3dte_loser_exit() -> None:
    """Verify standing owner rules: <= 2% NLV max loss cap and mandatory 3-trading-day loser close."""
    closes = [100.0] * 5 + [98.0] * 35  # slow grind down -> losing long call spread
    bars = _make_bars_from_closes(closes, spread=0.3)
    iv_map = {b.day: 0.25 for b in bars}
    rate_map = {b.day: 0.04 for b in bars}
    tr = BT.TradeRecord(
        symbol="SPY",
        timeframe="1D",
        variant="A_gartley_cont",
        side=1,
        confirm_idx=2,
        entry_idx=3,
        exit_idx=35,
        confirm_day=bars[2].day,
        entry_day=bars[3].day,
        exit_day=bars[35].day,
        bars_held=33,
        entry_price=100.0,
        exit_price=98.0,
        stop_price=94.0,
        target_price=112.0,
        exit_reason="time_exit",
        gross_bps=-200.0,
        cost_bps=1.2,
        net_bps=-201.2,
        risk_bps=600.0,
        gross_r=-0.333,
        net_r=-0.335,
        retrace_ratio=0.618,
        symmetry_ratio=1.0,
    )

    # Normal equity ($100k): trade executes, loser closes strictly at DTE = 3 trading days.
    opt_res, _ = evaluate_options_twin(
        "SPY", bars, [tr], iv_map, rate_map, structure="debit_spread", dte_trading_days=25, equity_nlv=100_000.0
    )
    assert len(opt_res) == 1
    r = opt_res[0]
    assert not r.skipped_max_loss_cap
    assert r.exit_reason == "loser_3dte_close"
    assert r.dte_exit == 3
    assert r.contracts * (r.entry_debit * 100.0 + 1.30) <= 0.02 * 100_000.0 + 1e-6

    # Tiny equity ($1,000 -> 2% max loss = $20): single contract exceeds 2% NLV -> MUST skip.
    opt_small, summary_small = evaluate_options_twin(
        "SPY", bars, [tr], iv_map, rate_map, structure="debit_spread", dte_trading_days=25, equity_nlv=1_000.0
    )
    assert len(opt_small) == 1
    assert opt_small[0].skipped_max_loss_cap is True
    assert opt_small[0].contracts == 0
    assert summary_small["skipped_2pct_cap"] == 1
    assert summary_small["sharpe_ann"] == 0.0


def test_options_twin_oos_start_day_avoids_is_zero_dilution_and_clamps_splits() -> None:
    """OOS start_day must slice return days cleanly and clamp expiry before split discontinuities."""
    closes = [100.0] * 40 + [100.0, 105.0, 108.0, 110.0, 112.0, 56.0, 56.0, 56.0, 56.0, 56.0]
    bars = _make_bars_from_closes(closes, spread=0.2, discontinuous_at={45})
    iv_map = {b.day: 0.25 for b in bars}
    rate_map = {b.day: 0.04 for b in bars}
    tr = BT.TradeRecord(
        symbol="SPY",
        timeframe="1D",
        variant="A_gartley_cont",
        side=1,
        confirm_idx=39,
        entry_idx=40,
        exit_idx=42,
        confirm_day=bars[39].day,
        entry_day=bars[40].day,
        exit_day=bars[42].day,
        bars_held=3,
        entry_price=100.0,
        exit_price=108.0,
        stop_price=95.0,
        target_price=108.0,
        exit_reason="tp",
        gross_bps=800.0,
        cost_bps=1.2,
        net_bps=798.8,
        risk_bps=500.0,
        gross_r=1.6,
        net_r=1.5976,
        retrace_ratio=0.618,
        symmetry_ratio=1.0,
    )
    # With hold_winner_to_expiry, expiry must clamp to bar 44 (prior to split at bar 45).
    opt_full, sum_full = evaluate_options_twin(
        "SPY", bars, [tr], iv_map, rate_map, exit_policy="hold_winner_to_expiry", dte_trading_days=25
    )
    assert len(opt_full) == 1
    assert opt_full[0].exit_day == bars[44].day
    assert opt_full[0].pnl_dollars > 0.0

    # Slicing start_day to bar 40 removes the 40 pre-OOS zero days, increasing |sharpe_ann|.
    _, sum_oos = evaluate_options_twin(
        "SPY", bars, [tr], iv_map, rate_map, exit_policy="hold_winner_to_expiry", dte_trading_days=25, start_day=bars[40].day
    )
    assert sum_oos["sharpe_ann"] > sum_full["sharpe_ann"]
