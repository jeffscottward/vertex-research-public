import {
  GAPPER_SCORE_WEIGHTS,
  type Gapper,
  type GapperCatalyst,
  type GapperCatalystKind,
  type GapperFiling,
  type GapperRvol,
} from "../contracts/intraday-planner.ts";
import type {
  MarketNewsHeadline,
  MarketNewsHeadlineTag,
} from "../contracts/market-news.ts";
import {
  BUCKET_MINUTES,
  type IntradaySession,
  PREMARKET_OPEN,
  REGULAR_OPEN,
  type RelativeVolume,
  relativeVolume,
} from "./sessions.ts";
import type { PlannerClock } from "./today.ts";

// Ranking of the watchlist's gappers: gap size, relative volume and catalyst. The weights are fixed
// heuristics, returned part by part so the page can show why a name ranks where it does. A missing
// value never adds points.

/** 8-K item -> catalyst class. Items not listed (7.01, 8.01, 9.01, ...) are "other-8k". */
const ITEM_CATALYSTS: Readonly<Record<string, GapperCatalystKind>> = {
  "1.01": "deal",
  "1.03": "distress",
  "1.05": "distress",
  "2.01": "deal",
  "2.02": "earnings",
  "2.04": "distress",
  "2.06": "distress",
  "3.01": "distress",
  "3.02": "offering",
  "4.02": "distress",
  "5.01": "deal",
  "5.02": "executive",
};

const TAG_CATALYSTS: Readonly<
  Record<MarketNewsHeadlineTag, GapperCatalystKind>
> = {
  analyst: "analyst",
  deal: "deal",
  earnings: "earnings",
  executive: "executive",
  guidance: "earnings",
  legal: "legal",
  offering: "offering",
};

/** Share of the catalyst points each class earns when an 8-K supports it. */
const CATALYST_STRENGTH: Readonly<Record<GapperCatalystKind, number>> = {
  analyst: 0.5,
  deal: 1,
  distress: 0.9,
  earnings: 1,
  executive: 0.6,
  headline: 0.2,
  legal: 0.5,
  offering: 0.8,
  "other-8k": 0.4,
};
/** A class that only headlines support earns this part of its strength. */
const HEADLINE_ONLY_FACTOR = 0.5;

/** Gap (percent) and relative volume that earn all their points. */
const FULL_GAP_PCT = 10;
const FULL_RVOL = 5;

const strengthOf = (kind: GapperCatalystKind, secConfirmed: boolean): number =>
  CATALYST_STRENGTH[kind] * (secConfirmed ? 1 : HEADLINE_ONLY_FACTOR);

/** The strongest catalyst of the items since the prior close; `failed` = a source did not answer. */
export const catalystOf = (
  filings: readonly GapperFiling[],
  headlines: readonly MarketNewsHeadline[],
  failed: boolean
): GapperCatalyst => {
  const candidates = [
    ...filings.flatMap((filing) => [
      { kind: "other-8k" as const, secConfirmed: true },
      ...filing.items.flatMap((item) => {
        const kind = ITEM_CATALYSTS[item.code];
        return kind === undefined ? [] : [{ kind, secConfirmed: true }];
      }),
    ]),
    ...headlines.flatMap((headline) => [
      { kind: "headline" as const, secConfirmed: false },
      ...headline.tags.map((tag) => ({
        kind: TAG_CATALYSTS[tag],
        secConfirmed: false,
      })),
    ]),
  ].sort(
    (a, b) =>
      strengthOf(b.kind, b.secConfirmed) - strengthOf(a.kind, a.secConfirmed)
  );
  const best = candidates[0];
  if (best !== undefined) return { ...best, status: "found" };
  return { status: failed ? "unknown" : "none" };
};

const headlineStrength = (headline: MarketNewsHeadline): number =>
  Math.max(
    CATALYST_STRENGTH.headline,
    ...headline.tags.map((tag) => CATALYST_STRENGTH[TAG_CATALYSTS[tag]])
  );

/** Headlines with the strongest class first, so the ones shown support the class. */
export const strongestFirst = (
  headlines: readonly MarketNewsHeadline[]
): MarketNewsHeadline[] =>
  [...headlines].sort((a, b) => headlineStrength(b) - headlineStrength(a));

const ready = (
  basis: "premarket" | "session",
  source: "ibkr" | "yahoo",
  volume: RelativeVolume
): GapperRvol => ({ basis, source, status: "ready", ...volume });

/** The clock window relative volume compares: finished buckets only. */
export const rvolWindow = (
  clock: PlannerClock
): Readonly<{ basis: "premarket" | "session"; from: number; to: number }> => {
  const finished = clock.minute - (clock.minute % BUCKET_MINUTES);
  return finished > REGULAR_OPEN
    ? { basis: "session", from: REGULAR_OPEN, to: finished }
    : { basis: "premarket", from: PREMARKET_OPEN, to: finished };
};

/** Relative volume of the clock's session at this time of day, or why there is none. */
export const gapperRvol = (
  sessions: readonly IntradaySession[],
  clock: PlannerClock,
  source: "ibkr" | "yahoo"
): GapperRvol => {
  const { basis, from, to } = rvolWindow(clock);
  const session = sessions.find((entry) => entry.day === clock.day);
  const volume =
    session === undefined
      ? null
      : relativeVolume(
          session,
          sessions.filter((entry) => entry.day < clock.day),
          from,
          to
        );
  return volume === null
    ? {
        reason:
          source === "yahoo" && basis === "premarket"
            ? "Yahoo has no premarket volume"
            : "Too little volume history for this time of day",
        status: "unavailable",
      }
    : ready(basis, source, volume);
};

const round = (value: number): number => Math.round(value * 10) / 10;

/** Points of a gapper: each part is its weight times a share between 0 and 1. */
export const gapperScore = (
  gapPct: number,
  rvol: GapperRvol,
  catalyst: GapperCatalyst
): Pick<Gapper, "score" | "scoreParts"> => {
  const scoreParts = {
    catalyst: round(
      catalyst.status === "found"
        ? GAPPER_SCORE_WEIGHTS.catalyst *
            strengthOf(catalyst.kind, catalyst.secConfirmed)
        : 0
    ),
    gap: round(
      GAPPER_SCORE_WEIGHTS.gap * Math.min(Math.abs(gapPct) / FULL_GAP_PCT, 1)
    ),
    rvol: round(
      rvol.status === "ready"
        ? GAPPER_SCORE_WEIGHTS.rvol * Math.min(rvol.value / FULL_RVOL, 1)
        : 0
    ),
  };
  return {
    score: round(scoreParts.catalyst + scoreParts.gap + scoreParts.rvol),
    scoreParts,
  };
};

/** Highest score first, then the larger gap, then A-Z. */
export const rankGappers = (gappers: readonly Gapper[]): Gapper[] =>
  [...gappers].sort(
    (a, b) =>
      b.score - a.score ||
      Math.abs(b.gapPct) - Math.abs(a.gapPct) ||
      a.symbol.localeCompare(b.symbol)
  );
