"use client";

import {
  type AgentAlertEvaluateOutput,
  type AgentAlertEventOutput,
  type AgentAlertMetricKind,
  type AgentAlertRuleOutput,
  type AgentMemoryEntryOutput,
  type AgentRolloutArmSummaryOutput,
  type AgentRolloutAssignmentOutput,
  type AgentRolloutExperimentOutput,
  type AgentRolloutVariantOutput,
  type AgentSteeringDirectiveOutput,
  type ApiClient,
  createApiClient,
} from "@darkfactory/api";

import { describeAgentOpsFailure } from "./agent-ops-client.tsx";

export type AgentProductionTab = "rollouts" | "alerts" | "memory" | "steering";

export interface AgentProductionGateway {
  readonly acknowledgeEvent: (
    id: string
  ) => Promise<{ event: AgentAlertEventOutput }>;
  readonly acknowledgeSteering: (
    id: string
  ) => Promise<{ directive: AgentSteeringDirectiveOutput }>;
  readonly archiveMemory: (
    id: string
  ) => Promise<{ entry: AgentMemoryEntryOutput }>;
  readonly compareRollout: (id: string) => Promise<{
    experiment: AgentRolloutExperimentOutput;
    arms: AgentRolloutArmSummaryOutput[];
  }>;
  readonly createRollout: (input: {
    experimentKey: string;
    name: string;
    targetFramework: string;
    status: "draft" | "active" | "paused" | "archived";
    variants: AgentRolloutVariantOutput[];
    optInOverrides: Record<string, string>;
    notes?: string | null;
  }) => Promise<{ experiment: AgentRolloutExperimentOutput }>;
  readonly createRule: (input: {
    name: string;
    targetFramework: string | null;
    metric: AgentAlertMetricKind;
    threshold: number;
    windowMinutes: number;
    minSamples: number;
    cooldownMinutes: number;
    notifyPhone: boolean;
  }) => Promise<{ rule: AgentAlertRuleOutput }>;
  readonly deleteMemory: (id: string) => Promise<{ deleted: boolean }>;
  readonly deleteRollout: (id: string) => Promise<{ deleted: boolean }>;
  readonly deleteRule: (id: string) => Promise<{ deleted: boolean }>;
  readonly evaluateNow: () => Promise<AgentAlertEvaluateOutput>;
  readonly listEvents: () => Promise<{ events: AgentAlertEventOutput[] }>;
  readonly listMemory: (filter?: {
    namespace?: string;
    query?: string;
  }) => Promise<{ entries: AgentMemoryEntryOutput[] }>;
  readonly listRollouts: () => Promise<{
    experiments: AgentRolloutExperimentOutput[];
  }>;
  readonly listRules: () => Promise<{ rules: AgentAlertRuleOutput[] }>;
  readonly listSteering: (
    parentRunId?: string
  ) => Promise<{ directives: AgentSteeringDirectiveOutput[] }>;
  readonly previewAssignment: (
    id: string,
    subjectId: string
  ) => Promise<{ assignment: AgentRolloutAssignmentOutput }>;
  readonly sendSteering: (input: {
    parentRunId: string;
    childRunId: string;
    kind: "focus" | "constrain" | "reprioritize" | "pause" | "cancel";
    instruction: string;
  }) => Promise<{ directive: AgentSteeringDirectiveOutput }>;
  readonly supersedeSteering: (
    id: string
  ) => Promise<{ directive: AgentSteeringDirectiveOutput }>;
  readonly updateRollout: (input: {
    id: string;
    status?: "draft" | "active" | "paused" | "archived";
  }) => Promise<{ experiment: AgentRolloutExperimentOutput }>;
  readonly updateRule: (input: {
    id: string;
    enabled?: boolean;
  }) => Promise<{ rule: AgentAlertRuleOutput }>;
  readonly upsertMemory: (input: {
    namespace: string;
    scopeKey: string;
    entryKey: string;
    summary: string;
    tags: string[];
    confidence: number;
  }) => Promise<{ entry: AgentMemoryEntryOutput }>;
}

