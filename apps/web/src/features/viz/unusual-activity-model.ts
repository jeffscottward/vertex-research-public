// What: Pure view-model for O25 Unusual activity screener table.
// Normalizes unusual option contracts from either optionsAnalytics.snapshot (single stock)
// or smartMoney.unusualActivity (stored multi-ticker prints), sorts by premium or vol/OI,
// and formats columns matching mocks/O25.svg (ticker, strike, vol/OI, vol, premium).

import type {
  FlowSection,
  SmartMoneyUnusualActivityRow,
} from "@darkfactory/api";

import { formatCompactCount, formatCompactUsd } from "./chart-palette.ts";

export type UnusualSentiment = "bullish" | "bearish" | "neutral";
export type UnusualSortKey = "premium" | "volOi";

export type UnusualActivityRow = Readonly<{
  contract: string;
  expiry: string;
  id: string;
  openInterest: number | null;
  premium: number;
  premiumLabel: string;
  right: "call" | "put";
  sentiment: UnusualSentiment;
  strikeLabel: string;
  ticker: string;
  trades: number;
  unusual: boolean;
  volLabel: string;
  volOiLabel: string;
  volOiRatio: number | null;
  volOiTitle: string;
  volume: number | null;
  volumeOverOi: boolean | null;
}>;

interface FlowAccumulator {
  bearishPremium: number;
  bullishPremium: number;
  contract: string;
  expiry: string;
  openInterest: number | null;
  premium: number;
  right: "call" | "put";
  strike: number;
  trades: number;
  unusual: boolean;
  volume: number | null;
  volumeOverOi: boolean | null;
}

const formatStrike = (strike: number, right: "call" | "put"): string => {
  const num = Number.isInteger(strike) ? String(strike) : strike.toFixed(1);
  return `${num}${right === "call" ? "C" : "P"}`;
};

const formatRatio = (
  volOiRatio: number | null,
  volumeOverOi: boolean | null
): Readonly<{ label: string; title: string }> => {
  if (volOiRatio !== null) {
    return {
      label: `${volOiRatio.toFixed(1)}x`,
      title: `Contract volume is ${volOiRatio.toFixed(2)}x open interest`,
    };
  }
  if (volumeOverOi === true) {
    return {
      label: ">1x",
      title: "QuantData flagged volume greater than open interest",
    };
  }
  return {
    label: "no OI",
    title: "Open interest was 0 or not reported by QuantData",
  };
};

const isQualifyingFlowEvent = (
  event: FlowSection["events"][number]
): boolean => {
  if (event.unusual || event.volumeOverOi === true) return true;
  const vol = event.volume ?? null;
  const oi = event.openInterest ?? null;
  return vol !== null && oi !== null && oi > 0 && vol > oi;
};

const mergeFlowEvent = (
  acc: FlowAccumulator,
  event: FlowSection["events"][number]
): void => {
  acc.premium += event.premium;
  if (event.sentiment === "bullish") acc.bullishPremium += event.premium;
  else if (event.sentiment === "bearish") acc.bearishPremium += event.premium;
  acc.trades += 1;
  acc.unusual = acc.unusual || event.unusual;

  const eventVol = event.volume ?? null;
  if (eventVol !== null) {
    acc.volume =
      acc.volume === null ? eventVol : Math.max(acc.volume, eventVol);
  }

  const eventOi = event.openInterest ?? null;
  if (eventOi !== null && eventOi > 0) {
    acc.openInterest =
      acc.openInterest === null ? eventOi : Math.max(acc.openInterest, eventOi);
  }
  if (event.volumeOverOi === true) acc.volumeOverOi = true;
  else if (event.volumeOverOi === false && acc.volumeOverOi === null)
    acc.volumeOverOi = false;
};

const sentimentOf = (
  bullishPremium: number,
  bearishPremium: number
): UnusualSentiment => {
  if (bullishPremium > bearishPremium) return "bullish";
  if (bearishPremium > bullishPremium) return "bearish";
  return "neutral";
};

