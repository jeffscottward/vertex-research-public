import { and, eq, isNull, lt, or } from "drizzle-orm";

import type {
  FinvizPageSnapshotRow,
  FinvizProblem,
  FinvizStockSnapshotRow,
} from "../schema/index.ts";
import {
  finvizPageSnapshots,
  finvizRequestGate,
  finvizStockSnapshots,
} from "../schema/index.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import { newYorkDay } from "./openbb.ts";
import {
  DatabasePersistenceError,
  databaseErrorDetails,
} from "./repository-errors.ts";

// Finviz store (finviz.stock, finviz.list, finviz.industries): the newest detail of each symbol and
// page, and the request gate that lets one read of any of them run at a time, keeps the pause after a refusal and counts the reads of the New York day.
// The gate is in Postgres so that a restart or a second process keeps all three.
// See: docs/vertex-rebuild/designs/finviz-source/design.md. Research only: no order path.

export type {
  FinvizPageSnapshotRow,
  FinvizProblem,
  FinvizStockSnapshotRow,
} from "../schema/index.ts";

export type FinvizAcquireInput = Readonly<{
  source: string;
  now: Date;
  /** Reads allowed on the New York day of `now`. */
  dayLimit: number;
  /** How long the lease holds when `release` never comes. */
  leaseMs: number;
}>;

export type FinvizAcquireResult =
  /** `lease` names this lease for `release`. */
  | Readonly<{ status: "acquired"; lease: Date }>
  | Readonly<{ status: "busy" }>
  | Readonly<{ status: "day_limit" }>
  | Readonly<{ status: "paused"; reason: string; until: Date }>;

export type FinvizPause = Readonly<{ reason: string; until: Date }>;

export type FinvizRepository = Readonly<{
  /** The stored copy of a list or group page, for example "list/upgrades". */
  findPage: (page: string) => Promise<FinvizPageSnapshotRow | null>;
  savePage: (
    input: Readonly<{
      page: string;
      source: string;
      payload: unknown;
      at: Date;
    }>
  ) => Promise<void>;
  /** Records the problem of the last read. An earlier payload stays. */
  savePageProblem: (
    input: Readonly<{ page: string; problem: FinvizProblem; at: Date }>
  ) => Promise<void>;
  find: (ticker: string) => Promise<FinvizStockSnapshotRow | null>;
  saveDetail: (
    input: Readonly<{
      ticker: string;
      source: string;
      payload: unknown;
      at: Date;
    }>
  ) => Promise<void>;
  /** Records the problem of the last read. An earlier payload stays. */
  saveProblem: (
    input: Readonly<{ ticker: string; problem: FinvizProblem; at: Date }>
  ) => Promise<void>;
  /** Takes the lease, or says why no read may start. Only a taken lease counts for the day. */
  acquire: (input: FinvizAcquireInput) => Promise<FinvizAcquireResult>;
  /**
   * Ends the read of `lease`: the next one may start at `nextAt`. A lease of another read stays.
   * A pause never shortens a longer one.
   */
  release: (
    input: Readonly<{
      source: string;
      lease: Date;
      nextAt: Date;
      pause: FinvizPause | null;
    }>
  ) => Promise<void>;
}>;

/** Postgres failures become DatabasePersistenceError (STORAGE_ERROR, 503 at the API). */
const orPersistenceError = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (typeof databaseErrorDetails(error).code === "string")
      throw new DatabasePersistenceError("finviz");
    throw error;
  }
};

/** Columns that a good read writes. */
const goodRead = ({
  at,
  payload,
  source,
}: Readonly<{ at: Date; payload: unknown; source: string }>) => ({
  checkedAt: at,
  fetchedAt: at,
  payload,
  problem: null,
  source,
});

/** Why no read may start now, or null when the lease is free. */
const gateRefusal = (
  gate: typeof finvizRequestGate.$inferSelect,
  count: number,
  { now, dayLimit }: Pick<FinvizAcquireInput, "dayLimit" | "now">
): Exclude<FinvizAcquireResult, { status: "acquired" }> | null => {
  if (gate.pausedUntil !== null && gate.pausedUntil > now)
    return {
      reason: gate.pauseReason ?? "Paused by an operator",
      status: "paused",
      until: gate.pausedUntil,
    };
  if (count >= dayLimit) return { status: "day_limit" };
  return gate.leaseUntil > now ? { status: "busy" } : null;
};

