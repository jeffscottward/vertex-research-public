import { describe, expect, it } from "vitest";
import {
  buildIcebergFlowEvents,
  classifyIcebergZone,
  computeCksOfiDelta,
  computeExhaustionProbability,
  conditionalSurvival,
  createLiveDomIcebergTracker,
  EMPTY_LIVE_DOM_ICEBERG_SNAPSHOT,
  readLiveDomOfiAt,
  detectHeatmapIcebergs,
  detectLiveTapeIcebergEvents,
  estimateRemainingHidden,
  evaluateLevelTransition,
  FLOW_ICEBERG_EXHAUSTED_RETAIN_MS,
  FLOW_ICEBERG_MAX_ESTIMATED_REMAINING,
  FLOW_ICEBERG_MAX_EVENTS_PER_RUN,
  FLOW_ICEBERG_PROFILES,
  formatIcebergExhaustionPct,
  type IcebergSnapshotInput,
  type IcebergTapeSecondInput,
  shouldResetIcebergTracker,
  standardNormalLogSurvival,
  survivalRunoutProbability,
  updateLiveDomIcebergTracker,
} from "./flow-iceberg-rules.ts";
import { buildFlowLiveDom } from "./flow-live-dom-rules.ts";
import type { SignedTrade } from "./flow-trade-signing.ts";

const ES = FLOW_ICEBERG_PROFILES.ES;
const NQ = FLOW_ICEBERG_PROFILES.NQ;

const makeLiveDomFrame = (
  overrides: Partial<Parameters<typeof buildFlowLiveDom>[0]> = {}
) =>
  buildFlowLiveDom({
    asks: [
      [6000.25, 40],
      [6000.5, 55],
    ],
    bids: [
      [6000, 12],
      [5999.75, 45],
    ],
    capturedAt: "2026-12-10T15:00:00.000Z",
    contract: "ESZ6",
    depthFeed: {
      error: null,
      lastAt: "2026-12-10T15:00:00.000Z",
      state: "live",
    },
    depthUpdates: 10,
    lastTrade: {
      price: 6000,
      side: "sell",
      size: 5,
      t: "2026-12-10T15:00:00.000Z",
    },
    minTick: 0.25,
    seq: 10,
    since: null,
    source: "live_stream",
    symbol: "ES",
    tapeFeed: {
      error: null,
      lastAt: "2026-12-10T15:00:00.000Z",
      state: "live",
    },
    tapeSeq: 10,
    volumeByPrice: [
      [6000.25, 10, 5, 0, 3],
      [6000, 8, 96, 0, 20],
    ],
    volumeSource: "streamed_tape",
    volumeTotals: null,
    windowSeconds: 900,
    ...overrides,
  });

const makeSnapshot = (
  sec: number,
  bestBid: number | null,
  bidPairs: readonly (readonly [number, number])[],
  bestAsk: number | null,
  askPairs: readonly (readonly [number, number])[],
  contract = "ESZ6"
): IcebergSnapshotInput => ({
  askPrices: askPairs.map(([p]) => p),
  askSizes: askPairs.map(([, s]) => s),
  bestAsk,
  bestBid,
  bidPrices: bidPairs.map(([p]) => p),
  bidSizes: bidPairs.map(([, s]) => s),
  capturedAt: new Date(sec * 1000),
  contract,
});

