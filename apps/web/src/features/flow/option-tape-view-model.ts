// What: pure view-model formatting for the /flow 6-ticker Option Tape panel (flow.optionPrints).
// Research only: describes stored intraday option prints, never a trade signal.
import {
  FLOW_OPTION_PRINTS_MAX_LIMIT,
  FLOW_OPTION_TICKERS,
  type FlowFreshness,
  type FlowOptionPrints,
  type FlowOptionPrintView,
  type FlowOptionTicker,
} from "@darkfactory/api";

import {
  formatAge,
  formatCount,
  formatMoney,
  formatNyTime,
  formatPrice,
  formatSignedMoney,
  nyIsoDate,
} from "./format.ts";

export const OPTION_TAPE_FETCH_LIMIT = FLOW_OPTION_PRINTS_MAX_LIMIT;

export const OPTION_TAPE_TICKERS: readonly FlowOptionTicker[] =
  FLOW_OPTION_TICKERS;

export const OPTION_TAPE_WINDOWS = [15, 60, 390] as const;
export type OptionTapeWindowMinutes = (typeof OPTION_TAPE_WINDOWS)[number];

/** The tape shows every stored print, or the whale contracts (flow.optionWhales). */
export const OPTION_TAPE_VIEWS = ["prints", "whale"] as const;
export type OptionTapeView = (typeof OPTION_TAPE_VIEWS)[number];
export const OPTION_TAPE_VIEW_LABELS: Readonly<Record<OptionTapeView, string>> =
  { prints: "All prints", whale: "Whale" };

export const OPTION_TAPE_HEADERS = [
  "Time (ET)",
  "Contract",
  "DTE",
  "Side",
  "Sentiment",
  "Size",
  "Price",
  "BEP",
  "Premium",
  "Kind",
] as const;

export const OPTION_TAPE_RIGHT_OPTIONS = ["all", "call", "put"] as const;
export type OptionTapeRightFilter = (typeof OPTION_TAPE_RIGHT_OPTIONS)[number];

export const OPTION_TAPE_SENTIMENT_OPTIONS = [
  "all",
  "bullish",
  "bearish",
  "neutral",
] as const;
export type OptionTapeSentimentFilter =
  (typeof OPTION_TAPE_SENTIMENT_OPTIONS)[number];

export const OPTION_TAPE_KIND_OPTIONS = [
  "all",
  "sweep",
  "block",
  "split",
  "other",
  "unusual",
  "golden",
] as const;
export type OptionTapeKindFilter = (typeof OPTION_TAPE_KIND_OPTIONS)[number];

export const OPTION_TAPE_SIDE_OPTIONS = [
  "all",
  "above_ask",
  "ask",
  "mid",
  "bid",
  "below_bid",
  "not_classified",
] as const;
export type OptionTapeSideFilter = (typeof OPTION_TAPE_SIDE_OPTIONS)[number];

export const OPTION_TAPE_MIN_PREMIUM_OPTIONS = [
  0, 50_000, 100_000, 250_000, 500_000, 1_000_000,
] as const;
export type OptionTapeMinPremium =
  (typeof OPTION_TAPE_MIN_PREMIUM_OPTIONS)[number];

export const OPTION_TAPE_DTE_OPTIONS = [
  "all",
  "0dte",
  "7d",
  "30d",
  "30d_to_365d",
  "leaps",
] as const;
export type OptionTapeDteFilter = (typeof OPTION_TAPE_DTE_OPTIONS)[number];

export type OptionTapeFilters = Readonly<{
  right: OptionTapeRightFilter;
  sentiment: OptionTapeSentimentFilter;
  kind: OptionTapeKindFilter;
  side: OptionTapeSideFilter;
  minPremium: OptionTapeMinPremium;
  dte: OptionTapeDteFilter;
}>;

export const DEFAULT_OPTION_TAPE_FILTERS: OptionTapeFilters = {
  dte: "all",
  kind: "all",
  minPremium: 0,
  right: "all",
  sentiment: "all",
  side: "all",
};

export const OPTION_TAPE_RIGHT_LABELS: Readonly<
  Record<OptionTapeRightFilter, string>
> = {
  all: "All rights",
  call: "Calls",
  put: "Puts",
};

export const OPTION_TAPE_SENTIMENT_LABELS: Readonly<
  Record<OptionTapeSentimentFilter, string>
> = {
  all: "All sentiment",
  bearish: "Bearish",
  bullish: "Bullish",
  neutral: "Neutral",
};

export const OPTION_TAPE_KIND_LABELS: Readonly<
  Record<OptionTapeKindFilter, string>
