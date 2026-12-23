import {
  VALUATION_LIMITS,
  VALUATION_RULE_IDS,
  VALUATION_SMALL_CAP_LIMIT,
  type ValuationList,
  type ValuationRuleResult,
  type ValuationRuleStatus,
} from "./contracts/valuation-screen.ts";
import {
  type CompanyFacts,
  DEBT_PARTS,
  EQUITY,
  REVENUE,
  type XbrlRow,
} from "./deep-value-facts.ts";

// Pure parts of the valuation screen (reel DeuEgdKxJMe): trailing-twelve-month revenue and net
// income, equity and long-term debt at one balance date from SEC EDGAR XBRL company facts, the four
// rule values and the list. The network calls live in server/research-lenses.ts (screenValuationSymbol).
// Design: docs/vertex-rebuild/designs/valuation-screen/design.md. Research only: no order path.

const DAY_MS = 864e5;

// ProfitLoss includes minority interests: it is used only when NetIncomeLoss is missing.
const NET_INCOME = ["NetIncomeLoss", "ProfitLoss"] as const;
// Noncurrent long-term debt first (the Finviz "LT Debt/Equity" basis). Operating leases are left out.
const LONG_TERM_DEBT = [
  "LongTermDebtNoncurrent",
  "LongTermDebtAndCapitalLeaseObligations",
  "LongTermNotesPayable",
  "ConvertibleLongTermNotesPayable",
  // Last resort: total long-term debt including the current part (overstates, never understates).
  "LongTermDebt",
] as const;

type Groups = CompanyFacts["facts"];

const rowsOf = (groups: Groups, tag: string): XbrlRow[] =>
  groups["us-gaap"]?.[tag]?.units["USD"] ?? [];

// Length of a duration row (only rows with a start date reach it).
const days = (row: XbrlRow): number =>
  (Date.parse(row.end) - Date.parse(row.start as string)) / DAY_MS;

const near = (a: number, b: number, tolerance: number): boolean =>
  Math.abs(a - b) <= tolerance;

// Newest period first; a later filing wins for the same period.
const newestFirst = (rows: readonly XbrlRow[]): XbrlRow[] =>
  [...rows].sort(
    (a, b) =>
      b.end.localeCompare(a.end) || (b.filed ?? "").localeCompare(a.filed ?? "")
  );

export type Ttm = Readonly<{ value: number; through: string }>;

/**
 * Trailing twelve months for one duration tag: the latest fiscal year, plus the newest year-to-date
 * period after it, minus the same year-to-date period one year earlier. Without a newer 10-Q (or
 * without the prior-year period) the fiscal-year value is used.
 */
export const trailingTwelveMonths = (
  rows: readonly XbrlRow[]
): Ttm | undefined => {
  const sorted = newestFirst(rows.filter((row) => row.start !== undefined));
  const year = sorted.find(
    (row) => /10-K|20-F|40-F/u.test(row.form ?? "") && days(row) > 340
  );
  if (year === undefined) return undefined;
  const yearEnd = Date.parse(year.end);
  const toDate = sorted.find(
    (row) =>
      row.end > year.end &&
      days(row) < 340 &&
      near(Date.parse(row.start as string), yearEnd + DAY_MS, 10 * DAY_MS)
  );
  const prior =
    toDate === undefined
      ? undefined
      : sorted.find(
          (row) =>
            near(
              Date.parse(row.end),
              Date.parse(toDate.end) - 365 * DAY_MS,
              10 * DAY_MS
            ) && near(days(row), days(toDate), 10)
        );
  if (toDate === undefined || prior === undefined)
    return { through: year.end, value: year.val };
  return { through: toDate.end, value: year.val + toDate.val - prior.val };
};

// The tag whose trailing twelve months end last; the earlier tag wins a tie.
const newestTtm = (
  groups: Groups,
  tags: readonly string[]
): Ttm | undefined => {
  let best: Ttm | undefined;
  for (const tag of tags) {
    const ttm = trailingTwelveMonths(rowsOf(groups, tag));
    if (ttm !== undefined && (best === undefined || ttm.through > best.through))
      best = ttm;
  }
  return best;
};

