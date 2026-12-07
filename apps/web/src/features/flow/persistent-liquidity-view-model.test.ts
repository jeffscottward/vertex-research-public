import type { FlowLiquidityHeatmap } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import { labFlowLiquidityHeatmap } from "../../lab/fixtures/flow.ts";
import {
  buildLiquidityHeatmapPlot,
  HEAT_TIER_STOPS,
  heatmapRuleLine,
} from "./liquidity-heatmap-view-model.ts";
import {
  buildPersistentLiquidity,
  DEFAULT_PERSISTENCE_SETTINGS,
  heatmapLayer,
  MIN_DRAWN_INTENSITY,
  PERSISTENCE_BIN_OPTIONS,
  PERSISTENT_LEVEL_LIMIT,
  type PersistenceSettings,
  persistenceBinLabel,
  persistenceBinSize,
  persistenceHorizonNote,
  persistenceRuleLine,
  persistentAriaLabel,
  persistentInspectLabel,
  persistentLevelRows,
  persistentLevelsNote,
  persistentPlotCells,
} from "./persistent-liquidity-view-model.ts";

type Column = FlowLiquidityHeatmap["columns"][number];
type Cell = Column["cells"][number];

const base = labFlowLiquidityHeatmap("ES", 120);

/** Chart rows of 0.25 from 6000.00: 8 rows are two 1-point bins, 12 rows are three. */
const rows = (count: number): number[] =>
  Array.from({ length: count }, (_, i) => 6000 + i * 0.25);

/** A recorded column; no best bid or ask unless a test sets one (they mark the touch). */
const recorded = (cells: readonly Cell[]): Column => ({
  bestAsk: null,
  bestBid: null,
  capture: "streamed",
  cells: [...cells],
  mid: 6000.875,
  state: "recorded",
  t: "2026-11-23T15:00:00.000Z",
});

const gap: Column = {
  bestAsk: null,
  bestBid: null,
  capture: null,
  cells: [],
  mid: null,
  state: "no_data",
  t: "2026-11-23T15:00:00.000Z",
};

/** 10-minute columns so a 30-minute horizon fills in three columns. */
const doc = (
  columns: readonly Column[],
  overrides: Partial<FlowLiquidityHeatmap> = {}
): FlowLiquidityHeatmap => ({
  ...base,
  columnSeconds: 600,
  columns: [...columns],
  priceLevels: rows(8),
  priceMax: 6001.75,
  priceMin: 6000,
  priceStep: 0.25,
  ...overrides,
});

const rowSettings: PersistenceSettings = {
  binPoints: 0,
  horizonMinutes: 30,
  thresholdRatio: 1,
};
const pointSettings: PersistenceSettings = { ...rowSettings, binPoints: 1 };

const bid = (p: number, s: number): Cell => ({ p, s, side: "bid" });
const ask = (p: number, s: number): Cell => ({ p, s, side: "ask" });

/** Row 0 holds 100 while rows 1-3 hold 10 each: 3.08× the 32.5 average. */
const bigBidColumn = recorded([
  bid(0, 100),
  bid(1, 10),
  bid(2, 10),
  ask(3, 10),
]);
const evenColumn = recorded([bid(0, 10), bid(1, 10)]);
const BIG_SIZE_WEIGHT = (100 / 32.5 - 1) / 3;

describe("persistenceBinSize", () => {
  it("uses the chart row, whole points rounded up to whole rows, and 0 for a bad step", () => {
    expect(persistenceBinSize(0.25, 0)).toBe(0.25);
    expect(persistenceBinSize(0.25, 1)).toBe(1);
    expect(persistenceBinSize(0.75, 1)).toBe(1.5);
    expect(persistenceBinSize(2, 1)).toBe(2);
    expect(persistenceBinSize(0, 1)).toBe(0);
    expect(persistenceBinSize(Number.NaN, 1)).toBe(0);
  });
});

