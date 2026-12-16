import type { MarketDailyColumns } from "@darkfactory/db/server";

import {
  MACRO_REENTRY_HY_OAS_FRED_ID,
  MACRO_REENTRY_LOOKBACK_DAYS,
  MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS,
  MACRO_REENTRY_MAX_HY_EQUITY_SKEW_DAYS,
  MACRO_REENTRY_MAX_PRIOR_GAP_DAYS,
  MACRO_REENTRY_RESEARCH_GRADE,
  MACRO_REENTRY_RESEARCH_ONLY_NOTE,
  type MacroReentryCompositeStatus,
  type MacroReentryDxySignal,
  type MacroReentryHyOasSignal,
  type MacroReentryKreVsSpySignal,
  type MacroReentryOutput,
  type MacroReentrySignalStatus,
} from "./contracts/macro-reentry.ts";
import {
  addDays,
  CROSS_ASSET_STALE_DAYS,
  daysBetween,
} from "./cross-asset-readouts.ts";

// Pure computation of the 3-signal weekly broad macro re-entry checklist (DXY, HY_OAS, KRE vs SPY)
// from stored PostgreSQL daily/macro series.
// Design: docs/vertex-rebuild/designs/vertex-macro-reentry-signals/plan.md.
// No I/O. Research context only; never authorizes a trade.

const EPSILON = 1e-9;

export const MACRO_REENTRY_DAILY_UNCONFIGURED_REASON =
  "Missing: daily price series storage is not configured.";
export const MACRO_REENTRY_DAILY_FAILED_REASON =
  "Missing: daily price series read failed.";
export const MACRO_REENTRY_OPENBB_UNCONFIGURED_REASON =
  "Missing: OpenBB macro storage is not configured.";
export const MACRO_REENTRY_OPENBB_FAILED_REASON =
  "Missing: OpenBB macro read failed.";

export type MacroReentryPoint = Readonly<{ date: string; value: number }>;

export type MacroReentryHyOasInput = Readonly<{
  lastDate: string | null;
  points: readonly MacroReentryPoint[];
  unit: string;
}>;

export type MacroReentryChecklistInput = Readonly<{
  asOf: string;
  dxy?: MarketDailyColumns | undefined;
  dxyLatestDate?: string | null | undefined;
  generatedAt: string;
  hyOas?: MacroReentryHyOasInput | undefined;
  hyOasError?: string | undefined;
  kre?: MarketDailyColumns | undefined;
  kreLatestDate?: string | null | undefined;
  marketSeriesError?: string | undefined;
  spy?: MarketDailyColumns | undefined;
  spyLatestDate?: string | null | undefined;
}>;

const round = (value: number, digits = 2): number => {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/** Validated ascending positive close points dated on or before `asOf` (deduplicated by date). */
const extractDailyPoints = (
  columns: MarketDailyColumns | undefined,
  asOf: string
): MacroReentryPoint[] => {
  if (columns === undefined) return [];
  const byDate = new Map<string, number>();
  const count = Math.min(columns.dates.length, columns.close.length);
  for (let i = 0; i < count; i += 1) {
    const date = columns.dates[i] as string;
    const value = columns.close[i] as number;
    if (date <= asOf && Number.isFinite(value) && value > 0) {
      byDate.set(date, value);
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, value]) => ({ date, value }));
};

/** Validated ascending strictly-positive macro points dated on or before `asOf` (deduplicated). */
const extractMacroPoints = (
  points: readonly MacroReentryPoint[],
  asOf: string
): MacroReentryPoint[] => {
  const byDate = new Map<string, number>();
  for (const point of points) {
    if (point.date <= asOf && Number.isFinite(point.value) && point.value > 0) {
      byDate.set(point.date, point.value);
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, value]) => ({ date, value }));
};

type WeeklyPair<T> = Readonly<{ latest: T; prior: T }>;

