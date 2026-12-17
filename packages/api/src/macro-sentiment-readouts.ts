import {
  type BankDepositsIndicator,
  BUFFETT_PROXY_NOTE,
  type BuffettIndicatorReadout,
  type BuffettValuationBand,
  type ConsumerStressReadout,
  type CreditCardDelinquencyIndicator,
  MACRO_SENTIMENT_RESEARCH_GRADE,
  MACRO_SENTIMENT_RESEARCH_ONLY_NOTE,
  type MacroSentimentOutput,
  NAAIM_PUBLIC_DELAY_DAYS,
  NAAIM_PUBLIC_DELAY_NOTE,
  type NaaimExposureBand,
  type NaaimExposureReadout,
  type RevolvingCreditIndicator,
  type UmichSentimentIndicator,
  type UnemploymentIndicator,
  YIELD_CURVE_TIMING_CONTEXT_NOTE,
  type YieldCurveTiming,
} from "./contracts/macro-sentiment.ts";
import type { OpenbbMacroOutput } from "./contracts/openbb.ts";
import { addDays, daysBetween } from "./cross-asset-readouts.ts";

// Pure deterministic macro valuation (#15), consumer stress & yield-curve timing (#16), and NAAIM
// Exposure Index (#21) readout engine. Zero DB or network IO; research context only.

export const MACRO_SENTIMENT_BUFFETT_IDS = ["NCBEILQ027S", "GDP"] as const;
export const MACRO_SENTIMENT_RECENT_IDS = [
  "UMCSENT",
  "UNRATE",
  "DRCCLACBS",
  "REVOLSL",
  "DPSACBW027SBOG",
  "NAAIM_EXPOSURE",
  "NAAIM_BEARISH",
  "NAAIM_BULLISH",
  "NAAIM_STDDEV",
  "T10Y2Y",
  "T10Y3M",
] as const;

export const MACRO_SENTIMENT_BUFFETT_FROM = "1950-01-01";
export const MACRO_SENTIMENT_RECENT_LOOKBACK_DAYS = 1825;

/** Minimum consecutive observations < 0 required to classify a prior yield-curve inversion. */
export const YIELD_CURVE_INVERSION_MIN_RUN = 5;

const BUFFETT_MIN_PERCENTILE_QUARTERS = 20;
const BUFFETT_STALE_DAYS = 275;
const UMCSENT_STALE_DAYS = 110;
const UMCSENT_DEPRESSED_LEVEL = 65;
const UNRATE_STALE_DAYS = 75;
const UNRATE_MIN12M_POINTS = 12;
const UNRATE_TURNING_UP_PP = 0.5;
const DRCCLACBS_STALE_DAYS = 275;
const REVOLSL_STALE_DAYS = 110;
const DEPOSITS_STALE_DAYS = 30;
const YIELD_CURVE_STALE_DAYS = 10;
const YIELD_CURVE_RECENT_UNINVERSION_DAYS = 365;
const NAAIM_STALE_DAYS = 115;
const NAAIM_FOUR_WEEK_DAYS = 28;
const NAAIM_FOUR_WEEK_TOLERANCE_DAYS = 7;
const MONTHLY_YOY_LAG_DAYS = 45;
const QUARTERLY_YOY_LAG_DAYS = 100;

export type MacroPoint = Readonly<{ date: string; value: number }>;
type MacroSeries = OpenbbMacroOutput["series"][number];

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

const toIsoTimestamp = (
  value: Date | string | null | undefined
): string | null =>
  value === null || value === undefined
    ? null
    : value instanceof Date
      ? value.toISOString()
      : value;

const sortedPointsUpTo = (
  series: MacroSeries | undefined,
  asOf: string
): MacroPoint[] => {
  if (series === undefined) return [];
  return series.points
    .filter((point) => point.date <= asOf && Number.isFinite(point.value))
    .sort((a, b) => a.date.localeCompare(b.date));
};

