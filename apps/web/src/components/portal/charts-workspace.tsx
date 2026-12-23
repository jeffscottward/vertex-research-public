"use client";

import {
  type BacktestGetOutput,
  type BacktestResultSummaryOutput,
  createInitialReplayPaperState,
  futurePaperExpiryFromDte,
  MARKET_BAR_SIZES,
  MARKET_SEC_TYPES,
  MARKET_WHAT_TO_SHOW,
  type MarketBarSize,
  type MarketBarsInput,
  type MarketBarsOutput,
  type MarketSecType,
  replayPaperReducer,
  replayTradesToChartMarkers,
} from "@darkfactory/api";
import { Button, cn, Input, Panel } from "@darkfactory/ui";
import Link from "next/link";
import type { FormEvent, ReactNode } from "react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import {
  analysisTimeZone,
  closeReturns,
  isIntradayBarSize,
  returnHistogram,
  returnStats,
  sessionStats,
} from "../../features/charts/bar-analysis.ts";
import {
  BarReplayControls,
  useBarReplayView,
} from "../../features/charts/bar-replay.tsx";
import {
  type ChartIndicatorKey,
  DEFAULT_CHART_INDICATORS,
  studiesFor,
} from "../../features/charts/chart-indicators.ts";
import {
  aggregateCandles,
  CANDLE_PERIOD_SECONDS,
  type ChartInterval,
  DEFAULT_CHART_INTERVAL,
  INTERVAL_BARS,
  intervalForBars,
  parseIntervalParam,
} from "../../features/charts/chart-intervals.ts";
import {
  ChartToolbar,
  type ChartToolbarOpenInterest,
} from "../../features/charts/chart-toolbar.tsx";
import {
  type FuturesOiBar,
  futuresOiBars,
  futuresOiDaily,
  futuresOiFrom,
  futuresOiMarket,
  futuresOiPane,
} from "../../features/charts/futures-oi.ts";
import {
  BAR_SECONDS,
  barsToDisplayCandles,
  coerceDuration,
  DISPLAY_CANDLE_LIMIT,
  durationOptionsFor,
  type TradeLike,
  tradeMarkers,
} from "../../features/charts/market-bars.ts";
import { ChartRendererBoundary } from "../../features/charts/renderer-host.tsx";
import { ReplayTradingPanel } from "../../features/charts/replay-trading-panel.tsx";
import {
  isLinkableSymbol,
  parseExchangeParam,
  parseSecTypeParam,
  parseSymbolParam,
  withSymbolParam,
} from "../../features/charts/symbol-param.ts";
import type {
  ChartMarker,
  DisplayCandle,
} from "../../features/charts/types.ts";
import { useChartTicks } from "../../features/charts/use-chart-ticks.ts";
import { useOrderflowProfiles } from "../../features/charts/use-orderflow-profiles.ts";
import { useStructureStudies } from "../../features/charts/use-structure-studies.ts";
import {
  createBrowserOpenbbGateway,
  type IvHistoryGateway,
  type OpenbbGateway,
} from "../../features/openbb/gateway.ts";
import type { OrderFlowGateway } from "../../features/order-flow/order-flow-client.ts";
import {
  flowEventsToChartMarkers,
  ORDER_FLOW_MARKER_KINDS,
} from "../../features/order-flow/order-flow-markers.ts";
import {
  createBrowserOptionsChainGateway,
  type OptionsChainGateway,
} from "../../features/stock-detail/options-chain-client.ts";
import { statusTime, TIME_NOT_REPORTED } from "../status-time.ts";
import {
  type BacktestsGateway,
  createBrowserBacktestsGateway,
  describeAgentOpsFailure,
  isOperatorAccessDenied,
  OPERATOR_ACCESS_REQUIRED_TEXT,
} from "./agent-ops-client.tsx";
import { AnchoredVwapBar } from "./anchored-vwap-bar.tsx";
import type {
  AnchoredVwapMode,
  FinraShortsLoadState,
} from "./anchored-vwap-view-model.ts";
import {
  ReturnHistogram,
  ReturnStatsTable,
  SessionTable,
} from "./charts-analysis-panels.tsx";
import { ExpectedMoveBar } from "./expected-move-bar.tsx";
import {
  createBrowserFlowEventsGateway,
  createBrowserFlowSnapshotGateway,
  type FlowEventsGateway,
  type FlowSnapshotGateway,
  isFlowInstrument,
} from "./flow/flow-events-client.ts";
import { FuturesOiPanel } from "./futures-oi-panel.tsx";
import { GammaLevelsBar } from "./gamma-levels-bar.tsx";
import { IvRankHistoryPanel } from "./iv-rank-history-panel.tsx";
import type { JevVerdictGateway } from "./jev-verdict-client.ts";
import { JevVerdictPanel } from "./jev-verdict-panel.tsx";
import {
  createBrowserMarketDataGateway,
  describeMarketDataFailure,
  type MarketDataFailure,
  type MarketDataGateway,
} from "./market-data-client.ts";
import type { OptionsAnalyticsGateway } from "./options-analytics-client.ts";
import { OptionsAnalyticsPanel } from "./options-analytics-panel.tsx";
import {
  type FlowEventsLoadState,
  OrderFlowMarksBar,
} from "./order-flow-marks-bar.tsx";
import { OrderFlowPanel } from "./order-flow-panel.tsx";
import { PaperOrders, type PaperTicketDraft } from "./paper-orders.tsx";
import {
  createBrowserPaperOrdersGateway,
  type PaperOrdersGateway,
} from "./paper-orders-client.ts";
import {
  TerminalSelect,
  TerminalToggleChip,
  tablistNextIndex,
} from "./terminal-controls.tsx";
import { useExpectedMoveView } from "./use-expected-move.ts";
import { useFuturesOi } from "./use-futures-oi.ts";
import {
  type OptionsAnalyticsReport,
  useGammaLevelsView,
} from "./use-gamma-levels.ts";

// Fetch time for a title. A text that is not an ISO time with a zone is shown as sent,
// the same text the Fetched cell shows.
const fetchedTitle = (fetchedAt: string): string => {
  const time = statusTime(fetchedAt);
  return time === TIME_NOT_REPORTED && fetchedAt !== "" ? fetchedAt : time;
};

// KLineCharts loads only in the browser after bars arrive.
const LazyMarketBarsChart = lazy(async () => ({
  default: (await import("../../features/charts/market-chart.tsx"))
    .MarketBarsChart,
}));

export type ChartsForm = Readonly<{
  symbol: string;
  secType: MarketSecType;
  exchange: string;
  currency: string;
  barSize: MarketBarSize;
  duration: string;
  whatToShow: (typeof MARKET_WHAT_TO_SHOW)[number];
  useRTH: boolean;
  contractMonth: string;
}>;

const DEFAULT_CHARTS_FORM: ChartsForm = Object.freeze({
  barSize: "1 day",
  contractMonth: "",
  currency: "USD",
  duration: "1 Y",
  exchange: "SMART",
  secType: "STK",
  symbol: "SPY",
  useRTH: true,
  whatToShow: "TRADES",
});

