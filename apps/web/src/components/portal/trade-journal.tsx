"use client";

// What: the read-only Trade Journal (/journal): KPIs, cumulative realized P&L, a per-symbol table
// and the chronological fill list, from the executions of one IBKR snapshot.
// Nothing here can place, change or cancel an order.
// See: trade-journal-model.ts (math), trade-journal-client.ts (loader), portfolio-monitor-client.ts.
import {
  latestExecutions,
  PORTFOLIO_MONITOR_MAX_ROWS,
  type PortfolioMonitorExecution,
  type PortfolioMonitorOutput,
  type PortfolioMonitorStatus,
} from "@darkfactory/api";
import {
  Badge,
  Button,
  cn,
  EmptyState,
  KpiCard,
  KpiRow,
  Panel,
  Skeleton,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { NotebookPen, RotateCcw } from "lucide-react";
import { useState } from "react";

import { TickerLink } from "../ticker-link.tsx";
import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import { type ApiFailureKind, describeApiFailure } from "./api-failure.ts";
import { accountDataWithheld } from "./portfolio-monitor-model.ts";
import { buildTradeJournalAutopsy } from "./trade-journal-autopsy.ts";
import { CumulativeRealizedChart } from "./trade-journal-chart.tsx";
import {
  createBrowserJournalLoader,
  type JournalSnapshotLoader,
  type JournalSource,
  useLoadOnce,
} from "./trade-journal-client.ts";
import {
  chronologicalFills,
  cumulativeRealized,
  formatExecutionRealized,
  formatMoney,
  formatNumber,
  formatPercent,
  formatSignedMoney,
  type JournalAttachedTradePlan,
  journalKpis,
  journalSymbolRows,
  journalTime,
  mergeJournalPlansWithFills,
  NO_LOSING_TRADES,
  NO_WINNING_TRADES,
  pnlTextClass,
  sideLabel,
} from "./trade-journal-model.ts";

export const JOURNAL_WINDOW_NOTICE =
  "IBKR only returns the current execution window (fills since the gateway's last reset, usually the current session). Older fills are not shown, so every total here covers this window only.";

const FAILURE_COPY: Readonly<
  Record<Exclude<ApiFailureKind, "forbidden">, string>
> = Object.freeze({
  error: "The journal could not load.",
  "not-configured":
    "The server has no IBKR snapshot service configured (IBKR_MONITOR_URL or VERTEX_PORTFOLIO_URL).",
  unauthorized: "Session expired. Sign in again.",
  unavailable:
    "The IBKR snapshot service or IB Gateway did not answer. Try again shortly.",
});

const FAILURE_TITLE: Readonly<
  Record<Exclude<ApiFailureKind, "forbidden">, string>
> = Object.freeze({
  error: "Journal request failed",
  "not-configured": "Not configured",
  unauthorized: "Session expired",
  unavailable: "IBKR snapshot service or IB Gateway did not return data",
});

const JournalFailure = ({
  kind,
  detail,
}: Readonly<{
  kind: Exclude<ApiFailureKind, "forbidden">;
  detail: string | null;
}>) => (
  <div
    className="space-y-1 rounded-md border border-border p-4"
    data-journal-failure={kind}
    role="status"
  >
    <p className="font-medium text-sm">{FAILURE_TITLE[kind]}</p>
    <p className="text-muted-foreground text-sm">{FAILURE_COPY[kind]}</p>
    {detail === null ? null : (
      <p className="font-mono text-muted-foreground text-xs">{detail}</p>
    )}
  </div>
);

const JournalKpiRow = ({
  executions,
}: Readonly<{ executions: readonly PortfolioMonitorExecution[] }>) => {
  const kpis = journalKpis(executions);
  return (
    <KpiRow label="Journal totals">
      <KpiCard
        hint={`${kpis.closing} closing`}
        label="Fills"
        value={kpis.fills}
      />
      <KpiCard
        hint="IBKR realized, already net of commissions"
        label="Realized P&L"
        value={
          <span className={pnlTextClass(kpis.realized)}>
            {formatSignedMoney(kpis.realized)}
          </span>
        }
      />
      <KpiCard
        hint="Already included in realized P&L"
        label="Commissions"
        value={formatMoney(kpis.commissions)}
      />
      <KpiCard
        hint={`${kpis.wins} won · ${kpis.losses} lost`}
        label="Win rate"
        value={formatPercent(kpis.winRate)}
      />
      <KpiCard
        label="Avg win"
        value={
          <span className={pnlTextClass(kpis.avgWin)}>
            {formatSignedMoney(kpis.avgWin, NO_WINNING_TRADES)}
          </span>
        }
      />
      <KpiCard
        label="Avg loss"
        value={
          <span className={pnlTextClass(kpis.avgLoss)}>
            {formatSignedMoney(kpis.avgLoss, NO_LOSING_TRADES)}
          </span>
        }
      />
    </KpiRow>
  );
};

const SymbolTable = ({
  executions,
}: Readonly<{ executions: readonly PortfolioMonitorExecution[] }>) => (
  <TableScroll label="Fills by symbol" minWidth="40rem">
    <Table className="text-sm">
      <TableCaption className="sr-only">Fills by symbol</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Symbol</TableHead>
          <TableHead numeric>Fills</TableHead>
          <TableHead numeric>Bought</TableHead>
          <TableHead numeric>Sold</TableHead>
          <TableHead numeric>Realized</TableHead>
          <TableHead numeric>Commissions</TableHead>
          <TableHead numeric>Win rate</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {journalSymbolRows(executions).map((row) => (
          <TableRow
            data-sectype={row.secType}
            data-symbol={row.symbol}
            key={`${row.secType}:${row.symbol}`}
          >
            <TableCell>
              {row.secType === "STK" || row.secType === "" ? (
                <TickerLink symbol={row.symbol} />
              ) : (
                <span>
                  {row.symbol}{" "}
                  <span className="text-muted-foreground text-xs">
                    {row.secType}
                  </span>
                </span>
              )}
            </TableCell>
            <TableCell numeric>{row.fills}</TableCell>
            <TableCell numeric>{formatNumber(row.bought)}</TableCell>
            <TableCell numeric>{formatNumber(row.sold)}</TableCell>
            <TableCell className={pnlTextClass(row.realized)} numeric>
              {formatSignedMoney(row.realized)}
            </TableCell>
            <TableCell numeric>{formatMoney(row.commissions)}</TableCell>
            <TableCell numeric>{formatPercent(row.winRate)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </TableScroll>
);

const FillTable = ({
  executions,
}: Readonly<{ executions: readonly PortfolioMonitorExecution[] }>) => (
  <TableScroll label="Fills, oldest first" minWidth="52rem">
    <Table className="text-sm">
      <TableCaption className="sr-only">Fills, oldest first</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Time</TableHead>
          <TableHead>Symbol</TableHead>
          <TableHead>Side</TableHead>
          <TableHead numeric>Shares</TableHead>
          <TableHead numeric>Price</TableHead>
          <TableHead numeric>Commission</TableHead>
          <TableHead numeric>Realized</TableHead>
          <TableHead>Exchange</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {chronologicalFills(executions).map((execution, index) => (
          <TableRow
            data-exec-id={execution.execId}
            key={`${execution.execId}-${index}`}
          >
            <TableCell className="font-mono text-xs">
              {journalTime(execution.time)}
            </TableCell>
            <TableCell>
              <TickerLink symbol={execution.symbol} />
            </TableCell>
            <TableCell>{sideLabel(execution.side)}</TableCell>
            <TableCell numeric>{formatNumber(execution.shares)}</TableCell>
            <TableCell numeric>{formatMoney(execution.price)}</TableCell>
            <TableCell numeric>{formatMoney(execution.commission)}</TableCell>
            <TableCell className={pnlTextClass(execution.realized)} numeric>
              {formatExecutionRealized(execution)}
            </TableCell>
            <TableCell>{execution.exchange}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </TableScroll>
);

const JournalStatusLine = ({
  status,
  withheld,
}: Readonly<{ status: PortfolioMonitorStatus; withheld: string | null }>) => (
  <p
    className="text-muted-foreground text-xs"
    data-journal-connected={status.connected ? "true" : "false"}
    data-journal-withheld={withheld === null ? "false" : "true"}
    role="note"
  >
    {withheld ??
      `Gateway connected · ${
        status.dataAsOf === null
          ? "No IBKR data received since the gateway connected"
          : `data as of ${status.dataAsOf}`
      }`}
  </p>
);

const JournalAutopsySection = ({
  executions,
  plans,
}: Readonly<{
  executions: readonly PortfolioMonitorExecution[];
  plans?: readonly JournalAttachedTradePlan[] | undefined;
}>) => {
  const autopsy = buildTradeJournalAutopsy(executions, plans);
  if (autopsy.closedTradeCount === 0 || autopsy.expectancy === null)
    return null;

  return (
    <div className="space-y-6" data-journal="autopsy">
      <Panel
        description="Read-only behavioral autopsy, tilt/revenge detection, US 30-day wash-sale watch, and losing-trade process classification over IBKR executions."
        title="Behavioral autopsy & risk hygiene"
      >
        <div className="space-y-4">
          <KpiRow label="Behavioral autopsy summary">
            <KpiCard
              label="Profit factor"
              value={
                autopsy.profitFactor === null
                  ? "Needs wins & losses"
                  : autopsy.profitFactor.toFixed(2)
              }
            />
            <KpiCard
              label="Expectancy / trade"
              value={
                <span className={pnlTextClass(autopsy.expectancy)}>
                  {formatSignedMoney(autopsy.expectancy)}
                </span>
              }
            />
            <KpiCard
              label="Tilt / revenge flags"
              value={
                <span
                  className={
                    autopsy.tiltFlags.length > 0
                      ? "text-destructive"
                      : "text-success-foreground"
                  }
                >
                  {autopsy.tiltFlags.length} (
                  {formatSignedMoney(autopsy.tiltPnlImpact)})
                </span>
              }
            />
            <KpiCard
              label="30-day wash-sale watch"
              value={
                <span
                  className={
                    autopsy.washSaleFlags.length > 0
                      ? "text-destructive"
                      : "text-success-foreground"
                  }
                >
                  {autopsy.washSaleFlags.length} ($
                  {autopsy.washSaleAtRiskLoss.toFixed(0)})
                </span>
              }
            />
          </KpiRow>

          {autopsy.topLeaks.length > 0 ? (
            <div className="space-y-2" data-journal="top-leaks">
              <h3 className="font-medium text-foreground text-sm">
                Top ranked leaks
              </h3>
              <ul className="space-y-2">
                {autopsy.topLeaks.map((leak) => (
                  <li
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm"
                    key={leak.id}
                  >
                    <div>
                      <span className="font-medium text-foreground">
                        {leak.title}
                      </span>
                      <p className="text-muted-foreground text-xs">
                        {leak.detail}
                      </p>
                    </div>
                    <Badge variant="outline">
                      ${leak.impactDollars.toFixed(2)}
                    </Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <TableScroll label="Session window P&L" minWidth="32rem">
            <Table data-journal="session-buckets">
              <TableCaption className="sr-only">
                Realized P&L by US/Eastern session window
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Session window</TableHead>
                  <TableHead className="text-right">Trades</TableHead>
                  <TableHead className="text-right">Win rate</TableHead>
                  <TableHead className="text-right">Realized P&L</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {autopsy.sessionBuckets.map((bucket) => (
                  <TableRow key={bucket.id}>
                    <TableCell className="font-medium">
                      {bucket.label}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {bucket.trades}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatPercent(bucket.winRate)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "text-right tabular-nums",
                        pnlTextClass(bucket.realized)
                      )}
                    >
                      {formatSignedMoney(bucket.realized)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScroll>

          {autopsy.washSaleFlags.length > 0 ? (
            <div className="space-y-2" data-journal="wash-sales">
              <h3 className="font-medium text-foreground text-sm">
                US 30-day wash-sale window flags
              </h3>
              <p className="text-muted-foreground text-xs">
                Research aid only; verify disallowed loss basis adjustments
                against broker 1099-B statements.
              </p>
              <TableScroll label="US 30-day wash-sale flags" minWidth="36rem">
                <Table>
                  <TableCaption className="sr-only">
                    US 30-day wash-sale window flags
                  </TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Symbol</TableHead>
                      <TableHead>Loss date</TableHead>
                      <TableHead>Repurchase</TableHead>
                      <TableHead className="text-right">Days apart</TableHead>
                      <TableHead>Clear after</TableHead>
                      <TableHead className="text-right">At-risk loss</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {autopsy.washSaleFlags.map((flag) => (
                      <TableRow key={flag.tradeKey}>
                        <TableCell className="font-medium">
                          {flag.symbol}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {flag.lossDate}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {flag.repurchaseDate}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {flag.daysApart}d
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {flag.clearDate}
                        </TableCell>
                        <TableCell className="text-right text-destructive tabular-nums">
                          ${flag.lossAmount.toFixed(2)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableScroll>
            </div>
          ) : null}

          {autopsy.postMortems.length > 0 ? (
            <div className="space-y-2" data-journal="post-mortems">
              <h3 className="font-medium text-foreground text-sm">
                Losing-trade post-mortem ({autopsy.processLossCount} process ·{" "}
                {autopsy.cleanLossCount} clean variance)
              </h3>
              <TableScroll label="Losing-trade post-mortem" minWidth="42rem">
                <Table>
                  <TableCaption className="sr-only">
                    Losing-trade process post-mortem
                  </TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Symbol</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Realized</TableHead>
                      <TableHead>Evidence</TableHead>
                      <TableHead>Corrective rule</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {autopsy.postMortems.map((row) => (
                      <TableRow key={row.tradeKey}>
                        <TableCell className="font-medium">
                          {row.symbol}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{row.category}</Badge>
                        </TableCell>
                        <TableCell className="text-right text-destructive tabular-nums">
                          {formatSignedMoney(row.realized)}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs">
                          {row.reason}
                        </TableCell>
                        <TableCell className="text-xs">{row.rule}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableScroll>
            </div>
          ) : null}
        </div>
      </Panel>
    </div>
  );
};

export const JournalReport = ({
  executions: received,
  status,
  account,
  plans,
}: Readonly<{
  executions: readonly PortfolioMonitorExecution[];
  status?: PortfolioMonitorStatus;
  account?: PortfolioMonitorOutput["account"];
  plans?: readonly JournalAttachedTradePlan[] | undefined;
}>) => {
  // Why fills are not shown (gateway not live, or account mode mismatch); null when they are.
  const withheld =
    status === undefined
      ? null
      : accountDataWithheld({
          account: account ?? {
            count: 0,
            mode: null,
            modeConfirmedAt: null,
            modeError: "not-reported",
            modeSource: null,
          },
          status,
        });
  const statusLine =
    status === undefined ? null : (
      <JournalStatusLine status={status} withheld={withheld} />
    );
  const executions = latestExecutions(received);
  const mergedPlans =
    plans !== undefined && plans.length > 0
      ? mergeJournalPlansWithFills(plans, executions)
      : [];
  const plansPanel =
    mergedPlans.length > 0 ? (
      <Panel
        description="Entry thesis and both attached exit sides (profit target + stop/max-loss) logged for every trade."
        flush
        title="Planned & attached exit journal"
      >
        <div className="overflow-x-auto" data-journal="attached-plans">
          <table className="w-full text-left text-sm">
            <thead className="border-border border-b text-muted-foreground text-xs">
              <tr>
                <th className="px-4 py-2 font-medium">Contract</th>
                <th className="px-4 py-2 font-medium">Entry thesis</th>
                <th className="px-4 py-2 font-medium">Profit target</th>
                <th className="px-4 py-2 font-medium">Stop / max loss</th>
                <th className="px-4 py-2 font-medium">Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {mergedPlans.map((row) => (
                <tr key={row.plan.id}>
                  <td className="px-4 py-2 font-medium">
                    {row.plan.contractLabel}
                  </td>
                  <td className="px-4 py-2 text-muted-foreground">
                    {row.plan.attachedExitPlan.entryThesis}
                  </td>
                  <td className="px-4 py-2 text-success-foreground">
                    ${row.plan.attachedExitPlan.profitTargetPrice.toFixed(2)}
                  </td>
                  <td className="px-4 py-2 text-destructive">
                    ${row.plan.attachedExitPlan.stopLossPrice.toFixed(2)}
                  </td>
                  <td className="px-4 py-2">
                    {row.realizedPnl === null
                      ? row.plan.status
                      : `${row.outcome} (${formatSignedMoney(row.realizedPnl)})`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    ) : null;
  if (received.length === 0)
    return (
      <div className="space-y-4">
        {statusLine}
        {plansPanel}
        <EmptyState
          description={
            withheld ??
            "IBKR reported no fills in the current execution window."
          }
          icon={<NotebookPen />}
          title={withheld === null ? "No fills yet" : "Fills withheld"}
        />
      </div>
    );
  return (
    <div className="space-y-6" data-journal="report">
      {statusLine}
      {plansPanel}
      {received.length >= PORTFOLIO_MONITOR_MAX_ROWS ? (
        <p
          className="text-sm text-warning-foreground"
          data-journal-notice="cap"
          role="note"
        >
          Showing the first {PORTFOLIO_MONITOR_MAX_ROWS} fills; older fills in
          the window were cut off.
        </p>
      ) : null}
      <JournalKpiRow executions={executions} />
      <Panel title="Cumulative realized P&L">
        <CumulativeRealizedChart points={cumulativeRealized(executions)} />
      </Panel>
      <JournalAutopsySection executions={executions} plans={plans} />
      <Panel flush title="By symbol">
        <SymbolTable executions={executions} />
      </Panel>
      <Panel
        description="Every fill in the window, oldest first."
        flush
        title="Fills"
      >
        <FillTable executions={executions} />
      </Panel>
    </div>
  );
};

export interface TradeJournalProps {
  /** Test seam; defaults to the browser API client for `source`. */
  readonly load?: JournalSnapshotLoader;
  /** Optional planned/submitted trades with attached exits to display in the journal. */
  readonly plans?: readonly JournalAttachedTradePlan[] | undefined;
  /** From the server environment; null sends no request and shows "not configured". */
  readonly source: JournalSource | null;
}

export const TradeJournal = ({
  source,
  load: supplied,
  plans,
}: TradeJournalProps) => {
  const [load] = useState<JournalSnapshotLoader | null>(() =>
    source === null ? null : (supplied ?? createBrowserJournalLoader(source))
  );
  const [reloadKey, setReloadKey] = useState(0);
  const state = useLoadOnce(load, reloadKey);
  const busy = state.type === "loading";

  const body = (() => {
    if (state.type === "idle")
      return <JournalFailure detail={null} kind="not-configured" />;
    if (state.type === "loading")
      return (
        <div aria-busy="true" className="space-y-4" role="status">
          <span className="sr-only">Loading fills</span>
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      );
    if (state.type === "error") {
      const failure = describeApiFailure(state.error);
      if (failure.kind === "forbidden")
        return <OperatorAccessRequired feature="ibkr-monitor" />;
      return (
        <JournalFailure
          detail={`${failure.code}: ${failure.message}`}
          kind={failure.kind}
        />
      );
    }
    return (
      <JournalReport
        account={state.value.account}
        executions={state.value.executions}
        plans={plans}
        status={state.value.status}
      />
    );
  })();

  return (
    <div className="space-y-4" data-journal-state={state.type}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p
          className="max-w-prose text-muted-foreground text-sm"
          data-journal-notice="window"
          role="note"
        >
          {JOURNAL_WINDOW_NOTICE} Read-only: nothing here can place, change or
          cancel an order.
        </p>
        <Button
          disabled={load === null || busy}
          onClick={() => setReloadKey((key) => key + 1)}
          size="sm"
          variant="outline"
        >
          <RotateCcw
            aria-hidden="true"
            className={cn("size-4", busy && "motion-safe:animate-spin")}
          />
          Refresh
        </Button>
      </div>
      {body}
    </div>
  );
};
