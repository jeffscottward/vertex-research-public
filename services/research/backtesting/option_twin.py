"""The option twin of a validated rule: its out-of-sample positions as defined-risk option spreads (research only).

`validation.py` calls this module when the request has an `optionTwin` block:
  {"symbol": "SPY",                          a symbol of strategies.qc_ports.data.IV_INDEX
   "options": {"structure": "callDebitVertical", "dte": {"target": 30, "min": 21}, "widthSigma": 1, "maxLossPct": 2},
                                             a vertical (qc_ports.book.parse_options) that earns in the rule's direction
   "ivIndex": [...], "rate": [...],          one value per bar: the symbol's IV index in percent, the T-bill rate as a
                                             fraction; null only before the first test window
   "splits": {"2020-04-29": 0.125}}          optional: day of each split and its ratio (4 for 4-for-1, 0.125 for
                                             1-for-8), so that strikes and fees are those of the price of the day

What it does:
- The positions come from the out-of-sample run on the underlying, so both are the same sealed decisions. That run fills
  entries and signal exits at the open, and stops and targets during the day; the spread opens and closes at the close
  of the same day. A position that opens and ends on one day has no spread: at that close the rule is out again.
- `qc_ports.forms.form_book` prices the spreads and applies the owner exit rule (a loser closes 3 days before expiry,
  a winner is closed on expiry day). While the position lasts, the next spread opens one bar after the last one closed.
- `qc_ports.nautilus_runner.run_nautilus` sizes and books them: the maximum loss of a spread is at most 2% of equity.
- `cost_input` gives every spread with its own bid/ask cost to the family gate (gate_profiles.OptionTwinCostInput), and
  the measured liquidity of the symbol (strategies/option_liquidity.py). The request cannot set that result.

There is no history of option quotes in this repository. Prices are Black-Scholes values on the IV index of the day, and
the bid/ask spreads are medians measured on 20 days in 2026 (qc_ports/options.py). Nothing here creates an order.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date
from typing import Any

from nautilus_backtest.bars import Bars, InputError, is_finite_number
from strategies import option_liquidity
from strategies.gate_profiles import OptionComboCostModel, OptionComboTrade, OptionTwinCostInput
from strategies.qc_ports import data as market_data
from strategies.qc_ports import forms
from strategies.qc_ports.allocation import TIME_EXIT_KEYS
from strategies.qc_ports.book import OptionsSpec, PricedTrade, parse_options
from strategies.qc_ports.ledger import DEFAULT_CAPITAL, LedgerResult
from strategies.qc_ports.nautilus_runner import run_nautilus
from strategies.qc_ports.options import COMMISSION

__all__ = ["LIMITS", "TwinPlan", "TwinRun", "cost_input", "liquidity", "parse_twin", "run_twin"]

REQUIRED = {"symbol", "options", "ivIndex", "rate"}
OPTIONAL = {"splits"}
LEGS = forms.LEGS
# Per contract and side, on top of the commission: the exchange and clearing fee of the gate's cost model.
EXCHANGE_FEE = OptionComboCostModel(nbbo_half_spread_cents_per_leg=1.0).exchange_and_occ_fee_per_contract
LEG_FEES = LEGS * (COMMISSION + EXCHANGE_FEE)
IV_INDEX_MIN = 1  # below it the level is a fraction, not a percentage
IV_INDEX_MAX = 400  # the highest close of these indexes is about 325 (book.py)
SPLIT_RATIO_MAX, FACTOR_MAX = 100, 1_000_000
RATE_MAX = 0.25  # above it the rate is a percentage, not a fraction
LONG, SHORT = 1, -1
LIMITS = (
    "A spread trades at the close of the day on which the rule trades. A move between the price of the rule and that "
    "close is not in the option result. A position that opens and ends on one day has no spread.",
    "Option prices are Black-Scholes values on the implied-volatility index of the day, not historical quotes. The step "
    "from the index to the volatility of a strike is an assumption, and the result depends on it.",
    "Days before the first listed option of the symbol have model spreads too (SPY options: since January 2005).",
    "The command checks the range of the volatility index and the rate, not their source. A series that is one day early "
    "would be look-ahead.",
    "Bid/ask spreads are medians measured from 2026-11-11 to 2026-12-09, used for all years. Older and stressed "
    "markets were wider.",
    "A spread closes as one package, so its closing cost is capped. Closing the legs one by one can cost more.",
    "The option expiries are monthly only. Early assignment is not modelled.",
    "The liquidity result is a measurement of a few days, at the strikes nearest to the price. It says nothing about "
    "earlier years or about strikes far from the price.",
    "The bar closes must be adjusted for splits only, and the request must name the splits. Closes adjusted for "
    "dividends, or a split that is not named, give wrong strikes and fees.",
)


@dataclass(frozen=True)
class TwinPlan:
    """A checked `optionTwin` block. `market` and `factors` cover all bars of the request; a close times its factor is
    the price at which the symbol traded on that day."""

    market: market_data.Market
    factors: tuple[float, ...]
    options: dict
    side: int
    capital: float = DEFAULT_CAPITAL


@dataclass(frozen=True)
class TwinRun:
    """`trades`: the priced spreads by id, per contract. `result`: the sized run. `positions`: how many positions of
    the rule there were, had a spread, and ended on their first day."""

    trades: dict[int, PricedTrade]
    result: LedgerResult
    not_opened: dict[str, int]
    positions: dict[str, int]

    @property
    def complete(self) -> bool:
        """No position, and no day inside one, stayed without a spread that the rule wanted. The spreads that an account
        cannot pay for are the expensive ones: a result without them says nothing about the rule. A position that ended
        on its first day is no gap: who buys at the close sees that the rule is out."""
        return (not self.not_opened
                and self.positions["withSpread"] + self.positions["endedOnFirstDay"] == self.positions["total"])


def _column(name: str, values: Any, size: int, first: int, low: float, high: float) -> tuple[float | None, ...]:
    """One value per bar. A missing value in the test windows would silently drop trades, so it is an error."""
    if not isinstance(values, list) or len(values) != size:
        raise InputError(f"optionTwin.{name} needs one value per bar ({size})")
    for index, value in enumerate(values):
        if value is None and index < first:
            continue
        if not is_finite_number(value) or not low <= value <= high:
            raise InputError(f"optionTwin.{name} at bar {index} must be from {low:g} to {high:g} "
                             f"(null only before bar {first}, the first test bar)")
    return tuple(values)


def _factors(value: Any, days: Sequence[str]) -> tuple[float, ...]:
    """Traded price over split-adjusted price, per bar."""
    splits = {} if value is None else value
    if not isinstance(splits, Mapping):
        raise InputError("optionTwin.splits must be an object of days and ratios")
    for day, ratio in splits.items():
        try:
            known = date.fromisoformat(day).isoformat() == day
        except (TypeError, ValueError):
            known = False
        if not known or not is_finite_number(ratio) or not 1 / SPLIT_RATIO_MAX <= ratio <= SPLIT_RATIO_MAX:
            raise InputError(f"optionTwin.splits: {day!r} needs a day like 2020-04-29 and a ratio from "
                             f"{1 / SPLIT_RATIO_MAX:g} to {SPLIT_RATIO_MAX}")
    factors = tuple(forms.raw_factors(days, splits))
    if not 1 / FACTOR_MAX <= min(factors) <= max(factors) <= FACTOR_MAX:
        raise InputError(f"optionTwin.splits: all ratios together must be from {1 / FACTOR_MAX:g} to {FACTOR_MAX:,}")
    return factors


def _spec(options: Any) -> OptionsSpec:
    if not isinstance(options, Mapping) or not isinstance(options.get("structure"), str):
        raise InputError("optionTwin.options must be an object with a structure")
    timed = [name for name in TIME_EXIT_KEYS if name in options]
    if timed:
        raise InputError(f"optionTwin.options: remove {', '.join(timed)}; the rule and the owner exit rule close a spread")
    try:
        return parse_options(options)
    except (OverflowError, TypeError) as error:
        raise InputError(f"optionTwin.options: {error}") from error


def parse_twin(value: Any, bars: Bars, days: Sequence[str], first: int, short: bool) -> TwinPlan:
    """Checks the block before any run starts. `days`: the date of each bar. `short`: the rule sells the underlying."""
    if not isinstance(value, Mapping) or not REQUIRED <= set(value) <= REQUIRED | OPTIONAL:
        raise InputError(f"optionTwin needs {', '.join(sorted(REQUIRED))} and optionally {', '.join(OPTIONAL)}")
    symbol = value["symbol"]
    if not isinstance(symbol, str) or symbol not in market_data.IV_INDEX:
        raise InputError(f"optionTwin.symbol must be one of {', '.join(market_data.IV_INDEX)}")
    spec = _spec(value["options"])
    rising = (spec.right == "call") == (spec.kind == "debit")
    if rising == short:
        raise InputError(f"optionTwin.options: {spec.structure} earns when the price {'rises' if rising else 'falls'}, "
                         f"but the rule is {'short' if short else 'long'}")
    if any(later <= earlier for earlier, later in zip(days, days[1:], strict=False)):
        raise InputError("optionTwin needs one bar per date")
    market = market_data.Market(
        symbol, tuple(days), bars.c, _column("ivIndex", value["ivIndex"], len(bars), first, IV_INDEX_MIN, IV_INDEX_MAX),
        _column("rate", value["rate"], len(bars), first, 0, RATE_MAX))
    return TwinPlan(market, _factors(value.get("splits"), days), dict(value["options"]), SHORT if short else LONG)


def _stance(trades: Sequence[Mapping[str, Any]], size: int, side: int) -> list[int]:
    """The side at each close, so that a spread trades on the days on which the run on the underlying trades. A stance
    trades one bar later (forms.py): an entry at the open of bar 5 is a stance from bar 4 on."""
    stance = [0] * size
    for trade in trades:
        for index in range(max(0, trade["entryIndex"] - 1), trade["exitIndex"] - 1):
            stance[index] = side
    return stance


def _with_exchange_fee(trade: PricedTrade) -> PricedTrade:
    """The spread with the exchange fee in its costs and in its maximum loss. Expired worthless: no closing cost."""
    fee = LEGS * EXCHANGE_FEE
    return replace(trade, entry_fee=trade.entry_fee + fee, exit_fee=trade.exit_fee + fee if trade.exit_fee else 0.0,
                   max_loss=trade.max_loss + 2 * fee)


def run_twin(plan: TwinPlan, first: int, end: int, trades: Sequence[Mapping[str, Any]]) -> TwinRun:
    """The positions `trades` of the run over bars `first` to `end` (indexes count from `first`) as option spreads."""
    whole = plan.market
    market = market_data.Market(whole.symbol, whole.dates[first:end], whole.close[first:end], whole.iv_index[first:end],
                                whole.rate[first:end])
    stance = _stance(trades, len(market), plan.side)
    form = forms.Form(key="option-twin", slug="option-twin", name="Option twin", sleeve="", symbols=(market.symbol,),
                      rule=lambda _inputs: {market.symbol: stance}, baseline=None, keeps="The positions of the rule.",
                      structures={plan.side: (plan.options,)})
    # The form reads the dates of the bars only: the stance is already known.
    bars = market_data.Bars(market.symbol, market.dates, *(market.close,) * 5)
    book = forms.form_book(form, forms.Inputs({market.symbol: bars}, {market.symbol: market.iv_index}),
                           {market.symbol: market}, start=market.dates[0],
                           factors={market.symbol: plan.factors[first:end]})
    priced = {trade.trade_id: _with_exchange_fee(trade) for trade in book.trades}
    result = run_nautilus(tuple(priced.values()), plan.capital, dates=market.dates)
    not_opened = dict(book.refused)
    for skip in result.skipped:
        not_opened[skip["reason"]] = not_opened.get(skip["reason"], 0) + 1
    entries = [priced[record["id"]].entry_index for record in result.trades]
    return TwinRun(priced, result, not_opened, {
        "total": len(trades),
        "withSpread": sum(any(trade["entryIndex"] <= at < trade["exitIndex"] for at in entries) for trade in trades),
        "endedOnFirstDay": sum(trade["entryIndex"] == trade["exitIndex"] for trade in trades)})


def _cost_model(trade: PricedTrade) -> OptionComboCostModel:
    """The bid/ask cost of this spread in the gate's terms: at stress 1 it is the cost that the run paid."""
    entry = (trade.entry_fee - LEG_FEES) / LEGS  # dollars per contract are cents per share
    if trade.exit_fee == 0:
        return OptionComboCostModel(entry, round_trip_sides=1)
    leave = (trade.exit_fee - LEG_FEES) / LEGS
    # The gate knows an exit that is wider than the entry, not one that is narrower: then both get the average.
    return (OptionComboCostModel(entry, exit_widening_cents_per_leg=leave - entry) if leave >= entry
            else OptionComboCostModel((entry + leave) / 2))


