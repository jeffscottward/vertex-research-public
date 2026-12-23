import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  type BlackScholesInput,
  blackScholes,
  daysToExpiry,
  expiryCloseMs,
  normalCdf,
  normalPdf,
  optionLambda,
  optionMarkPrice,
  yearsToExpiry,
} from "./options-chain-greeks.ts";

const base: BlackScholesInput = {
  dividendYield: 0,
  rate: 0.05,
  right: "call",
  spot: 100,
  strike: 100,
  volatility: 0.2,
  years: 1,
};

describe("normal distribution", () => {
  it("matches table values", () => {
    expect(normalPdf(0)).toBeCloseTo(0.398_942_3, 6);
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.96)).toBeCloseTo(0.975_002_1, 6);
    expect(normalCdf(-1)).toBeCloseTo(0.158_655_3, 6);
    expect(normalCdf(1) + normalCdf(-1)).toBeCloseTo(1, 7);
  });
});

describe("blackScholes", () => {
  // Reference: S=K=100, r=5 %, sigma=20 %, T=1, q=0 (standard textbook values).
  it("prices an at-the-money call and put", () => {
    const call = blackScholes(base);
    const put = blackScholes({ ...base, right: "put" });
    expect(call?.price).toBeCloseTo(10.4506, 3);
    expect(put?.price).toBeCloseTo(5.5735, 3);
    expect(call?.delta).toBeCloseTo(0.6368, 4);
    expect(put?.delta).toBeCloseTo(-0.3632, 4);
    expect(call?.gamma).toBeCloseTo(0.018_762, 5);
    expect(put?.gamma).toBeCloseTo(0.018_762, 5);
    // Vega per 1 vol point; theta per day; rho per 1 rate point; lambda = delta * spot / price.
    expect(call?.vega).toBeCloseTo(0.375_24, 4);
    expect(call?.theta).toBeCloseTo(-6.414 / 365, 5);
    expect(put?.theta).toBeCloseTo(-1.658 / 365, 5);
    expect(call?.rho).toBeCloseTo(0.5323, 3);
    expect(put?.rho).toBeCloseTo(-0.4188, 3);
    expect(call?.lambda).toBeGreaterThan(0);
    expect(call?.lambda).toBeCloseTo(
      ((call?.delta ?? 0) * base.spot) / (call?.price ?? 1),
      9
    );
    expect(put?.lambda).toBeLessThan(0);
    expect(put?.lambda).toBeCloseTo(
      ((put?.delta ?? 0) * base.spot) / (put?.price ?? 1),
      9
    );
  });
  // Hull, Options, Futures and Other Derivatives, examples 19.1-19.7:
  // S=49, K=50, r=5 %, sigma=20 %, T=0.3846 years.
  it("matches the Hull worked example", () => {
    const call = blackScholes({
      ...base,
      spot: 49,
      strike: 50,
      years: 0.3846,
    });
    expect(call?.price).toBeCloseTo(2.4, 2);
    expect(call?.delta).toBeCloseTo(0.522, 3);
    expect(call?.gamma).toBeCloseTo(0.066, 3);
    expect(call?.lambda).toBeCloseTo((0.5216 * 49) / 2.4005, 2);
    expect((call?.theta ?? 0) * 365).toBeCloseTo(-4.31, 2);
    expect((call?.vega ?? 0) * 100).toBeCloseTo(12.1, 1);
    expect((call?.rho ?? 0) * 100).toBeCloseTo(8.91, 2);
  });

  it("keeps put-call parity with a dividend yield", () => {
    const input = { ...base, dividendYield: 0.03, strike: 110, years: 0.5 };
    const call = blackScholes(input);
    const put = blackScholes({ ...input, right: "put" });
    const parity = 100 * Math.exp(-0.03 * 0.5) - 110 * Math.exp(-0.05 * 0.5);
    expect((call?.price ?? 0) - (put?.price ?? 0)).toBeCloseTo(parity, 6);
    expect((call?.delta ?? 0) - (put?.delta ?? 0)).toBeCloseTo(
      Math.exp(-0.03 * 0.5),
      6
    );
  });

  it("returns null outside the model domain", () => {
    expect(blackScholes({ ...base, volatility: 0 })).toBeNull();
    expect(blackScholes({ ...base, years: -0.1 })).toBeNull();
    expect(blackScholes({ ...base, spot: Number.NaN })).toBeNull();
    expect(blackScholes({ ...base, strike: 0 })).toBeNull();
    expect(
      blackScholes({ ...base, rate: Number.POSITIVE_INFINITY })
    ).toBeNull();
    expect(blackScholes({ ...base, dividendYield: Number.NaN })).toBeNull();
    expect(blackScholes({ ...base, dividendYield: -0.01 })).toBeNull();
  });

  it("matches the RustQuant 0.3.1 option-pricing oracle fixture", () => {
    interface RustQuantOracle {
      readonly cases: readonly {
        readonly id: string;
        readonly right: "call" | "put";
        readonly spot: number;
        readonly strike: number;
        readonly years: number;
        readonly rate: number;
        readonly dividendYield: number;
        readonly volatility: number;
        readonly expected: {
          readonly price: number;
          readonly delta: number;
          readonly gamma: number;
          readonly thetaAnnual: number;
          readonly vegaUnit: number;
          readonly rhoUnit: number;
          readonly lambda: number | null;
        };
      }[];
      readonly crate: string;
    }

    const oracle = JSON.parse(
      readFileSync(
        new URL(
          "../../../../services/research/tests/fixtures/rustquant-options-reference.json",
          import.meta.url
        ),
        "utf8"
      )
    ) as RustQuantOracle;

    expect(oracle.crate).toBe("RustQuant_instruments");
    expect(oracle.cases.length).toBeGreaterThanOrEqual(30);

    for (const c of oracle.cases) {
      const got = blackScholes({
        dividendYield: c.dividendYield,
        rate: c.rate,
        right: c.right,
        spot: c.spot,
        strike: c.strike,
        volatility: c.volatility,
        years: c.years,
      });
      expect(got, c.id).not.toBeNull();
      if (!got) continue;
      // normalCdf uses Abramowitz-Stegun 7.1.26 erf (|err| < 1.5e-7), so price is bounded by
      // (spot + strike) * 1.5e-7; gamma and vega use exact normalPdf and match to ~1e-16.
      expect(Math.abs(got.price - c.expected.price), c.id).toBeLessThan(5e-5);
      expect(Math.abs(got.delta - c.expected.delta), c.id).toBeLessThan(2e-7);
      expect(Math.abs(got.gamma - c.expected.gamma), c.id).toBeLessThan(1e-12);
      expect(
        Math.abs(got.theta - c.expected.thetaAnnual / 365),
        c.id
      ).toBeLessThan(1e-6);
      expect(Math.abs(got.vega - c.expected.vegaUnit / 100), c.id).toBeLessThan(
        1e-12
      );
      expect(Math.abs(got.rho - c.expected.rhoUnit / 100), c.id).toBeLessThan(
        1e-6
      );
      if (c.expected.lambda === null) {
        expect(got.lambda, c.id).toBeNull();
      } else {
        expect(got.lambda, c.id).not.toBeNull();
        if (got.lambda === null) continue;
        expect(Math.sign(got.lambda), c.id).toBe(Math.sign(c.expected.lambda));
        const rel =
          Math.abs(got.lambda - c.expected.lambda) /
          Math.max(Math.abs(c.expected.lambda), 1e-30);
        // Sub-cent deep-OTM tails amplify the 1.5e-7 erf approximation through 1/price.
        expect(rel, c.id).toBeLessThan(c.expected.price >= 0.01 ? 1e-5 : 1e-2);
      }
    }
  });
});

