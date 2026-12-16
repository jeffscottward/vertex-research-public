"use client";

import type {
  PortfolioMonitorMessage,
  PortfolioMonitorOutput,
  PortfolioMonitorPosition,
} from "@darkfactory/api";
import { Button, cn, Skeleton, StatusBadge } from "@darkfactory/ui";
import {
  CollapsibleSummary,
  type StickyTab,
  StickyTabs,
} from "@darkfactory/ui/client/page-sections";
import { RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { type ApiFailure, describeApiFailure } from "./api-failure.ts";
import {
  IbkrRecoveryButton,
  IbkrRecoveryPanel,
  type IbkrRecoveryProps,
  useIbkrRecovery,
} from "./ibkr-recovery-control.tsx";
import {
  AllocationChart,
  PnlChart,
  StopLadders,
} from "./portfolio-monitor-charts.tsx";
import {
  createBrowserPortfolioMonitorGateway,
  type PortfolioMonitorGateway,
} from "./portfolio-monitor-client.ts";
import { useStoredState } from "./portfolio-monitor-controls.tsx";
import {
  accountBadge,
  accountDataWithheld,
  ageSeconds,
  clock,
  completedToday,
  failureVisible,
  type Health,
  isOptionPosition,
  type MonitorSection,
  modeConfirmedText,
  monitorHealth,
  normalizeInterval,
  PNL_TONE_CLASS,
  REFRESH_INTERVALS,
  roundHandleFailureText,
  summaryStats,
} from "./portfolio-monitor-model.ts";
import {
  ExecutionsTable,
  OrdersTable,
  PositionsPanel,
  type RoundHandleFlags,
  roundHandleFlags,
} from "./portfolio-monitor-tables.tsx";
import { usePositionActions } from "./position-actions.tsx";
import {
  RiskCapBar,
  SegmentedPills,
  TerminalSplitPane,
} from "./terminal-controls.tsx";
import type { VertexOrdersGateway } from "./vertex-orders-client.ts";

export const INTERVAL_STORAGE_KEY = "vertex.monitor.interval.v1";
const ORDER_ACTIONS_NOTICE =
  "Close, Buy and Sell open a confirm dialog. Nothing is sent until you confirm there.";
export const READ_ONLY_NOTICE =
  "Read-only view of IBKR. Orders cannot be placed, changed or cancelled here.";

export interface PortfolioMonitorProps {
  // false: the server has no portfolio service address; no request is sent.
  readonly configured?: boolean;
  // Tab shown when ?tab= is absent or unknown; Positions by default.
  readonly defaultTab?: string;
  // Page views that do not read the snapshot (projection, Vertex orders); after the sections.
  readonly extraTabs?: readonly StickyTab[];
  readonly gateway?: PortfolioMonitorGateway;
  // ?tab= from the server request, so a deep link renders that tab on the first paint.
  readonly initialTab?: string | undefined;
  // Called after a tab's content opens (mounts), with that tab's value.
  readonly onTabShown?: (value: string) => void;
  // Owner order buttons (Close / Buy / Sell) per position; absent => read-only table.
  readonly ordersGateway?: VertexOrdersGateway;
  // The human "Send IBKR 2FA request" control. Absent or not configured => not shown.
  readonly recovery?: IbkrRecoveryProps;
  // Heading text; the Portfolio tab names its source.
  readonly title?: string;
}

/** The section tabs, in page order. The labels are the tab names in the sticky tab bar. */
const MONITOR_SECTION_TABS: readonly Readonly<{
  value: MonitorSection;
  label: string;
}>[] = [
  { label: "Positions", value: "positions" },
  { label: "Orders & stops", value: "orders-stops" },
  { label: "P&L", value: "pnl" },
  { label: "Allocation", value: "allocation" },
  { label: "Options", value: "options" },
];

type PositionActionCell = (
  position: PortfolioMonitorPosition,
  positions: readonly PortfolioMonitorPosition[]
) => ReactNode;

const NOT_CONFIGURED_FAILURE: ApiFailure = Object.freeze({
  code: "NOT_CONFIGURED",
  kind: "not-configured",
  message: "VERTEX_PORTFOLIO_URL is not set on this server",
});

// Polling cannot fix these, so the feed stops until the operator retries.
const TERMINAL_FAILURES: Readonly<Partial<Record<string, true>>> = {
  forbidden: true,
  "not-configured": true,
  unauthorized: true,
};

type Feed = Readonly<{
  snapshot: PortfolioMonitorOutput | null;
  failure: ApiFailure | null;
  fetchedAt: number | null;
  // Time of the first failure since the last success; null while requests succeed.
  failingSince: number | null;
}>;

// Delay before one quick retry after a transient failure, instead of a full poll interval.
export const SNAPSHOT_RETRY_MS = 2000;

// A request with no answer after this long counts as failed, so one stuck fetch cannot stop
// the polling (`busy` would stay set) without any message.
export const SNAPSHOT_TIMEOUT_MS = 15_000;

const snapshotWithTimeout = (
  gateway: PortfolioMonitorGateway
): Promise<PortfolioMonitorOutput> => {
  let timeout: number | undefined;
  // Executor form: the app's TypeScript lib predates Promise.withResolvers.
  const expired = new Promise<never>((_resolve, reject) => {
    timeout = window.setTimeout(
      () =>
        reject({
          code: "TIMEOUT",
          message: `No answer in ${SNAPSHOT_TIMEOUT_MS / 1000} s`,
        }),
      SNAPSHOT_TIMEOUT_MS
    );
  });
  return Promise.race([gateway.snapshot(), expired]).finally(() =>
    window.clearTimeout(timeout)
  );
};

// Polls the snapshot. A failed request keeps the last good snapshot and records the failure.
// A transient failure gets one quick retry. No request is sent while the page is hidden: iOS
// suspends the page and aborts its fetches, which is not a server fault. A terminal failure
// stops the polling; "Retry now" starts it again. `notConfigured` is the failure shown when
// `enabled` is false (it names the server setting that is missing).
export const useSnapshotFeed = (
  gateway: PortfolioMonitorGateway,
  intervalS: number,
  reloadKey: number,
  enabled: boolean,
  notConfigured: ApiFailure = NOT_CONFIGURED_FAILURE
): Feed => {
  const [feed, setFeed] = useState<Feed>({
    failingSince: null,
    failure: enabled ? null : notConfigured,
    fetchedAt: null,
    snapshot: null,
  });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let busy = false;
    // After a terminal failure (401/403/not configured) neither the timer nor
    // a return to the tab sends another request; only "Retry now" does.
    let stopped = false;
    let timer: number | undefined;
    let retryTimer: number | undefined;
    let retried = false;
    // A terminal failure stops polling; a transient one gets one quick retry per failure run.
    const onFailure = (error: unknown): void => {
      const failure = describeApiFailure(error);
      if (TERMINAL_FAILURES[failure.kind]) {
        stopped = true;
        window.clearInterval(timer);
      } else if (alive && !retried) {
        retried = true;
        retryTimer = window.setTimeout(() => void load(), SNAPSHOT_RETRY_MS);
      }
      if (alive)
        setFeed((current) => ({
          ...current,
          failingSince: current.failingSince ?? Date.now(),
          failure,
        }));
    };
    const load = async (): Promise<void> => {
      if (busy || stopped || document.visibilityState === "hidden") return;
      busy = true;
      window.clearTimeout(retryTimer);
      try {
        const snapshot = await snapshotWithTimeout(gateway);
        retried = false;
        if (alive)
          setFeed({
            failingSince: null,
            failure: null,
            fetchedAt: Date.now(),
            snapshot,
          });
      } catch (error) {
        onFailure(error);
      }
      busy = false;
    };
    void load();
    timer = window.setInterval(() => void load(), intervalS * 1000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load();
      return;
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.clearTimeout(retryTimer);
      return document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, gateway, intervalS, reloadKey]);
  return feed;
};

