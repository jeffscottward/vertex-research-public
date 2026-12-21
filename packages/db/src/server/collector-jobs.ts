// What: Durable Postgres repository for background market-data collector jobs (sector_rotation,
// sector_breadth, flow). Coordinates enqueue deduplication, MVCC-safe claiming via per-collector
// advisory locks + FOR UPDATE SKIP LOCKED, heartbeat lease renewal, zombie-safe completion/failure,
// durable flow prune timestamps, and bounded retention pruning. Research only: no order paths.
// Used by: packages/api/src/server/collector-jobs.ts, packages/api/src/server/flow.ts,
// scripts/collector-worker/worker.ts, apps/web/src/app/api/orpc/[...rest]/route.ts.
// See: docs/vertex-rebuild/designs/vertex-arch-f8x9-p2-async-collectors/design.md.
import { randomUUID } from "node:crypto";
import {
  and as andWhere,
  asc,
  desc,
  eq,
  isNotNull,
  lte,
  sql,
} from "drizzle-orm";

import {
  COLLECTOR_JOB_ERROR_MAX_LENGTH,
  COLLECTOR_JOB_LEASE_OWNER_MAX_LENGTH,
  COLLECTOR_JOB_PAYLOAD_MAX_BYTES,
  COLLECTOR_JOB_REQUESTED_BY_MAX_LENGTH,
  COLLECTOR_JOB_RESULT_MAX_BYTES,
  COLLECTOR_KINDS,
  type CollectorJobPayload,
  type CollectorJobResult,
  type CollectorJobRow,
  type CollectorJobStatus,
  type CollectorJobTrigger,
  type CollectorKind,
  collectorJobs,
} from "../schema/collector-jobs.ts";
import { scrubDurableText } from "./agent-durable-outcomes-normalize.ts";
import {
  type DatabaseExecutor,
  type Transaction,
  withTransaction,
} from "./client.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

export const COLLECTOR_JOB_LEASE_TTL_MIN_MS = 1000;
export const COLLECTOR_JOB_LEASE_TTL_MAX_MS = 3_600_000;
export const COLLECTOR_JOB_DEFAULT_LEASE_TTL_MS = 60_000;
export const COLLECTOR_JOB_DEFAULT_RETENTION_DAYS = 14;
export const COLLECTOR_JOB_LEASE_EXPIRED_ERROR =
  "Worker lease expired before completion";
export const COLLECTOR_JOB_DEFAULT_ERROR = "Collector job failed";

export type CollectorJobRecord = Readonly<{
  id: string;
  collector: CollectorKind;
  status: CollectorJobStatus;
  trigger: CollectorJobTrigger;
  payload: CollectorJobPayload;
  result: CollectorJobResult | null;
  error: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  requestedBy: string | null;
  prunedAt: Date | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  updatedAt: Date;
}>;

export type EnqueueCollectorJobInput = Readonly<{
  collector: CollectorKind;
  trigger: CollectorJobTrigger;
  payload?: CollectorJobPayload;
  requestedBy?: string | null;
}>;

export type EnqueueCollectorJobResult = Readonly<{
  job: CollectorJobRecord;
  deduplicated: boolean;
}>;

export type ClaimNextCollectorJobInput = Readonly<{
  collectors: readonly CollectorKind[];
  leaseOwner: string;
  leaseTtlMs?: number;
}>;

export type AcquireDirectCollectorLeaseInput = Readonly<{
  collector: CollectorKind;
  trigger: CollectorJobTrigger;
  payload?: CollectorJobPayload;
  requestedBy?: string | null;
  leaseOwner: string;
  leaseTtlMs?: number;
}>;

export type AcquireDirectCollectorLeaseResult =
  | Readonly<{ acquired: true; job: CollectorJobRecord }>
  | Readonly<{ acquired: false; activeJob: CollectorJobRecord }>;

export type RenewCollectorLeaseInput = Readonly<{
  jobId: string;
  leaseOwner: string;
  leaseTtlMs?: number;
}>;

export type CompleteCollectorJobInput = Readonly<{
  jobId: string;
  leaseOwner: string;
  result: CollectorJobResult;
  prunedAt?: Date | null;
}>;

export type FailCollectorJobInput = Readonly<{
  jobId: string;
  leaseOwner: string;
  error: string;
}>;

export type PruneCollectorJobsInput = Readonly<{
  retentionDays?: number;
}>;

export type CollectorJobsLatestMap = Readonly<
  Record<CollectorKind, CollectorJobRecord | null>
>;

export type CollectorJobsRepositoryDependencies = Readonly<{
  now?: () => Date;
  generateId?: () => string;
}>;

