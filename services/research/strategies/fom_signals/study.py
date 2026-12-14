"""The claim checks: each takes daily closes by date and returns a Claim with its numbers and verdict.

Verdict words are fixed: ``supported``, ``contradicted``, ``mixed`` (some measures agree, some do
not) and ``too few events`` (fewer than MIN_EVENTS signal episodes). Each verdict rule is written in
the claim's ``rule`` field. Forward results describe the underlying index only; Vertex would express
any view with a defined-risk option structure, and no check here authorizes a trade.
"""
from __future__ import annotations

import math
import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path

from ..regime_flags.data import load_bars
from . import signals as s

Series = Mapping[date, float]

MIN_EVENTS = 5
ONE_SIGMA = 0.6827  # share of a normal distribution inside one standard deviation
RULE16_MARGIN = 0.02
IVHV_LEVEL = 0.65
IVHV_WINDOW = 21
TOOTHPASTE_LEVEL = 0.05
HGX_WINDOW = 10
HGX_CLAIM_SHARE = 0.91
COOLDOWN_DAYS = 21
DAILY_STEP = 5  # baseline: every fifth trading day
SANTA_SINCE = 1970
SANTA_HIT = 0.70
SANTA_MEAN = 0.01
SANTA_WARNING_GAP = 0.01  # a warning must lower the next-year mean by more than 1 point
MA_WEEKS = 30
STRONG_EVENTS = 20  # kb-chat method answers (2026-12-14): about 20-30 independent events before "supported"
STRONG_P = 0.05


@dataclass(frozen=True, slots=True)
class Claim:
    key: str
    signal: int  # row number in concepts/signals.md
    title: str
    claim: str  # Silva's claim, as the knowledge base records it
    test: str  # what this check measures
    rule: str  # how the verdict is decided
    rows: tuple[tuple[str, str], ...]
    verdict: str
    span: str  # first and last date used
    events: int = 0  # signal episodes (or days, windows) behind the primary test
    p_value: float | None = None  # one-sided p-value of the primary test; None = descriptive only
    p_holm: float | None = None  # Holm-adjusted over all claims of one run (finalize)
    grade: str = ""  # strong / weak / not supported / descriptive (finalize)


def load_closes(path: Path, adjusted: bool) -> dict[date, float]:
    """Closes by date of a fetched file (date,close,adj_close[,source]); bad bars are dropped (rule G4)."""
    bars = load_bars(path)
    values = bars.adjusted if adjusted else bars.closes
    return dict(zip(bars.days, values, strict=True))


def pct(value: float | None) -> str:
    return "no value" if value is None else f"{value * 100:+.2f}%"


def share(value: float) -> str:
    return f"{value * 100:.1f}%"


def describe(label: str, sample: s.Stats | None) -> tuple[str, str]:
    if sample is None:
        return label, "0 events"
    return label, (f"n={sample.n}, mean {pct(sample.mean)}, median {pct(sample.median)}, "
                   f"positive {share(sample.hit)}")


def span(days: Sequence[date]) -> str:
    return f"{days[0].isoformat()} to {days[-1].isoformat()}" if days else "no data"


def series(data: Series) -> tuple[list[date], list[float]]:
    days = sorted(data)
    return days, [data[day] for day in days]


def forward_p(closes: Sequence[float], starts: Sequence[int], horizon: int, upper: bool) -> float | None:
    """Random-start p-value of the mean forward return after the signal starts."""
    values = s.forward(closes, starts, horizon)
    if not values:
        return None
    return s.random_p(lambda idx: s.forward(closes, idx, horizon), len(closes) - horizon, len(values),
                      statistics.fmean(values), upper)


def vol_p(closes: Sequence[float], starts: Sequence[int], horizon: int, periods: int) -> float | None:
    """Random-start p-value that realized volatility after the signal starts is higher."""
    values = s.forward_vol(closes, starts, horizon, periods)
    if not values:
        return None
    return s.random_p(lambda idx: s.forward_vol(closes, idx, horizon, periods), len(closes) - horizon,
                      len(values), statistics.fmean(values), upper=True)


