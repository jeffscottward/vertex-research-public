import type {
  EconomicDashboardBaseEffect,
  EconomicDashboardBiggestMove,
  EconomicDashboardCalendar,
  EconomicDashboardCalendarRow,
  EconomicDashboardIndexLabel,
  EconomicDashboardIndexPoint,
  EconomicDashboardIndicatorRow,
  EconomicDashboardOutput,
  EconomicDashboardPillar,
  EconomicDashboardPillarId,
  EconomicDashboardPolicyTile,
  EconomicDashboardRegime,
  EconomicDashboardSentiment,
  EconomicDashboardSentimentCohort,
  EconomicDashboardSentimentGap,
  EconomicDashboardSpyTrend,
  EconomicDashboardStatus,
  EconomicDashboardStreakDirection,
  EconomicDashboardTone,
  EconomicDashboardVerdict,
} from "./contracts/economic-dashboard.ts";
import {
  ECONOMIC_DASHBOARD_PILLAR_IDS,
  ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE,
} from "./contracts/economic-dashboard.ts";
import { addDays, daysBetween } from "./cross-asset-readouts.ts";
import {
  BASE_EFFECT_DEFINITIONS,
  CALENDAR_RELEASE_RULES,
  COHORT_METADATA,
  INDICATOR_CATALOG,
  type IndicatorDefinition,
  type IndicatorSource,
  PILLAR_METADATA,
  type PillarMeta,
  SENTIMENT_INPUT_CATALOG,
  type SentimentInputDefinition,
  STALENESS_MAX_AGE_DAYS,
} from "./economic-dashboard-catalog.ts";
import {
  computeBaseEffect,
  computeDeviationFromMa52,
  computeNetLiquidityPoints,
  computePercentile,
  computeRatioPoints,
  computeRolling12mPoints,
  computeSpreadPoints,
  computeSpyTrend,
  type DatePoint,
  evaluateIndicator,
  type IndicatorEvalResult,
  monthLabel,
  nextMonthKey,
  resampleMonthly,
  resampleWeekly,
  scoreWeeklySeries,
  weekEndFriday,
} from "./economic-dashboard-math.ts";

export interface RawMacroSeriesInput {
  readonly points: readonly DatePoint[];
  readonly unit: string | null;
}

export interface RawCotEsPoint {
  readonly assetManagerLong: number | null;
  readonly assetManagerShort: number | null;
  readonly openInterest: number | null;
  readonly reportDate: string;
}

export interface RawCalendarEventInput {
  readonly date: string;
  readonly name: string;
  readonly source: string;
  readonly time: string | null;
}

export interface ComputeEconomicDashboardInput {
  readonly asOf: string;
  readonly calendarEvents: readonly RawCalendarEventInput[];
  readonly cotEs: readonly RawCotEsPoint[];
  readonly dailySeries: ReadonlyMap<string, readonly DatePoint[]>;
  readonly generatedAt: string;
  readonly macroSeries: ReadonlyMap<string, RawMacroSeriesInput>;
  readonly marketDailyError?: string | undefined;
  readonly openbbError?: string | undefined;
  readonly sourceNotices?: readonly string[] | undefined;
}

const MONDAY_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const moodFromScore = (
  score: number | null
): Readonly<{ label: string; tone: EconomicDashboardTone }> => {
  if (score === null) return { label: "Insufficient data", tone: "neutral" };
  if (score <= 29) return { label: "Extreme fear", tone: "negative" };
  if (score <= 44) return { label: "Fear", tone: "negative" };
  if (score <= 55) return { label: "Neutral", tone: "neutral" };
  if (score <= 70) return { label: "Greed", tone: "positive" };
  return { label: "Extreme greed", tone: "positive" };
};

const pillarStatusFromScore = (
  pillar: EconomicDashboardPillarId,
  score: number | null
): Readonly<{ label: string; tone: EconomicDashboardTone }> => {
  if (score === null) return { label: "Insufficient data", tone: "neutral" };
  if (pillar === "Inflation") {
    if (score > 50) return { label: "Inflationary", tone: "negative" };
    if (score < 50) return { label: "Disinflationary", tone: "positive" };
    return { label: "Neutral", tone: "neutral" };
  }
  if (score > 50) return { label: "Expanding", tone: "positive" };
  if (score < 50) return { label: "Contracting", tone: "negative" };
  return { label: "Neutral", tone: "neutral" };
};

const directionLabel = (
  pillar: EconomicDashboardPillarId,
  value: number | null
): Readonly<{ label: string; tone: EconomicDashboardTone }> => {
  if (value === null) return { label: "Insufficient data", tone: "neutral" };
  if (Math.abs(value) < 0.05) return { label: "Flat", tone: "neutral" };
  if (pillar === "Inflation") {
    return value > 0
      ? { label: "Cooling", tone: "positive" }
      : { label: "Accelerating", tone: "negative" };
  }
  if (pillar === "Liquidity") {
    return value > 0
      ? { label: "Loosening", tone: "positive" }
      : { label: "Tightening", tone: "negative" };
  }
  if (pillar === "Labor" || pillar === "Housing") {
    return value > 0
      ? { label: "Strengthening", tone: "positive" }
      : { label: "Weakening", tone: "negative" };
  }
  return value > 0
    ? { label: "Accelerating", tone: "positive" }
    : { label: "Decelerating", tone: "negative" };
};

const computeVerdict = (
  dataScore: number | null,
  marketScore: number | null
): EconomicDashboardVerdict => {
  if (dataScore === null || marketScore === null) return "Insufficient data";
  const dSign = Math.abs(dataScore) < 0.05 ? 0 : Math.sign(dataScore);
  const mSign = Math.abs(marketScore) < 0.05 ? 0 : Math.sign(marketScore);
  if (dSign !== 0 && mSign !== 0 && dSign !== mSign) return "Divergent";
  if (
    (dSign === 0) !== (mSign === 0) &&
    Math.abs(dataScore - marketScore) >= 0.25
  ) {
    return "Divergent";
  }
  return "Aligned";
};

