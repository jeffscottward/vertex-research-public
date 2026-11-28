// What: return-series risk calculators for the Quant lab: Value at Risk and Expected Shortfall (historical, parametric, Monte Carlo), drawdown analysis, risk-adjusted ratios and position-sizing math.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: docs/vertex-rebuild/londonstrategicedge-tools.md (LSE tools "Monte Carlo VaR", "VaR & Expected Shortfall", "Drawdown Analysis", "Risk Adjusted Returns", "Position Sizing").
// Research math only: nothing here reads or changes an engine's risk settings, caps or orders.
import {
  gaussian,
  mean,
  normalInv,
  normalPdf,
  quantile,
  seededRandom,
  stdev,
} from "./stats.ts";

/** Simulation count cap, so a typo cannot freeze the browser tab. */
export const MAX_SIMULATIONS = 100_000;

export type VarMethodResult = Readonly<{
  /** Loss threshold as a positive fraction of value (0.02 = 2%). */
  valueAtRisk: number;
  /** Mean loss beyond the VaR threshold, as a positive fraction. */
  expectedShortfall: number;
}>;

export type VarReport = Readonly<{
  confidence: number;
  horizonDays: number;
  historical: VarMethodResult;
  parametric: VarMethodResult;
  monteCarlo: VarMethodResult;
}>;

export type VarInput = Readonly<{
  returns: readonly number[];
  confidence: number;
  horizonDays: number;
  simulations: number;
  seed: number;
}>;

const tailLoss = (
  outcomes: readonly number[],
  confidence: number
): VarMethodResult => {
  const cut = quantile(outcomes, 1 - confidence);
  const tail = outcomes.filter((x) => x <= cut);
  return {
    expectedShortfall: Math.max(0, -mean(tail)),
    valueAtRisk: Math.max(0, -cut),
  };
};

/** Scales one-day returns to an n-day horizon by summing overlapping n-day windows. */
const horizonReturns = (
  returns: readonly number[],
  horizonDays: number
): number[] => {
  if (horizonDays === 1) return [...returns];
  const windows: number[] = [];
  for (let start = 0; start + horizonDays <= returns.length; start += 1) {
    windows.push(
      returns.slice(start, start + horizonDays).reduce((a, b) => a + b, 0)
    );
  }
  return windows;
};

/** VaR and ES by three methods; returns are simple one-day returns as fractions. */
export const valueAtRisk = (input: VarInput): VarReport => {
  const { confidence, horizonDays, returns, seed, simulations } = input;
  if (returns.length < 2) throw new RangeError("VaR needs at least 2 returns");
  if (!(confidence > 0.5 && confidence < 1)) {
    throw new RangeError("confidence must be between 0.5 and 1");
  }
  if (!Number.isInteger(horizonDays) || horizonDays < 1) {
    throw new RangeError("horizon must be a whole number of days ≥ 1");
  }
  if (horizonDays > returns.length) {
    throw new RangeError("horizon is longer than the return series");
  }
  if (
    !Number.isInteger(simulations) ||
    simulations < 100 ||
    simulations > MAX_SIMULATIONS
  ) {
    throw new RangeError(
      `simulations must be a whole number from 100 to ${MAX_SIMULATIONS}`
    );
  }
  const mu = mean(returns) * horizonDays;
  const sigma = stdev(returns) * Math.sqrt(horizonDays);
  const z = normalInv(1 - confidence);
  const parametricVar = Math.max(0, -(mu + z * sigma));
  const parametricEs = Math.max(
    0,
    -(mu - (sigma * normalPdf(z)) / (1 - confidence))
  );
  const draw = gaussian(seededRandom(seed));
  const simulated = Array.from(
    { length: simulations },
    () => mu + sigma * draw()
  );
  return {
    confidence,
    historical: tailLoss(horizonReturns(returns, horizonDays), confidence),
    horizonDays,
    monteCarlo: tailLoss(simulated, confidence),
    parametric: { expectedShortfall: parametricEs, valueAtRisk: parametricVar },
  };
};

export type DrawdownReport = Readonly<{
  /** Equity curve starting at 1. */
  equity: readonly number[];
  /** Drawdown at each point as a non-positive fraction of the running peak. */
  underwater: readonly number[];
  maxDrawdown: number;
  /** Index of the peak and trough of the deepest drawdown in the equity curve. */
  peakIndex: number;
  troughIndex: number;
  /** Points from trough back to the old peak, or null while still under water. */
  recoveryIndex: number | null;
  /** Longest run of points spent below a previous peak. */
  longestDurationPoints: number;
}>;

