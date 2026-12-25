import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import {
  DatabasePersistenceError,
  type OpenbbRepository,
  type Repositories,
  type ValuationScanRepository,
  type ValuationScanRowFilter,
  type ValuationScanRowRecord,
  type ValuationScanRun,
  type ValuationScanRunRecord,
  type ValuationScanStoredRow,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import type {
  ValuationScanCollectInput,
  ValuationScanCollectRow,
} from "./contracts/valuation-scan.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";

const NOW = new Date("2026-12-23T15:00:00.000Z");
const PLAINTEXT = "dfk_valuation_scan_test_key";

const denied = () =>
  new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: NOW,
    expiresAt: new Date("2026-12-24T15:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: NOW,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

/** In-memory repository with the filter semantics of the Postgres one. */
const createMemoryRepository = () => {
  const runs = new Map<string, ValuationScanRun>();
  const rows = new Map<string, ValuationScanStoredRow[]>();
  const repository = {
    latestRun: vi.fn(
      async () =>
        [...runs.values()].sort((a, b) => b.asOf.localeCompare(a.asOf))[0] ??
        null
    ),
    replaceRun: vi.fn(
      async (
        run: ValuationScanRunRecord,
        records: readonly ValuationScanRowRecord[],
        _keep: number
      ) => {
        runs.set(run.asOf, { ...run, stored: records.length });
        rows.set(
          run.asOf,
          records.map((record) => ({ ...record, asOf: run.asOf }))
        );
        return { stored: records.length };
      }
    ),
    rowsOf: vi.fn(async (asOf: string, filter: ValuationScanRowFilter) =>
      (rows.get(asOf) ?? [])
        .filter(
          (row) =>
            filter.lists.includes(row.list) &&
            row.priceToSales !== null &&
            row.priceToSales < filter.priceToSalesUnder &&
            (filter.marketCapUnder === null ||
              (row.marketCap ?? Number.POSITIVE_INFINITY) <
                filter.marketCapUnder)
        )
        .sort((a, b) => (a.priceToSales ?? 0) - (b.priceToSales ?? 0))
    ),
    sectorsOf: vi.fn(async (asOf: string, symbols: readonly string[]) =>
      (rows.get(asOf) ?? []).filter((row) => symbols.includes(row.symbol))
    ),
  } satisfies ValuationScanRepository;
  return { repository, rows, runs };
};

const purchase = (accessionNumber: string, day: string, issuerCik: string) => ({
  acceptedAt: new Date(`${day}T21:00:00.000Z`),
  accessionNumber,
  issuerCik,
  issuerName: null,
  issuerSymbol: null,
  plan10b51: false,
  price: 6,
  shares: 100,
  url: "https://www.sec.gov/a",
});

const owner = (accessionNumber: string, ownerCik: string) => ({
  accessionNumber,
  officerTitle: null,
  ownerCik,
  ownerName: ownerCik,
});

// SIF has a 3-person cluster buy; CAKE one purchase; MNST none.
const createOpenbb = (failing = false, runs = true) =>
  ({
    form4IndexDays: vi.fn(async () => [
      { complete: true, indexDay: "2026-12-22" },
    ]),
    insiderPurchases: vi.fn(async () => {
      if (failing) throw new Error("database down");
      return {
        owners: [
          owner("s1", "1"),
          owner("s2", "2"),
          owner("s3", "3"),
          owner("c1", "9"),
        ],
        purchases: [
          purchase("s1", "2026-12-15", "90168"),
          purchase("s2", "2026-12-16", "90168"),
          purchase("s3", "2026-12-17", "90168"),
          purchase("c1", "2026-12-18", "887596"),
        ],
      };
    }),
    lastRunsFor: vi.fn(async () =>
      runs
        ? [
            {
              job: "sec-form4",
              latest: { finishedAt: new Date("2026-12-23T03:00:00.000Z") },
              latestUsable: {
                finishedAt: new Date("2026-12-23T03:00:00.000Z"),
              },
            },
          ]
        : []
    ),
  }) as unknown as OpenbbRepository;

const clientFor = (
  options: Readonly<{
    repository?: ValuationScanRepository;
    openbb?: OpenbbRepository;
    apiKey?: string;
    /** Signed-in user; null = signed out. Only "owner" is an operator. */
    user?: string | null;
  }>
) => {
  const user = options.user === undefined ? "owner" : options.user;
  const repositories: Repositories = {
    addresses: {} as Repositories["addresses"],
    adminUsers: {} as Repositories["adminUsers"],
    dashboard: {} as Repositories["dashboard"],
    featureItems: {} as Repositories["featureItems"],
    profiles: {} as Repositories["profiles"],
    userPreferences: {} as Repositories["userPreferences"],
    ...(options.repository === undefined
      ? {}
      : { valuationScan: options.repository }),
    ...(options.openbb === undefined ? {} : { openbb: options.openbb }),
  };
  const agentApiKeys = {
    authenticate: vi.fn(async (headers: Headers) => {
      if (headers.get("x-api-key") !== PLAINTEXT) throw denied();
      return {
        access: "write",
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
        repositories,
        requestId: "request-1",
        requireRole: async () => {
          throw denied();
        },
        requireSession: async () => {
          if (user === null) throw denied();
          return session(user);
        },
      });
      return handleApiRequest(request, context);
    },
  });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: string,
  status: number
): Promise<void> => {
  try {
    await promise;
    throw new Error("Expected the oRPC call to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    expect(error).toMatchObject({ code, status });
  }
};

const row = (
  symbol: string,
  overrides: Partial<ValuationScanCollectRow> = {}
): ValuationScanCollectRow => ({
  balanceDate: "2026-09-30",
  cik: null,
  equity: 50,
  industry: null,
  longTermDebt: 5,
  longTermDebtReported: true,
  marketCap: 40,
  name: `${symbol} Inc`,
  netIncomeTtm: 2,
  price: 6.5,
  revenueTtm: 100,
  sector: null,
  symbol,
  ttmThrough: "2026-09-30",
  ...overrides,
});

const push = (): ValuationScanCollectInput => ({
  asOf: "2026-12-22",
  collectedAt: "2026-12-23T00:40:00.000Z",
  rows: [
    // P/S 0.4, full, small cap, cluster buy.
    row("SIF", { cik: "90168" }),
    // P/S 1.5, wide (debt), insider purchase, large cap.
    row("CAKE", {
      cik: "887596",
      equity: 50,
      longTermDebt: 40,
      marketCap: 6e9,
      revenueTtm: 4e9,
    }),
    // P/S 0.8, full, no insider purchase.
    row("MNST", { cik: "865752", marketCap: 80 }),
    // P/S 5: outside.
    row("CELH", { marketCap: 500 }),
    // No SEC match: undecided.
    row("NEWCO", { equity: null, revenueTtm: null }),
  ],
  source: "Nasdaq screener; SEC XBRL frames",
  universe: 7000,
});

describe("valuationScan.collect", () => {
  it("classifies each row and replaces the run of its date", async () => {
    const memory = createMemoryRepository();
    const client = clientFor({
      apiKey: PLAINTEXT,
      repository: memory.repository,
    });
    await expect(client.valuationScan.collect(push())).resolves.toEqual({
      asOf: "2026-12-22",
      counts: { full: 2, outside: 1, undecided: 1, wide: 1 },
      stored: 5,
    });
    expect(memory.repository.replaceRun).toHaveBeenCalledWith(
      expect.objectContaining({
        asOf: "2026-12-22",
        collectedAt: new Date("2026-12-23T00:40:00.000Z"),
        universe: 7000,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          list: "full",
          priceToSales: 0.4,
          symbol: "SIF",
        }),
      ]),
      10
    );
  });

  it("refuses an impossible or future asOf", async () => {
    const memory = createMemoryRepository();
    const client = clientFor({
      apiKey: PLAINTEXT,
      repository: memory.repository,
    });
    for (const asOf of ["2026-02-31", "2999-01-04"])
      await expectCode(
        client.valuationScan.collect({ ...push(), asOf }),
        "BAD_REQUEST",
        400
      );
    expect(memory.repository.replaceRun).not.toHaveBeenCalled();
  });

  it("refuses a session without an agent key and duplicate symbols", async () => {
    const memory = createMemoryRepository();
    await expectCode(
      clientFor({ repository: memory.repository }).valuationScan.collect(
        push()
      ),
      "FORBIDDEN",
      403
    );
    const client = clientFor({
      apiKey: PLAINTEXT,
      repository: memory.repository,
    });
    await expectCode(
      client.valuationScan.collect({
        ...push(),
        rows: [row("SIF"), row("SIF")],
      }),
      "BAD_REQUEST",
      400
    );
    expect(memory.repository.replaceRun).not.toHaveBeenCalled();
  });

  it("answers STORAGE_ERROR without a repository", async () => {
    await expectCode(
      clientFor({ apiKey: PLAINTEXT }).valuationScan.collect(push()),
      "STORAGE_ERROR",
      503
    );
  });
});

