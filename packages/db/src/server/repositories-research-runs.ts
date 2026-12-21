// What: Drizzle repositories for research papers, backtest results, and optimization runs.
// Used by: packages/db/src/server/repositories.ts.
import { and, asc, desc, eq, getTableColumns, ne, or, sql } from "drizzle-orm";
import {
  backtestResults,
  optimizationRuns,
  researchPapers,
  strategies,
  RESEARCH_PAPER_KINDS,
  RESEARCH_PAPER_STAGES,
  RESEARCH_PAPER_VERDICTS,
  type AgentMetrics,
  type BacktestResult,
  type OptimizationRun,
  type ResearchPaper,
  type ResearchPaperKind,
  type ResearchPaperStage,
  type ResearchPaperVerdict,
} from "../schema/index.ts";
import { required } from "./required.ts";
import {
  InvalidRepositoryInputError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  BacktestResultInputError,
  normalizeBacktestResult,
  type BacktestResultDraft,
  type NormalizedBacktestResult,
} from "./backtest-results.ts";
import {
  OptimizationRunInputError,
  normalizeOptimizationRun,
  type NormalizedOptimizationRun,
  type OptimizationRunDraft,
} from "./optimization-runs.ts";
import {
  resolveDependencies,
  mapAgentOpsReadError,
  boundedText,
  AGENT_TASK_TITLE_MAX_LENGTH,
  optionalText,
  AGENT_LINK_URL_MAX_LENGTH,
  isSafeAgentLinkUrl,
  includesValue,
  mapAgentOpsMutationError,
  validateAgentMetrics,
  clampLimit,
} from "./repositories-shared.ts";

const RESEARCH_PAPER_TEXT_MAX_LENGTH = 4000;

const RESEARCH_PAPERS_MAX_LISTED = 500;

export type AddResearchPaperInput = Readonly<{
  title: string;
  sourceUrl?: string | null;
  authors?: string | null;
  year?: number | null;
  identifier?: string | null;
  kind?: ResearchPaperKind;
  stage?: ResearchPaperStage;
  notes?: string | null;
}>;

export type UpdateResearchPaperInput = Readonly<{
  id: string;
  stage?: ResearchPaperStage;
  verdict?: ResearchPaperVerdict;
  blockers?: string | null;
  notes?: string | null;
  reportedMetrics?: AgentMetrics;
  reproducedMetrics?: AgentMetrics;
}>;

export type ResearchPapersRepository = Readonly<{
  list: () => Promise<ResearchPaper[]>;
  add: (input: AddResearchPaperInput) => Promise<ResearchPaper>;
  update: (input: UpdateResearchPaperInput) => Promise<ResearchPaper | null>;
  // Rows whose identifier is arXiv:<baseId> or arXiv:<baseId>v<n>, oldest first.
  findByArxivId: (baseId: string) => Promise<ResearchPaper[]>;
}>;

