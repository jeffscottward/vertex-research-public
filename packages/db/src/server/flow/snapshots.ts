import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  max,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  FLOW_SOURCE_VALUES,
  FLOW_SYMBOL_VALUES,
  flowBook,
  flowBookSnapshots,
  flowEvents,
  flowGex,
  flowLargeTrades,
  flowMarketPremium,
  flowMarketPremiumSessions,
  flowMinutes,
  flowNetDrift,
  flowOptionGaps,
  flowOptionPrints,
  flowSamples,
  flowTapeSecondBubbles,
} from "../../schema/index.ts";
import type { DatabaseExecutor } from "../client.ts";
import type {
  FlowMarketPremiumSort,
  FlowRepository,
  FlowSampleRecord,
} from "../flow.ts";
import {
  batches,
  createNewestSample,
  insertOnce,
  isUndefinedTableError,
  MINUTE_REPLACE_RULES,
  newestDate,
  toDate,
} from "./helpers.ts";

export const createFlowSnapshotMethods = (
  database: DatabaseExecutor
): Pick<
  FlowRepository,
  | "insertEvents"
  | "insertGex"
  | "latestSamples"
  | "marketPremiumLedger"
  | "marketPremiumRanking"
  | "netDriftPriceAtOrBefore"
  | "newestDataAt"
  | "newestMinuteAt"
  | "newestNetDriftMinute"
  | "prune"
  | "readEvents"
  | "readNetDrift"
  | "readWindow"
  | "recentSamples"
  | "recordSample"
  | "storeMarketPremium"
  | "upsertMinutes"
  | "upsertNetDrift"
