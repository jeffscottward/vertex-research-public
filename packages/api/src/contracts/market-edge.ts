import { z } from "zod";

// The comparison of a backtest with the market (SPY). A leaf module: the backtest run and the agent
// backtest contracts both use it. Research only.

/**
 * no-benchmark: no benchmark prices. different-dates: the runs stored different days, so an alpha
 * would be biased upward. too-short: fewer than 60 returns or 3 years. flat: a series never moves.
 */
export const COMBO_EDGE_REASONS = [
  "no-benchmark",
  "different-dates",
  "too-short",
  "flat",
] as const;
export const ComboEdgeReasonSchema = z.enum(COMBO_EDGE_REASONS);

// alphaPerYear is the regression intercept per period times the periods per year (0.01 = 1%).
// tStat is null for an exact fit.
export const alphaFields = {
  alphaPerYear: z.number(),
  observations: z.number().int(),
  tStat: z.number().nullable(),
  years: z.number(),
};

/** The regression of a run on the benchmark alone. */
export const BenchmarkAlphaSchema = z.object({
  ...alphaFields,
  beta: z.number(),
});

/**
 * Why a detail page shows no alpha. benchmark-gaps: closes are missing on more than 10% of the
 * trading days between the first and last shared day. no-equity: the result has no equity curve.
 * not-daily: the equity is not stored once per day at the New York close. The others are those of
 * COMBO_EDGE_REASONS.
 */
export const RUN_MARKET_EDGE_REASONS = [
  ...COMBO_EDGE_REASONS,
  "benchmark-gaps",
  "no-equity",
  "not-daily",
] as const;

/** Most gaps of missing closes that a detail read lists. */
export const MARKET_EDGE_GAPS_MAX = 20;

/** One backtest against the stored daily closes of the benchmark, calculated on each detail read. */
export const RunMarketEdgeSchema = z.object({
  /** Null when no test was possible; `reason` says why. */
  edge: BenchmarkAlphaSchema.nullable(),
  /** All 0 when the run has no daily equity or the store has no closes at all. */
  missing: z.object({
    /** Stored days of the run that are NYSE trading days without a stored benchmark close. */
    days: z.number().int(),
    /** The first MARKET_EDGE_GAPS_MAX gaps; `days` counts every one. Dates are YYYY-MM-DD. */
    gaps: z
      .array(
        z.object({ days: z.number().int(), from: z.string(), to: z.string() })
      )
      .max(MARKET_EDGE_GAPS_MAX),
    gapsTotal: z.number().int(),
    /** Stored days of the run that are NYSE trading days. */
    runDays: z.number().int(),
  }),
  reason: z.enum(RUN_MARKET_EDGE_REASONS).nullable(),
  /** The days that the run and the benchmark share exactly; null when they share none. */
  shared: z
    .object({ from: z.string(), returns: z.number().int(), to: z.string() })
    .nullable(),
  /** Why the benchmark has no prices; null when it has them. */
  sourceReason: z.string().nullable(),
  symbol: z.string(),
});

export type RunMarketEdge = z.infer<typeof RunMarketEdgeSchema>;
