import { describe, expect, it } from "vitest";

import type { FlowLiveDom } from "../contracts/flow.ts";
import {
  buildFlowLiveDom,
  type LiveDomBookLevelInput,
} from "./flow-live-dom-rules.ts";
import {
  buildLiveDomReadings,
  type LiveDomReadingsInput,
  readBookIndicators,
} from "./flow-microstructure-rules.ts";

const TICK = 0.25;
const AS_OF = "2026-12-27T15:00:00.000Z";
const AS_OF_MS = Date.parse(AS_OF);

const known = (
  bids: readonly LiveDomBookLevelInput[],
  asks: readonly LiveDomBookLevelInput[],
  minTick = TICK
) => {
  const result = readBookIndicators({ asks, bids, minTick });
  if (result.state !== "known") throw new Error(result.reason);
  return result;
};

describe("readBookIndicators", () => {
  it("matches hand-calculated VAMP and pressure gradient", () => {
    // VAMP = (100 × 10 + 100.25 × 30) / 40 = 100.1875, 0.25 ticks above the mid 100.125.
    // Bids 30/1 + 20/2 = 40, asks 10/1 + 40/2 = 30: (40 − 30) / 70.
    const result = known(
      [
        [100, 30],
        [99.75, 20],
      ],
      [
        [100.25, 10],
        [100.5, 40],
      ]
    );
    expect(result.vamp).toBeCloseTo(100.1875, 6);
    expect(result.vampOffsetTicks).toBeCloseTo(0.25, 9);
    expect(result.pressureGradient).toBeCloseTo(1 / 7, 9);
    expect(result.reachTicks).toBe(2);
  });

  it("weights near prices more than far prices", () => {
    // Equal weights give (320 − 220) / 540 = +0.19; 1/d weights turn the sign.
    const bids: LiveDomBookLevelInput[] = [20, 30, 60, 90, 120].map(
      (size, index) => [100 - index * TICK, size]
    );
    const asks: LiveDomBookLevelInput[] = [70, 60, 40, 30, 20].map(
      (size, index) => [100.25 + index * TICK, size]
    );
    expect(known(bids, asks).pressureGradient).toBeCloseTo(-0.1031, 4);
  });

  it("cuts both sides at the shorter reach and counts empty prices as distance", () => {
    const asks: LiveDomBookLevelInput[] = [
      [100.25, 10],
      [100.75, 30],
    ];
    const withinReach: LiveDomBookLevelInput[] = [
      [100, 10],
      [99.5, 30],
    ];
    const wider: LiveDomBookLevelInput[] = [...withinReach, [98, 5000]];
    expect(known(withinReach, asks)).toEqual(known(wider, asks));
    expect(known(wider, asks).reachTicks).toBe(3);
    expect(known(wider, asks).pressureGradient).toBe(0);
    expect(known(withinReach, [[100.25, 10]]).reachTicks).toBe(1);
  });

  it("changes sign when the sides are swapped and stays between -1 and +1", () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed;
    };
    for (let round = 0; round < 200; round += 1) {
      const side = () =>
        Array.from(
          { length: 1 + (next() % 10) },
          () => [next() % 15, 1 + (next() % 500)] as const
        );
      const below = side();
      const above = side();
      const book = (
        low: typeof below,
        high: typeof above
      ): [LiveDomBookLevelInput[], LiveDomBookLevelInput[]] => [
        low.map(([offset, size]) => [100 - offset * TICK, size]),
        high.map(([offset, size]) => [100.25 + offset * TICK, size]),
      ];
      const forward = known(...book(below, above));
      const mirrored = known(...book(above, below));
      expect(mirrored.pressureGradient).toBeCloseTo(
        -forward.pressureGradient,
        9
      );
      expect(Math.abs(forward.pressureGradient)).toBeLessThanOrEqual(1);
      expect(forward.reachTicks).toBe(mirrored.reachTicks);
    }
  });

  it("keeps the price exact for a tick smaller than 0.000001", () => {
    // CME yen future: tick 0.0000005; equal sizes put VAMP on the mid.
    const result = known([[0.006_450_5, 10]], [[0.006_451, 10]], 0.000_000_5);
    expect(result.vamp).toBeCloseTo(0.006_450_75, 10);
  });

  it("finds the step of the shown prices when the tick is not the quote step", () => {
    const book = (prices: readonly number[], offset: number) =>
      prices.map((price, index) => [price, offset + index] as const);
    const read = (minTick: number, step?: "shown_prices") =>
      readBookIndicators({
        asks: book([10.04, 10.06, 10.1], 5),
        bids: book([10.02, 9.98], 9),
        minTick,
        ...(step === undefined ? {} : { step }),
      });
    expect(read(0.0001, "shown_prices")).toMatchObject({
      reachTicks: 3,
      state: "known",
    });
    const shown = read(0.0001, "shown_prices");
    const coarse = read(0.02);
    if (shown.state !== "known" || coarse.state !== "known") {
      throw new Error("expected two readable books");
    }
    expect(shown.stepSize).toBeCloseTo(0.02, 9);
    expect(shown.pressureGradient).toBeCloseTo(coarse.pressureGradient, 9);
    expect(shown.vampOffsetTicks).toBeCloseTo(coarse.vampOffsetTicks, 9);
    // One price on each side has no distance to divide; the spread is not a step.
    expect(
      readBookIndicators({
        asks: [[11.01, 5]],
        bids: [[10, 5]],
        minTick: 0.0001,
        step: "shown_prices",
      })
    ).toMatchObject({ pressureGradient: 0, reachTicks: 1, stepSize: 0.0001 });
  });

  it("adds sizes at one price and drops levels without a positive price and size", () => {
    const clean = known([[100, 30]], [[100.25, 10]]);
    expect(
      known(
        [
          [100, 10],
          [100, 20],
          [100.25, 0],
          [101, Number.NaN],
        ],
        [
          [100.25, 10],
          [100, -5],
          [-1, 50],
        ]
      )
    ).toEqual(clean);
  });

  it("reads a locked book and refuses empty, one-sided, crossed and tickless books", () => {
    expect(known([[100, 5]], [[100, 15]])).toMatchObject({
      pressureGradient: -0.5,
      vamp: 100,
      vampOffsetTicks: 0,
    });
    const bid: LiveDomBookLevelInput[] = [[100, 5]];
    const ask: LiveDomBookLevelInput[] = [[100.25, 5]];
    const cases = [
      [[], [], TICK, "book_empty"],
      [bid, [], TICK, "book_one_sided"],
      [[], ask, TICK, "book_one_sided"],
      [[[100.5, 5]], ask, TICK, "book_crossed"],
      [bid, ask, null, "tick_missing"],
      [bid, ask, 0, "tick_missing"],
      [bid, ask, Number.NaN, "tick_missing"],
      [[], [], null, "tick_missing"],
    ] as const;
    for (const [bids, asks, minTick, reason] of cases) {
      expect(readBookIndicators({ asks, bids, minTick })).toEqual({
        reason,
        state: "no_value",
      });
    }
  });
});

