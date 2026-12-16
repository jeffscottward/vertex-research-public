// What: PostgreSQL repository and outbox timeout worker for durable agent trajectories,
// spans, non-binary [0, 1] outcome scores, deferred outcome watchers, cross-isolate
// concurrency leases, and redacted golden/failure eval dataset curation.
// Research and observability metadata only; zero trading execution, order, arming, or risk-gate
// mutations.
// Used by: packages/db/src/server/repositories.ts, packages/api/src/server/observability-durable.ts,
// packages/api/src/server/assistant.ts, packages/api/src/server/observability.ts,
// scripts/agent-outcomes/tick.ts.
// See: docs/vertex-rebuild/durable-agent-outcomes-design.md.
import {
  and as andWhere,
  asc,
  desc,
  eq,
  inArray,
  lte,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  AGENT_OUTCOME_WATCHER_AGGREGATE_TYPE,
  AGENT_OUTCOME_WATCHER_EXPIRE_EVENT,
  AGENT_OUTCOME_WATCHER_TIMEOUT_HANDLER,
  type AgentChatSpanRow,
  type AgentChatTraceRow,
  type AgentConcurrencyLeaseRow,
  type AgentEvalDatasetEntryRow,
  type AgentOutcomeWatcherRow,
  agentChatSpans,
  agentChatTraces,
  agentConcurrencyLeases,
  agentEvalDatasetEntries,
  agentOutcomeWatchers,
  DURABLE_CURATED_NOTE_MAX_LENGTH,
  DURABLE_MAX_SPANS_PER_TRACE,
  type DurableChatAttributes,
  type DurableChatSpanKind,
  type DurableChatTraceStatus,
  type DurableEvalBucket,
  type DurableOutcomeStatus,
  type DurableWatcherStatus,
  outboxEvents,
} from "../schema/index.ts";
import {
  boundedPositiveInt,
  clampDurableUnitScore,
  classifyDurableTrajectory,
  computeDurableDecayedScore,
  hashWatcherMatchKey,
  nonNegativeInt,
  optionalDurableText,
  optionalNonNegativeMs,
  requireDurableText,
  requireOutcomeStatus,
  requireSpanKind,
  requireTraceStatus,
  sanitizeDurableAttributes,
  scrubDurableText,
  truncateUtf8Bytes,
} from "./agent-durable-outcomes-normalize.ts";
import {
  type DatabaseExecutor,
  type Transaction,
  withTransaction,
} from "./client.ts";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
  databaseErrorDetails,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

export const DURABLE_LIST_LIMIT_DEFAULT = 50;
export const DURABLE_LIST_LIMIT_MAX = 200;
export const DURABLE_DRAIN_LIMIT_DEFAULT = 50;
export const DURABLE_DRAIN_LIMIT_MAX = 100;
export const DURABLE_WATCHER_TIMEOUT_MAX_MS = 30 * 24 * 60 * 60 * 1000;
export const DURABLE_LEASE_TTL_MIN_MS = 1000;
export const DURABLE_LEASE_TTL_MAX_MS = 60 * 60 * 1000;
export const DURABLE_OUTBOX_LEASE_TTL_DEFAULT_MS = 30_000;
export const DURABLE_OUTBOX_MAX_ATTEMPTS_DEFAULT = 5;
export const DURABLE_OUTBOX_MAX_BACKOFF_MS = 300_000;
export const DURABLE_RETENTION_DAYS_DEFAULT = 90;
const ADVISORY_LOCK_SEED = 20_261_215;
const OUTBOX_ERROR_MAX_BYTES = 4096;

export type DurableChatSpanRecord = Readonly<{
  spanId: string;
  parentSpanId: string | null;
  kind: DurableChatSpanKind;
  name: string;
  startOffsetMs: number;
  durationMs: number | null;
  status: DurableChatTraceStatus;
  inputTokens: number;
  outputTokens: number;
  errorCode: string | null;
  attributes: DurableChatAttributes;
}>;

export type DurableChatTraceOutcomeRecord = Readonly<{
  status: DurableOutcomeStatus;
  score: number | null;
  reason: string | null;
  updatedAt: string | null;
}>;

export type DurableChatTraceRecord = Readonly<{
  traceId: string;
  sessionId: string | null;
  parentTraceId: string | null;
  name: string;
  requestId: string | null;
  model: string | null;
  promptVersion: string | null;
  toolsetVersion: string | null;
  variant: string | null;
  startedAt: string;
  durationMs: number | null;
  status: DurableChatTraceStatus;
  outcome: DurableChatTraceOutcomeRecord;
  inputTokens: number;
  outputTokens: number;
  errorCode: string | null;
  droppedSpans: number;
  attributes: DurableChatAttributes;
  spans: readonly DurableChatSpanRecord[];
}>;

export type DurableTraceSpanInput = Readonly<{
  spanId: string;
  parentSpanId?: string | null;
  kind: DurableChatSpanKind;
  name: string;
  startOffsetMs: number;
  durationMs?: number | null;
  status: DurableChatTraceStatus;
  inputTokens?: number;
  outputTokens?: number;
  errorCode?: string | null;
  attributes?: Readonly<Record<string, unknown>>;
}>;

export type DurableTraceUpsertInput = Readonly<{
  traceId: string;
  sessionId?: string | null;
  parentTraceId?: string | null;
  name: string;
  requestId?: string | null;
  model?: string | null;
  promptVersion?: string | null;
  toolsetVersion?: string | null;
  variant?: string | null;
  startedAt: string | Date;
  durationMs?: number | null;
  status: DurableChatTraceStatus;
  outcome?: Readonly<{
    status: DurableOutcomeStatus;
    score?: number | null;
    reason?: string | null;
    updatedAt?: string | Date | null;
  }>;
  inputTokens?: number;
  outputTokens?: number;
  errorCode?: string | null;
  droppedSpans?: number;
  attributes?: Readonly<Record<string, unknown>>;
  spans?: readonly DurableTraceSpanInput[];
}>;

export type DurableTraceListFilters = Readonly<{
  sessionId?: string | undefined;
  variant?: string | undefined;
  outcomeStatus?: DurableOutcomeStatus | undefined;
  limit?: number | undefined;
}>;

export type DurableRecordOutcomeInput = Readonly<{
  traceId: string;
  status: DurableOutcomeStatus;
  score?: number | null;
  reason?: string | null;
}>;

export type DurableOutcomeWatcherRecord = Readonly<{
  watcherId: string;
  traceId: string;
  eventType: string;
  registeredAt: string;
  expiresAt: string;
  decayHalfLifeMs: number | null;
  absentScore: number;
  status: DurableWatcherStatus;
  resolvedAt: string | null;
  finalScore: number | null;
  reason: string | null;
  outboxEventId: string;
}>;

