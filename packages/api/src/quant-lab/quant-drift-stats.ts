// Research-only statistical drift and online change-point diagnostics for forward paper monitoring:
// 1. Two-sample distribution drift (baseline backtest vs paper forward returns):
//    - Kolmogorov-Smirnov two-sample statistic D and asymptotic p-value (Stephens adjustment)
//    - Population Stability Index (PSI) across baseline quantile bins
//    - Exact 1D Wasserstein-1 (Earth Mover's) distance and baseline-std effect size
// 2. Strictly causal online change-point detection on the paper forward return stream:
//    - Page-Hinkley sequential test (Page 1954) for downward degradation and upward shift
//    - ADWIN-style adaptive window mean-shift detector (Bifet & Gavalda 2007 Bernstein bound)
//
// Advisory research diagnostics only. Paper data only: never places orders, modifies risk gates,
// or changes alert thresholds on its own.

import { at, hasSpread, mean, sorted, stdev } from "./quant-arrays.ts";

export const DRIFT_DIST_MIN_SAMPLES = 10;
export const STREAM_DRIFT_MIN_OBSERVATIONS = 10;
const DEFAULT_PAGE_HINKLEY_DELTA = 0.05;
const DEFAULT_PAGE_HINKLEY_THRESHOLD = 10;
const DEFAULT_ADWIN_CONFIDENCE_DELTA = 0.02;
const DEFAULT_ADWIN_MIN_SUBWINDOW = 5;
const ADWIN_MAX_WINDOW = 250;
const PSI_MAX_BINS = 10;
const PSI_MIN_PER_BIN = 5;
const PSI_LAPLACE_PSEUDOCOUNT = 0.5;
const KS_SERIES_TERMS = 100;

export type EquityPoint = Readonly<{ t: number; equity: number }>;
export type TimedReturn = Readonly<{ t: number; r: number }>;
export type PsiBand = "stable" | "moderate" | "significant";
export type DistributionDriftLevel = "ok" | "warn" | "alert";
export type PageHinkleyDirection = "degradation" | "improvement" | "none";

export type DistributionDriftResult = Readonly<{
  baselineSamples: number;
  forwardSamples: number;
  ksStatistic: number;
  ksPValue: number;
  psi: number;
  psiBins: number;
  psiBand: PsiBand;
  wasserstein: number;
  normalizedWasserstein: number | null;
  level: DistributionDriftLevel;
}>;

export type PageHinkleyResult = Readonly<{
  sample: number;
  delta: number;
  threshold: number;
  scaleStd: number;
  detected: boolean;
  direction: PageHinkleyDirection;
  changeIndex: number | null;
  changeAt: number | null;
  maxDownwardScore: number;
  maxUpwardScore: number;
}>;

export type AdwinResult = Readonly<{
  sample: number;
  confidenceDelta: number;
  detected: boolean;
  splitIndex: number | null;
  changeAt: number | null;
  priorMean: number | null;
  recentMean: number | null;
  meanDelta: number | null;
  bound: number | null;
}>;

export type StatisticalDriftDiagnostics = Readonly<{
  advisoryOnly: true;
  distribution: DistributionDriftResult | null;
  distributionReason: string | null;
  pageHinkley: PageHinkleyResult | null;
  pageHinkleyReason: string | null;
  adwin: AdwinResult | null;
  adwinReason: string | null;
}>;

/** Convert positive equity observations into simple per-period timed returns. */
export const timedReturnsFromEquity = (
  points: readonly EquityPoint[]
): TimedReturn[] => {
  const result: TimedReturn[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const prev = at(points, i - 1);
    const curr = at(points, i);
    if (
      Number.isFinite(prev.equity) &&
      Number.isFinite(curr.equity) &&
      prev.equity > 0 &&
      curr.equity > 0
    ) {
      const r = (curr.equity - prev.equity) / prev.equity;
      if (Number.isFinite(r)) result.push({ r, t: curr.t });
    }
  }
  return result;
};

