import {
  chartFontFamily,
  isCompactPlotWidth,
  legendClearancePx,
} from "./chart-legend-layout.ts";
import { type OverlayBounding, withAlpha } from "./expected-move-overlay.ts";
import type { FootprintAxis } from "./footprint-overlay.ts";
import { detectHarmonicFib, type HarmonicPattern } from "./harmonic-fib.ts";
import {
  detectLiquiditySweeps,
  type LiquidityPool,
} from "./liquidity-sweep.ts";
import {
  detectMtfMarketStructure,
  type MtfMarketStructureResult,
  type StructureBias,
} from "./mtf-market-structure.ts";
import { detectMultiOscDivergence } from "./multi-osc-divergence.ts";
import {
  detectSmcOrderBlocksFvg,
  type FairValueGap,
  isActiveOrderBlock,
  type OrderBlock,
} from "./smc-order-blocks-fvg.ts";
import { itemAt } from "./structure-primitives.ts";
import type {
  ChartPalette,
  DisplayCandle,
  StructureStudiesModel,
  StructureStudiesOverlay,
  StructureStudiesSelection,
  StructureStudyKey,
} from "./types.ts";
import { detectWyckoffPhase } from "./wyckoff-phase.ts";

// KLineCharts 9.8.12 overlay orchestrator for the 6 quants.md structure studies:
// #1 MTF Market Structure, #2 SMC Order Blocks & FVG, #3 Liquidity Sweep,
// #7 Wyckoff Phase Mapper, #8 Harmonic & Fibonacci Confluence, and
// #12 Multi-Oscillator Divergence. Display and research only.

export type {
  StructureStudiesModel,
  StructureStudiesOverlay,
  StructureStudiesSelection,
  StructureStudyKey,
} from "./types.ts";

export const STRUCTURE_STUDIES_OVERLAY = "vxStructureStudies" as const;
export const STRUCTURE_STUDIES_GROUP_ID = "vx_structure_studies" as const;
// Matches the stacked badge offset in volume-bubbles-overlay.ts.
const BADGE_ROW_PX = 22;
const BAR_LABEL_OFFSET_PX = 13;
const LABEL_ROW_PX = 15;
const BAR_LABEL_ROWS = 4;
// Upper estimate for the 9.5 px label font: a canvas is not at hand to measure it.
const LABEL_CHAR_PX = 5.8;
const LABEL_PADDING_PX = 10;

export const STRUCTURE_STUDY_KEYS: readonly StructureStudyKey[] = Object.freeze(
  [
    "mtfStructure",
    "smcObFvg",
    "liquiditySweep",
    "wyckoff",
    "harmonicFib",
    "multiOscDiv",
  ]
);

export const DEFAULT_STRUCTURE_STUDIES: StructureStudiesSelection =
  Object.freeze({
    harmonicFib: false,
    liquiditySweep: false,
    mtfStructure: false,
    multiOscDiv: false,
    smcObFvg: false,
    wyckoff: false,
  });

export type StructureStudyMeta = Readonly<{
  key: StructureStudyKey;
  label: string;
  shortLabel: string;
  description: string;
}>;

export const STRUCTURE_STUDY_META: Readonly<
  Record<StructureStudyKey, StructureStudyMeta>
> = Object.freeze({
  harmonicFib: Object.freeze({
    description:
      "XABCD patterns and price levels where Fibonacci ratios of several swings meet.",
    key: "harmonicFib",
    label: "Harmonic & Fib Confluence",
    shortLabel: "Harm/Fib",
  }),
  liquiditySweep: Object.freeze({
    description:
      "Stops resting above highs and below lows, and wicks that took them and closed back.",
    key: "liquiditySweep",
    label: "Liquidity Sweeps (EQH/EQL)",
    shortLabel: "Sweeps",
  }),
  mtfStructure: Object.freeze({
    description:
      "Breaks of structure (BOS), changes of character (CHoCH) and trend on three timeframes.",
    key: "mtfStructure",
    label: "MTF Market Structure",
    shortLabel: "MTF",
  }),
  multiOscDiv: Object.freeze({
    description:
      "Swings where RSI, MACD, Stochastic and OBV (CCI without volume) disagree with price.",
    key: "multiOscDiv",
    label: "Multi-Osc Divergence",
    shortLabel: "Osc Div",
  }),
  smcObFvg: Object.freeze({
    description:
      "The last opposite candle before a strong move, and three-bar gaps still to be filled.",
    key: "smcObFvg",
    label: "SMC Order Blocks & FVG",
    shortLabel: "SMC",
  }),
  wyckoff: Object.freeze({
    description:
      "Accumulation or distribution range after a climax, with its events and phase A to E.",
    key: "wyckoff",
    label: "Wyckoff Phase Mapper",
    shortLabel: "Wyckoff",
  }),
});

export const hasActiveStructureStudy = (
  selection: StructureStudiesSelection
): boolean => STRUCTURE_STUDY_KEYS.some((key) => selection[key]);

