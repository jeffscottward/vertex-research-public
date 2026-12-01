import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/server";
import type { SafeAuthSession } from "@darkfactory/auth/types";
import type {
  ViewerGrantAuditInput,
  ViewerGrantAuditRepository,
  ViewerGrantUserRecord,
} from "@darkfactory/db/server";
import type { ManagedViewerGrantRecord } from "@darkfactory/db/server/vertex";
import { call } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import { type ApiContext, createApiContext } from "./context.ts";
import { handleApiRequest, handleOpenApiRequest } from "./handler.ts";
import { appRouter } from "./router.ts";
import {
  type ManagedGrantSnapshotPair,
  type VertexViewerGrantService,
  VertexViewerGrantServiceError,
} from "./vertex-viewer-grants-service.ts";

const NOW_ISO = "2026-12-01T14:00:00.000Z";
const EXPIRES_ISO = "2026-12-02T14:00:00.000Z";

const makeSession = (
  overrides: Partial<{
    userId: string;
    email: string;
    role: "admin" | "member";
    status: "active" | "suspended";
    emailVerified: boolean;
  }> = {}
): SafeAuthSession => {
  const userId = overrides.userId ?? "owner-1";
  const role = overrides.role ?? "admin";
  const status = overrides.status ?? "active";
  const ts = new Date(NOW_ISO);
  return {
    principal: { userId, role, status },
    user: {
      id: userId,
      email: overrides.email ?? "owner@example.test",
      name: "Owner",
      image: null,
      createdAt: ts,
      updatedAt: ts,
      role,
      status,
      emailVerified: overrides.emailVerified ?? true,
    },
    session: {
      id: "sess-1",
      userId,
      createdAt: ts,
      updatedAt: ts,
      ipAddress: null,
      userAgent: null,
      expiresAt: new Date("2026-12-10T00:00:00.000Z"),
    },
  };
};
const makeGrant = (
  overrides: Partial<ManagedViewerGrantRecord> = {}
): ManagedViewerGrantRecord => ({
  grantId: overrides.grantId ?? `av-grant:${"a".repeat(48)}`,
  granteeActorId: overrides.granteeActorId ?? "viewer-1",
  accountAlias: overrides.accountAlias ?? "ibkr-paper",
  environment: overrides.environment ?? "paper",
  resourceId: overrides.resourceId ?? "account-scope",
  status: overrides.status ?? "granted",
  version: overrides.version ?? "1.0.0",
  revision: overrides.revision ?? "1",
  validFrom: overrides.validFrom ?? NOW_ISO,
  expiresAt: overrides.expiresAt ?? EXPIRES_ISO,
  recordedAt: overrides.recordedAt ?? NOW_ISO,
  recordedByActorId: overrides.recordedByActorId ?? "owner-1",
  actions: ["read"],
});

