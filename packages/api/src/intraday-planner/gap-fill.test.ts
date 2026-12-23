import { describe, expect, it } from "vitest";

import { dailyColumns as daily, type Ohlc } from "./bars.test-support.ts";
import {
  gapBucketOf,
  gapFillStatistics as statistics,
  gapRowOf,
  historyStart,
} from "./gap-fill.ts";
import { mean, median, wilsonRate } from "./statistics.ts";

/** Statistics up to a day after every bar here, unless a test sets the planned day. */
const gapFillStatistics = (
  bars: Parameters<typeof statistics>[0],
  from: string,
  before = "2027-01-01"
) => statistics(bars, from, before);

const PRIOR: Ohlc = [100, 100, 100, 100];

describe("statistics", () => {
  it("gives the Wilson 95% interval of a rate", () => {
    const rate = wilsonRate(8, 10);
    expect(rate?.rate).toBe(0.8);
    // Published Wilson interval for 8 of 10: 0.4902 to 0.9433.
    expect(rate?.low).toBeCloseTo(0.4902, 3);
    expect(rate?.high).toBeCloseTo(0.9433, 3);
    expect(wilsonRate(0, 3)).toMatchObject({ low: 0, rate: 0 });
    expect(wilsonRate(3, 3)).toMatchObject({ high: 1, rate: 1 });
    expect(wilsonRate(0, 0)).toBeNull();
  });

  it("averages and takes the middle, with null for nothing", () => {
    expect([mean([]), median([])]).toEqual([null, null]);
    expect([mean([1, 2, 6]), median([6, 1, 2])]).toEqual([3, 2]);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

describe("gap buckets", () => {
  it("includes the lower edge, excludes the upper one, and refuses flat and suspect gaps", () => {
    expect(
      [0.099, 0.1, -0.25, 0.5, -1, 2, 4, -39.9, 40, -50].map(gapBucketOf)
    ).toEqual([
      null,
      "0.1-0.25",
      "0.25-0.5",
      "0.5-1",
      "1-2",
      "2-4",
      "4+",
      "4+",
      null,
      null,
    ]);
  });
});

describe("gap-fill statistics", () => {
  it("counts same-day fills, closes beyond the open and the extension by direction", () => {
    const result = gapFillStatistics(
      daily([
        PRIOR,
        // Up 1.5%: trades back to 100, closes under its open.
        [101.5, 103, 100, 101],
        PRIOR, // down 0.99% open, no fill: high 100 is under 101
        // Up 1.5%: never back to 100, closes over its open.
        [101.5, 104.545, 101, 104],
        [104, 104, 104, 104],
      ]),
      "2026-10-01"
    );
    const up = result?.rows.find(
      (row) => row.direction === "up" && row.bucket === "1-2"
    );
    expect(up).toMatchObject({
      continued: { rate: 0.5 },
      count: 2,
      filledSameDay: { rate: 0.5 },
      filledWithin5: null,
    });
    // Highs 1.478% and 3% above the opens.
    expect(up?.medianExtensionPct).toBeCloseTo(2.239, 2);
    const down = result?.rows.find(
      (row) => row.direction === "down" && row.bucket === "0.5-1"
    );
    expect(down).toMatchObject({
      continued: { rate: 0 },
      count: 1,
      filledSameDay: { rate: 0 },
      medianExtensionPct: 0,
    });
    expect(result).toMatchObject({
      excluded: 0,
      flat: 1,
      from: "2026-10-06",
      sessions: 4,
      to: "2026-10-09",
    });
    expect(result?.rows).toHaveLength(12);
  });

  it("counts a fill within five sessions only for gaps with five sessions of bars", () => {
    const open: Ohlc = [102, 102.5, 101.9, 102];
    const back: Ohlc = [102, 102, 99.5, 102];
    const fifth = gapFillStatistics(
      daily([PRIOR, open, open, open, open, back]),
      "2026-10-01"
    );
    const rowOf = (result: typeof fifth) => gapRowOf(result?.rows ?? [], 2);
    expect(rowOf(fifth)).toMatchObject({
      count: 1,
      filledSameDay: { rate: 0 },
      filledWithin5: { rate: 1 },
    });
    // The fill on the sixth session is too late.
    expect(
      rowOf(
        gapFillStatistics(
          daily([PRIOR, open, open, open, open, open, back]),
          "2026-10-01"
        )
      )
    ).toMatchObject({ filledWithin5: { rate: 0 } });
  });

  it("leaves the planned session out, whose bar may still be forming", () => {
    const bars = daily([PRIOR, [103, 104, 99, 100], [103, 104, 102, 103]]);
    const all = gapFillStatistics(bars, "2026-10-01");
    expect(gapRowOf(all?.rows ?? [], 3)?.count).toBe(2);
    const planned = gapFillStatistics(bars, "2026-10-01", "2026-10-07");
    expect(gapRowOf(planned?.rows ?? [], 3)?.count).toBe(1);
    expect(planned?.to).toBe("2026-10-06");
  });

  it("needs five sessions in a row for the five-session fill", () => {
    const open: Ohlc = [102, 102.5, 101.9, 102];
    const bars = daily([PRIOR, open, open, open, open, [102, 102, 99, 102]]);
    // The fifth bar comes a month later.
    bars.t[5] = Date.parse("2026-11-12");
    const row = gapRowOf(gapFillStatistics(bars, "2026-10-01")?.rows ?? [], 2);
    expect(row).toMatchObject({ count: 1, filledWithin5: null });
  });

  it("fills a gap down when the high reaches the prior close", () => {
    const result = gapFillStatistics(
      daily([PRIOR, [98.5, 100, 98, 98.2]]),
      "2026-10-01"
    );
    expect(gapRowOf(result?.rows ?? [], -1.5)).toMatchObject({
      continued: { rate: 1 },
      count: 1,
      filledSameDay: { rate: 1 },
    });
  });

  it("leaves out suspected splits, days after a missing session and days before the window", () => {
    const bars = daily([PRIOR, [50, 51, 49, 50], PRIOR, PRIOR]);
    expect(gapFillStatistics(bars, "2026-10-01")).toMatchObject({
      excluded: 2,
      flat: 1,
      sessions: 3,
    });
    expect(gapFillStatistics(bars, "2026-10-08")).toMatchObject({
      excluded: 0,
      sessions: 1,
    });
    expect(gapFillStatistics(bars, "2026-10-09")).toBeNull();
    const [first, , third] = [...bars.t];
    const holed = {
      ...bars,
      t: Float64Array.from([first as number, third as number]),
    };
    expect(gapFillStatistics(holed, "2026-10-01")).toBeNull();
  });

  it("finds the row of a gap and the start of the history", () => {
    expect(gapRowOf([], 1)).toBeNull();
    expect(historyStart(new Date("2026-12-23T12:00:00Z"), 1)).toBe(
      "2025-12-23"
    );
  });
});
