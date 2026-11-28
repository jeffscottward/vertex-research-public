// What: multi-asset calculators for the Quant lab: covariance and correlation matrices, portfolio risk, a sampled efficient frontier (Modern Portfolio Theory) and risk parity weights.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: docs/vertex-rebuild/londonstrategicedge-tools.md (LSE tools "Correlation Matrix", "Efficient Frontier", "Modern Portfolio Theory", "Risk Parity", "Correlation & Portfolio Risk").
import {
  at,
  covariance,
  mean,
  row,
  seededRandom,
  stdev,
  sum,
} from "./stats.ts";

export type Matrix = readonly (readonly number[])[];

const checkSeries = (series: Matrix): void => {
  if (series.length < 2) throw new RangeError("need at least 2 assets");
  const length = row(series, 0).length;
  if (length < 3) throw new RangeError("each asset needs at least 3 returns");
  if (series.some((xs) => xs.length !== length)) {
    throw new RangeError("every asset needs the same number of returns");
  }
};

export const covarianceMatrix = (series: Matrix): number[][] => {
  checkSeries(series);
  return series.map((xs) => series.map((ys) => covariance(xs, ys)));
};

/** Pearson correlation matrix; a flat series correlates 0 with others and 1 with itself. */
export const correlationMatrix = (series: Matrix): number[][] => {
  const cov = covarianceMatrix(series);
  return cov.map((covRow, i) =>
    covRow.map((value, j) => {
      if (i === j) return 1;
      const scale = Math.sqrt(at(row(cov, i), i) * at(row(cov, j), j));
      return scale === 0 ? 0 : value / scale;
    })
  );
};

/** Covariance times weights, the vector behind risk contributions. */
const covTimes = (cov: Matrix, weights: readonly number[]): number[] =>
  cov.map((covRow) => sum(covRow.map((c, j) => c * at(weights, j))));

export const portfolioVariance = (
  cov: Matrix,
  weights: readonly number[]
): number => sum(covTimes(cov, weights).map((x, i) => x * at(weights, i)));

/** Sampled-portfolio cap, so a typo cannot freeze the browser tab. */
export const MAX_SAMPLES = 20_000;

export type FrontierPoint = Readonly<{
  weights: readonly number[];
  /** Annualised expected return and volatility. */
  annualReturn: number;
  annualVolatility: number;
  sharpe: number;
}>;

export type FrontierReport = Readonly<{
  minimumVariance: FrontierPoint;
  maximumSharpe: FrontierPoint;
  /** Upper edge of the sampled cloud, ordered by volatility. */
  frontier: readonly FrontierPoint[];
  samples: number;
}>;

/** Long-only efficient frontier from seeded random portfolios. */
export const efficientFrontier = (
  series: Matrix,
  options: Readonly<{
    riskFree: number;
    periodsPerYear: number;
    samples: number;
    seed: number;
    buckets: number;
  }>
): FrontierReport => {
  const cov = covarianceMatrix(series);
  const { buckets, periodsPerYear, riskFree, samples, seed } = options;
  if (!Number.isInteger(samples) || samples < 10 || samples > MAX_SAMPLES) {
    throw new RangeError(
      `samples must be a whole number from 10 to ${MAX_SAMPLES}`
    );
  }
  const means = series.map((xs) => mean(xs));
  const random = seededRandom(seed);
  const evaluate = (weights: readonly number[]): FrontierPoint => {
    const annualReturn =
      sum(means.map((m, i) => m * at(weights, i))) * periodsPerYear;
    const annualVolatility = Math.sqrt(
      Math.max(0, portfolioVariance(cov, weights)) * periodsPerYear
    );
    return {
      annualReturn,
      annualVolatility,
      sharpe:
        annualVolatility === 0
          ? 0
          : (annualReturn - riskFree) / annualVolatility,
      weights,
    };
  };
  const points: FrontierPoint[] = [];
  // Corner portfolios first, so single-asset extremes are always on the chart.
  for (let i = 0; i < series.length; i += 1) {
    points.push(evaluate(series.map((_, j) => (i === j ? 1 : 0))));
  }
  while (points.length < samples) {
    const raw = series.map(() => -Math.log(random()));
    const total = sum(raw);
    points.push(evaluate(raw.map((x) => x / total)));
  }
  const byVolatility = [...points].sort(
    (a, b) => a.annualVolatility - b.annualVolatility
  );
  const minimumVariance = byVolatility[0] as FrontierPoint;
  const maximumSharpe = points.reduce((best, p) =>
    p.sharpe > best.sharpe ? p : best
  );
  const low = minimumVariance.annualVolatility;
  const high = (byVolatility.at(-1) as FrontierPoint).annualVolatility;
  const width = (high - low) / Math.max(1, buckets) || 1;
  const topByBucket = new Map<number, FrontierPoint>();
  for (const p of points) {
    const bucket = Math.min(
      buckets - 1,
      Math.floor((p.annualVolatility - low) / width)
    );
    const current = topByBucket.get(bucket);
    if (current === undefined || p.annualReturn > current.annualReturn) {
      topByBucket.set(bucket, p);
    }
  }
  const frontier: FrontierPoint[] = [];
  for (const p of [...topByBucket.values()].sort(
    (a, b) => a.annualVolatility - b.annualVolatility
  )) {
    const last = frontier.at(-1);
    if (last === undefined || p.annualReturn > last.annualReturn)
      frontier.push(p);
  }
  return { frontier, maximumSharpe, minimumVariance, samples: points.length };
};

export type RiskParityReport = Readonly<{
  inverseVolatility: readonly number[];
  equalRiskContribution: readonly number[];
  /** Share of portfolio variance from each asset under the equal-risk weights. */
  riskContributions: readonly number[];
  iterations: number;
}>;

/**
 * Inverse-volatility and equal-risk-contribution (ERC) weights, long-only, summing to 1.
 * ERC uses cyclical coordinate descent on ½·xᵀΣx − b·Σ ln xᵢ (b = 1/n), which is convex and
 * converges even when an asset hedges the others; it throws if `maxSweeps` is not enough.
 */
export const riskParity = (
  series: Matrix,
  maxSweeps = 10_000
): RiskParityReport => {
  const cov = covarianceMatrix(series);
  const vols = series.map((xs) => stdev(xs));
  if (vols.some((v) => v === 0)) {
    throw new RangeError(
      "risk parity needs every asset to have volatility > 0"
    );
  }
  const inverse = vols.map((v) => 1 / v);
  const inverseTotal = sum(inverse);
  const inverseVolatility = inverse.map((v) => v / inverseTotal);
  const contributions = (w: readonly number[]) => {
    const marginal = covTimes(cov, w);
    const total = sum(marginal.map((m, i) => m * at(w, i)));
    return marginal.map((m, i) => (m * at(w, i)) / total);
  };
  const target = 1 / series.length;
  const x = [...inverseVolatility];
  let iterations = 0;
  while (!contributions(x).every((c) => Math.abs(c - target) < 1e-9)) {
    if (iterations === maxSweeps) {
      throw new RangeError("risk parity did not converge");
    }
    for (let i = 0; i < x.length; i += 1) {
      const covRow = row(cov, i);
      const variance = at(covRow, i);
      const cross = sum(covRow.map((c, j) => (i === j ? 0 : c * at(x, j))));
      x[i] =
        (-cross + Math.sqrt(cross * cross + 4 * variance * target)) /
        (2 * variance);
    }
    iterations += 1;
  }
  const total = sum(x);
  const weights = x.map((w) => w / total);
  return {
    equalRiskContribution: weights,
    inverseVolatility,
    iterations,
    riskContributions: contributions(weights),
  };
};
