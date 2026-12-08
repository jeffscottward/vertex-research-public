"""Causal multi-timeframe "Daily Sweep" backtest (IG reel Dac4OHfjg1g) — research only.

Tests the 3-timeframe strategy across Vertex's Core 7 ETF twins (SPY, QQQ, DIA, IWM,
GLD, SLV, USO) on real IBKR 5-minute RTH TRADES bars and measured IBKR BID_ASK spreads:
  1. Daily (D) structure bias (HH/HL bullish, LH/LL bearish) from strictly completed
     prior daily fractal pivots (zero look-ahead).
  2. 1-Hour (H1) NY-open counter-trend sweep/fakeout past the latest confirmed prior
     H1 fractal swing level (strictly confirmed before the NY open).
  3. 5-Minute (M5) Fair Value Gap (FVG) confirmation + pullback limit entry (strictly
     post-close, trade-through vs touch fill realism, adverse-selection tracking) vs
     Variant B (no-FVG M5 reclaim-close ablation) and Variant C (no daily-trend filter).
  4. Stop loss at sweep invalidation, take profit at Previous Day's High/Low (PDH/PDL)
     or fixed R-multiple, flattened at 15:45 ET (12:45 ET on NYSE early closes).
  5. Intraday defined-risk options-twin translation (weekly and 0DTE debit verticals
     under Vertex's house Black-Scholes + smile + bid-ask cost model, <= 2% NLV max loss).

Research only: places no orders, writes nothing to Postgres, and confers no execution
or trading authority.
"""
from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

# Ensure services/research is importable when run as a script.
REPO_ROOT = Path(__file__).resolve().parents[3]
RESEARCH_DIR = REPO_ROOT / "services" / "research"
if str(RESEARCH_DIR) not in sys.path:
    sys.path.insert(0, str(RESEARCH_DIR))

from strategies.imom.data import (  # noqa: E402
    BPS,
    ETF_TWINS,
    IBKR,
    IBKR_SLIPPAGE_BPS,
    SessionBars,
    ibkr_cut_ms,
    ibkr_spread,
    is_early_close,
    load_bars,
    local_times,
    ms_at,
)
from strategies.imom.options import (  # noqa: E402
    MAX_IV_AGE_DAYS,
    OptionEvent,
    Spread,
    previous_index,
    price_at,
    years_to_close,
)
from strategies.qc_ports import options as om  # noqa: E402
from strategies.qc_ports.book import instrument_value, worst_exit_cost  # noqa: E402
from strategies.qc_ports.data import IV_INDEX, Market, load_market  # noqa: E402

BAR_MINUTES = 5
BAR_MS = BAR_MINUTES * 60_000
OPEN_MINUTE = 9 * 60 + 30
FLATTEN_MINUTE = 15 * 60 + 45
EARLY_FLATTEN_MINUTE = 12 * 60 + 45
DEFAULT_SWEEP_END_MINUTE = 12 * 60
FULL_SESSION_SWEEP_END_MINUTE = 14 * 60 + 30
SETUP_CUTOFF_MINUTE = 14 * 60 + 30
TICK_SIZE = 0.01
MIN_RISK_DOLLARS = 0.02
MAX_BARS_SWEEP_TO_FVG = 12  # 60 minutes from sweep bar to FVG completion
WEEKLY_FIRST = "2010-06-04"
ZERO_DTE_FIRST = "2022-11-28"
EULER_GAMMA = 0.5772156649015329
MAX_NLV_RISK_PCT = 0.02


@dataclass(frozen=True)
class Bar5m:
    t_ms: float
    day: str
    minute: int
    open: float
    high: float
    low: float
    close: float
    volume: float


@dataclass(frozen=True)
class DailyBar:
    day: str
    open: float
    high: float
    low: float
    close: float
    early_close: bool
    discontinuous_prev: bool


@dataclass(frozen=True)
class BarH1:
    day: str
    start_minute: int
    open_ms: float
    close_ms: float
    open: float
    high: float
    low: float
    close: float


@dataclass(frozen=True)
class SessionDay:
    day: str
    day_idx: int
    early_close: bool
    discontinuous_prev: bool
    bars: tuple[Bar5m, ...]


@dataclass(frozen=True)
class Pivot:
    idx: int
    confirm_idx: int
    price: float
    kind: str  # "high" | "low"


@dataclass(frozen=True)
class StrategyConfig:
    variant: str = "A_near"  # A_near | A_mid | A_touch | B_reclaim | C_nofilter | D_delay
    daily_pivot_k: int = 2
    h1_pivot_k: int = 2
    h1_lookback: int = 25
    sweep_end_minute: int = DEFAULT_SWEEP_END_MINUTE
    target_mode: str = "pdhl"  # pdhl | 2R | 3R
    min_fvg_gap: float = TICK_SIZE
    stop_buffer: float = TICK_SIZE
    cost_mult: float = 1.0
    slippage_bps: float = IBKR_SLIPPAGE_BPS


@dataclass(frozen=True)
class TradeRecord:
    symbol: str
    variant: str
    day: str
    side: int  # +1 long, -1 short
    entry_bar_idx: int
    exit_bar_idx: int
    entry_minute: int
    exit_minute: int
    entry_ms: float
    exit_ms: float
    entry_price: float
    exit_price: float
    stop_price: float
    target_price: float
    exit_reason: str  # "tp" | "sl" | "sl_entry_bar" | "eod"
    gross_bps: float
    cost_bps: float
    net_bps: float
    risk_bps: float
    gross_r: float
    net_r: float
    swept_level: float
    sweep_extreme: float


@dataclass(frozen=True)
class SetupOutcome:
    symbol: str
    variant: str
    day: str
    side: int
    status: str  # "filled" | "missed_tp" | "missed_sl" | "missed_eod" | "target_passed"
    swept_level: float
    limit_price: float | None
    target_price: float | None


@dataclass(frozen=True)
class OptionTradeResult:
    symbol: str
    form: str  # "weekly" | "0DTE"
    day: str
    side: int
    expiry: str
    long_strike: float
    short_strike: float
    width: float
    entry_debit: float
    exit_value: float
    entry_fee: float
    exit_fee: float
    max_loss: float
    contracts: int
    pnl_dollars: float
    nlv_return_bps: float
    risk_return_r: float
    cost_drag_underlying_bps: float
    underlying_net_bps: float