export interface CollectorJobsRepository {
  readonly enqueue: (
    input: EnqueueCollectorJobInput
  ) => Promise<EnqueueCollectorJobResult>;
  readonly claimNext: (
    input: ClaimNextCollectorJobInput
  ) => Promise<CollectorJobRecord | null>;
  readonly acquireDirectLease: (
    input: AcquireDirectCollectorLeaseInput
  ) => Promise<AcquireDirectCollectorLeaseResult>;
  readonly renewLease: (input: RenewCollectorLeaseInput) => Promise<boolean>;
  readonly complete: (
    input: CompleteCollectorJobInput
  ) => Promise<CollectorJobRecord | null>;
  readonly fail: (
    input: FailCollectorJobInput
  ) => Promise<CollectorJobRecord | null>;
  readonly latestByCollector: (
    collectors?: readonly CollectorKind[]
  ) => Promise<CollectorJobsLatestMap>;
  readonly lastPruneAt: (collector: CollectorKind) => Promise<Date | null>;
  readonly pruneTerminalJobs: (
    input?: PruneCollectorJobsInput
  ) => Promise<number>;
}

const mapRow = (row: CollectorJobRow): CollectorJobRecord => ({
  collector: row.collector,
  createdAt: row.createdAt,
  error: row.error,
  finishedAt: row.finishedAt,
  id: row.id,
  leaseExpiresAt: row.leaseExpiresAt,
  leaseOwner: row.leaseOwner,
  payload: row.payload,
  prunedAt: row.prunedAt,
  requestedBy: row.requestedBy,
  result: row.result,
  startedAt: row.startedAt,
  status: row.status,
  trigger: row.trigger,
  updatedAt: row.updatedAt,
});

const validateLeaseTtlMs = (value: number | undefined): number => {
  const ttl = value ?? COLLECTOR_JOB_DEFAULT_LEASE_TTL_MS;
  if (
    !Number.isSafeInteger(ttl) ||
    ttl < COLLECTOR_JOB_LEASE_TTL_MIN_MS ||
    ttl > COLLECTOR_JOB_LEASE_TTL_MAX_MS
  ) {
    throw new InvalidRepositoryInputError(
      `leaseTtlMs must be an integer between ${COLLECTOR_JOB_LEASE_TTL_MIN_MS} and ${COLLECTOR_JOB_LEASE_TTL_MAX_MS}`
    );
  }
  return ttl;
};

const validateRequiredText = (
  value: string,
  name: string,
  maxLength: number
): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new InvalidRepositoryInputError(
      `${name} must be between 1 and ${maxLength} characters`
    );
  }
  return trimmed;
};

const normalizeRequestedBy = (
  value: string | null | undefined
): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0
    ? null
    : trimmed.slice(0, COLLECTOR_JOB_REQUESTED_BY_MAX_LENGTH);
};

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
};

// Upper bound matching PostgreSQL jsonb::text (jsonb_out): expands scientific-notation numbers
// into full decimal form and adds ": " and ", " spacing between keys and array/object entries.
const jsonbNumberTextBytes = (value: number): number => {
  if (!Number.isFinite(value)) return 4;
  const text = String(value);
  const exponent = /e[+-](\d+)$/u.exec(text);
  if (exponent === null) return text.length;
  const digits = text.slice(0, exponent.index).replace(".", "").length;
  return digits + Number(exponent[1]) + 2;
};

const jsonbTextBytes = (value: unknown): number => {
  if (value === null || value === undefined) return 4;
  if (typeof value === "string") {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  }
  if (typeof value === "number") return jsonbNumberTextBytes(value);
  if (typeof value === "boolean") return value ? 4 : 5;
  if (Array.isArray(value)) {
    let total = 2;
    for (let i = 0; i < value.length; i += 1) {
      if (i > 0) total += 2;
      total += jsonbTextBytes(value[i]);
    }
    return total;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, entryValue]) => entryValue !== undefined
  );
  let total = 2;
  for (let i = 0; i < entries.length; i += 1) {
    const [key, entryValue] = entries[i] as [string, unknown];
    if (i > 0) total += 2;
    total +=
      Buffer.byteLength(JSON.stringify(key), "utf8") +
      2 +
      jsonbTextBytes(entryValue);
  }
  return total;
};

