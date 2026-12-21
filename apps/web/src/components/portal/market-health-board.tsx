"use client";

import type {
  MarketHealthGroup,
  MarketHealthSnapshotOutput,
  MarketHealthStatus,
  MarketHealthTicker,
  MarketHealthUnit,
} from "@darkfactory/api";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  StatusBadge,
} from "@darkfactory/ui";
import { ArrowUpRight, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { describeMarketDataFailure } from "./market-data-client.ts";
import {
  createBrowserMarketHealthGateway,
  type MarketHealthGateway,
} from "./market-health-client.ts";
import type { MarketSourceStatus } from "./market-source-status.ts";

const GROUP_META: readonly Readonly<{
  badge: string;
  group: MarketHealthGroup;
  title: string;
}>[] = [
  {
    badge: "Futures",
    group: "futures",
    title: "Index Futures (CME / CBOT)",
  },
  {
    badge: "ETF",
    group: "etf",
    title: "Index ETFs",
  },
  {
    badge: "Macro",
    group: "macro",
    title: "Volatility & Cross-Asset Macro",
  },
];

const STATUS_META: Readonly<
  Record<
    MarketHealthStatus,
    Readonly<{
      label: string;
      tone: "success" | "warning" | "destructive" | "info";
    }>
  >
> = {
  ibkr_delayed: { label: "IBKR Delayed", tone: "warning" },
  ibkr_live: { label: "IBKR Live", tone: "success" },
  no_quote: { label: "No quote", tone: "destructive" },
  stored_daily: { label: "Stored Daily", tone: "info" },
  yahoo_delayed: { label: "Yahoo Delayed", tone: "warning" },
};

const formatPrice = (value: number | null, unit: MarketHealthUnit): string => {
  if (value === null) return "No quote";
  const formatted = value.toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });
  if (unit === "price") return `$${formatted}`;
  if (unit === "yield_pct") return `${formatted}%`;
  if (unit === "spread_bp") return `${formatted} bp`;
  return formatted;
};

const formatChange = (
  change: number | null,
  changePct: number | null,
  unit: MarketHealthUnit
): string => {
  if (unit === "spread_bp" && change !== null) {
    return `${change > 0 ? "+" : ""}${change.toFixed(2)} bp`;
  }
  if (change === null || changePct === null) return "No change";
  const sign = change > 0 ? "+" : "";
  const pctSign = changePct > 0 ? "+" : "";
  return `${sign}${change.toFixed(2)} (${pctSign}${changePct.toFixed(2)}%)`;
};

const changeToneClass = (change: number | null): string => {
  if (change === null || change === 0) return "text-muted-foreground";
  return change > 0
    ? "text-emerald-600 dark:text-emerald-400"
    : "text-rose-600 dark:text-rose-400";
};

