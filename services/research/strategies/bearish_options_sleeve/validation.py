"""Validation battery: N_eff-aware DSR, holdouts, crisis attribution, Monte Carlo, gates, and Nautilus parity.

Reuses `qc_ports.allocation` (`daily_returns`, `sharpe`, `out_of_sample_sharpe`, `window_metrics`,
`monte_carlo`), `qc_ports.metrics` (`summarize`), `qc_ports.ledger.run_ledger`,
`qc_ports.nautilus_runner.run_nautilus`, and `backtesting.optimizer.deflated_sharpe_ratio`.
"""
from __future__ import annotations

import math
import random
from collections.abc import Mapping, Sequence
from statistics import NormalDist

from backtesting.optimizer import EULER_GAMMA, deflated_sharpe_ratio
from strategies.gate_profiles import (
    BearishHedgeInput,
    Layer1AuditInput,
    OptionComboCostModel,
    OptionComboTrade,
    StrategyFamilyGateReport,
    evaluate_strategy_family_gate,
)
from strategies.qc_ports import allocation as al
from strategies.qc_ports import ledger as lg
from strategies.qc_ports import metrics as qm
from strategies.qc_ports import nautilus_runner as nr
from strategies.qc_ports.book import PricedTrade

__all__ = [
    "HOLDOUT_WINDOWS",
    "PRIMARY_BEAR_REGIMES",
    "PRIOR_BEARISH_TRIALS",
    "REGIME_WINDOWS",
    "THREE_ETF_BEAR_REGIMES",
    "active_regime_sharpe",
    "bear_call_inversion_attribution",
    "date_clustered_ror_monte_carlo",
    "effective_trial_count",
    "STRATEGY_FAMILY",
    "evaluate_gates",
    "evaluate_v2_gates",
    "holdout_breakdown",
    "neff_deflated_sharpe",
    "regime_breakdown",
    "verify_nautilus_parity",
]

_NORMAL = NormalDist()
PARITY_REL_TOL = 1e-6
PRIOR_BEARISH_TRIALS = 2  # bearish-put-spread + nautilus-bear-replay-202612

HOLDOUT_WINDOWS: tuple[tuple[str, str, str], ...] = (
    ("holdout_2017_2019", "2017-01-03", "2019-12-31"),
    ("holdout_2020_2023", "2020-01-02", "2023-12-29"),
    ("holdout_2024_2026", "2024-01-02", "2026-12-14"),
)

REGIME_WINDOWS: tuple[tuple[str, str, str], ...] = (
    ("gfc_2008", "2008-01-02", "2009-03-09"),
    ("bear_2018_q4", "2018-10-01", "2018-12-31"),
    ("covid_2020", "2020-02-19", "2020-03-23"),
    ("bear_2022", "2022-01-03", "2022-10-14"),
    ("downtrend_2026_q4", "2026-10-01", "2026-12-14"),
)

PRIMARY_BEAR_REGIMES = ("gfc_2008", "bear_2018_q4", "bear_2022")
THREE_ETF_BEAR_REGIMES = ("bear_2018_q4", "covid_2020", "bear_2022")


def _pearson(xs: Sequence[float], ys: Sequence[float]) -> float | None:
    n = len(xs)
    if n < 3 or len(ys) != n:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    if sxx <= 0.0 or syy <= 0.0:
        return None
    val = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / math.sqrt(sxx * syy)
    return max(-1.0, min(1.0, val))


def _moments(returns: Sequence[float]) -> tuple[float, float, float, float]:
    """Mean, sample std, skewness, and raw (non-excess) kurtosis."""
    n = len(returns)
    if n < 2:
        return (returns[0] if returns else 0.0), 0.0, 0.0, 3.0
    mu = sum(returns) / n
    m2 = sum((x - mu) ** 2 for x in returns) / n
    if m2 <= 0.0:
        return mu, 0.0, 0.0, 3.0
    m3 = sum((x - mu) ** 3 for x in returns) / n
    m4 = sum((x - mu) ** 4 for x in returns) / n
    std = math.sqrt(m2 * n / (n - 1))
    return mu, std, m3 / (m2 ** 1.5), m4 / (m2 ** 2)


