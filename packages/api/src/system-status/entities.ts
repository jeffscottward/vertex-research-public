import type {
  SystemEntityBreakdown,
  SystemEntityGroup,
  SystemEntityItem,
  SystemEntityState,
} from "../contracts/system-status.ts";
import type { SystemStatusEntitiesInput } from "../system-status.ts";
import {
  clampText,
  type FailedProbe,
  plural,
  statusCountMap,
  statusNewest,
  statusTotal,
  toIsoOrNull,
} from "./helpers.ts";

type EntityMeta = Readonly<{
  group: SystemEntityGroup;
  href: string;
  id: string;
  name: string;
}>;

// The query failed (`unread`) or the repository is not wired (`unconfigured`): no count was read,
// so every count is null. A failed query is one failed read in `postgres-storage`; it is never
// counted as a failed record.
const notReadEntity = (
  meta: EntityMeta,
  probe: FailedProbe
): SystemEntityItem => ({
  ...meta,
  active: null,
  attention: null,
  breakdown: [],
  failed: null,
  state: probe.kind === "error" ? "unread" : "unconfigured",
  summary: clampText(
    probe.kind === "error" ? `Not read: ${probe.message}` : probe.reason,
    300
  ),
  total: null,
  updatedAt: null,
});

const entityStateFromCounts = (
  total: number,
  failed: number,
  attention: number
): SystemEntityState => {
  if (failed > 0) return "failed";
  if (attention > 0) return "attention";
  if (total === 0) return "idle";
  return "healthy";
};

type ReadEntity = Readonly<{
  active: number;
  attention: number;
  breakdown: readonly SystemEntityBreakdown[];
  emptySummary: string;
  failed: number;
  summary: string;
  total: number;
  updatedAt: string | null;
}>;

const readEntity = (meta: EntityMeta, read: ReadEntity): SystemEntityItem => ({
  ...meta,
  active: read.active,
  attention: read.attention,
  breakdown: read.breakdown.filter((item) => item.count > 0),
  failed: read.failed,
  state: entityStateFromCounts(read.total, read.failed, read.attention),
  summary: clampText(read.total === 0 ? read.emptySummary : read.summary, 300),
  total: read.total,
  updatedAt: read.updatedAt,
});

const AGENT_TASKS_META: EntityMeta = {
  group: "operations",
  href: "/agents",
  id: "agent-tasks",
  name: "Agent tasks",
};
const RESEARCH_PAPERS_META: EntityMeta = {
  group: "research",
  href: "/papers",
  id: "research-papers",
  name: "Research papers",
};

const sumCounts = (counts: Readonly<Record<string, number>>): number =>
  Object.values(counts).reduce((sum, value) => sum + value, 0);