describe("persistenceBinLabel", () => {
  it("says when the chart rows are already as tall as the chosen bin", () => {
    const [row, point] = PERSISTENCE_BIN_OPTIONS;
    if (row === undefined || point === undefined) throw new Error("options");
    expect(persistenceBinLabel(row, 2)).toBe("Chart row");
    expect(persistenceBinLabel(point, 0.25)).toBe("1 point");
    expect(persistenceBinLabel(point, 1)).toBe("1 point (= chart row)");
    expect(persistenceBinLabel(point, 3)).toBe("1 point (= chart row)");
  });
});

describe("buildPersistentLiquidity", () => {
  it("draws only above-average bins and heats them as observed time grows", () => {
    const result = buildPersistentLiquidity(
      doc([bigBidColumn, bigBidColumn, bigBidColumn]),
      rowSettings
    );
    expect(result.binSize).toBe(0.25);
    expect(result.horizonSeconds).toBe(1800);
    expect(result.cells.map((cell) => cell.column)).toEqual([0, 1, 2]);
    expect(result.cells.map((cell) => cell.restingSeconds)).toEqual([
      600, 1200, 1800,
    ]);
    expect(result.cells.map((cell) => cell.tier)).toEqual([2, 3, 4]);
    expect(result.cells[0]?.intensity).toBeCloseTo(BIG_SIZE_WEIGHT / 3, 3);
    expect(result.cells[2]?.intensity).toBeCloseTo(BIG_SIZE_WEIGHT, 3);
    expect(result.cells[0]).toMatchObject({
      highIndex: 0,
      highPrice: 6000,
      lowIndex: 0,
      lowPrice: 6000,
      side: "bid",
      size: 100,
    });
    expect(result.cells[0]?.relative).toBeCloseTo(100 / 32.5, 3);
    expect(result.levels).toHaveLength(1);
    expect(result).toMatchObject({ levelCount: 1, levelsColumn: 2 });
  });

  it("reaches full heat at the horizon for a bin at or past saturation size", () => {
    const hot = recorded([
      ask(0, 1000),
      ask(1, 1),
      ask(2, 1),
      ask(3, 1),
      ask(4, 1),
    ]);
    const full = buildPersistentLiquidity(doc([hot, hot, hot]), rowSettings);
    expect(full.cells.at(-1)).toMatchObject({
      intensity: 1,
      side: "ask",
      tier: 5,
    });
    expect(full.maxReachableWeight).toBe(1);
  });

  it("leaves faint bins undrawn while their time still counts", () => {
    const result = buildPersistentLiquidity(
      doc([bigBidColumn, bigBidColumn, bigBidColumn]),
      { ...rowSettings, horizonMinutes: 360 }
    );
    expect(result.cells.map((cell) => cell.restingSeconds)).toEqual([1800]);
    expect(result.cells[0]?.intensity).toBeGreaterThanOrEqual(
      MIN_DRAWN_INTENSITY
    );
  });

  it("holds the time through one miss and resets it after two misses in a row", () => {
    const oneMiss = buildPersistentLiquidity(
      doc([bigBidColumn, evenColumn, bigBidColumn]),
      rowSettings
    );
    expect(oneMiss.cells.map((cell) => cell.restingSeconds)).toEqual([
      600, 1200,
    ]);
    const twoMisses = buildPersistentLiquidity(
      doc([bigBidColumn, evenColumn, evenColumn, bigBidColumn]),
      rowSettings
    );
    expect(twoMisses.cells.map((cell) => cell.restingSeconds)).toEqual([
      600, 600,
    ]);
  });

  it("holds the time through no-data gaps, empty columns, and rows outside the recorded book", () => {
    // Column 2 only sees rows 5-7 (price moved up), so row 0 is unobserved there.
    const movedAway = recorded([ask(5, 10), ask(6, 40), ask(7, 11)]);
    const result = buildPersistentLiquidity(
      doc([bigBidColumn, gap, movedAway, recorded([]), bigBidColumn]),
      rowSettings
    );
    const rowZero = result.cells.filter((cell) => cell.binKey === 24_000);
    expect(rowZero.map((cell) => [cell.column, cell.restingSeconds])).toEqual([
      [0, 600],
      [4, 1200],
    ]);
    expect(
      result.cells.filter((cell) => cell.column === 2).map((c) => c.lowIndex)
    ).toEqual([6]);
    expect(result.levelsColumn).toBe(4);
    expect(result.maxReachableWeight).toBe(1);
  });

  it("merges rows into 1-point bins so a tick move inside a bin keeps the time", () => {
    const atRow0 = recorded([bid(0, 100), ask(4, 5), ask(5, 5), ask(7, 1)]);
    // Row 0 keeps a small size so the whole bin is still inside the recorded book.
    const atRow1 = recorded([
      bid(0, 1),
      bid(1, 100),
      ask(4, 5),
      ask(5, 5),
      ask(7, 1),
    ]);
    const result = buildPersistentLiquidity(
      doc([atRow0, atRow1]),
      pointSettings
    );
    expect(result.binSize).toBe(1);
    expect(result.cells.map((cell) => cell.restingSeconds)).toEqual([
      600, 1200,
    ]);
    expect(result.cells[0]).toMatchObject({
      highIndex: 3,
      highPrice: 6000.75,
      lowIndex: 0,
      lowPrice: 6000,
    });
  });

  it("moves the time to the next bin when an order crosses a bin edge by one tick", () => {
    const twelve = { priceLevels: rows(12), priceMax: 6002.75 };
    const small = [bid(0, 1), bid(1, 1), bid(2, 1)];
    const asks = [ask(8, 1), ask(9, 1), ask(10, 1), ask(11, 1)];
    const before = recorded([...small, bid(3, 100), ...asks]);
    const after = recorded([...small, bid(4, 100), ...asks]);
    const result = buildPersistentLiquidity(
      doc([before, after], twelve),
      pointSettings
    );
    expect(
      result.cells.map((cell) => [cell.binKey, cell.restingSeconds])
    ).toEqual([
      [6000, 600],
      [6001, 1200],
    ]);
    // A neighbour that is above the threshold itself keeps its own time.
    const both = recorded([
      ...small,
      bid(3, 100),
      bid(4, 100),
      ...asks.slice(1),
    ]);
    const kept = buildPersistentLiquidity(
      doc([before, both], twelve),
      pointSettings
    );
    expect(
      kept.cells.map((cell) => [cell.column, cell.binKey, cell.restingSeconds])
    ).toEqual([
      [0, 6000, 600],
      [1, 6000, 1200],
      [1, 6001, 600],
    ]);
  });

  it("takes the longer of two neighbour runs", () => {
    const twelve = { priceLevels: rows(12), priceMax: 6002.75 };
    // Bins 6000 and 6002 both have runs; then both drop and bin 6001 rises.
    const low = recorded([bid(0, 100), bid(4, 1), ask(8, 1), ask(11, 1)]);
    const high = recorded([bid(0, 1), bid(4, 1), ask(8, 1), ask(11, 100)]);
    const middle = recorded([bid(0, 1), bid(4, 100), ask(8, 1), ask(11, 1)]);
    const result = buildPersistentLiquidity(
      doc([low, low, high, middle], twelve),
      { ...pointSettings, horizonMinutes: 60 }
    );
    expect(result.cells.at(-1)).toMatchObject({
      binKey: 6001,
      restingSeconds: 1800,
    });
  });

  it("does not count a partly seen edge bin or a bin at the touch", () => {
    const twelve = { priceLevels: rows(12), priceMax: 6002.75 };
    const middle = [bid(4, 1), bid(5, 1), ask(8, 1), ask(11, 1)];
    const full = recorded([bid(0, 100), ...middle]);
    // Only rows 2 and 3 of bin 6000 are recorded: it is unobserved, so its time is held.
    const partial = recorded([bid(2, 1), bid(3, 1), ...middle]);
    const held = buildPersistentLiquidity(
      doc([full, partial, partial, full], twelve),
      pointSettings
    );
    expect(held.cells.map((cell) => cell.restingSeconds)).toEqual([600, 1200]);
    // A column that sees no whole bin observes nothing at all.
    const sliver = recorded([bid(1, 5), bid(2, 5)]);
    const unseen = buildPersistentLiquidity(
      doc([full, sliver, sliver, full], twelve),
      pointSettings
    );
    expect(unseen.cells.map((cell) => cell.restingSeconds)).toEqual([
      600, 1200,
    ]);
    // Bid and ask in one bin is the touch: never drawn, and its time is held.
    const touch = recorded([bid(0, 100), ask(1, 100), ...middle]);
    const touched = buildPersistentLiquidity(
      doc([full, touch, touch, full], twelve),
      pointSettings
    );
    expect(touched.cells.map((cell) => cell.restingSeconds)).toEqual([
      600, 1200,
    ]);
  });

  it("starts again when the side of a bin changes and never inherits across sides", () => {
    const bidWall = recorded([bid(0, 100), bid(1, 10), ask(2, 10), ask(3, 10)]);
    const askWall = recorded([bid(1, 10), ask(0, 100), ask(2, 10), ask(3, 10)]);
    const flipped = buildPersistentLiquidity(
      doc([bidWall, bidWall, askWall]),
      rowSettings
    );
    expect(
      flipped.cells.map((cell) => [cell.side, cell.restingSeconds])
    ).toEqual([
      ["bid", 600],
      ["bid", 1200],
      ["ask", 600],
    ]);
    const twelve = { priceLevels: rows(12), priceMax: 6002.75 };
    const small = [bid(0, 1), bid(1, 1), bid(2, 1)];
    const asks = [ask(8, 1), ask(9, 1), ask(10, 1), ask(11, 1)];
    const bidAtEdge = recorded([...small, bid(3, 100), ...asks]);
    const askAcross = recorded([...small, ask(4, 100), ...asks]);
    const crossed = buildPersistentLiquidity(
      doc([bidAtEdge, askAcross], twelve),
      pointSettings
    );
    expect(
      crossed.cells.map((cell) => [cell.binKey, cell.restingSeconds])
    ).toEqual([
      [6000, 600],
      [6001, 600],
    ]);
  });

  it("takes a longer neighbour run over the bin's own shorter run", () => {
    const twelve = { priceLevels: rows(12), priceMax: 6002.75 };
    const small = [bid(0, 1), bid(1, 1), bid(2, 1)];
    const asks = [ask(8, 1), ask(9, 1), ask(10, 1), ask(11, 1)];
    const wall = recorded([...small, bid(3, 100), bid(4, 1), ...asks]);
    const spike = recorded([...small, bid(3, 100), bid(4, 100), ...asks]);
    const moved = recorded([...small, bid(4, 100), ...asks]);
    const result = buildPersistentLiquidity(
      doc([wall, wall, spike, wall, moved], twelve),
      { ...pointSettings, horizonMinutes: 60 }
    );
    expect(result.cells.at(-1)).toMatchObject({
      binKey: 6001,
      restingSeconds: 3000,
    });
  });

  it("never moves a run between two adjacent walls that both stay", () => {
    const twelve = { priceLevels: rows(12), priceMax: 6002.75 };
    const small = [bid(0, 1), bid(1, 1), bid(2, 1)];
    const asks = [ask(8, 1), ask(9, 1), ask(10, 1), ask(11, 1)];
    const aOnly = recorded([...small, bid(3, 100), bid(4, 1), ...asks]);
    const both = recorded([...small, bid(3, 100), bid(4, 100), ...asks]);
    const aDips = recorded([...small, bid(3, 1), bid(4, 100), ...asks]);
    const result = buildPersistentLiquidity(
      doc([aOnly, both, aDips, both], twelve),
      { ...pointSettings, horizonMinutes: 60 }
    );
    expect(
      result.cells
        .filter((cell) => cell.column === 3)
        .map((cell) => [cell.binKey, cell.restingSeconds])
    ).toEqual([
      [6000, 1800],
      [6001, 1800],
    ]);
  });

  it("leaves out the bins of the best bid and best ask", () => {
    const column = {
      ...bigBidColumn,
      bestAsk: 6000.25,
      bestBid: 6000,
    };
    expect(buildPersistentLiquidity(doc([column]), rowSettings).cells).toEqual(
      []
    );
    const askOnly = { ...bigBidColumn, bestAsk: 6001.75, bestBid: null };
    expect(
      buildPersistentLiquidity(doc([askOnly]), rowSettings).cells
    ).toHaveLength(1);
  });

  it("keeps the newest recorded column for the table even when it shows nothing", () => {
    const result = buildPersistentLiquidity(
      doc([bigBidColumn, recorded([])]),
      rowSettings
    );
    expect(result).toMatchObject({
      levelCount: 0,
      levels: [],
      levelsColumn: 1,
    });
  });

  it("applies the 1.5× and 2× thresholds", () => {
    const column = recorded([bid(0, 30), bid(1, 10), bid(2, 10)]);
    // Average 16.67: 30 is 1.8× average.
    const columns = [column, column, column];
    expect(
      buildPersistentLiquidity(doc(columns), {
        ...rowSettings,
        thresholdRatio: 1.5,
      }).cells.map((cell) => cell.column)
    ).toEqual([1, 2]);
    expect(
      buildPersistentLiquidity(doc(columns), {
        ...rowSettings,
        thresholdRatio: 2,
      }).cells
    ).toEqual([]);
  });

  it("ignores cells with no size or an unknown row and returns nothing without a grid", () => {
    const column = recorded([bid(0, 0), bid(99, 50)]);
    expect(buildPersistentLiquidity(doc([column]), rowSettings).cells).toEqual(
      []
    );
    const noGrid = buildPersistentLiquidity(
      doc([bigBidColumn], { priceLevels: [], priceMin: null }),
      rowSettings
    );
    expect(noGrid).toMatchObject({
      cells: [],
      levelCount: 0,
      levels: [],
      levelsColumn: null,
    });
    expect(
      buildPersistentLiquidity(
        doc([bigBidColumn], { priceMin: null }),
        rowSettings
      ).cells
    ).toEqual([]);
    expect(
      buildPersistentLiquidity(
        doc([bigBidColumn], { priceStep: 0 }),
        rowSettings
      ).binSize
    ).toBe(0);
  });

  it("orders the newest column's levels by heat, size, then price and limits them", () => {
    const flat = buildPersistentLiquidity(
      doc([recorded(Array.from({ length: 8 }, (_, p) => bid(p, 101)))]),
      rowSettings
    );
    expect(flat.levels).toEqual([]);
    const wide = buildPersistentLiquidity(
      doc([
        recorded([
          bid(0, 900),
          bid(1, 600),
          bid(2, 600),
          bid(3, 100),
          ask(4, 100),
          ask(5, 100),
          ask(6, 100),
          ask(7, 100),
        ]),
      ]),
      rowSettings
    );
    expect(wide.levels.map((level) => level.lowPrice)).toEqual([
      6000, 6000.5, 6000.25,
    ]);
    const many = Array.from({ length: 20 }, (_, p) =>
      bid(p, p < 10 ? 100 + p : 1)
    );
    const manyDoc = doc([recorded(many), recorded(many), recorded(many)], {
      priceLevels: rows(20),
    });
    const big = buildPersistentLiquidity(manyDoc, rowSettings);
    expect(big.levels).toHaveLength(PERSISTENT_LEVEL_LIMIT);
    expect(big.levelCount).toBe(10);
    expect(persistentAriaLabel(big, "ES")).toContain("10 price bins above");
    expect(persistentLevelsNote(manyDoc, big)).toBe(
      "10 price bins above the threshold in the newest recorded column (10:00:00 ET), hottest first (top 8 shown)."
    );
    expect(big.levels[0]?.lowIndex).toBe(9);
  });
});

