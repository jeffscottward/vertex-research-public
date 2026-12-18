// Pure Go-to-Date navigation resolver for chart workstations (display only).
// Matches loaded candles by UTC calendar day (YYYY-MM-DD) so bars after 00:00Z
// on the first loaded day are never rejected as before-range.

import type { DisplayCandle } from "./types.ts";

export type DateJumpResult =
  | Readonly<{
      ok: true;
      timestamp: number;
      match: "exact" | "nearest";
      matchedDate: string;
      message: string;
    }>
  | Readonly<{
      ok: false;
      reason: "invalid-date" | "empty-candles" | "before-range" | "after-range";
      message: string;
    }>;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const parseIsoUtcDayMs = (isoDate: string): number | null => {
  const match = ISO_DATE_RE.exec(isoDate.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  )
    return null;
  return utc;
};

const utcDateKey = (timestamp: number): string =>
  new Date(timestamp).toISOString().slice(0, 10);

export const findBarForDate = (
  candles: readonly DisplayCandle[],
  isoDate: string
): DateJumpResult => {
  const normalized = isoDate.trim();
  const targetDayMs = parseIsoUtcDayMs(normalized);
  if (targetDayMs === null) {
    return {
      message: "Enter a valid calendar date in YYYY-MM-DD format.",
      ok: false,
      reason: "invalid-date",
    };
  }
  const first = candles[0];
  const last = candles.at(-1);
  if (first === undefined || last === undefined) {
    return {
      message: "No bars loaded to jump to.",
      ok: false,
      reason: "empty-candles",
    };
  }
  const firstDay = utcDateKey(first.timestamp);
  const lastDay = utcDateKey(last.timestamp);
  if (normalized < firstDay) {
    return {
      message: `Date precedes loaded range (earliest bar ${firstDay}).`,
      ok: false,
      reason: "before-range",
    };
  }
  if (normalized > lastDay) {
    return {
      message: `Date follows loaded range (latest bar ${lastDay}).`,
      ok: false,
      reason: "after-range",
    };
  }

  let bestBar = first;
  let bestDay = firstDay;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candle of candles) {
    const day = utcDateKey(candle.timestamp);
    if (day === normalized) {
      return {
        match: "exact",
        matchedDate: day,
        message: `Jumped to ${day} (exact match).`,
        ok: true,
        timestamp: candle.timestamp,
      };
    }
    const dayMs = parseIsoUtcDayMs(day) as number;
    const distance = Math.abs(dayMs - targetDayMs);
    // Strict < keeps the earlier trading day on equidistant holidays.
    if (distance < bestDistance) {
      bestDistance = distance;
      bestBar = candle;
      bestDay = day;
    }
  }

  return {
    match: "nearest",
    matchedDate: bestDay,
    message: `${normalized} is a non-trading day — jumped to nearest bar ${bestDay}.`,
    ok: true,
    timestamp: bestBar.timestamp,
  };
};
