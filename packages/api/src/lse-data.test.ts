import {
  type AgentApiKeyService,
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type { Repositories } from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import { createApiContext } from "./server/context.ts";
import {
  AGENT_API_KEY_PROCEDURE_ROOTS,
  handleApiRequest,
} from "./server/handler.ts";
import { clearLseDataClientsForTesting } from "./server/lse-data-client.ts";
import type {
  LseDataConfig,
  LseDataPort,
  LseDataResult,
  LseQueryParams,
} from "./server/lse-data-port.ts";

const at = new Date("2026-12-06T12:00:00.000Z");

const makeSession = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-12-09T12:00:00.000Z"),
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

type FakePortOptions = Readonly<{
  getJson?: (
    path: string,
    params?: LseQueryParams
  ) => Promise<LseDataResult<unknown>>;
  getCsv?: (
    path: string,
    params?: LseQueryParams
  ) => Promise<LseDataResult<string>>;
}>;

const makePort = (opts: FakePortOptions = {}): LseDataPort => ({
  cooldownSeconds: () => 0,
  getCsv: async (path, params) =>
    opts.getCsv
      ? opts.getCsv(path, params)
      : { cached: false, data: "date,open,high,low,close,volume\n", ok: true },
  getJson: async (path, params) =>
    opts.getJson
      ? opts.getJson(path, params)
      : { cached: false, data: {}, ok: true },
});

const clientFor = (options: {
  session?: SafeAuthSession | null;
  lseData?: LseDataConfig | null;
  lseDataPort?: LseDataPort | null;
  agentKeyAccess?: "read" | "write";
}) => {
  const fetch = async (request: Request): Promise<Response> => {
    const req =
      options.agentKeyAccess === undefined
        ? request
        : new Request(request, {
            headers: {
              ...Object.fromEntries(request.headers.entries()),
              "x-api-key": "test-read-key",
            },
          });
    const denied = () =>
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
    const context = createApiContext(req, {
      ...(options.agentKeyAccess === undefined
        ? {}
        : {
            agentApiKeys: {
              authenticate: async () => ({
                access: options.agentKeyAccess ?? "read",
                apiKeyId: "key-1",
                email: "operator@domain.test",
                emailVerified: true,
                role: "member" as const,
                status: "active" as const,
                userId: "operator",
              }),
              create: async () => {
                throw new Error("unused");
              },
              list: async () => [],
              revoke: async () => false,
            } satisfies AgentApiKeyService,
          }),
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      lseData: options.lseData ?? null,
      lseDataPort: options.lseDataPort ?? null,
      operatorEmails: ["operator@domain.test"],
      repositories: {} as unknown as Repositories,
      requestId: "req-lse-1",
      requireRole: async () => {
        throw denied();
      },
      requireSession: async () => {
        if (!options.session) throw denied();
        return options.session;
      },
    });
    return handleApiRequest(req, context);
  };
  return createApiClient({ baseUrl: "https://darkfactory.localhost", fetch });
};

const expectOrpcError = async (
  promise: Promise<unknown>,
  code: string,
  messagePattern: RegExp = /.*/u
) => {
  try {
    await promise;
    throw new Error(`Expected ORPCError ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    if (error instanceof ORPCError) {
      expect(error.code).toBe(code);
      expect(error.message).toMatch(messagePattern);
    }
  }
};

const sampleOhlcvCsv = (bars = 25): string => {
  const lines = ["timestamp,open,high,low,close,volume"];
  for (let i = 0; i < bars; i += 1) {
    const day = String(i + 1).padStart(2, "0");
    // Rising then falling price wave to trigger SMA cross / RSI trades cleanly
    const base = 100 + Math.sin(i / 3) * 15 + i * 0.5;
    const o = Number(base.toFixed(2));
    const c = Number((base + 1).toFixed(2));
    const h = Number((Math.max(o, c) + 2).toFixed(2));
    const l = Number((Math.min(o, c) - 2).toFixed(2));
    lines.push(`2026-10-${day},${o},${h},${l},${c},${1000 + i * 10}`);
  }
  return lines.join("\n");
};

describe("lseData oRPC procedures", () => {
  const operator = makeSession("operator");

  it("exposes lseData in OpenAPI and AGENT_API_KEY_PROCEDURE_ROOTS, and enforces operator access", async () => {
    expect(AGENT_API_KEY_PROCEDURE_ROOTS).toContain("lseData");
    const doc = await buildOpenApiDocument();
    const paths = Object.keys(doc.paths ?? {});
    expect(paths).toContain("/lse-data/status");
    expect(paths).toContain("/lse-data/backtest");
    expect(paths).toContain("/lse-data/dataset");
    expect(paths).toContain("/lse-data/factor-model");

    // Unauthenticated rejected with UNAUTHORIZED
    const anon = clientFor({ session: null });
    await expectOrpcError(anon.lseData.status({}), "UNAUTHORIZED");

    // Non-operator rejected with FORBIDDEN
    const outsider = clientFor({ session: makeSession("outsider") });
    await expectOrpcError(outsider.lseData.status({}), "FORBIDDEN");

    // Read-only agent API key succeeds on both GET status and stateless POST factorModel
    const readAgent = clientFor({ agentKeyAccess: "read" });
    const status = await readAgent.lseData.status({});
    expect(status.configured).toBe(false);
    const fm = await readAgent.lseData.factorModel({
      factors: [
        { correlation: 0, name: "Value", premium: 3, tilt: 0.5, vol: 8 },
      ],
      marketReturn: 8,
      marketVol: 15,
      riskFreeRate: 3,
    });
    expect(fm.portfolioReturn).toBe(9.5);
  });

  it("reports unconfigured status cleanly, probes /v3/health + /v3/usage, and throws NOT_CONFIGURED on data endpoints", async () => {
    const unconfigured = clientFor({ session: operator });
    expect(await unconfigured.lseData.status({})).toEqual({
      baseUrl: "https://download.londonstrategicedge.com",
      configured: false,
      researchOnly: true,
      upstreamMessage: null,
      upstreamOk: null,
      usage: null,
    });
    await expectOrpcError(unconfigured.lseData.markets({}), "NOT_CONFIGURED");

    // Configured without probe (via real config path)
    clearLseDataClientsForTesting();
    const configured = clientFor({
      lseData: {
        apiKey: "test-config-key",
        baseUrl: "https://download.londonstrategicedge.com",
      },
      session: operator,
    });
    expect(await configured.lseData.status({ probe: false })).toEqual({
      baseUrl: "https://download.londonstrategicedge.com",
      configured: true,
      researchOnly: true,
      upstreamMessage: null,
      upstreamOk: null,
      usage: null,
    });

    // Probe healthy + usage
    const probed = clientFor({
      lseDataPort: makePort({
        getJson: async (path) => {
          if (path === "/v3/health") {
            return { cached: false, data: { ok: true }, ok: true };
          }
          return {
            cached: false,
            data: {
              calls_per_minute: 60,
              data_history: { first: "2016-12-06" },
              plan: "free",
              rows: {
                per_day: 12_500_000,
                per_export: 2_500_000,
                used_today: 10,
              },
            },
            ok: true,
          };
        },
      }),
      session: operator,
    });
    expect(await probed.lseData.status({ probe: true })).toEqual({
      baseUrl: "https://download.londonstrategicedge.com",
      configured: true,
      researchOnly: true,
      upstreamMessage: null,
      upstreamOk: true,
      usage: {
        callsPerMinute: 60,
        historyFirst: "2016-12-06",
        plan: "free",
        rowsPerDay: 12_500_000,
        rowsPerExport: 2_500_000,
        rowsUsedToday: 10,
      },
    });

    // Probe health failed
    const healthFail = clientFor({
      lseDataPort: makePort({
        getJson: async () => ({
          code: "key-unknown",
          kind: "auth_failed",
          message: "LSE Data 3.0 HTTP 401 (key-unknown)",
          ok: false,
          retryAfterSeconds: 300,
          status: 401,
        }),
      }),
      session: operator,
    });
    expect(await healthFail.lseData.status({ probe: true })).toMatchObject({
      configured: true,
      upstreamMessage: "LSE Data 3.0 HTTP 401 (key-unknown)",
      upstreamOk: false,
      usage: null,
    });

    // Probe health ok (non-boolean payload) + usage failure + non-object usage
    const usageFail = clientFor({
      lseDataPort: makePort({
        getJson: async (path) =>
          path === "/v3/health"
            ? { cached: false, data: "ok", ok: true }
            : {
                code: "calls-exhausted",
                kind: "rate_limited",
                message: "rate limited",
                ok: false,
                retryAfterSeconds: 10,
                status: 429,
              },
      }),
      session: operator,
    });
    expect(await usageFail.lseData.status({ probe: true })).toMatchObject({
      upstreamMessage: "rate limited",
      upstreamOk: true,
      usage: null,
    });

    const usageNonObj = clientFor({
      lseDataPort: makePort({
        getJson: async (path) =>
          path === "/v3/health"
            ? { cached: false, data: { ok: true }, ok: true }
            : { cached: false, data: "weird", ok: true },
      }),
      session: operator,
    });
    expect(
      (await usageNonObj.lseData.status({ probe: true })).usage
    ).toBeNull();
  });

  it("handles markets, pairs, overview, factors, preview, and estimate procedures across response variants", async () => {
    const client = clientFor({
      lseDataPort: makePort({
        getJson: async (path) => {
          switch (path) {
            case "/v3/markets":
              return {
                cached: false,
                data: {
                  markets: [
                    {
                      allowed: true,
                      code: "US",
                      folder: "us_stocks",
                      name: "US Stocks",
                      pairs: 12_000,
                      time_zone: "America/New_York",
                    },
                    { folder: "crypto" },
                    {},
                  ],
                },
                ok: true,
              };
            case "/v3/pairs":
              return {
                cached: false,
                data: {
                  has_more: true,
                  next_cursor: "cur-2",
                  pairs: [
                    {
                      currency: "USD",
                      display_name: "Apple Inc.",
                      exchange: "NASDAQ",
                      market: "us_stocks",
                      pair_id: 101,
                      symbol: "AAPL",
                    },
                    {},
                  ],
                  total: 1,
                },
                ok: true,
              };
            case "/v3/overview":
              return {
                cached: false,
                data: {
                  first: "2016-01-01",
                  last: "2026-12-05",
                  market: "us_stocks",
                  nested: { info: "ok" },
                  pair_id: 101,
                  rows: 2500,
                  symbol: "AAPL",
                },
                ok: true,
              };
            case "/v3/factors":
              return {
                cached: false,
                data: {
                  dividends: [{ amount: 0.25, ex_date: "2026-08-01" }],
                  market: "us_stocks",
                  splits: [{ date: "2020-08-31", ratio: 4 }],
                  symbol: "AAPL",
                },
                ok: true,
              };
            case "/v3/preview":
              return {
                cached: false,
                data: {
                  columns: ["timestamp", "close"],
                  rows: [{ close: 210.5, timestamp: "2026-12-05" }],
                },
                ok: true,
              };
            case "/v3/estimate":
              return {
                cached: false,
                data: {
                  estimated_bytes: 12_345,
                  filename: "AAPL_1d.csv",
                  measured_rows: 252,
                  mode: "stream",
                  rows: 252,
                },
                ok: true,
              };
            default:
              return { cached: false, data: {}, ok: true };
          }
        },
      }),
      session: operator,
    });

    const mkts = await client.lseData.markets({});
    expect(mkts.markets).toHaveLength(3);
    expect(mkts.markets[0]?.folder).toBe("us_stocks");
    expect(mkts.markets[2]?.folder).toBe("not_reported");

    const pairs = await client.lseData.pairs({
      market: "us_stocks",
      q: "aapl",
    });
    expect(pairs.hasMore).toBe(true);
    expect(pairs.nextCursor).toBe("cur-2");
    expect(pairs.pairs[0]?.symbol).toBe("AAPL");
    expect(pairs.pairs[1]?.symbol).toBe("NOT_REPORTED");

    const ov = await client.lseData.overview({
      market: "us_stocks",
      symbol: "AAPL",
    });
    expect(ov.rowCount).toBe(2500);
    expect(ov.fields["nested"]).toBe('{"info":"ok"}');

    const fac = await client.lseData.factors({
      market: "us_stocks",
      symbol: "AAPL",
    });
    expect(fac.splits).toHaveLength(1);
    expect(fac.dividends).toHaveLength(1);

    const prev = await client.lseData.preview({
      adjusted: false,
      market: "us_stocks",
      symbol: "AAPL",
    });
    expect(prev.columns).toEqual(["timestamp", "close"]);
    expect(prev.rows).toHaveLength(1);

    const est = await client.lseData.estimate({
      adjusted: false,
      from: "2026-01-01",
      market: "us_stocks",
      symbol: "AAPL",
      to: "2026-10-01",
    });
    expect(est.estimatedBytes).toBe(12_345);
    expect(est.rows).toBe(252);

    // Array / fallback shapes for markets, pairs (underlyings), overview, preview, estimate
    const fallbackClient = clientFor({
      lseDataPort: makePort({
        getJson: async (path) => {
          if (path === "/v3/markets") {
            return { cached: false, data: [{ folder: "forex" }], ok: true };
          }
          if (path === "/v3/pairs") {
            return {
              cached: false,
              data: { underlyings: [{ id: "SP500" }] },
              ok: true,
            };
          }
          if (path === "/v3/preview") {
            return {
              cached: false,
              data: { rows: [{ a: 1, b: true, c: null, d: Number.NaN }] },
              ok: true,
            };
          }
          return { cached: false, data: null, ok: true };
        },
      }),
      session: operator,
    });
    expect((await fallbackClient.lseData.markets({})).markets[0]?.folder).toBe(
      "forex"
    );
    expect(
      (
        await fallbackClient.lseData.pairs({
          groupBy: "underlying",
          market: "cme",
        })
      ).pairs[0]?.symbol
    ).toBe("SP500");
    expect(
      (
        await fallbackClient.lseData.overview({
          market: "us_stocks",
          pairId: 7,
        })
      ).pairId
    ).toBe(7);
    expect(
      (await fallbackClient.lseData.factors({ market: "us_stocks", pairId: 7 }))
        .symbol
    ).toBeNull();
    expect(
      (await fallbackClient.lseData.preview({ market: "us_stocks" })).columns
    ).toEqual(["a", "b", "c", "d"]);
    expect(
      (
        await fallbackClient.lseData.estimate({
          from: "2026-01-01",
          market: "us_stocks",
          pairId: 7,
          to: "2026-02-01",
        })
      ).rows
    ).toBeNull();

    // Non-array/non-object markets & pairs return empty lists
    const emptyClient = clientFor({
      lseDataPort: makePort({
        getJson: async () => ({ cached: false, data: "bad", ok: true }),
      }),
      session: operator,
    });
    expect((await emptyClient.lseData.markets({})).markets).toEqual([]);
    expect((await emptyClient.lseData.pairs({})).pairs).toEqual([]);
  });

  it("handles candles, dataset builder, optionsChain, optionsFlow, macro, and reference procedures", async () => {
    const client = clientFor({
      lseDataPort: makePort({
        getCsv: async (path) => {
          if (path === "/v3/export") {
            return { cached: false, data: sampleOhlcvCsv(5), ok: true };
          }
          if (path === "/v3/dataset/export") {
            return {
              cached: false,
              data: "timestamp,close,rsi_14,comp_corr\n2026-10-01,100,55,0.8\n2026-10-02,102,60,0.82\n",
              ok: true,
            };
          }
          return {
            cached: false,
            data: "symbol,pe_ratio,market_cap\nAAPL,30.5,3200000000000\n",
            ok: true,
          };
        },
        getJson: async (path) => {
          if (path === "/v3/options/chain") {
            return {
              cached: false,
              data: {
                contracts: [{ contract: "AAPL261218C00200000" }],
                total: 1,
              },
              ok: true,
            };
          }
          if (path === "/v3/options/flow") {
            return {
              cached: false,
              data: {
                flows: [{ premium: 250_000, underlying: "AAPL" }],
                total: 1,
              },
              ok: true,
            };
          }
          if (path === "/v3/macro/series") {
            return {
              cached: false,
              data: {
                rows: [
                  { date: "2026-09-01", value: 3.1 },
                  { date: "2026-10-01", value: 3.0 },
                ],
              },
              ok: true,
            };
          }
          if (path === "/v3/macro") {
            return {
              cached: false,
              data: { series: [{ code: "US.core_inflation_rate" }] },
              ok: true,
            };
          }
          if (path === "/v3/reference/preview") {
            return {
              cached: false,
              data: {
                columns: ["symbol", "ceo"],
                rows: [{ ceo: "Tim Cook", symbol: "AAPL" }],
              },
              ok: true,
            };
          }
          return {
            cached: false,
            data: { datasets: [{ dataset: "company_profiles", rows: 5000 }] },
            ok: true,
          };
        },
      }),
      session: operator,
    });

    const candles = await client.lseData.candles({
      adjusted: false,
      from: "2026-10-01",
      limit: 3,
      market: "us_stocks",
      symbol: "AAPL",
      to: "2026-10-05",
    });
    expect(candles.barCount).toBe(3);
    expect(candles.truncated).toBe(true);

    const ds = await client.lseData.dataset({
      adjusted: false,
      companion: {
        corrWindow: 20,
        features: ["close", "corr"],
        market: "us_stocks",
        symbol: "MSFT",
      },
      from: "2026-10-01",
      indicators: ["rsi:14"],
      market: "us_stocks",
      session: {
        daysOfWeek: ["monday", "tuesday"],
        hourEnd: 16,
        hourStart: 9,
        timezone: "America/New_York",
      },
      symbol: "AAPL",
      to: "2026-10-05",
    });
    expect(ds.columns).toEqual(["timestamp", "close", "rsi_14", "comp_corr"]);
    expect(ds.rowCount).toBe(2);

    const chain = await client.lseData.optionsChain({ underlying: "AAPL" });
    expect(chain.contracts).toHaveLength(1);
    expect(chain.total).toBe(1);

    const flow = await client.lseData.optionsFlow({ minPremium: 100_000 });
    expect(flow.prints).toHaveLength(1);

    const macroCat = await client.lseData.macro({
      mode: "catalogue",
      q: "cpi",
    });
    expect(macroCat.rows).toHaveLength(1);

    const macroSeries = await client.lseData.macro({
      code: "US.core_inflation_rate",
      kind: "observation",
      limit: 1,
      mode: "series",
    });
    expect(macroSeries.rowCount).toBe(1);
    expect(macroSeries.truncated).toBe(true);

    const refCat = await client.lseData.reference({ mode: "catalogue" });
    expect(refCat.rows).toHaveLength(1);

    const refPrev = await client.lseData.reference({
      dataset: "company_profiles",
      mode: "preview",
      symbol: "AAPL",
    });
    expect(refPrev.rows).toHaveLength(1);

    const refRows = await client.lseData.reference({
      dataset: "stock_screener",
      mode: "rows",
    });
    expect(refRows.rows[0]).toEqual({
      market_cap: 3_200_000_000_000,
      pe_ratio: 30.5,
      symbol: "AAPL",
    });

    // Edge variants: empty/alternate keys, wide objects (>64 keys), long strings (>1024 chars), non-object items
    const wideObj: Record<string, unknown> = {
      "": "skip-empty-key",
      ["k".repeat(65)]: "skip-long-key",
      bigObj: { data: "w".repeat(1200) },
      bigStr: "z".repeat(1200),
    };
    for (let i = 0; i < 70; i += 1) wideObj[`f${i}`] = i;

    const variantClient = clientFor({
      lseDataPort: makePort({
        getJson: async (path) => {
          if (path === "/v3/macro") {
            return { cached: false, data: [wideObj, "non-object"], ok: true };
          }
          if (path === "/v3/macro/series") {
            return { cached: false, data: null, ok: true };
          }
          if (path === "/v3/options/chain" || path === "/v3/options/flow") {
            return { cached: false, data: null, ok: true };
          }
          if (path === "/v3/reference/preview") {
            return { cached: false, data: null, ok: true };
          }
          return { cached: false, data: null, ok: true };
        },
      }),
      session: operator,
    });
    const wideMacro = await variantClient.lseData.macro({ mode: "catalogue" });
    expect(Object.keys(wideMacro.rows[0] ?? {}).length).toBe(64);
    expect(wideMacro.rows[1]).toEqual({});
    expect(
      (
        await variantClient.lseData.macro({
          code: "US10Y",
          kind: "yield",
          mode: "series",
        })
      ).rows
    ).toEqual([]);
    expect(
      (await variantClient.lseData.optionsChain({ underlying: "AAPL" }))
        .contracts
    ).toEqual([]);
    expect((await variantClient.lseData.optionsFlow({})).prints).toEqual([]);
    expect(
      (
        await variantClient.lseData.reference({
          dataset: "company_profiles",
          mode: "preview",
        })
      ).rows
    ).toEqual([]);
    expect(
      (await variantClient.lseData.reference({ mode: "catalogue" })).rows
    ).toEqual([]);
    // Cover null overview/preview bodies and macro `{ items }` + `{}` fallbacks
    expect(
      (
        await variantClient.lseData.overview({
          market: "us_stocks",
          symbol: "AAPL",
        })
      ).pairId
    ).toBeNull();
    // Negative sentinels (-1) and unsafe integers (1e25) coerce to null instead of HTTP 500
    const sentinelClient = clientFor({
      lseDataPort: makePort({
        getJson: async () => ({
          cached: false,
          data: {
            estimated_bytes: -1,
            measured_rows: 1e25,
            rows: -5,
          },
          ok: true,
        }),
      }),
      session: operator,
    });
    expect(
      await sentinelClient.lseData.estimate({
        from: "2026-01-01",
        market: "us_stocks",
        symbol: "AAPL",
        to: "2026-02-01",
      })
    ).toMatchObject({
      estimatedBytes: null,
      measuredRows: null,
      rows: null,
    });
    expect(
      (await variantClient.lseData.preview({ market: "us_stocks" })).rows
    ).toEqual([]);
    const emptyColsClient = clientFor({
      lseDataPort: makePort({
        getJson: async () => ({
          cached: false,
          data: { columns: [], rows: [{ symbol: "AAPL" }] },
          ok: true,
        }),
      }),
      session: operator,
    });
    expect(
      (await emptyColsClient.lseData.preview({ market: "us_stocks" })).columns
    ).toEqual(["symbol"]);
    const macroItemsClient = clientFor({
      lseDataPort: makePort({
        getJson: async (_path, params) =>
          params?.["q"] === "items"
            ? { cached: false, data: { items: [{ code: "UK.cpi" }] }, ok: true }
            : { cached: false, data: {}, ok: true },
      }),
      session: operator,
    });
    expect(
      (await macroItemsClient.lseData.macro({ mode: "catalogue", q: "items" }))
        .rows
    ).toEqual([{ code: "UK.cpi" }]);
    expect(
      (await macroItemsClient.lseData.macro({ mode: "catalogue", q: "empty" }))
        .rows
    ).toEqual([]);
  });

  it("runs stateless lseData.backtest over LSE CSV candles and maps invalid CSV / input errors cleanly", async () => {
    const client = clientFor({
      lseDataPort: makePort({
        getCsv: async () => ({
          cached: false,
          data: sampleOhlcvCsv(25),
          ok: true,
        }),
      }),
      session: operator,
    });

    const bt = await client.lseData.backtest({
      adjusted: false,
      costBps: 5,
      from: "2026-10-01",
      market: "us_stocks",
      rule: { fast: 3, kind: "smaCross", slow: 6 },
      stopLossPct: 5,
      symbol: "AAPL",
      takeProfitPct: 10,
      timeframe: "1d",
      to: "2026-10-25",
    });
    expect(bt.barCount).toBe(25);
    expect(bt.equity.length).toBe(25);
    expect(bt.researchOnly).toBe(true);
    expect(bt.stats.bars).toBe(25);

    // InstantBacktestInputError -> BAD_REQUEST (slow window > bars)
    await expectOrpcError(
      client.lseData.backtest({
        from: "2026-10-01",
        market: "us_stocks",
        rule: { fast: 10, kind: "smaCross", slow: 100 },
        symbol: "AAPL",
        to: "2026-10-25",
      }),
      "BAD_REQUEST"
    );

    // Too few bars (< 2) -> BAD_REQUEST
    const oneBar = clientFor({
      lseDataPort: makePort({
        getCsv: async () => ({
          cached: false,
          data: "timestamp,open,high,low,close\n2026-10-01,100,101,99,100\n",
          ok: true,
        }),
      }),
      session: operator,
    });
    await expectOrpcError(
      oneBar.lseData.backtest({
        from: "2026-10-01",
        market: "us_stocks",
        rule: { fast: 2, kind: "smaCross", slow: 3 },
        symbol: "AAPL",
        to: "2026-10-01",
      }),
      "BAD_REQUEST",
      /At least 2 OHLCV bars/u
    );

    // Malformed CSV -> BAD_GATEWAY across candles, dataset, reference rows, and backtest
    const badCsv = clientFor({
      lseDataPort: makePort({
        getCsv: async () => ({
          cached: false,
          data: 'a,b\n"unclosed',
          ok: true,
        }),
      }),
      session: operator,
    });
    await expectOrpcError(
      badCsv.lseData.candles({
        from: "2026-10-01",
        market: "us_stocks",
        symbol: "AAPL",
        to: "2026-10-05",
      }),
      "BAD_GATEWAY"
    );
    await expectOrpcError(
      badCsv.lseData.dataset({
        from: "2026-10-01",
        market: "us_stocks",
        symbol: "AAPL",
        to: "2026-10-05",
      }),
      "BAD_GATEWAY"
    );
    await expectOrpcError(
      badCsv.lseData.reference({
        dataset: "stock_screener",
        mode: "rows",
      }),
      "BAD_GATEWAY"
    );
    await expectOrpcError(
      badCsv.lseData.backtest({
        from: "2026-10-01",
        market: "us_stocks",
        rule: { fast: 2, kind: "smaCross", slow: 3 },
        symbol: "AAPL",
        to: "2026-10-05",
      }),
      "BAD_GATEWAY"
    );
  });

  it("maps every LseDataPort failure kind and factorModel non-PSD error to the right oRPC error", async () => {
    const cases: readonly [LseDataResult<unknown>, string][] = [
      [
        {
          code: "key-unknown",
          kind: "auth_failed",
          message: "bad key",
          ok: false,
          retryAfterSeconds: 300,
          status: 401,
        },
        "FORBIDDEN",
      ],
      [
        {
          code: "history-limit",
          kind: "forbidden",
          message: "too old",
          ok: false,
          retryAfterSeconds: null,
          status: 403,
        },
        "FORBIDDEN",
      ],
      [
        {
          code: "symbol-unknown",
          kind: "not_found",
          message: "missing",
          ok: false,
          retryAfterSeconds: null,
          status: 404,
        },
        "NOT_FOUND",
      ],
      [
        {
          code: "export-too-wide",
          kind: "bad_request",
          message: "too wide",
          ok: false,
          retryAfterSeconds: null,
          status: 413,
        },
        "BAD_REQUEST",
      ],
      [
        {
          code: "calls-exhausted",
          kind: "rate_limited",
          message: "60/min",
          ok: false,
          retryAfterSeconds: 45,
          status: 429,
        },
        "TOO_MANY_REQUESTS",
      ],
      [
        {
          code: "timeout",
          kind: "timeout",
          message: "timed out",
          ok: false,
          retryAfterSeconds: null,
          status: null,
        },
        "BAD_GATEWAY",
      ],
    ];

    for (const [failure, expectedCode] of cases) {
      const c = clientFor({
        lseDataPort: makePort({ getJson: async () => failure }),
        session: operator,
      });
      await expectOrpcError(c.lseData.markets({}), expectedCode);
    }

    // Factor model non-PSD variance -> BAD_REQUEST
    const c = clientFor({ session: operator });
    await expectOrpcError(
      c.lseData.factorModel({
        factors: [
          { correlation: -1, name: "A", premium: 1, tilt: 1, vol: 10 },
          { correlation: -1, name: "B", premium: 1, tilt: 1, vol: 10 },
        ],
        marketReturn: 8,
        marketVol: 10,
        riskFreeRate: 3,
      }),
      "BAD_REQUEST",
      /non-PSD/u
    );

    // Real config path in portFor (via stubbed global fetch)
    clearLseDataClientsForTesting();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () =>
          new Response(JSON.stringify({ markets: [] }), { status: 200 })
      );
    try {
      const realCfg = clientFor({
        lseData: {
          apiKey: "live-cfg-key",
          baseUrl: "https://download.londonstrategicedge.com",
        },
        session: operator,
      });
      expect((await realCfg.lseData.markets({})).markets).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
      clearLseDataClientsForTesting();
    }
  });
});
