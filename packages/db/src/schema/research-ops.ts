// What: research papers, agent operations tasks/events, strategy library/presets/revisions, backtests, model runs, optimizations, paper deployment requests, and forward drift monitors.
// Used by: packages/db/src/schema/index.ts, packages/db/src/server/.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { DeploymentRequestOptions } from "../server/deployment-requests.ts";
import { users } from "./auth-core.ts";
import type { MarketBarTimeframe } from "./market-signals.ts";
import { utcTimestamp } from "./timestamp.ts";

// Workspace-scoped agent operations ledger and research paper library.
// Single-operator fund: rows are not owned by a user; any authenticated session reads and writes.
export const AGENT_TASK_KINDS = [
  "research",
  "paper",
  "strategy",
  "backtest",
  "forward_test",
  "optimization",
  "deployment",
  "data",
  "ops",
] as const;

export const AGENT_TASK_STATUSES = [
  "queued",
  "running",
  "needs_review",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export const AGENT_TASK_EVENT_LEVELS = ["info", "warn", "error"] as const;

export const RESEARCH_PAPER_KINDS = ["paper", "article"] as const;

export const RESEARCH_PAPER_STAGES = [
  "queued",
  "ingested",
  "spec_extracted",
  "implemented",
  "backtested",
  "forward_tested",
  "verdict",
] as const;

export const RESEARCH_PAPER_VERDICTS = [
  "pending",
  "promising",
  "inconclusive",
  "rejected",
] as const;

export type AgentTaskKind = (typeof AGENT_TASK_KINDS)[number];

export type AgentTaskStatus = (typeof AGENT_TASK_STATUSES)[number];

export type AgentTaskEventLevel = (typeof AGENT_TASK_EVENT_LEVELS)[number];

export type ResearchPaperKind = (typeof RESEARCH_PAPER_KINDS)[number];

export type ResearchPaperStage = (typeof RESEARCH_PAPER_STAGES)[number];

export type ResearchPaperVerdict = (typeof RESEARCH_PAPER_VERDICTS)[number];

export type AgentMetrics = Record<string, number | string>;

export interface AgentLink {
  label: string;
  url: string;
}

export const researchPapers = pgTable(
  "research_papers",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    authors: text("authors"),
    year: integer("year"),
    sourceUrl: text("source_url"),
    identifier: text("identifier"),
    kind: text("kind").$type<ResearchPaperKind>().default("paper").notNull(),
    stage: text("stage")
      .$type<ResearchPaperStage>()
      .default("queued")
      .notNull(),
    verdict: text("verdict")
      .$type<ResearchPaperVerdict>()
      .default("pending")
      .notNull(),
    blockers: text("blockers"),
    notes: text("notes"),
    reportedMetrics: jsonb("reported_metrics")
      .$type<AgentMetrics>()
      .default({})
      .notNull(),
    reproducedMetrics: jsonb("reproduced_metrics")
      .$type<AgentMetrics>()
      .default({})
      .notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("research_papers_identifier_unique_idx").on(table.identifier),
    index("research_papers_stage_updated_idx").on(
      table.stage,
      table.updatedAt.desc()
    ),
    check(
      "research_papers_title_check",
      sql`char_length(trim(${table.title})) between 1 and 300`
    ),
    check(
      "research_papers_kind_check",
      sql`${table.kind} in ('paper', 'article')`
    ),
    check(
      "research_papers_stage_check",
      sql`${table.stage} in ('queued', 'ingested', 'spec_extracted', 'implemented', 'backtested', 'forward_tested', 'verdict')`
    ),
    check(
      "research_papers_verdict_check",
      sql`${table.verdict} in ('pending', 'promising', 'inconclusive', 'rejected')`
    ),
    check(
      "research_papers_year_check",
      sql`${table.year} is null or ${table.year} between 1900 and 2100`
    ),
    check(
      "research_papers_text_check",
      sql`(${table.authors} is null or char_length(${table.authors}) <= 500) and (${table.sourceUrl} is null or char_length(${table.sourceUrl}) <= 2000) and (${table.identifier} is null or char_length(${table.identifier}) <= 200) and (${table.blockers} is null or char_length(${table.blockers}) <= 4000) and (${table.notes} is null or char_length(${table.notes}) <= 4000)`
    ),
    check(
      "research_papers_metrics_check",
      sql`jsonb_typeof(${table.reportedMetrics}) = 'object' and jsonb_typeof(${table.reproducedMetrics}) = 'object' and octet_length(${table.reportedMetrics}::text) <= 8192 and octet_length(${table.reproducedMetrics}::text) <= 8192`
    ),
  ]
);

export const agentTasks = pgTable(
  "agent_tasks",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<AgentTaskKind>().notNull(),
    agent: text("agent").notNull(),
    title: text("title").notNull(),
    summary: text("summary"),
    status: text("status").$type<AgentTaskStatus>().default("queued").notNull(),
    metrics: jsonb("metrics").$type<AgentMetrics>().default({}).notNull(),
    links: jsonb("links").$type<AgentLink[]>().default([]).notNull(),
    paperId: text("paper_id").references(() => researchPapers.id, {
      onDelete: "set null",
    }),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    startedAt: utcTimestamp("started_at"),
    finishedAt: utcTimestamp("finished_at"),
  },
  (table) => [
    index("agent_tasks_status_updated_idx").on(
      table.status,
      table.updatedAt.desc()
    ),
    index("agent_tasks_kind_updated_idx").on(
      table.kind,
      table.updatedAt.desc()
    ),
    index("agent_tasks_updated_idx").on(table.updatedAt.desc()),
    index("agent_tasks_paper_idx").on(table.paperId),
    check(
      "agent_tasks_kind_check",
      sql`${table.kind} in ('research', 'paper', 'strategy', 'backtest', 'forward_test', 'optimization', 'deployment', 'data', 'ops')`
    ),
    check(
      "agent_tasks_status_check",
      sql`${table.status} in ('queued', 'running', 'needs_review', 'blocked', 'succeeded', 'failed', 'cancelled')`
    ),
    check(
      "agent_tasks_agent_check",
      sql`char_length(trim(${table.agent})) between 1 and 100`
    ),
    check(
      "agent_tasks_title_check",
      sql`char_length(trim(${table.title})) between 1 and 300`
    ),
    check(
      "agent_tasks_summary_check",
      sql`${table.summary} is null or char_length(${table.summary}) <= 4000`
    ),
    check(
      "agent_tasks_metrics_check",
      sql`jsonb_typeof(${table.metrics}) = 'object' and octet_length(${table.metrics}::text) <= 8192`
    ),
    check(
      "agent_tasks_links_check",
      sql`jsonb_typeof(${table.links}) = 'array' and jsonb_array_length(${table.links}) <= 20 and octet_length(${table.links}::text) <= 8192`
    ),
  ]
);

export const agentTaskEvents = pgTable(
  "agent_task_events",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTasks.id, { onDelete: "cascade" }),
    at: utcTimestamp("at").defaultNow().notNull(),
    level: text("level").$type<AgentTaskEventLevel>().default("info").notNull(),
    message: text("message").notNull(),
  },
  (table) => [
    index("agent_task_events_task_at_idx").on(table.taskId, table.at.desc()),
    index("agent_task_events_at_idx").on(table.at.desc()),
    check(
      "agent_task_events_level_check",
      sql`${table.level} in ('info', 'warn', 'error')`
    ),
    check(
      "agent_task_events_message_check",
      sql`char_length(trim(${table.message})) between 1 and 2000`
    ),
  ]
);

