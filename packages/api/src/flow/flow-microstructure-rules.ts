// What: pure order flow readings for the Live DOM strip and the chart order book view: volume
// adjusted mid price (VAMP), distance-weighted book pressure gradient, and the state of CVD, VAMP, OFI, pressure gradient and cancel-to-fill.
// Research only: describes the resting book and executed tape; not tested as a trading signal,
// never places orders. A missing, stale or incomplete input gives the state "no_value" and a reason, never 0.
// Doc: docs/vertex-rebuild/designs/vertex-orderflow-readings/design.md.

import type { FlowLiveDom, FlowLiveDomVolumeLimit } from "../contracts/flow.ts";
import {
  microprice,
  orderBookImbalance,
} from "../quant-lab/quant-microstructure.ts";
import { isOfiWindowMeasured, type LiveDomOfi } from "./flow-iceberg-rules.ts";
import {
  aggregateSide,
  classifyBookState,
  type LiveDomBookLevelInput,
} from "./flow-live-dom-rules.ts";

/** A book without an update for longer than this is stale (provisional, equals the OFI window). */
export const FLOW_MICROSTRUCTURE_STALE_SECONDS = 10;

export type BookIndicatorsInput = Readonly<{
  asks: readonly LiveDomBookLevelInput[];
  bids: readonly LiveDomBookLevelInput[];
  minTick: number | null;
  /**
   * Unit of the distance from the best price. "min_tick": the instrument's tick (ES, NQ).
   * "shown_prices": the largest step that fits the distances between the shown prices of each side. IBKR's minTick of a stock is the
   * smallest increment on any exchange or price (often 0.0001), not the step between its quotes.
   */
  step?: "min_tick" | "shown_prices";
}>;

export type BookUnknownReason =
  | "book_crossed"
  | "book_empty"
  | "book_one_sided"
  | "tick_missing";

export type BookIndicators =
  | Readonly<{
      /** Σ((bid − ask) / d) / Σ((bid + ask) / d), −1 (only asks) to +1 (only bids). */
      pressureGradient: number;
      /** Last distance used on both sides, in steps; the best price has distance 1. */
      reachTicks: number;
      state: "known";
      /** Price size of one step. */
      stepSize: number;
      vamp: number;
      /** VAMP minus mid, in steps. */
      vampOffsetTicks: number;
    }>
  | Readonly<{ reason: BookUnknownReason; state: "no_value" }>;

const greatestCommonDivisor = (a: number, b: number): number =>
  b === 0 ? a : greatestCommonDivisor(b, a % b);

/** Largest number of ticks that divides every distance from the best price; 1 without a distance. */
const shownStepTicks = (distances: readonly number[]): number =>
  Math.max(1, distances.reduce(greatestCommonDivisor, 0));

/** Sizes of one side by distance in steps; the best price has distance 1. */
const sizesByDistance = (
  sizes: ReadonlyMap<number, number>,
  bestTick: number,
  stepTicks: number
): readonly (readonly [distance: number, size: number])[] =>
  [...sizes].map(([tick, size]) => [
    Math.abs(tick - bestTick) / stepTicks + 1,
    size,
  ]);

const reachOf = (
  levels: readonly (readonly [distance: number, size: number])[]
): number => Math.max(...levels.map(([distance]) => distance));

/** Size of one side with each level divided by its distance; levels past `reach` are left out. */
const distanceWeightedSize = (
  levels: readonly (readonly [distance: number, size: number])[],
  reach: number
): number => {
  let sum = 0;
  for (const [distance, size] of levels) {
    if (distance <= reach) sum += size / distance;
  }
  return sum;
};

