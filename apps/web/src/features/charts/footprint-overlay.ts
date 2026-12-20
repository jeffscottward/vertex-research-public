// Pure computation, validation, equality, and KLineCharts 9.8.12 custom overlay figure
// generator (`vxFootprint`) for Volume Footprint bars (bid x ask per price level, delta,
// per-bar POC, tick-only diagonal/stacked imbalances) plus a right-side session Volume
// Profile (POC, 70% VAH/VAL).
// Display only: read-only research context, never an order or risk input.

import {
  findStacks,
  IMBALANCE_RATIO,
  type SignedTrade,
} from "@darkfactory/api";
import { pointOfControl } from "../order-flow/footprint.ts";
import {
  autoPriceStep,
  deriveTickSize,
  groupPrice,
  levelCount,
  roundPrice,
} from "../order-flow/price-grid.ts";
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
import type {
  ChartFootprintBar,
  ChartFootprintImbalance,
  ChartFootprintLevel,
  ChartFootprintSessionBin,
  ChartFootprintSessionProfile,
  ChartOrderflowAggregateSource,
  ChartPalette,
  DisplayCandle,
  FootprintOverlayModel,
} from "./types.ts";

export const FOOTPRINT_OVERLAY = "vxFootprint" as const;
export const FOOTPRINT_GROUP_ID = "vx_footprint" as const;
export const FOOTPRINT_RIGHT_GUTTER_PX = 96;

const TARGET_BAR_LEVELS = 10;
const MAX_BAR_LEVELS = 24;
const MAX_SESSION_BINS = 96;
const VALUE_AREA_SHARE = 0.7;
const NUMERIC_BAR_MIN_PX = 34;
const SPLIT_BAR_MIN_PX = 12;
const COMPACT_PROFILE_HIDE_PX = 420;
const MAX_CELL_ALPHA = 0.24;

export type FootprintAxis = Readonly<{
  convertToPixel: (value: number) => number;
  convertFromPixel: (px: number) => number;
}>;

export type FootprintBarSpace = Readonly<{
  bar: number;
  halfBar: number;
  gapBar: number;
  halfGapBar: number;
}>;

export type ComputeChartFootprintOptions = Readonly<{
  signedTrades?: readonly SignedTrade[] | undefined;
  barSeconds?: number | undefined;
  tickSize?: number | null | undefined;
  suppressSessionGuides?: boolean | undefined;
}>;

type FootprintFigure = Readonly<{
  type: "rect" | "line" | "text" | "polygon";
  attrs: Record<string, unknown>;
  styles: Record<string, unknown>;
  ignoreEvent: true;
}>;

type FootprintOverlayData = Readonly<{
  background: string;
  bullColor: string;
  bearColor: string;
  fontFamily: string;
  foreground: string;
  grid: string;
  infoColor: string;
  model: FootprintOverlayModel;
  pocColor: string;
  pricePrecision: number;
  vpInsideColor: string;
  vpOutsideColor: string;
}>;

const barBuyRatio = (bar: DisplayCandle): number => {
  const range = bar.high - bar.low;
  if (range > 0) return Math.min(1, Math.max(0, (bar.close - bar.low) / range));
  return bar.close >= bar.open ? 1 : 0;
};

const resolvedBarSeconds = (
  candles: readonly DisplayCandle[],
  supplied?: number
): number => {
  if (typeof supplied === "number" && Number.isFinite(supplied) && supplied > 0)
    return supplied;
  const timestamps = candles.map((bar) => bar.timestamp);
  return Math.max(1, Math.round(barSpacing(timestamps) / 1000));
};

