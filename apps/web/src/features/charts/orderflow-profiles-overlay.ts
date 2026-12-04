// Pure computation, validation, per-ticker persistence, and KLineCharts 9.8.12 custom
// overlay figure generator (`vxOrderflowProfiles`) for the three price-aligned orderflow
// overlays from IG reel DggAGUdBYqS ("Orderflow + VP" — WHERE · WHO · HOW LONG):
//   1. Volume Profile (WHERE): volume histogram by price with POC, 70% VAH/VAL, HVN/LVN.
//   2. Delta Profile  (WHO):   diverging buyer/seller delta proxy centered on zero, outliers.
//   3. TPO Profile    (TIME):  horizontal time-spent blocks with accepted VA & single prints.
// When all three are active, aligned LVN + Delta Outlier + Single Print levels highlight
// as a confluence ("ONE PRICE") reference line.
// Display only: OHLCV-derived research context, never an order or risk input.

import {
  chartFontFamily,
  isCompactPlotWidth,
  legendClearancePx,
} from "./chart-legend-layout.ts";
import {
  type OverlayBounding,
  type OverlayCoordinate,
  withAlpha,
} from "./expected-move-overlay.ts";
import type {
  ChartPalette,
  DisplayCandle,
  OrderflowProfileBin,
  OrderflowProfileKey,
  OrderflowProfilesModel,
  OrderflowProfilesOverlay,
  OrderflowProfilesSelection,
} from "./types.ts";

export type {
  OrderflowProfileKey,
  OrderflowProfilesModel,
  OrderflowProfilesOverlay,
  OrderflowProfilesSelection,
} from "./types.ts";

export const ORDERFLOW_PROFILES_OVERLAY = "vxOrderflowProfiles" as const;
export const ORDERFLOW_PROFILES_GROUP_ID = "vx_orderflow_profiles" as const;

export const ORDERFLOW_PROFILE_KEYS: readonly OrderflowProfileKey[] =
  Object.freeze(["volumeProfile", "deltaProfile", "tpoProfile"]);

export const DEFAULT_ORDERFLOW_PROFILES: OrderflowProfilesSelection =
  Object.freeze({
    deltaProfile: true,
    tpoProfile: true,
    volumeProfile: true,
  });

type OrderflowProfileMeta = Readonly<{
  key: OrderflowProfileKey;
  shortLabel: string;
  label: string;
  axisTag: string;
  description: string;
}>;

export const ORDERFLOW_PROFILE_META: Readonly<
  Record<OrderflowProfileKey, OrderflowProfileMeta>
> = Object.freeze({
  deltaProfile: {
    axisTag: "WHO",
    description:
      "Delta Profile (WHO) — OHLCV-estimated buyer vs seller aggression by price level",
    key: "deltaProfile",
    label: "Delta Profile",
    shortLabel: "Delta",
  },
  tpoProfile: {
    axisTag: "HOW LONG",
    description:
      "TPO Market Profile (HOW LONG) — time spent per price level with accepted zones & single prints",
    key: "tpoProfile",
    label: "TPO Profile",
    shortLabel: "TPO",
  },
  volumeProfile: {
    axisTag: "WHERE",
    description:
      "Volume Profile (WHERE) — volume by price with POC, 70% Value Area (VAH/VAL), HVN & LVN",
    key: "volumeProfile",
    label: "Volume Profile",
    shortLabel: "VP",
  },
});

const DEFAULT_MAX_BINS = 28;
const MIN_BINS = 12;
const MAX_BINS = 36;
const VALUE_AREA_SHARE = 0.7;
const MAX_CONFLUENCE_LEVELS = 2;
const STORAGE_PREFIX = "vx.chart.orderflow-profiles.v1:";

type OrderflowProfileFigure = Readonly<{
  type: "polygon" | "line" | "text";
  attrs: Record<string, unknown>;
  styles: Record<string, unknown>;
  ignoreEvent: true;
}>;

type OrderflowProfilesOverlayData = Readonly<{
  background: string;
  bins: readonly OrderflowProfileBin[];
  bullColor: string;
  confluenceColor: string;
  confluencePrices: readonly number[];
  fontFamily: string;
  foreground: string;
  grid: string;
  hasVolume: boolean;
  maxAbsDelta: number;
  maxTpoCount: number;
  maxVolume: number;
  poc: number | null;
  pocColor: string;
  pricePrecision: number;
  selection: OrderflowProfilesSelection;
  sellColor: string;
  tpoColor: string;
  tpoOutsideColor: string;
  vah: number | null;
  val: number | null;
  vpInsideColor: string;
  vpOutsideColor: string;
}>;

