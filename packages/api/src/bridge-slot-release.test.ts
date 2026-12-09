import { call } from "@orpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiContext } from "./server/context.ts";
import { releaseRequestDatabase } from "./server/context.ts";
import {
  type GoLiveDraftsRepositoryPort,
  goLiveDraftsRouter,
  setGoLiveDraftsDependenciesForTesting,
} from "./server/golive-drafts.ts";
import {
  ibkrMonitorRouter,
  setIbkrMonitorFetchOptionsForTesting,
} from "./server/ibkr-monitor.ts";
import {
  ibkrRecoveryRouter,
  setIbkrRecoveryDependenciesForTesting,
} from "./server/ibkr-recovery.ts";
import {
  nautilusArmRouter,
  setNautilusArmDependenciesForTesting,
} from "./server/nautilus-arm.ts";
import {
  setVertexOrdersDependenciesForTesting,
  vertexOrdersRouter,
} from "./server/vertex-orders.ts";
import {
  BRIDGE_ACCOUNT_TIMEOUT_MS,
  createMockOrderGateway,
} from "./server/vertex-orders-gateway.ts";

const OPERATOR_SESSION = {
  principal: {
    role: "admin" as const,
    status: "active" as const,
    userId: "user-1",
  },
  session: {
    createdAt: new Date("2026-12-09T18:00:00Z"),
    expiresAt: new Date("2026-12-10T00:00:00Z"),
    id: "sess-1",
    ipAddress: null,
    updatedAt: new Date("2026-12-09T18:00:00Z"),
    userAgent: null,
    userId: "user-1",
  },
  user: {
    createdAt: new Date("2026-12-09T18:00:00Z"),
    email: "ops@example.test",
    emailVerified: true,
    id: "user-1",
    image: null,
    name: "Ops",
    role: "admin" as const,
    status: "active" as const,
    updatedAt: new Date("2026-12-09T18:00:00Z"),
  },
};

const baseContext = (overrides: Partial<ApiContext> = {}): ApiContext =>
  ({
    capabilities: {} as ApiContext["capabilities"],
    operatorEmails: ["ops@example.test"],
    repositories: {} as ApiContext["repositories"],
    requestId: "req-slot-test",
    requireRole: vi.fn(async () => OPERATOR_SESSION),
    requireSession: vi.fn(async () => OPERATOR_SESSION),
    semanticEvents: {
      emit: vi.fn(async () => ({ structuredEvent: "emitted" as const })),
    } as unknown as ApiContext["semanticEvents"],
    waitUntil: () => undefined,
    ...overrides,
  }) as ApiContext;

const BRIDGE_ACCOUNT_JSON = {
  caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
  gates: { killSwitch: false, optionsOnly: true },
  netLiquidation: 100_000,
  openOrders: [],
  positions: [],
};

afterEach(() => {
  setVertexOrdersDependenciesForTesting(undefined);
  setGoLiveDraftsDependenciesForTesting({});
  setIbkrRecoveryDependenciesForTesting({});
  setIbkrMonitorFetchOptionsForTesting({});
  setNautilusArmDependenciesForTesting({});
});

