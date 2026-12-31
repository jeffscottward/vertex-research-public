// What: Repository of sealed strategy validations. Every state change is one conditional update:
// create (queued), claimNext (queued -> running), complete (running -> succeeded), fail (running ->
// failed), release (running -> queued, when the worker stopped before the end) and failStale.
// Research only: no order path.
// Used by: packages/api/src/server/strategy-validations.ts.
// See: docs/vertex-rebuild/backtest-validation.md.
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { alias, QueryBuilder } from "drizzle-orm/pg-core";

import {
  strategyValidationRuns as runs,
  type StrategyValidationStatus,
} from "../schema/strategy-validation-runs.ts";
import type { DatabaseExecutor } from "./client.ts";

export const STRATEGY_VALIDATION_LIST_MAX = 100;
export const STRATEGY_VALIDATION_ERROR_MAX = 500;
/** Claims of one run before a worker stop fails it instead of putting it back in the queue. */
export const STRATEGY_VALIDATION_ATTEMPTS_MAX = 5;

export type StrategyValidationRunRecord = Readonly<{
  id: string;
  status: StrategyValidationStatus;
  spec: Readonly<Record<string, unknown>>;
  report: Readonly<Record<string, unknown>> | null;
  error: string | null;
  attempts: number;
  requestedBy: string;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}>;

/** A run of the list: without its report, with the report values that the list shows. */
export type StrategyValidationRunSummaryRecord = Omit<
  StrategyValidationRunRecord,
  "report"
> &
  Readonly<{
    gateFailed: number | null;
    gateStatus: string | null;
    outOfSampleReturn: number | null;
    outOfSampleSharpe: number | null;
  }>;

export type StrategyValidationRunsRepository = Readonly<{
  create: (
    input: Readonly<{
      requestedBy: string;
      spec: Readonly<Record<string, unknown>>;
    }>
  ) => Promise<StrategyValidationRunRecord>;
  get: (id: string) => Promise<StrategyValidationRunRecord | null>;
  /** Newest first. */
  list: (
    limit: number
  ) => Promise<readonly StrategyValidationRunSummaryRecord[]>;
  /** Moves the oldest queued run to running; a run goes to one caller only. Null when none waits. */
  claimNext: () => Promise<StrategyValidationRunRecord | null>;
  /** Stores the report of a running run. Null when the run is not running. */
  complete: (
    id: string,
    report: Readonly<Record<string, unknown>>
  ) => Promise<StrategyValidationRunRecord | null>;
  /** Fails a running run. Null when the run is not running. */
  fail: (
    id: string,
    error: string
  ) => Promise<StrategyValidationRunRecord | null>;
  /**
   * Puts a running run back in the queue at its old place. Null when the run is not running or was
   * claimed STRATEGY_VALIDATION_ATTEMPTS_MAX times.
   */
  release: (id: string) => Promise<StrategyValidationRunRecord | null>;
  /** Fails every running run that started before `startedBefore` and returns the count. */
  failStale: (startedBefore: Date, error: string) => Promise<number>;
}>;

const waiting = alias(runs, "waiting");

const summaryColumns = {
  attempts: runs.attempts,
  createdAt: runs.createdAt,
  error: runs.error,
  finishedAt: runs.finishedAt,
  gateFailed: sql<
    number | null
  >`jsonb_array_length(${runs.report}->'gate'->'failed')`,
  gateStatus: sql<string | null>`${runs.report}->'gate'->>'status'`,
  id: runs.id,
  outOfSampleReturn: sql<
    number | null
  >`(${runs.report}->'outOfSample'->>'totalReturn')::double precision`,
  outOfSampleSharpe: sql<
    number | null
  >`(${runs.report}->'outOfSample'->>'sharpe')::double precision`,
  requestedBy: runs.requestedBy,
  spec: runs.spec,
  startedAt: runs.startedAt,
  status: runs.status,
};

const errorText = (error: string): string =>
  (error.trim() || "Validation failed").slice(0, STRATEGY_VALIDATION_ERROR_MAX);

export const createStrategyValidationRunsRepository = (
  database: DatabaseExecutor,
  dependencies: Readonly<{ generateId: () => string; now: () => Date }>
): StrategyValidationRunsRepository => {
  const running = (id: string) =>
    and(eq(runs.id, id), eq(runs.status, "running"));
  const first = (rows: readonly StrategyValidationRunRecord[]) =>
    rows[0] ?? null;
  return {
    claimNext: async () =>
      first(
        await database
          .update(runs)
          .set({
            attempts: sql`${runs.attempts} + 1`,
            startedAt: dependencies.now(),
            status: "running",
          })
          .where(
            and(
              eq(runs.status, "queued"),
              eq(
                runs.id,
                new QueryBuilder()
                  .select({ id: waiting.id })
                  .from(waiting)
                  .where(eq(waiting.status, "queued"))
                  .orderBy(asc(waiting.createdAt), asc(waiting.id))
                  .limit(1)
                  .for("update", { skipLocked: true })
              )
            )
          )
          .returning()
      ),
    complete: async (id, report) =>
      first(
        await database
          .update(runs)
          .set({ finishedAt: dependencies.now(), report, status: "succeeded" })
          .where(running(id))
          .returning()
      ),
    create: async (input) =>
      (
        await database
          .insert(runs)
          .values({
            createdAt: dependencies.now(),
            id: dependencies.generateId(),
            requestedBy: input.requestedBy,
            spec: input.spec,
            status: "queued",
          })
          .returning()
      )[0] as StrategyValidationRunRecord,
    fail: async (id, error) =>
      first(
        await database
          .update(runs)
          .set({
            error: errorText(error),
            finishedAt: dependencies.now(),
            status: "failed",
          })
          .where(running(id))
          .returning()
      ),
    failStale: async (startedBefore, error) =>
      (
        await database
          .update(runs)
          .set({
            error: errorText(error),
            finishedAt: dependencies.now(),
            status: "failed",
          })
          .where(
            and(eq(runs.status, "running"), lt(runs.startedAt, startedBefore))
          )
          .returning({ id: runs.id })
      ).length,
    get: async (id) =>
      first(await database.select().from(runs).where(eq(runs.id, id)).limit(1)),
    list: async (limit) =>
      await database
        .select(summaryColumns)
        .from(runs)
        .orderBy(desc(runs.createdAt), asc(runs.id))
        .limit(Math.min(Math.max(limit, 1), STRATEGY_VALIDATION_LIST_MAX)),
    release: async (id) =>
      first(
        await database
          .update(runs)
          .set({ startedAt: null, status: "queued" })
          .where(
            and(
              running(id),
              lt(runs.attempts, STRATEGY_VALIDATION_ATTEMPTS_MAX)
            )
          )
          .returning()
      ),
  };
};
