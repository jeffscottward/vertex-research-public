import { createHash } from "node:crypto";
import { type DatabaseExecutor, withTransaction } from "@darkfactory/db/server";
import { and as andWhere, eq, sql } from "drizzle-orm";
import {
  GENESIS_WORKFLOW_JOURNAL_HASH,
  WORKFLOW_EVENT_VERSION,
  WORKFLOW_MACHINE_ID,
  WORKFLOW_MACHINE_VERSION,
  workflowApprovals,
  workflowEvidence,
  workflowJournal,
  workflowMessages,
  workflowRuns,
  workflowSnapshots,
} from "../../schema/workflow.ts";
import { required } from "../required.ts";
import type {
  AddWorkflowEvidenceInput,
  AddWorkflowMessageAndAppendInput,
  AppendWorkflowInput,
  CreateWorkflowApprovalInput,
  CreateWorkflowRunInput,
  DecideWorkflowApprovalAndAppendInput,
  PersistedWorkflowEvent,
  QueryRows,
  ResolvedOptions,
  WorkflowAppendResult,
  WorkflowProjection,
  WorkflowRepository,
} from "../workflow-repository.ts";
import {
  boundedInteger,
  byteLength,
  canonicalWorkflowJson,
  databaseNonNegativeInteger,
  hashWorkflowEvidenceRequest,
  hashWorkflowJournalEntryV1,
  redactBoundedObject,
  redactText,
  requireHash,
  requireNonBlank,
  validateEvent,
  validateSnapshot,
} from "./codec.ts";
import {
  IDEMPOTENCY_KEY_PATTERN,
  MAX_ACTIVE_WORKFLOW_RUNS_GLOBAL,
  MAX_ACTIVE_WORKFLOW_RUNS_PER_OWNER,
  MAX_ERROR_BYTES,
  MAX_EVIDENCE_BYTES,
  MAX_IDEMPOTENCY_KEY_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_SUMMARY_BYTES,
  MAX_WORKFLOW_MESSAGES_PER_RUN,
  MAX_WORKFLOW_RUN_SUBMISSIONS_PER_OWNER,
  StaleWorkflowApprovalError,
  WORKFLOW_CAPACITY_GLOBAL_LOCK_CLASS,
  WORKFLOW_CAPACITY_OWNER_LOCK_CLASS,
  WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS,
  WorkflowConcurrencyError,
  WorkflowMessageCapacityError,
  WorkflowPersistenceInputError,
  WorkflowProjectionIntegrityError,
  WorkflowRunCapacityError,
  WorkflowRunSubmissionRateError,
  WorkflowRunTerminalError,
} from "./errors.ts";
import {
  appendLocked,
  insertEffects,
  lockRun,
  projectionOrConflict,
  readProjection,
} from "./projection.ts";

export const createWorkflowRunMethods = (
  database: DatabaseExecutor,
  options: ResolvedOptions
): Pick<
  WorkflowRepository,
  | "createRun"
  | "append"
  | "decideApprovalAndAppend"
  | "createApproval"
  | "addEvidence"
  | "addMessageAndAppend"
