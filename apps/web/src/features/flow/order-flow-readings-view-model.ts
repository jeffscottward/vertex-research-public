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
  NO_NET_VOLUME_TEXT,
  noNetVolumeText,
  startsAtReset,
} from "./live-dom-view-model.ts";

export type OrderFlowReadingCard = Readonly<{
  detail: string;
  id: "cancelToFill" | "cvd" | "ofi" | "pressureGradient" | "vamp";
  label: string;
  /** Direction of a signed value for its colour; 0 for prices, zero and cards without a value. */
  sign: -1 | 0 | 1;
  state: "known" | "no_data" | "no_value";
  value: string;
}>;

type ReadingCardsFrame = Pick<
  FlowLiveDom,
  "capturedAt" | "minTick" | "since" | "tapeCoveredSince" | "windowSeconds"
>;

/** The named state in the place of the number, and its cause. */
type NoValueText = Readonly<{ detail: string; value: string }>;

const BOOK_NO_VALUE: Readonly<Record<BookUnknownReason, NoValueText>> =
  Object.freeze({
    book_crossed: {
      detail: "Best bid is above best ask",
      value: "Crossed book",
    },
    book_empty: { detail: "No resting orders arrived", value: "Empty book" },
    book_one_sided: {
      detail: "Only bids or only asks arrived",
      value: "One-sided book",
    },
    tick_missing: {
      detail: "The feed sent no tick size",
      value: "No tick size",
    },
  });

const NO_VALUE: Readonly<Record<LiveDomReadingUnknownReason, NoValueText>> =
  Object.freeze({
    ...BOOK_NO_VALUE,
    book_locked: { detail: "Best bid equals best ask", value: "Locked book" },
    book_stale: {
      detail: "No book update for more than 10 s",
      value: "Old book",
    },
    depth_not_live: {
      detail: "Depth feed is not live",
      value: "No live depth",
    },
    no_trades: {
      detail: "No trade in the window yet",
      value: "Waiting for a trade",
    },
    ofi_window_gap: {
      detail: "Book was locked, one-sided or old in the last 10 s",
      value: "Gap in the book",
    },
    recorded_book: {
      detail: "The ladder shows no live book",
      value: "No live book",
    },
    stream_not_live: {
      detail: "The live stream is not connected",
      value: "Not live",
    },
    tape_not_live: {
      detail: NO_NET_VOLUME_TEXT.tape_not_live,
      value: "No live trades",
    },
    trades_unsigned: {
      detail: NO_NET_VOLUME_TEXT.trades_unsigned,
      value: "No trade sides",
    },
    volume_feed_start: {
      detail: NO_NET_VOLUME_TEXT.volume_feed_start,
      value: "Incomplete",
    },
    volume_prices: {
      detail: NO_NET_VOLUME_TEXT.volume_prices,
      value: "Incomplete",
    },
    volume_prints: {
      detail: NO_NET_VOLUME_TEXT.volume_prints,
      value: "Incomplete",
    },
  });

const countFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** Value rounded to 2 decimals, without a negative zero. */
const round2 = (value: number): number => Math.round(value * 100) / 100 || 0;

const signOf = (value: number): -1 | 0 | 1 => {
  if (value === 0) return 0;
  return value > 0 ? 1 : -1;
};

const midText = (offset: number): string => {
  const rounded = round2(offset);
  if (rounded === 0) return "at mid";
  return `${Math.abs(rounded).toFixed(2)} ticks ${rounded > 0 ? "above" : "below"} mid`;
};

