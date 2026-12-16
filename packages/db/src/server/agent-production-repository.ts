import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import {
  type AgentAlertDeliveryStatus,
  type AgentAlertEventRow,
  type AgentAlertMetric,
  type AgentAlertPurpose,
  type AgentAlertRuleRow,
  type AgentMemoryEntryRow,
  type AgentRolloutExperimentRow,
  type AgentRolloutStatus,
  type AgentRolloutVariantRecord,
  type AgentSteeringDirectiveRow,
  type AgentSteeringKind,
  type AgentSteeringStatus,
  agentAlertEvents,
  agentAlertRules,
  agentMemoryEntries,
  agentModelRuns,
  agentRolloutExperiments,
  agentSteeringDirectives,
} from "../schema/index.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
  databaseErrorDetails,
  type RepositoryDependencies,
} from "./repository-errors.ts";

// Repository for agent production alerting, A/B rollout experiments, parent-to-child steering
// directives, and operator-accessible long-term agent memory entries. Research/control-plane only.

const UNIQUE_VIOLATION = "23505";
const MODEL_RUN_SAMPLE_LIMIT = 2000;

export type AgentProductionModelRunSample = Readonly<{
  id: string;
  framework: string;
  purpose: string;
  variant: string | null;
  status: string;
  rating: string | null;
  durationMs: number | null;
  costUsd: number;
  finishedAt: Date | null;
  createdAt: Date;
}>;

export type AgentAlertRuleCreateInput = Readonly<{
  name: string;
  enabled: boolean;
  targetFramework: string | null;
  purpose: AgentAlertPurpose;
  metric: AgentAlertMetric;
  comparator: "gte" | "lte";
  threshold: number;
  windowMinutes: number;
  minSamples: number;
  cooldownMinutes: number;
  notifyPhone: boolean;
}>;

export type AgentAlertRuleUpdateInput = Readonly<{
  name?: string | undefined;
  enabled?: boolean | undefined;
  targetFramework?: string | null | undefined;
  purpose?: AgentAlertPurpose | undefined;
  threshold?: number | undefined;
  windowMinutes?: number | undefined;
  minSamples?: number | undefined;
  cooldownMinutes?: number | undefined;
  notifyPhone?: boolean | undefined;
}>;

export type AgentAlertClaimInput = Readonly<{
  ruleId: string;
  ruleName: string;
  targetFramework: string | null;
  metric: AgentAlertMetric;
  observedValue: number;
  threshold: number;
  sampleCount: number;
  windowMinutes: number;
  cooldownMinutes: number;
  firedWindowBucket: number;
  summary: string;
  deliveryStatus: AgentAlertDeliveryStatus;
  evaluatedAt: Date;
}>;

export type AgentAlertEventListFilter = Readonly<{
  ruleId?: string;
  unacknowledgedOnly?: boolean;
  limit: number;
}>;

export type AgentRolloutCreateInput = Readonly<{
  experimentKey: string;
  name: string;
  targetFramework: string;
  status: AgentRolloutStatus;
  variants: readonly AgentRolloutVariantRecord[];
  optInOverrides: Readonly<Record<string, string>>;
  notes: string | null;
}>;

export type AgentRolloutUpdateInput = Readonly<{
  name?: string | undefined;
  status?: AgentRolloutStatus | undefined;
  variants?: readonly AgentRolloutVariantRecord[] | undefined;
  optInOverrides?: Readonly<Record<string, string>> | undefined;
  notes?: string | null | undefined;
}>;

export type AgentRolloutListFilter = Readonly<{
  targetFramework?: string | undefined;
  status?: AgentRolloutStatus | undefined;
}>;

export type AgentSteeringSendInput = Readonly<{
  parentRunId: string;
  childRunId: string;
  kind: AgentSteeringKind;
  instruction: string;
  issuedBy: string;
  expiresAt: Date | null;
}>;

export type AgentSteeringListFilter = Readonly<{
  parentRunId?: string;
  childRunId?: string;
  status?: AgentSteeringStatus;
  afterSeq?: number;
  includeExpired?: boolean;
  limit: number;
}>;

