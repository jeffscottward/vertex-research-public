import { and, desc, eq, sql } from "drizzle-orm";

import {
  backtestResults,
  SEALED_HOLDOUT_ACTOR_MAX,
  SEALED_HOLDOUT_DATA_SOURCE_MAX,
  SEALED_HOLDOUT_INSTRUMENTS_MAX,
  SEALED_HOLDOUT_LIST_MAX,
  SEALED_HOLDOUT_NOTES_MAX,
  type SealedHoldoutResultVerdict,
  type SealedHoldoutRow,
  type SealedHoldoutScope,
  type SealedHoldoutStatus,
  sealedHoldoutLedger,
} from "../schema/index.ts";
import {
  type BacktestResultDraft,
  BacktestResultInputError,
  type NormalizedBacktestResult,
  normalizeBacktestResult,
} from "./backtest-results.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
  databaseErrorDetails,
  InvalidRepositoryInputError,
  requireNonBlank,
} from "./repository-errors.ts";

// One-shot Sealed Final Holdout ledger repository (`sealed_holdout_ledger`).
// Works alongside Postgres triggers (migration 0108_sealed_holdout_ledger) to prevent
// holdout peeking during research, retroactive sealing of tested windows, and holdout
// re-testing after evaluation. Research only: nothing here authorizes a trade.

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const DEFAULT_LIST_LIMIT = 100;

export type SealedHoldoutRecord = SealedHoldoutRow;

export type SealedHoldoutWindowReason =
  | "no_holdout"
  | "disjoint_window"
  | "sealed_window_blocked"
  | "consumed_requires_holdout_record"
  | "completed_retest_blocked";

export type SealedHoldoutWindowCheck = Readonly<{
  allowed: boolean;
  reason: SealedHoldoutWindowReason;
  holdout: SealedHoldoutRecord | null;
}>;

export type SealedHoldoutSealInput = Readonly<{
  scope: SealedHoldoutScope;
  scopeKey: string;
  instruments: string;
  dataSource: string;
  holdoutStart: string;
  holdoutEnd: string;
  sealedBy: string;
  sealNotes?: string | null;
}>;

export type SealedHoldoutConsumeInput = Readonly<{
  id: string;
  specHash: string;
  consumedBy: string;
  consumedByTaskId?: string | null;
  consumeNotes?: string | null;
}>;

export type SealedHoldoutRecordResultInput = Readonly<{
  id: string;
  verdict: SealedHoldoutResultVerdict;
  verdictSummary?: string | null;
  backtest: BacktestResultDraft;
}>;

export type SealedHoldoutRecordResultOutcome = Readonly<{
  holdout: SealedHoldoutRecord;
  backtestId: string;
}>;

export type SealedHoldoutAbandonInput = Readonly<{
  id: string;
  verdictSummary: string;
}>;

export type SealedHoldoutListFilters = Readonly<{
  scope?: SealedHoldoutScope;
  status?: SealedHoldoutStatus;
  limit?: number;
}>;

export type SealedHoldoutCheckWindowInput = Readonly<{
  scope: SealedHoldoutScope;
  scopeKey: string;
  periodStart: string;
  periodEnd: string;
}>;

export class SealedHoldoutAlreadyExistsError extends Error {
  readonly scope: SealedHoldoutScope;
  readonly scopeKey: string;

  constructor(scope: SealedHoldoutScope, scopeKey: string) {
    super(`A sealed final holdout already exists for ${scope} "${scopeKey}"`);
    this.name = "SealedHoldoutAlreadyExistsError";
    this.scope = scope;
    this.scopeKey = scopeKey;
  }
}

export class SealedHoldoutContaminatedError extends Error {
  readonly scope: SealedHoldoutScope;
  readonly scopeKey: string;

  constructor(scope: SealedHoldoutScope, scopeKey: string) {
    super(
      `Cannot seal holdout for ${scope} "${scopeKey}": prior backtests already overlap that window`
    );
    this.name = "SealedHoldoutContaminatedError";
    this.scope = scope;
    this.scopeKey = scopeKey;
  }
}

export class SealedHoldoutAlreadyConsumedError extends Error {
  readonly holdoutId: string;
  readonly currentStatus: SealedHoldoutStatus;

