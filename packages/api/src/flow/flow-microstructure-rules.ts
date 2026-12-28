// What: pure order flow readings for the Live DOM strip and the chart order book view: volume
// adjusted mid price (VAMP), distance-weighted book pressure gradient, and the known / unknown /
// unavailable state of CVD, VAMP, OFI, pressure gradient and cancel-to-fill.
// Research only: describes the resting book and executed tape; not tested as a trading signal,
// never places orders. A missing, stale or incomplete input is "unknown", never 0.
// Doc: docs/vertex-rebuild/designs/vertex-orderflow-readings/design.md.

import type { FlowLiveDom, FlowLiveDomVolumeLimit } from "../contracts/flow.ts";
import {
  microprice,
  orderBookImbalance,
} from "../quant-lab/quant-microstructure.ts";
import {
  FLOW_ICEBERG_WINDOW_SECONDS,
  type LiveDomIcebergSnapshot,
} from "./flow-iceberg-rules.ts";
import {
  aggregateSide,
  canonicalDomPrice,
  classifyBookState,
  type LiveDomBookLevelInput,
} from "./flow-live-dom-rules.ts";

/** A book without an update for longer than this is stale (provisional, equals the OFI window). */
export const FLOW_MICROSTRUCTURE_STALE_SECONDS = 10;

export type BookIndicatorsInput = Readonly<{
  asks: readonly LiveDomBookLevelInput[];
  bids: readonly LiveDomBookLevelInput[];
  minTick: number | null;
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
      /** Last distance used on both sides; the best price has distance 1. */
      reachTicks: number;
      state: "known";
      vamp: number;
      /** VAMP minus mid, in ticks. */
      vampOffsetTicks: number;
    }>
  | Readonly<{ reason: BookUnknownReason; state: "unknown" }>;

const reachOf = (
  sizes: ReadonlyMap<number, number>,
  bestTick: number
): number => {
  let reach = 1;
  for (const tick of sizes.keys()) {
    reach = Math.max(reach, Math.abs(tick - bestTick) + 1);
  }
  return reach;
};

/** Size of one side with each level divided by its distance; levels past `reach` are left out. */
const distanceWeightedSize = (
  sizes: ReadonlyMap<number, number>,
  bestTick: number,
  reach: number
): number => {
  let sum = 0;
  for (const [tick, size] of sizes) {
    const distance = Math.abs(tick - bestTick) + 1;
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
    return { reason: "tick_missing", state: "unknown" };
  }
  const bids = aggregateSide(input.bids, minTick);
  const asks = aggregateSide(input.asks, minTick);
  if (bids.size === 0 && asks.size === 0) {
    return { reason: "book_empty", state: "unknown" };
  }
  if (bids.size === 0 || asks.size === 0) {
    return { reason: "book_one_sided", state: "unknown" };
  }
  const bestBid = Math.max(...bids.keys());
  const bestAsk = Math.min(...asks.keys());
  if (classifyBookState(bestBid, bestAsk) === "crossed") {
    return { reason: "book_crossed", state: "unknown" };
  }
  const vampTicks = microprice(
    bestBid,
    bestAsk,
    bids.get(bestBid) as number,
    asks.get(bestAsk) as number
  );
  // The feed can send a wider range on one side; comparing past the shorter side would add pressure
  // only because more prices arrived there.
  const reachTicks = Math.min(reachOf(bids, bestBid), reachOf(asks, bestAsk));
  return {
    pressureGradient: orderBookImbalance(
      distanceWeightedSize(bids, bestBid, reachTicks),
      distanceWeightedSize(asks, bestAsk, reachTicks)
    ),
    reachTicks,
    state: "known",
    vamp: canonicalDomPrice(vampTicks, minTick),
    vampOffsetTicks: vampTicks - (bestBid + bestAsk) / 2,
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
  state: "unknown";
}>;

export type LiveDomReadings = Readonly<{
  cancelToFill: Readonly<{ reason: "no_order_events"; state: "unavailable" }>;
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
        state: "unknown";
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
  ofi: Pick<LiveDomIcebergSnapshot, "ofi10s" | "ofiWindow">;
  /** False while the stream is not delivering events. */
  streamLive: boolean;
}>;

const unknown = (reason: LiveDomReadingUnknownReason): UnknownReading => ({
  reason,
  state: "unknown",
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
  if (ofiWindow.unknownSteps > 0) return unknown("ofi_window_gap");
  if (ofiWindow.coveredSeconds < FLOW_ICEBERG_WINDOW_SECONDS) {
    return {
      coveredSeconds: ofiWindow.coveredSeconds,
      reason: "ofi_collecting",
      state: "unknown",
    };
  }
  return { state: "known", value: ofi10s };
};

/** The five order flow readings of one Live DOM frame, each with a value or the reason it has none. */
export const buildLiveDomReadings = (
  input: LiveDomReadingsInput
): LiveDomReadings => {
  const allBlocked = frameBlock(input);
  const book = readBook(input, allBlocked);
  const cancelToFill = {
    reason: "no_order_events",
    state: "unavailable",
  } as const;
  const cvd = readCvd(
    input.frame,
    allBlocked ?? netVolumeUnknownReason(input.frame)
  );
  if (book.state === "unknown") {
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
