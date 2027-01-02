// What: parses QuantData `order-flow/consolidated` rows into typed option prints (aggressor side,
// moneyness, sweep/block, volume vs open interest) and derives option-flow events. Pure; rows that
// fail the boundary schema are skipped and counted. Doc: docs/vertex-rebuild/flow-pipeline.md.
import { z } from "zod";

import type {
  FlowConsolidation,
  FlowMoneyness,
  FlowOptionSentiment,
  FlowOptionPrintSymbol,
  FlowOptionSide,
  FlowOptionTicker,
} from "../contracts/flow.ts";
import type { FlowEventRow } from "./flow-features.ts";

const num = z.number().finite();

// The word in `flow_option_prints.side`. A print without a classified side is stored as
// "unknown": the stored word does not change, so a rollback reads every row. The response
// maps it to the contract value `not_classified` (server/flow-snapshot.ts).
export type StoredOptionSide =
  | Exclude<FlowOptionSide, "not_classified">
  | "unknown";
/**
 * The sign of the aggressor side of a stored print: +1 for a fill at or above the ask (the
 * customer bought), -1 at or below the bid (the customer sold), 0 for mid and unknown (no sign).
 * One table for the options-side cross-check of flow.control and for flow.hedgingPressure.
 */
export const OPTION_SIDE_SIGN: Readonly<Record<StoredOptionSide, number>> = {
  above_ask: 1,
  ask: 1,
  below_bid: -1,
  bid: -1,
  mid: 0,
  unknown: 0,
};
// The word in `flow_option_prints.moneyness`, with the same rule as the side: a print without a
// moneyness, or with a moneyness code that `MONEYNESS` does not know, is stored as "unknown" and
// read as the contract value `not_reported`. The event detail says "moneyness not classified",
// because the stored word covers both cases.
export type StoredMoneyness =
  | Exclude<FlowMoneyness, "not_reported">
  | "unknown";

// Only the fields we use; QuantData sends more (greeks, sector, ...), which are ignored.
const QuantDataFlowRowSchema = z.object({
  askPrice: num.nullish(),
  bidPrice: num.nullish(),
  contractType: z.enum(["CALL", "PUT", "call", "put"]),
  dte: num.nullish(),
  expirationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  id: z.string().min(1).max(64),
  impliedVolatility: num.nullish(),
  isGoldenSweep: z.boolean().nullish(),
  isOpeningPosition: z.boolean().nullish(),
  isUnusual: z.boolean().nullish(),
  isVolumeGreaterThanOpenInterest: z.boolean().nullish(),
  moneyness: z
    .object({ degreeInPercent: num.nullish(), moneyType: z.string().nullish() })
    .nullish(),
  openInterest: num.nullish(),
  optionPrice: num.nullish(),
  premium: num.nonnegative(),
  sentimentType: z.string().nullish(),
  size: num.nonnegative(),
  stockPrice: num.nullish(),
  strikePrice: num,
  tradeConsolidationType: z.string().nullish(),
  tradeSideCode: z.string().nullish(),
  tradeTime: z.union([num, z.string().min(1)]),
  volume: num.nullish(),
});

export type FlowOptionPrintRow = Readonly<{
  id: string;
  symbol: FlowOptionPrintSymbol;
  ticker: FlowOptionTicker;
  tradedAt: Date;
  right: "call" | "put";
  strike: number;
  expiry: string;
  dte: number | null;
  size: number;
  price: number | null;
  premium: number;
  bid: number | null;
  ask: number | null;
  side: StoredOptionSide;
  sentiment: FlowOptionSentiment;
  consolidation: FlowConsolidation;
  unusual: boolean;
  goldenSweep: boolean;
  /** Null: not reported (the print reports open interest 0; see `oiFlags`). */
  opening: boolean | null;
  /** Null: not reported (the print reports open interest 0; see `oiFlags`). */
  volumeOverOi: boolean | null;
  volume: number | null;
  openInterest: number | null;
  moneyness: StoredMoneyness;
  moneynessPct: number | null;
  underlyingPrice: number | null;
  iv: number | null;
}>;

const SIDES: Readonly<Record<string, StoredOptionSide>> = {
  ABOVE_ASK: "above_ask",
  ASK: "ask",
  BELOW_BID: "below_bid",
  BID: "bid",
  MID_MARKET: "mid",
};
const MONEYNESS: Readonly<Record<string, StoredMoneyness>> = {
  AT_THE_MONEY: "atm",
  IN_THE_MONEY: "itm",
  OUT_OF_THE_MONEY: "otm",
};
const CONSOLIDATIONS: Readonly<Record<string, FlowConsolidation>> = {
  BLOCK: "block",
  SPLIT: "split",
  SWEEP: "sweep",
};
const SENTIMENTS: Readonly<Record<string, FlowOptionSentiment>> = {
  BEARISH: "bearish",
  BULLISH: "bullish",
};

/** QuantData sends tradeTime as epoch milliseconds or an ISO string. */
const toTime = (value: number | string): Date | null => {
  const numeric = Number(value);
  const ms = Number.isFinite(numeric) ? numeric : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms) : null;
};

/**
 * Oldest tradeTime among a page's rows that falls inside the queried range [start, end], rows that
 * fail the print schema included (the collector resumes a capped range there even when its rows
 * do not parse). Times outside the range (a bad 0, seconds instead of milliseconds, an invalid
 * date) are ignored, so one bad row cannot move a resume point past unread rows. Null: no row has
 * a usable trade time.
 */
