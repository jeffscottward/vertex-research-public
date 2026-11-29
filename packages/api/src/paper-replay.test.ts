import { describe, expect, it } from "vitest";

import {
  createInitialReplayPaperState,
  deriveReplaySnapshot,
  evaluateReplayOptionOrder,
  futurePaperExpiryFromDte,
  priceOptionBS,
  priceReplayStructure,
  REPLAY_DEFAULT_CASH,
  replayPaperReducer,
  replayTradesToChartMarkers,
} from "./paper-replay.ts";

const DAY_MS = 86_400_000;
const T0 = Date.UTC(2025, 0, 10, 14, 30, 0);

describe("priceOptionBS and priceReplayStructure", () => {
  it("prices calls, puts, expiry intrinsic, and handles invalid domain inputs", () => {
    expect(priceOptionBS(0, 100, 0.1, 0.25, "C")).toBe(0);
    expect(priceOptionBS(100, -5, 0.1, 0.25, "P")).toBe(0);
    expect(priceOptionBS(110, 100, 0, 0.25, "C")).toBe(10);
    expect(priceOptionBS(90, 100, -0.1, 0.25, "P")).toBe(10);
    expect(priceOptionBS(90, 100, 0, 0.25, "C")).toBe(0);
    // Invalid volatility -> blackScholes returns null -> intrinsic fallback
    expect(priceOptionBS(105, 100, 0.1, -1, "C")).toBe(5);

    const atmCall = priceOptionBS(100, 100, 30 / 365, 0.25, "C");
    const atmPut = priceOptionBS(100, 100, 30 / 365, 0.25, "P");
    expect(atmCall).toBeGreaterThan(2);
    expect(atmPut).toBeGreaterThan(2);

    expect(
      priceReplayStructure({
        structure: "long-call",
        spot: 100,
        strike: 100,
        spreadWidth: 5,
        remainingDte: 30,
        iv: 0.25,
      })
    ).toBe(atmCall);
    expect(
      priceReplayStructure({
        structure: "long-put",
        spot: 100,
        strike: 100,
        spreadWidth: 5,
        remainingDte: 30,
        iv: 0.25,
      })
    ).toBe(atmPut);

    const callSpread = priceReplayStructure({
      structure: "bull-call-debit",
      spot: 100,
      strike: 100,
      spreadWidth: 5,
      remainingDte: 30,
      iv: 0.25,
    });
    expect(callSpread).toBeGreaterThan(0);
    expect(callSpread).toBeLessThan(5);
    expect(
      priceReplayStructure({
        structure: "bull-call-debit",
        spot: 110,
        strike: 100,
        spreadWidth: 5,
        remainingDte: 0,
        iv: 0.25,
      })
    ).toBe(5);

    const putSpread = priceReplayStructure({
      structure: "bear-put-debit",
      spot: 100,
      strike: 100,
      spreadWidth: 5,
      remainingDte: 30,
      iv: 0.25,
    });
    expect(putSpread).toBeGreaterThan(0);
    expect(putSpread).toBeLessThan(5);
    expect(
      priceReplayStructure({
        structure: "bear-put-debit",
        spot: 90,
        strike: 100,
        spreadWidth: 5,
        remainingDte: 0,
        iv: 0.25,
      })
    ).toBe(5);
  });
});