const ROUND_HANDLE_INTERVAL_MS = 60_000;

type RoundHandleFeed = Readonly<{
  flags: RoundHandleFlags | null;
  // The last failed check and when it failed; null after a check succeeds.
  failure: ApiFailure | null;
  failedAt: number | null;
}>;

// Polls the round-number check once a minute while Orders & stops is open, when the source has it.
const useRoundHandles = (
  gateway: PortfolioMonitorGateway,
  enabled: boolean
): RoundHandleFeed => {
  const [feed, setFeed] = useState<RoundHandleFeed>({
    failedAt: null,
    failure: null,
    flags: null,
  });
  const read = gateway.roundHandles;
  useEffect(() => {
    if (!enabled || read === undefined) return;
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const check = await read();
        if (alive)
          setFeed({
            failedAt: null,
            failure: null,
            flags: roundHandleFlags(check.flags),
          });
      } catch (error) {
        if (alive)
          setFeed({
            failedAt: Date.now(),
            failure: describeApiFailure(error),
            flags: null,
          });
      }
    };
    void load();
    const timer = window.setInterval(
      () => void load(),
      ROUND_HANDLE_INTERVAL_MS
    );
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [enabled, read]);
  return feed;
};

// One-second clock for the "N s ago" text and the stale rule.
export const useNow = (): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
};

