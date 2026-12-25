import { readdirSync, readFileSync } from "node:fs";

import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import {
  MarketBarsInputError,
  type MarketBarsRepository,
  type MarketDailyColumns,
  MarketDailySeriesInputError,
  type MarketDailySeriesRepository,
  type OpenbbRepository,
  type Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { z } from "zod";

import { createApiClient } from "./client.ts";
import {
  OPENBB_BLOCKED_ESCALATE_MS,
  OPENBB_BLOCKED_RETRY_TOLERANCE_MS,
  OPENBB_CFE_FALLBACK_NOTE,
  OPENBB_CROSS_ASSET_SERIES_IDS,
  OPENBB_CROSS_ASSET_SOURCE,
  OPENBB_DAILY_BAR_SYMBOLS,
  OPENBB_DAILY_PRICES_SOURCE,
  OPENBB_JOBS,
  OPENBB_PRICE_SERIES_IDS,
  OPENBB_ROW_SCHEMAS,
  OPENBB_TABLES,
  OpenbbAisVesselsInputSchema,
  OpenbbBatchDocumentSchema,
  type OpenbbCrossAssetSeriesId,
  OpenbbEventsInputSchema,
  OpenbbIngestBatchSchema,
  OpenbbIngestInputSchema,
  type OpenbbPriceSeriesId,
  OpenbbRecordRunInputSchema,
  openbbBlockedError,
  openbbBlockedRetryAt,
  openbbSeriesJob,
} from "./contracts/openbb.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest, handleOpenApiRequest } from "./server/handler.ts";
import {
  openbb13fChanges,
  openbbIvPercentile,
  openbbNewest13fBooks,
  openbbQuarterBefore,
  setOpenbbClockForTesting,
} from "./server/openbb.ts";

const NOW = new Date("2026-11-08T15:00:00.000Z");
const PLAINTEXT = "dfk_openbb_test_key";

const session = (userId: string, email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: NOW,
    expiresAt: new Date("2026-11-09T15:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: NOW,
    email,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const denied = () =>
  new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);

type Fakes = Readonly<{
  bars: Pick<
    { [K in keyof MarketBarsRepository]: Mock },
    "appendBars" | "latestBars"
  >;
  openbb: { [K in keyof OpenbbRepository]: Mock };
  series: { [K in keyof MarketDailySeriesRepository]: Mock };
}>;

const fakes = (): Fakes => ({
  bars: {
    appendBars: vi.fn(async (_series: unknown, bars: readonly unknown[]) => ({
      series: {},
      written: bars.length,
    })),
    latestBars: vi.fn(async () => []),
  },
  openbb: {
    aisVessels: vi.fn(async () => []),
    blockedStreaks: vi.fn(async () => []),
    changes13fMarket: vi.fn(async () => []),
    companyFundamentals: vi.fn(async () => []),
    congressFeed: vi.fn(async () => ({ filings: [], trades: [] })),
    corporateActions: vi.fn(async () => []),
    cot: vi.fn(async () => []),
    cusipsForSymbol: vi.fn(async () => []),
    events: vi.fn(async () => []),
    factors: vi.fn(async () => []),
    fomcDotPlot: vi.fn(async () => []),
    fomcStatements: vi.fn(async () => []),
    form4IndexDays: vi.fn(async () => []),
    form4State: vi.fn(async () => ({
      completeDays: [],
      doneAccessions: [],
      layoutUnknown: [],
    })),
    ftd: vi.fn(async () => []),
    holdings13f: vi.fn(async () => []),
    holdings13fCounts: vi.fn(async () => new Map()),
    holdings13fOfFilings: vi.fn(async () => []),
    insiderPurchases: vi.fn(async () => ({ owners: [], purchases: [] })),
    insiderTrades: vi.fn(async () => []),
    lastRunsFor: vi.fn(async () => []),
    lastYahooFallbackAt: vi.fn(async () => null),
    latestRuns: vi.fn(async () => []),
    macroPoints: vi.fn(async () => []),
    macroSeries: vi.fn(async () => []),
    optionIvDaily: vi.fn(async () => []),
    optionIvTermLatest: vi.fn(async () => []),
    otcWeekly: vi.fn(async () => []),
    recordRun: vi.fn(async (run) => ({ ...run, id: "run-1" })),
    sec13fAccessions: vi.fn(async () => []),
    sec13fFilings: vi.fn(async () => []),
    secEquityCatalysts: vi.fn(async () => []),
    secFilings: vi.fn(async () => []),
    secForensicSections: vi.fn(async () => []),
    shortInterest: vi.fn(async () => []),
    shortVolume: vi.fn(async () => []),
    tableNewestDates: vi.fn(async () => []),
    tableStats: vi.fn(async () => []),
    upsertMacroPoints: vi.fn(async (rows: unknown[]) => rows.length),
    upsertRows: vi.fn(async (_table: string, rows: unknown[]) => rows.length),
    vxCurve: vi.fn(async () => []),
    vxCurveDates: vi.fn(async () => []),
  },
  series: {
    latestPoints: vi.fn(async () => []),
    listSeries: vi.fn(async () => []),
    loadSeries: vi.fn(async () => new Map()),
    replaceSeries: vi.fn(),
    upsertPoints: vi.fn(
      async (_series: unknown, points: readonly { date: string }[]) => ({
        series: {},
        written: new Set(points.map((point) => point.date)).size,
      })
    ),
  },
});

const clientFor = (
  options: Readonly<{
    fakes?: Fakes;
    flow?: unknown;
    apiKey?: string;
    keyAccess?: "read" | "write";
    email?: string;
  }>
) => {
  const repositories: Repositories = {
    addresses: {} as Repositories["addresses"],
    adminUsers: {} as Repositories["adminUsers"],
    dashboard: {} as Repositories["dashboard"],
    featureItems: {} as Repositories["featureItems"],
    profiles: {} as Repositories["profiles"],
    userPreferences: {} as Repositories["userPreferences"],
    ...(options.fakes === undefined
      ? {}
      : {
          marketBars: options.fakes.bars as unknown as MarketBarsRepository,
          marketDailySeries: options.fakes
            .series as unknown as MarketDailySeriesRepository,
          openbb: options.fakes.openbb as unknown as OpenbbRepository,
        }),
    ...(options.flow === undefined
      ? {}
      : { flow: options.flow as NonNullable<Repositories["flow"]> }),
  };
  const agentApiKeys = {
    authenticate: vi.fn(async (headers: Headers) => {
      if (headers.get("x-api-key") !== PLAINTEXT) throw denied();
      return {
        access: options.keyAccess ?? "write",
        apiKeyId: "key-1",
        email: "owner@domain.test",
        emailVerified: true,
        role: "member" as const,
        status: "active" as const,
        userId: "owner",
      };
    }),
  };
  return createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request) => {
      if (options.apiKey !== undefined)
        request.headers.set("x-api-key", options.apiKey);
      const context = createApiContext(request, {
        agentApiKeys: agentApiKeys as never,
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: ["owner@domain.test"],
        priceAlertsNtfy: null,
        repositories,
        requestId: "request-1",
        requireRole: async () => {
          throw denied();
        },
        requireSession: async () =>
          session("owner", options.email ?? "owner@domain.test"),
      });
      return handleApiRequest(request, context);
    },
  });
};

const expectCode = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect((error as ORPCError<string, unknown>).code).toBe(code);
};

const vxRows = [
  { asOf: "2026-11-06", contractMonth: "2026-11", price: 19 },
  { asOf: "2026-10-30", contractMonth: "2026-11", price: 17 },
];

const ivRow = (
  underlying: string,
  asOf: string,
  atmIv30d: number | null,
  source: "cboe" | "yahoo_fallback" | "unknown" = "unknown"
) => ({
  asOf,
  atmIv30d,
  callIv25d30d: null,
  callOi: 1,
  callVolume: 1,
  callWall: null,
  contracts: 10,
  gammaFlip: null,
  netGex: null,
  putIv25d30d: null,
  putOi: 1,
  putVolume: 1,
  putWall: null,
  source,
  underlying,
  underlyingPrice: 100,
});

const columns = (dates: string[], close: number[]): MarketDailyColumns => ({
  adjClose: dates.map(() => null),
  close,
  dates,
  high: dates.map(() => null),
  low: dates.map(() => null),
  open: dates.map(() => null),
});

afterEach(() => setOpenbbClockForTesting(null));

const PYTHON_FIXTURES = new URL(
  "../../../services/openbb/tests/fixtures/",
  import.meta.url
);
const FIXTURE_DIRS = [
  PYTHON_FIXTURES,
  new URL("./fixtures/openbb/", import.meta.url),
];
/** Rows the Python row validator refuses; the Zod row schemas must refuse each one too. */
const INVALID_ROWS = "invalid-rows.json";
/** Edge rows the Python row validator accepts; the Zod row schemas must accept each one too. */
const VALID_EDGE_ROWS = "valid-edge-rows.json";
const RowCasesSchema = z
  .array(
    z.object({
      row: z.unknown(),
      table: z.enum(OPENBB_TABLES),
      why: z.string().min(1),
    })
  )
  .min(1);
const rowCases = (name: string) =>
  RowCasesSchema.parse(
    JSON.parse(readFileSync(new URL(name, PYTHON_FIXTURES), "utf8"))
  );

const optionIvDailyFixtures = {
  v1: JSON.parse(
    readFileSync(
      new URL(
        "./contracts/fixtures/openbb-option-iv-daily-v1.json",
        import.meta.url
      ),
      "utf8"
    )
  ) as unknown,
  v2: JSON.parse(
    readFileSync(
      new URL(
        "./contracts/fixtures/openbb-option-iv-daily-v2.json",
        import.meta.url
      ),
      "utf8"
    )
  ) as unknown,
};

