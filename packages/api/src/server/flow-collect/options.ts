// What: QuantData option prints collector with paged window reads and gap resumption.
// Used by: packages/api/src/server/flow-collect.ts.
import type { FlowOptionGapRecord } from "@darkfactory/db/server";

import type { FlowOptionTicker } from "../../contracts/flow.ts";
import type { FlowOptionStream } from "../../flow/flow-features.ts";
import {
  type FlowOptionPrintRow,
  oldestRowTime,
  optionEvents,
  parseOptionPrints,
} from "../../flow/flow-options.ts";
import type { QuantDataClient } from "../quantdata-client.ts";
import {
  type Attempt,
  FLOW_OPTION_LOOKBACK_MS,
  FLOW_OPTION_PAGES_MAX,
  FLOW_OPTION_RUN_PAGES_MAX,
  FLOW_SEED_OPTION_LOOKBACK_MS,
  type FlowStorageError,
  failed,
  notDue,
  type RunState,
  store,
  storeEvents,
} from "./shared.ts";

type OptionPage = Readonly<{
  data: unknown;
  next: unknown[] | null;
}>;

type OptionPages = Readonly<{
  pages: OptionPage[];
  /** Requests sent, a failed one included (the run's page budget counts them). */
  requests: number;
  /** Rows are left in the range: the page limit was reached, or a later page failed. */
  capped: boolean;
  /** Why a later page failed, else null. */
  failed: string | null;
}>;

/**
 * One QuantData flow query over [start, end], newest first, until done or `maxRequests`. A failed
 * first page returns its message.
 */
const fetchOptionPages = async (
  client: QuantDataClient,
  ticker: FlowOptionTicker,
  start: Date,
  end: Date,
  maxRequests: number
): Promise<OptionPages | string> => {
  const pages: OptionPage[] = [];
  let searchAfter: unknown[] | null = null;
  let requests = 0;
  let failure: string | null = null;
  do {
    const result = await client.request(
      "orderFlow",
      {
        filter: { ticker },
        ...(searchAfter === null ? {} : { searchAfter }),
        timeRange: {
          endTime: end.toISOString(),
          startTime: start.toISOString(),
        },
      },
      30_000
    );
    requests += 1;
    if (!result.ok) {
      if (pages.length === 0) return result.message;
      failure = result.message;
      break;
    }
    const next = result.body["nextSearchAfter"];
    searchAfter = Array.isArray(next) ? next : null;
    pages.push({ data: result.data, next: searchAfter });
  } while (searchAfter !== null && requests < maxRequests);
  return { capped: searchAfter !== null, failed: failure, pages, requests };
};

type OptionFetch = Readonly<{
  requests: number;
  pages: number;
  prints: FlowOptionPrintRow[];
  skipped: number;
  capped: boolean;
  failed: string | null;
  /**
   * Oldest trade time on the fetched pages, rows that failed the schema included, so a range
   * resumes even when its rows do not parse. Null: no row had a trade time.
   */
  oldest: Date | null;
}>;

/** Fetches and parses one range; writes nothing. */
const fetchOptions = async (
  client: QuantDataClient,
  stream: FlowOptionStream,
  start: Date,
  end: Date,
  maxRequests: number
): Promise<OptionFetch | string> => {
  const fetched = await fetchOptionPages(
    client,
    stream.optionsTicker,
    start,
    end,
    maxRequests
  );
  if (typeof fetched === "string") return fetched;
  const parsed = fetched.pages.map((page) =>
    parseOptionPrints(page.data, stream.symbol, stream.optionsTicker)
  );
  const times = fetched.pages
    .map((page) => oldestRowTime(page.data, start, end))
    .filter((time) => time !== null)
    .map((time) => time.getTime());
  return {
    capped: fetched.capped,
    failed: fetched.failed,
    oldest: times.length === 0 ? null : new Date(Math.min(...times)),
    pages: fetched.pages.length,
    prints: parsed.flatMap((page) => page.prints),
    requests: fetched.requests,
    skipped: parsed.reduce((total, page) => total + page.skipped, 0),
  };
};

/** Stores prints and their events (insert-once by print id and event key). */
const storeOptions = async (
  state: RunState,
  stream: FlowOptionStream,
  prints: readonly FlowOptionPrintRow[]
): Promise<Readonly<{ items: number; events: number }>> => ({
  events: await storeEvents(
    state,
    optionEvents(prints, stream.optionEventPremium)
  ),
  items: await store(state, prints, (rows) =>
    state.deps.repository.insertOptionPrints(rows)
  ),
});

/**
 * The new end of a capped range [start, end]: 1 ms after its oldest fetched row, so rows sharing
 * that millisecond are read again whether QuantData treats endTime as inclusive or exclusive
 * (stored ids are skipped), and at least 1 ms below `end`, so every resume moves on. Null: the
 * range is a single millisecond and nothing older is left.
 */
const resumeEnd = (start: Date, end: Date, oldest: Date): Date | null => {
  const next = Math.min(oldest.getTime() + 1, end.getTime() - 1);
  return next < start.getTime() ? null : new Date(next);
};