const priorYearPoint = (
  points: readonly MacroPoint[],
  latestDate: string,
  maxLagDays: number
): MacroPoint | null => {
  const target = addDays(latestDate, -365);
  const earliest = addDays(target, -maxLagDays);
  let matched: MacroPoint | null = null;
  for (const point of points) {
    if (point.date >= earliest && point.date <= target) matched = point;
  }
  return matched;
};

const yoyPct = (latest: number, prior: number | null): number | null =>
  prior === null || prior <= 0
    ? null
    : round2(((latest - prior) / prior) * 100);

const buffettBand = (ratioPct: number): BuffettValuationBand => {
  if (ratioPct < 80) return "below_80";
  if (ratioPct < 120) return "fair_80_120";
  if (ratioPct < 200) return "overvalued_120_200";
  return "extreme_above_200";
};

const naaimBand = (value: number): NaaimExposureBand => {
  if (value > 100) return "extreme_bullish";
  if (value < 50) return "extreme_bearish";
  return "neutral";
};

const findLastUninversionDate = (
  points: readonly MacroPoint[]
): string | null => {
  let negRun = 0;
  let lastUninversionDate: string | null = null;
  for (const point of points) {
    if (point.value < 0) {
      negRun += 1;
    } else {
      if (negRun >= YIELD_CURVE_INVERSION_MIN_RUN) {
        lastUninversionDate = point.date;
      }
      negRun = 0;
    }
  }
  return lastUninversionDate;
};

/**
 * Computes yield-curve inversion and un-inversion timing from sorted spread points
 * (`10Y - 2Y` or `10Y - 3M`). Shared by `macroSentiment.get` and `/quant-lab`.
 */
export const computeYieldCurveTiming = (
  rawPoints: readonly MacroPoint[],
  asOf: string,
  ingestUpdatedAt: string | null = null
): YieldCurveTiming => {
  const points = rawPoints
    .filter((point) => point.date <= asOf && Number.isFinite(point.value))
    .sort((a, b) => a.date.localeCompare(b.date));
  const latest = points.at(-1);
  if (latest === undefined) {
    return {
      daysInState: null,
      daysSinceUninversion: null,
      ingestUpdatedAt,
      invertedSince: null,
      latestDate: null,
      latestSpread: null,
      stale: false,
      state: "no_reading",
      uninvertedOn: null,
      windowTruncated: false,
    };
  }
  const stale = daysBetween(latest.date, asOf) > YIELD_CURVE_STALE_DAYS;
  const latestSpread = round4(latest.value);
  if (latest.value < 0) {
    let invertedSince = latest.date;
    let sawNonNegative = false;
    for (const point of [...points].reverse()) {
      if (point.value < 0) {
        invertedSince = point.date;
      } else {
        sawNonNegative = true;
        break;
      }
    }
    return {
      daysInState: Math.max(0, daysBetween(invertedSince, latest.date)),
      daysSinceUninversion: null,
      ingestUpdatedAt,
      invertedSince,
      latestDate: latest.date,
      latestSpread,
      stale,
      state: "inverted",
      uninvertedOn: null,
      windowTruncated: !sawNonNegative,
    };
  }

  const uninvertedOn = findLastUninversionDate(points);
  const daysSinceUninversion =
    uninvertedOn === null
      ? null
      : Math.max(0, daysBetween(uninvertedOn, latest.date));
  const state =
    daysSinceUninversion !== null &&
    daysSinceUninversion <= YIELD_CURVE_RECENT_UNINVERSION_DAYS
      ? "uninverted_recently"
      : "normal";

  return {
    daysInState: null,
    daysSinceUninversion,
    ingestUpdatedAt,
    invertedSince: null,
    latestDate: latest.date,
    latestSpread,
    stale,
    state,
    uninvertedOn,
    windowTruncated: false,
  };
};

