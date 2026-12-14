"""The second batch of claim checks: #11, #12, #13, #21 and #31 of the @figuringoutmoney knowledge base.

Each check returns a ``strategies.fom_signals.study.Claim`` with the same verdict words, random-start or
permutation p-values and (after ``finalize``) Holm-adjusted grades as the first batch. Forward results
describe the instruments only; Vertex would express any view with a defined-risk option structure, and no
check here authorizes a trade.
"""
from __future__ import annotations

import bisect
import math
import statistics
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from datetime import date

from ..fom_signals import signals as s
from ..fom_signals import study as base
from ..fom_signals.study import Claim, Series, describe, pct, share, span
from . import setups as g

USO_WINDOW = 20
USO_LEVEL = -0.75
USO_HORIZON = 21
KWEB_LOOKBACK = 20
DXY_WINDOW = 20
KWEB_COOLDOWN = 10
KWEB_HORIZON = 10
CORR_CONTEXT_WINDOW = 60
SUPPORT_WEEKS = 104
BREAK_COOLDOWN_WEEKS = 26
CASE_START, CASE_END = date(2012, 1, 1), date(2021, 6, 30)  # Silva's 2012-2021 uptrend line
NAAIM_HIGH = 100.0
NAAIM_LOW = 50.0
NAAIM_COOLDOWN_WEEKS = 4


def _join(*parts: Series) -> tuple[list[date], list[list[float]]]:
    days = sorted(set.intersection(*(set(part) for part in parts)))
    return days, [[part[day] for day in days] for part in parts]


def oil_inverse_scan(uso: Series, spy: Series, groups: Mapping[str, Series]) -> Claim:
    """#11: groups whose 20-day correlation with USO is at or below -0.75 lead when crude falls."""
    hits: list[float] = []  # ETF minus SPY 21-day return after a scan hit, when USO fell in those 21 days
    oil_up: list[float] = []
    baseline: list[float] = []  # every 5th day of the same ETF when USO fell in the next 21 days
    later_corr: list[float] = []
    counts: dict[str, int] = {}
    first: list[date] = []
    last: list[date] = []
    h = USO_HORIZON
    for name, etf in sorted(groups.items()):
        days, (closes, oil, market) = _join(etf, uso, spy)
        if not days:
            counts[name] = 0
            continue
        first.append(days[0])
        last.append(days[-1])
        corr = s.rolling_corr(closes, oil, USO_WINDOW)
        starts = [t for t in s.episodes(s.where(corr, lambda value: value <= USO_LEVEL), base.COOLDOWN_DAYS)
                  if t + h < len(days)]
        counts[name] = len(starts)

        def relative(t: int, closes: list[float] = closes, market: list[float] = market) -> float:
            return closes[t + h] / closes[t] - market[t + h] / market[t]

        for t in starts:
            (hits if oil[t + h] < oil[t] else oil_up).append(relative(t))
            later = corr[t + h]
            if later is not None:
                later_corr.append(later)
        baseline += [relative(t) for t in s.sampled(len(days), base.DAILY_STEP)
                     if t + h < len(days) and oil[t + h] < oil[t]]
    sig, ref = s.stats(hits), s.stats(baseline)
    return Claim(
        key="uso-inverse-scan", signal=11, title="USO 20-day correlation at or below -0.75 (sector scan)",
        claim="When a catalyst points to lower crude oil, the groups most negatively correlated with USO over 20 days "
              "(e.g. SOXX, JETS) lead.",
        test=f"Pearson correlation of the last {USO_WINDOW} daily closes of each ETF and USO; first day at or below "
             f"{USO_LEVEL} ({base.COOLDOWN_DAYS}-day cooldown). The catalyst is taken as given: only hits where USO "
             f"fell over the next {h} days count, and the ETF's {h}-day return minus SPY's is compared with every "
             "5th day of the same ETFs on which USO also fell.",
        rule="supported if, when USO falls, scan hits beat SPY by more than the baseline on mean AND hit rate; "
             "contradicted if neither; else mixed.",
        rows=(("scan hits per ETF", ", ".join(f"{name} {count}" for name, count in counts.items())),
              describe(f"scan hit, USO fell: ETF minus SPY, {h} days", sig),
              describe(f"every 5th day, USO fell: ETF minus SPY, {h} days", ref),
              describe(f"scan hit, USO rose: ETF minus SPY, {h} days", s.stats(oil_up)),
              ("correlation with USO 21 days later (next window, out of sample)",
               "no value" if not later_corr else f"mean {statistics.fmean(later_corr):+.2f}, below 0 in "
               f"{share(sum(1 for value in later_corr if value < 0.0) / len(later_corr))} of {len(later_corr)}")),
        verdict=base.bounce_verdict(sig, ref), span=span([min(first), max(last)] if first else []),
        events=len(hits), p_value=s.permutation_p(hits, baseline, upper=True))