/**
 * Pairs the newest point against the newest point on or before `addDays(latest, -7)` whose gap is
 * at most `MACRO_REENTRY_MAX_PRIOR_GAP_DAYS` (11 calendar days).
 */
const findWeeklyPair = <T extends Readonly<{ date: string }>>(
  points: readonly T[]
): WeeklyPair<T> | null => {
  const latest = points.at(-1);
  if (latest === undefined) return null;
  const targetPrior = addDays(latest.date, -MACRO_REENTRY_LOOKBACK_DAYS);
  const minPrior = addDays(latest.date, -MACRO_REENTRY_MAX_PRIOR_GAP_DAYS);
  for (let i = points.length - 2; i >= 0; i -= 1) {
    const candidate = points[i] as T;
    if (candidate.date <= targetPrior) {
      return candidate.date >= minPrior ? { latest, prior: candidate } : null;
    }
  }
  return null;
};

const freshnessFor = (
  observationDate: string | null,
  asOf: string
): Readonly<{ ageDays: number | null; stale: boolean }> => {
  if (observationDate === null) return { ageDays: null, stale: false };
  const ageDays = Math.max(0, daysBetween(observationDate, asOf));
  return { ageDays, stale: ageDays > CROSS_ASSET_STALE_DAYS };
};

const fallbackDate = (
  date: string | null | undefined,
  asOf: string
): string | null =>
  date !== null && date !== undefined && date <= asOf ? date : null;

const evaluateDxySignal = (
  columns: MarketDailyColumns | undefined,
  latestFallback: string | null | undefined,
  asOf: string,
  errorReason?: string
): MacroReentryDxySignal => {
  if (errorReason !== undefined) {
    return {
      ageDays: null,
      change: null,
      changePct: null,
      conditionMet: null,
      latestValue: null,
      observationDate: null,
      priorDate: null,
      priorValue: null,
      reason: errorReason,
      stale: false,
      status: "missing",
    };
  }
  const points = extractDailyPoints(columns, asOf);
  const pair = findWeeklyPair(points);
  if (pair === null) {
    const latestPoint = points.at(-1);
    const observationDate =
      latestPoint?.date ?? fallbackDate(latestFallback, asOf);
    const { ageDays, stale } = freshnessFor(observationDate, asOf);
    const reason =
      observationDate === null
        ? "Missing: no stored DXY daily closes available."
        : points.length === 0
          ? `Stale/missing: newest stored DXY close (${observationDate}) is outside the 90-day read window.`
          : `Missing: no DXY close found 7–${MACRO_REENTRY_MAX_PRIOR_GAP_DAYS} calendar days before ${observationDate}.`;
    return {
      ageDays,
      change: null,
      changePct: null,
      conditionMet: null,
      latestValue: latestPoint === undefined ? null : round(latestPoint.value),
      observationDate,
      priorDate: null,
      priorValue: null,
      reason,
      stale,
      status: "missing",
    };
  }

  const { ageDays, stale } = freshnessFor(pair.latest.date, asOf);
  const rawChange = pair.latest.value - pair.prior.value;
  const rawChangePct = (rawChange / pair.prior.value) * 100;
  const conditionMet = pair.latest.value < pair.prior.value - EPSILON;
  const status: MacroReentrySignalStatus = stale
    ? "stale"
    : conditionMet
      ? "pass"
      : "fail";

  return {
    ageDays,
    change: round(rawChange),
    changePct: round(rawChangePct),
    conditionMet,
    latestValue: round(pair.latest.value),
    observationDate: pair.latest.date,
    priorDate: pair.prior.date,
    priorValue: round(pair.prior.value),
    reason: stale
      ? `Stale: DXY observation (${pair.latest.date}) is ${ageDays} calendar days old (limit ${CROSS_ASSET_STALE_DAYS}).`
      : null,
    stale,
    status,
  };
};

