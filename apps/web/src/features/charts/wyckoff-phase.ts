import {
  allFiniteCandles,
  detectSwingPivots,
  itemAt,
  positiveVolume,
  type StructureBar,
  type SwingPivot,
  volatilityScale,
} from "./structure-primitives.ts";

// Study #7: Wyckoff Phase Mapper (quants.md #7).
// Maps Accumulation / Distribution trading ranges, schematic events
// (SC/BC, AR, ST, Spring/UTAD, SOS/SOW, LPS/LPSY), and Phase A–E.
// Display & research only: never trading authority or order inputs.

export type WyckoffSchematic = "accumulation" | "distribution" | "none";
export type WyckoffPhase = "A" | "B" | "C" | "D" | "E" | "none";
export type WyckoffEventKind =
  | "SC"
  | "BC"
  | "AR"
  | "ST"
  | "Spring"
  | "UTAD"
  | "SOS"
  | "SOW"
  | "LPS"
  | "LPSY";

export type WyckoffEvent = Readonly<{
  kind: WyckoffEventKind;
  barIndex: number;
  timestamp: number;
  price: number;
}>;

export type WyckoffTradingRange = Readonly<{
  startIndex: number;
  endIndex: number;
  support: number;
  resistance: number;
  midpoint: number;
}>;

export type WyckoffPhaseResult = Readonly<{
  tradingAuthority: false;
  schematic: WyckoffSchematic;
  phase: WyckoffPhase;
  range: WyckoffTradingRange | null;
  events: readonly WyckoffEvent[];
}>;

type Schematic = Exclude<WyckoffSchematic, "none">;

// Bars of context before a climax, and the trend it must end (in ATR).
const TREND_BARS = 20;
const MIN_TREND_ATR = 3;
// The reaction off the climax must open a real range. The range is reported after
// this many bars at the earliest, and not before price returns to its middle.
const MIN_REACTION_ATR = 1.5;
const MIN_RANGE_BARS = 10;
// A range fails after this many closes in a row beyond the climax, or after one
// close beyond it by half the range height.
const FAILED_CLOSES = 3;
const FAILED_CLOSE_DEPTH = 0.5;
// A completed range stops being reported this many bars after its breakout.
const MAX_BREAKOUT_AGE = 160;
const PIVOT_BARS = 2;

const EVENT_NAMES = Object.freeze({
  accumulation: {
    backup: "LPS",
    breakout: "SOS",
    climax: "SC",
    shakeout: "Spring",
  },
  distribution: {
    backup: "LPSY",
    breakout: "SOW",
    climax: "BC",
    shakeout: "UTAD",
  },
} as const);

/**
 * Distribution is accumulation upside down. A view flips prices for the
 * distribution side, so one set of rules maps both: "support" is always the
 * climax side and "resistance" the reaction side.
 */
interface SideView {
  bars: readonly StructureBar[];
  scale: readonly number[];
  schematic: Schematic;
  sign: 1 | -1;
}

const viewOf = (
  candles: readonly StructureBar[],
  scale: readonly number[],
  schematic: Schematic
): SideView =>
  schematic === "accumulation"
    ? { bars: candles, scale, schematic, sign: 1 }
    : {
        bars: candles.map((bar) => ({
          ...bar,
          close: -bar.close,
          high: -bar.low,
          low: -bar.high,
          open: -bar.open,
        })),
        scale,
        schematic,
        sign: -1,
      };

interface RangeSeed {
  arIndex: number;
  climaxIndex: number;
  failedIndex: number | null;
  /** First bar at which the range is known. */
  qualifiedIndex: number;
  resistance: number;
  support: number;
  view: SideView;
}

const emptyResult = (): WyckoffPhaseResult => ({
  events: [],
  phase: "none",
  range: null,
  schematic: "none",
  tradingAuthority: false,
});

/** A new low that ends a decline, on volume that is not below average. */
const isClimax = (view: SideView, index: number): boolean => {
  const bar = itemAt(view.bars, index);
  let trendHigh = bar.high;
  let volumeSum = 0;
  const start = Math.max(0, index - TREND_BARS);
  for (let i = start; i < index; i += 1) {
    const prior = itemAt(view.bars, i);
    if (prior.low <= bar.low) return false;
    trendHigh = Math.max(trendHigh, prior.high);
    volumeSum += positiveVolume(prior.volume);
  }
  if (trendHigh - bar.low < itemAt(view.scale, index) * MIN_TREND_ATR)
    return false;
  return positiveVolume(bar.volume) >= volumeSum / (index - start);
};

