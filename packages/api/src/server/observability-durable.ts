// What: Operator-only oRPC handlers for durable PostgreSQL agent traces, outbox-backed
// deferred outcome watchers, and redacted golden/failure eval dataset curation.
// Used by: packages/api/src/server/observability.ts.
// See: docs/vertex-rebuild/durable-agent-outcomes-design.md.
import {
  type AgentDurableOutcomesRepository,
  classifyDurableTrajectory,
  DatabaseConflictError,
  DatabasePersistenceError,
  type DurableChatTraceRecord,
  type DurableEvalDatasetEntryRecord,
  type DurableOutcomeWatcherRecord,
  InvalidRepositoryInputError,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import {
  type DurableChatTraceOutput,
  type DurableEvalDatasetEntryOutput,
  type DurableWatcherOutput,
  observabilityDurableContract,
} from "../contracts/observability-durable.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

const api = implement(observabilityDurableContract).$context<ApiContext>();

type DurableErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "STORAGE_ERROR";
type DurableErrorFactories = Readonly<
  Record<DurableErrorCode, (options?: { message?: string }) => Error>
>;

const factories = (errors: unknown): DurableErrorFactories =>
  errors as DurableErrorFactories;

const requireWritableOperator = (
  context: ApiContext,
  errors: unknown
): void => {
  if (context.callerCanWrite !== true) {
    throw factories(errors).FORBIDDEN();
  }
};

const repositoryFor = (
  context: ApiContext,
  errors: unknown
): AgentDurableOutcomesRepository => {
  const repository = context.repositories.agentDurableOutcomes;
  if (repository === undefined) {
    throw factories(errors).STORAGE_ERROR({
      message: storageNotConfiguredMessage("Durable agent outcomes"),
    });
  }
  return repository;
};

export const mapDurableStorageError = (
  error: unknown,
  errors: unknown
): never => {
  const failures = factories(errors);
  if (error instanceof InvalidRepositoryInputError) {
    throw failures.VALIDATION_ERROR({
      message: error.message.replace(/^Invalid repository input: /u, ""),
    });
  }
  if (error instanceof DatabaseConflictError) {
    throw failures.CONFLICT({ message: error.message });
  }
  if (error instanceof DatabasePersistenceError) {
    throw failures.STORAGE_ERROR({
      message:
        "Durable agent outcome database query failed. Check the PostgreSQL connection and apply migration 0116 if tables are missing.",
    });
  }
  throw error;
};

const runStored = <T>(
  operation: () => Promise<T>,
  errors: unknown
): Promise<T> =>
  operation().catch((error: unknown) => mapDurableStorageError(error, errors));

export const toDurableChatTraceOutput = (
  trace: DurableChatTraceRecord
): DurableChatTraceOutput => ({
  ...trace,
  outcome: { ...trace.outcome },
  attributes: { ...trace.attributes },
  spans: trace.spans.map((span) => ({
    ...span,
    attributes: { ...span.attributes },
  })),
});

const toWatcherOutput = (
  watcher: DurableOutcomeWatcherRecord
): DurableWatcherOutput => ({ ...watcher });

const toEvalEntryOutput = (
  entry: DurableEvalDatasetEntryRecord
): DurableEvalDatasetEntryOutput => ({
  id: entry.id,
  traceId: entry.traceId,
  bucket: entry.bucket,
  curatedNote: entry.curatedNote,
  createdAt: entry.createdAt,
  updatedAt: entry.updatedAt,
  trace: toDurableChatTraceOutput(entry.trace),
});

const summarizeDurableTrajectories = (
  traces: readonly DurableChatTraceRecord[]
) => {
  let golden = 0;
  let failure = 0;
  let middling = 0;
  let pending = 0;
  for (const trace of traces) {
    const bucket = classifyDurableTrajectory({
      status: trace.status,
      outcomeStatus: trace.outcome.status,
      outcomeScore: trace.outcome.score,
    });
    if (bucket === "golden") golden += 1;
    else if (bucket === "failure") failure += 1;
    else if (bucket === "middling") middling += 1;
    else pending += 1;
  }
  return { golden, failure, middling, pending, total: traces.length };
};

const summarizeDurableVariants = (
  traces: readonly DurableChatTraceRecord[]
) => {
  const groups = new Map<
    string,
    {
      total: number;
      scored: number;
      expired: number;
      pending: number;
      errors: number;
      scores: number[];
    }
  >();
  for (const trace of traces) {
    const key = trace.variant ?? "unassigned";
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        total: 0,
        scored: 0,
        expired: 0,
        pending: 0,
        errors: 0,
        scores: [],
      };
      groups.set(key, group);
    }
    group.total += 1;
    if (trace.status === "error") group.errors += 1;
    if (trace.outcome.status === "scored") group.scored += 1;
    else if (trace.outcome.status === "expired") group.expired += 1;
    else group.pending += 1;
    if (trace.outcome.score !== null) {
      group.scores.push(trace.outcome.score);
    }
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([variant, group]) => {
      if (group.scores.length === 0) {
        return {
          variant,
          total: group.total,
          scored: group.scored,
          expired: group.expired,
          pending: group.pending,
          errors: group.errors,
          meanScore: null,
          minScore: null,
          maxScore: null,
        };
      }
      const sum = group.scores.reduce((acc, value) => acc + value, 0);
      const mean = Math.round((sum / group.scores.length) * 10_000) / 10_000;
      return {
        variant,
        total: group.total,
        scored: group.scored,
        expired: group.expired,
        pending: group.pending,
        errors: group.errors,
        meanScore: mean,
        minScore: Math.min(...group.scores),
        maxScore: Math.max(...group.scores),
      };
    });
};