const normalizePayload = (
  payload: CollectorJobPayload | undefined
): Readonly<{ canonical: string; value: CollectorJobPayload }> => {
  const raw = payload ?? {};
  const entries = Object.entries(raw)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  const value = Object.fromEntries(entries) as CollectorJobPayload;
  const canonical = canonicalJson(value);
  if (jsonbTextBytes(value) > COLLECTOR_JOB_PAYLOAD_MAX_BYTES) {
    throw new InvalidRepositoryInputError(
      `payload exceeds ${COLLECTOR_JOB_PAYLOAD_MAX_BYTES} bytes`
    );
  }
  return { canonical, value };
};

const normalizeResult = (result: CollectorJobResult): CollectorJobResult => {
  if (jsonbTextBytes(result) <= COLLECTOR_JOB_RESULT_MAX_BYTES) {
    return result;
  }
  return { truncated: true };
};

export const sanitizeCollectorJobError = (raw: string): string => {
  const cleaned = scrubDurableText(raw, COLLECTOR_JOB_ERROR_MAX_LENGTH).trim();
  if (cleaned.length === 0) return COLLECTOR_JOB_DEFAULT_ERROR;
  return cleaned.slice(0, COLLECTOR_JOB_ERROR_MAX_LENGTH);
};

const executeRows = <T>(result: unknown): readonly T[] => {
  if (Array.isArray(result)) return result as readonly T[];
  if (typeof result === "object" && result !== null && "rows" in result) {
    const candidate = result.rows;
    if (Array.isArray(candidate)) return candidate as readonly T[];
  }
  return [];
};

const mapDbError = (operation: string): never => {
  throw new DatabasePersistenceError(`collector_jobs.${operation}`);
};

const lockCollector = async (
  tx: Transaction,
  collector: CollectorKind
): Promise<void> => {
  await tx.execute(sql`set local lock_timeout = '3000ms'`);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`collector_jobs:${collector}`}, 0))`
  );
};

const tryLockCollector = async (
  tx: Transaction,
  collector: CollectorKind
): Promise<boolean> => {
  const result = await tx.execute(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`collector_jobs:${collector}`}, 0)) as locked`
  );
  const first = executeRows<Readonly<{ locked: boolean }>>(result)[0];
  return first?.locked === true;
};

const reapExpiredRunning = async (
  tx: Transaction,
  collector: CollectorKind,
  timestamp: Date
): Promise<void> => {
  await tx
    .update(collectorJobs)
    .set({
      error: COLLECTOR_JOB_LEASE_EXPIRED_ERROR,
      finishedAt: timestamp,
      leaseExpiresAt: null,
      leaseOwner: null,
      status: "failed",
      updatedAt: timestamp,
    })
    .where(
      andWhere(
        eq(collectorJobs.collector, collector),
        eq(collectorJobs.status, "running"),
        lte(collectorJobs.leaseExpiresAt, timestamp)
      )
    );
};

