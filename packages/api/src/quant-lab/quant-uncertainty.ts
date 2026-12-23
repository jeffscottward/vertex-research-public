// Research-only uncertainty diagnostics for a per-period return series:
// 1. Conjugate Normal-Inverse-Gamma Bayesian return posterior (skeptical zero-mean prior),
//    yielding exact Student-t credible intervals, posterior predictive intervals, and
//    P(mean > 0 | data) without MCMC dependencies.
// 2. Rolling sequential split conformal prediction intervals (distribution-free finite-sample
//    coverage without Gaussian assumptions, strictly causal for time series).
//
// Research display only. These diagnostics never authorize trading, size a position, or
// alter any execution or risk gate.

import { at, hasSpread, mean, sorted, stdev } from "./quant-arrays.ts";
import { studentTCdf, studentTQuantile } from "./quant-distributions.ts";

export const BAYESIAN_MIN_RETURNS = 5;
export const CONFORMAL_MIN_RETURNS = 20;
const DEFAULT_BAYESIAN_PRIOR_MEAN = 0;
const DEFAULT_BAYESIAN_PRIOR_STRENGTH = 2;
const DEFAULT_BAYESIAN_PRIOR_SHAPE = 2;
const DEFAULT_CONFORMAL_ALPHA = 0.1;

export type BayesianReturnUncertainty = Readonly<{
  n: number;
  priorMean: number;
  priorStrength: number;
  shrinkageFactor: number;
  sampleMean: number;
  posteriorMean: number;
  annualizedPosteriorMean: number | null;
  posteriorStdError: number;
  degreesOfFreedom: number;
  ci90Lower: number;
  ci90Upper: number;
  ci95Lower: number;
  ci95Upper: number;
  probPositiveMean: number;
  predictive90Lower: number;
  predictive90Upper: number;
  probPositiveNext: number;
}>;

export type ConformalStatus = "calibrated" | "undercovered" | "overcovered";

export type ConformalReturnIntervals = Readonly<{
  n: number;
  forecastWindow: number;
  calibrationWindow: number;
  targetCoverage: number;
  evaluated: number;
  covered: number;
  empiricalCoverage: number;
  coverageGap: number;
  meanIntervalWidth: number;
  latestPointForecast: number;
  latestRadius: number;
  latestLower: number;
  latestUpper: number;
  status: ConformalStatus;
}>;

export type UncertaintyDiagnostics = Readonly<{
  advisoryOnly: true;
  bayesian: BayesianReturnUncertainty | null;
  bayesianReason: string | null;
  conformal: ConformalReturnIntervals | null;
  conformalReason: string | null;
}>;

const finiteReturns = (returns: readonly number[]): number[] =>
  returns.filter((value) => Number.isFinite(value));

export type BayesianOptions = Readonly<{
  priorMean?: number;
  priorStrength?: number;
  priorShape?: number;
}>;

/**
 * Exact Normal-Inverse-Gamma conjugate posterior over per-period returns.
 * Uses a skeptical zero-mean prior by default (mu_0 = 0, kappa_0 = 2, alpha_0 = 2)
 * with empirical-Bayes variance scale beta_0 = (alpha_0 - 1) * s^2 so the prior scale
 * adapts to return magnitude while shrinking noisy sample means toward zero.
 */
export const bayesianReturnUncertainty = (
  returns: readonly number[],
  periodsPerYear: number | null = null,
  options: BayesianOptions = {}
): BayesianReturnUncertainty | null => {
  const clean = finiteReturns(returns);
  const n = clean.length;
  if (n < BAYESIAN_MIN_RETURNS) return null;
  const sampleMean = mean(clean);
  if (!hasSpread(sampleMean, stdev(clean))) return null;

  const priorMean = options.priorMean ?? DEFAULT_BAYESIAN_PRIOR_MEAN;
  const priorStrength =
    options.priorStrength ?? DEFAULT_BAYESIAN_PRIOR_STRENGTH;
  const priorShape = options.priorShape ?? DEFAULT_BAYESIAN_PRIOR_SHAPE;
  if (
    !(
      Number.isFinite(priorMean) &&
      Number.isFinite(priorStrength) &&
      priorStrength > 0 &&
      Number.isFinite(priorShape) &&
      priorShape > 1
    )
  ) {
    return null;
  }

  let sumSq = 0;
  for (const r of clean) {
    const d = r - sampleMean;
    sumSq += d * d;
  }
  const sampleVariance = sumSq / (n - 1);
  const priorScale = (priorShape - 1) * sampleVariance;

  const kappaN = priorStrength + n;
  const posteriorMean = (priorStrength * priorMean + n * sampleMean) / kappaN;
  const alphaN = priorShape + n / 2;
  const meanDiff = sampleMean - priorMean;
  const betaN =
    priorScale +
    0.5 * sumSq +
    ((priorStrength * n) / (2 * kappaN)) * meanDiff * meanDiff;

  const degreesOfFreedom = 2 * alphaN;
  const posteriorStdError = Math.sqrt(betaN / (alphaN * kappaN));
  const predictiveScale = Math.sqrt((betaN * (kappaN + 1)) / (alphaN * kappaN));

  const t90 = studentTQuantile(0.95, degreesOfFreedom);
  const t95 = studentTQuantile(0.975, degreesOfFreedom);
  const probPositiveMean = Math.min(
    1,
    Math.max(
      0,
      1 - studentTCdf(-posteriorMean / posteriorStdError, degreesOfFreedom)
    )
  );
  const probPositiveNext = Math.min(
    1,
    Math.max(
      0,
      1 - studentTCdf(-posteriorMean / predictiveScale, degreesOfFreedom)
    )
  );

  const annualizedPosteriorMean =
    periodsPerYear !== null &&
    Number.isFinite(periodsPerYear) &&
    periodsPerYear > 0
      ? posteriorMean * periodsPerYear
      : null;

  return {
    annualizedPosteriorMean,
    ci90Lower: posteriorMean - t90 * posteriorStdError,
    ci90Upper: posteriorMean + t90 * posteriorStdError,
    ci95Lower: posteriorMean - t95 * posteriorStdError,
    ci95Upper: posteriorMean + t95 * posteriorStdError,
    degreesOfFreedom,
    n,
    posteriorMean,
    posteriorStdError,
    predictive90Lower: posteriorMean - t90 * predictiveScale,
    predictive90Upper: posteriorMean + t90 * predictiveScale,
    priorMean,
    priorStrength,
    probPositiveMean,
    probPositiveNext,
    sampleMean,
    shrinkageFactor: n / kappaN,
  };
};

