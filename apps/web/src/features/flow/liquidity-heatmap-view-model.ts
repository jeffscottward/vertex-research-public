// What: pure view-model of the Bookmap-style liquidity heatmap panel of /flow
// (flow.liquidityHeatmap, flow-liquidity-heatmap.v1): the future that a page symbol shows, title,
// depth status line, capture badge, selectable colour palettes (Bookmap blue-to-orange, Classic
// purple-to-gold, Colorblind blue-to-orange), relative translucent tape bubbles, horizontal-then-
// vertical best bid/offer step lines, SVG plot geometry, keyboard/hover column inspection, wall
// table rows, and large-print table rows.
// Research only: resting book size and tape bubbles describe market depth and prints, never a signal.
// Used by: apps/web/src/components/portal/flow-liquidity-heatmap-panel.tsx,
// apps/web/src/components/portal/flow-workspace.tsx.
// See: docs/vertex-rebuild/designs/vertex-bookmap-tape-bubbles/design.md.
import {
  FLOW_GROUPS,
  FLOW_INSTRUMENTS,
  type FlowIcebergSide,
  type FlowIcebergStatus,
  type FlowIcebergZone,
  type FlowLiquidityHeatmap,
  type FlowLiquidityHeatmapBubbleSide,
  type FlowLiquidityHeatmapCaptureMode,
  type FlowTapeSymbol,
  formatIcebergExhaustionPct,
} from "@darkfactory/api";
import {
  formatDuration,
  formatEtSeconds,
  formatNyTime,
  formatPrice,
} from "./format.ts";
import type { FlowSymbol, FlowWindowMinutes, Tone } from "./view-model.ts";

/** What the page asks flow.liquidityHeatmap for: one futures symbol and one window choice. */
export type LiquidityHeatmapRequest = Readonly<{
  minutes: FlowWindowMinutes;
  symbol: FlowTapeSymbol;
}>;

export type HeatTier = 0 | 1 | 2 | 3 | 4 | 5;
export type VisibleHeatTier = 1 | 2 | 3 | 4 | 5;

export type HeatTierStop = Readonly<{
  fill: string;
  label: string;
  opacity: number;
  tier: VisibleHeatTier;
}>;

export type HeatmapPalette = "bookmap" | "classic" | "colorblind";
export type BubbleSizeScale = "compact" | "standard" | "large" | "hidden";

export type HeatmapPaletteTheme = Readonly<{
  askDom: string;
  askLine: string;
  bidDom: string;
  bidLine: string;
  buyBubble: string;
  label: string;
  sellBubble: string;
  tierStops: readonly HeatTierStop[];
  tierStyles: Readonly<
    Record<VisibleHeatTier, Readonly<{ fill: string; opacity: number }>>
  >;
  unknownBubble: string;
}>;

const buildTierStyles = (
  stops: readonly HeatTierStop[]
): Readonly<
  Record<VisibleHeatTier, Readonly<{ fill: string; opacity: number }>>
> => {
  const s1 = stops[0] as HeatTierStop;
  const s2 = stops[1] as HeatTierStop;
  const s3 = stops[2] as HeatTierStop;
  const s4 = stops[3] as HeatTierStop;
  const s5 = stops[4] as HeatTierStop;
  return Object.freeze({
    1: { fill: s1.fill, opacity: s1.opacity },
    2: { fill: s2.fill, opacity: s2.opacity },
    3: { fill: s3.fill, opacity: s3.opacity },
    4: { fill: s4.fill, opacity: s4.opacity },
    5: { fill: s5.fill, opacity: s5.opacity },
  });
};

const BOOKMAP_TIER_STOPS: readonly HeatTierStop[] = Object.freeze([
  { fill: "var(--vx-viz-cyan)", label: "<15% p95", opacity: 0.16, tier: 1 },
  { fill: "var(--vx-viz-cyan)", label: "15–35%", opacity: 0.32, tier: 2 },
  { fill: "var(--vx-viz-cyan)", label: "35–55%", opacity: 0.5, tier: 3 },
  { fill: "var(--vx-viz-orange)", label: "55–80%", opacity: 0.68, tier: 4 },
  {
    fill: "var(--vx-viz-gold-accent)",
    label: "≥80% p95",
    opacity: 0.86,
    tier: 5,
  },
]);

const CLASSIC_TIER_STOPS: readonly HeatTierStop[] = Object.freeze([
  { fill: "var(--vx-viz-violet)", label: "<15% p95", opacity: 0.28, tier: 1 },
  { fill: "var(--vx-viz-purple)", label: "15–35%", opacity: 0.44, tier: 2 },
  { fill: "var(--vx-viz-magenta)", label: "35–55%", opacity: 0.64, tier: 3 },
  { fill: "var(--vx-viz-orange)", label: "55–80%", opacity: 0.78, tier: 4 },
  {
    fill: "var(--vx-viz-gold-accent)",
    label: "≥80% p95",
    opacity: 0.92,
    tier: 5,
  },
]);

const COLORBLIND_TIER_STOPS: readonly HeatTierStop[] = Object.freeze([
  { fill: "var(--vx-viz-muted)", label: "<15% p95", opacity: 0.18, tier: 1 },
  { fill: "var(--vx-viz-violet)", label: "15–35%", opacity: 0.34, tier: 2 },
  { fill: "var(--vx-viz-purple)", label: "35–55%", opacity: 0.5, tier: 3 },
  { fill: "var(--vx-viz-magenta)", label: "55–80%", opacity: 0.66, tier: 4 },
  {
    fill: "var(--vx-viz-gold-accent)",
    label: "≥80% p95",
    opacity: 0.86,
    tier: 5,
  },
]);