const evaluateHyOasSignal = (
  input: MacroReentryHyOasInput | undefined,
  asOf: string,
  errorReason?: string
): MacroReentryHyOasSignal => {
  if (errorReason !== undefined) {
    return {
      ageDays: null,
      changeBps: null,
      changePctPts: null,
      conditionMet: null,
      fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
      latestValue: null,
      observationDate: null,
      priorDate: null,
      priorValue: null,
      reason: errorReason,
      stale: false,
      status: "missing",
    };
  }
  if (input === undefined) {
    return {
      ageDays: null,
      changeBps: null,
      changePctPts: null,
      conditionMet: null,
      fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
      latestValue: null,
      observationDate: null,
      priorDate: null,
      priorValue: null,
      reason: "Missing: HY_OAS (FRED BAMLH0A0HYM2) series is not stored.",
      stale: false,
      status: "missing",
    };
  }
  if (input.unit.trim().toLowerCase() !== "percent") {
    const observationDate = fallbackDate(input.lastDate, asOf);
    const { ageDays, stale } = freshnessFor(observationDate, asOf);
    return {
      ageDays,
      changeBps: null,
      changePctPts: null,
      conditionMet: null,
      fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
      latestValue: null,
      observationDate,
      priorDate: null,
      priorValue: null,
      reason: "Missing: HY_OAS unit is not percent.",
      stale,
      status: "missing",
    };
  }

  const points = extractMacroPoints(input.points, asOf);
  const pair = findWeeklyPair(points);
  if (pair === null) {
    const latestPoint = points.at(-1);
    const observationDate =
      latestPoint?.date ?? fallbackDate(input.lastDate, asOf);
    const { ageDays, stale } = freshnessFor(observationDate, asOf);
    const reason =
      observationDate === null
        ? "Missing: no valid positive HY_OAS observations stored."
        : points.length === 0
          ? input.points.length === 0
            ? `Stale/missing: newest stored HY_OAS observation (${observationDate}) is outside the 90-day read window.`
            : "Missing: no valid positive HY_OAS observations stored."
          : `Missing: no HY_OAS observation found 7–${MACRO_REENTRY_MAX_PRIOR_GAP_DAYS} calendar days before ${observationDate}.`;
    return {
      ageDays,
      changeBps: null,
      changePctPts: null,
      conditionMet: null,
      fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
      latestValue: latestPoint === undefined ? null : round(latestPoint.value),
      observationDate,
      priorDate: null,
      priorValue: null,
      reason,
      stale,
      status: "missing",
    };
  }

  const { ageDays, stale } = freshnessFor(pair.latest.date, asOf);
  const rawChangePctPts = pair.latest.value - pair.prior.value;
  const rawChangeBps = rawChangePctPts * 100;
  const conditionMet = pair.latest.value < pair.prior.value - EPSILON;
  const status: MacroReentrySignalStatus = stale
    ? "stale"
    : conditionMet
      ? "pass"
      : "fail";

  return {
    ageDays,
    changeBps: round(rawChangeBps, 1),
    changePctPts: round(rawChangePctPts, 3),
    conditionMet,
    fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
    latestValue: round(pair.latest.value),
    observationDate: pair.latest.date,
    priorDate: pair.prior.date,
    priorValue: round(pair.prior.value),
    reason: stale
      ? `Stale: FRED HY_OAS observation (${pair.latest.date}) is ${ageDays} calendar days old (limit ${CROSS_ASSET_STALE_DAYS}).`
      : null,
    stale,
    status,
  };
};

type PairedPoint = Readonly<{ date: string; kre: number; spy: number }>;

const kreMissingReason = (
  kreLastDate: string | null,
  spyLastDate: string | null,
  observationDate: string | null
): string => {
  if (kreLastDate === null && spyLastDate === null)
    return "Missing: neither KRE nor SPY daily closes are stored.";
  if (kreLastDate === null)
    return "Missing: KRE daily series is not stored yet.";
  if (spyLastDate === null)
    return "Missing: SPY daily series is not stored yet.";
  if (observationDate === null)
    return "Missing: no overlapping KRE and SPY trading dates in the 90-day window.";
  return `Missing: no paired KRE/SPY close found 7–${MACRO_REENTRY_MAX_PRIOR_GAP_DAYS} calendar days before ${observationDate}.`;
};

