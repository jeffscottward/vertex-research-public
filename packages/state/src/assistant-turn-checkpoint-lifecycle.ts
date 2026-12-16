// What: Explicit XState v5 lifecycle machine for durable assistant turn checkpoints.
// Used by: packages/db/src/server/assistant-checkpoints.ts.
import { setup, transition } from "xstate";

export const ASSISTANT_TURN_CHECKPOINT_LIFECYCLE_STATES = Object.freeze([
  "running",
  "completed",
  "failed",
  "stopped",
] as const);

export type AssistantTurnCheckpointLifecycleState =
  (typeof ASSISTANT_TURN_CHECKPOINT_LIFECYCLE_STATES)[number];

export const ASSISTANT_TURN_CHECKPOINT_TERMINAL_STATES = Object.freeze([
  "completed",
  "stopped",
] as const satisfies readonly AssistantTurnCheckpointLifecycleState[]);

export type AssistantTurnCheckpointLifecycleEvent =
  | { readonly type: "COMPLETE" }
  | { readonly type: "FAIL" }
  | { readonly type: "STOP" }
  | { readonly type: "RESUME" }
  | { readonly type: "RECLAIM_STALE" };

const assistantTurnCheckpointSetup = setup({
  types: {} as {
    events: AssistantTurnCheckpointLifecycleEvent;
  },
});

/**
 * Durable assistant turn checkpoint lifecycle.
 * - `running` transitions to `completed`, `stopped`, or `failed`, or self-transitions via
 *   `RECLAIM_STALE` (which bumps `lease_epoch` in Postgres).
 * - `failed` (which persists no assistant reply or confirm cards) transitions back to `running` via
 *   `RESUME` (bumping `lease_epoch`).
 * - `completed` and `stopped` already committed their reply and confirm cards, so they are terminal
 *   and replay-only.
 */
export const assistantTurnCheckpointLifecycleMachine =
  assistantTurnCheckpointSetup.createMachine({
    id: "vertex-assistant-turn-checkpoint-lifecycle",
    initial: "running",
    states: {
      completed: {},
      failed: {
        on: {
          RESUME: { target: "running" },
        },
      },
      running: {
        on: {
          COMPLETE: { target: "completed" },
          FAIL: { target: "failed" },
          RECLAIM_STALE: { target: "running" },
          STOP: { target: "stopped" },
        },
      },
      stopped: {},
    },
  });

export const isTerminalAssistantTurnCheckpointState = (
  status: AssistantTurnCheckpointLifecycleState
): boolean =>
  (ASSISTANT_TURN_CHECKPOINT_TERMINAL_STATES as readonly string[]).includes(
    status
  );

export const canApplyAssistantTurnCheckpointEvent = (
  from: AssistantTurnCheckpointLifecycleState,
  event: AssistantTurnCheckpointLifecycleEvent
): boolean => {
  const current = assistantTurnCheckpointLifecycleMachine.resolveState({
    value: from,
  });
  return current.can(event);
};

export const nextAssistantTurnCheckpointState = (
  from: AssistantTurnCheckpointLifecycleState,
  event: AssistantTurnCheckpointLifecycleEvent
): AssistantTurnCheckpointLifecycleState | null => {
  const current = assistantTurnCheckpointLifecycleMachine.resolveState({
    value: from,
  });
  if (!current.can(event)) return null;
  const [next] = transition(
    assistantTurnCheckpointLifecycleMachine,
    current,
    event
  );
  return String(next.value) as AssistantTurnCheckpointLifecycleState;
};

/**
 * States from which a checkpoint may be claimed for resume (`RESUME` or `RECLAIM_STALE`).
 * Derived directly from `assistantTurnCheckpointLifecycleMachine`.
 */
export const assistantTurnCheckpointClaimableStates =
  (): AssistantTurnCheckpointLifecycleState[] =>
    ASSISTANT_TURN_CHECKPOINT_LIFECYCLE_STATES.filter(
      (state) =>
        canApplyAssistantTurnCheckpointEvent(state, { type: "RESUME" }) ||
        canApplyAssistantTurnCheckpointEvent(state, { type: "RECLAIM_STALE" })
    );
