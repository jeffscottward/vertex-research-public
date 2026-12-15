import type { MarketDailyColumns } from "@darkfactory/db/server";

import {
  CROSS_ASSET_RESEARCH_ONLY_NOTE,
  type CrossAssetBtcGold,
  type CrossAssetGradeLabel,
  type CrossAssetHgxPeak,
  type CrossAssetInput,
  type CrossAssetKwebDxy,
  type CrossAssetOutput,
  type CrossAssetSpxDbc,
  type CrossAssetSpxHgx,
  type CrossAssetUsoScan,
  type CrossAssetUsoScanRow,
} from "./contracts/cross-asset.ts";
import { pearson } from "./portfolio-combination.ts";
import { type ClosePoint, isoWeekStart, toWeekly } from "./sector-rotation.ts";

// Pure computation of the six @figuringoutmoney cross-asset readouts (#7 #9 #10 #11 #12 #13)
// from stored daily series. Definitions: docs/vertex-rebuild/designs/fom-cross-asset-series/plan.md
// ("Readout definitions"). No I/O. Research context only.

/** The sector ETFs of the USO correlation scan (#11). */
export const CROSS_ASSET_USO_SCAN_IDS = [
  "SOXX",
  "JETS",
  "XLB",
  "XLC",
  "XLE",
  "XLF",
  "XLI",
  "XLK",
  "XLP",
  "XLRE",
  "XLU",
  "XLV",
  "XLY",
] as const;

/** Every series crossAsset.get reads: the 19 cross-asset series plus GC=F and USO. */
export const CROSS_ASSET_INPUT_IDS = [
  "BTC-USD",
  "GC=F",
  "SPX",
  "HGX",
  "DXY",
  "DBC",
  "KWEB",
  "USO",
  ...CROSS_ASSET_USO_SCAN_IDS,
] as const;

/** The first date crossAsset.get reads: the Monday before the #13 fit window. */
export const CROSS_ASSET_READ_FROM = "2011-12-26";

/** Research grades (research/backtests/fom-signals/README.md, card vertex-figuringoutmoney-gap-analysis). */
const CROSS_ASSET_GRADES = {
  btcGold: "not supported",
  hgxPeak: "not graded",
  kwebDxy: "not graded",
  spxDbc: "not graded",
  spxHgx: "weak",
  usoScan: "not graded",
} as const satisfies Record<string, CrossAssetGradeLabel>;

/** An input is stale when its newest date is more than this many calendar days before asOf. */
export const CROSS_ASSET_STALE_DAYS = 5;

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const ROC_WEEKS = 4;
const DOWN_CROSS_LOOKBACK_WEEKS = 52;
const CORRELATION_WEEKS = 10;
const BELOW_ZERO_CAP = 52;
const PEAK_YEARS = 5;
const PEAK_MIN_ROWS = 1000;
const USO_WINDOW_ROWS = 30;
const USO_CORRELATION_DAYS = 20;
const USO_FLAG = -0.75;
const KWEB_SHORT_DAYS = 20;
const KWEB_LONG_DAYS = 60;
const DXY_STRETCH = 0.99;
const TREND_ORIGIN = "2012-01-02";
const TREND_LAST_WEEK = "2021-12-27";
const TREND_MIN_WEEKS = 400;
const YEAR_WEEKS = 52;

type Series = ReadonlyMap<string, MarketDailyColumns>;
type Week = Readonly<{ week: string; close: number }>;

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;
const roundOrNull = (value: number | null): number | null =>
  value === null ? null : round4(value);

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

export const daysBetween = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS
  );

const pct = (now: number, then: number): number => 100 * (now / then - 1);

const inputsOf = (series: Series, ids: readonly string[]): CrossAssetInput[] =>
  ids.map((id) => ({ id, lastDate: series.get(id)?.dates.at(-1) ?? null }));

