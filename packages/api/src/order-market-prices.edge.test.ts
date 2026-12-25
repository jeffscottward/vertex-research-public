import { describe, expect, it } from "vitest";

import type {
  OrderMarketInstrument,
  OrderPriceBand,
} from "./contracts/order-market.ts";
import {
  type LimitSuggestions,
  limitFit,
  priceStepAt,
  type SuggestionLeg,
  suggestLimits,
} from "./order-market-prices.ts";

// Edge cases from docs/vertex-rebuild/designs/vertex-order-ticket-market-checks/design.md ("Price
// rules"). Expected prices are worked out by hand, never with the functions under test.

type Side = SuggestionLeg["side"];

const PENNY: OrderPriceBand[] = [{ from: 0, increment: 0.01 }];
const PENNY_NICKEL: OrderPriceBand[] = [
  { from: 0, increment: 0.01 },
  { from: 3, increment: 0.05 },
];
const NICKEL_DIME: OrderPriceBand[] = [
  { from: 0, increment: 0.05 },
  { from: 3, increment: 0.1 },
];
const STOCK: OrderPriceBand[] = [
  { from: 0, increment: 0.0001 },
  { from: 1, increment: 0.01 },
];
const NICKEL: OrderPriceBand[] = [{ from: 0, increment: 0.05 }];
const DIME: OrderPriceBand[] = [{ from: 0, increment: 0.1 }];
const QUARTER: OrderPriceBand[] = [{ from: 0, increment: 0.25 }];

const leg = (
  side: Side,
  bid: number,
  ask: number,
  bands: OrderPriceBand[],
  ratio = 1
): SuggestionLeg => ({
  instrument: {
    bands,
    bandsReason: null,
    quote: { ask, bid },
    quoteReason: null,
  },
  ratio,
  side,
});

const ready = (legs: readonly SuggestionLeg[]) => {
  const result: LimitSuggestions = suggestLimits(legs);
  if (result.state !== "ready")
    throw new Error(`no suggestions: ${result.reason}`);
  return result;
};

const pricesOf = (legs: readonly SuggestionLeg[]): number[] =>
  ready(legs).prices.map(({ price }) => price);

describe("priceStepAt, edges", () => {
  it.each([
    ["penny below $3", PENNY_NICKEL, 2.99, 0.01],
    ["just below the edge", PENNY_NICKEL, 2.999_999, 0.01],
    ["exactly at the edge", PENNY_NICKEL, 3, 0.05],
    ["far above the edge", PENNY_NICKEL, 412.35, 0.05],
    ["nickel below $3", NICKEL_DIME, 2.95, 0.05],
    ["dime at $3", NICKEL_DIME, 3, 0.1],
    ["stock under $1", STOCK, 0.9999, 0.0001],
    ["stock at $1", STOCK, 1, 0.01],
    ["the first band starts at 0", PENNY_NICKEL, 0, 0.01],
  ])("%s", (_name, bands, price, step) => {
    expect(priceStepAt(bands, price)).toBe(step);
  });

  it("has no step without a band for the price", () => {
    expect(priceStepAt([], 1)).toBeNull();
    expect(priceStepAt([{ from: 1, increment: 0.01 }], 0.5)).toBeNull();
    expect(priceStepAt(PENNY, Number.NaN)).toBeNull();
  });
});