def build_sessions(bars: SessionBars) -> tuple[list[SessionDay], list[DailyBar], list[BarH1]]:
    """Build strictly ordered ET RTH sessions, daily bars, and RTH-anchored H1 bars."""
    times = local_times(bars.t)
    grouped: dict[str, list[Bar5m]] = defaultdict(list)
    for (day, minute), t, o, h, low, c, v in zip(times, bars.t, bars.o, bars.h, bars.l, bars.c, bars.v):
        grouped[day].append(Bar5m(t_ms=float(t), day=day, minute=minute, open=float(o),
                                  high=float(h), low=float(low), close=float(c), volume=float(v)))

    sessions: list[SessionDay] = []
    daily_bars: list[DailyBar] = []
    h1_bars: list[BarH1] = []
    prev_day_date: date | None = None
    prev_close: float | None = None

    for day_idx, day in enumerate(sorted(grouped)):
        day_bars = tuple(sorted(grouped[day], key=lambda b: b.t_ms))
        d_obj = date.fromisoformat(day)
        early = is_early_close(d_obj)
        # Flag if the previous session was skipped due to a big gap/split or >10 calendar days missing.
        discontinuous = False
        if prev_day_date is not None and prev_close is not None and prev_close > 0:
            if (d_obj - prev_day_date).days > 10 or abs(day_bars[0].open / prev_close - 1.0) > 0.25:
                discontinuous = True
        prev_day_date = d_obj
        prev_close = day_bars[-1].close

        sessions.append(SessionDay(day=day, day_idx=day_idx, early_close=early,
                                   discontinuous_prev=discontinuous, bars=day_bars))
        daily_bars.append(DailyBar(
            day=day,
            open=day_bars[0].open,
            high=max(b.high for b in day_bars),
            low=min(b.low for b in day_bars),
            close=day_bars[-1].close,
            early_close=early,
            discontinuous_prev=discontinuous,
        ))

        # Build RTH-anchored H1 buckets: 09:30-10:30, 10:30-11:30, ..., 15:30-16:00.
        buckets: dict[int, list[Bar5m]] = defaultdict(list)
        for b in day_bars:
            if b.minute < OPEN_MINUTE:
                continue
            bucket_idx = (b.minute - OPEN_MINUTE) // 60
            start_min = OPEN_MINUTE + bucket_idx * 60
            buckets[start_min].append(b)
        for start_min in sorted(buckets):
            chunk = buckets[start_min]
            h1_bars.append(BarH1(
                day=day,
                start_minute=start_min,
                open_ms=chunk[0].t_ms,
                close_ms=chunk[-1].t_ms + BAR_MS,
                open=chunk[0].open,
                high=max(b.high for b in chunk),
                low=min(b.low for b in chunk),
                close=chunk[-1].close,
            ))

    return sessions, daily_bars, h1_bars


def find_fractal_pivots(highs: Sequence[float], lows: Sequence[float], k: int) -> tuple[list[Pivot], list[Pivot]]:
    """Find strict fractal swing highs and lows with explicit confirmation index `p + k`.

    A pivot at index `p` requires `k` bars on the left and `k` bars on the right.
    It is NEVER visible before bar `p + k` closes (`confirm_idx = p + k`).
    """
    if k < 1:
        raise ValueError("Pivot lag k must be >= 1")
    n = len(highs)
    if len(lows) != n:
        raise ValueError("highs and lows must have equal length")
    piv_highs: list[Pivot] = []
    piv_lows: list[Pivot] = []
    for p in range(k, n - k):
        hp = highs[p]
        if all(hp > highs[j] for j in range(p - k, p)) and all(hp > highs[j] for j in range(p + 1, p + k + 1)):
            piv_highs.append(Pivot(idx=p, confirm_idx=p + k, price=hp, kind="high"))
        lp = lows[p]
        if all(lp < lows[j] for j in range(p - k, p)) and all(lp < lows[j] for j in range(p + 1, p + k + 1)):
            piv_lows.append(Pivot(idx=p, confirm_idx=p + k, price=lp, kind="low"))
    return piv_highs, piv_lows


def precompute_daily_bias(daily_bars: Sequence[DailyBar], k_d: int = 2) -> list[int]:
    """Compute strictly causal daily HH/HL (+1), LH/LL (-1), or neutral (0) bias for each day `d`.

    Only pivots with `confirm_idx <= d - 1` (strictly confirmed by the prior session close) are used.
    """
    highs = [b.high for b in daily_bars]
    lows = [b.low for b in daily_bars]
    piv_highs, piv_lows = find_fractal_pivots(highs, lows, k_d)

    biases: list[int] = []
    hi_ptr = 0
    lo_ptr = 0
    seen_hi: list[Pivot] = []
    seen_lo: list[Pivot] = []
    for d in range(len(daily_bars)):
        cutoff = d - 1
        while hi_ptr < len(piv_highs) and piv_highs[hi_ptr].confirm_idx <= cutoff:
            seen_hi.append(piv_highs[hi_ptr])
            hi_ptr += 1
        while lo_ptr < len(piv_lows) and piv_lows[lo_ptr].confirm_idx <= cutoff:
            seen_lo.append(piv_lows[lo_ptr])
            lo_ptr += 1
        if len(seen_hi) < 2 or len(seen_lo) < 2:
            biases.append(0)
            continue
        hh = seen_hi[-1].price > seen_hi[-2].price
        hl = seen_lo[-1].price > seen_lo[-2].price
        lh = seen_hi[-1].price < seen_hi[-2].price
        ll = seen_lo[-1].price < seen_lo[-2].price
        if hh and hl:
            biases.append(1)
        elif lh and ll:
            biases.append(-1)
        else:
            biases.append(0)
    return biases


def precompute_h1_pivots(h1_bars: Sequence[BarH1], k_h: int = 2) -> tuple[list[Pivot], list[Pivot]]:
    """Find fractal pivots on completed H1 bars."""
    return find_fractal_pivots([b.high for b in h1_bars], [b.low for b in h1_bars], k_h)


def latest_h1_swing_before(
    h1_bars: Sequence[BarH1],
    piv_highs: Sequence[Pivot],
    piv_lows: Sequence[Pivot],
    as_of_ms: float,
    side: int,
    lookback_h1: int,
    ref_open: float | None = None,
) -> float | None:
    """Return the latest H1 fractal swing level strictly confirmed before `as_of_ms`.

    For bullish bias (`side == +1`), searches recent confirmed H1 pivot lows below `ref_open`
    (resting sell-side liquidity below the NY open). For bearish bias (`side == -1`), searches
    recent confirmed H1 pivot highs above `ref_open`.
    """
    # Find last completed H1 bar strictly closed at or before as_of_ms.
    last_completed = -1
    lo, hi = 0, len(h1_bars) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if h1_bars[mid].close_ms <= as_of_ms:
            last_completed = mid
            lo = mid + 1
        else:
            hi = mid - 1
    if last_completed < 0:
        return None
    min_pivot_idx = max(0, last_completed - lookback_h1 + 1)
    pivots = piv_lows if side == 1 else piv_highs

    # Binary search to rightmost pivot with confirm_idx <= last_completed.
    lo, hi = 0, len(pivots) - 1
    pos = -1
    while lo <= hi:
        mid = (lo + hi) // 2
        if pivots[mid].confirm_idx <= last_completed:
            pos = mid
            lo = mid + 1
        else:
            hi = mid - 1

    while pos >= 0:
        piv = pivots[pos]
        if piv.idx < min_pivot_idx:
            break
        if ref_open is None:
            return piv.price
        if side == 1 and piv.price < ref_open:
            return piv.price
        if side == -1 and piv.price > ref_open:
            return piv.price
        pos -= 1
    return None


def detect_fvg(bars: Sequence[Bar5m], idx: int, side: int, min_gap: float = TICK_SIZE) -> tuple[float, float] | None:
    """Detect a 3-candle M5 Fair Value Gap closing at bar `idx` (strictly causal).

    Bullish FVG: `bars[idx].low - bars[idx - 2].high >= min_gap` -> `(high[idx-2], low[idx])`.
    Bearish FVG: `bars[idx - 2].low - bars[idx].high >= min_gap` -> `(high[idx], low[idx-2])`.
    """
    if idx < 2 or idx >= len(bars):
        return None
    c1 = bars[idx - 2]
    c3 = bars[idx]
    if side == 1:
        gap = c3.low - c1.high
        if gap >= min_gap:
            return (c1.high, c3.low)
    else:
        gap = c1.low - c3.high
        if gap >= min_gap:
            return (c3.high, c1.low)
    return None


