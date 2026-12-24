// What: pure view-model of the failed-break markers on the NQ liquidity heatmap (flow.failedBreaks,
// flow-failed-breaks.v1): marker geometry on the heatmap plot, table rows, the status line and the
// verdict of the study.
// Research only: a marker names a price pattern. The words say what price did, never what to trade.
// Used by: apps/web/src/components/portal/flow/flow-failed-breaks-section.tsx,
// apps/web/src/components/portal/flow/flow-liquidity-heatmap-panel.tsx, flow-workspace.tsx.
// See: docs/vertex-rebuild/designs/nq-failed-break/design.md;
// docs/specs/strategies/failed-break-reversion-nq.md (results).
import type {
  FlowFailedBreakLevel,
  FlowFailedBreaks,
  FlowLiquidityHeatmap,
} from "@darkfactory/api";
import type { FlowControlFailure } from "./control-view-model.ts";
import { formatNyTime, formatPrice, formatSignedPrice } from "./format.ts";
import {
  heatmapPriceY,
  heatmapSymbolOf,
  type LiquidityHeatmapPlot,
} from "./liquidity-heatmap-view-model.ts";
import type { FlowSymbol } from "./view-model.ts";

/** What the page holds about flow.failedBreaks; null when the page symbol has no NQ future. */
export type FailedBreaksView = Readonly<{
  document: FlowFailedBreaks | null;
  failure: FlowControlFailure | null;
}>;

/** The study covers NQ only, so only the pages of NQ and QQQ ask for the markers. */
export const hasFailedBreaks = (symbol: FlowSymbol): boolean =>
  heatmapSymbolOf(symbol) === "NQ";

const LEVEL_WORDS: Readonly<Record<FlowFailedBreakLevel, string>> =
  Object.freeze({
    ONH: "Overnight high",
    ONL: "Overnight low",
    PDH: "Previous day high",
    PDL: "Previous day low",
    SH: "Session high",
    SL: "Session low",
  });

export const FAILED_BREAK_HEADERS = Object.freeze([
  "Time",
  "Pattern",
  "Level",
  "Level price",
  "Sweep extreme",
  "Close",
]);

type Signal = FlowFailedBreaks["signals"][number];

const patternWords = (signal: Signal): string =>
  signal.side === "long" ? "Back above low" : "Back below high";

const levelWords = (signal: Signal): string =>
  signal.levels.map((level) => LEVEL_WORDS[level]).join(" + ");

export type FailedBreakRow = Readonly<{
  close: string;
  extreme: string;
  key: string;
  level: string;
  levelPrice: string;
  pattern: string;
  provisional: boolean;
  time: string;
  up: boolean;
}>;

/** Every failed break of the session, newest first. */
export const failedBreakRows = (
  document: FlowFailedBreaks
): readonly FailedBreakRow[] =>
  document.signals
    .map((signal) => ({
      close: formatPrice(signal.close),
      extreme: formatPrice(signal.extreme),
      key: signal.t,
      level: levelWords(signal),
      levelPrice: formatPrice(signal.level),
      pattern: patternWords(signal),
      provisional: signal.provisional,
      time: formatNyTime(signal.t),
      up: signal.side === "long",
    }))
    .reverse();

export type FailedBreakMark = Readonly<{
  key: string;
  label: string;
  /** The swept level from the extreme to the confirmation; null when the level is off the chart. */
  line: Readonly<{ x1: number; x2: number; y: number }> | null;
  /** SVG points of an up or down triangle at the confirmation close. */
  points: string;
  provisional: boolean;
  up: boolean;
}>;

const MARK_HALF_WIDTH = 8;
const MARK_HEIGHT = 13;

const round = (value: number): number => Math.round(value * 100) / 100;

