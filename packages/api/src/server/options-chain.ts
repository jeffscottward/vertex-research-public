import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type { OptionsChainOutput } from "../contracts/options-chain.ts";
import { expiryCloseMs } from "../options/options-chain-greeks.ts";
import {
  type ClosingQuotesRead,
  closingQuotesInfo,
} from "../options/options-chain-closing.ts";
import {
  hasChain,
  liveQuotes,
  mergeOptionsChain,
  mergeOptionsExpiries,
  nasdaqSkipReason,
  OPTIONS_CHAIN_PRIORITY,
  type OptionsChainReads,
  type OptionsPrimaryChainReads,
  type OptionsSourceRead,
} from "../options/options-chain-merge.ts";
import {
  type ChainModelPrices,
  chainModelPrices,
  type ModelsByContract,
  type PastQuotes,
  pastModelPrices,
  withModelPrices,
} from "../options/options-chain-model.ts";
import {
  needsStoredQuotes,
  noStoredQuotes,
  olderStoredRuns,
  STORED_QUOTE_MAX_AGE_MS,
  shownStoredQuotes,
  type StoredQuotesRead,
  storedIbkrQuotesFrom,
  storedQuotesFrom,
} from "../options/options-chain-stored.ts";
import { computeOptionsExpectedMove } from "../options/options-expected-move.ts";
import { STRATEGY_IV_INDEX } from "../strategy-dsl.ts";
import { waitAtMost } from "./bounded-wait.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import { quantDataClientFor } from "./options-analytics.ts";
import {
  createIbkrClosingQuoteSource,
  createIbkrOptionsQuoteSource,
  hasIbkrOptionQuotes,
  lastUsSession,
  type UsSession,
} from "./options-chain-ibkr.ts";
import { createNasdaqOptionsOpenInterestSource } from "./options-chain-nasdaq.ts";
import { createQuantDataOptionsSource } from "./options-chain-quantdata.ts";
import { optionsChainSnapshotHandlers } from "./options-chain-snapshots.ts";
import {
  type OptionsAnalyticsSource,
  type OptionsChainSnapshot,
  type OptionsChainSource,
  OptionsChainSourceBusy,
  OptionsChainSourceError,
  type OptionsChainSourceErrorCode,
  OptionsChainSourceOff,
  type OptionsClosingQuoteSource,
  type OptionsClosingSnapshot,
  type OptionsListedContract,
  type OptionsOpenInterestSnapshot,
  type OptionsOpenInterestSource,
  type OptionsQuoteSource,
} from "./options-chain-source.ts";
import { createYahooOptionsSource } from "./options-chain-yahoo.ts";
import { buildOptionsSpread, type StoredCloses } from "./options-spread.ts";

// Read-only options chain (optionsChain.expiries, optionsChain.chain, optionsChain.expectedMove, optionsChain.spread). One
// request reads three sources in parallel and merges them (options-chain-merge.ts), Quant Data first:
// Quant Data analytics (context.quantData), IBKR live quotes (context.marketHistory) and the Yahoo
// snapshot (always read: only it has last, change, volume and the dividend yield, and it fills gaps).
// The reads of one symbol and expiry are cached for 60 s. One source failing is not an error while
// another has a chain: Quant Data alone can serve it (without bid and ask). optionsChain.chain can take
// bid and ask from the stored chain snapshots, only when the caller asks for it: IBKR's of the last
// session while the market is closed, or any when Yahoo has none. With quoteFallback "closing" it also
// reads IBKR's closing quotes (or its quotes of that moment) while the market is closed, and shows them first. Operator-only. Nothing here can
// place, change or cancel orders.

const CACHE_TTL_MS = 60_000;
// The longest a request waits for a chain read that another request started: above the usual
// slowest live read (Yahoo session 22 s + options fetch 10 s, QuantData two steps of up to 13 s
// each). A read that also renews its Yahoo session after HTTP 401 can take longer (about 64 s):
// its waiters then get UNAVAILABLE and the next read starts again. Accepted: waiters hold their
// request database slots while they wait, so a longer wait would lengthen a full-admission spell.
const SHARED_READ_WAIT_MS = 45_000;
// The longest a request waits for a Nasdaq open-interest read that another request started: the
// Nasdaq source ends its own read after 8 s (one timeout for both asset classes), plus 2 s.
const NASDAQ_SHARED_WAIT_MS = 10_000;
// Closing quotes do not change until the next session. An answer without all strikes is asked again
// after CACHE_TTL_MS.
const CLOSING_CACHE_TTL_MS = 15 * 60_000;
// The longest a request waits for closing quotes that another request started: the IBKR adapter ends
// its own read after 15 s.
const CLOSING_SHARED_WAIT_MS = 17_000;
const CACHE_MAX_ENTRIES = 200;

