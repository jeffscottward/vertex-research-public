import {
  allFiniteCandles,
  detectSwingPivots,
  itemAt,
  positiveVolume,
  type StructureBar,
  type SwingPivot,
  volatilityScale,
} from "./structure-primitives.ts";

// Study #3: Liquidity Sweep Detector (quants.md #3).
// Walks the bars in time order: each bar is first tested against the open pools
// (stop-hunt wick sweep or close-through break), and only then do the swing pivots it
// confirms open a pool or join one as Equal Highs (EQH) / Equal Lows (EQL). A sweep
// or break can therefore never be taken back by a later bar.
// Display & research only: never trading authority or order inputs.

export type LiquiditySide = "buy_side" | "sell_side";
export type PoolStatus = "unswept" | "swept" | "broken";
export type SweepDirection = "bullish" | "bearish";
export type SweepQuality = "high" | "standard";

export type LiquidityPool = Readonly<{
  id: string;
  side: LiquiditySide;
  status: PoolStatus;
  price: number;
  startIndex: number;
  lastTouchIndex: number;
  touches: number;
  equalLevel: boolean;
  sweptIndex: number | null;
  brokenIndex: number | null;
}>;

export type LiquiditySweepEvent = Readonly<{
  id: string;
  direction: SweepDirection;
  poolId: string;
  barIndex: number;
  timestamp: number;
  levelPrice: number;
  wickPrice: number;
  closePrice: number;
  equalLevel: boolean;
  quality: SweepQuality;
}>;

export type LiquiditySweepResult = Readonly<{
  tradingAuthority: false;
  pools: readonly LiquidityPool[];
  sweeps: readonly LiquiditySweepEvent[];
  unsweptBuySideCount: number;
  unsweptSellSideCount: number;
}>;

export type LiquiditySweepOptions = Readonly<{
  leftBars?: number;
  rightBars?: number;
  toleranceAtr?: number;
  minWickAtr?: number;
}>;

interface ActivePool {
  brokenIndex: number | null;
  id: string;
  lastTouchIndex: number;
  price: number;
  side: LiquiditySide;
  startIndex: number;
  status: PoolStatus;
  sweptIndex: number | null;
  touches: number;
}