export const toggleStructureStudy = (
  selection: StructureStudiesSelection,
  key: StructureStudyKey
): StructureStudiesSelection => ({
  ...selection,
  [key]: !selection[key],
});

export const structureStudiesSummary = (
  selection: StructureStudiesSelection
): string => {
  const names = STRUCTURE_STUDY_KEYS.filter((key) => selection[key]).map(
    (key) => STRUCTURE_STUDY_META[key].shortLabel
  );
  return names.length === 0 ? "None" : names.join(", ");
};

export const structureStudiesStorageKey = (symbol: string): string =>
  `vertex:charts:structure-studies:v1:${symbol.trim().toUpperCase() || "DEFAULT"}`;

export const parseStructureStudies = (
  raw: string | null
): StructureStudiesSelection => {
  if (raw === null || raw.trim() === "") return DEFAULT_STRUCTURE_STUDIES;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null)
      return DEFAULT_STRUCTURE_STUDIES;
    const record = parsed as Partial<Record<StructureStudyKey, unknown>>;
    return {
      harmonicFib: record.harmonicFib === true,
      liquiditySweep: record.liquiditySweep === true,
      mtfStructure: record.mtfStructure === true,
      multiOscDiv: record.multiOscDiv === true,
      smcObFvg: record.smcObFvg === true,
      wyckoff: record.wyckoff === true,
    };
  } catch {
    return DEFAULT_STRUCTURE_STUDIES;
  }
};

export const computeStructureStudies = (
  candles: readonly DisplayCandle[],
  selection: StructureStudiesSelection
): StructureStudiesModel | null => {
  if (!hasActiveStructureStudy(selection) || candles.length === 0) return null;
  return {
    barCount: candles.length,
    harmonicFib: selection.harmonicFib ? detectHarmonicFib(candles) : null,
    liquiditySweep: selection.liquiditySweep
      ? detectLiquiditySweeps(candles)
      : null,
    mtfStructure: selection.mtfStructure
      ? detectMtfMarketStructure(candles)
      : null,
    multiOscDiv: selection.multiOscDiv
      ? detectMultiOscDivergence(candles)
      : null,
    smcObFvg: selection.smcObFvg ? detectSmcOrderBlocksFvg(candles) : null,
    wyckoff: selection.wyckoff ? detectWyckoffPhase(candles) : null,
  };
};

export const validStructureStudiesOverlay = (
  overlay: StructureStudiesOverlay
): boolean =>
  Number.isInteger(overlay.model.barCount) &&
  overlay.model.barCount > 0 &&
  Number.isInteger(overlay.badgeRow) &&
  overlay.badgeRow >= 0 &&
  hasActiveStructureStudy(overlay.selection);

/** The model is memoized on the candles, so its identity stands for its content. */
export const sameStructureStudiesOverlay = (
  left: StructureStudiesOverlay | null,
  right: StructureStudiesOverlay | null
): boolean => {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.model === right.model &&
    left.badgeRow === right.badgeRow &&
    STRUCTURE_STUDY_KEYS.every((k) => left.selection[k] === right.selection[k])
  );
};

const biasArrow = (bias: StructureBias): string =>
  bias === "bullish" ? "▲" : bias === "bearish" ? "▼" : "↔";

const formatMtfBadge = (mtf: MtfMarketStructureResult): string =>
  `MTF ${mtf.htf.label}${biasArrow(mtf.htf.bias)} ${mtf.mtf.label}${biasArrow(mtf.mtf.bias)} ${mtf.ltf.label}${biasArrow(mtf.ltf.bias)}`;

const formatSmcLabel = (
  model: NonNullable<StructureStudiesModel["smcObFvg"]>
): string =>
  `SMC · ${model.activeBullObCount + model.activeBearObCount} OB / ${model.activeBullFvgCount + model.activeBearFvgCount} FVG`;

const formatWyckoffLabel = (
  model: NonNullable<StructureStudiesModel["wyckoff"]>
): string =>
  model.schematic === "none"
    ? "Wyckoff · No TR"
    : `Wyckoff · ${model.schematic === "accumulation" ? "Acc" : "Dist"} Phase ${model.phase}`;

const harmonicName = (pattern: HarmonicPattern): string =>
  `${pattern.name} ${pattern.failedIndex === null ? `${pattern.fitScore}%` : "failed"}`;

const formatHarmonicLabel = (
  model: NonNullable<StructureStudiesModel["harmonicFib"]>
): string => {
  const latest = model.patterns[0];
  if (latest === undefined)
    return `Harmonic · ${model.confluenceZones.length} Fib zones`;
  return `Harmonic · ${latest.direction === "bullish" ? "Bull" : "Bear"} ${harmonicName(latest)}`;
};

