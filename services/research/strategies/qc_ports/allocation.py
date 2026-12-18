"""Portfolio allocation research on the qc-ports options runner (research only).

Nothing here creates an order, a deployment request or a preset. The functions take priced
defined-risk verticals (book.py) and return numbers for a written proposal.

Owner exit rule (2026-11-03): a winner may run to expiry; a loser closes 3 trading days before
expiry; an open winner closes on expiry day. `owner_rule_trades` applies it to one definition:

- every leg runs with its `options` block without `profitTakePct` and `exitDte`, so a spread
  ends at its signal exit, at expiry (intrinsic value at that close) or at the end of the data;
- each trade is priced a second time with `exitDte` = OWNER_LOSER_EXIT_DTE (calendar days: a
  Friday expiry closes on Tuesday, 3 trading days before, when no holiday falls in between);
- the second version replaces the first when it closed on `exitDte` at a loss after its closing
  cost (exit reason `ownerLoserCut`). The slot of a `flat` or `window` leg still frees on the first
  version's exit date, so the later trades of the leg do not move;
- a spread that reaches expiry with a leg in the money pays the modeled closing cost (the owner
  closes it before the bell; book.py settles it without costs). A spread with both legs out of
  the money expires without a trade and without a cost.

Portfolio: `combine` puts the trades of several strategies into one account. Each strategy has
a risk per position (percent of equity, the trade's `max_loss_pct`) and belongs to a sleeve; a new
trade is refused when the open risk of the account, of its sleeve, of its underlying or the number
of open positions would pass the caps. The combined trades run in ledger.run_ledger and
nautilus_runner.run_nautilus like any run. Limits of `combine`: it is first come, first served, so
the order of the strategies decides who gets a contested slot; a refused entry is not tried again
later; a position counts with its budget even when the ledger then sizes it to 0 contracts; and
the caps are shares of the equity at each entry, not of the equity on a later day.

Statistics: out-of-sample Sharpe (last 40% of the days, the Autopilot gate split), a bootstrap
Monte Carlo of the trade P&L (the method of packages/api/src/backtest-analytics.ts), Pearson
correlation of daily returns and three weighting methods (equal risk, inverse volatility,
shrunk Sharpe).
"""
from __future__ import annotations

import dataclasses
import math
import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from statistics import mean, stdev

from nautilus_backtest import signals as sig

from . import portfolio as pf
from . import ideas as qi
from . import options as om
from backtesting.optimizer import deflated_sharpe_ratio
from backtesting.optimizer import effective_trials as optimizer_effective_trials
from strategies.gate_profiles import (
    StrategyFamilyGateReport,
    evaluate_strategy_family_gate,
    get_gate_profile,
    resolve_strategy_family,
)

from .book import MAX_LOSS_PCT_CAP, STRUCTURES, PricedTrade, SignalEvent, build_book, worst_exit_cost
from .ledger import LedgerResult

__all__ = [
    "GATE", "HOSTS", "IN_SAMPLE_FRACTION", "MONTE_CARLO_PATHS", "OVERLAY_IDEAS", "OWNER_LOSER_EXIT_DTE", "SLEEVES",
    "SLEEVE_STRATEGY_FAMILIES", "STRATEGY_FAMILY", "TRADING_DAYS", "Caps", "Combined", "combine", "correlation",
    "daily_returns", "equal_risk", "evaluate_family_gate", "expiry_close_fee", "gate_checks", "hold_options",
    "inverse_volatility", "monte_carlo", "out_of_sample_sharpe", "owner_exit", "owner_rule_trades", "per_family_dsr",
    "qc_candidates", "sharpe", "shrunk_sharpe", "trade_pnl", "window_metrics",
]

OWNER_LOSER_EXIT_DTE = 3
IN_SAMPLE_FRACTION = 0.6
MONTE_CARLO_PATHS = 1000
TRADING_DAYS = 252
OWNER_CUT_REASON = "ownerLoserCut"
TIME_EXIT_KEYS = ("profitTakePct", "exitDte")


# --------------------------------------------------------------------------- owner exit rule

def hold_options(options: Mapping) -> dict:
    """The options block without its profit-take and time exits (the trade may run to expiry)."""
    return {key: value for key, value in options.items() if key not in TIME_EXIT_KEYS}


