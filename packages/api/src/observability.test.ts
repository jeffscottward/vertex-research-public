import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import {
  type AgentDurableOutcomesRepository,
  DatabaseConflictError,
  DatabasePersistenceError,
  type DurableChatTraceRecord,
  InvalidRepositoryInputError,
  type Repositories,
} from "@darkfactory/db/server";
import type { SpanHandle } from "@darkfactory/observability/port";
import { createChatTracer } from "@darkfactory/observability/chat-trace";
import { createLogger, type LogLevel } from "@darkfactory/observability/logger";
import { createTelemetryRecorder } from "@darkfactory/observability/telemetry-hooks";
import { ORPCError } from "@orpc/client";
import { call } from "@orpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  OBSERVABILITY_TRACE_LIMIT_MAX,
  ObservabilityRecordOutcomeInputSchema,
  ObservabilitySnapshotInputSchema,
  ObservabilitySnapshotSchema,
} from "./contracts/observability.ts";
import { createApiContext } from "./server/context.ts";
import {
  handleApiRequest,
  isAgentApiKeyProcedurePath,
} from "./server/handler.ts";
import {
  createProcedureTelemetryInterceptor,
  observabilityRouter,
  observabilitySnapshot,
  processChatTracer,
  processProcedureTelemetry,
  procedureErrorCode,
} from "./server/observability.ts";

const at = new Date("2026-11-29T12:00:00.000Z");

const session = (email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: email },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-12-29T12:00:00.000Z"),
    id: `session-${email}`,
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId: email,
  },
  user: {
    createdAt: at,
    email,
    emailVerified: true,
    id: email,
    image: null,
    name: email,
    role: "member",
    status: "active",
    updatedAt: at,
  },
});

const clientFor = (
  requestSession: SafeAuthSession | null,
  span?: SpanHandle,
  agentDurableOutcomes?: AgentDurableOutcomesRepository
) => {
  const fetch = async (request: Request): Promise<Response> => {
    const context = createApiContext(request, {
      agentViewerEmails: ["viewer@domain.test"],
      ...(span === undefined ? {} : { span }),
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      operatorEmails: ["operator@domain.test"],
      repositories: (agentDurableOutcomes === undefined
        ? {}
        : { agentDurableOutcomes }) as unknown as Repositories,
      requestId: "request-obs-1",
      requireRole: async () => {
        throw new AuthAuthorizationError(
          AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
          401
        );
      },
      requireSession: async () => {
        if (requestSession === null)
          throw new AuthAuthorizationError(
            AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
            401
          );
        return requestSession;
      },
    });
    return handleApiRequest(request, context);
  };
  return createApiClient({ baseUrl: "https://darkfactory.localhost", fetch });
};

const interceptorHarness = () => {
  const lines: Array<{ level: LogLevel; line: string }> = [];
  const recorder = createTelemetryRecorder();
  let now = 0;
  const interceptor = createProcedureTelemetryInterceptor({
    clock: () => now,
    logger: createLogger({
      module: "orpc",
      write: (level, line) => lines.push({ level, line }),
    }),
    recorder,
    slowMs: 100,
  });
  const context = { requestId: "req-7" } as Parameters<
    typeof interceptor
  >[0]["context"];
  const run = (path: string[], ms: number, outcome: () => unknown) =>
    interceptor({
      context,
      next: async () => {
        now += ms;
        return outcome();
      },
      path,
    });
  return { lines, recorder, run };
};

afterEach(() => {
  processProcedureTelemetry.reset();
  processChatTracer.reset();
});

describe("observability contract", () => {
  it("bounds the trace limit", () => {
    expect(ObservabilitySnapshotInputSchema.parse({})).toEqual({});
    expect(ObservabilitySnapshotInputSchema.parse({ traceLimit: "5" })).toEqual(
      { traceLimit: 5 }
    );
    expect(
      ObservabilitySnapshotInputSchema.safeParse({
        traceLimit: OBSERVABILITY_TRACE_LIMIT_MAX + 1,
      }).success
    ).toBe(false);
    expect(
      ObservabilitySnapshotInputSchema.safeParse({ extra: 1 }).success
    ).toBe(false);
  });
});

