// What: pure view-model of the "Persistent levels" view of the /flow liquidity heatmap: it turns
// the recorded flow-liquidity-heatmap.v1 columns into a heatmap that stays cold except at price
// bins whose resting size has been above the column average for a long observed time. Each bin's
// intensity is its relative size weighted by how long it has rested above average, so an old
// large order keeps heating up while its size stays the same (the Bookmap "persistent resting
// orders" idea from IG reel DgTq_F2RU3n).
// Research only: describes recorded CME L2 resting depth, never a trade signal.
// Used by: apps/web/src/components/portal/flow-liquidity-heatmap-panel.tsx.
// See: docs/vertex-rebuild/persistent-liquidity-levels.md.
import type { FlowLiquidityHeatmap } from "@darkfactory/api";

import { formatDuration, formatEtSeconds, formatPrice } from "./format.ts";
import {
  type HeatmapPalette,
  type HeatmapPlotCell,
  type HeatTierStop,
  heatCellTier,
  heatmapAriaLabel,
  heatmapRuleLine,
  heatTierStopsFor,
  type LiquidityHeatmapPlot,
  type VisibleHeatTier,
} from "./liquidity-heatmap-view-model.ts";

/** Which layer the heatmap draws: raw resting depth or persistence-weighted levels. */
export type HeatmapView = "depth" | "persistent";

export const HEATMAP_VIEW_OPTIONS: readonly Readonly<{
  label: string;
  value: HeatmapView;
}>[] = Object.freeze([
  { label: "Resting depth", value: "depth" },
  { label: "Persistent levels", value: "persistent" },
]);

export type PersistenceHorizonMinutes = 30 | 60 | 120 | 360;
export type PersistenceBinPoints = 0 | 1;
export type PersistenceThresholdRatio = 1 | 1.5 | 2;

export const PERSISTENCE_HORIZON_OPTIONS: readonly Readonly<{
  label: string;
  minutes: PersistenceHorizonMinutes;
}>[] = Object.freeze([
  { label: "30 min", minutes: 30 },
  { label: "1 h", minutes: 60 },
  { label: "2 h", minutes: 120 },
  { label: "6 h", minutes: 360 },
]);

export const PERSISTENCE_BIN_OPTIONS: readonly Readonly<{
  label: string;
  points: PersistenceBinPoints;
}>[] = Object.freeze([
  { label: "Chart row", points: 0 },
  { label: "1 point", points: 1 },
]);

export const PERSISTENCE_THRESHOLD_OPTIONS: readonly Readonly<{
  label: string;
  ratio: PersistenceThresholdRatio;
}>[] = Object.freeze([
  { label: "Above average", ratio: 1 },
  { label: "1.5× average", ratio: 1.5 },
  { label: "2× average", ratio: 2 },
]);

/** Select label of a bin option; says when the chart rows are already that tall or taller. */
export const persistenceBinLabel = (
  option: (typeof PERSISTENCE_BIN_OPTIONS)[number],
  priceStep: number
): string =>
  option.points > 0 &&
  persistenceBinSize(priceStep, option.points) === priceStep
    ? `${option.label} (= chart row)`
    : option.label;

/** The three knobs of the persistent view. */
export type PersistenceSettings = Readonly<{
  binPoints: PersistenceBinPoints;
  horizonMinutes: PersistenceHorizonMinutes;
  thresholdRatio: PersistenceThresholdRatio;
}>;

export const DEFAULT_PERSISTENCE_SETTINGS: PersistenceSettings = Object.freeze({
  binPoints: 1,
  horizonMinutes: 60,
  thresholdRatio: 1,
});

/** Relative size (multiple of the column average) at which the size weight reaches 1. */
const PERSISTENCE_SIZE_SATURATION = 4;

/** Rows in the persistent-levels table. */
export const PERSISTENT_LEVEL_LIMIT = 8;

export const PERSISTENT_LEVEL_HEADERS = Object.freeze([
  "Price bin",
  "Side",
  "Size",
  "Vs avg",
  "Time above threshold",
  "Weight",
] as const);

