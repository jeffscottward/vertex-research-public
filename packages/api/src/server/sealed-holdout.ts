import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
  SealedHoldoutAlreadyConsumedError,
  SealedHoldoutAlreadyExistsError,
  SealedHoldoutContaminatedError,
  SealedHoldoutNotConsumedError,
  type SealedHoldoutRecord,
  type SealedHoldoutRepository,
  SealedHoldoutWindowBlockedError,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type {
  SealedHoldoutCheckWindowOutput,
  SealedHoldoutOutput,
} from "../contracts/sealed-holdout.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// Sealed Final Holdout ledger guard procedures (agentOps.sealedHoldout.*).
// Operator-only via requireOperator; read procedures (get, getByScope, list, checkWindow)
// are open to read-access agent API keys and read-only agent viewers. Write procedures
// (seal, consume, recordResult, abandon) require an operator session or write-access key.
// Research only: a holdout verdict never authorizes a trade.

const api = implement(appContract).$context<ApiContext>();

type SealedHoldoutErrorFactories = Readonly<{
  FORBIDDEN: (options?: { message?: string }) => Error;
  NOT_FOUND: (options?: { message?: string }) => Error;
  VALIDATION_ERROR: (options?: { message?: string }) => Error;
  HOLDOUT_ALREADY_SEALED: (options?: { message?: string }) => Error;
  HOLDOUT_CONTAMINATED: (options?: { message?: string }) => Error;
  HOLDOUT_ALREADY_CONSUMED: (options?: { message?: string }) => Error;
  HOLDOUT_NOT_CONSUMED: (options?: { message?: string }) => Error;
  HOLDOUT_WINDOW_BLOCKED: (options?: { message?: string }) => Error;
  STORAGE_ERROR: (options?: { message?: string }) => Error;
}>;

const factories = (errors: unknown): SealedHoldoutErrorFactories =>
  errors as SealedHoldoutErrorFactories;

const repositoryFor = (
  context: ApiContext,
  errors: unknown
): SealedHoldoutRepository => {
  const repository = context.repositories.sealedHoldout;
  if (repository === undefined) {
    throw factories(errors).STORAGE_ERROR({
      message: storageNotConfiguredMessage("Sealed holdout ledger"),
    });
  }
  return repository;
};

const requireWriteAccess = (callerCanWrite: boolean, errors: unknown): void => {
  if (!callerCanWrite) {
    throw factories(errors).FORBIDDEN({
      message: "Write access required for sealed holdout mutations",
    });
  }
};

const mapSealedHoldoutError = (error: unknown, errors: unknown): never => {
  const failures = factories(errors);
  if (error instanceof InvalidRepositoryInputError) {
    throw failures.VALIDATION_ERROR({ message: error.message });
  }
  if (error instanceof SealedHoldoutAlreadyExistsError) {
    throw failures.HOLDOUT_ALREADY_SEALED({ message: error.message });
  }
  if (error instanceof SealedHoldoutContaminatedError) {
    throw failures.HOLDOUT_CONTAMINATED({ message: error.message });
  }
  if (error instanceof SealedHoldoutAlreadyConsumedError) {
    throw failures.HOLDOUT_ALREADY_CONSUMED({ message: error.message });
  }
  if (error instanceof SealedHoldoutNotConsumedError) {
    throw failures.HOLDOUT_NOT_CONSUMED({ message: error.message });
  }
  if (error instanceof SealedHoldoutWindowBlockedError) {
    throw failures.HOLDOUT_WINDOW_BLOCKED({ message: error.message });
  }
  if (error instanceof DatabasePersistenceError) {
    throw failures.STORAGE_ERROR();
  }
  throw error;
};

const toSealedHoldoutOutput = (
  row: SealedHoldoutRecord
): SealedHoldoutOutput => ({
  id: row.id,
  scope: row.scope,
  scopeKey: row.scopeKey,
  strategyId: row.strategyId ?? null,
  taskId: row.taskId ?? null,
  instruments: row.instruments,
  dataSource: row.dataSource,
  holdoutStart: row.holdoutStart,
  holdoutEnd: row.holdoutEnd,
  status: row.status,
  sealedAt: row.sealedAt,
  sealedBy: row.sealedBy,
  sealNotes: row.sealNotes ?? null,
  specHash: row.specHash ?? null,
  trialCountAtConsume: row.trialCountAtConsume ?? null,
  consumedAt: row.consumedAt ?? null,
  consumedBy: row.consumedBy ?? null,
  consumedByTaskId: row.consumedByTaskId ?? null,
  consumeNotes: row.consumeNotes ?? null,
  resultBacktestId: row.resultBacktestId ?? null,
  verdict: row.verdict ?? null,
  verdictSummary: row.verdictSummary ?? null,
  completedAt: row.completedAt ?? null,
});