type GapResume = Readonly<{
  pages: number;
  prints: number;
  skipped: number;
  items: number;
  events: number;
  closed: number;
  left: number;
  /** Start of the oldest gap left. */
  oldest: Date | null;
  error: string | null;
}>;

/**
 * Reads gaps newest first within `budget` requests. A gap's prints are stored before its row
 * changes, so a failure in between only re-reads them. A gap read to its end is deleted; a capped
 * one keeps its start and moves its end back to its oldest fetched row. Dry runs write nothing.
 */
const resumeOptionGaps = async (
  state: RunState,
  client: QuantDataClient,
  stream: FlowOptionStream,
  gaps: readonly FlowOptionGapRecord[],
  budget: number
): Promise<GapResume> => {
  const { repository } = state.deps;
  const total = { events: 0, items: 0, pages: 0, prints: 0, skipped: 0 };
  let requests = 0;
  let closed = 0;
  let error: string | null = null;
  const close = async (gap: FlowOptionGapRecord) => {
    if (!state.dryRun)
      await repository.deleteOptionGap(gap.symbol, gap.startTime);
    closed += 1;
  };
  for (const gap of gaps) {
    if (requests >= budget) break;
    const fetched = await fetchOptions(
      client,
      stream,
      gap.startTime,
      gap.endTime,
      budget - requests
    );
    if (typeof fetched === "string") {
      error = fetched;
      break;
    }
    const stored = await storeOptions(state, stream, fetched.prints);
    requests += fetched.requests;
    total.pages += fetched.pages;
    total.prints += fetched.prints.length;
    total.skipped += fetched.skipped;
    total.items += stored.items;
    total.events += stored.events;
    if (!fetched.capped) {
      await close(gap);
      continue;
    }
    // Capped: the requests are spent, or a page failed. Either way this run stops here.
    error = fetched.failed;
    if (fetched.oldest === null) {
      error ??= "capped pages held no trade time";
      break;
    }
    const end = resumeEnd(gap.startTime, gap.endTime, fetched.oldest);
    if (end === null) await close(gap);
    else if (!state.dryRun)
      await repository.moveOptionGapEnd(gap.symbol, gap.startTime, end);
    break;
  }
  const left = gaps.slice(closed);
  return {
    ...total,
    closed,
    error,
    left: left.length,
    oldest:
      left.length === 0
        ? null
        : new Date(Math.min(...left.map((gap) => gap.startTime.getTime()))),
  };
};

type OptionWindow = Readonly<{
  requests: number;
  failed: string | null;
  prints: number;
  items: number;
  events: number;
  notes: string[];
  /** Ranges this window left unread (stored already, unless a dry run). */
  gaps: FlowOptionGapRecord[];
}>;

/**
 * The new window, from the newest stored print (inside the look-back) to now. Ranges it leaves
 * unread are stored as gaps before its prints, so no failure can move the newest stored print past
 * an unread range: the older part of a capped window, and the time between the newest stored print
 * and the look-back floor after an outage longer than the look-back.
 */
const readOptionWindow = async (
  state: RunState,
  client: QuantDataClient,
  stream: FlowOptionStream,
  newest: Date | null
): Promise<OptionWindow | string> => {
  const { now, repository } = state.deps;
  const floor = new Date(
    now.getTime() -
      (state.seed ? FLOW_SEED_OPTION_LOOKBACK_MS : FLOW_OPTION_LOOKBACK_MS)
  );
  const since = newest !== null && newest > floor ? newest : floor;
  const fetched = await fetchOptions(
    client,
    stream,
    since,
    now,
    FLOW_OPTION_PAGES_MAX
  );
  if (typeof fetched === "string") return fetched;
  const notes = [
    `${fetched.prints.length} prints on ${fetched.pages} page(s) since ${since.toISOString()}`,
  ];
  const gaps: FlowOptionGapRecord[] = [];
  const gap = (startTime: Date, endTime: Date) =>
    gaps.push({
      createdAt: now,
      endTime,
      startTime,
      symbol: stream.symbol,
    });
  if (fetched.capped) {
    // No trade time on the capped pages: the whole window stays unread.
    const end =
      fetched.oldest === null ? now : resumeEnd(since, now, fetched.oldest);
    const reason =
      fetched.failed === null
        ? `page cap ${FLOW_OPTION_PAGES_MAX} reached`
        : `page ${fetched.pages + 1} failed`;
    if (end === null)
      notes.push(`${reason}, nothing older left in this window`);
    else {
      gap(since, end);
      notes.push(`${reason}, older prints of this window queued as a gap`);
    }
  }
  if (newest !== null && newest < floor) {
    gap(newest, floor);
    notes.push(
      `prints from ${newest.toISOString()} to the look-back queued as a gap`
    );
  }
  if (fetched.skipped > 0)
    notes.push(`${fetched.skipped} rows failed the schema`);
  if (!state.dryRun) for (const row of gaps) await repository.addOptionGap(row);
  const stored = await storeOptions(state, stream, fetched.prints);
  return {
    ...stored,
    failed: fetched.failed,
    gaps,
    notes,
    prints: fetched.prints.length,
    requests: fetched.requests,
  };
};