/** Legend stops of the persistent view: same colors as depth tiers, labelled cold to hot. */
const PERSISTENCE_TIER_LABELS = ["Cold", "Cool", "Warm", "Hot", "Hottest"];
const persistenceTierStopsFor = (
  palette: HeatmapPalette
): readonly HeatTierStop[] =>
  heatTierStopsFor(palette).map((stop, index) => ({
    ...stop,
    label: PERSISTENCE_TIER_LABELS[index] as string,
  }));

/** A persistent bin is one side of the book: bins holding both bid and ask are the touch. */
type CellSide = "ask" | "bid";

/** One price bin of one recorded column that is above the size threshold. */
export type PersistentCell = Readonly<{
  binKey: number;
  column: number;
  highIndex: number;
  highPrice: number;
  intensity: number;
  lowIndex: number;
  lowPrice: number;
  relative: number;
  restingSeconds: number;
  side: CellSide;
  size: number;
  tier: VisibleHeatTier;
}>;

export type PersistentLiquidity = Readonly<{
  binSize: number;
  /** Drawn cells: bins above the threshold with at least MIN_DRAWN_INTENSITY heat. */
  cells: readonly PersistentCell[];
  horizonSeconds: number;
  /** Drawn bins of the newest recorded column, hottest first, at most PERSISTENT_LEVEL_LIMIT. */
  levels: readonly PersistentCell[];
  /** All drawn bins of the newest recorded column (the table shows the first few). */
  levelCount: number;
  /** Column index of the newest recorded column, or null when no column was observed. */
  levelsColumn: number | null;
  /** Highest time weight a bin can reach from the recorded columns (1 when they cover the horizon). */
  maxReachableWeight: number;
}>;

/** Cells under this heat are not drawn, so most of the map stays transparent. */
export const MIN_DRAWN_INTENSITY = 0.05;

/** Observed columns in a row at or below the threshold before a bin's time resets. */
const RESET_AFTER_MISSES = 2;

interface BinSum {
  ask: boolean;
  bid: boolean;
  size: number;
}

type ColumnBins = Readonly<{
  maxRow: number;
  minRow: number;
  sums: Map<number, BinSum>;
}>;

const roundTo = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

/**
 * Bin height in price units: the chart row (priceStep) or the chosen whole points, rounded up to a
 * whole number of chart rows so every bin maps to complete rows.
 */
export const persistenceBinSize = (
  priceStep: number,
  binPoints: PersistenceBinPoints
): number => {
  if (!(Number.isFinite(priceStep) && priceStep > 0)) return 0;
  if (binPoints === 0) return priceStep;
  const rows = Math.max(1, Math.ceil(binPoints / priceStep - 1e-9));
  return roundTo(rows * priceStep, 6);
};

const sumColumnBins = (
  column: FlowLiquidityHeatmap["columns"][number],
  priceLevels: readonly number[],
  binSize: number
): ColumnBins => {
  const sums = new Map<number, BinSum>();
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = Number.NEGATIVE_INFINITY;
  for (const cell of column.cells) {
    const price = priceLevels[cell.p];
    if (price === undefined || !(cell.s > 0)) continue;
    minRow = Math.min(minRow, cell.p);
    maxRow = Math.max(maxRow, cell.p);
    const key = Math.floor((price + 1e-9) / binSize);
    const sum = sums.get(key) ?? { ask: false, bid: false, size: 0 };
    sum.size += cell.s;
    if (cell.side !== "ask") sum.bid = true;
    if (cell.side !== "bid") sum.ask = true;
    sums.set(key, sum);
  }
  return { maxRow, minRow, sums };
};

const compareLevels = (a: PersistentCell, b: PersistentCell): number =>
  b.intensity - a.intensity || b.size - a.size || b.lowPrice - a.lowPrice;

type Grid = Readonly<{
  binSize: number;
  priceMin: number;
  priceStep: number;
  rowsPerBin: number;
}>;

