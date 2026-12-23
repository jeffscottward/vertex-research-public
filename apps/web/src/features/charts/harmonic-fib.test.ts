import { describe, expect, it } from "vitest";
import { detectHarmonicFib } from "./harmonic-fib.ts";
import type { DisplayCandle } from "./types.ts";

/**
 * Builds clean candles whose fractal swing pivots land at the exact given
 * `(barIndex, price)` waypoints with monotonic interpolation between waypoints.
 */
const buildWaypointCandles = (
  waypoints: readonly (readonly [number, number])[]
): DisplayCandle[] => {
  const lastIndex = waypoints.at(-1)?.[0] ?? 0;
  const prices: number[] = Array.from({ length: lastIndex + 1 }, () => 100);
  for (let w = 0; w < waypoints.length - 1; w += 1) {
    const [i0, p0] = waypoints[w] ?? [0, 100];
    const [i1, p1] = waypoints[w + 1] ?? [0, 100];
    const steps = Math.max(1, i1 - i0);
    for (let i = i0; i <= i1; i += 1) {
      prices[i] = p0 + ((p1 - p0) * (i - i0)) / steps;
    }
  }
  return prices.map((price, index) => ({
    close: price,
    high: price + 0.2,
    id: `hf-${index}`,
    low: price - 0.2,
    open: price,
    timestamp: 1_700_000_000_000 + index * 300_000,
    volume: 200,
  }));
};

