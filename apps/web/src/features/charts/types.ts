import type { ExpectedMoveBasis, GexContext } from "@darkfactory/api";
import type {
  Candle,
  Quote,
  SourceIdentity,
  TradeFlow,
  VolumeProfile,
} from "@darkfactory/api/vertex";
import type { ScriptPlot, ScriptSignal } from "@darkfactory/scripting";
import type { DeepReadonly } from "@darkfactory/shared/vertex";
import type { BuiltinPaneId } from "./chart-indicators.ts";
import type { HarmonicFibResult } from "./harmonic-fib.ts";
import type { LiquiditySweepResult } from "./liquidity-sweep.ts";
import type { MtfMarketStructureResult } from "./mtf-market-structure.ts";
import type { MultiOscDivergenceResult } from "./multi-osc-divergence.ts";
import type { SmcOrderBlocksFvgResult } from "./smc-order-blocks-fvg.ts";
import type { VertexStudyId } from "./vertex-studies.ts";
import type {
  ChartType,
  Drawing,
  DrawingPoint,
  DrawingTool,
} from "./workstation.ts";
import type { WyckoffPhaseResult } from "./wyckoff-phase.ts";

// Presentation-only ports. These are not wire contracts, broker authority, or a BFF.
export interface ChartRecords {
  candles: Candle;
  quotes: Quote;
  "trade-flow": TradeFlow;
  "volume-profile": VolumeProfile;
}
export type ChartKind = keyof ChartRecords;
export type ExactChartRecord<K extends ChartKind = ChartKind> = DeepReadonly<
  ChartRecords[K]
>;
export type ChartSelection<K extends ChartKind = ChartKind> = Readonly<{
  kind: K;
  instrumentId: string;
  currency: string;
  provider: string;
  sourceId: string;
  // Required for candles; null for observations that do not have a bar interval.
  interval: Candle["interval"] | null;
  // Supplied by the authenticated data owner; never guessed from timestamps.
  calendar: string;
  sessionLabel: string;
  // Missing means unavailable. A human-readable label is never session proof.
  sessionMembership?: "verified" | "unavailable";
  // Host-projected current server policy, never inferred from read permission.
  derivationRights?: "granted" | "unavailable";
  derivationExpiresAt?: string | null;
  quantityUnit: string;
}>;
export type ChartPhase =
  | "loading"
  | "live"
  | "snapshot"
  | "empty"
  | "disconnected"
  | "gap"
  | "backpressure"
  | "error"
  | "unavailable";