> => {
  const newestSample = createNewestSample(database);
  return {
    insertEvents: (rows) =>
      insertOnce(rows, (batch) =>
        database
          .insert(flowEvents)
          .values(batch)
          .onConflictDoNothing()
          .returning({ key: flowEvents.key })
      ),
    insertGex: (rows) =>
      insertOnce(rows, (batch) =>
        database
          .insert(flowGex)
          .values(batch)
          .onConflictDoNothing()
          .returning({ at: flowGex.at })
      ),
    latestSamples: async (symbol, sources = FLOW_SOURCE_VALUES) => {
      const latest: FlowSampleRecord[] = [];
      const latestOk: FlowSampleRecord[] = [];
      for (const source of sources) {
        const last = await newestSample(symbol, source, null);
        const ok = await newestSample(symbol, source, "ok");
        if (last) latest.push(last);
        if (ok) latestOk.push(ok);
      }
      return { latest, latestOk };
    },
    marketPremiumLedger: async ({ from, to }) =>
      await database
        .select()
        .from(flowMarketPremiumSessions)
        .where(
          and(
            gte(flowMarketPremiumSessions.sessionDate, from),
            lte(flowMarketPremiumSessions.sessionDate, to)
          )
        )
        .orderBy(asc(flowMarketPremiumSessions.sessionDate)),
    marketPremiumRanking: async ({
      sessionDates,
      filterProfile,
      ticker,
      sort,
      limit,
    }) => {
      if (sessionDates.length === 0)
        return {
          rows: [],
          totals: {
            bearishPremium: 0,
            bullishPremium: 0,
            premium: 0,
            tickers: 0,
          },
        };
      const inSessions = and(
        inArray(flowMarketPremium.sessionDate, [...sessionDates]),
        eq(flowMarketPremium.filterProfile, filterProfile)
      );
      const bullish = sql`sum(${flowMarketPremium.bullishPremium})`;
      const bearish = sql`sum(${flowMarketPremium.bearishPremium})`;
      const total = sql`sum(${flowMarketPremium.premium})`;
      const order: Readonly<Record<FlowMarketPremiumSort, SQL>> = {
        net_bearish: sql`${bullish} - ${bearish} asc`,
        net_bullish: sql`${bullish} - ${bearish} desc`,
        total: sql`${total} desc`,
      };
      const ordered = database
        .select({
          bearishPremium: bearish.mapWith(Number),
          bullishPremium: bullish.mapWith(Number),
          premium: total.mapWith(Number),
          sessionsPresent: sql`count(*)`.mapWith(Number),
          ticker: flowMarketPremium.ticker,
          tradeCount: sql`sum(${flowMarketPremium.tradeCount})`.mapWith(Number),
          volume: sql`sum(${flowMarketPremium.volume})`.mapWith(Number),
        })
        .from(flowMarketPremium)
        .where(inSessions)
        .groupBy(flowMarketPremium.ticker)
        .orderBy(order[sort], asc(flowMarketPremium.ticker));
      // With a ticker filter the whole market is ordered (a few thousand tickers at most), so the
      // ticker keeps its market rank.
      const ranked = (
        ticker === null ? await ordered.limit(limit) : await ordered
      ).map((row, index) => ({ ...row, rank: index + 1 }));
      const rows =
        ticker === null
          ? ranked
          : ranked.filter((row) => row.ticker === ticker).slice(0, limit);
      const [totals] = await database
        .select({
          bearishPremium: sql`coalesce(${bearish}, 0)`.mapWith(Number),
          bullishPremium: sql`coalesce(${bullish}, 0)`.mapWith(Number),
          premium: sql`coalesce(${total}, 0)`.mapWith(Number),
          tickers: sql`count(distinct ${flowMarketPremium.ticker})`.mapWith(
            Number
          ),
        })
        .from(flowMarketPremium)
        .where(inSessions);
      return {
        rows,
        totals: totals ?? {
          bearishPremium: 0,
          bullishPremium: 0,
          premium: 0,
          tickers: 0,
        },
      };
    },
    netDriftPriceAtOrBefore: async (ticker, at) => {
      const [row] = await database
        .select({
          minute: flowNetDrift.minute,
          price: flowNetDrift.underlyingPrice,
        })
        .from(flowNetDrift)
        .where(
          and(
            eq(flowNetDrift.ticker, ticker),
            eq(flowNetDrift.part, "total"),
            lte(flowNetDrift.minute, at),
            isNotNull(flowNetDrift.underlyingPrice)
          )
        )
        .orderBy(desc(flowNetDrift.minute))
        .limit(1);
      if (row === undefined || row.price === null) return null;
      return { minute: row.minute, price: row.price };
    },
    newestDataAt: async (symbol) => {
      const [minute] = await database
        .select({ at: max(flowMinutes.minute) })
        .from(flowMinutes)
        .where(eq(flowMinutes.symbol, symbol));
      const [book] = await database
        .select({ at: max(flowBook.at) })
        .from(flowBook)
        .where(eq(flowBook.symbol, symbol));
      const [print] = await database
        .select({ at: max(flowOptionPrints.tradedAt) })
        .from(flowOptionPrints)
        .where(eq(flowOptionPrints.symbol, symbol));
      return newestDate([
        toDate(minute?.at),
        toDate(book?.at),
        toDate(print?.at),
      ]);
    },
    newestMinuteAt: async (symbol) => {
      const [row] = await database
        .select({ at: max(flowMinutes.minute) })
        .from(flowMinutes)
        .where(eq(flowMinutes.symbol, symbol));
      return toDate(row?.at);
    },
    newestNetDriftMinute: async (ticker) => {
      const [row] = await database
        .select({ minute: max(flowNetDrift.minute) })
        .from(flowNetDrift)
        .where(
          and(eq(flowNetDrift.ticker, ticker), eq(flowNetDrift.part, "total"))
        );
      return toDate(row?.minute);
    },
    prune: async (cutoffs) => {
      const removed = [
        await database
          .delete(flowSamples)
          .where(lt(flowSamples.at, cutoffs.flow_samples))
          .returning({ at: flowSamples.at }),
        await database
          .delete(flowMinutes)
          .where(lt(flowMinutes.minute, cutoffs.flow_minutes))
          .returning({ at: flowMinutes.minute }),
        await database
          .delete(flowBook)
          .where(lt(flowBook.at, cutoffs.flow_book))
          .returning({ at: flowBook.at }),
        await database
          .delete(flowOptionPrints)
          .where(lt(flowOptionPrints.tradedAt, cutoffs.flow_option_prints))
          .returning({ at: flowOptionPrints.tradedAt }),
        await database
          .delete(flowEvents)
          .where(lt(flowEvents.at, cutoffs.flow_events))
          .returning({ at: flowEvents.at }),
        await database
          .delete(flowGex)
          .where(lt(flowGex.at, cutoffs.flow_gex))
          .returning({ at: flowGex.at }),
        // A gap whose newest part is older than the cutoff would only fetch rows prune removes.
        await database
          .delete(flowOptionGaps)
          .where(lt(flowOptionGaps.endTime, cutoffs.flow_option_gaps))
          .returning({ at: flowOptionGaps.endTime }),
        await database
          .delete(flowNetDrift)
          .where(lt(flowNetDrift.minute, cutoffs.flow_net_drift))
          .returning({ at: flowNetDrift.minute }),
        await database
          .delete(flowLargeTrades)
          .where(lt(flowLargeTrades.second, cutoffs.flow_large_trades))
          .returning({ at: flowLargeTrades.second }),
        await database
          .delete(flowBookSnapshots)
          .where(lt(flowBookSnapshots.capturedAt, cutoffs.flow_book_snapshots))
          .returning({ at: flowBookSnapshots.capturedAt }),
        await (async () => {
          try {
            return await database
              .delete(flowTapeSecondBubbles)
              .where(
                lt(
                  flowTapeSecondBubbles.minute,
                  cutoffs.flow_tape_second_bubbles
                )
              )
              .returning({ at: flowTapeSecondBubbles.minute });
          } catch (error) {
            if (isUndefinedTableError(error)) return [];
            throw error;
          }
        })(),
      ];
      return removed.reduce((total, rows) => total + rows.length, 0);
    },
    readEvents: async ({ from, kinds, limit, symbol, to }) =>
      await database
        .select()
        .from(flowEvents)
        .where(
          and(
            eq(flowEvents.symbol, symbol),
            gte(flowEvents.at, from),
            lte(flowEvents.at, to),
            kinds !== undefined && kinds.length > 0
              ? inArray(flowEvents.kind, [...kinds])
              : undefined
          )
        )
        .orderBy(desc(flowEvents.at), asc(flowEvents.key))
        .limit(limit),
    readNetDrift: ({ tickers, from, to }) =>
      database
        .select()
        .from(flowNetDrift)
        .where(
          and(
            inArray(flowNetDrift.ticker, [...tickers]),
            gte(flowNetDrift.minute, from),
            lt(flowNetDrift.minute, to)
          )
        )
        .orderBy(asc(flowNetDrift.minute)),
    readWindow: async ({ symbol, from, to, gexAt }) => {
      const minutes = await database
        .select()
        .from(flowMinutes)
        .where(
          and(
            eq(flowMinutes.symbol, symbol),
            gte(flowMinutes.minute, from),
            lte(flowMinutes.minute, to)
          )
        )
        .orderBy(asc(flowMinutes.minute));
      const books = await database
        .select()
        .from(flowBook)
        .where(
          and(
            eq(flowBook.symbol, symbol),
            gte(flowBook.at, from),
            lte(flowBook.at, to)
          )
        )
        .orderBy(asc(flowBook.at));
      const prints = await database
        .select()
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, symbol),
            gte(flowOptionPrints.tradedAt, from),
            lte(flowOptionPrints.tradedAt, to)
          )
        )
        .orderBy(asc(flowOptionPrints.tradedAt));
      const events = await database
        .select()
        .from(flowEvents)
        .where(
          and(
            eq(flowEvents.symbol, symbol),
            gte(flowEvents.at, from),
            lte(flowEvents.at, to)
          )
        )
        .orderBy(desc(flowEvents.at));
      const [gex] = await database
        .select()
        .from(flowGex)
        .where(and(eq(flowGex.symbol, symbol), lte(flowGex.at, gexAt ?? to)))
        .orderBy(desc(flowGex.at))
        .limit(1);
      return { books, events, gex: gex ?? null, minutes, prints };
    },
    recentSamples: async (limitPerSource) => {
      const bounded = Math.min(Math.max(Math.trunc(limitPerSource), 1), 20);
      const pairs = FLOW_SYMBOL_VALUES.flatMap((symbol) =>
        FLOW_SOURCE_VALUES.map((source) => ({ source, symbol }))
      );
      // One row for each (symbol, source) pair, with its place in the symbol then source order.
      const pairList = sql`(values ${sql.join(
        pairs.map(
          (pair, index) =>
            sql`(${index}::int, ${pair.symbol}::text, ${pair.source}::text)`
        ),
        sql`, `
      )}) as "pair"("ord", "symbol", "source")`;
      // The newest rows of one pair: a read of the primary key (symbol, source, at).
      const recent = database
        .select()
        .from(flowSamples)
        .where(
          and(
            sql`${flowSamples.symbol} = "pair"."symbol"`,
            sql`${flowSamples.source} = "pair"."source"`
          )
        )
        .orderBy(desc(flowSamples.at))
        .limit(bounded)
        .as("recent");
      return await database
        .select({
          at: recent.at,
          items: recent.items,
          message: recent.message,
          source: recent.source,
          status: recent.status,
          symbol: recent.symbol,
        })
        .from(pairList)
        .crossJoinLateral(recent)
        .orderBy(sql`"pair"."ord"`, desc(recent.at));
    },
    recordSample: async (sample) => {
      await database
        .insert(flowSamples)
        .values(sample)
        .onConflictDoUpdate({
          set: {
            items: sql`excluded.items`,
            message: sql`excluded.message`,
            status: sql`excluded.status`,
          },
          target: [flowSamples.symbol, flowSamples.source, flowSamples.at],
        });
    },
    storeMarketPremium: async ({ rows, session }) =>
      await database.transaction(async (tx) => {
        let written = 0;
        for (const batch of batches(rows))
          written += (
            await tx
              .insert(flowMarketPremium)
              .values(batch)
              .onConflictDoUpdate({
                set: {
                  bearishPremium: sql`excluded.bearish_premium`,
                  bullishPremium: sql`excluded.bullish_premium`,
                  capturedAt: sql`excluded.captured_at`,
                  filterProfile: sql`excluded.filter_profile`,
                  premium: sql`excluded.premium`,
                  tradeCount: sql`excluded.trade_count`,
                  volume: sql`excluded.volume`,
                },
                target: [
                  flowMarketPremium.sessionDate,
                  flowMarketPremium.ticker,
                ],
              })
              .returning({ ticker: flowMarketPremium.ticker })
          ).length;
        // The newest answer replaces the session's whole row set: a ticker that is no longer in it
        // (a corrected or cancelled trade) keeps an older capture time and is removed.
        const [first] = rows;
        if (first !== undefined)
          await tx
            .delete(flowMarketPremium)
            .where(
              and(
                eq(flowMarketPremium.sessionDate, first.sessionDate),
                lt(flowMarketPremium.capturedAt, first.capturedAt)
              )
            );
        await tx
          .insert(flowMarketPremiumSessions)
          .values(session)
          .onConflictDoUpdate({
            set: {
              attempts: sql`excluded.attempts`,
              capturedAt: sql`excluded.captured_at`,
              lastAttemptAt: sql`excluded.last_attempt_at`,
              lastMessage: sql`excluded.last_message`,
              status: sql`excluded.status`,
              tickers: sql`excluded.tickers`,
            },
            target: flowMarketPremiumSessions.sessionDate,
          });
        return written;
      }),
    upsertMinutes: async (rows, replace = "coverage") => {
      let written = 0;
      for (const batch of batches(rows)) {
        const stored = await database
          .insert(flowMinutes)
          .values(batch)
          .onConflictDoUpdate({
            set: {
              absorption: sql`excluded.absorption`,
              buyVolume: sql`excluded.buy_volume`,
              close: sql`excluded.close`,
              coveredSeconds: sql`excluded.covered_seconds`,
              delta: sql`excluded.delta`,
              high: sql`excluded.high`,
              largePrints: sql`excluded.large_prints`,
              largePrintVolume: sql`excluded.large_print_volume`,
              low: sql`excluded.low`,
              offExchangeVolume: sql`excluded.off_exchange_volume`,
              open: sql`excluded.open`,
              sellVolume: sql`excluded.sell_volume`,
              stackedBuy: sql`excluded.stacked_buy`,
              stackedSell: sql`excluded.stacked_sell`,
              trades: sql`excluded.trades`,
              volume: sql`excluded.volume`,
              vwap: sql`excluded.vwap`,
            },
            setWhere: MINUTE_REPLACE_RULES[replace],
            target: [flowMinutes.symbol, flowMinutes.minute],
          })
          .returning({ minute: flowMinutes.minute });
        written += stored.length;
      }
      return written;
    },
    upsertNetDrift: async (rows) => {
      let written = 0;
      for (const batch of batches(rows)) {
        const stored = await database
          .insert(flowNetDrift)
          .values(batch)
          .onConflictDoUpdate({
            set: {
              filterProfile: sql`excluded.filter_profile`,
              netCallPremium: sql`excluded.net_call_premium`,
              netCallVolume: sql`excluded.net_call_volume`,
              netPutPremium: sql`excluded.net_put_premium`,
              netPutVolume: sql`excluded.net_put_volume`,
              underlyingPrice: sql`excluded.underlying_price`,
            },
            setWhere: sql`${flowNetDrift.netCallPremium} is distinct from excluded.net_call_premium or ${flowNetDrift.netPutPremium} is distinct from excluded.net_put_premium or ${flowNetDrift.netCallVolume} is distinct from excluded.net_call_volume or ${flowNetDrift.netPutVolume} is distinct from excluded.net_put_volume or ${flowNetDrift.underlyingPrice} is distinct from excluded.underlying_price or ${flowNetDrift.filterProfile} is distinct from excluded.filter_profile`,
            target: [
              flowNetDrift.ticker,
              flowNetDrift.part,
              flowNetDrift.minute,
            ],
          })
          .returning({ minute: flowNetDrift.minute });
        written += stored.length;
      }
      return written;
    },
  };
};
