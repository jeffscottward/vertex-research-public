// What: Fast (<50 ms) async oRPC procedures for background collector jobs (collectorJobs.enqueue,
// collectorJobs.latest). Enqueue inserts a durable Postgres row in collector_jobs for
// vertex-collector-worker; latest returns the newest job per collector for UI polling and agents.
// Research only: no order path, no arming, no risk-gate mutations.
// Used by: packages/api/src/server/router.ts.
// See: docs/vertex-rebuild/designs/vertex-arch-f8x9-p2-async-collectors/design.md.
import type {
  CollectorJobRecord,
  CollectorJobsRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  COLLECTOR_KINDS,
  type CollectorJob,
  type CollectorJobEnqueueInput,
} from "../contracts/collector-jobs.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";

const api = implement(appContract).$context<ApiContext>();

type Failures = Readonly<{
  FORBIDDEN: (options?: { message?: string }) => Error;
  STORAGE_ERROR: (options?: { message?: string }) => Error;
}>;

const repositoryFor = (
  context: ApiContext,
  failures: Failures
): CollectorJobsRepository => {
  const repository = context.collectorJobs;
  if (repository === undefined) {
    throw failures.STORAGE_ERROR({
      message:
        "Collector job storage is not configured on this server; ask the operator",
    });
  }
  return repository;
};

const toApiJob = (record: CollectorJobRecord): CollectorJob => ({
  collector: record.collector,
  createdAt: record.createdAt.toISOString(),
  error: record.error,
  finishedAt:
    record.finishedAt === null ? null : record.finishedAt.toISOString(),
  id: record.id,
  requestedBy: record.requestedBy,
  result: record.result,
  startedAt: record.startedAt === null ? null : record.startedAt.toISOString(),
  status: record.status,
  trigger: record.trigger,
  updatedAt: record.updatedAt.toISOString(),
});

const payloadFor = (
  input: CollectorJobEnqueueInput
): Readonly<Record<string, unknown>> => {
  if (input.collector === "sector_rotation") {
    return input.chainBreadth === undefined
      ? {}
      : { chainBreadth: input.chainBreadth };
  }
  if (input.collector === "sector_breadth") {
    return input.budgetMs === undefined ? {} : { budgetMs: input.budgetMs };
  }
  return {};
};

const enqueue = api.collectorJobs.enqueue
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    if (context.callerCanWrite !== true) {
      throw failures.FORBIDDEN({
        message: "Queueing a collector job requires write access",
      });
    }
    const repository = repositoryFor(context, failures);
    const trigger = context.agentApiKeyPresented === true ? "api" : "operator";
    try {
      const outcome = await repository.enqueue({
        collector: input.collector,
        payload: payloadFor(input),
        requestedBy: context.session?.user.email ?? context.principal.userId,
        trigger,
      });
      return {
        deduplicated: outcome.deduplicated,
        job: toApiJob(outcome.job),
      };
    } catch {
      throw failures.STORAGE_ERROR({
        message: "Collector job storage: failed to enqueue job; retry",
      });
    }
  });

const latest = api.collectorJobs.latest
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const repository = repositoryFor(context, failures);
    try {
      const records = await repository.latestByCollector(
        input.collectors ?? COLLECTOR_KINDS
      );
      return {
        jobs: {
          flow: records.flow === null ? null : toApiJob(records.flow),
          sector_breadth:
            records.sector_breadth === null
              ? null
              : toApiJob(records.sector_breadth),
          sector_rotation:
            records.sector_rotation === null
              ? null
              : toApiJob(records.sector_rotation),
        },
      };
    } catch {
      throw failures.STORAGE_ERROR({
        message: "Collector job storage: failed to read latest jobs; retry",
      });
    }
  });

export const collectorJobsRouter = {
  enqueue,
  latest,
};