const computeBuffett = (
  byId: ReadonlyMap<string, MacroSeries>,
  asOf: string
): BuffettIndicatorReadout => {
  const eqSeries = byId.get("NCBEILQ027S");
  const gdpSeries = byId.get("GDP");
  const eqUpdated = toIsoTimestamp(eqSeries?.updatedAt);
  const gdpUpdated = toIsoTimestamp(gdpSeries?.updatedAt);
  const ingestUpdatedAt =
    eqUpdated && gdpUpdated
      ? eqUpdated < gdpUpdated
        ? eqUpdated
        : gdpUpdated
      : (eqUpdated ?? gdpUpdated);

  const eqPoints = sortedPointsUpTo(eqSeries, asOf);
  const gdpByDate = new Map(
    sortedPointsUpTo(gdpSeries, asOf)
      .filter((p) => p.value > 0)
      .map((p) => [p.date, p.value])
  );

  const aligned: Readonly<{
    date: string;
    equitiesMillions: number;
    gdpBillions: number;
    ratioPct: number;
  }>[] = [];
  for (const eq of eqPoints) {
    if (eq.value <= 0) continue;
    const gdp = gdpByDate.get(eq.date);
    if (gdp === undefined) continue;
    aligned.push({
      date: eq.date,
      equitiesMillions: eq.value,
      gdpBillions: gdp,
      ratioPct: (eq.value / (gdp * 1000)) * 100,
    });
  }

  const latest = aligned.at(-1);
  if (latest === undefined) {
    return {
      alignedQuarters: 0,
      band: null,
      equitiesUsdTrillions: null,
      gdpUsdTrillions: null,
      ingestUpdatedAt,
      latestDate: null,
      percentile: null,
      proxyNote: BUFFETT_PROXY_NOTE,
      ratioPct: null,
      reason:
        "Missing: no aligned positive NCBEILQ027S and GDP observations stored yet.",
      stale: false,
      status: "insufficient_data",
    };
  }

  const percentile =
    aligned.length >= BUFFETT_MIN_PERCENTILE_QUARTERS
      ? round2(
          (100 *
            aligned.filter((row) => row.ratioPct < latest.ratioPct).length) /
            (aligned.length - 1)
        )
      : null;

  const ratioPct = round2(latest.ratioPct);
  return {
    alignedQuarters: aligned.length,
    band: buffettBand(ratioPct),
    equitiesUsdTrillions: round2(latest.equitiesMillions / 1_000_000),
    gdpUsdTrillions: round2(latest.gdpBillions / 1000),
    ingestUpdatedAt,
    latestDate: latest.date,
    percentile,
    proxyNote: BUFFETT_PROXY_NOTE,
    ratioPct,
    reason: null,
    stale: daysBetween(latest.date, asOf) > BUFFETT_STALE_DAYS,
    status: "ok",
  };
};

const computeUmich = (
  series: MacroSeries | undefined,
  asOf: string
): UmichSentimentIndicator => {
  const points = sortedPointsUpTo(series, asOf);
  const latest = points.at(-1);
  const ingestUpdatedAt = toIsoTimestamp(series?.updatedAt);
  if (latest === undefined) {
    return {
      depressed: null,
      ingestUpdatedAt,
      latestDate: null,
      reason: "Missing: UMCSENT not stored yet.",
      stale: false,
      status: "insufficient_data",
      value: null,
      yoyChange: null,
    };
  }
  const prior = priorYearPoint(points, latest.date, MONTHLY_YOY_LAG_DAYS);
  const value = round2(latest.value);
  return {
    depressed: value < UMCSENT_DEPRESSED_LEVEL,
    ingestUpdatedAt,
    latestDate: latest.date,
    reason: null,
    stale: daysBetween(latest.date, asOf) > UMCSENT_STALE_DAYS,
    status: "ok",
    value,
    yoyChange: prior === null ? null : round2(latest.value - prior.value),
  };
};

