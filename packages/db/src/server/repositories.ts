// What: Drizzle repositories for profiles, addresses, preferences, feature items and theme. Typed persistence errors live in repository-errors.ts.
// Used by: packages/db/src/server/index.ts (re-export), packages/api/src/server/router.ts services, packages/db/src/seeds/*.
// See: docs/debugging.md#symptom--where-to-look; packages/db/src/schema/index.ts; packages/db/src/server/client.ts#withTransaction.
import { and, desc, eq, sql } from "drizzle-orm";
import {
  createGeneratedFeatureRepositories,
  type GeneratedFeatureRepositories,
} from "../generated/repository-registry.ts";
import {
  createOrderConfirmNonceRepository,
  type OrderConfirmNonceRepository,
} from "./order-confirm-nonces.ts";
import {
  type AgentProductionRepository,
  createAgentProductionRepository,
} from "./agent-production-repository.ts";
import {
  createDailyRedeploymentRepository,
  type DailyRedeploymentRepository,
} from "./daily-redeployment-repository.ts";
import {
  type AssistantCheckpointsRepository,
  createAssistantCheckpointsRepository,
} from "./assistant-checkpoints.ts";
import {
  agentTaskEvents,
  agentTasks,
  researchPapers,
  AGENT_TASK_EVENT_LEVELS,
  AGENT_TASK_KINDS,
  AGENT_TASK_STATUSES,
  RESEARCH_PAPER_STAGES,
  type AgentLink,
  type AgentMetrics,
  type AgentTask,
  type AgentTaskEvent,
  type AgentTaskEventLevel,
  type AgentTaskKind,
  type AgentTaskStatus,
  type ResearchPaperStage,
} from "../schema/index.ts";
import {
  type AdminUsersRepository,
  createAdminUsersRepository,
} from "./admin-users-repository.ts";
import {
  createDashboardRepository,
  type DashboardRepository,
} from "./dashboard-repository.ts";
import {
  createMarketBarsRepository,
  type MarketBarsRepository,
} from "./market-bars.ts";
import {
  createMarketDailySeriesRepository,
  type MarketDailySeriesRepository,
} from "./market-daily-series.ts";
import { createOpenbbRepository, type OpenbbRepository } from "./openbb.ts";
import {
  createOpenbbFreshnessRepository,
  type OpenbbFreshnessRepository,
} from "./price-alerts/price-freshness.ts";
import {
  type BacktestRunsRepository,
  createBacktestRunsRepository,
} from "./backtest-runs.ts";
import {
  type AcademyAuditRepository,
  createAcademyAuditRepository,
} from "./academy/academy-audit.ts";
import {
  type NautilusArmAuditRepository,
  createNautilusArmAuditRepository,
} from "./arm-switch-audit.ts";
import {
  createJevVerdictLogRepository,
  type JevVerdictLogRepository,
} from "./jev-verdict-log.ts";
import {
  type AgentDurableOutcomesRepository,
  createAgentDurableOutcomesRepository,
} from "./agent-durable-outcomes.ts";
import {
  createSealedHoldoutRepository,
  type SealedHoldoutRepository,
} from "./sealed-holdout.ts";
import {
  createOrderIntentRepository,
  type OrderIntentRepository,
} from "./order-intents.ts";
import {
  createForwardDriftRepository,
  type ForwardDriftRepository,
} from "./forward-drift.ts";
import {
  createPriceAlertRepository,
  type PriceAlertRepository,
} from "./price-alerts/price-alerts.ts";
import {
  createSignalAlertRepository,
  type SignalAlertRepository,
} from "./signal-alerts.ts";
import {
  CLICK_LOG_RETENTION_DAYS,
  type ClickLogRepository,
  createClickLogRepository,
} from "./click-log.ts";
import {
  createSemanticLayerRepository,
  type SemanticLayerRepository,
} from "./semantic/semantic-layer.ts";
import {
  createResearchReportsRepository,
  type ResearchReportsRepository,
} from "./research-reports.ts";
import {
  createResearchScreenRepository,
  type ResearchScreenRepository,
} from "./research-screen.ts";
import {
  createOptionChainSnapshotsRepository,
  type OptionChainSnapshotsRepository,
} from "./option-chain-snapshots.ts";
import {
  createPaperOrdersRepository,
  type PaperOrdersRepository,
} from "./paper-orders.ts";
import {
  createViewerGrantAuditRepository,
  type ViewerGrantAuditRepository,
} from "./viewer-grant-audit.ts";
import {
  type AgentModelRunsRepository,
  createAgentModelRunsRepository,
} from "./agent-model-runs.ts";
import {
  createStrategyDefinitionsRepository,
  type StrategyDefinitionsRepository,
} from "./strategy-definitions.ts";
import {
  type AutopilotRepository,
  createAutopilotRepository,
} from "./autopilot.ts";
import {
  type AssistantActionsRepository,
  createAssistantActionsRepository,
} from "./assistant-actions.ts";
import {
  type BasketRepository,
  createBasketRepository,
} from "./basket-repository.ts";
import {
  type Breadth90Repository,
  createBreadth90Repository,
} from "./breadth-90.ts";
import {
  createGoLiveDraftsRepository,
  type GoLiveDraftsRepository,
} from "./golive-drafts.ts";
import {
  createLeveragedEtfUniverseRepository,
  type LeveragedEtfUniverseRepository,
} from "./leveraged-etf-universe.ts";
import {
  type MarketNotesRepository,
  createMarketNotesRepository,
} from "./market-notes.ts";
import {
  createPickListRepository,
  type PickListRepository,
} from "./pick-list-repository.ts";
import {
  createPlaysRepository,
  type PlaysRepository,
} from "./plays-repository.ts";
import {
  createQuantLabReadRepository,
  type QuantLabReadRepository,
} from "./quant-lab/quant-lab-read.ts";
import {
  createResearchStudyRepository,
  type ResearchStudyRepository,
} from "./research-studies.ts";
import {
  type AcademyContentRepository,
  createAcademyContentRepository,
} from "./academy/academy-content.ts";
import {
  createSectorBreadthRepository,
  type SectorBreadthRepository,
} from "./sector-breadth.ts";
import {
  createSectorRotationRepository,
  type SectorRotationRepository,
} from "./sector-rotation.ts";
import { createFlowRepository, type FlowRepository } from "./flow.ts";
import { required } from "./required.ts";
import {
  InvalidRepositoryInputError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  resolveDependencies,
  includesValue,
  mapAgentOpsReadError,
  clampLimit,
  boundedText,
  AGENT_TASK_TITLE_MAX_LENGTH,
  optionalText,
  validateAgentMetrics,
  validateAgentLinks,
  mapAgentOpsMutationError,
} from "./repositories-shared.ts";
import {
  type ProfileRepository,
  type AddressRepository,
  type UserPreferencesRepository,
  createProfileRepository,
  createAddressRepository,
  createUserPreferencesRepository,
} from "./repositories-account.ts";
import {
  type FeatureItemRepository,
  createFeatureItemRepository,
} from "./repositories-feature-items.ts";
import {
  type WatchlistRepository,
  type TodoRepository,
  createWatchlistRepository,
  createTodoRepository,
} from "./repositories-watchlist-todos.ts";
import {
  type ResearchPapersRepository,
  type BacktestResultsRepository,
  type OptimizationRunsRepository,
  createResearchPapersRepository,
  createBacktestResultsRepository,
  createOptimizationRunsRepository,
} from "./repositories-research-runs.ts";
import {
  type StrategyLibraryRepository,
  createStrategyLibraryRepository,
} from "./repositories-strategies.ts";
import {
  type DeploymentRequestsRepository,
  createDeploymentRequestsRepository,
} from "./repositories-deployments.ts";
import {
  type AssistantRepository,
  createAssistantRepository,
} from "./repositories-assistant.ts";

// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export {
  validateAgentMetrics,
  validateAgentLinks,
} from "./repositories-shared.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export type {
  UpsertProfileInput,
  OptimisticProfileInput,
  ProfileRepository,
  CreateAddressInput,
  UpdateAddressInput,
  OptimisticAddressUpdateInput,
  OptimisticAddressIdInput,
  AddressRepository,
  UpsertUserPreferencesInput,
  OptimisticUserPreferencesInput,
  UpsertUserThemeInput,
  UserThemePreference,
  UserPreferencesRepository,
} from "./repositories-account.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export {
  createProfileRepository,
  createAddressRepository,
  createUserPreferencesRepository,
} from "./repositories-account.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export type {
  FeatureMutationContext,
  CreateFeatureItemInput,
  UpdateFeatureItemInput,
  FeatureListFilters,
  FeatureItemRepository,
} from "./repositories-feature-items.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export { createFeatureItemRepository } from "./repositories-feature-items.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export type {
  WatchlistBuyZone,
  UpdateWatchlistItemInput,
  AddWatchlistSymbolsResult,
  WatchlistRepository,
  TodoInput,
  UpdateTodoInput,
  TodoRepository,
} from "./repositories-watchlist-todos.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export {
  normalizeWatchlistSymbol,
  createWatchlistRepository,
  normalizeTodoDueDate,
  normalizeTodoTags,
  createTodoRepository,
} from "./repositories-watchlist-todos.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export type {
  AddResearchPaperInput,
  UpdateResearchPaperInput,
  ResearchPapersRepository,
  BacktestResultSummary,
  BacktestResultListFilters,
  BacktestTrialReturns,
  BacktestTrialLedger,
  BacktestResultsRepository,
  OptimizationRunDetail,
  OptimizationRunSummary,
  OptimizationRunListFilters,
  OptimizationRunsRepository,
  OptimizationRunTotals,
} from "./repositories-research-runs.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export {
  createResearchPapersRepository,
  ARXIV_BASE_ID_PATTERN,
  BACKTEST_RESULTS_MAX_LISTED,
  createBacktestResultsRepository,
  OPTIMIZATION_RUNS_MAX_LISTED,
  createOptimizationRunsRepository,
} from "./repositories-research-runs.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export type {
  StrategyListFilters,
  StrategyListRow,
  StrategyLatestBacktest,
  CreateStrategyInput,
  UpdateStrategyInput,
  SaveStrategyPresetInput,
  RemoveStrategyPresetInput,
  StrategyLibraryRepository,
} from "./repositories-strategies.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export {
  STRATEGIES_MAX_LISTED,
  createStrategyLibraryRepository,
} from "./repositories-strategies.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export type {
  DeploymentRequestRow,
  DeploymentRequestListFilters,
  CreateDeploymentRequestInput,
  CreateDeploymentRequestGroupInput,
  UpdateDeploymentRequestInput,
  TransitionDeploymentRequestInput,
  DeploymentRequestsRepository,
} from "./repositories-deployments.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export {
  DEPLOYMENT_REQUESTS_MAX_LISTED,
  createDeploymentRequestsRepository,
} from "./repositories-deployments.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export type {
  AssistantUsageTotals,
  AppendAssistantMessageInput,
  ReserveAssistantRequestInput,
  AssistantRepository,
} from "./repositories-assistant.ts";
// biome-ignore lint/performance/noBarrelFile: ADR-017 pure-move split re-export preserving public module surface.
export {
  ASSISTANT_THREADS_MAX_LISTED,
  ASSISTANT_MESSAGES_MAX_LISTED,
  createAssistantRepository,
} from "./repositories-assistant.ts";