describe("optionLambda and optionMarkPrice", () => {
  it("computes positive call Lambda and negative put Lambda", () => {
    expect(optionLambda(0.55, 100, 5)).toBeCloseTo(11, 9);
    expect(optionLambda(-0.45, 100, 4.5)).toBeCloseTo(-10, 9);
    expect(optionLambda(0, 100, 2)).toBe(0);
  });

  it("guards against zero, negative, missing, non-finite and overflowing values", () => {
    expect(optionLambda(0.5, 100, 0)).toBeNull();
    expect(optionLambda(0.5, 100, -1.5)).toBeNull();
    expect(optionLambda(0.5, 100, null)).toBeNull();
    expect(optionLambda(0.5, 100, Number.NaN)).toBeNull();
    expect(optionLambda(0.5, 100, Number.POSITIVE_INFINITY)).toBeNull();
    expect(optionLambda(0.5, 0, 2)).toBeNull();
    expect(optionLambda(0.5, -100, 2)).toBeNull();
    expect(optionLambda(0.5, null, 2)).toBeNull();
    expect(optionLambda(null, 100, 2)).toBeNull();
    expect(optionLambda(Number.NaN, 100, 2)).toBeNull();
    expect(optionLambda(1, 1e308, 1e-10)).toBeNull();
  });

  it("picks positive bid/ask mid, then positive last, else null", () => {
    expect(optionMarkPrice(1.3, 1.5, 1.2)).toBeCloseTo(1.4, 9);
    expect(optionMarkPrice(0, 0.1, 0.08)).toBeCloseTo(0.05, 9);
    expect(optionMarkPrice(0, 0, 0.25)).toBeCloseTo(0.25, 9);
    expect(optionMarkPrice(null, 1.0, 0.8)).toBeCloseTo(0.8, 9);
    expect(optionMarkPrice(-1, 2, 0.75)).toBeCloseTo(0.75, 9);
    expect(optionMarkPrice(0, 0, 0)).toBeNull();
    expect(optionMarkPrice(null, null, null)).toBeNull();
    expect(optionMarkPrice(null, null, -0.5)).toBeNull();
  });
});