describe("limitFit, edges", () => {
  it.each([
    [PENNY_NICKEL, 2.99],
    [PENNY_NICKEL, 3],
    [PENNY_NICKEL, 3.05],
    [NICKEL_DIME, 2.95],
    [NICKEL_DIME, 3],
    [NICKEL_DIME, 3.1],
    [STOCK, 0.0001],
    [STOCK, 0.1234],
    [STOCK, 0.9999],
    [STOCK, 1],
    [STOCK, 1.01],
    // Prices whose division by the step is not a whole number in binary floats.
    [PENNY, 0.07],
    [PENNY, 0.29],
    [PENNY, 0.57],
    [PENNY, 1.15],
    [PENNY, 4.35],
    [NICKEL, 0.15],
    [DIME, 0.3],
    [NICKEL, 99_999.95],
  ])("fits: bands %j, limit %d", (bands, limit) => {
    expect(limitFit(bands, limit)).toEqual({ fits: true });
  });

  it.each([
    ["in the upper band", PENNY_NICKEL, 3.02, 3, 3.05, 0.05],
    ["one cent above the edge", PENNY_NICKEL, 3.01, 3, 3.05, 0.05],
    ["half a cent below the edge", PENNY_NICKEL, 2.995, 2.99, 3, 0.01],
    ["just below the dime edge", NICKEL_DIME, 2.97, 2.95, 3, 0.05],
    ["a nickel in the dime band", NICKEL_DIME, 3.05, 3, 3.1, 0.1],
    ["a nickel price under $3", NICKEL_DIME, 1.01, 1, 1.05, 0.05],
    ["a stock just under $1", STOCK, 0.999_95, 0.9999, 1, 0.0001],
    ["a stock just over $1", STOCK, 1.0001, 1, 1.01, 0.01],
    ["below the first step", PENNY, 0.004, null, 0.01, 0.01],
    ["below the first nickel", NICKEL, 0.03, null, 0.05, 0.05],
  ])("does not fit: %s", (_name, bands, limit, below, above, step) => {
    expect(limitFit(bands, limit)).toEqual({ above, below, fits: false, step });
  });

  it.each([0, -0, -0.01, -3, Number.NaN, Number.NEGATIVE_INFINITY])(
    "says nothing about the limit %d",
    (limit) => {
      expect(limitFit(PENNY_NICKEL, limit)).toBeNull();
    }
  );

  it("says nothing without a band", () => {
    expect(limitFit([], 1)).toBeNull();
  });

  it("names a price below, not above, for a limit less than a millionth under a step", () => {
    expect(limitFit(PENNY, 2.999_999_9)).toEqual({
      above: 3,
      below: 2.99,
      fits: false,
      step: 0.01,
    });
  });
});

describe("suggestLimits, one contract", () => {
  it.each<[string, Side, number, number, OrderPriceBand[], number[]]>([
    ["buy", "BUY", 4.1, 4.2, PENNY_NICKEL, [4.1, 4.15, 4.2]],
    ["sell", "SELL", 4.1, 4.2, PENNY_NICKEL, [4.2, 4.15, 4.1]],
    // Middle 4.125: the buyer's side is down, the seller's is up.
    ["buy, middle on wait", "BUY", 4.1, 4.15, PENNY_NICKEL, [4.1, 4.15]],
    ["sell, middle on wait", "SELL", 4.1, 4.15, PENNY_NICKEL, [4.15, 4.1]],
    // Middle 3.015, bid in the penny band and ask in the nickel band.
    ["buy across $3", "BUY", 2.98, 3.05, PENNY_NICKEL, [2.98, 3, 3.05]],
    ["sell across $3", "SELL", 2.98, 3.05, PENNY_NICKEL, [3.05, 2.98]],
    // Middle 2.995 goes up to the edge itself; the ask 3.01 fits only as 3.05.
    ["buy near the edge", "BUY", 2.98, 3.01, PENNY_NICKEL, [2.98, 2.99, 3.05]],
    ["sell near the edge", "SELL", 2.98, 3.01, PENNY_NICKEL, [3.05, 3, 2.98]],
    // Middle 3.025 with 0.05 below $3 and 0.10 from $3.
    ["buy across the dime edge", "BUY", 2.95, 3.1, NICKEL_DIME, [2.95, 3, 3.1]],
    ["sell across the dime edge", "SELL", 2.95, 3.1, NICKEL_DIME, [3.1, 2.95]],
    // Middle 2.975 rounds up exactly to the band edge.
    ["sell up to the edge", "SELL", 2.95, 3, NICKEL_DIME, [3, 2.95]],
    ["buy a stock at $1", "BUY", 0.9999, 1.01, STOCK, [0.9999, 1, 1.01]],
    ["buy under $1", "BUY", 0.5001, 0.5004, STOCK, [0.5001, 0.5002, 0.5004]],
    ["sell under $1", "SELL", 0.5001, 0.5004, STOCK, [0.5004, 0.5003, 0.5001]],
    ["locked on a step", "BUY", 4.1, 4.1, PENNY_NICKEL, [4.1]],
    ["buy, locked off a step", "BUY", 4.12, 4.12, PENNY_NICKEL, [4.1, 4.15]],
    ["sell, locked off a step", "SELL", 4.12, 4.12, PENNY_NICKEL, [4.15, 4.1]],
    // The bid rounds down to 0: never suggested.
    ["buy with a bid under one step", "BUY", 0.01, 0.05, NICKEL, [0.05]],
    ["sell with a bid under one step", "SELL", 0.01, 0.05, NICKEL, [0.05]],
  ])("%s", (_name, side, bid, ask, bands, prices) => {
    expect(pricesOf([leg(side, bid, ask, bands)])).toEqual(prices);
  });

  it("names the kinds, the step at the ask, and the bid and ask as quoted", () => {
    expect(ready([leg("SELL", 4.1, 4.2, PENNY_NICKEL)])).toEqual({
      ask: 4.2,
      bid: 4.1,
      prices: [
        { kind: "wait", price: 4.2 },
        { kind: "middle", price: 4.15 },
        { kind: "now", price: 4.1 },
      ],
      state: "ready",
      step: 0.05,
      wide: false,
    });
    expect(ready([leg("BUY", 2.98, 3.05, PENNY_NICKEL)]).step).toBe(0.05);
    expect(ready([leg("BUY", 2.95, 2.99, PENNY_NICKEL)]).step).toBe(0.01);
  });
});

