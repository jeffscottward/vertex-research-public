"""Scores one arm of the quote-menu study with the existing gate (`strategies.gate_profiles`). Pure Python."""
from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date

from backtesting.optimizer import deflated_sharpe_ratio, probability_of_backtest_overfitting
from strategies.gate_profiles import (DateClusteredEventObservation, Layer1AuditInput, MatchedControlInput,
                                      OptionComboCostModel, OptionComboTrade, StrategyFamilyGateReport,
                                      block_bootstrap_mean_ci, evaluate_strategy_family_gate, get_gate_profile)
from strategies.stoploss_premium.options import LEG_COMMISSION

from .harness import RISK_SHARE, Trade, account_returns, max_drawdown, sharpe
from .prereg import (BOOTSTRAP_BLOCK, BOOTSTRAP_DRAWS, CONTROL_WINDOW_DAYS, DAILY, EVENT, LEAPS, Q_MAX,
                     REGIME_MIN_TRADES)

YEAR = 252


@dataclass(frozen=True)
class Interval:
    mean: float
    low: float
    high: float
    count: int


def clustered(trades: Sequence[Trade], cost: float = 1.0) -> dict[str, float]:
    """entry day -> sum of the results of the trades that opened that day."""
    out: dict[str, float] = defaultdict(float)
    for trade in trades:
        out[trade.entry_day] += trade.result(cost)
    return dict(sorted(out.items()))


def interval(values: Sequence[float], seed: str) -> Interval | None:
    found = block_bootstrap_mean_ci(values, BOOTSTRAP_BLOCK, BOOTSTRAP_DRAWS, seed)
    return None if found is None else Interval(found.mean, found.ci_lower, found.ci_upper, len(values))


def one_sided_p(values: Sequence[float], seed: str) -> float | None:
    """P(mean at least this large) when the true mean is 0: block bootstrap of the centred observations."""
    from strategies.gate_profiles import _block_resample, _clamp_block_length, create_random, seed_from

    count = len(values)
    if count < 3:
        return None
    mean = sum(values) / count
    centred = [value - mean for value in values]
    rng = create_random(seed_from(seed))
    block = _clamp_block_length(BOOTSTRAP_BLOCK, count)
    hits = sum(sum(_block_resample(centred, block, rng)) / count >= mean for _ in range(BOOTSTRAP_DRAWS))
    return (hits + 1) / (BOOTSTRAP_DRAWS + 1)


def baseline_gaps(trades: Sequence[Trade], baseline: Sequence[Trade]) -> list[float]:
    """Per entry day: the trade results minus the mean baseline result of the same symbol, label and year.
    The mean of the symbol and label over all years stands in for a year without a baseline trade."""
    by_year: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    by_name: dict[tuple[str, str], list[float]] = defaultdict(list)
    for trade in baseline:
        by_year[(trade.symbol, trade.label, trade.entry_day[:4])].append(trade.result())
        by_name[(trade.symbol, trade.label)].append(trade.result())
    out: dict[str, float] = defaultdict(float)
    for trade in trades:
        pool = by_year.get((trade.symbol, trade.label, trade.entry_day[:4])) or by_name.get((trade.symbol, trade.label))
        if pool:
            out[trade.entry_day] += trade.result() - sum(pool) / len(pool)
    return [out[day] for day in sorted(out)]


def paired_control(trades: Sequence[Trade], control: Sequence[Trade],
                   days: int = CONTROL_WINDOW_DAYS) -> list[DateClusteredEventObservation]:
    """Each trade with the mean control result within `days` calendar days of its entry."""
    marks = [(date.fromisoformat(trade.entry_day).toordinal(), trade.result()) for trade in control]
    out = []
    for trade in trades:
        centre = date.fromisoformat(trade.entry_day).toordinal()
        near = [value for day, value in marks if abs(day - centre) <= days]
        out.append(DateClusteredEventObservation(trade.entry_day, trade.result(),
                                                 sum(near) / len(near) if near else None))
    return out


def combo(trade: Trade, exit_widening: float) -> OptionComboTrade:
    """One contract of the trade for the gate's cost stress; the account value makes its risk RISK_SHARE."""
    cents = max(100 * trade.spread_cost / (2 * trade.legs), 0.01)
    fee = 2 * trade.legs * LEG_COMMISSION
    risk = trade.max_loss - fee / 2
    model = OptionComboCostModel(nbbo_half_spread_cents_per_leg=cents, exit_widening_cents_per_leg=exit_widening,
                                 commission_per_contract=100 * LEG_COMMISSION, exchange_and_occ_fee_per_contract=0.0)
    return OptionComboTrade(legs=trade.legs, gross_pnl_dollars=100 * trade.gross, max_risk_dollars=100 * risk,
                            nlv_dollars=100 * trade.max_loss / RISK_SHARE, model=model)


