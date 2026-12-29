"use client";

import {
  computeOptionsExpectedMove,
  OPTIONS_CHAIN_SOURCE_LABELS,
  type OptionsChainOutput,
  type OptionsChainSourceStatus,
  type OptionsExpectedMoveInput,
  type OptionsExpectedMoveOutput,
} from "@darkfactory/api";
import { Button, cn, Panel, StatCard } from "@darkfactory/ui";
import type { MouseEvent } from "react";
import { useEffect, useId, useMemo, useState } from "react";

import type { ExpectedMoveLoadState } from "../../components/portal/expected-move-bar.tsx";
import { IvRankHistoryPanel } from "../../components/portal/iv-rank-history-panel.tsx";
import {
  createBrowserMarketDataGateway,
  describeMarketDataFailure,
  type MarketDataFailure,
  type MarketDataGateway,
} from "../../components/portal/market-data-client.ts";
import type { OptionsAnalyticsGateway } from "../../components/portal/options-analytics-client.ts";
import { OptionsAnalyticsPanel } from "../../components/portal/options-analytics-panel.tsx";
import { localClock } from "../../components/portal/portfolio-monitor-model.ts";
import { TerminalSelect } from "../../components/portal/terminal-controls.tsx";
import type { IvHistoryGateway, OpenbbGateway } from "../openbb/gateway.ts";
import { OpenbbFilingsTab } from "../openbb/openbb-panels.tsx";
import { FinvizTab, type FinvizTabGateway } from "./finviz-tab.tsx";
import {
  createBrowserOptionsChainGateway,
  type OptionsChainGateway,
} from "./options-chain-client.ts";
import {
  atmIndex,
  OptionsChainTable,
  STRIKE_WINDOWS,
  type StrikeWindow,
} from "./options-chain-table.tsx";
import { OptionsLambdaChart } from "./options-lambda-chart.tsx";
import { StockChartPanel } from "./stock-chart-panel.tsx";
import {
  parseStockQuery,
  type StockQuery,
  type StockTab,
  stockQueryString,
  visibleStockQuery,
} from "./url-state.ts";

// /stock/<SYMBOL>: price chart, options chain per expiry with Greeks, and options analytics.
// Opens with defaults (1D chart, nearest expiry); every choice lives in the URL query.
// Read-only market data: no order entry on this page.

const TABS: readonly (readonly [StockTab, string])[] = [
  ["chart", "Chart"],
  ["options", "Options chain"],
  ["analytics", "Analytics"],
  ["filings", "Filings"],
  ["finviz", "Finviz"],
];

/** Tabs that show the options chain; undefined while the URL is not read yet. */
const CHAIN_TABS: readonly (StockTab | undefined)[] = ["chart", "options"];

/** A chain request with no answer after this long shows when it started, with Retry. */
export const CHAIN_REQUEST_TIMEOUT_MS = 30_000;
/** IBKR answers one option request at a time: while it is busy, the closing quotes are asked again. */
export const CLOSING_RETRY_MS = 5000;
export const CLOSING_ATTEMPTS = 6;

export type ChainState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "no-answer"; startedAt: number }>
  // `request`: what the page asked for; an older chain stays "ready" for one render after a change.
  | Readonly<{
      type: "ready";
      chain: OptionsChainOutput;
      request?: OptionsExpectedMoveInput;
    }>
  | Readonly<{ type: "error"; failure: MarketDataFailure }>;

/** The past quotes in the side panel, by source. */
const PAST_ASK_NAMES = {
  closing: "closing",
  offHours: "off-hours",
  stored: "stored",
} as const;

/** True when the chain shows a closing, an off-hours or a stored quote. */
const showsPastQuotes = ({
  closingQuotes,
  storedQuotes,
}: OptionsChainOutput): boolean =>
  (closingQuotes?.quoteCount ?? 0) > 0 || (storedQuotes?.quoteCount ?? 0) > 0;

const NO_ATM_STRIKE = "No ATM strike for this expiry";
/** The Put/call OI value when there is no ratio; the muted detail under it gives the reason. */
const NO_RATIO = "No ratio";

/** Why the stat cards have no chain values yet: still loading, no answer, or the failure message. */
const chainNotReadyText = (
  state: Exclude<ChainState, Readonly<{ type: "ready" }>>
): string => {
  if (state.type === "loading") return "Loading…";
  if (state.type === "no-answer")
    return `Not loaded: no answer after ${CHAIN_REQUEST_TIMEOUT_MS / 1000} s`;
  return `Not loaded: ${state.failure.message}`;
};

