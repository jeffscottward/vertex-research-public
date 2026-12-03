import type { SafeAuthSession } from "@darkfactory/auth/types";
import type { Database } from "@darkfactory/db/server";
import {
  createVertexAuthorization,
  deterministicViewerGrantId,
  type ManagedViewerGrantRecord,
  VertexStoreError,
} from "@darkfactory/db/server/vertex";
import {
  hashArtifact,
  timestampToEpochNanoseconds,
} from "@darkfactory/shared/vertex";
import { describe, expect, it, vi } from "vitest";
import {
  createVertexViewerGrantService,
  VertexViewerGrantServiceError,
} from "./vertex-viewer-grants-service.ts";

const APP_URL = "https://vertex.example.test";
const NOW_ISO = "2026-12-01T14:00:00.000Z";
const EXPIRES_ISO = "2026-12-02T14:00:00.000Z";

const ownerSession = (
  overrides: Partial<{
    userId: string;
    email: string;
    role: "admin" | "member";
    status: "active" | "suspended";
    emailVerified: boolean;
    expiresAt: Date;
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
      expiresAt: overrides.expiresAt ?? new Date("2026-12-03T00:00:00.000Z"),
    },
  };
};
const makeRequest = (
  path: string,
  options: Readonly<{
    method?: string;
    origin?: string | null;
    secFetchSite?: string | null;
    apiKey?: string | null;
    signal?: AbortSignal;
  }> = {}
): Request => {
  const headers = new Headers();
  const origin = options.origin === undefined ? APP_URL : options.origin;
  if (origin !== null) headers.set("origin", origin);
  if (options.secFetchSite !== undefined && options.secFetchSite !== null) {
    headers.set("sec-fetch-site", options.secFetchSite);
  }
  if (options.apiKey !== undefined && options.apiKey !== null) {
    headers.set("x-api-key", options.apiKey);
  }
  return new Request(`${APP_URL}${path}`, {
    method: options.method ?? "POST",
    headers,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
};

// In-memory fake DB that stores real vertex_grant_* rows compatible with createVertexAuthorization + getVerifiedManagedGrant.
const createInMemoryGrantDb = () => {
  const bindings = new Map<string, Record<string, unknown>>();
  const versions = new Map<string, Record<string, unknown>>();
  const current = new Map<string, Record<string, unknown>>();
  const actions = new Map<string, string[]>();
  const candidateScopes: { account_alias: string; environment: string }[] = [
    { account_alias: "ibkr-live", environment: "live" },
    { account_alias: "ibkr-paper", environment: "paper" },
  ];
  const writeOrder: string[] = [];

  const getQuerySql = (query: unknown): { text: string; params: unknown[] } => {
    const chunks = (query as { queryChunks?: unknown[] })?.queryChunks ?? [];
    const parts: string[] = [];
    const params: unknown[] = [];
    const walk = (nodes: unknown[]) => {
      for (const node of nodes) {
        if (
          typeof node === "object" &&
          node !== null &&
          "value" in node &&
          Array.isArray((node as { value: unknown }).value)
        ) {
          parts.push((node as { value: string[] }).value.join(""));
        } else if (
          typeof node === "object" &&
          node !== null &&
          "queryChunks" in node &&
          Array.isArray((node as { queryChunks: unknown[] }).queryChunks)
        ) {
          walk((node as { queryChunks: unknown[] }).queryChunks);
        } else {
          parts.push("$");
          params.push(node);
        }
      }
    };
    walk(chunks);
    return { text: parts.join(""), params };
  };

  const buildJoinedRow = (grantId: string): Record<string, unknown> | null => {
    const b = bindings.get(grantId);
    const c = current.get(grantId);
    if (!(b && c)) return null;
    const vKey = `${grantId}:${String(c["current_version"])}`;
    const v = versions.get(vKey);
    if (!v) return null;
    return {
      account_alias: b["account_alias"],
      environment: b["environment"],
      grant_id: b["grant_id"],
      grantee_actor_id: b["grantee_actor_id"],
      collection_key: b["collection_key"],
      resource_id: b["resource_id"],
      binding_hash: b["binding_hash"],
      binding_payload: b["payload"],
      version_payload: v["payload"],
      record_hash: v["record_hash"],
      request_hash: v["request_hash"],
      version_status: v["status"],
      valid_from_ns: v["valid_from_ns"],
      expires_at_ns: v["expires_at_ns"],
      recorded_at_ns: v["recorded_at_ns"],
      version_name: v["version"],
      version_revision: v["revision"],
      current_version: c["current_version"],
      current_revision: c["revision"],
      action_list: [...(actions.get(vKey) ?? [])].sort(),
    };
  };

  const execute = vi.fn(async (query: unknown) => {
    const { text, params } = getQuerySql(query);
    if (text.includes("pg_advisory_xact_lock")) return { rows: [] };
    if (text.includes("from vertex_account_aliases")) {
      return { rows: candidateScopes };
    }
    if (text.includes("insert into vertex_grant_bindings")) {
      const [
        grantId,
        accountAlias,
        environment,
        granteeActorId,
        collectionKey,
        resourceId,
        bindingHash,
        payloadJson,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
      bindings.set(grantId, {
        grant_id: grantId,
        account_alias: accountAlias,
        environment,
        grantee_actor_id: granteeActorId,
        collection_key: collectionKey,
        resource_id: resourceId,
        binding_hash: bindingHash,
        payload: JSON.parse(payloadJson),
      });
      return { rows: [] };
    }
    if (text.includes("insert into vertex_grant_versions")) {
      const [
        accountAlias,
        environment,
        grantId,
        ver,
        revision,
        status,
        validFrom,
        validFromNs,
        expiresAt,
        expiresAtNs,
        recordedAt,
        recordedAtNs,
        recordedByActorId,
        expectedVersion,
        requestHash,
        recordHash,
        payloadJson,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string | null,
        string,
        string,
        string,
      ];
      const payload = JSON.parse(payloadJson) as { resourceId: string };
      writeOrder.push(`${status}:${payload.resourceId}:${ver}`);
      versions.set(`${grantId}:${ver}`, {
        account_alias: accountAlias,
        environment,
        grant_id: grantId,
        version: ver,
        revision,
        status,
        valid_from: validFrom,
        valid_from_ns: validFromNs,
        expires_at: expiresAt,
        expires_at_ns: expiresAtNs,
        recorded_at: recordedAt,
        recorded_at_ns: recordedAtNs,
        recorded_by_actor_id: recordedByActorId,
        expected_version: expectedVersion,
        request_hash: requestHash,
        record_hash: recordHash,
        payload,
      });
      return { rows: [] };
    }
    if (text.includes("insert into vertex_grant_actions")) {
      const [, , grantId, ver, action] = params as [
        string,
        string,
        string,
        string,
        string,
      ];
      const key = `${grantId}:${ver}`;
      actions.set(key, [...(actions.get(key) ?? []), action]);
      return { rows: [] };
    }
    if (text.includes("insert into vertex_grant_current")) {
      const [accountAlias, environment, grantId, ver, revision] = params as [
        string,
        string,
        string,
        string,
        string,
      ];
      current.set(grantId, {
        account_alias: accountAlias,
        environment,
        grant_id: grantId,
        current_version: ver,
        revision,
      });
      return { rows: [] };
    }
    if (text.includes("update vertex_grant_current")) {
      const [ver, revision, , , grantId, expectedVersion, expectedRevision] =
        params as [string, string, string, string, string, string, string];
      const existing = current.get(grantId);
      if (
        existing &&
        existing["current_version"] === expectedVersion &&
        existing["revision"] === expectedRevision
      ) {
        current.set(grantId, {
          ...existing,
          current_version: ver,
          revision,
        });
        return { rows: [{ grant_id: grantId }] };
      }
      return { rows: [] };
    }
    if (text.includes("select request_hash from vertex_grant_versions")) {
      const [, , grantId, ver] = params as [string, string, string, string];
      const found = versions.get(`${grantId}:${ver}`);
      return { rows: found ? [{ request_hash: found["request_hash"] }] : [] };
    }
    if (text.includes("join vertex_grant_actions a")) {
      const all = [...bindings.keys()]
        .map(buildJoinedRow)
        .filter(
          (row): row is Record<string, unknown> =>
            row !== null && row["version_status"] === "granted"
        );
      if (text.includes("b.resource_id = 'account-scope'")) {
        const [actorId, validFromLimit, expiresAtLimit, recordedAtLimit] =
          params as [string, string, string, string];
        return {
          rows: all.filter(
            (r) =>
              r["grantee_actor_id"] === actorId &&
              r["collection_key"] === "" &&
              r["resource_id"] === "account-scope" &&
              BigInt(r["valid_from_ns"] as string) <= BigInt(validFromLimit) &&
              BigInt(r["expires_at_ns"] as string) > BigInt(expiresAtLimit) &&
              BigInt(r["recorded_at_ns"] as string) <= BigInt(recordedAtLimit)
          ),
        };
      }
      const [
        accountAlias,
        environment,
        actorId,
        collectionKey,
        resourceId,
        action,
        validFromLimit,
        expiresAtLimit,
        recordedAtLimit,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
      return {
        rows: all.filter(
          (r) =>
            r["account_alias"] === accountAlias &&
            r["environment"] === environment &&
            r["grantee_actor_id"] === actorId &&
            r["collection_key"] === collectionKey &&
            r["resource_id"] === resourceId &&
            (r["action_list"] as string[]).includes(action) &&
            BigInt(r["valid_from_ns"] as string) <= BigInt(validFromLimit) &&
            BigInt(r["expires_at_ns"] as string) > BigInt(expiresAtLimit) &&
            BigInt(r["recorded_at_ns"] as string) <= BigInt(recordedAtLimit)
        ),
      };
    }
    if (text.includes("where b.grant_id like")) {
      const rows = [...bindings.keys()]
        .map(buildJoinedRow)
        .filter((row): row is Record<string, unknown> => row !== null);
      return { rows };
    }
    if (text.includes("b.grant_id =")) {
      const grantId = params.at(-1) as string;
      const row = buildJoinedRow(grantId);
      return { rows: row ? [row] : [] };
    }
    return { rows: [] };
  });

  const db = {
    execute,
    transaction: async <T>(fn: (tx: Database) => Promise<T>) =>
      await fn({ execute } as unknown as Database),
  } as unknown as Database;

  return { db, writeOrder, execute };
};

describe("createVertexViewerGrantService", () => {
  it("returns undefined for invalid appUrl", () => {
    const { db } = createInMemoryGrantDb();
    expect(
      createVertexViewerGrantService({
        appUrl: "not-a-url",
        db,
        request: makeRequest("/api/orpc/vertex/viewerGrants/grant"),
        requireSession: async () => ownerSession(),
        operatorEmails: ["owner@example.test"],
        agentViewerEmails: ["viewer@example.test"],
      })
    ).toBeUndefined();
    expect(
      createVertexViewerGrantService({
        appUrl: APP_URL,
        db,
        request: makeRequest("/api/orpc/vertex/viewerGrants/grant"),
        requireSession: async () => ownerSession(),
        operatorEmails: undefined as never,
        agentViewerEmails: ["viewer@example.test"],
      })
    ).toBeUndefined();
    expect(
      createVertexViewerGrantService({
        appUrl: APP_URL,
        db,
        request: makeRequest("/api/orpc/vertex/viewerGrants/grant"),
        requireSession: async () => ownerSession(),
        operatorEmails: ["owner@example.test"],
        agentViewerEmails: undefined as never,
      })
    ).toBeUndefined();
  });

  it("issues portfolio then account-scope, lists verified grants, advances versions on re-grant, and revokes account-scope then portfolio", async () => {
    const { db, writeOrder } = createInMemoryGrantDb();
    let currentTime = NOW_ISO;
    const clock = { now: () => currentTime };

    const issueService = createVertexViewerGrantService({
      appUrl: APP_URL,
      db,
      request: makeRequest("/api/orpc/vertex/viewerGrants/grant", {
        secFetchSite: "same-origin",
      }),
      requireSession: async () => ownerSession(),
      operatorEmails: ["owner@example.test"],
      agentViewerEmails: ["viewer@example.test"],
      clock,
    });
    expect(issueService).toBeDefined();
    if (!issueService) return;

    expect(issueService.now()).toBe(NOW_ISO);
    await expect(issueService.listKnownScopes()).resolves.toEqual([
      { accountAlias: "ibkr-live", environment: "live" },
      { accountAlias: "ibkr-paper", environment: "paper" },
    ]);

    const initialSnapshots = await issueService.snapshotPair({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    expect(initialSnapshots.accountScope.current).toBeNull();
    expect(initialSnapshots.portfolio.current).toBeNull();

    const issued = await issueService.issuePair({
      callerActorId: "owner-1",
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      validFrom: NOW_ISO,
      expiresAt: EXPIRES_ISO,
      snapshots: initialSnapshots,
    });
    expect(issued.map((x) => `${x.resourceId}:${x.version}`)).toEqual([
      "portfolio:1.0.0",
      "account-scope:1.0.0",
    ]);
    expect(writeOrder).toEqual([
      "granted:portfolio:1.0.0",
      "granted:account-scope:1.0.0",
    ]);

    const listed = await issueService.listManagedGrants();
    expect(listed).toHaveLength(2);
    expect(listed.every((row) => row.recordedAt === NOW_ISO)).toBe(true);

    // Real Vertex authorization verifies both listAuthorizedScopes and portfolio read
    const readAuth = createVertexAuthorization(db, { clock });
    expect(
      await readAuth.listAuthorizedScopes({ actorId: "viewer-1" })
    ).toEqual([{ accountAlias: "ibkr-paper", environment: "paper" }]);
    expect(
      await readAuth.authorize({
        principal: { actorId: "viewer-1" },
        scope: { accountAlias: "ibkr-paper", environment: "paper" },
        collectionId: null,
        resourceId: "portfolio",
        action: "read",
        now: currentTime,
      })
    ).toBe(true);

    // Revoke using a revoke request (account-scope first, then portfolio)
    currentTime = "2026-12-01T15:00:00.000Z";
    const revokeService = createVertexViewerGrantService({
      appUrl: APP_URL,
      db,
      request: makeRequest("/api/orpc/vertex/viewerGrants/revoke"),
      requireSession: async () => ownerSession(),
      operatorEmails: ["owner@example.test"],
      agentViewerEmails: ["viewer@example.test"],
      clock,
    });
    expect(revokeService).toBeDefined();
    if (!revokeService) return;

    const beforeRevoke = await revokeService.snapshotPair({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    const targets = [
      beforeRevoke.accountScope.current,
      beforeRevoke.portfolio.current,
    ].filter((x): x is ManagedViewerGrantRecord => x !== null);
    const revoked = await revokeService.revokeTargets({
      callerActorId: "owner-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      revokedAt: currentTime,
      targets,
    });
    const afterRevokeListed = await revokeService.listManagedGrants();
    expect(
      afterRevokeListed.every((row) => row.recordedAt === currentTime)
    ).toBe(true);
    expect(
      await readAuth.listAuthorizedScopes({ actorId: "viewer-1" })
    ).toEqual([]);
    expect(
      await readAuth.authorize({
        principal: { actorId: "viewer-1" },
        scope: { accountAlias: "ibkr-paper", environment: "paper" },
        collectionId: null,
        resourceId: "portfolio",
        action: "read",
        now: currentTime,
      })
    ).toBe(false);
    expect(revoked.map((x) => `${x.resourceId}:${x.version}`)).toEqual([
      "account-scope:2.0.0",
      "portfolio:2.0.0",
    ]);
    expect(writeOrder.slice(2)).toEqual([
      "revoked:account-scope:2.0.0",
      "revoked:portfolio:2.0.0",
    ]);

    // Re-grant advances to 3.0.0 on the same deterministic grantId
    currentTime = "2026-12-01T16:00:00.000Z";
    const beforeRegrant = await issueService.snapshotPair({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    const regranted = await issueService.issuePair({
      callerActorId: "owner-1",
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      validFrom: currentTime,
      expiresAt: "2026-12-02T16:00:00.000Z",
      snapshots: beforeRegrant,
    });
    expect(regranted.map((x) => x.version)).toEqual(["3.0.0", "3.0.0"]);
  });

  it("denies mutation inside privilegedAuthorization on bad request provenance, session failure, self-grant, clock skew, or TTL violation", async () => {
    const { db } = createInMemoryGrantDb();
    const baseOptions = {
      appUrl: APP_URL,
      db,
      operatorEmails: ["owner@example.test"],
      agentViewerEmails: ["viewer@example.test"],
      clock: { now: () => NOW_ISO },
    };

    const runIssue = async (
      request: Request,
      requireSession: () => Promise<SafeAuthSession>,
      overrides: Partial<{
        callerActorId: string;
        granteeActorId: string;
        validFrom: string;
        expiresAt: string;
        clock: Readonly<{ now: () => string }>;
      }> = {}
    ) => {
      const svc = createVertexViewerGrantService({
        ...baseOptions,
        request,
        requireSession,
        ...(overrides.clock ? { clock: overrides.clock } : {}),
      });
      if (!svc) throw new Error("expected service");
      const granteeActorId = overrides.granteeActorId ?? "viewer-1";
      const snapshots = await svc.snapshotPair({
        granteeActorId,
        accountAlias: "ibkr-paper",
        environment: "paper",
      });
      return await svc.issuePair({
        callerActorId: overrides.callerActorId ?? "owner-1",
        granteeActorId,
        accountAlias: "ibkr-paper",
        environment: "paper",
        validFrom: overrides.validFrom ?? NOW_ISO,
        expiresAt: overrides.expiresAt ?? EXPIRES_ISO,
        snapshots,
      });
    };

    // Wrong HTTP method / cross-origin / x-api-key / aborted / unparseable request URL
    const aborted = new AbortController();
    aborted.abort();
    const badRequests = [
      makeRequest("/api/orpc/vertex/viewerGrants/grant", { method: "GET" }),
      makeRequest("/api/orpc/vertex/viewerGrants/grant", {
        origin: "https://evil.test",
      }),
      makeRequest("/api/orpc/vertex/viewerGrants/grant", {
        secFetchSite: "cross-site",
      }),
      makeRequest("/api/orpc/vertex/viewerGrants/grant", {
        apiKey: "vrk_secret",
      }),
      makeRequest("/api/orpc/vertex/viewerGrants/grant", {
        signal: aborted.signal,
      }),
      makeRequest("/api/orpc/vertex/viewerGrants/revoke"),
      {
        url: "not a url",
        method: "POST",
        headers: new Headers(),
        signal: new AbortController().signal,
      } as unknown as Request,
    ];
    for (const req of badRequests) {
      await expect(
        runIssue(req, async () => ownerSession())
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }

    // Session rejected / throwing / expired / wrong role
    await expect(
      runIssue(makeRequest("/api/orpc/vertex/viewerGrants/grant"), async () => {
        throw new Error("session down");
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      runIssue(makeRequest("/api/orpc/vertex/viewerGrants/grant"), async () =>
        ownerSession({ role: "member" })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      runIssue(makeRequest("/api/orpc/vertex/viewerGrants/grant"), async () =>
        ownerSession({ expiresAt: new Date("2026-12-01T13:00:00.000Z") })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Self-grant denied
    await expect(
      runIssue(
        makeRequest("/api/orpc/vertex/viewerGrants/grant"),
        async () => ownerSession(),
        { granteeActorId: "owner-1" }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // TTL out of bounds (<1h and >720h) denied
    await expect(
      runIssue(
        makeRequest("/api/orpc/vertex/viewerGrants/grant"),
        async () => ownerSession(),
        { expiresAt: "2026-12-01T14:30:00.000Z" }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      runIssue(
        makeRequest("/api/orpc/vertex/viewerGrants/grant"),
        async () => ownerSession(),
        { expiresAt: "2027-02-01T14:00:00.000Z" }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Backward clock skew (reqNowNs > actualAtNs)
    let ticks = 0;
    const backwardClock = {
      now: () => {
        ticks += 1;
        return ticks === 1
          ? "2026-12-01T14:05:00.000Z"
          : "2026-12-01T14:00:00.000Z";
      },
    };
    await expect(
      runIssue(
        makeRequest("/api/orpc/vertex/viewerGrants/grant"),
        async () => ownerSession(),
        { clock: backwardClock }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("maps VertexStoreError codes and unexpected errors consistently", async () => {
    const cases: readonly [
      unknown,
      "CONFLICT" | "FORBIDDEN" | "BAD_REQUEST" | "STORAGE_FAILURE",
    ][] = [
      [new VertexStoreError("conflict"), "CONFLICT"],
      [new VertexStoreError("denied"), "FORBIDDEN"],
      [new VertexStoreError("invalid"), "BAD_REQUEST"],
      [new VertexStoreError("integrity"), "STORAGE_FAILURE"],
      [new VertexViewerGrantServiceError("CONFLICT"), "CONFLICT"],
      [new Error("boom"), "STORAGE_FAILURE"],
    ];

    for (const [err, expectedCode] of cases) {
      const failingDb = {
        execute: vi.fn(async () => {
          throw err;
        }),
        transaction: vi.fn(async () => {
          throw err;
        }),
      } as unknown as Database;
      const svc = createVertexViewerGrantService({
        appUrl: APP_URL,
        db: failingDb,
        request: makeRequest("/api/orpc/vertex/viewerGrants/revoke"),
        requireSession: async () => ownerSession(),
        operatorEmails: ["owner@example.test"],
        agentViewerEmails: ["viewer@example.test"],
      });
      if (!svc) throw new Error("expected service");
      await expect(svc.listKnownScopes()).rejects.toMatchObject({
        code: expectedCode,
      });
      await expect(svc.listManagedGrants()).rejects.toMatchObject({
        code: expectedCode,
      });
      await expect(
        svc.snapshotPair({
          granteeActorId: "viewer-1",
          accountAlias: "ibkr-paper",
          environment: "paper",
        })
      ).rejects.toMatchObject({ code: expectedCode });

      const fakeGrantId = await deterministicViewerGrantId({
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-paper",
        environment: "paper",
        resourceId: "account-scope",
      });
      const target: ManagedViewerGrantRecord = {
        grantId: fakeGrantId,
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-paper",
        environment: "paper",
        resourceId: "account-scope",
        status: "granted",
        version: "1.0.0",
        revision: "1",
        validFrom: NOW_ISO,
        expiresAt: EXPIRES_ISO,
        recordedAt: NOW_ISO,
        recordedByActorId: "owner-1",
        actions: ["read"],
      };
      await expect(
        svc.revokeTargets({
          callerActorId: "owner-1",
          accountAlias: "ibkr-paper",
          environment: "paper",
          revokedAt: NOW_ISO,
          targets: [target],
        })
      ).rejects.toMatchObject({
        code:
          err instanceof VertexViewerGrantServiceError
            ? "STORAGE_FAILURE"
            : expectedCode,
      });
    }
  });

  it("handles default clock and fails closed with CONFLICT when concurrent mutation advances version", async () => {
    const { db } = createInMemoryGrantDb();
    const svc = createVertexViewerGrantService({
      appUrl: APP_URL,
      db,
      request: makeRequest("/api/orpc/vertex/viewerGrants/grant"),
      requireSession: async () =>
        ownerSession({ expiresAt: new Date(Date.now() + 86_400_000) }),
      operatorEmails: ["owner@example.test"],
      agentViewerEmails: ["viewer@example.test"],
    });
    if (!svc) throw new Error("expected service");
    expect(timestampToEpochNanoseconds(svc.now()) > 0n).toBe(true);

    const staleSnapshots = await svc.snapshotPair({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    const nowIso = svc.now();
    const expIso = new Date(Date.now() + 86_400_000).toISOString();
    await svc.issuePair({
      callerActorId: "owner-1",
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      validFrom: nowIso,
      expiresAt: expIso,
      snapshots: staleSnapshots,
    });

    // Second call with stale snapshot (expectedVersion: null) must fail with CONFLICT
    await expect(
      svc.issuePair({
        callerActorId: "owner-1",
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-paper",
        environment: "paper",
        validFrom: nowIso,
        expiresAt: new Date(Date.now() + 172_800_000).toISOString(),
        snapshots: staleSnapshots,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(typeof (await hashArtifact({ ok: true }))).toBe("string");
  });

  it("rejects non-paper/live environment and non-allowlisted resourceId inside privilegedAuthorization", async () => {
    const { db } = createInMemoryGrantDb();
    const svc = createVertexViewerGrantService({
      appUrl: APP_URL,
      db,
      request: makeRequest("/api/orpc/vertex/viewerGrants/grant"),
      requireSession: async () => ownerSession(),
      operatorEmails: ["owner@example.test"],
      agentViewerEmails: ["viewer@example.test"],
      clock: { now: () => NOW_ISO },
    });
    if (!svc) throw new Error("expected service");
    const snaps = await svc.snapshotPair({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    await expect(
      svc.issuePair({
        callerActorId: "owner-1",
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-paper",
        environment: "research" as never,
        validFrom: NOW_ISO,
        expiresAt: EXPIRES_ISO,
        snapshots: snaps,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      svc.issuePair({
        callerActorId: "owner-1",
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-paper",
        environment: "paper",
        validFrom: NOW_ISO,
        expiresAt: EXPIRES_ISO,
        snapshots: {
          ...snaps,
          portfolio: { ...snaps.portfolio, resourceId: "orders" as never },
        },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("fails closed with CONFLICT on step 2 when a concurrent revoke races an in-flight grant", async () => {
    const { db } = createInMemoryGrantDb();
    let currentTime = NOW_ISO;
    const clock = { now: () => currentTime };
    const issueSvc = createVertexViewerGrantService({
      appUrl: APP_URL,
      db,
      request: makeRequest("/api/orpc/vertex/viewerGrants/grant"),
      requireSession: async () => ownerSession(),
      operatorEmails: ["owner@example.test"],
      agentViewerEmails: ["viewer@example.test"],
      clock,
    });
    const revokeSvc = createVertexViewerGrantService({
      appUrl: APP_URL,
      db,
      request: makeRequest("/api/orpc/vertex/viewerGrants/revoke"),
      requireSession: async () => ownerSession(),
      operatorEmails: ["owner@example.test"],
      agentViewerEmails: ["viewer@example.test"],
      clock,
    });
    if (!(issueSvc && revokeSvc)) throw new Error("expected services");

    // Seed active 1.0.0 grants first
    const initSnaps = await issueSvc.snapshotPair({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    await issueSvc.issuePair({
      callerActorId: "owner-1",
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      validFrom: currentTime,
      expiresAt: EXPIRES_ISO,
      snapshots: initSnaps,
    });

    // Re-grant snapshots version 1.0.0 for both portfolio and account-scope
    currentTime = "2026-12-01T15:00:00.000Z";
    const regrantSnaps = await issueSvc.snapshotPair({
      granteeActorId: "viewer-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
    });
    const scopeTarget = regrantSnaps.accountScope.current;
    if (!scopeTarget) throw new Error("expected account-scope row");

    // Concurrent revoke advances account-scope to 2.0.0 (revoked) right before re-grant runs
    await revokeSvc.revokeTargets({
      callerActorId: "owner-1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      revokedAt: currentTime,
      targets: [scopeTarget],
    });

    // Re-grant writes portfolio (1.0.0 -> 2.0.0) on step 1, then fails closed with CONFLICT
    // on step 2 (account-scope expectedVersion 1.0.0 != 2.0.0) without resurrecting account-scope.
    await expect(
      issueSvc.issuePair({
        callerActorId: "owner-1",
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-paper",
        environment: "paper",
        validFrom: currentTime,
        expiresAt: "2026-12-02T15:00:00.000Z",
        snapshots: regrantSnaps,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const readAuth = createVertexAuthorization(db, { clock });
    expect(
      await readAuth.listAuthorizedScopes({ actorId: "viewer-1" })
    ).toEqual([]);
  });
});