def finalize(claims: Sequence[Claim]) -> list[Claim]:
    """Holm-adjust the p-values over all claims of one run and grade each claim.

    strong = verdict supported, at least STRONG_EVENTS events and Holm p below STRONG_P; weak = supported
    otherwise; descriptive = no test; not supported = every other verdict."""
    adjusted = s.holm([claim.p_value for claim in claims])
    out: list[Claim] = []
    for claim, p_holm in zip(claims, adjusted, strict=True):
        if claim.p_value is None:
            grade = "descriptive"
        elif claim.verdict != "supported":
            grade = "not supported"
        elif claim.events >= STRONG_EVENTS and p_holm is not None and p_holm < STRONG_P:
            grade = "strong"
        else:
            grade = "weak"
        out.append(replace(claim, p_holm=p_holm, grade=grade))
    return out


def p_text(value: float | None) -> str:
    return "no test" if value is None else f"{value:.3f}"


def rule_of_16(spx: Series, vix: Series) -> Claim:
    """#3: Silva says the VIX Rule of 16 (daily move = VIX / 16) prices risk too wide."""
    days, closes, vix_closes = s.align(spx, vix)
    inside = total = 0
    for t in range(1, len(days)):
        move = abs(closes[t] / closes[t - 1] - 1.0)
        inside += move <= vix_closes[t - 1] / 16.0 / 100.0
        total += 1
    found = inside / total if total else 0.0
    verdict = "too few events" if total == 0 else band_verdict(found)
    return Claim(
        key="rule-of-16", signal=3, title="VIX Rule of 16 vs realized daily move",
        claim="The Rule of 16 ignores current conditions and prices daily risk too wide; use the options-implied move.",
        test="Share of S&P 500 days whose close-to-close move stayed inside the prior close's VIX / 16.",
        rule=f"supported if the share is above {share(ONE_SIGMA + RULE16_MARGIN)} (a one-sigma band holds "
             f"{share(ONE_SIGMA)}), contradicted if below {share(ONE_SIGMA - RULE16_MARGIN)}, else mixed.",
        rows=(("days tested", str(total)), ("inside VIX / 16", share(found))), verdict=verdict, span=span(days),
        events=total, p_value=s.proportion_p(found, ONE_SIGMA, total))


def both(first: bool, second: bool) -> str:
    """Two tests of one claim: both pass = supported, both fail = contradicted, else mixed."""
    if first and second:
        return "supported"
    return "contradicted" if not first and not second else "mixed"


def band_verdict(found: float) -> str:
    """Rule of 16: a share above the one-sigma band (with margin) means the band is too wide."""
    if found > ONE_SIGMA + RULE16_MARGIN:
        return "supported"
    return "contradicted" if found < ONE_SIGMA - RULE16_MARGIN else "mixed"


def warning_verdict(signal_return: s.Stats | None, base_return: s.Stats | None,
                    signal_drawdown: s.Stats | None, base_drawdown: s.Stats | None) -> str:
    """A warning signal is supported when later returns are lower and later drawdowns are deeper."""
    if signal_return is None or base_return is None or signal_drawdown is None or base_drawdown is None \
            or signal_return.n < MIN_EVENTS:
        return "too few events"
    return both(signal_return.mean < base_return.mean, signal_drawdown.mean < base_drawdown.mean)


def bounce_verdict(signal_return: s.Stats | None, base_return: s.Stats | None) -> str:
    """A bounce signal is supported when later returns are higher on mean and on hit rate."""
    if signal_return is None or base_return is None or signal_return.n < MIN_EVENTS:
        return "too few events"
    return both(signal_return.mean > base_return.mean, signal_return.hit > base_return.hit)


def cross_verdict(up: s.Stats | None, down: s.Stats | None, base: s.Stats | None) -> str:
    """Up-crosses beat both down-crosses and the baseline = supported; trail both = contradicted."""
    if up is None or down is None or base is None or min(up.n, down.n) < MIN_EVENTS:
        return "too few events"
    return both(up.mean > down.mean, up.mean > base.mean)


