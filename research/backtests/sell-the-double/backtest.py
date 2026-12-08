"""Causal options backtest for the 'Sell the Double' exit rule on 12 blue-chip stocks.

Research only. Never places orders, arms trading, or modifies risk settings.

Reuses Vertex's Black-Scholes-Merton pricing, skew, and cost primitives from
``services/research/strategies/qc_ports/options.py``. Multi-year single-stock
historical option chains are not available in public Vertex archives; option
marks are priced with a strictly causal BSM + realized/VIX-anchored IV surface
calibrated to observed single-stock half-spreads from Vertex's option-chain
snapshots, with 0x/1x/2x spread and post-breakout IV-crush stress tests.
"""
from __future__ import annotations

import csv
import json
import math
import os
import random
import sys
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import Sequence

import importlib.util  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[3]
_OPTIONS_PATH = REPO_ROOT / "services" / "research" / "strategies" / "qc_ports" / "options.py"
_opt_spec = importlib.util.spec_from_file_location("vertex_qc_ports_options", _OPTIONS_PATH)
assert _opt_spec is not None and _opt_spec.loader is not None
_opt_mod = importlib.util.module_from_spec(_opt_spec)
_opt_spec.loader.exec_module(_opt_mod)

COMMISSION = _opt_mod.COMMISSION
MULTIPLIER = _opt_mod.MULTIPLIER
bs_delta = _opt_mod.bs_delta
bs_price = _opt_mod.bs_price
smile_iv = _opt_mod.smile_iv
strike_step = _opt_mod.strike_step

TECH_TICKERS: tuple[str, ...] = ("AAPL", "MSFT", "NVDA", "META", "GOOGL", "AVGO")
NON_TECH_TICKERS: tuple[str, ...] = ("DIS", "JPM", "UNH", "XOM", "COST", "CAT")
ALL_TICKERS: tuple[str, ...] = TECH_TICKERS + NON_TECH_TICKERS

SECTOR_MAP: dict[str, str] = {
    **{t: "Tech" for t in TECH_TICKERS},
    **{t: "Non-Tech" for t in NON_TECH_TICKERS},
}

DIVIDEND_YIELD: dict[str, float] = {
    "AAPL": 0.005,
    "MSFT": 0.008,
    "NVDA": 0.001,
    "META": 0.002,
    "GOOGL": 0.002,
    "AVGO": 0.015,
    "DIS": 0.008,
    "JPM": 0.025,
    "UNH": 0.015,
    "XOM": 0.035,
    "COST": 0.006,
    "CAT": 0.018,
}

# Observed median 30-90 DTE call half-spreads from Vertex option-chain snapshot 2026-12-07.
OBSERVED_HALF_SPREAD_SHORT: dict[str, float] = {
    "AAPL": 0.0149,
    "MSFT": 0.0135,
    "NVDA": 0.0055,
    "META": 0.0095,
    "GOOGL": 0.0190,
    "AVGO": 0.0181,
    "DIS": 0.0192,
    "JPM": 0.0253,
    "UNH": 0.0152,
    "XOM": 0.0558,
    "COST": 0.0334,
    "CAT": 0.0347,
}

# Observed median >= 250 DTE LEAPS call half-spreads from Vertex option-chain snapshot 2026-12-07.
OBSERVED_HALF_SPREAD_LEAPS: dict[str, float] = {
    "AAPL": 0.0050,
    "MSFT": 0.0078,
    "NVDA": 0.0050,
    "META": 0.0058,
    "GOOGL": 0.0098,
    "AVGO": 0.0105,
    "DIS": 0.0142,
    "JPM": 0.0103,
    "UNH": 0.0123,
    "XOM": 0.0120,
    "COST": 0.0275,
    "CAT": 0.0106,
}

# Call-wing skew slope (equity call wing from Vertex option-chain calibration).
CALL_SKEW_SLOPE = -0.20
# Variance risk premium multiplier (calibrated to median observed IV/HV60 ~1.12-1.15).
VRP_MULT = 1.12
MIN_HALF_SPREAD = 0.01
IV_FLOOR = 0.12
IV_CAP = 1.50

# Chronological walk-forward folds (zero fitted parameters -> pure OOS regime tests).
FOLDS: tuple[tuple[str, str, str], ...] = (
    ("F1_2011_2015", "2011-01-01", "2015-12-31"),
    ("F2_2016_2019", "2016-01-01", "2019-12-31"),
    ("F3_2020_2023", "2020-01-01", "2023-12-31"),
    ("F4_2024_2026_Holdout", "2024-01-01", "2026-12-31"),
)


@dataclass(frozen=True)
class Bar:
    date: str
    open: float
    high: float
    low: float
    close: float
    adj_close: float
    volume: float = 0.0


@dataclass(frozen=True)
class ContractSpec:
    name: str
    target_dte_cal: int
    otm_pct: float  # e.g., 0.025 = +2.5% OTM; -0.05 = 5% ITM for LEAPS
    nlv_cap_pct: float  # 0.02 for <365 DTE, 0.06 for >=365 DTE
    is_leaps: bool = False


@dataclass(frozen=True)
class ExitPolicy:
    id: str
    label: str
    trim_trigger_ret: float | None = None  # e.g., 1.0 = +100%
    trim_fraction: float = 0.0  # e.g., 0.50 = sell half
    stop_loss_ret: float | None = None  # e.g., -0.50 = -50% stop
    runner_trail_dd: float | None = None  # e.g., 0.35 = 35% drawdown from peak bid after trim
    vertex_t3_loser_exit: bool = True  # Vertex standing rule: close losers 3 trading days before expiry
    use_intraday_high_trigger: bool = False  # Sensitivity: estimate intraday high option mark


