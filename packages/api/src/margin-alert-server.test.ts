import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/types";
import type {
  OpenbbFreshnessRepository,
  OpenbbFreshnessState,
  Repositories,
} from "@darkfactory/db/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { MARGIN_ALERT_MONITOR } from "./margin-alert.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import {
  handleMarginAlertCheck,
  type MarginAlertDeps,
  type MarginAlertTestOptions,
  setMarginAlertOptionsForTesting,
} from "./server/margin-alert.ts";
import { toPortfolioMonitorOutput } from "./server/portfolio-monitor.ts";

// Tuesday 10:00 New York.
const NOW = new Date("2026-12-22T15:00:00.000Z");
const GENERATED = NOW.getTime() / 1000;
const NTFY = {
  origin: "https://ntfy.example.test",
  token: "ntfy-test-token",
  topic: "vertex-alerts",
} as const;

const upstream = (pct: number, ageMinutes = 1) => ({
  accountCount: 1,
  accountMode: "live",
  clientId: 78,
  completed: [],
  connected: true,
  dataAsOf: GENERATED,
  errors: [],
  executions: [],
  generatedAt: GENERATED,
  lastError: null,
  modeConfirmedAt: GENERATED,
  modeError: null,
  modeSource: "confirmed",
  orders: [],
  ordersAsOf: GENERATED,
  pnl: {},
  positions: [],
  schema: "vertex-portfolio-snapshot-v1",
  source: "ibkr-gateway",
  state: "live",
  stateSince: GENERATED - 3600,
  summary: { EquityWithLoanValue: 54_321, MaintMarginReq: 543.21 * pct },
  summaryAsOf: GENERATED - ageMinutes * 60,
  version: "1.2.0",
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });
const ntfyOk = () =>
  vi.fn(async () => json({ event: "message", id: "n1", topic: NTFY.topic }));

/** The real repository's transitions, in memory. */
const createMonitors = () => {
  const states = new Map<string, OpenbbFreshnessState>();
  // The margin incident; the reader outage is a second row.
  const box = {
    get state() {
      return states.get(MARGIN_ALERT_MONITOR) ?? null;
    },
    set state(next: OpenbbFreshnessState | null) {
      if (next !== null) states.set(MARGIN_ALERT_MONITOR, next);
    },
  };
  const idle = {
    pendingDelivery: null,
    pendingEventId: null,
    pendingKeys: [],
    pendingKind: null,
  };
  const monitors: OpenbbFreshnessRepository = {
    completeFreshnessDelivery: vi.fn<
      OpenbbFreshnessRepository["completeFreshnessDelivery"]
    >(async (monitor, eventId, delivery, now) => {
      const state = states.get(monitor);
      if (state?.pendingEventId !== eventId) return false;
      states.set(
        monitor,
        delivery === "sent"
          ? {
              ...state,
              ...idle,
              activeKeys: state.pendingKeys,
              updatedAt: now,
            }
          : { ...state, pendingDelivery: delivery, updatedAt: now }
      );
      return true;
    }),
    getFreshnessState: vi.fn(async (monitor) => states.get(monitor) ?? null),
    stageFreshnessTransition: vi.fn<
      OpenbbFreshnessRepository["stageFreshnessTransition"]
    >(async (monitor, decide, now) => {
      const decision = decide(states.get(monitor) ?? null);
      const activeKeys = states.get(monitor)?.activeKeys ?? [];
      const base = {
        ...idle,
        activeKeys,
        lastTransitionAt: null,
        monitor,
        updatedAt: now,
      };
      if (decision.kind === "stage-pending") {
        const pending = {
          pendingKeys: [...decision.pendingKeys],
          pendingKind: decision.pendingKind,
        };
        states.set(monitor, {
          ...base,
          ...pending,
          pendingDelivery: "pending",
          pendingEventId: decision.eventId,
        });
        return {
          activeKeys,
          eventId: decision.eventId,
          kind: "stage-pending",
          ...pending,
        };
      }
      if (decision.kind === "prune-active")
        states.set(monitor, {
          ...base,
          activeKeys: [...decision.activeKeys],
          lastTransitionAt: now,
        });
      if (decision.kind === "clear-pending") states.set(monitor, base);
      return {
        activeKeys: states.get(monitor)?.activeKeys ?? [],
        kind: decision.kind,
      };
    }),
  };
  return { box, monitors };
};