/** VAMP and pressure gradient of one book snapshot. */
export const readBookIndicators = (
  input: BookIndicatorsInput
): BookIndicators => {
  const { minTick } = input;
  if (minTick === null || !(Number.isFinite(minTick) && minTick > 0)) {
    return { reason: "tick_missing", state: "no_value" };
  }
  const bids = aggregateSide(input.bids, minTick);
  const asks = aggregateSide(input.asks, minTick);
  if (bids.size === 0 && asks.size === 0) {
    return { reason: "book_empty", state: "no_value" };
  }
  if (bids.size === 0 || asks.size === 0) {
    return { reason: "book_one_sided", state: "no_value" };
  }
  const bestBid = Math.max(...bids.keys());
  const bestAsk = Math.min(...asks.keys());
  if (classifyBookState(bestBid, bestAsk) === "crossed") {
    return { reason: "book_crossed", state: "no_value" };
  }
  const vampTicks = microprice(
    bestBid,
    bestAsk,
    bids.get(bestBid) as number,
    asks.get(bestAsk) as number
  );
  const stepTicks =
    input.step === "shown_prices"
      ? shownStepTicks([
          ...[...bids.keys()].map((tick) => bestBid - tick),
          ...[...asks.keys()].map((tick) => tick - bestAsk),
        ])
      : 1;
  const bidLevels = sizesByDistance(bids, bestBid, stepTicks);
  const askLevels = sizesByDistance(asks, bestAsk, stepTicks);
  // The feed can send a wider range on one side; comparing past the shorter side would add pressure
  // only because more prices arrived there.
  const reachTicks = Math.min(reachOf(bidLevels), reachOf(askLevels));
  return {
    pressureGradient: orderBookImbalance(
      distanceWeightedSize(bidLevels, reachTicks),
      distanceWeightedSize(askLevels, reachTicks)
    ),
    reachTicks,
    state: "known",
    stepSize: stepTicks * minTick,
    vamp: vampTicks * minTick,
    vampOffsetTicks: (vampTicks - (bestBid + bestAsk) / 2) / stepTicks,
  };
};

/** Why the net traded volume (buys minus sells) of a live frame is unknown. */
export type NetVolumeUnknownReason =
  | "tape_not_live"
  | "trades_unsigned"
  | `volume_${Exclude<FlowLiveDomVolumeLimit, "none">}`;

export type LiveDomReadingUnknownReason =
  | BookUnknownReason
  | NetVolumeUnknownReason
  | "book_locked"
  | "book_stale"
  | "depth_not_live"
  | "no_trades"
  | "ofi_window_gap"
  | "recorded_book"
  | "stream_not_live";

export type UnknownReading = Readonly<{
  reason: LiveDomReadingUnknownReason;
  state: "no_value";
}>;

export type LiveDomReadings = Readonly<{
  cancelToFill: Readonly<{ reason: "no_order_events"; state: "no_data" }>;
  cvd:
    | Readonly<{
        bought: number;
        sold: number;
        state: "known";
        /** Volume without a known side; not part of the value. */
        unsigned: number;
        value: number;
      }>
    | UnknownReading;
  ofi:
    | Readonly<{ state: "known"; value: number }>
    | Readonly<{
        coveredSeconds: number;
        reason: "ofi_collecting";
        state: "no_value";
      }>
    | UnknownReading;
  pressureGradient:
    | Readonly<{ reachTicks: number; state: "known"; value: number }>
    | UnknownReading;
  vamp:
    | Readonly<{ offsetTicks: number; state: "known"; value: number }>
    | UnknownReading;
}>;

export type LiveDomReadingsInput = Readonly<{
  /** Newest server time the browser received (frame or heartbeat), epoch ms. */
  asOfMs: number;
  frame: FlowLiveDom;
  ofi: LiveDomOfi;
  /** False while the stream is not delivering events. */
  streamLive: boolean;
}>;

const unknown = (reason: LiveDomReadingUnknownReason): UnknownReading => ({
  reason,
  state: "no_value",
});

/** Reason that makes every reading of the frame unknown. */
const frameBlock = (
  input: LiveDomReadingsInput
): LiveDomReadingUnknownReason | null => {
  if (!input.streamLive) return "stream_not_live";
  return input.frame.source === "live_stream" ? null : "recorded_book";
};

