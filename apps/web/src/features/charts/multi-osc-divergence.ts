import { macd, stochastic } from "./indicator-math.ts";
import {
  allFiniteCandles,
  cciSeries,
  detectSwingPivots,
  itemAt,
  obvSeries,
  rsiSeries,
  type StructureBar,
  type SwingPivot,
} from "./structure-primitives.ts";

// Study #12: Multi-Oscillator Divergence detector (quants.md #12).
// Compares price swing pivots against 4 independent oscillators:
// RSI (14), MACD histogram (12,26,9), Stochastic %K (14,3), and OBV
// (or CCI-20 fallback when the feed carries no volume).
// Display & research only: never trading authority or order inputs.

export type OscillatorKind = "RSI" | "MACD" | "Stoch" | "OBV" | "CCI";
export type DivergenceDirection = "bullish" | "bearish";
export type DivergenceKind = "regular" | "hidden";
export type DivergenceTier = "single" | "multi" | "strong";

export type DivergenceSignal = Readonly<{
  id: string;
  direction: DivergenceDirection;
  kind: DivergenceKind;
  startIndex: number;
  endIndex: number;
  startTimestamp: number;
  endTimestamp: number;
  startPrice: number;
  endPrice: number;
  oscillators: readonly OscillatorKind[];
  confirmations: number;
  tier: DivergenceTier;
}>;

export type MultiOscDivergenceResult = Readonly<{
  tradingAuthority: false;
  volumeOscillator: "OBV" | "CCI";
  divergences: readonly DivergenceSignal[];
  multiConfluenceCount: number;
}>;

export type MultiOscDivergenceOptions = Readonly<{
  leftBars?: number;
  rightBars?: number;
  minSeparationBars?: number;
  maxSeparationBars?: number;
  minConfirmations?: number;
}>;

type OscSeriesMap = readonly Readonly<{
  kind: OscillatorKind;
  values: readonly (number | null)[];
}>[];

const checkOscillatorDivergence = (
  values: readonly (number | null)[],
  p1: SwingPivot,
  p2: SwingPivot,
  direction: DivergenceDirection,
  kind: DivergenceKind
): boolean => {
  const v1 = values[p1.barIndex];
  const v2 = values[p2.barIndex];
  if (typeof v1 !== "number" || typeof v2 !== "number") return false;
  if (direction === "bullish") {
    return kind === "regular" ? v2 > v1 : v2 < v1;
  }
  return kind === "regular" ? v2 < v1 : v2 > v1;
};

const classifyPair = (
  p1: SwingPivot,
  p2: SwingPivot
): Readonly<{
  direction: DivergenceDirection;
  kind: DivergenceKind;
}> | null => {
  if (p1.kind === "low") {
    if (p2.price < p1.price) return { direction: "bullish", kind: "regular" };
    if (p2.price > p1.price) return { direction: "bullish", kind: "hidden" };
    return null;
  }
  if (p2.price > p1.price) return { direction: "bearish", kind: "regular" };
  if (p2.price < p1.price) return { direction: "bearish", kind: "hidden" };
  return null;
};

/**
 * The nearest earlier pivot at least `minSep` bars before `p2`. Pivots closer
 * than that are skipped, unless one is more extreme than `p2`: then `p2` is only
 * a wobble inside that swing and starts no comparison of its own.
 */
const findReferencePivot = (
  pivots: readonly SwingPivot[],
  index: number,
  minSep: number,
  maxSep: number
): SwingPivot | null => {
  const p2 = itemAt(pivots, index);
  for (let i = index - 1; i >= 0; i -= 1) {
    const p1 = itemAt(pivots, i);
    const span = p2.barIndex - p1.barIndex;
    if (span > maxSep) return null;
    if (span >= minSep) return p1;
    if (p2.kind === "low" ? p1.price < p2.price : p1.price > p2.price)
      return null;
  }
  return null;
};

const scanKindPivots = (
  pivots: readonly SwingPivot[],
  oscillators: OscSeriesMap,
  minSep: number,
  maxSep: number,
  minConfirmations: number
): DivergenceSignal[] => {
  const signals: DivergenceSignal[] = [];
  for (let i = 1; i < pivots.length; i += 1) {
    const p2 = itemAt(pivots, i);
    const p1 = findReferencePivot(pivots, i, minSep, maxSep);
    if (p1 === null) continue;

    const candidate = classifyPair(p1, p2);
    if (candidate === null) continue;

    const matched: OscillatorKind[] = [];
    for (const osc of oscillators) {
      if (
        checkOscillatorDivergence(
          osc.values,
          p1,
          p2,
          candidate.direction,
          candidate.kind
        )
      ) {
        matched.push(osc.kind);
      }
    }
    if (matched.length < minConfirmations) continue;

    const tier: DivergenceTier =
      matched.length >= 3
        ? "strong"
        : matched.length === 2
          ? "multi"
          : "single";

    signals.push({
      confirmations: matched.length,
      direction: candidate.direction,
      endIndex: p2.barIndex,
      endPrice: p2.price,
      endTimestamp: p2.timestamp,
      id: `div-${candidate.direction}-${candidate.kind}-${p2.barIndex}`,
      kind: candidate.kind,
      oscillators: matched,
      startIndex: p1.barIndex,
      startPrice: p1.price,
      startTimestamp: p1.timestamp,
      tier,
    });
  }
  return signals;
};

export const detectMultiOscDivergence = (
  candles: readonly StructureBar[],
  options: MultiOscDivergenceOptions = {}
): MultiOscDivergenceResult => {
  if (!allFiniteCandles(candles) || candles.length < 20) {
    return {
      divergences: [],
      multiConfluenceCount: 0,
      tradingAuthority: false,
      volumeOscillator: "CCI",
    };
  }

  const closes = candles.map((bar) => bar.close);
  const highs = candles.map((bar) => bar.high);
  const lows = candles.map((bar) => bar.low);

  const rsi = rsiSeries(closes, 14);
  const macdHist = macd(closes, 12, 26, 9).histogram;
  const stochK = stochastic(
    { close: closes, high: highs, low: lows },
    14,
    3,
    3
  ).k;
  const obv = obvSeries(candles);
  const volumeOscillator: "OBV" | "CCI" = obv === null ? "CCI" : "OBV";
  const fourthSeries: readonly (number | null)[] =
    obv === null ? cciSeries(candles, 20) : obv;

  const oscillators: OscSeriesMap = [
    { kind: "RSI", values: rsi },
    { kind: "MACD", values: macdHist },
    { kind: "Stoch", values: stochK },
    { kind: volumeOscillator, values: fourthSeries },
  ];

  const pivots = detectSwingPivots(
    candles,
    options.leftBars ?? 2,
    options.rightBars ?? 2
  );
  const lowsOnly = pivots.filter((p) => p.kind === "low");
  const highsOnly = pivots.filter((p) => p.kind === "high");

  const minSep = options.minSeparationBars ?? 4;
  const maxSep = options.maxSeparationBars ?? 60;
  const minConfirmations = options.minConfirmations ?? 2;

  const divergences = [
    ...scanKindPivots(lowsOnly, oscillators, minSep, maxSep, minConfirmations),
    ...scanKindPivots(highsOnly, oscillators, minSep, maxSep, minConfirmations),
  ].sort((a, b) => a.endIndex - b.endIndex);

  return {
    divergences,
    multiConfluenceCount: divergences.filter((d) => d.confirmations >= 2)
      .length,
    tradingAuthority: false,
    volumeOscillator,
  };
};