def trade_pnl(trade: PricedTrade) -> float:
    """P&L of one contract after the entry and exit costs."""
    return trade.exit_price - trade.entry_price - trade.entry_fee - trade.exit_fee


def _same_entry(a: PricedTrade, b: PricedTrade) -> bool:
    return (a.symbol, a.entry_index, a.expiry, a.far_expiry, a.long_strike, a.short_strike, a.entry_price,
            a.entry_fee) == (b.symbol, b.entry_index, b.expiry, b.far_expiry, b.long_strike, b.short_strike,
                             b.entry_price, b.entry_fee)


def expiry_close_fee(trade: PricedTrade, spot: float) -> float:
    """Cost per contract of closing `trade` at `spot` on its expiry day; 0 when both legs are out of the money.

    The same cost model as book.py: commission and half-spread per leg on the leg's intrinsic value,
    at most book.worst_exit_cost (the package-close cap the max loss already contains).
    """
    right = STRUCTURES[trade.structure][0]
    values = [max(0.0, spot - strike) if right == "call" else max(0.0, strike - spot)
              for strike in (trade.long_strike, trade.short_strike)]
    if not any(values):
        return 0.0
    cost = round(sum(om.leg_cost(trade.symbol, value) for value in values), 2)
    return min(cost, worst_exit_cost(trade.symbol, trade.width))


def owner_exit(trade: PricedTrade, options: Mapping, market) -> PricedTrade:
    """`trade` (priced without time exits) with its expiry closing cost, or its loser cut 3 days before expiry."""
    exit_signal = trade.exit_index - 1 if trade.exit_reason == "signal" else None
    event = SignalEvent(trade.symbol, trade.entry_index - 1, exit_signal)
    again = build_book([event], options, {trade.symbol: market}).trades
    if len(again) != 1 or not _same_entry(again[0], trade) or again[0].exit_index != trade.exit_index:
        raise RuntimeError(f"Could not price {trade.symbol} {trade.entry_date} again from its signal bars")
    # No second version when the spread is entered inside the cut window (the book skips it).
    cuts = build_book([event], {**options, "exitDte": OWNER_LOSER_EXIT_DTE}, {trade.symbol: market}).trades
    if cuts and cuts[0].exit_reason == "exitDte" and trade_pnl(cuts[0]) < 0:
        return dataclasses.replace(cuts[0], trade_id=trade.trade_id, exit_reason=OWNER_CUT_REASON)
    # A calendar's book price at the near expiry already holds its closing cost (the far leg is sold there).
    if trade.exit_reason == "expiry" and trade.far_expiry is None:
        return dataclasses.replace(trade, exit_fee=expiry_close_fee(trade, market.close[trade.exit_index]))
    return trade


def owner_rule_trades(definition: Mapping, data: pf.Dataset, *, start: str) -> tuple[PricedTrade, ...]:
    """The priced trades of an options definition under the owner exit rule, ids 1..n by entry."""
    sig.normalize_definition(definition)
    legs, flags, selected = pf._signals(definition, data, None)
    collected = []
    for leg in legs:
        options = hold_options(leg.definition["options"])
        held = dataclasses.replace(leg, definition={**leg.definition, "options": options})
        entries, exits = flags[leg.order]
        trades, _skips, _count = pf.leg_trades(held, data, start, entries, exits,
                                               None if selected is None else selected[leg.order])
        market = pf.market_of(data, leg.symbol)
        for trade in trades:
            final = owner_exit(trade, options, market)
            collected.append((final.entry_date, leg.order, final.entry_index, final))
    collected.sort(key=lambda item: item[:3])
    return tuple(dataclasses.replace(item[3], trade_id=number) for number, item in enumerate(collected, start=1))


# --------------------------------------------------------------------------- candidates

