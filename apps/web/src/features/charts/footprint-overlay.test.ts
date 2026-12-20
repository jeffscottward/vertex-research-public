import type { SignedTrade } from "@darkfactory/api";
import { describe, expect, it } from "vitest";
import {
  alignSignedTradesToBars,
  computeChartFootprint,
  FOOTPRINT_GROUP_ID,
  FOOTPRINT_OVERLAY,
  type FootprintAxis,
  footprintObjectLabel,
  footprintOverlayData,
  footprintOverlayFigures,
  footprintSourceLabel,
  sameFootprintOverlay,
  validFootprintOverlay,
} from "./footprint-overlay.ts";
import type { ChartPalette, DisplayCandle } from "./types.ts";

const PALETTE: ChartPalette = {
  accent: "#eab308",
  background: "#141518",
  falling: "#ef4444",
  fontFamily: "Geist, sans-serif",
  foreground: "#dbdee1",
  grid: "#2a2c31",
  info: "#38bdf8",
  king: "#eab308",
  orange: "#f97316",
  rising: "#22c55e",
};

const candle = (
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

const trade = (
  timestampMs: number,
  price: number,
  size: number,
  side: SignedTrade["side"]
): SignedTrade => ({
  ask: null,
  bid: null,
  conditions: null,
  method: side === "unknown" ? "none" : "quote",
  price,
  side,
  size,
  t: Math.floor(timestampMs / 1000),
  venue: null,
});

const linearAxis = (
  min: number,
  max: number,
  size: number,
  invert = false
): FootprintAxis => ({
  convertFromPixel: (px) => {
    const ratio = invert ? 1 - px / size : px / size;
    return min + ratio * (max - min);
  },
  convertToPixel: (value) => {
    const ratio = (value - min) / (max - min);
    return invert ? (1 - ratio) * size : ratio * size;
  },
});

describe("footprint-overlay", () => {
  it("exports stable overlay constants", () => {
    expect(FOOTPRINT_OVERLAY).toBe("vxFootprint");
    expect(FOOTPRINT_GROUP_ID).toBe("vx_footprint");
  });

  it("returns null for empty or no-volume candles", () => {
    expect(computeChartFootprint([])).toBeNull();
    expect(
      computeChartFootprint([candle(0, 1.1, 1.12, 1.09, 1.11)])
    ).toBeNull();
    expect(computeChartFootprint([candle(0, 100, 101, 99, 100, 0)])).toBeNull();
  });

  it("conserves volume, buy/sell split, delta, and session VP totals on OHLCV bars without synthetic imbalances", () => {
    const bars: DisplayCandle[] = [
      candle(0, 100, 104, 100, 103, 1000), // buyRatio = 0.75
      candle(1, 103, 103, 103, 103, 500), // flat bar, close >= open -> buyRatio = 1
      candle(2, 104, 105, 101, 101, 800), // buyRatio = 0
      candle(3, 102, 102, 102, 101.5, 400), // high < open invalid guard? wait: normal bearish flat
    ];
    // Fix bar 3 to valid DisplayCandle with high===low===open===close (bullish flat) vs close < open handled by normal OHLC
    bars[3] = candle(3, 101, 101, 101, 101, 400);

    const model = computeChartFootprint(bars);
    expect(model).not.toBeNull();
    if (model === null) return;

    expect(model.source).toBe("ohlcv");
    expect(model.tickBarCount).toBe(0);
    expect(model.ohlcvBarCount).toBe(4);
    expect(footprintSourceLabel(model.source)).toBe("OHLCV est.");

    let totalBarVolume = 0;
    for (const bar of model.bars) {
      const levelSum = bar.levels.reduce(
        (sum, level) => sum + level.buy + level.sell + level.unsigned,
        0
      );
      expect(levelSum).toBeCloseTo(bar.volume, 9);
      expect(bar.delta).toBeCloseTo(bar.buyVolume - bar.sellVolume, 9);
      expect(bar.stackedImbalanceCount).toBe(0);
      for (const level of bar.levels) {
        expect(level.imbalance).toBeNull();
        expect(level.stackedImbalance).toBeNull();
      }
      totalBarVolume += bar.volume;
    }

    const sessionTotal = model.sessionProfile.bins.reduce(
      (sum, bin) => sum + bin.volume,
      0
    );
    expect(sessionTotal).toBeCloseTo(totalBarVolume, 9);
    expect(model.sessionProfile.poc).not.toBeNull();
    expect(model.sessionProfile.vah).not.toBeNull();
    expect(model.sessionProfile.val).not.toBeNull();
  });

  it("handles completely flat series (span === 0) and bearish flat fallback safely", () => {
    const flat = [
      {
        close: 50,
        high: 50,
        id: "a",
        low: 50,
        open: 50,
        timestamp: 1_700_000_000_000,
        volume: 100,
      },
      {
        close: 49,
        high: 50,
        id: "b",
        low: 50,
        open: 50,
        timestamp: 1_700_000_060_000,
        volume: 100,
      },
    ] as unknown as DisplayCandle[];
    // Bar b tests range === 0 && close < open -> buyRatio = 0
    const model = computeChartFootprint(flat);
    expect(model).not.toBeNull();
    expect(model?.bars[0]?.buyVolume).toBe(100);
    expect(model?.bars[1]?.sellVolume).toBe(100);
  });

  it("aligns signed trades strictly within bar duration without leaking across overnight gaps", () => {
    const bars = [
      candle(0, 100, 102, 99, 101, 500, 60_000),
      // 16-hour overnight gap to next bar
      {
        close: 103,
        high: 104,
        id: "bar-1",
        low: 101,
        open: 102,
        timestamp: 1_700_000_000_000 + 16 * 3_600_000,
        volume: 600,
      },
    ];
    const t0 = bars[0]!.timestamp;
    const t1 = bars[1]!.timestamp;
    const trades: SignedTrade[] = [
      trade(t0 - 10_000, 100, 10, "buy"), // before first bar -> dropped
      trade(t0 + 15_000, 100.5, 50, "buy"), // inside bar 0
      trade(t0 + 120_000, 101, 99, "sell"), // after bar 0's 60s window during overnight gap -> dropped
      trade(t1 + 5000, 102.5, 40, "sell"), // inside bar 1
      {
        ask: null,
        bid: null,
        conditions: null,
        method: "quote",
        price: Number.NaN,
        side: "buy",
        size: 10,
        t: Math.floor(t0 / 1000),
        venue: null,
      },
    ];
    const aligned = alignSignedTradesToBars(bars, trades, 60);
    expect(aligned.get(0)?.length).toBe(1);
    expect(aligned.get(1)?.length).toBe(1);
    expect(alignSignedTradesToBars([], trades, 60).size).toBe(0);
  });

  it("computes tick-signed cells, unsigned prints, single & stacked diagonal imbalances, and mixed source", () => {
    const bars = [
      candle(0, 100, 101, 99, 100.5, 200),
      candle(1, 100.5, 102, 100, 101.75, 400),
    ];
    const t1 = bars[1]!.timestamp;
    // Build a 3-level buy stacked imbalance on bar 1 at 100.25, 100.50, 100.75, plus a sell imbalance and unsigned print
    const trades: SignedTrade[] = [
      trade(t1 + 1000, 100.0, 5, "sell"),
      trade(t1 + 2000, 100.25, 30, "buy"),
      trade(t1 + 3000, 100.25, 4, "sell"),
      trade(t1 + 4000, 100.5, 40, "buy"),
      trade(t1 + 5000, 100.5, 5, "sell"),
      trade(t1 + 6000, 100.75, 50, "buy"),
      trade(t1 + 7000, 100.75, 3, "sell"),
      trade(t1 + 8000, 101.0, 2, "buy"),
      trade(t1 + 9000, 101.0, 25, "sell"),
      trade(t1 + 10_000, 101.25, 3, "buy"),
      trade(t1 + 11_000, 101.25, 6, "unknown"),
    ];
    const mixed = computeChartFootprint(bars, {
      barSeconds: 60,
      signedTrades: trades,
      tickSize: 0.25,
    });
    expect(mixed).not.toBeNull();
    if (mixed === null) return;
    expect(mixed.source).toBe("mixed");
    expect(mixed.tickBarCount).toBe(1);
    expect(mixed.ohlcvBarCount).toBe(1);
    expect(footprintSourceLabel("mixed")).toBe("Tick + OHLCV est.");

    const tickBar = mixed.bars[1]!;
    expect(tickBar.source).toBe("ticks");
    expect(tickBar.unsignedVolume).toBe(6);
    expect(
      tickBar.buyVolume + tickBar.sellVolume + tickBar.unsignedVolume
    ).toBe(tickBar.volume);
    expect(tickBar.stackedImbalanceCount).toBeGreaterThanOrEqual(1);
    expect(tickBar.levels.some((lvl) => lvl.stackedImbalance === "buy")).toBe(
      true
    );
    expect(tickBar.levels.some((lvl) => lvl.imbalance === "sell")).toBe(true);

    // Pure tick-signed when only bar 1 is passed
    const pureTicks = computeChartFootprint([bars[1]!], {
      barSeconds: 60,
      signedTrades: trades,
      tickSize: 0.25,
    });
    expect(pureTicks?.source).toBe("ticks");
    expect(footprintSourceLabel("ticks")).toBe("Tick-signed");
    expect(footprintObjectLabel(pureTicks!, 2)).toContain("Tick-signed");
    expect(footprintObjectLabel(pureTicks!, 2)).toContain("POC");
  });

  it("caps step size for wide ranges and validates equality/guards", () => {
    const wide = [
      candle(0, 100, 250, 100, 220, 5000),
      candle(1, 220, 400, 200, 380, 9000),
    ];
    const model = computeChartFootprint(wide, { tickSize: 0.01 });
    expect(model).not.toBeNull();
    if (model === null) return;
    expect(model.sessionProfile.bins.length).toBeLessThanOrEqual(96);
    expect(validFootprintOverlay(model)).toBe(true);
    expect(sameFootprintOverlay(model, model)).toBe(true);
    expect(sameFootprintOverlay(model, null)).toBe(false);
    expect(sameFootprintOverlay(null, null)).toBe(true);
    expect(
      sameFootprintOverlay(model, { ...model, suppressSessionGuides: true })
    ).toBe(false);
    expect(
      sameFootprintOverlay(model, {
        ...model,
        bars: [
          { ...model.bars[0]!, delta: model.bars[0]!.delta + 1 },
          ...model.bars.slice(1),
        ],
      })
    ).toBe(false);
    expect(
      sameFootprintOverlay(model, { ...model, bars: [...model.bars] })
    ).toBe(true);
    expect(
      footprintObjectLabel(
        {
          ...model,
          sessionProfile: { ...model.sessionProfile, poc: null },
        },
        2
      )
    ).toBe("Footprint (OHLCV est.)");
  });

  it("renders all 3 LOD tiers, right-side session VP, compact suppression, and viewport culling", () => {
    const bars = [
      candle(0, 100, 101, 99, 100.75, 1200),
      candle(1, 100.75, 102, 100, 100.25, 1800),
      candle(2, 100.25, 101.5, 100, 100.75, 900),
    ];
    const t0 = bars[0]!.timestamp;
    const trades: SignedTrade[] = [
      trade(t0 + 1000, 99.5, 2, "sell"),
      trade(t0 + 2000, 99.75, 20, "buy"),
      trade(t0 + 3000, 99.75, 20, "sell"),
      trade(t0 + 4000, 100.0, 2, "buy"),
      trade(t0 + 5000, 100.0, 25, "sell"),
      trade(t0 + 6000, 100.25, 5, "buy"),
      trade(t0 + 7000, 100.25, 5, "sell"),
    ];
    const model = computeChartFootprint(bars, {
      barSeconds: 60,
      signedTrades: trades,
      tickSize: 0.25,
    })!;
    const data = footprintOverlayData(model, PALETTE, 2);
    const xAxis = linearAxis(-1, 4, 800);
    const yAxis = linearAxis(98, 103, 400, true);

    // Invalid inputs return []
    expect(
      footprintOverlayFigures(
        null,
        { height: 400, width: 800 },
        { bar: 38, gapBar: 34, halfBar: 19, halfGapBar: 17 },
        xAxis,
        yAxis
      )
    ).toEqual([]);
    expect(
      footprintOverlayFigures(
        data,
        { height: 0, width: 800 },
        { bar: 38, gapBar: 34, halfBar: 19, halfGapBar: 17 },
        xAxis,
        yAxis
      )
    ).toEqual([]);
    expect(
      footprintOverlayFigures(
        data,
        { height: 400, width: 800 },
        null,
        xAxis,
        yAxis
      )
    ).toEqual([]);
    expect(
      footprintOverlayFigures(
        data,
        { height: 400, width: 800 },
        { bar: 38, gapBar: 34, halfBar: 19, halfGapBar: 17 },
        null,
        yAxis
      )
    ).toEqual([]);

    // Numeric LOD (bar >= 30)
    const numeric = footprintOverlayFigures(
      data,
      { height: 400, width: 800 },
      { bar: 42, gapBar: 40, halfBar: 21, halfGapBar: 20 },
      xAxis,
      yAxis
    );
    // Verify high-volume compactCount branches (>=10M, >=1M, >=10K, >=1K) render cleanly in numeric LOD
    const bigBars = [
      candle(0, 100, 100.5, 100, 100.45, 50_000_000),
      candle(1, 100.5, 101, 100.5, 100.55, 6_000_000),
      candle(2, 101, 101.5, 101, 101.4, 80_000),
    ];
    const bigModel = computeChartFootprint(bigBars, { tickSize: 0.25 })!;
    const bigFigs = footprintOverlayFigures(
      footprintOverlayData(bigModel, PALETTE, 2),
      { height: 400, width: 800 },
      { bar: 48, gapBar: 42, halfBar: 24, halfGapBar: 21 },
      linearAxis(-1, 4, 800),
      linearAxis(99.5, 102, 400, true)
    );
    expect(
      bigFigs.some(
        (f) => f.type === "text" && String(f.attrs["text"]).includes("M")
      )
    ).toBe(true);
    expect(
      bigFigs.some(
        (f) => f.type === "text" && String(f.attrs["text"]).includes("K")
      )
    ).toBe(true);
    expect(
      numeric.some(
        (fig) => fig.type === "text" && String(fig.attrs["text"]).includes("×")
      )
    ).toBe(true);
    expect(
      numeric.some(
        (fig) =>
          fig.type === "text" && String(fig.attrs["text"]).startsWith("POC")
      )
    ).toBe(true);
    expect(
      numeric.some(
        (fig) =>
          fig.type === "text" &&
          String(fig.attrs["text"]).includes("Footprint ·")
      )
    ).toBe(true);

    // Split LOD (12 <= bar < 30)
    const split = footprintOverlayFigures(
      data,
      { height: 400, width: 800 },
      { bar: 20, gapBar: 18, halfBar: 10, halfGapBar: 9 },
      xAxis,
      yAxis
    );
    expect(split.some((fig) => fig.type === "rect")).toBe(true);
    expect(
      split.some(
        (fig) => fig.type === "text" && String(fig.attrs["text"]).includes("×")
      )
    ).toBe(false);

    // Spine LOD (bar < 12)
    const spine = footprintOverlayFigures(
      data,
      { height: 400, width: 800 },
      { bar: 8, gapBar: 6, halfBar: 4, halfGapBar: 3 },
      xAxis,
      yAxis
    );
    expect(spine.some((fig) => fig.type === "rect")).toBe(true);

    // Compact width with suppressSessionGuides hides right-side VP
    const suppressedData = footprintOverlayData(
      { ...model, suppressSessionGuides: true },
      PALETTE,
      2
    );
    const compactSuppressed = footprintOverlayFigures(
      suppressedData,
      { height: 320, width: 360 },
      { bar: 34, gapBar: 30, halfBar: 17, halfGapBar: 15 },
      linearAxis(-1, 4, 360),
      linearAxis(98, 103, 320, true)
    );
    expect(compactSuppressed.some((fig) => fig.type === "line")).toBe(false);

    // Compact width WITHOUT suppressSessionGuides draws narrow profile without wide POC pills
    const compactOpen = footprintOverlayFigures(
      data,
      { height: 320, width: 360 },
      { bar: 34, gapBar: 30, halfBar: 17, halfGapBar: 15 },
      linearAxis(-1, 4, 360),
      linearAxis(98, 103, 320, true)
    );
    expect(compactOpen.some((fig) => fig.type === "line")).toBe(true);
  });

  it("covers minimal palette fallbacks, off-viewport culling, empty session profile, both-imbalance, and wide-bar step clamping", () => {
    // 1. Minimal palette without optional info/king/orange/warning fields
    const minPalette: ChartPalette = {
      accent: "#eab308",
      background: "#141518",
      falling: "#ef4444",
      foreground: "#dbdee1",
      grid: "#2a2c31",
      rising: "#22c55e",
    };
    const wideSingleBar = [
      candle(0, 100, 100.5, 100, 100.5, 300),
      candle(1, 100, 140, 100, 140, 900), // huge range triggers MAX_BAR_LEVELS clamp
      candle(2, 140, 141, 140, 141, 200),
    ];
    const wideModel = computeChartFootprint(wideSingleBar, { tickSize: 0.01 })!;
    expect(wideModel.bars[1]!.levels.length).toBeLessThanOrEqual(24);
    expect(wideModel.sessionProfile.bins.length).toBeLessThanOrEqual(96);

    // 2. Neutral/bullish/bearish/both imbalances across numeric & split LOD + offscreen culling
    const b0 = candle(0, 100, 101.5, 99.75, 101.25, 400);
    const b1 = candle(1, 101.25, 101.5, 100, 100.25, 400);
    const b2 = candle(2, 100.5, 101.25, 100, 100.75, 400);
    const t0 = b0.timestamp;
    const bothTrades: SignedTrade[] = [
      trade(t0 + 1000, 100.0, 2, "sell"),
      trade(t0 + 2000, 100.25, 30, "buy"),
      trade(t0 + 3000, 100.25, 30, "sell"), // diagonal buy vs 100.0 sell AND sell vs 100.5 buy -> both! (not POC)
      trade(t0 + 4000, 100.5, 2, "buy"),
      trade(t0 + 5000, 100.75, 50, "buy"), // buy-only cell (sell === 0) & POC so 100.25 hits imbalance==="both"
      trade(t0 + 6000, 101.0, 50, "sell"), // sell-only cell (buy === 0)
      trade(t0 + 7000, 101.0, 30, "buy"), // POC at 101.0 (vol 80 > 60)
    ];
    const rich = computeChartFootprint([b0, b1, b2], {
      barSeconds: 60,
      signedTrades: bothTrades,
      tickSize: 0.25,
    })!;
    expect(rich.bars[0]!.levels.some((l) => l.imbalance === "both")).toBe(true);
    // Test pure OHLCV badge border color + suppressSessionGuides on desktop
    const ohlcvOnly = computeChartFootprint([b1, b2], {
      suppressSessionGuides: true,
    })!;
    const ohlcvData = footprintOverlayData(ohlcvOnly, minPalette, 2);
    // Viewport showing only bar index 1..2 culls bar 0, and yAxis cropping culls out-of-range bins
    const croppedY = linearAxis(100.4, 101.1, 120, true);
    const ohlcvFigs = footprintOverlayFigures(
      ohlcvData,
      { height: 120, width: 800 },
      { bar: 32, gapBar: 28, halfBar: 16, halfGapBar: 14 },
      linearAxis(0.5, 3, 800),
      croppedY
    );
    expect(ohlcvFigs.length).toBeGreaterThan(0);

    // Test rich tick bars in numeric & split LOD with minPalette + off-screen X culling
    const richData = footprintOverlayData(rich, minPalette, 2);
    const narrowX: FootprintAxis = {
      convertFromPixel: (px) => (px <= 0 ? 0 : 2),
      convertToPixel: (idx) => (idx === 2 ? 1200 : idx * 100 + 80),
    };
    const numericFigs = footprintOverlayFigures(
      richData,
      { height: 400, width: 800 },
      { bar: 44, gapBar: 40, halfBar: 22, halfGapBar: 20 },
      narrowX,
      linearAxis(99, 103, 400, true)
    );
    expect(numericFigs.length).toBeGreaterThan(0);
    const splitFigs = footprintOverlayFigures(
      richData,
      { height: 400, width: 800 },
      { bar: 18, gapBar: 16, halfBar: 9, halfGapBar: 8 },
      narrowX,
      linearAxis(99, 103, 400, true)
    );
    expect(splitFigs.length).toBeGreaterThan(0);

    // Empty sessionProfile guard + null poc/vah/val + session with POC at extreme bottom/top
    const emptySession = footprintOverlayData(
      {
        ...rich,
        sessionProfile: {
          bins: [],
          maxVolume: 0,
          poc: null,
          vah: null,
          val: null,
        },
      },
      minPalette,
      2
    );
    expect(
      footprintOverlayFigures(
        emptySession,
        { height: 400, width: 800 },
        { bar: 36, gapBar: 32, halfBar: 18, halfGapBar: 16 },
        linearAxis(-1, 4, 800),
        linearAxis(99, 103, 400, true)
      ).length
    ).toBeGreaterThan(0);

    // Trending 50-bar series triggers samplePrices cap (>= 120) and MAX_SESSION_BINS clamp
    const trending = Array.from({ length: 50 }, (_, idx) =>
      candle(
        idx,
        100 + idx * 2,
        101 + idx * 2,
        100 + idx * 2,
        100.8 + idx * 2,
        500
      )
    );
    const trendModel = computeChartFootprint(trending, { tickSize: 0.01 })!;
    expect(trendModel.sessionProfile.bins.length).toBeLessThanOrEqual(96);

    // Non-empty sessionProfile bins with null poc/vah/val + viewport index culling (barIndex < minIndex)
    const nullGuidesData = footprintOverlayData(
      {
        ...rich,
        sessionProfile: {
          ...rich.sessionProfile,
          poc: null,
          vah: null,
          val: null,
        },
      },
      minPalette,
      2
    );
    const midWindowX: FootprintAxis = {
      convertFromPixel: (px) => (px <= 0 ? 2 : 2), // minIndex = 1, maxIndex = 3 -> culls barIndex 0
      convertToPixel: (idx) => idx * 100,
    };
    const culledFigs = footprintOverlayFigures(
      nullGuidesData,
      { height: 400, width: 800 },
      { bar: 36, gapBar: 32, halfBar: 18, halfGapBar: 16 },
      midWindowX,
      linearAxis(99, 103, 400, true)
    );
    expect(culledFigs.length).toBeGreaterThan(0);

    // Regression (Major #2): multi-bar series where every candle is flat (high === low) at distinct prices
    const distinctFlat = [
      candle(0, 100, 100, 100, 100, 300),
      candle(1, 105, 105, 105, 105, 500),
      candle(2, 110, 110, 110, 110, 400),
    ];
    const flatStepModel = computeChartFootprint(distinctFlat, {
      tickSize: 0.25,
    })!;
    expect(flatStepModel.priceStep).toBeLessThan(10);
    expect(flatStepModel.sessionProfile.poc).toBe(105);

    // Regression (Minor #5): fallback when source-specific max is 0
    const zeroSourceMax = footprintOverlayFigures(
      footprintOverlayData(
        { ...rich, ohlcvMaxLevelVolume: 0, tickMaxLevelVolume: 0 },
        minPalette,
        2
      ),
      { height: 400, width: 800 },
      { bar: 36, gapBar: 32, halfBar: 18, halfGapBar: 16 },
      linearAxis(-1, 4, 800),
      linearAxis(99, 103, 400, true)
    );
    expect(zeroSourceMax.length).toBeGreaterThan(0);
  });
});