const avgVolumeBefore = (
  candles: readonly StructureBar[],
  index: number
): number => {
  const start = Math.max(0, index - 20);
  let sum = 0;
  let count = 0;
  for (let i = start; i < index; i += 1) {
    const vol = positiveVolume(itemAt(candles, i).volume);
    if (vol > 0) {
      sum += vol;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
};

const classifySweepQuality = (
  candles: readonly StructureBar[],
  barIndex: number,
  side: LiquiditySide,
  equalLevel: boolean
): SweepQuality => {
  if (equalLevel) return "high";
  const bar = itemAt(candles, barIndex);
  const range = bar.high - bar.low;
  const wick =
    side === "buy_side"
      ? bar.high - Math.max(bar.open, bar.close)
      : Math.min(bar.open, bar.close) - bar.low;
  if (wick / range >= 0.45) return "high";
  const vol = positiveVolume(bar.volume);
  const avgVol = avgVolumeBefore(candles, barIndex);
  if (avgVol > 0 && vol >= avgVol * 1.3) return "high";
  return "standard";
};

const evaluatePoolAtBar = (
  candles: readonly StructureBar[],
  pool: ActivePool,
  barIndex: number,
  minPen: number
): LiquiditySweepEvent | null => {
  const bar = itemAt(candles, barIndex);
  const equalLevel = pool.touches >= 2;
  if (pool.side === "buy_side") {
    if (bar.close > pool.price) {
      pool.status = "broken";
      pool.brokenIndex = barIndex;
      return null;
    }
    if (bar.high > pool.price && bar.high - pool.price >= minPen) {
      pool.status = "swept";
      pool.sweptIndex = barIndex;
      return {
        barIndex,
        closePrice: bar.close,
        direction: "bearish",
        equalLevel,
        id: `swp-bear-${barIndex}-${pool.id}`,
        levelPrice: pool.price,
        poolId: pool.id,
        quality: classifySweepQuality(
          candles,
          barIndex,
          "buy_side",
          equalLevel
        ),
        timestamp: bar.timestamp,
        wickPrice: bar.high,
      };
    }
    return null;
  }
  if (bar.close < pool.price) {
    pool.status = "broken";
    pool.brokenIndex = barIndex;
    return null;
  }
  if (bar.low < pool.price && pool.price - bar.low >= minPen) {
    pool.status = "swept";
    pool.sweptIndex = barIndex;
    return {
      barIndex,
      closePrice: bar.close,
      direction: "bullish",
      equalLevel,
      id: `swp-bull-${barIndex}-${pool.id}`,
      levelPrice: pool.price,
      poolId: pool.id,
      quality: classifySweepQuality(candles, barIndex, "sell_side", equalLevel),
      timestamp: bar.timestamp,
      wickPrice: bar.low,
    };
  }
  return null;
};

const registerPivot = (
  pools: ActivePool[],
  openPools: ActivePool[],
  pivot: SwingPivot,
  tolerance: number
): void => {
  const side: LiquiditySide = pivot.kind === "high" ? "buy_side" : "sell_side";
  const match = openPools.find(
    (pool) =>
      pool.side === side && Math.abs(pool.price - pivot.price) <= tolerance
  );
  if (match === undefined) {
    const opened: ActivePool = {
      brokenIndex: null,
      id: `liq-${side === "buy_side" ? "bsl" : "ssl"}-${pools.length}`,
      lastTouchIndex: pivot.barIndex,
      price: pivot.price,
      side,
      startIndex: pivot.barIndex,
      status: "unswept",
      sweptIndex: null,
      touches: 1,
    };
    pools.push(opened);
    openPools.push(opened);
  } else {
    match.price =
      side === "buy_side"
        ? Math.max(match.price, pivot.price)
        : Math.min(match.price, pivot.price);
    match.lastTouchIndex = pivot.barIndex;
    match.touches += 1;
  }
};

export const detectLiquiditySweeps = (
  candles: readonly StructureBar[],
  options: LiquiditySweepOptions = {}
): LiquiditySweepResult => {
  if (!allFiniteCandles(candles) || candles.length < 5) {
    return {
      pools: [],
      sweeps: [],
      tradingAuthority: false,
      unsweptBuySideCount: 0,
      unsweptSellSideCount: 0,
    };
  }

  const leftBars = options.leftBars ?? 2;
  const rightBars = options.rightBars ?? 2;
  const toleranceAtr = options.toleranceAtr ?? 0.25;
  const minWickAtr = options.minWickAtr ?? 0.08;
  const scale = volatilityScale(candles);
  const pivots = detectSwingPivots(candles, leftBars, rightBars);

  const allPools: ActivePool[] = [];
  let openPools: ActivePool[] = [];
  const sweeps: LiquiditySweepEvent[] = [];
  let nextPivot = 0;

  for (let i = 0; i < candles.length; i += 1) {
    const minPen = itemAt(scale, i) * minWickAtr;
    for (const pool of openPools) {
      const sweep = evaluatePoolAtBar(candles, pool, i, minPen);
      if (sweep !== null) sweeps.push(sweep);
    }
    openPools = openPools.filter((pool) => pool.status === "unswept");
    while (nextPivot < pivots.length) {
      const pivot = itemAt(pivots, nextPivot);
      if (pivot.barIndex + rightBars > i) break;
      const tolerance = itemAt(scale, pivot.barIndex) * toleranceAtr;
      registerPivot(allPools, openPools, pivot, tolerance);
      nextPivot += 1;
    }
  }

  const pools: LiquidityPool[] = allPools.map((pool) => ({
    brokenIndex: pool.brokenIndex,
    equalLevel: pool.touches >= 2,
    id: pool.id,
    lastTouchIndex: pool.lastTouchIndex,
    price: pool.price,
    side: pool.side,
    startIndex: pool.startIndex,
    status: pool.status,
    sweptIndex: pool.sweptIndex,
    touches: pool.touches,
  }));

  return {
    pools,
    sweeps,
    tradingAuthority: false,
    unsweptBuySideCount: pools.filter(
      (p) => p.side === "buy_side" && p.status === "unswept"
    ).length,
    unsweptSellSideCount: pools.filter(
      (p) => p.side === "sell_side" && p.status === "unswept"
    ).length,
  };
};