const isStale = (inputs: readonly CrossAssetInput[], asOf: string): boolean =>
  inputs.some(
    (input) =>
      input.lastDate !== null &&
      daysBetween(input.lastDate, asOf) > CROSS_ASSET_STALE_DAYS
  );

const missingReason = (
  series: Series,
  ids: readonly string[]
): string | null => {
  const missing = ids.filter((id) => (series.get(id)?.dates.length ?? 0) === 0);
  return missing.length === 0 ? null : `${missing.join(", ")} not stored`;
};

const closes = (columns: MarketDailyColumns): ClosePoint[] =>
  columns.dates.map((date, index) => ({
    close: columns.close[index] as number,
    date,
  }));

/**
 * Finished weekly closes keyed by Monday. A week counts when it is before the week of `asOf` and the
 * series has a row on or after the week's last expected day (`lastWeekday`: 0 Sunday, 5 Friday), or
 * a row in a later week (a holiday Friday).
 */
export const finishedWeeks = (
  columns: MarketDailyColumns,
  asOf: string,
  lastWeekday: 0 | 5
): Week[] => {
  const current = isoWeekStart(asOf);
  const weekly = toWeekly(closes(columns));
  const out: Week[] = [];
  for (const [index, point] of weekly.entries()) {
    const week = isoWeekStart(point.date);
    if (week >= current) break;
    const expected = addDays(week, lastWeekday === 0 ? 6 : 4);
    if (index === weekly.length - 1 && point.date < expected) break;
    out.push({ close: point.close, week });
  }
  return out;
};

const pairWeeks = (
  left: readonly Week[],
  right: readonly Week[]
): { week: string; left: number; right: number }[] => {
  const byWeek = new Map(right.map((item) => [item.week, item.close]));
  return left.flatMap((item) => {
    const other = byWeek.get(item.week);
    return other === undefined
      ? []
      : [{ left: item.close, right: other, week: item.week }];
  });
};

type Common = Readonly<{
  inputs: CrossAssetInput[];
  stale: boolean;
}>;

const commonOf = (
  series: Series,
  ids: readonly string[],
  asOf: string
): Common => {
  const inputs = inputsOf(series, ids);
  return { inputs, stale: isStale(inputs, asOf) };
};

const BTC_GOLD_EMPTY = {
  cross: null,
  lastDownCross: null,
  previousRoc4: null,
  ratio: null,
  roc4: null,
  side: null,
  week: null,
} as const;

/** The lowest low (close when low is null) of `week`, and whether a later close is below it. */
const weekLow = (
  btc: MarketDailyColumns,
  week: string
): NonNullable<CrossAssetBtcGold["lastDownCross"]> => {
  const weekEnd = addDays(week, WEEK_DAYS - 1);
  let low = Number.POSITIVE_INFINITY;
  let broken = false;
  for (const [index, date] of btc.dates.entries()) {
    const close = btc.close[index] as number;
    if (date >= week && date <= weekEnd)
      low = Math.min(low, btc.low[index] ?? close);
    else if (date > weekEnd && close < low) broken = true;
  }
  return { btcLow: round4(low), lowBroken: broken, week };
};