> = {
  all: "All kinds",
  block: "Blocks",
  golden: "Golden",
  other: "Prints",
  split: "Splits",
  sweep: "Sweeps",
  unusual: "Unusual",
};

export const OPTION_TAPE_SIDE_LABELS: Readonly<
  Record<OptionTapeSideFilter, string>
> = {
  above_ask: "Above ask",
  all: "All sides",
  ask: "At ask",
  below_bid: "Below bid",
  bid: "At bid",
  mid: "Mid",
  not_classified: "Unclassified",
};

export const OPTION_TAPE_MIN_PREMIUM_LABELS: Readonly<
  Record<OptionTapeMinPremium, string>
> = {
  0: "Any size",
  50000: "$50K+",
  100000: "$100K+",
  250000: "$250K+",
  500000: "$500K+",
  1000000: "$1M+",
};

export const OPTION_TAPE_DTE_LABELS: Readonly<
  Record<OptionTapeDteFilter, string>
> = {
  "0dte": "0DTE",
  "7d": "≤7D",
  "30d": "≤30D",
  "30d_to_365d": "30–365D",
  all: "All DTE",
  leaps: "LEAPS (≥365D)",
};

export type OptionTapeTone = "neutral" | "success" | "warning";

export type OptionTapeFreshnessView = Readonly<{
  label: string;
  tone: OptionTapeTone;
}>;

export type OptionTapeMetric = Readonly<{
  label: string;
  value: string;
}>;

export type OptionTapeRow = Readonly<{
  key: string;
  time: string;
  contract: string;
  dte: string;
  side: string;
  sentiment: string;
  size: string;
  price: string;
  bep: string;
  premium: string;
  kind: string;
}>;

const FRESHNESS_TONE: Readonly<Record<FlowFreshness["state"], OptionTapeTone>> =
  {
    closed: "neutral",
    fresh: "success",
    never: "warning",
    stale: "warning",
  };

const FRESHNESS_LABEL: Readonly<Record<FlowFreshness["state"], string>> = {
  closed: "Closed",
  fresh: "Live",
  never: "No data yet",
  stale: "Stale",
};

const SIDE_LABELS: Readonly<
  Record<FlowOptionPrints["prints"][number]["side"], string>
> = {
  above_ask: "Above ask",
  ask: "Ask",
  below_bid: "Below bid",
  bid: "Bid",
  mid: "Mid",
  not_classified: "Unclassified",
};

const SENTIMENT_LABELS: Readonly<
  Record<FlowOptionPrints["prints"][number]["sentiment"], string>
> = {
  bearish: "Bearish",
  bullish: "Bullish",
  neutral: "Neutral",
};

const KIND_LABELS: Readonly<
  Record<FlowOptionPrints["prints"][number]["consolidation"], string>
> = {
  block: "Block",
  other: "Print",
  split: "Split",
  sweep: "Sweep",
};

export const optionTapeFreshness = (
  freshness: FlowFreshness
): OptionTapeFreshnessView => {
  const base = FRESHNESS_LABEL[freshness.state];
  const age =
    freshness.ageSeconds === null
      ? ""
      : ` · ${formatAge(freshness.ageSeconds)}`;
  return {
    label: `${base}${age}`,
    tone: FRESHNESS_TONE[freshness.state],
  };
};

export const optionTapeUnreadLine = (unreadRanges: number): string =>
  unreadRanges === 0
    ? "0 unread gap ranges"
    : `${formatCount(unreadRanges)} unread gap ${unreadRanges === 1 ? "range" : "ranges"} catching up`;

export const optionTapeMetrics = (
  data: FlowOptionPrints
): readonly OptionTapeMetric[] => [
  { label: "Trades", value: formatCount(data.summary.trades) },
  { label: "Call premium", value: formatMoney(data.summary.callPremium) },
  { label: "Put premium", value: formatMoney(data.summary.putPremium) },
  { label: "Bullish", value: formatMoney(data.summary.bullishPremium) },
  { label: "Bearish", value: formatMoney(data.summary.bearishPremium) },
  {
    label: "Sweeps / Golden",
    value: `${formatCount(data.summary.sweeps)} / ${formatCount(data.summary.goldenSweeps)}`,
  },
  {
    label: "Blocks / Unusual",
    value: `${formatCount(data.summary.blocks)} / ${formatCount(data.summary.unusualCount)}`,
  },
];

const DAY_MS = 86_400_000;