  constructor(holdoutId: string, currentStatus: SealedHoldoutStatus) {
    super(
      `Sealed holdout "${holdoutId}" is already ${currentStatus} and cannot be consumed again`
    );
    this.name = "SealedHoldoutAlreadyConsumedError";
    this.holdoutId = holdoutId;
    this.currentStatus = currentStatus;
  }
}

export class SealedHoldoutNotConsumedError extends Error {
  readonly holdoutId: string;
  readonly currentStatus: SealedHoldoutStatus;

  constructor(holdoutId: string, currentStatus: SealedHoldoutStatus) {
    super(
      `Sealed holdout "${holdoutId}" is ${currentStatus}; expected consumed state`
    );
    this.name = "SealedHoldoutNotConsumedError";
    this.holdoutId = holdoutId;
    this.currentStatus = currentStatus;
  }
}

export class SealedHoldoutWindowBlockedError extends DatabaseConflictError {
  constructor(message: string) {
    super("sealed holdout");
    this.message = message;
    this.name = "SealedHoldoutWindowBlockedError";
  }
}

export const isSealedHoldoutRetestError = (error: unknown): boolean => {
  const details = databaseErrorDetails(error);
  return (
    details.code === "23505" &&
    details.constraint === "sealed_holdout_retest_blocked"
  );
};

export const sealedHoldoutWindowsOverlap = (
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string
): boolean => aStart <= bEnd && aEnd >= bStart;

export const evaluateSealedHoldoutWindow = (
  holdout: SealedHoldoutRecord | null,
  periodStart: string,
  periodEnd: string
): SealedHoldoutWindowCheck => {
  if (holdout === null) {
    return { allowed: true, reason: "no_holdout", holdout: null };
  }
  if (
    !sealedHoldoutWindowsOverlap(
      periodStart,
      periodEnd,
      holdout.holdoutStart,
      holdout.holdoutEnd
    )
  ) {
    return { allowed: true, reason: "disjoint_window", holdout };
  }
  if (holdout.status === "sealed") {
    return { allowed: false, reason: "sealed_window_blocked", holdout };
  }
  if (holdout.status === "consumed") {
    return {
      allowed: false,
      reason: "consumed_requires_holdout_record",
      holdout,
    };
  }
  return { allowed: false, reason: "completed_retest_blocked", holdout };
};

const requireBoundedText = (
  value: string,
  field: string,
  maxLength: number
): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new InvalidRepositoryInputError(
      `${field} must be between 1 and ${maxLength} characters`
    );
  }
  return trimmed;
};

const optionalBoundedText = (
  value: string | null | undefined,
  field: string,
  maxLength: number
): string | null => {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) {
    throw new InvalidRepositoryInputError(
      `${field} must be at most ${maxLength} characters`
    );
  }
  return trimmed;
};

