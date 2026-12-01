import { randomUUID } from "node:crypto";
import { AuthAuthorizationError } from "@darkfactory/auth/server";
import type {
  ViewerGrantAuditRepository,
  ViewerGrantUserRecord,
} from "@darkfactory/db/server";
import type {
  ManagedViewerCandidateScope,
  ManagedViewerGrantRecord,
  ManagedViewerGrantResource,
} from "@darkfactory/db/server/vertex";
import type { SemanticEvent } from "@darkfactory/observability/port";
import { timestampToEpochNanoseconds } from "@darkfactory/shared/vertex";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import { IdentifierSchema } from "../contracts/vertex.ts";
import type {
  ConfiguredAgentViewerOutput,
  ViewerEligibilityReason,
  ViewerGrantGroupOutput,
  ViewerGrantGroupState,
} from "../contracts/vertex-viewer-grants.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import {
  PASSWORD_FAILURE_LIMIT,
  PASSWORD_FAILURE_WINDOW_MS,
  passwordStepUp,
  type StepUpOutcome,
} from "./password-step-up.ts";
import {
  type ManagedGrantSnapshotPair,
  type ManagedGrantWriteOutcome,
  VertexViewerGrantServiceError,
  type VertexViewerGrantService,
} from "./vertex-viewer-grants-service.ts";

// Owner-only oRPC router for read-only paper/live agent viewer scope grants
// (card vertex-agent-viewer-scope-grant-route). Browser session of an active,
// email-verified admin on VERTEX_OPERATOR_EMAILS only; API keys and read-only
// agent viewers are refused on every procedure (including GET list).

const api = implement(appContract).$context<ApiContext>();

const SESSION_REQUIRED_MESSAGE =
  "Browser session required; API keys cannot manage agent viewer grants";
const OWNER_REQUIRED_MESSAGE =
  "Owner (admin operator) access required to manage agent viewer grants";

type ViewerGrantErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "SERVICE_UNAVAILABLE";

type ViewerGrantErrorFactories = Readonly<
  Record<ViewerGrantErrorCode, (options?: { message?: string }) => Error>
>;

const factories = (errors: unknown): ViewerGrantErrorFactories =>
  errors as ViewerGrantErrorFactories;

const emitSemanticEvent = async (
  context: ApiContext,
  action: "grant" | "revoke",
  occurredAt: string,
  outcome: "success" | "failure",
  attributes: Readonly<Record<string, string | boolean>>
): Promise<void> => {
  if (context.semanticEvents === undefined) return;
  const event: SemanticEvent = {
    action,
    attributes,
    correlation: {
      ...(context.span?.correlation ?? {}),
      procedure: `vertex.viewerGrants.${action}`,
      requestId: context.requestId,
    },
    entityType: "vertex_viewer_grant",
    eventId: randomUUID(),
    name: `vertex.viewerGrants.${action}`,
    occurredAt,
    outcome,
    source: "api",
  };
  try {
    await context.semanticEvents.emit(event);
  } catch {
    // Best-effort telemetry; audit_records holds the durable gate.
  }
};

const refuseApiKeys = api.middleware(async ({ context, next, errors }) => {
  if (context.agentApiKeyPresented === true) {
    throw factories(errors).FORBIDDEN({ message: SESSION_REQUIRED_MESSAGE });
  }
  return await next({});
});

const requireOwner = api.middleware(async ({ context, next, errors }) => {
  if (context.callerCanWrite !== true) {
    throw factories(errors).FORBIDDEN({ message: OWNER_REQUIRED_MESSAGE });
  }
  try {
    await context.requireRole("admin");
  } catch (error) {
    if (error instanceof AuthAuthorizationError) {
      if (error.status === 401) throw factories(errors).UNAUTHORIZED();
      throw factories(errors).FORBIDDEN({ message: OWNER_REQUIRED_MESSAGE });
    }
    throw factories(errors).SERVICE_UNAVAILABLE();
  }
  return await next({});
});