const findFailure = (
  view: SideView,
  climaxIndex: number,
  support: number,
  height: number
): number | null => {
  let closesBelow = 0;
  for (let i = climaxIndex + 1; i < view.bars.length; i += 1) {
    const { close } = itemAt(view.bars, i);
    closesBelow = close < support ? closesBelow + 1 : 0;
    if (
      closesBelow >= FAILED_CLOSES ||
      close < support - height * FAILED_CLOSE_DEPTH
    )
      return i;
  }
  return null;
};

/** The first bar after the reaction that trades back to the middle of the range. */
const findReturn = (
  view: SideView,
  arIndex: number,
  midpoint: number
): number | null => {
  for (let i = arIndex + 1; i < view.bars.length; i += 1)
    if (itemAt(view.bars, i).low <= midpoint) return i;
  return null;
};

/** True when two closes in a row pass the reaction level in the given bars. */
const brokeOut = (
  view: SideView,
  from: number,
  to: number,
  resistance: number
): boolean => {
  for (let i = from + 1; i <= to; i += 1) {
    if (
      itemAt(view.bars, i - 1).close > resistance &&
      itemAt(view.bars, i).close > resistance
    )
      return true;
  }
  return false;
};

const seedFromClimax = (
  view: SideView,
  climax: SwingPivot,
  laterPivots: readonly SwingPivot[]
): RangeSeed | null => {
  const minHeight = itemAt(view.scale, climax.barIndex) * MIN_REACTION_ATR;
  for (const pivot of laterPivots) {
    // A lower low before any reaction: this was not the climax.
    if (pivot.kind === "low" && pivot.price < climax.price) return null;
    const height = pivot.price - climax.price;
    if (pivot.kind === "low" || height < minHeight) continue;
    // Without a return to the middle there is a V-shaped reversal, not a range.
    const returnIndex = findReturn(
      view,
      pivot.barIndex,
      climax.price + height / 2
    );
    if (returnIndex === null) return null;
    const qualifiedIndex = Math.max(
      returnIndex,
      pivot.barIndex + PIVOT_BARS,
      climax.barIndex + MIN_RANGE_BARS
    );
    const failedIndex = findFailure(
      view,
      climax.barIndex,
      climax.price,
      height
    );
    if (
      qualifiedIndex >= view.bars.length ||
      (failedIndex !== null && failedIndex <= qualifiedIndex) ||
      // Price had left before the range was known.
      brokeOut(view, pivot.barIndex, qualifiedIndex, pivot.price)
    )
      return null;
    return {
      arIndex: pivot.barIndex,
      climaxIndex: climax.barIndex,
      failedIndex,
      qualifiedIndex,
      resistance: pivot.price,
      support: climax.price,
      view,
    };
  }
  return null;
};

const findSeeds = (view: SideView): RangeSeed[] => {
  const pivots = detectSwingPivots(view.bars, PIVOT_BARS, PIVOT_BARS);
  const seeds: RangeSeed[] = [];
  pivots.forEach((pivot, index) => {
    if (pivot.kind !== "low" || !isClimax(view, pivot.barIndex)) return;
    const seed = seedFromClimax(view, pivot, pivots.slice(index + 1));
    if (seed !== null) seeds.push(seed);
  });
  return seeds;
};

interface MappedRange {
  breakoutIndex: number | null;
  events: readonly WyckoffEvent[];
  hasShakeout: boolean;
  hasTest: boolean;
  /** First bar of a markup or markdown that held for two closes. */
  sustainedIndex: number | null;
}

