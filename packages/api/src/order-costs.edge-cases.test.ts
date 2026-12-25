import type {
  OrderCostsRepository,
  OrderFillInput,
  OrderQuoteRow,
} from "@darkfactory/db/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PortfolioMonitorOutput } from "./contracts/portfolio-monitor.ts";
import {
  buildOrderCostReport,
  type MeasuredFill,
  type MeasuredQuote,
} from "./order-costs.ts";
import type { ApiContext } from "./server/context.ts";
import { scheduleOrderCostTask } from "./server/order-cost-task.ts";
import { recordOrderFills } from "./server/order-fill-recorder.ts";
import {
  clearOrderQuotesForTesting,
  rememberOrderQuotes,
} from "./server/order-quote-book.ts";
import { withOrderQuoteCapture } from "./server/order-quote-capture.ts";

// Edge cases written from the plan of card vertex-order-quote-capture-tca, not from the code. The
// comments show the hand calculation per unit: M midpoint, P fill, T far side, a debit is positive.

const SENT = new Date("2026-12-22T15:00:00.000Z");
const at = (seconds: number) => new Date(SENT.getTime() + seconds * 1000);

type Leg = MeasuredQuote["legs"][number];
type FillFields = Partial<MeasuredFill>;
const CALL = {
  expiry: "20270115",
  right: "C",
  side: "BUY",
  strike: 100,
} as const;
const leg = (bid: number, ask: number, fields: Partial<Leg> = {}): Leg => {
  const quoteAt = at(-30).toISOString();
  return { ...CALL, ask, bid, quoteAt, ratio: 1, ...fields };
};
const order = (legs: readonly Leg[], orderRef = "vertex-a"): MeasuredQuote => {
  return { legs, orderRef, submittedAt: SENT, symbol: "MOCKA" };
};
let nextExec = 0;
const fill = (quantity: number, price: number, fields: FillFields = {}) => {
  nextExec += 1;
  const marks = { mark1d: null, mark30m: null };
  const times = { executedAt: at(5), recordedAt: at(300) };
  const ids = { execId: `edge${nextExec}.01.01`, orderRef: "vertex-a" };
  const row = { ...CALL, ...ids, ...marks, ...times, symbol: "MOCKA" };
  return { ...row, price, quantity, ...fields } satisfies MeasuredFill;
};
const report = (
  quotes: readonly MeasuredQuote[],
  fills: readonly MeasuredFill[]
) => buildOrderCostReport({ fills, quotes });

const SOLD = { side: "SELL" } as const;
const SOLD_110 = { side: "SELL", strike: 110 } as const;
const SOLD_PUT = { right: "P", side: "SELL" } as const;
const PUT_90 = { right: "P", strike: 90 } as const;
const SOLD_FAR = { expiry: "20270219", side: "SELL" } as const;
const NO_MARKOUT = { average: null, orders: 0, usd: null };

// Ratio 2, 3 units: bought 5.10 + 2 x 5.16 = 15.42, sold 2.05 + 2 x 2.02 + 3 x 2.00 = 12.09.
const RATIO = [leg(5, 5.2), leg(2, 2.1, { ...SOLD_110, ratio: 2 })];
const RATIO_FILLS = [
  fill(1, 5.1, { mark30m: 5.4 }),
  fill(1, 2.05, { ...SOLD_110, mark30m: 1.9 }),
  fill(2, 2.02, { ...SOLD_110, mark30m: 1.9 }),
  fill(2, 5.16, { mark30m: 5.4 }),
  fill(3, 2, { ...SOLD_110, mark30m: 1.9 }),
];

afterEach(clearOrderQuotesForTesting);

