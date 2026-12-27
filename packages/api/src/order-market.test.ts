import { afterEach, describe, expect, it, vi } from "vitest";

import { createHistoryOrderMarket } from "./server/order-market.ts";
import {
  clearOrderQuotesForTesting,
  lastOrderQuote,
} from "./server/order-quote-book.ts";

// The failure table is in order-market.edge.test.ts (independent author).
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearOrderQuotesForTesting();
});

describe("history order market adapter", () => {
  it("joins the path to a base with or without a closing slash", async () => {
    const urls: string[] = [];
    for (const url of [
      "https://history.domain.test/v1",
      "https://history.domain.test/v1/",
    ])
      await createHistoryOrderMarket(
        { token: "h".repeat(43), url },
        {
          fetch: async (asked) => {
            urls.push(String(asked).split("?")[0] ?? "");
            return Response.json({}, { status: 503 });
          },
        }
      ).read({ legs: [], symbol: "DEMO" });
    expect(urls).toEqual([
      "https://history.domain.test/v1/order-market",
      "https://history.domain.test/v1/order-market",
    ]);
  });

  it("names a stock that IBKR lists more than once", async () => {
    const market = createHistoryOrderMarket(
      { token: "h".repeat(43), url: "https://history.domain.test/" },
      { fetch: async () => Response.json({ error: "x" }, { status: 409 }) }
    );
    await expect(
      market.read({ legs: [], symbol: "DEMO" })
    ).resolves.toMatchObject({
      halt: { reason: "ambiguous-contract", state: "unconfirmed" },
      underlying: { quote: null, quoteReason: "ambiguous-contract" },
    });
  });

  it("uses the global fetch and clock when none are given", async () => {
    // Wednesday 2026-11-04, 15:00 New York.
    vi.useFakeTimers({ now: new Date("2026-11-04T20:00:00Z") });
    const row = {
      ask: 1.2,
      bid: 1.1,
      dataType: "live",
      error: null,
      increments: [{ increment: 0.01, lowEdge: 0 }],
    };
    const fetch = vi.fn(async (_url: string | URL | Request) =>
      Response.json({
        fetchedAt: "2026-11-04T19:59:58Z",
        legs: [],
        liveError: null,
        schema: "vertex-history-order-market-v1",
        underlying: { ...row, halted: 0 },
      })
    );
    vi.stubGlobal("fetch", fetch);
    const market = createHistoryOrderMarket({
      token: "h".repeat(43),
      url: "https://history.domain.test/",
    });
    await expect(market.read({ legs: [], symbol: "DEMO" })).resolves.toEqual({
      asOf: new Date("2026-11-04T19:59:58Z"),
      halt: { kind: null, reason: null, state: "not-halted" },
      legs: [],
      underlying: {
        bands: [{ from: 0, increment: 0.01 }],
        bandsReason: null,
        quote: { ask: 1.2, bid: 1.1 },
        quoteReason: null,
      },
    });
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      "https://history.domain.test/order-market?live=1&symbol=DEMO"
    );
  });

  describe("quotes for the fill cost report", () => {
    const FETCHED_AT = "2026-11-04T19:59:58Z";
    const LEGS = [
      { expiry: "20261120", right: "C", strike: 100 },
      { expiry: "20261120", right: "P", strike: 90 },
    ] as const;
    const readWith = async (
      now: string,
      rows: readonly Record<string, unknown>[],
      liveError: string | null = null
    ) => {
      const row = {
        ask: 1.2,
        bid: 1.1,
        dataType: "live",
        error: null,
        increments: null,
      };
      await createHistoryOrderMarket(
        { token: "h".repeat(43), url: "https://history.domain.test/" },
        {
          fetch: async () =>
            Response.json({
              fetchedAt: FETCHED_AT,
              legs: LEGS.map((leg, index) => ({
                ...row,
                ...leg,
                ...rows[index],
              })),
              liveError,
              schema: "vertex-history-order-market-v1",
              underlying: { ...row, halted: 0 },
            }),
          now: () => new Date(now),
        }
      ).read({ legs: [...LEGS], symbol: "BRK.B" });
      return LEGS.map((leg) =>
        lastOrderQuote(
          { ...leg, symbol: "BRK.B" },
          new Date("2026-11-04T20:00:00Z")
        )
      );
    };

    it("keeps the raw live quote of each leg, also a one-sided one", async () => {
      const quoteAt = new Date(FETCHED_AT);
      await expect(
        readWith("2026-11-04T20:00:00Z", [{}, { bid: null }])
      ).resolves.toEqual([
        {
          ask: 1.2,
          askSize: null,
          bid: 1.1,
          bidSize: null,
          quoteAt,
          source: "ibkr-chain",
        },
        {
          ask: 1.2,
          askSize: null,
          bid: null,
          bidSize: null,
          quoteAt,
          source: "ibkr-chain",
        },
      ]);
    });

    it("keeps nothing that is not live", async () => {
      await expect(
        readWith("2026-11-04T20:00:00Z", [
          { dataType: "delayed" },
          { error: "timeout" },
        ])
      ).resolves.toEqual([null, null]);
      await expect(
        readWith("2026-11-04T20:00:00Z", [], "busy")
      ).resolves.toEqual([null, null]);
      // After the close, and an answer from the future.
      await expect(readWith("2026-11-04T22:00:00Z", [])).resolves.toEqual([
        null,
        null,
      ]);
      await expect(readWith("2026-11-04T19:59:00Z", [])).resolves.toEqual([
        null,
        null,
      ]);
    });
  });
});
