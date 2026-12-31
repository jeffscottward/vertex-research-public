"""Validation of one strategy: sealed decisions, walk-forward, overfitting checks and play-forward (research only).

  python -m backtesting.validation <request.json|-> <report.json|->

request.json:
  {"name": "...", "family": "swing-mean-reversion",          see FAMILIES
   "bars": {"t": [...], "o": ..., "h": ..., "l": ..., "c": ..., "v": optional},   daily bars of one instrument
   "cases": [{"id": "...", "spec": {"rule": ..., "costBps": 5}}, ...],            the parameter sets
   "priorTrials": {"count": 360, "sharpeVariance": 0.00018},   variants tried before on this idea, and the variance
                                                             of their Sharpe ratios per bar (null when count is 0)
   "settings": {...},                                        optional, see Settings
   "optionTwin": {...}}                                      optional, see option_twin.py

Steps: every case decides bar by bar in a sealed process (nautilus_backtest.sealed) and runs on Nautilus once
over all bars. The optimizer's walk-forward picks the best past case for each following test window. The picked
decisions are joined into one continuous run on Nautilus: the out-of-sample result. Then the overfitting
statistics, a run at twice the cost, a run one bar late, results by market regime and year, and play-forward
paths. With `optionTwin`, the out-of-sample positions also run as defined-risk option spreads. The existing
strategy-family gate (strategies.gate_profiles) judges the numbers; this module sets no limit of its own and never
authorizes a trade.

Exit status: 0 with a complete report, 2 for an input, file or seal error (no report), 3 without nautilus-trader,
4 when a worker process was killed.
The method and its limits: docs/vertex-rebuild/backtest-validation.md.
"""
from __future__ import annotations

import ctypes
import hashlib
import json
import math
import multiprocessing
import os
import random
import signal
import statistics
import sys
from collections.abc import Mapping, Sequence
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import asdict, dataclass, fields, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nautilus_backtest.bars import Bars, InputError, assert_columns, is_finite_number
from nautilus_backtest.engine import ENGINE_ID, MODEL_VERSION, NautilusUnavailable, RunResult, run_signal_backtest
from nautilus_backtest.sealed import MAX_BARS, sealed_plan
from nautilus_backtest.signals import Compiled, RunOptions, plan_run, realized_volatility, rolling_mean
from strategies.gann_bar_extremes.metrics import benjamini_hochberg
from strategies.gate_profiles import (
    EquityCostStressInput,
    OptionTwinCostInput,
    OptionTwinCostReport,
    evaluate_strategy_family_gate,
    get_gate_profile,
    require_option_twin_cost_pass,
)
from strategies.qc_ports.ledger import LedgerResult

from . import option_twin
from .optimizer import (
    MAX_FOLDS,
    MAX_PBO_WORK,
    ChoiceParam,
    Objective,
    OptimizerConfig,
    ParameterSpace,
    ValidationConfig,
    deflated_sharpe_ratio,
    effective_trials,
    optimize,
    probability_of_backtest_overfitting,
)
from .play_forward import average_log_return, path_result, quantile, stationary_indexes, synthetic_bars

__all__ = ["REPORT_VERSION", "Settings", "main", "minimum_track_record", "probabilistic_sharpe", "validate"]

REPORT_VERSION = "strategy-validation-v1"
PBO_PARTITIONS = 16
MAX_COST_BPS = 250  # the engine's limit is 500, and the stress run doubles the cost
CONFIDENCE_Z = 1.6448536269514722  # 95%, one-sided
TREND_BARS, VOLATILITY_BARS = 200, 21
# Families of the gate that judge daily trades in the underlying. The others need option trades or intraday bars.
FAMILIES = ("macro-regime", "trend-following", "swing-mean-reversion")
# Checks of these families whose input this command never has, and with one case also those that compare cases. The
# option twin is one of them when the request has none, or when a liquidity result that nobody measured is its only open
# point. A measured liquidity that fails is a failed check.
NOT_SUPPLIED = ("binomialBaseline",)
OPTION_TWIN = "stage2OptionTwin"
LIQUIDITY_MISSING = "liquidity_gate_v2_required"
TWIN_INCOMPLETE = "positions_without_spread"
TWIN_TOO_FEW = "too_few_spreads"  # fewer than the out-of-sample trades that the family asks for
COMPARE_CASES = ("pbo", "neighbours")
DAILY_GAP_MS = 1.5 * 24 * 60 * 60 * 1000
PR_SET_PDEATHSIG = 1
GATE_FOLDS = 3  # the gate counts profitable thirds of the out-of-sample period
NEIGHBOUR_SHARPE_SHARE = 0.5  # as AUTOPILOT_GATE.neighbourSharpeRatio
NO_LOSS_PROFIT_FACTOR = 1e6
YEAR_MS = 365.25 * 24 * 60 * 60 * 1000
CASE = "case"
ARRAYS = ("signals", "exits", "stop_distance", "target_distance", "leverage")
OTHER_CONSTANTS = ("Cases may differ in their decisions only: percent stops, sizing, costs, side and the stop "
                   "management must be equal in all cases")