describe("one order", () => {
  /** Structure, quoted, effective, slippage, cost, share %, 30 minute markout and its dollars. */
  const numbers = (legs: readonly Leg[], fills: readonly MeasuredFill[]) => {
    const { groups } = report([order(legs)], fills);
    return groups.flatMap((group) => [
      group.structure,
      group.quotedSpread,
      group.effectiveSpread,
      group.slippage,
      group.costUsd,
      group.quotedSpreadPaidPct,
      group.markout30m.average,
      group.markout30m.usd,
    ]);
  };

  it.each([
    // M = -3.10 + 1.05 = -2.05, P = -3.05 + 1.08 = -1.97, T = -3.00 + 1.10 = -1.90.
    // Markout (3.05 - 2.80) + (0.95 - 1.08) = 0.12.
    [
      "credit vertical",
      [leg(3, 3.2, SOLD_PUT), leg(1, 1.1, PUT_90)],
      [
        fill(2, 3.05, { ...SOLD_PUT, mark30m: 2.8 }),
        fill(2, 1.08, { ...PUT_90, mark30m: 0.95 }),
      ],
      ["vertical", 0.3, 0.16, -0.07, 16, 53.3, 0.12, 24],
    ],
    // M = -6.20 + 3.10 = -3.10, P = -6.10 + 3.15 = -2.95, T = -6.00 + 3.20 = -2.80. The position
    // is gone, so there is no mark.
    [
      "calendar close",
      [leg(6, 6.4, SOLD_FAR), leg(3, 3.2)],
      [fill(1, 6.1, SOLD_FAR), fill(1, 3.15)],
      ["calendar", 0.6, 0.3, -0.15, 15, 50, null, null],
    ],
    // P = 15.42 / 3 - 12.09 / 3 = 1.11, M = 5.10 - 4.10 = 1.00, T = 5.20 - 4.00 = 1.20.
    // Markout ((3 x 5.40 - 15.42) + (12.09 - 6 x 1.90)) / 3 = 1.47 / 3.
    [
      "ratio 2 combo with several partial fills per leg",
      RATIO,
      RATIO_FILLS,
      ["other combo", 0.4, 0.22, -0.09, 33, 55, 0.49, 147],
    ],
    // Bought leg locked: M = 5.10 - 2.05 = 3.05, P = T = 5.10 - 2.00 = 3.10.
    [
      "combo with a locked leg",
      [leg(5.1, 5.1), leg(2, 2.1, SOLD_110)],
      [fill(1, 5.1), fill(1, 2, SOLD_110)],
      ["vertical", 0.1, 0.1, 0, 5, 100, null, null],
    ],
    // 0.1 + 0.2 bought is 0.3 sold. P = T = 3.20, M = 3.05, cost 0.15 x 0.3 x 100.
    [
      "combo with floating point strikes and quantities",
      [leg(5, 5.2, { strike: 2.5 }), leg(2, 2.1, { ...SOLD, strike: 0.3 })],
      [
        fill(0.1, 5.2, { strike: 2.5 }),
        fill(0.2, 5.2, { strike: 2.5 }),
        fill(0.3, 2, { ...SOLD, strike: 0.1 + 0.2 }),
      ],
      ["vertical", 0.3, 0.3, 0, 4.5, 100, null, null],
    ],
  ] as const)("measures a %s", (_name, legs, fills, expected) => {
    expect(numbers(legs, fills)).toEqual(expected);
  });

  it.each([
    // Quote 2.00 / 2.20, 2 contracts. Buy: M = 2.10, T = 2.20. Sell: M = -2.10, T = -2.00.
    ["SELL", "at the bid", 2, null, [0.2, 0.2, 0, 20, 100, null, null]],
    ["SELL", "below it", 1.95, null, [0.2, 0.3, 0.05, 30, 150, null, null]],
    // A mark of 0 is a mark, not a missing one: 0 - 2.15 for the buy, 2.05 - 0 for the sell.
    ["BUY", "marked 0", 2.15, 0, [0.2, 0.1, -0.05, 10, 50, -2.15, -430]],
    ["SELL", "marked 0", 2.05, 0, [0.2, 0.1, -0.05, 10, 50, 2.05, 410]],
  ] as const)("measures a %s %s", (side, _name, price, mark30m, expected) => {
    const fills = [fill(2, price, { mark30m, side })];
    const legs = [leg(2, 2.2, { side })];
    expect(numbers(legs, fills)).toEqual(["single call", ...expected]);
  });
});

