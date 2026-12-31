"""Registered arms of the quote-menu study: rule parameters, exits, periods and trial counts.

Registered 2026-12-31 before the first run. The text version is research/backtests/quote-menu/preregistration.md;
this file decides when the two differ. Do not change a value after the first run: add an amendment instead.
"""
from __future__ import annotations

from dataclasses import dataclass

from . import signals as sg
from .harness import ExitRule
from .structures import delta_condor, sigma_vertical, vertical

FIRST_DAY = "2008-01-01"
LAST_DAY = "2025-12-12"
HOLDOUT = "2019-01-01"
HOLDOUT_DAILY = "2022-01-01"
ALL = ("SPY", "QQQ", "IWM")
SWING = "swing-options-short-medium"
LEAPS = "leaps-options"
DAILY = "daily-0dte-options"
EVENT = "event-calendar-non-0dte"
PRIOR_TRIALS = 115  # 108 options-forms (they include the quant ports) + 7 bearish options sleeve
BREADTH_COVERAGE = 0.60
Q_MAX = 0.05
BOOTSTRAP_DRAWS = 10_000
BOOTSTRAP_BLOCK = 3
REGIME_MIN_TRADES = 5
CONTROL_WINDOW_DAYS = 45


@dataclass(frozen=True)
class Arm:
    """One arm or variant. `variant` is empty for the primary rule, which alone gets a verdict."""

    test: int
    name: str
    title: str
    family: str
    symbols: tuple[str, ...]
    rule: sg.Rule
    exits: ExitRule
    variant: str = ""
    holdout: str = HOLDOUT
    roll: bool = False
    extra_trials: int = 0
    control: sg.Rule | None = None
    placebo: sg.Rule | None = None
    diagnostic: bool = False

    @property
    def key(self) -> str:
        return f"{self.name}/{self.variant or 'primary'}"


HALF_21 = ExitRule(profit_share=0.5, min_dte=21)
HALF = ExitRule(profit_share=0.5)
OWNER = ExitRule()
FREE = ExitRule(owner_rule=False)

SWING_45 = (45, 30, 60)
SWING_60 = (60, 45, 75)
CALL_45 = vertical("call", 0.50, 0.25, SWING_45)
CALL_45_WIDE = vertical("call", 0.60, 0.30, SWING_45)
CALL_60 = vertical("call", 0.50, 0.25, SWING_60)
CALL_60_WIDE = vertical("call", 0.60, 0.30, SWING_60)
CALL_21 = vertical("call", 0.50, 0.25, (21, 14, 30))
PUT_CREDIT_21 = vertical("put", 0.25, 0.10, (21, 14, 30), credit=True)
LEAPS_CALL = vertical("call", 0.60, 0.30, (365, 365, 800))
CALL_30_SIGMA = sigma_vertical("call", 0.50, 1.0, (30, 21, 45))
CALL_60_SIGMA = sigma_vertical("call", 0.50, 1.0, SWING_60)
PUT_CREDIT_45 = sigma_vertical("put", 0.25, 0.5, SWING_45, credit=True)


def _family(test: int, name: str, title: str, family: str, symbols: tuple[str, ...],
            runs: list[tuple[str, sg.Rule, ExitRule]], **extra: object) -> list[Arm]:
    return [Arm(test, name, title, family, symbols, rule, exits, variant, **extra)  # type: ignore[arg-type]
            for variant, rule, exits in runs]


def _replica(name: str, title: str, rule: sg.Rule, exits: ExitRule, **extra: object) -> Arm:
    return Arm(10, name, title, SWING, ALL, rule, exits, **extra)  # type: ignore[arg-type]