type Failed = Readonly<{
  status: "failed";
  message: string;
  // The typed adapter code; null for an unexpected error.
  code: OptionsChainSourceErrorCode | null;
}>;
type Outcome<Data> =
  | Extract<OptionsSourceRead<Data>, { status: "ok" }>
  | Readonly<{ status: "off"; message: string }>
  | Failed;

type ChainRead = Readonly<{
  reads: OptionsPrimaryChainReads;
  // The expiry to show; null when no source has a chain for the request.
  expiry: string | null;
}>;
// No source has a chain and Yahoo did not answer. IBKR's closing answer or the stored quotes can still
// list contracts for `reads`; without them the call fails with `cause`.
class NoCurrentChain extends Error {
  readonly reads: OptionsPrimaryChainReads;
  constructor(cause: Error, reads: OptionsPrimaryChainReads) {
    super(cause.message, { cause });
    this.name = "NoCurrentChain";
    this.reads = reads;
  }
}
type CacheEntry = Readonly<{ at: number; value: Promise<ChainRead> }>;
type NasdaqCacheEntry = Readonly<{
  at: number;
  value: Promise<OptionsSourceRead<OptionsOpenInterestSnapshot>>;
}>;

interface ClosingCacheEntry {
  // Epoch ms; shortened when the answer is not complete.
  expiresAt: number;
  readonly value: Promise<ClosingQuotesRead>;
}

type Injected = Readonly<{
  closing?: OptionsClosingQuoteSource;
  ibkr?: OptionsQuoteSource;
  nasdaq?: OptionsOpenInterestSource;
  quantData?: OptionsAnalyticsSource;
  yahoo?: OptionsChainSource;
  now?: () => Date;
}>;

let injected: Injected = {};
// One Yahoo adapter per process: it holds the Yahoo session.
let yahooSource: OptionsChainSource | null = null;
// One Nasdaq adapter per process: it holds the asset-class cache and failure cooldown.
let nasdaqSource: OptionsOpenInterestSource | null = null;
const systemClock = (): Date => new Date();
let clock = systemClock;
const cache = new Map<string, CacheEntry>();
const nasdaqCache = new Map<string, NasdaqCacheEntry>();
const closingCache = new Map<string, ClosingCacheEntry>();
// The last closing quotes and listed contracts by the same key, until the next session starts: before the
// open IBKR no longer sends these quotes.
const closedQuotes = new Map<string, OptionsClosingSnapshot>();
// The model prices of a cached read: the math blocks the server for a fraction of a second on the
// largest chains, so it runs once per read and not once per view.
const modelPrices = new WeakMap<ChainRead, ChainModelPrices>();
// The stored quotes of a cached read, with the same life. A failed database read is not kept.
const storedQuotes = new WeakMap<ChainRead, StoredQuotesRead | null>();
// The model prices of past quotes, by the read they come from. A closing read outlives the chain read
// that gives the dividend yield, so the prices are kept with their yield.
const pastPrices = new WeakMap<
  object,
  Readonly<{ dividendYield: number; prices: ModelsByContract }>
>();

const NASDAQ_NOT_ASKED_ENDPOINT = {
  message: "Not asked: endpoint does not display open interest",
  status: "off",
} as const;

/** Test seam: replaces any of the sources and the clock, and clears the caches. */
export const setOptionsChainForTesting = (options: Injected = {}): void => {
  injected = options;
  yahooSource = null;
  nasdaqSource = null;
  clock = options.now ?? systemClock;
  cache.clear();
  nasdaqCache.clear();
  closingCache.clear();
  closedQuotes.clear();
};

const outcome = async <Data>(
  label: string,
  read: () => Promise<Data>
): Promise<Outcome<Data>> => {
  try {
    return { data: await read(), status: "ok" };
  } catch (error) {
    if (error instanceof OptionsChainSourceOff)
      return { message: error.message, status: "off" };
    // Adapter messages are safe to show; anything else gets a fixed text.
    return error instanceof OptionsChainSourceError
      ? { code: error.code, message: error.message, status: "failed" }
      : { code: null, message: `${label} request failed`, status: "failed" };
  }
};

const sourcesFor = (context: ApiContext) => {
  const quantData = context.quantData ?? null;
  yahooSource ??= injected.yahoo ?? createYahooOptionsSource({ now: clock });
  return {
    ibkr:
      injected.ibkr ??
      createIbkrOptionsQuoteSource(context.marketHistory ?? null, {
        now: clock,
      }),
    quantData:
      injected.quantData ??
      (quantData === null
        ? null
        : createQuantDataOptionsSource(quantDataClientFor(quantData), clock)),
    yahoo: yahooSource,
  };
};