/** Selectable theme-safe palettes built strictly from Vertex --vx-viz-* tokens. */
export const HEATMAP_PALETTES: Readonly<
  Record<HeatmapPalette, HeatmapPaletteTheme>
> = Object.freeze({
  bookmap: Object.freeze({
    askDom: "var(--vx-viz-bear)",
    askLine: "var(--vx-viz-bear)",
    bidDom: "var(--vx-viz-bull)",
    bidLine: "var(--vx-viz-bull)",
    buyBubble: "var(--vx-viz-bull)",
    label: "Bookmap (Blue–Orange)",
    sellBubble: "var(--vx-viz-bear)",
    tierStops: BOOKMAP_TIER_STOPS,
    tierStyles: buildTierStyles(BOOKMAP_TIER_STOPS),
    unknownBubble: "var(--vx-viz-muted)",
  }),
  classic: Object.freeze({
    askDom: "var(--vx-viz-bear)",
    askLine: "var(--vx-viz-bear)",
    bidDom: "var(--vx-viz-bull)",
    bidLine: "var(--vx-viz-bull)",
    buyBubble: "var(--vx-viz-bull)",
    label: "Classic (Purple–Gold)",
    sellBubble: "var(--vx-viz-bear)",
    tierStops: CLASSIC_TIER_STOPS,
    tierStyles: buildTierStyles(CLASSIC_TIER_STOPS),
    unknownBubble: "var(--vx-viz-muted)",
  }),
  colorblind: Object.freeze({
    askDom: "var(--vx-viz-orange)",
    askLine: "var(--vx-viz-orange)",
    bidDom: "var(--vx-viz-cyan)",
    bidLine: "var(--vx-viz-cyan)",
    buyBubble: "var(--vx-viz-cyan)",
    label: "Colorblind (Blue–Orange)",
    sellBubble: "var(--vx-viz-orange)",
    tierStops: COLORBLIND_TIER_STOPS,
    tierStyles: buildTierStyles(COLORBLIND_TIER_STOPS),
    unknownBubble: "var(--vx-viz-muted)",
  }),
});

export const HEATMAP_PALETTE_OPTIONS: readonly Readonly<{
  label: string;
  value: HeatmapPalette;
}>[] = Object.freeze([
  { label: HEATMAP_PALETTES.bookmap.label, value: "bookmap" },
  { label: HEATMAP_PALETTES.classic.label, value: "classic" },
  { label: HEATMAP_PALETTES.colorblind.label, value: "colorblind" },
]);

export const BUBBLE_SIZE_OPTIONS: readonly Readonly<{
  label: string;
  value: BubbleSizeScale;
}>[] = Object.freeze([
  { label: "Compact", value: "compact" },
  { label: "Standard", value: "standard" },
  { label: "Large", value: "large" },
  { label: "Hidden", value: "hidden" },
]);

/** Default Bookmap-style thermal stops (cyan -> orange -> gold-accent). */
export const HEAT_TIER_STOPS: readonly HeatTierStop[] = BOOKMAP_TIER_STOPS;

/** Returns the 5-stop thermal legend for the selected palette. */
export const heatTierStopsFor = (
  palette: HeatmapPalette
): readonly HeatTierStop[] => HEATMAP_PALETTES[palette].tierStops;

const HEATMAP_PLOT_WIDTH = 920;
const HEATMAP_PLOT_HEIGHT = 360;
const HEATMAP_MARGIN_LEFT = 68;
const HEATMAP_MARGIN_RIGHT = 82;
const HEATMAP_MARGIN_TOP = 14;
const HEATMAP_MARGIN_BOTTOM = 28;
const HEATMAP_DOM_GAP = 8;
const HEATMAP_DOM_WIDTH = 66;
const HEATMAP_TABLE_TRADE_LIMIT = 20;
const BUBBLE_RECENT_WINDOW = 20;
const BUBBLE_REF_FLOOR = 4;

const BUBBLE_SCALE_MULTIPLIER: Readonly<
  Record<
    Exclude<BubbleSizeScale, "hidden">,
    Readonly<{ maxR: number; mult: number }>
  >
> = {
  compact: { maxR: 11, mult: 0.72 },
  large: { maxR: 16, mult: 1.32 },
  standard: { maxR: 12.5, mult: 1 },
};

export const LIQUIDITY_HEATMAP_LOADING = "Loading liquidity heatmap…";
export const LIQUIDITY_HEATMAP_EMPTY =
  "No recorded L2 depth snapshots in this window yet.";

export const LIQUIDITY_HEATMAP_WALL_HEADERS = Object.freeze([
  "Price",
  "Side",
  "Resting size",
  "Persistence",
] as const);

export const LIQUIDITY_HEATMAP_TRADE_HEADERS = Object.freeze([
  "Time (ET)",
  "Side",
  "Price",
  "Size",
  "Signing",
] as const);

export const LIQUIDITY_HEATMAP_ICEBERG_HEADERS = Object.freeze([
  "Price",
  "Side",
  "Filled / Shown",
  "Est. Hidden",
  "Zone / Status",
] as const);

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const DEPTH_STATE_WORDS: Readonly<
  Record<FlowLiquidityHeatmap["depth"]["state"], string>
> = {
  closed: "market closed",
  fresh: "fresh",
  never: "never collected",
  stale: "stale",
};

const CAPTURE_WORDS: Readonly<Record<FlowLiquidityHeatmapCaptureMode, string>> =
  {
    mixed: "mixed streamed + sampled",
    none: "no recorded depth",
    sampled: "sampled 1m fallback",
    streamed: "streamed 5s L2",
  };

const CAPTURE_BADGES: Readonly<
  Record<
    FlowLiquidityHeatmapCaptureMode,
    Readonly<{ label: string; tone: Tone }>
  >
