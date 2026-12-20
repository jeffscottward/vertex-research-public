// What: Quant Roadmap Areas 4-6: diversification systematic risk floor, CAPM & OLS regression,
// multi-horizon Monte Carlo simulation, confidence intervals & hypothesis tests, autocorrelation &
// mean reversion half-life, and backtest overfitting / deflated Sharpe haircut.
// Used by: apps/web/src/features/quant-lab/calculators.ts and chart-models.ts.
import { studentTCdf } from "@darkfactory/api";

import {
  at,
  covariance,
  gaussian,
  mean,
  normalCdf,
  normalInv,
  seededRandom,
  stdev,
} from "./stats.ts";

const EPS = 1e-12;
const EULER_GAMMA = 0.577_215_664_901_532_9;
const MAX_MONTE_CARLO_STEP_BUDGET = 250_000;

const sortedQuantile = (ordered: readonly number[], p: number): number => {
  const position = Math.min(Math.max(p, 0), 1) * (ordered.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return at(ordered, lower) * (1 - weight) + at(ordered, upper) * weight;
};

/** Gamma(shape, 1) draw via Marsaglia-Tsang for shape >= 1 (df >= 3 => df/2 >= 1.5). */
const gammaDraw = (
  shape: number,
  random: () => number,
  gauss: () => number
): number => {
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const z = gauss();
    const x = 1 + c * z;
    if (x <= 0) continue;
    const v = x * x * x;
    const u = random();
    if (
      u < 1 - 0.0331 * z ** 4 ||
      Math.log(u) < 0.5 * z * z + d * (1 - v + Math.log(v))
    ) {
      return d * v;
    }
  }
};

/** Exact inverse Student-t CDF for p in (0.5, 0.9995) and df >= 4 via bisection on studentTCdf. */
const studentTQuantile = (p: number, df: number): number => {
  let lo = 0;
  let hi = 20;
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (studentTCdf(mid, df) < p) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) * 0.5;
};

export type DiversificationPoint = Readonly<{
  assets: number;
  portfolioVolatility: number;
  riskReductionFraction: number;
}>;

export type DiversificationReport = Readonly<{
  singleAssetVol: number;
  systematicFloorVol: number;
  volAt10Assets: number;
  volAtMaxAssets: number;
  maxReductionFraction: number;
  curve: readonly DiversificationPoint[];
}>;

/** Equal-weight diversification curve sigma(N) = sigma * sqrt(1/N + (1 - 1/N) * rho). */
export const diversificationAnalysis = (
  input: Readonly<{
    singleAssetVol: number;
    averageCorrelation: number;
    maxAssets: number;
  }>
): DiversificationReport => {
  if (!(input.singleAssetVol > 0 && input.singleAssetVol <= 2)) {
    throw new RangeError("Single-asset volatility must be between 0 and 2.");
  }
  if (!(input.averageCorrelation >= 0 && input.averageCorrelation <= 1)) {
    throw new RangeError("Average correlation must be between 0 and 1.");
  }
  if (
    !Number.isInteger(input.maxAssets) ||
    input.maxAssets < 5 ||
    input.maxAssets > 100
  ) {
    throw new RangeError("Maximum assets must be an integer from 5 to 100.");
  }
  const curve: DiversificationPoint[] = [];
  for (let n = 1; n <= input.maxAssets; n += 1) {
    const vol =
      input.singleAssetVol *
      Math.sqrt(1 / n + (1 - 1 / n) * input.averageCorrelation);
    curve.push({
      assets: n,
      portfolioVolatility: vol,
      riskReductionFraction: 1 - vol / input.singleAssetVol,
    });
  }
  const systematicFloorVol =
    input.singleAssetVol * Math.sqrt(input.averageCorrelation);
  const volAt10 =
    input.singleAssetVol * Math.sqrt(0.1 + 0.9 * input.averageCorrelation);
  const last = at(
    curve.map((p) => p.portfolioVolatility),
    curve.length - 1
  );
  return {
    curve,
    maxReductionFraction: 1 - systematicFloorVol / input.singleAssetVol,
    singleAssetVol: input.singleAssetVol,
    systematicFloorVol,
    volAt10Assets: volAt10,
    volAtMaxAssets: last,
  };
};

export type CapmRegressionReport = Readonly<{
  alphaPeriod: number;
  alphaAnnual: number;
  beta: number;
  rSquared: number;
  correlation: number;
  residualStdError: number;
  tStatBeta: number;
  tStatAlpha: number;
  capmExpectedAnnual: number;
  jensensAlphaAnnual: number;
  points: readonly Readonly<{
    market: number;
    asset: number;
    fitted: number;
  }>[];
}>;