type ChainKpis = Readonly<{
  price: string;
  expiry: string;
  strike: string;
  atmIv: string;
  putCallOiValue: string;
  putCallOiDetail: string;
}>;

/** The stat card values: the chain state while there is no chain, else each value or what it lacks. */
export const chainKpis = (state: ChainState): ChainKpis => {
  if (state.type !== "ready") {
    const text = chainNotReadyText(state);
    return {
      atmIv: text,
      expiry: text,
      price: text,
      putCallOiDetail: text,
      putCallOiValue: NO_RATIO,
      strike: text,
    };
  }
  const { chain } = state;
  const summary = chainSummary(chain);
  const noStrike = summary.atmStrike === null;
  const ratio = summary.putCallOi;
  return {
    atmIv: noStrike
      ? NO_ATM_STRIKE
      : summary.atmIv === null
        ? "No IV at the ATM strike"
        : `${(summary.atmIv * 100).toFixed(1)}%`,
    expiry: formatExpiry(chain.expiry),
    price:
      chain.spot === null
        ? "No price in this chain snapshot"
        : `$${chain.spot.toFixed(2)}`,
    // A short value; the muted detail under it carries the reason and the counts.
    putCallOiDetail: putCallOiDetail(summary),
    putCallOiValue: ratio === null ? NO_RATIO : ratio.toFixed(2),
    strike:
      summary.atmStrike === null
        ? NO_ATM_STRIKE
        : summary.ivStrike === null || summary.ivStrike === summary.atmStrike
          ? `Strike ${summary.atmStrike.toFixed(2)}`
          : `Strike ${summary.ivStrike.toFixed(2)}, the nearest with an IV`,
  };
};

/** Open interest of one side: contracts listed, contracts that reported it, and their sum. */
type OiSide = Readonly<{ contracts: number; reported: number; total: number }>;

type ChainSummary = Readonly<{
  atmStrike: number | null;
  atmIv: number | null;
  /** The strike of `atmIv`: the nearest one with an IV. */
  ivStrike: number | null;
  calls: OiSide;
  puts: OiSide;
  /**
   * Puts / calls of the reported open interest; null unless each side reports open interest for
   * at least MIN_OI_COVERAGE_PERCENT percent of its contracts and calls sum above 0.
   */
  putCallOi: number | null;
}>;

/**
 * A ratio requires each side to report open interest for at least this percent of its contracts.
 * The floor keeps out a chain for which a source sent almost none of the open interest (an expiry
 * that ended, a newly listed expiry): its few reported values do not stand for the chain. At or
 * above the floor, a contract with no value had no open interest on record in the measured chains.
 * Measurement and limits: docs/vertex-rebuild/designs/stock-pc-oi-partial-ratio/plan.md.
 */
const MIN_OI_COVERAGE_PERCENT = 50;

/**
 * The side has contracts and at least MIN_OI_COVERAGE_PERCENT percent of them report open
 * interest. Integer comparison: the floor percent exactly passes.
 */
const covered = (side: OiSide): boolean =>
  side.contracts > 0 &&
  side.reported * 100 >= side.contracts * MIN_OI_COVERAGE_PERCENT;

/**
 * The muted detail of the Put/call OI tile: the contracts behind the ratio, or why there is none.
 * No contracts, a side below the coverage floor, and a reported 0 stay distinct: a contract with
 * no open interest value is not counted as reported and is left out of the totals. Every text
 * speaks for the returned chain only, which can hold fewer contracts than the expiry lists.
 */
const putCallOiDetail = ({ calls, puts, putCallOi }: ChainSummary): string => {
  const reported = (side: OiSide, name: "calls" | "puts"): string =>
    `${side.reported} of ${side.contracts} ${name}`;
  if (calls.contracts === 0 && puts.contracts === 0)
    return "No contracts in the returned chain";
  if (calls.contracts === 0)
    return `No call contracts; OI reported for ${reported(puts, "puts")} in the returned chain`;
  if (puts.contracts === 0)
    return `No put contracts; OI reported for ${reported(calls, "calls")} in the returned chain`;
  // With a ratio, and below the floor: the same counts sentence, so the counts explain both.
  const counts = `OI reported for ${reported(calls, "calls")} and ${reported(puts, "puts")} in the returned chain`;
  if (putCallOi !== null) return counts;
  if (!(covered(calls) && covered(puts)))
    return `${counts}; a ratio needs at least ${MIN_OI_COVERAGE_PERCENT}% of each side`;
  if (puts.total === 0) return "Reported call and put OI totals are 0";
  return "Reported call OI total is 0; a ratio needs call OI above 0";
};

