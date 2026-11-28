// What: time-series calculators for the Quant lab: a one-dimensional Kalman filter, AR(1) fit and forecast, GARCH(1,1) volatility fit and forecast, the Dickey-Fuller stationarity test and walk-forward window plans.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: docs/vertex-rebuild/londonstrategicedge-tools.md (LSE tools "Kalman Filter", "ARIMA & GARCH", "Stationarity", "Walk Forward Analysis").
import { at, mean, sum } from "./stats.ts";

export type KalmanReport = Readonly<{
  estimates: readonly number[];
  /** Kalman gain at each step; it settles as the filter learns the noise ratio. */
  gains: readonly number[];
  finalVariance: number;
}>;

/** Local-level Kalman filter: state x_t = x_{t-1} + w (variance q), observation y_t = x_t + v (variance r). */
export const kalmanFilter = (
  observations: readonly number[],
  options: Readonly<{ processVariance: number; measurementVariance: number }>
): KalmanReport => {
  const { measurementVariance: r, processVariance: q } = options;
  if (observations.length === 0)
    throw new RangeError("Kalman filter needs observations");
  if (!(q >= 0 && r > 0)) {
    throw new RangeError(
      "process variance must be ≥ 0 and measurement variance > 0"
    );
  }
  let estimate = at(observations, 0);
  let variance = r;
  const estimates = [estimate];
  const gains = [0];
  for (const y of observations.slice(1)) {
    const predicted = variance + q;
    const gain = predicted / (predicted + r);
    estimate += gain * (y - estimate);
    variance = (1 - gain) * predicted;
    estimates.push(estimate);
    gains.push(gain);
  }
  return { estimates, finalVariance: variance, gains };
};

type Regression = Readonly<{
  intercept: number;
  slope: number;
  slopeStdError: number;
}>;

/** Ordinary least squares of y on x with an intercept. */
const ols = (x: readonly number[], y: readonly number[]): Regression => {
  const mx = mean(x);
  const my = mean(y);
  const sxx = sum(x.map((v) => (v - mx) ** 2));
  if (sxx === 0) throw new RangeError("the series is constant");
  const slope = sum(x.map((v, i) => (v - mx) * (at(y, i) - my))) / sxx;
  const intercept = my - slope * mx;
  const residuals = x.map((v, i) => at(y, i) - intercept - slope * v);
  const sigma2 = sum(residuals.map((e) => e * e)) / Math.max(1, x.length - 2);
  return { intercept, slope, slopeStdError: Math.sqrt(sigma2 / sxx) };
};

export type ArReport = Readonly<{
  intercept: number;
  phi: number;
  /** Long-run mean c / (1 - phi), or null for a unit root. */
  longRunMean: number | null;
  forecast: readonly number[];
}>;

/** AR(1) fit by OLS, y_t = c + phi * y_{t-1}, and an n-step forecast. */
export const autoregression = (
  series: readonly number[],
  steps: number
): ArReport => {
  if (series.length < 4) throw new RangeError("AR(1) needs at least 4 values");
  const { intercept, slope: phi } = ols(series.slice(0, -1), series.slice(1));
  const forecast: number[] = [];
  let last = series.at(-1) as number;
  for (let i = 0; i < steps; i += 1) {
    last = intercept + phi * last;
    forecast.push(last);
  }
  return {
    forecast,
    intercept,
    longRunMean: phi === 1 ? null : intercept / (1 - phi),
    phi,
  };
};

export type GarchReport = Readonly<{
  omega: number;
  alpha: number;
  beta: number;
  /** Unconditional (long-run) variance omega / (1 - alpha - beta). */
  longRunVariance: number;
  logLikelihood: number;
  /** Conditional variance at each observed step, then the forecast. */
  conditionalVariance: readonly number[];
  forecastVariance: readonly number[];
}>;

const garchPath = (
  returns: readonly number[],
  omega: number,
  alpha: number,
  beta: number,
  start: number
): number[] => {
  const path = [start];
  for (const r of returns.slice(0, -1)) {
    path.push(omega + alpha * r * r + beta * (path.at(-1) as number));
  }
  return path;
};

