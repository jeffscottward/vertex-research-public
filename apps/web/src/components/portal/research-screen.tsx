"use client";

import {
  type ApiClient,
  createApiClient,
  type ResearchScreenStatusOutput,
} from "@darkfactory/api";
import {
  Button,
  Input,
  PageHeader,
  Panel,
  Skeleton,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  formatScreenTime,
  type ResearchScreenContextView,
  type ResearchScreenRowView,
  type ResearchScreenRunView,
  type ResearchScreenSlotView,
  type ResearchScreenSnapshotView,
  type ResearchScreenViewModel,
  toResearchScreenViewModel,
} from "../../features/research-screen/view-model.ts";
import { describeApiFailure } from "./api-failure.ts";
import type { IbkrScannerGateway } from "./ibkr-scanner/ibkr-scanner-client.ts";
import {
  IbkrScannerPanel,
  type IbkrScannerReport,
} from "./ibkr-scanner/ibkr-scanner-panel.tsx";
import { PaginationBar, SegmentedPills } from "./wave4-controls.tsx";

// Research screen page (researchScreen.status): the scheduler, the runs, the slots, the stored
// rows and the third-party context. Read-only and operator-only. Research only: no order path.

export interface ResearchScreenGateway {
  readonly status: () => Promise<ResearchScreenStatusOutput>;
}

export const createBrowserResearchScreenGateway = (): ResearchScreenGateway => {
  let client: ApiClient | undefined;
  const api = () => {
    client ??= createApiClient({ baseUrl: window.location.origin });
    return client;
  };
  return Object.freeze({
    status: () => api().researchScreen.status({}),
  });
};

/** The page reloads at this interval while a run is active. */
export const RESEARCH_SCREEN_RELOAD_MS = 60_000;
/** The page reloads at this interval while no run is active. */
const IDLE_RELOAD_MS = 5 * RESEARCH_SCREEN_RELOAD_MS;

type Load =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; data: ResearchScreenStatusOutput }>;

/**
 * Loads the status on mount, then again on a timer: every minute while a run is active, every 5
 * minutes when idle. Only the newest request may set state, so a slow older response never
 * replaces a newer one. A timer reload is quiet: it keeps the shown status until the new one
 * arrives, and a failure only sets `reloadFailedAt` (an operator-only answer still ends the page).
 */
const useScreenStatus = (gateway: ResearchScreenGateway) => {
  const [state, setState] = useState<Load>({ type: "loading" });
  const [reloadFailedAt, setReloadFailedAt] = useState<Date | null>(null);
  const latest = useRef(0);
  const load = useCallback(
    async (quiet: boolean) => {
      latest.current += 1;
      const request = latest.current;
      if (!quiet) {
        setState({ type: "loading" });
        setReloadFailedAt(null);
      }
      try {
        const data = await gateway.status();
        if (request !== latest.current) return;
        setState({ data, type: "ready" });
        setReloadFailedAt(null);
      } catch (error) {
        if (request !== latest.current) return;
        const failure = describeApiFailure(error);
        if (failure.kind === "forbidden") setState({ type: "forbidden" });
        else if (quiet) setReloadFailedAt(new Date());
        else
          setState({
            message: `${failure.code}: ${failure.message}`,
            type: "error",
          });
      }
    },
    [gateway]
  );
  useEffect(() => {
    void load(false);
    return () => {
      latest.current += 1;
    };
  }, [load]);
  const ready = state.type === "ready";
  const active = ready && state.data.activeRun !== null;
  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(
      () => void load(true),
      active ? RESEARCH_SCREEN_RELOAD_MS : IDLE_RELOAD_MS
    );
    return () => clearInterval(timer);
  }, [active, load, ready]);
  return { load, reloadFailedAt, state };
};

/** Header chip: the load state, then the scheduler state. */
const headerStatus = (
  state: Load,
  view: ResearchScreenViewModel | null
): ReactNode => {
  if (view !== null)
    return (
      <StatusBadge status={view.scheduler.tone}>
        {view.scheduler.label}
      </StatusBadge>
    );
  if (state.type === "forbidden")
    return <StatusBadge status="warning">Operator only</StatusBadge>;
  if (state.type === "error")
    return <StatusBadge status="destructive">Load failed</StatusBadge>;
  return <StatusBadge status="neutral">Loading</StatusBadge>;
};

