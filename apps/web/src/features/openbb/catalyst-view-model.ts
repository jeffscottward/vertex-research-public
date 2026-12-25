import {
  OPENBB_CATALYST_MAX_LIMIT,
  type OpenbbFomcDiffOutput,
  type OpenbbIpoLockupCalendarOutput,
  type OpenbbSecForensicDiffOutput,
  type OpenbbShortSqueezeDilutionOutput,
} from "@darkfactory/api";

import type { CatalystKind } from "./gateway.ts";
import { formatCompact, nyDateTime, type OpenbbRuns } from "./view-model.ts";

// Pure view models of the Fed and SEC catalyst panels (/markets and the /stock/[symbol] filings
// tab): docs/vertex-rebuild/designs/edgar-fed-catalysts-ui/plan.md. Research input only.

/** Days of coming lockup expiries that /markets lists. */
export const LOCKUP_AHEAD_DAYS = 90;
/** Days of filed share offerings that /markets lists. */
export const OFFERING_BACK_DAYS = 30;
/** Days of past lockups and offerings that a stock page lists (the collector reads 365 days). */
export const SYMBOL_EVENT_BACK_DAYS = 365;

/** Every kind that puts new or restricted shares on sale, except the IPO lockup itself. */
export const OFFERING_KINDS = [
  "shelf_registration",
  "atm_offering",
  "secondary_offering",
  "resale_registration",
] as const satisfies readonly CatalystKind[];

const COMPACT_USD = new Intl.NumberFormat("en-US", {
  currency: "USD",
  maximumFractionDigits: 1,
  notation: "compact",
  style: "currency",
});

type StatementDiff = NonNullable<OpenbbFomcDiffOutput["statementDiff"]>;
type DotPlotShift = NonNullable<OpenbbFomcDiffOutput["dotPlotShift"]>;
type DotShift = DotPlotShift["shifts"][number];
export type CalendarItem = OpenbbIpoLockupCalendarOutput["items"][number];
type ForensicSection = OpenbbSecForensicDiffOutput["sectionDiffs"][number];
type Band = OpenbbShortSqueezeDilutionOutput["squeezeBand"];

const signed = (value: number): string =>
  `${value > 0 ? "+" : ""}${value.toLocaleString("en-US")}`;
