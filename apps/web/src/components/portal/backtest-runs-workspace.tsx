"use client";

import {
  type ApiClient,
  type BacktestRun,
  type BacktestRunReportOutput,
  type BacktestRunSubmitInput,
  type BacktestRunSummary,
  createApiClient,
  type InstantBacktestSeries,
} from "@darkfactory/api";
import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { Plus } from "lucide-react";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@darkfactory/ui/client/tabs";
import {
  type Dispatch,
  lazy,
  type SetStateAction,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChartRendererBoundary } from "../../features/charts/renderer-host.tsx";
import {
  isOperatorAccessDenied,
  OperatorAccessRequired,
} from "./agent-ops-client.tsx";
import { currentSearch, readParam, writeQuery } from "./backtest-lab-query.ts";
import {
  SimulationPanel,
  TradesAnalysisPanel,
} from "./backtest-report-depth.tsx";
import {
  COST_PROFILE_OPTIONS,
  costRows,
  type DefinitionGetter,
  definitionSeries,
  describeLinkedDefinition,
  describeRevision,
  describeUniverseBatch,
  describeUniversePlan,
  exitReasonLabel,
  isCostProfilePresetId,
  isFinished,
  isNotFound,
  isoDate,
  type LinkedDefinition,
  latestSucceededRunId,
  loadLinkedDefinition,
  metricRows,
  type OptionsBook,
  optionsDefaultFrom,
  optionsLinkSymbol,
  optionsMetricRows,
  optionsRunSymbols,
  optionsSignalRows,
  optionTradesHeading,
  pickInitialRunId,
  type RunForm,
  readDefinitionLink,
  replayGeometry,
  ruleSwitchDates,
  runsOptionsDefinition,
  todayUtc,
  toSubmitInput,
  toUniverseSubmitInputs,
} from "./backtest-runs-model.ts";
import {
  DEFAULT_UNIVERSE_CHOICE,
  parseUniverseChoice,
  UniverseSelect,
  universeChoiceLabel,
  visibleSeries,
} from "./backtest-universe.tsx";
import { DEFAULT_INSTANT_PARAMS } from "./instant-backtest-workspace.tsx";
import { describeMarketDataFailure } from "./market-data-client.ts";
import {
  SegmentedControl,
  TerminalDrawer,
  TerminalSelect,
  TerminalSlider,
} from "./quant-controls.tsx";
import { NumberField } from "./number-field.tsx";
import { RunMarketEdgePanel } from "./run-market-edge.tsx";

// Backtest runs: queue a run over a date range, follow it until it finishes, then read the report
// (metrics, equity and drawdown charts, trade list and trade-by-trade replay; the options book of an
// options definition). A link from the strategy library opens the form with a stored strategy
// definition. Research only; no order path exists on this page or behind its API.
const LazyBacktestSeriesChart = lazy(async () => ({
  default: (await import("../../features/charts/backtest-series.tsx"))
    .BacktestSeriesChart,
}));

const POLL_MS = 1000;
// 20 minutes: a Nautilus run may wait up to 10 minutes for the research worker and then run up to
// 9 minutes (docs/vertex-rebuild/nautilus-backtest-engine.md).
const POLL_MAX = 1200;
const STILL_RUNNING =
  "The run has not finished yet. Select it in Recent runs to check again.";
const REPLAY_WIDTH = 960;
const REPLAY_HEIGHT = 260;

export interface BacktestRunsGateway {
  /** backtestRuns.definitions.get: the latest revision, or the given one, of a stored definition. */
  readonly definition?: DefinitionGetter;
  readonly get: (id: string) => Promise<BacktestRun>;
  readonly list: () => Promise<readonly BacktestRunSummary[]>;
  readonly series: () => Promise<readonly InstantBacktestSeries[]>;
  readonly strategies: () => Promise<
    readonly Readonly<{ id: string; name: string }>[]
  >;
  readonly submit: (input: BacktestRunSubmitInput) => Promise<BacktestRun>;
}

// backtestRuns.definitions.get with the revision left out for the latest one.
const definitionGetter =
  (client: ApiClient): DefinitionGetter =>
  (id, revision) =>
    client.backtestRuns.definitions.get(
      revision === undefined ? { id } : { id, revision }
    );

export const createBacktestRunsGateway = (
  client: ApiClient
): BacktestRunsGateway => ({
  definition: definitionGetter(client),
  get: (id) => client.backtestRuns.get({ id }),
  list: async () => (await client.backtestRuns.list({ limit: 50 })).runs,
  series: async () => (await client.instantBacktest.series()).series,
  strategies: async () =>
    (await client.strategyLibrary.list({ sort: "name" })).strategies.map(
      (strategy) => ({ id: strategy.id, name: strategy.name })
    ),
  submit: (input) => client.backtestRuns.submit(input),
});

/** Builds the API client on each call, so server rendering never reads `window`. */
export const createBrowserBacktestRunsGateway = (): BacktestRunsGateway => {
  const client = () => createApiClient({ baseUrl: window.location.origin });
  const current = () => createBacktestRunsGateway(client());
  return {
    definition: (id, revision) => definitionGetter(client())(id, revision),
    get: (id) => current().get(id),
    list: () => current().list(),
    series: () => current().series(),
    strategies: () => current().strategies(),
    submit: (input) => current().submit(input),
  };
};

