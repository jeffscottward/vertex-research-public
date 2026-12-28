// What: pure view-model for the Jigsaw-style Live DOM ladder panel of /flow
// (flow.liveDom / flow.liveDomStream, flow-live-dom.v1). Computes pulling/stacking queue deltas
// keyed by integer tickIndex, axis-lock / recenter row slicing, proportional depth & volume bars,
// KPI summaries, status-language-compliant connection banners, and keyboard row inspection.
// Research only: describes the resting book and executed tape, never a trade signal.
// Used by: apps/web/src/components/portal/flow-live-dom-panel.tsx,
// apps/web/src/components/portal/flow-workspace.tsx.

import {
  FLOW_GROUPS,
  FLOW_INSTRUMENTS,
  FLOW_LIVE_DOM_CADENCE_MS,
  FLOW_LIVE_DOM_WINDOW_SECONDS,
  type FlowIcebergZone,
  type FlowLiveDom,
  type FlowLiveDomCadenceMs,
  type FlowLiveDomRow,
  type FlowLiveDomWindowSeconds,
  type FlowTapeSymbol,
  formatIcebergExhaustionPct,
  type LiveDomIcebergLevel,
  type LiveDomIcebergSnapshot,
  type LiveDomReadings,
  type NetVolumeUnknownReason,
  netVolumeUnknownReason,
} from "@darkfactory/api";
import type { LiveDomConnectionPhase } from "@darkfactory/state/live-dom-stream";

import { formatEtSeconds, formatNyDateTime, nyIsoDate } from "./format.ts";
import { tapeSymbolOf } from "./tape-speed-view-model.ts";
import type { FlowSymbol } from "./view-model.ts";

type LiveDomRequest = Readonly<{
  rows?: number;
  since?: number;
  symbol: FlowTapeSymbol;
  windowSeconds: FlowLiveDomWindowSeconds;
}>;

export type LiveDomStreamRequest = LiveDomRequest &
  Readonly<{
    cadenceMs: FlowLiveDomCadenceMs;
  }>;
export type BookLevelSizes = Readonly<{
  askSize: number;
  bidSize: number;
}>;

export type BookSizesByTick = ReadonlyMap<number, BookLevelSizes>;

export type LiveDomIcebergRowBadge = Readonly<{
  level: LiveDomIcebergLevel;
  shortLabel: string;
  zone: FlowIcebergZone;
}>;

export type LiveDomIcebergSummaryItem = Readonly<{
  detail: string;
  key: string;
  priceText: string;
  shortLabel: string;
  sideLabel: "Bid" | "Ask";
  telemetry: string;
  zone: FlowIcebergZone;
}>;

export type LiveDomDisplayRow = Readonly<{
  ariaLabel: string;
  askBarPct: number;
  askDelta: number;
  askDeltaText: string;
  askSizeText: string;
  askTradeBarPct: number;
  askTradeText: string;
  bidBarPct: number;
  bidDelta: number;
  bidDeltaText: string;
  bidSizeText: string;
  bidTradeBarPct: number;
  bidTradeText: string;
  iceberg: LiveDomIcebergRowBadge | null;
  priceText: string;
  row: FlowLiveDomRow;
  tradedDeltaText: string;
  tradedTotalText: string;
  volBuyBarPct: number;
  volSellBarPct: number;
  volUnsignedBarPct: number;
}>;
export type LiveDomKpi = Readonly<{
  detail: string;
  id: "inside" | "last" | "imbalance" | "volume";
  label: string;
  value: string;
}>;

export type LiveDomStatusBanner = Readonly<{
  badge: string;
  detail: string;
  tone: "success" | "warning" | "destructive" | "neutral";
}>;

const LIVE_DOM_DEFAULT_VISIBLE_ROWS = 25;
export const LIVE_DOM_WINDOW_OPTIONS: readonly Readonly<{
  label: string;
  seconds: FlowLiveDomWindowSeconds;
}>[] = FLOW_LIVE_DOM_WINDOW_SECONDS.map((seconds) => ({
  label: `${Math.round(seconds / 60)}m`,
  seconds,
}));

