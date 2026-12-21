"use client";

import type { SectorBreadthCalendar as Calendar } from "@darkfactory/api";
import {
  Button,
  Panel,
  Skeleton,
  StatusBadge,
  TableScroll,
} from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  bandFill,
  bandOf,
  cellText,
  dataDateText,
  footerText,
  freshnessBadge,
  lastRunText,
  monthSpans,
  SECTOR_BREADTH_BANDS,
  sessionRows,
} from "../../../features/sector-breadth/view-model.ts";
import { isNotYetCollected } from "../load-failure-next-step.ts";
import { DarkSelect } from "../wave4-controls.tsx";
import {
  createBrowserSectorBreadthGateway,
  describeSectorBreadthFailure,
  SECTOR_BREADTH_NOT_COLLECTED_TEXT,
  type SectorBreadthGateway,
} from "./sector-breadth-client.ts";

// The sector breadth heat calendar card of /sector-rotation: 11 GICS sectors by the newest 65 NYSE
// sessions; each cell is the share of the sector's S&P 500 members above their 20-day average.
// A cell without enough prices is a hatched gap, never 0%. It loads on its own, so a failure here
// never blocks the rotation map. Research only: no order path.

type LoadState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "missing" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; calendar: Calendar }>;

const GAP_CLASS =
  "bg-[repeating-linear-gradient(135deg,transparent_0_4px,var(--color-border)_4px_5px)] outline-1 outline-border outline-dashed -outline-offset-2";

const Legend = () => (
  <ul
    aria-label="Colour legend"
    className="flex flex-wrap gap-x-4 gap-y-2 text-xs"
  >
    {SECTOR_BREADTH_BANDS.map((band) => (
      <li className="flex items-center gap-1.5" key={band.label}>
        <span
          aria-hidden="true"
          className="block size-4 rounded-sm border border-border"
          style={{ background: bandFill(band) }}
        />
        {band.label}
      </li>
    ))}
    <li className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={`block size-4 rounded-sm ${GAP_CLASS}`}
      />
      Too few members with prices (no value)
    </li>
  </ul>
);

