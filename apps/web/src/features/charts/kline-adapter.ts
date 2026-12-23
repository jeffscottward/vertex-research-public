import {
  SCRIPT_BARS_MAX,
  SCRIPT_PLOTS_MAX,
  SCRIPT_SIGNALS_MAX,
  type ScriptPlot,
  type ScriptSignal,
} from "@darkfactory/scripting";
import { BUILTIN_PANE_IDS, formatBigNumber } from "./chart-indicators.ts";
import {
  candlePaneGap,
  chartFontFamily,
  chartLegendStyles,
  isCompactChartWidth,
  subPaneGap,
} from "./chart-legend-layout.ts";
import {
  barSpacing,
  EXPECTED_MOVE_GROUP_ID,
  EXPECTED_MOVE_OVERLAY,
  expectedMoveConeFigures,
  expectedMoveOverlayData,
  expectedMoveTargetIndex,
  sameExpectedMoveCone,
  validExpectedMoveCone,
  withAlpha,
} from "./expected-move-overlay.ts";
import {
  FOOTPRINT_GROUP_ID,
  FOOTPRINT_OVERLAY,
  FOOTPRINT_RIGHT_GUTTER_PX,
  footprintOverlayData,
  footprintOverlayFigures,
  sameFootprintOverlay,
  validFootprintOverlay,
} from "./footprint-overlay.ts";
import {
  GAMMA_LEVELS_GROUP_ID,
  GAMMA_LEVELS_OVERLAY,
  gammaLevelsFigures,
  gammaLevelsOverlayData,
  groupCoincidentGammaLevels,
  sameGammaLevelsOverlay,
  validGammaLevelsOverlay,
} from "./gamma-levels-overlay.ts";
import {
  ORDERFLOW_PROFILES_GROUP_ID,
  ORDERFLOW_PROFILES_OVERLAY,
  orderflowProfilesFigures,
  orderflowProfilesOverlayData,
  sameOrderflowProfilesOverlay,
  validOrderflowProfilesOverlay,
} from "./orderflow-profiles-overlay.ts";
import {
  STRUCTURE_STUDIES_GROUP_ID,
  STRUCTURE_STUDIES_OVERLAY,
  sameStructureStudiesOverlay,
  structureStudiesFigures,
  structureStudiesOverlayData,
  validStructureStudiesOverlay,
} from "./structure-studies-overlay.ts";
import type {
  CandleRendererFactory,
  ChartMarker,
  ChartPalette,
  ChartStudies,
  CrosshairDetail,
  DisplayCandle,
  ExpectedMoveCone,
  FootprintOverlayModel,
  GammaLevelsOverlay,
  OrderflowProfilesOverlay,
  ScriptLayer,
  SeriesPane,
  StructureStudiesOverlay,
  VolumeBubblesOverlay,
} from "./types.ts";
import {
  indicatorTemplate,
  isVertexStudyId,
  studyPaneId,
  VERTEX_STUDIES,
  VERTEX_STUDY_IDS,
  type VertexStudyId,
} from "./vertex-studies.ts";
import { NO_VOLUME_LABEL, volumeField } from "./volume.ts";
import {
  sameVolumeBubblesOverlay,
  VOLUME_BUBBLES_GROUP_ID,
  VOLUME_BUBBLES_OVERLAY,
  validVolumeBubblesOverlay,
  volumeBubblesFigures,
  volumeBubblesOverlayData,
} from "./volume-bubbles-overlay.ts";
import {
  type ChartType,
  type Drawing,
  type DrawingPoint,
  type DrawingTool,
  validDrawing,
} from "./workstation.ts";

const KLINECHARTS_VERSION = "9.8.12" as const;
// API source: https://unpkg.com/klinecharts@9.8.12/dist/index.d.ts
// Library remains Apache-2.0; preserve its bundled LICENSE/NOTICE on distribution.
// This adapter is independent source, not copied from another project's chart component.
const sameBar = (left: DisplayCandle, right: DisplayCandle): boolean => {
  return (
    left.id === right.id &&
    left.timestamp === right.timestamp &&
    left.open === right.open &&
    left.high === right.high &&
    left.low === right.low &&
    left.close === right.close &&
    left.volume === right.volume
  );
};

export const validDisplayCandles = (
  values: readonly DisplayCandle[]
): boolean => {
  if (
    values.length > 4096 ||
    new Set(values.map((bar) => bar.id)).size !== values.length
  )
    return false;
  return values.every((bar, index) => {
    return (
      typeof bar.id === "string" &&
      bar.id.length > 0 &&
      bar.id.length <= 160 &&
      Number.isSafeInteger(bar.timestamp) &&
      Math.abs(bar.timestamp) <= 8_640_000_000_000_000 &&
      [bar.open, bar.high, bar.low, bar.close, bar.volume ?? 0].every(
        (value) =>
          Number.isFinite(value) && value >= 0 && value <= 1_000_000_000_000
      ) &&
      bar.low <= bar.open &&
      bar.open <= bar.high &&
      bar.low <= bar.close &&
      bar.close <= bar.high &&
      (index === 0 || (values[index - 1]?.timestamp ?? 0) < bar.timestamp)
    );
  });
};

// Built-in KLineCharts 9.8.12 names: indicators "VOL", "MA", "EMA"; overlay "simpleAnnotation".
export const VOLUME_PANE_ID = "vx_volume_pane" as const;
export const MARKER_GROUP_ID = "vx_markers" as const;
export const STYLED_MARKER_OVERLAY = "vxStyledMarker" as const;
export const DRAWING_GROUP_ID = "vx_drawings" as const;
export const MEASURE_GROUP_ID = "vx_measure" as const;
export const RECTANGLE_OVERLAY = "vxRectangle" as const;
const DRAWING_OVERLAYS: Readonly<Record<DrawingTool, string>> = Object.freeze({
  channel: "parallelStraightLine",
  fib: "fibonacciLine",
  level: "horizontalStraightLine",
  ray: "rayLine",
  rectangle: RECTANGLE_OVERLAY,
  text: "simpleAnnotation",
  trend: "segment",
  vertical: "verticalStraightLine",
});
type Coordinate = Readonly<{ x: number; y: number }>;
export const rectangleFigures = (
  coordinates: readonly Coordinate[]
): Readonly<{
  type: "polygon";
  attrs: { coordinates: Coordinate[] };
  styles: { style: "stroke_fill" };
}>[] => {
  const [start, end] = coordinates;
  if (start === undefined || end === undefined) return [];
  return [
    {
      attrs: {
        coordinates: [
          start,
          { x: end.x, y: start.y },
          end,
          { x: start.x, y: end.y },
        ],
      },
      styles: { style: "stroke_fill" },
      type: "polygon",
    },
  ];
};
const toolForOverlay = (name: string): DrawingTool | undefined =>
  (Object.keys(DRAWING_OVERLAYS) as DrawingTool[]).find(
    (tool) => DRAWING_OVERLAYS[tool] === name
  );
type OverlayLike = Readonly<{
  id: string;
  name: string;
  points: readonly Readonly<{
    timestamp?: number;
    dataIndex?: number;
    value?: number;
  }>[];
  extendData: unknown;
}>;
/**
 * Bar time for a chart data index. Past the last bar (KLineCharts gives a dataIndex but
 * no timestamp there) it extends the last bar spacing; one bar uses one day.
 */
export const timestampAtIndex = (
  timestamps: readonly number[],
  index: number
): number | undefined => {
  if (!Number.isSafeInteger(index) || index < 0) return undefined;
  const known = timestamps[index];
  if (known !== undefined) return known;
  const last = timestamps.at(-1);
  if (last === undefined) return undefined;
  return last + (index - (timestamps.length - 1)) * barSpacing(timestamps);
};

/**
 * Overlay point for a stored drawing point. KLineCharts 9.8.12 snaps every timestamp to
 * the nearest bar, so a point after the last bar is passed as a data index without a time.
 */