def kweb_dollar_reversal(kweb: g.Ohlc, dxy: g.Ohlc) -> Claim:
    """#12: KWEB reverses up from a fresh low while the stretched dollar prints a red bar: a bounce setup."""
    common = set(kweb.days) & set(dxy.days)
    china, dollar = g.restrict(kweb, common), g.restrict(dxy, common)
    closes = china.close
    reversal = g.reversal_lows(china, KWEB_LOOKBACK)
    stall = g.stalls_after_stretch(dollar.close, DXY_WINDOW)
    starts = s.episodes([a and b for a, b in zip(reversal, stall, strict=True)], KWEB_COOLDOWN)
    alone = s.episodes(reversal, KWEB_COOLDOWN)
    every = s.sampled(len(closes), base.DAILY_STEP)
    corr = [value for value in s.rolling_corr(closes, dollar.close, CORR_CONTEXT_WINDOW) if value is not None]
    sig, ref = s.stats(s.forward(closes, starts, KWEB_HORIZON)), s.stats(s.forward(closes, every, KWEB_HORIZON))
    rows = [("60-day KWEB vs dollar correlation below 0",
             "no value" if not corr else f"{share(sum(1 for value in corr if value < 0.0) / len(corr))} of "
             f"{len(corr)} days")]
    for horizon in (5, KWEB_HORIZON, 21):
        rows += [describe(f"signal, {horizon}-day return", s.stats(s.forward(closes, starts, horizon))),
                 describe(f"reversal without the dollar test, {horizon}-day return",
                          s.stats(s.forward(closes, alone, horizon))),
                 describe(f"baseline, {horizon}-day return", s.stats(s.forward(closes, every, horizon)))]
    return Claim(
        key="kweb-dollar-reversal", signal=12, title="KWEB bullish reversal while the dollar stalls",
        claim="With the dollar stretched higher and printing a red bar as China equities print a fresh low and a daily "
              "bullish reversal, KWEB bounces.",
        test=f"KWEB low under the previous {KWEB_LOOKBACK} lows, close above open and above the prior close, on a day "
             f"the US Dollar Index (DX-Y.NYB) closes down after closing above its {DXY_WINDOW}-day average "
             f"({KWEB_COOLDOWN}-day cooldown); KWEB 5-, 10- and 21-day forward returns vs every 5th day and vs the "
             "reversal alone.",
        rule=f"bounce supported if the {KWEB_HORIZON}-day forward mean AND hit rate beat the baseline; contradicted if "
             "neither; else mixed.",
        rows=tuple(rows), verdict=base.bounce_verdict(sig, ref), span=span(china.days), events=len(starts),
        p_value=base.forward_p(closes, starts, KWEB_HORIZON, upper=True))


def _case_2021(week_days: Sequence[date], logs: Sequence[float], commodities: Sequence[float]) -> tuple[str, str]:
    """Silva's 2012-2021 line: the support line of the weekly log ratio in that span, its first weekly close
    below the line after the span, and DBC / S&P 500 over the next 52 weeks."""
    inside = [t for t, day in enumerate(week_days) if CASE_START <= day <= CASE_END]
    if len(inside) < 2:
        return "2012-2021 support line", "no data"
    intercept, slope = g.support_line([logs[t] for t in inside])
    start = inside[0]
    broke = next((t for t in range(inside[-1] + 1, len(logs)) if logs[t] < intercept + slope * (t - start)), None)
    if broke is None:
        return "2012-2021 support line", "not broken"
    after = s.forward(commodities, [broke], 52)
    return ("2012-2021 support line: first weekly close below it",
            f"{week_days[broke].isoformat()}; DBC / S&P 500 next 52 weeks {pct(after[0] if after else None)}")