> = {
  mixed: { label: "Mixed L2", tone: "warning" },
  none: { label: "No depth", tone: "neutral" },
  sampled: { label: "Sampled 1m", tone: "info" },
  streamed: { label: "Streamed L2", tone: "success" },
};

const BUBBLE_SIDE_LABELS: Readonly<
  Record<FlowLiquidityHeatmapBubbleSide, string>
> = {
  buy: "Buy",
  sell: "Sell",
  unsigned: "Unsigned / balanced",
};

/** The future of the symbol's index group: the L2 book that the panel shows for the symbol. */
export const heatmapSymbolOf = (symbol: FlowSymbol): FlowTapeSymbol =>
  FLOW_GROUPS[FLOW_INSTRUMENTS[symbol].group].future as FlowTapeSymbol;

/** "Liquidity heatmap (ES)", or "Liquidity heatmap (ES, the future of the S&P 500 group)". */
export const liquidityHeatmapTitle = (symbol: FlowSymbol): string => {
  const future = heatmapSymbolOf(symbol);
  if (future === symbol) return `Liquidity heatmap (${future})`;
  const group = FLOW_GROUPS[FLOW_INSTRUMENTS[symbol].group].label;
  return `Liquidity heatmap (${future}, the future of the ${group} group)`;
};

/** Status badge label and tone for the window's L2 capture mode. */
export const captureBadge = (
  capture: FlowLiquidityHeatmapCaptureMode
): Readonly<{ label: string; tone: Tone }> => CAPTURE_BADGES[capture];

const bubbleSourceSummary = (document: FlowLiquidityHeatmap): string => {
  if (document.bubbleSource === "tape_seconds") {
    const step = document.bubbleStepSeconds ?? 1;
    const firstRecordedCol = document.columns.find(
      (c) => c.state === "recorded"
    );
    const firstBubble = document.bubbles[0];
    const partialNote =
      firstRecordedCol !== undefined &&
      firstBubble !== undefined &&
      Date.parse(firstBubble.t) - Date.parse(firstRecordedCol.t) > 120_000
        ? ` from ${formatNyTime(firstBubble.t)}`
        : "";
    return `${formatDuration(step)} tape bubbles (${whole.format(document.bubbles.length)}${partialNote})`;
  }
  if (document.bubbleSource === "large_trades") {
    return `large prints only (${whole.format(document.bubbles.length)})`;
  }
  return "no tape bubbles";
};

/** Summary line of contract, real depth, capture mode, coverage, cadence, and bubble source. */
export const depthStatusLine = (document: FlowLiquidityHeatmap): string => {
  const { message, state } = document.depth;
  const parts = [
    `CME L2 ${document.contract ?? document.symbol}: ${DEPTH_STATE_WORDS[state]}`,
    ...(document.bookLevelsPerSide > 0
      ? [`${document.bookLevelsPerSide} levels/side`]
      : []),
    CAPTURE_WORDS[document.capture],
    `${document.totals.recordedColumns} of ${document.totals.totalColumns} columns (${Math.round(document.totals.coveragePct)}%)`,
    `${formatDuration(document.columnSeconds)} columns`,
    bubbleSourceSummary(document),
  ];
  if ((state === "stale" || state === "never") && message !== null) {
    parts.push(`last read: ${message}`);
  }
  return parts.join(" · ");
};

/**
 * Maps a resting book size against the window p95 scale into discrete heat tiers 0..5.
 * Returns 0 when p95Size <= 0 or size <= 0 or either is non-finite.
 */
export const heatCellTier = (size: number, p95Size: number): HeatTier => {
  if (
    !(Number.isFinite(size) && Number.isFinite(p95Size)) ||
    size <= 0 ||
    p95Size <= 0
  ) {
    return 0;
  }
  const ratio = size / p95Size;
  if (ratio < 0.15) return 1;
  if (ratio < 0.35) return 2;
  if (ratio < 0.55) return 3;
  if (ratio < 0.8) return 4;
  return 5;
};

/** Legacy trade dot radius in SVG px, bounded to [3, 11]. */
export const tradeDotRadius = (size: number): number => {
  const safe = Number.isFinite(size) && size > 0 ? size : 0;
  return Math.min(11, Math.max(3, 2.5 + Math.sqrt(safe) * 0.6));
};

const localPercentile95 = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * 0.95) - 1)
  );
  return sorted[index] as number;
};

/**
 * Computes a relative bubble radius in SVG px using a rolling reference size and user scale.
 */
export const relativeBubbleRadius = (
  size: number,
  referenceSize: number,
  scale: Exclude<BubbleSizeScale, "hidden"> = "standard"
): number => {
  const safeSize = Number.isFinite(size) && size > 0 ? size : 0;
  const safeRef =
    Number.isFinite(referenceSize) && referenceSize > 0
      ? Math.max(BUBBLE_REF_FLOOR, referenceSize)
      : BUBBLE_REF_FLOOR;
  const ratio = Math.min(2.2, safeSize / safeRef);
  const cfg = BUBBLE_SCALE_MULTIPLIER[scale];
  const raw = (1.8 + Math.sqrt(ratio) * 5.2) * cfg.mult;
  return Math.round(Math.min(cfg.maxR, Math.max(2, raw)) * 100) / 100;
};

export type HeatmapGapRect = Readonly<{
  endIndex: number;
  startIndex: number;
  width: number;
  x: number;
}>;

export type HeatmapPlotCell = Readonly<{
  height: number;
  key: string;
  side: FlowLiquidityHeatmap["columns"][number]["cells"][number]["side"];
  size: number;
  tier: VisibleHeatTier;
  width: number;
  x: number;
  y: number;
}>;

export type HeatmapPoint = Readonly<{
  x: number;
  y: number;
}>;

