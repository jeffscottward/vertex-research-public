import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type { Repositories } from "@darkfactory/db/server";
import type {
  SemanticEvent,
  SemanticEventPort,
} from "@darkfactory/observability/port";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import type {
  DeepValueDocument,
  RotationMatrixDocument,
} from "./contracts/research-lenses.ts";
import { createApiContext } from "./server/context.ts";
import type { DeployStatusConfig } from "./server/deploy-status.ts";
import {
  AGENT_API_KEY_PROCEDURE_ROOTS,
  handleApiRequest,
} from "./server/handler.ts";
import { MCP_TOOLS } from "./server/mcp.ts";
import {
  HISTORY_CONFIG,
  historyBar,
  historyResponse,
} from "./server/merged-bars.test-support.ts";
import { resetIbkrPacing } from "./server/merged-bars.ts";
import {
  clearResearchLensCacheForTesting,
  fetchBoundedJson,
  fetchDeepValue,
  fetchRotationMatrix,
  gatherDeepValueFacts,
  ResearchLensError,
  type ResearchLensOptions,
  scoreDeepValueSymbol,
  screenValuationSymbol,
  setResearchLensOptionsForTesting,
} from "./server/research-lenses.ts";

// Host match on the parsed URL (CodeQL js/incomplete-url-substring-sanitization).
const onHost = (url: string, host: string): boolean => {
  const { hostname } = new URL(url);
  return hostname === host || hostname.endsWith(`.${host}`);
};

// Synthetic lens documents and market data only.

const at = new Date("2026-10-21T20:30:00.000Z");
const TOKEN = "r".repeat(43);
const BASE = "https://quantvps.tailnet.test:8443/vertex-research-lenses/v1/";
const config: DeployStatusConfig = { token: TOKEN, url: BASE };

const brief = (symbol: string, ret: number) => ({
  marketCap: 5e9,
  ret,
  symbol,
});

const cell = {
  breadth: 100,
  laggards: [brief("BBB", 2.4)],
  leaders: [brief("AAA", 6)],
  n: 2,
  retCapWeighted: 4,
  retMedian: 4.2,
  symbols: [brief("AAA", 6), brief("BBB", 2.4)],
};

const period = (bars: number) => ({
  bars,
  bottom: [],
  industries: [
    {
      ...cell,
      cells: { mid: cell },
      industry: "Oil & Gas Production",
      quintile: 1,
      rank: 1,
      sector: "Energy",
      standouts: [],
    },
  ],
  n: 2,
  sectors: [
    {
      ...cell,
      ignoredField: true,
      industries: ["Oil & Gas Production"],
      sector: "Energy",
    },
  ],
  standouts: [
    {
      ...brief("AAA", 6),
      cap: "mid" as const,
      industry: "Oil & Gas Production",
      sector: "Energy",
      z: 2.5,
    },
  ],
  top: [
    {
      industry: "Oil & Gas Production",
      n: 2,
      retMedian: 4.2,
      sector: "Energy",
    },
  ],
});

const rotationDocument = (
  overrides: Partial<RotationMatrixDocument> = {}
): RotationMatrixDocument => ({
  asOf: "2026-10-21",
  capLabels: { large: "Large", mid: "Mid", small: "Small" },
  generatedAt: "2026-10-21T17:10:32.981Z",
  ours: [
    {
      cap: "mid",
      cell1M: "leading",
      cell3M: "leading",
      covered: true,
      industry: "Oil & Gas Production",
      opportunity: true,
      roles: ["wish"],
      sector: "Energy",
      symbol: "AAA",
    },
    { covered: false, roles: ["reentry"], symbol: "ZZZ" },
  ],
  periods: {
    "1D": period(1),
    "1M": period(21),
    "3M": period(63),
    "6M": period(126),
  },
  source: {
    bars: "Yahoo daily closes",
    failed: 0,
    finvizMap: "https://finviz.com/map.ashx?t=sec_all",
    metadata: "Nasdaq screener",
    staleDropped: 0,
  },
  universeSize: 2,
  ...overrides,
});

const row = {
  asOf: "2026-10-21",
  coverage: 7,
  criteria: { risk: { evidence: "Debt ÷ equity 0.10.", score: 2 } },
  errors: [],
  flags: [],
  industry: "Oil & Gas Production",
  marketCap: 80e6,
  metrics: { cashFlowPositive: true, evSales: 0.3, runwayMonths: null },
  name: "Alpha",
  normalized: 13.7,
  price: 8,
  rank: 1,
  reasons: ["Risk: Debt ÷ equity 0.10."],
  roles: ["wish"],
  symbol: "AAA",
  total: 12,
};

