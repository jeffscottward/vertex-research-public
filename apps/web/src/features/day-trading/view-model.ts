// View-model helpers for /day-trading: status badges, window/group labels, and formatting built on
// the shared flow formatters. Research context only.
import {
  DAY_TRADING_SYMBOLS,
  DAY_TRADING_WINDOWS,
  type DayTradingPillarStatus,
  type DayTradingSnapshot,
  type DayTradingSubfeedStatus,
  type DayTradingSymbol,
  type DayTradingWindowMinutes,
  type FlowFreshness,
  type FlowGroupId,
} from "@darkfactory/api";

import { formatAge, formatNyTime } from "../flow/format.ts";

export const DAY_TRADING_REFRESH_MS = 60_000;
export const DAY_TRADING_DEFAULT_SYMBOL: DayTradingSymbol = "SPY";
export const DAY_TRADING_DEFAULT_WINDOW: DayTradingWindowMinutes = 60;
export const DAY_TRADING_SYMBOL_LIST = DAY_TRADING_SYMBOLS;
export const DAY_TRADING_WINDOW_LIST = DAY_TRADING_WINDOWS;

export type BadgeTone =
  | "neutral"
  | "success"
  | "warning"
  | "info"
  | "destructive";

export type BadgeView = Readonly<{
  label: string;
  tone: BadgeTone;
}>;

const WINDOW_LABELS: Readonly<Record<DayTradingWindowMinutes, string>> = {
  15: "15m",
  60: "1h",
  240: "4h",
  390: "Full session",
};

const GROUP_LABELS: Readonly<Record<FlowGroupId, string>> = {
  nasdaq100: "Nasdaq 100 (QQQ / NQ)",
  sp500: "S&P 500 (SPY / ES)",
};

export const dayTradingWindowLabel = (
  minutes: DayTradingWindowMinutes
): string => WINDOW_LABELS[minutes];

export const dayTradingGroupLabel = (group: FlowGroupId): string =>
  GROUP_LABELS[group];

/** Formats an enum token like "stacked_imbalance" into "Stacked imbalance". */
export const formatTokenLabel = (token: string): string => {
  const spaced = token.replaceAll("_", " ").trim();
  if (spaced.length === 0) return "Unlabelled";
  return `${spaced.slice(0, 1).toUpperCase()}${spaced.slice(1)}`;
};

export const pillarStatusBadge = (
  status: DayTradingPillarStatus
): BadgeView => {
  if (status === "ok") return { label: "Live", tone: "success" };
  if (status === "partial") return { label: "Partial", tone: "warning" };
  return { label: "Feed offline", tone: "destructive" };
};

export const subfeedStatusBadge = (
  status: DayTradingSubfeedStatus
): BadgeView => {
  if (status === "ok") return { label: "Live", tone: "success" };
  if (status === "empty") return { label: "No rows", tone: "neutral" };
  if (status === "not_collected")
    return { label: "Not collected", tone: "info" };
  if (status === "not_initialized")
    return { label: "Not initialized", tone: "warning" };
  return { label: "Feed offline", tone: "destructive" };
};

export const overallStatusBadge = (
  snapshot: DayTradingSnapshot | null,
  loading: boolean,
  hasError: boolean
): BadgeView => {
  if (hasError && snapshot === null)
    return { label: "Load failed", tone: "destructive" };
  if (hasError) return { label: "Refresh failed", tone: "warning" };
  if (snapshot === null) {
    return loading
      ? { label: "Loading", tone: "info" }
      : { label: "Waiting", tone: "neutral" };
  }
  const { offlinePillars, readyPillars } = snapshot.summary;
  if (readyPillars === 4) return { label: "4/4 Live", tone: "success" };
  if (offlinePillars === 4)
    return { label: "Feeds offline", tone: "destructive" };
  return { label: `${readyPillars}/4 Live`, tone: "warning" };
};

export const formatPercent = (
  value: number | null,
  missing = "no value"
): string => (value === null ? missing : `${value.toFixed(1)}%`);

export const formatSignedPercent = (
  value: number | null,
  missing = "no value"
): string => {
  if (value === null) return missing;
  const magnitude = Math.abs(value).toFixed(2);
  if (value > 0) return `+${magnitude}%`;
  if (value < 0) return `−${magnitude}%`;
  return "0.00%";
};

export const formatFreshnessLine = (
  freshness: FlowFreshness | null,
  fallback = "No source sample recorded"
): string => {
  if (freshness === null) return fallback;
  const stamp =
    freshness.lastOkAt === null
      ? "no sample"
      : formatNyTime(freshness.lastOkAt);
  if (freshness.ageSeconds === null)
    return `${formatTokenLabel(freshness.state)} · ${stamp}`;
  return `${formatTokenLabel(freshness.state)} · ${formatAge(freshness.ageSeconds)} ago · ${stamp}`;
};
