import { describe, expect, it } from "vitest";
import {
  type BlackScholesInput,
  blackScholes,
  blackScholesHigherOrder,
  type HigherOrderGreeks,
} from "./options-chain-greeks.ts";

// Reference: an independent Black-Scholes-Merton implementation with an exact-to-double
// normal CDF (erf Taylor series), differentiated by central finite differences. Each
// Greek is checked to 1e-6 relative.

const erfSeries = (x: number): number => {
  let term = x;
  let sum = x;
  for (let n = 1; n < 200; n += 1) {
    term *= (-x * x) / n;
    sum += term / (2 * n + 1);
  }
  return (2 / Math.sqrt(Math.PI)) * sum;
};
const cdf = (x: number): number => 0.5 * (1 + erfSeries(x / Math.SQRT2));
const pdf = (x: number): number =>
  Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

type Field = "spot" | "strike" | "years" | "volatility" | "dividendYield";

const d12 = (input: BlackScholesInput): [number, number] => {
  const { spot, strike, years, volatility, rate, dividendYield } = input;
  const volT = volatility * Math.sqrt(years);
  const d1 =
    (Math.log(spot / strike) +
      (rate - dividendYield + 0.5 * volatility ** 2) * years) /
    volT;
  return [d1, d1 - volT];
};

const sign = (input: BlackScholesInput): number =>
  input.right === "call" ? 1 : -1;

const reference = {
  delta: (input: BlackScholesInput): number => {
    const [d1] = d12(input);
    return (
      sign(input) *
      Math.exp(-input.dividendYield * input.years) *
      cdf(sign(input) * d1)
    );
  },
  gamma: (input: BlackScholesInput): number => {
    const [d1] = d12(input);
    return (
      (Math.exp(-input.dividendYield * input.years) * pdf(d1)) /
      (input.spot * input.volatility * Math.sqrt(input.years))
    );
  },
  price: (input: BlackScholesInput): number => {
    const [d1, d2] = d12(input);
    const s = sign(input);
    return (
      s *
      (input.spot * Math.exp(-input.dividendYield * input.years) * cdf(s * d1) -
        input.strike * Math.exp(-input.rate * input.years) * cdf(s * d2))
    );
  },
  rho: (input: BlackScholesInput): number => {
    const [, d2] = d12(input);
    const s = sign(input);
    return (
      s *
      input.strike *
      input.years *
      Math.exp(-input.rate * input.years) *
      cdf(s * d2)
    );
  },
  vega: (input: BlackScholesInput): number => {
    const [d1] = d12(input);
    return (
      input.spot *
      Math.exp(-input.dividendYield * input.years) *
      pdf(d1) *
      Math.sqrt(input.years)
    );
  },
};

const derivative = (
  f: (input: BlackScholesInput) => number,
  field: Field,
  input: BlackScholesInput,
  relStep = 1e-4
): number => {
  const h = Math.max(input[field], 0.01) * relStep;
  return (
    (f({ ...input, [field]: input[field] + h }) -
      f({ ...input, [field]: input[field] - h })) /
    (2 * h)
  );
};

const expected = (input: BlackScholesInput): HigherOrderGreeks => ({
  charm: -derivative(reference.delta, "years", input) / 365,
  color: -derivative(reference.gamma, "years", input) / 365,
  dualDelta: derivative(reference.price, "strike", input),
  dualGamma: derivative(
    (moved) => derivative(reference.price, "strike", moved, 1e-4),
    "strike",
    input,
    1e-4
  ),
  epsilon: derivative(reference.price, "dividendYield", input) * 0.01,
  speed: derivative(reference.gamma, "spot", input),
  ultima:
    derivative(
      (moved) => derivative(reference.vega, "volatility", moved, 1e-4),
      "volatility",
      input,
      1e-4
    ) * 1e-6,
  vanna: derivative(reference.delta, "volatility", input) * 0.01,
  vera: derivative(reference.rho, "volatility", input) * 1e-4,
  veta: (-derivative(reference.vega, "years", input) * 0.01) / 365,
  vomma: derivative(reference.vega, "volatility", input) * 1e-4,
  zomma: derivative(reference.gamma, "volatility", input) * 0.01,
});

const CASES: readonly BlackScholesInput[] = [
  {
    dividendYield: 0.015,
    rate: 0.04,
    right: "call",
    spot: 105,
    strike: 100,
    volatility: 0.25,
    years: 0.5,
  },
  {
    dividendYield: 0.015,
    rate: 0.04,
    right: "put",
    spot: 95,
    strike: 100,
    volatility: 0.3,
    years: 0.75,
  },
  {
    dividendYield: 0.02,
    rate: 0.05,
    right: "call",
    spot: 480,
    strike: 520,
    volatility: 0.35,
    years: 1.4,
  },
  {
    dividendYield: 0.01,
    rate: 0.03,
    right: "put",
    spot: 52,
    strike: 48,
    volatility: 0.45,
    years: 0.2,
  },
];

const relClose = (actual: number, reference: number): boolean =>
  Math.abs(actual - reference) <= 1e-6 * Math.max(Math.abs(reference), 1e-9);

describe("blackScholesHigherOrder", () => {
  it.each(CASES)(
    "matches finite differences of an independent model: %o",
    (input) => {
      const actual = blackScholesHigherOrder(input);
      expect(actual).not.toBeNull();
      const want = expected(input);
      for (const key of Object.keys(want) as (keyof HigherOrderGreeks)[]) {
        const got = actual?.[key] ?? Number.NaN;
        expect(
          relClose(got, want[key]),
          `${input.right} ${key}: ${got} vs ${want[key]}`
        ).toBe(true);
      }
    }
  );

  it("satisfies closed-form identities", () => {
    const call = blackScholesHigherOrder(CASES[0] as BlackScholesInput);
    const put = blackScholesHigherOrder({
      ...(CASES[0] as BlackScholesInput),
      right: "put",
    });
    // Second- and third-order Greeks with no right-dependent term match for calls and puts.
    for (const key of [
      "vanna",
      "vomma",
      "veta",
      "vera",
      "speed",
      "zomma",
      "color",
      "ultima",
      "dualGamma",
    ] as const)
      expect(call?.[key]).toBe(put?.[key]);
    // Put-call parity: dualDelta(call) - dualDelta(put) = -exp(-rT).
    expect((call?.dualDelta ?? 0) - (put?.dualDelta ?? 0)).toBeCloseTo(
      -Math.exp(-0.04 * 0.5),
      12
    );
  });

  it.each([
    ["spot", 0],
    ["strike", -1],
    ["years", 0],
    ["volatility", Number.NaN],
    ["rate", Number.POSITIVE_INFINITY],
    ["dividendYield", -0.01],
  ] as const)("returns null when %s is %s", (field, value) => {
    expect(
      blackScholesHigherOrder({
        ...(CASES[0] as BlackScholesInput),
        [field]: value,
      })
    ).toBeNull();
  });

  it("returns null when a value overflows, and blackScholes follows", () => {
    const input: BlackScholesInput = {
      ...(CASES[0] as BlackScholesInput),
      spot: 1e-300,
      volatility: 1e-160,
      years: 1e-300,
    };
    expect(blackScholesHigherOrder(input)).toBeNull();
    expect(blackScholes(input)).toBeNull();
  });

  it("is part of the blackScholes result", () => {
    const input = CASES[1] as BlackScholesInput;
    expect(blackScholes(input)?.higherOrder).toEqual(
      blackScholesHigherOrder(input)
    );
  });
});