interface ClientOptions {
  access?: "read" | "write" | null;
  configured?: boolean;
  monitors?: OpenbbFreshnessRepository | undefined;
  ntfy?: typeof NTFY | null;
  session?: boolean;
}

const clientFor = (options: ClientOptions = {}) => {
  const { access = "write", configured = true, ntfy = NTFY } = options;
  return createApiClient({
    baseUrl: "https://vertex.test",
    fetch: async (request) => {
      if (access !== null) request.headers.set("x-api-key", "vtx_test_key");
      const denied = async () => {
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      };
      const context = createApiContext(request, {
        agentApiKeys: {
          authenticate: async () => ({
            access: access ?? "write",
            apiKeyId: "key-1",
            email: "operator@vertex.test",
            emailVerified: true,
            role: "member",
            status: "active",
            userId: "op-1",
          }),
        } as never,
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: ["operator@vertex.test"],
        portfolioMonitor: configured
          ? { token: "t".repeat(32), url: "https://portfolio.test" }
          : null,
        priceAlertsNtfy: ntfy,
        repositories: {
          openbbFreshness: options.monitors,
        } as unknown as Repositories,
        requestId: "req-margin",
        requireRole: denied,
        requireSession:
          options.session === true
            ? async () =>
                ({
                  principal: {
                    role: "admin",
                    status: "active",
                    userId: "op-1",
                  },
                  user: {
                    email: "operator@vertex.test",
                    emailVerified: true,
                    role: "admin",
                    status: "active",
                  },
                }) as never
            : denied,
      });
      return await handleApiRequest(request, context);
    },
  });
};

const setup = (options: MarginAlertTestOptions) => {
  setMarginAlertOptionsForTesting({
    clock: () => NOW,
    notify: ntfyOk(),
    ...options,
  });
};

afterEach(() => {
  setMarginAlertOptionsForTesting();
  vi.unstubAllGlobals();
});