/** Markers inside the drawn time window and price range of the heatmap. */
export const failedBreakMarks = (
  heatmap: FlowLiquidityHeatmap,
  plot: Pick<LiquidityHeatmapPlot, "chartWidth" | "chartX">,
  document: FlowFailedBreaks | null
): readonly FailedBreakMark[] => {
  if (document === null || heatmap.symbol !== document.symbol) return [];
  const start = Date.parse(heatmap.axisStart);
  const span = Date.parse(heatmap.axisEnd) - start;
  const xOf = (iso: string): number =>
    plot.chartX + ((Date.parse(iso) - start) / span) * plot.chartWidth;
  const right = plot.chartX + plot.chartWidth;
  return document.signals.flatMap((signal): FailedBreakMark[] => {
    const x = xOf(signal.t);
    const y = heatmapPriceY(heatmap, signal.close);
    if (y === null || !(x >= plot.chartX && x <= right)) return [];
    const up = signal.side === "long";
    const tip = up ? -MARK_HEIGHT : MARK_HEIGHT;
    const levelY = heatmapPriceY(heatmap, signal.level);
    return [
      {
        key: signal.t,
        label: `${patternWords(signal)}: ${levelWords(signal)} ${formatPrice(signal.level)}, extreme ${formatPrice(signal.extreme)}, closed ${formatPrice(signal.close)} at ${formatNyTime(signal.t)}${signal.provisional ? " (provisional)" : ""}`,
        line:
          levelY === null
            ? null
            : {
                x1: round(Math.max(plot.chartX, xOf(signal.extremeAt))),
                x2: round(x),
                y: levelY,
              },
        points: [
          [x, y + tip],
          [x + MARK_HALF_WIDTH, y],
          [x - MARK_HALF_WIDTH, y],
        ]
          .map((point) => point.map(round).join(","))
          .join(" "),
        provisional: signal.provisional,
        up,
      },
    ];
  });
};

const LEVEL_NOTES: Readonly<
  Record<FlowFailedBreaks["levelNotes"][number], string>
> = Object.freeze({
  contract_roll:
    "The futures contract changed, so levels of the old contract are not used.",
  contract_not_stored:
    "The contract name of some minutes is not stored, so those levels are not used.",
  night_incomplete:
    "The night has missing minutes, so the overnight high and low are not used.",
  prior_incomplete:
    "The previous day has missing minutes, so its high and low are not used.",
});

/** As in the rule: a session with at most this many missing minutes counts as complete. */
const MAX_MISSING_MINUTES = 10;

const sessionStatus = (document: FlowFailedBreaks): string => {
  if (document.state === "empty") return "No NQ minutes are stored yet.";
  if (document.state === "not_a_full_session")
    return `${document.session} is a holiday or a half-day. The study skips those days, so the rule does not run.`;
  if (document.asOf === null)
    return `Session ${document.session}: no NQ minutes are stored.`;
  const { expected, recorded } = document.minutes;
  const count = document.signals.length;
  const found = count === 1 ? "1 failed break" : `${count} failed breaks`;
  const parts = [
    `Session ${document.session}: ${found} up to ${formatNyTime(document.asOf)}.`,
  ];
  if (recorded + MAX_MISSING_MINUTES < expected)
    parts.push(
      `Data is incomplete: ${recorded} of ${expected} regular minutes stored.`
    );
  parts.push(...document.levelNotes.map((note) => LEVEL_NOTES[note]));
  if (document.signals.some((signal) => signal.provisional))
    parts.push(
      "Provisional rows follow a missing or partly recorded minute. They can be wrong, and they can change if that minute is filled later."
    );
  return parts.join(" ");
};

/** Which session the table shows, how complete it is, what is missing, and a later session without data. */
export const failedBreakStatusLine = (document: FlowFailedBreaks): string => {
  const status = sessionStatus(document);
  return document.laterSession
    ? `${status} No regular minutes are stored for the later session ${document.laterSession}.`
    : status;
};

/**
 * The finished study of exactly these rules, primary rule after costs, in NQ points per trade.
 * failed-break-view-model.test.ts compares the numbers with the results table of the spec.
 */
export const FAILED_BREAK_VERDICT = Object.freeze({
  grade: "NO EDGE",
  periods: [
    {
      from: "2024-12-20",
      high: 2.67,
      low: -11.81,
      mean: -4.72,
      to: "2025-12-31",
      trades: 591,
    },
    {
      from: "2026-01-02",
      high: 0.55,
      low: -18.43,
      mean: -9.18,
      to: "2026-12-22",
      trades: 534,
    },
  ],
  rulesVersion: "flow-failed-break-rules.v1",
});

const periodText = (
  period: (typeof FAILED_BREAK_VERDICT)["periods"][number]
): string =>
  `${formatSignedPrice(period.mean)} points per trade over ${period.trades} trades (${period.from} to ${period.to}, 95% interval ${formatSignedPrice(period.low)} to ${formatSignedPrice(period.high)})`;

/** The tested result, shown with or without a loaded document. */
export const failedBreakVerdictLine = (
  document: Readonly<{ rulesVersion: string }> | null
): string =>
  document !== null &&
  document.rulesVersion !== FAILED_BREAK_VERDICT.rulesVersion
    ? "No study result: the study tested another version of these rules. A marker is a price pattern, not a trade signal."
    : `Study result: ${FAILED_BREAK_VERDICT.grade}. Fading these breaks on NQ gave ${FAILED_BREAK_VERDICT.periods.map(periodText).join(" and ")}, after costs. The study held one position at a time; this page marks every pattern. A marker is not a trade signal.`;
