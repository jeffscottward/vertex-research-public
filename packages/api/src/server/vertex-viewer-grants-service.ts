import {
  AGENT_API_KEY_HEADER,
  type SafeAuthSession,
} from "@darkfactory/auth/types";
import type { Database } from "@darkfactory/db/server";
import {
  createVertexAuthorization,
  deterministicViewerGrantId,
  getVerifiedManagedGrant,
  listKnownViewerCandidateScopes,
  listManagedViewerGrants,
  type ManagedViewerCandidateScope,
  type ManagedViewerGrantEnvironment,
  type ManagedViewerGrantRecord,
  type ManagedViewerGrantResource,
  nextViewerGrantVersion,
  type VertexGrantPrivilegeRequest,
  VertexStoreError,
} from "@darkfactory/db/server/vertex";
import {
  canonicalArtifactJson,
  timestampToEpochNanoseconds,
} from "@darkfactory/shared/vertex";
import {
  VIEWER_GRANT_MAX_TTL_HOURS,
  VIEWER_GRANT_MIN_TTL_HOURS,
} from "../contracts/vertex-viewer-grants.ts";

// Closed request-bound service for owner-managed agent viewer scope grants.
// Mirrors vertex-local-setup.ts: the ordinary Vertex repository never receives
// privilegedAuthorization, and this service never exposes a generic grant factory.

export type VertexViewerGrantErrorCode =
  | "BAD_REQUEST"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "SERVICE_UNAVAILABLE";

export class VertexViewerGrantServiceError extends Error {
  readonly code: VertexViewerGrantErrorCode;
  constructor(code: VertexViewerGrantErrorCode, message?: string) {
    super(message ?? code);
    this.name = "VertexViewerGrantServiceError";
    this.code = code;
  }
}

export type ManagedGrantSnapshot = Readonly<{
  resourceId: ManagedViewerGrantResource;
  grantId: string;
  current: ManagedViewerGrantRecord | null;
}>;

export type ManagedGrantSnapshotPair = Readonly<{
  accountScope: ManagedGrantSnapshot;
  portfolio: ManagedGrantSnapshot;
}>;

export type ManagedGrantWriteOutcome = Readonly<{
  resourceId: ManagedViewerGrantResource;
  grantId: string;
  version: string;
  writeStatus: "recorded" | "duplicate";
}>;

export type VertexViewerGrantService = Readonly<{
  now: () => string;
  listKnownScopes: () => Promise<readonly ManagedViewerCandidateScope[]>;
  listManagedGrants: () => Promise<readonly ManagedViewerGrantRecord[]>;
  snapshotPair: (
    input: Readonly<{
      granteeActorId: string;
      accountAlias: string;
      environment: ManagedViewerGrantEnvironment;
    }>
  ) => Promise<ManagedGrantSnapshotPair>;
  issuePair: (
    input: Readonly<{
      callerActorId: string;
      granteeActorId: string;
      accountAlias: string;
      environment: ManagedViewerGrantEnvironment;
      validFrom: string;
      expiresAt: string;
      snapshots: ManagedGrantSnapshotPair;
    }>
  ) => Promise<readonly [ManagedGrantWriteOutcome, ManagedGrantWriteOutcome]>;
  revokeTargets: (
    input: Readonly<{
      callerActorId: string;
      accountAlias: string;
      environment: ManagedViewerGrantEnvironment;
      revokedAt: string;
      targets: readonly ManagedViewerGrantRecord[];
    }>
  ) => Promise<readonly ManagedGrantWriteOutcome[]>;
}>;

export type VertexViewerGrantServiceOptions = Readonly<{
  appUrl: string;
  db: Database;
  request: Request;
  requireSession: () => Promise<SafeAuthSession>;
  operatorEmails: readonly string[];
  agentViewerEmails: readonly string[];
  clock?: Readonly<{ now: () => string }>;
}>;

const ISSUE_PATHS: Readonly<Record<string, true>> = {
  "/api/orpc/vertex/viewerGrants/grant": true,
  "/api/openapi/vertex/viewer-grants": true,
};

const REVOKE_PATHS: Readonly<Record<string, true>> = {
  "/api/orpc/vertex/viewerGrants/revoke": true,
  "/api/openapi/vertex/viewer-grants/revoke": true,
};

const HOUR_NS = 3_600_000_000_000n;
const MIN_TTL_NS = BigInt(VIEWER_GRANT_MIN_TTL_HOURS) * HOUR_NS;
const MAX_TTL_NS = BigInt(VIEWER_GRANT_MAX_TTL_HOURS) * HOUR_NS;

const mapStoreError = (error: unknown): never => {
  if (error instanceof VertexViewerGrantServiceError) throw error;
  if (error instanceof VertexStoreError) {
    if (error.code === "conflict")
      throw new VertexViewerGrantServiceError("CONFLICT");
    if (error.code === "denied")
      throw new VertexViewerGrantServiceError("FORBIDDEN");
    if (error.code === "invalid")
      throw new VertexViewerGrantServiceError("BAD_REQUEST");
  }
  throw new VertexViewerGrantServiceError("SERVICE_UNAVAILABLE");
};

