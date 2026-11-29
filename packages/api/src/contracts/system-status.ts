import { oc } from "@orpc/contract";
import { z } from "zod";

// Read-only oRPC contract for the unified Vertex System Status Page (/status).
// Aggregates health across all Vertex services (control plane, QuantVPS execution stack,
// market data & broker feeds, rig trading engine timers, platform capabilities) and all
// governed Vertex entities (agent tasks, papers, strategies, backtest runs, deployment
// requests, autopilot campaigns, optimizations, alerts, go-live drafts).
// Strictly read-only: no orders, arming, service restarts, or writes.
//
// A state is a statement about evidence. `operational`, `degraded` and `outage` need an answer
// from a probe or from recorded collector results. `not_probed` means the service is configured
// and this page has no check for it. A record type whose query failed is `unread` and its counts
// are null: the page never prints zero for a number that was not read.

const count = z.number().int().nonnegative();
const isoDatetime = z.iso.datetime();
const shortText = (max: number) => z.string().trim().min(1).max(max);
// A relative portal path. `//host` is refused: a browser reads it as another site.
const portalHref = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^\/(?!\/)[A-Za-z0-9/_?=&-]*$/u, "must be a relative portal path");

// The Status page reads the overview once in this many seconds while its tab is visible. The
// IBKR stale limit of the overview is derived from it (ibkrStaleAfterSeconds).
export const SYSTEM_STATUS_REFRESH_SECONDS = 60;

export const SYSTEM_STATUS_OVERALL_STATES = [
  "operational",
  "degraded",
  "outage",
] as const;

export const SYSTEM_SERVICE_STATES = [
  "operational",
  "degraded",
  "outage",
  "not_probed",
  "idle",
  "unconfigured",
] as const;

export const SYSTEM_SERVICE_GROUPS = [
  "control_plane",
  "execution_infra",
  "market_feeds",
  "engines_timers",
  "capabilities",
] as const;

export const SYSTEM_ENTITY_STATES = [
  "healthy",
  "attention",
  "failed",
  "unread",
  "idle",
  "unconfigured",
] as const;

export const SYSTEM_ENTITY_GROUPS = [
  "operations",
  "strategies",
  "research",
  "alerts",
  "portfolio",
] as const;

export const SYSTEM_STATUS_TONES = [
  "neutral",
  "info",
  "success",
  "warning",
  "destructive",
] as const;

export const SystemStatusMetricSchema = z.strictObject({
  label: shortText(60),
  value: shortText(120),
});

export const SystemServiceSubItemSchema = z.strictObject({
  detail: shortText(300),
  id: shortText(120),
  name: shortText(120),
  since: isoDatetime.nullable(),
  state: z.enum(SYSTEM_SERVICE_STATES),
});

export const SystemServiceItemSchema = z.strictObject({
  group: z.enum(SYSTEM_SERVICE_GROUPS),
  // Null when no portal page shows more detail than this row.
  href: portalHref.nullable(),
  id: shortText(120),
  metrics: z.array(SystemStatusMetricSchema).max(8),
  name: shortText(120),
  nextStep: shortText(240),
  reason: shortText(400),
  // The time the source reports for the current state. Null when the source reports none.
  since: isoDatetime.nullable(),
  state: z.enum(SYSTEM_SERVICE_STATES),
  subItems: z.array(SystemServiceSubItemSchema).max(120),
});

export const SystemEntityBreakdownSchema = z.strictObject({
  count,
  label: shortText(60),
  tone: z.enum(SYSTEM_STATUS_TONES),
});

// Counts are null when the query for this record type failed or the repository is not wired.
// `capped` is true when a list read reached its row limit: the counts then cover the read rows
// only, and the true total is at least `total`.
export const SystemEntityItemSchema = z.strictObject({
  active: count.nullable(),
  attention: count.nullable(),
  breakdown: z.array(SystemEntityBreakdownSchema).max(12),
  capped: z.boolean(),
  failed: count.nullable(),
  group: z.enum(SYSTEM_ENTITY_GROUPS),
  href: portalHref,
  id: shortText(80),
  name: shortText(120),
  state: z.enum(SYSTEM_ENTITY_STATES),
  summary: shortText(320),
  total: count.nullable(),
  updatedAt: isoDatetime.nullable(),
});

const SystemStatusServiceCountsSchema = z.strictObject({
  degraded: count,
  idle: count,
  notProbed: count,
  operational: count,
  outage: count,
  total: count,
  unconfigured: count,
});

// Sums over the record types that were read. `failed` counts records, never failed queries;
// `unreadTypes` counts the record types whose query failed.
const SystemStatusEntityTotalsSchema = z.strictObject({
  active: count,
  attention: count,
  cappedTypes: count,
  failed: count,
  totalRecords: count,
  trackedTypes: count,
  unreadTypes: count,
});

const SystemStatusOverallSchema = z.strictObject({
  counts: SystemStatusServiceCountsSchema,
  entityTotals: SystemStatusEntityTotalsSchema,
  headline: shortText(300),
  state: z.enum(SYSTEM_STATUS_OVERALL_STATES),
});

export const SystemStatusOverviewInputSchema = z.strictObject({});

export const SystemStatusOverviewOutputSchema = z.strictObject({
  checkedAt: isoDatetime,
  entities: z.array(SystemEntityItemSchema).max(16),
  overall: SystemStatusOverallSchema,
  services: z.array(SystemServiceItemSchema).max(24),
});

export type SystemStatusOverallState =
  (typeof SYSTEM_STATUS_OVERALL_STATES)[number];
export type SystemServiceState = (typeof SYSTEM_SERVICE_STATES)[number];
export type SystemServiceGroup = (typeof SYSTEM_SERVICE_GROUPS)[number];
export type SystemEntityState = (typeof SYSTEM_ENTITY_STATES)[number];
export type SystemEntityGroup = (typeof SYSTEM_ENTITY_GROUPS)[number];
export type SystemStatusMetric = z.infer<typeof SystemStatusMetricSchema>;
export type SystemServiceSubItem = z.infer<typeof SystemServiceSubItemSchema>;
export type SystemServiceItem = z.infer<typeof SystemServiceItemSchema>;
export type SystemEntityBreakdown = z.infer<typeof SystemEntityBreakdownSchema>;
export type SystemEntityItem = z.infer<typeof SystemEntityItemSchema>;
export type SystemStatusServiceCounts = z.infer<
  typeof SystemStatusServiceCountsSchema
>;
export type SystemStatusEntityTotals = z.infer<
  typeof SystemStatusEntityTotalsSchema
>;
export type SystemStatusOverall = z.infer<typeof SystemStatusOverallSchema>;
export type SystemStatusOverviewOutput = z.infer<
  typeof SystemStatusOverviewOutputSchema
>;

// A failed probe is reported inside a 200 response, as the state of its service or record type.
// The handler itself throws no storage error, so the contract declares none.
// The handler never throws `BAD_REQUEST` itself: the entry documents the answer of the input check
// (the input is an empty strict object) in the OpenAPI document.
export const SYSTEM_STATUS_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid system status request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

const systemStatus = oc.errors(SYSTEM_STATUS_API_ERRORS);
const tags = ["System Status"];

export const systemStatusContract = {
  overview: systemStatus
    .route({
      method: "GET",
      operationId: "systemStatus.overview",
      path: "/system-status/overview",
      summary:
        "Read-only unified status overview across all Vertex services and governed entities",
      tags,
    })
    .input(SystemStatusOverviewInputSchema)
    .output(SystemStatusOverviewOutputSchema),
};