export const structureStudiesObjectLabels = (
  model: StructureStudiesModel | null,
  selection: StructureStudiesSelection
): readonly string[] => {
  if (model === null) return [];
  const labels: string[] = [];
  if (selection.mtfStructure && model.mtfStructure !== null)
    labels.push(formatMtfBadge(model.mtfStructure));
  if (selection.smcObFvg && model.smcObFvg !== null)
    labels.push(formatSmcLabel(model.smcObFvg));
  if (selection.liquiditySweep && model.liquiditySweep !== null) {
    labels.push(
      `Liquidity · ${model.liquiditySweep.unsweptBuySideCount + model.liquiditySweep.unsweptSellSideCount} open pools / ${model.liquiditySweep.sweeps.length} sweeps`
    );
  }
  if (selection.wyckoff && model.wyckoff !== null)
    labels.push(formatWyckoffLabel(model.wyckoff));
  if (selection.harmonicFib && model.harmonicFib !== null)
    labels.push(formatHarmonicLabel(model.harmonicFib));
  if (selection.multiOscDiv && model.multiOscDiv !== null) {
    labels.push(
      `Osc Div · ${model.multiOscDiv.divergences.length} (${model.multiOscDiv.volumeOscillator})`
    );
  }
  return labels;
};

export type StructureDataRow = Readonly<{ label: string; value: string }>;

const formatSweepRow = (
  model: NonNullable<StructureStudiesModel["liquiditySweep"]>
): StructureDataRow => {
  const latest = model.sweeps.at(-1);
  return {
    label: "Liq Sweeps",
    value:
      latest === undefined
        ? `${model.unsweptBuySideCount} BSL / ${model.unsweptSellSideCount} SSL`
        : `${model.sweeps.length} (last ${latest.direction === "bullish" ? "SSL↑" : "BSL↓"})`,
  };
};

const formatHarmonicRow = (
  model: NonNullable<StructureStudiesModel["harmonicFib"]>
): StructureDataRow => {
  const latest = model.patterns[0];
  return {
    label: "Harmonic / Fib",
    value:
      latest === undefined
        ? `${model.confluenceZones.length} Fib clusters`
        : `${harmonicName(latest)} · ${model.confluenceZones.length} Fib`,
  };
};

const formatDivergenceRow = (
  model: NonNullable<StructureStudiesModel["multiOscDiv"]>
): StructureDataRow => {
  const latest = model.divergences.at(-1);
  return {
    label: "Osc Divergence",
    value:
      latest === undefined
        ? `0 (${model.volumeOscillator})`
        : `${latest.direction === "bullish" ? "Bull" : "Bear"} ${latest.kind} ${latest.confirmations}/4`,
  };
};

export const structureStudiesDataWindowRows = (
  model: StructureStudiesModel | null,
  selection: StructureStudiesSelection
): readonly StructureDataRow[] => {
  if (model === null) return [];
  const rows: StructureDataRow[] = [];
  if (selection.mtfStructure && model.mtfStructure !== null) {
    rows.push({
      label: "MTF Structure",
      value: `${formatMtfBadge(model.mtfStructure)} (${model.mtfStructure.confluenceScore}%)`,
    });
  }
  if (selection.smcObFvg && model.smcObFvg !== null) {
    rows.push({
      label: "SMC OB / FVG",
      value: `${model.smcObFvg.activeBullObCount}+/${model.smcObFvg.activeBearObCount}- OB · ${model.smcObFvg.activeBullFvgCount}+/${model.smcObFvg.activeBearFvgCount}- FVG`,
    });
  }
  if (selection.liquiditySweep && model.liquiditySweep !== null)
    rows.push(formatSweepRow(model.liquiditySweep));
  if (selection.wyckoff && model.wyckoff !== null) {
    rows.push({
      label: "Wyckoff",
      value:
        model.wyckoff.schematic === "none"
          ? "No range"
          : `${model.wyckoff.schematic} · Phase ${model.wyckoff.phase}`,
    });
  }
  if (selection.harmonicFib && model.harmonicFib !== null)
    rows.push(formatHarmonicRow(model.harmonicFib));
  if (selection.multiOscDiv && model.multiOscDiv !== null)
    rows.push(formatDivergenceRow(model.multiOscDiv));
  return rows;
};

export type StructureOverlayData = Readonly<{
  model: StructureStudiesModel;
  selection: StructureStudiesSelection;
  badgeRow: number;
  pricePrecision: number;
  bullColor: string;
  bearColor: string;
  goldColor: string;
  purpleColor: string;
  infoColor: string;
  foreground: string;
  background: string;
  gridColor: string;
  fontFamily: string;
}>;