const AGENT_TASK_AGENT_MAX_LENGTH = 100;

const AGENT_TASK_SUMMARY_MAX_LENGTH = 4000;

const AGENT_EVENT_MESSAGE_MAX_LENGTH = 2000;

const AGENT_TASKS_MAX_LISTED = 200;

const AGENT_TASK_EVENTS_MAX_LISTED = 500;

const AGENT_SUMMARY_EVENTS_LISTED = 20;

export const AGENT_TERMINAL_STATUSES: readonly AgentTaskStatus[] =
  Object.freeze(["succeeded", "failed", "cancelled"]);

// Status transitions own the lifecycle timestamps; callers never set them directly.
export const agentTaskLifecycle = (
  current: Pick<AgentTask, "startedAt" | "finishedAt">,
  status: AgentTaskStatus,
  now: Date
): Pick<AgentTask, "startedAt" | "finishedAt"> => {
  if (status === "queued") return { startedAt: null, finishedAt: null };
  if (AGENT_TERMINAL_STATUSES.includes(status)) {
    return { startedAt: current.startedAt ?? null, finishedAt: now };
  }
  return { startedAt: current.startedAt ?? now, finishedAt: null };
};

export type AgentTaskListFilters = Readonly<{
  status?: AgentTaskStatus;
  kind?: AgentTaskKind;
  limit?: number;
}>;