/** Asymptotic Kolmogorov distribution survival function P(K >= lambda). */
export const kolmogorovSurvival = (lambda: number): number => {
  if (!Number.isFinite(lambda) || lambda < 0.27) return 1;
  let sum = 0;
  for (let k = 1; k <= KS_SERIES_TERMS; k += 1) {
    const term = Math.exp(-2 * k * k * lambda * lambda);
    sum += k % 2 === 1 ? term : -term;
    if (term < 1e-12) break;
  }
  return Math.min(1, Math.max(0, 2 * sum));
};

/** Exact two-sample Kolmogorov-Smirnov supremum statistic D handling ties cleanly. */
const twoSampleKsStatistic = (
  sortedA: readonly number[],
  sortedB: readonly number[]
): number => {
  const nA = sortedA.length;
  const nB = sortedB.length;
  let i = 0;
  let j = 0;
  let maxDiff = 0;
  while (i < nA && j < nB) {
    const val = Math.min(at(sortedA, i), at(sortedB, j));
    while (i < nA && at(sortedA, i) <= val) i += 1;
    while (j < nB && at(sortedB, j) <= val) j += 1;
    const diff = Math.abs(i / nA - j / nB);
    if (diff > maxDiff) maxDiff = diff;
  }
  return maxDiff;
};

/** Exact 1D Wasserstein-1 distance: integral |F_A(x) - F_B(x)| dx. */
const wasserstein1D = (
  sortedA: readonly number[],
  sortedB: readonly number[]
): number => {
  const nA = sortedA.length;
  const nB = sortedB.length;
  let i = 0;
  let j = 0;
  let prevX = Math.min(at(sortedA, 0), at(sortedB, 0));
  let area = 0;
  while (i < nA || j < nB) {
    const nextA = i < nA ? at(sortedA, i) : Number.POSITIVE_INFINITY;
    const nextB = j < nB ? at(sortedB, j) : Number.POSITIVE_INFINITY;
    const nextX = Math.min(nextA, nextB);
    area += (nextX - prevX) * Math.abs(i / nA - j / nB);
    while (i < nA && at(sortedA, i) <= nextX) i += 1;
    while (j < nB && at(sortedB, j) <= nextX) j += 1;
    prevX = nextX;
  }
  return area;
};

const buildBaselineBinEdges = (
  sortedBase: readonly number[],
  targetBins: number
): number[] => {
  const n = sortedBase.length;
  const edges: number[] = [];
  for (let b = 1; b < targetBins; b += 1) {
    const idx = Math.min(n - 1, Math.floor((b * n) / targetBins));
    const edge = at(sortedBase, idx);
    if (edges.length === 0 || edge > at(edges, edges.length - 1)) {
      edges.push(edge);
    }
  }
  return edges;
};

const binProportions = (
  values: readonly number[],
  edges: readonly number[]
): number[] => {
  const bins = edges.length + 1;
  const counts = new Array<number>(bins).fill(0);
  for (const v of values) {
    let bucket = 0;
    while (bucket < edges.length && v > at(edges, bucket)) bucket += 1;
    counts[bucket] = at(counts, bucket) + 1;
  }
  const denom = values.length + PSI_LAPLACE_PSEUDOCOUNT * bins;
  return counts.map((c) => (c + PSI_LAPLACE_PSEUDOCOUNT) / denom);
};

const computePsi = (
  sortedBase: readonly number[],
  sortedFwd: readonly number[]
): Readonly<{ psi: number; bins: number; band: PsiBand }> => {
  const minSamples = Math.min(sortedBase.length, sortedFwd.length);
  const targetBins = Math.min(
    PSI_MAX_BINS,
    Math.max(2, Math.floor(minSamples / PSI_MIN_PER_BIN))
  );
  const edges = buildBaselineBinEdges(sortedBase, targetBins);
  const pBase = binProportions(sortedBase, edges);
  const pFwd = binProportions(sortedFwd, edges);
  let psi = 0;
  for (let b = 0; b < pBase.length; b += 1) {
    const pb = at(pBase, b);
    const pf = at(pFwd, b);
    psi += (pf - pb) * Math.log(pf / pb);
  }
  const band: PsiBand =
    psi >= 0.25 ? "significant" : psi >= 0.1 ? "moderate" : "stable";
  return { band, bins: pBase.length, psi: Math.max(0, psi) };
};