def iv_hv_discount(qqq: Series, vxn: Series) -> Claim:
    """#5: QQQ implied over realized volatility below 0.65 is a complacency warning."""
    days, closes, implied = s.align(qqq, vxn)
    realized = s.realized_vol(closes, IVHV_WINDOW)
    ratios = [None if rv is None or rv == 0.0 else iv / rv for iv, rv in zip(implied, realized, strict=True)]
    starts = s.episodes(s.where(ratios, lambda value: value < IVHV_LEVEL), COOLDOWN_DAYS)
    base = s.sampled(len(closes), DAILY_STEP)
    sig63, base63 = s.stats(s.forward(closes, starts, 63)), s.stats(s.forward(closes, base, 63))
    sig_dd, base_dd = s.stats(s.forward_drawdown(closes, starts, 63)), s.stats(s.forward_drawdown(closes, base, 63))
    return Claim(
        key="qqq-iv-hv", signal=5, title="QQQ implied / realized volatility below 0.65",
        claim="Options price QQQ risk below what is realized (ratio < 0.65): an 'eye of the storm' complacency warning.",
        test=f"VXN over QQQ {IVHV_WINDOW}-day realized volatility; first day below {IVHV_LEVEL} "
             f"({COOLDOWN_DAYS}-day cooldown); QQQ 21- and 63-day forward return and 63-day drawdown vs every 5th day.",
        rule="warning supported if the 63-day forward mean is lower AND the 63-day drawdown is deeper than the "
             "baseline; contradicted if neither; else mixed.",
        rows=(describe("signal, 21-day return", s.stats(s.forward(closes, starts, 21))),
              describe("baseline, 21-day return", s.stats(s.forward(closes, base, 21))),
              describe("signal, 63-day return", sig63), describe("baseline, 63-day return", base63),
              describe("signal, 63-day drawdown", sig_dd), describe("baseline, 63-day drawdown", base_dd)),
        verdict=warning_verdict(sig63, base63, sig_dd, base_dd), span=span(days),
        events=len(starts), p_value=forward_p(closes, starts, 63, upper=False))


def term_inversion(spy: Series, vix: Series, vix3m: Series) -> Claim:
    """#6: VIX above VIX3M (backwardation) marks a washout and a tactical bounce."""
    spy_days, spy_closes, near, far = _join3(spy, vix, vix3m)
    flags = [n / f > 1.0 for n, f in zip(near, far, strict=True)]
    starts = s.episodes(flags, COOLDOWN_DAYS)
    base = s.sampled(len(spy_closes), DAILY_STEP)
    sig21, base21 = s.stats(s.forward(spy_closes, starts, 21)), s.stats(s.forward(spy_closes, base, 21))
    return Claim(
        key="vix-term-inversion", signal=6, title="VIX / VIX3M above 1 (term-structure inversion)",
        claim="Near-term fear above three-month fear marks a washout; with weak positioning it is a tactical bounce alert.",
        test=f"First day VIX closes above VIX3M ({COOLDOWN_DAYS}-day cooldown); SPY 5-, 21- and 63-day forward "
             "returns vs every 5th day.",
        rule="bounce supported if the 21-day forward mean AND hit rate beat the baseline; contradicted if neither; "
             "else mixed.",
        rows=(describe("signal, 5-day return", s.stats(s.forward(spy_closes, starts, 5))),
              describe("baseline, 5-day return", s.stats(s.forward(spy_closes, base, 5))),
              describe("signal, 21-day return", sig21), describe("baseline, 21-day return", base21),
              describe("signal, 63-day return", s.stats(s.forward(spy_closes, starts, 63))),
              describe("baseline, 63-day return", s.stats(s.forward(spy_closes, base, 63)))),
        verdict=bounce_verdict(sig21, base21), span=span(spy_days),
        events=len(starts), p_value=forward_p(spy_closes, starts, 21, upper=True))


