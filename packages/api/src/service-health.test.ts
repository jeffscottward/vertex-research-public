import { describe, expect, it } from "vitest";

import {
  IBKR_DATA_STALE_MIN_SECONDS,
  IBKR_DATA_STALE_REFRESH_INTERVALS,
} from "./contracts/portfolio-monitor.ts";
import { SYSTEM_STATUS_REFRESH_SECONDS } from "./contracts/system-status.ts";
import {
  type ContainerHealthInput,
  containerHealth,
  type EngineUnitHealthInput,
  engineUnitHealth,
  type IbkrGatewayHealthInput,
  ibkrGatewayHealth,
  ibkrStaleAfterSeconds,
  isIbkrDataStale,
} from "./service-health.ts";

const container = (
  patch: Partial<ContainerHealthInput> = {}
): ContainerHealthInput => ({
  health: "healthy",
  oomKilled: false,
  present: true,
  running: true,
  ...patch,
});

const engine = (
  patch: Partial<EngineUnitHealthInput> = {}
): EngineUnitHealthInput => ({
  result: "success",
  serviceState: "inactive",
  timerActive: true,
  ...patch,
});

const gateway = (
  patch: Partial<IbkrGatewayHealthInput> = {}
): IbkrGatewayHealthInput => ({
  connected: true,
  gateway: "live",
  modeError: null,
  stale: false,
  ...patch,
});

describe("container health", () => {
  it("names the first problem in the order missing, stopped, OOM kill, unhealthy", () => {
    expect(containerHealth(container({ present: false, running: false }))).toBe(
      "missing"
    );
    expect(
      containerHealth(container({ oomKilled: true, running: false }))
    ).toBe("stopped");
    expect(containerHealth(container({ oomKilled: true }))).toBe("oom_killed");
    expect(
      containerHealth(container({ health: "unhealthy", oomKilled: true }))
    ).toBe("oom_killed");
    expect(containerHealth(container({ health: "unhealthy" }))).toBe(
      "unhealthy"
    );
    expect(containerHealth(container({ health: null }))).toBe("ok");
    return expect(containerHealth(container({ health: "starting" }))).toBe(
      "ok"
    );
  });
});

describe("engine unit health", () => {
  it("names the state in the order failed, running, timer off, ok", () => {
    expect(engineUnitHealth(engine({ serviceState: "failed" }))).toBe("failed");
    expect(
      engineUnitHealth(engine({ result: "timeout", serviceState: "active" }))
    ).toBe("failed");
    expect(
      engineUnitHealth(engine({ serviceState: "active", timerActive: false }))
    ).toBe("running");
    expect(engineUnitHealth(engine({ serviceState: "activating" }))).toBe(
      "running"
    );
    expect(engineUnitHealth(engine({ timerActive: false }))).toBe("timer_off");
    return expect(engineUnitHealth(engine())).toBe("ok");
  });
});

describe("IBKR gateway health", () => {
  it("derives the stale limit from the contract constants", () => {
    expect(IBKR_DATA_STALE_MIN_SECONDS).toBe(30);
    expect(IBKR_DATA_STALE_REFRESH_INTERVALS).toBe(3);
    expect(ibkrStaleAfterSeconds(5)).toBe(30);
    expect(ibkrStaleAfterSeconds(10)).toBe(30);
    expect(ibkrStaleAfterSeconds(30)).toBe(90);
    return expect(ibkrStaleAfterSeconds(SYSTEM_STATUS_REFRESH_SECONDS)).toBe(
      180
    );
  });

  it("counts missing, unreadable and old data as stale, and data at the limit or in the future as current", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    expect(isIbkrDataStale(null, now, 180)).toBe(true);
    expect(isIbkrDataStale("not a time", now, 180)).toBe(true);
    expect(isIbkrDataStale("2026-11-29T11:56:59.999Z", now, 180)).toBe(true);
    expect(isIbkrDataStale("2026-11-29T11:57:00.000Z", now, 180)).toBe(false);
    return expect(isIbkrDataStale("2026-11-29T12:05:00.000Z", now, 180)).toBe(
      false
    );
  });

  it("names the state in the order mode mismatch, starting, disconnected, stale, live", () => {
    expect(
      ibkrGatewayHealth(
        gateway({ gateway: "disconnected", modeError: "mismatch", stale: true })
      )
    ).toBe("mode_mismatch");
    expect(
      ibkrGatewayHealth(gateway({ connected: false, gateway: "starting" }))
    ).toBe("starting");
    expect(ibkrGatewayHealth(gateway({ gateway: "disconnected" }))).toBe(
      "disconnected"
    );
    expect(ibkrGatewayHealth(gateway({ connected: false, stale: true }))).toBe(
      "disconnected"
    );
    expect(ibkrGatewayHealth(gateway({ stale: true }))).toBe("stale");
    // A missing account mode is not a step of the shared rule: the Status page adds it.
    expect(ibkrGatewayHealth(gateway({ modeError: "not-reported" }))).toBe(
      "live"
    );
    return expect(ibkrGatewayHealth(gateway())).toBe("live");
  });
});