const RunLine = ({
  heading,
  run,
}: {
  readonly heading: string;
  readonly run: ResearchScreenRunView;
}) => (
  <li className="space-y-1" data-research-screen-run={run.id}>
    <p className="flex flex-wrap items-center gap-2 font-medium">
      <span>
        {heading}: {run.title}
      </span>
      <StatusBadge status={run.tone}>{run.statusLabel}</StatusBadge>
    </p>
    {run.progressPercent !== null && (
      <progress
        aria-label={`${heading} progress`}
        className="block h-2 w-full max-w-sm"
        max={100}
        value={run.progressPercent}
      />
    )}
    <p className="text-muted-foreground">{run.detail}</p>
    <p className="text-muted-foreground">
      {run.timing}
      {run.slotLabels !== "" && ` · ${run.slotLabels}`}
    </p>
    {run.message !== null && <p>{run.message}</p>}
  </li>
);

const SlotList = ({
  empty,
  slots,
}: {
  readonly empty: string;
  readonly slots: readonly ResearchScreenSlotView[];
}) =>
  slots.length === 0 ? (
    <p className="text-muted-foreground text-sm">{empty}</p>
  ) : (
    <ul className="space-y-1 text-sm">
      {slots.map((slot) => (
        <li className="flex flex-wrap gap-x-2" key={slot.key}>
          <span className="tabular-nums">{slot.time}</span>
          {slot.labels !== "" && (
            <span className="text-muted-foreground">{slot.labels}</span>
          )}
        </li>
      ))}
    </ul>
  );

const TextList = ({
  items,
  label,
}: {
  readonly items: readonly string[];
  readonly label: string;
}) =>
  items.length > 0 && (
    <div>
      <span className="font-medium">{label}: </span>
      {items.join("; ")}
    </div>
  );

const SCREEN_PAGE_SIZE = 25;

type ScreenSortKey = "symbol" | "action" | "score" | "price" | "change";
type ScreenSortDir = "asc" | "desc";

const numericValue = (text: string): number => {
  const match = /[+-]?\d+(?:\.\d+)?/u.exec(text);
  return match === null ? Number.NEGATIVE_INFINITY : Number(match[0]);
};

const noteCount = (row: ResearchScreenRowView): number =>
  (row.collectionNote === null ? 0 : 1) +
  (row.errorCode === null ? 0 : 1) +
  row.blockingWarnings.length +
  row.warnings.length +
  row.reasons.length;

const RowNotes = ({ row }: { readonly row: ResearchScreenRowView }) => {
  const count = noteCount(row);
  if (count === 0)
    return <span className="text-muted-foreground text-xs">No notes</span>;
  return (
    <details className="group max-w-xs text-xs">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 font-medium text-muted-foreground hover:text-foreground">
        <span>Notes ({count})</span>
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="mt-1.5 space-y-1 whitespace-normal rounded-md border border-border bg-muted/30 p-2 text-xs">
        {row.collectionNote !== null && <div>{row.collectionNote}</div>}
        {row.errorCode !== null && <div>Error code: {row.errorCode}</div>}
        <TextList items={row.blockingWarnings} label="Blocking" />
        <TextList items={row.warnings} label="Warnings" />
        <TextList items={row.reasons} label="Reasons" />
      </div>
    </details>
  );
};

const ScreenSortHeader = ({
  active,
  direction,
  label,
  onClick,
}: {
  readonly active: boolean;
  readonly direction: ScreenSortDir;
  readonly label: string;
  readonly onClick: () => void;
}) => (
  <button
    className="inline-flex min-h-11 cursor-pointer items-center gap-1 font-medium text-inherit hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    onClick={onClick}
    type="button"
  >
    <span>{label}</span>
    {active ? (
      direction === "asc" ? (
        <ArrowUp aria-hidden="true" className="size-3.5" />
      ) : (
        <ArrowDown aria-hidden="true" className="size-3.5" />
      )
    ) : (
      <ArrowUpDown aria-hidden="true" className="size-3.5 opacity-60" />
    )}
  </button>
);

