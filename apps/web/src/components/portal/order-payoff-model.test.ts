import { describe, expect, it } from "vitest";

import {
  buildOrderPayoffSummary,
  payoffAtExitPrice,
} from "./order-payoff-model.ts";
import { mergeJournalPlansWithFills } from "./trade-journal-model.ts";

describe("order-payoff-model", () => {
  it("computes debit option payoff, profit range, and risk/reward", () => {
    expect(payoffAtExitPrice(5.0, 5.2, 2)).toBe(40);
    expect(payoffAtExitPrice(5.0, 4.8, 2)).toBe(-40);

    const summary = buildOrderPayoffSummary({
      attachedExitPlan: {
        entryThesis: "Breakout",
        profitTargetPrice: 6.0,
        stopLossPrice: 4.5,
      },
      contractLabel: "AAPL 20270115 100C",
      entryPrice: 5.0,
      quantity: 2,
      status: "approved",
      symbol: "AAPL",
    });

    expect(summary.isCredit).toBe(false);
    expect(summary.breakevenPrice).toBe(5.0);
    expect(summary.maxProfitUsd).toBe(200);
    expect(summary.maxLossUsd).toBe(100);
    expect(summary.riskRewardRatio).toBe(2);
    expect(summary.profitRange).toEqual({ from: 5.0, to: 6.0 });
    expect(summary.points.length).toBeGreaterThan(10);
  });

  it("computes credit vertical payoff and profit range", () => {
    const summary = buildOrderPayoffSummary({
      attachedExitPlan: {
        entryThesis: "Credit spread",
        profitTargetPrice: 0.5,
        stopLossPrice: 3.0,
      },
      contractLabel: "SPY Put Credit 500/495",
      entryPrice: -1.5,
      quantity: 1,
      status: "Submitted",
      symbol: "SPY",
    });

    expect(summary.isCredit).toBe(true);
    expect(summary.breakevenPrice).toBe(1.5);
    expect(summary.maxProfitUsd).toBe(100);
    expect(summary.maxLossUsd).toBe(150);
    expect(summary.riskRewardRatio).toBe(0.67);
    expect(summary.profitRange).toEqual({ from: 0.5, to: 1.5 });
  });

  it("handles orders without an attached exit plan gracefully", () => {
    const summary = buildOrderPayoffSummary({
      attachedExitPlan: null,
      contractLabel: "MSFT 20270115 400C",
      entryPrice: 8.0,
      quantity: 1,
      status: "proposed",
      symbol: "MSFT",
    });
    expect(summary.profitTargetPrice).toBeNull();
    expect(summary.stopLossPrice).toBeNull();
    expect(summary.profitRange).toBeNull();
    expect(summary.riskRewardRatio).toBeNull();

    const creditNoPlan = buildOrderPayoffSummary({
      attachedExitPlan: null,
      contractLabel: "SPY 20270115 500/495P",
      entryPrice: -2.0,
      quantity: 1,
      status: "proposed",
      symbol: "SPY",
    });
    expect(creditNoPlan.isCredit).toBe(true);
    expect(creditNoPlan.profitRange).toBeNull();
  });
});

describe("mergeJournalPlansWithFills", () => {
  it("classifies winners, losers, and open planned trades", () => {
    const merged = mergeJournalPlansWithFills(
      [
        {
          attachedExitPlan: {
            entryThesis: "Winner thesis",
            profitTargetPrice: 6.0,
            stopLossPrice: 4.0,
          },
          contractLabel: "AAPL 100C",
          entryPrice: 5.0,
          id: "plan-win",
          permId: 101,
          quantity: 1,
          status: "closed",
          symbol: "AAPL",
        },
        {
          attachedExitPlan: {
            entryThesis: "Loser thesis",
            profitTargetPrice: 3.0,
            stopLossPrice: 1.0,
          },
          contractLabel: "SPY 500P",
          entryPrice: 2.0,
          id: "plan-loss",
          permId: 202,
          quantity: 1,
          status: "closed",
          symbol: "SPY",
        },
        {
          attachedExitPlan: {
            entryThesis: "Open thesis",
            profitTargetPrice: 4.0,
            stopLossPrice: 2.0,
          },
          contractLabel: "QQQ 450C",
          entryPrice: 3.0,
          id: "plan-open",
          permId: 303,
          quantity: 1,
          status: "prepared",
          symbol: "QQQ",
        },
      ],
      [
        {
          avgPrice: 6.0,
          commission: 1.2,
          exchange: "SMART",
          execId: "e1.01",
          localSymbol: "AAPL270115C100",
          orderRef: "vertex-101",
          permId: 101,
          price: 6.0,
          realized: 98.8,
          secType: "OPT",
          shares: 1,
          side: "SLD",
          symbol: "AAPL",
          time: "20261211 10:00:00 US/Eastern",
        },
        {
          avgPrice: 1.0,
          commission: 1.2,
          exchange: "SMART",
          execId: "e2.01",
          localSymbol: "SPY270115P500",
          orderRef: "vertex-202",
          permId: 202,
          price: 1.0,
          realized: -101.2,
          secType: "OPT",
          shares: 1,
          side: "SLD",
          symbol: "SPY",
          time: "20261211 10:05:00 US/Eastern",
        },
      ]
    );

    expect(merged[0]?.outcome).toBe("winner");
    expect(merged[0]?.realizedPnl).toBe(98.8);
    expect(merged[1]?.outcome).toBe("loser");
    expect(merged[1]?.realizedPnl).toBe(-101.2);
    expect(merged[2]?.outcome).toBe("open");
    expect(merged[2]?.realizedPnl).toBeNull();
  });
});
