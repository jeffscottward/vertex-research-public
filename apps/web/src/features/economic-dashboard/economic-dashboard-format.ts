import type {
  EconomicDashboardTone,
  EconomicDashboardVerdict,
} from "@darkfactory/api";
import type { StatusBadgeProps } from "@darkfactory/ui";

type BadgeStatus = StatusBadgeProps["status"];

const MONTH_ABBR = [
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

const UTC_WEEKDAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
});

const TONE_TO_BADGE: Readonly<Record<EconomicDashboardTone, BadgeStatus>> = {
  negative: "destructive",
  neutral: "neutral",
  positive: "success",
};

const TONE_TO_TEXT: Readonly<Record<EconomicDashboardTone, string>> = {
  negative: "text-red-600 dark:text-red-400",
  neutral: "text-muted-foreground",
  positive: "text-emerald-600 dark:text-emerald-400",
};

const VERDICT_TO_BADGE: Readonly<
  Record<EconomicDashboardVerdict, BadgeStatus>
> = {
  Aligned: "success",
  Divergent: "warning",
  "Insufficient data": "neutral",
};

export const toneToBadgeStatus = (tone: EconomicDashboardTone): BadgeStatus =>
  TONE_TO_BADGE[tone];

export const toneTextClass = (tone: EconomicDashboardTone): string =>
  TONE_TO_TEXT[tone];

export const verdictToBadgeStatus = (
  verdict: EconomicDashboardVerdict
): BadgeStatus => VERDICT_TO_BADGE[verdict];

export const formatSignedInt = (value: number | null): string => {
  if (value === null) return "Not enough data";
  if (value > 0) return `+${value}`;
  return String(value);
};

export const formatSignedPct = (value: number | null): string => {
  if (value === null) return "Not enough data";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
};

export const formatOrdinal = (value: number | null): string => {
  if (value === null) return "Not enough data";
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
  const mod10 = value % 10;
  if (mod10 === 1) return `${value}st`;
  if (mod10 === 2) return `${value}nd`;
  if (mod10 === 3) return `${value}rd`;
  return `${value}th`;
};

export const formatMonthLabel = (ym: string | null): string => {
  if (ym === null) return "No monthly data";
  const parts = ym.split("-");
  const monthIdx = Number(parts[1]) - 1;
  const month = MONTH_ABBR[monthIdx];
  if (month === undefined || parts[0] === undefined) return ym;
  return `${month} ${parts[0]}`;
};

export const formatShortDate = (iso: string | null): string => {
  if (iso === null) return "Not reported";
  const parts = iso.split("-");
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const month = MONTH_ABBR[monthIdx];
  if (month === undefined || Number.isNaN(day) || parts[0] === undefined) {
    return iso;
  }
  return `${month} ${day}, ${parts[0]}`;
};

export const formatCalendarDayHeader = (iso: string): string => {
  const parts = iso.split("-");
  const year = Number(parts[0]);
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const month = MONTH_ABBR[monthIdx];
  if (
    month === undefined ||
    Number.isNaN(year) ||
    Number.isNaN(day) ||
    parts.length !== 3
  ) {
    return iso;
  }
  const dayLabel = UTC_WEEKDAY_FORMAT.format(
    new Date(Date.UTC(year, monthIdx, day))
  );
  return `${dayLabel}, ${month} ${day}`;
};