const missingKreSignal = (
  reason: string,
  extra: Readonly<{
    ageDays: number | null;
    kreLastDate: string | null;
    kreLatest: number | null;
    observationDate: string | null;
    spyLastDate: string | null;
    spyLatest: number | null;
    stale: boolean;
  }>
): MacroReentryKreVsSpySignal => ({
  ...extra,
  conditionMet: null,
  krePrior: null,
  kreReturnPct: null,
  kreUp: null,
  outperformingSpy: null,
  priorDate: null,
  reason,
  relativeReturnPct: null,
  spyPrior: null,
  spyReturnPct: null,
  status: "missing",
});

const evaluateKreVsSpySignal = (
  kreColumns: MarketDailyColumns | undefined,
  spyColumns: MarketDailyColumns | undefined,
  kreLatestFallback: string | null | undefined,
  spyLatestFallback: string | null | undefined,
  asOf: string,
  errorReason?: string
): MacroReentryKreVsSpySignal => {
  if (errorReason !== undefined) {
    return missingKreSignal(errorReason, {
      ageDays: null,
      kreLastDate: null,
      kreLatest: null,
      observationDate: null,
      spyLastDate: null,
      spyLatest: null,
      stale: false,
    });
  }

  const krePoints = extractDailyPoints(kreColumns, asOf);
  const spyPoints = extractDailyPoints(spyColumns, asOf);
  const kreLastDate =
    krePoints.at(-1)?.date ?? fallbackDate(kreLatestFallback, asOf);
  const spyLastDate =
    spyPoints.at(-1)?.date ?? fallbackDate(spyLatestFallback, asOf);

  const spyByDate = new Map(
    spyPoints.map((point) => [point.date, point.value])
  );
  const paired: PairedPoint[] = [];
  for (const point of krePoints) {
    const spyValue = spyByDate.get(point.date);
    if (spyValue !== undefined) {
      paired.push({ date: point.date, kre: point.value, spy: spyValue });
    }
  }

  const pair = findWeeklyPair(paired);
  if (pair === null) {
    const latestPaired = paired.at(-1);
    const observationDate = latestPaired?.date ?? null;
    const { ageDays, stale } = freshnessFor(observationDate, asOf);
    return missingKreSignal(
      kreMissingReason(kreLastDate, spyLastDate, observationDate),
      {
        ageDays,
        kreLastDate,
        kreLatest: latestPaired === undefined ? null : round(latestPaired.kre),
        observationDate,
        spyLastDate,
        spyLatest: latestPaired === undefined ? null : round(latestPaired.spy),
        stale,
      }
    );
  }

  const { ageDays, stale: dateStale } = freshnessFor(pair.latest.date, asOf);
  const seriesLag = kreLastDate !== spyLastDate;
  const stale = dateStale || seriesLag;

  const kreReturnRaw =
    ((pair.latest.kre - pair.prior.kre) / pair.prior.kre) * 100;
  const spyReturnRaw =
    ((pair.latest.spy - pair.prior.spy) / pair.prior.spy) * 100;
  const relativeReturnRaw = kreReturnRaw - spyReturnRaw;
  const kreUp = pair.latest.kre > pair.prior.kre + EPSILON;
  const outperformingSpy = kreReturnRaw > spyReturnRaw + EPSILON;
  const conditionMet = kreUp && outperformingSpy;
  const status: MacroReentrySignalStatus = stale
    ? "stale"
    : conditionMet
      ? "pass"
      : "fail";

  const reason = seriesLag
    ? `Stale: KRE (${kreLastDate}) and SPY (${spyLastDate}) latest dates do not match; paired evaluation paused.`
    : dateStale
      ? `Stale: paired KRE/SPY observation (${pair.latest.date}) is ${ageDays} calendar days old (limit ${CROSS_ASSET_STALE_DAYS}).`
      : null;

  return {
    ageDays,
    conditionMet,
    kreLastDate,
    kreLatest: round(pair.latest.kre),
    krePrior: round(pair.prior.kre),
    kreReturnPct: round(kreReturnRaw),
    kreUp,
    observationDate: pair.latest.date,
    outperformingSpy,
    priorDate: pair.prior.date,
    reason,
    relativeReturnPct: round(relativeReturnRaw),
    spyLastDate,
    spyLatest: round(pair.latest.spy),
    spyPrior: round(pair.prior.spy),
    spyReturnPct: round(spyReturnRaw),
    stale,
    status,
  };
};