const deepValueDocument = (): DeepValueDocument => ({
  counts: { ours: 1, scored: 1, universe: 0, withErrors: 0 },
  criteria: [
    { id: "risk", label: "Risk", lens: "TRUE", proxy: "Debt ÷ equity" },
  ],
  cutoffs: {
    flags: { penny: 1 },
    note: "All numeric cutoffs and proxies are ours",
    scoring: { rangeLowerPct: 40, runwayMonths: [12, 24] },
    universe: {
      maxMarketCap: 1e9,
      maxPrice: 10,
      minDollarVolume: 100e3,
      minMarketCap: 50e6,
    },
  },
  generatedAt: "2026-10-21T20:28:25.921Z",
  industryBySymbol: { AAA: "Metal Fabrications" },
  industryMedians: { "Metal Fabrications": { evSales: 1, n: 9 } },
  method: "TRUE SLAP (IG reel Dew5OAejyOH, @willbchou)",
  rows: [row],
  sources: { fundamentals: "SEC", prices: "Yahoo" },
});

const jsonResponse = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status: 200,
    ...init,
  });

// Yahoo chart: 60 rising closes ending at 8; SEC: a simple profitable filer.
const yahooChart = (name: string | null = "Alpha Industries") => ({
  chart: {
    result: [
      {
        indicators: {
          quote: [
            {
              close: Array.from({ length: 60 }, (_, index) => 6 + index / 29.5),
              volume: Array.from({ length: 60 }, () => 500_000),
            },
          ],
        },
        meta: name === null ? {} : { longName: name },
        timestamp: Array.from(
          { length: 60 },
          (_, index) => 1_760_000_000 + index * 86_400
        ),
      },
    ],
  },
});

const fy = (end: string, val: number) => ({
  end,
  form: "10-K",
  fp: "FY",
  fy: Number(end.slice(0, 4)),
  start: `${String(Number(end.slice(0, 4)) - 1)}${end.slice(4)}`,
  val,
});

const companyFacts = {
  facts: {
    dei: {
      EntityCommonStockSharesOutstanding: {
        units: { shares: [{ accn: "1", end: "2026-02-01", val: 10e6 }] },
      },
    },
    "us-gaap": {
      Assets: { units: { USD: [fy("2010-12-31", 1)] } },
      LongTermDebt: { units: { USD: [{ end: "2025-12-31", val: 10e6 }] } },
      Revenues: { units: { USD: [fy("2025-12-31", 200e6)] } },
      StockholdersEquity: {
        units: { USD: [{ end: "2025-12-31", val: 100e6 }] },
      },
    },
  },
};

type Route = (url: string, init: RequestInit) => Response | Promise<Response>;

/** A fetch that answers by URL prefix and records each call. */
const router = (routes: Record<string, Route>) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ init, url });
    const match = Object.entries(routes).find(([prefix]) =>
      url.startsWith(prefix)
    );
    if (match === undefined) return new Response("missing", { status: 404 });
    return await match[1](url, init);
  };
  return { calls, fetch };
};

const lensRoutes = (): Record<string, Route> => ({
  [`${BASE}rotation-matrix.json`]: () => jsonResponse(rotationDocument()),
  [`${BASE}deep-value.json`]: () => jsonResponse(deepValueDocument()),
});

const marketRoutes = (): Record<string, Route> => ({
  "https://data.sec.gov/api/xbrl/companyfacts/": () =>
    jsonResponse(companyFacts),
  "https://query1.finance.yahoo.com/v8/finance/chart/": () =>
    jsonResponse(yahooChart()),
  "https://www.sec.gov/files/company_tickers.json": () =>
    jsonResponse({
      "0": { cik_str: 1234, ticker: "aaa", title: "ALPHA INDUSTRIES INC" },
      "1": { cik_str: 77, ticker: "BRK-B", title: "BERKSHIRE" },
      "2": { cik_str: "bad", ticker: "BAD", title: "Bad row" },
    }),
});

const options = (
  fetch: NonNullable<ResearchLensOptions["fetch"]>
): ResearchLensOptions => ({
  fetch,
  now: () => at,
});

afterEach(() => {
  clearResearchLensCacheForTesting();
  setResearchLensOptionsForTesting({});
  vi.unstubAllGlobals();
});

