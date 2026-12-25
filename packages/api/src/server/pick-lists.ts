import {
  type BasketRepository,
  type BasketWithMembers,
  DatabaseConflictError,
  DatabasePersistenceError,
  equalBasketWeights,
  InvalidRepositoryInputError,
  type PickListBucketSectorRow,
  type PickListMemberRow,
  type PickListRepository,
  type PickListWithLatest,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";
import { z } from "zod";

import { appContract } from "../contract.ts";
import { BASKET_MAX_MEMBERS } from "../contracts/baskets.ts";
import type { MarketBar } from "../contracts/market-data.ts";
import {
  PICK_LIST_SCREEN_MAX_MEMBERS,
  type PickListImportInput,
  type PickListOutput,
  type PickListProposalOutput,
} from "../contracts/pick-lists.ts";
import { SECTOR_ROTATION_BENCHMARK } from "../contracts/sector-rotation.ts";
import {
  orderProposalRows,
  PROPOSAL_RULES,
  type ProposalBucketList,
  proposalCandidates,
  proposeMember,
  totalMaxLossPct,
} from "../pick-lists/pick-list-proposal.ts";
import {
  closesOf,
  notScreenedMember,
  type ScreenBar,
  screenMember,
  sectorEtfFor,
} from "../pick-lists/pick-list-screen.ts";
import { isAgentViewerEmail } from "./agent-viewer.ts";
import type { ApiContext } from "./context.ts";
import type { DeployStatusConfig, DeployStatusFetch } from "./deploy-status.ts";
import type { HistoryBars } from "./ibkr-history.ts";
import {
  DAILY_HISTORY_DURATION,
  FallbackFailure,
  historyDate,
  historyFetchedAt,
  historyInstrument,
  LIVE_HISTORY_TIMEOUT_MS,
  loadMergedBars,
  sessionRunning,
  settle,
  windowFillBefore,
} from "./merged-bars.ts";
import { requireOperator } from "./operator-access.ts";
import { fetchBoundedJson, type ResearchLensError } from "./research-lenses.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";
import {
  storageReadFailedMessage,
  storageWriteFailedMessage,
} from "./storage-request-failed.ts";

// Pick-list procedures (pickLists.*). Operator-only; the owner is the authenticated operator and
// inputs never carry a user id. import stores one dated snapshot, list returns every list with its
// latest snapshot, syncBucket turns the latest snapshot into an equal-weight basket, and screen
// reads one year of daily bars for the first 60 members in rank order (plus SPY and sector ETFs;
// 10-minute in-process cache) for the trend gates and rotation quadrants: IBKR history first
// (TRADES, 1 Y; merged-bars.ts paces it per isolate and reads Yahoo on the service's PACED answer),
// public Yahoo bars for symbols IBKR could not serve in time and for days before IBKR's first bar.
// Research only: no order path.

const api = implement(appContract).$context<ApiContext>();

const YAHOO_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/pick-lists";
const YAHOO_MAX_BYTES = 4 * 1024 * 1024;
const YAHOO_TIMEOUT_MS = 10_000;
const FETCH_CONCURRENCY = 4;
const SCREEN_RANGE = "1y" as const;
const SCREEN_DAYS = 365;
/** US regular session length; a newest bar quoted before its end is still live. */
const REGULAR_SESSION_SECONDS = 6.5 * 60 * 60;
const BARS_CACHE_TTL_MS = 10 * 60_000;
const BARS_CACHE_MAX_ENTRIES = 400;
const WEIGHT_DIGITS = 8;
const PRICE_DIGITS = 4;
/** YYYY-MM-DD in New York ("en-CA" formats dates as ISO). */
const NEW_YORK_DATE = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

export type PickListOptions = Readonly<{
  /** Yahoo chart and IBKR history fetch. */
  fetch?: DeployStatusFetch;
  now?: () => Date;
}>;

let options: PickListOptions = {};
const barsCache = new Map<
  string,
  Readonly<{ at: number; bars: ScreenBar[] }>
>();

/** Replaces the fetch and clock seams and clears the bars cache. */
export const setPickListOptionsForTesting = (next: PickListOptions): void => {
  options = next;
  barsCache.clear();
};

const clock = (): Date => (options.now ?? (() => new Date()))();

type PickListErrorCode =
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "STORAGE_ERROR";

type Failures = Readonly<
  Record<PickListErrorCode, (options?: { message?: string }) => Error>
>;

const factories = (errors: unknown): Failures => errors as Failures;

const pickListsFor = (
  context: ApiContext,
  failures: Failures
): PickListRepository => {
  const repository = context.repositories.pickLists;
  if (repository === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Pick list"),
    });
  return repository;
};

