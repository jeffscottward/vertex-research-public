"use client";

// /day-trading portal workspace: symbol and window controls, collapsible 4-pillar summary strip,
// auto-refresh with stale-response cancellation and 401/403 polling halt, and all four intraday
// market-driver panels. Research context only: no order placement, no shares, no arming.
import {
  createApiClient,
  type DayTradingSnapshot,
  type DayTradingSymbol,
  type DayTradingWindowMinutes,
} from "@darkfactory/api";
import { Button, PageHeader, Skeleton, StatusBadge } from "@darkfactory/ui";
import { ArrowUpRight, ChevronRight, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  DAY_TRADING_DEFAULT_SYMBOL,
  DAY_TRADING_DEFAULT_WINDOW,
  DAY_TRADING_REFRESH_MS,
  DAY_TRADING_SYMBOL_LIST,
  DAY_TRADING_WINDOW_LIST,
  dayTradingGroupLabel,
  dayTradingWindowLabel,
  overallStatusBadge,
  pillarStatusBadge,
} from "../../../features/day-trading/view-model.ts";
import { formatNyDateTime } from "../../../features/flow/format.ts";
import { OperatorAccessRequired } from "../agent-ops-client.tsx";
import { type ApiFailure, describeApiFailure } from "../api-failure.ts";
import {
  AlgosTapePanel,
  IcebergsStopsPanel,
  OptionsGammaPanel,
  ProgramBreadthPanel,
} from "./day-trading-pillar-panels.tsx";