def folds(trades: Sequence[Trade], first: str, last: str, cost: float = 1.0) -> int:
    """Profitable parts of three equal calendar parts of [first, last], by entry day."""
    start, end = date.fromisoformat(first).toordinal(), date.fromisoformat(last).toordinal() + 1
    parts = [0.0, 0.0, 0.0]
    for trade in trades:
        place = (date.fromisoformat(trade.entry_day).toordinal() - start) * 3 // (end - start)
        parts[min(2, max(0, place))] += trade.result(cost)
    return sum(value > 0 for value in parts)


def regimes(trades: Sequence[Trade], cells: Mapping[str, str]) -> tuple[int, bool, dict[str, tuple[int, float]]]:
    """(cells with enough entry days, positive in at least two of them, cell -> (entry days, net result))."""
    groups: dict[str, list[Trade]] = defaultdict(list)
    for trade in trades:
        cell = cells.get(trade.signal_day)
        if cell:
            groups[cell].append(trade)
    table = {cell: (len({t.entry_day for t in rows}), sum(t.result() for t in rows)) for cell, rows in groups.items()}
    counted = [net for count, net in table.values() if count >= REGIME_MIN_TRADES]
    return len(counted), sum(net > 0 for net in counted) >= 2, dict(sorted(table.items()))


def regression_alpha(returns: Sequence[float], market: Sequence[float]) -> float | None:
    """Yearly intercept of the daily returns on the market's daily returns."""
    count = len(returns)
    if count < 3 or len(market) != count:
        return None
    mean_x, mean_y = sum(market) / count, sum(returns) / count
    variance = sum((x - mean_x) ** 2 for x in market)
    if variance <= 0:
        return None
    beta = sum((x - mean_x) * (y - mean_y) for x, y in zip(market, returns)) / variance
    return YEAR * (mean_y - beta * mean_x)


@dataclass(frozen=True)
class Context:
    """What an arm needs from the rest of the study."""

    dates: tuple[str, ...]        # sessions of the study
    holdout: str
    last_day: str
    family_trials: int            # arms and variants of the test
    study_trials: float           # independent trials for the deflated Sharpe ratio
    sharpe_variance: float
    neighbour_share: float | None
    variant_returns: tuple[tuple[float, ...], ...] = ()  # daily returns of the arm and its variants (PBO)
    variants_positive: int = 0    # variants with a positive net result over the whole period
    market_returns: tuple[float, ...] = ()               # QQQ, held-back sessions
    cells: Mapping[str, str] | None = None
    placebo_passed: bool = False
    q_value: float | None = None


@dataclass(frozen=True)
class Score:
    report: StrategyFamilyGateReport
    failed: tuple[str, ...]
    in_sample_net: float
    held_back_net: float
    net: float
    double_held_back: float
    double_net: float
    count: int
    held_back_count: int
    drawdown: float
    held_back_drawdown: float
    held_back_sharpe: float | None
    deflated: float | None
    held_back_interval: Interval | None
    baseline_interval: Interval | None
    wins: float
    regime_table: dict[str, tuple[int, float]]