export const overlayPoint = (
  point: DrawingPoint,
  timestamps: readonly number[]
): Readonly<{ timestamp?: number; dataIndex?: number; value: number }> => {
  const last = timestamps.at(-1);
  if (last === undefined || point.timestamp <= last) return { ...point };
  return {
    dataIndex:
      timestamps.length -
      1 +
      Math.round((point.timestamp - last) / barSpacing(timestamps)),
    value: point.value,
  };
};
export const drawingFromOverlay = (
  overlay: OverlayLike,
  timestamps: readonly number[] = []
): Drawing | undefined => {
  const tool = toolForOverlay(overlay.name);
  const drawing = {
    id: overlay.id,
    points: overlay.points.map((point) => ({
      timestamp:
        point.timestamp ??
        (point.dataIndex === undefined
          ? undefined
          : timestampAtIndex(timestamps, point.dataIndex)),
      value: point.value,
    })),
    text: typeof overlay.extendData === "string" ? overlay.extendData : "",
    tool,
  };
  return validDrawing(drawing) ? drawing : undefined;
};
const CANDLE_STYLE = Object.freeze({
  area: "Area",
  candles: "CandleSolid",
  footprint: "Ohlc",
  "heikin-ashi": "CandleSolid",
  hollow: "CandleUpStroke",
  ohlc: "Ohlc",
} as const satisfies Record<ChartType, string>);
const FOOTPRINT_MIN_BAR_SPACE = 48;
const CANDLE_PANE_ID = "candle_pane";
const MAX_STUDY_PERIODS = 4;
const MAX_CHART_MARKERS = 4096;

const validPeriods = (periods: readonly number[]): boolean => {
  return (
    periods.length <= MAX_STUDY_PERIODS &&
    periods.every(
      (period) => Number.isSafeInteger(period) && period >= 1 && period <= 500
    )
  );
};

const MARKER_TONES: Readonly<Record<string, true>> = {
  bearish: true,
  bullish: true,
  neutral: true,
};
const MARKER_POSITIONS: Readonly<Record<string, true>> = {
  above: true,
  below: true,
};
const MARKER_SHAPES: Readonly<Record<string, true>> = {
  arrow: true,
  diamond: true,
};

const validChartMarkers = (markers: readonly ChartMarker[]): boolean => {
  return (
    markers.length <= MAX_CHART_MARKERS &&
    markers.every((marker) => {
      return (
        typeof marker.id === "string" &&
        marker.id.length > 0 &&
        marker.id.length <= 160 &&
        Number.isSafeInteger(marker.timestamp) &&
        Math.abs(marker.timestamp) <= 8_640_000_000_000_000 &&
        Number.isFinite(marker.value) &&
        marker.value >= 0 &&
        marker.value <= 1_000_000_000_000 &&
        typeof marker.text === "string" &&
        marker.text.length > 0 &&
        marker.text.length <= 40 &&
        (marker.tone === undefined ||
          Object.hasOwn(MARKER_TONES, marker.tone)) &&
        (marker.position === undefined ||
          Object.hasOwn(MARKER_POSITIONS, marker.position)) &&
        (marker.shape === undefined ||
          Object.hasOwn(MARKER_SHAPES, marker.shape)) &&
        (marker.stackOrder === undefined ||
          (Number.isSafeInteger(marker.stackOrder) &&
            marker.stackOrder >= 0 &&
            marker.stackOrder <= 10))
      );
    })
  );
};

type StyledMarkerData = Readonly<{
  background: string;
  color: string;
  fontFamily: string;
  foreground: string;
  position: "above" | "below";
  shape: "arrow" | "diamond";
  stackOrder: number;
  text: string;
}>;

const isStyledMarkerData = (value: unknown): value is StyledMarkerData => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["background"] === "string" &&
    typeof candidate["color"] === "string" &&
    typeof candidate["fontFamily"] === "string" &&
    typeof candidate["foreground"] === "string" &&
    (candidate["position"] === "above" || candidate["position"] === "below") &&
    (candidate["shape"] === "arrow" || candidate["shape"] === "diamond") &&
    typeof candidate["stackOrder"] === "number" &&
    typeof candidate["text"] === "string"
  );
};

const styledMarkerData = (
  marker: ChartMarker,
  palette: ChartPalette
): StyledMarkerData => {
  const tone = marker.tone ?? "neutral";
  const shape = marker.shape ?? "arrow";
  const color =
    shape === "diamond"
      ? (palette.warning ?? palette.accent)
      : tone === "bullish"
        ? (palette.success ?? palette.rising)
        : tone === "bearish"
          ? (palette.destructive ?? palette.falling)
          : palette.accent;
  return {
    background: palette.background,
    color,
    fontFamily: chartFontFamily(palette),
    foreground: palette.foreground,
    position: marker.position ?? (tone === "bearish" ? "above" : "below"),
    shape,
    stackOrder: marker.stackOrder ?? 0,
    text: marker.text,
  };
};

// Overlay figures for styled chart markers (order-flow stacked imbalances & absorption):
// an arrow or diamond glyph plus a palette-aware label above or below the price anchor.
export const styledMarkerFigures = (
  coordinates: readonly Coordinate[],
  data: unknown
): readonly Readonly<{
  type: "polygon" | "text";
  attrs: Record<string, unknown>;
  styles: Record<string, unknown>;
  ignoreEvent: true;
}>[] => {
  const point = coordinates[0];
  if (point === undefined || !isStyledMarkerData(data)) return [];
  const direction = data.position === "above" ? -1 : 1;
  const anchorY = point.y + direction * (4 + data.stackOrder * 30);
  const glyphCoords =
    data.shape === "diamond"
      ? (() => {
          const centerY = anchorY + direction * 4;
          return [
            { x: point.x, y: centerY - 4 },
            { x: point.x + 4, y: centerY },
            { x: point.x, y: centerY + 4 },
            { x: point.x - 4, y: centerY },
          ];
        })()
      : [
          { x: point.x, y: anchorY },
          { x: point.x - 4, y: anchorY + direction * 6 },
          { x: point.x + 4, y: anchorY + direction * 6 },
        ];
  const labelY =
    data.shape === "diamond"
      ? anchorY + direction * 10
      : anchorY + direction * 8;
  return [
    {
      attrs: { coordinates: glyphCoords },
      ignoreEvent: true,
      styles: { color: data.color, style: "fill" },
      type: "polygon",
    },
    {
      attrs: {
        align: "center",
        baseline: direction < 0 ? "bottom" : "top",
        text: data.text,
        x: point.x,
        y: labelY,
      },
      ignoreEvent: true,
      styles: {
        backgroundColor: data.background,
        borderColor: data.color,
        borderRadius: 2,
        borderSize: 1,
        color: data.foreground,
        family: data.fontFamily,
        paddingBottom: 2,
        paddingLeft: 3,
        paddingRight: 3,
        paddingTop: 2,
        size: 11,
        style: "stroke_fill",
      },
      type: "text",
    },
  ];
};

// Script layers: one indicator instance per applied script. KLineCharts 9.8.12 keys
// indicators by template name within a pane (a second instance of one name is rejected as
// "Duplicate indicators"), so a fixed set of slot templates is registered once and each
// layer's calc, figures and short name are supplied per instance through IndicatorCreate.
export const SCRIPT_LAYERS_MAX = 8;
const SCRIPT_INDICATOR_PREFIX = "VX_SCRIPT" as const;
export const SCRIPT_SIGNAL_GROUP_ID = "vx_script_signals" as const;
export const SCRIPT_SIGNAL_OVERLAY = "vxScriptSignal" as const;
export const scriptIndicatorName = (slot: number): string =>
  `${SCRIPT_INDICATOR_PREFIX}_${slot}`;
export const scriptPaneId = (slot: number): string => `vx_script_${slot}_pane`;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const SCRIPT_PLOT_KINDS: Readonly<Record<ScriptPlot["kind"], true>> = {
  circles: true,
  histogram: true,
  hline: true,
  line: true,
};
const SCRIPT_SIGNAL_KINDS: Readonly<Record<ScriptSignal["kind"], true>> = {
  exit: true,
  long: true,
  shape: true,
  short: true,
};
const boundedText = (value: unknown, max: number): boolean =>
  typeof value === "string" && value.length <= max;