const createHarness = (
  overrides: Readonly<{
    session?: SafeAuthSession | Error;
    roleResult?: SafeAuthSession | Error;
    agentApiKeyPresented?: boolean;
    operatorEmails?: readonly string[];
    agentViewerEmails?: readonly string[];
    users?: readonly ViewerGrantUserRecord[];
    grants?: readonly ManagedViewerGrantRecord[];
    knownScopes?: readonly {
      accountAlias: string;
      environment: "paper" | "live";
    }[];
    verifyPassword?: ((password: string) => Promise<boolean>) | undefined;
    omitVerifyPassword?: boolean;
    omitService?: boolean;
    omitAudit?: boolean;
    clockIso?: () => string;
    servicePatch?: Partial<VertexViewerGrantService>;
    auditPatch?: Partial<ViewerGrantAuditRepository>;
    semanticEmit?: (event: unknown) => Promise<void> | void;
  }> = {}
) => {
  const auditRows: (ViewerGrantAuditInput & { createdAt: Date })[] = [];
  const semanticEvents: unknown[] = [];
  const allUsers: ViewerGrantUserRecord[] = [
    ...(overrides.users ?? [
      {
        id: "viewer-1",
        email: "viewer@example.test",
        status: "active",
        emailVerified: true,
        role: "member",
      },
    ]),
  ];
  const nowIso = overrides.clockIso ?? (() => NOW_ISO);

  const audit: ViewerGrantAuditRepository = {
    record: vi.fn(async (input: ViewerGrantAuditInput) => {
      auditRows.push({ ...input, createdAt: new Date(nowIso()) });
      return { id: `aud-${auditRows.length}` };
    }),
    countSince: vi.fn(async ({ actorUserId, action, since }) => {
      return auditRows.filter(
        (row) =>
          row.actorUserId === actorUserId &&
          row.action === action &&
          row.createdAt.getTime() >= since.getTime()
      ).length;
    }),
    findUsersByNormalizedEmails: vi.fn(async (emails: readonly string[]) => {
      const set = new Set(emails.map((e) => e.trim().toLowerCase()));
      return allUsers.filter((u) => set.has(u.email.trim().toLowerCase()));
    }),
    findUsersByIds: vi.fn(async (ids: readonly string[]) => {
      const set = new Set(ids);
      return allUsers.filter((u) => set.has(u.id));
    }),
    ...overrides.auditPatch,
  };

  const grants = overrides.grants ?? [];
  const service: VertexViewerGrantService = {
    now: () => nowIso(),
    listKnownScopes: vi.fn(
      async () =>
        overrides.knownScopes ?? [
          { accountAlias: "ibkr-live", environment: "live" as const },
          { accountAlias: "ibkr-paper", environment: "paper" as const },
        ]
    ),
    listManagedGrants: vi.fn(async () => grants),
    snapshotPair: vi.fn(
      async ({
        granteeActorId,
        accountAlias,
        environment,
      }): Promise<ManagedGrantSnapshotPair> => ({
        accountScope: {
          resourceId: "account-scope",
          grantId: `av-grant:${"a".repeat(48)}`,
          current:
            grants.find(
              (g) =>
                g.granteeActorId === granteeActorId &&
                g.accountAlias === accountAlias &&
                g.environment === environment &&
                g.resourceId === "account-scope"
            ) ?? null,
        },
        portfolio: {
          resourceId: "portfolio",
          grantId: `av-grant:${"b".repeat(48)}`,
          current:
            grants.find(
              (g) =>
                g.granteeActorId === granteeActorId &&
                g.accountAlias === accountAlias &&
                g.environment === environment &&
                g.resourceId === "portfolio"
            ) ?? null,
        },
      })
    ),
    issuePair: vi.fn(
      async ({
        snapshots,
      }: Readonly<{ snapshots: ManagedGrantSnapshotPair }>) =>
        [
          {
            resourceId: "portfolio" as const,
            grantId: snapshots.portfolio.grantId,
            version: "1.0.0",
            writeStatus: "recorded" as const,
          },
          {
            resourceId: "account-scope" as const,
            grantId: snapshots.accountScope.grantId,
            version: "1.0.0",
            writeStatus: "recorded" as const,
          },
        ] as const
    ),
    revokeTargets: vi.fn(
      async ({
        targets,
      }: Readonly<{ targets: readonly ManagedViewerGrantRecord[] }>) =>
        targets.map((target) => ({
          resourceId: target.resourceId,
          grantId: target.grantId,
          version: "2.0.0",
          writeStatus: "recorded" as const,
        }))
    ),
    ...overrides.servicePatch,
  };

  const session = overrides.session ?? makeSession();
  const context = {
    requestId: "req-vg-1",
    repositories: overrides.omitAudit ? {} : { viewerGrantAudit: audit },
    capabilities: {
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    },
    operatorEmails: overrides.operatorEmails ?? ["owner@example.test"],
    agentViewerEmails: overrides.agentViewerEmails ?? ["viewer@example.test"],
    agentApiKeyPresented: overrides.agentApiKeyPresented ?? false,
    requireSession: vi.fn(async () => {
      if (session instanceof Error) throw session;
      return session;
    }),
    requireRole: vi.fn(async () => {
      const roleRes = overrides.roleResult ?? session;
      if (roleRes instanceof Error) throw roleRes;
      if (roleRes.principal.role !== "admin") {
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.FORBIDDEN,
          403
        );
      }
      return roleRes;
    }),
    ...(overrides.omitVerifyPassword
      ? {}
      : {
          verifyPassword:
            overrides.verifyPassword ??
            (async (pw: string) => pw === "owner-pw"),
        }),
    ...(overrides.omitService ? {} : { vertexViewerGrants: service }),
    ...(overrides.semanticEmit
      ? { semanticEvents: { emit: overrides.semanticEmit } }
      : {
          semanticEvents: {
            emit: (event: unknown) => {
              semanticEvents.push(event);
            },
          },
        }),
  } as unknown as ApiContext;

  return { context, audit, auditRows, service, semanticEvents };
};

