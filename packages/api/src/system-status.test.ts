import { describe, expect, it } from "vitest";

import type { DeploymentStatusOutput } from "./contracts/agent-ops.ts";
import type { ConnectivityHealthOutput } from "./contracts/connectivity.ts";
import type { EnginesStatusOutput } from "./contracts/engines.ts";
import type { OpenbbPriceFreshnessOutput } from "./contracts/price-freshness.ts";
import { SystemStatusOverviewOutputSchema } from "./contracts/system-status.ts";
import {
  type EvaluateSystemStatusInput,
  evaluateSystemStatus,
} from "./system-status.ts";

const NOW = new Date("2026-11-29T03:00:00.000Z");
const NOW_ISO = NOW.toISOString();

const healthyConnectivity = (): ConnectivityHealthOutput => ({
  activeAlertKeys: [],
  checkedAt: NOW,
  issues: [],
  ntfyConfigured: true,
  overallStatus: "healthy",
  pendingDelivery: null,
  pendingKind: null,
  providers: [
    {
      activeIssueCount: 0,
      configured: true,
      envVars: ["QUANTDATA_API_KEY"],
      id: "quantdata",
      label: "QuantData",
      status: "healthy",
      summary: "All recent QuantData flow samples succeeded",
    },
    {
      activeIssueCount: 0,
      configured: true,
      envVars: ["OPENBB_API_KEY"],
      id: "openbb",
      label: "OpenBB",
      status: "healthy",
      summary: "All latest OpenBB ingest jobs succeeded",
    },
  ],
});

const healthyDeployStatus = (): DeploymentStatusOutput => ({
  configured: true,
  fetchedAt: NOW_ISO,
  services: [
    {
      exitCode: null,
      finishedAt: null,
      health: "healthy",
      image: "vertex/exec-node:latest",
      log: { errorLines: 0, lastLineAt: NOW_ISO, lines: 100, warnLines: 0 },
      oomKilled: false,
      present: true,
      restartCount: 0,
      running: true,
      service: "exec-node",
      startedAt: "2026-11-28T12:00:00.000Z",
      status: "running",
    },
  ],
  source: {
    ageSeconds: 12,
    generatedAt: NOW_ISO,
    host: "quantvps-prod",
    stale: false,
  },
});

const healthyEngines = (): EnginesStatusOutput => ({
  engines: [
    {
      exitStatus: 0,
      lastExitAt: "2026-11-29T02:55:00.000Z",
      lastRunAt: "2026-11-29T02:55:00.000Z",
      nextRunAt: "2026-11-29T03:05:00.000Z",
      result: "success",
      serviceState: "inactive",
      timerActive: true,
      unit: "vertex-openbb.timer",
    },
  ],
  generatedAt: NOW_ISO,
  stale: false,
});

const healthyPriceFreshness = (): OpenbbPriceFreshnessOutput => ({
  activeAlertKeys: [],
  checkedAt: NOW,
  dailyBarsCount: 40,
  dailySeriesCount: 12,
  expectedSession: "2026-11-27",
  ntfyConfigured: true,
  pendingDelivery: null,
  pendingKind: null,
  stale: [],
});

