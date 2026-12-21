// What: Drizzle repository for strategy deployment requests.
// Used by: packages/db/src/server/repositories.ts.
import { and, desc, eq, getTableColumns } from "drizzle-orm";
import {
  deploymentRequests,
  strategies,
  strategyPresets,
  type DeploymentRequest,
  type DeploymentRequestStatus,
} from "../schema/index.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import { StrategyInputError } from "./strategy-library.ts";
import {
  countRecordsByStatus,
  type RecordStatusCount,
} from "./record-counts.ts";
import {
  DeploymentRequestInputError,
  DeploymentRequestStateError,
  DEPLOYMENT_REQUEST_ACTIONS,
  checkDeploymentParamsFit,
  checkDeploymentTransition,
  normalizeDeploymentLimits,
  normalizeDeploymentNote,
  normalizeDeploymentOptions,
  normalizeDeploymentStatus,
  normalizeDeploymentSymbol,
  normalizeDeploymentTimeframe,
  resolveDeploymentOptionsEdit,
  resolveDeploymentParams,
  type DeploymentRequestAction,
} from "./deployment-requests.ts";
import {
  resolveDependencies,
  mapAgentOpsReadError,
  clampLimit,
  mapAgentOpsMutationError,
} from "./repositories-shared.ts";

// ---------------------------------------------------------------------------
// Paper deployment requests (operator-owned records only). Field, limit, params and lifecycle rules
// live in deployment-requests.ts. Nothing here starts, routes or submits anything: there is no
// execution transport, and an approval is a recorded human decision, not an execution grant.

const DEPLOYMENT_REQUESTS_DEFAULT_LISTED = 100;

export const DEPLOYMENT_REQUESTS_MAX_LISTED = 200;

export type DeploymentRequestRow = DeploymentRequest &
  Readonly<{
    strategySlug: string;
    strategyName: string;
    presetName: string | null;
  }>;

export type DeploymentRequestListFilters = Readonly<{
  status?: DeploymentRequestStatus;
  strategyId?: string;
  limit?: number;
}>;

export type CreateDeploymentRequestInput = Readonly<{
  strategyId: string;
  presetId?: string | null;
  // Explicit values layered over the strategy defaults and the preset's values.
  params?: unknown;
  symbol: string;
  timeframe: string;
  limits: unknown;
  // Optional options block; null or absent is the old format.
  options?: unknown;
  requestedBy: string;
}>;

// One draft per symbol with the same fields; options.group must list exactly these symbols.
export type CreateDeploymentRequestGroupInput = Readonly<
  Omit<CreateDeploymentRequestInput, "symbol" | "options"> & {
    symbols: readonly string[];
    options: unknown;
  }
>;

export type UpdateDeploymentRequestInput = Readonly<{
  id: string;
  presetId?: string | null;
  params?: unknown;
  symbol?: string;
  timeframe?: string;
  limits?: unknown;
  // null removes the options block; undefined keeps the stored one.
  options?: unknown;
}>;

export type TransitionDeploymentRequestInput = Readonly<{
  id: string;
  action: DeploymentRequestAction;
  actorId: string;
  note?: string | null;
  // approve only: must equal the strategy slug.
  confirmSlug?: string;
}>;

export type DeploymentRequestsRepository = Readonly<{
  list: (
    filters?: DeploymentRequestListFilters
  ) => Promise<DeploymentRequestRow[]>;
  get: (id: string) => Promise<DeploymentRequestRow | null>;
  // null when the strategy does not exist.
  create: (
    input: CreateDeploymentRequestInput
  ) => Promise<DeploymentRequestRow | null>;
  // One draft per symbol in one transaction (all or nothing), in the order of input.symbols;
  // null when the strategy does not exist.
  createGroup: (
    input: CreateDeploymentRequestGroupInput
  ) => Promise<DeploymentRequestRow[] | null>;
  // Drafts only; null when the request does not exist.
  update: (
    input: UpdateDeploymentRequestInput
  ) => Promise<DeploymentRequestRow | null>;
  // submit, approve, reject or withdraw; null when the request does not exist.
  transition: (
    input: TransitionDeploymentRequestInput
  ) => Promise<DeploymentRequestRow | null>;
  /** Exact count and newest update time of every request, for each status. */
  countByStatus: (since: Date) => Promise<RecordStatusCount[]>;
}>;

