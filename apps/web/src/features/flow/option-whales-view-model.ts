// What: pure view-model of the Whale view of the option tape (flow.optionWhales). Research only: a
// whale print can be a hedge or one leg of a spread, so no text here reads as trade advice.
import {
  FLOW_WHALE_RULES,
  FLOW_WHALE_STATES,
  type FlowOptionTicker,
  type FlowOptionWhale,
  type FlowOptionWhales,
  type FlowWhaleState,
} from "@darkfactory/api";

import { formatCount, formatMoney, formatWhole } from "./format.ts";
import { formatSessionShortDate } from "./put-call-ratio-view-model.ts";

export const WHALE_HEADERS = [
  "Contract",
  "Next-day result",
  "Sweep premium",
  "Size vs open interest",
  "Expiration",
  "Direction",
] as const;

export const WHALE_RULES_LINE = `Sweeps of ${formatMoney(FLOW_WHALE_RULES.minPremium)} or more in one contract and day, ${FLOW_WHALE_RULES.minDte} to ${FLOW_WHALE_RULES.maxDte} days to expiration, sweep size above open interest. Blocks do not count.`;

export const WHALE_CAUTION =
  "A whale print can be a hedge or one leg of a spread. Open interest counts all traders, so the result does not prove what this buyer or seller did. Research view, no trade advice: a test on 24 saved sessions found no proven signal.";

const WHALE_STATE_LABELS: Readonly<Record<FlowWhaleState, string>> = {
  gone: "Gone",
  no_data: "No data",
  partly_open: "Partly open",
  still_open: "Still open",
  waiting: "Waiting",
};

/** No base open interest: the last rule and the next day cannot be checked. */
const NOT_CHECKED = "Not checked";

export type WhaleTone = "neutral" | "success" | "warning";
const STATE_TONES: Readonly<Record<FlowWhaleState, WhaleTone>> = {
  gone: "neutral",
  no_data: "neutral",
  partly_open: "warning",
  still_open: "success",
  waiting: "neutral",
};

const SENTIMENT_LABELS: Readonly<Record<FlowOptionWhale["sentiment"], string>> =
  { bearish: "Bearish", bullish: "Bullish", neutral: "Mixed" };

export type WhaleRow = Readonly<{
  key: string;
  contract: string;
  day: string;
  result: string;
  resultDetail: string;
  resultTone: WhaleTone;
  premium: string;
  premiumDetail: string;
  size: string;
  sizeDetail: string;
  expiration: string;
  expirationDetail: string;
  direction: string;
  sentiment: FlowOptionWhale["sentiment"];
}>;

const resultDetail = (whale: FlowOptionWhale): string => {
  const { nextDay, openInterest } = whale;
  if (openInterest === null) return "Open interest not reported";
  if (nextDay.state === "waiting")
    return `Check on ${formatSessionShortDate(nextDay.day)}`;
  if (nextDay.openInterest === null || nextDay.keptShare === null)
    return `No open interest for ${formatSessionShortDate(nextDay.day)}`;
  const source = nextDay.source === "chain" ? " (chain)" : "";
  const change = `${formatWhole(openInterest)} → ${formatWhole(nextDay.openInterest)}${source}`;
  if (nextDay.state !== "partly_open") return change;
  // Partly open is never 0% or 100%, also after rounding.
  const left = Math.min(99, Math.max(1, Math.round(nextDay.keptShare * 100)));
  return `${change}, ${left}% left`;
};

export const whaleRows = (data: FlowOptionWhales): readonly WhaleRow[] =>
  data.whales.map((whale) => ({
    contract: whale.contract,
    day: formatSessionShortDate(whale.tradeDay),
    direction: SENTIMENT_LABELS[whale.sentiment],
    expiration: `${whale.dte} days`,
    expirationDetail: whale.early
      ? "6 months or more: can lose before it gains"
      : "",
    key: `${whale.tradeDay}-${whale.contract}`,
    premium: formatMoney(whale.sweepPremium),
    premiumDetail: `${formatWhole(whale.sweeps)} ${whale.sweeps === 1 ? "sweep" : "sweeps"}${whale.otherPremium > 0 ? `, ${formatMoney(whale.otherPremium)} not sweeps` : ""}`,
    result:
      whale.openInterest === null
        ? NOT_CHECKED
        : WHALE_STATE_LABELS[whale.nextDay.state],
    resultDetail: resultDetail(whale),
    resultTone: STATE_TONES[whale.nextDay.state],
    sentiment: whale.sentiment,
    size: formatWhole(whale.sweepSize),
    sizeDetail:
      whale.openInterest === null
        ? "open interest not reported"
        : `open interest ${formatWhole(whale.openInterest)}`,
  }));

export type WhaleMetric = Readonly<{ label: string; value: string }>;

/** Results count contracts that pass every rule; contracts with no reported open interest stand apart. */
export const whaleMetrics = (
  data: FlowOptionWhales
): readonly WhaleMetric[] => {
  const checked = data.whales.filter((whale) => whale.openInterest !== null);
  return [
    { label: "Whale contracts", value: formatCount(checked.length) },
    ...FLOW_WHALE_STATES.map((state) => ({
      label: WHALE_STATE_LABELS[state],
      value: formatCount(
        checked.filter((whale) => whale.nextDay.state === state).length
      ),
    })),
    {
      label: NOT_CHECKED,
      value: formatCount(data.whales.length - checked.length),
    },
  ];
};

/** What the list covers and what it leaves out. */
export const whaleCoverage = (data: FlowOptionWhales): string => {
  const cut = data.truncated ? " The list is cut; older rows are missing." : "";
  return `${data.ticker} since ${formatSessionShortDate(data.fromDay)}. ${formatWhole(data.withinOpenInterest)} more with enough premium and time had a size within open interest. Not checked: no open interest was reported, so a closing trade is possible.${cut}`;
};

/** Days whose totals can be too small, or null when every stored range was read. */
export const whaleIncompleteLine = (data: FlowOptionWhales): string | null =>
  data.incompleteDays.length === 0
    ? null
    : `Some prints are not read yet, so totals can be too small: ${data.incompleteDays.map(formatSessionShortDate).join(", ")}.`;

export const whaleEmptyLine = (ticker: FlowOptionTicker): string =>
  ticker === "SPX"
    ? "No SPX whales. SPX options trade only at Cboe, so the tape has no SPX sweeps."
    : `No ${ticker} contract met the whale rules in the stored days.`;