const computeUnemployment = (
  series: MacroSeries | undefined,
  asOf: string
): UnemploymentIndicator => {
  const points = sortedPointsUpTo(series, asOf);
  const latest = points.at(-1);
  const ingestUpdatedAt = toIsoTimestamp(series?.updatedAt);
  if (latest === undefined) {
    return {
      ingestUpdatedAt,
      latestDate: null,
      min12m: null,
      reason: "Missing: UNRATE not stored yet.",
      riseFrom12mLow: null,
      stale: false,
      status: "insufficient_data",
      turningUp: null,
      value: null,
    };
  }
  const min12m =
    points.length >= UNRATE_MIN12M_POINTS
      ? Math.min(...points.slice(-UNRATE_MIN12M_POINTS).map((p) => p.value))
      : null;
  const riseFrom12mLow = min12m === null ? null : round2(latest.value - min12m);
  return {
    ingestUpdatedAt,
    latestDate: latest.date,
    min12m: min12m === null ? null : round2(min12m),
    reason: null,
    riseFrom12mLow,
    stale: daysBetween(latest.date, asOf) > UNRATE_STALE_DAYS,
    status: "ok",
    turningUp:
      riseFrom12mLow === null ? null : riseFrom12mLow >= UNRATE_TURNING_UP_PP,
    value: round2(latest.value),
  };
};

const computeCreditCard = (
  series: MacroSeries | undefined,
  asOf: string
): CreditCardDelinquencyIndicator => {
  const points = sortedPointsUpTo(series, asOf);
  const latest = points.at(-1);
  const ingestUpdatedAt = toIsoTimestamp(series?.updatedAt);
  if (latest === undefined) {
    return {
      ingestUpdatedAt,
      latestDate: null,
      reason: "Missing: DRCCLACBS not stored yet.",
      stale: false,
      status: "insufficient_data",
      value: null,
      yoyChange: null,
    };
  }
  const prior = priorYearPoint(points, latest.date, QUARTERLY_YOY_LAG_DAYS);
  return {
    ingestUpdatedAt,
    latestDate: latest.date,
    reason: null,
    stale: daysBetween(latest.date, asOf) > DRCCLACBS_STALE_DAYS,
    status: "ok",
    value: round2(latest.value),
    yoyChange: prior === null ? null : round2(latest.value - prior.value),
  };
};

const computeRevolvingCredit = (
  series: MacroSeries | undefined,
  asOf: string
): RevolvingCreditIndicator => {
  const points = sortedPointsUpTo(series, asOf);
  const latest = points.at(-1);
  const ingestUpdatedAt = toIsoTimestamp(series?.updatedAt);
  if (latest === undefined) {
    return {
      ingestUpdatedAt,
      latestDate: null,
      reason: "Missing: REVOLSL not stored yet.",
      stale: false,
      status: "insufficient_data",
      value: null,
      yoyChangePct: null,
    };
  }
  const prior = priorYearPoint(points, latest.date, MONTHLY_YOY_LAG_DAYS);
  return {
    ingestUpdatedAt,
    latestDate: latest.date,
    reason: null,
    stale: daysBetween(latest.date, asOf) > REVOLSL_STALE_DAYS,
    status: "ok",
    value: round2(latest.value / 1000),
    yoyChangePct: yoyPct(latest.value, prior?.value ?? null),
  };
};

const computeBankDeposits = (
  series: MacroSeries | undefined,
  asOf: string
): BankDepositsIndicator => {
  const points = sortedPointsUpTo(series, asOf);
  const latest = points.at(-1);
  const ingestUpdatedAt = toIsoTimestamp(series?.updatedAt);
  if (latest === undefined) {
    return {
      decliningYoy: null,
      ingestUpdatedAt,
      latestDate: null,
      reason: "Missing: DPSACBW027SBOG not stored yet.",
      stale: false,
      status: "insufficient_data",
      value: null,
      yoyChangePct: null,
    };
  }
  const prior = priorYearPoint(points, latest.date, MONTHLY_YOY_LAG_DAYS);
  const yoyChangePct = yoyPct(latest.value, prior?.value ?? null);
  return {
    decliningYoy: yoyChangePct === null ? null : yoyChangePct < 0,
    ingestUpdatedAt,
    latestDate: latest.date,
    reason: null,
    stale: daysBetween(latest.date, asOf) > DEPOSITS_STALE_DAYS,
    status: "ok",
    value: round2(latest.value),
    yoyChangePct,
  };
};