def spx_commodity_break(spx: Series, dbc: Series) -> Claim:
    """#13: the S&P 500 / commodity ratio closing below its rising support line favors commodities."""
    days, (equities, commodity) = _join(spx, dbc)
    week_days, week_eq = s.weekly_last(days, equities)
    _, week_cm = s.weekly_last(days, commodity)
    logs = [math.log(eq / cm) for eq, cm in zip(week_eq, week_cm, strict=True)]
    commodities = [cm / eq for eq, cm in zip(week_eq, week_cm, strict=True)]  # rises when commodities lead
    starts = s.episodes(g.support_breaks(logs, SUPPORT_WEEKS), BREAK_COOLDOWN_WEEKS)
    every = s.sampled(len(commodities), 1)
    sig, ref = s.stats(s.forward(commodities, starts, 52)), s.stats(s.forward(commodities, every, 52))
    return Claim(
        key="spx-crb-break", signal=13, title="S&P 500 / commodities ratio below its rising support line",
        claim="The $SPX:$CRB ratio breaking below its 2012-2021 uptrend line signals commodities outperforming equities.",
        test=f"Weekly ^GSPC / DBC (DBC is the free proxy for the CRB index; it starts in 2006). Support line: least-"
             f"squares slope of the last {SUPPORT_WEEKS} weekly log ratios, shifted down to the lowest one; first "
             f"weekly close below a rising line ({BREAK_COOLDOWN_WEEKS}-week cooldown); DBC / S&P 500 13- and 52-week "
             "forward change vs every week. The retest from below is not required.",
        rule="supported if the 52-week DBC / S&P 500 change after a break beats every week on mean AND hit rate; "
             "contradicted if neither; else mixed.",
        rows=(describe("break, DBC / S&P 500 next 13 weeks", s.stats(s.forward(commodities, starts, 13))),
              describe("every week, DBC / S&P 500 next 13 weeks", s.stats(s.forward(commodities, every, 13))),
              describe("break, DBC / S&P 500 next 52 weeks", sig),
              describe("every week, DBC / S&P 500 next 52 weeks", ref),
              _case_2021(week_days, logs, commodities)),
        verdict=base.bounce_verdict(sig, ref), span=span(week_days), events=len(starts),
        p_value=base.forward_p(commodities, starts, 52, upper=True))


def _naaim_starts(naaim: Series, days: Sequence[date], test: Callable[[float], bool]) -> list[int]:
    """First survey week of each run that passes ``test`` (NAAIM_COOLDOWN_WEEKS cooldown), as the index of the
    first trading day after the survey date (the reading is published after that day's close)."""
    weeks = sorted(naaim)
    found: list[int] = []
    for t in s.episodes([test(naaim[week]) for week in weeks], NAAIM_COOLDOWN_WEEKS):
        index = bisect.bisect_right(days, weeks[t])
        if index < len(days):
            found.append(index)
    return found


def naaim_bands(naaim: Series, spy: Series) -> list[Claim]:
    """#21: NAAIM exposure above 100 warns of a pullback; below 50 marks a place to look for bottoms."""
    weeks = sorted(naaim)
    days, closes = base.series({day: value for day, value in spy.items() if weeks and day >= weeks[0]})
    high = _naaim_starts(naaim, days, lambda value: value > NAAIM_HIGH)
    low = _naaim_starts(naaim, days, lambda value: value < NAAIM_LOW)
    every = s.sampled(len(closes), base.DAILY_STEP)
    readings = (("survey weeks", f"{len(weeks)} ({span(weeks)})"),
                ("weeks above 100 / below 50", (f"{sum(1 for w in weeks if naaim[w] > NAAIM_HIGH)} / "
                                                f"{sum(1 for w in weeks if naaim[w] < NAAIM_LOW)}")),
                ("latest reading", f"{naaim[weeks[-1]]:.2f} on {weeks[-1].isoformat()}" if weeks else "no data"))
    sig63, ref63 = s.stats(s.forward(closes, high, 63)), s.stats(s.forward(closes, every, 63))
    sig_dd, ref_dd = (s.stats(s.forward_drawdown(closes, group, 63)) for group in (high, every))
    sig21, ref21 = s.stats(s.forward(closes, low, 21)), s.stats(s.forward(closes, every, 21))
    test = (f"weekly NAAIM Exposure Index; first trading day after the first survey week {{}} "
            f"({NAAIM_COOLDOWN_WEEKS}-week cooldown); SPY forward returns vs every 5th day since the first survey.")
    return [
        Claim(key="naaim-above-100", signal=21, title="NAAIM exposure above 100 (crowded long)",
              claim="Managers above 100% exposure are in full bull mode: exercise caution for pullbacks and sell-offs.",
              test=test.format("above 100"),
              rule="warning supported if the 63-day forward mean is lower AND the 63-day drawdown deeper than the "
                   "baseline; contradicted if neither; else mixed.",
              rows=readings + (describe("above 100, 21-day return", s.stats(s.forward(closes, high, 21))),
                               describe("above 100, 63-day return", sig63),
                               describe("baseline, 63-day return", ref63),
                               describe("above 100, 63-day drawdown", sig_dd),
                               describe("baseline, 63-day drawdown", ref_dd)),
              verdict=base.warning_verdict(sig63, ref63, sig_dd, ref_dd), span=span(days), events=len(high),
              p_value=base.forward_p(closes, high, 63, upper=False)),
        Claim(key="naaim-below-50", signal=21, title="NAAIM exposure below 50 (under-invested)",
              claim="Managers below 50% exposure are fearful: time to look for bullish bottoms.",
              test=test.format("below 50"),
              rule="bounce supported if the 21-day forward mean AND hit rate beat the baseline; contradicted if "
                   "neither; else mixed.",
              rows=readings + (describe("below 50, 21-day return", sig21),
                               describe("baseline, 21-day return", ref21),
                               describe("below 50, 63-day return", s.stats(s.forward(closes, low, 63))),
                               describe("baseline, 63-day return", ref63)),
              verdict=base.bounce_verdict(sig21, ref21), span=span(days), events=len(low),
              p_value=base.forward_p(closes, low, 21, upper=True)),
    ]


