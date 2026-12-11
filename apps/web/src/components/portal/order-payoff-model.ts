import type { AttachedExitPlan } from "@darkfactory/api";

/**
 * Pure payoff-range model for a prepared or submitted Vertex option order.
 * Computes the P&L curve across option/spread exit prices, marking Entry,
 * Breakeven, Profit Target, Stop/Max-Loss, Profit Range, and Risk/Reward.
 */
export type OrderPayoffInput = Readonly<{
  attachedExitPlan?: AttachedExitPlan | null | undefined;
  contractLabel: string;
  /** Net entry price per contract/spread: positive = debit paid, negative = credit received. */
  entryPrice: number;
  quantity: number;
  status: string;
  symbol: string;
}>;

export type PayoffPoint = Readonly<{
  pnlUsd: number;
  price: number;
}>;

export type OrderPayoffSummary = Readonly<{
  breakevenPrice: number;
  entryPrice: number;
  isCredit: boolean;
  maxLossUsd: number | null;
  maxProfitUsd: number | null;
  points: readonly PayoffPoint[];
  profitRange: Readonly<{ from: number; to: number }> | null;
  profitTargetPrice: number | null;
  riskRewardRatio: number | null;
  stopLossPrice: number | null;
}>;

const CONTRACT_MULTIPLIER = 100;
const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Computes P&L in USD at a given option/spread exit price.
 * For debit orders (entryPrice > 0): (exitPrice - entryPrice) * qty * 100.
 * For credit orders (entryPrice < 0): (|entryPrice| - exitPrice) * qty * 100.
 */
export const payoffAtExitPrice = (
  entryPrice: number,
  exitPrice: number,
  quantity: number
): number => {
  const perContract =
    entryPrice < 0 ? Math.abs(entryPrice) - exitPrice : exitPrice - entryPrice;
  return round2(perContract * quantity * CONTRACT_MULTIPLIER);
};

export const buildOrderPayoffSummary = (
  input: OrderPayoffInput
): OrderPayoffSummary => {
  const isCredit = input.entryPrice < 0;
  const absEntry = Math.abs(input.entryPrice);
  const plan = input.attachedExitPlan ?? null;
  const profitTargetPrice = plan?.profitTargetPrice ?? null;
  const stopLossPrice = plan?.stopLossPrice ?? null;

  const anchorPrices = [
    absEntry,
    profitTargetPrice ?? absEntry * (isCredit ? 0.5 : 1.3),
    stopLossPrice ?? absEntry * (isCredit ? 1.5 : 0.7),
  ];
  const minPrice = Math.max(0, round2(Math.min(...anchorPrices) * 0.85));
  const maxPrice = round2(Math.max(...anchorPrices, absEntry + 0.5) * 1.15);
  const steps = 24;
  const stepSize = (maxPrice - minPrice) / steps;

  const points: PayoffPoint[] = Array.from({ length: steps + 1 }, (_, i) => {
    const price = round2(minPrice + stepSize * i);
    return {
      pnlUsd: payoffAtExitPrice(input.entryPrice, price, input.quantity),
      price,
    };
  });

  const maxProfitUsd =
    profitTargetPrice === null
      ? null
      : Math.max(
          0,
          payoffAtExitPrice(input.entryPrice, profitTargetPrice, input.quantity)
        );
  const maxLossUsd =
    stopLossPrice === null
      ? null
      : Math.abs(
          Math.min(
            0,
            payoffAtExitPrice(input.entryPrice, stopLossPrice, input.quantity)
          )
        );
  const riskRewardRatio =
    maxProfitUsd !== null && maxLossUsd !== null && maxLossUsd > 0
      ? round2(maxProfitUsd / maxLossUsd)
      : null;

  const profitRange =
    profitTargetPrice === null
      ? null
      : isCredit
        ? { from: profitTargetPrice, to: absEntry }
        : { from: absEntry, to: profitTargetPrice };

  return {
    breakevenPrice: round2(absEntry),
    entryPrice: round2(absEntry),
    isCredit,
    maxLossUsd,
    maxProfitUsd,
    points,
    profitRange,
    profitTargetPrice,
    riskRewardRatio,
    stopLossPrice,
  };
};
