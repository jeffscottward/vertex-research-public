// What: the pure rules of sector breadth: parse and gate the S&P 500 member list, compute the
// per-member SMA20 rows of one fetch, choose the target session and the 65 calendar sessions, and
// turn counts into cells and a freshness state.
// Used by: packages/api/src/server/sector-breadth.ts.
// Research only: a cell describes past closes; nothing here places, routes or sizes an order.
// See: docs/vertex-rebuild/designs/sector-breadth-heat-calendar/design.md, docs/vertex-rebuild/sector-rotation.md.
import { sectorBreadthMinEligible } from "./contracts/sector-breadth.ts";
import { SECTOR_ROTATION_SECTORS } from "./contracts/sector-rotation.ts";
import {
  isNyseTradingDay,
  nyseCloseMinute,
  previousNyseTradingDay,
  utcDayOfIso,
} from "./nyse-calendar.ts";
import type { ClosePoint } from "./sector-rotation.ts";
import { newYorkClock } from "./signal-alerts.ts";

const SECTOR_BREADTH_SMA_WINDOW = 20;
/** Members a list may hold before it is accepted. */
const SECTOR_BREADTH_ROWS = { max: 510, min: 495 } as const;
/** Added, removed and moved members one accepted list may change without an override. */
const SECTOR_BREADTH_CHANGE_BUDGET = 10;
/** Minutes after the NYSE close at which a session counts as finished (prices settled). */
const SESSION_SETTLE_MINUTES = 30;
/** New York minute until which the evening runs (16:50 and 18:40) may still store today. */
const PENDING_UNTIL_MINUTE = 19 * 60 + 30;
const REGULAR_CLOSE_MINUTE = 16 * 60;
const SYMBOL_PATTERN = /^[A-Z][A-Z0-9-]{0,9}$/u;

export type SectorKey = (typeof SECTOR_ROTATION_SECTORS)[number]["symbol"];

const sectorByGics: ReadonlyMap<string, SectorKey> = new Map(
  SECTOR_ROTATION_SECTORS.map((sector) => [sector.gics, sector.symbol])
);

export type MembershipRow = Readonly<{ symbol: string; sector: SectorKey }>;

/** The text of a cell outside tags: every character from "<" to the next ">" is dropped. */
const withoutTags = (text: string): string => {
  let out = "";
  let inTag = false;
  for (const char of text) {
    if (char === "<") inTag = true;
    else if (char === ">") inTag = false;
    else if (!inTag) out += char;
  }
  return out;
};

/**
 * Text of a wikitext cell: link labels instead of links, no tags. The text is only matched against
 * symbol and sector patterns, never shown as HTML.
 */
const cellText = (cell: string): string =>
  withoutTags(cell.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/gu, "$1")).trim();

/** Cells of one row: lines that start with "|" or "!", split on the double separator. */
const rowCells = (row: string, marker: "|" | "!"): string[] =>
  row
    .split("\n")
    .filter((line) => line.startsWith(marker))
    .flatMap((line) =>
      line
        .replace(marker === "|" ? /^\|+/u : /^!+/u, "")
        .split(marker === "|" ? "||" : "!!")
    );

/** The symbol of a cell: the first template parameter ({{NyseSymbol|MMM}}) or the plain text. */
const symbolOf = (cell: string): string => {
  const template = /\{\{[^|}]+\|([^|}]+)/u.exec(cell);
  return cellText(template?.[1] ?? cell)
    .toUpperCase()
    .replace(/[./]/gu, "-");
};

/**
 * Members and GICS sectors from the wikitext of the "S&P 500 component stocks" section of
 * Wikipedia's List of S&P 500 companies. Columns are found by header name, not position.
 */