export type StructureFigure =
  | Readonly<{
      type: "line";
      attrs: Readonly<{
        coordinates: readonly Readonly<{ x: number; y: number }>[];
      }>;
      styles: Readonly<{
        style: "solid" | "dashed";
        color: string;
        size: number;
        dashedValue?: readonly [number, number];
      }>;
      ignoreEvent: true;
    }>
  | Readonly<{
      type: "rect";
      attrs: Readonly<{ x: number; y: number; width: number; height: number }>;
      styles: Readonly<{
        style: "fill" | "stroke_fill";
        color: string;
        borderColor?: string;
        borderSize?: number;
      }>;
      ignoreEvent: true;
    }>
  | Readonly<{
      type: "polygon";
      attrs: Readonly<{
        coordinates: readonly Readonly<{ x: number; y: number }>[];
      }>;
      styles: Readonly<{
        style: "fill" | "stroke_fill";
        color: string;
        borderColor?: string;
        borderSize?: number;
      }>;
      ignoreEvent: true;
    }>
  | Readonly<{
      type: "circle";
      attrs: Readonly<{ x: number; y: number; r: number }>;
      styles: Readonly<{
        style: "stroke_fill";
        color: string;
        borderColor: string;
        borderSize: number;
      }>;
      ignoreEvent: true;
    }>
  | Readonly<{
      type: "text";
      attrs: Readonly<{
        x: number;
        y: number;
        text: string;
        align: "left" | "center" | "right";
        baseline: "top" | "middle" | "bottom";
      }>;
      styles: Readonly<{
        style: "fill" | "stroke_fill";
        color: string;
        backgroundColor: string;
        borderColor: string;
        borderSize: number;
        borderRadius: number;
        size: number;
        family: string;
        paddingLeft: number;
        paddingRight: number;
        paddingTop: number;
        paddingBottom: number;
      }>;
      ignoreEvent: true;
    }>;

export const structureStudiesOverlayData = (
  overlay: StructureStudiesOverlay,
  palette: ChartPalette,
  pricePrecision: number
): StructureOverlayData => ({
  background: palette.background,
  badgeRow: overlay.badgeRow,
  bearColor: palette.falling,
  bullColor: palette.rising,
  fontFamily: chartFontFamily(palette),
  foreground: palette.foreground,
  goldColor: palette.king ?? palette.accent,
  gridColor: palette.grid,
  infoColor: palette.info ?? palette.accent,
  model: overlay.model,
  pricePrecision,
  purpleColor: palette.purple ?? palette.accent,
  selection: overlay.selection,
});

const isOverlayData = (value: unknown): value is StructureOverlayData =>
  typeof value === "object" &&
  value !== null &&
  "model" in value &&
  "selection" in value &&
  typeof value.model === "object" &&
  value.model !== null &&
  typeof value.selection === "object" &&
  value.selection !== null;

const rectBounds = (
  x1: number,
  x2: number,
  y1: number,
  y2: number,
  minWidth: number,
  minHeight: number
) => ({
  height: Math.max(minHeight, Math.abs(y2 - y1)),
  width: Math.max(minWidth, Math.abs(x2 - x1)),
  x: Math.min(x1, x2),
  y: Math.min(y1, y2),
});

const hasFiniteFigureGeometry = (figure: StructureFigure): boolean => {
  if (figure.type === "line" || figure.type === "polygon") {
    return figure.attrs.coordinates.every(
      (pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y)
    );
  }
  if (figure.type === "rect") {
    return (
      Number.isFinite(figure.attrs.x) &&
      Number.isFinite(figure.attrs.y) &&
      Number.isFinite(figure.attrs.width) &&
      Number.isFinite(figure.attrs.height)
    );
  }
  if (figure.type === "circle") {
    return (
      Number.isFinite(figure.attrs.x) &&
      Number.isFinite(figure.attrs.y) &&
      Number.isFinite(figure.attrs.r)
    );
  }
  return Number.isFinite(figure.attrs.x) && Number.isFinite(figure.attrs.y);
};
interface RenderCtx {
  bounding: OverlayBounding;
  compact: boolean;
  data: StructureOverlayData;
  figures: StructureFigure[];
  /** Boxes of the labels placed so far; a new label must not cover one. */
  labels: { left: number; right: number; y: number }[];
  xAxis: FootprintAxis;
  yAxis: FootprintAxis;
}

const pillText = (
  ctx: RenderCtx,
  x: number,
  y: number,
  text: string,
  color: string,
  align: "left" | "center" | "right" = "left",
  baseline: "top" | "middle" | "bottom" = "middle"
): StructureFigure => ({
  attrs: { align, baseline, text, x, y },
  ignoreEvent: true,
  styles: {
    backgroundColor: withAlpha(ctx.data.background, 0.86),
    borderColor: withAlpha(color, 0.65),
    borderRadius: 3,
    borderSize: 1,
    color,
    family: ctx.data.fontFamily,
    paddingBottom: 1.5,
    paddingLeft: 4,
    paddingRight: 4,
    paddingTop: 1.5,
    size: ctx.compact ? 8.5 : 9.5,
    style: "stroke_fill",
  },
  type: "text",
});

