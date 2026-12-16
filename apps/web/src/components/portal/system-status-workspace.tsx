"use client";

import {
  createApiClient,
  SYSTEM_STATUS_REFRESH_SECONDS,
  type SystemStatusOverviewOutput,
} from "@darkfactory/api";
import {
  Button,
  cn,
  EmptyState,
  IconButton,
  Input,
  Panel,
  Skeleton,
  StatCard,
  StatusBadge,
} from "@darkfactory/ui";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  RotateCcw,
  Search,
  Timer,
  TimerOff,
  X,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { loadFailedLabel, statusTime } from "../status-time.ts";
import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { type ApiFailure, describeApiFailure } from "./api-failure.ts";
import {
  ENTITY_STATE_BADGE,
  entityTotalText,
  filterBucketCounts,
  groupEntities,
  groupServices,
  isStatusStale,
  OVERALL_BADGE,
  SECTION_VIEW_LABELS,
  SERVICE_STATE_BADGE,
  STATE_FILTER_LABELS,
  STATUS_SECTION_VIEWS,
  STATUS_STATE_FILTERS,
  type StatusSectionView,
  type StatusStateFilter,
  type SystemEntityItem,
  type SystemServiceItem,
  statusSummaryCards,
  visibleStatusItems,
} from "./system-status-model.ts";

// Unified read-only Status Page workspace (/status): the state of every Vertex service and the
// counts of every governed record type, in one filterable view.
//
// The page shares the web app and the control-plane database with what it reports, so its own
// requests can fail or hang. Three rules keep an old answer from reading as the current state:
// - every request has a deadline; no answer in time is a refresh failure,
// - the Refresh button stays enabled and a click replaces the pending request,
// - a clock that a timer advances shows a warning when the status on the page is older than two
//   refresh intervals, also while a request is pending.

// The contract interval: the IBKR stale limit of the overview is derived from it.
const SYSTEM_STATUS_REFRESH_MS = SYSTEM_STATUS_REFRESH_SECONDS * 1000;
const REQUEST_DEADLINE_MS = 20_000;
const REQUEST_DEADLINE_TEXT =
  "The status request did not answer within 20 seconds";
// How often the page clock advances. The stale warning appears at most this long after its limit.
const CLOCK_TICK_MS = 5000;

export interface SystemStatusGateway {
  /** `signal` aborts when the page stops waiting for this request. */
  readonly overview: (
    signal: AbortSignal
  ) => Promise<SystemStatusOverviewOutput>;
}

export const createBrowserSystemStatusGateway = (): SystemStatusGateway => {
  let gateway: SystemStatusGateway | undefined;
  return Object.freeze({
    overview: (signal: AbortSignal) => {
      if (gateway === undefined) {
        const client = createApiClient({ baseUrl: window.location.origin });
        gateway = {
          overview: (requestSignal) =>
            client.systemStatus.overview({}, { signal: requestSignal }),
        };
      }
      return gateway.overview(signal);
    },
  });
};

const DEFAULT_GATEWAY = createBrowserSystemStatusGateway();

type LoadState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{
      kind: "ready";
      data: SystemStatusOverviewOutput;
      // Browser clock time at which this answer arrived.
      loadedAt: number;
      refreshError: string | null;
    }>
  | Readonly<{ kind: "forbidden" }>
  | Readonly<{ kind: "unauthorized" }>
  | Readonly<{ kind: "error"; failedAt: number; message: string }>;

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

