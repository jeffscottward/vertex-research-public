"""ML4T stats adapter for SeriesAnalytics and SignalEvaluation (research only, offline).

This module is the only place outside tests that imports ``empyrical`` or
``alphalens``. It wraps ``empyrical-reloaded`` (0.7.3, Apache-2.0) and
``alphalens-reloaded`` (0.5.1, Apache-2.0) on data supplied by the caller.
It never imports or calls ``empyrical.utils`` network fetchers (Yahoo, FRED,
Fama-French) and never uses ``alphalens.plotting`` or ``alphalens.tears``.

Pins: ``empyrical-reloaded==0.7.3`` and ``alphalens-reloaded==0.5.1``. Both are
lazy imports: the analytics package imports without them, and every call raises
``Ml4tUnavailable`` with an install hint when either is missing or a different
version. Install from ``services/research/requirements-ml4t-linux-py312.lock``.

Conventions (daily bars, 252 trading periods per year):
- ``realized_volatility`` uses ``empyrical.roll_annual_volatility`` over
  ``window`` simple returns (ddof 1, annualized by ``sqrt(252)``, in percent),
  matching ``SeriesAnalytics``, ``indicators.realized_volatility`` and
  ``gs_quant_backend``.
- ``exponential_volatility`` computes ``pandas`` EWMA standard deviation
  (``alpha = 1 - beta, adjust=False``) of ``empyrical.simple_returns``, times
  ``100 * sqrt(252)``, matching ``gs_quant_backend``.
- ``zscore`` computes the rolling z-score with sample standard deviation
  (ddof 1), returning ``None`` on exact flat windows.
- ``beta`` uses ``empyrical.roll_beta`` of simple returns on common dates.
- ``correlation`` computes the rolling Pearson correlation of simple returns on
  common dates, returning ``None`` on flat return windows.
- ``max_drawdown(window=None)`` computes the expanding worst drawdown from bar 0
  via ``empyrical.drawdown_series`` (its final value equals
  ``empyrical.max_drawdown``). ``max_drawdown(window=w)`` follows the
  ``SeriesAnalytics`` port contract (gs-quant windowed drawdown convention:
  lowest ``close / rolling_max(w) - 1`` over the trailing ``w`` bars). Note that
  ``empyrical.roll_max_drawdown(returns, w)`` uses a single ``w``-return window;
  see ``docs/vertex-rebuild/ml4t-stats.md``.
- ``performance_summary`` exposes ``empyrical`` scalar risk/return metrics
  (CAGR, volatility, Sharpe, Sortino, Calmar, max drawdown, omega, tail ratio,
  stability, and optional alpha/beta against a benchmark).
- ``Ml4tSignalEvaluation.evaluate_signal`` wraps
  ``alphalens.utils.get_clean_factor_and_forward_returns`` and
  ``alphalens.performance`` (rank IC, mean return by quantile, factor-weighted
  returns, quantile turnover and rank autocorrelation) with stdout silenced.
"""
from __future__ import annotations

import contextlib
import importlib
import io
import math
from collections.abc import Mapping, Sequence
from datetime import date

from .ports import FactorMap, IcSummary, PriceMap, Series, SignalEvaluationReport

EMPYRICAL_VERSION = "0.7.3"
ALPHALENS_VERSION = "0.5.1"
ENGINE_ID = f"ml4t-empyrical-{EMPYRICAL_VERSION}-alphalens-{ALPHALENS_VERSION}"
INSTALL_HINT = (
    "install the pinned lock: python -m pip install --no-deps --require-hashes --only-binary=:all: "
    "-r services/research/requirements-ml4t-linux-py312.lock"
)
MAX_ROWS = 200_000
MAX_WINDOW = 2_000
MAX_QUANTILES = 20
PERIODS_PER_YEAR = 252


class Ml4tUnavailable(RuntimeError):
    """empyrical-reloaded or alphalens-reloaded is missing or not the pinned version."""