const gradientValue = (gradient: number): string => {
  const rounded = round2(gradient);
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}`;
};

const leanText = (gradient: number): string => {
  const sign = signOf(round2(gradient));
  if (sign === 0) return "Balanced";
  return sign > 0 ? "More bids near the price" : "More asks near the price";
};

const noValueCard = (
  reading: Extract<LiveDomReadings["ofi"], { state: "no_value" }>
): Pick<OrderFlowReadingCard, "detail" | "sign" | "state" | "value"> => ({
  ...(reading.reason === "ofi_collecting"
    ? {
        detail: `${Math.floor(reading.coveredSeconds)} of 10 s measured`,
        value: "Collecting",
      }
    : NO_VALUE[reading.reason]),
  sign: 0,
  state: "no_value",
});

const cvdCard = (
  reading: LiveDomReadings["cvd"],
  frame: ReadingCardsFrame
): OrderFlowReadingCard => {
  const card = { id: "cvd", label: "CVD" } as const;
  if (reading.state === "no_value") {
    const noValue = { ...card, ...noValueCard(reading) };
    return reading.reason === "volume_feed_start"
      ? { ...noValue, detail: noNetVolumeText(reading.reason, frame) }
      : noValue;
  }
  const span = startsAtReset(frame)
    ? "Since reset"
    : `${Math.round(frame.windowSeconds / 60)}m window`;
  const unsigned =
    reading.unsigned > 0
      ? `, ${countFmt.format(reading.unsigned)} without a side`
      : "";
  return {
    ...card,
    detail: `${span}: ${countFmt.format(reading.bought)} bought, ${countFmt.format(reading.sold)} sold${unsigned}`,
    sign: signOf(Math.round(reading.value)),
    state: "known",
    value: formatSignedContracts(reading.value),
  };
};
const vampCard = (
  reading: LiveDomReadings["vamp"],
  decimals: number
): OrderFlowReadingCard => ({
  id: "vamp",
  label: "VAMP",
  ...(reading.state === "no_value"
    ? noValueCard(reading)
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
  ...(reading.state === "no_value"
    ? noValueCard(reading)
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
  ...(reading.state === "no_value"
    ? noValueCard(reading)
    : {
        detail: `${leanText(reading.value)}, ${reading.reachTicks} ${reading.reachTicks === 1 ? "tick" : "ticks"} each side`,
        sign: signOf(round2(reading.value)),
        state: "known",
        value: gradientValue(reading.value),
      }),
});

/** Five cards in reading order: trades, price, change at the best prices, whole book, cancels. */
export const buildLiveDomReadingCards = (
  readings: LiveDomReadings,
  frame: ReadingCardsFrame,
  cadenceMs: FlowLiveDomCadenceMs
): readonly OrderFlowReadingCard[] => [
  cvdCard(readings.cvd, frame),
  vampCard(readings.vamp, domPriceDecimals(frame.minTick) + 1),
  ofiCard(readings.ofi, cadenceMs),
  pressureGradientCard(readings.pressureGradient),
  {
    detail: "Needs order-by-order data. This feed sends only totals per price.",
    id: "cancelToFill",
    label: "Cancel-to-fill",
    sign: 0,
    state: readings.cancelToFill.state,
    value: "No order data",
  },
];

/** Shortest text of a price step without float noise: 0.01, 0.0001, 0.0000005. */
const stepText = (step: number): string =>
  step.toFixed(8).replace(/\.?0+$/, "");

/** One line with the two readings that a single order book snapshot can give. */
export const bookIndicatorsLine = (
  input: BookIndicatorsInput & Readonly<{ decimals: number; stale: boolean }>
): string => {
  const noValueLine = ({ detail, value }: NoValueText) =>
    `No VAMP or pressure gradient: ${value.toLowerCase()} (${detail.charAt(0).toLowerCase()}${detail.slice(1)})`;
  if (input.stale) {
    return noValueLine({
      detail: "The cache holds an old snapshot",
      value: "Stale snapshot",
    });
  }
  const book = readBookIndicators(input);
  if (book.state === "no_value") return noValueLine(BOOK_NO_VALUE[book.reason]);
  const offset = book.vampOffsetTicks * book.stepSize;
  const offsetText = formatDomPrice(Math.abs(offset), input.decimals);
  let mid = "at mid";
  if (Number(offsetText) > 0) {
    mid = `${offsetText} ${offset > 0 ? "above" : "below"} mid`;
  }
  const range =
    book.reachTicks === 1
      ? "best prices only"
      : `${book.reachTicks} × ${stepText(book.stepSize)} each side`;
  return `At this snapshot: VAMP ${formatDomPrice(book.vamp, input.decimals)} (${mid}) · pressure gradient ${gradientValue(book.pressureGradient)} (${leanText(book.pressureGradient).toLowerCase()}, ${range})`;
};
