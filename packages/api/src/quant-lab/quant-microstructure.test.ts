import { describe, expect, it } from "vitest";

import { RESEARCH_RIGOR_VERSION } from "../contracts/research-rigor.ts";
import {
  analyzeMicrostructure,
  decomposeImplementationShortfall,
  estimateKyleLambda,
  MicrostructureInputError,
  meanReversionHalfLife,
  microprice,
  orderBookImbalance,
  squareRootMarketImpact,
} from "./quant-microstructure.ts";

describe("quant-microstructure primitives", () => {
  it("computes order-book imbalance and microprice including zero-depth edge case", () => {
    expect(orderBookImbalance(0, 0)).toBe(0);
    expect(orderBookImbalance(300, 100)).toBeCloseTo(0.5, 6);
    expect(microprice(100, 101, 0, 0)).toBe(100.5);
    expect(microprice(100, 101, 300, 100)).toBeCloseTo(100.75, 6);
  });

  it("estimates Kyle lambda OLS slope and handles edge cases", () => {
    const exact = estimateKyleLambda(
      [0.02, 0.04, -0.02, -0.04],
      [100, 200, -100, -200]
    );
    expect(exact.lambda).toBeCloseTo(0.0002, 6);
    expect(exact.rSquared).toBeCloseTo(1, 6);
    expect(exact.sampleSize).toBe(4);

    const flatFlow = estimateKyleLambda([0.01, 0.02], [50, 50]);
    expect(flatFlow).toEqual({ lambda: 0, rSquared: 0, sampleSize: 2 });

    const flatPrice = estimateKyleLambda([0, 0], [10, 20]);
    expect(flatPrice).toEqual({ lambda: 0, rSquared: 0, sampleSize: 2 });

    expect(() => estimateKyleLambda([0.1], [10, 20])).toThrow(
      MicrostructureInputError
    );
    expect(() => estimateKyleLambda([0.1], [10])).toThrow(
      MicrostructureInputError
    );
  });

  it("computes square-root market impact with default and custom coefficient", () => {
    const def = squareRootMarketImpact({
      dailyVolatility: 0.02,
      dailyVolume: 1_000_000,
      orderQuantity: 10_000,
    });
    expect(def.participationRate).toBeCloseTo(0.01, 6);
    expect(def.expectedImpactBps).toBeCloseTo(10, 2);

    const custom = squareRootMarketImpact({
      dailyVolatility: 0.02,
      dailyVolume: 1_000_000,
      impactCoeff: 0.7,
      orderQuantity: 10_000,
    });
    expect(custom.expectedImpactBps).toBeCloseTo(14, 2);
  });

  it("decomposes implementation shortfall for buy and sell sides and guards filledQty > targetQty", () => {
    const buy = decomposeImplementationShortfall({
      arrivalPrice: 100.2,
      closePrice: 101.0,
      decisionPrice: 100.0,
      executionPrice: 100.5,
      fees: 10,
      filledQty: 80,
      side: "buy",
      targetQty: 100,
    });
    expect(buy.delayCostBps).toBeCloseTo(16, 2);
    expect(buy.tradingCostBps).toBeCloseTo(24, 2);
    expect(buy.opportunityCostBps).toBeCloseTo(20, 2);
    expect(buy.feeCostBps).toBeCloseTo(10, 2);
    expect(buy.totalShortfallBps).toBeCloseTo(70, 2);

    const sell = decomposeImplementationShortfall({
      arrivalPrice: 99.8,
      closePrice: 99.0,
      decisionPrice: 100.0,
      executionPrice: 99.5,
      fees: 10,
      filledQty: 100,
      side: "sell",
      targetQty: 100,
    });
    expect(sell.delayCostBps).toBeCloseTo(20, 2);
    expect(sell.tradingCostBps).toBeCloseTo(30, 2);
    expect(sell.opportunityCostBps).toBe(0);

    expect(() =>
      decomposeImplementationShortfall({
        arrivalPrice: 100,
        closePrice: 100,
        decisionPrice: 100,
        executionPrice: 100,
        fees: 0,
        filledQty: 101,
        side: "buy",
        targetQty: 100,
      })
    ).toThrow(MicrostructureInputError);
  });

  it("computes Ornstein-Uhlenbeck mean-reversion half-life and handles constant/trending/short series", () => {
    // x_{t+1} = 0.5 * x_t => beta = -0.5 => half-life = -ln(2)/ln(0.5) = 1.0
    const reverting = meanReversionHalfLife([16, 8, 4, 2, 1, 0.5]);
    expect(reverting.isMeanReverting).toBe(true);
    expect(reverting.beta).toBeCloseTo(-0.5, 4);
    expect(reverting.halfLifePeriods).toBeCloseTo(1, 3);

    const trending = meanReversionHalfLife([1, 2, 4, 8, 16]);
    expect(trending.isMeanReverting).toBe(false);
    expect(trending.halfLifePeriods).toBeNull();

    const constant = meanReversionHalfLife([5, 5, 5, 5]);
    expect(constant).toEqual({
      beta: 0,
      halfLifePeriods: null,
      isMeanReverting: false,
    });

    // IEEE-754 decimal drift on a linear trend must not report -Infinity half-life
    const linearDecimal = meanReversionHalfLife([100, 100.1, 100.2, 100.3]);
    expect(linearDecimal).toEqual({
      beta: 0,
      halfLifePeriods: null,
      isMeanReverting: false,
    });
    expect(Object.is(linearDecimal.beta, -0)).toBe(false);

    expect(() => meanReversionHalfLife([1, 2])).toThrow(
      MicrostructureInputError
    );
  });
});

describe("analyzeMicrostructure composite", () => {
  it("returns nulls when optional blocks are omitted", () => {
    const res = analyzeMicrostructure({});
    expect(res).toEqual({
      bookMetrics: null,
      implementationShortfall: null,
      kyleLambda: null,
      meanReversion: null,
      squareRootImpact: null,
      version: RESEARCH_RIGOR_VERSION,
    });
  });

  it("computes all sections together and rejects crossed quotes", () => {
    const res = analyzeMicrostructure({
      bookSnapshot: { ask: 100.1, askQty: 100, bid: 100, bidQty: 300 },
      implementationShortfall: {
        arrivalPrice: 100.1,
        closePrice: 100.2,
        decisionPrice: 100,
        executionPrice: 100.2,
        fees: 5,
        filledQty: 100,
        side: "buy",
        targetQty: 100,
      },
      kyleLambdaSample: {
        priceChanges: [0.01, -0.01],
        signedOrderFlow: [100, -100],
      },
      meanReversionSeries: [8, 4, 2, 1],
      squareRootImpact: {
        dailyVolatility: 0.015,
        dailyVolume: 500_000,
        impactCoeff: 0.5,
        orderQuantity: 5000,
      },
    });
    expect(res.bookMetrics?.midPrice).toBeCloseTo(100.05, 4);
    expect(res.kyleLambda?.lambda).toBeCloseTo(0.0001, 6);
    expect(res.squareRootImpact?.expectedImpactBps).toBeCloseTo(7.5, 2);
    expect(res.implementationShortfall?.totalShortfallBps).toBeCloseTo(25, 2);
    expect(res.meanReversion?.isMeanReverting).toBe(true);

    expect(() =>
      analyzeMicrostructure({
        bookSnapshot: { ask: 99, askQty: 10, bid: 100, bidQty: 10 },
      })
    ).toThrow(MicrostructureInputError);
  });
});