const requireService = (
  context: ApiContext,
  errors: unknown
): Readonly<{
  service: VertexViewerGrantService;
  audit: ViewerGrantAuditRepository;
}> => {
  const service = context.vertexViewerGrants;
  const audit = context.repositories.viewerGrantAudit;
  if (service === undefined || audit === undefined) {
    throw factories(errors).SERVICE_UNAVAILABLE();
  }
  return { service, audit };
};

const mapServiceError = (error: unknown, errors: unknown): never => {
  if (error instanceof VertexViewerGrantServiceError) {
    if (error.code === "STORAGE_FAILURE") {
      throw factories(errors).SERVICE_UNAVAILABLE();
    }
    throw factories(errors)[error.code]();
  }
  throw factories(errors).SERVICE_UNAVAILABLE();
};

const normalizedSet = (emails: readonly string[] | undefined): Set<string> =>
  new Set(
    (emails ?? [])
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0)
  );

const evaluateViewerEligibility = (
  email: string,
  matches: readonly ViewerGrantUserRecord[],
  operatorSet: ReadonlySet<string>
): ConfiguredAgentViewerOutput => {
  if (operatorSet.has(email)) {
    return {
      email,
      userId: null,
      eligible: false,
      reason: "operator-overlap",
    };
  }
  if (matches.length === 0) {
    return { email, userId: null, eligible: false, reason: "not-found" };
  }
  if (matches.length > 1) {
    return { email, userId: null, eligible: false, reason: "ambiguous-email" };
  }
  const user = matches[0] as ViewerGrantUserRecord;
  if (user.status !== "active") {
    return { email, userId: user.id, eligible: false, reason: "inactive" };
  }
  if (!user.emailVerified) {
    return { email, userId: user.id, eligible: false, reason: "unverified" };
  }
  if (user.role === "admin") {
    return { email, userId: user.id, eligible: false, reason: "admin-role" };
  }
  if (!IdentifierSchema.safeParse(user.id).success) {
    return {
      email,
      userId: null,
      eligible: false,
      reason: "invalid-actor-id",
    };
  }
  return { email, userId: user.id, eligible: true, reason: "ok" };
};

const throwEligibilityError = (
  reason: Exclude<ViewerEligibilityReason, "ok">,
  errors: unknown
): never => {
  const f = factories(errors);
  if (reason === "operator-overlap" || reason === "admin-role") {
    throw f.FORBIDDEN({
      message:
        "Target account is not eligible for read-only agent viewer grants",
    });
  }
  if (reason === "ambiguous-email") {
    throw f.CONFLICT({
      message: "Multiple user rows match this agent viewer email",
    });
  }
  throw f.BAD_REQUEST({
    message: `Agent viewer account is not eligible (${reason})`,
  });
};

const isResourceActive = (
  grant: ManagedViewerGrantRecord,
  nowNs: bigint
): boolean =>
  grant.status === "granted" &&
  timestampToEpochNanoseconds(grant.validFrom) <= nowNs &&
  nowNs < timestampToEpochNanoseconds(grant.expiresAt);

const RESOURCE_ORDER: Readonly<Record<ManagedViewerGrantResource, number>> = {
  "account-scope": 0,
  portfolio: 1,
};