const StatSub = ({ text }: { readonly text: string }) => (
  <dd className="text-muted-foreground text-xs tabular-nums">{text}</dd>
);

// CollapsibleSummary is the sole bordered surface: the stat cells have no inner border.
const SummaryGrid = ({
  snapshot,
  nowMs,
}: {
  readonly snapshot: PortfolioMonitorOutput;
  readonly nowMs: number;
}) => (
  <dl
    aria-label="Account summary"
    className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6"
  >
    {summaryStats(snapshot, nowMs).map((stat) => {
      return (
        <div className="min-w-0" data-stat={stat.key} key={stat.key}>
          <dt className="text-muted-foreground text-xs">{stat.label}</dt>
          <dd
            className={cn(
              "mt-0.5 truncate font-semibold text-lg tabular-nums",
              PNL_TONE_CLASS[stat.tone]
            )}
          >
            {stat.value}
          </dd>
          {stat.sub === null ? null : <StatSub text={stat.sub} />}
        </div>
      );
    })}
  </dl>
);

const MessageList = ({
  messages,
}: {
  readonly messages: readonly PortfolioMonitorMessage[];
}) => {
  if (messages.length === 0) return null;
  return (
    <details
      className="border-border border-t pt-2 text-muted-foreground text-xs"
      data-api-messages="true"
    >
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        API messages ({messages.length})
      </summary>
      <ul className="space-y-1 pb-3 tabular-nums">
        {messages.map((message, index) => {
          return (
            <li key={`${message.at}-${index}`}>
              {`${clock(message.at)} [${message.code}] ${message.message}`}
            </li>
          );
        })}
      </ul>
    </details>
  );
};

