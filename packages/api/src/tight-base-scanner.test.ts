import { describe, expect, it } from "vitest";

import {
  detectLatestTightBase,
  evaluateTightBaseAt,
  resolveTightBaseOptions,
  scanTightBaseVolumeDryup,
  TIGHT_BASE_DEFAULTS,
  type TightBaseBar,
} from "./tight-base-scanner.ts";

const makeDay = (index: number): string =>
  new Date(Date.UTC(2026, 0, 2 + index)).toISOString().slice(0, 10);

const makeBar = (
  index: number,
  close: number,
  range: number,
  volume: number | null
): TightBaseBar => ({
  close,
  date: makeDay(index),
  high: close + range / 2,
  low: close - range / 2,
  volume,
});

const buildContractionSeries = (count = 55): TightBaseBar[] => {
  const bars: TightBaseBar[] = [];
  for (let i = 0; i < count; i += 1) {
    const close = 100 + i * 0.4;
    const isBase = i >= count - 5;
    bars.push(makeBar(i, close, isBase ? 1.0 : 4.0, isBase ? 400 : 1200));
  }
  return bars;
};

describe("resolveTightBaseOptions", () => {
  it("returns defaults when called with no options", () => {
    expect(resolveTightBaseOptions()).toEqual(TIGHT_BASE_DEFAULTS);
  });

  it("rejects invalid parameters", () => {
    expect(() => resolveTightBaseOptions({ baseBars: 2 })).toThrow(RangeError);
    expect(() => resolveTightBaseOptions({ baseBars: 5, lookback: 5 })).toThrow(
      RangeError
    );
    expect(() => resolveTightBaseOptions({ maxRangeRatio: 0 })).toThrow(
      RangeError
    );
    expect(() => resolveTightBaseOptions({ maxRangeRatio: 1.1 })).toThrow(
      RangeError
    );
    expect(() => resolveTightBaseOptions({ maxBaseWidthPct: 0 })).toThrow(
      RangeError
    );
    expect(() => resolveTightBaseOptions({ maxVolumeRatio: 0 })).toThrow(
      RangeError
    );
    expect(() => resolveTightBaseOptions({ maxVolumeRatio: 1.5 })).toThrow(
      RangeError
    );
    expect(() => resolveTightBaseOptions({ trendPeriod: 0 })).toThrow(
      RangeError
    );
    expect(() => resolveTightBaseOptions({ trendPeriod: 1.5 })).toThrow(
      RangeError
    );
  });

  it("accepts trendPeriod: null and custom valid overrides", () => {
    expect(
      resolveTightBaseOptions({
        baseBars: 4,
        lookback: 12,
        maxBaseWidthPct: 0.05,
        maxRangeRatio: 0.5,
        maxVolumeRatio: 0.6,
        requireUptrend: true,
        trendPeriod: null,
      })
    ).toEqual({
      baseBars: 4,
      lookback: 12,
      maxBaseWidthPct: 0.05,
      maxRangeRatio: 0.5,
      maxVolumeRatio: 0.6,
      requireUptrend: true,
      trendPeriod: null,
    });
  });
});

