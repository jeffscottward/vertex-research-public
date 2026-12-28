// What: text for the order flow readings (CVD, VAMP, OFI, pressure gradient, cancel-to-fill) on the
// Live DOM strip and in the chart order book view. A reading without a value says why.
// Research only: describes the book and trades; not tested as a trading signal.
// Used by: apps/web/src/components/portal/flow/order-flow-readings-strip.tsx,
// apps/web/src/components/portal/order-flow-views.tsx.

import {
  type BookIndicatorsInput,
  type BookUnknownReason,
  type FlowLiveDom,
  type FlowLiveDomCadenceMs,
  type LiveDomReadings,
  type LiveDomReadingUnknownReason,
  readBookIndicators,
} from "@darkfactory/api";

import {
  domPriceDecimals,
  formatDomPrice,
  formatSignedContracts,
  LIVE_DOM_VOLUME_LIMIT_TEXT,
} from "./live-dom-view-model.ts";

export type OrderFlowReadingCard = Readonly<{
  detail: string;
  id: "cancelToFill" | "cvd" | "ofi" | "pressureGradient" | "vamp";
  label: string;
  /** Direction of a signed value for its colour; 0 for prices, zero and cards without a value. */
  sign: -1 | 0 | 1;
  state: "known" | "unavailable" | "unknown";
  value: string;
}>;

const BOOK_UNKNOWN_TEXT: Readonly<Record<BookUnknownReason, string>> =
  Object.freeze({
    book_crossed: "Book is crossed",
    book_empty: "Book is empty",
    book_one_sided: "Book is one-sided",
    tick_missing: "Tick size is missing",
  });

const UNKNOWN_TEXT: Readonly<Record<LiveDomReadingUnknownReason, string>> =
  Object.freeze({
    ...BOOK_UNKNOWN_TEXT,
    book_locked: "Book is locked",
    book_stale: "No book update for more than 10 s",
    depth_not_live: "Depth feed is not live",
    no_trades: "Waiting for a trade in the window",
    ofi_window_gap: "Book was locked or one-sided in the last 10 s",
    recorded_book: "No live book",
    stream_not_live: "Stream is not live",
    tape_not_live: "Trade feed is not live",
    trades_unsigned: "No trade has a known side",
    volume_feed_start: LIVE_DOM_VOLUME_LIMIT_TEXT.feed_start,
    volume_prices: LIVE_DOM_VOLUME_LIMIT_TEXT.prices,
    volume_prints: LIVE_DOM_VOLUME_LIMIT_TEXT.prints,
  });

const countFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** Value rounded to 2 decimals, without a negative zero. */
const round2 = (value: number): number => Math.round(value * 100) / 100 || 0;

const signOf = (value: number): -1 | 0 | 1 => {
  if (value === 0) return 0;
  return value > 0 ? 1 : -1;
};

const midText = (offsetTicks: number): string => {
  const offset = round2(offsetTicks);
  if (offset === 0) return "at mid";
  return `${Math.abs(offset).toFixed(2)} ticks ${offset > 0 ? "above" : "below"} mid`;
};