const buildAgentOpsEntities = (
  probe: SystemStatusEntitiesInput["agentOps"]
): readonly SystemEntityItem[] => {
  if (probe.kind !== "ok") {
    return [
      notReadEntity(AGENT_TASKS_META, probe),
      notReadEntity(RESEARCH_PAPERS_META, probe),
    ];
  }
  const ops = probe.value;
  const sc = ops.statusCounts;
  const queued = sc["queued"] ?? 0;
  const running = sc["running"] ?? 0;
  const needsReview = sc["needs_review"] ?? 0;
  const blocked = sc["blocked"] ?? 0;
  const succeeded = sc["succeeded"] ?? 0;
  const taskActive = running + queued;
  const taskAttention = needsReview + blocked;

  const verdict = ops.paperStageCounts["verdict"] ?? 0;
  const paperTotal = sumCounts(ops.paperStageCounts);
  const inPipeline = paperTotal - verdict;

  return [
    readEntity(AGENT_TASKS_META, {
      active: taskActive,
      attention: taskAttention,
      breakdown: [
        { count: running, label: "Running", tone: "info" },
        { count: queued, label: "Queued", tone: "neutral" },
        { count: needsReview, label: "Needs review", tone: "warning" },
        { count: blocked, label: "Blocked", tone: "warning" },
        {
          count: ops.failedLast24h,
          label: "Failed (24h)",
          tone: "destructive",
        },
        { count: succeeded, label: "Succeeded", tone: "success" },
      ],
      emptySummary: "No agent task is recorded in the workspace ledger",
      failed: ops.failedLast24h,
      summary: `${taskActive} active, ${taskAttention} needing review or blocked, ${ops.failedLast24h} failed in the last 24 hours`,
      total: sumCounts(sc),
      updatedAt: toIsoOrNull(ops.latestEventAt),
    }),
    readEntity(RESEARCH_PAPERS_META, {
      active: inPipeline,
      attention: 0,
      breakdown: [
        { count: inPipeline, label: "In pipeline", tone: "info" },
        { count: verdict, label: "Verdict reached", tone: "success" },
      ],
      emptySummary: "No research paper is stored",
      failed: 0,
      summary: `${plural(paperTotal, "paper")} tracked (${inPipeline} in pipeline, ${verdict} with verdict)`,
      total: paperTotal,
      // The summary read returns paper counts only. No paper time is read, so none is shown.
      updatedAt: null,
    }),
  ];
};

const STRATEGIES_META: EntityMeta = {
  group: "strategies",
  href: "/library",
  id: "strategies",
  name: "Strategies",
};

