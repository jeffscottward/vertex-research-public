import { realizedVol } from "@darkfactory/academy";
import {
  MARKET_READOUT_GRADES_AS_OF,
  type MarketReadoutsGetOutput,
  NDX_CORRECTION_ALERT_COUNT,
  NDX_CORRECTION_REVERSAL,
  type NdxCorrection,
  type NdxCorrectionsReadout,
  type PostMidtermReadout,
  QQQ_IV_HV_THRESHOLD,
  QQQ_IV_HV_WINDOW,
  type QqqIvHvReadout,
  type SantaClausReadout,
  SPY_SLOPE_FLAT,
  SPY_SLOPE_SMA_DAYS,
  type SpyGammaFlip,
  type SpyTrendReadout,
} from "./contracts/market-readouts.ts";

import { simpleMovingAverage } from "./market-regime-rules.ts";
import {
  isNyseTradingDay,
  isoDayOf,
  previousNyseTradingDay,
  utcDay,
  utcDayOfIso,
} from "./nyse-calendar.ts";

// Pure rules of the /markets seasonal and volatility readouts (marketReadouts.get). Inputs are
// stored daily closes, oldest first; `today` is the New York date. Rules and evidence grades:
// docs/vertex-rebuild/designs/markets-readouts/design.md. Research only: no order path.

/** Daily closes of one stored series, oldest first (dates are ISO days). */
export type DailyCloses = Readonly<{
  dates: readonly string[];
  close: readonly number[];
}>;

/** Last five December sessions and the first two January sessions (Yale Hirsch). */
const SANTA_DECEMBER_DAYS = 5;
const SANTA_JANUARY_DAYS = 2;

/** The newest close is older than the previous NYSE session before `today`. */
export const isStale = (asOf: string | null, today: string): boolean =>
  asOf === null || asOf < previousNyseTradingDay(utcDayOfIso(today));

/** #5: VXN over QQQ 21-day realized volatility on the newest date both have a close. */
export const qqqIvHvReadout = (
  vxn: DailyCloses | null,
  qqq: DailyCloses | null,
  today: string
): QqqIvHvReadout => {
  const unavailable = (
    why: string,
    dataDate: string | null = null
  ): QqqIvHvReadout => ({
    asOf: dataDate,
    grade: "not_supported",
    ratio: null,
    realizedVol: null,
    reason: why,
    stale: isStale(dataDate, today),
    state: "unavailable",
    threshold: QQQ_IV_HV_THRESHOLD,
    vxn: null,
  });
  if (vxn === null || vxn.dates.length === 0)
    return unavailable("No stored VXN closes.");
  if (qqq === null || qqq.dates.length === 0)
    return unavailable("No stored QQQ closes.");
  const vxnByDate = new Map<string, number>();
  vxn.dates.forEach((date, index) => {
    vxnByDate.set(date, vxn.close[index] as number);
  });
  let last = qqq.dates.length - 1;
  while (last >= 0 && !vxnByDate.has(qqq.dates[last] as string)) last -= 1;
  if (last < 0)
    return unavailable("VXN and QQQ have no close on the same date.");
  const asOf = qqq.dates[last] as string;
  if (last < QQQ_IV_HV_WINDOW)
    return unavailable(
      `Fewer than ${QQQ_IV_HV_WINDOW + 1} QQQ closes up to ${asOf}.`,
      asOf
    );
  // Sample standard deviation of the last 21 log returns x sqrt(252), in percent (as VXN is).
  const annualized = realizedVol(qqq.close, last, QQQ_IV_HV_WINDOW);
  const realized = annualized === null ? null : annualized * 100;
  if (realized === null || realized === 0)
    return unavailable(
      `QQQ realized volatility is zero or has a non-positive close up to ${asOf}.`,
      asOf
    );
  const implied = vxnByDate.get(asOf) as number;
  const ratio = implied / realized;
  return {
    asOf,
    grade: "not_supported",
    ratio,
    realizedVol: realized,
    reason: null,
    stale: isStale(asOf, today),
    state: ratio < QQQ_IV_HV_THRESHOLD ? "below_threshold" : "at_or_above",
    threshold: QQQ_IV_HV_THRESHOLD,
    vxn: implied,
  };
};

/** NYSE sessions of one month (month 0 January), oldest first, as UTC day numbers. */
const sessionsOfMonth = (year: number, month: number): number[] => {
  const days: number[] = [];
  for (
    let day = utcDay(year, month, 1);
    day < utcDay(year, month + 1, 1);
    day += 1
  )
    if (isNyseTradingDay(day)) days.push(day);
  return days;
};

/** Window of the Santa Claus rally of December `season`, from the NYSE calendar. */
export const santaWindow = (
  season: number
): Readonly<{ anchorDate: string; firstDate: string; endDate: string }> => {
  const december = sessionsOfMonth(season, 11);
  const january = sessionsOfMonth(season + 1, 0);
  return {
    anchorDate: isoDayOf(december.at(-SANTA_DECEMBER_DAYS - 1) as number),
    endDate: isoDayOf(january[SANTA_JANUARY_DAYS - 1] as number),
    firstDate: isoDayOf(december.at(-SANTA_DECEMBER_DAYS) as number),
  };
};