/** Ordinary least squares regression of asset returns on market returns + CAPM metrics. */
export const capmRegressionAnalysis = (
  input: Readonly<{
    assetReturns: readonly number[];
    marketReturns: readonly number[];
    riskFreeAnnual: number;
    periodsPerYear: number;
  }>
): CapmRegressionReport => {
  const n = input.assetReturns.length;
  if (n < 4 || input.marketReturns.length !== n) {
    throw new RangeError(
      "Asset and market return series must have the same length of at least 4."
    );
  }
  if (!(input.periodsPerYear >= 1 && input.periodsPerYear <= 365)) {
    throw new RangeError("Periods per year must be between 1 and 365.");
  }
  const mx = mean(input.marketReturns);
  const my = mean(input.assetReturns);
  const sx = stdev(input.marketReturns);
  const sy = stdev(input.assetReturns);
  if (sx <= EPS || sy <= EPS) {
    throw new RangeError("Both series must have non-zero variance.");
  }
  const cov = covariance(input.marketReturns, input.assetReturns);
  const beta = cov / (sx * sx);
  const alphaPeriod = my - beta * mx;
  const correlation = cov / (sx * sy);
  const rSquared = correlation * correlation;

  let sse = 0;
  let sxx = 0;
  const points = input.marketReturns.map((x, i) => {
    const y = at(input.assetReturns, i);
    const fitted = alphaPeriod + beta * x;
    sse += (y - fitted) ** 2;
    sxx += (x - mx) ** 2;
    return { asset: y, fitted, market: x };
  });
  const residualStdError = Math.sqrt(sse / (n - 2));
  const seBeta = residualStdError / Math.sqrt(sxx);
  const seAlpha = residualStdError * Math.sqrt(1 / n + (mx * mx) / sxx);
  const tStatBeta = seBeta <= EPS ? 0 : beta / seBeta;
  const tStatAlpha = seAlpha <= EPS ? 0 : alphaPeriod / seAlpha;
  const marketAnnual = mx * input.periodsPerYear;
  const assetAnnual = my * input.periodsPerYear;
  const capmExpectedAnnual =
    input.riskFreeAnnual + beta * (marketAnnual - input.riskFreeAnnual);
  const jensensAlphaAnnual = assetAnnual - capmExpectedAnnual;
  return {
    alphaAnnual: alphaPeriod * input.periodsPerYear,
    alphaPeriod,
    beta,
    capmExpectedAnnual,
    correlation,
    jensensAlphaAnnual,
    points,
    rSquared,
    residualStdError,
    tStatAlpha,
    tStatBeta,
  };
};

export type MonteCarloFanPoint = Readonly<{
  step: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}>;

export type MonteCarloPortfolioReport = Readonly<{
  initialCapital: number;
  meanTerminal: number;
  medianTerminal: number;
  p5Terminal: number;
  p95Terminal: number;
  lossProbability: number;
  var95Loss: number;
  es95Loss: number;
  fan: readonly MonteCarloFanPoint[];
  samplePaths: readonly (readonly number[])[];
}>;

type MonteCarloInput = Readonly<{
  initialCapital: number;
  annualReturn: number;
  annualVolatility: number;
  years: number;
  stepsPerYear: number;
  paths: number;
  degreesOfFreedom: number;
  seed: number;
}>;

const validateMonteCarloInput = (input: MonteCarloInput): void => {
  if (!(input.initialCapital > 0)) {
    throw new RangeError("Initial capital must be positive.");
  }
  if (!(input.annualVolatility > 0 && input.annualVolatility <= 2)) {
    throw new RangeError("Annual volatility must be between 0 and 2.");
  }
  if (!(input.years >= 1 && input.years <= 30)) {
    throw new RangeError("Horizon must be between 1 and 30 years.");
  }
  if (
    !Number.isInteger(input.stepsPerYear) ||
    input.stepsPerYear < 1 ||
    input.stepsPerYear > 52
  ) {
    throw new RangeError("Steps per year must be an integer from 1 to 52.");
  }
  if (
    !Number.isInteger(input.paths) ||
    input.paths < 50 ||
    input.paths > 5000
  ) {
    throw new RangeError("Paths must be an integer from 50 to 5000.");
  }
  if (!(input.degreesOfFreedom >= 3 && input.degreesOfFreedom <= 100)) {
    throw new RangeError("Degrees of freedom must be between 3 and 100.");
  }
  const totalSteps = Math.round(input.years * input.stepsPerYear);
  if (totalSteps * input.paths > MAX_MONTE_CARLO_STEP_BUDGET) {
    throw new RangeError(
      `Total simulated steps (${totalSteps * input.paths}) exceeds the ${MAX_MONTE_CARLO_STEP_BUDGET} browser budget; reduce paths, years, or steps per year.`
    );
  }
};

