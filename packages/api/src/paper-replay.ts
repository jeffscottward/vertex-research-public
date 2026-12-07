import { blackScholes } from "./options/options-chain-greeks.ts";

// Pure Bar-by-Bar Replay Paper Trading engine (LuxAlgo gap P7).
// Reuses blackScholes from options-chain-greeks.ts (dividendYield = 0, constant IV, r = 4.5%)
// and enforces the exact owner trading gates: defined-risk options only, 2% max-loss gate,
// and 6% LEAPS / 2% short-dated per-name premium caps evaluated at the replay bar timestamp.

export const REPLAY_DEFAULT_CASH = 100_000;
export const REPLAY_DEFAULT_RATE = 0.045;
export const REPLAY_DEFAULT_IV = 0.25;
export const REPLAY_MIN_IV = 0.05;
export const REPLAY_MAX_IV = 2.0;
const DAY_MS = 86_400_000;
const DAYS_PER_YEAR = 365;
const CONTRACT_MULTIPLIER = 100;
const MAX_LOSS_PCT = 2;
const LEAPS_MIN_DTE = 365;
const LEAPS_CAP_PCT = 6;
const SHORT_CAP_PCT = 2;

export type ReplayStructureKind =
  | "long-call"
  | "long-put"
  | "bull-call-debit"
  | "bear-put-debit";

export interface ReplayTradeSpec {
  readonly id: string;
  readonly symbol: string;
  readonly structure: ReplayStructureKind;
  readonly strike: number;
  readonly spreadWidth: number;
  readonly initialDte: number;
  readonly iv: number;
  readonly quantity: number;
  readonly entryTimestamp: number;
  readonly entrySpot: number;
  readonly entryPrice: number;
}

export type ReplayTradeEvent =
  | Readonly<{
      kind: "open";
      barTimestamp: number;
      barClose: number;
      trade: ReplayTradeSpec;
    }>
  | Readonly<{
      kind: "close";
      barTimestamp: number;
      barClose: number;
      tradeId: string;
      exitPrice: number;
      reason: "manual" | "expired";
    }>;

export interface ReplayOpenPosition {
  readonly trade: ReplayTradeSpec;
  readonly currentPrice: number;
  readonly remainingDte: number;
  readonly costBasis: number;
  readonly markValue: number;
  readonly unrealizedPnl: number;
}

export interface ReplayClosedTrade {
  readonly trade: ReplayTradeSpec;
  readonly exitTimestamp: number;
  readonly exitSpot: number;
  readonly exitPrice: number;
  readonly realizedPnl: number;
  readonly reason: "manual" | "expired";
}

export interface ReplayPaperSnapshot {
  readonly startingCash: number;
  readonly cash: number;
  readonly openValue: number;
  readonly equity: number;
  readonly realizedPnl: number;
  readonly unrealizedPnl: number;
  readonly openPositions: readonly ReplayOpenPosition[];
  readonly closedTrades: readonly ReplayClosedTrade[];
  readonly winRate: number | null;
  readonly maxDrawdownPct: number;
}

export interface ReplayChartMarker {
  readonly id: string;
  readonly timestamp: number;
  readonly value: number;
  readonly text: string;
  readonly tone: "bullish" | "bearish" | "neutral";
  readonly position: "above" | "below";
  readonly shape: "arrow" | "diamond";
}

export interface ReplayPaperState {
  readonly symbol: string;
  readonly startingCash: number;
  readonly cursorTimestamp: number | null;
  readonly cursorSpot: number | null;
  readonly events: readonly ReplayTradeEvent[];
  readonly nextSeq: number;
  readonly lastError: string | null;
}

export interface ReplayOpenOrderRequest {
  readonly structure: ReplayStructureKind;
  readonly strike: number;
  readonly spreadWidth: number;
  readonly dte: number;
  readonly iv: number;
  readonly quantity: number;
}

export type ReplayPaperAction =
  | Readonly<{ type: "reset"; symbol: string; startingCash?: number }>
  | Readonly<{ type: "sync-bar"; timestamp: number; spot: number }>
  | Readonly<{ type: "open"; request: ReplayOpenOrderRequest }>
  | Readonly<{ type: "close"; tradeId: string }>
  | Readonly<{ type: "clear-error" }>;