const computeConsumerStress = (
  byId: ReadonlyMap<string, MacroSeries>,
  asOf: string
): ConsumerStressReadout => {
  const umichSentiment = computeUmich(byId.get("UMCSENT"), asOf);
  const unemployment = computeUnemployment(byId.get("UNRATE"), asOf);
  const creditCardDelinquency = computeCreditCard(byId.get("DRCCLACBS"), asOf);
  const revolvingCredit = computeRevolvingCredit(byId.get("REVOLSL"), asOf);
  const bankDeposits = computeBankDeposits(byId.get("DPSACBW027SBOG"), asOf);

  const s2s10s = byId.get("T10Y2Y");
  const s3m10y = byId.get("T10Y3M");
  const spread2s10s = computeYieldCurveTiming(
    s2s10s?.points ?? [],
    asOf,
    toIsoTimestamp(s2s10s?.updatedAt)
  );
  const spread3m10y = computeYieldCurveTiming(
    s3m10y?.points ?? [],
    asOf,
    toIsoTimestamp(s3m10y?.updatedAt)
  );

  const anyAvailable =
    umichSentiment.status === "ok" ||
    unemployment.status === "ok" ||
    creditCardDelinquency.status === "ok" ||
    revolvingCredit.status === "ok" ||
    bankDeposits.status === "ok" ||
    spread2s10s.state !== "no_reading" ||
    spread3m10y.state !== "no_reading";

  return {
    bankDeposits,
    creditCardDelinquency,
    reason: anyAvailable
      ? null
      : "Missing: no consumer stress or yield-curve series stored yet.",
    revolvingCredit,
    status: anyAvailable ? "ok" : "insufficient_data",
    umichSentiment,
    unemployment,
    yieldCurve: {
      contextNote: YIELD_CURVE_TIMING_CONTEXT_NOTE,
      spread2s10s,
      spread3m10y,
    },
  };
};

const computeNaaim = (
  byId: ReadonlyMap<string, MacroSeries>,
  asOf: string
): NaaimExposureReadout => {
  const exposureSeries = byId.get("NAAIM_EXPOSURE");
  const ingestUpdatedAt = toIsoTimestamp(exposureSeries?.updatedAt);
  const points = sortedPointsUpTo(exposureSeries, asOf);
  const latest = points.at(-1);
  if (latest === undefined) {
    return {
      band: null,
      bearish: null,
      bullish: null,
      change4w: null,
      delayNote: NAAIM_PUBLIC_DELAY_NOTE,
      ingestUpdatedAt,
      latestDate: null,
      priorDate4w: null,
      publicDelayDays: NAAIM_PUBLIC_DELAY_DAYS,
      reason: "Missing: NAAIM_EXPOSURE not stored yet.",
      stale: false,
      status: "insufficient_data",
      stdDev: null,
      value: null,
    };
  }

  const target = addDays(latest.date, -NAAIM_FOUR_WEEK_DAYS);
  let prior4w: MacroPoint | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const point of points) {
    if (point.date >= latest.date) continue;
    const dist = Math.abs(daysBetween(point.date, target));
    if (dist <= NAAIM_FOUR_WEEK_TOLERANCE_DAYS && dist < bestDist) {
      bestDist = dist;
      prior4w = point;
    }
  }

  const sameDateValue = (seriesId: string): number | null => {
    const match = sortedPointsUpTo(byId.get(seriesId), asOf).find(
      (p) => p.date === latest.date
    );
    return match === undefined ? null : round2(match.value);
  };

  const value = round2(latest.value);
  return {
    band: naaimBand(value),
    bearish: sameDateValue("NAAIM_BEARISH"),
    bullish: sameDateValue("NAAIM_BULLISH"),
    change4w: prior4w === null ? null : round2(latest.value - prior4w.value),
    delayNote: NAAIM_PUBLIC_DELAY_NOTE,
    ingestUpdatedAt,
    latestDate: latest.date,
    priorDate4w: prior4w?.date ?? null,
    publicDelayDays: NAAIM_PUBLIC_DELAY_DAYS,
    reason: null,
    stale: daysBetween(latest.date, asOf) > NAAIM_STALE_DAYS,
    status: "ok",
    stdDev: sameDateValue("NAAIM_STDDEV"),
    value,
  };
};

