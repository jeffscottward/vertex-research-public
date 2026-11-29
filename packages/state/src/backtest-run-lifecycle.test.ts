import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  BACKTEST_RUN_REUSABLE_STATES,
  BACKTEST_RUN_STATES,
  backtestRunLifecycleMachine,
  backtestRunSourceStatesFor,
  transitionBacktestRunState,
} from "./backtest-run-lifecycle.ts";

describe("backtestRunLifecycleMachine", () => {
  it("transitions queued -> running -> succeeded via XState actor", () => {
    const actor = createActor(backtestRunLifecycleMachine).start();
    expect(actor.getSnapshot().value).toBe("queued");

    actor.send({ type: "CLAIM" });
    expect(actor.getSnapshot().value).toBe("running");

    actor.send({ type: "COMPLETE" });
    expect(actor.getSnapshot().value).toBe("succeeded");
    expect(actor.getSnapshot().status).toBe("done");
  });

  it("allows failure from queued or running and marks terminal states final", () => {
    expect(transitionBacktestRunState("queued", { type: "CLAIM" })).toBe(
      "running"
    );
    expect(transitionBacktestRunState("queued", { type: "FAIL" })).toBe(
      "failed"
    );
    expect(transitionBacktestRunState("queued", { type: "SUPERSEDE" })).toBe(
      "failed"
    );
    expect(
      transitionBacktestRunState("queued", { type: "EXPIRE_UNCLAIMED" })
    ).toBe("failed");
    expect(transitionBacktestRunState("running", { type: "COMPLETE" })).toBe(
      "succeeded"
    );
    expect(transitionBacktestRunState("running", { type: "FAIL" })).toBe(
      "failed"
    );
    expect(
      transitionBacktestRunState("running", { type: "EXPIRE_STALE" })
    ).toBe("failed");

    expect(
      transitionBacktestRunState("queued", { type: "COMPLETE" })
    ).toBeNull();
    expect(
      transitionBacktestRunState("queued", { type: "EXPIRE_STALE" })
    ).toBeNull();
    expect(transitionBacktestRunState("running", { type: "CLAIM" })).toBeNull();
    expect(
      transitionBacktestRunState("running", { type: "SUPERSEDE" })
    ).toBeNull();
    expect(
      transitionBacktestRunState("succeeded", { type: "FAIL" })
    ).toBeNull();
    expect(transitionBacktestRunState("failed", { type: "CLAIM" })).toBeNull();
  });

  it("derives exact allowed SQL source states from the machine graph", () => {
    expect(BACKTEST_RUN_STATES).toEqual([
      "queued",
      "running",
      "succeeded",
      "failed",
    ]);
    expect(BACKTEST_RUN_REUSABLE_STATES).toEqual([
      "queued",
      "running",
      "succeeded",
    ]);
    expect(backtestRunSourceStatesFor("CLAIM")).toEqual(["queued"]);
    expect(backtestRunSourceStatesFor("COMPLETE")).toEqual(["running"]);
    expect(backtestRunSourceStatesFor("FAIL")).toEqual(["queued", "running"]);
    expect(backtestRunSourceStatesFor("SUPERSEDE")).toEqual(["queued"]);
    expect(backtestRunSourceStatesFor("EXPIRE_STALE")).toEqual(["running"]);
    expect(backtestRunSourceStatesFor("EXPIRE_UNCLAIMED")).toEqual(["queued"]);
  });
});
