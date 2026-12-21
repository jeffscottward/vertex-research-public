// What: Drizzle repository for the strategy library.
// Used by: packages/db/src/server/repositories.ts.
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  backtestResults,
  strategies,
  strategyPresets,
  type BacktestEquityPoint,
  type Strategy,
  type StrategyKind,
  type StrategyPreset,
  type StrategyPriority,
  type StrategyStatus,
} from "../schema/index.ts";
import { required } from "./required.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import {
  STRATEGY_PRESETS_MAX,
  STRATEGY_SEARCH_MAX_LENGTH,
  StrategyInputError,
  normalizeStrategyDescription,
  normalizeStrategyExternalValidation,
  normalizeStrategyFavorite,
  normalizeStrategyKind,
  normalizeStrategyName,
  normalizeStrategyParams,
  normalizeStrategyPresetName,
  normalizeStrategyPriority,
  normalizeStrategyPresetValues,
  normalizeStrategySection,
  normalizeStrategySlug,
  normalizeStrategySourceRef,
  normalizeStrategyStatus,
  normalizeStrategyTags,
  parseStoredStrategyFields,
  slugifyStrategyName,
} from "./strategy-library.ts";
import {
  countRecordsByStatus,
  type RecordStatusCount,
} from "./record-counts.ts";
import {
  resolveDependencies,
  mapAgentOpsReadError,
  clampLimit,
  mapAgentOpsMutationError,
} from "./repositories-shared.ts";

// ---------------------------------------------------------------------------
// Strategy library (operator-owned). Field, params and preset rules live in strategy-library.ts.

export const STRATEGIES_MAX_LISTED = 500;

export type StrategyListFilters = Readonly<{
  search?: string;
  status?: StrategyStatus;
  favorite?: boolean;
  // null lists only strategies without a section.
  section?: string | null;
  // Only strategies whose tags include this tag (exact match, same rules as a stored tag).
  tag?: string;
  limit?: number;
}>;

// jsonb containment: only strategies whose tags include the tag, normalized like a stored tag.
const strategyTagCondition = (tag: string | undefined): SQL[] =>
  tag === undefined
    ? []
    : [
        sql`${strategies.tags} @> ${JSON.stringify(
          strategyInput(() => normalizeStrategyTags([tag]))
        )}::jsonb`,
      ];

export type StrategyListRow = Strategy &
  Readonly<{ presetCount: number; backtestCount: number }>;

export type StrategyLatestBacktest = Readonly<{
  strategyId: string;
  id: string;
  createdAt: Date;
  maxDrawdown: number | null;
  equity: BacktestEquityPoint[];
}>;

export type CreateStrategyInput = Readonly<{
  name: string;
  kind: StrategyKind;
  slug?: string;
  description?: string | null;
  status?: StrategyStatus;
  sourceRef?: string | null;
  tags?: readonly string[];
  favorite?: boolean;
  section?: string | null;
  params?: unknown;
  priority?: StrategyPriority;
  // A third party's claim; null (or omitted on create) means no external claim.
  externalValidation?: unknown;
}>;

export type UpdateStrategyInput = Readonly<{
  id: string;
  name?: string;
  description?: string | null;
  status?: StrategyStatus;
  sourceRef?: string | null;
  tags?: readonly string[];
  favorite?: boolean;
  section?: string | null;
  params?: unknown;
  priority?: StrategyPriority;
  // A third party's claim; null (or omitted on create) means no external claim.
  externalValidation?: unknown;
}>;

export type SaveStrategyPresetInput = Readonly<{
  strategyId: string;
  name: string;
  values: unknown;
}>;

export type RemoveStrategyPresetInput = Readonly<{
  strategyId: string;
  id: string;
}>;