describe("openbb contract fixtures", () => {
  it("accepts every fetcher fixture document (one per job) and covers every table", () => {
    const seen = new Set<string>();
    const jobs = new Set<string>();
    for (const dir of FIXTURE_DIRS) {
      const names = readdirSync(dir).filter(
        (name) =>
          name.endsWith(".json") &&
          name !== INVALID_ROWS &&
          name !== VALID_EDGE_ROWS
      );
      for (const name of names) {
        const document = OpenbbBatchDocumentSchema.parse(
          JSON.parse(readFileSync(new URL(name, dir), "utf8"))
        );
        if (dir === PYTHON_FIXTURES) jobs.add(document.job);
        for (const { table, rows } of document.tables) {
          if (rows.length > 0) seen.add(table);
          for (const row of rows.slice(0, 2000)) {
            expect(OPENBB_ROW_SCHEMAS[table].safeParse(row).success).toBe(true);
          }
        }
      }
    }
    expect([...jobs].sort()).toEqual([...OPENBB_JOBS].sort());
    expect([...seen].sort()).toEqual([...OPENBB_TABLES].sort());
  });

  it("accepts legacy daily IV rows and preserves only known source tags", () => {
    const legacy = OpenbbBatchDocumentSchema.parse(optionIvDailyFixtures.v1);
    const legacyDaily = legacy.tables.find(
      (table) => table.table === "option_iv_daily"
    );
    expect(legacyDaily?.rows.map((row) => Reflect.get(row, "source"))).toEqual([
      undefined,
      undefined,
    ]);

    const tagged = OpenbbBatchDocumentSchema.parse(optionIvDailyFixtures.v2);
    const taggedDaily = tagged.tables.find(
      (table) => table.table === "option_iv_daily"
    );
    expect(taggedDaily?.rows.map((row) => Reflect.get(row, "source"))).toEqual([
      "cboe",
      "yahoo_fallback",
    ]);
    const taggedRow = taggedDaily?.rows[0];
    expect(
      OPENBB_ROW_SCHEMAS.option_iv_daily.safeParse({
        ...(taggedRow ?? {}),
        source: "unknown",
      }).success
    ).toBe(false);
  });

  it("refuses every row the Python validator refuses", () => {
    const entries = rowCases(INVALID_ROWS);
    const accepted = entries.filter(
      (entry) => OPENBB_ROW_SCHEMAS[entry.table].safeParse(entry.row).success
    );
    expect(accepted.map((entry) => `${entry.table}: ${entry.why}`)).toEqual([]);
  });

  it("refuses every invalid daily IV row through the ingest batch schema", () => {
    const entries = rowCases(INVALID_ROWS).filter(
      (entry) => entry.table === "option_iv_daily"
    );
    expect(entries.length).toBeGreaterThan(0);
    const accepted = entries.filter(
      (entry) =>
        OpenbbIngestBatchSchema.safeParse({
          rows: [entry.row],
          table: entry.table,
        }).success
    );
    expect(accepted.map((entry) => entry.why)).toEqual([]);
  });

  it("accepts every edge row the Python validator accepts", () => {
    const refused = rowCases(VALID_EDGE_ROWS).filter(
      (entry) => !OPENBB_ROW_SCHEMAS[entry.table].safeParse(entry.row).success
    );
    expect(refused.map((entry) => `${entry.table}: ${entry.why}`)).toEqual([]);
  });

  it("checks congress doc ids per chamber and the parsed/reason/rowCount rule", () => {
    const filing = {
      amends: false,
      chamber: "house",
      docId: "20099001",
      filedOn: "2026-11-03",
      member: "Hon. Avery Example",
      parserVersion: "house.v1",
      reason: null,
      rowCount: 1,
      stateDistrict: "ZZ01",
      status: "parsed",
      url: "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20099001.pdf",
    };
    const ok = (row: unknown) =>
      OPENBB_ROW_SCHEMAS.congress_filings.safeParse(row).success;
    expect(ok(filing)).toBe(true);
    expect(ok({ ...filing, chamber: "senate" })).toBe(false);
    expect(ok({ ...filing, docId: "8a1b" })).toBe(false);
    expect(ok({ ...filing, reason: "layout_unknown" })).toBe(false);
    expect(
      ok({
        ...filing,
        reason: "layout_unknown",
        rowCount: 0,
        status: "unparsed",
      })
    ).toBe(true);
    expect(
      ok({ ...filing, reason: "layout_unknown", status: "unparsed" })
    ).toBe(false);
    expect(
      ok({ ...filing, reason: null, rowCount: 0, status: "unparsed" })
    ).toBe(false);
    const trade = {
      amountHigh: null,
      amountLabel: "Over $50,000,000",
      amountLow: 50_000_001,
      asset: "Example Holdings Inc.",
      assetType: null,
      chamber: "senate",
      docId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      filedOn: "2026-11-05",
      holder: null,
      member: "Jordan Placeholder",
      rowNumber: 1,
      ticker: null,
      transactionDate: null,
      transactionType: "other",
    };
    const tradeOk = (row: unknown) =>
      OPENBB_ROW_SCHEMAS.congress_trades.safeParse(row).success;
    expect(tradeOk(trade)).toBe(true);
    expect(tradeOk({ ...trade, rowNumber: 0 })).toBe(false);
    expect(tradeOk({ ...trade, docId: trade.docId.toUpperCase() })).toBe(false);
    expect(tradeOk({ ...trade, chamber: "house" })).toBe(false);
    expect(
      OpenbbBatchDocumentSchema.safeParse({
        job: "congress-house",
        openbbVersion: null,
        schemaVersion: "openbb-batch.v1",
        tables: [{ rows: [], table: "sec_filings" }],
        warnings: [],
      }).success
    ).toBe(false);
  });

  it("refuses bad rows, empty or oversized chunks and inverted runs", () => {
    const row = { asOf: "2026-11-06", contractMonth: "2026-12", price: 1 };
    const ingest = (rows: unknown[]) =>
      OpenbbIngestInputSchema.safeParse({
        batch: { rows, table: "vx_curve" },
        job: "cboe-vx-curve",
      }).success;
    expect(ingest([row])).toBe(true);
    expect(ingest([])).toBe(false);
    expect(ingest(Array.from({ length: 2001 }, () => row))).toBe(false);
    expect(ingest([{ ...row, asOf: "2026-02-30" }])).toBe(false);
    expect(ingest([{ ...row, price: Number.POSITIVE_INFINITY }])).toBe(false);
    expect(ingest([{ ...row, extra: 1 }])).toBe(false);
    expect(
      OPENBB_ROW_SCHEMAS.option_iv_term.safeParse({
        asOf: "2026-11-06",
        atmIv: null,
        atmStrike: null,
        callOi: 0,
        callVolume: 0,
        dte: 0,
        expiration: "2026-11-05",
        putOi: 0,
        putVolume: 0,
        underlying: "SPY",
      }).success
    ).toBe(false);
    const run = {
      error: null,
      finishedAt: "2026-11-06T21:00:00.000Z",
      job: "fed-rates",
      openbbVersion: null,
      rowsReceived: 0,
      rowsWritten: 0,
      startedAt: "2026-11-06T21:01:00.000Z",
      status: "failed",
      warnings: [],
    };
    expect(OpenbbRecordRunInputSchema.safeParse(run).success).toBe(false);
    const iv = OPENBB_ROW_SCHEMAS.option_iv_daily.shape;
    expect(iv.atmIv30d.safeParse(0.15).success).toBe(true);
    expect(iv.atmIv30d.safeParse(11).success).toBe(false);
    expect(iv.atmIv30d.safeParse(-0.1).success).toBe(false);
    expect(iv.underlyingPrice.safeParse(0).success).toBe(false);
    expect(
      OPENBB_ROW_SCHEMAS.vx_curve.safeParse({ ...row, price: 0 }).success
    ).toBe(false);
    expect(
      OpenbbEventsInputSchema.safeParse({
        from: "2026-11-02",
        to: "2026-11-01",
      }).success
    ).toBe(false);
    expect(
      OpenbbEventsInputSchema.safeParse({ from: "2026-11-02" }).success
    ).toBe(true);
    expect(
      OpenbbBatchDocumentSchema.safeParse({
        job: "fed-rates",
        openbbVersion: null,
        schemaVersion: "openbb-batch.v1",
        tables: [{ rows: [row], table: "vx_curve" }],
        warnings: [],
      }).success
    ).toBe(false);
  });
});

