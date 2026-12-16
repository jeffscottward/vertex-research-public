import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  Breadth90Repository,
  FlowRepository,
  Repositories,
  SectorBreadthRepository,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { isAgentViewerReadProcedure } from "./server/agent-viewer.ts";
import { createApiContext } from "./server/context.ts";
import { setDayTradingOptionsForTesting } from "./server/day-trading.ts";
import { handleApiRequest } from "./server/handler.ts";

const NOW = new Date("2026-12-16T15:30:00.000Z");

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

const makeFlowRepo = (
  overrides: Partial<FlowRepository> = {}
): FlowRepository =>
  ({
    latestGex: vi.fn(async () => null),
    latestSamples: vi.fn(async () => ({ latest: [], latestOk: [] })),
    newestDataAt: vi.fn(async () => new Date("2026-12-16T15:25:00.000Z")),
    newestNetDriftMinute: vi.fn(async () => null),
    newestOptionPrintAt: vi.fn(async () => null),
    optionGaps: vi.fn(async () => []),
    readBookSnapshots: vi.fn(async () => []),
    readEvents: vi.fn(async () => []),
    readHedgingPrints: vi.fn(async () => []),
    readLargeTrades: vi.fn(async () => []),
    readMinuteStarts: vi.fn(async () => []),
    readMinutes: vi.fn(async () => []),
    readNetDrift: vi.fn(async () => []),
    readOptionPrints: vi.fn(async () => []),
    readTapeAudits: vi.fn(async () => []),
    readTapeSecondBubbles: vi.fn(async () => []),
    readTapeSeconds: vi.fn(async () => []),
    readWindow: vi.fn(async () => ({
      events: [],
      gex: null,
      latest: [],
      latestOk: [],
      minutes: [],
      optionPrints: [],
    })),
    ...overrides,
  }) as unknown as FlowRepository;

const makeBreadthRepo = (fail = false): Breadth90Repository =>
  ({
    getStatus: vi.fn(async () => {
      if (fail) throw new Error("db down");
      return {
        armedOn: "2026-12-10",
        asOf: NOW,
        basket: null,
        sessionsLeft: 20,
        state: "ARMED" as const,
        strict: true,
      };
    }),
    listRecentDays: vi.fn(async () => [
      {
        adv: 1900,
        advPct: 68,
        date: "2026-12-16",
        decl: 900,
        dvol: 500_000_000,
        final: false,
        kind: "UP_80" as const,
        source: "eodhd",
        sourceAsOf: "2026-12-16 10:25 ET",
        updatedAt: NOW,
        upPct: 81.5,
        uvol: 2_200_000_000,
      },
    ]),
    listRecentEvents: vi.fn(async () => []),
  }) as unknown as Breadth90Repository;

const makeSectorRepo = (
  initialized = true,
  fail = false
): SectorBreadthRepository =>
  ({
    countCells: vi.fn(async () => [
      {
        above: 7,
        eligible: 10,
        members: 10,
        sector: "XLK",
        session: "2026-12-15",
      },
    ]),
    getStatus: vi.fn(async () => {
      if (fail) throw new Error("sector db down");
      if (!initialized) return null;
      return {
        acceptedAt: NOW,
        lastAttemptAt: NOW,
        lastAttemptReason: null,
        lastAttemptStatus: "accepted" as const,
        lastCollectAt: NOW,
        lastCollectStatus: "complete" as const,
        lastCollectSummary: "ok",
        launchSession: "2026-01-01",
        memberCount: 500,
        revisionId: 1,
      };
    }),
  }) as unknown as SectorBreadthRepository;

type FakeRepos = Readonly<{
  breadth90?: Breadth90Repository;
  flow?: FlowRepository;
  sectorBreadth?: SectorBreadthRepository;
}>;

const makeClient = (options: {
  engineStatus?: string | null;
  repositories?: FakeRepos;
  session?: SafeAuthSession | null;
}) => {
  const fetch = async (request: Request): Promise<Response> => {
    const denied = () =>
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
    const context = createApiContext(request, {
      agentViewerEmails: ["viewer@domain.test"],
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      engineStatus: options.engineStatus ?? null,
      operatorEmails: ["operator@domain.test"],
      repositories: (options.repositories ?? {}) as unknown as Repositories,
      requestId: "req-day-trading-1",
      requireRole: async () => {
        if (!options.session) throw denied();
        return options.session;
      },
      requireSession: async () => {
        if (!options.session) throw denied();
        return options.session;
      },
    });
    return await handleApiRequest(request, context);
  };
  return createApiClient({ baseUrl: "https://vertex.test", fetch });
};

afterEach(() => {
  setDayTradingOptionsForTesting(null);
});