describe("suggestLimits, wide markets", () => {
  it.each<[Side, number[]]>([
    ["BUY", [1, 2]],
    ["SELL", [2, 1]],
  ])("%s: gives no middle of 1.00 / 2.00", (side, prices) => {
    const result = ready([leg(side, 1, 2, PENNY)]);
    expect(result.wide).toBe(true);
    expect(result.prices.map(({ kind }) => kind)).toEqual(["wait", "now"]);
    expect(result.prices.map(({ price }) => price)).toEqual(prices);
  });

  it("is not wide at $0.05, and is at $0.06 when that is more than half", () => {
    // 0.035 rounds down to 0.03.
    expect(ready([leg("BUY", 0.01, 0.06, PENNY)])).toMatchObject({
      prices: [{ price: 0.01 }, { price: 0.03 }, { price: 0.06 }],
      wide: false,
    });
    expect(ready([leg("BUY", 0.01, 0.07, PENNY)])).toMatchObject({
      prices: [{ price: 0.01 }, { price: 0.07 }],
      wide: true,
    });
  });

  // Wide is MORE than 50% of the middle, like the go-live drafts (golive-drafts-sizing.ts).
  it.each([
    [0.3, 0.5, 0.4],
    [0.6, 1, 0.8],
    [0.12, 0.2, 0.16],
    [0.48, 0.8, 0.64],
    [1.41, 2.35, 1.88],
  ])(
    "is not wide at exactly half of the middle: %d / %d",
    (bid, ask, middle) => {
      const result = ready([leg("BUY", bid, ask, PENNY)]);
      expect(result.wide).toBe(false);
      expect(result.prices.map(({ price }) => price)).toEqual([
        bid,
        middle,
        ask,
      ]);
    }
  );

  it("gives no middle of a combo with one wide leg", () => {
    // Wait 5.00 - 2.00 = 3.00, now 5.10 - 1.00 = 4.10.
    const result = ready([leg("BUY", 5, 5.1, PENNY), leg("SELL", 1, 2, PENNY)]);
    expect(result).toMatchObject({
      prices: [
        { kind: "wait", price: 3 },
        { kind: "now", price: 4.1 },
      ],
      wide: true,
    });
  });
});