def daily_return_map(result: lg.LedgerResult) -> dict[str, float]:
    """Map `date -> simple daily return` for indices 1..len-1."""
    rets = al.daily_returns(result.equity)
    return {day: ret for day, ret in zip(result.dates[1:], rets)}


def effective_trial_count(return_maps: Mapping[str, Mapping[str, float]]) -> dict:
    """Compute effective independent trial count `N_eff = M^2 / sum(R_ij^2)` over common dates.

    Excludes zero-variance (0-trade/flat) series from `R` before computing `N_eff`, guaranteeing
    `1.0 <= N_eff <= M` (where `M` is the number of active non-flat trials). Also returns daily
    per-observation Sharpe variance (`ddof = 1`) computed on the identical aligned date window.
    """
    keys = sorted(return_maps.keys())
    n_raw = len(keys)
    if n_raw == 0:
        return {
            "nRaw": 0, "nActive": 0, "excludedZeroVar": [], "commonDays": 0,
            "nEff": 0.0, "meanAbsCorr": None, "maxCorr": None, "dailySharpeVariance": None,
        }
    common_dates = sorted(set.intersection(*(set(return_maps[k].keys()) for k in keys)))
    active_keys: list[str] = []
    excluded: list[str] = []
    aligned: dict[str, list[float]] = {}
    daily_sharpes: list[float] = []

    for k in keys:
        series = [return_maps[k][d] for d in common_dates]
        mu, std, _skew, _kurt = _moments(series)
        if len(series) < 3 or std <= 0.0:
            excluded.append(k)
            continue
        active_keys.append(k)
        aligned[k] = series
        daily_sharpes.append(mu / std)

    m = len(active_keys)
    if m == 0:
        return {
            "nRaw": n_raw, "nActive": 0, "excludedZeroVar": excluded, "commonDays": len(common_dates),
            "nEff": 0.0, "meanAbsCorr": None, "maxCorr": None, "dailySharpeVariance": None,
        }

    sum_r2 = float(m)  # diagonal entries R_ii = 1
    off_abs: list[float] = []
    off_raw: list[float] = []
    for i in range(m):
        for j in range(i + 1, m):
            corr = _pearson(aligned[active_keys[i]], aligned[active_keys[j]])
            c = 0.0 if corr is None else corr
            sum_r2 += 2.0 * c * c
            off_abs.append(abs(c))
            off_raw.append(c)

    n_eff = max(1.0, min(float(m), (m * m) / sum_r2))
    sr_var: float | None = None
    if m >= 2:
        mean_sr = sum(daily_sharpes) / m
        sr_var = sum((s - mean_sr) ** 2 for s in daily_sharpes) / (m - 1)

    return {
        "nRaw": n_raw,
        "nActive": m,
        "excludedZeroVar": excluded,
        "commonDays": len(common_dates),
        "nEff": n_eff,
        "meanAbsCorr": (sum(off_abs) / len(off_abs)) if off_abs else None,
        "maxCorr": max(off_raw) if off_raw else None,
        "dailySharpeVariance": sr_var,
    }


def continuous_expected_max_sharpe(n_eff: float, sharpe_variance: float) -> float:
    """Continuous Bailey & Lopez de Prado (2014) expected max Sharpe with zero cliff at N_eff = 2."""
    if not (math.isfinite(n_eff) and n_eff >= 0.0 and math.isfinite(sharpe_variance) and sharpe_variance >= 0.0):
        raise ValueError("n_eff and sharpe_variance must be finite and non-negative")
    if n_eff <= 1.0 or sharpe_variance == 0.0:
        return 0.0
    p1 = 1.0 - 1.0 / n_eff
    p2 = 1.0 - 1.0 / (n_eff * math.e)
    z1 = _NORMAL.inv_cdf(max(1e-12, min(1.0 - 1e-12, p1)))
    z2 = _NORMAL.inv_cdf(max(1e-12, min(1.0 - 1e-12, p2)))
    raw = math.sqrt(sharpe_variance) * ((1.0 - EULER_GAMMA) * z1 + EULER_GAMMA * z2)
    return max(0.0, raw)