const seal = api.agentOps.sealedHoldout.seal
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    requireWriteAccess(context.callerCanWrite, errors);
    const repository = repositoryFor(context, errors);
    try {
      const row = await repository.seal({
        scope: input.scope,
        scopeKey: input.scopeKey,
        instruments: input.instruments,
        dataSource: input.dataSource,
        holdoutStart: input.holdoutStart,
        holdoutEnd: input.holdoutEnd,
        sealedBy: context.principal.userId,
        sealNotes: input.sealNotes ?? null,
      });
      return toSealedHoldoutOutput(row);
    } catch (error) {
      return mapSealedHoldoutError(error, errors);
    }
  });

const consume = api.agentOps.sealedHoldout.consume
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    requireWriteAccess(context.callerCanWrite, errors);
    const repository = repositoryFor(context, errors);
    let row: SealedHoldoutRecord | null;
    try {
      row = await repository.consume({
        id: input.id,
        specHash: input.specHash,
        consumedBy: context.principal.userId,
        consumedByTaskId: input.consumedByTaskId ?? null,
        consumeNotes: input.consumeNotes ?? null,
      });
    } catch (error) {
      return mapSealedHoldoutError(error, errors);
    }
    if (row === null) throw factories(errors).NOT_FOUND();
    return toSealedHoldoutOutput(row);
  });

const recordResult = api.agentOps.sealedHoldout.recordResult
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    requireWriteAccess(context.callerCanWrite, errors);
    const repository = repositoryFor(context, errors);
    let outcome: Readonly<{
      holdout: SealedHoldoutRecord;
      backtestId: string;
    }> | null;
    try {
      outcome = await repository.recordResult({
        id: input.id,
        verdict: input.verdict,
        verdictSummary: input.verdictSummary ?? null,
        backtest: {
          taskId: input.backtest.taskId,
          paperId: input.backtest.paperId ?? null,
          strategyId: input.backtest.strategyId ?? null,
          strategy: input.backtest.strategy,
          instruments: input.backtest.instruments,
          periodStart: input.backtest.periodStart,
          periodEnd: input.backtest.periodEnd,
          dataSource: input.backtest.dataSource,
          isSplit: input.backtest.isSplit ?? null,
          metrics: input.backtest.metrics ?? {},
          equity: input.backtest.equity ?? [],
          trades: input.backtest.trades ?? [],
          folds: input.backtest.folds ?? [],
          notes: input.backtest.notes ?? null,
          runConfig: input.backtest.runConfig ?? null,
          benchmark: input.backtest.benchmark ?? null,
          ratingSeries: input.backtest.ratingSeries ?? null,
        },
      });
    } catch (error) {
      return mapSealedHoldoutError(error, errors);
    }
    if (outcome === null) throw factories(errors).NOT_FOUND();
    return {
      holdout: toSealedHoldoutOutput(outcome.holdout),
      backtestId: outcome.backtestId,
    };
  });

const abandon = api.agentOps.sealedHoldout.abandon
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    requireWriteAccess(context.callerCanWrite, errors);
    const repository = repositoryFor(context, errors);
    let row: SealedHoldoutRecord | null;
    try {
      row = await repository.abandon({
        id: input.id,
        verdictSummary: input.verdictSummary,
      });
    } catch (error) {
      return mapSealedHoldoutError(error, errors);
    }
    if (row === null) throw factories(errors).NOT_FOUND();
    return toSealedHoldoutOutput(row);
  });

const get = api.agentOps.sealedHoldout.get
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const repository = repositoryFor(context, errors);
    let row: SealedHoldoutRecord | null;
    try {
      row = await repository.get(input.id);
    } catch (error) {
      return mapSealedHoldoutError(error, errors);
    }
    if (row === null) throw factories(errors).NOT_FOUND();
    return { holdout: toSealedHoldoutOutput(row) };
  });

const getByScope = api.agentOps.sealedHoldout.getByScope
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const repository = repositoryFor(context, errors);
    try {
      const row = await repository.getByScope(input.scope, input.scopeKey);
      return { holdout: row === null ? null : toSealedHoldoutOutput(row) };
    } catch (error) {
      return mapSealedHoldoutError(error, errors);
    }
  });

const list = api.agentOps.sealedHoldout.list
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const repository = repositoryFor(context, errors);
    try {
      const rows = await repository.list({
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      });
      return { holdouts: rows.map(toSealedHoldoutOutput) };
    } catch (error) {
      return mapSealedHoldoutError(error, errors);
    }
  });

const checkWindow = api.agentOps.sealedHoldout.checkWindow
  .use(requireOperator)
  .handler(
    async ({
      context,
      input,
      errors,
    }): Promise<SealedHoldoutCheckWindowOutput> => {
      const repository = repositoryFor(context, errors);
      try {
        const result = await repository.checkWindow({
          scope: input.scope,
          scopeKey: input.scopeKey,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
        });
        return {
          allowed: result.allowed,
          reason: result.reason,
          holdout:
            result.holdout === null
              ? null
              : toSealedHoldoutOutput(result.holdout),
        };
      } catch (error) {
        return mapSealedHoldoutError(error, errors);
      }
    }
  );

export const sealedHoldoutRouter = {
  seal,
  consume,
  recordResult,
  abandon,
  get,
  getByScope,
  list,
  checkWindow,
};
