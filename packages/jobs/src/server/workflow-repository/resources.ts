import type { DatabaseExecutor } from "@darkfactory/db/server";
import { sql } from "drizzle-orm";
import type {
  ClaimWorkflowRetainedResourcesInput,
  FailWorkflowRetainedResourceInput,
  HeartbeatWorkflowRetainedResourceInput,
  JsonObject,
  QueryRows,
  ReleaseWorkflowRetainedResourceInput,
  WorkflowRepository,
  WorkflowRetainedResourceLeaseInput,
} from "../workflow-repository.ts";
import {
  boundedInteger,
  redactText,
  requireNonBlank,
  validateLease,
} from "./codec.ts";
import { MAX_ERROR_BYTES, WorkflowPersistenceInputError } from "./errors.ts";

export const createWorkflowResourceMethods = (
  database: DatabaseExecutor
): Pick<
  WorkflowRepository,
  | "claimRetainedResources"
  | "heartbeatRetainedResource"
  | "releaseRetainedResource"
  | "completeRetainedResource"
  | "failRetainedResource"
> => ({
  claimRetainedResources: async (
    input: ClaimWorkflowRetainedResourcesInput
  ) => {
    requireNonBlank(input.leaseOwner, "cleanup.leaseOwner");
    const limit = boundedInteger(input.limit ?? 8, 1, 32, "cleanup.limit");
    const leaseMilliseconds = validateLease(input.leaseMilliseconds);
    const result = await database.execute(sql`
        with due as (
          select resource.run_id
          from workflow_omp_resources as resource
          join workflow_runs as run
            on run.id = resource.run_id
           and run.owner_id = resource.owner_id
          join workflow_evidence as evidence
            on evidence.id = resource.evidence_id
           and evidence.run_id = resource.run_id
          where resource.cleanup_requested_at is not null
            and resource.cleanup_requested_at <= clock_timestamp()
            and resource.dead_at is null
            and (
              resource.lease_expires_at is null
              or resource.lease_expires_at <= clock_timestamp()
            )
          order by resource.cleanup_requested_at, resource.run_id
          limit ${limit}
          for no key update of resource skip locked
        ),
        claimed as (
          update workflow_omp_resources as resource
          set lease_owner = ${input.leaseOwner},
              lease_expires_at =
                clock_timestamp() + ${leaseMilliseconds} * interval '1 millisecond',
              fence = resource.fence + 1,
              updated_at = clock_timestamp()
          from due
          where resource.run_id = due.run_id
          returning resource.run_id, resource.owner_id, resource.evidence_id,
            resource.lease_owner, resource.fence
        )
        select claimed.run_id, claimed.owner_id, claimed.evidence_id,
          claimed.lease_owner, claimed.fence, evidence.data as evidence_data
        from claimed
        join workflow_evidence as evidence
          on evidence.id = claimed.evidence_id
         and evidence.run_id = claimed.run_id
        order by claimed.run_id
      `);
    return (
      result as unknown as QueryRows<{
        run_id: string;
        owner_id: string;
        evidence_id: string;
        lease_owner: string;
        fence: number | string;
        evidence_data: JsonObject;
      }>
    ).rows.map((row) =>
      Object.freeze({
        evidenceData: row.evidence_data,
        evidenceId: row.evidence_id,
        fence: Number(row.fence),
        leaseOwner: row.lease_owner,
        ownerId: row.owner_id,
        runId: row.run_id,
      })
    );
  },
  completeRetainedResource: async (
    input: WorkflowRetainedResourceLeaseInput
  ) => {
    requireNonBlank(input.runId, "cleanup.runId");
    requireNonBlank(input.leaseOwner, "cleanup.leaseOwner");
    boundedInteger(input.fence, 1, Number.MAX_SAFE_INTEGER, "cleanup.fence");
    const result = await database.execute(sql`
        delete from workflow_omp_resources
        where run_id = ${input.runId}
          and lease_owner = ${input.leaseOwner}
          and fence = ${input.fence}
          and lease_expires_at > clock_timestamp()
          and cleanup_requested_at is not null
          and dead_at is null
        returning run_id
      `);
    return (
      (result as unknown as QueryRows<{ run_id: string }>).rows.length === 1
    );
  },
  failRetainedResource: async (input: FailWorkflowRetainedResourceInput) => {
    requireNonBlank(input.runId, "cleanup.runId");
    requireNonBlank(input.leaseOwner, "cleanup.leaseOwner");
    boundedInteger(input.fence, 1, Number.MAX_SAFE_INTEGER, "cleanup.fence");
    const error = redactText(input.error, MAX_ERROR_BYTES, "cleanup.error");
    const result = await database.execute(sql`
        update workflow_omp_resources
        set lease_owner = null,
            lease_expires_at = null,
            attempt_count = attempt_count + 1,
            cleanup_requested_at = case
              when attempt_count + 1 >= 5 then cleanup_requested_at
              else clock_timestamp() +
                least(60000, (1000 * power(2, attempt_count))::integer) *
                interval '1 millisecond'
            end,
            dead_at = case
              when attempt_count + 1 >= 5 then clock_timestamp()
              else null
            end,
            last_error = ${error},
            updated_at = clock_timestamp()
        where run_id = ${input.runId}
          and lease_owner = ${input.leaseOwner}
          and fence = ${input.fence}
          and lease_expires_at > clock_timestamp()
          and cleanup_requested_at is not null
          and dead_at is null
        returning run_id
      `);
    return (
      (result as unknown as QueryRows<{ run_id: string }>).rows.length === 1
    );
  },
  heartbeatRetainedResource: async (
    input: HeartbeatWorkflowRetainedResourceInput
  ) => {
    requireNonBlank(input.runId, "cleanup.runId");
    requireNonBlank(input.leaseOwner, "cleanup.leaseOwner");
    boundedInteger(input.fence, 1, Number.MAX_SAFE_INTEGER, "cleanup.fence");
    const leaseMilliseconds = validateLease(input.leaseMilliseconds);
    const result = await database.execute(sql`
        update workflow_omp_resources
        set lease_expires_at =
              clock_timestamp() + ${leaseMilliseconds} * interval '1 millisecond',
            updated_at = clock_timestamp()
        where run_id = ${input.runId}
          and lease_owner = ${input.leaseOwner}
          and fence = ${input.fence}
          and lease_expires_at > clock_timestamp()
          and cleanup_requested_at is not null
          and dead_at is null
        returning run_id
      `);
    return (
      (result as unknown as QueryRows<{ run_id: string }>).rows.length === 1
    );
  },
  releaseRetainedResource: async (
    input: ReleaseWorkflowRetainedResourceInput
  ) => {
    requireNonBlank(input.runId, "cleanup.runId");
    requireNonBlank(input.leaseOwner, "cleanup.leaseOwner");
    boundedInteger(input.fence, 1, Number.MAX_SAFE_INTEGER, "cleanup.fence");
    if (
      input.retryAt !== undefined &&
      !(
        input.retryAt instanceof Date &&
        Number.isFinite(input.retryAt.getTime())
      )
    ) {
      throw new WorkflowPersistenceInputError(
        "cleanup.retryAt must be a valid date"
      );
    }
    const retryAt = input.retryAt ?? null;
    const result = await database.execute(sql`
        update workflow_omp_resources
        set lease_owner = null,
            lease_expires_at = null,
            cleanup_requested_at = coalesce(${retryAt}, cleanup_requested_at),
            updated_at = clock_timestamp()
        where run_id = ${input.runId}
          and lease_owner = ${input.leaseOwner}
          and fence = ${input.fence}
          and lease_expires_at > clock_timestamp()
          and cleanup_requested_at is not null
          and dead_at is null
        returning run_id
      `);
    return (
      (result as unknown as QueryRows<{ run_id: string }>).rows.length === 1
    );
  },
});
