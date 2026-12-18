import { describe, expect, it } from "vitest";
import { computeMeasurement, formatDurationMs } from "./measure-ruler.ts";
import type { DisplayCandle } from "./types.ts";

const DAY = 86_400_000;
const BASE = Date.UTC(2026, 5, 1);

const bar = (
  dayOffset: number,
  close: number,
  volume?: number
): DisplayCandle => ({
  close,
  high: close + 2,
  id: `b-${dayOffset}`,
  low: close - 2,
  open: close,
  timestamp: BASE + dayOffset * DAY,
  ...(volume === undefined ? {} : { volume }),
});

describe("formatDurationMs", () => {
  it("formats sub-minute, minutes, hours, and days cleanly", () => {
    expect(formatDurationMs(-500)).toBe("0m");
    expect(formatDurationMs(30_000)).toBe("0m");
    expect(formatDurationMs(45 * 60_000)).toBe("45m");
    expect(formatDurationMs(2 * 3_600_000)).toBe("2h");
    expect(formatDurationMs(3 * 3_600_000 + 15 * 60_000)).toBe("3h 15m");
    expect(formatDurationMs(2 * DAY)).toBe("2d");
    expect(formatDurationMs(2 * DAY + 6 * 3_600_000)).toBe("2d 6h");
    expect(formatDurationMs(14 * DAY + 5 * 3_600_000)).toBe("14d");
  });
});

describe("computeMeasurement", () => {
  it("returns null on empty candles or invalid points", () => {
    expect(
      computeMeasurement(
        [],
        { timestamp: BASE, value: 100 },
        { timestamp: BASE + DAY, value: 110 }
      )
    ).toBeNull();
    expect(
      computeMeasurement(
        [bar(0, 100, 1000)],
        { timestamp: BASE, value: Number.NaN },
        { timestamp: BASE, value: 100 }
      )
    ).toBeNull();
    expect(
      computeMeasurement(
        [bar(0, 100, 1000)],
        { timestamp: 1.5, value: 100 },
        { timestamp: BASE, value: 100 }
      )
    ).toBeNull();
  });

  it("computes forward and backward swings with inclusive bar count and cumulative volume", () => {
    const candles = [
      bar(0, 100, 1000),
      bar(1, 105, 1500),
      bar(2, 112, 2000),
      bar(3, 120, 2500),
    ];
    const up = computeMeasurement(
      candles,
      { timestamp: BASE, value: 100 },
      { timestamp: BASE + 2 * DAY, value: 112 }
    );
    expect(up).toEqual({
      barCount: 3,
      cumulativeVolume: 4500,
      durationLabel: "2d",
      endPrice: 112,
      endTimestamp: BASE + 2 * DAY,
      percentChange: 12,
      priceDelta: 12,
      startPrice: 100,
      startTimestamp: BASE,
    });

    const back = computeMeasurement(
      candles,
      { timestamp: BASE + 3 * DAY, value: 120 },
      { timestamp: BASE + DAY, value: 105 }
    );
    expect(back?.barCount).toBe(3);
    expect(back?.priceDelta).toBe(-15);
    expect(back?.percentChange).toBeCloseTo(-12.5);
    expect(back?.cumulativeVolume).toBe(6000);
  });

  it("returns null percentChange when startPrice <= 0 and null cumulativeVolume when volume is missing or out of range", () => {
    const partialVol = [bar(0, 100, 1000), bar(1, 105)];
    const m1 = computeMeasurement(
      partialVol,
      { timestamp: BASE, value: 0 },
      { timestamp: BASE + DAY, value: 105 }
    );
    expect(m1?.percentChange).toBeNull();
    expect(m1?.cumulativeVolume).toBeNull();
    expect(m1?.barCount).toBe(2);

    const outside = computeMeasurement(
      partialVol,
      { timestamp: BASE + 10 * DAY, value: 100 },
      { timestamp: BASE + 12 * DAY, value: 110 }
    );
    expect(outside?.barCount).toBe(0);
    expect(outside?.cumulativeVolume).toBeNull();
  });
});