// IBKR has no TRADES data for forex, so a CASH chart is MIDPOINT only. The value is derived here and
// not written into the form, so the operator's own Data choice is back after a forex chart.
const whatToShowFor = ({
  secType,
  whatToShow,
}: Pick<ChartsForm, "secType" | "whatToShow">): ChartsForm["whatToShow"] =>
  secType === "CASH" ? "MIDPOINT" : whatToShow;

// A forex pair is the base symbol plus the quote currency (EUR.USD); other markets show the symbol.
const marketLabel = ({
  symbol,
  secType,
  currency,
}: Pick<ChartsForm, "symbol" | "secType" | "currency">): string => {
  const base = symbol.trim().toUpperCase();
  return secType === "CASH" ? `${base}.${currency.trim().toUpperCase()}` : base;
};

const buildBarsInput = (form: ChartsForm): MarketBarsInput => {
  const exchange = form.exchange.trim().toUpperCase();
  const contractMonth = form.contractMonth.trim();
  return {
    secType: form.secType,
    symbol: form.symbol.trim().toUpperCase(),
    ...(exchange === "" ? {} : { exchange }),
    barSize: form.barSize,
    currency: form.currency.trim().toUpperCase(),
    duration: form.duration,
    useRTH: form.useRTH,
    whatToShow: whatToShowFor(form),
    ...(form.secType === "FUT" && contractMonth !== ""
      ? { contractMonth }
      : {}),
  };
};

type UrlChart = Readonly<{
  form: ChartsForm;
  interval: ChartInterval;
  error: string | null;
  linked: boolean;
}>;

// `?symbol=`, optional `?secType=CONTFUT&exchange=<EXCH>`, and `?interval=` (1m..1M).
const formFromUrl = (search: string): UrlChart => {
  const interval = parseIntervalParam(search);
  const { barSize, duration } = INTERVAL_BARS[interval];
  const base = { ...DEFAULT_CHARTS_FORM, barSize, duration };
  const param = parseSymbolParam(search);
  if (param.type === "valid") {
    const secType = parseSecTypeParam(search);
    const exchange = parseExchangeParam(search);
    const market =
      secType === "CONTFUT"
        ? { exchange: exchange ?? "CME", secType: "CONTFUT" as const }
        : {};
    return {
      error: null,
      form: { ...base, ...market, symbol: param.symbol },
      interval,
      linked: true,
    };
  }
  return {
    error:
      param.type === "invalid"
        ? `"${param.raw}" is not a valid ticker. Showing ${DEFAULT_CHARTS_FORM.symbol}.`
        : null,
    form: base,
    interval,
    linked: false,
  };
};

// Adds a history entry only when the loaded symbol, market, or interval differs from the URL.
const pushChartUrl = (
  { exchange, secType, symbol }: MarketBarsInput,
  interval: ChartInterval | null
): void => {
  if (!isLinkableSymbol(symbol)) return;
  if (secType !== "STK" && secType !== "CONTFUT") return;
  const { pathname, search } = window.location;
  const params = new URLSearchParams(withSymbolParam(search, symbol));
  if (secType === "CONTFUT" && exchange !== undefined) {
    params.set("secType", "CONTFUT");
    params.set("exchange", exchange);
  } else {
    params.delete("secType");
    params.delete("exchange");
  }
  if (interval === null || interval === DEFAULT_CHART_INTERVAL)
    params.delete("interval");
  else params.set("interval", interval);
  const next = `?${params.toString()}`;
  if (next === search) return;
  window.history.pushState(null, "", `${pathname}${next}`);
};

// Syncs the form with `?symbol=` on demand and on back/forward. After a linked
// symbol loads, scrolls the results into view (the form fills a phone screen).
// A failed linked load or a manual submit cancels the pending scroll.
const useSymbolDeepLink = (
  apply: (form: ChartsForm, interval: ChartInterval) => void,
  load: (input: MarketBarsInput) => Promise<void>,
  barsType: BarsState["type"]
) => {
  const [linkError, setLinkError] = useState<string | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const scrollPending = useRef(false);
  const applyUrlSymbol = useCallback((): ChartsForm => {
    const next = formFromUrl(window.location.search);
    setLinkError(next.error);
    apply(next.form, next.interval);
    scrollPending.current = next.linked;
    return next.form;
  }, [apply]);
  useEffect(() => {
    const chartsPath = window.location.pathname;
    const onPop = () => {
      // Back/forward to another route: leave it to the router.
      if (window.location.pathname !== chartsPath) return;
      void load(buildBarsInput(applyUrlSymbol()));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [applyUrlSymbol, load]);
  useEffect(() => {
    if (barsType === "error") scrollPending.current = false;
    if (!(barsType === "ready" && scrollPending.current)) return;
    scrollPending.current = false;
    resultsRef.current?.scrollIntoView({ block: "start" });
  }, [barsType]);
  const clearLink = useCallback(() => {
    setLinkError(null);
    scrollPending.current = false;
  }, []);
  return { applyUrlSymbol, clearLink, linkError, resultsRef };
};

const LinkError = ({ message }: { readonly message: string | null }) =>
  message === null ? null : (
    <p className="text-sm" data-link-error="" role="alert">
      {message}
    </p>
  );

// SMART routing applies to stocks, IDEALPRO to forex; futures need a venue (CME by default).
const DEFAULT_EXCHANGES = [
  "SMART",
  "CME",
  "CBOT",
  "COMEX",
  "NYMEX",
  "IDEALPRO",
];
const exchangeFor = (secType: MarketSecType, current: string): string => {
  const value = current.trim().toUpperCase();
  const preset = value === "" || DEFAULT_EXCHANGES.includes(value);
  if (secType === "STK") return preset ? "SMART" : current;
  if (secType === "CASH") return preset ? "IDEALPRO" : current;
  return preset ? "CME" : current;
};

type QuickPick = Readonly<{
  label: string;
  market: Pick<ChartsForm, "symbol" | "secType" | "exchange" | "currency">;
}>;

const future = (symbol: string) =>
  ({ currency: "USD", exchange: "CME", secType: "CONTFUT", symbol }) as const;
const stock = (symbol: string) =>
  ({ currency: "USD", exchange: "SMART", secType: "STK", symbol }) as const;
const forex = (symbol: string, currency: string) =>
  ({ currency, exchange: "IDEALPRO", secType: "CASH", symbol }) as const;

// Common markets for the charts picker; a forex pair is base symbol + quote currency.
const QUICK_PICKS: readonly QuickPick[] = [
  { label: "ES (E-mini S&P)", market: future("ES") },
  { label: "NQ (E-mini Nasdaq)", market: future("NQ") },
  { label: "SPY", market: stock("SPY") },
  { label: "QQQ", market: stock("QQQ") },
  { label: "EUR.USD", market: forex("EUR", "USD") },
  { label: "USD.JPY", market: forex("USD", "JPY") },
  { label: "GBP.USD", market: forex("GBP", "USD") },
];

type BarsState =
  | Readonly<{ type: "idle" }>
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; data: MarketBarsOutput }>
  | Readonly<{ type: "error"; failure: MarketDataFailure }>;

type BacktestListState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; rows: BacktestResultSummaryOutput[] }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>;