def _compute_target(side: int, entry_price: float, stop_price: float, pdh: float, pdl: float, target_mode: str) -> float | None:
    risk = abs(entry_price - stop_price)
    if risk < MIN_RISK_DOLLARS:
        return None
    if target_mode == "pdhl":
        tp = pdh if side == 1 else pdl
        if side == 1 and tp <= entry_price + TICK_SIZE:
            return None
        if side == -1 and tp >= entry_price - TICK_SIZE:
            return None
        return tp
    if target_mode == "2R":
        return entry_price + 2.0 * risk if side == 1 else entry_price - 2.0 * risk
    if target_mode == "3R":
        return entry_price + 3.0 * risk if side == 1 else entry_price - 3.0 * risk
    raise ValueError(f"Unknown target_mode: {target_mode!r}")


def _simulate_position_exit(
    bars: Sequence[Bar5m],
    entry_idx: int,
    entry_price: float,
    side: int,
    stop_price: float,
    target_price: float,
    flatten_minute: int,
    allow_same_bar_sl: bool,
) -> tuple[int, float, str]:
    """Simulate conservative trade exit from `entry_idx` onward.

    Conservative intrabar ordering:
    - On the entry bar itself: if `allow_same_bar_sl` and SL is touched, assume stopped out
      immediately on the entry bar (`sl_entry_bar`). TP is NEVER credited on the entry bar.
    - On each subsequent bar `m > entry_idx`:
      - If `bar.minute >= flatten_minute`, flatten at `bar.open` (`eod`).
      - Check SL BEFORE TP: if both are touched in the same bar, exit at SL (`sl`).
    """
    entry_bar = bars[entry_idx]
    if allow_same_bar_sl:
        if side == 1 and entry_bar.low <= stop_price:
            return entry_idx, min(entry_bar.open, stop_price) if entry_bar.open < stop_price else stop_price, "sl_entry_bar"
        if side == -1 and entry_bar.high >= stop_price:
            return entry_idx, max(entry_bar.open, stop_price) if entry_bar.open > stop_price else stop_price, "sl_entry_bar"

    for m in range(entry_idx + 1, len(bars)):
        b = bars[m]
        if b.minute >= flatten_minute:
            return m, b.open, "eod"
        if side == 1:
            if b.open <= stop_price:
                return m, b.open, "sl"
            if b.low <= stop_price:
                return m, stop_price, "sl"
            if b.open >= target_price:
                return m, b.open, "tp"
            if b.high >= target_price:
                return m, target_price, "tp"
        else:
            if b.open >= stop_price:
                return m, b.open, "sl"
            if b.high >= stop_price:
                return m, stop_price, "sl"
            if b.open <= target_price:
                return m, b.open, "tp"
            if b.low <= target_price:
                return m, target_price, "tp"

    last = bars[-1]
    return len(bars) - 1, last.close, "eod"


def _make_trade(
    symbol: str,
    variant: str,
    bars: Sequence[Bar5m],
    side: int,
    entry_idx: int,
    exit_idx: int,
    entry_price: float,
    exit_price: float,
    stop_price: float,
    target_price: float,
    exit_reason: str,
    spread_bps: float,
    cfg: StrategyConfig,
    swept_level: float,
    sweep_extreme: float,
) -> TradeRecord:
    gross_ret = (exit_price - entry_price) / entry_price if side == 1 else (entry_price - exit_price) / entry_price
    gross_bps = gross_ret * BPS
    # Round-trip cost: 2 * (half_spread + slippage) = spread + 2 * slippage, scaled by cost_mult.
    cost_bps = cfg.cost_mult * (spread_bps + 2.0 * cfg.slippage_bps)
    net_bps = gross_bps - cost_bps
    risk_bps = abs(entry_price - stop_price) / entry_price * BPS
    gross_r = gross_bps / risk_bps if risk_bps > 0 else 0.0
    net_r = net_bps / risk_bps if risk_bps > 0 else 0.0
    eb = bars[entry_idx]
    xb = bars[exit_idx]
    return TradeRecord(
        symbol=symbol,
        variant=variant,
        day=eb.day,
        side=side,
        entry_bar_idx=entry_idx,
        exit_bar_idx=exit_idx,
        entry_minute=eb.minute,
        exit_minute=xb.minute,
        entry_ms=eb.t_ms,
        exit_ms=xb.t_ms + BAR_MS,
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
        swept_level=swept_level,
        sweep_extreme=sweep_extreme,
    )


