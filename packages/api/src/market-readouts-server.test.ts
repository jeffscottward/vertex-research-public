import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  MarketDailyColumns,
  MarketDailySeriesRepository,
  Repositories,
} from "@darkfactory/db/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import {
  readSpyGammaFlip,
  setMarketReadoutsOptionsForTesting,
} from "./server/market-readouts.ts";

// Monday 2026-12-14, 10:00 New York.
const NOW = new Date("2026-12-14T15:00:00.000Z");
const ENGINE = "http://127.0.0.1:3462";

const makeSession = (email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: email },
  session: {
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    id: `sess-${email}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId: email,
  },
  user: {
    createdAt: NOW,
    email,
    emailVerified: true,
    id: email,
    image: null,
    name: email,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const makeClient = (options: {
  agentApiKeyAccess?: "read";
  engineStatus?: string | null;
  repositories?: Partial<Repositories>;
  session?: SafeAuthSession | null;
}) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request: Request) => {
      const req =
        options.agentApiKeyAccess === undefined
          ? request
          : new Request(request, {
              headers: {
                ...Object.fromEntries(request.headers.entries()),
                "x-api-key": "test-read-key",
              },
            });
      const denied = () =>
        new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      const context = createApiContext(req, {
        ...(options.agentApiKeyAccess === undefined
          ? {}
          : {
              agentApiKeys: {
                authenticate: async () => ({
                  access: "read" as const,
                  apiKeyId: "key-1",
                  email: "operator@domain.test",
                  emailVerified: true,
                  role: "member" as const,
                  status: "active" as const,
                  userId: "operator-1",
                }),
                create: vi.fn(),
                list: vi.fn(),
                revoke: vi.fn(),
              },
            }),
        agentViewerEmails: ["viewer@domain.test"],
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        engineStatus: options.engineStatus ?? null,
        operatorEmails: ["operator@domain.test"],
        repositories: (options.repositories ?? {}) as Repositories,
        requestId: "req-readouts-1",
        requireRole: async () => {
          throw denied();
        },
        requireSession: async () => {
          if (!options.session) throw denied();
          return options.session;
        },
      });
      return handleApiRequest(req, context);
    },
  });

/** Rising closes on weekdays from 2022-12-14 to 2026-12-11 (enough for every readout). */
const columns = (base: number): MarketDailyColumns => {
  const dates: string[] = [];
  for (
    let t = Date.parse("2022-12-14T00:00:00Z");
    t <= Date.parse("2026-12-11T00:00:00Z");
    t += 86_400_000
  ) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6)
      dates.push(new Date(t).toISOString().slice(0, 10));
  }
  const close = dates.map((_date, index) => base + index * 0.1);
  return {
    adjClose: close,
    close,
    dates,
    high: close,
    low: close,
    open: close,
  };
};

const store = (
  loadSeries: MarketDailySeriesRepository["loadSeries"]
): Partial<Repositories> => ({
  marketDailySeries: { loadSeries } as unknown as MarketDailySeriesRepository,
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const gexRow = (symbol: "SPY" | "QQQ", spot: number | null) => ({
  callWall: null,
  fadeNote: null,
  flip: 580,
  netChex: null,
  netDex: null,
  netGex: null,
  netVex: null,
  notes: [],
  putWall: null,
  regime: null,
  spot,
  spotVsFlip: null,
  status: "ok",
  symbol,
  zeroDte: null,
});

const marketContext = (
  gex: unknown,
  generatedAt = Math.floor(NOW.getTime() / 1000) - 120
) => ({
  generatedAt,
  gex,
  macro: null,
  missing: [],
  news: null,
  schema: "vertex-market-context-v1",
  sections: { gex: null, macro: null, news: null },
});

const GEX_AS_OF = Math.floor(Date.parse("2026-12-11T21:00:00.000Z") / 1000);

afterEach(() => {
  setMarketReadoutsOptionsForTesting({});
});

describe("marketReadouts.get", () => {
  it("is operator-only and reads VXN, QQQ and SPY from four years back", async () => {
    const loadSeries = vi.fn(
      async () =>
        new Map([
          ["VXN", columns(20)],
          ["QQQ", columns(300)],
          ["SPY", columns(400)],
        ])
    );
    setMarketReadoutsOptionsForTesting({
      marketContext: {
        fetch: async () =>
          jsonResponse(
            marketContext({
              asOf: GEX_AS_OF,
              index: [gexRow("QQQ", 500), gexRow("SPY", 590)],
              label: null,
              oiSession: "2026-12-11",
            })
          ),
      },
      now: () => NOW,
    });

    await expect(
      makeClient({ session: null }).marketReadouts.get({})
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      makeClient({
        session: makeSession("stranger@domain.test"),
      }).marketReadouts.get({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    for (const client of [
      makeClient({
        engineStatus: ENGINE,
        repositories: store(loadSeries),
        session: makeSession("operator@domain.test"),
      }),
      makeClient({
        engineStatus: ENGINE,
        repositories: store(loadSeries),
        session: makeSession("viewer@domain.test"),
      }),
      makeClient({
        agentApiKeyAccess: "read",
        engineStatus: ENGINE,
        repositories: store(loadSeries),
      }),
    ]) {
      const output = await client.marketReadouts.get({});
      expect(output).toMatchObject({
        gradesAsOf: "2026-12-14",
        ndxCorrections: { asOf: "2026-12-11", year: 2026 },
        postMidterm: { anchorDate: "2026-09-30", state: "active" },
        qqqIvHv: { asOf: "2026-12-11", state: "at_or_above" },
        santaClaus: { season: 2026, state: "upcoming" },
        spyTrend: {
          gammaFlip: {
            asOf: "2026-12-11T21:00:00.000Z",
            flip: 580,
            reason: null,
            spot: 590,
            spotVsFlip: "above",
            stale: false,
          },
          state: "rising",
        },
        today: "2026-12-14",
      });
    }
    expect(loadSeries).toHaveBeenCalledWith(["VXN", "QQQ", "SPY"], {
      from: "2022-12-14",
    });
  });

  it("marks the readouts unavailable when the store is missing, fails or has no series", async () => {
    setMarketReadoutsOptionsForTesting({ now: () => NOW });
    const operator = makeSession("operator@domain.test");

    const missing = await makeClient({ session: operator }).marketReadouts.get(
      {}
    );
    expect(missing.qqqIvHv).toMatchObject({
      reason: "Daily series storage is not configured.",
      state: "unavailable",
    });
    expect(missing.spyTrend.gammaFlip.reason).toBe(
      "Market context is not configured."
    );

    const failing = await makeClient({
      repositories: store(async () => {
        throw new Error("postgres://secret-host/boom");
      }),
      session: operator,
    }).marketReadouts.get({});
    expect(failing.santaClaus.reason).toBe("Daily series read failed.");
    expect(JSON.stringify(failing)).not.toContain("secret-host");

    const emptyStore = await makeClient({
      repositories: store(
        async () => new Map([["SPY", { ...columns(1), close: [], dates: [] }]])
      ),
      session: operator,
    }).marketReadouts.get({});
    expect(emptyStore.spyTrend.reason).toBe("No stored SPY closes.");
    expect(emptyStore.qqqIvHv.reason).toBe("No stored VXN closes.");
  });

  it("uses the real clock by default", async () => {
    const output = await makeClient({
      session: makeSession("operator@domain.test"),
    }).marketReadouts.get({});
    expect(output.today).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });
});

describe("readSpyGammaFlip", () => {
  const read = (body: unknown, status = 200) =>
    readSpyGammaFlip(ENGINE, {
      fetch: async () => jsonResponse(body, status),
      now: () => NOW,
    });

  it("gives a reason for each missing piece", async () => {
    expect((await read({ nope: true }, 500)).reason).toBe(
      "Market context read failed."
    );
    expect((await read(marketContext(null))).reason).toBe(
      "Market context has no gamma section."
    );
    const gex = (rows: unknown[]) =>
      marketContext({
        asOf: GEX_AS_OF,
        index: rows,
        label: null,
        oiSession: "2026-12-11",
      });
    expect((await read(gex([gexRow("QQQ", 500)]))).reason).toBe(
      "Market context has no SPY gamma row."
    );
    expect(await read(gex([gexRow("SPY", null)]))).toMatchObject({
      reason: "SPY spot or gamma flip is missing.",
      spotVsFlip: null,
    });
  });

  it("passes the markets.json stale flag through", async () => {
    const old = Math.floor(NOW.getTime() / 1000) - 86_400;
    const flip = await read(
      marketContext(
        {
          asOf: GEX_AS_OF,
          index: [gexRow("SPY", 570)],
          label: null,
          oiSession: "2026-12-11",
        },
        old
      )
    );
    expect(flip).toMatchObject({ spotVsFlip: "below", stale: true });
  });
});
