// Pure computation, per-ticker config persistence, pixel-space hover hit-testing,
// and KLineCharts 9.8.12 custom overlay figure generator (`vxVolumeBubbles`) for
// Bookmap-style area-proportional green (aggressive buy) and red (aggressive sell)
// orderflow volume circles overlaid directly on the price chart.
// Display only: read-only research context, never an order or risk input.

import type { SignedTrade } from "@darkfactory/api";
import { groupPrice } from "../order-flow/price-grid.ts";
import { formatBigNumber } from "./chart-indicators.ts";
import {
  chartFontFamily,
  isCompactPlotWidth,
  legendClearancePx,
} from "./chart-legend-layout.ts";
import {
  barSpacing,
  type OverlayBounding,
  withAlpha,
} from "./expected-move-overlay.ts";
import {
  alignSignedTradesToBars,
  computeChartPriceStep,
  type FootprintAxis,
  footprintSourceLabel,
} from "./footprint-overlay.ts";
import type {
  ChartOrderflowAggregateSource,
  ChartPalette,
  ChartVolumeBubble,
  ChartVolumeBubbleSide,
  DisplayCandle,
  VolumeBubbleOpacity,
  VolumeBubbleSideFilter,
  VolumeBubblesConfig,
  VolumeBubblesModel,
  VolumeBubblesOverlay,
  VolumeBubbleThreshold,
} from "./types.ts";

export const VOLUME_BUBBLES_OVERLAY = "vxVolumeBubbles" as const;
export const VOLUME_BUBBLES_GROUP_ID = "vx_volume_bubbles" as const;

export const VOLUME_BUBBLE_THRESHOLDS: readonly VolumeBubbleThreshold[] =
  Object.freeze([0, 1.5, 2, 3]);
export const VOLUME_BUBBLE_OPACITIES: readonly VolumeBubbleOpacity[] =
  Object.freeze([0.35, 0.55, 0.75, 0.9]);
export const VOLUME_BUBBLE_SIDES: readonly VolumeBubbleSideFilter[] =
  Object.freeze(["all", "buy", "sell"]);

export const DEFAULT_VOLUME_BUBBLES_CONFIG: VolumeBubblesConfig = Object.freeze(
  {
    enabled: false,
    minMultiple: 1.5,
    opacity: 0.75,
    side: "all",
  }
);

const MAX_BUBBLES = 4096;
const COMPACT_BUBBLE_WIDTH_PX = 420;
const DESKTOP_MIN_RADIUS = 5;
const DESKTOP_MAX_RADIUS = 26;
const COMPACT_MIN_RADIUS = 3;
const COMPACT_MAX_RADIUS = 16;
const MIN_HIT_RADIUS_PX = 8;
const STORAGE_PREFIX = "vx.chart.volume-bubbles.v1:";

export type ComputeVolumeBubblesOptions = Readonly<{
  signedTrades?: readonly SignedTrade[] | undefined;
  barSeconds?: number | undefined;
  tickSize?: number | null | undefined;
}>;

type VolumeBubbleFigure = Readonly<{
  type: "circle" | "text";
  attrs: Record<string, unknown>;
  styles: Record<string, unknown>;
  ignoreEvent: true;
}>;

type VolumeBubblesOverlayData = Readonly<{
  activeBubbleId: string | null;
  background: string;
  bearColor: string;
  bullColor: string;
  fontFamily: string;
  foreground: string;
  goldColor: string;
  grid: string;
  infoColor: string;
  model: VolumeBubblesModel;
  opacity: VolumeBubbleOpacity;
  stackBadge: boolean;
}>;

/** Storage key for per-ticker volume bubbles overlay configuration. */
export const volumeBubblesStorageKey = (symbol: string): string =>
  `${STORAGE_PREFIX}${symbol.trim().toUpperCase() || "DEFAULT"}`;