export type StrategyLibraryRepository = Readonly<{
  list: (filters?: StrategyListFilters) => Promise<StrategyListRow[]>;
  get: (id: string) => Promise<Readonly<{
    strategy: StrategyListRow;
    presets: StrategyPreset[];
  }> | null>;
  create: (input: CreateStrategyInput) => Promise<Strategy>;
  // Changing params is refused while a saved preset would no longer fit them.
  update: (input: UpdateStrategyInput) => Promise<Strategy | null>;
  // Upsert by (strategy, name); null when the strategy does not exist.
  savePreset: (
    input: SaveStrategyPresetInput
  ) => Promise<StrategyPreset | null>;
  removePreset: (input: RemoveStrategyPresetInput) => Promise<boolean>;
  // Most recent linked backtest per strategy, with equity for server-side return statistics.
  latestBacktests: (
    strategyIds: readonly string[]
  ) => Promise<StrategyLatestBacktest[]>;
  /** Exact count and newest update time of every strategy, for each status. */
  countByStatus: (since: Date) => Promise<RecordStatusCount[]>;
}>;

const strategyInput = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof StrategyInputError)
      throw new InvalidRepositoryInputError(error.message);
    throw error;
  }
};

const escapeLikePattern = (value: string): string => {
  return value.replace(/[\\%_]/gu, (match) => `\\${match}`);
};

// Correlated counts use explicit aliases: Drizzle renders column interpolations unqualified in a
// single-table select, which would bind both sides of the comparison to the subquery's table.
const STRATEGY_PRESET_COUNT_SQL =
  'select count(*)::int from "strategy_presets" as "sp" where "sp"."strategy_id" = "strategies"."id"';

const STRATEGY_BACKTEST_COUNT_SQL =
  'select count(*)::int from "backtest_results" as "br" where "br"."strategy_id" = "strategies"."id"';

// priority and external_validation are parsed on every read: a stored value that does not parse
// is a storage error, never silently dropped.
const storedStrategy = <T extends Strategy>(row: T): T => {
  try {
    return { ...row, ...parseStoredStrategyFields(row) };
  } catch (error) {
    if (error instanceof StrategyInputError)
      throw new DatabasePersistenceError(
        `strategy ${row.id} read (stored ${error.message})`
      );
    throw error;
  }
};

const withStrategyCounts = (
  row: Strategy & Readonly<{ presetCount: unknown; backtestCount: unknown }>
): StrategyListRow => {
  return {
    ...storedStrategy(row),
    presetCount: Number(row.presetCount ?? 0),
    backtestCount: Number(row.backtestCount ?? 0),
  };
};