def neff_deflated_sharpe(
    returns: Sequence[float],
    *,
    n_raw: int,
    n_eff: float,
    sharpe_variance: float | None,
    prior_trials: int = PRIOR_BEARISH_TRIALS,
) -> dict:
    """Compute DSR(N_eff), conservative DSR(N_raw), and cumulative DSR(N_raw + prior_trials)."""
    n_obs = len(returns)
    mu, std, skew, kurt = _moments(returns)
    if n_obs < 2 or std <= 0.0:
        return {
            "dailySharpe": None, "skew": skew, "kurtosis": kurt, "nObs": n_obs,
            "dsrNeff": None, "expectedMaxSharpeNeff": None,
            "dsrRaw": None, "expectedMaxSharpeRaw": None,
            "dsrCumulative": None, "nCumulative": n_raw + prior_trials,
        }
    sr = mu / std
    radicand = 1.0 - skew * sr + (kurt - 1.0) / 4.0 * sr * sr
    if not (math.isfinite(radicand) and radicand > 0.0):
        return {
            "dailySharpe": sr, "skew": skew, "kurtosis": kurt, "nObs": n_obs,
            "dsrNeff": None, "expectedMaxSharpeNeff": None,
            "dsrRaw": None, "expectedMaxSharpeRaw": None,
            "dsrCumulative": None, "nCumulative": n_raw + prior_trials,
        }
    var = sharpe_variance if (sharpe_variance is not None and math.isfinite(sharpe_variance) and sharpe_variance >= 0.0) else (radicand / (n_obs - 1))
    denom = math.sqrt(radicand)
    scale = math.sqrt(n_obs - 1)

    bench_neff = continuous_expected_max_sharpe(max(1.0, n_eff), var)
    dsr_neff = _NORMAL.cdf((sr - bench_neff) * scale / denom)

    if n_raw >= 2:
        raw_res = deflated_sharpe_ratio(sr, n_raw, var, n_obs, skew, kurt)
        dsr_raw, bench_raw = raw_res.probability, raw_res.expected_max_sharpe
    else:
        dsr_raw, bench_raw = _NORMAL.cdf(sr * scale / denom), 0.0

    n_cum = max(2, n_raw + prior_trials)
    cum_res = deflated_sharpe_ratio(sr, n_cum, var, n_obs, skew, kurt)

    return {
        "dailySharpe": sr,
        "skew": skew,
        "kurtosis": kurt,
        "nObs": n_obs,
        "dsrNeff": dsr_neff,
        "expectedMaxSharpeNeff": bench_neff,
        "dsrRaw": dsr_raw,
        "expectedMaxSharpeRaw": bench_raw,
        "dsrCumulative": cum_res.probability,
        "nCumulative": n_cum,
    }


def _slice_sharpe(result: lg.LedgerResult, start: str, end: str) -> tuple[float | None, int]:
    picked = [idx for idx, d in enumerate(result.dates) if start <= d <= end]
    if len(picked) < 2:
        return None, 0
    first_idx, last_idx = picked[0], picked[-1]
    base = result.equity[first_idx - 1] if first_idx > 0 else result.capital
    eq = [base, *result.equity[first_idx : last_idx + 1]]
    rets = al.daily_returns(eq)
    if len(rets) < 2:
        return None, len(rets)
    return al.sharpe(rets), len(rets)


def _overlap_trade_count(trades: Sequence[Mapping], start: str, end: str) -> int:
    return sum(1 for t in trades if t["entryDate"] <= end and t["exitDate"] >= start)


