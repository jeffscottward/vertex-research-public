import {
  INTRADAY_PLANNER_SMALL_SAMPLE,
  type PlannerPhase,
  type PlannerRate,
} from "@darkfactory/api";

export const percentText = (value: number): string =>
  `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

export const priceText = (value: number): string => value.toFixed(2);

/** "59% (52 to 66)": the rate and its 95% interval, in percent. */
export const rateText = (rate: PlannerRate): string =>
  rate === null
    ? "No cases"
    : `${(rate.rate * 100).toFixed(0)}% (${(rate.low * 100).toFixed(0)} to ${(rate.high * 100).toFixed(0)})`;

export const signedR = (value: number | null): string =>
  value === null ? "No cases" : `${value > 0 ? "+" : ""}${value.toFixed(2)}R`;

/** The count, with a marker when it is too small to lean on. */
export const countText = (count: number): string =>
  count > 0 && count < INTRADAY_PLANNER_SMALL_SAMPLE
    ? `${count} (small sample)`
    : String(count);

export const PHASE_LABELS: Readonly<Record<PlannerPhase, string>> = {
  closed: "Session closed",
  "opening-range": "Opening range",
  premarket: "Premarket",
  regular: "Regular session",
};

const NEW_YORK_TIME = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "short",
  timeZone: "America/New_York",
});

export const newYorkText = (at: Date): string =>
  `${NEW_YORK_TIME.format(at)} ET`;
