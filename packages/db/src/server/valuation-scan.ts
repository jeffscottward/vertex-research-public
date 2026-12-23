import { and, asc, desc, eq, inArray, lt, notInArray } from "drizzle-orm";

import type {
  ValuationScanListValue,
  ValuationScanStoredRow,
} from "../schema/index.ts";
import { valuationScanRows, valuationScanRuns } from "../schema/index.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import {
  DatabasePersistenceError,
  databaseErrorDetails,
} from "./repository-errors.ts";

// Whole-market valuation scan store (valuationScan.*). A collect replaces the run of its market
// date (rows cascade with the run) and deletes runs beyond the newest `keepRuns`, in one
// transaction, so a failed push writes nothing and a rerun of the same date replaces it. Inputs are
// validated by the oRPC contract; the table checks enforce the list values. Research only: no
// order path.

export type {
  ValuationScanListValue,
  ValuationScanStoredRow,
} from "../schema/index.ts";

/** Rows per insert statement (21 columns: well below the Postgres parameter limit). */
export const VALUATION_SCAN_INSERT_BATCH = 1000;

export type ValuationScanCounts = Readonly<
  Record<ValuationScanListValue, number>
>;

export type ValuationScanRunRecord = Readonly<{
  asOf: string;
  collectedAt: Date;
  counts: ValuationScanCounts;
  source: string;
  universe: number;
}>;

export type ValuationScanRun = ValuationScanRunRecord &
  Readonly<{ stored: number }>;

export type ValuationScanRowRecord = Omit<ValuationScanStoredRow, "asOf">;

export type ValuationScanRowFilter = Readonly<{
  lists: readonly ValuationScanListValue[];
  /** Rows with a price to sales strictly below this value. */
  priceToSalesUnder: number;
  /** Rows with a market cap strictly below this value; null = no cap filter. */
  marketCapUnder: number | null;
}>;

export type ValuationScanSectorRow = Pick<
  ValuationScanStoredRow,
  "industry" | "sector" | "symbol"
>;

export type ValuationScanRepository = Readonly<{
  /** Replaces the run of `run.asOf` with `rows` and keeps the newest `keepRuns` runs. */
  replaceRun: (
    run: ValuationScanRunRecord,
    rows: readonly ValuationScanRowRecord[],
    keepRuns: number
  ) => Promise<{ stored: number }>;
  /** The newest run, or null when no run is stored. */
  latestRun: () => Promise<ValuationScanRun | null>;
  /** Rows of the run at `asOf` that pass the filter, lowest price to sales first. */
  rowsOf: (
    asOf: string,
    filter: ValuationScanRowFilter
  ) => Promise<ValuationScanStoredRow[]>;
  /** Sector and industry of the given stored symbols in the run at `asOf`. */
  sectorsOf: (
    asOf: string,
    symbols: readonly string[]
  ) => Promise<ValuationScanSectorRow[]>;
}>;

const batches = <T>(items: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (
    let start = 0;
    start < items.length;
    start += VALUATION_SCAN_INSERT_BATCH
  )
    out.push(items.slice(start, start + VALUATION_SCAN_INSERT_BATCH));
  return out;
};

/** Postgres failures become DatabasePersistenceError (STORAGE_ERROR, 503 at the API). */
const orPersistenceError = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (typeof databaseErrorDetails(error).code === "string")
      throw new DatabasePersistenceError("valuation scan");
    throw error;
  }
};

export const createValuationScanRepository = (
  database: DatabaseExecutor
): ValuationScanRepository => ({
  latestRun: () =>
    orPersistenceError(async () => {
      const [row] = await database
        .select()
        .from(valuationScanRuns)
        .orderBy(desc(valuationScanRuns.asOf))
        .limit(1);
      if (row === undefined) return null;
      return {
        asOf: row.asOf,
        collectedAt: row.collectedAt,
        counts: {
          full: row.full,
          outside: row.outside,
          undecided: row.undecided,
          wide: row.wide,
        },
        source: row.source,
        stored: row.stored,
        universe: row.universe,
      };
    }),
  replaceRun: (run, rows, keepRuns) =>
    orPersistenceError(() =>
      withTransaction(database, async (transaction) => {
        await transaction
          .delete(valuationScanRuns)
          .where(eq(valuationScanRuns.asOf, run.asOf));
        await transaction.insert(valuationScanRuns).values({
          asOf: run.asOf,
          collectedAt: run.collectedAt,
          full: run.counts.full,
          outside: run.counts.outside,
          source: run.source,
          stored: rows.length,
          undecided: run.counts.undecided,
          universe: run.universe,
          wide: run.counts.wide,
        });
        for (const batch of batches(rows))
          await transaction
            .insert(valuationScanRows)
            .values(batch.map((row) => ({ ...row, asOf: run.asOf })));
        const kept = transaction
          .select({ asOf: valuationScanRuns.asOf })
          .from(valuationScanRuns)
          .orderBy(desc(valuationScanRuns.asOf))
          .limit(keepRuns);
        await transaction
          .delete(valuationScanRuns)
          .where(notInArray(valuationScanRuns.asOf, kept));
        return { stored: rows.length };
      })
    ),
  rowsOf: (asOf, filter) =>
    orPersistenceError(() =>
      database
        .select()
        .from(valuationScanRows)
        .where(
          and(
            eq(valuationScanRows.asOf, asOf),
            inArray(valuationScanRows.list, [...filter.lists]),
            lt(valuationScanRows.priceToSales, filter.priceToSalesUnder),
            filter.marketCapUnder === null
              ? undefined
              : lt(valuationScanRows.marketCap, filter.marketCapUnder)
          )
        )
        .orderBy(
          asc(valuationScanRows.priceToSales),
          asc(valuationScanRows.symbol)
        )
    ),
  sectorsOf: (asOf, symbols) =>
    orPersistenceError(() =>
      database
        .select({
          industry: valuationScanRows.industry,
          sector: valuationScanRows.sector,
          symbol: valuationScanRows.symbol,
        })
        .from(valuationScanRows)
        .where(
          and(
            eq(valuationScanRows.asOf, asOf),
            inArray(valuationScanRows.symbol, [...symbols])
          )
        )
    ),
});
