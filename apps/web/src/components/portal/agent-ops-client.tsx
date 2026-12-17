"use client";

import {
  type AgentApiKeyCreateOutput,
  type AgentApiKeyOutput,
  type AgentOpsSummaryOutput,
  type AgentTaskAppendEventInput,
  type AgentTaskCreateInput,
  type AgentTaskEventOutput,
  type AgentTaskGetOutput,
  type AgentTaskListInput,
  type AgentTaskOutput,
  type AgentTaskUpdateInput,
  type ApiClient,
  type BacktestGetOutput,
  type BacktestListInput,
  type BacktestResultSummaryOutput,
  createApiClient,
  type DeploymentRequestCreateInput,
  type DeploymentRequestListInput,
  type DeploymentRequestOutput,
  type DeploymentRequestUpdateInput,
  type DeploymentStatusOutput,
  type OptimizationGetOutput,
  type OptimizationListInput,
  type OptimizationSummaryOutput,
  type PapersAddFromArxivOutput,
  type PapersAddInput,
  type PapersUpdateInput,
  type ResearchPaperOutput,
  type StrategyCreateInput,
  type StrategyGetOutput,
  type StrategyListInput,
  type StrategyOutput,
  type StrategyPresetOutput,
  type StrategyPresetSaveInput,
  type StrategySummaryOutput,
  type StrategyUpdateInput,
} from "@darkfactory/api";
import { Info } from "lucide-react";

export interface AgentOpsGateway {
  readonly appendEvent: (
    input: AgentTaskAppendEventInput
  ) => Promise<AgentTaskEventOutput>;
  readonly createTask: (
    input: AgentTaskCreateInput
  ) => Promise<AgentTaskOutput>;
  readonly getTask: (id: string) => Promise<AgentTaskGetOutput>;
  readonly listTasks: (
    input?: AgentTaskListInput
  ) => Promise<AgentTaskOutput[]>;
  readonly summary: () => Promise<AgentOpsSummaryOutput>;
  readonly updateTask: (
    input: AgentTaskUpdateInput
  ) => Promise<AgentTaskOutput>;
}

export interface PapersGateway {
  readonly add: (input: PapersAddInput) => Promise<ResearchPaperOutput>;
  readonly addFromArxiv: (arxiv: string) => Promise<PapersAddFromArxivOutput>;
  readonly list: () => Promise<ResearchPaperOutput[]>;
  readonly update: (input: PapersUpdateInput) => Promise<ResearchPaperOutput>;
}

// Operator reads of agent-reported backtests. Writes come from agents (agentOps.backtests.record).
export interface BacktestsGateway {
  readonly get: (id: string) => Promise<BacktestGetOutput>;
  readonly list: (
    input?: BacktestListInput
  ) => Promise<BacktestResultSummaryOutput[]>;
}

const createBacktestsGateway = (client: ApiClient): BacktestsGateway => ({
  get: (id) => client.agentOps.backtests.get({ id }),
  list: async (input = {}) =>
    (await client.agentOps.backtests.list(input)).backtests,
});

// Operator reads of agent-recorded optimizer runs. Writes come from agents (agentOps.optimizations.record).
export interface OptimizationsGateway {
  readonly get: (id: string) => Promise<OptimizationGetOutput>;
  readonly list: (
    input?: OptimizationListInput
  ) => Promise<OptimizationSummaryOutput[]>;
}

const createOptimizationsGateway = (
  client: ApiClient
): OptimizationsGateway => ({
  get: (id) => client.agentOps.optimizations.get({ id }),
  list: async (input = {}) =>
    (await client.agentOps.optimizations.list(input)).optimizations,
});

// Operator strategy library (strategyLibrary.*).
export interface StrategyLibraryGateway {
  readonly create: (input: StrategyCreateInput) => Promise<StrategyOutput>;
  readonly get: (id: string) => Promise<StrategyGetOutput>;
  readonly list: (
    input?: StrategyListInput
  ) => Promise<StrategySummaryOutput[]>;
  readonly removePreset: (strategyId: string, id: string) => Promise<void>;
  readonly savePreset: (
    input: StrategyPresetSaveInput
  ) => Promise<StrategyPresetOutput>;
  readonly update: (input: StrategyUpdateInput) => Promise<StrategyOutput>;
}

