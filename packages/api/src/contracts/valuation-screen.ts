import { z } from "zod";

// Valuation screen (researchLenses.valuationScreen): the four Finviz "Valuation" filters from the
// Instagram reel DeuEgdKxJMe (Steven Jacobson, 2026-10-20), computed on demand for one ticker from
// SEC EDGAR XBRL facts and daily bars. Each ticker lands in one list. Research only: a list never
// authorizes a trade, and nothing here can place, change or cancel an order.
// Design: docs/vertex-rebuild/designs/valuation-screen/design.md.

export const VALUATION_RULE_IDS = [
  "priceToSales",
  "longTermDebtToEquity",
  "netMargin",
  "priceToBook",
] as const;

/**
 * full: all four rules pass. wide: P/S passes, another rule fails. outside: P/S fails.
 * undecided: a rule has no data, so the list cannot be decided.
 */
export const VALUATION_LISTS = [
  "full",
  "wide",
  "outside",
  "undecided",
] as const;
export const VALUATION_RULE_STATUSES = ["pass", "fail", "noData"] as const;

/** A rule passes when the value is strictly below its limit (net margin: strictly above 0). */
export const VALUATION_LIMITS = {
  longTermDebtToEquity: 0.5,
  netMargin: 0,
  priceToBook: 5,
  priceToSales: 2,
} as const satisfies Readonly<
  Record<(typeof VALUATION_RULE_IDS)[number], number>
>;

/** The creator "mostly" reviews names under this market cap; a tag, never a filter. */
export const VALUATION_SMALL_CAP_LIMIT = 5e9;

/**
 * The owner's consumer favorites before he saves his own pick list. Victoria's Secret trades as
 * VSXY (SEC and Yahoo, checked 2026-12-15); the old ticker VSCO has no bars.
 */
export const VALUATION_DEFAULT_FAVORITES = ["MNST", "VSXY", "CAKE"] as const;

/** Where the owner's favorites are stored (a pick list in Postgres, pickLists.import). */
export const VALUATION_FAVORITES_LIST = {
  name: "Consumer favorites",
  slug: "consumer-favorites",
  source: "owner",
  sourceLabel: "Owner",
} as const;

/** Consumer peers screened next to the favorites: beverages, apparel, retail, restaurants, leisure. */
export const VALUATION_CONSUMER_PEERS = [
  "CELH",
  "KO",
  "PEP",
  "KDP",
  "COKE",
  "FIZZ",
  "DECK",
  "CROX",
  "ONON",
  "NKE",
  "BIRK",
  "LULU",
  "RL",
  "TPR",
  "ANF",
  "URBN",
  "AEO",
  "BKE",
  "GAP",
  "BOOT",
  "BURL",
  "TJX",
  "ROST",
  "ULTA",
  "BBWI",
  "COST",
  "SFM",
  "TXRH",
  "EAT",
  "WING",
  "CMG",
  "DRI",
  "CAVA",
  "SHAK",
  "DPZ",
  "ELF",
  "PLNT",
  "YETI",
] as const;

const num = z.number().nullable();
const day = z.string().max(10).nullable();

export const ValuationRuleResultSchema = z.object({
  id: z.enum(VALUATION_RULE_IDS),
  limit: z.number(),
  status: z.enum(VALUATION_RULE_STATUSES),
  value: num,
});

export const ValuationScreenRowSchema = z.object({
  /** SEC balance-sheet date of equity and long-term debt. */
  balanceDate: day,
  equity: num,
  errors: z.array(z.string().max(300)).max(10),
  list: z.enum(VALUATION_LISTS),
  longTermDebt: num,
  /**
   * false: no debt tag at the balance date; longTermDebt is then 0 (no debt tag in the 400 days
   * before) or null (unknown).
   */
  longTermDebtReported: z.boolean().nullable(),
  marketCap: num,
  name: z.string().max(200).nullable(),
  netIncomeTtm: num,
  nonUsdFiler: z.boolean(),
  price: num,
  priceAsOf: day,
  /** Last adjusted close over the first of the last 252 bars, minus 1. */
  return1y: num,
  revenueTtm: num,
  rules: z.array(ValuationRuleResultSchema).length(VALUATION_RULE_IDS.length),
  symbol: z.string().max(12),
  /** End date of the trailing-twelve-month revenue and net income. */
  ttmThrough: day,
  underFiveBillion: z.boolean().nullable(),
});

export type ValuationRuleId = (typeof VALUATION_RULE_IDS)[number];
export type ValuationList = (typeof VALUATION_LISTS)[number];
export type ValuationRuleStatus = (typeof VALUATION_RULE_STATUSES)[number];
export type ValuationRuleResult = z.infer<typeof ValuationRuleResultSchema>;
export type ValuationScreenRow = z.infer<typeof ValuationScreenRowSchema>;
