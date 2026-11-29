// What: Explicit XState v5 circuit/cooldown gate machine for upstream HTTP data providers.
// Used by: packages/api/src/server/quantdata-client.ts.
import { setup, transition } from "xstate";

export type ProviderGatePhase = "open" | "auth_cooldown" | "rate_limited";

export interface ProviderGateContext {
  readonly authCooldownUntil: number;
  readonly cooldownUntil: number;
  readonly lastAuthStatus: 401 | 403 | null;
  readonly yieldUntil: number;
}

export type ProviderGateEvent =
  | { readonly type: "CHECK"; readonly nowMs: number }
  | {
      readonly type: "AUTH_FAILED";
      readonly status: 401 | 403;
      readonly nowMs: number;
      readonly cooldownSeconds: number;
    }
  | {
      readonly type: "RATE_LIMITED";
      readonly nowMs: number;
      readonly retryAfterSeconds: number;
    }
  | {
      readonly type: "QUOTA_LOW";
      readonly nowMs: number;
      readonly resetSeconds: number;
    }
  | { readonly type: "SUCCEEDED"; readonly nowMs: number };

export interface ProviderGateState {
  readonly context: ProviderGateContext;
  readonly phase: ProviderGatePhase;
}

export type ProviderGateBlock =
  | Readonly<{
      kind: "auth_failed";
      retryAfterSeconds: number;
      status: 401 | 403;
    }>
  | Readonly<{
      kind: "rate_limited";
      retryAfterSeconds: number;
    }>;

const INITIAL_CONTEXT: ProviderGateContext = Object.freeze({
  authCooldownUntil: 0,
  cooldownUntil: 0,
  lastAuthStatus: null,
  yieldUntil: 0,
});

const hasActiveAuthCooldown = (
  context: ProviderGateContext,
  nowMs: number
): boolean =>
  context.authCooldownUntil > nowMs && context.lastAuthStatus !== null;

const rateLimitUntil = (context: ProviderGateContext): number =>
  Math.max(context.cooldownUntil, context.yieldUntil);

const hasActiveRateLimit = (
  context: ProviderGateContext,
  nowMs: number
): boolean => rateLimitUntil(context) > nowMs;

const nextAuthCooldownUntil = (
  currentUntil: number,
  nowMs: number,
  cooldownSeconds: number
): number =>
  cooldownSeconds > 0
    ? Math.max(currentUntil, nowMs + cooldownSeconds * 1000)
    : currentUntil;

const providerGateSetup = setup({
  types: {} as {
    context: ProviderGateContext;
    events: ProviderGateEvent;
  },
});

const recordAuthWithCooldown = providerGateSetup.assign(
  ({ context, event }) => {
    const auth = event as Extract<ProviderGateEvent, { type: "AUTH_FAILED" }>;
    return {
      ...context,
      authCooldownUntil: nextAuthCooldownUntil(
        context.authCooldownUntil,
        auth.nowMs,
        auth.cooldownSeconds
      ),
      lastAuthStatus: auth.status,
    };
  }
);

const recordAuthStatusOnly = providerGateSetup.assign(({ context, event }) => ({
  ...context,
  lastAuthStatus: (event as Extract<ProviderGateEvent, { type: "AUTH_FAILED" }>)
    .status,
}));

const recordQuotaYield = providerGateSetup.assign(({ context, event }) => {
  const quota = event as Extract<ProviderGateEvent, { type: "QUOTA_LOW" }>;
  return {
    ...context,
    yieldUntil: Math.max(
      context.yieldUntil,
      quota.nowMs + quota.resetSeconds * 1000
    ),
  };
});

const recordRateLimit = providerGateSetup.assign(({ context, event }) => {
  const limited = event as Extract<ProviderGateEvent, { type: "RATE_LIMITED" }>;
  return {
    ...context,
    cooldownUntil: Math.max(
      context.cooldownUntil,
      limited.nowMs + limited.retryAfterSeconds * 1000
    ),
  };
});

