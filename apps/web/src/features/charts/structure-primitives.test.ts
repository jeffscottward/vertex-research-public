import { describe, expect, it } from "vitest";
import {
  allFiniteCandles,
  cciSeries,
  detectSwingPivots,
  inferTimeframes,
  isFiniteCandle,
  itemAt,
  medianNumber,
  obvSeries,
  positiveVolume,
  resampleHigherTimeframe,
  rsiSeries,
  volatilityScale,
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

  it("computes medians for empty, odd, and even arrays", () => {
    expect(medianNumber([])).toBe(0);
    expect(medianNumber([5, 1, 9])).toBe(5);
    expect(medianNumber([10, 2, 4, 8])).toBe(6);
  });

  it("scales volatility by mean true range, then Wilder smoothing, without later bars", () => {
    const bars = [
      makeBar(0, 100, 102, 98, 101), // range 4
      makeBar(1, 105, 107, 104, 106), // gap up: true range 107 - 101 = 6
      makeBar(2, 106, 107, 105, 106), // range 2
      makeBar(3, 100, 101, 98, 99), // gap down: true range 106 - 98 = 8
    ];
    expect(volatilityScale([])).toEqual([]);
    expect(volatilityScale(bars, 3)).toEqual([4, 5, 4, 4 + (8 - 4) / 3]);
    expect(volatilityScale(bars.slice(0, 2), 3)).toEqual([4, 5]);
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

  it("resamples closed calendar buckets with the exact highIndex and lowIndex", () => {
    const start = Date.UTC(2026, 9, 19, 13, 30); // 09:30 in New York
    const bars = [
      makeBar(0, 100, 102, 99, 101, 10),
      makeBar(1, 101, 110, 100, 105, 20),
      makeBar(2, 105, 106, 95, 97),
      makeBar(3, 97, 103, 96, 102, 30),
      makeBar(4, 102, 108, 101, 107, 40),
    ].map((bar, i) => ({ ...bar, timestamp: start + i * 5 * 60_000 }));
    const { mtf } = inferTimeframes(bars);
    expect(mtf.label).toBe("15m");
    // Bars 3 and 4 belong to the open 09:45 bucket, so only 09:30 is returned.
    expect(resampleHigherTimeframe(bars, mtf)).toEqual([
      {
        close: 97,
        endIndex: 2,
        high: 110,
        highIndex: 1,
        low: 95,
        lowIndex: 2,
        open: 100,
        startIndex: 0,
        timestamp: start,
        volume: 30,
      },
    ]);
    // Dropping the oldest bar keeps the bucket boundary at 09:45.
    expect(resampleHigherTimeframe(bars.slice(1), mtf)[0]?.close).toBe(97);
    expect(resampleHigherTimeframe([], mtf)).toEqual([]);
  });

  it("names the real chart interval and its two higher timeframes", () => {
    const names = (stepMs: number, count = 3) => {
      const plan = inferTimeframes(
        Array.from({ length: count }, (_, i) =>
          makeBar(i, 10, 11, 9, 10, 1, stepMs)
        )
      );
      return [plan.ltf, plan.mtf.label, plan.htf.label];
    };
    const minute = 60_000;
    const day = 1440 * minute;
    expect(names(minute, 1)).toEqual(["Base", "5m", "15m"]);
    expect(names(0)).toEqual(["Base", "5m", "15m"]);
    expect(names(minute)).toEqual(["1m", "5m", "15m"]);
    expect(names(5 * minute)).toEqual(["5m", "15m", "1h"]);
    expect(names(15 * minute)).toEqual(["15m", "1h", "4h"]);
    expect(names(30 * minute)).toEqual(["30m", "4h", "1D"]);
    expect(names(60 * minute)).toEqual(["1h", "4h", "1D"]);
    expect(names(240 * minute)).toEqual(["4h", "1D", "1W"]);
    expect(names(day)).toEqual(["1D", "1W", "1M"]);
    expect(names(7 * day)).toEqual(["1W", "1M", "3M"]);
    expect(names(30 * day)).toEqual(["1M", "3M", "1Y"]);
  });

  it("splits days, weeks and months where the calendar does", () => {
    const at = (iso: string): DisplayCandle => ({
      ...makeBar(0, 10, 11, 9, 10),
      timestamp: Date.parse(iso),
    });
    // Stock hours: the day turns at midnight in New York, in summer and winter.
    const hourly = [
      at("2026-10-19T22:00:00Z"), // 18:00 on October 19
      at("2026-10-19T23:00:00Z"), // 19:00 on October 19
      at("2026-10-20T08:00:00Z"), // 04:00 on October 20
      at("2026-12-01T00:00:00Z"), // 19:00 on November 30
      at("2026-12-01T09:00:00Z"), // 04:00 on December 1
    ];
    const daily = inferTimeframes([
      at("2026-10-19T22:00:00Z"),
      at("2026-10-19T23:00:00Z"),
    ]).htf;
    expect(daily.label).toBe("1D");
    expect(
      resampleHigherTimeframe(hourly, daily).map((bar) => bar.endIndex)
    ).toEqual([1, 2, 3]);

    // Futures: Sunday evening opens Monday's bar, and 17:00 starts a new day.
    const overnight = [
      at("2026-10-18T22:00:00Z"), // Sunday 18:00
      at("2026-10-19T02:00:00Z"), // Sunday 22:00
      at("2026-10-19T14:00:00Z"), // Monday 10:00
      at("2026-10-19T20:00:00Z"), // Monday 16:00
      at("2026-10-19T22:00:00Z"), // Monday 18:00, Tuesday's session
      at("2026-10-20T14:00:00Z"), // Tuesday 10:00
      at("2026-10-20T21:00:00Z"), // Tuesday 17:00, Wednesday's session
    ];
    expect(
      resampleHigherTimeframe(overnight, daily).map((bar) => bar.endIndex)
    ).toEqual([3, 5]);

    // Four-hour bars follow the New York clock: 08:00, 12:00, 16:00.
    const halfHours = [
      at("2026-10-19T13:30:00Z"), // 09:30
      at("2026-10-19T15:30:00Z"), // 11:30
      at("2026-10-19T16:00:00Z"), // 12:00
      at("2026-10-19T19:30:00Z"), // 15:30
      at("2026-10-19T20:00:00Z"), // 16:00
    ];
    const fourHours = inferTimeframes([
      at("2026-10-19T13:30:00Z"),
      at("2026-10-19T14:00:00Z"),
    ]).mtf;
    expect(fourHours.label).toBe("4h");
    expect(
      resampleHigherTimeframe(halfHours, fourHours).map((bar) => bar.endIndex)
    ).toEqual([1, 3]);

    // Daily bars are stamped at UTC midnight and must not shift a day back.
    const days = [
      at("2026-10-29T00:00:00Z"), // Thursday
      at("2026-10-30T00:00:00Z"), // Friday
      at("2026-11-02T00:00:00Z"), // Monday
      at("2026-11-03T00:00:00Z"),
    ];
    const { htf, mtf } = inferTimeframes(days);
    expect([mtf.label, htf.label]).toEqual(["1W", "1M"]);
    for (const timeframe of [mtf, htf])
      expect(
        resampleHigherTimeframe(days, timeframe).map((bar) => bar.endIndex)
      ).toEqual([1]);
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
    // StockCharts' published RSI(14) worksheet: 70.46, 66.25, 66.48, 69.35.
    const worksheet = rsiSeries(
      [
        44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245,
        45.8433, 46.0826, 45.8931, 46.0328, 45.614, 46.282, 46.282, 46.0028,
        46.0328, 46.4116,
      ],
      14
    );
    expect(worksheet[14]).toBeCloseTo(70.46, 0);
    expect(worksheet[15]).toBeCloseTo(66.25, 0);
    expect(worksheet[16]).toBeCloseTo(66.48, 0);
    expect(worksheet[17]).toBeCloseTo(69.35, 0);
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
    // Typical price rises by 1 a bar: (TP - mean) = 2, mean deviation = 1.2.
    expect(cciSeries(rising, 5)[7]).toBeCloseTo(2 / (0.015 * 1.2), 6);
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