/** #7: weekly BTC-USD / GC=F ratio, ROC(4) zero crosses and the low of the last down-cross week. */
export const btcGoldReadout = (
  series: Series,
  asOf: string
): CrossAssetBtcGold => {
  const ids = ["BTC-USD", "GC=F"];
  const base = {
    ...commonOf(series, ids, asOf),
    grade: CROSS_ASSET_GRADES.btcGold,
  };
  const unavailable = (reason: string): CrossAssetBtcGold => ({
    ...base,
    ...BTC_GOLD_EMPTY,
    reason,
    status: "insufficient_data",
  });
  const missing = missingReason(series, ids);
  if (missing !== null) return unavailable(missing);
  const btc = series.get("BTC-USD") as MarketDailyColumns;
  const gold = series.get("GC=F") as MarketDailyColumns;
  const pairs = pairWeeks(
    finishedWeeks(btc, asOf, 0),
    finishedWeeks(gold, asOf, 5)
  );
  const ratios = new Map(
    pairs.map((pair) => [pair.week, pair.left / pair.right])
  );
  const roc = (week: string): number | null => {
    const now = ratios.get(week);
    const then = ratios.get(addDays(week, -ROC_WEEKS * WEEK_DAYS));
    return now === undefined || then === undefined ? null : pct(now, then);
  };
  const newest = pairs.at(-1);
  if (newest === undefined) return unavailable("no finished paired week");
  const roc4 = roc(newest.week);
  const previousRoc4 = roc(addDays(newest.week, -WEEK_DAYS));
  if (roc4 === null || previousRoc4 === null)
    return unavailable("fewer than 6 consecutive paired weeks");
  const crossOf = (now: number, before: number): "up" | "down" | null =>
    before <= 0 && now > 0 ? "up" : before > 0 && now <= 0 ? "down" : null;
  let lastDownCross: CrossAssetBtcGold["lastDownCross"] = null;
  for (let back = 0; back < DOWN_CROSS_LOOKBACK_WEEKS; back += 1) {
    const week = addDays(newest.week, -back * WEEK_DAYS);
    const now = roc(week);
    const before = roc(addDays(week, -WEEK_DAYS));
    if (now === null || before === null || crossOf(now, before) !== "down")
      continue;
    lastDownCross = weekLow(btc, week);
    break;
  }
  return {
    ...base,
    cross: crossOf(roc4, previousRoc4),
    lastDownCross,
    previousRoc4: round4(previousRoc4),
    ratio: round4(newest.left / newest.right),
    reason: null,
    roc4: round4(roc4),
    side: roc4 > 0 ? "above" : "below",
    status: "ok",
    week: newest.week,
  };
};

/** #9: Pearson correlation of the last 10 paired weekly closes of SPX and HGX. */
export const spxHgxReadout = (
  series: Series,
  asOf: string
): CrossAssetSpxHgx => {
  const ids = ["SPX", "HGX"];
  const base = {
    ...commonOf(series, ids, asOf),
    grade: CROSS_ASSET_GRADES.spxHgx,
  };
  const unavailable = (reason: string): CrossAssetSpxHgx => ({
    ...base,
    correlation: null,
    previousCorrelation: null,
    reason,
    status: "insufficient_data",
    week: null,
    weeksBelowZero: null,
  });
  const missing = missingReason(series, ids);
  if (missing !== null) return unavailable(missing);
  const pairs = pairWeeks(
    finishedWeeks(series.get("SPX") as MarketDailyColumns, asOf, 5),
    finishedWeeks(series.get("HGX") as MarketDailyColumns, asOf, 5)
  );
  const newest = pairs.at(-1);
  if (newest === undefined || pairs.length < CORRELATION_WEEKS + 1)
    return unavailable(`fewer than ${CORRELATION_WEEKS + 1} paired weeks`);
  const corrEnding = (end: number): number | null => {
    const window = pairs.slice(end - CORRELATION_WEEKS + 1, end + 1);
    return pearson(
      window.map((pair) => pair.left),
      window.map((pair) => pair.right)
    );
  };
  const last = pairs.length - 1;
  const correlation = corrEnding(last);
  const previousCorrelation = corrEnding(last - 1);
  if (correlation === null || previousCorrelation === null)
    return unavailable("zero variance in the correlation window");
  let weeksBelowZero = 0;
  for (
    let end = last;
    end >= CORRELATION_WEEKS - 1 && weeksBelowZero < BELOW_ZERO_CAP;
    end -= 1
  ) {
    const value = corrEnding(end);
    if (value === null || value >= 0) break;
    weeksBelowZero += 1;
  }
  return {
    ...base,
    correlation: round4(correlation),
    previousCorrelation: round4(previousCorrelation),
    reason: null,
    status: "ok",
    week: newest.week,
    weeksBelowZero,
  };
};

