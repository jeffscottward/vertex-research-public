import { summarizeTrajectories } from "@darkfactory/observability/agent-assurances";
import {
  type ChatTrace,
  type ChatTracer,
  createChatTracer,
} from "@darkfactory/observability/chat-trace";
import { createLogger, type Logger } from "@darkfactory/observability/logger";
import {
  createTelemetryRecorder,
  type TelemetryRecorder,
} from "@darkfactory/observability/telemetry-hooks";
import { implement, ORPCError } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  OBSERVABILITY_TRACE_LIMIT_DEFAULT,
  type ObservabilitySnapshot,
} from "../contracts/observability.ts";
import type { ApiContext } from "./context.ts";
import {
  mapDurableStorageError,
  observabilityDurableRouter,
  toDurableChatTraceOutput,
} from "./observability-durable.ts";
import { requireOperator } from "./operator-access.ts";

// Process-wide telemetry for the oRPC handler and the assistant: one procedure recorder, one chat
// tracer and the `[orpc:<procedure>]` logger. Each Worker isolate or Node process has its own
// (docs/vertex-rebuild/observability-tracing.md). Nothing here is durable or shared across
// processes, and nothing here can change a request's result.

const SLOW_PROCEDURE_MS = 1000;

export const processProcedureTelemetry: TelemetryRecorder =
  createTelemetryRecorder();
export const processChatTracer: ChatTracer = createChatTracer();
const orpcLogger = createLogger({ module: "orpc" });

type ProcedureInterceptorOptions = Readonly<{
  context: ApiContext;
  path: readonly string[];
  next: () => Promise<unknown>;
}>;

/** The typed oRPC code of a failure, or INTERNAL; never the message, which may carry data. */
export const procedureErrorCode = (error: unknown): string =>
  error instanceof ORPCError ? error.code : "INTERNAL";

export type ProcedureTelemetryDependencies = Readonly<{
  recorder: TelemetryRecorder;
  logger: Logger;
  clock: () => number;
  slowMs: number;
}>;

/**
 * Measures every procedure call on both transports: latency, outcome and the typed error code
 * go to the recorder. A server failure (5xx or untyped) logs `[orpc:<procedure>] procedure failed`
 * at error level, a client outcome (4xx) logs `procedure refused` at info level, and a slow
 * success logs `slow procedure` at warn level. The call's own result or error passes through
 * unchanged. A streaming procedure (assistant.send) resolves when its stream starts, so its
 * latency is time to stream; the turn's own timing and outcome are in the chat trace.
 */
export const createProcedureTelemetryInterceptor = (
  dependencies: ProcedureTelemetryDependencies
) => {
  return async (options: ProcedureInterceptorOptions): Promise<unknown> => {
    const name = options.path.join(".");
    const logger = dependencies.logger
      .withOp(name)
      .withCorrelation({ requestId: options.context.requestId });
    const started = dependencies.clock();
    try {
      const result = await options.next();
      const durationMs = dependencies.clock() - started;
      dependencies.recorder.record({ name, durationMs, outcome: "success" });
      if (durationMs >= dependencies.slowMs)
        logger.warn("slow procedure", { durationMs });
      return result;
    } catch (error) {
      const durationMs = dependencies.clock() - started;
      const errorCode = procedureErrorCode(error);
      dependencies.recorder.record({
        name,
        durationMs,
        outcome: "failure",
        errorCode,
      });
      // Expected client outcomes (401, 403, 404, input errors) are info; server failures are error.
      const status = error instanceof ORPCError ? error.status : 500;
      if (status >= 500)
        logger.error("procedure failed", { durationMs, errorCode });
      else logger.info("procedure refused", { durationMs, errorCode, status });
      throw error;
    }
  };
};

export const procedureTelemetryInterceptor =
  createProcedureTelemetryInterceptor({
    clock: () => performance.now(),
    logger: orpcLogger,
    recorder: processProcedureTelemetry,
    slowMs: SLOW_PROCEDURE_MS,
  });

const toChatTraceOutput = (trace: ChatTrace) => ({
  ...trace,
  outcome: { ...trace.outcome },
  attributes: { ...trace.attributes },
  spans: trace.spans.map((span) => ({
    ...span,
    attributes: { ...span.attributes },
  })),
});

export const observabilitySnapshot = (
  recorder: TelemetryRecorder,
  tracer: ChatTracer,
  traceLimit: number,
  now: Date
): ObservabilitySnapshot => {
  const traces = tracer.list(traceLimit);
  return {
    generatedAt: now.toISOString(),
    procedures: [...recorder.snapshot()],
    chatTraces: traces.map(toChatTraceOutput),
    trajectorySummary: { ...summarizeTrajectories(traces) },
  };
};

const api = implement(appContract).$context<ApiContext>();

// Operators only: requireOperator also lets read-only agent viewers through GET procedures, and
// chat traces describe the operator's own assistant turns, so a viewer is refused here.
const snapshot = api.observability.snapshot
  .use(requireOperator)
  .handler(({ context, errors, input }) => {
    if (context.callerCanWrite !== true) throw errors.FORBIDDEN();
    return observabilitySnapshot(
      processProcedureTelemetry,
      processChatTracer,
      input.traceLimit ?? OBSERVABILITY_TRACE_LIMIT_DEFAULT,
      new Date()
    );
  });

const emitOutcomeScoreMetric = (
  context: ApiContext,
  trace: Readonly<{
    name: string;
    variant: string | null;
    outcome: Readonly<{ status: string; score: number | null }>;
  }>
): void => {
  if (trace.outcome.score === null) return;
  context.span?.recordMetric({
    name: "agent.outcome_score",
    kind: "histogram",
    value: trace.outcome.score,
    attributes: {
      agent: trace.name,
      outcomeStatus: trace.outcome.status,
      ...(trace.variant === null ? {} : { variant: trace.variant }),
    },
  });
};

const recordOutcome = api.observability.recordOutcome
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    if (context.callerCanWrite !== true) throw errors.FORBIDDEN();
    const durableRepository = context.repositories.agentDurableOutcomes;
    if (durableRepository !== undefined) {
      const saved = await durableRepository
        .recordOutcome({
          traceId: input.traceId,
          status: input.status,
          score:
            input.status === "expired"
              ? (input.score ?? 0)
              : (input.score ?? null),
          reason: input.reason ?? null,
        })
        .catch((error: unknown) => mapDurableStorageError(error, errors));
      if (saved === null) throw errors.NOT_FOUND();
      processChatTracer.setOutcome(saved.traceId, {
        status: saved.outcome.status,
        score: saved.outcome.score,
        reason: saved.outcome.reason,
      });
      emitOutcomeScoreMetric(context, saved);
      return {
        recorded: true as const,
        trace: toDurableChatTraceOutput(saved),
      };
    }
    if (
      !processChatTracer.setOutcome(input.traceId, {
        status: input.status,
        ...(input.score === undefined ? {} : { score: input.score }),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      })
    ) {
      throw errors.NOT_FOUND();
    }
    const trace = processChatTracer.get(input.traceId) as ChatTrace;
    emitOutcomeScoreMetric(context, trace);
    return {
      recorded: true as const,
      trace: toChatTraceOutput(trace),
    };
  });

export const observabilityRouter = {
  snapshot,
  recordOutcome,
  ...observabilityDurableRouter,
};
