import { describe, expect, it } from "vitest";
import {
  allFiniteCandles,
  atrAt,
  atrValues,
  cciSeries,
  detectSwingPivots,
  inferTimeframeLabels,
  isFiniteCandle,
  itemAt,
  medianBarRange,
  medianNumber,
  obvSeries,
  positiveVolume,
  resampleHigherTimeframe,
  rsiSeries,
} from "./structure-primitives.ts";
import type { DisplayCandle } from "./types.ts";

const makeBar = (
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume?: number,
  stepMs = 60_000
): DisplayCandle => ({
  close,
  high,
  id: `bar-${index}`,
  low,
  open,
  timestamp: 1_700_000_000_000 + index * stepMs,
  ...(volume === undefined ? {} : { volume }),
});

describe("structure-primitives", () => {
  it("throws on out-of-bounds itemAt and returns valid items", () => {
    expect(itemAt([10, 20], 1)).toBe(20);
    expect(() => itemAt([10], 5)).toThrow(RangeError);
  });

  it("validates finite candles and rejects invalid OHLC", () => {
    const good = makeBar(0, 100, 105, 98, 102, 1000);
    const inverted = makeBar(1, 100, 95, 105, 100);
    const nanBar = makeBar(2, Number.NaN, 105, 98, 100);
    const closeOutside = makeBar(3, 100, 105, 98, 110);
    expect(isFiniteCandle(good)).toBe(true);
    expect(isFiniteCandle(inverted)).toBe(false);
    expect(isFiniteCandle(nanBar)).toBe(false);
    expect(isFiniteCandle(closeOutside)).toBe(false);
    expect(allFiniteCandles([])).toBe(false);
    expect(allFiniteCandles([good])).toBe(true);
    expect(allFiniteCandles([good, inverted])).toBe(false);
    expect(positiveVolume(undefined)).toBe(0);
    expect(positiveVolume(-5)).toBe(0);
    expect(positiveVolume(42)).toBe(42);
  });

  it("computes medians for empty, odd, and even arrays and bar ranges", () => {
    expect(medianNumber([])).toBe(0);
    expect(medianNumber([5, 1, 9])).toBe(5);
    expect(medianNumber([10, 2, 4, 8])).toBe(6);
    expect(
      medianBarRange([
        makeBar(0, 100, 100, 100, 100),
        makeBar(1, 100, 104, 100, 102),
        makeBar(2, 100, 110, 100, 108),
      ])
    ).toBe(7);
  });

  it("computes ATR series and atrAt fallbacks", () => {
    const bars = Array.from({ length: 20 }, (_, i) =>
      makeBar(i, 100 + i, 103 + i, 99 + i, 101 + i)
    );
    const series = atrValues(bars, 14);
    expect(series).toHaveLength(20);
    expect(atrAt(series, 0, 2.5)).toBe(2.5);
    expect(atrAt(series, 0, -1)).toBe(0);
    expect(atrAt(series, 19, 2.5)).toBeGreaterThan(3);
  });

  it("detects fractal swing highs and lows deterministically", () => {
    expect(detectSwingPivots([], 2, 2)).toEqual([]);
    expect(detectSwingPivots([makeBar(0, 1, 2, 1, 1)], 0, 2)).toEqual([]);

    const highs = [10, 12, 18, 18, 13, 11, 12, 14, 16];
    const lows = [8, 9, 10, 9, 6, 8, 9, 11, 12];
    const bars = highs.map((h, i) =>
      makeBar(i, lows[i] ?? 0, h, lows[i] ?? 0, h - 1)
    );
    const pivots = detectSwingPivots(bars, 2, 2);
    expect(pivots.find((p) => p.kind === "high")?.barIndex).toBe(2);
    expect(pivots.find((p) => p.kind === "low")?.barIndex).toBe(4);
    // Monotonic ramps pass left-window checks and fail right-window checks
    const rising = [1, 2, 3, 4, 5].map((v, i) =>
      makeBar(i, v, v + 1, v - 1, v)
    );
    const falling = [5, 4, 3, 2, 1].map((v, i) =>
      makeBar(i, v, v + 1, v - 1, v)
    );
    expect(detectSwingPivots(rising, 2, 2)).toEqual([]);
    expect(detectSwingPivots(falling, 2, 2)).toEqual([]);
  });

  it("resamples higher timeframe bars preserving exact highIndex and lowIndex", () => {
    const bars = [
      makeBar(0, 100, 102, 99, 101, 10),
      makeBar(1, 101, 110, 100, 105, 20),
      makeBar(2, 105, 106, 95, 97),
      makeBar(3, 97, 103, 96, 102, 30),
      makeBar(4, 102, 108, 101, 107, 40),
    ];
    expect(resampleHigherTimeframe(bars, 1)).toEqual([]);
    expect(resampleHigherTimeframe(bars.slice(0, 2), 4)).toEqual([]);
    const resampled = resampleHigherTimeframe(bars, 4);
    expect(resampled).toHaveLength(2);
    expect(resampled[0]).toEqual({
      close: 102,
      endIndex: 3,
      high: 110,
      highIndex: 1,
      low: 95,
      lowIndex: 2,
      open: 100,
      startIndex: 0,
      timestamp: bars[0]?.timestamp,
      volume: 60,
    });
    expect(resampled[1]?.startIndex).toBe(4);
    expect(resampled[1]?.endIndex).toBe(4);
  });

  it("infers timeframe labels across all interval tiers", () => {
    const pair = (stepMs: number) => [
      makeBar(0, 10, 11, 9, 10, 1, stepMs),
      makeBar(1, 10, 11, 9, 10, 1, stepMs),
    ];
    expect(inferTimeframeLabels([makeBar(0, 10, 11, 9, 10)])).toEqual({
      htf: "12x",
      htfMultiplier: 12,
      ltf: "Base",
      mtf: "4x",
      mtfMultiplier: 4,
    });
    expect(inferTimeframeLabels(pair(0))).toEqual({
      htf: "12x",
      htfMultiplier: 12,
      ltf: "Base",
      mtf: "4x",
      mtfMultiplier: 4,
    });
    expect(inferTimeframeLabels(pair(60_000))).toEqual({
      htf: "15m",
      htfMultiplier: 15,
      ltf: "1m",
      mtf: "5m",
      mtfMultiplier: 5,
    });
    expect(inferTimeframeLabels(pair(5 * 60_000))).toEqual({
      htf: "1h",
      htfMultiplier: 12,
      ltf: "5m",
      mtf: "15m",
      mtfMultiplier: 3,
    });
    expect(inferTimeframeLabels(pair(15 * 60_000))).toEqual({
      htf: "4h",
      htfMultiplier: 16,
      ltf: "15m",
      mtf: "1h",
      mtfMultiplier: 4,
    });
    expect(inferTimeframeLabels(pair(60 * 60_000))).toEqual({
      htf: "1D",
      htfMultiplier: 7,
      ltf: "1h",
      mtf: "4h",
      mtfMultiplier: 4,
    });
    expect(inferTimeframeLabels(pair(4 * 60 * 60_000))).toEqual({
      htf: "1W",
      htfMultiplier: 12,
      ltf: "4h",
      mtf: "1D",
      mtfMultiplier: 4,
    });
    expect(inferTimeframeLabels(pair(24 * 60 * 60_000))).toEqual({
      htf: "1M",
      htfMultiplier: 21,
      ltf: "1D",
      mtf: "1W",
      mtfMultiplier: 5,
    });
    expect(inferTimeframeLabels(pair(7 * 24 * 60 * 60_000))).toEqual({
      htf: "12x",
      htfMultiplier: 12,
      ltf: "HTF",
      mtf: "4x",
      mtfMultiplier: 4,
    });
  });

  it("computes Wilder RSI including flat, rising, falling, and short series", () => {
    expect(rsiSeries([100, 101], 14)).toEqual([null, null]);
    expect(rsiSeries([100, 101], 0)).toEqual([null, null]);
    const flat = rsiSeries(
      Array.from({ length: 16 }, () => 100),
      14
    );
    expect(flat[14]).toBe(50);
    const rising = rsiSeries(
      Array.from({ length: 18 }, (_, i) => 100 + i),
      14
    );
    expect(rising[14]).toBe(100);
    const mixed = rsiSeries(
      [100, 102, 101, 104, 103, 106, 105, 104, 103, 105, 107],
      5
    );
    expect(mixed[5]).toBeGreaterThan(50);
    expect(mixed[10]).toBeGreaterThan(50);
  });

  it("computes CCI including flat and moving bars", () => {
    const short = [makeBar(0, 10, 11, 9, 10)];
    expect(cciSeries(short, 5)).toEqual([null]);
    expect(cciSeries(short, 1)).toEqual([null]);
    const flat = Array.from({ length: 6 }, (_, i) =>
      makeBar(i, 100, 100, 100, 100)
    );
    expect(cciSeries(flat, 5)[5]).toBe(0);
    const rising = Array.from({ length: 8 }, (_, i) =>
      makeBar(i, 100 + i, 102 + i, 99 + i, 101 + i)
    );
    expect(cciSeries(rising, 5)[7]).toBeGreaterThan(50);
  });

  it("computes OBV and returns null when volume is absent", () => {
    expect(obvSeries([])).toBeNull();
    expect(obvSeries([makeBar(0, 10, 11, 9, 10)])).toBeNull();
    const bars = [
      makeBar(0, 10, 11, 9, 10, 100),
      makeBar(1, 10, 12, 10, 11, 200),
      makeBar(2, 11, 11, 9, 10, 50),
      makeBar(3, 10, 11, 9, 10, 75),
      makeBar(4, 10, 12, 10, 12),
    ];
    expect(obvSeries(bars)).toEqual([0, 200, 150, 150, 150]);
  });
});