describe("openbb writes", () => {
  it("needs storage, an operator and an agent write key", async () => {
    const batch = {
      batch: { rows: vxRows, table: "vx_curve" as const },
      job: "cboe-vx-curve" as const,
    };
    await expectCode(
      clientFor({ fakes: fakes() }).openbb.ingest(batch),
      "FORBIDDEN"
    );
    await expectCode(
      clientFor({ fakes: fakes() }).openbb.recordRun({
        error: null,
        finishedAt: "2026-11-06T21:00:00.000Z",
        job: "cboe-vx-curve",
        openbbVersion: null,
        rowsReceived: 0,
        rowsWritten: 0,
        startedAt: "2026-11-06T21:00:00.000Z",
        status: "failed",
        warnings: [],
      }),
      "FORBIDDEN"
    );
    await expectCode(
      clientFor({ apiKey: PLAINTEXT }).openbb.ingest(batch),
      "STORAGE_ERROR"
    );
    await expect(
      clientFor({ apiKey: PLAINTEXT }).openbb.ingest(batch)
    ).rejects.toMatchObject({
      message:
        "OpenBB storage is not configured on this server; nothing was saved. Set the database connection, then retry.",
    });
    await expectCode(
      clientFor({
        apiKey: PLAINTEXT,
        fakes: fakes(),
        keyAccess: "read",
      }).openbb.ingest(batch),
      "FORBIDDEN"
    );
    await expectCode(
      clientFor({ email: "member@domain.test", fakes: fakes() }).openbb.status(
        {}
      ),
      "FORBIDDEN"
    );
  });

  it("refuses a table the job does not write and maps series input errors to BAD_REQUEST", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    await expectCode(
      client.openbb.ingest({
        batch: { rows: vxRows, table: "vx_curve" },
        job: "fed-rates",
      }),
      "BAD_REQUEST"
    );
    expect(repos.openbb.upsertRows).not.toHaveBeenCalled();
    const row = {
      close: 19,
      date: "2026-11-06",
      high: null,
      low: null,
      open: null,
      seriesId: "VIX" as const,
    };
    const batch = {
      batch: { rows: [row], table: "daily_series" as const },
      job: "cboe-vol-indices" as const,
    };
    repos.series.upsertPoints.mockRejectedValueOnce(
      new MarketDailySeriesInputError("at least 1 point needed")
    );
    const refused = await client.openbb.ingest(batch).then(
      () => null,
      (error: unknown) => error as ORPCError<string, unknown>
    );
    expect(refused?.code).toBe("BAD_REQUEST");
    expect(refused?.message).toBe("VIX: at least 1 point needed");
    repos.series.upsertPoints.mockRejectedValueOnce(new Error("db down"));
    await expectCode(client.openbb.ingest(batch), "INTERNAL_SERVER_ERROR");
  });

  it("routes vol index closes to upsertPoints, macro points and other tables to the openbb repository", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    const daily = await client.openbb.ingest({
      batch: {
        rows: [
          {
            close: 19,
            date: "2026-11-06",
            high: 20,
            low: 18,
            open: 18.5,
            seriesId: "VIX",
          },
          {
            close: 19.1,
            date: "2026-11-06",
            high: null,
            low: null,
            open: null,
            seriesId: "VIX",
          },
          {
            close: 21,
            date: "2026-11-06",
            high: null,
            low: null,
            open: null,
            seriesId: "VIX3M",
          },
        ],
        table: "daily_series",
      },
      job: "cboe-vol-indices",
    });
    expect(daily).toEqual({ received: 3, table: "daily_series", written: 2 });
    // `written` is what the repository stored (an imported series appends only newer dates).
    repos.series.upsertPoints.mockResolvedValueOnce({ series: {}, written: 0 });
    expect(
      (
        await client.openbb.ingest({
          batch: {
            rows: [
              {
                close: 1,
                date: "2026-11-06",
                high: null,
                low: null,
                open: null,
                seriesId: "VVIX",
              },
            ],
            table: "daily_series",
          },
          job: "cboe-vol-indices",
        })
      ).written
    ).toBe(0);
    expect(repos.series.upsertPoints).toHaveBeenCalledTimes(3);
    const [series, points, options] = repos.series.upsertPoints.mock
      .calls[0] as [
      { sourceSha256: string },
      unknown[],
      { createIfMissing?: boolean },
    ];
    expect(series).toMatchObject({ id: "VIX", kind: "index", source: "cboe" });
    expect(options).toEqual({ createIfMissing: true });
    expect(series.sourceSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(points[0]).toEqual({
      adjClose: null,
      close: 19,
      date: "2026-11-06",
      high: 20,
      low: 18,
      open: 18.5,
    });

    const macroRow = {
      date: "2026-11-05",
      frequency: "daily",
      name: "EFFR",
      seriesId: "EFFR",
      source: "federal_reserve",
      unit: "percent",
      value: 3.88,
    };
    expect(
      await client.openbb.ingest({
        batch: { rows: [macroRow], table: "macro_points" },
        job: "fed-rates",
      })
    ).toEqual({ received: 1, table: "macro_points", written: 1 });
    expect(repos.openbb.upsertMacroPoints).toHaveBeenCalledWith([macroRow]);

    expect(
      await client.openbb.ingest({
        batch: { rows: vxRows, table: "vx_curve" },
        job: "cboe-vx-curve",
      })
    ).toEqual({ received: 2, table: "vx_curve", written: 2 });
    expect(repos.openbb.upsertRows).toHaveBeenCalledWith("vx_curve", vxRows);
  });

  it("leaves an untagged daily IV source to the database default", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    const row = {
      asOf: "2026-11-20",
      atmIv30d: 0.2,
      callIv25d30d: 0.18,
      callOi: 10,
      callVolume: 20,
      callWall: 110,
      contracts: 20,
      gammaFlip: 105,
      netGex: 12.5,
      putIv25d30d: 0.22,
      putOi: 15,
      putVolume: 25,
      putWall: 90,
      underlying: "SPY",
      underlyingPrice: 100,
    };
    await client.openbb.ingest({
      batch: { rows: [row], table: "option_iv_daily" },
      job: "cboe-option-iv",
    });
    expect(repos.openbb.upsertRows).toHaveBeenCalledWith("option_iv_daily", [
      row,
    ]);
  });

  it("stores a 13F ledger row only when its whole book is stored, and serves the skip list", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    const ledger = (accessionNumber: string, rows: number) => ({
      accessionNumber,
      filedOn: "2026-11-14",
      filerCik: "1067983",
      filerName: "BERKSHIRE HATHAWAY INC",
      periodEnding: "2026-09-30",
      rows,
    });
    repos.openbb.holdings13fCounts.mockResolvedValue(
      new Map([
        ["0001193125-26-000001", 2],
        ["0001193125-26-000002", 1],
      ])
    );
    const complete = ledger("0001193125-26-000001", 2);
    expect(
      await client.openbb.ingest({
        batch: {
          rows: [
            complete,
            ledger("0001193125-26-000002", 3),
            ledger("0001193125-26-000003", 1),
          ],
          table: "sec_13f_filings",
        },
        job: "sec-13f",
      })
    ).toEqual({ received: 3, table: "sec_13f_filings", written: 1 });
    expect(repos.openbb.holdings13fCounts).toHaveBeenCalledWith([
      "0001193125-26-000001",
      "0001193125-26-000002",
      "0001193125-26-000003",
    ]);
    expect(repos.openbb.upsertRows).toHaveBeenCalledWith("sec_13f_filings", [
      complete,
    ]);

    repos.openbb.sec13fAccessions.mockResolvedValue(["0001193125-26-000001"]);
    expect(await client.openbb.sec13fAccessions({})).toEqual({
      accessions: ["0001193125-26-000001"],
    });
    expect(repos.openbb.sec13fAccessions).toHaveBeenCalledWith(5000);
    await expect(
      clientFor({ fakes: repos }).openbb.sec13fAccessions({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("records a run with parsed timestamps", async () => {
    const repos = fakes();
    const result = await clientFor({
      apiKey: PLAINTEXT,
      fakes: repos,
    }).openbb.recordRun({
      error: "fetcher exited 3",
      finishedAt: "2026-11-06T21:01:00.000Z",
      job: "cftc-cot",
      openbbVersion: "1.4.0",
      rowsReceived: 0,
      rowsWritten: 0,
      startedAt: "2026-11-06T21:00:00.000Z",
      status: "failed",
      warnings: ["x"],
    });
    expect(result).toEqual({ id: "run-1" });
    expect(repos.openbb.recordRun.mock.calls[0]?.[0]).toMatchObject({
      finishedAt: new Date("2026-11-06T21:01:00.000Z"),
      startedAt: new Date("2026-11-06T21:00:00.000Z"),
      status: "failed",
    });
  });
});

describe("openbb daily prices", () => {
  const point = (
    seriesId: OpenbbPriceSeriesId | OpenbbCrossAssetSeriesId | "VIX",
    date: string
  ) => ({
    adjClose: seriesId === "SPY" ? 99.5 : null,
    close: 100,
    date,
    high: seriesId === "SPY" ? 101 : null,
    low: seriesId === "SPY" ? 99 : null,
    open: seriesId === "SPY" ? 100 : null,
    seriesId,
  });
  const bar = (symbol: "SPY" | "ES=F", date: string) => ({
    close: 100,
    date,
    high: 101,
    low: 99,
    open: 100,
    symbol,
    volume: symbol === "SPY" ? 1000 : null,
  });

  it("lists the 17 price series and the 14 bar symbols", () => {
    expect(OPENBB_PRICE_SERIES_IDS).toHaveLength(17);
    expect([...OPENBB_DAILY_BAR_SYMBOLS].sort()).toEqual([
      "CL=F",
      "DIA",
      "ES=F",
      "GC=F",
      "GLD",
      "IWM",
      "NQ=F",
      "QQQ",
      "RTY=F",
      "SI=F",
      "SLV",
      "SPY",
      "USO",
      "YM=F",
    ]);
  });

  it("refuses a series of the other job and a bar that breaks the price rules", () => {
    const parse = (job: string, rows: unknown[], table = "daily_series") =>
      OpenbbIngestInputSchema.safeParse({ batch: { rows, table }, job })
        .success;
    expect(parse("daily-prices", [point("SPY", "2026-11-20")])).toBe(true);
    expect(parse("cboe-vol-indices", [point("VIX", "2026-11-20")])).toBe(true);
    expect(parse("daily-prices", [point("VIX", "2026-11-20")])).toBe(false);
    expect(parse("cboe-vol-indices", [point("TNX", "2026-11-20")])).toBe(false);
    expect(
      parse("cboe-vol-indices", [bar("SPY", "2026-11-20")], "daily_bars")
    ).toBe(false);
    const row = bar("SPY", "2026-11-20");
    expect(parse("daily-prices", [row], "daily_bars")).toBe(true);
    for (const bad of [
      { ...row, low: 100.5 },
      { ...row, high: 99.5 },
      { ...row, close: 0 },
      { ...row, volume: -1 },
      { ...row, symbol: "TNX" },
    ])
      expect(parse("daily-prices", [bad], "daily_bars")).toBe(false);
  });

  it("gives every cross-asset series to cross-asset-prices only", () => {
    const parse = (job: string, rows: unknown[]) =>
      OpenbbIngestInputSchema.safeParse({
        batch: { rows, table: "daily_series" },
        job,
      }).success;
    // The fetcher's id list (services/openbb/vertex_openbb/rows.py) equals the contract's.
    const rows = readFileSync(
      new URL(
        "../../../services/openbb/vertex_openbb/rows.py",
        import.meta.url
      ),
      "utf8"
    );
    const tuple = /CROSS_ASSET_IDS = \(([^)]*)\)/u.exec(rows)?.[1] ?? "";
    expect([...tuple.matchAll(/"([^"]+)"/gu)].map((m) => m[1]).sort()).toEqual(
      [...OPENBB_CROSS_ASSET_SERIES_IDS].sort()
    );
    expect(parse("cross-asset-prices", [point("SPX", "2026-11-20")])).toBe(
      true
    );
    expect(parse("cboe-vol-indices", [point("SPX", "2026-11-20")])).toBe(false);
    expect(parse("daily-prices", [point("DBC", "2026-11-20")])).toBe(false);
    expect(parse("cross-asset-prices", [point("VIX", "2026-11-20")])).toBe(
      false
    );
    expect(parse("cross-asset-prices", [point("USO", "2026-11-20")])).toBe(
      false
    );
    expect(openbbSeriesJob("BTC-USD")).toBe("cross-asset-prices");
    expect(openbbSeriesJob("VIX")).toBe("cboe-vol-indices");
    expect(openbbSeriesJob("NDX")).toBeNull();
  });

  it("creates cross-asset series with their kind and the Yahoo source", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    expect(
      await client.openbb.ingest({
        batch: {
          rows: [point("HGX", "2026-11-20"), point("KWEB", "2026-11-20")],
          table: "daily_series",
        },
        job: "cross-asset-prices",
      })
    ).toEqual({ received: 2, table: "daily_series", written: 2 });
    const calls = repos.series.upsertPoints.mock.calls as [
      Record<string, unknown>,
      Record<string, unknown>[],
      Record<string, unknown>,
    ][];
    expect(calls[0]?.[0]).toMatchObject({
      id: "HGX",
      kind: "index",
      source: OPENBB_CROSS_ASSET_SOURCE,
    });
    expect(calls[0]?.[2]).toEqual({ createIfMissing: true });
    expect(calls[1]?.[0]).toMatchObject({ id: "KWEB", kind: "etf" });
  });

  it("appends price points with their kind, source, adjusted close and createIfMissing false", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    expect(
      await client.openbb.ingest({
        batch: {
          rows: [point("SPY", "2026-11-20"), point("TNX", "2026-11-20")],
          table: "daily_series",
        },
        job: "daily-prices",
      })
    ).toEqual({ received: 2, table: "daily_series", written: 2 });
    const calls = repos.series.upsertPoints.mock.calls as [
      Record<string, unknown>,
      Record<string, unknown>[],
      Record<string, unknown>,
    ][];
    expect(calls[0]?.[0]).toMatchObject({
      id: "SPY",
      kind: "etf",
      source: OPENBB_DAILY_PRICES_SOURCE,
    });
    expect(calls[0]?.[1][0]).toMatchObject({ adjClose: 99.5, open: 100 });
    expect(calls[0]?.[2]).toEqual({ createIfMissing: false });
    expect(calls[1]?.[0]).toMatchObject({ id: "TNX", kind: "index" });
    expect(calls[1]?.[1][0]).toMatchObject({ adjClose: null });
    expect(calls[1]?.[2]).toEqual({ createIfMissing: false });

    repos.series.upsertPoints.mockRejectedValueOnce(
      new MarketDailySeriesInputError("no stored series SPY")
    );
    const missing = await client.openbb
      .ingest({
        batch: {
          rows: [point("SPY", "2026-11-20")],
          table: "daily_series",
        },
        job: "daily-prices",
      })
      .then(
        () => null,
        (error: unknown) => error as ORPCError<string, unknown>
      );
    expect(missing?.code).toBe("BAD_REQUEST");
    expect(missing?.message).toBe("SPY: no stored series SPY");
  });

  it("appends bars per symbol in time order and maps input errors", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    const batch = {
      batch: {
        rows: [
          bar("SPY", "2026-11-20"),
          bar("ES=F", "2026-11-19"),
          bar("SPY", "2026-11-19"),
        ],
        table: "daily_bars" as const,
      },
      job: "daily-prices" as const,
    };
    repos.bars.appendBars.mockResolvedValueOnce({ series: {}, written: 1 });
    expect(await client.openbb.ingest(batch)).toEqual({
      received: 3,
      table: "daily_bars",
      written: 2,
    });
    expect(repos.bars.appendBars.mock.calls[0]).toEqual([
      { symbol: "SPY", timeframe: "1d" },
      [
        { c: 100, h: 101, l: 99, o: 100, t: Date.UTC(2026, 10, 19), v: 1000 },
        { c: 100, h: 101, l: 99, o: 100, t: Date.UTC(2026, 10, 20), v: 1000 },
      ],
    ]);
    expect(repos.bars.appendBars.mock.calls[1]?.[1]).toEqual([
      { c: 100, h: 101, l: 99, o: 100, t: Date.UTC(2026, 10, 19), v: null },
    ]);
    repos.bars.appendBars.mockRejectedValueOnce(
      new MarketBarsInputError("no stored series SPY:1d")
    );
    const refused = await client.openbb.ingest(batch).then(
      () => null,
      (error: unknown) => error as ORPCError<string, unknown>
    );
    expect(refused?.code).toBe("BAD_REQUEST");
    expect(refused?.message).toBe("SPY: no stored series SPY:1d");
    repos.bars.appendBars.mockRejectedValueOnce(new Error("db down"));
    await expectCode(client.openbb.ingest(batch), "INTERNAL_SERVER_ERROR");
  });

  it("reads the stored last rows for the scheduler", async () => {
    const repos = fakes();
    await expectCode(
      clientFor({ fakes: repos }).openbb.dailyPricesState({}),
      "FORBIDDEN"
    );
    await expectCode(
      clientFor({ apiKey: PLAINTEXT }).openbb.dailyPricesState({}),
      "STORAGE_ERROR"
    );
    repos.series.latestPoints.mockResolvedValueOnce([
      { adjClose: 99.5, close: 100, id: "SPY", lastDate: "2026-11-06" },
    ]);
    repos.bars.latestBars.mockResolvedValueOnce([
      { close: 5, lastT: Date.UTC(2026, 10, 3), symbol: "AAPL" },
      { close: 100, lastT: Date.UTC(2026, 10, 3), symbol: "SPY" },
    ]);
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    expect(await client.openbb.dailyPricesState({})).toEqual({
      bars: [{ close: 100, lastDate: "2026-11-03", symbol: "SPY" }],
      series: [
        { adjClose: 99.5, close: 100, id: "SPY", lastDate: "2026-11-06" },
      ],
    });
    expect(repos.series.latestPoints).toHaveBeenCalledWith(
      OPENBB_PRICE_SERIES_IDS
    );
    expect(repos.bars.latestBars).toHaveBeenCalledWith("1d");
    repos.series.latestPoints.mockRejectedValueOnce(new Error("db down"));
    await expectCode(client.openbb.dailyPricesState({}), "STORAGE_ERROR");
    repos.bars.latestBars.mockRejectedValueOnce("odd");
    await expectCode(client.openbb.dailyPricesState({}), "STORAGE_ERROR");
  });
});