def require() -> None:
    """Raise Ml4tUnavailable unless pinned empyrical-reloaded and alphalens-reloaded are importable."""
    for module_name, dist_name, expected in (
        ("empyrical", "empyrical-reloaded", EMPYRICAL_VERSION),
        ("alphalens", "alphalens-reloaded", ALPHALENS_VERSION),
    ):
        try:
            mod = importlib.import_module(module_name)
        except ImportError as error:
            raise Ml4tUnavailable(f"{dist_name}=={expected} is not installed; {INSTALL_HINT}") from error
        version = getattr(mod, "__version__", "unknown")
        if version != expected:
            raise Ml4tUnavailable(f"{dist_name} {version} found, {expected} is pinned; {INSTALL_HINT}")


def _modules() -> dict:
    require()
    return {
        "pd": importlib.import_module("pandas"),
        "ep": importlib.import_module("empyrical.stats"),
        "al_perf": importlib.import_module("alphalens.performance"),
        "al_utils": importlib.import_module("alphalens.utils"),
        "scipy_stats": importlib.import_module("scipy.stats"),
    }


def _clean_float(value: object) -> float | None:
    if value is None:
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _dates(name: str, dates: Sequence[str]) -> list[date]:
    if isinstance(dates, (str, bytes)) or not isinstance(dates, Sequence):
        raise TypeError(f"{name} must be a sequence of ISO dates")
    if len(dates) > MAX_ROWS:
        raise ValueError(f"{name} has more than {MAX_ROWS} rows")
    parsed = [date.fromisoformat(day) for day in dates]
    if any(later <= earlier for earlier, later in zip(parsed, parsed[1:])):
        raise ValueError(f"{name} must be strictly increasing")
    return parsed


def _numbers(name: str, values: Sequence[float], length: int, *, positive: bool) -> list[float]:
    if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
        raise TypeError(f"{name} must be a sequence of numbers")
    if len(values) != length:
        raise ValueError(f"{name} must have one value per date")
    out: list[float] = []
    for value in values:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(f"{name} must contain only finite numbers")
        if positive and value <= 0:
            raise ValueError(f"{name} must contain only positive prices")
        out.append(float(value))
    return out


def _window(window: int) -> int:
    if isinstance(window, bool) or not isinstance(window, int) or not 2 <= window <= MAX_WINDOW:
        raise ValueError(f"window must be an integer 2..{MAX_WINDOW}")
    return window


def _series(m: dict, days: list[date], values: list[float]):
    return m["pd"].Series(values, index=m["pd"].DatetimeIndex(days), dtype=float)


def _aligned(result, days: list[date], first_full: int) -> Series:
    """Map a pandas Series result back to ``days``; positions before ``first_full`` and non-finite become None."""
    by_day = {stamp.date(): _clean_float(value) for stamp, value in result.items()}
    return [None if index < first_full else by_day.get(day) for index, day in enumerate(days)]


def _prices(m: dict, dates: Sequence[str], closes: Sequence[float], name: str = "closes"):
    days = _dates("dates", dates)
    return days, _series(m, days, _numbers(name, closes, len(days), positive=name == "closes"))


