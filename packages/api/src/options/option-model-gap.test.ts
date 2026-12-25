import { describe, expect, it } from "vitest";

import { priceCrr } from "./binomial-tree.ts";
import {
  type GapInput,
  type GapQuote,
  type ModelGap,
  modelGaps,
  usableQuote,
} from "./option-model-gap.ts";
import { SMILE_FITS } from "./option-smile.ts";
import { blackScholes, yearsToExpiry } from "./options-chain-greeks.ts";

const NOW = new Date("2026-12-22T16:00:00Z");
const EXPIRY = "2027-02-19";
const YEARS = yearsToExpiry(EXPIRY, NOW);
const SPOT = 100;
const RATE = 0.04;
const STRIKES = Array.from({ length: 21 }, (_, index) => 80 + 2 * index);
const smile = (strike: number): number => {
  const x = Math.log(strike / SPOT);
  return 0.25 - 0.15 * x + 0.5 * x * x;
};
const truePrice = (
  right: "call" | "put",
  strike: number,
  dividendYield = 0
): number => {
  const tree = priceCrr(
    SPOT,
    strike,
    YEARS,
    RATE,
    dividendYield,
    smile(strike),
    400
  );
  return right === "call" ? tree.americanCall : tree.americanPut;
};
const quoteAt = (
  right: "call" | "put",
  strike: number,
  mid: number,
  half = 0.01
): GapQuote => ({
  ask: mid + half,
  bid: mid - half,
  lastTradeAt: "2026-12-22T15:00:00Z",
  right,
  strike,
});
const chainOf = (dividendYield = 0): GapQuote[] =>
  STRIKES.flatMap((strike) =>
    (["call", "put"] as const).map((right) =>
      quoteAt(right, strike, truePrice(right, strike, dividendYield))
    )
  );
const inputOf = (
  quotes: readonly GapQuote[],
  more: Partial<GapInput> = {}
): GapInput => ({
  dividendYield: 0,
  expiry: EXPIRY,
  nowMs: NOW.getTime(),
  quotes,
  rate: RATE,
  spot: SPOT,
  today: "2026-12-22",
  years: YEARS,
  ...more,
});
const find = (
  gaps: readonly ModelGap[],
  right: "call" | "put",
  strike: number
): ModelGap | undefined =>
  gaps.find((gap) => gap.right === right && gap.strike === strike);
const chain = chainOf();

describe("usableQuote", () => {
  const good = quoteAt("call", 100, 4);
  const now = NOW.getTime();

  it("keeps a two-sided, recent quote with its mid", () => {
    expect(usableQuote(good, now)).toEqual({
      ask: 4.01,
      bid: 3.99,
      mid: 4,
      right: "call",
      strike: 100,
    });
    expect(usableQuote({ ...good, lastTradeAt: null }, now)).not.toBeNull();
  });

  it.each([
    ["no bid", { bid: null }],
    ["a bid of zero", { bid: 0 }],
    ["no ask", { ask: null }],
    ["a crossed market", { ask: 3.9 }],
    ["a locked market", { ask: 3.99 }],
    ["a spread above half of the mid", { ask: 5, bid: 2.9 }],
    ["a last trade eight days ago", { lastTradeAt: "2026-12-14T15:00:00Z" }],
    ["a last trade time that is no time", { lastTradeAt: "yesterday" }],
  ])("drops %s", (_, change) => {
    expect(usableQuote({ ...good, ...change }, now)).toBeNull();
  });
});