// The expiry of a Yahoo snapshot to show. After the close Yahoo can still list today's expiry
// first: then the next open one, when one is listed.
const yahooShownExpiry = (
  shown: OptionsChainSnapshot | null,
  now: Date
): string | null => {
  const expiry = shown?.expiry ?? null;
  if (
    shown === null ||
    expiry === null ||
    expiryCloseMs(expiry) > now.getTime()
  )
    return expiry;
  return (
    shown.expiries.find((date) => expiryCloseMs(date) > now.getTime()) ?? expiry
  );
};

// No source has a chain and a Yahoo read did not answer: Yahoo's code wins, then IBKR's.
const quoteFailure = (
  yahoo: Outcome<unknown>,
  ibkr: Outcome<unknown>
): Error => {
  const failed = [yahoo, ibkr].find(
    (item): item is Failed & { code: OptionsChainSourceErrorCode } =>
      item.status === "failed" && item.code !== null
  );
  return failed === undefined
    ? new Error("no options source answered")
    : new OptionsChainSourceError(failed.code, failed.message);
};

const QUANT_DATA_NOT_CONFIGURED = {
  message: "Quant Data is not configured",
  status: "off",
} as const;

// The Quant Data read as it is cached: only the rows of the expiry being shown. The answer
// holds the contracts of every expiry, and the merge reads one.
const forExpiry = (
  quantdata: OptionsPrimaryChainReads["quantdata"],
  expiry: string | null
): OptionsPrimaryChainReads["quantdata"] =>
  quantdata.status === "ok"
    ? {
        ...quantdata,
        data: {
          ...quantdata.data,
          rows: quantdata.data.rows.filter((row) => row.expiry === expiry),
        },
      }
    : quantdata;

const load = async (
  context: ApiContext,
  symbol: string,
  inputExpiry: string | undefined,
  now: Date
): Promise<ChainRead> => {
  const sources = sourcesFor(context);
  const quantDataSource = sources.quantData;
  const [quantdata, ibkr, firstYahoo] = await Promise.all([
    quantDataSource === null
      ? QUANT_DATA_NOT_CONFIGURED
      : outcome("Quant Data", () => quantDataSource.read(symbol)),
    outcome("IBKR", () => sources.ibkr.read(symbol, inputExpiry)),
    outcome("Yahoo Finance", () => sources.yahoo.read(symbol, inputExpiry)),
  ]);
  const shown = firstYahoo.status === "ok" ? firstYahoo.data : null;
  // Expiries to try, in order, each with "an empty Yahoo snapshot counts as a chain".
  // A requested expiry: that one alone, served even when it lists no contracts.
  // No requested expiry, two passes: first the nearest expiry of each source in the order of
  // OPTIONS_CHAIN_PRIORITY.expiries, each only when a source has at least one contract of it
  // (so the expiry of one source without a chain never hides the chain another has); then, as
  // the last resort, Yahoo's expiry without rows, so the page still gets the expiry list.
  // IBKR is never read a second time: its quotes of another expiry than the one shown are
  // not used.
  const yahooExpiry = yahooShownExpiry(shown, now);
  const sourceExpiry = {
    ibkr: liveQuotes(ibkr)?.expiry,
    // Quant Data lists the expiries that have a row: the first that has not closed.
    quantdata:
      quantdata.status === "ok"
        ? quantdata.data.expiries.find(
            (date) => expiryCloseMs(date) > now.getTime()
          )
        : undefined,
    yahoo: yahooExpiry,
  };
  const attempts: readonly (readonly [string, boolean])[] =
    inputExpiry === undefined
      ? [
          ...[
            ...new Set(
              OPTIONS_CHAIN_PRIORITY.expiries.map(
                (source) => sourceExpiry[source]
              )
            ),
          ].flatMap((date) => (date ? [[date, false] as const] : [])),
          ...(yahooExpiry === null ? [] : [[yahooExpiry, true] as const]),
        ]
      : [[inputExpiry, true]];
  // One Yahoo read per expiry, also when both passes try it.
  const yahooReads = new Map<string, Outcome<OptionsChainSnapshot>>();
  for (const [target, allowEmpty] of attempts) {
    const yahoo =
      yahooReads.get(target) ??
      // The first Yahoo snapshot is for another expiry than this one: read this one.
      (inputExpiry === undefined &&
      shown !== null &&
      shown.expiry !== target &&
      shown.expiries.includes(target)
        ? await outcome("Yahoo Finance", () =>
            sources.yahoo.read(symbol, target)
          )
        : firstYahoo);
    yahooReads.set(target, yahoo);
    if (hasChain({ ibkr, quantdata, symbol, yahoo }, target, allowEmpty))
      return {
        expiry: target,
        reads: {
          ibkr,
          quantdata: forExpiry(quantdata, target),
          symbol,
          yahoo,
        },
      };
  }
  // No chain. A Yahoo read that did not answer (the first one or a follow-up) is a failure of
  // this call: it is thrown, so it reaches the caller typed and is not cached.
  const unanswered = [firstYahoo, ...yahooReads.values()].find(
    (read) => read.status !== "ok"
  );
  if (unanswered !== undefined) {
    const failure = quoteFailure(unanswered, ibkr);
    // Yahoo does not know the symbol or the expiry: nothing else to ask.
    if (
      failure instanceof OptionsChainSourceError &&
      failure.code === "NOT_FOUND"
    )
      throw failure;
    throw new NoCurrentChain(failure, {
      ibkr,
      quantdata: forExpiry(quantdata, inputExpiry ?? null),
      symbol,
      yahoo: firstYahoo,
    });
  }
  // Every Yahoo read answered: the first one is served (the quote fields; NOT_FOUND for the chain).
  return {
    expiry: null,
    reads: {
      ibkr,
      quantdata: forExpiry(quantdata, null),
      symbol,
      yahoo: firstYahoo,
    },
  };
};