const sparklinePath = (points: readonly number[]): string | null => {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min;
  const width = 96;
  const height = 24;
  return points
    .map((point, index) => {
      const x = (index / (points.length - 1)) * width;
      const normalized = span === 0 ? 0.5 : (point - min) / span;
      const y = height - normalized * (height - 4) - 2;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
};

export const summarizeHealthBoardStatus = (
  tickers: readonly MarketHealthTicker[]
): MarketSourceStatus => {
  if (tickers.length === 0) return "error";
  const unavailable = tickers.filter((t) => t.status === "no_quote").length;
  if (unavailable === tickers.length) return "error";
  if (unavailable > 0) return "partial";
  const allLive = tickers.every((t) => t.status === "ibkr_live");
  return allLive ? "ready" : "stale";
};

const TickerCardBody = ({
  groupBadge,
  ticker,
}: {
  readonly groupBadge: string;
  readonly ticker: MarketHealthTicker;
}) => {
  const status = STATUS_META[ticker.status];
  const path = sparklinePath(ticker.sparkline);
  const trendLabel =
    ticker.dayChange === null
      ? "No trend data"
      : ticker.dayChange >= 0
        ? "Trend up"
        : "Trend down";

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-base text-foreground tracking-tight">
              {ticker.symbol}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground">
              {groupBadge}
            </span>
          </div>
          <p
            className="truncate text-muted-foreground text-xs"
            title={ticker.name}
          >
            {ticker.name}
          </p>
        </div>
        {ticker.href === null ? null : (
          <ArrowUpRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        )}
      </div>

      <div className="flex items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-foreground text-lg tabular-nums">
            {formatPrice(ticker.lastPrice, ticker.unit)}
          </div>
          <div
            className={`font-medium text-xs tabular-nums ${changeToneClass(ticker.dayChange)}`}
          >
            {formatChange(ticker.dayChange, ticker.dayChangePct, ticker.unit)}
          </div>
        </div>
        {path === null ? null : (
          <div className="shrink-0">
            <svg
              aria-hidden="true"
              className={`h-6 w-24 ${changeToneClass(ticker.dayChange)}`}
              viewBox="0 0 96 24"
            >
              <path
                d={path}
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.75"
              />
            </svg>
            <span className="sr-only">{trendLabel}</span>
          </div>
        )}
      </div>

      {ticker.rangePosition === null ? null : (
        <div className="space-y-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.round(ticker.rangePosition * 100)}%` }}
            />
          </div>
        </div>
      )}

      {ticker.note !== null &&
      (ticker.unit === "spread_bp" ||
        ticker.status === "stored_daily" ||
        ticker.status === "no_quote") ? (
        <p className="text-[11px] text-muted-foreground">{ticker.note}</p>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-1">
        <StatusBadge data-health-status={ticker.status} status={status.tone}>
          {status.label}
        </StatusBadge>
        {ticker.asOf === null ? null : (
          <span className="truncate text-[11px] text-muted-foreground tabular-nums">
            {ticker.asOf.length === 10
              ? `${ticker.asOf} daily`
              : `${ticker.asOf.slice(5, 10)} ${ticker.asOf.slice(11, 16)} UTC`}
          </span>
        )}
      </div>
    </div>
  );
};

export interface MarketHealthBoardProps {
  readonly gateway?: MarketHealthGateway;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly onStatusChange?: (status: MarketSourceStatus) => void;
  readonly refreshSignal?: number;
}

type BoardState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "ready"; snapshot: MarketHealthSnapshotOutput }>
  | Readonly<{ kind: "forbidden" }>
  | Readonly<{ kind: "error"; message: string }>;

export const MarketHealthBoard = ({
  gateway,
  onBusyChange,
  onStatusChange,
  refreshSignal = 0,
}: MarketHealthBoardProps) => {
  const activeGateway = useMemo(
    () => gateway ?? createBrowserMarketHealthGateway(),
    [gateway]
  );
  const [state, setState] = useState<BoardState>({ kind: "loading" });
  const [retryCount, setRetryCount] = useState(0);
  const latestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = latestRef.current + 1;
    latestRef.current = requestId;
    onBusyChange?.(true);
    try {
      const snapshot = await activeGateway.snapshot();
      if (requestId !== latestRef.current) return;
      setState({ kind: "ready", snapshot });
      onStatusChange?.(summarizeHealthBoardStatus(snapshot.tickers));
    } catch (error) {
      if (requestId !== latestRef.current) return;
      const failure = describeMarketDataFailure(error);
      if (failure.code === "FORBIDDEN") {
        setState({ kind: "forbidden" });
        onStatusChange?.("forbidden");
      } else {
        setState({ kind: "error", message: failure.message });
        onStatusChange?.("error");
      }
    } finally {
      if (requestId === latestRef.current) {
        onBusyChange?.(false);
      }
    }
  }, [activeGateway, onBusyChange, onStatusChange]);

  useEffect(() => {
    void refreshSignal;
    void retryCount;
    void load();
    return () => {
      latestRef.current += 1;
    };
  }, [load, refreshSignal, retryCount]);

  if (state.kind === "forbidden") {
    return <OperatorAccessRequired feature="market-context" />;
  }
  return (
    <Card data-market-health-board="">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
        <div>
          <CardTitle className="text-base">
            Market Health — Main Tickers &amp; Futures
          </CardTitle>
          <p className="text-muted-foreground text-xs">
            IBKR first, Yahoo Finance delayed gap-fill, stored daily series for
            2Y and 10Y-2Y. Read-only.
          </p>
        </div>
        {state.kind === "error" ? (
          <Button
            className="min-h-11"
            onClick={() => setRetryCount((n) => n + 1)}
            size="sm"
            variant="secondary"
          >
            <RotateCcw aria-hidden="true" className="size-4" />
            Retry
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-5">
        {state.kind === "loading" ? (
          <div
            aria-label="Loading market health board"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            role="status"
          >
            {["es", "nq", "rty", "ym"].map((key) => (
              <div
                className="h-28 rounded-lg border border-border bg-muted/40 motion-safe:animate-pulse"
                key={key}
              />
            ))}
          </div>
        ) : null}

        {state.kind === "error" ? (
          <p className="text-destructive text-sm" role="alert">
            Market health load failed: {state.message}
          </p>
        ) : null}

        {state.kind === "ready"
          ? GROUP_META.map(({ badge, group, title }) => {
              const items = state.snapshot.tickers.filter(
                (t) => t.group === group
              );
              return (
                <section className="space-y-2.5" key={group}>
                  <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
                    {title}
                  </h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {items.map((ticker) => {
                      const baseClass =
                        "block min-h-11 min-w-11 rounded-lg border border-border bg-card p-3";
                      if (ticker.href !== null) {
                        return (
                          <Link
                            className={`${baseClass} transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                            href={ticker.href}
                            key={ticker.symbol}
                            prefetch={false}
                          >
                            <TickerCardBody
                              groupBadge={badge}
                              ticker={ticker}
                            />
                          </Link>
                        );
                      }
                      return (
                        <div className={baseClass} key={ticker.symbol}>
                          <TickerCardBody groupBadge={badge} ticker={ticker} />
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          : null}
      </CardContent>
    </Card>
  );
};