LIMITS = (
    "The seal stops the strategy from reading a later bar. It cannot see knowledge of the past that a person or "
    "a model wrote into the rule, its settings or the choice of the instrument.",
    "All history was visible to the people who chose the rule. Out-of-sample here means: not used to pick the "
    "parameter set of that window.",
    "Prices are as downloaded today: later corrections and split adjustments are included, dividends only if the "
    "price series has them.",
    "One instrument that still exists: the result says nothing about delisted ones.",
    "Fills use daily bars and a flat cost. There is no partial fill, no market impact and no borrow fee.",
    "Play-forward paths are built from past blocks. They cannot contain a kind of market that is not in the history.",
)


@dataclass(frozen=True)
class Settings:
    trainBars: int = 1008  # noqa: N815 - the JSON names
    testBars: int = 252  # noqa: N815
    paths: int = 500
    horizonBars: int = 252  # noqa: N815
    warmupBars: int = 500  # noqa: N815
    blockBars: int = 21  # noqa: N815
    seed: int = 20261230
    workers: int = 8


@dataclass(frozen=True)
class _Case:
    """One parameter set: its sealed decisions and its run over all bars."""

    compiled: Compiled
    options: RunOptions
    seal: dict
    run: RunResult
    returns: tuple[float, ...]


# ---------------------------------------------------------------- statistics (per bar, not annualized)


def _moments(returns: Sequence[float]) -> tuple[float, float, float, float]:
    """(Sharpe, skew, raw kurtosis, lag-1 correlation) of per-bar returns; zeros and 3 without variation."""
    average = statistics.fmean(returns)
    deviation = statistics.stdev(returns)
    if not deviation > 0:
        return 0.0, 0.0, 3.0, 0.0
    size = len(returns)
    centred = [value - average for value in returns]
    second = math.fsum(value**2 for value in centred) / size
    skew = math.fsum(value**3 for value in centred) / size / second**1.5
    kurtosis = math.fsum(value**4 for value in centred) / size / second**2
    lagged = math.fsum(left * right for left, right in zip(centred, centred[1:], strict=False)) / (size * second)
    return average / deviation, skew, kurtosis, lagged


def _sharpe_spread(sharpe: float, skew: float, kurtosis: float, lagged: float) -> float:
    """Variance of an estimated Sharpe ratio times the number of returns, with lag-1 correlation (Lopez de
    Prado, Lipton and Zoonekynd 2025); without correlation it is the 2012 formula."""
    one = 1 - lagged**2
    return ((1 + lagged) / (1 - lagged) - (1 + lagged + lagged**2) / one * skew * sharpe
            + (1 + lagged**2) / one * (kurtosis - 1) / 4 * sharpe**2)


def probabilistic_sharpe(returns: Sequence[float], benchmark: float = 0.0) -> float:
    """Probability that the true Sharpe ratio is above `benchmark`: the lower one of the 2012 formula (spread
    at the measured Sharpe) and the 2025 formula (spread at the benchmark, with lag-1 correlation)."""
    sharpe, skew, kurtosis, lagged = _moments(returns)
    normal = statistics.NormalDist()
    root = math.sqrt(len(returns) - 1)
    spreads = (_sharpe_spread(sharpe, skew, kurtosis, 0.0), _sharpe_spread(benchmark, skew, kurtosis, lagged))
    return min(normal.cdf((sharpe - benchmark) * root / math.sqrt(spread)) for spread in spreads if spread > 0)


def minimum_track_record(returns: Sequence[float]) -> float | None:
    """Bars needed for a 95% probability of a Sharpe ratio above 0 (the longer one of the same two formulas);
    None when the Sharpe ratio is 0 or less: no length is enough."""
    sharpe, skew, kurtosis, lagged = _moments(returns)
    if sharpe <= 0:
        return None
    spread = max(_sharpe_spread(sharpe, skew, kurtosis, 0.0), _sharpe_spread(0.0, skew, kurtosis, lagged))
    return 1 + spread * (CONFIDENCE_Z / sharpe) ** 2


def _returns(equity: Sequence[float]) -> tuple[float, ...]:
    if min(equity) <= 0:
        raise InputError("A case lost all its capital; validation needs equity above 0")
    return tuple(after / before - 1 for before, after in zip(equity, equity[1:], strict=False))


def _annual_sharpe(returns: Sequence[float], per_year: float) -> float:
    """0 without variation: a window without a trade is flat, neither good nor failed."""
    return _moments(returns)[0] * math.sqrt(per_year) if len(returns) > 1 else 0.0


def _compound(returns: Sequence[float]) -> float:
    return math.prod(1 + value for value in returns) - 1


# ---------------------------------------------------------------- runs


def _run(bars: Bars, compiled: Compiled, options: RunOptions, capital: float | None) -> RunResult:
    return run_signal_backtest(bars, compiled, options, capital=capital)