// A cached read can still run for the request that started it. In workerd it can stay pending
// for good when that request's context ends (bounded-wait.ts), so another request waits for it
// at most SHARED_READ_WAIT_MS, then drops the entry and fails with UNAVAILABLE: its request ends
// (and frees its database slot), and the next read starts fresh.
const waitForShared = async (
  key: string,
  entry: CacheEntry
): Promise<ChainRead> => {
  const waited = await waitAtMost(entry.value, SHARED_READ_WAIT_MS);
  if (!waited.timedOut) return waited.value;
  if (cache.get(key) === entry) cache.delete(key);
  throw new OptionsChainSourceError(
    "UNAVAILABLE",
    "Options chain read did not finish in time; retry"
  );
};

const readChain = (
  context: ApiContext,
  symbol: string,
  expiry: string | undefined,
  now: Date
): Promise<ChainRead> => {
  // The configured sources are part of the key: an answer built without a source is never
  // served to a request that has it. So is the session: IBKR sends live quotes only while it runs.
  const key = [
    symbol,
    expiry ?? "nearest",
    lastUsSession(now).running ? "open" : "closed",
    context.marketHistory?.url ?? "",
    context.quantData?.baseUrl ?? "",
  ].join("|");
  const hit = cache.get(key);
  if (hit !== undefined && now.getTime() - hit.at < CACHE_TTL_MS)
    return waitForShared(key, hit);
  const value = load(context, symbol, expiry, now);
  cache.delete(key);
  cache.set(key, { at: now.getTime(), value });
  // Failures are not cached. A newer entry under the same key stays.
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  for (const oldest of cache.keys()) {
    if (cache.size <= CACHE_MAX_ENTRIES) break;
    cache.delete(oldest);
  }
  return value;
};

// Same rule as waitForShared, for the Nasdaq read of a chain. Nasdaq only adds open interest, so
// a waiter that times out serves the chain with the Nasdaq source failed instead of an error.
const waitForSharedNasdaq = async (
  key: string,
  entry: NasdaqCacheEntry
): Promise<OptionsSourceRead<OptionsOpenInterestSnapshot>> => {
  const waited = await waitAtMost(entry.value, NASDAQ_SHARED_WAIT_MS);
  if (!waited.timedOut) return waited.value;
  if (nasdaqCache.get(key) === entry) nasdaqCache.delete(key);
  return {
    message:
      "Nasdaq open interest read did not finish in 10 s; chain shown without it",
    status: "failed",
  };
};

const readNasdaqOpenInterest = (
  symbol: string,
  expiry: string,
  reads: OptionsPrimaryChainReads,
  past: boolean,
  now: Date
): Promise<OptionsSourceRead<OptionsOpenInterestSnapshot>> => {
  const skip = nasdaqSkipReason(
    reads,
    expiry,
    past && needsStoredQuotes(reads, expiry)
  );
  if (skip !== null)
    return Promise.resolve({ message: skip, status: "off" } as const);
  const key = `${symbol}|${expiry}`;
  const hit = nasdaqCache.get(key);
  if (hit !== undefined && now.getTime() - hit.at < CACHE_TTL_MS)
    return waitForSharedNasdaq(key, hit);
  nasdaqSource ??=
    injected.nasdaq ?? createNasdaqOptionsOpenInterestSource({ now: clock });
  const source = nasdaqSource;
  const value = outcome("Nasdaq", () => source.read(symbol, expiry)).then(
    (result) => {
      if (result.status !== "ok" && nasdaqCache.get(key)?.value === value)
        nasdaqCache.delete(key);
      return result;
    }
  );
  nasdaqCache.delete(key);
  nasdaqCache.set(key, { at: now.getTime(), value });
  for (const oldest of nasdaqCache.keys()) {
    if (nasdaqCache.size <= CACHE_MAX_ENTRIES) break;
    nasdaqCache.delete(oldest);
  }
  return value;
};

