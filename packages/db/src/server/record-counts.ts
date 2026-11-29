import { type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";

import type { DatabaseExecutor } from "./client.ts";
import { DatabasePersistenceError } from "./repository-errors.ts";

// Exact record counts for the System Status page (systemStatus.overview). One grouped statement
// replaces a list read with a row limit, so a total is never a lower bound.

/** The records of one status: the count, the count whose time is at or after `since`, the newest time. */
export type RecordStatusCount = Readonly<{
  count: number;
  countSince: number;
  newestAt: Date | null;
  status: string;
}>;

export type CountRecordsByStatusInput = Readonly<{
  since: Date;
  // The status column of the table.
  status: AnyPgColumn;
  table: PgTable;
  // The time of a record: a timestamptz column or expression over the columns of the table.
  time: SQL | AnyPgColumn;
  // Decodes the newest time like this timestamptz column.
  timeColumn: AnyPgColumn;
  where?: SQL | undefined;
}>;

// The newest time is decoded like the given timestamptz column; anything that is not a time is a
// storage error, never a silent null.
export const decodeRecordTime =
  (column: AnyPgColumn) =>
  (value: unknown): Date => {
    const decoded: unknown = column.mapFromDriverValue(value);
    if (decoded instanceof Date && !Number.isNaN(decoded.getTime()))
      return decoded;
    throw new DatabasePersistenceError(
      `record counts read (stored ${column.name} is not a time)`
    );
  };

/** One statement: `count(*)`, the count since `since` and `max(time)` for each status. */
export const countRecordsByStatus = async (
  database: DatabaseExecutor,
  input: CountRecordsByStatusInput
): Promise<RecordStatusCount[]> => {
  const rows = await database
    .select({
      count: sql<number>`count(*)::int`,
      countSince: sql<number>`(count(*) filter (where ${input.time} >= ${input.since.toISOString()}::timestamptz))::int`,
      newestAt: sql<Date | null>`max(${input.time})`.mapWith(
        decodeRecordTime(input.timeColumn)
      ),
      status: sql<string>`${input.status}::text`,
    })
    .from(input.table)
    .where(input.where)
    .groupBy(input.status);
  return rows.map((row) => ({
    count: Number(row.count),
    countSince: Number(row.countSince),
    newestAt: row.newestAt ?? null,
    status: row.status,
  }));
};