describe("flow-iceberg-rules survival math invariants", () => {
  it("evaluates standardNormalLogSurvival stably across body and extreme upper tail z > 6", () => {
    expect(standardNormalLogSurvival(0)).toBeCloseTo(Math.log(0.5), 6);
    expect(standardNormalLogSurvival(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(standardNormalLogSurvival(Number.POSITIVE_INFINITY)).toBe(
      Number.NEGATIVE_INFINITY
    );
    expect(standardNormalLogSurvival(Number.NaN)).toBe(0);

    // Continuity at z = 6 boundary between erfc and Mill's ratio asymptotic
    const at6 = standardNormalLogSurvival(6);
    const above6 = standardNormalLogSurvival(6.0001);
    expect(Math.abs(at6 - above6)).toBeLessThan(0.01);

    // Extreme upper tail never underflows to -Infinity or NaN
    const at12 = standardNormalLogSurvival(12);
    const at25 = standardNormalLogSurvival(25);
    expect(Number.isFinite(at12)).toBe(true);
    expect(Number.isFinite(at25)).toBe(true);
    expect(at25).toBeLessThan(at12);
  });

  it("enforces conditional survival bounds, S(f|f)=1, monotonicity in s, and tail stability", () => {
    expect(conditionalSurvival(100, 100, ES.priorMu, ES.priorSigma)).toBe(1);
    expect(conditionalSurvival(80, 100, ES.priorMu, ES.priorSigma)).toBe(1);
    expect(conditionalSurvival(0, 0, ES.priorMu, ES.priorSigma)).toBe(1);
    expect(conditionalSurvival(500, 0, ES.priorMu, ES.priorSigma)).toBeCloseTo(
      0.5,
      4
    );

    // Fail-closed on invalid/non-finite inputs
    expect(conditionalSurvival(100, 50, ES.priorMu, 0)).toBe(0);
    expect(conditionalSurvival(100, 50, ES.priorMu, -1)).toBe(0);
    expect(conditionalSurvival(Number.NaN, 50, ES.priorMu, ES.priorSigma)).toBe(
      0
    );

    // Strictly monotonic non-increasing in s for fixed filled volume
    const f = 120;
    let prev = 1;
    for (const delta of [10, 50, 100, 250, 600, 2000]) {
      const sVal = conditionalSurvival(f + delta, f, ES.priorMu, ES.priorSigma);
      expect(sVal).toBeGreaterThanOrEqual(0);
      expect(sVal).toBeLessThanOrEqual(prev);
      prev = sVal;
    }

    // Extreme tail (z > 6) stays strictly in (0, 1] without cliff or NaN
    const extremeFill = 500_000;
    const tailS = conditionalSurvival(
      extremeFill + 100,
      extremeFill,
      ES.priorMu,
      ES.priorSigma
    );
    expect(Number.isFinite(tailS)).toBe(true);
    expect(tailS).toBeGreaterThan(0.9);
    expect(tailS).toBeLessThanOrEqual(1);
  });

  it("estimates finite non-negative conditional median remaining hidden contracts across body and tail", () => {
    expect(estimateRemainingHidden(0, ES.priorMu, ES.priorSigma)).toBe(500);
    expect(estimateRemainingHidden(-5, ES.priorMu, ES.priorSigma)).toBe(500);
    expect(estimateRemainingHidden(100, ES.priorMu, 0)).toBe(0);
    expect(estimateRemainingHidden(Number.NaN, ES.priorMu, ES.priorSigma)).toBe(
      0
    );

    const remMid = estimateRemainingHidden(100, ES.priorMu, ES.priorSigma);
    expect(remMid).toBeGreaterThan(350);
    expect(remMid).toBeLessThan(700);

    // Tail (z > 6) stays finite and bounded by cap
    const remTail = estimateRemainingHidden(500_000, ES.priorMu, ES.priorSigma);
    expect(Number.isFinite(remTail)).toBe(true);
    expect(remTail).toBeGreaterThan(0);
    expect(remTail).toBeLessThanOrEqual(FLOW_ICEBERG_MAX_ESTIMATED_REMAINING);

    // Overflowing exp(mu + sigma * zMed) clamps safely to cap
    const remHuge = estimateRemainingHidden(10, 800, 1);
    expect(remHuge).toBe(FLOW_ICEBERG_MAX_ESTIMATED_REMAINING);
  });

  it("keeps survivalRunoutProbability monotonic in horizon H and zero for H <= 0", () => {
    expect(survivalRunoutProbability(100, 0, ES.priorMu, ES.priorSigma)).toBe(
      0
    );
    expect(survivalRunoutProbability(100, -10, ES.priorMu, ES.priorSigma)).toBe(
      0
    );
    const p25 = survivalRunoutProbability(100, 25, ES.priorMu, ES.priorSigma);
    const p100 = survivalRunoutProbability(100, 100, ES.priorMu, ES.priorSigma);
    const p500 = survivalRunoutProbability(100, 500, ES.priorMu, ES.priorSigma);
    expect(p25).toBeGreaterThan(0);
    expect(p100).toBeGreaterThan(p25);
    expect(p500).toBeGreaterThan(p100);
    expect(p500).toBeLessThanOrEqual(1);
  });
});

describe("flow-iceberg-rules exhaustion score, zones, CKS OFI, and transitions", () => {
  it("scores exhaustion monotonically in lambda, opposing OFI, and negative refillRate", () => {
    const base = computeExhaustionProbability({
      filledVolume: 150,
      lambdaRate: 10,
      ofi: 0,
      profile: ES,
      refillRate: 0.4,
      side: "bid",
      status: "active",
    });
    const higherLambda = computeExhaustionProbability({
      filledVolume: 150,
      lambdaRate: 40,
      ofi: 0,
      profile: ES,
      refillRate: 0.4,
      side: "bid",
      status: "active",
    });
    const opposingOfiBid = computeExhaustionProbability({
      filledVolume: 150,
      lambdaRate: 10,
      ofi: -150,
      profile: ES,
      refillRate: 0.4,
      side: "bid",
      status: "active",
    });
    const opposingOfiAsk = computeExhaustionProbability({
      filledVolume: 150,
      lambdaRate: 10,
      ofi: 150,
      profile: ES,
      refillRate: 0.4,
      side: "ask",
      status: "active",
    });
    const fasterRefill = computeExhaustionProbability({
      filledVolume: 150,
      lambdaRate: 10,
      ofi: 0,
      profile: ES,
      refillRate: 1.6,
      side: "bid",
      status: "active",
    });

    expect(higherLambda).toBeGreaterThan(base);
    expect(opposingOfiBid).toBeGreaterThan(base);
    expect(opposingOfiAsk).toBeGreaterThan(base);
    expect(fasterRefill).toBeLessThan(base);

    expect(
      computeExhaustionProbability({
        filledVolume: 150,
        lambdaRate: Number.NaN,
        ofi: Number.NaN,
        profile: ES,
        refillRate: Number.NaN,
        side: "bid",
        status: "active",
      })
    ).toBeGreaterThan(0);

    expect(
      computeExhaustionProbability({
        filledVolume: 150,
        lambdaRate: 0,
        ofi: 0,
        profile: ES,
        refillRate: 5,
        side: "bid",
        status: "exhausted",
      })
    ).toBe(1);
  });

  it("classifies exact zone boundaries and clamps formatted percentages inside their zone", () => {
    expect(classifyIcebergZone(0.2499, "active")).toBe("intact");
    expect(classifyIcebergZone(0.25, "active")).toBe("watch");
    expect(classifyIcebergZone(0.5, "active")).toBe("watch");
    expect(classifyIcebergZone(0.5001, "active")).toBe("break_risk");
    expect(classifyIcebergZone(0.1, "exhausted")).toBe("exhausted");

    // 0.2499 rounds to 25% naively, so formatter must clamp to 24% for intact
    expect(formatIcebergExhaustionPct(0.2499, "intact")).toBe(24);
    expect(formatIcebergExhaustionPct(0.25, "watch")).toBe(25);
    expect(formatIcebergExhaustionPct(0.5, "watch")).toBe(50);
    // 0.5001 rounds to 50% naively, so formatter must clamp to 51% for break_risk
    expect(formatIcebergExhaustionPct(0.5001, "break_risk")).toBe(51);
    expect(formatIcebergExhaustionPct(0.99, "exhausted")).toBe(100);
  });

  it("computes all 6 CKS OFI tick-transition branches and returns 0 on non-normal or null quotes", () => {
    const q = (
      bestBidTick: number | null,
      bestBidSize: number,
      bestAskTick: number | null,
      bestAskSize: number,
      bookState:
        | "normal"
        | "locked"
        | "crossed"
        | "one_sided"
        | "empty" = "normal"
    ) => ({ bestAskSize, bestAskTick, bestBidSize, bestBidTick, bookState });

    // Non-normal / null returns 0
    expect(
      computeCksOfiDelta(q(100, 10, 101, 10, "locked"), q(100, 12, 101, 10))
    ).toBe(0);
    expect(
      computeCksOfiDelta(q(100, 10, 101, 10), q(100, 12, 101, 10, "crossed"))
    ).toBe(0);
    expect(computeCksOfiDelta(q(null, 0, 101, 10), q(100, 10, 101, 10))).toBe(
      0
    );

    // Bid up (+nextBid) & Ask up (-prevAsk) => +15 - (-10) = +25
    expect(computeCksOfiDelta(q(100, 10, 101, 10), q(101, 15, 102, 8))).toBe(
      25
    );
    // Bid unchanged (nextBid - prevBid) & Ask unchanged (nextAsk - prevAsk) => +5 - (+3) = +2
    expect(computeCksOfiDelta(q(100, 10, 101, 10), q(100, 15, 101, 13))).toBe(
      2
    );
    // Bid down (-prevBid) & Ask down (+nextAsk) => -10 - (+20) = -30
    expect(computeCksOfiDelta(q(100, 10, 101, 10), q(99, 12, 100, 20))).toBe(
      -30
    );
  });

  it("separates fill-backed replenishment from passive stacking and detects spoof pulls", () => {
    // Spoof pull: 0 fills and resting drops below 25% of prevSize
    expect(evaluateLevelTransition(100, 10, 0, 10)).toEqual({
      kind: "pulled",
      refillsAdded: 0,
      replacedVolume: 0,
    });
    // Minor cancel >= 25% with 0 fills is unchanged
    expect(evaluateLevelTransition(100, 40, 0, 10)).toEqual({
      kind: "unchanged",
      refillsAdded: 0,
      replacedVolume: 0,
    });
    // Pure absorption (no reload): prev 30, fill 20, next 10 -> expected 10, replaced 0
    expect(evaluateLevelTransition(30, 10, 20, 10)).toEqual({
      kind: "absorbed",
      refillsAdded: 0,
      replacedVolume: 0,
    });
    // Passive stacking above prevSize: prev 10, fill 5, next 50 -> replaced capped to deltaFill=5
    expect(evaluateLevelTransition(10, 50, 5, 10)).toEqual({
      kind: "refilled",
      refillsAdded: 1,
      replacedVolume: 5,
    });
    // Heavy multi-reload inside one frame capped at 20 refills
    expect(evaluateLevelTransition(5, 5, 500, 5)).toEqual({
      kind: "refilled",
      refillsAdded: 20,
      replacedVolume: 500,
    });
  });
});

describe("Live DOM streaming iceberg tracker", () => {
  it("resets on parameter changes, invalid timestamps, negative deltas, or gaps > 10s", () => {
    const f0 = makeLiveDomFrame();
    expect(shouldResetIcebergTracker(null, f0)).toBe(true);
    expect(
      shouldResetIcebergTracker(
        f0,
        makeLiveDomFrame({ capturedAt: "2026-12-10T15:00:05.000Z" })
      )
    ).toBe(false);
    expect(
      shouldResetIcebergTracker(
        f0,
        makeLiveDomFrame({ capturedAt: "2026-12-10T15:00:11.000Z" })
      )
    ).toBe(true);
    expect(
      shouldResetIcebergTracker(
        f0,
        makeLiveDomFrame({ capturedAt: "2026-12-10T14:59:59.000Z" })
      )
    ).toBe(true);
    expect(
      shouldResetIcebergTracker(f0, makeLiveDomFrame({ since: 1_700_000_000 }))
    ).toBe(true);
    expect(
      shouldResetIcebergTracker(f0, makeLiveDomFrame({ windowSeconds: 300 }))
    ).toBe(true);
    expect(
      shouldResetIcebergTracker(f0, makeLiveDomFrame({ capturedAt: "invalid" }))
    ).toBe(true);
  });

  it("seeds touch iceberg on frame 1, tracks refills/OFI on frame 2+, drops spoofs, and marks exhausted", () => {
    let state = createLiveDomIcebergTracker();
    // Non-eligible fallback frame returns empty
    const fallback = updateLiveDomIcebergTracker(
      state,
      makeLiveDomFrame({ source: "recorded_fallback" })
    );
    expect(fallback.snapshot.levels).toEqual([]);

    // Frame 1: seed bid iceberg at 6000 (96 tradedSell vs 12 bidSize = 8x >= 3x)
    const r1 = updateLiveDomIcebergTracker(state, makeLiveDomFrame());
    state = r1.state;
    expect(r1.snapshot.flowSampled).toBe(false);
    expect(r1.snapshot.levels).toHaveLength(1);
    const seed = r1.snapshot.levels[0]!;
    expect(seed.side).toBe("bid");
    expect(seed.price).toBe(6000);
    expect(seed.status).toBe("active");
    expect(seed.lambdaRate).toBe(0);

    // Frame 2 (+2s): 36 more sells hit 6000 while bid reloads back to 12; ask also starts absorbing
    const r2 = updateLiveDomIcebergTracker(
      state,
      makeLiveDomFrame({
        asks: [
          [6000.25, 10],
          [6000.5, 55],
        ],
        bids: [
          [6000, 12],
          [5999.75, 45],
        ],
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [
          [6000.25, 50, 5, 0, 12],
          [6000, 8, 132, 0, 30],
        ],
      })
    );
    state = r2.state;
    expect(r2.snapshot.flowSampled).toBe(true);
    const bidAfter = r2.snapshot.levels.find((l) => l.side === "bid")!;
    expect(bidAfter.refillCount).toBeGreaterThanOrEqual(3);
    expect(bidAfter.lambdaRate).toBeGreaterThan(0);
    expect(bidAfter.refillRate).toBeGreaterThan(0);
    const askSeeded = r2.snapshot.levels.find((l) => l.side === "ask")!;
    expect(askSeeded.price).toBe(6000.25);

    // Frame 3 (+4s): ask level pulls to 1 (< 25% of 10) with 0 fills -> spoof dropped;
    // bid level at 6000 runs out and price breaks to 5999.75 -> exhausted!
    const r3 = updateLiveDomIcebergTracker(
      state,
      makeLiveDomFrame({
        asks: [
          [6000.25, 1],
          [6000.5, 55],
        ],
        bids: [
          [5999.75, 45],
          [5999.5, 30],
        ],
        capturedAt: "2026-12-10T15:00:04.000Z",
        volumeByPrice: [
          [6000.25, 50, 5, 0, 12],
          [6000, 8, 132, 0, 30],
        ],
      })
    );
    state = r3.state;
    expect(r3.snapshot.levels.some((l) => l.side === "ask")).toBe(false);
    const bidExhausted = r3.snapshot.levels.find((l) => l.side === "bid")!;
    expect(bidExhausted.status).toBe("exhausted");
    expect(bidExhausted.zone).toBe("exhausted");
    expect(bidExhausted.exhaustionProb).toBe(1);
    expect(bidExhausted.displayedSize).toBe(0);
    expect(r3.snapshot.byTick.get(bidExhausted.tickIndex)?.status).toBe(
      "exhausted"
    );

    // Frame 4 (+6s): exhausted stays retained during 60s window
    const r4 = updateLiveDomIcebergTracker(
      state,
      makeLiveDomFrame({
        asks: [[6000.25, 25]],
        bids: [[5999.75, 45]],
        capturedAt: "2026-12-10T15:00:06.000Z",
        volumeByPrice: [[6000, 8, 132, 0, 30]],
      })
    );
    expect(r4.snapshot.levels.some((l) => l.status === "exhausted")).toBe(true);
  });

  it("handles locked-book single-tick priority tie-breaking and off-ladder exhaustion/expiry", () => {
    // Locked book at 6000 with both bid and ask qualifying on frame 1 -> deterministic byTick pick
    const locked = makeLiveDomFrame({
      asks: [[6000, 10]],
      bids: [[6000, 10]],
      volumeByPrice: [[6000, 120, 60, 0, 25]],
    });
    const r1 = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      locked
    );
    expect(r1.snapshot.levels).toHaveLength(2);
    const chosen = r1.snapshot.byTick.get(Math.round(6000 / 0.25));
    expect(chosen?.side).toBe("ask"); // higher filledVolume (120 vs 60) wins tie-break

    // Step through 7 frames (+9s each = 63s > FLOW_ICEBERG_EXHAUSTED_RETAIN_MS) after off-ladder break
    let st = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      makeLiveDomFrame({ capturedAt: "2026-12-10T15:00:00.000Z" })
    ).state;
    // Price drops far away so tick 24000 is no longer in frame.rows -> marked exhausted off-ladder
    let res = updateLiveDomIcebergTracker(
      st,
      makeLiveDomFrame({
        asks: [[5950.25, 20]],
        bids: [[5950, 20]],
        capturedAt: "2026-12-10T15:00:05.000Z",
        volumeByPrice: [[5950, 5, 5, 0, 2]],
      })
    );
    expect(res.snapshot.levels[0]?.status).toBe("exhausted");
    st = res.state;

    // Advance in 9s increments past FLOW_ICEBERG_EXHAUSTED_RETAIN_MS (60s) -> evicted
    for (let s = 14; s <= 77; s += 9) {
      res = updateLiveDomIcebergTracker(
        st,
        makeLiveDomFrame({
          asks: [[5950.25, 20]],
          bids: [[5950, 20]],
          capturedAt: new Date(
            Date.parse("2026-12-10T15:00:00.000Z") + s * 1000
          ).toISOString(),
          volumeByPrice: [[5950, 5, 5, 0, 2]],
        })
      );
      st = res.state;
    }
    expect(FLOW_ICEBERG_EXHAUSTED_RETAIN_MS).toBe(60_000);
    expect(res.snapshot.levels).toEqual([]);
  });
});