export const drawdownAnalysis = (
  returns: readonly number[]
): DrawdownReport => {
  if (returns.length === 0) throw new RangeError("drawdown needs returns");
  const equity = [1];
  for (const r of returns) equity.push((equity.at(-1) as number) * (1 + r));
  let peak = 1;
  let peakAt = 0;
  let worst = 0;
  let worstPeak = 0;
  let worstTrough = 0;
  let run = 0;
  let longest = 0;
  const underwater = equity.map((value, i) => {
    if (value >= peak) {
      peak = value;
      peakAt = i;
      run = 0;
    } else {
      run += 1;
      longest = Math.max(longest, run);
    }
    const dd = value / peak - 1;
    if (dd < worst) {
      worst = dd;
      worstPeak = peakAt;
      worstTrough = i;
    }
    return dd;
  });
  const peakValue = equity[worstPeak] as number;
  const recovery = equity.findIndex(
    (value, i) => i > worstTrough && value >= peakValue
  );
  return {
    equity,
    longestDurationPoints: longest,
    maxDrawdown: Math.abs(worst),
    peakIndex: worstPeak,
    recoveryIndex: worst === 0 || recovery === -1 ? null : recovery,
    troughIndex: worstTrough,
    underwater,
  };
};

export type RatioReport = Readonly<{
  annualReturn: number;
  annualVolatility: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  /** Null when no benchmark series is given. */
  informationRatio: number | null;
}>;

/** Annualised ratios; `riskFree` is an annual rate, `periodsPerYear` 252 for daily data. */
export const riskAdjustedReturns = (
  returns: readonly number[],
  options: Readonly<{
    riskFree: number;
    periodsPerYear: number;
    benchmark?: readonly number[];
  }>
): RatioReport => {
  if (returns.length < 2)
    throw new RangeError("ratios need at least 2 returns");
  const { periodsPerYear, riskFree } = options;
  const rfPeriod = riskFree / periodsPerYear;
  const excess = returns.map((r) => r - rfPeriod);
  const volatility = stdev(returns);
  const downside = Math.sqrt(
    excess.reduce((total, r) => total + Math.min(r, 0) ** 2, 0) / excess.length
  );
  const annualReturn = mean(returns) * periodsPerYear;
  const annualVolatility = volatility * Math.sqrt(periodsPerYear);
  const ratio = (top: number, bottom: number) =>
    bottom === 0 ? 0 : top / bottom;
  const { maxDrawdown } = drawdownAnalysis(returns);
  let informationRatio: number | null = null;
  if (options.benchmark !== undefined) {
    const { benchmark } = options;
    if (benchmark.length !== returns.length) {
      throw new RangeError("benchmark must have the same length as returns");
    }
    const active = returns.map((r, i) => r - (benchmark[i] as number));
    informationRatio = ratio(
      mean(active) * periodsPerYear,
      stdev(active) * Math.sqrt(periodsPerYear)
    );
  }
  return {
    annualReturn,
    annualVolatility,
    calmar: ratio(annualReturn, maxDrawdown),
    informationRatio,
    sharpe: ratio(mean(excess) * periodsPerYear, annualVolatility),
    sortino: ratio(
      mean(excess) * periodsPerYear,
      downside * Math.sqrt(periodsPerYear)
    ),
  };
};

export type SizingInput = Readonly<{
  winRate: number;
  /** Average win divided by average loss. */
  payoffRatio: number;
  /** Fraction of full Kelly to report (0.5 = half Kelly). */
  kellyFraction: number;
  /** Capital fraction risked per trade under fixed-fractional sizing. */
  riskPerTrade: number;
  /** Distance to the stop as a fraction of price. */
  stopDistance: number;
  /** Target annual volatility and the instrument's annual volatility, for volatility targeting. */
  targetVolatility: number;
  assetVolatility: number;
}>;

export type SizingReport = Readonly<{
  fullKelly: number;
  fractionalKelly: number;
  /** Expected value per unit risked: p * b - (1 - p). */
  edge: number;
  fixedFractionalExposure: number;
  volatilityTargetExposure: number;
}>;

/** Research sizing math, as fractions of capital. Kelly is floored at 0 (no bet without an edge). */
export const positionSizing = (input: SizingInput): SizingReport => {
  const {
    assetVolatility,
    kellyFraction,
    payoffRatio,
    riskPerTrade,
    stopDistance,
    targetVolatility,
    winRate,
  } = input;
  if (!(winRate >= 0 && winRate <= 1))
    throw new RangeError("win rate must be 0-1");
  if (!(payoffRatio > 0)) throw new RangeError("payoff ratio must be > 0");
  if (!(stopDistance > 0)) throw new RangeError("stop distance must be > 0");
  if (!(assetVolatility > 0))
    throw new RangeError("asset volatility must be > 0");
  const edge = winRate * payoffRatio - (1 - winRate);
  const fullKelly = Math.max(0, edge / payoffRatio);
  return {
    edge,
    fixedFractionalExposure: riskPerTrade / stopDistance,
    fractionalKelly: fullKelly * kellyFraction,
    fullKelly,
    volatilityTargetExposure: targetVolatility / assetVolatility,
  };
};