# Sleeve of each QuantConnect idea port.
SLEEVES = {
    "qc-asset-class-trend": "trend", "qc-futures-trend-carry": "trend", "qc-momentum-rotation": "rotation",
    "qc-turn-of-the-month": "seasonality", "qc-opex-week": "seasonality", "qc-same-month-seasonality": "seasonality",
    "qc-oil-predicts-equity": "macro", "qc-gold-fed-model": "macro", "qc-regime-put-vrp": "vol premium",
    "qc-iv-rank-gate": "vol premium", "qc-vix-term-gate": "vol premium",
}
# Gate ideas: run A is a gate on a put-credit host (its run B). A gate is an overlay; it holds no budget.
OVERLAY_IDEAS = frozenset({"qc-iv-rank-gate", "qc-vix-term-gate", "qc-regime-put-vrp"})
# The ungated hosts of the gate ideas (run key -> slug): the vol-premium candidates.
HOSTS = {"put-credit/B": "put-credit-host-spy", "iv-rank-gate/B": "put-credit-host-core7"}


def qc_candidates(runs: Mapping[str, qi.RunSpec]) -> list[dict]:
    """Run A of every idea with its always-on baseline B, then the put-credit hosts.

    Each item: key, slug, name, sleeve, role (strategy, overlay or host), definition, start,
    baseline (run key, None for a host) and study (the key of the same run in the 2026-11-08 study).
    """
    out = []
    for idea in qi.IDEAS:
        if [label for label, _ in idea.runs[:2]] != ["A", "B"]:
            raise ValueError(f"{idea.id}: runs[0] must be A and runs[1] the baseline B")
        primary, baseline = runs[idea.key("A")], runs[idea.key("B")]
        out.append({"key": primary.key, "slug": idea.id, "name": f"{idea.title}: {primary.name}",
                    "sleeve": SLEEVES[idea.id], "role": "overlay" if idea.id in OVERLAY_IDEAS else "strategy",
                    "definition": primary.definition, "start": primary.start, "baseline": baseline.key,
                    "study": primary.key})
    hosted = {runs[idea.key("B")].key for idea in qi.IDEAS if idea.id in OVERLAY_IDEAS}
    if hosted != set(HOSTS):
        raise ValueError(f"HOSTS must be the baselines of the gate ideas: {sorted(hosted)}")
    for key, slug in HOSTS.items():
        host = runs[key]
        out.append({"key": host.key, "slug": slug, "name": f"Put-credit host: {host.name}", "sleeve": "vol premium",
                    "role": "host", "definition": host.definition, "start": host.start, "baseline": None,
                    "study": host.key})
    return out


# --------------------------------------------------------------------------- portfolio

@dataclass(frozen=True)
class Caps:
    """Account limits in percent of equity. A position counts with its risk budget (max loss).

    `sleeve_risk_pct`: sleeve -> cap on the open risk of the strategies of that sleeve
    (`sleeve_of`: strategy -> sleeve). A strategy without a sleeve has only the account caps.
    """

    open_risk_pct: float
    name_risk_pct: float = MAX_LOSS_PCT_CAP
    max_positions: int | None = None
    sleeve_of: Mapping[str, str] = dataclasses.field(default_factory=dict)
    sleeve_risk_pct: Mapping[str, float] = dataclasses.field(default_factory=dict)


@dataclass(frozen=True)
class Combined:
    trades: tuple[PricedTrade, ...]
    owner: Mapping[int, str]
    refused: Mapping[str, Mapping[str, int]]


def _refusal(open_trades: Sequence[tuple[str, str, float, str | None]], symbol: str, sleeve: str | None, risk: float,
             caps: Caps) -> str | None:
    """The first cap a new position of `risk` would pass, or None."""
    slack = 1e-9
    if sum(item[2] for item in open_trades) + risk > caps.open_risk_pct + slack:
        return "openRisk"
    if sleeve in caps.sleeve_risk_pct and sum(
            item[2] for item in open_trades if item[3] == sleeve) + risk > caps.sleeve_risk_pct[sleeve] + slack:
        return "sleeveRisk"
    if sum(item[2] for item in open_trades if item[1] == symbol) + risk > caps.name_risk_pct + slack:
        return "nameRisk"
    if caps.max_positions is not None and len(open_trades) + 1 > caps.max_positions:
        return "maxPositions"
    return None