/** Parses stored JSON into a valid VolumeBubblesConfig, falling back to safe defaults. */
export const parseVolumeBubblesConfig = (
  raw: string | null
): VolumeBubblesConfig => {
  if (raw === null || raw.trim() === "") return DEFAULT_VOLUME_BUBBLES_CONFIG;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return DEFAULT_VOLUME_BUBBLES_CONFIG;
    const enabledVal: unknown = Reflect.get(parsed, "enabled");
    const minVal: unknown = Reflect.get(parsed, "minMultiple");
    const opacityVal: unknown = Reflect.get(parsed, "opacity");
    const sideVal: unknown = Reflect.get(parsed, "side");
    return {
      enabled:
        typeof enabledVal === "boolean"
          ? enabledVal
          : DEFAULT_VOLUME_BUBBLES_CONFIG.enabled,
      minMultiple: (VOLUME_BUBBLE_THRESHOLDS as readonly unknown[]).includes(
        minVal
      )
        ? (minVal as VolumeBubbleThreshold)
        : DEFAULT_VOLUME_BUBBLES_CONFIG.minMultiple,
      opacity: (VOLUME_BUBBLE_OPACITIES as readonly unknown[]).includes(
        opacityVal
      )
        ? (opacityVal as VolumeBubbleOpacity)
        : DEFAULT_VOLUME_BUBBLES_CONFIG.opacity,
      side: (VOLUME_BUBBLE_SIDES as readonly unknown[]).includes(sideVal)
        ? (sideVal as VolumeBubbleSideFilter)
        : DEFAULT_VOLUME_BUBBLES_CONFIG.side,
    };
  } catch {
    return DEFAULT_VOLUME_BUBBLES_CONFIG;
  }
};

const nearestRankPercentile = (
  sortedAsc: readonly number[],
  percentile: number
): number => {
  const idx = Math.max(
    0,
    Math.min(sortedAsc.length - 1, Math.ceil(sortedAsc.length * percentile) - 1)
  );
  return sortedAsc[idx] as number;
};

const bubbleSide = (delta: number): ChartVolumeBubbleSide =>
  delta > 0 ? "buy" : delta < 0 ? "sell" : "neutral";

interface RawBubble {
  barIndex: number;
  buyVolume: number;
  delta: number;
  id: string;
  price: number;
  sellVolume: number;
  side: ChartVolumeBubbleSide;
  source: "ticks" | "ohlcv";
  timestamp: number;
  unsignedVolume: number;
  volume: number;
}

const appendTickBubbles = (
  out: RawBubble[],
  barIndex: number,
  trades: readonly SignedTrade[],
  clusterStep: number
): number => {
  const clusters = new Map<
    number,
    {
      buy: number;
      sell: number;
      unsigned: number;
      notional: number;
      volume: number;
      lastMs: number;
    }
  >();
  for (const trade of trades) {
    const level = groupPrice(trade.price, clusterStep);
    const slot = clusters.get(level) ?? {
      buy: 0,
      lastMs: trade.t * 1000,
      notional: 0,
      sell: 0,
      unsigned: 0,
      volume: 0,
    };
    if (trade.side === "buy") slot.buy += trade.size;
    else if (trade.side === "sell") slot.sell += trade.size;
    else slot.unsigned += trade.size;
    slot.volume += trade.size;
    slot.notional += trade.price * trade.size;
    slot.lastMs = Math.max(slot.lastMs, trade.t * 1000);
    clusters.set(level, slot);
  }
  let added = 0;
  for (const [level, slot] of clusters.entries()) {
    const delta = slot.buy - slot.sell;
    out.push({
      barIndex,
      buyVolume: slot.buy,
      delta,
      id: `tick-${barIndex}-${level}`,
      price: slot.notional / slot.volume,
      sellVolume: slot.sell,
      side: bubbleSide(delta),
      source: "ticks",
      timestamp: slot.lastMs,
      unsignedVolume: slot.unsigned,
      volume: slot.volume,
    });
    added += 1;
  }
  return added;
};