const Grid = ({ calendar }: { readonly calendar: Calendar }) => {
  const scroll = useRef<HTMLDivElement>(null);
  // Show the newest session first: scroll the region to its right end once.
  useEffect(() => {
    // The ref is attached before effects run.
    const region = scroll.current as HTMLDivElement;
    region.scrollLeft = region.scrollWidth;
  }, []);
  return (
    <TableScroll
      label="Breadth by sector and session"
      minWidth={`${8 + calendar.sessions.length * 2.25}rem`}
      ref={scroll}
    >
      <table className="w-full border-separate border-spacing-0.5 text-xs">
        <caption className="sr-only">
          Share of each sector's S&amp;P 500 members above their 20-day average,
          by trading day, oldest first.
        </caption>
        <thead>
          <tr>
            <th
              className="sticky left-0 z-10 w-32 min-w-32 bg-card text-left font-medium"
              rowSpan={2}
              scope="col"
            >
              Sector
            </th>
            {monthSpans(calendar.sessions).map((month) => (
              <th
                className="text-left font-medium text-muted-foreground"
                colSpan={month.span}
                key={month.key}
                scope="colgroup"
              >
                {month.label}
              </th>
            ))}
          </tr>
          <tr>
            {calendar.sessions.map((session) => (
              <th
                className="w-9 min-w-9 font-normal text-muted-foreground tabular-nums"
                key={session}
                scope="col"
                title={session}
              >
                <span className="sr-only">{session}</span>
                <span aria-hidden="true">{session.slice(8, 10)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {calendar.sectors.map((sector) => (
            <tr key={sector.symbol}>
              <th
                className="sticky left-0 z-10 bg-card pr-2 text-left font-medium"
                scope="row"
              >
                {sector.name}
              </th>
              {sector.cells.map((cell) => {
                const text = cellText(sector.name, cell);
                return (
                  <td
                    aria-label={text}
                    className={`h-7 rounded-sm text-center tabular-nums ${cell.value === null ? GAP_CLASS : ""}`}
                    data-status={cell.status}
                    key={cell.session}
                    style={
                      cell.value === null
                        ? undefined
                        : { background: bandFill(bandOf(cell.value)) }
                    }
                    title={text}
                  >
                    {cell.value}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
};

const SelectedSession = ({ calendar }: { readonly calendar: Calendar }) => {
  const newest = calendar.sessions.at(-1) as string;
  const [shown, setSession] = useState(newest);
  const sessionOptions = [...calendar.sessions]
    .reverse()
    .map((value) => ({ label: value, value }));
  return (
    <section aria-labelledby="sector-breadth-session" className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-medium text-sm" id="sector-breadth-session">
          Selected session
        </h3>
        <DarkSelect
          ariaLabel="Session"
          className="w-40"
          id="sector-breadth-session-select"
          onChange={setSession}
          options={sessionOptions}
          value={shown}
        />
      </div>
      <ul
        aria-label="Sectors on the selected session"
        className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3"
      >
        {sessionRows(calendar, shown).map((row) => (
          <li
            className="flex items-baseline justify-between gap-3 border-border border-b py-1"
            key={row.symbol}
          >
            <span>{row.name}</span>
            <span className="text-right tabular-nums">
              <span className="font-medium">{row.value}</span>
              <span className="block text-muted-foreground text-xs">
                {row.counts}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};

const Ready = ({ calendar }: { readonly calendar: Calendar }) => {
  const badge = freshnessBadge(calendar);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{dataDateText(calendar)}</span>
        <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
        <span className="text-muted-foreground">{lastRunText(calendar)}</span>
      </div>
      <Grid calendar={calendar} />
      <Legend />
      <SelectedSession calendar={calendar} />
      <p className="text-muted-foreground text-xs">{footerText(calendar)}</p>
    </>
  );
};

export interface SectorBreadthCalendarProps {
  readonly gateway?: SectorBreadthGateway | undefined;
  /** Increment to trigger a reload (for example after a background collector completes). */
  readonly refreshKey?: number | undefined;
}

export const SectorBreadthCalendarCard = ({
  gateway: supplied,
  refreshKey = 0,
}: SectorBreadthCalendarProps) => {
  const [gateway] = useState(
    () => supplied ?? createBrowserSectorBreadthGateway()
  );
  const [state, setState] = useState<LoadState>({ type: "loading" });
  const request = useRef(0);
  const load = useCallback(async () => {
    request.current += 1;
    const id = request.current;
    setState({ type: "loading" });
    try {
      const calendar = await gateway.calendar();
      if (id === request.current) setState({ calendar, type: "ready" });
    } catch (error) {
      if (id !== request.current) return;
      setState(
        isNotYetCollected(error)
          ? { type: "missing" }
          : { message: describeSectorBreadthFailure(error), type: "error" }
      );
    }
  }, [gateway]);
  useEffect(() => {
    void refreshKey;
    void load();
  }, [load, refreshKey]);
  return (
    <Panel
      contentClassName="space-y-4"
      description="Share of each sector's S&P 500 members above their 20-day average, by trading day"
      headingId="sector-breadth-calendar"
      title="Sector breadth heat calendar"
    >
      {state.type === "loading" ? (
        <div aria-busy="true" className="space-y-2" role="status">
          <span className="text-muted-foreground text-sm">
            Loading sector breadth…
          </span>
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-[23rem] w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : null}
      {state.type === "missing" ? (
        <p className="text-muted-foreground text-sm" role="status">
          {SECTOR_BREADTH_NOT_COLLECTED_TEXT}
        </p>
      ) : null}
      {state.type === "error" ? (
        <div className="space-y-2" role="alert">
          <p className="text-sm">Sector breadth load failed: {state.message}</p>
          <Button onClick={() => void load()} size="sm" variant="secondary">
            <RotateCcw aria-hidden="true" className="size-4" />
            Try again
          </Button>
        </div>
      ) : null}
      {state.type === "ready" ? <Ready calendar={state.calendar} /> : null}
    </Panel>
  );
};