export type HeatmapTradeDot = Readonly<{
  cx: number;
  cy: number;
  key: string;
  label: string;
  price: number;
  r: number;
  side: "buy" | "sell";
  size: number;
}>;

export type HeatmapTapeBubble = Readonly<{
  buySize: number;
  cx: number;
  cy: number;
  key: string;
  label: string;
  price: number;
  r: number;
  sellSize: number;
  side: FlowLiquidityHeatmapBubbleSide;
  size: number;
  trades: number;
  unknownSize: number;
}>;

export type HeatmapDomBar = Readonly<{
  height: number;
  key: string;
  price: number;
  side: "bid" | "ask";
  size: number;
  width: number;
  x: number;
  y: number;
}>;

export type HeatmapIcebergBand = Readonly<{
  key: string;
  label: string;
  price: number;
  ranOutLabelX: number | null;
  side: FlowIcebergSide;
  status: FlowIcebergStatus;
  x1: number;
  x2: number;
  y: number;
  zone: FlowIcebergZone;
}>;
export type HeatmapPriceTick = Readonly<{
  label: string;
  price: number;
  y: number;
}>;

export type HeatmapTimeTick = Readonly<{
  label: string;
  x: number;
}>;

export type LiquidityHeatmapPlot = Readonly<{
  bestAskSegments: readonly string[];
  bestBidSegments: readonly string[];
  bubbleFillOpacity: number;
  cells: readonly HeatmapPlotCell[];
  chartHeight: number;
  chartWidth: number;
  chartX: number;
  chartY: number;
  columnCount: number;
  columnWidth: number;
  defaultInspectIndex: number | null;
  domBars: readonly HeatmapDomBar[];
  domWidth: number;
  domX: number;
  gapRects: readonly HeatmapGapRect[];
  height: number;
  icebergBands: readonly HeatmapIcebergBand[];
  midDots: readonly HeatmapPoint[];
  midSegments: readonly string[];
  priceTicks: readonly HeatmapPriceTick[];
  tapeBubbles: readonly HeatmapTapeBubble[];
  timeTicks: readonly HeatmapTimeTick[];
  tradeDots: readonly HeatmapTradeDot[];
  width: number;
}>;

const roundCoord = (value: number): number => Math.round(value * 100) / 100;

const buildSegments = (
  points: readonly (HeatmapPoint | null)[]
): Readonly<{ dots: HeatmapPoint[]; segments: string[] }> => {
  const segments: string[] = [];
  const dots: HeatmapPoint[] = [];
  let current: HeatmapPoint[] = [];
  const flush = () => {
    if (current.length >= 2) {
      segments.push(current.map((pt) => `${pt.x},${pt.y}`).join(" "));
    } else if (current.length === 1) {
      dots.push(current[0] as HeatmapPoint);
    }
    current = [];
  };
  for (const point of points) {
    if (point === null) {
      flush();
    } else {
      current.push(point);
    }
  }
  flush();
  return { dots, segments };
};

/**
 * Builds horizontal-then-vertical step polylines across contiguous recorded columns.
 * Breaks cleanly on every null/no_data gap and draws a full column-width bar for single columns.
 */
const buildStepSegments = (
  yValues: readonly (number | null)[],
  chartX: number,
  columnWidth: number
): string[] => {
  const segments: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length >= 2) {
      segments.push(current.join(" "));
    }
    current = [];
  };
  for (let i = 0; i < yValues.length; i += 1) {
    const y = yValues[i] ?? null;
    if (y === null) {
      flush();
      continue;
    }
    const leftX = roundCoord(chartX + i * columnWidth);
    const rightX = roundCoord(chartX + (i + 1) * columnWidth);
    current.push(`${leftX},${y}`);
    current.push(`${rightX},${y}`);
  }
  flush();
  return segments;
};

const pickTickIndices = (count: number, maxTicks: number): number[] => {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const target = Math.min(count, maxTicks);
  const indices: number[] = [];
  for (let i = 0; i < target; i++) {
    indices.push(Math.round((i * (count - 1)) / (target - 1)));
  }
  return indices;
};

/** X-center in SVG viewBox coordinates of a given column index. */
export const columnCenterX = (
  plot: Pick<LiquidityHeatmapPlot, "chartX" | "columnCount" | "columnWidth">,
  index: number
): number => {
  if (plot.columnCount <= 0) return plot.chartX;
  const clamped = Math.max(0, Math.min(plot.columnCount - 1, index));
  return roundCoord(plot.chartX + (clamped + 0.5) * plot.columnWidth);
};

/** Maps a normalized [0, 1] pointer fraction across the heatmap chart area to a column index. */
export const columnIndexFromRatio = (
  columnCount: number,
  ratio: number
): number | null => {
  if (columnCount <= 0) return null;
  const clamped = Math.max(0, Math.min(0.999_999, ratio));
  return Math.floor(clamped * columnCount);
};

type PlotCoords = Readonly<{
  chartHeight: number;
  chartWidth: number;
  chartX: number;
  chartY: number;
  columnWidth: number;
  domWidth: number;
  domX: number;
  priceCount: number;
  rowHeight: number;
  yOfBucket: (bucketIndex: number) => number;
  yOfPrice: (price: number) => number | null;
}>;