const plural = (count: number, noun: string): string =>
  `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;

/**
 * When the job last stored rows, or null without a stored run. It dates the job, not each row of
 * the panel: one run covers many symbols and can miss some. A run that stored nothing (a failed
 * or blocked one, or a partial one whose reads all failed) is not a collection, so any rows of the
 * panel are older than it.
 */
export const lastRunText = (
  runs: OpenbbRuns,
  job: string,
  hasRows: boolean
): string | null => {
  const run = runs.find((candidate) => candidate.job === job);
  if (run === undefined) return null;
  const at = nyDateTime(run.finishedAt);
  if (run.rowsWritten > 0)
    return run.status === "ok"
      ? `The collector job last stored rows ${at}.`
      : `The collector job last stored rows ${at}, with warnings.`;
  return `The collector run of ${at} stored no rows.${hasRows ? " These rows are from an earlier run." : ""}`;
};

// ── FOMC statement and projections ──────────────────────────────────────────

const rangeText = (range: Readonly<{ high: number; low: number }>): string =>
  `${range.low.toFixed(2)}% to ${range.high.toFixed(2)}%`;

/** The target range of the newest statement and its change from the one before. */
export const targetRateText = (diff: StatementDiff): string => {
  const { targetRateChangeBps, targetRateCurrent, targetRatePrevious } = diff;
  if (targetRateCurrent === null) return "No range found in this statement";
  const current = rangeText(targetRateCurrent);
  if (targetRatePrevious === null || targetRateChangeBps === null)
    return diff.previousMeetingDate === null
      ? current
      : `${current} (no range found in the earlier statement)`;
  return targetRateChangeBps === 0
    ? `${current} (no change)`
    : `${current} (${signed(targetRateChangeBps)} bps from ${rangeText(targetRatePrevious)})`;
};

const TONE_LABELS = {
  dovish: "More dovish",
  hawkish: "More hawkish",
  neutral: "No net shift",
} as const;

/** The tone shift with the term counts behind it: it is a word count, not a reading of the text. */
export const toneText = (diff: StatementDiff): string =>
  diff.toneShift === null
    ? "No earlier statement to compare"
    : `${TONE_LABELS[diff.toneShift]} by term count (hawkish ${signed(diff.hawkishHitsDelta)}, dovish ${signed(diff.dovishHitsDelta)})`;

export const wordCountText = (
  current: number,
  delta: number | null,
  growthPct: number | null = null
): string => {
  const count = plural(current, "word");
  if (delta === null) return count;
  if (delta === 0) return `${count} (no change)`;
  return `${count} (${signed(delta)}${growthPct === null ? "" : `, ${signed(growthPct)}%`})`;
};

const DOT_VARIABLES: readonly (readonly [DotShift["variable"], string])[] = [
  ["fed_funds_rate", "Fed funds rate"],
  ["real_gdp", "Real GDP growth"],
  ["unemployment_rate", "Unemployment rate"],
  ["pce_inflation", "PCE inflation"],
  ["core_pce_inflation", "Core PCE inflation"],
];

export type DotRow = Readonly<{
  cells: ReadonlyMap<string, DotShift>;
  label: string;
  variable: DotShift["variable"];
}>;

/** The projection medians as a table: one row per variable, one column per year, longer run last. */
export const dotTable = (
  shifts: readonly DotShift[]
): Readonly<{ horizons: string[]; rows: DotRow[] }> => ({
  // "longer_run" sorts after every year.
  horizons: [...new Set(shifts.map((shift) => shift.horizon))].sort(),
  rows: DOT_VARIABLES.flatMap(([variable, label]) => {
    const own = shifts.filter((shift) => shift.variable === variable);
    return own.length === 0
      ? []
      : [
          {
            cells: new Map(own.map((shift) => [shift.horizon, shift])),
            label,
            variable,
          },
        ];
  }),
});

export const horizonLabel = (horizon: string): string =>
  horizon === "longer_run" ? "Longer run" : horizon;

/** One median with its change, or the reason there is no change to show. */
export const dotCellText = (
  shift: DotShift | undefined,
  hasPrevious: boolean
): string => {
  if (shift === undefined) return "Not projected";
  const median = `${shift.currentMedian.toFixed(2)}%`;
  if (!hasPrevious) return median;
  if (shift.deltaBps === null) return `${median} (new)`;
  return shift.deltaBps === 0
    ? `${median} (no change)`
    : `${median} (${signed(shift.deltaBps)} bps)`;
};

const STANCE_LABELS: Readonly<
  Record<Exclude<DotPlotShift["stance"], "insufficient_data">, string>
> = {
  dovish_shift: "dovish shift",
  hawkish_shift: "hawkish shift",
  unchanged: "less than 5 bps, no shift",
};

/** The mean change of the fed funds medians against the projections before. */
export const stanceText = (shift: DotPlotShift): string =>
  shift.stance === "insufficient_data" || shift.avgFedFundsShiftBps === null
    ? "No earlier fed funds medians to compare."
    : `Fed funds medians moved ${signed(shift.avgFedFundsShiftBps)} bps on average against ${shift.previousMeetingDate}: ${STANCE_LABELS[shift.stance]}.`;

// ── Lockup and offering calendar ────────────────────────────────────────────

export const KIND_LABELS: Readonly<Record<CatalystKind, string>> = {
  atm_offering: "At-the-market offering",
  ipo_lockup_expiry: "IPO lockup expiry",
  resale_registration: "Resale by holders",
  // The collector uses this kind for every offering that is not only debt, at the market or a resale.
  secondary_offering: "Equity or convertible offering",
  shelf_registration: "Shelf registration",
};

/** The event day and its distance from today; a filing that gives no date says so, also when a later filing of the company gives one. */
export const eventDayText = (
  item: Pick<CalendarItem, "daysUntilEvent" | "eventDate">
): string => {
  const { daysUntilEvent, eventDate } = item;
  if (eventDate === null || daysUntilEvent === null)
    return "No date in this filing";
  if (daysUntilEvent === 0) return `${eventDate} (today)`;
  return daysUntilEvent > 0
    ? `${eventDate} (in ${plural(daysUntilEvent, "day")})`
    : `${eventDate} (${plural(-daysUntilEvent, "day")} ago)`;
};

/**
 * The lockup length and where it comes from. The collector stores null when it finds no window, so
 * the text says "found", not "stated". It dates every priced IPO (424B4) except a SPAC, whose
 * lockup runs from the business combination.
 */
export const lockupText = (
  item: Pick<
    CalendarItem,
    "catalystKind" | "formType" | "lockupBasis" | "lockupDays"
  >
): string => {
  if (item.catalystKind !== "ipo_lockup_expiry") return "Not an IPO lockup";
  if (item.lockupDays === null)
    return item.formType === "424B4"
      ? "Runs from the business combination"
      : "No window found in this pre-pricing filing";
  return item.lockupBasis === "assumed_180d"
    ? `${item.lockupDays} days, assumed (none found)`
    : `${item.lockupDays} days, from the prospectus`;
};

/** The size on the cover. The count is of what is sold, and the API does not say which kind. */
export const offeringText = (
  item: Pick<CalendarItem, "offeringAmountUsd" | "sharesOffered">
): string => {
  const parts = [
    item.offeringAmountUsd === null
      ? null
      : COMPACT_USD.format(item.offeringAmountUsd),
    item.sharesOffered === null
      ? null
      : `${formatCompact(item.sharesOffered)} shares, ADSs or units`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "Size not found" : parts.join(", ");
};

/** Newest first by event day; an event without a date sorts by its filing day. */
export const newestEventsFirst = (
  items: readonly CalendarItem[]
): CalendarItem[] =>
  [...items].sort(
    (a, b) =>
      (b.eventDate ?? b.filedOn).localeCompare(a.eventDate ?? a.filedOn) ||
      a.accessionNumber.localeCompare(b.accessionNumber)
  );

/** The server caps the calendar, oldest first: at the cap the newest rows can be missing. */
export const calendarCapNotice = (rowCount: number): string | null =>
  rowCount < OPENBB_CATALYST_MAX_LIMIT
    ? null
    : `Only the first ${OPENBB_CATALYST_MAX_LIMIT} rows by date are listed; later ones are left out.`;

// ── 10-K / 10-Q red flags ───────────────────────────────────────────────────

export const SECTION_LABELS: Readonly<
  Record<ForensicSection["sectionKey"], string>
> = {
  auditor_controls: "Auditor and controls",
  mda: "MD&A",
  risk_factors: "Risk factors",
};

/**
 * A flag detail of the API with its section keys written as section names. The XBRL flags are the
 * same for the 10-K and the 10-Q, so they name their source.
 */
export const flagText = (
  flag: Pick<OpenbbSecForensicDiffOutput["redFlags"][number], "code" | "detail">
): string => {
  const detail = flag.detail.replace(
    /\b(?:auditor_controls|mda|risk_factors)\b/gu,
    (key) => SECTION_LABELS[key as ForensicSection["sectionKey"]]
  );
  return flag.code.startsWith("xbrl:")
    ? `${detail} From the accounting checks (XBRL), not from the text of this filing.`
    : detail;
};

export type Tone = "destructive" | "info" | "neutral" | "warning";

export const FLAG_BADGES: Readonly<
  Record<
    OpenbbSecForensicDiffOutput["redFlags"][number]["severity"],
    readonly [label: string, tone: Tone]
  >
> = {
  high: ["High", "destructive"],
  info: ["Info", "info"],
  warning: ["Warning", "warning"],
};

/** Badge of a 0-100 band. A low band is neutral, not green: no flag found is no proof of safety. */
const BAND_BADGES: Readonly<Record<Band, readonly [string, Tone]>> = {
  elevated: ["Elevated", "warning"],
  high: ["High", "destructive"],
  insufficient_data: ["Not scored", "neutral"],
  low: ["Low", "neutral"],
  moderate: ["Moderate", "info"],
};

export type ScoreView = Readonly<{ text: string; tone: Tone }>;

/** A 0-100 score with its band; without enough data there is no number to show. */
export const scoreView = (score: number | null, band: Band): ScoreView => {
  const [label, tone] = BAND_BADGES[band];
  return {
    text:
      score === null || band === "insufficient_data"
        ? label
        : `${label}, ${score} of 100`,
    tone,
  };
};

/** Sections that the collector could not read, or null when it read all of them. */
export const missingSectionsText = (
  missing: OpenbbSecForensicDiffOutput["missingSections"]
): string | null =>
  missing.length === 0
    ? null
    : `Not read in this filing: ${missing.map((key) => SECTION_LABELS[key]).join(", ")}. A flag there would not show.`;

/** False when only fragments differ, for example a page number: the API compares full sentences. */
export const hasSentenceChanges = (
  section: Pick<ForensicSection, "addedCount" | "removedCount">
): boolean => section.addedCount + section.removedCount > 0;

/** Added and removed sentences of a section, or why there is no comparison. */
export const sentenceChangeText = (section: ForensicSection): string => {
  if (section.previousWordCount === null)
    return "No earlier section to compare";
  if (!section.contentChanged) return "Same text";
  return hasSentenceChanges(section)
    ? `${section.addedCount} added, ${section.removedCount} removed`
    : "No full sentence added or removed";
};

const NOT_COMPUTABLE = "Not computable from the stored filings";
const usdText = (value: number | null): string =>
  value === null ? NOT_COMPUTABLE : COMPACT_USD.format(value);

/** The accounting checks from the XBRL fundamentals, as label and value pairs. */
export const accountingRows = (
  checks: OpenbbSecForensicDiffOutput["quantitativeChecks"]
): readonly (readonly [label: string, value: string])[] => [
  ["Net income", usdText(checks.netIncome)],
  ["Operating cash flow", usdText(checks.operatingCashFlow)],
  [
    "Accruals / total assets",
    checks.accrualsRatio === null
      ? NOT_COMPUTABLE
      : `${(checks.accrualsRatio * 100).toFixed(2)}% (${checks.accrualsFlag ? "flagged" : "not flagged"}, limit 5%)`,
  ],
  [
    "Cash / long-term debt",
    checks.cashToDebtRatio === null
      ? NOT_COMPUTABLE
      : checks.cashToDebtRatio.toFixed(2),
  ],
  [
    "Share count, 1 year",
    checks.shareDilutionYoYPct === null
      ? NOT_COMPUTABLE
      : `${signed(checks.shareDilutionYoYPct)}%`,
  ],
];

// ── Short squeeze and dilution ──────────────────────────────────────────────

/** The API calls a score below 45 low here, which includes the "Moderate" band. */
export const QUADRANT_LABELS: Readonly<
  Record<OpenbbShortSqueezeDilutionOutput["quadrant"], string>
> = {
  dilution_overhang: "Dilution overhang",
  insufficient_data: "Too few signals to classify",
  quiet: "Neither squeeze nor dilution is elevated",
  squeeze_capped_by_dilution: "Squeeze pressure, capped by dilution",
  squeeze_with_low_dilution: "Squeeze pressure, dilution not elevated",
};

const FACTOR_LABELS: Readonly<Record<string, string>> = {
  "finra:days_to_cover": "Days to cover",
  "finra:short_volume_ratio": "Short volume ratio",
  "finra:si_pct_shares": "Short interest",
  "sec:cash_runway": "Cash runway",
  "sec:ftd_pressure": "Fails to deliver",
  "sec:share_count_growth": "Share count growth",
  "sec:shelf_atm_overhang": "Shelf and ATM filings",
  "sec:upcoming_lockup": "Coming lockup expiry",
};
/** A factor that this page has no name for keeps its API code. */
export const factorLabel = (code: string): string =>
  FACTOR_LABELS[code] ?? code;

const SIGNAL_LABELS: Readonly<Record<string, string>> = {
  finra_days_to_cover: "days to cover",
  finra_regsho_short_volume: "daily short volume",
  finra_si_pct_shares: "short interest as % of shares",
  sec_equity_catalysts: "offering filings",
  sec_ftd: "fails to deliver",
  sec_xbrl_cash_runway: "cash runway",
  sec_xbrl_share_growth: "share count growth",
};

/** How many signals have data, also when that is too few for a score, and the names of the others: no data, or none found. */
export const signalsText = (
  output: Pick<
    OpenbbShortSqueezeDilutionOutput,
    "availableSignals" | "missingSignals"
  >
): string => {
  const { availableSignals, missingSignals } = output;
  const total = availableSignals.length + missingSignals.length;
  const count = `${availableSignals.length} of ${total} signals have data`;
  return missingSignals.length === 0
    ? `${count}.`
    : `${count}. Not used: ${missingSignals.map((signal) => SIGNAL_LABELS[signal] ?? signal).join(", ")}.`;
};
