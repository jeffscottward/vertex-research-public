"use client";

import {
  type FinvizField,
  type FinvizPart,
  type FinvizSeries,
  type FinvizStockDetail,
  finvizSections,
} from "@darkfactory/api";
import { type ReactNode, useState } from "react";

import { QuantLabChart } from "../../components/portal/quant-lab-charts.tsx";
import { TickerLink } from "../../components/ticker-link.tsx";
import {
  createBrowserFinvizGateway,
  type FinvizGateway,
} from "../finviz/finviz-client.ts";
import { FinvizRead } from "../finviz/finviz-read.tsx";
import { Block, DataTable } from "../openbb/panel-parts.tsx";

// Finviz tab of /stock/<SYMBOL>: the parsed Finviz page of one symbol with its source and read time.
// Values are text as Finviz shows them. Research only: nothing here is an input of an order.

const NOT_ON_PAGE = "Not on the Finviz page";
const NOT_READ = "This part of the Finviz page could not be read";

const emptyText = (detail: FinvizStockDetail, part: FinvizPart): string =>
  detail.unreadParts.includes(part) ? NOT_READ : NOT_ON_PAGE;

/** Two fields can share a label ("EPS next Y"): their explanation tells them apart. */
const fieldName = (
  field: FinvizField,
  fields: readonly FinvizField[]
): string =>
  fields.filter(({ label }) => label === field.label).length > 1
    ? `${field.label} (${field.hint})`
    : field.label;

const Fields = ({ fields }: Readonly<{ fields: readonly FinvizField[] }>) => (
  <dl className="divide-y divide-border">
    {fields.map((field) => (
      <div
        className="flex items-baseline justify-between gap-4 px-4 py-1.5 text-sm"
        key={`${field.label}|${field.hint}`}
      >
        <dt className="text-muted-foreground">{fieldName(field, fields)}</dt>
        <dd className="text-right font-medium tabular-nums">{field.value}</dd>
      </div>
    ))}
  </dl>
);

const Tickers = ({
  empty,
  symbols,
}: Readonly<{ empty: string; symbols: readonly string[] }>) =>
  symbols.length === 0 ? (
    <p className="p-4 text-muted-foreground text-sm" data-empty="">
      {empty}
    </p>
  ) : (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2">
      {symbols.map((symbol) => (
        <li key={symbol}>
          <TickerLink
            className="inline-flex min-h-11 min-w-11 items-center"
            symbol={symbol}
          />
        </li>
      ))}
    </ul>
  );

const SERIES = [
  ["eps", "Earnings per share", "USD, diluted"],
  ["sales", "Sales", "USD millions"],
  ["shares", "Shares outstanding", "Millions"],
] as const;

const SeriesCharts = ({
  period,
  series,
}: Readonly<{ period: string; series: FinvizSeries }>) =>
  SERIES.filter(([key]) => series[key].length > 0).map(([key, title, unit]) => (
    <QuantLabChart
      key={key}
      model={{
        ariaLabel: `${title}, ${period}: ${series[key].map((point) => `${point.period} ${point.value}`).join(", ")}`,
        items: series[key].map((point) => ({
          label: point.period,
          token: "chart-1" as const,
          value: point.value,
        })),
        kind: "bars",
        primaryLegend: title,
        subtitle: unit,
        title: `${title}, ${period}`,
        yLabel: unit,
      }}
    />
  ));

const HolderTable = ({
  empty,
  rows,
  title,
}: Readonly<{
  empty: string;
  rows: FinvizStockDetail["holders"]["funds"];
  title: string;
}>) => (
  <DataTable
    caption={title}
    columns={[
      [title, (row) => row.name],
      ["Owned", (row) => `${row.percent.toFixed(2)}%`],
    ]}
    empty={empty}
    minWidth="18rem"
    rowKey={(row) => row.name}
    rows={rows}
  />
);

/** Rows can repeat on the page, so the position is part of the key. */
const numbered = <Row extends object>(rows: readonly Row[]) =>
  rows.map((row, index) => ({ ...row, id: String(index) }));

const Part = ({
  children,
  id,
  note,
  title,
}: Readonly<{
  children: ReactNode;
  id: string;
  note: string;
  title: string;
}>) => (
  <Block description={note} id={`finviz-${id}`} title={title}>
    {children}
  </Block>
);

