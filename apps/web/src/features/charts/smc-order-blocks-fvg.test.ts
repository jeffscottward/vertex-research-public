import { describe, expect, it } from "vitest";
import { detectSmcOrderBlocksFvg } from "./smc-order-blocks-fvg.ts";
import type { DisplayCandle } from "./types.ts";

const bar = (
  index: number,
  open: number,
  high: number,
  low: number,
  close: number
): DisplayCandle => ({
  close,
  high,
  id: `smc-${index}`,
  low,
  open,
  timestamp: 1_700_000_000_000 + index * 300_000,
  volume: 500,
});

describe("smc-order-blocks-fvg", () => {
  it("returns empty zones for short or invalid input", () => {
    const res = detectSmcOrderBlocksFvg([bar(0, 10, 11, 9, 10)]);
    expect(res.tradingAuthority).toBe(false);
    expect(res.orderBlocks).toEqual([]);
    expect(res.fairValueGaps).toEqual([]);
  });

  it("detects bullish FVG (unmitigated, partial, mitigated) and bullish OB + breaker flip", () => {
    const candles = [
      bar(0, 100, 101, 99, 100.5),
      bar(1, 100.5, 101, 99.5, 100),
      bar(2, 100.2, 100.5, 99.0, 99.2), // Bearish candle -> Bullish OB
      bar(3, 99.2, 106.0, 99.0, 105.5), // Strong bullish impulse breaking prior highs
      bar(4, 105.5, 108.0, 104.0, 107.5), // Leaves Bullish FVG [100.5, 104.0]
      bar(5, 107.5, 108.5, 103.5, 106.0), // Partially touches FVG [100.5, 104.0]
      bar(6, 106.0, 107.0, 105.0, 106.5),
    ];
    const partialRes = detectSmcOrderBlocksFvg(candles);
    expect(partialRes.fairValueGaps).toHaveLength(1);
    expect(partialRes.fairValueGaps[0]?.direction).toBe("bullish");
    expect(partialRes.fairValueGaps[0]?.status).toBe("partial");
    expect(partialRes.activeBullFvgCount).toBe(1);
    expect(partialRes.orderBlocks).toHaveLength(1);
    expect(partialRes.orderBlocks[0]?.direction).toBe("bullish");
    expect(partialRes.orderBlocks[0]?.status).toBe("unmitigated");
    expect(partialRes.orderBlocks[0]?.isBreaker).toBe(false);
    expect(partialRes.activeBullObCount).toBe(1);

    // Add an unmitigated check without bar 5 touch
    const unmitigatedRes = detectSmcOrderBlocksFvg(candles.slice(0, 5));
    expect(unmitigatedRes.fairValueGaps[0]?.status).toBe("unmitigated");

    // Now close decisively below OB low (99.0) -> mitigates FVG and flips OB to breaker
    const brokenRes = detectSmcOrderBlocksFvg([
      ...candles,
      bar(7, 106.5, 106.5, 97.0, 97.5),
    ]);
    expect(brokenRes.fairValueGaps[0]?.status).toBe("mitigated");
    expect(brokenRes.fairValueGaps[0]?.mitigatedIndex).toBe(7);
    expect(brokenRes.orderBlocks[0]?.status).toBe("mitigated");
    expect(brokenRes.orderBlocks[0]?.isBreaker).toBe(true);
    expect(brokenRes.activeBullObCount).toBe(0);
  });

  it("detects bearish FVG (partial & mitigated) and bearish OB + breaker flip, skipping duplicate/no-opposing OBs", () => {
    const candles = [
      bar(0, 100, 101, 99, 100),
      bar(1, 100, 101, 99.5, 100.2),
      bar(2, 100.2, 101.2, 100.0, 101.0), // Bullish candle -> Bearish OB
      bar(3, 101.0, 101.1, 94.0, 94.5), // Strong bearish displacement
      bar(4, 94.5, 96.0, 92.0, 92.5), // Bearish FVG [96.0, 100.0]
      bar(5, 92.5, 97.0, 92.0, 93.0), // Partially touches bearish FVG
      bar(6, 93.0, 94.0, 88.0, 88.5), // Second bearish impulse with no bullish candle in lookback (also tests duplicate OB guard)
      bar(7, 88.5, 102.5, 88.5, 102.0), // Closes above bearish OB high -> mitigates FVG & flips OB to breaker
    ];
    const res = detectSmcOrderBlocksFvg(candles);
    const bearFvg = res.fairValueGaps.find((g) => g.direction === "bearish");
    expect(bearFvg?.status).toBe("mitigated");
    expect(bearFvg?.mitigatedIndex).toBe(7);
    const bearOb = res.orderBlocks.find((b) => b.direction === "bearish");
    expect(bearOb?.barIndex).toBe(2);
    expect(bearOb?.isBreaker).toBe(true);

    // Partial bearish FVG before bar 7
    const beforeBreak = detectSmcOrderBlocksFvg(candles.slice(0, 6));
    expect(beforeBreak.fairValueGaps[0]?.status).toBe("partial");
    expect(beforeBreak.activeBearFvgCount).toBe(1);
    expect(beforeBreak.activeBearObCount).toBe(1);
  });

  it("handles impulses without opposing candles, tiny FVGs, or without range break", () => {
    const candles = [
      bar(0, 100, 115, 90, 104),
      bar(1, 104, 106, 90, 105),
      bar(2, 105, 107, 104, 106),
      bar(3, 106, 114, 106, 113.5), // Large bullish body but does not break bar 0 high (115)
      bar(4, 113.5, 113.5, 100, 101), // Large bearish body but does not break bar 0 low (90)
      bar(5, 101, 102, 100, 101.5),
      bar(6, 103.5, 104, 103.0, 103.5),
      bar(7, 103, 104, 102.05, 103.5), // Tiny bullish FVG (0.05) below minGapAtr threshold
      bar(8, 102.5, 102.95, 100, 101), // Tiny bearish FVG (0.05) below threshold
      bar(9, 101, 120, 101, 119),
    ];
    const res = detectSmcOrderBlocksFvg(candles, { minGapAtr: 2 });
    expect(res.fairValueGaps).toEqual([]);
    const noOpp = detectSmcOrderBlocksFvg([
      bar(0, 100, 102, 99, 101),
      bar(1, 101, 103, 100, 102),
      bar(2, 102, 104, 101, 103),
      bar(3, 103, 112, 103, 111), // Breaks range, but all prior candles bullish -> no opposing candle
    ]);
    expect(noOpp.orderBlocks).toEqual([]);
  });
});