export const createAgentProductionGateway = (
  client: ApiClient
): AgentProductionGateway => ({
  acknowledgeEvent: (id) =>
    client.agentProduction.alerts.acknowledgeEvent({ id }),
  acknowledgeSteering: (id) =>
    client.agentProduction.steering.acknowledge({ id }),
  archiveMemory: (id) => client.agentProduction.memory.archive({ id }),
  compareRollout: (id) =>
    client.agentProduction.rollouts.compare({ id, purpose: "live" }),
  createRollout: (input) => client.agentProduction.rollouts.create(input),
  createRule: (input) =>
    client.agentProduction.alerts.createRule({
      ...input,
      enabled: true,
      purpose: "live",
    }),
  deleteMemory: (id) => client.agentProduction.memory.delete({ id }),
  deleteRollout: (id) => client.agentProduction.rollouts.delete({ id }),
  deleteRule: (id) => client.agentProduction.alerts.deleteRule({ id }),
  evaluateNow: () => client.agentProduction.alerts.evaluateNow({}),
  listEvents: () => client.agentProduction.alerts.listEvents({ limit: 50 }),
  listMemory: (filter) =>
    client.agentProduction.memory.list({
      ...(filter?.namespace ? { namespace: filter.namespace } : {}),
      ...(filter?.query ? { query: filter.query } : {}),
      limit: 50,
    }),
  listRollouts: () => client.agentProduction.rollouts.list({}),
  listRules: () => client.agentProduction.alerts.listRules(),
  listSteering: (parentRunId) =>
    client.agentProduction.steering.list({
      ...(parentRunId ? { parentRunId } : {}),
      limit: 50,
    }),
  previewAssignment: (id, subjectId) =>
    client.agentProduction.rollouts.previewAssignment({ id, subjectId }),
  sendSteering: (input) => client.agentProduction.steering.send(input),
  supersedeSteering: (id) => client.agentProduction.steering.supersede({ id }),
  updateRollout: (input) => client.agentProduction.rollouts.update(input),
  updateRule: (input) => client.agentProduction.alerts.updateRule(input),
  upsertMemory: (input) => client.agentProduction.memory.upsert(input),
});

export const createBrowserAgentProductionGateway = (
  factory: () => ApiClient = () =>
    createApiClient({ baseUrl: window.location.origin })
): AgentProductionGateway => {
  let cached: AgentProductionGateway | undefined;
  const active = (): AgentProductionGateway => {
    cached ??= createAgentProductionGateway(factory());
    return cached;
  };
  const gateway: AgentProductionGateway = {
    acknowledgeEvent: (id) => active().acknowledgeEvent(id),
    acknowledgeSteering: (id) => active().acknowledgeSteering(id),
    archiveMemory: (id) => active().archiveMemory(id),
    compareRollout: (id) => active().compareRollout(id),
    createRollout: (input) => active().createRollout(input),
    createRule: (input) => active().createRule(input),
    deleteMemory: (id) => active().deleteMemory(id),
    deleteRollout: (id) => active().deleteRollout(id),
    deleteRule: (id) => active().deleteRule(id),
    evaluateNow: () => active().evaluateNow(),
    listEvents: () => active().listEvents(),
    listMemory: (filter) => active().listMemory(filter),
    listRollouts: () => active().listRollouts(),
    listRules: () => active().listRules(),
    listSteering: (parentRunId) => active().listSteering(parentRunId),
    previewAssignment: (id, subjectId) =>
      active().previewAssignment(id, subjectId),
    sendSteering: (input) => active().sendSteering(input),
    supersedeSteering: (id) => active().supersedeSteering(id),
    updateRollout: (input) => active().updateRollout(input),
    updateRule: (input) => active().updateRule(input),
    upsertMemory: (input) => active().upsertMemory(input),
  };
  return Object.freeze(gateway);
};

export const isAgentProductionForbidden = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const record = error as Record<string, unknown>;
  return record["code"] === "FORBIDDEN" || record["status"] === 403;
};

export const describeAgentProductionFailure = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const message = (error as Record<string, unknown>)["message"];
    if (typeof message === "string" && message.trim().length > 0) {
      return message;
    }
  }
  return describeAgentOpsFailure(error);
};

export const formatPercent = (value: number | null): string =>
  value === null ? "Not recorded" : `${(value * 100).toFixed(1)}%`;

export const formatBps = (bps: number): string =>
  `${(bps / 100).toFixed(2)}% (${bps} bps)`;
