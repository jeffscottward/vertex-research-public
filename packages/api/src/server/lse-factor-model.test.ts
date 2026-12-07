import { describe, expect, it } from "vitest";

import {
  computeLseFactorModel,
  LseFactorModelError,
} from "./lse-factor-model.ts";

describe("computeLseFactorModel", () => {
  it("computes expected return, excess return, tracking error, volatility, Sharpe, and IR for orthogonal factors", () => {
    const out = computeLseFactorModel({
      factors: [
        { correlation: 0, name: "Value", premium: 3, tilt: 0.5, vol: 8 },
        { correlation: 0, name: "Momentum", premium: 4, tilt: 0.25, vol: 12 },
      ],
      marketReturn: 8,
      marketVol: 15,
      riskFreeRate: 3,
    });

    // Excess = 1.5 + 1.0 = 2.5, Portfolio Return = 10.5
    // Active risk = [4, 3], TE = sqrt(16 + 9) = 5
    // Portfolio Vol = sqrt(225 + 25) = sqrt(250) ~= 15.811388
    expect(out.totalExcess).toBe(2.5);
    expect(out.portfolioReturn).toBe(10.5);
    expect(out.trackingError).toBe(5);
    expect(out.portfolioVol).toBeCloseTo(Math.sqrt(250), 5);
    expect(out.sharpe).toBeCloseTo((10.5 - 3) / Math.sqrt(250), 5);
    expect(out.informationRatio).toBe(0.5);
    expect(out.researchOnly).toBe(true);
    expect(out.contributions).toEqual([
      { activeRisk: 4, excessReturn: 1.5, name: "Value" },
      { activeRisk: 3, excessReturn: 1, name: "Momentum" },
    ]);
  });

  it("handles zero tracking error (informationRatio: null) and perfect negative market hedge (sharpe: null)", () => {
    const zeroTilt = computeLseFactorModel({
      factors: [{ correlation: 0, name: "Size", premium: 2, tilt: 0, vol: 10 }],
      marketReturn: 8,
      marketVol: 16,
      riskFreeRate: 3,
    });
    expect(zeroTilt.trackingError).toBe(0);
    expect(zeroTilt.informationRatio).toBeNull();
    expect(zeroTilt.sharpe).toBe(0.3125);

    const perfectHedge = computeLseFactorModel({
      factors: [
        { correlation: -1, name: "Hedge", premium: -2, tilt: 1, vol: 10 },
      ],
      marketReturn: 8,
      marketVol: 10,
      riskFreeRate: 3,
    });
    expect(perfectHedge.portfolioVol).toBe(0);
    expect(perfectHedge.sharpe).toBeNull();

    // IEEE 754 rounding noise on exact hedge (-4.44e-16) clamps cleanly to 0 instead of throwing
    const noisyHedge = computeLseFactorModel({
      factors: [
        {
          correlation: -1,
          name: "Hedge",
          premium: -1,
          tilt: 1.7,
          vol: 1.17 / 1.7,
        },
        { correlation: 1, name: "ZeroVol", premium: 0, tilt: 0, vol: 0 },
      ],
      marketReturn: 8,
      marketVol: 1.17,
      riskFreeRate: 3,
    });
    expect(noisyHedge.portfolioVol).toBe(0);
    expect(noisyHedge.sharpe).toBeNull();

    // Exact hedge at high vol (marketVol = 199.97 -> ULP ~7.28e-12) also clamps cleanly to 0
    const highVolHedge = computeLseFactorModel({
      factors: [
        {
          correlation: -1,
          name: "HighVolHedge",
          premium: -1,
          tilt: 2.9,
          vol: 199.97 / 2.9,
        },
      ],
      marketReturn: 8,
      marketVol: 199.97,
      riskFreeRate: 3,
    });
    expect(highVolHedge.portfolioVol).toBe(0);
    expect(highVolHedge.sharpe).toBeNull();
  });

  it("rejects non-PSD orthogonal correlation combinations (sum of squared correlations > 1)", () => {
    expect(() =>
      computeLseFactorModel({
        factors: [
          { correlation: 0.9, name: "A", premium: 1, tilt: 1, vol: 10 },
          { correlation: 0.9, name: "B", premium: 1, tilt: 1, vol: 10 },
        ],
        marketReturn: 8,
        marketVol: 10,
        riskFreeRate: 3,
      })
    ).toThrow(LseFactorModelError);
  });
});