const aggregateGrantGroups = (
  grants: readonly ManagedViewerGrantRecord[],
  usersById: ReadonlyMap<string, ViewerGrantUserRecord>,
  eligibleIds: ReadonlySet<string>,
  nowIso: string
): ViewerGrantGroupOutput[] => {
  const nowNs = timestampToEpochNanoseconds(nowIso);
  const grouped = new Map<string, ManagedViewerGrantRecord[]>();
  for (const grant of grants) {
    const key = `${grant.environment}\0${grant.accountAlias}\0${grant.granteeActorId}`;
    const bucket = grouped.get(key);
    if (bucket === undefined) grouped.set(key, [grant]);
    else bucket.push(grant);
  }

  const output: ViewerGrantGroupOutput[] = [];
  for (const items of grouped.values()) {
    const sorted = [...items].sort(
      (left, right) =>
        RESOURCE_ORDER[left.resourceId] - RESOURCE_ORDER[right.resourceId]
    );
    const first = sorted[0] as ManagedViewerGrantRecord;
    const resources = sorted.map((item) => ({
      resourceId: item.resourceId,
      grantId: item.grantId,
      status: item.status,
      active: isResourceActive(item, nowNs),
      version: item.version,
      revision: item.revision,
      validFrom: item.validFrom,
      expiresAt: item.expiresAt,
      recordedAt: item.recordedAt,
      recordedByActorId: item.recordedByActorId,
    }));

    const activeAccountScope = resources.some(
      (r) => r.resourceId === "account-scope" && r.active
    );
    const activePortfolio = resources.some(
      (r) => r.resourceId === "portfolio" && r.active
    );
    const anyGranted = resources.some((r) => r.status === "granted");
    let state: ViewerGrantGroupState;
    if (activeAccountScope && activePortfolio) state = "active";
    else if (activeAccountScope || activePortfolio) state = "partial";
    else if (anyGranted) state = "expired";
    else state = "revoked";

    const activeResources = resources.filter((r) => r.active);
    const windowSet = activeResources.length > 0 ? activeResources : resources;
    const validFrom = windowSet.reduce(
      (min, item) =>
        timestampToEpochNanoseconds(item.validFrom) <
        timestampToEpochNanoseconds(min)
          ? item.validFrom
          : min,
      (windowSet[0] as (typeof resources)[number]).validFrom
    );
    const expiresAt =
      activeResources.length > 0
        ? activeResources.reduce(
            (min, item) =>
              timestampToEpochNanoseconds(item.expiresAt) <
              timestampToEpochNanoseconds(min)
                ? item.expiresAt
                : min,
            (activeResources[0] as (typeof resources)[number]).expiresAt
          )
        : resources.reduce(
            (max, item) =>
              timestampToEpochNanoseconds(item.expiresAt) >
              timestampToEpochNanoseconds(max)
                ? item.expiresAt
                : max,
            (resources[0] as (typeof resources)[number]).expiresAt
          );
    const newest = resources.reduce(
      (latest, item) =>
        timestampToEpochNanoseconds(item.recordedAt) >
        timestampToEpochNanoseconds(latest.recordedAt)
          ? item
          : latest,
      resources[0] as (typeof resources)[number]
    );

    const user = usersById.get(first.granteeActorId);
    output.push({
      granteeActorId: first.granteeActorId,
      granteeEmail: user ? user.email.trim().toLowerCase() : null,
      orphaned: !eligibleIds.has(first.granteeActorId),
      accountAlias: first.accountAlias,
      environment: first.environment,
      state,
      validFrom,
      expiresAt,
      recordedAt: newest.recordedAt,
      recordedByActorId: newest.recordedByActorId,
      resources,
    });
  }

  return output.sort((left, right) => {
    const env = left.environment.localeCompare(right.environment);
    if (env !== 0) return env;
    const alias = left.accountAlias.localeCompare(right.accountAlias);
    if (alias !== 0) return alias;
    return (left.granteeEmail ?? left.granteeActorId).localeCompare(
      right.granteeEmail ?? right.granteeActorId
    );
  });
};

const stepUpPasswordFailure = (
  outcome: Exclude<StepUpOutcome, { kind: "verified" }>,
  errors: unknown
): never => {
  const f = factories(errors);
  if (outcome.kind === "error") {
    throw f.SERVICE_UNAVAILABLE({
      message: "Password verification could not be completed",
    });
  }
  if (outcome.kind === "locked") {
    throw f.FORBIDDEN({
      message: `Too many wrong passwords (${PASSWORD_FAILURE_LIMIT} in ${PASSWORD_FAILURE_WINDOW_MS / 60_000} minutes); wait and try again`,
    });
  }
  const remaining = PASSWORD_FAILURE_LIMIT - outcome.attempt;
  throw f.FORBIDDEN({
    message: `Wrong password (${remaining} ${remaining === 1 ? "try" : "tries"} left before temporary lockout)`,
  });
};

