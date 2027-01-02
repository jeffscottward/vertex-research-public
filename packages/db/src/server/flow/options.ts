import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  max,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  type FlowOptionTickerValue,
  flowOptionGaps,
  flowOptionPrints,
} from "../../schema/index.ts";
import type { DatabaseExecutor } from "../client.ts";
import type { FlowOptionTapeSummaryRecord, FlowRepository } from "../flow.ts";
import { InvalidRepositoryInputError } from "../repository-errors.ts";
import {
  insertOnce,
  strikeSlotExpression,
  toDate,
  toGroupedDate,
} from "./helpers.ts";

const NY_PRINT_DAY = sql<string>`to_char(${flowOptionPrints.tradedAt} at time zone 'America/New_York', 'YYYY-MM-DD')`;
// Open interest 0 means "not reported" (card vertex-flow-print-flags-oi-zero).
const REPORTED_OPEN_INTEREST = sql<
  number | string | null
>`max(${flowOptionPrints.openInterest}) filter (where ${flowOptionPrints.openInterest} > 0)`;
const IS_SWEEP = sql`(${flowOptionPrints.consolidation} = 'sweep' or ${flowOptionPrints.goldenSweep})`;

export const createFlowOptionMethods = (
  database: DatabaseExecutor
): Pick<
  FlowRepository,
  | "addOptionGap"
  | "deleteOptionGap"
  | "insertOptionPrints"
  | "moveOptionGapEnd"
  | "newestOptionPrintAt"
  | "optionGaps"
  | "readHedgingPrints"
  | "readLargeOptionPrints"
  | "readOptionDayOpenInterest"
  | "readOptionPrintDays"
  | "readOptionPrintMinutes"
  | "readOptionPrintSlotPrices"
  | "readOptionPrintStrikeBuckets"
  | "readOptionStrikeTotals"
  | "readOptionTape"
  | "readUnusualOptionActivity"
  | "readWhaleCandidates"
