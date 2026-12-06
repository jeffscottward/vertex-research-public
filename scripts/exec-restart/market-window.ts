// Restart time window for the Vertex exec engines (docs/exec-safe-restart.md).
// A restart may run only from 16:00 to 07:00 New York time on NYSE trading days, and all day on
// weekends and NYSE full-day closures (infra/quant-vps/web/nyse-calendar.txt). An early-close day keeps
// the whole 07:00-16:00 block. A calendar that is missing, malformed or does not cover the year
// fails closed: the day counts as a trading day.

export type NyseCalendar = Readonly<{
  closed: ReadonlySet<string>;
  firstYear: number;
  lastYear: number;
}>;

export type CalendarResult =
  | Readonly<{ calendar: NyseCalendar; ok: true }>
  | Readonly<{ error: string; ok: false }>;

export type WindowDecision = Readonly<{ allowed: boolean; reason: string }>;

/** Start (inclusive) and end (exclusive) of the blocked block, in HHMM New York time. */
const BLOCK_START_HHMM = 700;
const BLOCK_END_HHMM = 1600;

const YEARS_LINE = /^years (\d{4})-(\d{4})$/u;
const DAY_LINE = /^(\d{4})-(\d{2})-(\d{2}) (closed|early:(\d{2})(\d{2}))$/u;

const realDate = (year: number, month: number, day: number): boolean => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

type CalendarLine =
  | Readonly<{ error: string; kind: "error" }>
  | Readonly<{ first: number; kind: "years"; last: number }>
  | Readonly<{ closed: boolean; date: string; kind: "day"; year: number }>;

const parseCalendarLine = (line: string): CalendarLine => {
  const span = YEARS_LINE.exec(line);
  if (span !== null) {
    const first = Number(span[1]);
    const last = Number(span[2]);
    return last < first
      ? { error: "years range is reversed", kind: "error" }
      : { first, kind: "years", last };
  }
  const day = DAY_LINE.exec(line);
  if (day === null) return { error: `cannot read "${line}"`, kind: "error" };
  const [, y, m, d, kind, hh, mm] = day;
  const date = `${y}-${m}-${d}`;
  if (!realDate(Number(y), Number(m), Number(d))) {
    return { error: `${date} is not a calendar date`, kind: "error" };
  }
  if (kind !== "closed" && (Number(hh) > 23 || Number(mm) > 59)) {
    return { error: "early close time is not a time", kind: "error" };
  }
  return { closed: kind === "closed", date, kind: "day", year: Number(y) };
};

/** Parses infra/quant-vps/web/nyse-calendar.txt. Any bad line fails the whole file. */
export const parseNyseCalendar = (text: string): CalendarResult => {
  let years: readonly [number, number] | null = null;
  const closed = new Set<string>();
  const dated: Readonly<{ line: number; year: number }>[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.replace(/#.*$/u, "").trim();
    if (line === "") continue;
    const parsed = parseCalendarLine(line);
    if (parsed.kind === "error")
      return { error: `line ${index + 1}: ${parsed.error}`, ok: false };
    if (parsed.kind === "years") {
      if (years !== null)
        return { error: `line ${index + 1}: second years line`, ok: false };
      years = [parsed.first, parsed.last];
      continue;
    }
    if (parsed.closed) closed.add(parsed.date);
    dated.push({ line: index + 1, year: parsed.year });
  }
  if (years === null) return { error: "no years line", ok: false };
  const [firstYear, lastYear] = years;
  const outside = dated.find(({ year }) => year < firstYear || year > lastYear);
  if (outside !== undefined) {
    return {
      error: `line ${outside.line}: date outside the years range`,
      ok: false,
    };
  }
  return { calendar: { closed, firstYear, lastYear }, ok: true };
};

export type NewYorkTime = Readonly<{
  date: string;
  hhmm: number;
  label: string;
  weekday: number;
  year: number;
}>;

const NY_FORMAT = new Intl.DateTimeFormat("en-US", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  timeZone: "America/New_York",
  timeZoneName: "short",
  weekday: "short",
  year: "numeric",
});

/** The New York wall-clock time of an instant (weekday 1 = Monday ... 7 = Sunday). */
export const newYorkTime = (now: Date): NewYorkTime => {
  const parts = new Map(
    NY_FORMAT.formatToParts(now).map(({ type, value }) => [type, value])
  );
  const part = (name: Intl.DateTimeFormatPartTypes): string =>
    String(parts.get(name));
  const date = `${part("year")}-${part("month")}-${part("day")}`;
  const time = `${part("hour")}:${part("minute")}`;
  return {
    date,
    hhmm: Number(part("hour")) * 100 + Number(part("minute")),
    label: `${date} ${part("weekday")} ${time} ${part("timeZoneName")}`,
    // 0 (Sunday) becomes 7.
    weekday:
      new Date(
        Date.UTC(
          Number(part("year")),
          Number(part("month")) - 1,
          Number(part("day"))
        )
      ).getUTCDay() || 7,
    year: Number(part("year")),
  };
};

/** Whether an engine restart may run at this instant. */
export const restartWindow = (
  now: Date,
  calendar: CalendarResult
): WindowDecision => {
  const ny = newYorkTime(now);
  if (ny.weekday === 6 || ny.weekday === 7) {
    return { allowed: true, reason: `weekend (${ny.label})` };
  }
  if (ny.hhmm < BLOCK_START_HHMM || ny.hhmm >= BLOCK_END_HHMM) {
    return {
      allowed: true,
      reason: `outside 07:00-16:00 New York time (${ny.label})`,
    };
  }
  if (!calendar.ok) {
    return {
      allowed: false,
      reason: `07:00-16:00 New York time and the NYSE calendar cannot be read (${calendar.error}); counted as a trading day (${ny.label})`,
    };
  }
  const { closed, firstYear, lastYear } = calendar.calendar;
  if (ny.year < firstYear || ny.year > lastYear) {
    return {
      allowed: false,
      reason: `07:00-16:00 New York time and the NYSE calendar covers ${firstYear}-${lastYear} only; counted as a trading day (${ny.label})`,
    };
  }
  if (closed.has(ny.date)) {
    return { allowed: true, reason: `NYSE closed all day (${ny.label})` };
  }
  return {
    allowed: false,
    reason: `NYSE trading day, 07:00-16:00 New York time: no engine restart (${ny.label})`,
  };
};