describe("persistentPlotCells", () => {
  const plot = { chartHeight: 80, chartX: 10, chartY: 5, columnWidth: 20 };

  it("maps bins to rects in the depth plot geometry", () => {
    const result = buildPersistentLiquidity(doc([bigBidColumn]), rowSettings);
    expect(persistentPlotCells(result, plot, 8)).toEqual([
      {
        height: 10,
        key: "0:24000",
        side: "bid",
        size: 100,
        tier: 2,
        width: 20.4,
        x: 10,
        y: 75,
      },
    ]);
    expect(persistentPlotCells(result, plot, 0)).toEqual([]);
  });

  it("keeps a minimum width of 1 and stacks a 4-row bin", () => {
    const column = recorded([
      bid(0, 100),
      ask(4, 1),
      ask(5, 1),
      ask(6, 1),
      ask(7, 1),
    ]);
    const result = buildPersistentLiquidity(doc([column]), pointSettings);
    const [rect] = persistentPlotCells(
      result,
      { ...plot, columnWidth: 0.2 },
      8
    );
    expect(rect).toMatchObject({ height: 40, width: 1, y: 45 });
  });
});

describe("text helpers", () => {
  const three = buildPersistentLiquidity(
    doc([bigBidColumn, bigBidColumn, bigBidColumn]),
    rowSettings
  );

  it("formats table rows with price range, side, ratio, time, and weight", () => {
    expect(persistentLevelRows(three)).toEqual([
      {
        key: "24000",
        price: "6,000.00",
        relative: "3.1×",
        resting: "30m",
        side: "Bid",
        size: "100",
        weight: "69%",
      },
    ]);
    const binned = buildPersistentLiquidity(
      doc([recorded([ask(0, 60), ask(4, 1), ask(7, 1)])]),
      pointSettings
    );
    expect(persistentLevelRows(binned)[0]).toMatchObject({
      price: "6,000.00–6,000.75",
      side: "Ask",
    });
  });

  it("states the rule and the horizon note only when recorded time is too short", () => {
    expect(persistenceRuleLine(three, rowSettings)).toBe(
      "Persistent levels: 0.25 price bins with more than the average bin size of their column · heat = size above that threshold (full at 4× average) × observed time above it (full at 30m) · time only counts while the recorded top-10 book sees the whole bin; gaps and unseen bins hold it · bins at the touch (best bid, best ask, or both sides) are left out"
    );
    expect(
      persistenceRuleLine(three, { ...rowSettings, thresholdRatio: 1.5 })
    ).toContain("more than 1.5× the average bin size");
    expect(persistenceHorizonNote(three)).toBeNull();
    expect(
      persistenceHorizonNote(buildPersistentLiquidity(doc([gap]), rowSettings))
    ).toBeNull();
    const short = buildPersistentLiquidity(doc([bigBidColumn, gap]), {
      ...rowSettings,
      horizonMinutes: 60,
    });
    expect(persistenceHorizonNote(short)).toBe(
      "The recorded columns of this window are shorter than the 1h horizon, so no level can reach more than 17% time weight. Choose a longer window or a shorter horizon."
    );
  });

  it("names the newest recorded column above the table, or says that no bin qualifies", () => {
    const document = doc([bigBidColumn, bigBidColumn, bigBidColumn]);
    expect(persistentLevelsNote(document, three)).toBe(
      "1 price bin above the threshold in the newest recorded column (10:00:00 ET), hottest first."
    );
    const none = buildPersistentLiquidity(doc([evenColumn]), rowSettings);
    const noBins =
      "No price bin is above the threshold with visible heat in the newest recorded column.";
    expect(persistentLevelsNote(doc([evenColumn]), none)).toBe(noBins);
    expect(
      persistentLevelsNote(
        doc([gap]),
        buildPersistentLiquidity(doc([gap]), rowSettings)
      )
    ).toBe(noBins);
    expect(persistentLevelsNote(doc([]), three)).toBe(noBins);
  });

  it("labels the hottest bin of an inspected column", () => {
    expect(persistentInspectLabel(three, 2)).toBe(
      "6,000.00 bid · 69% after 30m"
    );
    expect(persistentInspectLabel(three, 7)).toBe("none");
  });

  it("summarises the newest recorded column for screen readers", () => {
    expect(persistentAriaLabel(three, "ES")).toBe(
      "ES persistent levels: 1 price bin above the threshold in the newest recorded column; hottest 6,000.00 at 69% weight after 30m."
    );
    const none = buildPersistentLiquidity(doc([gap]), rowSettings);
    expect(persistentAriaLabel(none, "ES")).toBe(
      "ES persistent levels: no price bin is above the threshold in the newest recorded column."
    );
  });
});