def _end_with(parent: int) -> None:
    """Pool worker set-up: the kernel ends the worker when the command dies, so no run goes on without it."""
    if sys.platform == "linux":  # elsewhere the first sealed run ends with a clear error
        ctypes.CDLL(None).prctl(PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0)
    if os.getppid() != parent:
        os._exit(1)


def _sealed_case(job: tuple[Bars, dict]) -> _Case:
    bars, spec = job
    compiled, options, seal = sealed_plan(bars, spec)
    run = _run(bars, compiled, options, spec.get("initialCapital"))
    return _Case(compiled, options, seal, run, (0.0, *_returns(run.equity)))


def _path(job: tuple[Bars, dict, Settings, int, float]) -> tuple[float, float, float, float, int]:
    """One play-forward path: (return, worst fall) of the strategy and of buy and hold, and the trades."""
    bars, spec, settings, number, drift_removed = job
    rng = random.Random(f"{settings.seed}:{number}")
    indexes = stationary_indexes(rng, 1, len(bars), settings.horizonBars, settings.blockBars)
    path = synthetic_bars(bars, indexes, settings.warmupBars, drift_removed)
    compiled, options, _ = sealed_plan(path, spec)
    first = settings.warmupBars - 1
    future = path.window(first, len(path))
    run = _run(future, _slice(compiled, first, len(path)), options, spec.get("initialCapital"))
    return *path_result(run.equity), *path_result(future.c), len(run.trades)


def _columns(compiled: Compiled) -> dict[str, tuple]:
    """The per-bar columns of the decisions that this rule has."""
    columns = {name: getattr(compiled, name) for name in ARRAYS if getattr(compiled, name) is not None}
    trail = (compiled.management or {}).get("trail")
    return columns if trail is None else {**columns, "trail": trail["atr"]}


def _with_columns(compiled: Compiled, columns: Mapping[str, tuple]) -> Compiled:
    management = compiled.management
    if "trail" in columns:
        management = {**management, "trail": {**management["trail"], "atr": columns["trail"]}}
    return replace(compiled, management=management,
                   **{name: values for name, values in columns.items() if name != "trail"})


def _slice(compiled: Compiled, first: int, end: int) -> Compiled:
    return _with_columns(compiled, {name: values[first:end] for name, values in _columns(compiled).items()})


def _late(compiled: Compiled) -> Compiled:
    """Every decision one bar later; no decision at bar 0."""
    empty = {"signals": 0, "exits": 0}
    return _with_columns(compiled, {name: (empty.get(name, math.nan), *values[:-1])
                                    for name, values in _columns(compiled).items()})


def _with_all_distances(cases: Mapping[str, _Case]) -> dict[str, _Case]:
    """A python rule that never enters has no stop or target column. It gets an empty one when other cases have it,
    so that it can still be joined with them."""
    needed = {name for case in cases.values() for name in ("stop_distance", "target_distance")
              if getattr(case.compiled, name) is not None}
    filled = {}
    for key, case in cases.items():
        size = len(case.compiled.signals)
        missing = {name: (math.nan,) * size for name in needed if getattr(case.compiled, name) is None}
        joinable = missing and 1 not in case.compiled.signals
        filled[key] = replace(case, compiled=replace(case.compiled, **missing)) if joinable else case
    return filled


def _constants(case: _Case) -> tuple:
    return _plan_constants(case.compiled, case.options)


def _plan_constants(compiled: Compiled, options: RunOptions) -> tuple:
    """What must be equal in all cases, so that their decisions can be joined into one run."""
    management = dict(compiled.management or {})
    trail = management.pop("trail", None)
    return (options, sorted(_columns(compiled)), management,
            None if trail is None else {name: value for name, value in trail.items() if name != "atr"})


def _join(cases: Mapping[str, _Case], folds: Sequence[dict]) -> Compiled:
    """The decisions of each test window from the case that was picked for it, in one column per field.
    Bars outside the test windows keep the decisions of the first pick; they are cut off by the caller."""
    columns = {name: list(values) for name, values in _columns(cases[folds[0][CASE]].compiled).items()}
    for fold in folds:
        picked = _columns(cases[fold[CASE]].compiled)
        for name, values in columns.items():
            values[fold["test"][0]:fold["test"][1]] = picked[name][fold["test"][0]:fold["test"][1]]
    return _with_columns(cases[folds[0][CASE]].compiled, {name: tuple(values) for name, values in columns.items()})


# ---------------------------------------------------------------- request


def _whole(name: str, value: Any, low: int) -> int:
    if type(value) is not int or value < low:
        raise InputError(f"{name} must be a whole number of at least {low}")
    return value