const createStrategyLibraryGateway = (
  client: ApiClient
): StrategyLibraryGateway => ({
  create: (input) => client.strategyLibrary.create(input),
  get: (id) => client.strategyLibrary.get({ id }),
  list: async (input = {}) =>
    (await client.strategyLibrary.list(input)).strategies,
  removePreset: async (strategyId, id) => {
    await client.strategyLibrary.presets.remove({ id, strategyId });
    return;
  },
  savePreset: (input) => client.strategyLibrary.presets.save(input),
  update: (input) => client.strategyLibrary.update(input),
});

// Read-only QuantVPS deployment state (agentOps.deployment.status). No write procedures exist.
export interface DeploymentGateway {
  readonly status: () => Promise<DeploymentStatusOutput>;
}

const createDeploymentGateway = (client: ApiClient): DeploymentGateway => ({
  status: () => client.agentOps.deployment.status({}),
});

// Paper deployment requests (deploymentRequests.*): session-only records. Approve records a decision;
// nothing is dispatched.
export interface DeploymentRequestsGateway {
  readonly approve: (
    id: string,
    confirmSlug: string,
    note?: string
  ) => Promise<DeploymentRequestOutput>;
  readonly create: (
    input: DeploymentRequestCreateInput
  ) => Promise<DeploymentRequestOutput>;
  readonly get: (id: string) => Promise<DeploymentRequestOutput>;
  readonly list: (
    input?: DeploymentRequestListInput
  ) => Promise<DeploymentRequestOutput[]>;
  readonly reject: (
    id: string,
    note: string
  ) => Promise<DeploymentRequestOutput>;
  readonly submit: (id: string) => Promise<DeploymentRequestOutput>;
  readonly update: (
    input: DeploymentRequestUpdateInput
  ) => Promise<DeploymentRequestOutput>;
  readonly withdraw: (id: string) => Promise<DeploymentRequestOutput>;
}

const createDeploymentRequestsGateway = (
  client: ApiClient
): DeploymentRequestsGateway => ({
  approve: (id, confirmSlug, note) =>
    client.deploymentRequests.approve({
      confirmSlug,
      id,
      ...(note === undefined ? {} : { note }),
    }),
  create: (input) => client.deploymentRequests.create(input),
  get: (id) => client.deploymentRequests.get({ id }),
  list: async (input = {}) =>
    (await client.deploymentRequests.list(input)).requests,
  reject: (id, note) => client.deploymentRequests.reject({ id, note }),
  submit: (id) => client.deploymentRequests.submit({ id }),
  update: (input) => client.deploymentRequests.update(input),
  withdraw: (id) => client.deploymentRequests.withdraw({ id }),
});

// Session-only key management. The full key exists only in the create result.
export interface AgentApiKeysGateway {
  readonly create: (
    name: string,
    access?: "read" | "write"
  ) => Promise<AgentApiKeyCreateOutput>;
  readonly list: () => Promise<AgentApiKeyOutput[]>;
  readonly revoke: (id: string) => Promise<void>;
}

const createAgentApiKeysGateway = (client: ApiClient): AgentApiKeysGateway => ({
  create: (name, access = "read") =>
    client.agentApiKeys.create({ access, name }),
  list: async () => (await client.agentApiKeys.list({})).keys,
  revoke: async (id) => {
    await client.agentApiKeys.revoke({ id });
    return;
  },
});

const createAgentOpsGateway = (client: ApiClient): AgentOpsGateway => ({
  appendEvent: (input) => client.agentOps.tasks.appendEvent(input),
  createTask: (input) => client.agentOps.tasks.create(input),
  getTask: (id) => client.agentOps.tasks.get({ id }),
  listTasks: async (input = {}) =>
    (await client.agentOps.tasks.list(input)).tasks,
  summary: () => client.agentOps.summary({}),
  updateTask: (input) => client.agentOps.tasks.update(input),
});

const createPapersGateway = (client: ApiClient): PapersGateway => ({
  add: (input) => client.papers.add(input),
  addFromArxiv: (arxiv) => client.papers.addFromArxiv({ arxiv }),
  list: async () => (await client.papers.list({})).papers,
  update: (input) => client.papers.update(input),
});

let browserClient: ApiClient | undefined;
const currentClient = (): ApiClient => {
  browserClient ??= createApiClient({ baseUrl: window.location.origin });
  return browserClient;
};

export const createBrowserAgentOpsGateway = (): AgentOpsGateway => {
  return Object.freeze({
    appendEvent: (input: AgentTaskAppendEventInput) =>
      createAgentOpsGateway(currentClient()).appendEvent(input),
    createTask: (input: AgentTaskCreateInput) =>
      createAgentOpsGateway(currentClient()).createTask(input),
    getTask: (id: string) => createAgentOpsGateway(currentClient()).getTask(id),
    listTasks: (input?: AgentTaskListInput) =>
      createAgentOpsGateway(currentClient()).listTasks(input),
    summary: () => createAgentOpsGateway(currentClient()).summary(),
    updateTask: (input: AgentTaskUpdateInput) =>
      createAgentOpsGateway(currentClient()).updateTask(input),
  });
};