const ohlcvBubbleForBar = (
  bar: DisplayCandle,
  barIndex: number
): RawBubble | null => {
  const vol =
    bar.volume !== undefined && Number.isFinite(bar.volume) && bar.volume > 0
      ? bar.volume
      : 0;
  if (vol <= 0) return null;
  const range = bar.high - bar.low;
  const buyRatio =
    range > 0
      ? Math.min(1, Math.max(0, (bar.close - bar.low) / range))
      : bar.close >= bar.open
        ? 1
        : 0;
  const buyVolume = vol * buyRatio;
  const sellVolume = vol - buyVolume;
  const delta = buyVolume - sellVolume;
  return {
    barIndex,
    buyVolume,
    delta,
    id: `bar-${barIndex}`,
    price: (bar.high + bar.low + bar.close) / 3,
    sellVolume,
    side: bubbleSide(delta),
    source: "ohlcv",
    timestamp: bar.timestamp,
    unsignedVolume: 0,
    volume: vol,
  };
};

/**
 * Computes Bookmap-style directional volume bubbles from raw OHLCV candles and optional
 * real IBKR signed prints. Median reference and p95 scaling are calculated across all
 * non-zero raw bubbles before threshold/side filtering so toggling filters never shifts
 * bubble multiples or circle sizes.
 */
export const computeVolumeBubbles = (
  candles: readonly DisplayCandle[],
  config: VolumeBubblesConfig,
  options: ComputeVolumeBubblesOptions = {}
): VolumeBubblesModel | null => {
  if (!config.enabled || candles.length === 0) return null;
  const barSeconds =
    typeof options.barSeconds === "number" &&
    Number.isFinite(options.barSeconds) &&
    options.barSeconds > 0
      ? options.barSeconds
      : Math.max(
          1,
          Math.round(barSpacing(candles.map((bar) => bar.timestamp)) / 1000)
        );
  const alignedTicks = alignSignedTradesToBars(
    candles,
    options.signedTrades ?? [],
    barSeconds
  );
  const clusterStep =
    alignedTicks.size > 0
      ? computeChartPriceStep(candles, options.tickSize)
      : 0;

  const raw: RawBubble[] = [];
  let tickCount = 0;
  let ohlcvCount = 0;

  candles.forEach((bar, barIndex) => {
    const trades = alignedTicks.get(barIndex);
    if (trades !== undefined && trades.length > 0) {
      tickCount += appendTickBubbles(raw, barIndex, trades, clusterStep);
      return;
    }
    const barBubble = ohlcvBubbleForBar(bar, barIndex);
    if (barBubble !== null) {
      raw.push(barBubble);
      ohlcvCount += 1;
    }
  });

  if (raw.length === 0) return null;

  // Compute reference median & p95 per source so tick-level price-cluster prints
  // are never crushed to 0.0x when mixed alongside full-day OHLCV bars.
  const tickVols = raw
    .filter((item) => item.source === "ticks")
    .map((item) => item.volume)
    .sort((a, b) => a - b);
  const ohlcvVols = raw
    .filter((item) => item.source === "ohlcv")
    .map((item) => item.volume)
    .sort((a, b) => a - b);
  const tickRef =
    tickVols.length > 0
      ? Math.max(nearestRankPercentile(tickVols, 0.5), 1e-9)
      : 0;
  const ohlcvRef =
    ohlcvVols.length > 0
      ? Math.max(nearestRankPercentile(ohlcvVols, 0.5), 1e-9)
      : 0;
  const tickP95 =
    tickVols.length > 0
      ? Math.max(nearestRankPercentile(tickVols, 0.95), tickRef)
      : 0;
  const ohlcvP95 =
    ohlcvVols.length > 0
      ? Math.max(nearestRankPercentile(ohlcvVols, 0.95), ohlcvRef)
      : 0;
  const referenceVolume = ohlcvRef > 0 ? ohlcvRef : tickRef;
  const p95Volume = ohlcvP95 > 0 ? ohlcvP95 : tickP95;

  const enriched: ChartVolumeBubble[] = raw
    .map((item) => {
      const ref = item.source === "ticks" ? tickRef : ohlcvRef;
      return {
        ...item,
        sizeMultiple: item.volume / ref,
      };
    })
    .filter((item) => {
      if (config.minMultiple > 0 && item.sizeMultiple < config.minMultiple)
        return false;
      if (config.side !== "all" && item.side !== config.side) return false;
      return true;
    });

  const bubbleScore = (item: ChartVolumeBubble): number => {
    const p95 = item.source === "ticks" ? tickP95 : ohlcvP95;
    return item.volume / Math.max(p95, 1e-9);
  };
  // Cap at MAX_BUBBLES keeping largest normalized prints if exceeded, then sort
  // largest-normalized-first so smaller circles render on top (Bookmap overlap readability).
  const bounded =
    enriched.length > MAX_BUBBLES
      ? [...enriched]
          .sort((a, b) => bubbleScore(b) - bubbleScore(a))
          .slice(0, MAX_BUBBLES)
      : enriched;
  bounded.sort(
    (a, b) => bubbleScore(b) - bubbleScore(a) || a.barIndex - b.barIndex
  );

  const source: ChartOrderflowAggregateSource =
    tickCount > 0 && ohlcvCount > 0
      ? "mixed"
      : tickCount > 0
        ? "ticks"
        : "ohlcv";

  return {
    bubbles: bounded,
    ohlcvP95Volume: ohlcvP95,
    p95Volume,
    referenceVolume,
    source,
    tickP95Volume: tickP95,
    totalCount: raw.length,
    visibleCount: bounded.length,
  };
};