const round2 = (value: number): number => Math.round(value * 100) / 100;

export const priceOptionBS = (
  spot: number,
  strike: number,
  years: number,
  iv: number,
  right: "C" | "P",
  rate: number = REPLAY_DEFAULT_RATE
): number => {
  if (
    !(
      Number.isFinite(spot) &&
      spot > 0 &&
      Number.isFinite(strike) &&
      strike > 0
    )
  ) {
    return 0;
  }
  const intrinsic = Math.max(0, right === "C" ? spot - strike : strike - spot);
  if (!Number.isFinite(years) || years <= 0) {
    return round2(intrinsic);
  }
  const result = blackScholes({
    right: right === "C" ? "call" : "put",
    spot,
    strike,
    years,
    volatility: iv,
    rate,
    dividendYield: 0,
  });
  if (result === null) {
    return round2(intrinsic);
  }
  return round2(Math.max(0.01, result.price));
};

export const priceReplayStructure = (
  params: Readonly<{
    structure: ReplayStructureKind;
    spot: number;
    strike: number;
    spreadWidth: number;
    remainingDte: number;
    iv: number;
  }>
): number => {
  const { structure, spot, strike, spreadWidth, remainingDte, iv } = params;
  const years = Math.max(0, remainingDte) / DAYS_PER_YEAR;
  if (structure === "long-call") {
    return priceOptionBS(spot, strike, years, iv, "C");
  }
  if (structure === "long-put") {
    return priceOptionBS(spot, strike, years, iv, "P");
  }
  const right = structure === "bull-call-debit" ? "C" : "P";
  const shortStrike =
    structure === "bull-call-debit"
      ? strike + spreadWidth
      : Math.max(0.5, strike - spreadWidth);
  const longLeg = priceOptionBS(spot, strike, years, iv, right);
  const shortLeg = priceOptionBS(spot, shortStrike, years, iv, right);
  const raw = round2(Math.max(0, longLeg - shortLeg));
  return remainingDte <= 0 ? raw : Math.max(0.01, raw);
};

export const createInitialReplayPaperState = (
  symbol: string,
  startingCash: number = REPLAY_DEFAULT_CASH
): ReplayPaperState => ({
  symbol,
  startingCash,
  cursorTimestamp: null,
  cursorSpot: null,
  events: [],
  nextSeq: 1,
  lastError: null,
});

const remainingDteAt = (trade: ReplayTradeSpec, timestamp: number): number => {
  const elapsedDays = Math.max(0, (timestamp - trade.entryTimestamp) / DAY_MS);
  return Math.max(0, trade.initialDte - elapsedDays);
};

const updateDrawdown = (
  value: number,
  peak: number,
  currentMax: number
): { peak: number; maxDrawdownPct: number } => {
  const nextPeak = value > peak ? value : peak;
  if (nextPeak <= 0 || value >= nextPeak) {
    return { peak: nextPeak, maxDrawdownPct: currentMax };
  }
  const dd = round2(((nextPeak - value) / nextPeak) * 100);
  return { peak: nextPeak, maxDrawdownPct: Math.max(dd, currentMax) };
};

const replayEventHistory = (state: ReplayPaperState) => {
  const cursorTs = state.cursorTimestamp;
  let cash = state.startingCash;
  const openMap = new Map<string, ReplayTradeSpec>();
  const closedTrades: ReplayClosedTrade[] = [];
  let dd = { peak: state.startingCash, maxDrawdownPct: 0 };

  for (const event of state.events) {
    if (cursorTs !== null && event.barTimestamp > cursorTs) continue;
    if (event.kind === "open") {
      cash = round2(
        cash -
          event.trade.entryPrice * event.trade.quantity * CONTRACT_MULTIPLIER
      );
      openMap.set(event.trade.id, event.trade);
      continue;
    }
    const openTrade = openMap.get(event.tradeId);
    if (openTrade === undefined) continue;
    openMap.delete(event.tradeId);
    const proceeds = round2(
      event.exitPrice * openTrade.quantity * CONTRACT_MULTIPLIER
    );
    const cost = round2(
      openTrade.entryPrice * openTrade.quantity * CONTRACT_MULTIPLIER
    );
    cash = round2(cash + proceeds);
    closedTrades.push({
      trade: openTrade,
      exitTimestamp: event.barTimestamp,
      exitSpot: event.barClose,
      exitPrice: event.exitPrice,
      realizedPnl: round2(proceeds - cost),
      reason: event.reason,
    });
    dd = updateDrawdown(cash, dd.peak, dd.maxDrawdownPct);
  }
  return { cash, closedTrades, dd, openMap };
};

