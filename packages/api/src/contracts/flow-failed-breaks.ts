// What: the flow.failedBreaks document (flow-failed-breaks.v1): sweeps of a session level on the NQ
// future that closed back inside, found in the stored 1-minute tape with the frozen rules of the study.
// Research only: a marker describes a price pattern. It is never an order, a draft or advice.
// Used by: contracts/flow.ts (route), flow/flow-failed-break-rules.ts, server/flow/flow-failed-breaks.ts.
// See: docs/vertex-rebuild/designs/nq-failed-break/design.md; docs/specs/strategies/failed-break-reversion-nq.md.
import { z } from "zod";

export const FLOW_FAILED_BREAKS_VERSION = "flow-failed-breaks.v1" as const;
export const FLOW_FAILED_BREAK_RULES_VERSION =
  "flow-failed-break-rules.v1" as const;
export const FLOW_FAILED_BREAK_SYMBOLS = ["NQ"] as const;
export const FLOW_FAILED_BREAK_LEVELS = [
  "PDH",
  "PDL",
  "ONH",
  "ONL",
  "SH",
  "SL",
] as const;
export const FLOW_FAILED_BREAK_SIDES = ["long", "short"] as const;
export const FLOW_FAILED_BREAK_STATES = [
  "ok",
  "partial",
  "not_a_full_session",
  "empty",
] as const;
export const FLOW_FAILED_BREAK_LEVEL_NOTES = [
  "contract_roll",
  "contract_not_stored",
  "prior_incomplete",
  "night_incomplete",
] as const;
/** One signal per 5-minute candle from 09:30 to 16:25 at most, so the list is never cut. */
export const FLOW_FAILED_BREAK_MAX_SIGNALS = 83;

const timestamp = z.iso.datetime({ offset: true });
const price = z.number().positive();

export const FlowFailedBreaksInputSchema = z
  .object({ symbol: z.enum(FLOW_FAILED_BREAK_SYMBOLS) })
  .strict();

export const FlowFailedBreakSignalSchema = z
  .object({
    /** Close of the confirmation candle. */
    close: price,
    /** The farthest price beyond the level before the close back inside. */
    extreme: price,
    /** Start of the minute that printed the extreme. */
    extremeAt: timestamp,
    /** The swept level nearest to the extreme. */
    level: price,
    /** Every level that the same candle confirmed. */
    levels: z.array(z.enum(FLOW_FAILED_BREAK_LEVELS)).min(1).max(3),
    /**
     * True when a session minute before `t` is not stored or has fewer than 55 covered seconds
     * (FLOW_FUTURES_RULES.minCoveredSeconds). The signal can be wrong, and a later fill can still add,
     * change or remove it.
     */
    provisional: z.boolean(),
    /** `long`: closed back above a swept low. `short`: closed back below a swept high. */
    side: z.enum(FLOW_FAILED_BREAK_SIDES),
    /** End of the confirmation candle. */
    t: timestamp,
  })
  .strict();

export const FlowFailedBreaksSchema = z
  .object({
    /** End of the newest stored minute of the session that the rules may use, or null. */
    asOf: timestamp.nullable(),
    /**
     * New York date of the newest NYSE session that started at least 11 minutes ago, when it is later
     * than `session`: the tape stopped before it. Else null. Never set in the state `ok`.
     */
    laterSession: z.iso.date().nullable(),
    /** Every reason why a previous-day or overnight level is missing. */
    levelNotes: z
      .array(z.enum(FLOW_FAILED_BREAK_LEVEL_NOTES))
      .max(FLOW_FAILED_BREAK_LEVEL_NOTES.length),
    levels: z
      .object({
        onh: price.nullable(),
        onl: price.nullable(),
        pdh: price.nullable(),
        pdl: price.nullable(),
      })
      .strict(),
    /**
     * Regular minutes (09:30-16:00 New York) of `session`. `expected` runs to the server clock, so a
     * tape that stopped in the session shows as missing minutes; see `laterSession` for the days after.
     */
    minutes: z
      .object({
        expected: z.number().int().min(0).max(390),
        recorded: z.number().int().min(0).max(390),
      })
      .strict(),
    /** Session behind the previous-day levels, or null. */
    priorSession: z.iso.date().nullable(),
    /** The study and its verdict belong to exactly this version of the rules. */
    rulesVersion: z.literal(FLOW_FAILED_BREAK_RULES_VERSION),
    schemaVersion: z.literal(FLOW_FAILED_BREAKS_VERSION),
    /** New York date of the newest session whose regular hours had started at the newest stored minute, or null. */
    session: z.iso.date().nullable(),
    signals: z
      .array(FlowFailedBreakSignalSchema)
      .max(FLOW_FAILED_BREAK_MAX_SIGNALS),
    state: z.enum(FLOW_FAILED_BREAK_STATES),
    symbol: z.enum(FLOW_FAILED_BREAK_SYMBOLS),
  })
  .strict();

export type FlowFailedBreakLevel = (typeof FLOW_FAILED_BREAK_LEVELS)[number];
export type FlowFailedBreakSide = (typeof FLOW_FAILED_BREAK_SIDES)[number];
export type FlowFailedBreaksInput = z.input<typeof FlowFailedBreaksInputSchema>;
export type FlowFailedBreaksParsedInput = z.output<
  typeof FlowFailedBreaksInputSchema
>;
export type FlowFailedBreakSignal = z.infer<typeof FlowFailedBreakSignalSchema>;
export type FlowFailedBreaks = z.infer<typeof FlowFailedBreaksSchema>;