def holdout_breakdown(result: lg.LedgerResult) -> dict:
    """Chronological OOS holdout windows (`2017-2019`, `2020-2023`, `2024-2026`) + stitched OOS Sharpe."""
    windows: dict[str, dict | None] = {}
    stitched_returns: list[float] = []
    for name, start, end in HOLDOUT_WINDOWS:
        wm = al.window_metrics(result, start, end)
        sh, n_days = _slice_sharpe(result, start, end)
        if wm is None:
            windows[name] = None
            continue
        picked = [idx for idx, d in enumerate(result.dates) if start <= d <= end]
        first_idx, last_idx = picked[0], picked[-1]
        base = result.equity[first_idx - 1] if first_idx > 0 else result.capital
        stitched_returns.extend(al.daily_returns([base, *result.equity[first_idx : last_idx + 1]]))
        windows[name] = {
            **wm,
            "sharpe": sh,
            "days": n_days,
            "trades": _overlap_trade_count(result.trades, start, end),
        }
    stitched_sharpe = al.sharpe(stitched_returns) if len(stitched_returns) >= 2 else None
    oos_from, autopilot_oos_sharpe = al.out_of_sample_sharpe(result)
    return {
        "windows": windows,
        "stitchedHoldoutSharpe": stitched_sharpe,
        "autopilotOosFrom": oos_from,
        "autopilotOosSharpe": autopilot_oos_sharpe,
    }


def regime_breakdown(result: lg.LedgerResult) -> dict[str, dict | None]:
    """Crisis & bear-regime return, max drawdown, Sharpe, and overlapping trade count."""
    out: dict[str, dict | None] = {}
    for name, start, end in REGIME_WINDOWS:
        wm = al.window_metrics(result, start, end)
        if wm is None:
            out[name] = None
            continue
        sh, _days = _slice_sharpe(result, start, end)
        out[name] = {
            **wm,
            "sharpe": sh,
            "trades": _overlap_trade_count(result.trades, start, end),
        }
    return out


def active_regime_sharpe(result: lg.LedgerResult) -> float | None:
    """Diagnostic annualized Sharpe over days with >= 1 open position (or exit return day)."""
    rets = al.daily_returns(result.equity)
    active = [
        r
        for i, r in enumerate(rets)
        if result.open_positions[i] > 0 or result.open_positions[i + 1] > 0
    ]
    if len(active) < 5:
        return None
    return al.sharpe(active)


def date_clustered_ror_monte_carlo(
    trades: Sequence[Mapping],
    *,
    risk_per_trade: float = 0.02,
    paths: int = 1000,
    seed: int = 20261215,
) -> dict | None:
    """Diagnostic multiplicative Monte Carlo resampling entry-date clusters together."""
    if not trades:
        return None
    by_date: dict[str, list[float]] = {}
    for t in trades:
        by_date.setdefault(t["entryDate"], []).append(float(t["returnOnRisk"]))
    clusters = list(by_date.values())
    rng = random.Random(seed)
    n_clusters = len(clusters)
    profitable = 0
    drawdowns: list[float] = []
    for _ in range(paths):
        equity = peak = 1.0
        worst = 0.0
        for _step in range(n_clusters):
            cluster = clusters[rng.randrange(n_clusters)]
            cluster_ret = sum(risk_per_trade * ror for ror in cluster)
            equity = max(0.0, equity * (1.0 + cluster_ret))
            peak = max(peak, equity)
            worst = min(worst, equity / peak - 1.0 if peak > 0 else -1.0)
        profitable += equity > 1.0
        drawdowns.append(worst)
    drawdowns.sort()
    p5_idx = int(0.05 * (len(drawdowns) - 1))
    return {
        "paths": paths,
        "clusters": n_clusters,
        "probabilityOfProfit": profitable / paths,
        "drawdownP5": drawdowns[p5_idx],
        "worstDrawdown": drawdowns[0],
    }