// The stored quotes for a chain: IBKR's of the last session while the market is closed; without
// Yahoo quotes, the newest usable ones of any source. null when there is nothing to say: Yahoo has
// quotes, and the market is open or no IBKR quote of the last session is stored. A failure is an
// answer with its reason (without Yahoo quotes): the chain is served without bid and ask.
const readStoredQuotes = async (
  context: ApiContext,
  read: ChainRead,
  symbol: string,
  expiry: string,
  now: Date
): Promise<StoredQuotesRead | null> => {
  const needed = needsStoredQuotes(read.reads, expiry);
  const session = lastUsSession(now);
  if (!needed && session.running) return null;
  const hit = storedQuotes.get(read);
  if (hit !== undefined) return hit;
  const repository = context.repositories.optionChainSnapshots;
  if (repository === undefined)
    return needed
      ? noStoredQuotes("This server has no store of past chains.")
      : null;
  try {
    const newest = await repository.readSnapshot({
      expiry,
      underlying: symbol,
    });
    if (!needed) {
      let fromIbkr = storedIbkrQuotesFrom(newest, expiry, now, session.open);
      for (const snapshotAt of olderStoredRuns(newest, expiry, now)) {
        if (fromIbkr !== null || snapshotAt < session.open) break;
        fromIbkr = storedIbkrQuotesFrom(
          await repository.readSnapshot({
            expiry,
            snapshotAt,
            underlying: symbol,
          }),
          expiry,
          now,
          session.open
        );
      }
      storedQuotes.set(read, fromIbkr);
      return fromIbkr;
    }
    let stored = storedQuotesFrom(newest, expiry, now);
    for (const snapshotAt of olderStoredRuns(newest, expiry, now)) {
      if (stored.snapshot !== null) break;
      const older = storedQuotesFrom(
        await repository.readSnapshot({
          expiry,
          snapshotAt,
          underlying: symbol,
        }),
        expiry,
        now
      );
      // Without a usable older one, the reason names the newest snapshot.
      if (older.snapshot !== null) stored = older;
    }
    storedQuotes.set(read, stored);
    return stored;
  } catch {
    return needed
      ? noStoredQuotes("Reading the stored chain failed; retry.")
      : null;
  }
};

const closingSource = (context: ApiContext): OptionsClosingQuoteSource | null =>
  injected.closing ??
  (context.marketHistory
    ? createIbkrClosingQuoteSource(context.marketHistory)
    : null);

/** The last session when its closing quotes can be asked for `symbol` now, else null. */
const closedSession = (
  context: ApiContext,
  symbol: string,
  now: Date
): UsSession | null => {
  const session = lastUsSession(now);
  return session.running ||
    closingSource(context) === null ||
    !hasIbkrOptionQuotes(symbol)
    ? null
    : session;
};

// The oldest entries leave a map that is over the limit; a set entry counts as new.
const keep = <Value>(map: Map<string, Value>, key: string, value: Value) => {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= CACHE_MAX_ENTRIES) break;
    map.delete(oldest);
  }
};

const mergedContracts = <Contract extends OptionsListedContract>(
  ...lists: readonly (readonly Contract[] | undefined)[]
): readonly Contract[] => [
  ...new Map(
    lists.flatMap((list) =>
      (list ?? []).map(
        (contract) =>
          [`${contract.right}|${contract.strike}`, contract] as const
      )
    )
  ).values(),
];

// The answer `data` with what the earlier ones for this key gave: closing quotes do not change during the
// night, and a contract stays listed, so an answer with fewer rows takes nothing away. Quotes of this
// moment count only when there are no closing ones.
const withKeptClosingQuotes = (
  key: string,
  data: OptionsClosingSnapshot
): OptionsClosingSnapshot => {
  const { offHoursAt, ...answer } = data;
  const before = closedQuotes.get(key);
  // The nearest expiry can change under its key.
  const kept = before?.expiry === data.expiry ? before : undefined;
  const closing = offHoursAt === undefined ? data.quotes : [];
  const all: OptionsClosingSnapshot = {
    ...answer,
    complete:
      closing.length === 0 && kept?.quotes.length
        ? kept.complete
        : data.complete,
    listed: mergedContracts(kept?.listed, data.listed),
    quotes: mergedContracts(kept?.quotes, closing),
  };
  keep(closedQuotes, key, all);
  return offHoursAt === undefined || all.quotes.length > 0
    ? all
    : { ...all, offHoursAt, quotes: data.quotes };
};