type TradesState =
  | Readonly<{ type: "none" }>
  | Readonly<{ type: "loading"; id: string }>
  | Readonly<{ type: "ready"; id: string; trades: readonly TradeLike[] }>
  | Readonly<{ type: "error"; id: string; message: string }>;

const NO_MARKERS: readonly ChartMarker[] = Object.freeze([]);
const NO_OI_BARS: readonly FuturesOiBar[] = Object.freeze([]);
const OPEN_INTEREST_DAILY_HINT =
  "Open interest is a daily figure. Choose the 1D interval to see it.";

const SEC_TYPE_LABELS: Readonly<Record<MarketSecType, string>> = {
  CASH: "Forex (CASH)",
  CONTFUT: "Continuous future (CONTFUT)",
  FUT: "Future (FUT)",
  STK: "Stock (STK)",
};
const fieldClass = "space-y-1 text-xs";

const decimals = (value: number): number => {
  const text = String(value);
  const dot = text.indexOf(".");
  return dot < 0 || text.includes("e") ? 0 : text.length - dot - 1;
};

const pricePrecisionFor = (data: MarketBarsOutput): number => {
  return Math.min(
    6,
    Math.max(2, ...data.bars.slice(-200).map((bar) => decimals(bar.c)))
  );
};

const Field = ({
  label,
  controlId,
  children,
}: {
  readonly label: string;
  readonly controlId: string;
  readonly children: ReactNode;
}) => (
  <div className={fieldClass}>
    <label className="block text-muted-foreground" htmlFor={controlId}>
      {label}
    </label>
    {children}
  </div>
);

const BarsForm = ({
  form,
  onChange,
  onSubmit,
  busy,
}: {
  readonly form: ChartsForm;
  readonly onChange: (next: ChartsForm) => void;
  readonly onSubmit: () => void;
  readonly busy: boolean;
}) => {
  const fieldId = useId();
  const durations = durationOptionsFor(form.barSize);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    return onSubmit();
  };
  const changeSecType = (value: string) => {
    const secType = value as MarketSecType;
    return onChange({
      ...form,
      contractMonth: secType === "FUT" ? form.contractMonth : "",
      exchange: exchangeFor(secType, form.exchange),
      secType,
    });
  };
  const changeQuickPick = (value: string) => {
    const pick = QUICK_PICKS.find(({ label }) => label === value);
    return pick === undefined
      ? undefined
      : onChange({
          ...form,
          ...pick.market,
          contractMonth: "",
        });
  };
  const changeBarSize = (value: string) => {
    const barSize = value as MarketBarSize;
    return onChange({
      ...form,
      barSize,
      duration: coerceDuration(barSize, form.duration),
    });
  };
  return (
    <form
      aria-label="Bar request"
      className="flex flex-wrap items-center gap-2"
      onSubmit={submit}
    >
      <label className="sr-only" htmlFor={`${fieldId}-symbol`}>
        Symbol
      </label>
      <Input
        aria-label="Symbol"
        autoCapitalize="characters"
        className="h-8 w-24 font-medium text-xs uppercase"
        id={`${fieldId}-symbol`}
        maxLength={12}
        onChange={(event) => onChange({ ...form, symbol: event.target.value })}
        required
        spellCheck={false}
        value={form.symbol}
      />
      <TerminalSelect
        ariaLabel="Quick pick"
        className="min-w-28"
        onChange={changeQuickPick}
        options={QUICK_PICKS.map((pick) => ({
          label: pick.label,
          value: pick.label,
        }))}
        placeholder="Markets…"
        size="compact"
        value=""
      />
      <Button className="h-8 px-3 text-xs" disabled={busy} type="submit">
        Open
      </Button>
      <details className="open:w-full" data-bar-settings="">
        <summary className="inline-flex h-8 cursor-pointer items-center rounded-md border border-border-strong px-2.5 font-medium text-xs hover:bg-muted">
          Settings
        </summary>
        <div className="mt-2 grid w-full gap-3 rounded-md border border-border-strong bg-popover p-4 text-popover-foreground shadow-md sm:grid-cols-2">
          <Field controlId={`${fieldId}-security-type`} label="Security type">
            <TerminalSelect
              ariaLabel="Security type"
              className="w-full"
              id={`${fieldId}-security-type`}
              onChange={changeSecType}
              options={MARKET_SEC_TYPES.map((value) => ({
                label: SEC_TYPE_LABELS[value],
                value,
              }))}
              value={form.secType}
            />
          </Field>
          <Field controlId={`${fieldId}-exchange`} label="Exchange">
            <Input
              aria-label="Exchange"
              id={`${fieldId}-exchange`}
              maxLength={16}
              onChange={(event) =>
                onChange({ ...form, exchange: event.target.value })
              }
              spellCheck={false}
              value={form.exchange}
            />
          </Field>
          <Field controlId={`${fieldId}-currency`} label="Currency">
            <Input
              aria-label="Currency"
              id={`${fieldId}-currency`}
              maxLength={3}
              onChange={(event) =>
                onChange({ ...form, currency: event.target.value })
              }
              spellCheck={false}
              value={form.currency}
            />
          </Field>
          {form.secType === "FUT" ? (
            <Field
              controlId={`${fieldId}-contract-month`}
              label="Contract month"
            >
              <Input
                aria-label="Contract month"
                id={`${fieldId}-contract-month`}
                inputMode="numeric"
                maxLength={8}
                onChange={(event) =>
                  onChange({ ...form, contractMonth: event.target.value })
                }
                placeholder="YYYYMM"
                value={form.contractMonth}
              />
            </Field>
          ) : null}
          <Field controlId={`${fieldId}-bar-size`} label="Bar size">
            <TerminalSelect
              ariaLabel="Bar size"
              className="w-full"
              id={`${fieldId}-bar-size`}
              onChange={changeBarSize}
              options={MARKET_BAR_SIZES.map((value) => ({
                label: value,
                value,
              }))}
              value={form.barSize}
            />
          </Field>
          <Field controlId={`${fieldId}-duration`} label="Duration">
            <TerminalSelect
              ariaLabel="Duration"
              className="w-full"
              id={`${fieldId}-duration`}
              onChange={(value) => onChange({ ...form, duration: value })}
              options={durations.map((value) => ({
                label: value,
                value,
              }))}
              value={form.duration}
            />
          </Field>
          <Field controlId={`${fieldId}-data`} label="Data">
            <TerminalSelect
              ariaLabel="Data"
              className="w-full"
              id={`${fieldId}-data`}
              onChange={(value) =>
                onChange({
                  ...form,
                  whatToShow: value as ChartsForm["whatToShow"],
                })
              }
              options={(form.secType === "CASH"
                ? (["MIDPOINT"] as const)
                : MARKET_WHAT_TO_SHOW
              ).map((value) => ({
                label: value,
                value,
              }))}
              value={whatToShowFor(form)}
            />
          </Field>
          <div className="flex items-end">
            <TerminalToggleChip
              checked={form.useRTH}
              label="Regular trading hours only"
              onChange={(checked) => onChange({ ...form, useRTH: checked })}
              size="default"
            />
          </div>
        </div>
      </details>
    </form>
  );
};