@dataclass(frozen=True)
class CostConfig:
    name: str
    spread_mult: float = 1.0
    commission_per_contract: float = COMMISSION
    post_entry_iv_shock: float = 0.0  # e.g., -0.15 = -15% relative IV crush after entry


@dataclass(frozen=True)
class TradeResult:
    ticker: str
    sector: str
    entry_rule: str
    contract_spec: str
    policy_id: str
    cost_name: str
    entry_date: str
    exit_date: str
    expiry_date: str
    fold: str
    spot_entry: float
    spot_exit: float
    strike: float
    entry_dte_cal: int
    entry_iv: float
    entry_delta: float
    contracts_initial: int
    contracts_trimmed: int
    contracts_runner: int
    entry_cost_per_contract: float  # dollars per contract incl. spread + commission
    initial_capital_risked: float  # total dollars spent at entry
    trim_date: str | None
    trim_proceeds: float
    runner_exit_date: str
    runner_exit_reason: str
    runner_proceeds: float
    total_pnl_dollars: float
    return_on_risk: float  # total_pnl_dollars / initial_capital_risked (R-multiple)
    peak_unrealized_ret: float
    hit_double: bool
    capital_recovered_at_trim: float  # trim_proceeds / initial_capital_risked


def load_bars(csv_path: str | Path) -> list[Bar]:
    """Load daily OHLCV CSV sorted ascending by date, adjusting OHLC by split/div ratio."""
    rows: list[Bar] = []
    with open(csv_path, newline="") as f:
        for r in csv.DictReader(f):
            c = float(r["close"])
            ac = float(r.get("adj_close") or c)
            if c <= 0 or ac <= 0:
                continue
            # Keep raw unadjusted close for strike scaling? Yahoo v8 chart close is ALREADY
            # split-adjusted (only dividends differ between close and adj_close).
            # Use split-adjusted OHLC for clean price/option scaling without future dividend leakage!
            rows.append(
                Bar(
                    date=r["date"],
                    open=float(r["open"]),
                    high=float(r["high"]),
                    low=float(r["low"]),
                    close=c,
                    adj_close=ac,
                    volume=float(r.get("volume") or 0.0),
                )
            )
    rows.sort(key=lambda b: b.date)
    return rows


def load_series_map(csv_path: str | Path) -> dict[str, float]:
    """Load date -> close float map (for VIX, IRX, etc.)."""
    out: dict[str, float] = {}
    with open(csv_path, newline="") as f:
        for r in csv.DictReader(f):
            v = float(r["close"])
            if math.isfinite(v):
                out[r["date"]] = v
    return out


def compute_causal_indicators(
    bars: Sequence[Bar],
    vix_map: dict[str, float],
    irx_map: dict[str, float],
) -> dict[str, list[float | None]]:
    """Compute strictly causal rolling indicators using ONLY bars[0..i] at index i."""
    n = len(bars)
    closes = [b.close for b in bars]
    log_rets: list[float] = [0.0] * n
    for i in range(1, n):
        log_rets[i] = math.log(closes[i] / closes[i - 1])

    hv20: list[float | None] = [None] * n
    hv60: list[float | None] = [None] * n
    hv252: list[float | None] = [None] * n
    sma200: list[float | None] = [None] * n
    vix_series: list[float] = [20.0] * n
    vix_ma60: list[float] = [20.0] * n
    irx_series: list[float] = [0.02] * n

    last_vix = 20.0
    last_irx = 0.02
    vix_hist: list[float] = []

    for i in range(n):
        d = bars[i].date
        if d in vix_map and vix_map[d] > 0:
            last_vix = vix_map[d]
        if d in irx_map and irx_map[d] >= 0:
            last_irx = irx_map[d] / 100.0
        vix_series[i] = last_vix
        irx_series[i] = last_irx
        vix_hist.append(last_vix)
        w_vix = vix_hist[max(0, i - 59) : i + 1]
        vix_ma60[i] = sum(w_vix) / len(w_vix)

        if i >= 20:
            w = log_rets[i - 19 : i + 1]
            hv20[i] = math.sqrt(sum(x * x for x in w) / 20.0 * 252.0)
        if i >= 60:
            w = log_rets[i - 59 : i + 1]
            hv60[i] = math.sqrt(sum(x * x for x in w) / 60.0 * 252.0)
        if i >= 252:
            w = log_rets[i - 251 : i + 1]
            hv252[i] = math.sqrt(sum(x * x for x in w) / 252.0 * 252.0)
        if i >= 199:
            sma200[i] = sum(closes[i - 199 : i + 1]) / 200.0

    return {
        "hv20": hv20,
        "hv60": hv60,
        "hv252": hv252,
        "sma200": sma200,
        "vix": vix_series,
        "vix_ma60": vix_ma60,
        "irx": irx_series,
    }


def causal_atm_iv(
    idx: int,
    dte_cal: float,
    ind: dict[str, list[float | None]],
) -> float:
    """Strictly causal ATM implied volatility estimate at bar idx and tenor dte_cal."""
    h20 = ind["hv20"][idx]
    h60 = ind["hv60"][idx]
    h252 = ind["hv252"][idx]
    assert h20 is not None and h60 is not None
    short_hv = 0.60 * h20 + 0.40 * h60
    long_hv = h252 if h252 is not None else h60
    vix = float(ind["vix"][idx] or 20.0)
    vix_ma = float(ind["vix_ma60"][idx] or 20.0)
    # Regime multiplier responds immediately to VIX spikes without future leakage.
    regime_mult = (vix / max(vix_ma, 10.0)) ** 0.25
    regime_mult = max(0.80, min(1.35, regime_mult))

    t_years = max(dte_cal, 1.0) / 365.0
    # Mean-revert toward long-run vol for longer tenors (90 DTE, LEAPS).
    w_long = 1.0 - math.exp(-t_years / 0.35)
    blended_hv = (1.0 - w_long) * (short_hv * regime_mult) + w_long * (
        long_hv * (1.0 + 0.35 * (regime_mult - 1.0))
    )
    return max(IV_FLOOR, min(IV_CAP, VRP_MULT * blended_hv))


