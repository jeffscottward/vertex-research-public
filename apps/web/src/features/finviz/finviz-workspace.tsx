"use client";

import {
  FINVIZ_LISTS,
  type FinvizIndustryRow,
  type FinvizListDetail,
  type FinvizListId,
  type FinvizListRow,
} from "@darkfactory/api";
import { PageHeader, Panel } from "@darkfactory/ui";
import {
  DataTable,
  type DataTableColumn,
} from "@darkfactory/ui/client/data-table";
import { useState } from "react";

import { writeQuery } from "../../components/portal/backtest-lab-query.ts";
import { SegmentedPills } from "../../components/portal/portal-controls.tsx";
import { TickerLink } from "../../components/ticker-link.tsx";
import {
  createBrowserFinvizGateway,
  type FinvizGateway,
} from "./finviz-client.ts";
import { FinvizRead } from "./finviz-read.tsx";
import {
  compactText,
  DEFAULT_FINVIZ_VIEW,
  FINVIZ_PATTERNS,
  FINVIZ_SECTIONS,
  type FinvizView,
  isPattern,
  parseFinvizView,
  percentText,
  priceText,
  ratioText,
  relativeVolume,
  sectionOf,
  signedPercentText,
  usdCompactText,
} from "./finviz-views.ts";

// /finviz: the ready-made Finviz lists and the industry valuation, each read when its view opens.
// Research only: nothing here is an input of a score, a pick list or an order.
// See: docs/vertex-rebuild/designs/finviz-lists/design.md.

type ListColumn = DataTableColumn<FinvizListRow>;

const number = <Row,>(
  id: string,
  header: string,
  value: (row: Row) => number | null,
  text: (value: number | null) => string
): DataTableColumn<Row> => ({
  align: "right",
  cell: (row) => text(value(row)),
  header,
  id,
  value,
});

const COMPANY: readonly ListColumn[] = [
  {
    cell: ({ ticker }) => (
      <TickerLink
        className="inline-flex min-h-11 min-w-11 items-center"
        symbol={ticker}
      />
    ),
    header: "Ticker",
    id: "ticker",
    rowHeader: true,
    value: ({ ticker }) => ticker,
  },
  { header: "Company", id: "name", value: ({ name }) => name },
];

const FACTS: readonly ListColumn[] = [
  { header: "Industry", id: "industry", value: ({ industry }) => industry },
  { header: "Country", id: "country", value: ({ country }) => country },
  number(
    "market_cap",
    "Market cap",
    ({ marketCap }) => marketCap,
    usdCompactText
  ),
];

const QUOTE: readonly ListColumn[] = [
  number("price", "Price", ({ price }) => price, priceText),
  number("change", "Change", ({ change }) => change, signedPercentText),
  number("volume", "Volume", ({ volume }) => volume, compactText),
  number(
    "relative_volume",
    "Volume / average",
    ({ averageVolume, volume }) => relativeVolume(volume, averageVolume),
    ratioText
  ),
];

const RATING: ListColumn = {
  cell: ({ analystActions }) =>
    analystActions.length === 0 ? (
      "Not on the Finviz page"
    ) : (
      <ul className="space-y-1">
        {analystActions.map(({ action, date, firm, rating }) => (
          <li key={`${date}|${firm}|${rating}`}>
            {[date, firm, action, rating]
              .filter((part) => part !== "")
              .join(" · ")}
          </li>
        ))}
      </ul>
    ),
  header: "Analyst action",
  id: "rating",
  value: ({ analystActions }) => analystActions[0]?.firm,
};

const columnsOf = (list: FinvizListId): readonly ListColumn[] => {
  if (FINVIZ_LISTS[list].kind === "pattern") return [...COMPANY, ...FACTS];
  return list === "upgrades" || list === "downgrades"
    ? [...COMPANY, RATING, ...FACTS, ...QUOTE]
    : [...COMPANY, ...FACTS, ...QUOTE];
};

const names = (count: number): string =>
  `${count} ${count === 1 ? "name" : "names"}`;

