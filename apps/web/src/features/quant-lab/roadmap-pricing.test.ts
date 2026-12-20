import { describe, expect, it } from "vitest";

import {
  binomialOptionTree,
  bondPricingAnalysis,
  forwardPricingAnalysis,
} from "./roadmap-pricing.ts";

describe("roadmap-pricing", () => {
  it("prices a par bond, computes duration, convexity, DV01, and yield-shock curve", () => {
    const par = bondPricingAnalysis({
      couponRate: 0.05,
      faceValue: 1000,
      paymentsPerYear: 2,
      years: 10,
      yieldRate: 0.05,
      yieldShockBps: 100,
    });
    expect(par.price).toBeCloseTo(1000, 4);
    expect(par.currentYield).toBeCloseTo(0.05, 4);
    expect(par.modifiedDuration).toBeGreaterThan(7);
    expect(par.convexity).toBeGreaterThan(50);
    expect(par.shockedExactPrice).toBeLessThan(par.price);
    expect(
      Math.abs(par.shockedExactPrice - par.shockedApproxPrice)
    ).toBeLessThan(2);
    expect(par.curve).toHaveLength(13);

    // Negative yield & large negative shock stay well-formed with deduplicated boundary yields
    const lowYield = bondPricingAnalysis({
      couponRate: 0.01,
      faceValue: 1000,
      paymentsPerYear: 2,
      years: 5,
      yieldRate: -0.02,
      yieldShockBps: -400,
    });
    expect(
      lowYield.curve.some((p) => Math.abs(p.yieldRate + 0.02) < 1e-9)
    ).toBe(true);
    expect(
      Math.abs(lowYield.shockedExactPrice - lowYield.shockedApproxPrice)
    ).toBeLessThan(5);

    const base = {
      couponRate: 0.05,
      faceValue: 1000,
      paymentsPerYear: 2,
      years: 5,
      yieldRate: 0.04,
      yieldShockBps: 50,
    };
    expect(() => bondPricingAnalysis({ ...base, faceValue: 0 })).toThrow(
      /Face value/u
    );
    expect(() => bondPricingAnalysis({ ...base, couponRate: -0.1 })).toThrow(
      /Coupon rate/u
    );
    expect(() => bondPricingAnalysis({ ...base, yieldRate: -0.1 })).toThrow(
      /Yield to maturity/u
    );
    expect(() => bondPricingAnalysis({ ...base, years: 0 })).toThrow(
      /Maturity/u
    );
    expect(() => bondPricingAnalysis({ ...base, paymentsPerYear: 0 })).toThrow(
      /Payments per year/u
    );
    expect(() => bondPricingAnalysis({ ...base, yieldShockBps: 600 })).toThrow(
      /Yield shock/u
    );
  });

  it("prices forwards under no-arbitrage and detects cash-and-carry vs reverse gaps", () => {
    const rich = forwardPricingAnalysis({
      carryYield: 0.01,
      daysToExpiry: 365,
      observedForward: 105,
      riskFreeRate: 0.04,
      spot: 100,
      tolerance: 0.1,
    });
    expect(rich.fairForward).toBeCloseTo(100 * Math.exp(0.03), 5);
    expect(rich.signal).toBe("cash-and-carry");
    expect(rich.termCurve).toHaveLength(6);

    const cheap = forwardPricingAnalysis({
      carryYield: 0.01,
      daysToExpiry: 365,
      observedForward: 101,
      riskFreeRate: 0.04,
      spot: 100,
      tolerance: 0.1,
    });
    expect(cheap.signal).toBe("reverse-carry");

    const fair = forwardPricingAnalysis({
      carryYield: 0.01,
      daysToExpiry: 365,
      observedForward: 100 * Math.exp(0.03),
      riskFreeRate: 0.04,
      spot: 100,
      tolerance: 0.1,
    });
    expect(fair.signal).toBe("inside-tolerance");

    expect(() =>
      forwardPricingAnalysis({
        carryYield: 0,
        daysToExpiry: 30,
        observedForward: 100,
        riskFreeRate: 0.04,
        spot: 0,
        tolerance: 0.1,
      })
    ).toThrow(/positive/u);
    expect(() =>
      forwardPricingAnalysis({
        carryYield: 0,
        daysToExpiry: 0,
        observedForward: 100,
        riskFreeRate: 0.04,
        spot: 100,
        tolerance: 0.1,
      })
    ).toThrow(/Days to expiry/u);
    expect(() =>
      forwardPricingAnalysis({
        carryYield: 0,
        daysToExpiry: 30,
        observedForward: 100,
        riskFreeRate: 2.0,
        spot: 100,
        tolerance: 0.1,
      })
    ).toThrow(/Risk-free rate/u);
    expect(() =>
      forwardPricingAnalysis({
        carryYield: 2.0,
        daysToExpiry: 30,
        observedForward: 100,
        riskFreeRate: 0.04,
        spot: 100,
        tolerance: 0.1,
      })
    ).toThrow(/Carry yield/u);
    expect(() =>
      forwardPricingAnalysis({
        carryYield: 0,
        daysToExpiry: 30,
        observedForward: 100,
        riskFreeRate: 0.04,
        spot: 100,
        tolerance: -1,
      })
    ).toThrow(/Tolerance/u);
  });

  it("prices European and American options on a CRR binomial tree and converges to Black-Scholes", () => {
    const r = binomialOptionTree({
      daysToExpiry: 365,
      dividendYield: 0,
      rate: 0.05,
      spot: 100,
      steps: 60,
      strike: 100,
      volatility: 0.2,
    });
    expect(r.europeanCall).toBeCloseTo(10.45, 1);
    expect(r.europeanPut).toBeCloseTo(5.57, 1);
    expect(Math.abs(r.callErrorVsBsm)).toBeLessThan(0.1);
    expect(r.americanPut).toBeGreaterThan(r.europeanPut);
    expect(r.earlyExercisePutPremium).toBeGreaterThan(0);
    expect(r.latticeDepth).toBe(4);
    expect(r.latticeNodes).toHaveLength(15);
    expect(r.convergence.length).toBeGreaterThan(3);

    expect(() =>
      binomialOptionTree({
        daysToExpiry: 30,
        dividendYield: 0,
        rate: 0.05,
        spot: 0,
        steps: 10,
        strike: 100,
        volatility: 0.2,
      })
    ).toThrow(/Spot and strike/u);
    expect(() =>
      binomialOptionTree({
        daysToExpiry: 0,
        dividendYield: 0,
        rate: 0.05,
        spot: 100,
        steps: 10,
        strike: 100,
        volatility: 0.2,
      })
    ).toThrow(/Days to expiry/u);
    expect(() =>
      binomialOptionTree({
        daysToExpiry: 30,
        dividendYield: 0,
        rate: 0.05,
        spot: 100,
        steps: 10,
        strike: 100,
        volatility: 0,
      })
    ).toThrow(/Volatility/u);
    expect(() =>
      binomialOptionTree({
        daysToExpiry: 30,
        dividendYield: 0,
        rate: 0.05,
        spot: 100,
        steps: 0,
        strike: 100,
        volatility: 0.2,
      })
    ).toThrow(/Tree steps/u);
    // Valid 20-step low-vol long-dated tree succeeds even though coarse N=2 step would violate p in (0, 1)
    const longLowVol = binomialOptionTree({
      daysToExpiry: 1825,
      dividendYield: 0,
      rate: 0.06,
      spot: 100,
      steps: 20,
      strike: 100,
      volatility: 0.07,
    });
    expect(longLowVol.riskNeutralProbability).toBeGreaterThan(0);
    expect(longLowVol.riskNeutralProbability).toBeLessThan(1);
    expect(longLowVol.latticeNodes).toHaveLength(15);
    expect(longLowVol.convergence.at(-1)?.steps).toBe(20);

    // Small step count (steps = 3 <= 4) captures full terminal level directly
    const smallSteps = binomialOptionTree({
      daysToExpiry: 90,
      dividendYield: 0,
      rate: 0.04,
      spot: 100,
      steps: 3,
      strike: 100,
      volatility: 0.25,
    });
    expect(smallSteps.latticeDepth).toBe(3);
    expect(smallSteps.latticeNodes).toHaveLength(10);

    expect(() =>
      binomialOptionTree({
        daysToExpiry: 30,
        dividendYield: 0,
        rate: 2,
        spot: 100,
        steps: 10,
        strike: 100,
        volatility: 0.2,
      })
    ).toThrow(/Risk-free rate/u);
    expect(() =>
      binomialOptionTree({
        daysToExpiry: 30,
        dividendYield: 2,
        rate: 0.05,
        spot: 100,
        steps: 10,
        strike: 100,
        volatility: 0.2,
      })
    ).toThrow(/Dividend yield/u);
    expect(() =>
      binomialOptionTree({
        daysToExpiry: 365,
        dividendYield: 0,
        rate: 0.5,
        spot: 100,
        steps: 1,
        strike: 100,
        volatility: 0.05,
      })
    ).toThrow(/Risk-neutral probability/u);
  });
});
