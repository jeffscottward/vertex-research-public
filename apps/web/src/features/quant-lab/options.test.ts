import { describe, expect, it } from "vitest";

import { avellanedaStoikov, classificationMetrics } from "./models.ts";
import { blackScholes, gammaScalping, putCallParity } from "./options.ts";

const atm = {
  dividendYield: 0,
  rate: 0.05,
  spot: 100,
  strike: 100,
  volatility: 0.2,
  years: 1,
};

describe("Black-Scholes-Merton", () => {
  it("matches the textbook at-the-money values", () => {
    const r = blackScholes(atm);
    expect(r.call.price).toBeCloseTo(10.4506, 3);
    expect(r.put.price).toBeCloseTo(5.5735, 3);
    expect(r.call.delta).toBeCloseTo(0.6368, 3);
    expect(r.put.delta).toBeCloseTo(-0.3632, 3);
    expect(r.call.lambda).toBeGreaterThan(0);
    expect(r.call.lambda).toBeCloseTo(
      (r.call.delta * atm.spot) / r.call.price,
      9
    );
    expect(r.put.lambda).toBeLessThan(0);
    expect(r.put.lambda).toBeCloseTo((r.put.delta * atm.spot) / r.put.price, 9);
    expect(r.gamma).toBeCloseTo(0.018_76, 4);
    expect(r.vega).toBeCloseTo(0.3752, 3);
    expect(r.call.theta).toBeCloseTo(-6.414 / 365, 4);
    expect(r.call.rho).toBeCloseTo(0.5323, 3);
    expect(r.put.rho).toBeLessThan(0);
    expect(r.put.theta).toBeGreaterThan(r.call.theta);
    expect(r.call.intrinsic).toBe(0);
    expect(r.call.timeValue).toBeCloseTo(r.call.price, 12);
  });

  it("guards Lambda to null when deep OTM option price underflows to zero", () => {
    const deepOtm = blackScholes({
      dividendYield: 0,
      rate: 0.04,
      spot: 100,
      strike: 500,
      volatility: 0.05,
      years: 1 / 365,
    });
    expect(deepOtm.call.price).toBe(0);
    expect(deepOtm.call.lambda).toBeNull();
    expect(deepOtm.put.lambda).toBeLessThan(0);
  });
  it("splits intrinsic and time value in the money and with a dividend", () => {
    const r = blackScholes({ ...atm, dividendYield: 0.02, spot: 120 });
    expect(r.call.intrinsic).toBe(20);
    expect(r.put.intrinsic).toBe(0);
    expect(blackScholes({ ...atm, spot: 80 }).put.intrinsic).toBe(20);
  });

  it("rejects bad inputs", () => {
    expect(() => blackScholes({ ...atm, spot: 0 })).toThrow("spot");
    expect(() => blackScholes({ ...atm, years: 0 })).toThrow("expiry");
    expect(() => blackScholes({ ...atm, volatility: 0 })).toThrow("volatility");
  });
});

describe("put-call parity", () => {
  const { call, put } = blackScholes(atm);
  const parity = {
    callPrice: call.price,
    dividendYield: 0,
    putPrice: put.price,
    rate: 0.05,
    spot: 100,
    strike: 100,
    tolerance: 0.01,
    years: 1,
  };

  it("finds no gap for model prices and names rich sides", () => {
    expect(putCallParity(parity).gap).toBeCloseTo(0, 6);
    expect(putCallParity(parity).textbookTrade).toBe("none");
    expect(
      putCallParity({ ...parity, callPrice: call.price + 1 }).textbookTrade
    ).toBe("conversion");
    expect(
      putCallParity({ ...parity, putPrice: put.price + 1 }).textbookTrade
    ).toBe("reversal");
  });
});

describe("gamma scalping", () => {
  it("prices the breakeven move and the sign of the volatility edge", () => {
    const rich = gammaScalping({ ...atm, realisedVolatility: 0.3 });
    expect(rich.expectedDailyPnl).toBeGreaterThan(0);
    expect(rich.breakevenMove).toBeCloseTo(
      Math.sqrt((2 * -rich.thetaPerDay) / rich.gamma),
      12
    );
    expect(rich.breakevenVolatility).toBeGreaterThan(0.15);
    expect(
      gammaScalping({ ...atm, realisedVolatility: 0.1 }).expectedDailyPnl
    ).toBeLessThan(0);
  });
});

describe("Avellaneda-Stoikov", () => {
  const input = {
    arrivalDecay: 1.5,
    inventory: 3,
    mid: 100,
    riskAversion: 0.1,
    timeLeft: 1,
    volatility: 2,
  };

  it("skews quotes against inventory", () => {
    const r = avellanedaStoikov(input);
    expect(r.reservationPrice).toBeCloseTo(98.8, 9);
    expect(r.spread).toBeCloseTo(0.4 + 20 * Math.log(1 + 0.1 / 1.5), 9);
    expect(r.ask - r.bid).toBeCloseTo(r.spread, 9);
  });

  it("rejects bad parameters", () => {
    expect(() => avellanedaStoikov({ ...input, riskAversion: 0 })).toThrow(
      "risk aversion"
    );
    expect(() => avellanedaStoikov({ ...input, timeLeft: -1 })).toThrow(
      "time left"
    );
  });
});

describe("classification metrics", () => {
  it("computes the standard metrics", () => {
    const r = classificationMetrics({
      falseNegative: 45,
      falsePositive: 40,
      trueNegative: 55,
      truePositive: 60,
    });
    expect(r.accuracy).toBeCloseTo(0.575);
    expect(r.precision).toBeCloseTo(0.6);
    expect(r.recall).toBeCloseTo(60 / 105);
    expect(r.specificity).toBeCloseTo(55 / 95);
    expect(r.f1).toBeCloseTo((2 * 0.6 * (60 / 105)) / (0.6 + 60 / 105));
    expect(r.mcc).toBeGreaterThan(0);
  });

  it("returns zeros for empty counts and rejects bad counts", () => {
    expect(
      classificationMetrics({
        falseNegative: 0,
        falsePositive: 0,
        trueNegative: 0,
        truePositive: 0,
      })
    ).toEqual({
      accuracy: 0,
      f1: 0,
      mcc: 0,
      precision: 0,
      recall: 0,
      specificity: 0,
    });
    expect(() =>
      classificationMetrics({
        falseNegative: 0,
        falsePositive: 0,
        trueNegative: 0,
        truePositive: -1,
      })
    ).toThrow();
    expect(() =>
      classificationMetrics({
        falseNegative: 0,
        falsePositive: 0,
        trueNegative: 0,
        truePositive: 1.5,
      })
    ).toThrow();
  });
});
