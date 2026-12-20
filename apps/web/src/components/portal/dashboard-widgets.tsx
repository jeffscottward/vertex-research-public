"use client";

// What: the "Widgets" grid on Mission control: compact Watchlist, Next economic events, Journal
// summary and Market context cards. The user shows/hides and reorders them; the layout is saved
// in this browser (localStorage). Read-only: no widget acts on the data it shows.
// See: dashboard-widgets-model.ts (layout, picks), trade-journal-client.ts (useLoadOnce).
import {
  type ApiClient,
  createApiClient,
  type MarketContextOutput,
  type PortfolioMonitorOutput,
  type WatchlistItemOutput,
} from "@darkfactory/api";
import { Button, Panel, StatusBadge } from "@darkfactory/ui";
import { ArrowDown, ArrowUp, Eye, EyeOff, Settings2 } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";

import { TickerLink } from "../ticker-link.tsx";
import { describeApiFailure } from "./api-failure.ts";
import { easternDate } from "./calendar-model.ts";
import {
  DASHBOARD_WIDGETS,
  type DashboardWidgetId,
  DEFAULT_WIDGET_LAYOUT,
  marketHeadline,
  moveWidget,
  normalizeWidgetLayout,
  toggleWidget,
  upcomingEvents,
  WIDGETS_STORAGE_KEY,
} from "./dashboard-widgets-model.ts";
import { useStoredState } from "./portfolio-monitor-controls.tsx";
import { accountDataWithheld, sinceClock } from "./portfolio-monitor-model.ts";
import {
  type JournalSnapshotLoader,
  type JournalSource,
  journalSnapshotFor,
  type LoadState,
  useLoadOnce,
} from "./trade-journal-client.ts";
import {
  formatPercent,
  formatSignedMoney,
  journalKpis,
  latestExecutions,
  pnlTextClass,
} from "./trade-journal-model.ts";
import { describeWatchlistFailure } from "./watchlist-client.ts";

export interface DashboardWidgetsGateway {
  /** null: the server has no snapshot service; the journal widget sends nothing. */
  readonly journal: JournalSnapshotLoader | null;
  readonly marketContext: () => Promise<MarketContextOutput>;
  readonly watchlist: () => Promise<readonly WatchlistItemOutput[]>;
}

export const createDashboardWidgetsGateway = (
  client: () => ApiClient,
  journalSource: JournalSource | null
): DashboardWidgetsGateway =>
  Object.freeze({
    journal:
      journalSource === null
        ? null
        : () => journalSnapshotFor(client(), journalSource)(),
    marketContext: () => client().marketContext.get({}),
    watchlist: async () => (await client().watchlist.list({})).items,
  });

/** One API client, created on the first request in the browser. */
export const createBrowserDashboardWidgetsGateway = (
  journalSource: JournalSource | null
): DashboardWidgetsGateway => {
  let client: ApiClient | undefined;
  return createDashboardWidgetsGateway(() => {
    client ??= createApiClient({ baseUrl: window.location.origin });
    return client;
  }, journalSource);
};

const TOP_SYMBOLS = 5;

const Muted = ({ children }: Readonly<{ children: ReactNode }>) => (
  <p className="text-muted-foreground text-sm">{children}</p>
);

const OpenLink = ({
  href,
  children,
}: Readonly<{ href: string; children: ReactNode }>) => (
  <Link
    className="inline-flex min-h-11 items-center text-sm underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    href={href}
    prefetch={false}
  >
    {children}
  </Link>
);

/** Loading and failure lines shared by every widget; `ready` renders the data. Idle states
 * never reach it: the journal widget handles its own (not configured). */
const LoadBody = <T,>({
  state,
  describe,
  ready,
}: Readonly<{
  state: LoadState<T>;
  describe: (error: unknown) => string;
  ready: (value: T) => ReactNode;
}>) => {
  if (state.type === "ready") return ready(state.value);
  if (state.type === "error")
    return (
      <p className="text-destructive text-sm" role="status">
        {describe(state.error)}
      </p>
    );
  // Hidden widgets are not rendered, so the remaining state here is "loading".
  return <Muted>Loading…</Muted>;
};

/** A failed snapshot read: the server code and message, the time of the last read that worked
 * in this page (when there was one) and the next step. A widget read is sent once, not again. */
