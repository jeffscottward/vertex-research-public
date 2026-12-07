import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";
import {
  flowBook,
  flowBookSnapshots,
  flowEvents,
  flowLargeTrades,
  flowMinutes,
  flowTapeAudits,
  flowTapeGaps,
  flowTapeSecondBubbles,
  flowTapeSeconds,
} from "../../schema/index.ts";
import type { DatabaseExecutor } from "../client.ts";
import type { FlowRepository } from "../flow.ts";
import { batches, insertOnce, isUndefinedTableError } from "./helpers.ts";

export const createFlowTapeAndBookMethods = (
  database: DatabaseExecutor
): Pick<
  FlowRepository,
  | "addTapeGap"
  | "deleteTapeGap"
  | "insertBooks"
  | "insertTapeAudit"
  | "insertTickSample"
  | "moveTapeGapStart"
  | "readBookSnapshots"
  | "readLargeTrades"
  | "readMinuteStarts"
  | "readMinutes"
  | "readTapeAudits"
  | "readTapeSeconds"
  | "readTapeSecondBubbles"
  | "tapeGaps"
  | "upsertBookSnapshots"
  | "upsertTapeSeconds"
  | "upsertTapeSecondBubbles"
> => {
  return {
    addTapeGap: async (gap) => {
      await database
        .insert(flowTapeGaps)
        .values(gap)
        .onConflictDoUpdate({
          set: {
            endTime: sql`greatest(${flowTapeGaps.endTime}, excluded.end_time)`,
          },
          target: [flowTapeGaps.symbol, flowTapeGaps.startTime],
        });
    },
    deleteTapeGap: async (symbol, startTime) => {
      await database
        .delete(flowTapeGaps)
        .where(
          and(
            eq(flowTapeGaps.symbol, symbol),
            eq(flowTapeGaps.startTime, startTime)
          )
        );
    },
    insertBooks: (rows) =>
      insertOnce(rows, (batch) =>
        database
          .insert(flowBook)
          .values(batch)
          .onConflictDoNothing()
          .returning({ at: flowBook.at })
      ),
    insertTapeAudit: async (row) =>
      (
        await database
          .insert(flowTapeAudits)
          .values(row)
          .onConflictDoNothing()
          .returning({ at: flowTapeAudits.fromSecond })
      ).length,
    insertTickSample: async ({ events, trades }) => {
      if (events.length === 0 && trades.length === 0)
        return { events: 0, trades: 0 };
      return await database.transaction(async (tx) => {
        let newTrades = 0;
        for (const batch of batches(trades))
          newTrades += (
            await tx
              .insert(flowLargeTrades)
              .values(batch)
              .onConflictDoNothing()
              .returning({ seq: flowLargeTrades.seq })
          ).length;
        let newEvents = 0;
        for (const batch of batches(events))
          newEvents += (
            await tx
              .insert(flowEvents)
              .values(batch)
              .onConflictDoNothing()
              .returning({ key: flowEvents.key })
          ).length;
        return { events: newEvents, trades: newTrades };
      });
    },
    moveTapeGapStart: async (symbol, startTime, nextStart) => {
      // Delete and insert in one transaction: a stored gap that already starts at nextStart (a cut
      // range stored again after a lost sample) merges with the moved one and keeps the later end,
      // instead of a key conflict that would stop the catch-up.
      await database.transaction(async (tx) => {
        const [row] = await tx
          .delete(flowTapeGaps)
          .where(
            and(
              eq(flowTapeGaps.symbol, symbol),
              eq(flowTapeGaps.startTime, startTime)
            )
          )
          .returning();
        if (row === undefined) return;
        await tx
          .insert(flowTapeGaps)
          .values({ ...row, startTime: nextStart })
          .onConflictDoUpdate({
            set: {
              endTime: sql`greatest(${flowTapeGaps.endTime}, excluded.end_time)`,
            },
            target: [flowTapeGaps.symbol, flowTapeGaps.startTime],
          });
      });
    },
    readBookSnapshots: async ({ symbol, from, to, limit }) => {
      const rows = await database
        .select()
        .from(flowBookSnapshots)
        .where(
          and(
            eq(flowBookSnapshots.symbol, symbol),
            gte(flowBookSnapshots.capturedAt, from),
            lt(flowBookSnapshots.capturedAt, to)
          )
        )
        .orderBy(desc(flowBookSnapshots.capturedAt))
        .limit(limit);
      return rows.reverse();
    },
    readLargeTrades: ({ symbol, from, to }) =>
      database
        .select()
        .from(flowLargeTrades)
        .where(
          and(
            eq(flowLargeTrades.symbol, symbol),
            gte(flowLargeTrades.second, from),
            lt(flowLargeTrades.second, to)
          )
        )
        .orderBy(asc(flowLargeTrades.second), asc(flowLargeTrades.seq)),
    readMinuteStarts: async ({ symbol, from, to }) => {
      const rows = await database
        .select({ minute: flowMinutes.minute })
        .from(flowMinutes)
        .where(
          and(
            eq(flowMinutes.symbol, symbol),
            gte(flowMinutes.minute, from),
            lt(flowMinutes.minute, to)
          )
        )
        .orderBy(asc(flowMinutes.minute));
      return rows.map((row) => row.minute);
    },
    readMinutes: ({ symbol, from, to }) =>
      database
        .select()
        .from(flowMinutes)
        .where(
          and(
            eq(flowMinutes.symbol, symbol),
            gte(flowMinutes.minute, from),
            lt(flowMinutes.minute, to)
          )
        )
        .orderBy(asc(flowMinutes.minute)),
    readTapeAudits: ({ symbol, from, to }) =>
      database
        .select()
        .from(flowTapeAudits)
        .where(
          and(
            eq(flowTapeAudits.symbol, symbol),
            gte(flowTapeAudits.fromSecond, from),
            lt(flowTapeAudits.fromSecond, to)
          )
        )
        .orderBy(asc(flowTapeAudits.fromSecond)),
    readTapeSecondBubbles: async ({ symbol, from, to }) => {
      try {
        return await database
          .select({
            buyContracts: flowTapeSecondBubbles.buyContracts,
            contract: flowTapeSecondBubbles.contract,
            covered: flowTapeSecondBubbles.covered,
            minute: flowTapeSecondBubbles.minute,
            sellContracts: flowTapeSecondBubbles.sellContracts,
            symbol: flowTapeSecondBubbles.symbol,
            totalTrades: flowTapeSecondBubbles.totalTrades,
            trades: flowTapeSecondBubbles.trades,
            unknownContracts: flowTapeSecondBubbles.unknownContracts,
            vwapPrices: flowTapeSecondBubbles.vwapPrices,
          })
          .from(flowTapeSecondBubbles)
          .where(
            and(
              eq(flowTapeSecondBubbles.symbol, symbol),
              gte(flowTapeSecondBubbles.minute, from),
              lt(flowTapeSecondBubbles.minute, to)
            )
          )
          .orderBy(asc(flowTapeSecondBubbles.minute));
      } catch (error) {
        if (isUndefinedTableError(error)) return [];
        throw error;
      }
    },
    readTapeSeconds: ({ symbol, from, to }) =>
      database
        .select({
          contract: flowTapeSeconds.contract,
          contracts: flowTapeSeconds.contracts,
          covered: flowTapeSeconds.covered,
          minute: flowTapeSeconds.minute,
          symbol: flowTapeSeconds.symbol,
          totalTrades: flowTapeSeconds.totalTrades,
          trades: flowTapeSeconds.trades,
        })
        .from(flowTapeSeconds)
        .where(
          and(
            eq(flowTapeSeconds.symbol, symbol),
            gte(flowTapeSeconds.minute, from),
            lt(flowTapeSeconds.minute, to)
          )
        )
        .orderBy(asc(flowTapeSeconds.minute)),
    tapeGaps: (symbol) =>
      database
        .select()
        .from(flowTapeGaps)
        .where(eq(flowTapeGaps.symbol, symbol))
        .orderBy(asc(flowTapeGaps.startTime)),
    upsertBookSnapshots: async (rows) => {
      let written = 0;
      for (const batch of batches(rows)) {
        const stored = await database
          .insert(flowBookSnapshots)
          .values(batch)
          .onConflictDoUpdate({
            set: {
              askPrices: sql`excluded.ask_prices`,
              askSizes: sql`excluded.ask_sizes`,
              bestAsk: sql`excluded.best_ask`,
              bestBid: sql`excluded.best_bid`,
              bidPrices: sql`excluded.bid_prices`,
              bidSizes: sql`excluded.bid_sizes`,
              capture: sql`excluded.capture`,
              contract: sql`excluded.contract`,
              minTick: sql`excluded.min_tick`,
            },
            setWhere: sql`excluded.capture = 'streamed' or ${flowBookSnapshots.capture} = 'sampled'`,
            target: [flowBookSnapshots.symbol, flowBookSnapshots.capturedAt],
          })
          .returning({ capturedAt: flowBookSnapshots.capturedAt });
        written += stored.length;
      }
      return written;
    },
    upsertTapeSecondBubbles: async (rows) => {
      let written = 0;
      for (const batch of batches(rows)) {
        const stored = await database
          .insert(flowTapeSecondBubbles)
          .values(batch)
          .onConflictDoUpdate({
            set: {
              buyContracts: sql`excluded.buy_contracts`,
              contract: sql`excluded.contract`,
              covered: sql`excluded.covered`,
              sellContracts: sql`excluded.sell_contracts`,
              totalTrades: sql`excluded.total_trades`,
              trades: sql`excluded.trades`,
              unknownContracts: sql`excluded.unknown_contracts`,
              vwapPrices: sql`excluded.vwap_prices`,
            },
            setWhere: sql`excluded.total_trades >= ${flowTapeSecondBubbles.totalTrades}`,
            target: [
              flowTapeSecondBubbles.symbol,
              flowTapeSecondBubbles.minute,
            ],
          })
          .returning({ minute: flowTapeSecondBubbles.minute });
        written += stored.length;
      }
      return written;
    },
    upsertTapeSeconds: async (rows) => {
      let written = 0;
      for (const batch of batches(rows)) {
        const stored = await database
          .insert(flowTapeSeconds)
          .values(batch)
          .onConflictDoUpdate({
            set: {
              contract: sql`excluded.contract`,
              contracts: sql`excluded.contracts`,
              covered: sql`excluded.covered`,
              totalTrades: sql`excluded.total_trades`,
              trades: sql`excluded.trades`,
            },
            setWhere: sql`excluded.total_trades >= ${flowTapeSeconds.totalTrades}`,
            target: [flowTapeSeconds.symbol, flowTapeSeconds.minute],
          })
          .returning({ minute: flowTapeSeconds.minute });
        written += stored.length;
      }
      return written;
    },
  };
};
