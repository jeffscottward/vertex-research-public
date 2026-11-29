import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  AGENT_MODEL_RUN_LIFECYCLE_STATES,
  AGENT_MODEL_RUN_TERMINAL_STATES,
  agentModelRunLifecycleMachine,
  agentModelRunSourcesFor,
  canTransitionAgentModelRun,
  isAgentModelRunClosed,
  isTerminalAgentModelRunState,
} from "./agent-model-run-lifecycle.ts";

describe("agentModelRunLifecycleMachine", () => {
  it("advances forward through queued -> running -> terminal states", () => {
    const actor = createActor(agentModelRunLifecycleMachine).start();
    expect(actor.getSnapshot().value).toBe("queued");

    actor.send({ type: "START" });
    expect(actor.getSnapshot().value).toBe("running");

    actor.send({ type: "SUCCEED" });
    expect(actor.getSnapshot().value).toBe("succeeded");

    // Backwards transition is ignored
    actor.send({ type: "START" });
    expect(actor.getSnapshot().value).toBe("succeeded");
    actor.stop();
  });

  it("derives forward-only and idempotent-terminal source sets", () => {
    expect(AGENT_MODEL_RUN_LIFECYCLE_STATES).toEqual([
      "queued",
      "running",
      "succeeded",
      "failed",
      "cancelled",
    ]);
    expect(AGENT_MODEL_RUN_TERMINAL_STATES).toEqual([
      "succeeded",
      "failed",
      "cancelled",
    ]);

    expect(agentModelRunSourcesFor("queued")).toEqual(["queued"]);
    expect(agentModelRunSourcesFor("running")).toEqual(["queued", "running"]);
    expect(agentModelRunSourcesFor("succeeded")).toEqual([
      "queued",
      "running",
      "succeeded",
    ]);
    expect(agentModelRunSourcesFor("failed")).toEqual([
      "queued",
      "running",
      "failed",
    ]);
    expect(agentModelRunSourcesFor("cancelled")).toEqual([
      "queued",
      "running",
      "cancelled",
    ]);

    expect(canTransitionAgentModelRun("running", "queued")).toBe(false);
    expect(canTransitionAgentModelRun("succeeded", "failed")).toBe(false);
    expect(canTransitionAgentModelRun("failed", "cancelled")).toBe(false);
    expect(canTransitionAgentModelRun("cancelled", "running")).toBe(false);
    expect(canTransitionAgentModelRun("succeeded", "succeeded")).toBe(true);
    expect(canTransitionAgentModelRun("failed", "failed")).toBe(true);
    expect(canTransitionAgentModelRun("cancelled", "cancelled")).toBe(true);
  });

  it("evaluates terminal status and trailing close window", () => {
    expect(isTerminalAgentModelRunState("queued")).toBe(false);
    expect(isTerminalAgentModelRunState("running")).toBe(false);
    expect(isTerminalAgentModelRunState("succeeded")).toBe(true);
    expect(isTerminalAgentModelRunState("failed")).toBe(true);
    expect(isTerminalAgentModelRunState("cancelled")).toBe(true);

    const base = new Date("2026-11-29T00:00:00Z");
    const closeAfterMs = 600_000;

    expect(
      isAgentModelRunClosed(
        { finishedAt: base, status: "running", updatedAt: base },
        new Date(base.getTime() + closeAfterMs + 1),
        closeAfterMs
      )
    ).toBe(false);

    expect(
      isAgentModelRunClosed(
        { finishedAt: null, status: "succeeded", updatedAt: base },
        new Date(base.getTime() + closeAfterMs),
        closeAfterMs
      )
    ).toBe(false);

    expect(
      isAgentModelRunClosed(
        { finishedAt: null, status: "succeeded", updatedAt: base },
        new Date(base.getTime() + closeAfterMs + 1),
        closeAfterMs
      )
    ).toBe(true);

    expect(
      isAgentModelRunClosed(
        { finishedAt: base, status: "succeeded", updatedAt: base },
        new Date(base.getTime() + closeAfterMs),
        closeAfterMs
      )
    ).toBe(false);

    expect(
      isAgentModelRunClosed(
        { finishedAt: base, status: "succeeded", updatedAt: base },
        new Date(base.getTime() + closeAfterMs + 1),
        closeAfterMs
      )
    ).toBe(true);
  });
});