/**
 * Compare baseline backtest returns against forward paper returns via KS two-sample test,
 * Population Stability Index (PSI), and 1D Wasserstein-1 distance.
 */
export const distributionDrift = (
  baselineReturns: readonly number[],
  forwardReturns: readonly number[]
): DistributionDriftResult | null => {
  const base = baselineReturns.filter((v) => Number.isFinite(v));
  const fwd = forwardReturns.filter((v) => Number.isFinite(v));
  if (
    base.length < DRIFT_DIST_MIN_SAMPLES ||
    fwd.length < DRIFT_DIST_MIN_SAMPLES
  ) {
    return null;
  }

  const sortedBase = sorted(base);
  const sortedFwd = sorted(fwd);
  const ksStatistic = twoSampleKsStatistic(sortedBase, sortedFwd);
  const nEff = (base.length * fwd.length) / (base.length + fwd.length);
  const sqrtNeff = Math.sqrt(nEff);
  const lambda = (sqrtNeff + 0.12 + 0.11 / sqrtNeff) * ksStatistic;
  const ksPValue = kolmogorovSurvival(lambda);

  const {
    psi,
    bins: psiBins,
    band: psiBand,
  } = computePsi(sortedBase, sortedFwd);
  const wasserstein = wasserstein1D(sortedBase, sortedFwd);
  const baseStd = stdev(base);
  const normalizedWasserstein = hasSpread(mean(base), baseStd)
    ? wasserstein / baseStd
    : null;

  const level: DistributionDriftLevel =
    ksPValue < 0.01 || psi >= 0.25
      ? "alert"
      : ksPValue < 0.05 || psi >= 0.1
        ? "warn"
        : "ok";

  return {
    baselineSamples: base.length,
    forwardSamples: fwd.length,
    ksPValue,
    ksStatistic,
    level,
    normalizedWasserstein,
    psi,
    psiBand,
    psiBins,
    wasserstein,
  };
};

export type PageHinkleyOptions = Readonly<{
  delta?: number;
  threshold?: number;
  minObservations?: number;
}>;

/**
 * Strictly causal Page-Hinkley sequential change-point detector (Page 1954).
 * Operates on returns standardized by baseline volatility so threshold and delta
 * stay dimensionless across different return scales.
 */
export const pageHinkleyDrift = (
  series: readonly TimedReturn[],
  scaleStd: number | null = null,
  options: PageHinkleyOptions = {}
): PageHinkleyResult | null => {
  const clean = series.filter((pt) => Number.isFinite(pt.r));
  const minObservations =
    options.minObservations ?? STREAM_DRIFT_MIN_OBSERVATIONS;
  const delta = options.delta ?? DEFAULT_PAGE_HINKLEY_DELTA;
  const threshold = options.threshold ?? DEFAULT_PAGE_HINKLEY_THRESHOLD;

  if (
    clean.length < minObservations ||
    !(Number.isFinite(delta) && delta >= 0) ||
    !(Number.isFinite(threshold) && threshold > 0)
  ) {
    return null;
  }

  let resolvedStd: number | null =
    scaleStd !== null && Number.isFinite(scaleStd) && scaleStd > 0
      ? scaleStd
      : null;
  if (resolvedStd === null) {
    const cleanValues = clean.map((pt) => pt.r);
    const sampleStd = stdev(cleanValues);
    resolvedStd = hasSpread(mean(cleanValues), sampleStd) ? sampleStd : null;
  }
  if (resolvedStd === null) return null;

  let runningMean = 0;
  let downSum = 0;
  let downMin = 0;
  let upSum = 0;
  let upMin = 0;
  let maxDownwardScore = 0;
  let maxUpwardScore = 0;
  let detected = false;
  let direction: PageHinkleyDirection = "none";
  let changeIndex: number | null = null;
  let changeAt: number | null = null;

  for (let i = 0; i < clean.length; i += 1) {
    const pt = at(clean, i);
    const z = pt.r / resolvedStd;
    runningMean += (z - runningMean) / (i + 1);

    downSum += runningMean - z - delta;
    if (downSum < downMin) downMin = downSum;
    const downScore = downSum - downMin;
    if (downScore > maxDownwardScore) maxDownwardScore = downScore;

    upSum += z - runningMean - delta;
    if (upSum < upMin) upMin = upSum;
    const upScore = upSum - upMin;
    if (upScore > maxUpwardScore) maxUpwardScore = upScore;

    if (!detected && i + 1 >= minObservations) {
      const downHit = downScore > threshold;
      const upHit = upScore > threshold;
      if (downHit || upHit) {
        detected = true;
        direction = downScore >= upScore ? "degradation" : "improvement";
        changeIndex = i;
        changeAt = pt.t;
      }
    }
  }

  return {
    changeAt,
    changeIndex,
    delta,
    detected,
    direction,
    maxDownwardScore,
    maxUpwardScore,
    sample: clean.length,
    scaleStd: resolvedStd,
    threshold,
  };
};

