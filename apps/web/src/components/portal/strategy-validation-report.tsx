import type { StrategyValidationReport } from "@darkfactory/api";
import type { ReactNode } from "react";

import { CAUSE_NO_CLOSED_TRADES, notDefined } from "./metric-null-text.ts";
import { ValidationTable } from "./strategy-validation-table.tsx";
import {
  curveChart,
  gateLabel,
  percent,
  signedPercent,
  VALIDATION_FAMILY_LABELS,
} from "./strategy-validations-model.ts";

// The report of one sealed validation (services/research/backtesting/validation.py): the gate first,
// then the out-of-sample result, and the checks behind it. Research only.

const CHART_WIDTH = 960;
const CHART_HEIGHT = 260;

type Report = StrategyValidationReport;

const Part = ({
  title,
  note,
  children,
}: Readonly<{ title: string; note: string; children: ReactNode }>) => (
  <section aria-label={title} className="space-y-2">
    <h4 className="font-semibold text-sm">{title}</h4>
    <p className="text-muted-foreground text-xs">{note}</p>
    {children}
  </section>
);

const GateSummary = ({ gate }: Readonly<{ gate: Report["gate"] }>) => {
  const describe = (ids: readonly string[]) =>
    gate.checks.filter((check) => ids.includes(check.id));
  const failed = describe(gate.failed);
  const notTested = describe(gate.notTested);
  const family =
    VALIDATION_FAMILY_LABELS[
      gate.family as keyof typeof VALIDATION_FAMILY_LABELS
    ];
  return (
    <div className="space-y-2" data-validation-gate={gate.status}>
      <p className="font-semibold text-lg">
        Gate: {gateLabel(gate.status, gate.failed.length)}
      </p>
      <p className="text-muted-foreground text-sm">
        Limits of the family “{family}”. This is a research judgement; it never
        allows a trade.
      </p>
      {failed.length === 0 ? (
        <p className="text-sm">No tested check failed.</p>
      ) : (
        <ValidationTable
          caption="Failed checks"
          columns={["Failed check", "Needed", "Result"]}
          rows={failed.map((check) => ({
            cells: [check.label, check.threshold, check.detail],
            key: check.id,
          }))}
        />
      )}
      {notTested.length === 0 ? null : (
        <p className="text-sm">
          The gate also needs these checks, which this run cannot test:{" "}
          {notTested.map((check) => check.label).join("; ")}.
        </p>
      )}
    </div>
  );
};

const Curve = ({ report }: Readonly<{ report: Report }>) => {
  const chart = curveChart(report.curve, CHART_WIDTH, CHART_HEIGHT);
  const { outOfSample } = report;
  return (
    <figure className="space-y-2">
      <svg
        aria-label={`Growth of 1 from ${outOfSample.from} to ${outOfSample.to}: strategy ${signedPercent(outOfSample.totalReturn)}, buy and hold ${signedPercent(outOfSample.buyHold.totalReturn)}`}
        className="h-auto w-full rounded-md border bg-background"
        role="img"
        viewBox={`0 -6 ${CHART_WIDTH} ${CHART_HEIGHT + 12}`}
      >
        <path
          d={chart.buyHold}
          fill="none"
          stroke="var(--muted-foreground)"
          strokeDasharray="5 4"
          strokeWidth={1.5}
        />
        <path
          d={chart.strategy}
          fill="none"
          stroke="var(--vx-gold)"
          strokeWidth={2}
        />
      </svg>
      <figcaption className="text-muted-foreground text-xs">
        Solid line: strategy, out of sample. Dashed line: buy and hold. Growth
        of 1 on a log scale, from {chart.low.toFixed(2)} to{" "}
        {chart.high.toFixed(2)}.
      </figcaption>
    </figure>
  );
};

const periodCells = (period: Report["stress"]["doubleCost"]): ReactNode[] => [
  signedPercent(period.totalReturn),
  signedPercent(period.annualReturn),
  signedPercent(period.maxDrawdown),
  period.sharpe.toFixed(2),
  period.trades,
  period.winRate === null
    ? notDefined(CAUSE_NO_CLOSED_TRADES)
    : percent(period.winRate),
];

const groupRows = (groups: Report["years"]) =>
  groups.map((group) => ({
    cells: [
      group.label,
      signedPercent(group.totalReturn),
      group.sharpe.toFixed(2),
      group.trades,
      group.bars,
    ],
    key: group.label,
  }));

const GROUP_COLUMNS = ["Return", "Sharpe", "Entries", "Bars"] as const;

const lookAhead = (changed: number | null): string =>
  changed === null
    ? "Not measured"
    : changed === 0
      ? "None"
      : `${changed} bars changed`;

