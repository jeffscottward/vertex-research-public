import { outboxEvents } from "@darkfactory/db/schema";
import type { DatabaseExecutor, Transaction } from "@darkfactory/db/server";
import { and as andWhere, asc, eq, inArray, sql } from "drizzle-orm";
import {
  GENESIS_WORKFLOW_JOURNAL_HASH,
  WORKFLOW_EVENT_VERSION,
  WORKFLOW_MACHINE_ID,
  WORKFLOW_MACHINE_VERSION,
  type WorkflowJournalEntry,
  type WorkflowRun,
  type WorkflowSnapshot,
  workflowJournal,
  workflowOmpResources,
  workflowRuns,
  workflowSnapshots,
} from "../../schema/workflow.ts";
import type {
  AppendWorkflowInput,
  JsonObject,
  PersistedWorkflowEvent,
  ResolvedOptions,
  WorkflowAppendResult,
  WorkflowEffectInput,
  WorkflowProjection,
} from "../workflow-repository.ts";
import {
  hashWorkflowAppendRequest,
  hashWorkflowEffectRequest,
  hashWorkflowJournalEntryV1,
  redactBoundedObject,
  requireNonBlank,
  validateSnapshot,
} from "./codec.ts";
import {
  MAX_EFFECT_BYTES,
  WorkflowConcurrencyError,
  WorkflowPersistenceInputError,
  WorkflowProjectionIntegrityError,
  WorkflowRunNotFoundError,
} from "./errors.ts";

export const lockRun = async (
  transaction: Transaction,
  runId: string,
  ownerId: string
): Promise<WorkflowRun> => {
  await transaction.execute(sql`
    select id
    from workflow_runs
    where id = ${runId} and owner_id = ${ownerId}
    for update
  `);
  const [run] = await transaction
    .select()
    .from(workflowRuns)
    .where(
      andWhere(eq(workflowRuns.id, runId), eq(workflowRuns.ownerId, ownerId))
    )
    .limit(1);
  if (!run) throw new WorkflowRunNotFoundError();
  return run;
};

export const verifyProjection = (
  run: WorkflowRun,
  snapshot: WorkflowSnapshot,
  journal: readonly WorkflowJournalEntry[]
): WorkflowProjection => {
  if (
    run.machineId !== WORKFLOW_MACHINE_ID ||
    run.machineVersion !== WORKFLOW_MACHINE_VERSION
  ) {
    throw new WorkflowProjectionIntegrityError("unsupported machine identity");
  }
  if (journal.length !== run.headSequence) {
    throw new WorkflowProjectionIntegrityError(
      "journal length does not match run head"
    );
  }

  let previousHash = GENESIS_WORKFLOW_JOURNAL_HASH;
  for (const [index, entry] of journal.entries()) {
    const sequence = index + 1;
    if (
      entry.runId !== run.id ||
      entry.sequence !== sequence ||
      entry.previousHash !== previousHash ||
      entry.eventVersion !== WORKFLOW_EVENT_VERSION
    ) {
      throw new WorkflowProjectionIntegrityError(
        "journal sequence or link is invalid"
      );
    }
    const expectedHash = hashWorkflowJournalEntryV1({
      event: entry.event as PersistedWorkflowEvent,
      previousHash,
      sequence,
    });
    if (entry.hash !== expectedHash) {
      throw new WorkflowProjectionIntegrityError("journal hash is invalid");
    }
    previousHash = entry.hash;
  }

  if (previousHash !== run.headHash) {
    throw new WorkflowProjectionIntegrityError("run head hash is invalid");
  }
  if (
    snapshot.runId !== run.id ||
    snapshot.sequence !== run.headSequence ||
    snapshot.journalHeadHash !== run.headHash ||
    snapshot.machineId !== run.machineId ||
    snapshot.machineVersion !== run.machineVersion ||
    snapshot.state !== run.state
  ) {
    throw new WorkflowProjectionIntegrityError(
      "snapshot does not match run head"
    );
  }
  return Object.freeze({ journal: Object.freeze([...journal]), run, snapshot });
};

export const projectionOrConflict = (
  projection: WorkflowProjection | null
): WorkflowProjection => {
  if (projection === null) throw new WorkflowConcurrencyError();
  return projection;
};

