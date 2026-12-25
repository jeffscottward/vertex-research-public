import { describe, expect, it, type Mock, vi } from "vitest";

import type { OrderMarketRequest } from "./contracts/order-market.ts";
import type {
  DeployStatusConfig,
  DeployStatusFetch,
} from "./server/deploy-status.ts";
import {
  createHistoryOrderMarket,
  type OrderMarketRead,
} from "./server/order-market.ts";

// Edge cases from docs/vertex-rebuild/designs/vertex-order-ticket-market-checks/design.md ("API" and
// "Failure modes"): a value that is missing, not live or not provable is unknown with a reason.

const TOKEN = "h".repeat(43);
const config: DeployStatusConfig = {
  token: TOKEN,
  url: "https://history.domain.test/",
};
// Wednesday 2026-11-04, 15:00 New York: the US regular session is open.
const OPEN = new Date("2026-11-04T20:00:00.000Z");
const FETCHED = "2026-11-04T19:59:58Z";

type Row = Record<string, unknown>;

const INCREMENTS = [
  { increment: 0.01, lowEdge: 0 },
  { increment: 0.05, lowEdge: 3 },
];
const BANDS = [
  { from: 0, increment: 0.01 },
  { from: 3, increment: 0.05 },
];

const LEG = { expiry: "20261120", right: "C", strike: 102.5 } as const;
const OPTION: OrderMarketRequest = { legs: [LEG], symbol: "DEMO" };
const SHARE: OrderMarketRequest = { legs: [], symbol: "DEMO" };

const stock = (overrides: Row = {}): Row => ({
  ask: 100.6,
  bid: 100.4,
  dataType: "live",
  error: null,
  halted: 0,
  increments: INCREMENTS,
  ...overrides,
});
const option = (overrides: Row = {}): Row => ({
  ...LEG,
  ask: 1.42,
  bid: 1.38,
  dataType: "live",
  error: null,
  increments: INCREMENTS,
  ...overrides,
});