describe("procedure telemetry interceptor", () => {
  it("records successes and logs slow calls with the [orpc:<procedure>] tag", async () => {
    const harness = interceptorHarness();
    await expect(harness.run(["todos", "list"], 5, () => "fast")).resolves.toBe(
      "fast"
    );
    await harness.run(["todos", "list"], 150, () => "slow");
    const [stats] = harness.recorder.snapshot();
    expect(stats).toMatchObject({ count: 2, errors: 0, name: "todos.list" });
    expect(harness.lines).toHaveLength(1);
    const line = JSON.parse(harness.lines[0]?.line ?? "{}") as Record<
      string,
      unknown
    >;
    expect(line).toMatchObject({
      correlation: { requestId: "req-7" },
      fields: { durationMs: 150 },
      level: "warn",
      message: "slow procedure",
      tag: "[orpc:todos.list]",
    });
  });

  it("records failures by typed code and rethrows the original error", async () => {
    const harness = interceptorHarness();
    const typed = new ORPCError("NOT_FOUND", { message: "secret detail" });
    const server = new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "secret detail",
    });
    await expect(
      harness.run(["vertex", "get"], 1, () => {
        throw server;
      })
    ).rejects.toBe(server);
    await expect(
      harness.run(["vertex", "get"], 3, () => {
        throw typed;
      })
    ).rejects.toBe(typed);
    const plain = new Error("token=abc internal detail");
    await expect(
      harness.run(["vertex", "get"], 2, () => {
        throw plain;
      })
    ).rejects.toBe(plain);
    expect(harness.recorder.snapshot()[0]).toMatchObject({
      count: 3,
      errors: 3,
      lastErrorCode: "INTERNAL",
    });
    expect(harness.lines.map((entry) => entry.level)).toEqual([
      "error",
      "info",
      "error",
    ]);
    expect(harness.lines[1]?.line).toContain('"errorCode":"NOT_FOUND"');
    expect(harness.lines[1]?.line).toContain("procedure refused");
    const logged = harness.lines.map((entry) => entry.line).join("\n");
    expect(logged).not.toContain("secret detail");
    expect(logged).not.toContain("internal detail");
  });

  it("names only the typed oRPC code of a failure", () => {
    expect(procedureErrorCode(new ORPCError("FORBIDDEN"))).toBe("FORBIDDEN");
    expect(procedureErrorCode(new Error("x"))).toBe("INTERNAL");
    expect(procedureErrorCode("x")).toBe("INTERNAL");
  });
});