> => ({
  addEvidence: async (input: AddWorkflowEvidenceInput) => {
    requireNonBlank(input.kind, "kind");
    const evidenceIdentity = hashWorkflowEvidenceRequest(input);
    const summary = redactText(
      evidenceIdentity.normalizedRawSummary,
      MAX_SUMMARY_BYTES,
      "summary"
    );
    const data = redactBoundedObject(input.data, MAX_EVIDENCE_BYTES, "data");
    return await withTransaction(database, async (transaction) => {
      await lockRun(transaction, input.runId, input.ownerId);
      const [evidence] = await transaction
        .insert(workflowEvidence)
        .values({
          createdAt: options.now(),
          data,
          id: input.id ?? options.generateId(),
          kind: evidenceIdentity.kind,
          requestHash: evidenceIdentity.requestHash,
          runId: input.runId,
          summary,
        })
        .returning();
      return required(evidence, "workflow evidence row");
    });
  },
  addMessageAndAppend: async (input: AddWorkflowMessageAndAppendInput) => {
    requireNonBlank(input.id, "id");
    const normalizedRawBody = input.content.trim();
    const requestHash = createHash("sha256")
      .update(
        canonicalWorkflowJson({
          authorId: input.authorId,
          body: normalizedRawBody,
          ownerId: input.ownerId,
          runId: input.runId,
        })
      )
      .digest("hex");
    const content = redactText(normalizedRawBody, MAX_MESSAGE_BYTES, "content");
    requireNonBlank(input.idempotencyKey, "idempotencyKey");
    if (
      byteLength(input.idempotencyKey) > MAX_IDEMPOTENCY_KEY_BYTES ||
      !IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey)
    ) {
      throw new WorkflowPersistenceInputError("idempotencyKey is invalid");
    }
    const event = validateEvent(input.event);
    if (
      input.event.type !== "OPERATOR_MESSAGE_ADDED" ||
      input.event["messageId"] !== input.id
    ) {
      throw new WorkflowPersistenceInputError(
        "operator message event must identify the persisted message"
      );
    }
    if (input.append !== null) {
      if (
        input.append.runId !== input.runId ||
        input.append.ownerId !== input.ownerId ||
        canonicalWorkflowJson(input.append.event) !==
          canonicalWorkflowJson(event)
      ) {
        throw new WorkflowPersistenceInputError(
          "operator message append must identify the same event and owned run"
        );
      }
      requireHash(input.append.expectedHeadHash, "append.expectedHeadHash");
      boundedInteger(
        input.append.expectedSequence,
        1,
        Number.MAX_SAFE_INTEGER - 1,
        "append.expectedSequence"
      );
    }

    return await withTransaction(database, async (transaction) => {
      const run = await lockRun(transaction, input.runId, input.ownerId);
      const [existing] = await transaction
        .select()
        .from(workflowMessages)
        .where(
          andWhere(
            eq(workflowMessages.runId, input.runId),
            eq(workflowMessages.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      if (existing) {
        if (
          existing.id !== input.id ||
          existing.requestHash !== requestHash ||
          existing.authorId !== input.authorId ||
          existing.content !== content
        ) {
          throw new WorkflowConcurrencyError();
        }
        const [journalEntry] = await transaction
          .select()
          .from(workflowJournal)
          .where(eq(workflowJournal.eventId, input.event.eventId))
          .limit(1);
        if (
          !journalEntry ||
          journalEntry.runId !== input.runId ||
          journalEntry.eventType !== "OPERATOR_MESSAGE_ADDED" ||
          journalEntry.event["messageId"] !== existing.id
        ) {
          throw new WorkflowConcurrencyError();
        }
        return Object.freeze({
          duplicate: true,
          message: existing,
          projection: projectionOrConflict(
            await readProjection(transaction, input.runId, input.ownerId)
          ),
        });
      }

      if (run.state === "completed" || run.state === "cancelled") {
        throw new WorkflowRunTerminalError(run.state);
      }
      const [snapshot] = await transaction
        .select()
        .from(workflowSnapshots)
        .where(eq(workflowSnapshots.runId, input.runId))
        .limit(1);
      const messageCount = snapshot?.context["messageCount"];
      if (
        snapshot === undefined ||
        !Number.isSafeInteger(messageCount) ||
        (messageCount as number) < 0
      ) {
        throw new WorkflowProjectionIntegrityError(
          "snapshot message count is invalid"
        );
      }
      if ((messageCount as number) >= MAX_WORKFLOW_MESSAGES_PER_RUN) {
        throw new WorkflowMessageCapacityError();
      }
      if (input.append === null) throw new WorkflowConcurrencyError();
      const expectedContext = {
        ...snapshot.context,
        messageCount: (messageCount as number) + 1,
      };
      if (
        input.append.snapshot.state !== run.state ||
        canonicalWorkflowJson(input.append.snapshot.context) !==
          canonicalWorkflowJson(expectedContext) ||
        (input.append.snapshot.effectHash ?? null) !== snapshot.effectHash ||
        (input.append.snapshot.effectScope ?? null) !== snapshot.effectScope ||
        (input.append.effects?.length ?? 0) !== 0
      ) {
        throw new WorkflowConcurrencyError();
      }
      const appended = await appendLocked(
        transaction,
        run,
        input.append,
        event,
        options
      );
      if (appended.duplicate) throw new WorkflowConcurrencyError();
      const [message] = await transaction
        .insert(workflowMessages)
        .values({
          authorId: input.authorId,
          content,
          createdAt: options.now(),
          id: input.id,
          idempotencyKey: input.idempotencyKey,
          requestHash,
          runId: input.runId,
        })
        .returning();
      if (!message) throw new WorkflowConcurrencyError();
      let projection = appended.projection;
      // OPERATOR_MESSAGE_ADDED leaves pendingEffect unchanged, so keep any pending
      // awaitingApproval row bound to the new journal head sequence and hash
      // (TLA+ WorkflowOutboxApproval :: ApprovalBindingValid).
      if (run.state === "awaitingApproval") {
        await transaction
          .update(workflowApprovals)
          .set({
            journalHeadHash: appended.projection.run.headHash,
            snapshotSequence: appended.projection.run.headSequence,
          })
          .where(
            andWhere(
              eq(workflowApprovals.runId, input.runId),
              eq(workflowApprovals.status, "pending")
            )
          );
        projection = projectionOrConflict(
          await readProjection(transaction, input.runId, input.ownerId)
        );
      }
      return Object.freeze({
        duplicate: false,
        message,
        projection,
      });
    });
  },
  append: async (input: AppendWorkflowInput): Promise<WorkflowAppendResult> => {
    requireNonBlank(input.runId, "runId");
    requireNonBlank(input.ownerId, "ownerId");
    requireHash(input.expectedHeadHash, "expectedHeadHash");
    boundedInteger(
      input.expectedSequence,
      1,
      Number.MAX_SAFE_INTEGER - 1,
      "expectedSequence"
    );
    const event = validateEvent(input.event);

    return await withTransaction(database, async (transaction) => {
      const run = await lockRun(transaction, input.runId, input.ownerId);
      return appendLocked(transaction, run, input, event, options);
    });
  },
  createApproval: async (input: CreateWorkflowApprovalInput) => {
    requireNonBlank(input.effectScope, "effectScope");
    requireHash(input.journalHeadHash, "journalHeadHash");
    requireHash(input.effectHash, "effectHash");
    return await withTransaction(database, async (transaction) => {
      const run = await lockRun(transaction, input.runId, input.ownerId);
      const [snapshot] = await transaction
        .select()
        .from(workflowSnapshots)
        .where(eq(workflowSnapshots.runId, input.runId))
        .limit(1);
      if (
        !snapshot ||
        input.machineId !== WORKFLOW_MACHINE_ID ||
        input.machineVersion !== WORKFLOW_MACHINE_VERSION ||
        input.eventVersion !== WORKFLOW_EVENT_VERSION ||
        input.snapshotSequence !== run.headSequence ||
        input.journalHeadHash !== run.headHash ||
        snapshot.sequence !== input.snapshotSequence ||
        snapshot.journalHeadHash !== input.journalHeadHash ||
        snapshot.effectHash !== input.effectHash ||
        snapshot.effectScope !== input.effectScope
      ) {
        throw new StaleWorkflowApprovalError();
      }
      const [approval] = await transaction
        .insert(workflowApprovals)
        .values({
          createdAt: options.now(),
          effectHash: input.effectHash,
          effectScope: input.effectScope,
          eventVersion: WORKFLOW_EVENT_VERSION,
          id: input.id ?? options.generateId(),
          journalHeadHash: input.journalHeadHash,
          machineId: WORKFLOW_MACHINE_ID,
          machineVersion: WORKFLOW_MACHINE_VERSION,
          runId: input.runId,
          snapshotSequence: input.snapshotSequence,
          status: "pending",
        })
        .returning();
      return required(approval, "workflow approval row");
    });
  },
  createRun: async (
    input: CreateWorkflowRunInput
  ): Promise<WorkflowProjection> => {
    requireNonBlank(input.ownerId, "ownerId");
    const event = validateEvent(input.event);
    const sequence = 1;
    const hash = hashWorkflowJournalEntryV1({
      event: event as PersistedWorkflowEvent,
      previousHash: GENESIS_WORKFLOW_JOURNAL_HASH,
      sequence,
    });
    const context = validateSnapshot(input.snapshot, sequence, hash);
    const runId = input.id ?? options.generateId();
    const occurredAt = new Date(input.event.occurredAt);
    const timestamp = options.now();

    return await withTransaction(database, async (transaction) => {
      const globalCapacityLock = WORKFLOW_CAPACITY_GLOBAL_LOCK_CLASS;
      const ownerCapacityLock = WORKFLOW_CAPACITY_OWNER_LOCK_CLASS;
      await transaction.execute(
        sql`select pg_advisory_xact_lock(${globalCapacityLock}, 0)`
      );
      await transaction.execute(
        sql`select pg_advisory_xact_lock(${ownerCapacityLock}, hashtext(${input.ownerId}))`
      );
      const replayResult = await transaction.execute(sql`
          select ${workflowRuns.ownerId} as owner_id
          from ${workflowRuns}
          where ${workflowRuns.id} = ${runId}
          limit 1
        `);
      const replayOwner = (
        replayResult as unknown as QueryRows<{ owner_id: string }>
      ).rows[0]?.owner_id;
      if (replayOwner === input.ownerId) {
        throw new WorkflowConcurrencyError();
      }

      const admissionResult = await transaction.execute(sql`
          select
            submissions.submission_count,
            submissions.retry_after_seconds,
            active.owner_count,
            active.global_count
          from (
            select
              count(*)::bigint as submission_count,
              greatest(
                1,
                ceil(extract(epoch from (
                  min(${workflowRuns.createdAt})
                    + make_interval(secs => ${WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS})
                    - now()
                )))
              )::bigint as retry_after_seconds
            from ${workflowRuns}
            where ${workflowRuns.ownerId} = ${input.ownerId}
              and ${workflowRuns.createdAt} >= now()
                - make_interval(secs => ${WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS})
          ) as submissions
          cross join (
            select
              count(*) filter (
                where ${workflowRuns.ownerId} = ${input.ownerId}
              )::bigint as owner_count,
              count(*)::bigint as global_count
            from ${workflowRuns}
            where ${workflowRuns.state} not in ('completed', 'cancelled')
          ) as active
        `);
      const admission = (
        admissionResult as unknown as QueryRows<{
          submission_count: unknown;
          retry_after_seconds: unknown;
          owner_count: unknown;
          global_count: unknown;
        }>
      ).rows[0];
      if (admission === undefined) {
        throw new WorkflowProjectionIntegrityError(
          "workflow run admission query returned no result"
        );
      }
      const submissionCount = databaseNonNegativeInteger(
        admission.submission_count,
        "workflow run admission query returned an invalid submission count"
      );
      if (submissionCount >= MAX_WORKFLOW_RUN_SUBMISSIONS_PER_OWNER) {
        const retryAfterSeconds = databaseNonNegativeInteger(
          admission.retry_after_seconds,
          "workflow run admission query returned invalid retry guidance"
        );
        if (retryAfterSeconds < 1) {
          throw new WorkflowProjectionIntegrityError(
            "workflow run admission query returned invalid retry guidance"
          );
        }
        throw new WorkflowRunSubmissionRateError(retryAfterSeconds);
      }

      if (
        input.snapshot.state !== "completed" &&
        input.snapshot.state !== "cancelled"
      ) {
        const ownerCount = databaseNonNegativeInteger(
          admission.owner_count,
          "workflow run capacity query returned invalid counts"
        );
        const globalCount = databaseNonNegativeInteger(
          admission.global_count,
          "workflow run capacity query returned invalid counts"
        );
        if (
          ownerCount >= MAX_ACTIVE_WORKFLOW_RUNS_PER_OWNER ||
          globalCount >= MAX_ACTIVE_WORKFLOW_RUNS_GLOBAL
        ) {
          throw new WorkflowRunCapacityError();
        }
      }
      await transaction.insert(workflowRuns).values({
        createdAt: timestamp,
        headHash: hash,
        headSequence: sequence,
        id: runId,
        machineId: WORKFLOW_MACHINE_ID,
        machineVersion: WORKFLOW_MACHINE_VERSION,
        ownerId: input.ownerId,
        state: input.snapshot.state,
        updatedAt: timestamp,
      });
      await transaction.insert(workflowJournal).values({
        event,
        eventId: input.event.eventId,
        eventType: input.event.type,
        eventVersion: WORKFLOW_EVENT_VERSION,
        hash,
        occurredAt,
        previousHash: GENESIS_WORKFLOW_JOURNAL_HASH,
        runId,
        sequence,
      });
      await transaction.insert(workflowSnapshots).values({
        context,
        effectHash: input.snapshot.effectHash ?? null,
        effectScope: input.snapshot.effectScope ?? null,
        journalHeadHash: hash,
        machineId: WORKFLOW_MACHINE_ID,
        machineVersion: WORKFLOW_MACHINE_VERSION,
        runId,
        sequence,
        state: input.snapshot.state,
        updatedAt: timestamp,
      });
      await insertEffects(
        transaction,
        runId,
        input.effects ?? [],
        options,
        timestamp
      );
      return projectionOrConflict(
        await readProjection(transaction, runId, input.ownerId)
      );
    });
  },
  decideApprovalAndAppend: async (
    input: DecideWorkflowApprovalAndAppendInput
  ): Promise<WorkflowAppendResult> => {
    const decision = input.approval;
    const append = input.append;
    requireNonBlank(decision.id, "approval.id");
    requireNonBlank(decision.runId, "approval.runId");
    requireNonBlank(decision.ownerId, "approval.ownerId");
    if (
      append.runId !== decision.runId ||
      append.ownerId !== decision.ownerId
    ) {
      throw new WorkflowPersistenceInputError(
        "approval and append must identify the same owned run"
      );
    }
    requireNonBlank(decision.decidedBy, "decidedBy");
    requireHash(append.expectedHeadHash, "expectedHeadHash");
    boundedInteger(
      append.expectedSequence,
      1,
      Number.MAX_SAFE_INTEGER - 1,
      "expectedSequence"
    );
    const normalizedRawReason =
      decision.reason === undefined || decision.reason === null
        ? null
        : decision.reason.trim();
    const reason =
      normalizedRawReason === null
        ? null
        : redactText(normalizedRawReason, MAX_ERROR_BYTES, "reason");
    const event = validateEvent(append.event);
    const decisionRequestHash = createHash("sha256")
      .update(
        canonicalWorkflowJson({
          approvalId: decision.id,
          decidedBy: decision.decidedBy,
          decision: decision.decision,
          event,
          ownerId: decision.ownerId,
          reason: normalizedRawReason,
          runId: decision.runId,
        })
      )
      .digest("hex");

    return await withTransaction(database, async (transaction) => {
      const run = await lockRun(transaction, decision.runId, decision.ownerId);
      const [approval] = await transaction
        .select()
        .from(workflowApprovals)
        .where(
          andWhere(
            eq(workflowApprovals.id, decision.id),
            eq(workflowApprovals.runId, decision.runId)
          )
        )
        .limit(1);
      const [existing] = await transaction
        .select()
        .from(workflowJournal)
        .where(eq(workflowJournal.eventId, append.event.eventId))
        .limit(1);
      if (
        approval?.status === decision.decision &&
        approval.decidedBy === decision.decidedBy &&
        approval.decisionRequestHash === decisionRequestHash &&
        existing?.runId === append.runId &&
        canonicalWorkflowJson(existing.event) === canonicalWorkflowJson(event)
      ) {
        return Object.freeze({
          duplicate: true,
          projection: projectionOrConflict(
            await readProjection(transaction, append.runId, append.ownerId)
          ),
        });
      }
      const [snapshot] = await transaction
        .select()
        .from(workflowSnapshots)
        .where(eq(workflowSnapshots.runId, decision.runId))
        .limit(1);
      if (
        approval?.status !== "pending" ||
        !snapshot ||
        approval.snapshotSequence !== run.headSequence ||
        approval.journalHeadHash !== run.headHash ||
        snapshot.sequence !== approval.snapshotSequence ||
        snapshot.journalHeadHash !== approval.journalHeadHash ||
        snapshot.effectHash !== approval.effectHash ||
        snapshot.effectScope !== approval.effectScope
      ) {
        throw new StaleWorkflowApprovalError();
      }
      const [decided] = await transaction
        .update(workflowApprovals)
        .set({
          decidedAt: options.now(),
          decidedBy: decision.decidedBy,
          decisionReason: reason,
          decisionRequestHash,
          status: decision.decision,
        })
        .where(
          andWhere(
            eq(workflowApprovals.id, decision.id),
            eq(workflowApprovals.status, "pending")
          )
        )
        .returning();
      if (!decided) throw new StaleWorkflowApprovalError();
      return appendLocked(transaction, run, append, event, options);
    });
  },
});