const requireIsoDate = (value: string, field: string): string => {
  if (!ISO_DATE_PATTERN.test(value) || value.startsWith("0000-")) {
    throw new InvalidRepositoryInputError(`${field} must be YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new InvalidRepositoryInputError(`${field} must be a valid date`);
  }
  return value;
};

const requireSha256 = (value: string): string => {
  if (!SHA256_HEX_PATTERN.test(value)) {
    throw new InvalidRepositoryInputError(
      "specHash must be a 64-character lowercase SHA-256 hex digest"
    );
  }
  return value;
};

const clampLimit = (limit: number | undefined): number => {
  if (limit === undefined) return DEFAULT_LIST_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new InvalidRepositoryInputError("limit must be a positive integer");
  }
  return Math.min(limit, SEALED_HOLDOUT_LIST_MAX);
};

const mapMutationError = (
  error: unknown,
  operation: string,
  scopeInfo?: Readonly<{ scope: SealedHoldoutScope; scopeKey: string }>
): never => {
  if (
    error instanceof InvalidRepositoryInputError ||
    error instanceof SealedHoldoutAlreadyExistsError ||
    error instanceof SealedHoldoutContaminatedError ||
    error instanceof SealedHoldoutAlreadyConsumedError ||
    error instanceof SealedHoldoutNotConsumedError ||
    error instanceof SealedHoldoutWindowBlockedError
  ) {
    throw error;
  }
  const details = databaseErrorDetails(error);
  if (details.code === "23505") {
    if (details.constraint === "sealed_holdout_retest_blocked") {
      throw new SealedHoldoutWindowBlockedError(
        "Backtest overlaps a sealed or completed final holdout"
      );
    }
    if (
      details.constraint === "sealed_holdout_ledger_scope_unique_idx" &&
      scopeInfo !== undefined
    ) {
      throw new SealedHoldoutAlreadyExistsError(
        scopeInfo.scope,
        scopeInfo.scopeKey
      );
    }
    throw new SealedHoldoutWindowBlockedError(
      "Sealed holdout record conflicts with an existing record"
    );
  }
  if (details.code === "23514") {
    if (
      details.constraint === "sealed_holdout_contaminated" &&
      scopeInfo !== undefined
    ) {
      throw new SealedHoldoutContaminatedError(
        scopeInfo.scope,
        scopeInfo.scopeKey
      );
    }
    throw new InvalidRepositoryInputError(
      `${operation} violates a sealed holdout constraint`
    );
  }
  if (details.code === "23503") {
    throw new InvalidRepositoryInputError(
      `${operation} references a missing record`
    );
  }
  if (typeof details.code === "string") {
    throw new DatabasePersistenceError(operation);
  }
  throw error;
};

const mapReadError = (error: unknown, operation: string): never => {
  if (typeof databaseErrorDetails(error).code === "string") {
    throw new DatabasePersistenceError(operation);
  }
  throw error;
};

const requiredRow = <T>(row: T | undefined, label: string): T => {
  if (row === undefined) {
    throw new DatabasePersistenceError(`missing ${label}`);
  }
  return row;
};

export type SealedHoldoutRepository = Readonly<{
  seal: (input: SealedHoldoutSealInput) => Promise<SealedHoldoutRecord>;
  consume: (
    input: SealedHoldoutConsumeInput
  ) => Promise<SealedHoldoutRecord | null>;
  recordResult: (
    input: SealedHoldoutRecordResultInput
  ) => Promise<SealedHoldoutRecordResultOutcome | null>;
  abandon: (
    input: SealedHoldoutAbandonInput
  ) => Promise<SealedHoldoutRecord | null>;
  get: (id: string) => Promise<SealedHoldoutRecord | null>;
  getByScope: (
    scope: SealedHoldoutScope,
    scopeKey: string
  ) => Promise<SealedHoldoutRecord | null>;
  list: (filters?: SealedHoldoutListFilters) => Promise<SealedHoldoutRecord[]>;
  checkWindow: (
    input: SealedHoldoutCheckWindowInput
  ) => Promise<SealedHoldoutWindowCheck>;
}>;

export const createSealedHoldoutRepository = (
  database: DatabaseExecutor,
  dependencies: Readonly<{
    now: () => Date;
    generateId: () => string;
  }>
): SealedHoldoutRepository => {
  const getByScope = async (
    scope: SealedHoldoutScope,
    scopeKey: string
  ): Promise<SealedHoldoutRecord | null> => {
    requireNonBlank(scopeKey, "scopeKey");
    try {
      const [row] = await database
        .select()
        .from(sealedHoldoutLedger)
        .where(
          and(
            eq(sealedHoldoutLedger.scope, scope),
            eq(sealedHoldoutLedger.scopeKey, scopeKey.trim())
          )
        )
        .limit(1);
      return row ?? null;
    } catch (error) {
      return mapReadError(error, "sealed holdout scope lookup");
    }
  };

  return {
    seal: async (input) => {
      const scopeKey = requireBoundedText(input.scopeKey, "scopeKey", 128);
      const instruments = requireBoundedText(
        input.instruments,
        "instruments",
        SEALED_HOLDOUT_INSTRUMENTS_MAX
      );
      const dataSource = requireBoundedText(
        input.dataSource,
        "dataSource",
        SEALED_HOLDOUT_DATA_SOURCE_MAX
      );
      const holdoutStart = requireIsoDate(input.holdoutStart, "holdoutStart");
      const holdoutEnd = requireIsoDate(input.holdoutEnd, "holdoutEnd");
      if (holdoutEnd <= holdoutStart) {
        throw new InvalidRepositoryInputError(
          "holdoutEnd must be strictly after holdoutStart"
        );
      }
      const sealedBy = requireBoundedText(
        input.sealedBy,
        "sealedBy",
        SEALED_HOLDOUT_ACTOR_MAX
      );
      const sealNotes = optionalBoundedText(
        input.sealNotes,
        "sealNotes",
        SEALED_HOLDOUT_NOTES_MAX
      );

      try {
        const [row] = await database
          .insert(sealedHoldoutLedger)
          .values({
            id: dependencies.generateId(),
            scope: input.scope,
            scopeKey,
            strategyId: input.scope === "strategy" ? scopeKey : null,
            taskId: input.scope === "task" ? scopeKey : null,
            instruments,
            dataSource,
            holdoutStart,
            holdoutEnd,
            status: "sealed",
            sealedAt: dependencies.now(),
            sealedBy,
            sealNotes,
          })
          .returning();
        return requiredRow(row, "sealed holdout row");
      } catch (error) {
        return mapMutationError(error, "sealed holdout seal", {
          scope: input.scope,
          scopeKey,
        });
      }
    },

    consume: async (input) => {
      const id = requireBoundedText(input.id, "id", 128);
      const specHash = requireSha256(input.specHash);
      const consumedBy = requireBoundedText(
        input.consumedBy,
        "consumedBy",
        SEALED_HOLDOUT_ACTOR_MAX
      );
      const consumedByTaskId = optionalBoundedText(
        input.consumedByTaskId,
        "consumedByTaskId",
        128
      );
      const consumeNotes = optionalBoundedText(
        input.consumeNotes,
        "consumeNotes",
        SEALED_HOLDOUT_NOTES_MAX
      );

      try {
        return await withTransaction(database, async (transaction) => {
          const [existing] = await transaction
            .select()
            .from(sealedHoldoutLedger)
            .where(eq(sealedHoldoutLedger.id, id))
            .for("update")
            .limit(1);
          if (existing === undefined) return null;
          if (existing.status !== "sealed") {
            throw new SealedHoldoutAlreadyConsumedError(
              existing.id,
              existing.status
            );
          }

          // Serialize against concurrent in-sample backtest_results inserts in this scope
          // (same lock order as recordResult: ledger row lock -> scope advisory lock).
          await transaction.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`sealed_holdout:${existing.scope}:${existing.scopeKey}`}, 0))`
          );

          const scopeCondition =
            existing.scope === "strategy"
              ? eq(backtestResults.strategyId, existing.scopeKey)
              : eq(backtestResults.taskId, existing.scopeKey);
          const [counted] = await transaction
            .select({ total: sql<number>`count(*)::int` })
            .from(backtestResults)
            .where(scopeCondition);
          const trialCountAtConsume = requiredRow(counted, "trial count").total;

          const [updated] = await transaction
            .update(sealedHoldoutLedger)
            .set({
              status: "consumed",
              specHash,
              trialCountAtConsume,
              consumedAt: dependencies.now(),
              consumedBy,
              consumedByTaskId,
              consumeNotes,
            })
            .where(
              and(
                eq(sealedHoldoutLedger.id, existing.id),
                eq(sealedHoldoutLedger.status, "sealed")
              )
            )
            .returning();
          return requiredRow(updated, "consumed holdout row");
        });
      } catch (error) {
        return mapMutationError(error, "sealed holdout consume");
      }
    },

    recordResult: async (input) => {
      const id = requireBoundedText(input.id, "id", 128);
      const verdictSummary = optionalBoundedText(
        input.verdictSummary,
        "verdictSummary",
        SEALED_HOLDOUT_NOTES_MAX
      );
      let normalized: NormalizedBacktestResult;
      try {
        normalized = normalizeBacktestResult(input.backtest);
      } catch (error) {
        if (error instanceof BacktestResultInputError) {
          throw new InvalidRepositoryInputError(error.message);
        }
        throw error;
      }

      try {
        return await withTransaction(database, async (transaction) => {
          const [existing] = await transaction
            .select()
            .from(sealedHoldoutLedger)
            .where(eq(sealedHoldoutLedger.id, id))
            .for("update")
            .limit(1);
          if (existing === undefined) return null;
          if (existing.status !== "consumed") {
            throw new SealedHoldoutNotConsumedError(
              existing.id,
              existing.status
            );
          }

          if (
            existing.scope === "strategy" &&
            normalized.strategyId !== existing.strategyId
          ) {
            throw new InvalidRepositoryInputError(
              "backtest.strategyId must match the sealed holdout strategyId"
            );
          }
          if (
            existing.scope === "task" &&
            normalized.taskId !== existing.taskId
          ) {
            throw new InvalidRepositoryInputError(
              "backtest.taskId must match the sealed holdout taskId"
            );
          }
          if (
            !sealedHoldoutWindowsOverlap(
              normalized.periodStart,
              normalized.periodEnd,
              existing.holdoutStart,
              existing.holdoutEnd
            )
          ) {
            throw new InvalidRepositoryInputError(
              "backtest period must overlap the sealed holdout window"
            );
          }

          await transaction.execute(
            sql`select set_config('vertex.sealed_holdout_id', ${existing.id}, true)`
          );

          const now = dependencies.now();
          const [backtestRow] = await transaction
            .insert(backtestResults)
            .values({
              id: dependencies.generateId(),
              ...normalized,
              createdAt: now,
            })
            .returning({ id: backtestResults.id });
          const insertedBacktest = requiredRow(backtestRow, "backtest result");

          const [updated] = await transaction
            .update(sealedHoldoutLedger)
            .set({
              status: "completed",
              resultBacktestId: insertedBacktest.id,
              verdict: input.verdict,
              verdictSummary,
              completedAt: now,
            })
            .where(
              and(
                eq(sealedHoldoutLedger.id, existing.id),
                eq(sealedHoldoutLedger.status, "consumed")
              )
            )
            .returning();

          return {
            holdout: requiredRow(updated, "completed holdout row"),
            backtestId: insertedBacktest.id,
          };
        });
      } catch (error) {
        return mapMutationError(error, "sealed holdout record result");
      }
    },

    abandon: async (input) => {
      const id = requireBoundedText(input.id, "id", 128);
      const verdictSummary = requireBoundedText(
        input.verdictSummary,
        "verdictSummary",
        SEALED_HOLDOUT_NOTES_MAX
      );

      try {
        return await withTransaction(database, async (transaction) => {
          const [existing] = await transaction
            .select()
            .from(sealedHoldoutLedger)
            .where(eq(sealedHoldoutLedger.id, id))
            .for("update")
            .limit(1);
          if (existing === undefined) return null;
          if (existing.status !== "consumed") {
            throw new SealedHoldoutNotConsumedError(
              existing.id,
              existing.status
            );
          }

          const [updated] = await transaction
            .update(sealedHoldoutLedger)
            .set({
              status: "completed",
              verdict: "abandoned",
              verdictSummary,
              completedAt: dependencies.now(),
            })
            .where(
              and(
                eq(sealedHoldoutLedger.id, existing.id),
                eq(sealedHoldoutLedger.status, "consumed")
              )
            )
            .returning();
          return requiredRow(updated, "abandoned holdout row");
        });
      } catch (error) {
        return mapMutationError(error, "sealed holdout abandon");
      }
    },

    get: async (id) => {
      requireNonBlank(id, "id");
      try {
        const [row] = await database
          .select()
          .from(sealedHoldoutLedger)
          .where(eq(sealedHoldoutLedger.id, id.trim()))
          .limit(1);
        return row ?? null;
      } catch (error) {
        return mapReadError(error, "sealed holdout get");
      }
    },

    getByScope,

    list: async (filters = {}) => {
      const limit = clampLimit(filters.limit);
      const conditions = [
        ...(filters.scope === undefined
          ? []
          : [eq(sealedHoldoutLedger.scope, filters.scope)]),
        ...(filters.status === undefined
          ? []
          : [eq(sealedHoldoutLedger.status, filters.status)]),
      ];
      try {
        return await database
          .select()
          .from(sealedHoldoutLedger)
          .where(conditions.length === 0 ? undefined : and(...conditions))
          .orderBy(
            desc(sealedHoldoutLedger.sealedAt),
            desc(sealedHoldoutLedger.id)
          )
          .limit(limit);
      } catch (error) {
        return mapReadError(error, "sealed holdout list");
      }
    },

    checkWindow: async (input) => {
      const scopeKey = requireBoundedText(input.scopeKey, "scopeKey", 128);
      const periodStart = requireIsoDate(input.periodStart, "periodStart");
      const periodEnd = requireIsoDate(input.periodEnd, "periodEnd");
      if (periodEnd < periodStart) {
        throw new InvalidRepositoryInputError(
          "periodEnd must not precede periodStart"
        );
      }
      const holdout = await getByScope(input.scope, scopeKey);
      return evaluateSealedHoldoutWindow(holdout, periodStart, periodEnd);
    },
  };
};