export type CreateAgentTaskInput = Readonly<{
  kind: AgentTaskKind;
  agent: string;
  title: string;
  summary?: string | null;
  status?: AgentTaskStatus;
  metrics?: AgentMetrics;
  links?: readonly AgentLink[];
  paperId?: string | null;
}>;

export type UpdateAgentTaskInput = Readonly<{
  id: string;
  status?: AgentTaskStatus;
  title?: string;
  summary?: string | null;
  metrics?: AgentMetrics;
  links?: readonly AgentLink[];
  paperId?: string | null;
}>;

export type AppendAgentTaskEventInput = Readonly<{
  taskId: string;
  level?: AgentTaskEventLevel;
  message: string;
}>;

export type AgentTaskEventWithTask = AgentTaskEvent &
  Readonly<{ taskTitle: string; taskKind: AgentTaskKind }>;

export type AgentOpsSummary = Readonly<{
  statusCounts: Record<AgentTaskStatus, number>;
  failedLast24h: number;
  paperStageCounts: Record<ResearchPaperStage, number>;
  latestEvents: AgentTaskEventWithTask[];
}>;

export type AgentOpsRepository = Readonly<{
  summary: () => Promise<AgentOpsSummary>;
  listTasks: (filters?: AgentTaskListFilters) => Promise<AgentTask[]>;
  getTask: (
    id: string
  ) => Promise<Readonly<{ task: AgentTask; events: AgentTaskEvent[] }> | null>;
  createTask: (input: CreateAgentTaskInput) => Promise<AgentTask>;
  updateTask: (input: UpdateAgentTaskInput) => Promise<AgentTask | null>;
  appendEvent: (
    input: AppendAgentTaskEventInput
  ) => Promise<AgentTaskEvent | null>;
}>;

const zeroCounts = <T extends string>(
  keys: readonly T[]
): Record<T, number> => {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<T, number>;
};