const healthyInput = (): EvaluateSystemStatusInput => ({
  capabilities: {
    ai: true,
    analytics: true,
    emailDelivery: true,
    telemetryExport: true,
  },
  checkedAt: NOW,
  connectivity: { kind: "ok", latencyMs: 5, value: healthyConnectivity() },
  deployStatus: { kind: "ok", latencyMs: 14, value: healthyDeployStatus() },
  enginesStatus: { kind: "ok", latencyMs: 9, value: healthyEngines() },
  entities: {
    agentOps: {
      kind: "ok",
      latencyMs: 6,
      value: {
        failedLast24h: 0,
        latestEventAt: "2026-11-29T02:58:00.000Z",
        paperStageCounts: { ingested: 2, verdict: 3 },
        statusCounts: {
          blocked: 0,
          cancelled: 1,
          failed: 0,
          needs_review: 0,
          queued: 1,
          running: 2,
          succeeded: 10,
        },
      },
    },
    autopilotCampaigns: {
      kind: "ok",
      latencyMs: 4,
      value: [
        { status: "running", updatedAt: "2026-11-29T02:50:00.000Z" },
        { status: "completed", updatedAt: "2026-11-28T20:00:00.000Z" },
      ],
    },
    backtestRuns: {
      kind: "ok",
      latencyMs: 8,
      value: [
        { status: "running", updatedAt: "2026-11-29T02:59:00.000Z" },
        { status: "succeeded", updatedAt: "2026-11-29T01:00:00.000Z" },
      ],
    },
    deploymentRequests: {
      kind: "ok",
      latencyMs: 3,
      value: [{ status: "approved", updatedAt: "2026-11-28T18:00:00.000Z" }],
    },
    goLiveDrafts: {
      kind: "ok",
      latencyMs: 2,
      value: [
        { status: "approved", updatedAt: "2026-11-29T02:00:00.000Z" },
        { status: "rejected", updatedAt: "2026-11-29T01:30:00.000Z" },
      ],
    },
    optimizationRuns: {
      kind: "ok",
      latencyMs: 5,
      value: [
        { createdAt: "2026-11-28T15:00:00.000Z", storedTrialCount: 48 },
        { createdAt: "2026-11-27T10:00:00.000Z", storedTrialCount: 32 },
      ],
    },
    priceAlerts: {
      kind: "ok",
      latencyMs: 3,
      value: [
        {
          updatedAt: "2026-11-29T02:45:00.000Z",
        },
        {
          updatedAt: "2026-11-29T01:15:00.000Z",
        },
      ],
    },
    signalAlerts: {
      kind: "ok",
      latencyMs: 3,
      value: [
        {
          fireCount: 3,
          updatedAt: "2026-11-29T02:40:00.000Z",
        },
        {
          fireCount: 1,
          updatedAt: "2026-11-28T11:00:00.000Z",
        },
      ],
    },
    strategies: {
      kind: "ok",
      latencyMs: 7,
      value: [
        { status: "live_candidate", updatedAt: "2026-11-29T02:30:00.000Z" },
        { status: "paper", updatedAt: "2026-11-28T12:00:00.000Z" },
        { status: "backtested", updatedAt: "2026-11-27T12:00:00.000Z" },
        { status: "idea", updatedAt: "2026-11-26T12:00:00.000Z" },
        { status: "retired", updatedAt: "2026-11-25T12:00:00.000Z" },
      ],
    },
  },
  ibkrMonitor: {
    kind: "ok",
    latencyMs: 11,
    value: {
      fetchedAt: NOW_ISO,
      gateway: "connected",
      mode: "paper",
      modeError: null,
      stale: false,
    },
  },
  openbbSources: {
    kind: "ok",
    latencyMs: 6,
    value: {
      checkedAt: NOW_ISO,
      monitoredCount: 8,
      overdue: [],
    },
  },
  priceFreshness: {
    kind: "ok",
    latencyMs: 7,
    value: healthyPriceFreshness(),
  },
  runtimeFlags: {
    ibkrHistoryConfigured: true,
    portfolioMonitorConfigured: true,
  },
});