/** #10: HGX drawdown from its highest close of the last 5 years, and the SPX change since. */
export const hgxPeakReadout = (
  series: Series,
  asOf: string
): CrossAssetHgxPeak => {
  const ids = ["HGX", "SPX"];
  const base = {
    ...commonOf(series, ids, asOf),
    grade: CROSS_ASSET_GRADES.hgxPeak,
  };
  const unavailable = (reason: string): CrossAssetHgxPeak => ({
    ...base,
    hgxChangePct: null,
    peakClose: null,
    peakDate: null,
    reason,
    spxChangePct: null,
    status: "insufficient_data",
    tradingDaysSincePeak: null,
  });
  const missing = missingReason(series, ids);
  if (missing !== null) return unavailable(missing);
  const hgx = series.get("HGX") as MarketDailyColumns;
  const spx = series.get("SPX") as MarketDailyColumns;
  const from = `${Number(asOf.slice(0, 4)) - PEAK_YEARS}${asOf.slice(4)}`;
  const start = hgx.dates.findIndex((date) => date >= from);
  const rows = start < 0 ? 0 : hgx.dates.length - start;
  if (rows < PEAK_MIN_ROWS)
    return unavailable(
      `fewer than ${PEAK_MIN_ROWS} HGX rows in ${PEAK_YEARS} years`
    );
  let peak = start;
  for (let index = start; index < hgx.dates.length; index += 1)
    if ((hgx.close[index] as number) > (hgx.close[peak] as number))
      peak = index;
  const peakDate = hgx.dates[peak] as string;
  const peakClose = hgx.close[peak] as number;
  let spxAtPeak: number | null = null;
  for (const [index, date] of spx.dates.entries()) {
    if (date > peakDate) break;
    spxAtPeak = spx.close[index] as number;
  }
  if (spxAtPeak === null)
    return unavailable("no SPX close on or before the HGX peak");
  return {
    ...base,
    hgxChangePct: round4(pct(hgx.close.at(-1) as number, peakClose)),
    peakClose: round4(peakClose),
    peakDate,
    reason: null,
    spxChangePct: round4(pct(spx.close.at(-1) as number, spxAtPeak)),
    status: "ok",
    tradingDaysSincePeak: hgx.dates.length - 1 - peak,
  };
};

/** #11: 20-day correlation of each sector ETF's closes with USO's, lowest first. */
export const usoScanReadout = (
  series: Series,
  asOf: string
): CrossAssetUsoScan => {
  const ids = ["USO", ...CROSS_ASSET_USO_SCAN_IDS];
  const base = {
    ...commonOf(series, ids, asOf),
    grade: CROSS_ASSET_GRADES.usoScan,
  };
  const unavailable = (reason: string): CrossAssetUsoScan => ({
    ...base,
    date: null,
    flaggedCount: null,
    reason,
    rows: [],
    status: "insufficient_data",
  });
  const uso = series.get("USO");
  if (uso === undefined || uso.dates.length < USO_CORRELATION_DAYS)
    return unavailable(`USO has fewer than ${USO_CORRELATION_DAYS} rows`);
  const window = uso.dates.slice(-USO_WINDOW_ROWS);
  const usoClose = new Map(
    uso.dates.map((date, index) => [date, uso.close[index] as number])
  );
  const rows: CrossAssetUsoScanRow[] = CROSS_ASSET_USO_SCAN_IDS.map((id) => {
    const other = series.get(id);
    const byDate = new Map(
      (other?.dates ?? []).map((date, index) => [
        date,
        other?.close[index] as number,
      ])
    );
    const shared = window
      .filter((date) => byDate.has(date))
      .slice(-USO_CORRELATION_DAYS);
    const correlation =
      shared.length < USO_CORRELATION_DAYS
        ? null
        : pearson(
            shared.map((date) => byDate.get(date) as number),
            shared.map((date) => usoClose.get(date) as number)
          );
    return {
      correlation: roundOrNull(correlation),
      flagged: correlation !== null && correlation <= USO_FLAG,
      id,
    };
  }).sort((a, b) =>
    a.correlation === null
      ? b.correlation === null
        ? 0
        : 1
      : b.correlation === null
        ? -1
        : a.correlation - b.correlation
  );
  return {
    ...base,
    date: uso.dates.at(-1) as string,
    flaggedCount: rows.filter((row) => row.flagged).length,
    reason: null,
    rows,
    status: "ok",
  };
};

