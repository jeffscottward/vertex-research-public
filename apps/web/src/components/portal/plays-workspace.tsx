"use client";

import {
  type ApiClient,
  createApiClient,
  type Play,
  type PlayStatus,
  type PlaysListOutput,
} from "@darkfactory/api";
import {
  Button,
  cn,
  Panel,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { ExternalLink, RotateCcw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { describeApiFailure } from "./api-failure.ts";
import { SegmentedPills } from "./terminal-controls.tsx";

// Plays view (plays.list): potential option trades stored in Postgres (plays table). Read-only
// ideas: nothing on this page places, stages, approves or sizes an order.

export interface PlaysGateway {
  readonly list: () => Promise<PlaysListOutput>;
}

export const createBrowserPlaysGateway = (): PlaysGateway => {
  let client: ApiClient | undefined;
  return Object.freeze({
    list: () => {
      client ??= createApiClient({ baseUrl: window.location.origin });
      return client.plays.list({});
    },
  });
};

export const PLAYS_INTRO =
  "Potential option trades. Ideas only: nothing here places an order. Every play needs a defined max loss (≤2% NLV) and an exit rule.";

const PLAY_STATUSES: readonly PlayStatus[] = [
  "idea",
  "armed",
  "taken",
  "dropped",
];

const STATUS_LABEL: Readonly<Record<PlayStatus, string>> = {
  armed: "Armed",
  dropped: "Dropped",
  idea: "Idea",
  taken: "Taken",
};

const STATUS_TONE: Readonly<
  Record<PlayStatus, "info" | "neutral" | "success" | "warning">
> = {
  armed: "warning",
  dropped: "info",
  idea: "neutral",
  taken: "success",
};

const usd = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 0,
  style: "currency",
});

type StatusFilter = "all" | PlayStatus;

const formatPlayExpiry = (play: Play): string => {
  const unique = [...new Set(play.legs.map((leg) => leg.expiry))].sort();
  const first = unique[0];
  if (first === undefined) return "—";
  return unique.length === 1 ? first : `${first} +${unique.length - 1}`;
};

const safeHttpsUrl = (url: string | null): string | null =>
  url?.startsWith("https://") ? url : null;

type State =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; data: PlaysListOutput }>;

