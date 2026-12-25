import { z } from "zod";

import {
  PORTFOLIO_ACCOUNT_MODES,
  PORTFOLIO_MONITOR_MAX_ROWS,
} from "./portfolio-monitor.ts";

// Read-only portfolio risk report (Portfolio page, "Risk" tab; card vertex-quants-md-risk-report).
// Built on the server from the ibkr-monitor snapshot (positions, net liquidation) and one year of
// daily closes from the IBKR history service: historical 1-day VaR and Expected Shortfall, names
// over 10% of net liquidation, pairs with a return correlation over 0.8, SPY-beta stress at
// -5/-10/-20%, net Greeks, the check of options that can turn into shares (card
// vertex-quants-md-algo-infra-audit) and a 3-line summary. Research numbers only: nothing here
// places, changes or cancels an order, or reads or changes a risk setting, cap or gate.

export const PORTFOLIO_RISK_BENCHMARK = "SPY";
export const PORTFOLIO_RISK_CONFIDENCES = [0.95, 0.99] as const;
// Market moves of the beta stress, as fractions of the benchmark price.
export const PORTFOLIO_RISK_STRESS_SHOCKS = [-0.05, -0.1, -0.2] as const;
// A name is flagged above this share of net liquidation (market value or dollar delta).
export const PORTFOLIO_RISK_CONCENTRATION_LIMIT_PCT = 10;
// A pair of names is flagged above this correlation of daily returns.
export const PORTFOLIO_RISK_CORRELATION_LIMIT = 0.8;
// Fewest daily returns for a beta, a correlation or the VaR scenario set.
export const PORTFOLIO_RISK_MIN_OBSERVATIONS = 60;
// Most recent daily returns used (about one trading year).
export const PORTFOLIO_RISK_MAX_OBSERVATIONS = 250;
export const PORTFOLIO_RISK_WORST_NAMES = 5;
export const PORTFOLIO_RISK_MAX_PAIRS = 200;
// Worst first. incomplete: an input is missing or too old, so the row is never reported as clear.
export const PORTFOLIO_SHARE_RISK_STATUSES = [
  "high",
  "watch",
  "incomplete",
  "clear",
] as const;

const money = z.number().finite();
// Percent of net liquidation (5 = 5%); null when net liquidation is unknown or not positive.
const pctOfNlv = z.number().finite().nullable();
const shortText = (max: number) => z.string().max(max);
const isoTime = z.string().max(40);
const symbol = shortText(24);

export const PortfolioRiskVarLevelSchema = z
  .object({
    confidence: z.number().gt(0).lt(1),
    expectedShortfall: money,
    expectedShortfallPct: pctOfNlv,
    // Loss as a positive number; negative when even the tail scenarios gain.
    valueAtRisk: money,
    valueAtRiskPct: pctOfNlv,
  })
  .strict();

export const PortfolioRiskVarSchema = z
  .object({
    from: shortText(10),
    levels: z.array(PortfolioRiskVarLevelSchema).max(2),
    // Each scenario replays one historical daily return of every modelled name.
    scenarios: z.number().int().positive(),
    to: shortText(10),
  })
  .strict();

export const PortfolioRiskConcentrationRowSchema = z
  .object({
    // Stock value plus option delta times underlying price times contracts.
    deltaDollars: money,
    deltaPct: pctOfNlv,
    flagged: z.boolean(),
    marketValue: money,
    marketValuePct: pctOfNlv,
    positions: z.number().int().positive(),
    underlying: symbol,
  })
  .strict();

export const PortfolioRiskCorrelationPairSchema = z
  .object({
    correlation: z.number().min(-1).max(1),
    first: symbol,
    observations: z.number().int().positive(),
    second: symbol,
  })
  .strict();

export const PortfolioRiskBetaSchema = z
  .object({
    beta: z.number().finite().nullable(),
    observations: z.number().int().nonnegative(),
    underlying: symbol,
  })
  .strict();

export const PortfolioRiskStressScenarioSchema = z
  .object({
    pnl: money,
    pnlPct: pctOfNlv,
    // Benchmark move in percent (-5 = SPY down 5%).
    shockPct: z.number().finite(),
    worst: z
      .array(z.object({ pnl: money, underlying: symbol }).strict())
      .max(PORTFOLIO_RISK_WORST_NAMES),
  })
  .strict();

export const PortfolioRiskGreeksSchema = z
  .object({
    // Dollar delta of each name times its SPY beta; null when no name has a beta.
    betaWeightedDeltaDollars: money.nullable(),
    deltaDollars: money,
    // Change of dollar delta for a 1% rise of every underlying.
    gammaDollarsPer1Pct: money,
    optionsPriced: z.number().int().nonnegative(),
    // Value change per calendar day.
    thetaPerDay: money,
    // Value change for a 1 volatility point rise.
    vegaPerVolPoint: money,
  })
  .strict();

export const PortfolioRiskSkipSchema = z
  .object({
    id: shortText(24),
    reason: shortText(160),
    symbol,
  })
  .strict();

export const PortfolioRiskMissingHistorySchema = z
  .object({ reason: shortText(300), symbol })
  .strict();

