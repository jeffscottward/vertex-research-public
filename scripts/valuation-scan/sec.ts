// SEC EDGAR side of the whole-market valuation scan: ticker → CIK (company_tickers.json) and the
// XBRL frames API (one fact per filer and calendar period, for every filer at once). The frames of
// one CIK become a synthetic companyfacts document, so the per-symbol extraction
// (valuationFactsFromCompanyFacts) gives the same trailing twelve months, equity and long-term
// debt as the per-symbol valuation screen. Pure parsing only; the network calls live in
// collect.ts. Research only: no orders.

import { z } from "zod";

import type {
  CompanyFacts,
  XbrlRow,
} from "../../packages/api/src/deep-value-facts.ts";
import {
  VALUATION_FACT_TAGS,
  valuationFactsFromCompanyFacts,
} from "../../packages/api/src/valuation-screen.ts";
import { describeIssues } from "./universe.ts";

export const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";

export const frameUrl = (tag: string, period: string): string =>
  `https://data.sec.gov/api/xbrl/frames/us-gaap/${tag}/USD/${period}.json`;

const PLACEHOLDER_CONTACT = "owner@example.com";

/**
 * SEC asks for a descriptive User-Agent with a contact address. The same convention as the deep
 * value sources: SEC_USER_AGENT, else the contact from VERTEX_RESEARCH_CONTACT_EMAIL (never
 * committed; a placeholder when unset).
 */
export const secUserAgent = (
  env: Readonly<Record<string, string | undefined>>
): string =>
  env["SEC_USER_AGENT"] ||
  `Vertex Research ${env["VERTEX_RESEARCH_CONTACT_EMAIL"]?.trim() || PLACEHOLDER_CONTACT}`;

const TickersSchema = z.record(
  z.string(),
  z.object({ cik_str: z.number().int().positive(), ticker: z.string() })
);

/** Ticker (upper case) → CIK without leading zeros; the first entry of a ticker wins. */
export const parseCompanyTickers = (body: unknown): Map<string, string> => {
  const parsed = TickersSchema.safeParse(body);
  if (!parsed.success)
    throw new Error(
      `SEC company_tickers changed shape (${describeIssues(parsed.error)})`
    );
  const tickers = new Map<string, string>();
  for (const entry of Object.values(parsed.data)) {
    const ticker = entry.ticker.trim().toUpperCase();
    if (!tickers.has(ticker)) tickers.set(ticker, String(entry.cik_str));
  }
  return tickers;
};

/**
 * CIK of a symbol. SEC writes class shares with a dash (BRK-B); the symbol is also tried with a
 * dot, without the separator (BRKB) and without the class suffix (BRK): every share class of an
 * issuer has the same CIK.
 */
export const cikFor = (
  symbol: string,
  tickers: ReadonlyMap<string, string>
): string | null => {
  const separator = symbol.search(/[.-]/u);
  const base = separator < 0 ? symbol : symbol.slice(0, separator);
  const suffix = separator < 0 ? "" : symbol.slice(separator + 1);
  const candidates = [
    symbol,
    `${base}-${suffix}`,
    `${base}.${suffix}`,
    `${base}${suffix}`,
    base,
  ];
  for (const candidate of candidates) {
    const cik = tickers.get(candidate);
    if (cik !== undefined) return cik;
  }
  return null;
};

const DAY_MS = 864e5;
/** A duration frame can hold a period once half of it has passed (frames take the best-fitting period). */
const QUARTER_HALF_DAYS = 45;
/**
 * Quarter ends of balance-sheet instants. The debt rule looks for a debt tag in the 400 days
 * before the balance date, so a filer a quarter or more behind still needs that history.
 */
const INSTANT_FRAMES = 10;

export type FramePlan = Readonly<{
  /** CY{Y-2}…CY{Y}: fiscal years; rows become 10-K facts. */
  annual: readonly string[];
  /** CY{Y-2}Q1…CY{Y}Q4: fiscal quarters; rows become 10-Q facts. */
  quarters: readonly string[];
  /** CY{yyyy}Q{n}I: the last 10 quarter ends; balance-sheet instants. */
  instants: readonly string[];
}>;

/** The frame periods for a run on `asOf` (YYYY-MM-DD); periods that cannot have ended are skipped. */
export const planFrames = (asOf: string): FramePlan => {
  const day = Date.parse(asOf);
  const year = Number(asOf.slice(0, 4));
  const years = [year - 2, year - 1, year];
  const annual = years
    .filter((y) => Date.UTC(y, 6, 1) <= day)
    .map((y) => `CY${y}`);
  const quarters = years.flatMap((y) =>
    [1, 2, 3, 4]
      .filter(
        (q) => Date.UTC(y, 3 * (q - 1), 1) + QUARTER_HALF_DAYS * DAY_MS <= day
      )
      .map((q) => `CY${y}Q${q}`)
  );
  const instants = [year - 3, ...years]
    .reverse()
    .flatMap((y) =>
      [4, 3, 2, 1]
        .filter((q) => Date.UTC(y, 3 * q, 0) < day)
        .map((q) => `CY${y}Q${q}I`)
    )
    .slice(0, INSTANT_FRAMES);
  return { annual, instants, quarters };
};

/** "CY2024-CY2026, CY2024Q1-CY2026Q3, CY2025Q2I-CY2026Q3I" for the run note. */
export const describePlan = (plan: FramePlan): string =>
  [plan.annual, plan.quarters, [...plan.instants].reverse()]
    .map((periods) => `${periods[0]}-${periods.at(-1)}`)
    .join(", ");

