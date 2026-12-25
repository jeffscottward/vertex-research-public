import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  VALUATION_LISTS,
  ValuationRuleResultSchema,
} from "./valuation-screen.ts";

// Whole-market valuation scan (valuationScan.*): option (a) of
// docs/vertex-rebuild/designs/valuation-screen/design.md. A daily collector
// (scripts/valuation-scan) reads the US listed-stock universe (Nasdaq screener: price and market
// cap) and SEC EDGAR XBRL frames (revenue, net income, equity, long-term debt for every filer),
// and pushes one row per stock with a write key (valuationScan.collect). The server applies the
// same four rules as the per-symbol valuation screen and stores the run in Postgres.
// valuationScan.list reads the newest run, filters it (list, P/S under 2 or under 1, small caps)
// and flags insider buying from the stored SEC Form 4 purchases (openbb.insiderPurchases).
// Research only: a list or an insider flag never authorizes a trade, and nothing here can place,
// change or cancel an order.

/** Rows one collect may push: every US listed stock with margin. */
export const VALUATION_SCAN_MAX_ROWS = 12_000;
/**
 * Body limit of one collect: a pushed row is about 350 bytes of JSON, so a whole-market run is over
 * the 1 MiB limit of the other oRPC routes. 8 MiB leaves 699 bytes for each of the 12,000 rows.
 */
export const VALUATION_SCAN_REQUEST_MAX_BYTES = 8 * 1024 * 1024;
/** The collect body limit for the exact collect path, else undefined (the default limit applies). */
export const valuationScanRequestMaxBytes = (
  pathname: string
): number | undefined =>
  pathname === "/api/orpc/valuationScan/collect"
    ? VALUATION_SCAN_REQUEST_MAX_BYTES
    : undefined;
/** Runs kept in Postgres; a collect deletes older runs. */
export const VALUATION_SCAN_KEEP_RUNS = 10;
/** Insider purchases counted for the flag: the window the sec-form4 job keeps complete (30 of 40 days). */
export const VALUATION_SCAN_INSIDER_DAYS = 30;
/** Rows valuationScan.list returns at most. */
export const VALUATION_SCAN_MAX_LIST = 1000;
/** List filters: one list, or full and wide together. */
export const VALUATION_SCAN_LIST_FILTERS = [
  "full",
  "wide",
  "fullAndWide",
] as const;
/** P/S filters: the reel rule (under 2) or the stricter filter from the owner request (under 1). */
export const VALUATION_SCAN_PRICE_TO_SALES = ["2", "1"] as const;
/** any: all rows; buying: an open-market insider purchase in the window; cluster: a cluster buy. */
export const VALUATION_SCAN_INSIDER_FILTERS = [
  "any",
  "buying",
  "cluster",
] as const;

const date = z.iso.date();
const timestamp = z.iso.datetime({ offset: true });
const money = z.number().nullable();
const text = (max: number) => z.string().trim().min(1).max(max);
/** US listed tickers, with a class suffix (BRK-B, BF.B) as the per-symbol screen accepts. */
const symbol = z.string().regex(/^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/);
/** SEC central index key without leading zeros. */
const cik = z.string().regex(/^[1-9]\d{0,9}$/);

export const ValuationScanCollectRowSchema = z.strictObject({
  balanceDate: date.nullable(),
  cik: cik.nullable(),
  equity: money,
  industry: text(120).nullable(),
  longTermDebt: money,
  /** false: no debt tag at the balance date (longTermDebt 0 = no debt reported, null = unknown). */
  longTermDebtReported: z.boolean().nullable(),
  marketCap: z.number().min(0).nullable(),
  name: text(200),
  netIncomeTtm: money,
  price: z.number().min(0).nullable(),
  revenueTtm: money,
  sector: text(80).nullable(),
  symbol,
  ttmThrough: date.nullable(),
});

export const ValuationScanCollectInputSchema = z
  .strictObject({
    /** New York market date of the prices. */
    asOf: date,
    collectedAt: timestamp,
    rows: z
      .array(ValuationScanCollectRowSchema)
      .min(1)
      .max(VALUATION_SCAN_MAX_ROWS),
    /** Data sources and SEC frame periods, for the page note. */
    source: text(300),
    /** Screener rows read; rows pushed are fewer (warrants, units and preferreds are left out). */
    universe: z.number().int().min(0).max(100_000),
  })
  .refine(
    (input) =>
      new Set(input.rows.map((row) => row.symbol)).size === input.rows.length,
    { message: "each symbol may appear once", path: ["rows"] }
  );

const ListCountsSchema = z.object({
  full: z.number().int().min(0),
  outside: z.number().int().min(0),
  undecided: z.number().int().min(0),
  wide: z.number().int().min(0),
});

export const ValuationScanCollectOutputSchema = z.object({
  asOf: date,
  counts: ListCountsSchema,
  stored: z.number().int().min(0),
});

export const ValuationScanListInputSchema = z.object({
  insider: z.enum(VALUATION_SCAN_INSIDER_FILTERS).default("any"),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(VALUATION_SCAN_MAX_LIST)
    .default(500),
  list: z.enum(VALUATION_SCAN_LIST_FILTERS).default("fullAndWide"),
  priceToSalesUnder: z.enum(VALUATION_SCAN_PRICE_TO_SALES).default("2"),
  smallCapOnly: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((value) => value === true || value === "true")
    .default(false),
});

