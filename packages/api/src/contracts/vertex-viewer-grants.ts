import { oc } from "@orpc/contract";
import { z } from "zod";
import { IdentifierSchema, TimestampSchema, VersionSchema } from "./vertex.ts";

// Owner-managed read-only paper/live account-scope and portfolio grants for configured
// read-only agent viewer accounts (card vertex-agent-viewer-scope-grant-route).
export const VIEWER_GRANT_ENVIRONMENTS = ["paper", "live"] as const;
export const VIEWER_GRANT_RESOURCES = ["account-scope", "portfolio"] as const;
export const VIEWER_GRANT_MIN_TTL_HOURS = 1;
export const VIEWER_GRANT_MAX_TTL_HOURS = 720;
export const VIEWER_GRANT_DEFAULT_TTL_HOURS = 24;
export const VIEWER_GRANT_REASON_MIN_LENGTH = 5;
export const VIEWER_GRANT_REASON_MAX_LENGTH = 280;

export const ViewerGrantEnvironmentSchema = z.enum(VIEWER_GRANT_ENVIRONMENTS);
const ViewerGrantResourceSchema = z.enum(VIEWER_GRANT_RESOURCES);
const ViewerGrantWriteStatusSchema = z.enum(["recorded", "duplicate"]);
const ViewerGrantStatusSchema = z.enum(["granted", "revoked"]);
export const ViewerGrantGroupStateSchema = z.enum([
  "active",
  "partial",
  "expired",
  "revoked",
]);
export const ViewerEligibilityReasonSchema = z.enum([
  "ok",
  "not-found",
  "inactive",
  "unverified",
  "admin-role",
  "operator-overlap",
  "ambiguous-email",
  "invalid-actor-id",
]);

export const VERTEX_VIEWER_GRANTS_ERRORS = {
  BAD_REQUEST: { status: 400, message: "Invalid viewer scope grant request" },
  UNAUTHORIZED: { status: 401, message: "Authentication required" },
  FORBIDDEN: { status: 403, message: "Owner access required" },
  NOT_FOUND: { status: 404, message: "Viewer scope grant not found" },
  CONFLICT: {
    status: 409,
    message: "Viewer scope grant conflicts with current state",
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    message: "Viewer scope grant service did not respond",
  },
} as const;

export const VertexViewerGrantsListInputSchema = z.object({}).strict();

export const ConfiguredAgentViewerSchema = z
  .object({
    email: z.string().min(1).max(320),
    userId: z.string().min(1).max(160).nullable(),
    eligible: z.boolean(),
    reason: ViewerEligibilityReasonSchema,
  })
  .strict();

export const ViewerCandidateScopeSchema = z
  .object({
    accountAlias: IdentifierSchema,
    environment: ViewerGrantEnvironmentSchema,
  })
  .strict();

const ViewerGrantResourceStateSchema = z
  .object({
    resourceId: ViewerGrantResourceSchema,
    grantId: IdentifierSchema,
    status: ViewerGrantStatusSchema,
    active: z.boolean(),
    version: VersionSchema,
    revision: z.string().regex(/^[1-9]\d{0,29}$/),
    validFrom: TimestampSchema,
    expiresAt: TimestampSchema,
    recordedAt: TimestampSchema,
    recordedByActorId: IdentifierSchema,
  })
  .strict();

export const ViewerGrantGroupSchema = z
  .object({
    granteeActorId: IdentifierSchema,
    granteeEmail: z.string().min(1).max(320).nullable(),
    orphaned: z.boolean(),
    accountAlias: IdentifierSchema,
    environment: ViewerGrantEnvironmentSchema,
    state: ViewerGrantGroupStateSchema,
    validFrom: TimestampSchema,
    expiresAt: TimestampSchema,
    recordedAt: TimestampSchema,
    recordedByActorId: IdentifierSchema,
    resources: z.array(ViewerGrantResourceStateSchema).min(1).max(2),
  })
  .strict();

export const VertexViewerGrantsListOutputSchema = z
  .object({
    viewers: z.array(ConfiguredAgentViewerSchema),
    knownScopes: z.array(ViewerCandidateScopeSchema),
    grants: z.array(ViewerGrantGroupSchema),
  })
  .strict();

export const VertexViewerGrantIssueInputSchema = z
  .object({
    granteeEmail: z.string().trim().toLowerCase().pipe(z.email().max(320)),
    accountAlias: IdentifierSchema,
    environment: ViewerGrantEnvironmentSchema,
    ttlHours: z
      .number()
      .int()
      .min(VIEWER_GRANT_MIN_TTL_HOURS)
      .max(VIEWER_GRANT_MAX_TTL_HOURS),
    reason: z
      .string()
      .trim()
      .min(VIEWER_GRANT_REASON_MIN_LENGTH)
      .max(VIEWER_GRANT_REASON_MAX_LENGTH),
    password: z.string().min(1).max(256),
  })
  .strict();

