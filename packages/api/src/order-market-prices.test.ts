import { describe, expect, it } from "vitest";

import type { OrderMarketInstrument } from "./contracts/order-market.ts";
import { limitFit, priceStepAt, suggestLimits } from "./order-market-prices.ts";

// Edge cases are in order-market-prices.edge.test.ts (independent author).
const quoted = (
  bid: number,
  ask: number,
  over: Partial<OrderMarketInstrument> = {}
): OrderMarketInstrument => ({
  bands: [{ from: 0, increment: 0.05 }],
  bandsReason: null,
  quote: { ask, bid },
  quoteReason: null,
  ...over,
});

describe("order market prices", () => {
  it("prices the spread close of the design document", () => {
    const penny = quoted(1.2, 1.25, { bands: [{ from: 0, increment: 0.01 }] });
    expect(
      suggestLimits([
        { instrument: quoted(4.1, 4.2), ratio: 1, side: "SELL" },
        { instrument: penny, ratio: 1, side: "BUY" },
      ])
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

  // docs/vertex-rebuild/designs/vertex-ticket-option-step-exchange/plan.md, "Combo".
  it.each([
    [0.01, 0.05, [0.5, 0.55, 0.65]],
    [0.05, 0.1, [0.5, 0.7]],
  ])("prices a call spread on a %s/%s class", (low, high, prices) => {
    const bands = [
      { from: 0, increment: low },
      { from: 3, increment: high },
    ];
    const suggested = suggestLimits([
      { instrument: quoted(3.1, 3.2, { bands }), ratio: 1, side: "BUY" },
      { instrument: quoted(2.55, 2.6, { bands }), ratio: 1, side: "SELL" },
    ]);
    expect(suggested).toMatchObject({ ask: 0.65, bid: 0.5, step: high });
    expect(
      suggested.state === "ready" && suggested.prices.map(({ price }) => price)
    ).toEqual(prices);
  });

  it("suggests nothing below the first band and has no step there", () => {
    const bands = [{ from: 3, increment: 0.05 }];
    expect(priceStepAt(bands, 2.95)).toBeNull();
    expect(limitFit(bands, 2.95)).toBeNull();
    expect(limitFit(bands, 3.02)).toEqual({
      above: 3.05,
      below: 3,
      fits: false,
      step: 0.05,
    });
    const instrument = quoted(2.85, 3, { bands });
    for (const [side, kind] of [
      ["BUY", "now"],
      ["SELL", "wait"],
    ] as const)
      expect(suggestLimits([{ instrument, ratio: 1, side }])).toMatchObject({
        prices: [{ kind, price: 3 }],
        state: "ready",
      });
  });

  // IBKR bands start on a multiple of their step; this rule does not, and still gives valid prices.
  it("names only valid prices when a band does not start on its step", () => {
    const bands = [
      { from: 0, increment: 0.01 },
      { from: 1.02, increment: 0.05 },
    ];
    expect(limitFit(bands, 1.03)).toEqual({
      above: 1.05,
      below: 1,
      fits: false,
      step: 0.05,
    });
    const odd = [
      { from: 0, increment: 0.05 },
      { from: 1.03, increment: 0.02 },
    ];
    expect(limitFit(odd, 1.035)).toMatchObject({ above: 1.04, below: null });
    expect(limitFit(bands, 1.015)).toMatchObject({ above: null, below: 1.01 });
  });

  it("is unknown when a value or its reason is missing", () => {
    const unknown = (instrument: OrderMarketInstrument) =>
      suggestLimits([{ instrument, ratio: 1, side: "BUY" }]);
    expect(unknown(quoted(1, 1.1, { quote: null }))).toEqual({
      reason: "missing",
      state: "none",
    });
    expect(unknown(quoted(1, 1.1, { bands: null }))).toEqual({
      reason: "missing",
      state: "none",
    });
    expect(suggestLimits([])).toEqual({ reason: "missing", state: "none" });
  });
});