describe("valuationScan.list", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const seeded = async (openbb?: OpenbbRepository) => {
    const memory = createMemoryRepository();
    await clientFor({
      apiKey: PLAINTEXT,
      repository: memory.repository,
    }).valuationScan.collect(push());
    return clientFor({
      repository: memory.repository,
      ...(openbb === undefined ? {} : { openbb }),
    });
  };

  it("returns full and wide rows under P/S 2 with the insider flags and coverage", async () => {
    const result = await (await seeded(createOpenbb())).valuationScan.list({});
    expect(result.run).toMatchObject({
      asOf: "2026-12-22",
      collectedAt: "2026-12-23T00:40:00.000Z",
      counts: { full: 2, outside: 1, undecided: 1, wide: 1 },
      stored: 5,
    });
    expect(result.insider).toEqual({
      available: true,
      days: 30,
      lastOkAt: "2026-12-23T03:00:00.000Z",
      newestCompleteDay: "2026-12-22",
      overdue: false,
    });
    expect(result.matched).toBe(3);
    expect(result.rows.map((item) => item.symbol)).toEqual([
      "SIF",
      "MNST",
      "CAKE",
    ]);
    expect(result.rows[0]?.insider).toMatchObject({ buyers: 3, cluster: true });
    expect(result.rows[1]?.insider).toBeNull();
    expect(result.rows[2]?.insider).toMatchObject({
      buyers: 1,
      cluster: false,
    });
  });

  it("filters by P/S under 1, small caps, insider buying, cluster buys and the limit", async () => {
    const client = await seeded(createOpenbb());
    const cheap = await client.valuationScan.list({ priceToSalesUnder: "1" });
    expect(cheap.rows.map((item) => item.symbol)).toEqual(["SIF", "MNST"]);
    const small = await client.valuationScan.list({ smallCapOnly: true });
    expect(small.rows.map((item) => item.symbol)).toEqual(["SIF", "MNST"]);
    const buying = await client.valuationScan.list({ insider: "buying" });
    expect(buying.rows.map((item) => item.symbol)).toEqual(["SIF", "CAKE"]);
    const cluster = await client.valuationScan.list({ insider: "cluster" });
    expect(cluster.rows.map((item) => item.symbol)).toEqual(["SIF"]);
    const wide = await client.valuationScan.list({ list: "wide" });
    expect(wide.rows.map((item) => item.symbol)).toEqual(["CAKE"]);
    const full = await client.valuationScan.list({ limit: 1, list: "full" });
    expect(full.matched).toBe(2);
    expect(full.rows.map((item) => item.symbol)).toEqual(["SIF"]);
  });

  it("still lists rows when the Form 4 store is missing, failing or has no run", async () => {
    for (const openbb of [undefined, createOpenbb(true)]) {
      const result = await (await seeded(openbb)).valuationScan.list({});
      expect(result.insider).toMatchObject({ available: false, overdue: true });
      expect(result.rows.every((item) => item.insider === null)).toBe(true);
      expect(result.rows).toHaveLength(3);
    }
    const noRuns = await (
      await seeded(createOpenbb(false, false))
    ).valuationScan.list({});
    expect(noRuns.insider).toMatchObject({
      available: true,
      lastOkAt: null,
      overdue: true,
    });
  });

  it("returns an empty answer before the first run", async () => {
    const memory = createMemoryRepository();
    const result = await clientFor({
      repository: memory.repository,
    }).valuationScan.list({});
    expect(result).toMatchObject({ matched: 0, rows: [], run: null });
    expect(memory.repository.rowsOf).not.toHaveBeenCalled();
  });

  it("answers STORAGE_ERROR without a repository", async () => {
    await expectCode(
      clientFor({}).valuationScan.list({}),
      "STORAGE_ERROR",
      503
    );
  });

  it("marks a cluster that starts before the 30-day window and reads 10 days before it", async () => {
    const openbb = createOpenbb();
    const insiderPurchases = vi.mocked(openbb.insiderPurchases);
    insiderPurchases.mockResolvedValue({
      owners: [owner("e1", "1"), owner("e2", "2"), owner("i1", "3")],
      purchases: [
        purchase("e1", "2026-11-18", "90168"),
        purchase("e2", "2026-11-19", "90168"),
        purchase("i1", "2026-11-24", "90168"),
      ],
    });
    const result = await (await seeded(openbb)).valuationScan.list({});
    expect(insiderPurchases).toHaveBeenCalledWith(
      new Date("2026-11-13T15:00:00.000Z")
    );
    expect(result.rows[0]?.insider).toMatchObject({
      buyers: 1,
      cluster: true,
      filings: 1,
    });
  });

  it("maps database failures to STORAGE_ERROR and keeps other failures", async () => {
    const failing = (error: Error): ValuationScanRepository => ({
      latestRun: () => Promise.reject(error),
      replaceRun: () => Promise.reject(error),
      rowsOf: () => Promise.reject(error),
      sectorsOf: () => Promise.reject(error),
    });
    const storageFailure = failing(new DatabasePersistenceError("select"));
    await expectCode(
      clientFor({ repository: storageFailure }).valuationScan.list({}),
      "STORAGE_ERROR",
      503
    );
    await expectCode(
      clientFor({
        apiKey: PLAINTEXT,
        repository: storageFailure,
      }).valuationScan.collect(push()),
      "STORAGE_ERROR",
      503
    );
    await expectCode(
      clientFor({ repository: failing(new Error("bug")) }).valuationScan.list(
        {}
      ),
      "INTERNAL_SERVER_ERROR",
      500
    );
  });

  it("maps a failed row read to STORAGE_ERROR", async () => {
    const memory = createMemoryRepository();
    await clientFor({
      apiKey: PLAINTEXT,
      repository: memory.repository,
    }).valuationScan.collect(push());
    memory.repository.rowsOf.mockRejectedValueOnce(
      new DatabasePersistenceError("select")
    );
    await expectCode(
      clientFor({ repository: memory.repository }).valuationScan.list({}),
      "STORAGE_ERROR",
      503
    );
  });
});

