import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type { Repositories } from "@darkfactory/db/server";
import { createChatTracer } from "@darkfactory/observability/chat-trace";
import { createLogger, type LogLevel } from "@darkfactory/observability/logger";
import { createTelemetryRecorder } from "@darkfactory/observability/telemetry-hooks";
import { ORPCError } from "@orpc/client";
import { afterEach, describe, expect, it } from "vitest";

import { createApiClient } from "./client.ts";
import {
  OBSERVABILITY_TRACE_LIMIT_MAX,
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

const clientFor = (requestSession: SafeAuthSession | null) => {
  const fetch = async (request: Request): Promise<Response> => {
    const context = createApiContext(request, {
      agentViewerEmails: ["viewer@domain.test"],
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      operatorEmails: ["operator@domain.test"],
      repositories: {} as unknown as Repositories,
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
