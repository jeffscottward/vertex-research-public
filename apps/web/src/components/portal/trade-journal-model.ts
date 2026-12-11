// What: pure math for the read-only Trade Journal: KPIs, per-symbol rows, the chronological fill
// list and the cumulative realized P&L line, all from the IBKR executions of one snapshot.
// Used by: trade-journal.tsx, trade-journal-chart.tsx, dashboard-widgets.tsx (journal summary).
// See: packages/api/src/contracts/portfolio-monitor.ts (PortfolioMonitorExecutionSchema).
import type {
  AttachedExitPlan,
  PortfolioMonitorExecution,
} from "@darkfactory/api";

import { ibkrTimeKey } from "./portfolio-monitor-model.ts";

type Num = number | null;

export type JournalKpis = Readonly<{
  fills: number;
  /** Sum of the realized P&L IBKR reported; fills without a commission report count as 0. */
  realized: number;
  commissions: number;
  /** Closing trades: closing fills grouped by IBKR order (permId), realized summed per order. */
  closing: number;
  wins: number;
  losses: number;
  /** wins / closing, 0..1; null when no fill closed anything. */
  winRate: Num;
  avgWin: Num;
  avgLoss: Num;
}>;

export type JournalSymbolRow = Readonly<{
  /** Contract label: IBKR local symbol when known (options differ from their stock), else symbol. */
  symbol: string;
  secType: string;
  fills: number;
  bought: number;
  sold: number;
  realized: number;
  commissions: number;
  winRate: Num;
}>;

export type JournalPoint = Readonly<{ time: string; value: number }>;

const amount = (value: Num): number => value ?? 0;

const isClosing = (execution: PortfolioMonitorExecution): boolean =>
  execution.realized !== null && execution.realized !== 0;

/**
 * IBKR re-sends a corrected execution with a higher execId suffix ("….01.01" -> "….01.02");
 * keep only the latest version of each, in the order the originals arrived.
 */
export const latestExecutions = (
  executions: readonly PortfolioMonitorExecution[]
): PortfolioMonitorExecution[] => {
  const split = (execId: string): [string, number] | null => {
    const dot = execId.lastIndexOf(".");
    if (dot <= 0) return null;
    const version = Number(execId.slice(dot + 1));
    return Number.isInteger(version) ? [execId.slice(0, dot), version] : null;
  };
  const latest = new Map<string, number>();
  for (const execution of executions) {
    const parts = split(execution.execId);
    if (parts === null) continue;
    const [base, version] = parts;
    if ((latest.get(base) ?? -1) < version) latest.set(base, version);
  }
  return executions.filter((execution) => {
    const parts = split(execution.execId);
    return parts === null || latest.get(parts[0]) === parts[1];
  });
};

/** Realized P&L per closing order: fills of one IBKR order (permId) are one trade. */
const closingTrades = (
  executions: readonly PortfolioMonitorExecution[]
): number[] => {
  const trades = new Map<string, number>();
  for (const [index, execution] of executions.filter(isClosing).entries()) {
    // Without a permId each closing fill is its own trade.
    const key =
      execution.permId === null ? `fill:${index}` : `perm:${execution.permId}`;
    trades.set(key, (trades.get(key) ?? 0) + amount(execution.realized));
  }
  return [...trades.values()].filter((value) => value !== 0);
};

const mean = (values: readonly number[]): Num =>
  values.length === 0
    ? null
    : values.reduce((total, value) => total + value, 0) / values.length;

/** IBKR sends BOT/SLD; some feeds send BUY/SELL. */
export const sideLabel = (side: string): "Buy" | "Sell" | string => {
  const upper = side.trim().toUpperCase();
  if (upper === "BOT" || upper === "BUY") return "Buy";
  if (upper === "SLD" || upper === "SELL") return "Sell";
  return side;
};

