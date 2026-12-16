import type {
  AgentAlertEventRow,
  AgentAlertRuleRow,
  AgentMemoryEntryRow,
  AgentRolloutExperimentRow,
  AgentSteeringDirectiveRow,
} from "@darkfactory/db/schema";
import {
  type AgentProductionRepository,
  DatabaseConflictError,
  DatabasePersistenceError,
  type Repositories,
} from "@darkfactory/db/server";
import { call } from "@orpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AgentAlertRuleCreateInputSchema,
  AgentRolloutCreateInputSchema,
} from "./contracts/agent-production.ts";
import { setAgentProductionOptionsForTesting } from "./server/agent-production.ts";
import type { ApiContext } from "./server/context.ts";
import {
  AGENT_API_KEY_PROCEDURE_PATHS,
  handleOpenApiRequest,
  isAgentApiKeyProcedurePath,
} from "./server/handler.ts";
import { AGENT_API_KEY_READ_PROCEDURES } from "./server/operator-access.ts";
import { appRouter } from "./server/router.ts";

const NOW = new Date("2099-12-15T18:00:00.000Z");

const RULE: AgentAlertRuleRow = {
  comparator: "gte",
  cooldownMinutes: 60,
  createdAt: NOW,
  enabled: true,
  id: "rule-1",
  lastEvaluatedAt: null,
  lastTriggeredAt: null,
  metric: "error_rate",
  minSamples: 2,
  name: "TradingAgents error spike",
  notifyPhone: true,
  purpose: "live",
  targetFramework: "tradingagents",
  threshold: 0.25,
  updatedAt: NOW,
  windowMinutes: 60,
};

const EVENT: AgentAlertEventRow = {
  acknowledgedAt: null,
  deliveryStatus: "pending",
  firedAt: NOW,
  firedWindowBucket: 499_278,
  id: "ev-1",
  metric: "error_rate",
  observedValue: 0.5,
  ruleId: "rule-1",
  ruleName: "TradingAgents error spike",
  sampleCount: 2,
  summary:
    "error_rate=0.5 breached gte 0.25 over 2 runs in 60m (framework=tradingagents).",
  targetFramework: "tradingagents",
  threshold: 0.25,
  windowMinutes: 60,
};

const ROLLOUT: AgentRolloutExperimentRow = {
  createdAt: NOW,
  experimentKey: "prompt-v2",
  id: "exp-1",
  name: "Prompt v2 canary",
  notes: "Canary rollout",
  optInOverrides: { "op-1": "candidate" },
  status: "active",
  targetFramework: "tradingagents",
  updatedAt: NOW,
  variants: [
    { name: "control", weightBps: 8000 },
    { name: "candidate", weightBps: 2000 },
  ],
};

const DIRECTIVE: AgentSteeringDirectiveRow = {
  acknowledgedAt: null,
  acknowledgedBy: null,
  childRunId: "run-parent-1-sub-a",
  createdAt: NOW,
  expiresAt: null,
  id: "dir-1",
  instruction: "Check implied volatility term structure",
  issuedBy: "operator-1",
  kind: "focus",
  parentRunId: "run-parent-1",
  seq: 1,
  status: "pending",
};

const MEMORY: AgentMemoryEntryRow = {
  confidence: 0.9,
  createdAt: NOW,
  createdBy: "operator-1",
  entryKey: "vix-term",
  expiresAt: null,
  id: "mem-1",
  namespace: "research-findings",
  scopeKey: "SPY",
  sourceRunId: null,
  status: "active",
  summary: "Backwardation raises realized vol",
  tags: ["vol"],
  updatedAt: NOW,
};