export type AgentMemoryUpsertInput = Readonly<{
  namespace: string;
  scopeKey: string;
  entryKey: string;
  summary: string;
  tags: readonly string[];
  sourceRunId: string | null;
  confidence: number;
  expiresAt: Date | null;
  createdBy: string;
}>;

export type AgentMemoryListFilter = Readonly<{
  namespace?: string;
  scopeKey?: string;
  tag?: string;
  query?: string;
  includeArchived?: boolean;
  includeExpired?: boolean;
  limit: number;
}>;

export type AgentProductionRepository = Readonly<{
  // Alerts
  listAlertRules: () => Promise<AgentAlertRuleRow[]>;
  getAlertRule: (id: string) => Promise<AgentAlertRuleRow | null>;
  createAlertRule: (
    input: AgentAlertRuleCreateInput
  ) => Promise<AgentAlertRuleRow>;
  updateAlertRule: (
    id: string,
    input: AgentAlertRuleUpdateInput
  ) => Promise<AgentAlertRuleRow | null>;
  deleteAlertRule: (id: string) => Promise<boolean>;
  listRecentModelRuns: (
    windowStart: Date,
    targetFramework: string | null,
    purpose: AgentAlertPurpose
  ) => Promise<AgentProductionModelRunSample[]>;
  touchRuleEvaluated: (ruleId: string, evaluatedAt: Date) => Promise<void>;
  claimAlertTrigger: (
    input: AgentAlertClaimInput
  ) => Promise<AgentAlertEventRow | null>;
  updateAlertEventDelivery: (
    eventId: string,
    deliveryStatus: AgentAlertDeliveryStatus
  ) => Promise<AgentAlertEventRow | null>;
  listAlertEvents: (
    filter: AgentAlertEventListFilter
  ) => Promise<AgentAlertEventRow[]>;
  acknowledgeAlertEvent: (
    eventId: string
  ) => Promise<AgentAlertEventRow | null>;

  // Rollouts
  listRollouts: (
    filter?: AgentRolloutListFilter
  ) => Promise<AgentRolloutExperimentRow[]>;
  getRollout: (id: string) => Promise<AgentRolloutExperimentRow | null>;
  getActiveRolloutForFramework: (
    targetFramework: string
  ) => Promise<AgentRolloutExperimentRow | null>;
  createRollout: (
    input: AgentRolloutCreateInput
  ) => Promise<AgentRolloutExperimentRow>;
  updateRollout: (
    id: string,
    input: AgentRolloutUpdateInput
  ) => Promise<AgentRolloutExperimentRow | null>;
  deleteRollout: (id: string) => Promise<boolean>;
  listModelRunsForRollout: (
    targetFramework: string,
    since: Date,
    purpose: AgentAlertPurpose
  ) => Promise<AgentProductionModelRunSample[]>;

  // Steering
  listSteeringDirectives: (
    filter: AgentSteeringListFilter
  ) => Promise<AgentSteeringDirectiveRow[]>;
  getSteeringDirective: (
    id: string
  ) => Promise<AgentSteeringDirectiveRow | null>;
  sendSteeringDirective: (
    input: AgentSteeringSendInput
  ) => Promise<AgentSteeringDirectiveRow>;
  acknowledgeSteeringDirective: (
    id: string,
    acknowledgedBy: string
  ) => Promise<
    | { outcome: "updated"; directive: AgentSteeringDirectiveRow }
    | { outcome: "not-found" }
    | { outcome: "conflict" }
  >;
  supersedeSteeringDirective: (
    id: string
  ) => Promise<
    | { outcome: "updated"; directive: AgentSteeringDirectiveRow }
    | { outcome: "not-found" }
    | { outcome: "conflict" }
  >;

  // Long-term memory
  listMemoryEntries: (
    filter: AgentMemoryListFilter
  ) => Promise<AgentMemoryEntryRow[]>;
  upsertMemoryEntry: (
    input: AgentMemoryUpsertInput
  ) => Promise<AgentMemoryEntryRow>;
  archiveMemoryEntry: (id: string) => Promise<AgentMemoryEntryRow | null>;
  deleteMemoryEntry: (id: string) => Promise<boolean>;
}>;

