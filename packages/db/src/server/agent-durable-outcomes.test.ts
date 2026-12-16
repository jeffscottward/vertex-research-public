import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  agentChatSpans,
  agentChatTraces,
  agentConcurrencyLeases,
  agentEvalDatasetEntries,
  agentOutcomeWatchers,
} from "../schema/index.ts";
import { createAgentDurableOutcomesRepository } from "./agent-durable-outcomes.ts";
import {
  clampDurableUnitScore,
  classifyDurableTrajectory,
  computeDurableDecayedScore,
  hashWatcherMatchKey,
  sanitizeDurableAttributes,
  scrubDurableText,
  truncateUtf8Bytes,
} from "./agent-durable-outcomes-normalize.ts";
import type { DatabaseExecutor } from "./client.ts";
import { createRepositories } from "./repositories.ts";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

type StepAction =
  | {
      readonly op: "select" | "insert" | "update" | "delete" | "execute";
      readonly result: unknown;
    }
  | {
      readonly op: "select" | "insert" | "update" | "delete" | "execute";
      readonly error: unknown;
    };

const createQueuedDb = (steps: readonly StepAction[]) => {
  let index = 0;
  const next = (op: StepAction["op"]): Promise<unknown> => {
    const step = steps[index];
    index += 1;
    if (step === undefined || step.op !== op) {
      throw new Error(
        `Unexpected DB op "${op}" at step ${index - 1} (expected ${step?.op ?? "none"})`
      );
    }
    if ("error" in step) return Promise.reject(step.error);
    return Promise.resolve(step.result);
  };

  const chainFor = (op: "select" | "insert" | "update" | "delete") => {
    const chain: Record<string, unknown> = {};
    const methods = [
      "from",
      "innerJoin",
      "where",
      "orderBy",
      "limit",
      "for",
      "values",
      "set",
      "onConflictDoUpdate",
      "returning",
    ];
    for (const method of methods) {
      chain[method] = () => chain;
    }
    chain["then"] = (
      onFulfilled: (v: unknown) => unknown,
      onRejected?: (e: unknown) => unknown
    ) => next(op).then(onFulfilled, onRejected);
    return chain;
  };

  const db = {
    select: () => chainFor("select"),
    insert: () => chainFor("insert"),
    update: () => chainFor("update"),
    delete: () => chainFor("delete"),
    execute: () => next("execute"),
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
      await fn(db),
  };

  return {
    db: db as unknown as DatabaseExecutor,
    consumed: () => index,
  };
};

const sampleTraceRow = (overrides: Record<string, unknown> = {}) => ({
  traceId: "tr-1",
  sessionId: "sess-1",
  parentTraceId: null,
  name: "assistant.turn",
  requestId: "req-1",
  model: "anthropic/claude-opus",
  promptVersion: "assistant-prompt-v1",
  toolsetVersion: "assistant-tools-v1",
  variant: "control",
  startedAt: new Date("2026-12-15T12:00:00.000Z"),
  durationMs: 420,
  status: "ok" as const,
  outcomeStatus: "pending" as const,
  outcomeScore: null as number | null,
  outcomeReason: null as string | null,
  outcomeUpdatedAt: null as Date | null,
  inputTokens: 100,
  outputTokens: 50,
  errorCode: null as string | null,
  droppedSpans: 0,
  attributes: { mode: "act" },
  createdAt: new Date("2026-12-15T12:00:00.000Z"),
  updatedAt: new Date("2026-12-15T12:00:00.000Z"),
  ...overrides,
});

const sampleSpanRow = (overrides: Record<string, unknown> = {}) => ({
  traceId: "tr-1",
  spanId: "sp-1",
  spanOrder: 0,
  parentSpanId: null,
  kind: "model" as const,
  name: "model.call.1",
  startOffsetMs: 10,
  durationMs: 400,
  status: "ok" as const,
  inputTokens: 100,
  outputTokens: 50,
  errorCode: null,
  attributes: { retries: 0 },
  ...overrides,
});

const sampleWatcherRow = (overrides: Record<string, unknown> = {}) => ({
  watcherId: "w-1",
  traceId: "tr-1",
  eventType: "user.feedback",
  matchKeyHash: "a".repeat(64),
  registeredAt: new Date("2026-12-15T12:00:00.000Z"),
  expiresAt: new Date("2026-12-15T12:01:00.000Z"),
  decayHalfLifeMs: 30_000,
  absentScore: 0.2,
  status: "open" as const,
  resolvedAt: null as Date | null,
  finalScore: null as number | null,
  reason: null as string | null,
  outboxEventId: "ob-1",
  createdAt: new Date("2026-12-15T12:00:00.000Z"),
  updatedAt: new Date("2026-12-15T12:00:00.000Z"),
  ...overrides,
});

