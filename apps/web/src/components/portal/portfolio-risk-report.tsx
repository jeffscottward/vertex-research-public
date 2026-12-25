"use client";

// What: Portfolio "Risk" tab (card vertex-quants-md-risk-report). Shows the read-only risk report of
// the ibkr-monitor positions: a 3-line summary, 1-day historical VaR and ES, SPY-beta stress at
// -5/-10/-20%, net Greeks, names over 10% of net liquidation, pairs above 0.8 correlation, betas,
// coverage and assumptions. Read-only research numbers: no order, arming or risk setting.
// Used by: apps/web/src/components/portal/portfolio-tabs.tsx. See docs/vertex-rebuild/portfolio-risk-report.md.

import type { PortfolioRiskReportOutput } from "@darkfactory/api";
import {
  Button,
  Skeleton,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import { type ReactNode, useState } from "react";

import { OperatorAccessRequired } from "./agent-ops-client.tsx";
import type { ApiFailure } from "./api-failure.ts";
import {
  createBrowserPortfolioRiskGateway,
  type PortfolioRiskGateway,
} from "./portfolio-monitor-client.ts";
import { pct, signed, usd } from "./portfolio-monitor-model.ts";
import { PanelTitle, ScrollRegion } from "./portfolio-monitor-tables.tsx";
import { usePortfolioRiskReport } from "./use-portfolio-risk-report.ts";

const TABLE = "w-full min-w-max border-collapse text-sm tabular-nums";
const HEAD_ROW =
  "border-b border-border text-left text-xs text-muted-foreground [&>th]:bg-muted";
const CELL = "px-2 py-2 align-top";
const NOTE = "text-muted-foreground text-sm";

const ofNlv = (value: number | null): string =>
  pct(value, 1, "No NLV from IBKR");

const Section = ({
  children,
  id,
  title,
}: {
  readonly children: ReactNode;
  readonly id: string;
  readonly title: string;
}) => (
  <section aria-labelledby={id} className="space-y-3">
    <PanelTitle id={id}>{title}</PanelTitle>
    {children}
  </section>
);

const DataTable = ({
  caption,
  head,
  label,
  rows,
}: {
  readonly caption: string;
  readonly head: readonly string[];
  readonly label: string;
  readonly rows: readonly (readonly [string, readonly ReactNode[]])[];
}) => (
  <ScrollRegion label={label}>
    <Table className={TABLE} containerClassName="overflow-visible">
      <TableCaption className="sr-only">{caption}</TableCaption>
      <TableHeader>
        <TableRow className={HEAD_ROW}>
          {head.map((cell) => (
            <TableHead className={CELL} key={cell} scope="col">
              {cell}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(([key, cells]) => (
          <TableRow className="border-border border-b last:border-0" key={key}>
            {cells.map((cell, index) => (
              <TableCell className={CELL} key={head[index]}>
                {cell}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </ScrollRegion>
);

type ShareRiskRow = PortfolioRiskReportOutput["shareRisk"]["rows"][number];

const SHARE_RISK_STATUS = {
  clear: ["success", "Clear"],
  high: ["destructive", "At risk now"],
  incomplete: ["neutral", "Not fully checked"],
  watch: ["warning", "Watch"],
} as const satisfies Record<ShareRiskRow["status"], readonly [string, string]>;

const shares = (value: number): string =>
  `${value > 0 ? "+" : ""}${value.toLocaleString("en-US")}`;

const optionName = (row: ShareRiskRow): string =>
  `${row.underlying} ${row.expiry} ${row.strike} ${row.right}`;

const ShareRisk = ({
  report,
}: {
  readonly report: PortfolioRiskReportOutput;
}) => {
  const { cashSettled, feedProblem, notChecked, rows } = report.shareRisk;
  const notes = [
    rows.length === 0 && feedProblem === null && notChecked.length === 0
      ? "No short stock or fund option, and no long one that expiry can turn into shares now."
      : null,
    notChecked.length === 0
      ? null
      : `${notChecked.length} option rows not checked (${[...new Set(notChecked)].join(", ")}): futures options, or contracts that cannot be read.`,
    cashSettled === 0
      ? null
      : `${cashSettled} index option rows settle in cash and never create shares.`,
  ].filter((note): note is string => note !== null);
  return (
    <Section id="risk-shares" title="Options that can turn into shares">
      {feedProblem === null ? null : (
        <p className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning-foreground">
          {feedProblem}
        </p>
      )}
      {rows.length === 0 ? null : (
        <DataTable
          caption="Short stock and fund options and options close to expiry, with the shares that an exercise creates; the worst first."
          head={[
            "Option",
            "Status",
            "Why",
            "Net shares at expiry",
            "Time value",
            "Next ex-dividend (earliest estimate)",
          ]}
          label="Options that can turn into shares table"
          rows={rows.map((row) => {
            const [status, label] = SHARE_RISK_STATUS[row.status];
            return [
              row.id,
              [
                <div key="option">
                  <p>{optionName(row)}</p>
                  <p className="text-muted-foreground">
                    {`${row.side} ${row.contracts}: ${row.shares === null ? "IBKR values do not show 100 shares per contract" : `${shares(row.shares)} shares if exercised`}`}
                  </p>
                </div>,
                <StatusBadge key="status" status={status}>
                  {label}
                </StatusBadge>,
                <ul
                  className="max-w-xs space-y-1 whitespace-normal"
                  key="reasons"
                >
                  {row.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>,
                row.netSharesAtExpiry === null
                  ? "Not calculated"
                  : shares(row.netSharesAtExpiry),
                usd(row.extrinsic, 2, "No mark or price"),
                row.nextDividend === null
                  ? "No estimate"
                  : `from ${row.nextDividend.earliestExDate}, ${usd(row.nextDividend.amount, 2)}`,
              ],
            ];
          })}
        />
      )}
      {notes.map((note) => (
        <p className={NOTE} key={note}>
          {note}
        </p>
      ))}
    </Section>
  );
};

const ValueAtRisk = ({
  report,
}: {
  readonly report: PortfolioRiskReportOutput;
}) => {
  const { valueAtRisk, valueAtRiskNote } = report;
  return (
    <Section id="risk-var" title="Value at risk (1 day, historical)">
      {valueAtRisk === null ? null : (
        <DataTable
          caption={`Historical 1-day value at risk and expected shortfall over ${valueAtRisk.scenarios} days from ${valueAtRisk.from} to ${valueAtRisk.to}.`}
          head={["Confidence", "VaR", "VaR % NLV", "ES", "ES % NLV"]}
          label="Value at risk table"
          rows={valueAtRisk.levels.map((level) => [
            String(level.confidence),
            [
              pct(level.confidence * 100, 0),
              usd(level.valueAtRisk),
              ofNlv(level.valueAtRiskPct),
              usd(level.expectedShortfall),
              ofNlv(level.expectedShortfallPct),
            ],
          ])}
        />
      )}
      <p className={NOTE}>
        {valueAtRisk === null
          ? `Not computed: ${valueAtRiskNote ?? "no scenarios"}.`
          : `${valueAtRisk.scenarios} daily scenarios, ${valueAtRisk.from} to ${valueAtRisk.to}. Losses are positive.${valueAtRiskNote === null ? "" : ` ${valueAtRiskNote}.`}`}
      </p>
    </Section>
  );
};

const Stress = ({ report }: { readonly report: PortfolioRiskReportOutput }) => (
  <Section id="risk-stress" title={`${report.stress.benchmark}-beta stress`}>
    {report.stress.scenarios.length === 0 ? (
      <p className={NOTE}>
        Not computed: no name has a beta to {report.stress.benchmark}.
      </p>
    ) : (
      <DataTable
        caption={`Value change when ${report.stress.benchmark} falls 5, 10 and 20 percent and each name moves by its beta.`}
        head={[
          `${report.stress.benchmark} move`,
          "P&L",
          "% NLV",
          "Largest losses",
        ]}
        label="Stress table"
        rows={report.stress.scenarios.map((scenario) => [
          String(scenario.shockPct),
          [
            pct(scenario.shockPct, 0),
            signed(scenario.pnl),
            ofNlv(scenario.pnlPct),
            scenario.worst.length === 0
              ? "No name loses"
              : scenario.worst
                  .map((row) => `${row.underlying} ${signed(row.pnl)}`)
                  .join(", "),
          ],
        ])}
      />
    )}
  </Section>
);

const Greeks = ({ report }: { readonly report: PortfolioRiskReportOutput }) => {
  const { greeks } = report;
  return (
    <Section id="risk-greeks" title="Net Greeks">
      <DataTable
        caption="Net Greeks of all modelled positions, in dollars."
        head={["Measure", "Value"]}
        label="Net Greeks table"
        rows={[
          ["delta", ["Dollar delta", signed(greeks.deltaDollars)]],
          [
            "beta-delta",
            [
              `${report.stress.benchmark}-beta weighted delta`,
              signed(greeks.betaWeightedDeltaDollars, 0, "No beta"),
            ],
          ],
          [
            "gamma",
            ["Gamma (delta change per 1%)", signed(greeks.gammaDollarsPer1Pct)],
          ],
          ["vega", ["Vega (per vol point)", signed(greeks.vegaPerVolPoint)]],
          ["theta", ["Theta (per day)", signed(greeks.thetaPerDay)]],
          ["options", ["Options priced", String(greeks.optionsPriced)]],
        ]}
      />
    </Section>
  );
};

const Concentration = ({
  report,
}: {
  readonly report: PortfolioRiskReportOutput;
}) => {
  const { limitPct, rows } = report.concentration;
  return (
    <Section
      id="risk-concentration"
      title={`Concentration (over ${limitPct}% NLV)`}
    >
      {rows.length === 0 ? (
        <p className={NOTE}>No modelled position.</p>
      ) : (
        <DataTable
          caption={`Market value and dollar delta per underlying against net liquidation; names over ${limitPct} percent are flagged.`}
          head={[
            "Underlying",
            "Positions",
            "Market value",
            "% NLV",
            "Dollar delta",
            "Delta % NLV",
            "Flag",
          ]}
          label="Concentration table"
          rows={rows.map((row) => [
            row.underlying,
            [
              row.underlying,
              String(row.positions),
              usd(row.marketValue),
              ofNlv(row.marketValuePct),
              signed(row.deltaDollars),
              ofNlv(row.deltaPct),
              row.flagged ? (
                <StatusBadge status="warning">Over {limitPct}%</StatusBadge>
              ) : (
                <span className="text-muted-foreground">Within limit</span>
              ),
            ],
          ])}
        />
      )}
    </Section>
  );
};

const Correlation = ({
  report,
}: {
  readonly report: PortfolioRiskReportOutput;
}) => {
  const { flagged, flaggedCount, limit, pairsChecked } = report.correlation;
  return (
    <Section id="risk-correlation" title={`Correlation (above ${limit})`}>
      {flagged.length === 0 ? null : (
        <DataTable
          caption={`Pairs of names whose daily returns correlate above ${limit}.`}
          head={["Pair", "Correlation", "Days"]}
          label="Correlation table"
          rows={flagged.map((pair) => [
            `${pair.first}/${pair.second}`,
            [
              `${pair.first} / ${pair.second}`,
              pair.correlation.toFixed(2),
              String(pair.observations),
            ],
          ])}
        />
      )}
      <p className={NOTE}>
        {`${flaggedCount} of ${pairsChecked} pairs checked are above ${limit}.`}
      </p>
    </Section>
  );
};

const Betas = ({ report }: { readonly report: PortfolioRiskReportOutput }) =>
  report.stress.betas.length === 0 ? null : (
    <Section id="risk-betas" title={`Betas to ${report.stress.benchmark}`}>
      <DataTable
        caption={`Beta of each name's daily returns to ${report.stress.benchmark}.`}
        head={["Underlying", "Beta", "Days"]}
        label="Beta table"
        rows={report.stress.betas.map((row) => [
          row.underlying,
          [
            row.underlying,
            row.beta === null ? "No beta" : row.beta.toFixed(2),
            String(row.observations),
          ],
        ])}
      />
    </Section>
  );

const Coverage = ({
  report,
}: {
  readonly report: PortfolioRiskReportOutput;
}) => {
  const { missingHistory, modelled, positions, skipped } = report.coverage;
  return (
    <Section id="risk-coverage" title="Coverage and assumptions">
      <p className={NOTE}>
        {`${modelled} of ${positions} positions modelled.`}
      </p>
      {skipped.length === 0 ? null : (
        <ul
          aria-label="Positions not modelled"
          className="list-disc space-y-1 pl-5 text-sm"
        >
          {skipped.map((row) => (
            <li key={row.id}>{`${row.symbol}: ${row.reason}`}</li>
          ))}
        </ul>
      )}
      {missingHistory.length === 0 ? null : (
        <ul
          aria-label="Missing daily history"
          className="list-disc space-y-1 pl-5 text-sm"
        >
          {missingHistory.map((row) => (
            <li key={row.symbol}>{`${row.symbol} history: ${row.reason}`}</li>
          ))}
        </ul>
      )}
      <ul
        aria-label="Assumptions"
        className="list-disc space-y-1 pl-5 text-muted-foreground text-sm"
      >
        {report.assumptions.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </Section>
  );
};

const Failure = ({ failure }: { readonly failure: ApiFailure }) =>
  failure.kind === "forbidden" ? (
    <OperatorAccessRequired feature="ibkr-monitor" />
  ) : (
    <p
      className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning-foreground"
      role="alert"
    >
      {`Risk report not loaded (${failure.code}): ${failure.message}`}
    </p>
  );

export const PortfolioRiskReport = ({
  gateway: suppliedGateway,
}: {
  readonly gateway?: PortfolioRiskGateway;
}) => {
  const [gateway] = useState(
    () => suppliedGateway ?? createBrowserPortfolioRiskGateway()
  );
  const {
    state: { failure, loading, report },
    refresh,
  } = usePortfolioRiskReport(gateway);
  return (
    <div aria-busy={loading} className="space-y-6" data-risk-report="true">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-heading font-semibold text-lg">Portfolio risk</h2>
          <p className={NOTE}>
            {report === null
              ? "Read-only research report of the IBKR positions."
              : `Read-only research report. ${report.dataAsOf === null ? "IBKR sent no positions time" : `Positions as of ${report.dataAsOf}`}; built ${report.asOf}.`}
          </p>
        </div>
        <Button
          className="min-h-11"
          disabled={loading}
          onClick={refresh}
          type="button"
          variant="outline"
        >
          <RotateCcw aria-hidden="true" className="size-4" />
          Refresh
        </Button>
      </div>
      {failure === null ? null : <Failure failure={failure} />}
      {report === null ? (
        failure === null ? (
          <Skeleton className="h-48 w-full" data-testid="risk-loading" />
        ) : null
      ) : (
        <>
          <section
            aria-labelledby="risk-summary"
            className="space-y-2 rounded-lg border bg-card p-4"
          >
            <PanelTitle id="risk-summary">Summary</PanelTitle>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              {report.summary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          </section>
          <ShareRisk report={report} />
          <ValueAtRisk report={report} />
          <Stress report={report} />
          <Greeks report={report} />
          <Concentration report={report} />
          <Correlation report={report} />
          <Betas report={report} />
          <Coverage report={report} />
        </>
      )}
    </div>
  );
};