export const computeChartPriceStep = (
  candles: readonly DisplayCandle[],
  tickSize?: number | null
): number => {
  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;
  const ranges: number[] = [];
  const samplePrices: number[] = [];
  for (const bar of candles) {
    minLow = Math.min(minLow, bar.low);
    maxHigh = Math.max(maxHigh, bar.high);
    if (bar.high > bar.low) ranges.push(bar.high - bar.low);
    if (samplePrices.length < 120) {
      samplePrices.push(bar.low, bar.high, bar.close);
    }
  }
  const span = maxHigh - minLow;
  if (span <= 0) {
    return Math.max(roundPrice(Math.max(minLow, 1) * 0.001, 4), 0.01);
  }
  const baseTick =
    typeof tickSize === "number" && Number.isFinite(tickSize) && tickSize > 0
      ? tickSize
      : (deriveTickSize(samplePrices) as number);
  if (ranges.length === 0) {
    return autoPriceStep(baseTick, minLow, maxHigh, MAX_SESSION_BINS);
  }
  ranges.sort((a, b) => a - b);
  const medianRange = ranges[Math.floor(ranges.length / 2)] as number;
  const barStep = autoPriceStep(baseTick, 0, medianRange, TARGET_BAR_LEVELS);
  const maxBarRange = ranges.at(-1) as number;
  const boundedBarStep =
    levelCount(0, maxBarRange, barStep) > MAX_BAR_LEVELS
      ? autoPriceStep(baseTick, 0, maxBarRange, MAX_BAR_LEVELS)
      : barStep;
  return levelCount(minLow, maxHigh, boundedBarStep) > MAX_SESSION_BINS
    ? autoPriceStep(baseTick, minLow, maxHigh, MAX_SESSION_BINS)
    : boundedBarStep;
};

/**
 * Aligns signed trades (epoch seconds) to candle indices without leaking after-hours
 * prints across overnight/weekend RTH gaps.
 */