const resolveSourcePoints = (
  source: IndicatorSource,
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>,
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>,
  netLiquidity: readonly DatePoint[]
): Readonly<{ points: readonly DatePoint[]; unit: string | null }> => {
  if (source.type === "macro") {
    return macroSeries.get(source.seriesId) ?? { points: [], unit: null };
  }
  if (source.type === "daily") {
    return { points: dailySeries.get(source.seriesId) ?? [], unit: null };
  }
  if (source.type === "daily_ratio") {
    return {
      points: computeRatioPoints(
        dailySeries.get(source.numerator) ?? [],
        dailySeries.get(source.denominator) ?? []
      ),
      unit: null,
    };
  }
  if (source.type === "daily_minus_macro") {
    return {
      points: computeSpreadPoints(
        dailySeries.get(source.dailyId) ?? [],
        macroSeries.get(source.macroId)?.points ?? []
      ),
      unit: "percent",
    };
  }
  if (source.type === "net_liquidity") {
    return { points: netLiquidity, unit: "billions of usd" };
  }
  const found = macroSeries.get(source.seriesId);
  return {
    points: computeRolling12mPoints(found?.points ?? [], source.negate),
    unit: found?.unit ?? null,
  };
};

const mondayOfWeek = (date: string): string => {
  const parsed = new Date(`${date}T12:00:00Z`);
  const day = parsed.getUTCDay();
  const offset = day === 0 ? -6 : 1 - day;
  return addDays(date, offset);
};

const formatWeekLabel = (monday: string): string => {
  const parts = monday.split("-");
  const monthIdx = Number(parts[1]) - 1;
  return `Week of ${MONDAY_LABELS[monthIdx] as string} ${Number(parts[2])}`;
};

const computeMacroRegime = (
  growthDir: number | null,
  inflationDir: number | null
): EconomicDashboardRegime => {
  if (growthDir === null || inflationDir === null) return "Insufficient data";
  const growthUp = growthDir > 0;
  const inflationCooling = inflationDir >= 0;
  if (growthUp && inflationCooling) return "Goldilocks";
  if (growthUp) return "Reflation";
  if (inflationCooling) return "Disinflation";
  return "Stagflation";
};

const describeDataRegime = (regime: EconomicDashboardRegime): string => {
  if (regime === "Goldilocks")
    return "growth is accelerating while inflation cools";
  if (regime === "Reflation") return "growth and inflation are both rising";
  if (regime === "Stagflation")
    return "growth is slowing while inflation rises";
  if (regime === "Disinflation") return "growth and inflation are both cooling";
  return "official data history is still building";
};

const describeMarketRegime = (regime: EconomicDashboardRegime): string => {
  if (regime === "Goldilocks") return "expanding growth with cooling inflation";
  if (regime === "Reflation") return "re-accelerating growth and inflation";
  if (regime === "Stagflation") return "slowing growth with sticky inflation";
  return "cooling growth and easing inflation";
};

/**
 * Official releases lag the calendar month. True when the latest month has no official score but one
 * of the two months before it does: the figures are not published yet, the history is not missing.
 */
const isAwaitingRelease = (
  scoreByMonth: ReadonlyMap<string, number | null>,
  latestMonth: string
): boolean => {
  if (typeof scoreByMonth.get(latestMonth) === "number") return false;
  return [-1, -2].some(
    (offset) =>
      typeof scoreByMonth.get(nextMonthKey(latestMonth, offset)) === "number"
  );
};

const buildTwoViewHeadline = (
  growthData: number | null,
  inflationData: number | null,
  growthMarket: number | null,
  inflationMarket: number | null,
  awaitingMonth: string | null
): string => {
  const dataRegime = computeMacroRegime(growthData, inflationData);
  const marketRegime = computeMacroRegime(growthMarket, inflationMarket);
  if (awaitingMonth !== null) {
    const pending = `Official growth and inflation data for ${monthLabel(awaitingMonth)} is not fully published yet`;
    return marketRegime === "Insufficient data"
      ? `${pending}; market-pricing signals are still building.`
      : `${pending}; market prices point to ${describeMarketRegime(marketRegime)}.`;
  }
  if (
    dataRegime === "Insufficient data" &&
    marketRegime === "Insufficient data"
  ) {
    return "Stored macro and market series do not yet have enough history to classify the macro regime.";
  }
  const dataDesc = describeDataRegime(dataRegime);
  if (marketRegime === "Insufficient data") {
    return `Official macro data indicates ${dataDesc}; market-pricing signals are still building.`;
  }
  const conjunction = dataRegime === marketRegime ? "and" : "but";
  return `Official macro data indicates ${dataDesc}, ${conjunction} market prices point to ${describeMarketRegime(marketRegime)}.`;
};

const computeRiskTile = (
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>
): EconomicDashboardPolicyTile => {
  const riskVotes: number[] = [];
  for (const [num, den] of [
    ["XLY", "XLP"],
    ["HYG", "IEF"],
  ] as const) {
    const ratio = computeRatioPoints(
      dailySeries.get(num) ?? [],
      dailySeries.get(den) ?? []
    );
    if (ratio.length >= 200) {
      const tail = ratio.slice(-200);
      const ma = tail.reduce((s, p) => s + p.value, 0) / tail.length;
      const last = tail.at(-1) as DatePoint;
      riskVotes.push(last.value >= ma ? 1 : -1);
    }
  }
  const vixRatio = computeRatioPoints(
    dailySeries.get("VIX") ?? [],
    dailySeries.get("VIX3M") ?? []
  );
  const lastVix = vixRatio.at(-1);
  if (lastVix !== undefined) riskVotes.push(lastVix.value < 1.0 ? 1 : -1);

  if (riskVotes.length === 0) {
    return {
      detail: "Needs XLY/XLP, HYG/IEF, or VIX/VIX3M daily history",
      label: "Insufficient data",
      sinceDate: null,
      tone: "neutral",
    };
  }
  const avg = riskVotes.reduce((a, b) => a + b, 0) / riskVotes.length;
  if (avg >= 0.2) {
    return {
      detail: `${riskVotes.filter((v) => v > 0).length}/${riskVotes.length} cross-asset risk gauges constructive`,
      label: "Risk-on",
      sinceDate: null,
      tone: "positive",
    };
  }
  if (avg <= -0.2) {
    return {
      detail: `${riskVotes.filter((v) => v < 0).length}/${riskVotes.length} cross-asset risk gauges defensive`,
      label: "Risk-off",
      sinceDate: null,
      tone: "negative",
    };
  }
  return {
    detail: "Cross-asset equity, credit, and volatility gauges are split",
    label: "Mixed",
    sinceDate: null,
    tone: "neutral",
  };
};

