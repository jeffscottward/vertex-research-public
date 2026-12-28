import { describe, expect, it } from "vitest";
import type { FlowLiveDom } from "../contracts/flow.ts";
import {
  createLiveDomIcebergTracker,
  updateLiveDomIcebergTracker,
} from "./flow-iceberg-rules.ts";
import {
  type BuildFlowLiveDomInput,
  buildFlowLiveDom,
  type LiveDomVolumeLevelInput,
} from "./flow-live-dom-rules.ts";
import {
  type BookIndicatorsInput,
  buildLiveDomReadings,
  readBookIndicators,
} from "./flow-microstructure-rules.ts";

const T0 = Date.parse("2026-12-22T15:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const frameAt = (
  ms: number,
  overrides: Partial<BuildFlowLiveDomInput> = {}
): FlowLiveDom =>
  buildFlowLiveDom({
    asks: [[5000.25, 5]],
    bids: [[5000, 10]],
    capturedAt: iso(ms),
    contract: "ESH7",
    depthFeed: { error: null, lastAt: iso(ms), state: "live" },
    depthUpdates: 1000,
    lastTrade: null,
    minTick: 0.25,
    seq: ms - T0 + 1,
    since: null,
    source: "live_stream",
    symbol: "ES",
    tapeFeed: { error: null, lastAt: iso(ms), state: "live" },
    tapeSeq: 1_000_000,
    volumeByPrice: [[5000, 30, 10, 0, 8]],
    volumeSource: "streamed_tape",
    volumeTotals: null,
    windowSeconds: 900,
    ...overrides,
  });

/** Sends every frame through the tracker and reads the last one. */
const readingsAfter = (
  frames: readonly FlowLiveDom[],
  asOfMs?: number
): ReturnType<typeof buildLiveDomReadings> => {
  let state = createLiveDomIcebergTracker();
  let ofi: Parameters<typeof buildLiveDomReadings>[0]["ofi"] = {
    ofi10s: 0,
    ofiWindow: { coveredSeconds: 0, unknownSteps: 0 },
  };
  for (const frame of frames) {
    const next = updateLiveDomIcebergTracker(state, frame);
    state = next.state;
    ofi = next.snapshot;
  }
  const frame = frames.at(-1);
  if (!frame) throw new Error("at least one frame is required");
  return buildLiveDomReadings({
    asOfMs: asOfMs ?? Date.parse(frame.capturedAt),
    frame,
    ofi,
    streamLive: true,
  });
};

const steps = (
  count: number,
  build: (step: number) => Partial<BuildFlowLiveDomInput>
) =>
  Array.from({ length: count + 1 }, (_, step) =>
    frameAt(T0 + step * 500, build(step))
  );

const expectNoBadNumber = (value: unknown) => {
  if (typeof value === "number") expect(value).toSatisfy(Number.isFinite);
  else if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) expectNoBadNumber(child);
  }
};