/** Index of the newest close on or before `date`; -1 when there is none. */
const indexOnOrBefore = (series: DailyCloses, date: string): number => {
  let index = series.dates.length - 1;
  while (index >= 0 && (series.dates[index] as string) > date) index -= 1;
  return index;
};

/** #23: Santa Claus window of this December (last year's in January to November). */
export const santaClausReadout = (
  spy: DailyCloses | null,
  today: string
): SantaClausReadout => {
  const year = Number(today.slice(0, 4));
  const season = today.slice(5, 7) === "12" ? year : year - 1;
  const window = santaWindow(season);
  const asOf = spy === null ? null : (spy.dates.at(-1) ?? null);
  const common = {
    ...window,
    asOf,
    grade: "strong" as const,
    season,
    stale: isStale(asOf, today),
    warningGrade: "not_supported" as const,
  };
  const unavailable = (why: string): SantaClausReadout => ({
    ...common,
    reason: why,
    result: null,
    returnPct: null,
    state: "unavailable",
  });
  if (spy === null || asOf === null)
    return unavailable("No stored SPY closes.");
  if (asOf < window.firstDate)
    return {
      ...common,
      reason: null,
      result: null,
      returnPct: null,
      state: "upcoming",
    };
  const anchor = spy.dates.indexOf(window.anchorDate);
  if (anchor < 0)
    return unavailable(`No stored SPY close on ${window.anchorDate}.`);
  const anchorClose = spy.close[anchor] as number;
  if (asOf < window.endDate)
    return {
      ...common,
      reason: null,
      result: null,
      returnPct: (spy.close.at(-1) as number) / anchorClose - 1,
      state: "open",
    };
  const end = spy.dates.indexOf(window.endDate);
  if (end < 0) return unavailable(`No stored SPY close on ${window.endDate}.`);
  const returnPct = (spy.close[end] as number) / anchorClose - 1;
  return {
    ...common,
    reason: null,
    result: returnPct > 0 ? "rally" : "no_rally",
    returnPct,
    state: "closed",
  };
};

/** US midterm election years: year mod 4 = 2 (2026, 2030). */
const isMidterm = (year: number): boolean => year % 4 === 2;

/** Days a close may lie before 30 September and still anchor the window (as fom_signals.anchor). */
const MAX_ANCHOR_GAP_DAYS = 7;

/**
 * #24: Sep 30 of a midterm year to Jun 30 of the next year, both days inside. The state follows the
 * newest close (the data clock, as #23), so a lagging feed shows its own date and the stale flag.
 */
export const postMidtermReadout = (
  spy: DailyCloses | null,
  today: string
): PostMidtermReadout => {
  const asOf = spy === null ? null : (spy.dates.at(-1) ?? null);
  const clock = asOf ?? today;
  const year = Number(clock.slice(0, 4));
  const monthDay = clock.slice(5);
  let start = year;
  let active = true;
  if (isMidterm(year - 1) && monthDay <= "06-30") start = year - 1;
  else if (!isMidterm(year) || monthDay < "09-30") {
    // Not inside a window: the next 30 September of a midterm year (this year's when ahead).
    active = false;
    while (!isMidterm(start)) start += 1;
  }
  const startDate = `${start}-09-30`;
  const endDate = `${start + 1}-06-30`;
  const common = {
    asOf,
    endDate,
    grade: "weak" as const,
    stale: isStale(asOf, today),
    startDate,
  };
  if (!active)
    return {
      ...common,
      anchorDate: null,
      // The state needs no close outside a window; the reason explains the missing data date.
      reason: asOf === null ? "No stored SPY closes." : null,
      returnPct: null,
      state: "inactive",
    };
  const unavailable = (why: string): PostMidtermReadout => ({
    ...common,
    anchorDate: null,
    reason: why,
    returnPct: null,
    state: "unavailable",
  });
  if (spy === null || asOf === null)
    return unavailable("No stored SPY closes.");
  const anchor = indexOnOrBefore(spy, startDate);
  if (
    anchor < 0 ||
    utcDayOfIso(startDate) - utcDayOfIso(spy.dates[anchor] as string) >
      MAX_ANCHOR_GAP_DAYS
  )
    return unavailable(
      `No stored SPY close in the ${MAX_ANCHOR_GAP_DAYS} days up to ${startDate}.`
    );
  return {
    ...common,
    anchorDate: spy.dates[anchor] as string,
    reason: null,
    returnPct: (spy.close.at(-1) as number) / (spy.close[anchor] as number) - 1,
    state: "active",
  };
};

/** Zigzag tops on closes (rule B2 of services/research/strategies/regime_flags/analog.py). */
export const zigzagTops = (
  closes: readonly number[],
  reversal: number
): Readonly<{ index: number; confirmed: number }>[] => {
  const tops: { index: number; confirmed: number }[] = [];
  let high = 0;
  let low = 0;
  let direction = 0;
  for (let t = 1; t < closes.length; t += 1) {
    const close = closes[t] as number;
    if (direction >= 0 && close > (closes[high] as number)) high = t;
    if (direction <= 0 && close < (closes[low] as number)) low = t;
    if (direction >= 0 && close <= (closes[high] as number) * (1 - reversal)) {
      tops.push({ confirmed: t, index: high });
      direction = -1;
      low = t;
    } else if (
      direction <= 0 &&
      close >= (closes[low] as number) * (1 + reversal)
    ) {
      direction = 1;
      high = t;
    }
  }
  return tops;
};