describe("which orders are measured", () => {
  const DEBIT = [leg(5, 5.2), leg(2, 2.1, SOLD_110)];

  it("measures the filled part of a cancelled order and counts unknown refs as missing", () => {
    const ratio = { orderRef: "vertex-ratio" };
    const { coverage, groups } = report(
      [
        order([leg(2, 2.2)]),
        order(DEBIT, "vertex-half"),
        order(RATIO, "vertex-ratio"),
        order([leg(2, 2.2)], "vertex-no-fill"),
      ],
      [
        // Cancelled after 2 contracts: (2.15 - 2.10) x 2 x 100.
        fill(2, 2.15),
        // Cancelled with only the bought leg filled, and with 3 sold for 3 bought at ratio 2.
        fill(1, 5.15, { orderRef: "vertex-half" }),
        ...RATIO_FILLS.slice(0, 4).map((row) => ({ ...row, ...ratio })),
        fill(1, 2.15, { orderRef: "vertex-unknown" }),
        fill(4, 2.15, { orderRef: "vertex-unknown" }),
      ]
    );
    expect(coverage).toMatchObject({
      excludedOrders: { missing: 1, unevenLegs: 2 },
      fills: 8,
      fillsMeasured: 1,
      fillsWithoutUsableQuote: 2,
      ordersMeasured: 1,
      ordersWithFills: 4,
      ordersWithoutFill: 1,
    });
    expect(groups).toMatchObject([{ costUsd: 10, orders: 1, units: 2 }]);
  });

  it("uses the corrected price and quantity of combo legs, with their own marks", () => {
    // M = 3.05, P = 5.10 - 2.04 = 3.06: 0.01 x 2 x 100 = $2. Version 10 is newer than 09. The
    // corrected bought leg has no mark yet, so the order has none.
    const sold = { ...SOLD_110, mark30m: 2 };
    const { coverage, groups } = report(
      [order(DEBIT)],
      [
        fill(2, 5.1, { execId: "mock.7a.01.10" }),
        fill(2, 9, { execId: "mock.7a.01.09", mark30m: 2 }),
        fill(1, 2.04, { ...sold, execId: "mock.7a.02.01" }),
        fill(2, 2.04, { ...sold, execId: "mock.7a.02.02" }),
      ]
    );
    expect(coverage).toMatchObject({ fills: 2, fillsMeasured: 2 });
    expect(groups).toMatchObject([
      { costUsd: 2, fills: 2, markout30m: NO_MARKOUT, units: 2 },
    ]);
  });

  it.each([
    // The other leg is wider, so the sum of the spreads alone would look normal.
    ["crossed", { bid: 5.12, ask: 5.1 }],
    [null, { quoteAt: at(-120).toISOString() }],
    ["stale", { quoteAt: at(-120.001).toISOString() }],
  ] as const)("answers %s for a combo with one leg of %o", (issue, fields) => {
    const { coverage } = report(
      [order([leg(5, 5.2, fields), leg(2, 2.1, SOLD_110)])],
      [fill(1, 5.1), fill(1, 2, SOLD_110)]
    );
    expect(coverage.ordersMeasured).toBe(issue === null ? 1 : 0);
    if (issue !== null) expect(coverage.excludedOrders[issue]).toBe(1);
  });

  it("uses only the newest of two sends of one ref, in any row order", () => {
    // The first send had a usable quote for its own time; the newest row is stale.
    const first = { ...order([leg(2, 2.2)]), submittedAt: at(-20) };
    const second = { ...order([leg(2, 2.2)]), submittedAt: at(600) };
    expect(report([first], [fill(1, 2.2)]).coverage.ordersMeasured).toBe(1);
    for (const quotes of [
      [first, second],
      [second, first],
    ]) {
      const { coverage } = report(quotes, [fill(1, 2.2)]);
      expect(coverage.excludedOrders.stale).toBe(1);
      expect(report(quotes, []).coverage.ordersWithoutFill).toBe(1);
    }
  });
});

describe("groups", () => {
  it("weight every per-unit average by the units of the order", () => {
    // 1 unit: M 2.10, P 2.20: effective 0.20, quoted 0.20, slippage 0, cost 10, markout +0.10.
    // 9 units: M 2.20, P 2.25: effective 0.10, quoted 0.40, slippage -0.15, cost 45, markout -0.10.
    // Effective 1.1 / 10, quoted 3.8 / 10, slippage -1.35 / 10, share 0.11 / 0.38, markout -0.8 / 10.
    const b = { orderRef: "vertex-b" };
    const { groups } = report(
      [order([leg(2, 2.2)]), order([leg(2, 2.4)], "vertex-b")],
      [
        // Exactly 5 minutes after the send is not "more than 5 minutes after" it.
        fill(1, 2.2, { executedAt: at(300), mark30m: 2.3 }),
        fill(9, 2.25, { ...b, executedAt: at(300.001), mark30m: 2.15 }),
      ]
    );
    expect(groups).toMatchObject([
      {
        costUsd: 55,
        effectiveSpread: 0.11,
        markout30m: { average: -0.08, orders: 2, usd: -80 },
        quotedSpread: 0.38,
        quotedSpreadPaidPct: 28.9,
        restedOrders: 1,
        slippage: -0.135,
        units: 10,
      },
    ]);
  });

  it("come in the same order for any row order: highest cost first", () => {
    // Quote 2.00 / 2.20, 1 contract: 2.05 costs -5, 2.20 costs 10, 2.15 costs 5.
    const prices = { MOCKA: 2.05, MOCKB: 2.2, MOCKC: 2.15 };
    const quotes = Object.keys(prices).map((symbol) => ({
      ...order([leg(2, 2.2)], symbol),
      symbol,
    }));
    const fills = Object.entries(prices).map(([symbol, price]) =>
      fill(1, price, { orderRef: symbol, symbol })
    );
    for (const rows of [fills, fills.toReversed()])
      expect(report(quotes, rows).groups).toMatchObject([
        { costUsd: 10, symbol: "MOCKB" },
        { costUsd: 5, symbol: "MOCKC" },
        { costUsd: -5, symbol: "MOCKA" },
      ]);
  });
});