export type DurableRegisterWatcherInput = Readonly<{
  traceId: string;
  eventType: string;
  matchKey: string;
  timeoutMs: number;
  decayHalfLifeMs?: number | null | undefined;
  absentScore?: number | undefined;
  reason?: string | null | undefined;
}>;

export type DurableWatcherListFilters = Readonly<{
  status?: DurableWatcherStatus | undefined;
  traceId?: string | undefined;
  eventType?: string | undefined;
  limit?: number | undefined;
}>;

export type DurableOutcomeEventInput = Readonly<{
  eventType: string;
  matchKey: string;
  rawScore: number;
  occurredAt?: Date | string | undefined;
  reason?: string | null | undefined;
}>;

export type DurableOutcomeEventResult = Readonly<{
  resolved: readonly DurableOutcomeWatcherRecord[];
  expired: readonly DurableOutcomeWatcherRecord[];
}>;

export type DurableDrainWatchersInput = Readonly<{
  leaseOwner?: string | undefined;
  limit?: number | undefined;
  leaseTtlMs?: number | undefined;
  maxAttempts?: number | undefined;
}>;

export type DurableDrainWatchersResult = Readonly<{
  claimed: number;
  expired: number;
  alreadySettled: number;
  failed: number;
  leaseLost: number;
}>;

export type DurableAcquireLeaseInput = Readonly<{
  scopeKey: string;
  holderId: string;
  maxConcurrent: number;
  leaseTtlMs: number;
}>;

export type DurableConcurrencyLeaseRecord = Readonly<{
  leaseId: string;
  scopeKey: string;
  holderId: string;
  acquiredAt: string;
  expiresAt: string;
}>;

export type DurableEvalDatasetEntryRecord = Readonly<{
  id: string;
  traceId: string;
  bucket: DurableEvalBucket;
  curatedNote: string | null;
  createdAt: string;
  updatedAt: string;
  trace: DurableChatTraceRecord;
}>;

export type DurableEvalDatasetFilters = Readonly<{
  bucket?: DurableEvalBucket | undefined;
  agentName?: string | undefined;
  variant?: string | undefined;
  promptVersion?: string | undefined;
  limit?: number | undefined;
}>;

export type DurableEvalDatasetPage = Readonly<{
  entries: readonly DurableEvalDatasetEntryRecord[];
  counts: Readonly<{ golden: number; failure: number }>;
}>;

export type DurableAnnotateEvalEntryInput = Readonly<{
  traceId: string;
  curatedNote: string | null;
}>;

export type DurablePruneRetentionResult = Readonly<{
  prunedLeases: number;
  prunedWatchers: number;
  prunedTraces: number;
}>;

export type AgentDurableOutcomesDependencies = Readonly<{
  now?: () => Date;
  generateId?: () => string;
}>;

export interface AgentDurableOutcomesRepository {
  upsertTrace: (
    input: DurableTraceUpsertInput
  ) => Promise<DurableChatTraceRecord>;
  getTrace: (traceId: string) => Promise<DurableChatTraceRecord | null>;
  listTraces: (
    filters?: DurableTraceListFilters
  ) => Promise<readonly DurableChatTraceRecord[]>;
  recordOutcome: (
    input: DurableRecordOutcomeInput
  ) => Promise<DurableChatTraceRecord | null>;
  registerWatcher: (
    input: DurableRegisterWatcherInput
  ) => Promise<DurableOutcomeWatcherRecord | null>;
  listWatchers: (
    filters?: DurableWatcherListFilters
  ) => Promise<readonly DurableOutcomeWatcherRecord[]>;
  receiveOutcomeEvent: (
    input: DurableOutcomeEventInput
  ) => Promise<DurableOutcomeEventResult>;
  drainDueWatcherTimeouts: (
    input?: DurableDrainWatchersInput
  ) => Promise<DurableDrainWatchersResult>;
  acquireConcurrencyLease: (
    input: DurableAcquireLeaseInput
  ) => Promise<DurableConcurrencyLeaseRecord | null>;
  releaseConcurrencyLease: (leaseId: string) => Promise<boolean>;
  listEvalDataset: (
    filters?: DurableEvalDatasetFilters
  ) => Promise<DurableEvalDatasetPage>;
  annotateEvalEntry: (
    input: DurableAnnotateEvalEntryInput
  ) => Promise<DurableEvalDatasetEntryRecord | null>;
  pruneRetention: (
    input?: Readonly<{
      retentionDays?: number;
    }>
  ) => Promise<DurablePruneRetentionResult>;
}

class OutboxLeaseLostError extends Error {
  constructor() {
    super("Outbox lease lost before settlement");
    this.name = "OutboxLeaseLostError";
  }
}

type ClaimedOutboxRow = Readonly<{
  id: string;
  aggregate_id: string;
  payload: unknown;
  fence: number | string;
  attempt_count: number | string;
}>;

const parseTimestamp = (value: string | Date, field: string): Date => {
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new InvalidRepositoryInputError(`${field} must be a valid timestamp`);
  }
  return parsed;
};

const toIso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const mapSpanRow = (row: AgentChatSpanRow): DurableChatSpanRecord => ({
  spanId: row.spanId,
  parentSpanId: row.parentSpanId,
  kind: row.kind,
  name: row.name,
  startOffsetMs: row.startOffsetMs,
  durationMs: row.durationMs,
  status: row.status,
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  errorCode: row.errorCode,
  attributes: { ...row.attributes },
});

const mapTraceRow = (
  row: AgentChatTraceRow,
  spans: readonly DurableChatSpanRecord[]
): DurableChatTraceRecord => ({
  traceId: row.traceId,
  sessionId: row.sessionId,
  parentTraceId: row.parentTraceId,
  name: row.name,
  requestId: row.requestId,
  model: row.model,
  promptVersion: row.promptVersion,
  toolsetVersion: row.toolsetVersion,
  variant: row.variant,
  startedAt: toIso(row.startedAt),
  durationMs: row.durationMs,
  status: row.status,
  outcome: {
    status: row.outcomeStatus,
    score: row.outcomeScore,
    reason: row.outcomeReason,
    updatedAt:
      row.outcomeUpdatedAt === null ? null : toIso(row.outcomeUpdatedAt),
  },
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  errorCode: row.errorCode,
  droppedSpans: row.droppedSpans,
  attributes: { ...row.attributes },
  spans,
});