describe("openbb reads", () => {
  it("reports status", async () => {
    const repos = fakes();
    repos.openbb.latestRuns.mockResolvedValue([
      {
        error: null,
        finishedAt: NOW,
        id: "run-1",
        job: "cftc-cot",
        openbbVersion: "1.4.0",
        rowsReceived: 2,
        rowsWritten: 2,
        startedAt: NOW,
        status: "ok",
        warnings: [],
      },
    ]);
    repos.openbb.tableStats.mockResolvedValue([
      { newestDate: "2026-11-03", rows: 2, table: "openbb_cot_positions" },
    ]);
    repos.openbb.lastYahooFallbackAt.mockResolvedValue(NOW);
    const status = await clientFor({ fakes: repos }).openbb.status({});
    expect(status.runs[0]?.startedAt).toEqual(NOW);
    expect(status.runs[0]?.blocked).toBeNull();
    expect(status.tables).toHaveLength(1);
    expect(status.lastFallbackAt).toEqual(NOW);
  });

  it("reports a blocked streak with its start and the next retry time", async () => {
    const run = (job: string, status: "ok" | "blocked_upstream") => ({
      error: status === "ok" ? null : "HTTP 403 from cdn-api.cboe.com",
      finishedAt: NOW,
      id: `run-${job}`,
      job,
      openbbVersion: "1.4.0",
      rowsReceived: 0,
      rowsWritten: 0,
      startedAt: NOW,
      status,
      warnings: [],
    });
    const since = new Date(NOW.getTime() - 26 * 3_600_000);
    const repos = fakes();
    repos.openbb.latestRuns.mockResolvedValue([
      run("cboe-option-iv", "blocked_upstream"),
      run("cboe-vol-indices", "blocked_upstream"),
      run("cboe-vx-curve", "ok"),
    ]);
    repos.openbb.blockedStreaks.mockResolvedValue([
      { attempts: 3, job: "cboe-option-iv", since },
      { attempts: 1, job: "cboe-vol-indices", since: NOW },
      // A run recorded between the two reads: the streak has no blocked newest run.
      { attempts: 1, job: "cboe-vx-curve", since: NOW },
    ]);
    const status = await clientFor({ fakes: repos }).openbb.status({});
    expect(status.runs.map((item) => item.blocked)).toEqual([
      {
        attempts: 3,
        nextRetryAt: new Date(NOW.getTime() + 6 * 3_600_000),
        since,
      },
      {
        attempts: 1,
        nextRetryAt: new Date(NOW.getTime() + 3_600_000),
        since: NOW,
      },
      null,
    ]);
  });

  it("computes the retry time and the blocked text, and checks the document key", () => {
    const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
    expect(openbbBlockedRetryAt(0, NOW)).toEqual(at(1));
    expect(openbbBlockedRetryAt(1, NOW)).toEqual(at(1));
    expect(openbbBlockedRetryAt(2, NOW)).toEqual(at(6));
    expect(openbbBlockedRetryAt(5, NOW)).toEqual(at(6));
    expect(OPENBB_BLOCKED_RETRY_TOLERANCE_MS).toBe(5 * 60_000);
    expect(OPENBB_BLOCKED_ESCALATE_MS).toBe(7 * 24 * 3_600_000);
    expect(OPENBB_CFE_FALLBACK_NOTE).toBe("used the CFE settlement file");
    const blocked = { host: "cdn-api.cboe.com", httpStatus: 403 };
    expect(openbbBlockedError(blocked)).toBe("HTTP 403 from cdn-api.cboe.com");
    const document = {
      job: "cboe-vx-curve",
      openbbVersion: null,
      schemaVersion: "openbb-batch.v1",
      tables: [{ rows: [], table: "vx_curve" }],
      warnings: [],
    };
    const parse = (extra: object) =>
      OpenbbBatchDocumentSchema.safeParse({ ...document, ...extra }).success;
    expect(parse({})).toBe(true);
    expect(parse({ blocked: null })).toBe(true);
    expect(parse({ blocked })).toBe(true);
    expect(parse({ blocked: { ...blocked, httpStatus: 99 } })).toBe(false);
    expect(parse({ blocked: { ...blocked, host: "" } })).toBe(false);
    expect(parse({ blocked: { ...blocked, path: "/x" } })).toBe(false);
    expect(parse({ info: [] })).toBe(true);
    expect(
      parse({
        info: [
          "cboe chain SPY: skipped 224 rows without a standard OCC symbol",
        ],
      })
    ).toBe(true);
    expect(parse({ info: null })).toBe(false);
    expect(parse({ info: [123] })).toBe(false);
    expect(parse({ info: ["x".repeat(2001)] })).toBe(false);
    expect(parse({ info: Array.from({ length: 501 }, () => "note") })).toBe(
      false
    );
    expect(
      OpenbbRecordRunInputSchema.safeParse({
        error: openbbBlockedError(blocked),
        finishedAt: NOW.toISOString(),
        job: "cboe-option-iv",
        openbbVersion: null,
        rowsReceived: 0,
        rowsWritten: 0,
        startedAt: NOW.toISOString(),
        status: "blocked_upstream",
        warnings: [],
      }).success
    ).toBe(true);
  });

  it("builds the vol context with ratios, the VX curve, 1-year IV standing and term rows", async () => {
    setOpenbbClockForTesting(() => NOW);
    const repos = fakes();
    const proxyDays = Array.from({ length: 252 }, (_, index) =>
      new Date(Date.UTC(2026, 1, 27) + index * 86_400_000)
        .toISOString()
        .slice(0, 10)
    );
    const vxnCloses = [
      ...new Array<number>(100).fill(12),
      ...new Array<number>(50).fill(15),
      ...new Array<number>(50).fill(22),
      ...new Array<number>(51).fill(32),
      22,
    ];
    const rampCloses = Array.from(
      { length: 252 },
      (_, index) => 14 + index * 0.05
    );
    repos.series.loadSeries.mockResolvedValue(
      new Map([
        ["VIX", columns(["2026-11-05", "2026-11-06"], [18, 20])],
        ["VIX9D", columns(["2026-11-06"], [18])],
        ["VIX3M", columns(["2026-11-06"], [22])],
        // An older session: VIX3M/VIX6M must not mix dates.
        ["VIX6M", columns(["2026-11-05"], [24])],
        ["VVIX", columns([], [])],
        // Stale >30d close stays out of the latest `indices` strip.
        ["SKEW", columns(["2026-09-01"], [135])],
        ["VXN", columns(proxyDays, vxnCloses)],
        ["RVX", columns(proxyDays, rampCloses)],
        ["VXD", columns(proxyDays, rampCloses)],
      ])
    );
    repos.openbb.vxCurveDates.mockResolvedValue([
      "2026-11-06",
      "2026-11-05",
      "2026-11-04",
      "2026-11-03",
      "2026-11-02",
      "2026-10-30",
    ]);
    repos.openbb.vxCurve.mockResolvedValue(vxRows);
    repos.openbb.optionIvDaily.mockResolvedValue([
      ...proxyDays.map((day, index) =>
        ivRow(
          "SPY",
          day,
          index === 251 ? 0.5 : 0.1 + index * 0.001,
          index === 0 ? "yahoo_fallback" : "cboe"
        )
      ),
      ...proxyDays
        .slice(-9)
        .map((day, index) => ivRow("QQQ", day, 0.24 + index * 0.01)),
      ...proxyDays.slice(-5).map((day) => ivRow("DIA", day, 0.2, "cboe")),
    ]);
    repos.openbb.optionIvTermLatest.mockResolvedValue([
      {
        asOf: "2026-11-06",
        atmIv: 0.2,
        atmStrike: 590,
        callOi: 1,
        callVolume: 1,
        dte: 7,
        expiration: "2026-11-13",
        putOi: 1,
        putVolume: 1,
        underlying: "SPY",
      },
    ]);
    const context = await clientFor({ fakes: repos }).openbb.volContext({});
    expect(repos.series.loadSeries.mock.calls[0]?.[1]).toEqual({
      from: "2025-09-14",
    });
    expect(context.asOf).toBe("2026-11-06");
    expect(context.indices.map((index) => index.id)).toEqual([
      "VIX",
      "VIX9D",
      "VIX3M",
      "VIX6M",
      "VXN",
      "VXD",
      "RVX",
    ]);
    expect(context.ratios).toEqual({
      vix3mVix6m: null,
      vix9dVix: 0.9,
      vixVix3m: 20 / 22,
    });
    repos.series.loadSeries.mockResolvedValueOnce(
      new Map([
        ["VIX3M", columns(["2026-11-06"], [22])],
        ["VIX6M", columns(["2026-11-06"], [0])],
      ])
    );
    expect(
      (await clientFor({ fakes: repos }).openbb.volContext({})).ratios
    ).toEqual({ vix3mVix6m: null, vix9dVix: null, vixVix3m: null });
    expect(context.vxCurve.latest).toEqual({
      asOf: "2026-11-06",
      points: [{ contractMonth: "2026-11", price: 19 }],
    });
    expect(context.vxCurve.earlier?.asOf).toBe("2026-10-30");
    expect(
      context.ivDaily.map((row) => [
        row.underlying,
        row.ivPercentile,
        row.sessions,
        row.historyState,
      ])
    ).toEqual([
      ["SPY", 100, 252, "affected"],
      ["QQQ", null, 9, "source_unverified"],
      ["DIA", null, 5, "clean"],
    ]);
    expect(context.ivDaily[0]).not.toHaveProperty("source");
    const byUnderlying = new Map(
      context.ivOneYear.map((row) => [row.underlying, row])
    );
    expect(byUnderlying.get("SPY")).toMatchObject({
      asOf: "2026-11-05",
      basis: "own_atm_iv",
      ivPercentile: 100,
      ivRank: 100,
      proxyIndex: null,
      sessions: 252,
      windowSessions: 252,
    });
    expect(byUnderlying.get("QQQ")).toMatchObject({
      asOf: "2026-11-05",
      basis: "vol_index_proxy",
      ivPercentile: (100 * 150) / 251,
      ivRank: 50,
      proxyIndex: "VXN",
      sessions: 252,
      windowSessions: 252,
    });
    expect(byUnderlying.get("QQQ")?.own).toMatchObject({
      ivPercentile: null,
      ivRank: null,
      reason: "Needs 252 sessions with ATM IV (9 stored)",
      sessions: 9,
    });
    expect(byUnderlying.get("IWM")).toMatchObject({
      basis: "vol_index_proxy",
      ivPercentile: 100,
      ivRank: 100,
      proxyIndex: "RVX",
      sessions: 252,
    });
    expect(byUnderlying.get("DIA")).toMatchObject({
      basis: "vol_index_proxy",
      ivPercentile: 100,
      ivRank: 100,
      proxyIndex: "VXD",
      sessions: 252,
    });
    expect(context.term).toHaveLength(1);

    const empty = fakes();
    const bare = await clientFor({ fakes: empty }).openbb.volContext({
      asOf: "2026-11-02",
    });
    expect(empty.series.loadSeries.mock.calls[0]?.[1]).toEqual({
      from: "2025-09-08",
      to: "2026-11-02",
    });
    expect(empty.openbb.vxCurve).toHaveBeenCalledWith([]);
    expect(bare).toMatchObject({
      asOf: null,
      indices: [],
      ivDaily: [],
      ratios: { vix3mVix6m: null, vix9dVix: null, vixVix3m: null },
      vxCurve: { earlier: null, latest: null },
    });
    expect(bare.ivOneYear).toHaveLength(7);
    expect(bare.ivOneYear.every((row) => row.basis === null)).toBe(true);
  });

  it("ranks IV within the 252-session stored window", () => {
    const window = (values: (number | null)[]) =>
      values.map((atmIv30d) => ({ atmIv30d }));
    expect(openbbIvPercentile([])).toBeNull();
    expect(
      openbbIvPercentile(window([...new Array(252).fill(0.2), null]))
    ).toBeNull();
    expect(openbbIvPercentile(window(new Array(9).fill(0.2)))).toBeNull();
    expect(openbbIvPercentile(window(new Array(251).fill(0.2)))).toBeNull();
    const ramp = Array.from({ length: 252 }, (_, index) => index / 1000);
    expect(openbbIvPercentile(window(ramp))).toBe(100);
    expect(openbbIvPercentile(window([...ramp.slice(1), 0]))).toBe(0);
    // 251 prior values: 100 values at 0.1, 151 values at 0.3; latest 0.2 -> 100/251.
    expect(
      openbbIvPercentile(
        window([
          null,
          ...new Array<number>(100).fill(0.1),
          ...new Array<number>(151).fill(0.3),
          0.2,
        ])
      )
    ).toBe((100 * 100) / 251);
  });

  it("serves cot net, macro, events, shorts, sec and factors with default windows", async () => {
    setOpenbbClockForTesting(() => NOW);
    const repos = fakes();
    const client = clientFor({ fakes: repos });
    repos.openbb.cot.mockResolvedValue([
      {
        category: "leveraged_funds",
        long: 10,
        market: "ES",
        marketCode: "13874A",
        openInterest: 100,
        reportDate: "2026-11-03",
        reportType: "tff",
        short: 25,
        spreading: 3,
      },
    ]);
    const cot = await client.openbb.cot({ market: "ES" });
    expect(cot.from).toBe("2025-11-09");
    expect(cot.rows[0]).toMatchObject({ net: -15 });
    expect(cot.rows[0]).not.toHaveProperty("spreading");
    expect(repos.openbb.cot).toHaveBeenCalledWith("ES", "2025-11-09");
    await client.openbb.cot({ weeks: 1 });
    expect(repos.openbb.cot).toHaveBeenLastCalledWith(null, "2026-11-01");

    repos.openbb.macroSeries.mockResolvedValue([
      {
        firstDate: "2026-11-05",
        frequency: "daily",
        id: "EFFR",
        lastDate: "2026-11-06",
        name: "EFFR",
        pointCount: 2,
        source: "federal_reserve",
        unit: "percent",
        updatedAt: NOW,
      },
    ]);
    repos.openbb.macroPoints.mockResolvedValue([
      { date: "2026-11-05", seriesId: "EFFR", value: 3.88 },
      { date: "2026-11-05", seriesId: "SOFR", value: 3.9 },
    ]);
    const macro = await client.openbb.macro({
      from: "2026-11-01",
      ids: ["EFFR"],
    });
    expect(macro.series[0]?.points).toEqual([
      { date: "2026-11-05", value: 3.88 },
    ]);
    expect(macro.from).toBe("2026-11-01");
    expect((await client.openbb.macro({})).from).toBe("2025-10-04");
    expect(repos.openbb.macroSeries).toHaveBeenLastCalledWith(null);
    expect(repos.openbb.macroPoints).toHaveBeenLastCalledWith(
      ["EFFR"],
      "2025-10-04"
    );

    expect(await client.openbb.events({})).toEqual({
      events: [],
      from: "2026-11-01",
      to: "2026-12-08",
    });
    await client.openbb.events({
      from: "2026-11-02",
      kinds: ["fomc_statement"],
      to: "2026-11-03",
    });
    expect(repos.openbb.events).toHaveBeenLastCalledWith(
      "2026-11-02",
      "2026-11-03",
      ["fomc_statement"]
    );
    // A lone `from` after the default end gets its own 30-day window; an earlier one keeps it.
    expect(await client.openbb.events({ from: "2027-03-01" })).toMatchObject({
      from: "2027-03-01",
      to: "2027-03-31",
    });
    expect(await client.openbb.events({ from: "2026-10-01" })).toMatchObject({
      to: "2026-12-08",
    });
    await expectCode(
      client.openbb.macro({ from: "1899-12-31" }),
      "BAD_REQUEST"
    );
    await expectCode(
      client.openbb.factors({ frequency: "daily", from: "1850-01-01" }),
      "BAD_REQUEST"
    );

    repos.openbb.shortVolume.mockResolvedValue([
      {
        date: "2026-11-06",
        shortExemptVolume: 0,
        shortVolume: 25,
        symbol: "SPY",
        totalVolume: 100,
      },
      {
        date: "2026-11-05",
        shortExemptVolume: 0,
        shortVolume: 0,
        symbol: "SPY",
        totalVolume: 0,
      },
    ]);
    const shorts = await client.openbb.shorts({ symbol: " spy " });
    expect(shorts.symbol).toBe("SPY");
    expect(shorts.from).toBe("2026-09-09");
    expect(shorts.shortVolume.map((row) => row.shortRatio)).toEqual([
      0.25,
      null,
    ]);

    const ftd = {
      cusip: "78462F103",
      price: 1,
      quantity: 5,
      settlementDate: "2026-10-15",
      symbol: "SPY",
    };
    repos.openbb.ftd.mockResolvedValue([
      ftd,
      { ...ftd, settlementDate: "2026-10-14" },
    ]);
    repos.openbb.cusipsForSymbol.mockResolvedValue(["78462F103", "78462F999"]);
    const sec = await client.openbb.sec({ symbol: "SPY" });
    expect(repos.openbb.holdings13f).toHaveBeenCalledWith("SPY", [
      "78462F103",
      "78462F999",
    ]);
    expect(repos.openbb.holdings13fOfFilings).toHaveBeenCalledWith([], "SPY", [
      "78462F103",
      "78462F999",
    ]);
    expect(sec.changes13f).toEqual([]);
    const book = (periodEnding: string, accessionNumber: string) => ({
      accessionNumber,
      filedOn: "2026-11-14",
      filerCik: "1067983",
      filerName: "BERKSHIRE HATHAWAY INC",
      periodEnding,
      rows: 1,
    });
    repos.openbb.sec13fFilings.mockResolvedValue([
      book("2026-09-30", "0001193125-26-000002"),
      book("2026-06-30", "0001193125-26-000001"),
    ]);
    repos.openbb.holdings13fOfFilings.mockResolvedValue([
      {
        accessionNumber: "0001193125-26-000002",
        assetClass: null,
        cusip: "78462F103",
        filedOn: "2026-11-14",
        filerCik: "1067983",
        filerName: "BERKSHIRE HATHAWAY INC",
        issuer: "SPDR S&P 500",
        optionType: "",
        periodEnding: "2026-09-30",
        shares: 5,
        symbol: "SPY",
        value: 3000,
        weight: null,
      },
    ]);
    const changed = await client.openbb.sec({ symbol: "SPY" });
    expect(repos.openbb.holdings13fOfFilings).toHaveBeenLastCalledWith(
      ["0001193125-26-000002", "0001193125-26-000001"],
      "SPY",
      ["78462F103", "78462F999"]
    );
    expect(changed.changes13f).toMatchObject([
      { change: "new", period: "2026-09-30", previousPeriod: "2026-06-30" },
    ]);
    expect(repos.openbb.secFilings).toHaveBeenCalledWith("SPY", 25);
    expect(repos.openbb.insiderTrades).toHaveBeenCalledWith("SPY", 50);
    expect(sec.ftd).toHaveLength(2);

    expect((await client.openbb.factors({ frequency: "monthly" })).from).toBe(
      "2016-11-07"
    );
    expect(repos.openbb.factors).toHaveBeenLastCalledWith(
      "monthly",
      "2016-11-07"
    );
    expect((await client.openbb.factors({ frequency: "daily" })).from).toBe(
      "2025-10-04"
    );
    expect(
      await client.openbb.factors({ frequency: "daily", from: "2026-01-01" })
    ).toEqual({
      frequency: "daily",
      from: "2026-01-01",
      rows: [],
    });
  });

  it("names the quarter before each quarter end", () => {
    expect(
      ["2026-03-31", "2026-06-30", "2026-09-30", "2026-12-31"].map(
        openbbQuarterBefore
      )
    ).toEqual(["2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"]);
  });

  it("computes 13F changes between consecutive full books only", () => {
    const filing = (
      filerCik: string,
      periodEnding: string,
      accessionNumber: string,
      filedOn: string
    ) => ({
      accessionNumber,
      filedOn,
      filerCik,
      filerName: `Filer ${filerCik}`,
      periodEnding,
      rows: 1,
    });
    const books = openbbNewest13fBooks([
      filing("1", "2026-09-30", "0000000001-26-000003", "2026-11-14"),
      filing("1", "2026-06-30", "0000000001-26-000002", "2026-08-14"),
      // A later original for the same period: the earliest filing (the one sec-13f picks) is used.
      filing("1", "2026-06-30", "0000000001-26-000009", "2026-08-20"),
      filing("1", "2026-03-31", "0000000001-26-000001", "2026-05-14"),
      // One book only: no change.
      filing("2", "2026-09-30", "0000000002-26-000001", "2026-11-10"),
      // Not consecutive (a quarter is missing): no change.
      filing("3", "2026-09-30", "0000000003-26-000002", "2026-11-10"),
      filing("3", "2026-03-31", "0000000003-26-000001", "2026-05-10"),
    ]);
    expect(books.get("1")?.map((book) => book.accessionNumber)).toEqual([
      "0000000001-26-000003",
      "0000000001-26-000002",
    ]);
    const row = (
      accessionNumber: string,
      cusip: string,
      optionType: "" | "call" | "put",
      shares: number | null,
      value: number
    ) => ({
      accessionNumber,
      assetClass: null,
      cusip,
      filedOn: null,
      filerCik: "1",
      filerName: "Filer 1",
      issuer: `Issuer ${cusip}`,
      optionType,
      periodEnding: "2026-09-30",
      shares,
      symbol: null,
      value,
      weight: null,
    });
    const now = "0000000001-26-000003";
    const before = "0000000001-26-000002";
    const changes = openbb13fChanges(books, [
      row(now, "AAAAAAAA1", "", 20, 2000),
      row(before, "AAAAAAAA1", "", 10, 900),
      row(now, "AAAAAAAA1", "call", 5, 100),
      row(before, "AAAAAAAA1", "call", 10, 150),
      row(now, "AAAAAAAA1", "put", null, 50),
      row(before, "AAAAAAAA1", "put", 3, 50),
      row(now, "BBBBBBBB2", "", 1, 10),
      row(before, "CCCCCCCC3", "", 7, 700),
      row("0000000002-26-000001", "AAAAAAAA1", "", 1, 1),
    ]);
    expect(
      changes.map((change) => [change.cusip, change.optionType, change.change])
    ).toEqual([
      ["AAAAAAAA1", "", "added"],
      ["CCCCCCCC3", "", "sold"],
      ["AAAAAAAA1", "call", "reduced"],
      ["AAAAAAAA1", "put", "unchanged"],
      ["BBBBBBBB2", "", "new"],
    ]);
    expect(changes[0]).toEqual({
      accessionNumber: now,
      change: "added",
      cusip: "AAAAAAAA1",
      delayDays: 45,
      filedOn: "2026-11-14",
      filerCik: "1",
      filerName: "Filer 1",
      issuer: "Issuer AAAAAAAA1",
      optionType: "",
      period: "2026-09-30",
      previousPeriod: "2026-06-30",
      previousShares: 10,
      previousValue: 900,
      shares: 20,
      value: 2000,
    });
    expect(changes[1]).toMatchObject({ shares: null, value: null });
    expect(changes[4]).toMatchObject({
      previousShares: null,
      previousValue: null,
    });
    // Ties in size sort by filer, CUSIP and option type.
    const tied = openbb13fChanges(books, [
      row(now, "BBBBBBBB2", "put", 1, 5),
      row(now, "BBBBBBBB2", "call", 1, 5),
      row(now, "AAAAAAAA1", "call", 1, 5),
    ]);
    expect(tied.map((change) => `${change.cusip}${change.optionType}`)).toEqual(
      ["AAAAAAAA1call", "BBBBBBBB2call", "BBBBBBBB2put"]
    );
    expect(openbb13fChanges(new Map([["9", []]]), [])).toEqual([]);
  });

  it("uses the real clock when no test clock is set", async () => {
    const repos = fakes();
    const result = await clientFor({ fakes: repos }).openbb.events({});
    expect(result.from < result.to).toBe(true);
  });
});