const seriesKey = (series: InstantBacktestSeries): string =>
  `${series.symbol}:${series.timeframe}`;

const describeRule = ({ rule }: BacktestRun["spec"]): string => {
  if (rule.kind === "smaCross") return `SMA cross ${rule.fast}/${rule.slow}`;
  if (rule.kind === "dsl") return `Definition: ${rule.definition.name}`;
  if (rule.kind === "academy") return `Academy: ${rule.structure}`;
  return `Breakout ${rule.entryLookback}/${rule.exitLookback}${rule.trendSma > 0 ? `, trend ${rule.trendSma}` : ""}`;
};

type LoadState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{
      type: "ready";
      series: readonly InstantBacktestSeries[];
      strategies: readonly Readonly<{ id: string; name: string }>[];
    }>;

const RunReplay = ({
  report,
}: Readonly<{ report: BacktestRunReportOutput }>) => {
  const total = report.trades.length;
  const [step, setStep] = useState(total);
  useEffect(() => setStep(total), [total]);
  const geometry = useMemo(
    () => replayGeometry(report, step, REPLAY_WIDTH, REPLAY_HEIGHT),
    [report, step]
  );
  const current = report.trades[step - 1];
  return (
    <section aria-label="Trade replay" className="grid gap-3">
      <h3 className="font-semibold text-base">Trade replay</h3>
      <svg
        aria-label={`Close price with trades 1 to ${step} of ${total}`}
        className="h-auto w-full rounded-md border bg-background"
        role="img"
        viewBox={`0 0 ${REPLAY_WIDTH} ${REPLAY_HEIGHT}`}
      >
        <path
          d={geometry.path}
          fill="none"
          stroke="var(--muted-foreground)"
          strokeWidth={1}
        />
        {geometry.cursorX === null ? null : (
          <line
            stroke="var(--vx-gold)"
            strokeDasharray="4 4"
            x1={geometry.cursorX}
            x2={geometry.cursorX}
            y1={0}
            y2={REPLAY_HEIGHT}
          />
        )}
        {geometry.markers.map((marker) => (
          <g key={marker.n} opacity={marker.current ? 1 : 0.55}>
            <line
              stroke={marker.win ? "var(--foreground)" : "var(--destructive)"}
              strokeWidth={marker.current ? 3 : 1.5}
              x1={marker.x1}
              x2={marker.x2}
              y1={marker.y1}
              y2={marker.y2}
            />
            <circle
              cx={marker.x1}
              cy={marker.y1}
              fill="var(--foreground)"
              r={3}
            />
            <circle
              cx={marker.x2}
              cy={marker.y2}
              fill={marker.win ? "var(--foreground)" : "var(--destructive)"}
              r={3}
            />
          </g>
        ))}
      </svg>
      <div className="flex flex-wrap items-center gap-3">
        <button
          className="min-h-11 min-w-11 rounded-md border px-3 text-sm"
          disabled={step <= 0}
          onClick={() => setStep((value) => Math.max(0, value - 1))}
          type="button"
        >
          Previous trade
        </button>
        <TerminalSlider
          ariaLabel="Trades shown"
          className="min-w-0 flex-1"
          max={total}
          min={0}
          onChange={setStep}
          step={1}
          value={step}
        />
        <button
          className="min-h-11 min-w-11 rounded-md border px-3 text-sm"
          disabled={step >= total}
          onClick={() => setStep((value) => Math.min(total, value + 1))}
          type="button"
        >
          Next trade
        </button>
        <span aria-live="polite" className="text-muted-foreground text-sm">
          {current === undefined
            ? `No trades shown (${total} total)`
            : `Trade ${current.n} of ${total}: ${isoDate(current.entryT)} to ${isoDate(current.exitT)}, P/L ${current.pnl.toFixed(2)}, balance ${current.balanceAfter.toFixed(2)}`}
        </span>
      </div>
    </section>
  );
};