const viewerGrantsList = api.vertex.viewerGrants.list
  .use(refuseApiKeys)
  .use(requireOperator)
  .use(requireOwner)
  .handler(async ({ context, errors }) => {
    const { service, audit } = requireService(context, errors);
    const operatorSet = normalizedSet(context.operatorEmails);
    const viewerEmails = [...normalizedSet(context.agentViewerEmails)].sort();

    let knownScopes: readonly ManagedViewerCandidateScope[];
    let managedGrants: readonly ManagedViewerGrantRecord[];
    let matchedUsers: readonly ViewerGrantUserRecord[];
    try {
      [knownScopes, managedGrants, matchedUsers] = await Promise.all([
        service.listKnownScopes(),
        service.listManagedGrants(),
        audit.findUsersByNormalizedEmails(viewerEmails),
      ]);
    } catch (error) {
      return mapServiceError(error, errors);
    }

    const byNormalizedEmail = new Map<string, ViewerGrantUserRecord[]>();
    for (const user of matchedUsers) {
      const normalized = user.email.trim().toLowerCase();
      const bucket = byNormalizedEmail.get(normalized);
      if (bucket === undefined) byNormalizedEmail.set(normalized, [user]);
      else bucket.push(user);
    }

    const viewers = viewerEmails.map((email) =>
      evaluateViewerEligibility(
        email,
        byNormalizedEmail.get(email) ?? [],
        operatorSet
      )
    );
    const eligibleIds = new Set(
      viewers
        .filter((viewer) => viewer.eligible && viewer.userId !== null)
        .map((viewer) => viewer.userId as string)
    );

    const usersById = new Map<string, ViewerGrantUserRecord>();
    for (const user of matchedUsers) usersById.set(user.id, user);
    const missingIds = [
      ...new Set(
        managedGrants
          .map((grant) => grant.granteeActorId)
          .filter((id) => !usersById.has(id))
      ),
    ];
    if (missingIds.length > 0) {
      try {
        for (const user of await audit.findUsersByIds(missingIds)) {
          usersById.set(user.id, user);
        }
      } catch {
        throw factories(errors).SERVICE_UNAVAILABLE();
      }
    }

    return {
      viewers,
      knownScopes: [...knownScopes],
      grants: aggregateGrantGroups(
        managedGrants,
        usersById,
        eligibleIds,
        service.now()
      ),
    };
  });

