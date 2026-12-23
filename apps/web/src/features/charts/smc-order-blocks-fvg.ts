import {
  allFiniteCandles,
  itemAt,
  type StructureBar,
  volatilityScale,
} from "./structure-primitives.ts";

// Study #2: Smart Money Concepts (SMC) Order Blocks, Breaker flips, and
// Fair Value Gaps (FVG) detector (quants.md #2). Display & research only.

export type ZoneDirection = "bullish" | "bearish";
// partial: price entered the gap. filled: price traded through the whole gap.
export type FvgStatus = "open" | "partial" | "filled";
// tested: price returned to the block and it held. breaker: price closed through
// the block, so its role flips. invalidated: price closed back through the breaker.
export type OrderBlockStatus = "fresh" | "tested" | "breaker" | "invalidated";

export type FairValueGap = Readonly<{
  id: string;
  direction: ZoneDirection;
  startIndex: number;
  timestamp: number;
  low: number;
  high: number;
  midpoint: number;
  gapSize: number;
  status: FvgStatus;
  filledIndex: number | null;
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
  status: OrderBlockStatus;
  testedIndex: number | null;
  brokenIndex: number | null;
  invalidatedIndex: number | null;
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

/** An order block still counts as support or resistance until price closes through it. */
export const isActiveOrderBlock = (block: OrderBlock): boolean =>
  block.status === "fresh" || block.status === "tested";

export type SmcOptions = Readonly<{
  minGapAtr?: number;
  impulseAtr?: number;
  lookbackForOb?: number;
}>;

const evaluateFvg = (
  candles: readonly StructureBar[],
  startIndex: number,
  direction: ZoneDirection,
  low: number,
  high: number
): Pick<FairValueGap, "filledIndex" | "status"> => {
  let touched = false;
  for (let j = startIndex + 1; j < candles.length; j += 1) {
    const bar = itemAt(candles, j);
    if (direction === "bullish" ? bar.low <= low : bar.high >= high)
      return { filledIndex: j, status: "filled" };
    if (direction === "bullish" ? bar.low <= high : bar.high >= low)
      touched = true;
  }
  return { filledIndex: null, status: touched ? "partial" : "open" };
};

const detectFvgs = (
  candles: readonly StructureBar[],
  scale: readonly number[],
  minGapAtr: number
): FairValueGap[] => {
  const gaps: FairValueGap[] = [];
  for (let i = 2; i < candles.length; i += 1) {
    const left = itemAt(candles, i - 2);
    const right = itemAt(candles, i);
    const threshold = itemAt(scale, i - 1) * minGapAtr;

    if (left.high < right.low) {
      const gapSize = right.low - left.high;
      if (gapSize >= threshold) {
        const evaluated = evaluateFvg(
          candles,
          i,
          "bullish",
          left.high,
          right.low
        );
        gaps.push({
          ...evaluated,
          direction: "bullish",
          gapSize,
          high: right.low,
          id: `fvg-bull-${i}`,
          low: left.high,
          midpoint: (left.high + right.low) / 2,
          startIndex: i - 1,
          timestamp: itemAt(candles, i - 1).timestamp,
        });
      }
    } else if (left.low > right.high) {
      const gapSize = left.low - right.high;
      if (gapSize >= threshold) {
        const evaluated = evaluateFvg(
          candles,
          i,
          "bearish",
          right.high,
          left.low
        );
        gaps.push({
          ...evaluated,
          direction: "bearish",
          gapSize,
          high: left.low,
          id: `fvg-bear-${i}`,
          low: right.high,
          midpoint: (right.high + left.low) / 2,
          startIndex: i - 1,
          timestamp: itemAt(candles, i - 1).timestamp,
        });
      }
    }
  }
  return gaps;
};

const evaluateOrderBlock = (
  candles: readonly StructureBar[],
  displacementIndex: number,
  direction: ZoneDirection,
  low: number,
  high: number
): Pick<
  OrderBlock,
  "brokenIndex" | "invalidatedIndex" | "status" | "testedIndex"
> => {
  const bullish = direction === "bullish";
  let testedIndex: number | null = null;
  let brokenIndex: number | null = null;
  for (let j = displacementIndex + 1; j < candles.length; j += 1) {
    const bar = itemAt(candles, j);
    const closedBelow = bar.close < low;
    const closedAbove = bar.close > high;
    if (brokenIndex !== null) {
      if (bullish ? closedAbove : closedBelow)
        return {
          brokenIndex,
          invalidatedIndex: j,
          status: "invalidated",
          testedIndex,
        };
      continue;
    }
    if (bullish ? closedBelow : closedAbove) brokenIndex = j;
    else if (testedIndex === null && bar.low <= high && bar.high >= low)
      testedIndex = j;
  }
  if (brokenIndex !== null)
    return {
      brokenIndex,
      invalidatedIndex: null,
      status: "breaker",
      testedIndex,
    };
  return {
    brokenIndex,
    invalidatedIndex: null,
    status: testedIndex === null ? "fresh" : "tested",
    testedIndex,
  };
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
  scale: readonly number[],
  impulseAtr: number,
  lookback: number
): OrderBlock[] => {
  const blocks: OrderBlock[] = [];
  const usedBars = new Set<number>();

  for (let i = 3; i < candles.length; i += 1) {
    const bar = itemAt(candles, i);
    const body = Math.abs(bar.close - bar.open);
    if (body === 0 || body < itemAt(scale, i) * impulseAtr) continue;

    const direction: ZoneDirection =
      bar.close > bar.open ? "bullish" : "bearish";
    if (!breaksPriorRange(candles, i, direction)) continue;

    const obIndex = findOpposingCandle(candles, i, direction, lookback);
    if (obIndex === null || usedBars.has(obIndex)) continue;
    usedBars.add(obIndex);

    const obBar = itemAt(candles, obIndex);
    blocks.push({
      ...evaluateOrderBlock(candles, i, direction, obBar.low, obBar.high),
      barIndex: obIndex,
      bodyBottom: Math.min(obBar.open, obBar.close),
      bodyTop: Math.max(obBar.open, obBar.close),
      direction,
      displacementIndex: i,
      high: obBar.high,
      id: `ob-${direction === "bullish" ? "bull" : "bear"}-${obIndex}`,
      low: obBar.low,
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

  const scale = volatilityScale(candles);
  const fairValueGaps = detectFvgs(candles, scale, options.minGapAtr ?? 0.15);
  const orderBlocks = detectOrderBlocks(
    candles,
    scale,
    options.impulseAtr ?? 1.1,
    options.lookbackForOb ?? 3
  );

  return {
    activeBearFvgCount: fairValueGaps.filter(
      (g) => g.direction === "bearish" && g.status !== "filled"
    ).length,
    activeBearObCount: orderBlocks.filter(
      (b) => b.direction === "bearish" && isActiveOrderBlock(b)
    ).length,
    activeBullFvgCount: fairValueGaps.filter(
      (g) => g.direction === "bullish" && g.status !== "filled"
    ).length,
    activeBullObCount: orderBlocks.filter(
      (b) => b.direction === "bullish" && isActiveOrderBlock(b)
    ).length,
    fairValueGaps,
    orderBlocks,
    tradingAuthority: false,
  };
};