export const createStrategyLibraryRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): StrategyLibraryRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);
  const strategyListColumns = {
    ...getTableColumns(strategies),
    presetCount: sql<number>`(${sql.raw(STRATEGY_PRESET_COUNT_SQL)})`,
    backtestCount: sql<number>`(${sql.raw(STRATEGY_BACKTEST_COUNT_SQL)})`,
  };

  return {
    countByStatus: async (since) => {
      try {
        return await countRecordsByStatus(database, {
          since,
          status: strategies.status,
          table: strategies,
          time: strategies.updatedAt,
          timeColumn: strategies.updatedAt,
        });
      } catch (error) {
        return mapAgentOpsReadError(error, "strategy counts");
      }
    },

    list: async (filters = {}) => {
      const limit = clampLimit(
        filters.limit,
        STRATEGIES_MAX_LISTED,
        STRATEGIES_MAX_LISTED
      );
      const status =
        filters.status === undefined
          ? undefined
          : strategyInput(() => normalizeStrategyStatus(filters.status));
      const section = strategyInput(() =>
        normalizeStrategySection(filters.section)
      );
      const search = (filters.search ?? "").trim();
      if (search.length > STRATEGY_SEARCH_MAX_LENGTH) {
        throw new InvalidRepositoryInputError(
          `search must not exceed ${STRATEGY_SEARCH_MAX_LENGTH} characters`
        );
      }
      const pattern = `%${escapeLikePattern(search)}%`;
      const conditions = [
        ...(search === ""
          ? []
          : [
              required(
                or(
                  ilike(strategies.name, pattern),
                  ilike(strategies.slug, pattern),
                  ilike(strategies.description, pattern),
                  sql`${strategies.tags}::text ilike ${pattern}`
                ),
                "orWhere( ilike(strategies.name, pattern), ilike(strategies.slug, pattern), il..."
              ),
            ]),
        ...(status === undefined ? [] : [eq(strategies.status, status)]),
        ...(filters.favorite === undefined
          ? []
          : [eq(strategies.favorite, filters.favorite)]),
        ...(section === undefined
          ? []
          : [
              section === null
                ? isNull(strategies.section)
                : eq(strategies.section, section),
            ]),
        ...strategyTagCondition(filters.tag),
      ];
      try {
        const rows = await database
          .select(strategyListColumns)
          .from(strategies)
          .where(conditions.length === 0 ? undefined : and(...conditions))
          // High priority first, before the limit, so a limited list never cuts a high-priority row.
          .orderBy(
            sql`case when ${strategies.priority} = 'high' then 0 else 1 end`,
            desc(strategies.updatedAt),
            desc(strategies.id)
          )
          .limit(limit);
        return rows.map(withStrategyCounts);
      } catch (error) {
        return mapAgentOpsReadError(error, "strategies");
      }
    },

    get: async (id) => {
      requireNonBlank(id, "id");
      try {
        const [row] = await database
          .select(strategyListColumns)
          .from(strategies)
          .where(eq(strategies.id, id))
          .limit(1);
        if (row === undefined) return null;
        const presets = await database
          .select()
          .from(strategyPresets)
          .where(eq(strategyPresets.strategyId, id))
          .orderBy(asc(strategyPresets.name), asc(strategyPresets.id))
          .limit(STRATEGY_PRESETS_MAX);
        return { strategy: withStrategyCounts(row), presets };
      } catch (error) {
        return mapAgentOpsReadError(error, "strategy");
      }
    },

    create: async (input) => {
      const values = strategyInput(() => {
        const name = normalizeStrategyName(input.name);
        return {
          name,
          slug:
            input.slug === undefined
              ? slugifyStrategyName(name)
              : normalizeStrategySlug(input.slug),
          kind: normalizeStrategyKind(input.kind),
          status:
            input.status === undefined
              ? ("idea" as StrategyStatus)
              : normalizeStrategyStatus(input.status),
          description: normalizeStrategyDescription(input.description) ?? null,
          sourceRef: normalizeStrategySourceRef(input.sourceRef) ?? null,
          tags: normalizeStrategyTags(input.tags ?? []),
          favorite:
            input.favorite === undefined
              ? false
              : normalizeStrategyFavorite(input.favorite),
          section: normalizeStrategySection(input.section) ?? null,
          params: normalizeStrategyParams(input.params ?? []),
          priority:
            input.priority === undefined
              ? ("normal" as StrategyPriority)
              : normalizeStrategyPriority(input.priority),
          externalValidation:
            normalizeStrategyExternalValidation(input.externalValidation) ??
            null,
        };
      });
      const timestamp = dependencies.now();
      try {
        const [row] = await database
          .insert(strategies)
          .values({
            id: dependencies.generateId(),
            ...values,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();
        return storedStrategy(required(row, "row"));
      } catch (error) {
        return mapAgentOpsMutationError(error, "strategy");
      }
    },
    update: async (input) => {
      requireNonBlank(input.id, "id");
      const changes = strategyInput(() => ({
        ...(input.name === undefined
          ? {}
          : { name: normalizeStrategyName(input.name) }),
        ...(input.description === undefined
          ? {}
          : {
              description:
                normalizeStrategyDescription(input.description) ?? null,
            }),
        ...(input.status === undefined
          ? {}
          : { status: normalizeStrategyStatus(input.status) }),
        ...(input.sourceRef === undefined
          ? {}
          : { sourceRef: normalizeStrategySourceRef(input.sourceRef) ?? null }),
        ...(input.tags === undefined
          ? {}
          : { tags: normalizeStrategyTags(input.tags) }),
        ...(input.favorite === undefined
          ? {}
          : { favorite: normalizeStrategyFavorite(input.favorite) }),
        ...(input.section === undefined
          ? {}
          : { section: normalizeStrategySection(input.section) ?? null }),
        ...(input.params === undefined
          ? {}
          : { params: normalizeStrategyParams(input.params) }),
        ...(input.priority === undefined
          ? {}
          : { priority: normalizeStrategyPriority(input.priority) }),
        ...(input.externalValidation === undefined
          ? {}
          : {
              externalValidation:
                normalizeStrategyExternalValidation(input.externalValidation) ??
                null,
            }),
      }));
      if (Object.keys(changes).length === 0) {
        throw new InvalidRepositoryInputError(
          "strategy update must change at least one field"
        );
      }
      try {
        return await withTransaction(database, async (transaction) => {
          const [current] = await transaction
            .select({ id: strategies.id })
            .from(strategies)
            .where(eq(strategies.id, input.id))
            .limit(1)
            .for("update");
          if (current === undefined) return null;
          const params = changes.params;
          if (params !== undefined) {
            const presets = await transaction
              .select({
                name: strategyPresets.name,
                values: strategyPresets.values,
              })
              .from(strategyPresets)
              .where(eq(strategyPresets.strategyId, input.id));
            for (const preset of presets) {
              try {
                normalizeStrategyPresetValues(preset.values, params);
              } catch (error) {
                if (error instanceof StrategyInputError) {
                  throw new InvalidRepositoryInputError(
                    `preset ${preset.name} no longer fits these params (${error.message}); update or delete it first`
                  );
                }
                throw error;
              }
            }
          }
          const [row] = await transaction
            .update(strategies)
            .set({ ...changes, updatedAt: dependencies.now() })
            .where(eq(strategies.id, input.id))
            .returning();
          return row === undefined ? null : storedStrategy(row);
        });
      } catch (error) {
        return mapAgentOpsMutationError(error, "strategy");
      }
    },

    savePreset: async (input) => {
      requireNonBlank(input.strategyId, "strategyId");
      const name = strategyInput(() => normalizeStrategyPresetName(input.name));
      try {
        return await withTransaction(database, async (transaction) => {
          const [strategy] = await transaction
            .select({ params: strategies.params })
            .from(strategies)
            .where(eq(strategies.id, input.strategyId))
            .limit(1)
            .for("update");
          if (strategy === undefined) return null;
          const values = strategyInput(() =>
            normalizeStrategyPresetValues(input.values, strategy.params ?? [])
          );
          const existing = await transaction
            .select({ name: strategyPresets.name })
            .from(strategyPresets)
            .where(eq(strategyPresets.strategyId, input.strategyId));
          if (
            existing.length >= STRATEGY_PRESETS_MAX &&
            !existing.some((row) => row.name === name)
          ) {
            throw new InvalidRepositoryInputError(
              `a strategy may have at most ${STRATEGY_PRESETS_MAX} presets`
            );
          }
          const timestamp = dependencies.now();
          const [preset] = await transaction
            .insert(strategyPresets)
            .values({
              id: dependencies.generateId(),
              strategyId: input.strategyId,
              name,
              values,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .onConflictDoUpdate({
              target: [strategyPresets.strategyId, strategyPresets.name],
              set: { values, updatedAt: timestamp },
            })
            .returning();
          return preset ?? null;
        });
      } catch (error) {
        return mapAgentOpsMutationError(error, "strategy preset");
      }
    },

    removePreset: async (input) => {
      requireNonBlank(input.strategyId, "strategyId");
      requireNonBlank(input.id, "id");
      try {
        const removed = await database
          .delete(strategyPresets)
          .where(
            and(
              eq(strategyPresets.id, input.id),
              eq(strategyPresets.strategyId, input.strategyId)
            )
          )
          .returning({ id: strategyPresets.id });
        return removed.length > 0;
      } catch (error) {
        return mapAgentOpsMutationError(error, "strategy preset");
      }
    },

    latestBacktests: async (strategyIds) => {
      const ids = [...new Set(strategyIds)].filter(
        (id) => id.trim().length > 0
      );
      if (ids.length === 0) return [];
      try {
        const rows = await database
          .selectDistinctOn([backtestResults.strategyId], {
            strategyId: backtestResults.strategyId,
            id: backtestResults.id,
            createdAt: backtestResults.createdAt,
            maxDrawdown: backtestResults.maxDrawdown,
            equity: backtestResults.equity,
          })
          .from(backtestResults)
          .where(inArray(backtestResults.strategyId, ids))
          .orderBy(
            backtestResults.strategyId,
            desc(backtestResults.createdAt),
            desc(backtestResults.id)
          );
        return rows.flatMap((row) => {
          return row.strategyId === null
            ? []
            : [
                {
                  ...row,
                  strategyId: row.strategyId,
                  equity: row.equity ?? [],
                },
              ];
        });
      } catch (error) {
        return mapAgentOpsReadError(error, "strategy backtests");
      }
    },
  };
};
