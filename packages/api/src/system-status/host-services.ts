import type {
  EngineStatus,
  EnginesStatusOutput,
} from "../contracts/engines.ts";
import type {
  SystemServiceItem,
  SystemServiceState,
  SystemServiceSubItem,
} from "../contracts/system-status.ts";
import { containerHealth, engineUnitHealth } from "../service-health.ts";
import type {
  SystemStatusDeployContainer,
  SystemStatusDeploySample,
  SystemStatusProbe,
} from "../system-status.ts";
import {
  clampText,
  inactiveService,
  NO_ACTION,
  plural,
  SUB_ITEM_LIMIT,
  toIsoOrNull,
  utcMinuteText,
} from "./helpers.ts";

const classifyDeployContainer = (
  container: SystemStatusDeployContainer
): SystemServiceSubItem => {
  const item = {
    id: clampText(`deploy-${container.service}`, 120),
    name: clampText(container.service, 120),
  };
  const health = containerHealth(container);
  if (health === "missing") {
    return {
      ...item,
      detail: "Container missing on the QuantVPS host",
      since: null,
      state: "outage",
    };
  }
  if (health === "stopped") {
    const exit =
      container.exitCode === null
        ? "exit code not reported"
        : `exit ${container.exitCode}`;
    return {
      ...item,
      detail: clampText(
        `${container.oomKilled ? "Stopped by the OOM killer" : "Stopped"} (${container.status ?? "status not reported"}, ${exit})`,
        280
      ),
      // A container that does not run reports the time it stopped, not the time it started.
      since: toIsoOrNull(container.finishedAt),
      state: "outage",
    };
  }
  const startedAt = toIsoOrNull(container.startedAt);
  // A healthcheck turns unhealthy and healthy again, and an OOM kill hits a process, without a
  // restart; Docker reports no time for either. The start time is text in the detail, never
  // the start of the state of a running container.
  const runningText =
    startedAt === null
      ? "Running, start time not reported"
      : `Running since ${utcMinuteText(startedAt)}`;
  if (health === "oom_killed") {
    return {
      ...item,
      detail: `${runningText}; Docker reports an OOM kill`,
      since: null,
      state: "outage",
    };
  }
  if (health === "unhealthy") {
    return {
      ...item,
      detail: `${runningText}; the Docker healthcheck reports unhealthy`,
      since: null,
      state: "outage",
    };
  }
  const counters = [
    container.restartCount === null
      ? "restart count not reported"
      : plural(container.restartCount, "restart"),
    container.logErrorLines === null
      ? "no log read"
      : plural(container.logErrorLines, "log error line"),
  ].join(", ");
  const healthText =
    container.health ?? container.status ?? "health and status not reported";
  return {
    ...item,
    detail: clampText(
      startedAt === null
        ? `Running (${healthText}), start time not reported; ${counters}`
        : `Running since ${utcMinuteText(startedAt)} (${healthText}); ${counters}`,
      280
    ),
    since: null,
    state: "operational",
  };
};

// A sum over the containers whose value was read, with the count of those containers. A value
// that was not read never counts as 0, and no value read prints `noneText`, never 0.
const readSumText = (
  values: readonly (number | null)[],
  readText: string,
  noneText: string
): string => {
  let sum = 0;
  let read = 0;
  for (const value of values) {
    if (value === null) continue;
    sum += value;
    read += 1;
  }
  return read === 0
    ? noneText
    : `${sum} in ${read} of ${values.length} ${readText}`;
};

export const buildQuantVpsService = (
  probe: SystemStatusProbe<SystemStatusDeploySample>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep:
          "Open /deployments and check the QuantVPS status collector and the tailnet",
        errorState: "outage",
        group: "execution_infra",
        href: "/deployments",
        id: "quantvps-stack",
        name: "QuantVPS execution stack",
        unconfiguredNextStep:
          "Configure VERTEX_DEPLOY_STATUS_URL and its token to read the QuantVPS containers",
      },
      probe
    );
  }

  const data = probe.value;
  const subItems = data.containers.map(classifyDeployContainer);
  const problemCount = subItems.filter(
    (item) => item.state === "outage"
  ).length;
  const total = data.containers.length;
  let runningCount = 0;
  for (const container of data.containers) {
    if (container.running) runningCount += 1;
  }

  let state: SystemServiceState = "operational";
  let reason = `${runningCount}/${total} QuantVPS containers running; the snapshot is ${data.snapshotAgeSeconds} s old`;
  let nextStep = NO_ACTION;
  if (problemCount > 0) {
    state = "outage";
    reason = `${plural(problemCount, "QuantVPS container")} missing, stopped, unhealthy or OOM-killed`;
    nextStep = "Open /deployments to read the container status and the logs";
  } else if (data.snapshotStale) {
    state = "degraded";
    reason = `The QuantVPS status snapshot is stale (${data.snapshotAgeSeconds} s old)`;
    nextStep = "Check the QuantVPS status publisher timer and the tailnet";
  } else if (data.v2SnapshotFailed) {
    state = "degraded";
    reason =
      "The v2 telemetry snapshot was not read; the container states come from the v1 document";
    nextStep = "Open /deployments to read the v2 snapshot error";
  } else if (total === 0) {
    state = "idle";
    reason = "The QuantVPS status snapshot lists no container";
    nextStep = "Check the service list of the QuantVPS status collector";
  }

  return {
    group: "execution_infra",
    href: "/deployments",
    id: "quantvps-stack",
    metrics: [
      { label: "Running", value: `${runningCount}/${total}` },
      { label: "Snapshot age", value: `${data.snapshotAgeSeconds} s` },
      {
        label: "Snapshot time",
        value: utcMinuteText(toIsoOrNull(data.snapshotGeneratedAt)),
      },
      { label: "Freshness", value: data.snapshotStale ? "Stale" : "Current" },
      {
        label: "Reported restarts",
        value: readSumText(
          data.containers.map((container) => container.restartCount),
          "containers reporting",
          "Not reported"
        ),
      },
      {
        label: "Log error lines",
        value: readSumText(
          data.containers.map((container) => container.logErrorLines),
          "logs read",
          "No log read"
        ),
      },
    ],
    name: "QuantVPS execution stack",
    nextStep,
    reason,
    // The snapshot time moves with each push: it is a metric, not the start of the state.
    since: null,
    state,
    subItems: subItems.slice(0, SUB_ITEM_LIMIT),
  };
};

