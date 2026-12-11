import { describe, expect, it } from "vitest";

import {
  AttachedExitPlanSchema,
  validateAttachedExitPlan,
} from "./contracts/attached-exit-plan.ts";
import {
  evaluateOpeningCombo,
  evaluateOrder,
  type OrderAccount,
} from "./server/vertex-orders-rules.ts";

const NOW = new Date("2026-12-11T15:00:00Z");

const baseAccount: OrderAccount = {
  caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
  gates: { killSwitch: false, optionsOnly: true },
  netLiquidation: 100_000,
  openOrders: [],
  positions: [],
};

describe("validateAttachedExitPlan", () => {
  it("accepts a valid debit/long-option two-sided exit plan", () => {
    const result = validateAttachedExitPlan({
      entryPrice: 5.0,
      plan: {
        entryThesis: "Breakout above 20-day high with defined risk",
        profitTargetPrice: 5.2,
        stopLossPrice: 4.8,
      },
      quantity: 2,
    });
    expect(result.valid).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.maxProfitUsd).toBe(40);
    expect(result.maxLossUsd).toBe(40);
    expect(result.riskRewardRatio).toBe(1);
  });

  it("rejects missing attached exit plan", () => {
    const result = validateAttachedExitPlan({
      entryPrice: 5.0,
      plan: null,
      quantity: 1,
    });
    expect(result.valid).toBe(false);
    expect(result.reasons[0]).toContain("Attached exit plan is required");
  });

  it("rejects debit order when profit target is at or below entry or stop is at or above entry", () => {
    const result = validateAttachedExitPlan({
      entryPrice: 5.0,
      plan: {
        entryThesis: "Momentum entry",
        profitTargetPrice: 5.0,
        stopLossPrice: 5.1,
      },
      quantity: 1,
    });
    expect(result.valid).toBe(false);
    expect(result.reasons).toHaveLength(2);
    expect(result.reasons[0]).toContain("Profit target");
    expect(result.reasons[1]).toContain("Stop/max-loss exit");
  });

  it("accepts a valid credit vertical two-sided exit plan", () => {
    const result = validateAttachedExitPlan({
      entryPrice: -1.5,
      plan: {
        entryThesis: "Mean-reversion put credit spread below support",
        profitTargetPrice: 0.5,
        stopLossPrice: 3.0,
      },
      quantity: 2,
      spreadWidth: 5,
    });
    expect(result.valid).toBe(true);
    expect(result.maxProfitUsd).toBe(200);
    expect(result.maxLossUsd).toBe(300);
    expect(result.riskRewardRatio).toBe(0.67);
  });

  it("rejects credit vertical when stop exceeds spread width or target >= credit", () => {
    const result = validateAttachedExitPlan({
      entryPrice: -1.5,
      plan: {
        entryThesis: "Credit spread",
        profitTargetPrice: 1.5,
        stopLossPrice: 6.0,
      },
      quantity: 1,
      spreadWidth: 5,
    });
    expect(result.valid).toBe(false);
    expect(result.reasons.some((r) => r.includes("below credit"))).toBe(true);
    expect(result.reasons.some((r) => r.includes("spread width"))).toBe(true);
  });

  it("rejects credit vertical when stop loss is at or below credit received", () => {
    const result = validateAttachedExitPlan({
      entryPrice: -1.5,
      plan: {
        entryThesis: "Credit spread",
        profitTargetPrice: 0.5,
        stopLossPrice: 1.0,
      },
      quantity: 1,
      spreadWidth: 5,
    });
    expect(result.valid).toBe(false);
    expect(result.reasons.some((r) => r.includes("above credit"))).toBe(true);
  });

  it("rejects negative stop loss on debit order and negative profit target on credit vertical", () => {
    const debitNeg = validateAttachedExitPlan({
      entryPrice: 5.0,
      plan: {
        entryThesis: "Debit",
        profitTargetPrice: 6.0,
        stopLossPrice: -1,
      },
      quantity: 1,
    });
    expect(debitNeg.valid).toBe(false);
    expect(debitNeg.reasons.some((r) => r.includes("cannot be negative"))).toBe(
      true
    );

    const creditNeg = validateAttachedExitPlan({
      entryPrice: -1.5,
      plan: {
        entryThesis: "Credit",
        profitTargetPrice: -0.5,
        stopLossPrice: 3.0,
      },
      quantity: 1,
      spreadWidth: 5,
    });
    expect(creditNeg.valid).toBe(false);
    expect(
      creditNeg.reasons.some((r) => r.includes("cannot be negative"))
    ).toBe(true);
  });
  it("rejects invalid base inputs (empty thesis, zero entry, non-positive quantity)", () => {
    const result = validateAttachedExitPlan({
      entryPrice: 0,
      plan: {
        entryThesis: "   ",
        profitTargetPrice: 2,
        stopLossPrice: 1,
      },
      quantity: 0,
    });
    expect(result.valid).toBe(false);
    expect(result.reasons).toHaveLength(3);
  });

  it("validates AttachedExitPlanSchema strictly", () => {
    expect(
      AttachedExitPlanSchema.safeParse({
        entryThesis: "Valid thesis",
        profitTargetPrice: 6,
        stopLossPrice: 4,
      }).success
    ).toBe(true);
    expect(
      AttachedExitPlanSchema.safeParse({
        entryThesis: "",
        profitTargetPrice: 6,
        stopLossPrice: 4,
      }).success
    ).toBe(false);
  });
});