const emitWatcherOutcomeMetric = (
  context: ApiContext,
  watcher: DurableOutcomeWatcherRecord
): void => {
  if (watcher.finalScore === null) return;
  context.span?.recordMetric({
    name: "agent.outcome_score",
    kind: "histogram",
    value: watcher.finalScore,
    attributes: {
      outcomeStatus: watcher.status === "expired" ? "expired" : "scored",
    },
  });
};

const listTraces = api.traces.list
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    const traces = await runStored(() => repository.listTraces(input), errors);
    return {
      traces: traces.map(toDurableChatTraceOutput),
      trajectorySummary: summarizeDurableTrajectories(traces),
      variantSummaries: summarizeDurableVariants(traces),
    };
  });

const getTrace = api.traces.get
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    const trace = await runStored(
      () => repository.getTrace(input.traceId),
      errors
    );
    if (trace === null) throw factories(errors).NOT_FOUND();
    return { trace: toDurableChatTraceOutput(trace) };
  });

const registerWatcher = api.watchers.register
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    const watcher = await runStored(
      () => repository.registerWatcher(input),
      errors
    );
    if (watcher === null) throw factories(errors).NOT_FOUND();
    return { watcher: toWatcherOutput(watcher) };
  });

const listWatchers = api.watchers.list
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    const watchers = await runStored(
      () => repository.listWatchers(input),
      errors
    );
    return { watchers: watchers.map(toWatcherOutput) };
  });

const receiveEvent = api.watchers.receiveEvent
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    const settled = await runStored(
      () => repository.receiveOutcomeEvent(input),
      errors
    );
    for (const watcher of settled.resolved) {
      emitWatcherOutcomeMetric(context, watcher);
    }
    for (const watcher of settled.expired) {
      emitWatcherOutcomeMetric(context, watcher);
    }
    return {
      resolved: settled.resolved.map(toWatcherOutput),
      expired: settled.expired.map(toWatcherOutput),
    };
  });

const drainDue = api.watchers.drainDue
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    return await runStored(
      () => repository.drainDueWatcherTimeouts(input),
      errors
    );
  });

const listEvalDataset = api.evalDataset.list
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    const page = await runStored(
      () => repository.listEvalDataset(input),
      errors
    );
    return {
      entries: page.entries.map(toEvalEntryOutput),
      counts: { ...page.counts },
    };
  });

const annotateEvalEntry = api.evalDataset.annotate
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    requireWritableOperator(context, errors);
    const repository = repositoryFor(context, errors);
    const updated = await runStored(
      () => repository.annotateEvalEntry(input),
      errors
    );
    if (updated === null) throw factories(errors).NOT_FOUND();
    return { entry: toEvalEntryOutput(updated) };
  });

export const observabilityDurableRouter = {
  traces: {
    list: listTraces,
    get: getTrace,
  },
  watchers: {
    register: registerWatcher,
    list: listWatchers,
    receiveEvent,
    drainDue,
  },
  evalDataset: {
    list: listEvalDataset,
    annotate: annotateEvalEntry,
  },
};