def _one_at_a_time(bars: g.Ohlc, found: Sequence[int]) -> tuple[list[int], list[g.Trade]]:
    """The setups taken when a setup on or before the exit bar of the open trade is skipped, and their
    filled trades (a setup without a fill does not block the next one)."""
    taken: list[int] = []
    filled: list[g.Trade] = []
    busy_until = -1
    for t in found:
        if t <= busy_until:
            continue
        taken.append(t)
        trade = g.buy_stop_trade(bars, t)
        if trade is not None:
            filled.append(trade)
            busy_until = trade.exit_bar
    return taken, filled


def holy_grail(etfs: Mapping[str, g.Ohlc]) -> Claim:
    """#31: Holy Grail (ADX above 30 and rising, pullback to the 20-day EMA, buy-stop above the setup high)."""
    trades: list[g.Trade] = []
    pool: list[float | None] = []  # the trade of every eligible bar used as a random setup (None: no fill)
    setups_total = 0
    counts: list[str] = []
    first: list[date] = []
    last: list[date] = []
    warmup = max(g.SWING_BARS, 2 * g.ADX_PERIOD + g.ADX_RISE_BARS)
    for name, bars in sorted(etfs.items()):
        found = g.holy_grail_setups(bars)
        taken, filled = _one_at_a_time(bars, found)
        trades += filled
        setups_total += len(taken)
        counts.append(f"{name} {len(found)}/{len(taken)}/{len(filled)}")
        pool += [None if (trade := g.buy_stop_trade(bars, t)) is None else trade.ret
                 for t in range(warmup, len(bars.close))]
        if bars.days:
            first.append(bars.days[0])
            last.append(bars.days[-1])
    returns = [trade.ret for trade in trades]
    every = [value for value in (pool[t] for t in s.sampled(len(pool), base.DAILY_STEP)) if value is not None]
    sig, ref = s.stats(returns), s.stats(every)
    exits = Counter(trade.reason for trade in trades)

    def drawn(index: list[int]) -> list[float]:
        found = [value for value in (pool[i] for i in index) if value is not None]
        return found or [0.0]  # a draw without a fill counts as a flat trade

    p_value = None if not returns else s.random_p(drawn, len(pool), setups_total, statistics.fmean(returns), True)
    return Claim(
        key="holy-grail", signal=31, title="Holy Grail: ADX above 30 + 20-day EMA pullback, buy-stop entry",
        claim="With the 14-day ADX above 30 and rising, a pullback to the 20-day EMA is bought with a buy-stop above "
              "the touch bar; stop at the swing low, exit at the recent swing high.",
        test=f"SPY, QQQ and the sector SPDRs, dividend-adjusted daily OHLC. Setup: on the prior bar ADX(14) above "
             f"{g.ADX_LEVEL:.0f} and above its value {g.ADX_RISE_BARS} bars earlier, +DI above -DI, close above the "
             f"EMA(20); the setup bar's low touches the EMA(20). Buy-stop above the setup high for {g.FILL_BARS} bars; "
             f"stop at the setup low; target the highest high of the {g.SWING_BARS} bars before; else exit at the close "
             f"{g.HOLD_BARS} bars after entry. A bar that hits stop and target counts as a stop. One trade at a time "
             "per ETF: a setup on or before the exit bar of the open trade is skipped. No costs. Baseline: the same "
             "buy-stop trade from every 5th bar.",
        rule="supported if the filled setups beat the same trade from every 5th bar on mean return AND win rate; "
             "contradicted if neither; else mixed.",
        rows=(("setups / taken (no open trade) / filled per ETF", ", ".join(counts)),
              ("exits (stop / target / time)", f"{exits['stop']} / {exits['target']} / {exits['time']}"),
              describe("Holy Grail trade return", sig), describe("same trade from every 5th bar", ref)),
        verdict=base.bounce_verdict(sig, ref), span=span([min(first), max(last)] if first else []),
        events=len(returns), p_value=p_value)