/** True when at least one of Volume, Delta, or TPO is enabled. */
export const hasActiveOrderflowProfile = (
  selection: OrderflowProfilesSelection
): boolean =>
  selection.volumeProfile || selection.deltaProfile || selection.tpoProfile;

/** Toggles one overlay key cleanly, returning a new selection object. */
export const toggleOrderflowProfile = (
  selection: OrderflowProfilesSelection,
  key: OrderflowProfileKey
): OrderflowProfilesSelection => ({
  ...selection,
  [key]: !selection[key],
});

/** Storage key for per-ticker overlay toggle persistence. */
export const orderflowProfilesStorageKey = (symbol: string): string =>
  `${STORAGE_PREFIX}${symbol.trim().toUpperCase() || "DEFAULT"}`;

const readBooleanField = (
  source: object,
  key: OrderflowProfileKey,
  fallback: boolean
): boolean => {
  const value: unknown = Reflect.get(source, key);
  return typeof value === "boolean" ? value : fallback;
};

/** Parses stored JSON into a valid selection, falling back to all-on defaults. */
export const parseOrderflowProfiles = (
  raw: string | null
): OrderflowProfilesSelection => {
  if (raw === null || raw.trim() === "") return DEFAULT_ORDERFLOW_PROFILES;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return DEFAULT_ORDERFLOW_PROFILES;
    return {
      deltaProfile: readBooleanField(
        parsed,
        "deltaProfile",
        DEFAULT_ORDERFLOW_PROFILES.deltaProfile
      ),
      tpoProfile: readBooleanField(
        parsed,
        "tpoProfile",
        DEFAULT_ORDERFLOW_PROFILES.tpoProfile
      ),
      volumeProfile: readBooleanField(
        parsed,
        "volumeProfile",
        DEFAULT_ORDERFLOW_PROFILES.volumeProfile
      ),
    };
  } catch {
    return DEFAULT_ORDERFLOW_PROFILES;
  }
};

const countAt = (values: readonly number[], index: number): number =>
  values[index] ?? 0;

/** Computes 70% value area indices growing symmetrically out from POC. */
const valueAreaIndices = (
  counts: readonly number[],
  pocIndex: number
): Readonly<{ low: number; high: number }> => {
  const total = counts.reduce((sum, value) => sum + value, 0);
  const target = total * VALUE_AREA_SHARE;
  let low = pocIndex;
  let high = pocIndex;
  let covered = countAt(counts, pocIndex);
  while (covered < target && (low > 0 || high < counts.length - 1)) {
    const up =
      high < counts.length - 1
        ? countAt(counts, high + 1) + countAt(counts, high + 2)
        : -1;
    const down =
      low > 0 ? countAt(counts, low - 1) + countAt(counts, low - 2) : -1;
    if (up >= down) {
      covered += up;
      high = Math.min(high + 2, counts.length - 1);
    }
    if (down >= up) {
      covered += down;
      low = Math.max(low - 2, 0);
    }
  }
  return { high, low };
};

/** Selects the index of the maximum value; breaks ties toward center. */
const peakIndex = (values: readonly number[]): number => {
  let best = 0;
  let bestValue = -1;
  const mid = (values.length - 1) / 2;
  values.forEach((value, index) => {
    if (
      value > bestValue ||
      (value === bestValue && Math.abs(index - mid) < Math.abs(best - mid))
    ) {
      best = index;
      bestValue = value;
    }
  });
  return best;
};

type CandleBounds = Readonly<{
  hasVolume: boolean;
  maxHigh: number;
  minLow: number;
}>;

const isValidCandleRange = (bar: DisplayCandle): boolean =>
  Number.isFinite(bar.low) && Number.isFinite(bar.high) && bar.high >= bar.low;

const scanCandleBounds = (
  candles: readonly DisplayCandle[]
): CandleBounds | null => {
  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;
  let hasVolume = false;
  for (const bar of candles) {
    if (!isValidCandleRange(bar)) continue;
    minLow = Math.min(minLow, bar.low);
    maxHigh = Math.max(maxHigh, bar.high);
    if (
      bar.volume !== undefined &&
      Number.isFinite(bar.volume) &&
      bar.volume > 0
    ) {
      hasVolume = true;
    }
  }
  if (!(Number.isFinite(minLow) && Number.isFinite(maxHigh))) return null;
  return { hasVolume, maxHigh, minLow };
};

interface BinSlot {
  price: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  tpoCount: number;
}

const barBuyRatio = (bar: DisplayCandle): number => {
  const range = bar.high - bar.low;
  if (range > 0) {
    return Number.isFinite(bar.close)
      ? Math.min(1, Math.max(0, (bar.close - bar.low) / range))
      : 0.5;
  }
  if (!(Number.isFinite(bar.close) && Number.isFinite(bar.open))) return 0.5;
  return bar.close >= bar.open ? 1 : 0;
};

