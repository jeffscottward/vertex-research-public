import { describe, expect, it } from "vitest";

import {
  type PaperReadinessInput,
  RESEARCH_RIGOR_VERSION,
} from "../contracts/research-rigor.ts";
import {
  evaluatePaperToLiveReadiness,
  evaluatePostTradeReview,
} from "./quant-paper-readiness.ts";

const passingPaperInput = (): PaperReadinessInput => ({
  assumedSlippageBps: 8,
  backtestMatchedReturnPct: 4.5,
  closedPaperTrades: 55,
  consecutiveErrorFreeSessions: 12,
  killSwitchTestedAt: "2026-12-18T15:00:00Z",
  maxObservedLossPctNlv: 1.4,
  paperMatchedReturnPct: 4.1,
  realizedAvgSlippageBps: 6.2,
  shareOpeningEntriesCount: 0,
  signalMatchRatePct: 97.5,
  tradingDaysObserved: 22,
  undefinedRiskEntriesCount: 0,
});

describe("evaluatePaperToLiveReadiness", () => {
  it("marks readyForOwnerReview true when all 8 exit criteria pass, while never authorizing trading", () => {
    const res = evaluatePaperToLiveReadiness(passingPaperInput());
    expect(res.readyForOwnerReview).toBe(true);
    expect(res.authorizesTrading).toBe(false);
    expect(res.passedCount).toBe(8);
    expect(res.failedCount).toBe(0);
    expect(res.returnGapPct).toBeCloseTo(0.4, 4);
    expect(res.version).toBe(RESEARCH_RIGOR_VERSION);
  });

  it("accepts >=50 closed paper trades even when tradingDaysObserved < 20", () => {
    const res = evaluatePaperToLiveReadiness({
      ...passingPaperInput(),
      closedPaperTrades: 50,
      tradingDaysObserved: 12,
    });
    expect(res.readyForOwnerReview).toBe(true);
  });

  it("flags every failing check including share entries, undefined risk, and >2% NLV loss", () => {
    const res = evaluatePaperToLiveReadiness({
      assumedSlippageBps: 5,
      backtestMatchedReturnPct: 12,
      closedPaperTrades: 10,
      consecutiveErrorFreeSessions: 3,
      killSwitchTestedAt: null,
      maxObservedLossPctNlv: 3.1,
      paperMatchedReturnPct: -2,
      realizedAvgSlippageBps: 12,
      shareOpeningEntriesCount: 1,
      signalMatchRatePct: 82,
      tradingDaysObserved: 5,
      undefinedRiskEntriesCount: 2,
    });
    expect(res.readyForOwnerReview).toBe(false);
    expect(res.authorizesTrading).toBe(false);
    expect(res.failedCount).toBe(8);
    expect(res.passedCount).toBe(0);
    expect(res.checks.every((check) => !check.passed)).toBe(true);
  });
});

describe("evaluatePostTradeReview", () => {
  it("computes slippage, R-multiples, adherence, repeated mistakes, and lesson", () => {
    const res = evaluatePostTradeReview({
      fills: [
        {
          actualEntry: 2.05,
          actualExit: 3.1,
          actualSize: 2,
          deviationTags: ["chased-entry"],
          fees: 2.6,
          inSpec: true,
          plannedEntry: 2.0,
          plannedExit: 3.0,
          plannedRiskDollars: 200,
          plannedSize: 2,
          realizedGrossPnl: 210,
          side: "buy",
          symbol: "SPY",
        },
        {
          actualEntry: 1.95,
          actualExit: 2.5,
          actualSize: 3,
          deviationTags: ["chased-entry", "late-exit"],
          fees: 3.9,
          inSpec: false,
          plannedEntry: 2.0,
          plannedExit: 1.2,
          plannedRiskDollars: 200,
          plannedSize: 2,
          realizedGrossPnl: -165,
          side: "sell",
          symbol: "QQQ",
        },
      ],
    });
    expect(res.tradeCount).toBe(2);
    expect(res.winRatePct).toBe(50);
    expect(res.planAdherencePct).toBe(50);
    expect(res.netPnlDollars).toBeCloseTo(38.5, 2);
    expect(res.averageSlippageBps).toBeCloseTo(250, 1);
    // $0.05 per share worse on 2 and on 3 contracts of 100 shares.
    expect(res.totalSlippageDollars).toBe(25);
    expect(res.repeatedMistakes[0]).toEqual({ count: 2, tag: "chased-entry" });
    expect(res.oneLesson).toContain("chased-entry");
  });

  it("gives slippage lesson when adherence is 100% but slippage exceeds 10 bps", () => {
    const res = evaluatePostTradeReview({
      fills: [
        {
          actualEntry: 10.1,
          actualExit: 11,
          actualSize: 1,
          deviationTags: [],
          fees: 1,
          inSpec: true,
          multiplier: 1,
          plannedEntry: 10,
          plannedExit: 11,
          plannedRiskDollars: 100,
          plannedSize: 1,
          realizedGrossPnl: 90,
          side: "buy",
          symbol: "AAPL",
        },
      ],
    });
    expect(res.planAdherencePct).toBe(100);
    expect(res.repeatedMistakes).toEqual([]);
    expect(res.oneLesson).toContain("slippage");
    // One share: the multiplier of the fill replaces the option default.
    expect(res.totalSlippageDollars).toBe(0.1);
  });

  it("deduplicates per-fill deviation tags so a single fill cannot count twice", () => {
    const res = evaluatePostTradeReview({
      fills: [
        {
          actualEntry: 2.0,
          actualExit: 1.5,
          actualSize: 3,
          deviationTags: ["off-spec-entry", "off-spec-entry", "size-deviation"],
          fees: 1.5,
          inSpec: false,
          plannedEntry: 2.0,
          plannedExit: 2.5,
          plannedRiskDollars: 100,
          plannedSize: 2,
          realizedGrossPnl: -150,
          side: "buy",
          symbol: "SPY",
        },
      ],
    });
    expect(res.repeatedMistakes).toEqual([
      { count: 1, tag: "off-spec-entry" },
      { count: 1, tag: "size-deviation" },
    ]);
    expect(res.oneLesson).toContain("(1/1 trades)");
  });

  it("gives steady-execution lesson when adherence is 100% and slippage is <= 10 bps", () => {
    const res = evaluatePostTradeReview({
      fills: [
        {
          actualEntry: 10.0,
          actualExit: 11,
          actualSize: 1,
          deviationTags: [],
          fees: 1,
          inSpec: true,
          plannedEntry: 10.0,
          plannedExit: 11,
          plannedRiskDollars: 100,
          plannedSize: 1,
          realizedGrossPnl: 100,
          side: "buy",
          symbol: "MSFT",
        },
      ],
    });
    expect(res.oneLesson).toContain("Plan adherence was 100%");
  });
});
