import type { SignedTrade } from "@darkfactory/api";
import { describe, expect, it } from "vitest";
import type { FootprintAxis } from "./footprint-overlay.ts";
import type {
  ChartPalette,
  DisplayCandle,
  VolumeBubblesConfig,
} from "./types.ts";
import {
  bubbleRadiusPx,
  computeVolumeBubbles,
  DEFAULT_VOLUME_BUBBLES_CONFIG,
  findHoveredBubble,
  parseVolumeBubblesConfig,
  sameVolumeBubblesOverlay,
  VOLUME_BUBBLES_GROUP_ID,
  VOLUME_BUBBLES_OVERLAY,
  validVolumeBubblesOverlay,
  volumeBubblesFigures,
  volumeBubblesObjectLabel,
  volumeBubblesOverlayData,
  volumeBubblesStorageKey,
} from "./volume-bubbles-overlay.ts";

const PALETTE: ChartPalette = {
  accent: "#eab308",
  background: "#141518",
  falling: "#ef4444",
  fontFamily: "Geist, sans-serif",
  foreground: "#dbdee1",
  grid: "#2a2c31",
  info: "#38bdf8",
  king: "#eab308",
  rising: "#22c55e",
};

const ENABLED_ALL: VolumeBubblesConfig = {
  enabled: true,
  minMultiple: 0,
  opacity: 0.75,
  side: "all",
};

