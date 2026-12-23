// The US listed-stock universe of the whole-market valuation scan: the Nasdaq stock screener
// (every NYSE, Nasdaq and NYSE American stock with its last price and market cap). Pure parsing
// only; the network call lives in collect.ts. Research only: no orders.

import { z } from "zod";

export const NASDAQ_SCREENER_URL =
  "https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true";

/** The screener answers only a browser-like request. */
export const NASDAQ_HEADERS = {
  accept: "application/json, text/plain, */*",
  "accept-language": "en-US,en;q=0.9",
  origin: "https://www.nasdaq.com",
  referer: "https://www.nasdaq.com/",
  "user-agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
} as const;

const optionalText = z.string().nullish();

const NasdaqScreenerSchema = z.object({
  data: z.object({
    rows: z.array(
      z.object({
        industry: optionalText,
        lastsale: z.string(),
        marketCap: optionalText,
        name: z.string(),
        sector: optionalText,
        symbol: z.string(),
      })
    ),
  }),
});

/** The symbols the collect contract accepts: a class suffix like BRK-B or BF.B is allowed. */
export const SYMBOL_PATTERN = /^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/u;

export type UniverseStock = Readonly<{
  symbol: string;
  name: string;
  sector: string | null;
  industry: string | null;
  price: number | null;
  marketCap: number | null;
}>;

export type Universe = Readonly<{
  /** Rows the screener returned (before the symbol filter). */
  universe: number;
  /** Warrants, units, preferreds (`^`) and repeated symbols left out. */
  skipped: number;
  stocks: readonly UniverseStock[];
}>;

/** "BRK/B" → "BRK-B"; trimmed and upper case. */
export const normaliseSymbol = (raw: string): string =>
  raw.trim().toUpperCase().replaceAll("/", "-");

/** "$1,234.50" → 1234.5; empty, "NA", 0 or a negative number → null. */
export const parseAmount = (raw: string | null | undefined): number | null => {
  const value = Number((raw ?? "").replace(/[$,\s]/gu, ""));
  return Number.isFinite(value) && value > 0 ? value : null;
};

/** Trimmed text cut to the contract limit; empty → null. */
const textOrNull = (raw: string | null | undefined, max: number) =>
  (raw ?? "").trim().slice(0, max).trim() || null;

/** Formats the first schema issues as "path: message". */
export const describeIssues = (error: z.ZodError): string =>
  error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");

/** Parses the screener answer; a changed shape fails with the first issues. */
export const parseNasdaqScreener = (body: unknown): Universe => {
  const parsed = NasdaqScreenerSchema.safeParse(body);
  if (!parsed.success)
    throw new Error(
      `Nasdaq screener response changed shape (${describeIssues(parsed.error)})`
    );
  const rows = parsed.data.data.rows;
  const seen = new Set<string>();
  const stocks: UniverseStock[] = [];
  for (const row of rows) {
    const symbol = normaliseSymbol(row.symbol);
    if (!SYMBOL_PATTERN.test(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    stocks.push({
      industry: textOrNull(row.industry, 120),
      marketCap: parseAmount(row.marketCap),
      name: textOrNull(row.name, 200) ?? symbol,
      price: parseAmount(row.lastsale),
      sector: textOrNull(row.sector, 80),
      symbol,
    });
  }
  return {
    skipped: rows.length - stocks.length,
    stocks,
    universe: rows.length,
  };
};