// Operator strategy library (single-operator fund; rows carry no owner). A strategy names research
// code by a repository-relative source reference; params is a typed schema, presets are named values.
export const STRATEGY_KINDS = ["python", "native", "external"] as const;

export const STRATEGY_STATUSES = [
  "idea",
  "researching",
  "backtested",
  "paper",
  "live_candidate",
  "retired",
] as const;

export const STRATEGY_PARAM_TYPES = [
  "integer",
  "decimal",
  "boolean",
  "choice",
] as const;

export type StrategyKind = (typeof STRATEGY_KINDS)[number];

export type StrategyStatus = (typeof STRATEGY_STATUSES)[number];

export type StrategyParamType = (typeof STRATEGY_PARAM_TYPES)[number];

export type StrategyParamValue = number | boolean | string;

// min/max/step apply to integer and decimal only; options to choice only.
export interface StrategyParam {
  name: string;
  type: StrategyParamType;
  title: string;
  default: StrategyParamValue;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

export type StrategyPresetValues = Record<string, StrategyParamValue>;

// high lists a strategy first inside every library sort.
export const STRATEGY_PRIORITIES = ["normal", "high"] as const;

export type StrategyPriority = (typeof STRATEGY_PRIORITIES)[number];

// A third party's published claim about a strategy (source, claimed method, claimed metrics).
// Non-null is the single source of the label "Externally pre-validated"; it never means
// validated by Vertex. null means no external claim.
export interface StrategyExternalValidationMetric {
  label: string;
  value: string;
}

export interface StrategyExternalValidation {
  sourceUrl: string;
  sourceTitle: string;
  sourceAuthor: string;
  publishedOn: string;
  claimedMethod: string;
  claimedMetrics: StrategyExternalValidationMetric[];
}

export const strategies = pgTable(
  "strategies",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    kind: text("kind").$type<StrategyKind>().notNull(),
    status: text("status").$type<StrategyStatus>().default("idea").notNull(),
    sourceRef: text("source_ref"),
    tags: jsonb("tags").$type<string[]>().default([]).notNull(),
    favorite: boolean("favorite").default(false).notNull(),
    section: text("section"),
    params: jsonb("params").$type<StrategyParam[]>().default([]).notNull(),
    priority: text("priority")
      .$type<StrategyPriority>()
      .default("normal")
      .notNull(),
    externalValidation: jsonb(
      "external_validation"
    ).$type<StrategyExternalValidation>(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("strategies_slug_unique_idx").on(table.slug),
    index("strategies_updated_idx").on(table.updatedAt.desc()),
    index("strategies_section_idx").on(table.section),
    check(
      "strategies_slug_check",
      sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${table.slug}) <= 80`
    ),
    check(
      "strategies_name_check",
      sql`char_length(trim(${table.name})) between 1 and 200`
    ),
    check(
      "strategies_kind_check",
      sql`${table.kind} in ('python', 'native', 'external')`
    ),
    check(
      "strategies_status_check",
      sql`${table.status} in ('idea', 'researching', 'backtested', 'paper', 'live_candidate', 'retired')`
    ),
    check(
      "strategies_text_check",
      sql`(${table.description} is null or char_length(${table.description}) <= 2000) and (${table.sourceRef} is null or char_length(${table.sourceRef}) between 1 and 300) and (${table.section} is null or char_length(trim(${table.section})) between 1 and 80)`
    ),
    check(
      "strategies_json_check",
      sql`jsonb_typeof(${table.tags}) = 'array' and jsonb_array_length(${table.tags}) <= 20 and octet_length(${table.tags}::text) <= 2048 and jsonb_typeof(${table.params}) = 'array' and jsonb_array_length(${table.params}) <= 60 and octet_length(${table.params}::text) <= 65536`
    ),
    check(
      "strategies_priority_check",
      sql`${table.priority} in ('normal', 'high')`
    ),
    check(
      "strategies_external_validation_check",
      sql`${table.externalValidation} is null or jsonb_typeof(${table.externalValidation}) = 'object'`
    ),
  ]
);

export const strategyPresets = pgTable(
  "strategy_presets",
  {
    id: text("id").primaryKey(),
    strategyId: text("strategy_id")
      .notNull()
      .references(() => strategies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    values: jsonb("values").$type<StrategyPresetValues>().default({}).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("strategy_presets_strategy_name_unique_idx").on(
      table.strategyId,
      table.name
    ),
    check(
      "strategy_presets_name_check",
      sql`char_length(trim(${table.name})) between 1 and 80`
    ),
    check(
      "strategy_presets_values_check",
      sql`jsonb_typeof(${table.values}) = 'object' and octet_length(${table.values}::text) <= 16384`
    ),
  ]
);

// Backtest results reported by agents against a ledger task. Values are agent-reported, not verified.
// drawdown and max_drawdown are derived server-side from equity; clients cannot supply them.
export interface BacktestEquityPoint {
  t: string;
  equity: number;
}

export interface BacktestDrawdownPoint {
  t: string;
  drawdown: number;
}

// Optional trade fields: stop and target prices, commission paid, a regime label and the traded symbol.
export interface BacktestTrade {
  entry_t: string;
  exit_t: string;
  side: "long" | "short";
  qty: number;
  entry_px: number;
  exit_px: number;
  pnl: number;
  sl?: number;
  tp?: number;
  commission?: number;
  regime?: string;
  symbol?: string;
}

export interface BacktestFold {
  label: string;
  train_start: string;
  train_end: string;
  test_start: string;
  test_end: string;
  metrics: AgentMetrics;
}

export interface BacktestSplitWindow {
  start: string;
  end: string;
  metrics: AgentMetrics;
}

export interface BacktestIsSplit {
  in_sample: BacktestSplitWindow;
  out_of_sample: BacktestSplitWindow;
}

export type BacktestFillModel = "bar" | "tick" | "l2";

// Run assumptions reported with the result. Every field is optional; units are account currency or percent.
export interface BacktestRunConfig {
  initialCapital?: number;
  commissionPerContract?: number;
  commissionPerTrade?: number;
  commissionPercent?: number;
  slippagePercent?: number;
  timeframe?: string;
  fillModel?: BacktestFillModel;
  leverage?: number;
  // Backtest engine and version that produced the result, e.g. "nautilus-trader-1.227.0".
  engine?: string;
}

// Benchmark equity on the same timestamps as the strategy equity (for alpha/beta).
export interface BacktestBenchmark {
  label: string;
  points: BacktestEquityPoint[];
}

// Agent rating decisions replayed on read against stored daily bars. Research stance labels only; a rating
// never authorizes, creates or sizes an order. rating null marks a failed or unparseable run.
export const BACKTEST_RATING_VALUES = [
  "buy",
  "overweight",
  "hold",
  "underweight",
  "sell",
] as const;

export type BacktestRating = (typeof BACKTEST_RATING_VALUES)[number];

export interface BacktestRatingDecision {
  date: string;
  rating: BacktestRating | null;
  runId?: string | null;
}

export interface BacktestRatingSeries {
  costBps: number;
  decisions: BacktestRatingDecision[];
  symbol: string;
  timeframe: string;
}

export const backtestResults = pgTable(
  "backtest_results",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTasks.id, { onDelete: "cascade" }),
    paperId: text("paper_id").references(() => researchPapers.id, {
      onDelete: "set null",
    }),
    strategyId: text("strategy_id").references(() => strategies.id, {
      onDelete: "set null",
    }),
    strategy: text("strategy").notNull(),
    instruments: text("instruments").notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    dataSource: text("data_source").notNull(),
    isSplit: jsonb("is_split").$type<BacktestIsSplit>(),
    metrics: jsonb("metrics").$type<AgentMetrics>().default({}).notNull(),
    equity: jsonb("equity")
      .$type<BacktestEquityPoint[]>()
      .default([])
      .notNull(),
    drawdown: jsonb("drawdown")
      .$type<BacktestDrawdownPoint[]>()
      .default([])
      .notNull(),
    maxDrawdown: doublePrecision("max_drawdown"),
    trades: jsonb("trades").$type<BacktestTrade[]>().default([]).notNull(),
    tradeCount: integer("trade_count").default(0).notNull(),
    folds: jsonb("folds").$type<BacktestFold[]>().default([]).notNull(),
    notes: text("notes"),
    runConfig: jsonb("run_config").$type<BacktestRunConfig>(),
    benchmark: jsonb("benchmark").$type<BacktestBenchmark>(),
    ratingSeries: jsonb("rating_series").$type<BacktestRatingSeries>(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("backtest_results_created_idx").on(table.createdAt.desc()),
    index("backtest_results_task_idx").on(table.taskId, table.createdAt.desc()),
    index("backtest_results_paper_idx").on(table.paperId),
    index("backtest_results_strategy_idx").on(
      table.strategyId,
      table.createdAt.desc()
    ),
    check(
      "backtest_results_text_check",
      sql`char_length(trim(${table.strategy})) between 1 and 200 and char_length(trim(${table.instruments})) between 1 and 500 and char_length(trim(${table.dataSource})) between 1 and 300 and (${table.notes} is null or char_length(${table.notes}) <= 4000)`
    ),
    check(
      "backtest_results_period_check",
      sql`${table.periodStart} <= ${table.periodEnd}`
    ),
    check(
      "backtest_results_json_check",
      sql`jsonb_typeof(${table.metrics}) = 'object' and octet_length(${table.metrics}::text) <= 8192 and (${table.isSplit} is null or (jsonb_typeof(${table.isSplit}) = 'object' and octet_length(${table.isSplit}::text) <= 32768)) and jsonb_typeof(${table.equity}) = 'array' and jsonb_array_length(${table.equity}) <= 5000 and jsonb_typeof(${table.drawdown}) = 'array' and jsonb_array_length(${table.drawdown}) = jsonb_array_length(${table.equity}) and jsonb_typeof(${table.trades}) = 'array' and jsonb_array_length(${table.trades}) <= 2000 and ${table.tradeCount} = jsonb_array_length(${table.trades}) and jsonb_typeof(${table.folds}) = 'array' and jsonb_array_length(${table.folds}) <= 100 and octet_length(${table.folds}::text) <= 524288`
    ),
    check(
      "backtest_results_max_drawdown_check",
      sql`${table.maxDrawdown} is null or (${table.maxDrawdown} <= 0 and ${table.maxDrawdown} > -1)`
    ),
    check(
      "backtest_results_extras_check",
      sql`(${table.runConfig} is null or (jsonb_typeof(${table.runConfig}) = 'object' and octet_length(${table.runConfig}::text) <= 2048)) and (${table.benchmark} is null or (jsonb_typeof(${table.benchmark}) = 'object' and octet_length(${table.benchmark}::text) <= 524288))`
    ),
    check(
      "backtest_results_rating_series_check",
      sql`${table.ratingSeries} is null or (jsonb_typeof(${table.ratingSeries}) = 'object' and octet_length(${table.ratingSeries}::text) <= 65536)`
    ),
  ]
);

// Quant Lab (migration 0043): SSRN paper captures and frozen strategy specs. Research records only;
// nothing reads them to start, route or submit orders. Written through server/quant-lab-store.ts.
// A capture is unique by DOI and Crossref deposit time (version); a spec is unique by its SHA-256.
export const paperCaptures = pgTable(
  "paper_captures",
  {
    id: text("id").primaryKey(),
    paperId: text("paper_id")
      .notNull()
      .references(() => researchPapers.id, { onDelete: "cascade" }),
    doi: text("doi").notNull(),
    ssrnId: text("ssrn_id").notNull(),
    version: text("version").notNull(),
    topic: text("topic").notNull(),
    title: text("title").notNull(),
    authors: jsonb("authors").$type<string[]>().default([]).notNull(),
    posted: text("posted"),
    abstract: text("abstract"),
    url: text("url").notNull(),
    metadataSource: text("metadata_source").notNull(),
    pdfStatus: text("pdf_status").notNull(),
    pdfSha256: text("pdf_sha256"),
    pdfBytes: integer("pdf_bytes"),
    pdfSourceUrl: text("pdf_source_url"),
    capturedAt: utcTimestamp("captured_at").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("paper_captures_doi_version_unique_idx").on(
      table.doi,
      table.version
    ),
    index("paper_captures_paper_idx").on(table.paperId),
    check(
      "paper_captures_text_check",
      sql`${table.doi} ~ '^10\\.2139/ssrn\\.[0-9]+$' and ${table.ssrnId} ~ '^[0-9]+$' and char_length(${table.version}) between 1 and 120 and char_length(trim(${table.topic})) between 1 and 200 and char_length(trim(${table.title})) between 1 and 300 and (${table.abstract} is null or char_length(${table.abstract}) <= 10000) and char_length(${table.url}) <= 2000 and (${table.pdfSourceUrl} is null or char_length(${table.pdfSourceUrl}) <= 2000)`
    ),
    check(
      "paper_captures_pdf_check",
      sql`(${table.pdfStatus} = 'retained' and ${table.pdfSha256} ~ '^[0-9a-f]{64}$' and ${table.pdfBytes} > 0) or (${table.pdfStatus} like 'metadata_only:%' and ${table.pdfSha256} is null and ${table.pdfBytes} is null)`
    ),
    check(
      "paper_captures_authors_check",
      sql`jsonb_typeof(${table.authors}) = 'array' and jsonb_array_length(${table.authors}) <= 100 and octet_length(${table.authors}::text) <= 8192`
    ),
  ]
);

export const strategySpecs = pgTable(
  "strategy_specs",
  {
    id: text("id").primaryKey(),
    specKey: text("spec_key").notNull(),
    specSha256: text("spec_sha256").notNull(),
    paperId: text("paper_id").references(() => researchPapers.id, {
      onDelete: "set null",
    }),
    captureId: text("capture_id").references(() => paperCaptures.id, {
      onDelete: "set null",
    }),
    strategyId: text("strategy_id").references(() => strategies.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    hypothesis: text("hypothesis").notNull(),
    paperClaims: jsonb("paper_claims")
      .$type<Record<string, unknown>[]>()
      .notNull(),
    ourReading: jsonb("our_reading").$type<Record<string, unknown>>().notNull(),
    spec: jsonb("spec").$type<Record<string, unknown>>().notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("strategy_specs_sha_unique_idx").on(table.specSha256),
    index("strategy_specs_paper_idx").on(table.paperId),
    check(
      "strategy_specs_text_check",
      sql`${table.specSha256} ~ '^[0-9a-f]{64}$' and ${table.specKey} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${table.specKey}) <= 80 and char_length(trim(${table.name})) between 1 and 200 and char_length(trim(${table.hypothesis})) between 1 and 4000`
    ),
    check(
      "strategy_specs_json_check",
      sql`jsonb_typeof(${table.paperClaims}) = 'array' and jsonb_array_length(${table.paperClaims}) between 1 and 50 and jsonb_typeof(${table.ourReading}) = 'object' and jsonb_typeof(${table.spec}) = 'object' and octet_length(${table.spec}::text) <= 65536`
    ),
  ]
);

export type QuantLabPaperCapture = typeof paperCaptures.$inferSelect;

export type QuantLabStrategySpec = typeof strategySpecs.$inferSelect;

// Agent model runs: one row per framework run (for example TradingAgents) on one ticker and decision
// date, recorded by the agent that ran it. rating and the entry/stop/target levels are research labels.
// They never authorize, create or size an order; no order path reads this table.
export const AGENT_MODEL_RUN_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export type AgentModelRunStatus = (typeof AGENT_MODEL_RUN_STATUSES)[number];

export const AGENT_MODEL_RUN_TERMINAL_STATUSES = [
  "succeeded",
  "failed",
  "cancelled",
] as const satisfies readonly AgentModelRunStatus[];

// How the rating was read from the model output. A run without a rating is "missing", never hold.
export const AGENT_MODEL_RUN_RATING_SOURCES = [
  "stated",
  "mapped",
  "missing",
] as const;

export type AgentModelRunRatingSource =
  (typeof AGENT_MODEL_RUN_RATING_SOURCES)[number];

export const AGENT_MODEL_RUN_PURPOSES = [
  "live",
  "backtest",
  "benchmark",
  "imported",
] as const;

export type AgentModelRunPurpose = (typeof AGENT_MODEL_RUN_PURPOSES)[number];

export const AGENT_MODEL_RUN_SLUG_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;

export const AGENT_MODEL_RUN_TICKER_PATTERN = /^[A-Z0-9][A-Z0-9.=/-]{0,19}$/;

export const AGENT_MODEL_RUN_KEY_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const AGENT_MODEL_RUN_LABEL_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export const AGENT_MODEL_RUN_LIMITS = {
  analystLength: 64,
  analysts: 16,
  dataSource: 120,
  error: 2000,
  flags: 16,
  frameworkVersion: 64,
  horizon: 64,
  model: 200,
  modelsServed: 16,
  provider: 64,
} as const;

export interface AgentModelServed {
  requested: string;
  served: string;
}

export const agentModelRuns = pgTable(
  "agent_model_runs",
  {
    id: text("id").primaryKey(),
    runKey: text("run_key").notNull(),
    taskId: text("task_id").references(() => agentTasks.id, {
      onDelete: "set null",
    }),
    framework: text("framework").notNull(),
    frameworkVersion: text("framework_version"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    modelsServed: jsonb("models_served")
      .$type<AgentModelServed[]>()
      .default([])
      .notNull(),
    ticker: text("ticker").notNull(),
    decisionDate: date("decision_date", { mode: "string" }).notNull(),
    analysts: jsonb("analysts").$type<string[]>().default([]).notNull(),
    rating: text("rating").$type<BacktestRating>(),
    ratingSource: text("rating_source")
      .$type<AgentModelRunRatingSource>()
      .default("missing")
      .notNull(),
    entryPrice: doublePrecision("entry_price"),
    stopPrice: doublePrecision("stop_price"),
    targetPrice: doublePrecision("target_price"),
    horizon: text("horizon"),
    status: text("status")
      .$type<AgentModelRunStatus>()
      .default("queued")
      .notNull(),
    error: text("error"),
    inputTokens: integer("input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    llmCalls: integer("llm_calls").default(0).notNull(),
    toolCalls: integer("tool_calls").default(0).notNull(),
    costUsd: doublePrecision("cost_usd").default(0).notNull(),
    durationMs: integer("duration_ms"),
    flags: jsonb("flags").$type<string[]>().default([]).notNull(),
    batch: text("batch"),
    purpose: text("purpose")
      .$type<AgentModelRunPurpose>()
      .default("live")
      .notNull(),
    variant: text("variant"),
    memory: boolean("memory").default(false).notNull(),
    dataSource: text("data_source"),
    startedAt: utcTimestamp("started_at"),
    finishedAt: utcTimestamp("finished_at"),
    heartbeatAt: utcTimestamp("heartbeat_at"),
    reapedAt: utcTimestamp("reaped_at"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("agent_model_runs_run_key_idx").on(table.runKey),
    index("agent_model_runs_decision_idx").on(
      table.decisionDate.desc(),
      table.createdAt.desc(),
      table.id.desc()
    ),
    index("agent_model_runs_framework_idx").on(
      table.framework,
      table.decisionDate.desc()
    ),
    index("agent_model_runs_provider_model_idx").on(
      table.provider,
      table.model
    ),
    index("agent_model_runs_ticker_idx").on(
      table.ticker,
      table.decisionDate.desc()
    ),
    index("agent_model_runs_status_idx").on(table.status),
    index("agent_model_runs_rating_idx").on(table.rating),
    index("agent_model_runs_batch_idx").on(table.batch),
    index("agent_model_runs_variant_idx").on(table.variant),
    index("agent_model_runs_task_idx").on(table.taskId),
    index("agent_model_runs_flags_idx").using("gin", table.flags),
    index("agent_model_runs_active_heartbeat_idx")
      .on(table.status, table.heartbeatAt, table.updatedAt)
      .where(sql`${table.status} in ('queued', 'running')`),
    check(
      "agent_model_runs_reaped_check",
      sql`${table.reapedAt} is null or (${table.status} = 'failed' and ${table.finishedAt} is not null)`
    ),
    check(
      "agent_model_runs_enum_check",
      sql`${table.status} in ('queued', 'running', 'succeeded', 'failed', 'cancelled') and ${table.purpose} in ('live', 'backtest', 'benchmark', 'imported') and ((${table.rating} is null and ${table.ratingSource} = 'missing') or (${table.rating} in ('buy', 'overweight', 'hold', 'underweight', 'sell') and ${table.ratingSource} in ('stated', 'mapped')))`
    ),
    check(
      "agent_model_runs_text_check",
      sql`${table.runKey} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and ${table.framework} ~ '^[a-z][a-z0-9_-]{0,39}$' and ${table.ticker} ~ '^[A-Z0-9][A-Z0-9.=/-]{0,19}$' and char_length(trim(${table.provider})) between 1 and 64 and char_length(trim(${table.model})) between 1 and 200 and (${table.frameworkVersion} is null or char_length(trim(${table.frameworkVersion})) between 1 and 64) and (${table.horizon} is null or char_length(trim(${table.horizon})) between 1 and 64) and (${table.error} is null or char_length(${table.error}) <= 2000) and (${table.batch} is null or ${table.batch} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$') and (${table.variant} is null or ${table.variant} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$') and (${table.dataSource} is null or char_length(trim(${table.dataSource})) between 1 and 120)`
    ),
    check(
      "agent_model_runs_numbers_check",
      sql`${table.inputTokens} >= 0 and ${table.outputTokens} >= 0 and ${table.llmCalls} >= 0 and ${table.toolCalls} >= 0 and ${table.costUsd} >= 0 and ${table.costUsd} <= 1000000 and (${table.durationMs} is null or ${table.durationMs} >= 0) and (${table.entryPrice} is null or (${table.entryPrice} > 0 and ${table.entryPrice} < 1e12)) and (${table.stopPrice} is null or (${table.stopPrice} > 0 and ${table.stopPrice} < 1e12)) and (${table.targetPrice} is null or (${table.targetPrice} > 0 and ${table.targetPrice} < 1e12))`
    ),
    check(
      "agent_model_runs_json_check",
      sql`jsonb_typeof(${table.analysts}) = 'array' and jsonb_array_length(${table.analysts}) <= 16 and not jsonb_path_exists(${table.analysts}, '$[*] ? (@.type() != "string")') and jsonb_typeof(${table.flags}) = 'array' and jsonb_array_length(${table.flags}) <= 16 and not jsonb_path_exists(${table.flags}, '$[*] ? (@.type() != "string")') and jsonb_typeof(${table.modelsServed}) = 'array' and jsonb_array_length(${table.modelsServed}) <= 16 and not jsonb_path_exists(${table.modelsServed}, '$[*] ? (@.type() != "object")') and octet_length(${table.analysts}::text) <= 2048 and octet_length(${table.flags}::text) <= 1024 and octet_length(${table.modelsServed}::text) <= 8192`
    ),
  ]
);

export type AgentModelRun = typeof agentModelRuns.$inferSelect;

// Events of one model run (LLM calls, tool calls and results, reasoning, messages, decisions, status
// changes, flags) for the live view and replay. Model text only; bodies are bounded and the API
// rejects text that the shared redaction detectors flag. `search` is a generated full-text vector.
export const AGENT_MODEL_RUN_EVENT_KINDS = [
  "llm_call",
  "tool_call",
  "tool_result",
  "reasoning",
  "message",
  "decision",
  "status",
  "flag",
] as const;

export type AgentModelRunEventKind =
  (typeof AGENT_MODEL_RUN_EVENT_KINDS)[number];

export const AGENT_MODEL_RUN_EVENT_LIMITS = {
  agent: 100,
  body: 16_000,
  model: 200,
  title: 300,
  toolName: 100,
} as const;

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

export const agentModelRunEvents = pgTable(
  "agent_model_run_events",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => agentModelRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    at: utcTimestamp("at").notNull(),
    agent: text("agent").notNull(),
    kind: text("kind").$type<AgentModelRunEventKind>().notNull(),
    title: text("title").notNull(),
    body: text("body"),
    model: text("model"),
    toolName: text("tool_name"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: doublePrecision("cost_usd"),
    durationMs: integer("duration_ms"),
    search: tsvector("search")
      .notNull()
      .generatedAlwaysAs(
        sql`to_tsvector('english'::regconfig, coalesce("title", '') || ' ' || coalesce("body", ''))`
      ),
  },
  (table) => [
    uniqueIndex("agent_model_run_events_run_seq_idx").on(
      table.runId,
      table.seq
    ),
    index("agent_model_run_events_search_idx").using("gin", table.search),
    check(
      "agent_model_run_events_kind_check",
      sql`${table.kind} in ('llm_call', 'tool_call', 'tool_result', 'reasoning', 'message', 'decision', 'status', 'flag') and (${table.kind} <> 'flag' or ${table.title} ~ '^[a-z][a-z0-9_-]{0,39}$')`
    ),
    check(
      "agent_model_run_events_text_check",
      sql`char_length(trim(${table.agent})) between 1 and 100 and char_length(trim(${table.title})) between 1 and 300 and (${table.body} is null or char_length(${table.body}) <= 16000) and (${table.model} is null or char_length(trim(${table.model})) between 1 and 200) and (${table.toolName} is null or char_length(trim(${table.toolName})) between 1 and 100)`
    ),
    check(
      "agent_model_run_events_numbers_check",
      sql`${table.seq} >= 0 and (${table.inputTokens} is null or ${table.inputTokens} >= 0) and (${table.outputTokens} is null or ${table.outputTokens} >= 0) and (${table.costUsd} is null or (${table.costUsd} >= 0 and ${table.costUsd} <= 1000000)) and (${table.durationMs} is null or ${table.durationMs} >= 0)`
    ),
  ]
);

export type AgentModelRunEvent = typeof agentModelRunEvents.$inferSelect;

// Optimizer runs recorded by agents against a ledger task: services/research/backtesting/optimizer.py
// OptimizationResult.to_dict() mapped to camelCase by the reporting agent (see the agentOps.optimizations
// contract). Values are agent-reported. Parameter importance and score profiles are derived at read
// time and never stored. Rows carry no owner.
export const OPTIMIZATION_METHODS = [
  "grid",
  "random",
  "tpe",
  "evolution",
  "pareto",
  "market_only",
] as const;

export const OPTIMIZATION_VALIDATION_MODES = [
  "single",
  "is_oos",
  "walk_forward",
] as const;

export const OPTIMIZATION_STOP_REASONS = [
  "completed",
  "budget",
  "time_budget",
  "exhausted",
] as const;

export const OPTIMIZATION_DIRECTIONS = ["maximize", "minimize"] as const;

export type OptimizationMethod = (typeof OPTIMIZATION_METHODS)[number];

export type OptimizationValidationMode =
  (typeof OPTIMIZATION_VALIDATION_MODES)[number];

export type OptimizationStopReason = (typeof OPTIMIZATION_STOP_REASONS)[number];

export type OptimizationDirection = (typeof OPTIMIZATION_DIRECTIONS)[number];

export type OptimizationParamValue = number | boolean | string | null;

export type OptimizationParams = Record<string, OptimizationParamValue>;

export type OptimizationMetricMap = Record<string, number>;

export interface OptimizationObjective {
  metric: string;
  direction: OptimizationDirection;
}

// Half-open bar range [start, end) over the agent's data.
export interface OptimizationWindow {
  start: number;
  end: number;
}

export interface OptimizationValidationParams {
  nObservations?: number;
  isFraction?: number;
  trainLength?: number;
  testLength?: number;
  step?: number;
  anchored?: boolean;
  topK?: number;
}

export interface OptimizationValidation {
  mode: OptimizationValidationMode;
  params: OptimizationValidationParams;
}

export interface OptimizationBest {
  trialIndex: number | null;
  params: OptimizationParams;
  score: number | null;
  metrics: OptimizationMetricMap;
}

export type OptimizationTrialStatus = "ok" | "failed";

export interface OptimizationTrial {
  index: number;
  params: OptimizationParams;
  score: number | null;
  status: OptimizationTrialStatus;
  metrics?: OptimizationMetricMap;
  fold?: number;
  reason?: string;
}

export interface OptimizationParetoPoint {
  trialIndex: number;
  params: OptimizationParams;
  values: OptimizationMetricMap;
}

export interface OptimizationOosReport {
  trialIndex: number;
  params: OptimizationParams;
  inSampleScore: number | null;
  score: number | null;
  degradation: number | null;
  status: OptimizationTrialStatus;
  reason?: string;
  window?: OptimizationWindow;
}

export interface OptimizationDeflatedSharpe {
  sharpe: number;
  nTrials: number;
  sharpeVariance: number;
  nObservations: number;
  skew: number;
  kurtosis: number;
  expectedMaxSharpe: number;
  z: number;
  probability: number;
}

export interface OptimizationPbo {
  pbo: number;
  nTrials: number;
  nPeriodsUsed: number;
  nPartitions: number;
  nCombinations: number;
  metric: "sharpe" | "mean";
}

export interface OptimizationDiagnostics {
  deflatedSharpe: OptimizationDeflatedSharpe | null;
  deflatedSharpeReason: string | null;
  pbo: OptimizationPbo | null;
  pboReason: string | null;
}

export interface OptimizationFold {
  index: number;
  train: OptimizationWindow;
  test: OptimizationWindow;
  seed?: number;
  stopReason: OptimizationStopReason;
  trialCount: number;
  bestTrialIndex: number | null;
  params: OptimizationParams | null;
  oos: OptimizationOosReport | null;
  diagnostics?: OptimizationDiagnostics;
}

export interface OptimizationOos {
  mode: "is_oos" | "walk_forward";
  inSample?: OptimizationWindow;
  outOfSample?: OptimizationWindow;
  selected?: OptimizationOosReport | null;
  topK?: OptimizationOosReport[];
  stitchedScore?: number | null;
  stitchedMetrics?: Record<string, OptimizationMetricMap>;
  droppedMarkets?: string[];
  reason?: string | null;
}

export interface OptimizationMarketRank {
  rank: number | null;
  market: string;
  status: OptimizationTrialStatus;
  value: number | null;
  reason?: string;
}

export const optimizationRuns = pgTable(
  "optimization_runs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTasks.id, { onDelete: "cascade" }),
    strategyId: text("strategy_id").references(() => strategies.id, {
      onDelete: "set null",
    }),
    method: text("method").$type<OptimizationMethod>().notNull(),
    objectives: jsonb("objectives").$type<OptimizationObjective[]>().notNull(),
    validation: jsonb("validation").$type<OptimizationValidation>().notNull(),
    markets: jsonb("markets").$type<string[]>().notNull(),
    seed: bigint("seed", { mode: "number" }),
    trialCount: integer("trial_count").notNull(),
    stopReason: text("stop_reason").$type<OptimizationStopReason>().notNull(),
    best: jsonb("best").$type<OptimizationBest>(),
    paretoFront: jsonb("pareto_front")
      .$type<OptimizationParetoPoint[]>()
      .default([])
      .notNull(),
    trials: jsonb("trials").$type<OptimizationTrial[]>().default([]).notNull(),
    folds: jsonb("folds").$type<OptimizationFold[]>().default([]).notNull(),
    marketRanking: jsonb("market_ranking")
      .$type<OptimizationMarketRank[]>()
      .default([])
      .notNull(),
    oos: jsonb("oos").$type<OptimizationOos>(),
    diagnostics: jsonb("diagnostics").$type<OptimizationDiagnostics>(),
    notes: text("notes"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("optimization_runs_created_idx").on(table.createdAt.desc()),
    index("optimization_runs_task_idx").on(
      table.taskId,
      table.createdAt.desc()
    ),
    index("optimization_runs_strategy_idx").on(
      table.strategyId,
      table.createdAt.desc()
    ),
    check(
      "optimization_runs_enum_check",
      sql`${table.method} in ('grid', 'random', 'tpe', 'evolution', 'pareto', 'market_only') and ${table.stopReason} in ('completed', 'budget', 'time_budget', 'exhausted')`
    ),
    check(
      "optimization_runs_text_check",
      sql`${table.notes} is null or char_length(${table.notes}) <= 4000`
    ),
    check(
      "optimization_runs_json_check",
      sql`jsonb_typeof(${table.objectives}) = 'array' and jsonb_array_length(${table.objectives}) between 1 and 8 and octet_length(${table.objectives}::text) <= 4096 and jsonb_typeof(${table.validation}) = 'object' and ${table.validation}->>'mode' in ('single', 'is_oos', 'walk_forward') and octet_length(${table.validation}::text) <= 4096 and jsonb_typeof(${table.markets}) = 'array' and jsonb_array_length(${table.markets}) between 1 and 40 and octet_length(${table.markets}::text) <= 8192 and (${table.best} is null or (jsonb_typeof(${table.best}) = 'object' and octet_length(${table.best}::text) <= 32768)) and jsonb_typeof(${table.paretoFront}) = 'array' and jsonb_array_length(${table.paretoFront}) <= 500 and octet_length(${table.paretoFront}::text) <= 2097152 and jsonb_typeof(${table.folds}) = 'array' and jsonb_array_length(${table.folds}) <= 100 and octet_length(${table.folds}::text) <= 4194304 and jsonb_typeof(${table.marketRanking}) = 'array' and jsonb_array_length(${table.marketRanking}) <= 40 and octet_length(${table.marketRanking}::text) <= 131072 and (${table.oos} is null or (jsonb_typeof(${table.oos}) = 'object' and octet_length(${table.oos}::text) <= 1048576)) and (${table.diagnostics} is null or (jsonb_typeof(${table.diagnostics}) = 'object' and octet_length(${table.diagnostics}::text) <= 32768))`
    ),
    check(
      "optimization_runs_trials_check",
      sql`jsonb_typeof(${table.trials}) = 'array' and jsonb_array_length(${table.trials}) <= 5000 and octet_length(${table.trials}::text) <= 16777216 and ${table.trialCount} between 0 and 1000000 and ${table.trialCount} >= jsonb_array_length(${table.trials})`
    ),
  ]
);

// Operator paper-deployment requests: records only. Nothing reads these rows to start, route or
// submit anything; there is no transport to the Quant VPS execution owner or a broker. mode is
// fixed to paper. An approval records a human decision and never authorizes execution.
export const DEPLOYMENT_REQUEST_STATUSES = [
  "draft",
  "requested",
  "approved",
  "rejected",
  "withdrawn",
] as const;

export const DEPLOYMENT_REQUEST_MODES = ["paper"] as const;

export type DeploymentRequestStatus =
  (typeof DEPLOYMENT_REQUEST_STATUSES)[number];

export type DeploymentRequestMode = (typeof DEPLOYMENT_REQUEST_MODES)[number];

export interface DeploymentRequestLimits {
  maxOrderSize: number;
  maxPosition: number;
  maxOrdersPerMinute: number;
  dailyLossLimit: number;
}

export const deploymentRequests = pgTable(
  "deployment_requests",
  {
    id: text("id").primaryKey(),
    strategyId: text("strategy_id")
      .notNull()
      .references(() => strategies.id, { onDelete: "restrict" }),
    presetId: text("preset_id").references(() => strategyPresets.id, {
      onDelete: "set null",
    }),
    params: jsonb("params").$type<StrategyPresetValues>().default({}).notNull(),
    symbol: text("symbol").notNull(),
    timeframe: text("timeframe").notNull(),
    mode: text("mode")
      .$type<DeploymentRequestMode>()
      .default("paper")
      .notNull(),
    limits: jsonb("limits").$type<DeploymentRequestLimits>().notNull(),
    // Optional options block (migration 0067); null on every request in the old format.
    options: jsonb("options").$type<DeploymentRequestOptions>(),
    status: text("status")
      .$type<DeploymentRequestStatus>()
      .default("draft")
      .notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    requestedAt: utcTimestamp("requested_at"),
    decidedBy: text("decided_by").references(() => users.id, {
      onDelete: "restrict",
    }),
    decidedAt: utcTimestamp("decided_at"),
    decisionNote: text("decision_note"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("deployment_requests_created_idx").on(table.createdAt.desc()),
    index("deployment_requests_status_idx").on(
      table.status,
      table.createdAt.desc()
    ),
    index("deployment_requests_strategy_idx").on(
      table.strategyId,
      table.createdAt.desc()
    ),
    check("deployment_requests_mode_check", sql`${table.mode} = 'paper'`),
    check(
      "deployment_requests_status_check",
      sql`${table.status} in ('draft', 'requested', 'approved', 'rejected', 'withdrawn')`
    ),
    check(
      "deployment_requests_text_check",
      sql`${table.symbol} ~ '^[A-Z0-9][A-Z0-9._/:-]{0,31}$' and ${table.timeframe} ~ '^[1-9][0-9]{0,2}(s|m|h|d|w)$' and (${table.decisionNote} is null or char_length(trim(${table.decisionNote})) between 1 and 1000)`
    ),
    check(
      "deployment_requests_params_check",
      sql`jsonb_typeof(${table.params}) = 'object' and octet_length(${table.params}::text) <= 16384`
    ),
    check(
      "deployment_requests_limits_check",
      sql`jsonb_typeof(${table.limits}) = 'object' and ${table.limits} ?& array['maxOrderSize', 'maxPosition', 'maxOrdersPerMinute', 'dailyLossLimit'] and ${table.limits} - array['maxOrderSize', 'maxPosition', 'maxOrdersPerMinute', 'dailyLossLimit'] = '{}'::jsonb and (case when jsonb_typeof(${table.limits}->'maxOrderSize') = 'number' and jsonb_typeof(${table.limits}->'maxPosition') = 'number' and jsonb_typeof(${table.limits}->'maxOrdersPerMinute') = 'number' and jsonb_typeof(${table.limits}->'dailyLossLimit') = 'number' then (${table.limits}->>'maxOrderSize')::numeric > 0 and (${table.limits}->>'maxPosition')::numeric > 0 and (${table.limits}->>'maxOrderSize')::numeric <= (${table.limits}->>'maxPosition')::numeric and (${table.limits}->>'maxOrdersPerMinute')::numeric between 1 and 1000 and (${table.limits}->>'maxOrdersPerMinute')::numeric = trunc((${table.limits}->>'maxOrdersPerMinute')::numeric) and (${table.limits}->>'dailyLossLimit')::numeric > 0 else false end)`
    ),
    check(
      "deployment_requests_options_check",
      sql`${table.options} is null or (case when jsonb_typeof(${table.options}) = 'object' and jsonb_typeof(${table.options}->'structure') = 'string' and jsonb_typeof(${table.options}->'maxLossPctOfAccount') = 'number' then octet_length(${table.options}::text) <= 4096 and ${table.options}->>'structure' in ('callDebitVertical', 'putDebitVertical', 'putCreditVertical', 'callCreditVertical') and (${table.options}->>'maxLossPctOfAccount')::numeric > 0 and (${table.options}->>'maxLossPctOfAccount')::numeric <= 2 else false end)`
    ),
    check(
      "deployment_requests_lifecycle_check",
      sql`((${table.status} = 'draft' and ${table.requestedAt} is null) or (${table.status} in ('requested', 'approved', 'rejected') and ${table.requestedAt} is not null) or ${table.status} = 'withdrawn') and ((${table.decidedBy} is null) = (${table.decidedAt} is null)) and (${table.status} not in ('approved', 'rejected') or ${table.decidedAt} is not null) and (${table.status} not in ('draft', 'requested') or ${table.decidedAt} is null) and (${table.decisionNote} is null or ${table.decidedAt} is not null) and (${table.status} <> 'rejected' or ${table.decisionNote} is not null)`
    ),
  ]
);

export type ResearchPaper = typeof researchPapers.$inferSelect;

export type NewResearchPaper = typeof researchPapers.$inferInsert;

export type AgentTask = typeof agentTasks.$inferSelect;

export type NewAgentTask = typeof agentTasks.$inferInsert;

export type AgentTaskEvent = typeof agentTaskEvents.$inferSelect;

export type NewAgentTaskEvent = typeof agentTaskEvents.$inferInsert;

export type BacktestResult = typeof backtestResults.$inferSelect;

export type NewBacktestResult = typeof backtestResults.$inferInsert;

export type OptimizationRun = typeof optimizationRuns.$inferSelect;

export type NewOptimizationRun = typeof optimizationRuns.$inferInsert;

export type DeploymentRequest = typeof deploymentRequests.$inferSelect;

export type NewDeploymentRequest = typeof deploymentRequests.$inferInsert;

export type Strategy = typeof strategies.$inferSelect;

export type NewStrategy = typeof strategies.$inferInsert;

export type StrategyPreset = typeof strategyPresets.$inferSelect;

export type NewStrategyPreset = typeof strategyPresets.$inferInsert;

// Backtest runs started from the portal or MCP. A row is created queued, claimed once, then
// completed or failed. The spec and the strategy revision snapshot are written at submit time and
// never updated; only status, timing, error and report change. Research only; no order path.
export const BACKTEST_RUN_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
] as const;

export type BacktestRunStatus = (typeof BACKTEST_RUN_STATUSES)[number];

export interface BacktestRunSpec {
  symbol: string;
  timeframe: MarketBarTimeframe;
  from: string;
  to: string;
  rule:
    | { kind: "smaCross"; fast: number; slow: number }
    | {
        kind: "breakout";
        entryLookback: number;
        exitLookback: number;
        trendSma: number;
      }
    | {
        kind: "dsl";
        /** Strategy definition (version 1), validated by the API contract. */
        definition: Record<string, unknown>;
      }
    | {
        /** Academy comparison runs only: a modelled options structure on the daily closes. */
        kind: "academy";
        structure: string;
        rules: Record<string, number>;
        /** One implied volatility (or null) per bar from `from` to `to`; absent: modelled. */
        iv?: (number | null)[];
      };
  stopLossPct: number;
  takeProfitPct: number;
  costBps: number;
  /** Resolved cost profile (shape owned by the API cost-profile contract); absent: none. */
  costProfile?: Record<string, unknown>;
  initialCapital: number;
  /** DSL rules only: time exit after this many bars (setup replay comparison runs). */
  maxHoldBars?: number;
  /**
   * Engine comparison (dual run): the feature, group and label of a Nautilus run that repeats a
   * TypeScript result, with that result (shape owned by the API engine-comparison contract).
   * Absent on ordinary runs.
   */
  comparison?: Record<string, unknown>;
}

export interface BacktestRunStrategySnapshot {
  id: string;
  slug: string;
  name: string;
  kind: string;
  sourceRef: string | null;
  params: unknown[];
  updatedAt: string;
}

export const backtestRuns = pgTable(
  "backtest_runs",
  {
    id: text("id").primaryKey(),
    status: text("status").$type<BacktestRunStatus>().notNull(),
    strategyId: text("strategy_id").references(() => strategies.id, {
      onDelete: "set null",
    }),
    strategyRevision: text("strategy_revision"),
    strategySnapshot:
      jsonb("strategy_snapshot").$type<BacktestRunStrategySnapshot>(),
    spec: jsonb("spec").$type<BacktestRunSpec>().notNull(),
    engineVersion: text("engine_version").notNull(),
    requestedBy: text("requested_by").notNull(),
    error: text("error"),
    report: jsonb("report").$type<Record<string, unknown>>(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    startedAt: utcTimestamp("started_at"),
    finishedAt: utcTimestamp("finished_at"),
  },
  (table) => [
    index("backtest_runs_created_idx").on(table.createdAt.desc()),
    index("backtest_runs_strategy_idx").on(
      table.strategyId,
      table.createdAt.desc()
    ),
    check(
      "backtest_runs_status_check",
      sql`${table.status} in ('queued', 'running', 'succeeded', 'failed')`
    ),
    check(
      "backtest_runs_revision_check",
      sql`(${table.strategyRevision} is null or ${table.strategyRevision} ~ '^[0-9a-f]{64}$') and (${table.strategyRevision} is null) = (${table.strategySnapshot} is null)`
    ),
    check(
      "backtest_runs_outcome_check",
      sql`(${table.status} <> 'succeeded' or ${table.report} is not null) and (${table.status} <> 'failed' or ${table.error} is not null)`
    ),
  ]
);

// Forward drift monitors: a paper (forward) equity series and its closed trades, pinned to one
// finished backtest run as the baseline. Each recording replaces the stored series (append only at
// the API) and the levels of the last evaluation; `version` guards concurrent recordings. Alerts
// are in-app rows raised when a check reaches warn or alert. Paper data only; no order path.
export const FORWARD_DRIFT_CHECKS = [
  "drawdown",
  "losingStreak",
  "profitFactor",
  "sharpe",
  "winRate",
] as const;

export type ForwardDriftCheck = (typeof FORWARD_DRIFT_CHECKS)[number];

export const FORWARD_DRIFT_LEVELS = [
  "ok",
  "warn",
  "alert",
  "insufficient",
] as const;

export type ForwardDriftLevel = (typeof FORWARD_DRIFT_LEVELS)[number];

export type ForwardDriftThresholds = Record<
  ForwardDriftCheck,
  { warn: number; alert: number }
>;

export interface ForwardDriftPoint {
  equity: number;
  t: number;
}

export type PaperRunnerStatus = "off" | "running";

export interface ForwardDriftTrade {
  pnl: number;
  t: number;
}

export type ForwardDriftLevels = Partial<
  Record<ForwardDriftCheck, ForwardDriftLevel>
>;

export const forwardDriftMonitors = pgTable(
  "forward_drift_monitors",
  {
    baselineRunId: text("baseline_run_id")
      .notNull()
      .references(() => backtestRuns.id, { onDelete: "restrict" }),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    createdBy: text("created_by").notNull(),
    id: text("id").primaryKey(),
    label: text("label").notNull(),
    level: text("level")
      .$type<ForwardDriftLevel>()
      .notNull()
      .default("insufficient"),
    levels: jsonb("levels")
      .$type<ForwardDriftLevels>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    points: jsonb("points")
      .$type<ForwardDriftPoint[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    paperNote: text("paper_note"),
    paperStatus: text("paper_status")
      .$type<PaperRunnerStatus>()
      .notNull()
      .default("off"),
    paperTickedAt: utcTimestamp("paper_ticked_at"),
    strategyRevision: text("strategy_revision"),
    thresholds: jsonb("thresholds").$type<ForwardDriftThresholds>().notNull(),
    trades: jsonb("trades")
      .$type<ForwardDriftTrade[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    version: integer("version").notNull().default(0),
  },
  (table) => [
    index("forward_drift_monitors_created_idx").on(table.createdAt.desc()),
    index("forward_drift_monitors_baseline_idx").on(table.baselineRunId),
    check(
      "forward_drift_monitors_label_check",
      sql`char_length(${table.label}) between 1 and 120`
    ),
    check(
      "forward_drift_monitors_revision_check",
      sql`${table.strategyRevision} is null or ${table.strategyRevision} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "forward_drift_monitors_level_check",
      sql`${table.level} in ('ok', 'warn', 'alert', 'insufficient')`
    ),
    check("forward_drift_monitors_version_check", sql`${table.version} >= 0`),
    check(
      "forward_drift_monitors_paper_status_check",
      sql`${table.paperStatus} in ('off', 'running')`
    ),
    check(
      "forward_drift_monitors_paper_note_check",
      sql`${table.paperNote} is null or char_length(${table.paperNote}) between 1 and 500`
    ),
  ]
);