def _join3(a: Series, b: Series, c: Series) -> tuple[list[date], list[float], list[float], list[float]]:
    days = sorted(set(a) & set(b) & set(c))
    return days, [a[d] for d in days], [b[d] for d in days], [c[d] for d in days]


def btc_gold_roc(btc: Series, gold: Series) -> Claim:
    """#7: weekly BTC / gold ROC(4) crossing 0: up = entry, down = exit."""
    days, btc_closes, gold_closes = s.align(btc, gold)
    week_days, week_ratio = s.weekly_last(days, s.ratio(btc_closes, gold_closes))
    _, week_btc = s.weekly_last(days, btc_closes)
    roc = s.pct_change(week_ratio, 4)
    found = s.crosses(roc, 0.0)
    ups = [t for t, direction in found if direction > 0]
    downs = [t for t, direction in found if direction < 0]
    base = s.sampled(len(week_btc), 1)
    up12, down12, base12 = (s.stats(s.forward(week_btc, group, 12)) for group in (ups, downs, base))
    return Claim(
        key="btc-gold-roc4", signal=7, title="Bitcoin / gold weekly ROC(4) zero-cross",
        claim="A weekly close with the BTC/gold ROC(4) crossing above 0 is an entry; crossing below 0 is an exit.",
        test="Weekly BTC-USD / gold-futures ratio, 4-week rate of change crossing 0; BTC 4- and 12-week forward "
             "returns after up-crosses, down-crosses and every week.",
        rule="supported if the 12-week mean after up-crosses beats both down-crosses and the baseline; "
             "contradicted if it trails both; else mixed.",
        rows=(describe("up-cross, 4-week return", s.stats(s.forward(week_btc, ups, 4))),
              describe("down-cross, 4-week return", s.stats(s.forward(week_btc, downs, 4))),
              describe("every week, 4-week return", s.stats(s.forward(week_btc, base, 4))),
              describe("up-cross, 12-week return", up12), describe("down-cross, 12-week return", down12),
              describe("every week, 12-week return", base12)),
        verdict=cross_verdict(up12, down12, base12), span=span(week_days),
        events=len(ups), p_value=forward_p(week_btc, ups, 12, upper=True))


def toothpaste(xlp: Series, spy: Series) -> Claim:
    """#8: XLP / SPY 12-month change above +5% is a defensive-rotation warning."""
    days, staples, market = s.align(xlp, spy)
    change = s.pct_change(s.ratio(staples, market), s.TRADING_DAYS)
    starts = s.episodes(s.where(change, lambda value: value > TOOTHPASTE_LEVEL), 63)
    base = s.sampled(len(market), DAILY_STEP)
    sig252, base252 = s.stats(s.forward(market, starts, 252)), s.stats(s.forward(market, base, 252))
    sig_dd, base_dd = (s.stats(s.forward_drawdown(market, group, 252)) for group in (starts, base))
    return Claim(
        key="toothpaste", signal=8, title="Staples vs S&P 500 12-month change above +5% ('Toothpaste')",
        claim="Staples beating the S&P 500 by more than 5% over 12 months is a macro warning zone.",
        test="12-month change of XLP / SPY (adjusted closes); first day above +5% (63-day cooldown); SPY 63-, 126- "
             "and 252-day forward return and 252-day drawdown vs every 5th day.",
        rule="warning supported if the 252-day forward mean is lower AND the 252-day drawdown deeper than the "
             "baseline; contradicted if neither; else mixed.",
        rows=(describe("signal, 63-day return", s.stats(s.forward(market, starts, 63))),
              describe("baseline, 63-day return", s.stats(s.forward(market, base, 63))),
              describe("signal, 126-day return", s.stats(s.forward(market, starts, 126))),
              describe("baseline, 126-day return", s.stats(s.forward(market, base, 126))),
              describe("signal, 252-day return", sig252), describe("baseline, 252-day return", base252),
              describe("signal, 252-day drawdown", sig_dd), describe("baseline, 252-day drawdown", base_dd)),
        verdict=warning_verdict(sig252, base252, sig_dd, base_dd), span=span(days),
        events=len(starts), p_value=forward_p(market, starts, 252, upper=False))


