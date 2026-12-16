import type {
  AgentAlertEventRow,
  AgentAlertRuleRow,
} from "@darkfactory/db/schema";
import {
  type AgentProductionRepository,
  DatabaseConflictError,
  DatabasePersistenceError,
} from "@darkfactory/db/server";
import type { NotificationFetch } from "@darkfactory/notifications/server";
import { implement } from "@orpc/server";

import {
  alertWindowBucket,
  containsDisallowedAgentText,
  evaluateAgentAlertRule,
  expectedComparatorForMetric,
  formatOperationalAlertNotification,
  isValidThresholdForMetric,
} from "../agent-production-alerts.ts";
import {
  assignRolloutVariant,
  compareRolloutVariants,
  validateRolloutConfig,
} from "../agent-rollouts.ts";
import { appContract } from "../contract.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import { sendPriceAlertsNtfy } from "./price-alerts-ntfy.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// Operator control-plane router for agent production alerting, Postgres A/B rollouts,
// parent-to-child steering directives, and accessible long-term agent memory.
// Read-only agent viewers are explicitly refused on all procedures (same as observability.ts).
// Research/control-plane only: zero live orders, arming, risk limits, or equity share paths.

const api = implement(appContract).$context<ApiContext>();

export type AgentProductionOptions = Readonly<{
  notify?: NotificationFetch;
  now?: () => Date;
}>;

let agentProductionOptions: AgentProductionOptions = {};

export const setAgentProductionOptionsForTesting = (
  options: AgentProductionOptions
): void => {
  agentProductionOptions = options;
};

const currentTime = (): Date =>
  (agentProductionOptions.now ?? (() => new Date()))();

type AgentProductionErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "STORAGE_ERROR";

type AgentProductionErrorFactories = Readonly<
  Record<AgentProductionErrorCode, (options?: { message?: string }) => Error>
>;

const err = (errors: unknown): AgentProductionErrorFactories =>
  errors as AgentProductionErrorFactories;

const AGENT_PRODUCTION_STORAGE_NOT_CONFIGURED = storageNotConfiguredMessage(
  "Agent production controls"
);

const repositoryFor = (
  context: ApiContext,
  errors: unknown
): AgentProductionRepository => {
  const repository = context.repositories.agentProduction;
  if (repository === undefined) {
    throw err(errors).STORAGE_ERROR({
      message: AGENT_PRODUCTION_STORAGE_NOT_CONFIGURED,
    });
  }
  return repository;
};

const assertNotViewer = (context: ApiContext, errors: unknown): void => {
  if (context.callerIsAgentViewer === true) {
    throw err(errors).FORBIDDEN({ message: "Operator access required" });
  }
};

const assertSafeText = (
  value: string,
  field: string,
  errors: unknown
): void => {
  if (containsDisallowedAgentText(value)) {
    throw err(errors).VALIDATION_ERROR({
      message: `${field} contains disallowed secret, account ID, email, or control characters`,
    });
  }
};

const mapPersistenceError = (error: unknown, errors: unknown): never => {
  if (error instanceof DatabaseConflictError) {
    throw err(errors).CONFLICT({ message: error.message });
  }
  if (error instanceof DatabasePersistenceError) {
    throw err(errors).STORAGE_ERROR({ message: error.message });
  }
  throw error;
};

const runRepo = async <T>(
  errors: unknown,
  fn: () => Promise<T>
): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    return mapPersistenceError(error, errors);
  }
};

// --- Alerts ---

const alertsListRules = api.agentProduction.alerts.listRules
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const rules = await runRepo(errors, () => repo.listAlertRules());
    return { rules };
  });

const alertsCreateRule = api.agentProduction.alerts.createRule
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    assertSafeText(input.name, "Rule name", errors);
    const repo = repositoryFor(context, errors);
    const comparator =
      input.comparator ?? expectedComparatorForMetric(input.metric);
    const rule = await runRepo(errors, () =>
      repo.createAlertRule({
        comparator,
        cooldownMinutes: input.cooldownMinutes,
        enabled: input.enabled,
        metric: input.metric,
        minSamples: input.minSamples,
        name: input.name,
        notifyPhone: input.notifyPhone,
        purpose: input.purpose,
        targetFramework: input.targetFramework,
        threshold: input.threshold,
        windowMinutes: input.windowMinutes,
      })
    );
    return { rule };
  });