describe("expiry time", () => {
  it("closes at 16:00 New York in summer and winter", () => {
    expect(new Date(expiryCloseMs("2026-07-17")).toISOString()).toBe(
      "2026-07-17T20:00:00.000Z"
    );
    expect(new Date(expiryCloseMs("2026-12-18")).toISOString()).toBe(
      "2026-12-18T21:00:00.000Z"
    );
  });

  it("follows the US daylight saving switch days", () => {
    const close = (day: string) => new Date(expiryCloseMs(day)).toISOString();
    expect(close("2026-03-06")).toBe("2026-03-06T21:00:00.000Z");
    expect(close("2026-03-08")).toBe("2026-03-08T20:00:00.000Z");
    expect(close("2026-03-13")).toBe("2026-03-13T20:00:00.000Z");
    expect(close("2026-10-30")).toBe("2026-10-30T20:00:00.000Z");
    expect(close("2026-11-01")).toBe("2026-11-01T21:00:00.000Z");
    expect(close("2026-11-06")).toBe("2026-11-06T21:00:00.000Z");
    expect(close("2027-01-15")).toBe("2027-01-15T21:00:00.000Z");
  });

  it("uses the 13:00 close of an NYSE early close", () => {
    const close = (day: string) => new Date(expiryCloseMs(day)).toISOString();
    expect(close("2026-11-27")).toBe("2026-11-27T18:00:00.000Z");
    expect(close("2026-12-24")).toBe("2026-12-24T18:00:00.000Z");
    expect(close("2028-07-03")).toBe("2028-07-03T17:00:00.000Z");
    // Half an hour before the 13:00 close.
    const now = new Date("2026-12-24T17:30:00Z");
    expect(yearsToExpiry("2026-12-24", now)).toBeCloseTo(0.5 / 24 / 365, 12);
  });

  it("measures years and days to expiry", () => {
    const now = new Date("2026-12-17T21:00:00Z");
    expect(yearsToExpiry("2026-12-18", now)).toBeCloseTo(1 / 365, 9);
    expect(yearsToExpiry("2026-12-17", now)).toBe(0);
    expect(yearsToExpiry("2026-12-16", now)).toBeLessThan(0);
    expect(daysToExpiry("2026-12-18", "2026-11-04")).toBe(44);
    expect(daysToExpiry("2026-11-01", "2026-11-04")).toBe(0);
  });
});
