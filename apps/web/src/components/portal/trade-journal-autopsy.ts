// What: pure deterministic behavioral autopsy, tilt/revenge detection, US 30-day wash-sale
// window tracking, and losing-trade process post-mortem over IBKR trade journal executions.
// Used by: apps/web/src/components/portal/trade-journal.tsx.
// Read-only research and discipline aid only; never places, modifies, or authorizes orders.
import type { PortfolioMonitorExecution } from "@darkfactory/api";

import {
  chronologicalFills,
  type JournalAttachedTradePlan,
  latestExecutions,
  mergeJournalPlansWithFills,
  sideLabel,
} from "./trade-journal-model.ts";

export const DEFAULT_TILT_COOLDOWN_MINUTES = 15;
const DEFAULT_SIZE_ESCALATION_RATIO = 1.5;
const DEFAULT_OVERSIZED_MEDIAN_RATIO = 1.75;
const DEFAULT_FEE_DRAG_LOSS_RATIO = 0.25;
export const US_WASH_SALE_WINDOW_DAYS = 30;

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const OPTION_MULTIPLIER = 100;

export type SessionBucketId =
  | "premarket"
  | "open"
  | "midday"
  | "power-hour"
  | "after-hours"
  | "unparsed";

export type SessionBucketRow = Readonly<{
  id: SessionBucketId;
  label: string;
  trades: number;
  wins: number;
  losses: number;
  realized: number;
  winRate: number | null;
}>;

export type TiltFlagKind = "rapid-reentry" | "size-escalation" | "streak-creep";

export type TiltFlag = Readonly<{
  tradeKey: string;
  symbol: string;
  time: string;
  kind: TiltFlagKind;
  realized: number;
  notional: number;
  minutesSincePriorLoss: number | null;
  detail: string;
}>;

export type WashSaleFlag = Readonly<{
  tradeKey: string;
  symbol: string;
  lossDate: string;
  lossAmount: number;
  repurchaseDate: string;
  daysApart: number;
  clearDate: string;
}>;

export type PostMortemCategory =
  | "plan-breach"
  | "tilt-reentry"
  | "oversized"
  | "fee-drag"
  | "clean-process-loss";

export type LosingTradePostMortem = Readonly<{
  tradeKey: string;
  symbol: string;
  time: string;
  realized: number;
  commissions: number;
  notional: number;
  category: PostMortemCategory;
  reason: string;
  rule: string;
}>;

export type JournalLeakFinding = Readonly<{
  id: string;
  title: string;
  impactDollars: number;
  detail: string;
}>;

export type JournalAutopsyOptions = Readonly<{
  cooldownMinutes?: number;
  sizeEscalationRatio?: number;
  oversizedMedianRatio?: number;
  feeDragLossRatio?: number;
}>;

export type TradeJournalAutopsy = Readonly<{
  closedTradeCount: number;
  profitFactor: number | null;
  expectancy: number | null;
  lossAsymmetryRatio: number | null;
  feeDragPct: number | null;
  sessionBuckets: readonly SessionBucketRow[];
  tiltFlags: readonly TiltFlag[];
  tiltPnlImpact: number;
  washSaleFlags: readonly WashSaleFlag[];
  washSaleAtRiskLoss: number;
  postMortems: readonly LosingTradePostMortem[];
  processLossCount: number;
  cleanLossCount: number;
  topLeaks: readonly JournalLeakFinding[];
}>;

type ParsedClock = Readonly<{
  dateIso: string;
  dayEpochMs: number;
  epochMs: number;
  minutesFromMidnight: number;
}>;

type ClosedTrade = Readonly<{
  key: string;
  symbol: string;
  underlying: string;
  orderRef: string;
  time: string;
  clock: ParsedClock | null;
  realized: number;
  commissions: number;
  notional: number;
  permId: number | null;
}>;

const SESSION_LABELS: Readonly<Record<SessionBucketId, string>> = {
  "after-hours": "After-hours (16:00+)",
  midday: "Midday (10:30-14:30)",
  open: "Open (09:30-10:30)",
  "power-hour": "Power hour (14:30-16:00)",
  premarket: "Premarket (<09:30)",
  unparsed: "Unparsed time",
};

const SESSION_ORDER: readonly SessionBucketId[] = [
  "premarket",
  "open",
  "midday",
  "power-hour",
  "after-hours",
  "unparsed",
];