const drawUnitShock = (
  random: () => number,
  gauss: () => number,
  useFatTails: boolean,
  df: number
): number => {
  const z = gauss();
  if (!useFatTails) return z;
  const chiSq = 2 * gammaDraw(df / 2, random, gauss);
  return z * Math.sqrt((df - 2) / Math.max(chiSq, EPS));
};

/** Multi-horizon seeded Monte Carlo portfolio fan simulator (normal or Student-t fat-tail shocks). */
export const monteCarloPortfolio = (
  input: MonteCarloInput
): MonteCarloPortfolioReport => {
  validateMonteCarloInput(input);
  const totalSteps = Math.round(input.years * input.stepsPerYear);
  const dt = 1 / input.stepsPerYear;
  const drift = (input.annualReturn - 0.5 * input.annualVolatility ** 2) * dt;
  const volStep = input.annualVolatility * Math.sqrt(dt);
  const random = seededRandom(input.seed);
  const gauss = gaussian(random);
  const useFatTails = input.degreesOfFreedom < 50;

  const stepValues: number[][] = Array.from(
    { length: totalSteps + 1 },
    () => new Array<number>(input.paths)
  );
  (stepValues[0] as number[]).fill(input.initialCapital);
  const samplePaths: number[][] = [];
  const sampleLimit = Math.min(6, input.paths);

  for (let p = 0; p < input.paths; p += 1) {
    let val = input.initialCapital;
    const track = p < sampleLimit ? [val] : null;
    for (let s = 1; s <= totalSteps; s += 1) {
      const z = drawUnitShock(
        random,
        gauss,
        useFatTails,
        input.degreesOfFreedom
      );
      val *= Math.exp(Math.max(-3, Math.min(3, drift + volStep * z)));
      (stepValues[s] as number[])[p] = val;
      if (track !== null) track.push(val);
    }
    if (track !== null) samplePaths.push(track);
  }

  const fan: MonteCarloFanPoint[] = stepValues.map((vals, step) => {
    const ordered = [...vals].sort((a, b) => a - b);
    return {
      p5: sortedQuantile(ordered, 0.05),
      p25: sortedQuantile(ordered, 0.25),
      p50: sortedQuantile(ordered, 0.5),
      p75: sortedQuantile(ordered, 0.75),
      p95: sortedQuantile(ordered, 0.95),
      step,
    };
  });

  const terminal = stepValues[totalSteps] as number[];
  const sortedTerminal = [...terminal].sort((a, b) => a - b);
  const lossCount = sortedTerminal.filter(
    (v) => v < input.initialCapital
  ).length;
  const p5 = sortedQuantile(sortedTerminal, 0.05);
  const var95Loss = Math.max(0, input.initialCapital - p5);
  const tailCount = Math.max(1, Math.floor(0.05 * input.paths));
  let tailLossSum = 0;
  for (let i = 0; i < tailCount; i += 1) {
    tailLossSum += Math.max(0, input.initialCapital - at(sortedTerminal, i));
  }
  return {
    es95Loss: Math.max(var95Loss, tailLossSum / tailCount),
    fan,
    initialCapital: input.initialCapital,
    lossProbability: lossCount / input.paths,
    meanTerminal: mean(sortedTerminal),
    medianTerminal: sortedQuantile(sortedTerminal, 0.5),
    p5Terminal: p5,
    p95Terminal: sortedQuantile(sortedTerminal, 0.95),
    samplePaths,
    var95Loss,
  };
};

export type ConfidenceHypothesisReport = Readonly<{
  observations: number;
  annualMean: number;
  annualVolatility: number;
  standardErrorAnnual: number;
  ciLow: number;
  ciHigh: number;
  tStatistic: number;
  pValueTwoSided: number;
  criticalZ: number;
  annualSharpe: number;
  sharpeStandardError: number;
  yearsForT2: number | null;
  yearsForT3: number | null;
  passesT3MultipleTesting: boolean;
}>;

