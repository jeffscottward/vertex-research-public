import type { SystemStatusOverviewOutput } from "@darkfactory/api";

// Pure view-model for the unified Vertex System Status Page (/status): labels, filter buckets,
// search, grouping and the texts of the summary cards. No React or DOM imports.
//
// A state is a statement about evidence. The page prints "Operational", "Read" or a number
// (also zero) only for something that was read: a service that has no check prints "Not probed",
// and a record type whose query failed prints "Not read".

// The item types are read from the response type, so this file needs one import only.
export type SystemServiceItem = SystemStatusOverviewOutput["services"][number];
export type SystemEntityItem = SystemStatusOverviewOutput["entities"][number];
export type SystemServiceState = SystemServiceItem["state"];
export type SystemServiceGroup = SystemServiceItem["group"];
export type SystemEntityState = SystemEntityItem["state"];
export type SystemEntityGroup = SystemEntityItem["group"];
export type SystemStatusOverallState =
  SystemStatusOverviewOutput["overall"]["state"];
export type SystemStatusTone = SystemEntityItem["breakdown"][number]["tone"];

type Badge = Readonly<{ label: string; tone: SystemStatusTone }>;

export const STATUS_STATE_FILTERS = [
  "all",
  "issues",
  "healthy",
  "inactive",
] as const;
export type StatusStateFilter = (typeof STATUS_STATE_FILTERS)[number];

export const STATUS_SECTION_VIEWS = ["all", "services", "entities"] as const;
export type StatusSectionView = (typeof STATUS_SECTION_VIEWS)[number];

export const STATE_FILTER_LABELS: Readonly<Record<StatusStateFilter, string>> =
  {
    all: "All",
    healthy: "Operational or read",
    inactive: "Not probed or off",
    issues: "Needs attention",
  };

export const SECTION_VIEW_LABELS: Readonly<Record<StatusSectionView, string>> =
  {
    all: "All",
    entities: "Records",
    services: "Services",
  };

// "operational" is true for the probed services only, so the label says so.
export const OVERALL_BADGE: Readonly<Record<SystemStatusOverallState, Badge>> =
  {
    degraded: { label: "Degraded", tone: "warning" },
    operational: { label: "Probed services operational", tone: "success" },
    outage: { label: "Service outage", tone: "destructive" },
  };

export const SERVICE_STATE_BADGE: Readonly<Record<SystemServiceState, Badge>> =
  {
    degraded: { label: "Degraded", tone: "warning" },
    idle: { label: "Idle", tone: "neutral" },
    not_probed: { label: "Not probed", tone: "neutral" },
    operational: { label: "Operational", tone: "success" },
    outage: { label: "Outage", tone: "destructive" },
    unconfigured: { label: "Not configured", tone: "neutral" },
  };

export const ENTITY_STATE_BADGE: Readonly<Record<SystemEntityState, Badge>> = {
  attention: { label: "Needs review", tone: "warning" },
  failed: { label: "Failures (24h)", tone: "destructive" },
  // The records were read and none failed or waits for review. The label claims no activity:
  // a type with records and no active one has this state too.
  healthy: { label: "Read", tone: "neutral" },
  idle: { label: "Empty", tone: "neutral" },
  unconfigured: { label: "Not configured", tone: "neutral" },
  unread: { label: "Not read", tone: "warning" },
};

const SERVICE_GROUP_ORDER: readonly SystemServiceGroup[] = [
  "control_plane",
  "execution_infra",
  "market_feeds",
  "engines_timers",
  "capabilities",
];

export const SERVICE_GROUP_META: Readonly<
  Record<SystemServiceGroup, Readonly<{ description: string; label: string }>>
> = {
  capabilities: {
    description:
      "Optional platform capabilities declared in capabilities.yaml. This page has no check for them.",
    label: "Platform capabilities",
  },
  control_plane: {
    description:
      "PostgreSQL repositories, alert delivery, OpenBB schedules, and stored price series freshness",
    label: "Control plane & storage",
  },
  engines_timers: {
    description: "Rig trading-engine systemd timers and scheduled collectors",
    label: "Engines & timers",
  },
  execution_infra: {
    description: "QuantVPS execution host containers and telemetry snapshots",
    label: "Execution infrastructure",
  },
  market_feeds: {
    description:
      "QuantData flow, OpenBB ingestion, IBKR monitor, history, and portfolio endpoints",
    label: "Market data & broker feeds",
  },
};

const ENTITY_GROUP_ORDER: readonly SystemEntityGroup[] = [
  "operations",
  "strategies",
  "research",
  "alerts",
  "portfolio",
];