const buildStrategiesEntity = (
  probe: SystemStatusEntitiesInput["strategies"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(STRATEGIES_META, probe);
  const counts = statusCountMap(probe.value);
  const total = statusTotal(probe.value);
  const liveCand = counts.get("live_candidate") ?? 0;
  const paper = counts.get("paper") ?? 0;
  const backtested = counts.get("backtested") ?? 0;
  const researching =
    (counts.get("idea") ?? 0) + (counts.get("researching") ?? 0);
  const retired = counts.get("retired") ?? 0;

  return readEntity(STRATEGIES_META, {
    active: paper + liveCand,
    attention: 0,
    breakdown: [
      { count: liveCand, label: "Live candidate", tone: "success" },
      { count: paper, label: "Paper", tone: "info" },
      { count: backtested, label: "Backtested", tone: "info" },
      { count: researching, label: "Researching", tone: "neutral" },
      { count: retired, label: "Retired", tone: "neutral" },
    ],
    emptySummary: "No strategy is stored in the library",
    failed: 0,
    summary: `${plural(total, "strategy", "strategies")} (${liveCand} live candidate, ${paper} paper, ${backtested} backtested)`,
    total,
    updatedAt: statusNewest(probe.value),
  });
};

const BACKTEST_RUNS_META: EntityMeta = {
  group: "strategies",
  href: "/backtest-runs",
  id: "backtest-runs",
  name: "Backtest runs",
};

// Failed runs and failed campaigns count as failures for 24 hours, the same window as agent
// tasks: the count read returns the failed records whose time is in the window. An older failed
// record stays in the total and in a neutral breakdown line.
const buildBacktestRunsEntity = (
  probe: SystemStatusEntitiesInput["backtestRuns"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(BACKTEST_RUNS_META, probe);
  const counts = statusCountMap(probe.value);
  const total = statusTotal(probe.value);
  const running = counts.get("running") ?? 0;
  const queued = counts.get("queued") ?? 0;
  const succeeded = counts.get("succeeded") ?? 0;
  const failed = probe.value.failedInWindow;
  const failedOlder = Math.max(0, (counts.get("failed") ?? 0) - failed);
  const active = running + queued;

  return readEntity(BACKTEST_RUNS_META, {
    active,
    attention: 0,
    breakdown: [
      { count: running, label: "Running", tone: "info" },
      { count: queued, label: "Queued", tone: "neutral" },
      { count: succeeded, label: "Succeeded", tone: "success" },
      { count: failed, label: "Failed (24h)", tone: "destructive" },
      { count: failedOlder, label: "Failed (older)", tone: "neutral" },
    ],
    emptySummary: "No backtest run is recorded",
    failed,
    summary: `${plural(total, "run")} (${active} active, ${succeeded} succeeded, ${failed} failed in the last 24 hours)`,
    total,
    updatedAt: statusNewest(probe.value),
  });
};

const DEPLOYMENT_REQUESTS_META: EntityMeta = {
  group: "operations",
  href: "/deployments?view=requests",
  id: "deployment-requests",
  name: "Deployment requests",
};

const buildDeploymentRequestsEntity = (
  probe: SystemStatusEntitiesInput["deploymentRequests"]
): SystemEntityItem => {
  if (probe.kind !== "ok") {
    return notReadEntity(DEPLOYMENT_REQUESTS_META, probe);
  }
  const counts = statusCountMap(probe.value);
  const requested = counts.get("requested") ?? 0;
  const approved = counts.get("approved") ?? 0;
  const draft = counts.get("draft") ?? 0;
  const rejected = counts.get("rejected") ?? 0;

  return readEntity(DEPLOYMENT_REQUESTS_META, {
    active: approved,
    attention: requested,
    breakdown: [
      { count: requested, label: "Awaiting approval", tone: "warning" },
      { count: approved, label: "Approved", tone: "success" },
      { count: draft, label: "Draft", tone: "neutral" },
      { count: rejected, label: "Rejected", tone: "destructive" },
    ],
    emptySummary: "No paper deployment request is filed",
    failed: 0,
    summary: `${requested} awaiting owner approval, ${approved} approved, ${draft} draft`,
    total: statusTotal(probe.value),
    updatedAt: statusNewest(probe.value),
  });
};

const AUTOPILOT_META: EntityMeta = {
  group: "strategies",
  href: "/autopilot",
  id: "autopilot-campaigns",
  name: "Autopilot campaigns",
};

const buildAutopilotEntity = (
  probe: SystemStatusEntitiesInput["autopilotCampaigns"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(AUTOPILOT_META, probe);
  const counts = statusCountMap(probe.value);
  const running = counts.get("running") ?? 0;
  const completed = counts.get("completed") ?? 0;
  const stopped = counts.get("stopped") ?? 0;
  const failed = probe.value.failedInWindow;
  const failedOlder = Math.max(0, (counts.get("failed") ?? 0) - failed);

  return readEntity(AUTOPILOT_META, {
    active: running,
    attention: 0,
    breakdown: [
      { count: running, label: "Running", tone: "info" },
      { count: completed, label: "Completed", tone: "success" },
      { count: stopped, label: "Stopped", tone: "neutral" },
      { count: failed, label: "Failed (24h)", tone: "destructive" },
      { count: failedOlder, label: "Failed (older)", tone: "neutral" },
    ],
    emptySummary: "No autopilot search campaign is stored",
    failed,
    summary: `${running} running, ${completed} completed, ${failed} failed in the last 24 hours`,
    total: statusTotal(probe.value),
    updatedAt: statusNewest(probe.value),
  });
};

const OPTIMIZATION_RUNS_META: EntityMeta = {
  group: "research",
  href: "/optimizations",
  id: "optimization-runs",
  name: "Optimization runs",
};

const buildOptimizationRunsEntity = (
  probe: SystemStatusEntitiesInput["optimizationRuns"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(OPTIMIZATION_RUNS_META, probe);
  const { count, newestAt, trialCount } = probe.value;

  return readEntity(OPTIMIZATION_RUNS_META, {
    // A stored optimization run is a finished study: the record has no status.
    active: 0,
    attention: 0,
    breakdown: [
      { count, label: "Recorded runs", tone: "success" },
      { count: trialCount, label: "Stored trials", tone: "info" },
    ],
    emptySummary: "No optimization study is recorded",
    failed: 0,
    summary: `${plural(count, "run")} with ${plural(trialCount, "stored trial")}`,
    total: count,
    updatedAt: toIsoOrNull(newestAt),
  });
};

const PRICE_ALERTS_META: EntityMeta = {
  group: "alerts",
  href: "/price-alerts",
  id: "price-alerts",
  name: "Active price alerts",
};

const buildPriceAlertsEntity = (
  probe: SystemStatusEntitiesInput["priceAlerts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(PRICE_ALERTS_META, probe);
  const { count, newestAt } = probe.value;

  return readEntity(PRICE_ALERTS_META, {
    active: count,
    attention: 0,
    breakdown: [{ count, label: "Active rules", tone: "success" }],
    emptySummary: "No active price alert rule of an operator is stored",
    failed: 0,
    summary: `${plural(count, "active price alert rule")} of operators`,
    total: count,
    updatedAt: toIsoOrNull(newestAt),
  });
};

const SIGNAL_ALERTS_META: EntityMeta = {
  group: "alerts",
  href: "/price-alerts",
  id: "signal-alerts",
  name: "Active signal alerts",
};

const buildSignalAlertsEntity = (
  probe: SystemStatusEntitiesInput["signalAlerts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(SIGNAL_ALERTS_META, probe);
  const { count, fireCount, newestAt } = probe.value;

  return readEntity(SIGNAL_ALERTS_META, {
    active: count,
    attention: 0,
    breakdown: [
      { count, label: "Active rules", tone: "success" },
      { count: fireCount, label: "Recorded fires", tone: "info" },
    ],
    emptySummary: "No active signal alert rule of an operator is stored",
    failed: 0,
    summary: `${plural(count, "active signal alert rule")} of operators, ${plural(fireCount, "recorded fire")}`,
    total: count,
    updatedAt: toIsoOrNull(newestAt),
  });
};

const GOLIVE_DRAFTS_META: EntityMeta = {
  group: "portfolio",
  href: "/drafts",
  id: "golive-drafts",
  name: "Go-live order drafts",
};

const buildGoLiveDraftsEntity = (
  probe: SystemStatusEntitiesInput["goLiveDrafts"]
): SystemEntityItem => {
  if (probe.kind !== "ok") return notReadEntity(GOLIVE_DRAFTS_META, probe);
  const { tradingDay } = probe.value;
  const counts = statusCountMap(probe.value);
  const proposed = counts.get("proposed") ?? 0;
  const approved = counts.get("approved") ?? 0;
  const rejected = counts.get("rejected") ?? 0;
  const expired = counts.get("expired") ?? 0;

  return readEntity(GOLIVE_DRAFTS_META, {
    active: approved,
    attention: proposed,
    breakdown: [
      { count: proposed, label: "Proposed", tone: "warning" },
      { count: approved, label: "Approved", tone: "success" },
      { count: rejected, label: "Rejected", tone: "neutral" },
      { count: expired, label: "Expired", tone: "neutral" },
    ],
    emptySummary: `No go-live order draft for session day ${tradingDay}`,
    failed: 0,
    summary: `Session day ${tradingDay}: ${proposed} proposed awaiting a decision, ${approved} approved, ${rejected + expired} closed`,
    total: statusTotal(probe.value),
    updatedAt: statusNewest(probe.value),
  });
};

export const buildEntitySummaries = (
  entities: SystemStatusEntitiesInput
): SystemEntityItem[] => [
  ...buildAgentOpsEntities(entities.agentOps),
  buildStrategiesEntity(entities.strategies),
  buildBacktestRunsEntity(entities.backtestRuns),
  buildDeploymentRequestsEntity(entities.deploymentRequests),
  buildAutopilotEntity(entities.autopilotCampaigns),
  buildOptimizationRunsEntity(entities.optimizationRuns),
  buildPriceAlertsEntity(entities.priceAlerts),
  buildSignalAlertsEntity(entities.signalAlerts),
  buildGoLiveDraftsEntity(entities.goLiveDrafts),
];