const accumulateBins = (
  candles: readonly DisplayCandle[],
  bounds: CandleBounds,
  requestedBins: number
): Readonly<{ priceStep: number; slots: readonly BinSlot[] }> => {
  const span = bounds.maxHigh - bounds.minLow;
  const safeRequested = Number.isFinite(requestedBins)
    ? Math.floor(requestedBins)
    : DEFAULT_MAX_BINS;
  const binCount =
    span <= 0
      ? 1
      : Math.min(
          MAX_BINS,
          Math.max(
            MIN_BINS,
            Math.min(safeRequested, Math.max(MIN_BINS, candles.length))
          )
        );
  const priceStep =
    span <= 0 ? Math.max(bounds.minLow * 0.001, 0.01) : span / binCount;
  const slots: BinSlot[] = Array.from({ length: binCount }, (_, index) => ({
    buyVolume: 0,
    delta: 0,
    price:
      span <= 0 ? bounds.minLow : bounds.minLow + (index + 0.5) * priceStep,
    sellVolume: 0,
    tpoCount: 0,
    volume: 0,
  }));

  const indexFor = (price: number): number => {
    if (span <= 0) return 0;
    const raw = Math.floor(((price - bounds.minLow) / span) * binCount);
    return Math.min(binCount - 1, Math.max(0, raw));
  };

  for (const bar of candles) {
    if (!isValidCandleRange(bar)) continue;
    const from = indexFor(bar.low);
    const to = indexFor(bar.high);
    const touched = to - from + 1;
    const barVol =
      bar.volume !== undefined && Number.isFinite(bar.volume) && bar.volume > 0
        ? bar.volume
        : 0;
    const buyRatio = barBuyRatio(bar);
    const perBinVol = barVol / touched;
    const perBinBuy = perBinVol * buyRatio;
    const perBinSell = perBinVol * (1 - buyRatio);
    for (const slot of slots.slice(from, to + 1)) {
      slot.volume += perBinVol;
      slot.buyVolume += perBinBuy;
      slot.sellVolume += perBinSell;
      slot.tpoCount += 1;
    }
  }
  for (const slot of slots) slot.delta = slot.buyVolume - slot.sellVolume;
  return { priceStep, slots };
};

const findConfluenceIndices = (
  bins: readonly OrderflowProfileBin[],
  active: boolean
): readonly number[] => {
  if (!active) return [];
  const indexed = bins.map((bin, index) => ({ bin, index }));
  const exact = indexed.filter(
    ({ bin }) => bin.isLvn && bin.isDeltaOutlier && bin.isSinglePrint
  );
  const candidates =
    exact.length > 0
      ? exact
      : indexed.filter(
          ({ bin }) => bin.isDeltaOutlier && (bin.isLvn || bin.isSinglePrint)
        );
  return [...candidates]
    .sort((a, b) => Math.abs(b.bin.delta) - Math.abs(a.bin.delta))
    .slice(0, MAX_CONFLUENCE_LEVELS)
    .map((item) => item.index);
};

/**
 * Computes aligned Volume Profile (WHERE), Delta Profile (WHO), and TPO Profile (HOW LONG)
 * bins across the supplied candles. Returns null when no candles exist or no overlay is enabled.
 */