export const createResearchPapersRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): ResearchPapersRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);

  return {
    list: async () => {
      try {
        return await database
          .select()
          .from(researchPapers)
          .orderBy(asc(researchPapers.createdAt), asc(researchPapers.id))
          .limit(RESEARCH_PAPERS_MAX_LISTED);
      } catch (error) {
        return mapAgentOpsReadError(error, "research papers");
      }
    },

    add: async (input) => {
      const title = boundedText(
        input.title,
        "title",
        AGENT_TASK_TITLE_MAX_LENGTH
      );
      const sourceUrl =
        optionalText(input.sourceUrl, "sourceUrl", AGENT_LINK_URL_MAX_LENGTH) ??
        null;
      if (sourceUrl !== null && !isSafeAgentLinkUrl(sourceUrl)) {
        throw new InvalidRepositoryInputError("sourceUrl must be http(s)");
      }
      const kind = input.kind ?? "paper";
      if (!includesValue(RESEARCH_PAPER_KINDS, kind))
        throw new InvalidRepositoryInputError("unknown paper kind");
      const stage = input.stage ?? "queued";
      if (!includesValue(RESEARCH_PAPER_STAGES, stage))
        throw new InvalidRepositoryInputError("unknown paper stage");
      const notes =
        optionalText(input.notes, "notes", RESEARCH_PAPER_TEXT_MAX_LENGTH) ??
        null;
      if (
        input.year !== undefined &&
        input.year !== null &&
        !(
          Number.isInteger(input.year) &&
          input.year >= 1900 &&
          input.year <= 2100
        )
      ) {
        throw new InvalidRepositoryInputError(
          "year must be between 1900 and 2100"
        );
      }
      const timestamp = dependencies.now();
      try {
        const [paper] = await database
          .insert(researchPapers)
          .values({
            id: dependencies.generateId(),
            title,
            sourceUrl,
            authors: optionalText(input.authors, "authors", 500) ?? null,
            year: input.year ?? null,
            identifier:
              optionalText(input.identifier, "identifier", 200) ?? null,
            kind,
            stage,
            notes,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();
        return required(paper, "paper");
      } catch (error) {
        return mapAgentOpsMutationError(error, "research paper");
      }
    },
    update: async (input) => {
      requireNonBlank(input.id, "id");
      if (
        input.stage !== undefined &&
        !includesValue(RESEARCH_PAPER_STAGES, input.stage)
      ) {
        throw new InvalidRepositoryInputError("unknown paper stage");
      }
      if (
        input.verdict !== undefined &&
        !includesValue(RESEARCH_PAPER_VERDICTS, input.verdict)
      ) {
        throw new InvalidRepositoryInputError("unknown paper verdict");
      }
      const blockers = optionalText(
        input.blockers,
        "blockers",
        RESEARCH_PAPER_TEXT_MAX_LENGTH
      );
      const notes = optionalText(
        input.notes,
        "notes",
        RESEARCH_PAPER_TEXT_MAX_LENGTH
      );
      const reportedMetrics =
        input.reportedMetrics === undefined
          ? undefined
          : validateAgentMetrics(input.reportedMetrics, "reportedMetrics");
      const reproducedMetrics =
        input.reproducedMetrics === undefined
          ? undefined
          : validateAgentMetrics(input.reproducedMetrics, "reproducedMetrics");
      if (
        [
          input.stage,
          input.verdict,
          blockers,
          notes,
          reportedMetrics,
          reproducedMetrics,
        ].every((value) => value === undefined)
      ) {
        throw new InvalidRepositoryInputError(
          "paper update must change at least one field"
        );
      }
      try {
        const [paper] = await database
          .update(researchPapers)
          .set({
            ...(input.stage === undefined ? {} : { stage: input.stage }),
            ...(input.verdict === undefined ? {} : { verdict: input.verdict }),
            ...(blockers === undefined ? {} : { blockers }),
            ...(notes === undefined ? {} : { notes }),
            ...(reportedMetrics === undefined ? {} : { reportedMetrics }),
            ...(reproducedMetrics === undefined ? {} : { reproducedMetrics }),
            updatedAt: dependencies.now(),
          })
          .where(eq(researchPapers.id, input.id))
          .returning();
        return paper ?? null;
      } catch (error) {
        return mapAgentOpsMutationError(error, "research paper");
      }
    },

    findByArxivId: async (baseId) => {
      if (!ARXIV_BASE_ID_PATTERN.test(baseId))
        throw new InvalidRepositoryInputError(
          "baseId must be an arXiv identifier without version"
        );
      try {
        return await database
          .select()
          .from(researchPapers)
          .where(
            or(
              eq(researchPapers.identifier, `arXiv:${baseId}`),
              sql`${researchPapers.identifier} ~ ${`^arXiv:${baseId.replaceAll(".", "\\.")}v[0-9]+$`}`
            )
          )
          .orderBy(asc(researchPapers.createdAt), asc(researchPapers.id))
          .limit(10);
      } catch (error) {
        return mapAgentOpsReadError(error, "research papers");
      }
    },
  };
};

// New-style (2402.05272) or old-style (hep-th/9901001) arXiv identifiers without version.
export const ARXIV_BASE_ID_PATTERN =
  /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})$/;