def _bars(columns: Any) -> Bars:
    """The bars of the request: whole columns of prices above 0 that belong together, times in order."""
    try:
        bars = Bars.from_columns(columns)
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise InputError("bars needs the number lists t, o, h, l and c, and optionally v") from error
    size = assert_columns(bars)
    if bars.v is not None and len(bars.v) != size:
        raise InputError("Bar columns must have equal length")
    for index in range(size):
        prices = (bars.o[index], bars.h[index], bars.l[index], bars.c[index])
        if not all(math.isfinite(price) and price > 0 for price in prices):
            raise InputError(f"Bar {index} needs four prices above 0")
        if prices[1] < max(prices) or prices[2] > min(prices):
            raise InputError(f"Bar {index} has a price outside its low and high")
        if not math.isfinite(bars.t[index]) or (index and bars.t[index] <= bars.t[index - 1]):
            raise InputError("Bar times must be strictly increasing")
    if statistics.median(after - before for before, after in zip(bars.t, bars.t[1:], strict=False)) > DAILY_GAP_MS:
        raise InputError("Validation needs daily bars: the play-forward paths have one bar per weekday")
    return bars


def _settings(values: Any, size: int) -> Settings:
    if not isinstance(values, Mapping):
        raise InputError("settings must be an object")
    unknown = set(values) - {item.name for item in fields(Settings)}
    if unknown:
        raise InputError(f"Unknown settings: {', '.join(sorted(unknown))}")
    settings = Settings(**values)
    for name, low in (("trainBars", 50), ("testBars", 5), ("paths", 1), ("horizonBars", 2), ("warmupBars", 2),
                      ("blockBars", 1), ("seed", 0), ("workers", 1)):
        _whole(name, getattr(settings, name), low)
    if max(size, settings.warmupBars + settings.horizonBars) > MAX_BARS:
        raise InputError(f"At most {MAX_BARS} bars, also for warmupBars and horizonBars together")
    if settings.warmupBars > size:
        raise InputError(f"warmupBars must be at most the {size} bars")
    if settings.trainBars + 2 * settings.testBars > size:
        raise InputError(f"{size} bars are too few: one train window and two test windows are needed")
    if (size - settings.trainBars) // settings.testBars > MAX_FOLDS:
        raise InputError(f"testBars is too small: at most {MAX_FOLDS} test windows")
    return settings


def _prior(value: Any) -> tuple[int, float]:
    if not isinstance(value, Mapping) or set(value) != {"count", "sharpeVariance"}:
        raise InputError("priorTrials needs count and sharpeVariance")
    count, variance = _whole("priorTrials.count", value["count"], 0), value["sharpeVariance"]
    if count == 0 and variance is None:
        return 0, 0.0
    # Without a variance the earlier trials would not raise the luck level: a silent mistake.
    if not is_finite_number(variance) or variance <= 0:
        raise InputError("priorTrials.sharpeVariance must be a number above 0 (null only when count is 0)")
    return count, float(variance)


