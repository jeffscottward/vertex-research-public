import {
  allFiniteCandles,
  detectSwingPivots,
  itemAt,
  type StructureBar,
  type SwingPivot,
  volatilityScale,
} from "./structure-primitives.ts";

// Study #8: Harmonic XABCD & Multi-Swing Fibonacci Confluence detector (quants.md #8).
// Recognizes Gartley, Bat, Butterfly, Crab, and Cypher harmonic structures plus
// multi-swing Fibonacci retracement/extension confluence clusters.
// Display & research only: never trading authority or order inputs.

export type HarmonicPatternName =
  | "Gartley"
  | "Bat"
  | "Butterfly"
  | "Crab"
  | "Cypher";

export type HarmonicDirection = "bullish" | "bearish";

export type HarmonicPoint = Readonly<{
  barIndex: number;
  timestamp: number;
  price: number;
}>;

export type HarmonicPattern = Readonly<{
  id: string;
  name: HarmonicPatternName;
  direction: HarmonicDirection;
  x: HarmonicPoint;
  a: HarmonicPoint;
  b: HarmonicPoint;
  c: HarmonicPoint;
  d: HarmonicPoint;
  abXa: number;
  bcAb: number;
  cdBc: number;
  xdXa: number;
  przLow: number;
  przHigh: number;
  fitScore: number;
  /** First bar that closed through the reversal zone, or null while it holds. */
  failedIndex: number | null;
}>;

export type FibConfluenceZone = Readonly<{
  id: string;
  price: number;
  low: number;
  high: number;
  ratios: readonly string[];
  confluenceCount: number;
  startIndex: number;
}>;

export type HarmonicFibResult = Readonly<{
  tradingAuthority: false;
  patterns: readonly HarmonicPattern[];
  confluenceZones: readonly FibConfluenceZone[];
}>;

export type HarmonicFibOptions = Readonly<{
  leftBars?: number;
  rightBars?: number;
  maxPatterns?: number;
  maxZones?: number;
}>;

const FIB_RATIOS = [0.382, 0.5, 0.618, 0.786, 1.272, 1.618] as const;

/**
 * Adds a confirmed pivot to an alternating high/low sequence. A more extreme
 * pivot of the same kind extends the last swing. Returns false when the pivot
 * changes nothing.
 */
const extendSwings = (swings: SwingPivot[], pivot: SwingPivot): boolean => {
  const last = swings.at(-1);
  if (last?.kind !== pivot.kind) {
    swings.push(pivot);
    return true;
  }
  const moreExtreme =
    pivot.kind === "high" ? pivot.price > last.price : pivot.price < last.price;
  if (moreExtreme) swings[swings.length - 1] = pivot;
  return moreExtreme;
};

interface RatioSpec {
  abIdeal: number;
  abMax: number;
  abMin: number;
  bcMax: number;
  bcMin: number;
  cdMax: number;
  name: HarmonicPatternName;
  xdIdeal: number;
  xdMax: number;
  xdMin: number;
}

const STANDARD_PATTERNS: readonly RatioSpec[] = [
  {
    abIdeal: 0.618,
    abMax: 0.678,
    abMin: 0.558,
    bcMax: 0.886,
    bcMin: 0.382,
    cdMax: 1.618,
    name: "Gartley",
    xdIdeal: 0.786,
    xdMax: 0.846,
    xdMin: 0.726,
  },
  {
    abIdeal: 0.441,
    abMax: 0.55,
    abMin: 0.35,
    bcMax: 0.886,
    bcMin: 0.382,
    cdMax: 2.618,
    name: "Bat",
    xdIdeal: 0.886,
    xdMax: 0.946,
    xdMin: 0.826,
  },
  {
    abIdeal: 0.786,
    abMax: 0.846,
    abMin: 0.726,
    bcMax: 0.886,
    bcMin: 0.382,
    cdMax: 2.618,
    name: "Butterfly",
    xdIdeal: 1.272,
    xdMax: 1.332,
    xdMin: 1.212,
  },
  {
    abIdeal: 0.5,
    abMax: 0.65,
    abMin: 0.35,
    bcMax: 0.886,
    bcMin: 0.382,
    cdMax: 3.618,
    name: "Crab",
    xdIdeal: 1.618,
    xdMax: 1.678,
    xdMin: 1.558,
  },
];

// CD may exceed the longest BC projection by this share. The shortest projection
// needs no check: the AB, BC and XD ranges already keep CD above it.
const PROJECTION_SLACK = 0.1;
// Confluence and PRZ width come from volatility and swing size, never from price
// level: a share of price would swallow a whole intraday swing.
const CONFLUENCE_SWINGS = 5;
const CONFLUENCE_ATR = 0.25;
const MAX_CONFLUENCE_SPAN_SHARE = 0.05;
const PRZ_XA_SHARE = 0.025;

