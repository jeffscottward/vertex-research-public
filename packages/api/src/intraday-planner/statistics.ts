import type { PlannerRate } from "../contracts/intraday-planner.ts";

const Z_95 = 1.96;

/** Hit rate with its 95% Wilson score interval; null without observations. */
export const wilsonRate = (hits: number, total: number): PlannerRate => {
  if (total === 0) return null;
  const rate = hits / total;
  const square = Z_95 * Z_95;
  const denominator = 1 + square / total;
  const centre = rate + square / (2 * total);
  const margin =
    Z_95 * Math.sqrt((rate * (1 - rate) + square / (4 * total)) / total);
  return {
    high: Math.min(1, (centre + margin) / denominator),
    low: Math.max(0, (centre - margin) / denominator),
    rate,
  };
};

/** Rate of the items that pass `hit`. */
export const rateOf = <T>(
  items: readonly T[],
  hit: (item: T) => boolean
): PlannerRate => wilsonRate(items.filter(hit).length, items.length);

export const mean = (values: readonly number[]): number | null =>
  values.length === 0
    ? null
    : values.reduce((sum, value) => sum + value, 0) / values.length;

export const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return (
    ((sorted[Math.ceil(middle) - 1] as number) +
      (sorted[Math.floor(middle)] as number)) /
    2
  );
};