export const createBrowserAgentApiKeysGateway = (): AgentApiKeysGateway => {
  return Object.freeze({
    create: (name: string, access?: "read" | "write") =>
      createAgentApiKeysGateway(currentClient()).create(name, access),
    list: () => createAgentApiKeysGateway(currentClient()).list(),
    revoke: (id: string) =>
      createAgentApiKeysGateway(currentClient()).revoke(id),
  });
};

export const describeAgentApiKeyFailure = (error: unknown): string => {
  switch (errorField(error, "code")) {
    case "UNAUTHORIZED": {
      return "Session expired. Sign in again.";
    }
    case "FORBIDDEN": {
      return `${OPERATOR_ACCESS_REQUIRED_TEXT}.`;
    }
    case "NOT_FOUND": {
      return "Key no longer exists. Reload.";
    }
    case "BAD_REQUEST": {
      return "Rejected: name must be 1-64 characters.";
    }
    case "UNAVAILABLE": {
      return "Agent API key service did not respond (503). No key was changed. Retry.";
    }
    default: {
      return "Request failed. Apply migration 0016 if the apikey table is missing, then retry.";
    }
  }
};

export const createBrowserPapersGateway = (): PapersGateway => {
  return Object.freeze({
    add: (input: PapersAddInput) =>
      createPapersGateway(currentClient()).add(input),
    addFromArxiv: (arxiv: string) =>
      createPapersGateway(currentClient()).addFromArxiv(arxiv),
    list: () => createPapersGateway(currentClient()).list(),
    update: (input: PapersUpdateInput) =>
      createPapersGateway(currentClient()).update(input),
  });
};

export const createBrowserDeploymentGateway = (): DeploymentGateway => {
  return Object.freeze({
    status: () => createDeploymentGateway(currentClient()).status(),
  });
};

export const createBrowserStrategyLibraryGateway =
  (): StrategyLibraryGateway => {
    return Object.freeze({
      create: (input: StrategyCreateInput) =>
        createStrategyLibraryGateway(currentClient()).create(input),
      get: (id: string) =>
        createStrategyLibraryGateway(currentClient()).get(id),
      list: (input?: StrategyListInput) =>
        createStrategyLibraryGateway(currentClient()).list(input),
      removePreset: (strategyId: string, id: string) =>
        createStrategyLibraryGateway(currentClient()).removePreset(
          strategyId,
          id
        ),
      savePreset: (input: StrategyPresetSaveInput) =>
        createStrategyLibraryGateway(currentClient()).savePreset(input),
      update: (input: StrategyUpdateInput) =>
        createStrategyLibraryGateway(currentClient()).update(input),
    });
  };

export const createBrowserDeploymentRequestsGateway =
  (): DeploymentRequestsGateway => {
    return Object.freeze({
      approve: (id: string, confirmSlug: string, note?: string) =>
        createDeploymentRequestsGateway(currentClient()).approve(
          id,
          confirmSlug,
          note
        ),
      create: (input: DeploymentRequestCreateInput) =>
        createDeploymentRequestsGateway(currentClient()).create(input),
      get: (id: string) =>
        createDeploymentRequestsGateway(currentClient()).get(id),
      list: (input?: DeploymentRequestListInput) =>
        createDeploymentRequestsGateway(currentClient()).list(input),
      reject: (id: string, note: string) =>
        createDeploymentRequestsGateway(currentClient()).reject(id, note),
      submit: (id: string) =>
        createDeploymentRequestsGateway(currentClient()).submit(id),
      update: (input: DeploymentRequestUpdateInput) =>
        createDeploymentRequestsGateway(currentClient()).update(input),
      withdraw: (id: string) =>
        createDeploymentRequestsGateway(currentClient()).withdraw(id),
    });
  };

export const createBrowserOptimizationsGateway = (): OptimizationsGateway => {
  return Object.freeze({
    get: (id: string) => createOptimizationsGateway(currentClient()).get(id),
    list: (input?: OptimizationListInput) =>
      createOptimizationsGateway(currentClient()).list(input),
  });
};