export const computeMacroSentimentReadouts = (
  series: OpenbbMacroOutput["series"],
  asOf: string
): MacroSentimentOutput => {
  const byId = new Map(series.map((item) => [item.id, item]));
  return {
    asOf,
    buffett: computeBuffett(byId, asOf),
    consumerStress: computeConsumerStress(byId, asOf),
    naaim: computeNaaim(byId, asOf),
    researchGrade: MACRO_SENTIMENT_RESEARCH_GRADE,
    researchOnlyNote: MACRO_SENTIMENT_RESEARCH_ONLY_NOTE,
  };
};

const emptyYieldTiming = (): YieldCurveTiming => ({
  daysInState: null,
  daysSinceUninversion: null,
  ingestUpdatedAt: null,
  invertedSince: null,
  latestDate: null,
  latestSpread: null,
  stale: false,
  state: "no_reading",
  uninvertedOn: null,
  windowTruncated: false,
});

export const unavailableMacroSentimentReadouts = (
  asOf: string,
  reason: string
): MacroSentimentOutput => {
  const base = {
    ingestUpdatedAt: null,
    latestDate: null,
    reason,
    stale: false,
    status: "insufficient_data" as const,
    value: null,
  };
  return {
    asOf,
    buffett: {
      alignedQuarters: 0,
      band: null,
      equitiesUsdTrillions: null,
      gdpUsdTrillions: null,
      ingestUpdatedAt: null,
      latestDate: null,
      percentile: null,
      proxyNote: BUFFETT_PROXY_NOTE,
      ratioPct: null,
      reason,
      stale: false,
      status: "insufficient_data",
    },
    consumerStress: {
      bankDeposits: { ...base, decliningYoy: null, yoyChangePct: null },
      creditCardDelinquency: { ...base, yoyChange: null },
      reason,
      revolvingCredit: { ...base, yoyChangePct: null },
      status: "insufficient_data",
      umichSentiment: { ...base, depressed: null, yoyChange: null },
      unemployment: {
        ...base,
        min12m: null,
        riseFrom12mLow: null,
        turningUp: null,
      },
      yieldCurve: {
        contextNote: YIELD_CURVE_TIMING_CONTEXT_NOTE,
        spread2s10s: emptyYieldTiming(),
        spread3m10y: emptyYieldTiming(),
      },
    },
    naaim: {
      band: null,
      bearish: null,
      bullish: null,
      change4w: null,
      delayNote: NAAIM_PUBLIC_DELAY_NOTE,
      ingestUpdatedAt: null,
      latestDate: null,
      priorDate4w: null,
      publicDelayDays: NAAIM_PUBLIC_DELAY_DAYS,
      reason,
      stale: false,
      status: "insufficient_data",
      stdDev: null,
      value: null,
    },
    researchGrade: MACRO_SENTIMENT_RESEARCH_GRADE,
    researchOnlyNote: MACRO_SENTIMENT_RESEARCH_ONLY_NOTE,
  };
};