def bear_call_inversion_attribution(
    trades: Sequence[Mapping],
    vix_ratio_by_date: Mapping[str, float | None],
    *,
    threshold: float = 1.15,
) -> dict:
    """Split trade stats by `VIX/VIX3M >= threshold` vs `< threshold` at entry."""
    inverted: list[Mapping] = []
    normal: list[Mapping] = []
    for t in trades:
        r = vix_ratio_by_date.get(t["entryDate"])
        if r is not None and r >= threshold:
            inverted.append(t)
        else:
            normal.append(t)

    def _agg(items: Sequence[Mapping]) -> dict:
        if not items:
            return {"trades": 0, "winRate": None, "totalPnl": 0.0, "meanRor": None}
        return {
            "trades": len(items),
            "winRate": sum(1 for t in items if t["pnl"] > 0) / len(items),
            "totalPnl": round(sum(t["pnl"] for t in items), 2),
            "meanRor": sum(t["returnOnRisk"] for t in items) / len(items),
        }

    return {"threshold": threshold, "inverted": _agg(inverted), "belowThreshold": _agg(normal)}


STRATEGY_FAMILY = "bearish-hedge-sleeve"


def evaluate_v2_gates(
    *,
    seed: str,
    trades_total: int,
    trades_oos: int,
    oos_returns: Sequence[float],
    oos_max_drawdown: float,
    trials_total: int,
    years_covered: float,
    bearish_hedge: BearishHedgeInput,
    combo_trades: Sequence[OptionComboTrade],
    combo_default_model: OptionComboCostModel | None = None,
    combo_account_nlv_dollars: float | None = None,
    layer1_audit: Layer1AuditInput | None = None,
    regime_split_validated: bool = True,
    bootstrap_resamples: int = 1000,
) -> StrategyFamilyGateReport:
    """Evaluates a bearish options hedge sleeve via `vertex-gate-profiles-v2` (`bearish-hedge-sleeve`).

    Drops standalone bull-market Sharpe >= 0.50 and evaluates portfolio-marginal Max DD / Calmar
    improvement, bear-regime conditional alpha, always-on put baseline lift, bull carry drag cap,
    anti-chase relief-bounce entry, and VIX-spike widened NBBO combo stress.
    """
    return evaluate_strategy_family_gate(
        family=STRATEGY_FAMILY,
        seed=seed,
        trades_total=trades_total,
        trades_oos=trades_oos,
        regimes_covered=bearish_hedge.total_bear_regimes,
        oos_returns=oos_returns,
        oos_max_drawdown=oos_max_drawdown,
        trials_total=trials_total,
        years_covered=years_covered,
        regime_split_validated=regime_split_validated,
        bearish_hedge=bearish_hedge,
        combo_trades=combo_trades,
        combo_default_model=combo_default_model,
        combo_account_nlv_dollars=combo_account_nlv_dollars,
        layer1_audit=layer1_audit,
        bootstrap_resamples=bootstrap_resamples,
    )