describe("observabilitySnapshot", () => {
  it("returns procedure stats and the newest chat traces in the contract shape", () => {
    const recorder = createTelemetryRecorder();
    recorder.record({ durationMs: 12, name: "todos.list", outcome: "success" });
    const tracer = createChatTracer();
    const older = tracer.start({ attributes: { mode: "plan" }, name: "a" });
    older.span({ kind: "tool", name: "tool.x" }).end();
    older.end();
    tracer.start({ name: "b" });
    const snapshot = observabilitySnapshot(recorder, tracer, 1, at);
    expect(ObservabilitySnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(snapshot.generatedAt).toBe(at.toISOString());
    expect(snapshot.procedures[0]?.name).toBe("todos.list");
    expect(snapshot.chatTraces.map((trace) => trace.name)).toEqual(["b"]);
    const both = observabilitySnapshot(recorder, tracer, 5, at);
    expect(both.chatTraces[1]?.spans[0]?.name).toBe("tool.x");
  });
});

describe("observability.snapshot procedure", () => {
  it("answers operators with what the process measured", async () => {
    processChatTracer.start({ name: "assistant.turn" }).end();
    const client = clientFor(session("operator@domain.test"));
    await client.todos.list({}).catch(() => undefined);
    const snapshot = await client.observability.snapshot({ traceLimit: 5 });
    expect(snapshot.chatTraces).toHaveLength(1);
    expect(snapshot.procedures.map((stats) => stats.name)).toContain(
      "todos.list"
    );
    const defaulted = await client.observability.snapshot({});
    expect(defaulted.chatTraces).toHaveLength(1);
  });

  it("is not on the agent API key procedure list", () => {
    expect(isAgentApiKeyProcedurePath(["observability", "snapshot"])).toBe(
      false
    );
  });

  it("refuses anonymous callers, members and read-only agent viewers", async () => {
    await expect(
      clientFor(null).observability.snapshot({})
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      clientFor(session("member@domain.test")).observability.snapshot({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      clientFor(session("viewer@domain.test")).observability.snapshot({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("observability.recordOutcome procedure", () => {
  it("attaches non-binary outcome scores, updates trajectorySummary, and emits agent.outcome_score", async () => {
    const trace = processChatTracer.start({
      name: "assistant.turn",
      sessionId: "thread-99",
      variant: "canary",
    });
    trace.end({ status: "ok" });

    const recordedMetrics: unknown[] = [];
    const span: SpanHandle = {
      correlation: { requestId: "req-outcome" },
      addEvent: () => undefined,
      recordMetric: (metric) => {
        recordedMetrics.push(metric);
      },
    };
    const client = clientFor(session("operator@domain.test"), span);

    const result = await client.observability.recordOutcome({
      traceId: trace.traceId,
      status: "scored",
      score: 0.91,
      reason: "Operator adopted backtest proposal",
    });
    expect(result.recorded).toBe(true);
    expect(result.trace.outcome).toMatchObject({
      status: "scored",
      score: 0.91,
      reason: "Operator adopted backtest proposal",
    });
    expect(recordedMetrics).toEqual([
      {
        name: "agent.outcome_score",
        kind: "histogram",
        value: 0.91,
        attributes: {
          agent: "assistant.turn",
          outcomeStatus: "scored",
          variant: "canary",
        },
      },
    ]);

    const snapshot = await client.observability.snapshot({ traceLimit: 5 });
    expect(snapshot.trajectorySummary).toEqual({
      golden: 1,
      failure: 0,
      middling: 0,
      pending: 0,
      total: 1,
    });

    await expect(
      client.observability.recordOutcome({
        traceId: "missing-trace",
        status: "scored",
        score: 0.5,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const pendingResult = await client.observability.recordOutcome({
      traceId: trace.traceId,
      status: "pending",
    });
    expect(pendingResult.trace.outcome.score).toBeNull();
    expect(recordedMetrics).toHaveLength(1);

    const noVariantTrace = processChatTracer.start({ name: "assistant.turn" });
    noVariantTrace.end({ status: "ok" });
    await client.observability.recordOutcome({
      traceId: noVariantTrace.traceId,
      status: "scored",
      score: 0.75,
    });
    expect(recordedMetrics).toHaveLength(2);

    // Also works when no request telemetry span is attached.
    await clientFor(
      session("operator@domain.test")
    ).observability.recordOutcome({
      traceId: noVariantTrace.traceId,
      status: "scored",
      score: 0.8,
    });

    // Direct defense-in-depth check when callerCanWrite is false (bypassing HTTP interceptor).
    const readOnlyContext = createApiContext(
      new Request("https://darkfactory.localhost/api/orpc"),
      {
        agentViewerEmails: ["viewer@domain.test"],
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: ["operator@domain.test"],
        repositories: {} as unknown as Repositories,
        requestId: "req-readonly",
        requireRole: async () => {
          throw new AuthAuthorizationError(
            AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
            401
          );
        },
        requireSession: async () => session("viewer@domain.test"),
      }
    );
    await expect(
      call(
        observabilityRouter.recordOutcome,
        { traceId: noVariantTrace.traceId, status: "scored", score: 0.5 },
        { context: readOnlyContext }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(
      ObservabilityRecordOutcomeInputSchema.safeParse({
        traceId: "t1",
        status: "scored",
      }).success
    ).toBe(false);
  });

  it("refuses anonymous callers, members, read-only viewers, and API keys", async () => {
    expect(isAgentApiKeyProcedurePath(["observability", "recordOutcome"])).toBe(
      false
    );
    await expect(
      clientFor(null).observability.recordOutcome({
        traceId: "t1",
        status: "scored",
        score: 0.8,
      })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      clientFor(session("member@domain.test")).observability.recordOutcome({
        traceId: "t1",
        status: "scored",
        score: 0.8,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      clientFor(session("viewer@domain.test")).observability.recordOutcome({
        traceId: "t1",
        status: "scored",
        score: 0.8,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("uses PostgreSQL as primary store when agentDurableOutcomes is configured", async () => {
    const inRamTrace = processChatTracer.start({
      name: "assistant.turn",
      sessionId: "thread-pg",
      variant: "canary",
    });
    inRamTrace.end({ status: "ok" });

    const durableRecord = (
      overrides: Partial<DurableChatTraceRecord> = {}
    ): DurableChatTraceRecord => ({
      traceId: inRamTrace.traceId,
      sessionId: "thread-pg",
      parentTraceId: null,
      name: "assistant.turn",
      requestId: "req-pg",
      model: "test-model",
      promptVersion: "assistant-prompt-v1",
      toolsetVersion: "assistant-tools-v1",
      variant: "canary",
      startedAt: at.toISOString(),
      durationMs: 120,
      status: "ok",
      outcome: {
        status: "scored",
        score: 0.92,
        reason: "adopted",
        updatedAt: at.toISOString(),
      },
      inputTokens: 40,
      outputTokens: 20,
      errorCode: null,
      droppedSpans: 0,
      attributes: { mode: "plan" },
      spans: [],
      ...overrides,
    });

    const recordOutcomeMock = vi.fn().mockResolvedValue(durableRecord());
    const durableRepo = {
      recordOutcome: recordOutcomeMock,
    } as unknown as AgentDurableOutcomesRepository;

    const metrics: unknown[] = [];
    const span: SpanHandle = {
      correlation: { requestId: "req-pg" },
      addEvent: () => undefined,
      recordMetric: (metric) => {
        metrics.push(metric);
      },
    };
    const client = clientFor(
      session("operator@domain.test"),
      span,
      durableRepo
    );

    const res = await client.observability.recordOutcome({
      traceId: inRamTrace.traceId,
      status: "scored",
      score: 0.92,
      reason: "adopted",
    });
    expect(res.recorded).toBe(true);
    expect(res.trace.outcome.score).toBe(0.92);
    expect(recordOutcomeMock).toHaveBeenCalledWith({
      traceId: inRamTrace.traceId,
      status: "scored",
      score: 0.92,
      reason: "adopted",
    });
    // Mirrored into processChatTracer when present in RAM.
    expect(processChatTracer.get(inRamTrace.traceId)?.outcome.score).toBe(0.92);
    expect(metrics).toHaveLength(1);

    // Works for cross-isolate traces not present in RAM, and defaults expired score to 0.
    recordOutcomeMock.mockResolvedValueOnce(
      durableRecord({
        traceId: "other-isolate-trace",
        outcome: {
          status: "expired",
          score: 0,
          reason: null,
          updatedAt: at.toISOString(),
        },
      })
    );
    const expiredRes = await client.observability.recordOutcome({
      traceId: "other-isolate-trace",
      status: "expired",
    });
    expect(expiredRes.trace.outcome).toMatchObject({
      status: "expired",
      score: 0,
    });
    expect(recordOutcomeMock).toHaveBeenLastCalledWith({
      traceId: "other-isolate-trace",
      status: "expired",
      score: 0,
      reason: null,
    });

    // Preserves explicit score on expired outcomes.
    recordOutcomeMock.mockResolvedValueOnce(
      durableRecord({
        traceId: "other-isolate-trace",
        outcome: {
          status: "expired",
          score: 0.25,
          reason: "partial",
          updatedAt: at.toISOString(),
        },
      })
    );
    await client.observability.recordOutcome({
      traceId: "other-isolate-trace",
      status: "expired",
      score: 0.25,
      reason: "partial",
    });
    expect(recordOutcomeMock).toHaveBeenLastCalledWith({
      traceId: "other-isolate-trace",
      status: "expired",
      score: 0.25,
      reason: "partial",
    });

    // Pending outcome passes score: null.
    recordOutcomeMock.mockResolvedValueOnce(
      durableRecord({
        outcome: {
          status: "pending",
          score: null,
          reason: null,
          updatedAt: null,
        },
      })
    );
    await client.observability.recordOutcome({
      traceId: inRamTrace.traceId,
      status: "pending",
    });
    expect(recordOutcomeMock).toHaveBeenLastCalledWith({
      traceId: inRamTrace.traceId,
      status: "pending",
      score: null,
      reason: null,
    });

    // Missing trace in Postgres -> NOT_FOUND.
    recordOutcomeMock.mockResolvedValueOnce(null);
    await expect(
      client.observability.recordOutcome({
        traceId: "missing-pg",
        status: "scored",
        score: 0.5,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Storage / validation / conflict errors map cleanly.
    recordOutcomeMock.mockRejectedValueOnce(
      new DatabasePersistenceError("recordOutcome")
    );
    await expect(
      client.observability.recordOutcome({
        traceId: inRamTrace.traceId,
        status: "scored",
        score: 0.5,
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    recordOutcomeMock.mockRejectedValueOnce(
      new InvalidRepositoryInputError("bad score")
    );
    await expect(
      client.observability.recordOutcome({
        traceId: inRamTrace.traceId,
        status: "scored",
        score: 0.5,
      })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    recordOutcomeMock.mockRejectedValueOnce(
      new DatabaseConflictError("outcome")
    );
    await expect(
      client.observability.recordOutcome({
        traceId: inRamTrace.traceId,
        status: "scored",
        score: 0.5,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