const mapRange = (seed: RangeSeed): MappedRange => {
  const { resistance, support, view } = seed;
  const { bars, sign } = view;
  const names = EVENT_NAMES[view.schematic];
  const height = resistance - support;
  const climaxVolume = positiveVolume(itemAt(bars, seed.climaxIndex).volume);
  const events: WyckoffEvent[] = [];
  const add = (
    kind: WyckoffEventKind,
    barIndex: number,
    edge: "high" | "low"
  ): void => {
    const bar = itemAt(bars, barIndex);
    events.push({
      barIndex,
      kind,
      price: sign * bar[edge],
      timestamp: bar.timestamp,
    });
  };
  add(names.climax, seed.climaxIndex, "low");
  add("AR", seed.arIndex, "high");

  let testIndex: number | null = null;
  let shakeoutIndex: number | null = null;
  let breakoutIndex: number | null = null;
  let backupIndex: number | null = null;
  let sustainedIndex: number | null = null;
  for (let i = seed.arIndex + 1; i < bars.length; i += 1) {
    const bar = itemAt(bars, i);
    if (breakoutIndex === null) {
      if (bar.close > resistance) {
        breakoutIndex = i;
        add(names.breakout, i, "high");
      } else if (
        shakeoutIndex === null &&
        bar.low < support &&
        bar.close >= support
      ) {
        shakeoutIndex = i;
        add(names.shakeout, i, "low");
      } else if (
        testIndex === null &&
        bar.low >= support &&
        bar.low <= support + height * 0.25 &&
        positiveVolume(bar.volume) <= climaxVolume * 1.15
      ) {
        testIndex = i;
        add("ST", i, "low");
      }
      continue;
    }
    if (
      sustainedIndex === null &&
      i >= breakoutIndex + 2 &&
      bar.close > resistance &&
      itemAt(bars, i - 1).close > resistance
    )
      sustainedIndex = i;
    if (
      backupIndex === null &&
      bar.low <= resistance + height * 0.15 &&
      bar.low >= support + height * 0.5 &&
      bar.close >= bar.open
    ) {
      backupIndex = i;
      add(names.backup, i, "low");
    }
  }
  return {
    breakoutIndex,
    events,
    hasShakeout: shakeoutIndex !== null,
    hasTest: testIndex !== null,
    sustainedIndex,
  };
};

const phaseOf = (seed: RangeSeed, mapped: MappedRange): WyckoffPhase => {
  const { bars } = seed.view;
  const { close } = itemAt(bars, bars.length - 1);
  const midpoint = (seed.support + seed.resistance) / 2;
  if (mapped.breakoutIndex !== null && close >= midpoint) {
    const sustained =
      mapped.sustainedIndex !== null &&
      close > seed.resistance &&
      itemAt(bars, bars.length - 2).close > seed.resistance;
    return sustained ? "E" : "D";
  }
  if (mapped.hasShakeout) return "C";
  return mapped.hasTest ? "B" : "A";
};

/** The earliest range of either side whose climax is at or after `from`. */
const nextSeed = (
  seeds: readonly RangeSeed[],
  from: number
): RangeSeed | null => {
  let best: RangeSeed | null = null;
  for (const seed of seeds) {
    if (seed.climaxIndex < from) continue;
    if (best === null || seed.qualifiedIndex < best.qualifiedIndex) best = seed;
  }
  return best;
};

/**
 * Walks the ranges in time order. A range stays current until it fails or
 * until a range that starts after its breakout replaces it, so an added bar
 * never moves the climax, the reaction, or the levels of the current range.
 */
export const detectWyckoffPhase = (
  candles: readonly StructureBar[]
): WyckoffPhaseResult => {
  if (!allFiniteCandles(candles)) return emptyResult();
  const scale = volatilityScale(candles);
  const seeds = [
    ...findSeeds(viewOf(candles, scale, "accumulation")),
    ...findSeeds(viewOf(candles, scale, "distribution")),
  ];
  let seed = nextSeed(seeds, 0);
  while (seed !== null) {
    const mapped = mapRange(seed);
    const closedIndex = Math.min(
      seed.failedIndex ?? candles.length,
      mapped.sustainedIndex ?? candles.length
    );
    const next = nextSeed(seeds, closedIndex);
    if (next === null) {
      const lastIndex = candles.length - 1;
      const expired =
        mapped.sustainedIndex !== null &&
        lastIndex - mapped.sustainedIndex > MAX_BREAKOUT_AGE;
      if (seed.failedIndex !== null || expired) return emptyResult();
      const { sign, schematic } = seed.view;
      const edges = [sign * seed.support, sign * seed.resistance];
      return {
        events: mapped.events,
        phase: phaseOf(seed, mapped),
        range: {
          endIndex: mapped.sustainedIndex ?? lastIndex,
          midpoint: (sign * (seed.support + seed.resistance)) / 2,
          resistance: Math.max(...edges),
          startIndex: seed.climaxIndex,
          support: Math.min(...edges),
        },
        schematic,
        tradingAuthority: false,
      };
    }
    seed = next;
  }
  return emptyResult();
};