export const createCollectorJobsRepository = (
  database: DatabaseExecutor,
  dependencies: CollectorJobsRepositoryDependencies = {}
): CollectorJobsRepository => {
  const now = dependencies.now ?? (() => new Date());
  const generateId = dependencies.generateId ?? (() => randomUUID());

  return {
    enqueue: async (input) => {
      const normalized = normalizePayload(input.payload);
      const requestedBy = normalizeRequestedBy(input.requestedBy);
      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          await lockCollector(tx, input.collector);
          await reapExpiredRunning(tx, input.collector, timestamp);

          const queuedRows = await tx
            .select()
            .from(collectorJobs)
            .where(
              andWhere(
                eq(collectorJobs.collector, input.collector),
                eq(collectorJobs.status, "queued")
              )
            )
            .orderBy(asc(collectorJobs.createdAt), asc(collectorJobs.id));

          for (const candidate of queuedRows) {
            if (canonicalJson(candidate.payload) === normalized.canonical) {
              return { deduplicated: true, job: mapRow(candidate) };
            }
          }

          if (input.trigger === "operator") {
            const runningRows = await tx
              .select()
              .from(collectorJobs)
              .where(
                andWhere(
                  eq(collectorJobs.collector, input.collector),
                  eq(collectorJobs.status, "running")
                )
              )
              .limit(1);
            const running = runningRows[0];
            if (
              running !== undefined &&
              canonicalJson(running.payload) === normalized.canonical
            ) {
              return { deduplicated: true, job: mapRow(running) };
            }
          }

          const [inserted] = await tx
            .insert(collectorJobs)
            .values({
              collector: input.collector,
              createdAt: timestamp,
              error: null,
              finishedAt: null,
              id: generateId(),
              leaseExpiresAt: null,
              leaseOwner: null,
              payload: normalized.value,
              prunedAt: null,
              requestedBy,
              result: null,
              startedAt: null,
              status: "queued",
              trigger: input.trigger,
              updatedAt: timestamp,
            })
            .returning();

          return {
            deduplicated: false,
            job: mapRow(inserted as CollectorJobRow),
          };
        });
      } catch {
        return mapDbError("enqueue");
      }
    },

    claimNext: async (input) => {
      const leaseOwner = validateRequiredText(
        input.leaseOwner,
        "leaseOwner",
        COLLECTOR_JOB_LEASE_OWNER_MAX_LENGTH
      );
      const leaseTtlMs = validateLeaseTtlMs(input.leaseTtlMs);
      const sorted = Array.from(new Set(input.collectors)).sort();
      if (sorted.length === 0) return null;

      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          const leaseExpiresAt = new Date(timestamp.getTime() + leaseTtlMs);

          for (const collector of sorted) {
            if (!(await tryLockCollector(tx, collector))) continue;
            await reapExpiredRunning(tx, collector, timestamp);

            const activeRows = await tx
              .select({ id: collectorJobs.id })
              .from(collectorJobs)
              .where(
                andWhere(
                  eq(collectorJobs.collector, collector),
                  eq(collectorJobs.status, "running")
                )
              )
              .limit(1);
            if (activeRows.length > 0) continue;

            const nextRows = await tx
              .select()
              .from(collectorJobs)
              .where(
                andWhere(
                  eq(collectorJobs.collector, collector),
                  eq(collectorJobs.status, "queued")
                )
              )
              .orderBy(asc(collectorJobs.createdAt), asc(collectorJobs.id))
              .limit(1)
              .for("update", { skipLocked: true });
            const candidate = nextRows[0];
            if (candidate === undefined) continue;

            const [claimed] = await tx
              .update(collectorJobs)
              .set({
                leaseExpiresAt,
                leaseOwner,
                startedAt: timestamp,
                status: "running",
                updatedAt: timestamp,
              })
              .where(
                andWhere(
                  eq(collectorJobs.id, candidate.id),
                  eq(collectorJobs.status, "queued")
                )
              )
              .returning();
            if (claimed !== undefined) return mapRow(claimed);
          }

          return null;
        });
      } catch {
        return mapDbError("claimNext");
      }
    },

    acquireDirectLease: async (input) => {
      const leaseOwner = validateRequiredText(
        input.leaseOwner,
        "leaseOwner",
        COLLECTOR_JOB_LEASE_OWNER_MAX_LENGTH
      );
      const leaseTtlMs = validateLeaseTtlMs(input.leaseTtlMs);
      const normalized = normalizePayload(input.payload);
      const requestedBy = normalizeRequestedBy(input.requestedBy);

      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          const leaseExpiresAt = new Date(timestamp.getTime() + leaseTtlMs);
          await lockCollector(tx, input.collector);
          await reapExpiredRunning(tx, input.collector, timestamp);

          const activeRows = await tx
            .select()
            .from(collectorJobs)
            .where(
              andWhere(
                eq(collectorJobs.collector, input.collector),
                eq(collectorJobs.status, "running")
              )
            )
            .limit(1);
          const active = activeRows[0];
          if (active !== undefined) {
            return { acquired: false, activeJob: mapRow(active) };
          }

          const [inserted] = await tx
            .insert(collectorJobs)
            .values({
              collector: input.collector,
              createdAt: timestamp,
              error: null,
              finishedAt: null,
              id: generateId(),
              leaseExpiresAt,
              leaseOwner,
              payload: normalized.value,
              prunedAt: null,
              requestedBy,
              result: null,
              startedAt: timestamp,
              status: "running",
              trigger: input.trigger,
              updatedAt: timestamp,
            })
            .returning();

          return { acquired: true, job: mapRow(inserted as CollectorJobRow) };
        });
      } catch {
        return mapDbError("acquireDirectLease");
      }
    },

    renewLease: async (input) => {
      const jobId = validateRequiredText(input.jobId, "jobId", 128);
      const leaseOwner = validateRequiredText(
        input.leaseOwner,
        "leaseOwner",
        COLLECTOR_JOB_LEASE_OWNER_MAX_LENGTH
      );
      const leaseTtlMs = validateLeaseTtlMs(input.leaseTtlMs);

      try {
        const timestamp = now();
        const leaseExpiresAt = new Date(timestamp.getTime() + leaseTtlMs);
        const updated = await database
          .update(collectorJobs)
          .set({ leaseExpiresAt, updatedAt: timestamp })
          .where(
            andWhere(
              eq(collectorJobs.id, jobId),
              eq(collectorJobs.status, "running"),
              eq(collectorJobs.leaseOwner, leaseOwner)
            )
          )
          .returning({ id: collectorJobs.id });
        return updated.length > 0;
      } catch {
        return mapDbError("renewLease");
      }
    },

    complete: async (input) => {
      const jobId = validateRequiredText(input.jobId, "jobId", 128);
      const leaseOwner = validateRequiredText(
        input.leaseOwner,
        "leaseOwner",
        COLLECTOR_JOB_LEASE_OWNER_MAX_LENGTH
      );
      const result = normalizeResult(input.result);

      try {
        const timestamp = now();
        const [updated] = await database
          .update(collectorJobs)
          .set({
            error: null,
            finishedAt: timestamp,
            leaseExpiresAt: null,
            leaseOwner: null,
            prunedAt: input.prunedAt ?? null,
            result,
            status: "succeeded",
            updatedAt: timestamp,
          })
          .where(
            andWhere(
              eq(collectorJobs.id, jobId),
              eq(collectorJobs.status, "running"),
              eq(collectorJobs.leaseOwner, leaseOwner)
            )
          )
          .returning();
        return updated === undefined ? null : mapRow(updated);
      } catch {
        return mapDbError("complete");
      }
    },

    fail: async (input) => {
      const jobId = validateRequiredText(input.jobId, "jobId", 128);
      const leaseOwner = validateRequiredText(
        input.leaseOwner,
        "leaseOwner",
        COLLECTOR_JOB_LEASE_OWNER_MAX_LENGTH
      );
      const errorMessage = sanitizeCollectorJobError(input.error);

      try {
        const timestamp = now();
        const [updated] = await database
          .update(collectorJobs)
          .set({
            error: errorMessage,
            finishedAt: timestamp,
            leaseExpiresAt: null,
            leaseOwner: null,
            status: "failed",
            updatedAt: timestamp,
          })
          .where(
            andWhere(
              eq(collectorJobs.id, jobId),
              eq(collectorJobs.status, "running"),
              eq(collectorJobs.leaseOwner, leaseOwner)
            )
          )
          .returning();
        return updated === undefined ? null : mapRow(updated);
      } catch {
        return mapDbError("fail");
      }
    },

    latestByCollector: async (collectors = COLLECTOR_KINDS) => {
      const out: Record<CollectorKind, CollectorJobRecord | null> = {
        flow: null,
        sector_breadth: null,
        sector_rotation: null,
      };
      const unique = Array.from(new Set(collectors));
      try {
        for (const collector of unique) {
          const rows = await database
            .select()
            .from(collectorJobs)
            .where(eq(collectorJobs.collector, collector))
            .orderBy(desc(collectorJobs.createdAt), desc(collectorJobs.id))
            .limit(1);
          const newest = rows[0];
          out[collector] = newest === undefined ? null : mapRow(newest);
        }
        return out;
      } catch {
        return mapDbError("latestByCollector");
      }
    },

    lastPruneAt: async (collector) => {
      try {
        const rows = await database
          .select({ prunedAt: collectorJobs.prunedAt })
          .from(collectorJobs)
          .where(
            andWhere(
              eq(collectorJobs.collector, collector),
              isNotNull(collectorJobs.prunedAt)
            )
          )
          .orderBy(desc(collectorJobs.prunedAt))
          .limit(1);
        return rows[0]?.prunedAt ?? null;
      } catch {
        return mapDbError("lastPruneAt");
      }
    },

    pruneTerminalJobs: async (input = {}) => {
      const retentionDays =
        input.retentionDays ?? COLLECTOR_JOB_DEFAULT_RETENTION_DAYS;
      if (
        !Number.isSafeInteger(retentionDays) ||
        retentionDays < 1 ||
        retentionDays > 3650
      ) {
        throw new InvalidRepositoryInputError(
          "retentionDays must be an integer between 1 and 3650"
        );
      }
      try {
        const cutoff = new Date(
          now().getTime() - retentionDays * 24 * 60 * 60 * 1000
        );
        const result = await database.execute(sql`
          with keep_latest as (
            select distinct on (collector) id
            from collector_jobs
            order by collector, created_at desc, id desc
          ),
          keep_pruned as (
            select distinct on (collector) id
            from collector_jobs
            where pruned_at is not null
            order by collector, pruned_at desc, id desc
          )
          delete from collector_jobs
          where status in ('succeeded', 'failed')
            and finished_at < ${cutoff}
            and id not in (select id from keep_latest)
            and id not in (select id from keep_pruned)
          returning id
        `);
        return executeRows<Readonly<{ id: string }>>(result).length;
      } catch {
        return mapDbError("pruneTerminalJobs");
      }
    },
  };
};
