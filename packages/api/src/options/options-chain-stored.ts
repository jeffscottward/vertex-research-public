// Stored bid and ask for the options chain page: the newest chain snapshot in Postgres of the expiry
// being shown (optionsChain.ingestSnapshot). Used when Yahoo Finance gives no bid and ask for that
// expiry, and, while the market is closed, before Yahoo's: then only the quotes that the collector
// took from IBKR during the last session. These are past quotes: the caller must ask for them (`quoteFallback: "stored"`), and
// the answer always carries the snapshot time and age. Pure, no I/O, no clock reads. Read-only
// research display: nothing here places, changes or cancels orders.

import type { OptionChainSnapshotReadResult } from "@darkfactory/db/server";

import type {
  OptionsChainOutput,
  OptionsStoredQuotes,
} from "../contracts/options-chain.ts";
import type {
  OptionsLiveQuote,
  OptionsStoredQuoteSnapshot,
} from "../server/options-chain-source.ts";
import { expiryCloseMs } from "./options-chain-greeks.ts";
import type { OptionsPrimaryChainReads } from "./options-chain-merge.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Older stored quotes are not shown. Five days cover a long weekend with a market holiday. */
export const STORED_QUOTE_MAX_AGE_MS = 5 * DAY_MS;

/** The stored quotes to merge (null: none to show) and what the page says about them. */
export type StoredQuotesRead = Readonly<{
  info: OptionsStoredQuotes;
  snapshot: OptionsStoredQuoteSnapshot | null;
}>;

const REASON = "Yahoo Finance gave no bid and ask for this expiry.";

const newYorkTime = new Intl.DateTimeFormat("sv-SE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/New_York",
});
const at = (date: Date): string => `${newYorkTime.format(date)} New York time`;

/** "35 min", "20 h" or "3 days". */
const ageText = (ageMs: number): string => {
  if (ageMs < 2 * HOUR_MS) return `${Math.floor(ageMs / MINUTE_MS)} min`;
  if (ageMs < 2 * DAY_MS) return `${Math.floor(ageMs / HOUR_MS)} h`;
  return `${Math.floor(ageMs / DAY_MS)} days`;
};

// Usable in a page: ask > 0 and ask >= bid >= 0, the rule of a live quote.
const usableQuotes = (
  quotes: OptionChainSnapshotReadResult["expiries"][number]["quotes"]
): OptionsLiveQuote[] =>
  quotes.flatMap(({ ask, bid, right, strike }) =>
    ask !== null && bid !== null && ask > 0 && bid >= 0 && ask >= bid
      ? [{ ask, bid, right, strike }]
      : []
  );

/** No stored quotes to show, with the reason. */
export const noStoredQuotes = (
  reason: string,
  snapshotAt: Date | null = null
): StoredQuotesRead => ({
  info: {
    message: `${REASON} ${reason}`,
    quoteCount: 0,
    snapshotAt: snapshotAt?.toISOString() ?? null,
    source: null,
  },
  snapshot: null,
});

/** What the page says once the chain is merged: `quoteCount` is the number of stored quotes shown. */
export const shownStoredQuotes = (
  info: OptionsStoredQuotes,
  { rows }: OptionsChainOutput
): OptionsStoredQuotes => {
  const quoteCount = rows
    .flatMap(({ call, put }) => [call, put])
    .filter((contract) => contract?.sources.quote === "stored").length;
  return quoteCount > 0
    ? { ...info, quoteCount }
    : {
        ...info,
        message: `${REASON} No stored ones are shown: each listed contract has a live quote or is not in the stored chain.`,
        quoteCount,
        source: null,
      };
};

/** True when the Yahoo read has no contract of `expiry` with an ask above zero. */
export const needsStoredQuotes = (
  { yahoo }: OptionsPrimaryChainReads,
  expiry: string
): boolean =>
  yahoo.status !== "ok" ||
  yahoo.data.expiry !== expiry ||
  ![...yahoo.data.calls, ...yahoo.data.puts].some(
    (quote) => quote.ask !== null && quote.ask > 0
  );

