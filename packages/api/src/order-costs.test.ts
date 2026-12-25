import { describe, expect, it } from "vitest";

import { OrderCostReportSchema } from "./contracts/order-costs.ts";
import {
  buildOrderCostReport,
  type MeasuredFill,
  type MeasuredQuote,
  measureOrder,
  orderStructure,
} from "./order-costs.ts";

// The worked examples of docs/order-costs.md, computed by hand.

const SENT = new Date("2026-12-22T15:00:00.000Z");
const after = (minutes: number) => new Date(SENT.getTime() + minutes * 60_000);

type Leg = MeasuredQuote["legs"][number];
const leg = (fields: Partial<Leg> = {}): Leg => ({
  ask: 2.2,
  bid: 2,
  expiry: "20270115",
  quoteAt: "2026-12-22T14:59:30.000Z",
  ratio: 1,
  right: "C",
  side: "BUY",
  strike: 100,
  ...fields,
});
const quoteOf = (
  legs: readonly Leg[],
  fields: Partial<MeasuredQuote> = {}
): MeasuredQuote => ({
  legs,
  orderRef: "vertex-a",
  submittedAt: SENT,
  symbol: "MOCKA",
  ...fields,
});
let nextExec = 0;
const fill = (fields: Partial<MeasuredFill>): MeasuredFill => {
  nextExec += 1;
  return {
    execId: `exec-${nextExec}`,
    executedAt: after(0.1),
    expiry: "20270115",
    mark1d: null,
    mark30m: null,
    orderRef: "vertex-a",
    price: 2.15,
    quantity: 1,
    recordedAt: after(5),
    right: "C",
    side: "BUY",
    strike: 100,
    symbol: "MOCKA",
    ...fields,
  };
};
const measured = (quote: MeasuredQuote, fills: readonly MeasuredFill[]) => {
  const measure = measureOrder(quote, fills);
  if (typeof measure === "string") throw new Error(`not measured: ${measure}`);
  return measure;
};

const VERTICAL = [
  leg({ ask: 5.2, bid: 5 }),
  leg({ ask: 2.1, bid: 2, side: "SELL", strike: 110 }),
];
const verticalFills = (units = 2) => [
  fill({ mark30m: 5.4, price: 5.15, quantity: units }),
  fill({
    mark30m: 2.1,
    price: 2.04,
    quantity: units,
    side: "SELL",
    strike: 110,
  }),
];