const deploymentInput = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (
      error instanceof DeploymentRequestInputError ||
      error instanceof StrategyInputError
    ) {
      throw new InvalidRepositoryInputError(error.message);
    }
    throw error;
  }
};

const readDeploymentRequests = (database: DatabaseExecutor) => {
  const deploymentRequestColumns = {
    ...getTableColumns(deploymentRequests),
    strategySlug: strategies.slug,
    strategyName: strategies.name,
    presetName: strategyPresets.name,
  };
  return database
    .select(deploymentRequestColumns)
    .from(deploymentRequests)
    .innerJoin(strategies, eq(deploymentRequests.strategyId, strategies.id))
    .leftJoin(
      strategyPresets,
      eq(deploymentRequests.presetId, strategyPresets.id)
    );
};

const readDeploymentRequest = async (
  database: DatabaseExecutor,
  id: string
): Promise<DeploymentRequestRow | null> => {
  const [row] = await readDeploymentRequests(database)
    .where(eq(deploymentRequests.id, id))
    .limit(1);
  return row ?? null;
};

const presetValuesFor = async (
  database: DatabaseExecutor,
  strategyId: string,
  presetId: string
): Promise<unknown> => {
  const [preset] = await database
    .select({ values: strategyPresets.values })
    .from(strategyPresets)
    .where(
      and(
        eq(strategyPresets.id, presetId),
        eq(strategyPresets.strategyId, strategyId)
      )
    )
    .limit(1);
  if (preset === undefined)
    throw new InvalidRepositoryInputError(
      "presetId is not a preset of this strategy"
    );
  return preset.values;
};

