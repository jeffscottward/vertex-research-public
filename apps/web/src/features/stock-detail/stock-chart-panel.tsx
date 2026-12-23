"use client";

import type { MarketBarsOutput, OptionsChainExpiry } from "@darkfactory/api";
import { Panel } from "@darkfactory/ui";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";

import {
  ExpectedMoveBar,
  type ExpectedMoveLoadState,
} from "../../components/portal/expected-move-bar.tsx";
import {
  describeMarketDataFailure,
  type MarketDataFailure,
  type MarketDataGateway,
} from "../../components/portal/market-data-client.ts";
import { TerminalToggleChip } from "../../components/portal/terminal-controls.tsx";
import {
  type ChartIndicatorKey,
  DEFAULT_CHART_INDICATORS,
  studiesFor,
} from "../charts/chart-indicators.ts";
import {
  aggregateCandles,
  type ChartInterval,
  INTERVAL_BARS,
} from "../charts/chart-intervals.ts";
import { ChartToolbar } from "../charts/chart-toolbar.tsx";
import {
  barSpacing,
  expectedMoveTargetIndex,
  toExpectedMoveCone,
} from "../charts/expected-move-overlay.ts";
import { barsToDisplayCandles } from "../charts/market-bars.ts";
import { ChartRendererBoundary } from "../charts/renderer-host.tsx";
import type { ChartMarker } from "../charts/types.ts";
import { useOrderflowProfiles } from "../charts/use-orderflow-profiles.ts";
import { useStructureStudies } from "../charts/use-structure-studies.ts";

// Symbol price chart for /stock/<SYMBOL>: IBKR bars for the selected interval with the reference signal chart
// controls (interval, Overlay, Study, Volume). Loads on mount; no input is needed.

// KLineCharts needs a browser: load it lazily, only after bars arrive (same as /charts).
const LazyMarketBarsChart = lazy(async () => ({
  default: (await import("../charts/market-chart.tsx")).MarketBarsChart,
}));

const NO_MARKERS: readonly ChartMarker[] = Object.freeze([]);

type BarsState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; data: MarketBarsOutput }>
  | Readonly<{ type: "error"; failure: MarketDataFailure }>;

export type StockExpectedMoveProps = Readonly<{
  state: ExpectedMoveLoadState;
  expiries: readonly OptionsChainExpiry[];
  selectedExpiry: string | null;
  onExpiry: (expiry: string) => void;
  onRetry: () => void;
}>;

export type StockChartPanelProps = Readonly<{
  symbol: string;
  interval: ChartInterval;
  onInterval: (interval: ChartInterval) => void;
  marketData: MarketDataGateway;
  expectedMove: StockExpectedMoveProps;
}>;

