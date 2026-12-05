// Strategy library read rules: latest-backtest return statistics, the Vertex study verdict of each
// row, and board sort order (high priority first, then the selected sort).
// Statistics come from returnStats over the latest linked backtest's reported equity, the same
// derivation the backtest detail view uses; reported metrics are never used for sorting.
import {
  classifyStrategyHorizon,
  type HorizonAlignmentSummary,
} from "@darkfactory/shared/horizon-drivers";
import {
  returnStats,
  type AnalyticsEquityPoint,
} from "./backtest-analytics.ts";
import { ResearchStudyIdSchema } from "./contracts/research-studies.ts";
import {
  StrategyVertexStudySchema,
  type StrategyLatestBacktestOutput,
  type StrategyMetricNullReason,
  type StrategyPriorityValue,
  type StrategySortValue,
  type StrategyVertexStudy,
} from "./contracts/strategy-library.ts";
import { studyKindsForTags } from "./strategy-study-tags.ts";

type StudyRow = Readonly<{ slug: string; tags: readonly string[] | null }>;

/**
 * Slugs whose study verdict the list may show: the row has a study tag and its slug is a valid
 * study id (study ids are shorter than slugs, so a longer slug can never have a study).
 */
export const studyCandidateSlugs = (rows: readonly StudyRow[]): string[] =>
  rows
    .filter(
      (row) =>
        studyKindsForTags(row.tags ?? []).size > 0 &&
        ResearchStudyIdSchema.safeParse(row.slug).success
    )
    .map((row) => row.slug);

/**
 * The verdict per slug from projected study rows: a row counts only when its kind and verdict are
 * valid for one of the two strategy study kinds and the strategy has the tag for that kind. Filter
 * studies, unknown kinds and invalid verdicts are dropped (the import CLI checked the full document).
 */
export const studyVerdictsBySlug = (
  rows: readonly StudyRow[],
  projected: readonly Readonly<{
    id: string;
    kind: string | null;
    verdict: string | null;
  }>[]
): Map<string, StrategyVertexStudy> => {
  const kindsBySlug = new Map(
    rows.map((row) => [row.slug, studyKindsForTags(row.tags ?? [])])
  );
  const verdicts = new Map<string, StrategyVertexStudy>();
  for (const study of projected) {
    const parsed = StrategyVertexStudySchema.safeParse({
      kind: study.kind,
      verdict: study.verdict,
    });
    if (parsed.success && kindsBySlug.get(study.id)?.has(parsed.data.kind))
      verdicts.set(study.id, parsed.data);
  }
  return verdicts;
};

export type LatestBacktestInput = Readonly<{
  id: string;
  createdAt: Date;
  maxDrawdown: number | null;
  equity: readonly AnalyticsEquityPoint[];
}>;

// returnStats is null with fewer than 3 equity points or when the points span no time; Sharpe
// alone is null when every return is equal. Each null metric carries its reason.
export const latestBacktestStats = (
  row: LatestBacktestInput
): StrategyLatestBacktestOutput => {
  const stats = returnStats(row.equity);
  if (stats === null) {
    const reason: StrategyMetricNullReason =
      row.equity.length < 3 ? "few-equity-points" : "period-too-short";
    return {
      id: row.id,
      createdAt: row.createdAt,
      sharpe: null,
      sharpeReason: reason,
      totalReturn: null,
      totalReturnReason: reason,
      cagr: null,
      cagrReason: reason,
      maxDrawdown: row.maxDrawdown ?? null,
    };
  }
  return {
    id: row.id,
    createdAt: row.createdAt,
    sharpe: stats.sharpe,
    ...(stats.sharpe === null ? { sharpeReason: "flat-returns" as const } : {}),
    totalReturn: stats.totalReturn,
    cagr: stats.cagr,
    maxDrawdown: stats.maxDrawdown,
  };
};

type Sortable = Readonly<{
  id: string;
  name: string;
  priority: StrategyPriorityValue;
  updatedAt: Date;
  latestBacktest: StrategyLatestBacktestOutput | null;
}>;
type Compare = (left: Sortable, right: Sortable) => number;

const byName = (left: Sortable, right: Sortable): number => {
  return (
    left.name.localeCompare(right.name, "en", { sensitivity: "base" }) ||
    left.id.localeCompare(right.id)
  );
};

const byUpdated = (left: Sortable, right: Sortable): number => {
  return (
    right.updatedAt.getTime() - left.updatedAt.getTime() ||
    right.id.localeCompare(left.id)
  );
};

// Descending by value; strategies without a value (no linked backtest or too few points) go last.
const byMetric =
  (pick: (latest: StrategyLatestBacktestOutput) => number | null) =>
  (left: Sortable, right: Sortable): number => {
    const a = left.latestBacktest === null ? null : pick(left.latestBacktest);
    const b = right.latestBacktest === null ? null : pick(right.latestBacktest);
    if (a === null && b === null) return byName(left, right);
    if (a === null) return 1;
    if (b === null) return -1;
    return b - a || byName(left, right);
  };

// Priority is the first key of every sort: high-priority strategies come first, then the selected sort.
const highFirst =
  (selected: Compare): Compare =>
  (left, right) => {
    if (left.priority !== right.priority)
      return left.priority === "high" ? -1 : 1;
    return selected(left, right);
  };

const selectedSort = (sort: StrategySortValue): Compare => {
  switch (sort) {
    case "name": {
      return byName;
    }
    case "sharpe": {
      return byMetric((latest) => latest.sharpe);
    }
    case "return": {
      return byMetric((latest) => latest.totalReturn);
    }
    default: {
      return byUpdated;
    }
  }
};

export const sortStrategies = <T extends Sortable>(
  rows: readonly T[],
  sort: StrategySortValue = "updated"
): T[] => {
  return [...rows].sort(highFirst(selectedSort(sort)));
};

export type StrategyHorizonInput = Readonly<{
  slug: string;
  name: string;
  description: string | null;
  tags: readonly string[] | null;
  section: string | null;
  params: readonly Readonly<{ name: string; default?: unknown }>[] | null;
}>;

const dteParamDefault = (
  params: StrategyHorizonInput["params"]
): number | null => {
  for (const param of params ?? []) {
    if (/dte/iu.test(param.name) && typeof param.default === "number") {
      return param.default;
    }
  }
  return null;
};

/** Derives deterministic time-horizon driver alignment metadata for a strategy library row. */
export const strategyHorizonAlignment = (
  row: StrategyHorizonInput
): HorizonAlignmentSummary =>
  classifyStrategyHorizon({
    description: row.description,
    dteTarget: dteParamDefault(row.params),
    name: row.name,
    paramNames: (row.params ?? []).map((param) => param.name),
    section: row.section,
    slug: row.slug,
    tags: row.tags ?? [],
  });