describe("tight-base-scanner", () => {
  it("detects a tight price base with contracting volume and uptrend alignment", () => {
    const bars = buildContractionSeries(55);
    const latest = detectLatestTightBase(bars);
    expect(latest.detected).toBe(true);
    expect(latest.reason).toBe("detected");
    expect(latest.aboveTrendMa).toBe(true);
    expect(latest.startDate).toBe(bars[50]?.date);
    expect(latest.endDate).toBe(bars[54]?.date);
    expect(latest.rangeRatio).toBeCloseTo(1 / 3.25, 5);
    expect(latest.volumeRatio).toBeCloseTo(400 / 1000, 5);
    expect(latest.baseWidthPct).toBeLessThan(0.08);
    expect(latest.baseHigh).toBeGreaterThan(latest.baseLow as number);
  });

  it("returns thresholds_not_met when range or volume does not contract or uptrend is required", () => {
    const wide = Array.from({ length: 25 }, (_, i) =>
      makeBar(i, 100, 4.0, 1000)
    );
    const wideResult = detectLatestTightBase(wide);
    expect(wideResult.detected).toBe(false);
    expect(wideResult.reason).toBe("thresholds_not_met");
    expect(wideResult.aboveTrendMa).toBeNull();

    // Downtrending tight base fails when requireUptrend is true
    const down: TightBaseBar[] = [];
    for (let i = 0; i < 55; i += 1) {
      const close = 200 - i * 0.5;
      const isBase = i >= 50;
      down.push(makeBar(i, close, isBase ? 1.0 : 4.0, isBase ? 300 : 1200));
    }
    const downFlag = detectLatestTightBase(down, { requireUptrend: true });
    expect(downFlag.aboveTrendMa).toBe(false);
    expect(downFlag.detected).toBe(false);
    expect(downFlag.reason).toBe("thresholds_not_met");
  });

  it("handles insufficient bars, empty input, and out-of-range indices", () => {
    expect(detectLatestTightBase([]).reason).toBe("insufficient_bars");
    const short = Array.from({ length: 10 }, (_, i) => makeBar(i, 100, 2, 500));
    expect(detectLatestTightBase(short).reason).toBe("insufficient_bars");
    expect(evaluateTightBaseAt(short, -1).reason).toBe("insufficient_bars");
    expect(evaluateTightBaseAt(short, 100).reason).toBe("insufficient_bars");
  });

  it("enforces deterministic failure precedence: invalid_ohlc -> missing_volume -> flat_range", () => {
    const base = buildContractionSeries(25);
    // invalid OHLC (close above high) takes precedence even when volume is also missing
    const badOhlc = base.map((b, i) =>
      i === 24 ? { ...b, close: b.high + 5, volume: null } : b
    );
    expect(detectLatestTightBase(badOhlc).reason).toBe("invalid_ohlc");

    // missing or negative volume
    const missingVol = base.map((b, i) =>
      i === 24 ? { ...b, volume: null } : b
    );
    expect(detectLatestTightBase(missingVol).reason).toBe("missing_volume");
    const negativeVol = base.map((b, i) =>
      i === 24 ? { ...b, volume: -1 } : b
    );
    expect(detectLatestTightBase(negativeVol).reason).toBe("missing_volume");

    // all-zero volume
    const zeroVol = base.map((b) => ({ ...b, volume: 0 }));
    expect(detectLatestTightBase(zeroVol).reason).toBe("missing_volume");

    // flat range (zero high-low across lookback) with positive volume
    const flatRange = Array.from({ length: 25 }, (_, i) =>
      makeBar(i, 100, 0, 1000)
    );
    expect(detectLatestTightBase(flatRange).reason).toBe("flat_range");
  });

  it("handles non-finite close in trend SMA calculation and huge price values safely", () => {
    const bars = buildContractionSeries(25);
    const withEarlyNaN: TightBaseBar[] = [
      { close: Number.NaN, date: makeDay(0), high: 101, low: 99, volume: 1000 },
      ...bars.slice(1),
    ];
    const result = detectLatestTightBase(withEarlyNaN, {
      lookback: 20,
      trendPeriod: 10,
    });
    expect(result.detected).toBe(true);
    expect(result.aboveTrendMa).toBeNull();

    // Very large prices that overflow 1e6 scaling stay finite without turning into Infinity
    const huge = Array.from({ length: 25 }, (_, i) => ({
      close: 1e306,
      date: makeDay(i),
      high: i >= 20 ? 1.001e306 : 1.05e306,
      low: i >= 20 ? 0.999e306 : 0.95e306,
      volume: i >= 20 ? 300 : 1200,
    }));
    const hugeResult = detectLatestTightBase(huge, { trendPeriod: null });
    expect(hugeResult.detected).toBe(true);
    expect(Number.isFinite(hugeResult.baseHigh)).toBe(true);
  });

  it("scans every bar chronologically with scanTightBaseVolumeDryup", () => {
    const bars = buildContractionSeries(25);
    const series = scanTightBaseVolumeDryup(bars, { trendPeriod: null });
    expect(series).toHaveLength(25);
    expect(
      series.slice(0, 19).every((s) => s.reason === "insufficient_bars")
    ).toBe(true);
    expect(series.at(-1)?.detected).toBe(true);
    expect(series.at(-1)).toEqual(
      evaluateTightBaseAt(bars, 24, { trendPeriod: null })
    );
  });
});
