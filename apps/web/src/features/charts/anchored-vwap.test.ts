import { describe, expect, it } from "vitest";

import {
  type AnchoredVwapBar,
  anchoredVwap,
  inferAnchoredVwapTimeZone,
  nyCalendarDate,
  resolveAnchorIndex,
  summarizeAnchoredVwap,
} from "./anchored-vwap.ts";

const makeBar = (
  isoUtc: string,
  high: number,
  low: number,
  close: number,
  volume?: number
): AnchoredVwapBar => ({
  close,
  high,
  low,
  timestamp: Date.parse(isoUtc),
  ...(volume === undefined ? {} : { volume }),
});

describe("anchoredVwap", () => {
  it("matches hand-computed typical-price cumulative VWAP and handles zero/missing volume", () => {
    const bars: AnchoredVwapBar[] = [
      makeBar("2026-01-02T21:00:00Z", 12, 6, 9, 100), // tp 9
      makeBar("2026-01-05T21:00:00Z", 15, 9, 12, 0), // tp 12, zero vol
      makeBar("2026-01-06T21:00:00Z", 21, 15, 18, 200), // tp 18
      makeBar("2026-01-07T21:00:00Z", 24, 18, 21, 100), // tp 21
    ];
    const line = anchoredVwap(bars, 1);
    expect(line[0]).toBeNull();
    expect(line[1]).toBeNull();
    expect(line[2]).toBeCloseTo(18, 12);
    expect(line[3]).toBeCloseTo((18 * 200 + 21 * 100) / 300, 12);
    expect(anchoredVwap([], 0)).toEqual([]);
  });

  it("handles undefined and non-finite volume without dividing by zero", () => {
    const bars: AnchoredVwapBar[] = [
      makeBar("2026-01-02T21:00:00Z", 10, 8, 9),
      makeBar("2026-01-05T21:00:00Z", 11, 9, 10, Number.NaN),
    ];
    expect(anchoredVwap(bars, 0)).toEqual([null, null]);
  });

  it("validates anchorIndex and negative volume", () => {
    const one = [makeBar("2026-01-02T21:00:00Z", 10, 8, 9, 100)];
    expect(() => anchoredVwap(one, 0.5)).toThrow(RangeError);
    expect(() => anchoredVwap([], 1)).toThrow(RangeError);
    expect(() => anchoredVwap(one, -1)).toThrow(RangeError);
    expect(() => anchoredVwap(one, 1)).toThrow(RangeError);
    expect(() =>
      anchoredVwap([makeBar("2026-01-02T21:00:00Z", 10, 8, 9, -5)], 0)
    ).toThrow(RangeError);
  });
});