describe("bounded JSON fetch", () => {
  const request = {
    headers: { "x-test": "1" },
    label: "Doc",
    maxBytes: 64,
    url: "https://example.test/doc.json",
  };
  const run = (
    fetch: NonNullable<ResearchLensOptions["fetch"]>,
    extra: Partial<typeof request> = {},
    timeoutMs = 1000
  ) =>
    fetchBoundedJson({ ...request, ...extra }, { fetch, timeoutMs }).catch(
      (error: unknown) => error
    );

  it("sends a GET with manual redirects and returns parsed JSON", async () => {
    const { calls, fetch } = router({
      "https://example.test/": () => jsonResponse({ ok: true }),
    });
    expect(await run(fetch)).toEqual({ ok: true });
    return expect(calls[0]?.init).toMatchObject({
      headers: { accept: "application/json", "x-test": "1" },
      method: "GET",
      redirect: "manual",
    });
  });

  it("maps HTTP, content type, size, body and JSON failures to typed codes", async () => {
    const status = (code: number) => async () =>
      jsonResponse({}, { status: code });
    expect(await run(status(404))).toMatchObject({
      code: "NOT_FOUND",
      message: "Doc returned HTTP 404",
    });
    for (const code of [502, 503, 504])
      expect(await run(status(code))).toMatchObject({ code: "UNAVAILABLE" });
    expect(await run(status(500))).toMatchObject({
      code: "UPSTREAM_ERROR",
      message: "Doc returned HTTP 500",
    });
    expect(
      await run(async () => new Response(null, { status: 200 }))
    ).toMatchObject({ code: "UPSTREAM_ERROR" });
    expect(
      await run(async () => new Response("{}", { status: 200 }))
    ).toMatchObject({
      code: "UPSTREAM_ERROR",
      message: "Doc returned an unexpected content type",
    });
    expect(
      await run(async () => jsonResponse({ big: "x".repeat(100) }))
    ).toMatchObject({
      code: "UPSTREAM_ERROR",
      message: "Doc response exceeds the size cap",
    });
    expect(
      await run(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull: (controller) => controller.error(new Error("reset")),
            }),
            { headers: { "content-type": "application/json" } }
          )
      )
    ).toMatchObject({
      code: "UPSTREAM_ERROR",
      message: "Doc response could not be read",
    });
    return expect(
      await run(
        async () =>
          new Response("{", { headers: { "content-type": "application/json" } })
      )
    ).toMatchObject({
      code: "UPSTREAM_ERROR",
      message: "Doc response is not valid JSON",
    });
  });

  it("reports transport failures and timeouts as unavailable", async () => {
    expect(
      await run(async () => {
        throw new Error("socket closed");
      })
    ).toMatchObject({ code: "UNAVAILABLE", message: "Doc request failed" });
    // The ES2023 lib in this package has no Promise.withResolvers.
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("abort")))
      );
    expect(await run(hang, {}, 5)).toMatchObject({
      code: "UNAVAILABLE",
      message: "Doc request timed out",
    });
    const slowBody = async (_url: string, init: RequestInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start: (controller) =>
            init.signal?.addEventListener("abort", () =>
              controller.error(new Error("aborted"))
            ),
        }),
        { headers: { "content-type": "application/json" } }
      );
    return expect(await run(slowBody, {}, 5)).toMatchObject({
      code: "UNAVAILABLE",
      message: "Doc request timed out",
    });
  });

  return it("uses the global fetch and the default timeout", async () => {
    const globalFetch = vi.fn(async () => jsonResponse([1]));
    vi.stubGlobal("fetch", globalFetch);
    expect(await fetchBoundedJson(request)).toEqual([1]);
    return expect(globalFetch).toHaveBeenCalledTimes(1);
  });
});

describe("lens documents", () => {
  it("returns one rotation period with our names, labels and source", async () => {
    const { calls, fetch } = router(lensRoutes());
    const output = await fetchRotationMatrix(config, "3M", options(fetch));
    expect(output).toMatchObject({
      asOf: "2026-10-21",
      bars: 63,
      capLabels: { mid: "Mid" },
      period: "3M",
      receivedAt: at.toISOString(),
      source: { metadata: "Nasdaq screener" },
      universeSize: 2,
    });
    expect(output.sectors[0]).not.toHaveProperty("ignoredField");
    expect(output.ours.map((name) => name.symbol)).toEqual(["AAA", "ZZZ"]);
    expect(calls[0]?.url).toBe(`${BASE}rotation-matrix.json`);
    return expect(calls[0]?.init.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
    });
  });

  it("caches each document for 60 seconds", async () => {
    let clock = at.getTime();
    const { calls, fetch } = router(lensRoutes());
    const timed: ResearchLensOptions = { fetch, now: () => new Date(clock) };
    await fetchRotationMatrix(config, "1M", timed);
    clock += 59_000;
    const cached = await fetchRotationMatrix(config, "6M", timed);
    expect(cached.receivedAt).toBe(at.toISOString());
    expect(calls).toHaveLength(1);
    clock += 2000;
    await fetchRotationMatrix(config, "1D", timed);
    return expect(calls).toHaveLength(2);
  });

  it("reports a missing source block as null", async () => {
    const { source: _source, ...noSource } = rotationDocument();
    const { fetch } = router({
      [`${BASE}rotation-matrix.json`]: () => jsonResponse(noSource),
    });
    return expect(
      (await fetchRotationMatrix(config, "1M", options(fetch))).source
    ).toBeNull();
  });

  it("returns the deep value ranking without the peer tables", async () => {
    const { fetch } = router(lensRoutes());
    const output = await fetchDeepValue(config, options(fetch));
    expect(output.rows).toEqual([row]);
    expect(output.receivedAt).toBe(at.toISOString());
    expect(output).not.toHaveProperty("industryMedians");
    return expect(output).not.toHaveProperty("industryBySymbol");
  });

  return it("maps missing, invalid and unconfigured documents", async () => {
    const fetch = vi.fn(async () => new Response("", { status: 404 }));
    expect(
      await fetchDeepValue(config, options(fetch)).catch((error) => error)
    ).toMatchObject({
      code: "NOT_FOUND",
      message: "Deep value scorecard not yet collected",
    });
    expect(
      await fetchRotationMatrix(config, "1M", {
        fetch: async () => jsonResponse({ periods: {} }),
      }).catch((error) => error)
    ).toMatchObject({
      code: "UPSTREAM_ERROR",
      message: "Rotation matrix failed schema validation",
    });
    expect(
      await fetchRotationMatrix(config, "1M", {
        fetch: async () => jsonResponse({}, { status: 503 }),
      }).catch((error) => error)
    ).toMatchObject({ code: "UNAVAILABLE" });
    const unused = vi.fn();
    const missing = await fetchDeepValue(null, { fetch: unused }).catch(
      (error: unknown) => error
    );
    expect(missing).toBeInstanceOf(ResearchLensError);
    expect(missing).toMatchObject({ code: "NOT_CONFIGURED" });
    return expect(unused).not.toHaveBeenCalled();
  });
});