export const Banner = ({
  age,
  failure,
  fetchedAt,
  health,
  nowMs,
  snapshot,
}: {
  readonly age: number | null;
  readonly failure: ApiFailure | null;
  readonly fetchedAt: number | null;
  readonly health: Health;
  readonly nowMs: number;
  readonly snapshot: PortfolioMonitorOutput;
}) => {
  if (failure !== null) {
    return (
      <p
        className="rounded-md border border-destructive-border bg-destructive-subtle px-3 py-2 text-destructive text-sm"
        data-banner="failure"
        role="alert"
      >
        {`Cannot load a new snapshot (${failure.code}: ${failure.message}). Values below are from the last successful update at ${clock(fetchedAt)}.`}
      </p>
    );
  }
  if (health.key === "live") return null;
  // AccountModeAlert states the mismatch and its fix; the values are withheld, not out of date.
  if (health.key === "mode-mismatch") return null;
  const confirmed = modeConfirmedText(snapshot, nowMs);
  const detail =
    health.key === "updating"
      ? `Updating: the last request did not complete, so the page is retrying. Values below are from ${clock(fetchedAt)}.`
      : health.key === "stale"
        ? age === null
          ? `IBKR sent no data time in the snapshot fetched at ${clock(fetchedAt)}, so its age cannot be checked.`
          : `The IBKR data is ${Math.round(age)} s old.`
        : `${health.label}.${confirmed === null ? "" : ` ${confirmed}.`}`;
  const lastError =
    snapshot.status.lastError === null ? "" : ` ${snapshot.status.lastError}`;
  return (
    <p
      className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning-foreground"
      data-banner={health.key}
      role="status"
    >
      {`${detail}${lastError} Values may be out of date.`}
    </p>
  );
};

// Stands in for the summary grid until the first snapshot arrives.
const LoadingState = () => (
  <div
    aria-busy="true"
    className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6"
    data-monitor-state="loading"
    role="status"
  >
    <span className="sr-only">Loading IBKR snapshot</span>
    {Array.from({ length: 12 }, (_, index) => (
      <Skeleton className="h-[4.5rem]" key={index} />
    ))}
  </div>
);

export const FailureState = ({
  failure,
  onRetry,
}: {
  readonly failure: ApiFailure;
  readonly onRetry: () => void;
}) => {
  const notConfigured = failure.kind === "not-configured";
  return (
    <div
      className="space-y-2 rounded-md border border-border p-4"
      data-monitor-state={failure.kind}
      role={notConfigured ? "status" : "alert"}
    >
      <p className="font-medium text-sm">
        {notConfigured
          ? "IBKR monitor not configured"
          : "Cannot load the IBKR snapshot"}
      </p>
      <p className="text-muted-foreground text-sm">
        {notConfigured
          ? "This server has no address for the IBKR portfolio service, so there is no account data to show."
          : "The server or the IBKR portfolio service did not answer. No account values are shown because none were loaded."}
      </p>
      <p
        className="text-muted-foreground text-xs"
        data-failure-code={failure.code}
      >
        {`${failure.code}: ${failure.message}`}
      </p>
      <Button onClick={onRetry} size="compact" variant="secondary">
        <RotateCcw aria-hidden="true" className="size-4" />
        Retry now
      </Button>
    </div>
  );
};

export const ForbiddenState = () => (
  <div className="space-y-2" data-monitor-state="forbidden">
    <OperatorAccessRequired feature="ibkr-monitor" />
  </div>
);

// Orders & stops: the round-number check polls only while this tab is open (mounted).
const OrdersStopsSection = ({
  gateway,
  withheld,
  nowMs,
  snapshot,
}: {
  readonly gateway: PortfolioMonitorGateway;
  readonly withheld: string | null;
  readonly nowMs: number;
  readonly snapshot: PortfolioMonitorOutput;
}) => {
  const handles = useRoundHandles(gateway, true);
  return (
    <div className="space-y-8">
      {handles.failure === null ? null : (
        <p
          className="text-muted-foreground text-xs"
          data-round-handle-state="failed"
        >
          {roundHandleFailureText(handles.failure, handles.failedAt)}
        </p>
      )}
      <OrdersTable
        empty="No open orders."
        handles={handles.flags ?? undefined}
        orders={snapshot.orders}
        title="Open orders"
        titleId="pm-open-orders-title"
        withheld={withheld}
      />
      <StopLadders
        orders={snapshot.orders}
        positions={snapshot.positions}
        withheld={withheld}
      />
      <ExecutionsTable executions={snapshot.executions} withheld={withheld} />
      <OrdersTable
        completed
        empty="No completed or cancelled orders today."
        orders={completedToday(snapshot.completed, new Date(nowMs))}
        title="Completed / cancelled today"
        titleId="pm-completed-title"
        withheld={withheld}
      />
    </div>
  );
};