// ---------------------------------------------------------------------------
// Backtest results (agent-reported; drawdown derived from equity at write time).

export const BACKTEST_RESULTS_MAX_LISTED = 200;

export type BacktestResultSummary = Omit<
  BacktestResult,
  | "equity"
  | "drawdown"
  | "trades"
  | "folds"
  | "runConfig"
  | "benchmark"
  | "ratingSeries"
> &
  Readonly<{
    pointCount: number;
    foldCount: number;
  }>;

export type BacktestResultListFilters = Readonly<{
  taskId?: string;
  paperId?: string;
  strategyId?: string;
  limit?: number;
}>;

// Per-period simple-return summary of one backtest's equity series, computed in the database.
export type BacktestTrialReturns = Readonly<{
  id: string;
  returns: number;
  meanReturn: number | null;
  stdReturn: number | null;
  firstT: string | null;
  lastT: string | null;
}>;

// The trial ledger of one backtest: every result for its strategy (or, without a strategy,
// its ledger task). total counts all of them; others holds the newest other results only.
export type BacktestTrialLedger = Readonly<{
  scope: "strategy" | "task";
  key: string;
  total: number;
  others: BacktestTrialReturns[];
}>;

// Bounds the per-view cost: each sampled result's equity series is expanded once
// (about 0.3 s for 49 results of 5000 points on the test Postgres).
const BACKTEST_TRIAL_LEDGER_SAMPLE = 49;

export type BacktestResultsRepository = Readonly<{
  record: (input: BacktestResultDraft) => Promise<BacktestResult>;
  list: (
    filters?: BacktestResultListFilters
  ) => Promise<BacktestResultSummary[]>;
  get: (id: string) => Promise<BacktestResult | null>;
  trialLedger: (
    backtest: Readonly<{
      id: string;
      strategyId: string | null;
      taskId: string;
    }>
  ) => Promise<BacktestTrialLedger>;
}>;