// The vertex-history-order-market-v1 body with fictional values.
const document = (overrides: Row = {}): Row => ({
  cache: { ageSeconds: 0, hit: false, stale: false, ttlSeconds: 5 },
  client_id: 77,
  fetchedAt: FETCHED,
  legs: [option()],
  liveError: null,
  request: { symbol: "DEMO" },
  schema: "vertex-history-order-market-v1",
  source: "ibkr-gateway",
  underlying: stock(),
  ...overrides,
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const marketFor = (respond: DeployStatusFetch, now: Date = OPEN) => {
  const doFetch = vi.fn<DeployStatusFetch>(respond);
  return {
    doFetch,
    market: createHistoryOrderMarket(config, {
      fetch: doFetch,
      now: () => now,
      timeoutMs: 50,
    }),
  };
};

const read = (
  body: unknown,
  order: OrderMarketRequest = OPTION,
  now: Date = OPEN
): Promise<OrderMarketRead> =>
  marketFor(async () => json(body), now).market.read(order);

const askedUrl = (doFetch: Mock<DeployStatusFetch>): URL =>
  new URL(String(doFetch.mock.calls[0]?.[0]));

/** Nothing live, with the reason on every value. */
const expectNothingLive = (result: OrderMarketRead, reason: string): void => {
  expect(result.asOf).toBeNull();
  expect(result.halt).toEqual({ kind: null, reason, state: "unknown" });
  for (const row of [result.underlying, ...result.legs])
    expect(row).toMatchObject({ quote: null, quoteReason: reason });
};

const expectNothing = (result: OrderMarketRead, reason: string): void => {
  expectNothingLive(result, reason);
  for (const row of [result.underlying, ...result.legs])
    expect(row).toMatchObject({ bands: null, bandsReason: reason });
};

describe("createHistoryOrderMarket, request", () => {
  it("asks for the live data of a leg with a read-only request", async () => {
    const { doFetch, market } = marketFor(async () => json(document()));
    await market.read(OPTION);
    expect(doFetch).toHaveBeenCalledTimes(1);
    const url = askedUrl(doFetch);
    expect(url.origin + url.pathname).toBe(
      "https://history.domain.test/order-market"
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      legs: "20261120:C:102.5",
      live: "1",
      symbol: "DEMO",
    });
    expect(doFetch.mock.calls[0]?.[1]).toMatchObject({
      headers: { authorization: `Bearer ${TOKEN}` },
      method: "GET",
      redirect: "manual",
    });
  });

  it("asks IBKR for a class share with a space", async () => {
    const { doFetch, market } = marketFor(async () =>
      json(document({ legs: [], request: { symbol: "BRK B" } }))
    );
    const result = await market.read({ legs: [], symbol: "BRK.B" });
    expect(askedUrl(doFetch).searchParams.get("symbol")).toBe("BRK B");
    expect(result.underlying.quote).toEqual({ ask: 100.6, bid: 100.4 });
  });

  it("reads a share order without legs", async () => {
    const { doFetch, market } = marketFor(async () =>
      json(document({ legs: [] }))
    );
    await expect(market.read(SHARE)).resolves.toEqual({
      asOf: new Date(FETCHED),
      halt: { kind: null, reason: null, state: "not-halted" },
      legs: [],
      underlying: {
        bands: BANDS,
        bandsReason: null,
        quote: { ask: 100.6, bid: 100.4 },
        quoteReason: null,
      },
    });
    expect(askedUrl(doFetch).searchParams.get("legs") ?? "").toBe("");
  });

  it("reads 6 legs in the order of the request", async () => {
    const legs = [90, 95, 100, 105, 110, 115].map((strike, index) => ({
      expiry: "20261120",
      right: index % 2 === 0 ? ("C" as const) : ("P" as const),
      strike,
    }));
    const { doFetch, market } = marketFor(async () =>
      json(
        document({
          legs: legs.map((want, index) =>
            option({ ...want, ask: 2 + index, bid: 1 + index })
          ),
        })
      )
    );
    const result = await market.read({ legs, symbol: "DEMO" });
    expect(result.legs.map(({ quote }) => quote)).toEqual([
      { ask: 2, bid: 1 },
      { ask: 3, bid: 2 },
      { ask: 4, bid: 3 },
      { ask: 5, bid: 4 },
      { ask: 6, bid: 5 },
      { ask: 7, bid: 6 },
    ]);
    expect(askedUrl(doFetch).searchParams.get("legs")).toBe(
      "20261120:C:90,20261120:P:95,20261120:C:100,20261120:P:105,20261120:C:110,20261120:P:115"
    );
  });

  it("is not configured without an endpoint", async () => {
    expectNothing(
      await createHistoryOrderMarket(null).read(OPTION),
      "not-configured"
    );
  });
});

describe("createHistoryOrderMarket, halt", () => {
  it.each([
    [0, { kind: null, reason: null, state: "not-halted" }],
    [1, { kind: "general", reason: null, state: "halted" }],
    [2, { kind: "volatility", reason: null, state: "halted" }],
  ])("reads the live tick 49 value %d", async (halted, halt) => {
    const result = await read(document({ underlying: stock({ halted }) }));
    expect(result.halt).toEqual(halt);
  });

  it("does not know the halt without tick 49, and keeps the quotes", async () => {
    const result = await read(
      document({ underlying: stock({ halted: null }) })
    );
    expect(result.halt).toEqual({
      kind: null,
      reason: "missing",
      state: "unknown",
    });
    expect(result.legs[0]?.quote).toEqual({ ask: 1.42, bid: 1.38 });
  });

  it.each(["delayed", "frozen", "delayed-frozen", null])(
    "keeps only what a halt in %s data said",
    async (dataType) => {
      const haltOf = async (halted: number) =>
        (await read(document({ underlying: stock({ dataType, halted }) })))
          .halt;
      const unknown = { reason: "not-live", state: "unknown" };
      expect(await haltOf(0)).toEqual({ ...unknown, kind: null });
      expect(await haltOf(1)).toEqual({ ...unknown, kind: "general" });
      expect(await haltOf(2)).toEqual({ ...unknown, kind: "volatility" });
    }
  );

  it.each([-1, 3, 0.5, "0", false])(
    "never takes the halt value %j as not halted",
    async (halted) => {
      const result = await read(document({ underlying: stock({ halted }) }));
      expect(result.halt.state).toBe("unknown");
    }
  );

  it("does not know the halt when the field is absent", async () => {
    const result = await read(
      document({ underlying: stock({ halted: undefined }) })
    );
    expect(result.halt.state).toBe("unknown");
  });
});

describe("createHistoryOrderMarket, quotes", () => {
  it.each([
    ["crossed", { ask: 1.38, bid: 1.42 }, "crossed"],
    ["without a bid", { bid: null }, "one-sided"],
    ["with a bid of 0", { bid: 0 }, "one-sided"],
    ["with a negative bid", { bid: -1 }, "one-sided"],
    ["without an ask", { ask: null }, "one-sided"],
    ["with an ask of 0", { ask: 0 }, "one-sided"],
    ["empty", { ask: null, bid: null }, "missing"],
    ["with the IBKR marker -1 on both sides", { ask: -1, bid: -1 }, "missing"],
    ["delayed", { dataType: "delayed" }, "not-live"],
    ["frozen", { dataType: "frozen" }, "not-live"],
    ["of an unknown type", { dataType: null }, "not-live"],
    [
      "timed out",
      { ask: null, bid: null, dataType: null, error: "timeout" },
      "missing",
    ],
    [
      "not subscribed",
      { ask: null, bid: null, dataType: null, error: "not_subscribed" },
      "no-permission",
    ],
    [
      "failed at IBKR",
      { ask: null, bid: null, dataType: null, error: "ib_error" },
      "unavailable",
    ],
    ["with an error next to values", { error: "ib_error" }, "unavailable"],
  ])(
    "gives no quote %s, and keeps the price steps",
    async (_name, row, reason) => {
      const good = { expiry: "20261120", right: "P", strike: 95 } as const;
      const result = await read(
        document({ legs: [option(row), option(good)] }),
        { legs: [LEG, good], symbol: "DEMO" }
      );
      expect(result.legs[0]).toEqual({
        bands: BANDS,
        bandsReason: null,
        quote: null,
        quoteReason: reason,
      });
      expect(result.legs[1]?.quote).toEqual({ ask: 1.42, bid: 1.38 });
      expect(result.halt.state).toBe("not-halted");
    }
  );

  it("keeps a locked market", async () => {
    const result = await read(
      document({ legs: [option({ ask: 1.4, bid: 1.4 })] })
    );
    expect(result.legs[0]).toMatchObject({
      quote: { ask: 1.4, bid: 1.4 },
      quoteReason: null,
    });
  });

  it.each([
    ["ambiguous_contract", "ambiguous-contract"],
    ["no_security_definition", "unknown-contract"],
  ])("names the contract problem %s on both values", async (error, reason) => {
    const result = await read(
      document({
        legs: [option({ ask: null, bid: null, error, increments: null })],
      })
    );
    expect(result.legs[0]).toEqual({
      bands: null,
      bandsReason: reason,
      quote: null,
      quoteReason: reason,
    });
  });

  it("keeps halt and quotes without a market rule", async () => {
    const result = await read(
      document({ legs: [option({ increments: null })] })
    );
    expect(result.halt.state).toBe("not-halted");
    expect(result.legs[0]).toEqual({
      bands: null,
      bandsReason: "missing",
      quote: { ask: 1.42, bid: 1.38 },
      quoteReason: null,
    });
  });
});

describe("createHistoryOrderMarket, live part failed", () => {
  it.each([
    ["busy", "busy"],
    ["timeout", "unavailable"],
    ["unavailable", "unavailable"],
    ["internal", "unavailable"],
  ])(
    "keeps only the price steps for liveError %s",
    async (liveError, reason) => {
      // Values next to a liveError are not trusted either.
      const result = await read(document({ liveError }));
      expectNothingLive(result, reason);
      expect(result.legs[0]).toMatchObject({ bands: BANDS, bandsReason: null });
    }
  );

  it.each([
    ["one second before the open", "2026-11-04T14:29:59Z"],
    ["at the close", "2026-11-04T21:00:00Z"],
    ["on a Saturday", "2026-11-07T17:00:00Z"],
    ["on Christmas Day", "2026-12-25T17:00:00Z"],
    ["after an early close", "2026-11-27T18:00:00Z"],
  ])("asks for and gives nothing live %s", async (_name, at) => {
    const { doFetch, market } = marketFor(
      async () => json(document({ fetchedAt: at })),
      new Date(at)
    );
    const result = await market.read(OPTION);
    expect(askedUrl(doFetch).searchParams.get("live")).toBe("0");
    expectNothingLive(result, "market-closed");
    expect(result.legs[0]?.bands).toEqual(BANDS);
  });

  it.each([
    ["at the open", "2026-11-04T14:30:00Z"],
    ["one second before the close", "2026-11-04T20:59:59Z"],
    ["one second before an early close", "2026-11-27T17:59:59Z"],
    ["at the open in summer time", "2026-07-01T13:30:00Z"],
  ])("asks for live data %s", async (_name, at) => {
    const { doFetch, market } = marketFor(
      async () => json(document({ fetchedAt: at })),
      new Date(at)
    );
    const result = await market.read(OPTION);
    expect(askedUrl(doFetch).searchParams.get("live")).toBe("1");
    expect(result.halt.state).toBe("not-halted");
  });
});

describe("createHistoryOrderMarket, time of the data", () => {
  it.each(["2026-11-04T20:01:00Z", "2026-11-05T20:00:00Z"])(
    "gives nothing live from the future: %s",
    async (fetchedAt) => {
      const result = await read(document({ fetchedAt }));
      expectNothingLive(result, "unavailable");
      expect(result.legs[0]?.bands).toEqual(BANDS);
    }
  );

  it.each(["2026-13-45T20:00:00Z", "yesterday", "", null, undefined])(
    "gives nothing live for the read time %j",
    async (fetchedAt) => {
      const result = await read(document({ fetchedAt }));
      expectNothingLive(result, "unavailable");
    }
  );

  it("reports the read time of old data, so its age is known", async () => {
    // The port hands on the time; the ticket applies the 30 s limit to the age.
    const result = await read(document({ fetchedAt: "2026-11-04T19:50:00Z" }));
    expect(result.asOf).toEqual(new Date("2026-11-04T19:50:00Z"));
  });
});

describe("createHistoryOrderMarket, failures", () => {
  it.each([
    [302, "unavailable"],
    [400, "unavailable"],
    [401, "unavailable"],
    [403, "switched-off"],
    [404, "unsupported"],
    [422, "unknown-contract"],
    [429, "busy"],
    [500, "unavailable"],
    [503, "unavailable"],
    [504, "unavailable"],
  ])("gives nothing for HTTP %d", async (status, reason) => {
    // A full body does not make a failed answer usable.
    const { market } = marketFor(async () => json(document(), status));
    expectNothing(await market.read(OPTION), reason);
  });

  it.each<[string, DeployStatusFetch]>([
    [
      "a rejected fetch",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "a fetch that throws at once",
      () => {
        throw new Error("refused");
      },
    ],
    [
      "a fetch that never answers",
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted"))
          );
        }),
    ],
    [
      "a body that breaks off",
      async () =>
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(new Error("reset")),
          }),
          { headers: { "content-type": "application/json" } }
        ),
    ],
    [
      "invalid JSON",
      async () =>
        new Response('{"schema":', {
          headers: { "content-type": "application/json" },
        }),
    ],
    ["an HTML page", async () => new Response("<html></html>")],
  ])("does not throw for %s", async (_name, respond) => {
    expectNothing(await marketFor(respond).market.read(OPTION), "unavailable");
  });

  it.each([
    ["null", null],
    ["a list", []],
    ["another schema", document({ schema: "vertex-history-order-market-v2" })],
    ["no stock", document({ underlying: null })],
    ["no legs field", document({ legs: undefined })],
    ["a text price", document({ legs: [option({ bid: "1.38" })] })],
    ["a price step of 0", document({ legs: [withBands([[0, 0]])] })],
    ["no price band", document({ legs: [withBands([])] })],
    ["bands that start above 0", document({ legs: [withBands([[1, 0.01]])] })],
    [
      "bands out of order",
      document({
        legs: [
          withBands([
            [0, 0.01],
            [5, 0.1],
            [3, 0.05],
          ]),
        ],
      }),
    ],
  ])("gives nothing for a body with %s", async (_name, body) => {
    expectNothing(await read(body), "unavailable");
  });

  it.each([
    ["another strike", [option({ strike: 105 })]],
    ["another right", [option({ right: "P" })]],
    ["another expiry", [option({ expiry: "20261127" })]],
    ["no leg", []],
    ["one leg too many", [option(), option()]],
  ])("gives nothing when the answer repeats %s", async (_name, legs) => {
    expectNothing(await read(document({ legs })), "unavailable");
  });

  it("gives nothing when the answer has the legs in another order", async () => {
    const put = { expiry: "20261120", right: "P", strike: 95 } as const;
    expectNothing(
      await read(document({ legs: [option(put), option()] }), {
        legs: [LEG, put],
        symbol: "DEMO",
      }),
      "unavailable"
    );
  });
});

function withBands(bands: readonly (readonly [number, number])[]): Row {
  return option({
    increments: bands.map(([lowEdge, increment]) => ({ increment, lowEdge })),
  });
}
