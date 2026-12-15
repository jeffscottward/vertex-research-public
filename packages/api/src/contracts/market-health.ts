import { oc } from "@orpc/contract";
import { z } from "zod";

import { AGENT_OPS_API_ERRORS } from "./agent-ops.ts";
import { CalendarDateSchema } from "./calendar-date.ts";

// Main Tickers & Futures Market Health board on /markets (card vertex-markets-futures-health-board).
// Read-only public market data: IBKR (vertex-history) first, Yahoo Finance as delayed gap-filler,
// and stored daily series (market_daily_series) for US02Y and date-paired 10Y-2Y.
// Never places orders, never arms trading, and never coerces missing quotes to zero.

export const MARKET_HEALTH_GROUPS = ["futures", "etf", "macro"] as const;
export type MarketHealthGroup = (typeof MARKET_HEALTH_GROUPS)[number];

export const MARKET_HEALTH_STATUSES = [
  "ibkr_live",
  "ibkr_delayed",
  "yahoo_delayed",
  "stored_daily",
  "no_quote",
] as const;
export type MarketHealthStatus = (typeof MARKET_HEALTH_STATUSES)[number];

export const MARKET_HEALTH_SOURCES = ["ibkr", "yahoo", "stored_daily"] as const;
export type MarketHealthSource = (typeof MARKET_HEALTH_SOURCES)[number];

/**
 * `spread_bp`: a derived spread in basis points (US10Y minus US02Y). Its value, previous close
 * and sparkline may be zero or negative (an inverted curve); every other unit stays positive.
 */
export const MARKET_HEALTH_UNITS = [
  "price",
  "points",
  "yield_pct",
  "spread_bp",
] as const;
export type MarketHealthUnit = (typeof MARKET_HEALTH_UNITS)[number];

export const MARKET_HEALTH_API_ERRORS = {
  ...AGENT_OPS_API_ERRORS,
} as const;

const PORTAL_HREF_RE = /^\/(charts(\?[^#]*)?|stock\/[A-Z0-9.-]+)$/;

const finite = z.number().finite();
const isoDatetime = z.iso.datetime();
const asOfValue = z.union([isoDatetime, CalendarDateSchema]).nullable();

const REQUIRED_SOURCE_BY_STATUS: Readonly<
  Record<Exclude<MarketHealthStatus, "no_quote">, MarketHealthSource>
> = {
  ibkr_delayed: "ibkr",
  ibkr_live: "ibkr",
  stored_daily: "stored_daily",
  yahoo_delayed: "yahoo",
};

export const MarketHealthTickerSchema = z
  .strictObject({
    asOf: asOfValue,
    dayChange: z.number().nullable(),
    dayChangePct: z.number().nullable(),
    dayHigh: finite.nullable(),
    dayLow: finite.nullable(),
    group: z.enum(MARKET_HEALTH_GROUPS),
    href: z.string().regex(PORTAL_HREF_RE).nullable(),
    lastPrice: finite.nullable(),
    name: z.string().min(1).max(80),
    note: z.string().min(1).max(200).nullable(),
    previousClose: finite.nullable(),
    rangePosition: z.number().min(0).max(1).nullable(),
    source: z.enum(MARKET_HEALTH_SOURCES).nullable(),
    sparkline: z.array(finite).max(120),
    status: z.enum(MARKET_HEALTH_STATUSES),
    symbol: z.string().min(1).max(16),
    unit: z.enum(MARKET_HEALTH_UNITS),
  })
  .superRefine((ticker, ctx) => {
    if (ticker.unit !== "spread_bp") {
      const values = [
        ticker.lastPrice,
        ticker.previousClose,
        ticker.dayHigh,
        ticker.dayLow,
        ...ticker.sparkline,
      ];
      if (values.some((value) => value !== null && value <= 0)) {
        ctx.addIssue({
          code: "custom",
          message:
            "Only a spread_bp ticker may carry a zero or negative price, close, range or sparkline point",
        });
      }
    }
    if (ticker.status === "no_quote") {
      if (
        ticker.lastPrice !== null ||
        ticker.source !== null ||
        ticker.sparkline.length > 0
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "A no_quote ticker must have null lastPrice, null source, and empty sparkline",
        });
      }
      return;
    }

    if (ticker.lastPrice === null) {
      ctx.addIssue({
        code: "custom",
        message: "Available ticker must have a lastPrice",
      });
    }

    const requiredSource = REQUIRED_SOURCE_BY_STATUS[ticker.status];
    if (ticker.source !== requiredSource) {
      ctx.addIssue({
        code: "custom",
        message: `${ticker.status} ticker must have source '${requiredSource}'`,
      });
    }

    if (ticker.status === "stored_daily") {
      if (
        ticker.asOf === null ||
        !CalendarDateSchema.safeParse(ticker.asOf).success
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "stored_daily ticker must have a YYYY-MM-DD calendar date asOf",
        });
      }
      return;
    }

    if (ticker.asOf !== null && !isoDatetime.safeParse(ticker.asOf).success) {
      ctx.addIssue({
        code: "custom",
        message: "Live or delayed ticker asOf must be an ISO datetime or null",
      });
    }
  });

export type MarketHealthTicker = z.infer<typeof MarketHealthTickerSchema>;

export const MarketHealthSnapshotOutputSchema = z.strictObject({
  generatedAt: z.iso.datetime(),
  tickers: z.array(MarketHealthTickerSchema).max(32),
});

export type MarketHealthSnapshotOutput = z.infer<
  typeof MarketHealthSnapshotOutputSchema
>;

const snapshot = oc
  .errors(MARKET_HEALTH_API_ERRORS)
  .route({
    description:
      "Read-only market health snapshot for main CME/CBOT index futures, index ETFs, and cross-asset macro tickers (IBKR first, Yahoo delayed gap-fill, stored daily series for US02Y and 10Y-2Y).",
    method: "GET",
    path: "/market-health/snapshot",
    summary: "Read main tickers and futures market health snapshot",
    tags: ["Market Health"],
  })
  .input(z.strictObject({}))
  .output(MarketHealthSnapshotOutputSchema);

export const marketHealthContract = { snapshot };
