// What: Durable Postgres queue and execution lease ledger for background market-data collectors
// (sector_rotation, sector_breadth, flow). Replaces volatile in-process mutexes and prune clocks,
// and lets vertex-web enqueue refreshes in milliseconds while vertex-collector-worker executes
// multi-minute fetches directly against Postgres. Research only: zero order or risk paths.
// Used by: packages/db/src/server/collector-jobs.ts.
// See: docs/vertex-rebuild/designs/vertex-arch-f8x9-p2-async-collectors/design.md.
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const utc = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true });

export const COLLECTOR_KINDS = [
  "sector_rotation",
  "sector_breadth",
  "flow",
] as const;
export type CollectorKind = (typeof COLLECTOR_KINDS)[number];

export const COLLECTOR_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
] as const;
export type CollectorJobStatus = (typeof COLLECTOR_JOB_STATUSES)[number];

export const COLLECTOR_JOB_TRIGGERS = ["scheduled", "operator", "api"] as const;
export type CollectorJobTrigger = (typeof COLLECTOR_JOB_TRIGGERS)[number];

export const COLLECTOR_JOB_ERROR_MAX_LENGTH = 500;
export const COLLECTOR_JOB_LEASE_OWNER_MAX_LENGTH = 128;
export const COLLECTOR_JOB_REQUESTED_BY_MAX_LENGTH = 200;
export const COLLECTOR_JOB_PAYLOAD_MAX_BYTES = 4096;
export const COLLECTOR_JOB_RESULT_MAX_BYTES = 16_384;

export type CollectorJobPayload = Readonly<Record<string, unknown>>;
export type CollectorJobResult = Readonly<Record<string, unknown>>;

export const collectorJobs = pgTable(
  "collector_jobs",
  {
    id: text("id").primaryKey(),
    collector: text("collector").$type<CollectorKind>().notNull(),
    status: text("status").$type<CollectorJobStatus>().notNull(),
    trigger: text("trigger").$type<CollectorJobTrigger>().notNull(),
    payload: jsonb("payload")
      .$type<CollectorJobPayload>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    result: jsonb("result").$type<CollectorJobResult | null>(),
    error: text("error"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: utc("lease_expires_at"),
    requestedBy: text("requested_by"),
    prunedAt: utc("pruned_at"),
    createdAt: utc("created_at").defaultNow().notNull(),
    startedAt: utc("started_at"),
    finishedAt: utc("finished_at"),
    updatedAt: utc("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("collector_jobs_one_running_idx")
      .on(table.collector)
      .where(sql`${table.status} = 'running'`),
    index("collector_jobs_queued_idx")
      .on(table.collector, table.createdAt.asc())
      .where(sql`${table.status} = 'queued'`),
    index("collector_jobs_recent_idx").on(
      table.collector,
      table.createdAt.desc()
    ),
    index("collector_jobs_pruned_idx")
      .on(table.collector, table.prunedAt.desc())
      .where(sql`${table.prunedAt} is not null`),
    check(
      "collector_jobs_enums_check",
      sql`${table.collector} in ('sector_rotation', 'sector_breadth', 'flow') and ${table.status} in ('queued', 'running', 'succeeded', 'failed') and ${table.trigger} in ('scheduled', 'operator', 'api')`
    ),
    check(
      "collector_jobs_fields_check",
      sql`char_length(${table.id}) between 1 and 128 and jsonb_typeof(${table.payload}) = 'object' and octet_length(${table.payload}::text) <= 4096 and (${table.result} is null or (jsonb_typeof(${table.result}) = 'object' and octet_length(${table.result}::text) <= 16384)) and (${table.error} is null or char_length(${table.error}) between 1 and 500) and (${table.leaseOwner} is null or char_length(${table.leaseOwner}) between 1 and 128) and (${table.requestedBy} is null or char_length(${table.requestedBy}) between 1 and 200)`
    ),
    check(
      "collector_jobs_state_check",
      sql`(${table.status} = 'queued' and ${table.startedAt} is null and ${table.finishedAt} is null and ${table.leaseOwner} is null and ${table.leaseExpiresAt} is null and ${table.result} is null and ${table.error} is null) or (${table.status} = 'running' and ${table.startedAt} is not null and ${table.finishedAt} is null and ${table.leaseOwner} is not null and ${table.leaseExpiresAt} is not null and ${table.leaseExpiresAt} > ${table.startedAt} and ${table.result} is null and ${table.error} is null) or (${table.status} = 'succeeded' and ${table.startedAt} is not null and ${table.finishedAt} is not null and ${table.leaseOwner} is null and ${table.leaseExpiresAt} is null and ${table.error} is null) or (${table.status} = 'failed' and ${table.finishedAt} is not null and ${table.leaseOwner} is null and ${table.leaseExpiresAt} is null and ${table.error} is not null)`
    ),
  ]
);

export type CollectorJobRow = typeof collectorJobs.$inferSelect;
export type NewCollectorJobRow = typeof collectorJobs.$inferInsert;