/** First chart row of a bin (may be outside the grid at the edges). */
const binFirstRow = (key: number, grid: Grid): number =>
  Math.round((roundTo(key * grid.binSize, 6) - grid.priceMin) / grid.priceStep);

type ObservedBin = Readonly<{ side: CellSide; size: number }>;

/**
 * The bins of one column that count: every row of the bin lies inside the column's recorded rows
 * (a partly seen edge bin may hide a large order on its unseen rows), and the bin is not at the
 * touch: it holds neither both bid and ask size nor the column's best bid or best ask price (size
 * there marks where price sits, not an old order).
 */
const observedBins = (
  bins: ColumnBins,
  column: FlowLiquidityHeatmap["columns"][number],
  grid: Grid
): Map<number, ObservedBin> => {
  const touch = new Set(
    [column.bestBid, column.bestAsk]
      .filter((price): price is number => price !== null)
      .map((price) => Math.floor((price + 1e-9) / grid.binSize))
  );
  const observed = new Map<number, ObservedBin>();
  const keys = [...bins.sums.keys()];
  for (let key = Math.min(...keys); key <= Math.max(...keys); key += 1) {
    const first = binFirstRow(key, grid);
    const sum = bins.sums.get(key);
    if (
      first < bins.minRow ||
      first + grid.rowsPerBin - 1 > bins.maxRow ||
      touch.has(key) ||
      (sum?.bid === true && sum.ask)
    ) {
      continue;
    }
    observed.set(key, {
      side: sum?.bid === true ? "bid" : "ask",
      size: sum?.size ?? 0,
    });
  }
  return observed;
};

/** Observed time above the threshold of one bin, and the book side it was earned on. */
type Run = Readonly<{ seconds: number; side: CellSide }>;

type RunState = Readonly<{
  misses: Map<number, number>;
  runs: Map<number, Run>;
}>;

/** Seconds of a bin's run on one side; a run earned on the other side does not count. */
const runSeconds = (state: RunState, key: number, side: CellSide): number => {
  const run = state.runs.get(key);
  return run?.side === side ? run.seconds : 0;
};

/**
 * Moves the run of a same-side neighbour bin (key ± 1) that fell to or below the threshold in
 * this column to a bin that rose above it (no same-side run, or a miss counted), when the
 * neighbour's run is longer than the bin's own: an order that moves one tick across a bin edge
 * keeps its time, and two adjacent walls never swap their runs.
 */
const inheritNeighbourRuns = (
  above: ReadonlyMap<number, ObservedBin>,
  below: ReadonlySet<number>,
  state: RunState
): void => {
  for (const [key, bin] of above) {
    const own = runSeconds(state, key, bin.side);
    // A bin that was above the threshold in its last observed column keeps its own run.
    if (own > 0 && !state.misses.has(key)) continue;
    const donor = [key - 1, key + 1]
      .filter(
        (neighbour) =>
          below.has(neighbour) && runSeconds(state, neighbour, bin.side) > own
      )
      .sort(
        (a, b) =>
          runSeconds(state, b, bin.side) - runSeconds(state, a, bin.side)
      )[0];
    if (donor === undefined) continue;
    state.runs.set(key, state.runs.get(donor) as Run);
    state.runs.delete(donor);
    state.misses.delete(donor);
  }
};

/** Counts a miss for each run at or below the threshold; resets it after RESET_AFTER_MISSES. */
const countMisses = (below: ReadonlySet<number>, state: RunState): void => {
  for (const key of below) {
    if (!state.runs.has(key)) continue;
    const misses = (state.misses.get(key) ?? 0) + 1;
    if (misses >= RESET_AFTER_MISSES) {
      state.runs.delete(key);
      state.misses.delete(key);
    } else {
      state.misses.set(key, misses);
    }
  }
};

