// Tests for apps/web/src/features/flow/liquidity-heatmap-view-model.ts.
import type { FlowLiquidityHeatmap } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  buildLiquidityHeatmapPlot,
  captureBadge,
  columnCenterX,
  columnIndexFromRatio,
  depthStatusLine,
  HEAT_TIER_STOPS,
  HEATMAP_PALETTES,
  heatCellTier,
  heatmapAriaLabel,
  heatmapRuleLine,
  heatmapSymbolOf,
  heatTierStopsFor,
  icebergRows,
  inspectColumnSummary,
  LIQUIDITY_HEATMAP_ICEBERG_HEADERS,
  liquidityHeatmapTitle,
  relativeBubbleRadius,
  tradeDotRadius,
  tradeRows,
  wallRows,
} from "./liquidity-heatmap-view-model.ts";

const makeDoc = (
  overrides: Partial<FlowLiquidityHeatmap> = {}
): FlowLiquidityHeatmap => ({
  axisEnd: "2026-11-23T15:00:00.000Z",
  axisStart: "2026-11-23T14:55:00.000Z",
  bookLevelsPerSide: 10,
  bubbleScale: { maxSize: 80, p95Size: 80, totalBubbles: 3 },
  bubbleSource: "tape_seconds",
  bubbleStepSeconds: 1,
  bubbles: [
    {
      buySize: 28,
      price: 6001.25,
      sellSize: 7,
      side: "buy",
      size: 35,
      t: "2026-11-23T14:55:15.000Z",
      trades: 6,
      unknownSize: 0,
    },
    {
      buySize: 4,
      price: 6001.25,
      sellSize: 4,
      side: "unsigned",
      size: 10,
      t: "2026-11-23T14:56:15.000Z",
      trades: 3,
      unknownSize: 2,
    },
    {
      buySize: 10,
      price: 6001,
      sellSize: 70,
      side: "sell",
      size: 80,
      t: "2026-11-23T14:59:10.000Z",
      trades: 12,
      unknownSize: 0,
    },
  ],
  bubblesTruncated: false,
  capture: "streamed",
  columnSeconds: 60,
  columns: [
    {
      bestAsk: 6001.25,
      bestBid: 6001,
      capture: "streamed",
      cells: [
        { p: 2, s: 90, side: "ask" },
        { p: 1, s: 40, side: "bid" },
        { p: 0, s: 10, side: "bid" },
      ],
      mid: 6001.125,
      state: "recorded",
      t: "2026-11-23T14:55:00.000Z",
    },
    {
      bestAsk: 6001.5,
      bestBid: 6001.25,
      capture: "streamed",
      cells: [
        { p: 1, s: 65, side: "bid" },
        { p: 2, s: 110, side: "ask" },
      ],
      mid: 6001.375,
      state: "recorded",
      t: "2026-11-23T14:56:00.000Z",
    },
    {
      bestAsk: null,
      bestBid: null,
      capture: null,
      cells: [],
      mid: null,
      state: "no_data",
      t: "2026-11-23T14:57:00.000Z",
    },
    {
      bestAsk: null,
      bestBid: 6001,
      capture: "sampled",
      cells: [{ p: 1, s: 55, side: "bid" }],
      mid: null,
      state: "recorded",
      t: "2026-11-23T14:58:00.000Z",
    },
    {
      bestAsk: 6001.5,
      bestBid: 6001.25,
      capture: "streamed",
      cells: [
        { p: 1, s: 80, side: "bid" },
        { p: 2, s: 100, side: "ask" },
      ],
      mid: 6001.375,
      state: "recorded",
      t: "2026-11-23T14:59:00.000Z",
    },
  ],
  contract: "ESZ6",
  currentDom: [
    { askSize: 0, bidSize: 40, p: 0, price: 6000 },
    { askSize: 30, bidSize: 80, p: 1, price: 6001 },
    { askSize: 100, bidSize: 0, p: 2, price: 6002 },
  ],
  depth: {
    ageSeconds: 8,
    lastOkAt: "2026-11-23T14:59:52.000Z",
    lastStatus: "ok",
    message: "streamed depth ESZ6: 12 snapshots, 20 levels",
    sessionOpen: true,
    source: "depth",
    state: "fresh",
  },
  icebergs: [],
  minTick: 0.25,
  priceLevels: [6000, 6001, 6002],
  priceMax: 6002,
  priceMin: 6000,
  priceStep: 1,
  rules: {
    icebergHorizonContracts: 100,
    icebergMinFilled: 30,
    icebergMinRatio: 3,
    icebergRulesVersion: "flow-iceberg-rules.v1",
    intensityQuantile: 0.95,
    largeTradeLimit: 25,
    maxBubbles: 600,
    maxColumns: 240,
    maxPriceBuckets: 80,
    sampleSeconds: 5,
    version: "flow-liquidity-heatmap-rules.v1",
  },
  scale: { maxSize: 110, p95Size: 100, totalCells: 8 },
  schemaVersion: "flow-liquidity-heatmap.v1",
  symbol: "ES",
  totals: {
    coveragePct: 80,
    largeTrades: 2,
    recordedColumns: 4,
    snapshots: 4,
    totalColumns: 5,
  },
  trades: [
    {
      capture: "streamed",
      price: 6001.25,
      side: "buy",
      signing: "quote",
      size: 35,
      t: "2026-11-23T14:56:15.000Z",
    },
    {
      capture: "streamed",
      price: 6001,
      side: "sell",
      signing: "tick",
      size: 80,
      t: "2026-11-23T14:59:10.000Z",
    },
  ],
  tradesTruncated: false,
  walls: [
    {
      columnsPresent: 3,
      persistencePct: 75,
      price: 6002,
      side: "ask",
      size: 100,
    },
    {
      columnsPresent: 4,
      persistencePct: 100,
      price: 6001,
      side: "bid",
      size: 80,
    },
  ],
  windowEnd: "2026-11-23T15:00:00.000Z",
  windowStart: "2026-11-23T14:55:00.000Z",
  ...overrides,
});

