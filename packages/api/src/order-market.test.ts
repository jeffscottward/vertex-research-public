import { afterEach, describe, expect, it, vi } from "vitest";

import { createHistoryOrderMarket } from "./server/order-market.ts";

// The failure table is in order-market.edge.test.ts (independent author).
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
});
