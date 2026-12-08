"""Bailey & Lopez de Prado (2014) multiple-testing and backtest performance metrics.

Pure Python standard library implementation matching Vertex Research's formulas in
`packages/api/src/quant-lab/quant-multiple-testing.ts` and `docs/backtest-statistics.md`.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

from .engine import BacktestResult, Trade

EULER_GAMMA = 0.5772156649015329
TRADING_DAYS_PER_YEAR = 252.0


def normal_cdf(x: float) -> float:
    """Standard normal cumulative distribution function Phi(x)."""
    return 0.5 * math.erfc(-x / math.sqrt(2.0))


def normal_quantile(p: float) -> float:
    """Acklam rational approximation to the standard normal quantile Phi^{-1}(p)."""
    if not (0.0 < p < 1.0):
        raise ValueError(f"probability must lie strictly in (0, 1), got {p}")

    a = (
        -3.969683028665376e01,
        2.209460984245205e02,
        -2.759285104469687e02,
        1.383577518672690e02,
        -3.066479806614716e01,
        2.506628277459239e00,
    )
    b = (
        -5.447609879822406e01,
        1.615858368580409e02,
        -1.556989798598866e02,
        6.680131188771972e01,
        -1.328068155288572e01,
    )
    c = (
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e00,
        -2.549732539343734e00,
        4.374664141464968e00,
        2.938163982698783e00,
    )
    d = (
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e00,
        3.754408661907416e00,
    )

    p_low = 0.02425
    p_high = 1.0 - p_low

    if p < p_low:
        q = math.sqrt(-2.0 * math.log(p))
        num = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q) + c[5]
        den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q) + 1.0
        return num / den
    if p <= p_high:
        q = p - 0.5
        r = q * q
        num = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
        den = (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r) + 1.0
        return num / den
    q = math.sqrt(-2.0 * math.log(1.0 - p))
    num = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q) + c[5]
    den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q) + 1.0
    return -(num / den)


def expected_max_sharpe(n_trials: int, sharpe_variance: float) -> float:
    """Expected maximum per-observation Sharpe across `n_trials` unskilled trials."""
    if n_trials < 2 or sharpe_variance <= 0.0:
        return 0.0
    return math.sqrt(sharpe_variance) * (
        (1.0 - EULER_GAMMA) * normal_quantile(1.0 - 1.0 / n_trials)
        + EULER_GAMMA * normal_quantile(1.0 - 1.0 / (n_trials * math.e))
    )


@dataclass(frozen=True)
class DeflatedSharpe:
    """Deflated Sharpe Ratio output (Bailey & Lopez de Prado 2014)."""

    sharpe: float
    trials: int
    sharpe_variance: float
    observations: int
    expected_max_sharpe: float
    z: float
    probability: float


def deflated_sharpe(
    *,
    sharpe: float,
    trials: int,
    sharpe_variance: float,
    observations: int,
    skew: float,
    kurtosis: float,
) -> DeflatedSharpe | None:
    """Compute per-observation Deflated Sharpe Ratio (kurtosis is raw: 3.0 for normal)."""
    benchmark = expected_max_sharpe(trials, sharpe_variance)
    radicand = 1.0 - skew * sharpe + ((kurtosis - 1.0) / 4.0) * (sharpe**2)
    if observations < 2 or not (radicand > 0.0):
        return None
    z = ((sharpe - benchmark) * math.sqrt(observations - 1.0)) / math.sqrt(radicand)
    return DeflatedSharpe(
        sharpe=sharpe,
        trials=trials,
        sharpe_variance=sharpe_variance,
        observations=observations,
        expected_max_sharpe=benchmark,
        z=z,
        probability=normal_cdf(z),
    )


def benjamini_hochberg(p_values: Sequence[float]) -> list[float]:
    """Benjamini-Hochberg (1995) FDR-adjusted q-values in input order."""
    m = len(p_values)
    if m == 0:
        return []
    order = sorted(range(m), key=lambda idx: p_values[idx])
    adjusted = [1.0] * m
    running = 1.0
    for rank in range(m, 0, -1):
        idx = order[rank - 1]
        running = min(running, (p_values[idx] * m) / rank)
        adjusted[idx] = max(0.0, min(1.0, running))
    return adjusted


@dataclass(frozen=True)
class PerformanceMetrics:
    """Complete trade-level and return-series performance metrics for one backtest."""

    trades: int
    wins: int
    losses: int
    win_rate: float
    profit_factor: float
    expectancy_r: float
    expectancy_bps: float
    avg_win_r: float
    avg_loss_r: float
    avg_hold_bars: float
    total_return_pct: float
    cagr_pct: float
    sharpe: float
    sharpe_per_bar: float
    sortino: float
    max_drawdown_pct: float
    calmar: float
    observations: int
    skew: float
    kurtosis: float
    psr: float
    p_value_two_sided: float
    top5_pnl_share: float
    stop_exits: int
    tp_exits: int
    time_exits: int


def _moments(values: Sequence[float]) -> tuple[float, float, float, float]:
    """Return (mean, sample_std, skew, raw_kurtosis) for a return series."""
    n = len(values)
    if n < 2:
        return (values[0] if n == 1 else 0.0), 0.0, 0.0, 3.0
    mu = sum(values) / n
    diffs = [v - mu for v in values]
    m2 = sum(d * d for d in diffs) / n
    sample_var = sum(d * d for d in diffs) / (n - 1)
    std = math.sqrt(sample_var) if sample_var > 0.0 else 0.0
    if m2 <= 1e-24:
        return mu, 0.0, 0.0, 3.0
    m3 = sum(d**3 for d in diffs) / n
    m4 = sum(d**4 for d in diffs) / n
    skew = m3 / (m2**1.5)
    kurtosis = m4 / (m2**2)
    return mu, std, skew, kurtosis


def _max_drawdown(equity_values: Sequence[float]) -> float:
    """Return max peak-to-trough drawdown as a negative percentage (e.g. -12.4)."""
    if not equity_values:
        return 0.0
    peak = equity_values[0]
    worst = 0.0
    for eq in equity_values:
        if eq > peak:
            peak = eq
        if peak > 0.0:
            dd = (eq - peak) / peak
            if dd < worst:
                worst = dd
    return worst * 100.0


def _top5_pnl_share(trades: Sequence[Trade]) -> float:
    """Fraction of total net PnL coming from the 5 best trades (0..1+ when net PnL > 0)."""
    if not trades:
        return 0.0
    total_pnl = sum(t.net_pnl for t in trades)
    if total_pnl <= 0.0:
        return 0.0
    top5 = sum(sorted((t.net_pnl for t in trades), reverse=True)[:5])
    return top5 / total_pnl


def compute_metrics(
    result: BacktestResult,
    *,
    periods_per_year: float = TRADING_DAYS_PER_YEAR,
) -> PerformanceMetrics:
    """Compute complete trade-level and mark-to-market return metrics."""
    trades = result.trades
    n_trades = len(trades)
    wins_list = [t for t in trades if t.net_pnl > 0.0]
    losses_list = [t for t in trades if t.net_pnl <= 0.0]
    n_wins = len(wins_list)
    n_losses = len(losses_list)

    win_rate = (n_wins / n_trades) if n_trades > 0 else 0.0
    gross_profit = sum(t.net_pnl for t in wins_list)
    gross_loss = abs(sum(t.net_pnl for t in losses_list))
    if gross_loss > 0.0:
        profit_factor = gross_profit / gross_loss
    elif gross_profit > 0.0:
        profit_factor = 99.99
    else:
        profit_factor = 0.0

    expectancy_r = (sum(t.r_multiple for t in trades) / n_trades) if n_trades > 0 else 0.0
    expectancy_bps = (sum(t.return_bps for t in trades) / n_trades) if n_trades > 0 else 0.0
    avg_win_r = (sum(t.r_multiple for t in wins_list) / n_wins) if n_wins > 0 else 0.0
    avg_loss_r = (sum(t.r_multiple for t in losses_list) / n_losses) if n_losses > 0 else 0.0
    avg_hold = (sum(t.hold_bars for t in trades) / n_trades) if n_trades > 0 else 0.0

    eq_vals = [eq for _, eq in result.equity_curve]
    start_eq = result.config.initial_capital
    end_eq = eq_vals[-1] if eq_vals else start_eq
    total_return_pct = ((end_eq / start_eq) - 1.0) * 100.0 if start_eq > 0.0 else 0.0

    rets = result.bar_returns
    obs = len(rets)
    years = obs / periods_per_year if periods_per_year > 0.0 else 0.0
    if years > 0.0 and start_eq > 0.0:
        cagr_pct = -100.0 if end_eq <= 0.0 else ((end_eq / start_eq) ** (1.0 / years) - 1.0) * 100.0
    else:
        cagr_pct = 0.0

    mu, std, skew, kurtosis = _moments(rets)
    sharpe_per_bar = (mu / std) if std > 0.0 else 0.0
    sharpe = sharpe_per_bar * math.sqrt(periods_per_year) if std > 0.0 else 0.0

    downside_sq = [min(0.0, r) ** 2 for r in rets]
    downside_dev = math.sqrt(sum(downside_sq) / len(rets)) if rets else 0.0
    sortino = (mu / downside_dev) * math.sqrt(periods_per_year) if downside_dev > 0.0 else 0.0

    max_dd_pct = _max_drawdown(eq_vals)
    calmar = (cagr_pct / abs(max_dd_pct)) if max_dd_pct < 0.0 else 0.0

    psr_obj = deflated_sharpe(
        sharpe=sharpe_per_bar,
        trials=1,
        sharpe_variance=0.0,
        observations=obs,
        skew=skew,
        kurtosis=kurtosis,
    )
    psr = psr_obj.probability if psr_obj is not None else 0.5

    # Two-sided t-statistic p-value on trade R-multiples (normal approx for n >= 30;
    # Wallace/df-penalized conservative scaling when n < 30 to avoid thin-sample anti-conservatism).
    if n_trades >= 2:
        r_vals = [t.r_multiple for t in trades]
        r_mu, r_std, _, _ = _moments(r_vals)
        if r_std > 0.0:
            t_stat = abs(r_mu) / (r_std / math.sqrt(n_trades))
            if n_trades < 30:
                df = n_trades - 1
                z_eff = math.sqrt(df * math.log(1.0 + (t_stat * t_stat) / df))
            else:
                z_eff = t_stat
            p_val = max(0.0, min(1.0, 2.0 * (1.0 - normal_cdf(z_eff))))
        else:
            p_val = 1.0
    else:
        p_val = 1.0

    stop_exits = sum(1 for t in trades if t.exit_reason == "stop")
    tp_exits = sum(1 for t in trades if t.exit_reason == "tp")
    time_exits = sum(1 for t in trades if t.exit_reason == "time_stop")

    return PerformanceMetrics(
        trades=n_trades,
        wins=n_wins,
        losses=n_losses,
        win_rate=win_rate,
        profit_factor=profit_factor,
        expectancy_r=expectancy_r,
        expectancy_bps=expectancy_bps,
        avg_win_r=avg_win_r,
        avg_loss_r=avg_loss_r,
        avg_hold_bars=avg_hold,
        total_return_pct=total_return_pct,
        cagr_pct=cagr_pct,
        sharpe=sharpe,
        sharpe_per_bar=sharpe_per_bar,
        sortino=sortino,
        max_drawdown_pct=max_dd_pct,
        calmar=calmar,
        observations=obs,
        skew=skew,
        kurtosis=kurtosis,
        psr=psr,
        p_value_two_sided=p_val,
        top5_pnl_share=_top5_pnl_share(trades),
        stop_exits=stop_exits,
        tp_exits=tp_exits,
        time_exits=time_exits,
    )
