import { createHash } from "node:crypto";
import { outboxEvents } from "@darkfactory/db/schema";
import { type DatabaseExecutor, withTransaction } from "@darkfactory/db/server";
import { and as andWhere, eq, sql } from "drizzle-orm";
import {
  WORKFLOW_EVENT_VERSION,
  WORKFLOW_MACHINE_ID,
  WORKFLOW_MACHINE_VERSION,
  workflowApprovals,
  workflowEvidence,
  workflowOmpResources,
} from "../../schema/workflow.ts";
import type {
  ClaimDueWorkflowEffectsInput,
  FailWorkflowEffectInput,
  FinalizeWorkflowEffectInput,
  HeartbeatWorkflowEffectInput,
  QueryRows,
  ResolvedOptions,
  WorkflowEffectFinalizationResult,
  WorkflowRepository,
} from "../workflow-repository.ts";
import {
  boundedInteger,
  canonicalWorkflowJson,
  hashWorkflowAppendRequest,
  hashWorkflowEvidenceRequest,
  mapOutboxRow,
  redactText,
  requireHash,
  requireNonBlank,
  requireSafeBoundedObject,
  validateEvent,
  validateLease,
} from "./codec.ts";
import {
  DEFAULT_CLAIM_LIMIT,
  MAX_CLAIM_LIMIT,
  MAX_ERROR_BYTES,
  MAX_EVIDENCE_BYTES,
  MAX_SUMMARY_BYTES,
  StaleWorkflowApprovalError,
  WorkflowConcurrencyError,
  WorkflowPersistenceInputError,
} from "./errors.ts";
import {
  appendLocked,
  lockRun,
  readProjection,
  requestRetainedResourceCleanup,
} from "./projection.ts";

export const createWorkflowEffectMethods = (
  database: DatabaseExecutor,
  options: ResolvedOptions
): Pick<
  WorkflowRepository,
  "claimDueEffects" | "heartbeatEffect" | "failEffect" | "finalizeEffect"