def score(family: str, seed: str, trades: Sequence[Trade], context: Context, *,
          baseline: Sequence[Trade] = (), control: Sequence[Trade] = (),
          observations: Sequence[DateClusteredEventObservation] = ()) -> Score:
    """The gate report of one primary arm with the inputs that the pre-registration defines."""
    held = [trade for trade in trades if trade.entry_day >= context.holdout]
    held_dates = [day for day in context.dates if day >= context.holdout]
    daily = account_returns(trades, context.dates)
    held_daily = account_returns(held, held_dates)
    values = list(clustered(held).values())
    rate = sharpe(held_daily)
    deflated = None
    mean = sum(held_daily) / len(held_daily)
    spread = math.sqrt(sum((x - mean) ** 2 for x in held_daily) / len(held_daily))
    skew = 0.0 if spread <= 0 else sum(((x - mean) / spread) ** 3 for x in held_daily) / len(held_daily)
    tails = 3.0 if spread <= 0 else sum(((x - mean) / spread) ** 4 for x in held_daily) / len(held_daily)
    if rate is not None:
        deflated = deflated_sharpe_ratio(rate, max(1, math.ceil(context.study_trials)), context.sharpe_variance,
                                         len(held_daily), skew, tails,
                                         effective_trials=max(1.0, context.study_trials)).probability
    drawdown = max_drawdown(held_daily)
    growth = math.prod(1 + value for value in held_daily)
    yearly = growth ** (YEAR / len(held_daily)) - 1 if growth > 0 else -1.0
    covered, split, table = regimes(held, context.cells or {})
    observed = list(observations) or (paired_control(held, control) if control else [])
    by_day: dict[str, float] = defaultdict(float)
    for row in observed:
        if row.control_return_value is not None:
            by_day[row.event_date] += row.return_value - row.control_return_value
    gaps = [by_day[day] for day in sorted(by_day)]
    pair = block_bootstrap_mean_ci(gaps, BOOTSTRAP_BLOCK, BOOTSTRAP_DRAWS, f"{seed}:control") if len(gaps) >= 3 else None
    pbo = None
    if family == DAILY and len(context.variant_returns) >= 2:
        found = probability_of_backtest_overfitting(context.variant_returns, 8)
        pbo = found.pbo
    count, held_count = len(clustered(trades)), len(values)
    first = trades[0].entry_day if trades else context.dates[0]
    years = (date.fromisoformat(context.last_day) - date.fromisoformat(first)).days / 365.25
    worst = max((max(0.0, -trade.result()) for trade in trades), default=0.0)
    report = evaluate_strategy_family_gate(
        family=family, seed=seed, trades_total=count, trades_oos=held_count, regimes_covered=covered,
        oos_returns=values, oos_max_drawdown=drawdown, trials_total=context.family_trials, years_covered=years,
        bars_count=len(context.dates), oos_sharpe=None if rate is None else rate * math.sqrt(YEAR),
        calmar=yearly / -drawdown if drawdown < 0 else None, zero_drawdown_positive_cagr=drawdown == 0 and yearly > 0,
        net_alpha_over_underlying=regression_alpha(held_daily, context.market_returns) if family == LEAPS else None,
        oos_return_skew=skew, deflated_sharpe_probability=deflated, pbo=pbo, fdr_q_value=context.q_value,
        neighbour_pass_share=context.neighbour_share, parameter_plateau_passed=context.variants_positive >= 3,
        placebo_date_test_passed=context.placebo_passed,
        profitable_folds=folds(held, context.holdout, context.last_day), regime_split_validated=split,
        matched_control=None if pair is None else MatchedControlInput(
            sum(trade.entry_day >= context.holdout for trade in control) or len(gaps), pair.ci_lower, pair.ci_upper),
        event_observations=observed if family == EVENT and observed else None,
        combo_trades=[combo(trade, 1.0 if family == DAILY else 0.0) for trade in held] if held else None,
        layer1_audit=Layer1AuditInput(options_only=True, defined_risk_only=True, worst_trade_loss_pct_nlv=worst,
                                      leaps_premium_pct_nlv=RISK_SHARE if family == LEAPS else None),
        annual_roll_friction_included=True, settlement_type="physical")
    wins = [trade.net() > 0 for trade in held]
    return Score(
        report=report, failed=tuple(check.id for check in report.checks if not check.passed and not check.diagnostic),
        in_sample_net=sum(t.result() for t in trades) - sum(t.result() for t in held),
        held_back_net=sum(t.result() for t in held), net=sum(t.result() for t in trades),
        double_held_back=sum(t.result(2.0) for t in held), double_net=sum(t.result(2.0) for t in trades),
        count=count, held_back_count=held_count, drawdown=max_drawdown(daily), held_back_drawdown=drawdown,
        held_back_sharpe=None if rate is None else rate * math.sqrt(YEAR), deflated=deflated,
        held_back_interval=interval(values, f"{seed}:mean"),
        baseline_interval=interval(baseline_gaps(held, baseline), f"{seed}:baseline") if baseline else None,
        wins=sum(wins) / len(wins) if wins else 0.0, regime_table=table)


def verdict(family: str, found: Score, q_value: float | None, *, needs_baseline: bool) -> str:
    """The verdict rule of the pre-registration, first match wins."""
    beats = not needs_baseline or (found.baseline_interval is not None and found.baseline_interval.low > 0)
    if found.report.status == "pass" and q_value is not None and q_value <= Q_MAX and found.double_held_back > 0 \
            and beats:
        return "Pass"
    sample = get_gate_profile(family).sample
    if found.count < sample.min_trades_total or found.held_back_count < sample.min_trades_oos:
        return "Inconclusive: too few trades"
    if found.held_back_net <= 0 or found.double_net <= 0:
        return "Fail"
    return "Inconclusive"


def test_verdict(verdicts: Sequence[str]) -> str:
    """Summary of a test: Pass when an arm passes, Fail when every arm fails, else inconclusive."""
    if "Pass" in verdicts:
        return "Pass"
    if verdicts and all(value == "Fail" for value in verdicts):
        return "Fail"
    return verdicts[0] if len(set(verdicts)) == 1 else "Inconclusive"
