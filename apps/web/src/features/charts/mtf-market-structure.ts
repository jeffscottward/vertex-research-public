import {
  allFiniteCandles,
  detectSwingPivots,
  inferTimeframeLabels,
  itemAt,
  type ResampledBar,
  resampleHigherTimeframe,
  type StructureBar,
  type SwingPivot,
} from "./structure-primitives.ts";

// Study #1: Multi-Timeframe (MTF) Market Structure detector (quants.md #1).
// Detects HH/HL/LH/LL swing labels, BOS (Break of Structure), CHoCH (Change of
// Character), and LTF/MTF/HTF directional alignment. Display & research only.

export type StructureTier = "ltf" | "mtf" | "htf";
export type StructureBias = "bullish" | "bearish" | "ranging";
export type SwingStructureLabel = "HH" | "LH" | "HL" | "LL";
export type StructureBreakKind = "BOS" | "CHoCH";
export type MtfAlignment =
  | "aligned_bullish"
  | "aligned_bearish"
  | "mixed"
  | "insufficient";

export type LabeledSwing = Readonly<{
  tier: StructureTier;
  label: SwingStructureLabel;
  kind: "high" | "low";
  barIndex: number;
  timestamp: number;
  price: number;
}>;

export type StructureBreak = Readonly<{
  tier: StructureTier;
  kind: StructureBreakKind;
  direction: "bullish" | "bearish";
  pivotIndex: number;
  breakIndex: number;
  price: number;
  timestamp: number;
}>;

export type TimeframeStructure = Readonly<{
  tier: StructureTier;
  label: string;
  bias: StructureBias;
  lastBreakKind: StructureBreakKind | null;
  swings: readonly LabeledSwing[];
  breaks: readonly StructureBreak[];
}>;

export type MtfMarketStructureResult = Readonly<{
  tradingAuthority: false;
  ltf: TimeframeStructure;
  mtf: TimeframeStructure;
  htf: TimeframeStructure;
  alignment: MtfAlignment;
  confluenceScore: number;
}>;

export type MtfStructureOptions = Readonly<{
  leftBars?: number;
  rightBars?: number;
  mtfMultiplier?: number;
  htfMultiplier?: number;
  mtfCandles?: readonly StructureBar[];
  htfCandles?: readonly StructureBar[];
}>;

type TierBar = Readonly<{
  open: number;
  high: number;
  low: number;
  close: number;
  timestamp: number;
  baseHighIndex: number;
  baseLowIndex: number;
  baseEndIndex: number;
}>;