describe("on-demand TRUE SLAP score", () => {
  it("gathers Yahoo and SEC facts and scores with the stored peer median", async () => {
    const { calls, fetch } = router({ ...lensRoutes(), ...marketRoutes() });
    const output = await scoreDeepValueSymbol(config, "AAA", options(fetch));
    expect(output).toMatchObject({
      asOf: "2025-12-07",
      errors: [],
      industry: "Metal Fabrications",
      marketCap: 80e6,
      name: "Alpha Industries",
      peerMedian: { evSales: 1, n: 9 },
      price: 8,
      roles: ["requested"],
      symbol: "AAA",
    });
    expect(output.criteria["upside"]?.evidence).toContain("(n=9)");
    expect(output.criteria["longevity"]?.evidence).toBe(
      "16 years of SEC financial data (since 2010)."
    );
    const sec = calls.find((call) => call.url.includes("companyfacts"));
    expect(sec?.url).toBe(
      "https://data.sec.gov/api/xbrl/companyfacts/CIK0000001234.json"
    );
    return expect(sec?.init.headers).toMatchObject({
      "user-agent": expect.stringContaining("vertex-research"),
    });
  });

  it("scores without peers when no stored ranking is reachable", async () => {
    const { fetch } = router(marketRoutes());
    const output = await scoreDeepValueSymbol(null, "AAA", options(fetch));
    expect(output.peerMedian).toBeNull();
    expect(output.industry).toBeNull();
    return expect(output.criteria["upside"]?.evidence).toContain("Fallback");
  });

  it("maps class-share tickers for Yahoo and SEC and reuses the SEC ticker list", async () => {
    const { calls, fetch } = router(marketRoutes());
    const first = await gatherDeepValueFacts(
      "BRK.B",
      undefined,
      options(fetch)
    );
    expect(first.facts.cik).toBe(77);
    await gatherDeepValueFacts("AAA", "Banks", options(fetch));
    expect(
      calls.filter((call) => call.url.endsWith("company_tickers.json"))
    ).toHaveLength(1);
    return expect(
      calls.some((call) => call.url.includes("/chart/BRK-B?"))
    ).toBe(true);
  });

  it("records per-source failures and keeps SEC data when Yahoo has no bars", async () => {
    const { fetch } = router({
      ...marketRoutes(),
      "https://query1.finance.yahoo.com/v8/finance/chart/": () =>
        jsonResponse({ chart: { result: null } }),
    });
    const result = await gatherDeepValueFacts("AAA", undefined, options(fetch));
    expect(result.errors).toEqual(["prices: Yahoo chart has no daily bars"]);
    return expect(result.facts).toMatchObject({
      name: "ALPHA INDUSTRIES INC",
      revenue: 200e6,
    });
  });

  it("uses the SEC title when Yahoo has no name and skips a 404 companyfacts document", async () => {
    const { fetch } = router({
      ...marketRoutes(),
      "https://data.sec.gov/api/xbrl/companyfacts/": () =>
        new Response("", { status: 404 }),
      "https://query1.finance.yahoo.com/v8/finance/chart/": () =>
        jsonResponse(yahooChart(null)),
    });
    const result = await gatherDeepValueFacts("AAA", undefined, options(fetch));
    expect(result.errors).toEqual([]);
    expect(result.facts.name).toBe("ALPHA INDUSTRIES INC");
    return expect(result.facts).not.toHaveProperty("debtTagMissing");
  });

  it("records schema, HTTP and unknown failures and a ticker missing from SEC", async () => {
    const { fetch } = router({
      ...marketRoutes(),
      "https://data.sec.gov/api/xbrl/companyfacts/": () =>
        jsonResponse({}, { status: 500 }),
      "https://query1.finance.yahoo.com/v8/finance/chart/": () =>
        jsonResponse({ chart: {} }),
    });
    expect(
      (await gatherDeepValueFacts("AAA", undefined, options(fetch))).errors
    ).toEqual([
      "prices: Yahoo chart failed schema validation",
      "sec: SEC companyfacts returned HTTP 500",
    ]);
    const missing = await gatherDeepValueFacts(
      "NOPE",
      undefined,
      options(fetch)
    );
    expect(missing.errors).toHaveLength(1);
    expect(missing.facts).not.toHaveProperty("cik");
    clearResearchLensCacheForTesting();
    const empty = await gatherDeepValueFacts("AAA", undefined, {
      fetch: async (url) => {
        if (url.includes("company_tickers")) return jsonResponse(null);
        throw new Error("socket closed");
      },
      now: () => at,
    });
    expect(empty.errors).toEqual(["prices: Yahoo chart request failed"]);
    clearResearchLensCacheForTesting();
    const odd = await gatherDeepValueFacts("AAA", undefined, {
      fetch,
      now: () => {
        // A thrown non-Error value is reported generically.
        throw "clock failed";
      },
    });
    return expect(odd.errors).toEqual([
      "prices: Yahoo chart failed schema validation",
      "sec: request failed",
    ]);
  });

  it("uses the real clock by default", async () => {
    const { fetch } = router(marketRoutes());
    const result = await gatherDeepValueFacts("AAA", undefined, { fetch });
    expect(result.errors).toEqual([]);
    return expect(result.facts.yearsReporting).toBe(
      new Date().getUTCFullYear() - 2010
    );
  });

  return it("fails with NOT_FOUND when neither source answers", async () => {
    const fetch = vi.fn(async () => new Response("", { status: 404 }));
    const failure = await scoreDeepValueSymbol(
      config,
      "ZZZZ",
      options(fetch)
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ResearchLensError);
    return expect(failure).toMatchObject({
      code: "NOT_FOUND",
      message: expect.stringContaining("No price or SEC data for ZZZZ"),
    });
  });
});