describe("marginAlert.check", () => {
  it("alerts once through ntfy, stays silent, and reports the recovery", async () => {
    const { box, monitors } = createMonitors();
    const notify = ntfyOk();
    let pct = 62;
    const read = vi.fn(async () => json(upstream(pct)));
    setup({ fetch: read, notify });
    const client = clientFor({ monitors });

    const first = await client.marginAlert.check({});
    expect(first).toMatchObject({
      accountMode: "live",
      action: "alert",
      activeAlertKeys: ["margin-use:warning"],
      dataState: "fresh",
      delivery: "sent",
      marginAsOf: "2026-12-22T14:59:00.000Z",
      marginUseComplete: true,
      marginUseLevel: "warning",
      ntfyConfigured: true,
      pendingChat: null,
    });
    expect(first.marginUsePct).toBeCloseTo(62);
    expect(box.state?.monitor).toBe(MARGIN_ALERT_MONITOR);
    // Only a GET went to the account reader, and no money amount left the server.
    expect(read.mock.calls).toEqual([
      [
        "https://portfolio.test/snapshot",
        expect.objectContaining({ method: "GET" }),
      ],
    ]);
    expect(JSON.stringify([first, notify.mock.calls])).not.toMatch(/54,?321/u);

    expect(await client.marginAlert.check({})).toMatchObject({
      action: "noop",
      delivery: null,
      plannedAlert: null,
    });
    pct = 20;
    expect(await client.marginAlert.check({})).toMatchObject({
      action: "recovery",
      activeAlertKeys: [],
      delivery: "sent",
    });
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("alerts on stale margin data although the gateway is live, and prunes silently", async () => {
    const { box, monitors } = createMonitors();
    let body = upstream(60, 25);
    setup({ fetch: async () => json(body) });
    const client = clientFor({ monitors });
    expect(await client.marginAlert.check({})).toMatchObject({
      action: "alert",
      dataState: "stale",
      marginUsePct: null,
      plannedAlert: { title: "Vertex: margin data is stale" },
      staleReason: "the last IBKR account update is 25 min old",
    });
    if (box.state !== null)
      box.state = {
        ...box.state,
        activeKeys: ["margin-data:stale", "margin-use:warning"],
      };
    body = upstream(60);
    expect(await client.marginAlert.check({})).toMatchObject({
      action: "prune-active",
      activeAlertKeys: ["margin-use:warning"],
    });
  });

  it("ignores a reader restart and alerts when the reader stays down for 20 minutes", async () => {
    const { monitors } = createMonitors();
    const notify = ntfyOk();
    let answer = () => json({}, 503);
    let minutes = 0;
    setup({
      clock: () => new Date(NOW.getTime() + minutes * 60_000),
      fetch: async () => answer(),
      notify,
    });
    const client = clientFor({ monitors });
    const checkAt = async (at: number) => {
      minutes = at;
      return await client.marginAlert.check({});
    };
    expect(await checkAt(0)).toMatchObject({
      action: "noop",
      dataState: "waiting",
    });
    answer = () => json(upstream(10));
    expect(await checkAt(5)).toMatchObject({ dataState: "fresh" });
    expect(notify).not.toHaveBeenCalled();

    // A new failure starts its own 20 minutes. A changed cause does not restart them.
    answer = () => json({}, 503);
    expect(await checkAt(25)).toMatchObject({ dataState: "waiting" });
    // A time that is not a date: the parser throws, and that is a reader failure too.
    answer = () => json({ ...upstream(10), generatedAt: 1e20 });
    expect(await checkAt(40)).toMatchObject({ dataState: "waiting" });
    answer = () => json({ schema: "other" });
    expect(await checkAt(44)).toMatchObject({ dataState: "waiting" });
    expect(await checkAt(45)).toMatchObject({
      action: "alert",
      staleReason: "the answer of the IBKR reader was not usable (20 min)",
    });
    answer = () => json({}, 503);
    expect(await checkAt(50)).toMatchObject({
      action: "noop",
      staleReason: "the IBKR reader did not answer (25 min)",
    });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("uses the real clock and fetch by default", async () => {
    const read = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", read);
    setMarginAlertOptionsForTesting();
    const { monitors } = createMonitors();
    const before = Date.now();
    const reply = await clientFor({ monitors }).marginAlert.check({
      dryRun: true,
    });
    expect(reply.checkedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(reply.staleReason).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    // A dry run does not start the 20 minutes.
    expect(monitors.stageFreshnessTransition).not.toHaveBeenCalled();
  });

  it("counts an outage without a start time from now", async () => {
    const { monitors } = createMonitors();
    setup({ fetch: async () => json({}, 503) });
    const undated: OpenbbFreshnessRepository = {
      ...monitors,
      getFreshnessState: async (monitor) => ({
        activeKeys: monitor === MARGIN_ALERT_MONITOR ? [] : ["x"],
        lastTransitionAt: null,
        monitor,
        pendingDelivery: null,
        pendingEventId: null,
        pendingKeys: [],
        pendingKind: null,
        updatedAt: NOW,
      }),
    };
    expect(
      await clientFor({ monitors: undated }).marginAlert.check({})
    ).toMatchObject({ dataState: "waiting" });
  });

  it("plans without writing or sending in a dry run", async () => {
    const { monitors } = createMonitors();
    const notify = ntfyOk();
    let pct = 90;
    setup({ fetch: async () => json(upstream(pct)), notify });
    const client = clientFor({ monitors });
    expect(await client.marginAlert.check({ dryRun: true })).toMatchObject({
      action: "alert",
      activeAlertKeys: [],
      delivery: "dry-run",
      pendingChat: null,
      plannedAlert: { kind: "alert" },
    });
    pct = 10;
    expect(await client.marginAlert.check({ dryRun: true })).toMatchObject({
      action: "noop",
      delivery: null,
    });
    expect(monitors.stageFreshnessTransition).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("hands an undelivered alert to chat and records the acknowledgement", async () => {
    const { box, monitors } = createMonitors();
    setup({ fetch: async () => json(upstream(90)) });
    const client = clientFor({ monitors, ntfy: null });
    const reply = await client.marginAlert.check({});
    expect(reply).toMatchObject({
      activeAlertKeys: [],
      delivery: "not-configured",
      ntfyConfigured: false,
      pendingChat: { kind: "alert" },
    });
    const eventId = reply.pendingChat?.eventId ?? "";
    expect(
      await client.marginAlert.recordChat({ delivery: "sent", eventId })
    ).toEqual({ committed: true, delivery: "sent", eventId });
    expect(box.state?.activeKeys).toEqual([
      "margin-use:critical",
      "margin-use:warning",
    ]);
    expect(
      await client.marginAlert.recordChat({ delivery: "sent", eventId })
    ).toMatchObject({ committed: false });
  });

  it("refuses sessions and read keys, and names missing configuration", async () => {
    const { monitors } = createMonitors();
    setup({ fetch: async () => json(upstream(10)) });
    await expect(
      clientFor({ access: "read", monitors }).marginAlert.check({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      clientFor({ access: null, monitors }).marginAlert.check({})
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      clientFor({ access: null, monitors, session: true }).marginAlert.check({})
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "marginAlert needs an agent API key",
    });
    await expect(
      clientFor({ configured: false, monitors }).marginAlert.check({})
    ).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    await expect(clientFor().marginAlert.check({})).rejects.toMatchObject({
      code: "STORAGE_ERROR",
    });
  });

  it("maps storage failures on both procedures", async () => {
    const { monitors } = createMonitors();
    const broken: OpenbbFreshnessRepository = {
      ...monitors,
      completeFreshnessDelivery: async () => {
        throw new Error("db down");
      },
      getFreshnessState: async () => {
        throw "raw";
      },
    };
    setup({ fetch: async () => json(upstream(10)) });
    const client = clientFor({ monitors: broken });
    await expect(
      client.marginAlert.check({ dryRun: true })
    ).rejects.toMatchObject({ message: "marginAlert.check: raw" });
    await expect(
      client.marginAlert.recordChat({ delivery: "sent", eventId: "e1" })
    ).rejects.toMatchObject({ message: "marginAlert.recordChat: db down" });
  });
});

describe("handleMarginAlertCheck", () => {
  const depsWith = (overrides: Partial<MarginAlertDeps>): MarginAlertDeps => ({
    clock: () => NOW,
    failures: {
      FORBIDDEN: (options) => new Error(options?.message),
      NOT_CONFIGURED: (options) => new Error(options?.message),
      STORAGE_ERROR: (options) => new Error(options?.message),
    },
    monitors: createMonitors().monitors,
    ntfy: NTFY,
    // Warning level.
    readSnapshot: async () => toPortfolioMonitorOutput(upstream(60), NOW),
    ...overrides,
  });

  it("treats a rejected ntfy request as failed and offers the chat fallback", async () => {
    const result = await handleMarginAlertCheck(
      depsWith({
        notify: async () => {
          throw new Error("network");
        },
      }),
      false
    );
    expect(result.delivery).toBe("failed");
    expect(result.pendingChat).not.toBeNull();
  });

  it("leaves the chat fallback to a newer check that replaced this one", async () => {
    const superseded = () => ({
      ...createMonitors().monitors,
      completeFreshnessDelivery: async () => false,
    });
    expect(
      await handleMarginAlertCheck(
        depsWith({ monitors: superseded(), ntfy: null }),
        false
      )
    ).toMatchObject({ delivery: "not-configured", pendingChat: null });
    expect(
      await handleMarginAlertCheck(
        depsWith({ monitors: superseded(), notify: ntfyOk() }),
        false
      )
    ).toMatchObject({ activeAlertKeys: [], delivery: "sent" });
  });

  it("fails when the store never ran the transition", async () => {
    const monitors: OpenbbFreshnessRepository = {
      ...createMonitors().monitors,
      stageFreshnessTransition: async () => ({ activeKeys: [], kind: "noop" }),
    };
    await expect(
      handleMarginAlertCheck(depsWith({ monitors }), false)
    ).rejects.toThrow("transition did not run");
  });
});