export const createDeploymentRequestsRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): DeploymentRequestsRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);

  return {
    countByStatus: async (since) => {
      try {
        return await countRecordsByStatus(database, {
          since,
          status: deploymentRequests.status,
          table: deploymentRequests,
          time: deploymentRequests.updatedAt,
          timeColumn: deploymentRequests.updatedAt,
        });
      } catch (error) {
        return mapAgentOpsReadError(error, "deployment request counts");
      }
    },
    list: async (filters = {}) => {
      const limit = clampLimit(
        filters.limit,
        DEPLOYMENT_REQUESTS_DEFAULT_LISTED,
        DEPLOYMENT_REQUESTS_MAX_LISTED
      );
      const status =
        filters.status === undefined
          ? undefined
          : deploymentInput(() => normalizeDeploymentStatus(filters.status));
      const conditions = [
        ...(status === undefined
          ? []
          : [eq(deploymentRequests.status, status)]),
        ...(filters.strategyId === undefined
          ? []
          : [eq(deploymentRequests.strategyId, filters.strategyId)]),
      ];
      try {
        return await readDeploymentRequests(database)
          .where(conditions.length === 0 ? undefined : and(...conditions))
          .orderBy(
            desc(deploymentRequests.createdAt),
            desc(deploymentRequests.id)
          )
          .limit(limit);
      } catch (error) {
        return mapAgentOpsReadError(error, "deployment requests");
      }
    },

    get: async (id) => {
      requireNonBlank(id, "id");
      try {
        return await readDeploymentRequest(database, id);
      } catch (error) {
        return mapAgentOpsReadError(error, "deployment request");
      }
    },
    create: async (input) => {
      requireNonBlank(input.strategyId, "strategyId");
      requireNonBlank(input.requestedBy, "requestedBy");
      const fields = deploymentInput(() => ({
        symbol: normalizeDeploymentSymbol(input.symbol),
        timeframe: normalizeDeploymentTimeframe(input.timeframe),
        limits: normalizeDeploymentLimits(input.limits),
        options: normalizeDeploymentOptions(
          input.options,
          normalizeDeploymentSymbol(input.symbol)
        ),
      }));
      const presetId = input.presetId ?? null;
      try {
        return await withTransaction(database, async (transaction) => {
          const [strategy] = await transaction
            .select({ params: strategies.params })
            .from(strategies)
            .where(eq(strategies.id, input.strategyId))
            .limit(1);
          if (strategy === undefined) return null;
          const presetValues =
            presetId === null
              ? undefined
              : await presetValuesFor(transaction, input.strategyId, presetId);
          const params = deploymentInput(() =>
            resolveDeploymentParams(
              strategy.params ?? [],
              presetValues,
              input.params
            )
          );
          const timestamp = dependencies.now();
          const id = dependencies.generateId();
          await transaction.insert(deploymentRequests).values({
            id,
            strategyId: input.strategyId,
            presetId,
            params,
            ...fields,
            mode: "paper",
            status: "draft",
            requestedBy: input.requestedBy,
            createdAt: timestamp,
            updatedAt: timestamp,
          });
          return await readDeploymentRequest(transaction, id);
        });
      } catch (error) {
        return mapAgentOpsMutationError(error, "deployment request");
      }
    },

    createGroup: async (input) => {
      requireNonBlank(input.strategyId, "strategyId");
      requireNonBlank(input.requestedBy, "requestedBy");
      const requests = deploymentInput(() => {
        const timeframe = normalizeDeploymentTimeframe(input.timeframe);
        const limits = normalizeDeploymentLimits(input.limits);
        const symbols = input.symbols.map(normalizeDeploymentSymbol);
        return symbols.map((symbol) => {
          const options = normalizeDeploymentOptions(input.options, symbol);
          if (
            options === null ||
            options.group === null ||
            options.group.symbols.length !== symbols.length ||
            options.group.symbols.some((entry, at) => entry !== symbols[at])
          ) {
            throw new DeploymentRequestInputError(
              "options.group.symbols must list exactly the symbols of the group, without repeats"
            );
          }
          return { symbol, timeframe, limits, options };
        });
      });
      const presetId = input.presetId ?? null;
      try {
        return await withTransaction(database, async (transaction) => {
          const [strategy] = await transaction
            .select({ params: strategies.params })
            .from(strategies)
            .where(eq(strategies.id, input.strategyId))
            .limit(1);
          if (strategy === undefined) return null;
          const presetValues =
            presetId === null
              ? undefined
              : await presetValuesFor(transaction, input.strategyId, presetId);
          const params = deploymentInput(() =>
            resolveDeploymentParams(
              strategy.params ?? [],
              presetValues,
              input.params
            )
          );
          const timestamp = dependencies.now();
          const values = requests.map((fields) => ({
            id: dependencies.generateId(),
            strategyId: input.strategyId,
            presetId,
            params,
            ...fields,
            mode: "paper" as const,
            status: "draft" as const,
            requestedBy: input.requestedBy,
            createdAt: timestamp,
            updatedAt: timestamp,
          }));
          // One statement in one transaction: every row is written or none is.
          await transaction.insert(deploymentRequests).values(values);
          const rows: DeploymentRequestRow[] = [];
          for (const { id } of values) {
            const row = await readDeploymentRequest(transaction, id);
            if (row === null)
              throw new DatabasePersistenceError(
                "deployment request group could not be read back"
              );
            rows.push(row);
          }
          return rows;
        });
      } catch (error) {
        return mapAgentOpsMutationError(error, "deployment request");
      }
    },

    update: async (input) => {
      requireNonBlank(input.id, "id");
      const changes = deploymentInput(() => ({
        ...(input.symbol === undefined
          ? {}
          : { symbol: normalizeDeploymentSymbol(input.symbol) }),
        ...(input.timeframe === undefined
          ? {}
          : { timeframe: normalizeDeploymentTimeframe(input.timeframe) }),
        ...(input.limits === undefined
          ? {}
          : { limits: normalizeDeploymentLimits(input.limits) }),
      }));
      if (
        Object.keys(changes).length === 0 &&
        input.options === undefined &&
        input.params === undefined &&
        input.presetId === undefined
      ) {
        throw new InvalidRepositoryInputError(
          "deployment request update must change at least one field"
        );
      }
      try {
        return await withTransaction(database, async (transaction) => {
          const [current] = await transaction
            .select({
              status: deploymentRequests.status,
              strategyId: deploymentRequests.strategyId,
              symbol: deploymentRequests.symbol,
              options: deploymentRequests.options,
            })
            .from(deploymentRequests)
            .where(eq(deploymentRequests.id, input.id))
            .limit(1)
            .for("update");
          if (current === undefined) return null;
          if (current.status !== "draft") {
            throw new DeploymentRequestStateError(
              `Only draft requests can be edited; this request is ${current.status}`
            );
          }
          const [strategy] = await transaction
            .select({ params: strategies.params })
            .from(strategies)
            .where(eq(strategies.id, current.strategyId))
            .limit(1);
          const schema = strategy?.params ?? [];
          const presetId =
            input.presetId === undefined ? undefined : (input.presetId ?? null);
          const presetValues =
            presetId === undefined || presetId === null
              ? undefined
              : await presetValuesFor(
                  transaction,
                  current.strategyId,
                  presetId
                );
          // Explicit params replace the stored map (defaults fill gaps); a new preset alone re-applies its values.
          const params =
            input.params === undefined
              ? presetValues === undefined
                ? undefined
                : deploymentInput(() =>
                    resolveDeploymentParams(schema, presetValues)
                  )
              : deploymentInput(() =>
                  resolveDeploymentParams(schema, input.params)
                );
          // undefined keeps the stored block; a changed symbol re-checks it (a group must contain it).
          const options = deploymentInput(() =>
            resolveDeploymentOptionsEdit(
              { options: input.options, symbol: changes.symbol },
              current
            )
          );
          await transaction
            .update(deploymentRequests)
            .set({
              ...changes,
              ...(options === undefined ? {} : { options }),
              ...(presetId === undefined ? {} : { presetId }),
              ...(params === undefined ? {} : { params }),
              updatedAt: dependencies.now(),
            })
            .where(
              and(
                eq(deploymentRequests.id, input.id),
                eq(deploymentRequests.status, "draft")
              )
            );
          return await readDeploymentRequest(transaction, input.id);
        });
      } catch (error) {
        return mapAgentOpsMutationError(error, "deployment request");
      }
    },

    transition: async (input) => {
      requireNonBlank(input.id, "id");
      requireNonBlank(input.actorId, "actorId");
      if (
        !(DEPLOYMENT_REQUEST_ACTIONS as readonly string[]).includes(
          input.action
        )
      ) {
        throw new InvalidRepositoryInputError(
          `action must be one of ${DEPLOYMENT_REQUEST_ACTIONS.join(", ")}`
        );
      }
      const decides = input.action === "approve" || input.action === "reject";
      const note = deploymentInput(() =>
        normalizeDeploymentNote(input.note, input.action === "reject")
      );
      if (!decides && note !== null) {
        throw new InvalidRepositoryInputError(
          "note applies only when approving or rejecting"
        );
      }
      try {
        return await withTransaction(database, async (transaction) => {
          const [current] = await transaction
            .select({
              status: deploymentRequests.status,
              strategyId: deploymentRequests.strategyId,
              params: deploymentRequests.params,
              symbol: deploymentRequests.symbol,
              options: deploymentRequests.options,
            })
            .from(deploymentRequests)
            .where(eq(deploymentRequests.id, input.id))
            .limit(1)
            .for("update");
          if (current === undefined) return null;
          const next = checkDeploymentTransition(input.action, current.status);
          if (input.action === "submit" || input.action === "approve") {
            const [strategy] = await transaction
              .select({ slug: strategies.slug, params: strategies.params })
              .from(strategies)
              .where(eq(strategies.id, current.strategyId))
              .limit(1);
            if (
              input.action === "approve" &&
              (input.confirmSlug ?? "").trim() !== strategy?.slug
            ) {
              throw new InvalidRepositoryInputError(
                `type the strategy slug ${strategy?.slug ?? ""} to approve`
              );
            }
            deploymentInput(() =>
              checkDeploymentParamsFit(strategy?.params ?? [], current.params)
            );
            // A stored options block that breaks a rule (above the max-loss ceiling) is never
            // submitted or approved.
            deploymentInput(() =>
              normalizeDeploymentOptions(current.options, current.symbol)
            );
          }
          const timestamp = dependencies.now();
          await transaction
            .update(deploymentRequests)
            .set({
              status: next,
              updatedAt: timestamp,
              ...(input.action === "submit" ? { requestedAt: timestamp } : {}),
              ...(decides
                ? {
                    decidedBy: input.actorId,
                    decidedAt: timestamp,
                    decisionNote: note,
                  }
                : {}),
            })
            .where(
              and(
                eq(deploymentRequests.id, input.id),
                eq(deploymentRequests.status, current.status)
              )
            );
          return await readDeploymentRequest(transaction, input.id);
        });
      } catch (error) {
        return mapAgentOpsMutationError(error, "deployment request");
      }
    },
  };
};