const wrapPersistence = (operation: string, error: unknown): never => {
  const details = databaseErrorDetails(error);
  if (details.code === UNIQUE_VIOLATION) {
    throw new DatabaseConflictError(operation);
  }
  throw new DatabasePersistenceError(operation);
};

const alertRulePatch = (
  input: AgentAlertRuleUpdateInput,
  updatedAt: Date
): Record<string, unknown> => {
  const patch: Record<string, unknown> = { updatedAt };
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) patch[key] = value;
  }
  return patch;
};

export const createAgentProductionRepository = (
  database: DatabaseExecutor,
  dependencies: RepositoryDependencies = {}
): AgentProductionRepository => {
  const now = dependencies.now ?? (() => new Date());
  const generateId = dependencies.generateId ?? (() => crypto.randomUUID());

  const listModelRunsWindow = async (
    since: Date,
    targetFramework: string | null,
    purpose: AgentAlertPurpose
  ): Promise<AgentProductionModelRunSample[]> => {
    const conditions = [
      inArray(agentModelRuns.status, ["succeeded", "failed"]),
      gte(
        sql`coalesce(${agentModelRuns.finishedAt}, ${agentModelRuns.createdAt})`,
        since
      ),
    ];
    if (targetFramework !== null) {
      conditions.push(eq(agentModelRuns.framework, targetFramework));
    }
    if (purpose !== "all") {
      conditions.push(eq(agentModelRuns.purpose, purpose));
    }
    try {
      return await database
        .select({
          costUsd: agentModelRuns.costUsd,
          createdAt: agentModelRuns.createdAt,
          durationMs: agentModelRuns.durationMs,
          finishedAt: agentModelRuns.finishedAt,
          framework: agentModelRuns.framework,
          id: agentModelRuns.id,
          purpose: agentModelRuns.purpose,
          rating: agentModelRuns.rating,
          status: agentModelRuns.status,
          variant: agentModelRuns.variant,
        })
        .from(agentModelRuns)
        .where(and(...conditions))
        .orderBy(desc(agentModelRuns.createdAt), desc(agentModelRuns.id))
        .limit(MODEL_RUN_SAMPLE_LIMIT);
    } catch (error) {
      return wrapPersistence("listModelRunsWindow", error);
    }
  };

  return {
    acknowledgeAlertEvent: async (eventId) => {
      const timestamp = now();
      try {
        const [row] = await database
          .update(agentAlertEvents)
          .set({ acknowledgedAt: timestamp })
          .where(eq(agentAlertEvents.id, eventId))
          .returning();
        return row ?? null;
      } catch (error) {
        return wrapPersistence("acknowledgeAlertEvent", error);
      }
    },

    acknowledgeSteeringDirective: async (id, acknowledgedBy) => {
      const timestamp = now();
      try {
        const [updated] = await database
          .update(agentSteeringDirectives)
          .set({
            acknowledgedAt: timestamp,
            acknowledgedBy,
            status: "acknowledged",
          })
          .where(
            and(
              eq(agentSteeringDirectives.id, id),
              eq(agentSteeringDirectives.status, "pending"),
              or(
                isNull(agentSteeringDirectives.expiresAt),
                gt(agentSteeringDirectives.expiresAt, timestamp)
              )
            )
          )
          .returning();
        if (updated) return { directive: updated, outcome: "updated" };
        const [existing] = await database
          .select({ id: agentSteeringDirectives.id })
          .from(agentSteeringDirectives)
          .where(eq(agentSteeringDirectives.id, id))
          .limit(1);
        return existing ? { outcome: "conflict" } : { outcome: "not-found" };
      } catch (error) {
        return wrapPersistence("acknowledgeSteeringDirective", error);
      }
    },

    archiveMemoryEntry: async (id) => {
      const timestamp = now();
      try {
        const [row] = await database
          .update(agentMemoryEntries)
          .set({ status: "archived", updatedAt: timestamp })
          .where(eq(agentMemoryEntries.id, id))
          .returning();
        return row ?? null;
      } catch (error) {
        return wrapPersistence("archiveMemoryEntry", error);
      }
    },

    claimAlertTrigger: async (input) => {
      const cooldownCutoff = new Date(
        input.evaluatedAt.getTime() - input.cooldownMinutes * 60_000
      );
      const conflictSentinel = Symbol("alert-bucket-conflict");
      try {
        return await withTransaction(database, async (tx) => {
          const [claimed] = await tx
            .update(agentAlertRules)
            .set({
              lastEvaluatedAt: input.evaluatedAt,
              lastTriggeredAt: input.evaluatedAt,
            })
            .where(
              and(
                eq(agentAlertRules.id, input.ruleId),
                eq(agentAlertRules.enabled, true),
                or(
                  isNull(agentAlertRules.lastTriggeredAt),
                  lte(agentAlertRules.lastTriggeredAt, cooldownCutoff)
                )
              )
            )
            .returning({ id: agentAlertRules.id });
          if (!claimed) return null;
          const [event] = await tx
            .insert(agentAlertEvents)
            .values({
              deliveryStatus: input.deliveryStatus,
              firedAt: input.evaluatedAt,
              firedWindowBucket: input.firedWindowBucket,
              id: generateId(),
              metric: input.metric,
              observedValue: input.observedValue,
              ruleId: input.ruleId,
              ruleName: input.ruleName,
              sampleCount: input.sampleCount,
              summary: input.summary,
              targetFramework: input.targetFramework,
              threshold: input.threshold,
              windowMinutes: input.windowMinutes,
            })
            .onConflictDoNothing()
            .returning();
          if (!event) throw conflictSentinel;
          return event;
        });
      } catch (error) {
        if (error === conflictSentinel) return null;
        return wrapPersistence("claimAlertTrigger", error);
      }
    },

    createAlertRule: async (input) => {
      const timestamp = now();
      try {
        const [row] = await database
          .insert(agentAlertRules)
          .values({
            comparator: input.comparator,
            cooldownMinutes: input.cooldownMinutes,
            createdAt: timestamp,
            enabled: input.enabled,
            id: generateId(),
            metric: input.metric,
            minSamples: input.minSamples,
            name: input.name,
            notifyPhone: input.notifyPhone,
            purpose: input.purpose,
            targetFramework: input.targetFramework,
            threshold: input.threshold,
            updatedAt: timestamp,
            windowMinutes: input.windowMinutes,
          })
          .returning();
        if (!row) throw new DatabasePersistenceError("createAlertRule");
        return row;
      } catch (error) {
        if (error instanceof DatabasePersistenceError) throw error;
        return wrapPersistence("createAlertRule", error);
      }
    },

    createRollout: async (input) => {
      const timestamp = now();
      try {
        const [row] = await database
          .insert(agentRolloutExperiments)
          .values({
            createdAt: timestamp,
            experimentKey: input.experimentKey,
            id: generateId(),
            name: input.name,
            notes: input.notes,
            optInOverrides: { ...input.optInOverrides },
            status: input.status,
            targetFramework: input.targetFramework,
            updatedAt: timestamp,
            variants: [...input.variants],
          })
          .returning();
        if (!row) throw new DatabasePersistenceError("createRollout");
        return row;
      } catch (error) {
        if (error instanceof DatabasePersistenceError) throw error;
        return wrapPersistence("createRollout", error);
      }
    },

    deleteAlertRule: async (id) => {
      try {
        const rows = await database
          .delete(agentAlertRules)
          .where(eq(agentAlertRules.id, id))
          .returning({ id: agentAlertRules.id });
        return rows.length > 0;
      } catch (error) {
        return wrapPersistence("deleteAlertRule", error);
      }
    },

    deleteMemoryEntry: async (id) => {
      try {
        const rows = await database
          .delete(agentMemoryEntries)
          .where(eq(agentMemoryEntries.id, id))
          .returning({ id: agentMemoryEntries.id });
        return rows.length > 0;
      } catch (error) {
        return wrapPersistence("deleteMemoryEntry", error);
      }
    },

    deleteRollout: async (id) => {
      try {
        const rows = await database
          .delete(agentRolloutExperiments)
          .where(eq(agentRolloutExperiments.id, id))
          .returning({ id: agentRolloutExperiments.id });
        return rows.length > 0;
      } catch (error) {
        return wrapPersistence("deleteRollout", error);
      }
    },

    getActiveRolloutForFramework: async (targetFramework) => {
      try {
        const [row] = await database
          .select()
          .from(agentRolloutExperiments)
          .where(
            and(
              eq(agentRolloutExperiments.targetFramework, targetFramework),
              eq(agentRolloutExperiments.status, "active")
            )
          )
          .limit(1);
        return row ?? null;
      } catch (error) {
        return wrapPersistence("getActiveRolloutForFramework", error);
      }
    },

    getAlertRule: async (id) => {
      try {
        const [row] = await database
          .select()
          .from(agentAlertRules)
          .where(eq(agentAlertRules.id, id))
          .limit(1);
        return row ?? null;
      } catch (error) {
        return wrapPersistence("getAlertRule", error);
      }
    },

    getRollout: async (id) => {
      try {
        const [row] = await database
          .select()
          .from(agentRolloutExperiments)
          .where(eq(agentRolloutExperiments.id, id))
          .limit(1);
        return row ?? null;
      } catch (error) {
        return wrapPersistence("getRollout", error);
      }
    },

    getSteeringDirective: async (id) => {
      try {
        const [row] = await database
          .select()
          .from(agentSteeringDirectives)
          .where(eq(agentSteeringDirectives.id, id))
          .limit(1);
        return row ?? null;
      } catch (error) {
        return wrapPersistence("getSteeringDirective", error);
      }
    },

    listAlertEvents: async (filter) => {
      const conditions: SQL[] = [];
      if (filter.ruleId !== undefined) {
        conditions.push(eq(agentAlertEvents.ruleId, filter.ruleId));
      }
      if (filter.unacknowledgedOnly === true) {
        conditions.push(isNull(agentAlertEvents.acknowledgedAt));
      }
      try {
        return await database
          .select()
          .from(agentAlertEvents)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(agentAlertEvents.firedAt), desc(agentAlertEvents.id))
          .limit(filter.limit);
      } catch (error) {
        return wrapPersistence("listAlertEvents", error);
      }
    },
    listAlertRules: async () => {
      try {
        return await database
          .select()
          .from(agentAlertRules)
          .orderBy(desc(agentAlertRules.updatedAt), desc(agentAlertRules.id));
      } catch (error) {
        return wrapPersistence("listAlertRules", error);
      }
    },

    listMemoryEntries: async (filter) => {
      const timestamp = now();
      const conditions: SQL[] = [];
      if (filter.namespace !== undefined) {
        conditions.push(eq(agentMemoryEntries.namespace, filter.namespace));
      }
      if (filter.scopeKey !== undefined) {
        conditions.push(eq(agentMemoryEntries.scopeKey, filter.scopeKey));
      }
      if (filter.includeArchived !== true) {
        conditions.push(eq(agentMemoryEntries.status, "active"));
      }
      if (filter.includeExpired !== true) {
        conditions.push(
          sql`(${agentMemoryEntries.expiresAt} is null or ${agentMemoryEntries.expiresAt} > ${timestamp})`
        );
      }
      if (filter.tag !== undefined) {
        conditions.push(
          sql`${agentMemoryEntries.tags} @> ${JSON.stringify([filter.tag])}::jsonb`
        );
      }
      if (filter.query !== undefined && filter.query.trim().length > 0) {
        const pattern = `%${filter.query.trim().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
        conditions.push(
          sql`(${agentMemoryEntries.summary} ilike ${pattern} escape '\\' or ${agentMemoryEntries.entryKey} ilike ${pattern} escape '\\')`
        );
      }
      try {
        return await database
          .select()
          .from(agentMemoryEntries)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(
            desc(agentMemoryEntries.confidence),
            desc(agentMemoryEntries.updatedAt),
            desc(agentMemoryEntries.id)
          )
          .limit(filter.limit);
      } catch (error) {
        return wrapPersistence("listMemoryEntries", error);
      }
    },

    listModelRunsForRollout: (targetFramework, since, purpose) =>
      listModelRunsWindow(since, targetFramework, purpose),

    listRecentModelRuns: (windowStart, targetFramework, purpose) =>
      listModelRunsWindow(windowStart, targetFramework, purpose),

    listRollouts: async (filter) => {
      const conditions: SQL[] = [];
      if (filter?.targetFramework !== undefined) {
        conditions.push(
          eq(agentRolloutExperiments.targetFramework, filter.targetFramework)
        );
      }
      if (filter?.status !== undefined) {
        conditions.push(eq(agentRolloutExperiments.status, filter.status));
      }
      try {
        return await database
          .select()
          .from(agentRolloutExperiments)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(
            desc(agentRolloutExperiments.updatedAt),
            desc(agentRolloutExperiments.id)
          );
      } catch (error) {
        return wrapPersistence("listRollouts", error);
      }
    },

    listSteeringDirectives: async (filter) => {
      const timestamp = now();
      const conditions: SQL[] = [];
      if (filter.parentRunId !== undefined) {
        conditions.push(
          eq(agentSteeringDirectives.parentRunId, filter.parentRunId)
        );
      }
      if (filter.childRunId !== undefined) {
        conditions.push(
          eq(agentSteeringDirectives.childRunId, filter.childRunId)
        );
      }
      if (filter.status !== undefined) {
        conditions.push(eq(agentSteeringDirectives.status, filter.status));
      }
      if (filter.afterSeq !== undefined) {
        conditions.push(gt(agentSteeringDirectives.seq, filter.afterSeq));
      }
      if (filter.includeExpired !== true) {
        conditions.push(
          sql`(${agentSteeringDirectives.expiresAt} is null or ${agentSteeringDirectives.expiresAt} > ${timestamp})`
        );
      }
      try {
        return await database
          .select()
          .from(agentSteeringDirectives)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(
            asc(agentSteeringDirectives.seq),
            asc(agentSteeringDirectives.id)
          )
          .limit(filter.limit);
      } catch (error) {
        return wrapPersistence("listSteeringDirectives", error);
      }
    },

    sendSteeringDirective: async (input) => {
      const timestamp = now();
      try {
        return await withTransaction(database, async (tx) => {
          // Serialize per-parentRunId seq allocation to guarantee monotonic commit order
          // with zero MVCC visibility gaps for polling child runs.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${input.parentRunId}, 0))`
          );
          const [maxRow] = await tx
            .select({
              maxSeq: sql<number>`coalesce(max(${agentSteeringDirectives.seq}), 0)`,
            })
            .from(agentSteeringDirectives)
            .where(eq(agentSteeringDirectives.parentRunId, input.parentRunId));
          const nextSeq = Number(maxRow?.maxSeq ?? 0) + 1;
          const [row] = await tx
            .insert(agentSteeringDirectives)
            .values({
              childRunId: input.childRunId,
              createdAt: timestamp,
              expiresAt: input.expiresAt,
              id: generateId(),
              instruction: input.instruction,
              issuedBy: input.issuedBy,
              kind: input.kind,
              parentRunId: input.parentRunId,
              seq: nextSeq,
              status: "pending",
            })
            .returning();
          if (!row) throw new DatabasePersistenceError("sendSteeringDirective");
          return row;
        });
      } catch (error) {
        if (error instanceof DatabasePersistenceError) throw error;
        return wrapPersistence("sendSteeringDirective", error);
      }
    },

    supersedeSteeringDirective: async (id) => {
      try {
        const [updated] = await database
          .update(agentSteeringDirectives)
          .set({ status: "superseded" })
          .where(
            and(
              eq(agentSteeringDirectives.id, id),
              eq(agentSteeringDirectives.status, "pending")
            )
          )
          .returning();
        if (updated) return { directive: updated, outcome: "updated" };
        const [existing] = await database
          .select({ id: agentSteeringDirectives.id })
          .from(agentSteeringDirectives)
          .where(eq(agentSteeringDirectives.id, id))
          .limit(1);
        return existing ? { outcome: "conflict" } : { outcome: "not-found" };
      } catch (error) {
        return wrapPersistence("supersedeSteeringDirective", error);
      }
    },

    touchRuleEvaluated: async (ruleId, evaluatedAt) => {
      try {
        await database
          .update(agentAlertRules)
          .set({ lastEvaluatedAt: evaluatedAt })
          .where(eq(agentAlertRules.id, ruleId));
      } catch (error) {
        wrapPersistence("touchRuleEvaluated", error);
      }
    },

    updateAlertEventDelivery: async (eventId, deliveryStatus) => {
      try {
        const [row] = await database
          .update(agentAlertEvents)
          .set({ deliveryStatus })
          .where(eq(agentAlertEvents.id, eventId))
          .returning();
        return row ?? null;
      } catch (error) {
        return wrapPersistence("updateAlertEventDelivery", error);
      }
    },

    updateAlertRule: async (id, input) => {
      try {
        const [row] = await database
          .update(agentAlertRules)
          .set(alertRulePatch(input, now()))
          .where(eq(agentAlertRules.id, id))
          .returning();
        return row ?? null;
      } catch (error) {
        return wrapPersistence("updateAlertRule", error);
      }
    },

    updateRollout: async (id, input) => {
      const patch: Record<string, unknown> = { updatedAt: now() };
      if (input.name !== undefined) patch["name"] = input.name;
      if (input.status !== undefined) patch["status"] = input.status;
      if (input.variants !== undefined) patch["variants"] = [...input.variants];
      if (input.optInOverrides !== undefined) {
        patch["optInOverrides"] = { ...input.optInOverrides };
      }
      if (input.notes !== undefined) patch["notes"] = input.notes;
      try {
        const [row] = await database
          .update(agentRolloutExperiments)
          .set(patch)
          .where(eq(agentRolloutExperiments.id, id))
          .returning();
        return row ?? null;
      } catch (error) {
        return wrapPersistence("updateRollout", error);
      }
    },

    upsertMemoryEntry: async (input) => {
      const timestamp = now();
      try {
        const [row] = await database
          .insert(agentMemoryEntries)
          .values({
            confidence: input.confidence,
            createdAt: timestamp,
            createdBy: input.createdBy,
            entryKey: input.entryKey,
            expiresAt: input.expiresAt,
            id: generateId(),
            namespace: input.namespace,
            scopeKey: input.scopeKey,
            sourceRunId: input.sourceRunId,
            status: "active",
            summary: input.summary,
            tags: [...input.tags],
            updatedAt: timestamp,
          })
          .onConflictDoUpdate({
            set: {
              confidence: input.confidence,
              expiresAt: input.expiresAt,
              sourceRunId: input.sourceRunId,
              status: "active",
              summary: input.summary,
              tags: [...input.tags],
              updatedAt: timestamp,
            },
            target: [
              agentMemoryEntries.namespace,
              agentMemoryEntries.scopeKey,
              agentMemoryEntries.entryKey,
            ],
          })
          .returning();
        if (!row) throw new DatabasePersistenceError("upsertMemoryEntry");
        return row;
      } catch (error) {
        if (error instanceof DatabasePersistenceError) throw error;
        return wrapPersistence("upsertMemoryEntry", error);
      }
    },
  };
};