export const ValuationScanInsiderSchema = z.object({
  /** Distinct reporting owners with an open-market purchase (code P) in the window. */
  buyers: z.number().int().min(0),
  /** At least 3 buyers within 10 days (the insider clusters rule). */
  cluster: z.boolean(),
  filings: z.number().int().min(0),
  lastAcceptedAt: timestamp,
  /** Sum of shares x price; valueIncomplete when a row has no price or shares. */
  value: z.number(),
  valueIncomplete: z.boolean(),
});

export const ValuationScanRowSchema = z.object({
  balanceDate: date.nullable(),
  cik: z.string().nullable(),
  equity: money,
  industry: z.string().nullable(),
  insider: ValuationScanInsiderSchema.nullable(),
  list: z.enum(VALUATION_LISTS),
  longTermDebt: money,
  longTermDebtReported: z.boolean().nullable(),
  marketCap: money,
  name: z.string(),
  netIncomeTtm: money,
  price: money,
  revenueTtm: money,
  rules: z.array(ValuationRuleResultSchema).length(4),
  sector: z.string().nullable(),
  symbol: z.string(),
  ttmThrough: date.nullable(),
  underFiveBillion: z.boolean().nullable(),
});

export const ValuationScanRunSchema = z.object({
  asOf: date,
  collectedAt: timestamp,
  counts: ListCountsSchema,
  source: z.string(),
  stored: z.number().int().min(0),
  universe: z.number().int().min(0),
});

export const ValuationScanListOutputSchema = z.object({
  insider: z.object({
    /** false: the Form 4 store is not configured or failed; insider is null on every row. */
    available: z.boolean(),
    days: z.number().int(),
    lastOkAt: timestamp.nullable(),
    newestCompleteDay: date.nullable(),
    overdue: z.boolean(),
  }),
  /** Rows that pass the filters before the limit. */
  matched: z.number().int().min(0),
  rows: z.array(ValuationScanRowSchema).max(VALUATION_SCAN_MAX_LIST),
  run: ValuationScanRunSchema.nullable(),
});

export const VALUATION_SCAN_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  STORAGE_ERROR: {
    message:
      "Valuation scan storage: database request failed; request not confirmed; reload to check, then retry",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

/** Symbols one sector lookup takes (the rows of one IBKR scan). */
export const VALUATION_SCAN_SECTORS_MAX_SYMBOLS = 50;

export const ValuationScanSectorsInputSchema = z.strictObject({
  symbols: z
    .array(z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/u))
    .min(1)
    .max(VALUATION_SCAN_SECTORS_MAX_SYMBOLS),
});

export const ValuationScanSectorSchema = z.object({
  industry: z.string().nullable(),
  sector: z.string().nullable(),
  /** The symbol as it was asked for (BRK.B also when the scan stores BRK-B). */
  symbol: z.string(),
});

export const ValuationScanSectorsOutputSchema = z.object({
  /** Market date of the scan that was read; null when no scan is stored. */
  asOf: date.nullable(),
  /** Only the symbols the scan has. */
  items: z.array(ValuationScanSectorSchema),
});

const valuationScan = oc.errors(VALUATION_SCAN_API_ERRORS);
const tags = ["Valuation scan"];

const collect = valuationScan
  .route({
    method: "POST",
    operationId: "valuationScan.collect",
    path: "/valuation-scan/collect",
    summary:
      "Collector: store one whole-market valuation scan run (four rules per US stock)",
    tags,
  })
  .input(ValuationScanCollectInputSchema)
  .output(ValuationScanCollectOutputSchema);

const list = valuationScan
  .route({
    method: "GET",
    operationId: "valuationScan.list",
    path: "/valuation-scan",
    summary:
      "Newest whole-market valuation scan, filtered, with the insider-buying flag",
    tags,
  })
  .input(ValuationScanListInputSchema)
  .output(ValuationScanListOutputSchema);

const sectors = valuationScan
  .route({
    method: "GET",
    operationId: "valuationScan.sectors",
    path: "/valuation-scan/sectors",
    summary: "Sector and industry of up to 50 symbols from the newest scan",
    tags,
  })
  .input(ValuationScanSectorsInputSchema)
  .output(ValuationScanSectorsOutputSchema);

export const valuationScanContract = { collect, list, sectors };

export type ValuationScanCollectInput = z.input<
  typeof ValuationScanCollectInputSchema
>;
export type ValuationScanCollectRow = z.infer<
  typeof ValuationScanCollectRowSchema
>;
export type ValuationScanCollectOutput = z.infer<
  typeof ValuationScanCollectOutputSchema
>;
export type ValuationScanListInput = z.input<
  typeof ValuationScanListInputSchema
>;
export type ValuationScanListOutput = z.infer<
  typeof ValuationScanListOutputSchema
>;
export type ValuationScanSector = z.infer<typeof ValuationScanSectorSchema>;
export type ValuationScanSectorsOutput = z.infer<
  typeof ValuationScanSectorsOutputSchema
>;
export type ValuationScanRow = z.infer<typeof ValuationScanRowSchema>;
export type ValuationScanInsider = z.infer<typeof ValuationScanInsiderSchema>;
export type ValuationScanListCounts = z.infer<typeof ListCountsSchema>;
export type ValuationScanListFilter =
  (typeof VALUATION_SCAN_LIST_FILTERS)[number];
export type ValuationScanInsiderFilter =
  (typeof VALUATION_SCAN_INSIDER_FILTERS)[number];