const mapWatcherRow = (
  row: AgentOutcomeWatcherRow
): DurableOutcomeWatcherRecord => ({
  watcherId: row.watcherId,
  traceId: row.traceId,
  eventType: row.eventType,
  registeredAt: toIso(row.registeredAt),
  expiresAt: toIso(row.expiresAt),
  decayHalfLifeMs: row.decayHalfLifeMs,
  absentScore: row.absentScore,
  status: row.status,
  resolvedAt: row.resolvedAt === null ? null : toIso(row.resolvedAt),
  finalScore: row.finalScore,
  reason: row.reason,
  outboxEventId: row.outboxEventId,
});

const mapLeaseRow = (
  row: AgentConcurrencyLeaseRow
): DurableConcurrencyLeaseRecord => ({
  leaseId: row.leaseId,
  scopeKey: row.scopeKey,
  holderId: row.holderId,
  acquiredAt: toIso(row.acquiredAt),
  expiresAt: toIso(row.expiresAt),
});

const mapDbError = (error: unknown, operation: string): never => {
  if (
    error instanceof InvalidRepositoryInputError ||
    error instanceof DatabaseConflictError ||
    error instanceof DatabasePersistenceError
  ) {
    throw error;
  }
  const details = databaseErrorDetails(error);
  if (details.code === "23505") {
    throw new DatabaseConflictError(`${operation} duplicate`);
  }
  if (details.code === "23514" || details.code === "22P02") {
    throw new InvalidRepositoryInputError(
      `${operation}: rejected by database constraint`
    );
  }
  throw new DatabasePersistenceError(operation);
};

const normalizeOutcomeFields = (
  status: DurableOutcomeStatus,
  score: number | null | undefined,
  reason: string | null | undefined
): Readonly<{
  outcomeStatus: DurableOutcomeStatus;
  outcomeScore: number | null;
  outcomeReason: string | null;
}> => {
  const checkedStatus = requireOutcomeStatus(status);
  const outcomeReason = optionalDurableText(reason, 120);
  if (checkedStatus === "pending") {
    return {
      outcomeStatus: "pending",
      outcomeScore: null,
      outcomeReason,
    };
  }
  if (score === undefined || score === null) {
    throw new InvalidRepositoryInputError(
      `${checkedStatus} outcome requires a score between 0 and 1`
    );
  }
  return {
    outcomeStatus: checkedStatus,
    outcomeScore: clampDurableUnitScore(score),
    outcomeReason,
  };
};

const loadSpansByTraceIds = async (
  executor: DatabaseExecutor,
  traceIds: readonly string[]
): Promise<Map<string, DurableChatSpanRecord[]>> => {
  const byTrace = new Map<string, DurableChatSpanRecord[]>();
  if (traceIds.length === 0) return byTrace;
  const rows = await executor
    .select()
    .from(agentChatSpans)
    .where(inArray(agentChatSpans.traceId, [...traceIds]))
    .orderBy(asc(agentChatSpans.traceId), asc(agentChatSpans.spanOrder));
  for (const row of rows) {
    const list = byTrace.get(row.traceId);
    const mapped = mapSpanRow(row);
    if (list === undefined) {
      byTrace.set(row.traceId, [mapped]);
    } else {
      list.push(mapped);
    }
  }
  return byTrace;
};

const syncEvalDatasetForTrace = async (
  tx: Transaction,
  trace: AgentChatTraceRow,
  now: Date,
  generateId: () => string
): Promise<void> => {
  const bucket = classifyDurableTrajectory({
    status: trace.status,
    outcomeStatus: trace.outcomeStatus,
    outcomeScore: trace.outcomeScore,
  });
  if (bucket === "golden" || bucket === "failure") {
    await tx
      .insert(agentEvalDatasetEntries)
      .values({
        id: generateId(),
        traceId: trace.traceId,
        bucket,
        curatedNote: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: agentEvalDatasetEntries.traceId,
        set: {
          bucket,
          updatedAt: now,
        },
      });
    return;
  }
  await tx
    .delete(agentEvalDatasetEntries)
    .where(eq(agentEvalDatasetEntries.traceId, trace.traceId));
};

const extractTraceIdFromPayload = (payload: unknown): string | null => {
  if (typeof payload !== "object" || payload === null) return null;
  const candidate = (payload as Readonly<Record<string, unknown>>)["traceId"];
  return typeof candidate === "string" && candidate.trim().length > 0
    ? candidate.trim()
    : null;
};

const executeRows = <T>(result: unknown): readonly T[] =>
  (result as Readonly<{ rows: readonly T[] }>).rows;

const parsePositiveCount = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const settleMatchedWatcher = async (
  tx: Transaction,
  watcher: AgentOutcomeWatcherRow,
  params: Readonly<{
    clampedRawScore: number;
    occurredAt: Date;
    eventReason: string | null;
    timestamp: Date;
    generateId: () => string;
  }>
): Promise<
  Readonly<{ overdue: boolean; record: DurableOutcomeWatcherRecord }>
> => {
  const overdue = params.occurredAt.getTime() >= watcher.expiresAt.getTime();
  const finalScore = overdue
    ? watcher.absentScore
    : computeDurableDecayedScore(
        params.clampedRawScore,
        params.occurredAt.getTime() - watcher.registeredAt.getTime(),
        watcher.decayHalfLifeMs
      );
  const nextWatcherStatus: DurableWatcherStatus = overdue
    ? "expired"
    : "resolved";
  const nextOutcomeStatus: DurableOutcomeStatus = overdue
    ? "expired"
    : "scored";
  const settledReason = overdue ? "outcome_timeout" : params.eventReason;

  const [updatedWatcher] = await tx
    .update(agentOutcomeWatchers)
    .set({
      status: nextWatcherStatus,
      resolvedAt: params.occurredAt,
      finalScore,
      reason: settledReason,
      updatedAt: params.timestamp,
    })
    .where(eq(agentOutcomeWatchers.watcherId, watcher.watcherId))
    .returning();

  const [updatedTrace] = await tx
    .update(agentChatTraces)
    .set({
      outcomeStatus: nextOutcomeStatus,
      outcomeScore: finalScore,
      outcomeReason: settledReason,
      outcomeUpdatedAt: params.timestamp,
      updatedAt: params.timestamp,
    })
    .where(eq(agentChatTraces.traceId, watcher.traceId))
    .returning();

  await syncEvalDatasetForTrace(
    tx,
    updatedTrace as AgentChatTraceRow,
    params.timestamp,
    params.generateId
  );

  return {
    overdue,
    record: mapWatcherRow(updatedWatcher as AgentOutcomeWatcherRow),
  };
};

