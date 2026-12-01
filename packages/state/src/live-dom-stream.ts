// What: Explicit XState v5 connection lifecycle machine for the Live DOM SSE stream.
// Used by: apps/web/src/features/flow/live-dom-view-model.ts,
//          apps/web/src/components/portal/flow-live-dom-panel.tsx.
import { setup, transition } from "xstate";

export type LiveDomConnectionPhase =
  | "connecting"
  | "streaming"
  | "paused"
  | "hidden"
  | "reconnecting"
  | "interrupted"
  | "auth_error"
  | "error";

export type LiveDomStreamEndReason =
  | "lease_expired"
  | "recorded_fallback"
  | "upstream_interrupted";
export interface LiveDomStreamContext {
  readonly attempt: number;
  readonly errorAtMs: number | null;
  readonly errorMessage: string | null;
  readonly pausedAtMs: number | null;
  readonly retryInMs: number | null;
}

export type LiveDomStreamEvent =
  | { readonly type: "PAUSE"; readonly atMs: number }
  | { readonly type: "RESUME"; readonly tabHidden: boolean }
  | { readonly type: "TAB_HIDDEN" }
  | { readonly type: "TAB_VISIBLE" }
  | { readonly type: "CONNECT" }
  | { readonly type: "FRAME_RECEIVED" }
  | { readonly type: "HEARTBEAT_RECEIVED" }
  | {
      readonly type: "STREAM_END";
      readonly reason: LiveDomStreamEndReason;
      readonly retryAfterMs: number;
    }
  | {
      readonly type: "AUTH_ERROR";
      readonly message: string;
      readonly atMs: number;
    }
  | {
      readonly type: "TRANSPORT_ERROR";
      readonly message: string;
      readonly atMs: number;
    }
  | { readonly type: "RESET_SYMBOL" };

export interface LiveDomStreamState {
  readonly context: LiveDomStreamContext;
  readonly phase: LiveDomConnectionPhase;
}

const LIVE_DOM_BACKOFF_BASE_MS = 1000;
const LIVE_DOM_BACKOFF_MAX_MS = 15_000;

/** Exponential reconnect backoff (1 s -> 2 s -> 4 s -> 8 s -> capped at 15 s). */
export const nextDomBackoffMs = (attempt: number): number => {
  const bounded = Math.max(0, Math.min(attempt, 4));
  return Math.min(
    LIVE_DOM_BACKOFF_MAX_MS,
    LIVE_DOM_BACKOFF_BASE_MS * 2 ** bounded
  );
};

const INITIAL_CONTEXT: LiveDomStreamContext = Object.freeze({
  attempt: 0,
  errorAtMs: null,
  errorMessage: null,
  pausedAtMs: null,
  retryInMs: null,
});

const liveDomSetup = setup({
  types: {} as {
    context: LiveDomStreamContext;
    events: LiveDomStreamEvent;
  },
});

const clearErrors = liveDomSetup.assign(({ context }) => ({
  ...context,
  attempt: 0,
  errorAtMs: null,
  errorMessage: null,
  retryInMs: null,
}));

const resetAttempt = liveDomSetup.assign(({ context }) => ({
  ...context,
  attempt: 0,
}));

const recordPause = liveDomSetup.assign(({ context, event }) => ({
  ...context,
  pausedAtMs: (event as Extract<LiveDomStreamEvent, { type: "PAUSE" }>).atMs,
}));

const clearPause = liveDomSetup.assign(({ context }) => ({
  ...context,
  attempt: 0,
  pausedAtMs: null,
}));

const recordAuthError = liveDomSetup.assign(({ context, event }) => {
  const authEvent = event as Extract<
    LiveDomStreamEvent,
    { type: "AUTH_ERROR" }
  >;
  return {
    ...context,
    errorAtMs: authEvent.atMs,
    errorMessage: authEvent.message,
    retryInMs: null,
  };
});

const recordTransportError = liveDomSetup.assign(({ context, event }) => {
  const errEvent = event as Extract<
    LiveDomStreamEvent,
    { type: "TRANSPORT_ERROR" }
  >;
  return {
    ...context,
    attempt: context.attempt + 1,
    errorAtMs: errEvent.atMs,
    errorMessage: errEvent.message,
    retryInMs: nextDomBackoffMs(context.attempt),
  };
});

const recordInterruption = liveDomSetup.assign(({ context, event }) => ({
  ...context,
  retryInMs: (event as Extract<LiveDomStreamEvent, { type: "STREAM_END" }>)
    .retryAfterMs,
}));

const activeStreamOn = {
  AUTH_ERROR: {
    actions: recordAuthError,
    target: "auth_error",
  },
  CONNECT: {
    actions: resetAttempt,
    target: "connecting",
  },
  FRAME_RECEIVED: {
    actions: clearErrors,
    target: "streaming",
  },
  HEARTBEAT_RECEIVED: {
    target: "streaming",
  },
  PAUSE: {
    actions: recordPause,
    target: "paused",
  },
  RESET_SYMBOL: {
    actions: clearErrors,
  },
  STREAM_END: [
    {
      actions: recordInterruption,
      guard: ({
        event,
      }: {
        event: Extract<LiveDomStreamEvent, { type: "STREAM_END" }>;
      }) => event.reason === "upstream_interrupted",
      target: "interrupted",
    },
    {
      guard: ({
        event,
      }: {
        event: Extract<LiveDomStreamEvent, { type: "STREAM_END" }>;
      }) => event.reason === "lease_expired",
      target: "reconnecting",
    },
    {
      target: "streaming",
    },
  ],
  TAB_HIDDEN: {
    target: "hidden",
  },
  TRANSPORT_ERROR: {
    actions: recordTransportError,
    target: "error",
  },
} as const;

export const liveDomStreamMachine = liveDomSetup.createMachine({
  context: () => ({ ...INITIAL_CONTEXT }),
  id: "vertex-live-dom-stream",
  initial: "connecting",
  states: {
    auth_error: {
      on: { ...activeStreamOn },
    },
    connecting: {
      on: { ...activeStreamOn },
    },
    error: {
      on: { ...activeStreamOn },
    },
    hidden: {
      on: {
        PAUSE: activeStreamOn.PAUSE,
        RESET_SYMBOL: activeStreamOn.RESET_SYMBOL,
        TAB_VISIBLE: {
          actions: resetAttempt,
          target: "connecting",
        },
      },
    },
    interrupted: {
      on: { ...activeStreamOn },
    },
    paused: {
      on: {
        RESET_SYMBOL: activeStreamOn.RESET_SYMBOL,
        RESUME: [
          {
            actions: clearPause,
            guard: ({ event }) => event.tabHidden,
            target: "hidden",
          },
          {
            actions: clearPause,
            target: "connecting",
          },
        ],
      },
    },
    reconnecting: {
      on: { ...activeStreamOn },
    },
    streaming: {
      on: {
        ...activeStreamOn,
        CONNECT: {
          actions: resetAttempt,
          target: "reconnecting",
        },
      },
    },
  },
});

export const createInitialLiveDomStreamState = (
  tabHidden = false
): LiveDomStreamState => ({
  context: { ...INITIAL_CONTEXT },
  phase: tabHidden ? "hidden" : "connecting",
});

export const transitionLiveDomStream = (
  state: LiveDomStreamState,
  event: LiveDomStreamEvent
): LiveDomStreamState => {
  const current = liveDomStreamMachine.resolveState({
    context: state.context,
    value: state.phase,
  });
  const [next] = transition(liveDomStreamMachine, current, event);
  return {
    context: next.context,
    phase: String(next.value) as LiveDomConnectionPhase,
  };
};