export const createBrowserBacktestsGateway = (): BacktestsGateway => {
  return Object.freeze({
    get: (id: string) => createBacktestsGateway(currentClient()).get(id),
    list: (input?: BacktestListInput) =>
      createBacktestsGateway(currentClient()).list(input),
  });
};

const errorField = (error: unknown, key: string): string | null => {
  if (typeof error !== "object" || error === null) return null;
  const value = Reflect.get(error, key);
  return typeof value === "string" && value.length > 0 ? value : null;
};

// 403 from agentOps.*, papers.* or agentApiKeys.* means the session is not on the
// operator allow-list (or not active/verified). Workspaces render a dedicated state.
export const isOperatorAccessDenied = (error: unknown): boolean => {
  return errorField(error, "code") === "FORBIDDEN";
};

export const OPERATOR_ACCESS_REQUIRED_TEXT = "Operator access required";

/** What each operator-only feature is, for the "Operator access required" notice. */
export const OPERATOR_FEATURE_COPY = Object.freeze({
  academy:
    "The Define Your Risk Academy (private transcripts, backtests and deploy requests) is limited to operators.",
  "agent-runs": "Agent runs and agent API keys are limited to operators.",
  assistant: "The research assistant is limited to operators.",
  autopilot: "Autopilot campaigns are limited to operators.",
  backtests: "Backtest runs are limited to operators.",
  "day-trading":
    "Intraday drivers (icebergs, 0DTE gamma, tape speed and breadth) on the Day trading page are limited to operators.",
  "deployment-requests": "Paper deployment requests are limited to operators.",
  deployments: "Deployment status is limited to operators.",
  drafts:
    "The go-live order draft queue (plan record and order drafts) is limited to operators.",
  engines: "Engine status is limited to operators.",
  flow: "Order flow, options flow and GEX on the Flow page are limited to operators.",
  "ibkr-monitor": "The IBKR monitor is limited to operators.",
  "instant-backtest": "Instant backtests are limited to operators.",
  "knowledge-chat": "The knowledge chat is limited to operators.",
  "market-context":
    "GEX, macro and news from the rig are limited to operators.",
  "mission-control":
    "Agent work and the IBKR monitor on Mission control are limited to operators.",
  optimizations: "Optimization runs are limited to operators.",
  papers: "The research paper pipeline is limited to operators.",
  plays: "The plays list is limited to operators.",
  "semantic-terms": "The semantic term catalog is limited to operators.",
  "strategy-library": "The strategy library is limited to operators.",
  "system-status":
    "Unified system status across Vertex services and entities is limited to operators.",
  "watchlist-analysis":
    "Watchlist relationships and exposure (IBKR bars and positions) are limited to operators.",
} as const);

export type OperatorFeature = keyof typeof OPERATOR_FEATURE_COPY;

export const OperatorAccessRequired = ({
  feature,
}: {
  readonly feature: OperatorFeature;
}) => (
  <div
    className="space-y-1 rounded-md border border-border p-4"
    data-operator-access="required"
    data-operator-feature={feature}
    role="status"
  >
    <p className="font-medium text-sm">{OPERATOR_ACCESS_REQUIRED_TEXT}</p>
    <p className="text-muted-foreground text-sm">
      {`${OPERATOR_FEATURE_COPY[feature]} Ask the workspace owner to add your verified email to the operator list.`}
    </p>
  </div>
);

export const describeAgentOpsFailure = (error: unknown): string => {
  switch (errorField(error, "code")) {
    case "UNAUTHORIZED": {
      return "Session expired. Sign in again.";
    }
    case "FORBIDDEN": {
      return `${OPERATOR_ACCESS_REQUIRED_TEXT}.`;
    }
    case "NOT_FOUND": {
      return "Record no longer exists. Reload.";
    }
    case "VALIDATION_ERROR":
    case "BAD_REQUEST": {
      return `Rejected: ${errorField(error, "message") ?? "invalid input"}`;
    }
    case "CONFLICT": {
      return "Conflict with an existing record.";
    }
    case "UPSTREAM_ERROR": {
      return `Upstream source failed (502): ${errorField(error, "message") ?? "no detail"}`;
    }
    case "STORAGE_ERROR": {
      // The server names the cause: not configured on this server, or the database did not answer.
      return `Storage error (503): ${errorField(error, "message") ?? "the server gave no cause; nothing was saved. Retry, then check the database connection and apply migrations 0015 and 0017 if the tables are missing."}`;
    }
    default: {
      return "Request failed. Retry.";
    }
  }
};

