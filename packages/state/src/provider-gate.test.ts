import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  createInitialProviderGateState,
  evaluateProviderGate,
  providerGateCooldownSeconds,
  providerGateMachine,
  transitionProviderGate,
} from "./provider-gate.ts";

describe("providerGateMachine", () => {
  it("starts open in an XState actor", () => {
    const actor = createActor(providerGateMachine).start();
    expect(actor.getSnapshot().value).toBe("open");
    actor.stop();
  });

  it("enforces auth cooldown precedence over rate-limit and quota-yield windows", () => {
    let state = createInitialProviderGateState();
    expect(evaluateProviderGate(state, 1000).block).toBeNull();
    expect(providerGateCooldownSeconds(state, 1000)).toBe(0);

    // Zero-second auth cooldown records status without blocking
    state = transitionProviderGate(state, {
      cooldownSeconds: 0,
      nowMs: 1000,
      status: 401,
      type: "AUTH_FAILED",
    });
    expect(state.phase).toBe("open");
    expect(state.context.lastAuthStatus).toBe(401);

    // Active auth cooldown enters auth_cooldown
    state = transitionProviderGate(state, {
      cooldownSeconds: 60,
      nowMs: 1000,
      status: 403,
      type: "AUTH_FAILED",
    });
    expect(state.phase).toBe("auth_cooldown");

    // Rate limit and quota low during auth_cooldown preserve auth_cooldown precedence
    state = transitionProviderGate(state, {
      nowMs: 2000,
      retryAfterSeconds: 90,
      type: "RATE_LIMITED",
    });
    expect(state.phase).toBe("auth_cooldown");

    state = transitionProviderGate(state, {
      nowMs: 2000,
      resetSeconds: 30,
      type: "QUOTA_LOW",
    });
    expect(state.phase).toBe("auth_cooldown");

    const authCheck = evaluateProviderGate(state, 11_000);
    expect(authCheck.state.phase).toBe("auth_cooldown");
    expect(authCheck.block).toEqual({
      kind: "auth_failed",
      retryAfterSeconds: 50,
      status: 403,
    });
    expect(providerGateCooldownSeconds(authCheck.state, 11_000)).toBe(81);

    // Once auth cooldown expires, active rate limit still blocks
    const rateCheck = evaluateProviderGate(authCheck.state, 62_000);
    expect(rateCheck.state.phase).toBe("rate_limited");
    expect(rateCheck.block).toEqual({
      kind: "rate_limited",
      retryAfterSeconds: 30,
    });

    // Once rate limit expires, gate re-opens
    const openCheck = evaluateProviderGate(rateCheck.state, 92_000);
    expect(openCheck.state.phase).toBe("open");
    expect(openCheck.block).toBeNull();
  });

  it("handles rate-limit, quota-yield, and success recovery transitions", () => {
    let state = createInitialProviderGateState();

    state = transitionProviderGate(state, {
      nowMs: 1000,
      resetSeconds: 20,
      type: "QUOTA_LOW",
    });
    expect(state.phase).toBe("rate_limited");
    expect(providerGateCooldownSeconds(state, 1000)).toBe(20);

    // Success while rate-limited clears auth cooldown but preserves active rate limit
    state = transitionProviderGate(state, { nowMs: 5000, type: "SUCCEEDED" });
    expect(state.phase).toBe("rate_limited");
    expect(state.context.authCooldownUntil).toBe(0);

    // Success after rate-limit expires transitions to open
    state = transitionProviderGate(state, { nowMs: 25_000, type: "SUCCEEDED" });
    expect(state.phase).toBe("open");

    // Rate limit from open
    state = transitionProviderGate(state, {
      nowMs: 30_000,
      retryAfterSeconds: 15,
      type: "RATE_LIMITED",
    });
    expect(state.phase).toBe("rate_limited");
    expect(evaluateProviderGate(state, 35_000).block).toEqual({
      kind: "rate_limited",
      retryAfterSeconds: 10,
    });

    // Zero-duration auth failure during active rate limit stays rate_limited
    state = transitionProviderGate(state, {
      cooldownSeconds: 0,
      nowMs: 35_000,
      status: 401,
      type: "AUTH_FAILED",
    });
    expect(state.phase).toBe("rate_limited");

    // Non-positive rate-limit and quota-low durations after expiry remain open
    state = transitionProviderGate(state, {
      nowMs: 50_000,
      retryAfterSeconds: 0,
      type: "RATE_LIMITED",
    });
    expect(state.phase).toBe("open");

    state = transitionProviderGate(state, {
      nowMs: 50_000,
      resetSeconds: 0,
      type: "QUOTA_LOW",
    });
    expect(state.phase).toBe("open");
  });
});
