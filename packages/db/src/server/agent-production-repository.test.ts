import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  agentAlertEvents,
  agentAlertRules,
  agentMemoryEntries,
  agentRolloutExperiments,
  agentSteeringDirectives,
} from "../schema/index.ts";
import { createAgentProductionRepository } from "./agent-production-repository.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
} from "./repository-errors.ts";

const NOW = new Date("2026-12-15T18:00:00.000Z");

type Outcome = { resolve: unknown } | { reject: unknown };

const createFakeDb = (outcomes: Outcome[] = []) => {
  const queue = [...outcomes];
  const calls: string[] = [];

  const next = (): Promise<unknown> => {
    const item = queue.shift();
    if (item === undefined) return Promise.resolve([]);
    if ("reject" in item) return Promise.reject(item.reject);
    return Promise.resolve(item.resolve);
  };

  const chain = (op: string) => {
    calls.push(op);
    const self: Record<string, unknown> = {
      from: () => self,
      limit: () => self,
      onConflictDoNothing: () => self,
      onConflictDoUpdate: () => self,
      orderBy: () => self,
      returning: () => self,
      set: () => self,
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown
      ) => next().then(onFulfilled, onRejected),
      values: () => self,
      where: () => self,
    };
    return self;
  };

  const db = {
    delete: () => chain("delete"),
    execute: () => {
      calls.push("execute");
      return next();
    },
    insert: () => chain("insert"),
    select: () => chain("select"),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      calls.push("transaction");
      return fn(db);
    },
    update: () => chain("update"),
  };

  return { calls, db: db as unknown as DatabaseExecutor };
};