def detect_base_breakout_52w(bars: Sequence[Bar], idx: int, base_days: int = 60) -> bool:
    """Primary entry (reel DIS example): new 252-day closing high after >= base_days consolidation.

    Strictly causal: inspects only bars[0..idx].
    Requires:
      1. idx >= 252
      2. bars[idx].close > max(close[idx-252 : idx])  (fresh 52-week closing high)
      3. No closing 252-day high occurred in the prior `base_days` sessions, i.e., the
         prior 252-day peak occurred at least `base_days` trading days ago (true multi-month base
         below resistance, matching DIS clearing multi-year resistance).
    """
    if idx < 252:
        return False
    c_now = bars[idx].close
    prior_252 = [bars[j].close for j in range(idx - 252, idx)]
    peak_252 = max(prior_252)
    if c_now <= peak_252:
        return False
    # Check that peak was NOT in the recent `base_days` window (consolidation below prior peak).
    recent_peak = max(bars[j].close for j in range(idx - base_days, idx))
    # Require recent window to stay below the 252-day peak (within 0.5% tolerance counts as touching,
    # strictly < peak_252 ensures the prior peak happened >= base_days ago).
    return recent_peak < peak_252


def detect_donchian_uptrend(
    bars: Sequence[Bar],
    idx: int,
    ind: dict[str, list[float | None]],
    lookback: int = 50,
) -> bool:
    """Secondary entry: fresh N-day Donchian closing high in an uptrend (close > SMA200).

    Strictly causal: inspects only bars[0..idx] and ind at idx.
    Requires fresh breakout (bars[idx-1] was NOT already above its prior N-day high).
    """
    if idx < max(200, lookback + 1):
        return False
    sma200 = ind["sma200"][idx]
    if sma200 is None or bars[idx].close <= sma200:
        return False
    prev_high = max(bars[j].close for j in range(idx - lookback, idx))
    if bars[idx].close <= prev_high:
        return False
    # Ensure fresh breakout (prior bar was not already a new N-day high).
    prev_bar_high = max(bars[j].close for j in range(idx - lookback - 1, idx - 1))
    return bars[idx - 1].close <= prev_bar_high


def half_spread_for(ticker: str, is_leaps: bool, spread_mult: float) -> float:
    base = OBSERVED_HALF_SPREAD_LEAPS[ticker] if is_leaps else OBSERVED_HALF_SPREAD_SHORT[ticker]
    return base * spread_mult


def option_ask(mid: float, hs_pct: float, spread_mult: float, comm: float) -> float:
    """Entry fill cost in dollars per contract (ask * 100 + commission)."""
    if spread_mult == 0.0:
        return mid * MULTIPLIER + comm
    hs = max(MIN_HALF_SPREAD, hs_pct * mid)
    return (mid + hs) * MULTIPLIER + comm


def option_bid(mid: float, hs_pct: float, spread_mult: float, comm: float) -> float:
    """Exit fill proceeds in dollars per contract (max(0, bid * 100 - commission))."""
    if mid <= 0.0:
        return 0.0
    if spread_mult == 0.0:
        return max(0.0, mid * MULTIPLIER - comm)
    hs = max(MIN_HALF_SPREAD, hs_pct * mid)
    bid_per_share = max(0.0, mid - hs)
    if bid_per_share <= 0.0:
        return 0.0
    return max(0.0, bid_per_share * MULTIPLIER - comm)


def pick_strike(spot: float, otm_pct: float) -> float:
    target = spot * (1.0 + otm_pct)
    step = strike_step(spot)
    k = round(target / step) * step
    return max(step, k)


def fold_for_date(date_str: str) -> str:
    for name, start, end in FOLDS:
        if start <= date_str <= end:
            return name
    return "Pre_2011"


def cal_days_between(d1: str, d2: str) -> int:
    return (datetime.strptime(d2, "%Y-%m-%d") - datetime.strptime(d1, "%Y-%m-%d")).days


def find_expiry_index(bars: Sequence[Bar], entry_idx: int, target_dte_cal: int) -> int | None:
    """Find the trading-day bar index whose date is closest to entry_date + target_dte_cal.

    Deterministic calendar mapping on trading dates; never uses future prices.
    Returns None if insufficient bars remain to reach expiry.
    """
    entry_date = bars[entry_idx].date
    best_idx: int | None = None
    best_diff = 10**9
    for j in range(entry_idx + 5, len(bars)):
        dte = cal_days_between(entry_date, bars[j].date)
        diff = abs(dte - target_dte_cal)
        if diff < best_diff:
            best_diff = diff
            best_idx = j
        if dte > target_dte_cal + 7:
            break
    if best_idx is None:
        return None
    actual_dte = cal_days_between(entry_date, bars[best_idx].date)
    if actual_dte < int(target_dte_cal * 0.70):
        return None
    return best_idx