def simulate_session(
    symbol: str,
    session: SessionDay,
    prev_daily: DailyBar,
    daily_bias: int,
    h1_bars: Sequence[BarH1],
    h1_piv_highs: Sequence[Pivot],
    h1_piv_lows: Sequence[Pivot],
    spread_bps: float,
    cfg: StrategyConfig,
) -> tuple[TradeRecord | None, SetupOutcome | None]:
    """Simulate a single trading session strictly causally (at most one trade per day)."""
    if session.discontinuous_prev or len(session.bars) < 6:
        return None, None
    bars = session.bars
    flatten_min = EARLY_FLATTEN_MINUTE if session.early_close else FLATTEN_MINUTE
    sweep_end = min(cfg.sweep_end_minute, flatten_min - 30)
    setup_cutoff = min(SETUP_CUTOFF_MINUTE, flatten_min - 15)
    open_ms = bars[0].t_ms
    ref_open = bars[0].open
    pdh, pdl = prev_daily.high, prev_daily.low

    # Determine candidate side(s) and H1 swing level(s) strictly before 09:30 ET.
    if cfg.variant == "C_nofilter":
        long_lvl = latest_h1_swing_before(h1_bars, h1_piv_highs, h1_piv_lows, open_ms, 1, cfg.h1_lookback, ref_open)
        short_lvl = latest_h1_swing_before(h1_bars, h1_piv_highs, h1_piv_lows, open_ms, -1, cfg.h1_lookback, ref_open)
        side = 0
        swept_level: float | None = None
        sweep_idx = -1
        for i, b in enumerate(bars):
            if b.minute > sweep_end:
                break
            hit_long = long_lvl is not None and b.low < long_lvl
            hit_short = short_lvl is not None and b.high > short_lvl
            if hit_long and hit_short:
                # Ambiguous double-sweep bar: skip rather than guess intrabar order.
                return None, None
            if hit_long:
                side, swept_level, sweep_idx = 1, long_lvl, i
                break
            if hit_short:
                side, swept_level, sweep_idx = -1, short_lvl, i
                break
        if side == 0 or swept_level is None:
            return None, None
    else:
        if daily_bias == 0:
            return None, None
        side = daily_bias
        swept_level = latest_h1_swing_before(h1_bars, h1_piv_highs, h1_piv_lows, open_ms, side, cfg.h1_lookback, ref_open)
        if swept_level is None:
            return None, None
        sweep_idx = -1
        for i, b in enumerate(bars):
            if b.minute > sweep_end:
                break
            if (side == 1 and b.low < swept_level) or (side == -1 and b.high > swept_level):
                sweep_idx = i
                break
        if sweep_idx < 0:
            return None, None

    # Variant B (no-FVG reclaim close) & Variant D (reclaim + 1-bar execution delay leak check).
    if cfg.variant in ("B_reclaim", "D_delay"):
        sweep_extreme = bars[sweep_idx].low if side == 1 else bars[sweep_idx].high
        reclaim_idx = -1
        for i in range(sweep_idx, len(bars)):
            b = bars[i]
            if b.minute > setup_cutoff or i - sweep_idx > MAX_BARS_SWEEP_TO_FVG:
                break
            sweep_extreme = min(sweep_extreme, b.low) if side == 1 else max(sweep_extreme, b.high)
            if (side == 1 and b.close > swept_level) or (side == -1 and b.close < swept_level):
                reclaim_idx = i
                break
        if reclaim_idx < 0:
            return None, None
        entry_idx = reclaim_idx + (2 if cfg.variant == "D_delay" else 1)
        if entry_idx >= len(bars) or bars[entry_idx].minute >= flatten_min:
            return None, None
        entry_price = bars[entry_idx].open
        stop_price = sweep_extreme - cfg.stop_buffer if side == 1 else sweep_extreme + cfg.stop_buffer
        if (side == 1 and entry_price <= stop_price) or (side == -1 and entry_price >= stop_price):
            return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_sl", swept_level, entry_price, None)
        target_price = _compute_target(side, entry_price, stop_price, pdh, pdl, cfg.target_mode)
        if target_price is None:
            return None, SetupOutcome(symbol, cfg.variant, session.day, side, "target_passed", swept_level, entry_price, None)
        exit_idx, exit_price, exit_reason = _simulate_position_exit(
            bars, entry_idx, entry_price, side, stop_price, target_price, flatten_min, allow_same_bar_sl=True
        )
        trade = _make_trade(
            symbol, cfg.variant, bars, side, entry_idx, exit_idx, entry_price, exit_price,
            stop_price, target_price, exit_reason, spread_bps, cfg, swept_level, sweep_extreme,
        )
        return trade, SetupOutcome(symbol, cfg.variant, session.day, side, "filled", swept_level, entry_price, target_price)

    # Variants A_near, A_mid, A_touch, C_nofilter: M5 FVG confirmation + causal pullback limit entry.
    sweep_extreme = bars[sweep_idx].low if side == 1 else bars[sweep_idx].high
    fvg_idx = -1
    fvg_zone: tuple[float, float] | None = None
    for i in range(sweep_idx, len(bars)):
        b = bars[i]
        if b.minute > setup_cutoff or i - sweep_idx > MAX_BARS_SWEEP_TO_FVG:
            break
        sweep_extreme = min(sweep_extreme, b.low) if side == 1 else max(sweep_extreme, b.high)
        # Candle 1 (i-2) must start no earlier than sweep_idx - 1 so the FVG reflects post-sweep impulse.
        if i >= max(2, sweep_idx + 1):
            zone = detect_fvg(bars, i, side, cfg.min_fvg_gap)
            if zone is not None:
                fvg_idx = i
                fvg_zone = zone
                break
    if fvg_idx < 0 or fvg_zone is None:
        return None, None

    fvg_low, fvg_high = fvg_zone
    if cfg.variant == "A_mid":
        limit_price = 0.5 * (fvg_low + fvg_high)
    elif side == 1:
        limit_price = fvg_high  # near edge for long pullback
    else:
        limit_price = fvg_low  # near edge for short pullback

    stop_price = sweep_extreme - cfg.stop_buffer if side == 1 else sweep_extreme + cfg.stop_buffer
    if (side == 1 and limit_price <= stop_price) or (side == -1 and limit_price >= stop_price):
        return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_sl", swept_level, limit_price, None)
    target_price = _compute_target(side, limit_price, stop_price, pdh, pdl, cfg.target_mode)
    if target_price is None:
        return None, SetupOutcome(symbol, cfg.variant, session.day, side, "target_passed", swept_level, limit_price, None)

    require_trade_through = cfg.variant != "A_touch"
    fill_thresh = (limit_price - TICK_SIZE) if (side == 1 and require_trade_through) else (
        (limit_price + TICK_SIZE) if (side == -1 and require_trade_through) else limit_price
    )

    # Strictly causal: resting limit activates on bar fvg_idx + 1.
    for j in range(fvg_idx + 1, len(bars)):
        b = bars[j]
        if b.minute >= flatten_min:
            return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_eod", swept_level, limit_price, target_price)

        if side == 1:
            # Check if open already gaps beyond TP before filling (missed trade!).
            if b.open >= target_price:
                return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_tp", swept_level, limit_price, target_price)
            filled = b.low <= fill_thresh
            if filled:
                fill_price = min(b.open, limit_price)
                exit_idx, exit_price, exit_reason = _simulate_position_exit(
                    bars, j, fill_price, side, stop_price, target_price, flatten_min, allow_same_bar_sl=True
                )
                trade = _make_trade(
                    symbol, cfg.variant, bars, side, j, exit_idx, fill_price, exit_price,
                    stop_price, target_price, exit_reason, spread_bps, cfg, swept_level, sweep_extreme,
                )
                return trade, SetupOutcome(symbol, cfg.variant, session.day, side, "filled", swept_level, limit_price, target_price)
            # Not filled on this bar: check if price invalidated SL or hit TP without filling us.
            if b.low <= stop_price:
                return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_sl", swept_level, limit_price, target_price)
            if b.high >= target_price:
                return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_tp", swept_level, limit_price, target_price)
        else:
            if b.open <= target_price:
                return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_tp", swept_level, limit_price, target_price)
            filled = b.high >= fill_thresh
            if filled:
                fill_price = max(b.open, limit_price)
                exit_idx, exit_price, exit_reason = _simulate_position_exit(
                    bars, j, fill_price, side, stop_price, target_price, flatten_min, allow_same_bar_sl=True
                )
                trade = _make_trade(
                    symbol, cfg.variant, bars, side, j, exit_idx, fill_price, exit_price,
                    stop_price, target_price, exit_reason, spread_bps, cfg, swept_level, sweep_extreme,
                )
                return trade, SetupOutcome(symbol, cfg.variant, session.day, side, "filled", swept_level, limit_price, target_price)
            if b.high >= stop_price:
                return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_sl", swept_level, limit_price, target_price)
            if b.low <= target_price:
                return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_tp", swept_level, limit_price, target_price)

    return None, SetupOutcome(symbol, cfg.variant, session.day, side, "missed_eod", swept_level, limit_price, target_price)


def run_symbol_backtest(
    symbol: str,
    sessions: Sequence[SessionDay],
    daily_bars: Sequence[DailyBar],
    h1_bars: Sequence[BarH1],
    spread_bps: float,
    cfg: StrategyConfig,
    daily_biases: Sequence[int] | None = None,
    h1_pivots: tuple[list[Pivot], list[Pivot]] | None = None,
) -> tuple[list[TradeRecord], list[SetupOutcome]]:
    """Run one variant over all sessions of a single symbol."""
    biases = list(daily_biases) if daily_biases is not None else precompute_daily_bias(daily_bars, cfg.daily_pivot_k)
    h1_hi, h1_lo = h1_pivots if h1_pivots is not None else precompute_h1_pivots(h1_bars, cfg.h1_pivot_k)
    trades: list[TradeRecord] = []
    outcomes: list[SetupOutcome] = []
    for d_idx in range(1, len(sessions)):
        trade, outcome = simulate_session(
            symbol, sessions[d_idx], daily_bars[d_idx - 1], biases[d_idx],
            h1_bars, h1_hi, h1_lo, spread_bps, cfg,
        )
        if outcome is not None:
            outcomes.append(outcome)
        if trade is not None:
            trades.append(trade)
    return trades, outcomes


def _norm_cdf(x: float) -> float:
    return 0.5 * math.erfc(-x / math.sqrt(2.0))