const mutationRequestAllowed = (
  request: Request,
  appOrigin: string,
  allowedPaths: Readonly<Record<string, true>>
): boolean => {
  try {
    const url = new URL(request.url);
    const site = request.headers.get("sec-fetch-site");
    return (
      !request.signal.aborted &&
      request.method === "POST" &&
      url.origin === appOrigin &&
      Object.hasOwn(allowedPaths, url.pathname) &&
      url.search === "" &&
      request.headers.get("origin") === appOrigin &&
      (site === null || site === "same-origin") &&
      !request.headers.has(AGENT_API_KEY_HEADER)
    );
  } catch {
    return false;
  }
};

export const createVertexViewerGrantService = (
  options: VertexViewerGrantServiceOptions
): VertexViewerGrantService | undefined => {
  let appOrigin: string;
  try {
    appOrigin = new URL(options.appUrl).origin;
  } catch {
    return undefined;
  }
  if (
    !(
      Array.isArray(options.operatorEmails) &&
      Array.isArray(options.agentViewerEmails)
    )
  )
    return undefined;
  const clock = options.clock ?? { now: () => new Date().toISOString() };
  const operators = new Set(
    options.operatorEmails.map((email) => email.trim().toLowerCase())
  );
  const viewers = new Set(
    options.agentViewerEmails.map((email) => email.trim().toLowerCase())
  );

  const verifyOwnerSession = async (
    callerActorId: string,
    actualAt: string
  ): Promise<boolean> => {
    try {
      const session = await options.requireSession();
      const email = session.user.email.trim().toLowerCase();
      const nowMs = Number(timestampToEpochNanoseconds(actualAt) / 1_000_000n);
      return (
        session.principal.status === "active" &&
        session.user.status === "active" &&
        session.user.emailVerified === true &&
        session.user.role === "admin" &&
        session.principal.role === "admin" &&
        operators.has(email) &&
        !viewers.has(email) &&
        session.principal.userId === callerActorId &&
        session.user.id === callerActorId &&
        session.session.userId === callerActorId &&
        Number.isFinite(session.session.expiresAt.getTime()) &&
        session.session.expiresAt.getTime() > nowMs
      );
    } catch {
      return false;
    }
  };

  const privilegeRequestShapeValid = (
    request: VertexGrantPrivilegeRequest,
    callerActorId: string,
    reqNowNs: bigint
  ): boolean => {
    if (request.binding.granteeActorId === callerActorId) return false;
    const env = request.binding.scope.environment;
    const res = request.binding.resourceId;
    const envAllowed = env === "paper" || env === "live";
    const resAllowed = res === "account-scope" || res === "portfolio";
    if (!(envAllowed && resAllowed)) return false;
    if (request.action !== "issue-grant") return true;
    const validFromNs = timestampToEpochNanoseconds(request.validFrom);
    const expiresAtNs = timestampToEpochNanoseconds(request.expiresAt);
    const ttlNs = expiresAtNs - validFromNs;
    return (
      validFromNs <= reqNowNs &&
      reqNowNs < expiresAtNs &&
      ttlNs >= MIN_TTL_NS &&
      ttlNs <= MAX_TTL_NS
    );
  };

  const buildAuthorizer = (
    expected: Omit<VertexGrantPrivilegeRequest, "now">,
    allowedPaths: Readonly<Record<string, true>>
  ) => {
    const callerActorId = expected.principal.actorId;
    return async (request: VertexGrantPrivilegeRequest): Promise<boolean> => {
      if (!mutationRequestAllowed(options.request, appOrigin, allowedPaths))
        return false;
      const actualAt = clock.now();
      if (!(await verifyOwnerSession(callerActorId, actualAt))) return false;
      const reqNowNs = timestampToEpochNanoseconds(request.now);
      if (reqNowNs > timestampToEpochNanoseconds(actualAt)) return false;
      if (!privilegeRequestShapeValid(request, callerActorId, reqNowNs))
        return false;
      return (
        canonicalArtifactJson(request) ===
        canonicalArtifactJson({ ...expected, now: request.now })
      );
    };
  };

  const listKnownScopes: VertexViewerGrantService["listKnownScopes"] =
    async () => {
      try {
        return await listKnownViewerCandidateScopes(options.db);
      } catch (error) {
        return mapStoreError(error);
      }
    };

  const listManagedGrants: VertexViewerGrantService["listManagedGrants"] =
    async () => {
      try {
        return await listManagedViewerGrants(options.db);
      } catch (error) {
        return mapStoreError(error);
      }
    };

  const snapshotPair: VertexViewerGrantService["snapshotPair"] = async ({
    granteeActorId,
    accountAlias,
    environment,
  }) => {
    try {
      const scope = { accountAlias, environment };
      const [accountScopeId, portfolioId] = await Promise.all([
        deterministicViewerGrantId({
          granteeActorId,
          accountAlias,
          environment,
          resourceId: "account-scope",
        }),
        deterministicViewerGrantId({
          granteeActorId,
          accountAlias,
          environment,
          resourceId: "portfolio",
        }),
      ]);
      const [accountScopeCurrent, portfolioCurrent] = await Promise.all([
        getVerifiedManagedGrant(options.db, scope, accountScopeId),
        getVerifiedManagedGrant(options.db, scope, portfolioId),
      ]);
      return {
        accountScope: {
          resourceId: "account-scope",
          grantId: accountScopeId,
          current: accountScopeCurrent,
        },
        portfolio: {
          resourceId: "portfolio",
          grantId: portfolioId,
          current: portfolioCurrent,
        },
      };
    } catch (error) {
      return mapStoreError(error);
    }
  };

  const issueSingle = async (
    callerActorId: string,
    granteeActorId: string,
    accountAlias: string,
    environment: ManagedViewerGrantEnvironment,
    validFrom: string,
    expiresAt: string,
    snapshot: ManagedGrantSnapshot,
    sharedClock: Readonly<{ now: () => string }>
  ): Promise<ManagedGrantWriteOutcome> => {
    const expectedVersion = snapshot.current?.version ?? null;
    const version = nextViewerGrantVersion(expectedVersion);
    const binding = {
      grantId: snapshot.grantId,
      granteeActorId,
      scope: { accountAlias, environment },
      collectionId: null,
      resourceId: snapshot.resourceId,
      actions: ["read"] as const,
    };
    const authorize = buildAuthorizer(
      {
        principal: { actorId: callerActorId },
        action: "issue-grant",
        binding,
        version,
        expectedVersion,
        validFrom,
        expiresAt,
      },
      ISSUE_PATHS
    );
    const authorization = createVertexAuthorization(options.db, {
      clock: sharedClock,
      privilegedAuthorization: { authorize },
    });
    const writeStatus = await authorization.issueGrant({
      principal: { actorId: callerActorId },
      ...binding,
      version,
      expectedVersion,
      validFrom,
      expiresAt,
    });
    return {
      resourceId: snapshot.resourceId,
      grantId: snapshot.grantId,
      version,
      writeStatus,
    };
  };

  // Fail-closed order: write "portfolio" first, then "account-scope".
  // If step 2 fails, the scope stays invisible in listAuthorizedScopes and blocked by requireVertexScope.
  const issuePair: VertexViewerGrantService["issuePair"] = async (input) => {
    const capturedNow = clock.now();
    const sharedClock = { now: () => capturedNow };
    try {
      const portfolioOutcome = await issueSingle(
        input.callerActorId,
        input.granteeActorId,
        input.accountAlias,
        input.environment,
        input.validFrom,
        input.expiresAt,
        input.snapshots.portfolio,
        sharedClock
      );
      const scopeOutcome = await issueSingle(
        input.callerActorId,
        input.granteeActorId,
        input.accountAlias,
        input.environment,
        input.validFrom,
        input.expiresAt,
        input.snapshots.accountScope,
        sharedClock
      );
      return [portfolioOutcome, scopeOutcome] as const;
    } catch (error) {
      return mapStoreError(error);
    }
  };

  const revokeTargets: VertexViewerGrantService["revokeTargets"] = async (
    input
  ) => {
    const sharedClock = { now: () => input.revokedAt };
    try {
      const outcomes: ManagedGrantWriteOutcome[] = [];
      for (const target of input.targets) {
        const expectedVersion = target.version;
        const version = nextViewerGrantVersion(expectedVersion);
        const binding = {
          grantId: target.grantId,
          granteeActorId: target.granteeActorId,
          scope: {
            accountAlias: input.accountAlias,
            environment: input.environment,
          },
          collectionId: null,
          resourceId: target.resourceId,
          actions: ["read"] as const,
        };
        const authorize = buildAuthorizer(
          {
            principal: { actorId: input.callerActorId },
            action: "revoke-grant",
            binding,
            version,
            expectedVersion,
            validFrom: target.validFrom,
            expiresAt: target.expiresAt,
          },
          REVOKE_PATHS
        );
        const authorization = createVertexAuthorization(options.db, {
          clock: sharedClock,
          privilegedAuthorization: { authorize },
        });
        const writeStatus = await authorization.revokeGrant({
          principal: { actorId: input.callerActorId },
          grantId: target.grantId,
          scope: {
            accountAlias: input.accountAlias,
            environment: input.environment,
          },
          collectionId: null,
          version,
          expectedVersion,
        });
        outcomes.push({
          resourceId: target.resourceId,
          grantId: target.grantId,
          version,
          writeStatus,
        });
      }
      return outcomes;
    } catch (error) {
      return mapStoreError(error);
    }
  };

  return Object.freeze({
    now: () => clock.now(),
    listKnownScopes,
    listManagedGrants,
    snapshotPair,
    issuePair,
    revokeTargets,
  });
};