export const forwardDriftAlerts = pgTable(
  "forward_drift_alerts",
  {
    acknowledgedAt: utcTimestamp("acknowledged_at"),
    acknowledgedBy: text("acknowledged_by"),
    baselineValue: doublePrecision("baseline_value"),
    check: text("check_key").$type<ForwardDriftCheck>().notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    forwardValue: doublePrecision("forward_value"),
    id: text("id").primaryKey(),
    level: text("level").$type<"warn" | "alert">().notNull(),
    message: text("message").notNull(),
    monitorId: text("monitor_id")
      .notNull()
      .references(() => forwardDriftMonitors.id, { onDelete: "cascade" }),
    ratio: doublePrecision("ratio"),
  },
  (table) => [
    index("forward_drift_alerts_created_idx").on(table.createdAt.desc()),
    index("forward_drift_alerts_monitor_idx").on(
      table.monitorId,
      table.createdAt.desc()
    ),
    check(
      "forward_drift_alerts_check_check",
      sql`${table.check} in ('drawdown', 'losingStreak', 'profitFactor', 'sharpe', 'winRate')`
    ),
    check(
      "forward_drift_alerts_level_check",
      sql`${table.level} in ('warn', 'alert')`
    ),
    check(
      "forward_drift_alerts_message_check",
      sql`char_length(${table.message}) between 1 and 500`
    ),
    check(
      "forward_drift_alerts_ack_check",
      sql`(${table.acknowledgedAt} is null) = (${table.acknowledgedBy} is null)`
    ),
  ]
);

