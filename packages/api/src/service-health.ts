import type { DeployServiceStatusOutput } from "./contracts/agent-ops.ts";
import type { EngineStatus } from "./contracts/engines.ts";
import {
  IBKR_DATA_STALE_MIN_SECONDS,
  IBKR_DATA_STALE_REFRESH_INTERVALS,
  type PortfolioAccountModeError,
  type PortfolioGatewayState,
} from "./contracts/portfolio-monitor.ts";

// One health rule per service. The Status page (system-status.ts) and the detail page of each
// service (Deployments, Engines, Portfolio in apps/web) classify with the same function, so the
// pages cannot disagree. Each page maps the result to its own words, tone and state.

// ---------- QuantVPS container (Deployments page) ----------

export type ContainerHealth =
  | "missing"
  | "stopped"
  | "oom_killed"
  | "unhealthy"
  | "ok";

export type ContainerHealthInput = Pick<
  DeployServiceStatusOutput,
  "health" | "oomKilled" | "present" | "running"
>;

// In this order: missing, not running, killed for memory, health check unhealthy. The restart
// count and the count of log error lines are metrics; they never change the health.
export const containerHealth = (
  container: ContainerHealthInput
): ContainerHealth => {
  if (!container.present) return "missing";
  if (!container.running) return "stopped";
  if (container.oomKilled) return "oom_killed";
  if (container.health === "unhealthy") return "unhealthy";
  return "ok";
};

// ---------- rig engine unit (Engines page) ----------

export type EngineUnitHealth = "failed" | "running" | "timer_off" | "ok";

export type EngineUnitHealthInput = Pick<
  EngineStatus,
  "result" | "serviceState" | "timerActive"
>;

// In this order: failed (the unit failed or its last result is not a success), running now,
// timer off, ok. A unit that runs now with its timer off is running.
export const engineUnitHealth = (
  engine: EngineUnitHealthInput
): EngineUnitHealth => {
  if (engine.serviceState === "failed" || engine.result !== "success")
    return "failed";
  if (engine.serviceState === "active" || engine.serviceState === "activating")
    return "running";
  if (!engine.timerActive) return "timer_off";
  return "ok";
};

// ---------- IBKR gateway (Portfolio page) ----------

// The stale limit for a page that refreshes every `refreshSeconds`.
export const ibkrStaleAfterSeconds = (refreshSeconds: number): number =>
  Math.max(
    IBKR_DATA_STALE_MIN_SECONDS,
    refreshSeconds * IBKR_DATA_STALE_REFRESH_INTERVALS
  );

// True when the last IBKR data is older than the limit. A missing or unreadable data time counts
// as stale: NaN is never inside the limit. A data time in the future is current.
export const isIbkrDataStale = (
  dataAsOf: string | null,
  nowMs: number,
  staleAfterSeconds: number
): boolean => {
  const dataMs = dataAsOf === null ? Number.NaN : Date.parse(dataAsOf);
  return !(nowMs - dataMs <= staleAfterSeconds * 1000);
};

export type IbkrGatewayHealth =
  | "mode_mismatch"
  | "starting"
  | "disconnected"
  | "stale"
  | "live";

export type IbkrGatewayHealthInput = Readonly<{
  connected: boolean;
  gateway: PortfolioGatewayState;
  modeError: PortfolioAccountModeError | null;
  // From isIbkrDataStale.
  stale: boolean;
}>;

// In this order: account mode mismatch (account data is withheld, whatever the connection),
// gateway connecting, gateway not live or not connected, stale data, live.
export const ibkrGatewayHealth = (
  input: IbkrGatewayHealthInput
): IbkrGatewayHealth => {
  if (input.modeError === "mismatch") return "mode_mismatch";
  if (input.gateway === "starting") return "starting";
  if (input.gateway !== "live" || !input.connected) return "disconnected";
  if (input.stale) return "stale";
  return "live";
};