describe("agent durable outcomes schema", () => {
  it("defines all five tables with expected names, indexes, checks, and foreign keys", () => {
    const tracesCfg = getTableConfig(agentChatTraces);
    expect(tracesCfg.name).toBe("agent_chat_traces");
    expect(tracesCfg.indexes.map((i) => i.config.name)).toEqual([
      "agent_chat_traces_started_idx",
      "agent_chat_traces_session_idx",
      "agent_chat_traces_parent_idx",
      "agent_chat_traces_variant_outcome_idx",
    ]);
    expect(tracesCfg.checks).toHaveLength(7);

    const spansCfg = getTableConfig(agentChatSpans);
    expect(spansCfg.name).toBe("agent_chat_spans");
    expect(spansCfg.foreignKeys).toHaveLength(1);
    expect(spansCfg.foreignKeys[0]?.reference().foreignTable).toBe(
      agentChatTraces
    );
    expect(spansCfg.checks).toHaveLength(3);

    const watchersCfg = getTableConfig(agentOutcomeWatchers);
    expect(watchersCfg.name).toBe("agent_outcome_watchers");
    expect(watchersCfg.indexes.map((i) => i.config.name)).toContain(
      "agent_outcome_watchers_one_open_per_trace_idx"
    );
    expect(watchersCfg.foreignKeys).toHaveLength(1);
    expect(watchersCfg.foreignKeys[0]?.reference().foreignTable).toBe(
      agentChatTraces
    );
    expect(watchersCfg.checks).toHaveLength(3);

    const leasesCfg = getTableConfig(agentConcurrencyLeases);
    expect(leasesCfg.name).toBe("agent_concurrency_leases");
    expect(leasesCfg.indexes).toHaveLength(2);
    expect(leasesCfg.checks).toHaveLength(1);

    const evalCfg = getTableConfig(agentEvalDatasetEntries);
    expect(evalCfg.name).toBe("agent_eval_dataset_entries");
    expect(evalCfg.foreignKeys).toHaveLength(1);
    expect(evalCfg.foreignKeys[0]?.reference().foreignTable).toBe(
      agentChatTraces
    );
    expect(evalCfg.checks).toHaveLength(1);
  });
});

