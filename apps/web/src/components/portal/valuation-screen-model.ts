import type {
  ValuationList,
  ValuationRuleId,
  ValuationScreenRow,
} from "@darkfactory/api";

// View model of the valuation screen: row states, labels, number formats and the peer order.
// Research only: no order path.

export type ValuationRowState =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; row: ValuationScreenRow }>
  | Readonly<{ type: "error"; message: string; retryable: boolean }>;

export const RULE_LABELS: Readonly<Record<ValuationRuleId, string>> = {
  longTermDebtToEquity: "LT debt/equity < 0.5",
  netMargin: "Net margin > 0",
  priceToBook: "P/B < 5",
  priceToSales: "P/S < 2",
};

export const LIST_LABELS: Readonly<Record<ValuationList, string>> = {
  full: "Full screen",
  outside: "Outside",
  undecided: "Missing data",
  wide: "Wide net",
};

export const LIST_STATUS: Readonly<
  Record<ValuationList, "success" | "info" | "neutral" | "warning">
> = {
  full: "success",
  outside: "neutral",
  undecided: "warning",
  wide: "info",
};

const LIST_ORDER: Readonly<Record<ValuationList, number>> = {
  full: 0,
  outside: 2,
  undecided: 3,
  wide: 1,
};

/** "1.23", or "no data" for a missing value. */
export const formatRatio = (value: number | null): string =>
  value === null ? "no data" : value.toFixed(2);

/** "12.3%" with a sign for returns, or "no data". */
export const formatPercent = (value: number | null, signed = false): string => {
  if (value === null) return "no data";
  const text = `${(value * 100).toFixed(1)}%`;
  return signed && value > 0 ? `+${text}` : text;
};

/** "$4.8B", "$950M", or "no data". */
export const formatCap = (value: number | null): string => {
  if (value === null) return "no data";
  return value >= 1e9
    ? `$${(value / 1e9).toFixed(1)}B`
    : `$${Math.round(value / 1e6)}M`;
};

/** Why the row is in its list: the failed and unknown rules, or "All four rules pass". */
export const ruleSummary = (row: ValuationScreenRow): string => {
  const failed = row.rules
    .filter((rule) => rule.status === "fail")
    .map((rule) => `fails ${RULE_LABELS[rule.id]}`);
  const unknown = row.rules
    .filter((rule) => rule.status === "noData")
    .map((rule) => `no data for ${RULE_LABELS[rule.id]}`);
  const parts =
    failed.length + unknown.length === 0
      ? ["All four rules pass"]
      : [...failed, ...unknown];
  if (row.nonUsdFiler) parts.push("reports mainly in another currency");
  if (row.longTermDebtReported === false && row.longTermDebt === 0)
    parts.push("no debt reported");
  return parts.join("; ");
};

/** Which data dates the row uses. */
export const dataDates = (row: ValuationScreenRow): string =>
  [
    row.priceAsOf === null ? null : `price ${row.priceAsOf}`,
    row.ttmThrough === null ? null : `TTM to ${row.ttmThrough}`,
    row.balanceDate === null ? null : `balance ${row.balanceDate}`,
  ]
    .filter((part) => part !== null)
    .join(", ");

/** Unique upper-case symbols, first occurrence kept. */
export const uniqueSymbols = (
  groups: readonly (readonly string[])[]
): string[] => [
  ...new Set(groups.flat().map((symbol) => symbol.toUpperCase())),
];

/** `full` before `wide` (then outside, unknown), highest 1-year return first, unknown return last. */
export const compareRows = (
  a: ValuationScreenRow,
  b: ValuationScreenRow
): number =>
  LIST_ORDER[a.list] - LIST_ORDER[b.list] ||
  (b.return1y ?? Number.NEGATIVE_INFINITY) -
    (a.return1y ?? Number.NEGATIVE_INFINITY) ||
  a.symbol.localeCompare(b.symbol);

export type PeerView = Readonly<{
  /** Rows to show, in order: ready rows (sorted), then failed rows. */
  ready: readonly ValuationScreenRow[];
  failed: readonly (readonly [string, string, boolean])[];
  counts: Readonly<{ loaded: number; failed: number; pending: number }>;
}>;

/** The peer table: `full` and `wide` rows (or every row), failed rows always. */
export const peerView = (
  symbols: readonly string[],
  states: ReadonlyMap<string, ValuationRowState>,
  showAll: boolean
): PeerView => {
  const rows: ValuationScreenRow[] = [];
  const failed: [string, string, boolean][] = [];
  let pending = 0;
  for (const symbol of symbols) {
    const state = states.get(symbol);
    if (state === undefined || state.type === "loading") pending += 1;
    else if (state.type === "error")
      failed.push([symbol, state.message, state.retryable]);
    else rows.push(state.row);
  }
  return {
    counts: { failed: failed.length, loaded: rows.length, pending },
    failed,
    ready: rows
      .filter((row) => showAll || row.list === "full" || row.list === "wide")
      .sort(compareRows),
  };
};

/** Today's date in New York (the pick-list snapshot date). */
export const newYorkDate = (now: Date): string =>
  new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/New_York",
    year: "numeric",
  }).format(now);