export const computeOrderflowProfiles = (
  candles: readonly DisplayCandle[],
  selection: OrderflowProfilesSelection,
  requestedBins = DEFAULT_MAX_BINS
): OrderflowProfilesModel | null => {
  if (candles.length === 0 || !hasActiveOrderflowProfile(selection))
    return null;
  const bounds = scanCandleBounds(candles);
  if (bounds === null) return null;

  const { priceStep, slots } = accumulateBins(candles, bounds, requestedBins);
  const volumes = slots.map((slot) => slot.volume);
  const tpoCounts = slots.map((slot) => slot.tpoCount);
  const absDeltas = slots.map((slot) => Math.abs(slot.delta));

  const maxVolume = Math.max(...volumes, 0);
  const maxAbsDelta = Math.max(...absDeltas, 0);
  const maxTpoCount = Math.max(...tpoCounts, 0);

  const vpPocIndex = bounds.hasVolume ? peakIndex(volumes) : -1;
  const vpVa =
    vpPocIndex >= 0
      ? valueAreaIndices(volumes, vpPocIndex)
      : { high: -1, low: -1 };
  const tpoPocIndex = peakIndex(tpoCounts);
  const tpoVa = valueAreaIndices(tpoCounts, tpoPocIndex);

  const minAbsDelta = Math.min(...absDeltas);
  const hasDeltaSpread = maxAbsDelta - minAbsDelta > maxAbsDelta * 1e-9;
  const meanAbs =
    absDeltas.reduce((sum, value) => sum + value, 0) / slots.length;
  const variance =
    absDeltas.reduce((sum, value) => sum + (value - meanAbs) ** 2, 0) /
    slots.length;
  const deltaOutlierFloor = Math.max(
    meanAbs + 1.15 * Math.sqrt(variance),
    maxAbsDelta * 0.65
  );
  const hasStrictSinglePrint =
    maxTpoCount > 1 &&
    tpoCounts.some(
      (count, index) => index > 0 && index < slots.length - 1 && count === 1
    );
  const thinTpoThreshold = hasStrictSinglePrint
    ? 1
    : Math.max(1, Math.floor(maxTpoCount * 0.2));

  const rawBins: OrderflowProfileBin[] = slots.map((slot, index) => {
    const prevVol = slots[index - 1]?.volume ?? slot.volume;
    const nextVol = slots[index + 1]?.volume ?? slot.volume;
    const interior = index > 0 && index < slots.length - 1;
    const absDelta = Math.abs(slot.delta);
    const directionalOutlier =
      slot.volume > 0 &&
      absDelta / slot.volume >= 0.72 &&
      absDelta >= maxAbsDelta * 0.1;
    return {
      buyVolume: slot.buyVolume,
      delta: slot.delta,
      inTpoValueArea: index >= tpoVa.low && index <= tpoVa.high,
      inValueArea: bounds.hasVolume && index >= vpVa.low && index <= vpVa.high,
      isConfluence: false,
      isDeltaOutlier:
        bounds.hasVolume &&
        maxAbsDelta > 0 &&
        hasDeltaSpread &&
        (absDelta >= deltaOutlierFloor || directionalOutlier),
      isHvn:
        bounds.hasVolume &&
        maxVolume > 0 &&
        slot.volume >= maxVolume * 0.72 &&
        slot.volume >= prevVol &&
        slot.volume >= nextVol,
      isLvn:
        bounds.hasVolume &&
        interior &&
        maxVolume > 0 &&
        slot.volume > 0 &&
        slot.volume <= maxVolume * 0.48 &&
        slot.volume <= prevVol &&
        slot.volume <= nextVol,
      isPoc: bounds.hasVolume && index === vpPocIndex,
      isSinglePrint:
        maxTpoCount > 1 &&
        interior &&
        slot.tpoCount > 0 &&
        slot.tpoCount <= thinTpoThreshold,
      isTpoPoc: index === tpoPocIndex,
      price: slot.price,
      sellVolume: slot.sellVolume,
      tpoCount: slot.tpoCount,
      volume: slot.volume,
    };
  });

  const allThreeActive =
    selection.volumeProfile &&
    selection.deltaProfile &&
    selection.tpoProfile &&
    bounds.hasVolume;
  const confluenceIndices = findConfluenceIndices(rawBins, allThreeActive);
  const confluenceSet = new Set(confluenceIndices);
  const bins: readonly OrderflowProfileBin[] = rawBins.map((bin, index) =>
    confluenceSet.has(index) ? { ...bin, isConfluence: true } : bin
  );
  const confluencePrices = bins
    .filter((bin) => bin.isConfluence)
    .map((bin) => bin.price);

  let tpoPoc = bounds.minLow;
  let tpoVah = bounds.maxHigh;
  let tpoVal = bounds.minLow;
  let poc: number | null = null;
  let vah: number | null = null;
  let val: number | null = null;
  slots.forEach((slot, index) => {
    if (index === tpoPocIndex) tpoPoc = slot.price;
    if (index === tpoVa.high) tpoVah = slot.price;
    if (index === tpoVa.low) tpoVal = slot.price;
    if (index === vpPocIndex) poc = slot.price;
    if (index === vpVa.high) vah = slot.price;
    if (index === vpVa.low) val = slot.price;
  });

  return {
    bins,
    confluencePrices,
    hasVolume: bounds.hasVolume,
    maxAbsDelta,
    maxTpoCount,
    maxVolume,
    poc,
    priceStep,
    singlePrintCount: bins.filter((bin) => bin.isSinglePrint).length,
    tpoPoc,
    tpoVah,
    tpoVal,
    vah,
    val,
  };
};

/** Runtime guard for an OrderflowProfilesOverlay passed to the chart renderer. */
export const validOrderflowProfilesOverlay = (
  overlay: OrderflowProfilesOverlay
): boolean =>
  overlay.model.bins.length > 0 &&
  Number.isFinite(overlay.model.priceStep) &&
  overlay.model.priceStep > 0 &&
  hasActiveOrderflowProfile(overlay.selection) &&
  overlay.model.bins.every(
    (bin) =>
      Number.isFinite(bin.price) &&
      Number.isFinite(bin.volume) &&
      Number.isFinite(bin.delta) &&
      Number.isFinite(bin.tpoCount)
  );

