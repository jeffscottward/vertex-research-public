import { z } from "zod";

import { CalendarDateSchema } from "./calendar-date.ts";
import { PORTFOLIO_MONITOR_MAX_ROWS } from "./portfolio-monitor.ts";

// Read-only overlap of each idea of a stored redeployment plan with the names held now (card
// vertex-redeployment-overlap-column): the highest correlation of one year of daily returns with a
// held name, and the beta to SPY. A separate read next to dailyRedeployment.latest, so the stored
// plan (ranking, sizes, gates) never depends on it. Information only: it is no gate and no cap.

const reasonText = z.string().min(1).max(400);

// No number was possible; `reason` says why.
const NoEstimateSchema = z
  .object({ reason: reasonText, status: z.literal("no_estimate") })
  .strict();

export const RedeploymentCorrelationSchema = z.discriminatedUnion("status", [
  z
    .object({
      // Held names this idea could be compared with (out of holdings.names).
      comparedNames: z.number().int().positive(),
      correlation: z.number().min(-1).max(1),
      heldSymbol: z.string(),
      // Daily returns both names have.
      observations: z.number().int().positive(),
      status: z.literal("estimate"),
    })
    .strict(),
  NoEstimateSchema,
]);

export const RedeploymentBetaSchema = z.discriminatedUnion("status", [
  z
    .object({
      beta: z.number().finite(),
      observations: z.number().int().positive(),
      status: z.literal("estimate"),
    })
    .strict(),
  NoEstimateSchema,
]);

export const RedeploymentIdeaOverlapSchema = z
  .object({
    // Null when the held names are unknown.
    alreadyHeld: z.boolean().nullable(),
    beta: RedeploymentBetaSchema,
    correlation: RedeploymentCorrelationSchema,
    symbol: z.string(),
  })
  .strict();

export const RedeploymentOverlapHoldingsSchema = z
  .object({
    // False when IBKR was not connected: the names are the last known ones.
    connected: z.boolean(),
    dataAsOf: z.iso.datetime().nullable(),
    // Held stock and option underlyings without enough daily history.
    missingHistory: z
      .array(z.object({ reason: reasonText, symbol: z.string() }).strict())
      .max(PORTFOLIO_MONITOR_MAX_ROWS),
    // Distinct held stock and option underlyings; null when they are unknown (see `reason`).
    names: z.number().int().nonnegative().nullable(),
    // Held rows that are no stock or readable option (for example futures); not compared.
    notCompared: z.number().int().nonnegative(),
    reason: reasonText.nullable(),
  })
  .strict();

export const DailyRedeploymentHoldingsOverlapInputSchema = z
  .object({ planDate: CalendarDateSchema.optional() })
  .strict();

export const DailyRedeploymentHoldingsOverlapOutputSchema = z
  .object({
    asOf: z.iso.datetime(),
    holdings: RedeploymentOverlapHoldingsSchema,
    // One entry per distinct symbol of the plan's positions, in plan order.
    ideas: z.array(RedeploymentIdeaOverlapSchema),
    // Null when no plan is stored for the date.
    planDate: CalendarDateSchema.nullable(),
  })
  .strict();

export type RedeploymentIdeaOverlap = z.infer<
  typeof RedeploymentIdeaOverlapSchema
>;
export type RedeploymentOverlapHoldings = z.infer<
  typeof RedeploymentOverlapHoldingsSchema
>;
export type DailyRedeploymentHoldingsOverlapOutput = z.infer<
  typeof DailyRedeploymentHoldingsOverlapOutputSchema
>;
