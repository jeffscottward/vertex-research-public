import { describe, expect, it } from "vitest";
import { detectMultiOscDivergence } from "./multi-osc-divergence.ts";
import type { DisplayCandle } from "./types.ts";

const makeSeries = (
  closes: readonly number[],
  volumes?: readonly number[]
): DisplayCandle[] =>
  closes.map((close, index) => {
    const open = index === 0 ? close : (closes[index - 1] ?? close);
    const vol = volumes?.[index];
    return {
      close,
      high: Math.max(open, close) + 1.2,
      id: `div-${index}`,
      low: Math.min(open, close) - 1.2,
      open,
      timestamp: 1_700_000_000_000 + index * 300_000,
      ...(vol === undefined ? {} : { volume: vol }),
    };
  });

describe("multi-osc-divergence", () => {
  it("returns empty output for short or invalid candles", () => {
    const res = detectMultiOscDivergence([]);
    expect(res.tradingAuthority).toBe(false);
    expect(res.divergences).toEqual([]);
    expect(res.volumeOscillator).toBe("CCI");
  });

  it("detects multi-oscillator regular bullish divergence using OBV when volume is present", () => {
    // Warmup plateau (~35 bars) -> sharp capitulation low (low 1) -> bounce -> slower lower low (low 2) with rising RSI/MACD/Stoch/OBV
    const closes: number[] = [];
    const vols: number[] = [];
    for (let i = 0; i < 32; i += 1) {
      closes.push(120 + (i % 2 === 0 ? 0.5 : -0.5));
      vols.push(100);
    }
    // Sharp drop to low 1 (88) on heavy sell volume
    closes.push(115, 108, 100, 92, 88, 94, 101, 106, 108);
    vols.push(200, 300, 400, 500, 600, 800, 900, 900, 500);
    // Gradual drift to a slightly lower low 2 (86) on tiny volume so OBV, RSI, MACD hist, Stoch are higher
    closes.push(106, 104, 102, 99, 96, 93, 90, 86, 92, 98, 104);
    vols.push(40, 40, 40, 40, 40, 40, 40, 40, 400, 500, 600);

    const res = detectMultiOscDivergence(makeSeries(closes, vols));
    expect(res.tradingAuthority).toBe(false);
    expect(res.volumeOscillator).toBe("OBV");
    const regBull = res.divergences.find(
      (d) => d.direction === "bullish" && d.kind === "regular"
    );
    expect(regBull).toBeDefined();
    expect(regBull?.confirmations).toBeGreaterThanOrEqual(2);
    expect(res.multiConfluenceCount).toBeGreaterThanOrEqual(1);
  });

  it("detects regular bearish divergence and falls back to CCI when volume is absent", () => {
    // Warmup -> sharp rally high 1 (132) -> pullback -> slower slightly higher high 2 (134)
    const closes: number[] = [];
    for (let i = 0; i < 32; i += 1) {
      closes.push(100 + (i % 2 === 0 ? 0.4 : -0.4));
    }
    closes.push(106, 114, 122, 130, 132, 124, 118, 115, 116);
    closes.push(118, 121, 124, 127, 130, 132, 134, 128, 122, 116);

    const res = detectMultiOscDivergence(makeSeries(closes));
    expect(res.volumeOscillator).toBe("CCI");
    const regBear = res.divergences.find(
      (d) => d.direction === "bearish" && d.kind === "regular"
    );
    expect(regBear).toBeDefined();
    expect(regBear?.confirmations).toBeGreaterThanOrEqual(2);
    expect(["multi", "strong"]).toContain(regBear?.tier);
  });

  it("detects hidden divergences, single-tier option, equal-price skip, and separation bounds", () => {
    // Early pivots during oscillator warmup (bars 2..10 where MACD/RSI/CCI are null)
    const closes: number[] = [
      102, 100, 96, 101, 105, 102, 95, 100, 106, 103, 100,
    ];
    for (let i = 0; i < 20; i += 1) {
      closes.push(100 + Math.sin(i * 0.5) * 2);
    }
    closes.push(
      110,
      118,
      126,
      130,
      125,
      120,
      116,
      112,
      115,
      119,
      124,
      128,
      126,
      119,
      114,
      118,
      122,
      126,
      124,
      122,
      120,
      122,
      124,
      120,
      118
    );
    // Add equal lows and equal highs at the tail to cover equal-price null branch
    closes.push(114, 118, 122, 124, 120, 114, 118, 122);

    const res = detectMultiOscDivergence(makeSeries(closes), {
      maxSeparationBars: 12,
      minConfirmations: 1,
      minSeparationBars: 3,
    });
    expect(res.divergences.some((d) => d.kind === "hidden")).toBe(true);
    for (const d of res.divergences) {
      expect(d.confirmations).toBe(d.oscillators.length);
      expect(d.tier).toBe(
        d.confirmations === 1
          ? "single"
          : d.confirmations === 2
            ? "multi"
            : "strong"
      );
    }
    expect(new Set(res.divergences.map((d) => d.tier)).size).toBe(3);

    // Narrow maxSeparationBars skips wide pairs
    const strict = detectMultiOscDivergence(makeSeries(closes), {
      maxSeparationBars: 1,
      minSeparationBars: 2,
    });
    expect(strict.divergences).toEqual([]);
  });

  it("compares with the nearest swing that is far enough, not only the last one", () => {
    // Capitulation low at 36, then a wobble low at 45 and a lower low at 48.
    const closes = Array.from(
      { length: 32 },
      (_, i) => 120 + (i % 2 === 0 ? 0.5 : -0.5)
    );
    closes.push(112, 104, 96, 90, 86, 91, 97, 101, 103, 101, 98, 94, 90, 87);
    closes.push(88.5, 88, 85.5, 89, 93, 97);
    const pairs = (maxSeparationBars: number) =>
      detectMultiOscDivergence(makeSeries(closes), {
        maxSeparationBars,
        minConfirmations: 1,
      })
        .divergences.filter((d) => d.direction === "bullish")
        .map((d) => [d.startIndex, d.endIndex, d.kind]);
    expect(pairs(60)).toContainEqual([36, 48, "regular"]);
    expect(pairs(8)).not.toContainEqual([36, 48, "regular"]);
  });

  it("ignores a shallower low right after a deeper one", () => {
    const closes = Array.from(
      { length: 32 },
      (_, i) => 120 + (i % 2 === 0 ? 0.5 : -0.5)
    );
    // Lows at 36 (86), 45 (84) and 49 (85): the last is part of the swing at 45.
    closes.push(112, 104, 96, 90, 86, 91, 97, 101, 103, 101, 98, 94, 90, 84);
    closes.push(88, 91, 88, 85, 89, 93, 97);
    const pairs = detectMultiOscDivergence(makeSeries(closes), {
      minConfirmations: 0,
      minSeparationBars: 6,
    })
      .divergences.filter((d) => d.direction === "bullish" && d.startIndex > 30)
      .map((d) => [d.startIndex, d.endIndex]);
    expect(pairs).toEqual([[36, 45]]);
  });

  it("needs an earlier swing at the minimum distance", () => {
    // The first two lows are 3 bars apart, and no older low exists.
    const closes = [104, 102, 100, 103, 101, 99, 103, 106, 108, 110];
    for (let i = 0; i < 20; i += 1) closes.push(111 + i);
    const res = detectMultiOscDivergence(makeSeries(closes), {
      minConfirmations: 0,
      minSeparationBars: 5,
    });
    expect(res.divergences).toEqual([]);
  });
});