def arms() -> tuple[Arm, ...]:
    """Every arm of tests 1 to 8 and 10, primary rules first within each test. Test 9 is in `intraday.py`."""
    out: list[Arm] = []
    out += _family(1, "1", "Regime router", SWING, ALL, [
        ("", sg.router(20), HALF_21),
        ("VIX 18", sg.router(18), HALF_21),
        ("VIX 25", sg.router(25), HALF_21),
        ("hold to expiry", sg.router(20), OWNER),
        ("close on label change", sg.router(20, close_on_change=True), HALF_21)])
    out += _family(2, "2", "VIX/VIX3M recovery", SWING, ("SPY", "QQQ"), [
        ("", sg.ratio_recovery(1.0, 1, CALL_45), HALF_21),
        ("3 closes above", sg.ratio_recovery(1.0, 3, CALL_45), HALF_21),
        ("level 0.95", sg.ratio_recovery(0.95, 1, CALL_45), HALF_21),
        ("no ratio exit", sg.ratio_recovery(1.0, 1, CALL_45, exit_above=False), HALF_21),
        ("0.60/0.30 delta", sg.ratio_recovery(1.0, 1, CALL_45_WIDE), HALF_21)])
    out += _family(3, "3", "Breadth washout", SWING, ("SPY",), [
        ("", sg.washout(0.10, CALL_45), HALF_21),
        ("back above 10%", sg.washout(0.10, CALL_45, confirm=True), HALF_21),
        ("under 15%", sg.washout(0.15, CALL_45), HALF_21),
        ("under 5%", sg.washout(0.05, CALL_45), HALF_21),
        ("75 DTE", sg.washout(0.10, vertical("call", 0.50, 0.25, (75, 60, 90))), HALF_21)])
    out += _family(4, "4", "Monthly strongest index", SWING, ALL, [
        ("", sg.strongest(126, CALL_60), OWNER),
        ("63 sessions", sg.strongest(63, CALL_60), OWNER),
        ("252 sessions", sg.strongest(252, CALL_60), OWNER),
        ("50% target", sg.strongest(126, CALL_60), HALF),
        ("0.60/0.30 delta", sg.strongest(126, CALL_60_WIDE), OWNER)], roll=True)
    for name, title, build in (("5a", "3-day fall, call debit", CALL_21),
                               ("5b", "3-day fall, put credit", PUT_CREDIT_21)):
        out += _family(5, name, title, SWING, ALL, [
            ("", sg.sharp_fall(1.5, build), HALF),
            ("1.0 x volatility", sg.sharp_fall(1.0, build), HALF),
            ("2.0 x volatility", sg.sharp_fall(2.0, build), HALF)])
        out.append(Arm(5, name, title, SWING, ALL, sg.sharp_fall(1.5, build, same_close=True), HALF,
                       "entry at the signal close", diagnostic=True))
    long_hold = ExitRule(profit_share=0.5, min_dte=180)
    out += _family(6, "6", "Cheap QQQ volatility after a fall", LEAPS, ("QQQ",), [
        ("", sg.cheap_volatility(0.65, 0.10, LEAPS_CALL), long_hold),
        ("ratio 0.75", sg.cheap_volatility(0.75, 0.10, LEAPS_CALL), long_hold),
        ("ratio 0.55", sg.cheap_volatility(0.55, 0.10, LEAPS_CALL), long_hold),
        ("fall 5%", sg.cheap_volatility(0.65, 0.05, LEAPS_CALL), long_hold),
        ("hold 63 sessions", sg.cheap_volatility(0.65, 0.10, LEAPS_CALL),
         ExitRule(profit_share=0.5, min_dte=180, max_sessions=63))])
    out += _family(7, "7", "1-day iron condor", DAILY, ("SPY",), [
        ("", sg.next_day_condor(1.5, 1.0, 0.01), FREE),
        ("ratio 1.25", sg.next_day_condor(1.25, 1.0, 0.01), FREE),
        ("ratio 2.0", sg.next_day_condor(2.0, 1.0, 0.01), FREE),
        ("1.5 x expected move", sg.next_day_condor(1.5, 1.5, 0.01), FREE),
        ("2% wings", sg.next_day_condor(1.5, 1.0, 0.02), FREE)],
        holdout=HOLDOUT_DAILY, control=sg.next_day_condor(1.5, 1.0, 0.01, control=True))
    out += _family(8, "8a", "Condor over Fed and CPI days", EVENT, ("SPY",), [
        ("", sg.around_events("condor"), FREE),
        ("1.5 x expected move", sg.around_events("condor", multiple=1.5), FREE)],
        control=sg.around_events("condor", control=True), placebo=sg.around_events("condor", shift=7))
    out += _family(8, "8b", "Straddle before Fed and CPI days", EVENT, ("SPY",), [
        ("", sg.around_events("straddle"), OWNER),
        ("3 sessions before", sg.around_events("straddle", before=3), OWNER),
        ("10 sessions before", sg.around_events("straddle", before=10), OWNER)],
        control=sg.around_events("straddle", control=True), placebo=sg.around_events("straddle", shift=7))
    out += [
        _replica("10a", "Relief bounce put debit",
                 sg.relief_bounce(vertical("put", 0.50, 0.25, SWING_45)), HALF),
        _replica("10b", "Downtrend M6 put debit",
                 sg.downtrend(vertical("put", 0.55, 0.30, (60, 45, 90)), vertical("put", 0.55, 0.35, (60, 45, 90))),
                 HALF),
        _replica("10c", "20-day average rejection put debit",
                 sg.average_rejection(sigma_vertical("put", 0.425, 0.6, (52, 45, 75))), OWNER),
        _replica("10d", "Triple RSI call debit", sg.triple_rsi(CALL_30_SIGMA), OWNER, extra_trials=360),
        _replica("10e", "Calm-market put credit",
                 sg.month_end_gate(PUT_CREDIT_45, vix_most=25, strict_ratio=False, trend="SPY"), HALF_21),
        _replica("10f", "VIX term gate put credit",
                 sg.month_end_gate(PUT_CREDIT_45, vix_most=None, strict_ratio=True, trend=None), HALF_21),
        _replica("10g", "Rich-volatility condor", sg.rich_volatility(delta_condor(0.16, 0.5, SWING_45)), OWNER),
        _replica("10h", "10-month trend call debit", sg.ten_month_trend(CALL_60_SIGMA), OWNER, roll=True),
        _replica("10i", "Expiry week call debit", sg.expiry_week(CALL_30_SIGMA), OWNER),
        _replica("10j", "Turn of the month call debit", sg.turn_of_month(CALL_30_SIGMA), OWNER),
        _replica("10k", "Extreme-bar reversal call debit",
                 sg.extreme_bar(vertical("call", 0.50, 0.25, (35, 25, 50))), ExitRule(max_sessions=19),
                 extra_trials=84),
        _replica("10l", "Moving-average cross call debit", sg.average_cross(CALL_60_SIGMA), OWNER),
    ]
    return tuple(out)