const createPlotCoords = (document: FlowLiquidityHeatmap): PlotCoords => {
  const chartX = HEATMAP_MARGIN_LEFT;
  const chartY = HEATMAP_MARGIN_TOP;
  const chartWidth =
    HEATMAP_PLOT_WIDTH - HEATMAP_MARGIN_LEFT - HEATMAP_MARGIN_RIGHT;
  const chartHeight =
    HEATMAP_PLOT_HEIGHT - HEATMAP_MARGIN_TOP - HEATMAP_MARGIN_BOTTOM;
  const domX = chartX + chartWidth + HEATMAP_DOM_GAP;
  const domWidth = HEATMAP_DOM_WIDTH;
  const columnCount = document.columns.length;
  const columnWidth = columnCount > 0 ? chartWidth / columnCount : chartWidth;
  const priceCount = document.priceLevels.length;
  const rowHeight = priceCount > 0 ? chartHeight / priceCount : chartHeight;

  const yOfBucket = (bucketIndex: number): number =>
    roundCoord(chartY + (priceCount - 1 - bucketIndex) * rowHeight);

  const yOfPrice = (price: number): number | null => {
    if (
      priceCount === 0 ||
      document.priceMin === null ||
      document.priceMax === null
    ) {
      return null;
    }
    if (document.priceMax <= document.priceMin) {
      return roundCoord(chartY + chartHeight / 2);
    }
    const clamped = Math.max(
      document.priceMin,
      Math.min(document.priceMax, price)
    );
    const fraction =
      (clamped - document.priceMin) / (document.priceMax - document.priceMin);
    return roundCoord(
      chartY +
        chartHeight -
        rowHeight / 2 -
        fraction * (chartHeight - rowHeight)
    );
  };

  return {
    chartHeight,
    chartWidth,
    chartX,
    chartY,
    columnWidth,
    domWidth,
    domX,
    priceCount,
    rowHeight,
    yOfBucket,
    yOfPrice,
  };
};

/** Chart y of a price; null when the chart has no price axis or the price lies outside it. */
export const heatmapPriceY = (
  document: FlowLiquidityHeatmap,
  price: number
): number | null =>
  document.priceMin === null ||
  document.priceMax === null ||
  price < document.priceMin ||
  price > document.priceMax
    ? null
    : createPlotCoords(document).yOfPrice(price);

const pushGap = (
  gapRects: HeatmapGapRect[],
  startIndex: number,
  endIndex: number,
  coords: PlotCoords
): void => {
  gapRects.push({
    endIndex,
    startIndex,
    width: roundCoord((endIndex - startIndex + 1) * coords.columnWidth),
    x: roundCoord(coords.chartX + startIndex * coords.columnWidth),
  });
};

const collectColumnCells = (
  col: FlowLiquidityHeatmap["columns"][number],
  colIdx: number,
  p95Size: number,
  coords: PlotCoords,
  out: HeatmapPlotCell[]
): void => {
  const x = roundCoord(coords.chartX + colIdx * coords.columnWidth);
  const width = roundCoord(Math.max(1, coords.columnWidth + 0.4));
  const height = roundCoord(Math.max(1, coords.rowHeight));
  for (const cell of col.cells) {
    const tier = heatCellTier(cell.s, p95Size);
    if (tier === 0) continue;
    out.push({
      height,
      key: `${colIdx}:${cell.p}`,
      side: cell.side,
      size: cell.s,
      tier,
      width,
      x,
      y: coords.yOfBucket(cell.p),
    });
  }
};

const buildColumnsLayer = (
  document: FlowLiquidityHeatmap,
  coords: PlotCoords
) => {
  const gapRects: HeatmapGapRect[] = [];
  const cells: HeatmapPlotCell[] = [];
  const midPoints: (HeatmapPoint | null)[] = [];
  const bidYs: (number | null)[] = [];
  const askYs: (number | null)[] = [];
  let defaultInspectIndex: number | null = null;
  let openGapStart: number | null = null;

  for (let colIdx = 0; colIdx < document.columns.length; colIdx++) {
    const col = document.columns[
      colIdx
    ] as FlowLiquidityHeatmap["columns"][number];
    if (col.state === "no_data") {
      openGapStart ??= colIdx;
      midPoints.push(null);
      bidYs.push(null);
      askYs.push(null);
      continue;
    }
    if (openGapStart !== null) {
      pushGap(gapRects, openGapStart, colIdx - 1, coords);
      openGapStart = null;
    }
    defaultInspectIndex = colIdx;
    const centerX = roundCoord(
      coords.chartX + (colIdx + 0.5) * coords.columnWidth
    );
    const midY = col.mid === null ? null : coords.yOfPrice(col.mid);
    midPoints.push(midY === null ? null : { x: centerX, y: midY });
    bidYs.push(col.bestBid === null ? null : coords.yOfPrice(col.bestBid));
    askYs.push(col.bestAsk === null ? null : coords.yOfPrice(col.bestAsk));
    collectColumnCells(col, colIdx, document.scale.p95Size, coords, cells);
  }

  if (openGapStart !== null) {
    pushGap(gapRects, openGapStart, document.columns.length - 1, coords);
  }

  return {
    askSegments: buildStepSegments(askYs, coords.chartX, coords.columnWidth),
    bidSegments: buildStepSegments(bidYs, coords.chartX, coords.columnWidth),
    cells,
    defaultInspectIndex,
    gapRects,
    midBuilt: buildSegments(midPoints),
  };
};

const buildTradeDots = (
  document: FlowLiquidityHeatmap,
  coords: PlotCoords
): HeatmapTradeDot[] => {
  const axisStartMs = Date.parse(document.axisStart);
  const axisSpanMs = Math.max(1, Date.parse(document.axisEnd) - axisStartMs);
  const dots: HeatmapTradeDot[] = [];
  for (let i = 0; i < document.trades.length; i++) {
    const trade = document.trades[i] as FlowLiquidityHeatmap["trades"][number];
    const cy = coords.yOfPrice(trade.price);
    if (cy === null) continue;
    const ratio = Math.max(
      0,
      Math.min(1, (Date.parse(trade.t) - axisStartMs) / axisSpanMs)
    );
    dots.push({
      cx: roundCoord(coords.chartX + ratio * coords.chartWidth),
      cy,
      key: `${trade.t}:${i}`,
      label: `${trade.side === "buy" ? "Buy" : "Sell"} ${whole.format(trade.size)} @ ${formatPrice(trade.price)} (${formatEtSeconds(trade.t)})`,
      price: trade.price,
      r: roundCoord(tradeDotRadius(trade.size)),
      side: trade.side,
      size: trade.size,
    });
  }
  return dots;
};