describe("evaluateReplayOptionOrder and replayPaperReducer", () => {
  it("validates cursor, parameters, 2% max-loss gate, 6%/2% caps, and cash", () => {
    const idle = createInitialReplayPaperState("SPY");
    expect(idle.startingCash).toBe(REPLAY_DEFAULT_CASH);
    expect(
      evaluateReplayOptionOrder(idle, {
        structure: "long-call",
        strike: 500,
        spreadWidth: 5,
        dte: 30,
        iv: 0.25,
        quantity: 1,
      }).accepted
    ).toBe(false);

    // Open rejected before sync-bar sets lastError; clear-error clears it
    const rejectedIdle = replayPaperReducer(idle, {
      type: "open",
      request: {
        structure: "long-call",
        strike: 500,
        spreadWidth: 5,
        dte: 30,
        iv: 0.25,
        quantity: 1,
      },
    });
    expect(rejectedIdle.lastError).toContain("Start bar replay");
    const cleared = replayPaperReducer(rejectedIdle, { type: "clear-error" });
    expect(cleared.lastError).toBeNull();
    expect(replayPaperReducer(cleared, { type: "clear-error" })).toBe(cleared);

    // Close before sync-bar is a no-op
    expect(replayPaperReducer(idle, { type: "close", tradeId: "x" })).toBe(
      idle
    );

    const active = replayPaperReducer(idle, {
      type: "sync-bar",
      timestamp: T0,
      spot: 500,
    });
    const bad = evaluateReplayOptionOrder(active, {
      structure: "bear-put-debit",
      strike: 5,
      spreadWidth: 10,
      dte: 0,
      iv: 3,
      quantity: 0,
    });
    expect(bad.accepted).toBe(false);
    expect(bad.reasons.length).toBeGreaterThanOrEqual(4);

    const badSpread = evaluateReplayOptionOrder(active, {
      structure: "bull-call-debit",
      strike: -1,
      spreadWidth: 0,
      dte: 30,
      iv: 0.25,
      quantity: 1,
    });
    expect(badSpread.accepted).toBe(false);
    expect(badSpread.reasons.join(" ")).toContain("Strike must be positive");
    expect(badSpread.reasons.join(" ")).toContain(
      "Spread width must be positive"
    );

    // 2% max-loss violation on $100k ($2,000 cap) -> buying 10 ATM calls exceeds 2%
    const tooLarge = evaluateReplayOptionOrder(active, {
      structure: "long-call",
      strike: 500,
      spreadWidth: 5,
      dte: 30,
      iv: 0.25,
      quantity: 10,
    });
    expect(tooLarge.accepted).toBe(false);
    expect(tooLarge.reasons.join(" ")).toContain("limit is 2%");

    // Zero starting cash triggers non-positive equity and insufficient cash checks
    const zeroEquity = replayPaperReducer(
      createInitialReplayPaperState("SPY", 0),
      { type: "sync-bar", timestamp: T0, spot: 500 }
    );
    const zeroEval = evaluateReplayOptionOrder(zeroEquity, {
      structure: "long-call",
      strike: 500,
      spreadWidth: 5,
      dte: 30,
      iv: 0.25,
      quantity: 1,
    });
    expect(zeroEval.accepted).toBe(false);
    expect(zeroEval.reasons.join(" ")).toContain("not positive");
    expect(zeroEval.reasons.join(" ")).toContain("Insufficient replay cash");
  });

  it("enforces short-dated 2% and LEAPS 6% cumulative per-name caps", () => {
    let state = replayPaperReducer(
      createInitialReplayPaperState("SPY", 100_000),
      {
        type: "sync-bar",
        timestamp: T0,
        spot: 100,
      }
    );
    // Open 1 short-dated call (~$300) and then try another that pushes short-dated > $2,000
    state = replayPaperReducer(state, {
      type: "open",
      request: {
        structure: "long-call",
        strike: 100,
        spreadWidth: 5,
        dte: 30,
        iv: 0.25,
        quantity: 5,
      },
    });
    expect(state.lastError).toBeNull();
    // Second short-dated order (~$1,500) is <= 2% individually, but combined > 2% short-dated cap
    const shortCap = evaluateReplayOptionOrder(state, {
      structure: "long-call",
      strike: 100,
      spreadWidth: 5,
      dte: 30,
      iv: 0.25,
      quantity: 4,
    });
    expect(shortCap.accepted).toBe(false);
    expect(shortCap.reasons.join(" ")).toContain("Short-dated premium cap");

    // LEAPS 6% cumulative cap: open 3 LEAPS trades of ~$1,800 each (~$5,400 total), 4th exceeds $6,000
    let leapsState = replayPaperReducer(
      createInitialReplayPaperState("SPY", 100_000),
      { type: "sync-bar", timestamp: T0, spot: 100 }
    );
    for (let i = 0; i < 4; i++) {
      leapsState = replayPaperReducer(leapsState, {
        type: "open",
        request: {
          structure: "long-call",
          strike: 100,
          spreadWidth: 5,
          dte: 400,
          iv: 0.25,
          quantity: 1,
        },
      });
    }
    const leapsCap = evaluateReplayOptionOrder(leapsState, {
      structure: "long-call",
      strike: 100,
      spreadWidth: 5,
      dte: 400,
      iv: 0.25,
      quantity: 1,
    });
    expect(leapsCap.accepted).toBe(false);
    expect(leapsCap.reasons.join(" ")).toContain("Per-name premium cap");
  });

  it("tracks open, step forward, manual close, auto-expiry, rewind, drawdown, markers, and reset", () => {
    let state = createInitialReplayPaperState("AAPL", 100_000);
    state = replayPaperReducer(state, {
      type: "sync-bar",
      timestamp: T0,
      spot: 100,
    });
    // Open a bullish call and a bearish put spread
    state = replayPaperReducer(state, {
      type: "open",
      request: {
        structure: "long-call",
        strike: 100,
        spreadWidth: 5,
        dte: 10,
        iv: 0.25,
        quantity: 1,
      },
    });
    state = replayPaperReducer(state, {
      type: "open",
      request: {
        structure: "bear-put-debit",
        strike: 100,
        spreadWidth: 5,
        dte: 20,
        iv: 0.25,
        quantity: 1,
      },
    });
    expect(deriveReplaySnapshot(state).openPositions).toHaveLength(2);

    // Step forward 5 days, spot rises to 108 -> call profits, put spread loses
    state = replayPaperReducer(state, {
      type: "sync-bar",
      timestamp: T0 + 5 * DAY_MS,
      spot: 108,
    });
    const midSnap = deriveReplaySnapshot(state);
    expect(midSnap.openPositions[0]?.unrealizedPnl).toBeGreaterThan(0);

    // Closing nonexistent id is a no-op
    expect(replayPaperReducer(state, { type: "close", tradeId: "nope" })).toBe(
      state
    );

    // Manually close the call for a profit
    state = replayPaperReducer(state, { type: "close", tradeId: "replay-1" });
    expect(deriveReplaySnapshot(state).closedTrades).toHaveLength(1);
    expect(deriveReplaySnapshot(state).winRate).toBe(100);

    // Open a bull call debit spread and step forward 25 days (auto-expires put spread & call spread)
    state = replayPaperReducer(state, {
      type: "open",
      request: {
        structure: "bull-call-debit",
        strike: 108,
        spreadWidth: 5,
        dte: 10,
        iv: 0.25,
        quantity: 1,
      },
    });
    state = replayPaperReducer(state, {
      type: "open",
      request: {
        structure: "long-put",
        strike: 108,
        spreadWidth: 5,
        dte: 10,
        iv: 0.25,
        quantity: 1,
      },
    });
    state = replayPaperReducer(state, {
      type: "sync-bar",
      timestamp: T0 + 30 * DAY_MS,
      spot: 107,
    });
    const expiredSnap = deriveReplaySnapshot(state);
    expect(expiredSnap.openPositions).toHaveLength(0);
    expect(expiredSnap.closedTrades).toHaveLength(4);
    expect(expiredSnap.maxDrawdownPct).toBeGreaterThanOrEqual(0);

    const markers = replayTradesToChartMarkers(state);
    expect(markers.length).toBe(8);
    expect(markers.some((m) => m.text.startsWith("Buy Call"))).toBe(true);
    expect(markers.some((m) => m.text.startsWith("Buy Put"))).toBe(true);
    expect(markers.some((m) => m.text.startsWith("Call Spread"))).toBe(true);
    expect(markers.some((m) => m.text.startsWith("Put Spread"))).toBe(true);
    expect(markers.some((m) => m.text.startsWith("Close +"))).toBe(true);
    expect(markers.some((m) => m.text.startsWith("Exp "))).toBe(true);

    // Step backward to T0 + 2 days -> future close and future trades vanish cleanly
    const rewound = replayPaperReducer(state, {
      type: "sync-bar",
      timestamp: T0 + 2 * DAY_MS,
      spot: 101,
    });
    const rewoundSnap = deriveReplaySnapshot(rewound);
    expect(rewoundSnap.openPositions).toHaveLength(2);
    expect(rewoundSnap.closedTrades).toHaveLength(0);
    expect(replayTradesToChartMarkers(rewound)).toHaveLength(2);

    // Snapshot also ignores events after cursorTimestamp and handles orphan close events gracefully
    const synthetic = deriveReplaySnapshot({
      ...rewound,
      cursorTimestamp: null,
      cursorSpot: null,
      events: [
        ...rewound.events,
        {
          kind: "close",
          barTimestamp: T0,
          barClose: 100,
          tradeId: "ghost",
          exitPrice: 1,
          reason: "manual",
        },
      ],
    });
    expect(synthetic.openPositions).toHaveLength(2);
    const futureFiltered = deriveReplaySnapshot({
      ...state,
      cursorTimestamp: T0,
    });
    expect(futureFiltered.openPositions).toHaveLength(2);

    // Reset changes symbol and preserves or overrides startingCash
    const resetKeep = replayPaperReducer(state, {
      type: "reset",
      symbol: "QQQ",
    });
    expect(resetKeep.symbol).toBe("QQQ");
    expect(resetKeep.startingCash).toBe(100_000);
    const resetNew = replayPaperReducer(state, {
      type: "reset",
      symbol: "MSFT",
      startingCash: 50_000,
    });
    expect(resetNew.startingCash).toBe(50_000);
  });

  it("computes future YYYYMMDD expiry relative to today", () => {
    expect(futurePaperExpiryFromDte(30, new Date("2026-11-25T15:00:00Z"))).toBe(
      "20261225"
    );
    expect(futurePaperExpiryFromDte(0, new Date("2026-11-25T15:00:00Z"))).toBe(
      "20261126"
    );
    expect(futurePaperExpiryFromDte(30)).toMatch(/^\d{8}$/);
  });
});