describe("heatmapLayer", () => {
  const depthPlot = buildLiquidityHeatmapPlot(base);

  it("passes the depth plot through in the depth view", () => {
    const layer = heatmapLayer(base, depthPlot, "depth", rowSettings);
    expect(layer.cells).toBe(depthPlot.cells);
    expect(layer.legendStops).toBe(HEAT_TIER_STOPS);
    expect(layer).toMatchObject({
      horizonNote: null,
      legendTitle: "Depth",
      levelsNote: null,
      persistent: null,
      persistentRows: null,
      ruleLine: heatmapRuleLine(base),
    });
  });

  it("builds persistent cells, rows, notes, caption and rule in the persistent view", () => {
    const layer = heatmapLayer(base, depthPlot, "persistent", {
      ...DEFAULT_PERSISTENCE_SETTINGS,
      horizonMinutes: 360,
    });
    expect(layer.legendTitle).toBe("Persistence");
    expect(layer.legendStops.map((stop) => stop.label)).toEqual([
      "Cold",
      "Cool",
      "Warm",
      "Hot",
      "Hottest",
    ]);
    expect(layer.legendStops.map((stop) => stop.fill)).toEqual(
      HEAT_TIER_STOPS.map((stop) => stop.fill)
    );
    expect(layer.cells.length).toBeGreaterThan(0);
    expect(layer.cells.length).toBeLessThan(depthPlot.cells.length);
    expect(layer.persistent?.cells.length).toBe(layer.cells.length);
    expect(layer.caption).toContain("ES persistent levels:");
    expect(layer.ruleLine).toContain("full at 6h");
    expect(layer.horizonNote).toContain("6h horizon");
    expect(layer.levelsNote).not.toBeNull();
    expect(layer.ruleLine).toContain("IBKR CME L2");

    const colorblind = heatmapLayer(
      { ...base, bookLevelsPerSide: 0 },
      depthPlot,
      "persistent",
      rowSettings,
      "colorblind"
    );
    expect(colorblind.legendStops[0]?.fill).toBe("var(--vx-viz-muted)");
    expect(colorblind.ruleLine).toContain("top-10 ceiling");
  });

  it("picks the longer-running neighbour donor when both adjacent bins drop below threshold simultaneously", () => {
    const twoDonorDoc: FlowLiquidityHeatmap = {
      ...base,
      columnSeconds: 60,
      columns: [
        // Col 0: only bin 1 (price 6001) is strong
        {
          bestAsk: 6000.25,
          bestBid: 6000,
          capture: "streamed",
          cells: [
            { p: 0, s: 10, side: "bid" },
            { p: 1, s: 120, side: "ask" },
            { p: 2, s: 10, side: "ask" },
            { p: 3, s: 10, side: "ask" },
            { p: 4, s: 10, side: "ask" },
          ],
          mid: 6000.125,
          state: "recorded",
          t: "2026-11-23T14:55:00.000Z",
        },
        // Col 1: both bin 1 (older run) and bin 3 (newer run) are strong
        {
          bestAsk: 6000.25,
          bestBid: 6000,
          capture: "streamed",
          cells: [
            { p: 0, s: 10, side: "bid" },
            { p: 1, s: 120, side: "ask" },
            { p: 2, s: 10, side: "ask" },
            { p: 3, s: 120, side: "ask" },
            { p: 4, s: 10, side: "ask" },
          ],
          mid: 6000.125,
          state: "recorded",
          t: "2026-11-23T14:56:00.000Z",
        },
        // Col 2: both bin 1 & bin 3 drop below threshold while middle bin 2 rises above
        {
          bestAsk: 6000.25,
          bestBid: 6000,
          capture: "streamed",
          cells: [
            { p: 0, s: 10, side: "bid" },
            { p: 1, s: 10, side: "ask" },
            { p: 2, s: 150, side: "ask" },
            { p: 3, s: 10, side: "ask" },
            { p: 4, s: 10, side: "ask" },
          ],
          mid: 6000.125,
          state: "recorded",
          t: "2026-11-23T14:57:00.000Z",
        },
      ],
      priceLevels: [6000, 6001, 6002, 6003, 6004],
      priceMax: 6004,
      priceMin: 6000,
      priceStep: 1,
    };
    const persistent = buildPersistentLiquidity(twoDonorDoc, rowSettings);
    const inherited = persistent.levels.find((lvl) => lvl.lowPrice === 6002);
    expect(inherited?.restingSeconds).toBe(180);
  });
});