const formatAge = (seconds: number): string => `${seconds} s`;

const SourceSummary = ({
  data,
  dropped,
  skipped,
}: {
  readonly data: MarketBarsOutput;
  readonly dropped: number;
  readonly skipped: number;
}) => {
  const { contract, cache } = data;
  return (
    <div className="space-y-1">
      <dl
        className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs"
        data-market-source={data.source}
      >
        <dt className="text-muted-foreground">Source</dt>
        <dd>IBKR Gateway</dd>
        <dt className="text-muted-foreground">Contract</dt>
        <dd className="font-mono">
          {[
            contract.localSymbol,
            contract.longName,
            `conId ${contract.conId}`,
            contract.exchange,
            contract.currency,
            contract.lastTradeDateOrContractMonth,
          ]
            .filter((part) => part !== null && part !== "")
            .join(" · ")}
        </dd>
        <dt className="text-muted-foreground">As of</dt>
        {data.asOf === null ? (
          <dd
            className="font-mono"
            data-as-of="not-reported"
            title={`IBKR Gateway sent no as-of time; fetched ${fetchedTitle(data.fetchedAt)}`}
          >
            not reported by source
          </dd>
        ) : (
          <dd className="font-mono">{data.asOf}</dd>
        )}
        <dt className="text-muted-foreground">Fetched</dt>
        <dd className="font-mono">{data.fetchedAt}</dd>
        <dt className="text-muted-foreground">Cache</dt>
        <dd
          className="font-mono"
          data-cache-hit={String(cache.hit)}
          data-cache-stale={String(cache.stale)}
        >
          {cache.hit ? "hit" : "miss"} · age {formatAge(cache.ageSeconds)} · TTL{" "}
          {formatAge(cache.ttlSeconds)} · {cache.stale ? "stale" : "fresh"}
        </dd>
        <dt className="text-muted-foreground">Bars</dt>
        <dd className="font-mono" data-bar-count={data.count}>
          {data.count}
        </dd>
      </dl>
      {dropped > 0 ? (
        <p className="text-muted-foreground text-xs" role="status">
          Chart shows the last {DISPLAY_CANDLE_LIMIT} of {data.bars.length}{" "}
          bars.
        </p>
      ) : null}
      {skipped > 0 ? (
        <p className="text-muted-foreground text-xs" role="status">
          {skipped} bars with invalid or repeated values left out of the chart.
        </p>
      ) : null}
    </div>
  );
};

const Analysis = ({ data }: { readonly data: MarketBarsOutput }) => {
  const barSize = data.request.barSize;
  const intraday = isIntradayBarSize(barSize);
  const zone = analysisTimeZone(barSize, data.contract.timeZoneId);
  const returns = useMemo(() => closeReturns(data.bars), [data.bars]);
  const values = useMemo(() => returns.map((row) => row.r), [returns]);
  const stats = useMemo(() => returnStats(values), [values]);
  const bins = useMemo(() => returnHistogram(values), [values]);
  const weekdays = useMemo(
    () => sessionStats(returns, "weekday", zone),
    [returns, zone]
  );
  const hours = useMemo(
    () => (intraday ? sessionStats(returns, "hour", zone) : []),
    [returns, intraday, zone]
  );
  return (
    <div className="space-y-5">
      <ReturnStatsTable stats={stats} />
      <ReturnHistogram bins={bins} />
      <div className="grid gap-4 lg:grid-cols-2">
        <SessionTable
          keyLabel="Weekday"
          kind="weekday"
          rows={weekdays}
          title={`By weekday (${zone})`}
        />
        {intraday ? (
          <SessionTable
            keyLabel="Hour"
            kind="hour"
            rows={hours}
            title={`By hour (${zone})`}
          />
        ) : null}
      </div>
    </div>
  );
};

// The open-interest view of the loaded request (not of the form) over the candles the chart
// shows: during a bar replay nothing after the replay position is drawn or listed. The checkbox
// state is page state like the Volume checkbox (not stored across reloads).
const useOpenInterestView = (
  gateway: Pick<OpenbbGateway, "macro">,
  data: MarketBarsOutput | null,
  merged: boolean,
  candles: readonly DisplayCandle[]
) => {
  const [checked, setChecked] = useState(true);
  const market = data === null ? null : futuresOiMarket(data.request);
  const daily = data !== null && futuresOiDaily(data.request.barSize, merged);
  const from = useMemo(() => futuresOiFrom(candles), [candles]);
  const state = useFuturesOi({
    enabled: daily && checked,
    from,
    gateway,
    market,
  });
  const series = state.type === "ready" ? state.series : null;
  const bars = useMemo(
    () =>
      series === null
        ? NO_OI_BARS
        : futuresOiBars(candles, series.points, series.firstDate),
    [candles, series]
  );
  const pane = useMemo(() => futuresOiPane(bars), [bars]);
  const control = useMemo(
    (): ChartToolbarOpenInterest | null =>
      market === null
        ? null
        : {
            checked,
            disabled: !daily,
            hint: daily ? null : OPEN_INTEREST_DAILY_HINT,
            onChange: setChecked,
          },
    [checked, daily, market]
  );
  return { bars, control, market, pane, state };
};

export interface ChartsWorkspaceProps {
  readonly autoLoad?: boolean;
  readonly backtests?: BacktestsGateway;
  readonly flowEvents?: FlowEventsGateway;
  readonly flowSnapshot?: FlowSnapshotGateway;
  /** Isolated guest session: skips operator-only backtests list and hides JEV verdict panel. */
  readonly guestMode?: boolean;
  readonly ivHistory?: IvHistoryGateway;
  readonly jevVerdict?: JevVerdictGateway;
  readonly marketData?: MarketDataGateway;
  // Reads stored CME open-interest (daily futures) and FINRA short interest (STK equities only).
  readonly openbb?: Pick<OpenbbGateway, "macro"> &
    Partial<Pick<OpenbbGateway, "shorts">>;
  readonly optionsAnalytics?: OptionsAnalyticsGateway;
  readonly optionsChain?: Pick<OptionsChainGateway, "expectedMove">;
  readonly orderFlow?: OrderFlowGateway;
  readonly paperOrders?: PaperOrdersGateway;
}

