// What: the pure view-model of the sector breadth heat calendar: colour band of a value, cell text,
// month spans over the session columns, the rows of one selected session, the freshness badge and
// the footer. Colours are theme tokens mixed at 45% or less, as in the options heatmap, so the
// printed number keeps its contrast in light, dark and every palette.
// Used by: apps/web/src/components/portal/sector-breadth-calendar.tsx. Research only: no order path.
import {
  type SectorBreadthCalendar,
  type SectorBreadthCell,
  sectorBreadthMinEligible,
} from "@darkfactory/api";

export const SECTOR_BREADTH_BANDS = [
  {
    label: "0 to 19%",
    maxExclusive: 20,
    min: 0,
    mix: 45,
    token: "--color-destructive",
  },
  {
    label: "20 to 39%",
    maxExclusive: 40,
    min: 20,
    mix: 40,
    token: "--color-warning",
  },
  {
    label: "40 to 59%",
    maxExclusive: 60,
    min: 40,
    mix: 18,
    token: "--color-muted-foreground",
  },
  {
    label: "60 to 79%",
    maxExclusive: 80,
    min: 60,
    mix: 28,
    token: "--color-success",
  },
  {
    label: "80 to 100%",
    maxExclusive: 101,
    min: 80,
    mix: 45,
    token: "--color-success",
  },
] as const;

export type SectorBreadthBand = (typeof SECTOR_BREADTH_BANDS)[number];

/** The band of a whole percent 0 to 100. */
export const bandOf = (value: number): SectorBreadthBand =>
  SECTOR_BREADTH_BANDS.find((band) => value < band.maxExclusive) ??
  SECTOR_BREADTH_BANDS[4];

/** The CSS background of a band. */
export const bandFill = (band: SectorBreadthBand): string =>
  `color-mix(in oklab, var(${band.token}) ${band.mix}%, transparent)`;

/** Full text of a cell: the aria-label and the title. */
export const cellText = (
  sectorName: string,
  cell: SectorBreadthCell
): string => {
  const head = `${sectorName}, ${cell.session}`;
  if (cell.status === "ok")
    return `${head}: ${cell.value}% above the 20-day average (${cell.above} of ${cell.eligible} eligible, ${cell.members} members)`;
  if (cell.status === "low-coverage")
    return `${head}: not enough prices, ${cell.eligible} of ${cell.members} members (needs ${sectorBreadthMinEligible(cell.members)})`;
  return `${head}: no stored prices`;
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** One label per run of sessions in the same month, oldest first ("Nov 2026" when the year changes). */
export const monthSpans = (
  sessions: readonly string[]
): { key: string; label: string; span: number }[] => {
  const out: { key: string; label: string; span: number }[] = [];
  for (const session of sessions) {
    const key = session.slice(0, 7);
    const last = out.at(-1);
    if (last?.key === key) {
      last.span += 1;
      continue;
    }
    const month = MONTHS[Number(session.slice(5, 7)) - 1];
    const label =
      out.length === 0 || session.slice(5, 7) === "01"
        ? `${month} ${session.slice(0, 4)}`
        : `${month}`;
    out.push({ key, label, span: 1 });
  }
  return out;
};

export type SessionRow = Readonly<{
  symbol: string;
  name: string;
  /** "64%" or "Not enough prices" or "No stored prices". */
  value: string;
  /** "49 of 76 above, 76 members" (above, eligible, members). */
  counts: string;
}>;

/** One row per sector for one session, in the calendar's sector order. */
export const sessionRows = (
  calendar: SectorBreadthCalendar,
  session: string
): SessionRow[] => {
  const index = calendar.sessions.indexOf(session);
  return calendar.sectors.map((sector) => {
    const cell = sector.cells[index] as SectorBreadthCell;
    return {
      counts: `${cell.above} of ${cell.eligible} above, ${cell.members} members`,
      name: sector.name,
      symbol: sector.symbol,
      value:
        cell.status === "ok"
          ? `${cell.value}%`
          : cell.status === "low-coverage"
            ? "Not enough prices"
            : "No stored prices",
    };
  });
};

export type FreshnessBadge = Readonly<{
  label: string;
  tone: "success" | "neutral" | "warning";
}>;

export const freshnessBadge = (
  calendar: SectorBreadthCalendar
): FreshnessBadge => {
  if (calendar.freshness === "current")
    return { label: "Current", tone: "success" };
  if (calendar.freshness === "pending")
    return {
      label: `Pending: ${calendar.expectedSession} is stored by 19:30 ET`,
      tone: "neutral",
    };
  return {
    label: `Stale: expected ${calendar.expectedSession}`,
    tone: "warning",
  };
};

/** "Data through 2026-11-27" or the reason no session is complete yet. */
export const dataDateText = (calendar: SectorBreadthCalendar): string =>
  calendar.asOf === null
    ? "No session in the window has prices for every sector yet"
    : `Data through ${calendar.asOf}`;

const NEW_YORK_DAY = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

/** YYYY-MM-DD in New York of an ISO time, like every session date on the card. */
const newYorkDay = (iso: string): string => NEW_YORK_DAY.format(new Date(iso));

const NEW_YORK_TIME = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  timeZone: "America/New_York",
});

export const lastRunText = (calendar: SectorBreadthCalendar): string => {
  if (calendar.lastRun === null) return "No collection run recorded yet";
  const { at, status, summary } = calendar.lastRun;
  return `Last run ${newYorkDay(at)} ${NEW_YORK_TIME.format(new Date(at))} ET: ${status}. ${summary}`;
};

export const footerText = (calendar: SectorBreadthCalendar): string => {
  const { membership } = calendar;
  const check =
    membership.lastAttempt.status === "accepted"
      ? ""
      : ` Last check ${newYorkDay(membership.lastAttempt.at)}: ${membership.lastAttempt.status}${membership.lastAttempt.reason === null ? "" : ` (${membership.lastAttempt.reason})`}.`;
  const backfill =
    calendar.sessions[0] !== undefined &&
    calendar.sessions[0] < calendar.launchSession
      ? ` Sessions before ${calendar.launchSession} use the member list of ${calendar.launchSession}.`
      : "";
  return `Prices: Yahoo daily adjusted closes (raw closes when Yahoo sends none). Members: Wikipedia S&P 500 list, revision ${membership.revisionId}, accepted ${newYorkDay(membership.acceptedAt)} (${membership.memberCount} members).${check}${backfill} Research only.`;
};