class Ml4tSeriesAnalytics:
    """SeriesAnalytics implemented with empyrical-reloaded 0.7.3 (offline only)."""

    engine_id = ENGINE_ID

    def realized_volatility(self, dates: Sequence[str], closes: Sequence[float], window: int) -> Series:
        m, w = _modules(), _window(window)
        days, x = _prices(m, dates, closes)
        if len(days) <= w:
            return [None] * len(days)
        returns = m["ep"].simple_returns(x)
        result = m["ep"].roll_annual_volatility(returns, w, annualization=PERIODS_PER_YEAR) * 100.0
        return _aligned(result, days, w)

    def exponential_volatility(self, dates: Sequence[str], closes: Sequence[float], beta: float) -> Series:
        if isinstance(beta, bool) or not isinstance(beta, (int, float)) or not 0 <= beta < 1:
            raise ValueError("beta must be a number in [0, 1)")
        m = _modules()
        days, x = _prices(m, dates, closes)
        if len(days) < 3:
            return [None] * len(days)
        returns = m["ep"].simple_returns(x)
        deviation = returns.ewm(alpha=1.0 - float(beta), adjust=False).std()
        return _aligned(deviation * (100.0 * math.sqrt(PERIODS_PER_YEAR)), days, 2)

    def zscore(self, dates: Sequence[str], values: Sequence[float], window: int) -> Series:
        m, w = _modules(), _window(window)
        days, x = _prices(m, dates, values, "values")
        if len(days) < w:
            return [None] * len(days)
        rolling = x.rolling(w)
        z = (x - rolling.mean()) / rolling.std(ddof=1)
        out = _aligned(z, days, w - 1)
        flat = (rolling.max() == rolling.min()).tolist()
        return [None if is_flat else value for value, is_flat in zip(out, flat)]

    def _common_returns(
        self,
        m: dict,
        dates: Sequence[str],
        closes: Sequence[float],
        benchmark_dates: Sequence[str],
        benchmark_closes: Sequence[float],
    ):
        days = _dates("dates", dates)
        values = _numbers("closes", closes, len(days), positive=True)
        bench_days = _dates("benchmark_dates", benchmark_dates)
        bench = dict(zip(bench_days, _numbers("benchmark_closes", benchmark_closes, len(bench_days), positive=True)))
        common = [day for day in days if day in bench]
        own = dict(zip(days, values))
        return days, common, own, bench

    def beta(
        self,
        dates: Sequence[str],
        closes: Sequence[float],
        benchmark_dates: Sequence[str],
        benchmark_closes: Sequence[float],
        window: int,
    ) -> Series:
        m, w = _modules(), _window(window)
        days, common, own, bench = self._common_returns(m, dates, closes, benchmark_dates, benchmark_closes)
        if len(common) <= w:
            return [None] * len(days)
        own_ret = m["ep"].simple_returns(_series(m, common, [own[day] for day in common]))
        bench_ret = m["ep"].simple_returns(_series(m, common, [bench[day] for day in common]))
        result = _aligned(m["ep"].roll_beta(own_ret, bench_ret, w), common, w)
        by_day = dict(zip(common, result))
        return [by_day.get(day) for day in days]

    def correlation(
        self,
        dates: Sequence[str],
        closes: Sequence[float],
        benchmark_dates: Sequence[str],
        benchmark_closes: Sequence[float],
        window: int,
    ) -> Series:
        m, w = _modules(), _window(window)
        days, common, own, bench = self._common_returns(m, dates, closes, benchmark_dates, benchmark_closes)
        if len(common) <= w:
            return [None] * len(days)
        own_ret = m["ep"].simple_returns(_series(m, common, [own[day] for day in common]))
        bench_ret = m["ep"].simple_returns(_series(m, common, [bench[day] for day in common]))
        raw = own_ret.rolling(w).corr(bench_ret)
        flat_own = (own_ret.rolling(w).max() == own_ret.rolling(w).min()).to_dict()
        flat_bench = (bench_ret.rolling(w).max() == bench_ret.rolling(w).min()).to_dict()
        by_day: dict[date, float | None] = {}
        for index, day in enumerate(common):
            if index < w:
                by_day[day] = None
                continue
            stamp = m["pd"].Timestamp(day)
            if flat_own.get(stamp) or flat_bench.get(stamp):
                by_day[day] = None
            else:
                by_day[day] = _clean_float(raw.get(stamp))
        return [by_day.get(day) for day in days]

    def max_drawdown(self, dates: Sequence[str], closes: Sequence[float], window: int | None) -> Series:
        m = _modules()
        days, x = _prices(m, dates, closes)
        if not days:
            return []
        if window is None:
            if len(days) == 1:
                return [0.0]
            dd_series = m["ep"].drawdown_series(m["ep"].simple_returns(x))
            out: Series = [0.0]
            worst = 0.0
            for value in dd_series.tolist():
                val = _clean_float(value)
                if val is None:
                    out.append(None)
                else:
                    worst = min(worst, val)
                    out.append(worst)
            return out
        w = _window(window)
        if len(days) < w:
            return [None] * len(days)
        running_peak = x.rolling(w, min_periods=1).max()
        falls = x / running_peak - 1.0
        result = falls.rolling(w, min_periods=w).min()
        return _aligned(result, days, w - 1)

    def performance_summary(
        self,
        dates: Sequence[str],
        closes: Sequence[float],
        *,
        benchmark_dates: Sequence[str] | None = None,
        benchmark_closes: Sequence[float] | None = None,
        risk_free: float = 0.0,
    ) -> dict[str, object]:
        """Scalar return and risk summary computed via empyrical-reloaded (research only)."""
        if isinstance(risk_free, bool) or not isinstance(risk_free, (int, float)) or not math.isfinite(risk_free):
            raise ValueError("risk_free must be a finite number")
        if (benchmark_dates is None) != (benchmark_closes is None):
            raise ValueError("benchmark_dates and benchmark_closes must be given together")
        m = _modules()
        days = _dates("dates", dates)
        values = _numbers("closes", closes, len(days), positive=True)
        bench_map: dict[date, float] | None = None
        if benchmark_dates is not None and benchmark_closes is not None:
            bench_days = _dates("benchmark_dates", benchmark_dates)
            bench_values = _numbers("benchmark_closes", benchmark_closes, len(bench_days), positive=True)
            bench_map = dict(zip(bench_days, bench_values))
        x = _series(m, days, values)
        rf = float(risk_free)
        summary: dict[str, object] = {
            "engine": self.engine_id,
            "research_only": True,
            "observations": len(days),
            "start": days[0].isoformat() if days else None,
            "end": days[-1].isoformat() if days else None,
            "total_return": None,
            "cagr": None,
            "annual_volatility": None,
            "sharpe": None,
            "sortino": None,
            "calmar": None,
            "max_drawdown": None,
            "omega": None,
            "tail_ratio": None,
            "stability": None,
            "alpha": None,
            "beta": None,
        }
        if len(days) < 2:
            return summary
        ep = m["ep"]
        returns = ep.simple_returns(x)
        summary["total_return"] = _clean_float(ep.cum_returns_final(returns))
        summary["cagr"] = _clean_float(ep.annual_return(returns, annualization=PERIODS_PER_YEAR))
        summary["max_drawdown"] = _clean_float(ep.max_drawdown(returns))
        if len(returns) >= 2:
            summary["annual_volatility"] = _clean_float(ep.annual_volatility(returns, annualization=PERIODS_PER_YEAR))
            summary["sharpe"] = _clean_float(ep.sharpe_ratio(returns, risk_free=rf, annualization=PERIODS_PER_YEAR))
            summary["sortino"] = _clean_float(
                ep.sortino_ratio(returns, required_return=rf, annualization=PERIODS_PER_YEAR)
            )
            summary["calmar"] = _clean_float(ep.calmar_ratio(returns, annualization=PERIODS_PER_YEAR))
            summary["omega"] = _clean_float(ep.omega_ratio(returns, risk_free=rf, annualization=PERIODS_PER_YEAR))
            summary["tail_ratio"] = _clean_float(ep.tail_ratio(returns))
            summary["stability"] = _clean_float(ep.stability_of_timeseries(returns))
        if bench_map is not None:
            common = [day for day in days if day in bench_map]
            if len(common) >= 3:
                own = dict(zip(days, values))
                own_ret = ep.simple_returns(_series(m, common, [own[day] for day in common]))
                bench_ret = ep.simple_returns(_series(m, common, [bench_map[day] for day in common]))
                alpha, beta_val = ep.alpha_beta(own_ret, bench_ret, risk_free=rf, annualization=PERIODS_PER_YEAR)
                summary["alpha"] = _clean_float(alpha)
                summary["beta"] = _clean_float(beta_val)
        return summary