const alertsUpdateRule = api.agentProduction.alerts.updateRule
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    if (input.name !== undefined) {
      assertSafeText(input.name, "Rule name", errors);
    }
    const repo = repositoryFor(context, errors);
    const existing = await runRepo(errors, () => repo.getAlertRule(input.id));
    if (existing === null) {
      throw err(errors).NOT_FOUND({ message: "Alert rule not found" });
    }
    if (
      input.threshold !== undefined &&
      !isValidThresholdForMetric(existing.metric, input.threshold)
    ) {
      throw err(errors).VALIDATION_ERROR({
        message: `Threshold ${input.threshold} is out of range for ${existing.metric}`,
      });
    }
    const { id, ...patch } = input;
    const rule = await runRepo(errors, () => repo.updateAlertRule(id, patch));
    if (rule === null) {
      throw err(errors).NOT_FOUND({ message: "Alert rule not found" });
    }
    return { rule };
  });

const alertsDeleteRule = api.agentProduction.alerts.deleteRule
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const deleted = await runRepo(errors, () => repo.deleteAlertRule(input.id));
    return { deleted };
  });

const alertsListEvents = api.agentProduction.alerts.listEvents
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const events = await runRepo(errors, () =>
      repo.listAlertEvents({
        ...(input?.ruleId === undefined ? {} : { ruleId: input.ruleId }),
        ...(input?.unacknowledgedOnly === undefined
          ? {}
          : { unacknowledgedOnly: input.unacknowledgedOnly }),
        limit: input?.limit ?? 50,
      })
    );
    return { events };
  });

const alertsAcknowledgeEvent = api.agentProduction.alerts.acknowledgeEvent
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const event = await runRepo(errors, () =>
      repo.acknowledgeAlertEvent(input.id)
    );
    if (event === null) {
      throw err(errors).NOT_FOUND({ message: "Alert event not found" });
    }
    return { event };
  });

type SkippedRuleSummary = Readonly<{
  ruleId: string;
  reason:
    | "disabled"
    | "insufficient-samples"
    | "cooldown"
    | "below-threshold"
    | "duplicate-window";
  observedValue: number | null;
  sampleCount: number;
}>;

const evaluateOneRule = async (
  repo: AgentProductionRepository,
  rule: AgentAlertRuleRow,
  ntfyConfig: ApiContext["priceAlertsNtfy"],
  now: Date,
  errors: unknown
): Promise<
  | Readonly<{ kind: "triggered"; event: AgentAlertEventRow }>
  | Readonly<{ kind: "skipped"; skipped: SkippedRuleSummary }>
> => {
  if (!rule.enabled) {
    return {
      kind: "skipped",
      skipped: {
        observedValue: null,
        reason: "disabled",
        ruleId: rule.id,
        sampleCount: 0,
      },
    };
  }
  const windowStart = new Date(now.getTime() - rule.windowMinutes * 60_000);
  const samples = await runRepo(errors, () =>
    repo.listRecentModelRuns(windowStart, rule.targetFramework, rule.purpose)
  );
  const evaluation = evaluateAgentAlertRule(rule, samples, now);
  if (evaluation.reason !== "triggered") {
    await runRepo(errors, () => repo.touchRuleEvaluated(rule.id, now));
    return {
      kind: "skipped",
      skipped: {
        observedValue: evaluation.observedValue,
        reason: evaluation.reason,
        ruleId: rule.id,
        sampleCount: evaluation.sampleCount,
      },
    };
  }
  const bucket = alertWindowBucket(now, rule.cooldownMinutes);
  const effectiveNtfy = ntfyConfig ?? null;
  const initialDelivery = rule.notifyPhone
    ? effectiveNtfy === null
      ? "not-configured"
      : "pending"
    : "skipped";
  const claimed = await runRepo(errors, () =>
    repo.claimAlertTrigger({
      cooldownMinutes: rule.cooldownMinutes,
      deliveryStatus: initialDelivery,
      evaluatedAt: now,
      firedWindowBucket: bucket,
      metric: rule.metric,
      observedValue: evaluation.observedValue,
      ruleId: rule.id,
      ruleName: rule.name,
      sampleCount: evaluation.sampleCount,
      summary: evaluation.summary,
      targetFramework: rule.targetFramework,
      threshold: rule.threshold,
      windowMinutes: rule.windowMinutes,
    })
  );
  if (claimed === null) {
    return {
      kind: "skipped",
      skipped: {
        observedValue: evaluation.observedValue,
        reason: "duplicate-window",
        ruleId: rule.id,
        sampleCount: evaluation.sampleCount,
      },
    };
  }
  if (initialDelivery !== "pending") {
    return { event: claimed, kind: "triggered" };
  }
  const message = formatOperationalAlertNotification(
    rule,
    evaluation.observedValue,
    evaluation.sampleCount
  );
  const delivery = await sendPriceAlertsNtfy(
    effectiveNtfy,
    message,
    `agent-alert:${rule.id}:${bucket}`,
    now,
    agentProductionOptions.notify,
    {
      configurationRef: "agent-alerts-ntfy",
      purpose: "operational-alert",
      recipientKey: "agent-operational-alerts",
      recipientRef: "agent-operational-alerts",
    }
  );
  const updated = await runRepo(errors, () =>
    repo.updateAlertEventDelivery(claimed.id, delivery)
  );
  return { event: updated ?? claimed, kind: "triggered" };
};