// One held option that exercise or assignment can turn into shares.
export const PortfolioShareRiskRowSchema = z
  .object({
    contracts: z.number().positive(),
    // Calendar days in New York; 0 on expiry day and after it.
    daysToExpiry: z.number().int().nonnegative(),
    expiry: shortText(10),
    // Mark minus intrinsic value per share; negative when the mark is below intrinsic value.
    extrinsic: money.nullable(),
    id: shortText(24),
    // Percent of the underlying price in the money (negative: out of the money).
    moneynessPct: z.number().finite().nullable(),
    // Shares left when every option of this underlying and expiry that is in the money now is
    // exercised; 0 when the legs cancel or none is in the money. Null earlier than three sessions
    // before expiry, with old data, and while a leg is near its strike, has a mark that does not fit the price, or
    // cannot be read.
    netSharesAtExpiry: z.number().finite().nullable(),
    // Estimated from the last two years of dividends. Short calls in the money only.
    nextDividend: z
      .object({ amount: z.number().positive(), earliestExDate: shortText(10) })
      .strict()
      .nullable(),
    price: z.number().positive().nullable(),
    // last-known: a held stock row or a daily close; it can be old, so the row is never clear.
    priceSource: z.enum(["quote", "last-known"]).nullable(),
    reasons: z.array(shortText(300)).min(1).max(8),
    right: z.enum(["call", "put"]),
    // Shares received (positive) or delivered (negative) when this row alone is exercised. Null
    // when IBKR sent no value that proves 100 shares per contract, or another count.
    shares: z.number().finite().nullable(),
    side: z.enum(["long", "short"]),
    status: z.enum(PORTFOLIO_SHARE_RISK_STATUSES),
    strike: z.number().positive(),
    underlying: symbol,
  })
  .strict();

export const PortfolioShareRiskSchema = z
  .object({
    // Options on an index that settle in cash: they never create shares.
    cashSettled: z.number().int().nonnegative(),
    // Why the positions themselves cannot be trusted now; no row is clear while it is set.
    feedProblem: shortText(300).nullable(),
    // Symbol of each option row without a check: futures options and contracts that cannot be read.
    notChecked: z.array(symbol).max(PORTFOLIO_MONITOR_MAX_ROWS),
    rows: z.array(PortfolioShareRiskRowSchema).max(PORTFOLIO_MONITOR_MAX_ROWS),
  })
  .strict();

export const PortfolioRiskReportOutputSchema = z
  .object({
    accountMode: z.enum(PORTFOLIO_ACCOUNT_MODES).nullable(),
    asOf: isoTime,
    assumptions: z.array(shortText(300)).max(10),
    concentration: z
      .object({
        limitPct: z.number().positive(),
        rows: z
          .array(PortfolioRiskConcentrationRowSchema)
          .max(PORTFOLIO_MONITOR_MAX_ROWS),
      })
      .strict(),
    correlation: z
      .object({
        flagged: z
          .array(PortfolioRiskCorrelationPairSchema)
          .max(PORTFOLIO_RISK_MAX_PAIRS),
        // All pairs above the limit; `flagged` lists the strongest PORTFOLIO_RISK_MAX_PAIRS.
        flaggedCount: z.number().int().nonnegative(),
        limit: z.number().gt(0).lt(1),
        pairsChecked: z.number().int().nonnegative(),
      })
      .strict(),
    coverage: z
      .object({
        missingHistory: z
          .array(PortfolioRiskMissingHistorySchema)
          .max(PORTFOLIO_MONITOR_MAX_ROWS),
        modelled: z.number().int().nonnegative(),
        positions: z.number().int().nonnegative(),
        skipped: z
          .array(PortfolioRiskSkipSchema)
          .max(PORTFOLIO_MONITOR_MAX_ROWS),
      })
      .strict(),
    // Last IBKR callback of the positions (ibkr-monitor), null when unknown.
    dataAsOf: isoTime.nullable(),
    greeks: PortfolioRiskGreeksSchema,
    netLiquidation: money.nullable(),
    shareRisk: PortfolioShareRiskSchema,
    stress: z
      .object({
        benchmark: symbol,
        betas: z.array(PortfolioRiskBetaSchema).max(PORTFOLIO_MONITOR_MAX_ROWS),
        scenarios: z
          .array(PortfolioRiskStressScenarioSchema)
          .max(PORTFOLIO_RISK_STRESS_SHOCKS.length),
      })
      .strict(),
    // Exactly three plain-text lines: VaR/ES, stress and Greeks, flags.
    summary: z.array(shortText(600)).length(3),
    valueAtRisk: PortfolioRiskVarSchema.nullable(),
    // Why valueAtRisk is null, or which names it leaves out.
    valueAtRiskNote: shortText(300).nullable(),
  })
  .strict();

export type PortfolioRiskReportOutput = z.infer<
  typeof PortfolioRiskReportOutputSchema
>;
export type PortfolioRiskVar = z.infer<typeof PortfolioRiskVarSchema>;
export type PortfolioRiskConcentrationRow = z.infer<
  typeof PortfolioRiskConcentrationRowSchema
>;
export type PortfolioRiskCorrelationPair = z.infer<
  typeof PortfolioRiskCorrelationPairSchema
>;
export type PortfolioRiskBeta = z.infer<typeof PortfolioRiskBetaSchema>;
export type PortfolioRiskStressScenario = z.infer<
  typeof PortfolioRiskStressScenarioSchema
>;
export type PortfolioRiskGreeks = z.infer<typeof PortfolioRiskGreeksSchema>;
export type PortfolioRiskSkip = z.infer<typeof PortfolioRiskSkipSchema>;
export type PortfolioShareRiskRow = z.infer<typeof PortfolioShareRiskRowSchema>;
export type PortfolioShareRisk = z.infer<typeof PortfolioShareRiskSchema>;