/**
 * The next older snapshots of `expiry` to try when the newest one has no usable quote (the collector
 * can store a run in which every provider refused), newest first and at most three.
 */
export const olderStoredRuns = (
  read: OptionChainSnapshotReadResult,
  expiry: string,
  now: Date
): readonly Date[] => {
  const newest = read.snapshotAt?.getTime();
  if (newest === undefined) return [];
  return read.availableSnapshots
    .filter(
      (run) =>
        run.expiries.includes(expiry) &&
        run.snapshotAt.getTime() < newest &&
        now.getTime() - run.snapshotAt.getTime() <= STORED_QUOTE_MAX_AGE_MS
    )
    .slice(0, 3)
    .map((run) => run.snapshotAt);
};

/** The usable quotes of the stored snapshot of `expiry`, or the reason why there are none. */
export const storedQuotesFrom = (
  read: OptionChainSnapshotReadResult,
  expiry: string,
  now: Date
): StoredQuotesRead => {
  const { snapshotAt } = read;
  const stored = read.expiries.find((item) => item.expiry === expiry);
  if (snapshotAt === null || stored === undefined) {
    const newest = read.availableSnapshots[0];
    const open = (newest?.expiries ?? []).filter(
      (date) => expiryCloseMs(date) > now.getTime()
    );
    return noStoredQuotes(
      newest === undefined || open.length === 0
        ? `No stored chain of ${read.underlying} with an open expiry either.`
        : `No stored chain of it either: the newest one (${at(newest.snapshotAt)}) has ${open.join(", ")}.`
    );
  }
  const ageMs = Math.max(0, now.getTime() - snapshotAt.getTime());
  if (ageMs > STORED_QUOTE_MAX_AGE_MS)
    return noStoredQuotes(
      `The newest stored ones are from ${at(snapshotAt)} (${ageText(ageMs)} old): too old to show.`,
      snapshotAt
    );
  const quotes = usableQuotes(stored.quotes);
  if (quotes.length === 0)
    return noStoredQuotes(
      `The stored chain of ${at(snapshotAt)} has none either.`,
      snapshotAt
    );
  return {
    info: {
      message: `${REASON} Stored ones are shown: chain snapshot of ${at(snapshotAt)}, ${ageText(ageMs)} old, collected from ${stored.source}. They are not live quotes.`,
      quoteCount: quotes.length,
      snapshotAt: snapshotAt.toISOString(),
      source: stored.source,
    },
    snapshot: {
      beforeYahoo: false,
      expiry,
      quotes,
      snapshotAt,
      spot: stored.spot,
    },
  };
};

/**
 * The stored IBKR quotes of `expiry` to show before Yahoo's while the market is closed, or null. Only
 * a snapshot taken since `sessionStart` (the open of the last session) counts: an older one says less
 * about the last close than Yahoo's quote. A quote without a stored provider is not taken as IBKR's.
 */
export const storedIbkrQuotesFrom = (
  read: OptionChainSnapshotReadResult,
  expiry: string,
  now: Date,
  sessionStart: Date
): StoredQuotesRead | null => {
  const { snapshotAt } = read;
  const stored = read.expiries.find((item) => item.expiry === expiry);
  if (snapshotAt === null || stored === undefined || snapshotAt < sessionStart)
    return null;
  const quotes = usableQuotes(
    stored.quotes.filter(({ quoteSource }) => quoteSource === "ibkr")
  );
  if (quotes.length === 0) return null;
  const ageMs = Math.max(0, now.getTime() - snapshotAt.getTime());
  return {
    info: {
      message: `The US option market is closed. Stored IBKR quotes are shown first: chain snapshot of ${at(snapshotAt)}, ${ageText(ageMs)} old. They are not live quotes. Yahoo Finance fills the other contracts.`,
      quoteCount: quotes.length,
      snapshotAt: snapshotAt.toISOString(),
      source: "ibkr",
    },
    snapshot: {
      beforeYahoo: true,
      expiry,
      quotes,
      snapshotAt,
      spot: stored.spot,
    },
  };
};