/** #12: KWEB / DXY correlations and the reversal setup flags on the newest shared date. */
export const kwebDxyReadout = (
  series: Series,
  asOf: string
): CrossAssetKwebDxy => {
  const ids = ["KWEB", "DXY"];
  const base = {
    ...commonOf(series, ids, asOf),
    grade: CROSS_ASSET_GRADES.kwebDxy,
  };
  const unavailable = (reason: string): CrossAssetKwebDxy => ({
    ...base,
    correlation20: null,
    correlation60: null,
    date: null,
    dxyChange20Pct: null,
    dxyDown: null,
    dxyStretched: null,
    kwebBullishReversal: null,
    kwebNewLow: null,
    reason,
    setup: null,
    status: "insufficient_data",
  });
  const missing = missingReason(series, ids);
  if (missing !== null) return unavailable(missing);
  const kweb = series.get("KWEB") as MarketDailyColumns;
  const dxy = series.get("DXY") as MarketDailyColumns;
  const dxyIndex = new Map(dxy.dates.map((date, index) => [date, index]));
  const shared = kweb.dates.flatMap((date, index) => {
    const other = dxyIndex.get(date);
    return other === undefined ? [] : [{ dxy: other, kweb: index }];
  });
  if (shared.length < KWEB_LONG_DAYS + 1)
    return unavailable(`fewer than ${KWEB_LONG_DAYS + 1} shared dates`);
  const corr = (days: number): number | null => {
    const window = shared.slice(-days);
    return pearson(
      window.map((pair) => kweb.close[pair.kweb] as number),
      window.map((pair) => dxy.close[pair.dxy] as number)
    );
  };
  const newest = shared.at(-1) as { dxy: number; kweb: number };
  const earlier = shared.at(-1 - KWEB_SHORT_DAYS) as {
    dxy: number;
    kweb: number;
  };
  const k = newest.kweb;
  const d = newest.dxy;
  const kwebLowOf = (index: number): number =>
    kweb.low[index] ?? (kweb.close[index] as number);
  let lowest = Number.POSITIVE_INFINITY;
  for (let index = Math.max(0, k - KWEB_SHORT_DAYS + 1); index <= k; index += 1)
    lowest = Math.min(lowest, kwebLowOf(index));
  let highest = Number.NEGATIVE_INFINITY;
  for (let index = Math.max(0, d - KWEB_SHORT_DAYS + 1); index <= d; index += 1)
    highest = Math.max(
      highest,
      dxy.high[index] ?? (dxy.close[index] as number)
    );
  const kwebClose = kweb.close[k] as number;
  const kwebOpen = kweb.open[k] ?? null;
  const dxyClose = dxy.close[d] as number;
  const kwebNewLow = kwebLowOf(k) <= lowest;
  const kwebBullishReversal =
    kwebOpen !== null &&
    kwebClose > kwebOpen &&
    kwebClose > (kweb.close[k - 1] as number);
  const dxyDown = dxyClose < (dxy.close[d - 1] as number);
  const dxyStretched = dxyClose >= DXY_STRETCH * highest;
  return {
    ...base,
    correlation20: roundOrNull(corr(KWEB_SHORT_DAYS)),
    correlation60: roundOrNull(corr(KWEB_LONG_DAYS)),
    date: kweb.dates[k] as string,
    dxyChange20Pct: round4(pct(dxyClose, dxy.close[earlier.dxy] as number)),
    dxyDown,
    dxyStretched,
    kwebBullishReversal,
    kwebNewLow,
    reason: null,
    setup: kwebNewLow && kwebBullishReversal && dxyDown && dxyStretched,
    status: "ok",
  };
};

