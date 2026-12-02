import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  createInitialLiveDomStreamState,
  liveDomStreamMachine,
  nextDomBackoffMs,
  transitionLiveDomStream,
} from "./live-dom-stream.ts";

describe("liveDomStreamMachine", () => {
  it("computes bounded exponential backoff", () => {
    expect(nextDomBackoffMs(-1)).toBe(1000);
    expect(nextDomBackoffMs(0)).toBe(1000);
    expect(nextDomBackoffMs(1)).toBe(2000);
    expect(nextDomBackoffMs(2)).toBe(4000);
    expect(nextDomBackoffMs(3)).toBe(8000);
    expect(nextDomBackoffMs(4)).toBe(15_000);
    expect(nextDomBackoffMs(10)).toBe(15_000);
  });

  it("initializes actor in connecting state", () => {
    const actor = createActor(liveDomStreamMachine).start();
    expect(actor.getSnapshot().value).toBe("connecting");
    expect(actor.getSnapshot().context.attempt).toBe(0);
    actor.stop();
  });

  it("handles full streaming, reconnect, interruption, backoff, and auth error lifecycle", () => {
    let state = createInitialLiveDomStreamState(false);
    expect(state.phase).toBe("connecting");

    // First frame enters streaming and clears errors
    state = transitionLiveDomStream(state, { type: "FRAME_RECEIVED" });
    expect(state.phase).toBe("streaming");

    // Heartbeat keeps streaming
    state = transitionLiveDomStream(state, { type: "HEARTBEAT_RECEIVED" });
    expect(state.phase).toBe("streaming");

    // Re-connecting while streaming enters reconnecting
    state = transitionLiveDomStream(state, { type: "CONNECT" });
    expect(state.phase).toBe("reconnecting");

    // Stream end reasons
    state = transitionLiveDomStream(state, {
      reason: "upstream_interrupted",
      retryAfterMs: 2500,
      type: "STREAM_END",
    });
    expect(state.phase).toBe("interrupted");
    expect(state.context.retryInMs).toBe(2500);

    state = transitionLiveDomStream(state, {
      reason: "lease_expired",
      retryAfterMs: 250,
      type: "STREAM_END",
    });
    expect(state.phase).toBe("reconnecting");

    state = transitionLiveDomStream(state, {
      reason: "recorded_fallback",
      retryAfterMs: 250,
      type: "STREAM_END",
    });
    expect(state.phase).toBe("streaming");

    // Transport errors escalate exponential backoff
    state = transitionLiveDomStream(state, {
      atMs: 1000,
      message: "network down",
      type: "TRANSPORT_ERROR",
    });
    expect(state.phase).toBe("error");
    expect(state.context.attempt).toBe(1);
    expect(state.context.retryInMs).toBe(1000);
    expect(state.context.errorMessage).toBe("network down");
    expect(state.context.errorAtMs).toBe(1000);

    state = transitionLiveDomStream(state, {
      atMs: 2500,
      message: "still down",
      type: "TRANSPORT_ERROR",
    });
    expect(state.context.attempt).toBe(2);
    expect(state.context.retryInMs).toBe(2000);

    // Symbol reset clears errors and attempt count without dropping phase
    state = transitionLiveDomStream(state, { type: "RESET_SYMBOL" });
    expect(state.context.attempt).toBe(0);
    expect(state.context.errorMessage).toBeNull();
    expect(state.context.errorAtMs).toBeNull();
    expect(state.context.retryInMs).toBeNull();

    // Terminal auth error clears retryInMs
    state = transitionLiveDomStream(state, {
      atMs: 3000,
      message: "401 unauthorized",
      type: "AUTH_ERROR",
    });
    expect(state.phase).toBe("auth_error");
    expect(state.context.retryInMs).toBeNull();
    expect(state.context.errorMessage).toBe("401 unauthorized");

    // Reconnect from auth_error returns to connecting
    state = transitionLiveDomStream(state, { type: "CONNECT" });
    expect(state.phase).toBe("connecting");
  });

  it("handles pause, resume, and hidden-tab transitions cleanly", () => {
    const hiddenStart = createInitialLiveDomStreamState(true);
    expect(hiddenStart.phase).toBe("hidden");

    let state = transitionLiveDomStream(hiddenStart, { type: "TAB_VISIBLE" });
    expect(state.phase).toBe("connecting");

    state = transitionLiveDomStream(state, { type: "TAB_HIDDEN" });
    expect(state.phase).toBe("hidden");

    // Pausing while hidden enters paused and records timestamp
    state = transitionLiveDomStream(state, { atMs: 5000, type: "PAUSE" });
    expect(state.phase).toBe("paused");
    expect(state.context.pausedAtMs).toBe(5000);

    // Resuming while tab is hidden transitions directly to hidden
    state = transitionLiveDomStream(state, { tabHidden: true, type: "RESUME" });
    expect(state.phase).toBe("hidden");
    expect(state.context.pausedAtMs).toBeNull();

    // Pause again, then resume while tab is visible -> connecting
    state = transitionLiveDomStream(state, { atMs: 6000, type: "PAUSE" });
    expect(state.phase).toBe("paused");

    state = transitionLiveDomStream(state, {
      tabHidden: false,
      type: "RESUME",
    });
    expect(state.phase).toBe("connecting");
    expect(state.context.pausedAtMs).toBeNull();
  });
});