const accumulatorToRow = (
  symbol: string,
  key: string,
  item: FlowAccumulator
): UnusualActivityRow => {
  const volOiRatio =
    item.volume !== null && item.openInterest !== null && item.openInterest > 0
      ? Number((item.volume / item.openInterest).toFixed(2))
      : null;
  const effectiveVolOverOi =
    item.volumeOverOi ?? (volOiRatio === null ? null : volOiRatio > 1);
  const ratio = formatRatio(volOiRatio, effectiveVolOverOi);
  const volLabel =
    item.volume === null ? "no vol" : formatCompactCount(item.volume);
  return {
    contract: item.contract,
    expiry: item.expiry,
    id: `${symbol}|${key}`,
    openInterest: item.openInterest,
    premium: item.premium,
    premiumLabel: formatCompactUsd(item.premium),
    right: item.right,
    sentiment: sentimentOf(item.bullishPremium, item.bearishPremium),
    strikeLabel: formatStrike(item.strike, item.right),
    ticker: symbol,
    trades: item.trades,
    unusual: item.unusual,
    volLabel,
    volOiLabel: ratio.label,
    volOiRatio,
    volOiTitle: ratio.title,
    volume: item.volume,
    volumeOverOi: effectiveVolOverOi,
  };
};

export const fromOptionsAnalyticsFlow = (
  symbol: string,
  events: FlowSection["events"]
): readonly UnusualActivityRow[] => {
  const groups = new Map<string, FlowAccumulator>();

  for (const event of events) {
    if (!isQualifyingFlowEvent(event)) continue;
    const key = `${event.expiry}|${event.strike}|${event.right}`;
    let existing = groups.get(key);
    if (existing === undefined) {
      existing = {
        bearishPremium: 0,
        bullishPremium: 0,
        contract: event.contract,
        expiry: event.expiry,
        openInterest: null,
        premium: 0,
        right: event.right,
        strike: event.strike,
        trades: 0,
        unusual: false,
        volume: null,
        volumeOverOi: null,
      };
      groups.set(key, existing);
    }
    mergeFlowEvent(existing, event);
  }

  return [...groups.entries()]
    .map(([key, item]) => accumulatorToRow(symbol, key, item))
    .sort((a, b) => b.premium - a.premium || a.id.localeCompare(b.id));
};

export const fromSmartMoneyUnusual = (
  rows: readonly SmartMoneyUnusualActivityRow[]
): readonly UnusualActivityRow[] =>
  rows
    .map((row): UnusualActivityRow => {
      const ratio = formatRatio(row.volOiRatio, row.volumeOverOi);
      return {
        contract: row.contract,
        expiry: row.expiry,
        id: `${row.ticker}|${row.expiry}|${row.strike}|${row.right}`,
        openInterest: row.openInterest,
        premium: row.premium,
        premiumLabel: formatCompactUsd(row.premium),
        right: row.right,
        sentiment: row.sentiment,
        strikeLabel: formatStrike(row.strike, row.right),
        ticker: row.ticker,
        trades: row.trades,
        unusual: row.unusual,
        volLabel:
          row.volume === null ? "no vol" : formatCompactCount(row.volume),
        volOiLabel: ratio.label,
        volOiRatio: row.volOiRatio,
        volOiTitle: ratio.title,
        volume: row.volume,
        volumeOverOi: row.volumeOverOi,
      };
    })
    .sort((a, b) => b.premium - a.premium || a.id.localeCompare(b.id));

export const filterAndSortUnusualRows = (
  rows: readonly UnusualActivityRow[],
  options: Readonly<{ onlyVolOverOi: boolean; sortBy: UnusualSortKey }>
): readonly UnusualActivityRow[] => {
  const filtered = options.onlyVolOverOi
    ? rows.filter(
        (row) =>
          row.volumeOverOi === true ||
          (row.volOiRatio !== null && row.volOiRatio > 1)
      )
    : [...rows];
  if (options.sortBy === "volOi") {
    return filtered.sort((a, b) => {
      const ra = a.volOiRatio ?? -1;
      const rb = b.volOiRatio ?? -1;
      return rb - ra || b.premium - a.premium;
    });
  }
  return filtered.sort((a, b) => b.premium - a.premium);
};