export type ChartView<K extends ChartKind = ChartKind> = Readonly<{
  selection: ChartSelection<K>;
  phase: ChartPhase | "stale" | "rights-unavailable" | "unknown";
  reason: string;
  records: readonly ExactChartRecord<K>[];
  sources: readonly SourceIdentity[];
  transport: ChartPhase;
  freshness: "fresh" | "stale" | "unknown" | "missing";
  evaluatedAt: string;
  asOf: string | null;
  synthetic: boolean;
  retained: number;
  withheld: number;
  evicted: number;
  snapshotId: string | null;
  sequence: string | null;
  // False for every view. Numeric coordinates are never exact trading inputs.
  tradingAuthority: false;
}>;
export type DisplayCandle = Readonly<{
  id: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  // Missing when the source has no volume (forex, stocks in a non-USD currency).
  volume?: number;
}>;
export type ChartPalette = Readonly<{
  foreground: string;
  background: string;
  grid: string;
  rising: string;
  falling: string;
  accent: string;
  warning?: string;
  success?: string;
  destructive?: string;
  info?: string;
  king?: string;
  orange?: string;
  purple?: string;
  fontFamily?: string;
}>;
export type CandleRendererOptions = Readonly<{
  palette: ChartPalette;
  pricePrecision: number;
  volumePrecision: number;
  signal: AbortSignal;
}>;
// Optional built-in studies drawn by the renderer itself (display only).
export type ChartStudies = Readonly<{
  volume: boolean;
  sma: readonly number[];
  ema: readonly number[];
  // Vertex-computed studies (indicator-math.ts). Missing means none.
  extra?: readonly VertexStudyId[];
  // KLineCharts built-in studies, one pane each (RSI, KDJ, OBV, WR). Missing means none.
  panes?: readonly BuiltinPaneId[];
}>;
// Point annotation at a candle time (ms) and price; text is short display copy.
export type ChartMarkerTone = "bullish" | "bearish" | "neutral";
export type ChartMarkerPosition = "above" | "below";
export type ChartMarkerShape = "arrow" | "diamond";
export type ChartMarker = Readonly<{
  id: string;
  timestamp: number;
  value: number;
  text: string;
  /** Optional semantic tone for distinct order-flow / signal marks (uses chart palette). */
  tone?: ChartMarkerTone | undefined;
  /** Optional placement relative to the price anchor. */
  position?: ChartMarkerPosition | undefined;
  /** Optional glyph shape ("arrow" for stacked imbalance, "diamond" for absorption). */
  shape?: ChartMarkerShape | undefined;
  /** Non-negative vertical slot when multiple marks share the same bar and side. */
  stackOrder?: number | undefined;
}>;
// One applied user script. Plot values align by index with the candles last passed to
// replace(); signals carry their own bar time. Display only, never a trading input.
export type ScriptLayer = Readonly<{
  id: string;
  title: string;
  // true: drawn over the candles; false: its own pane below.
  overlay: boolean;
  plots: readonly ScriptPlot[];
  signals: readonly ScriptSignal[];
}>;
export type SeriesPoint = Readonly<{ timestamp: number; value: number }>;
// One page-supplied histogram pane under the candles (display only). Points are keyed by candle
// time (ms). A value >= 0 is drawn in the rising color, a value < 0 in the falling color.
export type SeriesPane = Readonly<{
  // Legend title, 1 to 40 characters.
  title: string;
  // Legend decimals, integer 0 to 8.
  precision: number;
  // At most 4096, timestamps strictly increasing.
  points: readonly SeriesPoint[];
}>;
// Per-expiry ±1σ expected move cone projected forward from the latest bar (display only).
export type ExpectedMoveCone = Readonly<{
  expiry: string;
  expiryCloseMs: number;
  dte: number;
  spot: number;
  upperBand: number;
  lowerBand: number;
  straddleUpper: number | null;
  straddleLower: number | null;
  expectedMove: number;
  expectedMovePct: number;
  straddlePrice: number | null;
  basis: ExpectedMoveBasis;
}>;
// Horizontal dealer gamma positioning levels drawn on price charts (display only).
export type GammaLevelsSource = "optionsAnalytics" | "flowGex";
export type GammaLevelsOverlay = Readonly<{
  source: GammaLevelsSource;
  symbol: string;
  underlyingTicker: string | null;
  asOf: string;
  spot: number | null;
  basis: number | null;
  regime: GexContext["regime"];
  flip: number | null;
  callWall: number | null;
  putWall: number | null;
  maxPain: number | null;
  kingNode: number | null;
}>;
// Toggle state for the three price-aligned orderflow profile overlays
// (Volume Profile = WHERE, Delta Profile = WHO, TPO Market Profile = HOW LONG).
// Display only: research context, never an order or risk input.
export type OrderflowProfileKey =
  | "volumeProfile"
  | "deltaProfile"
  | "tpoProfile";
export type OrderflowProfilesSelection = Readonly<
  Record<OrderflowProfileKey, boolean>