const POST_MORTEM_RULES: Readonly<Record<PostMortemCategory, string>> = {
  "clean-process-loss": "Process clean; treat as normal strategy variance.",
  "fee-drag": "Avoid low-edge churn where commissions absorb expected gain.",
  oversized: "Cap every position inside the 2% NLV defined-risk limit.",
  "plan-breach": "Honor the attached stop without widening defined risk.",
  "tilt-reentry": "Enforce a 15-minute cooldown after any realized loss.",
};

const IBKR_CLOCK_RE =
  /^(\d{4})(\d{2})(\d{2})[ -](\d{2}):(\d{2}):(\d{2})(?:\s+(\S.*))?$/u;

const EASTERN_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  second: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

const EASTERN_ZONE_ALIASES: Readonly<Record<string, true>> = {
  "America/New_York": true,
  EDT: true,
  EST: true,
  EST5EDT: true,
  "US/Eastern": true,
};

const UTC_ZONE_ALIASES: Readonly<Record<string, true>> = {
  "Etc/UTC": true,
  GMT: true,
  UTC: true,
  Z: true,
};

const zoneOffsetMs = (utcGuessMs: number, timeZone: string): number => {
  const formatter =
    timeZone === "America/New_York"
      ? EASTERN_FORMATTER
      : new Intl.DateTimeFormat("en-CA", {
          day: "2-digit",
          hour: "2-digit",
          hourCycle: "h23",
          minute: "2-digit",
          month: "2-digit",
          second: "2-digit",
          timeZone,
          year: "numeric",
        });
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(utcGuessMs))) {
    map[part.type] = part.value;
  }
  const localAsUtc = Date.UTC(
    Number(map["year"]),
    Number(map["month"]) - 1,
    Number(map["day"]),
    Number(map["hour"]),
    Number(map["minute"]),
    Number(map["second"])
  );
  return localAsUtc - utcGuessMs;
};

const toEpochMs = (wallUtcMs: number, rawZone: string | undefined): number => {
  const zone = rawZone?.trim() ?? "";
  if (UTC_ZONE_ALIASES[zone] === true) return wallUtcMs;
  const resolvedZone =
    zone === "" || EASTERN_ZONE_ALIASES[zone] === true
      ? "America/New_York"
      : zone;
  try {
    const firstOffset = zoneOffsetMs(wallUtcMs, resolvedZone);
    const approxUtc = wallUtcMs - firstOffset;
    const secondOffset = zoneOffsetMs(approxUtc, resolvedZone);
    return wallUtcMs - secondOffset;
  } catch {
    const offset = zoneOffsetMs(wallUtcMs, "America/New_York");
    return wallUtcMs - offset;
  }
};

/** Parses an IBKR "YYYYMMDD HH:MM:SS [zone]" string into true UTC epochMs and America/New_York session date/minutes. */
export const parseIbkrClock = (time: string): ParsedClock | null => {
  const match = IBKR_CLOCK_RE.exec(time.trim());
  if (match === null) return null;
  const wallUtcMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6])
  );
  const epochMs = toEpochMs(wallUtcMs, match[7]);
  const map: Record<string, string> = {};
  for (const part of EASTERN_FORMATTER.formatToParts(new Date(epochMs))) {
    map[part.type] = part.value;
  }
  const year = Number(map["year"]);
  const month = Number(map["month"]);
  const day = Number(map["day"]);
  const hour = Number(map["hour"]);
  const minute = Number(map["minute"]);
  return {
    dateIso: `${map["year"]}-${map["month"]}-${map["day"]}`,
    dayEpochMs: Date.UTC(year, month - 1, day),
    epochMs,
    minutesFromMidnight: hour * 60 + minute,
  };
};