const ListTable = ({
  detail: { rows, total },
  list,
}: Readonly<{ detail: FinvizListDetail; list: FinvizListId }>) => {
  const { kind, label } = FINVIZ_LISTS[list];
  return (
    <Panel
      data-finviz-list={list}
      description={
        <span className="text-xs">
          {rows.length < total
            ? `The first ${rows.length} of ${names(total)}, in the order of Finviz. The link above opens the full list.`
            : `${names(total)}.`}
          {kind === "pattern"
            ? " Finviz gives no price on this page."
            : " Prices and volume are from the last session that Finviz has."}
        </span>
      }
      flush
      headingId="finviz-list"
      title={label}
    >
      {rows.length === 0 ? (
        <p className="p-4 text-muted-foreground text-sm" data-empty="">
          This Finviz list has no names now.
        </p>
      ) : (
        <DataTable
          caption={<span className="sr-only">{label} on Finviz</span>}
          className="text-sm"
          columns={columnsOf(list)}
          rowKey={({ ticker }) => ticker}
          rows={rows}
        />
      )}
    </Panel>
  );
};

const INDUSTRY_COLUMNS: readonly DataTableColumn<FinvizIndustryRow>[] = [
  {
    header: "Industry",
    id: "name",
    rowHeader: true,
    value: ({ name }) => name,
  },
  number(
    "market_cap",
    "Market cap",
    ({ marketCap }) => marketCap,
    usdCompactText
  ),
  number("pe", "P/E", ({ pe }) => pe, ratioText),
  number("forward_pe", "Forward P/E", ({ forwardPe }) => forwardPe, ratioText),
  number("peg", "PEG", ({ peg }) => peg, ratioText),
  number("ps", "P/S", ({ ps }) => ps, ratioText),
  number("pb", "P/B", ({ pb }) => pb, ratioText),
  number("pc", "P/Cash", ({ pc }) => pc, ratioText),
  number("pfcf", "P/FCF", ({ pfcf }) => pfcf, ratioText),
  number("eps_past", "EPS past 5Y", ({ epsPast5Y }) => epsPast5Y, percentText),
  number("eps_next", "EPS next 5Y", ({ epsNext5Y }) => epsNext5Y, percentText),
  number(
    "sales_past",
    "Sales past 5Y",
    ({ salesPast5Y }) => salesPast5Y,
    percentText
  ),
  number("change", "Change", ({ change }) => change, signedPercentText),
  number("volume", "Volume", ({ volume }) => volume, compactText),
];

const IndustryTable = ({
  rows,
}: Readonly<{ rows: readonly FinvizIndustryRow[] }>) => (
  <Panel
    data-finviz-industries=""
    description={
      <span className="text-xs">
        {rows.length} industries. EPS and sales are growth per year. Select a
        column header to sort.
      </span>
    }
    flush
    headingId="finviz-industries"
    title="Industry valuation"
  >
    <DataTable
      caption={<span className="sr-only">Industry valuation on Finviz</span>}
      className="text-sm"
      columns={INDUSTRY_COLUMNS}
      rowKey={({ name }) => name}
      rows={rows}
    />
  </Panel>
);

const View = ({
  gateway,
  view,
}: Readonly<{ gateway: FinvizGateway; view: FinvizView }>) =>
  view === "industries" ? (
    <FinvizRead
      name={view}
      read={() => gateway.industries()}
      what="Industry valuation"
    >
      {({ detail }) => <IndustryTable rows={detail.rows} />}
    </FinvizRead>
  ) : (
    <FinvizRead
      name={view}
      read={() => gateway.list({ list: view })}
      what={`Finviz list ${FINVIZ_LISTS[view].label}`}
    >
      {({ detail }) => <ListTable detail={detail} list={view} />}
    </FinvizRead>
  );

export const FinvizWorkspace = ({
  gateway: supplied,
  initial,
}: Readonly<{ gateway?: FinvizGateway | undefined; initial: FinvizView }>) => {
  const [gateway] = useState(() => supplied ?? createBrowserFinvizGateway());
  const [view, setView] = useState(initial);
  const open = (next: FinvizView) => {
    setView(next);
    writeQuery({ view: next }, { view: DEFAULT_FINVIZ_VIEW });
  };
  return (
    <div className="space-y-6">
      <PageHeader
        description="Ready-made Finviz lists and the valuation of each industry. Finviz is read when you open a view."
        title="Finviz lists"
      />
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedPills
          ariaLabel="Finviz view"
          onChange={open}
          options={FINVIZ_SECTIONS}
          value={sectionOf(view)}
        />
        {isPattern(view) ? (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            Pattern
            <select
              className="min-h-11 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onChange={(event) =>
                open(parseFinvizView({ view: event.target.value }))
              }
              value={view}
            >
              {FINVIZ_PATTERNS.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <section
        aria-label="Finviz content"
        className="space-y-4"
        data-finviz-view={view}
      >
        <View gateway={gateway} key={view} view={view} />
      </section>
    </div>
  );
};