/** GARCH(1,1) by a grid search of the Gaussian likelihood with variance targeting (omega from the sample variance). */
export const fitGarch = (
  returns: readonly number[],
  steps: number
): GarchReport => {
  if (returns.length < 10)
    throw new RangeError("GARCH needs at least 10 returns");
  const m = mean(returns);
  const centred = returns.map((r) => r - m);
  const sampleVariance = sum(centred.map((r) => r * r)) / centred.length;
  if (returns.every((r) => r === returns[0]))
    throw new RangeError("the series is constant");
  let best = { alpha: 0, beta: 0, ll: Number.NEGATIVE_INFINITY };
  for (let a = 0.01; a < 0.31; a += 0.01) {
    for (let b = 0.5; a + b < 0.999; b += 0.01) {
      const omega = sampleVariance * (1 - a - b);
      const path = garchPath(centred, omega, a, b, sampleVariance);
      const ll =
        -0.5 *
        sum(
          path.map(
            (h, i) => Math.log(2 * Math.PI * h) + at(centred, i) ** 2 / h
          )
        );
      if (ll > best.ll) best = { alpha: a, beta: b, ll };
    }
  }
  const { alpha, beta } = best;
  const omega = sampleVariance * (1 - alpha - beta);
  const conditionalVariance = garchPath(
    centred,
    omega,
    alpha,
    beta,
    sampleVariance
  );
  const forecastVariance: number[] = [];
  let next =
    omega +
    alpha * (centred.at(-1) as number) ** 2 +
    beta * (conditionalVariance.at(-1) as number);
  for (let i = 0; i < steps; i += 1) {
    forecastVariance.push(next);
    next = omega + (alpha + beta) * next;
  }
  return {
    alpha,
    beta,
    conditionalVariance,
    forecastVariance,
    logLikelihood: best.ll,
    longRunVariance: sampleVariance,
    omega,
  };
};

export type StationarityReport = Readonly<{
  /** t-statistic of gamma in Δy_t = a + gamma * y_{t-1} + e. */
  statistic: number;
  /** MacKinnon asymptotic critical values for the test with a constant. */
  criticalValues: Readonly<{ "1%": number; "5%": number; "10%": number }>;
  /** True when the statistic is below the 5% critical value (reject the unit root). */
  stationaryAt5Percent: boolean;
}>;

/** Dickey-Fuller test with a constant and no lagged differences. */
export const dickeyFuller = (series: readonly number[]): StationarityReport => {
  if (series.length < 10)
    throw new RangeError("the test needs at least 10 values");
  const lagged = series.slice(0, -1);
  const diffs = series.slice(1).map((y, i) => y - at(series, i));
  const { slope, slopeStdError } = ols(lagged, diffs);
  const statistic =
    slopeStdError === 0 ? Number.NEGATIVE_INFINITY : slope / slopeStdError;
  const criticalValues = { "1%": -3.43, "5%": -2.86, "10%": -2.57 } as const;
  return {
    criticalValues,
    stationaryAt5Percent: statistic < criticalValues["5%"],
    statistic,
  };
};

export type WalkForwardWindow = Readonly<{
  fold: number;
  trainStart: number;
  trainEnd: number;
  testStart: number;
  testEnd: number;
}>;

/** Walk-forward folds over `length` points; end indexes are exclusive. Anchored windows keep start 0. */
export const walkForwardWindows = (
  options: Readonly<{
    length: number;
    trainSize: number;
    testSize: number;
    anchored: boolean;
  }>
): WalkForwardWindow[] => {
  const { anchored, length, testSize, trainSize } = options;
  if (
    ![length, trainSize, testSize].every((n) => Number.isInteger(n) && n > 0)
  ) {
    throw new RangeError(
      "length, train and test sizes must be whole numbers > 0"
    );
  }
  const windows: WalkForwardWindow[] = [];
  for (
    let testStart = trainSize;
    testStart + testSize <= length;
    testStart += testSize
  ) {
    windows.push({
      fold: windows.length + 1,
      testEnd: testStart + testSize,
      testStart,
      trainEnd: testStart,
      trainStart: anchored ? 0 : testStart - trainSize,
    });
  }
  return windows;
};
