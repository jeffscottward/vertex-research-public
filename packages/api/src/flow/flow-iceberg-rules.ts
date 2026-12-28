// What: pure L2+tape inferred iceberg detection, tail-safe Log-Normal conditional survival,
// 6-branch Cont-Kukanov-Stoikov OFI, fill-backed replenishment tracking, heuristic exhaustion
// scoring, Live DOM client streaming tracker, historical Bookmap heatmap detector, and live
// collector flow-event builder.
// Research only: describes observed resting depth and opposing executed volume; never a trade
// signal, never places orders, and never implies MBO Order-ID certainty.
// Doc: docs/vertex-rebuild/designs/vertex-iceberg-detection/design.md.

import {
  FLOW_ICEBERG_MAX_LEVELS,
  type FlowIcebergSide,
  type FlowIcebergStatus,
  type FlowIcebergZone,
  type FlowLiquidityHeatmapIceberg,
  type FlowLiveDom,
  type FlowLiveDomBookState,
  type FlowLiveDomRow,
  type FlowTapeSymbol,
} from "../contracts/flow.ts";
import { erfc } from "../options-engine/libm.ts";
import { normalInvCdf } from "../options-engine/metrics.ts";
import type { FlowEventRow } from "./flow-features.ts";
import {
  canonicalDomPrice,
  canonicalDomTickIndex,
} from "./flow-live-dom-rules.ts";
import type { SignedTrade } from "./flow-trade-signing.ts";

export const FLOW_ICEBERG_WINDOW_SECONDS = 10;
export const FLOW_ICEBERG_MIN_RATIO = 3;
export const FLOW_ICEBERG_INTACT_MAX_PROB = 0.25;
export const FLOW_ICEBERG_BREAK_RISK_MIN_PROB = 0.5;
export const FLOW_ICEBERG_MAX_ESTIMATED_REMAINING = 1_000_000;
export const FLOW_ICEBERG_MAX_EVENTS_PER_RUN = 6;
export const FLOW_ICEBERG_EXHAUSTED_RETAIN_MS = 60_000;
export const FLOW_ICEBERG_HEATMAP_MAX_GAP_SECONDS = 30;
export const FLOW_ICEBERG_MAX_TRACKED_CANDIDATES = 256;
export const FLOW_ICEBERG_PRUNE_DISTANCE_TICKS = 20;

const LOG_SQRT_2PI = 0.5 * Math.log(2 * Math.PI);
const LN2 = Math.LN2;
const TAIL_Z_THRESHOLD = 6;
const SPOOF_PULL_FRACTION = 0.25;
const MAX_FRAME_REFILLS = 20;
const WEIGHT_LAMBDA = 0.85;
const WEIGHT_OFI = 0.55;
const WEIGHT_REFILL = 1.1;

export type FlowIcebergSymbolProfile = Readonly<{
  horizonContracts: number;
  minFilledContracts: number;
  minRatio: number;
  priorMu: number;
  priorSigma: number;
  refLambda: number;
  refOfi: number;
  refRefill: number;
}>;

export const FLOW_ICEBERG_PROFILES: Readonly<
  Record<FlowTapeSymbol, FlowIcebergSymbolProfile>
> = Object.freeze({
  ES: Object.freeze({
    horizonContracts: 100,
    minFilledContracts: 30,
    minRatio: FLOW_ICEBERG_MIN_RATIO,
    priorMu: Math.log(500),
    priorSigma: 0.85,
    refLambda: 25,
    refOfi: 120,
    refRefill: 0.8,
  }),
  NQ: Object.freeze({
    horizonContracts: 30,
    minFilledContracts: 12,
    minRatio: FLOW_ICEBERG_MIN_RATIO,
    priorMu: Math.log(150),
    priorSigma: 0.85,
    refLambda: 10,
    refOfi: 45,
    refRefill: 0.6,
  }),
});

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** Log of the standard normal upper-tail survival function ln(1 - Phi(z)), underflow-free for z > 6. */
export const standardNormalLogSurvival = (z: number): number => {
  if (!Number.isFinite(z)) return z > 0 ? Number.NEGATIVE_INFINITY : 0;
  if (z <= TAIL_Z_THRESHOLD) {
    const s = 0.5 * erfc(z / Math.SQRT2);
    return Math.log(Math.max(s, 1e-300));
  }
  const invZ2 = 1 / (z * z);
  const series = 1 - invZ2 + 3 * invZ2 * invZ2;
  return -0.5 * z * z - Math.log(z) - LOG_SQRT_2PI + Math.log(series);
};

/** Conditional survival S(s | f) = P(X > s | X >= f) for LogNormal(mu, sigma^2), strictly in [0, 1]. */
export const conditionalSurvival = (
  s: number,
  filled: number,
  priorMu: number,
  priorSigma: number
): number => {
  if (
    !(
      Number.isFinite(s) &&
      Number.isFinite(filled) &&
      Number.isFinite(priorMu) &&
      Number.isFinite(priorSigma) &&
      priorSigma > 0
    )
  ) {
    return 0;
  }
  if (s <= filled || s <= 0) return 1;
  const zs = (Math.log(s) - priorMu) / priorSigma;
  if (filled <= 0) {
    return clamp(Math.exp(standardNormalLogSurvival(zs)), 0, 1);
  }
  const zf = (Math.log(filled) - priorMu) / priorSigma;
  const logDiff = standardNormalLogSurvival(zs) - standardNormalLogSurvival(zf);
  return Number.isFinite(logDiff) ? clamp(Math.exp(logDiff), 0, 1) : 0;
};

/** Conditional median remaining hidden contracts E_med[X - f | X >= f], capped at 1,000,000. */
export const estimateRemainingHidden = (
  filled: number,
  priorMu: number,
  priorSigma: number
): number => {
  if (
    !(
      Number.isFinite(filled) &&
      Number.isFinite(priorMu) &&
      Number.isFinite(priorSigma) &&
      priorSigma > 0
    )
  ) {
    return 0;
  }
  if (filled <= 0) {
    return Math.min(
      FLOW_ICEBERG_MAX_ESTIMATED_REMAINING,
      Math.max(0, Math.round(Math.exp(priorMu)))
    );
  }
  const zf = (Math.log(filled) - priorMu) / priorSigma;
  let zMed: number;
  if (zf <= TAIL_Z_THRESHOLD) {
    const sf = 0.5 * erfc(zf / Math.SQRT2);
    const halfTail = clamp(0.5 * sf, 1e-15, 0.5);
    zMed = -normalInvCdf(halfTail);
  } else {
    zMed = zf + LN2 / zf;
  }
  const totalMed = Math.exp(priorMu + priorSigma * zMed);
  if (!Number.isFinite(totalMed)) return FLOW_ICEBERG_MAX_ESTIMATED_REMAINING;
  return Math.min(
    FLOW_ICEBERG_MAX_ESTIMATED_REMAINING,
    Math.max(0, Math.round(totalMed - filled))
  );
};

/** Baseline survival probability of running out within the next `horizon` contracts: 1 - S(f + H | f). */
export const survivalRunoutProbability = (
  filled: number,
  horizon: number,
  priorMu: number,
  priorSigma: number
): number => {
  if (!(Number.isFinite(horizon) && horizon > 0)) return 0;
  return clamp(
    1 - conditionalSurvival(filled + horizon, filled, priorMu, priorSigma),
    0,
    1
  );
};

export type ExhaustionScoreInput = Readonly<{
  filledVolume: number;
  lambdaRate: number;
  ofi: number;
  profile: FlowIcebergSymbolProfile;
  refillRate: number;
  side: FlowIcebergSide;
  status: FlowIcebergStatus;
}>;