export const alignSignedTradesToBars = (
  candles: readonly DisplayCandle[],
  signedTrades: readonly SignedTrade[],
  barSeconds: number
): ReadonlyMap<number, readonly SignedTrade[]> => {
  const byBar = new Map<number, SignedTrade[]>();
  if (candles.length === 0 || signedTrades.length === 0) return byBar;
  const barMs = barSeconds * 1000;
  for (const trade of signedTrades) {
    if (
      !(
        Number.isFinite(trade.t) &&
        Number.isFinite(trade.price) &&
        Number.isFinite(trade.size) &&
        trade.size > 0
      )
    )
      continue;
    const tickMs = trade.t * 1000;
    let lo = 0;
    let hi = candles.length - 1;
    let match = -1;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const candle = candles[mid];
      if (candle !== undefined && candle.timestamp <= tickMs) {
        match = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (match < 0) continue;
    const bar = candles[match] as DisplayCandle;
    const nextStart = candles[match + 1]?.timestamp ?? Number.POSITIVE_INFINITY;
    const upperBound = Math.min(bar.timestamp + barMs, nextStart);
    if (tickMs < upperBound) {
      const bucket = byBar.get(match);
      if (bucket === undefined) byBar.set(match, [trade]);
      else bucket.push(trade);
    }
  }
  return byBar;
};

const combineImbalance = (
  buy: boolean,
  sell: boolean
): ChartFootprintImbalance =>
  buy && sell ? "both" : buy ? "buy" : sell ? "sell" : null;

const buildTickBar = (
  bar: DisplayCandle,
  barIndex: number,
  trades: readonly SignedTrade[],
  priceStep: number
): ChartFootprintBar => {
  const grid = new Map<
    number,
    { buy: number; sell: number; unsigned: number }
  >();
  for (const trade of trades) {
    const level = groupPrice(trade.price, priceStep);
    const cell = grid.get(level) ?? { buy: 0, sell: 0, unsigned: 0 };
    if (trade.side === "buy") cell.buy += trade.size;
    else if (trade.side === "sell") cell.sell += trade.size;
    else cell.unsigned += trade.size;
    grid.set(level, cell);
  }
  const stepLevels = new Map<number, { buy: number; sell: number }>();
  for (const [price, cell] of grid.entries()) {
    stepLevels.set(Math.round(price / priceStep), {
      buy: cell.buy,
      sell: cell.sell,
    });
  }
  const stacks = findStacks(stepLevels);
  const buyStack = new Set<number>();
  const sellStack = new Set<number>();
  for (const run of stacks) {
    const target = run.side === "buy" ? buyStack : sellStack;
    for (let step = run.startIndex; step <= run.endIndex; step += 1) {
      target.add(step);
    }
  }
  const rawLevels = [...grid.entries()].map(([price, cell]) => ({
    buy: cell.buy,
    price,
    sell: cell.sell,
    unsigned: cell.unsigned,
    volume: cell.buy + cell.sell + cell.unsigned,
  }));
  const poc = pointOfControl(rawLevels);
  const levels: ChartFootprintLevel[] = rawLevels
    .map((row) => {
      const stepIdx = Math.round(row.price / priceStep);
      const lower = stepLevels.get(stepIdx - 1);
      const upper = stepLevels.get(stepIdx + 1);
      const singleBuy =
        lower !== undefined &&
        row.buy > 0 &&
        row.buy >= Math.max(lower.sell, 1) * IMBALANCE_RATIO;
      const singleSell =
        upper !== undefined &&
        row.sell > 0 &&
        row.sell >= Math.max(upper.buy, 1) * IMBALANCE_RATIO;
      const stackedBuy = buyStack.has(stepIdx);
      const stackedSell = sellStack.has(stepIdx);
      return {
        buy: row.buy,
        delta: row.buy - row.sell,
        imbalance: combineImbalance(
          singleBuy || stackedBuy,
          singleSell || stackedSell
        ),
        isPoc: poc !== null && row.price === poc,
        price: row.price,
        sell: row.sell,
        stackedImbalance: combineImbalance(stackedBuy, stackedSell),
        unsigned: row.unsigned,
        volume: row.volume,
      };
    })
    .sort((a, b) => b.price - a.price);

  let buyVolume = 0;
  let sellVolume = 0;
  let unsignedVolume = 0;
  for (const level of levels) {
    buyVolume += level.buy;
    sellVolume += level.sell;
    unsignedVolume += level.unsigned;
  }
  const volume = buyVolume + sellVolume + unsignedVolume;
  return {
    barIndex,
    buyVolume,
    close: bar.close,
    delta: buyVolume - sellVolume,
    high: bar.high,
    levels,
    low: bar.low,
    open: bar.open,
    poc,
    sellVolume,
    source: "ticks",
    stackedImbalanceCount: stacks.length,
    timestamp: bar.timestamp,
    unsignedVolume,
    volume,
  };
};

const buildOhlcvBar = (
  bar: DisplayCandle,
  barIndex: number,
  priceStep: number
): ChartFootprintBar | null => {
  const barVolume =
    bar.volume !== undefined && Number.isFinite(bar.volume) && bar.volume > 0
      ? bar.volume
      : 0;
  if (barVolume <= 0) return null;
  const lowLevel = groupPrice(bar.low, priceStep);
  const highLevel = groupPrice(bar.high, priceStep);
  const count = Math.max(
    1,
    Math.min(MAX_BAR_LEVELS, Math.round((highLevel - lowLevel) / priceStep) + 1)
  );
  const buyRatio = barBuyRatio(bar);
  const perLevelVol = barVolume / count;
  const perLevelBuy = perLevelVol * buyRatio;
  const perLevelSell = perLevelVol * (1 - buyRatio);

  const rawLevels: { price: number; volume: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    rawLevels.push({
      price: groupPrice(lowLevel + i * priceStep, priceStep),
      volume: perLevelVol,
    });
  }
  // Anchor POC to the level closest to bar close when all OHLCV bins have equal volume.
  const closeLevel = groupPrice(bar.close, priceStep);
  const poc =
    rawLevels.find((row) => row.price === closeLevel)?.price ??
    pointOfControl(rawLevels);

  // Diagonal imbalances are never synthesized on OHLCV-estimated bars.
  const levels: ChartFootprintLevel[] = rawLevels
    .map((row) => ({
      buy: perLevelBuy,
      delta: perLevelBuy - perLevelSell,
      imbalance: null,
      isPoc: poc !== null && row.price === poc,
      price: row.price,
      sell: perLevelSell,
      stackedImbalance: null,
      unsigned: 0,
      volume: perLevelVol,
    }))
    .sort((a, b) => b.price - a.price);

  const buyVolume = barVolume * buyRatio;
  const sellVolume = barVolume - buyVolume;
  return {
    barIndex,
    buyVolume,
    close: bar.close,
    delta: buyVolume - sellVolume,
    high: bar.high,
    levels,
    low: bar.low,
    open: bar.open,
    poc,
    sellVolume,
    source: "ohlcv",
    stackedImbalanceCount: 0,
    timestamp: bar.timestamp,
    unsignedVolume: 0,
    volume: barVolume,
  };
};

const computeSessionProfile = (
  bars: readonly ChartFootprintBar[]
): ChartFootprintSessionProfile => {
  const byPrice = new Map<
    number,
    { volume: number; buy: number; sell: number }
  >();
  for (const bar of bars) {
    for (const level of bar.levels) {
      const entry = byPrice.get(level.price) ?? { buy: 0, sell: 0, volume: 0 };
      entry.volume += level.volume;
      entry.buy += level.buy;
      entry.sell += level.sell;
      byPrice.set(level.price, entry);
    }
  }
  const sorted = [...byPrice.entries()]
    .map(([price, entry]) => ({ ...entry, price }))
    .sort((a, b) => a.price - b.price);
  const volAt = (index: number): number => sorted[index]?.volume ?? 0;
  const poc = pointOfControl(sorted);
  const pocIndex = Math.max(
    0,
    sorted.findIndex((row) => row.price === poc)
  );
  const totalVolume = sorted.reduce((sum, row) => sum + row.volume, 0);
  const target = totalVolume * VALUE_AREA_SHARE;
  let lowIdx = pocIndex;
  let highIdx = pocIndex;
  let covered = volAt(pocIndex);
  while (covered < target && (lowIdx > 0 || highIdx < sorted.length - 1)) {
    const up =
      highIdx < sorted.length - 1
        ? volAt(highIdx + 1) + volAt(highIdx + 2)
        : -1;
    const down = lowIdx > 0 ? volAt(lowIdx - 1) + volAt(lowIdx - 2) : -1;
    if (up >= down) {
      covered += up;
      highIdx = Math.min(highIdx + 2, sorted.length - 1);
    }
    if (down >= up) {
      covered += down;
      lowIdx = Math.max(lowIdx - 2, 0);
    }
  }
  let maxVolume = 0;
  const bins: ChartFootprintSessionBin[] = sorted.map((row, index) => {
    maxVolume = Math.max(maxVolume, row.volume);
    return {
      buy: row.buy,
      delta: row.buy - row.sell,
      inValueArea: index >= lowIdx && index <= highIdx,
      isPoc: index === pocIndex,
      price: row.price,
      sell: row.sell,
      volume: row.volume,
    };
  });
  return {
    bins,
    maxVolume,
    poc: (sorted[pocIndex] as (typeof sorted)[number]).price,
    vah: (sorted[highIdx] as (typeof sorted)[number]).price,
    val: (sorted[lowIdx] as (typeof sorted)[number]).price,
  };
};

/**
 * Computes per-bar Volume Footprint levels + right-side session Volume Profile from raw
 * OHLCV candles and optional real IBKR signed prints. Returns null when no bars carry volume.
 */
export const computeChartFootprint = (
  candles: readonly DisplayCandle[],
  options: ComputeChartFootprintOptions = {}
): FootprintOverlayModel | null => {
  if (candles.length === 0) return null;
  const barSeconds = resolvedBarSeconds(candles, options.barSeconds);
  const alignedTicks = alignSignedTradesToBars(
    candles,
    options.signedTrades ?? [],
    barSeconds
  );
  const priceStep = computeChartPriceStep(candles, options.tickSize);

  const bars: ChartFootprintBar[] = [];
  let maxLevelVolume = 0;
  let tickMaxLevelVolume = 0;
  let ohlcvMaxLevelVolume = 0;
  let tickBarCount = 0;
  let ohlcvBarCount = 0;

  candles.forEach((candle, index) => {
    const barTrades = alignedTicks.get(index);
    const computed =
      barTrades !== undefined && barTrades.length > 0
        ? buildTickBar(candle, index, barTrades, priceStep)
        : buildOhlcvBar(candle, index, priceStep);
    if (computed === null || computed.volume <= 0) return;
    if (computed.source === "ticks") tickBarCount += 1;
    else ohlcvBarCount += 1;
    for (const level of computed.levels) {
      maxLevelVolume = Math.max(maxLevelVolume, level.volume);
      if (computed.source === "ticks") {
        tickMaxLevelVolume = Math.max(tickMaxLevelVolume, level.volume);
      } else {
        ohlcvMaxLevelVolume = Math.max(ohlcvMaxLevelVolume, level.volume);
      }
    }
    bars.push(computed);
  });

  if (bars.length === 0) return null;
  const source: ChartOrderflowAggregateSource =
    tickBarCount > 0 && ohlcvBarCount > 0
      ? "mixed"
      : tickBarCount > 0
        ? "ticks"
        : "ohlcv";

  return {
    bars,
    maxLevelVolume,
    ohlcvBarCount,
    ohlcvMaxLevelVolume,
    priceStep,
    sessionProfile: computeSessionProfile(bars),
    source,
    suppressSessionGuides: options.suppressSessionGuides === true,
    tickBarCount,
    tickMaxLevelVolume,
  };
};

/** Human-readable provenance label for badges, Data Window, and Object Tree. */
export const footprintSourceLabel = (
  source: ChartOrderflowAggregateSource
): string => {
  if (source === "ticks") return "Tick-signed";
  if (source === "mixed") return "Tick + OHLCV est.";
  return "OHLCV est.";
};

/** Object Tree summary string for an active Footprint overlay. */
export const footprintObjectLabel = (
  model: FootprintOverlayModel,
  pricePrecision: number
): string => {
  const pocText =
    model.sessionProfile.poc === null
      ? ""
      : ` · POC ${model.sessionProfile.poc.toFixed(pricePrecision)}`;
  return `Footprint (${footprintSourceLabel(model.source)}${pocText})`;
};

/** Runtime guard for FootprintOverlayModel passed into KLineCharts. */
export const validFootprintOverlay = (model: FootprintOverlayModel): boolean =>
  model.bars.length > 0 &&
  Number.isFinite(model.priceStep) &&
  model.priceStep > 0 &&
  Number.isFinite(model.maxLevelVolume) &&
  model.maxLevelVolume >= 0 &&
  model.bars.every(
    (bar) =>
      Number.isSafeInteger(bar.barIndex) &&
      bar.barIndex >= 0 &&
      Number.isFinite(bar.volume) &&
      bar.volume > 0 &&
      bar.levels.length > 0
  );

/** Fast structural equality check to prevent unnecessary overlay rebuilds. */
export const sameFootprintOverlay = (
  left: FootprintOverlayModel | null,
  right: FootprintOverlayModel | null
): boolean => {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (
    left.source !== right.source ||
    left.priceStep !== right.priceStep ||
    left.maxLevelVolume !== right.maxLevelVolume ||
    left.tickMaxLevelVolume !== right.tickMaxLevelVolume ||
    left.ohlcvMaxLevelVolume !== right.ohlcvMaxLevelVolume ||
    left.tickBarCount !== right.tickBarCount ||
    left.ohlcvBarCount !== right.ohlcvBarCount ||
    left.suppressSessionGuides !== right.suppressSessionGuides ||
    left.bars.length !== right.bars.length ||
    left.sessionProfile.poc !== right.sessionProfile.poc ||
    left.sessionProfile.vah !== right.sessionProfile.vah ||
    left.sessionProfile.val !== right.sessionProfile.val
  )
    return false;
  for (let i = 0; i < left.bars.length; i += 1) {
    const a = left.bars[i];
    const b = right.bars[i];
    if (
      a === undefined ||
      b === undefined ||
      a.barIndex !== b.barIndex ||
      a.timestamp !== b.timestamp ||
      a.volume !== b.volume ||
      a.delta !== b.delta ||
      a.source !== b.source ||
      a.levels.length !== b.levels.length
    )
      return false;
  }
  return true;
};

/** Builds palette-resolved extendData attached to the vxFootprint overlay. */
export const footprintOverlayData = (
  model: FootprintOverlayModel,
  palette: ChartPalette,
  pricePrecision: number
): FootprintOverlayData => ({
  background: palette.background,
  bearColor: palette.falling,
  bullColor: palette.rising,
  fontFamily: chartFontFamily(palette),
  foreground: palette.foreground,
  grid: palette.grid,
  infoColor: palette.info ?? palette.accent,
  model,
  pocColor: palette.king ?? palette.accent,
  pricePrecision,
  vpInsideColor: palette.orange ?? palette.warning ?? palette.accent,
  vpOutsideColor: palette.info ?? palette.accent,
});

const isFootprintOverlayData = (
  value: unknown
): value is FootprintOverlayData =>
  typeof value === "object" &&
  value !== null &&
  "model" in value &&
  typeof value.model === "object" &&
  value.model !== null &&
  "bars" in value.model &&
  Array.isArray(value.model.bars);

const compactCount = (value: number): string => {
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  const formatted =
    abs >= 10_000_000
      ? `${Math.round(abs / 1_000_000)}M`
      : abs >= 1_000_000
        ? `${(abs / 1_000_000).toFixed(1)}M`
        : abs >= 10_000
          ? `${Math.round(abs / 1000)}K`
          : abs >= 1000
            ? `${(abs / 1000).toFixed(1)}K`
            : String(Math.round(abs));
  return value < 0 ? `\u2212${formatted}` : formatted;
};

const pillFigure = (
  x: number,
  y: number,
  text: string,
  data: FootprintOverlayData,
  borderColor: string,
  align: "left" | "center" | "right",
  size = 9.5
): FootprintFigure => ({
  attrs: { align, baseline: "middle", text, x, y },
  ignoreEvent: true,
  styles: {
    backgroundColor: withAlpha(data.background, 0.88),
    borderColor,
    borderRadius: 3,
    borderSize: 1,
    color: data.foreground,
    family: data.fontFamily,
    paddingBottom: 1.5,
    paddingLeft: 4,
    paddingRight: 4,
    paddingTop: 1.5,
    size,
    style: "stroke_fill",
  },
  type: "text",
});

const appendRightSessionProfile = (
  figures: FootprintFigure[],
  data: FootprintOverlayData,
  yAxis: FootprintAxis,
  bounding: OverlayBounding,
  compact: boolean
): void => {
  const { sessionProfile, priceStep, suppressSessionGuides } = data.model;
  if (sessionProfile.bins.length === 0 || sessionProfile.maxVolume <= 0) return;
  if (bounding.width < COMPACT_PROFILE_HIDE_PX && suppressSessionGuides) return;

  const rightEdge = bounding.width - 4;
  const maxWidth =
    bounding.width < COMPACT_PROFILE_HIDE_PX
      ? 40
      : Math.min(84, Math.max(44, Math.floor(bounding.width * 0.14)));
  const minTopY = legendClearancePx(compact, 2) + 28;

  for (const bin of sessionProfile.bins) {
    const topY = yAxis.convertToPixel(bin.price + priceStep);
    const botY = yAxis.convertToPixel(bin.price);
    if (
      !(Number.isFinite(topY) && Number.isFinite(botY)) ||
      botY < minTopY ||
      topY > bounding.height - 4
    )
      continue;
    const h = Math.max(2, Math.abs(botY - topY) - 1);
    const w = Math.max(2, (bin.volume / sessionProfile.maxVolume) * maxWidth);
    const fill = bin.isPoc
      ? withAlpha(data.pocColor, 0.72)
      : bin.inValueArea
        ? withAlpha(data.vpInsideColor, 0.48)
        : withAlpha(data.vpOutsideColor, 0.24);
    figures.push({
      attrs: { height: h, width: w, x: rightEdge - w, y: Math.min(topY, botY) },
      ignoreEvent: true,
      styles: bin.isPoc
        ? {
            borderColor: data.pocColor,
            borderRadius: 1,
            borderSize: 1,
            color: fill,
            style: "stroke_fill",
          }
        : { borderRadius: 1, color: fill, style: "fill" },
      type: "rect",
    });
  }

  if (suppressSessionGuides) return;

  const drawGuide = (
    price: number,
    tag: string,
    color: string,
    alpha: number,
    dash: number[]
  ) => {
    const y = yAxis.convertToPixel(price + priceStep / 2);
    if (!Number.isFinite(y) || y < minTopY || y > bounding.height - 6) return;
    figures.push({
      attrs: {
        coordinates: [
          { x: 0, y },
          { x: rightEdge, y },
        ],
      },
      ignoreEvent: true,
      styles: {
        color: withAlpha(color, alpha),
        dashedValue: dash,
        size: tag.startsWith("POC") ? 1.2 : 1,
        style: "dashed",
      },
      type: "line",
    });
    if (!compact) {
      figures.push(
        pillFigure(rightEdge - 2, y - 9, tag, data, color, "right", 9)
      );
    }
  };

  if (sessionProfile.poc !== null) {
    drawGuide(
      sessionProfile.poc,
      `POC ${sessionProfile.poc.toFixed(data.pricePrecision)}`,
      data.pocColor,
      0.75,
      [4, 4]
    );
  }
  if (sessionProfile.vah !== null) {
    drawGuide(sessionProfile.vah, "VAH", data.vpInsideColor, 0.42, [3, 5]);
  }
  if (sessionProfile.val !== null) {
    drawGuide(sessionProfile.val, "VAL", data.vpInsideColor, 0.42, [3, 5]);
  }
};

const appendBarLevels = (
  figures: FootprintFigure[],
  bar: ChartFootprintBar,
  centerX: number,
  barWidth: number,
  data: FootprintOverlayData,
  yAxis: FootprintAxis,
  bounding: OverlayBounding,
  lod: "numeric" | "split" | "spine"
): void => {
  const { priceStep, maxLevelVolume, tickMaxLevelVolume, ohlcvMaxLevelVolume } =
    data.model;
  const sourceMax =
    bar.source === "ticks" ? tickMaxLevelVolume : ohlcvMaxLevelVolume;
  const safeMax = Math.max(sourceMax > 0 ? sourceMax : maxLevelVolume, 1);
  const halfW = barWidth / 2;

  for (const level of bar.levels) {
    const topY = yAxis.convertToPixel(level.price + priceStep);
    const botY = yAxis.convertToPixel(level.price);
    if (
      !(Number.isFinite(topY) && Number.isFinite(botY)) ||
      botY < 0 ||
      topY > bounding.height
    )
      continue;
    const cellTop = Math.min(topY, botY);
    const cellH = Math.max(2, Math.abs(botY - topY) - 1);
    const intensity = Math.min(1, level.volume / safeMax);
    const toneColor =
      level.delta > 0
        ? data.bullColor
        : level.delta < 0
          ? data.bearColor
          : data.grid;

    if (lod === "spine") {
      const stripW = Math.max(
        2,
        Math.min(barWidth, 4 + intensity * (barWidth - 4))
      );
      figures.push({
        attrs: {
          height: cellH,
          width: stripW,
          x: centerX - stripW / 2,
          y: cellTop,
        },
        ignoreEvent: true,
        styles: {
          color: withAlpha(
            level.isPoc ? data.pocColor : toneColor,
            level.isPoc ? 0.8 : 0.14 + intensity * 0.42
          ),
          style: "fill",
        },
        type: "rect",
      });
      continue;
    }

    if (lod === "split") {
      const sideMax = Math.max(2, halfW - 1);
      const sellW =
        level.sell > 0 ? Math.max(1.5, (level.sell / safeMax) * sideMax) : 0;
      const buyW =
        level.buy > 0 ? Math.max(1.5, (level.buy / safeMax) * sideMax) : 0;
      if (sellW > 0) {
        figures.push({
          attrs: {
            height: cellH,
            width: sellW,
            x: centerX - sellW,
            y: cellTop,
          },
          ignoreEvent: true,
          styles: {
            color: withAlpha(data.bearColor, 0.35 + intensity * 0.45),
            style: "fill",
          },
          type: "rect",
        });
      }
      if (buyW > 0) {
        figures.push({
          attrs: { height: cellH, width: buyW, x: centerX, y: cellTop },
          ignoreEvent: true,
          styles: {
            color: withAlpha(data.bullColor, 0.35 + intensity * 0.45),
            style: "fill",
          },
          type: "rect",
        });
      }
      if (level.isPoc || level.imbalance !== null) {
        const border = level.isPoc
          ? data.pocColor
          : level.imbalance === "buy"
            ? data.bullColor
            : data.bearColor;
        figures.push({
          attrs: {
            height: cellH,
            width: barWidth,
            x: centerX - halfW,
            y: cellTop,
          },
          ignoreEvent: true,
          styles: {
            borderColor: border,
            borderSize: level.isPoc ? 1.2 : 1,
            color: "transparent",
            style: "stroke",
          },
          type: "rect",
        });
      }
      continue;
    }

    // Numeric LOD (barSpace.bar >= 34 px): heat-tinted box + explicit sell x buy text.
    // Cap fill alpha <= 0.24 so --vx-viz-ink text maintains WCAG AA 4.5:1 contrast.
    const fillAlpha = Math.min(MAX_CELL_ALPHA, 0.08 + intensity * 0.16);
    const borderColor = level.isPoc
      ? data.pocColor
      : level.imbalance === "buy"
        ? data.bullColor
        : level.imbalance === "sell"
          ? data.bearColor
          : level.imbalance === "both"
            ? data.infoColor
            : withAlpha(data.grid, 0.5);
    figures.push({
      attrs: {
        height: cellH,
        width: barWidth,
        x: centerX - halfW,
        y: cellTop,
      },
      ignoreEvent: true,
      styles: {
        borderColor,
        borderRadius: 1.5,
        borderSize: level.isPoc || level.stackedImbalance !== null ? 1.4 : 0.75,
        color: withAlpha(toneColor, fillAlpha),
        style: "stroke_fill",
      },
      type: "rect",
    });

    if (cellH >= 10) {
      const label = `${compactCount(level.sell)}×${compactCount(level.buy)}`;
      figures.push({
        attrs: {
          align: "center",
          baseline: "middle",
          text: label,
          x: centerX,
          y: cellTop + cellH / 2,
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
          size: barWidth >= 40 ? 8 : 7.5,
          style: "fill",
        },
        type: "text",
      });
    }
  }

  // Per-bar delta footer below the bar low when zoomed to split or numeric LOD.
  if (lod !== "spine") {
    const lowY = yAxis.convertToPixel(bar.low);
    if (Number.isFinite(lowY) && lowY + 12 < bounding.height) {
      const sign = bar.delta > 0 ? "+" : "";
      const deltaColor =
        bar.delta > 0
          ? data.bullColor
          : bar.delta < 0
            ? data.bearColor
            : data.grid;
      figures.push({
        attrs: {
          align: "center",
          baseline: "top",
          text: `${sign}${compactCount(bar.delta)}`,
          x: centerX,
          y: lowY + 4,
        },
        ignoreEvent: true,
        styles: {
          backgroundColor: "transparent",
          borderColor: "transparent",
          borderSize: 0,
          color: deltaColor,
          family: data.fontFamily,
          paddingBottom: 0,
          paddingLeft: 0,
          paddingRight: 0,
          paddingTop: 0,
          size: 8.5,
          style: "fill",
        },
        type: "text",
      });
    }
  }
};

/**
 * Generates KLineCharts overlay figures for `vxFootprint`. Uses `xAxis`/`yAxis`
 * directly with viewport culling so 4,096-bar series remain smooth during zoom/pan.
 */
export const footprintOverlayFigures = (
  extendData: unknown,
  bounding: OverlayBounding,
  barSpace: FootprintBarSpace | null | undefined,
  xAxis: FootprintAxis | null | undefined,
  yAxis: FootprintAxis | null | undefined
): readonly FootprintFigure[] => {
  if (
    !isFootprintOverlayData(extendData) ||
    xAxis === null ||
    xAxis === undefined ||
    yAxis === null ||
    yAxis === undefined ||
    barSpace === null ||
    barSpace === undefined ||
    bounding.width <= 0 ||
    bounding.height <= 0
  )
    return [];

  const data = extendData;
  const compact = isCompactPlotWidth(bounding.width);
  const figures: FootprintFigure[] = [];

  appendRightSessionProfile(figures, data, yAxis, bounding, compact);

  const minIndex = Math.max(0, Math.floor(xAxis.convertFromPixel(0)) - 1);
  const maxIndex = Math.ceil(xAxis.convertFromPixel(bounding.width)) + 1;

  const lod: "numeric" | "split" | "spine" =
    barSpace.bar >= NUMERIC_BAR_MIN_PX
      ? "numeric"
      : barSpace.bar >= SPLIT_BAR_MIN_PX
        ? "split"
        : "spine";
  const barWidth = Math.max(3, Math.floor(barSpace.gapBar));

  for (const bar of data.model.bars) {
    if (bar.barIndex < minIndex || bar.barIndex > maxIndex) continue;
    const x = xAxis.convertToPixel(bar.barIndex);
    if (
      !Number.isFinite(x) ||
      x < -barSpace.bar ||
      x > bounding.width + barSpace.bar
    )
      continue;
    appendBarLevels(figures, bar, x, barWidth, data, yAxis, bounding, lod);
  }

  const badgeY = Math.max(legendClearancePx(compact, 2) + 8, 22);
  figures.push(
    pillFigure(
      bounding.width - 8,
      badgeY,
      `Footprint · ${footprintSourceLabel(data.model.source)}`,
      data,
      data.model.source === "ohlcv" ? data.infoColor : data.bullColor,
      "right",
      compact ? 8.5 : 9.5
    )
  );

  return figures;
};
