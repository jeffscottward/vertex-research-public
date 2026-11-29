import { describe, expect, it } from "vitest";

import { hestonCall, hestonSurface, impliedVolatility } from "./heston.ts";
import { blackScholes } from "./options.ts";

const base = {
  correlation: -0.7,
  dividendYield: 0,
  initialVariance: 0.04,
  longRunVariance: 0.04,
  meanReversion: 2,
  rate: 0,
  spot: 100,
  volOfVol: 0.3,
};

describe("Heston call prices", () => {
  it("collapses to Black-Scholes when the vol of vol is tiny", () => {
    const flat = { ...base, correlation: 0, rate: 0.03, volOfVol: 1e-4 };
    const bs = blackScholes({
      dividendYield: 0,
      rate: 0.03,
      spot: 100,
      strike: 100,
      volatility: 0.2,
      years: 1,
    }).call.price;
    expect(hestonCall(flat, 100, 1)).toBeCloseTo(bs, 3);
  });

  it("stays accurate for a 1-day expiry and a low variance", () => {
    const flat = { ...base, correlation: 0, volOfVol: 1e-3 };
    const days = 1 / 365;
    for (const strike of [95, 98, 100, 102, 105]) {
      const bs = blackScholes({
        dividendYield: 0,
        rate: 0,
        spot: 100,
        strike,
        volatility: 0.2,
        years: days,
      }).call.price;
      expect(hestonCall(flat, strike, days)).toBeCloseTo(bs, 3);
    }
    const quiet = { ...flat, initialVariance: 0.0025, longRunVariance: 0.0025 };
    const week = 7 / 365;
    const bs = blackScholes({
      dividendYield: 0,
      rate: 0,
      spot: 100,
      strike: 99,
      volatility: 0.05,
      years: week,
    }).call.price;
    expect(hestonCall(quiet, 99, week)).toBeCloseTo(bs, 3);
  });

  it("matches a Monte Carlo reference (100k paths, 200 steps: 7.617)", () => {
    expect(hestonCall(base, 100, 1)).toBeCloseTo(7.6157, 3);
  });

  it("stays finite when mean reversion is at or below correlation times vol of vol", () => {
    const below = {
      ...base,
      correlation: 0.7,
      meanReversion: 0.5,
      rate: 0.03,
      volOfVol: 1,
    };
    const equal = { ...below, correlation: 0.5 };
    // Verified against Lewis (2001) exact integration (3.4948, 3.5689) and 80k-path Monte Carlo.
    expect(hestonCall(below, 100, 0.25)).toBeCloseTo(3.4948, 3);
    expect(hestonCall(equal, 100, 0.25)).toBeCloseTo(3.5689, 3);
    const surface = hestonSurface(below, [90, 100, 110], [90]);
    expect(surface.rows[0]?.vols.every((v) => v !== null && v > 0)).toBe(true);
  });

  it("respects put-call parity bounds with a dividend", () => {
    const price = hestonCall(
      { ...base, dividendYield: 0.02, rate: 0.03 },
      110,
      0.5
    );
    expect(price).toBeGreaterThan(0);
    expect(price).toBeLessThan(100 * Math.exp(-0.02 * 0.5));
  });

  it("rejects bad parameters", () => {
    expect(() => hestonCall({ ...base, spot: 0 }, 100, 1)).toThrow("spot");
    expect(() => hestonCall({ ...base, initialVariance: 0 }, 100, 1)).toThrow(
      "variances"
    );
    expect(() => hestonCall({ ...base, longRunVariance: 0 }, 100, 1)).toThrow(
      "variances"
    );
    expect(() => hestonCall({ ...base, meanReversion: 0 }, 100, 1)).toThrow(
      "mean reversion"
    );
    expect(() => hestonCall({ ...base, volOfVol: 0 }, 100, 1)).toThrow(
      "vol of vol"
    );
    expect(() => hestonCall({ ...base, correlation: 1 }, 100, 1)).toThrow(
      "correlation"
    );
    expect(() => hestonCall(base, 0, 1)).toThrow("strike");
    expect(() => hestonCall(base, 100, 0)).toThrow("strike");
    expect(() =>
      hestonCall(
        { ...base, initialVariance: 1e-6, longRunVariance: 1e-6 },
        100,
        1 / 365
      )
    ).toThrow("expiry too short");
  });
});

describe("implied volatility", () => {
  const input = {
    dividendYield: 0,
    rate: 0.01,
    spot: 100,
    strike: 105,
    years: 0.5,
  };

  it("inverts Black-Scholes", () => {
    const price = blackScholes({ ...input, volatility: 0.33 }).call.price;
    expect(impliedVolatility(price, input)).toBeCloseTo(0.33, 6);
  });

  it("returns null outside the volatility range", () => {
    expect(impliedVolatility(0, input)).toBeNull();
    expect(impliedVolatility(200, input)).toBeNull();
  });
});

describe("Heston surface", () => {
  it("skews down in strike for negative correlation and up for positive", () => {
    const down = hestonSurface(base, [80, 100, 120], [90]);
    const [low, mid, high] = down.rows[0]?.vols ?? [];
    expect(low).toBeGreaterThan(mid as number);
    expect(mid).toBeGreaterThan(high as number);
    const up = hestonSurface({ ...base, correlation: 0.7 }, [90, 110], [90]);
    const [upLow, upHigh] = up.rows[0]?.vols ?? [];
    expect(upHigh).toBeGreaterThan(upLow as number);
    expect(down.fellerSatisfied).toBe(true);
    expect(down.strikes).toEqual([80, 100, 120]);
  });

  it("reports the Feller condition and a missing vol for a worthless strike", () => {
    const wild = hestonSurface({ ...base, volOfVol: 1 }, [100, 1000], [7]);
    expect(wild.fellerSatisfied).toBe(false);
    expect(wild.rows[0]?.vols[1]).toBeNull();
  });

  it("limits the grid size", () => {
    expect(() => hestonSurface(base, [], [30])).toThrow("strikes");
    expect(() =>
      hestonSurface(
        base,
        Array.from({ length: 16 }, (_, i) => 50 + i),
        [30]
      )
    ).toThrow("strikes");
    expect(() => hestonSurface(base, [100], [])).toThrow("expiries");
    expect(() => hestonSurface(base, [100], [1, 2, 3, 4, 5, 6, 7])).toThrow(
      "expiries"
    );
  });
});