const alertsEvaluateNow = api.agentProduction.alerts.evaluateNow
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const now = currentTime();
    const rules =
      input?.ruleId === undefined
        ? await runRepo(errors, () => repo.listAlertRules())
        : await runRepo(errors, async () => {
            const single = await repo.getAlertRule(input.ruleId as string);
            return single === null ? [] : [single];
          });
    if (input?.ruleId !== undefined && rules.length === 0) {
      throw err(errors).NOT_FOUND({ message: "Alert rule not found" });
    }
    const triggeredEvents: AgentAlertEventRow[] = [];
    const skippedRules: SkippedRuleSummary[] = [];
    for (const rule of rules) {
      const result = await evaluateOneRule(
        repo,
        rule,
        context.priceAlertsNtfy,
        now,
        errors
      );
      if (result.kind === "triggered") triggeredEvents.push(result.event);
      else skippedRules.push(result.skipped);
    }
    return {
      evaluatedAt: now,
      evaluatedRules: rules.length,
      skippedRules,
      triggeredEvents,
    };
  });

// --- Rollouts ---

const validateRolloutVariantText = (
  variants:
    | readonly Readonly<{
        model?: string | null | undefined;
        promptVersion?: string | null | undefined;
        toolsetVersion?: string | null | undefined;
      }>[]
    | undefined,
  errors: unknown
): void => {
  if (variants === undefined) return;
  for (const variant of variants) {
    if (variant.model) assertSafeText(variant.model, "Variant model", errors);
    if (variant.promptVersion) {
      assertSafeText(variant.promptVersion, "Variant prompt version", errors);
    }
    if (variant.toolsetVersion) {
      assertSafeText(variant.toolsetVersion, "Variant toolset version", errors);
    }
  }
};

const validateRolloutSafeText = (
  input: Readonly<{
    name?: string | undefined;
    notes?: string | null | undefined;
    optInOverrides?: Readonly<Record<string, string>> | undefined;
    variants?:
      | readonly Readonly<{
          model?: string | null | undefined;
          promptVersion?: string | null | undefined;
          toolsetVersion?: string | null | undefined;
        }>[]
      | undefined;
  }>,
  errors: unknown
): void => {
  if (input.name !== undefined) {
    assertSafeText(input.name, "Experiment name", errors);
  }
  if (input.notes !== undefined && input.notes !== null) {
    assertSafeText(input.notes, "Experiment notes", errors);
  }
  if (input.optInOverrides !== undefined) {
    for (const subjectId of Object.keys(input.optInOverrides)) {
      assertSafeText(subjectId, "Opt-in subject ID", errors);
    }
  }
  validateRolloutVariantText(input.variants, errors);
};

const rolloutsList = api.agentProduction.rollouts.list
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const experiments = await runRepo(errors, () => repo.listRollouts(input));
    return { experiments };
  });