export const LIVE_DOM_CADENCE_OPTIONS: readonly Readonly<{
  label: string;
  ms: FlowLiveDomCadenceMs;
}>[] = FLOW_LIVE_DOM_CADENCE_MS.map((ms) => ({
  label: ms < 1000 ? `${ms} ms` : `${ms / 1000} s`,
  ms,
}));

const wholeFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const pctFmt = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
  minimumFractionDigits: 1,
});

/** Futures contract symbol paired with the active /flow page symbol (SPY->ES, QQQ->NQ). */
export const domSymbolOf = (symbol: FlowSymbol): FlowTapeSymbol =>
  tapeSymbolOf(symbol);

/** Panel title naming the futures contract and, for SPY/QQQ, the paired index group. */
export const liveDomTitle = (symbol: FlowSymbol): string => {
  const future = domSymbolOf(symbol);
  if (future === symbol) return `Live DOM ladder (${future})`;
  const group = FLOW_GROUPS[FLOW_INSTRUMENTS[symbol].group].label;
  return `Live DOM ladder (${future}, the future of the ${group} group)`;
};

/** Price decimals required to display minTick cleanly (minimum 2 decimals for futures). */
export const domPriceDecimals = (minTick: number): number => {
  const text = String(minTick);
  const dot = text.indexOf(".");
  if (dot === -1) return 2;
  return Math.max(2, text.length - dot - 1);
};

export const formatDomPrice = (price: number, decimals: number): string =>
  price.toFixed(decimals);

