import { describe, expect, it } from "vitest";
import {
  AGENT_MODEL_RUN_LIFECYCLE_STATES,
  AGENT_MODEL_RUN_TERMINAL_STATES,
  type AgentModelRunLifecycleState,
  agentModelRunSourcesFor,
  canTransitionAgentModelRun,
  isAgentModelRunClosed,
  isTerminalAgentModelRunState,
} from "./agent-model-run-lifecycle.ts";
import {
  BACKTEST_RUN_REUSABLE_STATES,
  BACKTEST_RUN_STATES,
  type BacktestRunLifecycleEvent,
  type BacktestRunState,
  backtestRunSourceStatesFor,
  transitionBacktestRunState,
} from "./backtest-run-lifecycle.ts";
import {
  createUiStore,
  MAX_UI_STATE_SNAPSHOT_LENGTH,
  parseUiStateSnapshot,
} from "./client.ts";
import {
  CONSENT_STATES,
  DENSITIES,
  FONT_SIZES,
  RADII,
  THEMES,
} from "./index.ts";
import {
  createInitialLiveDomStreamState,
  type LiveDomConnectionPhase,
  type LiveDomStreamEvent,
  nextDomBackoffMs,
  transitionLiveDomStream,
} from "./live-dom-stream.ts";
import {
  createInitialProviderGateState,
  evaluateProviderGate,
  type ProviderGateEvent,
  providerGateCooldownSeconds,
  transitionProviderGate,
} from "./provider-gate.ts";
import { createSetupFlowActor, type SetupFlowEvent } from "./setup-flow.ts";

// Deterministic Park-Miller LCG (zero external dependencies, no bitwise operators).
const createRng = (seed: number) => {
  let state = seed % 2_147_483_647;
  if (state <= 0) state += 2_147_483_646;
  const nextInt = (bound: number): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
  const pick = <T>(items: readonly T[]): T => items[nextInt(items.length)]!;
  return { nextInt, pick };
};