export const parseSp500Wikitext = (
  wikitext: string
):
  | Readonly<{ ok: true; rows: MembershipRow[] }>
  | Readonly<{ ok: false; reason: string }> => {
  const start = wikitext.indexOf("{|");
  if (start < 0) return { ok: false, reason: "no table in the section" };
  const end = wikitext.indexOf("\n|}", start);
  const table = wikitext.slice(start, end < 0 ? undefined : end);
  const rows = table.split(/\n\|-[^\n]*/u).slice(1);
  const header = rows.find((row) => row.trimStart().startsWith("!"));
  if (header === undefined) return { ok: false, reason: "no header row" };
  const names = rowCells(header, "!").map(cellText);
  const symbolColumn = names.findIndex((name) => /\bSymbol\b/u.test(name));
  const sectorColumn = names.findIndex((name) => /\bGICS Sector\b/u.test(name));
  if (symbolColumn < 0 || sectorColumn < 0)
    return { ok: false, reason: "no Symbol or GICS Sector column" };
  const out: MembershipRow[] = [];
  for (const row of rows) {
    if (row === header) continue;
    const cells = rowCells(row, "|");
    const symbol = symbolOf(cells[symbolColumn] ?? "");
    const gics = cellText(cells[sectorColumn] ?? "");
    if (!SYMBOL_PATTERN.test(symbol))
      return { ok: false, reason: `row ${out.length + 1}: bad symbol` };
    const sector = sectorByGics.get(gics);
    if (sector === undefined)
      return {
        ok: false,
        reason: `${symbol}: sector "${gics}" is not one of the 11 GICS sectors`,
      };
    out.push({ sector, symbol });
  }
  return { ok: true, rows: out };
};

export type MembershipDiff = Readonly<{
  added: string[];
  removed: string[];
  moved: string[];
}>;

/** Symbols added, removed and moved to another sector, each sorted. */
export const diffMembership = (
  next: readonly MembershipRow[],
  stored: readonly MembershipRow[]
): MembershipDiff => {
  const before = new Map(stored.map((row) => [row.symbol, row.sector]));
  const after = new Map(next.map((row) => [row.symbol, row.sector]));
  const sorted = (symbols: string[]) => symbols.sort();
  return {
    added: sorted([...after.keys()].filter((symbol) => !before.has(symbol))),
    moved: sorted(
      [...after].flatMap(([symbol, sector]) =>
        before.has(symbol) && before.get(symbol) !== sector ? [symbol] : []
      )
    ),
    removed: sorted([...before.keys()].filter((symbol) => !after.has(symbol))),
  };
};

const diffText = (diff: MembershipDiff): string => {
  const symbols = [
    ...diff.added.map((symbol) => `+${symbol}`),
    ...diff.removed.map((symbol) => `-${symbol}`),
    ...diff.moved.map((symbol) => `~${symbol}`),
  ];
  return `${diff.added.length} added, ${diff.removed.length} removed, ${diff.moved.length} moved: ${symbols.slice(0, 20).join(", ")}${symbols.length > 20 ? ", and more" : ""}`;
};

/**
 * The gates a new list must pass: row count, all 11 sectors, unique symbols, and (unless skipped,
 * or when nothing is stored) at most SECTOR_BREADTH_CHANGE_BUDGET added, removed and moved members.
 */
export const checkMembership = (
  rows: readonly MembershipRow[],
  stored: readonly MembershipRow[],
  options: Readonly<{ skipChangeBudget: boolean }>
):
  | Readonly<{ ok: true; diff: MembershipDiff }>
  | Readonly<{ ok: false; reason: string }> => {
  if (
    rows.length < SECTOR_BREADTH_ROWS.min ||
    rows.length > SECTOR_BREADTH_ROWS.max
  )
    return {
      ok: false,
      reason: `${rows.length} rows (expected ${SECTOR_BREADTH_ROWS.min} to ${SECTOR_BREADTH_ROWS.max})`,
    };
  const symbols = new Set(rows.map((row) => row.symbol));
  if (symbols.size !== rows.length)
    return {
      ok: false,
      reason: `${rows.length - symbols.size} repeated symbols`,
    };
  const present = new Set(rows.map((row) => row.sector));
  const missing = SECTOR_ROTATION_SECTORS.filter(
    (sector) => !present.has(sector.symbol)
  ).map((sector) => sector.symbol);
  if (missing.length > 0)
    return { ok: false, reason: `no members in ${missing.join(", ")}` };
  const diff = diffMembership(rows, stored);
  const changes = diff.added.length + diff.removed.length + diff.moved.length;
  if (
    stored.length > 0 &&
    !options.skipChangeBudget &&
    changes > SECTOR_BREADTH_CHANGE_BUDGET
  )
    return {
      ok: false,
      reason: `${changes} changes (budget ${SECTOR_BREADTH_CHANGE_BUDGET}): ${diffText(diff)}`,
    };
  return { diff, ok: true };
};