describe("openbb Form 4", () => {
  const filingRow = {
    acceptedAt: "2026-11-05T16:30:12-05:00",
    accessionNumber: "0000900001-26-000001",
    formType: "4" as const,
    indexDay: "2026-11-05",
    issuerCik: "800001",
    issuerName: "Example Widgets Inc",
    issuerSymbol: "EXW",
    parserVersion: "form4.v1",
    periodOfReport: "2026-11-03",
    plan10b51: true,
    reason: null,
    rowCount: 1,
    status: "parsed" as const,
    url: "https://www.sec.gov/Archives/edgar/data/900001/000090000126000001/0000900001-26-000001-index.htm",
  };

  it("stores ledger rows with a parsed acceptance time", async () => {
    const repos = fakes();
    const client = clientFor({ apiKey: PLAINTEXT, fakes: repos });
    expect(
      await client.openbb.ingest({
        batch: {
          rows: [
            filingRow,
            {
              ...filingRow,
              acceptedAt: null,
              accessionNumber: "0000900003-26-000003",
              issuerCik: null,
              reason: "no_xml",
              rowCount: 0,
              status: "unparsed",
            },
          ],
          table: "sec_form4_filings",
        },
        job: "sec-form4",
      })
    ).toEqual({ received: 2, table: "sec_form4_filings", written: 2 });
    const [table, rows] = repos.openbb.upsertRows.mock.calls[0] ?? [];
    expect(table).toBe("sec_form4_filings");
    expect(rows).toMatchObject([
      { acceptedAt: new Date("2026-11-05T21:30:12.000Z") },
      { acceptedAt: null },
    ]);
  });

  it("serves the Form 4 state to a write key only", async () => {
    const repos = fakes();
    const input = { from: "2026-10-01", to: "2026-11-08" };
    await expectCode(
      clientFor({ fakes: repos }).openbb.form4State(input),
      "FORBIDDEN"
    );
    expect(
      await clientFor({ apiKey: PLAINTEXT, fakes: repos }).openbb.form4State(
        input
      )
    ).toEqual({ completeDays: [], doneAccessions: [], layoutUnknown: [] });
    expect(repos.openbb.form4State).toHaveBeenCalledWith(
      "2026-10-01",
      "2026-11-08",
      200_000
    );
    repos.openbb.form4State.mockRejectedValueOnce(new Error("too many"));
    await expectCode(
      clientFor({ apiKey: PLAINTEXT, fakes: repos }).openbb.form4State(input),
      "STORAGE_ERROR"
    );
    repos.openbb.form4State.mockRejectedValueOnce("odd");
    await expectCode(
      clientFor({ apiKey: PLAINTEXT, fakes: repos }).openbb.form4State(input),
      "STORAGE_ERROR"
    );
    await expectCode(
      clientFor({ apiKey: PLAINTEXT, fakes: repos }).openbb.form4State({
        from: "2026-11-08",
        to: "2026-10-01",
      }),
      "BAD_REQUEST"
    );
    await expectCode(
      clientFor({ apiKey: PLAINTEXT, fakes: repos }).openbb.form4State({
        from: "2025-01-01",
        to: "2026-11-08",
      }),
      "BAD_REQUEST"
    );
  });

  const run = (finishedAt: string, status: "ok" | "partial" | "failed") => ({
    finishedAt: new Date(finishedAt),
    status,
  });

  it("lists insider clusters with coverage and the overdue rules", async () => {
    setOpenbbClockForTesting(() => NOW);
    const repos = fakes();
    const at = new Date("2026-11-06T21:00:00Z");
    repos.openbb.insiderPurchases.mockResolvedValue({
      owners: ["1", "2", "3"].map((cik) => ({
        accessionNumber: `000090000${cik}-26-000001`,
        officerTitle: null,
        ownerCik: cik,
        ownerName: `Person ${cik}`,
      })),
      purchases: ["1", "2", "3"].map((cik) => ({
        acceptedAt: at,
        accessionNumber: `000090000${cik}-26-000001`,
        issuerCik: "800001",
        issuerName: "Example Widgets Inc",
        issuerSymbol: "EXW",
        plan10b51: null,
        price: 10,
        shares: 10,
        url: "https://www.sec.gov/a",
      })),
    });
    repos.openbb.lastRunsFor.mockResolvedValue([
      {
        job: "sec-form4",
        latest: run("2026-11-08T14:00:00Z", "partial"),
        latestUsable: run("2026-11-08T14:00:00Z", "partial"),
      },
    ]);
    repos.openbb.form4IndexDays.mockResolvedValue([
      { complete: true, indexDay: "2026-11-06" },
      { complete: false, indexDay: "2026-11-05" },
    ]);
    const client = clientFor({
      apiKey: PLAINTEXT,
      fakes: repos,
      keyAccess: "read",
    });
    const result = await client.openbb.insiderClusters({});
    expect(result.days).toBe(7);
    expect(result.clusters).toHaveLength(1);
    expect(result.coverage).toEqual({
      incompleteDays: ["2026-11-05"],
      lastOkAt: "2026-11-08T14:00:00.000Z",
      lastRunAt: "2026-11-08T14:00:00.000Z",
      lastStatus: "partial",
      newestCompleteDay: "2026-11-06",
      overdue: true,
    });
    expect(repos.openbb.insiderPurchases).toHaveBeenCalledWith(
      new Date("2026-10-22T15:00:00.000Z")
    );
    expect(repos.openbb.form4IndexDays).toHaveBeenCalledWith("2026-09-29");

    // Yesterday incomplete: overdue only from 10:00 New York time.
    repos.openbb.form4IndexDays.mockResolvedValue([
      { complete: false, indexDay: "2026-11-07" },
      { complete: true, indexDay: "2026-11-06" },
    ]);
    setOpenbbClockForTesting(() => new Date("2026-11-08T14:00:00Z"));
    expect(
      (await client.openbb.insiderClusters({ days: 14 })).coverage.overdue
    ).toBe(false);
    setOpenbbClockForTesting(() => new Date("2026-11-08T15:00:00Z"));
    expect((await client.openbb.insiderClusters({})).coverage.overdue).toBe(
      true
    );

    // No usable run, or one older than 30 hours: overdue; no runs at all: nulls.
    repos.openbb.form4IndexDays.mockResolvedValue([]);
    repos.openbb.lastRunsFor.mockResolvedValue([
      {
        job: "sec-form4",
        latest: run("2026-11-08T14:00:00Z", "failed"),
        latestUsable: run("2026-11-07T08:00:00Z", "ok"),
      },
    ]);
    expect((await client.openbb.insiderClusters({})).coverage.overdue).toBe(
      true
    );
    repos.openbb.lastRunsFor.mockResolvedValue([
      { job: "sec-form4", latest: null, latestUsable: null },
    ]);
    expect((await client.openbb.insiderClusters({})).coverage).toEqual({
      incompleteDays: [],
      lastOkAt: null,
      lastRunAt: null,
      lastStatus: null,
      newestCompleteDay: null,
      overdue: true,
    });
    repos.openbb.form4IndexDays.mockResolvedValue([
      { complete: true, indexDay: "2026-11-06" },
    ]);
    repos.openbb.lastRunsFor.mockResolvedValue([]);
    repos.openbb.lastRunsFor.mockResolvedValueOnce([
      {
        job: "sec-form4",
        latest: run("2026-11-08T14:00:00Z", "ok"),
        latestUsable: run("2026-11-08T14:00:00Z", "ok"),
      },
    ]);
    expect((await client.openbb.insiderClusters({})).coverage.overdue).toBe(
      false
    );
    expect((await client.openbb.insiderClusters({})).coverage.lastRunAt).toBe(
      null
    );
  });
});