export const formatSignedContracts = (value: number): string => {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${wholeFmt.format(rounded)}`;
  if (rounded < 0) return `-${wholeFmt.format(Math.abs(rounded))}`;
  return "0";
};

/** Snapshots current resting bid/ask sizes keyed by integer tickIndex for next-frame diffing. */
export const captureBookSizes = (
  rows: readonly FlowLiveDomRow[]
): BookSizesByTick => {
  const map = new Map<number, BookLevelSizes>();
  for (const row of rows) {
    if (row.bidSize > 0 || row.askSize > 0) {
      map.set(row.tickIndex, { askSize: row.askSize, bidSize: row.bidSize });
    }
  }
  return map;
};

/** True when symbol, contract, or data source changed and client deltas/axis-lock must reset. */
export const shouldResetDomClientState = (
  prev: FlowLiveDom | null,
  next: FlowLiveDom
): boolean =>
  prev === null ||
  prev.symbol !== next.symbol ||
  prev.contract !== next.contract ||
  prev.source !== next.source;

/** Center tick index of a frame (mid -> bestBid/bestAsk -> lastTrade -> POC -> middle row). */
export const frameCenterTick = (frame: FlowLiveDom): number | null => {
  if (frame.mid !== null) return Math.round(frame.mid / frame.minTick);
  if (frame.lastTrade !== null) {
    return Math.round(frame.lastTrade.price / frame.minTick);
  }
  if (frame.pocPrice !== null) {
    return Math.round(frame.pocPrice / frame.minTick);
  }
  return null;
};

/** Slices up to `maxVisibleRows` contiguous rows centered on `centerTick` (descending price). */
export const sliceDomRows = (
  rows: readonly FlowLiveDomRow[],
  centerTick: number | null,
  maxVisibleRows = LIVE_DOM_DEFAULT_VISIBLE_ROWS
): readonly FlowLiveDomRow[] => {
  if (rows.length <= maxVisibleRows || centerTick === null) return rows;
  let nearestIdx = 0;
  let nearestDist = Number.POSITIVE_INFINITY;
  for (const [index, row] of rows.entries()) {
    const dist = Math.abs(row.tickIndex - centerTick);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestIdx = index;
    }
  }
  const half = Math.floor(maxVisibleRows / 2);
  let start = Math.max(0, nearestIdx - half);
  if (start + maxVisibleRows > rows.length) {
    start = rows.length - maxVisibleRows;
  }
  return rows.slice(start, start + maxVisibleRows);
};

const pctOf = (value: number, max: number): number =>
  value <= 0 ? 0 : Math.min(100, Math.round((value / max) * 100));

const ICEBERG_ZONE_SHORT_LABELS: Readonly<Record<FlowIcebergZone, string>> =
  Object.freeze({
    break_risk: "BREAK RISK",
    exhausted: "RAN OUT",
    intact: "INTACT",
    watch: "WATCH",
  });

export const formatIcebergRowBadge = (
  level: LiveDomIcebergLevel
): LiveDomIcebergRowBadge => {
  const pct = formatIcebergExhaustionPct(level.exhaustionProb, level.zone);
  const shortLabel =
    level.zone === "exhausted"
      ? "ICE RAN OUT"
      : `ICE ${pct}% ${ICEBERG_ZONE_SHORT_LABELS[level.zone]}`;
  return { level, shortLabel, zone: level.zone };
};

const formatIcebergReadout = (level: LiveDomIcebergLevel): string => {
  const sideLabel = level.side === "bid" ? "Bid" : "Ask";
  const pct = formatIcebergExhaustionPct(level.exhaustionProb, level.zone);
  const zoneLabel = ICEBERG_ZONE_SHORT_LABELS[level.zone];
  return `Iceberg (L2+tape inferred, heuristic prior): ${sideLabel} filled ${wholeFmt.format(level.filledVolume)} vs shown ${wholeFmt.format(level.medianDisplayedSize)} (${level.tradedToDisplayedRatio.toFixed(1)}x), est. hidden ${wholeFmt.format(level.estimatedRemaining)}, break score ${pct}% (${zoneLabel})`;
};

export const buildLiveDomIcebergSummary = (
  snapshot: LiveDomIcebergSnapshot | null,
  minTick: number,
  ofi: LiveDomReadings["ofi"]
): readonly LiveDomIcebergSummaryItem[] => {
  if (snapshot === null || snapshot.levels.length === 0) return [];
  const decimals = domPriceDecimals(minTick);
  // The same reading as the OFI card, so both show a number or neither does.
  const ofiText =
    ofi.state === "known" ? formatSignedContracts(ofi.value) : "not measured";
  return snapshot.levels.slice(0, 3).map((level) => {
    const badge = formatIcebergRowBadge(level);
    const telemetry = level.flowSampled
      ? `λ ${level.lambdaRate.toFixed(1)}/s · OFI ${ofiText} · ρ ${level.refillRate.toFixed(2)}/s`
      : "window volume · baseline prior";
    return {
      detail: `${wholeFmt.format(level.filledVolume)} filled / ${wholeFmt.format(level.medianDisplayedSize)} shown · est. ${wholeFmt.format(level.estimatedRemaining)} hidden`,
      key: `${level.side}:${level.tickIndex}`,
      priceText: formatDomPrice(level.price, decimals),
      shortLabel: badge.shortLabel,
      sideLabel: level.side === "bid" ? "Bid" : "Ask",
      telemetry,
      zone: level.zone,
    };
  });
};
const buildRowAriaLabel = (
  row: FlowLiveDomRow,
  priceText: string,
  bidDelta: number,
  askDelta: number,
  iceberg: LiveDomIcebergRowBadge | null
): string => {
  const parts: string[] = [`Price ${priceText}`];
  if (row.isBestAsk) parts.push("best ask");
  if (row.isBestBid) parts.push("best bid");
  if (row.isLastTrade) parts.push("last trade");
  if (row.isPoc) parts.push("point of control");
  if (row.bidSize > 0) parts.push(`bid ${wholeFmt.format(row.bidSize)}`);
  if (bidDelta !== 0)
    parts.push(`bid change ${formatSignedContracts(bidDelta)}`);
  if (row.askSize > 0) parts.push(`ask ${wholeFmt.format(row.askSize)}`);
  if (askDelta !== 0)
    parts.push(`ask change ${formatSignedContracts(askDelta)}`);
  if (row.tradedTotal > 0) {
    parts.push(
      `traded ${wholeFmt.format(row.tradedTotal)} (${wholeFmt.format(row.tradedSell)} sold at bid, ${wholeFmt.format(row.tradedBuy)} bought at ask, net ${formatSignedContracts(row.tradedDelta)})`
    );
  }
  if (row.imbalance === "buy") parts.push("3x buy imbalance");
  if (row.imbalance === "sell") parts.push("3x sell imbalance");
  if (iceberg !== null) parts.push(formatIcebergReadout(iceberg.level));
  return parts.join(", ");
};

/** Builds display rows with queue deltas, normalized bar widths, formatted text, and aria labels. */
export const buildLiveDomDisplayRows = (
  frame: FlowLiveDom,
  prevBookSizes: BookSizesByTick | null,
  lockedCenterTick: number | null,
  maxVisibleRows = LIVE_DOM_DEFAULT_VISIBLE_ROWS,
  icebergsByTick: ReadonlyMap<number, LiveDomIcebergLevel> | null = null
): readonly LiveDomDisplayRow[] => {
  const centerTick = lockedCenterTick ?? frameCenterTick(frame);
  const visible = sliceDomRows(frame.rows, centerTick, maxVisibleRows);
  const decimals = domPriceDecimals(frame.minTick);

  let maxBook = 0;
  let maxSideTrade = 0;
  let maxVol = 0;
  for (const row of visible) {
    if (row.bidSize > maxBook) maxBook = row.bidSize;
    if (row.askSize > maxBook) maxBook = row.askSize;
    if (row.tradedSell > maxSideTrade) maxSideTrade = row.tradedSell;
    if (row.tradedBuy > maxSideTrade) maxSideTrade = row.tradedBuy;
    if (row.tradedTotal > maxVol) maxVol = row.tradedTotal;
  }

  return visible.map((row) => {
    const prev = prevBookSizes?.get(row.tickIndex);
    const bidDelta =
      prevBookSizes === null ? 0 : row.bidSize - (prev?.bidSize ?? 0);
    const askDelta =
      prevBookSizes === null ? 0 : row.askSize - (prev?.askSize ?? 0);
    const priceText = formatDomPrice(row.price, decimals);
    const totalPct = pctOf(row.tradedTotal, maxVol);
    const volBuyBarPct =
      row.tradedTotal > 0
        ? Math.round((row.tradedBuy / row.tradedTotal) * totalPct)
        : 0;
    const volSellBarPct =
      row.tradedTotal > 0
        ? Math.min(
            totalPct - volBuyBarPct,
            Math.round((row.tradedSell / row.tradedTotal) * totalPct)
          )
        : 0;
    const volUnsignedBarPct = Math.max(
      0,
      totalPct - volBuyBarPct - volSellBarPct
    );
    const icebergLevel = icebergsByTick?.get(row.tickIndex) ?? null;
    const iceberg =
      icebergLevel === null ? null : formatIcebergRowBadge(icebergLevel);

    return {
      ariaLabel: buildRowAriaLabel(row, priceText, bidDelta, askDelta, iceberg),
      askBarPct: pctOf(row.askSize, maxBook),
      askDelta,
      askDeltaText: askDelta === 0 ? "" : formatSignedContracts(askDelta),
      askSizeText: row.askSize > 0 ? wholeFmt.format(row.askSize) : "",
      askTradeBarPct: pctOf(row.tradedBuy, maxSideTrade),
      askTradeText: row.tradedBuy > 0 ? wholeFmt.format(row.tradedBuy) : "",
      bidBarPct: pctOf(row.bidSize, maxBook),
      bidDelta,
      bidDeltaText: bidDelta === 0 ? "" : formatSignedContracts(bidDelta),
      bidSizeText: row.bidSize > 0 ? wholeFmt.format(row.bidSize) : "",
      bidTradeBarPct: pctOf(row.tradedSell, maxSideTrade),
      bidTradeText: row.tradedSell > 0 ? wholeFmt.format(row.tradedSell) : "",
      iceberg,
      priceText,
      row,
      tradedDeltaText:
        row.tradedTotal > 0 ? formatSignedContracts(row.tradedDelta) : "",
      tradedTotalText:
        row.tradedTotal > 0 ? wholeFmt.format(row.tradedTotal) : "",
      volBuyBarPct,
      volSellBarPct,
      volUnsignedBarPct,
    };
  });
};

/** Why there is no net traded volume; shared by the volume card and the CVD card. */
export const NO_NET_VOLUME_TEXT: Readonly<
  Record<NetVolumeUnknownReason, string>
> = Object.freeze({
  tape_not_live: "Trade feed is not live",
  trades_unsigned: "No trade has a known side",
  volume_feed_start: "Trade feed may have started inside this window",
  volume_prices: "Limit of 200 traded prices reached: total can be incomplete",
  volume_prints: "Limit of 50,000 trades reached: total can be incomplete",
});

/** "13:53:58 ET", with the New York date first when it is not the day of the frame. */
const coveredSinceText = (at: string, capturedAt: string): string => {
  const day = nyIsoDate(at);
  return day === nyIsoDate(capturedAt)
    ? formatEtSeconds(at)
    : `${day} ${formatEtSeconds(at)}`;
};

/** The reason, with the start of the trade stream when the frame knows it. */
export const noNetVolumeText = (
  reason: NetVolumeUnknownReason,
  frame: Pick<FlowLiveDom, "capturedAt" | "tapeCoveredSince">
): string =>
  reason === "volume_feed_start" && frame.tapeCoveredSince !== null
    ? `Trade feed complete only since ${coveredSinceText(frame.tapeCoveredSince, frame.capturedAt)}, inside this window`
    : NO_NET_VOLUME_TEXT[reason];

/** True while the volume window still starts at the owner's reset, not at the window length. */
export const startsAtReset = (
  frame: Pick<FlowLiveDom, "capturedAt" | "since" | "windowSeconds">
): boolean =>
  frame.since !== null &&
  Date.parse(frame.capturedAt) / 1000 - frame.since <= frame.windowSeconds;

/** Builds the four KPI cards shown above the Live DOM ladder. */
export const buildLiveDomKpis = (frame: FlowLiveDom): readonly LiveDomKpi[] => {
  const decimals = domPriceDecimals(frame.minTick);

  let insideValue = "No resting quotes";
  let insideDetail = "Waiting for CME L2 quotes";
  if (
    frame.bookState === "normal" &&
    frame.bestBid !== null &&
    frame.bestAsk !== null &&
    frame.spread !== null &&
    frame.spreadTicks !== null
  ) {
    insideValue = `${formatDomPrice(frame.bestBid, decimals)} × ${formatDomPrice(frame.bestAsk, decimals)}`;
    insideDetail = `Spread ${frame.spread.toFixed(decimals)} (${frame.spreadTicks} ${frame.spreadTicks === 1 ? "tick" : "ticks"})`;
  } else if (frame.bookState === "locked" && frame.bestBid !== null) {
    insideValue = `Locked ${formatDomPrice(frame.bestBid, decimals)}`;
    insideDetail = "Best bid equals best ask (0 ticks)";
  } else if (
    frame.bookState === "crossed" &&
    frame.bestBid !== null &&
    frame.bestAsk !== null &&
    frame.spread !== null
  ) {
    insideValue = `${formatDomPrice(frame.bestBid, decimals)} × ${formatDomPrice(frame.bestAsk, decimals)}`;
    insideDetail = `Crossed book (${frame.spread.toFixed(decimals)})`;
  } else if (frame.bookState === "one_sided") {
    const sideText =
      frame.bestBid === null
        ? `Ask ${formatDomPrice(frame.bestAsk as number, decimals)}`
        : `Bid ${formatDomPrice(frame.bestBid, decimals)}`;
    insideValue = sideText;
    insideDetail = "One-sided book";
  }

  const lastValue =
    frame.lastTrade === null
      ? "No prints yet"
      : `${formatDomPrice(frame.lastTrade.price, decimals)} × ${wholeFmt.format(frame.lastTrade.size)} ${frame.lastTrade.side}`;
  const lastDetail =
    frame.lastTrade === null
      ? startsAtReset(frame)
        ? "No trades since reset"
        : `No trades in ${Math.round(frame.windowSeconds / 60)}m window`
      : `Last print at ${formatEtSeconds(frame.lastTrade.t)}`;

  const imbalanceValue =
    frame.totals.bidSharePct === null
      ? "No resting depth"
      : `${pctFmt.format(frame.totals.bidSharePct)}% bid`;
  const imbalanceDetail =
    frame.totals.bidSharePct === null
      ? "0 bid / 0 ask contracts"
      : `${wholeFmt.format(frame.totals.bidSize)} bid / ${wholeFmt.format(frame.totals.askSize)} ask`;

  const volumeValue = `${wholeFmt.format(frame.totals.tradedTotal)} contracts`;
  const pocText =
    frame.pocPrice === null
      ? "no POC yet"
      : `POC ${formatDomPrice(frame.pocPrice, decimals)}`;
  // Recorded large trades keep their number; the status banner names them. Streamed trades can also
  // come with a recorded book.
  const netUnknown =
    frame.source === "live_stream" || frame.volumeSource === "streamed_tape"
      ? netVolumeUnknownReason(frame)
      : null;
  const netText =
    netUnknown === null
      ? `Net ${formatSignedContracts(frame.totals.tradedDelta)}`
      : "No net value";
  const volumeText =
    frame.totals.tradedTotal > 0
      ? `${netText} · ${pocText}`
      : frame.volumeSource === "large_trades_only"
        ? "Large trades only in fallback window"
        : "0 prints in active window";
  let volumeDetail = volumeText;
  if (netUnknown !== null) {
    volumeDetail += ` · ${noNetVolumeText(netUnknown, frame)}`;
  } else if (frame.tapeCoveredSince !== null) {
    volumeDetail += ` · Trade feed complete since ${coveredSinceText(frame.tapeCoveredSince, frame.capturedAt)}`;
  }

  return [
    {
      detail: insideDetail,
      id: "inside",
      label: "Inside market",
      value: insideValue,
    },
    { detail: lastDetail, id: "last", label: "Last print", value: lastValue },
    {
      detail: imbalanceDetail,
      id: "imbalance",
      label: "Book imbalance",
      value: imbalanceValue,
    },
    {
      detail: volumeDetail,
      id: "volume",
      label: startsAtReset(frame) ? "Since-reset volume" : "Window volume",
      value: volumeValue,
    },
  ];
};

export type LiveDomStatusInput = Readonly<{
  cadenceMs: FlowLiveDomCadenceMs;
  errorAtMs: number | null;
  errorMessage: string | null;
  frame: FlowLiveDom | null;
  pausedAtMs: number | null;
  phase: LiveDomConnectionPhase;
  retryInMs: number | null;
  symbol: FlowTapeSymbol;
}>;

/** Definite status-language banner (cause + ET timestamp + next action; never vague text). */
export const buildLiveDomStatusBanner = (
  input: LiveDomStatusInput
): LiveDomStatusBanner => {
  const contractLabel = input.frame?.contract ?? input.symbol;

  if (input.phase === "paused") {
    const stamp =
      input.pausedAtMs === null
        ? "paused by operator"
        : `paused at ${formatEtSeconds(new Date(input.pausedAtMs).toISOString())}`;
    return {
      badge: "Paused",
      detail: `${contractLabel} stream ${stamp} · select Resume live to reconnect`,
      tone: "neutral",
    };
  }

  if (input.phase === "hidden") {
    return {
      badge: "Tab hidden",
      detail: `${contractLabel} stream paused while tab is hidden · resumes automatically when visible`,
      tone: "neutral",
    };
  }

  if (input.phase === "auth_error") {
    const cause = input.errorMessage ?? "operator sign-in required";
    return {
      badge: "Sign-in required",
      detail: `${contractLabel} stream stopped: ${cause} · sign in or reload to reconnect`,
      tone: "destructive",
    };
  }

  if (input.phase === "interrupted") {
    const waitSec = Math.max(1, Math.round((input.retryInMs ?? 5000) / 1000));
    const held =
      input.frame === null
        ? ""
        : ` · holding snapshot from ${formatEtSeconds(input.frame.capturedAt)}`;
    return {
      badge: "Reconnecting",
      detail: `${contractLabel} live stream interrupted${held} · retrying in ${waitSec} s`,
      tone: "warning",
    };
  }

  if (input.phase === "error") {
    const stamp =
      input.errorAtMs === null
        ? "Stream interrupted"
        : `Stream interrupted at ${formatEtSeconds(new Date(input.errorAtMs).toISOString())}`;
    const waitSec = Math.max(1, Math.round((input.retryInMs ?? 1000) / 1000));
    const cause = input.errorMessage ?? "transport connection dropped";
    return {
      badge: "Retrying",
      detail: `${stamp}: ${cause} · retrying in ${waitSec} s`,
      tone: "destructive",
    };
  }

  if (input.frame === null) {
    return {
      badge: "Connecting",
      detail: `Connecting to ${input.symbol} live DOM stream at ${input.cadenceMs} ms cadence · waiting for first frame`,
      tone: "neutral",
    };
  }

  if (input.phase === "connecting") {
    return {
      badge: "Connecting",
      detail: `Connecting to ${contractLabel} live DOM stream · holding snapshot from ${formatEtSeconds(input.frame.capturedAt)}`,
      tone: "neutral",
    };
  }

  if (input.frame.source === "live_stream") {
    const cadenceLabel =
      input.cadenceMs < 1000
        ? `${input.cadenceMs} ms`
        : `${input.cadenceMs / 1000} s`;
    const suffix =
      input.phase === "reconnecting"
        ? " · renewing stream lease"
        : ` · ${wholeFmt.format(input.frame.depthUpdates)} book updates`;
    return {
      badge: "Live stream",
      detail: `${contractLabel} live stream · updated ${formatEtSeconds(input.frame.capturedAt)} · ${cadenceLabel} cadence${suffix}`,
      tone: "success",
    };
  }

  if (input.frame.source === "recorded_fallback") {
    const reason =
      input.frame.depthFeed.error ??
      `live depth feed state is ${input.frame.depthFeed.state}`;
    const volNote =
      input.frame.volumeSource === "large_trades_only"
        ? " · volume from recorded large trades only"
        : "";
    return {
      badge: "Recorded fallback",
      detail: `${reason} · showing snapshot from ${formatNyDateTime(input.frame.capturedAt)}${volNote} · checking live stream every 5 s`,
      tone: "warning",
    };
  }

  const emptyReason =
    input.frame.depthFeed.error ??
    `depth feed state is ${input.frame.depthFeed.state}`;
  return {
    badge: "No depth yet",
    detail: `${input.symbol} has no live or recorded L2 book (${emptyReason}) · checking again in 5 s`,
    tone: "warning",
  };
};

/** Detailed single-line readout for the currently inspected ladder row. */
export const inspectLiveDomRow = (displayRow: LiveDomDisplayRow): string => {
  const { row, priceText, bidDelta, askDelta } = displayRow;
  const tags: string[] = [];
  if (row.isBestAsk) tags.push("Best Ask");
  if (row.isBestBid) tags.push("Best Bid");
  if (row.isLastTrade) tags.push("Last Trade");
  if (row.isPoc) tags.push("POC");
  if (row.imbalance === "buy") tags.push("3x Buy Imbalance");
  if (row.imbalance === "sell") tags.push("3x Sell Imbalance");

  const header =
    tags.length > 0 ? `${priceText} (${tags.join(" · ")})` : priceText;
  const bidPart = `Bid ${wholeFmt.format(row.bidSize)} (cum ${wholeFmt.format(row.cumBidSize)}${bidDelta === 0 ? "" : `, Δ ${formatSignedContracts(bidDelta)}`})`;
  const askPart = `Ask ${wholeFmt.format(row.askSize)} (cum ${wholeFmt.format(row.cumAskSize)}${askDelta === 0 ? "" : `, Δ ${formatSignedContracts(askDelta)}`})`;
  const volPart =
    row.tradedTotal > 0
      ? `Vol ${wholeFmt.format(row.tradedTotal)} (${wholeFmt.format(row.tradedSell)} sold × ${wholeFmt.format(row.tradedBuy)} bought, net ${formatSignedContracts(row.tradedDelta)})`
      : "Vol 0 contracts";

  const base = `${header} · ${bidPart} · ${askPart} · ${volPart}`;
  return displayRow.iceberg === null
    ? base
    : `${base} · ${formatIcebergReadout(displayRow.iceberg.level)}`;
};