export const readProjection = async (
  database: DatabaseExecutor,
  runId: string,
  ownerId: string
): Promise<WorkflowProjection | null> => {
  const [run] = await database
    .select()
    .from(workflowRuns)
    .where(
      andWhere(eq(workflowRuns.id, runId), eq(workflowRuns.ownerId, ownerId))
    )
    .limit(1);
  if (!run) return null;
  const [snapshot] = await database
    .select()
    .from(workflowSnapshots)
    .where(eq(workflowSnapshots.runId, runId))
    .limit(1);
  if (!snapshot) {
    throw new WorkflowProjectionIntegrityError("snapshot is missing");
  }
  const journal = await database
    .select()
    .from(workflowJournal)
    .where(eq(workflowJournal.runId, runId))
    .orderBy(asc(workflowJournal.sequence));
  return verifyProjection(run, snapshot, journal);
};

export const readProjections = async (
  database: DatabaseExecutor,
  ownerId: string,
  runIds: readonly string[]
): Promise<readonly WorkflowProjection[]> => {
  const runs = await database
    .select()
    .from(workflowRuns)
    .where(
      andWhere(
        eq(workflowRuns.ownerId, ownerId),
        inArray(workflowRuns.id, runIds)
      )
    );
  if (runs.length === 0) return Object.freeze([]);
  const ownedRunIds = runs.map(({ id }) => id);
  const snapshots = await database
    .select()
    .from(workflowSnapshots)
    .where(inArray(workflowSnapshots.runId, ownedRunIds));
  const journal = await database
    .select()
    .from(workflowJournal)
    .where(inArray(workflowJournal.runId, ownedRunIds))
    .orderBy(asc(workflowJournal.runId), asc(workflowJournal.sequence));
  const runsById = new Map(runs.map((run) => [run.id, run]));
  const snapshotsByRunId = new Map(
    snapshots.map((snapshot) => [snapshot.runId, snapshot])
  );
  const journalByRunId = new Map<string, WorkflowJournalEntry[]>();
  for (const entry of journal) {
    const entries = journalByRunId.get(entry.runId);
    if (entries === undefined) {
      journalByRunId.set(entry.runId, [entry]);
    } else entries.push(entry);
  }
  const projections: WorkflowProjection[] = [];
  for (const runId of runIds) {
    const run = runsById.get(runId);
    if (run === undefined) continue;
    const snapshot = snapshotsByRunId.get(runId);
    if (snapshot === undefined) {
      throw new WorkflowProjectionIntegrityError("snapshot is missing");
    }
    projections.push(
      verifyProjection(run, snapshot, journalByRunId.get(runId) ?? [])
    );
  }
  return Object.freeze(projections);
};

export const insertEffects = async (
  transaction: Transaction,
  runId: string,
  effects: readonly WorkflowEffectInput[],
  options: ResolvedOptions,
  occurredAt: Date
): Promise<void> => {
  for (const effect of effects) {
    requireNonBlank(effect.handler, "effect.handler");
    requireNonBlank(effect.idempotencyKey, "effect.idempotencyKey");
    requireNonBlank(effect.eventType, "effect.eventType");
    if (effect.availableAt !== undefined) {
      if (!(effect.availableAt instanceof Date)) {
        throw new WorkflowPersistenceInputError(
          "effect.availableAt must be a valid date"
        );
      }
      if (!Number.isFinite(effect.availableAt.getTime())) {
        throw new WorkflowPersistenceInputError(
          "effect.availableAt must be a valid date"
        );
      }
    }
    const payload = redactBoundedObject(
      effect.payload,
      MAX_EFFECT_BYTES,
      "effect.payload"
    );
    const requestHash = hashWorkflowEffectRequest({
      availableAt: effect.availableAt?.toISOString() ?? null,
      eventType: effect.eventType,
      handler: effect.handler,
      idempotencyKey: effect.idempotencyKey,
      payload: effect.payload,
      runId,
    });
    const [persisted] = await transaction
      .insert(outboxEvents)
      .values({
        aggregateId: runId,
        aggregateType: "workflow_run",
        attemptCount: 0,
        availableAt: effect.availableAt ?? occurredAt,
        eventType: effect.eventType,
        fence: 0,
        handler: effect.handler,
        id: effect.id ?? options.generateId(),
        idempotencyKey: effect.idempotencyKey,
        occurredAt,
        payload,
        requestHash,
      })
      .onConflictDoUpdate({
        set: { requestHash },
        setWhere: eq(outboxEvents.requestHash, requestHash),
        target: [outboxEvents.handler, outboxEvents.idempotencyKey],
        targetWhere: sql`${outboxEvents.idempotencyKey} is not null`,
      })
      .returning({ id: outboxEvents.id });
    if (!persisted) throw new WorkflowConcurrencyError();
  }
};

