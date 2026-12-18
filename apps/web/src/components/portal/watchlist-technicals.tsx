"use client";

// What: Technicals tab of the watchlist — daily technical screener over the shared
// 1-year IBKR daily bars fetched by useWatchlistBars (cap 12). Computes Wilder RSI(14),
// EMA 20/50 trend, MACD(12,26,9) histogram & crossover, contiguous RVOL(20), Bollinger(20,2) %B,
// and a symmetric -4..+4 momentum regime summary. Research context only; never an order input.
// Used by: watchlist-workspace.tsx.

import { Button, Panel, StatusBadge } from "@darkfactory/ui";
import { DataTable } from "@darkfactory/ui/client/data-table";
import { Activity, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { TickerLink } from "../ticker-link.tsx";
import { SegmentedPills } from "./portal-controls.tsx";
import { BarsStatusList, type WatchlistBars } from "./watchlist-bars.tsx";
import {
  computeTechnicalRow,
  EMA_TREND_LABELS,
  EMA_TREND_SORT_RANK,
  filterTechnicalRows,
  MACD_CROSS_LABELS,
  REGIME_META,
  TECHNICALS_FILTER_LABELS,
  TECHNICALS_FILTERS,
  type TechnicalRow,
  type TechnicalsFilter,
} from "./watchlist-technicals-model.ts";

export interface WatchlistTechnicalsProps {
  /** Analysed symbols (capped), in watchlist order. */
  readonly symbols: readonly string[];
  /** Symbols on the whole watchlist. */
  readonly totalSymbols: number;
  readonly bars: WatchlistBars;
}

const formatSignedPct = (value: number): string =>
  `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;

const formatSignedNumber = (value: number, digits = 2): string =>
  `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;

export const WatchlistTechnicals = ({
  symbols,
  totalSymbols,
  bars,
}: WatchlistTechnicalsProps) => {
  const [filter, setFilter] = useState<TechnicalsFilter>("all");

  const rows = useMemo<TechnicalRow[]>(() => {
    const ready: TechnicalRow[] = [];
    for (const symbol of symbols) {
      const state = bars.states.get(symbol);
      if (state?.type === "ready")
        ready.push(computeTechnicalRow(symbol, state.bars));
    }
    return ready;
  }, [symbols, bars.states]);

  const filtered = useMemo(
    () => filterTechnicalRows(rows, filter),
    [rows, filter]
  );

  const loading = symbols.some(
    (symbol) => (bars.states.get(symbol)?.type ?? "loading") === "loading"
  );

  return (
    <Panel
      description={
        <>
          Daily technical scan (research context only — not trade advice or an
          order input)
          {totalSymbols > symbols.length
            ? ` · first ${symbols.length} of ${totalSymbols} symbols`
            : ""}
          . Reuses loaded 1-year daily bars.
        </>
      }
      headingId="watchlist-technicals-heading"
      title="Technical screener"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedPills
            ariaLabel="Filter technical scan rows"
            onChange={setFilter}
            options={TECHNICALS_FILTERS.map((key) => ({
              label: TECHNICALS_FILTER_LABELS[key],
              value: key,
            }))}
            value={filter}
          />
          <p className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
            <Activity aria-hidden="true" className="size-3.5" />
            <span>
              {filtered.length} of {rows.length} ready symbols shown
            </span>
          </p>
        </div>

        <BarsStatusList
          bars={bars}
          label="Daily bars by symbol"
          symbols={symbols}
        />

        {rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {loading
              ? "Waiting for daily bars to finish loading…"
              : "No symbol bars loaded. Retry failed symbols above."}
          </p>
        ) : filtered.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No symbols match the {TECHNICALS_FILTER_LABELS[filter]} filter.
          </p>
        ) : (
          <DataTable
            caption={
              <span className="sr-only">
                Watchlist daily technical indicators and momentum regime summary
              </span>
            }
            className="text-sm"
            columns={[
              {
                cell: (row) => (
                  <div className="flex items-center gap-1.5">
                    <TickerLink symbol={row.symbol} />
                    <Button asChild size="compact" variant="ghost">
                      <Link
                        aria-label={`Open ${row.symbol} chart`}
                        href={`/charts?symbol=${encodeURIComponent(row.symbol)}`}
                        prefetch={false}
                      >
                        <ExternalLink aria-hidden="true" className="size-3.5" />
                        Chart
                      </Link>
                    </Button>
                  </div>
                ),
                header: "Symbol",
                id: "symbol",
                rowHeader: true,
                value: (row) => row.symbol,
              },
              {
                align: "right",
                cell: (row) => (
                  <span className="font-mono tabular-nums">
                    {row.close === null ? "No bars" : row.close.toFixed(2)}
                  </span>
                ),
                header: "Close",
                id: "close",
                value: (row) => row.close,
              },
              {
                align: "right",
                cell: (row) => (
                  <span
                    className={
                      row.changePct === null
                        ? "text-muted-foreground text-xs"
                        : row.changePct >= 0
                          ? "font-mono text-success tabular-nums"
                          : "font-mono text-destructive tabular-nums"
                    }
                  >
                    {row.changePct === null
                      ? "Need 2+ bars"
                      : formatSignedPct(row.changePct)}
                  </span>
                ),
                header: "1D %",
                id: "changePct",
                value: (row) => row.changePct,
              },
              {
                align: "right",
                cell: (row) =>
                  row.rsi14 === null ? (
                    <span className="text-muted-foreground text-xs">
                      Need 15+ bars
                    </span>
                  ) : (
                    <div className="flex flex-col items-end font-mono tabular-nums">
                      <span>{row.rsi14.toFixed(1)}</span>
                      {row.rsiFlag === "oversold" ? (
                        <span className="text-warning text-xs">
                          Oversold (&lt;30)
                        </span>
                      ) : row.rsiFlag === "overbought" ? (
                        <span className="text-warning text-xs">
                          Overbought (&gt;70)
                        </span>
                      ) : null}
                    </div>
                  ),
                header: "RSI 14",
                id: "rsi14",
                value: (row) => row.rsi14,
              },
              {
                cell: (row) => (
                  <span
                    className={
                      row.emaTrend === "uptrend"
                        ? "font-medium text-success text-xs"
                        : row.emaTrend === "downtrend"
                          ? "font-medium text-destructive text-xs"
                          : "text-muted-foreground text-xs"
                    }
                  >
                    {EMA_TREND_LABELS[row.emaTrend]}
                  </span>
                ),
                header: "EMA 20/50",
                id: "emaTrend",
                value: (row) => EMA_TREND_SORT_RANK[row.emaTrend],
              },
              {
                align: "right",
                cell: (row) =>
                  row.macdHistogram === null ? (
                    <span className="text-muted-foreground text-xs">
                      Need 35+ bars
                    </span>
                  ) : (
                    <div className="flex flex-col items-end">
                      <span className="font-mono tabular-nums">
                        {formatSignedNumber(row.macdHistogram)}
                      </span>
                      <span
                        className={
                          row.macdCross === "bullish"
                            ? "text-success text-xs"
                            : row.macdCross === "bearish"
                              ? "text-destructive text-xs"
                              : "text-muted-foreground text-xs"
                        }
                      >
                        {MACD_CROSS_LABELS[row.macdCross]}
                      </span>
                    </div>
                  ),
                header: "MACD",
                id: "macdHistogram",
                value: (row) => row.macdHistogram,
              },
              {
                align: "right",
                cell: (row) =>
                  row.rvol20 === null ? (
                    <span className="text-muted-foreground text-xs">
                      {row.rvolReason}
                    </span>
                  ) : (
                    <span className="font-mono tabular-nums">
                      {row.rvol20.toFixed(2)}x
                    </span>
                  ),
                header: "RVOL 20",
                id: "rvol20",
                value: (row) => row.rvol20,
              },
              {
                align: "right",
                cell: (row) =>
                  row.bollingerPctB === null ? (
                    <span className="text-muted-foreground text-xs">
                      {row.barCount < 20 ? "Need 20+ bars" : "Flat range"}
                    </span>
                  ) : (
                    <span className="font-mono tabular-nums">
                      {row.bollingerPctB.toFixed(2)}
                    </span>
                  ),
                header: "BB %B",
                id: "bollingerPctB",
                value: (row) => row.bollingerPctB,
              },
              {
                cell: (row) => {
                  const meta = REGIME_META[row.regime];
                  return (
                    <div className="flex items-center gap-1.5">
                      <StatusBadge status={meta.status}>
                        {meta.label}
                      </StatusBadge>
                      {row.score === null ? null : (
                        <span className="font-mono text-muted-foreground text-xs tabular-nums">
                          ({formatSignedNumber(row.score, 0)})
                        </span>
                      )}
                    </div>
                  );
                },
                header: "Regime",
                id: "score",
                value: (row) => row.score,
              },
            ]}
            initialSort={{ columnId: "score", direction: "desc" }}
            rowKey={(row) => row.symbol}
            rowProps={(row) => ({ "data-technical-symbol": row.symbol })}
            rows={filtered}
          />
        )}
      </div>
    </Panel>
  );
};