const p95ForBubble = (
  bubble: ChartVolumeBubble,
  model: VolumeBubblesModel
): number => {
  const sourceP95 =
    bubble.source === "ticks" ? model.tickP95Volume : model.ohlcvP95Volume;
  return sourceP95 > 0 ? sourceP95 : model.p95Volume;
};

/** Area-proportional circle radius in pixels, bounded cleanly for desktop and compact widths. */
export const bubbleRadiusPx = (
  volume: number,
  p95Volume: number,
  paneWidth: number
): number => {
  const compact = paneWidth > 0 && paneWidth < COMPACT_BUBBLE_WIDTH_PX;
  const minR = compact ? COMPACT_MIN_RADIUS : DESKTOP_MIN_RADIUS;
  const maxR = compact ? COMPACT_MAX_RADIUS : DESKTOP_MAX_RADIUS;
  if (
    !(
      Number.isFinite(volume) &&
      volume > 0 &&
      Number.isFinite(p95Volume) &&
      p95Volume > 0
    )
  )
    return minR;
  const normalized = Math.min(1, volume / p95Volume);
  return minR + (maxR - minR) * Math.sqrt(normalized);
};

/**
 * Pixel-space hit-test against projected bubble centers. Resolves overlaps by smallest
 * radius first (matching visual draw order where small bubbles sit above large ones).
 */
export const findHoveredBubble = (
  model: VolumeBubblesModel | null,
  cursorX: number,
  cursorY: number,
  paneWidth: number,
  projectPoint: (
    dataIndex: number,
    price: number
  ) => Readonly<{ x: number; y: number }> | null
): ChartVolumeBubble | null => {
  if (
    model === null ||
    model.bubbles.length === 0 ||
    !(Number.isFinite(cursorX) && Number.isFinite(cursorY))
  )
    return null;

  let best: { bubble: ChartVolumeBubble; radius: number; dist: number } | null =
    null;
  for (const bubble of model.bubbles) {
    const pt = projectPoint(bubble.barIndex, bubble.price);
    if (pt === null || !(Number.isFinite(pt.x) && Number.isFinite(pt.y)))
      continue;
    const r = bubbleRadiusPx(
      bubble.volume,
      p95ForBubble(bubble, model),
      paneWidth
    );
    const hitR = Math.max(r, MIN_HIT_RADIUS_PX);
    const dist = Math.hypot(pt.x - cursorX, pt.y - cursorY);
    if (dist > hitR) continue;
    if (
      best === null ||
      r < best.radius ||
      (r === best.radius && dist < best.dist)
    ) {
      best = { bubble, dist, radius: r };
    }
  }
  return best?.bubble ?? null;
};