const ViewerGrantWriteResultSchema = z
  .object({
    resourceId: ViewerGrantResourceSchema,
    grantId: IdentifierSchema,
    version: VersionSchema,
    writeStatus: ViewerGrantWriteStatusSchema,
  })
  .strict();

export const VertexViewerGrantIssueOutputSchema = z
  .object({
    status: z.literal("granted"),
    granteeEmail: z.string().min(1).max(320),
    granteeActorId: IdentifierSchema,
    accountAlias: IdentifierSchema,
    environment: ViewerGrantEnvironmentSchema,
    validFrom: TimestampSchema,
    expiresAt: TimestampSchema,
    grants: z.array(ViewerGrantWriteResultSchema).length(2),
  })
  .strict();

export const VertexViewerGrantRevokeInputSchema = z
  .object({
    granteeActorId: IdentifierSchema,
    accountAlias: IdentifierSchema,
    environment: ViewerGrantEnvironmentSchema,
    reason: z
      .string()
      .trim()
      .min(VIEWER_GRANT_REASON_MIN_LENGTH)
      .max(VIEWER_GRANT_REASON_MAX_LENGTH),
  })
  .strict();

export const VertexViewerGrantRevokeOutputSchema = z
  .object({
    status: z.literal("revoked"),
    granteeActorId: IdentifierSchema,
    granteeEmail: z.string().min(1).max(320).nullable(),
    accountAlias: IdentifierSchema,
    environment: ViewerGrantEnvironmentSchema,
    revokedAt: TimestampSchema,
    grants: z.array(ViewerGrantWriteResultSchema).min(1).max(2),
  })
  .strict();

const viewerGrants = oc.errors(VERTEX_VIEWER_GRANTS_ERRORS);

export const vertexViewerGrantsContract = {
  list: viewerGrants
    .route({
      method: "GET",
      path: "/vertex/viewer-grants",
      operationId: "vertex.viewerGrants.list",
      summary:
        "List configured agent viewers, candidate paper/live scopes, and managed viewer grants",
      tags: ["Vertex"],
    })
    .input(VertexViewerGrantsListInputSchema)
    .output(VertexViewerGrantsListOutputSchema),
  grant: viewerGrants
    .route({
      method: "POST",
      path: "/vertex/viewer-grants",
      operationId: "vertex.viewerGrants.grant",
      summary:
        "Grant a configured read-only agent viewer bounded paper/live portfolio projection access",
      tags: ["Vertex"],
    })
    .input(VertexViewerGrantIssueInputSchema)
    .output(VertexViewerGrantIssueOutputSchema),
  revoke: viewerGrants
    .route({
      method: "POST",
      path: "/vertex/viewer-grants/revoke",
      operationId: "vertex.viewerGrants.revoke",
      summary:
        "Revoke a managed read-only agent viewer paper/live scope grant pair",
      tags: ["Vertex"],
    })
    .input(VertexViewerGrantRevokeInputSchema)
    .output(VertexViewerGrantRevokeOutputSchema),
};

export type ViewerGrantEnvironment = z.infer<
  typeof ViewerGrantEnvironmentSchema
>;
export type ViewerGrantResource = z.infer<typeof ViewerGrantResourceSchema>;
export type ViewerGrantGroupState = z.infer<typeof ViewerGrantGroupStateSchema>;
export type ViewerEligibilityReason = z.infer<
  typeof ViewerEligibilityReasonSchema
>;
export type ConfiguredAgentViewerOutput = z.infer<
  typeof ConfiguredAgentViewerSchema
>;
export type ViewerCandidateScopeOutput = z.infer<
  typeof ViewerCandidateScopeSchema
>;
export type ViewerGrantGroupOutput = z.infer<typeof ViewerGrantGroupSchema>;
export type VertexViewerGrantsListOutput = z.infer<
  typeof VertexViewerGrantsListOutputSchema
>;
export type VertexViewerGrantIssueInput = z.input<
  typeof VertexViewerGrantIssueInputSchema
>;
export type VertexViewerGrantIssueOutput = z.infer<
  typeof VertexViewerGrantIssueOutputSchema
>;
export type VertexViewerGrantRevokeInput = z.input<
  typeof VertexViewerGrantRevokeInputSchema
>;
export type VertexViewerGrantRevokeOutput = z.infer<
  typeof VertexViewerGrantRevokeOutputSchema
>;