/** The text whose SHA-256 identifies a list: sorted "SYMBOL,XLK" lines. */
export const membershipSha256Input = (rows: readonly MembershipRow[]): string =>
  rows
    .map((row) => `${row.symbol},${row.sector}`)
    .sort()
    .join("\n");

export type MemberDay = Readonly<{
  session: string;
  close: number;
  sma20: number;
  above: boolean;
}>;

/**
 * The rows of one member from one fetch: every NYSE session inside `window` that has a close and at
 * least 20 closes of the same fetch ending at it. `above` is close > SMA20 (equal is not above).
 */
export const memberDays = (
  closes: readonly ClosePoint[],
  window: Readonly<{ from: string | null; to: string }>
): MemberDay[] => {
  const sessions = closes.filter((point) =>
    isNyseTradingDay(utcDayOfIso(point.date))
  );
  const out: MemberDay[] = [];
  sessions.forEach((point, index) => {
    if (index < SECTOR_BREADTH_SMA_WINDOW - 1) return;
    if (point.date > window.to) return;
    if (window.from !== null && point.date < window.from) return;
    let sum = 0;
    for (let at = index - SECTOR_BREADTH_SMA_WINDOW + 1; at <= index; at += 1)
      sum += (sessions[at] as ClosePoint).close;
    const sma20 = sum / SECTOR_BREADTH_SMA_WINDOW;
    out.push({
      above: point.close > sma20,
      close: point.close,
      session: point.date,
      sma20,
    });
  });
  return out;
};

/**
 * T: the newest NYSE session whose close plus 30 minutes has passed in New York time (the close is
 * 13:00 on an early-close day).
 */
export const targetSession = (now: Date): string => {
  const clock = newYorkClock(now);
  const today = utcDayOfIso(clock.day);
  return isNyseTradingDay(today) &&
    clock.minute >=
      nyseCloseMinute(today, REGULAR_CLOSE_MINUTE) + SESSION_SETTLE_MINUTES
    ? clock.day
    : previousNyseTradingDay(today);
};

/** The `count` NYSE sessions that end at `target`, oldest first. */
export const calendarSessions = (target: string, count: number): string[] => {
  const out = [target];
  let day = utcDayOfIso(target);
  while (out.length < count) {
    const previous = previousNyseTradingDay(day);
    out.push(previous);
    day = utcDayOfIso(previous);
  }
  return out.reverse();
};

export type BreadthCounts = Readonly<{
  above: number;
  eligible: number;
  members: number;
}>;

export type BreadthCellStatus = "ok" | "low-coverage" | "no-data";

/** ok: a value; low-coverage: fewer than 90% of the members have a row; no-data: no row. */
export const cellOf = (
  counts: BreadthCounts
): Readonly<{ status: BreadthCellStatus; value: number | null }> => {
  if (counts.eligible === 0) return { status: "no-data", value: null };
  if (counts.eligible < sectorBreadthMinEligible(counts.members))
    return { status: "low-coverage", value: null };
  return {
    status: "ok",
    value: Math.round((100 * counts.above) / counts.eligible),
  };
};

export type BreadthFreshness = "current" | "pending" | "stale";

/**
 * current: the data date reached T. pending: T is today in New York and the evening runs may still
 * store it (before 19:30). stale: otherwise.
 */
export const freshnessOf = (
  asOf: string | null,
  target: string,
  now: Date
): BreadthFreshness => {
  if (asOf !== null && asOf >= target) return "current";
  const clock = newYorkClock(now);
  return target === clock.day && clock.minute < PENDING_UNTIL_MINUTE
    ? "pending"
    : "stale";
};