describe("Historical Bookmap iceberg detector & live collector event builder", () => {
  it("returns [] on invalid minTick, < 2 snapshots, empty tape, or single-snapshot newest contract", () => {
    const snap = makeSnapshot(1000, 6000, [[6000, 10]], 6000.25, [
      [6000.25, 10],
    ]);
    const tape: IcebergTapeSecondInput[] = [
      { buy: 0, sec: 1002, sell: 50, vwap: 6000 },
    ];
    expect(
      detectHeatmapIcebergs({
        minTick: 0,
        snapshots: [snap, snap],
        symbol: "ES",
        tapeSeconds: tape,
      })
    ).toEqual([]);
    expect(
      detectHeatmapIcebergs({
        minTick: 0.25,
        snapshots: [snap],
        symbol: "ES",
        tapeSeconds: tape,
      })
    ).toEqual([]);
    expect(
      detectHeatmapIcebergs({
        minTick: 0.25,
        snapshots: [snap, snap],
        symbol: "ES",
        tapeSeconds: [],
      })
    ).toEqual([]);
    // Rollover: only 1 snapshot on new contract ESH7 -> filtered out safely
    const rollSnap = makeSnapshot(
      1005,
      6060,
      [[6060, 10]],
      6060.25,
      [[6060.25, 10]],
      "ESH7"
    );
    expect(
      detectHeatmapIcebergs({
        minTick: 0.25,
        snapshots: [snap, rollSnap],
        symbol: "ES",
        tapeSeconds: tape,
      })
    ).toEqual([]);
  });

  it("detects active reloading bid iceberg, exhausted ask iceberg, ignores midpoint VWAP misattribution, and handles gaps/spoofs", () => {
    const base = 1_765_378_800;
    const snapshots: IcebergSnapshotInput[] = [
      // Old contract snapshot before rollover (must be filtered out, not trigger false exhaustion)
      makeSnapshot(
        base - 10,
        5940,
        [[5940, 10]],
        5940.25,
        [[5940.25, 10]],
        "ESU6"
      ),
      // Active ESZ6 session: bid iceberg at 6000 (clip 10) + ask iceberg at 6000.50 (clip 10)
      makeSnapshot(
        base,
        6000,
        [
          [6000, 10],
          [5999.75, 40],
        ],
        6000.25,
        [
          [6000.25, 25],
          [6000.5, 10],
        ]
      ),
      makeSnapshot(
        base + 5,
        6000,
        [
          [6000, 10],
          [5999.75, 40],
        ],
        6000.25,
        [
          [6000.25, 25],
          [6000.5, 10],
        ]
      ),
      makeSnapshot(
        base + 10,
        6000,
        [
          [6000, 12],
          [5999.75, 40],
        ],
        6000.5,
        [
          [6000.5, 10],
          [6000.75, 30],
        ]
      ),
      makeSnapshot(
        base + 15,
        6000,
        [
          [6000, 10],
          [5999.75, 40],
        ],
        6000.5,
        [
          [6000.5, 10],
          [6000.75, 30],
        ]
      ),
      // Ask at 6000.50 runs out as price breaks up to 6000.75 bid / 6001.00 ask
      makeSnapshot(
        base + 20,
        6000.75,
        [
          [6000.75, 25],
          [6000, 10],
        ],
        6001,
        [[6001, 20]]
      ),
      // Gap > 30s splits episodes cleanly
      makeSnapshot(base + 80, 6000.75, [[6000.75, 25]], 6001, [[6001, 20]]),
    ];

    const tapeSeconds: IcebergTapeSecondInput[] = [
      { buy: 0, sec: base - 2, sell: 15, vwap: 6000 }, // before first snapshot -> skipped
      { buy: 0, sec: base + 2, sell: 25, vwap: 6000 }, // hits bid 6000
      { buy: 0, sec: base + 7, sell: 30, vwap: 6000 }, // hits bid 6000 -> refills
      { buy: 25, sec: base + 12, sell: 0, vwap: 6000.5 }, // hits ask 6000.50
      { buy: 30, sec: base + 14, sell: 0, vwap: 6000.5 }, // hits ask 6000.50 -> refills
      { buy: 0, sec: base + 16, sell: 25, vwap: 6000 }, // hits bid 6000 again
      { buy: 10, sec: base + 19, sell: 0, vwap: 6000.5 }, // final fills on ask before break
      { buy: 50, sec: base + 50, sell: 50, vwap: 6000.75 }, // inside >30s gap -> ignored
    ];

    const detected = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots,
      symbol: "ES",
      tapeSeconds,
    });
    expect(detected.length).toBeGreaterThanOrEqual(2);

    const bid = detected.find((l) => l.side === "bid" && l.price === 6000)!;
    expect(bid.status).toBe("active");
    expect(bid.filledVolume).toBe(80);
    expect(bid.refillCount).toBeGreaterThanOrEqual(3);
    expect(bid.tradedToDisplayedRatio).toBeGreaterThanOrEqual(3);
    expect(bid.detectionMethod).toBe("l2_tape_inferred");
    expect(bid.survivalModel).toBe("lognormal_prior");

    const ask = detected.find((l) => l.side === "ask" && l.price === 6000.5)!;
    expect(ask.status).toBe("exhausted");
    expect(ask.zone).toBe("exhausted");
    expect(ask.exhaustionProb).toBe(1);
    expect(ask.displayedSize).toBe(0);
  });

  it("builds bounded deduplicated live collector flow events with exact direction and length caps", () => {
    const base = 1_765_378_800;
    const snapshots: IcebergSnapshotInput[] = [
      makeSnapshot(
        base + 5,
        21_000,
        [[21_000, 4]],
        21_000.25,
        [[21_000.25, 10]],
        "NQZ6"
      ),
      makeSnapshot(
        base + 10,
        21_000,
        [[21_000, 4]],
        21_000.25,
        [[21_000.25, 10]],
        "NQZ6"
      ),
      makeSnapshot(
        base + 15,
        21_000,
        [[21_000, 4]],
        21_000.25,
        [[21_000.25, 10]],
        "NQZ6"
      ),
    ];
    const signed: SignedTrade[] = [
      {
        ask: 21_000.25,
        bid: 21_000,
        conditions: null,
        method: "quote",
        price: 21_000,
        side: "sell",
        size: 10,
        t: base + 7,
        venue: null,
      },
      {
        ask: 21_000.25,
        bid: 21_000,
        conditions: null,
        method: "quote",
        price: 21_000,
        side: "sell",
        size: 10,
        t: base + 12,
        venue: null,
      },
      {
        ask: 21_000.25,
        bid: 21_000,
        conditions: null,
        method: "none",
        price: 21_000,
        side: "unknown",
        size: 50,
        t: base + 13,
        venue: null,
      },
    ];

    expect(
      detectLiveTapeIcebergEvents({
        contract: "NQZ6",
        end: base + 60,
        minTick: 0.25,
        signed,
        since: base + 30, // excludes snapshots -> < 2 overlapping
        snapshots,
        symbol: "NQ",
      })
    ).toEqual([]);

    const events = detectLiveTapeIcebergEvents({
      contract: "NQZ6",
      end: base + 60,
      minTick: 0.25,
      signed,
      since: base,
      snapshots,
      symbol: "NQ",
    });
    expect(events).toHaveLength(1);
    const ev = events[0]!;
    expect(ev.kind).toBe("iceberg_detected");
    expect(ev.direction).toBe("bullish");
    expect(ev.source).toBe("ibkr");
    expect(ev.key.length).toBeLessThanOrEqual(160);
    expect(ev.detail.length).toBeLessThanOrEqual(200);
    expect(ev.detail).toContain("L2+tape");
    expect(NQ.minFilledContracts).toBe(12);

    // Cap at FLOW_ICEBERG_MAX_EVENTS_PER_RUN (6) and verify exhausted bid -> bearish
    const many = Array.from({ length: 10 }, (_, idx) => ({
      detectionMethod: "l2_tape_inferred" as const,
      displayedSize: idx % 2 === 0 ? 0 : 10,
      estimatedRemaining: idx % 2 === 0 ? 0 : 200,
      exhaustionProb: idx % 2 === 0 ? 1 : 0.2,
      filledVolume: 100 + idx,
      firstSeenAt: "2026-12-10T15:00:00.000Z",
      lambdaRate: 5,
      lastSeenAt: "2026-12-10T15:00:15.000Z",
      medianDisplayedSize: 10,
      ofi: 10,
      price: 6000 + idx * 0.25,
      refillCount: 4,
      refillRate: 0.25,
      side: (idx % 3 === 0 ? "ask" : "bid") as "bid" | "ask",
      status: (idx % 2 === 0 ? "exhausted" : "active") as
        | "active"
        | "exhausted",
      survivalModel: "lognormal_prior" as const,
      tickIndex: 24_000 + idx,
      tradedToDisplayedRatio: 10,
      zone: (idx % 2 === 0 ? "exhausted" : "intact") as "exhausted" | "intact",
    }));
    const cappedEvents = buildIcebergFlowEvents("ES", "  ", many);
    expect(cappedEvents).toHaveLength(FLOW_ICEBERG_MAX_EVENTS_PER_RUN);
    expect(cappedEvents[0]?.kind).toBe("iceberg_exhausted");
    expect(cappedEvents[0]?.direction).toBe("bullish"); // exhausted ask -> bullish
    expect(cappedEvents[2]?.kind).toBe("iceberg_exhausted");
    expect(cappedEvents[2]?.direction).toBe("bearish"); // exhausted bid -> bearish
  });

  it("covers all sorting tie-breakers, one-sided/locked/crossed books, cap bounds, and spoof/drift pruning", () => {
    // 1. Live DOM: one-sided book (bestAskTick === null), distFromTouch > 1, ratio < 3,
    //    sub-threshold active candidate (filtered out in finalizeLiveEntry), absorbed without refill,
    //    nextSize === 0 without breakthrough, and off-ladder non-broken expiry
    const oneSided = makeLiveDomFrame({
      asks: [],
      bids: [
        [6000, 10],
        [5999.75, 10],
        [5999.5, 10], // distFromTouch = 2 -> skipped on seed
      ],
      volumeByPrice: [
        [6000, 0, 20, 0, 5], // < minFilledContracts 30
        [5999.75, 0, 25, 0, 5], // < 30
        [5999.5, 0, 90, 0, 10], // >= 30 but dist = 2
      ],
    });
    let st = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      oneSided
    ).state;
    // Frame 2: ratio < 3 candidate seeded by deltaFill=5 (total 25 < 30 -> filtered out by finalizeLiveEntry)
    // plus a candidate at 5999.75 with prevSize=10, nextSize=5, deltaFill=5 (pure absorbed, 0 refills!)
    const f2 = makeLiveDomFrame({
      asks: [],
      bids: [
        [6000, 50], // 50 shown vs 40 filled -> ratio < 3
        [5999.75, 5], // absorbed 5 without refill
        [5999.5, 10],
      ],
      capturedAt: "2026-12-10T15:00:02.000Z",
      volumeByPrice: [
        [6000, 0, 40, 0, 8],
        [5999.75, 0, 30, 0, 8],
        [5999.5, 0, 125, 0, 15],
      ],
    });
    let r = updateLiveDomIcebergTracker(st, f2);
    st = r.state;
    // 5999.5 has deltaFill=35 / 10 shown -> qualified; 6000 has deltaFill=20 < 30 -> null
    expect(r.snapshot.levels.some((l) => l.price === 5999.5)).toBe(true);
    expect(r.snapshot.levels.some((l) => l.price === 6000)).toBe(false);

    // Frame 3: 5999.5 absorbs 10 and drops to 0 without price breaking through (bestBid stays 6000)
    // -> nextSize === 0 && !brokeThrough branch covered
    const f3 = makeLiveDomFrame({
      asks: [[6000.25, 10]],
      bids: [[6000, 50]],
      capturedAt: "2026-12-10T15:00:04.000Z",
      volumeByPrice: [
        [6000, 0, 40, 0, 8],
        [5999.5, 0, 135, 0, 16],
      ],
    });
    r = updateLiveDomIcebergTracker(st, f3);
    st = r.state;

    // Advance > 60s in 9s steps while price moves up so 5999.5 falls off ladder without breaking -> expires
    for (let s = 13; s <= 76; s += 9) {
      r = updateLiveDomIcebergTracker(
        st,
        makeLiveDomFrame({
          asks: [[6040.25, 10]],
          bids: [[6040, 10]],
          capturedAt: new Date(
            Date.parse("2026-12-10T15:00:00.000Z") + s * 1000
          ).toISOString(),
          volumeByPrice: [[6040, 1, 1, 0, 1]],
        })
      );
      st = r.state;
    }
    expect(r.snapshot.levels).toEqual([]);

    // 2. Live DOM: 65 consecutive frames to cover displayedSamples cap (64) and zero-delta unchanged step
    let capState = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      makeLiveDomFrame({ capturedAt: "2026-12-10T15:00:00.000Z" })
    ).state;
    for (let step = 1; step <= 66; step += 1) {
      const res = updateLiveDomIcebergTracker(
        capState,
        makeLiveDomFrame({
          capturedAt: new Date(
            Date.parse("2026-12-10T15:00:00.000Z") + step * 1000
          ).toISOString(),
          volumeByPrice: [
            [6000.25, 10, 5, 0, 3],
            [6000, 8, 96 + (step % 2 === 0 ? 1 : 0), 0, 20 + step],
          ],
        })
      );
      capState = res.state;
    }
    expect(capState.candidates.get("bid:24000")?.displayedSamples.length).toBe(
      64
    );

    // 3. Locked-book tie-breakers in buildLiveSnapshot (equal status, equal filledVolume, equal prob -> side asc;
    //    and active beats exhausted on same tick; and exhausted vs active)
    const lockedEqual = makeLiveDomFrame({
      asks: [[6000, 10]],
      bids: [[6000, 10]],
      volumeByPrice: [[6000, 90, 90, 0, 20]],
    });
    const rLock = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      lockedEqual
    );
    expect(rLock.snapshot.levels).toHaveLength(2);
    expect(rLock.snapshot.byTick.get(24_000)?.side).toBe("bid");

    // Frame 1 ratio < 3 on touch skipped cleanly
    const lowRatioTouch = makeLiveDomFrame({
      asks: [[6000.25, 50]],
      bids: [[6000, 50]],
      volumeByPrice: [[6000, 0, 60, 0, 10]], // 60/50 = 1.2x < 3x
    });
    expect(
      updateLiveDomIcebergTracker(createLiveDomIcebergTracker(), lowRatioTouch)
        .snapshot.levels
    ).toEqual([]);

    // 4. Live DOM candidate cap (256): pre-fill 256 candidates and verify 257th is ignored
    const fullState = createLiveDomIcebergTracker();
    for (let k = 0; k < 256; k += 1) {
      fullState.candidates.set(`bid:${10_000 + k}`, {
        displayedSamples: [10],
        exhaustedAtMs: null,
        filledHistory: [],
        filledVolume: 10,
        firstSeenMs: Date.parse("2026-12-10T15:00:00.000Z"),
        lastDisplayedSize: 10,
        lastSeenMs: Date.parse("2026-12-10T15:00:00.000Z"),
        price: (10_000 + k) * 0.25,
        refillCount: 0,
        refillHistory: [],
        side: "bid",
        status: "active",
        tickIndex: 10_000 + k,
      });
    }
    const seededFull = {
      ...fullState,
      lastBbo: {
        bestAskSize: 40,
        bestAskTick: 24_001,
        bestBidSize: 12,
        bestBidTick: 24_000,
        bookState: "normal" as const,
      },
      lastFrame: makeLiveDomFrame({
        volumeByPrice: [[6000, 0, 5, 0, 1]],
      }),
      lastFrameMs: Date.parse("2026-12-10T15:00:00.000Z"),
      prevRows: new Map([
        [24_000, { askSize: 0, bidSize: 12, tradedBuy: 0, tradedSell: 5 }],
      ]),
      seededFrameCount: 1,
    };
    const afterCap = updateLiveDomIcebergTracker(
      seededFull,
      makeLiveDomFrame({
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [[6000, 0, 50, 0, 10]],
      })
    );
    expect(afterCap.state.candidates.has("bid:24000")).toBe(false);

    // Active vs exhausted priority on same tick in byTick
    const mixedTickState = createLiveDomIcebergTracker();
    const baseMs = Date.parse("2026-12-10T15:00:00.000Z");
    mixedTickState.candidates.set("ask:24000", {
      displayedSamples: [10],
      exhaustedAtMs: baseMs,
      filledHistory: [],
      filledVolume: 120,
      firstSeenMs: baseMs - 5000,
      lastDisplayedSize: 0,
      lastSeenMs: baseMs,
      price: 6000,
      refillCount: 2,
      refillHistory: [],
      side: "ask",
      status: "exhausted",
      tickIndex: 24_000,
    });
    mixedTickState.candidates.set("bid:24000", {
      displayedSamples: [10],
      exhaustedAtMs: null,
      filledHistory: [],
      filledVolume: 90,
      firstSeenMs: baseMs - 3000,
      lastDisplayedSize: 10,
      lastSeenMs: baseMs,
      price: 6000,
      refillCount: 2,
      refillHistory: [],
      side: "bid",
      status: "active",
      tickIndex: 24_000,
    });
    const afterMix = updateLiveDomIcebergTracker(
      {
        ...mixedTickState,
        lastBbo: {
          bestAskSize: 10,
          bestAskTick: 24_001,
          bestBidSize: 10,
          bestBidTick: 24_000,
          bookState: "normal",
        },
        lastFrame: makeLiveDomFrame({ capturedAt: "2026-12-10T15:00:00.000Z" }),
        lastFrameMs: baseMs,
        prevRows: new Map([
          [24_000, { askSize: 0, bidSize: 10, tradedBuy: 0, tradedSell: 90 }],
        ]),
        seededFrameCount: 1,
      },
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [[6000, 10]],
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [[6000, 0, 95, 0, 21]],
      })
    );
    expect(afterMix.snapshot.byTick.get(24_000)?.status).toBe("active");
    expect(afterMix.snapshot.levels[0]?.status).toBe("active");
    expect(afterMix.snapshot.levels[1]?.status).toBe("exhausted");
  });

  it("covers historical heatmap edge cases: empty/one-sided/locked/crossed snaps, dedupe, spoof pull, drift prune, and collector buy/empty trades", () => {
    const base = 1_765_380_000;
    // Include invalid levels (size 0, tiny price 0.05 -> tick 0), same-second dedupe, empty/one-sided/locked/crossed snapshots,
    // spoof pull, depleted-with-fill-not-broken, drifted weak candidate, and > 64 displayed samples
    const snaps: IcebergSnapshotInput[] = [
      makeSnapshot(base, null, [], null, []), // empty book
      makeSnapshot(
        base,
        6000,
        [
          [0.05, 10],
          [6000, -5],
          [6000, 10],
        ],
        null,
        []
      ), // dedupes same sec, one_sided
      makeSnapshot(base + 2, 6000, [[6000, 10]], 6000, [[6000, 10]]), // locked
      makeSnapshot(base + 4, 6000.25, [[6000.25, 10]], 6000, [[6000, 10]]), // crossed
      makeSnapshot(
        base + 5,
        6000,
        [
          [6000, 10],
          [5999.75, 100],
        ],
        6000.25,
        [[6000.25, 10]]
      ),
      makeSnapshot(
        base + 6,
        6000,
        [
          [6000, 10],
          [5999.75, 100],
        ],
        6000.25,
        [[6000.25, 10]]
      ),
      // Spoof pull on 5999.75 (drops from 100 to 5 with 0 fills) + weak candidate at 6000 + depleted-with-fill on 6000.25 (bestAsk=null so not broken)
      makeSnapshot(
        base + 8,
        6000,
        [
          [6000, 12],
          [5999.75, 5],
        ],
        null,
        []
      ),
      // Price jumps 25 ticks away (> 20) while candidate at 6000 still < minFilled -> pruned!
      makeSnapshot(
        base + 10,
        6010,
        [
          [6010, 10],
          [6000, 12],
        ],
        6010.25,
        [[6010.25, 10]]
      ),
    ];
    const tape: IcebergTapeSecondInput[] = [
      { buy: 0, sec: base + 4, sell: 5, vwap: 0 }, // invalid vwap skipped
      { buy: 20, sec: base + 6, sell: 10, vwap: 6000.25 }, // seeds 6000.25 ask
      { buy: 0, sec: base + 6, sell: 10, vwap: 5999.75 }, // seeds 5999.75 bid
      { buy: 30, sec: base + 7, sell: 5, vwap: 6000.25 }, // fills 6000.25 ask (which then disappears with bestAsk=null -> depleted with fill, not broken)
      { buy: 0, sec: base + 7, sell: 10, vwap: 6000 }, // weak fill on 6000 bid
      { buy: 0, sec: base + 9, sell: 5, vwap: 5995 }, // no matching level within +-1 tick
    ];
    const hist = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: snaps,
      symbol: "ES",
      tapeSeconds: tape,
    });
    // 6000.25 had 50 filled vs 10 shown across 2 snapshots -> completed on depletion with fill!
    expect(hist.some((l) => l.price === 6000.25 && l.side === "ask")).toBe(
      true
    );
    // 5999.75 was pulled (spoof) -> dropped
    expect(hist.some((l) => l.price === 5999.75)).toBe(false);

    // Cover > 64 samples & equal-volume tie-breaking in compareIcebergs (prob, price, side)
    const longSnaps: IcebergSnapshotInput[] = [];
    const longTape: IcebergTapeSecondInput[] = [];
    for (let k = 0; k <= 68; k += 1) {
      longSnaps.push(
        makeSnapshot(
          base + 100 + k * 2,
          6000,
          [
            [6000, 10],
            [5999.75, 10],
          ],
          6000.25,
          [
            [6000.25, 10],
            [6000.5, 10],
          ]
        )
      );
      longTape.push(
        { buy: 0, sec: base + 101 + k * 2, sell: 2, vwap: 6000 },
        { buy: 2, sec: base + 101 + k * 2, sell: 0, vwap: 6000.25 }
      );
    }
    const longRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: longSnaps,
      symbol: "ES",
      tapeSeconds: longTape,
    });
    expect(longRes.length).toBe(2);
    // Same filledVolume (136), different/equal prob -> deterministic sort
    expect(longRes[0]!.filledVolume).toBe(longRes[1]!.filledVolume);

    // Collector live tape: only unknown / invalid trades -> tapeSeconds empty -> []
    expect(
      detectLiveTapeIcebergEvents({
        contract: "ESZ6",
        end: base + 60,
        minTick: 0.25,
        signed: [
          {
            ask: 6000.25,
            bid: 6000,
            conditions: null,
            method: "quote",
            price: -1,
            side: "buy",
            size: 10,
            t: base + 7,
            venue: null,
          },
          {
            ask: 6000.25,
            bid: 6000,
            conditions: null,
            method: "none",
            price: 6000,
            side: "unknown",
            size: 10,
            t: base + 7,
            venue: null,
          },
        ],
        since: base,
        snapshots: snaps.slice(4, 7),
        symbol: "ES",
      })
    ).toEqual([]);

    // Collector live tape with aggressive buy trades hitting ask iceberg
    const askSnaps = [
      makeSnapshot(base + 10, 6000, [[6000, 20]], 6000.25, [[6000.25, 10]]),
      makeSnapshot(base + 15, 6000, [[6000, 20]], 6000.25, [[6000.25, 10]]),
      makeSnapshot(base + 20, 6000, [[6000, 20]], 6000.25, [[6000.25, 10]]),
    ];
    const buyEvents = detectLiveTapeIcebergEvents({
      contract: "ESZ6",
      end: base + 60,
      minTick: 0.25,
      signed: [
        {
          ask: 6000.25,
          bid: 6000,
          conditions: null,
          method: "quote",
          price: 6000.25,
          side: "buy",
          size: 25,
          t: base + 12,
          venue: null,
        },
        {
          ask: 6000.25,
          bid: 6000,
          conditions: null,
          method: "quote",
          price: 6000.25,
          side: "buy",
          size: 25,
          t: base + 17,
          venue: null,
        },
      ],
      since: base,
      snapshots: askSnaps,
      symbol: "ES",
    });
    expect(buyEvents).toHaveLength(1);
    expect(buyEvents[0]?.direction).toBe("bearish"); // active ask iceberg -> bearish
  });

  it("achieves full branch coverage across tie-breakers, empty/crossed book transitions, new-row seeding, and 256 historical cap", () => {
    const base = 1_765_390_000;
    // 1. Live DOM: brand-new row in frame 2 (prevSize === 0) + locked exhausted/active & same-prob different-filled tie-breaks
    const st = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [[6000, 10]],
        capturedAt: "2026-12-10T15:00:00.000Z",
        volumeByPrice: [
          [6000, 0, 10, 0, 2],
          [5999.75, 0, 5, 0, 1],
        ],
      })
    ).state;
    const rNew = updateLiveDomIcebergTracker(
      st,
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [
          [6000, 10],
          [5999.75, 10],
        ],
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [
          [6000, 0, 10, 0, 2],
          [5999.75, 0, 40, 0, 10],
        ],
      })
    );
    expect(rNew.snapshot.levels.some((l) => l.price === 5999.75)).toBe(true);

    const baseMs = Date.parse("2026-12-10T15:00:00.000Z");
    const tieState = createLiveDomIcebergTracker();
    tieState.candidates.set("bid:24000", {
      displayedSamples: [10],
      exhaustedAtMs: baseMs,
      filledHistory: [],
      filledVolume: 80,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 0,
      lastSeenMs: baseMs,
      price: 6000,
      refillCount: 2,
      refillHistory: [],
      side: "bid",
      status: "exhausted",
      tickIndex: 24_000,
    });
    tieState.candidates.set("ask:24000", {
      displayedSamples: [10],
      exhaustedAtMs: baseMs,
      filledHistory: [],
      filledVolume: 140,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 0,
      lastSeenMs: baseMs,
      price: 6000,
      refillCount: 2,
      refillHistory: [],
      side: "ask",
      status: "exhausted",
      tickIndex: 24_000,
    });
    tieState.candidates.set("bid:24001", {
      displayedSamples: [10],
      exhaustedAtMs: null,
      filledHistory: [{ ms: baseMs, volume: 60 }],
      filledVolume: 100,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 10,
      lastSeenMs: baseMs,
      price: 6000.25,
      refillCount: 1,
      refillHistory: [],
      side: "bid",
      status: "active",
      tickIndex: 24_001,
    });
    tieState.candidates.set("ask:24002", {
      displayedSamples: [10],
      exhaustedAtMs: null,
      filledHistory: [{ ms: baseMs, volume: 10 }],
      filledVolume: 100,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 10,
      lastSeenMs: baseMs,
      price: 6000.5,
      refillCount: 5,
      refillHistory: [{ count: 5, ms: baseMs }],
      side: "ask",
      status: "active",
      tickIndex: 24_002,
    });
    tieState.candidates.set("bid:24003", {
      displayedSamples: [10],
      exhaustedAtMs: baseMs,
      filledHistory: [],
      filledVolume: 90,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 0,
      lastSeenMs: baseMs,
      price: 6000.75,
      refillCount: 2,
      refillHistory: [],
      side: "bid",
      status: "exhausted",
      tickIndex: 24_003,
    });
    tieState.candidates.set("ask:24003", {
      displayedSamples: [10],
      exhaustedAtMs: null,
      filledHistory: [],
      filledVolume: 90,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 10,
      lastSeenMs: baseMs,
      price: 6000.75,
      refillCount: 2,
      refillHistory: [],
      side: "ask",
      status: "active",
      tickIndex: 24_003,
    });
    tieState.candidates.set("bid:23999", {
      displayedSamples: [10],
      exhaustedAtMs: null,
      filledHistory: [],
      filledVolume: 90,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 10,
      lastSeenMs: baseMs,
      price: 5999.75,
      refillCount: 2,
      refillHistory: [],
      side: "bid",
      status: "active",
      tickIndex: 23_999,
    });
    tieState.candidates.set("ask:23999", {
      displayedSamples: [10],
      exhaustedAtMs: baseMs,
      filledHistory: [],
      filledVolume: 90,
      firstSeenMs: baseMs - 4000,
      lastDisplayedSize: 0,
      lastSeenMs: baseMs,
      price: 5999.75,
      refillCount: 2,
      refillHistory: [],
      side: "ask",
      status: "exhausted",
      tickIndex: 23_999,
    });
    const rTie = updateLiveDomIcebergTracker(
      {
        ...tieState,
        lastBbo: {
          bestAskSize: 10,
          bestAskTick: 24_002,
          bestBidSize: 10,
          bestBidTick: 24_001,
          bookState: "normal",
        },
        lastFrame: makeLiveDomFrame({ capturedAt: "2026-12-10T15:00:00.000Z" }),
        lastFrameMs: baseMs,
        prevRows: new Map([
          [24_001, { askSize: 0, bidSize: 10, tradedBuy: 0, tradedSell: 100 }],
          [24_002, { askSize: 10, bidSize: 0, tradedBuy: 100, tradedSell: 0 }],
        ]),
        seededFrameCount: 1,
      },
      makeLiveDomFrame({
        asks: [[6000.5, 10]],
        bids: [[6000.25, 10]],
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [
          [6000.25, 0, 100, 0, 20],
          [6000.5, 100, 0, 0, 20],
        ],
      })
    );
    expect(rTie.snapshot.byTick.get(24_000)?.side).toBe("ask");
    expect(rTie.snapshot.byTick.get(24_003)?.status).toBe("active");
    expect(rTie.snapshot.byTick.get(23_999)?.status).toBe("active");
    expect(rTie.snapshot.levels[0]?.status).toBe("active");
    expect(rTie.snapshot.levels[0]!.exhaustionProb).toBeGreaterThan(
      rTie.snapshot.levels[1]!.exhaustionProb
    );

    // 2. Historical heatmap: non-deduped empty book, missing BBO entry in level map, crossed-book vanish (0 fills),
    //    single-snapshot new level (snapshotsPresent=1 -> null), and sub-minFilled 2-snapshot level (-> null)
    const edgeSnaps: IcebergSnapshotInput[] = [
      makeSnapshot(base - 4, null, [], null, []),
      makeSnapshot(base - 2, 6000, [], 6000.25, []),
      makeSnapshot(base, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
      makeSnapshot(base + 2, 6000.5, [[6000.5, 10]], 6000.25, [[6000.25, 10]]),
      makeSnapshot(base + 4, null, [[5999.5, 10]], 6000.25, [[6000.25, 10]]),
    ];
    const edgeTape: IcebergTapeSecondInput[] = [
      { buy: 0, sec: base - 1, sell: 5, vwap: 6000 },
      { buy: 5, sec: base + 1, sell: 0, vwap: 6000.25 },
      { buy: 0, sec: base + 3, sell: 50, vwap: 5999.5 },
    ];
    expect(
      detectHeatmapIcebergs({
        minTick: 0.25,
        snapshots: edgeSnaps,
        symbol: "ES",
        tapeSeconds: edgeTape,
      })
    ).toEqual([]);

    // 3. Historical 256-candidate cap in seedHistoricalSideEpisodes
    const manyBids: [number, number][] = [];
    const manyTape: IcebergTapeSecondInput[] = [];
    for (let k = 0; k < 260; k += 1) {
      const p = 6000 - k * 0.25;
      manyBids.push([p, 10]);
      manyTape.push({ buy: 0, sec: base + 201, sell: 40, vwap: p });
    }
    const capSnaps: IcebergSnapshotInput[] = [
      makeSnapshot(base + 200, 6000, manyBids, 6000.25, [[6000.25, 10]]),
      makeSnapshot(base + 205, 6000, manyBids, 6000.25, [[6000.25, 10]]),
    ];
    const capRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: capSnaps,
      symbol: "ES",
      tapeSeconds: manyTape,
    });
    expect(capRes.length).toBe(20);
  });

  it("regression-tests all 8 fresh-context review findings (10-level scroll-off, breaking-interval fills, deltaFill seeding, contract match, depleted expiry, z2 overflow, bid-first tie-break)", () => {
    const base = 1_765_400_000;

    // F1: A defended level that scrolls past the 10-level visible edge without a break stays
    // tracked, then counts as exhausted when price returns through it (pre-fix code dropped it).
    const bidLevelsAt = (top: number): [number, number][] =>
      Array.from({ length: 10 }, (_, i) => [top - i * 0.25, 10]);
    const askLevelsAt = (bot: number): [number, number][] =>
      Array.from({ length: 10 }, (_, i) => [bot + i * 0.25, 10]);
    const bookAt = (sec: number, bid: number, reversed = false) =>
      makeSnapshot(
        sec,
        bid,
        reversed ? [...bidLevelsAt(bid)].reverse() : bidLevelsAt(bid),
        bid + 0.25,
        reversed
          ? [...askLevelsAt(bid + 0.25)].reverse()
          : askLevelsAt(bid + 0.25)
      );
    const defendedBidTape: IcebergTapeSecondInput[] = [
      { buy: 0, sec: base + 2, sell: 60, vwap: 6000 },
      { buy: 0, sec: base + 7, sell: 60, vwap: 6000 },
    ];
    const bidReturnRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: [
        bookAt(base, 6000),
        bookAt(base + 5, 6000, true),
        bookAt(base + 10, 6000),
        bookAt(base + 15, 6002.75), // 11-tick rally: bid 6000 is below the visible edge 6000.50
        bookAt(base + 20, 5999.75), // price returns through 6000 -> broken
      ],
      symbol: "ES",
      tapeSeconds: defendedBidTape,
    });
    expect(bidReturnRes).toHaveLength(1);
    expect(bidReturnRes[0]).toMatchObject({
      displayedSize: 0,
      filledVolume: 120,
      price: 6000,
      side: "bid",
      status: "exhausted",
    });

    const askReturnRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: [
        bookAt(base, 6000),
        bookAt(base + 5, 6000),
        bookAt(base + 10, 6000),
        bookAt(base + 15, 5997.25), // 11-tick drop: ask 6000.25 is above the visible edge 5999.75
        bookAt(base + 20, 6000.5), // price returns through 6000.25 -> broken
      ],
      symbol: "ES",
      tapeSeconds: [
        { buy: 60, sec: base + 2, sell: 0, vwap: 6000.25 },
        { buy: 60, sec: base + 7, sell: 0, vwap: 6000.25 },
      ],
    });
    expect(askReturnRes).toHaveLength(1);
    expect(askReturnRes[0]).toMatchObject({
      displayedSize: 0,
      filledVolume: 120,
      price: 6000.25,
      side: "ask",
      status: "exhausted",
    });

    // A qualified scrolled-off level that drifts > 20 ticks away is completed with its last
    // state; one seen more than 60 s ago is completed too. A weak one is dropped.
    const farDriftRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: [
        bookAt(base, 6000),
        bookAt(base + 5, 6000),
        bookAt(base + 10, 6000),
        bookAt(base + 15, 6002.75),
        bookAt(base + 20, 6006.5), // 26 ticks above the level
      ],
      symbol: "ES",
      tapeSeconds: defendedBidTape,
    });
    expect(farDriftRes).toHaveLength(1);
    expect(farDriftRes[0]).toMatchObject({
      displayedSize: 10,
      filledVolume: 120,
      price: 6000,
      status: "active",
    });
    // After more than 60 s off the ladder the episode is completed; when the level shows
    // again it starts a new episode instead of merging stale history into it.
    const staleSnaps = [
      bookAt(base, 6000),
      bookAt(base + 5, 6000),
      bookAt(base + 10, 6000),
      ...Array.from({ length: 15 }, (_, i) =>
        bookAt(base + 15 + i * 5, 6002.75)
      ),
      bookAt(base + 90, 6000),
      bookAt(base + 95, 6000),
    ];
    const staleRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: staleSnaps,
      symbol: "ES",
      tapeSeconds: [
        ...defendedBidTape,
        { buy: 0, sec: base + 12, sell: 5, vwap: 6000 }, // fill in the interval where 6000 scrolls off
        { buy: 0, sec: base + 92, sell: 40, vwap: 6000 },
      ],
    });
    expect(staleRes).toHaveLength(2);
    expect(staleRes.map((l) => [l.price, l.filledVolume, l.status])).toEqual([
      [6000, 125, "active"],
      [6000, 40, "active"],
    ]);
    // A level that drifts more than 20 ticks off the ladder is completed at once, even when
    // price returns within 60 s: new fills start a second episode at the same price.
    const driftReturnRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: [
        bookAt(base, 6000),
        bookAt(base + 5, 6000),
        bookAt(base + 10, 6000),
        bookAt(base + 15, 6006.25), // 25 ticks above the level
        bookAt(base + 20, 6000),
        bookAt(base + 25, 6000),
      ],
      symbol: "ES",
      tapeSeconds: [
        ...defendedBidTape,
        { buy: 0, sec: base + 22, sell: 40, vwap: 6000 },
      ],
    });
    expect(
      driftReturnRes.map((l) => [l.price, l.filledVolume, l.status])
    ).toEqual([
      [6000, 120, "active"],
      [6000, 40, "active"],
    ]);
    expect(
      detectHeatmapIcebergs({
        minTick: 0.25,
        snapshots: [
          bookAt(base, 6000),
          bookAt(base + 5, 6000),
          bookAt(base + 10, 6000),
          bookAt(base + 15, 6002.75),
          bookAt(base + 20, 6006.5),
        ],
        symbol: "ES",
        tapeSeconds: [{ buy: 0, sec: base + 7, sell: 5, vwap: 6000 }],
      })
    ).toEqual([]);

    // Round-2 regression: a trend longer than the 256-candidate cap must not stop detection.
    // Each step defends one bid that later scrolls away; then a defended ask holds at the touch.
    const trendSteps = 270;
    const trendSnaps: IcebergSnapshotInput[] = [];
    const trendTape: IcebergTapeSecondInput[] = [];
    for (let k = 0; k < trendSteps; k += 1) {
      const bid = 6000 + Math.min(k, 262) * 0.25;
      trendSnaps.push(bookAt(base + k * 5, bid));
      if (k < 262) {
        trendTape.push({ buy: 0, sec: base + k * 5 + 2, sell: 40, vwap: bid });
      } else if (k < trendSteps - 1) {
        trendTape.push({
          buy: 200,
          sec: base + k * 5 + 2,
          sell: 0,
          vwap: bid + 0.25,
        });
      }
    }
    const trendRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: trendSnaps,
      symbol: "ES",
      tapeSeconds: trendTape,
    });
    expect(trendRes[0]).toMatchObject({
      price: 6000 + 262 * 0.25 + 0.25,
      side: "ask",
      status: "active",
    });
    expect(trendRes[0]?.filledVolume).toBeGreaterThanOrEqual(1200);

    // F2: Breaking-interval fills counted when bestBid drops or bestAsk rises during (prevSec, sec]
    const breakBidSnaps: IcebergSnapshotInput[] = [
      makeSnapshot(base, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
      makeSnapshot(base + 5, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
      makeSnapshot(base + 10, 5999.5, [[5999.5, 10]], 5999.75, [[5999.75, 10]]),
    ];
    const breakBidTape: IcebergTapeSecondInput[] = [
      { buy: 0, sec: base + 2, sell: 20, vwap: 6000 },
      { buy: 0, sec: base + 7, sell: 30, vwap: 6000 }, // breaking-interval fill: 20 + 30 = 50 >= 30
    ];
    const breakBidRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: breakBidSnaps,
      symbol: "ES",
      tapeSeconds: breakBidTape,
    });
    expect(breakBidRes).toHaveLength(1);
    expect(breakBidRes[0]).toMatchObject({
      displayedSize: 0,
      filledVolume: 50,
      price: 6000,
      side: "bid",
      status: "exhausted",
    });

    // F2 mirror: ask broken upward counts the breaking-interval buys (refBestAsk uses min).
    const breakAskRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: [
        makeSnapshot(base, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
        makeSnapshot(base + 5, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
        makeSnapshot(base + 10, 6000.5, [[6000.5, 10]], 6000.75, [
          [6000.75, 10],
        ]),
      ],
      symbol: "ES",
      tapeSeconds: [
        { buy: 20, sec: base + 2, sell: 0, vwap: 6000.25 },
        { buy: 30, sec: base + 7, sell: 0, vwap: 6000.25 },
      ],
    });
    expect(breakAskRes).toHaveLength(1);
    expect(breakAskRes[0]).toMatchObject({
      displayedSize: 0,
      filledVolume: 50,
      price: 6000.25,
      side: "ask",
      status: "exhausted",
    });

    // F6: closeDepletedEpisode with !brokeThrough && deltaFill > 0 sets displayedSize to 0
    const depletedAskSnaps: IcebergSnapshotInput[] = [
      makeSnapshot(base, 6000, [[6000, 10]], 6000.25, [
        [6000.25, 10],
        [6000.5, 10],
      ]),
      makeSnapshot(base + 5, 6000, [[6000, 10]], 6000.25, [
        [6000.25, 10],
        [6000.5, 10],
      ]),
      makeSnapshot(base + 10, 6000, [[6000, 10]], 6000.25, [[6000.5, 10]]),
    ];
    const depletedAskTape: IcebergTapeSecondInput[] = [
      { buy: 40, sec: base + 2, sell: 0, vwap: 6000.25 },
      { buy: 10, sec: base + 7, sell: 0, vwap: 6000.25 },
    ];
    const depletedAskRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: depletedAskSnaps,
      symbol: "ES",
      tapeSeconds: depletedAskTape,
    });
    expect(depletedAskRes[0]).toMatchObject({
      displayedSize: 0,
      filledVolume: 50,
      price: 6000.25,
      side: "ask",
      status: "active",
    });

    // F3 & F5: Live DOM frame-2+ 1-contract fill does NOT resurrect phantom iceberg; breaking-frame deltaFill counts; depleted non-broken expires on-ladder after 60s
    const domF1 = makeLiveDomFrame({
      asks: [[6000.25, 10]],
      bids: [
        [6000, 10],
        [5999.5, 10],
      ],
      capturedAt: "2026-12-10T15:00:00.000Z",
      volumeByPrice: [
        [6000, 0, 25, 0, 5],
        [5999.5, 0, 500, 0, 50],
      ],
    });
    let liveSt = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      domF1
    ).state;
    // 1-contract fill at 5999.5 (which had 500 historical prints) must NOT emit a 501-contract phantom iceberg
    const domF2 = makeLiveDomFrame({
      asks: [[6000.25, 10]],
      bids: [
        [6000, 10],
        [5999.5, 9],
      ],
      capturedAt: "2026-12-10T15:00:02.000Z",
      volumeByPrice: [
        [6000, 0, 50, 0, 10], // deltaFill = 25
        [5999.5, 0, 501, 0, 51], // deltaFill = 1
      ],
    });
    const liveRes = updateLiveDomIcebergTracker(liveSt, domF2);
    liveSt = liveRes.state;
    expect(liveRes.snapshot.levels.some((l) => l.price === 5999.5)).toBe(false);

    // Breaking frame adds deltaFill (25 + 20 = 45 >= 30) and marks 6000 exhausted
    const domF3Break = makeLiveDomFrame({
      asks: [[5999.75, 10]],
      bids: [[5999.5, 10]],
      capturedAt: "2026-12-10T15:00:04.000Z",
      volumeByPrice: [
        [6000, 0, 70, 0, 14], // +20 on break
        [5999.5, 0, 501, 0, 51],
      ],
    });
    const breakLive = updateLiveDomIcebergTracker(liveSt, domF3Break);
    expect(breakLive.snapshot.levels[0]).toMatchObject({
      displayedSize: 0,
      filledVolume: 45,
      price: 6000,
      status: "exhausted",
    });

    // Depleted non-broken level staying on ladder expires after 60s instead of staying active forever
    let depSt = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [[6000, 10]],
        capturedAt: "2026-12-10T15:00:00.000Z",
        volumeByPrice: [[6000, 0, 40, 0, 8]],
      })
    ).state;
    depSt = updateLiveDomIcebergTracker(
      depSt,
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [[5999.75, 10]], // 6000 drops to 0 without breaking (bestBid=5999.75 breaks bid 6000; keep bestBid=6000.25 via locked/higher)
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [[6000, 0, 50, 0, 10]],
      })
    ).state;
    // Test on-ladder non-broken depletion: bid at 5999.75 with bestBid at 6000
    let onLadderSt = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [
          [6000, 10],
          [5999.75, 10],
        ],
        capturedAt: "2026-12-10T15:00:00.000Z",
        volumeByPrice: [[5999.75, 0, 40, 0, 8]],
      })
    ).state;
    onLadderSt = updateLiveDomIcebergTracker(
      onLadderSt,
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [[6000, 10]], // 5999.75 absorbed to 0 with deltaFill=10, bestBid stays 6000 (not broken)
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [[5999.75, 0, 50, 0, 10]],
      })
    ).state;
    expect(onLadderSt.candidates.get("bid:23999")?.lastDisplayedSize).toBe(0);
    let depRes = updateLiveDomIcebergTracker(
      onLadderSt,
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [[6000, 10]],
        capturedAt: "2026-12-10T15:00:10.000Z",
        volumeByPrice: [[5999.75, 0, 50, 0, 10]],
      })
    );
    // Still retained at 10s, then expires past 60s while tick 23999 stays on ladder
    expect(depRes.state.candidates.has("bid:23999")).toBe(true);
    for (let s = 18; s <= 72; s += 9) {
      depRes = updateLiveDomIcebergTracker(
        depRes.state,
        makeLiveDomFrame({
          asks: [[6000.25, 10]],
          bids: [[6000, 10]],
          capturedAt: new Date(
            Date.parse("2026-12-10T15:00:00.000Z") + s * 1000
          ).toISOString(),
          volumeByPrice: [[5999.75, 0, 50, 0, 10]],
        })
      );
    }
    expect(depRes.state.candidates.has("bid:23999")).toBe(false);

    // F4: detectLiveTapeIcebergEvents ignores snapshots from a mismatched rollover contract
    const mismatchSnaps = [
      makeSnapshot(
        base + 10,
        6000,
        [[6000, 10]],
        6000.25,
        [[6000.25, 10]],
        "ESZ6"
      ),
      makeSnapshot(
        base + 20,
        6000,
        [[6000, 10]],
        6000.25,
        [[6000.25, 10]],
        "ESZ6"
      ),
    ];
    const mismatchEvents = detectLiveTapeIcebergEvents({
      contract: "ESM7",
      end: base + 60,
      minTick: 0.25,
      signed: [
        {
          ask: 6000.25,
          bid: 6000,
          conditions: null,
          method: "quote",
          price: 6000,
          side: "sell",
          size: 40,
          t: base + 12,
          venue: null,
        },
      ],
      since: base,
      snapshots: mismatchSnaps,
      symbol: "ES",
    });
    expect(mismatchEvents).toEqual([]);
    const matchInput = {
      contract: "ESZ6",
      end: base + 60,
      minTick: 0.25,
      signed: [
        {
          ask: 6000.25,
          bid: 6000,
          conditions: null,
          method: "quote" as const,
          price: 6000,
          side: "sell" as const,
          size: 40,
          t: base + 12,
          venue: null,
        },
      ],
      since: base,
      snapshots: mismatchSnaps,
      symbol: "ES" as const,
    };
    expect(detectLiveTapeIcebergEvents(matchInput)).toHaveLength(1);
    // A local symbol over 20 characters falls back to the root symbol on both sides, the same
    // rule as the collector's snapshotContractName, so tape and snapshots still match.
    const longEvents = detectLiveTapeIcebergEvents({
      ...matchInput,
      contract: "ES-VERY-LONG-LOCAL-SYMBOL",
      snapshots: mismatchSnaps.map((snap) => ({ ...snap, contract: "ES" })),
    });
    expect(longEvents).toHaveLength(1);
    expect(longEvents[0]?.key).toContain(":ES:bid:");

    // A one-sided snapshot (no best bid) keeps a shown level: touch distance is unknown.
    const oneSidedRes = detectHeatmapIcebergs({
      minTick: 0.25,
      snapshots: [
        makeSnapshot(base, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
        makeSnapshot(base + 5, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
        makeSnapshot(base + 10, null, [[6000, 10]], 6000.25, [[6000.25, 10]]),
      ],
      symbol: "ES",
      tapeSeconds: [{ buy: 0, sec: base + 2, sell: 40, vwap: 6000 }],
    });
    expect(oneSidedRes[0]).toMatchObject({ price: 6000, status: "active" });

    // F7: conditionalSurvival returns 0 (never NaN) when z^2 overflows
    expect(conditionalSurvival(1000, 100, 0, 1e-200)).toBe(0);

    // F8: equal locked-book tie-break prefers bid over ask per design.md §4.4(1)
    const eqState = createLiveDomIcebergTracker();
    const t0 = Date.parse("2026-12-10T15:00:00.000Z");
    eqState.candidates.set("ask:24000", {
      displayedSamples: [10],
      exhaustedAtMs: t0,
      filledHistory: [],
      filledVolume: 100,
      firstSeenMs: t0 - 4000,
      lastDisplayedSize: 0,
      lastSeenMs: t0,
      price: 6000,
      refillCount: 2,
      refillHistory: [],
      side: "ask",
      status: "exhausted",
      tickIndex: 24_000,
    });
    eqState.candidates.set("bid:24000", {
      displayedSamples: [10],
      exhaustedAtMs: t0,
      filledHistory: [],
      filledVolume: 100,
      firstSeenMs: t0 - 4000,
      lastDisplayedSize: 0,
      lastSeenMs: t0,
      price: 6000,
      refillCount: 2,
      refillHistory: [],
      side: "bid",
      status: "exhausted",
      tickIndex: 24_000,
    });
    const eqRes = updateLiveDomIcebergTracker(
      {
        ...eqState,
        lastBbo: {
          bestAskSize: 10,
          bestAskTick: 24_002,
          bestBidSize: 10,
          bestBidTick: 24_001,
          bookState: "normal",
        },
        lastFrame: makeLiveDomFrame({ capturedAt: "2026-12-10T15:00:00.000Z" }),
        lastFrameMs: t0,
        prevRows: new Map(),
        seededFrameCount: 1,
      },
      makeLiveDomFrame({
        asks: [[6000.5, 10]],
        bids: [[6000.25, 10]],
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [],
      })
    );
    expect(eqRes.snapshot.byTick.get(24_000)?.side).toBe("bid");
    const nullContractEvents = detectLiveTapeIcebergEvents({
      contract: "   ",
      end: base + 60,
      minTick: 0.25,
      signed: [],
      since: base,
      snapshots: [
        {
          ...makeSnapshot(base + 10, 6000, [[6000, 10]], 6000.25, [
            [6000.25, 10],
          ]),
          contract: "  ",
        },
        {
          ...makeSnapshot(base + 20, 6000, [[6000, 10]], 6000.25, [
            [6000.25, 10],
          ]),
          contract: "  ",
        },
      ],
      symbol: "ES",
    });
    expect(nullContractEvents).toEqual([]);
  });

  it("regression-tests the exact-head review findings (per-side tape ticks, break-second keys, rolling-window shrink, missing last BBO)", () => {
    const base = 1_765_400_000;
    // Major: sells into the bid and larger buys at the ask in the same second keep their own
    // ticks, so both icebergs are found (a per-second VWAP lost the bid sells).
    const sameSecondEvents = detectLiveTapeIcebergEvents({
      contract: "ESZ6",
      end: base + 60,
      minTick: 0.25,
      signed: (
        [
          ["sell", 6000, 50],
          ["buy", 6000.25, 200],
        ] as const
      ).map(([side, price, size]) => ({
        ask: 6000.25,
        bid: 6000,
        conditions: null,
        method: "quote" as const,
        price,
        side,
        size,
        t: base + 12,
        venue: null,
      })),
      since: base,
      snapshots: [
        makeSnapshot(base + 10, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
        makeSnapshot(base + 20, 6000, [[6000, 10]], 6000.25, [[6000.25, 10]]),
      ],
      symbol: "ES",
    });
    expect(
      sameSecondEvents.map((e) => [e.kind, e.price, e.size]).sort()
    ).toEqual([
      ["iceberg_detected", 6000, 50],
      ["iceberg_detected", 6000.25, 200],
    ]);

    // Minor: an exhausted level is keyed by the bucket of its break second (lastSeenAt), so
    // runs with different window starts write one row; a detection keeps its first-seen bucket.
    const level = {
      detectionMethod: "l2_tape_inferred" as const,
      displayedSize: 0,
      estimatedRemaining: 0,
      exhaustionProb: 1,
      filledVolume: 120,
      firstSeenAt: "2026-12-10T14:59:50.000Z",
      lambdaRate: 5,
      lastSeenAt: "2026-12-10T15:00:20.000Z",
      medianDisplayedSize: 10,
      ofi: 0,
      price: 6000,
      refillCount: 4,
      refillRate: 0.1,
      side: "bid" as const,
      status: "exhausted" as const,
      survivalModel: "lognormal_prior" as const,
      tickIndex: 24_000,
      tradedToDisplayedRatio: 12,
      zone: "exhausted" as const,
    };
    const breakBucket =
      Math.floor(Date.parse(level.lastSeenAt) / 300_000) * 300;
    const firstBucket =
      Math.floor(Date.parse(level.firstSeenAt) / 300_000) * 300;
    expect(breakBucket).not.toBe(firstBucket);
    const [exhaustedEvent] = buildIcebergFlowEvents("ES", "ESZ6", [level]);
    expect(exhaustedEvent?.key.endsWith(`:${breakBucket}`)).toBe(true);
    const [detectedEvent] = buildIcebergFlowEvents("ES", "ESZ6", [
      { ...level, status: "active", zone: "intact" },
    ]);
    expect(detectedEvent?.key.endsWith(`:${firstBucket}`)).toBe(true);

    // Minor: when the rolling traded window shrinks, a size drop is not called a pull.
    const seedFrame = makeLiveDomFrame({
      asks: [[6000.25, 10]],
      bids: [[6000, 40]],
      capturedAt: "2026-12-10T15:00:00.000Z",
      volumeByPrice: [[6000, 0, 200, 0, 20]],
    });
    const seeded = updateLiveDomIcebergTracker(
      createLiveDomIcebergTracker(),
      seedFrame
    ).state;
    expect(seeded.candidates.has("bid:24000")).toBe(true);
    const dropFrame = (sell: number) =>
      makeLiveDomFrame({
        asks: [[6000.25, 10]],
        bids: [[6000, 5]],
        capturedAt: "2026-12-10T15:00:02.000Z",
        volumeByPrice: [[6000, 0, sell, 0, 20]],
      });
    expect(
      updateLiveDomIcebergTracker(seeded, dropFrame(150)).state.candidates.has(
        "bid:24000"
      )
    ).toBe(true);
    expect(
      updateLiveDomIcebergTracker(seeded, dropFrame(200)).state.candidates.has(
        "bid:24000"
      )
    ).toBe(false);

    // Nit: a state with a last frame but no last BBO re-seeds instead of using a cast.
    const reseeded = updateLiveDomIcebergTracker(
      { ...seeded, lastBbo: null },
      dropFrame(200)
    );
    expect(reseeded.state.seededFrameCount).toBe(1);
  });
});

