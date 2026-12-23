"use client";

import {
  VALUATION_RULE_IDS,
  VALUATION_SCAN_INSIDER_FILTERS,
  VALUATION_SCAN_LIST_FILTERS,
  type ValuationScanListOutput,
  type ValuationScanRow,
} from "@darkfactory/api";
import {
  Button,
  Panel,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import { useState } from "react";

import { TickerLink } from "../ticker-link.tsx";
import { SegmentedControl } from "./quant-controls.tsx";
import { useValuationScan } from "./use-valuation-scan.ts";
import {
  createBrowserValuationScanGateway,
  type ValuationScanGateway,
} from "./valuation-scan-client.ts";
import {
  formatRuleValue,
  INSIDER_FILTER_LABELS,
  insiderNote,
  insiderSummary,
  LIST_FILTER_LABELS,
  matchedSummary,
  runSummary,
  scanDataDates,
  sectorLine,
} from "./valuation-scan-model.ts";
import {
  formatCap,
  LIST_LABELS,
  LIST_STATUS,
  RULE_LABELS,
} from "./valuation-screen-model.ts";

// Whole market: the four valuation rules applied daily to every US listed stock (stored by the
// valuation-scan collector), with the insider-buying flag from stored SEC Form 4 purchases.
// Research only: no order, basket or plays action here.

const TABLE_LABEL = "Whole market scan";

const HEADERS = [
  "Symbol",
  "List",
  "P/S",
  "LT debt/equity",
  "Net margin",
  "P/B",
  "Market cap",
  "Insider buying",
  "Sector and industry",
  "Data dates",
] as const;

const LIST_OPTIONS = VALUATION_SCAN_LIST_FILTERS.map((value) => ({
  label: LIST_FILTER_LABELS[value],
  value,
}));

const INSIDER_OPTIONS = VALUATION_SCAN_INSIDER_FILTERS.map((value) => ({
  label: INSIDER_FILTER_LABELS[value],
  value,
}));

const InsiderCell = ({
  available,
  row,
}: Readonly<{ available: boolean; row: ValuationScanRow }>) =>
  row.insider === null ? (
    <TableCell className="text-muted-foreground">
      {available ? "None in window" : "Form 4 data not read"}
    </TableCell>
  ) : (
    <TableCell className="min-w-48 whitespace-normal">
      <span className="flex flex-wrap items-center gap-1">
        <StatusBadge status="success">Insider buying</StatusBadge>
        {row.insider.cluster ? (
          <StatusBadge status="info">Cluster</StatusBadge>
        ) : null}
      </span>
      <span className="mt-1 block text-xs">{insiderSummary(row.insider)}</span>
    </TableCell>
  );

const ScanRow = ({
  insiderAvailable,
  row,
}: Readonly<{ insiderAvailable: boolean; row: ValuationScanRow }>) => (
  <TableRow
    className={
      row.insider === null ? undefined : "border-l-4 border-l-success-border"
    }
    data-insider={row.insider === null ? undefined : "buying"}
  >
    <TableHead className="h-auto whitespace-normal font-medium" scope="row">
      <TickerLink symbol={row.symbol} />
      <span className="block font-normal text-muted-foreground text-xs">
        {row.name}
      </span>
    </TableHead>
    <TableCell>
      <StatusBadge status={LIST_STATUS[row.list]}>
        {LIST_LABELS[row.list]}
      </StatusBadge>
    </TableCell>
    {VALUATION_RULE_IDS.map((id) => {
      const rule = row.rules.find((item) => item.id === id);
      return (
        <TableCell
          className={rule?.status === "fail" ? "text-destructive" : undefined}
          key={id}
          title={`${RULE_LABELS[id]}: ${rule?.status ?? "noData"}`}
        >
          {formatRuleValue(id, rule?.value ?? null)}
        </TableCell>
      );
    })}
    <TableCell>
      {formatCap(row.marketCap)}
      {row.underFiveBillion === true ? (
        <span className="ml-1 text-muted-foreground text-xs">(under $5B)</span>
      ) : null}
    </TableCell>
    <InsiderCell available={insiderAvailable} row={row} />
    <TableCell className="min-w-40 max-w-60 whitespace-normal text-xs">
      {sectorLine(row)}
    </TableCell>
    <TableCell className="min-w-36 whitespace-normal text-muted-foreground text-xs">
      {scanDataDates(row)}
    </TableCell>
  </TableRow>
);

const ScanTable = ({
  insiderAvailable,
  loading,
  rows,
}: Readonly<{
  insiderAvailable: boolean;
  loading: boolean;
  rows: readonly ValuationScanRow[];
}>) => (
  <TableScroll
    aria-busy={loading}
    className={loading ? "opacity-60" : undefined}
    label={TABLE_LABEL}
    minWidth="76rem"
  >
    <Table className="w-full text-sm">
      <TableCaption className="sr-only">{TABLE_LABEL}</TableCaption>
      <TableHeader>
        <TableRow>
          {HEADERS.map((header) => (
            <TableHead key={header} scope="col">
              {header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <ScanRow
            insiderAvailable={insiderAvailable}
            key={row.symbol}
            row={row}
          />
        ))}
      </TableBody>
    </Table>
  </TableScroll>
);

const Body = ({
  loading,
  output,
  stale,
}: Readonly<{
  loading: boolean;
  output: ValuationScanListOutput | null;
  stale: boolean;
}>) => {
  if (output === null)
    return loading ? (
      <p
        aria-busy="true"
        className="p-4 text-muted-foreground text-sm"
        role="status"
      >
        Loading the whole-market scan…
      </p>
    ) : null;
  if (output.run === null)
    return (
      <div className="p-4 text-sm" role="status">
        <p className="font-medium">No whole-market scan stored yet</p>
        <p className="mt-1 text-muted-foreground">
          The daily collector has not stored a run. The per-symbol tables below
          still work.
        </p>
      </div>
    );
  if (output.rows.length === 0)
    return (
      <p className="p-4 text-muted-foreground text-sm" role="status">
        No stock in the {output.run.asOf} scan matches{" "}
        {stale ? "the previous" : "these"} filters.
      </p>
    );
  return (
    <ScanTable
      insiderAvailable={output.insider.available}
      loading={loading}
      rows={output.rows}
    />
  );
};

export const ValuationScanSection = ({
  gateway: injected,
}: Readonly<{ gateway?: ValuationScanGateway | undefined }>) => {
  const [gateway] = useState(
    () => injected ?? createBrowserValuationScanGateway()
  );
  const { filters, retry, setFilters, stale, state } = useValuationScan({
    gateway,
  });
  const { error, loading, output } = state;
  const note = output === null ? null : insiderNote(output.insider);

  return (
    <Panel
      description="The same four rules applied once a day to every US listed stock, read from the stored scan."
      flush
      headingId="valuation-scan-heading"
      title="Whole market"
    >
      <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <SegmentedControl
          ariaLabel="List"
          onChange={(list) => setFilters({ list })}
          options={LIST_OPTIONS}
          value={filters.list}
        />
        <SegmentedControl
          ariaLabel="Insider buying filter"
          onChange={(insider) => setFilters({ insider })}
          options={INSIDER_OPTIONS}
          value={filters.insider}
        />
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            checked={filters.priceToSalesUnder === "1"}
            className="size-4"
            onChange={(event) =>
              setFilters({
                priceToSalesUnder: event.target.checked ? "1" : "2",
              })
            }
            type="checkbox"
          />
          P/S under 1
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            checked={filters.smallCapOnly}
            className="size-4"
            onChange={(event) =>
              setFilters({ smallCapOnly: event.target.checked })
            }
            type="checkbox"
          />
          Under $5B only
        </label>
      </div>

      <div
        aria-live={loading ? "off" : "polite"}
        className="min-h-9 space-y-1 border-b px-4 py-2 text-xs"
        role="status"
      >
        {loading ? <p className="text-muted-foreground">Loading…</p> : null}
        {output?.run ? (
          <>
            <p>{runSummary(output.run)}</p>
            <p className="font-medium">
              {stale
                ? "Showing results for the previous filters."
                : matchedSummary(output.matched, output.rows.length)}
            </p>
          </>
        ) : null}
        {note === null ? null : (
          <p
            className={
              note.tone === "warning"
                ? "text-warning-foreground"
                : "text-muted-foreground"
            }
            data-tone={note.tone}
          >
            {note.text}
          </p>
        )}
      </div>

      {error === null ? null : (
        <div
          className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm"
          role="alert"
        >
          <span className="text-destructive">
            Could not read the whole-market scan: {error.message}
          </span>
          {error.retryable ? (
            <Button onClick={retry} size="sm" variant="outline">
              <RotateCcw aria-hidden="true" className="size-4" />
              Retry
            </Button>
          ) : null}
        </div>
      )}

      <div className="min-h-64">
        <Body loading={loading} output={output} stale={stale} />
      </div>

      <p className="border-t px-4 py-2 text-muted-foreground text-xs">
        {output?.run ? `Data: ${output.run.source}. ` : null}
        Research only: a list or an insider flag never authorizes a trade, and
        this section has no order action.
      </p>
    </Panel>
  );
};