/** Composite heuristic exhaustion score in [0, 1], monotonic in lambda, opposing OFI, and -refillRate. */
export const computeExhaustionProbability = (
  input: ExhaustionScoreInput
): number => {
  if (input.status === "exhausted") return 1;
  const { profile } = input;
  const pSurv = survivalRunoutProbability(
    input.filledVolume,
    profile.horizonContracts,
    profile.priorMu,
    profile.priorSigma
  );
  const p0 = clamp(pSurv, 0.01, 0.99);
  const baseLogit = Math.log(p0 / (1 - p0));
  const safeLambda = Number.isFinite(input.lambdaRate)
    ? Math.max(0, input.lambdaRate)
    : 0;
  const safeOfi = Number.isFinite(input.ofi) ? input.ofi : 0;
  const safeRefill = Number.isFinite(input.refillRate)
    ? Math.max(0, input.refillRate)
    : 0;
  const zLambda = Math.min(3, safeLambda / profile.refLambda);
  const ofiAgainst = input.side === "bid" ? -safeOfi : safeOfi;
  const zOfi = clamp(ofiAgainst / profile.refOfi, -3, 3);
  const zRefill = Math.min(3, safeRefill / profile.refRefill);
  const logit =
    baseLogit +
    WEIGHT_LAMBDA * zLambda +
    WEIGHT_OFI * zOfi -
    WEIGHT_REFILL * zRefill;
  const prob = 1 / (1 + Math.exp(-logit));
  return round4(clamp(prob, 0, 1));
};

/** Classifies a rounded exhaustion score into intact (<0.25), watch (0.25..0.50), break_risk (>0.50), or exhausted. */
export const classifyIcebergZone = (
  exhaustionProb: number,
  status: FlowIcebergStatus
): FlowIcebergZone => {
  if (status === "exhausted") return "exhausted";
  if (exhaustionProb < FLOW_ICEBERG_INTACT_MAX_PROB) return "intact";
  if (exhaustionProb > FLOW_ICEBERG_BREAK_RISK_MIN_PROB) return "break_risk";
  return "watch";
};

/** Clamps rounded whole percentage inside its zone so badge text never contradicts zone cutoffs. */
export const formatIcebergExhaustionPct = (
  exhaustionProb: number,
  zone: FlowIcebergZone
): number => {
  if (zone === "exhausted") return 100;
  const pct = Math.round(exhaustionProb * 100);
  if (zone === "intact") return clamp(pct, 0, 24);
  if (zone === "break_risk") return clamp(pct, 51, 99);
  return clamp(pct, 25, 50);
};

export type BboTickQuote = Readonly<{
  bestAskSize: number;
  bestAskTick: number | null;
  bestBidSize: number;
  bestBidTick: number | null;
  bookState: FlowLiveDomBookState;
}>;

/** True when the frame's book had an update in the last window; a missing time (NaN) is false. */
const hasRecentDepth = (frame: FlowLiveDom): boolean =>
  Date.parse(frame.capturedAt) - Date.parse(frame.depthFeed.lastAt ?? "") <=
  FLOW_ICEBERG_WINDOW_SECONDS * 1000;

const isNormalBbo = (bbo: BboTickQuote): boolean =>
  bbo.bookState === "normal" &&
  bbo.bestBidTick !== null &&
  bbo.bestAskTick !== null;

/** Cont-Kukanov-Stoikov (2014) 6-branch BBO order flow imbalance increment e_n on integer ticks. */
export const computeCksOfiDelta = (
  prev: BboTickQuote,
  next: BboTickQuote
): number => {
  if (prev.bookState !== "normal" || next.bookState !== "normal") return 0;
  if (
    prev.bestBidTick === null ||
    prev.bestAskTick === null ||
    next.bestBidTick === null ||
    next.bestAskTick === null
  ) {
    return 0;
  }
  let bidDelta: number;
  if (next.bestBidTick > prev.bestBidTick) {
    bidDelta = next.bestBidSize;
  } else if (next.bestBidTick === prev.bestBidTick) {
    bidDelta = next.bestBidSize - prev.bestBidSize;
  } else {
    bidDelta = -prev.bestBidSize;
  }

  let askDelta: number;
  if (next.bestAskTick > prev.bestAskTick) {
    askDelta = -prev.bestAskSize;
  } else if (next.bestAskTick === prev.bestAskTick) {
    askDelta = next.bestAskSize - prev.bestAskSize;
  } else {
    askDelta = next.bestAskSize;
  }
  return bidDelta - askDelta;
};

export type LevelTransitionKind =
  | "pulled"
  | "refilled"
  | "absorbed"
  | "unchanged";

export type LevelTransitionResult = Readonly<{
  kind: LevelTransitionKind;
  refillsAdded: number;
  replacedVolume: number;
}>;

/**
 * Separates fill-backed replenishment from passive stacking and drops spoofed/pulled levels:
 * - deltaFill <= 0 and nextSize < 25% of prevSize -> pulled (spoof/cancel without fill).
 * - deltaFill > 0 -> only volume replacing executed fills counts as replenishment; excess over
 *   prevSize is passive stacking, not reload.
 */
export const evaluateLevelTransition = (
  prevSize: number,
  nextSize: number,
  deltaFill: number,
  clipSize: number
): LevelTransitionResult => {
  if (deltaFill <= 0) {
    if (prevSize > 0 && nextSize < prevSize * SPOOF_PULL_FRACTION) {
      return { kind: "pulled", refillsAdded: 0, replacedVolume: 0 };
    }
    return { kind: "unchanged", refillsAdded: 0, replacedVolume: 0 };
  }
  const netAdded = Math.max(0, nextSize - prevSize + deltaFill);
  const replacedVolume = Math.min(deltaFill, netAdded);
  if (replacedVolume <= 0) {
    return { kind: "absorbed", refillsAdded: 0, replacedVolume: 0 };
  }
  const refillsAdded = Math.min(
    MAX_FRAME_REFILLS,
    Math.max(1, Math.round(replacedVolume / Math.max(1, clipSize)))
  );
  return { kind: "refilled", refillsAdded, replacedVolume };
};