def liquidity(plan: TwinPlan, run: TwinRun) -> option_liquidity.LiquidityResult:
    """The measured liquidity of the symbol, when it was measured at the expiries that the spreads used."""
    spreads = [run.trades[record["id"]] for record in run.result.trades]
    return option_liquidity.result_for(plan.market.symbol, {
        (date.fromisoformat(trade.expiry) - date.fromisoformat(trade.entry_date)).days for trade in spreads})


def cost_input(plan: TwinPlan, run: TwinRun) -> OptionTwinCostInput:
    """The spreads for the Stage-2 check of the family gate."""
    equity = dict(zip(run.result.dates, run.result.equity, strict=True))
    combos = []
    for record in run.result.trades:
        trade, contracts = run.trades[record["id"]], record["contracts"]
        combos.append(OptionComboTrade(
            legs=LEGS, contracts=contracts, gross_pnl_dollars=contracts * (record["exitPrice"] - record["entryPrice"]),
            max_risk_dollars=contracts * record["entryPrice"],
            # The equity that sized the spread: before its entry cost.
            nlv_dollars=equity[record["entryDate"]] + record["entryFee"], model=_cost_model(trade)))
    return OptionTwinCostInput(trades=combos, account_nlv_dollars=plan.capital,
                               liquidity_gate_v2_passed=liquidity(plan, run).passed)