/** Object Tree summary label for Volume Bubbles. */
export const volumeBubblesObjectLabel = (model: VolumeBubblesModel): string =>
  `Volume bubbles (${footprintSourceLabel(model.source)} · ${model.visibleCount}/${model.totalCount})`;

/** Runtime guard for VolumeBubblesOverlay passed into KLineCharts. */
export const validVolumeBubblesOverlay = (
  overlay: VolumeBubblesOverlay
): boolean =>
  overlay.model.bubbles.length <= MAX_BUBBLES &&
  Number.isFinite(overlay.model.p95Volume) &&
  overlay.model.p95Volume > 0 &&
  Number.isFinite(overlay.model.tickP95Volume) &&
  overlay.model.tickP95Volume >= 0 &&
  Number.isFinite(overlay.model.ohlcvP95Volume) &&
  overlay.model.ohlcvP95Volume >= 0 &&
  Number.isFinite(overlay.opacity) &&
  overlay.opacity > 0 &&
  overlay.opacity <= 1 &&
  overlay.model.bubbles.every(
    (bubble) =>
      Number.isSafeInteger(bubble.barIndex) &&
      bubble.barIndex >= 0 &&
      Number.isFinite(bubble.price) &&
      Number.isFinite(bubble.volume) &&
      bubble.volume > 0
  );

/** Fast structural equality check to prevent redundant KLineCharts overlay rebuilds. */
export const sameVolumeBubblesOverlay = (
  left: VolumeBubblesOverlay | null,
  right: VolumeBubblesOverlay | null
): boolean => {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (
    left.opacity !== right.opacity ||
    left.activeBubbleId !== right.activeBubbleId ||
    left.stackBadge !== right.stackBadge ||
    left.model.source !== right.model.source ||
    left.model.p95Volume !== right.model.p95Volume ||
    left.model.tickP95Volume !== right.model.tickP95Volume ||
    left.model.ohlcvP95Volume !== right.model.ohlcvP95Volume ||
    left.model.totalCount !== right.model.totalCount ||
    left.model.bubbles.length !== right.model.bubbles.length
  )
    return false;
  for (let i = 0; i < left.model.bubbles.length; i += 1) {
    const a = left.model.bubbles[i];
    const b = right.model.bubbles[i];
    if (
      a === undefined ||
      b === undefined ||
      a.id !== b.id ||
      a.volume !== b.volume ||
      a.price !== b.price ||
      a.side !== b.side
    )
      return false;
  }
  return true;
};

/** Builds palette-resolved extendData attached to the vxVolumeBubbles overlay. */
export const volumeBubblesOverlayData = (
  overlay: VolumeBubblesOverlay,
  palette: ChartPalette
): VolumeBubblesOverlayData => ({
  activeBubbleId: overlay.activeBubbleId,
  background: palette.background,
  bearColor: palette.falling,
  bullColor: palette.rising,
  fontFamily: chartFontFamily(palette),
  foreground: palette.foreground,
  goldColor: palette.king ?? palette.accent,
  grid: palette.grid,
  infoColor: palette.info ?? palette.accent,
  model: overlay.model,
  opacity: overlay.opacity,
  stackBadge: overlay.stackBadge,
});

const isBubblesOverlayData = (
  value: unknown
): value is VolumeBubblesOverlayData =>
  typeof value === "object" &&
  value !== null &&
  "model" in value &&
  typeof value.model === "object" &&
  value.model !== null &&
  "bubbles" in value.model &&
  Array.isArray(value.model.bubbles);