const buildTapeBubbles = (
  document: FlowLiquidityHeatmap,
  coords: PlotCoords,
  scale: BubbleSizeScale
): HeatmapTapeBubble[] => {
  if (scale === "hidden" || document.bubbles.length === 0) return [];
  const axisStartMs = Date.parse(document.axisStart);
  const axisSpanMs = Math.max(1, Date.parse(document.axisEnd) - axisStartMs);
  const globalP95 = document.bubbleScale.p95Size;
  const recentSizes: number[] = [];
  const out: HeatmapTapeBubble[] = [];

  for (let i = 0; i < document.bubbles.length; i += 1) {
    const bubble = document.bubbles[
      i
    ] as FlowLiquidityHeatmap["bubbles"][number];
    recentSizes.push(bubble.size);
    if (recentSizes.length > BUBBLE_RECENT_WINDOW) recentSizes.shift();
    const cy = coords.yOfPrice(bubble.price);
    if (cy === null) continue;
    const recentRef = localPercentile95(recentSizes);
    const refSize =
      i >= 4
        ? 0.65 * recentRef + 0.35 * globalP95
        : globalP95 > 0
          ? globalP95
          : recentRef;
    const ratio = Math.max(
      0,
      Math.min(1, (Date.parse(bubble.t) - axisStartMs) / axisSpanMs)
    );
    const split = `${whole.format(bubble.buySize)}B / ${whole.format(bubble.sellSize)}S / ${whole.format(bubble.unknownSize)}U`;
    out.push({
      buySize: bubble.buySize,
      cx: roundCoord(coords.chartX + ratio * coords.chartWidth),
      cy,
      key: `${bubble.t}:${i}`,
      label: `${BUBBLE_SIDE_LABELS[bubble.side]} ${whole.format(bubble.size)} cts (${split}, ${whole.format(bubble.trades)} prints) @ ${formatPrice(bubble.price)} (${formatEtSeconds(bubble.t)})`,
      price: bubble.price,
      r: relativeBubbleRadius(bubble.size, refSize, scale),
      sellSize: bubble.sellSize,
      side: bubble.side,
      size: bubble.size,
      trades: bubble.trades,
      unknownSize: bubble.unknownSize,
    });
  }
  return out;
};

const buildDomBars = (
  document: FlowLiquidityHeatmap,
  coords: PlotCoords
): HeatmapDomBar[] => {
  const maxDomSize = document.currentDom.reduce(
    (max, level) => Math.max(max, level.bidSize, level.askSize),
    0
  );
  if (maxDomSize <= 0) return [];
  const bars: HeatmapDomBar[] = [];
  for (const level of document.currentDom) {
    const baseY = coords.yOfBucket(level.p);
    const hasBid = level.bidSize > 0;
    const hasAsk = level.askSize > 0;
    const barH = roundCoord(
      Math.max(
        1,
        hasBid && hasAsk ? coords.rowHeight / 2 - 0.5 : coords.rowHeight - 1
      )
    );
    if (hasAsk) {
      bars.push({
        height: barH,
        key: `ask:${level.p}`,
        price: level.price,
        side: "ask",
        size: level.askSize,
        width: roundCoord(
          Math.max(2, (level.askSize / maxDomSize) * coords.domWidth)
        ),
        x: coords.domX,
        y: roundCoord(baseY + 0.5),
      });
    }
    if (hasBid) {
      bars.push({
        height: barH,
        key: `bid:${level.p}`,
        price: level.price,
        side: "bid",
        size: level.bidSize,
        width: roundCoord(
          Math.max(2, (level.bidSize / maxDomSize) * coords.domWidth)
        ),
        x: coords.domX,
        y: roundCoord(hasAsk ? baseY + coords.rowHeight / 2 : baseY + 0.5),
      });
    }
  }
  return bars;
};

const ICEBERG_ZONE_WORDS: Readonly<Record<FlowIcebergZone, string>> =
  Object.freeze({
    break_risk: "BREAK RISK",
    exhausted: "RAN OUT",
    intact: "INTACT",
    watch: "WATCH",
  });

const buildIcebergBands = (
  document: FlowLiquidityHeatmap,
  coords: PlotCoords
): HeatmapIcebergBand[] => {
  if (
    document.icebergs.length === 0 ||
    document.priceMin === null ||
    document.priceMax === null ||
    document.priceMax <= document.priceMin
  ) {
    return [];
  }
  const axisStartMs = Date.parse(document.axisStart);
  const axisSpanMs = Math.max(1, Date.parse(document.axisEnd) - axisStartMs);
  const plotRight = coords.chartX + coords.chartWidth;
  const out: HeatmapIcebergBand[] = [];
  for (const level of document.icebergs) {
    if (level.price < document.priceMin || level.price > document.priceMax) {
      continue;
    }
    const y = coords.yOfPrice(level.price);
    if (y === null) continue;
    const r1 = Math.max(
      0,
      Math.min(1, (Date.parse(level.firstSeenAt) - axisStartMs) / axisSpanMs)
    );
    const r2 = Math.max(
      r1,
      Math.min(1, (Date.parse(level.lastSeenAt) - axisStartMs) / axisSpanMs)
    );
    const rawX1 = roundCoord(coords.chartX + r1 * coords.chartWidth);
    const rawX2 = roundCoord(coords.chartX + r2 * coords.chartWidth);
    const x1 = Math.min(rawX1, plotRight - 8);
    const x2 = Math.min(plotRight, Math.max(x1 + 8, rawX2));
    const pct = formatIcebergExhaustionPct(level.exhaustionProb, level.zone);
    const sideWord = level.side === "bid" ? "Bid" : "Ask";
    out.push({
      key: `${level.side}:${level.tickIndex}:${level.firstSeenAt}`,
      label: `${sideWord} iceberg @ ${formatPrice(level.price)}: ${whole.format(level.filledVolume)} filled vs ${whole.format(level.medianDisplayedSize)} shown (${level.tradedToDisplayedRatio.toFixed(1)}x), est. ${whole.format(level.estimatedRemaining)} hidden, ${pct}% (${ICEBERG_ZONE_WORDS[level.zone]})`,
      price: level.price,
      ranOutLabelX:
        level.status === "exhausted"
          ? roundCoord(Math.min(plotRight - 48, x2 + 4))
          : null,
      side: level.side,
      status: level.status,
      x1,
      x2,
      y,
      zone: level.zone,
    });
  }
  return out;
};