export const deriveReplaySnapshot = (
  state: ReplayPaperState
): ReplayPaperSnapshot => {
  const { cash, closedTrades, dd, openMap } = replayEventHistory(state);
  const openPositions: ReplayOpenPosition[] = [];
  for (const trade of openMap.values()) {
    const spot = state.cursorSpot ?? trade.entrySpot;
    const ts = state.cursorTimestamp ?? trade.entryTimestamp;
    const remDte = remainingDteAt(trade, ts);
    const currentPrice = priceReplayStructure({
      structure: trade.structure,
      spot,
      strike: trade.strike,
      spreadWidth: trade.spreadWidth,
      remainingDte: remDte,
      iv: trade.iv,
    });
    const costBasis = round2(
      trade.entryPrice * trade.quantity * CONTRACT_MULTIPLIER
    );
    const markValue = round2(
      currentPrice * trade.quantity * CONTRACT_MULTIPLIER
    );
    openPositions.push({
      trade,
      currentPrice,
      remainingDte: round2(remDte),
      costBasis,
      markValue,
      unrealizedPnl: round2(markValue - costBasis),
    });
  }

  const openValue = round2(
    openPositions.reduce((sum, p) => sum + p.markValue, 0)
  );
  const equity = round2(cash + openValue);
  const finalDd = updateDrawdown(equity, dd.peak, dd.maxDrawdownPct);
  const realizedPnl = round2(
    closedTrades.reduce((sum, c) => sum + c.realizedPnl, 0)
  );
  const unrealizedPnl = round2(
    openPositions.reduce((sum, p) => sum + p.unrealizedPnl, 0)
  );
  const wins = closedTrades.filter((c) => c.realizedPnl > 0).length;
  const winRate =
    closedTrades.length === 0
      ? null
      : round2((wins / closedTrades.length) * 100);

  return {
    startingCash: state.startingCash,
    cash,
    openValue,
    equity,
    realizedPnl,
    unrealizedPnl,
    openPositions,
    closedTrades,
    winRate,
    maxDrawdownPct: finalDd.maxDrawdownPct,
  };
};

export interface ReplayOrderEvaluation {
  readonly accepted: boolean;
  readonly entryPrice: number;
  readonly maxLoss: number;
  readonly maxLossPct: number | null;
  readonly reasons: readonly string[];
}

const validateRequestFields = (request: ReplayOpenOrderRequest): string[] => {
  const reasons: string[] = [];
  if (!Number.isInteger(request.quantity) || request.quantity < 1) {
    reasons.push("Quantity must be a positive whole number.");
  }
  if (!(Number.isFinite(request.strike) && request.strike > 0)) {
    reasons.push("Strike must be positive.");
  }
  if (!(Number.isFinite(request.dte) && request.dte >= 1)) {
    reasons.push("DTE must be at least 1 day.");
  }
  if (
    !(
      Number.isFinite(request.iv) &&
      request.iv >= REPLAY_MIN_IV &&
      request.iv <= REPLAY_MAX_IV
    )
  ) {
    reasons.push("IV must be between 5% and 200%.");
  }
  const isVertical =
    request.structure === "bull-call-debit" ||
    request.structure === "bear-put-debit";
  if (
    isVertical &&
    !(Number.isFinite(request.spreadWidth) && request.spreadWidth > 0)
  ) {
    reasons.push("Spread width must be positive for vertical spreads.");
  }
  if (
    request.structure === "bear-put-debit" &&
    request.strike <= request.spreadWidth
  ) {
    reasons.push("Long put strike must exceed spread width.");
  }
  return reasons;
};