const clearAuthCooldown = providerGateSetup.assign(({ context }) => ({
  ...context,
  authCooldownUntil: 0,
  lastAuthStatus: null,
}));
export const providerGateMachine = providerGateSetup.createMachine({
  context: () => ({ ...INITIAL_CONTEXT }),
  id: "vertex-provider-gate",
  initial: "open",
  on: {
    AUTH_FAILED: [
      {
        actions: recordAuthWithCooldown,
        guard: ({ context, event }) =>
          nextAuthCooldownUntil(
            context.authCooldownUntil,
            event.nowMs,
            event.cooldownSeconds
          ) > event.nowMs,
        target: ".auth_cooldown",
      },
      {
        actions: recordAuthStatusOnly,
        guard: ({ context, event }) => hasActiveRateLimit(context, event.nowMs),
        target: ".rate_limited",
      },
      {
        actions: recordAuthStatusOnly,
        target: ".open",
      },
    ],
    CHECK: [
      {
        guard: ({ context, event }) =>
          hasActiveAuthCooldown(context, event.nowMs),
        target: ".auth_cooldown",
      },
      {
        guard: ({ context, event }) => hasActiveRateLimit(context, event.nowMs),
        target: ".rate_limited",
      },
      {
        target: ".open",
      },
    ],
    QUOTA_LOW: [
      {
        actions: recordQuotaYield,
        guard: ({ context, event }) =>
          hasActiveAuthCooldown(context, event.nowMs),
        target: ".auth_cooldown",
      },
      {
        actions: recordQuotaYield,
        guard: ({ context, event }) =>
          Math.max(
            rateLimitUntil(context),
            event.nowMs + event.resetSeconds * 1000
          ) > event.nowMs,
        target: ".rate_limited",
      },
      {
        actions: recordQuotaYield,
        target: ".open",
      },
    ],
    RATE_LIMITED: [
      {
        actions: recordRateLimit,
        guard: ({ context, event }) =>
          hasActiveAuthCooldown(context, event.nowMs),
        target: ".auth_cooldown",
      },
      {
        actions: recordRateLimit,
        guard: ({ context, event }) =>
          Math.max(
            rateLimitUntil(context),
            event.nowMs + event.retryAfterSeconds * 1000
          ) > event.nowMs,
        target: ".rate_limited",
      },
      {
        actions: recordRateLimit,
        target: ".open",
      },
    ],
    SUCCEEDED: [
      {
        actions: clearAuthCooldown,
        guard: ({ context, event }) => hasActiveRateLimit(context, event.nowMs),
        target: ".rate_limited",
      },
      {
        actions: clearAuthCooldown,
        target: ".open",
      },
    ],
  },
  states: {
    auth_cooldown: {},
    open: {},
    rate_limited: {},
  },
});

export const createInitialProviderGateState = (): ProviderGateState => ({
  context: { ...INITIAL_CONTEXT },
  phase: "open",
});

export const transitionProviderGate = (
  state: ProviderGateState,
  event: ProviderGateEvent
): ProviderGateState => {
  const current = providerGateMachine.resolveState({
    context: state.context,
    value: state.phase,
  });
  const [next] = transition(providerGateMachine, current, event);
  return {
    context: next.context,
    phase: String(next.value) as ProviderGatePhase,
  };
};

/** Remaining provider rate-limit / quota-yield cooldown in seconds (0 when open). */
export const providerGateCooldownSeconds = (
  state: ProviderGateState,
  nowMs: number
): number => Math.max(0, (rateLimitUntil(state.context) - nowMs) / 1000);

/**
 * Evaluates the gate at `nowMs` via `CHECK`, returning the active block (if any)
 * and the updated state. Auth cooldown takes precedence over rate-limit cooldown.
 */
export const evaluateProviderGate = (
  state: ProviderGateState,
  nowMs: number
): Readonly<{ block: ProviderGateBlock | null; state: ProviderGateState }> => {
  const next = transitionProviderGate(state, { nowMs, type: "CHECK" });
  if (next.phase === "auth_cooldown" && next.context.lastAuthStatus !== null) {
    return {
      block: {
        kind: "auth_failed",
        retryAfterSeconds: (next.context.authCooldownUntil - nowMs) / 1000,
        status: next.context.lastAuthStatus,
      },
      state: next,
    };
  }
  if (next.phase === "rate_limited") {
    return {
      block: {
        kind: "rate_limited",
        retryAfterSeconds: (rateLimitUntil(next.context) - nowMs) / 1000,
      },
      state: next,
    };
  }
  return { block: null, state: next };
};