const scoreFit = (errors: readonly number[]): number => {
  const avgErr = errors.reduce((sum, val) => sum + val, 0) / errors.length;
  return Math.max(0, Math.min(100, Math.round((1 - avgErr / 0.15) * 100)));
};

const classifyPattern = (
  abXa: number,
  bcAb: number,
  cdBc: number,
  xdXa: number,
  xc: number,
  xa: number,
  cd: number,
  cExtendsBeyondA: boolean
): Readonly<{ name: HarmonicPatternName; fitScore: number }> | null => {
  for (const spec of STANDARD_PATTERNS) {
    if (
      abXa >= spec.abMin &&
      abXa <= spec.abMax &&
      bcAb >= spec.bcMin &&
      bcAb <= spec.bcMax &&
      cdBc <= spec.cdMax * (1 + PROJECTION_SLACK) &&
      xdXa >= spec.xdMin &&
      xdXa <= spec.xdMax
    ) {
      return {
        fitScore: scoreFit([
          Math.abs(abXa - spec.abIdeal),
          Math.abs(xdXa - spec.xdIdeal),
        ]),
        name: spec.name,
      };
    }
  }
  const xcXa = xc / xa;
  if (
    cExtendsBeyondA &&
    abXa >= 0.35 &&
    abXa <= 0.65 &&
    xcXa >= 1.212 &&
    xcXa <= 1.474
  ) {
    const cdXc = cd / xc;
    if (cdXc >= 0.726 && cdXc <= 0.846) {
      return {
        fitScore: scoreFit([Math.abs(xcXa - 1.343), Math.abs(cdXc - 0.786)]),
        name: "Cypher",
      };
    }
  }
  return null;
};

const hasValidHarmonicOrientation = (
  direction: HarmonicDirection,
  x: SwingPivot,
  a: SwingPivot,
  b: SwingPivot,
  c: SwingPivot,
  d: SwingPivot
): boolean =>
  direction === "bullish"
    ? a.price > x.price &&
      b.price < a.price &&
      b.price > x.price &&
      c.price > b.price &&
      d.price < c.price
    : a.price < x.price &&
      b.price > a.price &&
      b.price < x.price &&
      c.price < b.price &&
      d.price > c.price;

const findFailedIndex = (
  candles: readonly StructureBar[],
  direction: HarmonicDirection,
  d: SwingPivot,
  band: number
): number | null => {
  for (let i = d.barIndex + 1; i < candles.length; i += 1) {
    const { close } = itemAt(candles, i);
    if (
      direction === "bullish" ? close < d.price - band : close > d.price + band
    )
      return i;
  }
  return null;
};

const matchHarmonic = (
  x: SwingPivot,
  a: SwingPivot,
  b: SwingPivot,
  c: SwingPivot,
  d: SwingPivot,
  candles: readonly StructureBar[]
): HarmonicPattern | null => {
  const direction: HarmonicDirection = x.kind === "low" ? "bullish" : "bearish";
  if (!hasValidHarmonicOrientation(direction, x, a, b, c, d)) return null;

  const xa = Math.abs(a.price - x.price);
  const ab = Math.abs(b.price - a.price);
  const bc = Math.abs(c.price - b.price);
  const abXa = ab / xa;
  const bcAb = bc / ab;
  const xdXa = Math.abs(a.price - d.price) / xa;
  const xc = Math.abs(c.price - x.price);
  const cd = Math.abs(c.price - d.price);
  const cdBc = cd / bc;
  const cExtendsBeyondA =
    direction === "bullish" ? c.price > a.price : c.price < a.price;

  const matched = classifyPattern(
    abXa,
    bcAb,
    cdBc,
    xdXa,
    xc,
    xa,
    cd,
    cExtendsBeyondA
  );
  if (matched === null) return null;
  const bestName = matched.name;
  const bestScore = matched.fitScore;
  const band = xa * PRZ_XA_SHARE;
  const pt = (p: SwingPivot): HarmonicPoint => ({
    barIndex: p.barIndex,
    price: p.price,
    timestamp: p.timestamp,
  });

  return {
    a: pt(a),
    abXa: Number(abXa.toFixed(3)),
    b: pt(b),
    bcAb: Number(bcAb.toFixed(3)),
    c: pt(c),
    cdBc: Number(cdBc.toFixed(3)),
    d: pt(d),
    direction,
    failedIndex: findFailedIndex(candles, direction, d, band),
    fitScore: bestScore,
    id: `harm-${bestName.toLowerCase()}-${d.barIndex}`,
    name: bestName,
    przHigh: d.price + band,
    przLow: d.price - band,
    x: pt(x),
    xdXa: Number(xdXa.toFixed(3)),
  };
};