const appendBubbleFigures = (
  figures: VolumeBubbleFigure[],
  bubble: ChartVolumeBubble,
  data: VolumeBubblesOverlayData,
  bounding: OverlayBounding,
  xAxis: FootprintAxis,
  yAxis: FootprintAxis,
  compact: boolean
): void => {
  const x = xAxis.convertToPixel(bubble.barIndex);
  const y = yAxis.convertToPixel(bubble.price);
  if (
    !(Number.isFinite(x) && Number.isFinite(y)) ||
    x < -DESKTOP_MAX_RADIUS ||
    x > bounding.width + DESKTOP_MAX_RADIUS ||
    y < -DESKTOP_MAX_RADIUS ||
    y > bounding.height + DESKTOP_MAX_RADIUS
  )
    return;

  const r = bubbleRadiusPx(
    bubble.volume,
    p95ForBubble(bubble, data.model),
    bounding.width
  );
  const baseColor =
    bubble.side === "buy"
      ? data.bullColor
      : bubble.side === "sell"
        ? data.bearColor
        : data.grid;
  const isActive =
    data.activeBubbleId !== null && data.activeBubbleId === bubble.id;
  const fillAlpha = Math.min(0.85, data.opacity * 0.56);
  const strokeAlpha = Math.min(1, data.opacity + 0.22);

  figures.push({
    attrs: { r, x, y },
    ignoreEvent: true,
    styles: {
      borderColor: isActive
        ? data.goldColor
        : withAlpha(baseColor, strokeAlpha),
      borderSize: isActive ? 2.5 : 1.5,
      color: withAlpha(
        baseColor,
        isActive ? Math.min(0.9, fillAlpha + 0.18) : fillAlpha
      ),
      style: "stroke_fill",
    },
    type: "circle",
  });

  if (!compact && r >= 14) {
    figures.push({
      attrs: {
        align: "center",
        baseline: "middle",
        text: formatBigNumber(Math.round(bubble.volume)),
        x,
        y,
      },
      ignoreEvent: true,
      styles: {
        backgroundColor: "transparent",
        borderColor: "transparent",
        borderSize: 0,
        color: data.foreground,
        family: data.fontFamily,
        paddingBottom: 0,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        size: r >= 20 ? 9.5 : 8.5,
        style: "fill",
      },
      type: "text",
    });
  }
};

/**
 * Generates KLineCharts `circle` and `text` figures for `vxVolumeBubbles`.
 * Uses `xAxis`/`yAxis` with viewport culling so pan/zoom stays smooth.
 */
export const volumeBubblesFigures = (
  extendData: unknown,
  bounding: OverlayBounding,
  xAxis: FootprintAxis | null | undefined,
  yAxis: FootprintAxis | null | undefined
): readonly VolumeBubbleFigure[] => {
  if (
    !isBubblesOverlayData(extendData) ||
    xAxis === null ||
    xAxis === undefined ||
    yAxis === null ||
    yAxis === undefined ||
    bounding.width <= 0 ||
    bounding.height <= 0
  )
    return [];

  const data = extendData;
  const compact = isCompactPlotWidth(bounding.width);
  const minIndex = Math.max(0, Math.floor(xAxis.convertFromPixel(0)) - 2);
  const maxIndex = Math.ceil(xAxis.convertFromPixel(bounding.width)) + 2;

  const figures: VolumeBubbleFigure[] = [];
  for (const bubble of data.model.bubbles) {
    if (bubble.barIndex < minIndex || bubble.barIndex > maxIndex) continue;
    appendBubbleFigures(figures, bubble, data, bounding, xAxis, yAxis, compact);
  }

  const baseY = Math.max(legendClearancePx(compact, 2) + 8, 22);
  const badgeY = data.stackBadge ? baseY + 22 : baseY;
  figures.push({
    attrs: {
      align: "right",
      baseline: "middle",
      text: `Bubbles · ${footprintSourceLabel(data.model.source)}`,
      x: bounding.width - 8,
      y: badgeY,
    },
    ignoreEvent: true,
    styles: {
      backgroundColor: withAlpha(data.background, 0.88),
      borderColor:
        data.model.source === "ohlcv" ? data.infoColor : data.bullColor,
      borderRadius: 3,
      borderSize: 1,
      color: data.foreground,
      family: data.fontFamily,
      paddingBottom: 1.5,
      paddingLeft: 4,
      paddingRight: 4,
      paddingTop: 1.5,
      size: compact ? 8.5 : 9.5,
      style: "stroke_fill",
    },
    type: "text",
  });

  return figures;
};