describe("suggestLimits, combos", () => {
  it("closes the call spread of the design for a credit", () => {
    expect(
      ready([leg("SELL", 4.1, 4.2, NICKEL), leg("BUY", 1.2, 1.25, PENNY)])
    ).toEqual({
      ask: -2.85,
      bid: -3,
      prices: [
        { kind: "wait", price: -3 },
        { kind: "middle", price: -2.95 },
        { kind: "now", price: -2.85 },
      ],
      state: "ready",
      step: 0.05,
      wide: false,
    });
  });

  it("opens the same spread for a debit", () => {
    // Wait 4.10 - 1.25 = 2.85, middle 2.925 -> 2.90, now 4.20 - 1.20 = 3.00.
    expect(
      pricesOf([leg("BUY", 4.1, 4.2, NICKEL), leg("SELL", 1.2, 1.25, PENNY)])
    ).toEqual([2.85, 2.9, 3]);
  });

  it("counts ratios, bought and sold", () => {
    // Wait 5.00 - 2 x 3.10 + 1.50 = 0.30, now 5.20 - 2 x 3.00 + 1.55 = 0.75, middle 0.525.
    expect(
      pricesOf([
        leg("BUY", 5, 5.2, NICKEL),
        leg("SELL", 3, 3.1, NICKEL, 2),
        leg("BUY", 1.5, 1.55, NICKEL),
      ])
    ).toEqual([0.3, 0.5, 0.75]);
    // The other way round. Wait -0.75, now -0.30, middle -0.525 goes down to -0.55.
    expect(
      pricesOf([
        leg("SELL", 5, 5.2, NICKEL),
        leg("BUY", 3, 3.1, NICKEL, 2),
        leg("SELL", 1.5, 1.55, NICKEL),
      ])
    ).toEqual([-0.75, -0.55, -0.3]);
  });

  it("rounds to the coarsest step, up for now and down for the others", () => {
    // Wait 2.01 - 1.05 = 0.96, now 2.04 - 1.00 = 1.04, middle 1.00.
    expect(
      ready([leg("BUY", 2.01, 2.04, PENNY), leg("SELL", 1, 1.05, NICKEL)])
    ).toMatchObject({
      prices: [
        { kind: "wait", price: 0.95 },
        { kind: "middle", price: 1 },
        { kind: "now", price: 1.05 },
      ],
      step: 0.05,
    });
    // Mirrored: wait -1.04, middle -1.00, now -0.96.
    expect(
      pricesOf([leg("SELL", 2.01, 2.04, PENNY), leg("BUY", 1, 1.05, NICKEL)])
    ).toEqual([-1.05, -1, -0.95]);
  });

  it("takes each step at the ask of its leg, not at the net", () => {
    // The net is far below $3, but the first leg asks 3.05: step 0.05.
    // Wait 2.98 - 2.51 = 0.47, middle 0.515, now 3.05 - 2.49 = 0.56.
    expect(
      ready([
        leg("BUY", 2.98, 3.05, PENNY_NICKEL),
        leg("SELL", 2.49, 2.51, PENNY_NICKEL),
      ])
    ).toMatchObject({
      prices: [
        { kind: "wait", price: 0.45 },
        { kind: "middle", price: 0.5 },
        { kind: "now", price: 0.6 },
      ],
      step: 0.05,
    });
    // Both legs ask less than $3 but the net is above it: the step stays 0.01.
    // Wait 5.80, middle 5.83, now 5.86.
    expect(
      ready([
        leg("BUY", 2.9, 2.93, PENNY_NICKEL),
        leg("BUY", 2.9, 2.93, PENNY_NICKEL),
      ])
    ).toMatchObject({
      prices: [{ price: 5.8 }, { price: 5.83 }, { price: 5.86 }],
      step: 0.01,
    });
  });

  it("gives nothing when the coarsest step is no multiple of another", () => {
    const mixed = { reason: "mixed-steps", state: "unknown" };
    const dime = leg("BUY", 4, 4.1, DIME);
    const quarter = leg("SELL", 2, 2.25, QUARTER);
    expect(suggestLimits([dime, quarter])).toEqual(mixed);
    expect(suggestLimits([quarter, dime])).toEqual(mixed);
    expect(suggestLimits([leg("BUY", 1, 1.01, PENNY), quarter, dime])).toEqual(
      mixed
    );
  });

  it("takes 0.10 for legs of 0.01, 0.05 and 0.10", () => {
    // Wait 4.00 - 1.05 - 0.52 = 2.43, middle 2.53, now 4.10 - 1.00 - 0.47 = 2.63.
    expect(
      ready([
        leg("BUY", 4, 4.1, DIME),
        leg("SELL", 1, 1.05, NICKEL),
        leg("SELL", 0.47, 0.52, PENNY),
      ])
    ).toMatchObject({
      prices: [{ price: 2.4 }, { price: 2.5 }, { price: 2.7 }],
      step: 0.1,
    });
  });
});