describe("valuation screen", () => {
  it("screens one ticker from the same price and SEC fetch", async () => {
    const { fetch } = router(marketRoutes());
    const row = await screenValuationSymbol("AAA", options(fetch));
    expect(row).toMatchObject({
      balanceDate: "2025-12-31",
      equity: 100e6,
      errors: [],
      // No net income in the fixture: net margin unknown, so the list is unknown.
      list: "undecided",
      longTermDebt: 10e6,
      longTermDebtReported: true,
      marketCap: 80e6,
      name: "Alpha Industries",
      netIncomeTtm: null,
      nonUsdFiler: false,
      price: 8,
      priceAsOf: "2025-12-07",
      revenueTtm: 200e6,
      symbol: "AAA",
      ttmThrough: "2025-12-31",
      underFiveBillion: true,
    });
    return expect(row.rules.map((rule) => rule.status)).toEqual([
      "pass",
      "pass",
      "noData",
      "pass",
    ]);
  });

  it("drops the fundamentals of a filer that reports in another currency", async () => {
    const { fetch } = router({
      ...marketRoutes(),
      "https://data.sec.gov/api/xbrl/companyfacts/": () =>
        jsonResponse({
          facts: {
            "us-gaap": {
              Revenues: {
                units: { EUR: [fy("2025-12-31", 1), fy("2024-12-31", 1)] },
              },
              StockholdersEquity: {
                units: { USD: [{ end: "2025-12-31", val: 100e6 }] },
              },
            },
          },
        }),
    });
    const row = await screenValuationSymbol("AAA", options(fetch));
    expect(row).toMatchObject({
      equity: null,
      list: "undecided",
      nonUsdFiler: true,
      revenueTtm: null,
    });
    return expect(row.rules.every((rule) => rule.status === "noData")).toBe(
      true
    );
  });

  it("returns an all-unknown row when prices fail and SEC does not list the ticker", async () => {
    const { fetch } = router({
      "https://www.sec.gov/files/company_tickers.json": () =>
        jsonResponse({ "0": { cik_str: 1, ticker: "OTHER", title: "Other" } }),
    });
    const row = await screenValuationSymbol("ZZZ", options(fetch));
    expect(row.errors).toHaveLength(1);
    return expect(row).toMatchObject({
      list: "undecided",
      marketCap: null,
      name: null,
      price: null,
      priceAsOf: null,
      return1y: null,
    });
  });

  return it("fails with NOT_FOUND when neither source answers", async () => {
    const fetch = vi.fn(async () => new Response("", { status: 404 }));
    const failure = await screenValuationSymbol("ZZZZ", options(fetch)).catch(
      (error: unknown) => error
    );
    return expect(failure).toMatchObject({
      code: "NOT_FOUND",
      message: expect.stringContaining("No price or SEC data for ZZZZ"),
    });
  });
});

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-10-22T12:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: at,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: at,
  },
});