const binSignature = (bin: OrderflowProfileBin): string =>
  `${bin.price}|${bin.volume}|${bin.delta}|${bin.tpoCount}|${bin.inValueArea}|${bin.inTpoValueArea}|${bin.isPoc}|${bin.isTpoPoc}|${bin.isHvn}|${bin.isLvn}|${bin.isDeltaOutlier}|${bin.isSinglePrint}|${bin.isConfluence}`;

/** Value equality check to avoid redundant KLineCharts overlay rebuilds. */
export const sameOrderflowProfilesOverlay = (
  left: OrderflowProfilesOverlay | null,
  right: OrderflowProfilesOverlay | null
): boolean => {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.selection.volumeProfile === right.selection.volumeProfile &&
    left.selection.deltaProfile === right.selection.deltaProfile &&
    left.selection.tpoProfile === right.selection.tpoProfile &&
    left.model.hasVolume === right.model.hasVolume &&
    left.model.priceStep === right.model.priceStep &&
    left.model.poc === right.model.poc &&
    left.model.vah === right.model.vah &&
    left.model.val === right.model.val &&
    left.model.tpoPoc === right.model.tpoPoc &&
    left.model.tpoVah === right.model.tpoVah &&
    left.model.tpoVal === right.model.tpoVal &&
    left.model.singlePrintCount === right.model.singlePrintCount &&
    left.model.maxVolume === right.model.maxVolume &&
    left.model.maxAbsDelta === right.model.maxAbsDelta &&
    left.model.maxTpoCount === right.model.maxTpoCount &&
    left.model.confluencePrices.length ===
      right.model.confluencePrices.length &&
    left.model.confluencePrices.every(
      (price, index) => price === right.model.confluencePrices[index]
    ) &&
    left.model.bins.length === right.model.bins.length &&
    left.model.bins.map(binSignature).join("\n") ===
      right.model.bins.map(binSignature).join("\n")
  );
};

/** Concise Object Tree descriptions for active orderflow profiles. */
export const orderflowProfilesObjectLabels = (
  model: OrderflowProfilesModel | null,
  selection: OrderflowProfilesSelection,
  pricePrecision: number
): readonly string[] => {
  if (model === null) return [];
  const labels: string[] = [];
  if (selection.volumeProfile) {
    labels.push(
      model.hasVolume &&
        model.poc !== null &&
        model.val !== null &&
        model.vah !== null
        ? `Volume Profile (POC ${model.poc.toFixed(pricePrecision)} · VA ${model.val.toFixed(pricePrecision)}–${model.vah.toFixed(pricePrecision)})`
        : "Volume Profile (no volume)"
    );
  }
  if (selection.deltaProfile) {
    labels.push(
      model.hasVolume
        ? "Delta Profile (OHLCV est.)"
        : "Delta Profile (no volume)"
    );
  }
  if (selection.tpoProfile) {
    labels.push(
      `TPO Profile (POC ${model.tpoPoc.toFixed(pricePrecision)} · ${model.singlePrintCount} thin)`
    );
  }
  return labels;
};

/** Builds palette-resolved extendData attached to the vxOrderflowProfiles overlay. */
export const orderflowProfilesOverlayData = (
  overlay: OrderflowProfilesOverlay,
  palette: ChartPalette,
  pricePrecision: number
): OrderflowProfilesOverlayData => {
  const orange = palette.orange ?? palette.warning ?? palette.accent;
  const info = palette.info ?? palette.accent;
  const purple = palette.purple ?? palette.falling;
  const king = palette.king ?? palette.accent;
  return {
    background: palette.background,
    bins: overlay.model.bins,
    bullColor: palette.rising,
    confluenceColor: info,
    confluencePrices: overlay.model.confluencePrices,
    fontFamily: chartFontFamily(palette),
    foreground: palette.foreground,
    grid: palette.grid,
    hasVolume: overlay.model.hasVolume,
    maxAbsDelta: overlay.model.maxAbsDelta,
    maxTpoCount: overlay.model.maxTpoCount,
    maxVolume: overlay.model.maxVolume,
    poc: overlay.model.poc,
    pocColor: king,
    pricePrecision,
    selection: overlay.selection,
    sellColor: purple,
    tpoColor: king,
    tpoOutsideColor: palette.grid,
    vah: overlay.model.vah,
    val: overlay.model.val,
    vpInsideColor: orange,
    vpOutsideColor: info,
  };
};