// The words of a task kind; a page prints these, never the kind code.
export const TASK_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze(
  {
    backtest: "Backtest",
    data: "Data",
    deployment: "Deployment",
    forward_test: "Forward test",
    ops: "Ops",
    optimization: "Optimization",
    paper: "Paper",
    research: "Research",
    strategy: "Strategy",
  }
);

export const STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  blocked: "Blocked",
  cancelled: "Cancelled",
  failed: "Failed",
  needs_review: "Needs review",
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
});

export const STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  backtested: "Backtested",
  forward_tested: "Forward tested",
  implemented: "Implemented",
  ingested: "Ingested",
  queued: "Queued",
  spec_extracted: "Spec extracted",
  verdict: "Verdict",
});

// A value without a label prints as its words: "research_only" -> "Research only".
export const labelFor = (
  labels: Readonly<Record<string, string>>,
  value: string
): string => {
  const words = value.replaceAll("_", " ");
  return labels[value] ?? `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

export const formatTimestamp = (
  value: Date | null,
  missing = "not recorded"
): string => {
  return value === null
    ? missing
    : value.toISOString().slice(0, 16).replace("T", " ");
};

export const formatDuration = (
  task: Pick<AgentTaskOutput, "startedAt" | "finishedAt">,
  now = new Date()
): string => {
  if (task.startedAt === null) return "not started";
  const end = task.finishedAt ?? now;
  const seconds = Math.max(
    0,
    Math.round((end.getTime() - task.startedAt.getTime()) / 1000)
  );
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  if (seconds < 86_400) {
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  }
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  return `${days}d ${hours}h`;
};

// The words of 6 metric keys of the quant lab study: wf is the walk-forward run and bh is buy and
// hold on the same days (see quant-lab-panel.tsx). Any other key prints as its words.
const METRIC_LABELS: Readonly<Record<string, string>> = Object.freeze({
  bh_cagr: "Buy-and-hold CAGR",
  bh_max_drawdown: "Buy-and-hold max drawdown",
  bh_sharpe: "Buy-and-hold Sharpe",
  wf_cagr: "Walk-forward CAGR",
  wf_max_drawdown: "Walk-forward max drawdown",
  wf_sharpe: "Walk-forward Sharpe",
});

// Metric values that are codes with a known meaning. Every other value prints as written: a name
// (a framework, a model, a symbol) must stay as stored.
const METRIC_VALUE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  research_only: "Research only",
});

/**
 * Metrics as label and value pairs, in the stored order, with words in place of the keys and of
 * the known code values. Pairs, not an object: two keys can print as the same label.
 */
export const labelledMetrics = (
  metrics: Readonly<Record<string, number | string>>
): [label: string, value: number | string][] =>
  Object.entries(metrics).map(([key, value]) => [
    labelFor(METRIC_LABELS, key),
    typeof value === "string" ? (METRIC_VALUE_LABELS[value] ?? value) : value,
  ]);

export const formatMetrics = (
  metrics: Readonly<Record<string, number | string>>,
  limit = 4
): string => {
  const entries = labelledMetrics(metrics);
  if (entries.length === 0) return "no metrics reported";
  const shown = entries
    .slice(0, limit)
    .map(([key, value]) => `${key}=${value}`);
  return entries.length > limit
    ? `${shown.join(" · ")} · +${entries.length - limit}`
    : shown.join(" · ");
};

// Parses "key=value" lines; numeric values become numbers. Returns an error string for bad lines.
export const parseMetricsText = (
  text: string
): Record<string, number | string> | string => {
  const result: Record<string, number | string> = {};
  for (const rawLine of text.split(/\n|;/u)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const index = line.indexOf("=");
    if (index <= 0) return `Bad metric line: ${line.slice(0, 40)}`;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    const numeric = Number(value);
    result[key] = value !== "" && Number.isFinite(numeric) ? numeric : value;
  }
  return result;
};

export const metricsToText = (
  metrics: Readonly<Record<string, number | string>>
): string => {
  return Object.entries(metrics)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
};

export const upsertById = <T extends { id: string }>(
  rows: readonly T[],
  next: T
): T[] => {
  return rows.some((row) => row.id === next.id)
    ? rows.map((row) => (row.id === next.id ? next : row))
    : [next, ...rows];
};

// Column explanation glyph: native title tooltip plus an accessible label.
export const InfoGlyph = ({ text }: { readonly text: string }) => (
  <span
    aria-label={text}
    className="ml-1 inline-flex align-middle text-muted-foreground"
    role="img"
    title={text}
  >
    <Info aria-hidden="true" className="size-3" />
  </span>
);
