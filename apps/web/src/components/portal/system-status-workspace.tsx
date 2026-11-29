"use client";

import {
  createApiClient,
  type SystemEntityItem,
  type SystemServiceItem,
  type SystemStatusOverviewOutput,
} from "@darkfactory/api";
import {
  Button,
  EmptyState,
  Input,
  Panel,
  Skeleton,
  StatCard,
  StatusBadge,
  cn,
} from "@darkfactory/ui";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  Search,
  X,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { loadFailedLabel, statusTime } from "../status-time.ts";
import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import {
  describePortfolioMonitorFailure,
  type PortfolioMonitorFailure,
} from "./portfolio-monitor-client.ts";
import {
  ENTITY_STATE_BADGE,
  OVERALL_BADGE,
  SECTION_VIEW_LABELS,
  SERVICE_STATE_BADGE,
  STATE_FILTER_LABELS,
  STATUS_SECTION_VIEWS,
  STATUS_STATE_FILTERS,
  type StatusSectionView,
  type StatusStateFilter,
  filterBucketCounts,
  filterEntities,
  filterServices,
  groupEntities,
  groupServices,
} from "./system-status-model.ts";

// Unified read-only Status Page workspace (/status).
// Surfaces live health across all Vertex services (control plane, QuantVPS containers,
// market/broker feeds, rig trading engines, platform capabilities) and all governed
// Vertex entities (agent tasks, papers, strategies, backtests, deployment requests,
// autopilot campaigns, optimizations, alerts, go-live drafts) in one filterable view.

const SYSTEM_STATUS_REFRESH_MS = 30_000;

export interface SystemStatusGateway {
  readonly overview: () => Promise<SystemStatusOverviewOutput>;
}

export const createBrowserSystemStatusGateway = (): SystemStatusGateway => {
  let gateway: SystemStatusGateway | undefined;
  return Object.freeze({
    overview: () => {
      if (gateway === undefined) {
        const client = createApiClient({ baseUrl: window.location.origin });
        gateway = {
          overview: () => client.systemStatus.overview({}),
        };
      }
      return gateway.overview();
    },
  });
};

const DEFAULT_GATEWAY = createBrowserSystemStatusGateway();

type LoadState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{
      kind: "ready";
      data: SystemStatusOverviewOutput;
      refreshError: string | null;
    }>
  | Readonly<{ kind: "forbidden" }>
  | Readonly<{
      kind: "error";
      failedAt: number;
      failure: PortfolioMonitorFailure;
    }>;

const OverallIcon = ({
  state,
}: Readonly<{ state: SystemStatusOverviewOutput["overall"]["state"] }>) => {
  if (state === "operational") {
    return (
      <CheckCircle2
        aria-hidden="true"
        className="size-5 shrink-0 text-success-foreground"
      />
    );
  }
  if (state === "degraded") {
    return (
      <AlertTriangle
        aria-hidden="true"
        className="size-5 shrink-0 text-warning-foreground"
      />
    );
  }
  return (
    <XCircle aria-hidden="true" className="size-5 shrink-0 text-destructive" />
  );
};