export const createAgentOpsRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): AgentOpsRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);

  return {
    summary: async () => {
      try {
        const cutoff = new Date(
          dependencies.now().getTime() - 24 * 60 * 60 * 1000
        );
        const statusRows = await database
          .select({
            status: agentTasks.status,
            count: sql<number>`count(*)::int`,
          })
          .from(agentTasks)
          .groupBy(agentTasks.status);
        const failedRows = await database
          .select({ count: sql<number>`count(*)::int` })
          .from(agentTasks)
          .where(
            and(
              eq(agentTasks.status, "failed"),
              sql`coalesce(${agentTasks.finishedAt}, ${agentTasks.updatedAt}) >= ${cutoff.toISOString()}::timestamptz`
            )
          );
        const stageRows = await database
          .select({
            stage: researchPapers.stage,
            count: sql<number>`count(*)::int`,
          })
          .from(researchPapers)
          .groupBy(researchPapers.stage);
        const eventRows = await database
          .select({
            id: agentTaskEvents.id,
            taskId: agentTaskEvents.taskId,
            at: agentTaskEvents.at,
            level: agentTaskEvents.level,
            message: agentTaskEvents.message,
            taskTitle: agentTasks.title,
            taskKind: agentTasks.kind,
          })
          .from(agentTaskEvents)
          .innerJoin(agentTasks, eq(agentTaskEvents.taskId, agentTasks.id))
          .orderBy(desc(agentTaskEvents.at), desc(agentTaskEvents.id))
          .limit(AGENT_SUMMARY_EVENTS_LISTED);
        const statusCounts = zeroCounts(AGENT_TASK_STATUSES);
        for (const entry of statusRows) {
          if (includesValue(AGENT_TASK_STATUSES, entry.status))
            statusCounts[entry.status] = Number(entry.count);
        }
        const paperStageCounts = zeroCounts(RESEARCH_PAPER_STAGES);
        for (const entry of stageRows) {
          if (includesValue(RESEARCH_PAPER_STAGES, entry.stage))
            paperStageCounts[entry.stage] = Number(entry.count);
        }
        return {
          statusCounts,
          failedLast24h: Number(failedRows[0]?.count ?? 0),
          paperStageCounts,
          latestEvents: eventRows,
        };
      } catch (error) {
        return mapAgentOpsReadError(error, "agent summary");
      }
    },

    listTasks: async (filters = {}) => {
      if (
        filters.status !== undefined &&
        !includesValue(AGENT_TASK_STATUSES, filters.status)
      ) {
        throw new InvalidRepositoryInputError("unknown task status");
      }
      if (
        filters.kind !== undefined &&
        !includesValue(AGENT_TASK_KINDS, filters.kind)
      ) {
        throw new InvalidRepositoryInputError("unknown task kind");
      }
      const limit = clampLimit(filters.limit, 100, AGENT_TASKS_MAX_LISTED);
      const conditions = [
        ...(filters.status === undefined
          ? []
          : [eq(agentTasks.status, filters.status)]),
        ...(filters.kind === undefined
          ? []
          : [eq(agentTasks.kind, filters.kind)]),
      ];
      try {
        return await database
          .select()
          .from(agentTasks)
          .where(conditions.length === 0 ? undefined : and(...conditions))
          .orderBy(desc(agentTasks.updatedAt), desc(agentTasks.id))
          .limit(limit);
      } catch (error) {
        return mapAgentOpsReadError(error, "agent tasks");
      }
    },

    getTask: async (id) => {
      requireNonBlank(id, "id");
      try {
        const [task] = await database
          .select()
          .from(agentTasks)
          .where(eq(agentTasks.id, id))
          .limit(1);
        if (task === undefined) return null;
        const events = await database
          .select()
          .from(agentTaskEvents)
          .where(eq(agentTaskEvents.taskId, id))
          .orderBy(desc(agentTaskEvents.at), desc(agentTaskEvents.id))
          .limit(AGENT_TASK_EVENTS_MAX_LISTED);
        return { task, events };
      } catch (error) {
        return mapAgentOpsReadError(error, "agent task");
      }
    },

    createTask: async (input) => {
      if (!includesValue(AGENT_TASK_KINDS, input.kind))
        throw new InvalidRepositoryInputError("unknown task kind");
      const status = input.status ?? "queued";
      if (!includesValue(AGENT_TASK_STATUSES, status))
        throw new InvalidRepositoryInputError("unknown task status");
      const title = boundedText(
        input.title,
        "title",
        AGENT_TASK_TITLE_MAX_LENGTH
      );
      const agent = boundedText(
        input.agent,
        "agent",
        AGENT_TASK_AGENT_MAX_LENGTH
      );
      const summary =
        optionalText(input.summary, "summary", AGENT_TASK_SUMMARY_MAX_LENGTH) ??
        null;
      const metrics = validateAgentMetrics(input.metrics ?? {});
      const links = validateAgentLinks(input.links ?? []);
      const timestamp = dependencies.now();
      const lifecycle = agentTaskLifecycle(
        { startedAt: null, finishedAt: null },
        status,
        timestamp
      );
      try {
        const [task] = await database
          .insert(agentTasks)
          .values({
            id: dependencies.generateId(),
            kind: input.kind,
            agent,
            title,
            summary,
            status,
            metrics,
            links,
            paperId: input.paperId ?? null,
            createdAt: timestamp,
            updatedAt: timestamp,
            ...lifecycle,
          })
          .returning();
        return required(task, "task");
      } catch (error) {
        return mapAgentOpsMutationError(error, "agent task");
      }
    },
    updateTask: async (input) => {
      requireNonBlank(input.id, "id");
      if (
        input.status !== undefined &&
        !includesValue(AGENT_TASK_STATUSES, input.status)
      ) {
        throw new InvalidRepositoryInputError("unknown task status");
      }
      const title =
        input.title === undefined
          ? undefined
          : boundedText(input.title, "title", AGENT_TASK_TITLE_MAX_LENGTH);
      const summary = optionalText(
        input.summary,
        "summary",
        AGENT_TASK_SUMMARY_MAX_LENGTH
      );
      const metrics =
        input.metrics === undefined
          ? undefined
          : validateAgentMetrics(input.metrics);
      const links =
        input.links === undefined ? undefined : validateAgentLinks(input.links);
      if (
        [input.status, title, summary, metrics, links, input.paperId].every(
          (value) => value === undefined
        )
      ) {
        throw new InvalidRepositoryInputError(
          "task update must change at least one field"
        );
      }
      try {
        const [current] = await database
          .select({
            startedAt: agentTasks.startedAt,
            finishedAt: agentTasks.finishedAt,
            status: agentTasks.status,
          })
          .from(agentTasks)
          .where(eq(agentTasks.id, input.id))
          .limit(1);
        if (current === undefined) return null;
        const timestamp = dependencies.now();
        const lifecycle =
          input.status === undefined || input.status === current.status
            ? {}
            : agentTaskLifecycle(current, input.status, timestamp);
        const [task] = await database
          .update(agentTasks)
          .set({
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(title === undefined ? {} : { title }),
            ...(summary === undefined ? {} : { summary }),
            ...(metrics === undefined ? {} : { metrics }),
            ...(links === undefined ? {} : { links }),
            ...(input.paperId === undefined ? {} : { paperId: input.paperId }),
            ...lifecycle,
            updatedAt: timestamp,
          })
          .where(eq(agentTasks.id, input.id))
          .returning();
        return task ?? null;
      } catch (error) {
        return mapAgentOpsMutationError(error, "agent task");
      }
    },

    appendEvent: async (input) => {
      requireNonBlank(input.taskId, "taskId");
      const level = input.level ?? "info";
      if (!includesValue(AGENT_TASK_EVENT_LEVELS, level))
        throw new InvalidRepositoryInputError("unknown event level");
      const message = boundedText(
        input.message,
        "message",
        AGENT_EVENT_MESSAGE_MAX_LENGTH
      );
      try {
        const timestamp = dependencies.now();
        const touched = await database
          .update(agentTasks)
          .set({ updatedAt: timestamp })
          .where(eq(agentTasks.id, input.taskId))
          .returning({ id: agentTasks.id });
        if (touched.length === 0) return null;
        const [event] = await database
          .insert(agentTaskEvents)
          .values({
            id: dependencies.generateId(),
            taskId: input.taskId,
            at: timestamp,
            level,
            message,
          })
          .returning();
        return event ?? null;
      } catch (error) {
        return mapAgentOpsMutationError(error, "agent task event");
      }
    },
  };
};