const isOverlayData = (value: unknown): value is OrderflowProfilesOverlayData =>
  typeof value === "object" &&
  value !== null &&
  "bins" in value &&
  Array.isArray(value.bins) &&
  "fontFamily" in value &&
  typeof value.fontFamily === "string";

const rectFigure = (
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  borderColor?: string
): OrderflowProfileFigure => ({
  attrs: {
    coordinates: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
  },
  ignoreEvent: true,
  styles:
    borderColor === undefined
      ? { color: fill, style: "fill" }
      : {
          borderColor,
          borderSize: 1,
          color: fill,
          style: "stroke_fill",
        },
  type: "polygon",
});

const labelFigure = (
  x: number,
  y: number,
  text: string,
  data: OrderflowProfilesOverlayData,
  borderColor: string,
  align: "left" | "center" | "right" = "left",
  size = 10
): OrderflowProfileFigure => ({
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

type ProfileColumn = Readonly<{
  key: OrderflowProfileKey;
  startX: number;
}>;

type ProfileLayout = Readonly<{
  barHeight: number;
  colWidth: number;
  columns: readonly ProfileColumn[];
  compact: boolean;
  deltaX: number | undefined;
  halfBar: number;
  headerY: number;
  leftMargin: number;
  stripEndX: number;
  tpoX: number | undefined;
  vpX: number | undefined;
}>;

const buildProfileLayout = (
  data: OrderflowProfilesOverlayData,
  coordinates: readonly OverlayCoordinate[],
  boundingWidth: number
): ProfileLayout | null => {
  const activeColumns: OrderflowProfileKey[] = [];
  if (data.selection.volumeProfile && data.hasVolume)
    activeColumns.push("volumeProfile");
  if (data.selection.deltaProfile && data.hasVolume)
    activeColumns.push("deltaProfile");
  if (data.selection.tpoProfile) activeColumns.push("tpoProfile");
  if (activeColumns.length === 0) return null;

  const compact = isCompactPlotWidth(boundingWidth);
  const headerY = Math.max(legendClearancePx(compact, 2) + 6, 42);
  const gap = compact ? 4 : 8;
  const leftMargin = compact ? 4 : 6;
  const maxTotalWidth = Math.min(
    compact ? 124 : 252,
    Math.max(48, Math.floor(boundingWidth * (compact ? 0.34 : 0.28)))
  );
  const colWidth = Math.max(
    24,
    Math.floor(
      (maxTotalWidth - gap * (activeColumns.length - 1)) / activeColumns.length
    )
  );
  const firstCoord = coordinates[0];
  const secondCoord = coordinates[1];
  const rawStep =
    firstCoord !== undefined && secondCoord !== undefined
      ? Math.abs(firstCoord.y - secondCoord.y)
      : 10;
  const stepPx = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 10;
  const barHeight = Math.max(2, Math.min(18, stepPx * 0.78));

  const columns: ProfileColumn[] = activeColumns.map((key, index) => ({
    key,
    startX: leftMargin + index * (colWidth + gap),
  }));
  const columnStart = new Map(columns.map((col) => [col.key, col.startX]));
  const stripWidth =
    activeColumns.length * colWidth +
    Math.max(0, activeColumns.length - 1) * gap;

  return {
    barHeight,
    colWidth,
    columns,
    compact,
    deltaX: columnStart.get("deltaProfile"),
    halfBar: barHeight / 2,
    headerY,
    leftMargin,
    stripEndX: leftMargin + stripWidth,
    tpoX: columnStart.get("tpoProfile"),
    vpX: columnStart.get("volumeProfile"),
  };
};

const vpBarFigure = (
  bin: OrderflowProfileBin,
  top: number,
  data: OrderflowProfilesOverlayData,
  layout: ProfileLayout
): OrderflowProfileFigure | null => {
  if (layout.vpX === undefined || data.maxVolume <= 0 || bin.volume <= 0)
    return null;
  const width = Math.max(2, (bin.volume / data.maxVolume) * layout.colWidth);
  const fill = bin.isPoc
    ? withAlpha(data.pocColor, 0.78)
    : bin.inValueArea
      ? withAlpha(data.vpInsideColor, 0.56)
      : withAlpha(data.vpOutsideColor, 0.28);
  return rectFigure(
    layout.vpX,
    top,
    width,
    layout.barHeight,
    fill,
    bin.isPoc ? data.pocColor : undefined
  );
};

const deltaBarFigure = (
  bin: OrderflowProfileBin,
  top: number,
  data: OrderflowProfilesOverlayData,
  layout: ProfileLayout
): OrderflowProfileFigure | null => {
  if (layout.deltaX === undefined || data.maxAbsDelta <= 0 || bin.delta === 0)
    return null;
  const halfCol = layout.colWidth / 2 - 1;
  const spineX = layout.deltaX + layout.colWidth / 2;
  const mag = Math.max(2, (Math.abs(bin.delta) / data.maxAbsDelta) * halfCol);
  const positive = bin.delta > 0;
  const baseColor = positive ? data.bullColor : data.sellColor;
  return rectFigure(
    positive ? spineX + 0.5 : spineX - 0.5 - mag,
    top,
    mag,
    layout.barHeight,
    withAlpha(baseColor, bin.isDeltaOutlier ? 0.84 : 0.52),
    bin.isDeltaOutlier ? baseColor : undefined
  );
};

const tpoBarFigure = (
  bin: OrderflowProfileBin,
  top: number,
  data: OrderflowProfilesOverlayData,
  layout: ProfileLayout
): OrderflowProfileFigure | null => {
  if (layout.tpoX === undefined || data.maxTpoCount <= 0 || bin.tpoCount <= 0)
    return null;
  const width = Math.max(
    3,
    (bin.tpoCount / data.maxTpoCount) * layout.colWidth
  );
  const fill = bin.isTpoPoc
    ? withAlpha(data.tpoColor, 0.76)
    : bin.inTpoValueArea
      ? withAlpha(data.tpoColor, 0.44)
      : withAlpha(data.tpoOutsideColor, 0.34);
  return rectFigure(
    layout.tpoX,
    top,
    width,
    layout.barHeight,
    fill,
    bin.isSinglePrint ? data.confluenceColor : undefined
  );
};

const confluenceRowFigures = (
  bin: OrderflowProfileBin,
  y: number,
  data: OrderflowProfilesOverlayData,
  layout: ProfileLayout,
  boundingWidth: number
): OrderflowProfileFigure[] => {
  if (!bin.isConfluence) return [];
  const out: OrderflowProfileFigure[] = [
    {
      attrs: {
        coordinates: [
          { x: layout.leftMargin, y },
          { x: boundingWidth, y },
        ],
      },
      ignoreEvent: true,
      styles: {
        color: withAlpha(data.confluenceColor, 0.82),
        dashedValue: [6, 4],
        size: 1.25,
        style: "dashed",
      },
      type: "line",
    },
  ];
  if (!layout.compact) {
    const tag =
      bin.isLvn && bin.isSinglePrint
        ? "LVN·Δ·TPO"
        : bin.isLvn
          ? "LVN·Δ"
          : "Δ·TPO";
    out.push(
      labelFigure(
        boundingWidth - 6,
        y,
        `${tag} ${bin.price.toFixed(data.pricePrecision)}`,
        data,
        data.confluenceColor,
        "right",
        9.5
      )
    );
  }
  return out;
};

const headerAndSpineFigures = (
  data: OrderflowProfilesOverlayData,
  layout: ProfileLayout,
  coordinates: readonly OverlayCoordinate[],
  boundingHeight: number
): OrderflowProfileFigure[] => {
  const out: OrderflowProfileFigure[] = [];
  const headerTitles: Readonly<Record<OrderflowProfileKey, string>> = {
    deltaProfile: layout.compact ? "Δ" : "DELTA",
    tpoProfile: "TPO",
    volumeProfile: layout.compact ? "VP" : "VOL",
  };
  const headerBorders: Readonly<Record<OrderflowProfileKey, string>> = {
    deltaProfile: data.bullColor,
    tpoProfile: data.tpoColor,
    volumeProfile: data.vpInsideColor,
  };
  for (const { key: col, startX } of layout.columns) {
    out.push(
      labelFigure(
        startX + layout.colWidth / 2,
        layout.headerY,
        headerTitles[col],
        data,
        withAlpha(headerBorders[col], 0.75),
        "center",
        layout.compact ? 8.5 : 9.5
      )
    );
  }
  if (layout.deltaX === undefined) return out;
  const visibleYs = coordinates
    .slice(0, data.bins.length)
    .map((coord) => coord.y)
    .filter((y) => Number.isFinite(y));
  const topY = Math.max(
    layout.headerY + 10,
    Math.min(...visibleYs) - layout.halfBar
  );
  const bottomY = Math.min(
    boundingHeight - 4,
    Math.max(...visibleYs) + layout.halfBar
  );
  if (bottomY > topY) {
    const spineX = layout.deltaX + layout.colWidth / 2;
    out.push({
      attrs: {
        coordinates: [
          { x: spineX, y: topY },
          { x: spineX, y: bottomY },
        ],
      },
      ignoreEvent: true,
      styles: { color: withAlpha(data.grid, 0.8), size: 1, style: "solid" },
      type: "line",
    });
  }
  return out;
};

const vpGuideFigures = (
  data: OrderflowProfilesOverlayData,
  layout: ProfileLayout,
  boundingWidth: number,
  pocY: number | null,
  vahY: number | null,
  valY: number | null
): OrderflowProfileFigure[] => {
  if (layout.vpX === undefined) return [];
  const out: OrderflowProfileFigure[] = [];
  const placedLabelYs: number[] = [];
  const canPlaceLabel = (y: number): boolean =>
    placedLabelYs.every((prevY) => Math.abs(prevY - y) >= 12);
  if (pocY !== null && data.poc !== null) {
    out.push({
      attrs: {
        coordinates: [
          { x: layout.vpX, y: pocY },
          { x: boundingWidth, y: pocY },
        ],
      },
      ignoreEvent: true,
      styles: {
        color: withAlpha(data.pocColor, 0.72),
        dashedValue: [4, 4],
        size: 1.25,
        style: "dashed",
      },
      type: "line",
    });
    if (!layout.compact) {
      placedLabelYs.push(pocY);
      out.push(
        labelFigure(
          layout.stripEndX + 6,
          pocY,
          `POC ${data.poc.toFixed(data.pricePrecision)}`,
          data,
          data.pocColor,
          "left",
          9.5
        )
      );
    }
  }
  const vaEdges: readonly (readonly [string, number | null])[] = [
    ["VAH", vahY],
    ["VAL", valY],
  ];
  for (const [tag, y] of vaEdges) {
    if (y === null) continue;
    out.push({
      attrs: {
        coordinates: [
          { x: layout.vpX, y },
          { x: boundingWidth, y },
        ],
      },
      ignoreEvent: true,
      styles: {
        color: withAlpha(data.vpInsideColor, 0.35),
        dashedValue: [3, 5],
        size: 1,
        style: "dashed",
      },
      type: "line",
    });
    if (!layout.compact && canPlaceLabel(y)) {
      placedLabelYs.push(y);
      out.push(
        labelFigure(
          layout.stripEndX + 6,
          y,
          tag,
          data,
          withAlpha(data.vpInsideColor, 0.6),
          "left",
          9
        )
      );
    }
  }
  return out;
};

const appendBinFigures = (
  figures: OrderflowProfileFigure[],
  bin: OrderflowProfileBin,
  y: number,
  data: OrderflowProfilesOverlayData,
  layout: ProfileLayout,
  boundingWidth: number
): void => {
  const top = y - layout.halfBar;
  const vp = vpBarFigure(bin, top, data, layout);
  if (vp !== null) figures.push(vp);
  const delta = deltaBarFigure(bin, top, data, layout);
  if (delta !== null) figures.push(delta);
  const tpo = tpoBarFigure(bin, top, data, layout);
  if (tpo !== null) figures.push(tpo);
  figures.push(...confluenceRowFigures(bin, y, data, layout, boundingWidth));
};

/**
 * Generates KLineCharts overlay figures for stacked Volume (WHERE), Delta (WHO),
 * and TPO (HOW LONG) profiles. `coordinates[i]` maps 1:1 to `data.bins[i]` so all
 * bars stay pixel-locked to the live price scale during zoom and pan.
 */
export const orderflowProfilesFigures = (
  coordinates: readonly OverlayCoordinate[],
  extendData: unknown,
  bounding: OverlayBounding
): readonly OrderflowProfileFigure[] => {
  if (
    !isOverlayData(extendData) ||
    bounding.width <= 0 ||
    bounding.height <= 0 ||
    coordinates.length < extendData.bins.length
  )
    return [];

  const data = extendData;
  const layout = buildProfileLayout(data, coordinates, bounding.width);
  if (layout === null) return [];

  const figures = headerAndSpineFigures(
    data,
    layout,
    coordinates,
    bounding.height
  );
  let pocY: number | null = null;
  let vahY: number | null = null;
  let valY: number | null = null;

  data.bins.forEach((bin, index) => {
    const coord = coordinates[index];
    if (
      coord === undefined ||
      !Number.isFinite(coord.y) ||
      coord.y < layout.headerY + 10 + layout.halfBar ||
      coord.y > bounding.height - 2
    )
      return;
    if (bin.isPoc) pocY = coord.y;
    if (data.vah !== null && bin.price === data.vah) vahY = coord.y;
    if (data.val !== null && bin.price === data.val) valY = coord.y;
    appendBinFigures(figures, bin, coord.y, data, layout, bounding.width);
  });

  figures.push(
    ...vpGuideFigures(data, layout, bounding.width, pocY, vahY, valY)
  );
  return figures;
};