describe("agent durable outcomes normalization helpers", () => {
  it("scrubs secrets, IBKR accounts, control chars, and enforces maxLength", () => {
    expect(
      scrubDurableText(
        "Bearer eyJhbGciOiJIUzI1NiJ9 sk-abc123456789 U1234567 DU9876543 api_key=mysecret\t\nok\u0007",
        200
      )
    ).toBe("[REDACTED] [REDACTED] [REDACTED] [REDACTED] api_key=[REDACTED] ok");
    expect(() => scrubDurableText("hello", 0)).toThrow(
      InvalidRepositoryInputError
    );
  });

  it("sanitizes primitive attributes, redacts secret keys, drops nested values, and caps at 16 keys", () => {
    expect(sanitizeDurableAttributes(undefined)).toEqual({});
    const many: Record<string, unknown> = {
      "   ": "blank-key-dropped",
      api_key: "secret-val",
      accountId: "U1234567",
      nested: { a: 1 },
      nanNum: Number.NaN,
      okBool: true,
      okNum: 42,
      okStr: "Bearer supersecrettoken123",
    };
    for (let i = 0; i < 20; i += 1) {
      many[`k${i}`] = i;
    }
    const clean = sanitizeDurableAttributes(many);
    expect(Object.keys(clean)).toHaveLength(16);
    expect(clean["api_key"]).toBe("[REDACTED]");
    expect(clean["accountId"]).toBe("[REDACTED]");
    expect(clean["nested"]).toBeUndefined();
    expect(clean["nanNum"]).toBeUndefined();
    expect(clean["okBool"]).toBe(true);
    expect(clean["okNum"]).toBe(42);
    expect(clean["okStr"]).toBe("[REDACTED]");

    const multibyte: Record<string, unknown> = {};
    for (let i = 0; i < 16; i += 1) {
      multibyte[`${"漢".repeat(90)}${i}`] = "漢".repeat(120);
    }
    const bounded = sanitizeDurableAttributes(multibyte);
    expect(Object.keys(bounded).length).toBeLessThan(16);
    expect(
      Buffer.byteLength(JSON.stringify(bounded), "utf8")
    ).toBeLessThanOrEqual(8192);

    // Compact JSON at exactly 8192 bytes expands past 8192 under Postgres jsonb::text
    // (": " and ", " spacing + scientific-notation decimal expansion).
    const boundary: Record<string, unknown> = {};
    for (let i = 0; i < 15; i += 1) {
      boundary[`${"漢".repeat(95)}${i.toString(16)}`] = "漢".repeat(73);
    }
    boundary[`${"漢".repeat(95)}f`] = "漢".repeat(78);
    expect(Buffer.byteLength(JSON.stringify(boundary), "utf8")).toBe(8192);
    const pgBounded = sanitizeDurableAttributes(boundary);
    expect(Object.keys(pgBounded)).toHaveLength(15);

    const sciBoundary: Record<string, unknown> = {
      flag: false,
      huge: 1e308,
    };
    const sciClean = sanitizeDurableAttributes(sciBoundary);
    expect(sciClean["huge"]).toBe(1e308);
    expect(sciClean["flag"]).toBe(false);
  });

  it("clamps [0, 1] scores and computes exponential decay accurately", () => {
    expect(clampDurableUnitScore(-0.5)).toBe(0);
    expect(clampDurableUnitScore(-0)).toBe(0);
    expect(clampDurableUnitScore(1.5)).toBe(1);
    expect(clampDurableUnitScore(0.123_456)).toBe(0.1235);
    expect(() => clampDurableUnitScore(Number.NaN)).toThrow(
      InvalidRepositoryInputError
    );

    expect(computeDurableDecayedScore(0.8, 1000, null)).toBe(0.8);
    expect(computeDurableDecayedScore(0.8, 0, 5000)).toBe(0.8);
    expect(computeDurableDecayedScore(0.8, -50, 5000)).toBe(0.8);
    expect(computeDurableDecayedScore(1, 10_000, 10_000)).toBe(0.5);
    expect(computeDurableDecayedScore(1, 20_000, 10_000)).toBe(0.25);
    expect(() =>
      computeDurableDecayedScore(0.5, Number.POSITIVE_INFINITY, 1000)
    ).toThrow(InvalidRepositoryInputError);
    expect(() => computeDurableDecayedScore(0.5, 1000, 0)).toThrow(
      InvalidRepositoryInputError
    );
  });

  it("classifies trajectories with exact precedence and validates thresholds", () => {
    expect(
      classifyDurableTrajectory({
        status: "error",
        outcomeStatus: "scored",
        outcomeScore: 0.99,
      })
    ).toBe("failure");
    expect(
      classifyDurableTrajectory({
        status: "ok",
        outcomeStatus: "expired",
        outcomeScore: 0.99,
      })
    ).toBe("failure");
    expect(
      classifyDurableTrajectory({
        status: "ok",
        outcomeStatus: "scored",
        outcomeScore: 0.4,
      })
    ).toBe("failure");
    expect(
      classifyDurableTrajectory({
        status: "open",
        outcomeStatus: "scored",
        outcomeScore: 0.9,
      })
    ).toBe("pending");
    expect(
      classifyDurableTrajectory({
        status: "ok",
        outcomeStatus: "pending",
        outcomeScore: null,
      })
    ).toBe("pending");
    expect(
      classifyDurableTrajectory({
        status: "ok",
        outcomeStatus: "scored",
        outcomeScore: 0.85,
      })
    ).toBe("golden");
    expect(
      classifyDurableTrajectory({
        status: "ok",
        outcomeStatus: "scored",
        outcomeScore: 0.65,
      })
    ).toBe("middling");
    expect(() =>
      classifyDurableTrajectory(
        { status: "ok", outcomeStatus: "scored", outcomeScore: 0.5 },
        { failureMaxScore: 0.8, goldenMinScore: 0.8 }
      )
    ).toThrow(InvalidRepositoryInputError);
  });

  it("hashes match keys and truncates multi-byte UTF-8 strings safely", () => {
    const hash = hashWatcherMatchKey("user.feedback", "msg-1");
    expect(hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(hash).not.toBe(hashWatcherMatchKey("user.feedback", "msg-2"));
    expect(() => hashWatcherMatchKey("   ", "msg-1")).toThrow(
      InvalidRepositoryInputError
    );
    expect(() => hashWatcherMatchKey("user.feedback", "   ")).toThrow(
      InvalidRepositoryInputError
    );

    expect(truncateUtf8Bytes("abc", 10)).toBe("abc");
    expect(truncateUtf8Bytes("€€€", 6)).toBe("€€");
    expect(truncateUtf8Bytes("€€€", 5)).toBe("€");
    expect(() => truncateUtf8Bytes("a", 0)).toThrow(
      InvalidRepositoryInputError
    );
  });
});

describe("createAgentDurableOutcomesRepository", () => {
  const fixedNow = () => new Date("2026-12-15T12:00:00.000Z");
  const seqIds = () => {
    let n = 0;
    return () => `id-${(n += 1)}`;
  };

  it("exposes agentDurableOutcomes on createRepositories", () => {
    const { db } = createQueuedDb([]);
    expect(createRepositories(db as never).agentDurableOutcomes).toBeDefined();
  });

  it("upserts traces with spans, caps >200 spans, syncs golden/failure/middling eval entries, and validates inputs", async () => {
    // Golden upsert with 201 spans (1 dropped) and string timestamp
    const goldenRow = sampleTraceRow({
      outcomeStatus: "scored",
      outcomeScore: 0.92,
      outcomeUpdatedAt: "2026-12-15T12:00:00.000Z",
      droppedSpans: 1,
    });
    const q1 = createQueuedDb([
      { op: "insert", result: [goldenRow] },
      { op: "delete", result: [] },
      { op: "insert", result: [] },
      { op: "insert", result: [] },
    ]);
    const repo1 = createAgentDurableOutcomesRepository(q1.db, {
      now: fixedNow,
      generateId: seqIds(),
    });
    const spans201 = Array.from({ length: 201 }, (_, idx) => ({
      spanId: `sp-${idx}`,
      kind: "step" as const,
      name: `step.${idx}`,
      startOffsetMs: idx,
      status: "ok" as const,
    }));
    const saved = await repo1.upsertTrace({
      traceId: "tr-1",
      sessionId: "   ",
      name: "assistant.turn",
      startedAt: "2026-12-15T12:00:00.000Z",
      status: "ok",
      outcome: { status: "scored", score: 0.92, reason: "great" },
      spans: spans201,
    });
    expect(saved.spans).toHaveLength(200);
    expect(saved.droppedSpans).toBe(1);
    expect(saved.outcome.score).toBe(0.92);
    expect(q1.consumed()).toBe(4);

    // Pending upsert with 0 spans deletes stale eval row (no span insert)
    const pendingRow = sampleTraceRow({ outcomeStatus: "pending" });
    const q2 = createQueuedDb([
      { op: "insert", result: [pendingRow] },
      { op: "delete", result: [] },
      { op: "delete", result: [] },
      // default generateId path on failure upsert
      { op: "insert", result: [sampleTraceRow({ status: "error" })] },
      { op: "delete", result: [] },
      { op: "insert", result: [] },
    ]);
    const repo2 = createAgentDurableOutcomesRepository(q2.db);
    const savedPending = await repo2.upsertTrace({
      traceId: "tr-1",
      name: "assistant.turn",
      startedAt: new Date("2026-12-15T12:00:00.000Z"),
      status: "ok",
      outcome: {
        status: "pending",
        updatedAt: new Date("2026-12-15T12:00:00.000Z"),
      },
    });
    expect(savedPending.spans).toEqual([]);
    const savedErr = await repo2.upsertTrace({
      traceId: "tr-1",
      name: "assistant.turn",
      startedAt: new Date("2026-12-15T12:00:00.000Z"),
      status: "error",
    });
    expect(savedErr.status).toBe("error");
    expect(q2.consumed()).toBe(6);

    // Validation errors
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        parentTraceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: "not-a-date",
        status: "ok",
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "bad" as never,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
        outcome: { status: "scored" },
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
        outcome: { status: "weird" as never },
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
        inputTokens: -1,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
        durationMs: -5,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
        spans: [
          {
            spanId: "sp-dup",
            kind: "model",
            name: "a",
            startOffsetMs: 0,
            status: "ok",
          },
          {
            spanId: "sp-dup",
            kind: "model",
            name: "b",
            startOffsetMs: 1,
            status: "ok",
          },
        ],
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
        spans: [
          {
            spanId: "sp-self",
            parentSpanId: "sp-self",
            kind: "model",
            name: "a",
            startOffsetMs: 0,
            status: "ok",
          },
        ],
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo2.upsertTrace({
        traceId: "tr-1",
        name: "assistant.turn",
        startedAt: fixedNow(),
        status: "ok",
        spans: [
          {
            spanId: "sp-bad-kind",
            kind: "unknown" as never,
            name: "a",
            startOffsetMs: 0,
            status: "ok",
          },
        ],
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);

    // DB error mappings (23505, 23514, generic)
    const err23505 = createQueuedDb([
      { op: "insert", error: { code: "23505" } },
    ]);
    await expect(
      createAgentDurableOutcomesRepository(err23505.db).upsertTrace({
        traceId: "tr-1",
        name: "a",
        startedAt: fixedNow(),
        status: "ok",
      })
    ).rejects.toBeInstanceOf(DatabaseConflictError);

    const err23514 = createQueuedDb([
      { op: "insert", error: { code: "23514" } },
    ]);
    await expect(
      createAgentDurableOutcomesRepository(err23514.db).upsertTrace({
        traceId: "tr-1",
        name: "a",
        startedAt: fixedNow(),
        status: "ok",
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);

    const errGeneric = createQueuedDb([
      { op: "insert", error: new Error("boom") },
    ]);
    await expect(
      createAgentDurableOutcomesRepository(errGeneric.db).upsertTrace({
        traceId: "tr-1",
        name: "a",
        startedAt: fixedNow(),
        status: "ok",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("reads traces by id and lists traces with filters, spans grouping, and DB error mapping", async () => {
    const q = createQueuedDb([
      { op: "select", result: [] },
      { op: "select", result: [sampleTraceRow()] },
      {
        op: "select",
        result: [
          sampleSpanRow(),
          sampleSpanRow({ spanId: "sp-2", spanOrder: 1 }),
        ],
      },
      { op: "select", result: [sampleTraceRow()] },
      { op: "select", result: [] },
      {
        op: "select",
        result: [sampleTraceRow(), sampleTraceRow({ traceId: "tr-2" })],
      },
      { op: "select", result: [sampleSpanRow()] },
      { op: "select", result: [] },
      { op: "select", error: new Error("read-fail") },
      { op: "select", error: new Error("list-fail") },
    ]);
    const repo = createAgentDurableOutcomesRepository(q.db, { now: fixedNow });

    expect(await repo.getTrace("missing")).toBeNull();
    const found = await repo.getTrace("tr-1");
    expect(found?.spans).toHaveLength(2);
    const foundNoSpans = await repo.getTrace("tr-1");
    expect(foundNoSpans?.spans).toEqual([]);

    const listed = await repo.listTraces({
      sessionId: "sess-1",
      variant: "control",
      outcomeStatus: "pending",
      limit: 10,
    });
    expect(listed).toHaveLength(2);
    expect(listed[0]?.spans).toHaveLength(1);
    expect(listed[1]?.spans).toEqual([]);

    expect(await repo.listTraces()).toEqual([]);
    await expect(repo.listTraces({ limit: 0 })).rejects.toBeInstanceOf(
      InvalidRepositoryInputError
    );
    await expect(repo.getTrace("tr-1")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.listTraces()).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
  });

  it("records manual outcomes, settles open watchers and outbox rows, and handles missing trace/errors", async () => {
    const scoredRow = sampleTraceRow({
      outcomeStatus: "scored",
      outcomeScore: 0.9,
      outcomeReason: "verified",
      outcomeUpdatedAt: fixedNow(),
    });
    const expiredRow = sampleTraceRow({
      outcomeStatus: "expired",
      outcomeScore: 0.1,
      outcomeReason: null,
      outcomeUpdatedAt: fixedNow(),
    });
    const q = createQueuedDb([
      // missing trace
      { op: "select", result: [] },
      // trace with open watcher -> scored
      { op: "select", result: [sampleTraceRow()] },
      { op: "update", result: [scoredRow] },
      { op: "select", result: [sampleWatcherRow()] },
      { op: "update", result: [] },
      { op: "update", result: [] },
      { op: "insert", result: [] },
      { op: "select", result: [] },
      // trace with open watcher -> expired (no reason)
      { op: "select", result: [sampleTraceRow()] },
      { op: "update", result: [expiredRow] },
      { op: "select", result: [sampleWatcherRow()] },
      { op: "update", result: [] },
      { op: "update", result: [] },
      { op: "insert", result: [] },
      { op: "select", result: [] },
      // pending outcome settles open watcher using absentScore & no eval row
      { op: "select", result: [sampleTraceRow()] },
      { op: "update", result: [sampleTraceRow()] },
      { op: "select", result: [sampleWatcherRow()] },
      { op: "update", result: [] },
      { op: "update", result: [] },
      { op: "delete", result: [] },
      { op: "select", result: [] },
      // trace with zero open watchers
      { op: "select", result: [sampleTraceRow()] },
      { op: "update", result: [scoredRow] },
      { op: "select", result: [] },
      { op: "insert", result: [] },
      { op: "select", result: [] },
      // DB error
      { op: "select", error: new Error("fail") },
    ]);
    const repo = createAgentDurableOutcomesRepository(q.db, {
      now: fixedNow,
      generateId: seqIds(),
    });

    expect(
      await repo.recordOutcome({
        traceId: "missing",
        status: "scored",
        score: 1,
      })
    ).toBeNull();
    const res1 = await repo.recordOutcome({
      traceId: "tr-1",
      status: "scored",
      score: 0.9,
      reason: "verified",
    });
    expect(res1?.outcome.score).toBe(0.9);
    const res2 = await repo.recordOutcome({
      traceId: "tr-1",
      status: "expired",
      score: 0.1,
    });
    expect(res2?.outcome.status).toBe("expired");
    const res3 = await repo.recordOutcome({
      traceId: "tr-1",
      status: "pending",
    });
    expect(res3?.outcome.score).toBeNull();
    const res4 = await repo.recordOutcome({
      traceId: "tr-1",
      status: "scored",
      score: 0.9,
    });
    expect(res4?.outcome.status).toBe("scored");
    await expect(
      repo.recordOutcome({ traceId: "tr-1", status: "scored", score: 0.5 })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("registers watchers, rejects duplicate open watchers, lists watchers, and maps errors", async () => {
    const q = createQueuedDb([
      // missing trace
      { op: "select", result: [] },
      // existing open watcher conflict
      { op: "select", result: [sampleTraceRow()] },
      { op: "select", result: [{ watcherId: "w-existing" }] },
      // happy register
      { op: "select", result: [sampleTraceRow()] },
      { op: "select", result: [] },
      { op: "insert", result: [] },
      { op: "insert", result: [sampleWatcherRow()] },
      { op: "update", result: [sampleTraceRow()] },
      { op: "delete", result: [] },
      // listWatchers with filters & without filters
      {
        op: "select",
        result: [
          sampleWatcherRow({
            resolvedAt: fixedNow(),
            finalScore: 0.5,
            status: "resolved",
          }),
        ],
      },
      { op: "select", result: [] },
      // listWatchers DB error
      { op: "select", error: new Error("list-w-fail") },
    ]);
    const repo = createAgentDurableOutcomesRepository(q.db, {
      now: fixedNow,
      generateId: seqIds(),
    });

    await expect(
      repo.registerWatcher({
        traceId: "tr-1",
        eventType: "ev",
        matchKey: "k",
        timeoutMs: 0,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo.registerWatcher({
        traceId: "tr-1",
        eventType: "ev",
        matchKey: "k",
        timeoutMs: 0.5,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo.registerWatcher({
        traceId: "tr-1",
        eventType: "ev",
        matchKey: "k",
        timeoutMs: 1000,
        decayHalfLifeMs: -1,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);

    expect(
      await repo.registerWatcher({
        traceId: "missing",
        eventType: "ev",
        matchKey: "k",
        timeoutMs: 1000,
      })
    ).toBeNull();
    await expect(
      repo.registerWatcher({
        traceId: "tr-1",
        eventType: "ev",
        matchKey: "k",
        timeoutMs: 1000,
      })
    ).rejects.toBeInstanceOf(DatabaseConflictError);

    const created = await repo.registerWatcher({
      traceId: "tr-1",
      eventType: "user.feedback",
      matchKey: "k1",
      timeoutMs: 60_000,
      decayHalfLifeMs: 30_000,
      absentScore: 0.2,
    });
    expect(created?.status).toBe("open");

    const listed = await repo.listWatchers({
      status: "resolved",
      traceId: "tr-1",
      eventType: "user.feedback",
      limit: 5,
    });
    expect(listed[0]?.finalScore).toBe(0.5);
    expect(await repo.listWatchers()).toEqual([]);
    await expect(repo.listWatchers()).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
  });

  it("receives outcome events for empty, live, and overdue watchers", async () => {
    const liveWatcher = sampleWatcherRow({
      watcherId: "w-live",
      traceId: "tr-live",
      registeredAt: new Date("2026-12-15T12:00:00.000Z"),
      expiresAt: new Date("2026-12-15T12:05:00.000Z"),
      decayHalfLifeMs: 60_000,
    });
    const overdueWatcher = sampleWatcherRow({
      watcherId: "w-overdue",
      traceId: "tr-overdue",
      registeredAt: new Date("2026-12-15T11:50:00.000Z"),
      expiresAt: new Date("2026-12-15T11:55:00.000Z"),
      absentScore: 0.1,
    });

    const q = createQueuedDb([
      // 1. no candidates
      { op: "select", result: [] },
      // 2. candidates found, but lockedWatchers empty (race)
      { op: "select", result: [{ traceId: "tr-1" }] },
      { op: "select", result: [] },
      { op: "select", result: [] },
      // 3. one live + one overdue watcher
      {
        op: "select",
        result: [{ traceId: "tr-overdue" }, { traceId: "tr-live" }],
      },
      { op: "select", result: [] },
      { op: "select", result: [liveWatcher, overdueWatcher] },
      { op: "update", result: [] },
      // live watcher update + trace update + eval sync (middling -> delete)
      {
        op: "update",
        result: [
          sampleWatcherRow({
            watcherId: "w-live",
            status: "resolved",
            resolvedAt: new Date("2026-12-15T12:01:00.000Z"),
            finalScore: 0.5,
          }),
        ],
      },
      {
        op: "update",
        result: [
          sampleTraceRow({
            traceId: "tr-live",
            outcomeStatus: "scored",
            outcomeScore: 0.5,
          }),
        ],
      },
      { op: "delete", result: [] },
      // overdue watcher update + trace update + eval sync (failure -> insert)
      {
        op: "update",
        result: [
          sampleWatcherRow({
            watcherId: "w-overdue",
            status: "expired",
            resolvedAt: new Date("2026-12-15T12:01:00.000Z"),
            finalScore: 0.1,
            reason: "outcome_timeout",
          }),
        ],
      },
      {
        op: "update",
        result: [
          sampleTraceRow({
            traceId: "tr-overdue",
            outcomeStatus: "expired",
            outcomeScore: 0.1,
          }),
        ],
      },
      { op: "insert", result: [] },
      // 4. DB error
      { op: "select", error: new Error("ev-fail") },
    ]);

    const repo = createAgentDurableOutcomesRepository(q.db, {
      now: () => new Date("2026-12-15T12:01:00.000Z"),
      generateId: seqIds(),
    });

    expect(
      await repo.receiveOutcomeEvent({
        eventType: "user.feedback",
        matchKey: "k",
        rawScore: 1,
      })
    ).toEqual({ resolved: [], expired: [] });

    expect(
      await repo.receiveOutcomeEvent({
        eventType: "user.feedback",
        matchKey: "k",
        rawScore: 1,
        occurredAt: "2026-12-15T12:01:00.000Z",
      })
    ).toEqual({ resolved: [], expired: [] });

    const settled = await repo.receiveOutcomeEvent({
      eventType: "user.feedback",
      matchKey: "k",
      rawScore: 1,
      reason: "thumbs_up",
    });
    expect(settled.resolved).toHaveLength(1);
    expect(settled.expired).toHaveLength(1);

    await expect(
      repo.receiveOutcomeEvent({
        eventType: "user.feedback",
        matchKey: "k",
        rawScore: 1,
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("drains due outbox timeouts across expired, alreadySettled, leaseLost, retry backoff, and dead-letter paths", async () => {
    const q = createQueuedDb([
      // Txn A claim returns 5 rows covering all branches
      {
        op: "execute",
        result: {
          rows: [
            {
              id: "ob-exp",
              aggregate_id: "w-exp",
              payload: { traceId: "tr-exp" },
              fence: 1,
              attempt_count: 1,
            },
            {
              id: "ob-settled",
              aggregate_id: "w-settled",
              payload: null,
              fence: 1,
              attempt_count: 1,
            },
            {
              id: "ob-blank-payload",
              aggregate_id: "w-blank",
              payload: { traceId: "   " },
              fence: 1,
              attempt_count: 1,
            },
            {
              id: "ob-lost",
              aggregate_id: "w-lost",
              payload: { traceId: "tr-lost" },
              fence: 1,
              attempt_count: 1,
            },
            {
              id: "ob-retry",
              aggregate_id: "w-retry",
              payload: { traceId: "tr-retry" },
              fence: 1,
              attempt_count: 2,
            },
            {
              id: "ob-dead",
              aggregate_id: "w-dead",
              payload: { traceId: "tr-dead" },
              fence: 1,
              attempt_count: 5,
            },
          ],
        },
      },
      // Row 1: expired
      { op: "select", result: [{ traceId: "tr-exp" }] },
      {
        op: "select",
        result: [sampleWatcherRow({ watcherId: "w-exp", traceId: "tr-exp" })],
      },
      { op: "update", result: [{ id: "ob-exp" }] },
      { op: "update", result: [] },
      {
        op: "update",
        result: [
          sampleTraceRow({
            traceId: "tr-exp",
            outcomeStatus: "expired",
            outcomeScore: 0.2,
          }),
        ],
      },
      { op: "insert", result: [] },
      // Row 2: alreadySettled (null payload -> skips trace lock; watcher undefined)
      { op: "select", result: [] },
      { op: "update", result: [{ id: "ob-settled" }] },
      // Row 2b: alreadySettled (blank traceId in object payload -> skips trace lock)
      { op: "select", result: [] },
      { op: "update", result: [{ id: "ob-blank-payload" }] },
      // Row 3: leaseLost (fenced update returns 0 rows)
      { op: "select", result: [{ traceId: "tr-lost" }] },
      { op: "select", result: [sampleWatcherRow({ watcherId: "w-lost" })] },
      { op: "update", result: [] },
      // Row 4: failed with retry backoff (Error with blank message -> fallback text)
      { op: "select", error: new Error("   ") },
      { op: "update", result: [] },
      // Row 5: failed hitting maxAttempts -> dead_at set (non-Error thrown)
      { op: "select", error: "fatal-token Bearer sk-secret-123456789" },
      { op: "update", result: [] },
    ]);

    const repo = createAgentDurableOutcomesRepository(q.db, {
      now: fixedNow,
      generateId: seqIds(),
    });
    const res = await repo.drainDueWatcherTimeouts({
      leaseOwner: "worker-1",
      limit: 10,
      maxAttempts: 5,
    });
    expect(res).toEqual({
      claimed: 6,
      expired: 1,
      alreadySettled: 2,
      failed: 2,
      leaseLost: 1,
    });
    expect(q.consumed()).toBe(18);

    // Claim error propagates as DatabasePersistenceError
    const qErr = createQueuedDb([
      { op: "execute", error: new Error("claim-boom") },
    ]);
    await expect(
      createAgentDurableOutcomesRepository(qErr.db).drainDueWatcherTimeouts()
    ).rejects.toBeInstanceOf(DatabasePersistenceError);

    // Fallback outbox update error in Txn B propagates as DatabasePersistenceError
    const qSettleErr = createQueuedDb([
      {
        op: "execute",
        result: {
          rows: [
            {
              id: "oe-fail",
              aggregate_id: "w-fail",
              payload: { watcherId: "w-fail", traceId: "tr-fail" },
              fence: 1,
              attempt_count: 1,
            },
          ],
        },
      },
      { op: "execute", error: new Error("txn-b-dropped") },
      { op: "update", error: new Error("fallback-update-boom") },
    ]);
    await expect(
      createAgentDurableOutcomesRepository(
        qSettleErr.db
      ).drainDueWatcherTimeouts()
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("acquires and releases cross-isolate concurrency leases and handles errors", async () => {
    const q = createQueuedDb([
      // Acquire admitted
      { op: "execute", result: { rows: [] } },
      { op: "execute", result: { rows: [] } },
      { op: "delete", result: [] },
      { op: "select", result: [{ leaseId: "l-existing" }] },
      {
        op: "insert",
        result: [
          {
            leaseId: "id-1",
            scopeKey: "assistant:u1",
            holderId: "req-1",
            acquiredAt: fixedNow(),
            expiresAt: new Date("2026-12-15T12:10:00.000Z"),
          },
        ],
      },
      // Acquire refused (at cap)
      { op: "execute", result: { rows: [] } },
      { op: "execute", result: { rows: [] } },
      { op: "delete", result: [] },
      { op: "select", result: [{ leaseId: "l-1" }, { leaseId: "l-2" }] },
      // Acquire DB error
      { op: "execute", error: new Error("lock-timeout") },
      // Release true, false, error
      { op: "delete", result: [{ leaseId: "id-1" }] },
      { op: "delete", result: [] },
      { op: "delete", error: new Error("rel-fail") },
    ]);
    const repo = createAgentDurableOutcomesRepository(q.db, {
      now: fixedNow,
      generateId: seqIds(),
    });

    const acquired = await repo.acquireConcurrencyLease({
      scopeKey: "assistant:u1",
      holderId: "req-1",
      maxConcurrent: 2,
      leaseTtlMs: 600_000,
    });
    expect(acquired?.leaseId).toBe("id-1");

    const refused = await repo.acquireConcurrencyLease({
      scopeKey: "assistant:u1",
      holderId: "req-2",
      maxConcurrent: 2,
      leaseTtlMs: 600_000,
    });
    expect(refused).toBeNull();

    await expect(
      repo.acquireConcurrencyLease({
        scopeKey: "assistant:u1",
        holderId: "req-3",
        maxConcurrent: 2,
        leaseTtlMs: 600_000,
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);

    expect(await repo.releaseConcurrencyLease("id-1")).toBe(true);
    expect(await repo.releaseConcurrencyLease("id-1")).toBe(false);
    await expect(repo.releaseConcurrencyLease("id-1")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
  });

  it("lists and annotates eval dataset entries and prunes retention", async () => {
    const entryRow = {
      id: "ev-1",
      traceId: "tr-1",
      bucket: "golden" as const,
      curatedNote: "anchor",
      createdAt: fixedNow(),
      updatedAt: fixedNow(),
    };
    const q = createQueuedDb([
      // listEvalDataset with all filters
      { op: "select", result: [{ entry: entryRow, trace: sampleTraceRow() }] },
      {
        op: "execute",
        result: {
          rows: [
            { bucket: "golden", total: 3 },
            { bucket: "failure", total: "2" },
            { bucket: "other", total: "bad" },
          ],
        },
      },
      { op: "select", result: [] },
      // listEvalDataset unfiltered + non-finite count
      { op: "select", result: [] },
      { op: "execute", result: { rows: [{ bucket: "golden", total: "NaN" }] } },
      // listEvalDataset error
      { op: "select", error: new Error("eval-list-fail") },
      // annotateEvalEntry missing, found, error
      { op: "update", result: [] },
      { op: "update", result: [entryRow] },
      { op: "select", result: [sampleTraceRow()] },
      { op: "select", result: [] },
      { op: "update", error: new Error("annot-fail") },
      // pruneRetention success, error
      { op: "delete", result: [{ leaseId: "l-1" }] },
      { op: "execute", result: { rows: [{ watcher_id: "w-1" }] } },
      { op: "execute", result: { rows: [{ trace_id: "tr-old" }] } },
      { op: "delete", error: new Error("prune-fail") },
    ]);
    const repo = createAgentDurableOutcomesRepository(q.db, { now: fixedNow });

    const page = await repo.listEvalDataset({
      bucket: "golden",
      agentName: "assistant.turn",
      variant: "control",
      promptVersion: "assistant-prompt-v1",
      limit: 20,
    });
    expect(page.counts).toEqual({ golden: 3, failure: 2 });
    expect(page.entries).toHaveLength(1);

    const emptyPage = await repo.listEvalDataset();
    expect(emptyPage.counts).toEqual({ golden: 0, failure: 0 });

    await expect(repo.listEvalDataset()).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );

    expect(
      await repo.annotateEvalEntry({ traceId: "missing", curatedNote: "note" })
    ).toBeNull();
    const annotated = await repo.annotateEvalEntry({
      traceId: "tr-1",
      curatedNote: "anchor",
    });
    expect(annotated?.curatedNote).toBe("anchor");
    await expect(
      repo.annotateEvalEntry({ traceId: "tr-1", curatedNote: null })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);

    expect(await repo.pruneRetention({ retentionDays: 30 })).toEqual({
      prunedLeases: 1,
      prunedWatchers: 1,
      prunedTraces: 1,
    });
    await expect(repo.pruneRetention()).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
  });
});