const PlayDossier = ({ play }: Readonly<{ play: Play }>) => {
  const href = safeHttpsUrl(play.sourceUrl);
  return (
    <aside
      aria-label={`Play dossier for ${play.ticker}`}
      className="space-y-4 rounded-xl border border-border bg-card p-4"
      data-play-dossier={play.id}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-border border-b pb-3">
        <div className="min-w-0">
          <p className="text-muted-foreground text-xs">Play Dossier</p>
          <h2 className="truncate font-heading font-semibold text-base">
            {play.ticker} · {play.structure}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge
            data-dossier-status={play.status}
            status={STATUS_TONE[play.status]}
          >
            {play.status}
          </StatusBadge>
          <StatusBadge status="success">Defined risk</StatusBadge>
        </div>
      </header>

      <section className="space-y-2 rounded-lg border border-border bg-background/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
            Leg structure
          </h3>
          <span className="font-mono text-foreground text-xs tabular-nums">
            Expiry {formatPlayExpiry(play)}
          </span>
        </div>
        <ul className="space-y-1 font-mono text-xs" data-play-legs="">
          {play.legs.map((leg) => (
            <li
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded bg-muted/50 px-2 py-1"
              data-play-leg=""
              key={`${leg.side}-${leg.right}-${leg.strike}-${leg.expiry}`}
            >
              <span
                className={cn(
                  "font-semibold uppercase",
                  leg.side === "buy"
                    ? "text-[var(--vx-viz-bull)]"
                    : "text-[var(--vx-viz-bear)]"
                )}
              >
                {leg.side}
              </span>{" "}
              <span className="tabular-nums">{leg.quantity}</span>{" "}
              <span className="text-muted-foreground">{leg.expiry}</span>{" "}
              <span className="font-medium tabular-nums">
                {leg.strike} {leg.right}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section
        className="space-y-1.5 rounded-lg border border-border bg-background/60 p-3"
        data-play-risk-gate=""
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <ShieldCheck
              aria-hidden="true"
              className="size-3.5 text-[var(--vx-viz-bull)]"
            />
            Defined max loss · ≤ 2% NLV hard gate
          </span>
          <span className="font-mono font-semibold text-[var(--vx-viz-bull)] tabular-nums">
            {usd.format(play.maxLossUsd)}
          </span>
        </div>
        <div
          aria-hidden="true"
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full w-full rounded-full bg-[var(--vx-viz-bull)]/75" />
        </div>
      </section>

      <section className="space-y-1.5 rounded-lg border border-border bg-background/60 p-3">
        <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
          Thesis summary
        </h3>
        <p className="text-foreground text-sm leading-relaxed">{play.thesis}</p>
        {play.notes === null ? null : (
          <p className="border-border border-t pt-2 text-muted-foreground text-xs leading-relaxed">
            {play.notes}
          </p>
        )}
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <section className="space-y-1 rounded-lg border border-border bg-background/60 p-3">
          <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
            Entry trigger
          </h3>
          <p className="text-foreground text-xs leading-relaxed">
            {play.trigger}
          </p>
        </section>
        <section className="space-y-1 rounded-lg border border-border bg-background/60 p-3">
          <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
            Exit &amp; expiry rules
          </h3>
          <p className="text-foreground text-xs leading-relaxed">
            {play.exitRule}
          </p>
        </section>
      </div>

      <footer className="flex items-center justify-between gap-2 border-border border-t pt-2.5 text-muted-foreground text-xs">
        <span>Source</span>
        {href === null ? (
          <span>No source link</span>
        ) : (
          <a
            className="inline-flex min-h-11 items-center gap-1 font-medium text-foreground underline underline-offset-4"
            href={href}
            rel="noreferrer noopener"
            target="_blank"
          >
            Open source <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        )}
      </footer>
    </aside>
  );
};

export const PlaysWorkspace = ({
  gateway: supplied,
}: Readonly<{ gateway?: PlaysGateway }>) => {
  const [gateway] = useState(() => supplied ?? createBrowserPlaysGateway());
  const [state, setState] = useState<State>({ type: "loading" });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      return setState({ data: await gateway.list(), type: "ready" });
    } catch (error) {
      const failure = describeApiFailure(error);
      return setState(
        failure.kind === "forbidden"
          ? { type: "forbidden" }
          : { message: `${failure.code}: ${failure.message}`, type: "error" }
      );
    }
  }, [gateway]);

  useEffect(() => {
    void load();
  }, [load]);

  const plays = state.type === "ready" ? state.data.plays : [];
  const filteredPlays = useMemo(
    () =>
      statusFilter === "all"
        ? plays
        : plays.filter((play) => play.status === statusFilter),
    [plays, statusFilter]
  );

  const filterOptions = useMemo(() => {
    const counts = new Map<PlayStatus, number>();
    for (const item of plays)
      counts.set(item.status, (counts.get(item.status) ?? 0) + 1);
    return [
      { count: plays.length, label: "All", value: "all" as const },
      ...PLAY_STATUSES.map((status) => ({
        count: counts.get(status) ?? 0,
        label: STATUS_LABEL[status],
        value: status,
      })),
    ];
  }, [plays]);

  if (state.type === "forbidden")
    return <OperatorAccessRequired feature="plays" />;
  if (state.type === "loading")
    return (
      <p
        aria-busy="true"
        className="text-muted-foreground text-sm"
        role="status"
      >
        Loading plays…
      </p>
    );
  if (state.type === "error")
    return (
      <div className="space-y-3" data-plays-state="error">
        <p className="text-sm" role="alert">
          Plays list unavailable. {state.message}
        </p>
        <Button onClick={() => void load()} variant="outline">
          <RotateCcw aria-hidden="true" className="size-4" />
          Retry now
        </Button>
      </div>
    );

  const selectedPlay =
    filteredPlays.find((play) => play.id === selectedId) ?? filteredPlays[0];

  return (
    <div className="space-y-4" data-plays-state="ready">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <SegmentedPills
            ariaLabel="Filter plays by status"
            groupDataAttrs={{ "data-plays-filter": statusFilter }}
            onChange={setStatusFilter}
            options={filterOptions}
            size="default"
            value={statusFilter}
          />
          <StatusBadge status="success">
            Defined Risk Only (≤ 2% NLV)
          </StatusBadge>
        </div>
        <p className="text-muted-foreground text-xs" role="note">
          {PLAYS_INTRO}
        </p>
      </div>

      {plays.length === 0 ? (
        <Panel title="Option Play Queue">
          <p className="text-muted-foreground text-sm" data-plays-empty="">
            No plays yet.
          </p>
        </Panel>
      ) : selectedPlay === undefined ? (
        <Panel title="Option Play Queue">
          <p
            className="text-muted-foreground text-sm"
            data-plays-filter-empty=""
          >
            No plays match the selected status filter.
          </p>
        </Panel>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(19rem,1fr)]">
          <Panel
            description="Select any row to inspect leg structure, thesis, triggers, and exit rules."
            flush
            title="Option Play Queue"
          >
            <Table className="text-xs">
              <TableCaption className="sr-only">Option play queue</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead className="px-2.5" scope="col">
                    Ticker
                  </TableHead>
                  <TableHead className="px-2" scope="col">
                    Status
                  </TableHead>
                  <TableHead className="px-2" scope="col">
                    Structure
                  </TableHead>
                  <TableHead className="px-2" scope="col">
                    Expiry
                  </TableHead>
                  <TableHead className="px-2 text-right" scope="col">
                    Max loss
                  </TableHead>
                  <TableHead className="px-2.5" scope="col">
                    Risk
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredPlays.map((play) => {
                  const active = selectedPlay.id === play.id;
                  return (
                    <TableRow
                      className={cn(
                        "cursor-pointer transition-colors",
                        active &&
                          "bg-[var(--vx-viz-gold-accent)]/10 hover:bg-[var(--vx-viz-gold-accent)]/15"
                      )}
                      data-play={play.id}
                      data-play-selected={active ? "true" : "false"}
                      key={play.id}
                      onClick={() => setSelectedId(play.id)}
                    >
                      <TableHead
                        className="h-auto whitespace-normal px-2.5 py-2"
                        scope="row"
                      >
                        <button
                          aria-pressed={active}
                          className="flex min-h-11 w-full flex-col justify-center text-left focus-visible:outline-2 focus-visible:outline-ring"
                          data-play-select={play.id}
                          onClick={() => setSelectedId(play.id)}
                          type="button"
                        >
                          <span className="font-mono font-semibold text-foreground text-sm">
                            {play.ticker}
                          </span>
                          <span className="line-clamp-1 max-w-36 font-normal text-muted-foreground text-xs">
                            {play.thesis}
                          </span>
                        </button>
                      </TableHead>
                      <TableCell className="px-2">
                        <StatusBadge
                          data-play-status={play.status}
                          status={STATUS_TONE[play.status]}
                        >
                          {play.status}
                        </StatusBadge>
                      </TableCell>
                      <TableCell className="max-w-44 px-2">
                        <span className="line-clamp-2 whitespace-normal text-xs">
                          {play.structure}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap px-2 font-mono text-muted-foreground text-xs tabular-nums">
                        {formatPlayExpiry(play)}
                      </TableCell>
                      <TableCell
                        className="whitespace-nowrap px-2 text-right font-mono tabular-nums"
                        data-play-max-loss=""
                      >
                        {usd.format(play.maxLossUsd)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap px-2.5">
                        <StatusBadge data-play-defined-risk="" status="success">
                          Defined risk
                        </StatusBadge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Panel>
          <PlayDossier play={selectedPlay} />
        </div>
      )}

      <p className="text-muted-foreground text-xs">
        Read-only. Plays are added server-side; there are no order or approve
        actions here.
      </p>
    </div>
  );
};
