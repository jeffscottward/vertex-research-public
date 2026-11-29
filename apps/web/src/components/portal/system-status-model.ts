import type {
  SystemEntityGroup,
  SystemEntityItem,
  SystemEntityState,
  SystemServiceGroup,
  SystemServiceItem,
  SystemServiceState,
  SystemStatusOverallState,
  SystemStatusOverviewOutput,
  SystemStatusTone,
} from "@darkfactory/api";

// Pure view-model for the unified Vertex System Status Page (/status).
// Provides deterministic filtering, grouping, badge metadata, and search across
// every Vertex service, sub-item, and governed entity. No React or DOM imports.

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
    healthy: "Operational",
    inactive: "Idle & off",
    issues: "Needs attention",
  };

export const SECTION_VIEW_LABELS: Readonly<Record<StatusSectionView, string>> =
  {
    all: "All",
    entities: "Entities",
    services: "Services",
  };

export const OVERALL_BADGE: Readonly<
  Record<
    SystemStatusOverallState,
    Readonly<{ label: string; tone: SystemStatusTone }>
  >
> = {
  degraded: { label: "Degraded", tone: "warning" },
  operational: { label: "All systems operational", tone: "success" },
  outage: { label: "Service outage", tone: "destructive" },
};

export const SERVICE_STATE_BADGE: Readonly<
  Record<
    SystemServiceState,
    Readonly<{ label: string; tone: SystemStatusTone }>
  >
> = {
  degraded: { label: "Degraded", tone: "warning" },
  idle: { label: "Disabled", tone: "neutral" },
  operational: { label: "Operational", tone: "success" },
  outage: { label: "Outage", tone: "destructive" },
  unconfigured: { label: "Not configured", tone: "neutral" },
};

export const ENTITY_STATE_BADGE: Readonly<
  Record<SystemEntityState, Readonly<{ label: string; tone: SystemStatusTone }>>
> = {
  attention: { label: "Needs review", tone: "warning" },
  failed: { label: "Failures", tone: "destructive" },
  healthy: { label: "Active", tone: "success" },
  idle: { label: "Empty", tone: "neutral" },
  unconfigured: { label: "Unwired", tone: "neutral" },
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
    description: "Optional platform capabilities declared in capabilities.yaml",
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
    description: "Current trading-day go-live order drafts awaiting review",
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

const matchesServiceState = (
  state: SystemServiceState,
  filter: StatusStateFilter
): boolean => {
  if (filter === "all") return true;
  if (filter === "issues") return state === "outage" || state === "degraded";
  if (filter === "healthy") return state === "operational";
  return state === "idle" || state === "unconfigured";
};

const matchesEntityState = (
  state: SystemEntityState,
  filter: StatusStateFilter
): boolean => {
  if (filter === "all") return true;
  if (filter === "issues") return state === "failed" || state === "attention";
  if (filter === "healthy") return state === "healthy";
  return state === "idle" || state === "unconfigured";
};

const normalizedQuery = (query: string): string => query.trim().toLowerCase();

/** Filters Vertex services by health bucket and free-text query (including sub-items). */
export const filterServices = (
  services: readonly SystemServiceItem[],
  stateFilter: StatusStateFilter,
  query: string
): readonly SystemServiceItem[] => {
  const needle = normalizedQuery(query);
  return services.filter((service) => {
    if (!matchesServiceState(service.state, stateFilter)) return false;
    if (needle.length === 0) return true;
    const fields = [
      service.name,
      service.id,
      service.reason,
      service.nextStep,
      ...service.subItems.flatMap((sub) => [sub.name, sub.detail]),
    ];
    return fields.some((field) => field.toLowerCase().includes(needle));
  });
};

/** Filters governed Vertex entities by health bucket and free-text query. */
export const filterEntities = (
  entities: readonly SystemEntityItem[],
  stateFilter: StatusStateFilter,
  query: string
): readonly SystemEntityItem[] => {
  const needle = normalizedQuery(query);
  return entities.filter((entity) => {
    if (!matchesEntityState(entity.state, stateFilter)) return false;
    if (needle.length === 0) return true;
    const fields = [
      entity.name,
      entity.id,
      entity.summary,
      ...entity.breakdown.map((entry) => entry.label),
    ];
    return fields.some((field) => field.toLowerCase().includes(needle));
  });
};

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

/** Groups governed entities in canonical domain order, omitting empty groups. */
export const groupEntities = (
  entities: readonly SystemEntityItem[]
): readonly GroupedEntities[] =>
  ENTITY_GROUP_ORDER.flatMap((group) => {
    const items = entities.filter((entity) => entity.group === group);
    if (items.length === 0) return [];
    const meta = ENTITY_GROUP_META[group];
    return [{ description: meta.description, group, items, label: meta.label }];
  });

/** Counts how many total services + entities fall into each state filter bucket. */
export const filterBucketCounts = (
  data: SystemStatusOverviewOutput
): Readonly<Record<StatusStateFilter, number>> => ({
  all: data.services.length + data.entities.length,
  healthy:
    data.services.filter((s) => matchesServiceState(s.state, "healthy"))
      .length +
    data.entities.filter((e) => matchesEntityState(e.state, "healthy")).length,
  inactive:
    data.services.filter((s) => matchesServiceState(s.state, "inactive"))
      .length +
    data.entities.filter((e) => matchesEntityState(e.state, "inactive")).length,
  issues:
    data.services.filter((s) => matchesServiceState(s.state, "issues")).length +
    data.entities.filter((e) => matchesEntityState(e.state, "issues")).length,
});
