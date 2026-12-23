import { describe, expect, it } from "vitest";
import { detectMtfMarketStructure } from "./mtf-market-structure.ts";
import type { DisplayCandle } from "./types.ts";

const makeWave = (
  closes: readonly number[],
  stepMs = 300_000
): DisplayCandle[] =>
  closes.map((close, index) => {
    const open = index === 0 ? close : (closes[index - 1] ?? close);
    return {
      close,
      high: Math.max(open, close) + 1.5,
      id: `w-${index}`,
      low: Math.min(open, close) - 1.5,
      open,
      timestamp: 1_700_000_000_000 + index * stepMs,
      volume: 1000,
    };
  });

describe("mtf-market-structure", () => {
  it("returns insufficient result for empty or invalid candles", () => {
    const empty = detectMtfMarketStructure([]);
    expect(empty.tradingAuthority).toBe(false);
    expect(empty.alignment).toBe("insufficient");
    expect(empty.confluenceScore).toBe(0);
    expect(empty.ltf.breaks).toEqual([]);
  });

  it("detects HH/HL bullish structure, BOS, and aligned bullish confluence", () => {
    // Rising zigzag across 120 bars so LTF, MTF (4x), and HTF (12x) all trend up.
    const closes: number[] = [];
    for (let i = 0; i < 120; i += 1) {
      const trend = 100 + i * 0.8;
      const cycle = Math.sin((i / 6) * Math.PI) * 6;
      const macro = Math.sin((i / 24) * Math.PI) * 14;
      closes.push(Number((trend + cycle + macro).toFixed(2)));
    }
    const result = detectMtfMarketStructure(makeWave(closes));
    expect(result.tradingAuthority).toBe(false);
    expect(result.ltf.bias).toBe("bullish");
    expect(result.ltf.swings.some((s) => s.label === "HH")).toBe(true);
    expect(result.ltf.swings.some((s) => s.label === "HL")).toBe(true);
    expect(result.ltf.breaks.some((b) => b.kind === "BOS")).toBe(true);
    expect(result.alignment).toBe("aligned_bullish");
    expect(result.confluenceScore).toBeGreaterThan(0);
  });

  it("detects bearish reversal CHoCH, requires >=2 directional tiers for alignment, and detects aligned bearish structure", () => {
    // Short 30-bar series has only LTF directional (MTF/HTF ranging) -> insufficient alignment
    const shortReversal = [
      100, 102, 105, 108, 106, 104, 105, 109, 113, 116, 114, 111, 112, 115, 112,
      108, 104, 100, 103, 105, 101, 96, 92, 88, 91, 93, 87, 82, 78, 74,
    ];
    const shortRes = detectMtfMarketStructure(makeWave(shortReversal));
    expect(shortRes.ltf.bias).toBe("bearish");
    expect(shortRes.ltf.breaks.some((b) => b.kind === "CHoCH")).toBe(true);
    expect(shortRes.ltf.swings.some((s) => s.label === "LH")).toBe(true);
    expect(shortRes.ltf.swings.some((s) => s.label === "LL")).toBe(true);
    expect(shortRes.alignment).toBe("insufficient");

    // 120-bar falling zigzag gives bearish LTF, MTF, and HTF -> aligned_bearish
    const bearCloses: number[] = [];
    for (let i = 0; i < 120; i += 1) {
      const trend = 260 - i * 0.8;
      const cycle = Math.sin((i / 6) * Math.PI) * 6;
      const macro = Math.sin((i / 24) * Math.PI) * 14;
      bearCloses.push(Number((trend + cycle + macro).toFixed(2)));
    }
    const bearRes = detectMtfMarketStructure(makeWave(bearCloses));
    expect(bearRes.ltf.bias).toBe("bearish");
    expect(bearRes.alignment).toBe("aligned_bearish");
  });

  it("detects bullish CHoCH after a bearish leg and reports mixed alignment with external HTF bars", () => {
    // Downtrend followed by strong bullish reversal (triggers bearish BOS then bullish CHoCH)
    const ltfCloses = [
      120, 118, 115, 112, 114, 116, 113, 109, 105, 102, 104, 107, 105, 103, 106,
      110, 114, 118, 122, 125,
    ];
    // External HTF trending strictly down while LTF turns bullish => mixed
    const htfCloses = [
      150, 148, 144, 140, 143, 145, 141, 136, 132, 128, 131, 133, 127, 122, 118,
    ];
    const base = makeWave(ltfCloses, 300_000);
    const mtfExt = makeWave(ltfCloses, 300_000);
    const htfExt = makeWave(htfCloses, 600_000);
    const result = detectMtfMarketStructure(base, {
      htfCandles: htfExt,
      mtfCandles: mtfExt,
    });
    expect(result.ltf.bias).toBe("bullish");
    expect(
      result.ltf.breaks.some(
        (b) => b.kind === "CHoCH" && b.direction === "bullish"
      )
    ).toBe(true);
    expect(result.htf.bias).toBe("bearish");
    expect(result.alignment).toBe("mixed");
    expect(result.confluenceScore).toBe(67);
  });

  it("returns insufficient when flat bars produce no structure breaks", () => {
    const flat = makeWave(Array.from({ length: 12 }, () => 100));
    const result = detectMtfMarketStructure(flat);
    expect(result.alignment).toBe("insufficient");
    expect(result.ltf.lastBreakKind).toBeNull();
  });
});