def _validate_periods(periods: Sequence[int]) -> list[int]:
    if isinstance(periods, (str, bytes)) or not isinstance(periods, Sequence) or not periods:
        raise ValueError("periods must be a non-empty sequence of positive integers")
    seen: set[int] = set()
    out: list[int] = []
    for p in periods:
        if isinstance(p, bool) or not isinstance(p, int) or not 1 <= p <= MAX_WINDOW:
            raise ValueError(f"each period must be an integer 1..{MAX_WINDOW}")
        if p in seen:
            raise ValueError("periods must be unique")
        seen.add(p)
        out.append(p)
    return sorted(out)


def _validate_quantiles(quantiles: int) -> int:
    if isinstance(quantiles, bool) or not isinstance(quantiles, int) or not 2 <= quantiles <= MAX_QUANTILES:
        raise ValueError(f"quantiles must be an integer 2..{MAX_QUANTILES}")
    return quantiles


def _build_prices_frame(m: dict, prices: PriceMap):
    if not isinstance(prices, Mapping) or not prices:
        raise ValueError("prices must be a non-empty mapping of symbol -> (dates, closes)")
    total_cells = 0
    columns: dict[str, object] = {}
    for symbol, pair in prices.items():
        if not isinstance(symbol, str) or not symbol.strip():
            raise ValueError("price symbol keys must be non-empty strings")
        if not isinstance(pair, tuple) or len(pair) != 2:
            raise TypeError(f"prices[{symbol!r}] must be a (dates, closes) tuple")
        dates_seq, closes_seq = pair
        days = _dates(f"prices[{symbol!r}].dates", dates_seq)
        nums = _numbers(f"prices[{symbol!r}].closes", closes_seq, len(days), positive=True)
        total_cells += len(days)
        if total_cells > MAX_ROWS:
            raise ValueError(f"prices has more than {MAX_ROWS} total observations")
        columns[symbol] = _series(m, days, nums)
    frame = m["pd"].DataFrame(columns).sort_index()
    if frame.empty:
        raise ValueError("prices contains no rows")
    return frame


