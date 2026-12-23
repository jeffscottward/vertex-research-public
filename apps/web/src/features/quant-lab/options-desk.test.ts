import { describe, expect, it } from "vitest";

import {
  deltaNeutralHedgeAnalysis,
  earningsIvCrushAnalysis,
  optionScalingPlanAnalysis,
  pmccDiagonalAnalysis,
  VERTEX_LOSER_EXIT_DAYS_BEFORE_EXPIRY,
  VERTEX_MAX_LOSS_NLV_PCT,
  vixTailHedgeComparison,
} from "./options-desk.ts";

describe("pmccDiagonalAnalysis", () => {
  const validInput = {
    accountNlv: 250_000,
    contracts: 1,
    dividendYield: 0,
    earningsInShortWindow: 0,
    leveragedEtf: 0,
    longDays: 400,
    longIv: 0.24,
    longStrike: 80,
    rate: 0.04,
    shortDays: 30,
    shortIv: 0.27,
    shortStrike: 110,
    spot: 100,
  } as const;

  it("computes rally-safe PMCC diagonal passing all Vertex policy gates", () => {
    const r = pmccDiagonalAnalysis(validInput);
    expect(r.netDebitPerShare).toBeGreaterThan(0);
    expect(r.upsideSafetyMargin).toBeGreaterThan(0);
    expect(r.rallySafe).toBe(true);
    expect(r.isLeaps).toBe(true);
    expect(r.policyPassed).toBe(true);
    expect(r.policyReasons).toEqual([]);
    expect(r.ivTermSpread).toBeCloseTo(0.03, 6);
  });

  it("blocks short leg during earnings week, on 3x leveraged ETFs, over 2%/6% NLV caps, or when upside rally is unsafe", () => {
    const blocked = pmccDiagonalAnalysis({
      ...validInput,
      accountNlv: 100_000,
      contracts: 3,
      earningsInShortWindow: 1,
      leveragedEtf: 1,
      longDays: 200,
      shortStrike: 95,
    });
    expect(blocked.isLeaps).toBe(false);
    expect(blocked.rallySafe).toBe(false);
    expect(blocked.policyPassed).toBe(false);
    expect(blocked.policyReasons.length).toBeGreaterThanOrEqual(4);
    expect(blocked.policyReasons.some((x) => x.includes("earnings week"))).toBe(
      true
    );
    expect(blocked.policyReasons.some((x) => x.includes("3x leveraged"))).toBe(
      true
    );
    expect(blocked.policyReasons.some((x) => x.includes("2% NLV"))).toBe(true);
    expect(blocked.policyReasons.some((x) => x.includes("Upside rally"))).toBe(
      true
    );
  });

  it("validates invalid PMCC inputs", () => {
    expect(() =>
      pmccDiagonalAnalysis({ ...validInput, contracts: 1.5 })
    ).toThrow("whole number");
    expect(() =>
      pmccDiagonalAnalysis({ ...validInput, shortDays: 400 })
    ).toThrow("less than long");
    expect(() =>
      pmccDiagonalAnalysis({ ...validInput, shortStrike: 80 })
    ).toThrow("above long strike");
    expect(() =>
      pmccDiagonalAnalysis({ ...validInput, earningsInShortWindow: 2 })
    ).toThrow("0 (no) or 1 (yes)");
    expect(() => pmccDiagonalAnalysis({ ...validInput, spot: 0 })).toThrow(
      "> 0"
    );
    // Construct impossible negative net debit (short IV hugely higher than long IV near same strike/days)
    expect(() =>
      pmccDiagonalAnalysis({
        ...validInput,
        longDays: 31,
        longIv: 0.05,
        longStrike: 100,
        shortDays: 30,
        shortIv: 2.5,
        shortStrike: 101,
      })
    ).toThrow("Net debit must be positive");
  });
});