def _specs(cases: Any) -> dict[str, dict]:
    if not isinstance(cases, list) or not cases:
        raise InputError("cases must be a list of at least one parameter set")
    if any(not isinstance(case, Mapping) or not isinstance(case.get("id"), str) or not case["id"]
           or not isinstance(case.get("spec"), Mapping) or not isinstance(case["spec"].get("rule"), Mapping)
           for case in cases):
        raise InputError("Each case needs a text id and a spec with a rule")
    specs = {case["id"]: dict(case["spec"]) for case in cases}
    if len(specs) != len(cases):
        raise InputError("Case ids must be unique")
    if len(cases) * math.comb(PBO_PARTITIONS, PBO_PARTITIONS // 2) > MAX_PBO_WORK:
        raise InputError(f"At most {MAX_PBO_WORK // math.comb(PBO_PARTITIONS, PBO_PARTITIONS // 2)} cases")
    for name, spec in specs.items():
        if spec.get("dataAccess", "sealed") != "sealed":
            raise InputError(f'Case {name}: every case runs sealed; dataAccess must be "sealed" or left out')
        cost = spec.get("costBps")
        if not is_finite_number(cost) or not 1 <= cost <= MAX_COST_BPS:
            raise InputError(f"Case {name}: costBps must be from 1 to {MAX_COST_BPS}; a run without costs proves nothing")
        capital = spec.get("initialCapital")
        if capital is not None and not (is_finite_number(capital) and capital > 0):
            raise InputError(f"Case {name}: initialCapital must be above 0")
        if spec.get("costs") is not None:
            raise InputError(f"Case {name}: validation uses costBps; a cost profile is not supported yet")
    return specs


def _check_plans(bars: Bars, specs: Mapping[str, dict], settings: Settings) -> None:
    """Rule definitions, before the long runs: the cases can be joined, and the warm-up is long enough. A
    play-forward path starts after `warmupBars` real bars: fewer than an indicator needs would hide trades.
    A python rule does not say what it needs."""
    warmup = bars.window(len(bars) - settings.warmupBars, len(bars))
    plans = []
    for name, spec in specs.items():
        if spec["rule"].get("kind") == "python":
            continue
        plans.append(_plan_constants(*plan_run(bars, spec)))  # an error here is a fault of the rule, not of the warm-up
        if plans[-1] != plans[0]:
            raise InputError(OTHER_CONSTANTS)
        try:
            plan_run(warmup, spec)
        except InputError as error:
            raise InputError(f"warmupBars is too small for case {name}: {error}") from error


# ---------------------------------------------------------------- report parts


def _day(time: float) -> str:
    return datetime.fromtimestamp(time / 1000, tz=UTC).date().isoformat()


def _walk_forward(cases: Mapping[str, _Case], settings: Settings, size: int, per_year: float) -> list[dict]:
    """The case with the best Sharpe ratio in each train window, for the test window after it. A return at bar i
    depends only on bars up to i, so a train window holds nothing of its test window. The last test window ends
    at the newest bar: the oldest bars that do not fill a window are left out."""
    skipped = (size - settings.trainBars) % settings.testBars

    def evaluate(params, window, _market):
        returns = cases[params[CASE]].returns[skipped + window.start:skipped + window.end]
        return {"sharpe": _annual_sharpe(returns, per_year), "totalReturn": _compound(returns)}

    result = optimize(evaluate, ParameterSpace((ChoiceParam(CASE, tuple(cases)),)), OptimizerConfig(
        method="grid", objectives=Objective("sharpe"), seed=settings.seed, catch_errors=False,
        validation=ValidationConfig(mode="walk_forward", n_observations=size - skipped, train_length=settings.trainBars,
                                    test_length=settings.testBars)))
    return [{CASE: fold.params[CASE], "train": [skipped + fold.train.start, skipped + fold.train.end],
             "test": [skipped + fold.test.start, skipped + fold.test.end],
             "trainSharpe": result.trials[fold.best_trial_index].score} for fold in result.validation.folds]


def _period(run: RunResult, bars: Bars, per_year: float) -> dict:
    """The figures of one run that starts at the first and ends at the last bar of `bars`."""
    total, fall = path_result(run.equity)
    return {"from": _day(bars.t[0]), "to": _day(bars.t[-1]), "bars": len(bars), "trades": len(run.trades),
            "totalReturn": total, "annualReturn": (1 + total) ** (per_year / (len(bars) - 1)) - 1,
            "maxDrawdown": fall, "sharpe": _annual_sharpe(_returns(run.equity), per_year),
            "exposure": run.stats["exposure"], "winRate": run.stats["winRate"],
            "profitFactor": run.stats["profitFactor"]}


def _regime_labels(bars: Bars) -> list[str | None]:
    """The market of each bar from the bars before it: the prior close against its 200-day average, and the
    21-day volatility against the median of its own past. None until both exist."""
    trend = rolling_mean(bars.c, TREND_BARS)
    volatility = realized_volatility(bars.c, VOLATILITY_BARS)
    labels: list[str | None] = [None] * len(bars)
    past: list[float] = []
    for index in range(1, len(bars)):
        level = volatility[index - 1]
        if level == level:
            past.append(level)
        if past and trend[index - 1] == trend[index - 1]:
            side = "rising" if bars.c[index - 1] > trend[index - 1] else "falling"
            labels[index] = f"{side}, {'wild' if level > statistics.median(past) else 'calm'}"
    return labels


def _grouped(run: RunResult, labels: Sequence[str | None], per_year: float) -> list[dict]:
    """Return, Sharpe ratio, days and entries of a run by the label of each bar."""
    returns = (0.0, *_returns(run.equity))
    entries = [labels[trade["entryIndex"]] for trade in run.trades]
    rows = []
    for label in sorted({item for item in labels if item is not None}):
        part = [value for value, item in zip(returns, labels, strict=True) if item == label]
        rows.append({"label": label, "bars": len(part), "trades": entries.count(label), "totalReturn": _compound(part),
                     "sharpe": _annual_sharpe(part, per_year)})
    return rows


def _overfitting(cases: Mapping[str, _Case], prior: tuple[int, float], per_year: float) -> dict:
    """PBO over all cases, and the Deflated Sharpe Ratio and q-value of the best case over all bars."""
    streams = {name: case.returns[1:] for name, case in cases.items()}
    sharpes = {name: _moments(stream)[0] for name, stream in streams.items()}
    best = max(sharpes, key=lambda name: sharpes[name])
    trials = len(cases) + prior[0]
    variance = max(prior[1], statistics.variance(sharpes.values()) if len(cases) > 1 else 0.0)
    sharpe, skew, kurtosis, _ = _moments(streams[best])
    # One trial has no luck to take off: the benchmark is then 0.
    deflated = deflated_sharpe_ratio(sharpe, trials, variance, len(streams[best]), skew, kurtosis,
                                     effective_trials=float(trials))
    # The p-values of earlier trials are not known: 1.0 counts each of them without helping the result.
    p_values = [1 - probabilistic_sharpe(stream) for stream in streams.values()] + [1.0] * prior[0]
    return {
        "bestCase": best, "bestSharpe": sharpe * math.sqrt(per_year), "trials": trials,
        "effectiveTrials": effective_trials(list(streams.values()), total_trials=trials).effective_trials,
        "sharpeVariance": variance, "luckSharpe": deflated.expected_max_sharpe * math.sqrt(per_year),
        "deflatedSharpe": deflated.probability,
        "deflatedSharpeStrict": probabilistic_sharpe(streams[best], deflated.expected_max_sharpe),
        "pbo": (probability_of_backtest_overfitting(list(streams.values()), PBO_PARTITIONS).pbo
                if len(cases) > 1 else None),
        "qValue": benjamini_hochberg(p_values)[list(streams).index(best)],
    }


def _play_forward(pool: ProcessPoolExecutor, bars: Bars, spec: dict, settings: Settings) -> list[dict]:
    """The picked case on possible next years: with the past average rise of the market, and without it."""
    rise = average_log_return(bars)
    rows = []
    for label, removed in (("past average rise", 0.0), ("no average rise", rise)):
        jobs = [(bars, spec, settings, number, removed) for number in range(settings.paths)]
        results = list(pool.map(_path, jobs, chunksize=4))
        row: dict[str, Any] = {"market": label, "paths": settings.paths, "horizonBars": settings.horizonBars,
                               "averageTrades": statistics.fmean(item[4] for item in results)}
        for name, at in (("strategy", 0), ("buyHold", 2)):
            totals, falls = [item[at] for item in results], [item[at + 1] for item in results]
            row[name] = {"probabilityOfLoss": sum(value < 0 for value in totals) / len(totals),
                         **{f"returnP{share}": quantile(totals, share / 100) for share in (5, 50, 95)},
                         "drawdownP5": quantile(falls, 0.05), "drawdownP50": quantile(falls, 0.5)}
        row["totals"] = [item[0] for item in results]
        rows.append(row)
    return rows


def _option_period(run: LedgerResult, per_year: float) -> dict:
    """The figures of the option spreads over the same days as the out-of-sample run."""
    total, fall = path_result(run.equity)
    wins = sum(trade["pnl"] > 0 for trade in run.trades)
    return {"trades": len(run.trades), "totalReturn": total,
            "annualReturn": (1 + total) ** (per_year / (len(run.equity) - 1)) - 1, "maxDrawdown": fall,
            "sharpe": _annual_sharpe(_returns(run.equity), per_year),
            "exposure": sum(count > 0 for count in run.open_positions) / len(run.open_positions),
            "winRate": wins / len(run.trades) if run.trades else None}


def _option_numbers(block: Mapping[str, Any], plan: option_twin.TwinPlan, twin: option_twin.TwinRun,
                    per_year: float) -> dict:
    return {"symbol": plan.market.symbol, "options": plan.options, "capital": plan.capital, "inputSha256": _hash(block),
            "engine": twin.result.engine, "priceBasis": "model",
            "positions": twin.positions, "notOpened": twin.not_opened,
            "liquidity": asdict(option_twin.liquidity(plan, twin)),
            "outOfSample": _option_period(twin.result, per_year),
            "spreads": list(twin.result.trades), "limits": list(option_twin.LIMITS)}


def _option_gaps(family: str, twin: OptionTwinCostInput, complete: bool) -> tuple[str, ...]:
    """What the cost check of the gate cannot see: it looks at the spreads that it gets, also when it is only one."""
    enough = len(twin.trades) >= get_gate_profile(family).sample.min_trades_oos
    return (*(() if complete else (TWIN_INCOMPLETE,)), *(() if enough else (TWIN_TOO_FEW,)))


def _option_verdict(report: OptionTwinCostReport, gaps: tuple[str, ...]) -> dict:
    """What the gate found on the option twin, with the result at each multiple of the bid/ask spread."""
    tiers = report.combo_stress_report.tiers
    levels = [] if tiers is None else [getattr(tiers, item.name) for item in fields(tiers)]
    return {"passed": report.passed and not gaps, "failureReasons": [*report.failure_reasons, *gaps],
            "layer1Violations": list(report.layer1_violations), "spreadDragShare": report.spread_drag_share,
            "costLevels": [{"spreadMultiple": level.multiplier, "netPnl": level.total_net_pnl_dollars,
                            "meanReturnOnRisk": level.mean_net_romr, "cost": level.total_cost_dollars}
                           for level in levels if level is not None]}


def _gate(request: Mapping[str, Any], run: RunResult, bars: Bars, numbers: Mapping[str, Any],
          twin: OptionTwinCostInput | None = None, twin_complete: bool = True) -> dict:
    """The numbers in the inputs of the existing strategy-family gate. Checks whose input is missing are listed
    under notTested, apart from the checks that failed. A twin with gaps does not go to the gate, so its check fails."""
    gaps = () if twin is None else _option_gaps(request["family"], twin, twin_complete)
    verdict = None if twin is None else require_option_twin_cost_pass(request["family"], twin)
    returns = [trade["pnl"] / (run.equity[trade["entryIndex"] - 1] if trade["entryIndex"] else 1.0)
               for trade in run.trades]
    wins, losses = [value for value in returns if value > 0], [-value for value in returns if value < 0]
    size = len(run.equity)
    marks = [run.equity[round(part * (size - 1) / GATE_FOLDS)] for part in range(GATE_FOLDS + 1)]
    period, overfitting = numbers["outOfSample"], numbers["overfitting"]
    traded_regimes = sum(row["trades"] > 0 for row in numbers["regimes"])
    fall = -period["maxDrawdown"]
    report = evaluate_strategy_family_gate(
        family=request["family"], seed=f"{request['name']}:{numbers['settings']['seed']}",
        trades_total=numbers["finalCase"]["trades"], trades_oos=len(run.trades),
        regimes_covered=traded_regimes, regime_split_validated=traded_regimes > 1,
        oos_returns=returns, oos_max_drawdown=period["maxDrawdown"], trials_total=overfitting["trials"],
        years_covered=(bars.t[-1] - bars.t[0]) / YEAR_MS, bars_count=len(bars), oos_sharpe=period["sharpe"],
        calmar=period["annualReturn"] / fall if fall > 0 else None,
        zero_drawdown_positive_cagr=fall == 0 and period["annualReturn"] > 0,
        profit_factor=period["profitFactor"] if losses or not wins else NO_LOSS_PROFIT_FACTOR,
        avg_win_to_loss_ratio=(statistics.fmean(wins) / statistics.fmean(losses) if wins and losses
                               else NO_LOSS_PROFIT_FACTOR if wins else None),
        deflated_sharpe_probability=overfitting["deflatedSharpe"], pbo=overfitting["pbo"],
        fdr_q_value=overfitting["qValue"], neighbour_pass_share=numbers["otherCasesThatHold"],
        profitable_folds=sum(after > before for before, after in zip(marks, marks[1:], strict=False)),
        equity_cost_stress=EquityCostStressInput(numbers["costBps"], numbers["stress"]["doubleCost"]["sharpe"]),
        option_twin=None if gaps else twin,
    )
    checks = [replace(check, detail=f"Option twin: {', '.join(gaps)}.") if gaps and check.id == OPTION_TWIN else check
              for check in report.checks]
    not_supplied = NOT_SUPPLIED if len(numbers["cases"]) > 1 else (*NOT_SUPPLIED, *COMPARE_CASES)
    if twin is None or (twin.liquidity_gate_v2_passed is None and not gaps and not verdict.layer1_violations
                        and verdict.failure_reasons == (LIQUIDITY_MISSING,)):
        not_supplied = (*not_supplied, OPTION_TWIN)
    open_checks = [check.id for check in checks if not check.passed]
    return {"family": report.family, "profileVersion": report.profile_version, "status": report.status,
            "executionAuthority": report.execution_authority, "warnings": list(report.warnings),
            "failed": [name for name in open_checks if name not in not_supplied],
            "notTested": [name for name in open_checks if name in not_supplied],
            **({} if verdict is None else {"optionTwin": _option_verdict(verdict, gaps)}),
            "checks": [asdict(check) for check in checks]}


def _share_that_holds(sharpes: Mapping[str, float], final: str) -> float | None:
    """Share of the other cases that keep at least half the Sharpe ratio of the `final` one; None without others,
    0 when the final one has no Sharpe ratio above 0 to keep."""
    others = [value for name, value in sharpes.items() if name != final]
    if not others:
        return None
    half = sharpes[final] * NEIGHBOUR_SHARPE_SHARE
    return sum(value >= half for value in others) / len(others) if half > 0 else 0.0


def _hash(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


# ---------------------------------------------------------------- the command


def _option_plan(request: Mapping[str, Any], bars: Bars, settings: Settings,
                 specs: Mapping[str, dict]) -> option_twin.TwinPlan | None:
    if request.get("optionTwin") is None:
        return None
    spec = next(iter(specs.values()))  # all cases have the same side (_constants)
    short = spec["rule"].get("kind") != "python" and plan_run(bars, spec)[1].side == "short"
    first = settings.trainBars + (len(bars) - settings.trainBars) % settings.testBars
    return option_twin.parse_twin(request["optionTwin"], bars, [_day(time) for time in bars.t], first, short)


def validate(request: Any) -> dict:
    """The complete report of one request. Raises InputError (SealError for the strategy process)."""
    if not isinstance(request, Mapping):
        raise InputError("The request must be an object")
    unknown = set(request) - {"name", "family", "bars", "cases", "priorTrials", "settings", "optionTwin"}
    if unknown:
        raise InputError(f"Unknown request fields: {', '.join(sorted(unknown))}")
    if not isinstance(request.get("name"), str) or not request["name"]:
        raise InputError("The request needs a name")
    if request.get("family") not in FAMILIES:
        raise InputError(f"family must be one of {', '.join(FAMILIES)}, got {request.get('family')!r}")
    bars = _bars(request.get("bars"))
    size = len(bars)
    settings = _settings(request.get("settings") or {}, size)
    specs = _specs(request.get("cases"))
    prior = _prior(request.get("priorTrials"))
    _check_plans(bars, specs, settings)
    plan = _option_plan(request, bars, settings, specs)
    per_year = (size - 1) / ((bars.t[-1] - bars.t[0]) / YEAR_MS)

    # Fresh interpreters: Nautilus is not safe after a fork.
    with ProcessPoolExecutor(settings.workers, mp_context=multiprocessing.get_context("spawn"),
                             initializer=_end_with, initargs=(os.getpid(),)) as pool:
        cases = _with_all_distances(
            dict(zip(specs, pool.map(_sealed_case, [(bars, spec) for spec in specs.values()]), strict=True)))
        first_case = next(iter(cases.values()))
        if any(_constants(case) != _constants(first_case) for case in cases.values()):
            raise InputError(OTHER_CONSTANTS)
        folds = _walk_forward(cases, settings, size, per_year)
        first, end = folds[0]["test"][0], folds[-1]["test"][1]
        joined, options = _join(cases, folds), first_case.options
        capital = next(iter(specs.values())).get("initialCapital")
        test_bars = bars.window(first, end)
        base = _run(test_bars, _slice(joined, first, end), options, capital)
        double = _run(test_bars, _slice(joined, first, end), replace(options, cost_bps=options.cost_bps * 2), capital)
        late = _run(test_bars, _slice(_late(joined), first, end), options, capital)
        final = folds[-1][CASE]
        play = _play_forward(pool, bars, specs[final], settings)
    twin = None if plan is None else option_twin.run_twin(plan, first, end, base.trades)

    returns = _returns(base.equity)
    for fold in folds:
        start, stop = fold["test"][0] - first, fold["test"][1] - first
        part = (0.0, *returns)[start:stop]
        fold.update({"testFrom": _day(bars.t[fold["test"][0]]), "testTo": _day(bars.t[fold["test"][1] - 1]),
                     "testReturn": _compound(part), "testSharpe": _annual_sharpe(part, per_year),
                     "testTrades": sum(start <= trade["entryIndex"] < stop for trade in base.trades)})
    window_sharpe = {name: _annual_sharpe(case.returns[first:end], per_year) for name, case in cases.items()}
    hold = path_result(test_bars.c)
    needed = minimum_track_record(returns)
    numbers: dict[str, Any] = {
        "version": REPORT_VERSION, "name": request["name"], "engine": ENGINE_ID, "modelVersion": MODEL_VERSION,
        "barsSha256": _hash(request["bars"]), "settings": asdict(settings), "costBps": options.cost_bps,
        "from": _day(bars.t[0]), "to": _day(bars.t[-1]), "bars": size,
        "cases": [{"id": name, "decisionsSha256": case.seal["decisionsSha256"],
                   "changedByLaterBars": case.seal["changedByLaterBars"], "trades": len(case.run.trades),
                   "sharpe": _annual_sharpe(case.returns[1:], per_year)} for name, case in cases.items()],
        "folds": folds,
        "finalCase": {"id": final, "trades": len(cases[final].run.trades)},
        "outOfSample": {**_period(base, test_bars, per_year),
                        "probabilityAboveZero": probabilistic_sharpe(returns), "minimumTrackRecordBars": needed,
                        "foldsWithProfit": sum(fold["testReturn"] > 0 for fold in folds),
                        "buyHold": {"totalReturn": hold[0], "maxDrawdown": hold[1],
                                    "sharpe": _annual_sharpe(_returns(test_bars.c), per_year)}},
        "stress": {"doubleCost": _period(double, test_bars, per_year), "oneBarLate": _period(late, test_bars, per_year)},
        "overfitting": _overfitting(cases, prior, per_year),
        "otherCasesThatHold": _share_that_holds(window_sharpe, final),
        "regimes": _grouped(base, _regime_labels(bars)[first:end], per_year),
        "years": _grouped(base, [_day(time)[:4] for time in test_bars.t], per_year),
        "playForward": play,
        "curve": {"t": list(test_bars.t), "strategy": list(base.equity),
                  "buyHold": [close / test_bars.c[0] for close in test_bars.c]},
        "limits": list(LIMITS),
    }
    if twin is not None:
        numbers["optionTwin"] = _option_numbers(request["optionTwin"], plan, twin, per_year)
        numbers["curve"]["optionTwin"] = [value / plan.capital for value in twin.result.equity]
    gate = (_gate(request, base, bars, numbers) if twin is None
            else _gate(request, base, bars, numbers, option_twin.cost_input(plan, twin), twin.complete))
    return {**numbers, "gate": gate}


def _check_target(path: Path) -> None:
    """The report can be written: checked before the long runs."""
    folder = path.absolute().parent
    if path.is_dir() or not os.access(path if path.exists() else folder, os.W_OK):
        raise InputError(f"The report {path} cannot be written")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 64
    source, target = argv
    try:
        if target != "-":
            _check_target(Path(target))
        request = json.loads(sys.stdin.read() if source == "-" else Path(source).read_text())
        text = json.dumps(validate(request), allow_nan=False)
        if target == "-":
            print(text)
        else:
            Path(target).write_text(text)
    except (InputError, OSError, json.JSONDecodeError, UnicodeDecodeError) as error:
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        return 2
    except NautilusUnavailable as error:
        print(str(error), file=sys.stderr)
        return 3
    except BrokenProcessPool:
        print("A worker process was killed, often because memory ran out. Try fewer workers.", file=sys.stderr)
        return 4
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