def _build_factor_series(m: dict, factor: FactorMap):
    if not isinstance(factor, Mapping) or not factor:
        raise ValueError("factor must be a non-empty mapping of iso_date -> {symbol: value}")
    rows: list[tuple[date, str, float]] = []
    seen_dates: set[date] = set()
    for day_str, assets in factor.items():
        if not isinstance(day_str, str):
            raise TypeError("factor keys must be ISO date strings")
        day = date.fromisoformat(day_str)
        if day in seen_dates:
            raise ValueError(f"duplicate factor date: {day.isoformat()}")
        seen_dates.add(day)
        if not isinstance(assets, Mapping) or not assets:
            raise ValueError(f"factor[{day_str!r}] must be a non-empty mapping of symbol -> value")
        for symbol, value in assets.items():
            if not isinstance(symbol, str) or not symbol.strip():
                raise ValueError("factor symbol keys must be non-empty strings")
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError(f"factor[{day_str!r}][{symbol!r}] must be a finite number")
            rows.append((day, symbol, float(value)))
            if len(rows) > MAX_ROWS:
                raise ValueError(f"factor has more than {MAX_ROWS} total observations")
    rows.sort(key=lambda item: (item[0], item[1]))
    pd = m["pd"]
    index = pd.MultiIndex.from_arrays(
        [pd.DatetimeIndex([r[0] for r in rows]), [r[1] for r in rows]],
        names=["date", "asset"],
    )
    return pd.Series([r[2] for r in rows], index=index, dtype=float)


def _summarize_ic(m: dict, values: Series) -> IcSummary:
    valid = [v for v in values if v is not None]
    count = len(valid)
    if count == 0:
        return {"mean": None, "std": None, "ir": None, "t_stat": None, "p_value": None, "hit_rate": None, "count": 0}
    mean = sum(valid) / count
    hit_rate = sum(1 for v in valid if v > 0) / count
    if count < 2:
        return {
            "mean": mean,
            "std": None,
            "ir": None,
            "t_stat": None,
            "p_value": None,
            "hit_rate": hit_rate,
            "count": count,
        }
    if min(valid) == max(valid):
        return {
            "mean": mean,
            "std": 0.0,
            "ir": None,
            "t_stat": None,
            "p_value": None,
            "hit_rate": hit_rate,
            "count": count,
        }
    variance = sum((v - mean) ** 2 for v in valid) / (count - 1)
    std = math.sqrt(variance)
    if std <= 0 or not math.isfinite(std):
        return {
            "mean": mean,
            "std": 0.0,
            "ir": None,
            "t_stat": None,
            "p_value": None,
            "hit_rate": hit_rate,
            "count": count,
        }
    ir = mean / std
    t_res = m["scipy_stats"].ttest_1samp(valid, 0.0)
    return {
        "mean": mean,
        "std": std,
        "ir": _clean_float(ir),
        "t_stat": _clean_float(t_res.statistic),
        "p_value": _clean_float(t_res.pvalue),
        "hit_rate": hit_rate,
        "count": count,
    }