const closingKey = (
  context: ApiContext,
  symbol: string,
  expiry: string | undefined,
  session: UsSession
): string =>
  [
    symbol,
    expiry ?? "nearest",
    session.day,
    context.marketHistory?.url ?? "",
  ].join("|");

// One read of the source; never rejects. Kept closing quotes stand in for a failed or busy one.
const askClosingQuotes = async (
  context: ApiContext,
  symbol: string,
  expiry: string | undefined,
  key: string
): Promise<ClosingQuotesRead> => {
  try {
    const data = await closingSource(context)?.read(symbol, expiry);
    return data !== undefined && data.expiry === (expiry ?? data.expiry)
      ? { data: withKeptClosingQuotes(key, data), status: "ok" }
      : { message: "IBKR answered for another expiry", status: "failed" };
  } catch (error) {
    const kept = closedQuotes.get(key);
    if (kept?.quotes.length) return { data: kept, status: "ok" };
    if (error instanceof OptionsChainSourceBusy) return { status: "busy" };
    return {
      message:
        error instanceof OptionsChainSourceError ||
        error instanceof OptionsChainSourceOff
          ? error.message
          : "IBKR request failed",
      status: "failed",
    };
  }
};

// IBKR's closing quotes of one expiry (undefined: the nearest). Requests for the same ones share one read;
// an answer without contracts and a failure are not kept. The session is part of the key: a new one starts fresh.
const readClosingQuotes = async (
  context: ApiContext,
  symbol: string,
  expiry: string | undefined,
  session: UsSession,
  now: Date
): Promise<ClosingQuotesRead> => {
  const key = closingKey(context, symbol, expiry, session);
  const hit = closingCache.get(key);
  if (hit !== undefined && now.getTime() < hit.expiresAt) {
    const waited = await waitAtMost(hit.value, CLOSING_SHARED_WAIT_MS);
    if (!waited.timedOut) return waited.value;
    if (closingCache.get(key) === hit) closingCache.delete(key);
    return { status: "busy" };
  }
  // When the next session opened during the read, the page asks again and gets the live chain.
  const value = askClosingQuotes(context, symbol, expiry, key).then(
    (answer): ClosingQuotesRead =>
      lastUsSession(clock()).running ? { status: "busy" } : answer
  );
  const entry = { expiresAt: now.getTime() + CLOSING_CACHE_TTL_MS, value };
  keep(closingCache, key, entry);
  const read = await value;
  if (
    read.status === "ok" &&
    (read.data.quotes.length > 0 || read.data.listed?.length)
  ) {
    if (!read.data.complete || read.data.quotes.length === 0)
      entry.expiresAt = now.getTime() + CACHE_TTL_MS;
  } else if (closingCache.get(key) === entry) closingCache.delete(key);
  return read;
};

type Closing = Readonly<{
  // The expiry that IBKR answered for.
  expiry: string | null;
  // The quotes to merge; null: not read, not there or failed.
  quotes: OptionsChainReads["closing"];
  read: ClosingQuotesRead | null;
  session: UsSession;
}>;

/** The closing quotes for a chain, or null when IBKR has none to ask for. "stored" does not wait for them. */
const readClosing = async (
  context: ApiContext,
  input: Readonly<{ quoteFallback?: string | undefined; symbol: string }>,
  expiry: string | undefined,
  now: Date
): Promise<Closing | null> => {
  const session = closedSession(context, input.symbol, now);
  if (session === null) return null;
  if (input.quoteFallback !== "closing")
    return { expiry: null, quotes: null, read: null, session };
  const read = await readClosingQuotes(
    context,
    input.symbol,
    expiry,
    session,
    now
  );
  // Without an answer the contracts of an earlier one still count.
  const data =
    read.status === "ok"
      ? read.data
      : closedQuotes.get(closingKey(context, input.symbol, expiry, session));
  return {
    expiry: data?.expiry ?? null,
    quotes: data
      ? {
          expiries: data.expiries,
          listed: data.listed,
          offHoursAt: data.offHoursAt,
          quotes: read.status === "ok" ? data.quotes : [],
          sessionDate: session.day,
        }
      : null,
    read,
    session,
  };
};

