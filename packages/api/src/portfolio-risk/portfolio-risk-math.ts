// What: return statistics and option repricing for the portfolio risk report (report.ts).
// Pure math, no I/O. Research numbers only: nothing here reads or changes an order or a risk setting.
import type { DailyClose } from "../basket-index.ts";
import {
  blackScholes,
  type OptionRight,
} from "../options/options-chain-greeks.ts";

// Assumed annual risk-free rate and dividend yield of the option model (stated in the report).
export const RISK_FREE_RATE = 0.04;
const DIVIDEND_YIELD = 0;
// Implied volatility search range (annual) and bisection steps.
export const MIN_VOLATILITY = 0.01;
export const MAX_VOLATILITY = 5;
const IV_STEPS = 80;

const intrinsic = (right: OptionRight, spot: number, strike: number): number =>
  Math.max(0, right === "call" ? spot - strike : strike - spot);

/**
 * Black-Scholes value per share; intrinsic value at or after expiry and wherever the model has no
 * value (for example a spot of zero).
 */
export const optionValue = (
  right: OptionRight,
  spot: number,
  strike: number,
  years: number,
  volatility: number
): number =>
  (years > 0
    ? blackScholes({
        dividendYield: DIVIDEND_YIELD,
        rate: RISK_FREE_RATE,
        right,
        spot,
        strike,
        volatility,
        years,
      })?.price
    : undefined) ?? intrinsic(right, spot, strike);

export type ImpliedVolatility = Readonly<{
  volatility: number;
  // The mark lies outside the model prices of the search range; the nearest bound is used.
  clamped: boolean;
}>;

/** Volatility whose Black-Scholes value equals `mark` (bisection; the value rises with volatility). */
export const impliedVolatility = (
  right: OptionRight,
  mark: number,
  spot: number,
  strike: number,
  years: number
): ImpliedVolatility => {
  const value = (volatility: number) =>
    optionValue(right, spot, strike, years, volatility);
  if (mark <= value(MIN_VOLATILITY))
    return { clamped: true, volatility: MIN_VOLATILITY };
  if (mark >= value(MAX_VOLATILITY))
    return { clamped: true, volatility: MAX_VOLATILITY };
  let low = MIN_VOLATILITY;
  let high = MAX_VOLATILITY;
  for (let step = 0; step < IV_STEPS; step += 1) {
    const middle = (low + high) / 2;
    if (value(middle) < mark) low = middle;
    else high = middle;
  }
  return { clamped: false, volatility: (low + high) / 2 };
};

/** Simple daily returns by date (the later close's date), from closes in any order. */
export const dailyReturns = (
  closes: readonly DailyClose[],
  maxObservations: number
): ReadonlyMap<string, number> => {
  const sorted = closes
    .filter((close) => Number.isFinite(close.close) && close.close > 0)
    .toSorted((left, right) => left.date.localeCompare(right.date));
  const returns: [string, number][] = [];
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1] as DailyClose;
    const current = sorted[index] as DailyClose;
    if (current.date !== previous.date)
      returns.push([current.date, current.close / previous.close - 1]);
  }
  return new Map(returns.slice(-maxObservations));
};

export type AlignedReturns = Readonly<{
  dates: readonly string[];
  // columns[i][t]: return of series i on dates[t].
  columns: readonly (readonly number[])[];
}>;

/** Dates present in every series (ascending) and each series' returns on them. */
export const alignReturns = (
  series: readonly ReadonlyMap<string, number>[]
): AlignedReturns => {
  const [first, ...rest] = series;
  const dates =
    first === undefined
      ? []
      : [...first.keys()]
          .filter((date) => rest.every((other) => other.has(date)))
          .toSorted();
  return {
    columns: series.map((returns) =>
      dates.map((date) => returns.get(date) as number)
    ),
    dates,
  };
};

const average = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Every series on one shared ascending date grid, so pairs need no per-pair date matching.
 * A date a series has no return for is NaN in its column.
 */
export const returnColumns = (
  series: ReadonlyMap<string, ReadonlyMap<string, number>>
): ReadonlyMap<string, Float64Array> => {
  const dates = [
    ...new Set([...series.values()].flatMap((returns) => [...returns.keys()])),
  ].toSorted();
  const slot = new Map(dates.map((date, index) => [date, index]));
  return new Map(
    [...series].map(([name, returns]) => {
      const column = new Float64Array(dates.length).fill(Number.NaN);
      for (const [date, value] of returns)
        column[slot.get(date) as number] = value;
      return [name, column];
    })
  );
};

export type PairStats = Readonly<{
  // Dates both columns have a return for.
  observations: number;
  // Pearson correlation; null when either side has no variance.
  correlation: number | null;
  // OLS beta of `xs` on `ys`; null when `ys` has no variance.
  beta: number | null;
}>;

/** Correlation and beta of two columns of returnColumns over their common dates (two passes). */
export const pairStats = (xs: Float64Array, ys: Float64Array): PairStats => {
  let observations = 0;
  let sumX = 0;
  let sumY = 0;
  for (let index = 0; index < xs.length; index += 1) {
    const x = xs[index] as number;
    const y = ys[index] as number;
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    observations += 1;
    sumX += x;
    sumY += y;
  }
  // With no common date the means are NaN, so the second pass skips every date: both stay null.
  const meanX = sumX / observations;
  const meanY = sumY / observations;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let index = 0; index < xs.length; index += 1) {
    const x = (xs[index] as number) - meanX;
    const y = (ys[index] as number) - meanY;
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  return {
    observations,
    correlation:
      xx > 0 && yy > 0
        ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy)))
        : null,
    beta: yy > 0 ? xy / yy : null,
  };
};

export type TailRisk = Readonly<{
  valueAtRisk: number;
  expectedShortfall: number;
}>;

/**
 * Historical VaR and ES of profit-and-loss scenarios as positive losses. The tail is the worst
 * ceil((1 - confidence) * n) scenarios (at least one): VaR is the best of them, ES their mean.
 */
export const tailRisk = (
  pnls: readonly number[],
  confidence: number
): TailRisk => {
  const sorted = pnls.toSorted((left, right) => left - right);
  const count = Math.max(1, Math.ceil((1 - confidence) * sorted.length - 1e-9));
  const tail = sorted.slice(0, count);
  return {
    expectedShortfall: -average(tail),
    valueAtRisk: -(tail.at(-1) as number),
  };
};