describe("modelGaps", () => {
  it.each(SMILE_FITS)(
    "%s: the quotes of a strike never move the model price of that strike",
    (fit) => {
      const base = modelGaps(inputOf(chain), fit);
      expect(base.length).toBe(2 * (STRIKES.length - 2));
      // 100 is one of the strikes that set the forward, 90 is on a wing.
      for (const strike of [90, 100])
        for (const [bid, ask] of [
          [7, 7.1],
          [null, null],
        ] as const)
          for (const rights of [["call"], ["put"]]) {
            const changed = chain.map((quote) =>
              quote.strike === strike && rights.includes(quote.right)
                ? { ...quote, ask, bid }
                : quote
            );
            const gaps = modelGaps(inputOf(changed), fit);
            for (const right of ["call", "put"] as const)
              expect(find(gaps, right, strike)?.price).toBe(
                find(base, right, strike)?.price
              );
          }
    }
  );

  it.each(SMILE_FITS)("%s: finds the true American prices", (fit) => {
    for (const { gap, price, right, strike } of modelGaps(
      inputOf(chain),
      fit
    )) {
      expect(Math.abs(price - truePrice(right, strike))).toBeLessThan(0.02);
      expect(gap).toBeCloseTo(price - truePrice(right, strike), 9);
    }
  });

  it("shows a shifted quote as a gap of the size of the shift", () => {
    const shifted = chain.map((quote) =>
      quote.strike === 106 && quote.right === "call"
        ? quoteAt("call", 106, truePrice("call", 106) + 0.4)
        : quote
    );
    const gaps = modelGaps(inputOf(shifted), "local");
    expect(find(gaps, "call", 106)?.gap).toBeCloseTo(-0.4, 1);
    expect(Math.abs(find(gaps, "put", 106)?.gap ?? 9)).toBeLessThan(0.02);
  });

  it("does not let a quote that breaks the butterfly limit bend its neighbours", () => {
    const broken = chain.map((quote) =>
      quote.strike === 106
        ? quoteAt(quote.right, 106, truePrice(quote.right, 106) + 1.5)
        : quote
    );
    const gaps = modelGaps(inputOf(broken), "local");
    expect(Math.abs(find(gaps, "call", 108)?.gap ?? 9)).toBeLessThan(0.03);
  });

  it("prices from the forward, so an old spot price does not matter", () => {
    const base = modelGaps(inputOf(chain), "local");
    expect(modelGaps(inputOf(chain, { spot: 103 }), "local")).toEqual(base);
    expect(modelGaps(inputOf(chain, { spot: null }), "local")).toEqual(base);
    expect(modelGaps(inputOf(chain, { spot: 120 }), "local")).toEqual([]);
  });

  it("carries a dividend yield in the forward and the early exercise", () => {
    const gaps = modelGaps(
      inputOf(chainOf(0.05), { dividendYield: 0.05 }),
      "local"
    );
    expect(gaps.length).toBeGreaterThan(30);
    for (const { gap } of gaps) expect(Math.abs(gap ?? 9)).toBeLessThan(0.02);
  });

  it("works at any interest rate", () => {
    const rate = 0.12;
    const quotes = STRIKES.flatMap((strike) => {
      const tree = priceCrr(SPOT, strike, YEARS, rate, 0, smile(strike), 400);
      return [
        quoteAt("call", strike, tree.americanCall),
        quoteAt("put", strike, tree.americanPut),
      ];
    });
    const gaps = modelGaps(inputOf(quotes, { rate }), "local");
    expect(gaps.length).toBeGreaterThan(30);
    for (const { gap } of gaps) expect(Math.abs(gap ?? 9)).toBeLessThan(0.03);
  });

  it("gives a price without a gap when the contract has no usable quote", () => {
    const bidless = chain.map((quote) =>
      quote.strike === 110 && quote.right === "call"
        ? { ...quote, bid: null }
        : quote
    );
    const own = find(modelGaps(inputOf(bidless), "local"), "call", 110);
    expect(own?.gap).toBeNull();
    expect(own?.price).toBeCloseTo(truePrice("call", 110), 1);
  });

  it("uses the spot price when no strike has both quotes", () => {
    const outside = chain.filter(
      ({ right, strike }) => (right === "call") === strike >= SPOT
    );
    const gaps = modelGaps(inputOf(outside), "local");
    expect(Math.abs(find(gaps, "call", 106)?.gap ?? 9)).toBeLessThan(0.02);
    expect(modelGaps(inputOf(outside, { spot: null }), "local")).toEqual([]);
  });

  it("drops a mid below the value of the option at zero volatility", () => {
    // Every in-the-money pair is priced below its intrinsic value: no volatility gives that.
    const cheap = chain.map((quote) =>
      quote.right === "call" && quote.strike < SPOT
        ? quoteAt("call", quote.strike, (SPOT - quote.strike) * 0.97)
        : quote
    );
    const gaps = modelGaps(inputOf(cheap), "local");
    expect(find(gaps, "call", 84)?.gap).toBeGreaterThan(0.3);
  });

  it("drops an out-of-the-money quote that no volatility explains", () => {
    const absurd = chain.map((quote) =>
      quote.strike === 110 && quote.right === "call"
        ? quoteAt("call", 110, 99.9)
        : quote
    );
    const gaps = modelGaps(inputOf(absurd), "local");
    expect(find(gaps, "call", 110)?.gap).toBeLessThan(-90);
    expect(Math.abs(find(gaps, "call", 112)?.gap ?? 9)).toBeLessThan(0.05);
  });

  it("has no model for a dividend yield the pricing formula refuses", () => {
    expect(
      modelGaps(inputOf(chain, { dividendYield: -0.01 }), "local")
    ).toEqual([]);
  });

  it("has no model on the expiry day, after it, or with too few strikes", () => {
    expect(modelGaps(inputOf(chain, { today: EXPIRY }), "local")).toEqual([]);
    expect(modelGaps(inputOf(chain, { years: 0 }), "local")).toEqual([]);
    expect(modelGaps(inputOf(chain.slice(0, 12)), "local")).toEqual([]);
    expect(modelGaps(inputOf([]), "local")).toEqual([]);
  });

  it("prices without an early-exercise premium where the tree has no answer", () => {
    // 3 % volatility against a 90 % rate: the tree's probability leaves (0, 1).
    const rate = 0.9;
    const quotes = Array.from(
      { length: 15 },
      (_, index) => 112 + index / 2
    ).flatMap((strike) =>
      (["call", "put"] as const).map((right) => {
        const price = blackScholes({
          dividendYield: 0,
          rate,
          right,
          spot: SPOT,
          strike,
          volatility: 0.03,
          years: YEARS,
        })?.price;
        return quoteAt(right, strike, price ?? Number.NaN, 0.0005);
      })
    );
    const gaps = modelGaps(inputOf(quotes, { rate }), "quadratic");
    expect(gaps.length).toBeGreaterThan(10);
    // Calls without a dividend are never exercised early, so their price is the European one.
    for (const { gap, right } of gaps)
      if (right === "call") expect(Math.abs(gap ?? 0)).toBeLessThan(0.01);
  });
});