def combine(books: Mapping[str, Sequence[PricedTrade]], risk_pct: Mapping[str, float], caps: Caps) -> Combined:
    """One trade list for one account: per-strategy risk per position, then the caps.

    Trades enter in (entry date, strategy order of `books`, trade id) order. An exit on a day frees
    its risk before that day's entries (the ledger order). A strategy with risk 0 trades nothing.
    The open risk of a position is its budget `risk_pct`; the sized loss is never above it.
    """
    for key in books:
        risk = risk_pct.get(key, 0.0)
        if not (math.isfinite(risk) and 0 <= risk <= MAX_LOSS_PCT_CAP):
            raise ValueError(f"risk per position of {key} must be between 0 and {MAX_LOSS_PCT_CAP:g}%")
    order = {key: position for position, key in enumerate(books)}
    queue = sorted(((trade.entry_date, order[key], trade.trade_id, key, trade)
                    for key, trades in books.items() if risk_pct.get(key, 0.0) > 0 for trade in trades),
                   key=lambda item: item[:3])
    open_trades: list[tuple[str, str, float, str | None]] = []  # exit date, symbol, risk, sleeve
    accepted: list[PricedTrade] = []
    owner: dict[int, str] = {}
    refused: dict[str, dict[str, int]] = {}
    for entry_date, _order, _id, key, trade in queue:
        open_trades = [item for item in open_trades if item[0] > entry_date]
        risk = risk_pct[key]
        sleeve = caps.sleeve_of.get(key)
        reason = _refusal(open_trades, trade.symbol, sleeve, risk, caps)
        if reason is not None:
            bucket = refused.setdefault(key, {})
            bucket[reason] = bucket.get(reason, 0) + 1
            continue
        number = len(accepted) + 1
        accepted.append(dataclasses.replace(trade, trade_id=number, max_loss_pct=risk))
        owner[number] = key
        open_trades.append((trade.exit_date, trade.symbol, risk, sleeve))
    return Combined(tuple(accepted), owner, refused)


# --------------------------------------------------------------------------- gate

STRATEGY_FAMILY = "swing-options-short-medium"

# Sleeve-to-v2 StrategyFamily map for multi-sleeve qc_ports allocation studies.
SLEEVE_STRATEGY_FAMILIES: dict[str, str] = {
    "bearish": "bearish-hedge-sleeve",
    "intraday": "intraday-non-0dte",
    "leaps": "leaps-options",
    "macro": "macro-regime",
    "rotation": "macro-regime",
    "seasonality": "event-calendar-non-0dte",
    "trend": "trend-following",
    "vol premium": "swing-options-short-medium",
}

# The eligibility gate of the allocation study. Every threshold is an existing repository constant.
GATE = {
    "minTrades": 30,                   # AUTOPILOT_GATE (packages/api/src/autopilot-gate.ts)
    "minSharpe": 0.5,                  # study.PASS_SHARPE
    "minOosSharpe": 0.5,               # AUTOPILOT_GATE out-of-sample Sharpe, last 40% of the bars
    "minDeflatedSharpe": 0.95,         # AUTOPILOT_GATE, quantjourney.ts DSR_MIN_PROBABILITY
    "minMonteCarloProfit": 0.8,        # AUTOPILOT_GATE monteCarloProfitMin
    "minMonteCarloDrawdownP5": -0.35,  # AUTOPILOT_GATE monteCarloDrawdownP5Min
    "maxDrawdown": -0.25,              # study.PASS_DRAWDOWN
}


def _at_least(value: float | None, floor: float) -> bool:
    return value is not None and math.isfinite(value) and value >= floor