const computeFedTile = (
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>,
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>
): EconomicDashboardPolicyTile => {
  let fedVotes = 0;
  let fedCount = 0;
  const effrMonthly = resampleMonthly(macroSeries.get("EFFR")?.points ?? []);
  const effrLast = effrMonthly.at(-1);
  const effrPrev = effrMonthly.at(-4);
  if (effrLast !== undefined && effrPrev !== undefined) {
    const diff = effrLast.value - effrPrev.value;
    fedVotes += diff > 0.1 ? -1 : diff < -0.1 ? 1 : 0;
    fedCount += 1;
  }
  const ratePath = computeSpreadPoints(
    dailySeries.get("US02Y") ?? [],
    macroSeries.get("EFFR")?.points ?? []
  );
  const lastSpread = ratePath.at(-1);
  if (lastSpread !== undefined) {
    fedVotes += lastSpread.value < -0.25 ? -1 : lastSpread.value > 0.25 ? 1 : 0;
    fedCount += 1;
  }
  const walclMonthly = resampleMonthly(macroSeries.get("WALCL")?.points ?? []);
  const walclLast = walclMonthly.at(-1);
  const walclPrev = walclMonthly.at(-13);
  if (
    walclLast !== undefined &&
    walclPrev !== undefined &&
    walclPrev.value > 0
  ) {
    const yoyW = ((walclLast.value - walclPrev.value) / walclPrev.value) * 100;
    fedVotes += yoyW < -1 ? -1 : yoyW > 1 ? 1 : 0;
    fedCount += 1;
  }
  if (fedCount === 0) {
    return {
      detail: "Needs EFFR, US02Y, or WALCL macro series",
      label: "Insufficient data",
      sinceDate: null,
      tone: "neutral",
    };
  }
  if (fedVotes <= -1) {
    return {
      detail: "Policy rate, 2Y path, and balance sheet lean restrictive",
      label: "Hawkish",
      sinceDate: null,
      tone: "negative",
    };
  }
  if (fedVotes >= 1) {
    return {
      detail: "Policy rate, 2Y path, and balance sheet lean accommodative",
      label: "Dovish",
      sinceDate: null,
      tone: "positive",
    };
  }
  return {
    detail: "Policy rate and balance-sheet liquidity are balanced",
    label: "Neutral",
    sinceDate: null,
    tone: "neutral",
  };
};

const computeFiscalTile = (
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>
): EconomicDashboardPolicyTile => {
  const fiscalYoys: number[] = [];
  for (const [sid, neg] of [
    ["MTSO133FMS", false],
    ["MTSDS133FMS", true],
  ] as const) {
    const rolling = computeRolling12mPoints(
      macroSeries.get(sid)?.points ?? [],
      neg
    );
    const cur = rolling.at(-1);
    const prev = rolling.at(-13);
    if (cur !== undefined && prev !== undefined && prev.value > 0) {
      fiscalYoys.push(((cur.value - prev.value) / prev.value) * 100);
    }
  }
  if (fiscalYoys.length === 0) {
    return {
      detail: "Needs 24 months of Treasury monthly outlays/deficit data",
      label: "Insufficient data",
      sinceDate: null,
      tone: "neutral",
    };
  }
  const avg = fiscalYoys.reduce((a, b) => a + b, 0) / fiscalYoys.length;
  const sign = avg >= 0 ? "+" : "";
  if (avg > 2) {
    return {
      detail: `12M federal spending/deficit pace ${sign}${avg.toFixed(1)}% YoY`,
      label: "Expansionary",
      sinceDate: null,
      tone: "positive",
    };
  }
  if (avg < -2) {
    return {
      detail: `12M federal spending/deficit pace ${avg.toFixed(1)}% YoY`,
      label: "Contractionary",
      sinceDate: null,
      tone: "negative",
    };
  }
  return {
    detail: `12M federal spending/deficit pace ${sign}${avg.toFixed(1)}% YoY`,
    label: "Neutral",
    sinceDate: null,
    tone: "neutral",
  };
};

const computePolicyStrip = (
  spyTrend: EconomicDashboardSpyTrend,
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>,
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>
): EconomicDashboardOutput["summary"]["policyStrip"] => ({
  fedPolicy: computeFedTile(dailySeries, macroSeries),
  fiscalPolicy: computeFiscalTile(macroSeries),
  riskTolerance: computeRiskTile(dailySeries),
  spyTrend: {
    detail:
      spyTrend.sinceDate === null
        ? "Needs at least 200 SPY daily closes"
        : `Rule-based 50D/200D SPY trend since ${spyTrend.sinceDate}`,
    label: spyTrend.currentSignal,
    sinceDate: spyTrend.sinceDate,
    tone:
      spyTrend.currentSignal === "Bullish"
        ? "positive"
        : spyTrend.currentSignal === "Bearish"
          ? "negative"
          : "neutral",
  },
});

const formatSentimentLatest = (
  value: number,
  format: SentimentInputDefinition["format"]
): string => {
  if (format === "num1") return value.toFixed(1);
  if (format === "num2") return value.toFixed(2);
  if (format === "pct_level") return `${value.toFixed(1)}%`;
  const sign = value > 0 ? "+" : "";
  if (format === "pts_signed") return `${sign}${value.toFixed(1)} pts`;
  return `${sign}${value.toFixed(1)}%`;
};

const resolveSentimentWeekly = (
  def: SentimentInputDefinition,
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>,
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>,
  cotEs: readonly RawCotEsPoint[]
): readonly DatePoint[] => {
  const s = def.source;
  if (s.type === "macro_level") {
    return resampleWeekly(macroSeries.get(s.seriesId)?.points ?? []);
  }
  if (s.type === "macro_yoy_pts") {
    const monthly = resampleMonthly(
      macroSeries.get(s.seriesId)?.points ?? [],
      0
    );
    const byMonth = new Map(monthly.map((m) => [m.month, m]));
    const out: DatePoint[] = [];
    for (const m of monthly) {
      const yr = Number(m.month.slice(0, 4)) - 1;
      const prev = byMonth.get(`${yr}-${m.month.slice(5, 7)}`);
      if (prev !== undefined) {
        out.push({ date: m.date, value: m.value - prev.value });
      }
    }
    return resampleWeekly(out);
  }
  if (s.type === "macro_yoy_pct") {
    const weekly = resampleWeekly(macroSeries.get(s.seriesId)?.points ?? []);
    const out: DatePoint[] = [];
    for (let i = 52; i < weekly.length; i += 1) {
      const cur = weekly[i] as DatePoint;
      const prev = weekly[i - 52] as DatePoint;
      if (prev.value > 0) {
        out.push({
          date: cur.date,
          value: ((cur.value - prev.value) / prev.value) * 100,
        });
      }
    }
    return out;
  }
  if (s.type === "daily_vs_ma52") {
    return computeDeviationFromMa52(
      resampleWeekly(dailySeries.get(s.seriesId) ?? [])
    );
  }
  if (s.type === "daily_ratio_vs_ma52") {
    const ratio = computeRatioPoints(
      dailySeries.get(s.numerator) ?? [],
      dailySeries.get(s.denominator) ?? []
    );
    return computeDeviationFromMa52(resampleWeekly(ratio));
  }
  if (s.type === "daily_level") {
    return resampleWeekly(dailySeries.get(s.seriesId) ?? []);
  }
  if (s.type === "daily_ratio_level") {
    return resampleWeekly(
      computeRatioPoints(
        dailySeries.get(s.numerator) ?? [],
        dailySeries.get(s.denominator) ?? []
      )
    );
  }
  const cotPts: DatePoint[] = [];
  for (const row of cotEs) {
    if (
      row.assetManagerLong !== null &&
      row.assetManagerShort !== null &&
      row.openInterest !== null &&
      row.openInterest > 0
    ) {
      const pct =
        ((row.assetManagerLong - row.assetManagerShort) / row.openInterest) *
        100;
      cotPts.push({ date: row.reportDate, value: pct });
    }
  }
  return resampleWeekly(cotPts);
};

