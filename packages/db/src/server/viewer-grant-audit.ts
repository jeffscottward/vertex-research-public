import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import { type AuditMetadata, auditRecords, users } from "../schema/index.ts";
import { hasForbiddenKey } from "./academy/academy-audit.ts";
import type { DatabaseExecutor } from "./client.ts";

// Durable audit trail and user lookups for owner-managed agent viewer scope grants
// (card vertex-agent-viewer-scope-grant-route). Rows live in the shared audit_records
// table (entityType = "vertex_viewer_grant") with no schema migration; metadata never
// contains passwords or credential fields.
export const VIEWER_GRANT_AUDIT_ENTITY_TYPE = "vertex_viewer_grant";

export const VIEWER_GRANT_AUDIT_ACTIONS = [
  "vertex.viewer-grant.password-attempt",
  "vertex.viewer-grant.password-verified",
  "vertex.viewer-grant.password-error",
  "vertex.viewer-grant.password-failed",
  "vertex.viewer-grant.issue.intent",
  "vertex.viewer-grant.issue.result",
  "vertex.viewer-grant.revoke.intent",
  "vertex.viewer-grant.revoke.result",
] as const;

export type ViewerGrantAuditAction =
  (typeof VIEWER_GRANT_AUDIT_ACTIONS)[number];

export type ViewerGrantAuditInput = Readonly<{
  action: ViewerGrantAuditAction;
  actorUserId: string;
  entityId: string;
  requestId: string;
  metadata: AuditMetadata;
}>;

export type ViewerGrantUserRecord = Readonly<{
  id: string;
  email: string;
  status: string;
  emailVerified: boolean;
  role: string;
}>;

export type ViewerGrantAuditRepository = Readonly<{
  record: (input: ViewerGrantAuditInput) => Promise<Readonly<{ id: string }>>;
  countSince: (
    input: Readonly<{
      actorUserId: string;
      action: ViewerGrantAuditAction;
      since: Date;
    }>
  ) => Promise<number>;
  findUsersByNormalizedEmails: (
    emails: readonly string[]
  ) => Promise<readonly ViewerGrantUserRecord[]>;
  findUsersByIds: (
    ids: readonly string[]
  ) => Promise<readonly ViewerGrantUserRecord[]>;
}>;

const normalizeList = (values: readonly string[], lower: boolean): string[] => [
  ...new Set(
    values
      .map((value) => (lower ? value.trim().toLowerCase() : value.trim()))
      .filter((value) => value.length > 0)
  ),
];

const userSelection = {
  id: users.id,
  email: users.email,
  status: users.status,
  emailVerified: users.emailVerified,
  role: users.role,
};

export const createViewerGrantAuditRepository = (
  database: DatabaseExecutor,
  dependencies: Readonly<{ now: () => Date; generateId: () => string }>
): ViewerGrantAuditRepository => ({
  countSince: async (input) => {
    const [row] = await database
      .select({ value: count() })
      .from(auditRecords)
      .where(
        and(
          eq(auditRecords.actorUserId, input.actorUserId),
          eq(auditRecords.entityType, VIEWER_GRANT_AUDIT_ENTITY_TYPE),
          eq(auditRecords.action, input.action),
          gte(auditRecords.createdAt, input.since)
        )
      );
    return Number(row?.value ?? 0);
  },
  record: async (input) => {
    if (!VIEWER_GRANT_AUDIT_ACTIONS.includes(input.action))
      throw new Error(`unknown audit action ${input.action}`);
    if (input.requestId.trim() === "") throw new Error("requestId is required");
    if (input.entityId.trim() === "") throw new Error("entityId is required");
    if (hasForbiddenKey(input.metadata))
      throw new Error("audit metadata must not contain credential fields");
    const id = dependencies.generateId();
    await database.insert(auditRecords).values({
      action: input.action,
      actorUserId: input.actorUserId,
      createdAt: dependencies.now(),
      entityId: input.entityId,
      entityType: VIEWER_GRANT_AUDIT_ENTITY_TYPE,
      id,
      metadata: { ...input.metadata },
      requestId: input.requestId,
    });
    return { id };
  },
  findUsersByNormalizedEmails: async (emails) => {
    const normalized = normalizeList(emails, true);
    if (normalized.length === 0) return [];
    return await database
      .select(userSelection)
      .from(users)
      .where(inArray(sql`lower(${users.email})`, normalized));
  },
  findUsersByIds: async (ids) => {
    const uniqueIds = normalizeList(ids, false);
    if (uniqueIds.length === 0) return [];
    return await database
      .select(userSelection)
      .from(users)
      .where(inArray(users.id, uniqueIds));
  },
});