const clientFor = (
  requestSession: SafeAuthSession | null,
  researchLenses: DeployStatusConfig | null,
  marketHistory: DeployStatusConfig | null = null,
  semanticEvents?: SemanticEventPort,
  marketBars?: Repositories["marketBars"]
) => {
  const repositories = {
    addresses: {},
    adminUsers: {},
    dashboard: {},
    featureItems: {},
    ...(marketBars === undefined ? {} : { marketBars }),
    profiles: {},
    userPreferences: {},
  } as unknown as Repositories;
  const fetch = async (request: Request): Promise<Response> => {
    const denied = () =>
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
    const context = createApiContext(request, {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      marketHistory,
      operatorEmails: ["operator@domain.test"],
      repositories,
      requestId: "request-1",
      requireRole: async () => {
        throw denied();
      },
      requireSession: async () => {
        if (requestSession === null) throw denied();
        return requestSession;
      },
      researchLenses,
      ...(semanticEvents === undefined ? {} : { semanticEvents }),
    });
    return handleApiRequest(request, context);
  };
  return createApiClient({ baseUrl: "https://darkfactory.localhost", fetch });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: string,
  status: number,
  message: RegExp = /./u
): Promise<void> => {
  const error = await promise.then(
    () => new Error("Expected the oRPC call to fail"),
    (failure: unknown) => failure
  );
  expect(error).toBeInstanceOf(ORPCError);
  return expect(error).toMatchObject({
    code,
    message: expect.stringMatching(message),
    status,
  });
};

describe("researchLenses procedures", () => {
  it("are operator-only and never call upstream for denied callers", async () => {
    const doFetch = vi.fn(async () => jsonResponse(rotationDocument()));
    setResearchLensOptionsForTesting({ fetch: doFetch, now: () => at });
    await expectCode(
      clientFor(null, config).researchLenses.rotationMatrix({ period: "1M" }),
      "UNAUTHORIZED",
      401
    );
    await expectCode(
      clientFor(session("outsider"), config).researchLenses.deepValue({}),
      "FORBIDDEN",
      403
    );
    await expectCode(
      clientFor(session("outsider"), config).researchLenses.deepValueScore({
        symbol: "AAA",
      }),
      "FORBIDDEN",
      403
    );
    await expectCode(
      clientFor(session("outsider"), config).researchLenses.valuationScreen({
        symbol: "AAA",
      }),
      "FORBIDDEN",
      403
    );
    return expect(doFetch).not.toHaveBeenCalled();
  });

  it("return lens data to operators", async () => {
    const { fetch } = router({ ...lensRoutes(), ...marketRoutes() });
    setResearchLensOptionsForTesting(options(fetch));
    const client = clientFor(session("operator"), config);
    const matrix = await client.researchLenses.rotationMatrix({});
    expect(matrix.period).toBe("1M");
    expect(JSON.stringify(matrix)).not.toContain(TOKEN);
    expect((await client.researchLenses.deepValue({})).rows).toHaveLength(1);
    const score = await client.researchLenses.deepValueScore({
      symbol: " aaa ",
    });
    expect(score.symbol).toBe("AAA");
    const valuation = await client.researchLenses.valuationScreen({
      symbol: "aaa",
    });
    return expect(valuation).toMatchObject({
      list: "undecided",
      symbol: "AAA",
    });
  });

  it("map typed and unexpected failures", async () => {
    const client = clientFor(session("operator"), null);
    await expectCode(
      client.researchLenses.rotationMatrix({ period: "1D" }),
      "NOT_CONFIGURED",
      503
    );
    await expectCode(
      client.researchLenses.deepValue({}),
      "NOT_CONFIGURED",
      503
    );
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 404 }),
      now: () => at,
    });
    await expectCode(
      client.researchLenses.deepValueScore({ symbol: "ZZZZ" }),
      "NOT_FOUND",
      404
    );
    await expectCode(
      client.researchLenses.deepValueScore({ symbol: "not a ticker" }),
      "BAD_REQUEST",
      400
    );
    await expectCode(
      client.researchLenses.valuationScreen({ symbol: "ZZZZ" }),
      "NOT_FOUND",
      404
    );
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 404 }),
      now: () => {
        throw new Error("clock failed");
      },
    });
    const configured = clientFor(session("operator"), config);
    await expectCode(
      configured.researchLenses.rotationMatrix({ period: "1M" }),
      "UPSTREAM_ERROR",
      502
    );
    // A gateway error names the source, the time and the next step.
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 503 }),
      now: () => at,
    });
    await expectCode(
      configured.researchLenses.deepValue({}),
      "UNAVAILABLE",
      503,
      /returned HTTP 503 at \d\d:\d\d UTC\. Nothing was changed\. Try again\.$/u
    );
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 404 }),
      now: () => {
        throw new Error("clock failed");
      },
    });
    return await expectCode(
      configured.researchLenses.deepValue({}),
      "UPSTREAM_ERROR",
      502
    );
  });

  it("report unexpected and gateway failures with request context", async () => {
    const events: SemanticEvent[] = [];
    const sink: SemanticEventPort = {
      emit: async (event) => {
        events.push(event);
        return {
          analytics: "skipped",
          span: "skipped",
          structuredEvent: "emitted",
        };
      },
    };
    const client = clientFor(session("operator"), config, null, sink);
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 404 }),
      now: () => {
        throw new Error("clock failed");
      },
    });
    await expectCode(
      client.researchLenses.deepValue({}),
      "UPSTREAM_ERROR",
      502
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      correlation: {
        procedure: "researchLenses.deepValue",
        requestId: "request-1",
      },
      errorCategory: "unexpected",
      name: "vertex.researchLenses.deepValue",
      outcome: "failure",
    });
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 503 }),
      now: () => at,
    });
    await expectCode(
      client.researchLenses.rotationMatrix({ period: "1M" }),
      "UNAVAILABLE",
      503
    );
    expect(events[1]).toMatchObject({
      correlation: { procedure: "researchLenses.rotationMatrix" },
      errorCategory: "source-down",
    });
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 404 }),
      now: () => at,
    });
    await expectCode(
      client.researchLenses.deepValueScore({ symbol: "ZZZZ" }),
      "NOT_FOUND",
      404
    );
    // A typed answer such as NOT_FOUND is not a failure to report.
    expect(events).toHaveLength(2);
    // A bad upstream answer (HTTP 500) is a 502 and is reported.
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 500 }),
      now: () => at,
    });
    await expectCode(
      client.researchLenses.deepValue({}),
      "UPSTREAM_ERROR",
      502
    );
    expect(events[2]).toMatchObject({
      correlation: { procedure: "researchLenses.deepValue" },
      errorCategory: "upstream",
    });
    // A broken sink never changes the answer the caller gets.
    const broken: SemanticEventPort = {
      emit: async () => {
        throw new Error("sink down");
      },
    };
    setResearchLensOptionsForTesting({
      fetch: async () => new Response("", { status: 503 }),
      now: () => at,
    });
    return await expectCode(
      clientFor(
        session("operator"),
        config,
        null,
        broken
      ).researchLenses.deepValue({}),
      "UNAVAILABLE",
      503
    );
  });

  return it("are not reachable with agent API keys or MCP tools", () => {
    expect(AGENT_API_KEY_PROCEDURE_ROOTS).not.toContain("researchLenses");
    return expect(
      MCP_TOOLS.some((tool) => tool.procedure.startsWith("researchLenses"))
    ).toBe(false);
  });
});