describe("harmonic-fib", () => {
  it("returns empty output on short or invalid candles", () => {
    const res = detectHarmonicFib([]);
    expect(res.tradingAuthority).toBe(false);
    expect(res.patterns).toEqual([]);
    expect(res.confluenceZones).toEqual([]);
  });

  it("detects a Bullish Gartley XABCD pattern and Fibonacci confluence zones", () => {
    // X=100 (low), A=200 (high), B=138.2 (0.618 of XA), C=175 (0.595 of AB), D=121.4 (0.786 of XA)
    const candles = buildWaypointCandles([
      [0, 115],
      [3, 100], // X
      [7, 200], // A
      [11, 138.2], // B
      [15, 175], // C
      [19, 121.4], // D
      [23, 150],
    ]);
    const res = detectHarmonicFib(candles);
    expect(res.tradingAuthority).toBe(false);
    expect(res.patterns).toHaveLength(1);
    const gartley = res.patterns[0];
    expect(gartley?.name).toBe("Gartley");
    expect(gartley?.direction).toBe("bullish");
    expect(gartley?.fitScore).toBeGreaterThan(80);
    expect(gartley?.przLow).toBeLessThan(gartley?.d.price ?? 0);
    expect(gartley?.przHigh).toBeGreaterThan(gartley?.d.price ?? 0);
    expect(res.confluenceZones.length).toBeGreaterThan(0);
  });

  it("detects Bearish Bat, Bullish Butterfly, Bearish Crab, and Bullish Cypher patterns", () => {
    // Bearish Bat: X=200 (high), A=100 (low), B=145 (0.45), C=118 (0.60), D=188.6 (0.886)
    const bat = buildWaypointCandles([
      [0, 180],
      [3, 200],
      [7, 100],
      [11, 145],
      [15, 118],
      [19, 188.6],
      [23, 160],
    ]);
    expect(detectHarmonicFib(bat).patterns[0]?.name).toBe("Bat");
    expect(detectHarmonicFib(bat).patterns[0]?.direction).toBe("bearish");

    // Bullish Butterfly: X=100, A=200, B=121.4 (0.786), C=170 (0.618 of AB), D=72.8 (1.272 of XA)
    const butterfly = buildWaypointCandles([
      [0, 115],
      [3, 100],
      [7, 200],
      [11, 121.4],
      [15, 170],
      [19, 72.8],
      [23, 100],
    ]);
    expect(detectHarmonicFib(butterfly).patterns[0]?.name).toBe("Butterfly");

    // Bearish Crab: X=200, A=100, B=150 (0.50), C=106 (0.88), D=261.8 (1.618 of XA, 3.54 of BC)
    const crab = buildWaypointCandles([
      [0, 180],
      [3, 200],
      [7, 100],
      [11, 150],
      [15, 106],
      [19, 261.8],
      [23, 230],
    ]);
    expect(detectHarmonicFib(crab).patterns[0]?.name).toBe("Crab");

    // Bullish Cypher: X=100, A=200, B=150 (0.50), C=235 (XC/XA = 1.35), D=129 (CD/XC = 106/135 = 0.785)
    const cypher = buildWaypointCandles([
      [0, 115],
      [3, 100],
      [7, 200],
      [11, 150],
      [15, 235],
      [19, 129],
      [23, 160],
    ]);
    expect(detectHarmonicFib(cypher).patterns[0]?.name).toBe("Cypher");
  });

  it("merges consecutive same-kind pivots cleanly and handles non-matching sequences", () => {
    // Consecutive highs (one higher, one lower) + consecutive lows (one lower, one higher)
    const candles: DisplayCandle[] = [
      { close: 100, high: 101, id: "0", low: 99, open: 100, timestamp: 1000 },
      { close: 102, high: 103, id: "1", low: 101, open: 102, timestamp: 2000 },
      { close: 110, high: 112, id: "2", low: 109, open: 110, timestamp: 3000 }, // High 112
      { close: 108, high: 109, id: "3", low: 107, open: 108, timestamp: 4000 },
      { close: 107, high: 108, id: "4", low: 106, open: 107, timestamp: 5000 },
      { close: 115, high: 118, id: "5", low: 114, open: 115, timestamp: 6000 }, // Consecutive higher high 118
      { close: 110, high: 111, id: "6", low: 109, open: 110, timestamp: 7000 },
      { close: 109, high: 110, id: "7", low: 108, open: 109, timestamp: 8000 },
      { close: 112, high: 114, id: "8", low: 111, open: 112, timestamp: 9000 }, // Consecutive lower high 114
      {
        close: 105,
        high: 106,
        id: "9",
        low: 104,
        open: 105,
        timestamp: 10_000,
      },
      { close: 95, high: 96, id: "10", low: 92, open: 95, timestamp: 11_000 }, // Low 92
      { close: 98, high: 99, id: "11", low: 97, open: 98, timestamp: 12_000 },
      { close: 97, high: 98, id: "12", low: 96, open: 97, timestamp: 13_000 },
      { close: 90, high: 91, id: "13", low: 88, open: 90, timestamp: 14_000 }, // Consecutive lower low 88
      { close: 95, high: 96, id: "14", low: 94, open: 95, timestamp: 15_000 },
      { close: 96, high: 97, id: "15", low: 95, open: 96, timestamp: 16_000 },
    ];
    const res = detectHarmonicFib(candles);
    expect(res.patterns).toEqual([]);

    // Non-matching 5-pivot geometry (random ratios)
    const nonMatch = buildWaypointCandles([
      [0, 110],
      [3, 100],
      [7, 120],
      [11, 118], // AB/XA = 0.10 (too shallow for any harmonic)
      [15, 119],
      [19, 115],
      [23, 125],
    ]);
    expect(detectHarmonicFib(nonMatch).patterns).toEqual([]);
    // Flat series (no pivots -> empty fib levels)
    const flat = Array.from({ length: 12 }, (_, i) => ({
      close: 100,
      high: 101,
      id: `flat-${i}`,
      low: 99,
      open: 100,
      timestamp: 1000 + i * 1000,
    }));
    expect(detectHarmonicFib(flat).confluenceZones).toEqual([]);

    // Alternating pivots where a swing high (100) equals the preceding swing low (100)
    const zeroSpan: DisplayCandle[] = [
      { close: 105, high: 106, id: "z0", low: 104, open: 105, timestamp: 1000 },
      { close: 103, high: 104, id: "z1", low: 102, open: 103, timestamp: 2000 },
      { close: 100, high: 101, id: "z2", low: 100, open: 100, timestamp: 3000 }, // Low at 100
      {
        close: 101,
        high: 101.5,
        id: "z3",
        low: 100.5,
        open: 101,
        timestamp: 4000,
      },
      {
        close: 100.3,
        high: 100.5,
        id: "z4",
        low: 100.2,
        open: 100.3,
        timestamp: 5000,
      },
      {
        close: 99.3,
        high: 99.5,
        id: "z5",
        low: 99.2,
        open: 99.3,
        timestamp: 6000,
      },
      {
        close: 99.2,
        high: 99.4,
        id: "z6",
        low: 99.1,
        open: 99.2,
        timestamp: 7000,
      },
      {
        close: 99.5,
        high: 100,
        id: "z7",
        low: 99.2,
        open: 99.5,
        timestamp: 8000,
      }, // High at 100 == z2 low!
      { close: 98, high: 99, id: "z8", low: 97, open: 98, timestamp: 9000 },
      { close: 96, high: 97, id: "z9", low: 94, open: 96, timestamp: 10_000 }, // Low at 94
      { close: 98, high: 99, id: "z10", low: 97, open: 98, timestamp: 11_000 },
      {
        close: 102,
        high: 103,
        id: "z11",
        low: 101,
        open: 102,
        timestamp: 12_000,
      }, // High at 103
      {
        close: 100,
        high: 101,
        id: "z12",
        low: 99,
        open: 100,
        timestamp: 13_000,
      },
      { close: 97, high: 98, id: "z13", low: 95, open: 97, timestamp: 14_000 }, // Low at 95
      { close: 99, high: 100, id: "z14", low: 98, open: 99, timestamp: 15_000 },
      {
        close: 101,
        high: 102,
        id: "z15",
        low: 100,
        open: 101,
        timestamp: 16_000,
      },
    ];
    expect(detectHarmonicFib(zeroSpan).patterns).toEqual([]);

    // Cypher XC extension passes (1.35) but D retracement misses [0.726, 0.846]
    const nearCypher = buildWaypointCandles([
      [0, 115],
      [3, 100],
      [7, 200],
      [11, 150],
      [15, 235],
      [19, 190], // cdXc = 45/135 = 0.333 (fails Cypher)
      [23, 210],
    ]);
    expect(detectHarmonicFib(nearCypher).patterns).toEqual([]);
    // Reject non-harmonic ascending staircase that only matches unsigned ratios
    const staircase: DisplayCandle[] = [
      { close: 102, high: 103, id: "s0", low: 101, open: 102, timestamp: 1000 },
      {
        close: 101,
        high: 102,
        id: "s1",
        low: 100.5,
        open: 101,
        timestamp: 2000,
      },
      { close: 100, high: 101, id: "s2", low: 100, open: 100, timestamp: 3000 }, // X low = 100
      { close: 105, high: 106, id: "s3", low: 104, open: 105, timestamp: 4000 },
      { close: 108, high: 109, id: "s4", low: 107, open: 108, timestamp: 5000 },
      { close: 109, high: 110, id: "s5", low: 108, open: 109, timestamp: 6000 }, // A high = 110
      { close: 108, high: 109, id: "s6", low: 107, open: 108, timestamp: 7000 },
      { close: 108, high: 109, id: "s7", low: 107, open: 108, timestamp: 8000 },
      {
        close: 117,
        high: 118,
        id: "s8",
        low: 116.5,
        open: 117,
        timestamp: 9000,
      },
      {
        close: 117,
        high: 118,
        id: "s9",
        low: 116.5,
        open: 117,
        timestamp: 10_000,
      },
      {
        close: 116.5,
        high: 117,
        id: "s10",
        low: 116.18,
        open: 116.5,
        timestamp: 11_000,
      }, // B low = 116.18 (> A!)
      {
        close: 118,
        high: 119,
        id: "s11",
        low: 117.5,
        open: 118,
        timestamp: 12_000,
      },
      {
        close: 118,
        high: 119,
        id: "s12",
        low: 117.5,
        open: 118,
        timestamp: 13_000,
      },
      {
        close: 119,
        high: 119.5,
        id: "s13",
        low: 118.5,
        open: 119,
        timestamp: 14_000,
      }, // C high = 119.5
      {
        close: 118.5,
        high: 119,
        id: "s14",
        low: 118.2,
        open: 118.5,
        timestamp: 15_000,
      },
      {
        close: 118.5,
        high: 119,
        id: "s15",
        low: 118.2,
        open: 118.5,
        timestamp: 16_000,
      },
      {
        close: 118,
        high: 118.5,
        id: "s16",
        low: 117.86,
        open: 118,
        timestamp: 17_000,
      }, // D low = 117.86
      {
        close: 119,
        high: 120,
        id: "s17",
        low: 118.5,
        open: 119,
        timestamp: 18_000,
      },
      {
        close: 120,
        high: 121,
        id: "s18",
        low: 119.5,
        open: 120,
        timestamp: 19_000,
      },
    ];
    expect(detectHarmonicFib(staircase).patterns).toEqual([]);

    // Bearish Cypher (X=200, A=100, B=150, C=65 [C < A, XC/XA=1.35], D=171 [CD/XC=0.785])
    const bearCypher = buildWaypointCandles([
      [0, 185],
      [3, 200],
      [7, 100],
      [11, 150],
      [15, 65],
      [19, 171],
      [23, 140],
    ]);
    expect(detectHarmonicFib(bearCypher).patterns[0]?.name).toBe("Cypher");
    expect(detectHarmonicFib(bearCypher).patterns[0]?.direction).toBe(
      "bearish"
    );
  });

  it("rejects a pattern whose CD leg does not fit its BC projection", () => {
    // AB, BC and XD all fit a Crab, but CD is 6.6 times BC (a Crab allows 3.618).
    const longCd = buildWaypointCandles([
      [0, 180],
      [3, 200],
      [7, 100],
      [11, 150],
      [15, 130],
      [19, 261.8],
      [23, 230],
    ]);
    expect(detectHarmonicFib(longCd).patterns).toEqual([]);
  });

  it("keeps confluence zones narrower than the swing on a high-priced intraday chart", () => {
    // $1 swings on a $600 stock: a share of price would merge every level.
    const intraday = buildWaypointCandles([
      [0, 600.4],
      [5, 600],
      [12, 601],
      [19, 600.3],
      [26, 600.9],
      [33, 600.1],
      [40, 600.7],
    ]).map((candle) => ({
      ...candle,
      high: candle.close + 0.02,
      low: candle.close - 0.02,
    }));
    const { confluenceZones } = detectHarmonicFib(intraday);
    expect(confluenceZones.length).toBeGreaterThan(1);
    for (const zone of confluenceZones)
      expect(zone.high - zone.low).toBeLessThan(0.06);
  });

  it("keeps a printed pattern in place and marks it failed when price closes through", () => {
    // Bullish Gartley with D at bar 19; the highs then climb while price dips lower.
    const closes = [
      115, 110, 105, 100, 125, 150, 175, 200, 185, 170, 154, 138.2, 147, 156,
      166, 175, 162, 148, 135, 121.4, 124, 126, 126, 119, 117, 119, 122, 125,
    ];
    const highs = [126.5, 127, 127.5, 128, 129];
    const candles = closes.map((close, index) => ({
      close,
      high: index >= 23 ? (highs[index - 23] ?? close) : close + 0.2,
      id: `gl-${index}`,
      low: close - 0.2,
      open: close,
      timestamp: 1_700_000_000_000 + index * 300_000,
    }));
    const printed = (count: number) =>
      detectHarmonicFib(candles.slice(0, count), {
        maxPatterns: 9,
      }).patterns.find((pattern) => pattern.d.barIndex === 19);
    expect(printed(21)).toBeUndefined();
    expect(printed(22)).toMatchObject({ failedIndex: null, name: "Gartley" });
    expect(printed(28)).toMatchObject({ failedIndex: 24, name: "Gartley" });
  });

  it("marks a bearish pattern failed only by a close above its zone", () => {
    const bat: [number, number][] = [
      [0, 180],
      [3, 200],
      [7, 100],
      [11, 145],
      [15, 118],
      [19, 188.6],
      [23, 160],
    ];
    const held = detectHarmonicFib(buildWaypointCandles(bat)).patterns[0];
    expect(held?.failedIndex).toBeNull();
    const broken = detectHarmonicFib(
      buildWaypointCandles([...bat, [27, 200]])
    ).patterns.find((pattern) => pattern.name === "Bat");
    expect(broken?.failedIndex).toBe(27);
  });
});