// Options book of an options definition: metrics, entry signals per symbol and the option verticals.
// Option prices are modeled, not quotes; nothing here is an order.
const OptionsBookPanel = ({ book }: Readonly<{ book: OptionsBook }>) => (
  <section
    aria-label="Options book"
    className="grid min-w-0 gap-6"
    data-options-book=""
  >
    <p className="rounded-md border p-3 text-sm" data-options-modeled="">
      Modeled option prices: Black-Scholes on volatility-index proxies (IV
      indices stand in for each option's implied volatility), not market quotes.
      Research only; no orders.
    </p>
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
      {optionsMetricRows(book).map((row) => (
        <div
          className="flex justify-between gap-4 border-b py-1"
          key={row.label}
        >
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="font-medium tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
    <section aria-label="Signals per symbol" className="grid gap-2">
      <h3 className="font-semibold text-base">Entry signals per symbol</h3>
      <ul
        className="flex flex-wrap gap-2 text-sm tabular-nums"
        data-options-signals=""
      >
        {optionsSignalRows(book).map((row) => (
          <li className="rounded-md border px-2 py-1" key={row.symbol}>
            {row.symbol}: {row.signals}
          </li>
        ))}
      </ul>
    </section>
    <section aria-label="Option trades" className="grid min-w-0 gap-2">
      <h3 className="font-semibold text-base">{optionTradesHeading(book)}</h3>
      {book.trades.length === 0 ? (
        <p className="text-muted-foreground text-sm">No option trades.</p>
      ) : (
        <div className="max-h-96 overflow-auto rounded-md border">
          <table
            className="w-full whitespace-nowrap text-sm tabular-nums"
            data-option-trades=""
          >
            <thead className="sticky top-0 bg-background text-left">
              <tr>
                <th className="p-2">#</th>
                <th className="p-2">Symbol</th>
                <th className="p-2">Structure</th>
                <th className="p-2">Expiry</th>
                <th className="p-2">Strikes (long / short)</th>
                <th className="p-2">Entry</th>
                <th className="p-2">Exit</th>
                <th className="p-2">Contracts</th>
                <th className="p-2">Entry price</th>
                <th className="p-2">Entry fee</th>
                <th className="p-2">Exit price</th>
                <th className="p-2">Exit fee</th>
                <th className="p-2">P/L</th>
                <th className="p-2">Return on risk</th>
                <th className="p-2">Exit reason</th>
              </tr>
            </thead>
            <tbody>
              {book.trades.map((trade) => (
                <tr className="border-t" key={trade.id}>
                  <td className="p-2">{trade.id}</td>
                  <td className="p-2">{trade.symbol}</td>
                  <td className="p-2">{trade.structure}</td>
                  <td className="p-2">{trade.expiry}</td>
                  <td className="p-2">
                    {trade.longStrike} / {trade.shortStrike}
                  </td>
                  <td className="p-2">{trade.entryDate}</td>
                  <td className="p-2">{trade.exitDate}</td>
                  <td className="p-2">{trade.contracts}</td>
                  <td className="p-2">{trade.entryPrice.toFixed(2)}</td>
                  <td className="p-2">{trade.entryFee.toFixed(2)}</td>
                  <td className="p-2">{trade.exitPrice.toFixed(2)}</td>
                  <td className="p-2">{trade.exitFee.toFixed(2)}</td>
                  <td className="p-2">{trade.pnl.toFixed(2)}</td>
                  <td className="p-2">
                    {(trade.returnOnRisk * 100).toFixed(2)}%
                  </td>
                  <td className="p-2">{exitReasonLabel(trade.exitReason)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  </section>
);

const RunReport = ({ run }: Readonly<{ run: BacktestRun }>) => {
  const report = run.report;
  if (run.status === "failed")
    return (
      <p className="rounded-md border p-4 text-sm" role="alert">
        The backtest failed: {run.error}
      </p>
    );
  if (report === null)
    return (
      <p aria-live="polite" className="text-muted-foreground text-sm">
        The backtest is {run.status}.
      </p>
    );
  const equityPoints = report.equity.map((point) => ({
    t: new Date(point.t).toISOString(),
    value: point.equity,
  }));
  const drawdownPoints = report.equity.map((point) => ({
    t: new Date(point.t).toISOString(),
    value: -point.drawdownPct * 100,
  }));
  return (
    <div className="grid min-w-0 gap-6">
      {/* 375 px: the tab bar scrolls in a padded wrapper. overflow-x on the list itself would clip
          the 44 px trigger boxes, which reach about 4 px above and below its 36 px height. */}
      <Tabs className="min-w-0" defaultValue="performance">
        <div
          className="-my-1.5 max-w-full overflow-x-auto py-1.5"
          data-report-tabs-scroll=""
        >
          <TabsList aria-label="Report sections">
            <TabsTrigger className="flex-none" value="performance">
              Performance
            </TabsTrigger>
            {report.options === undefined ? null : (
              <TabsTrigger className="flex-none" value="options">
                Options book
              </TabsTrigger>
            )}
            <TabsTrigger className="flex-none" value="analysis">
              Trades Analysis
            </TabsTrigger>
            <TabsTrigger className="flex-none" value="log">
              Trades Log
            </TabsTrigger>
            <TabsTrigger className="flex-none" value="simulation">
              Simulation
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent className="grid gap-6 pt-4" value="performance">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {[...costRows(report), ...metricRows(report.metrics)].map((row) => (
              <div
                className="flex justify-between gap-4 border-b py-1"
                key={row.label}
              >
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="font-medium tabular-nums">{row.value}</dd>
              </div>
            ))}
          </dl>
          {run.marketEdge === undefined ? null : (
            <RunMarketEdgePanel marketEdge={run.marketEdge} />
          )}
          <ChartRendererBoundary>
            <Suspense
              fallback={
                <p className="h-[220px] text-muted-foreground text-xs">
                  Loading chart…
                </p>
              }
            >
              <LazyBacktestSeriesChart
                caption={`Equity in account currency. ${report.bars.toLocaleString("en-US")} bars.`}
                label="Equity curve"
                points={equityPoints}
                yLabel="Equity"
              />
              <LazyBacktestSeriesChart
                caption="Drawdown from the running equity peak, in percent."
                height={160}
                label="Drawdown"
                points={drawdownPoints}
                yLabel="Drawdown %"
              />
            </Suspense>
          </ChartRendererBoundary>
        </TabsContent>
        {report.options === undefined ? null : (
          <TabsContent
            className="pt-4 data-[state=inactive]:hidden"
            forceMount
            value="options"
          >
            <OptionsBookPanel book={report.options} />
          </TabsContent>
        )}
        <TabsContent className="pt-4" value="analysis">
          <TradesAnalysisPanel report={report} />
        </TabsContent>
        <TabsContent
          className="grid gap-6 pt-4 data-[state=inactive]:hidden"
          forceMount
          value="log"
        >
          <RunReplay report={report} />
          <section aria-label="Trades" className="grid gap-2">
            <h3 className="font-semibold text-base">
              Trades
              {report.tradesTruncated ? ` (first ${report.trades.length})` : ""}
            </h3>
            <div className="max-h-96 overflow-auto rounded-md border">
              <Table
                className="w-full text-sm tabular-nums"
                containerClassName="overflow-visible"
              >
                <TableHeader className="sticky top-0 bg-background text-left">
                  <TableRow>
                    <TableHead className="p-2">#</TableHead>
                    <TableHead className="p-2">Entry</TableHead>
                    <TableHead className="p-2">Exit</TableHead>
                    <TableHead className="p-2">Entry price</TableHead>
                    <TableHead className="p-2">Exit price</TableHead>
                    <TableHead className="p-2">Units</TableHead>
                    <TableHead className="p-2">P/L</TableHead>
                    <TableHead className="p-2">Return</TableHead>
                    <TableHead className="p-2">Exit reason</TableHead>
                    <TableHead className="p-2">Balance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.trades.map((trade) => (
                    <TableRow className="border-t" key={trade.n}>
                      <TableCell className="whitespace-normal p-2">
                        {trade.n}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {isoDate(trade.entryT)}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {isoDate(trade.exitT)}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {trade.entryPrice.toFixed(2)}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {trade.exitPrice.toFixed(2)}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {trade.units.toFixed(2)}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {trade.pnl.toFixed(2)}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {(trade.netReturn * 100).toFixed(2)}%
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {exitReasonLabel(trade.exitReason)}
                      </TableCell>
                      <TableCell className="whitespace-normal p-2">
                        {trade.balanceAfter.toFixed(2)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>
        </TabsContent>
        <TabsContent className="pt-4" value="simulation">
          <SimulationPanel capital={run.spec.initialCapital} report={report} />
        </TabsContent>
      </Tabs>
      <p className="text-muted-foreground text-xs">
        Engine {run.engineVersion}. Data SHA-256{" "}
        {report.seriesSha256.slice(0, 12)}….
        {describeRevision(run)} Research only; no orders.
      </p>
    </div>
  );
};

// The Rule select and its fields: SMA cross or breakout settings with stop-loss and take-profit,
// or the stored definition of a ?definition= link (it sets entries, exits and sizing itself).
const RuleFields = ({
  form,
  linkedDefinition,
  series,
  setForm,
}: Readonly<{
  form: RunForm;
  linkedDefinition: LinkedDefinition | null;
  series: InstantBacktestSeries | undefined;
  setForm: Dispatch<SetStateAction<RunForm>>;
}>) => {
  const ruleId = useId();
  const { params } = form;
  const definition = form.definition ?? null;
  const setParam = (key: keyof RunForm["params"], value: number) =>
    setForm((current) => ({
      ...current,
      params: { ...current.params, [key]: value },
    }));
  return (
    <>
      <div className="grid gap-1">
        <label className="font-medium text-sm" htmlFor={ruleId}>
          Rule
        </label>
        <TerminalSelect
          id={ruleId}
          onChange={(value) => {
            setForm((current) => {
              const nextDefinition =
                value === "definition" ? linkedDefinition : null;
              return {
                ...current,
                ...ruleSwitchDates(
                  current,
                  { definition: nextDefinition },
                  series
                ),
                definition: nextDefinition,
                params: {
                  ...current.params,
                  ruleKind:
                    value === "breakout"
                      ? "breakout"
                      : value === "smaCross"
                        ? "smaCross"
                        : current.params.ruleKind,
                },
              };
            });
          }}
          options={[
            { label: "Moving-average cross", value: "smaCross" },
            { label: "Breakout", value: "breakout" },
            ...(linkedDefinition === null
              ? []
              : [
                  {
                    label: `Stored definition: ${linkedDefinition.name}`,
                    value: "definition",
                  },
                ]),
          ]}
          triggerClassName="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
          value={definition === null ? params.ruleKind : "definition"}
        />
      </div>
      {definition === null ? (
        params.ruleKind === "smaCross" ? (
          <>
            <NumberField
              label="Fast average (bars)"
              onChange={(v) => setParam("fast", v)}
              value={params.fast}
            />
            <NumberField
              label="Slow average (bars)"
              onChange={(v) => setParam("slow", v)}
              value={params.slow}
            />
          </>
        ) : (
          <>
            <NumberField
              label="Entry lookback (bars)"
              onChange={(v) => setParam("entryLookback", v)}
              value={params.entryLookback}
            />
            <NumberField
              label="Exit lookback (bars)"
              onChange={(v) => setParam("exitLookback", v)}
              value={params.exitLookback}
            />
            <NumberField
              label="Trend average (bars, 0 = off)"
              onChange={(v) => setParam("trendSma", v)}
              value={params.trendSma}
            />
          </>
        )
      ) : (
        <div
          className="grid gap-1 text-sm [overflow-wrap:anywhere] md:col-span-2"
          data-linked-definition={definition.id}
        >
          <p>{describeLinkedDefinition(definition)}</p>
          <p className="text-muted-foreground">
            The definition sets entries, exits and sizing.
            {definition.definition.options === undefined
              ? ""
              : " Options definitions run on daily bars (1d); option prices are modeled (Black-Scholes on volatility-index proxies)."}{" "}
            Research only; no orders.
          </p>
        </div>
      )}
      {definition === null ? (
        <>
          <NumberField
            label="Stop-loss (%)"
            onChange={(v) => setParam("stopLossPct", v)}
            step={0.5}
            value={params.stopLossPct}
          />
          <NumberField
            label="Take-profit (%)"
            onChange={(v) => setParam("takeProfitPct", v)}
            step={1}
            value={params.takeProfitPct}
          />
        </>
      ) : null}
    </>
  );
};

// Flat cost per side and cost profile. An options definition locks both: the options book charges
// its own costs, so the run sends a flat cost of 0 and no profile.
const CostFields = ({
  form,
  setForm,
}: Readonly<{
  form: RunForm;
  setForm: Dispatch<SetStateAction<RunForm>>;
}>) => {
  const costProfileId = useId();
  const locked = runsOptionsDefinition(form);
  return (
    <>
      <NumberField
        disabled={locked}
        label="Cost per side (bps)"
        onChange={(v) =>
          setForm((current) => ({
            ...current,
            params: { ...current.params, costBps: v },
          }))
        }
        step={0.5}
        value={locked ? 0 : form.params.costBps}
      />
      <div className="grid gap-1">
        <label className="font-medium text-sm" htmlFor={costProfileId}>
          Cost profile
        </label>
        <TerminalSelect
          disabled={locked}
          id={costProfileId}
          onChange={(value) => {
            setForm((current) => ({
              ...current,
              costProfile: isCostProfilePresetId(value) ? value : "",
            }));
          }}
          options={[
            { label: "None (flat cost only)", value: "" },
            ...COST_PROFILE_OPTIONS.map((option) => ({
              label: option.label,
              value: option.id,
            })),
          ]}
          triggerClassName="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
          value={locked ? "" : form.costProfile}
        />
      </div>
      {locked ? (
        <p
          className="text-muted-foreground text-sm md:col-span-2 lg:col-span-3"
          data-options-costs=""
        >
          The options book charges its own costs: $0.65 per contract per leg
          plus half the bid-ask spread. Flat cost and cost profile are off for
          this definition.
        </p>
      ) : null}
    </>
  );
};

// The symbol of an options definition run. Options runs read the daily series store (Core 7
// closes, IV indices and futures), so the stored bar series and their dates do not limit them.
const StoreSymbolField = ({
  form,
  onChange,
  value,
}: Readonly<{
  form: RunForm;
  onChange: (symbol: string) => void;
  value: string;
}>) => {
  const id = useId();
  const helpId = useId();
  // Shown only while an options definition is selected.
  const definition = (form.definition as LinkedDefinition).definition;
  return (
    <div className="grid gap-1 md:col-span-2" data-store-symbol="">
      <label className="font-medium text-sm" htmlFor={id}>
        Symbol (daily series store, 1d)
      </label>
      <TerminalSelect
        ariaDescribedBy={helpId}
        id={id}
        onChange={onChange}
        options={optionsRunSymbols(definition).map((symbol) => ({
          label: symbol,
          value: symbol,
        }))}
        triggerClassName="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
        value={value}
      />
      <p className="text-muted-foreground text-sm" id={helpId}>
        Options runs use the daily series store, not the stored bar series: the
        run reads the store from From to To (a To after the last stored day is
        fine).
      </p>
    </div>
  );
};

export type BacktestRunsWorkspaceProps = Readonly<{
  gateway?: BacktestRunsGateway;
  initialRunId?: string | null;
  pollMs?: number;
  pollMax?: number;
}>;

export const BacktestRunsWorkspace = ({
  gateway: injected,
  initialRunId = null,
  pollMs = POLL_MS,
  pollMax = POLL_MAX,
}: BacktestRunsWorkspaceProps) => {
  const gateway = useMemo(
    () => injected ?? createBrowserBacktestRunsGateway(),
    [injected]
  );
  const [load, setLoad] = useState<LoadState>({ type: "loading" });
  const [selectedSeries, setSelectedSeries] = useState("");
  const [universe, setUniverse] = useState(DEFAULT_UNIVERSE_CHOICE);
  const [form, setForm] = useState<RunForm>({
    costProfile: "",
    from: "",
    initialCapital: 10_000,
    params: DEFAULT_INSTANT_PARAMS,
    strategyId: "",
    to: "",
  });
  const [runs, setRuns] = useState<readonly BacktestRunSummary[]>([]);
  const [runId, setRunId] = useState<string | null>(initialRunId);
  // With no run given, the first list load opens the run named by ?run=<id> (from the strategy
  // builder) or else the latest succeeded run. The URL is read after mount, so server and first
  // client render stay equal.
  const autoPick = useRef(initialRunId === null);
  const linkedRun = useRef(initialRunId);
  // The stored definition of a ?definition= link; the Rule select offers it once loaded.
  const [linkedDefinition, setLinkedDefinition] =
    useState<LinkedDefinition | null>(null);
  const [latestId, setLatestId] = useState<string | null>(null);
  useEffect(() => {
    if (autoPick.current) return;
    writeQuery({ run: runId }, { run: latestId });
  }, [runId, latestId]);
  const [run, setRun] = useState<BacktestRun | null>(null);
  const [reload, setReload] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<
    "all" | "succeeded" | "running" | "failed"
  >("all");
  // The symbol of an options definition run (daily series store); "" until a definition loads.
  const [optionsSymbol, setOptionsSymbol] = useState("");
  const seriesId = useId();
  const strategyId = useId();
  const fromId = useId();
  const toId = useId();

  const refreshList = useCallback(() => {
    gateway.list().then(
      (list) => {
        setRuns(list);
        if (!autoPick.current) return;
        autoPick.current = false;
        setLatestId(latestSucceededRunId(list));
        const picked = pickInitialRunId(
          readParam(currentSearch(), "run"),
          list
        );
        setRunId((current) => current ?? picked);
      },
      () => undefined
    );
  }, [gateway]);

  // Selects a series and sets the dates to its stored range.
  const applySeries = useCallback((next: InstantBacktestSeries | undefined) => {
    if (next === undefined) return;
    setSelectedSeries(seriesKey(next));
    setForm((current) => ({
      ...current,
      from: isoDate(next.firstT),
      to: isoDate(next.lastT),
    }));
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([gateway.series(), gateway.strategies()]).then(
      ([loadedSeries, strategies]) => {
        if (!active) return;
        setLoad({ series: loadedSeries, strategies, type: "ready" });
        // A link such as /backtest-runs?strategy=<id>&universe=core7-futures (from the strategy
        // library) preselects the universe and the strategy. Read after load, like `run` above.
        const query = new URLSearchParams(window.location.search);
        const choice = parseUniverseChoice(query.get("universe"));
        setUniverse(choice);
        const linked = strategies.find(
          (strategy) => strategy.id === query.get("strategy")
        );
        if (linked !== undefined)
          setForm((current) => ({ ...current, strategyId: linked.id }));
        applySeries(visibleSeries(loadedSeries, choice).series[0]);
        // A link with ?definition=<id> (a strategy library definition) opens the form with that
        // stored definition and the link's series, start date, capital and cost.
        const link = readDefinitionLink(window.location.search);
        const getDefinition = gateway.definition;
        if (link === null || getDefinition === undefined) return;
        loadLinkedDefinition(getDefinition, link).then(
          (loaded) => {
            if (!active) return;
            setLinkedDefinition(loaded);
            setDrawerOpen(true);
            // Options runs read the daily series store, not the stored bar series: any allowed
            // symbol runs, from the link's start to its end or today (UTC).
            const options = loaded.definition.options !== undefined;
            if (options)
              setOptionsSymbol(optionsLinkSymbol(link, loaded.definition));
            const picked = options
              ? undefined
              : definitionSeries(loadedSeries, link);
            // The series select lists the universe only; show every series for one outside it.
            if (
              picked !== undefined &&
              !visibleSeries(loadedSeries, choice).series.includes(picked)
            )
              setUniverse("all");
            applySeries(picked);
            // An options run without a linked start takes a year before its end. A linked start
            // after today with no linked end ends on that start, not before it.
            setForm((current) => {
              const fallbackTo = options ? todayUtc() : current.to;
              const to =
                link.to ??
                (options && link.from !== null && link.from > fallbackTo
                  ? link.from
                  : fallbackTo);
              return {
                ...current,
                definition: loaded,
                from:
                  link.from ??
                  (options ? optionsDefaultFrom(to) : current.from),
                initialCapital: link.initialCapital ?? current.initialCapital,
                params: {
                  ...current.params,
                  costBps: link.costBps ?? current.params.costBps,
                },
                to,
              };
            });
          },
          (error: unknown) => {
            if (active)
              setMessage(
                `The strategy definition ${link.id} could not be loaded. ${describeMarketDataFailure(error).message}`
              );
          }
        );
      },
      (error: unknown) => {
        if (!active) return;
        setLoad(
          isOperatorAccessDenied(error)
            ? { type: "forbidden" }
            : {
                message: describeMarketDataFailure(error).message,
                type: "error",
              }
        );
      }
    );
    refreshList();
    return () => {
      active = false;
    };
  }, [gateway, refreshList, applySeries]);

  // Follow the selected run until it finishes, at most POLL_MAX reads.
  useEffect(() => {
    if (runId === null) return;
    let active = true;
    let reads = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      reads += 1;
      gateway.get(runId).then(
        (value) => {
          if (!active) return;
          setRun(value);
          if (isFinished(value)) refreshList();
          else if (reads < pollMax) timer = setTimeout(read, pollMs);
          else setMessage(STILL_RUNNING);
        },
        (error: unknown) => {
          if (!active) return;
          const failure = `${describeMarketDataFailure(error).message} Select the run in Recent runs to check again.`;
          // A linked run that does not exist falls back, once, to the latest succeeded run.
          if (runId !== linkedRun.current || !isNotFound(error))
            return setMessage(failure);
          linkedRun.current = null;
          gateway.list().then(
            (list) => {
              if (!active) return;
              const latest = latestSucceededRunId(list);
              if (latest === null || latest === runId)
                return setMessage(failure);
              setLatestId(latest);
              setRunId(latest);
            },
            () => {
              if (active) setMessage(failure);
            }
          );
        }
      );
    };
    read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [gateway, runId, reload, pollMs, pollMax, refreshList]);

  if (load.type === "forbidden")
    return <OperatorAccessRequired feature="instant-backtest" />;
  if (load.type === "loading")
    return <p className="text-muted-foreground text-sm">Loading series…</p>;
  if (load.type === "error")
    return (
      <p className="text-sm" role="alert">
        {load.message}
      </p>
    );

  const series = load.series.find(
    (entry) => seriesKey(entry) === selectedSeries
  );
  const visible = visibleSeries(load.series, universe);
  // An options definition runs on a store symbol, so it needs no stored bar series and has no
  // batch run over a universe of stored series.
  const storeRun = runsOptionsDefinition(form);
  // One run per series needs a universe with more than one stored series.
  const batchReady =
    !storeRun &&
    universe !== "all" &&
    !visible.fallback &&
    visible.series.length > 1;
  const plan = toUniverseSubmitInputs(form, visible.series);
  const runSeries = storeRun
    ? { symbol: optionsSymbol, timeframe: "1d" as const }
    : series;
  const request =
    runSeries === undefined ? null : toSubmitInput(form, runSeries);
  const canRun = request !== null && !("error" in request);

  const submit = async () => {
    if (request === null || "error" in request) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const created = await gateway.submit(request.input);
      setRun(created);
      setRunId(created.id);
      refreshList();
    } catch (error) {
      setMessage(describeMarketDataFailure(error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const submitUniverse = async () => {
    const label = universeChoiceLabel(universe);
    setSubmitting(true);
    setMessage(null);
    let submitted = 0;
    let failure: string | null = null;
    try {
      for (const input of plan.inputs) {
        await gateway.submit(input);
        submitted += 1;
      }
    } catch (error) {
      failure = describeMarketDataFailure(error).message;
    }
    setMessage(
      describeUniverseBatch({
        failure,
        label,
        notSubmitted: plan.inputs.length - submitted,
        plan,
        submitted,
      })
    );
    refreshList();
    setSubmitting(false);
  };

  const filteredRuns = runs.filter((entry) => {
    if (statusFilter === "all") return true;
    if (statusFilter === "running") {
      return entry.status === "queued" || entry.status === "running";
    }
    return entry.status === statusFilter;
  });
  const succeededCount = runs.filter(
    (entry) => entry.status === "succeeded"
  ).length;
  const runningCount = runs.filter(
    (entry) => entry.status === "queued" || entry.status === "running"
  ).length;
  const failedCount = runs.filter((entry) => entry.status === "failed").length;
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <SegmentedControl
          ariaLabel="Filter runs by status"
          onChange={setStatusFilter}
          options={[
            { count: runs.length, label: "All Runs", value: "all" },
            { count: succeededCount, label: "Succeeded", value: "succeeded" },
            { count: runningCount, label: "Running", value: "running" },
            { count: failedCount, label: "Failed", value: "failed" },
          ]}
          value={statusFilter}
        />
        <Button onClick={() => setDrawerOpen(true)} type="button">
          <Plus aria-hidden="true" className="size-4" />
          Run New Backtest
        </Button>
      </div>

      {load.series.length === 0 && !storeRun ? (
        <p className="rounded-lg border border-border bg-card px-4 py-3 text-muted-foreground text-sm">
          No stored bar series. Import bars with
          scripts/vertex-market-bars-import.ts first.
        </p>
      ) : null}

      {message === null || drawerOpen ? null : (
        <p
          className="rounded-lg border border-destructive-border bg-destructive-subtle px-4 py-3 text-destructive text-sm"
          role="alert"
        >
          {message}
        </p>
      )}

      <section
        aria-label="Recent runs"
        className="grid gap-3 rounded-xl border border-border bg-card p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-base">Recent runs</h2>
          <span className="font-mono text-muted-foreground text-xs tabular-nums">
            {filteredRuns.length} shown
          </span>
        </div>
        {filteredRuns.length === 0 ? (
          <p className="text-muted-foreground text-sm">No runs yet.</p>
        ) : (
          <div className="max-h-80 overflow-y-auto rounded-lg border border-border">
            <ul className="divide-y divide-border" data-click-private="">
              {filteredRuns.map((entry) => (
                <li key={entry.id}>
                  <button
                    aria-current={entry.id === runId ? "true" : undefined}
                    className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-muted/50 ${
                      entry.id === runId
                        ? "border-primary border-l-2 bg-primary-subtle/25 font-medium"
                        : ""
                    }`}
                    onClick={() => {
                      setRun(null);
                      setMessage(null);
                      setRunId(entry.id);
                      // Re-reads the run even when it is already selected.
                      setReload((count) => count + 1);
                    }}
                    type="button"
                  >
                    <span className="min-w-0 truncate">
                      {entry.spec.symbol} {entry.spec.timeframe} ·{" "}
                      {describeRule(entry.spec)}
                      {entry.strategySnapshot === null
                        ? ""
                        : ` · ${entry.strategySnapshot.name}`}
                    </span>
                    <span className="flex items-center gap-2 font-mono text-muted-foreground text-xs tabular-nums">
                      <span>
                        {" · "}
                        {entry.spec.from} to {entry.spec.to}
                      </span>{" "}
                      <Badge variant="outline">{entry.status}</Badge>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {run === null ? null : (
        <section
          aria-label="Backtest report"
          className="grid gap-4 rounded-xl border border-border bg-card p-4"
        >
          <h2 className="font-semibold text-lg">
            {run.spec.symbol} {run.spec.timeframe}, {describeRule(run.spec)},{" "}
            {run.spec.from} to {run.spec.to}
          </h2>
          <RunReport run={run} />
        </section>
      )}

      <TerminalDrawer
        description="Configure parameters and submit a research backtest run. No live orders."
        onOpenChange={setDrawerOpen}
        open={drawerOpen}
        title="Run New Backtest"
      >
        <form
          className="grid gap-4 md:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {storeRun ? (
            <StoreSymbolField
              form={form}
              onChange={setOptionsSymbol}
              value={optionsSymbol}
            />
          ) : (
            <>
              <UniverseSelect
                fallback={visible.fallback}
                onChange={(choice) => {
                  setUniverse(choice);
                  writeQuery(
                    { universe: choice },
                    { universe: DEFAULT_UNIVERSE_CHOICE }
                  );
                  applySeries(visibleSeries(load.series, choice).series[0]);
                }}
                selectClassName="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
                storedSymbols={load.series.map((entry) => entry.symbol)}
                value={universe}
              />
              <div className="grid gap-1">
                <label className="font-medium text-sm" htmlFor={seriesId}>
                  Symbol and timeframe
                </label>
                <TerminalSelect
                  id={seriesId}
                  onChange={(value) => {
                    const next = load.series.find(
                      (entry) => seriesKey(entry) === value
                    ) as InstantBacktestSeries;
                    setSelectedSeries(value);
                    setForm((current) => ({
                      ...current,
                      from: isoDate(next.firstT),
                      to: isoDate(next.lastT),
                    }));
                  }}
                  options={visible.series.map((entry) => ({
                    label: `${entry.symbol} ${entry.timeframe} (${isoDate(entry.firstT)} to ${isoDate(entry.lastT)})`,
                    value: seriesKey(entry),
                  }))}
                  triggerClassName="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
                  value={selectedSeries}
                />
              </div>
            </>
          )}
          <div className="grid gap-1">
            <label className="font-medium text-sm" htmlFor={strategyId}>
              Strategy (optional)
            </label>
            <TerminalSelect
              id={strategyId}
              onChange={(value) =>
                setForm((current) => ({
                  ...current,
                  strategyId: value,
                }))
              }
              options={[
                { label: "No linked strategy", value: "" },
                ...load.strategies.map((strategy) => ({
                  label: strategy.name,
                  value: strategy.id,
                })),
              ]}
              triggerClassName="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
              value={form.strategyId}
            />
          </div>
          <RuleFields
            form={form}
            linkedDefinition={linkedDefinition}
            series={series}
            setForm={setForm}
          />
          <CostFields form={form} setForm={setForm} />
          <NumberField
            label="Initial capital"
            onChange={(v) =>
              setForm((current) => ({ ...current, initialCapital: v }))
            }
            step={100}
            value={form.initialCapital}
          />
          <div className="grid gap-1">
            <label className="font-medium text-sm" htmlFor={fromId}>
              From
            </label>
            <input
              className="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
              id={fromId}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  from: event.target.value,
                }))
              }
              type="date"
              value={form.from}
            />
          </div>
          <div className="grid gap-1">
            <label className="font-medium text-sm" htmlFor={toId}>
              To
            </label>
            <input
              className="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm"
              id={toId}
              onChange={(event) =>
                setForm((current) => ({ ...current, to: event.target.value }))
              }
              type="date"
              value={form.to}
            />
          </div>
          <div className="flex flex-wrap items-end gap-3 md:col-span-2">
            <button
              className="min-h-11 rounded-md bg-primary px-4 font-medium text-primary-foreground text-sm disabled:opacity-60"
              disabled={submitting || !canRun}
              type="submit"
            >
              {submitting ? "Queuing…" : "Run backtest"}
            </button>
            {batchReady ? (
              <button
                className="min-h-11 rounded-md border border-border px-4 font-medium text-sm disabled:opacity-60"
                disabled={submitting || !canRun || plan.inputs.length === 0}
                onClick={() => {
                  void submitUniverse();
                }}
                type="button"
              >
                Run on every series in {universeChoiceLabel(universe)}
              </button>
            ) : null}
            {batchReady ? (
              <p
                className="text-muted-foreground text-sm"
                data-universe-plan=""
              >
                {describeUniversePlan(plan)}
              </p>
            ) : null}
            {request !== null && "error" in request ? (
              <p className="text-sm" role="status">
                {request.error}
              </p>
            ) : null}
            {message === null ? null : (
              <p className="text-destructive text-sm" role="alert">
                {message}
              </p>
            )}
          </div>
        </form>
      </TerminalDrawer>
    </div>
  );
};