const ROW_TINT: Readonly<Partial<Record<SystemServiceItem["state"], string>>> =
  {
    degraded: "bg-warning-subtle/30",
    outage: "bg-destructive-subtle/30",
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
  const headingId = `service-name-${service.id}`;
  const detailsId = `service-subitems-${service.id}`;

  return (
    <article
      aria-labelledby={headingId}
      className={cn(
        "space-y-1.5 border-b px-3.5 py-2.5 last:border-b-0",
        ROW_TINT[service.state]
      )}
      data-service-id={service.id}
      data-service-state={service.state}
    >
      {/* Compact matrix row: summary asks for 16rem before actions wrap on narrow viewports. */}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <div
          className="min-w-0 grow basis-64 space-y-1"
          data-service-summary=""
        >
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium text-sm" id={headingId}>
              {service.name}
            </h3>
            <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
          </div>
          <p className="text-muted-foreground text-xs">
            <span className="text-foreground">{service.reason}</span>
            {" · "}
            Next step: {service.nextStep}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {service.metrics.map((metric) => (
              <span
                className="inline-flex items-center gap-1 rounded-md bg-muted/50 px-2 py-0.5 text-xs tabular-nums"
                key={`${service.id}-${metric.label}`}
              >
                <span className="text-muted-foreground">{metric.label}:</span>
                <span className="font-medium text-foreground">
                  {metric.value}
                </span>
              </span>
            ))}
            <span className="text-muted-foreground text-xs tabular-nums">
              {service.since === null
                ? "Source reports no time for this state"
                : `Since ${statusTime(service.since, now)}`}
            </span>
          </div>
        </div>

        <div
          className="flex shrink-0 flex-wrap items-center gap-1.5"
          data-service-actions=""
        >
          {hasDetails ? (
            // One label for both states (the state is aria-expanded and the chevron), so the
            // button keeps its width. aria-controls names the list only while it is in the page.
            <Button
              {...(expanded ? { "aria-controls": detailsId } : {})}
              aria-expanded={expanded}
              className="tabular-nums"
              onClick={() => onToggle(service.id)}
              size="sm"
              type="button"
              variant="outline"
            >
              <ChevronDown
                aria-hidden="true"
                className={cn("size-4", expanded && "rotate-180")}
              />
              <span>Details ({service.subItems.length})</span>
            </Button>
          ) : null}
          {service.href === null ? null : (
            <Button asChild size="sm" variant="outline">
              <Link
                aria-label={`Open ${service.name}`}
                href={service.href}
                prefetch={false}
              >
                <span>Open</span>
                <ArrowRight aria-hidden="true" className="size-3.5" />
              </Link>
            </Button>
          )}
        </div>
      </div>

      {hasDetails && expanded ? (
        <ul
          aria-label={`${service.name} sub-items`}
          className="space-y-1.5 rounded-lg border bg-muted/20 p-3"
          id={detailsId}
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
                    ? "No state start reported"
                    : `Since ${statusTime(sub.since, now)}`}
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
  const headingId = `record-name-${entity.id}`;
  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-3.5 py-2.5 last:border-b-0"
      data-entity-id={entity.id}
      data-entity-state={entity.state}
    >
      <div className="min-w-0 flex-1 basis-48 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium text-sm" id={headingId}>
            {entity.name}
          </h3>
          <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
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

      <div className="flex shrink-0 items-center gap-3">
        <div className="text-right">
          <span
            className={cn(
              "block font-semibold tabular-nums",
              entity.total === null
                ? "text-muted-foreground text-xs"
                : "text-base"
            )}
            data-entity-total=""
          >
            {entityTotalText(entity)}
          </span>
          <span className="block text-muted-foreground text-xs tabular-nums">
            {entity.updatedAt === null
              ? "No record time read"
              : `Updated ${statusTime(entity.updatedAt, now)}`}
          </span>
        </div>
        <Button asChild size="sm" variant="ghost">
          <Link
            aria-label={`Inspect ${entity.name}`}
            href={entity.href}
            prefetch={false}
          >
            <span>Inspect</span>
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        </Button>
      </div>
    </article>
  );
};

// Never disabled: a click while a request is pending replaces that request. The label does not
// change with the request state (aria-busy and the turning icon show it), so the row keeps its
// width. A native button under asChild, because Button sets aria-busy only with `loading`,
// which also disables it.
const RefreshButton = ({
  label,
  onRefresh,
  pending,
}: Readonly<{
  label: "Refresh" | "Retry";
  onRefresh: () => void;
  pending: boolean;
}>) => (
  <Button asChild size="sm" variant="outline">
    <button aria-busy={pending} onClick={onRefresh} type="button">
      <RotateCcw
        aria-hidden="true"
        className={cn("size-4", pending && "motion-safe:animate-spin")}
      />
      <span>{label}</span>
    </button>
  </Button>
);

type StatusLoader = Readonly<{
  autoRefresh: boolean;
  /** Browser clock in epoch milliseconds; a timer and every answer advance it. */
  clock: number;
  load: () => void;
  pending: boolean;
  state: LoadState;
  toggleAutoRefresh: () => void;
}>;

/** Loads the overview, repeats the load on a timer and keeps the page clock. */
const useStatusLoader = (
  gateway: SystemStatusGateway,
  now: () => Date,
  refreshMs: number
): StatusLoader => {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [pending, setPending] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  // State, so the stale warning appears when the timer advances it and not only on a render.
  const [clock, setClock] = useState(() => now().getTime());

  const nowRef = useRef(now);
  nowRef.current = now;
  // Stops the wait for the pending request. Null when no request is pending.
  const cancelPendingRef = useRef<(() => void) | null>(null);
  const lastAnswerAtRef = useRef(0);

  const load = useCallback(() => {
    // A new request replaces the pending one: the answer of the replaced request is ignored.
    cancelPendingRef.current?.();
    const controller = new AbortController();
    let waiting = true;
    const stopWaiting = () => {
      waiting = false;
      window.clearTimeout(deadline);
    };
    const settle = (apply: (at: number) => void) => {
      if (!waiting) return;
      stopWaiting();
      cancelPendingRef.current = null;
      const at = nowRef.current().getTime();
      lastAnswerAtRef.current = at;
      setPending(false);
      setClock(at);
      apply(at);
    };
    const fail = (failure: ApiFailure) =>
      settle((at) => {
        if (failure.kind === "forbidden" || failure.kind === "unauthorized") {
          setState({ kind: failure.kind });
          return;
        }
        setState((previous) =>
          previous.kind === "ready"
            ? { ...previous, refreshError: failure.message }
            : { failedAt: at, kind: "error", message: failure.message }
        );
      });
    // The page stops waiting at the deadline, also when the request itself never settles.
    const deadline = window.setTimeout(() => {
      fail({
        code: "CLIENT_DEADLINE",
        kind: "error",
        message: REQUEST_DEADLINE_TEXT,
      });
      controller.abort();
    }, REQUEST_DEADLINE_MS);
    cancelPendingRef.current = () => {
      stopWaiting();
      controller.abort();
    };
    setPending(true);
    // The async call turns a gateway that throws before it returns a promise into a rejection.
    (async () => await gateway.overview(controller.signal))().then(
      (overview) =>
        settle((at) =>
          setState({
            data: overview,
            kind: "ready",
            loadedAt: at,
            refreshError: null,
          })
        ),
      (error: unknown) => fail(describeApiFailure(error))
    );
  }, [gateway]);

  useEffect(() => {
    load();
    return () => cancelPendingRef.current?.();
  }, [load]);

  // Only these two states print a time that depends on the clock; the loading, sign-in and
  // operator access panels are fixed texts and must not render again every tick.
  const clockRuns = state.kind === "ready" || state.kind === "error";

  useEffect(() => {
    if (!clockRuns) return;
    const readClock = () => setClock(nowRef.current().getTime());
    // A browser slows the timers of a hidden tab, so a return to the tab reads the clock at
    // once: old status then shows its warning without a wait for the next tick.
    const onVisibility = () => {
      if (document.visibilityState === "visible") readClock();
    };
    const timer = window.setInterval(readClock, CLOCK_TICK_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [clockRuns]);

  // 401 and 403 cannot be fixed by asking again: the timer stops (as on the Deployments page).
  const polling =
    autoRefresh &&
    refreshMs > 0 &&
    state.kind !== "forbidden" &&
    state.kind !== "unauthorized";

  useEffect(() => {
    if (!polling) return;
    // A tick starts no second request: only a click on Refresh replaces a pending request.
    const refreshIfIdle = () => {
      if (
        document.visibilityState === "visible" &&
        cancelPendingRef.current === null
      ) {
        load();
      }
    };
    // Ticks are skipped while the tab is hidden, so a return to the tab asks at once when the
    // last answer is at least one interval old.
    const onVisibility = () => {
      if (nowRef.current().getTime() - lastAnswerAtRef.current >= refreshMs) {
        refreshIfIdle();
      }
    };
    const timer = window.setInterval(refreshIfIdle, refreshMs);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load, polling, refreshMs]);

  const toggleAutoRefresh = useCallback(
    () => setAutoRefresh((enabled) => !enabled),
    []
  );

  return { autoRefresh, clock, load, pending, state, toggleAutoRefresh };
};

type ReadyState = Extract<LoadState, { kind: "ready" }>;

const StatusSummaryPanel = ({
  loader,
  ready,
  refreshMs,
}: Readonly<{
  loader: StatusLoader;
  ready: ReadyState;
  refreshMs: number;
}>) => {
  const { data, refreshError } = ready;
  const overallBadge = OVERALL_BADGE[data.overall.state];
  const dataTime = statusTime(data.checkedAt, new Date(loader.clock));
  const stale = isStatusStale(ready.loadedAt, loader.clock, refreshMs);
  const timerOn = refreshMs > 0;
  const refreshText = loader.autoRefresh
    ? ` Auto-refresh every ${Math.round(refreshMs / 1000)} s.`
    : " Auto-refresh paused.";

  return (
    <Panel
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {timerOn ? (
            // One label for both states: the state is aria-pressed, the icon and the description
            // text of the panel.
            <Button
              aria-pressed={loader.autoRefresh}
              onClick={loader.toggleAutoRefresh}
              size="sm"
              type="button"
              variant="outline"
            >
              {loader.autoRefresh ? (
                <Timer aria-hidden="true" className="size-4" />
              ) : (
                <TimerOff aria-hidden="true" className="size-4" />
              )}
              <span>Auto-refresh</span>
            </Button>
          ) : null}
          <RefreshButton
            label="Refresh"
            onRefresh={loader.load}
            pending={loader.pending}
          />
        </div>
      }
      description={`Checked ${dataTime}: ${data.overall.counts.total} services and ${data.overall.entityTotals.trackedTypes} record types.${timerOn ? refreshText : ""}`}
      headingId="system-status-summary-heading"
      title={
        // A refresh that changes the headline or the badge is announced, not only painted.
        <span
          aria-atomic="true"
          aria-live="polite"
          className="inline-flex flex-wrap items-center gap-2"
          data-status-overall={data.overall.state}
        >
          <OverallIcon state={data.overall.state} />
          <span>{data.overall.headline}</span>
          <StatusBadge status={overallBadge.tone}>
            {overallBadge.label}
          </StatusBadge>
        </span>
      }
    >
      <div className="space-y-3">
        {refreshError === null && !stale ? null : (
          <div
            className="rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning-foreground"
            data-status-warning={
              refreshError === null ? "stale" : "refresh-failed"
            }
            role={refreshError === null ? "status" : "alert"}
          >
            {refreshError === null ? "" : `Refresh failed: ${refreshError}. `}
            Status below is from {dataTime}; newer status is not loaded.
          </div>
        )}
        <p className="text-muted-foreground text-sm">
          Read-only. A service state comes from a probe or from recorded
          collector results; a service that this page has no check for is shown
          as not probed. A record count that no query returned is shown as not
          read.
        </p>
      </div>
    </Panel>
  );
};

const StatusOverview = ({
  loader,
  ready,
  refreshMs,
}: Readonly<{
  loader: StatusLoader;
  ready: ReadyState;
  refreshMs: number;
}>) => {
  const [stateFilter, setStateFilter] = useState<StatusStateFilter>("all");
  const [sectionView, setSectionView] = useState<StatusSectionView>("all");
  const [query, setQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<
    Readonly<Record<string, true>>
  >({});

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((current) => {
      if (current[id]) {
        const { [id]: _, ...rest } = current;
        return rest;
      }
      return { ...current, [id]: true };
    });
  }, []);

  const { data } = ready;
  const currentNow = new Date(loader.clock);
  const bucketCounts = filterBucketCounts(data, sectionView, query);
  const visible = visibleStatusItems(data, sectionView, stateFilter, query);
  const serviceGroups = groupServices(visible.services);
  const entityGroups = groupEntities(visible.entities);

  return (
    <div className="space-y-6">
      <StatusSummaryPanel loader={loader} ready={ready} refreshMs={refreshMs} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {statusSummaryCards(data).map((card) => (
          <StatCard
            description={card.description}
            key={card.label}
            label={card.label}
            value={card.value}
          />
        ))}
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
            aria-label="Filter services and records"
            className="min-h-11 pr-11 pl-9"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by service, container, unit, or record type"
            type="text"
            value={query}
          />
          {query.length > 0 ? (
            <IconButton
              aria-label="Clear filter query"
              className="absolute top-1/2 right-0 m-0 -translate-y-1/2"
              onClick={() => setQuery("")}
              type="button"
            >
              <X aria-hidden="true" className="size-4" />
            </IconButton>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            aria-label="Filter by state"
            className="flex flex-wrap items-center gap-1.5"
            role="group"
          >
            {STATUS_STATE_FILTERS.map((filter) => (
              <Button
                aria-pressed={stateFilter === filter}
                key={filter}
                onClick={() => setStateFilter(filter)}
                size="sm"
                type="button"
                variant={stateFilter === filter ? "default" : "outline"}
              >
                <span>{STATE_FILTER_LABELS[filter]}</span>
                {/* Width for two digits: the counter changes with the query and each refresh. */}
                <span className="min-w-[4ch] text-right tabular-nums">
                  ({bucketCounts[filter]})
                </span>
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

      {serviceGroups.length > 0 || entityGroups.length > 0 ? null : (
        <EmptyState
          action={
            <Button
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
          description="No service or record type matches the query and the selected filters."
          title="No matching status items"
        />
      )}

      {serviceGroups.length > 0 || entityGroups.length > 0 ? (
        <div
          className={cn(
            "grid gap-5 xl:items-start",
            serviceGroups.length > 0 && entityGroups.length > 0
              ? "xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]"
              : "grid-cols-1"
          )}
          data-status-matrix=""
        >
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
                  flush
                  headingId={`status-entity-group-${group.group}`}
                  key={group.group}
                  title={`${group.label} (${group.items.length})`}
                >
                  <div>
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
      ) : null}
    </div>
  );
};

export interface SystemStatusWorkspaceProps {
  readonly gateway?: SystemStatusGateway;
  readonly now?: () => Date;
  /** Refresh interval in milliseconds. 0 switches the timer and the stale warning off. */
  readonly refreshMs?: number;
}

const DEFAULT_NOW = (): Date => new Date();

export const SystemStatusWorkspace = ({
  gateway = DEFAULT_GATEWAY,
  now = DEFAULT_NOW,
  refreshMs = SYSTEM_STATUS_REFRESH_MS,
}: SystemStatusWorkspaceProps) => {
  const loader = useStatusLoader(gateway, now, refreshMs);
  const { state } = loader;

  if (state.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-6" role="status">
        <span className="sr-only">
          Loading the status of Vertex services and records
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
  if (state.kind === "unauthorized") {
    // Asking again cannot help an ended session; signing in again does.
    return (
      <Panel
        actions={
          <Button asChild size="sm" variant="outline">
            <a href="/sign-in?callbackURL=%2Fstatus">Sign in again</a>
          </Button>
        }
        data-status-load="unauthorized"
        description="The server answered that this browser session is not signed in."
        role="alert"
        title="Session ended"
      >
        <p className="text-muted-foreground text-sm">
          Status refresh is stopped and no status is shown. After sign-in this
          page opens again.
        </p>
      </Panel>
    );
  }
  if (state.kind === "error") {
    return (
      <Panel
        actions={
          <RefreshButton
            label="Retry"
            onRefresh={loader.load}
            pending={loader.pending}
          />
        }
        data-status-load="error"
        description={state.message}
        role="alert"
        title={loadFailedLabel(state.failedAt, new Date(loader.clock))}
      >
        <p className="text-muted-foreground text-sm">
          System status could not be loaded. This page reads the control-plane
          database through the web app, so a failed first load can mean that the
          database or the web app itself is down. No trading state or
          configuration was changed.
        </p>
      </Panel>
    );
  }
  return <StatusOverview loader={loader} ready={state} refreshMs={refreshMs} />;
};