describe("agent-production schema & repository", () => {
  it("defines all five Drizzle tables with expected constraints and indexes", () => {
    expect(getTableConfig(agentAlertRules).name).toBe("agent_alert_rules");
    expect(getTableConfig(agentAlertEvents).name).toBe("agent_alert_events");
    expect(getTableConfig(agentRolloutExperiments).name).toBe(
      "agent_rollout_experiments"
    );
    expect(getTableConfig(agentSteeringDirectives).name).toBe(
      "agent_steering_directives"
    );
    expect(getTableConfig(agentMemoryEntries).name).toBe(
      "agent_memory_entries"
    );
    expect(
      getTableConfig(agentAlertRules).checks.length
    ).toBeGreaterThanOrEqual(3);
    expect(
      getTableConfig(agentAlertEvents).foreignKeys.map(
        (fk) => fk.reference().foreignTable
      )
    ).toHaveLength(1);
    expect(
      getTableConfig(agentRolloutExperiments).indexes.some(
        (idx) => idx.config.name === "agent_rollout_active_framework_idx"
      )
    ).toBe(true);
  });

  it("handles alert rule CRUD, window queries, atomic trigger claims, delivery updates, and events", async () => {
    const rule = {
      comparator: "gte" as const,
      cooldownMinutes: 60,
      createdAt: NOW,
      enabled: true,
      id: "rule-1",
      lastEvaluatedAt: null,
      lastTriggeredAt: null,
      metric: "error_rate" as const,
      minSamples: 5,
      name: "Error spike",
      notifyPhone: true,
      purpose: "live" as const,
      targetFramework: "tradingagents",
      threshold: 0.2,
      updatedAt: NOW,
      windowMinutes: 60,
    };
    const event = {
      acknowledgedAt: null,
      deliveryStatus: "pending" as const,
      firedAt: NOW,
      firedWindowBucket: 100,
      id: "ev-1",
      metric: "error_rate" as const,
      observedValue: 0.5,
      ruleId: "rule-1",
      ruleName: "Error spike",
      sampleCount: 6,
      summary: "breached",
      targetFramework: "tradingagents",
      threshold: 0.2,
      windowMinutes: 60,
    };

    const { db, calls } = createFakeDb([
      { resolve: [rule] }, // listAlertRules
      { resolve: [rule] }, // getAlertRule hit
      { resolve: [] }, // getAlertRule miss
      { resolve: [rule] }, // createAlertRule
      { resolve: [rule] }, // updateAlertRule hit
      { resolve: [] }, // updateAlertRule miss
      { resolve: [{ id: "rule-1" }] }, // deleteAlertRule true
      { resolve: [] }, // deleteAlertRule false
      { resolve: [] }, // listRecentModelRuns (framework + purpose)
      { resolve: [] }, // listRecentModelRuns (all)
      { resolve: undefined }, // touchRuleEvaluated
      { resolve: [{ id: "rule-1" }] }, // claimAlertTrigger update rule
      { resolve: [event] }, // claimAlertTrigger insert event
      { resolve: [] }, // claimAlertTrigger cooldown blocked
      { resolve: [{ id: "rule-1" }] }, // claimAlertTrigger update rule
      { resolve: [] }, // claimAlertTrigger conflict do nothing
      { resolve: [{ ...event, deliveryStatus: "sent" }] }, // updateAlertEventDelivery hit
      { resolve: [] }, // updateAlertEventDelivery miss
      { resolve: [event] }, // listAlertEvents filtered
      { resolve: [event] }, // listAlertEvents unfiltered
      { resolve: [{ ...event, acknowledgedAt: NOW }] }, // acknowledgeAlertEvent hit
      { resolve: [] }, // acknowledgeAlertEvent miss
    ]);

    const repo = createAgentProductionRepository(db, {
      generateId: () => "gen-1",
      now: () => NOW,
    });

    expect(await repo.listAlertRules()).toEqual([rule]);
    expect(await repo.getAlertRule("rule-1")).toEqual(rule);
    expect(await repo.getAlertRule("missing")).toBeNull();
    expect(
      await repo.createAlertRule({
        comparator: "gte",
        cooldownMinutes: 60,
        enabled: true,
        metric: "error_rate",
        minSamples: 5,
        name: rule.name,
        notifyPhone: true,
        purpose: "live",
        targetFramework: "tradingagents",
        threshold: 0.2,
        windowMinutes: 60,
      })
    ).toEqual(rule);
    expect(
      await repo.updateAlertRule("rule-1", {
        enabled: false,
        name: "Updated",
        threshold: undefined,
      })
    ).toEqual(rule);
    expect(await repo.updateAlertRule("missing", {})).toBeNull();
    expect(await repo.deleteAlertRule("rule-1")).toBe(true);
    expect(await repo.deleteAlertRule("missing")).toBe(false);
    expect(
      await repo.listRecentModelRuns(NOW, "tradingagents", "live")
    ).toEqual([]);
    expect(await repo.listRecentModelRuns(NOW, null, "all")).toEqual([]);
    await repo.touchRuleEvaluated("rule-1", NOW);

    const claimInput = {
      cooldownMinutes: 60,
      deliveryStatus: "pending" as const,
      evaluatedAt: NOW,
      firedWindowBucket: 100,
      metric: "error_rate" as const,
      observedValue: 0.5,
      ruleId: "rule-1",
      ruleName: "Error spike",
      sampleCount: 6,
      summary: "breached",
      targetFramework: "tradingagents",
      threshold: 0.2,
      windowMinutes: 60,
    };
    expect(await repo.claimAlertTrigger(claimInput)).toEqual(event);
    expect(await repo.claimAlertTrigger(claimInput)).toBeNull();
    expect(await repo.claimAlertTrigger(claimInput)).toBeNull();
    expect(calls).toContain("transaction");

    expect(
      (await repo.updateAlertEventDelivery("ev-1", "sent"))?.deliveryStatus
    ).toBe("sent");
    expect(await repo.updateAlertEventDelivery("missing", "failed")).toBeNull();
    expect(
      await repo.listAlertEvents({
        limit: 10,
        ruleId: "rule-1",
        unacknowledgedOnly: true,
      })
    ).toEqual([event]);
    expect(await repo.listAlertEvents({ limit: 10 })).toEqual([event]);
    expect((await repo.acknowledgeAlertEvent("ev-1"))?.acknowledgedAt).toEqual(
      NOW
    );
    expect(await repo.acknowledgeAlertEvent("missing")).toBeNull();
  });

  it("handles rollout CRUD, active framework lookup, steering advisory-locked seq, and memory upsert", async () => {
    const rollout = {
      createdAt: NOW,
      experimentKey: "prompt-v2",
      id: "exp-1",
      name: "Prompt v2",
      notes: null,
      optInOverrides: {},
      status: "active" as const,
      targetFramework: "tradingagents",
      updatedAt: NOW,
      variants: [
        { name: "control", weightBps: 8000 },
        { name: "candidate", weightBps: 2000 },
      ],
    };
    const directive = {
      acknowledgedAt: null,
      acknowledgedBy: null,
      childRunId: "c-1",
      createdAt: NOW,
      expiresAt: null,
      id: "dir-1",
      instruction: "Check vol",
      issuedBy: "op-1",
      kind: "focus" as const,
      parentRunId: "p-1",
      seq: 3,
      status: "pending" as const,
    };
    const memory = {
      confidence: 0.9,
      createdAt: NOW,
      createdBy: "op-1",
      entryKey: "vix-term",
      expiresAt: null,
      id: "mem-1",
      namespace: "research-findings",
      scopeKey: "SPY",
      sourceRunId: null,
      status: "active" as const,
      summary: "Note",
      tags: ["vol"],
      updatedAt: NOW,
    };

    const { db, calls } = createFakeDb([
      { resolve: [rollout] }, // listRollouts filtered
      { resolve: [rollout] }, // listRollouts unfiltered
      { resolve: [rollout] }, // getRollout hit
      { resolve: [] }, // getRollout miss
      { resolve: [rollout] }, // getActiveRolloutForFramework hit
      { resolve: [] }, // getActiveRolloutForFramework miss
      { resolve: [rollout] }, // createRollout
      { resolve: [rollout] }, // updateRollout hit
      { resolve: [] }, // updateRollout miss
      { resolve: [{ id: "exp-1" }] }, // deleteRollout true
      { resolve: [] }, // deleteRollout false
      { resolve: [] }, // listModelRunsForRollout
      { resolve: [directive] }, // listSteeringDirectives filtered
      { resolve: [directive] }, // listSteeringDirectives includeExpired
      { resolve: [directive] }, // getSteeringDirective hit
      { resolve: [] }, // getSteeringDirective miss
      { resolve: undefined }, // sendSteeringDirective advisory lock
      { resolve: [{ maxSeq: 2 }] }, // sendSteeringDirective max seq
      { resolve: [directive] }, // sendSteeringDirective insert
      {
        resolve: [
          {
            ...directive,
            acknowledgedAt: NOW,
            acknowledgedBy: "c-1",
            status: "acknowledged",
          },
        ],
      }, // ack updated
      { resolve: [] }, // ack update miss
      { resolve: [{ id: "dir-1" }] }, // ack exists -> conflict
      { resolve: [] }, // ack update miss
      { resolve: [] }, // ack missing -> not-found
      { resolve: [{ ...directive, status: "superseded" }] }, // supersede updated
      { resolve: [] }, // supersede miss
      { resolve: [{ id: "dir-1" }] }, // supersede conflict
      { resolve: [] }, // supersede miss
      { resolve: [] }, // supersede not-found
      { resolve: [memory] }, // listMemoryEntries filtered
      { resolve: [memory] }, // listMemoryEntries includeArchived + includeExpired
      { resolve: [memory] }, // upsertMemoryEntry
      { resolve: [{ ...memory, status: "archived" }] }, // archiveMemoryEntry hit
      { resolve: [] }, // archiveMemoryEntry miss
      { resolve: [{ id: "mem-1" }] }, // deleteMemoryEntry true
      { resolve: [] }, // deleteMemoryEntry false
    ]);

    const repo = createAgentProductionRepository(db);
    expect(
      await repo.listRollouts({
        status: "active",
        targetFramework: "tradingagents",
      })
    ).toEqual([rollout]);
    expect(await repo.listRollouts()).toEqual([rollout]);
    expect(await repo.getRollout("exp-1")).toEqual(rollout);
    expect(await repo.getRollout("none")).toBeNull();
    expect(await repo.getActiveRolloutForFramework("tradingagents")).toEqual(
      rollout
    );
    expect(await repo.getActiveRolloutForFramework("none")).toBeNull();
    expect(
      await repo.createRollout({
        experimentKey: rollout.experimentKey,
        name: rollout.name,
        notes: null,
        optInOverrides: {},
        status: rollout.status,
        targetFramework: rollout.targetFramework,
        variants: rollout.variants,
      })
    ).toEqual(rollout);
    expect(
      await repo.updateRollout("exp-1", {
        name: "Prompt v2b",
        notes: "note",
        optInOverrides: { s1: "control" },
        status: "paused",
        variants: rollout.variants,
      })
    ).toEqual(rollout);
    expect(await repo.updateRollout("none", {})).toBeNull();
    expect(await repo.deleteRollout("exp-1")).toBe(true);
    expect(await repo.deleteRollout("none")).toBe(false);
    expect(
      await repo.listModelRunsForRollout("tradingagents", NOW, "live")
    ).toEqual([]);

    expect(
      await repo.listSteeringDirectives({
        afterSeq: 1,
        childRunId: "c-1",
        limit: 20,
        parentRunId: "p-1",
        status: "pending",
      })
    ).toEqual([directive]);
    expect(
      await repo.listSteeringDirectives({ includeExpired: true, limit: 20 })
    ).toEqual([directive]);
    expect(await repo.getSteeringDirective("dir-1")).toEqual(directive);
    expect(await repo.getSteeringDirective("none")).toBeNull();
    expect(
      await repo.sendSteeringDirective({
        childRunId: "c-1",
        expiresAt: null,
        instruction: "Check vol",
        issuedBy: "op-1",
        kind: "focus",
        parentRunId: "p-1",
      })
    ).toEqual(directive);
    expect(calls).toContain("execute");

    expect(
      (await repo.acknowledgeSteeringDirective("dir-1", "c-1")).outcome
    ).toBe("updated");
    expect(
      (await repo.acknowledgeSteeringDirective("dir-1", "c-1")).outcome
    ).toBe("conflict");
    expect(
      (await repo.acknowledgeSteeringDirective("none", "c-1")).outcome
    ).toBe("not-found");

    expect((await repo.supersedeSteeringDirective("dir-1")).outcome).toBe(
      "updated"
    );
    expect((await repo.supersedeSteeringDirective("dir-1")).outcome).toBe(
      "conflict"
    );
    expect((await repo.supersedeSteeringDirective("none")).outcome).toBe(
      "not-found"
    );

    expect(
      await repo.listMemoryEntries({
        limit: 20,
        namespace: "research-findings",
        query: "vix_term%",
        scopeKey: "SPY",
        tag: "vol",
      })
    ).toEqual([memory]);
    expect(
      await repo.listMemoryEntries({
        includeArchived: true,
        includeExpired: true,
        limit: 20,
      })
    ).toEqual([memory]);
    expect(
      await repo.upsertMemoryEntry({
        confidence: 0.9,
        createdBy: "op-1",
        entryKey: memory.entryKey,
        expiresAt: null,
        namespace: memory.namespace,
        scopeKey: memory.scopeKey,
        sourceRunId: null,
        summary: memory.summary,
        tags: memory.tags,
      })
    ).toEqual(memory);
    expect((await repo.archiveMemoryEntry("mem-1"))?.status).toBe("archived");
    expect(await repo.archiveMemoryEntry("none")).toBeNull();
    expect(await repo.deleteMemoryEntry("mem-1")).toBe(true);
    expect(await repo.deleteMemoryEntry("none")).toBe(false);
  });

  it("maps Postgres 23505 conflicts, empty returns, and generic persistence errors cleanly", async () => {
    const conflictErr = { code: "23505", constraint: "unique_idx" };
    const dbErr = new Error("connection lost");

    const { db } = createFakeDb([
      { reject: conflictErr }, // createRollout conflict
      { reject: dbErr }, // listAlertRules
      { reject: dbErr }, // getAlertRule
      { resolve: [] }, // createAlertRule empty returning
      { reject: dbErr }, // createAlertRule error
      { reject: dbErr }, // updateAlertRule
      { reject: dbErr }, // deleteAlertRule
      { reject: dbErr }, // listRecentModelRuns
      { reject: dbErr }, // touchRuleEvaluated
      { reject: dbErr }, // claimAlertTrigger
      { reject: dbErr }, // updateAlertEventDelivery
      { reject: dbErr }, // listAlertEvents
      { reject: dbErr }, // acknowledgeAlertEvent
      { reject: dbErr }, // listRollouts
      { reject: dbErr }, // getRollout
      { reject: dbErr }, // getActiveRolloutForFramework
      { resolve: [] }, // createRollout empty returning
      { reject: dbErr }, // updateRollout
      { reject: dbErr }, // deleteRollout
      { reject: dbErr }, // listSteeringDirectives
      { reject: dbErr }, // getSteeringDirective
      { resolve: undefined }, // sendSteeringDirective lock
      { resolve: [] }, // sendSteeringDirective empty max
      { resolve: [] }, // sendSteeringDirective empty returning
      { reject: dbErr }, // sendSteeringDirective error
      { reject: dbErr }, // acknowledgeSteeringDirective
      { reject: dbErr }, // supersedeSteeringDirective
      { reject: dbErr }, // listMemoryEntries
      { resolve: [] }, // upsertMemoryEntry empty returning
      { reject: dbErr }, // upsertMemoryEntry error
      { reject: dbErr }, // archiveMemoryEntry
      { reject: dbErr }, // deleteMemoryEntry
    ]);

    const repo = createAgentProductionRepository(db);
    const rolloutInput = {
      experimentKey: "k",
      name: "N",
      notes: null,
      optInOverrides: {},
      status: "active" as const,
      targetFramework: "tradingagents",
      variants: [{ name: "control", weightBps: 10_000 }],
    };
    await expect(repo.createRollout(rolloutInput)).rejects.toBeInstanceOf(
      DatabaseConflictError
    );
    await expect(repo.listAlertRules()).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.getAlertRule("r")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    const ruleInput = {
      comparator: "gte" as const,
      cooldownMinutes: 60,
      enabled: true,
      metric: "error_rate" as const,
      minSamples: 5,
      name: "N",
      notifyPhone: true,
      purpose: "live" as const,
      targetFramework: null,
      threshold: 0.2,
      windowMinutes: 60,
    };
    await expect(repo.createAlertRule(ruleInput)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.createAlertRule(ruleInput)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.updateAlertRule("r", {})).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.deleteAlertRule("r")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(
      repo.listRecentModelRuns(NOW, null, "live")
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(repo.touchRuleEvaluated("r", NOW)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(
      repo.claimAlertTrigger({
        cooldownMinutes: 60,
        deliveryStatus: "pending",
        evaluatedAt: NOW,
        firedWindowBucket: 1,
        metric: "error_rate",
        observedValue: 0.5,
        ruleId: "r",
        ruleName: "N",
        sampleCount: 5,
        summary: "s",
        targetFramework: null,
        threshold: 0.2,
        windowMinutes: 60,
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(
      repo.updateAlertEventDelivery("e", "sent")
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(repo.listAlertEvents({ limit: 5 })).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.acknowledgeAlertEvent("e")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.listRollouts()).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.getRollout("e")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(
      repo.getActiveRolloutForFramework("tradingagents")
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(repo.createRollout(rolloutInput)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.updateRollout("e", {})).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.deleteRollout("e")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(
      repo.listSteeringDirectives({ limit: 5 })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(repo.getSteeringDirective("d")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    const steerInput = {
      childRunId: "c",
      expiresAt: null,
      instruction: "ok",
      issuedBy: "op",
      kind: "focus" as const,
      parentRunId: "p",
    };
    await expect(repo.sendSteeringDirective(steerInput)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.sendSteeringDirective(steerInput)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(
      repo.acknowledgeSteeringDirective("d", "c")
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(repo.supersedeSteeringDirective("d")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.listMemoryEntries({ limit: 5 })).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    const memInput = {
      confidence: 1,
      createdBy: "op",
      entryKey: "ek",
      expiresAt: null,
      namespace: "ns",
      scopeKey: "sc",
      sourceRunId: null,
      summary: "sum",
      tags: [],
    };
    await expect(repo.upsertMemoryEntry(memInput)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.upsertMemoryEntry(memInput)).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.archiveMemoryEntry("m")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );
    await expect(repo.deleteMemoryEntry("m")).rejects.toBeInstanceOf(
      DatabasePersistenceError
    );

    // Bucket conflict on insert rolls back transaction and returns null
    const conflictDb = createFakeDb([
      { resolve: [{ id: "rule-1" }] },
      { resolve: [] },
    ]);
    const conflictRepo = createAgentProductionRepository(conflictDb.db, {
      generateId: () => "evt-conflict",
      now: () => NOW,
    });
    expect(
      await conflictRepo.claimAlertTrigger({
        cooldownMinutes: 60,
        deliveryStatus: "pending",
        evaluatedAt: NOW,
        firedWindowBucket: 12,
        metric: "error_rate",
        observedValue: 0.5,
        ruleId: "rule-1",
        ruleName: "High err",
        sampleCount: 10,
        summary: "err",
        targetFramework: "tradingagents",
        threshold: 0.25,
        windowMinutes: 60,
      })
    ).toBeNull();
  });
});