describe("measureOrder", () => {
  it("measures a buy", () => {
    const order = measured(quoteOf([leg()]), [
      fill({ mark30m: 2.3, quantity: 5 }),
    ]);
    expect(order.quotedSpread).toBeCloseTo(0.2, 10);
    expect(order.effectiveSpread).toBeCloseTo(0.1, 10);
    expect(order.slippage).toBeCloseTo(-0.05, 10);
    expect(order.costUsd).toBeCloseTo(25, 8);
    expect(order.markout30m).toBeCloseTo(0.15, 10);
    expect(order.markout1d).toBeNull();
    expect(order).toMatchObject({
      quoteAgeSeconds: 30,
      rested: false,
      structure: "single call",
      units: 5,
    });
  });

  it("measures a sell with the same signs: positive cost, positive good markout", () => {
    const order = measured(quoteOf([leg({ side: "SELL" })]), [
      fill({ mark30m: 2, price: 2.05, quantity: 3, side: "SELL" }),
    ]);
    expect(order.effectiveSpread).toBeCloseTo(0.1, 10);
    expect(order.slippage).toBeCloseTo(-0.05, 10);
    expect(order.costUsd).toBeCloseTo(15, 8);
    expect(order.markout30m).toBeCloseTo(0.05, 10);
  });

  it("weights the fills of a partly filled order by contracts", () => {
    const order = measured(quoteOf([leg()]), [
      fill({ mark30m: 2.3, price: 2.1, quantity: 2 }),
      fill({ mark30m: 2.3, price: 2.2, quantity: 4 }),
    ]);
    expect(order.effectiveSpread).toBeCloseTo(0.133_33, 4);
    expect(order.slippage).toBeCloseTo(-0.033_33, 4);
    expect(order.costUsd).toBeCloseTo(40, 8);
    expect(order.markout30m).toBeCloseTo(0.133_33, 4);
    expect(order).toMatchObject({ fills: 2, units: 6 });
  });

  it("measures a combo as one order from its leg quotes", () => {
    const order = measured(quoteOf(VERTICAL), verticalFills());
    expect(order.quotedSpread).toBeCloseTo(0.3, 10);
    expect(order.effectiveSpread).toBeCloseTo(0.12, 10);
    expect(order.slippage).toBeCloseTo(-0.09, 10);
    expect(order.costUsd).toBeCloseTo(12, 8);
    expect(order.markout30m).toBeCloseTo(0.19, 10);
    expect(order).toMatchObject({ structure: "vertical", units: 2 });
  });

  it("counts a ratio leg by its ratio", () => {
    const order = measured(
      quoteOf([
        leg({ ask: 5.2, bid: 5 }),
        leg({ ask: 2.1, bid: 2, ratio: 2, side: "SELL", strike: 110 }),
      ]),
      [
        fill({ price: 5.2, quantity: 1 }),
        fill({ price: 2, quantity: 2, side: "SELL", strike: 110 }),
      ]
    );
    // Both legs at the far side: slippage 0 and the full quoted spread, 0.20 + 2 x 0.10.
    expect(order.slippage).toBeCloseTo(0, 10);
    expect(order.quotedSpread).toBeCloseTo(0.4, 10);
    expect(order.effectiveSpread).toBeCloseTo(0.4, 10);
    expect(order).toMatchObject({ structure: "other combo", units: 1 });
  });

  it("does not measure a combo with uneven or foreign leg fills", () => {
    const [long, short] = verticalFills() as [MeasuredFill, MeasuredFill];
    expect(measureOrder(quoteOf(VERTICAL), [long])).toBe("unevenLegs");
    expect(
      measureOrder(quoteOf(VERTICAL), [long, { ...short, quantity: 1 }])
    ).toBe("unevenLegs");
    expect(
      measureOrder(quoteOf(VERTICAL), [long, short, fill({ strike: 105 })])
    ).toBe("unevenLegs");
    expect(measureOrder(quoteOf([]), [])).toBe("unevenLegs");
  });

  it("has no markout when one fill has no mark, and marks an order that rested", () => {
    const order = measured(quoteOf([leg()]), [
      fill({ mark1d: 2.4, mark30m: 2.3 }),
      fill({ executedAt: after(6), mark1d: 2.4 }),
      fill({ executedAt: null, mark1d: 2.4 }),
    ]);
    expect(order.markout30m).toBeNull();
    expect(order.markout1d).toBeCloseTo(0.25, 10);
    expect(order.rested).toBe(true);
  });
});

describe("a quote that cannot be used", () => {
  /** The reason, or null for a measured order (two equal legs, one contract each). */
  const issueOf = (quote: MeasuredQuote | undefined) => {
    const measure = measureOrder(
      quote,
      (quote?.legs ?? []).map((row) => fill({ strike: row.strike }))
    );
    return typeof measure === "string" ? measure : null;
  };

  it.each([
    ["missing", { quoteAt: null }],
    ["stale", { quoteAt: "2026-12-22T14:57:59.000Z" }],
    ["stale", { quoteAt: "2026-12-22T15:00:01.000Z" }],
    ["stale", { quoteAt: "not a time" }],
    ["oneSided", { bid: null }],
    ["oneSided", { bid: 0 }],
    ["oneSided", { ask: null }],
    ["crossed", { ask: 1.9 }],
    [null, { quoteAt: "2026-12-22T14:58:00.000Z" }],
    [null, { ask: 2 }],
  ] as const)("answers %s for %o on one leg", (issue, fields) => {
    expect(issueOf(quoteOf([leg(), leg({ strike: 110, ...fields })]))).toBe(
      issue
    );
  });

  it("answers missing without a stored quote, and the first reason of several", () => {
    expect(issueOf(undefined)).toBe("missing");
    expect(
      issueOf(
        quoteOf([
          leg({ ask: 1 }),
          leg({ bid: null }),
          leg({ quoteAt: "2026-12-22T14:00:00.000Z" }),
        ])
      )
    ).toBe("stale");
  });
});

describe("orderStructure", () => {
  const sell = (fields: Partial<Leg>) => leg({ side: "SELL", ...fields });
  it.each([
    ["single call", [leg()]],
    ["single put", [leg({ right: "P" })]],
    ["vertical", [leg(), sell({ strike: 110 })]],
    ["calendar", [leg(), sell({ expiry: "20270219" })]],
    ["other combo", [leg(), sell({ expiry: "20270219", strike: 110 })]],
    ["other combo", [leg(), leg({ strike: 110 })]],
    ["other combo", [leg(), sell({ right: "P" })]],
    ["other combo", [leg(), sell({ ratio: 2, strike: 110 })]],
    ["other combo", [leg({ ratio: 2 }), sell({ strike: 110 })]],
    ["other combo", [leg(), sell({ strike: 110 }), sell({ strike: 120 })]],
    ["other combo", []],
  ] as const)("names %s", (structure, legs) => {
    expect(orderStructure(legs)).toBe(structure);
  });
});