export const fenceCancelledRunEffects = async (
  transaction: Transaction,
  runId: string,
  timestamp: Date
): Promise<void> => {
  await transaction
    .update(outboxEvents)
    .set({
      deadAt: timestamp,
      fence: sql`${outboxEvents.fence} + 1`,
      lastError: "workflow run cancelled",
      leaseExpiresAt: null,
      leaseOwner: null,
    })
    .where(
      andWhere(
        eq(outboxEvents.aggregateType, "workflow_run"),
        eq(outboxEvents.aggregateId, runId),
        sql`${outboxEvents.publishedAt} is null`,
        sql`${outboxEvents.deadAt} is null`
      )
    );
};

export const requestRetainedResourceCleanup = async (
  transaction: Transaction,
  runId: string,
  timestamp: Date
): Promise<void> => {
  await transaction
    .update(workflowOmpResources)
    .set({
      cleanupRequestedAt: timestamp,
      leaseExpiresAt: null,
      leaseOwner: null,
      updatedAt: timestamp,
    })
    .where(
      andWhere(
        eq(workflowOmpResources.runId, runId),
        sql`${workflowOmpResources.deadAt} is null`
      )
    );
};

export const appendLocked = async (
  transaction: Transaction,
  run: WorkflowRun,
  input: AppendWorkflowInput,
  event: JsonObject,
  options: ResolvedOptions
): Promise<WorkflowAppendResult> => {
  const requestHash = hashWorkflowAppendRequest(input, event);
  const [existing] = await transaction
    .select()
    .from(workflowJournal)
    .where(eq(workflowJournal.eventId, input.event.eventId))
    .limit(1);
  if (existing) {
    if (
      existing.runId !== input.runId ||
      existing.requestHash !== requestHash
    ) {
      throw new WorkflowConcurrencyError();
    }
    return Object.freeze({
      duplicate: true,
      projection: projectionOrConflict(
        await readProjection(transaction, input.runId, input.ownerId)
      ),
    });
  }

  if (
    run.headSequence !== input.expectedSequence ||
    run.headHash !== input.expectedHeadHash
  ) {
    throw new WorkflowConcurrencyError();
  }
  const sequence = input.expectedSequence + 1;
  const hash = hashWorkflowJournalEntryV1({
    event: event as PersistedWorkflowEvent,
    previousHash: input.expectedHeadHash,
    sequence,
  });
  const context = validateSnapshot(input.snapshot, sequence, hash);
  const timestamp = options.now();

  await transaction.insert(workflowJournal).values({
    event,
    eventId: input.event.eventId,
    eventType: input.event.type,
    eventVersion: WORKFLOW_EVENT_VERSION,
    hash,
    occurredAt: new Date(input.event.occurredAt),
    previousHash: input.expectedHeadHash,
    requestHash,
    runId: input.runId,
    sequence,
  });
  const [snapshot] = await transaction
    .update(workflowSnapshots)
    .set({
      context,
      effectHash: input.snapshot.effectHash ?? null,
      effectScope: input.snapshot.effectScope ?? null,
      journalHeadHash: hash,
      sequence,
      state: input.snapshot.state,
      updatedAt: timestamp,
    })
    .where(
      andWhere(
        eq(workflowSnapshots.runId, input.runId),
        eq(workflowSnapshots.sequence, input.expectedSequence),
        eq(workflowSnapshots.journalHeadHash, input.expectedHeadHash)
      )
    )
    .returning();
  if (!snapshot) throw new WorkflowConcurrencyError();
  const [updatedRun] = await transaction
    .update(workflowRuns)
    .set({
      headHash: hash,
      headSequence: sequence,
      state: input.snapshot.state,
      updatedAt: timestamp,
    })
    .where(
      andWhere(
        eq(workflowRuns.id, input.runId),
        eq(workflowRuns.ownerId, input.ownerId),
        eq(workflowRuns.headSequence, input.expectedSequence),
        eq(workflowRuns.headHash, input.expectedHeadHash)
      )
    )
    .returning();
  if (!updatedRun) throw new WorkflowConcurrencyError();
  await insertEffects(
    transaction,
    input.runId,
    input.effects ?? [],
    options,
    timestamp
  );
  if (
    input.snapshot.state === "completed" ||
    input.snapshot.state === "cancelled"
  ) {
    await requestRetainedResourceCleanup(transaction, input.runId, timestamp);
  }
  if (input.snapshot.state === "cancelled") {
    await fenceCancelledRunEffects(transaction, input.runId, timestamp);
  }
  return Object.freeze({
    duplicate: false,
    projection: projectionOrConflict(
      await readProjection(transaction, input.runId, input.ownerId)
    ),
  });
};