const SectionBody = ({
  actions,
  gateway,
  nowMs,
  section,
  snapshot,
}: {
  readonly actions?: PositionActionCell | undefined;
  readonly gateway: PortfolioMonitorGateway;
  readonly nowMs: number;
  readonly section: MonitorSection;
  readonly snapshot: PortfolioMonitorOutput;
}) => {
  // Why the lists are not shown (cause, since when, what happens next); null for a live book.
  const withheld = accountDataWithheld(snapshot, nowMs);
  switch (section) {
    case "orders-stops": {
      return (
        <OrdersStopsSection
          gateway={gateway}
          nowMs={nowMs}
          snapshot={snapshot}
          withheld={withheld}
        />
      );
    }
    case "pnl": {
      return <PnlChart positions={snapshot.positions} withheld={withheld} />;
    }
    case "allocation": {
      return (
        <AllocationChart
          nlv={snapshot.summary.netLiquidation}
          positions={snapshot.positions}
          withheld={withheld}
        />
      );
    }
    case "options": {
      return (
        <PositionsPanel
          actions={actions}
          empty="No option positions."
          positions={snapshot.positions.filter(isOptionPosition)}
          title="Option positions"
          withheld={withheld}
        />
      );
    }
    default: {
      return (
        <PositionsPanel
          actions={actions}
          positions={snapshot.positions}
          withheld={withheld}
        />
      );
    }
  }
};

// Runs onShown once per opening of a tab (StickyTabs mounts only the open tab's content).
const TabShown = ({
  children,
  onShown,
  value,
}: {
  readonly children: ReactNode;
  readonly onShown: ((value: string) => void) | undefined;
  readonly value: string;
}) => {
  useEffect(() => onShown?.(value), [onShown, value]);
  return children;
};

export const AccountBadge = ({
  account,
}: {
  readonly account: PortfolioMonitorOutput["account"];
}) => {
  const badge = accountBadge(account);
  return (
    <StatusBadge data-account-mode={badge.key} status={badge.tone}>
      {badge.label}
    </StatusBadge>
  );
};

// A named account-mode error with its fix. Live and paper need no alert.
export const AccountModeAlert = ({
  account,
}: {
  readonly account: PortfolioMonitorOutput["account"];
}) => {
  const badge = accountBadge(account);
  if (badge.next === null) return null;
  return (
    <p
      className="rounded-md border border-destructive-border bg-destructive-subtle px-3 py-2 text-destructive text-sm"
      data-banner={`account-mode-${badge.key}`}
      role="alert"
    >
      {`${badge.label}. ${badge.next}`}
    </p>
  );
};