/** Confidence interval, t-statistic, p-value, Sharpe SE, and years needed for t=2 and t=3. */
export const confidenceHypothesisAnalysis = (
  input: Readonly<{
    returns: readonly number[];
    periodsPerYear: number;
    confidenceLevel: number;
    nullMeanAnnual: number;
  }>
): ConfidenceHypothesisReport => {
  const n = input.returns.length;
  if (n < 5) {
    throw new RangeError("Provide at least 5 return observations.");
  }
  if (!(input.periodsPerYear >= 1 && input.periodsPerYear <= 365)) {
    throw new RangeError("Periods per year must be between 1 and 365.");
  }
  if (!(input.confidenceLevel > 0.5 && input.confidenceLevel < 0.999)) {
    throw new RangeError("Confidence level must be between 0.5 and 0.999.");
  }
  const pm = mean(input.returns);
  const ps = stdev(input.returns);
  if (ps <= EPS) {
    throw new RangeError("Returns must have non-zero standard deviation.");
  }
  const annualMean = pm * input.periodsPerYear;
  const annualVolatility = ps * Math.sqrt(input.periodsPerYear);
  const sePeriod = ps / Math.sqrt(n);
  const standardErrorAnnual = sePeriod * input.periodsPerYear;
  const df = n - 1;
  const criticalZ = studentTQuantile(0.5 + input.confidenceLevel / 2, df);
  const nullPeriod = input.nullMeanAnnual / input.periodsPerYear;
  const tStatistic = (pm - nullPeriod) / sePeriod;
  const pValueTwoSided = 2 * (1 - studentTCdf(Math.abs(tStatistic), df));
  const annualSharpe = (annualMean - input.nullMeanAnnual) / annualVolatility;
  const years = n / input.periodsPerYear;
  const sharpeStandardError = Math.sqrt(
    (1 + 0.5 * annualSharpe * annualSharpe) / years
  );
  const absSharpe = Math.abs(annualSharpe);
  const yearsForT2 = absSharpe > 1e-4 ? (2 / absSharpe) ** 2 : null;
  const yearsForT3 = absSharpe > 1e-4 ? (3 / absSharpe) ** 2 : null;
  return {
    annualMean,
    annualSharpe,
    annualVolatility,
    ciHigh: annualMean + criticalZ * standardErrorAnnual,
    ciLow: annualMean - criticalZ * standardErrorAnnual,
    criticalZ,
    observations: n,
    pValueTwoSided,
    passesT3MultipleTesting: Math.abs(tStatistic) >= 3,
    sharpeStandardError,
    standardErrorAnnual,
    tStatistic,
    yearsForT2,
    yearsForT3,
  };
};

export type AutocorrelationReport = Readonly<{
  lags: readonly Readonly<{ lag: number; acf: number }>[];
  significanceBand: number;
  lag1Phi: number;
  halfLifePeriods: number | null;
  regime: "mean-reverting" | "momentum" | "near-random";
}>;

/** Sample ACF correlogram with ±1.96/√n bands and Ornstein-Uhlenbeck mean-reversion half-life. */
export const autocorrelationMeanReversion = (
  input: Readonly<{
    series: readonly number[];
    maxLag: number;
  }>
): AutocorrelationReport => {
  const n = input.series.length;
  if (n < 6) {
    throw new RangeError("Provide at least 6 observations.");
  }
  if (
    !Number.isInteger(input.maxLag) ||
    input.maxLag < 1 ||
    input.maxLag >= n - 1 ||
    input.maxLag > 30
  ) {
    throw new RangeError(
      "Max lag must be an integer from 1 to min(30, length - 2)."
    );
  }
  const m = mean(input.series);
  let denom = 0;
  for (const x of input.series) {
    denom += (x - m) ** 2;
  }
  if (denom <= EPS) {
    throw new RangeError("Series must have non-zero variance.");
  }
  const lags: { lag: number; acf: number }[] = [];
  for (let lag = 1; lag <= input.maxLag; lag += 1) {
    let num = 0;
    for (let i = lag; i < n; i += 1) {
      num += (at(input.series, i) - m) * (at(input.series, i - lag) - m);
    }
    lags.push({ acf: num / denom, lag });
  }
  const significanceBand = 1.96 / Math.sqrt(n);
  const lag1Phi = at(
    lags.map((l) => l.acf),
    0
  );
  // Estimate OU mean-reversion speed via dx_t = a + b * x_{t-1}
  const prev = input.series.slice(0, -1);
  const diff = input.series.slice(1).map((x, i) => x - at(prev, i));
  const prevVar = stdev(prev) ** 2;
  const slope = prevVar <= EPS ? 0 : covariance(prev, diff) / prevVar;
  // Exact discrete OU half-life requires 0 < phi < 1, i.e., -1 < slope < 0.
  const halfLifePeriods =
    slope > -1 + 1e-6 && slope < -1e-6
      ? -Math.log(2) / Math.log(1 + slope)
      : null;
  const regime =
    lag1Phi < -significanceBand
      ? "mean-reverting"
      : lag1Phi > significanceBand
        ? "momentum"
        : "near-random";
  return {
    halfLifePeriods,
    lag1Phi,
    lags,
    regime,
    significanceBand,
  };
};

