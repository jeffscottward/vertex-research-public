import {
  allFiniteCandles,
  atrAt,
  atrValues,
  itemAt,
  medianBarRange,
  type StructureBar,
} from "./structure-primitives.ts";

// Study #2: Smart Money Concepts (SMC) Order Blocks, Breaker flips, and
// Fair Value Gaps (FVG) detector (quants.md #2). Display & research only.

export type ZoneDirection = "bullish" | "bearish";
export type FvgMitigationStatus = "unmitigated" | "partial" | "mitigated";
export type ObMitigationStatus = "unmitigated" | "mitigated";

export type FairValueGap = Readonly<{
  id: string;
  direction: ZoneDirection;
  startIndex: number;
  timestamp: number;
  low: number;
  high: number;
  midpoint: number;
  gapSize: number;
  status: FvgMitigationStatus;
  mitigatedIndex: number | null;
}>;

export type OrderBlock = Readonly<{
  id: string;
  direction: ZoneDirection;
  barIndex: number;
  displacementIndex: number;
  timestamp: number;
  low: number;
  high: number;
  bodyTop: number;
  bodyBottom: number;
  status: ObMitigationStatus;
  mitigatedIndex: number | null;
  isBreaker: boolean;
}>;

export type SmcOrderBlocksFvgResult = Readonly<{
  tradingAuthority: false;
  orderBlocks: readonly OrderBlock[];
  fairValueGaps: readonly FairValueGap[];
  activeBullObCount: number;
  activeBearObCount: number;
  activeBullFvgCount: number;
  activeBearFvgCount: number;
}>;

export type SmcOptions = Readonly<{
  minGapAtr?: number;
  impulseAtr?: number;
  lookbackForOb?: number;
}>;

const evaluateFvgMitigation = (
  candles: readonly StructureBar[],
  startIndex: number,
  direction: ZoneDirection,
  low: number,
  high: number
): Readonly<{ status: FvgMitigationStatus; mitigatedIndex: number | null }> => {
  let touched = false;
  for (let j = startIndex + 1; j < candles.length; j += 1) {
    const bar = itemAt(candles, j);
    if (direction === "bullish") {
      if (bar.close < low) return { mitigatedIndex: j, status: "mitigated" };
      if (bar.low <= high) touched = true;
    } else {
      if (bar.close > high) return { mitigatedIndex: j, status: "mitigated" };
      if (bar.high >= low) touched = true;
    }
  }
  return { mitigatedIndex: null, status: touched ? "partial" : "unmitigated" };
};

const detectFvgs = (
  candles: readonly StructureBar[],
  atrSeries: readonly (number | null)[],
  fallbackRange: number,
  minGapAtr: number
): FairValueGap[] => {
  const gaps: FairValueGap[] = [];
  for (let i = 2; i < candles.length; i += 1) {
    const left = itemAt(candles, i - 2);
    const right = itemAt(candles, i);
    const scale = atrAt(atrSeries, i - 1, fallbackRange);
    const threshold = scale * minGapAtr;

    if (left.high < right.low) {
      const gapSize = right.low - left.high;
      if (gapSize >= threshold) {
        const { status, mitigatedIndex } = evaluateFvgMitigation(
          candles,
          i,
          "bullish",
          left.high,
          right.low
        );
        gaps.push({
          direction: "bullish",
          gapSize,
          high: right.low,
          id: `fvg-bull-${i}`,
          low: left.high,
          midpoint: (left.high + right.low) / 2,
          mitigatedIndex,
          startIndex: i - 1,
          status,
          timestamp: itemAt(candles, i - 1).timestamp,
        });
      }
    } else if (left.low > right.high) {
      const gapSize = left.low - right.high;
      if (gapSize >= threshold) {
        const { status, mitigatedIndex } = evaluateFvgMitigation(
          candles,
          i,
          "bearish",
          right.high,
          left.low
        );
        gaps.push({
          direction: "bearish",
          gapSize,
          high: left.low,
          id: `fvg-bear-${i}`,
          low: right.high,
          midpoint: (right.high + left.low) / 2,
          mitigatedIndex,
          startIndex: i - 1,
          status,
          timestamp: itemAt(candles, i - 1).timestamp,
        });
      }
    }
  }
  return gaps;
};