const rolloutsCreate = api.agentProduction.rollouts.create
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    validateRolloutSafeText(input, errors);
    const repo = repositoryFor(context, errors);
    const experiment = await runRepo(errors, () =>
      repo.createRollout({
        experimentKey: input.experimentKey,
        name: input.name,
        notes: input.notes ?? null,
        optInOverrides: input.optInOverrides,
        status: input.status,
        targetFramework: input.targetFramework,
        variants: input.variants,
      })
    );
    return { experiment };
  });

const rolloutsUpdate = api.agentProduction.rollouts.update
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    validateRolloutSafeText(input, errors);
    const repo = repositoryFor(context, errors);
    const existing = await runRepo(errors, () => repo.getRollout(input.id));
    if (existing === null) {
      throw err(errors).NOT_FOUND({ message: "Rollout experiment not found" });
    }
    const mergedVariants = input.variants ?? existing.variants;
    const mergedOverrides = input.optInOverrides ?? existing.optInOverrides;
    const configError = validateRolloutConfig(mergedVariants, mergedOverrides);
    if (configError !== null) {
      throw err(errors).VALIDATION_ERROR({ message: configError });
    }
    const { id, ...patch } = input;
    const experiment = await runRepo(errors, () =>
      repo.updateRollout(id, patch)
    );
    if (experiment === null) {
      throw err(errors).NOT_FOUND({ message: "Rollout experiment not found" });
    }
    return { experiment };
  });

const rolloutsDelete = api.agentProduction.rollouts.delete
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const deleted = await runRepo(errors, () => repo.deleteRollout(input.id));
    return { deleted };
  });

const rolloutsPreviewAssignment = api.agentProduction.rollouts.previewAssignment
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    assertSafeText(input.subjectId, "Subject ID", errors);
    const repo = repositoryFor(context, errors);
    const experiment = await runRepo(errors, () => repo.getRollout(input.id));
    if (experiment === null) {
      throw err(errors).NOT_FOUND({ message: "Rollout experiment not found" });
    }
    const assignment = assignRolloutVariant(experiment, input.subjectId);
    return { assignment };
  });

const rolloutsAssign = api.agentProduction.rollouts.assign
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    assertSafeText(input.subjectId, "Subject ID", errors);
    const repo = repositoryFor(context, errors);
    const experiment = await runRepo(errors, () =>
      repo.getActiveRolloutForFramework(input.targetFramework)
    );
    if (experiment === null) {
      return { assignment: null };
    }
    return { assignment: assignRolloutVariant(experiment, input.subjectId) };
  });

const rolloutsCompare = api.agentProduction.rollouts.compare
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const experiment = await runRepo(errors, () => repo.getRollout(input.id));
    if (experiment === null) {
      throw err(errors).NOT_FOUND({ message: "Rollout experiment not found" });
    }
    const runs = await runRepo(errors, () =>
      repo.listModelRunsForRollout(
        experiment.targetFramework,
        experiment.createdAt,
        input.purpose
      )
    );
    const arms = [...compareRolloutVariants(experiment, runs)];
    return { arms, experiment };
  });

// --- Steering ---

const steeringList = api.agentProduction.steering.list
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const directives = await runRepo(errors, () =>
      repo.listSteeringDirectives({
        ...(input?.parentRunId === undefined
          ? {}
          : { parentRunId: input.parentRunId }),
        ...(input?.childRunId === undefined
          ? {}
          : { childRunId: input.childRunId }),
        ...(input?.status === undefined ? {} : { status: input.status }),
        ...(input?.afterSeq === undefined ? {} : { afterSeq: input.afterSeq }),
        ...(input?.includeExpired === undefined
          ? {}
          : { includeExpired: input.includeExpired }),
        limit: input?.limit ?? 50,
      })
    );
    return { directives };
  });

const steeringSend = api.agentProduction.steering.send
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    assertSafeText(input.instruction, "Steering instruction", errors);
    const repo = repositoryFor(context, errors);
    const directive = await runRepo(errors, () =>
      repo.sendSteeringDirective({
        childRunId: input.childRunId,
        expiresAt: input.expiresAt ?? null,
        instruction: input.instruction,
        issuedBy: context.principal.userId,
        kind: input.kind,
        parentRunId: input.parentRunId,
      })
    );
    return { directive };
  });