/** Pushes a label unless it would cover one that is already placed. */
const placeLabel = (
  ctx: RenderCtx,
  x: number,
  y: number,
  text: string,
  color: string,
  align: "left" | "center" | "right"
): boolean => {
  const width = text.length * LABEL_CHAR_PX + LABEL_PADDING_PX;
  const left =
    align === "left" ? x : align === "right" ? x - width : x - width / 2;
  const covers = ctx.labels.some(
    (label) =>
      Math.abs(label.y - y) < LABEL_ROW_PX &&
      left < label.right &&
      left + width > label.left
  );
  if (covers) return false;
  ctx.labels.push({ left, right: left + width, y });
  ctx.figures.push(pillText(ctx, x, y, text, color, align));
  return true;
};

/** Labels a bar at its high or low, in the first free row outwards. */
const pushBarLabel = (
  ctx: RenderCtx,
  x: number,
  y: number,
  side: "above" | "below",
  text: string,
  color: string
): void => {
  const step = side === "above" ? -1 : 1;
  for (let row = 0; row < BAR_LABEL_ROWS; row += 1) {
    const offset = step * (BAR_LABEL_OFFSET_PX + row * LABEL_ROW_PX);
    if (placeLabel(ctx, x, y + offset, text, color, "center")) return;
  }
};

/** True when any part of the span from x1 to x2 is inside the plot. */
const spanVisible = (ctx: RenderCtx, x1: number, x2: number): boolean =>
  Math.min(x1, x2) < ctx.bounding.width && Math.max(x1, x2) > 0;

/**
 * Picks what to draw when there is more than fits: lowest rank first, then the
 * newest. Items must be in time order; the best ones come first, so they get their
 * label before a less relevant one can take the place.
 */