describe("buildOrderCostReport", () => {
  it("averages by units, counts the sample and names every excluded order", () => {
    const report = buildOrderCostReport({
      fills: [
        fill({ mark30m: 2.3, quantity: 5 }),
        fill({ orderRef: "vertex-b", price: 2.2, quantity: 15 }),
        ...verticalFills().map((row) => ({ ...row, orderRef: "vertex-c" })),
        fill({ orderRef: "vertex-none" }),
        fill({ orderRef: "vertex-none" }),
        fill({ orderRef: "vertex-stale" }),
        fill({ orderRef: "vertex-one" }),
        fill({ orderRef: "vertex-crossed" }),
        fill({ orderRef: "vertex-uneven", recordedAt: after(9) }),
      ],
      quotes: [
        quoteOf([leg()]),
        quoteOf([leg()], { orderRef: "vertex-b" }),
        quoteOf(VERTICAL, { orderRef: "vertex-c" }),
        quoteOf([leg({ quoteAt: "2026-12-22T14:00:00.000Z" })], {
          orderRef: "vertex-stale",
        }),
        quoteOf([leg({ ask: null })], { orderRef: "vertex-one" }),
        quoteOf([leg({ ask: 1 })], { orderRef: "vertex-crossed" }),
        quoteOf(VERTICAL, { orderRef: "vertex-uneven" }),
        quoteOf([leg()], { orderRef: "vertex-cancelled" }),
      ],
    });
    expect(report.coverage).toEqual({
      excludedOrders: {
        crossed: 1,
        missing: 1,
        oneSided: 1,
        stale: 1,
        unevenLegs: 1,
      },
      fills: 10,
      fillsMeasured: 4,
      fillsWithoutUsableQuote: 5,
      ordersMeasured: 3,
      ordersWithFills: 8,
      ordersWithoutFill: 1,
    });
    expect(report.lastFillStoredAt).toBe(after(9).toISOString());
    // 5 contracts at 0.10 and 15 at 0.20: average 0.175, cost 25 + 150.
    expect(report.groups).toEqual([
      {
        costUsd: 175,
        effectiveSpread: 0.175,
        fills: 2,
        markout1d: { average: null, orders: 0, usd: null },
        markout30m: { average: 0.15, orders: 1, usd: 75 },
        orders: 2,
        quoteAgeSeconds: 30,
        quotedSpread: 0.2,
        quotedSpreadPaidPct: 87.5,
        restedOrders: 0,
        slippage: -0.0125,
        structure: "single call",
        symbol: "MOCKA",
        units: 20,
      },
      expect.objectContaining({
        costUsd: 12,
        markout30m: { average: 0.19, orders: 1, usd: 38 },
        quotedSpreadPaidPct: 40,
        structure: "vertical",
        units: 2,
      }),
    ]);
    expect(
      OrderCostReportSchema.parse({
        ...report,
        asOf: SENT.toISOString(),
        since: SENT.toISOString(),
      })
    ).toBeDefined();
  });

  it("uses the newest send of a ref and the corrected fill", () => {
    const report = buildOrderCostReport({
      fills: [
        fill({ execId: "0001.02.01.01", price: 9 }),
        fill({ execId: "0001.02.01.02", price: 2.1 }),
      ],
      quotes: [
        quoteOf([leg()]),
        quoteOf([leg({ ask: 9, bid: 8 })], { submittedAt: after(-60) }),
      ],
    });
    expect(report.coverage).toMatchObject({ fills: 1, ordersMeasured: 1 });
    expect(report.groups[0]).toMatchObject({ costUsd: 0, slippage: -0.1 });
  });

  it("is empty without rows, and has no share of a locked quote", () => {
    expect(buildOrderCostReport({ fills: [], quotes: [] })).toMatchObject({
      groups: [],
      lastFillStoredAt: null,
    });
    expect(
      buildOrderCostReport({
        fills: [fill({ price: 2 })],
        quotes: [quoteOf([leg({ ask: 2 })])],
      }).groups[0]?.quotedSpreadPaidPct
    ).toBeNull();
  });
});