const describeSnapshotFailure = (
  error: unknown,
  lastLoaded: string | null
): string => {
  const failure = describeApiFailure(error);
  if (failure.kind === "forbidden") return "Operator access required.";
  const last = lastLoaded === null ? "" : ` · last loaded ${lastLoaded}`;
  return `Snapshot not loaded (${failure.code}): ${failure.message}${last} · reload the page to try again`;
};

type SnapshotRead = Readonly<{ state: LoadState<unknown>; at: number }>;

/**
 * Client time of the last successful read of one source, as a clock text; null before the first
 * one. A read starts again when its widgets are hidden and then shown, so a failure can follow
 * a success.
 */
const useLastLoaded = (
  state: LoadState<unknown>,
  now: () => Date
): string | null => {
  const [last, setLast] = useState<SnapshotRead | null>(null);
  // State set during render: React renders again at once with the stored time.
  if (state.type === "ready" && last?.state !== state)
    setLast({ at: now().getTime(), state });
  return last === null ? null : sinceClock(last.at, now().getTime());
};

const WatchlistWidget = ({
  state,
}: Readonly<{ state: LoadState<readonly WatchlistItemOutput[]> }>) => (
  <LoadBody
    describe={describeWatchlistFailure}
    ready={(items) =>
      items.length === 0 ? (
        <Muted>No symbols yet.</Muted>
      ) : (
        <div className="space-y-2">
          <p className="font-semibold text-2xl tabular-nums">
            {items.length}
            <span className="ml-1 font-normal text-muted-foreground text-sm">
              {items.length === 1 ? "symbol" : "symbols"}
            </span>
          </p>
          <ul
            aria-label="Top watchlist symbols"
            className="flex flex-wrap gap-2"
          >
            {items.slice(0, TOP_SYMBOLS).map((item) => (
              <li key={item.id}>
                <TickerLink symbol={item.symbol} />
              </li>
            ))}
          </ul>
        </div>
      )
    }
    state={state}
  />
);

