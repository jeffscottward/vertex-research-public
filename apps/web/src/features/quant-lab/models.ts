// What: market-making and model-evaluation calculators for the Quant lab: Avellaneda-Stoikov quotes and classification metrics from a confusion matrix.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: docs/vertex-rebuild/londonstrategicedge-tools.md (LSE tools "Avellaneda Stoikov Market Making Model", "Model Evaluation").
// Theory only: the quotes are never sent anywhere.

export type QuoteReport = Readonly<{
  /** Mid price shifted against the inventory: s - q * gamma * sigma^2 * (T - t). */
  reservationPrice: number;
  /** Optimal total spread: gamma * sigma^2 * (T - t) + (2 / gamma) * ln(1 + gamma / k). */
  spread: number;
  bid: number;
  ask: number;
}>;

export const avellanedaStoikov = (
  input: Readonly<{
    mid: number;
    /** Signed inventory in units. */
    inventory: number;
    /** Risk aversion gamma > 0. */
    riskAversion: number;
    /** Price volatility per unit of time. */
    volatility: number;
    /** Time left in the session, in the same time unit. */
    timeLeft: number;
    /** Order-arrival decay k > 0. */
    arrivalDecay: number;
  }>
): QuoteReport => {
  const {
    arrivalDecay: k,
    inventory: q,
    mid,
    riskAversion: g,
    timeLeft,
    volatility,
  } = input;
  if (!(g > 0 && k > 0))
    throw new RangeError("risk aversion and arrival decay must be > 0");
  if (!(timeLeft >= 0 && volatility >= 0)) {
    throw new RangeError("time left and volatility must be ≥ 0");
  }
  const inventoryRisk = g * volatility ** 2 * timeLeft;
  const reservationPrice = mid - q * inventoryRisk;
  const spread = inventoryRisk + (2 / g) * Math.log(1 + g / k);
  return {
    ask: reservationPrice + spread / 2,
    bid: reservationPrice - spread / 2,
    reservationPrice,
    spread,
  };
};

export type ClassificationReport = Readonly<{
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  specificity: number;
  /** Matthews correlation coefficient, robust to unbalanced classes. */
  mcc: number;
}>;

const safeDivide = (top: number, bottom: number) =>
  bottom === 0 ? 0 : top / bottom;

export const classificationMetrics = (
  counts: Readonly<{
    truePositive: number;
    falsePositive: number;
    trueNegative: number;
    falseNegative: number;
  }>
): ClassificationReport => {
  const {
    falseNegative: fn,
    falsePositive: fp,
    trueNegative: tn,
    truePositive: tp,
  } = counts;
  if ([tp, fp, tn, fn].some((n) => !Number.isInteger(n) || n < 0)) {
    throw new RangeError("counts must be whole numbers ≥ 0");
  }
  const precision = safeDivide(tp, tp + fp);
  const recall = safeDivide(tp, tp + fn);
  return {
    accuracy: safeDivide(tp + tn, tp + fp + tn + fn),
    f1: safeDivide(2 * precision * recall, precision + recall),
    mcc: safeDivide(
      tp * tn - fp * fn,
      Math.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn))
    ),
    precision,
    recall,
    specificity: safeDivide(tn, tn + fp),
  };
};