const evaluateEquityCaps = (
  snapshot: ReplayPaperSnapshot,
  request: ReplayOpenOrderRequest,
  maxLoss: number,
  maxLossPct: number | null
): string[] => {
  const reasons: string[] = [];
  const equity = snapshot.equity;
  if (equity <= 0) {
    reasons.push("Replay equity is not positive: no new positions.");
    return reasons;
  }
  const maxLossLimit = round2((equity * MAX_LOSS_PCT) / 100);
  if (maxLoss > maxLossLimit + 1e-6) {
    reasons.push(
      `Max loss $${maxLoss} is ${maxLossPct}%; the limit is ${MAX_LOSS_PCT}% ($${maxLossLimit}).`
    );
  }
  const openTotalPremium = snapshot.openPositions.reduce(
    (sum, p) => sum + p.costBasis,
    0
  );
  const totalCap = round2((equity * LEAPS_CAP_PCT) / 100);
  if (openTotalPremium + maxLoss > totalCap + 1e-6) {
    reasons.push(
      `Per-name premium cap: total open premium would be $${round2(openTotalPremium + maxLoss)} (max ${LEAPS_CAP_PCT}% = $${totalCap}).`
    );
  }
  if (request.dte < LEAPS_MIN_DTE) {
    const openShortPremium = snapshot.openPositions
      .filter((p) => p.remainingDte < LEAPS_MIN_DTE)
      .reduce((sum, p) => sum + p.costBasis, 0);
    const shortCap = round2((equity * SHORT_CAP_PCT) / 100);
    if (openShortPremium + maxLoss > shortCap + 1e-6) {
      reasons.push(
        `Short-dated premium cap: $${round2(openShortPremium + maxLoss)} exceeds ${SHORT_CAP_PCT}% ($${shortCap}).`
      );
    }
  }
  return reasons;
};

export const evaluateReplayOptionOrder = (
  state: ReplayPaperState,
  request: ReplayOpenOrderRequest
): ReplayOrderEvaluation => {
  if (state.cursorSpot === null || state.cursorTimestamp === null) {
    return {
      accepted: false,
      entryPrice: 0,
      maxLoss: 0,
      maxLossPct: null,
      reasons: [
        "Start bar replay to select a bar before opening a replay trade.",
      ],
    };
  }
  const reasons = validateRequestFields(request);
  const entryPrice = priceReplayStructure({
    structure: request.structure,
    spot: state.cursorSpot,
    strike: request.strike,
    spreadWidth: request.spreadWidth,
    remainingDte: request.dte,
    iv: request.iv,
  });
  const maxLoss = round2(
    entryPrice * Math.max(0, request.quantity) * CONTRACT_MULTIPLIER
  );
  const snapshot = deriveReplaySnapshot(state);
  const maxLossPct =
    snapshot.equity > 0 ? round2((maxLoss / snapshot.equity) * 100) : null;

  reasons.push(...evaluateEquityCaps(snapshot, request, maxLoss, maxLossPct));
  if (maxLoss > snapshot.cash + 1e-6) {
    reasons.push(
      `Insufficient replay cash ($${snapshot.cash}) for debit $${maxLoss}.`
    );
  }

  return {
    accepted: reasons.length === 0,
    entryPrice,
    maxLoss,
    maxLossPct,
    reasons,
  };
};

const syncBarAction = (
  state: ReplayPaperState,
  timestamp: number,
  spot: number
): ReplayPaperState => {
  const trimmed = state.events.filter(
    (event) => event.barTimestamp <= timestamp
  );
  const nextBase: ReplayPaperState = {
    ...state,
    cursorTimestamp: timestamp,
    cursorSpot: spot,
    events: trimmed,
    lastError: null,
  };
  const snapshot = deriveReplaySnapshot(nextBase);
  const expiredEvents: ReplayTradeEvent[] = snapshot.openPositions
    .filter((pos) => pos.remainingDte <= 0)
    .map((pos) => ({
      kind: "close",
      barTimestamp: timestamp,
      barClose: spot,
      tradeId: pos.trade.id,
      exitPrice: pos.currentPrice,
      reason: "expired",
    }));
  return expiredEvents.length === 0
    ? nextBase
    : { ...nextBase, events: [...trimmed, ...expiredEvents] };
};

