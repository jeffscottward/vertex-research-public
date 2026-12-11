import { z } from "zod";

/**
 * Two-sided attached exit plan required for opening Vertex option orders
 * (owner request 2026-12-11, owner Discord message (private)):
 * every opening trade defines both a profit target exit and a stop/max-loss
 * protection exit plus its entry thesis before submission.
 *
 * Options-only, defined-risk structure classification, and the 2% NLV max-loss
 * cap remain enforced by `final-order-gate.ts` and `vertex-orders-rules.ts`.
 * This module validates the two-sided exit price ordering and computes
 * planned profit, planned stop loss, and risk/reward ratio.
 */
export const AttachedExitPlanSchema = z
  .object({
    entryThesis: z
      .string()
      .trim()
      .min(1, "Entry thesis is required")
      .max(500, "Entry thesis must be at most 500 characters"),
    profitTargetPrice: z.number().finite().min(0).max(100_000),
    stopLossPrice: z.number().finite().min(0).max(100_000),
  })
  .strict();

export type AttachedExitPlan = z.infer<typeof AttachedExitPlanSchema>;

export type AttachedExitValidationInput = Readonly<{
  /** Net entry price per contract/spread: positive = debit paid, negative = credit received. */
  entryPrice: number;
  plan: AttachedExitPlan | null | undefined;
  quantity: number;
  /** Required when entryPrice < 0 (credit vertical) to bound stopLossPrice <= spreadWidth. */
  spreadWidth?: number | null | undefined;
}>;

export type AttachedExitValidationResult = Readonly<{
  maxLossUsd: number | null;
  maxProfitUsd: number | null;
  reasons: readonly string[];
  riskRewardRatio: number | null;
  valid: boolean;
}>;

const CONTRACT_MULTIPLIER = 100;
const round2 = (value: number): number => Math.round(value * 100) / 100;

const invalidResult = (
  reasons: readonly string[]
): AttachedExitValidationResult => ({
  maxLossUsd: null,
  maxProfitUsd: null,
  reasons,
  riskRewardRatio: null,
  valid: false,
});

const checkDebitExits = (
  entryPrice: number,
  plan: AttachedExitPlan
): Readonly<{
  lossPerContract: number;
  profitPerContract: number;
  reasons: string[];
}> => {
  const reasons: string[] = [];
  if (!(plan.profitTargetPrice > entryPrice)) {
    reasons.push(
      `Profit target (${plan.profitTargetPrice}) must be above entry price (${entryPrice}) for a debit order.`
    );
  }
  if (!(plan.stopLossPrice < entryPrice)) {
    reasons.push(
      `Stop/max-loss exit (${plan.stopLossPrice}) must be below entry price (${entryPrice}) for a debit order.`
    );
  }
  if (plan.stopLossPrice < 0) {
    reasons.push("Stop/max-loss exit price cannot be negative.");
  }
  return {
    lossPerContract: entryPrice - plan.stopLossPrice,
    profitPerContract: plan.profitTargetPrice - entryPrice,
    reasons,
  };
};

const checkCreditExits = (
  entryPrice: number,
  plan: AttachedExitPlan,
  spreadWidth: number | null | undefined
): Readonly<{
  lossPerContract: number;
  profitPerContract: number;
  reasons: string[];
}> => {
  const credit = Math.abs(entryPrice);
  const reasons: string[] = [];
  if (!(plan.profitTargetPrice < credit)) {
    reasons.push(
      `Profit target (${plan.profitTargetPrice}) must be below credit received (${credit}) for a credit vertical.`
    );
  }
  if (plan.profitTargetPrice < 0) {
    reasons.push("Profit target price cannot be negative.");
  }
  if (!(plan.stopLossPrice > credit)) {
    reasons.push(
      `Stop/max-loss exit (${plan.stopLossPrice}) must be above credit received (${credit}) for a credit vertical.`
    );
  }
  if (
    spreadWidth !== null &&
    spreadWidth !== undefined &&
    spreadWidth > 0 &&
    plan.stopLossPrice > spreadWidth
  ) {
    reasons.push(
      `Stop/max-loss exit (${plan.stopLossPrice}) cannot exceed spread width (${spreadWidth}).`
    );
  }
  return {
    lossPerContract: plan.stopLossPrice - credit,
    profitPerContract: credit - plan.profitTargetPrice,
    reasons,
  };
};

/**
 * Validates that an opening option order has a coherent two-sided attached exit plan
 * (both profit target side and stop/loss protection side).
 */
export const validateAttachedExitPlan = (
  input: AttachedExitValidationInput
): AttachedExitValidationResult => {
  const { entryPrice, plan, quantity, spreadWidth } = input;
  if (plan === null || plan === undefined) {
    return invalidResult([
      "Attached exit plan is required for opening orders: set both a profit target and a stop/max-loss exit.",
    ]);
  }

  const baseReasons: string[] = [];
  if (plan.entryThesis.trim().length === 0) {
    baseReasons.push("Attached exit plan requires a non-empty entry thesis.");
  }
  if (!Number.isFinite(entryPrice) || entryPrice === 0) {
    baseReasons.push("Entry price must be a non-zero finite number.");
  }
  if (!Number.isInteger(quantity) || quantity <= 0) {
    baseReasons.push("Quantity must be a positive integer.");
  }
  if (baseReasons.length > 0) return invalidResult(baseReasons);

  const check =
    entryPrice < 0
      ? checkCreditExits(entryPrice, plan, spreadWidth)
      : checkDebitExits(entryPrice, plan);

  if (check.reasons.length > 0) return invalidResult(check.reasons);

  const maxProfitUsd = round2(
    check.profitPerContract * quantity * CONTRACT_MULTIPLIER
  );
  const maxLossUsd = round2(
    check.lossPerContract * quantity * CONTRACT_MULTIPLIER
  );
  const riskRewardRatio =
    maxLossUsd > 0 ? round2(maxProfitUsd / maxLossUsd) : null;

  return {
    maxLossUsd,
    maxProfitUsd,
    reasons: [],
    riskRewardRatio,
    valid: true,
  };
};