describe("suggestLimits, nets around zero", () => {
  it("gives no price on the other side of zero from the middle", () => {
    // Wait -0.05, middle 0.05, now 0.15.
    expect(
      ready([leg("BUY", 1, 1.1, NICKEL), leg("SELL", 0.95, 1.05, NICKEL)])
        .prices
    ).toEqual([
      { kind: "middle", price: 0.05 },
      { kind: "now", price: 0.15 },
    ]);
    // Wait -0.15, middle -0.05, now 0.05.
    expect(
      ready([leg("SELL", 1, 1.1, NICKEL), leg("BUY", 0.95, 1.05, NICKEL)])
        .prices
    ).toEqual([
      { kind: "wait", price: -0.15 },
      { kind: "middle", price: -0.05 },
    ]);
  });

  it("gives no price of zero", () => {
    // Wait 1.00 - 1.00 = 0, middle 0.035 -> 0, now 1.05 - 0.98 = 0.07 -> 0.10.
    expect(
      ready([leg("BUY", 1, 1.05, NICKEL), leg("SELL", 0.98, 1, PENNY)]).prices
    ).toEqual([{ kind: "now", price: 0.1 }]);
    // Wait -0.07 -> -0.10, middle -0.035 -> -0.05, now 0.
    expect(
      ready([leg("SELL", 1, 1.05, NICKEL), leg("BUY", 0.98, 1, PENNY)]).prices
    ).toEqual([
      { kind: "wait", price: -0.1 },
      { kind: "middle", price: -0.05 },
    ]);
  });

  it("gives nothing for a middle of exactly zero", () => {
    expect(
      pricesOf([leg("BUY", 1, 1.1, NICKEL), leg("SELL", 1, 1.1, NICKEL)])
    ).toEqual([]);
  });
});

describe("suggestLimits, unusable data", () => {
  const good = leg("BUY", 4.1, 4.2, NICKEL);
  const without = (
    overrides: Partial<OrderMarketInstrument>
  ): SuggestionLeg => ({
    ...good,
    instrument: { ...good.instrument, ...overrides },
  });

  it.each([
    "crossed",
    "missing",
    "not-live",
    "one-sided",
    "market-closed",
    "no-permission",
  ] as const)("gives nothing for a %s quote, alone or in a combo", (reason) => {
    const bad = without({ quote: null, quoteReason: reason });
    const unknown = { reason, state: "unknown" };
    expect(suggestLimits([bad])).toEqual(unknown);
    expect(suggestLimits([good, bad])).toEqual(unknown);
    expect(suggestLimits([bad, good])).toEqual(unknown);
  });

  it("gives nothing without a price step", () => {
    const bad = without({ bands: null, bandsReason: "ambiguous-contract" });
    const unknown = { reason: "ambiguous-contract", state: "unknown" };
    expect(suggestLimits([bad])).toEqual(unknown);
    expect(suggestLimits([good, bad])).toEqual(unknown);
  });

  it("gives nothing without a leg", () => {
    expect(suggestLimits([])).toMatchObject({ state: "unknown" });
  });
});

// Property test. The oracle counts in whole ten-thousandths of a dollar, so it has no rounding.

const TICKS = 10_000;
type Bands = readonly (readonly [from: number, step: number])[];
const BAND_SETS: readonly Bands[] = [
  [[0, 100]],
  [
    [0, 100],
    [30_000, 500],
  ],
  [
    [0, 500],
    [30_000, 1000],
  ],
  [
    [0, 1],
    [10_000, 100],
  ],
  [[0, 1000]],
  [[0, 2500]],
];

type CaseLeg = Readonly<{
  ask: number;
  bands: Bands;
  bid: number;
  ratio: number;
  side: Side;
}>;

// A small seeded generator (linear congruential), so a failure can be repeated. The product stays
// below 2 ** 53, and the high part of the state is used.
const generator = (seed: number) => {
  let state = seed;
  return (below: number): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return Math.floor((state / 2 ** 32) * below);
  };
};

const stepOf = (bands: Bands, price: number): number =>
  bands.findLast(([from]) => from <= price)?.[1] ?? Number.NaN;

const randomLeg = (random: (below: number) => number): CaseLeg => {
  const bands = BAND_SETS[random(BAND_SETS.length)] ?? [[0, 100]];
  // Half of the quotes sit around the band edges, and some are not on a step.
  const unit = random(4) === 0 ? 1 : 100;
  const low = random(2) === 0 ? 9000 + random(25_000) : 1 + random(90_000);
  const bid = Math.max(unit, low - (low % unit));
  const width = random(5) === 0 ? random(60_000) : random(2500);
  return {
    ask: bid + (width - (width % unit)),
    bands,
    bid,
    ratio: 1 + random(3),
    side: random(2) === 0 ? "BUY" : "SELL",
  };
};

const toLeg = ({ ask, bands, bid, ratio, side }: CaseLeg): SuggestionLeg =>
  leg(
    side,
    bid / TICKS,
    ask / TICKS,
    bands.map(([from, step]) => ({
      from: from / TICKS,
      increment: step / TICKS,
    })),
    ratio
  );

