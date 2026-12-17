import type { SafeAuthSession } from "@darkfactory/auth/server";
import {
  type AgentDurableOutcomesRepository,
  clampDurableUnitScore,
  classifyDurableTrajectory,
  computeDurableDecayedScore,
  DatabaseConflictError,
  DatabasePersistenceError,
  type DurableChatTraceRecord,
  type DurableEvalDatasetEntryRecord,
  type DurableOutcomeWatcherRecord,
  InvalidRepositoryInputError,
  type Repositories,
} from "@darkfactory/db/server";
import {
  clampUnitScore,
  classifyTrajectory,
  computeDecayedScore,
} from "@darkfactory/observability/agent-assurances";
import type { ChatTrace } from "@darkfactory/observability/chat-trace";
import { call, ORPCError } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "./client.ts";
import {
  DurableEvalDatasetAnnotateInputSchema,
  DurableTracesListInputSchema,
  DurableWatcherRegisterInputSchema,
} from "./contracts/observability-durable.ts";
import { createApiContext } from "./server/context.ts";
import {
  handleApiRequest,
  isAgentApiKeyProcedurePath,
} from "./server/handler.ts";
import { observabilityDurableRouter } from "./server/observability-durable.ts";

const at = new Date("2026-12-15T12:00:00.000Z");

const sessionFor = (email: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId: email },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-12-29T12:00:00.000Z"),
    id: `sess-${email}`,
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

const sampleTrace = (
  overrides: Partial<DurableChatTraceRecord> = {}
): DurableChatTraceRecord => ({
  traceId: "tr-1",
  sessionId: "sess-1",
  parentTraceId: null,
  name: "assistant.turn",
  requestId: "req-1",
  model: "anthropic/claude-opus",
  promptVersion: "assistant-prompt-v1",
  toolsetVersion: "assistant-tools-v1",
  variant: "control",
  startedAt: "2026-12-15T12:00:00.000Z",
  durationMs: 420,
  status: "ok",
  outcome: {
    status: "scored",
    score: 0.9,
    reason: "verified",
    updatedAt: "2026-12-15T12:00:01.000Z",
  },
  inputTokens: 100,
  outputTokens: 50,
  errorCode: null,
  droppedSpans: 0,
  attributes: { mode: "act" },
  spans: [
    {
      spanId: "sp-1",
      parentSpanId: null,
      kind: "model",
      name: "model.call.1",
      startOffsetMs: 5,
      durationMs: 400,
      status: "ok",
      inputTokens: 100,
      outputTokens: 50,
      errorCode: null,
      attributes: { retries: 0 },
    },
  ],
  ...overrides,
});

const sampleWatcher = (
  overrides: Partial<DurableOutcomeWatcherRecord> = {}
): DurableOutcomeWatcherRecord => ({
  watcherId: "w-1",
  traceId: "tr-1",
  eventType: "user.feedback",
  registeredAt: "2026-12-15T12:00:00.000Z",
  expiresAt: "2026-12-15T12:05:00.000Z",
  decayHalfLifeMs: 30_000,
  absentScore: 0.1,
  status: "open",
  resolvedAt: null,
  finalScore: null,
  reason: null,
  outboxEventId: "ob-1",
  ...overrides,
});

const sampleEvalEntry = (
  overrides: Partial<DurableEvalDatasetEntryRecord> = {}
): DurableEvalDatasetEntryRecord => ({
  id: "ev-1",
  traceId: "tr-1",
  bucket: "golden",
  curatedNote: "anchor",
  createdAt: "2026-12-15T12:00:00.000Z",
  updatedAt: "2026-12-15T12:00:01.000Z",
  trace: sampleTrace(),
  ...overrides,
});

const createMockRepo = (
  overrides: Partial<AgentDurableOutcomesRepository> = {}
): AgentDurableOutcomesRepository => ({
  upsertTrace: vi.fn(),
  getTrace: vi.fn().mockResolvedValue(sampleTrace()),
  listTraces: vi.fn().mockResolvedValue([sampleTrace()]),
  recordOutcome: vi.fn().mockResolvedValue(sampleTrace()),
  registerWatcher: vi.fn().mockResolvedValue(sampleWatcher()),
  listWatchers: vi.fn().mockResolvedValue([sampleWatcher()]),
  receiveOutcomeEvent: vi.fn().mockResolvedValue({
    resolved: [
      sampleWatcher({
        status: "resolved",
        resolvedAt: "2026-12-15T12:01:00.000Z",
        finalScore: 0.75,
      }),
    ],
    expired: [
      sampleWatcher({
        watcherId: "w-2",
        status: "expired",
        resolvedAt: "2026-12-15T12:01:00.000Z",
        finalScore: 0.1,
      }),
    ],
  }),
  drainDueWatcherTimeouts: vi.fn().mockResolvedValue({
    claimed: 2,
    expired: 1,
    alreadySettled: 1,
    failed: 0,
    leaseLost: 0,
  }),
  acquireConcurrencyLease: vi.fn(),
  releaseConcurrencyLease: vi.fn(),
  listEvalDataset: vi.fn().mockResolvedValue({
    entries: [sampleEvalEntry()],
    counts: { golden: 1, failure: 0 },
  }),
  annotateEvalEntry: vi.fn().mockResolvedValue(sampleEvalEntry()),
  pruneRetention: vi.fn(),
  ...overrides,
});

