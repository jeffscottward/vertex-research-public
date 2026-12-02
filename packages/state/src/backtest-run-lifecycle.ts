// What: Explicit XState v5 lifecycle machine for Vertex backtest runs.
// Used by: packages/db/src/server/backtest-runs.ts.
import { setup, transition } from "xstate";

export const BACKTEST_RUN_STATES = Object.freeze([
  "queued",
  "running",
  "succeeded",
  "failed",
] as const);

export type BacktestRunState = (typeof BACKTEST_RUN_STATES)[number];

/** Runs in these states count toward comparison-group reuse; failed runs never do. */
export const BACKTEST_RUN_REUSABLE_STATES = Object.freeze([
  "queued",
  "running",
  "succeeded",
] as const satisfies readonly BacktestRunState[]);

export type BacktestRunLifecycleEvent =
  | { readonly type: "CLAIM" }
  | { readonly type: "COMPLETE" }
  | { readonly type: "FAIL" }
  | { readonly type: "SUPERSEDE" }
  | { readonly type: "EXPIRE_STALE" }
  | { readonly type: "EXPIRE_UNCLAIMED" };

const backtestRunSetup = setup({
  types: {} as {
    events: BacktestRunLifecycleEvent;
  },
});

export const backtestRunLifecycleMachine = backtestRunSetup.createMachine({
  id: "vertex-backtest-run-lifecycle",
  initial: "queued",
  states: {
    failed: {
      type: "final",
    },
    queued: {
      on: {
        CLAIM: { target: "running" },
        EXPIRE_UNCLAIMED: { target: "failed" },
        FAIL: { target: "failed" },
        SUPERSEDE: { target: "failed" },
      },
    },
    running: {
      on: {
        COMPLETE: { target: "succeeded" },
        EXPIRE_STALE: { target: "failed" },
        FAIL: { target: "failed" },
      },
    },
    succeeded: {
      type: "final",
    },
  },
});

/**
 * Evaluates a single backtest run lifecycle event against the XState machine.
 * Returns the next state when the transition is permitted, or null when rejected.
 */
export const transitionBacktestRunState = (
  state: BacktestRunState,
  event: BacktestRunLifecycleEvent
): BacktestRunState | null => {
  const current = backtestRunLifecycleMachine.resolveState({ value: state });
  const [next] = transition(backtestRunLifecycleMachine, current, event);
  const nextState = String(next.value) as BacktestRunState;
  return nextState === state ? null : nextState;
};

/**
 * Returns every source state from which `eventType` transitions to a new state.
 * Derived directly from `backtestRunLifecycleMachine` so SQL `WHERE status IN (...)`
 * guards stay synchronized with the state machine graph.
 */
export const backtestRunSourceStatesFor = (
  eventType: BacktestRunLifecycleEvent["type"]
): readonly BacktestRunState[] =>
  BACKTEST_RUN_STATES.filter(
    (state) => transitionBacktestRunState(state, { type: eventType }) !== null
  );