type FrameInput = Parameters<typeof buildFlowLiveDom>[0];

const frameOf = (over: Partial<FrameInput> = {}): FlowLiveDom =>
  buildFlowLiveDom({
    asks: [
      [100.25, 10],
      [100.5, 40],
    ],
    bids: [
      [100, 30],
      [99.75, 20],
    ],
    capturedAt: AS_OF,
    contract: "ESH7",
    depthFeed: { error: null, lastAt: AS_OF, state: "live" },
    depthUpdates: 10,
    lastTrade: null,
    minTick: TICK,
    seq: 20,
    since: null,
    source: "live_stream",
    symbol: "ES",
    tapeFeed: { error: null, lastAt: AS_OF, state: "live" },
    tapeSeq: 100,
    volumeByPrice: [
      [100, 5, 25, 3, 10],
      [100.25, 40, 8, 0, 12],
    ],
    volumeSource: "streamed_tape",
    volumeTotals: null,
    windowSeconds: 900,
    ...over,
  });

const read = (
  over: Partial<FrameInput> = {},
  input: Partial<LiveDomReadingsInput> = {}
) =>
  buildLiveDomReadings({
    asOfMs: AS_OF_MS,
    frame: frameOf(over),
    ofi: {
      ofi10s: -34,
      ofiWindow: { coveredSeconds: 10, unknownSteps: 0 },
    },
    streamLive: true,
    ...input,
  });

const reasons = (readings: ReturnType<typeof read>) => ({
  cvd: readings.cvd.state === "no_value" ? readings.cvd.reason : null,
  gradient:
    readings.pressureGradient.state === "no_value"
      ? readings.pressureGradient.reason
      : null,
  ofi: readings.ofi.state === "no_value" ? readings.ofi.reason : null,
  vamp: readings.vamp.state === "no_value" ? readings.vamp.reason : null,
});

const all = (reason: string) => ({
  cvd: reason,
  gradient: reason,
  ofi: reason,
  vamp: reason,
});
const book = (reason: string) => ({ ...all(reason), cvd: null });