export const StockChartPanel = ({
  symbol,
  interval,
  onInterval,
  marketData,
  expectedMove,
}: StockChartPanelProps) => {
  const [bars, setBars] = useState<BarsState>({ type: "loading" });
  const [indicators, setIndicators] = useState<readonly ChartIndicatorKey[]>(
    DEFAULT_CHART_INDICATORS
  );
  const [volume, setVolume] = useState(true);
  const [showExpectedMove, setShowExpectedMove] = useState(true);
  const [orderflowProfiles, setOrderflowProfiles] =
    useOrderflowProfiles(symbol);
  const [structureStudies, setStructureStudies] = useStructureStudies(symbol);
  const request = INTERVAL_BARS[interval];

  useEffect(() => {
    let active = true;
    setBars({ type: "loading" });
    marketData
      .bars({
        barSize: request.barSize,
        currency: "USD",
        duration: request.duration,
        exchange: "SMART",
        secType: "STK",
        // The bars request writes share classes with a dot (BF.B); tickers may use a dash (BF-B).
        symbol: symbol.replaceAll("-", "."),
        useRTH: true,
        whatToShow: "TRADES",
      })
      .then(
        (data) => {
          if (active) setBars({ data, type: "ready" });
        },
        (error: unknown) => {
          if (active)
            setBars({
              failure: describeMarketDataFailure(error),
              type: "error",
            });
        }
      );
    return () => {
      active = false;
    };
  }, [marketData, request, symbol]);

  const candles = useMemo(() => {
    if (bars.type !== "ready") return [];
    const daily = barsToDisplayCandles(bars.data.bars).candles;
    return request.aggregate === null
      ? daily
      : aggregateCandles(daily, request.aggregate);
  }, [bars, request]);
  const studies = useMemo(
    () => studiesFor(volume, indicators),
    [volume, indicators]
  );
  const expectedMoveCone = useMemo(
    () =>
      showExpectedMove && expectedMove.state.type === "ready"
        ? toExpectedMoveCone(expectedMove.state.data)
        : null,
    [showExpectedMove, expectedMove.state]
  );
  const horizonScale = useMemo(() => {
    if (expectedMoveCone === null) return null;
    const timestamps = candles.map((bar) => bar.timestamp);
    return (
      expectedMoveTargetIndex(
        timestamps,
        expectedMoveCone.expiryCloseMs,
        barSpacing(timestamps)
      )?.horizonScale ?? null
    );
  }, [expectedMoveCone, candles]);

  return (
    <Panel
      data-stock-chart={symbol}
      description={
        request.aggregate === null
          ? "IBKR bars, regular trading hours."
          : `IBKR daily bars merged into ${request.aggregate}ly candles (up to one year).`
      }
      flush
      title={`${symbol} price · ${interval}`}
    >
      <div className="space-y-2.5">
        <div className="px-3 pt-2.5 sm:px-4">
          <ChartToolbar
            indicators={indicators}
            interval={interval}
            onIndicators={setIndicators}
            onInterval={onInterval}
            onProfiles={setOrderflowProfiles}
            onStructureStudies={setStructureStudies}
            onVolume={setVolume}
            profiles={orderflowProfiles}
            structureStudies={structureStudies}
            volume={volume}
          >
            <TerminalToggleChip
              checked={showExpectedMove}
              inputDataAttrs={{ "data-expected-move-toggle": "" }}
              label="Expected move"
              onChange={setShowExpectedMove}
            />
          </ChartToolbar>
        </div>
        {bars.type === "loading" ? (
          <p
            aria-busy="true"
            className="flex h-72 items-center justify-center px-4 text-muted-foreground text-sm"
          >
            Loading {symbol} {interval} bars…
          </p>
        ) : bars.type === "error" ? (
          <div className="px-3 pb-3 sm:px-4">
            <div
              className="space-y-1 rounded-md border border-border p-4"
              data-error-code={bars.failure.code}
              role="alert"
            >
              <p className="font-mono text-sm">{bars.failure.code}</p>
              <p className="text-sm">{bars.failure.message}</p>
            </div>
          </div>
        ) : candles.length === 0 ? (
          <p className="px-4 pb-3 text-muted-foreground text-sm" role="status">
            No bars returned for {symbol}.
          </p>
        ) : (
          <ChartRendererBoundary>
            <Suspense
              fallback={
                <p className="px-4 pb-3 text-muted-foreground text-xs">
                  Loading chart…
                </p>
              }
            >
              <LazyMarketBarsChart
                candles={candles}
                expectedMove={expectedMoveCone}
                label={`${symbol} ${interval} price chart`}
                markers={NO_MARKERS}
                orderflowProfiles={orderflowProfiles}
                pricePrecision={2}
                structureStudies={structureStudies}
                studies={studies}
                symbol={symbol}
              />
            </Suspense>
          </ChartRendererBoundary>
        )}
        <div className="px-3 pb-3 sm:px-4">
          <ExpectedMoveBar
            enabled={showExpectedMove}
            errorRole="status"
            expiries={expectedMove.expiries}
            horizonScale={horizonScale}
            onExpiry={expectedMove.onExpiry}
            onRetry={expectedMove.onRetry}
            priceDigits={2}
            selectedExpiry={expectedMove.selectedExpiry}
            state={expectedMove.state}
          />
        </div>
      </div>
    </Panel>
  );
};
