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

/** Forecast horizons are capped so a typo cannot freeze the browser tab. */
export const MAX_FORECAST_STEPS = 250;
/** Walk-forward plans are capped for the same reason. */
export const MAX_WALK_FORWARD_FOLDS = 500;

const checkSteps = (steps: number): void => {
  if (!Number.isInteger(steps) || steps < 1 || steps > MAX_FORECAST_STEPS) {
    throw new RangeError(
      `forecast steps must be a whole number from 1 to ${MAX_FORECAST_STEPS}`
    );
  }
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
  checkSteps(steps);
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
  /** True when the best grid point is on any grid edge (alpha 0 or 0.30, beta 0, or alpha + beta at its limit), so the fit may be weak. */
  onGridEdge: boolean;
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

/** GARCH(1,1) by a grid search (alpha 0-0.30, beta 0-0.99, step 0.01, alpha + beta < 0.999) of the Gaussian likelihood with variance targeting (omega from the sample variance). */
export const fitGarch = (
  returns: readonly number[],
  steps: number
): GarchReport => {
  if (returns.length < 10)
    throw new RangeError("GARCH needs at least 10 returns");
  checkSteps(steps);
  const m = mean(returns);
  const centred = returns.map((r) => r - m);
  const sampleVariance = sum(centred.map((r) => r * r)) / centred.length;
  if (returns.every((r) => r === returns[0]))
    throw new RangeError("the series is constant");
  let best = { alpha: 0, beta: 0, ll: Number.NEGATIVE_INFINITY };
  for (let ai = 0; ai <= 30; ai += 1) {
    const a = ai / 100;
    for (let bi = 0; a + bi / 100 < 0.999; bi += 1) {
      const b = bi / 100;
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
    // Any edge of the grid: no ARCH term, no GARCH term, the alpha cap or the stationarity limit.
    onGridEdge: [
      alpha === 0,
      beta === 0,
      alpha === 0.3,
      alpha + beta + 0.01 >= 0.999,
    ].some(Boolean),
  };
};

export type StationarityReport = Readonly<{
  /** t-statistic of gamma in Δy_t = a + gamma * y_{t-1} + e. */
  statistic: number;
  /** MacKinnon (2010) finite-sample critical values for the test with a constant, T = n - 1. */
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
  const t = series.length - 1;
  // MacKinnon (2010) table 2, constant, one variable: tau = b0 + b1/T + b2/T^2 + b3/T^3.
  const mackinnon = (b0: number, b1: number, b2: number, b3: number) =>
    b0 + b1 / t + b2 / t ** 2 + b3 / t ** 3;
  const criticalValues = {
    "1%": mackinnon(-3.430_35, -6.5393, -16.786, -79.433),
    "5%": mackinnon(-2.861_54, -2.8903, -4.234, -40.04),
    "10%": mackinnon(-2.566_77, -1.5384, -2.809, 0),
  };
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
  if (Math.floor((length - trainSize) / testSize) > MAX_WALK_FORWARD_FOLDS) {
    throw new RangeError(
      `the plan would have more than ${MAX_WALK_FORWARD_FOLDS} folds`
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