const addLeg = (side: OiSide, openInterest: number | null): OiSide =>
  openInterest === null
    ? { ...side, contracts: side.contracts + 1 }
    : {
        contracts: side.contracts + 1,
        reported: side.reported + 1,
        total: side.total + openInterest,
      };

const NO_LEGS: OiSide = { contracts: 0, reported: 0, total: 0 };

/**
 * ATM strike and IV (mean of call and put) and the put/call open-interest ratio. A strike that is listed
 * without an IV does not hide the IV of the next one; the card names the strike of the IV.
 */
export const chainSummary = (chain: OptionsChainOutput): ChainSummary => {
  const withIv = chain.rows.flatMap((row) => {
    const ivs = [row.call?.iv, row.put?.iv].filter(
      (value): value is number => typeof value === "number"
    );
    return ivs.length > 0 ? [{ ...row, ivs }] : [];
  });
  const ivRow = withIv[atmIndex(withIv, chain.spot)];
  const ivs = ivRow?.ivs ?? [];
  let calls = NO_LEGS;
  let puts = NO_LEGS;
  for (const item of chain.rows) {
    if (item.call !== null) calls = addLeg(calls, item.call.openInterest);
    if (item.put !== null) puts = addLeg(puts, item.put.openInterest);
  }
  return {
    atmIv:
      ivs.length === 0
        ? null
        : ivs.reduce((sum, value) => sum + value, 0) / ivs.length,
    atmStrike: chain.rows[atmIndex(chain.rows, chain.spot)]?.strike ?? null,
    calls,
    ivStrike: ivRow?.strike ?? null,
    putCallOi:
      covered(calls) && covered(puts) && calls.total > 0
        ? puts.total / calls.total
        : null,
    puts,
  };
};

const formatExpiry = (date: string): string =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    year: "numeric",
  });

const KpiRow = ({ state }: { readonly state: ChainState }) => {
  const chain = state.type === "ready" ? state.chain : null;
  const kpis = chainKpis(state);
  const quoteTime = chain?.quoteTime ?? null;
  const spotSource = chain?.spotSource ?? null;
  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" data-stock-kpis="">
      <StatCard
        className="px-3.5 py-2.5"
        description={
          // The quote time when the source sends one, else the name of the source.
          quoteTime === null
            ? spotSource === null
              ? "Spot from the options feed"
              : `Spot from ${OPTIONS_CHAIN_SOURCE_LABELS[spotSource]}`
            : `Quote ${new Date(quoteTime).toUTCString().slice(5, 22)} UTC`
        }
        label="Last price"
        value={kpis.price}
      />
      <StatCard
        className="px-3.5 py-2.5"
        description={
          chain === null
            ? "Nearest listed expiry"
            : `${chain.dte} days · ${chain.expiries.length} expiries listed`
        }
        label="Expiry"
        value={kpis.expiry}
      />
      <StatCard
        className="px-3.5 py-2.5"
        description={kpis.strike}
        label="ATM IV"
        value={kpis.atmIv}
      />
      <StatCard
        className="px-3.5 py-2.5"
        description={kpis.putCallOiDetail}
        label="Put/call OI"
        value={kpis.putCallOiValue}
      />
    </div>
  );
};