export const createBacktestResultsRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): BacktestResultsRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);
  // One pass over a stored equity series: mean and sample standard deviation of
  // equity[i] / equity[i - 1] - 1, plus the first and last timestamps.
  const trialReturnStats = sql<{
    returns: number;
    mean: number | null;
    sd: number | null;
    firstT: string | null;
    lastT: string | null;
  }>`(
  select json_build_object(
    'returns', count(r), 'mean', avg(r), 'sd', stddev_samp(r),
    'firstT', max(t) filter (where ordinality = 1),
    'lastT', max(t) filter (where ordinality = points)
  )
  from (
    select e.value ->> 't' as t, e.ordinality, count(*) over () as points,
      (e.value ->> 'equity')::float8
        / nullif(lag((e.value ->> 'equity')::float8) over (order by e.ordinality), 0) - 1 as r
    from jsonb_array_elements(${backtestResults.equity}) with ordinality as e(value, ordinality)
  ) as trial_returns
)`;

  return {
    record: async (input) => {
      let normalized: NormalizedBacktestResult;
      try {
        normalized = normalizeBacktestResult(input);
      } catch (error) {
        if (error instanceof BacktestResultInputError)
          throw new InvalidRepositoryInputError(error.message);
        throw error;
      }
      try {
        const [row] = await database
          .insert(backtestResults)
          .values({
            id: dependencies.generateId(),
            ...normalized,
            createdAt: dependencies.now(),
          })
          .returning();
        return required(row, "row");
      } catch (error) {
        return mapAgentOpsMutationError(error, "backtest result");
      }
    },

    list: async (filters = {}) => {
      const limit = clampLimit(filters.limit, 100, BACKTEST_RESULTS_MAX_LISTED);
      const conditions = [
        ...(filters.taskId === undefined
          ? []
          : [eq(backtestResults.taskId, filters.taskId)]),
        ...(filters.paperId === undefined
          ? []
          : [eq(backtestResults.paperId, filters.paperId)]),
        ...(filters.strategyId === undefined
          ? []
          : [eq(backtestResults.strategyId, filters.strategyId)]),
      ];
      try {
        return await database
          .select({
            id: backtestResults.id,
            taskId: backtestResults.taskId,
            paperId: backtestResults.paperId,
            strategyId: backtestResults.strategyId,
            strategy: backtestResults.strategy,
            instruments: backtestResults.instruments,
            periodStart: backtestResults.periodStart,
            periodEnd: backtestResults.periodEnd,
            dataSource: backtestResults.dataSource,
            isSplit: backtestResults.isSplit,
            metrics: backtestResults.metrics,
            maxDrawdown: backtestResults.maxDrawdown,
            tradeCount: backtestResults.tradeCount,
            notes: backtestResults.notes,
            createdAt: backtestResults.createdAt,
            pointCount: sql<number>`jsonb_array_length(${backtestResults.equity})::int`,
            foldCount: sql<number>`jsonb_array_length(${backtestResults.folds})::int`,
          })
          .from(backtestResults)
          .where(conditions.length === 0 ? undefined : and(...conditions))
          .orderBy(desc(backtestResults.createdAt), desc(backtestResults.id))
          .limit(limit);
      } catch (error) {
        return mapAgentOpsReadError(error, "backtest results");
      }
    },
    get: async (id) => {
      requireNonBlank(id, "id");
      try {
        const [row] = await database
          .select()
          .from(backtestResults)
          .where(eq(backtestResults.id, id))
          .limit(1);
        return row ?? null;
      } catch (error) {
        return mapAgentOpsReadError(error, "backtest result");
      }
    },
    trialLedger: async (backtest) => {
      requireNonBlank(backtest.id, "id");
      const scope =
        backtest.strategyId === null
          ? ({ scope: "task", key: backtest.taskId } as const)
          : ({ scope: "strategy", key: backtest.strategyId } as const);
      const inScope =
        scope.scope === "strategy"
          ? eq(backtestResults.strategyId, scope.key)
          : eq(backtestResults.taskId, scope.key);
      try {
        const [counted] = await database
          .select({ total: sql<number>`count(*)::int` })
          .from(backtestResults)
          .where(inScope);
        const rows = await database
          .select({
            id: backtestResults.id,
            stats: trialReturnStats,
          })
          .from(backtestResults)
          .where(and(inScope, ne(backtestResults.id, backtest.id)))
          .orderBy(desc(backtestResults.createdAt), desc(backtestResults.id))
          .limit(BACKTEST_TRIAL_LEDGER_SAMPLE);
        return {
          ...scope,
          total: required(counted, "count").total,
          others: rows.map((row) => ({
            id: row.id,
            returns: Number(row.stats.returns),
            meanReturn: row.stats.mean,
            stdReturn: row.stats.sd,
            firstT: row.stats.firstT,
            lastT: row.stats.lastT,
          })),
        };
      } catch (error) {
        return mapAgentOpsReadError(error, "backtest trial ledger");
      }
    },
  };
};

// ---------------------------------------------------------------------------
// Optimization runs (agent-recorded optimizer output; importance and profiles are derived on read).

export const OPTIMIZATION_RUNS_MAX_LISTED = 200;

export type OptimizationRunDetail = OptimizationRun &
  Readonly<{ strategyName: string | null }>;

export type OptimizationRunSummary = Omit<
  OptimizationRunDetail,
  "trials" | "folds" | "paretoFront" | "oos" | "marketRanking"
> &
  Readonly<{
    storedTrialCount: number;
    foldCount: number;
    paretoCount: number;
  }>;

export type OptimizationRunListFilters = Readonly<{
  taskId?: string;
  strategyId?: string;
  limit?: number;
}>;

export type OptimizationRunsRepository = Readonly<{
  record: (input: OptimizationRunDraft) => Promise<OptimizationRunDetail>;
  list: (
    filters?: OptimizationRunListFilters
  ) => Promise<OptimizationRunSummary[]>;
  get: (id: string) => Promise<OptimizationRunDetail | null>;
  /** Exact totals of all stored runs: the run count, the stored trial count, the newest creation time. */
  totals: () => Promise<OptimizationRunTotals>;
}>;