describe("evaluateSystemStatus", () => {
  it("produces an operational schema-valid overview when every service and entity is healthy", () => {
    const result = evaluateSystemStatus(healthyInput());
    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(result.overall.state).toBe("operational");
    expect(result.overall.counts.outage).toBe(0);
    expect(result.overall.counts.degraded).toBe(0);
    expect(result.overall.counts.operational).toBe(13);
    expect(result.overall.counts.idle).toBe(2);
    expect(result.overall.counts.total).toBe(15);
    expect(result.overall.entityTotals.trackedTypes).toBe(10);
    expect(result.overall.entityTotals.failed).toBe(0);
    expect(result.overall.headline).toContain("13 active services operational");
  });

  it("handles completely unconfigured and empty environments cleanly", () => {
    const base = healthyInput();
    const unconfiguredProbe = {
      kind: "unconfigured" as const,
      reason: "   ",
    };
    const result = evaluateSystemStatus({
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      checkedAt: NOW,
      connectivity: unconfiguredProbe,
      deployStatus: unconfiguredProbe,
      enginesStatus: unconfiguredProbe,
      entities: {
        agentOps: unconfiguredProbe,
        autopilotCampaigns: unconfiguredProbe,
        backtestRuns: unconfiguredProbe,
        deploymentRequests: unconfiguredProbe,
        goLiveDrafts: unconfiguredProbe,
        optimizationRuns: unconfiguredProbe,
        priceAlerts: unconfiguredProbe,
        signalAlerts: unconfiguredProbe,
        strategies: unconfiguredProbe,
      },
      ibkrMonitor: unconfiguredProbe,
      openbbSources: unconfiguredProbe,
      priceFreshness: unconfiguredProbe,
      runtimeFlags: {
        ibkrHistoryConfigured: false,
        portfolioMonitorConfigured: false,
      },
    });

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(result.overall.state).toBe("operational");
    expect(result.overall.counts.unconfigured).toBe(11);
    expect(result.overall.counts.idle).toBe(4);
    expect(result.entities.every((e) => e.state === "unconfigured")).toBe(true);
    expect(
      result.services.find((s) => s.id === "postgres-storage")?.state
    ).toBe("unconfigured");
    expect(base.checkedAt).toEqual(NOW);
  });

  it("handles all-empty entity tables cleanly as idle", () => {
    const input = healthyInput();
    const result = evaluateSystemStatus({
      ...input,
      entities: {
        agentOps: {
          kind: "ok",
          value: {
            failedLast24h: 0,
            latestEventAt: null,
            paperStageCounts: {},
            statusCounts: {},
          },
        },
        autopilotCampaigns: { kind: "ok", value: [] },
        backtestRuns: { kind: "ok", value: [] },
        deploymentRequests: { kind: "ok", value: [] },
        goLiveDrafts: { kind: "ok", value: [] },
        optimizationRuns: { kind: "ok", value: [] },
        priceAlerts: { kind: "ok", value: [] },
        signalAlerts: { kind: "ok", value: [] },
        strategies: { kind: "ok", value: [] },
      },
    });
    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(result.entities.every((e) => e.state === "idle")).toBe(true);
  });

  it("surfaces degraded services, stale snapshots, overdue OpenBB sources, stale price series, and entity attention/failures", () => {
    const base = healthyInput();
    const longMsg = "X".repeat(420);
    const result = evaluateSystemStatus({
      ...base,
      connectivity: {
        kind: "ok",
        value: {
          activeAlertKeys: ["quantdata:gex"],
          checkedAt: NOW,
          issues: [
            {
              category: "rate_limited",
              consecutiveFailures: 2,
              envVars: ["QUANTDATA_API_KEY"],
              escalation: "info",
              httpStatus: 429,
              key: "quantdata:gex",
              lastFailureAt: NOW,
              lastOkAt: null,
              layer: "flow",
              message: "HTTP 429 pacing",
              provider: "quantdata",
              source: "gex",
            },
          ],
          ntfyConfigured: true,
          overallStatus: "degraded",
          pendingDelivery: "failed",
          pendingKind: null,
          providers: [
            {
              activeIssueCount: 1,
              configured: true,
              envVars: ["QUANTDATA_API_KEY"],
              id: "quantdata",
              label: "QuantData",
              status: "degraded",
              summary: "QuantData pacing active",
            },
            {
              activeIssueCount: 0,
              configured: false,
              envVars: ["OPENBB_API_KEY"],
              id: "openbb",
              label: "OpenBB",
              status: "not_configured",
              summary: "OpenBB not configured",
            },
          ],
        },
      },
      deployStatus: {
        kind: "ok",
        value: {
          ...healthyDeployStatus(),
          services: [
            {
              exitCode: 0,
              finishedAt: null,
              health: "starting",
              image: "vertex/a:1",
              log: null,
              oomKilled: false,
              present: true,
              restartCount: 0,
              running: true,
              service: "warming-svc",
              startedAt: null,
              status: null,
            },
            {
              exitCode: 0,
              finishedAt: null,
              health: null,
              image: "vertex/b:1",
              log: {
                errorLines: 3,
                lastLineAt: NOW_ISO,
                lines: 20,
                warnLines: 1,
              },
              oomKilled: false,
              present: true,
              restartCount: 2,
              running: true,
              service: "restarting-svc",
              startedAt: NOW_ISO,
              status: "running",
            },
            {
              exitCode: 0,
              finishedAt: null,
              health: null,
              image: "vertex/c:1",
              log: null,
              oomKilled: false,
              present: true,
              restartCount: null,
              running: true,
              service: "plain-svc",
              startedAt: null,
              status: null,
            },
          ],
          snapshotError: "v2 endpoint timed out",
        },
      },
      enginesStatus: {
        kind: "ok",
        value: {
          engines: [
            {
              exitStatus: 0,
              lastExitAt: null,
              lastRunAt: NOW_ISO,
              nextRunAt: null,
              result: "success",
              serviceState: "active",
              timerActive: true,
              unit: "running.timer",
            },
            {
              exitStatus: 0,
              lastExitAt: null,
              lastRunAt: NOW_ISO,
              nextRunAt: null,
              result: "success",
              serviceState: "inactive",
              timerActive: false,
              unit: "paused.timer",
            },
            {
              exitStatus: 0,
              lastExitAt: null,
              lastRunAt: NOW_ISO,
              nextRunAt: null,
              result: "success",
              serviceState: "inactive",
              timerActive: true,
              unit: "fresh.timer",
            },
          ],
          generatedAt: NOW_ISO,
          stale: false,
        },
      },
      entities: {
        ...base.entities,
        agentOps: {
          kind: "ok",
          value: {
            failedLast24h: 1,
            latestEventAt: NOW_ISO,
            paperStageCounts: { queued: 2 },
            statusCounts: {
              blocked: 1,
              failed: 1,
              needs_review: 2,
              queued: 0,
              running: 1,
            },
          },
        },
        autopilotCampaigns: {
          kind: "ok",
          value: [
            { status: "failed", updatedAt: NOW_ISO },
            { status: "stopped", updatedAt: null },
          ],
        },
        backtestRuns: {
          kind: "ok",
          value: [
            { status: "queued", updatedAt: "not-a-date" },
            { status: "failed", updatedAt: NOW_ISO },
          ],
        },
        deploymentRequests: {
          kind: "ok",
          value: [
            { status: "requested", updatedAt: NOW_ISO },
            { status: "draft", updatedAt: null },
            { status: "rejected", updatedAt: null },
          ],
        },
        goLiveDrafts: {
          kind: "ok",
          value: [
            { status: "proposed", updatedAt: NOW_ISO },
            { status: "expired", updatedAt: null },
          ],
        },
        priceAlerts: {
          kind: "ok",
          value: [{ updatedAt: NOW_ISO }],
        },
        signalAlerts: {
          kind: "ok",
          value: [{ fireCount: 1, updatedAt: NOW_ISO }],
        },
        strategies: {
          kind: "error",
          message: longMsg,
          since: NOW_ISO,
        },
      },
      ibkrMonitor: {
        kind: "ok",
        value: {
          fetchedAt: NOW_ISO,
          gateway: "reconnecting",
          mode: "live",
          modeError: null,
          stale: false,
        },
      },
      openbbSources: {
        kind: "ok",
        value: {
          checkedAt: NOW_ISO,
          monitoredCount: 4,
          overdue: [
            {
              kind: "openbb",
              label: "SEC Form 4",
              lastOkAt: NOW,
              lastRunAt: NOW,
              lastStatus: "error",
              maxAgeSeconds: 3600,
              overdue: true,
              overdueSince: NOW,
              reason: "Missing daily run",
              smartMoney: true,
              source: "sec-form4",
            },
            {
              kind: "flow",
              label: "Market Premium",
              lastOkAt: null,
              lastRunAt: null,
              lastStatus: null,
              maxAgeSeconds: 3600,
              overdue: true,
              overdueSince: null,
              reason: null,
              smartMoney: false,
              source: "market-premium",
            },
          ],
        },
      },
      priceFreshness: {
        kind: "ok",
        value: {
          ...healthyPriceFreshness(),
          stale: [
            {
              id: "SPY",
              lastDate: "2026-11-24",
              maxSessionsBehind: 1,
              sessionsBehind: 3,
              table: "daily_bars",
            },
            {
              id: "QQQ",
              lastDate: null,
              maxSessionsBehind: 1,
              sessionsBehind: null,
              table: "daily_series",
            },
            {
              id: "IWM",
              lastDate: "2026-11-25",
              maxSessionsBehind: 1,
              sessionsBehind: null,
              table: "daily_series",
            },
          ],
        },
      },
    });

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(result.overall.state).toBe("degraded");
    expect(result.overall.counts.degraded).toBeGreaterThan(0);
    expect(
      result.services.find((s) => s.id === "postgres-storage")?.state
    ).toBe("degraded");
    expect(result.services.find((s) => s.id === "alert-delivery")?.state).toBe(
      "degraded"
    );
    expect(result.services.find((s) => s.id === "openbb-sources")?.state).toBe(
      "degraded"
    );
    expect(result.services.find((s) => s.id === "price-freshness")?.state).toBe(
      "degraded"
    );
    expect(result.services.find((s) => s.id === "quantvps-stack")?.state).toBe(
      "degraded"
    );
    expect(result.services.find((s) => s.id === "rig-engines")?.state).toBe(
      "degraded"
    );
    expect(
      result.services.find((s) => s.id === "feed-ibkr-monitor")?.state
    ).toBe("degraded");
  });

  it("surfaces outages across QuantVPS, Rig engines, IBKR, QuantData auth_failed, and Postgres errors", () => {
    const base = healthyInput();
    const result = evaluateSystemStatus({
      ...base,
      connectivity: {
        kind: "ok",
        value: {
          activeAlertKeys: ["quantdata:options"],
          checkedAt: NOW,
          issues: [
            {
              category: "auth_failed",
              consecutiveFailures: 3,
              envVars: ["QUANTDATA_API_KEY"],
              escalation: "needs_you_credential_rotation",
              httpStatus: 401,
              key: "quantdata:options",
              lastFailureAt: NOW,
              lastOkAt: null,
              layer: "flow",
              message: "HTTP 401 unauthorized",
              provider: "quantdata",
              source: "options",
            },
          ],
          ntfyConfigured: false,
          overallStatus: "auth_failed",
          pendingDelivery: "not-configured",
          pendingKind: "alert",
          providers: [
            {
              activeIssueCount: 1,
              configured: true,
              envVars: ["QUANTDATA_API_KEY"],
              id: "quantdata",
              label: "QuantData",
              status: "auth_failed",
              summary: "QuantData rejected API key with HTTP 401",
            },
          ],
        },
      },
      deployStatus: {
        kind: "ok",
        value: {
          ...healthyDeployStatus(),
          services: [
            {
              exitCode: null,
              finishedAt: null,
              health: null,
              image: null,
              log: null,
              oomKilled: false,
              present: false,
              restartCount: null,
              running: false,
              service: "missing-svc",
              startedAt: null,
              status: null,
            },
            {
              exitCode: null,
              finishedAt: NOW_ISO,
              health: null,
              image: null,
              log: null,
              oomKilled: true,
              present: true,
              restartCount: 1,
              running: false,
              service: "oom-svc",
              startedAt: null,
              status: "exited",
            },
            {
              exitCode: null,
              finishedAt: NOW_ISO,
              health: null,
              image: null,
              log: null,
              oomKilled: false,
              present: true,
              restartCount: 0,
              running: false,
              service: "stopped-svc",
              startedAt: null,
              status: null,
            },
            {
              exitCode: 0,
              finishedAt: null,
              health: "unhealthy",
              image: null,
              log: null,
              oomKilled: false,
              present: true,
              restartCount: 0,
              running: true,
              service: "unhealthy-svc",
              startedAt: NOW_ISO,
              status: "running",
            },
          ],
        },
      },
      enginesStatus: {
        kind: "ok",
        value: {
          engines: [
            {
              exitStatus: null,
              lastExitAt: null,
              lastRunAt: NOW_ISO,
              nextRunAt: null,
              result: "exit-code",
              serviceState: "failed",
              timerActive: true,
              unit: "broken.timer",
            },
          ],
          generatedAt: NOW_ISO,
          stale: false,
        },
      },
      entities: {
        agentOps: { kind: "error", message: "db down" },
        autopilotCampaigns: { kind: "error", message: "db down" },
        backtestRuns: { kind: "error", message: "db down" },
        deploymentRequests: { kind: "error", message: "db down" },
        goLiveDrafts: { kind: "error", message: "db down" },
        optimizationRuns: { kind: "error", message: "db down" },
        priceAlerts: { kind: "error", message: "db down" },
        signalAlerts: { kind: "error", message: "db down" },
        strategies: { kind: "error", message: "db down" },
      },
      ibkrMonitor: {
        kind: "ok",
        value: {
          fetchedAt: NOW_ISO,
          gateway: "disconnected",
          mode: "paper",
          modeError: null,
          stale: false,
        },
      },
    });

    expect(SystemStatusOverviewOutputSchema.parse(result)).toEqual(result);
    expect(result.overall.state).toBe("outage");
    expect(result.overall.headline).toContain("in outage:");
    expect(
      result.services.find((s) => s.id === "postgres-storage")?.state
    ).toBe("outage");
    expect(result.services.find((s) => s.id === "alert-delivery")?.state).toBe(
      "unconfigured"
    );
    expect(result.services.find((s) => s.id === "feed-quantdata")?.state).toBe(
      "outage"
    );
    expect(result.services.find((s) => s.id === "feed-openbb")?.state).toBe(
      "unconfigured"
    );
    expect(result.services.find((s) => s.id === "quantvps-stack")?.state).toBe(
      "outage"
    );
    expect(result.services.find((s) => s.id === "rig-engines")?.state).toBe(
      "outage"
    );
    expect(
      result.services.find((s) => s.id === "feed-ibkr-monitor")?.state
    ).toBe("outage");
  });

  it("handles stale QuantVPS, snapshotError fallback, stale rig engines, stale IBKR, probe errors, and entity-only failure degradation", () => {
    const base = healthyInput();
    const staleResult = evaluateSystemStatus({
      ...base,
      connectivity: {
        kind: "ok",
        value: {
          ...healthyConnectivity(),
          activeAlertKeys: ["openbb:macro"],
        },
      },
      deployStatus: {
        kind: "ok",
        value: {
          ...healthyDeployStatus(),
          source: {
            ...healthyDeployStatus().source,
            ageSeconds: 400,
            stale: true,
          },
        },
      },
      enginesStatus: {
        kind: "ok",
        value: {
          ...healthyEngines(),
          stale: true,
        },
      },
      ibkrMonitor: {
        kind: "ok",
        value: {
          fetchedAt: NOW_ISO,
          gateway: "connected",
          mode: "paper",
          modeError: null,
          stale: true,
        },
      },
    });
    expect(
      staleResult.services.find((s) => s.id === "quantvps-stack")?.state
    ).toBe("degraded");
    expect(
      staleResult.services.find((s) => s.id === "rig-engines")?.state
    ).toBe("degraded");
    expect(
      staleResult.services.find((s) => s.id === "feed-ibkr-monitor")?.state
    ).toBe("degraded");
    expect(
      staleResult.services.find((s) => s.id === "alert-delivery")?.state
    ).toBe("operational");

    const v2Fallback = evaluateSystemStatus({
      ...base,
      deployStatus: {
        kind: "ok",
        value: {
          ...healthyDeployStatus(),
          snapshotError: "v2 parse failed",
        },
      },
    });
    expect(
      v2Fallback.services.find((s) => s.id === "quantvps-stack")?.state
    ).toBe("degraded");

    const probeErrors = evaluateSystemStatus({
      ...base,
      connectivity: { kind: "error", message: "connectivity storage error" },
      deployStatus: { kind: "error", message: "quantvps timeout" },
      enginesStatus: { kind: "error", message: "rig timeout" },
      ibkrMonitor: { kind: "error", message: "ibkr-monitor timeout" },
      openbbSources: { kind: "error", message: "openbb query error" },
      priceFreshness: { kind: "error", message: "freshness query error" },
    });
    expect(probeErrors.overall.state).toBe("outage");
    expect(
      probeErrors.services.find((s) => s.id === "openbb-sources")?.state
    ).toBe("degraded");
    expect(
      probeErrors.services.find((s) => s.id === "price-freshness")?.state
    ).toBe("degraded");

    const entityOnlyFailure = evaluateSystemStatus({
      ...base,
      entities: {
        ...base.entities,
        backtestRuns: {
          kind: "ok",
          value: [{ status: "failed", updatedAt: NOW_ISO }],
        },
      },
    });
    expect(entityOnlyFailure.overall.state).toBe("degraded");
    expect(entityOnlyFailure.overall.headline).toContain("entity failure");

    // IBKR modeError branches (mismatch => outage; missing mode / non-mismatch => degraded)
    const modeMismatch = evaluateSystemStatus({
      ...base,
      ibkrMonitor: {
        kind: "ok",
        value: {
          fetchedAt: "not-a-timestamp",
          gateway: "connected",
          mode: null,
          modeError: "mismatch",
          stale: false,
        },
      },
    });
    expect(SystemStatusOverviewOutputSchema.parse(modeMismatch)).toEqual(
      modeMismatch
    );
    const mismatchSvc = modeMismatch.services.find(
      (s) => s.id === "feed-ibkr-monitor"
    );
    expect(mismatchSvc?.state).toBe("outage");
    expect(mismatchSvc?.since).toBeNull();

    const modeMissing = evaluateSystemStatus({
      ...base,
      ibkrMonitor: {
        kind: "ok",
        value: {
          fetchedAt: "",
          gateway: "live",
          mode: null,
          modeError: null,
          stale: false,
        },
      },
    });
    const missingSvc = modeMissing.services.find(
      (s) => s.id === "feed-ibkr-monitor"
    );
    expect(missingSvc?.state).toBe("degraded");
    expect(missingSvc?.metrics.find((m) => m.label === "Mode")?.value).toBe(
      "error (mode omitted by bridge)"
    );
    expect(missingSvc?.reason).toContain("missing mode");

    const modeOtherErr = evaluateSystemStatus({
      ...base,
      ibkrMonitor: {
        kind: "ok",
        value: {
          fetchedAt: NOW_ISO,
          gateway: "connected",
          mode: null,
          modeError: "not-configured",
          stale: false,
        },
      },
    });
    expect(
      modeOtherErr.services.find((s) => s.id === "feed-ibkr-monitor")?.state
    ).toBe("degraded");
    expect(
      modeOtherErr.services.find((s) => s.id === "feed-ibkr-monitor")?.reason
    ).toContain("not-configured");

    // 120-char rig engine unit name, long price freshness ID, malformed probe.since,
    // empty QuantVPS/rig snapshots (-> idle), and plural entity failure grammar
    const longUnit = `${"a".repeat(114)}.timer`;
    const longFreshnessId = `SERIES_${"X".repeat(130)}`;
    const edgeResult = evaluateSystemStatus({
      ...base,
      deployStatus: {
        kind: "ok",
        value: {
          ...healthyDeployStatus(),
          services: [],
        },
      },
      enginesStatus: {
        kind: "ok",
        value: {
          engines: [
            {
              exitStatus: 0,
              lastExitAt: NOW_ISO,
              lastRunAt: NOW_ISO,
              nextRunAt: NOW_ISO,
              result: "success",
              serviceState: "inactive",
              timerActive: true,
              unit: longUnit,
            },
          ],
          generatedAt: NOW_ISO,
          stale: false,
        },
      },
      entities: {
        ...base.entities,
        backtestRuns: {
          kind: "ok",
          value: [
            { status: "failed", updatedAt: NOW_ISO },
            { status: "failed", updatedAt: NOW_ISO },
          ],
        },
        strategies: {
          kind: "error",
          message: "query failed",
          since: "not-a-timestamp",
        },
      },
      priceFreshness: {
        kind: "ok",
        value: {
          ...healthyPriceFreshness(),
          stale: [
            {
              id: longFreshnessId,
              lastDate: "2026-11-25",
              maxSessionsBehind: 1,
              sessionsBehind: 2,
              table: "daily_series",
            },
          ],
        },
      },
    });
    expect(SystemStatusOverviewOutputSchema.parse(edgeResult)).toEqual(
      edgeResult
    );
    expect(
      edgeResult.services.find((s) => s.id === "quantvps-stack")?.state
    ).toBe("idle");
    const rigSub = edgeResult.services.find((s) => s.id === "rig-engines")
      ?.subItems[0];
    expect(rigSub?.id.length).toBeLessThanOrEqual(120);
    expect(rigSub?.name.length).toBeLessThanOrEqual(120);
    const freshSub = edgeResult.services.find((s) => s.id === "price-freshness")
      ?.subItems[0];
    expect(freshSub?.id.length).toBeLessThanOrEqual(120);
    expect(
      edgeResult.entities.find((e) => e.id === "strategies")?.updatedAt
    ).toBeNull();

    // Empty rig engines -> idle + plural entity failures headline ("need review")
    const emptyEnginesAndMultiFail = evaluateSystemStatus({
      ...base,
      enginesStatus: {
        kind: "ok",
        value: {
          engines: [],
          generatedAt: NOW_ISO,
          stale: false,
        },
      },
      entities: {
        ...base.entities,
        backtestRuns: {
          kind: "ok",
          value: [
            { status: "failed", updatedAt: NOW_ISO },
            { status: "failed", updatedAt: NOW_ISO },
          ],
        },
      },
    });
    expect(
      SystemStatusOverviewOutputSchema.parse(emptyEnginesAndMultiFail)
    ).toEqual(emptyEnginesAndMultiFail);
    expect(
      emptyEnginesAndMultiFail.services.find((s) => s.id === "rig-engines")
        ?.state
    ).toBe("idle");
    expect(emptyEnginesAndMultiFail.overall.headline).toContain(
      "2 entity failures need review"
    );

    // +00:00 offsets normalize to UTC Z, Docker zero-sentinel 0001-01-01T00:00:00Z becomes null,
    // and failedEntity never double-counts into attention
    const offsetAndZeroSentinel = evaluateSystemStatus({
      ...base,
      deployStatus: {
        kind: "ok",
        value: {
          ...healthyDeployStatus(),
          services: [
            {
              ...healthyDeployStatus().services[0]!,
              finishedAt: "0001-01-01T00:00:00Z",
              startedAt: "0001-01-01T00:00:00Z",
            },
          ],
          source: {
            ...healthyDeployStatus().source,
            generatedAt: "2026-10-03T11:18:30+00:00",
          },
        },
      },
      entities: {
        ...base.entities,
        backtestRuns: {
          kind: "ok",
          value: [
            { status: "succeeded", updatedAt: "0001-01-01T00:00:00Z" },
            { status: "succeeded", updatedAt: "2026-10-03T11:18:30+00:00" },
          ],
        },
        strategies: {
          kind: "error",
          message: "Strategies repository query failed",
          since: NOW_ISO,
        },
      },
    });
    expect(
      SystemStatusOverviewOutputSchema.parse(offsetAndZeroSentinel)
    ).toEqual(offsetAndZeroSentinel);
    const qvpsSvc = offsetAndZeroSentinel.services.find(
      (s) => s.id === "quantvps-stack"
    );
    expect(qvpsSvc?.since).toBe("2026-10-03T11:18:30.000Z");
    expect(qvpsSvc?.subItems[0]?.since).toBeNull();
    expect(
      offsetAndZeroSentinel.entities.find((e) => e.id === "backtest-runs")
        ?.updatedAt
    ).toBe("2026-10-03T11:18:30.000Z");
    const failedStrat = offsetAndZeroSentinel.entities.find(
      (e) => e.id === "strategies"
    );
    expect(failedStrat?.failed).toBe(1);
    expect(failedStrat?.attention).toBe(0);
  });
});