const ServiceRow = ({
  expanded,
  now,
  onToggle,
  service,
}: Readonly<{
  expanded: boolean;
  now: Date;
  onToggle: (id: string) => void;
  service: SystemServiceItem;
}>) => {
  const badge = SERVICE_STATE_BADGE[service.state];
  const hasDetails = service.subItems.length > 0;

  return (
    <article
      className="space-y-3 border-b p-4 last:border-b-0"
      data-service-id={service.id}
      data-service-state={service.state}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium text-sm">{service.name}</h3>
            <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
          </div>
          <p className="text-foreground text-sm">{service.reason}</p>
          <p className="text-muted-foreground text-xs">
            Next step: {service.nextStep}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasDetails ? (
            <Button
              aria-controls={`service-subitems-${service.id}`}
              aria-expanded={expanded}
              className="min-h-11 gap-1.5"
              onClick={() => onToggle(service.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              {expanded ? (
                <ChevronUp aria-hidden="true" className="size-4" />
              ) : (
                <ChevronDown aria-hidden="true" className="size-4" />
              )}
              <span>
                {expanded ? "Hide" : "Details"} ({service.subItems.length})
              </span>
            </Button>
          ) : null}
          <Link
            aria-label={`Open ${service.name}`}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-foreground text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            href={service.href}
            prefetch={false}
          >
            <span>Open</span>
            <ExternalLink aria-hidden="true" className="size-3.5" />
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
        {service.metrics.map((metric) => (
          <span
            className="inline-flex items-center gap-1 rounded-md bg-muted/50 px-2 py-0.5 tabular-nums"
            key={`${service.id}-${metric.label}`}
          >
            <span className="text-muted-foreground">{metric.label}:</span>
            <span className="font-medium text-foreground">{metric.value}</span>
          </span>
        ))}
        <span className="text-muted-foreground tabular-nums">
          {service.since === null
            ? "No prior state timestamp"
            : `Updated ${statusTime(service.since, now)}`}
        </span>
      </div>

      {hasDetails && expanded ? (
        <ul
          aria-label={`${service.name} sub-items`}
          className="space-y-1.5 rounded-lg border bg-muted/20 p-3"
          id={`service-subitems-${service.id}`}
        >
          {service.subItems.map((sub) => {
            const subBadge = SERVICE_STATE_BADGE[sub.state];
            return (
              <li
                className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5 text-xs last:border-b-0 last:pb-0"
                key={sub.id}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium font-mono text-foreground">
                      {sub.name}
                    </span>
                    <StatusBadge status={subBadge.tone}>
                      {subBadge.label}
                    </StatusBadge>
                  </div>
                  <p className="text-muted-foreground">{sub.detail}</p>
                </div>
                <span className="text-muted-foreground tabular-nums">
                  {sub.since === null
                    ? "No event timestamp"
                    : statusTime(sub.since, now)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </article>
  );
};

const EntityCard = ({
  entity,
  now,
}: Readonly<{ entity: SystemEntityItem; now: Date }>) => {
  const badge = ENTITY_STATE_BADGE[entity.state];
  return (
    <article
      className="flex flex-col justify-between gap-3 rounded-lg border bg-card p-4"
      data-entity-id={entity.id}
      data-entity-state={entity.state}
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h3 className="font-medium text-sm">{entity.name}</h3>
            <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
          </div>
          <span className="font-semibold text-2xl tabular-nums">
            {entity.total}
          </span>
        </div>

        <p className="text-muted-foreground text-xs">{entity.summary}</p>

        {entity.breakdown.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {entity.breakdown.map((entry) => (
              <StatusBadge
                key={`${entity.id}-${entry.label}`}
                status={entry.tone}
              >
                {entry.count} {entry.label}
              </StatusBadge>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-xs">
        <span className="text-muted-foreground tabular-nums">
          {entity.updatedAt === null
            ? "No activity timestamp"
            : `Updated ${statusTime(entity.updatedAt, now)}`}
        </span>
        <Link
          aria-label={`Inspect ${entity.name}`}
          className="inline-flex min-h-11 items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          href={entity.href}
          prefetch={false}
        >
          <span>Inspect</span>
          <ExternalLink aria-hidden="true" className="size-3.5" />
        </Link>
      </div>
    </article>
  );
};

export interface SystemStatusWorkspaceProps {
  readonly gateway?: SystemStatusGateway;
  readonly now?: () => Date;
  readonly refreshMs?: number;
}

const DEFAULT_NOW = (): Date => new Date();

export const SystemStatusWorkspace = ({
  gateway = DEFAULT_GATEWAY,
  now = DEFAULT_NOW,
  refreshMs = SYSTEM_STATUS_REFRESH_MS,
}: SystemStatusWorkspaceProps) => {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [stateFilter, setStateFilter] = useState<StatusStateFilter>("all");
  const [sectionView, setSectionView] = useState<StatusSectionView>("all");
  const [query, setQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<
    Readonly<Record<string, true>>
  >({});

  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const nowRef = useRef(now);
  nowRef.current = now;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (background = false) => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      inFlightRef.current = true;
      if (background) {
        setRefreshing(true);
      }
      try {
        const data = await gateway.overview();
        if (!mountedRef.current || requestId !== requestIdRef.current) return;
        setState({ data, kind: "ready", refreshError: null });
      } catch (error) {
        if (!mountedRef.current || requestId !== requestIdRef.current) return;
        const failure = describePortfolioMonitorFailure(error);
        if (failure.kind === "forbidden") {
          setState({ kind: "forbidden" });
        } else {
          setState((previous) =>
            previous.kind === "ready"
              ? { ...previous, refreshError: failure.message }
              : { failedAt: nowRef.current().getTime(), failure, kind: "error" }
          );
        }
      } finally {
        if (mountedRef.current && requestId === requestIdRef.current) {
          inFlightRef.current = false;
          setRefreshing(false);
        }
      }
    },
    [gateway]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (!autoRefresh || refreshMs <= 0 || state.kind === "forbidden") return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !inFlightRef.current) {
        void load(true);
      }
    }, refreshMs);
    return () => window.clearInterval(timer);
  }, [autoRefresh, load, refreshMs, state.kind]);

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((current) => {
      if (current[id]) {
        const { [id]: _, ...rest } = current;
        return rest;
      }
      return { ...current, [id]: true };
    });
  }, []);

  if (state.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-6" role="status">
        <span className="sr-only">
          Checking status across all Vertex services and entities
        </span>
        <Skeleton className="h-28 w-full rounded-xl" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </div>
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }
  if (state.kind === "forbidden") {
    return <OperatorAccessRequired feature="system-status" />;
  }
  if (state.kind === "error") {
    const currentNow = now();
    return (
      <Panel
        actions={
          <Button
            className="min-h-11 gap-1.5"
            disabled={refreshing}
            onClick={() => void load(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcw aria-hidden="true" className="size-4" />
            <span>Retry</span>
          </Button>
        }
        description={state.failure.message}
        role="alert"
        title={loadFailedLabel(state.failedAt, currentNow)}
      >
        <p className="text-muted-foreground text-sm">
          System status could not be loaded. No trading state or configuration
          was changed.
        </p>
      </Panel>
    );
  }

  const currentNow = now();
  const { data, refreshError } = state;
  const overallBadge = OVERALL_BADGE[data.overall.state];
  const bucketCounts = filterBucketCounts(data);
  const visibleServices =
    sectionView === "entities"
      ? []
      : filterServices(data.services, stateFilter, query);
  const visibleEntities =
    sectionView === "services"
      ? []
      : filterEntities(data.entities, stateFilter, query);
  const serviceGroups = groupServices(visibleServices);
  const entityGroups = groupEntities(visibleEntities);
  const hasVisibleResults = serviceGroups.length > 0 || entityGroups.length > 0;
  const issueServices =
    data.overall.counts.outage + data.overall.counts.degraded;
  const entityIssues =
    data.overall.entityTotals.attention + data.overall.entityTotals.failed;

  return (
    <div className="space-y-6">
      <Panel
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {refreshMs > 0 ? (
              <Button
                aria-pressed={autoRefresh}
                className="min-h-11 gap-1.5"
                onClick={() => setAutoRefresh((enabled) => !enabled)}
                size="sm"
                type="button"
                variant="outline"
              >
                {autoRefresh ? (
                  <PauseCircle aria-hidden="true" className="size-4" />
                ) : (
                  <PlayCircle aria-hidden="true" className="size-4" />
                )}
                <span>
                  {autoRefresh ? "Auto-refresh on" : "Auto-refresh paused"}
                </span>
              </Button>
            ) : null}
            <Button
              className="min-h-11 gap-1.5"
              disabled={refreshing}
              onClick={() => void load(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              <RotateCcw
                aria-hidden="true"
                className={cn(
                  "size-4",
                  refreshing && "motion-safe:animate-spin"
                )}
              />
              <span>{refreshing ? "Refreshing" : "Refresh"}</span>
            </Button>
          </div>
        }
        description={`Checked ${statusTime(data.checkedAt, currentNow)} across ${data.overall.counts.total} services and ${data.overall.entityTotals.trackedTypes} entity domains`}
        headingId="system-status-summary-heading"
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <OverallIcon state={data.overall.state} />
            <span>{data.overall.headline}</span>
            <StatusBadge status={overallBadge.tone}>
              {overallBadge.label}
            </StatusBadge>
          </span>
        }
      >
        {refreshError === null ? (
          <p className="text-muted-foreground text-sm">
            Read-only operational overview of Vertex control plane, QuantVPS
            execution stack, market data feeds, rig engine timers, platform
            capabilities, and governed database entities.
          </p>
        ) : (
          <div
            className="rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning-foreground"
            role="alert"
          >
            Background refresh failed ({refreshError}). Showing last verified
            snapshot from {statusTime(data.checkedAt, currentNow)}.
          </div>
        )}
      </Panel>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          description={`${data.overall.counts.idle} disabled, ${data.overall.counts.unconfigured} unconfigured`}
          label="Operational services"
          value={`${data.overall.counts.operational}/${data.overall.counts.total}`}
        />
        <StatCard
          description={`${data.overall.counts.outage} outage, ${data.overall.counts.degraded} degraded`}
          label="Service issues"
          value={issueServices}
        />
        <StatCard
          description={`${data.overall.entityTotals.active} active across ${data.overall.entityTotals.trackedTypes} domains`}
          label="Governed entities"
          value={data.overall.entityTotals.totalRecords}
        />
        <StatCard
          description={`${data.overall.entityTotals.attention} awaiting review, ${data.overall.entityTotals.failed} failed`}
          label="Entity attention"
          value={entityIssues}
        />
      </div>

      <section
        aria-label="Status filters"
        className="flex flex-col gap-3 rounded-xl border bg-card p-4 lg:flex-row lg:items-center lg:justify-between"
      >
        <div className="relative w-full lg:max-w-sm">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Filter services and entities"
            className="min-h-11 pr-11 pl-9"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by service, container, unit, or entity"
            type="text"
            value={query}
          />
          {query.length > 0 ? (
            <button
              aria-label="Clear filter query"
              className="absolute top-1/2 right-0 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setQuery("")}
              type="button"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            aria-label="Filter by health state"
            className="flex flex-wrap items-center gap-1.5"
            role="group"
          >
            {STATUS_STATE_FILTERS.map((filter) => (
              <Button
                aria-pressed={stateFilter === filter}
                className="min-h-11 tabular-nums"
                key={filter}
                onClick={() => setStateFilter(filter)}
                size="sm"
                type="button"
                variant={stateFilter === filter ? "default" : "outline"}
              >
                {STATE_FILTER_LABELS[filter]} ({bucketCounts[filter]})
              </Button>
            ))}
          </div>

          <div
            aria-label="Filter by section"
            className="flex flex-wrap items-center gap-1.5 sm:border-l sm:pl-2"
            role="group"
          >
            {STATUS_SECTION_VIEWS.map((view) => (
              <Button
                aria-pressed={sectionView === view}
                className="min-h-11 min-w-11"
                key={view}
                onClick={() => setSectionView(view)}
                size="sm"
                type="button"
                variant={sectionView === view ? "secondary" : "ghost"}
              >
                {SECTION_VIEW_LABELS[view]}
              </Button>
            ))}
          </div>
        </div>
      </section>

      {hasVisibleResults ? null : (
        <EmptyState
          action={
            <Button
              className="min-h-11"
              onClick={() => {
                setQuery("");
                setStateFilter("all");
                setSectionView("all");
              }}
              type="button"
              variant="outline"
            >
              Reset filters
            </Button>
          }
          description="No Vertex services or entities match the active search and filter criteria."
          title="No matching status items"
        />
      )}

      {serviceGroups.length > 0 ? (
        <div className="space-y-4">
          {serviceGroups.map((group) => (
            <Panel
              description={group.description}
              flush
              headingId={`status-group-${group.group}`}
              key={group.group}
              title={`${group.label} (${group.items.length})`}
            >
              <div>
                {group.items.map((service) => (
                  <ServiceRow
                    expanded={Boolean(expandedIds[service.id])}
                    key={service.id}
                    now={currentNow}
                    onToggle={toggleExpanded}
                    service={service}
                  />
                ))}
              </div>
            </Panel>
          ))}
        </div>
      ) : null}

      {entityGroups.length > 0 ? (
        <div className="space-y-4">
          {entityGroups.map((group) => (
            <Panel
              description={group.description}
              headingId={`status-entity-group-${group.group}`}
              key={group.group}
              title={`${group.label} (${group.items.length})`}
            >
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {group.items.map((entity) => (
                  <EntityCard
                    entity={entity}
                    key={entity.id}
                    now={currentNow}
                  />
                ))}
              </div>
            </Panel>
          ))}
        </div>
      ) : null}
    </div>
  );
};