> => ({
  claimDueEffects: async (input: ClaimDueWorkflowEffectsInput) => {
    requireNonBlank(input.handler, "handler");
    requireNonBlank(input.leaseOwner, "leaseOwner");
    const limit = boundedInteger(
      input.limit ?? DEFAULT_CLAIM_LIMIT,
      1,
      MAX_CLAIM_LIMIT,
      "limit"
    );
    const leaseMilliseconds = validateLease(input.leaseMilliseconds);
    const result = await database.execute(sql`
        with settings(handler, claim_limit) as (
          values (${input.handler}::text, ${limit}::integer)
        ),
        recoverable as (
          select effect.id, terminal.event_id
          from outbox_events as effect
          cross join settings
          join lateral (
            select journal.event_id
            from workflow_journal as journal
            where journal.run_id = effect.aggregate_id
              and journal.event_id in (
                'effect-' || (effect.payload ->> 'effectId') || '-succeeded',
                'effect-' || (effect.payload ->> 'effectId') || '-failed'
              )
              and exists (
                select 1
                from workflow_evidence as evidence
                where evidence.run_id = effect.aggregate_id
                  and evidence.id =
                    'evidence-' || (effect.payload ->> 'effectId') ||
                    case
                      when journal.event_id =
                        'effect-' || (effect.payload ->> 'effectId') || '-succeeded'
                      then '-succeeded'
                      else '-failed'
                    end
              )
              and (
                journal.event_id =
                  'effect-' || (effect.payload ->> 'effectId') || '-failed'
                or (effect.payload ->> 'effectKind') <> 'plan'
                or exists (
                  select 1
                  from workflow_approvals as approval
                  where approval.run_id = effect.aggregate_id
                    and approval.snapshot_sequence = journal.sequence
                )
              )
            order by journal.sequence desc
            limit 1
          ) as terminal on true
          where effect.handler = settings.handler
            and effect.aggregate_type = 'workflow_run'
            and effect.published_at is null
            and effect.dead_at is null
            and effect.available_at <= clock_timestamp()
            and (
              effect.lease_expires_at is null
              or effect.lease_expires_at <= clock_timestamp()
            )
          order by effect.available_at, effect.id
          limit (select claim_limit from settings)
          for no key update of effect skip locked
        ),
        recovered as (
          update outbox_events as effect
          set published_at = case
                when recoverable.event_id =
                  'effect-' || (effect.payload ->> 'effectId') || '-succeeded'
                then clock_timestamp()
                else null
              end,
              dead_at = case
                when recoverable.event_id =
                  'effect-' || (effect.payload ->> 'effectId') || '-failed'
                then clock_timestamp()
                else null
              end,
              lease_owner = null,
              lease_expires_at = null
          from recoverable
          where effect.id = recoverable.id
          returning effect.id
        ),
        current_workflow_effects as (
          select effect.id,
            implementation_evidence.data as implementation_evidence_data,
            snapshot.context ->> 'changeHash' as implementation_change_hash
          from outbox_events as effect
          join workflow_runs as workflow_run
            on workflow_run.id = effect.aggregate_id
          join workflow_snapshots as snapshot
            on snapshot.run_id = workflow_run.id
          left join lateral (
            select evidence.data
            from workflow_evidence as evidence
            where evidence.run_id = workflow_run.id
              and evidence.id =
                snapshot.context ->> 'implementationEvidenceId'
              and evidence.kind = 'implement.succeeded'
            limit 1
          ) as implementation_evidence
            on effect.payload ->> 'effectKind' = 'verify'
          where effect.aggregate_type = 'workflow_run'
            and workflow_run.state in ('planning', 'implementing', 'verifying')
            and (
              (workflow_run.state = 'planning' and effect.payload ->> 'effectKind' = 'plan')
              or (
                workflow_run.state = 'implementing'
                and effect.payload ->> 'effectKind' = 'implement'
              )
              or (
                workflow_run.state = 'verifying'
                and effect.payload ->> 'effectKind' = 'verify'
              )
            )
            and workflow_run.owner_id = effect.payload ->> 'ownerId'
            and snapshot.sequence = workflow_run.head_sequence
            and snapshot.journal_head_hash = workflow_run.head_hash
            and snapshot.state = workflow_run.state
            and snapshot.context ->> 'ownerId' = workflow_run.owner_id
            and snapshot.effect_hash is not null
            and snapshot.effect_scope is not null
            and jsonb_typeof(snapshot.context -> 'pendingEffect') = 'object'
            and snapshot.context -> 'pendingEffect' ->> 'kind' =
              effect.payload ->> 'effectKind'
            and snapshot.context -> 'pendingEffect' -> 'scope' =
              effect.payload -> 'effectScope'
            and snapshot.context -> 'pendingEffect' -> 'payload' =
              effect.payload -> 'task'
        ),
        stale as (
          select effect.id
          from outbox_events as effect
          cross join settings
          where effect.handler = settings.handler
            and effect.aggregate_type = 'workflow_run'
            and effect.published_at is null
            and effect.dead_at is null
            and effect.available_at <= clock_timestamp()
            and (
              effect.lease_expires_at is null
              or effect.lease_expires_at <= clock_timestamp()
            )
            and not exists (
              select 1 from recovered where recovered.id = effect.id
            )
            and not exists (
              select 1
              from current_workflow_effects as current_effect
              where current_effect.id = effect.id
            )
          order by effect.available_at, effect.id
          limit (select claim_limit from settings)
          for no key update of effect skip locked
        ),
        staled as (
          update outbox_events as effect
          set dead_at = clock_timestamp(),
              last_error = 'workflow effect is no longer current',
              lease_owner = null,
              lease_expires_at = null,
              fence = effect.fence + 1
          from stale
          where effect.id = stale.id
          returning effect.id
        ),
        due as (
          select effect.id, current_effect.implementation_evidence_data,
            current_effect.implementation_change_hash
          from outbox_events as effect
          cross join settings
          join current_workflow_effects as current_effect
            on current_effect.id = effect.id
          where effect.handler = settings.handler
            and effect.aggregate_type = 'workflow_run'
            and effect.published_at is null
            and effect.dead_at is null
            and effect.available_at <= clock_timestamp()
            and (
              effect.lease_expires_at is null
              or effect.lease_expires_at <= clock_timestamp()
            )
            and not exists (
              select 1 from recovered where recovered.id = effect.id
            )
            and not exists (
              select 1 from staled where staled.id = effect.id
            )
          order by effect.available_at, effect.id
          limit (select claim_limit from settings)
          for no key update of effect skip locked
        )
        update outbox_events as claimed
        set lease_owner = ${input.leaseOwner},
            lease_expires_at = clock_timestamp() + ${leaseMilliseconds} * interval '1 millisecond',
            fence = claimed.fence + 1
        from due
        where claimed.id = due.id
        returning claimed.id, claimed.event_type, claimed.aggregate_type,
          claimed.aggregate_id,
          case
            when claimed.payload ->> 'effectKind' = 'verify'
            then jsonb_set(
              jsonb_set(
                claimed.payload,
                '{implementationEvidence}',
                coalesce(due.implementation_evidence_data, 'null'::jsonb),
                true
              ),
              '{implementationChangeHash}',
              coalesce(to_jsonb(due.implementation_change_hash), 'null'::jsonb),
              true
            )
            else claimed.payload
          end as payload,
          claimed.occurred_at, claimed.published_at, claimed.attempt_count,
          claimed.handler,
          claimed.idempotency_key, claimed.request_hash,
          claimed.available_at, claimed.lease_owner,
          claimed.lease_expires_at, claimed.fence, claimed.last_error,
          claimed.dead_at
      `);
    return (
      result as unknown as QueryRows<Parameters<typeof mapOutboxRow>[0]>
    ).rows.map(mapOutboxRow);
  },
  failEffect: async (input: FailWorkflowEffectInput) => {
    const error = redactText(input.error, MAX_ERROR_BYTES, "error");
    const result = await database.execute(sql`
        update outbox_events
        set attempt_count = attempt_count + 1,
            last_error = ${error},
            available_at = ${input.retryAt},
            lease_owner = null,
            lease_expires_at = null
        where id = ${input.id}
          and lease_owner = ${input.leaseOwner}
          and fence = ${input.fence}
          and lease_expires_at > clock_timestamp()
          and published_at is null
          and dead_at is null
        returning id
      `);
    return (result as unknown as QueryRows<{ id: string }>).rows.length === 1;
  },
  finalizeEffect: async (
    input: FinalizeWorkflowEffectInput
  ): Promise<WorkflowEffectFinalizationResult> => {
    requireNonBlank(input.id, "effect.id");
    requireNonBlank(input.leaseOwner, "effect.leaseOwner");
    requireNonBlank(input.ownerId, "ownerId");
    requireNonBlank(input.append.runId, "append.runId");
    requireHash(input.append.expectedHeadHash, "append.expectedHeadHash");
    boundedInteger(input.fence, 1, Number.MAX_SAFE_INTEGER, "effect.fence");
    boundedInteger(
      input.append.expectedSequence,
      1,
      Number.MAX_SAFE_INTEGER - 1,
      "append.expectedSequence"
    );
    requireNonBlank(input.evidence.id, "evidence.id");
    if (
      input.append.runId !== input.evidence.runId ||
      input.append.ownerId !== input.ownerId ||
      input.evidence.ownerId !== input.ownerId
    ) {
      throw new WorkflowPersistenceInputError(
        "effect finalization must identify one owned run"
      );
    }
    requireNonBlank(input.evidence.kind, "evidence.kind");
    const evidenceIdentity = hashWorkflowEvidenceRequest(input.evidence);
    const summary = redactText(
      evidenceIdentity.normalizedRawSummary,
      MAX_SUMMARY_BYTES,
      "evidence.summary"
    );
    const data = requireSafeBoundedObject(
      input.evidence.data,
      MAX_EVIDENCE_BYTES,
      "evidence.data"
    );
    const event = validateEvent(input.append.event);
    const appendRequestHash = hashWorkflowAppendRequest(input.append, event);
    const normalizedRawError =
      input.terminal === "dead" ? (input.error ?? "").trim() : null;
    const terminalError =
      normalizedRawError === null
        ? null
        : redactText(normalizedRawError, MAX_ERROR_BYTES, "error");
    const finalizationRequestHash = createHash("sha256")
      .update(
        canonicalWorkflowJson({
          appendRequestHash,
          approval: input.approval ?? null,
          effectId: input.id,
          error: normalizedRawError,
          evidenceRequestHash: evidenceIdentity.requestHash,
          fence: input.fence,
          leaseOwner: input.leaseOwner,
          ownerId: input.ownerId,
          terminal: input.terminal,
        })
      )
      .digest("hex");

    return await withTransaction(database, async (transaction) => {
      const run = await lockRun(transaction, input.append.runId, input.ownerId);
      const finalized = await transaction.execute(
        input.terminal === "completed"
          ? sql`
              update outbox_events
              set published_at = clock_timestamp(),
                  lease_owner = null,
                  lease_expires_at = null,
                  last_error = null
              where id = ${input.id}
                and aggregate_type = 'workflow_run'
                and aggregate_id = ${input.append.runId}
                and lease_owner = ${input.leaseOwner}
                and fence = ${input.fence}
                and lease_expires_at > clock_timestamp()
                and published_at is null
                and dead_at is null
              returning id
            `
          : sql`
              update outbox_events
              set attempt_count = attempt_count + 1,
                  last_error = ${terminalError},
                  dead_at = clock_timestamp(),
                  lease_owner = null,
                  lease_expires_at = null
              where id = ${input.id}
                and aggregate_type = 'workflow_run'
                and aggregate_id = ${input.append.runId}
                and lease_owner = ${input.leaseOwner}
                and fence = ${input.fence}
                and lease_expires_at > clock_timestamp()
                and published_at is null
                and dead_at is null
              returning id
            `
      );
      if (
        (finalized as unknown as QueryRows<{ id: string }>).rows.length !== 1
      ) {
        const [terminal] = await transaction
          .select({ id: outboxEvents.id })
          .from(outboxEvents)
          .where(
            andWhere(
              eq(outboxEvents.id, input.id),
              eq(outboxEvents.aggregateType, "workflow_run"),
              eq(outboxEvents.aggregateId, input.append.runId),
              input.terminal === "completed"
                ? sql`${outboxEvents.publishedAt} is not null`
                : sql`${outboxEvents.deadAt} is not null`
            )
          )
          .limit(1);
        if (!terminal) {
          return Object.freeze({ projection: null, status: "stale" });
        }
        const projection = await readProjection(
          transaction,
          input.append.runId,
          input.ownerId
        );
        if (projection === null) {
          return Object.freeze({ projection: null, status: "stale" });
        }
        const existingEvent = projection.journal.find(
          (entry) => entry.eventId === input.append.event.eventId
        );
        if (
          existingEvent === undefined ||
          existingEvent.requestHash !== appendRequestHash
        ) {
          throw new WorkflowConcurrencyError();
        }
        const [existingEvidence] = await transaction
          .select()
          .from(workflowEvidence)
          .where(
            andWhere(
              eq(workflowEvidence.id, input.evidence.id),
              eq(workflowEvidence.runId, input.evidence.runId)
            )
          )
          .limit(1);
        if (
          !existingEvidence ||
          existingEvidence.requestHash !== finalizationRequestHash
        ) {
          throw new WorkflowConcurrencyError();
        }
        if (input.approval !== undefined) {
          const approval = input.approval;
          const [existingApproval] = await transaction
            .select()
            .from(workflowApprovals)
            .where(
              andWhere(
                eq(workflowApprovals.id, approval.id),
                eq(workflowApprovals.runId, approval.runId)
              )
            )
            .limit(1);
          if (
            !existingApproval ||
            existingApproval.machineId !== approval.machineId ||
            existingApproval.machineVersion !== approval.machineVersion ||
            existingApproval.eventVersion !== approval.eventVersion ||
            existingApproval.snapshotSequence !== approval.snapshotSequence ||
            existingApproval.journalHeadHash !== approval.journalHeadHash ||
            existingApproval.effectHash !== approval.effectHash ||
            existingApproval.effectScope !== approval.effectScope
          ) {
            throw new WorkflowConcurrencyError();
          }
        }
        return Object.freeze({
          projection,
          status: "already-applied",
        });
      }
      const appended = await appendLocked(
        transaction,
        run,
        input.append,
        event,
        options
      );
      const [savedEvidence] = await transaction
        .insert(workflowEvidence)
        .values({
          createdAt: options.now(),
          data,
          id: input.evidence.id,
          kind: evidenceIdentity.kind,
          requestHash: finalizationRequestHash,
          runId: input.evidence.runId,
          summary,
        })
        .onConflictDoNothing()
        .returning({ id: workflowEvidence.id });
      if (!savedEvidence) {
        const [existingEvidence] = await transaction
          .select()
          .from(workflowEvidence)
          .where(
            andWhere(
              eq(workflowEvidence.id, input.evidence.id),
              eq(workflowEvidence.runId, input.evidence.runId)
            )
          )
          .limit(1);
        if (
          !existingEvidence ||
          existingEvidence.requestHash !== finalizationRequestHash
        ) {
          throw new WorkflowConcurrencyError();
        }
      }
      if (evidenceIdentity.kind === "implement.succeeded") {
        const timestamp = options.now();
        const [savedResource] = await transaction
          .insert(workflowOmpResources)
          .values({
            createdAt: timestamp,
            evidenceId: input.evidence.id,
            fence: 0,
            ownerId: input.ownerId,
            runId: input.append.runId,
            updatedAt: timestamp,
          })
          .onConflictDoNothing()
          .returning({ runId: workflowOmpResources.runId });
        if (!savedResource) {
          const [existingResource] = await transaction
            .select()
            .from(workflowOmpResources)
            .where(eq(workflowOmpResources.runId, input.append.runId))
            .limit(1);
          if (
            !existingResource ||
            existingResource.ownerId !== input.ownerId ||
            existingResource.evidenceId !== input.evidence.id
          ) {
            throw new WorkflowConcurrencyError();
          }
        }
      }
      if (input.terminal === "dead") {
        await requestRetainedResourceCleanup(
          transaction,
          input.append.runId,
          options.now()
        );
      }
      if (input.approval !== undefined) {
        const approval = input.approval;
        const snapshot = appended.projection.snapshot;
        if (
          approval.runId !== input.append.runId ||
          approval.ownerId !== input.ownerId ||
          approval.machineId !== WORKFLOW_MACHINE_ID ||
          approval.machineVersion !== WORKFLOW_MACHINE_VERSION ||
          approval.eventVersion !== WORKFLOW_EVENT_VERSION ||
          approval.snapshotSequence !== snapshot.sequence ||
          approval.journalHeadHash !== snapshot.journalHeadHash ||
          approval.effectHash !== snapshot.effectHash ||
          approval.effectScope !== snapshot.effectScope
        ) {
          throw new StaleWorkflowApprovalError();
        }
        const [savedApproval] = await transaction
          .insert(workflowApprovals)
          .values({
            createdAt: options.now(),
            effectHash: approval.effectHash,
            effectScope: approval.effectScope,
            eventVersion: approval.eventVersion,
            id: approval.id,
            journalHeadHash: approval.journalHeadHash,
            machineId: approval.machineId,
            machineVersion: approval.machineVersion,
            runId: approval.runId,
            snapshotSequence: approval.snapshotSequence,
            status: "pending",
          })
          .onConflictDoNothing()
          .returning({ id: workflowApprovals.id });
        if (!savedApproval) {
          const [existingApproval] = await transaction
            .select()
            .from(workflowApprovals)
            .where(
              andWhere(
                eq(workflowApprovals.id, approval.id),
                eq(workflowApprovals.runId, approval.runId)
              )
            )
            .limit(1);
          if (
            !existingApproval ||
            existingApproval.machineId !== approval.machineId ||
            existingApproval.machineVersion !== approval.machineVersion ||
            existingApproval.eventVersion !== approval.eventVersion ||
            existingApproval.snapshotSequence !== approval.snapshotSequence ||
            existingApproval.journalHeadHash !== approval.journalHeadHash ||
            existingApproval.effectHash !== approval.effectHash ||
            existingApproval.effectScope !== approval.effectScope
          ) {
            throw new WorkflowConcurrencyError();
          }
        }
      }
      return Object.freeze({
        projection: appended.projection,
        status: appended.duplicate ? "already-applied" : "applied",
      });
    });
  },
  heartbeatEffect: async (input: HeartbeatWorkflowEffectInput) => {
    const leaseMilliseconds = validateLease(input.leaseMilliseconds);
    const result = await database.execute(sql`
        update outbox_events
        set lease_expires_at = clock_timestamp() + ${leaseMilliseconds} * interval '1 millisecond'
        where id = ${input.id}
          and lease_owner = ${input.leaseOwner}
          and fence = ${input.fence}
          and lease_expires_at > clock_timestamp()
          and published_at is null
          and dead_at is null
        returning id
      `);
    return (result as unknown as QueryRows<{ id: string }>).rows.length === 1;
  },
});