export const mostRelevant = <T>(
  items: readonly T[],
  rank: (item: T) => number,
  limit: number
): readonly T[] =>
  items
    .map((item, index) => ({ index, item, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || b.index - a.index)
    .slice(0, limit)
    .map((entry) => entry.item);

const appendMtfBreak = (
  ctx: RenderCtx,
  brk: MtfMarketStructureResult["ltf"]["breaks"][number]
): void => {
  const x1 = ctx.xAxis.convertToPixel(brk.pivotIndex);
  const x2 = ctx.xAxis.convertToPixel(brk.breakIndex);
  if (!spanVisible(ctx, x1, x2)) return;
  const y = ctx.yAxis.convertToPixel(brk.price);
  const color =
    brk.kind === "CHoCH"
      ? ctx.data.goldColor
      : brk.direction === "bullish"
        ? ctx.data.bullColor
        : ctx.data.bearColor;
  ctx.figures.push({
    attrs: {
      coordinates: [
        { x: x1, y },
        { x: x2, y },
      ],
    },
    ignoreEvent: true,
    styles: {
      color: withAlpha(color, brk.tier === "ltf" ? 0.72 : 0.92),
      dashedValue: brk.kind === "CHoCH" ? [5, 3] : [3, 3],
      size: brk.kind === "CHoCH" ? 1.6 : 1.1,
      style: "dashed",
    },
    type: "line",
  });
  if (!ctx.compact) {
    const prefix = brk.tier === "ltf" ? "" : `${brk.tier.toUpperCase()} `;
    const text = `${prefix}${brk.kind}`;
    const middle = (x1 + x2) / 2;
    if (!placeLabel(ctx, middle, y - 9, text, color, "center"))
      placeLabel(ctx, middle, y + 9, text, color, "center");
  }
};

const appendMtfFigures = (
  ctx: RenderCtx,
  mtf: MtfMarketStructureResult
): void => {
  for (const brk of [
    ...mtf.htf.breaks.slice(-3),
    ...mtf.mtf.breaks.slice(-4),
    ...mtf.ltf.breaks.slice(-6),
  ]) {
    appendMtfBreak(ctx, brk);
  }
  for (const swing of mtf.ltf.swings.slice(-10)) {
    const x = ctx.xAxis.convertToPixel(swing.barIndex);
    const y = ctx.yAxis.convertToPixel(swing.price);
    const color =
      swing.label === "HH" || swing.label === "HL"
        ? ctx.data.bullColor
        : ctx.data.bearColor;
    const side = swing.kind === "high" ? "above" : "below";
    pushBarLabel(ctx, x, y, side, swing.label, color);
  }
};

const appendOrderBlock = (
  ctx: RenderCtx,
  ob: NonNullable<StructureStudiesModel["smcObFvg"]>["orderBlocks"][number]
): void => {
  const x1 = ctx.xAxis.convertToPixel(ob.barIndex);
  const x2 =
    ob.invalidatedIndex === null
      ? ctx.bounding.width
      : ctx.xAxis.convertToPixel(ob.invalidatedIndex);
  if (!spanVisible(ctx, x1, x2)) return;
  const yTop = ctx.yAxis.convertToPixel(ob.high);
  const yBot = ctx.yAxis.convertToPixel(ob.low);
  const active = isActiveOrderBlock(ob);
  const bullish = ob.direction === "bullish";
  const color = active
    ? bullish
      ? ctx.data.bullColor
      : ctx.data.bearColor
    : ctx.data.purpleColor;
  ctx.figures.push({
    attrs: rectBounds(x1, x2, yTop, yBot, 4, 2),
    ignoreEvent: true,
    styles: {
      borderColor: withAlpha(color, active ? 0.72 : 0.35),
      borderSize: 1,
      color: withAlpha(color, active ? 0.16 : 0.06),
      style: "stroke_fill",
    },
    type: "rect",
  });
  if (!ctx.compact) {
    // A broken bullish block turns into resistance (BRK-), and the reverse.
    const tag = active ? (bullish ? "OB+" : "OB-") : bullish ? "BRK-" : "BRK+";
    placeLabel(ctx, Math.max(x1, 0) + 4, (yTop + yBot) / 2, tag, color, "left");
  }
};

const appendFairValueGap = (
  ctx: RenderCtx,
  fvg: NonNullable<StructureStudiesModel["smcObFvg"]>["fairValueGaps"][number]
): void => {
  const x1 = ctx.xAxis.convertToPixel(fvg.startIndex);
  const x2 =
    fvg.filledIndex === null
      ? ctx.bounding.width
      : ctx.xAxis.convertToPixel(fvg.filledIndex);
  if (!spanVisible(ctx, x1, x2)) return;
  const yTop = ctx.yAxis.convertToPixel(fvg.high);
  const yBot = ctx.yAxis.convertToPixel(fvg.low);
  const yMid = ctx.yAxis.convertToPixel(fvg.midpoint);
  const color =
    fvg.direction === "bullish" ? ctx.data.bullColor : ctx.data.bearColor;
  ctx.figures.push({
    attrs: rectBounds(x1, x2, yTop, yBot, 4, 2),
    ignoreEvent: true,
    styles: {
      color: withAlpha(color, fvg.status === "filled" ? 0.05 : 0.11),
      style: "fill",
    },
    type: "rect",
  });
  ctx.figures.push({
    attrs: {
      coordinates: [
        { x: x1, y: yMid },
        { x: x2, y: yMid },
      ],
    },
    ignoreEvent: true,
    styles: {
      color: withAlpha(color, 0.45),
      dashedValue: [2, 3],
      size: 1,
      style: "dashed",
    },
    type: "line",
  });
};

const appendSmcFigures = (
  ctx: RenderCtx,
  smc: NonNullable<StructureStudiesModel["smcObFvg"]>
): void => {
  const blockRank = (ob: OrderBlock): number =>
    isActiveOrderBlock(ob) ? 0 : ob.status === "breaker" ? 1 : 2;
  const gapRank = (fvg: FairValueGap): number =>
    fvg.status === "filled" ? 1 : 0;
  for (const ob of mostRelevant(smc.orderBlocks, blockRank, 6))
    appendOrderBlock(ctx, ob);
  for (const fvg of mostRelevant(smc.fairValueGaps, gapRank, 8))
    appendFairValueGap(ctx, fvg);
};

const appendLiquidityPool = (
  ctx: RenderCtx,
  pool: NonNullable<StructureStudiesModel["liquiditySweep"]>["pools"][number]
): void => {
  const x1 = ctx.xAxis.convertToPixel(pool.startIndex);
  const terminalIndex = pool.sweptIndex ?? pool.brokenIndex;
  const x2 =
    terminalIndex === null
      ? ctx.bounding.width
      : ctx.xAxis.convertToPixel(terminalIndex);
  if (!spanVisible(ctx, x1, x2)) return;
  const y = ctx.yAxis.convertToPixel(pool.price);
  const color =
    pool.side === "buy_side" ? ctx.data.bearColor : ctx.data.bullColor;
  ctx.figures.push({
    attrs: {
      coordinates: [
        { x: x1, y },
        { x: x2, y },
      ],
    },
    ignoreEvent: true,
    styles: {
      color: withAlpha(color, pool.equalLevel ? 0.85 : 0.45),
      dashedValue: [2, 3],
      size: pool.equalLevel ? 1.4 : 1,
      style: "dashed",
    },
    type: "line",
  });
  if (pool.equalLevel && !ctx.compact) {
    const text = pool.side === "buy_side" ? "EQH" : "EQL";
    placeLabel(ctx, x2 - 4, y, text, color, "right");
  }
};

const appendLiquiditySweep = (
  ctx: RenderCtx,
  sweep: NonNullable<StructureStudiesModel["liquiditySweep"]>["sweeps"][number]
): void => {
  const x = ctx.xAxis.convertToPixel(sweep.barIndex);
  const y = ctx.yAxis.convertToPixel(sweep.wickPrice);
  const color =
    sweep.direction === "bullish" ? ctx.data.bullColor : ctx.data.bearColor;
  ctx.figures.push({
    attrs: { r: sweep.quality === "high" ? 5 : 3.5, x, y },
    ignoreEvent: true,
    styles: {
      borderColor: color,
      borderSize: 1.5,
      color: withAlpha(color, 0.25),
      style: "stroke_fill",
    },
    type: "circle",
  });
  const bullish = sweep.direction === "bullish";
  pushBarLabel(
    ctx,
    x,
    y,
    bullish ? "below" : "above",
    bullish ? "SWP↑" : "SWP↓",
    color
  );
};

const appendLiquidityFigures = (
  ctx: RenderCtx,
  liq: NonNullable<StructureStudiesModel["liquiditySweep"]>
): void => {
  const poolRank = (pool: LiquidityPool): number =>
    pool.status === "unswept" ? (pool.equalLevel ? 0 : 1) : 2;
  for (const pool of mostRelevant(liq.pools, poolRank, 8))
    appendLiquidityPool(ctx, pool);
  for (const sweep of liq.sweeps.slice(-6)) appendLiquiditySweep(ctx, sweep);
};

const appendWyckoffFigures = (
  ctx: RenderCtx,
  wyk: NonNullable<StructureStudiesModel["wyckoff"]>
): void => {
  if (wyk.range === null) return;
  const x1 = ctx.xAxis.convertToPixel(wyk.range.startIndex);
  const x2 = ctx.xAxis.convertToPixel(wyk.range.endIndex);
  const yTop = ctx.yAxis.convertToPixel(wyk.range.resistance);
  const yBot = ctx.yAxis.convertToPixel(wyk.range.support);
  const yMid = ctx.yAxis.convertToPixel(wyk.range.midpoint);
  const color =
    wyk.schematic === "accumulation" ? ctx.data.infoColor : ctx.data.goldColor;

  // The backup (LPS, LPSY) can come after the box has ended.
  if (spanVisible(ctx, x1, x2)) {
    ctx.figures.push({
      attrs: rectBounds(x1, x2, yTop, yBot, 6, 2),
      ignoreEvent: true,
      styles: {
        borderColor: withAlpha(color, 0.55),
        borderSize: 1,
        color: withAlpha(color, 0.08),
        style: "stroke_fill",
      },
      type: "rect",
    });
    ctx.figures.push({
      attrs: {
        coordinates: [
          { x: x1, y: yMid },
          { x: x2, y: yMid },
        ],
      },
      ignoreEvent: true,
      styles: {
        color: withAlpha(color, 0.45),
        dashedValue: [4, 4],
        size: 1,
        style: "dashed",
      },
      type: "line",
    });
  }

  for (const evt of wyk.events) {
    const x = ctx.xAxis.convertToPixel(evt.barIndex);
    const y = ctx.yAxis.convertToPixel(evt.price);
    const above =
      evt.kind === "BC" ||
      evt.kind === "UTAD" ||
      evt.kind === "SOS" ||
      evt.kind === "LPSY" ||
      (evt.kind === "AR" && wyk.schematic === "accumulation") ||
      (evt.kind === "ST" && wyk.schematic === "distribution");
    pushBarLabel(ctx, x, y, above ? "above" : "below", evt.kind, color);
  }
};

const appendHarmonicFibFigures = (
  ctx: RenderCtx,
  hf: NonNullable<StructureStudiesModel["harmonicFib"]>
): void => {
  const rightEdge = ctx.bounding.width;

  for (const zone of hf.confluenceZones) {
    const x1 = ctx.xAxis.convertToPixel(zone.startIndex);
    if (!spanVisible(ctx, x1, rightEdge)) continue;
    const y = ctx.yAxis.convertToPixel(zone.price);
    ctx.figures.push({
      attrs: {
        coordinates: [
          { x: x1, y },
          { x: rightEdge, y },
        ],
      },
      ignoreEvent: true,
      styles: {
        color: withAlpha(ctx.data.goldColor, 0.68),
        dashedValue: [4, 3],
        size: 1.2,
        style: "dashed",
      },
      type: "line",
    });
    if (!ctx.compact) {
      const text = `Fib ${zone.confluenceCount}x · ${zone.ratios.slice(0, 2).join("/")}`;
      placeLabel(ctx, rightEdge - 6, y, text, ctx.data.goldColor, "right");
    }
  }

  for (const pattern of hf.patterns) {
    const color =
      pattern.direction === "bullish" ? ctx.data.bullColor : ctx.data.bearColor;
    const toPx = (p: Readonly<{ barIndex: number; price: number }>) => ({
      x: ctx.xAxis.convertToPixel(p.barIndex),
      y: ctx.yAxis.convertToPixel(p.price),
    });
    const px = toPx(pattern.x);
    const pa = toPx(pattern.a);
    const pb = toPx(pattern.b);
    const pc = toPx(pattern.c);
    const pd = toPx(pattern.d);
    const pts = [px, pa, pb, pc, pd] as const;
    ctx.figures.push({
      attrs: { coordinates: [px, pa, pb] },
      ignoreEvent: true,
      styles: { color: withAlpha(color, 0.14), style: "fill" },
      type: "polygon",
    });
    ctx.figures.push({
      attrs: { coordinates: [pb, pc, pd] },
      ignoreEvent: true,
      styles: { color: withAlpha(color, 0.14), style: "fill" },
      type: "polygon",
    });
    ctx.figures.push({
      attrs: { coordinates: pts },
      ignoreEvent: true,
      styles: { color, size: 1.6, style: "solid" },
      type: "line",
    });
    const tags = ["X", "A", "B", "C", "D"] as const;
    tags.forEach((tag, idx) => {
      const pt = itemAt(pts, idx);
      const text = tag === "D" ? harmonicName(pattern) : tag;
      const isLow = (idx % 2 === 0) === (pattern.direction === "bullish");
      pushBarLabel(ctx, pt.x, pt.y, isLow ? "below" : "above", text, color);
    });
  }
};

const appendDivergenceFigures = (
  ctx: RenderCtx,
  div: NonNullable<StructureStudiesModel["multiOscDiv"]>
): void => {
  for (const sig of div.divergences.slice(-6)) {
    const x1 = ctx.xAxis.convertToPixel(sig.startIndex);
    const y1 = ctx.yAxis.convertToPixel(sig.startPrice);
    const x2 = ctx.xAxis.convertToPixel(sig.endIndex);
    const y2 = ctx.yAxis.convertToPixel(sig.endPrice);
    const color =
      sig.direction === "bullish" ? ctx.data.bullColor : ctx.data.bearColor;
    ctx.figures.push({
      attrs: {
        coordinates: [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ],
      },
      ignoreEvent: true,
      styles: {
        color,
        dashedValue: [4, 3],
        size: sig.tier === "strong" ? 2.2 : 1.5,
        style: sig.kind === "hidden" ? "dashed" : "solid",
      },
      type: "line",
    });
    const prefix = sig.kind === "hidden" ? "Hid" : "Div";
    const side = sig.direction === "bullish" ? "below" : "above";
    const text = `${prefix} ${sig.confirmations}/4`;
    pushBarLabel(ctx, x2, y2, side, text, color);
  }
};

const appendSummaryBadge = (ctx: RenderCtx): void => {
  const badges: string[] = [];
  if (ctx.data.selection.mtfStructure && ctx.data.model.mtfStructure !== null) {
    badges.push(formatMtfBadge(ctx.data.model.mtfStructure));
  }
  if (
    ctx.data.selection.wyckoff &&
    ctx.data.model.wyckoff !== null &&
    ctx.data.model.wyckoff.schematic !== "none"
  ) {
    badges.push(
      `Wyk ${ctx.data.model.wyckoff.schematic === "accumulation" ? "Acc" : "Dist"}·${ctx.data.model.wyckoff.phase}`
    );
  }
  if (badges.length === 0) return;

  // Same anchor as the Footprint and Bubbles badges: take the first free row.
  const badgeY =
    Math.max(legendClearancePx(ctx.compact, 2) + 8, 22) +
    ctx.data.badgeRow * BADGE_ROW_PX;
  placeLabel(
    ctx,
    ctx.bounding.width - 8,
    badgeY,
    badges.join(" · "),
    ctx.data.goldColor,
    "right"
  );
};

export const structureStudiesFigures = (
  extendData: unknown,
  bounding: OverlayBounding,
  xAxis: FootprintAxis | null | undefined,
  yAxis: FootprintAxis | null | undefined
): readonly StructureFigure[] => {
  if (
    !isOverlayData(extendData) ||
    xAxis === null ||
    xAxis === undefined ||
    yAxis === null ||
    yAxis === undefined ||
    !Number.isFinite(bounding.width) ||
    !Number.isFinite(bounding.height) ||
    bounding.width <= 0 ||
    bounding.height <= 0
  )
    return [];

  const ctx: RenderCtx = {
    bounding,
    compact: isCompactPlotWidth(bounding.width),
    data: extendData,
    figures: [],
    labels: [],
    xAxis,
    yAxis,
  };

  // Labels give way to those placed before them, so the summary goes first.
  appendSummaryBadge(ctx);
  if (extendData.selection.smcObFvg && extendData.model.smcObFvg !== null)
    appendSmcFigures(ctx, extendData.model.smcObFvg);
  if (extendData.selection.wyckoff && extendData.model.wyckoff !== null)
    appendWyckoffFigures(ctx, extendData.model.wyckoff);
  if (extendData.selection.harmonicFib && extendData.model.harmonicFib !== null)
    appendHarmonicFibFigures(ctx, extendData.model.harmonicFib);
  if (
    extendData.selection.liquiditySweep &&
    extendData.model.liquiditySweep !== null
  )
    appendLiquidityFigures(ctx, extendData.model.liquiditySweep);
  if (
    extendData.selection.mtfStructure &&
    extendData.model.mtfStructure !== null
  )
    appendMtfFigures(ctx, extendData.model.mtfStructure);
  if (extendData.selection.multiOscDiv && extendData.model.multiOscDiv !== null)
    appendDivergenceFigures(ctx, extendData.model.multiOscDiv);
  return ctx.figures.filter(hasFiniteFigureGeometry);
};