/** Reason that makes the readings of the resting book unknown before the book itself is read. */
const depthBlock = (
  frame: FlowLiveDom,
  asOfMs: number
): LiveDomReadingUnknownReason | null => {
  const { lastAt, state } = frame.depthFeed;
  if (state !== "live") return "depth_not_live";
  // Without a time the age is NaN, and the comparison is false: stale.
  const ageMs = asOfMs - Date.parse(lastAt ?? "");
  return ageMs <= FLOW_MICROSTRUCTURE_STALE_SECONDS * 1000
    ? null
    : "book_stale";
};

const readBook = (
  { asOfMs, frame }: LiveDomReadingsInput,
  blocked: LiveDomReadingUnknownReason | null
): BookIndicators | UnknownReading => {
  const reason = blocked ?? depthBlock(frame, asOfMs);
  return reason === null
    ? readBookIndicators({
        asks: frame.rows.map((row) => [row.price, row.askSize]),
        bids: frame.rows.map((row) => [row.price, row.bidSize]),
        minTick: frame.minTick,
      })
    : unknown(reason);
};

const tapeBlock = (frame: FlowLiveDom): "tape_not_live" | null =>
  frame.tapeFeed.state === "live" && frame.volumeSource !== "large_trades_only"
    ? null
    : "tape_not_live";

/** One rule for every place that shows the net traded volume of a live frame. */
export const netVolumeUnknownReason = (
  frame: FlowLiveDom
): NetVolumeUnknownReason | null => {
  const { totals, volumeLimit } = frame;
  const blocked = tapeBlock(frame);
  if (blocked !== null) return blocked;
  if (volumeLimit !== "none") return `volume_${volumeLimit}`;
  return totals.tradedBuy + totals.tradedSell === 0 && totals.tradedUnsigned > 0
    ? "trades_unsigned"
    : null;
};

const readCvd = (
  { totals }: FlowLiveDom,
  blocked: LiveDomReadingUnknownReason | null
): LiveDomReadings["cvd"] =>
  blocked === null
    ? {
        bought: totals.tradedBuy,
        sold: totals.tradedSell,
        state: "known",
        unsigned: totals.tradedUnsigned,
        value: totals.tradedDelta,
      }
    : unknown(blocked);

const readOfi = (
  input: LiveDomReadingsInput,
  blocked: LiveDomReadingUnknownReason | null
): LiveDomReadings["ofi"] => {
  if (blocked !== null) return unknown(blocked);
  const { bookState, volumeSource } = input.frame;
  if (volumeSource === "none") return unknown("no_trades");
  if (bookState === "locked") return unknown("book_locked");
  const { ofi10s, ofiWindow } = input.ofi;
  if (isOfiWindowMeasured(ofiWindow)) return { state: "known", value: ofi10s };
  return ofiWindow.unknownSteps > 0
    ? unknown("ofi_window_gap")
    : {
        coveredSeconds: ofiWindow.coveredSeconds,
        reason: "ofi_collecting",
        state: "no_value",
      };
};

/** The five order flow readings of one Live DOM frame, each with a value or the reason it has none. */
export const buildLiveDomReadings = (
  input: LiveDomReadingsInput
): LiveDomReadings => {
  const allBlocked = frameBlock(input);
  const book = readBook(input, allBlocked);
  const cancelToFill = {
    reason: "no_order_events",
    state: "no_data",
  } as const;
  const cvd = readCvd(
    input.frame,
    allBlocked ?? netVolumeUnknownReason(input.frame)
  );
  if (book.state === "no_value") {
    const blocked = unknown(book.reason);
    return {
      cancelToFill,
      cvd,
      ofi: blocked,
      pressureGradient: blocked,
      vamp: blocked,
    };
  }
  return {
    cancelToFill,
    cvd,
    ofi: readOfi(input, tapeBlock(input.frame)),
    pressureGradient: {
      reachTicks: book.reachTicks,
      state: "known",
      value: book.pressureGradient,
    },
    vamp: {
      offsetTicks: book.vampOffsetTicks,
      state: "known",
      value: book.vamp,
    },
  };
};