const nearestBaseIndex = (
  candles: readonly StructureBar[],
  timestamp: number
): number => {
  let best = 0;
  let bestDiff = Math.abs(itemAt(candles, 0).timestamp - timestamp);
  for (let i = 1; i < candles.length; i += 1) {
    const diff = Math.abs(itemAt(candles, i).timestamp - timestamp);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
};

const toTierBarsFromBase = (candles: readonly StructureBar[]): TierBar[] =>
  candles.map((bar, index) => ({
    baseEndIndex: index,
    baseHighIndex: index,
    baseLowIndex: index,
    close: bar.close,
    high: bar.high,
    low: bar.low,
    open: bar.open,
    timestamp: bar.timestamp,
  }));

const toTierBarsFromResampled = (bars: readonly ResampledBar[]): TierBar[] =>
  bars.map((bar) => ({
    baseEndIndex: bar.endIndex,
    baseHighIndex: bar.highIndex,
    baseLowIndex: bar.lowIndex,
    close: bar.close,
    high: bar.high,
    low: bar.low,
    open: bar.open,
    timestamp: bar.timestamp,
  }));

const toTierBarsFromExternal = (
  external: readonly StructureBar[],
  base: readonly StructureBar[]
): TierBar[] =>
  external.map((bar) => {
    const mapped = nearestBaseIndex(base, bar.timestamp);
    return {
      baseEndIndex: mapped,
      baseHighIndex: mapped,
      baseLowIndex: mapped,
      close: bar.close,
      high: bar.high,
      low: bar.low,
      open: bar.open,
      timestamp: bar.timestamp,
    };
  });

const toStructureBars = (bars: readonly TierBar[]): StructureBar[] =>
  bars.map((bar, index) => ({
    close: bar.close,
    high: bar.high,
    id: `tier-${index}`,
    low: bar.low,
    open: bar.open,
    timestamp: bar.timestamp,
  }));

const labelSwings = (
  tier: StructureTier,
  pivots: readonly SwingPivot[],
  bars: readonly TierBar[]
): LabeledSwing[] => {
  const labeled: LabeledSwing[] = [];
  let prevHigh: number | null = null;
  let prevLow: number | null = null;

  for (const pivot of pivots) {
    const tierBar = itemAt(bars, pivot.barIndex);
    if (pivot.kind === "high") {
      if (prevHigh !== null) {
        labeled.push({
          barIndex: tierBar.baseHighIndex,
          kind: "high",
          label: pivot.price > prevHigh ? "HH" : "LH",
          price: pivot.price,
          tier,
          timestamp: pivot.timestamp,
        });
      }
      prevHigh = pivot.price;
    } else {
      if (prevLow !== null) {
        labeled.push({
          barIndex: tierBar.baseLowIndex,
          kind: "low",
          label: pivot.price > prevLow ? "HL" : "LL",
          price: pivot.price,
          tier,
          timestamp: pivot.timestamp,
        });
      }
      prevLow = pivot.price;
    }
  }
  return labeled;
};

interface BreakScanState {
  bias: StructureBias;
  lastHigh: { baseIndex: number; price: number; broken: boolean } | null;
  lastLow: { baseIndex: number; price: number; broken: boolean } | null;
}

const evaluateBarBreaks = (
  tier: StructureTier,
  bar: TierBar,
  state: BreakScanState,
  breaks: StructureBreak[]
): void => {
  if (
    state.lastHigh !== null &&
    !state.lastHigh.broken &&
    bar.close > state.lastHigh.price
  ) {
    const kind: StructureBreakKind = state.bias === "bearish" ? "CHoCH" : "BOS";
    breaks.push({
      breakIndex: bar.baseEndIndex,
      direction: "bullish",
      kind,
      pivotIndex: state.lastHigh.baseIndex,
      price: state.lastHigh.price,
      tier,
      timestamp: bar.timestamp,
    });
    state.lastHigh.broken = true;
    state.bias = "bullish";
  }
  if (
    state.lastLow !== null &&
    !state.lastLow.broken &&
    bar.close < state.lastLow.price
  ) {
    const kind: StructureBreakKind = state.bias === "bullish" ? "CHoCH" : "BOS";
    breaks.push({
      breakIndex: bar.baseEndIndex,
      direction: "bearish",
      kind,
      pivotIndex: state.lastLow.baseIndex,
      price: state.lastLow.price,
      tier,
      timestamp: bar.timestamp,
    });
    state.lastLow.broken = true;
    state.bias = "bearish";
  }
};

const analyzeTier = (
  tier: StructureTier,
  label: string,
  bars: readonly TierBar[],
  leftBars: number,
  rightBars: number
): TimeframeStructure => {
  const display = toStructureBars(bars);
  const pivots = detectSwingPivots(display, leftBars, rightBars);
  const swings = labelSwings(tier, pivots, bars);
  const pivotsByConfirm = new Map<number, SwingPivot[]>();
  for (const pivot of pivots) {
    const confirmAt = pivot.barIndex + rightBars;
    const list = pivotsByConfirm.get(confirmAt) ?? [];
    list.push(pivot);
    pivotsByConfirm.set(confirmAt, list);
  }

  const state: BreakScanState = {
    bias: "ranging",
    lastHigh: null,
    lastLow: null,
  };
  const breaks: StructureBreak[] = [];

  for (let i = 0; i < bars.length; i += 1) {
    const confirmed = pivotsByConfirm.get(i);
    if (confirmed !== undefined) {
      for (const pivot of confirmed) {
        const tierBar = itemAt(bars, pivot.barIndex);
        if (pivot.kind === "high") {
          state.lastHigh = {
            baseIndex: tierBar.baseHighIndex,
            broken: false,
            price: pivot.price,
          };
        } else {
          state.lastLow = {
            baseIndex: tierBar.baseLowIndex,
            broken: false,
            price: pivot.price,
          };
        }
      }
    }
    evaluateBarBreaks(tier, itemAt(bars, i), state, breaks);
  }

  const lastBreak = breaks.at(-1);
  return {
    bias: state.bias,
    breaks,
    label,
    lastBreakKind: lastBreak?.kind ?? null,
    swings,
    tier,
  };
};

const summarizeAlignment = (
  tiers: readonly TimeframeStructure[]
): Readonly<{ alignment: MtfAlignment; confluenceScore: number }> => {
  const directional = tiers.filter((t) => t.bias !== "ranging");
  if (directional.length < 2) {
    return {
      alignment: "insufficient",
      confluenceScore: Math.round((directional.length / tiers.length) * 100),
    };
  }
  const bullCount = directional.filter((t) => t.bias === "bullish").length;
  const bearCount = directional.filter((t) => t.bias === "bearish").length;
  if (bullCount === directional.length) {
    return {
      alignment: "aligned_bullish",
      confluenceScore: Math.round((bullCount / tiers.length) * 100),
    };
  }
  if (bearCount === directional.length) {
    return {
      alignment: "aligned_bearish",
      confluenceScore: Math.round((bearCount / tiers.length) * 100),
    };
  }
  const majority = Math.max(bullCount, bearCount);
  return {
    alignment: "mixed",
    confluenceScore: Math.round((majority / tiers.length) * 100),
  };
};

const emptyTier = (tier: StructureTier, label: string): TimeframeStructure => ({
  bias: "ranging",
  breaks: [],
  label,
  lastBreakKind: null,
  swings: [],
  tier,
});

export const detectMtfMarketStructure = (
  candles: readonly StructureBar[],
  options: MtfStructureOptions = {}
): MtfMarketStructureResult => {
  const labels = inferTimeframeLabels(candles);
  if (!allFiniteCandles(candles)) {
    return {
      alignment: "insufficient",
      confluenceScore: 0,
      htf: emptyTier("htf", labels.htf),
      ltf: emptyTier("ltf", labels.ltf),
      mtf: emptyTier("mtf", labels.mtf),
      tradingAuthority: false,
    };
  }

  const leftBars = options.leftBars ?? 2;
  const rightBars = options.rightBars ?? 2;
  const ltfBars = toTierBarsFromBase(candles);
  const mtfBars =
    options.mtfCandles !== undefined && allFiniteCandles(options.mtfCandles)
      ? toTierBarsFromExternal(options.mtfCandles, candles)
      : toTierBarsFromResampled(
          resampleHigherTimeframe(
            candles,
            options.mtfMultiplier ?? labels.mtfMultiplier
          )
        );
  const htfBars =
    options.htfCandles !== undefined && allFiniteCandles(options.htfCandles)
      ? toTierBarsFromExternal(options.htfCandles, candles)
      : toTierBarsFromResampled(
          resampleHigherTimeframe(
            candles,
            options.htfMultiplier ?? labels.htfMultiplier
          )
        );
  const ltf = analyzeTier("ltf", labels.ltf, ltfBars, leftBars, rightBars);
  const mtf = analyzeTier("mtf", labels.mtf, mtfBars, leftBars, rightBars);
  const htf = analyzeTier("htf", labels.htf, htfBars, leftBars, rightBars);
  const { alignment, confluenceScore } = summarizeAlignment([ltf, mtf, htf]);

  return {
    alignment,
    confluenceScore,
    htf,
    ltf,
    mtf,
    tradingAuthority: false,
  };
};
