// What: Explicit XState v5 lifecycle machine for Vertex agent model runs.
// Used by: packages/db/src/server/agent-model-runs.ts.
import { setup, transition } from "xstate";

export const AGENT_MODEL_RUN_LIFECYCLE_STATES = Object.freeze([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const);

export type AgentModelRunLifecycleState =
  (typeof AGENT_MODEL_RUN_LIFECYCLE_STATES)[number];

export const AGENT_MODEL_RUN_TERMINAL_STATES = Object.freeze([
  "succeeded",
  "failed",
  "cancelled",
] as const satisfies readonly AgentModelRunLifecycleState[]);

export type AgentModelRunLifecycleEvent =
  | { readonly type: "KEEP_QUEUED" }
  | { readonly type: "START" }
  | { readonly type: "SUCCEED" }
  | { readonly type: "FAIL" }
  | { readonly type: "CANCEL" };

const EVENT_FOR_TARGET: Readonly<
  Record<AgentModelRunLifecycleState, AgentModelRunLifecycleEvent>
> = Object.freeze({
  cancelled: { type: "CANCEL" },
  failed: { type: "FAIL" },
  queued: { type: "KEEP_QUEUED" },
  running: { type: "START" },
  succeeded: { type: "SUCCEED" },
});

const agentModelRunSetup = setup({
  types: {} as {
    events: AgentModelRunLifecycleEvent;
  },
});

/**
 * Forward-only agent model run lifecycle.
 * Non-terminal runs advance forward (`queued` -> `running` -> terminal) or terminate directly;
 * repeating the current status (including terminal statuses) is an allowed idempotent update.
 */
export const agentModelRunLifecycleMachine = agentModelRunSetup.createMachine({
  id: "vertex-agent-model-run-lifecycle",
  initial: "queued",
  states: {
    cancelled: {
      on: {
        CANCEL: { target: "cancelled" },
      },
    },
    failed: {
      on: {
        FAIL: { target: "failed" },
      },
    },
    queued: {
      on: {
        CANCEL: { target: "cancelled" },
        FAIL: { target: "failed" },
        KEEP_QUEUED: { target: "queued" },
        START: { target: "running" },
        SUCCEED: { target: "succeeded" },
      },
    },
    running: {
      on: {
        CANCEL: { target: "cancelled" },
        FAIL: { target: "failed" },
        START: { target: "running" },
        SUCCEED: { target: "succeeded" },
      },
    },
    succeeded: {
      on: {
        SUCCEED: { target: "succeeded" },
      },
    },
  },
});

export const isTerminalAgentModelRunState = (
  status: AgentModelRunLifecycleState
): boolean =>
  (AGENT_MODEL_RUN_TERMINAL_STATES as readonly string[]).includes(status);

export const canTransitionAgentModelRun = (
  from: AgentModelRunLifecycleState,
  to: AgentModelRunLifecycleState
): boolean => {
  const current = agentModelRunLifecycleMachine.resolveState({ value: from });
  const event = EVENT_FOR_TARGET[to];
  if (!current.can(event)) return false;
  const [next] = transition(agentModelRunLifecycleMachine, current, event);
  return String(next.value) === to;
};

/**
 * Source statuses from which a run may move to `to`.
 * Derived directly from `agentModelRunLifecycleMachine`.
 */
export const agentModelRunSourcesFor = (
  to: AgentModelRunLifecycleState
): AgentModelRunLifecycleState[] =>
  AGENT_MODEL_RUN_LIFECYCLE_STATES.filter((from) =>
    canTransitionAgentModelRun(from, to)
  );

/**
 * True when a model run reached a terminal state and its trailing event append window elapsed.
 */
export const isAgentModelRunClosed = (
  run: Readonly<{
    status: AgentModelRunLifecycleState;
    finishedAt: Date | null;
    updatedAt: Date;
  }>,
  now: Date,
  closeAfterMs: number
): boolean =>
  isTerminalAgentModelRunState(run.status) &&
  now.getTime() - (run.finishedAt ?? run.updatedAt).getTime() > closeAfterMs;
