// Top-5 / top-5% trade profit concentration and long/short directional symmetry audit.
// Implements the Kwaant RE specification concentration diagnostic and scorecard gates:
//   - Hard fail: total net P&L <= 0 OR top-5 winning trades >= 100% of total net profit
//   - Caution: top-5 winning trades in [50%, 100%) of total net profit
//   - Pass: top-5 winning trades < 50% of total net profit
//   - Directional asymmetry flag: both long and short legs traded, net P&L > 0, and one leg
//     carries >= 100% of net profit while the opposite leg loses money or breaks even.
// Pure research analytics only; never creates, sizes, or authorizes an order.

import {
  CONCENTRATION_CAUTION_THRESHOLD,
  CONCENTRATION_HARD_FAIL_THRESHOLD,
  CONCENTRATION_TOP_N,
  CONCENTRATION_TOP_PCT,
  type ConcentrationFlag,
  type ConcentrationStatus,
  type DirectionalMode,
  type DirectionalSideStats,
  type DirectionalSymmetryAudit,
  type DominantSide,
  type TopTradeEntry,
  type TopTradesSlice,
  type TradeConcentrationAudit,
} from "../contracts/stress-audit.ts";

const DOMINANT_SHARE_THRESHOLD = 0.75;

export type ConcentrationTradeInput = Readonly<{
  pnl: number;
  side: "long" | "short";
  entryT?: string | number | undefined;
  exitT?: string | number | undefined;
}>;

type IndexedTrade = Readonly<{
  index: number;
  trade: ConcentrationTradeInput;
}>;

const MAX_JS_DATE_MS = 8.64e15;

const formatTimestamp = (value: string | number | undefined): string | null => {
  if (value === undefined) return null;
  if (typeof value === "string") return value;
  return Number.isFinite(value) && Math.abs(value) <= MAX_JS_DATE_MS
    ? new Date(value).toISOString()
    : null;
};

const formatPct = (value: number): string => `${(value * 100).toFixed(1)}%`;

const sideStats = (
  trades: readonly ConcentrationTradeInput[],
  totalNetPnl: number
): DirectionalSideStats => {
  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  for (const trade of trades) {
    if (trade.pnl > 0) {
      wins += 1;
      grossProfit += trade.pnl;
    } else if (trade.pnl < 0) {
      losses += 1;
      grossLoss += trade.pnl;
    }
  }
  const count = trades.length;
  const netPnl = grossProfit + grossLoss;
  return {
    breakeven: count - wins - losses,
    expectancy: count === 0 ? null : netPnl / count,
    grossLoss,
    grossProfit,
    losses,
    netPnl,
    profitFactor: grossLoss === 0 ? null : grossProfit / Math.abs(grossLoss),
    shareOfNetProfit: totalNetPnl > 0 ? netPnl / totalNetPnl : null,
    trades: count,
    winRate: count === 0 ? null : wins / count,
    wins,
  };
};

const directionalSymmetry = (
  long: DirectionalSideStats,
  short: DirectionalSideStats,
  totalNetPnl: number
): DirectionalSymmetryAudit => {
  let mode: DirectionalMode;
  if (long.trades > 0 && short.trades > 0) mode = "both";
  else if (long.trades > 0) mode = "long_only";
  else mode = "short_only";

  const asymmetric =
    mode === "both" &&
    totalNetPnl > 0 &&
    ((long.netPnl > 0 && short.netPnl <= 0) ||
      (short.netPnl > 0 && long.netPnl <= 0));

  let dominantSide: DominantSide;
  if (totalNetPnl <= 0) {
    dominantSide = "none";
  } else if (mode === "long_only") {
    dominantSide = "long";
  } else if (mode === "short_only") {
    dominantSide = "short";
  } else {
    const longShare = long.netPnl / totalNetPnl;
    const shortShare = short.netPnl / totalNetPnl;
    if (longShare >= DOMINANT_SHARE_THRESHOLD) dominantSide = "long";
    else if (shortShare >= DOMINANT_SHARE_THRESHOLD) dominantSide = "short";
    else dominantSide = "balanced";
  }

  return { asymmetric, dominantSide, long, mode, short };
};

const sliceTopWinners = (
  sortedWinners: readonly IndexedTrade[],
  limit: number,
  totalNetPnl: number,
  grossProfit: number
): TopTradesSlice => {
  const selected = sortedWinners.slice(0, limit);
  let pnl = 0;
  for (const item of selected) pnl += item.trade.pnl;
  return {
    count: selected.length,
    limit,
    netPnlExcludingTop: totalNetPnl - pnl,
    pnl,
    shareOfGrossProfit: grossProfit > 0 ? pnl / grossProfit : null,
    shareOfNetProfit: totalNetPnl > 0 ? pnl / totalNetPnl : null,
  };
};