describe("bridge DB slot release and vertexOrders.status coalescing", () => {
  it("releaseRequestDatabase is a no-op when releaseDatabaseScope is absent and awaits it when present", async () => {
    await expect(releaseRequestDatabase({})).resolves.toBeUndefined();
    const release = vi.fn(async () => undefined);
    await releaseRequestDatabase({ releaseDatabaseScope: release });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("vertexOrders.status releases DB slot before bridge fetch and coalesces concurrent live calls", async () => {
    const events: string[] = [];
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const bridgeFetch = vi.fn(async () => {
      events.push("fetch:start");
      await gate;
      events.push("fetch:end");
      return Response.json(BRIDGE_ACCOUNT_JSON);
    });
    setVertexOrdersDependenciesForTesting({
      bridgeFetch,
      mock: createMockOrderGateway(),
      now: () => new Date("2026-12-09T18:31:00Z"),
    });

    const makeCtx = (label: string) =>
      baseContext({
        releaseDatabaseScope: async () => {
          events.push(`release:${label}`);
        },
        vertexOrders: {
          bridgeToken: "t".repeat(40),
          bridgeUrl: "http://127.0.0.1:3470",
          confirmSecret: "s".repeat(40),
          enabled: true,
          submission: "enabled",
        },
      });

    const p1 = call(vertexOrdersRouter.status, {}, { context: makeCtx("1") });
    const p2 = call(vertexOrdersRouter.status, {}, { context: makeCtx("2") });
    const p3 = call(vertexOrdersRouter.status, {}, { context: makeCtx("3") });

    await vi.waitFor(() => expect(bridgeFetch).toHaveBeenCalledTimes(1));
    // All 3 callers released their DB slot before the slow upstream call resolved.
    expect(events).toContain("release:1");
    expect(events).toContain("release:2");
    expect(events).toContain("release:3");
    expect(events.indexOf("release:1")).toBeLessThan(
      events.indexOf("fetch:start")
    );

    releaseFetch();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(bridgeFetch).toHaveBeenCalledTimes(1);
    expect(r1.netLiquidation).toBe(100_000);
    expect(r2.netLiquidation).toBe(100_000);
    expect(r3.netLiquidation).toBe(100_000);
  });

  it("vertexOrders.status clears in-flight coalescing entry after failure so a retry fetches again", async () => {
    const bridgeFetch = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(Response.json(BRIDGE_ACCOUNT_JSON));
    setVertexOrdersDependenciesForTesting({
      bridgeFetch,
      mock: createMockOrderGateway(),
      now: () => new Date("2026-12-09T18:31:00Z"),
    });
    const ctx = baseContext({
      vertexOrders: {
        bridgeToken: "t".repeat(40),
        bridgeUrl: "http://127.0.0.1:3470",
        confirmSecret: "s".repeat(40),
        enabled: true,
        submission: "enabled",
      },
    });
    await expect(
      call(vertexOrdersRouter.status, {}, { context: ctx })
    ).rejects.toThrow();
    const ok = await call(vertexOrdersRouter.status, {}, { context: ctx });
    expect(ok.netLiquidation).toBe(100_000);
    expect(bridgeFetch).toHaveBeenCalledTimes(2);
  });

  it("vertexOrders.status caller-owned timeout evicts a stalled in-flight promise so a subsequent call fetches fresh", async () => {
    vi.useFakeTimers();
    try {
      const neverResolves = new Promise<Response>(() => undefined);
      const bridgeFetch = vi
        .fn<() => Promise<Response>>()
        .mockReturnValueOnce(neverResolves)
        .mockResolvedValueOnce(Response.json(BRIDGE_ACCOUNT_JSON));
      setVertexOrdersDependenciesForTesting({
        bridgeFetch,
        mock: createMockOrderGateway(),
        now: () => new Date("2026-12-09T18:31:00Z"),
      });
      const ctx = baseContext({
        vertexOrders: {
          bridgeToken: "t".repeat(40),
          bridgeUrl: "http://127.0.0.1:3470",
          confirmSecret: "s".repeat(40),
          enabled: true,
          submission: "enabled",
        },
      });

      const stalled = call(vertexOrdersRouter.status, {}, { context: ctx });
      const assertion = expect(stalled).rejects.toThrow(
        "Order bridge did not answer"
      );
      await vi.advanceTimersByTimeAsync(BRIDGE_ACCOUNT_TIMEOUT_MS);
      await assertion;
      expect(bridgeFetch).toHaveBeenCalledTimes(1);

      const fresh = await call(vertexOrdersRouter.status, {}, { context: ctx });
      expect(fresh.netLiquidation).toBe(100_000);
      expect(bridgeFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goLiveDrafts.queue releases DB slot after DB reads and before external account/node calls", async () => {
    const order: string[] = [];
    const repo: GoLiveDraftsRepositoryPort = {
      collect: vi.fn(),
      decide: vi.fn(),
      lastRun: vi.fn(async () => {
        order.push("db:lastRun");
        return null;
      }),
      listDrafts: vi.fn(async () => {
        order.push("db:listDrafts");
        return [];
      }),
      planInForce: vi.fn(async () => {
        order.push("db:planInForce");
        return null;
      }),
    };
    setGoLiveDraftsDependenciesForTesting({
      account: async () => {
        order.push("ext:account");
        return { asOf: null, netLiquidation: null, unavailableReason: "test" };
      },
      node: async () => {
        order.push("ext:node");
        return { armedAt: null, badge: "running-disarmed" };
      },
      now: () => new Date("2026-12-09T18:31:00Z"),
    });
    const ctx = baseContext({
      releaseDatabaseScope: async () => {
        order.push("db:release");
      },
      repositories: {
        goLiveDrafts: repo,
      } as unknown as ApiContext["repositories"],
    });
    await call(goLiveDraftsRouter.queue, {}, { context: ctx });
    const releaseIdx = order.indexOf("db:release");
    expect(releaseIdx).toBeGreaterThan(-1);
    expect(order.indexOf("db:planInForce")).toBeLessThan(releaseIdx);
    expect(order.indexOf("db:listDrafts")).toBeLessThan(releaseIdx);
    expect(order.indexOf("db:lastRun")).toBeLessThan(releaseIdx);
    expect(order.indexOf("ext:account")).toBeGreaterThan(releaseIdx);
    expect(order.indexOf("ext:node")).toBeGreaterThan(releaseIdx);
  });

  it("ibkrRecovery.status, ibkrMonitor.snapshot, and nautilusArm.status release DB slot before upstream fetch", async () => {
    const events: string[] = [];
    setIbkrRecoveryDependenciesForTesting({
      fetch: async () => {
        events.push("fetch:ibkrRecovery");
        return Response.json({
          cooldown: { seconds: 0, until: null },
          gateway: {
            feedsMissing: true,
            loginState: "logged-in",
            needsLogin: false,
            reason: "feeds_missing",
            since: "2026-12-09T18:30:00Z",
          },
          generatedAt: "2026-12-09T18:31:00Z",
          history: [],
          request: null,
          schema: "vertex-ibkr-recovery-status-v1",
          version: "1.1.0",
        });
      },
    });
    setIbkrMonitorFetchOptionsForTesting({
      fetch: async () => {
        events.push("fetch:ibkrMonitor");
        return new Response("error", { status: 503 });
      },
    });
    setNautilusArmDependenciesForTesting({
      fetch: async () => {
        events.push("fetch:nautilusArm");
        return new Response("error", { status: 503 });
      },
    });

    const ctx = baseContext({
      ibkrMonitor: "http://127.0.0.1:3461",
      ibkrRecovery: { token: "t".repeat(40), url: "http://127.0.0.1:3471" },
      releaseDatabaseScope: async () => {
        events.push("release");
      },
    });

    await call(ibkrRecoveryRouter.status, {}, { context: ctx });
    await expect(
      call(ibkrMonitorRouter.snapshot, {}, { context: ctx })
    ).rejects.toThrow();
    await expect(
      call(nautilusArmRouter.status, {}, { context: ctx })
    ).rejects.toThrow();

    expect(events).toEqual([
      "release",
      "fetch:ibkrRecovery",
      "release",
      "fetch:ibkrMonitor",
      "release",
      "fetch:nautilusArm",
    ]);
  });

  it("late settlement of a timed-out vertexOrders.status flight does not evict a newer flight", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: (response: Response) => void;
      let resolveSecond!: (response: Response) => void;
      const bridgeFetch = vi
        .fn<() => Promise<Response>>()
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveFirst = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveSecond = resolve;
            })
        );
      setVertexOrdersDependenciesForTesting({
        bridgeFetch,
        mock: createMockOrderGateway(),
        now: () => new Date(Date.now()),
      });
      const ctx = baseContext({
        vertexOrders: {
          bridgeToken: "t".repeat(40),
          bridgeUrl: "http://127.0.0.1:3470",
          confirmSecret: "s".repeat(40),
          enabled: true,
          submission: "enabled",
        },
      });
      const flush = async () => {
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      };
      const first = call(vertexOrdersRouter.status, {}, { context: ctx });
      const firstRejection = expect(first).rejects.toThrow();
      await flush();
      await vi.advanceTimersByTimeAsync(10_000);
      await firstRejection;

      // Start second flight, then let the stale first flight resolve late.
      const second = call(vertexOrdersRouter.status, {}, { context: ctx });
      await flush();
      resolveFirst(Response.json(BRIDGE_ACCOUNT_JSON));
      await flush();
      // A third concurrent caller must still coalesce onto the second flight.
      const third = call(vertexOrdersRouter.status, {}, { context: ctx });
      await flush();
      resolveSecond(Response.json(BRIDGE_ACCOUNT_JSON));
      const [r2, r3] = await Promise.all([second, third]);
      expect(r2.netLiquidation).toBe(100_000);
      expect(r3.netLiquidation).toBe(100_000);
      expect(bridgeFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