const StockInspector = ({
  chain,
  loading,
  symbol,
}: Readonly<{
  chain: OptionsChainOutput | null;
  loading: boolean;
  symbol: string;
}>) => {
  if (chain === null) {
    return (
      <aside
        aria-label={`${symbol} options snapshot`}
        className="rounded-xl border border-border bg-card p-3.5 text-muted-foreground text-xs"
        data-stock-inspector={symbol}
      >
        {loading
          ? `Loading ${symbol} options snapshot…`
          : `${symbol} options chain did not load.`}
      </aside>
    );
  }
  const center = atmIndex(chain.rows, chain.spot);
  const start = Math.max(0, center - 2);
  const nearAtm = center < 0 ? [] : chain.rows.slice(start, start + 5);
  const prints = chain.rows
    .flatMap((row) => [
      ...(row.call?.flow === undefined || row.call.flow === null
        ? []
        : [
            {
              contract: `${row.strike}C`,
              premium: row.call.flow.premium,
              side: "Call" as const,
            },
          ]),
      ...(row.put?.flow === undefined || row.put.flow === null
        ? []
        : [
            {
              contract: `${row.strike}P`,
              premium: row.put.flow.premium,
              side: "Put" as const,
            },
          ]),
    ])
    .sort((a, b) => b.premium - a.premium)
    .slice(0, 6);

  return (
    <aside
      aria-label={`${symbol} options snapshot`}
      className="space-y-3.5 rounded-xl border border-border bg-card p-3.5"
      data-stock-inspector={symbol}
    >
      <header className="flex items-center justify-between gap-2 border-border border-b pb-2">
        <h2 className="font-semibold text-foreground text-xs uppercase tracking-wide">
          Options snapshot
        </h2>
        <span className="font-mono text-muted-foreground text-xs tabular-nums">
          {formatExpiry(chain.expiry)} · {chain.dte}d
        </span>
      </header>
      <div className="space-y-1.5">
        <h3 className="font-medium text-muted-foreground text-xs">
          Near-ATM strikes
        </h3>
        {(["closing", "offHours", "stored"] as const).map((source) =>
          nearAtm.some((row) =>
            [row.call, row.put].some((item) => item?.sources.quote === source)
          ) ? (
            <p
              className="text-muted-foreground text-xs"
              data-past-asks={source}
              key={source}
            >
              Includes {PAST_ASK_NAMES[source]} asks
              {source === "closing" && chain.closingQuotes !== undefined
                ? ` of ${chain.closingQuotes.sessionDate}`
                : ""}
              , not live.
            </p>
          ) : null
        )}
        {nearAtm.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            {chain.rows.length === 0
              ? "No strikes in this expiry snapshot."
              : "No price in this chain snapshot, so no near-ATM strikes."}
          </p>
        ) : (
          <ul className="space-y-1 font-mono text-xs tabular-nums">
            {nearAtm.map((row) => (
              <li
                className={cn(
                  "flex items-center justify-between gap-2 rounded px-2 py-1",
                  row.strike === chain.rows[center]?.strike
                    ? "border border-[var(--vx-viz-gold-accent)]/50 bg-[var(--vx-viz-gold-accent)]/10 text-foreground"
                    : "bg-background/60 text-muted-foreground"
                )}
                key={row.strike}
              >
                <span className="font-semibold text-foreground">
                  {row.strike}
                </span>
                <span className="text-[var(--vx-viz-bull)]">
                  C {row.call?.ask?.toFixed(2) ?? "no ask"}
                </span>
                <span className="text-[var(--vx-viz-bear)]">
                  P {row.put?.ask?.toFixed(2) ?? "no ask"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-1.5 border-border border-t pt-2.5">
        <h3 className="font-medium text-muted-foreground text-xs">
          Options flow prints
        </h3>
        {prints.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No flow prints reported for this expiry.
          </p>
        ) : (
          <ul className="space-y-1 font-mono text-xs tabular-nums">
            {prints.map((item, idx) => (
              <li
                className="flex items-center justify-between gap-2 rounded bg-background/60 px-2 py-1"
                key={`${item.contract}-${idx}`}
              >
                <span className="text-foreground">{item.contract}</span>
                <span
                  className={
                    item.side === "Call"
                      ? "text-[var(--vx-viz-bull)]"
                      : "text-[var(--vx-viz-bear)]"
                  }
                >
                  {compactMoney.format(item.premium)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
};

const SOURCE_STATUS_LABELS: Readonly<
  Record<OptionsChainSourceStatus["status"], string>
> = { empty: "no data", failed: "failed", off: "off", used: "used" };

const compactMoney = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 1,
  notation: "compact",
  style: "currency",
});

/** Call and put premium of the order-flow prints of this expiry; null when no contract has flow. */
export const chainFlow = (
  chain: OptionsChainOutput
): Readonly<{ call: number; put: number }> | null => {
  const calls = chain.rows.flatMap((row) => row.call?.flow ?? []);
  const puts = chain.rows.flatMap((row) => row.put?.flow ?? []);
  if (calls.length + puts.length === 0) return null;
  return {
    call: calls.reduce((sum, flow) => sum + flow.premium, 0),
    put: puts.reduce((sum, flow) => sum + flow.premium, 0),
  };
};

// One line per fact under the KPI row: what each data source did (with the reason as visible
// text, so touch and keyboard users read it too; long words break instead of overflowing), and
// the flow when there is any.
const SourceLines = ({ chain }: { readonly chain: OptionsChainOutput }) => {
  const flow = chainFlow(chain);
  return (
    <div
      className="space-y-1 break-words px-1 text-muted-foreground text-xs"
      data-chain-sources=""
    >
      <p>
        <span className="font-medium text-foreground">Sources</span>
        {chain.sources.map((item) => (
          <span
            data-source={item.source}
            data-status={item.status}
            key={item.source}
          >
            {" · "}
            {OPTIONS_CHAIN_SOURCE_LABELS[item.source]}:{" "}
            {SOURCE_STATUS_LABELS[item.status]}
            {item.message === null ? null : (
              <span data-source-message=""> ({item.message})</span>
            )}
          </span>
        ))}
      </p>
      {flow === null ? null : (
        <p data-chain-flow="">
          <span className="font-medium text-foreground">
            {OPTIONS_CHAIN_SOURCE_LABELS.quantdata} flow
          </span>
          {" · "}call premium {compactMoney.format(flow.call)}
          {" · "}put premium {compactMoney.format(flow.put)} (this expiry
          {chain.flowFirstPageOnly ? ", first provider page only" : ""})
        </p>
      )}
    </div>
  );
};

const lineClass = "border-border border-b px-4 py-2 text-sm";

// Where the closing and stored quotes of the table come from, or why there are none.
const PastQuoteLines = ({
  chain: { closingQuotes, storedQuotes },
  closingFailed,
}: {
  readonly chain: OptionsChainOutput;
  readonly closingFailed: boolean;
}) => (
  <>
    {closingQuotes === undefined ? null : (
      <p
        className={lineClass}
        data-closing-quotes={closingQuotes.quoteCount}
        role="status"
      >
        {closingFailed
          ? `The US regular session is over. IBKR's closing quotes of the ${closingQuotes.sessionDate} session did not arrive. Reload the page to ask again.`
          : closingQuotes.message}
      </p>
    )}
    {storedQuotes === undefined ? null : (
      <p className={lineClass} data-stored-quotes={storedQuotes.quoteCount}>
        {storedQuotes.message}
      </p>
    )}
  </>
);

type ChainPanelProps = Readonly<{
  // The closing quotes of the shown chain were asked for and did not arrive.
  closingFailed: boolean;
  symbol: string;
  state: ChainState;
  // The last chain that loaded: the controls stay mounted (and keep focus) while the next loads.
  lastChain: OptionsChainOutput | null;
  selectedExpiry: string | null;
  notice: string | null;
  onExpiry: (expiry: string) => void;
  onRetry: () => void;
}>;

const ChainPanel = ({
  symbol,
  closingFailed,
  state,
  lastChain,
  selectedExpiry,
  notice,
  onExpiry,
  onRetry,
}: ChainPanelProps) => {
  const expiryId = useId();
  const strikesId = useId();
  const [strikes, setStrikes] = useState<StrikeWindow>(20);
  const chain = lastChain;
  return (
    <Panel
      actions={
        chain === null ? undefined : (
          <>
            <label className="sr-only" htmlFor={expiryId}>
              Expiry
            </label>
            <TerminalSelect
              ariaLabel="Expiry"
              className="min-w-44"
              id={expiryId}
              onChange={onExpiry}
              options={chain.expiries.map((item) => ({
                label: `${formatExpiry(item.date)} · ${item.dte}d`,
                value: item.date,
              }))}
              value={selectedExpiry ?? chain.expiry}
            />
            <label className="sr-only" htmlFor={strikesId}>
              Strikes
            </label>
            <TerminalSelect
              ariaLabel="Strikes"
              className="min-w-32"
              id={strikesId}
              onChange={(value) =>
                setStrikes(
                  value === "all" ? "all" : (Number(value) as StrikeWindow)
                )
              }
              options={STRIKE_WINDOWS.map((size) => ({
                label: size === "all" ? "All strikes" : `${size} strikes`,
                value: String(size),
              }))}
              value={String(strikes)}
            />
          </>
        )
      }
      contentClassName="p-0"
      data-chain-panel={symbol}
      description="Calls and puts with quotes, IV and Greeks. Read-only."
      title={`${symbol} options chain`}
    >
      {notice === null ? null : (
        <p className="border-border border-b px-4 py-2 text-sm" role="status">
          {notice}
        </p>
      )}
      {state.type === "loading" ? (
        <p
          aria-busy="true"
          className="flex h-40 items-center justify-center text-muted-foreground text-sm"
        >
          Loading {symbol} options…
        </p>
      ) : state.type === "no-answer" ? (
        <div className="space-y-2 p-4" data-chain-no-answer="" role="alert">
          <p className="text-sm">
            {symbol} options requested at{" "}
            {localClock(new Date(state.startedAt))} · no answer after{" "}
            {CHAIN_REQUEST_TIMEOUT_MS / 1000} s
          </p>
          <Button onClick={onRetry} size="sm" variant="outline">
            Retry
          </Button>
        </div>
      ) : state.type === "error" ? (
        <div
          className="space-y-1 p-4"
          data-error-code={state.failure.code}
          role="alert"
        >
          <p className="font-mono text-sm">{state.failure.code}</p>
          <p className="text-sm">{state.failure.message}</p>
        </div>
      ) : (
        <>
          <PastQuoteLines chain={state.chain} closingFailed={closingFailed} />
          <OptionsLambdaChart
            chain={state.chain}
            key={`${state.chain.symbol}-${state.chain.expiry}`}
            strikes={strikes}
          />
          <OptionsChainTable chain={state.chain} strikes={strikes} />
          <ul
            className="space-y-1 border-border border-t px-4 py-3 text-muted-foreground text-xs"
            data-chain-notes=""
          >
            {state.chain.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
};

/**
 * Asks for IBKR's closing quotes of the shown chain, again while IBKR is busy. `onEnd` gets the new
 * chain, or null when they did not arrive. Returns the function that stops it.
 */
const askClosingQuotes = (
  gateway: OptionsChainGateway,
  request: OptionsExpectedMoveInput,
  shown: OptionsChainOutput,
  onEnd: (chain: OptionsChainOutput | null) => void
): (() => void) => {
  let active = true;
  let timer = 0;
  const giveUp = () => {
    if (active) onEnd(null);
  };
  const ask = (left: number, input = request) => {
    gateway.chain({ ...input, quoteFallback: "closing" }).then((data) => {
      if (!active) return;
      if (data.expiry !== shown.expiry) {
        // Without a chosen expiry IBKR's nearest one can differ from the one shown: ask for that one.
        if (input.expiry === undefined)
          ask(left, { ...request, expiry: shown.expiry });
        else giveUp();
      } else if (data.closingQuotes?.pending !== true) onEnd(data);
      else if (left > 1)
        timer = window.setTimeout(() => ask(left - 1, input), CLOSING_RETRY_MS);
      else giveUp();
    }, giveUp);
  };
  ask(CLOSING_ATTEMPTS);
  return () => {
    active = false;
    window.clearTimeout(timer);
  };
};

const StockTabs = ({
  onSelect,
  operator,
  query,
  symbol,
}: Readonly<{
  onSelect: (tab: StockTab) => (event: MouseEvent<HTMLAnchorElement>) => void;
  operator: boolean;
  query: StockQuery;
  symbol: string;
}>) => (
  <nav aria-label={`${symbol} views`}>
    <ul className="flex flex-wrap gap-1 border-border border-b">
      {TABS.filter(([tab]) => tab !== "finviz" || operator).map(
        ([tab, label]) => (
          <li key={tab}>
            <a
              aria-current={query.tab === tab ? "page" : undefined}
              className={cn(
                "-mb-px inline-flex min-h-11 items-center border-b-2 px-4 font-medium text-sm transition-colors",
                query.tab === tab
                  ? "border-[var(--vx-viz-gold-accent)] text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
              href={stockQueryString({ ...query, tab }) || "?"}
              onClick={onSelect(tab)}
            >
              {label}
            </a>
          </li>
        )
      )}
    </ul>
  </nav>
);

export interface StockDetailWorkspaceProps {
  readonly finviz?: FinvizTabGateway;
  readonly ivHistory?: IvHistoryGateway;
  readonly marketData?: MarketDataGateway;
  readonly openbb?: OpenbbGateway;
  /** Operator session: shows operator-only reads (the wall x drift badge, the Finviz tab). */
  readonly operator?: boolean;
  readonly optionsAnalytics?: OptionsAnalyticsGateway;
  readonly optionsChain?: OptionsChainGateway;
  readonly symbol: string;
}

export const StockDetailWorkspace = ({
  symbol,
  finviz,
  marketData: suppliedMarketData,
  optionsChain: suppliedOptionsChain,
  optionsAnalytics,
  openbb,
  ivHistory,
  operator = false,
}: StockDetailWorkspaceProps) => {
  const [marketData] = useState(
    () => suppliedMarketData ?? createBrowserMarketDataGateway()
  );
  const [optionsChain] = useState(
    () => suppliedOptionsChain ?? createBrowserOptionsChainGateway()
  );
  // The URL is read after mount, so server and first client render match.
  const [urlQuery, setQuery] = useState<StockQuery | null>(null);
  const [chain, setChain] = useState<ChainState>({ type: "loading" });
  const [notice, setNotice] = useState<string | null>(null);
  const [lastChain, setLastChain] = useState<OptionsChainOutput | null>(null);
  // The expected move of the server for the chain it belongs to (see the effect that reads it).
  const [currentMove, setCurrentMove] = useState<Readonly<{
    chain: OptionsChainOutput;
    data: OptionsExpectedMoveOutput;
  }> | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The chain whose closing quotes did not arrive.
  const [closingFailed, setClosingFailed] = useState<OptionsChainOutput | null>(
    null
  );

  useEffect(() => {
    const read = () => {
      setNotice(null);
      setQuery(parseStockQuery(window.location.search));
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);

  const query = visibleStockQuery(urlQuery, operator);
  const expiry = query?.expiry ?? null;
  const ready = query !== null;
  const request = useMemo(
    (): OptionsExpectedMoveInput =>
      expiry === null ? { symbol } : { expiry, symbol },
    [expiry, symbol]
  );
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const startedAt = Date.now();
    setChain({ type: "loading" });
    // The cleanup and both answers clear this timer, so it only runs for a live, open request.
    // An answer that arrives after the deadline still replaces the no-answer state.
    const deadline = window.setTimeout(
      () => setChain({ startedAt, type: "no-answer" }),
      CHAIN_REQUEST_TIMEOUT_MS
    );
    // This page shows the time and age of a stored quote, so it may have them.
    optionsChain.chain({ ...request, quoteFallback: "stored" }).then(
      (data) => {
        window.clearTimeout(deadline);
        if (!active) return;
        setChain({ chain: data, request, type: "ready" });
        setLastChain(data);
      },
      (error: unknown) => {
        window.clearTimeout(deadline);
        if (!active) return;
        const failure = describeMarketDataFailure(error);
        if (failure.code === "NOT_FOUND" && expiry !== null) {
          // An old or mistyped expiry link: show the nearest expiry instead.
          setNotice(
            `No options expire on ${expiry}. Showing the nearest expiry.`
          );
          const next = {
            ...parseStockQuery(window.location.search),
            expiry: null,
          };
          window.history.replaceState(
            null,
            "",
            `${window.location.pathname}${stockQueryString(next)}`
          );
          setQuery(next);
          return;
        }
        setChain({ failure, type: "error" });
      }
    );
    return () => {
      active = false;
      window.clearTimeout(deadline);
    };
  }, [optionsChain, request, expiry, ready, attempt]);

  // The market is closed and the server says that IBKR's closing quotes can be asked for: ask while the
  // chain is on the page. The table stays until they arrive, also when they do not.
  const showsChain = CHAIN_TABS.includes(query?.tab);
  useEffect(() => {
    if (chain.type !== "ready" || chain.request !== request || !showsChain)
      return;
    const shown = chain.chain;
    if (shown.closingQuotes?.pending !== true) return;
    setClosingFailed(null);
    return askClosingQuotes(optionsChain, request, shown, (data) => {
      if (data === null) {
        setClosingFailed(shown);
        return;
      }
      // The past quotes of the new table give no expected move: keep the one of the first table until
      // the server answers. Without `closingQuotes` the market has opened: the new table has its own.
      if (data.closingQuotes !== undefined && showsPastQuotes(data))
        setCurrentMove((move) => ({
          chain: data,
          data:
            move?.chain === shown
              ? move.data
              : computeOptionsExpectedMove(shown),
        }));
      setChain({ chain: data, request, type: "ready" });
      setLastChain(data);
    });
  }, [chain, optionsChain, request, showsChain]);

  // Closing and stored quotes in the table hide the current ones, and a past price gives no expected
  // move. The server computes it without past quotes; the same input as the chain request reuses its cached
  // read. Without an answer for the shown expiry the move computed from the shown chain stays.
  useEffect(() => {
    if (chain.type !== "ready" || chain.request !== request) return;
    const shown = chain.chain;
    if (!showsPastQuotes(shown)) return;
    let active = true;
    optionsChain.expectedMove(request).then(
      (data) => {
        if (active && data.expiry === shown.expiry)
          setCurrentMove({ chain: shown, data });
      },
      () => undefined
    );
    return () => {
      active = false;
    };
  }, [chain, optionsChain, request]);

  const expectedMoveState = useMemo((): ExpectedMoveLoadState => {
    if (chain.type === "loading") return { type: "loading" };
    if (chain.type === "no-answer")
      return {
        message: `No options answer after ${CHAIN_REQUEST_TIMEOUT_MS / 1000} s`,
        type: "error",
      };
    if (chain.type === "error")
      return { message: chain.failure.message, type: "error" };
    return {
      data:
        currentMove?.chain === chain.chain
          ? currentMove.data
          : computeOptionsExpectedMove(chain.chain),
      type: "ready",
    };
  }, [chain, currentMove]);

  if (query === null)
    return (
      <p aria-busy="true" className="text-muted-foreground text-sm">
        Loading {symbol}…
      </p>
    );

  const navigate = (patch: Partial<StockQuery>) => {
    const next = { ...query, ...patch };
    setNotice(null);
    window.history.pushState(
      null,
      "",
      `${window.location.pathname}${stockQueryString(next)}`
    );
    setQuery(next);
  };
  const selectTab =
    (tab: StockTab) => (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      navigate({ tab });
    };
  const chainPanel = (
    <ChainPanel
      closingFailed={chain.type === "ready" && closingFailed === chain.chain}
      lastChain={lastChain}
      notice={notice}
      onExpiry={(next) => navigate({ expiry: next })}
      onRetry={() => setAttempt(attempt + 1)}
      selectedExpiry={query.expiry}
      state={chain}
      symbol={symbol}
    />
  );

  return (
    <div className="space-y-4" data-stock-detail={symbol}>
      <div className="space-y-2">
        <KpiRow state={chain} />
        {chain.type === "ready" ? <SourceLines chain={chain.chain} /> : null}
      </div>
      <StockTabs
        onSelect={selectTab}
        operator={operator}
        query={query}
        symbol={symbol}
      />
      {query.tab === "finviz" ? (
        <FinvizTab gateway={finviz} key={symbol} symbol={symbol} />
      ) : query.tab === "filings" ? (
        <OpenbbFilingsTab
          {...(openbb === undefined ? {} : { gateway: openbb })}
          symbol={symbol}
        />
      ) : query.tab === "analytics" ? (
        <div className="space-y-6">
          <IvRankHistoryPanel gateway={ivHistory ?? openbb} symbol={symbol} />
          <OptionsAnalyticsPanel
            gateway={optionsAnalytics}
            symbol={symbol}
            wallDrift={operator}
          />
        </div>
      ) : (
        <>
          {query.tab === "chart" ? (
            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_21rem]">
              <StockChartPanel
                expectedMove={{
                  expiries: lastChain?.expiries ?? [],
                  onExpiry: (next) => navigate({ expiry: next }),
                  onRetry: () => setAttempt(attempt + 1),
                  selectedExpiry: query.expiry ?? lastChain?.expiry ?? null,
                  state: expectedMoveState,
                }}
                interval={query.interval}
                marketData={marketData}
                onInterval={(interval) => navigate({ interval })}
                symbol={symbol}
              />
              <StockInspector
                chain={lastChain}
                loading={chain.type === "loading"}
                symbol={symbol}
              />
            </div>
          ) : null}
          {chainPanel}
        </>
      )}
    </div>
  );
};