const basketsFor = (
  context: ApiContext,
  failures: Failures
): BasketRepository => {
  const repository = context.repositories.baskets;
  if (repository === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Basket"),
    });
  return repository;
};

// `failed`: the 503 text for a database error; a write says the change may or may not be saved.
const mapError = (
  error: unknown,
  failures: Failures,
  failed: (store: string) => string = storageReadFailedMessage,
  store = "Pick list"
): never => {
  if (error instanceof InvalidRepositoryInputError)
    throw failures.VALIDATION_ERROR({ message: error.message });
  if (error instanceof DatabaseConflictError) throw failures.CONFLICT();
  if (error instanceof DatabasePersistenceError)
    throw failures.STORAGE_ERROR({ message: failed(store) });
  throw error;
};

/** A finite non-negative number as a plain decimal string with at most `digits` fraction digits. */
export const toDecimalString = (value: number, digits: number): string => {
  const text = value.toFixed(digits).replace(/0+$/u, "").replace(/\.$/u, "");
  // toFixed switches to exponent notation from 1e21, which no numeric column accepts.
  if (!/^\d+(\.\d+)?$/u.test(text))
    throw new InvalidRepositoryInputError(`${value} is out of range`);
  return text;
};

const nullableNumber = (value: string | null): number | null =>
  value === null ? null : Number(value);

const toPickListOutput = (
  { list, latest, snapshotCount }: PickListWithLatest,
  redactThesis = false
): PickListOutput => ({
  bucketSymbol: list.bucketSymbol,
  id: list.id,
  latest: {
    asOf: latest.asOf,
    id: latest.id,
    importedAt: latest.importedAt.toISOString(),
    members: latest.members.map((member) => ({
      addedOn: member.addedOn,
      rank: member.rank,
      rating: member.rating,
      sector: member.sector,
      symbol: member.symbol,
      targetPrice: nullableNumber(member.targetPrice),
      thesis: redactThesis ? null : member.thesis,
      weight: nullableNumber(member.weight),
    })),
    method: latest.method,
  },
  name: list.name,
  slug: list.slug,
  snapshotCount,
  source: list.source,
  sourceLabel: list.sourceLabel,
});

const sameBucketState = (
  existing: BasketWithMembers,
  name: string,
  members: readonly Readonly<{ symbol: string; weight: string }>[]
): boolean => {
  if (
    existing.basket.name !== name ||
    existing.members.length !== members.length
  )
    return false;
  const current = [...existing.members].sort((left, right) =>
    left.symbol.localeCompare(right.symbol)
  );
  const next = [...members].sort((left, right) =>
    left.symbol.localeCompare(right.symbol)
  );
  return current.every((entry, index) => {
    const target = next[index] as Readonly<{ symbol: string; weight: string }>;
    return (
      entry.symbol === target.symbol &&
      Number(entry.weight) === Number(target.weight)
    );
  });
};

const bySymbol = <Row extends Readonly<{ symbol: string }>>(
  rows: readonly Row[]
): Map<string, Row> => new Map(rows.map((row) => [row.symbol, row]));

/**
 * Sectors to store with a bucket of `symbols`: the latest snapshot's, else the one already stored.
 * A blank sector counts as unknown, not as "no sector".
 */
const sectorsToStore = (
  { bucketSectors, latest }: PickListWithLatest,
  symbols: readonly string[]
): PickListBucketSectorRow[] => {
  const known = bySymbol(bucketSectors);
  for (const { sector, symbol } of latest.members)
    if (sector !== null)
      known.set(symbol, { asOf: latest.asOf, sector, symbol });
  return symbols.flatMap((symbol) => known.get(symbol) ?? []);
};

const sameSectors = (
  stored: readonly PickListBucketSectorRow[],
  next: readonly PickListBucketSectorRow[]
): boolean => {
  const current = bySymbol(stored);
  return (
    current.size === next.length &&
    next.every(({ asOf, sector, symbol }) => {
      const row = current.get(symbol);
      return row?.sector === sector && row.asOf === asOf;
    })
  );
};