def _norm_ppf(p: float) -> float:
    """Acklam's rational approximation for standard normal inverse CDF."""
    if not (0.0 < p < 1.0):
        raise ValueError("p must be in (0, 1)")
    a = (-3.969683028665376e01, 2.209460984245205e02, -2.759285104469687e02,
         1.383577518672690e02, -3.066479806614716e01, 2.506628277459239e00)
    b = (-5.447609879822406e01, 1.615858368580409e02, -1.556989798598866e02,
         6.680131188771972e01, -1.328068155288572e01)
    c = (-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e00,
         -2.549732539343734e00, 4.374664141464968e00, 2.938163982698783e00)
    d = (7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e00, 3.754408661907416e00)
    plow, phigh = 0.02425, 1.0 - 0.02425
    if p < plow:
        q = math.sqrt(-2.0 * math.log(p))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    if p <= phigh:
        q = p - 0.5
        r = q * q
        return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (
            ((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0
        )
    q = math.sqrt(-2.0 * math.log(1.0 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
        (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
    )


def deflated_sharpe_ratio(daily_returns: Sequence[float], n_trials: int, sr_var_trials: float | None = None) -> float:
    """Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio probability in [0, 1].

    Uses observed daily returns (including zero-return flat days) and explicit `n_trials`.
    When `sr_var_trials` is None, uses the standard sampling variance proxy `1.0 / n`
    (`sr_std = 1 / sqrt(n)`) for daily Sharpe ratios when `n_trials > 1`.
    """
    n = len(daily_returns)
    if n < 5:
        return 0.0
    mean = sum(daily_returns) / n
    diffs = [r - mean for r in daily_returns]
    var = sum(d * d for d in diffs) / (n - 1)
    if var <= 0:
        return 0.0
    std = math.sqrt(var)
    sr_daily = mean / std
    m3 = sum((d / std) ** 3 for d in diffs) / n
    m4 = sum((d / std) ** 4 for d in diffs) / n  # raw kurtosis (normal = 3)

    if n_trials <= 1:
        sr_star = 0.0
    else:
        z1 = _norm_ppf(1.0 - 1.0 / n_trials)
        z2 = _norm_ppf(1.0 - 1.0 / (n_trials * math.e))
        # Expected max Sharpe under null: sqrt(V[{SR}]) * ((1-gamma)*Z1 + gamma*Z2)
        sr_std = math.sqrt(sr_var_trials) if (sr_var_trials is not None and sr_var_trials > 0) else (1.0 / math.sqrt(n))
        sr_star = sr_std * ((1.0 - EULER_GAMMA) * z1 + EULER_GAMMA * z2)

    denom_sq = 1.0 - m3 * sr_daily + ((m4 - 1.0) / 4.0) * (sr_daily ** 2)
    if denom_sq <= 1e-12:
        return 0.0
    z_stat = (sr_daily - sr_star) * math.sqrt(n - 1) / math.sqrt(denom_sq)
    return _norm_cdf(z_stat)


def compute_metrics(
    trades: Sequence[TradeRecord],
    session_days: Sequence[str],
    outcomes: Sequence[SetupOutcome] = (),
    n_trials: int = 1,
    basket_scale: float = 1.0,
) -> dict[str, Any]:
    """Compute comprehensive trade-level and chronological daily-series metrics."""
    n = len(trades)
    day_set = set(session_days)
    # Outcomes summary (fill rate & adverse selection).
    valid_outcomes = [o for o in outcomes if o.day in day_set and o.status != "target_passed"]
    filled_outcomes = [o for o in valid_outcomes if o.status == "filled"]
    unfilled_outcomes = [o for o in valid_outcomes if o.status != "filled"]
    missed_tp = sum(1 for o in unfilled_outcomes if o.status == "missed_tp")
    fill_rate = (len(filled_outcomes) / len(valid_outcomes)) if valid_outcomes else 0.0
    missed_tp_rate = (missed_tp / len(unfilled_outcomes)) if unfilled_outcomes else 0.0

    if n == 0:
        return {
            "trades": 0, "longs": 0, "shorts": 0, "setups": len(valid_outcomes),
            "fill_rate": round(fill_rate, 4), "missed_tp_count": missed_tp,
            "missed_tp_rate": round(missed_tp_rate, 4), "win_rate": 0.0, "profit_factor": 0.0,
            "expectancy_bps": 0.0, "gross_expectancy_bps": 0.0, "avg_cost_bps": 0.0,
            "expectancy_r": 0.0, "total_net_bps": 0.0, "total_net_r": 0.0,
            "sharpe": 0.0, "sortino": 0.0, "max_dd_bps": 0.0, "max_dd_r": 0.0,
            "t_stat": 0.0, "p_value": 1.0, "dsr": 0.0, "tp_exits": 0, "sl_exits": 0, "eod_exits": 0,
        }

    net_bps_list = [t.net_bps for t in trades]
    gross_bps_list = [t.gross_bps for t in trades]
    net_r_list = [t.net_r for t in trades]
    wins = [x for x in net_bps_list if x > 0]
    losses = [x for x in net_bps_list if x < 0]
    gross_profit = sum(wins)
    gross_loss = abs(sum(losses))
    pf = (gross_profit / gross_loss) if gross_loss > 0 else (99.0 if gross_profit > 0 else 0.0)
    win_rate = len(wins) / n
    exp_bps = sum(net_bps_list) / n
    gross_exp_bps = sum(gross_bps_list) / n
    avg_cost = sum(t.cost_bps for t in trades) / n
    exp_r = sum(net_r_list) / n

    # Chronological equity curve & max drawdown in bps (scaled by basket_scale) and R.
    ordered = sorted(trades, key=lambda t: (t.day, t.entry_ms, t.symbol))
    eq_bps = peak_bps = max_dd_bps = 0.0
    eq_r = peak_r = max_dd_r = 0.0
    for t in ordered:
        eq_bps += t.net_bps * basket_scale
        peak_bps = max(peak_bps, eq_bps)
        max_dd_bps = max(max_dd_bps, peak_bps - eq_bps)
        eq_r += t.net_r * basket_scale
        peak_r = max(peak_r, eq_r)
        max_dd_r = max(max_dd_r, peak_r - eq_r)
    # Trade-level t-stat and two-sided normal p-value.
    if n >= 2:
        sd_trade = statistics.stdev(net_bps_list)
        t_stat = (exp_bps / (sd_trade / math.sqrt(n))) if sd_trade > 0 else 0.0
        p_value = 2.0 * (1.0 - _norm_cdf(abs(t_stat)))
    else:
        t_stat, p_value = 0.0, 1.0

    # Daily return series (scaled by basket_scale; 0 on flat days).
    by_day: dict[str, float] = defaultdict(float)
    for t in ordered:
        if t.day in day_set:
            by_day[t.day] += (t.net_bps / BPS) * basket_scale
    daily_rets = [by_day.get(d, 0.0) for d in session_days]
    if len(daily_rets) >= 2:
        mean_d = sum(daily_rets) / len(daily_rets)
        sd_d = statistics.stdev(daily_rets)
        sharpe = (mean_d / sd_d * math.sqrt(252.0)) if sd_d > 0 else 0.0
        downside = [min(0.0, r) for r in daily_rets]
        down_rms = math.sqrt(sum(r * r for r in downside) / len(daily_rets))
        sortino = (mean_d / down_rms * math.sqrt(252.0)) if down_rms > 0 else 0.0
    else:
        sharpe, sortino = 0.0, 0.0

    dsr = deflated_sharpe_ratio(daily_rets, n_trials=n_trials)
    tp_exits = sum(1 for t in trades if t.exit_reason == "tp")
    sl_exits = sum(1 for t in trades if t.exit_reason in ("sl", "sl_entry_bar"))
    eod_exits = sum(1 for t in trades if t.exit_reason == "eod")

    return {
        "trades": n,
        "longs": sum(1 for t in trades if t.side == 1),
        "shorts": sum(1 for t in trades if t.side == -1),
        "setups": len(valid_outcomes),
        "fill_rate": round(fill_rate, 4),
        "missed_tp_count": missed_tp,
        "missed_tp_rate": round(missed_tp_rate, 4),
        "win_rate": round(win_rate, 4),
        "profit_factor": round(pf, 3),
        "expectancy_bps": round(exp_bps, 2),
        "gross_expectancy_bps": round(gross_exp_bps, 2),
        "avg_cost_bps": round(avg_cost, 2),
        "expectancy_r": round(exp_r, 4),
        "total_net_bps": round(sum(net_bps_list), 1),
        "total_net_r": round(sum(net_r_list), 2),
        "sharpe": round(sharpe, 3),
        "sortino": round(sortino, 3),
        "max_dd_bps": round(max_dd_bps, 1),
        "max_dd_r": round(max_dd_r, 2),
        "t_stat": round(t_stat, 2),
        "p_value": round(p_value, 4),
        "dsr": round(dsr, 4),
        "tp_exits": tp_exits,
        "sl_exits": sl_exits,
        "eod_exits": eod_exits,
    }


def _grid_strike(value: float, step: float) -> float:
    return round(round(value / step) * step, 6)


def price_trade_zero_dte(trade: TradeRecord, market: Market) -> Spread | str:
    """Price same-day 0DTE debit vertical on Vertex's house Black-Scholes + smile model."""
    if trade.day < ZERO_DTE_FIRST or trade.symbol not in ("SPY", "QQQ"):
        return "before daily expiries"
    event = OptionEvent(market=trade.symbol, twin=trade.symbol,
                        side="long" if trade.side > 0 else "short", entry_ms=trade.entry_ms)
    prev = previous_index(market, trade.day)
    if prev is None:
        return "no previous close"
    if (date.fromisoformat(trade.day) - date.fromisoformat(market.dates[prev])).days > MAX_IV_AGE_DAYS:
        return "stale IV"
    level, rate = market.iv_index[prev], market.rate[prev]
    if level is None or rate is None:
        return "no IV or rate"
    symbol = trade.symbol
    right = "call" if trade.side > 0 else "put"
    expiry = date.fromisoformat(trade.day)
    q = om.DIVIDEND_YIELD.get(symbol, 0.0)
    slope = om.SKEW[symbol]
    atm = om.atm_iv(IV_INDEX[symbol], level)
    step = om.strike_step(trade.entry_price)
    long_strike = _grid_strike(trade.entry_price, step)
    if right == "call":
        short_strike = max(round(long_strike + step, 6), _grid_strike(trade.target_price, step))
    else:
        short_strike = min(round(long_strike - step, 6), _grid_strike(trade.target_price, step))
    width = round(abs(short_strike - long_strike), 6)

    def legs(spot: float, t: float) -> tuple[float, float]:
        if t <= 0:
            return om.intrinsic(right, spot, long_strike), om.intrinsic(right, spot, short_strike)
        return (
            om.bs_price(right, spot, long_strike, t, rate, q, om.smile_iv(atm, spot, long_strike, t, slope)),
            om.bs_price(right, spot, short_strike, t, rate, q, om.smile_iv(atm, spot, short_strike, t, slope)),
        )

    long_mid, short_mid = legs(trade.entry_price, years_to_close(trade.entry_ms, expiry))
    entry_price = instrument_value("debit", long_mid, short_mid, width)
    if entry_price <= 0:
        return "no premium"
    x_long, x_short = legs(trade.exit_price, years_to_close(trade.exit_ms, expiry))
    exit_price = instrument_value("debit", x_long, x_short, width)
    entry_fee = round(om.leg_cost(symbol, long_mid) + om.leg_cost(symbol, short_mid), 2)
    worst_exit = worst_exit_cost(symbol, width)
    exit_fee = min(round(om.leg_cost(symbol, x_long) + om.leg_cost(symbol, x_short), 2), worst_exit)
    return Spread(
        event=event, day=trade.day, expiry=expiry.isoformat(), right=right,
        long_strike=long_strike, short_strike=short_strike, width=width,
        entry_spot=trade.entry_price, exit_spot=trade.exit_price, exit_ms=trade.exit_ms,
        entry_price=entry_price, exit_price=exit_price, entry_fee=entry_fee, exit_fee=exit_fee,
        max_loss=round(entry_price + entry_fee + worst_exit, 2), premium=abs(long_mid - short_mid),
        iv=atm, rate=rate,
    )


def evaluate_options_twin(
    trades: Sequence[TradeRecord],
    market: Market,
    form: str = "weekly",
    account_nlv: float = 100_000.0,
) -> tuple[list[OptionTradeResult], dict[str, int]]:
    """Translate underlying trades to defined-risk debit verticals sized <= 2% NLV max loss."""
    results: list[OptionTradeResult] = []
    skipped: dict[str, int] = defaultdict(int)
    max_risk_dollars = account_nlv * MAX_NLV_RISK_PCT

    for tr in trades:
        if form == "weekly":
            if tr.day < WEEKLY_FIRST:
                skipped["before weekly expiries"] += 1
                continue
            ev = OptionEvent(market=tr.symbol, twin=tr.symbol,
                             side="long" if tr.side > 0 else "short", entry_ms=tr.entry_ms)
            sp = price_at(ev, tr.entry_price, tr.exit_ms, tr.exit_price, market)
        elif form == "0DTE":
            sp = price_trade_zero_dte(tr, market)
        else:
            raise ValueError(f"Unknown option form: {form!r}")

        if isinstance(sp, str):
            skipped[sp] += 1
            continue
        if sp.max_loss <= 0:
            skipped["non-positive max_loss"] += 1
            continue
        contracts = int(max_risk_dollars // sp.max_loss)
        if contracts < 1:
            skipped["max_loss exceeds 2% NLV"] += 1
            continue
        per_contract_pnl = (sp.exit_price - sp.entry_price) - (sp.entry_fee + sp.exit_fee)
        pnl_dollars = per_contract_pnl * contracts
        nlv_ret_bps = pnl_dollars / account_nlv * BPS
        risk_r = per_contract_pnl / sp.max_loss
        # Express round-trip option cost drag in bps of 100-share underlying notional per contract.
        cost_drag_bps = (sp.entry_fee + sp.exit_fee) / (tr.entry_price * om.MULTIPLIER) * BPS
        results.append(OptionTradeResult(
            symbol=tr.symbol, form=form, day=tr.day, side=tr.side, expiry=sp.expiry,
            long_strike=sp.long_strike, short_strike=sp.short_strike, width=sp.width,
            entry_debit=sp.entry_price, exit_value=sp.exit_price,
            entry_fee=sp.entry_fee, exit_fee=sp.exit_fee, max_loss=sp.max_loss,
            contracts=contracts, pnl_dollars=round(pnl_dollars, 2),
            nlv_return_bps=round(nlv_ret_bps, 2), risk_return_r=round(risk_r, 4),
            cost_drag_underlying_bps=round(cost_drag_bps, 2),
            underlying_net_bps=round(tr.net_bps, 2),
        ))
    return results, dict(skipped)


def summarize_options_results(results: Sequence[OptionTradeResult], session_days: Sequence[str]) -> dict[str, Any]:
    n = len(results)
    if n == 0:
        return {
            "trades": 0, "win_rate": 0.0, "profit_factor": 0.0,
            "avg_risk_r": 0.0, "avg_nlv_bps": 0.0, "total_nlv_pct": 0.0,
            "avg_cost_drag_bps": 0.0, "median_cost_drag_bps": 0.0,
            "sharpe": 0.0, "max_dd_pct": 0.0,
        }
    pnls = [r.nlv_return_bps for r in results]
    wins = [x for x in pnls if x > 0]
    losses = [x for x in pnls if x < 0]
    pf = (sum(wins) / abs(sum(losses))) if losses else (99.0 if wins else 0.0)
    drags = [r.cost_drag_underlying_bps for r in results]

    day_set = set(session_days)
    by_day: dict[str, float] = defaultdict(float)
    for r in results:
        if r.day in day_set:
            by_day[r.day] += r.nlv_return_bps / BPS
    daily = [by_day.get(d, 0.0) for d in session_days]
    sharpe = 0.0
    if len(daily) >= 2:
        sd = statistics.stdev(daily)
        if sd > 0:
            sharpe = (sum(daily) / len(daily)) / sd * math.sqrt(252.0)

    ordered_opt = sorted(results, key=lambda r: (r.day, r.symbol))
    eq = peak = max_dd = 0.0
    for r in ordered_opt:
        eq += r.nlv_return_bps / 100.0  # percent of NLV
        peak = max(peak, eq)
        max_dd = max(max_dd, peak - eq)
    return {
        "trades": n,
        "win_rate": round(len(wins) / n, 4),
        "profit_factor": round(pf, 3),
        "avg_risk_r": round(sum(r.risk_return_r for r in results) / n, 4),
        "avg_nlv_bps": round(sum(pnls) / n, 2),
        "total_nlv_pct": round(sum(pnls) / 100.0, 2),
        "avg_cost_drag_bps": round(sum(drags) / n, 2),
        "median_cost_drag_bps": round(statistics.median(drags), 2),
        "sharpe": round(sharpe, 3),
        "max_dd_pct": round(max_dd, 2),
    }


def run_full_study(
    symbols: Sequence[str] = ETF_TWINS,
    ibkr_root: Path | None = None,
    qc_root: Path | None = None,
) -> dict[str, Any]:
    """Execute the complete Daily Sweep historical study across all 7 Core ETFs."""
    cut_ms = ibkr_cut_ms(ibkr_root)
    cut_day = datetime.fromtimestamp(cut_ms / 1000.0, UTC).strftime("%Y-%m-%d")
    holdout_start = "2022-01-01"

    # Total trials tested across all variants/sensitivities for DSR multiple-testing adjustment:
    # 6 core variants (A_near, A_mid, A_touch, B_reclaim, C_nofilter, D_delay)
    # + 7 sensitivities (A_near_2R, A_near_3R, A_near_full_session, A_near_kd1, A_near_kd3,
    #   B_reclaim_2R, B_reclaim_full_session) = 13 strategies * 7 ETFs = 91 trials.
    n_trials_per_symbol = 13
    n_trials_total = n_trials_per_symbol * len(symbols)

    dataset_info: dict[str, Any] = {}
    core_variants = ("A_near", "A_mid", "A_touch", "B_reclaim", "C_nofilter", "D_delay")
    per_symbol: dict[str, Any] = {}
    pooled_trades: dict[str, list[TradeRecord]] = defaultdict(list)
    pooled_outcomes: dict[str, list[SetupOutcome]] = defaultdict(list)
    all_days_union: set[str] = set()
    walkforward_yearly: dict[str, dict[str, list[TradeRecord]]] = defaultdict(lambda: defaultdict(list))
    walkforward_days: dict[str, set[str]] = defaultdict(set)
    options_summary: dict[str, Any] = {"weekly": {}, "0DTE": {}}
    pooled_options: dict[str, list[OptionTradeResult]] = defaultdict(list)

    for sym in symbols:
        bars = load_bars(sym, root=ibkr_root, source=IBKR, cache=True)
        spread_bps, spread_origin = ibkr_spread(sym, root=ibkr_root)
        sessions, daily_bars, h1_bars = build_sessions(bars)
        sym_days = [s.day for s in sessions]
        all_days_union.update(sym_days)
        for d in sym_days:
            walkforward_days[d[:4]].add(d)

        is_days = [d for d in sym_days if d <= cut_day]
        oos_days = [d for d in sym_days if d > cut_day]
        holdout_days = [d for d in sym_days if d >= holdout_start]

        dataset_info[sym] = {
            "m5_bars": len(bars),
            "sessions": len(sessions),
            "h1_bars": len(h1_bars),
            "first_day": sym_days[0],
            "last_day": sym_days[-1],
            "is_sessions": len(is_days),
            "oos_sessions": len(oos_days),
            "holdout_sessions": len(holdout_days),
            "spread_bps": round(spread_bps, 3),
            "spread_origin": spread_origin,
            "roundtrip_cost_1x_bps": round(spread_bps + 2.0 * IBKR_SLIPPAGE_BPS, 3),
        }

        biases_k2 = precompute_daily_bias(daily_bars, k_d=2)
        h1_pivs_k2 = precompute_h1_pivots(h1_bars, k_h=2)
        sym_out: dict[str, Any] = {"variants": {}, "sensitivities": {}, "cost_stress": {}}

        for v in core_variants:
            cfg = StrategyConfig(variant=v)
            trades, outcomes = run_symbol_backtest(
                sym, sessions, daily_bars, h1_bars, spread_bps, cfg,
                daily_biases=biases_k2, h1_pivots=h1_pivs_k2,
            )
            pooled_trades[v].extend(trades)
            pooled_outcomes[v].extend(outcomes)
            for t in trades:
                walkforward_yearly[v][t.day[:4]].append(t)

            is_tr = [t for t in trades if t.day <= cut_day]
            oos_tr = [t for t in trades if t.day > cut_day]
            hold_tr = [t for t in trades if t.day >= holdout_start]
            long_tr = [t for t in trades if t.side == 1]
            short_tr = [t for t in trades if t.side == -1]

            sym_out["variants"][v] = {
                "full": compute_metrics(trades, sym_days, outcomes, n_trials=n_trials_per_symbol),
                "is": compute_metrics(is_tr, is_days, outcomes, n_trials=n_trials_per_symbol),
                "oos": compute_metrics(oos_tr, oos_days, outcomes, n_trials=n_trials_per_symbol),
                "holdout_2022_2026": compute_metrics(hold_tr, holdout_days, outcomes, n_trials=n_trials_per_symbol),
                "long": compute_metrics(long_tr, sym_days, [], n_trials=1),
                "short": compute_metrics(short_tr, sym_days, [], n_trials=1),
            }

        # Cost stress on A_near and B_reclaim.
        for v in ("A_near", "B_reclaim"):
            sym_out["cost_stress"][v] = {}
            for mult in (0.0, 1.0, 2.0, 3.0):
                cfg = StrategyConfig(variant=v, cost_mult=mult)
                tr, oc = run_symbol_backtest(sym, sessions, daily_bars, h1_bars, spread_bps, cfg,
                                             daily_biases=biases_k2, h1_pivots=h1_pivs_k2)
                oos_tr = [t for t in tr if t.day > cut_day]
                sym_out["cost_stress"][v][f"{mult:.0f}x"] = {
                    "full": compute_metrics(tr, sym_days, oc, n_trials=1),
                    "oos": compute_metrics(oos_tr, oos_days, oc, n_trials=1),
                }

        # Sensitivities on A_near & B_reclaim: fixed 2R/3R, full-session window, pivot lag k=1/3.
        sens_specs = [
            ("A_near_2R", StrategyConfig(variant="A_near", target_mode="2R")),
            ("A_near_3R", StrategyConfig(variant="A_near", target_mode="3R")),
            ("A_near_full_session", StrategyConfig(variant="A_near", sweep_end_minute=FULL_SESSION_SWEEP_END_MINUTE)),
            ("A_near_kd1", StrategyConfig(variant="A_near", daily_pivot_k=1)),
            ("A_near_kd3", StrategyConfig(variant="A_near", daily_pivot_k=3)),
            ("B_reclaim_2R", StrategyConfig(variant="B_reclaim", target_mode="2R")),
            ("B_reclaim_full_session", StrategyConfig(variant="B_reclaim", sweep_end_minute=FULL_SESSION_SWEEP_END_MINUTE)),
        ]
        for s_name, scfg in sens_specs:
            b_use = biases_k2 if scfg.daily_pivot_k == 2 else precompute_daily_bias(daily_bars, scfg.daily_pivot_k)
            tr, oc = run_symbol_backtest(sym, sessions, daily_bars, h1_bars, spread_bps, scfg,
                                         daily_biases=b_use, h1_pivots=h1_pivs_k2)
            oos_tr = [t for t in tr if t.day > cut_day]
            sym_out["sensitivities"][s_name] = {
                "full": compute_metrics(tr, sym_days, oc, n_trials=n_trials_per_symbol),
                "oos": compute_metrics(oos_tr, oos_days, oc, n_trials=n_trials_per_symbol),
            }
            pooled_trades[s_name].extend(tr)
            pooled_outcomes[s_name].extend(oc)

        # Options-twin translation on primary A_near and ablation B_reclaim.
        market = load_market(sym, root=qc_root)
        for v in ("A_near", "B_reclaim"):
            tr_v, _ = run_symbol_backtest(sym, sessions, daily_bars, h1_bars, spread_bps,
                                          StrategyConfig(variant=v), daily_biases=biases_k2, h1_pivots=h1_pivs_k2)
            wk_res, wk_skip = evaluate_options_twin(tr_v, market, form="weekly")
            wk_days = [d for d in sym_days if d >= WEEKLY_FIRST]
            options_summary["weekly"].setdefault(v, {})[sym] = {
                **summarize_options_results(wk_res, wk_days),
                "skipped": wk_skip,
            }
            pooled_options[f"weekly:{v}"].extend(wk_res)
            if sym in ("SPY", "QQQ"):
                zd_res, zd_skip = evaluate_options_twin(tr_v, market, form="0DTE")
                zd_days = [d for d in sym_days if d >= ZERO_DTE_FIRST]
                options_summary["0DTE"].setdefault(v, {})[sym] = {
                    **summarize_options_results(zd_res, zd_days),
                    "skipped": zd_skip,
                }
                pooled_options[f"0DTE:{v}"].extend(zd_res)

        per_symbol[sym] = sym_out

    # Pooled Equal-Weight Basket across Core 7.
    all_days = sorted(all_days_union)
    is_all = [d for d in all_days if d <= cut_day]
    oos_all = [d for d in all_days if d > cut_day]
    hold_all = [d for d in all_days if d >= holdout_start]

    basket_scale = 1.0 / max(1, len(symbols))
    pooled_summary: dict[str, Any] = {}
    for key, trs in pooled_trades.items():
        ocs = pooled_outcomes[key]
        # Chronologically sorted equal-weight basket scaled by 1/len(symbols).
        pooled_summary[key] = {
            "full": compute_metrics(trs, all_days, ocs, n_trials=n_trials_total, basket_scale=basket_scale),
            "is": compute_metrics([t for t in trs if t.day <= cut_day], is_all, ocs, n_trials=n_trials_total, basket_scale=basket_scale),
            "oos": compute_metrics([t for t in trs if t.day > cut_day], oos_all, ocs, n_trials=n_trials_total, basket_scale=basket_scale),
            "holdout_2022_2026": compute_metrics([t for t in trs if t.day >= holdout_start], hold_all, ocs, n_trials=n_trials_total, basket_scale=basket_scale),
            "long": compute_metrics([t for t in trs if t.side == 1], all_days, [], n_trials=1, basket_scale=basket_scale),
            "short": compute_metrics([t for t in trs if t.side == -1], all_days, [], n_trials=1, basket_scale=basket_scale),
        }
    # Anchored yearly walk-forward breakdown (2005..2026) for A_near, A_mid, B_reclaim, C_nofilter.
    wf_table: dict[str, list[dict[str, Any]]] = {}
    for v in ("A_near", "A_mid", "A_touch", "B_reclaim", "C_nofilter"):
        rows = []
        for yr in sorted(walkforward_days):
            yr_days = sorted(walkforward_days[yr])
            yr_trs = walkforward_yearly[v].get(yr, [])
            m = compute_metrics(yr_trs, yr_days, [], n_trials=1)
            rows.append({
                "year": yr,
                "trades": m["trades"],
                "win_rate": m["win_rate"],
                "expectancy_bps": m["expectancy_bps"],
                "expectancy_r": m["expectancy_r"],
                "profit_factor": m["profit_factor"],
                "sharpe": m["sharpe"],
                "total_net_bps": m["total_net_bps"],
            })
        wf_table[v] = rows

    # Pooled options summary.
    options_summary["pooled"] = {
        "weekly:A_near": summarize_options_results(pooled_options["weekly:A_near"], [d for d in all_days if d >= WEEKLY_FIRST]),
        "weekly:B_reclaim": summarize_options_results(pooled_options["weekly:B_reclaim"], [d for d in all_days if d >= WEEKLY_FIRST]),
        "0DTE:A_near": summarize_options_results(pooled_options["0DTE:A_near"], [d for d in all_days if d >= ZERO_DTE_FIRST]),
        "0DTE:B_reclaim": summarize_options_results(pooled_options["0DTE:B_reclaim"], [d for d in all_days if d >= ZERO_DTE_FIRST]),
    }

    return {
        "meta": {
            "strategy": "Daily Sweep (IG reel Dac4OHfjg1g)",
            "data_source": "IBKR 5-minute RTH TRADES + BID_ASK (Core 7 ETF twins)",
            "is_oos_cut_day": cut_day,
            "holdout_start": holdout_start,
            "n_trials_per_symbol": n_trials_per_symbol,
            "n_trials_total": n_trials_total,
            "slippage_bps_per_side": IBKR_SLIPPAGE_BPS,
        },
        "dataset": dataset_info,
        "pooled": pooled_summary,
        "per_symbol": per_symbol,
        "walkforward_yearly": wf_table,
        "options_twin": options_summary,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run causal Daily Sweep backtest across Core 7 IBKR 5m ETFs.")
    parser.add_argument("--out", type=Path, required=True, help="Output JSON path (must be outside the repository).")
    parser.add_argument("--ibkr-root", type=Path, default=None, help="Optional override for IBKR 5m directory.")
    parser.add_argument("--qc-root", type=Path, default=None, help="Optional override for qc-ports IV/rate directory.")
    args = parser.parse_args(argv)

    resolved_out = args.out.resolve()
    if REPO_ROOT in resolved_out.parents:
        raise SystemExit(f"Refusing to write data JSON inside repository: {resolved_out}")

    results = run_full_study(ibkr_root=args.ibkr_root, qc_root=args.qc_root)
    resolved_out.parent.mkdir(parents=True, exist_ok=True)
    resolved_out.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"Wrote Daily Sweep backtest results to {resolved_out}")
    for v in ("A_near", "A_mid", "A_touch", "B_reclaim", "C_nofilter", "D_delay"):
        m_full = results["pooled"][v]["full"]
        m_oos = results["pooled"][v]["oos"]
        print(
            f"  {v:11s} | FULL: n={m_full['trades']:5d} WR={m_full['win_rate']*100:5.1f}% "
            f"PF={m_full['profit_factor']:5.2f} exp={m_full['expectancy_bps']:+6.2f}bp "
            f"({m_full['expectancy_r']:+.3f}R) SR={m_full['sharpe']:+.2f} DSR={m_full['dsr']:.3f} | "
            f"OOS: n={m_oos['trades']:4d} PF={m_oos['profit_factor']:5.2f} "
            f"exp={m_oos['expectancy_bps']:+6.2f}bp SR={m_oos['sharpe']:+.2f}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