const makeRepo = (
  overrides: Partial<AgentProductionRepository> = {}
): AgentProductionRepository => ({
  acknowledgeAlertEvent: vi.fn(async () => ({ ...EVENT, acknowledgedAt: NOW })),
  acknowledgeSteeringDirective: vi.fn(async () => ({
    directive: {
      ...DIRECTIVE,
      acknowledgedAt: NOW,
      acknowledgedBy: "run-parent-1-sub-a",
      status: "acknowledged" as const,
    },
    outcome: "updated" as const,
  })),
  archiveMemoryEntry: vi.fn(async () => ({
    ...MEMORY,
    status: "archived" as const,
  })),
  claimAlertTrigger: vi.fn(async () => EVENT),
  createAlertRule: vi.fn(async () => RULE),
  createRollout: vi.fn(async () => ROLLOUT),
  deleteAlertRule: vi.fn(async () => true),
  deleteMemoryEntry: vi.fn(async () => true),
  deleteRollout: vi.fn(async () => true),
  getActiveRolloutForFramework: vi.fn(async () => ROLLOUT),
  getAlertRule: vi.fn(async () => RULE),
  getRollout: vi.fn(async () => ROLLOUT),
  getSteeringDirective: vi.fn(async () => DIRECTIVE),
  listAlertEvents: vi.fn(async () => [EVENT]),
  listAlertRules: vi.fn(async () => [RULE]),
  listMemoryEntries: vi.fn(async () => [MEMORY]),
  listModelRunsForRollout: vi.fn(async () => [
    {
      costUsd: 0.1,
      createdAt: NOW,
      durationMs: 1200,
      finishedAt: NOW,
      framework: "tradingagents",
      id: "r1",
      purpose: "live",
      rating: null,
      status: "failed",
      variant: "control",
    },
    {
      costUsd: 0.12,
      createdAt: NOW,
      durationMs: 800,
      finishedAt: NOW,
      framework: "tradingagents",
      id: "r2",
      purpose: "live",
      rating: "buy",
      status: "succeeded",
      variant: "candidate",
    },
  ]),
  listRecentModelRuns: vi.fn(async () => [
    {
      costUsd: 0.1,
      createdAt: NOW,
      durationMs: 1200,
      finishedAt: NOW,
      framework: "tradingagents",
      id: "r1",
      purpose: "live",
      rating: null,
      status: "failed",
      variant: "control",
    },
    {
      costUsd: 0.12,
      createdAt: NOW,
      durationMs: 800,
      finishedAt: NOW,
      framework: "tradingagents",
      id: "r2",
      purpose: "live",
      rating: "buy",
      status: "succeeded",
      variant: "candidate",
    },
  ]),
  listRollouts: vi.fn(async () => [ROLLOUT]),
  listSteeringDirectives: vi.fn(async () => [DIRECTIVE]),
  sendSteeringDirective: vi.fn(async () => DIRECTIVE),
  supersedeSteeringDirective: vi.fn(async () => ({
    directive: { ...DIRECTIVE, status: "superseded" as const },
    outcome: "updated" as const,
  })),
  touchRuleEvaluated: vi.fn(async () => undefined),
  updateAlertEventDelivery: vi.fn(async (_id, deliveryStatus) => ({
    ...EVENT,
    deliveryStatus,
  })),
  updateAlertRule: vi.fn(async () => RULE),
  updateRollout: vi.fn(async () => ROLLOUT),
  upsertMemoryEntry: vi.fn(async () => MEMORY),
  ...overrides,
});

const operatorContext = (
  repo: AgentProductionRepository | undefined,
  extra: Readonly<{
    email?: string;
    userId?: string;
    priceAlertsNtfy?: {
      origin: string;
      topic: string;
      token: string | null;
    } | null;
  }> = {}
) => {
  const email = extra.email ?? "operator@example.test";
  const userId = extra.userId ?? "operator-1";
  const session = {
    factor: null,
    factorRequired: false,
    principal: { role: "member" as const, status: "active" as const, userId },
    session: {
      createdAt: NOW,
      expiresAt: new Date(NOW.getTime() + 3_600_000),
      id: "sess-1",
      userId,
    },
    user: {
      email,
      emailVerified: true,
      id: userId,
      name: "Test Operator",
      role: "member" as const,
      status: "active" as const,
    },
  };
  const context: ApiContext = {
    agentViewerEmails: ["viewer@example.test"],
    capabilities: {
      ai: { adapter: null, enabled: false },
      analytics: { adapter: null, enabled: false },
      email: { adapter: null, enabled: false },
      jobs: { adapter: null, enabled: false },
      observability: { adapter: null, enabled: false },
    } as never,
    operatorEmails: ["operator@example.test"],
    ...(extra.priceAlertsNtfy === undefined
      ? {}
      : { priceAlertsNtfy: extra.priceAlertsNtfy }),
    repositories: {
      ...(repo === undefined ? {} : { agentProduction: repo }),
    } as unknown as Repositories,
    requestId: "req-1",
    requireRole: async () => session as never,
    requireSession: async () => session as never,
  };
  return context;
};

