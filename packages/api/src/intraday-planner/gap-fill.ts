import type { MarketBarColumns } from "@darkfactory/db/server";

import {
  GAP_BUCKETS,
  type GapBucketId,
  type GapFillRow,
} from "../contracts/intraday-planner.ts";
import {
  isoDayOf,
  previousNyseTradingDay,
  utcDayOfIso,
} from "../nyse-calendar.ts";
import { median, rateOf } from "./statistics.ts";

// Gap-fill statistics over stored daily bars. A gap is the open against the previous session's
// close. It fills when the day trades back to that close. Daily bars do not hold the order of the
// high and the low, so nothing here says when in the day a gap filled.

const DAY_MS = 86_400_000;
/** Opens this close to the prior close (percent) are no gap. */
const FLAT_PCT = GAP_BUCKETS[0].min;
/** Larger "gaps" (percent) are most likely an unadjusted split or a data fault. */
const SUSPECT_GAP_PCT = 40;
const FILL_SESSIONS = 5;

export type GapDirection = "up" | "down";

export const gapDirection = (gapPct: number): GapDirection =>
  gapPct < 0 ? "down" : "up";

/** The size bucket of a gap in percent; null for a flat open or a suspected split. */
export const gapBucketOf = (gapPct: number): GapBucketId | null => {
  const size = Math.abs(gapPct);
  if (size >= SUSPECT_GAP_PCT) return null;
  return (
    GAP_BUCKETS.find(
      (bucket) =>
        size >= bucket.min && (bucket.max === null || size < bucket.max)
    )?.id ?? null
  );
};

type Gap = Readonly<{
  bucket: GapBucketId;
  continued: boolean;
  direction: GapDirection;
  extensionPct: number;
  filled: boolean;
  /** Null unless bars of five sessions in a row exist from the gap day on. */
  filledWithin5: boolean | null;
}>;

const gapAt = (
  bars: MarketBarColumns,
  index: number,
  priorClose: number,
  bucket: GapBucketId,
  windowWhole: boolean
): Gap => {
  const open = bars.o[index] as number;
  const direction = gapDirection(open - priorClose);
  const up = direction === "up";
  const fillsOn = (at: number): boolean =>
    up
      ? (bars.l[at] as number) <= priorClose
      : (bars.h[at] as number) >= priorClose;
  const extreme = (up ? bars.h[index] : bars.l[index]) as number;
  const close = bars.c[index] as number;
  return {
    bucket,
    continued: up ? close > open : close < open,
    direction,
    extensionPct: Math.abs(extreme / open - 1) * 100,
    filled: fillsOn(index),
    // Only gaps with a whole five-session window count; a recent gap that filled at once would
    // otherwise raise the rate while its unfilled neighbours are left out.
    filledWithin5: windowWhole
      ? Array.from({ length: FILL_SESSIONS }).some((_, offset) =>
          fillsOn(index + offset)
        )
      : null,
  };
};

export type GapFillStatistics = Readonly<{
  rows: GapFillRow[];
  excluded: number;
  flat: number;
  sessions: number;
  from: string;
  to: string;
}>;

const dayOf = (t: number): string => new Date(t).toISOString().slice(0, 10);

/**
 * Gap statistics by direction and size bucket for the sessions from `from` up to, not including,
 * `before`: the planned session (its bar may still be forming) is no part of its own history. A bar whose
 * previous stored bar is not the previous NYSE session is left out: its gap would span days.
 * Null when no session is left.
 */
export const gapFillStatistics = (
  bars: MarketBarColumns,
  from: string,
  before: string
): GapFillStatistics | null => {
  const gaps: Gap[] = [];
  let excluded = 0;
  let flat = 0;
  const days: string[] = [];
  const all = [...bars.t].map(dayOf).filter((day) => day < before);
  // follows[i]: bar i is the NYSE session right after bar i - 1.
  const follows = all.map(
    (day, index) =>
      index > 0 && previousNyseTradingDay(utcDayOfIso(day)) === all[index - 1]
  );
  for (const [index, day] of all.entries()) {
    if (day < from || follows[index] !== true) continue;
    days.push(day);
    const priorClose = bars.c[index - 1] as number;
    const gapPct = ((bars.o[index] as number) / priorClose - 1) * 100;
    const bucket = gapBucketOf(gapPct);
    if (bucket !== null)
      gaps.push(
        gapAt(
          bars,
          index,
          priorClose,
          bucket,
          Array.from({ length: FILL_SESSIONS - 1 }).every(
            (_, offset) => follows[index + 1 + offset] === true
          )
        )
      );
    else if (Math.abs(gapPct) < FLAT_PCT) flat += 1;
    else excluded += 1;
  }
  const first = days[0];
  if (first === undefined) return null;
  const rows = (["up", "down"] as const).flatMap((direction) =>
    GAP_BUCKETS.map(({ id }): GapFillRow => {
      const matches = gaps.filter(
        (gap) => gap.direction === direction && gap.bucket === id
      );
      return {
        bucket: id,
        continued: rateOf(matches, (gap) => gap.continued),
        count: matches.length,
        direction,
        filledSameDay: rateOf(matches, (gap) => gap.filled),
        filledWithin5: rateOf(
          matches.filter((gap) => gap.filledWithin5 !== null),
          (gap) => gap.filledWithin5 === true
        ),
        medianExtensionPct: median(matches.map((gap) => gap.extensionPct)),
      };
    })
  );
  return {
    excluded,
    flat,
    from: first,
    rows,
    sessions: days.length,
    to: days.at(-1) as string,
  };
};

/** The first day of a history window of `years` that ends at `now`. */
export const historyStart = (now: Date, years: number): string =>
  isoDayOf(Math.floor(now.getTime() / DAY_MS - years * 365.25));

/** The row a gap falls in, or null for a flat open or a suspected split. */
export const gapRowOf = (
  rows: readonly GapFillRow[],
  gapPct: number
): GapFillRow | null => {
  const bucket = gapBucketOf(gapPct);
  const direction = gapDirection(gapPct);
  return (
    rows.find((row) => row.bucket === bucket && row.direction === direction) ??
    null
  );
};