const RowsTable = ({
  onSort,
  rows,
  sortDir,
  sortKey,
}: {
  readonly onSort: (key: ScreenSortKey) => void;
  readonly rows: readonly ResearchScreenRowView[];
  readonly sortDir: ScreenSortDir;
  readonly sortKey: ScreenSortKey | null;
}) => {
  const sortOrder = (
    key: ScreenSortKey
  ): "ascending" | "descending" | "none" =>
    sortKey === key ? (sortDir === "asc" ? "ascending" : "descending") : "none";

  return (
    <TableScroll label="Research screen rows" minWidth="72rem">
      <Table>
        <TableCaption className="sr-only">
          Screen result per report, in catalog order
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead aria-sort={sortOrder("symbol")} scope="col">
              <ScreenSortHeader
                active={sortKey === "symbol"}
                direction={sortDir}
                label="Symbol"
                onClick={() => onSort("symbol")}
              />
            </TableHead>
            <TableHead aria-sort={sortOrder("action")} scope="col">
              <ScreenSortHeader
                active={sortKey === "action"}
                direction={sortDir}
                label="Action"
                onClick={() => onSort("action")}
              />
            </TableHead>
            <TableHead aria-sort={sortOrder("score")} numeric scope="col">
              <ScreenSortHeader
                active={sortKey === "score"}
                direction={sortDir}
                label="Score"
                onClick={() => onSort("score")}
              />
            </TableHead>
            <TableHead aria-sort={sortOrder("price")} numeric scope="col">
              <ScreenSortHeader
                active={sortKey === "price"}
                direction={sortDir}
                label="Price"
                onClick={() => onSort("price")}
              />
            </TableHead>
            <TableHead aria-sort={sortOrder("change")} numeric scope="col">
              <ScreenSortHeader
                active={sortKey === "change"}
                direction={sortDir}
                label="Change"
                onClick={() => onSort("change")}
              />
            </TableHead>
            <TableHead scope="col">Quote age</TableHead>
            <TableHead scope="col">Buy zone</TableHead>
            <TableHead numeric scope="col">
              Support
            </TableHead>
            <TableHead numeric scope="col">
              Stop
            </TableHead>
            <TableHead numeric scope="col">
              Target
            </TableHead>
            <TableHead numeric scope="col">
              Reward to risk
            </TableHead>
            <TableHead scope="col">Sources</TableHead>
            <TableHead scope="col">Notes</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow data-research-screen-row={row.id} key={row.id}>
              <TableHead
                className="h-auto whitespace-normal font-medium font-mono"
                scope="row"
              >
                {row.symbol}
              </TableHead>
              <TableCell className="whitespace-nowrap">
                <StatusBadge status={row.actionTone}>
                  {row.actionLabel}
                </StatusBadge>
                {row.storedActionLabel !== null && (
                  <div className="text-muted-foreground text-xs">
                    Last action: {row.storedActionLabel}
                  </div>
                )}
              </TableCell>
              <TableCell numeric>{row.score}</TableCell>
              <TableCell numeric>{row.price}</TableCell>
              <TableCell numeric>{row.change}</TableCell>
              <TableCell className="whitespace-nowrap">
                {row.quoteAge}
              </TableCell>
              <TableCell className="whitespace-nowrap">{row.buyZone}</TableCell>
              <TableCell numeric>{row.support}</TableCell>
              <TableCell numeric>{row.stop}</TableCell>
              <TableCell numeric>{row.target}</TableCell>
              <TableCell numeric>{row.rewardRisk}</TableCell>
              <TableCell className="whitespace-nowrap">{row.sources}</TableCell>
              <TableCell>
                <RowNotes row={row} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
};

const SnapshotBody = ({
  snapshot,
}: {
  readonly snapshot: ResearchScreenSnapshotView;
}) => (
  <>
    {snapshot.groups.map((group) => (
      <div data-research-screen-group={group.title} key={group.title}>
        <h3 className="font-medium">{group.title}</h3>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
          {group.items.map((item) => (
            <div key={item.label}>
              <dt className="text-muted-foreground">{item.label}</dt>
              <dd className="tabular-nums">{item.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    ))}
    <div data-research-screen-themes="">
      <h3 className="font-medium">Themes</h3>
      {snapshot.themes.length === 0 ? (
        <p className="text-muted-foreground">No theme is in the snapshot.</p>
      ) : (
        <TableScroll label="Third-party themes" minWidth="20rem">
          <Table>
            <TableCaption className="sr-only">
              Themes of the third-party snapshot
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Theme</TableHead>
                <TableHead numeric scope="col">
                  Change
                </TableHead>
                <TableHead scope="col">Bias</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {snapshot.themes.map((theme) => (
                <TableRow key={theme.name}>
                  <TableHead
                    className="h-auto whitespace-normal font-normal"
                    scope="row"
                  >
                    {theme.name}
                  </TableHead>
                  <TableCell numeric>{theme.change}</TableCell>
                  <TableCell>{theme.bias}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
      )}
    </div>
    <div data-research-screen-setups="">
      <h3 className="font-medium">Setups</h3>
      {snapshot.setups.length === 0 ? (
        <p className="text-muted-foreground">No setup is in the snapshot.</p>
      ) : (
        <TableScroll label="Third-party setups" minWidth="32rem">
          <Table>
            <TableCaption className="sr-only">
              Setups of the third-party snapshot
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Ticker</TableHead>
                <TableHead scope="col">Direction</TableHead>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Pattern</TableHead>
                <TableHead scope="col">Sector</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {snapshot.setups.map((setup) => (
                <TableRow
                  key={`${setup.ticker}-${setup.direction}-${setup.pattern}`}
                >
                  <TableHead
                    className="h-auto whitespace-normal font-normal"
                    scope="row"
                  >
                    {setup.ticker}
                  </TableHead>
                  <TableCell>{setup.direction}</TableCell>
                  <TableCell>{setup.name}</TableCell>
                  <TableCell>{setup.pattern}</TableCell>
                  <TableCell>{setup.sector}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
      )}
    </div>
  </>
);

const ContextPanel = ({
  context,
}: {
  readonly context: ResearchScreenContextView;
}) => (
  <details
    className="group rounded-xl border border-border bg-card"
    data-research-screen-context=""
  >
    <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold text-base" id="research-screen-context">
          Third-party context
        </h2>
        {context.stale && <StatusBadge status="warning">Stale</StatusBadge>}
      </div>
      <div className="flex items-center gap-2 text-muted-foreground text-xs">
        <span>Generated {context.generated}</span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 transition-transform group-open:rotate-180"
        />
      </div>
    </summary>
    <div className="space-y-3 border-border border-t px-4 py-4 text-sm">
      <p className="text-muted-foreground">{context.warning}</p>
      {context.stale && (
        <p>
          The snapshot is more than 4 hours old or carries a time in the future.
        </p>
      )}
      <p className="text-muted-foreground">
        Generated {context.generated} · retrieved {context.retrieved}
      </p>
      {context.lastError !== null && (
        <p role="note">Last retrieval error: {context.lastError}</p>
      )}
      {context.snapshot === null ? (
        <p>No snapshot is stored yet.</p>
      ) : (
        <SnapshotBody snapshot={context.snapshot} />
      )}
    </div>
  </details>
);

const compareScreenRows = (
  a: ResearchScreenRowView,
  b: ResearchScreenRowView,
  key: ScreenSortKey,
  dir: ScreenSortDir
): number => {
  const factor = dir === "asc" ? 1 : -1;
  if (key === "symbol")
    return a.symbol.localeCompare(b.symbol, "en-US") * factor;
  if (key === "action")
    return a.actionLabel.localeCompare(b.actionLabel, "en-US") * factor;
  const numA = numericValue(a[key]);
  const numB = numericValue(b[key]);
  const finiteA = Number.isFinite(numA);
  const finiteB = Number.isFinite(numB);
  if (!(finiteA || finiteB)) return 0;
  if (!finiteA) return 1;
  if (!finiteB) return -1;
  return (numA - numB) * factor;
};

const ScreenBody = ({ view }: { readonly view: ResearchScreenViewModel }) => {
  const [actionFilter, setActionFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<ScreenSortKey | null>(null);
  const [sortDir, setSortDir] = useState<ScreenSortDir>("asc");
  const [page, setPage] = useState(0);

  const actionOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of view.rows) {
      counts.set(row.actionLabel, (counts.get(row.actionLabel) ?? 0) + 1);
    }
    return [
      { count: view.rows.length, label: "All", value: "all" },
      ...[...counts.entries()].map(([label, count]) => ({
        count,
        label,
        value: label,
      })),
    ];
  }, [view.rows]);

  const effectiveActionFilter =
    actionFilter === "all" ||
    actionOptions.some((option) => option.value === actionFilter)
      ? actionFilter
      : "all";

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return view.rows.filter(
      (row) =>
        (effectiveActionFilter === "all" ||
          row.actionLabel === effectiveActionFilter) &&
        (needle === "" || row.symbol.toLowerCase().includes(needle))
    );
  }, [effectiveActionFilter, query, view.rows]);

  const sorted = useMemo(
    () =>
      sortKey === null
        ? filtered
        : [...filtered].sort((a, b) =>
            compareScreenRows(a, b, sortKey, sortDir)
          ),
    [filtered, sortDir, sortKey]
  );

  const pageCount = Math.max(1, Math.ceil(sorted.length / SCREEN_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageRows = sorted.slice(
    currentPage * SCREEN_PAGE_SIZE,
    (currentPage + 1) * SCREEN_PAGE_SIZE
  );

  const handleSort = (key: ScreenSortKey) => {
    setPage(0);
    if (sortKey === key) {
      setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(key);
    setSortDir(key === "symbol" || key === "action" ? "asc" : "desc");
  };

  const nextSlotSummary = view.nextSlots[0]?.time ?? "None planned";

  return (
    <div className="space-y-4">
      <details
        className="group rounded-xl border border-border bg-card"
        data-research-screen-scheduler-strip=""
      >
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
          <div className="flex flex-wrap items-center gap-2.5">
            <StatusBadge status={view.scheduler.tone}>
              {view.scheduler.label}
            </StatusBadge>
            <span className="text-muted-foreground text-xs tabular-nums">
              Last tick: {view.scheduler.lastTick}
            </span>
            <span className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-muted-foreground text-xs tabular-nums">
              Next slot: {nextSlotSummary} ({view.missedSlots.length} missed /
              24h)
            </span>
          </div>
          <span className="inline-flex items-center gap-1 font-medium text-muted-foreground text-xs group-hover:text-foreground">
            <span>Schedule &amp; runs</span>
            <ChevronDown
              aria-hidden="true"
              className="size-4 transition-transform group-open:rotate-180"
            />
          </span>
        </summary>
        <div className="grid gap-5 border-border border-t px-4 py-4 text-sm lg:grid-cols-2">
          <div className="space-y-3" id="research-screen-scheduler">
            <h2 className="font-semibold text-sm">Scheduler and runs</h2>
            {view.activeRun === null && view.lastRun === null ? (
              <p className="text-muted-foreground">No run is stored yet.</p>
            ) : (
              <ul className="space-y-3">
                {view.activeRun !== null && (
                  <RunLine heading="Active run" run={view.activeRun} />
                )}
                {view.lastRun !== null && (
                  <RunLine heading="Last run" run={view.lastRun} />
                )}
              </ul>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2" id="research-screen-slots">
            <div className="space-y-2">
              <h3 className="font-medium text-sm">Next slots</h3>
              <SlotList empty="No slot is planned." slots={view.nextSlots} />
            </div>
            <div className="space-y-2">
              <h3 className="font-medium text-sm">
                Missed in the last 24 hours
              </h3>
              <SlotList empty="No slot was missed." slots={view.missedSlots} />
            </div>
          </div>
        </div>
      </details>

      {view.rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedPills
            ariaLabel="Filter screen rows by action"
            onChange={(next) => {
              setActionFilter(next);
              setPage(0);
            }}
            options={actionOptions}
            value={effectiveActionFilter}
          />
          <Input
            aria-label="Filter screened symbols"
            className="min-h-11 w-full sm:w-56"
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
            placeholder="Filter symbol..."
            type="search"
            value={query}
          />
        </div>
      )}

      <Panel
        flush
        headingId="research-screen-rows"
        title={`Reports (${sorted.length})`}
      >
        {view.rows.length === 0 ? (
          <p className="p-4 text-muted-foreground text-sm">
            No row is stored yet. The first run fills this table.
          </p>
        ) : sorted.length === 0 ? (
          <p className="p-4 text-muted-foreground text-sm">
            No screened symbol matches the active filter.
          </p>
        ) : (
          <>
            <RowsTable
              onSort={handleSort}
              rows={pageRows}
              sortDir={sortDir}
              sortKey={sortKey}
            />
            <PaginationBar
              ariaLabel="Research screen pages"
              onPageChange={setPage}
              page={currentPage}
              pageSize={SCREEN_PAGE_SIZE}
              total={sorted.length}
            />
          </>
        )}
      </Panel>

      {view.context !== null && <ContextPanel context={view.context} />}

      <details className="group rounded-xl border border-border bg-card">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-4 py-3">
          <h2
            className="font-semibold text-sm"
            id="research-screen-limitations"
          >
            Limitations ({view.limitations.length})
          </h2>
          <ChevronDown
            aria-hidden="true"
            className="size-4 text-muted-foreground transition-transform group-open:rotate-180"
          />
        </summary>
        <ul className="list-disc space-y-1 border-border border-t py-3 pr-4 pl-9 text-muted-foreground text-sm">
          {view.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      </details>
    </div>
  );
};

const ScreenGate = ({
  onRetry,
  state,
  view,
}: {
  readonly onRetry: () => void;
  readonly state: Load;
  readonly view: ResearchScreenViewModel | null;
}) => {
  if (view !== null) return <ScreenBody view={view} />;
  if (state.type === "forbidden")
    return (
      <p className="min-h-40 text-muted-foreground text-sm" role="status">
        The research screen is limited to operators.
      </p>
    );
  if (state.type === "error")
    return (
      <div className="min-h-40 space-y-3">
        <p className="text-sm" role="alert">
          The research screen did not load. {state.message}
        </p>
        <Button className="min-h-11" onClick={onRetry} variant="outline">
          <RotateCcw aria-hidden="true" className="size-4" />
          Retry now
        </Button>
      </div>
    );
  return (
    <div aria-busy="true" className="min-h-40 space-y-2" role="status">
      <span className="sr-only">Loading the research screen</span>
      <Skeleton className="h-6 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
};

/** The shown row of each symbol, for the scanner's "Research screen" column. */
const scannerReports = (
  view: ResearchScreenViewModel
): ReadonlyMap<string, IbkrScannerReport> =>
  new Map(
    view.rows.map((row) => [
      row.symbol,
      { label: row.actionLabel, score: row.score, tone: row.actionTone },
    ])
  );

export const ResearchScreenWorkspace = ({
  gateway: supplied,
  scannerGateway,
}: Readonly<{
  gateway?: ResearchScreenGateway;
  scannerGateway?: IbkrScannerGateway;
}>) => {
  const [gateway] = useState(
    () => supplied ?? createBrowserResearchScreenGateway()
  );
  const { load, reloadFailedAt, state } = useScreenStatus(gateway);
  const view =
    state.type === "ready" ? toResearchScreenViewModel(state.data) : null;
  return (
    <div className="space-y-6" data-research-screen-state={state.type}>
      <PageHeader
        actions={
          view === null ? undefined : (
            <>
              <span
                className="text-muted-foreground text-sm"
                data-research-screen-as-of=""
              >
                As of {view.asOf}
              </span>
              <Button
                className="min-h-11"
                onClick={() => void load(false)}
                variant="outline"
              >
                <RotateCcw aria-hidden="true" className="size-4" />
                Reload
              </Button>
            </>
          )
        }
        breadcrumb={
          <nav aria-label="Breadcrumb">
            <Link
              className="inline-flex min-h-11 items-center gap-1 hover:text-foreground"
              href="/research"
              prefetch={false}
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
              Research
            </Link>
          </nav>
        }
        description="Scheduled screen of the catalog reports against public price data."
        status={headerStatus(state, view)}
        title="Research screen"
      />
      {view !== null && reloadFailedAt !== null && (
        <p
          className="text-muted-foreground text-sm"
          data-research-screen-reload-note=""
          role="status"
        >
          Reload failed at {formatScreenTime(reloadFailedAt)}; showing data as
          of {view.asOf}
        </p>
      )}
      <ScreenGate onRetry={() => void load(false)} state={state} view={view} />
      {/* Mounted also while the rows reload, so a manual reload keeps the scan. */}
      {state.type !== "forbidden" && (
        <IbkrScannerPanel
          {...(scannerGateway === undefined ? {} : { gateway: scannerGateway })}
          {...(view === null ? {} : { reports: scannerReports(view) })}
        />
      )}
    </div>
  );
};