const evaluateObMitigation = (
  candles: readonly StructureBar[],
  displacementIndex: number,
  direction: ZoneDirection,
  low: number,
  high: number
): Readonly<{
  status: ObMitigationStatus;
  mitigatedIndex: number | null;
  isBreaker: boolean;
}> => {
  for (let j = displacementIndex + 1; j < candles.length; j += 1) {
    const bar = itemAt(candles, j);
    if (direction === "bullish" && bar.close < low) {
      return { isBreaker: true, mitigatedIndex: j, status: "mitigated" };
    }
    if (direction === "bearish" && bar.close > high) {
      return { isBreaker: true, mitigatedIndex: j, status: "mitigated" };
    }
  }
  return { isBreaker: false, mitigatedIndex: null, status: "unmitigated" };
};

const findOpposingCandle = (
  candles: readonly StructureBar[],
  impulseIndex: number,
  direction: ZoneDirection,
  lookback: number
): number | null => {
  const minIdx = Math.max(0, impulseIndex - lookback);
  for (let k = impulseIndex - 1; k >= minIdx; k -= 1) {
    const bar = itemAt(candles, k);
    if (direction === "bullish" && bar.close < bar.open) return k;
    if (direction === "bearish" && bar.close > bar.open) return k;
  }
  return null;
};

const breaksPriorRange = (
  candles: readonly StructureBar[],
  index: number,
  direction: ZoneDirection
): boolean => {
  const bar = itemAt(candles, index);
  const start = Math.max(0, index - 3);
  for (let j = start; j < index; j += 1) {
    const prior = itemAt(candles, j);
    if (direction === "bullish" && bar.close <= prior.high) return false;
    if (direction === "bearish" && bar.close >= prior.low) return false;
  }
  return true;
};

const detectOrderBlocks = (
  candles: readonly StructureBar[],
  atrSeries: readonly (number | null)[],
  fallbackRange: number,
  impulseAtr: number,
  lookback: number
): OrderBlock[] => {
  const blocks: OrderBlock[] = [];
  const usedBars = new Set<number>();

  for (let i = 3; i < candles.length; i += 1) {
    const bar = itemAt(candles, i);
    const body = Math.abs(bar.close - bar.open);
    const scale = atrAt(atrSeries, i, fallbackRange);
    if (body === 0 || body < scale * impulseAtr) continue;

    const direction: ZoneDirection =
      bar.close > bar.open ? "bullish" : "bearish";
    if (!breaksPriorRange(candles, i, direction)) continue;

    const obIndex = findOpposingCandle(candles, i, direction, lookback);
    if (obIndex === null || usedBars.has(obIndex)) continue;
    usedBars.add(obIndex);

    const obBar = itemAt(candles, obIndex);
    const { status, mitigatedIndex, isBreaker } = evaluateObMitigation(
      candles,
      i,
      direction,
      obBar.low,
      obBar.high
    );
    blocks.push({
      barIndex: obIndex,
      bodyBottom: Math.min(obBar.open, obBar.close),
      bodyTop: Math.max(obBar.open, obBar.close),
      direction,
      displacementIndex: i,
      high: obBar.high,
      id: `ob-${direction === "bullish" ? "bull" : "bear"}-${obIndex}`,
      isBreaker,
      low: obBar.low,
      mitigatedIndex,
      status,
      timestamp: obBar.timestamp,
    });
  }
  return blocks;
};

export const detectSmcOrderBlocksFvg = (
  candles: readonly StructureBar[],
  options: SmcOptions = {}
): SmcOrderBlocksFvgResult => {
  if (!allFiniteCandles(candles) || candles.length < 3) {
    return {
      activeBearFvgCount: 0,
      activeBearObCount: 0,
      activeBullFvgCount: 0,
      activeBullObCount: 0,
      fairValueGaps: [],
      orderBlocks: [],
      tradingAuthority: false,
    };
  }

  const atrSeries = atrValues(candles, 14);
  const fallbackRange = medianBarRange(candles);
  const fairValueGaps = detectFvgs(
    candles,
    atrSeries,
    fallbackRange,
    options.minGapAtr ?? 0.15
  );
  const orderBlocks = detectOrderBlocks(
    candles,
    atrSeries,
    fallbackRange,
    options.impulseAtr ?? 1.1,
    options.lookbackForOb ?? 3
  );

  return {
    activeBearFvgCount: fairValueGaps.filter(
      (g) => g.direction === "bearish" && g.status !== "mitigated"
    ).length,
    activeBearObCount: orderBlocks.filter(
      (b) => b.direction === "bearish" && b.status === "unmitigated"
    ).length,
    activeBullFvgCount: fairValueGaps.filter(
      (g) => g.direction === "bullish" && g.status !== "mitigated"
    ).length,
    activeBullObCount: orderBlocks.filter(
      (b) => b.direction === "bullish" && b.status === "unmitigated"
    ).length,
    fairValueGaps,
    orderBlocks,
    tradingAuthority: false,
  };
};