const instants = (groups: Groups, tag: string): XbrlRow[] =>
  newestFirst(rowsOf(groups, tag).filter((row) => row.start === undefined));

export type ValuationFacts = Readonly<{
  revenueTtm?: Ttm;
  netIncomeTtm?: Ttm;
  equity?: number;
  balanceDate?: string;
  /** Absent when debt tags exist but none has a value at the balance date (rule unknown). */
  longTermDebt?: number;
  longTermDebtReported?: boolean;
}>;

// Debt due within a year: on a balance sheet with only these, noncurrent debt is 0.
const CURRENT_DEBT: readonly string[] = [
  "DebtCurrent",
  "LongTermDebtCurrent",
  "LongTermDebtAndCapitalLeaseObligationsCurrent",
];
// Every other debt tag the deep value score knows (notes, lines of credit): counted as long-term.
const OTHER_DEBT = [
  ...new Set(
    DEBT_PARTS.flat().filter(
      (tag) =>
        !(
          CURRENT_DEBT.includes(tag) ||
          (LONG_TERM_DEBT as readonly string[]).includes(tag)
        )
    )
  ),
];
const ALL_DEBT = [...LONG_TERM_DEBT, ...OTHER_DEBT, ...CURRENT_DEBT];
/** Every us-gaap tag the rules read (the whole-market collector fetches these SEC frames). */
export const VALUATION_FACT_TAGS = {
  debt: ALL_DEBT,
  equity: EQUITY,
  netIncome: NET_INCOME,
  revenue: REVENUE,
} as const;
// A debt tag last reported this long before the balance date counts as debt paid off.
const STALE_DEBT_DAYS = 400;

type Debt = Pick<ValuationFacts, "longTermDebt" | "longTermDebtReported">;

/**
 * Long-term debt at the balance date, in order: the noncurrent chain; else the largest other debt
 * tag (overlapping tags are never added, and the largest never understates; the deep value score
 * also takes the larger value); else 0 when only current debt is reported. With no debt tag at that date: 0
 * when no debt tag was reported in the 400 days before (debt paid off or never taken), else unknown.
 * The page marks every 0 without a debt value as "no debt reported".
 */