describe("openbb.ivHistory", () => {
  it("loads rolling proxy history for Core 7 ETFs, skips loadSeries for non-Core-7 tickers, and supports OpenAPI GET coercion", async () => {
    const repos = fakes();
    const dates = Array.from({ length: 320 }, (_, index) =>
      new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10)
    );
    const closes = dates.map(
      (_, index) => 14 + (index % 30) * 0.3 + index * 0.01
    );
    const columns: MarketDailyColumns = {
      adjClose: dates.map(() => null),
      close: closes,
      dates,
      high: dates.map(() => null),
      low: dates.map(() => null),
      open: dates.map(() => null),
    };
    repos.series.loadSeries.mockResolvedValue(new Map([["VIX", columns]]));
    setOpenbbClockForTesting(() => new Date("2026-11-08T15:00:00Z"));

    const client = clientFor({
      apiKey: PLAINTEXT,
      fakes: repos,
      keyAccess: "read",
    });

    // Core 7 ETF with read key, lowercase symbol, default 252 horizon.
    const spy = await client.openbb.ivHistory({ symbol: " spy " });
    expect(spy.symbol).toBe("SPY");
    expect(spy.basis).toBe("vol_index_proxy");
    expect(spy.proxyIndex).toBe("VIX");
    expect(spy.requestedSessions).toBe(252);
    expect(spy.points).toHaveLength(69);
    expect(repos.openbb.optionIvDaily).toHaveBeenCalledWith(["SPY"], null, 503);
    expect(repos.series.loadSeries).toHaveBeenCalledWith(["VIX"], {
      from: "2024-07-26",
    });

    // Explicit asOf and 63-session horizon.
    const spyAsOf = await client.openbb.ivHistory({
      asOf: "2026-11-06",
      sessions: 63,
      symbol: "SPY",
    });
    expect(spyAsOf.requestedSessions).toBe(63);
    expect(spyAsOf.points).toHaveLength(63);
    expect(repos.openbb.optionIvDaily).toHaveBeenLastCalledWith(
      ["SPY"],
      "2026-11-06",
      314
    );
    expect(repos.series.loadSeries).toHaveBeenLastCalledWith(["VIX"], {
      from: "2025-05-22",
      to: "2026-11-06",
    });

    // Non-Core-7 ticker skips loadSeries completely and returns explicit basis: null.
    repos.series.loadSeries.mockClear();
    const nvda = await client.openbb.ivHistory({ symbol: "NVDA" });
    expect(repos.series.loadSeries).not.toHaveBeenCalled();
    expect(nvda.basis).toBeNull();
    expect(nvda.proxy).toBeNull();
    expect(nvda.points).toEqual([]);
    expect(nvda.reason).toContain("No Cboe volatility-index proxy for NVDA");

    // OpenAPI GET query string coercion (`sessions=63` arrives as a string).
    const req = new Request(
      "https://darkfactory.localhost/api/openapi/openbb/iv-history?symbol=spy&sessions=63",
      { method: "GET" }
    );
    const repositories: Repositories = {
      addresses: {} as Repositories["addresses"],
      adminUsers: {} as Repositories["adminUsers"],
      dashboard: {} as Repositories["dashboard"],
      featureItems: {} as Repositories["featureItems"],
      marketBars: repos.bars as unknown as MarketBarsRepository,
      marketDailySeries: repos.series as unknown as MarketDailySeriesRepository,
      openbb: repos.openbb as unknown as OpenbbRepository,
      profiles: {} as Repositories["profiles"],
      userPreferences: {} as Repositories["userPreferences"],
    };
    const ctx = createApiContext(req, {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      operatorEmails: ["owner@domain.test"],
      priceAlertsNtfy: null,
      repositories,
      requestId: "openapi-iv-history-1",
      requireRole: async () => {
        throw denied();
      },
      requireSession: async () => session("owner", "owner@domain.test"),
    });
    const response = await handleOpenApiRequest(req, ctx);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      basis: string;
      points: unknown[];
      requestedSessions: number;
      symbol: string;
    };
    expect(body.symbol).toBe("SPY");
    expect(body.requestedSessions).toBe(63);
    expect(body.basis).toBe("vol_index_proxy");
    expect(body.points).toHaveLength(63);
  });

  it("maps MarketDailySeriesInputError to BAD_REQUEST and rethrows unexpected errors", async () => {
    const repos = fakes();
    repos.series.loadSeries.mockRejectedValueOnce(
      new MarketDailySeriesInputError("bad date range")
    );
    const client = clientFor({ fakes: repos });
    await expectCode(client.openbb.ivHistory({ symbol: "SPY" }), "BAD_REQUEST");

    repos.series.loadSeries.mockRejectedValueOnce(new Error("db offline"));
    await expect(client.openbb.ivHistory({ symbol: "SPY" })).rejects.toThrow();

    await expectCode(
      clientFor({}).openbb.ivHistory({ symbol: "SPY" }),
      "STORAGE_ERROR"
    );
  });
});