const buildSummary = (
  totalTrades: number,
  status: ConcentrationStatus,
  top5: TopTradesSlice,
  directional: DirectionalSymmetryAudit
): string => {
  const parts: string[] = [];
  if (status === "unprofitable") {
    parts.push(
      `Strategy is net unprofitable across ${totalTrades} trades; top-5 net-profit share is undefined.`
    );
  } else {
    const share = formatPct(top5.shareOfNetProfit as number);
    if (status === "fail") {
      parts.push(
        `Concentration fail: top ${top5.count} winning trades account for ${share} of net profit across ${totalTrades} trades (remaining trades are non-positive).`
      );
    } else if (status === "caution") {
      parts.push(
        `Concentration caution: top ${top5.count} winning trades account for ${share} of net profit across ${totalTrades} trades (target < 50%).`
      );
    } else {
      parts.push(
        `Broad profit distribution: top ${top5.count} winning trades account for ${share} of net profit across ${totalTrades} trades.`
      );
    }
  }
  if (directional.asymmetric) {
    const winner = directional.long.netPnl > 0 ? "Long" : "Short";
    const loser = winner === "Long" ? "short" : "long";
    parts.push(
      `Directional asymmetry: ${winner} trades carry all net profit while ${loser} trades are non-positive.`
    );
  }
  return parts.join(" ");
};

/**
 * Audits profit concentration (top-5 and top-5% winning trades) and long/short directional
 * symmetry for a non-empty closed trade list.
 */
export const auditNonEmptyTradeConcentration = (
  trades: readonly [ConcentrationTradeInput, ...ConcentrationTradeInput[]]
): TradeConcentrationAudit => {
  let winningTrades = 0;
  let losingTrades = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  const longTrades: ConcentrationTradeInput[] = [];
  const shortTrades: ConcentrationTradeInput[] = [];
  const winners: IndexedTrade[] = [];

  for (let index = 0; index < trades.length; index += 1) {
    const trade = trades[index] as ConcentrationTradeInput;
    if (trade.pnl > 0) {
      winningTrades += 1;
      grossProfit += trade.pnl;
      winners.push({ index, trade });
    } else if (trade.pnl < 0) {
      losingTrades += 1;
      grossLoss += trade.pnl;
    }
    if (trade.side === "long") longTrades.push(trade);
    else shortTrades.push(trade);
  }

  // Deterministic tie-break by original trade index.
  winners.sort((a, b) => b.trade.pnl - a.trade.pnl || a.index - b.index);

  const totalNetPnl = grossProfit + grossLoss;
  const top5 = sliceTopWinners(
    winners,
    CONCENTRATION_TOP_N,
    totalNetPnl,
    grossProfit
  );
  const top5PctLimit = Math.max(
    1,
    Math.ceil(trades.length * CONCENTRATION_TOP_PCT)
  );
  const top5Pct = sliceTopWinners(
    winners,
    top5PctLimit,
    totalNetPnl,
    grossProfit
  );

  const topTrades: TopTradeEntry[] = winners
    .slice(0, CONCENTRATION_TOP_N)
    .map((item, rankIndex) => ({
      entryT: formatTimestamp(item.trade.entryT),
      exitT: formatTimestamp(item.trade.exitT),
      pnl: item.trade.pnl,
      rank: rankIndex + 1,
      shareOfGrossProfit: item.trade.pnl / grossProfit,
      shareOfNetProfit: totalNetPnl > 0 ? item.trade.pnl / totalNetPnl : null,
      side: item.trade.side,
      tradeIndex: item.index,
    }));

  const long = sideStats(longTrades, totalNetPnl);
  const short = sideStats(shortTrades, totalNetPnl);
  const directional = directionalSymmetry(long, short, totalNetPnl);

  const flags: ConcentrationFlag[] = [];
  let status: ConcentrationStatus;
  let hardFail = false;
  let passesStrictThreshold = false;

  if (totalNetPnl <= 0) {
    status = "unprofitable";
    hardFail = true;
    flags.push("unprofitable");
  } else {
    const share = top5.shareOfNetProfit as number;
    if (share >= CONCENTRATION_HARD_FAIL_THRESHOLD) {
      status = "fail";
      hardFail = true;
      flags.push("top5_concentration_fail");
    } else if (share >= CONCENTRATION_CAUTION_THRESHOLD) {
      status = "caution";
      flags.push("top5_concentration_caution");
    } else {
      status = "pass";
      passesStrictThreshold = true;
    }
    if (directional.asymmetric) {
      flags.push("directional_asymmetry");
    }
  }

  const largest = winners[0]?.trade.pnl ?? null;

  return {
    advisoryOnly: true,
    directional,
    flags,
    grossLoss,
    grossProfit,
    hardFail,
    largestTradePnl: largest,
    largestTradeShareOfNetProfit:
      largest !== null && totalNetPnl > 0 ? largest / totalNetPnl : null,
    losingTrades,
    passesStrictThreshold,
    status,
    summary: buildSummary(trades.length, status, top5, directional),
    top5,
    top5Pct,
    topTrades,
    totalNetPnl,
    totalTrades: trades.length,
    winningTrades,
  };
};

/**
 * Audits profit concentration (top-5 and top-5% winning trades) and long/short directional
 * symmetry for a closed trade list. Returns `null` when `trades` is empty.
 */
export const auditTradeConcentration = (
  trades: readonly ConcentrationTradeInput[]
): TradeConcentrationAudit | null => {
  const [first, ...rest] = trades;
  if (first === undefined) return null;
  return auditNonEmptyTradeConcentration([first, ...rest]);
};