def housing_correlation(spx: Series, hgx: Series, since: date) -> Claim:
    """#9: weekly S&P 500 vs housing 10-week correlation; above 0 in 91% of weeks, below 0 warns of volatility."""
    days, spx_closes, hgx_closes = s.align(spx, hgx)
    week_days, week_spx = s.weekly_last(days, spx_closes)
    _, week_hgx = s.weekly_last(days, hgx_closes)
    corr = s.rolling_corr(week_spx, week_hgx, HGX_WINDOW)
    measured = [value for day, value in zip(week_days, corr, strict=True) if day >= since and value is not None]
    positive = sum(1 for value in measured if value > 0.0) / len(measured) if measured else 0.0
    starts = [t for t, direction in s.crosses(corr, 0.0) if direction < 0]
    base = s.sampled(len(week_spx), 1)
    sig_vol, base_vol = (s.stats(s.forward_vol(week_spx, group, 8, 52)) for group in (starts, base))
    if sig_vol is None or base_vol is None or sig_vol.n < MIN_EVENTS:
        verdict = "too few events"
    else:
        verdict = both(abs(positive - HGX_CLAIM_SHARE) <= 0.05, sig_vol.mean > base_vol.mean)
    return Claim(
        key="spx-hgx-correlation", signal=9, title="S&P 500 vs housing index 10-week correlation",
        claim=f"The 10-week correlation sits above 0 in {share(HGX_CLAIM_SHARE)} of weeks (2007 on); a drop below 0 "
              "is a volatility warning.",
        test=f"Pearson correlation of the last {HGX_WINDOW} weekly closes of ^GSPC and ^HGX; share of weeks above 0 "
             f"since {since.isoformat()}; S&P 500 realized volatility of the next 8 weeks after each cross below 0 "
             "vs every week.",
        rule="supported if the share is within 5 points of 91% AND volatility after a cross below 0 is higher than "
             "the baseline; contradicted if both fail; else mixed.",
        rows=(("weeks above 0", f"{share(positive)} of {len(measured)}"),
              describe_vol("8-week realized volatility after a cross below 0", sig_vol),
              describe_vol("8-week realized volatility, every week", base_vol)),
        verdict=verdict, span=span(week_days), events=len(starts), p_value=vol_p(week_spx, starts, 8, 52))


def describe_vol(label: str, sample: s.Stats | None) -> tuple[str, str]:
    if sample is None:
        return label, "0 events"
    return label, f"n={sample.n}, mean {sample.mean:.1f}%, median {sample.median:.1f}% (annualized)"


def _santa(spx: Series, last_year: int) -> tuple[list[date], dict[int, float], list[float], list[float]]:
    """Santa window returns by year, and the return from each window's last close to the next Dec 31
    after a positive and after a negative window (the window's January days count once)."""
    days, closes = series(spx)
    bounds = {year: s.santa_bounds(days, year) for year in range(SANTA_SINCE, last_year + 1)}
    complete = {year: pair for year, pair in bounds.items() if pair is not None}
    found = {year: closes[end] / closes[start] - 1.0 for year, (start, end) in complete.items()}
    after_hit: list[float] = []
    after_miss: list[float] = []
    for year, (_, end) in complete.items():
        nxt = s.calendar_return(days, closes, days[end], date(year + 1, 12, 31))
        if nxt is not None:
            (after_hit if found[year] > 0.0 else after_miss).append(nxt)
    return days, found, after_hit, after_miss