describe("deltaNeutralHedgeAnalysis", () => {
  const base = {
    accountNlv: 250_000,
    hedgeSpreadDebit: 4.5,
    hedgeSpreadNetDelta: 0.25,
    hedgeSpreadWidth: 15,
    portfolioBetaDelta: 250,
    portfolioGamma: 4,
    portfolioTheta: -40,
    portfolioVega: 150,
    spySpot: 580,
  } as const;

  it("sizes put debit spread for long delta, call debit spread for short delta, and 0 for balanced", () => {
    const longHedge = deltaNeutralHedgeAnalysis(base);
    expect(longHedge.direction).toBe("put-debit-spread");
    expect(longHedge.recommendedContracts).toBe(10);
    expect(longHedge.cappedByRiskGate).toBe(false);
    expect(longHedge.hedgeCostNlvPct).toBeLessThanOrEqual(
      VERTEX_MAX_LOSS_NLV_PCT
    );
    expect(longHedge.residualBetaDelta).toBeCloseTo(0, 6);

    const shortHedge = deltaNeutralHedgeAnalysis({
      ...base,
      portfolioBetaDelta: -100,
    });
    expect(shortHedge.direction).toBe("call-debit-spread");
    expect(shortHedge.recommendedContracts).toBe(4);
    expect(shortHedge.residualBetaDelta).toBeCloseTo(0, 6);

    const balanced = deltaNeutralHedgeAnalysis({
      ...base,
      portfolioBetaDelta: 0,
    });
    expect(balanced.direction).toBe("balanced");
    expect(balanced.recommendedContracts).toBe(0);
    expect(balanced.hedgeEfficiencyPct).toBe(1);
    expect(balanced.onePctSpyDeltaShift).toBeCloseTo(4 * 5.8, 6);

    // Small delta (< half a spread contract) stays at 0 rather than flipping sign
    const tinyDelta = deltaNeutralHedgeAnalysis({
      ...base,
      portfolioBetaDelta: 5,
    });
    expect(tinyDelta.recommendedContracts).toBe(0);
    expect(tinyDelta.residualBetaDelta).toBe(5);
    expect(tinyDelta.hedgeEfficiencyPct).toBe(0);

    // Over-hedge (+38 rounds to 2 contracts = -50 -> -12 residual) is <100% efficient
    const overHedge = deltaNeutralHedgeAnalysis({
      ...base,
      portfolioBetaDelta: 38,
    });
    expect(overHedge.recommendedContracts).toBe(2);
    expect(overHedge.residualBetaDelta).toBe(-12);
    expect(overHedge.hedgeEfficiencyPct).toBeCloseTo(1 - 12 / 38, 6);
  });

  it("strictly caps hedge contracts at the 2% NLV max-loss gate", () => {
    const hugeExposure = deltaNeutralHedgeAnalysis({
      ...base,
      accountNlv: 50_000,
      portfolioBetaDelta: 1000,
    });
    expect(hugeExposure.cappedByRiskGate).toBe(true);
    expect(hugeExposure.hedgeCostDollars).toBeLessThanOrEqual(
      50_000 * VERTEX_MAX_LOSS_NLV_PCT
    );
    expect(hugeExposure.recommendedContracts).toBe(hugeExposure.capContracts);
  });

  it("rejects invalid spread debit/width, net delta bounds, and non-finite Greeks", () => {
    expect(() =>
      deltaNeutralHedgeAnalysis({ ...base, hedgeSpreadDebit: 15 })
    ).toThrow("smaller than spread width");
    expect(() =>
      deltaNeutralHedgeAnalysis({ ...base, hedgeSpreadNetDelta: 1.2 })
    ).toThrow("<= 1");
    expect(() =>
      deltaNeutralHedgeAnalysis({ ...base, portfolioGamma: Number.NaN })
    ).toThrow("must be finite");
  });
});

describe("vixTailHedgeComparison", () => {
  const base = {
    budgetPct: 0.015,
    hedgeDays: 60,
    portfolioValue: 250_000,
    rate: 0.04,
    spyIv: 0.17,
    spySpot: 580,
    vix3m: 19,
    vixSpot: 16,
  } as const;

  it("classifies contango, flat, and backwardation and compares 3 defined-risk hedges", () => {
    const contango = vixTailHedgeComparison(base);
    expect(contango.regime).toBe("contango");
    expect(contango.budgetCappedByPolicy).toBe(false);
    expect(contango.strategies).toHaveLength(3);
    expect(contango.scenarios).toHaveLength(3);
    for (const s of contango.strategies) {
      expect(s.spendDollars).toBeLessThanOrEqual(contango.budgetDollars);
    }

    const flat = vixTailHedgeComparison({ ...base, vix3m: 16, vixSpot: 16 });
    expect(flat.regime).toBe("flat");

    const back = vixTailHedgeComparison({
      ...base,
      budgetPct: 0.05,
      vix3m: 18,
      vixSpot: 24,
    });
    expect(back.regime).toBe("backwardation");
    expect(back.budgetCappedByPolicy).toBe(true);
    expect(back.effectiveBudgetPct).toBe(VERTEX_MAX_LOSS_NLV_PCT);
  });

  it("handles tiny portfolio budgets where zero contracts fit without NaN", () => {
    const tiny = vixTailHedgeComparison({ ...base, portfolioValue: 100 });
    for (const s of tiny.strategies) {
      expect(s.contracts).toBe(0);
      expect(s.multipleAt20Drop).toBe(0);
      expect(s.multipleAt30Drop).toBe(0);
    }
  });
});