/** #13: weekly SPX / DBC ratio against its 2012-2021 least-squares line in log space. */
export const spxDbcReadout = (
  series: Series,
  asOf: string
): CrossAssetSpxDbc => {
  const ids = ["SPX", "DBC"];
  const base = {
    ...commonOf(series, ids, asOf),
    grade: CROSS_ASSET_GRADES.spxDbc,
  };
  const unavailable = (reason: string): CrossAssetSpxDbc => ({
    ...base,
    change52wPct: null,
    distancePct: null,
    ratio: null,
    reason,
    side: null,
    status: "insufficient_data",
    trend: null,
    week: null,
  });
  const missing = missingReason(series, ids);
  if (missing !== null) return unavailable(missing);
  const pairs = pairWeeks(
    finishedWeeks(series.get("SPX") as MarketDailyColumns, asOf, 5),
    finishedWeeks(series.get("DBC") as MarketDailyColumns, asOf, 5)
  ).map((pair) => ({
    ratio: pair.left / pair.right,
    week: pair.week,
    x: daysBetween(TREND_ORIGIN, pair.week) / WEEK_DAYS,
  }));
  const fit = pairs.filter(
    (pair) => pair.week >= TREND_ORIGIN && pair.week <= TREND_LAST_WEEK
  );
  if (fit.length < TREND_MIN_WEEKS)
    return unavailable(
      `fewer than ${TREND_MIN_WEEKS} paired weeks in 2012-2021`
    );
  const n = fit.length;
  const meanX = fit.reduce((sum, pair) => sum + pair.x, 0) / n;
  const meanY = fit.reduce((sum, pair) => sum + Math.log(pair.ratio), 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const pair of fit) {
    sxy += (pair.x - meanX) * (Math.log(pair.ratio) - meanY);
    sxx += (pair.x - meanX) ** 2;
  }
  const slope = sxy / sxx;
  const newest = pairs.at(-1) as { ratio: number; week: string; x: number };
  const trend = Math.exp(meanY + slope * (newest.x - meanX));
  const distancePct = pct(newest.ratio, trend);
  const yearAgo = pairs.find(
    (pair) => pair.week === addDays(newest.week, -YEAR_WEEKS * WEEK_DAYS)
  );
  return {
    ...base,
    change52wPct:
      yearAgo === undefined ? null : round4(pct(newest.ratio, yearAgo.ratio)),
    distancePct: round4(distancePct),
    ratio: round4(newest.ratio),
    reason: null,
    side: distancePct >= 0 ? "above" : "below",
    status: "ok",
    trend: round4(trend),
    week: newest.week,
  };
};

/** The six readouts for the New York date `asOf`. */
export const computeCrossAssetReadouts = (
  series: Series,
  asOf: string
): CrossAssetOutput => ({
  asOf,
  btcGold: btcGoldReadout(series, asOf),
  hgxPeak: hgxPeakReadout(series, asOf),
  kwebDxy: kwebDxyReadout(series, asOf),
  researchOnlyNote: CROSS_ASSET_RESEARCH_ONLY_NOTE,
  spxDbc: spxDbcReadout(series, asOf),
  spxHgx: spxHgxReadout(series, asOf),
  usoScan: usoScanReadout(series, asOf),
});

/** Every readout unavailable with one reason (storage missing or the read failed). */
export const unavailableCrossAssetReadouts = (
  asOf: string,
  reason: string
): CrossAssetOutput => {
  const output = computeCrossAssetReadouts(new Map(), asOf);
  return {
    ...output,
    btcGold: { ...output.btcGold, reason },
    hgxPeak: { ...output.hgxPeak, reason },
    kwebDxy: { ...output.kwebDxy, reason },
    spxDbc: { ...output.spxDbc, reason },
    spxHgx: { ...output.spxHgx, reason },
    usoScan: { ...output.usoScan, reason },
  };
};