def per_family_dsr(
    target_key: str,
    target_family: str,
    entries: Mapping[str, Mapping],
    *,
    periods_per_year: float = TRADING_DAYS,
    min_overlap: int = 20,
) -> dict:
    """Computes per-family N_eff and Deflated Sharpe Ratio strictly within `target_family`.

    Entries explicitly tagged with a different strategyFamily are excluded so unrelated broken
    families never inflate cross-trial Sharpe variance or effective trials. Untagged entries
    (`strategyFamily is None`) stay included fail-closed.
    """
    canonical_family = resolve_strategy_family(target_family)
    if target_key not in entries:
        raise KeyError(f"Unknown target_key: {target_key!r}")
    target_raw_family = entries[target_key].get("strategyFamily")
    if (
        target_raw_family is not None
        and resolve_strategy_family(str(target_raw_family)) != canonical_family
    ):
        raise ValueError(
            f"Target {target_key!r} belongs to family {target_raw_family!r}, not {canonical_family!r}"
        )

    matched: list[tuple[str, Mapping]] = []
    excluded = 0
    for key, entry in entries.items():
        raw_family = entry.get("strategyFamily")
        if raw_family is None or resolve_strategy_family(str(raw_family)) == canonical_family:
            matched.append((key, entry))
        else:
            excluded += 1

    target = entries[target_key]
    target_returns: Sequence[float] = target["returns"]
    n_obs = len(target_returns)
    if n_obs < 3:
        return {
            "family": canonical_family,
            "rawTrials": len(matched),
            "effectiveTrials": float(len(matched)),
            "excludedOtherFamilyTrials": excluded,
            "sharpeVariance": None,
            "deflatedSharpe": None,
            "expectedMaxSharpe": None,
        }

    streams = [entry["returns"] for _, entry in matched if len(entry.get("returns", ())) >= 3]
    eff = optimizer_effective_trials(streams, total_trials=len(matched), min_overlap=min_overlap)

    def _per_period_stats(values: Sequence[float]) -> tuple[float, float, float]:
        n = len(values)
        mu = sum(values) / n
        m2 = sum((x - mu) ** 2 for x in values) / n
        if m2 <= 0.0:
            return 0.0, 0.0, 3.0
        std = math.sqrt(m2 * n / (n - 1))
        m3 = sum((x - mu) ** 3 for x in values) / n
        m4 = sum((x - mu) ** 4 for x in values) / n
        return mu / std, m3 / (m2 ** 1.5), m4 / (m2 ** 2)

    per_period_sharpes: list[float] = []
    for _, entry in matched:
        vals = entry.get("returns", ())
        if len(vals) >= 3:
            sr_val, _, _ = _per_period_stats(vals)
            per_period_sharpes.append(sr_val)

    target_sr, skew, kurt = _per_period_stats(target_returns)
    if len(per_period_sharpes) >= 2:
        sr_mean = sum(per_period_sharpes) / len(per_period_sharpes)
        sr_var = sum((s - sr_mean) ** 2 for s in per_period_sharpes) / (len(per_period_sharpes) - 1)
    else:
        sr_var = 0.0

    dsr_res = deflated_sharpe_ratio(
        target_sr,
        len(matched),
        sr_var,
        n_obs,
        skew,
        kurt,
        effective_trials=eff.effective_trials,
    )
    return {
        "family": canonical_family,
        "rawTrials": len(matched),
        "effectiveTrials": eff.effective_trials,
        "excludedOtherFamilyTrials": excluded,
        "sharpeVariance": sr_var,
        "annualizedSharpeStd": math.sqrt(sr_var * periods_per_year),
        "deflatedSharpe": dsr_res.probability,
        "expectedMaxSharpe": dsr_res.expected_max_sharpe,
        "annualizedExpectedMaxSharpe": dsr_res.expected_max_sharpe * math.sqrt(periods_per_year),
    }


def evaluate_family_gate(
    *,
    family: str | None = None,
    sleeve: str | None = None,
    **kwargs,
) -> StrategyFamilyGateReport:
    """Evaluates a qc_ports allocation strategy via `vertex-gate-profiles-v2`."""
    resolved = family or (SLEEVE_STRATEGY_FAMILIES[sleeve] if sleeve in SLEEVE_STRATEGY_FAMILIES else STRATEGY_FAMILY)
    return evaluate_strategy_family_gate(family=resolved, **kwargs)


