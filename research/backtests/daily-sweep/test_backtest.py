"""Unit tests proving causality, zero look-ahead, fill realism, conservative ordering,
cost deduction, ablation behavior, DSR math, and options sizing for Daily Sweep backtest.

Runs strictly offline on synthetic data (stdlib unittest / pytest compatible).
"""
from __future__ import annotations

import copy
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import backtest as bt  # noqa: E402
from strategies.qc_ports.data import Market  # noqa: E402


def _make_bar(day: str, minute: int, o: float, h: float, low: float, c: float, v: float = 1000.0) -> bt.Bar5m:
    return bt.Bar5m(
        t_ms=float(bt.ms_at(day, minute)),
        day=day,
        minute=minute,
        open=o,
        high=h,
        low=low,
        close=c,
        volume=v,
    )


def _make_daily(day: str, o: float, h: float, low: float, c: float, early: bool = False) -> bt.DailyBar:
    return bt.DailyBar(day=day, open=o, high=h, low=low, close=c, early_close=early, discontinuous_prev=False)


def _make_h1(day: str, start_min: int, o: float, h: float, low: float, c: float, n_bars: int = 12) -> bt.BarH1:
    open_ms = float(bt.ms_at(day, start_min))
    close_ms = open_ms + n_bars * bt.BAR_MS
    return bt.BarH1(day=day, start_minute=start_min, open_ms=open_ms, close_ms=close_ms,
                    open=o, high=h, low=low, close=c)