/**
 * A bucket member's sector from the newest snapshot that has it or from the last bucket sync,
 * whichever is newer. A blank snapshot sector counts as unknown, so the stored one is used.
 */
const newestSector = (
  snapshot: Readonly<{ asOf: string; sector: string | null }> | undefined,
  stored: PickListBucketSectorRow | undefined
): string | null => {
  const named = snapshot?.sector ?? null;
  if (snapshot === undefined || named === null) return stored?.sector ?? null;
  return stored !== undefined && stored.asOf > snapshot.asOf
    ? stored.sector
    : named;
};

type ImportMember = PickListImportInput["members"][number];

const toMemberRow = (member: ImportMember): PickListMemberRow => ({
  addedOn: member.addedOn ?? null,
  rank: member.rank ?? null,
  rating: member.rating ?? null,
  sector: member.sector ?? null,
  symbol: member.symbol,
  targetPrice:
    member.targetPrice === undefined
      ? null
      : toDecimalString(member.targetPrice, PRICE_DIGITS),
  thesis: member.thesis ?? null,
  weight:
    member.weight === undefined
      ? null
      : toDecimalString(member.weight, WEIGHT_DIGITS),
});

/** Rank ascending (unranked last), then symbol. */
const inRankOrder = (
  members: readonly PickListMemberRow[]
): PickListMemberRow[] =>
  [...members].sort(
    (a, b) =>
      (a.rank ?? Number.POSITIVE_INFINITY) -
        (b.rank ?? Number.POSITIVE_INFINITY) || a.symbol.localeCompare(b.symbol)
  );

/** Members in rank order: the bucket keeps the first 50. */
export const orderForBucket = (
  members: readonly PickListMemberRow[]
): Readonly<{ kept: string[]; omitted: string[] }> => {
  const ordered = inRankOrder(members).map((member) => member.symbol);
  return {
    kept: ordered.slice(0, BASKET_MAX_MEMBERS),
    omitted: ordered.slice(BASKET_MAX_MEMBERS),
  };
};

const nullableNumbers = z.array(z.number().nullable()).optional();

const OhlcvChartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          indicators: z.object({
            quote: z
              .array(
                z.object({
                  close: nullableNumbers,
                  high: nullableNumbers,
                  low: nullableNumbers,
                  open: nullableNumbers,
                  volume: nullableNumbers,
                })
              )
              .optional(),
          }),
          meta: z
            .object({
              regularMarketPrice: z.number().nullable().optional(),
              regularMarketTime: z.number().nullable().optional(),
            })
            .optional(),
          timestamp: z.array(z.number()).optional(),
        })
      )
      .nullable(),
  }),
});

type BarsResult =
  | Readonly<{ ok: true; bars: ScreenBar[] }>
  | Readonly<{ ok: false; reason: string }>;

const utcDate = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().slice(0, 10);

const isPositive = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Daily OHLCV bars from one Yahoo chart, oldest first, one per UTC date (unadjusted, so the
 * high, low and close agree). Rows without a positive open, high, low and close are dropped; a
 * missing volume stays null (never 0). The newest bar is dropped while its session is still running; after
 * the session Yahoo can leave its close empty for some hours, and the quote price fills it.
 */
