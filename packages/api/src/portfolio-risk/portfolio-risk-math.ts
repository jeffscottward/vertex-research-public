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

const covariance = (xs: readonly number[], ys: readonly number[]): number => {
  const meanX = average(xs);
  const meanY = average(ys);
  let sum = 0;
  for (let index = 0; index < xs.length; index += 1)
    sum += ((xs[index] as number) - meanX) * ((ys[index] as number) - meanY);
  return sum / (xs.length - 1);
};

/** Pearson correlation; null when either series has no variance. */
export const correlation = (
  xs: readonly number[],
  ys: readonly number[]
): number | null => {
  const denominator = Math.sqrt(covariance(xs, xs) * covariance(ys, ys));
  if (!(denominator > 0)) return null;
  return Math.max(-1, Math.min(1, covariance(xs, ys) / denominator));
};

/** OLS beta of `xs` on `market`; null when the market series has no variance. */
export const beta = (
  xs: readonly number[],
  market: readonly number[]
): number | null => {
  const variance = covariance(market, market);
  return variance > 0 ? covariance(xs, market) / variance : null;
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