const makeContext = (
  options: {
    email?: string;
    viewer?: boolean;
    repo?: AgentDurableOutcomesRepository | undefined;
    recordMetric?: (m: unknown) => void;
  } = {}
) => {
  const email = options.email ?? "operator@vertex.test";
  const isViewer = options.viewer === true;
  const repositories = ("repo" in options
    ? { agentDurableOutcomes: options.repo }
    : { agentDurableOutcomes: createMockRepo() }) as unknown as Repositories;
  return createApiContext(new Request("https://vertex.test/api/orpc"), {
    capabilities: {
      ai: false,
      analytics: false,
      emailDelivery: false,
      telemetryExport: false,
    },
    operatorEmails: ["operator@vertex.test"],
    agentViewerEmails: isViewer ? [email] : [],
    repositories,
    requireSession: () => Promise.resolve(sessionFor(email)),
    requireRole: () => Promise.resolve(sessionFor(email)),
    ...(options.recordMetric === undefined
      ? {}
      : {
          span: {
            addEvent: vi.fn(),
            end: vi.fn(),
            recordException: vi.fn(),
            recordMetric: options.recordMetric,
            setAttributes: vi.fn(),
          } as never,
        }),
  });
};

describe("observabilityDurableContract & observabilityDurableRouter", () => {
  it("validates strict input schemas", () => {
    expect(DurableTracesListInputSchema.parse({ limit: "25" })).toEqual({
      limit: 25,
    });
    expect(
      DurableWatcherRegisterInputSchema.safeParse({
        traceId: "tr-1",
        eventType: "ev",
        matchKey: "k",
        timeoutMs: 1000,
        extra: true,
      }).success
    ).toBe(false);
    expect(
      DurableEvalDatasetAnnotateInputSchema.parse({
        traceId: "tr-1",
        curatedNote: null,
      })
    ).toEqual({ traceId: "tr-1", curatedNote: null });
  });

  it("refuses read-only agent viewers and missing repository storage", async () => {
    const viewerCtx = makeContext({
      email: "viewer@vertex.test",
      viewer: true,
    });
    await expect(
      call(observabilityDurableRouter.traces.list, {}, { context: viewerCtx })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const noStorageCtx = makeContext({ repo: undefined });
    await expect(
      call(
        observabilityDurableRouter.traces.list,
        {},
        { context: noStorageCtx }
      )
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
  });

  it("lists traces with trajectory and variant summaries across all buckets and variants", async () => {
    const repo = createMockRepo({
      listTraces: vi.fn().mockResolvedValue([
        sampleTrace({
          traceId: "tr-golden",
          variant: "canary",
          status: "ok",
          outcome: {
            status: "scored",
            score: 0.9,
            reason: null,
            updatedAt: "2026-12-15T12:00:01.000Z",
          },
        }),
        sampleTrace({
          traceId: "tr-mid",
          variant: "canary",
          status: "ok",
          outcome: {
            status: "scored",
            score: 0.6,
            reason: null,
            updatedAt: "2026-12-15T12:00:01.000Z",
          },
        }),
        sampleTrace({
          traceId: "tr-exp",
          variant: "control",
          status: "error",
          outcome: {
            status: "expired",
            score: 0.1,
            reason: "outcome_timeout",
            updatedAt: "2026-12-15T12:00:01.000Z",
          },
        }),
        sampleTrace({
          traceId: "tr-pend",
          variant: null,
          status: "ok",
          outcome: {
            status: "pending",
            score: null,
            reason: null,
            updatedAt: null,
          },
        }),
      ]),
    });
    const out = await call(
      observabilityDurableRouter.traces.list,
      { limit: 10 },
      { context: makeContext({ repo }) }
    );
    expect(out.trajectorySummary).toEqual({
      golden: 1,
      failure: 1,
      middling: 1,
      pending: 1,
      total: 4,
    });
    expect(out.variantSummaries).toEqual([
      {
        variant: "canary",
        total: 2,
        scored: 2,
        expired: 0,
        pending: 0,
        errors: 0,
        meanScore: 0.75,
        minScore: 0.6,
        maxScore: 0.9,
      },
      {
        variant: "control",
        total: 1,
        scored: 0,
        expired: 1,
        pending: 0,
        errors: 1,
        meanScore: 0.1,
        minScore: 0.1,
        maxScore: 0.1,
      },
      {
        variant: "unassigned",
        total: 1,
        scored: 0,
        expired: 0,
        pending: 1,
        errors: 0,
        meanScore: null,
        minScore: null,
        maxScore: null,
      },
    ]);
  });

  it("gets a trace and throws NOT_FOUND when missing", async () => {
    const found = await call(
      observabilityDurableRouter.traces.get,
      { traceId: "tr-1" },
      { context: makeContext() }
    );
    expect(found.trace.traceId).toBe("tr-1");

    const missingRepo = createMockRepo({
      getTrace: vi.fn().mockResolvedValue(null),
    });
    await expect(
      call(
        observabilityDurableRouter.traces.get,
        { traceId: "missing" },
        { context: makeContext({ repo: missingRepo }) }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("registers, lists, delivers events (emitting outcome metrics), and drains watchers", async () => {
    const metrics: unknown[] = [];
    const ctx = makeContext({ recordMetric: (m) => metrics.push(m) });

    const reg = await call(
      observabilityDurableRouter.watchers.register,
      {
        traceId: "tr-1",
        eventType: "user.feedback",
        matchKey: "k1",
        timeoutMs: 60_000,
      },
      { context: ctx }
    );
    expect(reg.watcher.watcherId).toBe("w-1");

    const listed = await call(
      observabilityDurableRouter.watchers.list,
      { status: "open" },
      { context: ctx }
    );
    expect(listed.watchers).toHaveLength(1);

    const ev = await call(
      observabilityDurableRouter.watchers.receiveEvent,
      {
        eventType: "user.feedback",
        matchKey: "k1",
        rawScore: 0.8,
      },
      { context: ctx }
    );
    expect(ev.resolved).toHaveLength(1);
    expect(ev.expired).toHaveLength(1);
    expect(metrics).toEqual([
      {
        name: "agent.outcome_score",
        kind: "histogram",
        value: 0.75,
        attributes: { outcomeStatus: "scored" },
      },
      {
        name: "agent.outcome_score",
        kind: "histogram",
        value: 0.1,
        attributes: { outcomeStatus: "expired" },
      },
    ]);

    // Null finalScore watcher skips metric emission cleanly
    const nullScoreRepo = createMockRepo({
      receiveOutcomeEvent: vi.fn().mockResolvedValue({
        resolved: [sampleWatcher({ finalScore: null })],
        expired: [],
      }),
    });
    const metrics2: unknown[] = [];
    await call(
      observabilityDurableRouter.watchers.receiveEvent,
      { eventType: "ev", matchKey: "k", rawScore: 0.5 },
      {
        context: makeContext({
          repo: nullScoreRepo,
          recordMetric: (m) => metrics2.push(m),
        }),
      }
    );
    expect(metrics2).toHaveLength(0);

    const drain = await call(
      observabilityDurableRouter.watchers.drainDue,
      { limit: 10 },
      { context: ctx }
    );
    expect(drain.expired).toBe(1);

    // Missing trace on register -> NOT_FOUND
    const missingRepo = createMockRepo({
      registerWatcher: vi.fn().mockResolvedValue(null),
    });
    await expect(
      call(
        observabilityDurableRouter.watchers.register,
        {
          traceId: "missing",
          eventType: "ev",
          matchKey: "k",
          timeoutMs: 1000,
        },
        { context: makeContext({ repo: missingRepo }) }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lists and annotates eval dataset entries and maps repository errors", async () => {
    const ctx = makeContext();
    const list = await call(
      observabilityDurableRouter.evalDataset.list,
      { bucket: "golden" },
      { context: ctx }
    );
    expect(list.counts.golden).toBe(1);
    expect(list.entries[0]?.traceId).toBe("tr-1");

    const annotated = await call(
      observabilityDurableRouter.evalDataset.annotate,
      { traceId: "tr-1", curatedNote: "keep" },
      { context: ctx }
    );
    expect(annotated.entry.curatedNote).toBe("anchor");

    const missingAnnotRepo = createMockRepo({
      annotateEvalEntry: vi.fn().mockResolvedValue(null),
    });
    await expect(
      call(
        observabilityDurableRouter.evalDataset.annotate,
        { traceId: "missing", curatedNote: "x" },
        { context: makeContext({ repo: missingAnnotRepo }) }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Error mapping: VALIDATION_ERROR, CONFLICT, STORAGE_ERROR, and unexpected rethrow
    const errValidation = createMockRepo({
      registerWatcher: vi
        .fn()
        .mockRejectedValue(new InvalidRepositoryInputError("bad input")),
    });
    await expect(
      call(
        observabilityDurableRouter.watchers.register,
        { traceId: "tr-1", eventType: "ev", matchKey: "k", timeoutMs: 1000 },
        { context: makeContext({ repo: errValidation }) }
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const errConflict = createMockRepo({
      registerWatcher: vi
        .fn()
        .mockRejectedValue(new DatabaseConflictError("watcher")),
    });
    await expect(
      call(
        observabilityDurableRouter.watchers.register,
        { traceId: "tr-1", eventType: "ev", matchKey: "k", timeoutMs: 1000 },
        { context: makeContext({ repo: errConflict }) }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const errStorage = createMockRepo({
      listEvalDataset: vi
        .fn()
        .mockRejectedValue(new DatabasePersistenceError("list")),
    });
    await expect(
      call(
        observabilityDurableRouter.evalDataset.list,
        {},
        { context: makeContext({ repo: errStorage }) }
      )
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });

    const errUnexpected = createMockRepo({
      listEvalDataset: vi
        .fn()
        .mockRejectedValue(new ORPCError("INTERNAL_SERVER_ERROR")),
    });
    await expect(
      call(
        observabilityDurableRouter.evalDataset.list,
        {},
        { context: makeContext({ repo: errUnexpected }) }
      )
    ).rejects.toBeInstanceOf(ORPCError);
  });

  it("wires durable routes into observabilityContract client and refuses API keys", async () => {
    expect(
      isAgentApiKeyProcedurePath(["observability", "traces", "list"])
    ).toBe(false);
    expect(
      isAgentApiKeyProcedurePath(["observability", "watchers", "register"])
    ).toBe(false);
    expect(
      isAgentApiKeyProcedurePath(["observability", "evalDataset", "list"])
    ).toBe(false);

    const repo = createMockRepo();
    const client = createApiClient({
      baseUrl: "https://vertex.test",
      fetch: (request) => handleApiRequest(request, makeContext({ repo })),
    });

    const traces = await client.observability.traces.list({ limit: 5 });
    expect(traces.traces).toHaveLength(1);
    const dataset = await client.observability.evalDataset.list({});
    expect(dataset.counts.golden).toBe(1);
  });

  it("matches @darkfactory/observability/agent-assurances math and trajectory classification", () => {
    const scoreVectors = [
      -5, -0, 0, 0.123_456, 0.4, 0.5, 0.849_99, 0.85, 1, 2.5,
    ];
    for (const raw of scoreVectors) {
      expect(clampDurableUnitScore(raw)).toBe(clampUnitScore(raw));
    }

    const decayVectors: readonly (readonly [
      number,
      number,
      number | undefined,
    ])[] = [
      [1, 0, 60_000],
      [1, 60_000, 60_000],
      [0.9, 120_000, 60_000],
      [0.75, 15_000, 30_000],
      [0.82, 45_000, undefined],
    ];
    for (const [raw, elapsed, halfLife] of decayVectors) {
      expect(computeDurableDecayedScore(raw, elapsed, halfLife)).toBe(
        computeDecayedScore(raw, elapsed, halfLife)
      );
    }

    const traceCases: readonly Pick<ChatTrace, "status" | "outcome">[] = [
      {
        status: "error",
        outcome: {
          status: "scored",
          score: 0.99,
          reason: null,
          updatedAt: null,
        },
      },
      {
        status: "ok",
        outcome: {
          status: "expired",
          score: 0.99,
          reason: null,
          updatedAt: null,
        },
      },
      {
        status: "ok",
        outcome: {
          status: "scored",
          score: 0.4,
          reason: null,
          updatedAt: null,
        },
      },
      {
        status: "open",
        outcome: {
          status: "pending",
          score: null,
          reason: null,
          updatedAt: null,
        },
      },
      {
        status: "ok",
        outcome: {
          status: "pending",
          score: null,
          reason: null,
          updatedAt: null,
        },
      },
      {
        status: "ok",
        outcome: {
          status: "scored",
          score: 0.65,
          reason: null,
          updatedAt: null,
        },
      },
      {
        status: "ok",
        outcome: {
          status: "scored",
          score: 0.85,
          reason: null,
          updatedAt: null,
        },
      },
      {
        status: "ok",
        outcome: { status: "scored", score: 1, reason: null, updatedAt: null },
      },
    ];
    for (const item of traceCases) {
      const fullTrace = sampleTrace({
        status: item.status,
        outcome: item.outcome,
      });
      expect(
        classifyDurableTrajectory({
          status: item.status,
          outcomeStatus: item.outcome.status,
          outcomeScore: item.outcome.score,
        })
      ).toBe(classifyTrajectory(fullTrace).bucket);
    }
  });
});