const validScriptPlot = (plot: ScriptPlot): boolean =>
  typeof plot === "object" &&
  plot !== null &&
  boundedText(plot.id, 64) &&
  // The engine does not cap plot titles; the figure shows only the first 40 characters.
  boundedText(plot.title, 500) &&
  Object.hasOwn(SCRIPT_PLOT_KINDS, plot.kind) &&
  boundedText(plot.color, 32) &&
  Array.isArray(plot.values) &&
  plot.values.length <= SCRIPT_BARS_MAX &&
  plot.values.every(
    (value) =>
      value === null || (typeof value === "number" && Number.isFinite(value))
  );
const validScriptSignal = (signal: ScriptSignal): boolean =>
  typeof signal === "object" &&
  signal !== null &&
  Number.isSafeInteger(signal.timestamp) &&
  Math.abs(signal.timestamp) <= 8_640_000_000_000_000 &&
  Number.isFinite(signal.value) &&
  boundedText(signal.text, 40) &&
  Object.hasOwn(SCRIPT_SIGNAL_KINDS, signal.kind) &&
  (signal.location === "abovebar" || signal.location === "belowbar");
// One layer the renderer can draw; a host drops the ones that fail (validScriptLayers is all-or-nothing).
export const validScriptLayer = (layer: ScriptLayer): boolean =>
  typeof layer === "object" &&
  layer !== null &&
  typeof layer.id === "string" &&
  layer.id.length > 0 &&
  layer.id.length <= 160 &&
  boundedText(layer.title, 80) &&
  typeof layer.overlay === "boolean" &&
  Array.isArray(layer.plots) &&
  layer.plots.length <= SCRIPT_PLOTS_MAX &&
  layer.plots.every(validScriptPlot) &&
  Array.isArray(layer.signals) &&
  layer.signals.length <= SCRIPT_SIGNALS_MAX &&
  layer.signals.every(validScriptSignal);
export const validScriptLayers = (layers: readonly ScriptLayer[]): boolean =>
  Array.isArray(layers) &&
  layers.length <= SCRIPT_LAYERS_MAX &&
  layers.every(validScriptLayer) &&
  new Set(layers.map((layer) => layer.id)).size === layers.length;
type ScriptRow = Record<string, number>;
// Figure keys are positional ("p0", "p1", ...), never script-chosen names.
const plotKey = (index: number): string => `p${index}`;
export type ScriptFigure = Readonly<{
  key: string;
  title: string;
  type: "line" | "bar" | "circle";
  baseValue?: number;
  styles: () => Readonly<Record<string, string | number | number[]>>;
}>;
// hline: dashed constant line; histogram: bars from zero; circles: one dot per bar.
export const scriptFigures = (
  plots: readonly ScriptPlot[],
  fallbackColor: string
): ScriptFigure[] =>
  plots.map((plot, index) => {
    const color = HEX_COLOR.test(plot.color) ? plot.color : fallbackColor;
    const key = plotKey(index);
    const title = `${plot.title.slice(0, 40) || `Plot ${index + 1}`}: `;
    if (plot.kind === "histogram")
      return {
        baseValue: 0,
        key,
        styles: () => ({ borderColor: color, color, style: "fill" }),
        title,
        type: "bar",
      };
    if (plot.kind === "circles")
      return {
        key,
        styles: () => ({ borderColor: color, color, style: "fill" }),
        title,
        type: "circle",
      };
    if (plot.kind === "hline")
      return {
        key,
        styles: () => ({ color, dashedValue: [4, 4], style: "dashed" }),
        title,
        type: "line",
      };
    return {
      key,
      styles: () => ({ color, style: "solid" }),
      title,
      type: "line",
    };
  });
// Rows by bar time. Values align by index with `timestamps`; na values are left out.
export const scriptRows = (
  plots: readonly ScriptPlot[],
  timestamps: readonly number[]
): ReadonlyMap<number, ScriptRow> => {
  const rows = new Map<number, ScriptRow>();
  timestamps.forEach((timestamp, index) => {
    const row: ScriptRow = {};
    plots.forEach((plot, plotIndex) => {
      const value = plot.values[index];
      if (typeof value === "number" && Number.isFinite(value))
        row[plotKey(plotIndex)] = value;
    });
    rows.set(timestamp, row);
  });
  return rows;
};
// The calc never throws into the renderer: a bar without a row is a gap.
export const scriptCalc =
  (rows: ReadonlyMap<number, ScriptRow>) =>
  (dataList: readonly Readonly<{ timestamp?: number }>[]): ScriptRow[] => {
    try {
      return dataList.map((bar) => ({
        ...(bar.timestamp === undefined ? undefined : rows.get(bar.timestamp)),
      }));
    } catch {
      return [];
    }
  };
// Series pane: one page-supplied signed histogram in one reserved pane. Its template is
// separate from the script slots, so user scripts keep their slots and panes.
export const SERIES_INDICATOR_NAME = "VX_SERIES" as const;
export const SERIES_PANE_ID = "vx_series_pane" as const;
const SERIES_POINTS_MAX = 4096;
const SERIES_FIGURE_KEY = "value";
const validSeriesPoints = (points: unknown): boolean =>
  Array.isArray(points) &&
  points.length <= SERIES_POINTS_MAX &&
  points.every((point: unknown, index) => {
    if (typeof point !== "object" || point === null) return false;
    const { timestamp, value } = point as Record<string, unknown>;
    const prior: unknown = points[index - 1];
    return (
      typeof timestamp === "number" &&
      Number.isSafeInteger(timestamp) &&
      Math.abs(timestamp) <= 8_640_000_000_000_000 &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      // The prior point passed this check, so its timestamp is a number.
      (index === 0 || (prior as { timestamp: number }).timestamp < timestamp)
    );
  });
export const validSeriesPane = (pane: unknown): pane is SeriesPane => {
  if (typeof pane !== "object" || pane === null) return false;
  const { title, precision, points } = pane as Record<string, unknown>;
  return (
    typeof title === "string" &&
    title.length >= 1 &&
    title.length <= 40 &&
    typeof precision === "number" &&
    Number.isSafeInteger(precision) &&
    precision >= 0 &&
    precision <= 8 &&
    validSeriesPoints(points)
  );
};
type SeriesStylesData = Readonly<{
  current: Readonly<{ indicatorData?: Readonly<Record<string, number>> }>;
}>;
// One bar figure from zero. KLineCharts 9.8.12 passes the calc row of the current bar to the
// styles callback (its MACD colors bars the same way); zero counts as rising.
export const seriesFigures = (
  palette: ChartPalette
): readonly [
  Readonly<{
    key: string;
    title: string;
    type: "bar";
    baseValue: 0;
    styles: (data: SeriesStylesData) => Readonly<Record<string, string>>;
  }>,
] => [
  {
    baseValue: 0,
    key: SERIES_FIGURE_KEY,
    styles: (data) => {
      const value = data.current.indicatorData?.[SERIES_FIGURE_KEY] ?? 0;
      const color =
        value < 0
          ? (palette.orange ?? palette.falling)
          : (palette.info ?? palette.rising);
      return { borderColor: color, color, style: "fill" };
    },
    // An empty title: the legend shows the pane title (short name) and the value.
    title: "",
    type: "bar",
  },
];
type SignalMark = Readonly<{
  text: string;
  location: "abovebar" | "belowbar";
  color: string;
  fontFamily: string;
  foreground: string;
  background: string;
}>;
const isSignalMark = (value: unknown): value is SignalMark => {
  if (typeof value !== "object" || value === null) return false;
  const { text, location, color, fontFamily, foreground, background } =
    value as Record<string, unknown>;
  return (
    typeof text === "string" &&
    (location === "abovebar" || location === "belowbar") &&
    typeof color === "string" &&
    typeof fontFamily === "string" &&
    typeof foreground === "string" &&
    typeof background === "string"
  );
};
const SIGNAL_LABELS: Readonly<Record<ScriptSignal["kind"], string>> = {
  exit: "Exit",
  long: "Long",
  shape: "Signal",
  short: "Short",
};
// Text plus an arrow: the shape and the label carry the meaning, not colour alone.
export const signalMark = (
  signal: ScriptSignal,
  palette: ChartPalette
): SignalMark => {
  const above = signal.location === "abovebar";
  const text = signal.text.slice(0, 24) || SIGNAL_LABELS[signal.kind];
  return {
    background: palette.background,
    color:
      signal.kind === "long"
        ? palette.rising
        : signal.kind === "short"
          ? palette.falling
          : palette.accent,
    fontFamily: chartFontFamily(palette),
    foreground: palette.foreground,
    location: signal.location,
    text: `${above ? "\u25BC" : "\u25B2"} ${text}`,
  };
};
// Overlay figures for one signal: an arrow pointing at the price and a label beyond it.
export const scriptSignalFigures = (
  coordinates: readonly Coordinate[],
  data: unknown
): readonly Readonly<{
  type: "polygon" | "text";
  attrs: Record<string, unknown>;
  styles: Record<string, unknown>;
  ignoreEvent: true;
}>[] => {
  const point = coordinates[0];
  if (point === undefined || !isSignalMark(data)) return [];
  const direction = data.location === "abovebar" ? -1 : 1;
  const tip = point.y + direction * 4;
  const base = tip + direction * 6;
  return [
    {
      attrs: {
        coordinates: [
          { x: point.x, y: tip },
          { x: point.x - 4, y: base },
          { x: point.x + 4, y: base },
        ],
      },
      ignoreEvent: true,
      styles: { color: data.color, style: "fill" },
      type: "polygon",
    },
    {
      attrs: {
        align: "center",
        baseline: direction < 0 ? "bottom" : "top",
        text: data.text,
        x: point.x,
        y: base + direction * 2,
      },
      ignoreEvent: true,
      styles: {
        backgroundColor: data.background,
        borderColor: data.color,
        borderRadius: 2,
        borderSize: 1,
        color: data.foreground,
        family: data.fontFamily,
        paddingBottom: 2,
        paddingLeft: 3,
        paddingRight: 3,
        paddingTop: 2,
        size: 11,
        style: "stroke_fill",
      },
      type: "text",
    },
  ];
};