export const ENTITY_GROUP_META: Readonly<
  Record<SystemEntityGroup, Readonly<{ description: string; label: string }>>
> = {
  alerts: {
    description: "Active price alerts and technical signal alert rules",
    label: "Alerts & monitors",
  },
  operations: {
    description: "Agent tasks ledger and paper deployment approval requests",
    label: "Operations & approvals",
  },
  portfolio: {
    description: "Go-live order drafts of the current order session day",
    label: "Portfolio & drafts",
  },
  research: {
    description: "Research paper pipeline and optimization parameter studies",
    label: "Research pipeline",
  },
  strategies: {
    description:
      "Strategy library records, backtest runs, and autopilot search campaigns",
    label: "Strategies & backtests",
  },
};

export type GroupedServices = Readonly<{
  description: string;
  group: SystemServiceGroup;
  items: readonly SystemServiceItem[];
  label: string;
}>;

export type GroupedEntities = Readonly<{
  description: string;
  group: SystemEntityGroup;
  items: readonly SystemEntityItem[];
  label: string;
}>;

// A service without a check belongs to no health bucket: it sits with the idle and the
// unconfigured ones, never with the operational ones.
const SERVICE_BUCKET: Readonly<
  Record<SystemServiceState, Exclude<StatusStateFilter, "all">>
> = {
  degraded: "issues",
  idle: "inactive",
  not_probed: "inactive",
  operational: "healthy",
  outage: "issues",
  unconfigured: "inactive",
};

// A record type whose query failed needs attention: its counts are not on the page.
const ENTITY_BUCKET: Readonly<
  Record<SystemEntityState, Exclude<StatusStateFilter, "all">>
> = {
  attention: "issues",
  failed: "issues",
  healthy: "healthy",
  idle: "inactive",
  unconfigured: "inactive",
  unread: "issues",
};

const matchesQuery = (fields: readonly string[], query: string): boolean => {
  const needle = query.trim().toLowerCase();
  return (
    needle.length === 0 ||
    fields.some((field) => field.toLowerCase().includes(needle))
  );
};

/** Filters Vertex services by health bucket and free-text query (including sub-items). */
export const filterServices = (
  services: readonly SystemServiceItem[],
  stateFilter: StatusStateFilter,
  query: string
): readonly SystemServiceItem[] =>
  services.filter(
    (service) =>
      (stateFilter === "all" ||
        SERVICE_BUCKET[service.state] === stateFilter) &&
      matchesQuery(
        [
          service.name,
          service.id,
          service.reason,
          service.nextStep,
          ...service.subItems.flatMap((sub) => [sub.name, sub.detail]),
        ],
        query
      )
  );

/** Filters record types by health bucket and free-text query. */
export const filterEntities = (
  entities: readonly SystemEntityItem[],
  stateFilter: StatusStateFilter,
  query: string
): readonly SystemEntityItem[] =>
  entities.filter(
    (entity) =>
      (stateFilter === "all" || ENTITY_BUCKET[entity.state] === stateFilter) &&
      matchesQuery(
        [
          entity.name,
          entity.id,
          entity.summary,
          ...entity.breakdown.map((entry) => entry.label),
        ],
        query
      )
  );

export type VisibleStatusItems = Readonly<{
  entities: readonly SystemEntityItem[];
  services: readonly SystemServiceItem[];
}>;

/** The rows that the section view, the health bucket and the query leave on the page. */
export const visibleStatusItems = (
  data: SystemStatusOverviewOutput,
  sectionView: StatusSectionView,
  stateFilter: StatusStateFilter,
  query: string
): VisibleStatusItems => ({
  entities:
    sectionView === "services"
      ? []
      : filterEntities(data.entities, stateFilter, query),
  services:
    sectionView === "entities"
      ? []
      : filterServices(data.services, stateFilter, query),
});

/** Groups services in canonical operational order, omitting empty groups. */
export const groupServices = (
  services: readonly SystemServiceItem[]
): readonly GroupedServices[] =>
  SERVICE_GROUP_ORDER.flatMap((group) => {
    const items = services.filter((service) => service.group === group);
    if (items.length === 0) return [];
    const meta = SERVICE_GROUP_META[group];
    return [{ description: meta.description, group, items, label: meta.label }];
  });

/** Groups record types in canonical domain order, omitting empty groups. */
export const groupEntities = (
  entities: readonly SystemEntityItem[]
): readonly GroupedEntities[] =>
  ENTITY_GROUP_ORDER.flatMap((group) => {
    const items = entities.filter((entity) => entity.group === group);
    if (items.length === 0) return [];
    const meta = ENTITY_GROUP_META[group];
    return [{ description: meta.description, group, items, label: meta.label }];
  });