export interface DayTradingGateway {
  readonly snapshot: (
    input: Readonly<{
      minutes: DayTradingWindowMinutes;
      symbol: DayTradingSymbol;
    }>,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DayTradingSnapshot>;
}

const createDefaultGateway = (): DayTradingGateway => ({
  snapshot: (input, options) =>
    createApiClient({ baseUrl: window.location.origin }).dayTrading.snapshot(
      input,
      options
    ),
});

export interface DayTradingWorkspaceProps {
  readonly gateway?: DayTradingGateway;
  readonly refreshMs?: number;
}

export const DayTradingWorkspace = ({
  gateway,
  refreshMs = DAY_TRADING_REFRESH_MS,
}: DayTradingWorkspaceProps) => {
  const gatewayRef = useRef<DayTradingGateway>(
    gateway ?? createDefaultGateway()
  );
  if (gateway !== undefined) gatewayRef.current = gateway;

  const [symbol, setSymbol] = useState<DayTradingSymbol>(
    DAY_TRADING_DEFAULT_SYMBOL
  );
  const [minutes, setMinutes] = useState<DayTradingWindowMinutes>(
    DAY_TRADING_DEFAULT_WINDOW
  );
  const [snapshot, setSnapshot] = useState<DayTradingSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<ApiFailure | null>(null);

  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const authHaltedRef = useRef(false);

  const loadSnapshot = useCallback(
    async (
      nextSymbol: DayTradingSymbol,
      nextMinutes: DayTradingWindowMinutes
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      inFlightRef.current = true;
      setLoading(true);
      try {
        const result = await gatewayRef.current.snapshot(
          { minutes: nextMinutes, symbol: nextSymbol },
          { signal: controller.signal }
        );
        if (seq !== requestSeqRef.current) return;
        authHaltedRef.current = false;
        setSnapshot(result);
        setFailure(null);
      } catch (error) {
        if (seq !== requestSeqRef.current) return;
        const parsed = describeApiFailure(error);
        if (parsed.kind === "forbidden" || parsed.kind === "unauthorized") {
          authHaltedRef.current = true;
        }
        setFailure(parsed);
      } finally {
        if (seq === requestSeqRef.current) {
          inFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    void loadSnapshot(symbol, minutes);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadSnapshot, minutes, symbol]);

  useEffect(() => {
    const tick = () => {
      if (
        document.visibilityState === "hidden" ||
        inFlightRef.current ||
        authHaltedRef.current
      ) {
        return;
      }
      void loadSnapshot(symbol, minutes);
    };
    const timer = window.setInterval(tick, refreshMs);
    const onVisibility = () => {
      if (
        document.visibilityState === "visible" &&
        !inFlightRef.current &&
        !authHaltedRef.current
      ) {
        void loadSnapshot(symbol, minutes);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadSnapshot, minutes, refreshMs, symbol]);

  const statusBadge = overallStatusBadge(snapshot, loading, failure !== null);

  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline">
              <Link href="/flow" prefetch={false}>
                Flow
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/markets" prefetch={false}>
                Market context
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </Link>
            </Button>
            <Button
              disabled={loading}
              onClick={() => void loadSnapshot(symbol, minutes)}
              variant="secondary"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Refresh
            </Button>
          </div>
        }
        description="Four intraday market drivers: icebergs and stops, 0DTE gamma and options flow, price-change algos and tape speed, and program buying and breadth waves. Read-only research."
        status={
          <StatusBadge
            data-day-trading-status={statusBadge.label}
            status={statusBadge.tone}
          >
            {statusBadge.label}
          </StatusBadge>
        }
        title="Day trading"
      />

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-4 text-card-foreground shadow-xs">
        <div
          aria-label="Symbol selector"
          className="flex flex-wrap items-center gap-2"
          role="group"
        >
          <span className="font-medium text-muted-foreground text-xs">
            Symbol
          </span>
          {DAY_TRADING_SYMBOL_LIST.map((item) => (
            <Button
              aria-pressed={symbol === item}
              key={item}
              onClick={() => setSymbol(item)}
              variant={symbol === item ? "default" : "outline"}
            >
              {item}
            </Button>
          ))}
        </div>

        <div
          aria-label="Window selector"
          className="flex flex-wrap items-center gap-2"
          role="group"
        >
          <span className="font-medium text-muted-foreground text-xs">
            Window
          </span>
          {DAY_TRADING_WINDOW_LIST.map((win) => (
            <Button
              aria-pressed={minutes === win}
              key={win}
              onClick={() => setMinutes(win)}
              variant={minutes === win ? "default" : "outline"}
            >
              {dayTradingWindowLabel(win)}
            </Button>
          ))}
        </div>
      </div>

      {failure?.kind === "forbidden" ? (
        <OperatorAccessRequired feature="day-trading" />
      ) : failure === null ? null : (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive-border bg-destructive-subtle p-4 shadow-xs"
          role="alert"
        >
          <div className="space-y-0.5 text-sm">
            <p className="font-medium text-destructive">
              {failure.kind === "unauthorized"
                ? "Session expired. Sign in again to resume live updates."
                : `Day trading snapshot failed (${failure.code}): ${failure.message}`}
            </p>
          </div>
          <Button
            onClick={() => void loadSnapshot(symbol, minutes)}
            variant="outline"
          >
            Retry
          </Button>
        </div>
      )}

      {snapshot === null && loading ? (
        <div
          aria-busy="true"
          className="space-y-6"
          data-day-trading-loading="true"
          role="status"
        >
          <span className="sr-only">Loading day trading drivers</span>
          <Skeleton className="h-28 w-full" />
          <div className="grid gap-6 lg:grid-cols-2">
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-72 w-full" />
          </div>
        </div>
      ) : snapshot === null ? null : (
        <>
          <div className="rounded-xl border bg-card p-4 text-card-foreground shadow-xs">
            <details className="group/summary" open>
              <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-2 rounded-md font-semibold text-foreground text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <span className="inline-flex items-center gap-2">
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-open/summary:rotate-90"
                  />
                  <span>
                    Intraday driver summary · {snapshot.symbol} (
                    {dayTradingGroupLabel(snapshot.group)})
                  </span>
                </span>
                <span className="font-mono font-normal text-muted-foreground text-xs">
                  Window end {formatNyDateTime(snapshot.windowEnd)} ·{" "}
                  {snapshot.summary.readyPillars}/4 live
                </span>
              </summary>
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {(
                  [
                    [
                      "1. Icebergs & Stops",
                      snapshot.icebergsAndStops.status,
                      `${snapshot.icebergsAndStops.activeIcebergs.length} active · ${snapshot.icebergsAndStops.topWalls.length} walls`,
                    ],
                    [
                      "2. Options & 0DTE GEX",
                      snapshot.optionsAndGamma.status,
                      snapshot.optionsAndGamma.gex === null
                        ? "No GEX stored"
                        : `${snapshot.optionsAndGamma.gex.regime} gamma`,
                    ],
                    [
                      "3. Algos & Tape",
                      snapshot.algosAndTape.status,
                      `${snapshot.algosAndTape.tapeSpeed.burstCount} bursts · ${snapshot.algosAndTape.pairedFuture}`,
                    ],
                    [
                      "4. Program & Breadth",
                      snapshot.programAndBreadth.status,
                      snapshot.programAndBreadth.breadth90.upPct === null
                        ? "No breadth rows"
                        : `${snapshot.programAndBreadth.breadth90.upPct.toFixed(1)}% UVOL`,
                    ],
                  ] as const
                ).map(([label, status, subtext]) => {
                  const badge = pillarStatusBadge(status);
                  return (
                    <div
                      className="rounded-md border border-border bg-muted/25 p-3"
                      key={label}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-foreground text-xs">
                          {label}
                        </span>
                        <StatusBadge status={badge.tone}>
                          {badge.label}
                        </StatusBadge>
                      </div>
                      <p className="mt-1.5 font-mono text-muted-foreground text-xs tabular-nums">
                        {subtext}
                      </p>
                    </div>
                  );
                })}
              </div>
            </details>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <IcebergsStopsPanel pillar={snapshot.icebergsAndStops} />
            <OptionsGammaPanel pillar={snapshot.optionsAndGamma} />
            <AlgosTapePanel pillar={snapshot.algosAndTape} />
            <ProgramBreadthPanel pillar={snapshot.programAndBreadth} />
          </div>
        </>
      )}
    </div>
  );
};