def gate_checks(
    stats: Mapping,
    baseline_sharpe: float | None,
    *,
    strategy_family: str | None = None,
) -> list[dict]:
    """The checks G3 to G7 of one run: [{check, pass, value}]. A missing value fails its check.

    When `strategy_family` is omitted, uses legacy `GATE` constants for backward compatibility.
    When `strategy_family` is supplied, pulls thresholds from `vertex-gate-profiles-v2`
    (`gate_profiles.get_gate_profile`).
    """
    carlo = stats.get("monteCarlo") or {}
    if strategy_family is not None:
        profile = get_gate_profile(strategy_family)
        min_trades = profile.sample.min_trades_total
        min_oos_sharpe = profile.metrics.oos_sharpe_min
        min_dsr = profile.multiple_testing.deflated_sharpe_min
        min_mc_prob = profile.bootstrap_and_stress.probability_of_profit_min
        min_mc_dd = profile.bootstrap_and_stress.drawdown_p5_min
        max_dd = profile.metrics.max_oos_drawdown_min
        checks: list[tuple[str, bool, object]] = [
            (f"G3 trades >= {min_trades}", _at_least(stats.get("trades"), min_trades), stats.get("trades")),
        ]
        if min_oos_sharpe is not None:
            checks.append((f"G4 out-of-sample Sharpe >= {min_oos_sharpe}",
                           _at_least(stats.get("oosSharpe"), min_oos_sharpe), stats.get("oosSharpe")))
        if min_dsr is not None and profile.multiple_testing.dsr_mode == "per-family-neff":
            checks.append((f"G5 per-family N_eff DSR >= {min_dsr}",
                           _at_least(stats.get("deflatedSharpe"), min_dsr), stats.get("deflatedSharpe")))
        checks.append((f"G6 block-bootstrap P(profit) >= {min_mc_prob:.2f}",
                       _at_least(carlo.get("probabilityOfProfit"), min_mc_prob), carlo.get("probabilityOfProfit")))
        if min_mc_dd is not None:
            checks.append((f"G6 block-bootstrap drawdown p5 >= {min_mc_dd * 100:.0f}%",
                           _at_least(carlo.get("drawdownP5"), min_mc_dd), carlo.get("drawdownP5")))
        checks.append((f"G7 max drawdown >= {max_dd * 100:.0f}%",
                       _at_least(stats.get("maxDrawdown"), max_dd), stats.get("maxDrawdown")))
        if baseline_sharpe is not None:
            sharpe_value = stats.get("sharpe")
            checks.append(("G7 Sharpe above its always-on baseline",
                           sharpe_value is not None and sharpe_value > baseline_sharpe, baseline_sharpe))
        return [{"check": name, "pass": bool(ok), "value": value} for name, ok, value in checks]

    checks = [
        ("G3 trades >= 30", _at_least(stats.get("trades"), GATE["minTrades"]), stats.get("trades")),
        ("G4 Sharpe >= 0.5", _at_least(stats.get("sharpe"), GATE["minSharpe"]), stats.get("sharpe")),
        ("G4 out-of-sample Sharpe >= 0.5", _at_least(stats.get("oosSharpe"), GATE["minOosSharpe"]), stats.get("oosSharpe")),
        ("G5 deflated Sharpe >= 0.95", _at_least(stats.get("deflatedSharpe"), GATE["minDeflatedSharpe"]),
         stats.get("deflatedSharpe")),
        ("G6 Monte Carlo P(profit) >= 0.80", _at_least(carlo.get("probabilityOfProfit"), GATE["minMonteCarloProfit"]),
         carlo.get("probabilityOfProfit")),
        ("G6 Monte Carlo drawdown p5 >= -35%", _at_least(carlo.get("drawdownP5"), GATE["minMonteCarloDrawdownP5"]),
         carlo.get("drawdownP5")),
        ("G7 max drawdown <= 25%", _at_least(stats.get("maxDrawdown"), GATE["maxDrawdown"]), stats.get("maxDrawdown")),
    ]
    if baseline_sharpe is not None:
        sharpe_value = stats.get("sharpe")
        checks.append(("G7 Sharpe above its always-on baseline",
                       sharpe_value is not None and sharpe_value > baseline_sharpe, baseline_sharpe))
    return [{"check": name, "pass": bool(ok), "value": value} for name, ok, value in checks]


# --------------------------------------------------------------------------- statistics

def daily_returns(equity: Sequence[float]) -> list[float]:
    return [equity[i] / equity[i - 1] - 1 for i in range(1, len(equity))]


def sharpe(returns: Sequence[float]) -> float:
    """Annualized Sharpe of daily returns (rf 0, sample std); 0 without variation."""
    if len(returns) < 2:
        return 0.0
    spread = stdev(returns)
    return mean(returns) / spread * math.sqrt(TRADING_DAYS) if spread > 0 else 0.0