describe("deep value prices from IBKR history", () => {
  const DAY_MS = 86_400_000;
  const days = (from: number, count: number, close: number, shares = 1000) =>
    Array.from({ length: count }, (_, index) =>
      historyBar((from + index * DAY_MS) / 1000, close + index / 100, shares)
    );
  const historyRoute =
    (answer: (url: string) => Response): Route =>
    (url) =>
      answer(url);
  const yahooCalls = (calls: readonly { url: string }[]) =>
    calls.filter((call) => onHost(call.url, "finance.yahoo.com"));

  afterEach(() => {
    resetIbkrPacing();
  });

  it("reads one year of IBKR ADJUSTED_LAST bars without a Yahoo request", async () => {
    const { calls, fetch } = router({
      ...marketRoutes(),
      ...lensRoutes(),
      [HISTORY_CONFIG.url]: historyRoute((url) =>
        historyResponse(url, days(Date.UTC(2025, 9, 21), 366, 8), {
          longName: "Alpha Industries Inc",
        })
      ),
    });
    const result = await gatherDeepValueFacts("AAA", undefined, {
      ...options(fetch),
      marketHistory: HISTORY_CONFIG,
    });
    expect(result.errors).toEqual([]);
    expect(yahooCalls(calls)).toEqual([]);
    const history = calls.find((call) =>
      call.url.startsWith(HISTORY_CONFIG.url)
    );
    expect(history?.url).toContain("whatToShow=ADJUSTED_LAST");
    expect(history?.url).toContain("duration=1+Y");
    expect(result.facts).toMatchObject({
      asOf: "2026-10-21",
      // 1000 shares a day as sent (bars v2, no x100).
      avgVolume: 1000,
      // Never IBKR's contract name: with no Yahoo name for the symbol yet, the SEC title.
      name: "ALPHA INDUSTRIES INC",
      price: 11.65,
    });
    // After a Yahoo read, IBKR reads keep that Yahoo name.
    await gatherDeepValueFacts("AAA", undefined, options(fetch));
    resetIbkrPacing();
    const again = await gatherDeepValueFacts("AAA", undefined, {
      ...options(fetch),
      marketHistory: HISTORY_CONFIG,
    });
    expect(again.facts.name).toBe("Alpha Industries");
    // The procedure passes context.marketHistory.
    setResearchLensOptionsForTesting(options(fetch));
    const score = await clientFor(
      session("operator"),
      config,
      HISTORY_CONFIG
    ).researchLenses.deepValueScore({ symbol: "AAA" });
    expect(score.symbol).toBe("AAA");
    expect(yahooCalls(calls)).toHaveLength(1);
  });

  it("uses the real clock and global fetch by default", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 }))
    );
    const result = await gatherDeepValueFacts("AAA", undefined, {
      marketHistory: HISTORY_CONFIG,
    });
    expect(result.errors).toHaveLength(2);
  });

  it("reads Yahoo when IBKR fails", async () => {
    const { calls, fetch } = router({
      ...marketRoutes(),
      [HISTORY_CONFIG.url]: historyRoute(() =>
        jsonResponse({ error: "down" }, { status: 503 })
      ),
    });
    const result = await gatherDeepValueFacts("AAA", undefined, {
      ...options(fetch),
      marketHistory: HISTORY_CONFIG,
    });
    expect(yahooCalls(calls)).toHaveLength(1);
    expect(result.facts).toMatchObject({
      avgVolume: 500_000,
      name: "Alpha Industries",
    });
  });

  it("fills the days before IBKR's late first bar from Yahoo; the volume steps at the seam", async () => {
    // Yahoo: 39 days at 10 through 2026-10-11, 1000 shares a day.
    const first = Date.UTC(2026, 8, 2) / 1000;
    const { calls, fetch } = router({
      ...marketRoutes(),
      "https://query1.finance.yahoo.com/v8/finance/chart/": () =>
        jsonResponse({
          chart: {
            result: [
              {
                indicators: {
                  quote: [
                    {
                      // The first row has no close and is dropped.
                      close: Array.from({ length: 40 }, (_, index) =>
                        index === 0 ? null : 10
                      ),
                      volume: Array.from({ length: 40 }, () => 1000),
                    },
                  ],
                },
                meta: { longName: "Alpha Industries" },
                timestamp: Array.from(
                  { length: 40 },
                  (_, index) => first + 52_200 + index * 86_400
                ),
              },
            ],
          },
        }),
      // IBKR: 10 days at 20 from 2026-10-12, 400 shares a day (IBKR's own count, lower than Yahoo's
      // consolidated tape), no long name.
      [HISTORY_CONFIG.url]: historyRoute((url) =>
        historyResponse(url, days(Date.UTC(2026, 9, 12), 10, 20, 400))
      ),
    });
    const result = await gatherDeepValueFacts("AAA", undefined, {
      ...options(fetch),
      marketHistory: HISTORY_CONFIG,
    });
    expect(yahooCalls(calls)).toHaveLength(1);
    expect(result.facts).toMatchObject({
      asOf: "2026-10-21",
      // Last 30 days: 20 Yahoo days at 1000 and 10 IBKR days at 400 shares.
      avgVolume: 800,
      high52: 20.09,
      low52: 10,
      name: "Alpha Industries",
      price: 20.09,
    });
  });
});