export const StrategyValidationReportView = ({
  report,
}: Readonly<{ report: Report }>) => {
  const { outOfSample, overfitting, stress } = report;
  const { minimumTrackRecordBars: needed } = outOfSample;
  return (
    <div className="space-y-6">
      <GateSummary gate={report.gate} />
      <Part
        note={`Only past bars chose the parameter set of each test window. ${outOfSample.foldsWithProfit} of ${report.folds.length} windows made a profit. ${outOfSample.bars} bars; ${needed === null ? "no length is enough to show a Sharpe ratio above 0" : `${Math.ceil(needed)} bars are needed to show a Sharpe ratio above 0`}.`}
        title="Out-of-sample result"
      >
        <Curve report={report} />
        <ValidationTable
          caption="Out-of-sample result and stress runs"
          columns={[
            "Run",
            "Return",
            "Per year",
            "Worst fall",
            "Sharpe",
            "Trades",
            "Win rate",
          ]}
          rows={[
            {
              cells: ["Strategy", ...periodCells(outOfSample)],
              key: "strategy",
            },
            {
              cells: ["Double cost", ...periodCells(stress.doubleCost)],
              key: "double",
            },
            {
              cells: ["Orders one bar late", ...periodCells(stress.oneBarLate)],
              key: "late",
            },
            {
              cells: [
                "Buy and hold",
                signedPercent(outOfSample.buyHold.totalReturn),
                "Not in the report",
                signedPercent(outOfSample.buyHold.maxDrawdown),
                outOfSample.buyHold.sharpe.toFixed(2),
                "No trades",
                "No trades",
              ],
              key: "hold",
            },
          ]}
        />
      </Part>
      <Part
        note={`${overfitting.trials} trials count, with the earlier ones. The best case is “${overfitting.bestCase}” with a Sharpe ratio of ${overfitting.bestSharpe.toFixed(2)}; luck alone gives ${overfitting.luckSharpe.toFixed(2)}.`}
        title="Better than luck?"
      >
        <ValidationTable
          caption="Overfitting checks"
          columns={["Check", "Value"]}
          rows={[
            {
              cells: [
                "Deflated Sharpe ratio (chance that the best case beats luck)",
                percent(overfitting.deflatedSharpe),
              ],
              key: "dsr",
            },
            {
              cells: [
                "Probability of backtest overfitting",
                overfitting.pbo === null
                  ? notDefined("one case only")
                  : percent(overfitting.pbo),
              ],
              key: "pbo",
            },
            {
              cells: [
                "False discovery rate (q-value)",
                overfitting.qValue.toFixed(3),
              ],
              key: "q",
            },
            {
              cells: [
                "Other cases that hold",
                report.otherCasesThatHold === null
                  ? notDefined("one case only")
                  : percent(report.otherCasesThatHold),
              ],
              key: "others",
            },
          ]}
        />
      </Part>
      <Part
        note="Possible next years, made from blocks of past days."
        title="Play forward"
      >
        <ValidationTable
          caption="Play-forward paths"
          columns={[
            "Market",
            "Chance of a loss",
            "Bad case (5%)",
            "Middle case",
            "Good case (95%)",
            "Buy and hold: chance of a loss",
          ]}
          rows={report.playForward.map((row) => ({
            cells: [
              `${row.market}, ${row.paths} paths of ${row.horizonBars} bars`,
              percent(row.strategy.probabilityOfLoss),
              signedPercent(row.strategy.returnP5),
              signedPercent(row.strategy.returnP50),
              signedPercent(row.strategy.returnP95),
              percent(row.buyHold.probabilityOfLoss),
            ],
            key: row.market,
          }))}
        />
      </Part>
      <Part
        note="Where the out-of-sample result came from."
        title="Markets and years"
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <ValidationTable
            caption="Result by market"
            columns={["Market", ...GROUP_COLUMNS]}
            rows={groupRows(report.regimes)}
          />
          <ValidationTable
            caption="Result by year"
            columns={["Year", ...GROUP_COLUMNS]}
            rows={groupRows(report.years)}
          />
        </div>
      </Part>
      <Part
        note="The case with the best Sharpe ratio in each train window, and its result in the window after it."
        title="Walk-forward windows"
      >
        <ValidationTable
          caption="Walk-forward windows"
          columns={["Test window", "Case", "Return", "Sharpe", "Trades"]}
          rows={report.folds.map((fold) => ({
            cells: [
              `${fold.testFrom} to ${fold.testTo}`,
              fold.case,
              signedPercent(fold.testReturn),
              fold.testSharpe.toFixed(2),
              fold.testTrades,
            ],
            key: fold.testFrom,
          }))}
        />
      </Part>
      <Part
        note={`Every case over all bars, ${report.from} to ${report.to}. Look-ahead counts the bars whose decision changes when the rule can see later prices.`}
        title="Cases"
      >
        <ValidationTable
          caption="Cases"
          columns={["Case", "Sharpe", "Trades", "Look-ahead"]}
          rows={report.cases.map((item) => ({
            cells: [
              item.id,
              item.sharpe.toFixed(2),
              item.trades,
              lookAhead(item.changedByLaterBars),
            ],
            key: item.id,
          }))}
        />
      </Part>
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium text-sm">
          What this report cannot show
        </summary>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground text-sm">
          {report.limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      </details>
    </div>
  );
};