// IBKR monitor. It polls portfolioMonitor.snapshot, a read-only feed. With an ordersGateway it also
// shows Close / Buy / Sell per position; an order is sent only after its confirm dialog.
// Layout (owner 2026-11-04): status line -> alerts -> collapsible Summary (account KPIs) ->
// sticky tab bar (sections, then the page's extra views) -> tab content. The tab is in ?tab=.
export const PortfolioMonitor = ({
  gateway: suppliedGateway,
  configured = true,
  title = "IBKR monitor",
  defaultTab = "positions",
  extraTabs = [],
  initialTab,
  onTabShown,
  ordersGateway,
  recovery,
}: PortfolioMonitorProps) => {
  const orderActions = usePositionActions(ordersGateway);
  const recoveryModel = useIbkrRecovery(recovery ?? {});
  const [gateway] = useState(
    () => suppliedGateway ?? createBrowserPortfolioMonitorGateway()
  );
  const [intervalS, setIntervalS] = useStoredState(
    INTERVAL_STORAGE_KEY,
    normalizeInterval
  );
  const [reloadKey, setReloadKey] = useState(0);
  const feed = useSnapshotFeed(gateway, intervalS, reloadKey, configured);
  const { fetchedAt, snapshot } = feed;
  const nowMs = useNow();
  // With data on screen, a transient failure waits out its grace window before it is shown.
  const failure =
    feed.failure !== null &&
    (snapshot === null ||
      failureVisible({
        failingSince: feed.failingSince,
        intervalS,
        kind: feed.failure.kind,
        nowMs,
      }))
      ? feed.failure
      : null;
  const health = monitorHealth({
    failureKind: failure?.kind ?? null,
    intervalS,
    nowMs,
    retrying: feed.failure !== null && failure === null,
    snapshot,
  });
  const age =
    snapshot === null ? null : ageSeconds(snapshot.status.dataAsOf, nowMs);
  const dataClock = clock(snapshot?.status.dataAsOf, "");
  const dataText =
    dataClock === "" ? "IBKR sent no data time" : `Data as of ${dataClock}`;
  const freshness =
    snapshot === null || fetchedAt === null
      ? "No snapshot received yet"
      : `${dataText}${age === null ? "" : ` (${Math.round(age)} s ago)`} · fetched ${clock(fetchedAt)}`;
  const retry = () => setReloadKey((key) => key + 1);

  // Alerts stay outside the summary, so folding it never hides a problem.
  const alert =
    failure?.kind === "forbidden" ? (
      <ForbiddenState />
    ) : snapshot === null ? (
      failure === null ? null : (
        <FailureState failure={failure} onRetry={retry} />
      )
    ) : (
      <>
        <AccountModeAlert account={snapshot.account} />
        <Banner
          age={age}
          failure={failure}
          fetchedAt={fetchedAt}
          health={health}
          nowMs={nowMs}
          snapshot={snapshot}
        />
      </>
    );

  // Before the first snapshot a section tab shows a table placeholder while loading, else
  // one line; the failure itself (with Retry) is shown once, above the summary.
  const sectionTabs: StickyTab[] = MONITOR_SECTION_TABS.map((tab) => ({
    ...tab,
    content:
      snapshot === null ? (
        failure === null ? (
          <Skeleton className="h-64" data-section-placeholder="loading" />
        ) : (
          <p
            className="text-muted-foreground text-sm"
            data-section-placeholder="no-data"
          >
            No IBKR snapshot is loaded, so this view has no account data.
          </p>
        )
      ) : (
        <SectionBody
          actions={orderActions?.cell}
          gateway={gateway}
          nowMs={nowMs}
          section={tab.value}
          snapshot={snapshot}
        />
      ),
  }));

  return (
    <section
      aria-labelledby="pm-title"
      className="space-y-4"
      data-portfolio-monitor="true"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="font-heading font-semibold text-lg" id="pm-title">
            {title}
          </h2>
          <p
            className="text-muted-foreground text-xs tabular-nums"
            data-freshness="true"
          >
            {freshness}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge data-health={health.key} status={health.tone}>
            {health.label}
          </StatusBadge>
          {snapshot === null ? null : (
            <AccountBadge account={snapshot.account} />
          )}
          <IbkrRecoveryButton model={recoveryModel} nowMs={nowMs} />
          <span
            className="text-muted-foreground text-xs"
            id="pm-interval-label"
          >
            Refresh
          </span>
          <div id="pm-interval">
            <SegmentedPills
              ariaLabel="Refresh interval"
              onChange={(val) => setIntervalS(normalizeInterval(Number(val)))}
              options={REFRESH_INTERVALS.map((seconds) => ({
                label: `${seconds}s`,
                value: String(seconds),
              }))}
              value={String(intervalS)}
            />
          </div>
        </div>
      </header>
      <IbkrRecoveryPanel model={recoveryModel} nowMs={nowMs} />
      {alert}
      <CollapsibleSummary id="portfolio" title="Summary">
        <div className="space-y-3">
          {snapshot === null ? (
            failure === null ? (
              <LoadingState />
            ) : (
              <p className="text-muted-foreground text-sm">
                No account values are shown because none were loaded.
              </p>
            )
          ) : (
            <SummaryGrid nowMs={nowMs} snapshot={snapshot} />
          )}
          <p className="text-muted-foreground text-xs" role="note">
            {orderActions === null ? READ_ONLY_NOTICE : ORDER_ACTIONS_NOTICE}
          </p>
        </div>
      </CollapsibleSummary>
      <TerminalSplitPane
        detail={
          <div className="space-y-4" data-slot="portfolio-risk-panel">
            <h3 className="font-semibold text-sm">
              Risk Cap Utilization (Hard Gates)
            </h3>
            {snapshot === null ? (
              <p className="text-muted-foreground text-xs">
                Waiting for IBKR account snapshot to compute live cap
                utilization.
              </p>
            ) : (
              (() => {
                const withheld = accountDataWithheld(snapshot, nowMs);
                if (withheld !== null)
                  return (
                    <p
                      className="text-muted-foreground text-xs"
                      data-risk-withheld="true"
                    >
                      {withheld}
                    </p>
                  );
                const nlv = snapshot.summary.netLiquidation ?? 0;
                const optionPositions =
                  snapshot.positions.filter(isOptionPosition);
                const byUnderlying = new Map<string, number>();
                let largestOptionValue = 0;
                let totalOptionValue = 0;
                for (const pos of optionPositions) {
                  const value = Math.abs(pos.marketValue ?? 0);
                  totalOptionValue += value;
                  if (value > largestOptionValue) largestOptionValue = value;
                  byUnderlying.set(
                    pos.symbol,
                    (byUnderlying.get(pos.symbol) ?? 0) + value
                  );
                }
                let largestUnderlyingValue = 0;
                for (const sum of byUnderlying.values()) {
                  if (sum > largestUnderlyingValue)
                    largestUnderlyingValue = sum;
                }
                const largestOptionPct =
                  nlv > 0 ? (largestOptionValue / nlv) * 100 : 0;
                const largestUnderlyingPct =
                  nlv > 0 ? (largestUnderlyingValue / nlv) * 100 : 0;
                const totalOptionPct =
                  nlv > 0 ? (totalOptionValue / nlv) * 100 : 0;
                return (
                  <div className="space-y-4">
                    <RiskCapBar
                      currentPct={largestOptionPct}
                      label="Largest Option Position (2% Cap)"
                      limitPct={2}
                    />
                    <RiskCapBar
                      currentPct={largestUnderlyingPct}
                      label="Largest Underlying Options (2% Cap)"
                      limitPct={2}
                      tone="info"
                    />
                    <RiskCapBar
                      currentPct={totalOptionPct}
                      label="Total Option Exposure (6% Ref)"
                      limitPct={6}
                      tone="gold"
                    />
                    <div className="rounded-lg border border-border bg-card p-3 text-xs">
                      <p className="font-medium text-muted-foreground">
                        Positions Summary
                      </p>
                      <dl className="mt-2 grid grid-cols-2 gap-2 font-mono tabular-nums">
                        <div>
                          <dt className="text-muted-foreground">Total</dt>
                          <dd className="font-semibold text-foreground">
                            {snapshot.positions.length}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">Options</dt>
                          <dd className="font-semibold text-foreground">
                            {optionPositions.length}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                );
              })()
            )}
          </div>
        }
        main={
          <div className="p-4">
            <StickyTabs
              defaultValue={defaultTab}
              {...(initialTab === undefined
                ? {}
                : { initialValue: initialTab })}
              label="Portfolio views"
              tabs={[...sectionTabs, ...extraTabs].map((tab) => ({
                ...tab,
                content: (
                  <TabShown onShown={onTabShown} value={tab.value}>
                    {tab.content}
                  </TabShown>
                ),
              }))}
            />
          </div>
        }
      />
      {snapshot === null ? null : <MessageList messages={snapshot.messages} />}
      {orderActions?.dialog}
    </section>
  );
};