describe("buildLiveDomReadings", () => {
  it("returns every reading of a live two-sided book and never a cancel-to-fill number", () => {
    const readings = read();
    expect(readings.cvd).toEqual({
      bought: 45,
      sold: 33,
      state: "known",
      unsigned: 3,
      value: 12,
    });
    expect(readings.ofi).toEqual({ state: "known", value: -34 });
    expect(readings.vamp).toMatchObject({ state: "known", value: 100.1875 });
    expect(readings.pressureGradient).toMatchObject({
      reachTicks: 2,
      state: "known",
    });
    expect(readings.cancelToFill).toEqual({
      reason: "no_order_events",
      state: "no_data",
    });
  });

  it("names the reason when the stream, the book or the depth feed is not usable", () => {
    expect(reasons(read({}, { streamLive: false }))).toEqual(
      all("stream_not_live")
    );
    expect(reasons(read({ source: "recorded_fallback" }))).toEqual(
      all("recorded_book")
    );
    expect(reasons(read({ source: "empty" }))).toEqual(all("recorded_book"));
    expect(
      reasons(
        read({ depthFeed: { error: null, lastAt: AS_OF, state: "starting" } })
      )
    ).toEqual(book("depth_not_live"));
    expect(
      reasons(read({ depthFeed: { error: null, lastAt: null, state: "live" } }))
    ).toEqual(book("book_stale"));
    expect(reasons(read({}, { asOfMs: Number.NaN }))).toEqual(
      book("book_stale")
    );
    expect(reasons(read({ bids: [] }))).toEqual(book("book_one_sided"));
    expect(reasons(read({ asks: [], bids: [] }))).toEqual(book("book_empty"));
    expect(reasons(read({ bids: [[100.5, 9]] }))).toEqual(book("book_crossed"));
  });

  it("calls the book stale after 10 s without an update, not at 10 s", () => {
    expect(reasons(read({}, { asOfMs: AS_OF_MS + 10_000 })).vamp).toBeNull();
    expect(reasons(read({}, { asOfMs: AS_OF_MS + 10_001 }))).toEqual(
      book("book_stale")
    );
  });

  it("keeps CVD and OFI unknown without live trades and keeps the book readings", () => {
    const noTape = {
      cvd: "tape_not_live",
      gradient: null,
      ofi: "tape_not_live",
      vamp: null,
    };
    expect(
      reasons(read({ tapeFeed: { error: null, lastAt: AS_OF, state: "down" } }))
    ).toEqual(noTape);
    expect(reasons(read({ volumeSource: "large_trades_only" }))).toEqual(
      noTape
    );
  });

  it("shows a true zero CVD, but not one that comes from a limit", () => {
    const quiet = { volumeByPrice: [], volumeSource: "none" as const };
    expect(read(quiet).cvd).toEqual({
      bought: 0,
      sold: 0,
      state: "known",
      unsigned: 0,
      value: 0,
    });
    expect(reasons(read(quiet)).ofi).toBe("no_trades");
    // Trades without any known side give no difference between buys and sells.
    expect(reasons(read({ volumeByPrice: [[100, 0, 0, 40, 4]] })).cvd).toBe(
      "trades_unsigned"
    );
    expect(read({ volumeByPrice: [[100, 5, 2, 40, 4]] }).cvd).toMatchObject({
      state: "known",
      unsigned: 40,
      value: 3,
    });
    expect(reasons(read({ ...quiet, tapeSeq: 0 })).cvd).toBe(
      "volume_feed_start"
    );
    expect(reasons(read({ tapeSeq: 22 })).cvd).toBe("volume_feed_start");
    expect(
      reasons(
        read({ tapeSeq: 90_000, volumeByPrice: [[100, 1, 0, 0, 50_000]] })
      ).cvd
    ).toBe("volume_prints");
    const prices = Array.from(
      { length: 200 },
      (_, index) => [100 + index * TICK, 1, 0, 0, 1] as const
    );
    // The totals of the history service count more than 50,000 trades.
    const totals = {
      buy: 30_000,
      coveredSince: AS_OF_MS / 1000 - 900,
      sell: 29_000,
      trades: 50_001,
      unsigned: 0,
      windowStart: AS_OF_MS / 1000 - 900,
    };
    expect(read({ volumeTotals: totals }).cvd).toMatchObject({
      state: "known",
      value: 1000,
    });
    expect(
      reasons(read({ volumeTotals: { ...totals, coveredSince: null } })).cvd
    ).toBe("volume_feed_start");
    // Two causes at once: each reading keeps its own reason.
    expect(
      reasons(
        read(
          { tapeSeq: 9000, volumeByPrice: prices },
          { asOfMs: AS_OF_MS + 60_000 }
        )
      )
    ).toEqual({ ...book("book_stale"), cvd: "volume_prices" });
  });

  it("shows OFI only for a full window of two-sided books", () => {
    const ofi = (coveredSeconds: number, unknownSteps: number, ofi10s = 0) =>
      read({}, { ofi: { ofi10s, ofiWindow: { coveredSeconds, unknownSteps } } })
        .ofi;
    expect(ofi(10, 0)).toEqual({ state: "known", value: 0 });
    expect(ofi(9.5, 0, 12)).toEqual({
      coveredSeconds: 9.5,
      reason: "ofi_collecting",
      state: "no_value",
    });
    expect(ofi(10, 1)).toEqual({ reason: "ofi_window_gap", state: "no_value" });

    const locked = read({ bids: [[100.25, 9]] });
    expect(reasons(locked)).toEqual({
      cvd: null,
      gradient: null,
      ofi: "book_locked",
      vamp: null,
    });
  });
});