export const replayPaperReducer = (
  state: ReplayPaperState,
  action: ReplayPaperAction
): ReplayPaperState => {
  if (action.type === "reset") {
    return createInitialReplayPaperState(
      action.symbol,
      action.startingCash ?? state.startingCash
    );
  }
  if (action.type === "clear-error") {
    return state.lastError === null ? state : { ...state, lastError: null };
  }
  if (action.type === "sync-bar") {
    return syncBarAction(state, action.timestamp, action.spot);
  }
  if (action.type === "open") {
    const evaluation = evaluateReplayOptionOrder(state, action.request);
    if (
      !evaluation.accepted ||
      state.cursorTimestamp === null ||
      state.cursorSpot === null
    ) {
      return {
        ...state,
        lastError: evaluation.reasons.join(" "),
      };
    }
    const trade: ReplayTradeSpec = {
      id: `replay-${state.nextSeq}`,
      symbol: state.symbol,
      structure: action.request.structure,
      strike: action.request.strike,
      spreadWidth: action.request.spreadWidth,
      initialDte: action.request.dte,
      iv: action.request.iv,
      quantity: action.request.quantity,
      entryTimestamp: state.cursorTimestamp,
      entrySpot: state.cursorSpot,
      entryPrice: evaluation.entryPrice,
    };
    return {
      ...state,
      nextSeq: state.nextSeq + 1,
      lastError: null,
      events: [
        ...state.events,
        {
          kind: "open",
          barTimestamp: state.cursorTimestamp,
          barClose: state.cursorSpot,
          trade,
        },
      ],
    };
  }
  if (state.cursorTimestamp === null || state.cursorSpot === null) {
    return state;
  }
  const openPos = deriveReplaySnapshot(state).openPositions.find(
    (p) => p.trade.id === action.tradeId
  );
  if (openPos === undefined) {
    return state;
  }
  return {
    ...state,
    lastError: null,
    events: [
      ...state.events,
      {
        kind: "close",
        barTimestamp: state.cursorTimestamp,
        barClose: state.cursorSpot,
        tradeId: openPos.trade.id,
        exitPrice: openPos.currentPrice,
        reason: "manual",
      },
    ],
  };
};

const structureShortTag = (structure: ReplayStructureKind): string => {
  switch (structure) {
    case "long-call":
      return "Buy Call";
    case "long-put":
      return "Buy Put";
    case "bull-call-debit":
      return "Call Spread";
    case "bear-put-debit":
      return "Put Spread";
  }
};

export const replayTradesToChartMarkers = (
  state: ReplayPaperState
): readonly ReplayChartMarker[] => {
  const snapshot = deriveReplaySnapshot(state);
  const markers: ReplayChartMarker[] = [];
  const allTrades: readonly ReplayTradeSpec[] = [
    ...snapshot.openPositions.map((p) => p.trade),
    ...snapshot.closedTrades.map((c) => c.trade),
  ];

  for (const trade of allTrades) {
    const bullish =
      trade.structure === "long-call" || trade.structure === "bull-call-debit";
    markers.push({
      id: `${trade.id}-open`,
      timestamp: trade.entryTimestamp,
      value: trade.entrySpot,
      text: `${structureShortTag(trade.structure)} ${trade.strike} x${trade.quantity}`,
      tone: bullish ? "bullish" : "bearish",
      position: bullish ? "below" : "above",
      shape: "arrow",
    });
  }

  for (const closed of snapshot.closedTrades) {
    const amt = Math.abs(closed.realizedPnl).toFixed(0);
    const signedAmt = closed.realizedPnl >= 0 ? `+${amt}` : `-${amt}`;
    markers.push({
      id: `${closed.trade.id}-close`,
      timestamp: closed.exitTimestamp,
      value: closed.exitSpot,
      text: `${closed.reason === "expired" ? "Exp" : "Close"} ${signedAmt}`,
      tone: closed.realizedPnl >= 0 ? "bullish" : "bearish",
      position: "above",
      shape: "diamond",
    });
  }

  return markers;
};

// Computes a future YYYYMMDD expiry date relative to `today` for handing off a replay setup
// into the persistent Paper Trading Ticket without sending an expired historical date.
export const futurePaperExpiryFromDte = (
  dte: number,
  today: Date = new Date()
): string => {
  const days = Math.max(1, Math.round(dte));
  const target = new Date(
    Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() + days
    )
  );
  return target.toISOString().slice(0, 10).replaceAll("-", "");
};
