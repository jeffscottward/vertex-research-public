"use client";

import type { SignedTrade } from "@darkfactory/api";
import { ChartWorkstation } from "./chart-workstation.tsx";
import { createKLineRenderer } from "./kline-adapter.ts";
import type {
  ChartMarker,
  ChartStudies,
  DisplayCandle,
  ExpectedMoveCone,
  GammaLevelsOverlay,
  OrderflowProfilesSelection,
  SeriesPane,
  StructureStudiesSelection,
} from "./types.ts";

// Lazy-loaded entry for the /charts page: KLineCharts workstation with chart types,
// drawings, data window, object tree and PNG screenshot.
export type MarketBarsChartProps = Readonly<{
  candles: readonly DisplayCandle[];
  symbol: string;
  label: string;
  pricePrecision: number;
  studies: ChartStudies;
  markers: readonly ChartMarker[];
  expectedMove?: ExpectedMoveCone | null;
  gammaLevels?: GammaLevelsOverlay | null;
  orderflowProfiles?: OrderflowProfilesSelection;
  structureStudies?: StructureStudiesSelection;
  signedTrades?: readonly SignedTrade[] | undefined;
  barSeconds?: number | undefined;
  tickSize?: number | null | undefined;
  onLoadTicks?: (() => void) | undefined;
  ticksLoading?: boolean | undefined;
  ticksError?: string | null | undefined;
  seriesPane?: SeriesPane | null;
}>;

export const MARKET_CHART_CAPTIONS = Object.freeze({
  // Only the next step: the host writes "Chart renderer failed to <stage>: <error> · <time>".
  error: "reload the page to retry",
  loading: "Loading chart renderer.",
  ready: "Display values are approximate.",
});

export const MarketBarsChart = ({
  candles,
  symbol,
  label,
  pricePrecision,
  studies,
  markers,
  expectedMove,
  gammaLevels,
  orderflowProfiles,
  structureStudies,
  signedTrades,
  barSeconds,
  tickSize,
  onLoadTicks,
  ticksLoading,
  ticksError,
  seriesPane,
}: MarketBarsChartProps) => {
  if (typeof window === "undefined")
    return (
      <p className="my-3 text-muted-foreground text-sm leading-[1.6] [overflow-wrap:anywhere]">
        The chart requires a browser.
      </p>
    );
  return (
    <ChartWorkstation
      candles={candles}
      captions={MARKET_CHART_CAPTIONS}
      expectedMove={expectedMove ?? null}
      factory={createKLineRenderer}
      gammaLevels={gammaLevels ?? null}
      label={label}
      markers={markers}
      pricePrecision={pricePrecision}
      seriesPane={seriesPane ?? null}
      {...(orderflowProfiles === undefined ? {} : { orderflowProfiles })}
      {...(structureStudies === undefined ? {} : { structureStudies })}
      barSeconds={barSeconds}
      onLoadTicks={onLoadTicks}
      signedTrades={signedTrades}
      studies={studies}
      symbol={symbol}
      tickSize={tickSize}
      ticksError={ticksError}
      ticksLoading={ticksLoading}
    />
  );
};
