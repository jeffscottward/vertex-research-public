import { oc } from "@orpc/contract";
import { z } from "zod";

import { AGENT_OPS_API_ERRORS } from "./agent-ops.ts";

// Main Tickers & Futures Market Health board on /markets (card vertex-markets-futures-health-board).
// Read-only public market data: IBKR (vertex-history) first, Yahoo Finance as delayed gap-filler.
// Never places orders, never arms trading, and never coerces missing quotes to zero.

export const MARKET_HEALTH_GROUPS = ["futures", "etf", "macro"] as const;
export type MarketHealthGroup = (typeof MARKET_HEALTH_GROUPS)[number];

export const MARKET_HEALTH_STATUSES = [
  "ibkr_live",
  "ibkr_delayed",
  "yahoo_delayed",
  "unavailable",
] as const;
export type MarketHealthStatus = (typeof MARKET_HEALTH_STATUSES)[number];

export const MARKET_HEALTH_SOURCES = ["ibkr", "yahoo"] as const;
export type MarketHealthSource = (typeof MARKET_HEALTH_SOURCES)[number];

export const MARKET_HEALTH_UNITS = ["price", "points", "yield_pct"] as const;
export type MarketHealthUnit = (typeof MARKET_HEALTH_UNITS)[number];

export const MARKET_HEALTH_API_ERRORS = {
  ...AGENT_OPS_API_ERRORS,
} as const;

const PORTAL_HREF_RE = /^\/(charts(\?[^#]*)?|stock\/[A-Z0-9.-]+)$/;

const positiveFinite = z.number().positive();

export const MarketHealthTickerSchema = z
  .strictObject({
    asOf: z.iso.datetime().nullable(),
    dayChange: z.number().nullable(),
    dayChangePct: z.number().nullable(),
    dayHigh: positiveFinite.nullable(),
    dayLow: positiveFinite.nullable(),
    group: z.enum(MARKET_HEALTH_GROUPS),
    href: z.string().regex(PORTAL_HREF_RE).nullable(),
    lastPrice: positiveFinite.nullable(),
    name: z.string().min(1).max(80),
    note: z.string().min(1).max(200).nullable(),
    previousClose: positiveFinite.nullable(),
    rangePosition: z.number().min(0).max(1).nullable(),
    source: z.enum(MARKET_HEALTH_SOURCES).nullable(),
    sparkline: z.array(positiveFinite).max(120),
    status: z.enum(MARKET_HEALTH_STATUSES),
    symbol: z.string().min(1).max(16),
    unit: z.enum(MARKET_HEALTH_UNITS),
  })
  .superRefine((ticker, ctx) => {
    if (ticker.status === "unavailable") {
      if (
        ticker.lastPrice !== null ||
        ticker.source !== null ||
        ticker.sparkline.length > 0
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "Unavailable ticker must have null lastPrice, null source, and empty sparkline",
        });
      }
      return;
    }

    if (ticker.lastPrice === null) {
      ctx.addIssue({
        code: "custom",
        message: "Available ticker must have a positive lastPrice",
      });
    }

    if (ticker.status === "yahoo_delayed" && ticker.source !== "yahoo") {
      ctx.addIssue({
        code: "custom",
        message: "yahoo_delayed ticker must have source 'yahoo'",
      });
    }

    if (
      (ticker.status === "ibkr_live" || ticker.status === "ibkr_delayed") &&
      ticker.source !== "ibkr"
    ) {
      ctx.addIssue({
        code: "custom",
        message: "IBKR ticker status must have source 'ibkr'",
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
      "Read-only market health snapshot for main CME/CBOT index futures, index ETFs, and cross-asset macro tickers (IBKR first, Yahoo delayed gap-fill).",
    method: "GET",
    path: "/market-health/snapshot",
    summary: "Read main tickers and futures market health snapshot",
    tags: ["Market Health"],
  })
  .input(z.strictObject({}))
  .output(MarketHealthSnapshotOutputSchema);

export const marketHealthContract = { snapshot };