const steeringAcknowledge = api.agentProduction.steering.acknowledge
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    if (input.acknowledgedBy !== undefined) {
      assertSafeText(input.acknowledgedBy, "Acknowledged by", errors);
    }
    const repo = repositoryFor(context, errors);
    const actor = input.acknowledgedBy ?? context.principal.userId;
    const result = await runRepo(errors, () =>
      repo.acknowledgeSteeringDirective(input.id, actor)
    );
    if (result.outcome === "not-found") {
      throw err(errors).NOT_FOUND({ message: "Steering directive not found" });
    }
    if (result.outcome === "conflict") {
      throw err(errors).CONFLICT({
        message: "Steering directive is no longer pending or has expired",
      });
    }
    return { directive: result.directive };
  });

const steeringSupersede = api.agentProduction.steering.supersede
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const result = await runRepo(errors, () =>
      repo.supersedeSteeringDirective(input.id)
    );
    if (result.outcome === "not-found") {
      throw err(errors).NOT_FOUND({ message: "Steering directive not found" });
    }
    if (result.outcome === "conflict") {
      throw err(errors).CONFLICT({
        message: "Steering directive is no longer pending",
      });
    }
    return { directive: result.directive };
  });

// --- Long-Term Memory ---

const memoryList = api.agentProduction.memory.list
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const entries = await runRepo(errors, () =>
      repo.listMemoryEntries({
        ...(input?.namespace === undefined
          ? {}
          : { namespace: input.namespace }),
        ...(input?.scopeKey === undefined ? {} : { scopeKey: input.scopeKey }),
        ...(input?.tag === undefined ? {} : { tag: input.tag }),
        ...(input?.query === undefined ? {} : { query: input.query }),
        ...(input?.includeArchived === undefined
          ? {}
          : { includeArchived: input.includeArchived }),
        ...(input?.includeExpired === undefined
          ? {}
          : { includeExpired: input.includeExpired }),
        limit: input?.limit ?? 50,
      })
    );
    return { entries };
  });

const memoryUpsert = api.agentProduction.memory.upsert
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    assertSafeText(input.scopeKey, "Memory scope key", errors);
    assertSafeText(input.entryKey, "Memory entry key", errors);
    assertSafeText(input.summary, "Memory summary", errors);
    for (const tag of input.tags) {
      assertSafeText(tag, "Memory tag", errors);
    }
    const repo = repositoryFor(context, errors);
    const entry = await runRepo(errors, () =>
      repo.upsertMemoryEntry({
        confidence: input.confidence,
        createdBy: context.principal.userId,
        entryKey: input.entryKey,
        expiresAt: input.expiresAt ?? null,
        namespace: input.namespace,
        scopeKey: input.scopeKey,
        sourceRunId: input.sourceRunId ?? null,
        summary: input.summary,
        tags: input.tags,
      })
    );
    return { entry };
  });

const memoryArchive = api.agentProduction.memory.archive
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const entry = await runRepo(errors, () =>
      repo.archiveMemoryEntry(input.id)
    );
    if (entry === null) {
      throw err(errors).NOT_FOUND({ message: "Memory entry not found" });
    }
    return { entry };
  });

const memoryDelete = api.agentProduction.memory.delete
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    assertNotViewer(context, errors);
    const repo = repositoryFor(context, errors);
    const deleted = await runRepo(errors, () =>
      repo.deleteMemoryEntry(input.id)
    );
    return { deleted };
  });

export const agentProductionRouter = {
  alerts: {
    acknowledgeEvent: alertsAcknowledgeEvent,
    createRule: alertsCreateRule,
    deleteRule: alertsDeleteRule,
    evaluateNow: alertsEvaluateNow,
    listEvents: alertsListEvents,
    listRules: alertsListRules,
    updateRule: alertsUpdateRule,
  },
  memory: {
    archive: memoryArchive,
    delete: memoryDelete,
    list: memoryList,
    upsert: memoryUpsert,
  },
  rollouts: {
    assign: rolloutsAssign,
    compare: rolloutsCompare,
    create: rolloutsCreate,
    delete: rolloutsDelete,
    list: rolloutsList,
    previewAssignment: rolloutsPreviewAssignment,
    update: rolloutsUpdate,
  },
  steering: {
    acknowledge: steeringAcknowledge,
    list: steeringList,
    send: steeringSend,
    supersede: steeringSupersede,
  },
};