/** #25: QQQ (Nasdaq-100 proxy) 10% corrections confirmed in the year of the newest close. */
export const ndxCorrectionsReadout = (
  qqq: DailyCloses | null,
  today: string
): NdxCorrectionsReadout => {
  const asOf = qqq === null ? null : (qqq.dates.at(-1) ?? null);
  if (qqq === null || asOf === null)
    return {
      asOf: null,
      corrections: [],
      count: null,
      grade: "descriptive",
      reason: "No stored QQQ closes.",
      stale: true,
      state: "unavailable",
      year: null,
    };
  const year = asOf.slice(0, 4);
  const corrections: NdxCorrection[] = zigzagTops(
    qqq.close,
    NDX_CORRECTION_REVERSAL
  )
    .filter((top) => (qqq.dates[top.confirmed] as string).startsWith(year))
    .map((top) => ({
      confirmedDate: qqq.dates[top.confirmed] as string,
      topClose: qqq.close[top.index] as number,
      topDate: qqq.dates[top.index] as string,
    }));
  return {
    asOf,
    corrections,
    count: corrections.length,
    grade: "descriptive",
    reason:
      (qqq.dates[0] as string) > `${Number(year) - 1}-01-31`
        ? "QQQ history starts less than a year before this year; an early top may be missing."
        : null,
    stale: isStale(asOf, today),
    state:
      corrections.length >= NDX_CORRECTION_ALERT_COUNT
        ? "three_or_more"
        : "fewer_than_three",
    year: Number(year),
  };
};

/** #27: SPY 5-day moving-average slope, shown next to SPY spot vs the gamma flip. */
export const spyTrendReadout = (
  spy: DailyCloses | null,
  gammaFlip: SpyGammaFlip,
  today: string
): SpyTrendReadout => {
  const asOf = spy === null ? null : (spy.dates.at(-1) ?? null);
  const closes = spy === null ? [] : spy.close;
  if (closes.length < SPY_SLOPE_SMA_DAYS + 1)
    return {
      asOf,
      gammaFlip,
      grade: "not_tested",
      reason:
        asOf === null
          ? "No stored SPY closes."
          : `Fewer than ${SPY_SLOPE_SMA_DAYS + 1} SPY closes.`,
      slopePct: null,
      sma5: null,
      sma5Previous: null,
      stale: isStale(asOf, today),
      state: "unavailable",
    };
  const sma5 = simpleMovingAverage(closes, SPY_SLOPE_SMA_DAYS) as number;
  const sma5Previous = simpleMovingAverage(
    closes.slice(0, -1),
    SPY_SLOPE_SMA_DAYS
  ) as number;
  const slopePct = sma5 / sma5Previous - 1;
  return {
    asOf,
    gammaFlip,
    grade: "not_tested",
    reason: null,
    slopePct,
    sma5,
    sma5Previous,
    stale: isStale(asOf, today),
    state:
      Math.abs(slopePct) < SPY_SLOPE_FLAT
        ? "flat"
        : slopePct > 0
          ? "rising"
          : "falling",
  };
};

export type MarketReadoutInputs = Readonly<{
  vxn: DailyCloses | null;
  qqq: DailyCloses | null;
  spy: DailyCloses | null;
  gammaFlip: SpyGammaFlip;
  /** Reason for every series readout when the store could not be read; null when it was read. */
  storeFailure: string | null;
}>;

/** All five readouts for the New York date `today`. */
export const computeMarketReadouts = (
  inputs: MarketReadoutInputs,
  today: string,
  now: Date
): MarketReadoutsGetOutput => {
  const readouts = {
    ndxCorrections: ndxCorrectionsReadout(inputs.qqq, today),
    postMidterm: postMidtermReadout(inputs.spy, today),
    qqqIvHv: qqqIvHvReadout(inputs.vxn, inputs.qqq, today),
    santaClaus: santaClausReadout(inputs.spy, today),
    spyTrend: spyTrendReadout(inputs.spy, inputs.gammaFlip, today),
  };
  const failure = inputs.storeFailure;
  const withFailure = <
    T extends Readonly<{ reason: string | null; state: string }>,
  >(
    readout: T
  ): T =>
    failure === null || readout.reason === null
      ? readout
      : { ...readout, reason: failure };
  return {
    generatedAt: now.toISOString(),
    gradesAsOf: MARKET_READOUT_GRADES_AS_OF,
    ndxCorrections: withFailure(readouts.ndxCorrections),
    postMidterm: withFailure(readouts.postMidterm),
    qqqIvHv: withFailure(readouts.qqqIvHv),
    santaClaus: withFailure(readouts.santaClaus),
    spyTrend: withFailure(readouts.spyTrend),
    today,
  };
};