/**
 * Persistence-weighted resting liquidity. Per recorded column, sizes are summed into price bins
 * and only observed bins count (see observedBins). A bin is above the threshold while its size is
 * more than `thresholdRatio` times the average observed bin size of that column. Each column
 * above it adds `columnSeconds` of observed time on that book side (a side change starts again);
 * RESET_AFTER_MISSES observed columns in a row at or below it reset the time. Unobserved bins and
 * no-data columns hold the time (nothing was seen, so nothing is reset or added), and no cell is
 * drawn for them: there is no forward fill.
 * Intensity = min(1, seconds / horizon) × clamp((relative − ratio) / (saturation − ratio), 0, 1).
 */
export const buildPersistentLiquidity = (
  document: FlowLiquidityHeatmap,
  settings: PersistenceSettings
): PersistentLiquidity => {
  const horizonSeconds = settings.horizonMinutes * 60;
  const binSize = persistenceBinSize(document.priceStep, settings.binPoints);
  const recordedColumns = document.columns.filter(
    (column) => column.state !== "no_data"
  ).length;
  const empty: PersistentLiquidity = {
    binSize,
    cells: [],
    horizonSeconds,
    levelCount: 0,
    levels: [],
    levelsColumn: null,
    maxReachableWeight: roundTo(
      Math.min(1, (recordedColumns * document.columnSeconds) / horizonSeconds),
      4
    ),
  };
  const priceCount = document.priceLevels.length;
  if (binSize <= 0 || priceCount === 0 || document.priceMin === null) {
    return empty;
  }
  const grid: Grid = {
    binSize,
    priceMin: document.priceMin,
    priceStep: document.priceStep,
    rowsPerBin: Math.round(binSize / document.priceStep),
  };
  const ratio = settings.thresholdRatio;
  const state: RunState = { misses: new Map(), runs: new Map() };
  const cells: PersistentCell[] = [];
  let levels: PersistentCell[] = [];
  let levelsColumn: number | null = null;

  document.columns.forEach((column, columnIndex) => {
    if (column.state === "no_data") return;
    levels = [];
    levelsColumn = columnIndex;
    const bins = sumColumnBins(column, document.priceLevels, binSize);
    if (bins.sums.size === 0) return;
    const observed = observedBins(bins, column, grid);
    const positive = [...observed.values()].filter((bin) => bin.size > 0);
    if (positive.length === 0) return;
    const mean =
      positive.reduce((total, bin) => total + bin.size, 0) / positive.length;
    const above = new Map(
      [...observed].filter(([, bin]) => bin.size > mean * ratio)
    );
    const below = new Set(
      [...observed.keys()].filter((key) => !above.has(key))
    );
    inheritNeighbourRuns(above, below, state);
    countMisses(below, state);

    for (const [key, bin] of above) {
      state.misses.delete(key);
      const restingSeconds =
        runSeconds(state, key, bin.side) + document.columnSeconds;
      state.runs.set(key, { seconds: restingSeconds, side: bin.side });
      const relative = bin.size / mean;
      const intensity = roundTo(
        Math.min(1, restingSeconds / horizonSeconds) *
          clamp(
            (relative - ratio) / (PERSISTENCE_SIZE_SATURATION - ratio),
            0,
            1
          ),
        4
      );
      if (intensity < MIN_DRAWN_INTENSITY) continue;
      const lowPrice = roundTo(key * binSize, 6);
      const first = binFirstRow(key, grid);
      levels.push({
        binKey: key,
        column: columnIndex,
        highIndex: clamp(first + grid.rowsPerBin - 1, 0, priceCount - 1),
        highPrice: roundTo(lowPrice + binSize - document.priceStep, 6),
        intensity,
        lowIndex: clamp(first, 0, priceCount - 1),
        lowPrice,
        relative: roundTo(relative, 4),
        restingSeconds,
        side: bin.side,
        size: roundTo(bin.size, 6),
        tier: heatCellTier(intensity, 1) as VisibleHeatTier,
      });
    }
    cells.push(...levels);
  });

  return {
    ...empty,
    cells,
    levelCount: levels.length,
    levels: [...levels].sort(compareLevels).slice(0, PERSISTENT_LEVEL_LIMIT),
    levelsColumn,
  };
};