describe("evaluateOrder and evaluateOpeningCombo with attached exits", () => {
  it("rejects an opening single-leg order missing attachedExitPlan when requireAttachedExits is true", () => {
    const review = evaluateOrder(
      {
        expiry: "20270115",
        limitPrice: 5.0,
        orderType: "LMT",
        quantity: 1,
        right: "C",
        secType: "OPT",
        side: "BUY",
        strike: 100,
        symbol: "AAPL",
      },
      baseAccount,
      NOW,
      { requireAttachedExits: true }
    );
    expect(review.accepted).toBe(false);
    expect(
      review.reasons.some((r) => r.includes("Attached exit plan is required"))
    ).toBe(true);
  });

  it("accepts an opening single-leg order with a valid two-sided attachedExitPlan", () => {
    const review = evaluateOrder(
      {
        attachedExitPlan: {
          entryThesis: "Earnings drift call",
          profitTargetPrice: 6.5,
          stopLossPrice: 3.5,
        },
        expiry: "20270115",
        limitPrice: 5.0,
        orderType: "LMT",
        quantity: 1,
        right: "C",
        secType: "OPT",
        side: "BUY",
        strike: 100,
        symbol: "AAPL",
      },
      baseAccount,
      NOW,
      { requireAttachedExits: true }
    );
    expect(review.accepted).toBe(true);
  });

  it("rejects an opening combo missing attachedExitPlan when requireAttachedExits is true", () => {
    const review = evaluateOpeningCombo(
      {
        legs: [
          {
            expiry: "20270115",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 100,
          },
          {
            expiry: "20270115",
            ratio: 1,
            right: "C",
            side: "SELL",
            strike: 105,
          },
        ],
        limitPrice: 2.0,
        quantity: 1,
        symbol: "AAPL",
      },
      baseAccount,
      NOW,
      { requireAttachedExits: true }
    );
    expect(review.accepted).toBe(false);
    expect(
      review.reasons.some((r) => r.includes("Attached exit plan is required"))
    ).toBe(true);
  });

  it("evaluates a 3-leg combo with attachedExitPlan without assuming a 2-leg spread width", () => {
    const review = evaluateOpeningCombo(
      {
        attachedExitPlan: {
          entryThesis: "Butterfly defined-risk structure",
          profitTargetPrice: 4.0,
          stopLossPrice: 1.0,
        },
        legs: [
          {
            expiry: "20270115",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 100,
          },
          {
            expiry: "20270115",
            ratio: 2,
            right: "C",
            side: "SELL",
            strike: 105,
          },
          {
            expiry: "20270115",
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 110,
          },
        ],
        limitPrice: 2.0,
        quantity: 1,
        symbol: "AAPL",
      },
      baseAccount,
      NOW,
      { requireAttachedExits: true }
    );
    expect(review.accepted).toBe(true);
  });
});