/** Builds all deterministic SVG plot geometry for a FlowLiquidityHeatmap document. */
export const buildLiquidityHeatmapPlot = (
  document: FlowLiquidityHeatmap,
  bubbleSizeScale: BubbleSizeScale = "standard"
): LiquidityHeatmapPlot => {
  const coords = createPlotCoords(document);
  const columnsLayer = buildColumnsLayer(document, coords);
  const tapeBubbles = buildTapeBubbles(document, coords, bubbleSizeScale);
  const priceTicks: HeatmapPriceTick[] = pickTickIndices(
    coords.priceCount,
    6
  ).map((idx) => {
    const price = document.priceLevels[idx] as number;
    return {
      label: formatPrice(price),
      price,
      y: roundCoord(coords.yOfBucket(idx) + coords.rowHeight / 2),
    };
  });
  const timeTicks: HeatmapTimeTick[] = pickTickIndices(
    document.columns.length,
    6
  ).map((idx) => {
    const col = document.columns[
      idx
    ] as FlowLiquidityHeatmap["columns"][number];
    return {
      label: formatNyTime(col.t),
      x: roundCoord(coords.chartX + (idx + 0.5) * coords.columnWidth),
    };
  });

  return {
    bestAskSegments: columnsLayer.askSegments,
    bestBidSegments: columnsLayer.bidSegments,
    bubbleFillOpacity: tapeBubbles.length > 200 ? 0.34 : 0.44,
    cells: columnsLayer.cells,
    chartHeight: coords.chartHeight,
    chartWidth: coords.chartWidth,
    chartX: coords.chartX,
    chartY: coords.chartY,
    columnCount: document.columns.length,
    columnWidth: coords.columnWidth,
    defaultInspectIndex: columnsLayer.defaultInspectIndex,
    domBars: buildDomBars(document, coords),
    domWidth: coords.domWidth,
    domX: coords.domX,
    gapRects: columnsLayer.gapRects,
    icebergBands: buildIcebergBands(document, coords),
    height: HEATMAP_PLOT_HEIGHT,
    midDots: columnsLayer.midBuilt.dots,
    midSegments: columnsLayer.midBuilt.segments,
    priceTicks,
    tapeBubbles,
    timeTicks,
    tradeDots: buildTradeDots(document, coords),
    width: HEATMAP_PLOT_WIDTH,
  };
};

export type ColumnInspection = Readonly<{
  bestAskLabel: string;
  bestBidLabel: string;
  bubbleSummaryLabel: string;
  captureLabel: string;
  cellCount: number;
  index: number;
  midLabel: string;
  spreadLabel: string;
  state: FlowLiquidityHeatmap["columns"][number]["state"];
  timeLabel: string;
  topLevelLabel: string;
}>;

const columnBubbleSummary = (
  document: FlowLiquidityHeatmap,
  colStartMs: number
): string => {
  const colEndMs = colStartMs + document.columnSeconds * 1000;
  let buy = 0;
  let sell = 0;
  let unknown = 0;
  for (const bubble of document.bubbles) {
    const tMs = Date.parse(bubble.t);
    if (tMs < colStartMs || tMs >= colEndMs) continue;
    buy += bubble.buySize;
    sell += bubble.sellSize;
    unknown += bubble.unknownSize;
  }
  const total = buy + sell + unknown;
  if (total <= 0) return "No prints";
  return `${whole.format(total)} cts (${whole.format(buy)}B / ${whole.format(sell)}S / ${whole.format(unknown)}U)`;
};

/** Returns a formatted summary of one column for hover / keyboard inspection. */
export const inspectColumnSummary = (
  document: FlowLiquidityHeatmap,
  index: number
): ColumnInspection | null => {
  if (index < 0 || index >= document.columns.length) return null;
  const col = document.columns[
    index
  ] as FlowLiquidityHeatmap["columns"][number];
  const spread =
    col.bestBid !== null && col.bestAsk !== null
      ? Math.max(0, col.bestAsk - col.bestBid)
      : null;

  let topCell: FlowLiquidityHeatmap["columns"][number]["cells"][number] | null =
    null;
  for (const cell of col.cells) {
    if (topCell === null || cell.s > topCell.s) {
      topCell = cell;
    }
  }
  const topPrice =
    topCell === null ? null : (document.priceLevels[topCell.p] ?? null);
  const topLevelLabel =
    topCell === null || topPrice === null
      ? "No resting depth"
      : `${whole.format(topCell.s)} ${topCell.side} @ ${formatPrice(topPrice)}`;

  const captureLabel =
    col.state === "no_data"
      ? "No data gap"
      : col.capture === "streamed"
        ? "Streamed"
        : "Sampled";

  return {
    bestAskLabel: formatPrice(col.bestAsk, "No ask"),
    bestBidLabel: formatPrice(col.bestBid, "No bid"),
    bubbleSummaryLabel: columnBubbleSummary(document, Date.parse(col.t)),
    captureLabel,
    cellCount: col.cells.length,
    index,
    midLabel: formatPrice(col.mid, "No price"),
    spreadLabel: spread === null ? "No spread" : spread.toFixed(2),
    state: col.state,
    timeLabel: formatEtSeconds(col.t),
    topLevelLabel,
  };
};