const addCalendarDaysIso = (dayEpochMs: number, days: number): string => {
  const dt = new Date(dayEpochMs + days * MS_PER_DAY);
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const sessionBucketOf = (clock: ParsedClock | null): SessionBucketId => {
  if (clock === null) return "unparsed";
  const mins = clock.minutesFromMidnight;
  if (mins < 9 * 60 + 30) return "premarket";
  if (mins < 10 * 60 + 30) return "open";
  if (mins < 14 * 60 + 30) return "midday";
  if (mins < 16 * 60) return "power-hour";
  return "after-hours";
};

const fillNotional = (execution: PortfolioMonitorExecution): number => {
  const mult = execution.secType === "OPT" ? OPTION_MULTIPLIER : 1;
  return Math.abs((execution.shares ?? 0) * (execution.price ?? 0) * mult);
};

const medianOf = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

const groupClosedTrades = (
  orderedFills: readonly PortfolioMonitorExecution[]
): ClosedTrade[] => {
  const grouped = new Map<
    string,
    {
      symbol: string;
      underlying: string;
      orderRef: string;
      time: string;
      clock: ParsedClock | null;
      realized: number;
      commissions: number;
      notional: number;
      permId: number | null;
    }
  >();

  for (const [index, fill] of orderedFills.entries()) {
    if (fill.realized === null || fill.realized === 0) continue;
    const key = fill.permId === null ? `fill:${index}` : `perm:${fill.permId}`;
    const existing = grouped.get(key);
    const label = fill.localSymbol === "" ? fill.symbol : fill.localSymbol;
    const notional = fillNotional(fill);
    const commission = fill.commission ?? 0;
    if (existing === undefined) {
      grouped.set(key, {
        clock: parseIbkrClock(fill.time),
        commissions: commission,
        notional,
        orderRef: fill.orderRef.trim(),
        permId: fill.permId,
        realized: fill.realized,
        symbol: label,
        time: fill.time,
        underlying: fill.symbol,
      });
    } else {
      existing.realized += fill.realized;
      existing.commissions += commission;
      existing.notional += notional;
      existing.time = fill.time;
      existing.clock = parseIbkrClock(fill.time);
    }
  }

  return [...grouped.entries()]
    .filter(([, trade]) => trade.realized !== 0)
    .map(([key, trade]) => ({ key, ...trade }));
};

const buildSessionBuckets = (
  trades: readonly ClosedTrade[]
): SessionBucketRow[] => {
  const buckets = new Map<
    SessionBucketId,
    { trades: number; wins: number; losses: number; realized: number }
  >();
  for (const trade of trades) {
    const id = sessionBucketOf(trade.clock);
    const cur = buckets.get(id) ?? {
      losses: 0,
      realized: 0,
      trades: 0,
      wins: 0,
    };
    cur.trades += 1;
    cur.realized += trade.realized;
    if (trade.realized > 0) cur.wins += 1;
    else cur.losses += 1;
    buckets.set(id, cur);
  }
  const rows: SessionBucketRow[] = [];
  for (const id of SESSION_ORDER) {
    const bucket = buckets.get(id);
    if (bucket === undefined) continue;
    rows.push({
      id,
      label: SESSION_LABELS[id],
      losses: bucket.losses,
      realized: bucket.realized,
      trades: bucket.trades,
      winRate: bucket.wins / bucket.trades,
      wins: bucket.wins,
    });
  }
  return rows;
};

const classifyPostLossTilt = (
  trade: ClosedTrade,
  priorLoss: ClosedTrade,
  consecutiveLosses: number,
  cooldownMinutes: number,
  sizeEscalationRatio: number
): TiltFlag | null => {
  const minutesSince =
    trade.clock !== null && priorLoss.clock !== null
      ? (trade.clock.epochMs - priorLoss.clock.epochMs) / MS_PER_MINUTE
      : null;
  if (
    minutesSince !== null &&
    minutesSince >= 0 &&
    minutesSince <= cooldownMinutes
  ) {
    return {
      detail: `Re-entered ${Math.round(minutesSince)}m after losing ${priorLoss.symbol} (cooldown ${cooldownMinutes}m).`,
      kind: "rapid-reentry",
      minutesSincePriorLoss: minutesSince,
      notional: trade.notional,
      realized: trade.realized,
      symbol: trade.symbol,
      time: trade.time,
      tradeKey: trade.key,
    };
  }
  if (
    priorLoss.notional <= 0 ||
    trade.notional < priorLoss.notional * sizeEscalationRatio
  ) {
    return null;
  }
  const ratio = (trade.notional / priorLoss.notional).toFixed(2);
  const isStreak = consecutiveLosses >= 2;
  return {
    detail: isStreak
      ? `Increased size ${ratio}x after ${consecutiveLosses} consecutive losses.`
      : `Escalated notional ${ratio}x immediately after a loss.`,
    kind: isStreak ? "streak-creep" : "size-escalation",
    minutesSincePriorLoss: minutesSince,
    notional: trade.notional,
    realized: trade.realized,
    symbol: trade.symbol,
    time: trade.time,
    tradeKey: trade.key,
  };
};

const detectTiltFlags = (
  trades: readonly ClosedTrade[],
  cooldownMinutes: number,
  sizeEscalationRatio: number
): TiltFlag[] => {
  const flags: TiltFlag[] = [];
  let priorLoss: ClosedTrade | null = null;
  let consecutiveLosses = 0;

  for (const trade of trades) {
    if (priorLoss !== null) {
      const flag = classifyPostLossTilt(
        trade,
        priorLoss,
        consecutiveLosses,
        cooldownMinutes,
        sizeEscalationRatio
      );
      if (flag !== null) flags.push(flag);
    }

    if (trade.realized < 0) {
      priorLoss = trade;
      consecutiveLosses += 1;
    } else {
      priorLoss = null;
      consecutiveLosses = 0;
    }
  }
  return flags;
};

const detectWashSales = (
  trades: readonly ClosedTrade[],
  orderedFills: readonly PortfolioMonitorExecution[]
): WashSaleFlag[] => {
  const buyEvents = orderedFills
    .filter((fill) => sideLabel(fill.side) === "Buy")
    .map((fill) => ({
      clock: parseIbkrClock(fill.time),
      permId: fill.permId,
      underlying: fill.symbol,
    }))
    .filter(
      (
        event
      ): event is Readonly<{
        clock: ParsedClock;
        permId: number | null;
        underlying: string;
      }> => event.clock !== null
    );

  const flags: WashSaleFlag[] = [];
  for (const trade of trades) {
    if (trade.realized >= 0 || trade.clock === null) continue;
    const lossClock = trade.clock;
    // Flag any repurchase of the same underlying strictly after the losing close within 30 calendar days.
    const repurchase = buyEvents.find((buy) => {
      if (buy.underlying !== trade.underlying) return false;
      if (trade.permId !== null && buy.permId === trade.permId) return false;
      if (buy.clock.epochMs <= lossClock.epochMs) return false;
      const daysApart = Math.floor(
        (buy.clock.dayEpochMs - lossClock.dayEpochMs) / MS_PER_DAY
      );
      return daysApart >= 0 && daysApart <= US_WASH_SALE_WINDOW_DAYS;
    });
    if (repurchase === undefined) continue;
    const daysApart = Math.floor(
      (repurchase.clock.dayEpochMs - lossClock.dayEpochMs) / MS_PER_DAY
    );
    flags.push({
      clearDate: addCalendarDaysIso(
        lossClock.dayEpochMs,
        US_WASH_SALE_WINDOW_DAYS + 1
      ),
      daysApart,
      lossAmount: Math.abs(trade.realized),
      lossDate: lossClock.dateIso,
      repurchaseDate: repurchase.clock.dateIso,
      symbol: trade.underlying,
      tradeKey: trade.key,
    });
  }
  return flags;
};

const buildPostMortems = (
  trades: readonly ClosedTrade[],
  tiltByKey: ReadonlyMap<string, TiltFlag>,
  breachedSymbols: ReadonlySet<string>,
  oversizedMedianRatio: number,
  feeDragLossRatio: number
): LosingTradePostMortem[] => {
  const medianNotional = medianOf(
    trades.map((trade) => trade.notional).filter((n) => n > 0)
  );
  const canCheckOversized = trades.length >= 3 && medianNotional > 0;
  const rows: LosingTradePostMortem[] = [];

  for (const trade of trades) {
    if (trade.realized >= 0) continue;
    const absLoss = Math.abs(trade.realized);
    const tilt = tiltByKey.get(trade.key);
    let category: PostMortemCategory;
    let reason: string;

    const isPlanBreach =
      breachedSymbols.has(trade.key) ||
      (trade.orderRef !== "" && breachedSymbols.has(`ref:${trade.orderRef}`));
    if (isPlanBreach) {
      category = "plan-breach";
      reason = "Closed at or beyond the attached stop plan.";
    } else if (tilt !== undefined) {
      category = "tilt-reentry";
      reason = tilt.detail;
    } else if (
      canCheckOversized &&
      trade.notional >= medianNotional * oversizedMedianRatio
    ) {
      category = "oversized";
      reason = `Notional ${(trade.notional / medianNotional).toFixed(2)}x median trade size.`;
    } else if (trade.commissions >= absLoss * feeDragLossRatio) {
      category = "fee-drag";
      reason = `Commissions were ${((trade.commissions / absLoss) * 100).toFixed(0)}% of the loss.`;
    } else {
      category = "clean-process-loss";
      reason = "No tilt, oversize, fee-drag, or plan breach detected.";
    }

    rows.push({
      category,
      commissions: trade.commissions,
      notional: trade.notional,
      realized: trade.realized,
      reason,
      rule: POST_MORTEM_RULES[category],
      symbol: trade.symbol,
      time: trade.time,
      tradeKey: trade.key,
    });
  }
  return rows;
};

const buildTopLeaks = (params: {
  sessionBuckets: readonly SessionBucketRow[];
  tiltFlags: readonly TiltFlag[];
  tiltPnlImpact: number;
  washSaleAtRiskLoss: number;
  washSaleCount: number;
  lossAsymmetryRatio: number | null;
  largestLoss: number;
  feeDragPct: number | null;
  totalCommissions: number;
}): JournalLeakFinding[] => {
  const findings: JournalLeakFinding[] = [];

  const worstSession = [...params.sessionBuckets]
    .filter((bucket) => bucket.realized < 0)
    .sort((a, b) => a.realized - b.realized)[0];
  if (worstSession !== undefined) {
    findings.push({
      detail: `${worstSession.label} lost $${Math.abs(worstSession.realized).toFixed(2)} across ${worstSession.trades} trade(s).`,
      id: `session:${worstSession.id}`,
      impactDollars: Math.abs(worstSession.realized),
      title: `Weakest window: ${worstSession.label}`,
    });
  }

  if (params.tiltFlags.length > 0 && params.tiltPnlImpact < 0) {
    findings.push({
      detail: `${params.tiltFlags.length} tilted/revenge trade(s) netted -$${Math.abs(params.tiltPnlImpact).toFixed(2)}.`,
      id: "tilt-drag",
      impactDollars: Math.abs(params.tiltPnlImpact),
      title: "Tilt and revenge re-entry drag",
    });
  }

  if (params.lossAsymmetryRatio !== null && params.lossAsymmetryRatio > 2) {
    findings.push({
      detail: `Largest loss ($${params.largestLoss.toFixed(2)}) is ${params.lossAsymmetryRatio.toFixed(2)}x average win.`,
      id: "loss-asymmetry",
      impactDollars: params.largestLoss,
      title: "Tail loss asymmetry (>2x avg win)",
    });
  }

  if (params.washSaleCount > 0) {
    findings.push({
      detail: `${params.washSaleCount} loss(es) had a same-underlying buy within 30 days ($${params.washSaleAtRiskLoss.toFixed(2)} at risk).`,
      id: "wash-sale",
      impactDollars: params.washSaleAtRiskLoss,
      title: "30-day wash-sale deferral risk",
    });
  }

  if (params.feeDragPct !== null && params.feeDragPct >= 0.15) {
    findings.push({
      detail: `Commissions ($${params.totalCommissions.toFixed(2)}) absorbed ${(params.feeDragPct * 100).toFixed(1)}% of gross wins.`,
      id: "fee-drag",
      impactDollars: params.totalCommissions,
      title: "Elevated commission drag (>=15% of gross wins)",
    });
  }

  return findings.sort((a, b) => b.impactDollars - a.impactDollars).slice(0, 3);
};

const collectBreachedPlanKeys = (
  plans: readonly JournalAttachedTradePlan[],
  deduped: readonly PortfolioMonitorExecution[]
): Set<string> => {
  const breached = new Set<string>();
  if (plans.length === 0) return breached;
  for (const merged of mergeJournalPlansWithFills(plans, deduped)) {
    // AttachedExitPlan stores per-share option prices (signed negative for credit spreads) and
    // contract counts, while IBKR realizedPnl is in dollars (100x per option contract).
    const perShareStopDistance = Math.abs(
      Math.abs(merged.plan.entryPrice) -
        merged.plan.attachedExitPlan.stopLossPrice
    );
    const plannedStopRisk =
      perShareStopDistance * merged.plan.quantity * OPTION_MULTIPLIER;
    if (
      merged.outcome !== "loser" ||
      merged.realizedPnl === null ||
      plannedStopRisk <= 0 ||
      Math.abs(merged.realizedPnl) <= plannedStopRisk
    ) {
      continue;
    }
    // mergeJournalPlansWithFills only yields a non-open outcome when permId or trimmed orderRef matched.
    breached.add(
      merged.plan.permId !== null && merged.plan.permId !== undefined
        ? `perm:${merged.plan.permId}`
        : `ref:${String(merged.plan.orderRef).trim()}`
    );
  }
  return breached;
};

/** Computes read-only behavioral autopsy, tilt flags, US 30-day wash-sale watch, and losing-trade post-mortems. */
export const buildTradeJournalAutopsy = (
  received: readonly PortfolioMonitorExecution[],
  plans: readonly JournalAttachedTradePlan[] = [],
  options: JournalAutopsyOptions = {}
): TradeJournalAutopsy => {
  const cooldownMinutes =
    options.cooldownMinutes ?? DEFAULT_TILT_COOLDOWN_MINUTES;
  const sizeEscalationRatio =
    options.sizeEscalationRatio ?? DEFAULT_SIZE_ESCALATION_RATIO;
  const oversizedMedianRatio =
    options.oversizedMedianRatio ?? DEFAULT_OVERSIZED_MEDIAN_RATIO;
  const feeDragLossRatio =
    options.feeDragLossRatio ?? DEFAULT_FEE_DRAG_LOSS_RATIO;

  const deduped = latestExecutions(received);
  const orderedFills = chronologicalFills(deduped);
  const trades = groupClosedTrades(orderedFills);

  const wins = trades.filter((t) => t.realized > 0).map((t) => t.realized);
  const losses = trades.filter((t) => t.realized < 0).map((t) => t.realized);
  const grossWins = wins.reduce((sum, x) => sum + x, 0);
  const grossLosses = Math.abs(losses.reduce((sum, x) => sum + x, 0));
  const totalRealized = grossWins - grossLosses;
  const totalCommissions = orderedFills.reduce(
    (sum, fill) => sum + (fill.commission ?? 0),
    0
  );

  const avgWin = wins.length > 0 ? grossWins / wins.length : null;
  const largestLoss =
    losses.length > 0 ? Math.max(...losses.map((x) => Math.abs(x))) : 0;

  const profitFactor =
    grossWins > 0 && grossLosses > 0 ? grossWins / grossLosses : null;
  const expectancy = trades.length > 0 ? totalRealized / trades.length : null;
  const lossAsymmetryRatio =
    avgWin !== null && largestLoss > 0 ? largestLoss / avgWin : null;
  const feeDragPct = grossWins > 0 ? totalCommissions / grossWins : null;

  const sessionBuckets = buildSessionBuckets(trades);
  const tiltFlags = detectTiltFlags(
    trades,
    cooldownMinutes,
    sizeEscalationRatio
  );
  const tiltPnlImpact = tiltFlags.reduce((sum, flag) => sum + flag.realized, 0);
  const tiltByKey = new Map(tiltFlags.map((flag) => [flag.tradeKey, flag]));

  const washSaleFlags = detectWashSales(trades, orderedFills);
  const washSaleAtRiskLoss = washSaleFlags.reduce(
    (sum, flag) => sum + flag.lossAmount,
    0
  );

  const breachedSymbols = collectBreachedPlanKeys(plans, deduped);

  const postMortems = buildPostMortems(
    trades,
    tiltByKey,
    breachedSymbols,
    oversizedMedianRatio,
    feeDragLossRatio
  );
  const cleanLossCount = postMortems.filter(
    (row) => row.category === "clean-process-loss"
  ).length;
  const processLossCount = postMortems.length - cleanLossCount;

  const topLeaks = buildTopLeaks({
    feeDragPct,
    largestLoss,
    lossAsymmetryRatio,
    sessionBuckets,
    tiltFlags,
    tiltPnlImpact,
    totalCommissions,
    washSaleAtRiskLoss,
    washSaleCount: washSaleFlags.length,
  });

  return {
    cleanLossCount,
    closedTradeCount: trades.length,
    expectancy,
    feeDragPct,
    lossAsymmetryRatio,
    postMortems,
    processLossCount,
    profitFactor,
    sessionBuckets,
    tiltFlags,
    tiltPnlImpact,
    topLeaks,
    washSaleAtRiskLoss,
    washSaleFlags,
  };
};