const evaluateCrossSignalSkew = (
  dxyDate: string,
  hyOasDate: string,
  kreSpyDate: string
): string | null => {
  const dxyEquitySkew = Math.abs(daysBetween(dxyDate, kreSpyDate));
  if (dxyEquitySkew > MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS) {
    return `Cross-signal skew: DXY (${dxyDate}) and KRE/SPY (${kreSpyDate}) differ by ${dxyEquitySkew} calendar days (limit ${MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS}).`;
  }
  const hyLagBehindEquities = daysBetween(hyOasDate, kreSpyDate);
  if (hyLagBehindEquities > MACRO_REENTRY_MAX_HY_EQUITY_SKEW_DAYS) {
    return `Cross-signal skew: FRED HY_OAS (${hyOasDate}) lags KRE/SPY (${kreSpyDate}) by ${hyLagBehindEquities} calendar days (limit ${MACRO_REENTRY_MAX_HY_EQUITY_SKEW_DAYS}).`;
  }
  const hyLeadAheadOfEquities = -hyLagBehindEquities;
  if (hyLeadAheadOfEquities > MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS) {
    return `Cross-signal skew: FRED HY_OAS (${hyOasDate}) leads KRE/SPY (${kreSpyDate}) by ${hyLeadAheadOfEquities} calendar days (limit ${MACRO_REENTRY_MAX_DXY_EQUITY_SKEW_DAYS}).`;
  }
  return null;
};

/** Evaluates all three macro re-entry signals and the composite freshness/skew gate. */
export const computeMacroReentryChecklist = (
  input: MacroReentryChecklistInput
): MacroReentryOutput => {
  const dxy = evaluateDxySignal(
    input.dxy,
    input.dxyLatestDate,
    input.asOf,
    input.marketSeriesError
  );
  const hyOas = evaluateHyOasSignal(input.hyOas, input.asOf, input.hyOasError);
  const kreVsSpy = evaluateKreVsSpySignal(
    input.kre,
    input.spy,
    input.kreLatestDate,
    input.spyLatestDate,
    input.asOf,
    input.marketSeriesError
  );

  const statuses = [dxy.status, hyOas.status, kreVsSpy.status];
  const hasMissing = statuses.includes("missing");
  const skewReason = hasMissing
    ? null
    : evaluateCrossSignalSkew(
        dxy.observationDate as string,
        hyOas.observationDate as string,
        kreVsSpy.observationDate as string
      );
  const hasStale = statuses.includes("stale") || skewReason !== null;
  const passedCount = statuses.filter((item) => item === "pass").length;

  const status: MacroReentryCompositeStatus = hasMissing
    ? "incomplete"
    : hasStale
      ? "stale"
      : passedCount === 3
        ? "reentry_aligned"
        : "not_aligned";

  return {
    asOf: input.asOf,
    generatedAt: input.generatedAt,
    passedCount,
    reentryActive: status === "reentry_aligned",
    researchGrade: MACRO_REENTRY_RESEARCH_GRADE,
    researchOnlyNote: MACRO_REENTRY_RESEARCH_ONLY_NOTE,
    signals: { dxy, hyOas, kreVsSpy },
    skewReason,
    staleLimitDays: CROSS_ASSET_STALE_DAYS,
    status,
    totalCount: 3,
  };
};