const NO_WINDOW: OptionWindow = {
  events: 0,
  failed: null,
  gaps: [],
  items: 0,
  notes: ["market closed, gaps only"],
  prints: 0,
  requests: 0,
};

const gapNotes = (resumed: GapResume): string[] => [
  `gaps: ${resumed.prints} prints on ${resumed.pages} page(s), ${resumed.closed} closed, ${resumed.left} left${resumed.oldest === null ? "" : ` (oldest from ${resumed.oldest.toISOString()})`}`,
  ...(resumed.skipped > 0
    ? [`${resumed.skipped} gap rows failed the schema`]
    : []),
  ...(resumed.error === null
    ? []
    : [`gap fetch stopped: ${resumed.error.slice(0, 80)}`]),
];

/** Stored and new gaps, one per start (the later end wins, as in addOptionGap), newest end first. */
const mergeGaps = (
  gaps: readonly FlowOptionGapRecord[]
): FlowOptionGapRecord[] => {
  const byStart = new Map<number, FlowOptionGapRecord>();
  for (const gap of gaps) {
    const known = byStart.get(gap.startTime.getTime());
    if (known === undefined || known.endTime < gap.endTime)
      byStart.set(gap.startTime.getTime(), gap);
  }
  return [...byStart.values()].sort(
    (a, b) => b.endTime.getTime() - a.endTime.getTime()
  );
};

/** Reads gaps with the requests the window left (none after a failed window page). */
const readGaps = async (
  state: RunState,
  client: QuantDataClient,
  stream: FlowOptionStream,
  window: OptionWindow,
  stored: readonly FlowOptionGapRecord[]
): Promise<Readonly<{ notes: string[]; resumed: GapResume | null }>> => {
  const gaps = mergeGaps([...window.gaps, ...stored]);
  if (window.failed !== null)
    return {
      notes: [`gaps not read after a failed page (${gaps.length} left)`],
      resumed: null,
    };
  if (gaps.length === 0) return { notes: [], resumed: null };
  const resumed = await resumeOptionGaps(
    state,
    client,
    stream,
    gaps,
    FLOW_OPTION_RUN_PAGES_MAX - window.requests
  );
  return { notes: gapNotes(resumed), resumed };
};

const optionsAttempt = (
  window: OptionWindow,
  resumed: GapResume | null,
  notes: readonly string[]
): Attempt => ({
  events: window.events + (resumed?.events ?? 0),
  items: window.items + (resumed?.items ?? 0),
  message: notes.join("; ").slice(0, 300),
  record: true,
  status: window.prints + (resumed?.prints ?? 0) > 0 ? "ok" : "empty",
});

/**
 * Options flow for one symbol. While the options session is open: the new window (from the newest
 * stored print) first, at most FLOW_OPTION_PAGES_MAX requests, then gaps with the rest of
 * FLOW_OPTION_RUN_PAGES_MAX. After the close the run reads gaps only, until none are left; without
 * gaps it answers "market closed" with no request.
 */
/** Even minutes run SPY, SPX and IWM; odd minutes run QQQ, NDX and NVDA. */
export const optionTurn = (stream: FlowOptionStream, now: Date): boolean =>
  (Math.floor(now.getTime() / 60_000) % 2 === 0 ? "even" : "odd") ===
  stream.parity;

export const collectOptions = async (
  state: RunState,
  stream: FlowOptionStream,
  open: boolean
): Promise<Attempt> => {
  const client = state.deps.quantData;
  if (client === null) return notDue("QuantData not configured");
  const { repository } = state.deps;
  let stored: FlowOptionGapRecord[];
  let newest: Date | null = null;
  try {
    stored = await repository.optionGaps(stream.symbol);
    if (open) newest = await repository.newestOptionPrintAt(stream.symbol);
  } catch (error) {
    // Closed: nothing to collect without the gap list, so report it without a sample. Every
    // repository rejection arrives as a FlowStorageError (storageTagged).
    if (!open)
      return notDue(
        `market closed; gaps unavailable: ${(error as FlowStorageError).message.slice(0, 80)}`
      );
    return failed(error);
  }
  if (!open && stored.length === 0) return notDue("market closed");
  if (!(open || optionTurn(stream, state.deps.now)))
    return notDue(
      `staggered: ${stream.optionsTicker} options runs on ${stream.parity} minutes`
    );
  const window = open
    ? await readOptionWindow(state, client, stream, newest)
    : NO_WINDOW;
  if (typeof window === "string") return failed(new Error(window));
  const { notes, resumed } = await readGaps(
    state,
    client,
    stream,
    window,
    stored
  );
  // After the close only gaps run: one that stopped without a print is a failed sample, so a gap
  // that cannot be read shows on the freshness strip.
  if (
    !open &&
    resumed !== null &&
    resumed.prints === 0 &&
    resumed.error !== null
  )
    return failed(new Error(`gaps: ${resumed.error}`));
  return optionsAttempt(window, resumed, [...window.notes, ...notes]);
};