> => {
  return {
    addOptionGap: async (gap) => {
      await database
        .insert(flowOptionGaps)
        .values(gap)
        .onConflictDoUpdate({
          set: {
            endTime: sql`greatest(${flowOptionGaps.endTime}, excluded.end_time)`,
          },
          target: [flowOptionGaps.symbol, flowOptionGaps.startTime],
        });
    },
    deleteOptionGap: async (symbol, startTime) => {
      await database
        .delete(flowOptionGaps)
        .where(
          and(
            eq(flowOptionGaps.symbol, symbol),
            eq(flowOptionGaps.startTime, startTime)
          )
        );
    },
    insertOptionPrints: (rows) =>
      insertOnce(rows, (batch) =>
        database
          .insert(flowOptionPrints)
          .values(batch)
          .onConflictDoNothing()
          .returning({ id: flowOptionPrints.id })
      ),
    moveOptionGapEnd: async (symbol, startTime, endTime) => {
      await database
        .update(flowOptionGaps)
        .set({ endTime })
        .where(
          and(
            eq(flowOptionGaps.symbol, symbol),
            eq(flowOptionGaps.startTime, startTime)
          )
        );
    },
    newestOptionPrintAt: async (symbol) => {
      const [row] = await database
        .select({ at: max(flowOptionPrints.tradedAt) })
        .from(flowOptionPrints)
        .where(eq(flowOptionPrints.symbol, symbol));
      return toDate(row?.at);
    },
    optionGaps: (symbol) =>
      database
        .select()
        .from(flowOptionGaps)
        .where(eq(flowOptionGaps.symbol, symbol))
        .orderBy(desc(flowOptionGaps.endTime), desc(flowOptionGaps.startTime)),
    readHedgingPrints: ({ symbol, from, to, limit }) =>
      database
        .select({
          dte: flowOptionPrints.dte,
          id: flowOptionPrints.id,
          iv: flowOptionPrints.iv,
          right: flowOptionPrints.right,
          side: flowOptionPrints.side,
          size: flowOptionPrints.size,
          strike: flowOptionPrints.strike,
          tradedAt: flowOptionPrints.tradedAt,
          underlyingPrice: flowOptionPrints.underlyingPrice,
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, symbol),
            gte(flowOptionPrints.tradedAt, from),
            lt(flowOptionPrints.tradedAt, to)
          )
        )
        .orderBy(asc(flowOptionPrints.tradedAt), asc(flowOptionPrints.id))
        .limit(limit),
    readLargeOptionPrints: ({ symbol, from, to, minPremiumUsd, limit }) =>
      database
        .select()
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, symbol),
            gte(flowOptionPrints.tradedAt, from),
            lt(flowOptionPrints.tradedAt, to),
            gte(flowOptionPrints.premium, minPremiumUsd)
          )
        )
        .orderBy(
          desc(flowOptionPrints.premium),
          desc(flowOptionPrints.tradedAt),
          desc(flowOptionPrints.id)
        )
        .limit(limit),
    readOptionDayOpenInterest: async (query) => {
      if (query.expiries.length === 0 || query.strikes.length === 0) return [];
      const rows = await database
        .select({
          day: NY_PRINT_DAY,
          expiry: flowOptionPrints.expiry,
          openInterest: REPORTED_OPEN_INTEREST,
          right: flowOptionPrints.right,
          strike: flowOptionPrints.strike,
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, query.symbol),
            gte(flowOptionPrints.tradedAt, query.from),
            lt(flowOptionPrints.tradedAt, query.to),
            inArray(flowOptionPrints.expiry, [...query.expiries]),
            inArray(flowOptionPrints.strike, [...query.strikes]),
            gt(flowOptionPrints.openInterest, 0)
          )
        )
        .groupBy(
          NY_PRINT_DAY,
          flowOptionPrints.expiry,
          flowOptionPrints.strike,
          flowOptionPrints.right
        );
      return rows.map((row) => ({
        ...row,
        openInterest: Number(row.openInterest),
      }));
    },
    readOptionPrintDays: async ({ symbol, from, to, limit }) => {
      const nyTimestamp = sql`(${flowOptionPrints.tradedAt} at time zone 'America/New_York')`;
      const sessionDay = sql<string>`to_char(${nyTimestamp}, 'YYYY-MM-DD')`;
      const rows = await database
        .select({
          callPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.right} = 'call'), 0)`.mapWith(
              Number
            ),
          callPrints:
            sql`count(*) filter (where ${flowOptionPrints.right} = 'call')`.mapWith(
              Number
            ),
          callVolume:
            sql`coalesce(sum(${flowOptionPrints.size}) filter (where ${flowOptionPrints.right} = 'call'), 0)`.mapWith(
              Number
            ),
          lastPrice: sql<
            number | string | null
          >`(array_agg(${flowOptionPrints.underlyingPrice} order by ${flowOptionPrints.tradedAt} desc, ${flowOptionPrints.id} desc) filter (where ${flowOptionPrints.underlyingPrice} > 0))[1]`,
          putPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.right} = 'put'), 0)`.mapWith(
              Number
            ),
          putPrints:
            sql`count(*) filter (where ${flowOptionPrints.right} = 'put')`.mapWith(
              Number
            ),
          putVolume:
            sql`coalesce(sum(${flowOptionPrints.size}) filter (where ${flowOptionPrints.right} = 'put'), 0)`.mapWith(
              Number
            ),
          session: sessionDay,
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, symbol),
            gte(flowOptionPrints.tradedAt, from),
            lt(flowOptionPrints.tradedAt, to),
            sql`extract(isodow from ${nyTimestamp}) <= 5`,
            sql`${nyTimestamp}::time >= time '09:30:00'`,
            sql`${nyTimestamp}::time < time '16:15:00'`
          )
        )
        .groupBy(sessionDay)
        .orderBy(desc(sessionDay))
        .limit(limit);
      return rows
        .map((row) => ({
          callPremium: Number(row.callPremium),
          callPrints: Number(row.callPrints),
          callVolume: Number(row.callVolume),
          lastPrice: row.lastPrice === null ? null : Number(row.lastPrice),
          putPremium: Number(row.putPremium),
          putPrints: Number(row.putPrints),
          putVolume: Number(row.putVolume),
          session: String(row.session),
        }))
        .reverse();
    },
    readOptionPrintMinutes: async ({ symbol, from, to }) => {
      const bucket = sql<
        Date | string
      >`date_trunc('minute', ${flowOptionPrints.tradedAt})`;
      const rows = await database
        .select({
          callPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.right} = 'call'), 0)`.mapWith(
              Number
            ),
          callPrints:
            sql`count(*) filter (where ${flowOptionPrints.right} = 'call')`.mapWith(
              Number
            ),
          callVolume:
            sql`coalesce(sum(${flowOptionPrints.size}) filter (where ${flowOptionPrints.right} = 'call'), 0)`.mapWith(
              Number
            ),
          lastPrice: sql<
            number | string | null
          >`(array_agg(${flowOptionPrints.underlyingPrice} order by ${flowOptionPrints.tradedAt} desc, ${flowOptionPrints.id} desc) filter (where ${flowOptionPrints.underlyingPrice} > 0))[1]`,
          lastTradedAt: sql<Date | string>`max(${flowOptionPrints.tradedAt})`,
          minute: bucket,
          putPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.right} = 'put'), 0)`.mapWith(
              Number
            ),
          putPrints:
            sql`count(*) filter (where ${flowOptionPrints.right} = 'put')`.mapWith(
              Number
            ),
          putVolume:
            sql`coalesce(sum(${flowOptionPrints.size}) filter (where ${flowOptionPrints.right} = 'put'), 0)`.mapWith(
              Number
            ),
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, symbol),
            gte(flowOptionPrints.tradedAt, from),
            lt(flowOptionPrints.tradedAt, to)
          )
        )
        .groupBy(bucket)
        .orderBy(asc(bucket));
      return rows.map((row) => ({
        callPremium: Number(row.callPremium),
        callPrints: Number(row.callPrints),
        callVolume: Number(row.callVolume),
        lastPrice: row.lastPrice === null ? null : Number(row.lastPrice),
        lastTradedAt: toGroupedDate(row.lastTradedAt),
        minute: toGroupedDate(row.minute),
        putPremium: Number(row.putPremium),
        putPrints: Number(row.putPrints),
        putVolume: Number(row.putVolume),
      }));
    },
    readOptionPrintSlotPrices: async (query) => {
      const slotIndex = strikeSlotExpression(query);
      const rows = await database
        .selectDistinctOn([slotIndex], {
          price: flowOptionPrints.underlyingPrice,
          pricedAt: flowOptionPrints.tradedAt,
          slotIndex,
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, query.symbol),
            gte(flowOptionPrints.tradedAt, query.from),
            lt(flowOptionPrints.tradedAt, query.to),
            isNotNull(flowOptionPrints.underlyingPrice),
            sql`${flowOptionPrints.underlyingPrice} > 0 and ${flowOptionPrints.underlyingPrice} < 'Infinity'::double precision and ${flowOptionPrints.underlyingPrice} <> 'NaN'::double precision`
          )
        )
        .orderBy(
          asc(slotIndex),
          desc(flowOptionPrints.tradedAt),
          desc(flowOptionPrints.id)
        );
      return rows.map((row) => ({
        price: Number(row.price),
        pricedAt: toGroupedDate(row.pricedAt),
        slotIndex: Number(row.slotIndex),
      }));
    },
    readOptionPrintStrikeBuckets: async (query) => {
      const slotIndex = strikeSlotExpression(query);
      const rows = await database
        .select({
          lastTradedAt: sql<Date | string>`max(${flowOptionPrints.tradedAt})`,
          premium: sql`coalesce(sum(${flowOptionPrints.premium}), 0)`.mapWith(
            Number
          ),
          prints: sql`count(*)`.mapWith(Number),
          right: flowOptionPrints.right,
          side: flowOptionPrints.side,
          slotIndex,
          strike: flowOptionPrints.strike,
          volume: sql`coalesce(sum(${flowOptionPrints.size}), 0)`.mapWith(
            Number
          ),
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, query.symbol),
            gte(flowOptionPrints.tradedAt, query.from),
            lt(flowOptionPrints.tradedAt, query.to)
          )
        )
        .groupBy(
          flowOptionPrints.strike,
          slotIndex,
          flowOptionPrints.right,
          flowOptionPrints.side
        )
        .orderBy(
          desc(flowOptionPrints.strike),
          asc(slotIndex),
          asc(flowOptionPrints.right),
          asc(flowOptionPrints.side)
        );
      return rows.map((row) => ({
        lastTradedAt: toGroupedDate(row.lastTradedAt),
        premium: Number(row.premium),
        prints: Number(row.prints),
        right: row.right,
        side: row.side,
        slotIndex: Number(row.slotIndex),
        strike: Number(row.strike),
        volume: Number(row.volume),
      }));
    },
    readOptionStrikeTotals: ({ symbol, from, to, minExpiry }) =>
      database
        .select({
          contracts: sql`sum(${flowOptionPrints.size})`.mapWith(Number),
          newestAt: sql`max(${flowOptionPrints.tradedAt})`.mapWith(
            flowOptionPrints.tradedAt
          ),
          oldestAt: sql`min(${flowOptionPrints.tradedAt})`.mapWith(
            flowOptionPrints.tradedAt
          ),
          premium: sql`sum(${flowOptionPrints.premium})`.mapWith(Number),
          right: flowOptionPrints.right,
          sentiment: flowOptionPrints.sentiment,
          strike: flowOptionPrints.strike,
          trades: sql`count(*)`.mapWith(Number),
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, symbol),
            gte(flowOptionPrints.tradedAt, from),
            lt(flowOptionPrints.tradedAt, to),
            gte(flowOptionPrints.expiry, minExpiry),
            gt(flowOptionPrints.strike, 0)
          )
        )
        .groupBy(
          flowOptionPrints.strike,
          flowOptionPrints.right,
          flowOptionPrints.sentiment
        )
        .orderBy(
          asc(flowOptionPrints.strike),
          asc(flowOptionPrints.right),
          asc(flowOptionPrints.sentiment)
        ),
    readOptionTape: async ({ symbol, from, to, limit }) => {
      if (!Number.isInteger(limit) || limit < 1)
        throw new InvalidRepositoryInputError(
          "readOptionTape limit must be a positive integer."
        );
      const range = and(
        eq(flowOptionPrints.symbol, symbol),
        gte(flowOptionPrints.tradedAt, from),
        lte(flowOptionPrints.tradedAt, to)
      );
      const [[totals], prints] = await Promise.all([
        database
          .select({
            bearishPremium:
              sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.sentiment} = 'bearish'), 0)`.mapWith(
                Number
              ),
            blocks:
              sql`count(*) filter (where ${flowOptionPrints.consolidation} = 'block')`.mapWith(
                Number
              ),
            bullishPremium:
              sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.sentiment} = 'bullish'), 0)`.mapWith(
                Number
              ),
            callPremium:
              sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.right} = 'call'), 0)`.mapWith(
                Number
              ),
            goldenSweeps:
              sql`count(*) filter (where ${flowOptionPrints.goldenSweep} = true)`.mapWith(
                Number
              ),
            putPremium:
              sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.right} = 'put'), 0)`.mapWith(
                Number
              ),
            sweeps:
              sql`count(*) filter (where ${flowOptionPrints.consolidation} = 'sweep')`.mapWith(
                Number
              ),
            trades: sql`count(*)`.mapWith(Number),
            unusualCount:
              sql`count(*) filter (where ${flowOptionPrints.unusual} = true)`.mapWith(
                Number
              ),
          })
          .from(flowOptionPrints)
          .where(range),
        database
          .select()
          .from(flowOptionPrints)
          .where(range)
          .orderBy(desc(flowOptionPrints.tradedAt), desc(flowOptionPrints.id))
          .limit(limit),
      ]);
      const summary: FlowOptionTapeSummaryRecord = totals ?? {
        bearishPremium: 0,
        blocks: 0,
        bullishPremium: 0,
        callPremium: 0,
        goldenSweeps: 0,
        putPremium: 0,
        sweeps: 0,
        trades: 0,
        unusualCount: 0,
      };
      return { prints, summary };
    },
    readUnusualOptionActivity: async ({ hours, limit, ticker }) => {
      if (!Number.isInteger(hours) || hours < 1)
        throw new InvalidRepositoryInputError(
          "readUnusualOptionActivity hours must be a positive integer."
        );
      if (!Number.isInteger(limit) || limit < 1)
        throw new InvalidRepositoryInputError(
          "readUnusualOptionActivity limit must be a positive integer."
        );
      const tickerFilter =
        ticker === undefined || ticker === null
          ? undefined
          : eq(flowOptionPrints.ticker, ticker as FlowOptionTickerValue);
      const [latest] = await database
        .select({ newest: max(flowOptionPrints.tradedAt) })
        .from(flowOptionPrints)
        .where(tickerFilter);
      const windowEnd = toDate(latest?.newest);
      if (windowEnd === null)
        return { rows: [], windowEnd: null, windowStart: null };
      const windowStart = new Date(windowEnd.getTime() - hours * 3_600_000);
      const totalPremium = sql<number>`coalesce(sum(${flowOptionPrints.premium}), 0)`;
      const lastTraded = sql<Date | string>`max(${flowOptionPrints.tradedAt})`;
      const conditions: (SQL | undefined)[] = [
        tickerFilter,
        gte(flowOptionPrints.tradedAt, windowStart),
        lte(flowOptionPrints.tradedAt, windowEnd),
        or(
          eq(flowOptionPrints.unusual, true),
          eq(flowOptionPrints.volumeOverOi, true)
        ),
      ];
      const grouped = await database
        .select({
          bearishPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.sentiment} = 'bearish'), 0)`.mapWith(
              Number
            ),
          bullishPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${flowOptionPrints.sentiment} = 'bullish'), 0)`.mapWith(
              Number
            ),
          expiry: flowOptionPrints.expiry,
          lastTradedAt: lastTraded,
          openInterest: REPORTED_OPEN_INTEREST,
          premium: totalPremium.mapWith(Number),
          right: flowOptionPrints.right,
          strike: flowOptionPrints.strike,
          ticker: flowOptionPrints.ticker,
          trades: sql`count(*)`.mapWith(Number),
          unusual: sql`bool_or(${flowOptionPrints.unusual})`.mapWith(Boolean),
          volume: sql<number | string | null>`max(${flowOptionPrints.volume})`,
          volumeOverOi: sql<
            boolean | null
          >`bool_or(${flowOptionPrints.volumeOverOi})`,
        })
        .from(flowOptionPrints)
        .where(and(...conditions))
        .groupBy(
          flowOptionPrints.ticker,
          flowOptionPrints.expiry,
          flowOptionPrints.strike,
          flowOptionPrints.right
        )
        .orderBy(desc(totalPremium), desc(lastTraded))
        .limit(limit);
      return {
        rows: grouped.map((row) => ({
          bearishPremium: row.bearishPremium,
          bullishPremium: row.bullishPremium,
          expiry: row.expiry,
          lastTradedAt: toGroupedDate(row.lastTradedAt),
          openInterest:
            row.openInterest === null
              ? null
              : Math.trunc(Number(row.openInterest)),
          premium: row.premium,
          right: row.right,
          strike: row.strike,
          ticker: row.ticker,
          trades: row.trades,
          unusual: row.unusual,
          volume: row.volume === null ? null : Math.trunc(Number(row.volume)),
          volumeOverOi:
            row.volumeOverOi === null ? null : Boolean(row.volumeOverOi),
        })),
        windowEnd,
        windowStart,
      };
    },
    readWhaleCandidates: async (query) => {
      const sweepPremium = sql<number>`coalesce(sum(${flowOptionPrints.premium}) filter (where ${IS_SWEEP}), 0)`;
      const tradeDate = sql`(${flowOptionPrints.tradedAt} at time zone 'America/New_York')::date`;
      const rows = await database
        .select({
          bearishPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${IS_SWEEP} and ${flowOptionPrints.sentiment} = 'bearish'), 0)`.mapWith(
              Number
            ),
          bullishPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where ${IS_SWEEP} and ${flowOptionPrints.sentiment} = 'bullish'), 0)`.mapWith(
              Number
            ),
          expiry: flowOptionPrints.expiry,
          openInterest: REPORTED_OPEN_INTEREST,
          otherPremium:
            sql`coalesce(sum(${flowOptionPrints.premium}) filter (where not ${IS_SWEEP}), 0)`.mapWith(
              Number
            ),
          right: flowOptionPrints.right,
          strike: flowOptionPrints.strike,
          sweepPremium: sweepPremium.mapWith(Number),
          sweepSize:
            sql`coalesce(sum(${flowOptionPrints.size}) filter (where ${IS_SWEEP}), 0)`.mapWith(
              Number
            ),
          sweeps: sql`count(*) filter (where ${IS_SWEEP})`.mapWith(Number),
          tradeDay: NY_PRINT_DAY,
        })
        .from(flowOptionPrints)
        .where(
          and(
            eq(flowOptionPrints.symbol, query.symbol),
            gte(flowOptionPrints.tradedAt, query.from),
            lt(flowOptionPrints.tradedAt, query.to),
            sql`${flowOptionPrints.expiry} - ${tradeDate} between ${query.minDte}::int and ${query.maxDte}::int`
          )
        )
        .groupBy(
          NY_PRINT_DAY,
          flowOptionPrints.expiry,
          flowOptionPrints.strike,
          flowOptionPrints.right
        )
        .having(sql`${sweepPremium} >= ${query.minSweepPremium}`)
        .orderBy(
          desc(NY_PRINT_DAY),
          desc(sweepPremium),
          asc(flowOptionPrints.expiry),
          asc(flowOptionPrints.strike),
          asc(flowOptionPrints.right)
        )
        .limit(query.limit);
      return rows.map((row) => ({
        ...row,
        openInterest:
          row.openInterest === null ? null : Number(row.openInterest),
      }));
    },
  };
};