/**
 * The number on each health bucket button: the rows a click on it shows under the current
 * section view and query.
 */
export const filterBucketCounts = (
  data: SystemStatusOverviewOutput,
  sectionView: StatusSectionView,
  query: string
): Readonly<Record<StatusStateFilter, number>> => {
  const countOf = (filter: StatusStateFilter): number => {
    const visible = visibleStatusItems(data, sectionView, filter, query);
    return visible.services.length + visible.entities.length;
  };
  return {
    all: countOf("all"),
    healthy: countOf("healthy"),
    inactive: countOf("inactive"),
    issues: countOf("issues"),
  };
};

/** Printed in place of a count that no query returned. */
export const NOT_READ_TEXT = "Not read";

/**
 * Printed on a record type whose list read reached its row limit. The API summary of the type
 * names the rows that were counted (the latest ones, or the least recently attempted ones for
 * the alert lists), so this line does not repeat an order.
 */
export const CAPPED_NOTE_TEXT =
  "Row limit reached; the summary says which rows were counted";

/** The big number of a record card: never 0 for a count that was not read. */
export const entityTotalText = (entity: SystemEntityItem): string => {
  if (entity.total === null) return NOT_READ_TEXT;
  return entity.capped ? `${entity.total}+` : String(entity.total);
};

const typeCount = (count: number, noun = "type"): string =>
  `${count} ${count === 1 ? noun : `${noun}s`}`;

export type StatusSummaryCard = Readonly<{
  description: string;
  label: string;
  value: string;
}>;

/**
 * The four summary cards. Record sums cover the record types that were read (a type that was not
 * read or is not configured has no count): the text says "in N of M record types" and names both
 * reasons when a type is missing. The sums print "+" when a type reached its row limit (the true
 * sum is at least the number) and "Not read" when no type was read.
 */
export const statusSummaryCards = (
  data: SystemStatusOverviewOutput
): readonly StatusSummaryCard[] => {
  const { counts, entityTotals } = data.overall;
  const typeTotal = data.entities.length;
  const readTypes = data.entities.filter(
    (entity) => entity.total !== null
  ).length;
  const notConfiguredTypes = data.entities.filter(
    (entity) => entity.state === "unconfigured"
  ).length;
  const noneRead = readTypes === 0;
  const atLeast = entityTotals.cappedTypes > 0 ? "+" : "";
  const scope =
    readTypes === typeTotal
      ? typeCount(typeTotal, "record type")
      : `${readTypes} of ${typeCount(typeTotal, "record type")}`;
  const notes = [
    ...(entityTotals.unreadTypes > 0
      ? [`${typeCount(entityTotals.unreadTypes)} not read`]
      : []),
    ...(notConfiguredTypes > 0
      ? [`${typeCount(notConfiguredTypes)} not configured`]
      : []),
    ...(entityTotals.cappedTypes > 0
      ? [`${typeCount(entityTotals.cappedTypes)} at the row limit`]
      : []),
  ];
  const recordDescription = (read: string): string =>
    [noneRead ? `${scope} read` : `${read} in ${scope}`, ...notes].join("; ");
  return [
    {
      description: `${counts.notProbed} not probed, ${counts.idle} idle, ${counts.unconfigured} not configured`,
      label: "Operational services",
      value: `${counts.operational}/${counts.total}`,
    },
    {
      description: `${counts.outage} outage, ${counts.degraded} degraded`,
      label: "Service problems",
      value: String(counts.outage + counts.degraded),
    },
    {
      description: recordDescription(`${entityTotals.active}${atLeast} active`),
      label: "Records",
      value: noneRead
        ? NOT_READ_TEXT
        : `${entityTotals.totalRecords}${atLeast}`,
    },
    {
      description: recordDescription(
        `${entityTotals.attention} needing review, ${entityTotals.failed} failed in the last 24 hours`
      ),
      label: "Records needing review",
      value: noneRead
        ? NOT_READ_TEXT
        : `${entityTotals.attention + entityTotals.failed}${atLeast}`,
    },
  ];
};

/** The shown status is stale when it is older than this many refresh intervals. */
const STALE_AFTER_INTERVALS = 2;

/**
 * True when the status on the page was loaded more than two refresh intervals ago. Both times are
 * read from the browser clock (the load time is the moment the answer arrived), so a difference
 * between the browser clock and the server clock cannot hide or fake the warning. A page with no
 * refresh interval (the UI lab) has no such limit.
 */
export const isStatusStale = (
  loadedAtMs: number,
  nowMs: number,
  refreshMs: number
): boolean =>
  refreshMs > 0 && nowMs - loadedAtMs > refreshMs * STALE_AFTER_INTERVALS;