>;
export type OrderflowProfileBin = Readonly<{
  price: number;
  volume: number;
  inValueArea: boolean;
  isPoc: boolean;
  isHvn: boolean;
  isLvn: boolean;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  isDeltaOutlier: boolean;
  tpoCount: number;
  inTpoValueArea: boolean;
  isTpoPoc: boolean;
  isSinglePrint: boolean;
  isConfluence: boolean;
}>;
export type OrderflowProfilesModel = Readonly<{
  bins: readonly OrderflowProfileBin[];
  priceStep: number;
  poc: number | null;
  vah: number | null;
  val: number | null;
  maxVolume: number;
  maxAbsDelta: number;
  tpoPoc: number;
  tpoVah: number;
  tpoVal: number;
  maxTpoCount: number;
  singlePrintCount: number;
  confluencePrices: readonly number[];
  hasVolume: boolean;
}>;
export type OrderflowProfilesOverlay = Readonly<{
  model: OrderflowProfilesModel;
  selection: OrderflowProfilesSelection;
}>;
// Honest provenance for chart-level footprint and volume bubble overlays.
export type ChartOrderflowSource = "ticks" | "ohlcv";
export type ChartOrderflowAggregateSource = "ticks" | "mixed" | "ohlcv";
export type ChartFootprintImbalance = "buy" | "sell" | "both" | null;
export type ChartFootprintLevel = Readonly<{
  /** Lower edge of the price bucket (groupPrice(price, priceStep)). */
  price: number;
  buy: number;
  sell: number;
  unsigned: number;
  volume: number;
  delta: number;
  isPoc: boolean;
  imbalance: ChartFootprintImbalance;
  stackedImbalance: ChartFootprintImbalance;
}>;
export type ChartFootprintBar = Readonly<{
  barIndex: number;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  unsignedVolume: number;
  delta: number;
  poc: number | null;
  source: ChartOrderflowSource;
  stackedImbalanceCount: number;
  levels: readonly ChartFootprintLevel[];
}>;
export type ChartFootprintSessionBin = Readonly<{
  price: number;
  volume: number;
  buy: number;
  sell: number;
  delta: number;
  isPoc: boolean;
  inValueArea: boolean;
}>;
export type ChartFootprintSessionProfile = Readonly<{
  bins: readonly ChartFootprintSessionBin[];
  poc: number | null;
  vah: number | null;
  val: number | null;
  maxVolume: number;
}>;
export type FootprintOverlayModel = Readonly<{
  source: ChartOrderflowAggregateSource;
  priceStep: number;
  bars: readonly ChartFootprintBar[];
  maxLevelVolume: number;
  tickMaxLevelVolume: number;
  ohlcvMaxLevelVolume: number;
  tickBarCount: number;
  ohlcvBarCount: number;
  sessionProfile: ChartFootprintSessionProfile;
  /** True when the left-side Volume Profile overlay is already enabled (suppresses duplicate guides). */
  suppressSessionGuides: boolean;
}>;
export type VolumeBubbleThreshold = 0 | 1.5 | 2 | 3;
export type VolumeBubbleOpacity = 0.35 | 0.55 | 0.75 | 0.9;
export type VolumeBubbleSideFilter = "all" | "buy" | "sell";
export type VolumeBubblesConfig = Readonly<{
  enabled: boolean;
  minMultiple: VolumeBubbleThreshold;
  opacity: VolumeBubbleOpacity;
  side: VolumeBubbleSideFilter;
}>;
export type ChartVolumeBubbleSide = "buy" | "sell" | "neutral";
export type ChartVolumeBubble = Readonly<{
  id: string;
  barIndex: number;
  timestamp: number;
  price: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  unsignedVolume: number;
  delta: number;
  side: ChartVolumeBubbleSide;
  sizeMultiple: number;
  source: ChartOrderflowSource;
}>;
export type VolumeBubblesModel = Readonly<{
  source: ChartOrderflowAggregateSource;
  bubbles: readonly ChartVolumeBubble[];
  referenceVolume: number;
  p95Volume: number;
  tickP95Volume: number;
  ohlcvP95Volume: number;
  totalCount: number;
  visibleCount: number;
}>;
export type VolumeBubblesOverlay = Readonly<{
  model: VolumeBubblesModel;
  opacity: VolumeBubbleOpacity;
  activeBubbleId: string | null;
  /** Offset badge vertically when the footprint badge occupies the top-right slot. */
  stackBadge: boolean;
}>;
// Toggle state & results for the 6 quants.md chart structure overlays.
// Display and research only: never trading authority or order inputs.
export type StructureStudyKey =
  | "mtfStructure"
  | "smcObFvg"
  | "liquiditySweep"
  | "wyckoff"
  | "harmonicFib"
  | "multiOscDiv";
export type StructureStudiesSelection = Readonly<
  Record<StructureStudyKey, boolean>