describe("researchLenses.week52Screen", () => {
  it("returns NOT_CONFIGURED when marketBars repository is missing", async () => {
    await expectCode(
      clientFor(session("operator"), null).researchLenses.week52Screen({}),
      "NOT_CONFIGURED",
      503,
      /Market bars repository not configured/u
    );
  });

  it("screens stored 1d Postgres stats with filters, sorting, and error mapping", async () => {
    const trailingWindowStats = vi.fn(async () => [
      {
        asOfT: Date.UTC(2026, 11, 10),
        avgVolume20: 1_500_000,
        barCount: 252,
        close: 190,
        high52: 200,
        latestVolume: 2_000_000,
        low52: 100,
        symbol: "NVDA",
      },
      {
        asOfT: Date.UTC(2026, 11, 9),
        avgVolume20: 800_000,
        barCount: 252,
        close: 175,
        high52: 200,
        latestVolume: 900_000,
        low52: 100,
        symbol: "AMD",
      },
      {
        asOfT: Date.UTC(2026, 11, 10),
        avgVolume20: 100_000,
        barCount: 10,
        close: 190,
        high52: 200,
        latestVolume: 100_000,
        low52: 100,
        symbol: "SHORT",
      },
    ]);
    const marketBars = {
      trailingWindowStats,
    } as unknown as Repositories["marketBars"];
    const client = clientFor(
      session("operator"),
      null,
      null,
      undefined,
      marketBars
    );

    const defaulted = await client.researchLenses.week52Screen({});
    expect(trailingWindowStats).toHaveBeenCalledWith("1d", 252, 20);
    expect(defaulted.universeSize).toBe(3);
    expect(defaulted.skippedShortSeries).toBe(1);
    expect(defaulted.matchedCount).toBe(2);
    expect(defaulted.asOf).toBe("2026-12-10");
    expect(defaulted.rows.map((row) => row.symbol)).toEqual(["NVDA", "AMD"]);

    const filtered = await client.researchLenses.week52Screen({
      limit: 10,
      maxPctBelowHigh: 6,
      minPctAboveLow: 80,
      sortBy: "pctBelowHigh",
    });
    expect(filtered.maxPctBelowHigh).toBe(6);
    expect(filtered.rows.map((row) => row.symbol)).toEqual(["NVDA"]);

    const failing = clientFor(session("operator"), null, null, undefined, {
      trailingWindowStats: async () => {
        throw new Error("db down");
      },
    } as unknown as Repositories["marketBars"]);
    await expectCode(
      failing.researchLenses.week52Screen({}),
      "UPSTREAM_ERROR",
      502,
      /52-week proximity screen failed/u
    );
  });
});