export type Repositories = Readonly<{
  profiles: ProfileRepository;
  addresses: AddressRepository;
  userPreferences: UserPreferencesRepository;
  featureItems: FeatureItemRepository;
  adminUsers: AdminUsersRepository;
  dashboard: DashboardRepository;
  generated?: GeneratedFeatureRepositories;
  watchlist?: WatchlistRepository;
  baskets?: BasketRepository;
  pickLists?: PickListRepository;
  plays?: PlaysRepository;
  todos?: TodoRepository;
  agentOps?: AgentOpsRepository;
  researchPapers?: ResearchPapersRepository;
  backtestResults?: BacktestResultsRepository;
  optimizationRuns?: OptimizationRunsRepository;
  quantLab?: QuantLabReadRepository;
  researchStudies?: ResearchStudyRepository;
  academyContent?: AcademyContentRepository;
  flow?: FlowRepository;
  deploymentRequests?: DeploymentRequestsRepository;
  assistant?: AssistantRepository;
  strategyLibrary?: StrategyLibraryRepository;
  marketBars?: MarketBarsRepository;
  marketDailySeries?: MarketDailySeriesRepository;
  openbb?: OpenbbRepository;
  openbbFreshness?: OpenbbFreshnessRepository;
  backtestRuns?: BacktestRunsRepository;
  forwardDrift?: ForwardDriftRepository;
  agentModelRuns?: AgentModelRunsRepository;
  academyAudit?: AcademyAuditRepository;
  nautilusArmAudit?: NautilusArmAuditRepository;
  jevVerdictLog?: JevVerdictLogRepository;
  orderIntents?: OrderIntentRepository;
  strategyDefinitions?: StrategyDefinitionsRepository;
  assistantActions?: AssistantActionsRepository;
  assistantCheckpoints?: AssistantCheckpointsRepository;
  autopilot?: AutopilotRepository;
  priceAlerts?: PriceAlertRepository;
  signalAlerts?: SignalAlertRepository;
  researchReports?: ResearchReportsRepository;
  sectorBreadth?: SectorBreadthRepository;
  sectorRotation?: SectorRotationRepository;
  clickLog?: ClickLogRepository;
  semanticLayer?: SemanticLayerRepository;
  breadth90?: Breadth90Repository;
  goLiveDrafts?: GoLiveDraftsRepository;
  leveragedEtfUniverse?: LeveragedEtfUniverseRepository;
  marketNotes?: MarketNotesRepository;
  researchScreen?: ResearchScreenRepository;
  optionChainSnapshots?: OptionChainSnapshotsRepository;
  paperOrders?: PaperOrdersRepository;
  viewerGrantAudit?: ViewerGrantAuditRepository;
  sealedHoldout?: SealedHoldoutRepository;
  orderConfirmNonces?: OrderConfirmNonceRepository;
  agentProduction?: AgentProductionRepository;
  agentDurableOutcomes?: AgentDurableOutcomesRepository;
  dailyRedeployment?: DailyRedeploymentRepository;
}>;