>;
export type StructureStudiesModel = Readonly<{
  barCount: number;
  mtfStructure: MtfMarketStructureResult | null;
  smcObFvg: SmcOrderBlocksFvgResult | null;
  liquiditySweep: LiquiditySweepResult | null;
  wyckoff: WyckoffPhaseResult | null;
  harmonicFib: HarmonicFibResult | null;
  multiOscDiv: MultiOscDivergenceResult | null;
}>;
export type StructureStudiesOverlay = Readonly<{
  model: StructureStudiesModel;
  selection: StructureStudiesSelection;
  /** Free badge row below the Footprint and Bubbles badges (0 = none shown). */
  badgeRow: number;
}>;
export type CrosshairDetail = Readonly<{
  timestamp: number;
  dataIndex: number;
  x: number;
  y: number;
  price: number | null;
  paneWidth: number;
  paneHeight: number;
}>;
export type CandleRenderer = Readonly<{
  replace: (candles: readonly DisplayCandle[]) => void;
  resize: () => void;
  dispose: () => void;
  setStudies?: (studies: ChartStudies) => void;
  setMarkers?: (markers: readonly ChartMarker[]) => void;
  // Replace the forward expected-move cone overlay (null clears it and restores right offset).
  setExpectedMove?: (cone: ExpectedMoveCone | null) => void;
  // Replace the horizontal gamma levels overlay (null clears it).
  setGammaLevels?: (levels: GammaLevelsOverlay | null) => void;
  // Replace the stacked Volume / Delta / TPO profile overlay (null clears it).
  setOrderflowProfiles?: (overlay: OrderflowProfilesOverlay | null) => void;
  // Replace the per-bar Volume Footprint + right-side session Volume Profile overlay (null clears it).
  setFootprint?: (overlay: FootprintOverlayModel | null) => void;
  // Replace the Bookmap-style Orderflow Volume Bubbles overlay (null clears it).
  setVolumeBubbles?: (overlay: VolumeBubblesOverlay | null) => void;
  // Replace the 6 quants.md chart structure study overlays (null clears them).
  setStructureStudies?: (overlay: StructureStudiesOverlay | null) => void;
  // Replace all applied script layers (an empty list removes them and their panes).
  setScriptPlots?: (layers: readonly ScriptLayer[]) => void;
  // Replace the page-supplied histogram pane (null removes it and its pane).
  setSeriesPane?: (pane: SeriesPane | null) => void;
  // Workstation features (optional; renderers without them hide the controls).
  setChartType?: (type: ChartType) => void;
  // Replace all user drawings. onChange receives a drawing after a drag edit.
  setDrawings?: (
    drawings: readonly Drawing[],
    onChange: (drawing: Drawing) => void,
    options?: Readonly<{ locked?: boolean }>
  ) => void;
  // Start one interactive drawing; onChange receives it when it is complete.
  startDrawing?: (
    tool: DrawingTool,
    text: string,
    onChange: (drawing: Drawing) => void
  ) => void;
  // Start a transient two-point measure ruler overlay (not persisted as a drawing).
  startMeasure?: (
    onComplete: (start: DrawingPoint, end: DrawingPoint) => void
  ) => void;
  // Remove any active transient measure ruler overlay.
  clearMeasure?: () => void;
  // Scroll the viewport to a bar timestamp (no animation for reduced-motion compliance).
  scrollToTimestamp?: (timestamp: number) => void;
  // Scroll back to the latest bar (no animation for reduced-motion compliance).
  scrollToLatest?: () => void;
  // Called with the bar timestamp under the crosshair, or null when it leaves.
  onCrosshair?: (listener: (timestamp: number | null) => void) => void;
  // Called with candle-pane-gated crosshair geometry (null on sub-panes); returns unsubscribe cleanup.
  onCrosshairDetail?: (
    listener: (detail: CrosshairDetail | null) => void
  ) => () => void;
  // Projects a candle-pane (dataIndex, price) coordinate to pane-local pixels for bubble hit-testing.
  projectPoint?: (
    dataIndex: number,
    price: number
  ) => Readonly<{ x: number; y: number }> | null;
  // PNG data URL of the chart including drawings.
  snapshot?: () => string;
}>;
export type CandleRendererFactory = (
  element: HTMLElement,
  options: CandleRendererOptions
) => Promise<CandleRenderer>;

export type IndicatorRequest = Readonly<{
  kind: "sma" | "ema" | "vwap" | "rsi";
  period: number;
}>;
export type IndicatorPoint = Readonly<{
  candleId: string;
  timestamp: string;
  // Derived decimal, rounded down at 18 places. Original candle remains untouched.
  value: string;
}>;
export type IndicatorSeries = Readonly<{
  request: IndicatorRequest;
  points: readonly IndicatorPoint[];
  warmup: number;
  method: string;
  inputSources: readonly SourceIdentity[];
  status: "available" | "unavailable";
  reason: string;
  tradingAuthority: false;
}>;
