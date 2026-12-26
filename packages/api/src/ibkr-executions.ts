// What: pure reading of IBKR execution rows: corrected fills and the IBKR time text.
// Used by: apps/web trade journal, src/order-costs.ts, src/server/order-fill-recorder.ts.

/**
 * IBKR re-sends a corrected execution with a higher execId suffix ("….01.01" -> "….01.02");
 * keep only the latest version of each, in the order the originals arrived.
 */
export const latestExecutions = <T extends Readonly<{ execId: string }>>(
  executions: readonly T[]
): T[] => {
  const split = (execId: string): [string, number] | null => {
    const dot = execId.lastIndexOf(".");
    if (dot <= 0) return null;
    const version = Number(execId.slice(dot + 1));
    return Number.isInteger(version) ? [execId.slice(0, dot), version] : null;
  };
  const latest = new Map<string, number>();
  for (const execution of executions) {
    const parts = split(execution.execId);
    if (parts === null) continue;
    const [base, version] = parts;
    if ((latest.get(base) ?? -1) < version) latest.set(base, version);
  }
  return executions.filter((execution) => {
    const parts = split(execution.execId);
    return parts === null || latest.get(parts[0]) === parts[1];
  });
};

export type IbkrClock = Readonly<{
  dateIso: string;
  dayEpochMs: number;
  epochMs: number;
  minutesFromMidnight: number;
}>;

const IBKR_CLOCK_RE =
  /^(\d{4})(\d{2})(\d{2})[ -](\d{2}):(\d{2}):(\d{2})(?:\s+(\S.*))?$/u;

const EASTERN_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  second: "2-digit",
  timeZone: "America/New_York",
  year: "numeric",
});

const EASTERN_ZONE_ALIASES: Readonly<Record<string, true>> = {
  "America/New_York": true,
  EDT: true,
  EST: true,
  EST5EDT: true,
  "US/Eastern": true,
};

const UTC_ZONE_ALIASES: Readonly<Record<string, true>> = {
  "Etc/UTC": true,
  GMT: true,
  UTC: true,
  Z: true,
};

const zoneOffsetMs = (utcGuessMs: number, timeZone: string): number => {
  const formatter =
    timeZone === "America/New_York"
      ? EASTERN_FORMATTER
      : new Intl.DateTimeFormat("en-CA", {
          day: "2-digit",
          hour: "2-digit",
          hourCycle: "h23",
          minute: "2-digit",
          month: "2-digit",
          second: "2-digit",
          timeZone,
          year: "numeric",
        });
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(utcGuessMs))) {
    map[part.type] = part.value;
  }
  const localAsUtc = Date.UTC(
    Number(map["year"]),
    Number(map["month"]) - 1,
    Number(map["day"]),
    Number(map["hour"]),
    Number(map["minute"]),
    Number(map["second"])
  );
  return localAsUtc - utcGuessMs;
};

const toEpochMs = (wallUtcMs: number, rawZone: string | undefined): number => {
  const zone = rawZone?.trim() ?? "";
  if (UTC_ZONE_ALIASES[zone] === true) return wallUtcMs;
  const resolvedZone =
    zone === "" || EASTERN_ZONE_ALIASES[zone] === true
      ? "America/New_York"
      : zone;
  try {
    const firstOffset = zoneOffsetMs(wallUtcMs, resolvedZone);
    const approxUtc = wallUtcMs - firstOffset;
    const secondOffset = zoneOffsetMs(approxUtc, resolvedZone);
    return wallUtcMs - secondOffset;
  } catch {
    const offset = zoneOffsetMs(wallUtcMs, "America/New_York");
    return wallUtcMs - offset;
  }
};

/** Parses an IBKR "YYYYMMDD HH:MM:SS [zone]" string into true UTC epochMs and America/New_York session date/minutes. */
export const parseIbkrClock = (time: string): IbkrClock | null => {
  const match = IBKR_CLOCK_RE.exec(time.trim());
  if (match === null) return null;
  const wallUtcMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6])
  );
  const epochMs = toEpochMs(wallUtcMs, match[7]);
  const map: Record<string, string> = {};
  for (const part of EASTERN_FORMATTER.formatToParts(new Date(epochMs))) {
    map[part.type] = part.value;
  }
  const year = Number(map["year"]);
  const month = Number(map["month"]);
  const day = Number(map["day"]);
  const hour = Number(map["hour"]);
  const minute = Number(map["minute"]);
  return {
    dateIso: `${map["year"]}-${map["month"]}-${map["day"]}`,
    dayEpochMs: Date.UTC(year, month - 1, day),
    epochMs,
    minutesFromMidnight: hour * 60 + minute,
  };
};