export type OverfittingCurvePoint = Readonly<{
  trials: number;
  expectedNoiseSharpe: number;
}>;

export type BacktestOverfittingReport = Readonly<{
  inSampleSharpe: number;
  outOfSampleSharpe: number;
  sharpeDecayFraction: number;
  expectedMaxNoiseSharpe: number;
  deflatedSharpeProbability: number;
  riskTier: "low" | "moderate" | "high";
  noiseCurve: readonly OverfittingCurvePoint[];
}>;

const expectedMaxStandardNormal = (trials: number): number => {
  if (trials <= 1) return 0;
  const a = normalInv(1 - 1 / trials);
  const b = normalInv(1 - 1 / (trials * Math.E));
  return (1 - EULER_GAMMA) * a + EULER_GAMMA * b;
};

/** Multiple-testing deflated Sharpe ratio (Bailey & Lopez de Prado) and IS vs OOS decay audit. */
export const backtestOverfittingAnalysis = (
  input: Readonly<{
    inSampleSharpe: number;
    outOfSampleSharpe: number;
    trialsTested: number;
    observations: number;
    skewness: number;
    excessKurtosis: number;
  }>
): BacktestOverfittingReport => {
  if (
    !Number.isInteger(input.trialsTested) ||
    input.trialsTested < 1 ||
    input.trialsTested > 10_000
  ) {
    throw new RangeError("Trials tested must be an integer from 1 to 10000.");
  }
  if (
    !Number.isInteger(input.observations) ||
    input.observations < 20 ||
    input.observations > 50_000
  ) {
    throw new RangeError("Observations must be an integer from 20 to 50000.");
  }
  if (!(input.excessKurtosis >= -2 && input.excessKurtosis <= 50)) {
    throw new RangeError("Excess kurtosis must be between -2 and 50.");
  }
  const sharpeVariance = 1 / Math.max(1, input.observations - 1);
  const benchmarkNoiseSharpe =
    expectedMaxStandardNormal(input.trialsTested) *
    Math.sqrt(sharpeVariance) *
    Math.sqrt(252);
  const srPerPeriod = input.inSampleSharpe / Math.sqrt(252);
  const noisePerPeriod = benchmarkNoiseSharpe / Math.sqrt(252);
  const denomTerm = Math.max(
    1e-6,
    1 -
      input.skewness * srPerPeriod +
      ((input.excessKurtosis + 2) / 4) * srPerPeriod * srPerPeriod
  );
  const dsrZ =
    ((srPerPeriod - noisePerPeriod) * Math.sqrt(input.observations - 1)) /
    Math.sqrt(denomTerm);
  const deflatedSharpeProbability = normalCdf(dsrZ);
  const sharpeDecayFraction =
    Math.abs(input.inSampleSharpe) <= EPS
      ? 0
      : (input.inSampleSharpe - input.outOfSampleSharpe) /
        Math.abs(input.inSampleSharpe);
  const riskTier =
    deflatedSharpeProbability >= 0.95 && sharpeDecayFraction < 0.35
      ? "low"
      : deflatedSharpeProbability >= 0.7 && sharpeDecayFraction < 0.6
        ? "moderate"
        : "high";

  const gridSet = new Set([
    1,
    2,
    5,
    10,
    25,
    50,
    100,
    250,
    500,
    1000,
    input.trialsTested,
  ]);
  const grid = [...gridSet].sort((a, b) => a - b);
  const noiseCurve = grid.map((trials) => ({
    expectedNoiseSharpe:
      expectedMaxStandardNormal(trials) *
      Math.sqrt(sharpeVariance) *
      Math.sqrt(252),
    trials,
  }));
  return {
    deflatedSharpeProbability,
    expectedMaxNoiseSharpe: benchmarkNoiseSharpe,
    inSampleSharpe: input.inSampleSharpe,
    noiseCurve,
    outOfSampleSharpe: input.outOfSampleSharpe,
    riskTier,
    sharpeDecayFraction,
  };
};