const candle = (
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume?: number
): DisplayCandle => ({
  close,
  high,
  id: `b-${index}`,
  low,
  open,
  timestamp: 1_700_000_000_000 + index * 60_000,
  ...(volume === undefined ? {} : { volume }),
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

describe("volume-bubbles-overlay", () => {
  it("exports stable overlay ids, storage key, and resilient config parsing", () => {
    expect(VOLUME_BUBBLES_OVERLAY).toBe("vxVolumeBubbles");
    expect(VOLUME_BUBBLES_GROUP_ID).toBe("vx_volume_bubbles");
    expect(volumeBubblesStorageKey(" es ")).toBe(
      "vx.chart.volume-bubbles.v1:ES"
    );
    expect(volumeBubblesStorageKey("   ")).toBe(
      "vx.chart.volume-bubbles.v1:DEFAULT"
    );

    expect(parseVolumeBubblesConfig(null)).toEqual(
      DEFAULT_VOLUME_BUBBLES_CONFIG
    );
    expect(parseVolumeBubblesConfig("  ")).toEqual(
      DEFAULT_VOLUME_BUBBLES_CONFIG
    );
    expect(parseVolumeBubblesConfig("{bad")).toEqual(
      DEFAULT_VOLUME_BUBBLES_CONFIG
    );
    expect(parseVolumeBubblesConfig("[]")).toEqual(
      DEFAULT_VOLUME_BUBBLES_CONFIG
    );
    expect(
      parseVolumeBubblesConfig(
        JSON.stringify({
          enabled: true,
          minMultiple: 2,
          opacity: 0.55,
          side: "buy",
        })
      )
    ).toEqual({ enabled: true, minMultiple: 2, opacity: 0.55, side: "buy" });
    expect(
      parseVolumeBubblesConfig(
        JSON.stringify({
          enabled: "yes",
          minMultiple: 99,
          opacity: 0.1,
          side: "invalid",
        })
      )
    ).toEqual(DEFAULT_VOLUME_BUBBLES_CONFIG);
  });

  it("returns null when disabled, empty, or no volume exists", () => {
    const bars = [candle(0, 100, 102, 99, 101, 500)];
    expect(
      computeVolumeBubbles(bars, DEFAULT_VOLUME_BUBBLES_CONFIG)
    ).toBeNull();
    expect(computeVolumeBubbles([], ENABLED_ALL)).toBeNull();
    expect(
      computeVolumeBubbles([candle(0, 1.1, 1.2, 1.0, 1.15)], ENABLED_ALL)
    ).toBeNull();
  });

  it("computes OHLCV bubbles with pre-filter median/p95 stability, neutral side, and threshold/side filters", () => {
    const bars: DisplayCandle[] = [
      candle(0, 100, 102, 98, 100, 100), // close mid -> delta = 0 -> neutral
      candle(1, 100, 102, 98, 102, 200), // buy
      candle(2, 102, 104, 100, 100, 300), // sell
      candle(3, 100, 100, 100, 100, 400), // flat bullish -> buy
      {
        close: 99,
        high: 100,
        id: "b-4",
        low: 100,
        open: 100,
        timestamp: 1_700_000_240_000,
        volume: 600,
      } as DisplayCandle,
    ];
    const all = computeVolumeBubbles(bars, ENABLED_ALL)!;
    expect(all.source).toBe("ohlcv");
    expect(all.totalCount).toBe(5);
    expect(all.visibleCount).toBe(5);
    expect(all.referenceVolume).toBe(300);
    expect(all.bubbles.some((b) => b.side === "neutral")).toBe(true);
    // Largest bubble sorted first so smaller circles render on top
    expect(all.bubbles[0]!.volume).toBe(600);
    expect(all.bubbles.at(-1)!.volume).toBe(100);

    // Filtering by threshold and side preserves referenceVolume and p95Volume
    const buyOnly = computeVolumeBubbles(bars, {
      enabled: true,
      minMultiple: 1.5,
      opacity: 0.75,
      side: "sell",
    })!;
    expect(buyOnly.referenceVolume).toBe(all.referenceVolume);
    expect(buyOnly.p95Volume).toBe(all.p95Volume);
    expect(
      buyOnly.bubbles.every((b) => b.side === "sell" && b.sizeMultiple >= 1.5)
    ).toBe(true);
    expect(volumeBubblesObjectLabel(buyOnly)).toContain("OHLCV est.");
  });

  it("clusters tick-signed trades per price level, tracks unsigned volume, and reports mixed/ticks provenance", () => {
    const bars = [
      candle(0, 100, 102, 99, 101, 500),
      candle(1, 101, 103, 100, 102, 700),
    ];
    const t1 = bars[1]!.timestamp;
    const trades: SignedTrade[] = [
      {
        ask: null,
        bid: null,
        conditions: null,
        method: "quote",
        price: 101.0,
        side: "buy",
        size: 80,
        t: Math.floor((t1 + 1000) / 1000),
        venue: null,
      },
      {
        ask: null,
        bid: null,
        conditions: null,
        method: "quote",
        price: 101.0,
        side: "sell",
        size: 20,
        t: Math.floor((t1 + 2000) / 1000),
        venue: null,
      },
      {
        ask: null,
        bid: null,
        conditions: null,
        method: "none",
        price: 101.0,
        side: "unknown",
        size: 10,
        t: Math.floor((t1 + 3000) / 1000),
        venue: null,
      },
      {
        ask: null,
        bid: null,
        conditions: null,
        method: "quote",
        price: 102.0,
        side: "sell",
        size: 90,
        t: Math.floor((t1 + 4000) / 1000),
        venue: null,
      },
    ];
    const mixed = computeVolumeBubbles(bars, ENABLED_ALL, {
      barSeconds: 60,
      signedTrades: trades,
      tickSize: 0.25,
    })!;
    expect(mixed.source).toBe("mixed");
    const tickBubble = mixed.bubbles.find(
      (b) => b.source === "ticks" && b.side === "buy"
    )!;
    expect(tickBubble.volume).toBe(110);
    expect(tickBubble.unsignedVolume).toBe(10);
    expect(tickBubble.delta).toBe(60);

    const pureTicks = computeVolumeBubbles([bars[1]!], ENABLED_ALL, {
      barSeconds: 60,
      signedTrades: trades,
      tickSize: 0.25,
    })!;
    expect(pureTicks.source).toBe("ticks");
  });

  it("computes area-proportional radius and resolves pixel-space hit-testing by smallest radius first", () => {
    expect(bubbleRadiusPx(0, 100, 800)).toBe(5);
    expect(bubbleRadiusPx(100, 0, 800)).toBe(5);
    expect(bubbleRadiusPx(100, 100, 800)).toBe(26);
    expect(bubbleRadiusPx(100, 100, 360)).toBe(16);
    expect(bubbleRadiusPx(25, 100, 800)).toBeCloseTo(5 + 21 * 0.5, 5);

    const bars = [
      candle(0, 100, 102, 98, 102, 1000), // large bubble
      candle(1, 100, 102, 98, 102, 100), // small bubble
    ];
    const model = computeVolumeBubbles(bars, ENABLED_ALL)!;
    // Project both bubbles to the exact same pixel center to verify smallest-radius wins
    const hit = findHoveredBubble(model, 200, 200, 800, () => ({
      x: 200,
      y: 200,
    }));
    expect(hit?.volume).toBe(100);

    // Distance tie-breaker when radii equal (both winning and non-winning second candidate)
    const tieBars = [
      candle(0, 100, 102, 98, 102, 500),
      candle(1, 100, 102, 98, 102, 500),
    ];
    const tieModel = computeVolumeBubbles(tieBars, ENABLED_ALL)!;
    const closer = findHoveredBubble(tieModel, 103, 100, 800, (idx) =>
      idx === 0 ? { x: 100, y: 100 } : { x: 102, y: 100 }
    );
    expect(closer?.barIndex).toBe(1);
    const keepFirst = findHoveredBubble(tieModel, 100, 100, 800, (idx) =>
      idx === 0 ? { x: 100, y: 100 } : { x: 104, y: 100 }
    );
    expect(keepFirst?.barIndex).toBe(0);

    // Miss / null guards
    expect(
      findHoveredBubble(null, 200, 200, 800, () => ({ x: 200, y: 200 }))
    ).toBeNull();
    expect(
      findHoveredBubble(model, Number.NaN, 200, 800, () => ({ x: 200, y: 200 }))
    ).toBeNull();
    expect(
      findHoveredBubble(model, 500, 500, 800, () => ({ x: 200, y: 200 }))
    ).toBeNull();
    expect(findHoveredBubble(model, 200, 200, 800, () => null)).toBeNull();
  });

  it("validates overlay guards, equality checks, and renders circles + active highlight + stacked badge", () => {
    const bars = [
      candle(0, 100, 102, 98, 102, 1500),
      candle(1, 102, 104, 100, 100, 800),
      candle(2, 101, 102, 100, 101, 600),
    ];
    const model = computeVolumeBubbles(bars, ENABLED_ALL)!;
    const overlay = {
      activeBubbleId: model.bubbles[0]!.id,
      model,
      opacity: 0.75 as const,
      stackBadge: true,
    };
    expect(validVolumeBubblesOverlay(overlay)).toBe(true);
    expect(sameVolumeBubblesOverlay(overlay, overlay)).toBe(true);
    expect(sameVolumeBubblesOverlay(null, null)).toBe(true);
    expect(sameVolumeBubblesOverlay(overlay, null)).toBe(false);
    expect(
      sameVolumeBubblesOverlay(overlay, { ...overlay, opacity: 0.55 })
    ).toBe(false);
    expect(
      sameVolumeBubblesOverlay(overlay, {
        ...overlay,
        model: {
          ...model,
          bubbles: [
            { ...model.bubbles[0]!, volume: model.bubbles[0]!.volume + 1 },
            ...model.bubbles.slice(1),
          ],
        },
      })
    ).toBe(false);
    expect(
      sameVolumeBubblesOverlay(overlay, {
        ...overlay,
        model: { ...model, bubbles: [...model.bubbles] },
      })
    ).toBe(true);

    const data = volumeBubblesOverlayData(overlay, PALETTE);
    const xAxis = linearAxis(-1, 4, 800);
    const yAxis = linearAxis(96, 106, 400, true);

    expect(
      volumeBubblesFigures(null, { height: 400, width: 800 }, xAxis, yAxis)
    ).toEqual([]);
    expect(
      volumeBubblesFigures(data, { height: 0, width: 800 }, xAxis, yAxis)
    ).toEqual([]);
    expect(
      volumeBubblesFigures(data, { height: 400, width: 800 }, null, yAxis)
    ).toEqual([]);

    const figs = volumeBubblesFigures(
      data,
      { height: 400, width: 800 },
      xAxis,
      yAxis
    );
    const circles = figs.filter((fig) => fig.type === "circle");
    expect(circles.length).toBe(3);
    expect(circles.some((c) => c.styles["borderColor"] === PALETTE.king)).toBe(
      true
    );
    expect(
      figs.some(
        (fig) =>
          fig.type === "text" && String(fig.attrs["text"]).includes("Bubbles ·")
      )
    ).toBe(true);

    // Compact mode hides in-circle text labels and renders unstacked badge
    const compactData = volumeBubblesOverlayData(
      { ...overlay, stackBadge: false },
      PALETTE
    );
    const compactFigs = volumeBubblesFigures(
      compactData,
      { height: 300, width: 360 },
      linearAxis(-1, 4, 360),
      linearAxis(96, 106, 300, true)
    );
    expect(compactFigs.filter((fig) => fig.type === "text").length).toBe(1);
  });

  it("covers side filter exclusions, MAX_BUBBLES cap, minimal palette, off-screen culling, and tick badge", () => {
    const minPalette: ChartPalette = {
      accent: "#eab308",
      background: "#141518",
      falling: "#ef4444",
      foreground: "#dbdee1",
      grid: "#2a2c31",
      rising: "#22c55e",
    };
    // Side filter excluding opposite side
    const mixedBars = [
      candle(0, 100, 102, 98, 102, 400), // buy
      candle(1, 102, 104, 100, 100, 400), // sell
    ];
    const buyOnly = computeVolumeBubbles(mixedBars, {
      enabled: true,
      minMultiple: 0,
      opacity: 0.75,
      side: "buy",
    })!;
    expect(buyOnly.bubbles.length).toBe(1);
    expect(buyOnly.bubbles[0]!.side).toBe("buy");

    // Exceed MAX_BUBBLES (4096) via 4097 bars
    const manyBars: DisplayCandle[] = Array.from({ length: 4097 }, (_, idx) =>
      candle(idx, 100, 101, 99, 100.8, 100 + idx)
    );
    const capped = computeVolumeBubbles(manyBars, ENABLED_ALL)!;
    expect(capped.bubbles.length).toBe(4096);
    expect(capped.totalCount).toBe(4097);

    // Off-screen X/Y culling + tick-signed badge border color + minPalette fallback
    const tickModel = computeVolumeBubbles(
      [mixedBars[0]!, mixedBars[1]!],
      ENABLED_ALL,
      {
        barSeconds: 60,
        signedTrades: [
          {
            ask: null,
            bid: null,
            conditions: null,
            method: "quote",
            price: 101,
            side: "buy",
            size: 50,
            t: Math.floor((mixedBars[0]!.timestamp + 1000) / 1000),
            venue: null,
          },
          {
            ask: null,
            bid: null,
            conditions: null,
            method: "quote",
            price: 102,
            side: "sell",
            size: 40,
            t: Math.floor((mixedBars[1]!.timestamp + 1000) / 1000),
            venue: null,
          },
        ],
        tickSize: 0.25,
      }
    )!;
    const data = volumeBubblesOverlayData(
      {
        activeBubbleId: null,
        model: tickModel,
        opacity: 0.75,
        stackBadge: false,
      },
      minPalette
    );
    const cullX: FootprintAxis = {
      convertFromPixel: (px) => (px <= 0 ? 10 : 12), // culls indices 0 & 1
      convertToPixel: () => 100,
    };
    const culled = volumeBubblesFigures(
      data,
      { height: 400, width: 800 },
      cullX,
      linearAxis(96, 106, 400, true)
    );
    expect(culled.filter((f) => f.type === "circle").length).toBe(0);

    // Out-of-viewport Y culling
    const offY = volumeBubblesFigures(
      data,
      { height: 400, width: 800 },
      linearAxis(-1, 4, 800),
      linearAxis(200, 210, 400, true)
    );
    expect(offY.filter((f) => f.type === "circle").length).toBe(0);

    // Regression (Major #1): mixed huge OHLCV bar + small tick bubble preserves tick radius via tickP95Volume
    const mixedScaleBars = [
      candle(0, 100, 102, 98, 102, 50_000_000),
      candle(1, 101, 103, 100, 102, 40_000_000),
    ];
    const mixedScaleModel = computeVolumeBubbles(mixedScaleBars, ENABLED_ALL, {
      barSeconds: 60,
      signedTrades: [
        {
          ask: null,
          bid: null,
          conditions: null,
          method: "quote",
          price: 101.5,
          side: "buy",
          size: 200,
          t: Math.floor((mixedScaleBars[1]!.timestamp + 1000) / 1000),
          venue: null,
        },
      ],
      tickSize: 0.25,
    })!;
    expect(mixedScaleModel.tickP95Volume).toBe(200);
    expect(mixedScaleModel.ohlcvP95Volume).toBe(50_000_000);
    const mixedFigs = volumeBubblesFigures(
      volumeBubblesOverlayData(
        {
          activeBubbleId: null,
          model: mixedScaleModel,
          opacity: 0.75,
          stackBadge: false,
        },
        PALETTE
      ),
      { height: 400, width: 800 },
      linearAxis(-1, 3, 800),
      linearAxis(97, 104, 400, true)
    );
    const circles = mixedFigs.filter((f) => f.type === "circle");
    // Both OHLCV (50M / 50M) and tick (200 / 200) reach max desktop radius 26 instead of collapsing tick to 5
    expect(circles.every((c) => c.attrs["r"] === 26)).toBe(true);
    // Fallback when tickP95Volume is 0 uses p95Volume
    expect(
      findHoveredBubble(
        { ...mixedScaleModel, ohlcvP95Volume: 0, tickP95Volume: 0 },
        200,
        200,
        800,
        () => ({ x: 200, y: 200 })
      )
    ).not.toBeNull();
  });
});