// The expiries of the newest stored chain, ascending; none when it is too old or cannot be read.
const storedExpiries = async (
  context: ApiContext,
  symbol: string,
  now: Date
): Promise<readonly string[]> => {
  try {
    const stored =
      await context.repositories.optionChainSnapshots?.readSnapshot({
        underlying: symbol,
      });
    const newest = stored?.availableSnapshots[0];
    return newest !== undefined &&
      now.getTime() - newest.snapshotAt.getTime() <= STORED_QUOTE_MAX_AGE_MS
      ? newest.expiries
      : [];
  } catch {
    return [];
  }
};

// The closing read of a request without a current chain, and the chain it can belong to: the requested
// expiry, or the nearest open one of IBKR, or else of the stored chain. null: there is no expiry to show.
// "stored" waits for IBKR only when no stored quote lists a contract.
const readWithoutChain = async (
  context: ApiContext,
  input: Readonly<{
    expiry?: string | undefined;
    quoteFallback?: string | undefined;
    symbol: string;
  }>,
  reads: OptionsPrimaryChainReads,
  now: Date
): Promise<Readonly<{ closing: Closing | null; read: ChainRead }> | null> => {
  const { expiry: asked, quoteFallback, symbol } = input;
  if (asked !== undefined && quoteFallback === "stored") {
    const read = { expiry: asked, reads };
    const stored = await readStoredQuotes(context, read, symbol, asked, now);
    if (stored?.snapshot)
      return { closing: await readClosing(context, input, asked, now), read };
  }
  const closing = await readClosing(
    context,
    { quoteFallback: "closing", symbol },
    asked,
    now
  );
  const open = (date: string): boolean => expiryCloseMs(date) > now.getTime();
  const answered = closing?.expiry ?? null;
  const expiry =
    asked ?? (answered !== null && open(answered) ? answered : undefined);
  if (expiry !== undefined) return { closing, read: { expiry, reads } };
  // IBKR gave no expiry, or one that has closed: it ends an expiry at 16:00, also on a day on which the
  // session closes at 13:00.
  const next = closing?.quotes?.expiries?.find(open);
  if (next !== undefined)
    return readWithoutChain(context, { ...input, expiry: next }, reads, now);
  const stored = (await storedExpiries(context, symbol, now)).find(open);
  if (stored === undefined) return null;
  // IBKR is busy, or the page did not ask for its quotes yet: the page asks (again). A failed read keeps
  // its reason.
  const later = { quoteFallback: "stored", symbol };
  return {
    closing:
      quoteFallback === "closing" && closing?.read?.status === "failed"
        ? closing
        : await readClosing(context, later, stored, now),
    read: { expiry: stored, reads },
  };
};

// The model prices of past quotes, once per read and dividend yield.
const pastPricesOf = (
  merged: OptionsChainOutput,
  read: object,
  quotes: PastQuotes
): ModelsByContract => {
  const { dividendYield } = merged.assumptions;
  const hit = pastPrices.get(read);
  if (hit?.dividendYield === dividendYield) return hit.prices;
  const prices = pastModelPrices(merged, quotes);
  pastPrices.set(read, { dividendYield, prices });
  return prices;
};

// The answer with the model prices of the past quotes, and what the page says about these quotes.
const withPastQuotes = (
  merged: OptionsChainOutput,
  prices: ChainModelPrices,
  stored: StoredQuotesRead | null,
  closing: Closing | null
): OptionsChainOutput => {
  const snapshot = stored?.snapshot ?? null;
  const answer = withModelPrices(merged, prices, {
    closing:
      closing?.read?.status === "ok"
        ? pastPricesOf(merged, closing.read, {
            quotes: closing.read.data.quotes,
            snapshotAt:
              closing.read.data.offHoursAt === undefined
                ? closing.session.close
                : new Date(closing.read.data.offHoursAt),
            // IBKR's underlying price of that answer is from after hours.
            spot: null,
          })
        : null,
    stored: snapshot && pastPricesOf(merged, snapshot, snapshot),
  });
  const closingQuotes =
    closing && closingQuotesInfo(closing.session.day, closing.read, merged);
  const storedInfo =
    stored && snapshot ? shownStoredQuotes(stored.info, merged) : stored?.info;
  // Yahoo or IBKR's close gave the quotes and no contract shows a stored one: nothing to explain.
  const explained =
    snapshot?.beforeYahoo === true || (closingQuotes?.quoteCount ?? 0) > 0;
  return {
    ...answer,
    ...(closingQuotes ? { closingQuotes } : {}),
    ...(storedInfo && !(explained && storedInfo.quoteCount === 0)
      ? { storedQuotes: storedInfo }
      : {}),
  };
};

const api = implement(appContract).$context<ApiContext>();

type ChainErrors = Readonly<
  Record<
    OptionsChainSourceError["code"],
    (options: { message: string }) => Error
  >
>;