const EventsWidget = ({
  lastLoaded,
  state,
  today,
}: Readonly<{
  lastLoaded: string | null;
  state: LoadState<MarketContextOutput>;
  today: string;
}>) => (
  <LoadBody
    describe={(error) => describeSnapshotFailure(error, lastLoaded)}
    ready={(context) => {
      if (context.macro === null)
        return <Muted>Macro data was missing from the last rig push.</Muted>;
      const events = upcomingEvents(context.macro.events, today);
      if (events.length === 0) return <Muted>No upcoming events listed.</Muted>;
      return (
        <ul className="space-y-1 text-sm">
          {events.map((event) => (
            <li
              className="flex justify-between gap-2"
              key={`${event.date}-${event.time}-${event.name}`}
            >
              <span className="min-w-0 truncate">{event.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {event.time === null
                  ? event.date
                  : `${event.date} ${event.time}`}
              </span>
            </li>
          ))}
        </ul>
      );
    }}
    state={state}
  />
);

const JournalWidget = ({
  lastLoaded,
  state,
}: Readonly<{
  lastLoaded: string | null;
  state: LoadState<PortfolioMonitorOutput>;
}>) => {
  if (state.type === "idle")
    return (
      <Muted>Not configured: the server has no IBKR snapshot service.</Muted>
    );
  return (
    <LoadBody
      describe={(error) => describeSnapshotFailure(error, lastLoaded)}
      ready={(snapshot) => {
        // Withheld fills are not "0 fills": say why they are not shown.
        const withheld = accountDataWithheld(snapshot);
        if (withheld !== null) return <Muted>{withheld}</Muted>;
        const kpis = journalKpis(latestExecutions(snapshot.executions));
        return (
          <dl className="grid grid-cols-3 gap-2 text-sm">
            <div>
              <dt className="text-muted-foreground text-xs">Fills</dt>
              <dd className="font-semibold tabular-nums">{kpis.fills}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Realized</dt>
              <dd
                className={`font-semibold tabular-nums ${pnlTextClass(kpis.realized)}`}
              >
                {formatSignedMoney(kpis.realized)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">Win rate</dt>
              <dd className="font-semibold tabular-nums">
                {formatPercent(kpis.winRate)}
              </dd>
            </div>
          </dl>
        );
      }}
      state={state}
    />
  );
};

const MarketWidget = ({
  lastLoaded,
  state,
}: Readonly<{
  lastLoaded: string | null;
  state: LoadState<MarketContextOutput>;
}>) => (
  <LoadBody
    describe={(error) => describeSnapshotFailure(error, lastLoaded)}
    ready={(context) => {
      const headline = marketHeadline(context);
      return (
        <div className="space-y-2 text-sm">
          {context.stale ? (
            <StatusBadge plain status="warning">
              Stale
            </StatusBadge>
          ) : null}
          {headline === null ? (
            <Muted>No headline in the last rig push.</Muted>
          ) : headline.type === "news" ? (
            <p>
              <a
                className="underline-offset-4 hover:underline"
                href={headline.headline.url}
                rel="noopener noreferrer"
                target="_blank"
              >
                {headline.headline.title}
              </a>
              {headline.headline.publisher === null ? null : (
                <span className="text-muted-foreground">
                  {` · ${headline.headline.publisher}`}
                </span>
              )}
            </p>
          ) : (
            <p data-headline="gex">{headline.label}</p>
          )}
        </div>
      );
    }}
    state={state}
  />
);

const WIDGET_LINKS: Readonly<
  Record<DashboardWidgetId, Readonly<{ href: string; label: string }>>
> = Object.freeze({
  events: { href: "/markets", label: "Market context" },
  journal: { href: "/journal", label: "Open journal" },
  market: { href: "/markets", label: "Market context" },
  watchlist: { href: "/watchlist", label: "Open watchlist" },
});

export interface DashboardWidgetsProps {
  /** Test seam; defaults to the browser API client. */
  readonly gateway?: DashboardWidgetsGateway;
  /** Guest sessions see public Market context and Next economic events widgets only. */
  readonly guest?: boolean;
  /** From the server environment (resolveJournalSource). */
  readonly journalSource: JournalSource | null;
  /** Test seam for "today" (upcoming events). */
  readonly now?: () => Date;
  /** Non-operators only get the Watchlist widget, so no operator-only request is sent. */
  readonly operator: boolean;
}

/**
 * A read that waits for the one before it shows as loading, not as idle (not configured). On
 * the render that hands over its load, useLoadOnce still reports idle until its effect runs.
 */
const waitFor = <T,>(
  started: boolean,
  load: (() => Promise<T>) | null,
  state: LoadState<T>
): LoadState<T> =>
  !started || (load !== null && state.type === "idle")
    ? { type: "loading" }
    : state;

/** One widget read may take this long; then it fails, so the next widget still loads. */
export const DASHBOARD_WIDGET_READ_TIMEOUT_MS = 15_000;

const timed =
  <T,>(load: () => Promise<T>): (() => Promise<T>) =>
  () =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("The read timed out.")),
        DASHBOARD_WIDGET_READ_TIMEOUT_MS
      );
      load().then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        }
      );
    });

const withReadTimeouts = (
  gateway: DashboardWidgetsGateway
): DashboardWidgetsGateway =>
  Object.freeze({
    journal: gateway.journal === null ? null : timed(gateway.journal),
    marketContext: timed(gateway.marketContext),
    watchlist: timed(gateway.watchlist),
  });

/** Answered (data or failure); a read whose load was just handed over is still "idle". */
const settled = (state: LoadState<unknown>): boolean =>
  state.type === "ready" || state.type === "error";