export const createKLineRenderer: CandleRendererFactory = async (
  element,
  options
) => {
  if (typeof window === "undefined" || typeof document === "undefined")
    throw new Error("KLineCharts requires a browser mount");
  if (options.signal.aborted) throw new Error("Chart mount was cancelled");
  const library = await import("klinecharts");
  if (options.signal.aborted) throw new Error("Chart mount was cancelled");
  if (library.version() !== KLINECHARTS_VERSION)
    throw new Error("Unexpected KLineCharts version");
  if (
    ![options.pricePrecision, options.volumePrecision].every(
      (value) => Number.isSafeInteger(value) && value >= 0 && value <= 12
    )
  )
    throw new RangeError("Display precision must be bounded");
  // Idempotent: re-registering a name replaces the same template.
  library.registerOverlay({
    createPointFigures: ({ coordinates }) => rectangleFigures(coordinates),
    name: RECTANGLE_OVERLAY,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    totalStep: 3,
  });
  library.registerOverlay({
    createPointFigures: ({ coordinates, overlay }) => [
      ...styledMarkerFigures(coordinates, overlay.extendData),
    ],
    name: STYLED_MARKER_OVERLAY,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    totalStep: 2,
  });
  library.registerOverlay({
    createPointFigures: ({ bounding, coordinates, overlay }) => [
      ...expectedMoveConeFigures(coordinates, overlay.extendData, bounding),
    ],
    name: EXPECTED_MOVE_OVERLAY,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    totalStep: 6,
  });
  library.registerOverlay({
    createPointFigures: ({ bounding, coordinates, overlay }) => [
      ...gammaLevelsFigures(coordinates, overlay.extendData, bounding),
    ],
    name: GAMMA_LEVELS_OVERLAY,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    totalStep: 2,
  });
  library.registerOverlay({
    createPointFigures: ({ bounding, coordinates, overlay }) => [
      ...orderflowProfilesFigures(coordinates, overlay.extendData, bounding),
    ],
    name: ORDERFLOW_PROFILES_OVERLAY,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    totalStep: 2,
  });
  let candlePaneBounds: Readonly<{ width: number; height: number }> | null =
    null;
  library.registerOverlay({
    createPointFigures: ({ barSpace, bounding, overlay, xAxis, yAxis }) => {
      if (bounding.width > 0 && bounding.height > 0) {
        candlePaneBounds = { height: bounding.height, width: bounding.width };
      }
      return [
        ...footprintOverlayFigures(
          overlay.extendData,
          bounding,
          barSpace,
          xAxis,
          yAxis
        ),
      ];
    },
    name: FOOTPRINT_OVERLAY,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    totalStep: 2,
    zLevel: -2,
  });
  library.registerOverlay({
    createPointFigures: ({ bounding, overlay, xAxis, yAxis }) => {
      if (bounding.width > 0 && bounding.height > 0) {
        candlePaneBounds = { height: bounding.height, width: bounding.width };
      }
      return [
        ...volumeBubblesFigures(overlay.extendData, bounding, xAxis, yAxis),
      ];
    },
    name: VOLUME_BUBBLES_OVERLAY,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    totalStep: 2,
    zLevel: -1,
  });
  library.registerOverlay({
    createPointFigures: ({ bounding, overlay, xAxis, yAxis }) => [
      ...structureStudiesFigures(overlay.extendData, bounding, xAxis, yAxis),
    ],
    name: STRUCTURE_STUDIES_OVERLAY,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    totalStep: 2,
    zLevel: -1,
  });
  for (const id of VERTEX_STUDY_IDS)
    library.registerIndicator(
      indicatorTemplate(VERTEX_STUDIES[id], options.pricePrecision)
    );
  const palette = options.palette;
  let compact = isCompactChartWidth(element.clientWidth);
  const initialLegend = chartLegendStyles(palette, compact, NO_VOLUME_LABEL);
  const chart = library.init(element, {
    // Volume axis and tooltip as 1.2K / 3.4M / 5.6B.
    customApi: { formatBigNumber },
    locale: "en-US",
    styles: {
      candle: {
        bar: {
          downBorderColor: palette.falling,
          downColor: palette.falling,
          downWickColor: palette.falling,
          noChangeBorderColor: palette.foreground,
          noChangeColor: palette.foreground,
          noChangeWickColor: palette.foreground,
          upBorderColor: palette.rising,
          upColor: palette.rising,
          upWickColor: palette.rising,
        },
        priceMark: { show: false },
        // Only volume can be missing from a bar (forex, non-USD stocks).
        tooltip: {
          ...initialLegend.candleTooltip,
          custom: [...initialLegend.candleTooltip.custom],
        },
        type: library.CandleType.CandleUpStroke,
      },
      crosshair: {
        horizontal: { text: { family: initialLegend.fontFamily } },
        vertical: { text: { family: initialLegend.fontFamily } },
      },
      grid: {
        horizontal: { color: palette.grid },
        vertical: { color: palette.grid },
      },
      indicator: {
        tooltip: initialLegend.indicatorTooltip,
      },
      xAxis: {
        tickText: {
          color: palette.foreground,
          family: initialLegend.fontFamily,
        },
      },
      yAxis: {
        tickText: {
          color: palette.foreground,
          family: initialLegend.fontFamily,
        },
      },
    },
    timezone: "UTC",
  });
  if (!chart) throw new Error("KLineCharts did not create a chart");
  const defaultOffsetRight =
    typeof chart.getOffsetRightDistance === "function"
      ? chart.getOffsetRightDistance()
      : 50;
  let disposed = false;
  let previous: readonly DisplayCandle[] = [];
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    options.signal.removeEventListener("abort", dispose);
    library.dispose(chart);
    previous = [];
  };
  options.signal.addEventListener("abort", dispose, { once: true });
  try {
    chart.setPriceVolumePrecision(
      options.pricePrecision,
      options.volumePrecision
    );
    if (typeof chart.setPaneOptions === "function")
      chart.setPaneOptions({
        gap: candlePaneGap(compact, 0),
        id: CANDLE_PANE_ID,
      });
    const interaction = chart.getDom();
    if (interaction) {
      // 9.8.12 creates a positive tabindex and inline outline:none. Keep its
      // documented Shift+zoom/scroll keys while restoring normal focus order.
      interaction.tabIndex = 0;
      interaction.style.removeProperty("outline");
      interaction.setAttribute("role", "group");
      interaction.setAttribute(
        "aria-label",
        "Candlestick interaction. Shift plus Equal or Minus zooms. Shift plus Left or Right scrolls. Exact values are in the following table."
      );
    }
  } catch (error) {
    dispose();
    throw error;
  }
  // Current drawings and lock flag, kept so points after the last bar can be placed again when bars change.
  let drawn: Readonly<{
    drawings: readonly Drawing[];
    locked: boolean;
    onChange: (drawing: Drawing) => void;
  }> | null = null;
  // Places the drawings again when one of them has a point after `time`.
  const redrawAfter = (time: number) => {
    if (
      drawn?.drawings.some((drawing) =>
        drawing.points.some((point) => point.timestamp > time)
      )
    )
      setDrawings(drawn.drawings, drawn.onChange, { locked: drawn.locked });
  };
  // Keeps the shown bars. Drawing points after the last bar are data indexes counted from
  // the first bar, so they are placed again when the bar count or the last bar changes.
  let activeCone: ExpectedMoveCone | null = null;
  let activeConeSpan: number | null = null;
  let activeFootprint: FootprintOverlayModel | null = null;
  let activeVolumeBubbles: VolumeBubblesOverlay | null = null;
  let activeStructureStudies: StructureStudiesOverlay | null = null;
  const syncOffsetRight = () => {
    if (typeof chart.setOffsetRightDistance !== "function") return;
    let targetOffset = defaultOffsetRight;
    if (activeFootprint !== null) {
      targetOffset = Math.max(targetOffset, FOOTPRINT_RIGHT_GUTTER_PX);
    }
    if (activeConeSpan !== null) {
      const barSpace =
        typeof chart.getBarSpace === "function" ? chart.getBarSpace() : 8;
      const maxOffsetRight =
        element.clientWidth > 0
          ? Math.max(260, Math.min(480, Math.floor(element.clientWidth * 0.45)))
          : 260;
      targetOffset = Math.max(
        targetOffset,
        Math.min(maxOffsetRight, (activeConeSpan + 6) * barSpace)
      );
    }
    chart.setOffsetRightDistance(targetOffset);
  };
  const syncExpectedMoveOffset = (nextSpan: number | null) => {
    activeConeSpan = nextSpan;
    syncOffsetRight();
  };
  const applyExpectedMove = (
    cone: ExpectedMoveCone | null,
    updateOffset: boolean
  ) => {
    chart.removeOverlay({ groupId: EXPECTED_MOVE_GROUP_ID });
    const times = previous.map((bar) => bar.timestamp);
    const target =
      cone === null
        ? null
        : expectedMoveTargetIndex(times, cone.expiryCloseMs, barSpacing(times));
    const nextSpan = target?.span ?? null;
    if (updateOffset || nextSpan !== activeConeSpan)
      syncExpectedMoveOffset(nextSpan);
    if (cone === null || target === null) return;
    chart.createOverlay({
      extendData: expectedMoveOverlayData(
        cone,
        palette,
        options.pricePrecision
      ),
      groupId: EXPECTED_MOVE_GROUP_ID,
      lock: true,
      name: EXPECTED_MOVE_OVERLAY,
      points: [
        { dataIndex: target.anchorIndex, value: cone.spot },
        { dataIndex: target.targetIndex, value: cone.upperBand },
        { dataIndex: target.targetIndex, value: cone.lowerBand },
        {
          dataIndex: target.targetIndex,
          value: cone.straddleUpper ?? cone.upperBand,
        },
        {
          dataIndex: target.targetIndex,
          value: cone.straddleLower ?? cone.lowerBand,
        },
      ],
    });
  };
  let activeGammaLevels: GammaLevelsOverlay | null = null;
  const applyGammaLevels = (levels: GammaLevelsOverlay | null) => {
    chart.removeOverlay({ groupId: GAMMA_LEVELS_GROUP_ID });
    if (levels === null || previous.length === 0) return;
    const groups = groupCoincidentGammaLevels(levels, options.pricePrecision);
    const anchorIndex = previous.length - 1;
    chart.createOverlay({
      extendData: gammaLevelsOverlayData(
        levels,
        palette,
        options.pricePrecision
      ),
      groupId: GAMMA_LEVELS_GROUP_ID,
      lock: true,
      name: GAMMA_LEVELS_OVERLAY,
      points: groups.map((group) => ({
        dataIndex: anchorIndex,
        value: group.price,
      })),
    });
  };
  let activeOrderflowProfiles: OrderflowProfilesOverlay | null = null;
  const applyOrderflowProfiles = (overlay: OrderflowProfilesOverlay | null) => {
    chart.removeOverlay({ groupId: ORDERFLOW_PROFILES_GROUP_ID });
    if (overlay === null || previous.length === 0) return;
    const anchorIndex = previous.length - 1;
    chart.createOverlay({
      extendData: orderflowProfilesOverlayData(
        overlay,
        palette,
        options.pricePrecision
      ),
      groupId: ORDERFLOW_PROFILES_GROUP_ID,
      lock: true,
      name: ORDERFLOW_PROFILES_OVERLAY,
      points: overlay.model.bins.map((bin) => ({
        dataIndex: anchorIndex,
        value: bin.price,
      })),
    });
  };
  const applyFootprint = (model: FootprintOverlayModel | null) => {
    chart.removeOverlay({ groupId: FOOTPRINT_GROUP_ID });
    syncOffsetRight();
    const last = previous.at(-1);
    if (model === null || last === undefined) return;
    chart.createOverlay({
      extendData: footprintOverlayData(model, palette, options.pricePrecision),
      groupId: FOOTPRINT_GROUP_ID,
      lock: true,
      name: FOOTPRINT_OVERLAY,
      points: [{ dataIndex: previous.length - 1, value: last.close }],
    });
  };
  const applyVolumeBubbles = (overlay: VolumeBubblesOverlay | null) => {
    chart.removeOverlay({ groupId: VOLUME_BUBBLES_GROUP_ID });
    const last = previous.at(-1);
    if (overlay === null || last === undefined) return;
    chart.createOverlay({
      extendData: volumeBubblesOverlayData(overlay, palette),
      groupId: VOLUME_BUBBLES_GROUP_ID,
      lock: true,
      name: VOLUME_BUBBLES_OVERLAY,
      points: [{ dataIndex: previous.length - 1, value: last.close }],
    });
  };
  const applyStructureStudies = (overlay: StructureStudiesOverlay | null) => {
    chart.removeOverlay({ groupId: STRUCTURE_STUDIES_GROUP_ID });
    const last = previous.at(-1);
    if (overlay === null || last === undefined) return;
    chart.createOverlay({
      extendData: structureStudiesOverlayData(
        overlay,
        palette,
        options.pricePrecision
      ),
      groupId: STRUCTURE_STUDIES_GROUP_ID,
      lock: true,
      name: STRUCTURE_STUDIES_OVERLAY,
      points: [{ dataIndex: previous.length - 1, value: last.close }],
    });
  };
  const remember = (
    values: readonly DisplayCandle[],
    newLast: number,
    reapplied: boolean
  ) => {
    const oldLast = previous.at(-1)?.timestamp ?? Number.NEGATIVE_INFINITY;
    const oldCount = previous.length;
    previous = values.map((bar) => Object.freeze({ ...bar }));
    if (reapplied || newLast !== oldLast || values.length !== oldCount) {
      redrawAfter(Math.min(oldLast, newLast));
      if (activeCone !== null) applyExpectedMove(activeCone, false);
      if (activeGammaLevels !== null) applyGammaLevels(activeGammaLevels);
      if (activeOrderflowProfiles !== null)
        applyOrderflowProfiles(activeOrderflowProfiles);
      if (activeFootprint !== null) applyFootprint(activeFootprint);
      if (activeVolumeBubbles !== null) applyVolumeBubbles(activeVolumeBubbles);
      if (activeStructureStudies !== null)
        applyStructureStudies(activeStructureStudies);
    }
  };
  const replace = (values: readonly DisplayCandle[]) => {
    if (disposed) return;
    if (!validDisplayCandles(values))
      throw new TypeError("Invalid display coordinates");
    const sameAt = (bar: DisplayCandle, index: number) => {
      const other = values[index];
      return other !== undefined && sameBar(bar, other);
    };
    if (previous.length === values.length && previous.every(sameAt)) return;
    const last = values.at(-1);
    if (last === undefined) {
      chart.clearData();
      previous = [];
      applyExpectedMove(null, false);
      applyGammaLevels(null);
      applyOrderflowProfiles(null);
      applyFootprint(null);
      applyVolumeBubbles(null);
      applyStructureStudies(null);
      return;
    }
    const samePrefix =
      values.length === previous.length
        ? previous.slice(0, -1).every(sameAt)
        : values.length === previous.length + 1 && previous.every(sameAt);
    const previousLast = previous.at(-1);
    const tailCompatible =
      previousLast !== undefined &&
      (values.length === previous.length
        ? last.timestamp === previousLast.timestamp
        : last.timestamp > previousLast.timestamp);
    const tailUpdate = samePrefix && tailCompatible;
    if (tailUpdate) {
      chart.updateData({
        close: last.close,
        high: last.high,
        low: last.low,
        open: last.open,
        timestamp: last.timestamp,
        ...volumeField(last.volume),
      });
    } else {
      chart.applyNewData(
        values.map((bar) => ({
          close: bar.close,
          high: bar.high,
          low: bar.low,
          open: bar.open,
          timestamp: bar.timestamp,
          ...volumeField(bar.volume),
        })),
        false
      );
    }
    remember(values, last.timestamp, !tailUpdate);
  };
  let volumeShown = false;
  let smaKey = "";
  let emaKey = "";
  const setAverage = (
    name: "MA" | "EMA",
    periods: readonly number[],
    current: string
  ): string => {
    const next = periods.join(",");
    if (next === current) return current;
    if (current !== "") chart.removeIndicator(CANDLE_PANE_ID, name);
    if (periods.length > 0)
      chart.createIndicator({ calcParams: [...periods], name }, true, {
        id: CANDLE_PANE_ID,
      });
    return next;
  };
  const studyCreateSpec = (id: VertexStudyId) => {
    const study = VERTEX_STUDIES[id];
    const lines = study.lineStyles?.(palette).map((entry) => ({
      color: entry.color,
      dashedValue: [...entry.dashedValue],
      size: entry.size,
      smooth: false,
      style:
        entry.style === "dashed"
          ? library.LineType.Dashed
          : library.LineType.Solid,
    }));
    return lines
      ? { name: study.name, shortName: study.shortName, styles: { lines } }
      : { name: study.name, shortName: study.shortName };
  };
  const shownExtra = new Set<VertexStudyId>();
  const setExtra = (wanted: readonly VertexStudyId[]) => {
    for (const id of VERTEX_STUDY_IDS) {
      const study = VERTEX_STUDIES[id];
      const onCandles = study.placement === "candle";
      const paneId = onCandles ? CANDLE_PANE_ID : studyPaneId(id);
      if (wanted.includes(id) && !shownExtra.has(id)) {
        chart.createIndicator(
          studyCreateSpec(id),
          onCandles,
          onCandles ? { id: paneId } : { height: 96, id: paneId }
        );
        shownExtra.add(id);
      } else if (!wanted.includes(id) && shownExtra.has(id)) {
        chart.removeIndicator(paneId, study.name);
        shownExtra.delete(id);
      }
    }
  };
  const shownPanes = new Set<string>();
  const setPanes = (wanted: readonly string[]) => {
    for (const id of BUILTIN_PANE_IDS) {
      const paneId = `vx_${id.toLowerCase()}_builtin_pane`;
      if (wanted.includes(id) && !shownPanes.has(id)) {
        chart.createIndicator({ name: id }, false, { height: 96, id: paneId });
        shownPanes.add(id);
      } else if (!wanted.includes(id) && shownPanes.has(id)) {
        chart.removeIndicator(paneId, id);
        shownPanes.delete(id);
      }
    }
  };
  const setStudies = (studies: ChartStudies) => {
    const extra = studies.extra ?? [];
    const panes: readonly string[] = studies.panes ?? [];
    if (!(validPeriods(studies.sma) && validPeriods(studies.ema)))
      throw new RangeError(
        "Study periods must be 1 to 500, at most four per study"
      );
    if (!extra.every(isVertexStudyId))
      throw new RangeError("Unknown Vertex study");
    if (
      !panes.every((id) => (BUILTIN_PANE_IDS as readonly string[]).includes(id))
    )
      throw new RangeError("Unknown built-in study");
    if (disposed) return;
    if (studies.volume !== volumeShown) {
      if (studies.volume) {
        chart.createIndicator(
          { calcParams: [], name: "VOL", shortName: "Volume" },
          false,
          { height: 96, id: VOLUME_PANE_ID }
        );
      } else chart.removeIndicator(VOLUME_PANE_ID, "VOL");
      volumeShown = studies.volume;
    }
    smaKey = setAverage("MA", studies.sma, smaKey);
    emaKey = setAverage("EMA", studies.ema, emaKey);
    setExtra(extra);
    setPanes(panes);
    syncPaneGaps();
    return;
  };
  let markerKey = "[]";
  const setMarkers = (markers: readonly ChartMarker[]) => {
    if (!validChartMarkers(markers))
      throw new TypeError("Invalid chart markers");
    if (disposed) return;
    const next = JSON.stringify(
      markers.map((marker) => [
        marker.timestamp,
        marker.value,
        marker.text,
        marker.tone ?? null,
        marker.position ?? null,
        marker.shape ?? null,
        marker.stackOrder ?? 0,
      ])
    );
    if (next === markerKey) return;
    chart.removeOverlay({ groupId: MARKER_GROUP_ID });
    if (markers.length > 0) {
      chart.createOverlay(
        markers.map((marker) =>
          marker.tone === undefined
            ? {
                extendData: marker.text,
                groupId: MARKER_GROUP_ID,
                lock: true,
                name: "simpleAnnotation",
                points: [{ timestamp: marker.timestamp, value: marker.value }],
              }
            : {
                extendData: styledMarkerData(marker, palette),
                groupId: MARKER_GROUP_ID,
                lock: true,
                name: STYLED_MARKER_OVERLAY,
                points: [{ timestamp: marker.timestamp, value: marker.value }],
              }
        )
      );
    }
    markerKey = next;
    return;
  };
  // Pane shown per slot ("candle_pane" or the slot's own pane); an index past the end is empty.
  let scriptSlots: readonly string[] = [];
  let scriptTemplates = false;
  let signalKey = "[]";
  const registerScriptTemplates = () => {
    for (let slot = 0; slot < SCRIPT_LAYERS_MAX; slot += 1)
      library.registerIndicator({
        calc: (dataList) => dataList.map(() => ({})),
        calcParams: [],
        figures: [],
        name: scriptIndicatorName(slot),
        precision: options.pricePrecision,
        shortName: "Script",
        shouldOhlc: false,
      });
    library.registerOverlay({
      createPointFigures: ({ coordinates, overlay }) => [
        ...scriptSignalFigures(coordinates, overlay.extendData),
      ],
      name: SCRIPT_SIGNAL_OVERLAY,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      totalStep: 2,
    });
    scriptTemplates = true;
  };
  const setScriptSignals = (layers: readonly ScriptLayer[]) => {
    const signals = layers.flatMap((layer) => layer.signals);
    const next = JSON.stringify(
      signals.map((signal) => [
        signal.timestamp,
        signal.value,
        signal.text,
        signal.kind,
        signal.location,
      ])
    );
    if (next === signalKey) return;
    chart.removeOverlay({ groupId: SCRIPT_SIGNAL_GROUP_ID });
    if (signals.length > 0)
      chart.createOverlay(
        signals.map((signal) => ({
          extendData: signalMark(signal, palette),
          groupId: SCRIPT_SIGNAL_GROUP_ID,
          lock: true,
          name: SCRIPT_SIGNAL_OVERLAY,
          points: [{ timestamp: signal.timestamp, value: signal.value }],
        }))
      );
    signalKey = next;
  };
  const setScriptPlots = (layers: readonly ScriptLayer[]) => {
    if (!validScriptLayers(layers))
      throw new TypeError("Invalid script layers");
    if (disposed) return;
    // Nothing shown and nothing asked for: no templates are registered.
    if (layers.length === 0 && scriptSlots.length === 0) return;
    if (!scriptTemplates) registerScriptTemplates();
    const times = previous.map((bar) => bar.timestamp);
    const panes = layers.map((layer, slot) =>
      layer.overlay ? CANDLE_PANE_ID : scriptPaneId(slot)
    );
    // A slot that moves pane, or is no longer used, is removed (its own pane goes with it).
    scriptSlots.forEach((paneId, slot) => {
      if (panes[slot] !== paneId)
        chart.removeIndicator(paneId, scriptIndicatorName(slot));
    });
    layers.forEach((layer, slot) => {
      const paneId = layer.overlay ? CANDLE_PANE_ID : scriptPaneId(slot);
      const indicator = {
        calc: scriptCalc(scriptRows(layer.plots, times)),
        figures: scriptFigures(layer.plots, palette.accent),
        name: scriptIndicatorName(slot),
        precision: options.pricePrecision,
        shortName: layer.title,
      };
      // Same slot, same pane: recalculated in place so the pane keeps its height.
      if (scriptSlots[slot] === paneId)
        chart.overrideIndicator(indicator, paneId);
      else
        chart.createIndicator(
          indicator,
          layer.overlay,
          layer.overlay ? { id: paneId } : { height: 96, id: paneId }
        );
    });
    scriptSlots = panes;
    setScriptSignals(layers);
    syncPaneGaps();
    return;
  };
  let seriesTemplate = false;
  let seriesShown = false;
  const setSeriesPane = (pane: SeriesPane | null) => {
    if (pane !== null && !validSeriesPane(pane))
      throw new TypeError("Invalid series pane");
    if (disposed) return;
    if (pane === null) {
      if (seriesShown)
        chart.removeIndicator(SERIES_PANE_ID, SERIES_INDICATOR_NAME);
      seriesShown = false;
      return;
    }
    if (!seriesTemplate) {
      library.registerIndicator({
        calc: (dataList) => dataList.map(() => ({})),
        calcParams: [],
        figures: [],
        name: SERIES_INDICATOR_NAME,
        precision: 0,
        shortName: "Series",
        shouldOhlc: false,
      });
      seriesTemplate = true;
    }
    const indicator = {
      calc: scriptCalc(
        new Map(
          pane.points.map((point) => [
            point.timestamp,
            { [SERIES_FIGURE_KEY]: point.value },
          ])
        )
      ),
      figures: [...seriesFigures(palette)],
      name: SERIES_INDICATOR_NAME,
      precision: pane.precision,
      shortName: pane.title,
    };
    // Recalculated in place so the pane keeps its height and position.
    if (seriesShown) chart.overrideIndicator(indicator, SERIES_PANE_ID);
    else
      chart.createIndicator(indicator, false, {
        height: 96,
        id: SERIES_PANE_ID,
      });
    seriesShown = true;
    syncPaneGaps();
    return;
  };
  const overlayEvents = (
    onChange: (drawing: Drawing) => void,
    locked = false
  ) => {
    const emit = (event: { overlay: OverlayLike }): boolean => {
      const drawing = drawingFromOverlay(
        event.overlay,
        previous.map((bar) => bar.timestamp)
      );
      if (drawing !== undefined) onChange(drawing);
      // A drawing that cannot be stored must not stay on the chart as if it were saved:
      // a saved one goes back to its stored place, a new one is removed.
      else if (drawn?.drawings.some((saved) => saved.id === event.overlay.id))
        setDrawings(drawn.drawings, drawn.onChange, { locked: drawn.locked });
      else chart.removeOverlay({ id: event.overlay.id });
      return false;
    };
    // Prevent KLineCharts' built-in right-click delete from desyncing React/localStorage.
    const preventRightClickDelete = () => true;
    return {
      onDrawEnd: emit,
      onPressedMoveEnd: locked ? () => false : emit,
      onRightClick: preventRightClickDelete,
    };
  };
  const setDrawings = (
    drawings: readonly Drawing[],
    onChange: (drawing: Drawing) => void,
    drawingOptions?: Readonly<{ locked?: boolean }>
  ) => {
    if (!drawings.every(validDrawing)) throw new TypeError("Invalid drawings");
    if (disposed) return;
    const locked = drawingOptions?.locked === true;
    drawn = { drawings, locked, onChange };
    chart.removeOverlay({ groupId: DRAWING_GROUP_ID });
    if (drawings.length === 0) return;
    const times = previous.map((bar) => bar.timestamp);
    chart.createOverlay(
      drawings.map((drawing) => ({
        extendData: drawing.text,
        groupId: DRAWING_GROUP_ID,
        id: drawing.id,
        lock: locked,
        name: DRAWING_OVERLAYS[drawing.tool],
        points: drawing.points.map((point) => overlayPoint(point, times)),
        ...overlayEvents(onChange, locked),
      }))
    );
    return;
  };
  const startDrawing = (
    tool: DrawingTool,
    text: string,
    onChange: (drawing: Drawing) => void
  ) => {
    if (disposed) return;
    chart.createOverlay({
      extendData: text.slice(0, 80),
      groupId: DRAWING_GROUP_ID,
      name: DRAWING_OVERLAYS[tool],
      ...overlayEvents(onChange, false),
    });
    return;
  };
  const clearMeasure = () => {
    if (disposed) return;
    chart.removeOverlay({ groupId: MEASURE_GROUP_ID });
    return;
  };
  const startMeasure = (
    onComplete: (start: DrawingPoint, end: DrawingPoint) => void
  ) => {
    if (disposed) return;
    chart.removeOverlay({ groupId: MEASURE_GROUP_ID });
    const emitMeasure = (event: { overlay: OverlayLike }): boolean => {
      const times = previous.map((bar) => bar.timestamp);
      const pts = event.overlay.points.map((point) => ({
        timestamp:
          point.timestamp ??
          (point.dataIndex === undefined
            ? undefined
            : timestampAtIndex(times, point.dataIndex)),
        value: point.value,
      }));
      const first = pts[0];
      const second = pts[1];
      if (
        first !== undefined &&
        second !== undefined &&
        typeof first.timestamp === "number" &&
        typeof first.value === "number" &&
        typeof second.timestamp === "number" &&
        typeof second.value === "number"
      ) {
        onComplete(
          { timestamp: first.timestamp, value: first.value },
          { timestamp: second.timestamp, value: second.value }
        );
      }
      return false;
    };
    chart.createOverlay({
      groupId: MEASURE_GROUP_ID,
      name: "segment",
      onDrawEnd: emitMeasure,
      onPressedMoveEnd: emitMeasure,
      onRightClick: () => true,
    });
    return;
  };
  const scrollToTimestamp = (timestamp: number) => {
    if (disposed) return;
    chart.scrollToTimestamp(timestamp, 0);
    return;
  };
  const scrollToLatest = () => {
    if (disposed) return;
    chart.scrollToRealTime(0);
    return;
  };
  const setExpectedMove = (cone: ExpectedMoveCone | null) => {
    if (cone !== null && !validExpectedMoveCone(cone))
      throw new TypeError("Invalid expected move cone");
    if (disposed || sameExpectedMoveCone(activeCone, cone)) return;
    activeCone = cone;
    applyExpectedMove(cone, true);
  };
  const setGammaLevels = (levels: GammaLevelsOverlay | null) => {
    if (levels !== null && !validGammaLevelsOverlay(levels))
      throw new TypeError("Invalid gamma levels overlay");
    if (disposed || sameGammaLevelsOverlay(activeGammaLevels, levels)) return;
    activeGammaLevels = levels;
    applyGammaLevels(levels);
  };
  const setOrderflowProfiles = (overlay: OrderflowProfilesOverlay | null) => {
    if (overlay !== null && !validOrderflowProfilesOverlay(overlay))
      throw new TypeError("Invalid orderflow profiles overlay");
    if (
      disposed ||
      sameOrderflowProfilesOverlay(activeOrderflowProfiles, overlay)
    )
      return;
    activeOrderflowProfiles = overlay;
    applyOrderflowProfiles(overlay);
  };
  const setFootprint = (model: FootprintOverlayModel | null) => {
    if (model !== null && !validFootprintOverlay(model))
      throw new TypeError("Invalid footprint overlay");
    if (disposed || sameFootprintOverlay(activeFootprint, model)) return;
    activeFootprint = model;
    applyFootprint(model);
  };
  const setVolumeBubbles = (overlay: VolumeBubblesOverlay | null) => {
    if (overlay !== null && !validVolumeBubblesOverlay(overlay))
      throw new TypeError("Invalid volume bubbles overlay");
    if (disposed || sameVolumeBubblesOverlay(activeVolumeBubbles, overlay))
      return;
    activeVolumeBubbles = overlay;
    applyVolumeBubbles(overlay);
  };
  const setStructureStudies = (overlay: StructureStudiesOverlay | null) => {
    if (overlay !== null && !validStructureStudiesOverlay(overlay))
      throw new TypeError("Invalid structure studies overlay");
    if (
      disposed ||
      sameStructureStudiesOverlay(activeStructureStudies, overlay)
    )
      return;
    activeStructureStudies = overlay;
    applyStructureStudies(overlay);
  };
  let savedBarSpaceBeforeFootprint: number | null = null;
  let currentChartType: ChartType = "candles";
  const setChartType = (type: ChartType) => {
    if (disposed) return;
    const isFootprint = type === "footprint";
    const transitionFootprint = isFootprint || currentChartType === "footprint";
    if (transitionFootprint) {
      const risingColor = isFootprint
        ? withAlpha(palette.rising, 0.25)
        : palette.rising;
      const fallingColor = isFootprint
        ? withAlpha(palette.falling, 0.25)
        : palette.falling;
      const neutralColor = isFootprint
        ? withAlpha(palette.foreground, 0.25)
        : palette.foreground;
      chart.setStyles({
        candle: {
          bar: {
            downBorderColor: fallingColor,
            downColor: fallingColor,
            downWickColor: fallingColor,
            noChangeBorderColor: neutralColor,
            noChangeColor: neutralColor,
            noChangeWickColor: neutralColor,
            upBorderColor: risingColor,
            upColor: risingColor,
            upWickColor: risingColor,
          },
          type: library.CandleType[CANDLE_STYLE[type]],
        },
      });
    } else {
      chart.setStyles({
        candle: { type: library.CandleType[CANDLE_STYLE[type]] },
      });
    }
    if (
      typeof chart.getBarSpace === "function" &&
      typeof chart.setBarSpace === "function"
    ) {
      if (isFootprint && currentChartType !== "footprint") {
        const currentSpace = chart.getBarSpace();
        savedBarSpaceBeforeFootprint = currentSpace;
        if (currentSpace < FOOTPRINT_MIN_BAR_SPACE) {
          chart.setBarSpace(FOOTPRINT_MIN_BAR_SPACE);
        }
      } else if (
        !isFootprint &&
        currentChartType === "footprint" &&
        savedBarSpaceBeforeFootprint !== null
      ) {
        chart.setBarSpace(savedBarSpaceBeforeFootprint);
        savedBarSpaceBeforeFootprint = null;
      }
    }
    currentChartType = type;
    return;
  };
  const onCrosshair = (listener: (timestamp: number | null) => void) => {
    if (disposed) return;
    chart.subscribeAction(library.ActionType.OnCrosshairChange, (data) => {
      const crosshair = data as
        | { kLineData?: { timestamp?: number } }
        | undefined;
      return listener(crosshair?.kLineData?.timestamp ?? null);
    });
    return;
  };
  const onCrosshairDetail = (
    listener: (detail: CrosshairDetail | null) => void
  ): (() => void) => {
    if (disposed) return () => undefined;
    const handler = (data: unknown) => {
      const crosshair = data as
        | {
            paneId?: string;
            x?: number;
            y?: number;
            dataIndex?: number;
            kLineData?: { timestamp?: number };
          }
        | undefined;
      if (
        crosshair?.paneId !== CANDLE_PANE_ID ||
        typeof crosshair.x !== "number" ||
        typeof crosshair.y !== "number" ||
        typeof crosshair.kLineData?.timestamp !== "number"
      ) {
        listener(null);
        return;
      }
      let price: number | null = null;
      if (typeof chart.convertFromPixel === "function") {
        const converted = chart.convertFromPixel(
          [{ x: crosshair.x, y: crosshair.y }],
          { paneId: CANDLE_PANE_ID }
        );
        const first = Array.isArray(converted) ? converted[0] : converted;
        if (typeof first?.value === "number" && Number.isFinite(first.value)) {
          price = first.value;
        }
      }
      listener({
        dataIndex:
          typeof crosshair.dataIndex === "number" ? crosshair.dataIndex : -1,
        paneHeight: candlePaneBounds?.height ?? element.clientHeight,
        paneWidth: candlePaneBounds?.width ?? element.clientWidth,
        price,
        timestamp: crosshair.kLineData.timestamp,
        x: crosshair.x,
        y: crosshair.y,
      });
    };
    chart.subscribeAction(library.ActionType.OnCrosshairChange, handler);
    return () => {
      if (!disposed && typeof chart.unsubscribeAction === "function") {
        chart.unsubscribeAction(library.ActionType.OnCrosshairChange, handler);
      }
    };
  };
  const projectPoint = (
    dataIndex: number,
    price: number
  ): Readonly<{ x: number; y: number }> | null => {
    if (disposed || typeof chart.convertToPixel !== "function") return null;
    const raw = chart.convertToPixel([{ dataIndex, value: price }], {
      paneId: CANDLE_PANE_ID,
    });
    const pt = Array.isArray(raw) ? raw[0] : raw;
    if (
      typeof pt?.x === "number" &&
      Number.isFinite(pt.x) &&
      typeof pt.y === "number" &&
      Number.isFinite(pt.y)
    ) {
      return { x: pt.x, y: pt.y };
    }
    return null;
  };
  const syncPaneGaps = () => {
    if (typeof chart.setPaneOptions !== "function") return;
    const extraIds = [...shownExtra];
    const overlayCount =
      Number(smaKey !== "") +
      Number(emaKey !== "") +
      extraIds.filter((id) => VERTEX_STUDIES[id].placement === "candle")
        .length +
      scriptSlots.filter((paneId) => paneId === CANDLE_PANE_ID).length;
    chart.setPaneOptions({
      gap: candlePaneGap(compact, overlayCount),
      id: CANDLE_PANE_ID,
    });
    const gap = subPaneGap(compact);
    const subPanes = [
      ...(volumeShown ? [VOLUME_PANE_ID] : []),
      ...extraIds
        .filter((id) => VERTEX_STUDIES[id].placement === "pane")
        .map(studyPaneId),
      ...[...shownPanes].map((id) => `vx_${id.toLowerCase()}_builtin_pane`),
      ...scriptSlots.filter((paneId) => paneId !== CANDLE_PANE_ID),
      ...(seriesShown ? [SERIES_PANE_ID] : []),
    ];
    for (const id of subPanes) chart.setPaneOptions({ gap, id });
  };
  const snapshot = (): string =>
    disposed ? "" : chart.getConvertPictureUrl(true, "png", palette.background);
  return {
    clearMeasure,
    dispose,
    onCrosshair,
    onCrosshairDetail,
    projectPoint,
    replace,
    resize: () => {
      if (disposed) return;
      const nextCompact = isCompactChartWidth(element.clientWidth);
      if (nextCompact !== compact) {
        compact = nextCompact;
        const nextLegend = chartLegendStyles(palette, compact, NO_VOLUME_LABEL);
        chart.setStyles({
          candle: {
            tooltip: {
              ...nextLegend.candleTooltip,
              custom: [...nextLegend.candleTooltip.custom],
            },
          },
          indicator: { tooltip: nextLegend.indicatorTooltip },
        });
        syncPaneGaps();
      }
      return chart.resize();
    },
    scrollToLatest,
    scrollToTimestamp,
    setChartType,
    setDrawings,
    setExpectedMove,
    setFootprint,
    setGammaLevels,
    setMarkers,
    setOrderflowProfiles,
    setScriptPlots,
    setSeriesPane,
    setStructureStudies,
    setStudies,
    setVolumeBubbles,
    snapshot,
    startDrawing,
    startMeasure,
  };
};