export const ChartsWorkspace = ({
  marketData: suppliedMarketData,
  optionsAnalytics,
  optionsChain: suppliedOptionsChain,
  jevVerdict,
  ivHistory,
  orderFlow,
  paperOrders: suppliedPaperOrders,
  flowEvents: suppliedFlowEvents,
  flowSnapshot: suppliedFlowSnapshot,
  backtests: suppliedBacktests,
  openbb: suppliedOpenbb,
  autoLoad = true,
  guestMode = false,
}: ChartsWorkspaceProps) => {
  const backtestSelectId = useId();
  const [marketData] = useState(
    () => suppliedMarketData ?? createBrowserMarketDataGateway()
  );
  const [backtests] = useState(
    () => suppliedBacktests ?? createBrowserBacktestsGateway()
  );
  const [openbb] = useState(
    () => suppliedOpenbb ?? createBrowserOpenbbGateway()
  );
  const [paperOrders] = useState(
    () => suppliedPaperOrders ?? createBrowserPaperOrdersGateway()
  );
  const [paperDrawerOpen, setPaperDrawerOpen] = useState(false);
  const [paperDraft, setPaperDraft] = useState<PaperTicketDraft | null>(null);
  const [replayPaper, dispatchReplayPaper] = useReducer(
    replayPaperReducer,
    "",
    createInitialReplayPaperState
  );
  const [flowEvents] = useState(
    () => suppliedFlowEvents ?? createBrowserFlowEventsGateway()
  );
  const [flowSnapshot] = useState(
    () => suppliedFlowSnapshot ?? createBrowserFlowSnapshotGateway()
  );
  const [optionsChain] = useState(
    () => suppliedOptionsChain ?? createBrowserOptionsChainGateway()
  );
  const [form, setForm] = useState<ChartsForm>(DEFAULT_CHARTS_FORM);
  // Null when the settings request a bar size and duration no interval button matches.
  const [interval, setInterval] = useState<ChartInterval | null>(
    DEFAULT_CHART_INTERVAL
  );
  const [bars, setBars] = useState<BarsState>({ type: "idle" });
  const [volume, setVolume] = useState(true);
  const [indicators, setIndicators] = useState<readonly ChartIndicatorKey[]>(
    DEFAULT_CHART_INDICATORS
  );
  const [avwapMode, setAvwapMode] = useState<AnchoredVwapMode>("ytd");
  const [avwapCustomDate, setAvwapCustomDate] = useState("");
  const [finraShorts, setFinraShorts] = useState<FinraShortsLoadState>({
    type: "non-equity",
  });
  const [showFlowMarks, setShowFlowMarks] = useState(true);
  const [flowEventsState, setFlowEventsState] = useState<FlowEventsLoadState>({
    type: "idle",
  });
  const [analyticsReport, setAnalyticsReport] =
    useState<OptionsAnalyticsReport | null>(null);
  type ChartsDockTab =
    | "order-flow"
    | "return-analysis"
    | "options-analytics"
    | "iv-rank"
    | "jev-verdict"
    | "futures-oi";
  const [dockTab, setDockTab] = useState<ChartsDockTab>("order-flow");
  const [backtestList, setBacktestList] = useState<BacktestListState>({
    type: "loading",
  });
  const [trades, setTrades] = useState<TradesState>({ type: "none" });
  const generation = useRef(0);
  const tradesGeneration = useRef(0);
  const flowEventsGeneration = useRef(0);
  const started = useRef(false);
  // False once the page is gone: a load that settles later sets no state.
  // StrictMode runs this effect's cleanup and setup again (refs are kept): the
  // second setup sets it back, so the loads that `started` lets run only once
  // still show their result.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(
    async (input: MarketBarsInput) => {
      const mine = ++generation.current;
      setBars({ type: "loading" });
      // Each load sets its success state outside the `try`, so an error of
      // that update is never shown as a failed load.
      let data: MarketBarsOutput;
      try {
        data = await marketData.bars(input);
      } catch (error) {
        if (mounted.current && mine === generation.current)
          setBars({ failure: describeMarketDataFailure(error), type: "error" });
        return;
      }
      if (mounted.current && mine === generation.current)
        setBars({ data, type: "ready" });
    },
    [marketData]
  );

  const applyUrl = useCallback(
    (next: ChartsForm, nextInterval: ChartInterval) => {
      setForm(next);
      setInterval(nextInterval);
    },
    []
  );
  const { linkError, clearLink, applyUrlSymbol, resultsRef } =
    useSymbolDeepLink(applyUrl, load, bars.type);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const initial = applyUrlSymbol();
    if (autoLoad) void load(buildBarsInput(initial));
    if (guestMode) return;
    return void (async () => {
      let rows: BacktestResultSummaryOutput[];
      try {
        rows = await backtests.list();
      } catch (error) {
        if (mounted.current)
          setBacktestList(
            isOperatorAccessDenied(error)
              ? { type: "forbidden" }
              : { message: describeAgentOpsFailure(error), type: "error" }
          );
        return;
      }
      if (mounted.current) setBacktestList({ rows, type: "ready" });
    })();
  }, [applyUrlSymbol, autoLoad, backtests, guestMode, load]);

  const submit = useCallback(() => {
    const input = buildBarsInput(form);
    // Keep 1W/1M (daily bars, merged) when the settings still request daily bars.
    const kept =
      interval !== null &&
      INTERVAL_BARS[interval].barSize === form.barSize &&
      INTERVAL_BARS[interval].duration === form.duration
        ? interval
        : intervalForBars(form.barSize, form.duration);
    setInterval(kept);
    clearLink();
    pushChartUrl(input, kept);
    void load(input);
  }, [clearLink, form, interval, load]);

  const chooseInterval = useCallback(
    (next: ChartInterval) => {
      const { barSize, duration } = INTERVAL_BARS[next];
      const nextForm = { ...form, barSize, duration };
      const input = buildBarsInput(nextForm);
      setForm(nextForm);
      setInterval(next);
      clearLink();
      pushChartUrl(input, next);
      void load(input);
    },
    [clearLink, form, load]
  );

  const chooseBacktest = useCallback(
    async (id: string) => {
      const mine = ++tradesGeneration.current;
      if (id === "") {
        setTrades({ type: "none" });
        return;
      }
      setTrades({ id, type: "loading" });
      let detail: BacktestGetOutput;
      try {
        detail = await backtests.get(id);
      } catch (error) {
        if (mounted.current && mine === tradesGeneration.current)
          setTrades({
            id,
            message: describeAgentOpsFailure(error),
            type: "error",
          });
        return;
      }
      if (mounted.current && mine === tradesGeneration.current)
        setTrades({ id, trades: detail.backtest.trades, type: "ready" });
    },
    [backtests]
  );

  const data = bars.type === "ready" ? bars.data : null;
  // 1W/1M merge daily bars into week or month candles.
  const requested =
    interval === null ? null : INTERVAL_BARS[interval].aggregate;
  const aggregate =
    data === null || data.request.barSize !== "1 day" ? null : requested;
  const display = useMemo(() => {
    if (data === null) return null;
    const result = barsToDisplayCandles(data.bars);
    return aggregate === null
      ? result
      : { ...result, candles: aggregateCandles(result.candles, aggregate) };
  }, [data, aggregate]);
  const studies = useMemo(
    () => studiesFor(volume, indicators),
    [volume, indicators]
  );
  const barSeconds =
    data === null
      ? 0
      : aggregate === null
        ? BAR_SECONDS[data.request.barSize]
        : CANDLE_PERIOD_SECONDS[aggregate];
  useEffect(() => {
    const mine = ++flowEventsGeneration.current;
    if (!showFlowMarks || data === null || display === null) {
      setFlowEventsState({ type: "idle" });
      return;
    }
    const firstCandle = display.candles[0];
    const lastCandle = display.candles.at(-1);
    if (firstCandle === undefined || lastCandle === undefined) {
      setFlowEventsState({ type: "idle" });
      return;
    }
    const { secType, symbol } = data.request;
    if (!isFlowInstrument(symbol, secType)) {
      setFlowEventsState({
        secType,
        symbol,
        type: "unsupported",
      });
      return;
    }
    setFlowEventsState({ type: "loading" });
    void (async () => {
      try {
        const output = await flowEvents.events({
          from: new Date(firstCandle.timestamp).toISOString(),
          kinds: [...ORDER_FLOW_MARKER_KINDS],
          symbol,
          to: new Date(lastCandle.timestamp + barSeconds * 1000).toISOString(),
        });
        if (mine === flowEventsGeneration.current)
          setFlowEventsState({
            events: output.events,
            truncated: output.truncated,
            type: "ready",
          });
      } catch (error) {
        if (mine === flowEventsGeneration.current)
          setFlowEventsState(
            isOperatorAccessDenied(error)
              ? { type: "forbidden" }
              : { message: describeAgentOpsFailure(error), type: "error" }
          );
      }
    })();
    return () => {
      flowEventsGeneration.current += 1;
    };
  }, [showFlowMarks, data, display, barSeconds, flowEvents]);
  const overlay = useMemo(() => {
    if (trades.type !== "ready" || data === null || display === null)
      return null;
    return tradeMarkers(
      trades.trades,
      display.candles,
      // A merged candle covers its whole week or month.
      barSeconds,
      [data.request.symbol, data.contract.localSymbol]
    );
  }, [trades, data, display, barSeconds]);
  const flowMarkerOverlay = useMemo(() => {
    if (
      !showFlowMarks ||
      flowEventsState.type !== "ready" ||
      data === null ||
      display === null
    )
      return null;
    return flowEventsToChartMarkers(
      flowEventsState.events,
      display.candles,
      barSeconds
    );
  }, [showFlowMarks, flowEventsState, data, display, barSeconds]);
  const replayMarkers = useMemo(
    () => replayTradesToChartMarkers(replayPaper),
    [replayPaper]
  );
  const allMarkers = useMemo(
    () => [
      ...(overlay?.markers ?? NO_MARKERS),
      ...(flowMarkerOverlay?.markers ?? NO_MARKERS),
      ...replayMarkers,
    ],
    [overlay, flowMarkerOverlay, replayMarkers]
  );
  const {
    candles: replayCandles,
    dispatch: replayDispatch,
    label: replayLabel,
    markers,
    state: replay,
  } = useBarReplayView(display, allMarkers);
  const selectedBacktest = trades.type === "none" ? "" : trades.id;

  const oi = useOpenInterestView(
    openbb,
    data,
    aggregate !== null,
    replayCandles
  );
  const expectedMove = useExpectedMoveView({
    candles: replayCandles,
    currency: data?.request.currency ?? null,
    gateway: optionsChain,
    replayActive: replay.active,
    secType: data?.request.secType ?? null,
    symbol: data?.request.symbol ?? null,
  });
  const analyticsEligible =
    data !== null &&
    data.request.secType === "STK" &&
    data.request.currency === "USD";
  useEffect(() => {
    if (!analyticsEligible) setAnalyticsReport(null);
  }, [analyticsEligible]);
  const gammaLevels = useGammaLevelsView({
    analyticsReport,
    currency: data?.request.currency ?? null,
    flowSnapshot,
    replayActive: replay.active,
    secType: data?.request.secType ?? null,
    symbol: data?.request.symbol ?? null,
  });
  const shortsSymbol =
    data !== null && data.request.secType === "STK"
      ? data.request.symbol
      : null;
  useEffect(() => {
    if (shortsSymbol === null) {
      setFinraShorts({ type: "non-equity" });
      return;
    }
    const fetchShorts = openbb.shorts;
    if (fetchShorts === undefined) {
      setFinraShorts({
        data: {
          from: "",
          ftd: [],
          otcWeekly: [],
          shortInterest: [],
          shortVolume: [],
          symbol: shortsSymbol,
        },
        type: "ready",
      });
      return;
    }
    let cancelled = false;
    setFinraShorts({ type: "loading" });
    void fetchShorts(shortsSymbol, 120).then(
      (output) => {
        if (!cancelled) setFinraShorts({ data: output, type: "ready" });
      },
      (error: unknown) => {
        if (!cancelled) {
          setFinraShorts({
            message: describeAgentOpsFailure(error),
            type: "error",
          });
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [openbb, shortsSymbol]);

  const shown = marketLabel(data?.request ?? form);
  const [orderflowProfiles, setOrderflowProfiles] = useOrderflowProfiles(shown);
  const [structureStudies, setStructureStudies] = useStructureStudies(shown);
  const tickInstrument = useMemo(
    () =>
      data === null
        ? null
        : {
            contractMonth: data.request.contractMonth,
            currency: data.request.currency,
            exchange: data.request.exchange,
            secType: data.request.secType,
            symbol: data.request.symbol,
          },
    [data]
  );
  const chartTicks = useChartTicks({
    gateway: orderFlow,
    instrument: tickInstrument,
    replayActive: replay.active,
  });
  const activeIntervalKey = interval ?? form.barSize;
  const activeReplayBar = replay.active ? replayCandles.at(-1) : undefined;
  useEffect(() => {
    dispatchReplayPaper({ symbol: shown, type: "reset" });
  }, [shown, activeIntervalKey, replay.active]);
  useEffect(() => {
    if (activeReplayBar === undefined) return;
    dispatchReplayPaper({
      spot: activeReplayBar.close,
      timestamp: activeReplayBar.timestamp,
      type: "sync-bar",
    });
  }, [activeReplayBar]);
  const stockLink =
    data !== null && data.request.secType === "STK"
      ? data.request.symbol
      : null;
  const isUsdStock =
    data !== null &&
    data.request.secType === "STK" &&
    data.request.currency === "USD";
  const hasOrderFlow = data !== null && data.request.secType !== "CASH";
  const hasFuturesOi = data !== null && oi.market !== null;

  const dockTabs: readonly Readonly<{ id: ChartsDockTab; label: string }>[] =
    data === null
      ? []
      : [
          ...(hasOrderFlow
            ? [{ id: "order-flow" as const, label: "Order flow" }]
            : []),
          { id: "return-analysis" as const, label: "Return analysis" },
          ...(isUsdStock
            ? [
                {
                  id: "options-analytics" as const,
                  label: "Options analytics",
                },
                { id: "iv-rank" as const, label: "IV rank" },
                ...(guestMode
                  ? []
                  : [{ id: "jev-verdict" as const, label: "JEV verdict" }]),
              ]
            : []),
          ...(hasFuturesOi
            ? [{ id: "futures-oi" as const, label: "Futures OI" }]
            : []),
        ];
  const activeDockTab: ChartsDockTab | null =
    dockTabs.find((tab) => tab.id === dockTab)?.id ?? dockTabs[0]?.id ?? null;

  return (
    <div className="space-y-4">
      <Panel
        actions={
          <>
            <BarsForm
              busy={bars.type === "loading"}
              form={form}
              onChange={setForm}
              onSubmit={submit}
            />
            {stockLink === null ? null : (
              <Link
                className="inline-flex h-8 items-center rounded-md border border-border bg-card px-2.5 font-medium text-xs hover:bg-muted"
                href={`/stock/${encodeURIComponent(stockLink)}`}
                prefetch={false}
              >
                Options chain
              </Link>
            )}
            {guestMode ? null : (
              <Button
                aria-expanded={paperDrawerOpen}
                className="h-8 border-[var(--vx-viz-gold-accent)]/70 bg-[var(--vx-viz-gold-accent)]/15 px-2.5 text-foreground text-xs hover:bg-[var(--vx-viz-gold-accent)]/25"
                onClick={() => {
                  setPaperDrawerOpen((open) => {
                    const next = !open;
                    if (next && paperDraft === null) {
                      setPaperDraft({
                        expiry: futurePaperExpiryFromDte(30),
                        limitPrice: "",
                        mode: "single",
                        quantity: "1",
                        right: "C",
                        side: "BUY",
                        strike: "",
                        symbol: shown,
                      });
                    }
                    return next;
                  });
                }}
                type="button"
                variant="outline"
              >
                Trade (Paper)
              </Button>
            )}
          </>
        }
        data-chart-panel=""
        description="IBKR historical bars. The symbol and interval stay in the URL."
        flush
        title={`${shown} · ${interval ?? form.barSize}`}
      >
        <div className="space-y-2">
          <div className="space-y-2 border-border border-b px-3 py-2 sm:px-4">
            <LinkError message={linkError} />
            <ChartToolbar
              indicators={indicators}
              interval={interval}
              onIndicators={setIndicators}
              onInterval={chooseInterval}
              onProfiles={setOrderflowProfiles}
              onStructureStudies={setStructureStudies}
              onVolume={setVolume}
              profiles={orderflowProfiles}
              structureStudies={structureStudies}
              volume={volume}
              {...(oi.control === null ? {} : { openInterest: oi.control })}
            >
              {guestMode ? null : (
                <div className="flex items-center gap-1.5 text-xs">
                  <label
                    className="whitespace-nowrap text-muted-foreground"
                    htmlFor={backtestSelectId}
                  >
                    Backtest trades
                  </label>
                  {backtestList.type === "forbidden" ? (
                    <span className="block text-xs" role="status">
                      {OPERATOR_ACCESS_REQUIRED_TEXT}
                    </span>
                  ) : backtestList.type === "error" ? (
                    <span className="block text-xs" role="status">
                      {backtestList.message}
                    </span>
                  ) : (
                    <TerminalSelect
                      ariaLabel="Backtest trades"
                      className="max-w-44"
                      disabled={backtestList.type === "loading"}
                      id={backtestSelectId}
                      onChange={(value) => void chooseBacktest(value)}
                      options={[
                        { label: "None", value: "" },
                        ...(backtestList.type === "ready"
                          ? backtestList.rows.map((row) => ({
                              label: `${row.strategy} · ${row.instruments} · ${row.periodStart} to ${row.periodEnd}`,
                              value: row.id,
                            }))
                          : []),
                      ]}
                      size="compact"
                      value={selectedBacktest}
                    />
                  )}
                </div>
              )}
              <TerminalToggleChip
                checked={showFlowMarks}
                inputDataAttrs={{ "data-flow-marks-toggle": "" }}
                label="Order-flow marks"
                onChange={setShowFlowMarks}
              />
              {expectedMove.eligible ? (
                <TerminalToggleChip
                  checked={expectedMove.enabled}
                  inputDataAttrs={{ "data-expected-move-toggle": "" }}
                  label="Expected move"
                  onChange={expectedMove.setEnabled}
                />
              ) : null}
              {gammaLevels.eligible ? (
                <TerminalToggleChip
                  checked={gammaLevels.enabled}
                  inputDataAttrs={{ "data-gamma-levels-toggle": "" }}
                  label="Gamma levels"
                  onChange={gammaLevels.setEnabled}
                />
              ) : null}
            </ChartToolbar>
            {trades.type === "loading" ? (
              <p aria-busy="true" className="text-muted-foreground text-xs">
                Loading trades…
              </p>
            ) : null}
            {trades.type === "error" ? (
              <p className="text-xs" role="alert">
                {trades.message}
              </p>
            ) : null}
            {overlay === null ? null : (
              <p
                className="font-mono text-muted-foreground text-xs"
                data-marker-summary=""
                role="status"
              >
                Trade markers: {overlay.shown} shown · {overlay.outside} outside
                loaded bars
                {overlay.otherSymbol > 0
                  ? ` · ${overlay.otherSymbol} trades for other symbols skipped`
                  : ""}
              </p>
            )}
            {bars.type === "loading" ? (
              <p aria-busy="true" className="text-muted-foreground text-sm">
                Loading bars…
              </p>
            ) : bars.type === "error" ? (
              <div
                className="space-y-1 rounded-md border border-border p-4"
                data-error-code={bars.failure.code}
                role="alert"
              >
                <p className="font-mono text-sm">{bars.failure.code}</p>
                <p className="text-sm">{bars.failure.message}</p>
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 items-start xl:grid-cols-[minmax(0,1fr)_21rem]">
            <div className="min-w-0">
              {data !== null && display !== null ? (
                <div
                  className="space-y-2 pb-3"
                  data-chart-results=""
                  ref={resultsRef}
                >
                  {display.candles.length === 0 ? (
                    <p className="px-4 py-3 text-muted-foreground text-sm">
                      No bars returned.
                    </p>
                  ) : (
                    <ChartRendererBoundary>
                      <Suspense
                        fallback={
                          <p className="px-4 py-3 text-muted-foreground text-xs">
                            Loading chart…
                          </p>
                        }
                      >
                        <LazyMarketBarsChart
                          barSeconds={barSeconds}
                          candles={replayCandles}
                          expectedMove={expectedMove.cone}
                          gammaLevels={gammaLevels.overlay}
                          label={`${data.contract.localSymbol} ${interval ?? data.request.barSize} bars`}
                          markers={markers}
                          onLoadTicks={
                            chartTicks.canLoad
                              ? () => {
                                  void chartTicks.loadTicks();
                                }
                              : undefined
                          }
                          orderflowProfiles={orderflowProfiles}
                          pricePrecision={pricePrecisionFor(data)}
                          seriesPane={oi.pane}
                          signedTrades={chartTicks.signedTrades}
                          structureStudies={structureStudies}
                          studies={studies}
                          symbol={data.contract.localSymbol}
                          tickSize={chartTicks.tickSize}
                          ticksError={chartTicks.error}
                          ticksLoading={chartTicks.loading}
                        />
                      </Suspense>
                      <div className="space-y-2 px-3 sm:px-4">
                        <BarReplayControls
                          dispatch={replayDispatch}
                          label={replayLabel}
                          state={replay}
                          total={display.candles.length}
                        />
                        {replay.active ? (
                          <ReplayTradingPanel
                            dispatch={dispatchReplayPaper}
                            onLoadTicket={(draft) => {
                              setPaperDraft(draft);
                              setPaperDrawerOpen(true);
                            }}
                            secType={data.request.secType}
                            state={replayPaper}
                            symbol={data.request.symbol}
                          />
                        ) : null}
                      </div>
                    </ChartRendererBoundary>
                  )}
                </div>
              ) : null}
            </div>
            <aside
              aria-label="Chart inspector"
              className="space-y-3 border-border border-t p-3 xl:border-t-0 xl:border-l"
              data-chart-inspector=""
            >
              {gammaLevels.eligible && data !== null ? (
                <GammaLevelsBar
                  enabled={gammaLevels.enabled}
                  onRetry={gammaLevels.onRetry}
                  priceDigits={pricePrecisionFor(data)}
                  replayActive={replay.active}
                  state={gammaLevels.state}
                />
              ) : null}
              <OrderFlowMarksBar
                enabled={showFlowMarks}
                priceDigits={data === null ? 2 : pricePrecisionFor(data)}
                state={flowEventsState}
                summary={flowMarkerOverlay}
              />
              {expectedMove.eligible ? (
                <ExpectedMoveBar
                  enabled={expectedMove.enabled}
                  expiries={expectedMove.expiries}
                  horizonScale={expectedMove.horizonScale}
                  onExpiry={expectedMove.onExpiry}
                  onRetry={expectedMove.onRetry}
                  priceDigits={data === null ? 2 : pricePrecisionFor(data)}
                  replayActive={replay.active}
                  selectedExpiry={expectedMove.selectedExpiry}
                  state={expectedMove.state}
                />
              ) : null}
              {data === null ? null : (
                <AnchoredVwapBar
                  bars={replayCandles}
                  customDate={avwapCustomDate}
                  mode={avwapMode}
                  onCustomDate={setAvwapCustomDate}
                  onMode={setAvwapMode}
                  priceDigits={pricePrecisionFor(data)}
                  shortsState={finraShorts}
                  symbol={data.request.symbol}
                  timeZone={
                    isIntradayBarSize(data.request.barSize)
                      ? "America/New_York"
                      : "UTC"
                  }
                />
              )}
              {data !== null && display !== null ? (
                <div className="rounded-md border border-border bg-background/60 p-2.5">
                  <SourceSummary
                    data={data}
                    dropped={display.dropped}
                    skipped={display.skipped}
                  />
                </div>
              ) : null}
            </aside>
          </div>
        </div>
      </Panel>
      {paperDrawerOpen ? (
        <Panel
          data-chart-paper-drawer=""
          description="Isolated PostgreSQL paper trading ticket pre-filled from this chart (no IBKR connection)."
          title={`Trade (Paper) · ${shown}`}
        >
          <PaperOrders gateway={paperOrders} initialDraft={paperDraft} />
        </Panel>
      ) : null}
      {data === null || activeDockTab === null ? null : (
        <section className="space-y-3" data-charts-dock="">
          <div
            aria-label="Chart analysis views"
            className="flex flex-wrap items-center gap-1 border-border border-b"
            onKeyDown={(event) => {
              const current = dockTabs.findIndex(
                (tab) => tab.id === activeDockTab
              );
              const next = tablistNextIndex(
                current,
                dockTabs.length,
                event.key
              );
              if (next === null) return;
              const target = dockTabs[next];
              if (target === undefined) return;
              event.preventDefault();
              setDockTab(target.id);
              document.getElementById(`charts-dock-tab-${target.id}`)?.focus();
            }}
            role="tablist"
          >
            {dockTabs.map((tab) => {
              const selected = tab.id === activeDockTab;
              return (
                <button
                  aria-controls={`charts-dock-panel-${tab.id}`}
                  aria-selected={selected}
                  className={cn(
                    "-mb-px inline-flex min-h-11 items-center border-b-2 px-3.5 font-medium text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    selected
                      ? "border-[var(--vx-viz-gold-accent)] text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  )}
                  data-charts-dock-tab={tab.id}
                  id={`charts-dock-tab-${tab.id}`}
                  key={tab.id}
                  onClick={() => setDockTab(tab.id)}
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  type="button"
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          {hasOrderFlow ? (
            <div
              aria-labelledby="charts-dock-tab-order-flow"
              data-charts-dock-panel="order-flow"
              hidden={activeDockTab !== "order-flow"}
              id="charts-dock-panel-order-flow"
              role="tabpanel"
            >
              <OrderFlowPanel
                externalTicks={chartTicks.tickData}
                gateway={chartTicks.gateway}
                instrument={{
                  contractMonth: data.request.contractMonth,
                  currency: data.request.currency,
                  exchange: data.request.exchange,
                  secType: data.request.secType,
                  symbol: data.request.symbol,
                }}
                key={`${data.request.symbol}|${data.request.secType}|${data.request.exchange}|${data.request.currency}|${data.request.contractMonth ?? ""}`}
                marketData={marketData}
                onTicksLoaded={chartTicks.onPanelTicksLoaded}
                storedEvents={
                  flowEventsState.type === "ready"
                    ? flowEventsState.events
                    : undefined
                }
                timeZoneId={data.contract.timeZoneId}
              />
            </div>
          ) : null}
          <div
            aria-labelledby="charts-dock-tab-return-analysis"
            data-charts-dock-panel="return-analysis"
            hidden={activeDockTab !== "return-analysis"}
            id="charts-dock-panel-return-analysis"
            role="tabpanel"
          >
            <Panel data-return-analysis="" title="Return analysis">
              <Analysis data={data} />
            </Panel>
          </div>
          {isUsdStock ? (
            <>
              {/* Mounted while hidden so onReport always feeds GammaLevelsBar on load. */}
              <div
                aria-labelledby="charts-dock-tab-options-analytics"
                data-charts-dock-panel="options-analytics"
                hidden={activeDockTab !== "options-analytics"}
                id="charts-dock-panel-options-analytics"
                role="tabpanel"
              >
                <OptionsAnalyticsPanel
                  gateway={optionsAnalytics}
                  onReport={setAnalyticsReport}
                  symbol={data.request.symbol}
                />
              </div>
              <div
                aria-labelledby="charts-dock-tab-iv-rank"
                data-charts-dock-panel="iv-rank"
                hidden={activeDockTab !== "iv-rank"}
                id="charts-dock-panel-iv-rank"
                role="tabpanel"
              >
                <IvRankHistoryPanel
                  gateway={ivHistory}
                  symbol={data.request.symbol}
                />
              </div>
              {guestMode ? null : (
                <div
                  aria-labelledby="charts-dock-tab-jev-verdict"
                  data-charts-dock-panel="jev-verdict"
                  hidden={activeDockTab !== "jev-verdict"}
                  id="charts-dock-panel-jev-verdict"
                  role="tabpanel"
                >
                  <JevVerdictPanel
                    gateway={jevVerdict}
                    symbol={data.request.symbol}
                  />
                </div>
              )}
            </>
          ) : null}
          {hasFuturesOi && oi.market !== null ? (
            <div
              aria-labelledby="charts-dock-tab-futures-oi"
              data-charts-dock-panel="futures-oi"
              hidden={activeDockTab !== "futures-oi"}
              id="charts-dock-panel-futures-oi"
              role="tabpanel"
            >
              <FuturesOiPanel
                bars={oi.bars}
                candles={replayCandles}
                market={oi.market}
                state={oi.state}
              />
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
};