describe("earningsIvCrushAnalysis", () => {
  const base = {
    accountNlv: 250_000,
    daysToExpiry: 5,
    dividendYield: 0,
    historicalMovesPct: [4.2, 6.8, 3.1, 8.5, 5.4, 6.1],
    postEarningsIv: 0.35,
    preEarningsIv: 0.85,
    rate: 0.04,
    spot: 200,
  } as const;

  it("always marks short options BLOCKED during earnings week and evaluates rich/fair/cheap stances", () => {
    const fairOrRich = earningsIvCrushAnalysis(base);
    expect(fairOrRich.shortOptionsPolicyStatus).toBe("BLOCKED");
    expect(fairOrRich.scenarios).toHaveLength(4);
    expect(fairOrRich.maxContractsWithin2PctNlv).toBeGreaterThan(0);

    const rich = earningsIvCrushAnalysis({
      ...base,
      historicalMovesPct: [1, 1.5, 2],
      preEarningsIv: 1.5,
    });
    expect(rich.pricingStance).toBe("rich");

    const cheap = earningsIvCrushAnalysis({
      ...base,
      historicalMovesPct: [12, 15, 18],
      preEarningsIv: 0.4,
    });
    expect(cheap.pricingStance).toBe("cheap");

    const fair = earningsIvCrushAnalysis({
      ...base,
      historicalMovesPct: [fairOrRich.impliedMovePct],
    });
    expect(fair.pricingStance).toBe("fair");

    const zeroHist = earningsIvCrushAnalysis({
      ...base,
      historicalMovesPct: [0],
    });
    expect(zeroHist.impliedToRealizedRatio).toBeCloseTo(
      zeroHist.impliedMovePct,
      6
    );

    // 1-DTE earnings model still applies post-earnings time decay (0.5d < 1d)
    const oneDte = earningsIvCrushAnalysis({
      ...base,
      daysToExpiry: 1,
    });
    expect(oneDte.scenarios[0]?.debitSpreadPnlPct).toBeLessThan(0);
  });

  it("rejects empty or negative historical moves", () => {
    expect(() =>
      earningsIvCrushAnalysis({ ...base, historicalMovesPct: [] })
    ).toThrow("at least one");
    expect(() =>
      earningsIvCrushAnalysis({ ...base, historicalMovesPct: [-2] })
    ).toThrow(">= 0");
  });
});

describe("optionScalingPlanAnalysis", () => {
  const base = {
    accountNlv: 250_000,
    daysToExpiry: 45,
    entryPrice: 4,
    riskBudgetPct: 0.02,
    stopPrice: 2.5,
    target1Price: 6,
    target2Price: 8.5,
    trailingStopPct: 0.2,
  } as const;

  it("conserves total contracts across 3 tranches, caps full premium at 2% NLV, and computes 3-day loser exit DTE", () => {
    const r = optionScalingPlanAnalysis(base);
    expect(r.cappedBy2PctGate).toBe(false);
    expect(r.totalPremiumDollars).toBeLessThanOrEqual(
      base.accountNlv * VERTEX_MAX_LOSS_NLV_PCT
    );
    const sumContracts = r.tranches.reduce((s, t) => s + t.contracts, 0);
    expect(sumContracts).toBe(r.totalContracts);
    expect(r.loserExitDte).toBe(
      base.daysToExpiry - VERTEX_LOSER_EXIT_DAYS_BEFORE_EXPIRY
    );
    expect(r.trailingStopTriggerPrice).toBeCloseTo(8.5 * 0.8, 6);

    // Budget above 2% NLV gets capped
    const capped = optionScalingPlanAnalysis({
      ...base,
      daysToExpiry: 2,
      riskBudgetPct: 0.05,
    });
    expect(capped.cappedBy2PctGate).toBe(true);
    expect(capped.effectiveBudgetPct).toBe(VERTEX_MAX_LOSS_NLV_PCT);
    expect(capped.loserExitDte).toBe(0);
  });

  it("validates price ladder ordering and trailing stop fraction bounds", () => {
    expect(() => optionScalingPlanAnalysis({ ...base, stopPrice: 4 })).toThrow(
      "below option entry"
    );
    expect(() =>
      optionScalingPlanAnalysis({ ...base, target1Price: 4 })
    ).toThrow("above option entry");
    expect(() =>
      optionScalingPlanAnalysis({ ...base, target2Price: 6 })
    ).toThrow("above Target 1");
    expect(() =>
      optionScalingPlanAnalysis({ ...base, trailingStopPct: 1 })
    ).toThrow("< 1");
  });
});