/** SVG rects of the persistent cells in the same geometry as the depth plot. */
export const persistentPlotCells = (
  persistent: PersistentLiquidity,
  plot: Pick<
    LiquidityHeatmapPlot,
    "chartHeight" | "chartX" | "chartY" | "columnWidth"
  >,
  priceCount: number
): HeatmapPlotCell[] => {
  if (priceCount <= 0) return [];
  const rowHeight = plot.chartHeight / priceCount;
  const width = roundTo(Math.max(1, plot.columnWidth + 0.4), 2);
  return persistent.cells.map((cell) => ({
    height: roundTo(
      Math.max(1, (cell.highIndex - cell.lowIndex + 1) * rowHeight),
      2
    ),
    key: `${cell.column}:${cell.binKey}`,
    side: cell.side,
    size: cell.size,
    tier: cell.tier,
    width,
    x: roundTo(plot.chartX + cell.column * plot.columnWidth, 2),
    y: roundTo(plot.chartY + (priceCount - 1 - cell.highIndex) * rowHeight, 2),
  }));
};

const SIDE_WORDS: Readonly<Record<CellSide, string>> = {
  ask: "Ask",
  bid: "Bid",
};

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export type PersistentLevelRow = Readonly<{
  key: string;
  price: string;
  relative: string;
  resting: string;
  side: string;
  size: string;
  weight: string;
}>;

/** Table rows of the newest column's persistent bins, hottest first. */
export const persistentLevelRows = (
  persistent: PersistentLiquidity
): PersistentLevelRow[] =>
  persistent.levels.map((level) => ({
    key: `${level.binKey}`,
    price:
      level.highPrice > level.lowPrice
        ? `${formatPrice(level.lowPrice)}–${formatPrice(level.highPrice)}`
        : formatPrice(level.lowPrice),
    relative: `${level.relative.toFixed(1)}×`,
    resting: formatDuration(level.restingSeconds),
    side: SIDE_WORDS[level.side],
    size: whole.format(level.size),
    weight: `${Math.round(level.intensity * 100)}%`,
  }));

/** One-line rule of the persistent view for the caption under the chart. */
export const persistenceRuleLine = (
  persistent: PersistentLiquidity,
  settings: PersistenceSettings
): string => {
  const threshold =
    settings.thresholdRatio === 1
      ? "more than the average bin size"
      : `more than ${settings.thresholdRatio}× the average bin size`;
  return [
    `Persistent levels: ${formatPrice(persistent.binSize)} price bins with ${threshold} of their column`,
    `heat = size above that threshold (full at ${PERSISTENCE_SIZE_SATURATION}× average) × observed time above it (full at ${formatDuration(persistent.horizonSeconds)})`,
    "time only counts while the recorded top-10 book sees the whole bin; gaps and unseen bins hold it",
    "bins at the touch (best bid, best ask, or both sides) are left out",
  ].join(" · ");
};

/** Warning when the recorded columns are shorter than the horizon, else null (also with none). */
export const persistenceHorizonNote = (
  persistent: PersistentLiquidity
): string | null => {
  if (persistent.maxReachableWeight >= 1 || persistent.maxReachableWeight <= 0)
    return null;
  return `The recorded columns of this window are shorter than the ${formatDuration(persistent.horizonSeconds)} horizon, so no level can reach more than ${Math.round(persistent.maxReachableWeight * 100)}% time weight. Choose a longer window or a shorter horizon.`;
};

const binCount = (count: number): string =>
  `${count} price ${count === 1 ? "bin" : "bins"}`;