export const oldestRowTime = (
  data: unknown,
  start: Date,
  end: Date
): Date | null => {
  let oldest: Date | null = null;
  for (const row of Array.isArray(data) ? data : []) {
    const value: unknown =
      typeof row === "object" && row !== null
        ? (row as Record<string, unknown>)["tradeTime"]
        : null;
    if (typeof value !== "number" && typeof value !== "string") continue;
    const time = toTime(value)?.getTime() ?? Number.NaN;
    // NaN (invalid dates) fails both comparisons.
    if (!(time >= start.getTime() && time <= end.getTime())) continue;
    if (oldest === null || time < oldest.getTime()) oldest = new Date(time);
  }
  return oldest;
};

type OiFlagFields = Pick<
  FlowOptionPrintRow,
  "opening" | "openInterest" | "volumeOverOi"
>;

/**
 * Quant Data's Opening and Vol > OI flags compare a print with the contract's open interest. A
 * print that reports open interest 0 has both flags set on every print, also for contracts that
 * other feeds show with thousands of open contracts (card vertex-flow-print-flags-oi-zero,
 * 2026-11-25 SPY prints). Since card vertex-flow-print-flags-oi-zero-third-state the collector
 * stores both flags of such a print as null ("not reported"); rows stored before keep Quant Data's
 * values, so readers also read a print with open interest 0 as not reported. Null open interest
 * (not sent) keeps the flags as sent.
 */
export const oiFlags = (
  print: OiFlagFields
): Readonly<{ opening: boolean | null; volumeOverOi: boolean | null }> =>
  print.openInterest === 0 ||
  print.opening === null ||
  print.volumeOverOi === null
    ? { opening: null, volumeOverOi: null }
    : { opening: print.opening, volumeOverOi: print.volumeOverOi };

/** True when the print reports both OI-derived flags (oiFlags pairs both as null or boolean). */
export const oiFlagsKnown = (print: OiFlagFields): boolean =>
  oiFlags(print).opening !== null;

/** The larger side of bullish and bearish premium; equal sides are neutral. */
export const dominantSentiment = (
  bullishPremium: number,
  bearishPremium: number
): FlowOptionSentiment => {
  if (bullishPremium > bearishPremium) return "bullish";
  if (bearishPremium > bullishPremium) return "bearish";
  return "neutral";
};

const optionKind = (print: FlowOptionPrintRow): FlowEventRow["kind"] => {
  if (print.goldenSweep) return "option_golden_sweep";
  if (print.consolidation === "sweep") return "option_sweep";
  if (print.consolidation === "block") return "option_block";
  return "option_print";
};

export type ParsedOptionPrints = Readonly<{
  prints: FlowOptionPrintRow[];
  skipped: number;
}>;

export const parseOptionPrints = (
  data: unknown,
  symbol: FlowOptionPrintSymbol,
  ticker: FlowOptionTicker
): ParsedOptionPrints => {
  const rows = Array.isArray(data) ? data : [];
  const prints: FlowOptionPrintRow[] = [];
  for (const raw of rows) {
    const parsed = QuantDataFlowRowSchema.safeParse(raw);
    if (!parsed.success) continue;
    const row = parsed.data;
    const tradedAt = toTime(row.tradeTime);
    if (tradedAt === null) continue;
    prints.push({
      ask: row.askPrice ?? null,
      bid: row.bidPrice ?? null,
      consolidation:
        CONSOLIDATIONS[String(row.tradeConsolidationType).toUpperCase()] ??
        "other",
      dte: row.dte ?? null,
      expiry: row.expirationDate.slice(0, 10),
      goldenSweep: row.isGoldenSweep === true,
      id: row.id,
      iv: row.impliedVolatility ?? null,
      moneyness:
        MONEYNESS[String(row.moneyness?.moneyType).toUpperCase()] ?? "unknown",
      moneynessPct: row.moneyness?.degreeInPercent ?? null,
      openInterest: row.openInterest ?? null,
      // Open interest 0: Quant Data's flags do not describe the print; store them as not reported.
      opening: row.openInterest === 0 ? null : row.isOpeningPosition === true,
      premium: row.premium,
      price: row.optionPrice ?? null,
      right: row.contractType.toLowerCase() as "call" | "put",
      sentiment:
        SENTIMENTS[String(row.sentimentType).toUpperCase()] ?? "neutral",
      side: SIDES[String(row.tradeSideCode).toUpperCase()] ?? "unknown",
      size: Math.trunc(row.size),
      strike: row.strikePrice,
      symbol,
      ticker,
      tradedAt,
      underlyingPrice: row.stockPrice ?? null,
      unusual: row.isUnusual === true,
      volume: row.volume ?? null,
      volumeOverOi:
        row.openInterest === 0
          ? null
          : row.isVolumeGreaterThanOpenInterest === true,
    });
  }
  return { prints, skipped: rows.length - prints.length };
};

/** Option prints worth an event: premium at or above the symbol's floor, or a golden sweep. */
export const optionEvents = (
  prints: readonly FlowOptionPrintRow[],
  minPremium: number
): FlowEventRow[] =>
  prints
    .filter((print) => print.premium >= minPremium || print.goldenSweep)
    .map((print) => ({
      at: print.tradedAt,
      detail: `${print.ticker} ${print.expiry} ${print.strike}${print.right === "call" ? "C" : "P"} ${print.size}x @ ${print.price ?? "price not reported"} (${print.side === "unknown" ? "side not classified" : print.side.replace("_", " ")}, ${print.moneyness === "unknown" ? "moneyness not classified" : print.moneyness})${print.unusual ? ", unusual" : ""}${oiFlags(print).volumeOverOi === true ? ", vol > OI" : ""}`,
      direction: print.sentiment,
      key: `option:${print.id}`,
      kind: optionKind(print),
      premium: print.premium,
      price: print.strike,
      size: print.size,
      source: "quantdata",
      symbol: print.symbol,
    }));