const latestScoreAtWeek = (
  scores: ReadonlyMap<string, number>,
  week: string,
  maxAgeDays: number
): number | null => {
  const direct = scores.get(week);
  if (direct !== undefined) return direct;
  let bestDate: string | null = null;
  let bestVal: number | null = null;
  for (const [d, v] of scores.entries()) {
    if (d <= week && (bestDate === null || d > bestDate)) {
      bestDate = d;
      bestVal = v;
    }
  }
  if (bestDate === null || daysBetween(bestDate, week) > maxAgeDays) {
    return null;
  }
  return bestVal;
};

const interpretGap = (
  val: number | null,
  first: string,
  second: string
): string => {
  if (val === null)
    return `Needs stored scores for both ${first} and ${second}.`;
  if (Math.abs(val) <= 10) return `${first} and ${second} are roughly in sync.`;
  return val > 10
    ? `${first} sentiment runs notably more optimistic than ${second}.`
    : `${first} sentiment runs notably more cautious than ${second}.`;
};

const sentimentTrendSummary = (
  overallScore: number | null,
  moodLabel: string,
  change13w: number | null
): string => {
  if (overallScore === null) {
    return "Weekly sentiment composite requires at least 26 weeks of stored history across two cohorts.";
  }
  if (change13w === null) {
    return `Current reading is ${overallScore} (${moodLabel.toLowerCase()}).`;
  }
  if (change13w <= -5) {
    return `Falling toward fear (${change13w} pts over the last 13 weeks).`;
  }
  if (change13w >= 5) {
    return `Rising toward greed (+${change13w} pts over the last 13 weeks).`;
  }
  return `Holding steady (${change13w >= 0 ? "+" : ""}${change13w} pts over the last 13 weeks).`;
};

const MIN_SENTIMENT_SAMPLES = {
  daily: 26,
  monthly: 6,
  quarterly: 4,
  weekly: 26,
} as const;

const computeSentimentSection = (
  asOf: string,
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>,
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>,
  cotEs: readonly RawCotEsPoint[]
): EconomicDashboardSentiment => {
  const inputScoresById = new Map<string, ReadonlyMap<string, number>>();
  const inputLatestById = new Map<
    string,
    Readonly<{ asOf: string; value: number }>
  >();
  const allWeeksSet = new Set<string>();

  for (const def of SENTIMENT_INPUT_CATALOG) {
    const weekly = resolveSentimentWeekly(def, macroSeries, dailySeries, cotEs);
    const last = weekly.at(-1);
    if (last !== undefined) {
      inputLatestById.set(def.id, { asOf: last.date, value: last.value });
    }
    const scored = scoreWeeklySeries(
      weekly,
      def.higherIsBullish,
      MIN_SENTIMENT_SAMPLES[def.frequency]
    );
    inputScoresById.set(def.id, scored);
    for (const w of scored.keys()) allWeeksSet.add(w);
  }

  const allWeeks = [...allWeeksSet].sort((a, b) => a.localeCompare(b));
  const lastGridWeek = allWeeks.at(-1) ?? weekEndFriday(asOf);
  const spyWeeklyMap = new Map(
    resampleWeekly(dailySeries.get("SPY") ?? []).map((p) => [p.date, p.value])
  );

  const compositeHistory: { score: number; week: string }[] = [];
  const cohortLatestScores = new Map<string, number | null>();

  for (const week of allWeeks) {
    const cohortValues: number[] = [];
    for (const cohort of COHORT_METADATA) {
      const defs = SENTIMENT_INPUT_CATALOG.filter(
        (d) => d.cohort === cohort.id
      );
      const vals: number[] = [];
      for (const def of defs) {
        const scores = inputScoresById.get(def.id) as ReadonlyMap<
          string,
          number
        >;
        const v = latestScoreAtWeek(
          scores,
          week,
          STALENESS_MAX_AGE_DAYS[def.frequency]
        );
        if (v !== null) vals.push(v);
      }
      const cohortScore =
        vals.length >= 2
          ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)
          : null;
      if (week === lastGridWeek) cohortLatestScores.set(cohort.id, cohortScore);
      if (cohortScore !== null) cohortValues.push(cohortScore);
    }
    if (cohortValues.length >= 2) {
      compositeHistory.push({
        score: Math.round(
          cohortValues.reduce((a, b) => a + b, 0) / cohortValues.length
        ),
        week,
      });
    }
  }

  const latestComposite = compositeHistory.at(-1) ?? null;
  const prevComposite = compositeHistory.at(-2) ?? null;
  const w13Composite = compositeHistory.at(-14) ?? null;
  const overallScore = latestComposite?.score ?? null;
  const overallMood = moodFromScore(overallScore);
  const wowChange =
    overallScore === null || prevComposite === null
      ? null
      : overallScore - prevComposite.score;
  const change13w =
    overallScore === null || w13Composite === null
      ? null
      : overallScore - w13Composite.score;
  const percentile =
    overallScore === null
      ? null
      : computePercentile(
          compositeHistory.map((h) => h.score),
          overallScore
        );

  const cohorts: EconomicDashboardSentimentCohort[] = COHORT_METADATA.map(
    (meta) => {
      const defs = SENTIMENT_INPUT_CATALOG.filter((d) => d.cohort === meta.id);
      const inputs = defs.map((def) => {
        const latest = inputLatestById.get(def.id);
        const scores = inputScoresById.get(def.id) as ReadonlyMap<
          string,
          number
        >;
        const score = latestScoreAtWeek(
          scores,
          lastGridWeek,
          STALENESS_MAX_AGE_DAYS[def.frequency]
        );
        const stale =
          latest !== undefined &&
          daysBetween(latest.asOf, asOf) >
            STALENESS_MAX_AGE_DAYS[def.frequency];
        const tone: EconomicDashboardTone =
          score === null
            ? "neutral"
            : score < 45
              ? "negative"
              : score > 55
                ? "positive"
                : "neutral";
        return {
          asOf: latest?.asOf ?? null,
          description: def.description,
          id: def.id,
          latestDisplay:
            latest === undefined
              ? "No stored data"
              : formatSentimentLatest(latest.value, def.format),
          name: def.name,
          score,
          stale,
          tone,
        };
      });
      const score = cohortLatestScores.get(meta.id) ?? null;
      const mood = moodFromScore(score);
      return {
        description: meta.description,
        id: meta.id,
        inputs,
        moodLabel: mood.label,
        moodTone: mood.tone,
        name: meta.name,
        score,
      };
    }
  );

  const mainScore = cohortLatestScores.get("main_street") ?? null;
  const top1Score = cohortLatestScores.get("top_1_pct") ?? null;
  const retailScore = cohortLatestScores.get("retail") ?? null;
  const instScore = cohortLatestScores.get("institutions") ?? null;
  const kGapVal =
    top1Score === null || mainScore === null ? null : top1Score - mainScore;
  const smartGapVal =
    instScore === null || retailScore === null ? null : instScore - retailScore;

  const gaps: EconomicDashboardSentimentGap[] = [
    {
      id: "k_gap",
      interpretation: interpretGap(kGapVal, "Top 1%", "Main Street"),
      name: "K-gap (Top 1% - Main St.)",
      value: kGapVal,
    },
    {
      id: "smart_money_gap",
      interpretation: interpretGap(smartGapVal, "Institutions", "Retail"),
      name: "Smart-money gap (Inst. - Retail)",
      value: smartGapVal,
    },
  ];

  const series2y = compositeHistory.slice(-104).map((item) => {
    const spy = spyWeeklyMap.get(item.week);
    return {
      sentiment: item.score,
      spyClose: spy === undefined ? null : Number(spy.toFixed(2)),
      weekEnd: item.week,
    };
  });

  return {
    asOfWeek: latestComposite?.week ?? null,
    change13w,
    cohorts,
    gaps,
    moodLabel: overallMood.label,
    moodTone: overallMood.tone,
    percentile,
    score: overallScore,
    series2y,
    trendSummary: sentimentTrendSummary(
      overallScore,
      overallMood.label,
      change13w
    ),
    wowChange,
  };
};