/** Visible line above the persistent table: which column it shows, or that no bin qualifies. */
export const persistentLevelsNote = (
  document: FlowLiquidityHeatmap,
  persistent: PersistentLiquidity
): string => {
  const column =
    persistent.levelsColumn === null
      ? undefined
      : document.columns[persistent.levelsColumn];
  if (column === undefined || persistent.levelCount === 0) {
    return "No price bin is above the threshold with visible heat in the newest recorded column.";
  }
  const shown =
    persistent.levelCount > PERSISTENT_LEVEL_LIMIT
      ? ` (top ${PERSISTENT_LEVEL_LIMIT} shown)`
      : "";
  return `${binCount(persistent.levelCount)} above the threshold in the newest recorded column (${formatEtSeconds(column.t)}), hottest first${shown}.`;
};

/** Hottest persistent bin of one column for the inspection strip, or "none". */
export const persistentInspectLabel = (
  persistent: PersistentLiquidity,
  column: number
): string => {
  const hottest = persistent.cells
    .filter((cell) => cell.column === column)
    .sort(compareLevels)[0];
  if (hottest === undefined) return "none";
  return `${formatPrice(hottest.lowPrice)} ${SIDE_WORDS[hottest.side].toLowerCase()} · ${Math.round(hottest.intensity * 100)}% after ${formatDuration(hottest.restingSeconds)}`;
};

/** Screen-reader summary of the persistent view. */
export const persistentAriaLabel = (
  persistent: PersistentLiquidity,
  symbol: string
): string => {
  const top = persistent.levels[0];
  if (top === undefined) {
    return `${symbol} persistent levels: no price bin is above the threshold in the newest recorded column.`;
  }
  return `${symbol} persistent levels: ${binCount(persistent.levelCount)} above the threshold in the newest recorded column; hottest ${formatPrice(top.lowPrice)} at ${Math.round(top.intensity * 100)}% weight after ${formatDuration(top.restingSeconds)}.`;
};

/** What the panel draws for the chosen view: cells, legend, caption, rule and level rows. */
export type HeatmapLayer = Readonly<{
  caption: string;
  cells: readonly HeatmapPlotCell[];
  horizonNote: string | null;
  legendStops: readonly HeatTierStop[];
  legendTitle: string;
  /** Line above the persistent table; null in the depth view. */
  levelsNote: string | null;
  /** The persistent computation; null in the depth view. */
  persistent: PersistentLiquidity | null;
  /** Persistent-level table rows; null in the depth view (the walls table shows instead). */
  persistentRows: readonly PersistentLevelRow[] | null;
  ruleLine: string;
}>;

/** The layer of the depth view (the depth plot as is) or of the persistent view. */
export const heatmapLayer = (
  document: FlowLiquidityHeatmap,
  depthPlot: LiquidityHeatmapPlot,
  view: HeatmapView,
  settings: PersistenceSettings,
  palette: HeatmapPalette = "bookmap"
): HeatmapLayer => {
  if (view === "depth") {
    return {
      caption: heatmapAriaLabel(document),
      cells: depthPlot.cells,
      horizonNote: null,
      legendStops: heatTierStopsFor(palette),
      legendTitle: "Depth",
      levelsNote: null,
      persistent: null,
      persistentRows: null,
      ruleLine: heatmapRuleLine(document),
    };
  }
  const persistent = buildPersistentLiquidity(document, settings);
  const depthNote =
    document.bookLevelsPerSide > 0
      ? `IBKR CME L2 (${document.bookLevelsPerSide} levels/side; not full-depth MBO)`
      : "IBKR CME L2 (top-10 ceiling; not full-depth MBO)";
  return {
    caption: persistentAriaLabel(persistent, document.symbol),
    cells: persistentPlotCells(
      persistent,
      depthPlot,
      document.priceLevels.length
    ),
    horizonNote: persistenceHorizonNote(persistent),
    legendStops: persistenceTierStopsFor(palette),
    legendTitle: "Persistence",
    levelsNote: persistentLevelsNote(document, persistent),
    persistent,
    persistentRows: persistentLevelRows(persistent),
    ruleLine: `${persistenceRuleLine(persistent, settings)} · ${depthNote}`,
  };
};