const viewerGrantsGrant = api.vertex.viewerGrants.grant
  .use(refuseApiKeys)
  .use(requireOperator)
  .use(requireOwner)
  .handler(async ({ context, input, errors }) => {
    const { service, audit } = requireService(context, errors);
    const verifyPassword = context.verifyPassword;
    if (verifyPassword === undefined) {
      throw factories(errors).SERVICE_UNAVAILABLE({
        message: "Password verification is not configured on this server",
      });
    }

    const operatorSet = normalizedSet(context.operatorEmails);
    const viewerSet = normalizedSet(context.agentViewerEmails);
    const granteeEmail = input.granteeEmail;
    if (!viewerSet.has(granteeEmail)) {
      throw factories(errors).FORBIDDEN({
        message:
          "Target email is not in VERTEX_AGENT_VIEWER_EMAILS (read-only viewers only)",
      });
    }

    let matchedUsers: readonly ViewerGrantUserRecord[];
    try {
      matchedUsers = await audit.findUsersByNormalizedEmails([granteeEmail]);
    } catch {
      throw factories(errors).SERVICE_UNAVAILABLE();
    }

    const eligibility = evaluateViewerEligibility(
      granteeEmail,
      matchedUsers,
      operatorSet
    );
    if (!eligibility.eligible || eligibility.userId === null) {
      return throwEligibilityError(
        eligibility.reason as Exclude<ViewerEligibilityReason, "ok">,
        errors
      );
    }
    const granteeActorId = eligibility.userId;
    if (granteeActorId === context.principal.userId) {
      throw factories(errors).FORBIDDEN({
        message: "Caller cannot grant agent viewer scopes to themselves",
      });
    }

    const stepUpAtIso = service.now();
    const stepUpAtMs = Number(
      timestampToEpochNanoseconds(stepUpAtIso) / 1_000_000n
    );
    let stepUp: StepUpOutcome;
    try {
      stepUp = await passwordStepUp(
        {
          record: (stage) =>
            audit.record({
              action: `vertex.viewer-grant.password-${stage}`,
              actorUserId: context.principal.userId,
              entityId: "none",
              requestId: context.requestId,
              metadata: { stage },
            }),
          countSince: (stage, since) =>
            audit.countSince({
              actorUserId: context.principal.userId,
              action: `vertex.viewer-grant.password-${stage}`,
              since,
            }),
        },
        verifyPassword,
        input.password,
        stepUpAtMs
      );
    } catch {
      throw factories(errors).SERVICE_UNAVAILABLE({
        message: "Audit log write failed; no viewer scope grant was issued",
      });
    }
    if (stepUp.kind !== "verified") {
      return stepUpPasswordFailure(stepUp, errors);
    }

    const mutationId = randomUUID();
    try {
      await audit.record({
        action: "vertex.viewer-grant.issue.intent",
        actorUserId: context.principal.userId,
        entityId: mutationId,
        requestId: context.requestId,
        metadata: {
          accountAlias: input.accountAlias,
          environment: input.environment,
          granteeActorId,
          ttlHours: input.ttlHours,
          reason: input.reason,
        },
      });
    } catch {
      throw factories(errors).SERVICE_UNAVAILABLE({
        message: "Audit log write failed; no viewer scope grant was issued",
      });
    }

    const validFrom = service.now();
    const validFromMs = Number(
      timestampToEpochNanoseconds(validFrom) / 1_000_000n
    );
    const expiresAt = new Date(
      validFromMs + input.ttlHours * 3_600_000
    ).toISOString();

    let outcomes: readonly [ManagedGrantWriteOutcome, ManagedGrantWriteOutcome];
    let plannedGrantIds: readonly string[] = [];
    try {
      const snapshots: ManagedGrantSnapshotPair = await service.snapshotPair({
        granteeActorId,
        accountAlias: input.accountAlias,
        environment: input.environment,
      });
      plannedGrantIds = [
        snapshots.portfolio.grantId,
        snapshots.accountScope.grantId,
      ];
      outcomes = await service.issuePair({
        callerActorId: context.principal.userId,
        granteeActorId,
        accountAlias: input.accountAlias,
        environment: input.environment,
        validFrom,
        expiresAt,
        snapshots,
      });
    } catch (error) {
      await audit
        .record({
          action: "vertex.viewer-grant.issue.result",
          actorUserId: context.principal.userId,
          entityId: mutationId,
          requestId: context.requestId,
          metadata: {
            accountAlias: input.accountAlias,
            environment: input.environment,
            granteeActorId,
            outcome:
              error instanceof VertexViewerGrantServiceError
                ? error.code.toLowerCase()
                : "error",
            validFrom,
            expiresAt,
            grantIds: plannedGrantIds,
            reason: input.reason,
          },
        })
        .catch(() => undefined);
      return mapServiceError(error, errors);
    }

    const grantIds = outcomes.map((item) => item.grantId);
    const auditSaved = await audit
      .record({
        action: "vertex.viewer-grant.issue.result",
        actorUserId: context.principal.userId,
        entityId: mutationId,
        requestId: context.requestId,
        metadata: {
          accountAlias: input.accountAlias,
          environment: input.environment,
          granteeActorId,
          outcome: "granted",
          validFrom,
          expiresAt,
          grantIds,
          reason: input.reason,
        },
      })
      .then(
        () => true,
        () => false
      );

    await emitSemanticEvent(
      context,
      "grant",
      validFrom,
      auditSaved ? "success" : "failure",
      {
        accountAlias: input.accountAlias,
        auditResultSaved: auditSaved,
        environment: input.environment,
        expiresAt,
        granteeActorId,
      }
    );

    return {
      status: "granted" as const,
      granteeEmail,
      granteeActorId,
      accountAlias: input.accountAlias,
      environment: input.environment,
      validFrom,
      expiresAt,
      grants: [...outcomes],
    };
  });