/** Oldest first by IBKR time; rows without a readable time follow, in arrival order. */
export const chronologicalFills = (
  executions: readonly PortfolioMonitorExecution[]
): PortfolioMonitorExecution[] =>
  executions
    .map((execution, index) => ({
      execution,
      index,
      key: ibkrTimeKey(execution.time),
    }))
    .sort((left, right) => {
      if (left.key !== null && right.key !== null && left.key !== right.key)
        return left.key.localeCompare(right.key);
      if ((left.key === null) !== (right.key === null))
        return left.key === null ? 1 : -1;
      return left.index - right.index;
    })
    .map((entry) => entry.execution);

export const journalKpis = (
  executions: readonly PortfolioMonitorExecution[]
): JournalKpis => {
  const closing = closingTrades(executions);
  const wins = closing.filter((value) => value > 0);
  const losses = closing.filter((value) => value < 0);
  return {
    avgLoss: mean(losses),
    avgWin: mean(wins),
    closing: closing.length,
    commissions: executions.reduce(
      (total, execution) => total + amount(execution.commission),
      0
    ),
    fills: executions.length,
    losses: losses.length,
    realized: executions.reduce(
      (total, execution) => total + amount(execution.realized),
      0
    ),
    winRate: closing.length === 0 ? null : wins.length / closing.length,
    wins: wins.length,
  };
};

/** One row per contract (security type + local symbol), alphabetical. */
export const journalSymbolRows = (
  executions: readonly PortfolioMonitorExecution[]
): JournalSymbolRow[] => {
  const groups = new Map<
    string,
    { label: string; secType: string; group: PortfolioMonitorExecution[] }
  >();
  for (const execution of executions) {
    const label =
      execution.localSymbol.trim() === ""
        ? execution.symbol
        : execution.localSymbol.trim();
    const key = `${execution.secType}\u0000${label}`;
    const entry = groups.get(key);
    if (entry === undefined)
      groups.set(key, {
        group: [execution],
        label,
        secType: execution.secType,
      });
    else entry.group.push(execution);
  }
  return [...groups.values()]
    .sort(
      (left, right) =>
        left.label.localeCompare(right.label) ||
        left.secType.localeCompare(right.secType)
    )
    .map(({ label: symbol, secType, group }) => {
      const kpis = journalKpis(group);
      const shares = (side: "Buy" | "Sell") =>
        group
          .filter((execution) => sideLabel(execution.side) === side)
          .reduce((total, execution) => total + amount(execution.shares), 0);
      return {
        bought: shares("Buy"),
        commissions: kpis.commissions,
        fills: kpis.fills,
        realized: kpis.realized,
        secType,
        sold: shares("Sell"),
        symbol,
        winRate: kpis.winRate,
      };
    });
};

/** Running realized P&L after each closing fill, oldest first, from a 0 start. */
export const cumulativeRealized = (
  executions: readonly PortfolioMonitorExecution[]
): JournalPoint[] => {
  let running = 0;
  return chronologicalFills(executions)
    .filter(isClosing)
    .map((execution) => {
      running += amount(execution.realized);
      return { time: execution.time, value: running };
    });
};

export type ChartGeometry = Readonly<{
  path: string;
  /** y of the 0 line. */
  zeroY: number;
}>;

/** SVG path through 0 and each point, scaled to width x height (y grows downward). */
export const lineGeometry = (
  points: readonly JournalPoint[],
  width: number,
  height: number
): ChartGeometry => {
  const values = [0, ...points.map((point) => point.value)];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min === 0 ? 1 : max - min;
  const y = (value: number) =>
    Number((height - ((value - min) / range) * height).toFixed(2));
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const path = values
    .map(
      (value, index) =>
        `${index === 0 ? "M" : "L"}${Number((index * step).toFixed(2))} ${y(value)}`
    )
    .join(" ");
  return { path, zeroY: y(0) };
};

const MONEY = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: "currency",
});

/** Shown for a fill field IBKR has not filled in (realized and commission arrive with its commission report). */
const NOT_REPORTED = "Not reported by IBKR yet";
/** Shown for a ratio or average when no fill in the window closed a trade. */
const NO_CLOSED_TRADES = "No closed trades";
export const NO_WINNING_TRADES = "No winning trades";
export const NO_LOSING_TRADES = "No losing trades";