const Detail = ({ detail }: Readonly<{ detail: FinvizStockDetail }>) => (
  <>
    <div>
      <h2 className="font-semibold text-lg">{detail.name}</h2>
      <p className="text-muted-foreground text-sm">{detail.tags.join(" · ")}</p>
    </div>
    <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
      {finvizSections(detail.fields).map(({ fields, title }) => (
        <Part
          id={title.toLowerCase().replaceAll(" ", "_")}
          key={title}
          note="As shown by Finviz"
          title={title}
        >
          <Fields fields={fields} />
        </Part>
      ))}
    </div>
    <details className="rounded-xl border border-border bg-card px-4 text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center font-medium">
        What the field names mean
      </summary>
      <dl className="grid gap-x-8 gap-y-1 pb-4 md:grid-cols-2">
        {detail.fields.map(({ hint, label }) => (
          <div className="flex flex-wrap gap-x-2" key={`${label}|${hint}`}>
            <dt className="font-medium">{label}</dt>
            <dd className="text-muted-foreground">{hint}</dd>
          </div>
        ))}
      </dl>
    </details>
    <div className="grid items-start gap-4 md:grid-cols-2">
      <Part id="peers" note="Companies Finviz compares it with" title="Peers">
        <Tickers empty={emptyText(detail, "peers")} symbols={detail.peers} />
      </Part>
      <Part id="held-by" note="ETFs that hold it" title="Held by">
        <Tickers empty={emptyText(detail, "heldBy")} symbols={detail.heldBy} />
      </Part>
    </div>
    <Part
      id="financials"
      note="Fiscal years and quarters"
      title="Earnings and sales"
    >
      {detail.financials === null ? (
        <p className="p-4 text-muted-foreground text-sm" data-empty="">
          {emptyText(detail, "financials")}
        </p>
      ) : (
        <div className="grid gap-4 p-4 md:grid-cols-2 xl:grid-cols-3">
          <SeriesCharts period="annual" series={detail.financials.annual} />
          <SeriesCharts
            period="quarterly"
            series={detail.financials.quarterly}
          />
        </div>
      )}
    </Part>
    <Part
      id="analyst-actions"
      note="Newest first"
      title="Analyst rating and target changes"
    >
      <DataTable
        caption="Analyst rating and target changes"
        columns={[
          ["Date", (row) => row.date],
          ["Action", (row) => row.action],
          ["Analyst", (row) => row.firm],
          ["Rating", (row) => row.rating],
          ["Price target", (row) => row.target],
        ]}
        empty={emptyText(detail, "analystActions")}
        rowKey={(row) => row.id}
        rows={numbered(detail.analystActions)}
      />
    </Part>
    <Part
      id="holders"
      note="Largest managers and funds, percent of shares owned"
      title="Institutional holders"
    >
      <div className="grid items-start gap-4 md:grid-cols-2">
        <HolderTable
          empty={emptyText(detail, "managers")}
          rows={detail.holders.managers}
          title="Managers"
        />
        <HolderTable
          empty={emptyText(detail, "funds")}
          rows={detail.holders.funds}
          title="Funds"
        />
      </div>
    </Part>
    <Part
      id="insider-trades"
      note="The Filings tab has the SEC Form 4 data, which comes first"
      title="Insider trades"
    >
      <DataTable
        caption="Insider trades"
        columns={[
          ["Insider", (row) => row.name],
          ["Role", (row) => row.relationship],
          ["Date", (row) => row.date],
          ["Transaction", (row) => row.transaction],
          ["Cost", (row) => row.cost],
          ["Shares", (row) => row.shares],
          ["Value (USD)", (row) => row.value],
          [
            "Form 4",
            (row) =>
              row.filingUrl === null ? (
                "No SEC link"
              ) : (
                <a
                  aria-label={`SEC Form 4, ${row.name}, ${row.date}`}
                  className="inline-flex min-h-11 items-center underline underline-offset-4"
                  href={row.filingUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  SEC ↗
                </a>
              ),
          ],
        ]}
        empty={emptyText(detail, "insiderTrades")}
        minWidth="52rem"
        rowKey={(row) => row.id}
        rows={numbered(detail.insiderTrades)}
      />
    </Part>
  </>
);

/** The tab reads one procedure of the gateway. */
export type FinvizTabGateway = Pick<FinvizGateway, "stock">;

export const FinvizTab = ({
  gateway: supplied,
  symbol,
}: Readonly<{ gateway?: FinvizTabGateway | undefined; symbol: string }>) => {
  const [gateway] = useState(() => supplied ?? createBrowserFinvizGateway());
  return (
    <section
      aria-label={`${symbol} on Finviz`}
      className="space-y-4"
      data-finviz-tab={symbol}
    >
      <FinvizRead
        name={symbol}
        read={() => gateway.stock({ symbol })}
        what={`Finviz data for ${symbol}`}
      >
        {({ detail }) => <Detail detail={detail} />}
      </FinvizRead>
    </section>
  );
};
