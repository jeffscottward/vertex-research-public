import type {
  ValuationRuleId,
  ValuationScanInsider,
  ValuationScanInsiderFilter,
  ValuationScanListFilter,
  ValuationScanListInput,
  ValuationScanListOutput,
  ValuationScanRow,
} from "@darkfactory/api";

import {
  formatPercent,
  formatRatio,
  newYorkDate,
} from "./valuation-screen-model.ts";

// View model of the whole-market valuation scan: filters, labels, summary lines and number
// formats. Research only: no order path.

export type ValuationScanFilters = Readonly<{
  list: ValuationScanListFilter;
  /** "2": the reel rule (P/S under 2). "1": the stricter owner filter (P/S under 1). */
  priceToSalesUnder: "2" | "1";
  insider: ValuationScanInsiderFilter;
  smallCapOnly: boolean;
}>;

/** Rows the page asks for at most; `matched` tells how many pass the filters. */
export const VALUATION_SCAN_PAGE_LIMIT = 500;

export const DEFAULT_SCAN_FILTERS: ValuationScanFilters = Object.freeze({
  insider: "any",
  list: "fullAndWide",
  priceToSalesUnder: "2",
  smallCapOnly: false,
});

export const LIST_FILTER_LABELS: Readonly<
  Record<ValuationScanListFilter, string>
> = {
  full: "Full",
  fullAndWide: "Full and wide",
  wide: "Wide",
};

export const INSIDER_FILTER_LABELS: Readonly<
  Record<ValuationScanInsiderFilter, string>
> = {
  any: "All",
  buying: "Insider buying",
  cluster: "Cluster buys",
};

/** The valuationScan.list input for the filters. */
export const scanListInput = (
  filters: ValuationScanFilters
): ValuationScanListInput => ({
  insider: filters.insider,
  limit: VALUATION_SCAN_PAGE_LIMIT,
  list: filters.list,
  priceToSalesUnder: filters.priceToSalesUnder,
  smallCapOnly: filters.smallCapOnly,
});

/** Net margin as a percent, the ratios with two decimals. */
export const formatRuleValue = (
  id: ValuationRuleId,
  value: number | null
): string => (id === "netMargin" ? formatPercent(value) : formatRatio(value));

/** "$1.2M", "$350K" or "$900": the dollar value of insider purchases. */
export const formatInsiderValue = (value: number): string => {
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `$${Math.round(value / 1e3)}K`;
  return `$${Math.round(value)}`;
};

/** "3 buyers, $1.2M, last 2026-12-18"; "at least" when a purchase had no price or shares. */
export const insiderSummary = (insider: ValuationScanInsider): string => {
  const buyers = `${insider.buyers} ${insider.buyers === 1 ? "buyer" : "buyers"}`;
  const value = `${insider.valueIncomplete ? "at least " : ""}${formatInsiderValue(insider.value)}`;
  return `${buyers}, ${value}, last ${newYorkDate(new Date(insider.lastAcceptedAt))}`;
};

/** The run line: date, counts per list and universe size. */
export const runSummary = (
  run: NonNullable<ValuationScanListOutput["run"]>
): string =>
  `Scan of ${run.asOf}: ${run.counts.full} full, ${run.counts.wide} wide, ${run.counts.outside} outside, ${run.counts.undecided} missing data; ${run.stored} of ${run.universe} listed stocks screened (warrants, units and preferreds left out).`;

/** "12 stocks match the filters" or "Showing 500 of 812 stocks that match the filters". */
export const matchedSummary = (matched: number, shown: number): string => {
  if (shown < matched)
    return `Showing ${shown} of ${matched} stocks that match the filters.`;
  return `${matched} ${matched === 1 ? "stock matches" : "stocks match"} the filters.`;
};

export type InsiderNote = Readonly<{
  text: string;
  tone: "info" | "warning";
}>;

/** Coverage of the insider flag: the window, or why the flag is missing or late. */
export const insiderNote = (
  insider: ValuationScanListOutput["insider"]
): InsiderNote => {
  if (!insider.available)
    return {
      text: "Insider data could not be read, so no row carries an insider flag and the insider filters match nothing.",
      tone: "warning",
    };
  const base = `Insider buying: open-market purchases (SEC Form 4, code P) in the last ${insider.days} days.`;
  if (!insider.overdue) return { text: base, tone: "info" };
  const newest =
    insider.newestCompleteDay === null
      ? "no complete day stored yet"
      : `newest complete day ${insider.newestCompleteDay}`;
  return {
    text: `${base} The Form 4 data is behind (${newest}); recent purchases may be missing.`,
    tone: "warning",
  };
};

/** Which data dates the row uses. */
export const scanDataDates = (row: ValuationScanRow): string =>
  [
    row.ttmThrough === null ? null : `TTM to ${row.ttmThrough}`,
    row.balanceDate === null ? null : `balance ${row.balanceDate}`,
  ]
    .filter((part) => part !== null)
    .join(", ");

/** "Sector · Industry", either alone, or an empty string. */
export const sectorLine = (row: ValuationScanRow): string =>
  [row.sector, row.industry].filter((part) => part !== null).join(" · ");
