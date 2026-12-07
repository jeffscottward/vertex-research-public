import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import {
  type FlowOptionPrintSymbolValue,
  type FlowSampleStatusValue,
  type FlowSourceValue,
  flowMinutes,
  flowOptionPrints,
  flowSamples,
} from "../../schema/index.ts";
import type { DatabaseExecutor } from "../client.ts";
import type {
  FlowMinuteReplace,
  FlowOptionPrintStrikeBucketsQuery,
  FlowSampleRecord,
} from "../flow.ts";
import { InvalidRepositoryInputError } from "../repository-errors.ts";

export const FLOW_UPSERT_BATCH = 250;

export const batches = <T>(rows: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let start = 0; start < rows.length; start += FLOW_UPSERT_BATCH)
    out.push(rows.slice(start, start + FLOW_UPSERT_BATCH));
  return out;
};

export const newestDate = (values: readonly (Date | null)[]): Date | null => {
  const times = values.filter((value) => value !== null);
  if (times.length === 0) return null;
  return new Date(Math.max(...times.map((value) => value.getTime())));
};

/** Postgres max() over a timestamp can come back as a string through some drivers. */
export const toDate = (
  value: Date | string | null | undefined
): Date | null => {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
};

const STRIKE_BUCKET_MINUTES: readonly number[] = [5, 15, 30];

export const strikeSlotExpression = (
  query: FlowOptionPrintStrikeBucketsQuery
): SQL<number> => {
  if (!STRIKE_BUCKET_MINUTES.includes(query.bucketMinutes)) {
    throw new InvalidRepositoryInputError("bucketMinutes must be 5, 15, or 30");
  }
  const fromMs = query.from.getTime();
  const toMs = query.to.getTime();
  if (!(Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs < toMs)) {
    throw new InvalidRepositoryInputError(
      "from and to must be finite dates with from < to"
    );
  }
  const fromIso = query.from.toISOString();
  const bucketSeconds = query.bucketMinutes * 60;
  return sql<number>`floor(extract(epoch from (${flowOptionPrints.tradedAt} - ${sql.raw(`'${fromIso}'::timestamptz`)})) / ${sql.raw(String(bucketSeconds))})::int`;
};

/** Non-null grouped timestamp from Postgres (Date or ISO string depending on driver). */
export const toGroupedDate = (value: Date | string): Date =>
  value instanceof Date ? value : new Date(value);

/** The update condition of each replace rule; `excluded` is the new row. */
export const MINUTE_REPLACE_RULES: Readonly<Record<FlowMinuteReplace, SQL>> = {
  coverage: sql`excluded.covered_seconds >= ${flowMinutes.coveredSeconds}`,
  trades: sql`excluded.trades >= ${flowMinutes.trades}`,
};

export const insertOnce = async <T extends Record<string, unknown>>(
  rows: readonly T[],
  insert: (batch: T[]) => Promise<readonly unknown[]>
): Promise<number> => {
  let written = 0;
  for (const batch of batches(rows)) written += (await insert(batch)).length;
  return written;
};

export const createNewestSample =
  (database: DatabaseExecutor) =>
  async (
    symbol: FlowOptionPrintSymbolValue,
    source: FlowSourceValue,
    status: FlowSampleStatusValue | null
  ): Promise<FlowSampleRecord | null> => {
    const [row] = await database
      .select()
      .from(flowSamples)
      .where(
        and(
          eq(flowSamples.symbol, symbol),
          eq(flowSamples.source, source),
          status === null ? undefined : eq(flowSamples.status, status)
        )
      )
      .orderBy(desc(flowSamples.at))
      .limit(1);
    return row ?? null;
  };

const ERROR_CAUSE_DEPTH = 4;

/**
 * True only when `error` or a wrapped cause carries Postgres SQLSTATE `42P01` (`undefined_table`).
 * Used strictly to keep rolling deploys safe during the brief window before a new optional table
 * migration runs; every other database error still propagates.
 */
export const isUndefinedTableError = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; depth <= ERROR_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    if ("code" in current && current.code === "42P01") return true;
    current = "cause" in current ? current.cause : null;
  }
  return false;
};