describe("backtestRunLifecycleMachine exhaustive & seeded properties", () => {
  const ALL_EVENTS: readonly BacktestRunLifecycleEvent[] = [
    { type: "CLAIM" },
    { type: "COMPLETE" },
    { type: "FAIL" },
    { type: "SUPERSEDE" },
    { type: "EXPIRE_STALE" },
    { type: "EXPIRE_UNCLAIMED" },
  ];
  const TERMINAL: ReadonlySet<BacktestRunState> = new Set([
    "succeeded",
    "failed",
  ]);
  const RANK: Readonly<Record<BacktestRunState, number>> = {
    failed: 2,
    queued: 0,
    running: 1,
    succeeded: 2,
  };

  it("reaches every declared state from queued and absorbs all events in terminal states", () => {
    const visited = new Set<BacktestRunState>(["queued"]);
    const queue: BacktestRunState[] = ["queued"];
    for (const current of queue) {
      for (const event of ALL_EVENTS) {
        const next = transitionBacktestRunState(current, event);
        if (next === null) continue;
        // Strict forward-only DAG: rank always increases on permitted transitions.
        expect(RANK[next]).toBeGreaterThan(RANK[current]);
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    expect([...visited].sort()).toEqual([...BACKTEST_RUN_STATES].sort());

    for (const terminal of TERMINAL) {
      for (const event of ALL_EVENTS) {
        expect(transitionBacktestRunState(terminal, event)).toBeNull();
      }
    }
    expect(BACKTEST_RUN_REUSABLE_STATES).not.toContain("failed");
  });

  it("keeps SQL source-state guards exact across the full Cartesian transition matrix", () => {
    for (const event of ALL_EVENTS) {
      const sources = backtestRunSourceStatesFor(event.type);
      for (const state of BACKTEST_RUN_STATES) {
        expect(sources.includes(state)).toBe(
          transitionBacktestRunState(state, event) !== null
        );
      }
    }
  });

  it("preserves monotonic rank and terminal absorption across 500 seeded traces", () => {
    const rng = createRng(20_261_209);
    for (let trial = 0; trial < 500; trial += 1) {
      let state: BacktestRunState = "queued";
      for (let step = 0; step < 12; step += 1) {
        const event = rng.pick(ALL_EVENTS);
        const next = transitionBacktestRunState(state, event);
        if (TERMINAL.has(state)) {
          expect(next).toBeNull();
        } else if (next !== null) {
          expect(RANK[next]).toBeGreaterThan(RANK[state]);
          state = next;
        }
      }
    }
  });
});

describe("agentModelRunLifecycleMachine exhaustive & seeded properties", () => {
  const RANK: Readonly<Record<AgentModelRunLifecycleState, number>> = {
    cancelled: 2,
    failed: 2,
    queued: 0,
    running: 1,
    succeeded: 2,
  };

  it("reaches every declared state and enforces forward-only or idempotent transitions", () => {
    const visited = new Set<AgentModelRunLifecycleState>(["queued"]);
    const queue: AgentModelRunLifecycleState[] = ["queued"];
    for (const from of queue) {
      for (const to of AGENT_MODEL_RUN_LIFECYCLE_STATES) {
        if (!canTransitionAgentModelRun(from, to)) continue;
        if (from !== to) {
          expect(RANK[to]).toBeGreaterThan(RANK[from]);
        }
        if (!visited.has(to)) {
          visited.add(to);
          queue.push(to);
        }
      }
    }
    expect([...visited].sort()).toEqual(
      [...AGENT_MODEL_RUN_LIFECYCLE_STATES].sort()
    );

    // Full 25-pair matrix check for source guards and terminal non-crossover.
    for (const from of AGENT_MODEL_RUN_LIFECYCLE_STATES) {
      for (const to of AGENT_MODEL_RUN_LIFECYCLE_STATES) {
        const allowed = canTransitionAgentModelRun(from, to);
        expect(agentModelRunSourcesFor(to).includes(from)).toBe(allowed);
        if (isTerminalAgentModelRunState(from)) {
          expect(allowed).toBe(from === to);
        }
      }
    }
    expect(AGENT_MODEL_RUN_TERMINAL_STATES).toEqual([
      "succeeded",
      "failed",
      "cancelled",
    ]);
  });

  it("satisfies exact boundary monotonicity for isAgentModelRunClosed across 300 seeded runs", () => {
    const rng = createRng(77_001);
    for (let trial = 0; trial < 300; trial += 1) {
      const status = rng.pick(AGENT_MODEL_RUN_LIFECYCLE_STATES);
      const baseMs = 1_700_000_000_000 + rng.nextInt(1_000_000);
      const closeAfterMs = rng.nextInt(60_000);
      const hasFinished = rng.nextInt(2) === 1;
      const finishedAt = hasFinished
        ? new Date(baseMs + rng.nextInt(5000))
        : null;
      const updatedAt = new Date(baseMs);
      const anchorMs = (finishedAt ?? updatedAt).getTime();

      const atBoundary = isAgentModelRunClosed(
        { finishedAt, status, updatedAt },
        new Date(anchorMs + closeAfterMs),
        closeAfterMs
      );
      const afterBoundary = isAgentModelRunClosed(
        { finishedAt, status, updatedAt },
        new Date(anchorMs + closeAfterMs + 1),
        closeAfterMs
      );
      expect(atBoundary).toBe(false);
      expect(afterBoundary).toBe(isTerminalAgentModelRunState(status));
    }
  });
});

describe("setupFlowMachine exhaustive & seeded properties", () => {
  const SAMPLE_EVENTS: readonly SetupFlowEvent[] = [
    { type: "SET_DETAILS_COMPLETE", value: true },
    { type: "SET_DETAILS_COMPLETE", value: false },
    { type: "SET_PREFERENCES_COMPLETE", value: true },
    { type: "SET_PREFERENCES_COMPLETE", value: false },
    { type: "NEXT" },
    { type: "BACK" },
    { type: "SUBMIT" },
    { type: "SUCCEED" },
    { message: "upstream failed", type: "FAIL" },
    { type: "RETRY" },
  ];

  it("reaches all 6 states and never bypasses completion guards across 400 seeded walks", () => {
    const rng = createRng(99_311);
    const seenStates = new Set<string>();

    for (let trial = 0; trial < 400; trial += 1) {
      const actor = createSetupFlowActor();
      actor.start();
      let prevAttempts = 0;

      for (let step = 0; step < 30; step += 1) {
        const before = actor.getSnapshot();
        seenStates.add(String(before.value));
        const event = rng.pick(SAMPLE_EVENTS);
        actor.send(event);
        const after = actor.getSnapshot();
        const afterState = String(after.value);
        seenStates.add(afterState);

        // Guard invariants: never advance without required flags.
        if (afterState === "preferences") {
          expect(after.context.detailsComplete).toBe(true);
        }
        if (afterState === "review" || afterState === "submitting") {
          expect(after.context.detailsComplete).toBe(true);
          expect(after.context.preferencesComplete).toBe(true);
        }
        // Monotonic attempts, incrementing only when entering submitting.
        expect(after.context.submissionAttempts).toBeGreaterThanOrEqual(
          prevAttempts
        );
        if (after.context.submissionAttempts > prevAttempts) {
          expect(afterState).toBe("submitting");
          expect(after.context.error).toBeNull();
        }
        // Final state absorption.
        if (String(before.value) === "success") {
          expect(afterState).toBe("success");
          expect(after.context.submissionAttempts).toBe(prevAttempts);
        }
        prevAttempts = after.context.submissionAttempts;
      }
      actor.stop();
    }

    expect([...seenStates].sort()).toEqual([
      "details",
      "failure",
      "preferences",
      "review",
      "submitting",
      "success",
    ]);
  });
});

describe("liveDomStreamMachine reachability, backoff & seeded properties", () => {
  const ALL_PHASES: readonly LiveDomConnectionPhase[] = [
    "auth_error",
    "connecting",
    "error",
    "hidden",
    "interrupted",
    "paused",
    "reconnecting",
    "streaming",
  ];

  it("keeps exponential backoff bounded in [1000, 15000] and monotonic", () => {
    let previous = 0;
    for (let attempt = -50; attempt <= 50; attempt += 1) {
      const ms = nextDomBackoffMs(attempt);
      expect(ms).toBeGreaterThanOrEqual(1000);
      expect(ms).toBeLessThanOrEqual(15_000);
      if (attempt >= 0) {
        expect(ms).toBeGreaterThanOrEqual(previous);
      }
      if (attempt >= 4) {
        expect(ms).toBe(15_000);
      }
      previous = ms;
    }
  });

  it("reaches all 8 phases and upholds pause/reset/attempt invariants across 500 seeded traces", () => {
    const rng = createRng(41_903);
    const seenPhases = new Set<LiveDomConnectionPhase>();
    const reasons = [
      "lease_expired",
      "recorded_fallback",
      "upstream_interrupted",
    ] as const;

    for (let trial = 0; trial < 500; trial += 1) {
      let state = createInitialLiveDomStreamState(rng.nextInt(2) === 1);
      seenPhases.add(state.phase);
      let nowMs = 10_000;

      for (let step = 0; step < 25; step += 1) {
        nowMs += 100 + rng.nextInt(2000);
        const events: readonly LiveDomStreamEvent[] = [
          { atMs: nowMs, type: "PAUSE" },
          { tabHidden: rng.nextInt(2) === 1, type: "RESUME" },
          { type: "TAB_HIDDEN" },
          { type: "TAB_VISIBLE" },
          { type: "CONNECT" },
          { type: "FRAME_RECEIVED" },
          { type: "HEARTBEAT_RECEIVED" },
          {
            reason: rng.pick(reasons),
            retryAfterMs: rng.nextInt(5000),
            type: "STREAM_END",
          },
          { atMs: nowMs, message: "401 unauthorized", type: "AUTH_ERROR" },
          { atMs: nowMs, message: "socket reset", type: "TRANSPORT_ERROR" },
          { type: "RESET_SYMBOL" },
        ];
        const event = rng.pick(events);
        const before = state;
        state = transitionLiveDomStream(state, event);
        seenPhases.add(state.phase);

        expect(state.context.attempt).toBeGreaterThanOrEqual(0);
        if (event.type === "RESET_SYMBOL") {
          expect(state.context.attempt).toBe(0);
          expect(state.context.errorMessage).toBeNull();
          expect(state.context.retryInMs).toBeNull();
        }
        if (
          before.phase === "paused" &&
          event.type !== "RESUME" &&
          event.type !== "RESET_SYMBOL"
        ) {
          expect(state.phase).toBe("paused");
        }
        if (
          before.phase !== "paused" &&
          before.phase !== "hidden" &&
          event.type === "FRAME_RECEIVED"
        ) {
          expect(state.phase).toBe("streaming");
          expect(state.context.attempt).toBe(0);
          expect(state.context.errorMessage).toBeNull();
          expect(state.context.retryInMs).toBeNull();
        }
        if (
          before.phase !== "paused" &&
          before.phase !== "hidden" &&
          event.type === "TRANSPORT_ERROR"
        ) {
          expect(state.phase).toBe("error");
          expect(state.context.attempt).toBe(before.context.attempt + 1);
          expect(state.context.retryInMs).toBe(
            nextDomBackoffMs(before.context.attempt)
          );
        }
        if (
          before.phase !== "paused" &&
          before.phase !== "hidden" &&
          event.type === "AUTH_ERROR"
        ) {
          expect(state.phase).toBe("auth_error");
          expect(state.context.retryInMs).toBeNull();
        }
      }
    }

    expect([...seenPhases].sort()).toEqual([...ALL_PHASES].sort());
  });
});

describe("providerGateMachine temporal precedence & expiry properties", () => {
  it("preserves auth-over-rate-limit precedence, positive retry windows, and expiry across 500 seeded timelines", () => {
    const rng = createRng(88_219);
    const seenPhases = new Set<string>();

    for (let trial = 0; trial < 500; trial += 1) {
      let state = createInitialProviderGateState();
      let nowMs = 1_700_000_000_000;

      for (let step = 0; step < 20; step += 1) {
        nowMs += rng.nextInt(15_000);
        const events: readonly ProviderGateEvent[] = [
          { nowMs, type: "CHECK" },
          {
            cooldownSeconds: 1 + rng.nextInt(60),
            nowMs,
            status: rng.nextInt(2) === 0 ? 401 : 403,
            type: "AUTH_FAILED",
          },
          {
            nowMs,
            retryAfterSeconds: 1 + rng.nextInt(45),
            type: "RATE_LIMITED",
          },
          {
            nowMs,
            resetSeconds: 1 + rng.nextInt(30),
            type: "QUOTA_LOW",
          },
          { nowMs, type: "SUCCEEDED" },
        ];
        const event = rng.pick(events);
        state = transitionProviderGate(state, event);
        seenPhases.add(state.phase);

        const evaluated = evaluateProviderGate(state, nowMs);
        state = evaluated.state;
        const authActive =
          state.context.authCooldownUntil > nowMs &&
          state.context.lastAuthStatus !== null;
        const rateActive =
          Math.max(state.context.cooldownUntil, state.context.yieldUntil) >
          nowMs;

        if (authActive) {
          expect(evaluated.block?.kind).toBe("auth_failed");
          expect(evaluated.block?.retryAfterSeconds).toBeGreaterThan(0);
          expect(state.phase).toBe("auth_cooldown");
        } else if (rateActive) {
          expect(evaluated.block?.kind).toBe("rate_limited");
          expect(evaluated.block?.retryAfterSeconds).toBeGreaterThan(0);
          expect(state.phase).toBe("rate_limited");
        } else {
          expect(evaluated.block).toBeNull();
          expect(state.phase).toBe("open");
          expect(providerGateCooldownSeconds(state, nowMs)).toBe(0);
        }

        if (event.type === "SUCCEEDED") {
          expect(state.context.authCooldownUntil).toBe(0);
          expect(state.context.lastAuthStatus).toBeNull();
        }
      }

      // Exact-boundary expiry invariant: blocked at maxDeadline - 1, open at exact maxDeadline.
      const maxDeadline = Math.max(
        state.context.authCooldownUntil,
        state.context.cooldownUntil,
        state.context.yieldUntil
      );
      if (maxDeadline > 0) {
        const oneMsBefore = evaluateProviderGate(state, maxDeadline - 1);
        expect(oneMsBefore.block).not.toBeNull();
        expect(oneMsBefore.state.phase).not.toBe("open");
      }
      const atDeadline = evaluateProviderGate(state, maxDeadline);
      expect(atDeadline.block).toBeNull();
      expect(atDeadline.state.phase).toBe("open");
    }

    expect([...seenPhases].sort()).toEqual([
      "auth_cooldown",
      "open",
      "rate_limited",
    ]);
  });
});

describe("createUiStore snapshot round-trip & size-cap properties", () => {
  it("round-trips every seeded preference vector and fails closed on oversized payloads", () => {
    const rng = createRng(55_123);
    const sidebars = ["expanded", "collapsed"] as const;

    for (let trial = 0; trial < 300; trial += 1) {
      const source = createUiStore();
      const theme = rng.pick(THEMES);
      const fontSize = rng.pick(FONT_SIZES);
      const density = rng.pick(DENSITIES);
      const radius = rng.pick(RADII);
      const consent = rng.pick(CONSENT_STATES);
      const sidebar = rng.pick(sidebars);

      const mobileOpen = rng.nextInt(2) === 1;
      source.getState().setTheme(theme);
      source.getState().setFontSize(fontSize);
      source.getState().setDensity(density);
      source.getState().setRadius(radius);
      source.getState().setConsent(consent);
      source.getState().setSidebar(sidebar);
      source.getState().setMobileNavigationOpen(mobileOpen);

      const snapshot = source.getState().dehydrate();
      const encoded = JSON.stringify(snapshot);
      expect(encoded.length).toBeLessThanOrEqual(MAX_UI_STATE_SNAPSHOT_LENGTH);
      const parsed = parseUiStateSnapshot(encoded);
      expect(parsed).toEqual(snapshot);

      const target = createUiStore();
      // hydrate accepts only serialized JSON strings, never raw objects.
      expect(target.getState().hydrate(parsed)).toBe(false);
      expect(target.getState().hydrate(encoded)).toBe(true);
      expect(target.getState().theme).toBe(theme);
      expect(target.getState().fontSize).toBe(fontSize);
      expect(target.getState().density).toBe(density);
      expect(target.getState().radius).toBe(radius);
      expect(target.getState().consent).toBe(consent);
      expect(target.getState().sidebar).toBe(sidebar);
      expect(target.getState().mobileNavigationOpen).toBe(mobileOpen);
    }
    expect(
      parseUiStateSnapshot("x".repeat(MAX_UI_STATE_SNAPSHOT_LENGTH + 1))
    ).toBeNull();
  });
});