describe("openbb.changes13f and openbb.status overdue", () => {
  it("returns market-wide 13F changes with delayDays and coverage (fresh and overdue)", async () => {
    const repos = fakes();
    setOpenbbClockForTesting(() => new Date("2026-11-23T16:00:00.000Z"));
    repos.openbb.changes13fMarket.mockResolvedValueOnce([
      {
        accessionNumber: "0001193125-26-000001",
        change: "new",
        cusip: "037833100",
        filedOn: "2026-11-11",
        filerCik: "1067983",
        filerName: "Berkshire Hathaway",
        issuer: "Apple Inc.",
        optionType: "",
        period: "2026-09-30",
        previousPeriod: "2026-06-30",
        previousShares: null,
        previousValue: null,
        shares: 1000,
        symbol: "AAPL",
        value: 225_000,
      },
    ]);
    repos.openbb.sec13fFilings.mockResolvedValueOnce([
      {
        accessionNumber: "0001193125-26-000001",
        filedOn: "2026-11-11",
        filerCik: "1067983",
        filerName: "Berkshire Hathaway",
        periodEnding: "2026-09-30",
        rows: 89,
      },
      {
        accessionNumber: "0001193125-26-000000",
        filedOn: "2026-08-14",
        filerCik: "1067983",
        filerName: "Berkshire Hathaway",
        periodEnding: "2026-06-30",
        rows: 85,
      },
      {
        accessionNumber: "0001193125-26-000002",
        filedOn: "2026-11-10",
        filerCik: "1350694",
        filerName: "Bridgewater",
        periodEnding: "2026-09-30",
        rows: 500,
      },
    ]);
    repos.openbb.lastRunsFor.mockResolvedValueOnce([
      {
        job: "sec-13f",
        latest: {
          error: null,
          finishedAt: new Date("2026-11-23T12:00:00.000Z"),
          id: "r1",
          job: "sec-13f",
          openbbVersion: "4.0",
          rowsReceived: 10,
          rowsWritten: 10,
          startedAt: new Date("2026-11-23T11:59:00.000Z"),
          status: "ok",
          warnings: [],
        },
        latestUsable: {
          error: null,
          finishedAt: new Date("2026-11-23T12:00:00.000Z"),
          id: "r1",
          job: "sec-13f",
          openbbVersion: "4.0",
          rowsReceived: 10,
          rowsWritten: 10,
          startedAt: new Date("2026-11-23T11:59:00.000Z"),
          status: "ok",
          warnings: [],
        },
      },
    ]);
    const client = clientFor({ fakes: repos });
    const res = await client.openbb.changes13f({ ticker: " aapl " });
    expect(repos.openbb.changes13fMarket).toHaveBeenCalledWith({
      change: "all",
      limit: 50,
      ticker: "AAPL",
    });
    expect(res.changes[0]?.delayDays).toBe(42);
    expect(res.coverage.filersWithTwoBooks).toBe(1);
    expect(res.coverage.totalFilers).toBe(2);
    expect(res.coverage.overdue).toBe(false);

    // Blank ticker coerces to undefined; stale run sets overdueSince
    repos.openbb.lastRunsFor.mockResolvedValueOnce([
      {
        job: "sec-13f",
        latest: {
          error: null,
          finishedAt: new Date("2026-11-18T12:00:00.000Z"),
          id: "r2",
          job: "sec-13f",
          openbbVersion: "4.0",
          rowsReceived: 10,
          rowsWritten: 10,
          startedAt: new Date("2026-11-18T11:59:00.000Z"),
          status: "ok",
          warnings: [],
        },
        latestUsable: {
          error: null,
          finishedAt: new Date("2026-11-18T12:00:00.000Z"),
          id: "r2",
          job: "sec-13f",
          openbbVersion: "4.0",
          rowsReceived: 10,
          rowsWritten: 10,
          startedAt: new Date("2026-11-18T11:59:00.000Z"),
          status: "ok",
          warnings: [],
        },
      },
    ]);
    const stale = await client.openbb.changes13f({ ticker: "   " });
    expect(repos.openbb.changes13fMarket).toHaveBeenLastCalledWith({
      change: "all",
      limit: 50,
      ticker: null,
    });
    expect(stale.coverage.overdue).toBe(true);
    expect(stale.coverage.overdueSince).toBe("2026-11-21T12:00:00.000Z");

    // No sec-13f run yet -> lastOkAt/lastRunAt/lastStatus null, overdue true
    repos.openbb.lastRunsFor.mockResolvedValueOnce([]);
    const noRun = await client.openbb.changes13f({});
    expect(noRun.coverage.lastOkAt).toBeNull();
    expect(noRun.coverage.lastRunAt).toBeNull();
    expect(noRun.coverage.lastStatus).toBeNull();
    expect(noRun.coverage.overdue).toBe(true);

    // Non-empty symbol in insiderClusters passes trimmed uppercase symbol
    const bySym = await client.openbb.insiderClusters({ symbol: " nvda " });
    expect(bySym.clusters).toEqual([]);

    // Empty symbol in insiderClusters coerces cleanly to undefined
    const clusters = await client.openbb.insiderClusters({ symbol: "  " });
    expect(clusters.clusters).toEqual([]);
  });

  it("includes per-source overdue fields in openbb.status", async () => {
    const repos = fakes();
    setOpenbbClockForTesting(() => new Date("2026-11-23T16:00:00.000Z"));
    const status = await clientFor({ fakes: repos }).openbb.status({});
    expect(status.checkedAt.toISOString()).toBe("2026-11-23T16:00:00.000Z");
    expect(status.sources.length).toBeGreaterThanOrEqual(OPENBB_JOBS.length);
    expect(status.overdueCount).toBe(
      status.sources.filter((s) => s.overdue).length
    );

    // With flow repository attached, openbb.status also evaluates market_premium + SPY flow samples
    const withFlow = clientFor({
      fakes: repos,
      flow: {
        latestSamples: vi.fn(async () => ({ latest: [], latestOk: [] })),
        marketPremiumLedger: vi.fn(async () => []),
      },
    });
    const flowStatus = await withFlow.openbb.status({});
    expect(flowStatus.sources.some((s) => s.kind === "flow")).toBe(true);
  });

  it("ingests and serves fundamentals, dividends and aisVessels (LSE data-gap feeds)", async () => {
    const repos = fakes();
    const writer = clientFor({
      apiKey: PLAINTEXT,
      fakes: repos,
      keyAccess: "write",
    });
    const aisRow = {
      callSign: "CQIG7",
      cogDegrees: 204.6,
      coverageRegion: "baltic_nordic" as const,
      destination: "HULL",
      draughtMeters: 5.9,
      headingDegrees: 204,
      imo: 9_101_144,
      isMoving: true,
      latitude: 57.949_127,
      longitude: 20.228_992,
      mmsi: "255805955",
      navStatus: 0,
      observedAt: "2026-11-28T21:00:00.000Z",
      shipCategory: "cargo" as const,
      shipTypeCode: 70,
      sogKnots: 12.3,
      source: "digitraffic" as const,
      vesselName: "ODIN",
    };
    const ingestAis = await writer.openbb.ingest({
      batch: {
        rows: [aisRow],
        table: "ais_vessels",
      },
      job: "ais-vessels",
    });
    expect(ingestAis).toEqual({
      received: 1,
      table: "ais_vessels",
      written: 1,
    });
    expect(repos.openbb.upsertRows).toHaveBeenCalledWith("ais_vessels", [
      expect.objectContaining({
        mmsi: "255805955",
        observedAt: new Date("2026-11-28T21:00:00.000Z"),
      }),
    ]);

    const reader = clientFor({ fakes: repos });
    repos.openbb.companyFundamentals.mockResolvedValueOnce([
      {
        accessionNumber: "0000320193-26-000026",
        cik: "320193",
        filedOn: "2026-11-03",
        fiscalPeriod: "FY",
        fiscalYear: 2026,
        formType: "10-K",
        metric: "revenue",
        periodEnd: "2026-09-26",
        source: "sec_edgar",
        symbol: "AAPL",
        unit: "USD",
        updatedAt: new Date("2026-11-28T21:00:00.000Z"),
        value: 478_834_000_000,
      },
    ]);
    const fundDefault = await reader.openbb.fundamentals({ symbol: "aapl" });
    expect(repos.openbb.companyFundamentals).toHaveBeenLastCalledWith(
      "AAPL",
      null,
      200
    );
    expect(fundDefault.rows).toHaveLength(1);
    expect(fundDefault.symbol).toBe("AAPL");

    await reader.openbb.fundamentals({
      formType: "10-K",
      limit: 25,
      symbol: "AAPL",
    });
    expect(repos.openbb.companyFundamentals).toHaveBeenLastCalledWith(
      "AAPL",
      "10-K",
      25
    );

    repos.openbb.corporateActions.mockResolvedValueOnce([
      {
        actionType: "dividend",
        amount: 0.27,
        currency: "USD",
        exDate: "2026-11-12",
        source: "yahoo",
        splitDenominator: null,
        splitNumerator: null,
        symbol: "AAPL",
        updatedAt: new Date("2026-11-28T21:00:00.000Z"),
      },
    ]);
    const divDefault = await reader.openbb.dividends({});
    expect(repos.openbb.corporateActions).toHaveBeenLastCalledWith(
      null,
      null,
      null,
      200
    );
    expect(divDefault.rows).toHaveLength(1);

    await reader.openbb.dividends({
      actionType: "split",
      from: "2024-01-01",
      limit: 10,
      symbol: "nvda",
    });
    expect(repos.openbb.corporateActions).toHaveBeenLastCalledWith(
      "NVDA",
      "split",
      "2024-01-01",
      10
    );

    repos.openbb.aisVessels.mockResolvedValueOnce([
      {
        ...aisRow,
        observedAt: new Date("2026-11-28T21:00:00.000Z"),
        updatedAt: new Date("2026-11-28T21:01:00.000Z"),
      },
    ]);
    const aisDefault = await reader.openbb.aisVessels({});
    expect(repos.openbb.aisVessels).toHaveBeenLastCalledWith(null, false, 200);
    expect(aisDefault.vessels).toHaveLength(1);
    expect(aisDefault.categoryCounts.cargo).toBe(1);
    expect(aisDefault.categoryCounts.tanker).toBe(0);
    expect(aisDefault.coverageRegion).toBe("baltic_nordic");
    expect(aisDefault.coverageNote).toContain("Digitraffic");

    await reader.openbb.aisVessels({
      category: "cargo",
      limit: 50,
      movingOnly: true,
    });
    expect(repos.openbb.aisVessels).toHaveBeenLastCalledWith("cargo", true, 50);
    expect(OpenbbAisVesselsInputSchema.parse({ movingOnly: "false" })).toEqual({
      movingOnly: false,
    });
    expect(OpenbbAisVesselsInputSchema.parse({ movingOnly: "0" })).toEqual({
      movingOnly: false,
    });
    expect(OpenbbAisVesselsInputSchema.parse({ movingOnly: "true" })).toEqual({
      movingOnly: true,
    });
    expect(OpenbbAisVesselsInputSchema.parse({ movingOnly: "1" })).toEqual({
      movingOnly: true,
    });
  });

  it("ingests and serves fomcDiff, secForensicDiff, ipoLockupCalendar, and shortSqueezeDilution", async () => {
    setOpenbbClockForTesting(() => new Date("2026-12-23T15:00:00.000Z"));
    const repos = fakes();
    const writer = clientFor({
      apiKey: PLAINTEXT,
      fakes: repos,
      keyAccess: "write",
    });
    const reader = clientFor({ fakes: repos });
    const sha = "a".repeat(64);
    const updatedAt = new Date("2026-12-23T14:00:00.000Z");

    const stmtRow = {
      bodySha256: sha,
      bodyText:
        "Inflation remains elevated and progress has stalled. Target range at 4-1/4 to 4-1/2 percent.",
      meetingDate: "2026-12-16",
      source: "federal_reserve" as const,
      sourceUrl:
        "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
      targetRateHigh: 4.5,
      targetRateLow: 4.25,
      title: "Federal Reserve issues FOMC statement",
      wordCount: 15,
    };
    const dotRow = {
      horizon: "2027",
      median: 3.9,
      meetingDate: "2026-12-16",
      rangeHigh: 4.4,
      rangeLow: 3.4,
      source: "federal_reserve" as const,
      sourceUrl:
        "https://www.federalreserve.gov/monetarypolicy/fomcprojtabl20261216.htm",
      variable: "fed_funds_rate" as const,
    };
    const forensicRow = {
      accessionNumber: "0000320193-26-000026",
      auditorChangeHits: 0,
      cik: "320193",
      excerpt: "Item 1A Risk Factors include supply chain risks.",
      filedOn: "2026-11-03",
      formType: "10-K" as const,
      goingConcernHits: 0,
      liquidityStressHits: 0,
      materialWeaknessHits: 1,
      offBalanceSheetHits: 0,
      relatedPartyHits: 0,
      reportDate: "2026-09-26",
      restatementHits: 0,
      secInquiryHits: 0,
      sectionKey: "auditor_controls" as const,
      sectionSha256: sha,
      source: "sec_edgar" as const,
      sourceUrl:
        "https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/aapl.htm",
      symbol: "AAPL",
      wordCount: 400,
    };
    const catalystRow = {
      accessionNumber: "0001999999-26-000001",
      catalystKind: "ipo_lockup_expiry" as const,
      cik: "1999999",
      companyName: "Example Tech Inc.",
      eventDate: "2026-12-28",
      filedOn: "2026-07-01",
      formType: "424B4" as const,
      lockupBasis: "explicit_prospectus" as const,
      lockupDays: 180,
      offeringAmountUsd: 250_000_000,
      sharesOffered: 12_500_000,
      source: "sec_edgar" as const,
      sourceUrl:
        "https://www.sec.gov/Archives/edgar/data/1999999/000199999926000001/d424b4.htm",
      summary: "180-day IPO lockup expiration.",
      symbol: "EXMP",
    };

    expect(
      await writer.openbb.ingest({
        batch: { rows: [stmtRow], table: "fomc_statements" },
        job: "fed-fomc-text",
      })
    ).toEqual({ received: 1, table: "fomc_statements", written: 1 });
    expect(
      await writer.openbb.ingest({
        batch: { rows: [dotRow], table: "fomc_dot_plot" },
        job: "fed-fomc-text",
      })
    ).toEqual({ received: 1, table: "fomc_dot_plot", written: 1 });
    expect(
      await writer.openbb.ingest({
        batch: { rows: [forensicRow], table: "sec_forensic_sections" },
        job: "sec-forensic-filings",
      })
    ).toEqual({ received: 1, table: "sec_forensic_sections", written: 1 });
    expect(
      await writer.openbb.ingest({
        batch: { rows: [catalystRow], table: "sec_equity_catalysts" },
        job: "sec-equity-catalysts",
      })
    ).toEqual({ received: 1, table: "sec_equity_catalysts", written: 1 });

    repos.openbb.fomcStatements.mockResolvedValueOnce([
      { ...stmtRow, updatedAt },
    ]);
    repos.openbb.fomcDotPlot.mockResolvedValueOnce([{ ...dotRow, updatedAt }]);
    const fomc = await reader.openbb.fomcDiff({});
    expect(fomc.researchOnly).toBe(true);
    expect(fomc.availableMeetings).toEqual(["2026-12-16"]);
    expect(fomc.dotPlotShift?.currentMeetingDate).toBe("2026-12-16");

    repos.openbb.secForensicSections.mockResolvedValueOnce([
      { ...forensicRow, updatedAt },
    ]);
    const forensic = await reader.openbb.secForensicDiff({
      formType: "10-K",
      symbol: "aapl",
    });
    expect(forensic.symbol).toBe("AAPL");
    expect(forensic.currentFiling?.accessionNumber).toBe(
      "0000320193-26-000026"
    );

    repos.openbb.secEquityCatalysts.mockResolvedValueOnce([
      { ...catalystRow, updatedAt },
    ]);
    const cal = await reader.openbb.ipoLockupCalendar({
      fromDate: "2026-12-01",
      kinds: "ipo_lockup_expiry",
      limit: 50,
      symbol: "exmp",
      toDate: "2027-02-01",
    });
    expect(cal.items).toHaveLength(1);
    expect(cal.items[0]?.urgency).toBe("imminent_7d");

    // Default arguments path for ipoLockupCalendar
    repos.openbb.secEquityCatalysts.mockResolvedValueOnce([]);
    const emptyCal = await reader.openbb.ipoLockupCalendar({});
    expect(emptyCal.items).toHaveLength(0);

    // Default formType path for secForensicDiff
    repos.openbb.secForensicSections.mockResolvedValueOnce([]);
    const emptyForensic = await reader.openbb.secForensicDiff({
      symbol: "MSFT",
    });
    expect(emptyForensic.severity).toBe("insufficient_data");

    repos.openbb.shortInterest.mockResolvedValueOnce([
      {
        avgDailyVolume: 1_000_000,
        daysToCover: 6,
        previousShortInterest: 5_000_000,
        settlementDate: "2026-12-15",
        shortInterest: 6_000_000,
        symbol: "EXMP",
      },
    ]);
    repos.openbb.secEquityCatalysts.mockResolvedValueOnce([
      { ...catalystRow, updatedAt },
    ]);
    const squeeze = await reader.openbb.shortSqueezeDilution({
      symbol: "exmp",
    });
    expect(squeeze.symbol).toBe("EXMP");
    expect(squeeze.researchOnly).toBe(true);
    expect(squeeze.metrics.daysToCover).toBe(6);
    expect(squeeze.metrics.upcomingLockupDays).toBe(5);
    // An IPO prospectus alone does not prove that S-3 and 424B5 filings were read.
    expect(squeeze.metrics.activeShelfOrAtmCount).toBeNull();
    expect(squeeze.missingSignals).toContain("sec_equity_catalysts");
    expect(squeeze.note).toContain("No stored S-3 or 424B5");
  });
});