export type OptimizationRunTotals = Readonly<{
  count: number;
  newestAt: Date | null;
  trialCount: number;
}>;

export const createOptimizationRunsRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): OptimizationRunsRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);
  const {
    trials,
    folds,
    paretoFront,
    oos: _oos,
    marketRanking: _marketRanking,
    ...summaryColumns
  } = getTableColumns(optimizationRuns);

  return {
    record: async (input) => {
      let normalized: NormalizedOptimizationRun;
      try {
        normalized = normalizeOptimizationRun(input);
      } catch (error) {
        if (error instanceof OptimizationRunInputError)
          throw new InvalidRepositoryInputError(error.message);
        throw error;
      }
      try {
        const [row] = await database
          .insert(optimizationRuns)
          .values({
            id: dependencies.generateId(),
            ...normalized,
            createdAt: dependencies.now(),
          })
          .returning();
        let strategyName: string | null = null;
        if (normalized.strategyId !== null) {
          const [strategy] = await database
            .select({ name: strategies.name })
            .from(strategies)
            .where(eq(strategies.id, normalized.strategyId))
            .limit(1);
          strategyName = strategy?.name ?? null;
        }
        return { ...required(row, "row"), strategyName };
      } catch (error) {
        return mapAgentOpsMutationError(error, "optimization run");
      }
    },

    list: async (filters = {}) => {
      const limit = clampLimit(
        filters.limit,
        100,
        OPTIMIZATION_RUNS_MAX_LISTED
      );
      const conditions = [
        ...(filters.taskId === undefined
          ? []
          : [eq(optimizationRuns.taskId, filters.taskId)]),
        ...(filters.strategyId === undefined
          ? []
          : [eq(optimizationRuns.strategyId, filters.strategyId)]),
      ];
      try {
        return await database
          .select({
            ...summaryColumns,
            strategyName: strategies.name,
            storedTrialCount: sql<number>`jsonb_array_length(${trials})::int`,
            foldCount: sql<number>`jsonb_array_length(${folds})::int`,
            paretoCount: sql<number>`jsonb_array_length(${paretoFront})::int`,
          })
          .from(optimizationRuns)
          .leftJoin(strategies, eq(optimizationRuns.strategyId, strategies.id))
          .where(conditions.length === 0 ? undefined : and(...conditions))
          .orderBy(desc(optimizationRuns.createdAt), desc(optimizationRuns.id))
          .limit(limit);
      } catch (error) {
        return mapAgentOpsReadError(error, "optimization runs");
      }
    },
    get: async (id) => {
      requireNonBlank(id, "id");
      try {
        const [row] = await database
          .select({
            ...getTableColumns(optimizationRuns),
            strategyName: strategies.name,
          })
          .from(optimizationRuns)
          .leftJoin(strategies, eq(optimizationRuns.strategyId, strategies.id))
          .where(eq(optimizationRuns.id, id))
          .limit(1);
        return row === undefined
          ? null
          : { ...row, strategyName: row.strategyName ?? null };
      } catch (error) {
        return mapAgentOpsReadError(error, "optimization run");
      }
    },
    totals: async () => {
      try {
        const [row] = await database
          .select({
            count: sql<number>`count(*)::int`,
            newestAt:
              sql<Date | null>`max(${optimizationRuns.createdAt})`.mapWith(
                optimizationRuns.createdAt
              ),
            trialCount: sql<number>`coalesce(sum(jsonb_array_length(${trials})), 0)::int`,
          })
          .from(optimizationRuns);
        // An aggregate without GROUP BY returns exactly one row.
        return {
          count: Number(row?.count ?? 0),
          newestAt: row?.newestAt ?? null,
          trialCount: Number(row?.trialCount ?? 0),
        };
      } catch (error) {
        return mapAgentOpsReadError(error, "optimization run totals");
      }
    },
  };
};
