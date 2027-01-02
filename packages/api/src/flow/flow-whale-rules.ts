// What: pure rules of the whale view of the option tape. A whale contract is one option contract on
// one New York trade day with sweeps of $1M or more in total, 30 to 365 days to expiration, and a
// sweep size above the open interest reported that day. The next trading day's open interest says
// whether the position is still there. Research only: a whale print can be a hedge or one leg of a
// spread; it is never a trade signal. Doc: docs/vertex-rebuild/designs/whale-flow/design.md.
import {
  nextNyseTradingDay,
  nyseCloseMinute,
  utcDayOfIso,
} from "../nyse-calendar.ts";

export const FLOW_WHALE_RULES_VERSION = "flow-whale-rules.v1" as const;

export const FLOW_WHALE_RULES = {
  /** From this many days to expiration the position can lose first and be right later. */
  earlyDte: 180,
  maxDte: 365,
  minDte: 30,
  minPremium: 1_000_000,
} as const;

/** Where the next-day open interest was read, best first: prints, daily history, chain. */
export const FLOW_WHALE_OI_SOURCES = ["prints", "history", "chain"] as const;
export type FlowWhaleOiSource = (typeof FLOW_WHALE_OI_SOURCES)[number];

export const FLOW_WHALE_STATES = [
  "still_open",
  "partly_open",
  "gone",
  "waiting",
  "no_data",
] as const;
export type FlowWhaleState = (typeof FLOW_WHALE_STATES)[number];

/** Calendar days from a New York trade day to the expiration (both `YYYY-MM-DD`). */
export const whaleDte = (tradeDay: string, expiry: string): number =>
  utcDayOfIso(expiry) - utcDayOfIso(tradeDay);

/**
 * Open interest as a usable number. Quant Data and the chain providers also send 0 for contracts
 * that hold open positions, so 0 means "not reported" (same rule as `oiFlags` of flow-options.ts).
 */
export const reportedOpenInterest = (
  value: number | null | undefined
): number | null =>
  value !== null && value !== undefined && Number.isFinite(value) && value > 0
    ? value
    : null;

export type FlowWhaleCandidate = Readonly<{
  dte: number;
  /** Open interest reported on the trade day (the positions before the trades of that day). */
  openInterest: number | null;
  sweepPremium: number;
  sweepSize: number;
}>;

/**
 * `whale`: every rule holds. `unconfirmed`: size and time hold, but no open interest was reported,
 * so the trade can also be a closing trade. `none`: a rule fails.
 */
export const classifyWhale = (
  candidate: FlowWhaleCandidate
): "whale" | "unconfirmed" | "none" => {
  if (
    candidate.sweepPremium < FLOW_WHALE_RULES.minPremium ||
    candidate.dte < FLOW_WHALE_RULES.minDte ||
    candidate.dte > FLOW_WHALE_RULES.maxDte
  )
    return "none";
  const openInterest = reportedOpenInterest(candidate.openInterest);
  if (openInterest === null) return "unconfirmed";
  return candidate.sweepSize > openInterest ? "whale" : "none";
};

/** The NYSE trading day after `tradeDay`. */
export const whaleCheckDay = (tradeDay: string): string =>
  nextNyseTradingDay(utcDayOfIso(tradeDay));

export type FlowWhaleNextDayInput = Readonly<{
  /** Chain open interest of the next trading day. */
  chainOpenInterest: number | null;
  /** Chain open interest of the trade day, to see whether the chain is current. */
  chainTradeDayOpenInterest: number | null;
  /** New York clock of the reader: calendar day and minutes after midnight. */
  clock: Readonly<{ day: string; minute: number }>;
  /** Regular close of the option session in New York minutes (16:15 = 975). */
  closeMinute: number;
  /**
   * The stored counts of the daily open interest history (flow_whale_contracts) for the next
   * trading day and for the trade day.
   */
  historyOpenInterest: number | null;
  historyTradeDayOpenInterest: number | null;
  openInterest: number | null;
  /** Open interest on the contract's own prints of the next trading day. */
  printOpenInterest: number | null;
  sweepSize: number;
  tradeDay: string;
}>;

export type FlowWhaleNextDay = Readonly<{
  day: string;
  /** Share of the sweep size that open interest still shows: (next - base) / size. */
  keptShare: number | null;
  openInterest: number | null;
  source: FlowWhaleOiSource | null;
  state: FlowWhaleState;
}>;

/**
 * Result of the next trading day. At base + size or more the position is still open; at the base or
 * less it is gone; between the two it is partly open and `keptShare` says how much is left.
 *
 * The daily history and the chain are used only when their trade-day value equals the base: that
 * proves that both count the same day. The next-day value of the chain must also differ from the
 * base. On many days a chain snapshot still holds the open interest of an earlier day, and such a
 * value would read as "gone". The history needs no such rule here, because an unchanged count is
 * stored only after a later session arrived (`whaleHistoryCounts`).
 */
export const whaleNextDay = (
  input: FlowWhaleNextDayInput
): FlowWhaleNextDay => {
  const day = whaleCheckDay(input.tradeDay);
  const base = reportedOpenInterest(input.openInterest);
  const print = reportedOpenInterest(input.printOpenInterest);
  const chain = reportedOpenInterest(input.chainOpenInterest);
  const chainIsCurrent =
    base !== null && input.chainTradeDayOpenInterest === base && chain !== base;
  const history =
    base !== null && input.historyTradeDayOpenInterest === base
      ? reportedOpenInterest(input.historyOpenInterest)
      : null;
  const next = print ?? history ?? (chainIsCurrent ? chain : null);
  if (base === null || next === null) {
    const closed =
      input.clock.day > day ||
      (input.clock.day === day &&
        input.clock.minute >=
          nyseCloseMinute(utcDayOfIso(day), input.closeMinute));
    return {
      day,
      keptShare: null,
      openInterest: next,
      // History and chain count only against a base, so a value without one came from the prints.
      source: next === null ? null : "prints",
      // Without a base no later value can answer the question, so the row does not wait.
      state: base !== null && !closed ? "waiting" : "no_data",
    };
  }
  const keptShare = (next - base) / input.sweepSize;
  return {
    day,
    keptShare,
    openInterest: next,
    source:
      print === null ? (history === null ? "chain" : "history") : "prints",
    state:
      next >= base + input.sweepSize
        ? "still_open"
        : next <= base
          ? "gone"
          : "partly_open",
  };
};

export type FlowWhaleHistoryCounts = Readonly<{
  nextOpenInterest: number | null;
  tradeDayOpenInterest: number | null;
}>;

/**
 * The trade-day and check-day counts of one contract from its daily open interest history; 0 is not
 * reported. The vendor can still show the old count on the morning of the check day. So a check-day
 * count is left out until the history holds a later session, unless the trade day has a count and
 * the two differ.
 */
export const whaleHistoryCounts = (
  history: ReadonlyMap<string, number>,
  tradeDay: string
): FlowWhaleHistoryCounts => {
  const checkDay = whaleCheckDay(tradeDay);
  const tradeDayOpenInterest = reportedOpenInterest(history.get(tradeDay));
  const next = reportedOpenInterest(history.get(checkDay));
  const settled =
    (tradeDayOpenInterest !== null && next !== tradeDayOpenInterest) ||
    [...history.keys()].some((session) => session > checkDay);
  return { nextOpenInterest: settled ? next : null, tradeDayOpenInterest };
};
