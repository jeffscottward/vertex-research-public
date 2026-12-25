import { describe, expect, it } from "vitest";

import { crrParams, priceCrr } from "./binomial-tree.ts";
import { blackScholes } from "./options-chain-greeks.ts";

describe("crrParams", () => {
  it("gives factors that are each other's inverse and a risk-neutral drift", () => {
    const { d, disc, p, u } = crrParams(0.5, 0.04, 0.01, 0.25, 40);
    const dt = 0.5 / 40;
    expect(u * d).toBeCloseTo(1, 12);
    expect(p * u + (1 - p) * d).toBeCloseTo(Math.exp(0.03 * dt), 12);
    expect(disc).toBeCloseTo(Math.exp(-0.04 * dt), 12);
  });
});

describe("priceCrr", () => {
  const price = (rate: number, dividendYield: number) =>
    priceCrr(100, 105, 0.75, rate, dividendYield, 0.3, 200);

  it("is close to Black-Scholes for European options", () => {
    const tree = price(0.04, 0.01);
    const input = {
      dividendYield: 0.01,
      rate: 0.04,
      spot: 100,
      strike: 105,
      volatility: 0.3,
      years: 0.75,
    };
    expect(tree.europeanCall).toBeCloseTo(
      blackScholes({ ...input, right: "call" })?.price ?? Number.NaN,
      1
    );
    expect(tree.europeanPut).toBeCloseTo(
      blackScholes({ ...input, right: "put" })?.price ?? Number.NaN,
      1
    );
  });

  it("pays for early exercise of a put, and of a call only with a dividend", () => {
    const plain = price(0.04, 0);
    expect(plain.americanPut).toBeGreaterThan(plain.europeanPut + 0.1);
    expect(plain.americanCall).toBeCloseTo(plain.europeanCall, 10);
    const dividend = price(0.01, 0.08);
    expect(dividend.americanCall).toBeGreaterThan(dividend.europeanCall + 0.1);
  });

  it("refuses a volatility the tree cannot carry", () => {
    expect(() => priceCrr(100, 100, 1, 0.5, 0, 0.01, 10)).toThrow(RangeError);
  });

  it("keeps the first steps of the call tree on request", () => {
    const { capturedLevels, europeanCall } = priceCrr(
      100,
      100,
      1,
      0.04,
      0,
      0.2,
      2,
      2
    );
    expect(capturedLevels.get(0)).toEqual([europeanCall]);
    expect(capturedLevels.get(2)).toHaveLength(3);
  });
});