const settleClaimedOutboxTimeout = async (
  database: DatabaseExecutor,
  claimed: ClaimedOutboxRow,
  params: Readonly<{
    leaseOwner: string;
    maxAttempts: number;
    now: () => Date;
    generateId: () => string;
  }>
): Promise<"expired" | "alreadySettled" | "failed" | "leaseLost"> => {
  const fence = Number(claimed.fence);
  const attemptCount = Number(claimed.attempt_count);
  const watcherId = claimed.aggregate_id;
  const payloadTraceId = extractTraceIdFromPayload(claimed.payload);

  try {
    return await withTransaction(database, async (tx) => {
      const settleTime = params.now();
      if (payloadTraceId !== null) {
        await tx
          .select({ traceId: agentChatTraces.traceId })
          .from(agentChatTraces)
          .where(eq(agentChatTraces.traceId, payloadTraceId))
          .for("update");
      }

      const [watcher] = await tx
        .select()
        .from(agentOutcomeWatchers)
        .where(eq(agentOutcomeWatchers.watcherId, watcherId))
        .for("update");

      const fenced = await tx
        .update(outboxEvents)
        .set({
          publishedAt: settleTime,
          leaseOwner: null,
          leaseExpiresAt: null,
        })
        .where(
          andWhere(
            eq(outboxEvents.id, claimed.id),
            eq(outboxEvents.leaseOwner, params.leaseOwner),
            eq(outboxEvents.fence, fence),
            sql`${outboxEvents.publishedAt} is null`,
            sql`${outboxEvents.deadAt} is null`
          )
        )
        .returning({ id: outboxEvents.id });

      if (fenced.length === 0) {
        throw new OutboxLeaseLostError();
      }
      if (watcher === undefined || watcher.status !== "open") {
        return "alreadySettled" as const;
      }

      await tx
        .update(agentOutcomeWatchers)
        .set({
          status: "expired",
          resolvedAt: settleTime,
          finalScore: watcher.absentScore,
          reason: "outcome_timeout",
          updatedAt: settleTime,
        })
        .where(eq(agentOutcomeWatchers.watcherId, watcher.watcherId));

      const [updatedTrace] = await tx
        .update(agentChatTraces)
        .set({
          outcomeStatus: "expired",
          outcomeScore: watcher.absentScore,
          outcomeReason: "outcome_timeout",
          outcomeUpdatedAt: settleTime,
          updatedAt: settleTime,
        })
        .where(eq(agentChatTraces.traceId, watcher.traceId))
        .returning();

      await syncEvalDatasetForTrace(
        tx,
        updatedTrace as AgentChatTraceRow,
        settleTime,
        params.generateId
      );
      return "expired" as const;
    });
  } catch (error) {
    if (error instanceof OutboxLeaseLostError) {
      return "leaseLost";
    }
    const failTime = params.now();
    const rawMessage = error instanceof Error ? error.message : String(error);
    const safeError = truncateUtf8Bytes(
      scrubDurableText(rawMessage, OUTBOX_ERROR_MAX_BYTES) ||
        "outbox_settlement_error",
      OUTBOX_ERROR_MAX_BYTES
    );
    const dead = attemptCount >= params.maxAttempts;
    const backoffMs = Math.min(
      DURABLE_OUTBOX_MAX_BACKOFF_MS,
      1000 * 2 ** attemptCount
    );
    await database
      .update(outboxEvents)
      .set({
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: safeError,
        ...(dead
          ? { deadAt: failTime }
          : { availableAt: new Date(failTime.getTime() + backoffMs) }),
      })
      .where(
        andWhere(
          eq(outboxEvents.id, claimed.id),
          eq(outboxEvents.leaseOwner, params.leaseOwner),
          eq(outboxEvents.fence, fence),
          sql`${outboxEvents.publishedAt} is null`,
          sql`${outboxEvents.deadAt} is null`
        )
      );
    return "failed";
  }
};