interface RawFibLevel {
  legId: number;
  price: number;
  ratioLabel: string;
  startIndex: number;
}

const projectSwingFibLevels = (
  pivots: readonly SwingPivot[]
): RawFibLevel[] => {
  const recent = pivots.slice(-CONFLUENCE_SWINGS);
  const levels: RawFibLevel[] = [];
  for (let i = 1; i < recent.length; i += 1) {
    const start = itemAt(recent, i - 1);
    const end = itemAt(recent, i);
    const span = end.price - start.price;
    if (span === 0) continue;
    for (const ratio of FIB_RATIOS) {
      const price = end.price - span * ratio;
      levels.push({
        legId: i,
        price,
        ratioLabel: ratio.toFixed(3),
        startIndex: start.barIndex,
      });
    }
  }
  return levels;
};

const clusterFibConfluence = (
  levels: readonly RawFibLevel[],
  tolerance: number,
  maxZones: number
): FibConfluenceZone[] => {
  if (levels.length < 2) return [];
  const sorted = [...levels].sort((a, b) => a.price - b.price);
  const clusters: RawFibLevel[][] = [];
  let current: RawFibLevel[] = [itemAt(sorted, 0)];

  for (let i = 1; i < sorted.length; i += 1) {
    const item = itemAt(sorted, i);
    const anchor = itemAt(current, 0);
    if (item.price - anchor.price <= tolerance) {
      current.push(item);
    } else {
      clusters.push(current);
      current = [item];
    }
  }
  clusters.push(current);

  const zones: FibConfluenceZone[] = [];
  for (const cluster of clusters) {
    const distinctLegs = new Set(cluster.map((c) => c.legId));
    if (distinctLegs.size < 2) continue;
    const low = itemAt(cluster, 0).price;
    const high = itemAt(cluster, cluster.length - 1).price;
    const avgPrice =
      cluster.reduce((sum, item) => sum + item.price, 0) / cluster.length;
    const ratios = [...new Set(cluster.map((c) => c.ratioLabel))];
    const startIndex = Math.min(...cluster.map((c) => c.startIndex));
    zones.push({
      confluenceCount: distinctLegs.size,
      high,
      id: `fib-conf-${zones.length}`,
      low,
      price: avgPrice,
      ratios,
      startIndex,
    });
  }

  return zones
    .sort((a, b) => b.confluenceCount - a.confluenceCount || b.price - a.price)
    .slice(0, maxZones);
};

export const detectHarmonicFib = (
  candles: readonly StructureBar[],
  options: HarmonicFibOptions = {}
): HarmonicFibResult => {
  if (!allFiniteCandles(candles) || candles.length < 10) {
    return {
      confluenceZones: [],
      patterns: [],
      tradingAuthority: false,
    };
  }

  const leftBars = options.leftBars ?? 2;
  const rightBars = options.rightBars ?? 2;
  const maxPatterns = options.maxPatterns ?? 2;
  const maxZones = options.maxZones ?? 4;

  // Match each time a pivot is confirmed: a pattern keeps its five points for
  // good, also when a later pivot extends the swing that ended at D.
  const swings: SwingPivot[] = [];
  const found: HarmonicPattern[] = [];
  for (const pivot of detectSwingPivots(candles, leftBars, rightBars)) {
    if (!extendSwings(swings, pivot) || swings.length < 5) continue;
    const last = swings.length - 1;
    const match = matchHarmonic(
      itemAt(swings, last - 4),
      itemAt(swings, last - 3),
      itemAt(swings, last - 2),
      itemAt(swings, last - 1),
      itemAt(swings, last),
      candles
    );
    if (match !== null) found.push(match);
  }
  const patterns = found.reverse().slice(0, maxPatterns);

  const levels = projectSwingFibLevels(swings);
  const prices = swings.slice(-CONFLUENCE_SWINGS).map((swing) => swing.price);
  const tolerance = Math.min(
    itemAt(volatilityScale(candles), candles.length - 1) * CONFLUENCE_ATR,
    (Math.max(...prices) - Math.min(...prices)) * MAX_CONFLUENCE_SPAN_SHARE
  );
  const confluenceZones = clusterFibConfluence(levels, tolerance, maxZones);

  return {
    confluenceZones,
    patterns,
    tradingAuthority: false,
  };
};