const enrichCalendarEvents = (
  asOf: string,
  rawEvents: readonly RawCalendarEventInput[],
  indicatorBySeriesId: ReadonlyMap<string, IndicatorEvalResult>
): EconomicDashboardCalendar => {
  const thisMonday = mondayOfWeek(asOf);
  const thisSunday = addDays(thisMonday, 6);
  const nextMonday = addDays(thisMonday, 7);
  const nextSunday = addDays(thisMonday, 13);

  const seen = new Set<string>();
  const thisWeek: EconomicDashboardCalendarRow[] = [];
  const nextWeek: EconomicDashboardCalendarRow[] = [];

  const sorted = [...rawEvents].sort(
    (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)
  );

  for (const ev of sorted) {
    if (ev.date < thisMonday || ev.date > nextSunday) continue;
    const dedupeKey = `${ev.date}|${ev.name.trim().toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rule = CALENDAR_RELEASE_RULES.find((r) => r.pattern.test(ev.name));
    const matched =
      rule === undefined ? undefined : indicatorBySeriesId.get(rule.seriesId);

    const row: EconomicDashboardCalendarRow = {
      date: ev.date,
      id: `${ev.date}_${ev.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .slice(0, 40)}_${seen.size}`,
      lastDisplay: matched?.latestDisplay ?? "No matched macro series",
      name: ev.name,
      pillars: rule ? [...rule.pillars] : [],
      priorDisplay: matched?.priorDisplay ?? null,
      source: ev.source,
      timeEt: ev.time ?? rule?.timeEt ?? "Time unscheduled",
      trendLabel: matched?.trendLabel ?? "Scheduled event",
      trendTone: matched?.trendTone ?? "neutral",
      why:
        rule?.why ??
        "Scheduled macro or Treasury release recorded in Vertex event feeds.",
    };

    if (ev.date <= thisSunday) {
      thisWeek.push(row);
    } else {
      nextWeek.push(row);
    }
  }

  return {
    nextWeek,
    nextWeekLabel: formatWeekLabel(nextMonday),
    thisWeek,
    thisWeekLabel: formatWeekLabel(thisMonday),
  };
};

interface PillarScoreMaps {
  readonly dataByMonth: ReadonlyMap<
    EconomicDashboardPillarId,
    Map<string, number | null>
  >;
  readonly displayByMonth: ReadonlyMap<
    EconomicDashboardPillarId,
    Map<string, number | null>
  >;
  readonly marketByMonth: ReadonlyMap<
    EconomicDashboardPillarId,
    Map<string, number | null>
  >;
}

const scoreMonthForPillar = (
  defs: readonly IndicatorDefinition[],
  evalById: ReadonlyMap<string, IndicatorEvalResult>,
  month: string
): Readonly<{
  combined: number | null;
  dataAvg: number | null;
  marketAvg: number | null;
}> => {
  let dataWeightedSum = 0;
  let dataWeightTotal = 0;
  let marketWeightedSum = 0;
  let marketWeightTotal = 0;

  for (const def of defs) {
    const score = evalById.get(def.id)?.monthlyScores.get(month);
    if (score === undefined) continue;
    if (def.section === "leading" || def.section === "lagging") {
      const w = def.weight * (def.section === "leading" ? 2 : 1);
      dataWeightedSum += score * w;
      dataWeightTotal += w;
    } else if (def.section === "market") {
      marketWeightedSum += score * def.weight;
      marketWeightTotal += def.weight;
    }
  }

  const dataAvg =
    dataWeightTotal > 0 ? dataWeightedSum / dataWeightTotal : null;
  const marketAvg =
    marketWeightTotal > 0 ? marketWeightedSum / marketWeightTotal : null;
  const combined =
    dataAvg !== null && marketAvg !== null
      ? 0.6 * marketAvg + 0.4 * dataAvg
      : (marketAvg ?? dataAvg);
  return { combined, dataAvg, marketAvg };
};

const buildIndexSeries = (
  allMonths: readonly string[],
  evalById: ReadonlyMap<string, IndicatorEvalResult>,
  spyMonthlyMap: ReadonlyMap<string, number>
): Readonly<{
  indexSeries: EconomicDashboardIndexPoint[];
  maps: PillarScoreMaps;
}> => {
  const dataByMonth = new Map<
    EconomicDashboardPillarId,
    Map<string, number | null>
  >();
  const marketByMonth = new Map<
    EconomicDashboardPillarId,
    Map<string, number | null>
  >();
  const displayByMonth = new Map<
    EconomicDashboardPillarId,
    Map<string, number | null>
  >();
  for (const p of ECONOMIC_DASHBOARD_PILLAR_IDS) {
    dataByMonth.set(p, new Map());
    marketByMonth.set(p, new Map());
    displayByMonth.set(p, new Map());
  }

  const laggingDefs = INDICATOR_CATALOG.filter((d) => d.section === "lagging");
  const defsByPillar = new Map<
    EconomicDashboardPillarId,
    IndicatorDefinition[]
  >(
    PILLAR_METADATA.map((meta) => [
      meta.id,
      INDICATOR_CATALOG.filter((d) => d.pillar === meta.id),
    ])
  );
  const indexSeries: EconomicDashboardIndexPoint[] = [];

  for (let mIdx = 0; mIdx < allMonths.length; mIdx += 1) {
    const month = allMonths[mIdx] as string;
    const isLatestMonth = mIdx === allMonths.length - 1;
    let laggingReported = 0;
    if (isLatestMonth) {
      for (const def of laggingDefs) {
        if (evalById.get(def.id)?.monthlyScores.has(month))
          laggingReported += 1;
      }
    }
    const isInitial =
      isLatestMonth && laggingReported / laggingDefs.length < 0.6;

    const pillarScoresObj: Record<EconomicDashboardPillarId, number | null> = {
      Growth: null,
      Housing: null,
      Inflation: null,
      Labor: null,
      Liquidity: null,
    };
    const activeComposite: number[] = [];

    for (const meta of PILLAR_METADATA) {
      const { combined, dataAvg, marketAvg } = scoreMonthForPillar(
        defsByPillar.get(meta.id) as IndicatorDefinition[],
        evalById,
        month
      );
      (dataByMonth.get(meta.id) as Map<string, number | null>).set(
        month,
        dataAvg
      );
      (marketByMonth.get(meta.id) as Map<string, number | null>).set(
        month,
        marketAvg
      );

      const displayScore =
        combined === null
          ? null
          : meta.invertedForComposite
            ? Math.round(50 - 50 * combined)
            : Math.round(50 + 50 * combined);
      (displayByMonth.get(meta.id) as Map<string, number | null>).set(
        month,
        displayScore
      );
      pillarScoresObj[meta.id] = displayScore;
      if (combined !== null) activeComposite.push(combined);
    }

    const composite =
      activeComposite.length >= 3
        ? Math.round(
            50 +
              (50 * activeComposite.reduce((a, b) => a + b, 0)) /
                activeComposite.length
          )
        : null;

    const spyMonthVal = spyMonthlyMap.get(month);
    indexSeries.push({
      composite,
      isInitial,
      month,
      pillars: pillarScoresObj,
      spyClose:
        spyMonthVal === undefined ? null : Number(spyMonthVal.toFixed(2)),
    });
  }

  return {
    indexSeries,
    maps: { dataByMonth, displayByMonth, marketByMonth },
  };
};

const buildIndicatorRows = (
  defs: readonly IndicatorDefinition[],
  evalById: ReadonlyMap<string, IndicatorEvalResult>,
  asOf: string
): EconomicDashboardIndicatorRow[] =>
  defs.map((def) => {
    const ev = evalById.get(def.id) as IndicatorEvalResult;
    const ageDays =
      ev.latestDate === null
        ? null
        : Math.max(0, daysBetween(ev.latestDate, asOf));
    const stale =
      ageDays !== null && ageDays > STALENESS_MAX_AGE_DAYS[def.frequency];
    return {
      ageDays,
      asOf: ev.latestMonth,
      description: def.description,
      id: def.id,
      latestDisplay: ev.latestDisplay,
      name: def.name,
      priorDisplay: ev.priorDisplay,
      seriesId: def.seriesId,
      stale,
      trendLabel: ev.trendLabel,
      trendTone: ev.trendTone,
      unit: def.unit,
    };
  });

const buildPillarBaseEffects = (
  pillar: EconomicDashboardPillarId,
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>,
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>,
  netLiquidity: readonly DatePoint[]
): EconomicDashboardBaseEffect[] => {
  const baseEffects: EconomicDashboardBaseEffect[] = [];
  for (const beDef of BASE_EFFECT_DEFINITIONS.filter(
    (b) => b.pillar === pillar
  )) {
    const resolved = resolveSourcePoints(
      beDef.source,
      macroSeries,
      dailySeries,
      netLiquidity
    );
    const computed = computeBaseEffect(beDef.name, resolved.points, beDef.mode);
    if (computed !== null) baseEffects.push(computed);
  }
  if (pillar === "Labor") {
    const sahmPts = macroSeries.get("SAHMREALTIME")?.points ?? [];
    const latestSahm = [...sahmPts]
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1);
    if (latestSahm !== undefined) {
      const dist = 0.5 - latestSahm.value;
      baseEffects.push({
        currentDisplay: latestSahm.value.toFixed(2),
        name: "Sahm Rule",
        note:
          dist > 0
            ? `Reads ${latestSahm.value.toFixed(2)} as of ${latestSahm.date} (${dist.toFixed(2)} below the 0.50 recession trigger).`
            : `Reads ${latestSahm.value.toFixed(2)} as of ${latestSahm.date} (at or above the 0.50 historical recession trigger).`,
        watchMonth: null,
      });
    }
  }
  return baseEffects;
};

const buildPillarDetail = (
  meta: PillarMeta,
  args: Readonly<{
    asOf: string;
    dailySeries: ReadonlyMap<string, readonly DatePoint[]>;
    evalById: ReadonlyMap<string, IndicatorEvalResult>;
    indexSeries: readonly EconomicDashboardIndexPoint[];
    latestMonth: string | null;
    macroSeries: ReadonlyMap<string, RawMacroSeriesInput>;
    maps: PillarScoreMaps;
    netLiquidity: readonly DatePoint[];
    p3Month: string | null;
    prevMonth: string | null;
  }>
): EconomicDashboardPillar => {
  const defs = INDICATOR_CATALOG.filter((d) => d.pillar === meta.id);
  const displayMap = args.maps.displayByMonth.get(meta.id) as Map<
    string,
    number | null
  >;
  const dataMap = args.maps.dataByMonth.get(meta.id) as Map<
    string,
    number | null
  >;
  const marketMap = args.maps.marketByMonth.get(meta.id) as Map<
    string,
    number | null
  >;
  const score =
    args.latestMonth === null
      ? null
      : (displayMap.get(args.latestMonth) ?? null);
  const prevScore =
    args.prevMonth === null ? null : (displayMap.get(args.prevMonth) ?? null);
  const p3Score =
    args.p3Month === null ? null : (displayMap.get(args.p3Month) ?? null);
  const historyValues = [...displayMap.values()].filter(
    (v): v is number => v !== null
  );
  const percentile =
    score === null ? null : computePercentile(historyValues, score);

  const dataVal =
    args.latestMonth === null ? null : (dataMap.get(args.latestMonth) ?? null);
  const marketVal =
    args.latestMonth === null
      ? null
      : (marketMap.get(args.latestMonth) ?? null);
  const dataDir = directionLabel(meta.id, dataVal);
  const marketDir = directionLabel(meta.id, marketVal);
  const verdict = computeVerdict(dataVal, marketVal);
  const st = pillarStatusFromScore(meta.id, score);

  const awaitingRelease =
    args.latestMonth !== null &&
    marketVal !== null &&
    isAwaitingRelease(dataMap, args.latestMonth);

  const summary = awaitingRelease
    ? `Official ${meta.title.toLowerCase()} reports for ${monthLabel(args.latestMonth)} are not published yet; market pricing signals ${marketDir.label.toLowerCase()}.`
    : verdict === "Insufficient data"
      ? `Stored ${meta.title.toLowerCase()} series do not yet cover both official reports and market pricing.`
      : verdict === "Aligned"
        ? `Official ${meta.title.toLowerCase()} reports are ${dataDir.label.toLowerCase()}, and market pricing agrees (${marketDir.label.toLowerCase()}).`
        : `Official ${meta.title.toLowerCase()} reports are ${dataDir.label.toLowerCase()}, while market pricing signals ${marketDir.label.toLowerCase()} (divergent).`;

  const leadingRows = buildIndicatorRows(
    defs.filter((d) => d.section === "leading"),
    args.evalById,
    args.asOf
  );
  const laggingRows = buildIndicatorRows(
    defs.filter((d) => d.section === "lagging"),
    args.evalById,
    args.asOf
  );
  const marketRows = buildIndicatorRows(
    defs.filter((d) => d.section === "market"),
    args.evalById,
    args.asOf
  );
  const fedRows = buildIndicatorRows(
    defs.filter((d) => d.section === "fed"),
    args.evalById,
    args.asOf
  );

  const sections: EconomicDashboardPillar["sections"] = [
    {
      groups: [
        { name: "Leading", rows: leadingRows },
        { name: "Lagging & coincident", rows: laggingRows },
      ],
      note: "Lagging official releases weighted by market sensitivity; leading indicators count 2x.",
      title: "Economic data",
    },
    {
      groups: [{ name: null, rows: marketRows }],
      note: "Leading market-based rates, spreads, and ETF ratios (60% pillar weight).",
      title: "Market pricing",
    },
  ];
  if (fedRows.length > 0) {
    sections.push({
      groups: [{ name: null, rows: fedRows }],
      note: "Policy rate, 2-year market rate path, and Federal Reserve balance sheet.",
      title: "Federal Reserve",
    });
  }

  const allRows = [...leadingRows, ...laggingRows, ...marketRows, ...fedRows];
  return {
    baseEffects: buildPillarBaseEffects(
      meta.id,
      args.macroSeries,
      args.dailySeries,
      args.netLiquidity
    ),
    dataDirection: dataDir.label,
    dataTone: dataDir.tone,
    id: meta.id,
    invertedForComposite: meta.invertedForComposite,
    marketDirection: marketDir.label,
    marketTone: marketDir.tone,
    momChange: score === null || prevScore === null ? null : score - prevScore,
    percentile,
    score,
    sections,
    series24m: args.indexSeries.slice(-24).map((pt) => ({
      isInitial: pt.isInitial,
      month: pt.month,
      score: pt.pillars[meta.id],
    })),
    sparkline12m: args.indexSeries.slice(-12).map((pt) => pt.pillars[meta.id]),
    staleCount: allRows.filter((r) => r.stale).length,
    statusLabel: st.label,
    statusTone: st.tone,
    subtitle: meta.subtitle,
    summary,
    threeMonthChange:
      score === null || p3Score === null ? null : score - p3Score,
    title: meta.title,
    verdict,
  };
};

const computeCompositeStreak = (
  validComposite: readonly (EconomicDashboardIndexPoint & {
    composite: number;
  })[]
): Readonly<{
  direction: EconomicDashboardStreakDirection;
  months: number;
}> => {
  const latest = validComposite.at(-1);
  if (latest === undefined) return { direction: "none", months: 0 };
  if (latest.composite === 50) return { direction: "neutral", months: 1 };
  const above = latest.composite > 50;
  let months = 0;
  for (let i = validComposite.length - 1; i >= 0; i -= 1) {
    const item = validComposite[i] as { composite: number };
    if (item.composite === 50 || item.composite > 50 !== above) {
      break;
    }
    months += 1;
  }
  return { direction: above ? "above" : "below", months };
};

export const computeEconomicDashboard = (
  input: ComputeEconomicDashboardInput
): EconomicDashboardOutput => {
  const { asOf, cotEs, dailySeries, generatedAt, macroSeries } = input;
  const sourceNotices: string[] = [...(input.sourceNotices ?? [])];
  if (input.openbbError !== undefined) sourceNotices.push(input.openbbError);
  if (input.marketDailyError !== undefined) {
    sourceNotices.push(input.marketDailyError);
  }

  const walclEntry = macroSeries.get("WALCL");
  const tgaEntry = macroSeries.get("TGA");
  const rrpEntry = macroSeries.get("RRP");
  const netLiquidity = computeNetLiquidityPoints(
    walclEntry?.points ?? [],
    tgaEntry?.points ?? [],
    rrpEntry?.points ?? [],
    walclEntry?.unit ?? null,
    tgaEntry?.unit ?? null,
    rrpEntry?.unit ?? null
  );

  const evalById = new Map<string, IndicatorEvalResult>();
  const evalBySeriesId = new Map<string, IndicatorEvalResult>();
  const allMonthsSet = new Set<string>();

  for (const def of INDICATOR_CATALOG) {
    const resolved = resolveSourcePoints(
      def.source,
      macroSeries,
      dailySeries,
      netLiquidity
    );
    const maxLocf = def.frequency === "quarterly" ? 2 : 0;
    const result = evaluateIndicator(
      resolved.points,
      def.kind,
      def.higherIsGood,
      def.format,
      maxLocf,
      resolved.unit,
      asOf.slice(0, 7)
    );
    evalById.set(def.id, result);
    if (!evalBySeriesId.has(def.seriesId)) {
      evalBySeriesId.set(def.seriesId, result);
    }
    for (const m of result.monthlyScores.keys()) allMonthsSet.add(m);
  }

  const allMonths = [...allMonthsSet].sort((a, b) => a.localeCompare(b));
  const spyMonthlyMap = new Map(
    resampleMonthly(dailySeries.get("SPY") ?? []).map((p) => [p.month, p.value])
  );
  const { indexSeries, maps } = buildIndexSeries(
    allMonths,
    evalById,
    spyMonthlyMap
  );

  const latestMonth = allMonths.at(-1) ?? null;
  const prevMonth = allMonths.at(-2) ?? null;
  const p3Month = allMonths.at(-4) ?? null;

  const pillars = PILLAR_METADATA.map((meta) =>
    buildPillarDetail(meta, {
      asOf,
      dailySeries,
      evalById,
      indexSeries,
      latestMonth,
      macroSeries,
      maps,
      netLiquidity,
      p3Month,
      prevMonth,
    })
  );

  const validComposite = indexSeries.filter(
    (pt): pt is EconomicDashboardIndexPoint & { composite: number } =>
      pt.composite !== null
  );
  const latestIdxPt = validComposite.at(-1) ?? null;
  const priorIdxPt = validComposite.at(-2) ?? null;
  const p3IdxPt = validComposite.at(-4) ?? null;
  const indexScore = latestIdxPt?.composite ?? null;
  const indexLabel: EconomicDashboardIndexLabel =
    indexScore === null
      ? "Insufficient data"
      : indexScore > 50
        ? "Expansion"
        : indexScore < 50
          ? "Contraction"
          : "Neutral";
  const streak = computeCompositeStreak(validComposite);

  const readMap = (
    byPillar: ReadonlyMap<
      EconomicDashboardPillarId,
      Map<string, number | null>
    >,
    pillar: EconomicDashboardPillarId
  ): number | null =>
    latestMonth === null
      ? null
      : ((byPillar.get(pillar) as Map<string, number | null>).get(
          latestMonth
        ) ?? null);
  const growthData = readMap(maps.dataByMonth, "Growth");
  const inflData = readMap(maps.dataByMonth, "Inflation");
  const growthMarket = readMap(maps.marketByMonth, "Growth");
  const inflMarket = readMap(maps.marketByMonth, "Inflation");
  const isPending = (pillar: EconomicDashboardPillarId): boolean =>
    latestMonth !== null &&
    isAwaitingRelease(
      maps.dataByMonth.get(pillar) as Map<string, number | null>,
      latestMonth
    );
  // Each side needs a current score or a recent one; a side without either is missing history.
  const awaitingMonth =
    (growthData === null || inflData === null) &&
    (growthData !== null || isPending("Growth")) &&
    (inflData !== null || isPending("Inflation"))
      ? latestMonth
      : null;

  const biggestMoves: EconomicDashboardBiggestMove[] = pillars
    .filter(
      (p): p is EconomicDashboardPillar & { momChange: number } =>
        p.momChange !== null && Math.abs(p.momChange) >= 3
    )
    .sort((a, b) => Math.abs(b.momChange) - Math.abs(a.momChange))
    .slice(0, 3)
    .map((p) => ({
      favorable: p.invertedForComposite ? p.momChange < 0 : p.momChange > 0,
      momChange: p.momChange,
      pillar: p.id,
    }));

  const spyTrend = computeSpyTrend(dailySeries.get("SPY") ?? [], asOf);
  const policyStrip = computePolicyStrip(spyTrend, dailySeries, macroSeries);
  const sentiment = computeSentimentSection(
    asOf,
    macroSeries,
    dailySeries,
    cotEs
  );
  const calendar = enrichCalendarEvents(
    asOf,
    input.calendarEvents,
    evalBySeriesId
  );

  const computedPillarCount = pillars.filter((p) => p.score !== null).length;
  const bothReposErrored =
    input.openbbError !== undefined && input.marketDailyError !== undefined;
  let status: EconomicDashboardStatus;
  if (
    bothReposErrored ||
    (computedPillarCount === 0 && sentiment.score === null)
  ) {
    status = "no_data";
  } else if (
    computedPillarCount === 5 &&
    sentiment.score !== null &&
    input.openbbError === undefined &&
    input.marketDailyError === undefined
  ) {
    status = "ready";
  } else {
    status = "partial";
  }

  return {
    asOf,
    calendar,
    generatedAt,
    indexSeries,
    pillars,
    researchOnlyNote: ECONOMIC_DASHBOARD_RESEARCH_ONLY_NOTE,
    sentiment,
    sourceNotices,
    spyTrend,
    status,
    summary: {
      biggestMoves,
      headline: buildTwoViewHeadline(
        growthData,
        inflData,
        growthMarket,
        inflMarket,
        awaitingMonth
      ),
      indexLabel,
      indexScore,
      isInitial: latestIdxPt?.isInitial ?? false,
      latestMonth: latestIdxPt?.month ?? null,
      momChange:
        indexScore === null || priorIdxPt === null
          ? null
          : indexScore - priorIdxPt.composite,
      policyStrip,
      priorScore: priorIdxPt?.composite ?? null,
      regime: computeMacroRegime(
        growthMarket ?? growthData,
        inflMarket ?? inflData
      ),
      streakDirection: streak.direction,
      streakMonths: streak.months,
      threeMonthsAgoScore: p3IdxPt?.composite ?? null,
    },
  };
};

export const unavailableEconomicDashboard = (
  asOf: string,
  generatedAt: string,
  reason: string
): EconomicDashboardOutput =>
  computeEconomicDashboard({
    asOf,
    calendarEvents: [],
    cotEs: [],
    dailySeries: new Map(),
    generatedAt,
    macroSeries: new Map(),
    marketDailyError: reason,
    openbbError: reason,
  });
