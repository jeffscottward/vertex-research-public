"use client";

import {
  type MarketSecType,
  type MarketTicksOutput,
  type SignedTrade,
  signTrades,
} from "@darkfactory/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createBrowserOrderFlowGateway,
  createHistoryServiceWatch,
  type OrderFlowGateway,
} from "../order-flow/order-flow-client.ts";

export type ChartTickInstrument = Readonly<{
  symbol: string;
  secType: MarketSecType;
  exchange: string;
  currency: string;
  contractMonth: string | null;
}>;

export type ChartTicksState = Readonly<{
  canLoad: boolean;
  error: string | null;
  gateway: OrderFlowGateway;
  loadTicks: () => Promise<void>;
  loading: boolean;
  onPanelTicksLoaded: (next: MarketTicksOutput | null) => void;
  signedTrades: readonly SignedTrade[] | undefined;
  tickData: MarketTicksOutput | null;
  tickSize: number | null;
}>;

const DEFAULT_TICK_COUNT = 500;

const instrumentKeyOf = (instrument: ChartTickInstrument | null): string =>
  instrument === null
    ? ""
    : `${instrument.symbol}|${instrument.secType}|${instrument.exchange}|${instrument.currency}|${instrument.contractMonth ?? ""}`;

/**
 * Shared lazy IBKR tick-data hook for /charts: owns a single OrderFlowGateway instance,
 * clears stale tick state whenever the loaded instrument changes or switches to CASH,
 * suppresses live ticks during bar replay, and syncs bidirectionally with OrderFlowPanel
 * so neither panel duplicates IBKR pacing calls.
 */
export const useChartTicks = ({
  instrument,
  replayActive,
  gateway: supplied,
}: Readonly<{
  instrument: ChartTickInstrument | null;
  replayActive: boolean;
  gateway?: OrderFlowGateway | undefined;
}>): ChartTicksState => {
  const [gateway] = useState(() => supplied ?? createBrowserOrderFlowGateway());
  const [watch] = useState(() => createHistoryServiceWatch());
  const [tickData, setTickData] = useState<MarketTicksOutput | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const key = instrumentKeyOf(instrument);

  useEffect(() => {
    generation.current += 1;
    setTickData(null);
    setLoading(false);
    setError(null);
  }, [key]);

  const canLoad =
    instrument !== null && instrument.secType !== "CASH" && !replayActive;

  const loadTicks = useCallback(async () => {
    if (instrument === null || instrument.secType === "CASH" || replayActive)
      return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const result = await watch.watch(gateway.ticks)({
        ...(instrument.secType === "FUT" && instrument.contractMonth !== null
          ? { contractMonth: instrument.contractMonth }
          : {}),
        count: DEFAULT_TICK_COUNT,
        currency: instrument.currency,
        exchange: instrument.exchange,
        quotes: true,
        secType: instrument.secType,
        symbol: instrument.symbol,
        useRTH: false,
      });
      if (mine === generation.current) {
        setTickData(result);
        setLoading(false);
      }
    } catch (caught) {
      if (mine === generation.current) {
        const failure = watch.describe(caught, {
          exchange: instrument.exchange,
          symbol: instrument.symbol,
          view: "ticks",
        });
        setError(failure.message);
        setLoading(false);
      }
    }
  }, [gateway, instrument, replayActive, watch]);

  const onPanelTicksLoaded = useCallback((next: MarketTicksOutput | null) => {
    setTickData(next);
    if (next !== null) setError(null);
  }, []);

  const activeTickData = replayActive ? null : tickData;
  const signedTrades = useMemo(
    () =>
      activeTickData === null
        ? undefined
        : signTrades(activeTickData.trades, activeTickData.quotes),
    [activeTickData]
  );

  return {
    canLoad,
    error,
    gateway,
    loading,
    loadTicks,
    onPanelTicksLoaded,
    signedTrades,
    tickData: activeTickData,
    tickSize: activeTickData?.minTick ?? null,
  };
};