// The engine unit rule is `engineUnitHealth` (service-health.ts), the rule of the Engines page:
// Failed, Running, Timer off, OK. A unit that runs now with its timer off is "Running" there and
// operational here.
const classifyEngineUnit = (engine: EngineStatus): SystemServiceSubItem => {
  const item = {
    id: clampText(`engine-${engine.unit}`, 120),
    name: clampText(engine.unit, 120),
  };
  const lastRun = toIsoOrNull(engine.lastRunAt);
  const lastExit = toIsoOrNull(engine.lastExitAt);
  // The last exit or run is the time of one run. A failure or a run of successes may have
  // started on an earlier run, so the time is text in the detail, never the start of the state.
  const lastRunText =
    lastExit === null
      ? lastRun === null
        ? "no exit or run time reported"
        : `last run ${utcMinuteText(lastRun)}`
      : `last exit ${utcMinuteText(lastExit)}`;
  const health = engineUnitHealth(engine);

  if (health === "failed") {
    const exit =
      engine.exitStatus === null
        ? "exit status not reported"
        : `exit ${engine.exitStatus}`;
    return {
      ...item,
      detail: clampText(
        `Failed (service ${engine.serviceState}, result ${engine.result}, ${exit}); ${lastRunText}`,
        280
      ),
      since: null,
      state: "outage",
    };
  }
  if (health === "running") {
    return {
      ...item,
      detail: `Running now (timer ${engine.timerActive ? "on" : "off"})`,
      since: lastRun,
      state: "operational",
    };
  }
  if (health === "timer_off") {
    // The rig reports no time for the timer switch, so this state has no start time.
    return {
      ...item,
      detail: clampText(`Timer off (service ${engine.serviceState})`, 280),
      since: null,
      state: "degraded",
    };
  }
  return {
    ...item,
    detail: `Timer on; the last run succeeded; ${lastRunText}`,
    since: null,
    state: "operational",
  };
};

export const buildRigEnginesService = (
  probe: SystemStatusProbe<EnginesStatusOutput>
): SystemServiceItem => {
  if (probe.kind !== "ok") {
    return inactiveService(
      {
        errorNextStep: "Check the rig engine-status publisher and /engines",
        errorState: "outage",
        group: "engines_timers",
        href: "/engines",
        id: "rig-engines",
        name: "Rig trading engine timers",
        unconfiguredNextStep:
          "Set ENGINE_STATUS_URL to read the rig systemd timers",
      },
      probe
    );
  }

  const data = probe.value;
  const subItems = data.engines.map(classifyEngineUnit);
  const failedCount = subItems.filter((item) => item.state === "outage").length;
  const offCount = subItems.filter((item) => item.state === "degraded").length;
  const okCount = subItems.length - failedCount - offCount;

  let state: SystemServiceState = "operational";
  let reason = `${plural(subItems.length, "rig trading-engine unit")} read: each runs now or reports a successful last run`;
  let nextStep = NO_ACTION;
  if (failedCount > 0) {
    state = "outage";
    reason = `${plural(failedCount, "rig engine unit")} failed on the last run`;
    nextStep =
      "Open /engines and review the failed units before the next session";
  } else if (data.stale) {
    state = "degraded";
    reason =
      "The rig engine status push is stale; the unit states may be older than the systemd state";
    nextStep = "Check the rig engine-status push timer";
  } else if (offCount > 0) {
    state = "degraded";
    reason = `${plural(offCount, "rig engine timer")} off while ${okCount} of ${subItems.length} units are in order`;
    nextStep =
      "Confirm on /engines that each timer that is off is off on purpose";
  } else if (subItems.length === 0) {
    state = "idle";
    reason = "The rig engine status snapshot lists no unit";
    nextStep = "Check the unit list of the rig engine-status collector";
  }

  return {
    group: "engines_timers",
    href: "/engines",
    id: "rig-engines",
    metrics: [
      { label: "In order", value: `${okCount}/${subItems.length}` },
      { label: "Failed", value: String(failedCount) },
      { label: "Timer off", value: String(offCount) },
      { label: "Freshness", value: data.stale ? "Stale" : "Current" },
      {
        label: "Snapshot time",
        value: utcMinuteText(toIsoOrNull(data.generatedAt)),
      },
    ],
    name: "Rig trading engine timers",
    nextStep,
    reason,
    // The snapshot time moves with each push: it is a metric, not the start of the state.
    since: null,
    state,
    subItems: subItems.slice(0, SUB_ITEM_LIMIT),
  };
};

// The feeds whose collectors record their results in Postgres. `providerId` is the provider id
// of the connectivity result (packages/api/src/connectivity-health.ts); every issue of that
// result belongs to one of these providers and becomes a sub-item of its feed.