export type ConformalOptions = Readonly<{
  alpha?: number;
  forecastWindow?: number;
  calibrationWindow?: number;
}>;

const conformalQuantile = (
  residuals: readonly number[],
  alpha: number
): number => {
  const ordered = sorted(residuals);
  const m = ordered.length;
  const rank = Math.min(m, Math.ceil((1 - alpha) * (m + 1))) - 1;
  return at(ordered, Math.max(0, rank));
};

/**
 * Strictly causal rolling sequential split conformal prediction intervals on a return series.
 * At each step t, forecasts with the trailing mean of `forecastWindow` prior returns and
 * sets the finite-sample conformal radius from the trailing `calibrationWindow` prior
 * absolute residuals. Provides distribution-free coverage diagnostics without look-ahead.
 */
export const conformalReturnIntervals = (
  returns: readonly number[],
  options: ConformalOptions = {}
): ConformalReturnIntervals | null => {
  const clean = finiteReturns(returns);
  const n = clean.length;
  if (n < CONFORMAL_MIN_RETURNS || !hasSpread(mean(clean), stdev(clean))) {
    return null;
  }

  const alpha = options.alpha ?? DEFAULT_CONFORMAL_ALPHA;
  if (!(Number.isFinite(alpha) && alpha > 0 && alpha < 1)) return null;

  const forecastWindow =
    options.forecastWindow ?? Math.min(20, Math.max(5, Math.floor(n / 5)));
  const calibrationWindow =
    options.calibrationWindow ?? Math.min(60, Math.max(10, Math.floor(n / 2)));

  if (
    !(
      Number.isInteger(forecastWindow) &&
      forecastWindow >= 2 &&
      Number.isInteger(calibrationWindow) &&
      calibrationWindow >= 5 &&
      forecastWindow + 5 < n
    )
  ) {
    return null;
  }

  const minCalibration = Math.min(10, calibrationWindow);
  const residuals: number[] = [];
  let rollingSum = 0;
  for (let i = 0; i < forecastWindow; i += 1) {
    rollingSum += at(clean, i);
  }

  let evaluated = 0;
  let covered = 0;
  let widthSum = 0;

  for (let i = forecastWindow; i < n; i += 1) {
    const forecast = rollingSum / forecastWindow;
    const actual = at(clean, i);
    const residual = Math.abs(actual - forecast);

    if (residuals.length >= minCalibration) {
      const start = Math.max(0, residuals.length - calibrationWindow);
      const radius = conformalQuantile(residuals.slice(start), alpha);
      evaluated += 1;
      widthSum += 2 * radius;
      if (actual >= forecast - radius && actual <= forecast + radius) {
        covered += 1;
      }
    }

    residuals.push(residual);
    rollingSum += actual - at(clean, i - forecastWindow);
  }

  if (evaluated === 0) return null;

  const latestPointForecast = rollingSum / forecastWindow;
  const latestStart = Math.max(0, residuals.length - calibrationWindow);
  const latestRadius = conformalQuantile(residuals.slice(latestStart), alpha);
  const targetCoverage = 1 - alpha;
  const empiricalCoverage = covered / evaluated;
  const coverageGap = empiricalCoverage - targetCoverage;
  const status: ConformalStatus =
    coverageGap < -0.1
      ? "undercovered"
      : coverageGap > 0.1
        ? "overcovered"
        : "calibrated";

  return {
    calibrationWindow,
    coverageGap,
    covered,
    empiricalCoverage,
    evaluated,
    forecastWindow,
    latestLower: latestPointForecast - latestRadius,
    latestPointForecast,
    latestRadius,
    latestUpper: latestPointForecast + latestRadius,
    meanIntervalWidth: widthSum / evaluated,
    n,
    status,
    targetCoverage,
  };
};

export const uncertaintyDiagnostics = (
  returns: readonly number[],
  periodsPerYear: number | null = null
): UncertaintyDiagnostics => {
  const clean = finiteReturns(returns);
  const bayesian = bayesianReturnUncertainty(clean, periodsPerYear);
  const conformal = conformalReturnIntervals(clean);

  const bayesianReason =
    bayesian === null
      ? clean.length < BAYESIAN_MIN_RETURNS
        ? `Bayesian return uncertainty needs at least ${BAYESIAN_MIN_RETURNS} returns (has ${clean.length}).`
        : "Bayesian return uncertainty needs returns with non-zero variation."
      : null;

  const conformalReason =
    conformal === null
      ? clean.length < CONFORMAL_MIN_RETURNS
        ? `Conformal prediction intervals need at least ${CONFORMAL_MIN_RETURNS} returns (has ${clean.length}).`
        : "Conformal prediction intervals need returns with non-zero variation."
      : null;

  return {
    advisoryOnly: true,
    bayesian,
    bayesianReason,
    conformal,
    conformalReason,
  };
};