def size_even_contracts(
    budget_dollars: float,
    entry_cost_per_contract: float,
    require_even_if_possible: bool = True,
) -> int:
    """Compute integer contracts within strict budget cap.

    For policies that trim 50% (Sell the Double), round down to an even lot when >= 2
    contracts fit, so 50% trim is an exact integer split (matching the reel's 4 -> 2+2
    contracts). If only 1 contract fits within the NLV cap, returns 1 (partial trim
    cannot split 1 contract, handled explicitly in trade simulation).
    """
    if entry_cost_per_contract <= 0.0 or budget_dollars < entry_cost_per_contract:
        return 0
    raw = int(budget_dollars // entry_cost_per_contract)
    if require_even_if_possible and raw >= 2 and raw % 2 == 1:
        raw -= 1
    return raw


def simulate_trade(
    *,
    ticker: str,
    bars: Sequence[Bar],
    ind: dict[str, list[float | None]],
    entry_idx: int,
    expiry_idx: int,
    entry_rule: str,
    spec: ContractSpec,
    policy: ExitPolicy,
    cost: CostConfig,
    reference_nlv: float = 250_000.0,
    execute_next_open: bool = False,
) -> TradeResult | None:
    """Simulate a single long-call trade strictly causally from entry_idx to expiry_idx."""
    fill_idx = entry_idx + 1 if execute_next_open else entry_idx
    if fill_idx >= expiry_idx - 3:
        return None

    spot_entry = bars[fill_idx].open if execute_next_open else bars[fill_idx].close
    entry_date = bars[fill_idx].date
    expiry_date = bars[expiry_idx].date
    entry_dte_cal = cal_days_between(entry_date, expiry_date)
    if entry_dte_cal <= 5:
        return None

    q = DIVIDEND_YIELD[ticker]
    r0 = float(ind["irx"][fill_idx] or 0.02)
    t0 = entry_dte_cal / 365.0
    atm0 = causal_atm_iv(fill_idx, entry_dte_cal, ind)
    strike = pick_strike(spot_entry, spec.otm_pct)
    iv0 = smile_iv(atm0, spot_entry, strike, t0, CALL_SKEW_SLOPE)
    mid0 = bs_price("call", spot_entry, strike, t0, r0, q, iv0)
    delta0 = bs_delta("call", spot_entry, strike, t0, r0, q, iv0)
    if mid0 < 0.15:
        return None

    hs_pct = half_spread_for(ticker, spec.is_leaps, cost.spread_mult)
    entry_cost = option_ask(mid0, hs_pct, cost.spread_mult, cost.commission_per_contract)

    budget = reference_nlv * spec.nlv_cap_pct
    require_even = policy.trim_fraction > 0.0 and policy.trim_fraction < 1.0
    qty_init = size_even_contracts(budget, entry_cost, require_even_if_possible=require_even)
    if qty_init <= 0:
        return None

    initial_capital = qty_init * entry_cost
    qty_open = qty_init
    contracts_trimmed = 0
    trim_date: str | None = None
    trim_proceeds = 0.0
    trimmed = False
    peak_ret = 0.0
    peak_runner_bid = 0.0
    hit_double = False

    runner_exit_date = expiry_date
    runner_exit_reason = "expiry_otm"
    runner_proceeds = 0.0

    # Walk forward day by day from fill_idx + 1 through expiry_idx
    for j in range(fill_idx + 1, expiry_idx + 1):
        bar = bars[j]
        trading_days_left = expiry_idx - j
        dte_cal = max(0, cal_days_between(bar.date, expiry_date))
        t_rem = dte_cal / 365.0
        r_j = float(ind["irx"][j] or r0)

        if dte_cal > 0:
            atm_j = causal_atm_iv(j, dte_cal, ind) * (1.0 + cost.post_entry_iv_shock)
            atm_j = max(IV_FLOOR, min(IV_CAP, atm_j))
            iv_j = smile_iv(atm_j, bar.close, strike, t_rem, CALL_SKEW_SLOPE)
            mid_close = bs_price("call", bar.close, strike, t_rem, r_j, q, iv_j)
            bid_close = option_bid(mid_close, hs_pct, cost.spread_mult, cost.commission_per_contract)

            # Optional intraday-high mark estimate for sensitivity comparison
            if policy.use_intraday_high_trigger and bar.high > bar.close:
                iv_hi = smile_iv(atm_j, bar.high, strike, t_rem, CALL_SKEW_SLOPE)
                mid_hi = bs_price("call", bar.high, strike, t_rem, r_j, q, iv_hi)
                bid_hi = option_bid(mid_hi, hs_pct, cost.spread_mult, cost.commission_per_contract)
            else:
                bid_hi = bid_close
        else:
            # Expiry day (T=0): winners close at 15:45 ET (never exercise); OTM expires $0 with $0 comm.
            intr = max(0.0, bar.close - strike)
            mid_close = intr
            bid_close = (
                option_bid(intr, hs_pct, cost.spread_mult, cost.commission_per_contract)
                if intr > 0.0
                else 0.0
            )
            bid_hi = bid_close

        ret_close = (bid_close - entry_cost) / entry_cost
        ret_hi = (bid_hi - entry_cost) / entry_cost
        peak_ret = max(peak_ret, ret_hi if policy.use_intraday_high_trigger else ret_close)
        if (ret_hi if policy.use_intraday_high_trigger else ret_close) >= 1.0:
            hit_double = True

        # 1. Stop-loss check (if configured and not yet trimmed)
        if not trimmed and policy.stop_loss_ret is not None and ret_close <= policy.stop_loss_ret:
            runner_proceeds = qty_open * bid_close
            runner_exit_date = bar.date
            runner_exit_reason = "stop_loss"
            qty_open = 0
            break

        # 2. Partial or full profit-taking trigger (e.g., Sell the Double at +100%)
        if not trimmed and policy.trim_trigger_ret is not None and policy.trim_fraction > 0.0:
            trigger_val = ret_hi if policy.use_intraday_high_trigger else ret_close
            if trigger_val >= policy.trim_trigger_ret:
                # If intraday high triggered, assume limit fill at exact trigger price
                # (conservative: no bonus slippage above limit); if close-confirmed, fill at close bid.
                if policy.use_intraday_high_trigger and ret_close < policy.trim_trigger_ret:
                    fill_bid = entry_cost * (1.0 + policy.trim_trigger_ret)
                else:
                    fill_bid = bid_close

                if policy.trim_fraction >= 1.0:
                    runner_proceeds = qty_open * fill_bid
                    runner_exit_date = bar.date
                    runner_exit_reason = "full_take_profit"
                    qty_open = 0
                    break
                else:
                    # Partial trim: exact integer contracts
                    n_trim = int(round(qty_open * policy.trim_fraction))
                    if qty_open >= 2 and n_trim == 0:
                        n_trim = 1
                    if n_trim >= qty_open:
                        n_trim = qty_open - 1
                    if n_trim > 0:
                        contracts_trimmed = n_trim
                        trim_proceeds = n_trim * fill_bid
                        trim_date = bar.date
                        qty_open -= n_trim
                        trimmed = True
                        peak_runner_bid = max(fill_bid, bid_close)

        # 3. Runner trailing stop (after partial trim)
        if trimmed and qty_open > 0 and policy.runner_trail_dd is not None:
            peak_runner_bid = max(peak_runner_bid, bid_close)
            if peak_runner_bid > 0 and bid_close <= peak_runner_bid * (1.0 - policy.runner_trail_dd):
                runner_proceeds = qty_open * bid_close
                runner_exit_date = bar.date
                runner_exit_reason = "runner_trail_stop"
                qty_open = 0
                break

        # 4. Vertex standing exit rule at T-3 trading days before expiry:
        # Losers (open contract below entry cost) close at T-3; winners run to expiry.
        if policy.vertex_t3_loser_exit and trading_days_left == 3 and qty_open > 0:
            if bid_close < entry_cost:
                runner_proceeds = qty_open * bid_close
                runner_exit_date = bar.date
                runner_exit_reason = "vertex_t3_loser_close"
                qty_open = 0
                break

        # 5. Expiry day (T=0) closeout
        if j == expiry_idx and qty_open > 0:
            runner_proceeds = qty_open * bid_close
            runner_exit_date = bar.date
            runner_exit_reason = "expiry_itm_close" if bid_close > 0.0 else "expiry_otm_zero"
            qty_open = 0
            break

    total_proceeds = trim_proceeds + runner_proceeds
    total_pnl = total_proceeds - initial_capital
    ret_on_risk = total_pnl / initial_capital
    exit_bar_idx = next(
        (k for k in range(fill_idx, expiry_idx + 1) if bars[k].date == runner_exit_date),
        expiry_idx,
    )

    return TradeResult(
        ticker=ticker,
        sector=SECTOR_MAP[ticker],
        entry_rule=entry_rule,
        contract_spec=spec.name,
        policy_id=policy.id,
        cost_name=cost.name,
        entry_date=entry_date,
        exit_date=runner_exit_date,
        expiry_date=expiry_date,
        fold=fold_for_date(entry_date),
        spot_entry=round(spot_entry, 4),
        spot_exit=round(bars[exit_bar_idx].close, 4),
        strike=round(strike, 2),
        entry_dte_cal=entry_dte_cal,
        entry_iv=round(iv0, 4),
        entry_delta=round(delta0, 4),
        contracts_initial=qty_init,
        contracts_trimmed=contracts_trimmed,
        contracts_runner=qty_init - contracts_trimmed,
        entry_cost_per_contract=round(entry_cost, 2),
        initial_capital_risked=round(initial_capital, 2),
        trim_date=trim_date,
        trim_proceeds=round(trim_proceeds, 2),
        runner_exit_date=runner_exit_date,
        runner_exit_reason=runner_exit_reason,
        runner_proceeds=round(runner_proceeds, 2),
        total_pnl_dollars=round(total_pnl, 2),
        return_on_risk=round(ret_on_risk, 6),
        peak_unrealized_ret=round(peak_ret, 6),
        hit_double=hit_double,
        capital_recovered_at_trim=round(trim_proceeds / initial_capital, 4),
    )


def generate_entry_indices(
    bars: Sequence[Bar],
    ind: dict[str, list[float | None]],
    entry_rule: str,
    target_dte_cal: int,
    start_date: str = "2011-01-01",
) -> list[tuple[int, int]]:
    """Generate non-overlapping (entry_idx, expiry_idx) pairs for a single ticker.

    Notice: entries are determined purely from underlying bars + target DTE so EVERY
    exit policy is compared head-to-head on the EXACT SAME entry dates and strikes!
    """
    entries: list[tuple[int, int]] = []
    blocked_until_idx = -1
    for i in range(252, len(bars) - 6):
        if i <= blocked_until_idx:
            continue
        if bars[i].date < start_date:
            continue
        triggered = False
        if entry_rule == "base_52w":
            triggered = detect_base_breakout_52w(bars, i, base_days=60)
        elif entry_rule == "donchian_50d":
            triggered = detect_donchian_uptrend(bars, i, ind, lookback=50)
        elif entry_rule == "donchian_20d":
            triggered = detect_donchian_uptrend(bars, i, ind, lookback=20)
        else:
            raise ValueError(f"Unknown entry_rule: {entry_rule}")
        if not triggered:
            continue
        exp_idx = find_expiry_index(bars, i, target_dte_cal)
        if exp_idx is None:
            continue
        entries.append((i, exp_idx))
        # Block overlapping entries in same ticker until contract expiry so entry dates
        # remain 100% identical across all exit policies (paired head-to-head test).
        blocked_until_idx = exp_idx
    return entries


def summarize_trades(
    trades: Sequence[TradeResult],
    *,
    nlv_cap_pct: float = 0.02,
    start_year: float = 2011.0,
    end_year: float = 2026.93,
) -> dict[str, float | int]:
    """Compute trade-level and portfolio-level performance metrics."""
    n = len(trades)
    if n == 0:
        return {
            "n": 0,
            "double_rate": 0.0,
            "win_rate": 0.0,
            "profit_factor": 0.0,
            "mean_r": 0.0,
            "median_r": 0.0,
            "ex_top5_mean_r": 0.0,
            "top10_profit_share": 0.0,
            "cagr": 0.0,
            "sharpe": 0.0,
            "sortino": 0.0,
            "max_dd": 0.0,
            "calmar": 0.0,
            "total_return": 0.0,
        }

    rs = [t.return_on_risk for t in trades]
    rs_sorted = sorted(rs)
    mean_r = sum(rs) / n
    median_r = rs_sorted[n // 2] if n % 2 == 1 else 0.5 * (rs_sorted[n // 2 - 1] + rs_sorted[n // 2])
    wins = [r for r in rs if r > 0]
    losses = [r for r in rs if r < 0]
    win_rate = len(wins) / n
    double_rate = sum(1 for t in trades if t.hit_double) / n
    gross_win = sum(wins)
    gross_loss = abs(sum(losses))
    pf = gross_win / gross_loss if gross_loss > 0 else (99.99 if gross_win > 0 else 0.0)

    # Ex-top-5 trades stability check (Crown KB)
    ex_top5 = rs_sorted[:-5] if n > 5 else []
    ex_top5_mean_r = sum(ex_top5) / len(ex_top5) if ex_top5 else 0.0

    # Right-tail payoff share: fraction of total gross winning R from top 10% of trades
    top_k = max(1, int(math.ceil(0.10 * n)))
    top_k_wins = sum(r for r in rs_sorted[-top_k:] if r > 0)
    top10_share = top_k_wins / gross_win if gross_win > 0 else 0.0

    # Monthly portfolio equity curve (order chronologically by exit_date, fixed fractional risk nlv_cap_pct)
    ordered = sorted(trades, key=lambda t: (t.exit_date, t.ticker))
    monthly_pnl: dict[str, float] = {}
    equity = 1.0
    peak_eq = 1.0
    max_dd = 0.0
    for t in ordered:
        # Portfolio impact of trade at fixed fractional allocation nlv_cap_pct
        step_ret = nlv_cap_pct * t.return_on_risk
        equity *= max(0.01, 1.0 + step_ret)
        peak_eq = max(peak_eq, equity)
        dd = (equity - peak_eq) / peak_eq
        max_dd = min(max_dd, dd)
        ym = t.exit_date[:7]
        monthly_pnl[ym] = monthly_pnl.get(ym, 0.0) + step_ret

    # Build full monthly grid from first to last month for unbiased Sharpe/Sortino
    if ordered:
        y0, m0 = int(ordered[0].entry_date[:4]), int(ordered[0].entry_date[5:7])
        y1, m1 = int(ordered[-1].exit_date[:4]), int(ordered[-1].exit_date[5:7])
        months: list[float] = []
        y, m = y0, m0
        while (y, m) <= (y1, m1):
            ym = f"{y:04d}-{m:02d}"
            months.append(monthly_pnl.get(ym, 0.0))
            m += 1
            if m > 12:
                m = 1
                y += 1
        years = max(len(months) / 12.0, 0.5)
    else:
        months = [0.0]
        years = max(end_year - start_year, 1.0)

    cagr = (equity ** (1.0 / years)) - 1.0 if equity > 0 else -1.0
    mu_m = sum(months) / len(months)
    var_m = sum((x - mu_m) ** 2 for x in months) / max(1, len(months) - 1)
    sd_m = math.sqrt(var_m)
    sharpe = (mu_m / sd_m) * math.sqrt(12.0) if sd_m > 1e-12 else 0.0
    downside = [min(0.0, x) ** 2 for x in months]
    dd_sd = math.sqrt(sum(downside) / len(months))
    sortino = (mu_m / dd_sd) * math.sqrt(12.0) if dd_sd > 1e-12 else 0.0
    calmar = cagr / abs(max_dd) if abs(max_dd) > 1e-9 else 0.0

    return {
        "n": n,
        "double_rate": round(double_rate, 4),
        "win_rate": round(win_rate, 4),
        "profit_factor": round(pf, 3),
        "mean_r": round(mean_r, 4),
        "median_r": round(median_r, 4),
        "ex_top5_mean_r": round(ex_top5_mean_r, 4),
        "top10_profit_share": round(top10_share, 4),
        "cagr": round(cagr, 4),
        "sharpe": round(sharpe, 3),
        "sortino": round(sortino, 3),
        "max_dd": round(max_dd, 4),
        "calmar": round(calmar, 3),
        "total_return": round(equity - 1.0, 4),
    }


def paired_block_bootstrap(
    trades_a: Sequence[TradeResult],
    trades_b: Sequence[TradeResult],
    *,
    n_boot: int = 2000,
    block_size: int = 5,
    seed: int = 42,
) -> dict[str, float]:
    """Circular block bootstrap 90% CI for mean(R_a), mean(R_b), and paired delta mean(R_a - R_b)."""
    # Pair strictly by (ticker, entry_date)
    map_b = {(t.ticker, t.entry_date): t.return_on_risk for t in trades_b}
    ordered_a = sorted(trades_a, key=lambda t: (t.entry_date, t.ticker))
    paired = [(t.return_on_risk, map_b[(t.ticker, t.entry_date)]) for t in ordered_a if (t.ticker, t.entry_date) in map_b]
    n = len(paired)
    if n < 5:
        return {
            "n_paired": n,
            "mean_a": 0.0,
            "mean_b": 0.0,
            "delta_mean": 0.0,
            "delta_ci90_lo": 0.0,
            "delta_ci90_hi": 0.0,
            "a_ci90_lo": 0.0,
            "a_ci90_hi": 0.0,
            "p_a_gt_b": 0.0,
        }

    rng = random.Random(seed)
    a_vals = [p[0] for p in paired]
    b_vals = [p[1] for p in paired]
    diffs = [a - b for a, b in paired]

    boot_diffs: list[float] = []
    boot_a: list[float] = []
    n_blocks = int(math.ceil(n / block_size))
    for _ in range(n_boot):
        s_diff = 0.0
        s_a = 0.0
        count = 0
        for _ in range(n_blocks):
            start = rng.randrange(n)
            for k in range(block_size):
                if count >= n:
                    break
                idx = (start + k) % n
                s_diff += diffs[idx]
                s_a += a_vals[idx]
                count += 1
        boot_diffs.append(s_diff / n)
        boot_a.append(s_a / n)

    boot_diffs.sort()
    boot_a.sort()
    lo_i = int(0.05 * n_boot)
    hi_i = int(0.95 * n_boot)
    p_gt = sum(1 for x in boot_diffs if x > 0) / n_boot

    return {
        "n_paired": n,
        "mean_a": round(sum(a_vals) / n, 4),
        "mean_b": round(sum(b_vals) / n, 4),
        "delta_mean": round(sum(diffs) / n, 4),
        "delta_ci90_lo": round(boot_diffs[lo_i], 4),
        "delta_ci90_hi": round(boot_diffs[hi_i], 4),
        "a_ci90_lo": round(boot_a[lo_i], 4),
        "a_ci90_hi": round(boot_a[hi_i], 4),
        "p_a_gt_b": round(p_gt, 4),
    }


DEFAULT_SPECS: tuple[ContractSpec, ...] = (
    ContractSpec("49d_otm2.5", target_dte_cal=49, otm_pct=0.025, nlv_cap_pct=0.02, is_leaps=False),
    ContractSpec("90d_otm3.5", target_dte_cal=90, otm_pct=0.035, nlv_cap_pct=0.02, is_leaps=False),
    ContractSpec("365d_leaps_atm", target_dte_cal=365, otm_pct=0.00, nlv_cap_pct=0.06, is_leaps=True),
)

DEFAULT_POLICIES: tuple[ExitPolicy, ...] = (
    ExitPolicy("A1_sell_double", "Sell the Double (50% @ +100%, Vertex runner)", trim_trigger_ret=1.0, trim_fraction=0.50),
    ExitPolicy("A2_sell_double_trail", "Sell the Double + 35% runner trail stop", trim_trigger_ret=1.0, trim_fraction=0.50, runner_trail_dd=0.35),
    ExitPolicy("A3_sell_double_intraday", "Sell the Double (intraday-high trigger)", trim_trigger_ret=1.0, trim_fraction=0.50, use_intraday_high_trigger=True),
    ExitPolicy("B_vertex_baseline", "Vertex Baseline (Hold 100%, T-3 loser exit)"),
    ExitPolicy("B0_hold_expiry", "Hold 100% to Expiry (no T-3 loser exit)", vertex_t3_loser_exit=False),
    ExitPolicy("C_full_exit_double", "Full Exit 100% @ +100%", trim_trigger_ret=1.0, trim_fraction=1.0),
    ExitPolicy("D1_stop50_hold", "-50% Stop Loss + Hold Full", stop_loss_ret=-0.50),
    ExitPolicy("D2_trim50_at_50", "Sell 50% @ +50% + Vertex runner", trim_trigger_ret=0.50, trim_fraction=0.50),
    ExitPolicy("D3_trim50_at_150", "Sell 50% @ +150% + Vertex runner", trim_trigger_ret=1.50, trim_fraction=0.50),
    ExitPolicy("D4_trim25_at_100", "Sell 25% @ +100% + Vertex runner (KB rule)", trim_trigger_ret=1.0, trim_fraction=0.25),
)

DEFAULT_COSTS: tuple[CostConfig, ...] = (
    CostConfig("1x_observed", spread_mult=1.0, commission_per_contract=COMMISSION, post_entry_iv_shock=0.0),
    CostConfig("0x_mid", spread_mult=0.0, commission_per_contract=0.0, post_entry_iv_shock=0.0),
    CostConfig("2x_spread_stress", spread_mult=2.0, commission_per_contract=COMMISSION, post_entry_iv_shock=0.0),
    CostConfig("iv_crush_15pct", spread_mult=1.0, commission_per_contract=COMMISSION, post_entry_iv_shock=-0.15),
)


def run_suite(
    data_dir: str | Path,
    *,
    tickers: Sequence[str] = ALL_TICKERS,
    entry_rules: Sequence[str] = ("base_52w", "donchian_50d", "donchian_20d"),
    specs: Sequence[ContractSpec] = DEFAULT_SPECS,
    policies: Sequence[ExitPolicy] = DEFAULT_POLICIES,
    costs: Sequence[CostConfig] = DEFAULT_COSTS,
    execute_next_open: bool = False,
) -> dict[str, object]:
    """Run the full deterministic causal backtest matrix and return structured summary."""
    data_path = Path(data_dir)
    vix_map = load_series_map(data_path / "VIX.csv")
    irx_map = load_series_map(data_path / "IRX.csv")

    bars_by_sym: dict[str, list[Bar]] = {}
    ind_by_sym: dict[str, dict[str, list[float | None]]] = {}
    for sym in tickers:
        bars = load_bars(data_path / f"{sym}.csv")
        bars_by_sym[sym] = bars
        ind_by_sym[sym] = compute_causal_indicators(bars, vix_map, irx_map)

    all_trades: list[TradeResult] = []
    # Run primary 49d across all policies & all cost configs; run 90d & LEAPS on core policies at 1x_observed + 2x_spread_stress
    core_policy_ids = {"A1_sell_double", "A2_sell_double_trail", "B_vertex_baseline", "C_full_exit_double", "D1_stop50_hold", "D4_trim25_at_100"}

    for rule in entry_rules:
        for spec in specs:
            if rule == "donchian_20d" and spec.name != "49d_otm2.5":
                continue
            pols = policies if (spec.name == "49d_otm2.5" and rule != "donchian_20d") else [p for p in policies if p.id in core_policy_ids]
            c_list = costs if (spec.name == "49d_otm2.5" and rule in ("base_52w", "donchian_50d")) else [costs[0], costs[2]]
            for sym in tickers:
                bars = bars_by_sym[sym]
                ind = ind_by_sym[sym]
                entries = generate_entry_indices(bars, ind, rule, spec.target_dte_cal)
                for c_cfg in c_list:
                    for pol in pols:
                        # Only run full policy matrix at 1x_observed; run core policies on stress tests
                        if c_cfg.name != "1x_observed" and pol.id not in ("A1_sell_double", "B_vertex_baseline", "C_full_exit_double", "D4_trim25_at_100"):
                            continue
                        for e_idx, exp_idx in entries:
                            tr = simulate_trade(
                                ticker=sym,
                                bars=bars,
                                ind=ind,
                                entry_idx=e_idx,
                                expiry_idx=exp_idx,
                                entry_rule=rule,
                                spec=spec,
                                policy=pol,
                                cost=c_cfg,
                                execute_next_open=execute_next_open,
                            )
                            if tr is not None:
                                all_trades.append(tr)

    # Also run next-open anti-look-ahead check on primary 49d base_52w & donchian_50d at 1x_observed
    next_open_check: dict[str, dict[str, object]] = {}
    if not execute_next_open:
        for rule in ("base_52w", "donchian_50d"):
            spec = specs[0]
            c_cfg = costs[0]
            next_open_check[rule] = {}
            for pol in [p for p in policies if p.id in ("A1_sell_double", "B_vertex_baseline", "C_full_exit_double")]:
                trs = []
                for sym in tickers:
                    bars = bars_by_sym[sym]
                    ind = ind_by_sym[sym]
                    for e_idx, exp_idx in generate_entry_indices(bars, ind, rule, spec.target_dte_cal):
                        tr = simulate_trade(
                            ticker=sym,
                            bars=bars,
                            ind=ind,
                            entry_idx=e_idx,
                            expiry_idx=exp_idx,
                            entry_rule=rule,
                            spec=spec,
                            policy=pol,
                            cost=c_cfg,
                            execute_next_open=True,
                        )
                        if tr is not None:
                            trs.append(tr)
                next_open_check[rule][pol.id] = summarize_trades(trs, nlv_cap_pct=spec.nlv_cap_pct)

    # Spot-check the exact DIS Nov 27 -> Dec 7, 2026 reel example
    dis_spot_check = spot_check_dis_reel(bars_by_sym["DIS"], ind_by_sym["DIS"])

    return {
        "trades": [asdict(t) for t in all_trades],
        "next_open_check": next_open_check,
        "dis_reel_spot_check": dis_spot_check,
    }


def spot_check_dis_reel(bars: Sequence[Bar], ind: dict[str, list[float | None]]) -> dict[str, object]:
    """Compare causal BSM model pricing on DIS Nov 27 -> Dec 7, 2026 against the reel & real snapshot."""
    idx_nov27 = next((i for i, b in enumerate(bars) if b.date == "2026-11-27"), None)
    idx_dec07 = next((i for i, b in enumerate(bars) if b.date == "2026-12-07"), None)
    if idx_nov27 is None or idx_dec07 is None:
        return {"available": False}
    q = DIVIDEND_YIELD["DIS"]
    strike = 130.0
    hs = OBSERVED_HALF_SPREAD_SHORT["DIS"]

    s0 = bars[idx_nov27].close
    r0 = float(ind["irx"][idx_nov27] or 0.042)
    atm0 = causal_atm_iv(idx_nov27, 49, ind)
    iv0 = smile_iv(atm0, s0, strike, 49 / 365.0, CALL_SKEW_SLOPE)
    mid0 = bs_price("call", s0, strike, 49 / 365.0, r0, q, iv0)
    delta0 = bs_delta("call", s0, strike, 49 / 365.0, r0, q, iv0)

    s1 = bars[idx_dec07].close
    r1 = float(ind["irx"][idx_dec07] or 0.042)
    atm1 = causal_atm_iv(idx_dec07, 39, ind)
    iv1 = smile_iv(atm1, s1, strike, 39 / 365.0, CALL_SKEW_SLOPE)
    mid1 = bs_price("call", s1, strike, 39 / 365.0, r1, q, iv1)

    return {
        "available": True,
        "entry_date": "2026-11-27",
        "exit_date": "2026-12-07",
        "strike": strike,
        "dis_close_nov27": round(s0, 2),
        "dis_close_dec07": round(s1, 2),
        "model_iv_nov27": round(iv0, 4),
        "model_delta_nov27": round(delta0, 4),
        "model_mid_nov27": round(mid0, 2),
        "model_ask_nov27": round(mid0 * (1 + hs), 2),
        "reel_entry_price": 2.78,
        "model_iv_dec07": round(iv1, 4),
        "model_mid_dec07": round(mid1, 2),
        "model_bid_dec07": round(mid1 * (1 - hs), 2),
        "real_snapshot_dec07_bid_ask": "5.10 / 5.30 (last 5.23, IV 22.7%)",
        "reel_double_price": 5.56,
        "model_return_pct": round(((mid1 * (1 - hs)) - (mid0 * (1 + hs))) / (mid0 * (1 + hs)) * 100.0, 1),
        "base_52w_triggered_nov27": detect_base_breakout_52w(bars, idx_nov27, base_days=60),
    }


if __name__ == "__main__":
    data_dir = sys.argv[1] if len(sys.argv) > 1 else "/tmp/sell_double_data"
    out_path = sys.argv[2] if len(sys.argv) > 2 else "/tmp/sell_double_results.json"
    result = run_suite(data_dir)
    with open(out_path, "w") as f:
        json.dump(result, f)
    print(f"Wrote {len(result['trades'])} simulated trades to {out_path}")
    print("DIS reel spot check:", json.dumps(result["dis_reel_spot_check"], indent=2))