class DailySweepCausalityTests(unittest.TestCase):
    def test_daily_bias_has_zero_lookahead(self) -> None:
        # Construct synthetic daily series with two rising pivot highs and two rising pivot lows.
        # Peaks at indices 2 (105) and 8 (112); troughs at indices 5 (98) and 11 (103).
        highs = [100, 102, 105, 103, 101, 100, 104, 108, 112, 109, 106, 105, 107, 109, 111, 113]
        lows =  [ 99, 100, 102, 100,  99,  98, 101, 105, 108, 106, 104, 103, 105, 106, 108, 110]
        daily = [_make_daily(f"2024-01-{i+1:02d}", h - 1, h, l, h - 0.5) for i, (h, l) in enumerate(zip(highs, lows))]

        base_biases = bt.precompute_daily_bias(daily, k_d=2)

        # Pivot low #2 at idx=11 confirms at confirm_idx=13 (close of day 13).
        # Therefore day 13 (cutoff=12) MUST NOT see it yet -> bias[13] == 0.
        # Day 14 (cutoff=13) sees both rising PH (2,8) and rising PL (5,11) -> bias[14] == +1.
        self.assertEqual(base_biases[13], 0)
        self.assertEqual(base_biases[14], 1)

        # Mutate day 14 and day 15 wildly: bias on days 0..14 MUST remain bit-for-bit identical!
        mutated = copy.deepcopy(daily)
        mutated[14] = _make_daily("2024-01-15", 50.0, 51.0, 40.0, 41.0)
        mutated[15] = _make_daily("2024-01-16", 40.0, 41.0, 30.0, 31.0)
        mutated_biases = bt.precompute_daily_bias(mutated, k_d=2)
        self.assertEqual(base_biases[:15], mutated_biases[:15])

    def test_h1_swing_level_has_zero_lookahead(self) -> None:
        # 7 H1 bars on 2024-01-02; bar index 2 is a swing low (99.0), confirmed at bar index 4 (13:30-14:30, closes 14:30).
        mins = [570, 630, 690, 750, 810, 870, 930]
        lows = [101.0, 100.0, 99.0, 100.5, 101.5, 102.0, 102.5]
        h1 = [_make_h1("2024-01-02", m, l + 0.5, l + 1.0, l, l + 0.8, 12 if m < 930 else 6)
              for m, l in zip(mins, lows)]
        piv_hi, piv_lo = bt.precompute_h1_pivots(h1, k_h=2)

        # Before bar 4 closes (at 14:25 ET), pivot at idx 2 is NOT confirmed yet.
        lvl_before = bt.latest_h1_swing_before(h1, piv_hi, piv_lo, float(bt.ms_at("2024-01-02", 865)), side=1, lookback_h1=25)
        self.assertIsNone(lvl_before)

        # Right at 14:30 ET (bar 4 close_ms), pivot at idx 2 IS confirmed.
        lvl_after = bt.latest_h1_swing_before(h1, piv_hi, piv_lo, float(bt.ms_at("2024-01-02", 870)), side=1, lookback_h1=25)
        self.assertEqual(lvl_after, 99.0)

        # Mutate future bar 5 and 6 wildly: result at 14:30 ET MUST be unchanged.
        h1_mut = list(h1)
        h1_mut[5] = _make_h1("2024-01-02", 870, 50.0, 51.0, 40.0, 45.0, 12)
        h1_mut[6] = _make_h1("2024-01-02", 930, 45.0, 46.0, 35.0, 36.0, 6)
        piv_hi2, piv_lo2 = bt.precompute_h1_pivots(h1_mut, k_h=2)
        self.assertEqual(
            bt.latest_h1_swing_before(h1_mut, piv_hi2, piv_lo2, float(bt.ms_at("2024-01-02", 870)), side=1, lookback_h1=25),
            99.0,
        )

    def test_fvg_post_close_only_and_trade_through_vs_touch(self) -> None:
        # Prior H1 swing low at 100.0 confirmed on 2024-01-02.
        mins_h1 = [570, 630, 690, 750, 810]
        lows_h1 = [102.0, 101.0, 100.0, 101.0, 102.0]
        h1 = [_make_h1("2024-01-02", m, l + 0.5, l + 1.0, l, l + 0.8) for m, l in zip(mins_h1, lows_h1)]
        piv_hi, piv_lo = bt.precompute_h1_pivots(h1, k_h=2)
        prev_daily = _make_daily("2024-01-02", 101.0, 106.0, 100.0, 102.0)

        # Day 2024-01-03: opens 101.0 (> 100.0), sweeps 99.50 on bar 0, then forms bullish FVG on bars 0,1,2:
        # bar 0 (c1): high=100.20, low=99.50
        # bar 1 (c2): expansion up
        # bar 2 (c3): low=101.00 (> 100.20) -> bullish FVG [100.20, 101.00], near-edge limit = 101.00.
        # bar 3: low=101.00 (EXACT TOUCH of 101.00, does NOT trade through to 100.99!), then rallies to TP=106.0 on bar 4.
        bars = (
            _make_bar("2024-01-03", 570, 101.00, 100.20, 99.50, 100.10),  # sweep low = 99.50
            _make_bar("2024-01-03", 575, 100.10, 101.50, 100.10, 101.40),
            _make_bar("2024-01-03", 580, 101.40, 102.00, 101.00, 101.90),  # FVG closes at bar 2: [100.20, 101.00]
            _make_bar("2024-01-03", 585, 101.90, 102.50, 101.00, 102.40),  # exact touch 101.00 only
            _make_bar("2024-01-03", 590, 102.40, 106.50, 102.30, 106.20),  # hits PDH=106.0
            _make_bar("2024-01-03", 595, 106.20, 106.50, 106.00, 106.10),
        )
        sess = bt.SessionDay(day="2024-01-03", day_idx=1, early_close=False, discontinuous_prev=False, bars=bars)

        # Conservative trade-through (A_near): MUST NOT fill on exact touch -> records missed_tp adverse selection!
        tr_near, oc_near = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 1.0, bt.StrategyConfig(variant="A_near"))
        self.assertIsNone(tr_near)
        self.assertIsNotNone(oc_near)
        assert oc_near is not None
        self.assertEqual(oc_near.status, "missed_tp")

        # Optimistic touch fill (A_touch): fills on bar 3 at 101.00, hits TP on bar 4 (NOT bar 3!).
        tr_touch, oc_touch = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 1.0, bt.StrategyConfig(variant="A_touch"))
        self.assertIsNotNone(tr_touch)
        assert tr_touch is not None
        self.assertEqual(tr_touch.entry_bar_idx, 3)
        self.assertEqual(tr_touch.exit_bar_idx, 4)
        self.assertEqual(tr_touch.exit_reason, "tp")
        self.assertAlmostEqual(tr_touch.entry_price, 101.00)
        self.assertAlmostEqual(tr_touch.exit_price, 106.00)

    def test_conservative_intrabar_sl_before_tp_and_no_same_bar_tp(self) -> None:
        mins_h1 = [570, 630, 690, 750, 810]
        lows_h1 = [102.0, 101.0, 100.0, 101.0, 102.0]
        h1 = [_make_h1("2024-01-02", m, l + 0.5, l + 1.0, l, l + 0.8) for m, l in zip(mins_h1, lows_h1)]
        piv_hi, piv_lo = bt.precompute_h1_pivots(h1, k_h=2)
        prev_daily = _make_daily("2024-01-02", 101.0, 105.0, 100.0, 102.0)

        # Case 1: Entry bar fills limit (101.00) AND touches TP (105.0) without touching SL (99.49).
        # Must NOT credit TP on entry bar! Subsequent bar hits BOTH SL and TP -> SL MUST win!
        bars = (
            _make_bar("2024-01-03", 570, 101.00, 100.20, 99.50, 100.10),
            _make_bar("2024-01-03", 575, 100.10, 101.50, 100.10, 101.40),
            _make_bar("2024-01-03", 580, 101.40, 102.00, 101.00, 101.90),  # FVG [100.20, 101.00]
            _make_bar("2024-01-03", 585, 101.90, 105.50, 100.90, 104.00),  # fills at 101.00, touches 105.50 (ignored on entry bar)
            _make_bar("2024-01-03", 590, 104.00, 106.00, 99.00, 105.50),   # touches BOTH SL=99.49 and TP=105.0 -> SL wins!
            _make_bar("2024-01-03", 595, 105.50, 106.00, 105.00, 105.50),
        )
        sess = bt.SessionDay(day="2024-01-03", day_idx=1, early_close=False, discontinuous_prev=False, bars=bars)
        tr, _ = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 0.0, bt.StrategyConfig(variant="A_near", cost_mult=0.0))
        self.assertIsNotNone(tr)
        assert tr is not None
        self.assertEqual(tr.entry_bar_idx, 3)
        self.assertEqual(tr.exit_bar_idx, 4)
        self.assertEqual(tr.exit_reason, "sl")
        self.assertAlmostEqual(tr.exit_price, 99.49)

        # Case 2: Entry bar itself touches BOTH limit (101.00) and SL (99.49) -> immediate sl_entry_bar!
        bars2 = list(bars)
        bars2[3] = _make_bar("2024-01-03", 585, 101.90, 106.00, 99.40, 105.00)
        sess2 = bt.SessionDay(day="2024-01-03", day_idx=1, early_close=False, discontinuous_prev=False, bars=tuple(bars2))
        tr2, _ = bt.simulate_session("SPY", sess2, prev_daily, 1, h1, piv_hi, piv_lo, 0.0, bt.StrategyConfig(variant="A_near", cost_mult=0.0))
        self.assertIsNotNone(tr2)
        assert tr2 is not None
        self.assertEqual(tr2.exit_bar_idx, 3)
        self.assertEqual(tr2.exit_reason, "sl_entry_bar")

    def test_eod_flatten_and_exact_cost_deduction(self) -> None:
        mins_h1 = [570, 630, 690, 750, 810]
        lows_h1 = [102.0, 101.0, 100.0, 101.0, 102.0]
        h1 = [_make_h1("2024-01-02", m, l + 0.5, l + 1.0, l, l + 0.8) for m, l in zip(mins_h1, lows_h1)]
        piv_hi, piv_lo = bt.precompute_h1_pivots(h1, k_h=2)
        prev_daily = _make_daily("2024-01-02", 101.0, 110.0, 100.0, 102.0)

        # Reclaim close (Variant B) on bar 0 -> enters at bar 1 open (101.00), stays between SL and TP until 15:45 ET (min=945).
        bars = (
            _make_bar("2024-01-03", 570, 101.00, 101.20, 99.50, 100.50),  # sweeps 100.0 and closes > 100.0
            _make_bar("2024-01-03", 575, 101.00, 102.00, 100.50, 101.50),  # entry at open=101.00
            _make_bar("2024-01-03", 940, 101.50, 102.20, 101.20, 102.00),
            _make_bar("2024-01-03", 945, 102.01, 102.50, 101.80, 102.40),  # 15:45 ET -> flatten at open=102.01
            _make_bar("2024-01-03", 950, 102.40, 112.00, 102.00, 111.00),
            _make_bar("2024-01-03", 955, 111.00, 112.00, 110.00, 111.50),
        )
        sess = bt.SessionDay(day="2024-01-03", day_idx=1, early_close=False, discontinuous_prev=False, bars=bars)

        tr0, _ = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 2.0, bt.StrategyConfig(variant="B_reclaim", cost_mult=0.0, slippage_bps=0.25))
        tr1, _ = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 2.0, bt.StrategyConfig(variant="B_reclaim", cost_mult=1.0, slippage_bps=0.25))
        tr2, _ = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 2.0, bt.StrategyConfig(variant="B_reclaim", cost_mult=2.0, slippage_bps=0.25))
        assert tr0 and tr1 and tr2
        self.assertEqual(tr1.exit_reason, "eod")
        self.assertEqual(tr1.exit_minute, 945)
        self.assertAlmostEqual(tr1.exit_price, 102.01)
        # Round-trip 1x cost = spread(2.0) + 2*slippage(0.25) = 2.50 bps.
        self.assertAlmostEqual(tr0.cost_bps, 0.0)
        self.assertAlmostEqual(tr1.cost_bps, 2.50)
        self.assertAlmostEqual(tr2.cost_bps, 5.00)
        self.assertAlmostEqual(tr0.net_bps - tr1.net_bps, 2.50, places=6)
        self.assertAlmostEqual(tr1.net_bps - tr2.net_bps, 2.50, places=6)

    def test_variant_c_no_daily_filter_runs_when_bias_neutral(self) -> None:
        mins_h1 = [570, 630, 690, 750, 810]
        lows_h1 = [102.0, 101.0, 100.0, 101.0, 102.0]
        h1 = [_make_h1("2024-01-02", m, l + 0.5, l + 1.0, l, l + 0.8) for m, l in zip(mins_h1, lows_h1)]
        piv_hi, piv_lo = bt.precompute_h1_pivots(h1, k_h=2)
        prev_daily = _make_daily("2024-01-02", 101.0, 106.0, 100.0, 102.0)
        bars = (
            _make_bar("2024-01-03", 570, 101.00, 100.20, 99.50, 100.10),
            _make_bar("2024-01-03", 575, 100.10, 101.50, 100.10, 101.40),
            _make_bar("2024-01-03", 580, 101.40, 102.00, 101.00, 101.90),
            _make_bar("2024-01-03", 585, 101.90, 102.50, 100.90, 102.40),
            _make_bar("2024-01-03", 590, 102.40, 106.50, 102.30, 106.20),
            _make_bar("2024-01-03", 595, 106.20, 106.50, 106.00, 106.10),
        )
        sess = bt.SessionDay(day="2024-01-03", day_idx=1, early_close=False, discontinuous_prev=False, bars=bars)

        # Daily bias = 0: Variant A skips, Variant C takes the long sweep + FVG!
        tr_a, _ = bt.simulate_session("SPY", sess, prev_daily, 0, h1, piv_hi, piv_lo, 1.0, bt.StrategyConfig(variant="A_near"))
        tr_c, _ = bt.simulate_session("SPY", sess, prev_daily, 0, h1, piv_hi, piv_lo, 1.0, bt.StrategyConfig(variant="C_nofilter"))
        self.assertIsNone(tr_a)
        self.assertIsNotNone(tr_c)
        assert tr_c is not None
        self.assertEqual(tr_c.side, 1)

    def test_dsr_monotonic_in_trials_and_safe_on_tiny_samples(self) -> None:
        self.assertEqual(bt.deflated_sharpe_ratio([0.001, -0.001], n_trials=10), 0.0)
        rets = [0.002 if i % 3 != 0 else -0.0015 for i in range(250)]
        dsr_1 = bt.deflated_sharpe_ratio(rets, n_trials=1)
        dsr_10 = bt.deflated_sharpe_ratio(rets, n_trials=10)
        dsr_100 = bt.deflated_sharpe_ratio(rets, n_trials=100)
        self.assertGreater(dsr_1, dsr_10)
        self.assertGreater(dsr_10, dsr_100)
        self.assertTrue(0.0 <= dsr_100 <= 1.0)

    def test_options_twin_respects_2pct_nlv_cap(self) -> None:
        market = Market(
            symbol="SPY",
            dates=("2024-01-02", "2024-01-03"),
            close=(470.0, 472.0),
            iv_index=(14.0, 14.5),
            rate=(0.05, 0.05),
        )
        trade = bt.TradeRecord(
            symbol="SPY", variant="A_near", day="2024-01-03", side=1,
            entry_bar_idx=3, exit_bar_idx=10, entry_minute=585, exit_minute=620,
            entry_ms=float(bt.ms_at("2024-01-03", 585)), exit_ms=float(bt.ms_at("2024-01-03", 625)),
            entry_price=470.0, exit_price=473.0, stop_price=468.5, target_price=473.0,
            exit_reason="tp", gross_bps=63.83, cost_bps=1.5, net_bps=62.33,
            risk_bps=31.91, gross_r=2.0, net_r=1.95, swept_level=469.5, sweep_extreme=468.51,
        )
        for form in ("weekly", "0DTE"):
            res, skipped = bt.evaluate_options_twin([trade], market, form=form, account_nlv=100_000.0)
            self.assertEqual(len(res), 1, f"Expected 1 priced {form} option trade, skipped={skipped}")
            r = res[0]
            self.assertLessEqual(r.contracts * r.max_loss, 2000.0 + 1e-6)
            self.assertGreater(r.entry_fee + r.exit_fee, 0.0)
            self.assertGreater(r.cost_drag_underlying_bps, 0.0)

    def test_bearish_symmetry_and_no_fill_on_fvg_closing_bar(self) -> None:
        # Prior H1 swing high at 105.0 confirmed on 2024-01-02.
        mins_h1 = [570, 630, 690, 750, 810]
        highs_h1 = [103.0, 104.0, 105.0, 104.0, 103.0]
        h1 = [_make_h1("2024-01-02", m, h - 0.8, h, h - 1.0, h - 0.5) for m, h in zip(mins_h1, highs_h1)]
        piv_hi, piv_lo = bt.precompute_h1_pivots(h1, k_h=2)
        prev_daily = _make_daily("2024-01-02", 104.0, 105.0, 98.0, 103.0)

        # Bearish daily bias (-1): opens 104.0 (< 105.0), sweeps 105.50 on bar 0,
        # forms bearish FVG on bars 0,1,2: bar 0 low=104.80, bar 2 high=104.00 -> FVG [104.00, 104.80],
        # short near-edge limit = 104.00 (trade-through requires high >= 104.01 on bar j >= 3).
        # Bar 2 itself touches 104.00, MUST NOT fill on bar 2! Bar 3 rallies to 104.20 -> fills short at 104.00.
        # Bar 4 drops to PDL=98.0 -> TP exit!
        bars = (
            _make_bar("2024-01-03", 570, 104.00, 105.50, 104.80, 104.90),  # sweep high = 105.50
            _make_bar("2024-01-03", 575, 104.90, 104.90, 103.80, 103.90),
            _make_bar("2024-01-03", 580, 103.90, 104.00, 103.20, 103.30),  # bearish FVG closes at bar 2
            _make_bar("2024-01-03", 585, 103.30, 104.20, 103.20, 103.50),  # fills short at 104.00 on bar 3
            _make_bar("2024-01-03", 590, 103.50, 103.60, 97.80, 98.20),    # hits PDL=98.0 on bar 4
            _make_bar("2024-01-03", 595, 98.20, 98.50, 97.90, 98.10),
        )
        sess = bt.SessionDay(day="2024-01-03", day_idx=1, early_close=False, discontinuous_prev=False, bars=bars)
        tr, _ = bt.simulate_session("SPY", sess, prev_daily, -1, h1, piv_hi, piv_lo, 1.0, bt.StrategyConfig(variant="A_near", cost_mult=1.0, slippage_bps=0.25))
        self.assertIsNotNone(tr)
        assert tr is not None
        self.assertEqual(tr.side, -1)
        self.assertEqual(tr.entry_bar_idx, 3)
        self.assertEqual(tr.exit_bar_idx, 4)
        self.assertEqual(tr.exit_reason, "tp")
        self.assertAlmostEqual(tr.entry_price, 104.00)
        self.assertAlmostEqual(tr.exit_price, 98.00)
        self.assertGreater(tr.net_bps, 500.0)

    def test_early_close_flatten_and_d_delay_shift(self) -> None:
        mins_h1 = [570, 630, 690, 750, 810]
        lows_h1 = [102.0, 101.0, 100.0, 101.0, 102.0]
        h1 = [_make_h1("2024-07-02", m, l + 0.5, l + 1.0, l, l + 0.8) for m, l in zip(mins_h1, lows_h1)]
        piv_hi, piv_lo = bt.precompute_h1_pivots(h1, k_h=2)
        prev_daily = _make_daily("2024-07-02", 101.0, 110.0, 100.0, 102.0)

        # July 3 early close: flatten at 12:45 ET (minute 765).
        bars = (
            _make_bar("2024-07-03", 570, 101.00, 101.20, 99.50, 100.50),  # reclaim close on bar 0
            _make_bar("2024-07-03", 575, 100.80, 101.30, 100.40, 101.10),  # B_reclaim enters here (bar 1)
            _make_bar("2024-07-03", 580, 101.20, 101.50, 101.00, 101.40),  # D_delay enters here (bar 2)
            _make_bar("2024-07-03", 760, 101.40, 101.80, 101.20, 101.60),
            _make_bar("2024-07-03", 765, 101.70, 102.00, 101.50, 101.90),  # 12:45 ET flatten at open=101.70
            _make_bar("2024-07-03", 770, 101.90, 103.00, 101.80, 102.50),
        )
        sess = bt.SessionDay(day="2024-07-03", day_idx=1, early_close=True, discontinuous_prev=False, bars=bars)
        tr_b, _ = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 0.0, bt.StrategyConfig(variant="B_reclaim", cost_mult=0.0))
        tr_d, _ = bt.simulate_session("SPY", sess, prev_daily, 1, h1, piv_hi, piv_lo, 0.0, bt.StrategyConfig(variant="D_delay", cost_mult=0.0))
        assert tr_b and tr_d
        self.assertEqual(tr_b.entry_bar_idx, 1)
        self.assertEqual(tr_d.entry_bar_idx, 2)
        self.assertEqual(tr_b.exit_reason, "eod")
        self.assertEqual(tr_b.exit_minute, 765)
        self.assertAlmostEqual(tr_b.exit_price, 101.70)

    def test_pooled_drawdown_is_chronological_and_basket_scaled(self) -> None:
        def _tr(sym: str, day: str, net_bps: float) -> bt.TradeRecord:
            return bt.TradeRecord(
                symbol=sym, variant="A_near", day=day, side=1,
                entry_bar_idx=1, exit_bar_idx=2, entry_minute=575, exit_minute=580,
                entry_ms=float(bt.ms_at(day, 575)), exit_ms=float(bt.ms_at(day, 580)),
                entry_price=100.0, exit_price=100.0 * (1.0 + net_bps / bt.BPS),
                stop_price=99.0, target_price=102.0, exit_reason="eod",
                gross_bps=net_bps, cost_bps=0.0, net_bps=net_bps, risk_bps=100.0,
                gross_r=net_bps / 100.0, net_r=net_bps / 100.0, swept_level=99.5, sweep_extreme=99.0,
            )

        # Symbol-concatenated (unsorted) order: SPY loses -100 on day 1 & -100 on day 2,
        # while QQQ wins +100 on day 1 & +100 on day 2.
        # Chronologically they cancel each day (0 -> -100 -> 0 -> -100 -> 0 => max DD = 100 unscaled, 50 at 0.5 basket_scale),
        # whereas unsorted concatenation would falsely report max DD = 200!
        unsorted_trades = [
            _tr("SPY", "2024-01-02", -100.0),
            _tr("SPY", "2024-01-03", -100.0),
            _tr("QQQ", "2024-01-02", +100.0),
            _tr("QQQ", "2024-01-03", +100.0),
        ]
        days = ["2024-01-02", "2024-01-03"]
        m_unscaled = bt.compute_metrics(unsorted_trades, days, n_trials=1, basket_scale=1.0)
        m_scaled = bt.compute_metrics(unsorted_trades, days, n_trials=1, basket_scale=0.5)
        self.assertAlmostEqual(m_unscaled["max_dd_bps"], 100.0, places=4)
        self.assertAlmostEqual(m_scaled["max_dd_bps"], 50.0, places=4)


if __name__ == "__main__":
    unittest.main()