def santa_rally(spx: Series, last_year: int) -> Claim:
    """#23: Santa Claus rally positive in 41 of 56 windows since 1970, mean above 1%."""
    days, found, _, _ = _santa(spx, last_year)
    window_stats = s.stats(list(found.values()))
    if window_stats is None or window_stats.n < MIN_EVENTS:
        verdict = "too few events"
    else:
        verdict = both(window_stats.hit >= SANTA_HIT, window_stats.mean > SANTA_MEAN)
    return Claim(
        key="santa-claus-rally", signal=23, title="Santa Claus rally (last 5 December + first 2 January sessions)",
        claim="Positive in 41 of 56 windows since 1970 with a mean above 1%.",
        test=f"^GSPC return over each Hirsch window, {SANTA_SINCE} on.",
        rule=f"supported if at least {share(SANTA_HIT)} of windows are positive AND the mean is above "
             f"{pct(SANTA_MEAN)}; contradicted if both fail; else mixed.",
        rows=(describe("window return", window_stats),
              ("negative windows", ", ".join(str(year) for year, value in found.items() if value <= 0.0) or "none")),
        verdict=verdict, span=span(days), events=len(found), p_value=s.mean_p(list(found.values())))


def santa_warning(spx: Series, last_year: int) -> Claim:
    """#23: a missing Santa Claus rally is a warning light for the next year."""
    days, _, after_hit, after_miss = _santa(spx, last_year)
    hit_stats, miss_stats = s.stats(after_hit), s.stats(after_miss)
    if hit_stats is None or miss_stats is None or miss_stats.n < MIN_EVENTS:
        verdict = "too few events"
    else:
        verdict = both(miss_stats.mean < hit_stats.mean - SANTA_WARNING_GAP, miss_stats.hit < hit_stats.hit)
    return Claim(
        key="santa-claus-warning", signal=23, title="Missing Santa Claus rally as a warning",
        claim="A missing Santa Claus rally is a warning light, not a crystal ball.",
        test="^GSPC return from each window's last close to the next Dec 31, after a negative vs a positive window.",
        rule=f"supported if the mean after a negative window is more than {pct(SANTA_WARNING_GAP)} below the mean "
             "after a positive one AND its hit rate is lower; contradicted if neither; else mixed.",
        rows=(describe("next year after a positive window", hit_stats),
              describe("next year after a negative window", miss_stats)),
        verdict=verdict, span=span(days), events=len(after_miss),
        p_value=s.permutation_p(after_miss, after_miss + after_hit, upper=False))


def post_midterm(spx: Series, first_year: int, last_year: int) -> Claim:
    """#24: Sep 30 of a midterm year to Jun 30 of the next year is a bullish seasonal tailwind."""
    days, closes = series(spx)
    midterm: list[float] = []
    other: list[float] = []
    for year in range(first_year, last_year + 1):
        value = s.calendar_return(days, closes, date(year, 9, 30), date(year + 1, 6, 30))
        if value is not None:
            (midterm if year % 4 == 2 else other).append(value)
    mid_stats, other_stats = s.stats(midterm), s.stats(other)
    verdict = bounce_verdict(mid_stats, other_stats)
    current_year = last_year if last_year % 4 == 2 else last_year - (last_year - 2) % 4
    current = s.calendar_return(days, closes, date(current_year, 9, 30), days[-1]) if days else None
    return Claim(
        key="post-midterm", signal=24, title="Post-midterm window (Sep 30 to Jun 30)",
        claim="Sep 30 of a US midterm year to Jun 30 of the next year is a bullish seasonal tailwind.",
        test=f"^GSPC return over each Sep 30 to Jun 30 window, {first_year} on; midterm years vs all other years.",
        rule="supported if the midterm windows beat the other windows on mean AND hit rate; contradicted if neither; "
             "else mixed.",
        rows=(describe("midterm windows", mid_stats), describe("other years", other_stats),
              (f"{current_year} window so far (to {days[-1].isoformat() if days else 'no data'})", pct(current))),
        verdict=verdict, span=span(days), events=len(midterm), p_value=s.permutation_p(midterm, midterm + other, True))