/** Calendar days from the print's New York trade date to `expiry`, floored at 0. */
export const optionPrintDte = (expiry: string, at: string): number | null => {
  const tradeDay = nyIsoDate(at);
  if (tradeDay === null) return null;
  const diff = Math.round(
    (Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${tradeDay}T00:00:00Z`)) /
      DAY_MS
  );
  return Number.isFinite(diff) ? Math.max(0, diff) : null;
};

export const isSweepPrint = (print: FlowOptionPrintView): boolean =>
  print.consolidation === "sweep" || print.goldenSweep;

export const countActiveOptionTapeFilters = (
  filters: OptionTapeFilters
): number =>
  Number(filters.right !== "all") +
  Number(filters.sentiment !== "all") +
  Number(filters.kind !== "all") +
  Number(filters.side !== "all") +
  Number(filters.minPremium !== 0) +
  Number(filters.dte !== "all");

const matchesKind = (
  print: FlowOptionPrintView,
  kind: OptionTapeKindFilter
): boolean => {
  if (kind === "all") return true;
  if (kind === "sweep") return isSweepPrint(print);
  if (kind === "unusual") return print.unusual;
  if (kind === "golden") return print.goldenSweep;
  return print.consolidation === kind;
};

const matchesDte = (
  dte: number | null,
  filter: OptionTapeDteFilter
): boolean => {
  if (filter === "all") return true;
  if (dte === null) return false;
  if (filter === "0dte") return dte === 0;
  if (filter === "7d") return dte <= 7;
  if (filter === "30d") return dte <= 30;
  if (filter === "30d_to_365d") return dte >= 30 && dte <= 365;
  return dte >= 365;
};

export const filterOptionTapePrints = (
  prints: readonly FlowOptionPrintView[],
  filters: OptionTapeFilters
): readonly FlowOptionPrintView[] =>
  prints.filter((print) => {
    if (filters.right !== "all" && print.right !== filters.right) return false;
    if (filters.sentiment !== "all" && print.sentiment !== filters.sentiment) {
      return false;
    }
    if (!matchesKind(print, filters.kind)) return false;
    if (filters.side !== "all" && print.side !== filters.side) return false;
    if (print.premium < filters.minPremium) return false;
    return matchesDte(optionPrintDte(print.expiry, print.at), filters.dte);
  });

/** Metrics over the matched prints of the loaded tape slice (separate from full-window server totals). */
export const optionTapeSliceMetrics = (
  matched: readonly FlowOptionPrintView[],
  loadedCount: number
): readonly OptionTapeMetric[] => {
  let callPremium = 0;
  let putPremium = 0;
  let callContracts = 0;
  let putContracts = 0;
  let sweepPremium = 0;
  for (const print of matched) {
    if (print.right === "call") {
      callPremium += print.premium;
      callContracts += print.size;
    } else {
      putPremium += print.premium;
      putContracts += print.size;
    }
    if (isSweepPrint(print)) sweepPremium += print.premium;
  }
  const totalPremium = callPremium + putPremium;
  const pcRatio =
    callContracts === 0
      ? "no calls"
      : `${(putContracts / callContracts).toFixed(2)}x`;
  const sweepShare =
    totalPremium === 0
      ? "no premium"
      : `${((sweepPremium / totalPremium) * 100).toFixed(1)}%`;
  return [
    {
      label: "Matched",
      value: `${formatCount(matched.length)} / ${formatCount(loadedCount)}`,
    },
    {
      label: "Slice net prem",
      value: formatSignedMoney(callPremium - putPremium),
    },
    { label: "Slice P/C vol", value: pcRatio },
    { label: "Slice sweep share", value: sweepShare },
  ];
};

export const optionTapeRows = (
  data: FlowOptionPrints,
  prints: readonly FlowOptionPrintView[] = data.prints
): readonly OptionTapeRow[] =>
  prints.map((print, index) => {
    const dte = optionPrintDte(print.expiry, print.at);
    const bep =
      print.price === null
        ? "no price"
        : formatPrice(
            print.right === "call"
              ? print.strike + print.price
              : print.strike - print.price
          );
    return {
      bep,
      contract: print.contract,
      dte: dte === null ? "no date" : `${dte}d`,
      key: `${print.at}-${print.contract}-${index}`,
      kind: print.goldenSweep
        ? "Golden sweep"
        : KIND_LABELS[print.consolidation],
      premium: formatMoney(print.premium),
      price: formatPrice(print.price),
      sentiment: SENTIMENT_LABELS[print.sentiment],
      side: SIDE_LABELS[print.side],
      size: formatCount(print.size),
      time: formatNyTime(print.at),
    };
  });

export const optionTapeWindowLabel = (
  windowMinutes: OptionTapeWindowMinutes
): string => (windowMinutes === 390 ? "Session" : `${windowMinutes}m`);