// Saved strategy definitions: append-only revisions of one declarative strategy definition (see
// packages/api/src/strategy-dsl.ts). Rows are never updated; a change is a new revision. Research
// and backtest input only; nothing here places orders.
export const strategyDefinitionRevisions = pgTable(
  "strategy_definition_revisions",
  {
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    createdBy: text("created_by").notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    definitionId: text("definition_id").notNull(),
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    note: text("note"),
    revision: integer("revision").notNull(),
    sha256: text("sha256").notNull(),
  },
  (table) => [
    uniqueIndex("strategy_definition_revisions_revision_unique_idx").on(
      table.definitionId,
      table.revision
    ),
    index("strategy_definition_revisions_created_idx").on(
      table.createdAt.desc()
    ),
    check(
      "strategy_definition_revisions_revision_check",
      sql`${table.revision} between 1 and 1000000`
    ),
    check(
      "strategy_definition_revisions_sha_check",
      sql`${table.sha256} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "strategy_definition_revisions_text_check",
      sql`char_length(trim(${table.name})) between 1 and 120 and char_length(${table.definitionId}) between 1 and 128 and (${table.note} is null or char_length(${table.note}) <= 500)`
    ),
    check(
      "strategy_definition_revisions_definition_check",
      sql`jsonb_typeof(${table.definition}) = 'object' and octet_length(${table.definition}::text) <= 65536`
    ),
  ]
);

export type StrategyDefinitionRevisionRow =
  typeof strategyDefinitionRevisions.$inferSelect;
