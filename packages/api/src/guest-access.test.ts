import type { SafeAuthSession } from "@darkfactory/auth/server";
import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/server";
import type {
  PaperOrdersRepository,
  Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import { appContract } from "./contract.ts";
import { type ApiContext, createApiContext } from "./server/context.ts";
import {
  GUEST_ACCESS_DENIED_MESSAGE,
  GUEST_ALLOWED_PROCEDURES,
  guestAccessInterceptor,
  isGuestAllowedProcedure,
} from "./server/guest-access.ts";
import { handleApiRequest } from "./server/handler.ts";

// Fictional identities only.
const at = new Date("2026-12-20T12:00:00.000Z");
const GUEST_EMAIL = "guest@domain.test";
const GUEST_ID = "user-guest-1";
const OWNER_EMAIL = "owner@domain.test";

const makeSession = (
  overrides: Readonly<{
    email?: string;
    emailVerified?: boolean;
    role?: "member" | "admin" | "guest";
    status?: "active" | "suspended" | "deactivated";
    userId?: string;
  }> = {}
): SafeAuthSession => {
  const email = overrides.email ?? GUEST_EMAIL;
  const userId = overrides.userId ?? GUEST_ID;
  const role = overrides.role ?? "guest";
  const status = overrides.status ?? "active";
  return {
    principal: { role, status, userId },
    session: {
      createdAt: at,
      expiresAt: new Date("2026-12-21T12:00:00.000Z"),
      id: `session-${userId}`,
      ipAddress: null,
      updatedAt: at,
      userAgent: null,
      userId,
    },
    user: {
      createdAt: at,
      email,
      emailVerified: overrides.emailVerified ?? true,
      id: userId,
      image: null,
      name: "Guest User",
      role,
      status,
      updatedAt: at,
    },
  };
};

const allContractProcedures = (): readonly string[] => {
  const out: string[] = [];
  const walk = (node: unknown, path: readonly string[]): void => {
    if (node === null || typeof node !== "object") return;
    if ("~orpc" in node) {
      out.push(path.join("."));
      return;
    }
    for (const [key, value] of Object.entries(node))
      walk(value, [...path, key]);
  };
  walk(appContract, []);
  return out;
};

const contextFor = (
  session: SafeAuthSession | null,
  over: Readonly<Record<string, unknown>> = {}
): ApiContext =>
  ({
    requireSession: async () => {
      if (session === null)
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      return session;
    },
    ...over,
  }) as unknown as ApiContext;

const intercept = async (context: ApiContext, path: string) => {
  const next = vi.fn(async () => "ran");
  const result = await guestAccessInterceptor({
    context,
    next,
    path: path.split("."),
  }).catch((error: unknown) => error);
  return { ran: next.mock.calls.length === 1, result };
};

describe("guest role isolation gate", () => {
  it("lists only real contract procedures in GUEST_ALLOWED_PROCEDURES", () => {
    const known = new Set(allContractProcedures());
    expect(known.size).toBeGreaterThan(150);
    for (const allowed of GUEST_ALLOWED_PROCEDURES) {
      expect(known.has(allowed), `stale allowlist entry: ${allowed}`).toBe(
        true
      );
    }
  });

  it("denies every non-allowlisted session procedure for a guest and allows every allowlisted one", async () => {
    const guestSession = makeSession({ role: "guest" });
    for (const path of allContractProcedures()) {
      const { ran, result } = await intercept(contextFor(guestSession), path);
      const isNonSessionTransport =
        path.startsWith("vertexWorker.") || path === "contact.submit";
      if (isGuestAllowedProcedure(path.split(".")) || isNonSessionTransport) {
        expect(ran, path).toBe(true);
      } else {
        expect(ran, path).toBe(false);
        expect(result).toMatchObject({
          code: "FORBIDDEN",
          message: GUEST_ACCESS_DENIED_MESSAGE,
          status: 403,
        });
      }
    }
  });

  it.each([
    // Personal portfolio, positions, NLV, cash, orders, fills, trade history
    "portfolioMonitor.snapshot",
    "ibkrMonitor.snapshot",
    "ibkrMonitor.roundHandles",
    "ibkrMonitor.scanner",
    "valuationScan.sectors",
    "dailyRedeployment.holdingsOverlap",
    "dailyRedeployment.latest",
    "dailyRedeployment.ingest",
    "dailyRedeployment.setPreference",
    "goLiveDrafts.queue",
    "goLiveDrafts.approve",
    "goLiveDrafts.reject",
    "vertexOrders.status",
    "vertexOrders.marketCheck",
    "vertexOrders.preview",
    "vertexOrders.submit",
    "vertexOrders.comboPreview",
    "vertexOrders.comboSubmit",
    "vertexOrders.cancelPreview",
    "vertexOrders.cancelSubmit",
    "paperOrders.preview",
    "paperOrders.submit",
    "paperOrders.comboPreview",
    "paperOrders.comboSubmit",
    "paperOrders.fill",
    "paperOrders.cancel",
    "paperOrders.reset",
    // Execution, arming, IBKR recovery, governed projections
    "nautilusArm.status",
    "nautilusArm.arm",
    "nautilusArm.disarm",
    "ibkrRecovery.status",
    "ibkrRecovery.request",
    "vertex.experience.portfolio",
    "vertex.experience.scopes",
    "vertex.experience.inbox",
    "vertex.experience.audit",
    "vertex.viewerGrants.list",
    "vertex.researchChat.listThreads",
    // Personal notes, alerts, watchlists, baskets, assistant, admin, operator, infra
    "marketNotes.list",
    "marketNotes.get",
    "marketNotes.add",
    "priceAlerts.list",
    "priceAlerts.create",
    "watchlist.list",
    "watchlist.add",
    "baskets.list",
    "pickLists.list",
    "plays.list",
    "todos.list",
    "assistant.threads.list",
    "assistant.send",
    "jevVerdict.get",
    "jevVerdict.refresh",
    "admin.users.list",
    "admin.featureItems.list",
    "agentOps.summary",
    "agentApiKeys.list",
    "agentApiKeys.create",
    "deploymentRequests.list",
    "systemStatus.overview",
    "engines.status",
    "connectivity.health",
    "observability.snapshot",
    "clickLog.record",
    "clickLog.query",
    "account.profile.update",
    "account.addresses.list",
    "account.addresses.create",
    "preferences.update",
    "openbb.priceFreshness",
    "lseData.status",
    "lseData.candles",
    "lseData.optionsChain",
    "flow.collect",
    "breadth90.collect",
    "sectorBreadth.collect",
    "sectorRotation.collect",
    "optionsChain.ingestSnapshot",
  ])("explicitly denies sensitive endpoint %s to guest", async (path) => {
    expect(isGuestAllowedProcedure(path.split("."))).toBe(false);
    const { ran, result } = await intercept(
      contextFor(makeSession({ role: "guest" })),
      path
    );
    expect(ran).toBe(false);
    expect(result).toMatchObject({
      code: "FORBIDDEN",
      message: GUEST_ACCESS_DENIED_MESSAGE,
      status: 403,
    });
  });

  it("leaves member, admin, and anonymous requests untouched; preserves 2FA and fails closed on store errors", async () => {
    for (const role of ["member", "admin"] as const) {
      const { ran } = await intercept(
        contextFor(makeSession({ email: OWNER_EMAIL, role })),
        "portfolioMonitor.snapshot"
      );
      expect(ran).toBe(true);
    }

    const anonymous = await intercept(
      contextFor(null),
      "portfolioMonitor.snapshot"
    );
    expect(anonymous.ran).toBe(true);

    const secondFactor = await intercept(
      contextFor(null, {
        requireSession: async () => {
          throw new ORPCError("SECOND_FACTOR_REQUIRED", {
            message: "Passkey second factor required",
            status: 403,
          });
        },
      }),
      "portfolioMonitor.snapshot"
    );
    expect(secondFactor.ran).toBe(false);
    expect(secondFactor.result).toMatchObject({
      code: "SECOND_FACTOR_REQUIRED",
      status: 403,
    });

    const storeDown = await intercept(
      contextFor(null, {
        requireSession: async () => {
          throw new Error("db unreachable");
        },
      }),
      "portfolioMonitor.snapshot"
    );
    expect(storeDown.ran).toBe(false);
    expect(storeDown.result).toBeInstanceOf(Error);
    expect((storeDown.result as Error).message).toBe("db unreachable");

    // Requests authenticated by x-api-key ignore browser sessions (and agentKeyOwner rejects guest owners).
    const apiKeyReq = await intercept(
      contextFor(null, {
        agentApiKeyPresented: true,
        requireSession: async () => {
          throw new Error("must not read session for x-api-key");
        },
      }),
      "agentOps.summary"
    );
    expect(apiKeyReq.ran).toBe(true);
  });
});

describe("guest isolation end-to-end through oRPC handler and requireOperator", () => {
  const buildClient = (
    guestSession: SafeAuthSession,
    extra: Readonly<{
      operatorEmails?: readonly string[];
      agentViewerEmails?: readonly string[];
      paperOrders?: PaperOrdersRepository;
    }> = {}
  ) => {
    const requestedUsers: string[] = [];
    const paperOrders: PaperOrdersRepository =
      extra.paperOrders ??
      ({
        getState: vi.fn(async (userId: string) => {
          requestedUsers.push(userId);
          return {
            account: {
              accountMode: "paper" as const,
              cash: 100_000,
              createdAt: at,
              reservedCollateral: 0,
              resetCount: 0,
              startingCash: 100_000,
              updatedAt: at,
              userId,
            },
            fills: [],
            orders: [],
            positions: [],
          };
        }),
      } as unknown as PaperOrdersRepository);

    const repositories = {
      breadth90: {
        getStatus: vi.fn(async () => ({
          armedOn: "2026-12-18",
          asOf: at,
          basket: {
            reportPath: "/private/dip-basket/basket.json",
            rulesNote: "Owner private sizing note",
            summary: "Owner dip basket",
            tiers: [{ label: "Tier 1", tickers: ["AAPL"], weightPctNlv: 5 }],
          },
          sessionsLeft: 3,
          state: "ARMED",
          strict: true,
        })),
        listRecentDays: vi.fn(async () => []),
        listRecentEvents: vi.fn(async () => []),
      },
      dashboard: {
        getFeatureSummary: vi.fn(async () => ({
          active: 0,
          archived: 0,
          draft: 0,
          recent: [],
          total: 0,
        })),
      },
      paperOrders,
    } as unknown as Repositories;

    const capabilities = {
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    };

    const client = createApiClient({
      baseUrl: "https://darkfactory.localhost",
      fetch: (request) =>
        handleApiRequest(
          request,
          createApiContext(request, {
            agentViewerEmails: extra.agentViewerEmails ?? [GUEST_EMAIL],
            capabilities,
            operatorEmails: extra.operatorEmails ?? [GUEST_EMAIL],
            repositories,
            requireRole: async (_headers, role) => {
              if (guestSession.principal.role !== role) {
                throw new AuthAuthorizationError(
                  AUTHORIZATION_ERROR_CODES.FORBIDDEN,
                  403
                );
              }
              return guestSession;
            },
            requireSession: async () => guestSession,
          })
        ),
    });

    return { client, requestedUsers };
  };

  it("returns isolated $100k empty paper account and dashboard summary for guest, while denying portfolio/orders/admin even if email is in operator/viewer lists", async () => {
    const guestSession = makeSession({ role: "guest" });
    const { client, requestedUsers } = buildClient(guestSession, {
      agentViewerEmails: [GUEST_EMAIL],
      operatorEmails: [GUEST_EMAIL],
    });

    // Allowed: isolated per-user paper account status (keyed strictly by guest userId)
    const paper = await client.paperOrders.status({});
    expect(requestedUsers).toEqual([GUEST_ID]);
    expect(paper.identity).toBe("paper");
    expect(paper.account.cash).toBe(100_000);
    expect(paper.account.netLiquidation).toBe(100_000);
    expect(paper.positions).toEqual([]);
    expect(paper.orders).toEqual([]);
    expect(paper.fills).toEqual([]);

    // Allowed: guest dashboard summary returns role="guest"
    const summary = await client.dashboard.summary({});
    expect(summary.session.role).toBe("guest");
    expect(summary.session.userId).toBe(GUEST_ID);

    // Allowed: breadth90.get returns public breadth state with owner's dip basket redacted to null
    const breadth = await client.breadth90.get({});
    expect(breadth.status?.state).toBe("ARMED");
    expect(breadth.status?.basket).toBeNull();

    // Denied: every owner portfolio, IBKR, redeployment, order, admin, notes endpoint
    await expect(client.portfolioMonitor.snapshot({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(client.ibkrMonitor.snapshot({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(client.dailyRedeployment.latest({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(client.goLiveDrafts.queue({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(client.vertexOrders.status({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(client.nautilusArm.status({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(client.marketNotes.list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(client.admin.users.list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(
      client.paperOrders.reset({ confirm: true, startingCash: 50_000 })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
  });

  it("denies allowlisted operator procedures when guest email is unverified or status is not active", async () => {
    const unverified = makeSession({ emailVerified: false, role: "guest" });
    const { client: unverifiedClient } = buildClient(unverified);
    await expect(unverifiedClient.paperOrders.status({})).rejects.toMatchObject(
      {
        code: "FORBIDDEN",
        status: 403,
      }
    );

    const suspended = makeSession({ role: "guest", status: "suspended" });
    const { client: suspendedClient } = buildClient(suspended);
    await expect(suspendedClient.paperOrders.status({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });

    // Defense-in-depth: even an x-api-key owned by a guest user is rejected by requireOperator.
    const guestKeyClient = createApiClient({
      baseUrl: "https://darkfactory.localhost",
      fetch: (request) => {
        const headers = new Headers(request.headers);
        headers.set("x-api-key", "vrk_fictional_guest_key");
        const keyed = new Request(request, { headers });
        return handleApiRequest(
          keyed,
          createApiContext(keyed, {
            agentApiKeys: {
              authenticate: async () => ({
                access: "write",
                apiKeyId: "key-1",
                email: GUEST_EMAIL,
                emailVerified: true,
                role: "guest",
                status: "active",
                userId: GUEST_ID,
              }),
              create: vi.fn(),
              list: vi.fn(),
              revoke: vi.fn(),
            },
            capabilities: {
              ai: false,
              analytics: false,
              emailDelivery: false,
              telemetryExport: false,
            },
            operatorEmails: [GUEST_EMAIL],
            repositories: {} as unknown as Repositories,
            requireRole: vi.fn(),
            requireSession: vi.fn(),
          })
        );
      },
    });
    await expect(guestKeyClient.agentOps.summary({})).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
  });
});