export const createFinvizRepository = (
  database: DatabaseExecutor
): FinvizRepository => ({
  acquire: ({ source, now, dayLimit, leaseMs }) =>
    orPersistenceError(() =>
      withTransaction(
        database,
        async (transaction): Promise<FinvizAcquireResult> => {
          const day = newYorkDay(now);
          await transaction
            .insert(finvizRequestGate)
            .values({ day, dayCount: 0, leaseUntil: now, source })
            .onConflictDoNothing();
          const [gate] = await transaction
            .select()
            .from(finvizRequestGate)
            .where(eq(finvizRequestGate.source, source))
            .for("update");
          if (gate === undefined)
            throw new DatabasePersistenceError("finviz gate");
          const count = gate.day === day ? gate.dayCount : 0;
          const refusal = gateRefusal(gate, count, { dayLimit, now });
          if (refusal !== null) return refusal;
          const lease = new Date(now.getTime() + leaseMs);
          await transaction
            .update(finvizRequestGate)
            .set({ day, dayCount: count + 1, leaseUntil: lease })
            .where(eq(finvizRequestGate.source, source));
          return { lease, status: "acquired" };
        }
      )
    ),
  find: (ticker) =>
    orPersistenceError(async () => {
      const [row] = await database
        .select()
        .from(finvizStockSnapshots)
        .where(eq(finvizStockSnapshots.ticker, ticker))
        .limit(1);
      return row ?? null;
    }),
  findPage: (page) =>
    orPersistenceError(async () => {
      const [row] = await database
        .select()
        .from(finvizPageSnapshots)
        .where(eq(finvizPageSnapshots.page, page))
        .limit(1);
      return row ?? null;
    }),
  release: ({ source, lease, nextAt, pause }) =>
    orPersistenceError(async () => {
      // The pause first: until the lease ends, no other request can start a read.
      if (pause !== null)
        await database
          .update(finvizRequestGate)
          .set({ pausedUntil: pause.until, pauseReason: pause.reason })
          .where(
            and(
              eq(finvizRequestGate.source, source),
              or(
                isNull(finvizRequestGate.pausedUntil),
                lt(finvizRequestGate.pausedUntil, pause.until)
              )
            )
          );
      await database
        .update(finvizRequestGate)
        .set({ leaseUntil: nextAt })
        .where(
          and(
            eq(finvizRequestGate.source, source),
            eq(finvizRequestGate.leaseUntil, lease)
          )
        );
    }),
  saveDetail: ({ ticker, ...read }) =>
    orPersistenceError(async () => {
      const values = goodRead(read);
      await database
        .insert(finvizStockSnapshots)
        .values({ ticker, ...values })
        .onConflictDoUpdate({
          set: values,
          target: finvizStockSnapshots.ticker,
        });
    }),
  savePage: ({ page, ...read }) =>
    orPersistenceError(async () => {
      const values = goodRead(read);
      await database
        .insert(finvizPageSnapshots)
        .values({ page, ...values })
        .onConflictDoUpdate({ set: values, target: finvizPageSnapshots.page });
    }),
  savePageProblem: ({ page, problem, at }) =>
    orPersistenceError(async () => {
      const values = { checkedAt: at, problem };
      await database
        .insert(finvizPageSnapshots)
        .values({ page, ...values })
        .onConflictDoUpdate({ set: values, target: finvizPageSnapshots.page });
    }),
  saveProblem: ({ ticker, problem, at }) =>
    orPersistenceError(async () => {
      const values = { checkedAt: at, problem };
      await database
        .insert(finvizStockSnapshots)
        .values({ ticker, ...values })
        .onConflictDoUpdate({
          set: values,
          target: finvizStockSnapshots.ticker,
        });
    }),
});