const fetchDailyOhlcv = async (symbol: string): Promise<BarsResult> => {
  let raw: unknown;
  try {
    raw = await fetchBoundedJson(
      {
        headers: { "user-agent": YAHOO_USER_AGENT },
        label: "Yahoo chart",
        maxBytes: YAHOO_MAX_BYTES,
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace(/[./]/gu, "-"))}?range=${SCREEN_RANGE}&interval=1d`,
      },
      {
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        timeoutMs: YAHOO_TIMEOUT_MS,
      }
    );
  } catch (error) {
    // fetchBoundedJson reports every failure as a ResearchLensError without the URL.
    return { ok: false, reason: (error as ResearchLensError).message };
  }
  const parsed = OhlcvChartSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false, reason: "Yahoo returned an unexpected document" };
  const result = parsed.data.chart.result?.[0];
  const quote = result?.indicators.quote?.[0];
  const timestamps = result?.timestamp ?? [];
  const opened = timestamps.at(-1) ?? 0;
  const quoted = result?.meta?.regularMarketTime ?? 0;
  const quotedOnNewest = utcDate(quoted) === utcDate(opened);
  const sessionOver = quoted >= opened + REGULAR_SESSION_SECONDS;
  const price = result?.meta?.regularMarketPrice;
  const byDate = new Map<string, ScreenBar>();
  timestamps.forEach((time, index) => {
    const o = quote?.open?.[index];
    const h = quote?.high?.[index];
    const l = quote?.low?.[index];
    let c = quote?.close?.[index];
    // The newest bar's empty close after its session is the closing quote.
    if (
      index === timestamps.length - 1 &&
      quotedOnNewest &&
      sessionOver &&
      !isPositive(c) &&
      isPositive(price)
    )
      c = price;
    if (!(isPositive(o) && isPositive(h) && isPositive(l) && isPositive(c)))
      return;
    const date = utcDate(time);
    byDate.set(date, {
      c,
      date,
      h: Math.max(h, c),
      l: Math.min(l, c),
      o,
      v: quote?.volume?.[index] ?? null,
    });
  });
  // The newest bar holds a live price while its session runs: it is not a daily close yet.
  if (quotedOnNewest && !sessionOver) byDate.delete(utcDate(opened));
  if (byDate.size === 0)
    return { ok: false, reason: "Yahoo has no daily bars for this symbol" };
  return {
    bars: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    ok: true,
  };
};

/**
 * One IBKR daily bar as a screen bar; null without positive prices or while its session was still
 * running when the service fetched it (a cached copy can hold a live bar after the close).
 */
const screenBarOf = (
  bar: MarketBar,
  history: HistoryBars
): ScreenBar | null => {
  const date = historyDate(bar.t);
  if (
    sessionRunning(date, historyFetchedAt(history)) ||
    Math.min(bar.o, bar.h, bar.l, bar.c) <= 0
  )
    return null;
  return {
    c: bar.c,
    date,
    h: Math.max(bar.h, bar.c),
    l: Math.min(bar.l, bar.c),
    o: bar.o,
    v: bar.v,
  };
};

/**
 * One year of daily bars: IBKR TRADES first (unadjusted, like the Yahoo bars; volume in shares as IBKR
 * counts them, lower than Yahoo's consolidated volume, so the volume steps where Yahoo fills older days),
 * Yahoo for the whole year when IBKR fails or has no request slot, and Yahoo for the days before
 * IBKR's first bar when IBKR starts late. A Yahoo failure is the symbol's reason.
 */
const fetchBars = (
  symbol: string,
  config: DeployStatusConfig | null
): Promise<BarsResult> => {
  const now = clock();
  const instrument = historyInstrument(symbol);
  return settle(async (): Promise<BarsResult> => {
    const merged = await loadMergedBars<ScreenBar>({
      config,
      fillBefore: historyDate(
        windowFillBefore(now, SCREEN_DAYS).getTime() / 1000
      ),
      fromIbkr: screenBarOf,
      keyOf: (bar) => bar.date,
      options: {
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        now: clock,
        timeoutMs: LIVE_HISTORY_TIMEOUT_MS,
      },
      request:
        instrument === null
          ? null
          : {
              ...instrument,
              barSize: "1 day",
              duration: DAILY_HISTORY_DURATION[SCREEN_RANGE],
            },
      site: "pick-lists",
      yahoo: async () => {
        const result = await fetchDailyOhlcv(symbol);
        if (!result.ok) throw new FallbackFailure(result.reason, result);
        return result.bars;
      },
    });
    return { bars: merged.bars, ok: true };
  });
};

/** Cached bars when fresh, else one fetch; only successful results are cached. */
const loadBars = async (
  symbol: string,
  config: DeployStatusConfig | null
): Promise<BarsResult> => {
  const now = clock().getTime();
  const cached = barsCache.get(symbol);
  if (cached !== undefined && now - cached.at < BARS_CACHE_TTL_MS)
    return { bars: cached.bars, ok: true };
  const result = await fetchBars(symbol, config);
  if (result.ok) {
    barsCache.delete(symbol);
    if (barsCache.size >= BARS_CACHE_MAX_ENTRIES) {
      const oldest = barsCache.keys().next().value as string;
      barsCache.delete(oldest);
    }
    barsCache.set(symbol, { at: now, bars: result.bars });
  }
  return result;
};

/** Bars for each symbol, a few requests at a time. */
const loadAllBars = async (
  symbols: readonly string[],
  config: DeployStatusConfig | null
): Promise<Map<string, BarsResult>> => {
  const out = new Map<string, BarsResult>();
  for (let start = 0; start < symbols.length; start += FETCH_CONCURRENCY) {
    const batch = symbols.slice(start, start + FETCH_CONCURRENCY);
    const results = await Promise.all(
      batch.map((symbol) => loadBars(symbol, config))
    );
    batch.forEach((symbol, index) => {
      out.set(symbol, results[index] as BarsResult);
    });
  }
  return out;
};

const closesFrom = (result: BarsResult | undefined) =>
  result?.ok === true ? closesOf(result.bars) : null;

const importSnapshot = api.pickLists.import
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = factories(errors);
    const repository = pickListsFor(context, failures);
    try {
      return toPickListOutput(
        await repository.importSnapshot({
          asOf: input.asOf,
          members: input.members.map(toMemberRow),
          method: input.method,
          name: input.list.name,
          slug: input.list.slug,
          source: input.source,
          sourceLabel: input.sourceLabel,
          userId: context.principal.userId,
        })
      );
    } catch (error) {
      return mapError(error, failures, storageWriteFailedMessage);
    }
  });

const listPickLists = api.pickLists.list
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const failures = factories(errors);
    const repository = pickListsFor(context, failures);
    try {
      // Read-only agent viewers have no lists of their own; they inspect operator lists with
      // private member thesis text redacted.
      const items = context.callerIsAgentViewer
        ? await repository.listByUserEmails(context.operatorEmails)
        : await repository.listByUser(context.principal.userId);
      return {
        items: items.map((entry) =>
          toPickListOutput(entry, context.callerIsAgentViewer)
        ),
      };
    } catch (error) {
      return mapError(error, failures);
    }
  });

const syncBucket = api.pickLists.syncBucket
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = factories(errors);
    const pickLists = pickListsFor(context, failures);
    const baskets = basketsFor(context, failures);
    const userId = context.principal.userId;
    const symbol = input.bucketSymbol;
    try {
      const found = await pickLists.get(input.id, userId);
      if (found === null) throw failures.NOT_FOUND();
      const { kept, omitted } = orderForBucket(found.latest.members);
      const weights = equalBasketWeights(kept.length);
      const members = kept.map((member, index) => ({
        symbol: member,
        weight: weights[index] as string,
      }));
      const sectors = sectorsToStore(found, kept);
      const name = found.list.name;
      const owned = await baskets.listByUser(userId);
      const existing = owned.find((entry) => entry.basket.symbol === symbol);
      let basket: BasketWithMembers | null = null;
      if (existing !== undefined) {
        // Only the basket this list created is its bucket; any other basket keeps the symbol.
        if (existing.basket.id !== found.list.bucketBasketId)
          throw failures.CONFLICT();
        // Skip basket writes when name and equal-weight members are unchanged so the basket keeps
        // its fixed baseDate and return history across daily adapter syncs. Changed sectors are
        // stored on the list only.
        if (
          found.list.bucketSymbol === symbol &&
          sameBucketState(existing, name, members)
        ) {
          if (sameSectors(found.bucketSectors, sectors))
            return {
              basketId: existing.basket.id,
              list: toPickListOutput(found),
              memberCount: kept.length,
              omitted,
            };
          basket = existing;
        } else
          basket = await baskets.update({
            id: existing.basket.id,
            members,
            name,
            userId,
          });
      }
      let created: BasketWithMembers | null = null;
      if (basket === null) {
        // The bucket is new or was removed: create it.
        created = await baskets.create({ members, name, symbol, userId });
        basket = created;
      }
      // A basket created here is removed again when the list cannot record it, so a retry
      // does not meet its own orphan as a CONFLICT. Removal is best effort; the cause is rethrown.
      const discardCreated = async (): Promise<void> => {
        if (created !== null)
          await baskets.remove(created.basket.id, userId).catch(() => false);
      };
      let updated: PickListWithLatest | null;
      try {
        updated = await pickLists.setBucket(
          input.id,
          userId,
          symbol,
          basket.basket.id,
          sectors
        );
      } catch (error) {
        await discardCreated();
        throw error;
      }
      if (updated === null) {
        await discardCreated();
        throw failures.NOT_FOUND();
      }
      return {
        basketId: basket.basket.id,
        list: toPickListOutput(updated),
        memberCount: kept.length,
        omitted,
      };
    } catch (error) {
      // The sync writes the pick list and its basket; the error does not say which store failed.
      return mapError(
        error,
        failures,
        storageWriteFailedMessage,
        "Pick list or basket"
      );
    }
  });

const screen = api.pickLists.screen
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = factories(errors);
    const repository = pickListsFor(context, failures);
    let found: PickListWithLatest | null;
    try {
      found = context.callerIsAgentViewer
        ? await repository.getByUserEmails(input.id, context.operatorEmails)
        : await repository.get(input.id, context.principal.userId);
    } catch (error) {
      return mapError(error, failures);
    }
    if (found === null) throw failures.NOT_FOUND();
    const ordered = inRankOrder(found.latest.members);
    const members = ordered.slice(0, PICK_LIST_SCREEN_MAX_MEMBERS);
    const symbols = [
      ...new Set([
        SECTOR_ROTATION_BENCHMARK,
        ...members.map((member) => member.symbol),
        ...members.flatMap((member) => sectorEtfFor(member.sector) ?? []),
      ]),
    ];
    const loaded = await loadAllBars(symbols, context.marketHistory ?? null);
    const benchmark = closesFrom(loaded.get(SECTOR_ROTATION_BENCHMARK));
    return {
      computedAt: clock().toISOString(),
      listId: found.list.id,
      members: [
        ...members.map((member) => {
          // Every screened member symbol was requested, so its result exists.
          const result = loaded.get(member.symbol) as BarsResult;
          const etf = sectorEtfFor(member.sector);
          return screenMember({
            bars: result.ok ? result.bars : null,
            benchmark,
            reason: result.ok ? null : result.reason,
            sector: member.sector,
            sectorCloses: etf === null ? null : closesFrom(loaded.get(etf)),
            symbol: member.symbol,
          });
        }),
        ...ordered
          .slice(PICK_LIST_SCREEN_MAX_MEMBERS)
          .map((member) => notScreenedMember(member.symbol, member.sector)),
      ],
      snapshotId: found.latest.id,
    };
  });

const listMemberKey = (listId: string, symbol: string): string =>
  `${listId} ${symbol}`;

/**
 * The buckets of the given lists, by bucket symbol. A bucket's members are its basket's members
 * (what /baskets shows), not the latest snapshot: a re-import changes the bucket only after Make
 * or Refresh bucket. Each member's sector comes from the newest snapshot of its list that has the
 * member, so a member that a re-import dropped keeps its sector ETF. The sector stored at the last
 * Make or Refresh bucket is used when it is newer (a same-date re-import deletes the snapshot it
 * replaces), or when that newest snapshot is missing or has the member without a sector; snapshots
 * before a blank one are not read. A list whose bucket basket was deleted (bucketBasketId null)
 * has no bucket.
 */
const proposalBuckets = async (
  pickLists: PickListRepository,
  lists: readonly PickListWithLatest[],
  owned: readonly BasketWithMembers[]
): Promise<ProposalBucketList[]> => {
  const basketById = new Map(owned.map((entry) => [entry.basket.id, entry]));
  const bucketed = lists.flatMap(({ bucketSectors, latest, list }) => {
    const basket =
      list.bucketBasketId === null
        ? undefined
        : basketById.get(list.bucketBasketId);
    if (list.bucketSymbol === null || basket === undefined) return [];
    return [
      {
        bucketSymbol: list.bucketSymbol,
        list,
        sectors: new Map(
          latest.members.map(({ sector, symbol }) => [
            symbol,
            { asOf: latest.asOf, sector },
          ])
        ),
        stored: bySymbol(bucketSectors),
        symbols: basket.members.map((member) => member.symbol),
      },
    ];
  });
  // Members the latest snapshot dropped: only they need the older snapshots.
  const dropped = bucketed.flatMap(({ list, sectors, symbols }) =>
    symbols
      .filter((symbol) => !sectors.has(symbol))
      .map((symbol) => ({ listId: list.id, symbol }))
  );
  const older = new Map(
    dropped.length === 0
      ? []
      : (
          await pickLists.newestMemberSectors(
            [...new Set(dropped.map((member) => member.listId))],
            [...new Set(dropped.map((member) => member.symbol))]
          )
        ).map((entry) => [listMemberKey(entry.pickListId, entry.symbol), entry])
  );
  return bucketed
    .map(({ bucketSymbol, list, sectors, stored, symbols }) => ({
      bucketSymbol,
      listId: list.id,
      listName: list.name,
      members: symbols.map((symbol) => ({
        sector: newestSector(
          sectors.get(symbol) ?? older.get(listMemberKey(list.id, symbol)),
          stored.get(symbol)
        ),
        symbol,
      })),
    }))
    .sort((a, b) => a.bucketSymbol.localeCompare(b.bucketSymbol));
};

const proposal = api.pickLists.proposal
  .use(requireOperator)
  .handler(async ({ context, errors }): Promise<PickListProposalOutput> => {
    const failures = factories(errors);
    let buckets: ProposalBucketList[];
    try {
      const pickLists = pickListsFor(context, failures);
      const baskets = basketsFor(context, failures);
      // The read-only agent viewer has no lists of its own. It reads the operator accounts'
      // buckets (owner decision 2026-11-05, card vertex-bucket-buy-proposal); the response has
      // no account data, and the viewer still cannot call any write procedure. Everyone else
      // reads their own buckets.
      const viewer =
        context.agentApiKeyPresented !== true &&
        isAgentViewerEmail(
          (await context.requireSession()).user.email,
          context.agentViewerEmails
        );
      const lists = viewer
        ? await pickLists.listByUserEmails(context.operatorEmails)
        : await pickLists.listByUser(context.principal.userId);
      const owners = viewer
        ? [...new Set(lists.map((entry) => entry.list.userId))]
        : [context.principal.userId];
      const owned = (
        await Promise.all(owners.map((owner) => baskets.listByUser(owner)))
      ).flat();
      buckets = await proposalBuckets(pickLists, lists, owned);
    } catch (error) {
      return mapError(error, failures);
    }
    const candidates = proposalCandidates(buckets);
    const proposed = candidates.slice(0, PICK_LIST_SCREEN_MAX_MEMBERS);
    const loaded = await loadAllBars(
      [
        ...new Set([
          SECTOR_ROTATION_BENCHMARK,
          ...proposed.map((candidate) => candidate.symbol),
          ...proposed.flatMap(
            (candidate) => sectorEtfFor(candidate.sector) ?? []
          ),
        ]),
      ],
      context.marketHistory ?? null
    );
    const benchmark = closesFrom(loaded.get(SECTOR_ROTATION_BENCHMARK));
    const now = clock();
    // DTE counts from the New York calendar date (US option expiries).
    const asOf = NEW_YORK_DATE.format(now);
    const rows = proposed.map((candidate) => {
      // Every proposed symbol was requested, so its result exists.
      const result = loaded.get(candidate.symbol) as BarsResult;
      const etf = sectorEtfFor(candidate.sector);
      return proposeMember({
        asOf,
        buckets: candidate.buckets,
        closes: result.ok ? result.bars.map((bar) => bar.c) : null,
        screened: screenMember({
          bars: result.ok ? result.bars : null,
          benchmark,
          reason: result.ok ? null : result.reason,
          sector: candidate.sector,
          sectorCloses: etf === null ? null : closesFrom(loaded.get(etf)),
          symbol: candidate.symbol,
        }),
      });
    });
    return {
      buckets: buckets.map((bucket) => ({
        listId: bucket.listId,
        listName: bucket.listName,
        memberCount: bucket.members.length,
        symbol: bucket.bucketSymbol,
      })),
      computedAt: now.toISOString(),
      notProposed: candidates
        .slice(PICK_LIST_SCREEN_MAX_MEMBERS)
        .map((candidate) => candidate.symbol),
      proposalOnly: true,
      rows: orderProposalRows(rows),
      rules: PROPOSAL_RULES,
      totalMaxLossPct: totalMaxLossPct(rows),
    };
  });

export const pickListsRouter = {
  import: importSnapshot,
  list: listPickLists,
  proposal,
  screen,
  syncBucket,
};