describe("Live DOM OFI window coverage", () => {
  const at = (seconds: number) =>
    new Date(
      Date.parse("2026-12-10T15:00:00.000Z") + seconds * 1000
    ).toISOString();
  const frameAt = (
    seconds: number,
    over: Parameters<typeof makeLiveDomFrame>[0] = {},
    depthSeconds = seconds
  ) =>
    makeLiveDomFrame({
      capturedAt: at(seconds),
      depthFeed: { error: null, lastAt: at(depthSeconds), state: "live" },
      ...over,
    });
  const run = (
    frames: readonly ReturnType<typeof makeLiveDomFrame>[]
  ): ReturnType<typeof updateLiveDomIcebergTracker>["snapshot"] => {
    let state = createLiveDomIcebergTracker();
    let snapshot = EMPTY_LIVE_DOM_ICEBERG_SNAPSHOT;
    for (const frame of frames) {
      const step = updateLiveDomIcebergTracker(state, frame);
      state = step.state;
      snapshot = step.snapshot;
    }
    return snapshot;
  };
  const oneSided = (seconds: number) => frameAt(seconds, { bids: [] });

  it("grows with each frame, stops at 10 s, and is empty after a restart", () => {
    const frames = [0, 0.5, 4, 9.5, 10, 14].map((seconds) => frameAt(seconds));
    const covered = frames.map(
      (_, index) => run(frames.slice(0, index + 1)).ofiWindow.coveredSeconds
    );
    expect(covered).toEqual([0, 0.5, 4, 9.5, 10, 10]);
    expect(run(frames).ofiWindow.unknownSteps).toBe(0);
    expect(
      run([...frames, makeLiveDomFrame({ asks: [], bids: [] })]).ofiWindow
    ).toEqual({ coveredSeconds: 0, unknownSteps: 0 });
  });

  it("counts steps that touch a one-sided or locked book until they leave the window", () => {
    const normal = (seconds: number) => frameAt(seconds);
    expect(run([normal(0), oneSided(1)]).ofiWindow.unknownSteps).toBe(1);
    expect(
      run([normal(0), oneSided(1), normal(2)]).ofiWindow.unknownSteps
    ).toBe(2);
    expect(
      run([
        normal(0),
        frameAt(1, { bids: [[6000.25, 5]] }),
        normal(2),
        normal(3),
      ]).ofiWindow.unknownSteps
    ).toBe(2);
    expect(
      run([normal(0), oneSided(1), normal(2), normal(8), normal(12.5)])
        .ofiWindow
    ).toEqual({ coveredSeconds: 10, unknownSteps: 0 });
  });

  it("counts a step as unknown when a normal frame has no best-price row", () => {
    const cut = (seconds: number, side: "isBestAsk" | "isBestBid") => {
      const frame = frameAt(seconds);
      return { ...frame, rows: frame.rows.filter((row) => !row[side]) };
    };
    const first = frameAt(0);
    expect(run([first, cut(1, "isBestBid")]).ofiWindow.unknownSteps).toBe(1);
    expect(run([first, cut(1, "isBestAsk")]).ofiWindow.unknownSteps).toBe(1);
  });

  it("does not call the change after a stalled book a 10 s change", () => {
    // Trades keep the frames coming while the depth feed sends nothing for 40 s.
    const stalled = Array.from({ length: 21 }, (_, index) =>
      frameAt(index * 2, {}, 0)
    );
    const recovered = frameAt(42, { bids: [[6000, 500]] });
    expect(run([...stalled.slice(0, 6)]).ofiWindow.unknownSteps).toBe(0);
    expect(run([...stalled, recovered]).ofiWindow.unknownSteps).toBeGreaterThan(
      0
    );
    const later = [44, 48, 53].map((seconds) => frameAt(seconds));
    expect(run([...stalled, recovered, ...later]).ofiWindow).toEqual({
      coveredSeconds: 10,
      unknownSteps: 0,
    });
    expect(
      run([
        frameAt(0),
        makeLiveDomFrame({
          capturedAt: at(1),
          depthFeed: { error: null, lastAt: null, state: "live" },
        }),
      ]).ofiWindow.unknownSteps
    ).toBe(1);
  });

  it("lets old changes leave the OFI while only heartbeats arrive", () => {
    const base = Date.parse(at(0));
    let state = createLiveDomIcebergTracker();
    expect(readLiveDomOfiAt(state, base)).toEqual({
      ofi10s: 0,
      ofiWindow: { coveredSeconds: 0, unknownSteps: 0 },
    });
    for (const frame of [
      frameAt(0),
      frameAt(4, { bids: [[6000, 112]] }),
      frameAt(6, { bids: [[6000, 100]] }),
    ]) {
      state = updateLiveDomIcebergTracker(state, frame).state;
    }
    const ofiAt = (seconds: number) =>
      readLiveDomOfiAt(state, base + seconds * 1000);
    // Bid 12 -> 112 at 4 s, 112 -> 100 at 6 s.
    expect(ofiAt(8)).toEqual({
      ofi10s: 88,
      ofiWindow: { coveredSeconds: 8, unknownSteps: 0 },
    });
    expect(ofiAt(13.9).ofi10s).toBe(88);
    expect(ofiAt(14)).toEqual({
      ofi10s: -12,
      ofiWindow: { coveredSeconds: 10, unknownSteps: 0 },
    });
    expect(ofiAt(16).ofi10s).toBe(0);
  });
});