const gradientValue = (gradient: number): string => {
  const rounded = round2(gradient);
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}`;
};

const gradientText = (gradient: number, reachTicks: number): string => {
  const sign = signOf(round2(gradient));
  let lean = "Balanced";
  if (sign > 0) lean = "More bids near the price";
  else if (sign < 0) lean = "More asks near the price";
  return `${lean}, ${reachTicks} ${reachTicks === 1 ? "tick" : "ticks"} each side`;
};

const unknownCard = (
  reading: Extract<LiveDomReadings["ofi"], { state: "unknown" }>
): Pick<OrderFlowReadingCard, "detail" | "sign" | "state" | "value"> => ({
  detail:
    reading.reason === "ofi_collecting"
      ? `Collecting: ${Math.floor(reading.coveredSeconds)} of 10 s`
      : UNKNOWN_TEXT[reading.reason],
  sign: 0,
  state: "unknown",
  value: "Unknown",
});

const cvdCard = (
  reading: LiveDomReadings["cvd"],
  span: string
): OrderFlowReadingCard => ({
  id: "cvd",
  label: "CVD",
  ...(reading.state === "unknown"
    ? unknownCard(reading)
    : {
        detail: `${span}: ${countFmt.format(reading.bought)} bought, ${countFmt.format(reading.sold)} sold${reading.unsigned > 0 ? `, ${countFmt.format(reading.unsigned)} without a side` : ""}`,
        sign: signOf(Math.round(reading.value)),
        state: "known",
        value: formatSignedContracts(reading.value),
      }),
});

const vampCard = (
  reading: LiveDomReadings["vamp"],
  decimals: number
): OrderFlowReadingCard => ({
  id: "vamp",
  label: "VAMP",
  ...(reading.state === "unknown"
    ? unknownCard(reading)
    : {
        detail: midText(reading.offsetTicks),
        sign: 0,
        state: "known",
        value: formatDomPrice(reading.value, decimals),
      }),
});

const ofiCard = (
  reading: LiveDomReadings["ofi"],
  cadenceMs: FlowLiveDomCadenceMs
): OrderFlowReadingCard => ({
  id: "ofi",
  label: "OFI (10 s)",
  ...(reading.state === "unknown"
    ? unknownCard(reading)
    : {
        detail: `Net size change at the best prices, sampled every ${cadenceMs < 1000 ? `${cadenceMs} ms` : `${cadenceMs / 1000} s`}`,
        sign: signOf(Math.round(reading.value)),
        state: "known",
        value: formatSignedContracts(reading.value),
      }),
});

const pressureGradientCard = (
  reading: LiveDomReadings["pressureGradient"]
): OrderFlowReadingCard => ({
  id: "pressureGradient",
  label: "Pressure gradient",
  ...(reading.state === "unknown"
    ? unknownCard(reading)
    : {
        detail: gradientText(reading.value, reading.reachTicks),
        sign: signOf(round2(reading.value)),
        state: "known",
        value: gradientValue(reading.value),
      }),
});

/** Five cards in reading order: trades, price, change at the best prices, whole book, cancels. */
export const buildLiveDomReadingCards = (
  readings: LiveDomReadings,
  frame: Pick<FlowLiveDom, "minTick" | "since" | "windowSeconds">,
  cadenceMs: FlowLiveDomCadenceMs
): readonly OrderFlowReadingCard[] => [
  cvdCard(
    readings.cvd,
    frame.since === null
      ? `${Math.round(frame.windowSeconds / 60)}m window`
      : "Since reset"
  ),
  vampCard(readings.vamp, domPriceDecimals(frame.minTick) + 1),
  ofiCard(readings.ofi, cadenceMs),
  pressureGradientCard(readings.pressureGradient),
  {
    detail: "Needs order-by-order data. This feed sends only totals per price.",
    id: "cancelToFill",
    label: "Cancel-to-fill",
    sign: 0,
    state: readings.cancelToFill.state,
    value: "Unavailable",
  },
];

/** One line with the two readings that a single order book snapshot can give. */
export const bookIndicatorsLine = (
  input: BookIndicatorsInput & Readonly<{ decimals: number; stale: boolean }>
): string => {
  const unknownLine = (reason: string) =>
    `VAMP and pressure gradient: Unknown (${reason})`;
  if (input.stale) return unknownLine("Cached snapshot is stale");
  const book = readBookIndicators(input);
  if (book.state === "unknown") {
    return unknownLine(BOOK_UNKNOWN_TEXT[book.reason]);
  }
  const lean = gradientText(book.pressureGradient, book.reachTicks);
  return `At this snapshot: VAMP ${formatDomPrice(book.vamp, input.decimals)} (${midText(book.vampOffsetTicks)}) · pressure gradient ${gradientValue(book.pressureGradient)} (${lean.charAt(0).toLowerCase()}${lean.slice(1)})`;
};