def three_corrections(ndx: Series) -> Claim:
    """#25: years with three or more 10% Nasdaq-100 corrections had very different next years."""
    days, closes = series(ndx)
    counts = s.corrections_by_year(days, closes, 0.10)
    years = sorted(year for year, count in counts.items() if count >= 3)
    rows: list[tuple[str, str]] = []
    next_years: list[float] = []
    for year in years:
        nxt = s.calendar_return(days, closes, date(year, 12, 31), date(year + 1, 12, 31))
        rows.append((f"{year} ({counts[year]} corrections)", f"next year {pct(nxt)}"))
        if nxt is not None:
            next_years.append(nxt)
    return Claim(
        key="ndx-three-corrections", signal=25, title="Nasdaq-100: three or more 10% corrections in one year",
        claim="Prior cases (1995, 1999, 2000, 2018) split into big rallies and big tops: the outcome is bimodal.",
        test="^NDX 10% zigzag tops (a 10% rise between two tops) counted by the year the fall is confirmed; next "
             "calendar-year return.",
        rule="descriptive: lists every such year; the verdict is 'mixed' when next-year returns include both a gain "
             "above 20% and a loss, 'too few events' under 3 years, else 'contradicted'.",
        rows=tuple(rows) or (("years found", "none"),),
        verdict=_bimodal(next_years, len(years)), span=span(days), events=len(years))


def _bimodal(next_years: Sequence[float], n_years: int) -> str:
    if n_years < 3:
        return "too few events"
    big_gain = any(value > 0.20 for value in next_years)
    loss = any(value < 0.0 for value in next_years)
    return "mixed" if big_gain and loss else "contradicted"


def thirty_week(spy: Series) -> Claim:
    """#28: price above a rising 30-week moving average keeps a bullish swing bias."""
    days, closes = series(spy)
    week_days, week = s.weekly_last(days, closes)
    ma = [None if t < MA_WEEKS - 1 else math.fsum(week[t - MA_WEEKS + 1 : t + 1]) / MA_WEEKS
          for t in range(len(week))]
    above: list[int] = []
    below: list[int] = []
    for t in range(4, len(week)):
        now, before = ma[t], ma[t - 4]
        if now is not None and before is not None:
            (above if week[t] > now > before else below).append(t)
    up13, down13 = s.stats(s.forward(week, above, 13)), s.stats(s.forward(week, below, 13))
    return Claim(
        key="thirty-week-ma", signal=28, title="Above a rising 30-week moving average",
        claim="Higher highs and lows above the 30-week moving average keep a bullish swing bias.",
        test="SPY weekly close above its 30-week simple average while the average is higher than 4 weeks earlier; "
             "13-week forward return vs all other weeks.",
        rule="supported if those weeks beat the other weeks on mean AND hit rate; contradicted if neither; else mixed.",
        rows=(describe("above rising 30-week, 4-week return", s.stats(s.forward(week, above, 4))),
              describe("other weeks, 4-week return", s.stats(s.forward(week, below, 4))),
              describe("above rising 30-week, 13-week return", up13),
              describe("other weeks, 13-week return", down13)),
        verdict=bounce_verdict(up13, down13), span=span(week_days), events=len(above),
        p_value=s.permutation_p(s.forward(week, above, 13), s.forward(week, above + below, 13), True))


def render(claims: Sequence[Claim]) -> str:
    """Markdown: one summary table, then one section per claim."""
    lines = ["| # | Signal | Direction | Events | p (random) | p (Holm) | Evidence | Data span |",
             "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    lines += [f"| {c.signal} | {c.title} | {c.verdict} | {c.events} | {p_text(c.p_value)} | {p_text(c.p_holm)} | "
              f"{c.grade} | {c.span} |" for c in claims]
    for c in claims:
        lines += ["", f"### #{c.signal} {c.title}", "", f"- Claim (Silva): {c.claim}", f"- Test: {c.test}",
                  f"- Verdict rule: {c.rule}", (f"- Verdict: **{c.verdict}**; evidence grade: **{c.grade}** "
                   f"(events {c.events}, p {p_text(c.p_value)}, Holm p {p_text(c.p_holm)})"), "", "| Measure | Result |",
                  "| --- | --- |"]
        lines += [f"| {label} | {value} |" for label, value in c.rows]
    return "\n".join(lines) + "\n"