describe("dayTrading.snapshot server handler", () => {
  it("allows read-only agent viewer access and enforces operator auth", async () => {
    expect(isAgentViewerReadProcedure(["dayTrading", "snapshot"])).toBe(true);

    const anon = makeClient({ session: null });
    await expect(anon.dayTrading.snapshot({})).rejects.toMatchObject({
      status: 401,
    });

    const member = makeClient({ session: makeSession("member@domain.test") });
    await expect(member.dayTrading.snapshot({})).rejects.toBeInstanceOf(
      ORPCError
    );

    const viewer = makeClient({ session: makeSession("viewer@domain.test") });
    const res = await viewer.dayTrading.snapshot({
      minutes: 60,
      symbol: "SPY",
    });
    expect(res.schemaVersion).toBe("day-trading-snapshot.v1");
    expect(res.summary.offlinePillars).toBe(4);
  });

  it("loads SPY, ES, QQQ, and NQ with canonical pairing, marketContext, and fault isolation", async () => {
    const marketContextPayload = {
      generatedAt: Math.floor(NOW.getTime() / 1000),
      schema: "vertex-market-context-v1",
      gex: {
        asOf: Math.floor(NOW.getTime() / 1000),
        index: [
          {
            callWall: 610,
            fadeNote: "Pinned near 605",
            flip: 602,
            netChex: 100_000,
            netDex: 200_000,
            netGex: 300_000,
            netVex: 400_000,
            notes: [],
            putWall: 598,
            regime: "positive",
            spot: 605,
            spotVsFlip: "above",
            status: "ok",
            symbol: "SPY",
            zeroDte: {
              callWall: 608,
              expiry: "2026-12-16",
              flip: 603,
              netGex: 150_000,
              putWall: 600,
            },
          },
        ],
        label: null,
        oiSession: "2026-12-16",
      },
      macro: null,
      missing: [],
      news: null,
      sections: {
        gex: { stateAt: Math.floor(NOW.getTime() / 1000), status: "ok" },
        macro: { stateAt: Math.floor(NOW.getTime() / 1000), status: "ok" },
        news: { stateAt: Math.floor(NOW.getTime() / 1000), status: "ok" },
      },
    };
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(marketContextPayload), {
          headers: { "content-type": "application/json" },
          status: 200,
        })
    );
    setDayTradingOptionsForTesting({
      clock: () => NOW,
      marketContext: { fetch: fetchMock as unknown as typeof globalThis.fetch },
    });

    const spyClosedAnchor = new Date("2026-12-16T15:10:00.000Z");
    const flow = makeFlowRepo({
      newestDataAt: vi.fn(async (sym) =>
        sym === "SPY" ? spyClosedAnchor : new Date("2026-12-16T15:25:00.000Z")
      ),
    });
    const client = makeClient({
      engineStatus: "http://127.0.0.1:9999",
      repositories: {
        breadth90: makeBreadthRepo(),
        flow,
        sectorBreadth: makeSectorRepo(true),
      },
      session: makeSession("operator@domain.test"),
    });

    const spy = await client.dayTrading.snapshot({
      minutes: 60,
      symbol: "SPY",
    });
    expect(spy.symbol).toBe("SPY");
    expect(spy.windowEnd).toBe("2026-12-16T15:25:00.000Z");
    expect(flow.readEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        kinds: ["off_exchange_print"],
        symbol: "SPY",
        to: spyClosedAnchor,
      })
    );
    expect(spy.optionsAndGamma.etfZeroDte?.ticker).toBe("SPY");
    expect(spy.programAndBreadth.breadth90.status).toBe("ok");
    expect(spy.programAndBreadth.sectorBreadth.status).toBe("ok");

    // ES routes offExchange snapshot to SPY and hedging to ES
    const es = await client.dayTrading.snapshot({ minutes: 240, symbol: "ES" });
    expect(es.symbol).toBe("ES");
    expect(es.pairedFuture).toBe("ES");
    expect(es.pairedEtf).toBe("SPY");

    // QQQ routes orderFlow to NQ and skips hedging/offExchange
    const qqq = await client.dayTrading.snapshot({
      minutes: 15,
      symbol: "QQQ",
    });
    expect(qqq.group).toBe("nasdaq100");
    expect(qqq.algosAndTape.orderFlowSymbol).toBe("NQ");
    expect(qqq.optionsAndGamma.hedgingPressure.status).toBe("not_collected");
    expect(qqq.programAndBreadth.offExchange.status).toBe("not_collected");

    // NQ keeps orderFlowSymbol === "NQ"
    const nq = await client.dayTrading.snapshot({ minutes: 390, symbol: "NQ" });
    expect(nq.algosAndTape.orderFlowSymbol).toBe("NQ");
  });

  it("handles future/null newestDataAt, uninitialized sector breadth, and throwing repos safely", async () => {
    setDayTradingOptionsForTesting({ clock: () => NOW });

    const futureFlow = makeFlowRepo({
      newestDataAt: vi.fn(async () => new Date(NOW.getTime() + 60_000)),
    });
    const clientFuture = makeClient({
      repositories: {
        breadth90: makeBreadthRepo(true),
        flow: futureFlow,
        sectorBreadth: makeSectorRepo(false),
      },
      session: makeSession("operator@domain.test"),
    });
    const res1 = await clientFuture.dayTrading.snapshot({ symbol: "SPY" });
    expect(res1.windowEnd).toBe(NOW.toISOString());
    expect(res1.programAndBreadth.breadth90.status).toBe("offline");
    expect(res1.programAndBreadth.sectorBreadth.status).toBe("not_initialized");

    // Failing newestDataAt and failing sectorBreadth never crash the endpoint
    const brokenFlow = makeFlowRepo({
      newestDataAt: vi.fn(async () => {
        throw new Error("timeout");
      }),
      readEvents: vi.fn(async () => {
        throw new Error("events down");
      }),
    });
    const clientBroken = makeClient({
      repositories: {
        flow: brokenFlow,
        sectorBreadth: makeSectorRepo(true, true),
      },
      session: makeSession("operator@domain.test"),
    });
    const res2 = await clientBroken.dayTrading.snapshot({ symbol: "SPY" });
    expect(res2.windowEnd).toBe(NOW.toISOString());
    expect(res2.programAndBreadth.sectorBreadth.status).toBe("offline");
  });
});