const mapFailure = (thrown: unknown, errors: ChainErrors): Error => {
  const error = thrown instanceof NoCurrentChain ? thrown.cause : thrown;
  return error instanceof OptionsChainSourceError
    ? errors[error.code]({ message: error.message })
    : errors.UNAVAILABLE({
        message:
          "Options chain request failed inside the API (unexpected error); retry, and report it if it repeats",
      });
};

const expiries = api.optionsChain.expiries
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const now = clock();
    try {
      const read = await readChain(context, input.symbol, undefined, now);
      return mergeOptionsExpiries(
        { ...read.reads, nasdaq: NASDAQ_NOT_ASKED_ENDPOINT },
        read.expiry,
        now
      );
    } catch (error) {
      throw mapFailure(error, errors);
    }
  });

const chain = api.optionsChain.chain
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const now = clock();
    const past = input.quoteFallback !== undefined;
    let read: ChainRead;
    // Set when no source has a current chain: the answer then needs contracts of the past sources.
    let failure: NoCurrentChain | null = null;
    let closingFirst: Closing | null = null;
    try {
      read = await readChain(context, input.symbol, input.expiry, now);
    } catch (error) {
      const only =
        past && error instanceof NoCurrentChain
          ? await readWithoutChain(context, input, error.reads, now)
          : null;
      if (only === null) throw mapFailure(error, errors);
      failure = error as NoCurrentChain;
      closingFirst = only.closing;
      read = only.read;
    }
    if (read.expiry === null)
      throw errors.NOT_FOUND({
        message:
          input.expiry === undefined
            ? `No listed options for ${input.symbol}`
            : `No ${input.symbol} options expire on ${input.expiry}`,
      });
    const [nasdaq, stored, closing] = await Promise.all([
      readNasdaqOpenInterest(input.symbol, read.expiry, read.reads, past, now),
      past
        ? readStoredQuotes(context, read, input.symbol, read.expiry, now)
        : null,
      past && failure === null
        ? readClosing(context, input, read.expiry, now)
        : closingFirst,
    ]);
    const merged = mergeOptionsChain(
      {
        ...read.reads,
        closing: closing?.quotes ?? null,
        nasdaq,
        stored: stored?.snapshot ?? null,
      },
      read.expiry,
      now
    );
    if (failure !== null && merged.rows.length === 0)
      throw mapFailure(failure, errors);
    const { yahoo } = read.reads;
    const prices =
      modelPrices.get(read) ??
      chainModelPrices(merged, yahoo.status === "ok" ? yahoo.data : null, now);
    modelPrices.set(read, prices);
    return withPastQuotes(merged, prices, stored, closing);
  });

const expectedMove = api.optionsChain.expectedMove
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const now = clock();
    let read: ChainRead;
    try {
      read = await readChain(context, input.symbol, input.expiry, now);
    } catch (error) {
      throw mapFailure(error, errors);
    }
    if (read.expiry === null)
      throw errors.NOT_FOUND({
        message:
          input.expiry === undefined
            ? `No listed options for ${input.symbol}`
            : `No ${input.symbol} options expire on ${input.expiry}`,
      });
    return computeOptionsExpectedMove(
      mergeOptionsChain(
        { ...read.reads, nasdaq: NASDAQ_NOT_ASKED_ENDPOINT },
        read.expiry,
        now
      ),
      now
    );
  });

// The spread reads the same cached chain and the latest stored IV index and IRX closes (the model
// part is null with a reason when they cannot be read).
const spread = api.optionsChain.spread
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const now = clock();
    let read: ChainRead;
    try {
      read = await readChain(context, input.symbol, input.expiry, now);
    } catch (error) {
      throw mapFailure(error, errors);
    }
    if (read.expiry === null)
      throw errors.NOT_FOUND({
        message: `No ${input.symbol} options expire on ${input.expiry}`,
      });
    const merged = mergeOptionsChain(
      { ...read.reads, nasdaq: NASDAQ_NOT_ASKED_ENDPOINT },
      read.expiry,
      now
    );
    const store = context.repositories.marketDailySeries;
    const index = STRATEGY_IV_INDEX[input.symbol];
    const ids = index === undefined ? ["IRX"] : [index, "IRX"];
    const closes: StoredCloses =
      store === undefined
        ? { readFailure: "This server has no daily series store" }
        : await store.latestPoints(ids).then(
            (points) => ({ points }),
            () => ({
              readFailure: `Reading the stored ${ids.join(" and ")} closes failed; retry`,
            })
          );
    return buildOptionsSpread(merged, input, closes);
  });

export const optionsChainRouter = {
  chain,
  expectedMove,
  expiries,
  spread,
  ...optionsChainSnapshotHandlers,
};