describe("valuationScan.sectors", () => {
  it("answers for the symbols the newest run has, class shares in both forms", async () => {
    const memory = createMemoryRepository();
    const client = clientFor({
      apiKey: PLAINTEXT,
      repository: memory.repository,
    });
    await client.valuationScan.collect({
      ...push(),
      rows: [
        row("AAA", { industry: "Chips", sector: "Technology" }),
        row("BRK-B", { industry: "Insurance", sector: "Finance" }),
        row("BF.B", { sector: "Consumer Staples" }),
      ],
    });
    await expect(
      clientFor({ repository: memory.repository }).valuationScan.sectors({
        symbols: ["BRK.B", "BF-B", "AAA", "AAA", "SPY"],
      })
    ).resolves.toEqual({
      asOf: "2026-12-22",
      items: [
        { industry: "Insurance", sector: "Finance", symbol: "BRK.B" },
        { industry: null, sector: "Consumer Staples", symbol: "BF-B" },
        { industry: "Chips", sector: "Technology", symbol: "AAA" },
      ],
    });
  });

  it("answers an empty list before the first run and refuses more than 50 symbols", async () => {
    const memory = createMemoryRepository();
    const client = clientFor({ repository: memory.repository });
    await expect(
      client.valuationScan.sectors({ symbols: ["AAA"] })
    ).resolves.toEqual({ asOf: null, items: [] });
    expect(memory.repository.sectorsOf).not.toHaveBeenCalled();
    await expect(
      client.valuationScan.sectors({
        symbols: Array.from({ length: 51 }, () => "AAA"),
      })
    ).rejects.toMatchObject({ status: 400 });
  });

  it("is operator-only and closed to agent API keys", async () => {
    const memory = createMemoryRepository();
    const { repository } = memory;
    const input = { symbols: ["AAA"] };
    await expectCode(
      clientFor({ repository, user: null }).valuationScan.sectors(input),
      "UNAUTHORIZED",
      401
    );
    await expectCode(
      clientFor({ repository, user: "outsider" }).valuationScan.sectors(input),
      "FORBIDDEN",
      403
    );
    await expect(
      clientFor({
        apiKey: PLAINTEXT,
        repository,
        user: null,
      }).valuationScan.sectors(input)
    ).rejects.toBeInstanceOf(ORPCError);
    expect(repository.latestRun).not.toHaveBeenCalled();
  });

  it("maps a database failure to STORAGE_ERROR", async () => {
    const memory = createMemoryRepository();
    const client = clientFor({
      apiKey: PLAINTEXT,
      repository: memory.repository,
    });
    await client.valuationScan.collect(push());
    memory.repository.sectorsOf.mockRejectedValueOnce(
      new DatabasePersistenceError("select")
    );
    await expectCode(
      clientFor({ repository: memory.repository }).valuationScan.sectors({
        symbols: ["SIF"],
      }),
      "STORAGE_ERROR",
      503
    );
  });
});