export const formatMoney = (
  value: Num,
  missing: string = NOT_REPORTED
): string => (value === null ? missing : MONEY.format(value));

export const formatSignedMoney = (
  value: Num,
  missing: string = NOT_REPORTED
): string =>
  value === null ? missing : `${value > 0 ? "+" : ""}${MONEY.format(value)}`;

export const formatPercent = (
  ratio: Num,
  missing: string = NO_CLOSED_TRADES
): string => (ratio === null ? missing : `${Math.round(ratio * 100)}%`);

export const formatNumber = (
  value: Num,
  missing: string = NOT_REPORTED
): string =>
  value === null
    ? missing
    : value.toLocaleString("en-US", { maximumFractionDigits: 4 });

/**
 * Realized P&L of one fill. IBKR sends realized with the commission report; once that report is
 * in, a missing realized value is IBKR's unset marker for an opening fill.
 */
export const formatExecutionRealized = (
  execution: Pick<PortfolioMonitorExecution, "commission" | "realized">
): string => {
  if (execution.realized !== null) return formatSignedMoney(execution.realized);
  return execution.commission === null
    ? NOT_REPORTED
    : "No realized P&L (opening fill)";
};

export const pnlTextClass = (value: Num): string => {
  if (value === null || value === 0) return "";
  return value > 0 ? "text-success-foreground" : "text-destructive";
};

const IBKR_DATE_TIME = /^(\d{4})(\d{2})(\d{2})[ -](\d{2}:\d{2}:\d{2})(.*)$/u;

/** "20261009 09:30:00 US/Eastern" -> "2026-10-09 09:30:00 US/Eastern"; anything else unchanged. */
export const journalTime = (time: string): string => {
  const match = IBKR_DATE_TIME.exec(time.trim());
  if (match === null) return time;
  const [, year, month, day, clock, zone] = match;
  return `${year}-${month}-${day} ${clock}${zone}`;
};

export type JournalAttachedTradePlan = Readonly<{
  attachedExitPlan: AttachedExitPlan;
  contractLabel: string;
  entryPrice: number;
  id: string;
  orderRef?: string | null | undefined;
  permId?: number | null | undefined;
  quantity: number;
  status: "prepared" | "submitted" | "filled" | "closed";
  symbol: string;
}>;

export type JournalMergedPlanRow = Readonly<{
  matchedFills: number;
  outcome: "winner" | "loser" | "open";
  plan: JournalAttachedTradePlan;
  realizedPnl: number | null;
}>;

/**
 * Pairs prepared/submitted trade plans (entry thesis + both attached exit sides) with IBKR
 * execution fills by permId or symbol so every trade logs its plan and outcome (winners & losers).
 */
export const mergeJournalPlansWithFills = (
  plans: readonly JournalAttachedTradePlan[],
  executions: readonly PortfolioMonitorExecution[]
): JournalMergedPlanRow[] =>
  plans.map((plan) => {
    const matched =
      plan.status === "prepared"
        ? []
        : executions.filter((exec) => {
            if (plan.permId !== null && plan.permId !== undefined) {
              return exec.permId !== null && exec.permId === plan.permId;
            }
            if (
              plan.orderRef !== null &&
              plan.orderRef !== undefined &&
              plan.orderRef.trim().length > 0
            ) {
              return exec.orderRef === plan.orderRef;
            }
            return false;
          });
    const closingRealized = matched.flatMap((exec) =>
      exec.realized !== null && exec.realized !== 0 ? [exec.realized] : []
    );
    const realizedPnl =
      closingRealized.length === 0
        ? null
        : closingRealized.reduce((sum, value) => sum + value, 0);
    const outcome: JournalMergedPlanRow["outcome"] =
      realizedPnl === null ? "open" : realizedPnl > 0 ? "winner" : "loser";
    return {
      matchedFills: matched.length,
      outcome,
      plan,
      realizedPnl,
    };
  });