class Ml4tSignalEvaluation:
    """SignalEvaluation implemented with alphalens-reloaded 0.5.1 (offline only)."""

    engine_id = ENGINE_ID

    def evaluate_signal(
        self,
        factor: FactorMap,
        prices: PriceMap,
        periods: Sequence[int] = (1, 5, 10),
        quantiles: int = 5,
    ) -> SignalEvaluationReport:
        m = _modules()
        period_list = _validate_periods(periods)
        q_count = _validate_quantiles(quantiles)
        prices_df = _build_prices_frame(m, prices)
        factor_series = _build_factor_series(m, factor)

        al_utils, al_perf = m["al_utils"], m["al_perf"]
        with contextlib.redirect_stdout(io.StringIO()):
            factor_data = al_utils.get_clean_factor_and_forward_returns(
                factor_series,
                prices_df,
                quantiles=q_count,
                periods=tuple(period_list),
                filter_zscore=None,
                max_loss=1.0,
            )

        if factor_data.empty:
            raise ValueError("no clean factor observations remain after forward-return alignment and quantile binning")

        fwd_cols = list(al_utils.get_forward_returns_columns(factor_data.columns))
        if len(fwd_cols) != len(period_list):
            raise ValueError(f"alphalens returned {len(fwd_cols)} forward-return columns for {len(period_list)} periods")

        obs_stamps = sorted(factor_data.index.get_level_values("date").unique())
        date_labels = [stamp.date().isoformat() for stamp in obs_stamps]
        ic_df = al_perf.factor_information_coefficient(factor_data)
        mean_q, _ = al_perf.mean_return_by_quantile(factor_data)
        f_ret_df = al_perf.factor_returns(factor_data)

        ic_series: dict[str, Series] = {}
        ic_summary: dict[str, IcSummary] = {}
        quantile_mean_returns: dict[str, dict[str, float | None]] = {}
        factor_returns: dict[str, Series] = {}

        for period, col in zip(period_list, fwd_cols, strict=True):
            key = str(period)
            col_ic = ic_df[col]
            ic_vals: Series = [_clean_float(col_ic.get(stamp)) for stamp in obs_stamps]
            ic_series[key] = ic_vals
            ic_summary[key] = _summarize_ic(m, ic_vals)
            q_map: dict[str, float | None] = {}
            for q_idx in range(1, q_count + 1):
                q_map[str(q_idx)] = _clean_float(mean_q.loc[q_idx, col]) if q_idx in mean_q.index else None
            quantile_mean_returns[key] = q_map
            col_ret = f_ret_df[col]
            factor_returns[key] = [_clean_float(col_ret.get(stamp)) for stamp in obs_stamps]

        quantile_turnover: dict[str, float | None] = {}
        for q_idx in range(1, q_count + 1):
            turnover = al_perf.quantile_turnover(factor_data["factor_quantile"], q_idx).dropna()
            quantile_turnover[str(q_idx)] = _clean_float(turnover.mean()) if len(turnover) else None

        autocorr = al_perf.factor_rank_autocorrelation(factor_data).dropna()
        rank_autocorrelation = _clean_float(autocorr.mean()) if len(autocorr) else None

        return {
            "engine": self.engine_id,
            "research_only": True,
            "quantiles": q_count,
            "periods": period_list,
            "observations": int(len(factor_data)),
            "dates": date_labels,
            "ic_series": ic_series,
            "ic_summary": ic_summary,
            "quantile_mean_returns": quantile_mean_returns,
            "factor_returns": factor_returns,
            "quantile_turnover": quantile_turnover,
            "rank_autocorrelation": rank_autocorrelation,
        }