const netOf = (
  legs: readonly CaseLeg[],
  buyAt: "ask" | "bid",
  sellAt: "ask" | "bid"
): number =>
  legs.reduce(
    (sum, item) =>
      item.side === "BUY"
        ? sum + item.ratio * item[buyAt]
        : sum - item.ratio * item[sellAt],
    0
  );

// The distinct prices of a combo in steps: no zero, nothing across zero, no middle when wide.
const comboSteps = (
  legs: readonly CaseLeg[],
  step: number,
  wide: boolean
): number[] => {
  const wait = netOf(legs, "bid", "ask");
  const now = netOf(legs, "ask", "bid");
  const side = Math.sign(wait + now);
  const steps = [
    ...(Math.sign(wait) === side ? [Math.floor(wait / step)] : []),
    ...(wide ? [] : [Math.floor((wait + now) / (2 * step))]),
    ...(Math.sign(now) === side ? [Math.ceil(now / step)] : []),
  ];
  return [...new Set(steps.filter((count) => count !== 0))];
};

const isOrdered = (prices: readonly number[], direction: 1 | -1): boolean =>
  prices.every(
    (price, index) =>
      index === 0 || direction * (price - (prices[index - 1] ?? price)) >= 0
  );

const inTicks = (price: number): number => Math.round(price * TICKS);
const isClean = (price: number): boolean =>
  Math.abs(price * TICKS - inTicks(price)) < 1e-6;

const isWideLeg = ({ ask, bid }: CaseLeg): boolean =>
  ask - bid > 500 && 4 * (ask - bid) > ask + bid;
// Exactly 50% has its own test above.
const isAtWideLimit = ({ ask, bid }: CaseLeg): boolean =>
  4 * (ask - bid) === ask + bid;

describe("suggestLimits, seeded property test", () => {
  it("keeps every single suggestion on a step, in order and inside the market", () => {
    const random = generator(20_261_225);
    const wrong: unknown[] = [];
    let suggested = 0;
    for (let round = 0; round < 4000; round += 1) {
      const item = { ...randomLeg(random), ratio: 1 };
      const { prices, step } = ready([toLeg(item)]);
      const ticks = prices.map(({ price }) => inTicks(price));
      const lowStep = stepOf(item.bands, item.bid);
      const highStep = stepOf(item.bands, item.ask);
      const low = Math.floor(item.bid / lowStep) * lowStep;
      const high = Math.ceil(item.ask / highStep) * highStep;
      const holds =
        inTicks(step) === highStep &&
        prices.every(({ price }) => isClean(price)) &&
        ticks.every(
          (price) =>
            price > 0 &&
            price >= low &&
            price <= high &&
            price % stepOf(item.bands, price) === 0
        ) &&
        isOrdered(ticks, item.side === "BUY" ? 1 : -1);
      if (!holds) wrong.push({ item, prices, step });
      suggested += prices.length;
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(suggested).toBeGreaterThan(8000);
  });

  it("gives exactly the prices of the rule for combos of 2 to 6 legs", () => {
    const random = generator(49);
    const wrong: unknown[] = [];
    const seen = { credit: 0, debit: 0, mixed: 0, wide: 0 };
    for (let round = 0; round < 6000; round += 1) {
      const legs = Array.from({ length: 2 + random(5) }, () =>
        randomLeg(random)
      );
      if (legs.some(isAtWideLimit)) continue;
      const steps = legs.map((item) => stepOf(item.bands, item.ask));
      const step = Math.max(...steps);
      const result = suggestLimits(legs.map(toLeg));
      if (steps.some((other) => step % other !== 0)) {
        seen.mixed += 1;
        if (result.state !== "unknown" || result.reason !== "mixed-steps")
          wrong.push({ legs, result });
        continue;
      }
      const wide = legs.some(isWideLeg);
      const expected = comboSteps(legs, step, wide).map(
        (count) => count * step
      );
      const prices =
        result.state === "ready"
          ? result.prices.map(({ price }) => price)
          : [Number.NaN];
      const holds =
        result.state === "ready" &&
        inTicks(result.step) === step &&
        result.wide === wide &&
        prices.every(isClean) &&
        isOrdered(prices, 1) &&
        JSON.stringify(prices.map(inTicks)) === JSON.stringify(expected);
      if (!holds) wrong.push({ expected, legs, result });
      if (wide) seen.wide += 1;
      if ((expected[0] ?? 0) > 0) seen.debit += 1;
      if ((expected[0] ?? 0) < 0) seen.credit += 1;
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    // The generator reaches every kind of case.
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(200);
  });
});