/** Revenue and net income: duration facts. */
export const DURATION_TAGS: readonly string[] = [
  ...new Set([
    ...VALUATION_FACT_TAGS.revenue,
    ...VALUATION_FACT_TAGS.netIncome,
  ]),
];
/** Equity and every debt tag: instant facts. */
export const INSTANT_TAGS: readonly string[] = [
  ...new Set([...VALUATION_FACT_TAGS.equity, ...VALUATION_FACT_TAGS.debt]),
];

const FrameSchema = z.object({
  data: z.array(
    z.object({
      cik: z.number().int().positive(),
      end: z.string(),
      start: z.string().optional(),
      val: z.number(),
    })
  ),
});

export type FrameKind = "annual" | "quarter" | "instant";

type Quarter = Readonly<{ start: string; end: string; val: number }>;
interface TagFacts {
  quarters: Quarter[];
  rows: XbrlRow[];
}
/** CIK → us-gaap tag → frame facts. Only the CIKs of the universe are kept. */
export type FactStore = Map<string, Map<string, TagFacts>>;

const factsOf = (store: FactStore, cik: string, tag: string): TagFacts => {
  const tags = store.get(cik) ?? new Map<string, TagFacts>();
  store.set(cik, tags);
  const facts = tags.get(tag) ?? { quarters: [], rows: [] };
  tags.set(tag, facts);
  return facts;
};

/**
 * Adds one frame to the store and returns the facts it kept. A duration row without a start
 * date cannot be a fiscal period and is left out.
 */
export const addFrame = (
  store: FactStore,
  wanted: ReadonlySet<string>,
  tag: string,
  kind: FrameKind,
  body: unknown
): number => {
  const parsed = FrameSchema.safeParse(body);
  if (!parsed.success)
    throw new Error(
      `SEC frame ${tag} changed shape (${describeIssues(parsed.error)})`
    );
  let kept = 0;
  for (const fact of parsed.data.data) {
    const cik = String(fact.cik);
    if (!wanted.has(cik)) continue;
    const { end, start, val } = fact;
    if (kind === "instant") factsOf(store, cik, tag).rows.push({ end, val });
    else if (start === undefined) continue;
    else if (kind === "annual")
      factsOf(store, cik, tag).rows.push({ end, form: "10-K", start, val });
    else factsOf(store, cik, tag).quarters.push({ end, start, val });
    kept += 1;
  }
  return kept;
};

/** The next quarter starts at most 10 days after the previous one ends. */
const MAX_QUARTER_GAP_DAYS = 10;

/**
 * Quarter rows as 10-Q facts, plus year-to-date rows chained from 2 and 3 consecutive quarters
 * (start of the first, end of the last, sum of the values): the trailing twelve months need the
 * year-to-date period after the fiscal year end.
 */
export const quarterRows = (quarters: readonly Quarter[]): XbrlRow[] => {
  const sorted = [...quarters].sort((a, b) => a.start.localeCompare(b.start));
  const rows: XbrlRow[] = [];
  sorted.forEach((first, index) => {
    rows.push({ ...first, form: "10-Q" });
    let last = first;
    let val = first.val;
    for (const next of sorted.slice(index + 1, index + 3)) {
      const gap = (Date.parse(next.start) - Date.parse(last.end)) / DAY_MS;
      if (gap <= 0 || gap > MAX_QUARTER_GAP_DAYS) break;
      last = next;
      val += next.val;
      rows.push({ end: next.end, form: "10-Q", start: first.start, val });
    }
  });
  return rows;
};

/** The synthetic companyfacts document of one CIK. */
export const companyFactsOf = (
  tags: ReadonlyMap<string, TagFacts>
): CompanyFacts => {
  const group: CompanyFacts["facts"][string] = {};
  for (const [tag, facts] of tags)
    group[tag] = {
      units: { USD: [...facts.rows, ...quarterRows(facts.quarters)] },
    };
  return { facts: { "us-gaap": group } };
};

export type SecFields = Readonly<{
  revenueTtm: number | null;
  netIncomeTtm: number | null;
  ttmThrough: string | null;
  equity: number | null;
  balanceDate: string | null;
  longTermDebt: number | null;
  longTermDebtReported: boolean | null;
}>;

export const NO_SEC_FIELDS: SecFields = {
  balanceDate: null,
  equity: null,
  longTermDebt: null,
  longTermDebtReported: null,
  netIncomeTtm: null,
  revenueTtm: null,
  ttmThrough: null,
};

/** The SEC fields of a collect row for one CIK (all null when no frame had a fact for it). */
export const secFieldsOf = (
  tags: ReadonlyMap<string, TagFacts> | undefined
): SecFields => {
  if (tags === undefined) return NO_SEC_FIELDS;
  const facts = valuationFactsFromCompanyFacts(companyFactsOf(tags));
  return {
    balanceDate: facts.balanceDate ?? null,
    equity: facts.equity ?? null,
    longTermDebt: facts.longTermDebt ?? null,
    longTermDebtReported: facts.longTermDebtReported ?? null,
    netIncomeTtm: facts.netIncomeTtm?.value ?? null,
    revenueTtm: facts.revenueTtm?.value ?? null,
    ttmThrough: facts.revenueTtm?.through ?? null,
  };
};