describe("readBookIndicators edge cases", () => {
  it.each([
    [0.01, 123_456],
    [0.1, 0.1],
    [0.1, 21_000.3],
    [0.25, 5000],
  ])("reads noisy, unsorted prices on a %d tick from %d", (tick, base) => {
    const noise = tick * 1e-7;
    const result = readBookIndicators({
      asks: [
        [base + 3 * tick - noise, 2],
        [base + 2 * tick + noise, 5],
      ],
      bids: [
        [base - noise, 6],
        [base + tick + noise, 10],
      ],
      minTick: tick,
    });
    // (10 - 5) / 1 + (6 - 2) / 2 = 7 over 15 / 1 + 8 / 2 = 19.
    expect(result).toMatchObject({ reachTicks: 2, state: "known" });
    if (result.state !== "known") return;
    expect(result.pressureGradient).toBeCloseTo(7 / 19, 6);
    expect(result.vamp).toBeCloseTo(base + tick + (tick * 10) / 15, 6);
    expect(result.vampOffsetTicks).toBeCloseTo(1 / 6, 4);
  });

  it("weights a level across a 1,000-tick gap and cuts the deeper side", () => {
    const result = readBookIndicators({
      asks: [
        [5000.25, 2],
        [5250.25, 2002],
        [6250, 1_000_000],
      ],
      bids: [
        [5000, 4],
        [4750, 1001],
      ],
      minTick: 0.25,
    });
    // (4 - 2) + (1001 - 2002) / 1001 = 1 over 6 + 3003 / 1001 = 9.
    expect(result).toMatchObject({ reachTicks: 1001, state: "known" });
    if (result.state !== "known") return;
    expect(result.pressureGradient).toBeCloseTo(1 / 9, 10);
  });

  it("keeps a balanced book at a known zero", () => {
    const result = readBookIndicators({
      asks: [[5000.25, 7]],
      bids: [[5000, 7]],
      minTick: 0.25,
    });
    expect(result.state).toBe("known");
    if (result.state !== "known") return;
    expect(result.vamp).toBeCloseTo(5000.125, 10);
    expect(result.vampOffsetTicks).toBeCloseTo(0, 10);
    expect(result.pressureGradient).toBeCloseTo(0, 10);
  });

  it.each<[string, BookIndicatorsInput["asks"], BookIndicatorsInput["bids"]]>([
    ["1e9 against 1", [[5000.25, 1]], [[5000, 1e9]]],
    ["1e-9 against 1e9", [[5000.25, 1e9]], [[5000, 1e-9]]],
    ["smallest double sizes", [[5000.25, 5e-324]], [[5000, 5e-324]]],
    ["an infinite size", [[5000.25, Number.POSITIVE_INFINITY]], [[5000, 1]]],
    ["a NaN size", [[5000.25, Number.NaN]], [[5000, 1]]],
    ["a NaN price", [[Number.NaN, 3]], [[5000, 1]]],
    [
      "duplicate levels",
      [
        [5000.25, 3],
        [5000.25, 4],
      ],
      [
        [5000, 2],
        [5000, 9],
      ],
    ],
  ])("never returns a known bad number for %s", (_name, asks, bids) => {
    const result = readBookIndicators({ asks, bids, minTick: 0.25 });
    expectNoBadNumber(result);
    if (result.state !== "known") return;
    expect(Math.abs(result.pressureGradient)).toBeLessThanOrEqual(1);
    expect(result.vamp).toBeGreaterThanOrEqual(5000);
    expect(result.vamp).toBeLessThanOrEqual(5000.25);
  });

  it("gives a reason for empty, one-sided, crossed and tickless books", () => {
    const asks = [[5000.25, 1]] as const;
    const bids = [[5000, 1]] as const;
    const read = (input: Partial<BookIndicatorsInput>) =>
      readBookIndicators({ asks, bids, minTick: 0.25, ...input });
    const unknown = (reason: string) => ({ reason, state: "no_value" });
    expect(read({ asks: [], bids: [] })).toEqual(unknown("book_empty"));
    expect(read({ asks: [] })).toEqual(unknown("book_one_sided"));
    expect(read({ bids: [[5000, 0]] })).toEqual(unknown("book_one_sided"));
    expect(read({ bids: [[5000.5, 1]] })).toEqual(unknown("book_crossed"));
    expect(read({ minTick: null })).toEqual(unknown("tick_missing"));
    for (const minTick of [0, -0.25, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(read({ minTick }).state).toBe("no_value");
    }
  });
});

describe("live DOM readings edge cases", () => {
  it("reads all values from frames through the tracker", () => {
    // Every step adds 3 to the bid and removes 1 from the ask: OFI +4 a step.
    const frames = steps(30, (step) => ({
      asks: [[5000.25, 100 - step]],
      bids: [[5000, 10 + 3 * step]],
    }));
    const readings = readingsAfter(frames);
    // 15 s of frames: only the 20 steps of the last 10 s count.
    expect(readings.ofi).toEqual({ state: "known", value: 80 });
    expect(readings.cvd).toMatchObject({ state: "known", value: 20 });
    expect(readings.cancelToFill.state).toBe("no_data");
    expect(readings.vamp.state).toBe("known");
    if (readings.vamp.state === "known") {
      expect(readings.vamp.value).toBeCloseTo(5000 + (0.25 * 100) / 170, 6);
    }
    expect(readings.pressureGradient.state).toBe("known");
    if (readings.pressureGradient.state === "known") {
      expect(readings.pressureGradient.value).toBeCloseTo(30 / 170, 6);
    }
  });

  it("applies the price-move terms of OFI and keeps a true zero known", () => {
    const moved = steps(20, (step) =>
      step < 20 ? {} : { asks: [[5000.5, 8]], bids: [[5000.25, 6]] }
    );
    // Bid up: + new bid size 6. Ask up: + old ask size 5.
    expect(readingsAfter(moved).ofi).toEqual({ state: "known", value: 11 });
    expect(readingsAfter(steps(20, () => ({}))).ofi).toEqual({
      state: "known",
      value: 0,
    });
  });

  it("holds OFI unknown until 10 s are covered and while a gap is inside", () => {
    const oneSidedAt = (gap: number) => (step: number) =>
      step === gap ? { asks: [] } : {};
    expect(readingsAfter(steps(0, () => ({}))).ofi.state).toBe("no_value");
    expect(readingsAfter(steps(10, () => ({}))).ofi.state).toBe("no_value");
    expect(readingsAfter(steps(24, oneSidedAt(12))).ofi.state).toBe("no_value");
    expect(readingsAfter(steps(40, oneSidedAt(12))).ofi.state).toBe("known");
  });

  it("treats the book as stale only after more than 10 s", () => {
    const frames = steps(20, () => ({}));
    const end = T0 + 10_000;
    for (const asOfMs of [end - 400, end, end + 10_000]) {
      expect(readingsAfter(frames, asOfMs).vamp.state).toBe("known");
      expect(readingsAfter(frames, asOfMs).pressureGradient.state).toBe(
        "known"
      );
    }
    const stale = readingsAfter(frames, end + 10_001);
    for (const reading of [stale.vamp, stale.pressureGradient, stale.ofi]) {
      expect(reading).toEqual({ reason: "book_stale", state: "no_value" });
    }
  });

  it("does not trust a missing or invalid book time or clock", () => {
    for (const lastAt of [null, "not-a-date", ""]) {
      const frame = frameAt(T0, {
        depthFeed: { error: null, lastAt, state: "live" },
      });
      const readings = readingsAfter([frame], T0);
      expect(readings.vamp.state).toBe("no_value");
      expect(readings.pressureGradient.state).toBe("no_value");
    }
    const readings = readingsAfter([frameAt(T0)], Number.NaN);
    expect(readings.vamp.state).toBe("no_value");
    expect(readings.pressureGradient.state).toBe("no_value");
  });

  it("separates zero CVD from missing and capped volume", () => {
    const levels = (count: number, trades: number): LiveDomVolumeLevelInput[] =>
      Array.from({ length: count }, (_, index) => [
        5000 + index * 0.25,
        5,
        5,
        0,
        trades,
      ]);
    const read = (volumeByPrice: LiveDomVolumeLevelInput[], tapeSeq = 1e6) => {
      const frame = frameAt(T0, { tapeSeq, volumeByPrice });
      return [frame.volumeLimit, readingsAfter([frame]).cvd] as const;
    };
    const zero = { state: "known", value: 0 };
    const unknown = { state: "no_value" };
    expect(read(levels(199, 1))).toMatchObject(["none", zero]);
    expect(read(levels(200, 1))).toMatchObject(["prices", unknown]);
    expect(read(levels(1, 49_999))).toMatchObject(["none", zero]);
    expect(read(levels(1, 50_000))).toMatchObject(["prints", unknown]);
    expect(read(levels(1, 8), 9)).toMatchObject(["none", zero]);
    expect(read(levels(1, 8), 8)).toMatchObject(["feed_start", unknown]);
    // The feed never sent a trade: missing data, not a zero.
    expect(read([], 0)[1]).toMatchObject(unknown);
  });
});