describe("capture", () => {
  const harness = () => {
    const log: unknown[] = [];
    const tasks: Promise<unknown>[] = [];
    const recordQuote = async (row: OrderQuoteRow) => {
      log.push(row);
    };
    const context = {
      repositories: { orderCosts: { recordQuote } },
      requestId: "request-edge",
      scheduleDatabaseTask: (task: Promise<unknown>) => {
        tasks.push(task);
      },
      semanticEvents: { emit: () => Promise.reject(new Error("sink down")) },
    } as unknown as ApiContext;
    return { context, log, tasks };
  };
  const seen = (bid: number, seconds: number) => {
    const quote = { ask: bid + 0.2, bid, quoteAt: at(seconds), strike: 2.5 };
    const source = "ibkr-chain" as const;
    rememberOrderQuotes([{ ...CALL, ...quote, source, symbol: "MOCKA" }]);
  };

  it("passes on the error of the order, and stores the quote of the send after it", async () => {
    const { context, log, tasks } = harness();
    const error = new Error("bridge timeout");
    seen(2, -10);
    const sent = withOrderQuoteCapture(context, async ({ capture }) => {
      capture(order([leg(0, 0, { strike: Number("2.50") })]));
      // A newer quote while the order runs does not change the copy.
      seen(3, -1);
      await Promise.resolve();
      log.push("order failed");
      throw error;
    });
    await expect(sent).rejects.toBe(error);
    await Promise.all(tasks);
    const legs = [expect.objectContaining({ ask: 2.2, bid: 2, strike: 2.5 })];
    expect(log).toEqual(["order failed", expect.objectContaining({ legs })]);
  });

  it("schedules nothing when the order fails before the capture", async () => {
    const { context, tasks } = harness();
    const error = new Error("refused");
    const sent = withOrderQuoteCapture(context, () => Promise.reject(error));
    await expect(sent).rejects.toBe(error);
    expect(tasks).toEqual([]);
  });

  it("does not reject the task when the write and the event sink both reject", async () => {
    const { context, tasks } = harness();
    scheduleOrderCostTask(context, "quoteCapture", {}, () =>
      Promise.reject(new Error("db down"))
    );
    expect(tasks).toHaveLength(1);
    await expect(tasks[0]).resolves.toBeUndefined();
  });

  it("never throws from the quote book, also for a malformed row", () => {
    const malformed = { quoteAt: SENT, symbol: null } as unknown;
    type Row = Parameters<typeof rememberOrderQuotes>[0][number];
    expect(() => rememberOrderQuotes([malformed as Row])).not.toThrow();
  });
});

describe("recorder", () => {
  const NOW = at(1800);
  /** One recorder run at 10:30:00 New York with one fill and its held contract. */
  const record = async (time: string, last: number) => {
    const stored: OrderFillInput[] = [];
    const recordMark = vi.fn(async (_mark: unknown) => undefined);
    const repository = {
      fillsAwaitingMark: async () =>
        stored.map((row) => ({ ...row, mark1d: null, mark30m: null })),
      recordFills: async (fills: readonly OrderFillInput[]) => {
        stored.push(...fills);
      },
      recordMark,
    } as unknown as OrderCostsRepository;
    const description = "MOCKA 270115C00002500";
    const contract = { description, secType: "OPT", symbol: "MOCKA" };
    const ids = { execId: "mock.01.01", orderRef: "vertex-a" };
    const trade = { price: 2.15, shares: 1, side: "BOT", time };
    const snapshot = {
      account: { mode: "live" },
      executions: [{ ...contract, ...ids, ...trade, localSymbol: description }],
      positions: [{ ...contract, last }],
      status: {
        connected: true,
        generatedAt: NOW.toISOString(),
        marginAsOf: NOW.toISOString(),
      },
      summary: { equityWithLoanValue: 50_000, maintMarginReq: 5000 },
    } as unknown as PortfolioMonitorOutput;
    await recordOrderFills(repository, snapshot, NOW);
    return { recordMark, stored };
  };

  it("stores a mark of 0 for a held contract with a decimal strike", async () => {
    // Exactly 30 minutes after the fill.
    const run = await record("20261222 10:00:00 US/Eastern", 0);
    expect(run.stored).toMatchObject([{ executedAt: SENT, strike: 2.5 }]);
    expect(run.recordMark.mock.calls).toEqual([
      [{ execId: "mock.01.01", horizon: "30m", mark: 0, markedAt: NOW }],
    ]);
  });

  it("allows a clock difference of 1 minute, and stores a later fill time as null", async () => {
    const timeOf = async (clock: string) =>
      (await record(`20261222 ${clock} US/Eastern`, 2.3)).stored.map(
        (row) => row.executedAt
      );
    expect(await timeOf("10:31:00")).toEqual([at(1860)]);
    expect(await timeOf("10:31:01")).toEqual([null]);
  });
});