describe("nyCalendarDate and resolveAnchorIndex", () => {
  it("converts timestamps using America/New_York calendar boundaries", () => {
    // 2026-01-01T02:00:00Z is still 2025-12-31 21:00 EST in New York
    expect(nyCalendarDate(Date.parse("2026-01-01T02:00:00Z"))).toBe(
      "2025-12-31"
    );
    expect(nyCalendarDate(Date.parse("2026-01-02T21:00:00Z"))).toBe(
      "2026-01-02"
    );
    expect(nyCalendarDate(undefined)).toBeNull();
    expect(nyCalendarDate(Number.NaN)).toBeNull();
  });

  it("resolves YTD across a year boundary, flags partialYear after Jan 10, and falls back without timestamps", () => {
    const crossYear = [
      makeBar("2025-12-31T21:00:00Z", 100, 98, 99, 100),
      makeBar("2026-01-01T02:00:00Z", 101, 99, 100, 100), // still 2025-12-31 NY
      makeBar("2026-01-02T21:00:00Z", 102, 100, 101, 100),
    ];
    expect(resolveAnchorIndex(crossYear, { kind: "ytd" })).toEqual({
      anchorDate: "2026-01-02",
      anchorIndex: 2,
      partialYear: false,
      status: "ok",
    });

    const partial = [
      makeBar("2026-03-02T21:00:00Z", 100, 98, 99, 100),
      makeBar("2026-03-03T21:00:00Z", 102, 99, 101, 100),
    ];
    expect(resolveAnchorIndex(partial, { kind: "ytd" })).toEqual({
      anchorDate: "2026-03-02",
      anchorIndex: 0,
      partialYear: true,
      status: "ok",
    });

    const noTs: AnchoredVwapBar[] = [
      { close: 10, high: 11, low: 9, volume: 5 },
    ];
    expect(resolveAnchorIndex(noTs, { kind: "ytd" })).toEqual({
      anchorDate: null,
      anchorIndex: 0,
      partialYear: false,
      status: "ok",
    });

    expect(resolveAnchorIndex([], { kind: "ytd" })).toEqual({
      anchorDate: null,
      anchorIndex: null,
      partialYear: false,
      status: "no_bars",
    });
  });

  it("resolves swingLow and swingHigh with earliest-bar tie-breaking", () => {
    const bars = [
      makeBar("2026-01-02T21:00:00Z", 110, 95, 100, 100),
      makeBar("2026-01-05T21:00:00Z", 120, 90, 105, 100),
      makeBar("2026-01-06T21:00:00Z", 120, 90, 110, 100),
    ];
    expect(resolveAnchorIndex(bars, { kind: "swingLow" }).anchorIndex).toBe(1);
    expect(resolveAnchorIndex(bars, { kind: "swingHigh" }).anchorIndex).toBe(1);
  });

  it("resolves custom anchor dates and rejects invalid or out-of-range dates", () => {
    const bars = [
      makeBar("2026-01-02T21:00:00Z", 100, 98, 99, 100),
      makeBar("2026-01-05T21:00:00Z", 105, 100, 104, 100),
    ];
    expect(
      resolveAnchorIndex(bars, { date: "2026-01-03", kind: "custom" })
    ).toEqual({
      anchorDate: "2026-01-05",
      anchorIndex: 1,
      partialYear: false,
      status: "ok",
    });
    expect(
      resolveAnchorIndex(bars, { date: "2026-02-01", kind: "custom" }).status
    ).toBe("anchor_not_in_range");
    expect(
      resolveAnchorIndex(bars, { date: "not-a-date", kind: "custom" }).status
    ).toBe("anchor_not_in_range");
  });

  it("uses UTC for UTC-midnight daily/weekly/monthly bars so dates never shift 1 day early", () => {
    const dailyUtcBars = [
      makeBar("2025-12-31T00:00:00Z", 100, 98, 99, 100),
      makeBar("2026-01-01T00:00:00Z", 102, 99, 101, 100),
      makeBar("2026-01-06T00:00:00Z", 106, 100, 105, 100),
    ];
    expect(inferAnchoredVwapTimeZone(dailyUtcBars)).toBe("UTC");
    expect(
      inferAnchoredVwapTimeZone([
        { close: 100, high: 101, low: 99, volume: 10 },
      ])
    ).toBe("America/New_York");
    expect(resolveAnchorIndex(dailyUtcBars, { kind: "ytd" })).toEqual({
      anchorDate: "2026-01-01",
      anchorIndex: 1,
      partialYear: false,
      status: "ok",
    });
    // Selecting the exact latest daily bar date must anchor on that bar, not anchor_not_in_range
    expect(
      resolveAnchorIndex(dailyUtcBars, { date: "2026-01-06", kind: "custom" })
    ).toEqual({
      anchorDate: "2026-01-06",
      anchorIndex: 2,
      partialYear: false,
      status: "ok",
    });
    // Explicit override to America/New_York works when requested
    expect(
      resolveAnchorIndex(dailyUtcBars, { kind: "ytd" }, "America/New_York")
        .anchorDate
    ).toBe("2026-01-05");
  });
});

describe("summarizeAnchoredVwap", () => {
  it("reports above/below/at positions, reclaim transitions, and safe sanitization", () => {
    const reclaimBars = [
      makeBar("2026-01-02T21:00:00Z", 104, 96, 100, 100), // tp 100 -> avwap 100
      makeBar("2026-01-05T21:00:00Z", 100, 96, 98, 100), // tp 98 -> avwap 99, close 98 <= 99
      makeBar("2026-01-06T21:00:00Z", 106, 99, 105, 100), // tp 103.33 -> avwap ~100.44, close 105 > avwap
    ];
    const reclaimed = summarizeAnchoredVwap(reclaimBars, { kind: "ytd" });
    expect(reclaimed.status).toBe("ok");
    expect(reclaimed.position).toBe("above");
    expect(reclaimed.reclaimed).toBe(true);
    expect(reclaimed.distancePct).toBeGreaterThan(0);

    const below = summarizeAnchoredVwap(reclaimBars.slice(0, 2), {
      kind: "ytd",
    });
    expect(below.position).toBe("below");
    expect(below.reclaimed).toBe(false);

    const atBar = summarizeAnchoredVwap(
      [makeBar("2026-01-02T21:00:00Z", 100, 100, 100, 50)],
      { kind: "ytd" }
    );
    expect(atBar.position).toBe("at");
    expect(atBar.distancePct).toBe(0);
    expect(atBar.reclaimed).toBe(false);

    const zeroAvwap = summarizeAnchoredVwap(
      [makeBar("2026-01-02T21:00:00Z", 0, 0, 0, 50)],
      { kind: "ytd" }
    );
    expect(zeroAvwap.distancePct).toBeNull();
    expect(zeroAvwap.position).toBeNull();

    const dirtyVol = summarizeAnchoredVwap(
      [makeBar("2026-01-02T21:00:00Z", 100, 98, 99, -10)],
      { kind: "ytd" }
    );
    expect(dirtyVol.status).toBe("no_volume");
    expect(dirtyVol.avwap).toBeNull();

    const empty = summarizeAnchoredVwap([], { kind: "ytd" });
    expect(empty.status).toBe("no_bars");
    expect(empty.close).toBeNull();

    const outOfRange = summarizeAnchoredVwap(reclaimBars, {
      date: "2027-01-01",
      kind: "custom",
    });
    expect(outOfRange.status).toBe("anchor_not_in_range");
    expect(outOfRange.line).toEqual([null, null, null]);
    expect(outOfRange.close).toBe(105);
  });
});
