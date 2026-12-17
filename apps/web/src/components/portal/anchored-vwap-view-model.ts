import type { OpenbbShortsOutput } from "@darkfactory/api";

import type {
  AnchoredVwapAnchor,
  AnchoredVwapSummary,
} from "../../features/charts/anchored-vwap.ts";

// Pure view-model formatting for the Anchored VWAP + FINRA short-interest readout strip on /charts.
// Research and display context only; never a trading input.

export type AnchoredVwapMode = AnchoredVwapAnchor["kind"];

export type FinraShortsLoadState =
  | Readonly<{ type: "non-equity" }>
  | Readonly<{ type: "loading" }>
  | Readonly<{ message: string; type: "error" }>
  | Readonly<{ data: OpenbbShortsOutput; type: "ready" }>;

export type AnchoredVwapTone = "neutral" | "success" | "warning" | "info";

export type AnchoredVwapView = Readonly<{
  anchorLabel: string;
  avwapText: string;
  badgeText: string;
  badgeTone: AnchoredVwapTone;
  distanceText: string;
  finraDisclosure: string | null;
  finraText: string;
  overlayNote: string | null;
  partialYearNote: string | null;
}>;

export const ANCHOR_MODE_OPTIONS: readonly Readonly<{
  label: string;
  value: AnchoredVwapMode;
}>[] = Object.freeze([
  { label: "YTD", value: "ytd" },
  { label: "Swing Low", value: "swingLow" },
  { label: "Swing High", value: "swingHigh" },
  { label: "Custom Date", value: "custom" },
]);

export const FINRA_DISCLOSURE =
  "FINRA reports bi-monthly short-interest shares (not live short % of float). Research context only.";

const MODE_LABELS: Readonly<Record<AnchoredVwapMode, string>> = {
  custom: "Custom",
  swingHigh: "Swing High",
  swingLow: "Swing Low",
  ytd: "YTD",
};

const formatShares = (shares: number): string => {
  if (shares >= 1_000_000) return `${(shares / 1_000_000).toFixed(2)}M`;
  if (shares >= 1000) return `${(shares / 1000).toFixed(1)}K`;
  return shares.toLocaleString("en-US");
};

const formatFinraShorts = (
  symbol: string,
  shortsState: FinraShortsLoadState
): Readonly<{ disclosure: string | null; text: string }> => {
  if (shortsState.type === "non-equity") {
    return {
      disclosure: null,
      text: "FINRA short interest: not applicable (non-equity)",
    };
  }
  if (shortsState.type === "loading") {
    return { disclosure: null, text: "Loading FINRA short interest…" };
  }
  if (shortsState.type === "error") {
    return {
      disclosure: null,
      text: `FINRA short interest failed to load (${shortsState.message})`,
    };
  }
  const latest = shortsState.data.shortInterest.at(-1);
  if (latest === undefined) {
    return {
      disclosure: null,
      text: `No FINRA short-interest record stored for ${symbol}`,
    };
  }
  const dtc =
    latest.daysToCover === null
      ? "DTC not reported"
      : `${latest.daysToCover.toFixed(2)}d DTC`;
  return {
    disclosure: FINRA_DISCLOSURE,
    text: `FINRA short interest: ${formatShares(latest.shortInterest)} shs (${dtc}) · ${latest.settlementDate}`,
  };
};

export const buildAnchoredVwapView = (input: {
  readonly mode: AnchoredVwapMode;
  readonly priceDigits: number;
  readonly shortsState: FinraShortsLoadState;
  readonly summary: AnchoredVwapSummary;
  readonly symbol: string;
}): AnchoredVwapView => {
  const { mode, priceDigits, shortsState, summary, symbol } = input;
  const finra = formatFinraShorts(symbol, shortsState);
  const modeLabel = MODE_LABELS[mode];
  const anchorLabel =
    summary.anchorDate === null
      ? modeLabel
      : `${modeLabel} (${summary.anchorDate})`;
  const overlayNote =
    mode === "ytd"
      ? null
      : "Candle overlay plots YTD AVWAP; readout shows the selected anchor.";
  const partialYearNote = summary.partialYear
    ? "Loaded history starts mid-year (partial YTD window)."
    : null;

  if (summary.status === "no_bars") {
    return {
      anchorLabel,
      avwapText: "Not computed",
      badgeText: "No bars loaded",
      badgeTone: "neutral",
      distanceText: "Not computed",
      finraDisclosure: finra.disclosure,
      finraText: finra.text,
      overlayNote,
      partialYearNote,
    };
  }
  if (summary.status === "anchor_not_in_range") {
    return {
      anchorLabel,
      avwapText: "Not computed",
      badgeText: "Anchor outside loaded bars",
      badgeTone: "warning",
      distanceText: "Not computed",
      finraDisclosure: finra.disclosure,
      finraText: finra.text,
      overlayNote,
      partialYearNote,
    };
  }
  if (summary.status === "no_volume" || summary.avwap === null) {
    return {
      anchorLabel,
      avwapText: "Not computed",
      badgeText: "No positive volume from anchor",
      badgeTone: "neutral",
      distanceText: "Not computed",
      finraDisclosure: finra.disclosure,
      finraText: finra.text,
      overlayNote,
      partialYearNote,
    };
  }

  const avwapText = `$${summary.avwap.toFixed(priceDigits)}`;
  const distanceText =
    summary.distancePct === null
      ? "Not computed"
      : `${summary.distancePct >= 0 ? "+" : ""}${summary.distancePct.toFixed(2)}%`;

  let badgeText = "At AVWAP";
  let badgeTone: AnchoredVwapTone = "neutral";
  if (summary.reclaimed) {
    badgeText = "Reclaimed AVWAP";
    badgeTone = "success";
  } else if (summary.position === "above") {
    badgeText = "Above AVWAP";
    badgeTone = "info";
  } else if (summary.position === "below") {
    badgeText = "Below AVWAP";
    badgeTone = "warning";
  }

  return {
    anchorLabel,
    avwapText,
    badgeText,
    badgeTone,
    distanceText,
    finraDisclosure: finra.disclosure,
    finraText: finra.text,
    overlayNote,
    partialYearNote,
  };
};