def evaluate_gates(
    summary: Mapping,
    holdouts: Mapping,
    regimes: Mapping[str, Mapping | None],
    dsr_info: Mapping,
    mc: Mapping | None,
    baseline_sharpe: float | None,
    stress_2x_sharpe: float | None,
    *,
    bear_regime_keys: Sequence[str] = PRIMARY_BEAR_REGIMES,
) -> dict:
    """Evaluate Vertex gates G3 through G8 transparently."""
    trades = summary.get("trades")
    full_sh = summary.get("sharpe")
    auto_oos = holdouts.get("autopilotOosSharpe")
    stitched_oos = holdouts.get("stitchedHoldoutSharpe")
    dsr_neff = dsr_info.get("dsrNeff")
    max_dd = summary.get("maxDrawdown")
    mc_prob = None if mc is None else mc.get("probabilityOfProfit")
    mc_dd5 = None if mc is None else mc.get("drawdownP5")

    pos_bears = sum(
        1
        for k in bear_regime_keys
        if regimes.get(k) is not None and regimes[k]["return"] > 0.0
    )

    def _ok(val: float | None, floor: float) -> bool:
        return val is not None and math.isfinite(val) and val >= floor

    checks = [
        {"gate": "G3", "check": "trades >= 30", "pass": _ok(trades, 30), "value": trades},
        {
            "gate": "G4",
            "check": "full Sharpe >= 0.50 AND Autopilot OOS >= 0.50 AND stitched holdout >= 0.50",
            "pass": _ok(full_sh, 0.50) and _ok(auto_oos, 0.50) and _ok(stitched_oos, 0.50),
            "value": {"full": full_sh, "autopilotOos": auto_oos, "stitchedHoldout": stitched_oos},
        },
        {"gate": "G5", "check": "DSR(N_eff) >= 0.95", "pass": _ok(dsr_neff, 0.95), "value": dsr_neff},
        {
            "gate": "G6",
            "check": "MC P(profit) >= 0.80 AND drawdownP5 >= -35%",
            "pass": _ok(mc_prob, 0.80) and _ok(mc_dd5, -0.35),
            "value": {"probabilityOfProfit": mc_prob, "drawdownP5": mc_dd5},
        },
        {
            "gate": "G7",
            "check": "MaxDD >= -25% AND full Sharpe > matching always-on baseline",
            "pass": (
                _ok(max_dd, -0.25)
                and full_sh is not None
                and baseline_sharpe is not None
                and full_sh > baseline_sharpe
            ),
            "value": {"maxDrawdown": max_dd, "sharpe": full_sh, "baselineSharpe": baseline_sharpe},
        },
        {
            "gate": "G8",
            "check": f"2x cost stress Sharpe > 0 AND positive in >= 2/3 bear regimes ({','.join(bear_regime_keys)})",
            "pass": (
                stress_2x_sharpe is not None
                and math.isfinite(stress_2x_sharpe)
                and stress_2x_sharpe > 0.0
                and pos_bears >= 2
            ),
            "value": {"stress2xSharpe": stress_2x_sharpe, "positiveBearRegimes": pos_bears, "outOf": len(bear_regime_keys)},
        },
    ]
    passed = sum(1 for c in checks if c["pass"])
    return {
        "passed": passed,
        "total": len(checks),
        "allPass": passed == len(checks),
        "verdict": "PASS" if passed == len(checks) else "FAIL",
        "checks": checks,
    }


def verify_nautilus_parity(
    trades: Sequence[PricedTrade],
    capital: float,
    dates: Sequence[str],
    *,
    tol: float = PARITY_REL_TOL,
) -> dict:
    """Run both `run_ledger` and `nautilus_runner.run_nautilus` and verify equity + trade parity."""
    ref = lg.run_ledger(trades, capital=capital, dates=dates)
    if not trades:
        return {
            "checked": True, "engine": "nautilus-trader", "trades": 0,
            "maxRelEquityDiff": 0.0, "tradeCountMatch": True, "pass": True,
        }
    naut = nr.run_nautilus(trades, capital=capital, dates=dates)
    if len(ref.equity) != len(naut.equity):
        return {
            "checked": True, "engine": naut.engine, "trades": len(ref.trades),
            "maxRelEquityDiff": math.inf, "tradeCountMatch": False, "pass": False,
        }
    max_rel = 0.0
    for a, b in zip(ref.equity, naut.equity):
        denom = max(1.0, abs(a))
        max_rel = max(max_rel, abs(a - b) / denom)
    trade_match = len(ref.trades) == len(naut.trades) and all(
        (r["symbol"], r["entryDate"], r["exitDate"], r["contracts"])
        == (n["symbol"], n["entryDate"], n["exitDate"], n["contracts"])
        for r, n in zip(ref.trades, naut.trades)
    )
    return {
        "checked": True,
        "engine": naut.engine,
        "trades": len(ref.trades),
        "maxRelEquityDiff": max_rel,
        "tradeCountMatch": trade_match,
        "pass": max_rel <= tol and trade_match,
    }


def summarize_ledger(
    result: lg.LedgerResult,
    n_trials: int = 1,
    sharpe_variance: float | None = None,
) -> dict:
    """Wrapper around `qc_ports.metrics.summarize` with full summary fields."""
    return qm.summarize(result, n_trials=n_trials, sharpe_variance=sharpe_variance)