export const DashboardWidgets = ({
  guest = false,
  journalSource,
  operator,
  gateway: supplied,
  now = () => new Date(),
}: DashboardWidgetsProps) => {
  const [gateway] = useState(() =>
    withReadTimeouts(
      supplied ?? createBrowserDashboardWidgetsGateway(journalSource)
    )
  );
  const [layout, setLayout] = useStoredState(
    WIDGETS_STORAGE_KEY,
    normalizeWidgetLayout
  );
  const [customizing, setCustomizing] = useState(false);
  const available = layout.order.filter((id) => {
    if (guest) return id === "market" || id === "events";
    return operator || !DASHBOARD_WIDGETS[id].operatorOnly;
  });
  const visible = available.filter((id) => !layout.hidden.includes(id));
  const shown = (id: DashboardWidgetId) => visible.includes(id);

  // One widget read at a time, after each other: Mission control's own cards already read in
  // parallel, and the request database admits a bounded number of connections per isolate
  // (packages/db REQUEST_DATABASE_POOL_MAX_CONNECTIONS), so three more parallel reads pushed a
  // page load over the cap (HTTP 503) under load.
  const watchlist = useLoadOnce(shown("watchlist") ? gateway.watchlist : null);
  const afterWatchlist = !shown("watchlist") || settled(watchlist);
  const needsMarketContext = shown("events") || shown("market");
  const marketContextLoad =
    afterWatchlist && needsMarketContext ? gateway.marketContext : null;
  const marketContext = waitFor(
    afterWatchlist,
    marketContextLoad,
    useLoadOnce(marketContextLoad)
  );
  const afterMarketContext =
    afterWatchlist && (!needsMarketContext || settled(marketContext));
  const journalLoad =
    afterMarketContext && shown("journal") ? gateway.journal : null;
  const journal = waitFor(
    afterMarketContext,
    journalLoad,
    useLoadOnce(journalLoad)
  );

  const marketContextLoaded = useLastLoaded(marketContext, now);
  const journalLoaded = useLastLoaded(journal, now);

  const content: Readonly<Record<DashboardWidgetId, ReactNode>> = {
    events: (
      <EventsWidget
        lastLoaded={marketContextLoaded}
        state={marketContext}
        today={easternDate(now())}
      />
    ),
    journal: <JournalWidget lastLoaded={journalLoaded} state={journal} />,
    market: (
      <MarketWidget lastLoaded={marketContextLoaded} state={marketContext} />
    ),
    watchlist: <WatchlistWidget state={watchlist} />,
  };

  return (
    <section aria-labelledby="dashboard-widgets" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium text-base" id="dashboard-widgets">
          Widgets
        </h2>
        <Button
          aria-controls="dashboard-widgets-customize"
          aria-expanded={customizing}
          onClick={() => setCustomizing((open) => !open)}
          size="sm"
          variant="outline"
        >
          <Settings2 aria-hidden="true" className="size-4" />
          {customizing ? "Done" : "Customize"}
        </Button>
      </div>
      {customizing ? (
        <div
          className="space-y-2 rounded-md border border-border p-3"
          id="dashboard-widgets-customize"
        >
          <ul aria-label="Widget order and visibility" className="space-y-1">
            {available.map((id, index) => {
              const { title } = DASHBOARD_WIDGETS[id];
              const hidden = layout.hidden.includes(id);
              return (
                <li
                  className="flex items-center justify-between gap-2"
                  data-widget-control={id}
                  key={id}
                >
                  <span
                    className={
                      hidden ? "text-muted-foreground text-sm" : "text-sm"
                    }
                  >
                    {title}
                  </span>
                  <span className="flex gap-1">
                    <Button
                      aria-label={`${hidden ? "Show" : "Hide"} ${title}`}
                      aria-pressed={!hidden}
                      onClick={() => setLayout(toggleWidget(layout, id))}
                      size="icon-sm"
                      variant="ghost"
                    >
                      {hidden ? (
                        <EyeOff aria-hidden="true" />
                      ) : (
                        <Eye aria-hidden="true" />
                      )}
                    </Button>
                    <Button
                      aria-label={`Move ${title} up`}
                      disabled={index === 0}
                      onClick={() =>
                        setLayout(moveWidget(layout, id, -1, available))
                      }
                      size="icon-sm"
                      variant="ghost"
                    >
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button
                      aria-label={`Move ${title} down`}
                      disabled={index === available.length - 1}
                      onClick={() =>
                        setLayout(moveWidget(layout, id, 1, available))
                      }
                      size="icon-sm"
                      variant="ghost"
                    >
                      <ArrowDown aria-hidden="true" />
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
          <Button
            onClick={() => setLayout(DEFAULT_WIDGET_LAYOUT)}
            size="sm"
            variant="ghost"
          >
            Reset to default
          </Button>
        </div>
      ) : null}
      {visible.length === 0 ? (
        <Muted>All widgets are hidden. Use Customize to show them.</Muted>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {visible.map((id) => (
            <li data-widget={id} key={id}>
              <Panel
                actions={
                  <OpenLink href={WIDGET_LINKS[id].href}>
                    {WIDGET_LINKS[id].label}
                  </OpenLink>
                }
                className="h-full"
                headingLevel={3}
                title={DASHBOARD_WIDGETS[id].title}
              >
                {content[id]}
              </Panel>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