const viewerGrantsRevoke = api.vertex.viewerGrants.revoke
  .use(refuseApiKeys)
  .use(requireOperator)
  .use(requireOwner)
  .handler(async ({ context, input, errors }) => {
    const { service, audit } = requireService(context, errors);

    let snapshots: ManagedGrantSnapshotPair;
    let matchedUsers: readonly ViewerGrantUserRecord[];
    try {
      [snapshots, matchedUsers] = await Promise.all([
        service.snapshotPair({
          granteeActorId: input.granteeActorId,
          accountAlias: input.accountAlias,
          environment: input.environment,
        }),
        audit.findUsersByIds([input.granteeActorId]),
      ]);
    } catch (error) {
      return mapServiceError(error, errors);
    }

    const existing = [
      snapshots.accountScope.current,
      snapshots.portfolio.current,
    ].filter((item): item is ManagedViewerGrantRecord => item !== null);
    if (existing.length === 0) {
      throw factories(errors).NOT_FOUND({
        message: "No managed agent viewer grant exists for this scope",
      });
    }
    // Fail-closed order: revoke "account-scope" first, then "portfolio".
    // Only revoke rows currently in status === "granted" (skip already-revoked rows).
    const targets = existing.filter((item) => item.status === "granted");
    if (targets.length === 0) {
      throw factories(errors).CONFLICT({
        message: "Agent viewer grant for this scope is already revoked",
      });
    }

    const mutationId = randomUUID();
    const targetGrantIds = targets.map((item) => item.grantId);
    try {
      await audit.record({
        action: "vertex.viewer-grant.revoke.intent",
        actorUserId: context.principal.userId,
        entityId: mutationId,
        requestId: context.requestId,
        metadata: {
          accountAlias: input.accountAlias,
          environment: input.environment,
          granteeActorId: input.granteeActorId,
          targetGrantIds,
          reason: input.reason,
        },
      });
    } catch {
      throw factories(errors).SERVICE_UNAVAILABLE({
        message: "Audit log write failed; no viewer scope grant was revoked",
      });
    }

    const revokedAt = service.now();
    let outcomes: readonly ManagedGrantWriteOutcome[];
    try {
      outcomes = await service.revokeTargets({
        callerActorId: context.principal.userId,
        accountAlias: input.accountAlias,
        environment: input.environment,
        revokedAt,
        targets,
      });
    } catch (error) {
      await audit
        .record({
          action: "vertex.viewer-grant.revoke.result",
          actorUserId: context.principal.userId,
          entityId: mutationId,
          requestId: context.requestId,
          metadata: {
            accountAlias: input.accountAlias,
            environment: input.environment,
            granteeActorId: input.granteeActorId,
            outcome:
              error instanceof VertexViewerGrantServiceError
                ? error.code.toLowerCase()
                : "error",
            revokedAt,
            grantIds: targetGrantIds,
            reason: input.reason,
          },
        })
        .catch(() => undefined);
      return mapServiceError(error, errors);
    }

    const grantIds = outcomes.map((item) => item.grantId);
    const auditSaved = await audit
      .record({
        action: "vertex.viewer-grant.revoke.result",
        actorUserId: context.principal.userId,
        entityId: mutationId,
        requestId: context.requestId,
        metadata: {
          accountAlias: input.accountAlias,
          environment: input.environment,
          granteeActorId: input.granteeActorId,
          outcome: "revoked",
          revokedAt,
          grantIds,
          reason: input.reason,
        },
      })
      .then(
        () => true,
        () => false
      );

    await emitSemanticEvent(
      context,
      "revoke",
      revokedAt,
      auditSaved ? "success" : "failure",
      {
        accountAlias: input.accountAlias,
        auditResultSaved: auditSaved,
        environment: input.environment,
        granteeActorId: input.granteeActorId,
        revokedAt,
      }
    );

    const user = matchedUsers[0];
    return {
      status: "revoked" as const,
      granteeActorId: input.granteeActorId,
      granteeEmail: user ? user.email.trim().toLowerCase() : null,
      accountAlias: input.accountAlias,
      environment: input.environment,
      revokedAt,
      grants: [...outcomes],
    };
  });

export const vertexViewerGrantsRouter = {
  list: viewerGrantsList,
  grant: viewerGrantsGrant,
  revoke: viewerGrantsRevoke,
};
