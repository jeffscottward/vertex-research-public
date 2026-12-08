"""Defined-risk options-twin translation for Core 7 ETFs under Vertex master trading rules.

Standing owner rules enforced here (research modeling only — no live orders):
- Options only, defined risk always: vertical debit spreads or single long options only.
  No shares, no naked short options.
- Hard 2% NLV max-loss gate: `contracts * max_loss_per_contract <= 0.02 * equity`.
  Trades where even 1 contract exceeds 2% NLV are skipped and counted explicitly.
- Standing option exit rule:
  - Losers MUST close 3 trading days before expiration.
  - Winners may run to expiration (closing at 15:45 ET on expiry day; never exercised)
    or close earlier when the underlying strategy signal exits.
- Pricing disclosure: MODELED Black-Scholes using strictly causal prior-bar vol-index /
  realized-vol estimates, risk-free T-bill rate, realistic put skew, per-leg bid-ask
  half-spread, and IBKR Pro `$0.65`/contract commission. Not measured OPRA historical quotes.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from .engine import Bar, Trade
from .metrics import TRADING_DAYS_PER_YEAR, normal_cdf

OptionStructure = Literal["debit_spread", "long_option"]

CONTRACT_MULTIPLIER = 100.0
IBKR_COMMISSION_PER_CONTRACT = 0.65
DEFAULT_MAX_LOSS_PCT = 0.02
LOSER_CLOSE_DTE_TRADING_DAYS = 3


def skew_iv(base_iv: float, spot: float, strike: float) -> float:
    """Apply realistic equity/commodity put skew (+0.35 vol pts per 1% OTM put)."""
    if spot <= 0.0:
        return max(0.08, base_iv)
    moneyness = (spot - strike) / spot
    if moneyness > 0.0:
        return min(1.50, max(0.08, base_iv + 0.35 * moneyness))
    return min(1.50, max(0.08, base_iv + 0.10 * moneyness))


def bs_price(
    *,
    spot: float,
    strike: float,
    t_years: float,
    rate: float,
    sigma: float,
    right: Literal["call", "put"],
) -> float:
    """Black-Scholes European option price (intrinsic value at expiry)."""
    if spot <= 0.0 or strike <= 0.0:
        raise ValueError(f"spot and strike must be > 0, got spot={spot}, strike={strike}")
    if t_years <= 1e-6 or sigma <= 1e-6:
        return max(0.0, spot - strike) if right == "call" else max(0.0, strike - spot)
    sqrt_t = math.sqrt(t_years)
    d1 = (math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * t_years) / (sigma * sqrt_t)
    d2 = d1 - sigma * sqrt_t
    disc = math.exp(-rate * t_years)
    if right == "call":
        return max(0.0, spot * normal_cdf(d1) - strike * disc * normal_cdf(d2))
    return max(0.0, strike * disc * normal_cdf(-d2) - spot * normal_cdf(-d1))


def bs_delta(
    *,
    spot: float,
    strike: float,
    t_years: float,
    rate: float,
    sigma: float,
    right: Literal["call", "put"],
) -> float:
    """Black-Scholes option delta."""
    if spot <= 0.0 or strike <= 0.0:
        raise ValueError(f"spot and strike must be > 0, got spot={spot}, strike={strike}")
    if t_years <= 1e-6 or sigma <= 1e-6:
        if right == "call":
            return 1.0 if spot > strike else 0.0
        return -1.0 if spot < strike else 0.0
    d1 = (math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * t_years) / (
        sigma * math.sqrt(t_years)
    )
    return normal_cdf(d1) if right == "call" else normal_cdf(d1) - 1.0


def strike_for_abs_delta(
    *,
    spot: float,
    target_abs_delta: float,
    t_years: float,
    rate: float,
    base_iv: float,
    right: Literal["call", "put"],
) -> float:
    """Solve for the strike matching `target_abs_delta` via bisection, rounded to $0.50/$1."""
    lo = spot * 0.50
    hi = spot * 1.50
    for _ in range(40):
        mid = 0.5 * (lo + hi)
        iv = skew_iv(base_iv, spot, mid)
        abs_d = abs(
            bs_delta(spot=spot, strike=mid, t_years=t_years, rate=rate, sigma=iv, right=right)
        )
        if right == "call":
            if abs_d > target_abs_delta:
                lo = mid
            else:
                hi = mid
        else:
            if abs_d < target_abs_delta:
                lo = mid
            else:
                hi = mid
    step = 0.5 if spot < 50.0 else 1.0
    return max(step, round((0.5 * (lo + hi)) / step) * step)


def causal_realized_vol(bars: Sequence[Bar], idx: int, window: int = 20) -> float:
    """Trailing `window`-bar annualized log-return volatility strictly up to `idx - 1`."""
    end = idx - 1
    start = max(1, end - window + 1)
    if end <= start:
        return 0.20
    rets = [
        math.log(bars[k].close / bars[k - 1].close)
        for k in range(start, end + 1)
        if bars[k - 1].close > 0.0 and bars[k].close > 0.0
    ]
    if len(rets) < 5:
        return 0.20
    mu = sum(rets) / len(rets)
    var = sum((r - mu) ** 2 for r in rets) / (len(rets) - 1)
    return min(1.20, max(0.10, math.sqrt(var) * math.sqrt(TRADING_DAYS_PER_YEAR) * 1.15))


def _causal_iv_at(
    bars: Sequence[Bar],
    idx: int,
    vol_index_close: Mapping[str, float] | None,
) -> float:
    """Strictly causal IV using prior-session vol index close or trailing 20d RV x 1.15."""
    if idx > 0 and vol_index_close:
        raw = vol_index_close.get(bars[idx - 1].date)
        if raw is not None and raw > 0.0:
            return min(1.20, max(0.08, raw / 100.0))
    return causal_realized_vol(bars, idx)


def _position_mid_value(
    *,
    spot: float,
    k_long: float,
    k_short: float | None,
    t_years: float,
    rate: float,
    base_iv: float,
    right: Literal["call", "put"],
) -> float:
    val = bs_price(
        spot=spot,
        strike=k_long,
        t_years=t_years,
        rate=rate,
        sigma=skew_iv(base_iv, spot, k_long),
        right=right,
    )
    if k_short is not None:
        val -= bs_price(
            spot=spot,
            strike=k_short,
            t_years=t_years,
            rate=rate,
            sigma=skew_iv(base_iv, spot, k_short),
            right=right,
        )
    return max(0.0, val)


@dataclass(frozen=True)
class OptionTrade:
    """One modeled defined-risk ETF option trade."""

    symbol: str
    structure: OptionStructure
    direction: Literal["short", "long"]
    right: Literal["call", "put"]
    entry_date: str
    exit_date: str
    entry_spot: float
    exit_spot: float
    long_strike: float
    short_strike: float | None
    contracts: int
    entry_debit_per_share: float
    exit_value_per_share: float
    max_loss_dollars: float
    cost_dollars: float
    net_pnl: float
    return_on_risk_pct: float
    exit_reason: str


@dataclass(frozen=True)
class OptionsTwinSummary:
    """Aggregated modeled defined-risk options-twin performance for one ETF."""

    symbol: str
    structure: OptionStructure
    underlying_signals: int
    executed_trades: int
    skipped_max_loss_gate: int
    wins: int
    losses: int
    win_rate: float
    profit_factor: float
    total_return_pct: float
    cagr_pct: float
    sharpe: float
    max_drawdown_pct: float
    avg_friction_pct_of_debit: float
    loser_early_3dte_exits: int
    trades: tuple[OptionTrade, ...]


def evaluate_options_twin(
    *,
    symbol: str,
    bars: Sequence[Bar],
    underlying_trades: Sequence[Trade],
    structure: OptionStructure = "debit_spread",
    vol_index_close: Mapping[str, float] | None = None,
    rate_close: Mapping[str, float] | None = None,
    half_spread_usd: float = 0.04,
    entry_dte_trading_days: int = 25,
    max_loss_pct: float = DEFAULT_MAX_LOSS_PCT,
    initial_capital: float = 100_000.0,
) -> OptionsTwinSummary:
    """Translate causal ETF underlying trades into defined-risk options trades.

    - `debit_spread`: 50-delta long / 25-delta short vertical debit spread (bear put on short,
      bull call on long). Max loss = net debit * 100 + entry & exit friction.
    - `long_option`: 60-delta ITM long put (short) or long call (long). Max loss = debit * 100
      + friction.
    - Enforces hard `max_loss_pct` (2% NLV) cap and standing owner exit rule (losers close at
      3 trading days before contractual expiration; winners may run until signal exit or
      expiry close). Tracks daily mark-to-market equity across all holding bars.
    """
    n_bars = len(bars)
    equity = initial_capital
    trades_out: list[OptionTrade] = []
    skipped_gate = 0
    loser_early_exits = 0
    friction_ratios: list[float] = []
    n_legs = 2 if structure == "debit_spread" else 1

    # Daily MTM unrealized offsets while a trade is open + realized equity after exits.
    # Underlying trades from `engine.py` are non-overlapping (`entry_idx` strictly increases).
    mtm_equity_by_bar: list[float] = [initial_capital] * n_bars
    last_bar_filled = -1

    for u_trade in underlying_trades:
        e_idx = u_trade.entry_idx
        if e_idx <= 0 or e_idx >= n_bars:
            continue

        # Fill flat bars prior to this trade's entry with current realized equity.
        for b_idx in range(last_bar_filled + 1, e_idx):
            mtm_equity_by_bar[b_idx] = equity

        prev_date = bars[e_idx - 1].date
        base_iv = _causal_iv_at(bars, e_idx, vol_index_close)
        raw_rate = rate_close.get(prev_date) if rate_close else None
        rate = max(0.0, min(0.10, raw_rate / 100.0)) if raw_rate is not None else 0.025

        entry_spot = u_trade.entry_price_raw
        right: Literal["call", "put"] = "put" if u_trade.direction == "short" else "call"
        t0 = entry_dte_trading_days / TRADING_DAYS_PER_YEAR

        if structure == "debit_spread":
            k_long = strike_for_abs_delta(
                spot=entry_spot,
                target_abs_delta=0.50,
                t_years=t0,
                rate=rate,
                base_iv=base_iv,
                right=right,
            )
            k_short = strike_for_abs_delta(
                spot=entry_spot,
                target_abs_delta=0.25,
                t_years=t0,
                rate=rate,
                base_iv=base_iv,
                right=right,
            )
            step = 0.5 if entry_spot < 50.0 else 1.0
            if right == "put" and k_short >= k_long:
                k_short = max(0.5 * step, k_long - step)
                if k_short >= k_long:
                    k_long = k_short + step
            elif right == "call" and k_short <= k_long:
                k_short = k_long + step
            entry_mid = max(
                0.05,
                _position_mid_value(
                    spot=entry_spot,
                    k_long=k_long,
                    k_short=k_short,
                    t_years=t0,
                    rate=rate,
                    base_iv=base_iv,
                    right=right,
                ),
            )
        else:
            k_long = strike_for_abs_delta(
                spot=entry_spot,
                target_abs_delta=0.60,
                t_years=t0,
                rate=rate,
                base_iv=base_iv,
                right=right,
            )
            k_short = None
            entry_mid = max(
                0.05,
                _position_mid_value(
                    spot=entry_spot,
                    k_long=k_long,
                    k_short=None,
                    t_years=t0,
                    rate=rate,
                    base_iv=base_iv,
                    right=right,
                ),
            )

        entry_spread_cost_per_contract = n_legs * half_spread_usd * CONTRACT_MULTIPLIER
        comm_round_trip_per_contract = 2.0 * n_legs * IBKR_COMMISSION_PER_CONTRACT
        entry_debit_total_per_contract = (
            entry_mid * CONTRACT_MULTIPLIER
            + entry_spread_cost_per_contract
            + n_legs * IBKR_COMMISSION_PER_CONTRACT
        )
        max_loss_per_contract = (
            entry_mid * CONTRACT_MULTIPLIER
            + 2.0 * entry_spread_cost_per_contract
            + comm_round_trip_per_contract
        )
        if max_loss_per_contract <= 0.0:
            continue

        max_loss_budget = equity * max_loss_pct
        contracts = int(max_loss_budget // max_loss_per_contract)
        if contracts < 1:
            skipped_gate += 1
            continue

        # Keep true contractual expiry separate from end-of-series boundary.
        true_expiry_idx = e_idx + entry_dte_trading_days
        max_bar_idx = min(n_bars - 1, true_expiry_idx)
        target_exit_idx = min(u_trade.exit_idx, max_bar_idx)

        actual_exit_idx = target_exit_idx
        if target_exit_idx == u_trade.exit_idx:
            actual_exit_spot = u_trade.exit_price_raw
            exit_reason = u_trade.exit_reason
        elif target_exit_idx == true_expiry_idx:
            actual_exit_spot = bars[target_exit_idx].close
            exit_reason = "expiry"
        else:
            actual_exit_spot = bars[target_exit_idx].close
            exit_reason = "end_of_data"

        # Standing owner exit rule: check strictly 3 trading days before contractual expiry.
        loser_check_idx = true_expiry_idx - LOSER_CLOSE_DTE_TRADING_DAYS
        if e_idx <= loser_check_idx < target_exit_idx and loser_check_idx < n_bars:
            spot_chk = bars[loser_check_idx].close
            rem_t = LOSER_CLOSE_DTE_TRADING_DAYS / TRADING_DAYS_PER_YEAR
            iv_chk = _causal_iv_at(bars, loser_check_idx, vol_index_close)
            val_chk = _position_mid_value(
                spot=spot_chk,
                k_long=k_long,
                k_short=k_short,
                t_years=rem_t,
                rate=rate,
                base_iv=iv_chk,
                right=right,
            )
            if val_chk * CONTRACT_MULTIPLIER < entry_debit_total_per_contract:
                actual_exit_idx = loser_check_idx
                actual_exit_spot = spot_chk
                exit_reason = "loser_3dte_rule"
                loser_early_exits += 1

        # Record daily mark-to-market equity on open holding bars `[e_idx .. actual_exit_idx - 1]`.
        entry_cost_total = contracts * (
            entry_spread_cost_per_contract + n_legs * IBKR_COMMISSION_PER_CONTRACT
        )
        max_loss_dollars = contracts * max_loss_per_contract
        for b_idx in range(e_idx, actual_exit_idx):
            rem_t_bar = max(0, true_expiry_idx - b_idx) / TRADING_DAYS_PER_YEAR
            iv_bar = _causal_iv_at(bars, b_idx, vol_index_close)
            mark_mid = _position_mid_value(
                spot=bars[b_idx].close,
                k_long=k_long,
                k_short=k_short,
                t_years=rem_t_bar,
                rate=rate,
                base_iv=iv_bar,
                right=right,
            )
            unreal = contracts * (mark_mid - entry_mid) * CONTRACT_MULTIPLIER - entry_cost_total
            mtm_equity_by_bar[b_idx] = max(0.0, equity + max(-max_loss_dollars, unreal))

        # Price exit using strictly causal prior-bar IV and true remaining days to expiry.
        rem_days = max(0, true_expiry_idx - actual_exit_idx)
        t_exit = rem_days / TRADING_DAYS_PER_YEAR
        exit_iv = _causal_iv_at(bars, actual_exit_idx, vol_index_close)
        exit_mid = _position_mid_value(
            spot=actual_exit_spot,
            k_long=k_long,
            k_short=k_short,
            t_years=t_exit,
            rate=rate,
            base_iv=exit_iv,
            right=right,
        )

        exit_spread = min(exit_mid * CONTRACT_MULTIPLIER, entry_spread_cost_per_contract)
        total_cost = contracts * (
            entry_spread_cost_per_contract + exit_spread + comm_round_trip_per_contract
        )
        gross_pnl = contracts * (exit_mid - entry_mid) * CONTRACT_MULTIPLIER
        net_pnl = max(-max_loss_dollars, gross_pnl - total_cost)

        equity = max(0.0, equity + net_pnl)
        mtm_equity_by_bar[actual_exit_idx] = equity
        last_bar_filled = actual_exit_idx

        friction_ratios.append(
            total_cost / max(1e-6, contracts * entry_mid * CONTRACT_MULTIPLIER)
        )
        trades_out.append(
            OptionTrade(
                symbol=symbol,
                structure=structure,
                direction=u_trade.direction,
                right=right,
                entry_date=u_trade.entry_date,
                exit_date=bars[actual_exit_idx].date,
                entry_spot=entry_spot,
                exit_spot=actual_exit_spot,
                long_strike=k_long,
                short_strike=k_short,
                contracts=contracts,
                entry_debit_per_share=entry_mid,
                exit_value_per_share=exit_mid,
                max_loss_dollars=max_loss_dollars,
                cost_dollars=total_cost,
                net_pnl=net_pnl,
                return_on_risk_pct=(net_pnl / max_loss_dollars) * 100.0,
                exit_reason=exit_reason,
            )
        )

    # Fill remaining tail bars after last trade exit with final realized equity.
    for b_idx in range(last_bar_filled + 1, n_bars):
        mtm_equity_by_bar[b_idx] = equity

    # Compute daily MTM returns and MTM max drawdown.
    daily_rets: list[float] = []
    peak = initial_capital
    worst_dd = 0.0
    prev_eq = initial_capital
    for eq in mtm_equity_by_bar:
        if eq > peak:
            peak = eq
        if peak > 0.0:
            dd = ((eq - peak) / peak) * 100.0
            if dd < worst_dd:
                worst_dd = dd
        daily_rets.append((eq / prev_eq - 1.0) if prev_eq > 0.0 else 0.0)
        prev_eq = eq

    n_exec = len(trades_out)
    wins = sum(1 for t in trades_out if t.net_pnl > 0.0)
    losses = n_exec - wins
    gp = sum(t.net_pnl for t in trades_out if t.net_pnl > 0.0)
    gl = abs(sum(t.net_pnl for t in trades_out if t.net_pnl <= 0.0))
    pf = (gp / gl) if gl > 0.0 else (99.99 if gp > 0.0 else 0.0)

    total_ret_pct = ((equity / initial_capital) - 1.0) * 100.0 if initial_capital > 0.0 else 0.0
    years = n_bars / TRADING_DAYS_PER_YEAR if n_bars else 0.0
    if years > 0.0 and initial_capital > 0.0:
        cagr_pct = -100.0 if equity <= 0.0 else (((equity / initial_capital) ** (1.0 / years)) - 1.0) * 100.0
    else:
        cagr_pct = 0.0

    if len(daily_rets) >= 2:
        mu = sum(daily_rets) / len(daily_rets)
        var = sum((r - mu) ** 2 for r in daily_rets) / (len(daily_rets) - 1)
        sharpe = (mu / math.sqrt(var)) * math.sqrt(TRADING_DAYS_PER_YEAR) if var > 1e-24 else 0.0
    else:
        sharpe = 0.0

    avg_fric = (sum(friction_ratios) / len(friction_ratios)) * 100.0 if friction_ratios else 0.0

    return OptionsTwinSummary(
        symbol=symbol,
        structure=structure,
        underlying_signals=len(underlying_trades),
        executed_trades=n_exec,
        skipped_max_loss_gate=skipped_gate,
        wins=wins,
        losses=losses,
        win_rate=(wins / n_exec) if n_exec > 0 else 0.0,
        profit_factor=pf,
        total_return_pct=total_ret_pct,
        cagr_pct=cagr_pct,
        sharpe=sharpe,
        max_drawdown_pct=worst_dd,
        avg_friction_pct_of_debit=avg_fric,
        loser_early_3dte_exits=loser_early_exits,
        trades=tuple(trades_out),
    )