const debtAt = (groups: Groups, end: string): Debt => {
  const at = (tag: string) =>
    instants(groups, tag).find((instant) => instant.end === end);
  const chain = LONG_TERM_DEBT.map(at).find((row) => row !== undefined);
  if (chain !== undefined)
    return { longTermDebt: chain.val, longTermDebtReported: true };
  const other = OTHER_DEBT.flatMap((tag) => at(tag) ?? []);
  if (other.length > 0)
    return {
      longTermDebt: Math.max(...other.map((row) => row.val)),
      longTermDebtReported: true,
    };
  if (CURRENT_DEBT.some((tag) => at(tag) !== undefined))
    return { longTermDebt: 0, longTermDebtReported: true };
  const since = new Date(Date.parse(end) - STALE_DEBT_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const recent = ALL_DEBT.some((tag) =>
    rowsOf(groups, tag).some((row) => row.end >= since)
  );
  return recent
    ? { longTermDebtReported: false }
    : { longTermDebt: 0, longTermDebtReported: false };
};

/** Revenue and net income (trailing twelve months), equity and long-term debt at one balance date. */
export const valuationFactsFromCompanyFacts = (
  document: CompanyFacts
): ValuationFacts => {
  const groups = document.facts;
  const revenueTtm = newestTtm(groups, REVENUE);
  // Net margin divides two numbers of one period: net income must end where revenue ends.
  const netIncomeTtm = NET_INCOME.map((tag) =>
    trailingTwelveMonths(rowsOf(groups, tag))
  ).find((ttm) => ttm !== undefined && ttm.through === revenueTtm?.through);
  let equity: XbrlRow | undefined;
  for (const tag of EQUITY) {
    const row = instants(groups, tag)[0];
    if (row !== undefined && (equity === undefined || row.end > equity.end))
      equity = row;
  }
  return {
    ...(revenueTtm === undefined ? {} : { revenueTtm }),
    ...(netIncomeTtm === undefined ? {} : { netIncomeTtm }),
    ...(equity === undefined
      ? {}
      : {
          balanceDate: equity.end,
          equity: equity.val,
          ...debtAt(groups, equity.end),
        }),
  };
};

export type ValuationInput = Readonly<{
  /** A market cap from the data source; when known it is used instead of price x shares. */
  marketCap?: number | null;
  price?: number | null;
  sharesOutstanding?: number | null;
  revenueTtm?: number | null;
  netIncomeTtm?: number | null;
  equity?: number | null;
  longTermDebt?: number | null;
}>;

export type ValuationMetrics = Readonly<{
  marketCap: number | null;
  rules: readonly ValuationRuleResult[];
  list: ValuationList;
  underFiveBillion: boolean | null;
}>;

const known = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

const ratio = (top: number | null, bottom: number | null | undefined) =>
  top === null || !known(bottom) || bottom === 0 ? null : top / bottom;

const status = (
  value: number | null,
  passes: (value: number) => boolean
): ValuationRuleStatus =>
  value === null ? "noData" : passes(value) ? "pass" : "fail";

/** Rule values, statuses and the list for one ticker. Negative or zero equity fails P/B and LT debt/equity. */
export const classifyValuation = (input: ValuationInput): ValuationMetrics => {
  const marketCap = known(input.marketCap)
    ? input.marketCap
    : known(input.price) && known(input.sharesOutstanding)
      ? input.price * input.sharesOutstanding
      : null;
  const equity = known(input.equity) ? input.equity : null;
  const revenue =
    known(input.revenueTtm) && input.revenueTtm > 0 ? input.revenueTtm : null;
  const values = {
    longTermDebtToEquity: ratio(
      known(input.longTermDebt) ? input.longTermDebt : null,
      equity
    ),
    netMargin: ratio(
      known(input.netIncomeTtm) ? input.netIncomeTtm : null,
      revenue
    ),
    priceToBook: ratio(marketCap, equity),
    priceToSales: ratio(marketCap, revenue),
  };
  const negativeEquity = equity !== null && equity <= 0;
  const statuses: Record<
    (typeof VALUATION_RULE_IDS)[number],
    ValuationRuleStatus
  > = {
    longTermDebtToEquity: negativeEquity
      ? "fail"
      : status(
          values.longTermDebtToEquity,
          (value) => value < VALUATION_LIMITS.longTermDebtToEquity
        ),
    netMargin: status(
      values.netMargin,
      (value) => value > VALUATION_LIMITS.netMargin
    ),
    priceToBook: negativeEquity
      ? "fail"
      : status(
          values.priceToBook,
          (value) => value < VALUATION_LIMITS.priceToBook
        ),
    priceToSales: status(
      values.priceToSales,
      (value) => value < VALUATION_LIMITS.priceToSales
    ),
  };
  const rules = VALUATION_RULE_IDS.map((id) => ({
    id,
    limit: VALUATION_LIMITS[id],
    status: statuses[id],
    value: values[id],
  }));
  return {
    list: listOf(rules),
    marketCap,
    rules,
    underFiveBillion:
      marketCap === null ? null : marketCap < VALUATION_SMALL_CAP_LIMIT,
  };
};

/**
 * One list per ticker: a P/S fail is `outside`; a P/S without data is `undecided`; with P/S passing, all
 * pass is `full`, any fail is `wide`, and pass-or-no-data is `undecided`.
 */
const listOf = (rules: readonly ValuationRuleResult[]): ValuationList => {
  const [priceToSales, ...others] = rules.map((rule) => rule.status);
  if (priceToSales === "fail") return "outside";
  if (priceToSales === "noData") return "undecided";
  if (others.includes("fail")) return "wide";
  return others.every((rule) => rule === "pass") ? "full" : "undecided";
};