describe("vertex.viewerGrants router", () => {
  it("enforces full caller authorization matrix across list, grant, and revoke", async () => {
    const grantInput = {
      granteeEmail: "viewer@example.test",
      accountAlias: "ibkr-paper",
      environment: "paper" as const,
      ttlHours: 24,
      reason: "Live check of portfolio source states",
      password: "owner-pw",
    };
    const revokeInput = {
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper" as const,
      reason: "Verification finished",
    };

    const callAll = async (ctx: ApiContext, expectedCode: string) => {
      await expect(
        call(appRouter.vertex.viewerGrants.list, {}, { context: ctx })
      ).rejects.toMatchObject({ code: expectedCode });
      await expect(
        call(appRouter.vertex.viewerGrants.grant, grantInput, { context: ctx })
      ).rejects.toMatchObject({ code: expectedCode });
      await expect(
        call(appRouter.vertex.viewerGrants.revoke, revokeInput, {
          context: ctx,
        })
      ).rejects.toMatchObject({ code: expectedCode });
    };

    // Anonymous -> 401
    await callAll(
      createHarness({
        session: new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        ),
      }).context,
      "UNAUTHORIZED"
    );

    // x-api-key presented -> 403 via refuseApiKeys
    await callAll(
      createHarness({ agentApiKeyPresented: true }).context,
      "FORBIDDEN"
    );

    // Agent viewer browser session -> 403 (even on GET list!)
    await callAll(
      createHarness({
        session: makeSession({
          userId: "viewer-1",
          email: "viewer@example.test",
          role: "member",
        }),
      }).context,
      "FORBIDDEN"
    );

    // Operator without admin role -> 403
    await callAll(
      createHarness({
        session: makeSession({ role: "member" }),
      }).context,
      "FORBIDDEN"
    );

    // Admin not on VERTEX_OPERATOR_EMAILS -> 403
    await callAll(
      createHarness({
        operatorEmails: ["other-owner@example.test"],
      }).context,
      "FORBIDDEN"
    );

    // Suspended admin operator -> 403
    await callAll(
      createHarness({
        session: makeSession({ status: "suspended" }),
      }).context,
      "FORBIDDEN"
    );

    // Unverified admin operator -> 403
    await callAll(
      createHarness({
        session: makeSession({ emailVerified: false }),
      }).context,
      "FORBIDDEN"
    );

    // requireRole throws 401 AuthAuthorizationError -> UNAUTHORIZED
    await callAll(
      createHarness({
        roleResult: new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        ),
      }).context,
      "UNAUTHORIZED"
    );

    // requireRole throws unexpected error -> SERVICE_UNAVAILABLE
    await callAll(
      createHarness({
        roleResult: new Error("auth db down"),
      }).context,
      "SERVICE_UNAVAILABLE"
    );

    // Missing service or audit repo -> SERVICE_UNAVAILABLE
    await callAll(
      createHarness({ omitService: true }).context,
      "SERVICE_UNAVAILABLE"
    );
    await callAll(
      createHarness({ omitAudit: true }).context,
      "SERVICE_UNAVAILABLE"
    );
  });

  it("lists viewers with all eligibility reasons, grouped grants across states, and orphaned grants", async () => {
    const { context } = createHarness({
      operatorEmails: ["owner@example.test", "overlap@example.test"],
      agentViewerEmails: [
        "viewer@example.test",
        "overlap@example.test",
        "missing@example.test",
        "inactive@example.test",
        "unverified@example.test",
        "admin-viewer@example.test",
        "ambiguous@example.test",
        "bad-id@example.test",
      ],
      users: [
        {
          id: "viewer-1",
          email: "viewer@example.test",
          status: "active",
          emailVerified: true,
          role: "member",
        },
        {
          id: "u-inactive",
          email: "inactive@example.test",
          status: "suspended",
          emailVerified: true,
          role: "member",
        },
        {
          id: "u-unverified",
          email: "unverified@example.test",
          status: "active",
          emailVerified: false,
          role: "member",
        },
        {
          id: "u-admin",
          email: "admin-viewer@example.test",
          status: "active",
          emailVerified: true,
          role: "admin",
        },
        {
          id: "u-amb-1",
          email: "Ambiguous@example.test",
          status: "active",
          emailVerified: true,
          role: "member",
        },
        {
          id: "u-amb-2",
          email: "ambiguous@example.test",
          status: "active",
          emailVerified: true,
          role: "member",
        },
        {
          id: "invalid id with spaces",
          email: "bad-id@example.test",
          status: "active",
          emailVerified: true,
          role: "member",
        },
        {
          id: "offboarded-1",
          email: "former-viewer@example.test",
          status: "active",
          emailVerified: true,
          role: "member",
        },
      ],
      grants: [
        // Active pair with differing validFrom/expiresAt/recordedAt to exercise aggregate reductions
        makeGrant({
          resourceId: "portfolio",
          grantId: `av-grant:${"b".repeat(48)}`,
          validFrom: "2026-12-01T13:00:00.000Z",
          expiresAt: "2026-12-02T14:00:00.000Z",
          recordedAt: "2026-12-01T13:00:00.000Z",
          recordedByActorId: "owner-1",
        }),
        makeGrant({
          resourceId: "account-scope",
          grantId: `av-grant:${"a".repeat(48)}`,
          validFrom: "2026-12-01T13:30:00.000Z",
          expiresAt: "2026-12-02T15:00:00.000Z",
          recordedAt: "2026-12-01T13:30:00.000Z",
          recordedByActorId: "owner-2",
        }),
        // Partial orphaned grant (account-scope active, portfolio missing)
        makeGrant({
          granteeActorId: "offboarded-1",
          accountAlias: "ibkr-live",
          environment: "live",
          resourceId: "account-scope",
          grantId: `av-grant:${"c".repeat(48)}`,
        }),
        // Expired grant for deleted user (granteeEmail === null)
        makeGrant({
          granteeActorId: "deleted-user-1",
          accountAlias: "ibkr-live",
          environment: "live",
          resourceId: "account-scope",
          grantId: `av-grant:${"d".repeat(48)}`,
          validFrom: "2026-11-01T00:00:00.000Z",
          expiresAt: "2026-11-02T00:00:00.000Z",
          recordedAt: "2026-11-01T00:00:00.000Z",
        }),
        makeGrant({
          granteeActorId: "deleted-user-1",
          accountAlias: "ibkr-live",
          environment: "live",
          resourceId: "portfolio",
          grantId: `av-grant:${"e".repeat(48)}`,
          validFrom: "2026-11-01T01:00:00.000Z",
          expiresAt: "2026-11-03T00:00:00.000Z",
          recordedAt: "2026-11-01T01:00:00.000Z",
        }),
        makeGrant({
          granteeActorId: "z-deleted-user-2",
          accountAlias: "ibkr-live",
          environment: "live",
          resourceId: "account-scope",
          status: "revoked",
          grantId: `av-grant:${"9".repeat(48)}`,
        }),
        // Revoked pair on second alias
        makeGrant({
          granteeActorId: "viewer-1",
          accountAlias: "ibkr-z",
          environment: "paper",
          resourceId: "account-scope",
          status: "revoked",
          grantId: `av-grant:${"f".repeat(48)}`,
        }),
      ],
    });

    const result = await call(
      appRouter.vertex.viewerGrants.list,
      {},
      { context }
    );
    expect(result.viewers).toEqual([
      {
        email: "admin-viewer@example.test",
        userId: "u-admin",
        eligible: false,
        reason: "admin-role",
      },
      {
        email: "ambiguous@example.test",
        userId: null,
        eligible: false,
        reason: "ambiguous-email",
      },
      {
        email: "bad-id@example.test",
        userId: null,
        eligible: false,
        reason: "invalid-actor-id",
      },
      {
        email: "inactive@example.test",
        userId: "u-inactive",
        eligible: false,
        reason: "inactive",
      },
      {
        email: "missing@example.test",
        userId: null,
        eligible: false,
        reason: "not-found",
      },
      {
        email: "overlap@example.test",
        userId: null,
        eligible: false,
        reason: "operator-overlap",
      },
      {
        email: "unverified@example.test",
        userId: "u-unverified",
        eligible: false,
        reason: "unverified",
      },
      {
        email: "viewer@example.test",
        userId: "viewer-1",
        eligible: true,
        reason: "ok",
      },
    ]);

    expect(
      result.grants.map(
        (g) =>
          `${g.environment}:${g.accountAlias}:${g.state}:orphaned=${g.orphaned}`
      )
    ).toEqual([
      "live:ibkr-live:expired:orphaned=true",
      "live:ibkr-live:partial:orphaned=true",
      "live:ibkr-live:revoked:orphaned=true",
      "paper:ibkr-paper:active:orphaned=false",
      "paper:ibkr-z:revoked:orphaned=false",
    ]);
    const activePaper = result.grants[3];
    expect(activePaper?.validFrom).toBe("2026-12-01T13:00:00.000Z");
    expect(activePaper?.expiresAt).toBe("2026-12-02T14:00:00.000Z");
    expect(activePaper?.recordedByActorId).toBe("owner-2");
    expect(result.grants[0]?.granteeEmail).toBeNull();
    expect(result.grants[1]?.granteeEmail).toBe("former-viewer@example.test");
    const noViewerList = createHarness();
    delete (noViewerList.context as { agentViewerEmails?: readonly string[] })
      .agentViewerEmails;
    await expect(
      call(
        appRouter.vertex.viewerGrants.list,
        {},
        { context: noViewerList.context }
      )
    ).resolves.toMatchObject({ viewers: [] });
  });

  it("handles list failures cleanly", async () => {
    const h1 = createHarness({
      servicePatch: {
        listManagedGrants: async () => {
          throw new VertexViewerGrantServiceError("STORAGE_FAILURE");
        },
      },
    });
    await expect(
      call(appRouter.vertex.viewerGrants.list, {}, { context: h1.context })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    const h2 = createHarness({
      grants: [makeGrant({ granteeActorId: "unknown-actor" })],
      auditPatch: {
        findUsersByIds: async () => {
          throw new Error("db down");
        },
      },
    });
    await expect(
      call(appRouter.vertex.viewerGrants.list, {}, { context: h2.context })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("grants bounded paper/live scope after password step-up, writes intent/result audit, and handles password lockout with injected clock", async () => {
    let nowMs = Date.parse(NOW_ISO);
    const harness = createHarness({
      clockIso: () => new Date(nowMs).toISOString(),
    });
    const baseInput = {
      granteeEmail: "viewer@example.test",
      accountAlias: "ibkr-paper",
      environment: "paper" as const,
      ttlHours: 24,
      reason: "Verify live portfolio source states",
    };

    // 4 wrong passwords -> tries left (4, 3, 2, 1)
    for (const expectedTries of ["4 tries", "3 tries", "2 tries", "1 try"]) {
      await expect(
        call(
          appRouter.vertex.viewerGrants.grant,
          { ...baseInput, password: "wrong" },
          { context: harness.context }
        )
      ).rejects.toThrow(expectedTries);
    }
    // 5th wrong password -> 0 tries, then 6th attempt even with right password -> locked
    await expect(
      call(
        appRouter.vertex.viewerGrants.grant,
        { ...baseInput, password: "wrong" },
        { context: harness.context }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      call(
        appRouter.vertex.viewerGrants.grant,
        { ...baseInput, password: "owner-pw" },
        { context: harness.context }
      )
    ).rejects.toThrow(/Too many wrong passwords/u);

    // Advance injected clock past 15-minute window -> right password succeeds
    nowMs += 16 * 60_000;
    const granted = await call(
      appRouter.vertex.viewerGrants.grant,
      { ...baseInput, password: "owner-pw" },
      { context: harness.context }
    );
    expect(granted).toMatchObject({
      status: "granted",
      granteeEmail: "viewer@example.test",
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    expect(granted.grants).toHaveLength(2);
    expect(
      harness.auditRows.some(
        (r) => r.action === "vertex.viewer-grant.issue.intent"
      )
    ).toBe(true);
    expect(
      harness.auditRows.some(
        (r) => r.action === "vertex.viewer-grant.issue.result"
      )
    ).toBe(true);
    expect(harness.semanticEvents).toHaveLength(1);
  });

  it("enforces every grantee eligibility, step-up error, audit-first, and post-commit failure branch on grant", async () => {
    const baseInput = {
      granteeEmail: "viewer@example.test",
      accountAlias: "ibkr-paper",
      environment: "paper" as const,
      ttlHours: 24,
      reason: "Verify live portfolio source states",
      password: "owner-pw",
    };

    // Missing verifyPassword -> 503
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({ omitVerifyPassword: true }).context,
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    // Email not in VERTEX_AGENT_VIEWER_EMAILS -> 403
    await expect(
      call(
        appRouter.vertex.viewerGrants.grant,
        { ...baseInput, granteeEmail: "stranger@example.test" },
        { context: createHarness().context }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // User lookup DB failure -> 503
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({
          auditPatch: {
            findUsersByNormalizedEmails: async () => {
              throw new Error("db error");
            },
          },
        }).context,
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    // Operator overlap -> 403; admin role -> 403; ambiguous -> 409; inactive -> 400; self-grant -> 403
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({
          operatorEmails: ["owner@example.test", "viewer@example.test"],
        }).context,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({
          users: [
            {
              id: "viewer-1",
              email: "viewer@example.test",
              status: "active",
              emailVerified: true,
              role: "admin",
            },
          ],
        }).context,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({
          users: [
            {
              id: "v1",
              email: "Viewer@example.test",
              status: "active",
              emailVerified: true,
              role: "member",
            },
            {
              id: "v2",
              email: "viewer@example.test",
              status: "active",
              emailVerified: true,
              role: "member",
            },
          ],
        }).context,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({ users: [] }).context,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({
          users: [
            {
              id: "owner-1",
              email: "viewer@example.test",
              status: "active",
              emailVerified: true,
              role: "member",
            },
          ],
        }).context,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // verifyPassword throws -> passwordStepUp returns error -> 503
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({
          verifyPassword: async () => {
            throw new Error("auth down");
          },
        }).context,
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    // step-up audit throws -> 503
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: createHarness({
          auditPatch: {
            record: async () => {
              throw new Error("audit down");
            },
          },
        }).context,
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    // intent audit throws -> 503 and issuePair never called
    const intentFail = createHarness({
      auditPatch: {
        record: async (input) => {
          if (input.action === "vertex.viewer-grant.issue.intent")
            throw new Error("audit intent failed");
          return { id: "aud-step" };
        },
      },
    });
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: intentFail.context,
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(intentFail.service.issuePair).not.toHaveBeenCalled();

    // issuePair fails with CONFLICT and generic error -> maps cleanly and records failure result best-effort
    for (const err of [
      new VertexViewerGrantServiceError("CONFLICT"),
      new Error("unexpected"),
    ]) {
      const failHarness = createHarness({
        auditPatch: {
          record: async (input) => {
            if (input.action === "vertex.viewer-grant.issue.result")
              throw new Error("audit fail during error");
            return { id: "aud-1" };
          },
        },
        servicePatch: {
          issuePair: async () => {
            throw err;
          },
        },
      });
      await expect(
        call(appRouter.vertex.viewerGrants.grant, baseInput, {
          context: failHarness.context,
        })
      ).rejects.toMatchObject({
        code:
          err instanceof VertexViewerGrantServiceError
            ? err.code
            : "SERVICE_UNAVAILABLE",
      });
    }

    // Post-commit result audit fails + semanticEvents throws -> still returns granted
    const degraded = createHarness({
      auditPatch: {
        record: async (input) => {
          if (input.action === "vertex.viewer-grant.issue.result")
            throw new Error("post audit down");
          return { id: "aud-ok" };
        },
      },
      semanticEmit: () => {
        throw new Error("telemetry down");
      },
    });
    await expect(
      call(appRouter.vertex.viewerGrants.grant, baseInput, {
        context: degraded.context,
      })
    ).resolves.toMatchObject({ status: "granted" });
  });

  it("revokes active/partial/offboarded grants, enforces 404/409/audit-first, and handles post-commit audit failure", async () => {
    const revokeInput = {
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper" as const,
      reason: "Finished live check",
    };

    // Never granted -> 404
    await expect(
      call(appRouter.vertex.viewerGrants.revoke, revokeInput, {
        context: createHarness({ grants: [] }).context,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Already revoked -> 409
    await expect(
      call(appRouter.vertex.viewerGrants.revoke, revokeInput, {
        context: createHarness({
          grants: [makeGrant({ status: "revoked" })],
        }).context,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Snapshot DB failure -> 503
    await expect(
      call(appRouter.vertex.viewerGrants.revoke, revokeInput, {
        context: createHarness({
          servicePatch: {
            snapshotPair: async () => {
              throw new Error("db down");
            },
          },
        }).context,
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    // Partial state (account-scope revoked, portfolio granted) + offboarded missing user -> revokes only portfolio
    const partial = createHarness({
      users: [],
      grants: [
        makeGrant({ resourceId: "account-scope", status: "revoked" }),
        makeGrant({
          resourceId: "portfolio",
          grantId: `av-grant:${"b".repeat(48)}`,
          status: "granted",
        }),
      ],
    });
    const partialResult = await call(
      appRouter.vertex.viewerGrants.revoke,
      revokeInput,
      { context: partial.context }
    );
    expect(partialResult.granteeEmail).toBeNull();
    expect(partialResult.grants.map((g) => g.resourceId)).toEqual([
      "portfolio",
    ]);

    // Audit intent throws -> 503, revokeTargets never called
    const intentFail = createHarness({
      grants: [makeGrant()],
      auditPatch: {
        record: async () => {
          throw new Error("audit down");
        },
      },
    });
    await expect(
      call(appRouter.vertex.viewerGrants.revoke, revokeInput, {
        context: intentFail.context,
      })
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(intentFail.service.revokeTargets).not.toHaveBeenCalled();

    // revokeTargets fails (service error + generic error) -> maps error
    for (const err of [
      new VertexViewerGrantServiceError("CONFLICT"),
      new Error("unexpected"),
    ]) {
      await expect(
        call(appRouter.vertex.viewerGrants.revoke, revokeInput, {
          context: createHarness({
            grants: [makeGrant()],
            auditPatch: {
              record: async (input) => {
                if (input.action === "vertex.viewer-grant.revoke.result")
                  throw new Error("audit fail during error");
                return { id: "aud-1" };
              },
            },
            servicePatch: {
              revokeTargets: async () => {
                throw err;
              },
            },
          }).context,
        })
      ).rejects.toMatchObject({
        code:
          err instanceof VertexViewerGrantServiceError
            ? err.code
            : "SERVICE_UNAVAILABLE",
      });
    }

    // Post-commit result audit fails + no semanticEvents -> still returns revoked with viewer email
    const postAuditFail = createHarness({
      grants: [makeGrant()],
      auditPatch: {
        record: async (input) => {
          if (input.action === "vertex.viewer-grant.revoke.result")
            throw new Error("post audit down");
          return { id: "aud-ok" };
        },
      },
    });
    (postAuditFail.context as { semanticEvents?: unknown }).semanticEvents =
      undefined;
    await expect(
      call(appRouter.vertex.viewerGrants.revoke, revokeInput, {
        context: postAuditFail.context,
      })
    ).resolves.toMatchObject({
      status: "revoked",
      granteeEmail: "viewer@example.test",
    });
  });

  it("applies private no-store cache headers on RPC and OpenAPI viewerGrants responses", async () => {
    const { context } = createHarness();
    const rpcRes = await handleApiRequest(
      new Request(
        "https://vertex.example.test/api/orpc/vertex/viewerGrants/list",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json: {} }),
        }
      ),
      context
    );
    expect(rpcRes.headers.get("cache-control")).toBe(
      "private, no-store, max-age=0"
    );
    expect(rpcRes.headers.get("cdn-cache-control")).toBe("no-store");
    expect(rpcRes.headers.get("pragma")).toBe("no-cache");
    expect(rpcRes.headers.get("vary")).toContain("Cookie");

    const openApiRes = await handleOpenApiRequest(
      new Request(
        "https://vertex.example.test/api/openapi/vertex/viewer-grants",
        {
          method: "GET",
        }
      ),
      context
    );
    expect(openApiRes.headers.get("cache-control")).toBe(
      "private, no-store, max-age=0"
    );
    expect(openApiRes.headers.get("cdn-cache-control")).toBe("no-store");

    // Handler-level x-api-key rejection via interceptor (both RPC and OpenAPI)
    const rpcApiKeyRes = await handleApiRequest(
      new Request(
        "https://vertex.example.test/api/orpc/vertex/viewerGrants/list",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": "vt_live_agent_key",
          },
          body: JSON.stringify({ json: {} }),
        }
      ),
      context
    );
    expect(rpcApiKeyRes.status).toBe(403);

    const openApiKeyRes = await handleOpenApiRequest(
      new Request(
        "https://vertex.example.test/api/openapi/vertex/viewer-grants",
        {
          method: "GET",
          headers: { "x-api-key": "vt_live_agent_key" },
        }
      ),
      context
    );
    expect(openApiKeyRes.status).toBe(403);
  });
  it("wires optional vertexViewerGrants onto ApiContext only when supplied", () => {
    const { service } = createHarness();
    const baseDeps = {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      repositories: {} as unknown as ApiContext["repositories"],
      requestId: "viewer-grants-ctx-test",
      requireRole: async () => makeSession(),
      requireSession: async () => makeSession(),
    };
    const request = new Request(
      "https://vertex.example.test/api/orpc/vertex/viewerGrants/list"
    );
    const withoutService = createApiContext(request, baseDeps);
    expect("vertexViewerGrants" in withoutService).toBe(false);

    const withService = createApiContext(request, {
      ...baseDeps,
      vertexViewerGrants: service,
    });
    expect(withService.vertexViewerGrants).toBe(service);
  });
});
