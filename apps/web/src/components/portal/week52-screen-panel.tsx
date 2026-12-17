"use client";

// 52-week high/low proximity screen panel on /rotation-matrix.
// Screens the stored Postgres 1d market-bar universe (read-only research; never places orders).

import type { Week52ScreenOutput, Week52SortBy } from "@darkfactory/api";
import {
  Button,
  Input,
  Panel,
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
import { RefreshCw, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { TickerLink } from "../ticker-link.tsx";
import {
  describeResearchLensFailure,
  isRetryableResearchLensFailure,
  type ResearchLensesGateway,
} from "./research-lenses-client.ts";
import { TerminalSelect } from "./terminal-controls.tsx";
import {
  formatWeek52Row,
  parseMinAboveLow,
  parseOptionalPct,
  WEEK52_SORT_OPTIONS,
  week52SummaryLine,
} from "./week52-screen-view-model.ts";

type ScreenLoadState = Readonly<{
  data: Week52ScreenOutput | null;
  error: Readonly<{ message: string; retryable: boolean }> | null;
  loading: boolean;
}>;

export interface Week52ScreenPanelProps {
  readonly gateway: ResearchLensesGateway;
}

export const Week52ScreenPanel = ({ gateway }: Week52ScreenPanelProps) => {
  const minId = useId();
  const maxId = useId();
  const sortId = useId();
  const [minAboveLowText, setMinAboveLowText] = useState("70");
  const [maxBelowHighText, setMaxBelowHighText] = useState("");
  const [appliedFilters, setAppliedFilters] = useState<
    Readonly<{ maxRaw: string; minRaw: string }>
  >({ maxRaw: "", minRaw: "70" });
  const [sortBy, setSortBy] = useState<Week52SortBy>("volume");
  const [state, setState] = useState<ScreenLoadState>({
    data: null,
    error: null,
    loading: true,
  });
  const latest = useRef(0);

  const load = useCallback(
    async (minRaw: string, maxRaw: string, nextSort: Week52SortBy) => {
      const fetchScreen = gateway.week52Screen;
      if (fetchScreen === undefined) {
        setState({
          data: null,
          error: {
            message: "52-week proximity screen endpoint is not configured.",
            retryable: false,
          },
          loading: false,
        });
        return;
      }
      latest.current += 1;
      const mine = latest.current;
      // Keep previously loaded rows mounted during refresh to prevent vertical layout collapse.
      setState((prev) => ({ ...prev, error: null, loading: true }));
      const minPctAboveLow = parseMinAboveLow(minRaw, 70);
      const maxPctBelowHigh = parseOptionalPct(maxRaw);
      const outcome = await fetchScreen({
        limit: 50,
        ...(maxPctBelowHigh === undefined ? {} : { maxPctBelowHigh }),
        minPctAboveLow,
        sortBy: nextSort,
      }).then(
        (data) => ({ data, error: null }),
        (error: unknown) => ({
          data: null,
          error: {
            message: describeResearchLensFailure(error),
            retryable: isRetryableResearchLensFailure(error),
          },
        })
      );
      if (mine === latest.current) {
        setState((prev) => ({
          data: outcome.data ?? prev.data,
          error: outcome.error,
          loading: false,
        }));
      }
    },
    [gateway]
  );

  useEffect(() => {
    void load(appliedFilters.minRaw, appliedFilters.maxRaw, sortBy);
    return () => {
      latest.current += 1;
    };
  }, [load, appliedFilters, sortBy]);

  const actions = (
    <form
      className="flex flex-wrap items-center gap-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        setAppliedFilters({
          maxRaw: maxBelowHighText,
          minRaw: minAboveLowText,
        });
      }}
    >
      <label className="flex items-center gap-1.5" htmlFor={minId}>
        <span className="whitespace-nowrap text-muted-foreground">
          Min % above low
        </span>
        <Input
          aria-label="Minimum percent above 52-week low"
          className="h-9 w-20 font-mono text-xs"
          data-week52-min-above-low=""
          id={minId}
          inputMode="decimal"
          onChange={(event) => setMinAboveLowText(event.target.value)}
          value={minAboveLowText}
        />
      </label>
      <label className="flex items-center gap-1.5" htmlFor={maxId}>
        <span className="whitespace-nowrap text-muted-foreground">
          Max % below high
        </span>
        <Input
          aria-label="Maximum percent below 52-week high"
          className="h-9 w-20 font-mono text-xs"
          data-week52-max-below-high=""
          id={maxId}
          inputMode="decimal"
          onChange={(event) => setMaxBelowHighText(event.target.value)}
          placeholder="Any"
          value={maxBelowHighText}
        />
      </label>
      <Button
        data-week52-apply=""
        disabled={state.loading}
        size="sm"
        type="submit"
        variant="secondary"
      >
        Apply
      </Button>
      <div className="flex items-center gap-1.5">
        <label
          className="whitespace-nowrap text-muted-foreground"
          htmlFor={sortId}
        >
          Sort
        </label>
        <TerminalSelect
          ariaLabel="Sort 52-week screen"
          id={sortId}
          onChange={(value) => setSortBy(value as Week52SortBy)}
          options={WEEK52_SORT_OPTIONS}
          size="compact"
          value={sortBy}
        />
      </div>
      <Button
        disabled={state.loading}
        onClick={() =>
          void load(appliedFilters.minRaw, appliedFilters.maxRaw, sortBy)
        }
        size="sm"
        type="button"
        variant="outline"
      >
        <RefreshCw aria-hidden="true" className="size-3.5" />
        Refresh screen
      </Button>
    </form>
  );

  return (
    <Panel
      actions={actions}
      data-week52-screen-panel=""
      description="Screens the stored Postgres 1d universe by trailing 252-session high/low proximity. Research screen only; never places orders."
      flush
      headingId="week52-screen-heading"
      title="52-week proximity screen (stored Postgres 1d universe)"
    >
      {state.loading && state.data === null ? (
        <p
          aria-busy="true"
          className="p-4 text-muted-foreground text-sm"
          role="status"
        >
          Loading 52-week proximity screen…
        </p>
      ) : null}
      {state.error === null ? null : (
        <div
          className="space-y-2 border-border border-b p-4"
          role={state.error.retryable ? "alert" : "status"}
        >
          <p className="text-sm">{state.error.message}</p>
          {state.error.retryable ? (
            <Button
              onClick={() =>
                void load(appliedFilters.minRaw, appliedFilters.maxRaw, sortBy)
              }
              size="sm"
              type="button"
              variant="secondary"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Try again
            </Button>
          ) : null}
        </div>
      )}
      {state.data === null ? null : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-border border-b px-4 py-2 text-xs">
            <span className="text-muted-foreground" data-week52-summary="">
              {week52SummaryLine(state.data)}
            </span>
            <div className="flex items-center gap-2">
              {state.loading ? (
                <StatusBadge status="info">Updating</StatusBadge>
              ) : null}
              <StatusBadge status="neutral">Research only</StatusBadge>
            </div>
          </div>
          {state.data.rows.length === 0 ? (
            <p
              className="p-4 text-muted-foreground text-sm"
              data-week52-empty=""
            >
              No stored 1d series matches the current 52-week thresholds.
            </p>
          ) : (
            <TableScroll
              label="52-week high/low proximity screen"
              minWidth="44rem"
            >
              <Table className="w-full text-sm">
                <TableCaption className="sr-only">
                  52-week high/low proximity screen over stored Postgres 1d
                  series
                </TableCaption>
                <TableHeader>
                  <TableRow className="border-border border-b text-left text-muted-foreground text-xs">
                    <TableHead scope="col">Symbol</TableHead>
                    <TableHead scope="col">Close</TableHead>
                    <TableHead scope="col">52W Low</TableHead>
                    <TableHead scope="col">52W High</TableHead>
                    <TableHead scope="col">% Above Low</TableHead>
                    <TableHead scope="col">% Below High</TableHead>
                    <TableHead scope="col">Range Pos</TableHead>
                    <TableHead scope="col">Volume</TableHead>
                    <TableHead scope="col">20D Avg Vol</TableHead>
                    <TableHead scope="col">As Of</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {state.data.rows.map((raw) => {
                    const row = formatWeek52Row(raw);
                    return (
                      <TableRow
                        className="border-border border-b"
                        data-week52-row={row.symbol}
                        key={row.symbol}
                      >
                        <TableCell className="font-medium">
                          <TickerLink symbol={row.symbol} />
                        </TableCell>
                        <TableCell className="font-mono">
                          {row.closeText}
                        </TableCell>
                        <TableCell className="font-mono">
                          {row.low52Text}
                        </TableCell>
                        <TableCell className="font-mono">
                          {row.high52Text}
                        </TableCell>
                        <TableCell className="font-mono text-green-600">
                          {row.pctAboveLowText}
                        </TableCell>
                        <TableCell className="font-mono text-muted-foreground">
                          {row.pctBelowHighText}
                        </TableCell>
                        <TableCell className="font-mono">
                          {row.rangePositionText}
                        </TableCell>
                        <TableCell className="font-mono">
                          {row.latestVolumeText}
                        </TableCell>
                        <TableCell className="font-mono text-muted-foreground">
                          {row.avgVolume20Text}
                        </TableCell>
                        <TableCell className="font-mono text-muted-foreground text-xs">
                          {row.asOf}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableScroll>
          )}
        </>
      )}
    </Panel>
  );
};