export const createRepositories = (
  database: DatabaseExecutor,
  dependencies: RepositoryDependencies = {}
): Repositories => ({
  profiles: createProfileRepository(database, dependencies),
  addresses: createAddressRepository(database, dependencies),
  userPreferences: createUserPreferencesRepository(database, dependencies),
  featureItems: createFeatureItemRepository(database, dependencies),
  adminUsers: createAdminUsersRepository(database),
  dashboard: createDashboardRepository(database),
  generated: createGeneratedFeatureRepositories(database),
  watchlist: createWatchlistRepository(database, dependencies),
  baskets: createBasketRepository(database, dependencies),
  pickLists: createPickListRepository(database, dependencies),
  plays: createPlaysRepository(database, dependencies),
  todos: createTodoRepository(database, dependencies),
  agentOps: createAgentOpsRepository(database, dependencies),
  researchPapers: createResearchPapersRepository(database, dependencies),
  backtestResults: createBacktestResultsRepository(database, dependencies),
  optimizationRuns: createOptimizationRunsRepository(database, dependencies),
  quantLab: createQuantLabReadRepository(database),
  researchStudies: createResearchStudyRepository(database),
  academyContent: createAcademyContentRepository(database),
  flow: createFlowRepository(database),
  strategyLibrary: createStrategyLibraryRepository(database, dependencies),
  deploymentRequests: createDeploymentRequestsRepository(
    database,
    dependencies
  ),
  assistant: createAssistantRepository(database, dependencies),
  marketBars: createMarketBarsRepository(database, dependencies.now),
  marketDailySeries: createMarketDailySeriesRepository(
    database,
    dependencies.now
  ),
  openbb: createOpenbbRepository(database, dependencies.now),
  openbbFreshness: createOpenbbFreshnessRepository(database),
  backtestRuns: createBacktestRunsRepository(
    database,
    resolveDependencies(dependencies)
  ),
  forwardDrift: createForwardDriftRepository(
    database,
    resolveDependencies(dependencies)
  ),
  agentModelRuns: createAgentModelRunsRepository(
    database,
    resolveDependencies(dependencies)
  ),
  academyAudit: createAcademyAuditRepository(
    database,
    resolveDependencies(dependencies)
  ),
  nautilusArmAudit: createNautilusArmAuditRepository(
    database,
    resolveDependencies(dependencies)
  ),
  jevVerdictLog: createJevVerdictLogRepository(
    database,
    resolveDependencies(dependencies)
  ),
  orderIntents: createOrderIntentRepository(
    database,
    resolveDependencies(dependencies)
  ),
  strategyDefinitions: createStrategyDefinitionsRepository(
    database,
    resolveDependencies(dependencies)
  ),
  assistantActions: createAssistantActionsRepository(
    database,
    resolveDependencies(dependencies)
  ),
  assistantCheckpoints: createAssistantCheckpointsRepository(
    database,
    resolveDependencies(dependencies)
  ),
  autopilot: createAutopilotRepository(
    database,
    resolveDependencies(dependencies)
  ),
  priceAlerts: createPriceAlertRepository(
    database,
    resolveDependencies(dependencies)
  ),
  signalAlerts: createSignalAlertRepository(
    database,
    resolveDependencies(dependencies)
  ),
  researchReports: createResearchReportsRepository(database, dependencies.now),
  sectorBreadth: createSectorBreadthRepository(database),
  sectorRotation: createSectorRotationRepository(
    database,
    resolveDependencies(dependencies)
  ),
  clickLog: createClickLogRepository(database, {
    ...resolveDependencies(dependencies),
    retentionDays: CLICK_LOG_RETENTION_DAYS,
  }),
  semanticLayer: createSemanticLayerRepository(
    database,
    resolveDependencies(dependencies).now
  ),
  breadth90: createBreadth90Repository(
    database,
    resolveDependencies(dependencies)
  ),
  goLiveDrafts: createGoLiveDraftsRepository(
    database,
    resolveDependencies(dependencies)
  ),
  leveragedEtfUniverse: createLeveragedEtfUniverseRepository(database),
  marketNotes: createMarketNotesRepository(
    database,
    resolveDependencies(dependencies)
  ),
  researchScreen: createResearchScreenRepository(database, dependencies.now),
  optionChainSnapshots: createOptionChainSnapshotsRepository(
    database,
    dependencies.now
  ),
  paperOrders: createPaperOrdersRepository(
    database,
    resolveDependencies(dependencies)
  ),
  viewerGrantAudit: createViewerGrantAuditRepository(
    database,
    resolveDependencies(dependencies)
  ),
  sealedHoldout: createSealedHoldoutRepository(
    database,
    resolveDependencies(dependencies)
  ),
  orderConfirmNonces: createOrderConfirmNonceRepository(database),
  agentProduction: createAgentProductionRepository(
    database,
    resolveDependencies(dependencies)
  ),
  agentDurableOutcomes: createAgentDurableOutcomesRepository(
    database,
    resolveDependencies(dependencies)
  ),
  dailyRedeployment: createDailyRedeploymentRepository(
    database,
    resolveDependencies(dependencies).now
  ),
});