export type LiquidityWallRow = Readonly<{
  key: string;
  persistence: string;
  price: string;
  side: "Bid" | "Ask";
  size: string;
}>;

/** Formats persistent resting walls for the accessible wall table. */
export const wallRows = (
  document: FlowLiquidityHeatmap
): readonly LiquidityWallRow[] =>
  document.walls.map((wall) => ({
    key: `${wall.side}:${wall.price}`,
    persistence: `${Math.round(wall.persistencePct)}% (${wall.columnsPresent} col)`,
    price: formatPrice(wall.price),
    side: wall.side === "bid" ? "Bid" : "Ask",
    size: whole.format(wall.size),
  }));

export type LiquidityTradeRow = Readonly<{
  key: string;
  price: string;
  side: "Buy" | "Sell";
  signing: "Quote" | "Tick";
  size: string;
  time: string;
}>;

/** Formats up to HEATMAP_TABLE_TRADE_LIMIT newest large prints for the accessible print table. */
export const tradeRows = (
  document: FlowLiquidityHeatmap
): readonly LiquidityTradeRow[] =>
  [...document.trades]
    .reverse()
    .slice(0, HEATMAP_TABLE_TRADE_LIMIT)
    .map((trade, index) => ({
      key: `${trade.t}:${trade.price}:${trade.size}:${index}`,
      price: formatPrice(trade.price),
      side: trade.side === "buy" ? "Buy" : "Sell",
      signing: trade.signing === "quote" ? "Quote" : "Tick",
      size: whole.format(trade.size),
      time: formatEtSeconds(trade.t),
    }));

export type LiquidityIcebergRow = Readonly<{
  estimatedHidden: string;
  filledVsShown: string;
  key: string;
  price: string;
  side: "Bid" | "Ask";
  zone: FlowIcebergZone;
  zoneStatus: string;
}>;

/** Formats inferred iceberg levels for the compact 5-column Detected Icebergs table. */
export const icebergRows = (
  document: FlowLiquidityHeatmap
): readonly LiquidityIcebergRow[] =>
  document.icebergs.map((level) => {
    const pct = formatIcebergExhaustionPct(level.exhaustionProb, level.zone);
    const zoneWord = ICEBERG_ZONE_WORDS[level.zone];
    return {
      estimatedHidden: whole.format(level.estimatedRemaining),
      filledVsShown: `${whole.format(level.filledVolume)} / ${whole.format(level.medianDisplayedSize)} (${level.tradedToDisplayedRatio.toFixed(1)}x)`,
      key: `${level.side}:${level.tickIndex}:${level.firstSeenAt}`,
      price: formatPrice(level.price),
      side: level.side === "bid" ? "Bid" : "Ask",
      zone: level.zone,
      zoneStatus:
        level.zone === "exhausted" ? zoneWord : `${pct}% ${zoneWord} (Active)`,
    };
  });

/** Accessible label for the liquidity heatmap SVG graphic. */
export const heatmapAriaLabel = (document: FlowLiquidityHeatmap): string => {
  if (document.totals.recordedColumns === 0) {
    return `${document.symbol} liquidity heatmap: no recorded L2 depth snapshots in this window.`;
  }
  const depthText =
    document.bookLevelsPerSide > 0
      ? `${document.bookLevelsPerSide} levels per side, `
      : "";
  return `${document.symbol} Bookmap-style liquidity heatmap from ${formatNyTime(document.axisStart)} to ${formatNyTime(document.axisEnd)}: ${depthText}${document.totals.recordedColumns} of ${document.totals.totalColumns} columns recorded (${CAPTURE_WORDS[document.capture]}), ${bubbleSourceSummary(document)}, ${document.walls.length} resting walls, ${document.totals.largeTrades} large prints.`;
};

/** Honest data-ceiling and method disclosure below the Bookmap liquidity heatmap. */
export const heatmapRuleLine = (document: FlowLiquidityHeatmap): string => {
  const depthDisclosure =
    document.bookLevelsPerSide > 0
      ? `IBKR CME L2 (${document.bookLevelsPerSide} levels/side at ${formatDuration(document.rules.sampleSeconds)} snapshots, not full-depth CME MBO). `
      : "IBKR CME L2 (top-10 ceiling per side, not full-depth CME MBO). ";
  const bubbleDisclosure =
    document.bubbleSource === "tape_seconds"
      ? `Tape bubbles show ${formatDuration(document.bubbleStepSeconds ?? 1)} signed volume (${whole.format(document.bubbles.length)} plotted; relative to recent p95 ${whole.format(document.bubbleScale.p95Size)} contracts).`
      : `Tape bubbles show large prints ≥ ${whole.format(document.rules.largeTradeLimit)} contracts (${document.totals.largeTrades} in window${document.tradesTruncated ? `; newest ${whole.format(document.trades.length)} plotted` : ""}).`;
  return `${depthDisclosure}Heatmap normalizes to p95 (${whole.format(document.scale.p95Size)} contracts; max ${whole.format(document.scale.maxSize)}). ${bubbleDisclosure} Read-only research view; not a trade signal.`;
};