export const createAgentDurableOutcomesRepository = (
  database: DatabaseExecutor,
  dependencies: AgentDurableOutcomesDependencies = {}
): AgentDurableOutcomesRepository => {
  const now = dependencies.now ?? (() => new Date());
  const generateId = dependencies.generateId ?? (() => crypto.randomUUID());

  return {
    upsertTrace: async (input) => {
      const traceId = requireDurableText(input.traceId, "traceId", 128);
      const name = requireDurableText(input.name, "name", 96);
      const sessionId = optionalDurableText(input.sessionId, 96);
      const parentTraceId = optionalDurableText(input.parentTraceId, 128);
      if (parentTraceId === traceId) {
        throw new InvalidRepositoryInputError(
          "parentTraceId must differ from traceId"
        );
      }
      const requestId = optionalDurableText(input.requestId, 96);
      const model = optionalDurableText(input.model, 96);
      const promptVersion = optionalDurableText(input.promptVersion, 96);
      const toolsetVersion = optionalDurableText(input.toolsetVersion, 96);
      const variant = optionalDurableText(input.variant, 96);
      const startedAt = parseTimestamp(input.startedAt, "startedAt");
      const durationMs = optionalNonNegativeMs(input.durationMs, "durationMs");
      const status = requireTraceStatus(input.status, "status");
      const outcomeSpec =
        input.outcome === undefined
          ? {
              outcomeStatus: "pending" as const,
              outcomeScore: null,
              outcomeReason: null,
            }
          : normalizeOutcomeFields(
              input.outcome.status,
              input.outcome.score,
              input.outcome.reason
            );
      const outcomeUpdatedAt =
        input.outcome?.updatedAt === undefined ||
        input.outcome.updatedAt === null
          ? outcomeSpec.outcomeStatus === "pending"
            ? null
            : now()
          : parseTimestamp(input.outcome.updatedAt, "outcome.updatedAt");
      const inputTokens = nonNegativeInt(input.inputTokens, "inputTokens");
      const outputTokens = nonNegativeInt(input.outputTokens, "outputTokens");
      const errorCode = optionalDurableText(input.errorCode, 96);
      const rawSpans = input.spans ?? [];
      const keptSpans = rawSpans.slice(0, DURABLE_MAX_SPANS_PER_TRACE);
      const droppedSpans =
        nonNegativeInt(input.droppedSpans, "droppedSpans") +
        Math.max(0, rawSpans.length - keptSpans.length);
      const attributes = sanitizeDurableAttributes(input.attributes);
      const seenSpanIds = new Set<string>();
      const normalizedSpans = keptSpans.map((span, index) => {
        const spanId = requireDurableText(span.spanId, "span.spanId", 128);
        if (seenSpanIds.has(spanId)) {
          throw new InvalidRepositoryInputError(
            `duplicate spanId in trace: ${spanId}`
          );
        }
        seenSpanIds.add(spanId);
        const parentSpanId = optionalDurableText(span.parentSpanId, 128);
        if (parentSpanId === spanId) {
          throw new InvalidRepositoryInputError(
            "span.parentSpanId must differ from span.spanId"
          );
        }
        const startOffsetMs = optionalNonNegativeMs(
          span.startOffsetMs,
          "span.startOffsetMs"
        );
        return {
          traceId,
          spanId,
          spanOrder: index,
          parentSpanId,
          kind: requireSpanKind(span.kind),
          name: requireDurableText(span.name, "span.name", 96),
          startOffsetMs: startOffsetMs as number,
          durationMs: optionalNonNegativeMs(span.durationMs, "span.durationMs"),
          status: requireTraceStatus(span.status, "span.status"),
          inputTokens: nonNegativeInt(span.inputTokens, "span.inputTokens"),
          outputTokens: nonNegativeInt(span.outputTokens, "span.outputTokens"),
          errorCode: optionalDurableText(span.errorCode, 96),
          attributes: sanitizeDurableAttributes(span.attributes),
        };
      });

      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          const [saved] = await tx
            .insert(agentChatTraces)
            .values({
              traceId,
              sessionId,
              parentTraceId,
              name,
              requestId,
              model,
              promptVersion,
              toolsetVersion,
              variant,
              startedAt,
              durationMs,
              status,
              outcomeStatus: outcomeSpec.outcomeStatus,
              outcomeScore: outcomeSpec.outcomeScore,
              outcomeReason: outcomeSpec.outcomeReason,
              outcomeUpdatedAt,
              inputTokens,
              outputTokens,
              errorCode,
              droppedSpans,
              attributes,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .onConflictDoUpdate({
              target: agentChatTraces.traceId,
              set: {
                sessionId,
                parentTraceId,
                name,
                requestId,
                model,
                promptVersion,
                toolsetVersion,
                variant,
                startedAt,
                durationMs,
                status,
                outcomeStatus: outcomeSpec.outcomeStatus,
                outcomeScore: outcomeSpec.outcomeScore,
                outcomeReason: outcomeSpec.outcomeReason,
                outcomeUpdatedAt,
                inputTokens,
                outputTokens,
                errorCode,
                droppedSpans,
                attributes,
                updatedAt: timestamp,
              },
            })
            .returning();
          const savedTrace = saved as AgentChatTraceRow;

          await tx
            .delete(agentChatSpans)
            .where(eq(agentChatSpans.traceId, traceId));
          if (normalizedSpans.length > 0) {
            await tx.insert(agentChatSpans).values(normalizedSpans);
          }

          await syncEvalDatasetForTrace(tx, savedTrace, timestamp, generateId);
          return mapTraceRow(savedTrace, normalizedSpans.map(mapSpanRow));
        });
      } catch (error) {
        return mapDbError(error, "upsertTrace");
      }
    },

    getTrace: async (rawTraceId) => {
      const traceId = requireDurableText(rawTraceId, "traceId", 128);
      try {
        const [trace] = await database
          .select()
          .from(agentChatTraces)
          .where(eq(agentChatTraces.traceId, traceId))
          .limit(1);
        if (trace === undefined) return null;
        const spans = await loadSpansByTraceIds(database, [traceId]);
        return mapTraceRow(trace, spans.get(traceId) ?? []);
      } catch (error) {
        return mapDbError(error, "getTrace");
      }
    },

    listTraces: async (filters = {}) => {
      const limit = boundedPositiveInt(
        filters.limit,
        DURABLE_LIST_LIMIT_DEFAULT,
        1,
        DURABLE_LIST_LIMIT_MAX,
        "limit"
      );
      const conditions: SQL[] = [];
      if (filters.sessionId !== undefined) {
        conditions.push(
          eq(
            agentChatTraces.sessionId,
            requireDurableText(filters.sessionId, "sessionId", 96)
          )
        );
      }
      if (filters.variant !== undefined) {
        conditions.push(
          eq(
            agentChatTraces.variant,
            requireDurableText(filters.variant, "variant", 96)
          )
        );
      }
      if (filters.outcomeStatus !== undefined) {
        conditions.push(
          eq(
            agentChatTraces.outcomeStatus,
            requireOutcomeStatus(filters.outcomeStatus)
          )
        );
      }
      try {
        const query = database.select().from(agentChatTraces);
        const rows = await (conditions.length > 0
          ? query.where(andWhere(...conditions))
          : query
        )
          .orderBy(
            desc(agentChatTraces.startedAt),
            desc(agentChatTraces.traceId)
          )
          .limit(limit);
        const spansByTrace = await loadSpansByTraceIds(
          database,
          rows.map((row) => row.traceId)
        );
        return rows.map((row) =>
          mapTraceRow(row, spansByTrace.get(row.traceId) ?? [])
        );
      } catch (error) {
        return mapDbError(error, "listTraces");
      }
    },

    recordOutcome: async (input) => {
      const traceId = requireDurableText(input.traceId, "traceId", 128);
      const outcome = normalizeOutcomeFields(
        input.status,
        input.score,
        input.reason
      );
      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          // Canonical lock order: agent_chat_traces -> agent_outcome_watchers -> outbox_events.
          const [lockedTrace] = await tx
            .select()
            .from(agentChatTraces)
            .where(eq(agentChatTraces.traceId, traceId))
            .for("update");
          if (lockedTrace === undefined) return null;

          const [updatedTrace] = await tx
            .update(agentChatTraces)
            .set({
              outcomeStatus: outcome.outcomeStatus,
              outcomeScore: outcome.outcomeScore,
              outcomeReason: outcome.outcomeReason,
              outcomeUpdatedAt: timestamp,
              updatedAt: timestamp,
            })
            .where(eq(agentChatTraces.traceId, traceId))
            .returning();
          const savedTrace = updatedTrace as AgentChatTraceRow;

          const openWatchers = await tx
            .select()
            .from(agentOutcomeWatchers)
            .where(
              andWhere(
                eq(agentOutcomeWatchers.traceId, traceId),
                eq(agentOutcomeWatchers.status, "open")
              )
            )
            .orderBy(asc(agentOutcomeWatchers.watcherId))
            .for("update");

          if (openWatchers.length > 0) {
            const outboxIds = openWatchers
              .map((watcher) => watcher.outboxEventId)
              .sort();
            for (const watcher of openWatchers) {
              const settledScore = outcome.outcomeScore ?? watcher.absentScore;
              await tx
                .update(agentOutcomeWatchers)
                .set({
                  status:
                    outcome.outcomeStatus === "expired"
                      ? "expired"
                      : "resolved",
                  resolvedAt: timestamp,
                  finalScore: settledScore,
                  reason: outcome.outcomeReason ?? "manual_outcome",
                  updatedAt: timestamp,
                })
                .where(eq(agentOutcomeWatchers.watcherId, watcher.watcherId));
            }
            await tx
              .update(outboxEvents)
              .set({
                publishedAt: timestamp,
                leaseOwner: null,
                leaseExpiresAt: null,
              })
              .where(inArray(outboxEvents.id, outboxIds));
          }

          await syncEvalDatasetForTrace(tx, savedTrace, timestamp, generateId);
          const spansByTrace = await loadSpansByTraceIds(tx, [traceId]);
          return mapTraceRow(savedTrace, spansByTrace.get(traceId) ?? []);
        });
      } catch (error) {
        return mapDbError(error, "recordOutcome");
      }
    },

    registerWatcher: async (input) => {
      const traceId = requireDurableText(input.traceId, "traceId", 128);
      const eventType = requireDurableText(input.eventType, "eventType", 96);
      const matchKeyHash = hashWatcherMatchKey(eventType, input.matchKey);
      if (
        !Number.isInteger(input.timeoutMs) ||
        input.timeoutMs < 1 ||
        input.timeoutMs > DURABLE_WATCHER_TIMEOUT_MAX_MS
      ) {
        throw new InvalidRepositoryInputError(
          `timeoutMs must be between 1 and ${DURABLE_WATCHER_TIMEOUT_MAX_MS}`
        );
      }
      const decayHalfLifeMs =
        input.decayHalfLifeMs === undefined || input.decayHalfLifeMs === null
          ? null
          : input.decayHalfLifeMs;
      if (
        decayHalfLifeMs !== null &&
        (!Number.isFinite(decayHalfLifeMs) || decayHalfLifeMs <= 0)
      ) {
        throw new InvalidRepositoryInputError(
          "decayHalfLifeMs must be a finite positive number"
        );
      }
      const absentScore = clampDurableUnitScore(input.absentScore ?? 0);
      const reason = optionalDurableText(input.reason, 120);

      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          const expiresAt = new Date(timestamp.getTime() + input.timeoutMs);

          // Canonical lock order: agent_chat_traces -> agent_outcome_watchers -> outbox_events.
          const [trace] = await tx
            .select()
            .from(agentChatTraces)
            .where(eq(agentChatTraces.traceId, traceId))
            .for("update");
          if (trace === undefined) return null;

          const existingOpen = await tx
            .select({ watcherId: agentOutcomeWatchers.watcherId })
            .from(agentOutcomeWatchers)
            .where(
              andWhere(
                eq(agentOutcomeWatchers.traceId, traceId),
                eq(agentOutcomeWatchers.status, "open")
              )
            )
            .limit(1)
            .for("update");
          if (existingOpen.length > 0) {
            throw new DatabaseConflictError(
              `An open outcome watcher already exists for trace "${traceId}"`
            );
          }

          const watcherId = generateId();
          const outboxEventId = generateId();

          await tx.insert(outboxEvents).values({
            id: outboxEventId,
            eventType: AGENT_OUTCOME_WATCHER_EXPIRE_EVENT,
            aggregateType: AGENT_OUTCOME_WATCHER_AGGREGATE_TYPE,
            aggregateId: watcherId,
            payload: { watcherId, traceId },
            occurredAt: timestamp,
            handler: AGENT_OUTCOME_WATCHER_TIMEOUT_HANDLER,
            idempotencyKey: null,
            requestHash: null,
            availableAt: expiresAt,
            leaseOwner: null,
            leaseExpiresAt: null,
            fence: 0,
            attemptCount: 0,
          });

          const [watcher] = await tx
            .insert(agentOutcomeWatchers)
            .values({
              watcherId,
              traceId,
              eventType,
              matchKeyHash,
              registeredAt: timestamp,
              expiresAt,
              decayHalfLifeMs,
              absentScore,
              status: "open",
              resolvedAt: null,
              finalScore: null,
              reason,
              outboxEventId,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning();

          const [updatedTrace] = await tx
            .update(agentChatTraces)
            .set({
              outcomeStatus: "pending",
              outcomeScore: null,
              outcomeReason: reason,
              outcomeUpdatedAt: timestamp,
              updatedAt: timestamp,
            })
            .where(eq(agentChatTraces.traceId, traceId))
            .returning();
          await syncEvalDatasetForTrace(
            tx,
            updatedTrace as AgentChatTraceRow,
            timestamp,
            generateId
          );

          return mapWatcherRow(watcher as AgentOutcomeWatcherRow);
        });
      } catch (error) {
        return mapDbError(error, "registerWatcher");
      }
    },

    listWatchers: async (filters = {}) => {
      const limit = boundedPositiveInt(
        filters.limit,
        DURABLE_LIST_LIMIT_DEFAULT,
        1,
        DURABLE_LIST_LIMIT_MAX,
        "limit"
      );
      const conditions: SQL[] = [];
      if (filters.status !== undefined) {
        conditions.push(eq(agentOutcomeWatchers.status, filters.status));
      }
      if (filters.traceId !== undefined) {
        conditions.push(
          eq(
            agentOutcomeWatchers.traceId,
            requireDurableText(filters.traceId, "traceId", 128)
          )
        );
      }
      if (filters.eventType !== undefined) {
        conditions.push(
          eq(
            agentOutcomeWatchers.eventType,
            requireDurableText(filters.eventType, "eventType", 96)
          )
        );
      }
      try {
        const query = database.select().from(agentOutcomeWatchers);
        const rows = await (conditions.length > 0
          ? query.where(andWhere(...conditions))
          : query
        )
          .orderBy(
            desc(agentOutcomeWatchers.registeredAt),
            desc(agentOutcomeWatchers.watcherId)
          )
          .limit(limit);
        return rows.map(mapWatcherRow);
      } catch (error) {
        return mapDbError(error, "listWatchers");
      }
    },

    receiveOutcomeEvent: async (input) => {
      const eventType = requireDurableText(input.eventType, "eventType", 96);
      const matchKeyHash = hashWatcherMatchKey(eventType, input.matchKey);
      const clampedRawScore = clampDurableUnitScore(input.rawScore);
      const occurredAt =
        input.occurredAt === undefined
          ? now()
          : parseTimestamp(input.occurredAt, "occurredAt");
      const eventReason = optionalDurableText(input.reason, 120);

      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          const candidates = await tx
            .select({
              traceId: agentOutcomeWatchers.traceId,
            })
            .from(agentOutcomeWatchers)
            .where(
              andWhere(
                eq(agentOutcomeWatchers.status, "open"),
                eq(agentOutcomeWatchers.eventType, eventType),
                eq(agentOutcomeWatchers.matchKeyHash, matchKeyHash)
              )
            );
          if (candidates.length === 0) {
            return { resolved: [], expired: [] };
          }
          const sortedTraceIds = Array.from(
            new Set(candidates.map((row) => row.traceId))
          ).sort();

          // Canonical lock order: agent_chat_traces (ASC) -> agent_outcome_watchers (ASC) -> outbox_events (ASC).
          await tx
            .select({ traceId: agentChatTraces.traceId })
            .from(agentChatTraces)
            .where(inArray(agentChatTraces.traceId, sortedTraceIds))
            .orderBy(asc(agentChatTraces.traceId))
            .for("update");

          const lockedWatchers = await tx
            .select()
            .from(agentOutcomeWatchers)
            .where(
              andWhere(
                inArray(agentOutcomeWatchers.traceId, sortedTraceIds),
                eq(agentOutcomeWatchers.status, "open"),
                eq(agentOutcomeWatchers.eventType, eventType),
                eq(agentOutcomeWatchers.matchKeyHash, matchKeyHash)
              )
            )
            .orderBy(asc(agentOutcomeWatchers.watcherId))
            .for("update");
          if (lockedWatchers.length === 0) {
            return { resolved: [], expired: [] };
          }

          const outboxIds = lockedWatchers
            .map((watcher) => watcher.outboxEventId)
            .sort();
          await tx
            .update(outboxEvents)
            .set({
              publishedAt: timestamp,
              leaseOwner: null,
              leaseExpiresAt: null,
            })
            .where(inArray(outboxEvents.id, outboxIds));

          const resolved: DurableOutcomeWatcherRecord[] = [];
          const expired: DurableOutcomeWatcherRecord[] = [];

          for (const watcher of lockedWatchers) {
            const settled = await settleMatchedWatcher(tx, watcher, {
              clampedRawScore,
              occurredAt,
              eventReason,
              timestamp,
              generateId,
            });
            if (settled.overdue) {
              expired.push(settled.record);
            } else {
              resolved.push(settled.record);
            }
          }

          return { resolved, expired };
        });
      } catch (error) {
        return mapDbError(error, "receiveOutcomeEvent");
      }
    },

    drainDueWatcherTimeouts: async (input = {}) => {
      const leaseOwner = requireDurableText(
        input.leaseOwner ?? "agent-outcomes-worker",
        "leaseOwner",
        128
      );
      const limit = boundedPositiveInt(
        input.limit,
        DURABLE_DRAIN_LIMIT_DEFAULT,
        1,
        DURABLE_DRAIN_LIMIT_MAX,
        "limit"
      );
      const leaseTtlMs = boundedPositiveInt(
        input.leaseTtlMs,
        DURABLE_OUTBOX_LEASE_TTL_DEFAULT_MS,
        DURABLE_LEASE_TTL_MIN_MS,
        300_000,
        "leaseTtlMs"
      );
      const maxAttempts = boundedPositiveInt(
        input.maxAttempts,
        DURABLE_OUTBOX_MAX_ATTEMPTS_DEFAULT,
        1,
        20,
        "maxAttempts"
      );

      let claimedRows: readonly ClaimedOutboxRow[];
      try {
        // Txn A: claim due outbox rows in deterministic order with SKIP LOCKED.
        claimedRows = await withTransaction(database, async (tx) => {
          const claimTime = now();
          const leaseExpiresAt = new Date(claimTime.getTime() + leaseTtlMs);
          const result = await tx.execute(sql`
            with due as (
              select id
              from outbox_events
              where handler = ${AGENT_OUTCOME_WATCHER_TIMEOUT_HANDLER}
                and published_at is null
                and dead_at is null
                and available_at <= ${claimTime}
                and (lease_expires_at is null or lease_expires_at <= ${claimTime})
              order by available_at asc, id asc
              limit ${limit}
              for update skip locked
            )
            update outbox_events
            set lease_owner = ${leaseOwner},
                lease_expires_at = ${leaseExpiresAt},
                fence = fence + 1,
                attempt_count = attempt_count + 1
            from due
            where outbox_events.id = due.id
            returning outbox_events.id,
                      outbox_events.aggregate_id,
                      outbox_events.payload,
                      outbox_events.fence,
                      outbox_events.attempt_count
          `);
          return executeRows<ClaimedOutboxRow>(result);
        });
      } catch (error) {
        return mapDbError(error, "drainDueWatcherTimeouts.claim");
      }

      let expiredCount = 0;
      let alreadySettled = 0;
      let failed = 0;
      let leaseLost = 0;

      // Txn B: fenced per-row settlement following canonical lock order.
      try {
        for (const claimed of claimedRows) {
          const outcomeKind = await settleClaimedOutboxTimeout(
            database,
            claimed,
            { leaseOwner, maxAttempts, now, generateId }
          );
          if (outcomeKind === "expired") expiredCount += 1;
          else if (outcomeKind === "alreadySettled") alreadySettled += 1;
          else if (outcomeKind === "leaseLost") leaseLost += 1;
          else failed += 1;
        }
      } catch (error) {
        return mapDbError(error, "drainDueWatcherTimeouts.settle");
      }

      return {
        claimed: claimedRows.length,
        expired: expiredCount,
        alreadySettled,
        failed,
        leaseLost,
      };
    },

    acquireConcurrencyLease: async (input) => {
      const scopeKey = requireDurableText(input.scopeKey, "scopeKey", 160);
      const holderId = requireDurableText(input.holderId, "holderId", 128);
      const maxConcurrent = boundedPositiveInt(
        input.maxConcurrent,
        2,
        1,
        100,
        "maxConcurrent"
      );
      const leaseTtlMs = boundedPositiveInt(
        input.leaseTtlMs,
        600_000,
        DURABLE_LEASE_TTL_MIN_MS,
        DURABLE_LEASE_TTL_MAX_MS,
        "leaseTtlMs"
      );

      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          const expiresAt = new Date(timestamp.getTime() + leaseTtlMs);
          await tx.execute(sql`set local lock_timeout = '3000ms'`);
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`agent_concurrency_lease:${scopeKey}`}, ${ADVISORY_LOCK_SEED}))`
          );

          await tx
            .delete(agentConcurrencyLeases)
            .where(
              andWhere(
                eq(agentConcurrencyLeases.scopeKey, scopeKey),
                lte(agentConcurrencyLeases.expiresAt, timestamp)
              )
            );

          const activeRows = await tx
            .select({ leaseId: agentConcurrencyLeases.leaseId })
            .from(agentConcurrencyLeases)
            .where(eq(agentConcurrencyLeases.scopeKey, scopeKey));

          if (activeRows.length >= maxConcurrent) {
            return null;
          }

          const [inserted] = await tx
            .insert(agentConcurrencyLeases)
            .values({
              leaseId: generateId(),
              scopeKey,
              holderId,
              acquiredAt: timestamp,
              expiresAt,
            })
            .returning();

          return mapLeaseRow(inserted as AgentConcurrencyLeaseRow);
        });
      } catch (error) {
        return mapDbError(error, "acquireConcurrencyLease");
      }
    },

    releaseConcurrencyLease: async (rawLeaseId) => {
      const leaseId = requireDurableText(rawLeaseId, "leaseId", 128);
      try {
        const deleted = await database
          .delete(agentConcurrencyLeases)
          .where(eq(agentConcurrencyLeases.leaseId, leaseId))
          .returning({ leaseId: agentConcurrencyLeases.leaseId });
        return deleted.length > 0;
      } catch (error) {
        return mapDbError(error, "releaseConcurrencyLease");
      }
    },

    listEvalDataset: async (filters = {}) => {
      const limit = boundedPositiveInt(
        filters.limit,
        DURABLE_LIST_LIMIT_DEFAULT,
        1,
        DURABLE_LIST_LIMIT_MAX,
        "limit"
      );
      const conditions: SQL[] = [];
      if (filters.bucket !== undefined) {
        conditions.push(eq(agentEvalDatasetEntries.bucket, filters.bucket));
      }
      if (filters.agentName !== undefined) {
        conditions.push(
          eq(
            agentChatTraces.name,
            requireDurableText(filters.agentName, "agentName", 96)
          )
        );
      }
      if (filters.variant !== undefined) {
        conditions.push(
          eq(
            agentChatTraces.variant,
            requireDurableText(filters.variant, "variant", 96)
          )
        );
      }
      if (filters.promptVersion !== undefined) {
        conditions.push(
          eq(
            agentChatTraces.promptVersion,
            requireDurableText(filters.promptVersion, "promptVersion", 96)
          )
        );
      }

      try {
        const baseQuery = database
          .select({
            entry: agentEvalDatasetEntries,
            trace: agentChatTraces,
          })
          .from(agentEvalDatasetEntries)
          .innerJoin(
            agentChatTraces,
            eq(agentEvalDatasetEntries.traceId, agentChatTraces.traceId)
          );

        const joined = await (conditions.length > 0
          ? baseQuery.where(andWhere(...conditions))
          : baseQuery
        )
          .orderBy(
            desc(agentEvalDatasetEntries.updatedAt),
            desc(agentEvalDatasetEntries.id)
          )
          .limit(limit);

        const countResult = await database.execute(sql`
          select bucket, count(*)::int as total
          from agent_eval_dataset_entries
          group by bucket
        `);
        let golden = 0;
        let failure = 0;
        for (const row of executeRows<
          Readonly<{ bucket: string; total: number | string }>
        >(countResult)) {
          if (row.bucket === "golden") golden = parsePositiveCount(row.total);
          if (row.bucket === "failure") failure = parsePositiveCount(row.total);
        }

        const spansByTrace = await loadSpansByTraceIds(
          database,
          joined.map((item) => item.trace.traceId)
        );

        return {
          entries: joined.map(({ entry, trace }) => ({
            id: entry.id,
            traceId: entry.traceId,
            bucket: entry.bucket,
            curatedNote: entry.curatedNote,
            createdAt: toIso(entry.createdAt),
            updatedAt: toIso(entry.updatedAt),
            trace: mapTraceRow(trace, spansByTrace.get(trace.traceId) ?? []),
          })),
          counts: { golden, failure },
        };
      } catch (error) {
        return mapDbError(error, "listEvalDataset");
      }
    },

    annotateEvalEntry: async (input) => {
      const traceId = requireDurableText(input.traceId, "traceId", 128);
      const curatedNote = optionalDurableText(
        input.curatedNote,
        DURABLE_CURATED_NOTE_MAX_LENGTH
      );
      try {
        const timestamp = now();
        const [updated] = await database
          .update(agentEvalDatasetEntries)
          .set({ curatedNote, updatedAt: timestamp })
          .where(eq(agentEvalDatasetEntries.traceId, traceId))
          .returning();
        if (updated === undefined) return null;
        const [trace] = await database
          .select()
          .from(agentChatTraces)
          .where(eq(agentChatTraces.traceId, traceId))
          .limit(1);
        const spansByTrace = await loadSpansByTraceIds(database, [traceId]);
        const entryRow = updated as AgentEvalDatasetEntryRow;
        return {
          id: entryRow.id,
          traceId: entryRow.traceId,
          bucket: entryRow.bucket,
          curatedNote: entryRow.curatedNote,
          createdAt: toIso(entryRow.createdAt),
          updatedAt: toIso(entryRow.updatedAt),
          trace: mapTraceRow(
            trace as AgentChatTraceRow,
            spansByTrace.get(traceId) ?? []
          ),
        };
      } catch (error) {
        return mapDbError(error, "annotateEvalEntry");
      }
    },

    pruneRetention: async (input = {}) => {
      const retentionDays = boundedPositiveInt(
        input.retentionDays,
        DURABLE_RETENTION_DAYS_DEFAULT,
        1,
        3650,
        "retentionDays"
      );
      try {
        return await withTransaction(database, async (tx) => {
          const timestamp = now();
          const cutoff = new Date(
            timestamp.getTime() - retentionDays * 24 * 60 * 60 * 1000
          );

          const deletedLeases = await tx
            .delete(agentConcurrencyLeases)
            .where(lte(agentConcurrencyLeases.expiresAt, timestamp))
            .returning({ leaseId: agentConcurrencyLeases.leaseId });

          const deletedWatchers = await tx.execute(sql`
            delete from agent_outcome_watchers
            where status in ('resolved', 'expired')
              and resolved_at is not null
              and resolved_at < ${cutoff}
            returning watcher_id
          `);

          const deletedTraces = await tx.execute(sql`
            delete from agent_chat_traces as t
            where t.started_at < ${cutoff}
              and not exists (
                select 1 from agent_eval_dataset_entries as e
                where e.trace_id = t.trace_id
              )
              and not exists (
                select 1 from agent_outcome_watchers as w
                where w.trace_id = t.trace_id and w.status = 'open'
              )
            returning t.trace_id
          `);

          return {
            prunedLeases: deletedLeases.length,
            prunedWatchers: executeRows<unknown>(deletedWatchers).length,
            prunedTraces: executeRows<unknown>(deletedTraces).length,
          };
        });
      } catch (error) {
        return mapDbError(error, "pruneRetention");
      }
    },
  };
};