describe("liquidity-heatmap-view-model", () => {
  it("maps symbols, titles, capture badges, and depth status lines", () => {
    expect(heatmapSymbolOf("SPY")).toBe("ES");
    expect(heatmapSymbolOf("ES")).toBe("ES");
    expect(heatmapSymbolOf("QQQ")).toBe("NQ");
    expect(heatmapSymbolOf("NQ")).toBe("NQ");

    expect(liquidityHeatmapTitle("ES")).toBe("Liquidity heatmap (ES)");
    expect(liquidityHeatmapTitle("SPY")).toBe(
      "Liquidity heatmap (ES, the future of the S&P 500 group)"
    );
    expect(liquidityHeatmapTitle("QQQ")).toBe(
      "Liquidity heatmap (NQ, the future of the Nasdaq 100 group)"
    );

    expect(captureBadge("streamed")).toEqual({
      label: "Streamed L2",
      tone: "success",
    });
    expect(captureBadge("sampled")).toEqual({
      label: "Sampled 1m",
      tone: "info",
    });
    expect(captureBadge("mixed")).toEqual({
      label: "Mixed L2",
      tone: "warning",
    });
    expect(captureBadge("none")).toEqual({
      label: "No depth",
      tone: "neutral",
    });

    const freshLine = depthStatusLine(makeDoc());
    expect(freshLine).toContain("CME L2 ESZ6: fresh");
    expect(freshLine).toContain("streamed 5s L2");
    expect(freshLine).not.toContain("last read:");

    const staleLine = depthStatusLine(
      makeDoc({
        contract: null,
        depth: {
          ageSeconds: 400,
          lastOkAt: null,
          lastStatus: "unavailable",
          message: "depth stream halted: cap",
          sessionOpen: true,
          source: "depth",
          state: "stale",
        },
      })
    );
    expect(staleLine).toContain("CME L2 ES: stale");
    expect(staleLine).toContain("last read: depth stream halted: cap");

    const neverNoMsg = depthStatusLine(
      makeDoc({
        depth: {
          ageSeconds: null,
          lastOkAt: null,
          lastStatus: null,
          message: null,
          sessionOpen: false,
          source: "depth",
          state: "never",
        },
      })
    );
    expect(neverNoMsg).toContain("never collected");
    expect(neverNoMsg).not.toContain("last read:");
  });

  it("computes heatCellTier and tradeDotRadius across all tiers and edge inputs", () => {
    expect(HEAT_TIER_STOPS).toHaveLength(5);
    expect(heatCellTier(0, 100)).toBe(0);
    expect(heatCellTier(10, 0)).toBe(0);
    expect(heatCellTier(Number.NaN, 100)).toBe(0);
    expect(heatCellTier(10, Number.POSITIVE_INFINITY)).toBe(0);
    expect(heatCellTier(10, 100)).toBe(1);
    expect(heatCellTier(25, 100)).toBe(2);
    expect(heatCellTier(45, 100)).toBe(3);
    expect(heatCellTier(70, 100)).toBe(4);
    expect(heatCellTier(80, 100)).toBe(5);
    expect(heatCellTier(250, 100)).toBe(5);

    expect(tradeDotRadius(0)).toBe(3);
    expect(tradeDotRadius(-5)).toBe(3);
    expect(tradeDotRadius(Number.NaN)).toBe(3);
    expect(tradeDotRadius(25)).toBeCloseTo(5.5, 5);
    expect(tradeDotRadius(500)).toBe(11);
  });

  it("builds SVG plot geometry breaking mid/BBO lines across gaps and nulls, merging gaps, and stacking dual-side DOM bars", () => {
    const doc = makeDoc();
    const plot = buildLiquidityHeatmapPlot(doc);

    expect(plot.gapRects).toHaveLength(1);
    expect(plot.gapRects[0]?.startIndex).toBe(2);
    expect(plot.gapRects[0]?.endIndex).toBe(2);
    // Cols 0-1 form a 2-point mid segment; col 4 is an isolated 1-point mid dot
    expect(plot.midSegments).toHaveLength(1);
    expect(plot.midDots).toHaveLength(1);
    // Step lines break across gaps (col 2) and nulls (col 3 ask) and draw isolated column 4 ask step
    expect(plot.bestBidSegments).toHaveLength(2); // cols 0-1 and cols 3-4
    expect(plot.bestAskSegments).toHaveLength(2); // cols 0-1 and col 4
    expect(plot.bestBidSegments[0]?.split(" ").length).toBe(4);
    expect(plot.cells).toHaveLength(8);
    expect(plot.tradeDots).toHaveLength(2);
    expect(plot.tradeDots[0]?.side).toBe("buy");
    expect(plot.tradeDots[1]?.side).toBe("sell");
    expect(plot.tapeBubbles).toHaveLength(3);
    expect(plot.tapeBubbles.map((b) => b.side)).toEqual([
      "buy",
      "unsigned",
      "sell",
    ]);
    expect(plot.bubbleFillOpacity).toBe(0.44);
    expect(buildLiquidityHeatmapPlot(doc, "hidden").tapeBubbles).toEqual([]);
    // p=0 has bid only, p=1 has BOTH ask and bid (2 bars), p=2 has ask only => 4 bars
    expect(plot.domBars).toHaveLength(4);
    expect(plot.defaultInspectIndex).toBe(4);
    expect(plot.priceTicks).toHaveLength(3);
    expect(plot.timeTicks).toHaveLength(5);
    expect(columnCenterX(plot, 2)).toBeGreaterThan(plot.chartX);
    expect(columnIndexFromRatio(5, 0.5)).toBe(2);
    expect(columnIndexFromRatio(0, 0.5)).toBeNull();
  });

  it("computes relativeBubbleRadius, rolling >200 density opacity, palettes, and partial coverage disclosures", () => {
    expect(relativeBubbleRadius(0, 10, "standard")).toBe(2);
    expect(relativeBubbleRadius(Number.NaN, 0, "compact")).toBe(2);
    expect(relativeBubbleRadius(50, 50, "large")).toBeGreaterThan(
      relativeBubbleRadius(50, 50, "standard")
    );
    expect(relativeBubbleRadius(50, 50, "standard")).toBeGreaterThan(
      relativeBubbleRadius(50, 50, "compact")
    );
    expect(heatTierStopsFor("bookmap")).toBe(HEAT_TIER_STOPS);
    expect(heatTierStopsFor("classic")).toBe(
      HEATMAP_PALETTES.classic.tierStops
    );
    expect(heatTierStopsFor("colorblind")).toBe(
      HEATMAP_PALETTES.colorblind.tierStops
    );

    // Dense >200 bubbles triggers rolling window eviction and lower fill opacity (0.34)
    const manyBubbles = Array.from({ length: 205 }, (_, i) => ({
      buySize: 10 + (i % 7),
      price: 6001,
      sellSize: 2,
      side: "buy" as const,
      size: 12 + (i % 7),
      t: new Date(
        Date.parse("2026-11-23T14:55:00.000Z") + i * 1000
      ).toISOString(),
      trades: 2,
      unknownSize: 0,
    }));
    const densePlot = buildLiquidityHeatmapPlot(
      makeDoc({
        bubbleScale: { maxSize: 18, p95Size: 0, totalBubbles: 205 },
        bubbles: manyBubbles,
      }),
      "compact"
    );
    expect(densePlot.tapeBubbles).toHaveLength(205);
    expect(densePlot.bubbleFillOpacity).toBe(0.34);

    // Partial coverage note when first bubble starts > 2m after first recorded column
    const partial = makeDoc({
      bubbleStepSeconds: null,
      bubbles: [
        {
          buySize: 15,
          price: 6001,
          sellSize: 0,
          side: "buy",
          size: 15,
          t: "2026-11-23T14:58:30.000Z",
          trades: 2,
          unknownSize: 0,
        },
      ],
    });
    expect(depthStatusLine(partial)).toContain("from");
    expect(heatmapRuleLine(partial)).toContain("1s signed volume");
    // Recorded column with null bestBid covers bestBid===null step-line branch
    const askOnlyPlot = buildLiquidityHeatmapPlot(
      makeDoc({
        columns: [
          {
            bestAsk: 6001.25,
            bestBid: null,
            capture: "streamed",
            cells: [{ p: 2, s: 50, side: "ask" }],
            mid: null,
            state: "recorded",
            t: "2026-11-23T14:55:00.000Z",
          },
        ],
      })
    );
    expect(askOnlyPlot.bestBidSegments).toEqual([]);
    expect(askOnlyPlot.bestAskSegments).toHaveLength(1);

    const noneDoc = makeDoc({
      bookLevelsPerSide: 0,
      bubbleSource: "none",
      bubbleStepSeconds: null,
      bubbles: [],
    });
    expect(depthStatusLine(noneDoc)).toContain("no tape bubbles");
    expect(heatmapRuleLine(noneDoc)).toContain("top-10 ceiling");
    expect(heatmapAriaLabel(noneDoc)).not.toContain("levels per side");
  });

  it("handles trailing gaps, zero-p95 cells, single price level, empty documents, and truncated trade rules", () => {
    const emptyDoc = makeDoc({
      bookLevelsPerSide: 0,
      bubbleSource: "large_trades",
      bubbleStepSeconds: null,
      bubbles: [
        {
          buySize: 30,
          price: 6000,
          sellSize: 0,
          side: "buy",
          size: 30,
          t: "2026-11-23T14:56:00.000Z",
          trades: 1,
          unknownSize: 0,
        },
      ],
      capture: "none",
      columns: [],
      currentDom: [],
      priceLevels: [],
      priceMax: null,
      priceMin: null,
      scale: { maxSize: 0, p95Size: 0, totalCells: 0 },
      totals: {
        coveragePct: 0,
        largeTrades: 0,
        recordedColumns: 0,
        snapshots: 0,
        totalColumns: 0,
      },
      trades: [
        {
          capture: "streamed",
          price: 6000,
          side: "buy",
          signing: "quote",
          size: 30,
          t: "2026-11-23T14:56:00.000Z",
        },
      ],
      tradesTruncated: true,
      walls: [],
    });
    const emptyPlot = buildLiquidityHeatmapPlot(emptyDoc);
    expect(emptyPlot.cells).toEqual([]);
    expect(emptyPlot.tradeDots).toEqual([]);
    expect(emptyPlot.tapeBubbles).toEqual([]);
    expect(emptyPlot.domBars).toEqual([]);
    expect(emptyPlot.priceTicks).toEqual([]);
    expect(emptyPlot.timeTicks).toEqual([]);
    expect(emptyPlot.defaultInspectIndex).toBeNull();
    expect(columnCenterX(emptyPlot, 0)).toBe(emptyPlot.chartX);
    expect(depthStatusLine(emptyDoc)).toContain("large prints only");
    expect(heatmapAriaLabel(emptyDoc)).toContain("no recorded L2 depth");
    expect(heatmapRuleLine(emptyDoc)).toContain("newest 1 plotted");
    // Trailing gap + single price level + cell with p95Size=0 (skipped) + non-empty tick dedup
    const singlePriceDoc = makeDoc({
      columns: [
        {
          bestAsk: 6000,
          bestBid: 6000,
          capture: "streamed",
          cells: [{ p: 0, s: 10, side: "both" }],
          mid: 6000,
          state: "recorded",
          t: "2026-11-23T14:55:00.000Z",
        },
        {
          bestAsk: null,
          bestBid: null,
          capture: null,
          cells: [],
          mid: null,
          state: "no_data",
          t: "2026-11-23T14:56:00.000Z",
        },
      ],
      currentDom: [],
      priceLevels: [6000],
      priceMax: 6000,
      priceMin: 6000,
      scale: { maxSize: 10, p95Size: 0, totalCells: 1 },
      trades: [],
    });
    const singlePlot = buildLiquidityHeatmapPlot(singlePriceDoc);
    expect(singlePlot.gapRects).toHaveLength(1);
    expect(singlePlot.gapRects[0]?.endIndex).toBe(1);
    expect(singlePlot.cells).toEqual([]);
    expect(singlePlot.priceTicks).toHaveLength(1);
    expect(singlePlot.midDots).toHaveLength(1);
  });

  it("formats column inspection summaries, wall rows, trade rows, aria label, and rule line", () => {
    const doc = makeDoc();
    expect(inspectColumnSummary(doc, -1)).toBeNull();
    expect(inspectColumnSummary(doc, 99)).toBeNull();

    const rec = inspectColumnSummary(doc, 0);
    expect(rec?.captureLabel).toBe("Streamed");
    expect(rec?.midLabel).toBe("6,001.13");
    expect(rec?.spreadLabel).toBe("0.25");
    expect(rec?.topLevelLabel).toBe("90 ask @ 6,002.00");

    const gap = inspectColumnSummary(doc, 2);
    expect(gap?.captureLabel).toBe("No data gap");
    expect(gap?.midLabel).toBe("No price");
    expect(gap?.spreadLabel).toBe("No spread");
    expect(gap?.topLevelLabel).toBe("No resting depth");

    const sampled = inspectColumnSummary(doc, 3);
    expect(sampled?.captureLabel).toBe("Sampled");
    expect(sampled?.midLabel).toBe("No price");
    expect(sampled?.spreadLabel).toBe("No spread");

    // Out-of-bounds cell p index falls back to "No resting depth"
    const badCellDoc = makeDoc({
      columns: [
        {
          bestAsk: 6001,
          bestBid: 6000,
          capture: "streamed",
          cells: [{ p: 9, s: 50, side: "bid" }],
          mid: 6000.5,
          state: "recorded",
          t: "2026-11-23T14:55:00.000Z",
        },
      ],
    });
    expect(inspectColumnSummary(badCellDoc, 0)?.topLevelLabel).toBe(
      "No resting depth"
    );

    const walls = wallRows(doc);
    expect(walls).toEqual([
      {
        key: "ask:6002",
        persistence: "75% (3 col)",
        price: "6,002.00",
        side: "Ask",
        size: "100",
      },
      {
        key: "bid:6001",
        persistence: "100% (4 col)",
        price: "6,001.00",
        side: "Bid",
        size: "80",
      },
    ]);

    const trades = tradeRows(doc);
    expect(trades).toHaveLength(2);
    expect(trades[0]?.side).toBe("Sell");
    expect(trades[0]?.signing).toBe("Tick");
    expect(trades[1]?.side).toBe("Buy");
    expect(trades[1]?.signing).toBe("Quote");

    expect(rec?.bubbleSummaryLabel).toBe("35 cts (28B / 7S / 0U)");
    expect(gap?.bubbleSummaryLabel).toBe("No prints");
    expect(heatmapAriaLabel(doc)).toContain(
      "ES Bookmap-style liquidity heatmap"
    );
    expect(heatmapRuleLine(doc)).toContain("IBKR CME L2 (10 levels/side");
    expect(heatmapRuleLine(doc)).toContain("relative to recent p95");
    expect(heatmapRuleLine(doc)).not.toContain("newest");
  });

  it("builds clamped iceberg overlay bands, filters out-of-range prices, and formats iceberg table rows", () => {
    const activeBid = {
      detectionMethod: "l2_tape_inferred" as const,
      displayedSize: 10,
      estimatedRemaining: 140,
      exhaustionProb: 0.22,
      filledVolume: 120,
      firstSeenAt: "2026-11-23T14:56:00.000Z",
      lambdaRate: 4,
      lastSeenAt: "2026-11-23T14:58:00.000Z",
      medianDisplayedSize: 10,
      ofi: -12,
      price: 6001,
      refillCount: 6,
      refillRate: 0.5,
      side: "bid" as const,
      status: "active" as const,
      survivalModel: "lognormal_prior" as const,
      tickIndex: 24_004,
      tradedToDisplayedRatio: 12,
      zone: "intact" as const,
    };
    const exhaustedAsk = {
      ...activeBid,
      displayedSize: 0,
      estimatedRemaining: 0,
      exhaustionProb: 1,
      price: 6002,
      side: "ask" as const,
      status: "exhausted" as const,
      tickIndex: 24_008,
      zone: "exhausted" as const,
    };
    const belowMin = { ...activeBid, price: 5990, tickIndex: 23_960 };
    const aboveMax = { ...activeBid, price: 6020, tickIndex: 24_080 };

    const doc = makeDoc({
      icebergs: [activeBid, exhaustedAsk, belowMin, aboveMax],
    });
    const plot = buildLiquidityHeatmapPlot(doc);
    expect(plot.icebergBands).toHaveLength(2);
    expect(plot.icebergBands[0]?.ranOutLabelX).toBeNull();
    expect(plot.icebergBands[1]?.ranOutLabelX).not.toBeNull();

    // Empty priceLevels yields null yOfPrice -> skips safely
    const noLevelsPlot = buildLiquidityHeatmapPlot(
      makeDoc({ icebergs: [activeBid], priceLevels: [] })
    );
    expect(noLevelsPlot.icebergBands).toEqual([]);

    // Formatted iceberg rows and headers
    expect(LIQUIDITY_HEATMAP_ICEBERG_HEADERS).toHaveLength(5);
    const rows = icebergRows(doc);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({
      price: "6,001.00",
      side: "Bid",
      zone: "intact",
    });
    expect(rows[1]).toMatchObject({
      side: "Ask",
      zoneStatus: "RAN OUT",
      zone: "exhausted",
    });
  });
});
