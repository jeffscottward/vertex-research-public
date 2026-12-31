// What: Queue and report store of sealed strategy validations (`python -m backtesting.validation`)
// that the portal starts and the Nautilus research worker runs. Research only: no order path.
// Used by: packages/db/src/server/strategy-validation-runs.ts.
// See: docs/vertex-rebuild/backtest-validation.md.
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const utc = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true });

export type StrategyValidationStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed";

export const strategyValidationRuns = pgTable(
  "strategy_validation_runs",
  {
    /** Claims so far: a run that a worker stop put back in the queue is claimed again. */
    attempts: integer("attempts").default(0).notNull(),
    createdAt: utc("created_at").defaultNow().notNull(),
    error: text("error"),
    finishedAt: utc("finished_at"),
    id: text("id").primaryKey(),
    /** The complete report of the validation command. */
    report: jsonb("report").$type<Readonly<Record<string, unknown>>>(),
    requestedBy: text("requested_by").notNull(),
    /** The validated submit input of the oRPC contract, without the bars. */
    spec: jsonb("spec").$type<Readonly<Record<string, unknown>>>().notNull(),
    startedAt: utc("started_at"),
    status: text("status").$type<StrategyValidationStatus>().notNull(),
  },
  (table) => [
    index("strategy_validation_runs_recent_idx").on(table.createdAt.desc()),
    index("strategy_validation_runs_queued_idx")
      .on(table.createdAt.asc())
      .where(sql`${table.status} = 'queued'`),
    check(
      "strategy_validation_runs_fields_check",
      sql`char_length(${table.id}) between 1 and 128 and jsonb_typeof(${table.spec}) = 'object' and (${table.report} is null or jsonb_typeof(${table.report}) = 'object') and (${table.error} is null or char_length(${table.error}) between 1 and 500) and ${table.attempts} >= 0 and char_length(${table.requestedBy}) between 1 and 200`
    ),
    check(
      "strategy_validation_runs_state_check",
      sql`(${table.status} = 'queued' and ${table.startedAt} is null and ${table.finishedAt} is null and ${table.report} is null and ${table.error} is null) or (${table.status} = 'running' and ${table.startedAt} is not null and ${table.finishedAt} is null and ${table.report} is null and ${table.error} is null) or (${table.status} = 'succeeded' and ${table.startedAt} is not null and ${table.finishedAt} is not null and ${table.report} is not null and ${table.error} is null) or (${table.status} = 'failed' and ${table.startedAt} is not null and ${table.finishedAt} is not null and ${table.report} is null and ${table.error} is not null)`
    ),
  ]
);
