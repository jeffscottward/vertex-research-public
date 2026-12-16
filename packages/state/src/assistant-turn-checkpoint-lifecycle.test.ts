import { describe, expect, it } from "vitest";

import {
  ASSISTANT_TURN_CHECKPOINT_LIFECYCLE_STATES,
  ASSISTANT_TURN_CHECKPOINT_TERMINAL_STATES,
  assistantTurnCheckpointClaimableStates,
  canApplyAssistantTurnCheckpointEvent,
  isTerminalAssistantTurnCheckpointState,
  nextAssistantTurnCheckpointState,
} from "./assistant-turn-checkpoint-lifecycle.ts";

describe("assistantTurnCheckpointLifecycleMachine", () => {
  it("treats completed and stopped as terminal replay-only states", () => {
    expect(ASSISTANT_TURN_CHECKPOINT_TERMINAL_STATES).toEqual([
      "completed",
      "stopped",
    ]);
    expect(isTerminalAssistantTurnCheckpointState("completed")).toBe(true);
    expect(isTerminalAssistantTurnCheckpointState("stopped")).toBe(true);
    expect(isTerminalAssistantTurnCheckpointState("running")).toBe(false);
    expect(isTerminalAssistantTurnCheckpointState("failed")).toBe(false);
  });

  it("allows running -> completed|failed|stopped|reclaim and failed -> running", () => {
    expect(
      nextAssistantTurnCheckpointState("running", { type: "COMPLETE" })
    ).toBe("completed");
    expect(nextAssistantTurnCheckpointState("running", { type: "FAIL" })).toBe(
      "failed"
    );
    expect(nextAssistantTurnCheckpointState("running", { type: "STOP" })).toBe(
      "stopped"
    );
    expect(
      nextAssistantTurnCheckpointState("running", { type: "RECLAIM_STALE" })
    ).toBe("running");
    expect(nextAssistantTurnCheckpointState("failed", { type: "RESUME" })).toBe(
      "running"
    );
  });

  it("forbids resuming terminal completed or stopped checkpoints", () => {
    for (const terminal of ASSISTANT_TURN_CHECKPOINT_TERMINAL_STATES) {
      expect(
        canApplyAssistantTurnCheckpointEvent(terminal, { type: "RESUME" })
      ).toBe(false);
      expect(
        canApplyAssistantTurnCheckpointEvent(terminal, {
          type: "RECLAIM_STALE",
        })
      ).toBe(false);
      expect(
        nextAssistantTurnCheckpointState(terminal, { type: "RESUME" })
      ).toBeNull();
    }
    expect(
      nextAssistantTurnCheckpointState("failed", { type: "COMPLETE" })
    ).toBeNull();
  });

  it("derives claimable states from the machine", () => {
    expect(ASSISTANT_TURN_CHECKPOINT_LIFECYCLE_STATES).toEqual([
      "running",
      "completed",
      "failed",
      "stopped",
    ]);
    expect(assistantTurnCheckpointClaimableStates()).toEqual([
      "running",
      "failed",
    ]);
  });
});