export type AdwinOptions = Readonly<{
  confidenceDelta?: number;
  minSubWindow?: number;
  minObservations?: number;
}>;

/**
 * Strictly causal ADWIN-style adaptive window mean-shift detector (Bifet & Gavalda 2007).
 * Scans sequential prefixes up to `ADWIN_MAX_WINDOW` points and checks every valid
 * sub-window split (W0, W1) against the variance-adjusted Bernstein cut bound.
 */
export const adwinDrift = (
  series: readonly TimedReturn[],
  options: AdwinOptions = {}
): AdwinResult | null => {
  const clean = series.filter((pt) => Number.isFinite(pt.r));
  const minObservations =
    options.minObservations ?? STREAM_DRIFT_MIN_OBSERVATIONS;
  const minSubWindow = options.minSubWindow ?? DEFAULT_ADWIN_MIN_SUBWINDOW;
  const confidenceDelta =
    options.confidenceDelta ?? DEFAULT_ADWIN_CONFIDENCE_DELTA;

  if (
    clean.length < minObservations ||
    !(Number.isInteger(minSubWindow) && minSubWindow >= 2) ||
    !(
      Number.isFinite(confidenceDelta) &&
      confidenceDelta > 0 &&
      confidenceDelta < 1
    ) ||
    minSubWindow * 2 > clean.length
  ) {
    return null;
  }

  const values = clean.map((pt) => pt.r);
  const prefixSum = new Array<number>(values.length + 1).fill(0);
  const prefixSq = new Array<number>(values.length + 1).fill(0);
  for (let i = 0; i < values.length; i += 1) {
    const v = at(values, i);
    prefixSum[i + 1] = at(prefixSum, i) + v;
    prefixSq[i + 1] = at(prefixSq, i) + v * v;
  }

  for (
    let end = Math.max(minObservations, minSubWindow * 2);
    end <= values.length;
    end += 1
  ) {
    const start = Math.max(0, end - ADWIN_MAX_WINDOW);
    const width = end - start;
    const totalSum = at(prefixSum, end) - at(prefixSum, start);
    const totalSq = at(prefixSq, end) - at(prefixSq, start);
    const windowMean = totalSum / width;
    const variance = Math.max(0, totalSq / width - windowMean * windowMean);

    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    for (let idx = start; idx < end; idx += 1) {
      const v = at(values, idx);
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    const range = maxVal - minVal;
    if (!hasSpread(windowMean, range)) continue;

    const deltaPrime = confidenceDelta / Math.log(width + 1);
    const logTerm = Math.log(2 / deltaPrime);

    for (
      let split = start + minSubWindow;
      split <= end - minSubWindow;
      split += 1
    ) {
      const n0 = split - start;
      const n1 = end - split;
      const harmonic = 1 / (1 / n0 + 1 / n1);
      const epsCut =
        Math.sqrt((2 / harmonic) * variance * logTerm) +
        (2 / (3 * harmonic)) * range * logTerm;
      const mean0 = (at(prefixSum, split) - at(prefixSum, start)) / n0;
      const mean1 = (at(prefixSum, end) - at(prefixSum, split)) / n1;
      const meanDelta = mean1 - mean0;

      if (Math.abs(meanDelta) >= epsCut) {
        return {
          bound: epsCut,
          changeAt: at(clean, split).t,
          confidenceDelta,
          detected: true,
          meanDelta,
          priorMean: mean0,
          recentMean: mean1,
          sample: clean.length,
          splitIndex: split,
        };
      }
    }
  }

  return {
    bound: null,
    changeAt: null,
    confidenceDelta,
    detected: false,
    meanDelta: null,
    priorMean: null,
    recentMean: null,
    sample: clean.length,
    splitIndex: null,
  };
};

/** Period lengths that differ by more than this factor make returns incomparable. */
const MAX_STEP_RATIO = 1.5;

/** The middle time between two neighbouring points; 0 with fewer than two points. */
const medianStep = (points: readonly EquityPoint[]): number => {
  const steps = points
    .slice(1)
    .map((point, index) => point.t - (points[index] as EquityPoint).t)
    .sort((left, right) => left - right);
  return steps[Math.floor(steps.length / 2)] ?? 0;
};

/**
 * Evaluate full statistical drift and streaming change-point diagnostics for a forward-drift monitor.
 */
export const evaluateStatisticalDrift = (
  baselineEquity: readonly EquityPoint[],
  forwardPoints: readonly EquityPoint[]
): StatisticalDriftDiagnostics => {
  const baselineTimed = timedReturnsFromEquity(baselineEquity);
  const forwardTimed = timedReturnsFromEquity(forwardPoints);
  const baselineReturns = baselineTimed.map((pt) => pt.r);
  const forwardReturns = forwardTimed.map((pt) => pt.r);
  // A long baseline stores weekly points; its returns are not on the scale of daily ones.
  const steps = [medianStep(baselineEquity), medianStep(forwardPoints)];
  const sameStep = Math.max(...steps) <= MAX_STEP_RATIO * Math.min(...steps);
  const rawBaselineStd = stdev(baselineReturns);
  const baselineStd =
    sameStep && hasSpread(mean(baselineReturns), rawBaselineStd)
      ? rawBaselineStd
      : null;

  const distribution = sameStep
    ? distributionDrift(baselineReturns, forwardReturns)
    : null;
  const enough =
    Math.min(baselineReturns.length, forwardReturns.length) >=
    DRIFT_DIST_MIN_SAMPLES;
  const distributionReason =
    distribution === null
      ? enough && !sameStep
        ? "Baseline and forward points have different time steps, so their returns cannot be compared."
        : `Distribution drift needs at least ${DRIFT_DIST_MIN_SAMPLES} baseline returns (has ${baselineReturns.length}) and ${DRIFT_DIST_MIN_SAMPLES} forward returns (has ${forwardReturns.length}).`
      : null;

  const pageHinkley = pageHinkleyDrift(forwardTimed, baselineStd);
  const pageHinkleyReason =
    pageHinkley === null
      ? forwardTimed.length < STREAM_DRIFT_MIN_OBSERVATIONS
        ? `Page-Hinkley change-point detection needs at least ${STREAM_DRIFT_MIN_OBSERVATIONS} forward returns (has ${forwardTimed.length}).`
        : "Page-Hinkley change-point detection needs non-zero return volatility."
      : null;

  const adwin = adwinDrift(forwardTimed);
  const adwinReason =
    adwin === null
      ? `ADWIN mean-shift detection needs at least ${STREAM_DRIFT_MIN_OBSERVATIONS} forward returns (has ${forwardTimed.length}).`
      : null;

  return {
    advisoryOnly: true,
    adwin,
    adwinReason,
    distribution,
    distributionReason,
    pageHinkley,
    pageHinkleyReason,
  };
};