const computeMedian = (samples: readonly number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

const compareIcebergs = (
  a: Pick<
    FlowLiquidityHeatmapIceberg,
    "exhaustionProb" | "filledVolume" | "price" | "side" | "status"
  >,
  b: Pick<
    FlowLiquidityHeatmapIceberg,
    "exhaustionProb" | "filledVolume" | "price" | "side" | "status"
  >
): number => {
  if (a.status !== b.status) return a.status === "active" ? -1 : 1;
  if (a.filledVolume !== b.filledVolume) return b.filledVolume - a.filledVolume;
  if (a.exhaustionProb !== b.exhaustionProb)
    return b.exhaustionProb - a.exhaustionProb;
  if (a.price !== b.price) return b.price - a.price;
  return a.side.localeCompare(b.side);
};

const isTickBrokenThrough = (
  side: FlowIcebergSide,
  tickIndex: number,
  bbo: BboTickQuote
): boolean => {
  if (bbo.bookState === "crossed" || bbo.bookState === "empty") return false;
  const touchTick = side === "bid" ? bbo.bestBidTick : bbo.bestAskTick;
  if (touchTick === null) return false;
  return side === "bid" ? touchTick < tickIndex : touchTick > tickIndex;
};

// --- Live DOM Client Streaming Tracker -------------------------------------------------------

export type LiveDomIcebergLevel = FlowLiquidityHeatmapIceberg &
  Readonly<{
    flowSampled: boolean;
  }>;

/** How much of the 10 s OFI window was measured; separates a measured 0 from "not measured". */
export type LiveDomOfiWindow = Readonly<{
  /** Seconds from the start of the oldest kept step to the newest frame, at most 10. */
  coveredSeconds: number;
  /** Kept steps whose change is unknown: a locked, one-sided or old book before or after. */
  unknownSteps: number;
}>;

/** True when the 10 s OFI sum is a measurement: a full window in which every step is known. */
export const isOfiWindowMeasured = (window: LiveDomOfiWindow): boolean =>
  window.coveredSeconds >= FLOW_ICEBERG_WINDOW_SECONDS &&
  window.unknownSteps === 0;

export type LiveDomOfi = Readonly<{
  ofi10s: number;
  ofiWindow: LiveDomOfiWindow;
}>;

export type LiveDomIcebergSnapshot = LiveDomOfi &
  Readonly<{
    byTick: ReadonlyMap<number, LiveDomIcebergLevel>;
    flowSampled: boolean;
    levels: readonly LiveDomIcebergLevel[];
  }>;

interface OfiSample {
  delta: number;
  fromMs: number;
  known: boolean;
  ms: number;
}

interface LiveTrackedEntry {
  displayedSamples: number[];
  exhaustedAtMs: number | null;
  filledHistory: Array<{ ms: number; volume: number }>;
  filledVolume: number;
  firstSeenMs: number;
  lastDisplayedSize: number;
  lastSeenMs: number;
  price: number;
  refillCount: number;
  refillHistory: Array<{ count: number; ms: number }>;
  side: FlowIcebergSide;
  status: FlowIcebergStatus;
  tickIndex: number;
}

interface LivePrevRowState {
  askSize: number;
  bidSize: number;
  tradedBuy: number;
  tradedSell: number;
}

export interface LiveDomIcebergTrackerState {
  readonly candidates: Map<string, LiveTrackedEntry>;
  readonly lastBbo: BboTickQuote | null;
  readonly lastFrame: FlowLiveDom | null;
  readonly lastFrameMs: number | null;
  readonly ofiSamples: OfiSample[];
  readonly prevRows: Map<number, LivePrevRowState>;
  readonly seededFrameCount: number;
}

export const createLiveDomIcebergTracker = (): LiveDomIcebergTrackerState => ({
  candidates: new Map(),
  lastBbo: null,
  lastFrame: null,
  lastFrameMs: null,
  ofiSamples: [],
  prevRows: new Map(),
  seededFrameCount: 0,
});

/** True when any parameter or time gap invalidates frame-to-frame Live DOM diffing. */
export const shouldResetIcebergTracker = (
  prev: FlowLiveDom | null,
  next: FlowLiveDom
): boolean => {
  if (prev === null) return true;
  if (
    prev.symbol !== next.symbol ||
    prev.contract !== next.contract ||
    prev.source !== next.source ||
    prev.volumeSource !== next.volumeSource ||
    prev.since !== next.since ||
    prev.windowSeconds !== next.windowSeconds
  ) {
    return true;
  }
  const prevMs = Date.parse(prev.capturedAt);
  const nextMs = Date.parse(next.capturedAt);
  if (!(Number.isFinite(prevMs) && Number.isFinite(nextMs))) return true;
  const gapMs = nextMs - prevMs;
  return gapMs < 0 || gapMs > FLOW_ICEBERG_WINDOW_SECONDS * 1000;
};

const extractBboFromFrame = (frame: FlowLiveDom): BboTickQuote => {
  let bestBidTick: number | null = null;
  let bestBidSize = 0;
  let bestAskTick: number | null = null;
  let bestAskSize = 0;
  for (const row of frame.rows) {
    if (row.isBestBid) {
      bestBidTick = row.tickIndex;
      bestBidSize = row.bidSize;
    }
    if (row.isBestAsk) {
      bestAskTick = row.tickIndex;
      bestAskSize = row.askSize;
    }
  }
  return {
    bestAskSize,
    bestAskTick,
    bestBidSize,
    bestBidTick,
    bookState: frame.bookState,
  };
};

/** True when a Live DOM frame can feed the client iceberg tracker (live stream, streamed tape, normal book). */
export const isLiveDomEligible = (frame: FlowLiveDom): boolean =>
  frame.source === "live_stream" &&
  frame.volumeSource === "streamed_tape" &&
  frame.depthFeed.state === "live" &&
  frame.tapeFeed.state === "live" &&
  frame.bookState !== "crossed" &&
  frame.bookState !== "empty";

const snapshotRows = (frame: FlowLiveDom): Map<number, LivePrevRowState> => {
  const map = new Map<number, LivePrevRowState>();
  for (const row of frame.rows) {
    map.set(row.tickIndex, {
      askSize: row.askSize,
      bidSize: row.bidSize,
      tradedBuy: row.tradedBuy,
      tradedSell: row.tradedSell,
    });
  }
  return map;
};

const compareSameStatusRowBadge = (
  a: LiveDomIcebergLevel,
  b: LiveDomIcebergLevel
): number => {
  if (a.exhaustionProb !== b.exhaustionProb)
    return b.exhaustionProb - a.exhaustionProb;
  if (a.filledVolume !== b.filledVolume) return b.filledVolume - a.filledVolume;
  return b.side.localeCompare(a.side);
};

const finalizeLiveEntry = (
  entry: LiveTrackedEntry,
  profile: FlowIcebergSymbolProfile,
  ofi10s: number,
  flowSampled: boolean
): LiveDomIcebergLevel | null => {
  const medianDisplayedSize = round2(computeMedian(entry.displayedSamples));
  const ratio = round2(entry.filledVolume / medianDisplayedSize);
  if (
    entry.filledVolume < profile.minFilledContracts ||
    ratio < profile.minRatio
  ) {
    return null;
  }
  let recentFilled = 0;
  for (const item of entry.filledHistory) recentFilled += item.volume;
  let recentRefills = 0;
  for (const item of entry.refillHistory) recentRefills += item.count;
  const lambdaRate = flowSampled
    ? round2(recentFilled / FLOW_ICEBERG_WINDOW_SECONDS)
    : 0;
  const refillRate = flowSampled
    ? round2(recentRefills / FLOW_ICEBERG_WINDOW_SECONDS)
    : 0;
  const effectiveOfi = flowSampled ? round2(ofi10s) : 0;
  const exhaustionProb = computeExhaustionProbability({
    filledVolume: entry.filledVolume,
    lambdaRate,
    ofi: effectiveOfi,
    profile,
    refillRate,
    side: entry.side,
    status: entry.status,
  });
  const zone = classifyIcebergZone(exhaustionProb, entry.status);
  const estimatedRemaining =
    entry.status === "exhausted"
      ? 0
      : estimateRemainingHidden(
          entry.filledVolume,
          profile.priorMu,
          profile.priorSigma
        );
  return {
    detectionMethod: "l2_tape_inferred",
    displayedSize: round2(entry.lastDisplayedSize),
    estimatedRemaining,
    exhaustionProb,
    filledVolume: round2(entry.filledVolume),
    firstSeenAt: new Date(entry.firstSeenMs).toISOString(),
    flowSampled,
    lambdaRate,
    lastSeenAt: new Date(entry.lastSeenMs).toISOString(),
    medianDisplayedSize,
    ofi: effectiveOfi,
    price: entry.price,
    refillCount: entry.refillCount,
    refillRate,
    side: entry.side,
    status: entry.status,
    survivalModel: "lognormal_prior",
    tickIndex: entry.tickIndex,
    tradedToDisplayedRatio: ratio,
    zone,
  };
};

const measureOfiWindow = (
  samples: readonly OfiSample[],
  nowMs: number
): LiveDomOfiWindow => {
  let oldestMs = nowMs;
  let unknownSteps = 0;
  for (const sample of samples) {
    oldestMs = Math.min(oldestMs, sample.fromMs);
    if (!sample.known) unknownSteps += 1;
  }
  return {
    coveredSeconds: Math.min(
      FLOW_ICEBERG_WINDOW_SECONDS,
      (nowMs - oldestMs) / 1000
    ),
    unknownSteps,
  };
};

/**
 * The OFI of the last 10 s at a server time after the newest frame. A heartbeat means that the book
 * did not change since that frame, so old steps leave the window and nothing is added.
 */
export const readLiveDomOfiAt = (
  state: LiveDomIcebergTrackerState,
  nowMs: number
): LiveDomOfi => {
  if (state.lastFrameMs === null) {
    return { ofi10s: 0, ofiWindow: { coveredSeconds: 0, unknownSteps: 0 } };
  }
  const cutoffMs = nowMs - FLOW_ICEBERG_WINDOW_SECONDS * 1000;
  const quiet: OfiSample = {
    delta: 0,
    fromMs: state.lastFrameMs,
    known: true,
    ms: nowMs,
  };
  const samples = [
    ...state.ofiSamples.filter((sample) => sample.ms > cutoffMs),
    quiet,
  ];
  return {
    ofi10s: round2(samples.reduce((sum, sample) => sum + sample.delta, 0)),
    ofiWindow: measureOfiWindow(samples, nowMs),
  };
};

const buildLiveSnapshot = (
  state: LiveDomIcebergTrackerState,
  profile: FlowIcebergSymbolProfile,
  nowMs: number
): LiveDomIcebergSnapshot => {
  const flowSampled = state.seededFrameCount >= 2;
  const ofi10s = flowSampled
    ? round2(state.ofiSamples.reduce((sum, item) => sum + item.delta, 0))
    : 0;
  const levels: LiveDomIcebergLevel[] = [];
  for (const entry of state.candidates.values()) {
    const built = finalizeLiveEntry(entry, profile, ofi10s, flowSampled);
    if (built !== null) levels.push(built);
  }
  levels.sort(compareIcebergs);
  const capped = levels.slice(0, FLOW_ICEBERG_MAX_LEVELS);
  const byTick = new Map<number, LiveDomIcebergLevel>();
  for (const level of capped) {
    const existing = byTick.get(level.tickIndex);
    if (
      existing === undefined ||
      (level.status === existing.status &&
        compareSameStatusRowBadge(level, existing) < 0)
    ) {
      byTick.set(level.tickIndex, level);
    }
  }
  return {
    byTick,
    flowSampled,
    levels: capped,
    ofi10s,
    ofiWindow: measureOfiWindow(state.ofiSamples, nowMs),
  };
};

const seedTouchSide = (
  candidates: Map<string, LiveTrackedEntry>,
  row: FlowLiveDomRow,
  side: FlowIcebergSide,
  bbo: BboTickQuote,
  profile: FlowIcebergSymbolProfile,
  nowMs: number
): void => {
  const displayed = side === "bid" ? row.bidSize : row.askSize;
  const opposing = side === "bid" ? row.tradedSell : row.tradedBuy;
  const touchTick = side === "bid" ? bbo.bestBidTick : bbo.bestAskTick;
  if (
    displayed <= 0 ||
    opposing < profile.minFilledContracts ||
    touchTick === null
  ) {
    return;
  }
  const distFromTouch =
    side === "bid" ? touchTick - row.tickIndex : row.tickIndex - touchTick;
  if (distFromTouch < 0 || distFromTouch > 1) return;
  if (opposing / displayed < profile.minRatio) return;
  candidates.set(`${side}:${row.tickIndex}`, {
    displayedSamples: [displayed],
    exhaustedAtMs: null,
    filledHistory: [],
    filledVolume: opposing,
    firstSeenMs: nowMs,
    lastDisplayedSize: displayed,
    lastSeenMs: nowMs,
    price: row.price,
    refillCount: 0,
    refillHistory: [],
    side,
    status: "active",
    tickIndex: row.tickIndex,
  });
};

const stepLiveExistingCandidate = (
  candidates: Map<string, LiveTrackedEntry>,
  key: string,
  existing: LiveTrackedEntry,
  prevSize: number,
  nextSize: number,
  deltaFill: number,
  fillUnknown: boolean,
  brokeThrough: boolean,
  nowMs: number
): void => {
  if (existing.status === "exhausted") return;
  if (nextSize <= 0 && brokeThrough) {
    if (deltaFill > 0) existing.filledVolume += deltaFill;
    existing.status = "exhausted";
    existing.lastDisplayedSize = 0;
    existing.lastSeenMs = nowMs;
    existing.exhaustedAtMs = nowMs;
    return;
  }
  const clip = computeMedian(existing.displayedSamples);
  const transition = evaluateLevelTransition(
    prevSize,
    nextSize,
    deltaFill,
    clip
  );
  // When the rolling traded window shrank, this frame's fills are unknown (old prints left
  // the window), so a size drop cannot be called a pull without fills.
  if (transition.kind === "pulled" && !fillUnknown) {
    candidates.delete(key);
    return;
  }
  if (deltaFill > 0) {
    existing.filledVolume += deltaFill;
    existing.filledHistory.push({ ms: nowMs, volume: deltaFill });
  }
  if (transition.refillsAdded > 0) {
    existing.refillCount += transition.refillsAdded;
    existing.refillHistory.push({ count: transition.refillsAdded, ms: nowMs });
  }
  if (nextSize > 0) {
    existing.lastDisplayedSize = nextSize;
    if (existing.displayedSamples.length < 64) {
      existing.displayedSamples.push(nextSize);
    }
    existing.lastSeenMs = nowMs;
  } else {
    existing.lastDisplayedSize = 0;
    if (deltaFill > 0) existing.lastSeenMs = nowMs;
  }
};

const stepLiveRowSide = (
  candidates: Map<string, LiveTrackedEntry>,
  row: FlowLiveDomRow,
  prevRow: LivePrevRowState | undefined,
  side: FlowIcebergSide,
  bbo: BboTickQuote,
  nowMs: number
): void => {
  const key = `${side}:${row.tickIndex}`;
  const nextSize = side === "bid" ? row.bidSize : row.askSize;
  const nextOpposing = side === "bid" ? row.tradedSell : row.tradedBuy;
  const prevSize =
    prevRow === undefined
      ? 0
      : side === "bid"
        ? prevRow.bidSize
        : prevRow.askSize;
  const prevOpposing =
    prevRow === undefined
      ? nextOpposing
      : side === "bid"
        ? prevRow.tradedSell
        : prevRow.tradedBuy;
  // tradedSell/tradedBuy cover a rolling window: a drop means old prints left it, so the
  // true fill this frame is unknown and is counted as 0 (an undercount, design §4.4.1).
  const fillUnknown = nextOpposing < prevOpposing;
  const deltaFill = Math.max(0, nextOpposing - prevOpposing);
  const brokeThrough = isTickBrokenThrough(side, row.tickIndex, bbo);
  const existing = candidates.get(key);
  if (existing !== undefined) {
    stepLiveExistingCandidate(
      candidates,
      key,
      existing,
      prevSize,
      nextSize,
      deltaFill,
      fillUnknown,
      brokeThrough,
      nowMs
    );
    return;
  }
  if (nextSize <= 0 || brokeThrough || deltaFill <= 0) return;
  if (candidates.size >= FLOW_ICEBERG_MAX_TRACKED_CANDIDATES) return;
  const transition = evaluateLevelTransition(
    prevSize > 0 ? prevSize : nextSize,
    nextSize,
    deltaFill,
    nextSize
  );
  candidates.set(key, {
    displayedSamples: [nextSize],
    exhaustedAtMs: null,
    filledHistory: [{ ms: nowMs, volume: deltaFill }],
    filledVolume: deltaFill,
    firstSeenMs: nowMs,
    lastDisplayedSize: nextSize,
    lastSeenMs: nowMs,
    price: row.price,
    refillCount: transition.refillsAdded,
    refillHistory:
      transition.refillsAdded > 0
        ? [{ count: transition.refillsAdded, ms: nowMs }]
        : [],
    side,
    status: "active",
    tickIndex: row.tickIndex,
  });
};

const pruneLiveCandidates = (
  candidates: Map<string, LiveTrackedEntry>,
  rowTicks: ReadonlySet<number>,
  bbo: BboTickQuote,
  cutoffMs: number,
  nowMs: number
): void => {
  for (const [key, entry] of candidates) {
    entry.filledHistory = entry.filledHistory.filter((i) => i.ms > cutoffMs);
    entry.refillHistory = entry.refillHistory.filter((i) => i.ms > cutoffMs);
    if (entry.status === "exhausted") {
      if (
        entry.exhaustedAtMs !== null &&
        nowMs - entry.exhaustedAtMs > FLOW_ICEBERG_EXHAUSTED_RETAIN_MS
      ) {
        candidates.delete(key);
      }
      continue;
    }
    if (rowTicks.has(entry.tickIndex)) {
      if (
        entry.lastDisplayedSize <= 0 &&
        nowMs - entry.lastSeenMs > FLOW_ICEBERG_EXHAUSTED_RETAIN_MS
      ) {
        candidates.delete(key);
      }
      continue;
    }
    if (isTickBrokenThrough(entry.side, entry.tickIndex, bbo)) {
      entry.status = "exhausted";
      entry.lastDisplayedSize = 0;
      entry.lastSeenMs = nowMs;
      entry.exhaustedAtMs = nowMs;
    } else if (nowMs - entry.lastSeenMs > FLOW_ICEBERG_EXHAUSTED_RETAIN_MS) {
      candidates.delete(key);
    }
  }
};

/** Snapshot before the first eligible frame and after a tracker restart. */
export const EMPTY_LIVE_DOM_ICEBERG_SNAPSHOT: LiveDomIcebergSnapshot =
  Object.freeze({
    byTick: new Map<number, LiveDomIcebergLevel>(),
    flowSampled: false,
    levels: [],
    ofi10s: 0,
    ofiWindow: Object.freeze({ coveredSeconds: 0, unknownSteps: 0 }),
  });

/**
 * Advances the Live DOM client iceberg tracker with one incoming FlowLiveDom frame.
 * Returns updated tracker state and display snapshot.
 */
export const updateLiveDomIcebergTracker = (
  prevState: LiveDomIcebergTrackerState,
  frame: FlowLiveDom
): Readonly<{
  snapshot: LiveDomIcebergSnapshot;
  state: LiveDomIcebergTrackerState;
}> => {
  const nowMs = Date.parse(frame.capturedAt);
  if (!(isLiveDomEligible(frame) && Number.isFinite(nowMs))) {
    return {
      snapshot: EMPTY_LIVE_DOM_ICEBERG_SNAPSHOT,
      state: createLiveDomIcebergTracker(),
    };
  }
  const profile = FLOW_ICEBERG_PROFILES[frame.symbol];
  const baseState = shouldResetIcebergTracker(prevState.lastFrame, frame)
    ? createLiveDomIcebergTracker()
    : prevState;
  const nextBbo = extractBboFromFrame(frame);
  const nextPrevRows = snapshotRows(frame);
  const candidates = new Map<string, LiveTrackedEntry>();
  for (const [k, v] of baseState.candidates) {
    candidates.set(k, {
      ...v,
      displayedSamples: [...v.displayedSamples],
      filledHistory: [...v.filledHistory],
      refillHistory: [...v.refillHistory],
    });
  }
  const cutoffMs = nowMs - FLOW_ICEBERG_WINDOW_SECONDS * 1000;
  const ofiSamples = baseState.ofiSamples.filter((item) => item.ms > cutoffMs);

  const lastBbo = baseState.lastBbo;
  if (baseState.lastFrame === null || lastBbo === null) {
    for (const row of frame.rows) {
      seedTouchSide(candidates, row, "bid", nextBbo, profile, nowMs);
      seedTouchSide(candidates, row, "ask", nextBbo, profile, nowMs);
    }
    const seededState: LiveDomIcebergTrackerState = {
      candidates,
      lastBbo: nextBbo,
      lastFrame: frame,
      lastFrameMs: nowMs,
      ofiSamples,
      prevRows: nextPrevRows,
      seededFrameCount: 1,
    };
    return {
      snapshot: buildLiveSnapshot(seededState, profile, nowMs),
      state: seededState,
    };
  }

  ofiSamples.push({
    delta: computeCksOfiDelta(lastBbo, nextBbo),
    fromMs: Date.parse(baseState.lastFrame.capturedAt),
    known:
      isNormalBbo(lastBbo) &&
      isNormalBbo(nextBbo) &&
      hasRecentDepth(baseState.lastFrame) &&
      hasRecentDepth(frame),
    ms: nowMs,
  });
  const rowTicks = new Set<number>();
  for (const row of frame.rows) {
    rowTicks.add(row.tickIndex);
    const prevRow = baseState.prevRows.get(row.tickIndex);
    stepLiveRowSide(candidates, row, prevRow, "bid", nextBbo, nowMs);
    stepLiveRowSide(candidates, row, prevRow, "ask", nextBbo, nowMs);
  }
  pruneLiveCandidates(candidates, rowTicks, nextBbo, cutoffMs, nowMs);

  const nextState: LiveDomIcebergTrackerState = {
    candidates,
    lastBbo: nextBbo,
    lastFrame: frame,
    lastFrameMs: nowMs,
    ofiSamples,
    prevRows: nextPrevRows,
    seededFrameCount: baseState.seededFrameCount + 1,
  };
  return {
    snapshot: buildLiveSnapshot(nextState, profile, nowMs),
    state: nextState,
  };
};

// --- Historical Bookmap Heatmap & Live Collector Detector ------------------------------------

export type IcebergSnapshotInput = Readonly<{
  askPrices: readonly number[];
  askSizes: readonly number[];
  bestAsk: number | null;
  bestBid: number | null;
  bidPrices: readonly number[];
  bidSizes: readonly number[];
  capturedAt: Date;
  contract: string;
}>;

export type IcebergTapeSecondInput = Readonly<{
  buy: number;
  sec: number;
  sell: number;
  vwap: number;
}>;

export type DetectHeatmapIcebergsInput = Readonly<{
  minTick: number;
  snapshots: readonly IcebergSnapshotInput[];
  symbol: FlowTapeSymbol;
  tapeSeconds: readonly IcebergTapeSecondInput[];
}>;

interface HistoricalEpisode {
  displayedSamples: number[];
  filledVolume: number;
  firstSeenSec: number;
  lastDisplayedSize: number;
  lastSeenSec: number;
  ofiSum: number;
  price: number;
  refillCount: number;
  side: FlowIcebergSide;
  snapshotsPresent: number;
  status: FlowIcebergStatus;
  tickIndex: number;
}

const buildSnapshotLevelMap = (
  prices: readonly number[],
  sizes: readonly number[],
  minTick: number
): Map<number, number> => {
  const byTick = new Map<number, number>();
  for (let i = 0; i < prices.length; i += 1) {
    const price = prices[i];
    const size = sizes[i];
    if (
      price === undefined ||
      size === undefined ||
      !(
        Number.isFinite(price) &&
        price > 0 &&
        Number.isFinite(size) &&
        size > 0
      )
    ) {
      continue;
    }
    const tick = canonicalDomTickIndex(price, minTick);
    if (tick <= 0) continue;
    byTick.set(tick, (byTick.get(tick) ?? 0) + size);
  }
  return byTick;
};

const snapshotBboQuote = (
  snap: IcebergSnapshotInput,
  bids: ReadonlyMap<number, number>,
  asks: ReadonlyMap<number, number>,
  minTick: number
): BboTickQuote => {
  const bestBidTick =
    snap.bestBid !== null && snap.bestBid > 0
      ? canonicalDomTickIndex(snap.bestBid, minTick)
      : null;
  const bestAskTick =
    snap.bestAsk !== null && snap.bestAsk > 0
      ? canonicalDomTickIndex(snap.bestAsk, minTick)
      : null;
  let bookState: FlowLiveDomBookState;
  if (bestBidTick === null && bestAskTick === null) bookState = "empty";
  else if (bestBidTick === null || bestAskTick === null)
    bookState = "one_sided";
  else if (bestBidTick === bestAskTick) bookState = "locked";
  else if (bestBidTick > bestAskTick) bookState = "crossed";
  else bookState = "normal";
  return {
    bestAskSize: bestAskTick === null ? 0 : (asks.get(bestAskTick) ?? 0),
    bestAskTick,
    bestBidSize: bestBidTick === null ? 0 : (bids.get(bestBidTick) ?? 0),
    bestBidTick,
    bookState,
  };
};

const finalizeHistoricalEpisode = (
  ep: HistoricalEpisode,
  profile: FlowIcebergSymbolProfile
): FlowLiquidityHeatmapIceberg | null => {
  if (ep.snapshotsPresent < 2) return null;
  const medianDisplayedSize = round2(computeMedian(ep.displayedSamples));
  const ratio = round2(ep.filledVolume / medianDisplayedSize);
  if (
    ep.filledVolume < profile.minFilledContracts ||
    ratio < profile.minRatio
  ) {
    return null;
  }
  const spanSec = Math.max(
    FLOW_ICEBERG_WINDOW_SECONDS,
    ep.lastSeenSec - ep.firstSeenSec
  );
  const lambdaRate = round2(ep.filledVolume / spanSec);
  const refillRate = round2(ep.refillCount / spanSec);
  const scaledOfi = round2(ep.ofiSum * (FLOW_ICEBERG_WINDOW_SECONDS / spanSec));
  const exhaustionProb = computeExhaustionProbability({
    filledVolume: ep.filledVolume,
    lambdaRate,
    ofi: scaledOfi,
    profile,
    refillRate,
    side: ep.side,
    status: ep.status,
  });
  const zone = classifyIcebergZone(exhaustionProb, ep.status);
  const estimatedRemaining =
    ep.status === "exhausted"
      ? 0
      : estimateRemainingHidden(
          ep.filledVolume,
          profile.priorMu,
          profile.priorSigma
        );
  return {
    detectionMethod: "l2_tape_inferred",
    displayedSize: round2(ep.lastDisplayedSize),
    estimatedRemaining,
    exhaustionProb,
    filledVolume: round2(ep.filledVolume),
    firstSeenAt: new Date(ep.firstSeenSec * 1000).toISOString(),
    lambdaRate,
    lastSeenAt: new Date(ep.lastSeenSec * 1000).toISOString(),
    medianDisplayedSize,
    ofi: scaledOfi,
    price: ep.price,
    refillCount: ep.refillCount,
    refillRate,
    side: ep.side,
    status: ep.status,
    survivalModel: "lognormal_prior",
    tickIndex: ep.tickIndex,
    tradedToDisplayedRatio: ratio,
    zone,
  };
};

const attributeBubbleFill = (
  fillMap: Map<number, number>,
  volume: number,
  vwapTick: number,
  order: readonly number[],
  currentLevels: ReadonlyMap<number, number>,
  prevLevels: ReadonlyMap<number, number>
): void => {
  for (const offset of order) {
    const tick = vwapTick + offset;
    if (currentLevels.has(tick) || prevLevels.has(tick)) {
      fillMap.set(tick, (fillMap.get(tick) ?? 0) + volume);
      return;
    }
  }
};

const collectIntervalTapeFills = (
  tapeSeconds: readonly IcebergTapeSecondInput[],
  startIdx: number,
  untilSec: number,
  skipGap: boolean,
  minTick: number,
  refBestBid: number | null,
  refBestAsk: number | null,
  bids: ReadonlyMap<number, number>,
  prevBids: ReadonlyMap<number, number>,
  asks: ReadonlyMap<number, number>,
  prevAsks: ReadonlyMap<number, number>
): Readonly<{
  askFills: Map<number, number>;
  bidFills: Map<number, number>;
  nextIdx: number;
}> => {
  const bidFills = new Map<number, number>();
  const askFills = new Map<number, number>();
  let idx = startIdx;
  while (
    idx < tapeSeconds.length &&
    (tapeSeconds[idx] as IcebergTapeSecondInput).sec <= untilSec
  ) {
    const tb = tapeSeconds[idx] as IcebergTapeSecondInput;
    idx += 1;
    if (skipGap || !(Number.isFinite(tb.vwap) && tb.vwap > 0)) continue;
    const vwapTick = canonicalDomTickIndex(tb.vwap, minTick);
    if (
      tb.sell > 0 &&
      refBestBid !== null &&
      tb.vwap <= refBestBid + 0.5 * minTick
    ) {
      attributeBubbleFill(
        bidFills,
        tb.sell,
        vwapTick,
        [0, -1, 1],
        bids,
        prevBids
      );
    }
    if (
      tb.buy > 0 &&
      refBestAsk !== null &&
      tb.vwap >= refBestAsk - 0.5 * minTick
    ) {
      attributeBubbleFill(
        askFills,
        tb.buy,
        vwapTick,
        [0, 1, -1],
        asks,
        prevAsks
      );
    }
  }
  return { askFills, bidFills, nextIdx: idx };
};

const visibleEdgeTick = (
  sideMap: ReadonlyMap<number, number>,
  side: FlowIcebergSide
): number | null => {
  let edge: number | null = null;
  for (const tick of sideMap.keys()) {
    if (edge === null || (side === "bid" ? tick < edge : tick > edge)) {
      edge = tick;
    }
  }
  return edge;
};

const touchDistanceTicks = (
  ep: HistoricalEpisode,
  bbo: BboTickQuote
): number | null => {
  const touchTick = ep.side === "bid" ? bbo.bestBidTick : bbo.bestAskTick;
  return touchTick === null ? null : Math.abs(touchTick - ep.tickIndex);
};

const isDriftedWeak = (
  ep: HistoricalEpisode,
  bbo: BboTickQuote,
  profile: FlowIcebergSymbolProfile
): boolean => {
  const distance = touchDistanceTicks(ep, bbo);
  return (
    distance !== null &&
    distance > FLOW_ICEBERG_PRUNE_DISTANCE_TICKS &&
    ep.filledVolume < profile.minFilledContracts
  );
};

/**
 * A level that scrolled past the visible 10-level edge without a break stays tracked only
 * while it is near the touch and was seen within the retain window; after that it is
 * completed with its last known state, so off-ladder levels never fill the candidate cap.
 */
const stepScrolledOffEpisode = (
  ep: HistoricalEpisode,
  deltaFill: number,
  sec: number,
  bbo: BboTickQuote,
  profile: FlowIcebergSymbolProfile,
  completed: HistoricalEpisode[]
): boolean => {
  if (deltaFill > 0) {
    ep.filledVolume += deltaFill;
    ep.lastSeenSec = sec;
  }
  if (isDriftedWeak(ep, bbo, profile)) return false;
  const distance = touchDistanceTicks(ep, bbo);
  const stale =
    sec - ep.lastSeenSec > FLOW_ICEBERG_EXHAUSTED_RETAIN_MS / 1000 ||
    (distance !== null && distance > FLOW_ICEBERG_PRUNE_DISTANCE_TICKS);
  if (stale) {
    completed.push(ep);
    return false;
  }
  return true;
};

const closeDepletedEpisode = (
  ep: HistoricalEpisode,
  deltaFill: number,
  sec: number,
  bbo: BboTickQuote,
  completed: HistoricalEpisode[]
): void => {
  if (isTickBrokenThrough(ep.side, ep.tickIndex, bbo)) {
    ep.status = "exhausted";
    ep.lastDisplayedSize = 0;
    ep.lastSeenSec = sec;
    ep.filledVolume += deltaFill;
    completed.push(ep);
  } else if (deltaFill > 0) {
    ep.filledVolume += deltaFill;
    ep.lastDisplayedSize = 0;
    ep.lastSeenSec = sec;
    completed.push(ep);
  }
};

const stepOneHistoricalEpisode = (
  ep: HistoricalEpisode,
  prevSize: number,
  nextSize: number,
  deltaFill: number,
  sec: number,
  ofiDelta: number,
  bbo: BboTickQuote,
  edgeTick: number | null,
  profile: FlowIcebergSymbolProfile,
  completed: HistoricalEpisode[]
): boolean => {
  if (nextSize <= 0) {
    const scrolledPastEdge =
      edgeTick !== null &&
      (ep.side === "bid" ? ep.tickIndex < edgeTick : ep.tickIndex > edgeTick);
    if (scrolledPastEdge && !isTickBrokenThrough(ep.side, ep.tickIndex, bbo)) {
      return stepScrolledOffEpisode(
        ep,
        deltaFill,
        sec,
        bbo,
        profile,
        completed
      );
    }
    closeDepletedEpisode(ep, deltaFill, sec, bbo, completed);
    return false;
  }
  const transition = evaluateLevelTransition(
    prevSize,
    nextSize,
    deltaFill,
    computeMedian(ep.displayedSamples)
  );
  if (transition.kind === "pulled") return false;
  ep.filledVolume += deltaFill;
  ep.refillCount += transition.refillsAdded;
  ep.ofiSum += ofiDelta;
  ep.lastDisplayedSize = nextSize;
  ep.lastSeenSec = sec;
  ep.snapshotsPresent += 1;
  if (ep.displayedSamples.length < 64) ep.displayedSamples.push(nextSize);
  return !isDriftedWeak(ep, bbo, profile);
};

const stepHistoricalActiveEpisodes = (
  active: Map<string, HistoricalEpisode>,
  completed: HistoricalEpisode[],
  sec: number,
  ofiDelta: number,
  bbo: BboTickQuote,
  profile: FlowIcebergSymbolProfile,
  bids: ReadonlyMap<number, number>,
  asks: ReadonlyMap<number, number>,
  bidFills: ReadonlyMap<number, number>,
  askFills: ReadonlyMap<number, number>
): void => {
  const minBidTick = visibleEdgeTick(bids, "bid");
  const maxAskTick = visibleEdgeTick(asks, "ask");
  for (const [key, ep] of active) {
    const sideMap = ep.side === "bid" ? bids : asks;
    const fillMap = ep.side === "bid" ? bidFills : askFills;
    const edgeTick = ep.side === "bid" ? minBidTick : maxAskTick;
    const keep = stepOneHistoricalEpisode(
      ep,
      ep.lastDisplayedSize,
      sideMap.get(ep.tickIndex) ?? 0,
      fillMap.get(ep.tickIndex) ?? 0,
      sec,
      ofiDelta,
      bbo,
      edgeTick,
      profile,
      completed
    );
    if (!keep) active.delete(key);
  }
};

const seedHistoricalSideEpisodes = (
  active: Map<string, HistoricalEpisode>,
  side: FlowIcebergSide,
  prevSec: number,
  sec: number,
  ofiDelta: number,
  minTick: number,
  sideMap: ReadonlyMap<number, number>,
  prevSideMap: ReadonlyMap<number, number>,
  fillMap: ReadonlyMap<number, number>
): void => {
  for (const [tickIndex, deltaFill] of fillMap) {
    const key = `${side}:${tickIndex}`;
    if (active.has(key)) continue;
    if (active.size >= FLOW_ICEBERG_MAX_TRACKED_CANDIDATES) break;
    const nextSize = sideMap.get(tickIndex) ?? 0;
    if (nextSize <= 0) continue;
    const prevSize = prevSideMap.get(tickIndex) ?? nextSize;
    const transition = evaluateLevelTransition(
      prevSize,
      nextSize,
      deltaFill,
      nextSize
    );
    active.set(key, {
      displayedSamples:
        prevSize === nextSize ? [nextSize] : [prevSize, nextSize],
      filledVolume: deltaFill,
      firstSeenSec: prevSec,
      lastDisplayedSize: nextSize,
      lastSeenSec: sec,
      ofiSum: ofiDelta,
      price: canonicalDomPrice(tickIndex, minTick),
      refillCount: transition.refillsAdded,
      side,
      snapshotsPresent: prevSideMap.has(tickIndex) ? 2 : 1,
      status: "active",
      tickIndex,
    });
  }
};

const prepareNewestContractSnapshots = (
  snapshots: readonly IcebergSnapshotInput[]
): IcebergSnapshotInput[] => {
  const sorted = [...snapshots].sort(
    (a, b) => a.capturedAt.getTime() - b.capturedAt.getTime()
  );
  const newestContract = (sorted.at(-1) as IcebergSnapshotInput).contract;
  const deduped: IcebergSnapshotInput[] = [];
  for (const snap of sorted) {
    if (snap.contract !== newestContract) continue;
    const sec = Math.floor(snap.capturedAt.getTime() / 1000);
    const prev = deduped.at(-1);
    if (
      prev !== undefined &&
      Math.floor(prev.capturedAt.getTime() / 1000) === sec
    ) {
      deduped[deduped.length - 1] = snap;
    } else {
      deduped.push(snap);
    }
  }
  return deduped;
};

/** Outer BBO envelope of two quotes for one interval; a missing quote falls back to the other. */
const envelopeQuote = (
  next: number | null,
  prev: number | null,
  pick: (a: number, b: number) => number
): number | null =>
  next !== null && prev !== null ? pick(next, prev) : (next ?? prev);

/**
 * Single-pass O(T + S*L) historical iceberg detector over chronological L2 snapshots and
 * sorted 1-second tape bubbles. Filters to newest contract to prevent rollover artifacts.
 */
export const detectHeatmapIcebergs = (
  input: DetectHeatmapIcebergsInput
): FlowLiquidityHeatmapIceberg[] => {
  if (
    !(Number.isFinite(input.minTick) && input.minTick > 0) ||
    input.snapshots.length < 2 ||
    input.tapeSeconds.length === 0
  ) {
    return [];
  }
  const dedupedSnaps = prepareNewestContractSnapshots(input.snapshots);
  if (dedupedSnaps.length < 2) return [];

  const profile = FLOW_ICEBERG_PROFILES[input.symbol];
  const active = new Map<string, HistoricalEpisode>();
  const completed: HistoricalEpisode[] = [];
  const firstSnap = dedupedSnaps[0] as IcebergSnapshotInput;
  let prevSec = Math.floor(firstSnap.capturedAt.getTime() / 1000);
  let prevBids = buildSnapshotLevelMap(
    firstSnap.bidPrices,
    firstSnap.bidSizes,
    input.minTick
  );
  let prevAsks = buildSnapshotLevelMap(
    firstSnap.askPrices,
    firstSnap.askSizes,
    input.minTick
  );
  let prevBbo = snapshotBboQuote(firstSnap, prevBids, prevAsks, input.minTick);
  let prevBestBid = firstSnap.bestBid;
  let prevBestAsk = firstSnap.bestAsk;
  let tapeIdx = 0;
  while (
    tapeIdx < input.tapeSeconds.length &&
    (input.tapeSeconds[tapeIdx] as IcebergTapeSecondInput).sec <= prevSec
  ) {
    tapeIdx += 1;
  }

  for (let i = 1; i < dedupedSnaps.length; i += 1) {
    const snap = dedupedSnaps[i] as IcebergSnapshotInput;
    const sec = Math.floor(snap.capturedAt.getTime() / 1000);
    const bids = buildSnapshotLevelMap(
      snap.bidPrices,
      snap.bidSizes,
      input.minTick
    );
    const asks = buildSnapshotLevelMap(
      snap.askPrices,
      snap.askSizes,
      input.minTick
    );
    const bbo = snapshotBboQuote(snap, bids, asks, input.minTick);
    const skipGap = sec - prevSec > FLOW_ICEBERG_HEATMAP_MAX_GAP_SECONDS;

    const refBestBid = envelopeQuote(snap.bestBid, prevBestBid, Math.max);
    const refBestAsk = envelopeQuote(snap.bestAsk, prevBestAsk, Math.min);
    const { askFills, bidFills, nextIdx } = collectIntervalTapeFills(
      input.tapeSeconds,
      tapeIdx,
      sec,
      skipGap,
      input.minTick,
      refBestBid,
      refBestAsk,
      bids,
      prevBids,
      asks,
      prevAsks
    );
    tapeIdx = nextIdx;

    if (skipGap) {
      for (const ep of active.values()) completed.push(ep);
      active.clear();
    } else {
      const ofiDelta = computeCksOfiDelta(prevBbo, bbo);
      stepHistoricalActiveEpisodes(
        active,
        completed,
        sec,
        ofiDelta,
        bbo,
        profile,
        bids,
        asks,
        bidFills,
        askFills
      );
      seedHistoricalSideEpisodes(
        active,
        "bid",
        prevSec,
        sec,
        ofiDelta,
        input.minTick,
        bids,
        prevBids,
        bidFills
      );
      seedHistoricalSideEpisodes(
        active,
        "ask",
        prevSec,
        sec,
        ofiDelta,
        input.minTick,
        asks,
        prevAsks,
        askFills
      );
    }

    prevSec = sec;
    prevBids = bids;
    prevAsks = asks;
    prevBbo = bbo;
    prevBestBid = snap.bestBid;
    prevBestAsk = snap.bestAsk;
  }

  for (const ep of active.values()) completed.push(ep);
  const finalized: FlowLiquidityHeatmapIceberg[] = [];
  for (const ep of completed) {
    const built = finalizeHistoricalEpisode(ep, profile);
    if (built !== null) finalized.push(built);
  }
  finalized.sort(compareIcebergs);
  return finalized.slice(0, FLOW_ICEBERG_MAX_LEVELS);
};

// --- Live Collector Event Builder (storeLiveTape only) ---------------------------------------

/**
 * Groups raw signed prints by (second, side, exact price), one entry per group, so sells into
 * the bid and buys at the ask in the same second each keep their own tick (design §4.4.3).
 */
const signedTradesToTapeSeconds = (
  trades: readonly SignedTrade[],
  since: number,
  end: number
): IcebergTapeSecondInput[] => {
  const groups = new Map<
    string,
    { buy: number; sec: number; sell: number; vwap: number }
  >();
  for (const trade of trades) {
    if (trade.t < since || trade.t >= end || trade.side === "unknown") continue;
    if (!(Number.isFinite(trade.price) && trade.price > 0 && trade.size > 0)) {
      continue;
    }
    const key = `${trade.t}:${trade.side}:${trade.price}`;
    const group = groups.get(key) ?? {
      buy: 0,
      sec: trade.t,
      sell: 0,
      vwap: trade.price,
    };
    if (trade.side === "buy") group.buy += trade.size;
    else group.sell += trade.size;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.sec - b.sec);
};

export type DetectLiveTapeIcebergEventsInput = Readonly<{
  contract: string;
  end: number;
  minTick: number;
  signed: readonly SignedTrade[];
  since: number;
  snapshots: readonly IcebergSnapshotInput[];
  symbol: FlowTapeSymbol;
}>;

/**
 * Same rule as the collector's `snapshotContractName`: a trimmed local symbol of 1 to 20
 * characters, else the root symbol. Snapshots and tape must normalize the same way to match.
 */
const icebergContractName = (raw: string, symbol: FlowTapeSymbol): string => {
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 20 ? trimmed : symbol;
};

/**
 * Builds deduplicated flow_events rows (`iceberg_detected` / `iceberg_exhausted`) from live
 * tape reads overlapping streamed L2 snapshots. Strictly bounded to <= 6 events per run,
 * key <= 160 chars, detail <= 200 chars, and non-directive research language.
 */
export const detectLiveTapeIcebergEvents = (
  input: DetectLiveTapeIcebergEventsInput
): FlowEventRow[] => {
  const safeContract = icebergContractName(input.contract, input.symbol);
  const overlapping = input.snapshots.filter((snap) => {
    const sec = Math.floor(snap.capturedAt.getTime() / 1000);
    const snapContract = icebergContractName(snap.contract, input.symbol);
    return (
      sec >= input.since && sec < input.end && snapContract === safeContract
    );
  });
  if (overlapping.length < 2) return [];
  const tapeSeconds = signedTradesToTapeSeconds(
    input.signed,
    input.since,
    input.end
  );
  if (tapeSeconds.length === 0) return [];
  const levels = detectHeatmapIcebergs({
    minTick: input.minTick,
    snapshots: overlapping,
    symbol: input.symbol,
    tapeSeconds,
  });
  return buildIcebergFlowEvents(input.symbol, input.contract, levels);
};

/** Pure mapper from detected iceberg levels to bounded, deduplicated FlowEventRow entries. */
export const buildIcebergFlowEvents = (
  symbol: FlowTapeSymbol,
  contract: string,
  levels: readonly FlowLiquidityHeatmapIceberg[]
): FlowEventRow[] => {
  const safeContract = icebergContractName(contract, symbol);
  return levels.slice(0, FLOW_ICEBERG_MAX_EVENTS_PER_RUN).map((level) => {
    const kind =
      level.status === "exhausted" ? "iceberg_exhausted" : "iceberg_detected";
    const direction =
      level.status === "exhausted"
        ? level.side === "bid"
          ? "bearish"
          : "bullish"
        : level.side === "bid"
          ? "bullish"
          : "bearish";
    // A break is keyed by its break second, which every overlapping run sees the same way;
    // a detection is keyed by its first-seen bucket.
    const keySec = Math.floor(
      Date.parse(
        level.status === "exhausted" ? level.lastSeenAt : level.firstSeenAt
      ) / 1000
    );
    const bucket5m = Math.floor(keySec / 300) * 300;
    const key =
      `iceberg:${kind}:${safeContract}:${level.side}:${level.tickIndex}:${bucket5m}`.slice(
        0,
        160
      );
    const sideLabel = level.side === "bid" ? "Bid" : "Ask";
    const pct = formatIcebergExhaustionPct(level.exhaustionProb, level.zone);
    const detail =
      level.status === "exhausted"
        ? `${sideLabel} iceberg ran out @ ${level.price.toFixed(2)}: ${Math.round(level.filledVolume)} filled vs ${Math.round(level.medianDisplayedSize)} shown (${level.tradedToDisplayedRatio.toFixed(1)}x, L2+tape)`
        : `${sideLabel} iceberg inferred @ ${level.price.toFixed(2)}: ${Math.round(level.filledVolume)} filled vs ${Math.round(level.medianDisplayedSize)} shown (${level.tradedToDisplayedRatio.toFixed(1)}x), est ${level.estimatedRemaining} hidden, ${pct}% score (L2+tape)`;
    return {
      at: new Date(level.lastSeenAt),
      detail: detail.slice(0, 200),
      direction,
      key,
      kind,
      premium: null,
      price: level.price,
      size: level.filledVolume,
      source: "ibkr",
      symbol,
    };
  });
};