afterEach(() => {
  setAgentProductionOptionsForTesting({});
});

describe("agentProduction server router & auth policy", () => {
  it("registers read and write API-key allowlist paths cleanly", () => {
    expect(
      isAgentApiKeyProcedurePath(["agentProduction", "alerts", "evaluateNow"])
    ).toBe(true);
    expect(
      isAgentApiKeyProcedurePath(["agentProduction", "rollouts", "assign"])
    ).toBe(true);
    expect(
      isAgentApiKeyProcedurePath(["agentProduction", "alerts", "deleteRule"])
    ).toBe(false);
    expect(
      isAgentApiKeyProcedurePath(["agentProduction", "rollouts", "delete"])
    ).toBe(false);
    expect(AGENT_API_KEY_PROCEDURE_PATHS).toContain(
      "agentProduction.steering.acknowledge"
    );
    expect(
      AGENT_API_KEY_READ_PROCEDURES.has("agentProduction.memory.list")
    ).toBe(true);
    expect(
      AGENT_API_KEY_READ_PROCEDURES.has("agentProduction.alerts.evaluateNow")
    ).toBe(false);
  });

  it("enforces contract superRefine validations for alert rules and rollouts", () => {
    expect(
      AgentAlertRuleCreateInputSchema.safeParse({
        comparator: "lte",
        metric: "error_rate",
        name: "Bad comparator",
        threshold: 0.2,
      }).success
    ).toBe(false);
    expect(
      AgentAlertRuleCreateInputSchema.safeParse({
        metric: "outcome_score",
        name: "Bad threshold",
        threshold: 1.5,
      }).success
    ).toBe(false);
    expect(
      AgentRolloutCreateInputSchema.safeParse({
        experimentKey: "bad-sum",
        name: "Bad sum",
        targetFramework: "tradingagents",
        variants: [{ name: "control", weightBps: 5000 }],
      }).success
    ).toBe(false);
  });

  it("refuses read-only agent viewers on GET and reports STORAGE_ERROR when repository is unconfigured", async () => {
    const viewerCtx = operatorContext(makeRepo(), {
      email: "viewer@example.test",
      userId: "viewer-1",
    });
    await expect(
      call(appRouter.agentProduction.alerts.listRules, undefined, {
        context: viewerCtx,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      call(appRouter.agentProduction.alerts.listRules, undefined, {
        context: operatorContext(undefined),
      })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
  });

  it("handles alert CRUD, secret rejection, evaluation with ntfy sent/failed/not-configured/skipped, and duplicate-window skip", async () => {
    const notifyCalls: Array<{ url: string; body: string }> = [];
    setAgentProductionOptionsForTesting({
      notify: async (url, init) => {
        notifyCalls.push({ body: String(init?.body ?? ""), url });
        return Response.json(
          { event: "message", id: "msg-1", topic: "ops-alerts" },
          { status: 200 }
        );
      },
      now: () => NOW,
    });
    const repo = makeRepo();
    const ctx = operatorContext(repo, {
      priceAlertsNtfy: {
        origin: "https://ntfy.example.test",
        token: "secret-tok",
        topic: "ops-alerts",
      },
    });

    expect(
      (
        await call(appRouter.agentProduction.alerts.listRules, undefined, {
          context: ctx,
        })
      ).rules
    ).toHaveLength(1);
    expect(
      (
        await call(
          appRouter.agentProduction.alerts.createRule,
          {
            metric: "error_rate",
            name: "High error rate",
            threshold: 0.25,
          },
          { context: ctx }
        )
      ).rule.id
    ).toBe("rule-1");

    await expect(
      call(
        appRouter.agentProduction.alerts.createRule,
        { metric: "error_rate", name: "Leak DU1234567", threshold: 0.25 },
        { context: ctx }
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    expect(
      (
        await call(
          appRouter.agentProduction.alerts.updateRule,
          { id: "rule-1", name: "Renamed", threshold: 0.3 },
          { context: ctx }
        )
      ).rule.id
    ).toBe("rule-1");

    await expect(
      call(
        appRouter.agentProduction.alerts.updateRule,
        { id: "rule-1", threshold: 5 },
        { context: ctx }
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const missingRepo = makeRepo({
      acknowledgeAlertEvent: vi.fn(async () => null),
      getAlertRule: vi.fn(async () => null),
      updateAlertRule: vi.fn(async () => null),
    });
    await expect(
      call(
        appRouter.agentProduction.alerts.updateRule,
        { id: "missing" },
        { context: operatorContext(missingRepo) }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      call(
        appRouter.agentProduction.alerts.updateRule,
        { id: "rule-1" },
        {
          context: operatorContext(
            makeRepo({ updateAlertRule: vi.fn(async () => null) })
          ),
        }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      call(
        appRouter.agentProduction.alerts.acknowledgeEvent,
        { id: "missing" },
        { context: operatorContext(missingRepo) }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      call(
        appRouter.agentProduction.alerts.evaluateNow,
        { ruleId: "missing" },
        { context: operatorContext(missingRepo) }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(
      (
        await call(
          appRouter.agentProduction.alerts.deleteRule,
          { id: "rule-1" },
          { context: ctx }
        )
      ).deleted
    ).toBe(true);
    expect(
      (
        await call(
          appRouter.agentProduction.alerts.listEvents,
          { limit: 10, ruleId: "rule-1", unacknowledgedOnly: true },
          { context: ctx }
        )
      ).events
    ).toHaveLength(1);
    expect(
      (
        await call(appRouter.agentProduction.alerts.listEvents, undefined, {
          context: ctx,
        })
      ).events
    ).toHaveLength(1);
    // Exercise default clock path before injecting NOW
    setAgentProductionOptionsForTesting({});
    await call(appRouter.agentProduction.alerts.evaluateNow, undefined, {
      context: operatorContext(
        makeRepo({ listAlertRules: vi.fn(async () => []) })
      ),
    });
    setAgentProductionOptionsForTesting({
      notify: async (url, init) => {
        notifyCalls.push({ body: String(init?.body ?? ""), url });
        return Response.json(
          { event: "message", id: "msg-1", topic: "ops-alerts" },
          { status: 200 }
        );
      },
      now: () => NOW,
    });
    expect(
      (
        await call(
          appRouter.agentProduction.alerts.acknowledgeEvent,
          { id: "ev-1" },
          { context: ctx }
        )
      ).event.acknowledgedAt
    ).toEqual(NOW);

    // EvaluateNow fires and sends fixed numeric ntfy payload (no free-text rule name!)
    const evalRes = await call(
      appRouter.agentProduction.alerts.evaluateNow,
      undefined,
      { context: ctx }
    );
    expect(evalRes.triggeredEvents).toHaveLength(1);
    expect(evalRes.triggeredEvents[0]?.deliveryStatus).toBe("sent");
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]?.body).toContain("framework=tradingagents");
    expect(notifyCalls[0]?.body).not.toContain("TradingAgents error spike");

    // Single rule evaluation with updateAlertEventDelivery returning null falls back to claimed
    const singleRes = await call(
      appRouter.agentProduction.alerts.evaluateNow,
      { ruleId: "rule-1" },
      {
        context: operatorContext(
          makeRepo({ updateAlertEventDelivery: vi.fn(async () => null) }),
          {
            priceAlertsNtfy: {
              origin: "https://ntfy.example.test",
              token: null,
              topic: "ops-alerts",
            },
          }
        ),
      }
    );
    expect(singleRes.triggeredEvents).toHaveLength(1);

    // Disabled, below-threshold, notifyPhone=false (skipped), not-configured, and duplicate-window branches
    const multiRepo = makeRepo({
      claimAlertTrigger: vi.fn(async (input) =>
        input.ruleId === "r-dup"
          ? null
          : {
              ...EVENT,
              deliveryStatus: input.deliveryStatus,
              id: `ev-${input.ruleId}`,
            }
      ),
      listAlertRules: vi.fn(async () => [
        { ...RULE, enabled: false, id: "r-disabled" },
        { ...RULE, id: "r-healthy", threshold: 0.9 },
        { ...RULE, id: "r-no-phone", notifyPhone: false },
        { ...RULE, id: "r-no-ntfy", notifyPhone: true },
        { ...RULE, id: "r-dup", notifyPhone: false },
      ]),
    });
    const multiRes = await call(
      appRouter.agentProduction.alerts.evaluateNow,
      {},
      { context: operatorContext(multiRepo, { priceAlertsNtfy: null }) }
    );
    expect(multiRes.skippedRules.map((s) => s.reason)).toEqual([
      "disabled",
      "below-threshold",
      "duplicate-window",
    ]);
    expect(multiRes.triggeredEvents.map((e) => e.deliveryStatus)).toEqual([
      "skipped",
      "not-configured",
    ]);
  });

  it("handles rollout CRUD, preview, live assign, compare, validation, and conflict errors", async () => {
    const repo = makeRepo();
    const ctx = operatorContext(repo);

    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.list,
          {},
          { context: ctx }
        )
      ).experiments
    ).toHaveLength(1);
    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.create,
          {
            experimentKey: "prompt-v2",
            name: "Prompt v2",
            notes: "Clean note",
            optInOverrides: { "op-1": "candidate" },
            targetFramework: "tradingagents",
            variants: [
              { name: "control", weightBps: 8000 },
              { name: "candidate", weightBps: 2000 },
            ],
          },
          { context: ctx }
        )
      ).experiment.id
    ).toBe("exp-1");

    await expect(
      call(
        appRouter.agentProduction.rollouts.create,
        {
          experimentKey: "prompt-v2",
          name: "Prompt v2",
          notes: "secret@example.com",
          targetFramework: "tradingagents",
          variants: [{ name: "control", weightBps: 10_000 }],
        },
        { context: ctx }
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.update,
          { id: "exp-1", status: "paused" },
          { context: ctx }
        )
      ).experiment.id
    ).toBe("exp-1");

    await expect(
      call(
        appRouter.agentProduction.rollouts.update,
        { id: "exp-1", variants: [{ name: "only", weightBps: 5000 }] },
        { context: ctx }
      )
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const missingCtx = operatorContext(
      makeRepo({
        getActiveRolloutForFramework: vi.fn(async () => null),
        getRollout: vi.fn(async () => null),
      })
    );
    await expect(
      call(
        appRouter.agentProduction.rollouts.update,
        { id: "missing" },
        { context: missingCtx }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      call(
        appRouter.agentProduction.rollouts.update,
        { id: "exp-1" },
        {
          context: operatorContext(
            makeRepo({ updateRollout: vi.fn(async () => null) })
          ),
        }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      call(
        appRouter.agentProduction.rollouts.previewAssignment,
        { id: "missing", subjectId: "sub-1" },
        { context: missingCtx }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      call(
        appRouter.agentProduction.rollouts.compare,
        { id: "missing", purpose: "live" },
        { context: missingCtx }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.assign,
          { subjectId: "sub-1", targetFramework: "tradingagents" },
          { context: missingCtx }
        )
      ).assignment
    ).toBeNull();

    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.previewAssignment,
          { id: "exp-1", subjectId: "op-1" },
          { context: ctx }
        )
      ).assignment.matchedOverride
    ).toBe(true);
    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.assign,
          { subjectId: "sub-1", targetFramework: "tradingagents" },
          { context: ctx }
        )
      ).assignment?.experimentKey
    ).toBe("prompt-v2");
    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.compare,
          { id: "exp-1", purpose: "live" },
          { context: ctx }
        )
      ).arms
    ).toHaveLength(2);
    expect(
      (
        await call(
          appRouter.agentProduction.rollouts.delete,
          { id: "exp-1" },
          { context: ctx }
        )
      ).deleted
    ).toBe(true);

    // Conflict and persistence error mapping
    const errCtx = operatorContext(
      makeRepo({
        createRollout: vi.fn(async () => {
          throw new DatabaseConflictError("rollout");
        }),
        deleteRollout: vi.fn(async () => {
          throw new Error("unexpected");
        }),
        listRollouts: vi.fn(async () => {
          throw new DatabasePersistenceError("listRollouts");
        }),
      })
    );
    await expect(
      call(
        appRouter.agentProduction.rollouts.create,
        {
          experimentKey: "prompt-v2",
          name: "Prompt v2",
          targetFramework: "tradingagents",
          variants: [{ name: "control", weightBps: 10_000 }],
        },
        { context: errCtx }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      call(appRouter.agentProduction.rollouts.list, {}, { context: errCtx })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    await expect(
      call(
        appRouter.agentProduction.rollouts.delete,
        { id: "exp-1" },
        { context: errCtx }
      )
    ).rejects.toThrow("unexpected");
  });

  it("handles steering and memory procedures with redaction, not-found, and conflict transitions", async () => {
    const repo = makeRepo();
    const ctx = operatorContext(repo);

    expect(
      (
        await call(
          appRouter.agentProduction.steering.list,
          {
            afterSeq: 0,
            childRunId: "run-parent-1-sub-a",
            includeExpired: true,
            limit: 10,
            parentRunId: "run-parent-1",
            status: "pending",
          },
          { context: ctx }
        )
      ).directives
    ).toHaveLength(1);
    expect(
      (
        await call(appRouter.agentProduction.steering.list, undefined, {
          context: ctx,
        })
      ).directives
    ).toHaveLength(1);
    expect(
      (
        await call(
          appRouter.agentProduction.steering.send,
          {
            childRunId: "run-parent-1-sub-a",
            instruction: "Check implied volatility",
            kind: "focus",
            parentRunId: "run-parent-1",
          },
          { context: ctx }
        )
      ).directive.id
    ).toBe("dir-1");
    expect(
      (
        await call(
          appRouter.agentProduction.steering.acknowledge,
          { acknowledgedBy: "worker-1", id: "dir-1" },
          { context: ctx }
        )
      ).directive.status
    ).toBe("acknowledged");
    expect(
      (
        await call(
          appRouter.agentProduction.steering.acknowledge,
          { id: "dir-1" },
          { context: ctx }
        )
      ).directive.status
    ).toBe("acknowledged");
    expect(
      (
        await call(
          appRouter.agentProduction.steering.supersede,
          { id: "dir-1" },
          { context: ctx }
        )
      ).directive.status
    ).toBe("superseded");

    const conflictCtx = operatorContext(
      makeRepo({
        acknowledgeSteeringDirective: vi.fn(async () => ({
          outcome: "conflict" as const,
        })),
        supersedeSteeringDirective: vi.fn(async () => ({
          outcome: "conflict" as const,
        })),
      })
    );
    await expect(
      call(
        appRouter.agentProduction.steering.acknowledge,
        { id: "dir-1" },
        { context: conflictCtx }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      call(
        appRouter.agentProduction.steering.supersede,
        { id: "dir-1" },
        { context: conflictCtx }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const notFoundCtx = operatorContext(
      makeRepo({
        acknowledgeSteeringDirective: vi.fn(async () => ({
          outcome: "not-found" as const,
        })),
        archiveMemoryEntry: vi.fn(async () => null),
        supersedeSteeringDirective: vi.fn(async () => ({
          outcome: "not-found" as const,
        })),
      })
    );
    await expect(
      call(
        appRouter.agentProduction.steering.acknowledge,
        { id: "missing" },
        { context: notFoundCtx }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      call(
        appRouter.agentProduction.steering.supersede,
        { id: "missing" },
        { context: notFoundCtx }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(
      (
        await call(
          appRouter.agentProduction.memory.list,
          {
            includeArchived: true,
            includeExpired: true,
            limit: 10,
            namespace: "research-findings",
            query: "vix",
            scopeKey: "SPY",
            tag: "vol",
          },
          { context: ctx }
        )
      ).entries
    ).toHaveLength(1);
    expect(
      (
        await call(appRouter.agentProduction.memory.list, undefined, {
          context: ctx,
        })
      ).entries
    ).toHaveLength(1);
    expect(
      (
        await call(
          appRouter.agentProduction.memory.upsert,
          {
            confidence: 0.9,
            entryKey: "vix-term",
            namespace: "research-findings",
            scopeKey: "SPY",
            summary: "Clean note",
            tags: ["vol"],
          },
          { context: ctx }
        )
      ).entry.id
    ).toBe("mem-1");
    expect(
      (
        await call(
          appRouter.agentProduction.memory.archive,
          { id: "mem-1" },
          { context: ctx }
        )
      ).entry.status
    ).toBe("archived");
    await expect(
      call(
        appRouter.agentProduction.memory.archive,
        { id: "missing" },
        { context: notFoundCtx }
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      (
        await call(
          appRouter.agentProduction.memory.delete,
          { id: "mem-1" },
          { context: ctx }
        )
      ).deleted
    ).toBe(true);
  });

  it("coerces OpenAPI GET query strings and enforces variant safe-text and JSON byte caps", async () => {
    const repo = makeRepo();
    const ctx = operatorContext(repo);

    const eventsRes = await handleOpenApiRequest(
      new Request(
        "https://vertex.example/api/openapi/agent-production/alerts/events?limit=25&unacknowledgedOnly=true",
        { method: "GET" }
      ),
      ctx
    );
    expect(eventsRes.status).toBe(200);
    expect(repo.listAlertEvents).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 25, unacknowledgedOnly: true })
    );

    const memoryRes = await handleOpenApiRequest(
      new Request(
        "https://vertex.example/api/openapi/agent-production/memory?limit=8&includeArchived=false&includeExpired=true&namespace=research-findings",
        { method: "GET" }
      ),
      ctx
    );
    expect(memoryRes.status).toBe(200);
    expect(repo.listMemoryEntries).toHaveBeenCalledWith(
      expect.objectContaining({
        includeArchived: false,
        includeExpired: true,
        limit: 8,
        namespace: "research-findings",
      })
    );

    const steeringRes = await handleOpenApiRequest(
      new Request(
        "https://vertex.example/api/openapi/agent-production/steering?parentRunId=run-parent-1&childRunId=run-child-1&status=pending&afterSeq=0&limit=50&includeExpired=false",
        { method: "GET" }
      ),
      ctx
    );
    expect(steeringRes.status).toBe(200);
    expect(repo.listSteeringDirectives).toHaveBeenCalledWith(
      expect.objectContaining({
        afterSeq: 0,
        childRunId: "run-child-1",
        includeExpired: false,
        limit: 50,
        parentRunId: "run-parent-1",
        status: "pending",
      })
    );

    // Rejects sensitive text in rollout variant model / promptVersion / toolsetVersion
    for (const badVariant of [
      { model: "sk-proj-secret1234567890", name: "control", weightBps: 10_000 },
      {
        name: "control",
        promptVersion: "owner@example.com",
        weightBps: 10_000,
      },
      { name: "control", toolsetVersion: "U1234567", weightBps: 10_000 },
    ]) {
      await expect(
        call(
          appRouter.agentProduction.rollouts.create,
          {
            experimentKey: "exp-bad-variant",
            name: "Clean name",
            targetFramework: "tradingagents",
            variants: [badVariant],
          },
          { context: ctx }
        )
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }

    // Rejects optInOverrides JSON > 8192 bytes at schema boundary
    const hugeOverrides: Record<string, string> = {};
    for (let i = 0; i < 64; i += 1) {
      hugeOverrides[`${"k".repeat(120)}-${String(i).padStart(2, "0")}`] =
        "control";
    }
    expect(
      AgentRolloutCreateInputSchema.safeParse({
        experimentKey: "exp-huge",
        name: "Huge overrides",
        optInOverrides: hugeOverrides,
        targetFramework: "tradingagents",
        variants: [{ name: "control", weightBps: 10_000 }],
      }).success
    ).toBe(false);

    // Rejects tags JSON > 1024 UTF-8 bytes at schema boundary
    const multibyteTags = Array.from(
      { length: 12 },
      (_, idx) => `${"é".repeat(45)}${idx}`
    );
    await expect(
      call(
        appRouter.agentProduction.memory.upsert,
        {
          confidence: 1,
          entryKey: "k-big-tags",
          namespace: "research-findings",
          scopeKey: "SPY",
          summary: "Clean summary",
          tags: multibyteTags,
        },
        { context: ctx }
      )
    ).rejects.toThrow();
  });
});