def out_of_sample_sharpe(result: LedgerResult, fraction: float = IN_SAMPLE_FRACTION) -> tuple[str, float]:
    """(first out-of-sample day, Sharpe of the days after the first `fraction` of the run)."""
    split = int(len(result.equity) * fraction)
    return result.dates[split], sharpe(daily_returns(result.equity[split - 1:] if split > 0 else result.equity))


def window_metrics(result: LedgerResult, start: str, end: str) -> dict | None:
    """Return, max drawdown and worst day of the run days in [start, end]; None without two days."""
    picked = [(day, value) for day, value in zip(result.dates, result.equity) if start <= day <= end]
    if len(picked) < 2:
        return None
    first = result.dates.index(picked[0][0])
    base = result.equity[first - 1] if first > 0 else result.capital
    values = [base] + [value for _, value in picked]
    peak, worst = values[0], 0.0
    for value in values:
        peak = max(peak, value)
        worst = min(worst, value / peak - 1)
    return {"start": picked[0][0], "end": picked[-1][0], "return": values[-1] / values[0] - 1,
            "maxDrawdown": worst, "worstDay": min(daily_returns(values))}


def _percentile(ordered: Sequence[float], q: float) -> float:
    position = (len(ordered) - 1) * q
    low = math.floor(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def monte_carlo(pnls: Sequence[float], capital: float, *, paths: int = MONTE_CARLO_PATHS, seed: int = 1) -> dict | None:
    """Bootstrap of the trade P&L (sampling with replacement, the same number of trades per path).

    Returns the share of profitable paths, the 5th percentile and the worst of the path max
    drawdowns (negative numbers), or None without trades.
    """
    if not pnls:
        return None
    rng = random.Random(seed)
    count = len(pnls)
    profitable = 0
    drawdowns = []
    for _ in range(paths):
        equity = peak = capital
        worst = 0.0
        for _step in range(count):
            equity += pnls[rng.randrange(count)]
            peak = max(peak, equity)
            worst = min(worst, equity / peak - 1 if peak > 0 else -1.0)
        profitable += equity > capital
        drawdowns.append(worst)
    drawdowns.sort()
    return {"paths": paths, "probabilityOfProfit": profitable / paths,
            "drawdownP5": _percentile(drawdowns, 0.05), "worstDrawdown": drawdowns[0]}


def correlation(a: Mapping[str, float], b: Mapping[str, float]) -> float | None:
    """Pearson correlation of two daily-return maps on their common days; None under 3 days or flat."""
    days = sorted(set(a) & set(b))
    if len(days) < 3:
        return None
    xs, ys = [a[day] for day in days], [b[day] for day in days]
    mx, my = mean(xs), mean(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    if sxx <= 0 or syy <= 0:
        return None
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / math.sqrt(sxx * syy)


# --------------------------------------------------------------------------- weights

def _normalized(raw: Mapping[str, float]) -> dict[str, float]:
    total = sum(raw.values())
    return {key: (value / total if total > 0 else 0.0) for key, value in raw.items()}


def equal_risk(keys: Sequence[str]) -> dict[str, float]:
    """The same share of the risk budget for every strategy."""
    return _normalized(dict.fromkeys(keys, 1.0))


def inverse_volatility(volatility: Mapping[str, float]) -> dict[str, float]:
    """Shares in proportion to 1 / volatility (naive risk parity); a flat strategy gets 0."""
    return _normalized({key: (1 / value if value > 0 else 0.0) for key, value in volatility.items()})


def shrunk_sharpe(sharpes: Mapping[str, float], years: Mapping[str, float], prior_years: float = 10.0) -> dict[str, float]:
    """Shares in proportion to the Sharpe shrunk toward 0: SR * years / (years + prior_years), floored at 0.

    `prior_years` is the weight of the zero prior in years of data: with 10, a 10-year record keeps
    half of its Sharpe. A negative Sharpe gets no risk.
    """
    return _normalized({key: max(0.0, value * years[key] / (years[key] + prior_years))
                        for key, value in sharpes.items()})
