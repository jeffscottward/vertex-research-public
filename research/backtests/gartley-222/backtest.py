"""Causal historical backtest of the H.M. Gartley 222 pattern (IG reel Deg-6emjIAF).

Evaluates H.M. Gartley's Profits in the Stock Market (1935, page 222, Figure 27) and
Dr. David Paul's description ("a thrust up the page and then a three-wave pullback",
compared to Richard Wyckoff's spring/upthrust) across Vertex's Core 7 ETFs
(SPY, QQQ, DIA, IWM, GLD, SLV, USO) on real IBKR 5-minute RTH TRADES bars resampled
causally into Daily (1D) and Hourly (H1) bars (2004-2026) with measured IBKR BID_ASK
spread costs.

Strategy arms:
- Variant A (Gartley 222 Continuation): causal impulse thrust X->A followed by a
  3-wave corrective pullback A->B->C->D staying inside X->A (Long and symmetric Short).
- Variant B (Figure 27 Reversal): prior trend A->B, sharp initial break B->C, and a
  3-wave secondary counter-trend rally/pullback r1->r2->r3 failing before B, with stop
  beyond B (exact "SELL SHORT" / "PLACE STOPS" graphic from reel frames 19 & 31, plus
  symmetric bullish reversal mirror).
- Variant C1 (1-Wave Pullback Ablation): same causal impulse X->A and retracement band
  entering on single-wave pivot B (tests whether the 3-wave ABC filter adds edge).
- Variant C2 (Wyckoff Spring/Upthrust Ablation): causal sweep beyond a confirmed swing
  level followed by a reclaim close back inside within 1-3 bars.

Research only: places no orders, writes nothing to PostgreSQL, and grants no trading
or deployment authority.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from datetime import date
from pathlib import Path
from typing import Any, Literal

REPO_ROOT = Path(__file__).resolve().parents[3]
RESEARCH_DIR = REPO_ROOT / "services" / "research"
if str(RESEARCH_DIR) not in sys.path:
    sys.path.insert(0, str(RESEARCH_DIR))

from strategies.gann_bar_extremes.data import CORE7_MARKETS  # noqa: E402
from strategies.gann_bar_extremes.metrics import (  # noqa: E402
    TRADING_DAYS_PER_YEAR,
    deflated_sharpe,
)
from strategies.gann_bar_extremes.options_twin import (  # noqa: E402
    CONTRACT_MULTIPLIER,
    DEFAULT_MAX_LOSS_PCT,
    IBKR_COMMISSION_PER_CONTRACT,
    LOSER_CLOSE_DTE_TRADING_DAYS,
    bs_price,
    skew_iv,
)
from strategies.imom.data import (  # noqa: E402
    ETF_TWINS,
    IBKR,
    IBKR_SLIPPAGE_BPS,
    SessionBars,
    ibkr_spread,
    load_bars,
    local_times,
)
from strategies.qc_ports.data import Market, load_market  # noqa: E402

OPEN_MINUTE = 9 * 60 + 30
BAR_MS = 5 * 60_000
OPTION_HALF_SPREAD_USD: dict[str, float] = {m.etf: m.option_half_spread_usd for m in CORE7_MARKETS}
TICK_SIZE = 0.01
IS_END_DAY = "2016-12-31"
OOS_START_DAY = "2017-01-01"
RECENT_HOLDOUT_START = "2024-01-01"
WF_FIRST_OOS_YEAR = 2009
WF_LAST_OOS_YEAR = 2026

VariantKind = Literal[
    "A_gartley_cont",
    "A_gartley_strict",
    "B_fig27_rev",
    "C1_one_wave",
    "C2_wyckoff",
]
PivotMode = Literal["fractal", "atr"]
StopMode = Literal["origin", "pivot_d"]
TargetMode = Literal["structure", "fixed_2r", "fixed_3r"]
DirectionFilter = Literal["both", "long", "short"]


@dataclass(frozen=True)
class OHLCBar:
    """One strictly ordered OHLC bar (Daily or RTH-anchored H1)."""

    idx: int
    day: str
    start_minute: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    discontinuous_prev: bool = False


@dataclass(frozen=True)
class Pivot:
    """Strictly causal swing extreme recorded at its confirmation bar."""

    idx: int
    confirm_idx: int
    price: float
    kind: Literal["high", "low"]


@dataclass(frozen=True)
class Signal:
    """Causal trade setup emitted strictly on `confirm_idx`."""

    variant: VariantKind
    side: int  # +1 long, -1 short
    confirm_idx: int
    entry_idx: int
    pivot_idx: int
    stop_price: float
    target_structure: float
    atr_at_confirm: float
    retrace_ratio: float
    symmetry_ratio: float
    label: str


@dataclass(frozen=True)
class StrategyConfig:
    """Pre-registered strategy configuration."""

    variant: VariantKind = "A_gartley_cont"
    timeframe: Literal["1D", "H1"] = "1D"
    pivot_mode: PivotMode = "fractal"
    pivot_k: int = 3
    atr_rev_mult: float = 1.5
    atr_period: int = 14
    min_thrust_atr: float = 2.0
    ret_min: float = 0.382
    ret_max: float = 0.85
    strict_harmonic: bool = False
    stop_mode: StopMode = "origin"
    stop_atr_buf: float = 0.10
    target_mode: TargetMode = "fixed_2r"
    max_hold_bars: int = 40
    extra_lag: int = 0
    direction: DirectionFilter = "both"
    cost_mult: float = 1.0
    slippage_bps: float = IBKR_SLIPPAGE_BPS
    wyckoff_max_reclaim_bars: int = 3
    wyckoff_max_overshoot_atr: float = 1.5


@dataclass(frozen=True)
class TradeRecord:
    """Completed trade with full causality audit timestamps and net returns."""

    symbol: str
    timeframe: str
    variant: str
    side: int
    confirm_idx: int
    entry_idx: int
    exit_idx: int
    confirm_day: str
    entry_day: str
    exit_day: str
    bars_held: int
    entry_price: float
    exit_price: float
    stop_price: float
    target_price: float
    exit_reason: str
    gross_bps: float
    cost_bps: float
    net_bps: float
    risk_bps: float
    gross_r: float
    net_r: float
    retrace_ratio: float
    symmetry_ratio: float


@dataclass(frozen=True)
class OptionTradeResult:
    """Modeled defined-risk options-twin outcome under standing owner rules."""

    symbol: str
    structure: Literal["debit_spread", "long_option"]
    exit_policy: Literal["signal_exit", "hold_winner_to_expiry"]
    side: int
    entry_day: str
    exit_day: str
    dte_entry: int
    dte_exit: int
    long_strike: float
    short_strike: float | None
    entry_debit: float
    exit_value: float
    entry_cost_usd: float
    exit_cost_usd: float
    contracts: int
    skipped_max_loss_cap: bool
    pnl_dollars: float
    nlv_return_bps: float
    risk_return_r: float
    friction_pct_of_debit: float
    exit_reason: str


def build_daily_and_h1_bars(bars: SessionBars) -> tuple[list[OHLCBar], list[OHLCBar]]:
    """Resample IBKR 5-minute RTH bars causally into Daily and RTH-anchored H1 bars."""
    times = local_times(bars.t)
    by_day: dict[str, list[tuple[float, int, float, float, float, float, float]]] = defaultdict(list)
    for (day, minute), t, o, h, lo, c, v in zip(
        times, bars.t, bars.o, bars.h, bars.l, bars.c, bars.v, strict=True
    ):
        if o <= 0 or h <= 0 or lo <= 0 or c <= 0 or h < lo:
            continue
        by_day[day].append((float(t), int(minute), float(o), float(h), float(lo), float(c), float(v)))

    daily: list[OHLCBar] = []
    h1: list[OHLCBar] = []
    prev_day_obj: date | None = None
    prev_close: float | None = None

    for day in sorted(by_day):
        chunk = sorted(by_day[day], key=lambda x: x[0])
        d_obj = date.fromisoformat(day)
        d_open = chunk[0][2]
        d_high = max(x[3] for x in chunk)
        d_low = min(x[4] for x in chunk)
        d_close = chunk[-1][5]
        d_vol = sum(x[6] for x in chunk)
        discontinuous = False
        if prev_day_obj is not None and prev_close is not None and prev_close > 0:
            if (d_obj - prev_day_obj).days > 10 or abs(d_open / prev_close - 1.0) > 0.25:
                discontinuous = True
        prev_day_obj = d_obj
        prev_close = d_close

        daily.append(
            OHLCBar(
                idx=len(daily),
                day=day,
                start_minute=OPEN_MINUTE,
                open=d_open,
                high=d_high,
                low=d_low,
                close=d_close,
                volume=d_vol,
                discontinuous_prev=discontinuous,
            )
        )

        # RTH-anchored hourly buckets: 09:30-10:30, 10:30-11:30, ..., 15:30-16:00.
        buckets: dict[int, list[tuple[float, int, float, float, float, float, float]]] = defaultdict(list)
        for row in chunk:
            minute = row[1]
            if minute < OPEN_MINUTE:
                continue
            b_idx = (minute - OPEN_MINUTE) // 60
            buckets[OPEN_MINUTE + b_idx * 60].append(row)

        first_h1_of_day = True
        for start_min in sorted(buckets):
            rows = buckets[start_min]
            h1.append(
                OHLCBar(
                    idx=len(h1),
                    day=day,
                    start_minute=start_min,
                    open=rows[0][2],
                    high=max(x[3] for x in rows),
                    low=min(x[4] for x in rows),
                    close=rows[-1][5],
                    volume=sum(x[6] for x in rows),
                    discontinuous_prev=discontinuous and first_h1_of_day,
                )
            )
            first_h1_of_day = False

    return daily, h1


def compute_causal_atr(bars: Sequence[OHLCBar], period: int = 14) -> list[float]:
    """Compute strictly causal Wilder-style ATR(period) at each bar close.

    Resets on split/gap discontinuities (`discontinuous_prev=True`) so pre-split ranges
    never contaminate post-split volatility.
    """
    n = len(bars)
    if period < 1:
        raise ValueError("period must be >= 1")
    out: list[float] = []
    atr = 0.0
    seg_len = 0
    prev_close: float | None = None
    for i in range(n):
        b = bars[i]
        if b.discontinuous_prev or prev_close is None:
            tr = b.high - b.low
            atr = tr
            seg_len = 1
        else:
            tr = max(b.high - b.low, abs(b.high - prev_close), abs(b.low - prev_close))
            seg_len += 1
            if seg_len <= period:
                atr = ((seg_len - 1) * atr + tr) / seg_len
            else:
                atr = ((period - 1) * atr + tr) / period
        out.append(max(atr, TICK_SIZE))
        prev_close = b.close
    return out


class CausalPivotStream:
    """Online bar-by-bar causal pivot detector with guaranteed prefix invariance.

    Every emitted pivot at step `t` depends strictly on `bars[0..t]`. No future bar is
    ever accessed and no previously emitted pivot is ever repainted.
    """

    def __init__(
        self,
        mode: PivotMode = "fractal",
        k: int = 3,
        atr_rev_mult: float = 1.5,
    ) -> None:
        if k < 1:
            raise ValueError("fractal lag k must be >= 1")
        if atr_rev_mult <= 0:
            raise ValueError("atr_rev_mult must be > 0")
        self.mode = mode
        self.k = k
        self.atr_rev_mult = atr_rev_mult
        self.bars: list[OHLCBar] = []
        self.seg_start: int = 0
        self.alternating: list[Pivot] = []
        # ATR-zigzag internal state
        self._zz_dir: int = 0  # +1 seeking high, -1 seeking low, 0 uninitialized
        self._zz_ext_idx: int = 0
        self._zz_ext_price: float = 0.0

    def _accept_pivot(self, piv: Pivot) -> bool:
        """Append to alternating pivot sequence without repainting older legs.

        Returns True when the sequence changed (a new confirmed extreme was recorded).
        """
        if not self.alternating:
            self.alternating.append(piv)
            return True
        last = self.alternating[-1]
        if last.kind != piv.kind:
            self.alternating.append(piv)
            return True
        # Same polarity: keep the deeper extreme while preserving strict chronology.
        if piv.kind == "high" and piv.price > last.price:
            self.alternating[-1] = piv
            return True
        if piv.kind == "low" and piv.price < last.price:
            self.alternating[-1] = piv
            return True
        return False

    def feed(self, bar: OHLCBar, atr_t: float) -> list[Pivot]:
        """Process bar `t` and return any newly confirmed alternating pivots at `t`."""
        t = len(self.bars)
        self.bars.append(bar)
        if bar.discontinuous_prev:
            self.seg_start = t
            self.alternating.clear()
            self._zz_dir = 0
            self._zz_ext_idx = t
            self._zz_ext_price = bar.close
            return []

        emitted: list[Pivot] = []
        if self.mode == "fractal":
            k = self.k
            p = t - k
            if p - k < self.seg_start:
                return []
            center = self.bars[p]
            left = self.bars[p - k : p]
            right = self.bars[p + 1 : t + 1]
            is_hi = all(center.high >= x.high for x in left) and all(center.high > x.high for x in right)
            is_lo = all(center.low <= x.low for x in left) and all(center.low < x.low for x in right)
            # If a single wide outside bar qualifies as both, skip to avoid ambiguous polarity.
            if is_hi and not is_lo:
                piv = Pivot(idx=p, confirm_idx=t, price=center.high, kind="high")
                if self._accept_pivot(piv):
                    emitted.append(piv)
            elif is_lo and not is_hi:
                piv = Pivot(idx=p, confirm_idx=t, price=center.low, kind="low")
                if self._accept_pivot(piv):
                    emitted.append(piv)
            return emitted

        # Causal ATR-reversal zigzag: confirms extreme only after reversal >= m * atr_t.
        thresh = self.atr_rev_mult * atr_t
        if self._zz_dir == 0:
            if t == self.seg_start:
                self._zz_ext_idx = t
                self._zz_ext_price = bar.close
                return []
            if bar.high - self._zz_ext_price >= thresh:
                self._zz_dir = 1
                self._zz_ext_idx = t
                self._zz_ext_price = bar.high
            elif self._zz_ext_price - bar.low >= thresh:
                self._zz_dir = -1
                self._zz_ext_idx = t
                self._zz_ext_price = bar.low
            return []

        if self._zz_dir == 1:
            if bar.high > self._zz_ext_price:
                self._zz_ext_idx = t
                self._zz_ext_price = bar.high
            elif self._zz_ext_price - bar.low >= thresh:
                piv = Pivot(idx=self._zz_ext_idx, confirm_idx=t, price=self._zz_ext_price, kind="high")
                if self._accept_pivot(piv):
                    emitted.append(piv)
                self._zz_dir = -1
                self._zz_ext_idx = t
                self._zz_ext_price = bar.low
        else:
            if bar.low < self._zz_ext_price:
                self._zz_ext_idx = t
                self._zz_ext_price = bar.low
            elif bar.high - self._zz_ext_price >= thresh:
                piv = Pivot(idx=self._zz_ext_idx, confirm_idx=t, price=self._zz_ext_price, kind="low")
                if self._accept_pivot(piv):
                    emitted.append(piv)
                self._zz_dir = 1
                self._zz_ext_idx = t
                self._zz_ext_price = bar.high
        return emitted


def _check_gartley_continuation(
    pivots: Sequence[Pivot],
    t: int,
    atr_t: float,
    cfg: StrategyConfig,
) -> Signal | None:
    """Check Variant A: impulse thrust X->A followed by 3-wave pullback A->B->C->D."""
    if len(pivots) < 5:
        return None
    x_p, a_p, b_p, c_p, d_p = pivots[-5:]
    if d_p.confirm_idx != t:
        return None

    # Bullish Gartley 222 continuation: X(low) -> A(high) -> B(low) -> C(high) -> D(low)
    if (
        x_p.kind == "low"
        and a_p.kind == "high"
        and b_p.kind == "low"
        and c_p.kind == "high"
        and d_p.kind == "low"
        and cfg.direction in ("both", "long")
    ):
        xa = a_p.price - x_p.price
        if xa < cfg.min_thrust_atr * atr_t:
            return None
        if not (x_p.price < b_p.price < a_p.price):
            return None
        if not (b_p.price < c_p.price < a_p.price):
            return None
        if not (x_p.price < d_p.price < b_p.price):
            return None
        ab = a_p.price - b_p.price
        bc = c_p.price - b_p.price
        cd = c_p.price - d_p.price
        ab_ret = ab / xa
        bc_ret = bc / ab if ab > 0 else 0.0
        d_ret = (a_p.price - d_p.price) / xa
        sym = cd / ab if ab > 0 else 0.0
        if not (0.20 <= ab_ret <= 0.786 and 0.236 <= bc_ret <= 0.90):
            return None
        if not (cfg.ret_min <= d_ret <= cfg.ret_max):
            return None
        if cfg.strict_harmonic:
            t_ab = max(1, b_p.idx - a_p.idx)
            t_cd = max(1, d_p.idx - c_p.idx)
            time_ratio = t_cd / t_ab
            if not (0.382 <= ab_ret <= 0.786 and 0.50 <= d_ret <= 0.786 and 0.786 <= sym <= 1.272 and 0.5 <= time_ratio <= 2.0):
                return None
        stop_price = (
            x_p.price - cfg.stop_atr_buf * atr_t
            if cfg.stop_mode == "origin"
            else d_p.price - 0.25 * atr_t
        )
        return Signal(
            variant=cfg.variant,
            side=1,
            confirm_idx=t,
            entry_idx=t + 1 + cfg.extra_lag,
            pivot_idx=d_p.idx,
            stop_price=stop_price,
            target_structure=a_p.price,
            atr_at_confirm=atr_t,
            retrace_ratio=d_ret,
            symmetry_ratio=sym,
            label="gartley222_cont_long",
        )

    # Bearish Gartley 222 continuation: X(high) -> A(low) -> B(high) -> C(low) -> D(high)
    if (
        x_p.kind == "high"
        and a_p.kind == "low"
        and b_p.kind == "high"
        and c_p.kind == "low"
        and d_p.kind == "high"
        and cfg.direction in ("both", "short")
    ):
        xa = x_p.price - a_p.price
        if xa < cfg.min_thrust_atr * atr_t:
            return None
        if not (a_p.price < b_p.price < x_p.price):
            return None
        if not (a_p.price < c_p.price < b_p.price):
            return None
        if not (b_p.price < d_p.price < x_p.price):
            return None
        ab = b_p.price - a_p.price
        bc = b_p.price - c_p.price
        cd = d_p.price - c_p.price
        ab_ret = ab / xa
        bc_ret = bc / ab if ab > 0 else 0.0
        d_ret = (d_p.price - a_p.price) / xa
        sym = cd / ab if ab > 0 else 0.0
        if not (0.20 <= ab_ret <= 0.786 and 0.236 <= bc_ret <= 0.90):
            return None
        if not (cfg.ret_min <= d_ret <= cfg.ret_max):
            return None
        if cfg.strict_harmonic:
            t_ab = max(1, b_p.idx - a_p.idx)
            t_cd = max(1, d_p.idx - c_p.idx)
            time_ratio = t_cd / t_ab
            if not (0.382 <= ab_ret <= 0.786 and 0.50 <= d_ret <= 0.786 and 0.786 <= sym <= 1.272 and 0.5 <= time_ratio <= 2.0):
                return None
        stop_price = (
            x_p.price + cfg.stop_atr_buf * atr_t
            if cfg.stop_mode == "origin"
            else d_p.price + 0.25 * atr_t
        )
        return Signal(
            variant=cfg.variant,
            side=-1,
            confirm_idx=t,
            entry_idx=t + 1 + cfg.extra_lag,
            pivot_idx=d_p.idx,
            stop_price=stop_price,
            target_structure=a_p.price,
            atr_at_confirm=atr_t,
            retrace_ratio=d_ret,
            symmetry_ratio=sym,
            label="gartley222_cont_short",
        )
    return None


def _check_fig27_reversal(
    pivots: Sequence[Pivot],
    t: int,
    atr_t: float,
    cfg: StrategyConfig,
) -> Signal | None:
    """Check Variant B: Gartley Figure 27 reversal (A->B trend, B->C break, 3-wave r1->r2->r3)."""
    if len(pivots) < 6:
        return None
    a_p, b_p, c_p, r1, r2, r3 = pivots[-6:]
    if r3.confirm_idx != t:
        return None

    # Classic Figure 27 Bearish Reversal ("SELL SHORT" in frame_19 & frame_31):
    # A(low) -> B(high) -> C(low) -> r1(high) -> r2(low) -> r3(high) < B
    if (
        a_p.kind == "low"
        and b_p.kind == "high"
        and c_p.kind == "low"
        and r1.kind == "high"
        and r2.kind == "low"
        and r3.kind == "high"
        and cfg.direction in ("both", "short")
    ):
        ab = b_p.price - a_p.price
        bc = b_p.price - c_p.price
        if ab < cfg.min_thrust_atr * atr_t or bc < 1.0 * atr_t or (bc / ab) < 0.20:
            return None
        if not (c_p.price < r1.price < b_p.price):
            return None
        if not (c_p.price < r2.price < r1.price):
            return None
        if not (r1.price < r3.price < b_p.price):
            return None
        ret = (r3.price - c_p.price) / bc
        if not (0.382 <= ret <= 0.886):
            return None
        sym = (r3.price - r2.price) / max(r1.price - c_p.price, TICK_SIZE)
        stop_price = b_p.price + cfg.stop_atr_buf * atr_t
        return Signal(
            variant=cfg.variant,
            side=-1,
            confirm_idx=t,
            entry_idx=t + 1 + cfg.extra_lag,
            pivot_idx=r3.idx,
            stop_price=stop_price,
            target_structure=c_p.price,
            atr_at_confirm=atr_t,
            retrace_ratio=ret,
            symmetry_ratio=sym,
            label="fig27_rev_short",
        )

    # Symmetric Figure 27 Bullish Reversal Mirror:
    # A(high) -> B(low) -> C(high) -> r1(low) -> r2(high) -> r3(low) > B
    if (
        a_p.kind == "high"
        and b_p.kind == "low"
        and c_p.kind == "high"
        and r1.kind == "low"
        and r2.kind == "high"
        and r3.kind == "low"
        and cfg.direction in ("both", "long")
    ):
        ab = a_p.price - b_p.price
        bc = c_p.price - b_p.price
        if ab < cfg.min_thrust_atr * atr_t or bc < 1.0 * atr_t or (bc / ab) < 0.20:
            return None
        if not (b_p.price < r1.price < c_p.price):
            return None
        if not (r1.price < r2.price < c_p.price):
            return None
        if not (b_p.price < r3.price < r1.price):
            return None
        ret = (c_p.price - r3.price) / bc
        if not (0.382 <= ret <= 0.886):
            return None
        sym = (r2.price - r3.price) / max(c_p.price - r1.price, TICK_SIZE)
        stop_price = b_p.price - cfg.stop_atr_buf * atr_t
        return Signal(
            variant=cfg.variant,
            side=1,
            confirm_idx=t,
            entry_idx=t + 1 + cfg.extra_lag,
            pivot_idx=r3.idx,
            stop_price=stop_price,
            target_structure=c_p.price,
            atr_at_confirm=atr_t,
            retrace_ratio=ret,
            symmetry_ratio=sym,
            label="fig27_rev_long",
        )
    return None


def _check_one_wave_pullback(
    pivots: Sequence[Pivot],
    t: int,
    atr_t: float,
    cfg: StrategyConfig,
) -> Signal | None:
    """Variant C1 ablation: single-wave pullback X->A->B (no 3-wave ABC required)."""
    if len(pivots) < 3:
        return None
    x_p, a_p, b_p = pivots[-3:]
    if b_p.confirm_idx != t:
        return None

    if x_p.kind == "low" and a_p.kind == "high" and b_p.kind == "low" and cfg.direction in ("both", "long"):
        xa = a_p.price - x_p.price
        if xa < cfg.min_thrust_atr * atr_t:
            return None
        if not (x_p.price < b_p.price < a_p.price):
            return None
        ret = (a_p.price - b_p.price) / xa
        if not (cfg.ret_min <= ret <= cfg.ret_max):
            return None
        stop_price = (
            x_p.price - cfg.stop_atr_buf * atr_t
            if cfg.stop_mode == "origin"
            else b_p.price - 0.25 * atr_t
        )
        return Signal(
            variant="C1_one_wave",
            side=1,
            confirm_idx=t,
            entry_idx=t + 1 + cfg.extra_lag,
            pivot_idx=b_p.idx,
            stop_price=stop_price,
            target_structure=a_p.price,
            atr_at_confirm=atr_t,
            retrace_ratio=ret,
            symmetry_ratio=1.0,
            label="one_wave_long",
        )

    if x_p.kind == "high" and a_p.kind == "low" and b_p.kind == "high" and cfg.direction in ("both", "short"):
        xa = x_p.price - a_p.price
        if xa < cfg.min_thrust_atr * atr_t:
            return None
        if not (a_p.price < b_p.price < x_p.price):
            return None
        ret = (b_p.price - a_p.price) / xa
        if not (cfg.ret_min <= ret <= cfg.ret_max):
            return None
        stop_price = (
            x_p.price + cfg.stop_atr_buf * atr_t
            if cfg.stop_mode == "origin"
            else b_p.price + 0.25 * atr_t
        )
        return Signal(
            variant="C1_one_wave",
            side=-1,
            confirm_idx=t,
            entry_idx=t + 1 + cfg.extra_lag,
            pivot_idx=b_p.idx,
            stop_price=stop_price,
            target_structure=a_p.price,
            atr_at_confirm=atr_t,
            retrace_ratio=ret,
            symmetry_ratio=1.0,
            label="one_wave_short",
        )
    return None


def detect_signals(bars: Sequence[OHLCBar], cfg: StrategyConfig) -> list[Signal]:
    """Generate strictly causal signals online, bar by bar (zero look-ahead)."""
    atrs = compute_causal_atr(bars, cfg.atr_period)
    stream = CausalPivotStream(
        mode=cfg.pivot_mode,
        k=cfg.pivot_k,
        atr_rev_mult=cfg.atr_rev_mult,
    )
    signals: list[Signal] = []

    # State for Variant C2 Wyckoff spring/upthrust (tracks latest confirmed swing levels).
    latest_hi: Pivot | None = None
    latest_lo: Pivot | None = None
    consumed_hi_idx: int = -1
    consumed_lo_idx: int = -1
    seg_start = 0

    for t, bar in enumerate(bars):
        atr_t = atrs[t]
        if bar.discontinuous_prev:
            seg_start = t
            latest_hi = None
            latest_lo = None
            consumed_hi_idx = -1
            consumed_lo_idx = -1

        if cfg.variant == "C2_wyckoff":
            # Evaluate sweep/reclaim against strictly prior confirmed levels BEFORE feeding bar t.
            max_w = cfg.wyckoff_max_reclaim_bars
            # Upthrust (short): swept above latest_hi within [t-max_w+1 .. t] and bar t closes below.
            if (
                latest_hi is not None
                and latest_hi.idx != consumed_hi_idx
                and latest_hi.confirm_idx < t
                and cfg.direction in ("both", "short")
            ):
                win_start = max(seg_start, latest_hi.confirm_idx + 1, t - max_w + 1)
                sweep_high = max(bars[j].high for j in range(win_start, t + 1))
                overshoot = sweep_high - latest_hi.price
                if (
                    overshoot > 0.0
                    and overshoot <= cfg.wyckoff_max_overshoot_atr * atr_t
                    and bar.close < latest_hi.price
                ):
                    target = latest_lo.price if (latest_lo is not None and latest_lo.price < bar.close) else bar.close - 2.0 * atr_t
                    signals.append(
                        Signal(
                            variant="C2_wyckoff",
                            side=-1,
                            confirm_idx=t,
                            entry_idx=t + 1 + cfg.extra_lag,
                            pivot_idx=latest_hi.idx,
                            stop_price=sweep_high + cfg.stop_atr_buf * atr_t,
                            target_structure=target,
                            atr_at_confirm=atr_t,
                            retrace_ratio=overshoot / atr_t,
                            symmetry_ratio=1.0,
                            label="wyckoff_upthrust_short",
                        )
                    )
                    consumed_hi_idx = latest_hi.idx

            # Spring (long): swept below latest_lo within [t-max_w+1 .. t] and bar t closes above.
            if (
                latest_lo is not None
                and latest_lo.idx != consumed_lo_idx
                and latest_lo.confirm_idx < t
                and cfg.direction in ("both", "long")
            ):
                win_start = max(seg_start, latest_lo.confirm_idx + 1, t - max_w + 1)
                sweep_low = min(bars[j].low for j in range(win_start, t + 1))
                overshoot = latest_lo.price - sweep_low
                if (
                    overshoot > 0.0
                    and overshoot <= cfg.wyckoff_max_overshoot_atr * atr_t
                    and bar.close > latest_lo.price
                ):
                    target = latest_hi.price if (latest_hi is not None and latest_hi.price > bar.close) else bar.close + 2.0 * atr_t
                    signals.append(
                        Signal(
                            variant="C2_wyckoff",
                            side=1,
                            confirm_idx=t,
                            entry_idx=t + 1 + cfg.extra_lag,
                            pivot_idx=latest_lo.idx,
                            stop_price=sweep_low - cfg.stop_atr_buf * atr_t,
                            target_structure=target,
                            atr_at_confirm=atr_t,
                            retrace_ratio=overshoot / atr_t,
                            symmetry_ratio=1.0,
                            label="wyckoff_spring_long",
                        )
                    )
                    consumed_lo_idx = latest_lo.idx

            newly = stream.feed(bar, atr_t)
            for p in newly:
                if p.kind == "high":
                    latest_hi = p
                else:
                    latest_lo = p
            continue

        newly = stream.feed(bar, atr_t)
        if not newly:
            continue

        sig: Signal | None = None
        if cfg.variant in ("A_gartley_cont", "A_gartley_strict"):
            eff_cfg = (
                StrategyConfig(**{**asdict(cfg), "strict_harmonic": True})
                if cfg.variant == "A_gartley_strict" and not cfg.strict_harmonic
                else cfg
            )
            sig = _check_gartley_continuation(stream.alternating, t, atr_t, eff_cfg)
        elif cfg.variant == "B_fig27_rev":
            sig = _check_fig27_reversal(stream.alternating, t, atr_t, cfg)
        elif cfg.variant == "C1_one_wave":
            sig = _check_one_wave_pullback(stream.alternating, t, atr_t, cfg)
        if sig is not None:
            signals.append(sig)

    return signals


def simulate_trades(
    symbol: str,
    bars: Sequence[OHLCBar],
    signals: Sequence[Signal],
    spread_bps: float,
    cfg: StrategyConfig,
) -> list[TradeRecord]:
    """Execute signals strictly causally with conservative stop-before-target intrabar fills."""
    n = len(bars)
    cost_bps = cfg.cost_mult * (spread_bps + 2.0 * cfg.slippage_bps)
    trades: list[TradeRecord] = []
    busy_until_idx = -1

    for sig in signals:
        e_idx = sig.entry_idx
        if e_idx <= busy_until_idx or e_idx >= n:
            continue
        # Ensure no split discontinuity occurred between confirmation bar and entry bar.
        if any(bars[j].discontinuous_prev for j in range(sig.confirm_idx + 1, e_idx + 1)):
            continue
        entry_bar = bars[e_idx]
        entry_price = entry_bar.open
        if entry_price <= 0:
            continue

        stop_price = sig.stop_price
        if sig.side == 1:
            risk = entry_price - stop_price
        else:
            risk = stop_price - entry_price
        # Skip if entry already gapped past stop or risk is degenerate.
        if risk <= max(TICK_SIZE, 0.0005 * entry_price):
            continue

        if cfg.target_mode == "structure":
            target_price = sig.target_structure
            reward = (target_price - entry_price) if sig.side == 1 else (entry_price - target_price)
            if reward <= 0.25 * risk:
                continue
        elif cfg.target_mode == "fixed_2r":
            target_price = entry_price + 2.0 * risk if sig.side == 1 else entry_price - 2.0 * risk
        else:  # fixed_3r
            target_price = entry_price + 3.0 * risk if sig.side == 1 else entry_price - 3.0 * risk

        max_exit_idx = min(n - 1, e_idx + cfg.max_hold_bars - 1)
        exit_idx = max_exit_idx
        exit_price = bars[max_exit_idx].close
        exit_reason = "time_exit"

        for j in range(e_idx, max_exit_idx + 1):
            b = bars[j]
            if j > e_idx and b.discontinuous_prev:
                exit_idx = j - 1
                exit_price = bars[j - 1].close
                exit_reason = "split_exit"
                break
            # Gap check at bar open (only on bars after entry bar; entry bar opens at entry_price).
            if j > e_idx:
                if sig.side == 1 and b.open <= stop_price:
                    exit_idx, exit_price, exit_reason = j, b.open, "sl_gap"
                    break
                if sig.side == -1 and b.open >= stop_price:
                    exit_idx, exit_price, exit_reason = j, b.open, "sl_gap"
                    break
                if sig.side == 1 and b.open >= target_price:
                    exit_idx, exit_price, exit_reason = j, b.open, "tp_gap"
                    break
                if sig.side == -1 and b.open <= target_price:
                    exit_idx, exit_price, exit_reason = j, b.open, "tp_gap"
                    break

            # Conservative intrabar ordering: STOP checked strictly BEFORE TARGET.
            hit_sl = (b.low <= stop_price) if sig.side == 1 else (b.high >= stop_price)
            hit_tp = (b.high >= target_price) if sig.side == 1 else (b.low <= target_price)
            if hit_sl:
                exit_idx, exit_price, exit_reason = j, stop_price, "sl"
                break
            if hit_tp:
                exit_idx, exit_price, exit_reason = j, target_price, "tp"
                break

        gross_bps = sig.side * (exit_price / entry_price - 1.0) * 10_000.0
        net_bps = gross_bps - cost_bps
        risk_bps = (risk / entry_price) * 10_000.0
        gross_r = gross_bps / risk_bps
        net_r = net_bps / risk_bps

        trades.append(
            TradeRecord(
                symbol=symbol,
                timeframe=cfg.timeframe,
                variant=cfg.variant,
                side=sig.side,
                confirm_idx=sig.confirm_idx,
                entry_idx=e_idx,
                exit_idx=exit_idx,
                confirm_day=bars[sig.confirm_idx].day,
                entry_day=bars[e_idx].day,
                exit_day=bars[exit_idx].day,
                bars_held=exit_idx - e_idx + 1,
                entry_price=entry_price,
                exit_price=exit_price,
                stop_price=stop_price,
                target_price=target_price,
                exit_reason=exit_reason,
                gross_bps=gross_bps,
                cost_bps=cost_bps,
                net_bps=net_bps,
                risk_bps=risk_bps,
                gross_r=gross_r,
                net_r=net_r,
                retrace_ratio=sig.retrace_ratio,
                symmetry_ratio=sig.symmetry_ratio,
            )
        )
        busy_until_idx = exit_idx

    return trades


def compute_daily_mtm_returns(
    bars: Sequence[OHLCBar],
    trades: Sequence[TradeRecord],
    *,
    risk_per_trade: float = 0.01,
    max_leverage: float = 1.0,
) -> dict[str, float]:
    """Compute calendar-aligned daily MTM returns (1R = 1% equity, capped at 1x notional)."""
    day_ret: dict[str, float] = {b.day: 0.0 for b in bars}
    for tr in trades:
        risk_frac = tr.risk_bps / 10_000.0
        if risk_frac <= 0:
            continue
        weight = min(max_leverage, risk_per_trade / risk_frac)
        # Distribute gross MTM daily across [entry_idx..exit_idx], deduct half cost on entry & exit.
        cost_frac = tr.cost_bps / 10_000.0
        prev_mark = tr.entry_price
        for j in range(tr.entry_idx, tr.exit_idx + 1):
            b = bars[j]
            mark = tr.exit_price if j == tr.exit_idx else b.close
            step_ret = tr.side * (mark - prev_mark) / tr.entry_price
            pnl = weight * step_ret
            if j == tr.entry_idx:
                pnl -= 0.5 * weight * cost_frac
            if j == tr.exit_idx:
                pnl -= 0.5 * weight * cost_frac
            day_ret[b.day] = day_ret.get(b.day, 0.0) + pnl
            prev_mark = mark
    return day_ret


def summarize_daily_returns(
    day_returns: Mapping[str, float],
    trades: Sequence[TradeRecord],
    *,
    start_day: str | None = None,
    end_day: str | None = None,
) -> dict[str, Any]:
    """Compute Sharpe, Sortino, MaxDD, PF, win rate, and expectancy over a date window."""
    filtered_days = sorted(
        d for d in day_returns
        if (start_day is None or d >= start_day) and (end_day is None or d <= end_day)
    )
    filtered_trades = [
        t for t in trades
        if (start_day is None or t.entry_day >= start_day) and (end_day is None or t.entry_day <= end_day)
    ]
    n_trades = len(filtered_trades)
    rets = [day_returns[d] for d in filtered_days]
    n_days = len(rets)

    if n_days < 2 or n_trades == 0:
        return {
            "trades": n_trades,
            "trading_days": n_days,
            "win_rate": 0.0,
            "profit_factor": 0.0,
            "expectancy_r": 0.0,
            "expectancy_bps": 0.0,
            "gross_expectancy_bps": 0.0,
            "avg_cost_bps": 0.0,
            "avg_bars_held": 0.0,
            "sharpe": 0.0,
            "per_obs_sharpe": 0.0,
            "sortino": 0.0,
            "max_drawdown_pct": 0.0,
            "total_return_pct": 0.0,
            "skewness": 0.0,
            "kurtosis": 3.0,
        }

    wins = sum(1 for t in filtered_trades if t.net_r > 0)
    gross_win = sum(t.net_r for t in filtered_trades if t.net_r > 0)
    gross_loss = abs(sum(t.net_r for t in filtered_trades if t.net_r < 0))
    pf = gross_win / gross_loss if gross_loss > 0 else (99.0 if gross_win > 0 else 0.0)
    exp_r = sum(t.net_r for t in filtered_trades) / n_trades
    exp_bps = sum(t.net_bps for t in filtered_trades) / n_trades
    gross_exp_bps = sum(t.gross_bps for t in filtered_trades) / n_trades
    avg_cost = sum(t.cost_bps for t in filtered_trades) / n_trades
    avg_bars = sum(t.bars_held for t in filtered_trades) / n_trades

    mean_r = sum(rets) / n_days
    var_r = sum((r - mean_r) ** 2 for r in rets) / (n_days - 1)
    std_r = math.sqrt(var_r) if var_r > 0 else 0.0
    per_obs_sr = mean_r / std_r if std_r > 0 else 0.0
    ann_sr = per_obs_sr * math.sqrt(TRADING_DAYS_PER_YEAR)

    down_sq = sum(min(0.0, r) ** 2 for r in rets) / n_days
    down_std = math.sqrt(down_sq) if down_sq > 0 else 0.0
    sortino = (mean_r / down_std) * math.sqrt(TRADING_DAYS_PER_YEAR) if down_std > 0 else 0.0

    # Higher moments for Deflated Sharpe Ratio.
    if std_r > 0:
        m3 = sum(((r - mean_r) / std_r) ** 3 for r in rets) / n_days
        m4 = sum(((r - mean_r) / std_r) ** 4 for r in rets) / n_days
    else:
        m3, m4 = 0.0, 3.0

    eq = 1.0
    peak = 1.0
    max_dd = 0.0
    for r in rets:
        eq *= max(1e-6, 1.0 + r)
        if eq > peak:
            peak = eq
        dd = (peak - eq) / peak
        if dd > max_dd:
            max_dd = dd

    return {
        "trades": n_trades,
        "trading_days": n_days,
        "win_rate": round(wins / n_trades, 4),
        "profit_factor": round(pf, 3),
        "expectancy_r": round(exp_r, 4),
        "expectancy_bps": round(exp_bps, 2),
        "gross_expectancy_bps": round(gross_exp_bps, 2),
        "avg_cost_bps": round(avg_cost, 2),
        "avg_bars_held": round(avg_bars, 1),
        "sharpe": round(ann_sr, 3),
        "per_obs_sharpe": per_obs_sr,
        "sortino": round(sortino, 3),
        "max_drawdown_pct": round(max_dd * 100.0, 2),
        "total_return_pct": round((eq - 1.0) * 100.0, 2),
        "skewness": round(m3, 3),
        "kurtosis": round(m4, 3),
    }


def pool_daily_returns(per_symbol_returns: Mapping[str, Mapping[str, float]]) -> dict[str, float]:
    """Equal-weight daily returns across active symbols on each trading date."""
    all_days = sorted({d for m in per_symbol_returns.values() for d in m})
    pooled: dict[str, float] = {}
    for d in all_days:
        vals = [m[d] for m in per_symbol_returns.values() if d in m]
        pooled[d] = sum(vals) / len(vals) if vals else 0.0
    return pooled


def compute_buy_and_hold_metrics(
    daily_bars: Sequence[OHLCBar],
    *,
    start_day: str | None = None,
    end_day: str | None = None,
) -> dict[str, Any]:
    """Passive buy-and-hold benchmark on the exact same date window."""
    rets: list[float] = []
    prev_c: float | None = None
    for b in daily_bars:
        if start_day and b.day < start_day:
            prev_c = b.close
            continue
        if end_day and b.day > end_day:
            break
        if prev_c is not None and prev_c > 0 and not b.discontinuous_prev:
            rets.append(b.close / prev_c - 1.0)
        prev_c = b.close
    if len(rets) < 2:
        return {"sharpe": 0.0, "total_return_pct": 0.0, "max_drawdown_pct": 0.0}
    m = sum(rets) / len(rets)
    v = sum((r - m) ** 2 for r in rets) / (len(rets) - 1)
    sr = (m / math.sqrt(v)) * math.sqrt(TRADING_DAYS_PER_YEAR) if v > 0 else 0.0
    eq, pk, mdd = 1.0, 1.0, 0.0
    for r in rets:
        eq *= max(1e-6, 1.0 + r)
        pk = max(pk, eq)
        mdd = max(mdd, (pk - eq) / pk)
    return {
        "sharpe": round(sr, 3),
        "total_return_pct": round((eq - 1.0) * 100.0, 2),
        "max_drawdown_pct": round(mdd * 100.0, 2),
    }


def build_causal_vol_and_rate_lookup(
    daily_bars: Sequence[OHLCBar],
    market: Market | None,
) -> tuple[dict[str, float], dict[str, float]]:
    """Build strictly prior-day IV (decimal) and risk-free rate lookup per trading day.

    Uses `market.iv_index` (e.g. VIX/VXN/GVZ/OVX) from strictly prior close when available,
    falling back causally to 20-day trailing realized vol * 1.15 VRP floor.
    """
    mkt_iv: dict[str, float] = {}
    mkt_rate: dict[str, float] = {}
    if market is not None:
        for d, iv, rt in zip(market.dates, market.iv_index, market.rate, strict=True):
            if iv is not None and iv > 0:
                mkt_iv[d] = float(iv) / 100.0 if iv > 2.0 else float(iv)
            if rt is not None:
                mkt_rate[d] = max(0.0, float(rt))

    iv_by_day: dict[str, float] = {}
    rate_by_day: dict[str, float] = {}
    log_rets: list[float] = []
    prev_day: str | None = None
    prev_close: float | None = None
    last_iv = 0.22
    last_rate = 0.02

    for b in daily_bars:
        # Strictly prior-day lookup for bar `b.day`!
        if prev_day is not None:
            if prev_day in mkt_iv:
                last_iv = min(1.50, max(0.08, mkt_iv[prev_day]))
            elif len(log_rets) >= 10:
                window = log_rets[-20:]
                mu = sum(window) / len(window)
                var = sum((x - mu) ** 2 for x in window) / max(1, len(window) - 1)
                rv = math.sqrt(var * TRADING_DAYS_PER_YEAR)
                last_iv = min(1.50, max(0.10, rv * 1.15))
            if prev_day in mkt_rate:
                last_rate = mkt_rate[prev_day]
        iv_by_day[b.day] = last_iv
        rate_by_day[b.day] = last_rate

        if prev_close is not None and prev_close > 0 and not b.discontinuous_prev:
            log_rets.append(math.log(b.close / prev_close))
        elif b.discontinuous_prev:
            log_rets.clear()
        prev_day = b.day
        prev_close = b.close

    return iv_by_day, rate_by_day


def _round_strike(spot: float, target: float) -> float:
    """Round option strike to realistic ETF strike increment."""
    step = 0.5 if spot < 50.0 else (1.0 if spot < 250.0 else 5.0)
    return max(step, round(target / step) * step)


def evaluate_options_twin(
    symbol: str,
    daily_bars: Sequence[OHLCBar],
    trades: Sequence[TradeRecord],
    iv_by_day: Mapping[str, float],
    rate_by_day: Mapping[str, float],
    *,
    structure: Literal["debit_spread", "long_option"] = "debit_spread",
    exit_policy: Literal["signal_exit", "hold_winner_to_expiry"] = "signal_exit",
    dte_trading_days: int = 25,  # ~35 calendar DTE
    spread_mult: float = 1.0,
    equity_nlv: float = 100_000.0,
    start_day: str | None = None,
) -> tuple[list[OptionTradeResult], dict[str, Any]]:
    """Translate underlying trades to defined-risk options under standing owner rules.

    Enforces:
    - Options only, defined risk always (`debit_spread` or `long_option`).
    - Hard 2% NLV max-loss gate (`contracts * entry_debit * 100 <= 0.02 * equity_nlv`).
    - Standing exit rule: losers MUST close at `DTE = 3` trading days before expiry;
      winners may run to expiry (under `hold_winner_to_expiry`) or close at signal exit.
    """
    day_to_idx = {b.day: i for i, b in enumerate(daily_bars)}
    half_sp = OPTION_HALF_SPREAD_USD.get(symbol, 0.04) * spread_mult
    results: list[OptionTradeResult] = []
    skipped_cap = 0

    for tr in trades:
        e_i = day_to_idx.get(tr.entry_day)
        x_i = day_to_idx.get(tr.exit_day)
        if e_i is None or x_i is None or x_i < e_i:
            continue
        spot_e = tr.entry_price
        iv_e = iv_by_day.get(tr.entry_day, 0.22)
        rate_e = rate_by_day.get(tr.entry_day, 0.02)
        t_entry = dte_trading_days / TRADING_DAYS_PER_YEAR
        right: Literal["call", "put"] = "call" if tr.side == 1 else "put"

        # Choose realistic strikes: long ~60 delta (slightly ITM), short ~25-30 delta near target.
        sigma_move = spot_e * iv_e * math.sqrt(t_entry)
        if tr.side == 1:
            long_k = _round_strike(spot_e, spot_e - 0.25 * sigma_move)
            short_k = _round_strike(spot_e, max(long_k + (1.0 if spot_e >= 50 else 0.5), min(tr.target_price, spot_e + 0.70 * sigma_move)))
            if short_k <= long_k:
                short_k = long_k + (1.0 if spot_e >= 50 else 0.5)
        else:
            long_k = _round_strike(spot_e, spot_e + 0.25 * sigma_move)
            short_k = _round_strike(spot_e, min(long_k - (1.0 if spot_e >= 50 else 0.5), max(tr.target_price, spot_e - 0.70 * sigma_move)))
            if short_k >= long_k or short_k <= 0:
                short_k = max(0.5, long_k - (1.0 if spot_e >= 50 else 0.5))

        long_mid_e = bs_price(spot=spot_e, strike=long_k, t_years=t_entry, rate=rate_e, sigma=skew_iv(iv_e, spot_e, long_k), right=right)
        if structure == "debit_spread":
            short_mid_e = bs_price(spot=spot_e, strike=short_k, t_years=t_entry, rate=rate_e, sigma=skew_iv(iv_e, spot_e, short_k), right=right)
            width = abs(short_k - long_k)
            mid_debit = max(0.05, min(width - 0.02, long_mid_e - short_mid_e))
            n_legs = 2
        else:
            short_k = None
            mid_debit = max(0.05, long_mid_e)
            n_legs = 1

        entry_spread_cost = n_legs * half_sp
        entry_debit = mid_debit + entry_spread_cost
        entry_comm = n_legs * IBKR_COMMISSION_PER_CONTRACT
        max_loss_per_ct = entry_debit * CONTRACT_MULTIPLIER + entry_comm
        max_budget = DEFAULT_MAX_LOSS_PCT * equity_nlv
        contracts = int(max_budget // max_loss_per_ct)
        if contracts < 1:
            skipped_cap += 1
            results.append(
                OptionTradeResult(
                    symbol=symbol,
                    structure=structure,
                    exit_policy=exit_policy,
                    side=tr.side,
                    entry_day=tr.entry_day,
                    exit_day=tr.exit_day,
                    dte_entry=dte_trading_days,
                    dte_exit=dte_trading_days,
                    long_strike=long_k,
                    short_strike=short_k,
                    entry_debit=round(entry_debit, 4),
                    exit_value=round(entry_debit, 4),
                    entry_cost_usd=0.0,
                    exit_cost_usd=0.0,
                    contracts=0,
                    skipped_max_loss_cap=True,
                    pnl_dollars=0.0,
                    nlv_return_bps=0.0,
                    risk_return_r=0.0,
                    friction_pct_of_debit=round((2.0 * entry_spread_cost / max(mid_debit, 0.01)) * 100.0, 2),
                    exit_reason="skipped_2pct_cap",
                )
            )
            continue

        # Walk day by day from entry until exit (enforcing 3-trading-day loser close rule).
        # Clamp expiry strictly before any unadjusted split discontinuity after entry.
        expiry_i = min(len(daily_bars) - 1, e_i + dte_trading_days)
        for j in range(e_i + 1, expiry_i + 1):
            if daily_bars[j].discontinuous_prev:
                expiry_i = j - 1
                break
        loser_cut_i = max(e_i, expiry_i - LOSER_CLOSE_DTE_TRADING_DAYS)
        def _val_at(day_idx: int, spot: float) -> float:
            rem = max(0, expiry_i - day_idx)
            t_rem = rem / TRADING_DAYS_PER_YEAR
            d_str = daily_bars[day_idx].day
            iv_x = iv_by_day.get(d_str, iv_e)
            r_x = rate_by_day.get(d_str, rate_e)
            lm = bs_price(spot=spot, strike=long_k, t_years=t_rem, rate=r_x, sigma=skew_iv(iv_x, spot, long_k), right=right)
            if structure == "debit_spread" and short_k is not None:
                sm = bs_price(spot=spot, strike=short_k, t_years=t_rem, rate=r_x, sigma=skew_iv(iv_x, spot, short_k), right=right)
                return max(0.0, min(abs(short_k - long_k), lm - sm))
            return max(0.0, lm)

        # Determine actual exit day & value under standing rules.
        actual_exit_i = min(x_i, expiry_i)
        spot_at_sig_exit = tr.exit_price if actual_exit_i == x_i else daily_bars[actual_exit_i].close
        exit_reason = tr.exit_reason

        # Check if trade is still open at DTE = 3 trading days and is a loser.
        if actual_exit_i > loser_cut_i:
            val_at_cut = _val_at(loser_cut_i, daily_bars[loser_cut_i].close)
            if val_at_cut - entry_spread_cost <= entry_debit:
                actual_exit_i = loser_cut_i
                spot_at_sig_exit = daily_bars[loser_cut_i].close
                exit_reason = "loser_3dte_close"

        # Under hold_winner_to_expiry, if the underlying exited in profit (tp) before expiry,
        # let winning option run to expiry unless it turns into a loser by DTE=3.
        if exit_policy == "hold_winner_to_expiry" and exit_reason in ("tp", "tp_gap") and actual_exit_i < expiry_i:
            # Check DTE=3 loser guard first.
            val_cut = _val_at(loser_cut_i, daily_bars[loser_cut_i].close)
            if val_cut - entry_spread_cost <= entry_debit:
                actual_exit_i = loser_cut_i
                spot_at_sig_exit = daily_bars[loser_cut_i].close
                exit_reason = "loser_3dte_close"
            else:
                actual_exit_i = expiry_i
                spot_at_sig_exit = daily_bars[expiry_i].close
                exit_reason = "winner_expiry"

        dte_rem = max(0, expiry_i - actual_exit_i)
        mid_exit = _val_at(actual_exit_i, spot_at_sig_exit)
        # Close at 15:45 ET on expiry day (never exercise), still paying spread & commission.
        exit_spread_cost = n_legs * half_sp if mid_exit > 0.0 else 0.0
        exit_net_price = max(0.0, mid_exit - exit_spread_cost)
        exit_comm = n_legs * IBKR_COMMISSION_PER_CONTRACT if mid_exit > 0.0 else 0.0

        pnl_per_ct = (exit_net_price - entry_debit) * CONTRACT_MULTIPLIER - entry_comm - exit_comm
        pnl_dollars = contracts * pnl_per_ct
        nlv_bps = (pnl_dollars / equity_nlv) * 10_000.0
        total_risk_usd = contracts * max_loss_per_ct
        risk_r = pnl_dollars / total_risk_usd if total_risk_usd > 0 else 0.0
        friction_pct = ((entry_spread_cost + exit_spread_cost) / max(mid_debit, 0.01)) * 100.0

        results.append(
            OptionTradeResult(
                symbol=symbol,
                structure=structure,
                exit_policy=exit_policy,
                side=tr.side,
                entry_day=tr.entry_day,
                exit_day=daily_bars[actual_exit_i].day,
                dte_entry=dte_trading_days,
                dte_exit=dte_rem,
                long_strike=long_k,
                short_strike=short_k,
                entry_debit=round(entry_debit, 4),
                exit_value=round(exit_net_price, 4),
                entry_cost_usd=round(contracts * (entry_spread_cost * CONTRACT_MULTIPLIER + entry_comm), 2),
                exit_cost_usd=round(contracts * (exit_spread_cost * CONTRACT_MULTIPLIER + exit_comm), 2),
                contracts=contracts,
                skipped_max_loss_cap=False,
                pnl_dollars=round(pnl_dollars, 2),
                nlv_return_bps=round(nlv_bps, 2),
                risk_return_r=round(risk_r, 4),
                friction_pct_of_debit=round(friction_pct, 2),
                exit_reason=exit_reason,
            )
        )

    exec_res = [r for r in results if not r.skipped_max_loss_cap]
    n_exec = len(exec_res)
    if n_exec == 0:
        summary = {
            "trades": 0,
            "skipped_2pct_cap": skipped_cap,
            "win_rate": 0.0,
            "profit_factor": 0.0,
            "expectancy_r": 0.0,
            "expectancy_nlv_bps": 0.0,
            "avg_friction_pct_of_debit": 0.0,
            "sharpe_ann": 0.0,
            "total_pnl_pct": 0.0,
            "max_drawdown_pct": 0.0,
        }
        return results, summary

    wins = sum(1 for r in exec_res if r.pnl_dollars > 0)
    gw = sum(r.pnl_dollars for r in exec_res if r.pnl_dollars > 0)
    gl = abs(sum(r.pnl_dollars for r in exec_res if r.pnl_dollars < 0))
    pf = gw / gl if gl > 0 else (99.0 if gw > 0 else 0.0)
    # Daily return series attributed to exit day over the requested evaluation window.
    eval_days = [b.day for b in daily_bars if start_day is None or b.day >= start_day]
    day_ret: dict[str, float] = {d: 0.0 for d in eval_days}
    for r in exec_res:
        if r.exit_day in day_ret:
            day_ret[r.exit_day] += r.pnl_dollars / equity_nlv
    rets = [day_ret[d] for d in eval_days]
    mu = sum(rets) / max(1, len(rets))
    var = sum((x - mu) ** 2 for x in rets) / max(1, len(rets) - 1)
    sr = (mu / math.sqrt(var)) * math.sqrt(TRADING_DAYS_PER_YEAR) if var > 0 else 0.0
    eq, pk, mdd = 1.0, 1.0, 0.0
    for x in rets:
        eq *= max(1e-6, 1.0 + x)
        pk = max(pk, eq)
        mdd = max(mdd, (pk - eq) / pk)

    summary = {
        "trades": n_exec,
        "skipped_2pct_cap": skipped_cap,
        "win_rate": round(wins / n_exec, 4),
        "profit_factor": round(pf, 3),
        "expectancy_r": round(sum(r.risk_return_r for r in exec_res) / n_exec, 4),
        "expectancy_nlv_bps": round(sum(r.nlv_return_bps for r in exec_res) / n_exec, 2),
        "avg_friction_pct_of_debit": round(sum(r.friction_pct_of_debit for r in exec_res) / n_exec, 2),
        "sharpe_ann": round(sr, 3),
        "total_pnl_pct": round((eq - 1.0) * 100.0, 2),
        "max_drawdown_pct": round(mdd * 100.0, 2),
    }
    return results, summary


def run_walk_forward_folds(
    day_returns: Mapping[str, float],
    trades: Sequence[TradeRecord],
    first_year: int = WF_FIRST_OOS_YEAR,
    last_year: int = WF_LAST_OOS_YEAR,
) -> list[dict[str, Any]]:
    """Compute annual walk-forward OOS fold stability (2009-2026)."""
    folds: list[dict[str, Any]] = []
    for yr in range(first_year, last_year + 1):
        m = summarize_daily_returns(day_returns, trades, start_day=f"{yr}-01-01", end_day=f"{yr}-12-31")
        folds.append(
            {
                "year": yr,
                "trades": m["trades"],
                "win_rate": m["win_rate"],
                "profit_factor": m["profit_factor"],
                "expectancy_r": m["expectancy_r"],
                "sharpe": m["sharpe"],
                "total_return_pct": m["total_return_pct"],
            }
        )
    return folds


def run_full_study(
    symbols: Sequence[str] = ETF_TWINS,
    ibkr_root: Path | None = None,
) -> dict[str, Any]:
    """Run the complete Core 7 Gartley 222 research study across Daily and H1 bars."""
    datasets: dict[str, dict[str, Any]] = {}
    for sym in symbols:
        sb = load_bars(sym, source=IBKR, root=ibkr_root)
        spread_bps, spread_origin = ibkr_spread(sym, root=ibkr_root)
        daily_bars, h1_bars = build_daily_and_h1_bars(sb)
        try:
            mkt: Market | None = load_market(sym)
        except Exception:
            mkt = None
        iv_map, rate_map = build_causal_vol_and_rate_lookup(daily_bars, mkt)
        datasets[sym] = {
            "daily": daily_bars,
            "h1": h1_bars,
            "spread_bps": spread_bps,
            "spread_origin": spread_origin,
            "iv_by_day": iv_map,
            "rate_by_day": rate_map,
            "bh_full": compute_buy_and_hold_metrics(daily_bars),
            "bh_oos": compute_buy_and_hold_metrics(daily_bars, start_day=OOS_START_DAY),
        }

    # Pre-registered core configs across both timeframes (Daily k=3, H1 k=5).
    base_variants: list[tuple[str, VariantKind, TargetMode, StopMode, DirectionFilter]] = [
        ("A_cont_both_2R", "A_gartley_cont", "fixed_2r", "origin", "both"),
        ("A_cont_long_2R", "A_gartley_cont", "fixed_2r", "origin", "long"),
        ("A_cont_short_2R", "A_gartley_cont", "fixed_2r", "origin", "short"),
        ("A_cont_both_struct", "A_gartley_cont", "structure", "origin", "both"),
        ("A_cont_both_3R", "A_gartley_cont", "fixed_3r", "origin", "both"),
        ("A_cont_stopD_2R", "A_gartley_cont", "fixed_2r", "pivot_d", "both"),
        ("A_strict_both_2R", "A_gartley_strict", "fixed_2r", "origin", "both"),
        ("B_fig27_both_2R", "B_fig27_rev", "fixed_2r", "origin", "both"),
        ("B_fig27_short_2R", "B_fig27_rev", "fixed_2r", "origin", "short"),
        ("B_fig27_long_2R", "B_fig27_rev", "fixed_2r", "origin", "long"),
        ("B_fig27_both_struct", "B_fig27_rev", "structure", "origin", "both"),
        ("C1_onewave_both_2R", "C1_one_wave", "fixed_2r", "origin", "both"),
        ("C1_onewave_long_2R", "C1_one_wave", "fixed_2r", "origin", "long"),
        ("C1_onewave_short_2R", "C1_one_wave", "fixed_2r", "origin", "short"),
        ("C2_wyckoff_both_2R", "C2_wyckoff", "fixed_2r", "origin", "both"),
        ("C2_wyckoff_long_2R", "C2_wyckoff", "fixed_2r", "origin", "long"),
        ("C2_wyckoff_short_2R", "C2_wyckoff", "fixed_2r", "origin", "short"),
    ]

    results_by_tf: dict[str, dict[str, Any]] = {}
    all_oos_sharpes_by_tf: dict[str, list[float]] = {"1D": [], "H1": []}

    for tf in ("1D", "H1"):
        k_default = 3 if tf == "1D" else 5
        max_hold = 40 if tf == "1D" else 60
        tf_block: dict[str, Any] = {}

        for key, var, tgt, stp, direc in base_variants:
            cfg = StrategyConfig(
                variant=var,
                timeframe=tf,
                pivot_mode="fractal",
                pivot_k=k_default,
                stop_mode=stp,
                target_mode=tgt,
                max_hold_bars=max_hold,
                direction=direc,
            )
            per_sym: dict[str, Any] = {}
            per_sym_day_ret: dict[str, dict[str, float]] = {}
            all_trades: list[TradeRecord] = []

            for sym in symbols:
                bars = datasets[sym]["daily" if tf == "1D" else "h1"]
                sigs = detect_signals(bars, cfg)
                trs = simulate_trades(sym, bars, sigs, datasets[sym]["spread_bps"], cfg)
                dret = compute_daily_mtm_returns(bars, trs)
                per_sym_day_ret[sym] = dret
                all_trades.extend(trs)

                m_full = summarize_daily_returns(dret, trs)
                m_is = summarize_daily_returns(dret, trs, end_day=IS_END_DAY)
                m_oos = summarize_daily_returns(dret, trs, start_day=OOS_START_DAY)
                m_rec = summarize_daily_returns(dret, trs, start_day=RECENT_HOLDOUT_START)
                per_sym[sym] = {
                    "full": m_full,
                    "is": m_is,
                    "oos": m_oos,
                    "recent_2024_2026": m_rec,
                }
                if m_oos["trades"] > 0:
                    all_oos_sharpes_by_tf[tf].append(m_oos["per_obs_sharpe"])

            pooled_dret = pool_daily_returns(per_sym_day_ret)
            all_trades.sort(key=lambda x: (x.entry_day, x.symbol))
            p_full = summarize_daily_returns(pooled_dret, all_trades)
            p_is = summarize_daily_returns(pooled_dret, all_trades, end_day=IS_END_DAY)
            p_oos = summarize_daily_returns(pooled_dret, all_trades, start_day=OOS_START_DAY)
            p_rec = summarize_daily_returns(pooled_dret, all_trades, start_day=RECENT_HOLDOUT_START)
            folds = run_walk_forward_folds(pooled_dret, all_trades)
            active_folds = [f for f in folds if f["trades"] > 0]
            pct_pf_gt1 = (
                sum(1 for f in active_folds if f["profit_factor"] > 1.0) / len(active_folds)
                if active_folds
                else 0.0
            )
            tf_block[key] = {
                "config": asdict(cfg),
                "pooled": {
                    "full": p_full,
                    "is": p_is,
                    "oos": p_oos,
                    "recent_2024_2026": p_rec,
                    "wf_folds": folds,
                    "wf_active_folds": len(active_folds),
                    "wf_pct_pf_gt_1": round(pct_pf_gt1 * 100.0, 1),
                },
                "per_symbol": per_sym,
            }
            if p_oos["trades"] > 0:
                all_oos_sharpes_by_tf[tf].append(p_oos["per_obs_sharpe"])

        results_by_tf[tf] = tf_block

    # Sensitivity & stress tests on headline Daily & H1 Variant A and Variant B:
    # - Pivot lag sensitivity (Daily k=2,3,5; H1 k=3,5,8)
    # - Causal ATR-reversal zigzag sensitivity (1.5x ATR Daily, 2.0x ATR H1)
    # - +1 bar confirmation lag check
    # - 2x and 3x cost stress
    sensitivity: dict[str, Any] = {}
    sens_specs: list[tuple[str, StrategyConfig]] = [
        ("1D_A_k2", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=2, max_hold_bars=40)),
        ("1D_A_k3_base", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, max_hold_bars=40)),
        ("1D_A_k5", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=5, max_hold_bars=40)),
        ("1D_A_atr1.5", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_mode="atr", atr_rev_mult=1.5, max_hold_bars=40)),
        ("1D_A_lag1", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, extra_lag=1, max_hold_bars=40)),
        ("1D_A_cost2x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, cost_mult=2.0, max_hold_bars=40)),
        ("1D_A_cost3x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, cost_mult=3.0, max_hold_bars=40)),
        ("1D_B_k2", StrategyConfig(variant="B_fig27_rev", timeframe="1D", pivot_k=2, max_hold_bars=40)),
        ("1D_B_k3_base", StrategyConfig(variant="B_fig27_rev", timeframe="1D", pivot_k=3, max_hold_bars=40)),
        ("1D_B_atr1.5", StrategyConfig(variant="B_fig27_rev", timeframe="1D", pivot_mode="atr", atr_rev_mult=1.5, max_hold_bars=40)),
        ("1D_B_lag1", StrategyConfig(variant="B_fig27_rev", timeframe="1D", pivot_k=3, extra_lag=1, max_hold_bars=40)),
        ("1D_B_cost2x", StrategyConfig(variant="B_fig27_rev", timeframe="1D", pivot_k=3, cost_mult=2.0, max_hold_bars=40)),
        ("H1_A_k3", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_k=3, max_hold_bars=60)),
        ("H1_A_k5_base", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_k=5, max_hold_bars=60)),
        ("H1_A_k8", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_k=8, max_hold_bars=60)),
        ("H1_A_atr2.0", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_mode="atr", atr_rev_mult=2.0, max_hold_bars=60)),
        ("H1_A_lag1", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_k=5, extra_lag=1, max_hold_bars=60)),
        ("H1_A_cost2x", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_k=5, cost_mult=2.0, max_hold_bars=60)),
        ("H1_A_cost3x", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_k=5, cost_mult=3.0, max_hold_bars=60)),
        ("H1_B_k5_base", StrategyConfig(variant="B_fig27_rev", timeframe="H1", pivot_k=5, max_hold_bars=60)),
        ("H1_B_cost2x", StrategyConfig(variant="B_fig27_rev", timeframe="H1", pivot_k=5, cost_mult=2.0, max_hold_bars=60)),
    ]

    for sname, scfg in sens_specs:
        per_sym_d: dict[str, dict[str, float]] = {}
        trs_all: list[TradeRecord] = []
        for sym in symbols:
            bars = datasets[sym]["daily" if scfg.timeframe == "1D" else "h1"]
            sigs = detect_signals(bars, scfg)
            trs = simulate_trades(sym, bars, sigs, datasets[sym]["spread_bps"], scfg)
            per_sym_d[sym] = compute_daily_mtm_returns(bars, trs)
            trs_all.extend(trs)
        pdret = pool_daily_returns(per_sym_d)
        m_full = summarize_daily_returns(pdret, trs_all)
        m_oos = summarize_daily_returns(pdret, trs_all, start_day=OOS_START_DAY)
        sensitivity[sname] = {"full": m_full, "oos": m_oos}
        if m_oos["trades"] > 0 and not sname.endswith("_base"):
            all_oos_sharpes_by_tf[scfg.timeframe].append(m_oos["per_obs_sharpe"])

    # Compute Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio strictly within each timeframe family.
    dsr_summary: dict[str, Any] = {}
    for tf in ("1D", "H1"):
        srs = all_oos_sharpes_by_tf[tf]
        n_trials = max(2, len(srs))
        sr_var = statistics.pvariance(srs) if len(srs) >= 2 else 1e-6
        best_key = ""
        best_oos: dict[str, Any] | None = None
        for key, blk in results_by_tf[tf].items():
            oos = blk["pooled"]["oos"]
            if best_oos is None or oos["sharpe"] > best_oos["sharpe"]:
                best_key, best_oos = key, oos
        # Also compute DSR for each headline pooled arm.
        arm_dsr: dict[str, float] = {}
        for key, blk in results_by_tf[tf].items():
            oos = blk["pooled"]["oos"]
            if oos["trading_days"] >= 30 and oos["trades"] > 0:
                dsr_res = deflated_sharpe(
                    sharpe=oos["per_obs_sharpe"],
                    trials=n_trials,
                    sharpe_variance=max(sr_var, 1e-8),
                    observations=oos["trading_days"],
                    skew=oos["skewness"],
                    kurtosis=oos["kurtosis"],
                )
                arm_dsr[key] = round((dsr_res.probability if dsr_res is not None else 0.0) * 100.0, 2)
            else:
                arm_dsr[key] = 0.0
        dsr_summary[tf] = {
            "n_trials": n_trials,
            "per_obs_sharpe_variance": sr_var,
            "best_pooled_key": best_key,
            "best_pooled_oos_sharpe": best_oos["sharpe"] if best_oos else 0.0,
            "best_pooled_dsr_pct": arm_dsr.get(best_key, 0.0),
            "arm_dsr_pct": arm_dsr,
        }

    # Defined-risk options-twin translation on headline Daily arms (Variant A, A-Long, Variant B, C2 Wyckoff)
    # and H1 Variant A under 1x and 2x option bid-ask spread stress.
    options_specs: list[tuple[str, StrategyConfig, Literal["debit_spread", "long_option"], Literal["signal_exit", "hold_winner_to_expiry"], int, float]] = [
        ("1D_A_cont_both_debit35_sig_1x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, max_hold_bars=40), "debit_spread", "signal_exit", 25, 1.0),
        ("1D_A_cont_both_debit35_hold_1x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, max_hold_bars=40), "debit_spread", "hold_winner_to_expiry", 25, 1.0),
        ("1D_A_cont_both_debit35_sig_2x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, max_hold_bars=40), "debit_spread", "signal_exit", 25, 2.0),
        ("1D_A_cont_long_debit35_sig_1x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, direction="long", max_hold_bars=40), "debit_spread", "signal_exit", 25, 1.0),
        ("1D_A_cont_long_debit35_hold_1x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, direction="long", max_hold_bars=40), "debit_spread", "hold_winner_to_expiry", 25, 1.0),
        ("1D_A_cont_long_itm35_sig_1x", StrategyConfig(variant="A_gartley_cont", timeframe="1D", pivot_k=3, direction="long", max_hold_bars=40), "long_option", "signal_exit", 25, 1.0),
        ("1D_B_fig27_short_debit35_sig_1x", StrategyConfig(variant="B_fig27_rev", timeframe="1D", pivot_k=3, direction="short", max_hold_bars=40), "debit_spread", "signal_exit", 25, 1.0),
        ("1D_B_fig27_both_debit35_sig_1x", StrategyConfig(variant="B_fig27_rev", timeframe="1D", pivot_k=3, max_hold_bars=40), "debit_spread", "signal_exit", 25, 1.0),
        ("1D_C2_wyckoff_both_debit35_sig_1x", StrategyConfig(variant="C2_wyckoff", timeframe="1D", pivot_k=3, max_hold_bars=40), "debit_spread", "signal_exit", 25, 1.0),
        ("H1_A_cont_both_debit14_sig_1x", StrategyConfig(variant="A_gartley_cont", timeframe="H1", pivot_k=5, max_hold_bars=60), "debit_spread", "signal_exit", 10, 1.0),
    ]

    options_results: dict[str, Any] = {}
    for oname, ocfg, struct, pol, dte_td, sp_mult in options_specs:
        per_sym_opt: dict[str, Any] = {}
        pooled_day_pnl: dict[str, list[float]] = defaultdict(list)
        all_exec_opt: list[OptionTradeResult] = []
        total_skipped = 0
        for sym in symbols:
            bars = datasets[sym]["daily" if ocfg.timeframe == "1D" else "h1"]
            sigs = detect_signals(bars, ocfg)
            trs = simulate_trades(sym, bars, sigs, datasets[sym]["spread_bps"], ocfg)
            # Filter to OOS as well as full
            opt_full, sum_full = evaluate_options_twin(
                sym,
                datasets[sym]["daily"],
                trs,
                datasets[sym]["iv_by_day"],
                datasets[sym]["rate_by_day"],
                structure=struct,
                exit_policy=pol,
                dte_trading_days=dte_td,
                spread_mult=sp_mult,
            )
            oos_trs = [t for t in trs if t.entry_day >= OOS_START_DAY]
            _, sum_oos = evaluate_options_twin(
                sym,
                datasets[sym]["daily"],
                oos_trs,
                datasets[sym]["iv_by_day"],
                datasets[sym]["rate_by_day"],
                structure=struct,
                exit_policy=pol,
                dte_trading_days=dte_td,
                spread_mult=sp_mult,
                start_day=OOS_START_DAY,
            )
            per_sym_opt[sym] = {"full": sum_full, "oos": sum_oos}
            # Pool OOS daily returns across symbols
            sym_day_ret = {b.day: 0.0 for b in datasets[sym]["daily"] if b.day >= OOS_START_DAY}
            for r in opt_full:
                if r.entry_day < OOS_START_DAY:
                    continue
                if r.skipped_max_loss_cap:
                    total_skipped += 1
                    continue
                all_exec_opt.append(r)
                if r.exit_day in sym_day_ret:
                    sym_day_ret[r.exit_day] += r.pnl_dollars / 100_000.0
            for d, rv in sym_day_ret.items():
                pooled_day_pnl[d].append(rv)

        pooled_days = sorted(pooled_day_pnl)
        pooled_rets = [sum(pooled_day_pnl[d]) / len(pooled_day_pnl[d]) for d in pooled_days]
        if len(pooled_rets) >= 2 and all_exec_opt:
            mu = sum(pooled_rets) / len(pooled_rets)
            var = sum((x - mu) ** 2 for x in pooled_rets) / (len(pooled_rets) - 1)
            sr = (mu / math.sqrt(var)) * math.sqrt(TRADING_DAYS_PER_YEAR) if var > 0 else 0.0
            gw = sum(r.pnl_dollars for r in all_exec_opt if r.pnl_dollars > 0)
            gl = abs(sum(r.pnl_dollars for r in all_exec_opt if r.pnl_dollars < 0))
            pf = gw / gl if gl > 0 else (99.0 if gw > 0 else 0.0)
            eq, pk, mdd = 1.0, 1.0, 0.0
            for x in pooled_rets:
                eq *= max(1e-6, 1.0 + x)
                pk = max(pk, eq)
                mdd = max(mdd, (pk - eq) / pk)
            pooled_oos_opt = {
                "trades": len(all_exec_opt),
                "skipped_2pct_cap": total_skipped,
                "win_rate": round(sum(1 for r in all_exec_opt if r.pnl_dollars > 0) / len(all_exec_opt), 4),
                "profit_factor": round(pf, 3),
                "expectancy_r": round(sum(r.risk_return_r for r in all_exec_opt) / len(all_exec_opt), 4),
                "expectancy_nlv_bps": round(sum(r.nlv_return_bps for r in all_exec_opt) / len(all_exec_opt), 2),
                "avg_friction_pct_of_debit": round(sum(r.friction_pct_of_debit for r in all_exec_opt) / len(all_exec_opt), 2),
                "sharpe_ann": round(sr, 3),
                "total_pnl_pct": round((eq - 1.0) * 100.0, 2),
                "max_drawdown_pct": round(mdd * 100.0, 2),
            }
        else:
            pooled_oos_opt = {"trades": 0, "skipped_2pct_cap": total_skipped, "sharpe_ann": 0.0}

        options_results[oname] = {
            "pooled_oos": pooled_oos_opt,
            "per_symbol": per_sym_opt,
        }

    coverage = {
        sym: {
            "daily_bars": len(datasets[sym]["daily"]),
            "h1_bars": len(datasets[sym]["h1"]),
            "first_day": datasets[sym]["daily"][0].day,
            "last_day": datasets[sym]["daily"][-1].day,
            "discontinuities": [b.day for b in datasets[sym]["daily"] if b.discontinuous_prev],
            "spread_bps": round(datasets[sym]["spread_bps"], 3),
            "spread_origin": datasets[sym]["spread_origin"],
            "roundtrip_1x_bps": round(datasets[sym]["spread_bps"] + 2.0 * IBKR_SLIPPAGE_BPS, 3),
            "option_half_spread_usd": OPTION_HALF_SPREAD_USD[sym],
            "buy_and_hold_full": datasets[sym]["bh_full"],
            "buy_and_hold_oos": datasets[sym]["bh_oos"],
        }
        for sym in symbols
    }

    return {
        "meta": {
            "symbols": list(symbols),
            "is_end_day": IS_END_DAY,
            "oos_start_day": OOS_START_DAY,
            "recent_holdout_start": RECENT_HOLDOUT_START,
            "slippage_bps_per_side": IBKR_SLIPPAGE_BPS,
        },
        "coverage": coverage,
        "timeframes": results_by_tf,
        "sensitivity": sensitivity,
        "dsr": dsr_summary,
        "options_twin": options_results,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run causal Gartley 222 backtest across Core 7 ETFs.")
    parser.add_argument("--out", type=Path, default=None, help="Optional JSON output path (outside repo).")
    args = parser.parse_args(argv)
    res = run_full_study()
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(res, indent=2), encoding="utf-8")
    # Print compact console summary
    for tf in ("1D", "H1"):
        print(f"\n=== {tf} POOLED OOS (2017-2026) ===")
        for key in (
            "A_cont_both_2R",
            "A_cont_long_2R",
            "A_cont_short_2R",
            "A_cont_both_struct",
            "A_strict_both_2R",
            "B_fig27_both_2R",
            "B_fig27_short_2R",
            "B_fig27_long_2R",
            "C1_onewave_both_2R",
            "C2_wyckoff_both_2R",
        ):
            m = res["timeframes"][tf][key]["pooled"]["oos"]
            wf = res["timeframes"][tf][key]["pooled"]["wf_pct_pf_gt_1"]
            dsr = res["dsr"][tf]["arm_dsr_pct"][key]
            print(
                f"  {key:20s} | N={m['trades']:4d} | WR={m['win_rate']*100:5.1f}% | "
                f"PF={m['profit_factor']:5.2f} | E[R]={m['expectancy_r']:+6.3f} | "
                f"SR={m['sharpe']:+6.2f} | MDD={m['max_drawdown_pct']:5.1f}% | WF>1={wf:4.1f}% | DSR={dsr:5.1f}%"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
