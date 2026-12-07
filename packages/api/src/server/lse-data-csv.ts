import type { LseOhlcvBar, LseTabularRow } from "../contracts/lse-data.ts";
import { LSE_MAX_COLUMNS } from "../contracts/lse-data.ts";
import type { BarColumns } from "../instant-backtest-engine.ts";

// Strict RFC 4180 CSV parser and OHLCV validator for LSE Data 3.0 CSV exports
// (/v3/export, /v3/dataset/export, /v3/reference/export). Pure module, zero side effects.

const LSE_CSV_MAX_ROWS = 50_000;
const NUMERIC_CELL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;
const INTEGER_SECONDS_CUTOFF = 1e12;
const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;
const MAX_HEADER_LENGTH = 64;
const FORBIDDEN_HEADERS: readonly string[] = [
  "__proto__",
  "constructor",
  "prototype",
];
const SPACE_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/u;

export class LseCsvParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LseCsvParseError";
  }
}

export type ParsedCsvTable = Readonly<{
  columns: readonly string[];
  rows: readonly LseTabularRow[];
  truncated: boolean;
}>;

type RawCsvRows = Readonly<{
  headers: readonly string[];
  dataRows: readonly (readonly string[])[];
}>;

/** Parses raw RFC 4180 CSV text into header + string rows, rejecting unclosed quotes and ragged rows. */
const parseRawCsv = (rawText: string, maxDataRows: number): RawCsvRows => {
  const text = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  if (text.trim().length === 0) {
    throw new LseCsvParseError("LSE CSV response is empty");
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  const pushField = () => {
    row.push(field);
    field = "";
    fieldStarted = false;
  };

  const pushRow = () => {
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === ",") {
      pushField();
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      pushField();
      pushRow();
      // Header + at most maxDataRows + 1 (to detect truncation cleanly)
      if (rows.length > maxDataRows + 2) {
        break;
      }
      continue;
    }

    field += ch;
    fieldStarted = true;
  }

  if (inQuotes) {
    throw new LseCsvParseError("LSE CSV response has an unclosed quoted field");
  }

  if (fieldStarted || row.length > 0) {
    pushField();
    pushRow();
  }

  // Drop trailing blank lines (single empty cell).
  while (
    rows.length > 1 &&
    rows.at(-1)?.length === 1 &&
    rows.at(-1)?.[0] === ""
  ) {
    rows.pop();
  }

  const firstRow = rows[0] as string[];
  const headers = firstRow.map((h) => h.trim());
  if (headers.some((h) => h.length === 0 || h.length > MAX_HEADER_LENGTH)) {
    throw new LseCsvParseError(
      `LSE CSV header names must be 1-${MAX_HEADER_LENGTH} characters`
    );
  }
  if (headers.some((h) => FORBIDDEN_HEADERS.includes(h))) {
    throw new LseCsvParseError(
      "LSE CSV header contains a forbidden property name"
    );
  }
  if (headers.length > LSE_MAX_COLUMNS) {
    throw new LseCsvParseError(
      `LSE CSV exceeds maximum ${LSE_MAX_COLUMNS} columns`
    );
  }
  if (new Set(headers).size !== headers.length) {
    throw new LseCsvParseError(
      "LSE CSV header contains duplicate column names"
    );
  }

  const dataRows = rows.slice(1);
  for (let r = 0; r < dataRows.length; r += 1) {
    const current = dataRows[r] as string[];
    if (current.length !== headers.length) {
      throw new LseCsvParseError(
        `LSE CSV row ${r + 1} has ${current.length} columns; expected ${headers.length}`
      );
    }
  }

  return { dataRows, headers };
};

const parseScalarCell = (raw: string): string | number | boolean | null => {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === "\\N") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (NUMERIC_CELL.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return trimmed.length > 1024 ? trimmed.slice(0, 1024) : trimmed;
};

/** Parses a CSV export into bounded typed tabular rows. */
export const parseLseTabularCsv = (
  csvText: string,
  rowLimit: number
): ParsedCsvTable => {
  const effectiveCap = Math.min(Math.max(1, rowLimit), LSE_CSV_MAX_ROWS);
  const { headers, dataRows } = parseRawCsv(csvText, effectiveCap);
  const truncated = dataRows.length > effectiveCap;
  const limited = truncated ? dataRows.slice(0, effectiveCap) : dataRows;
  const rows: LseTabularRow[] = limited.map((cells) => {
    const record: Record<string, string | number | boolean | null> = {};
    for (let i = 0; i < headers.length; i += 1) {
      record[String(headers[i])] = parseScalarCell(String(cells[i]));
    }
    return record;
  });
  return {
    columns: headers,
    rows,
    truncated,
  };
};

/** Normalizes ISO dates, UTC timestamps, or epoch seconds/ms into finite epoch milliseconds. */
export const parseLseTimestampMs = (raw: string): number => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new LseCsvParseError("Missing OHLCV timestamp");
  }
  if (NUMERIC_CELL.test(trimmed)) {
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric)) {
      throw new LseCsvParseError("Non-finite OHLCV numeric timestamp");
    }
    const ms =
      Math.abs(numeric) < INTEGER_SECONDS_CUTOFF
        ? Math.round(numeric * 1000)
        : Math.round(numeric);
    if (!Number.isSafeInteger(ms)) {
      throw new LseCsvParseError("OHLCV numeric timestamp out of safe range");
    }
    return ms;
  }
  const iso = ISO_DATE_ONLY.test(trimmed)
    ? `${trimmed}T00:00:00Z`
    : SPACE_TIMESTAMP.test(trimmed)
      ? `${trimmed.replace(" ", "T")}Z`
      : trimmed;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    throw new LseCsvParseError(`Invalid OHLCV timestamp: ${trimmed}`);
  }
  return parsed;
};

const parseStrictFiniteNumber = (raw: string, label: string): number => {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !NUMERIC_CELL.test(trimmed)) {
    throw new LseCsvParseError(`Invalid OHLCV ${label} value`);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new LseCsvParseError(`Non-finite OHLCV ${label} value`);
  }
  return parsed;
};

const findColumnIndex = (
  lowerHeaders: readonly string[],
  candidates: readonly string[]
): number => {
  for (const name of candidates) {
    const idx = lowerHeaders.indexOf(name);
    if (idx !== -1) return idx;
  }
  return -1;
};

/** Parses and strictly validates OHLCV bars from an LSE CSV export (ascending timestamps, positive prices). */
export const parseLseOhlcvCsv = (
  csvText: string,
  rowLimit: number
): Readonly<{ bars: readonly LseOhlcvBar[]; truncated: boolean }> => {
  const effectiveCap = Math.min(Math.max(1, rowLimit), LSE_CSV_MAX_ROWS);
  const { headers, dataRows } = parseRawCsv(csvText, effectiveCap);
  const lower = headers.map((h) => h.toLowerCase());

  const timeIdx = findColumnIndex(lower, [
    "timestamp",
    "datetime",
    "date",
    "time",
    "ts",
  ]);
  const openIdx = findColumnIndex(lower, ["open", "o"]);
  const highIdx = findColumnIndex(lower, ["high", "h"]);
  const lowIdx = findColumnIndex(lower, ["low", "l"]);
  const closeIdx = findColumnIndex(lower, ["close", "c"]);
  const volumeIdx = findColumnIndex(lower, ["volume", "vol", "v"]);

  if (
    timeIdx === -1 ||
    openIdx === -1 ||
    highIdx === -1 ||
    lowIdx === -1 ||
    closeIdx === -1
  ) {
    throw new LseCsvParseError(
      "LSE OHLCV CSV is missing required timestamp/open/high/low/close columns"
    );
  }

  const truncated = dataRows.length > effectiveCap;
  const limited = truncated ? dataRows.slice(0, effectiveCap) : dataRows;
  const bars: LseOhlcvBar[] = [];
  let previousTs = Number.NEGATIVE_INFINITY;

  for (const cells of limited) {
    const timestampMs = parseLseTimestampMs(String(cells[timeIdx]));
    if (timestampMs <= previousTs) {
      throw new LseCsvParseError(
        "LSE OHLCV bars must have strictly ascending timestamps"
      );
    }
    previousTs = timestampMs;

    const open = parseStrictFiniteNumber(String(cells[openIdx]), "open");
    const high = parseStrictFiniteNumber(String(cells[highIdx]), "high");
    const low = parseStrictFiniteNumber(String(cells[lowIdx]), "low");
    const close = parseStrictFiniteNumber(String(cells[closeIdx]), "close");
    const rawVol = volumeIdx === -1 ? "" : String(cells[volumeIdx]).trim();
    const volume =
      rawVol === "" || rawVol === "\\N"
        ? 0
        : parseStrictFiniteNumber(rawVol, "volume");

    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) {
      throw new LseCsvParseError("LSE OHLCV prices must be strictly positive");
    }
    if (volume < 0) {
      throw new LseCsvParseError("LSE OHLCV volume must be non-negative");
    }
    if (high < Math.max(open, close) || low > Math.min(open, close)) {
      throw new LseCsvParseError(
        "LSE OHLCV high/low bounds are inconsistent with open/close"
      );
    }

    bars.push({ close, high, low, open, timestampMs, volume });
  }

  return { bars, truncated };
};

/** Converts validated OHLCV bars into Float64Array columns for `runInstantBacktest`. */
export const ohlcvBarsToColumns = (
  bars: readonly LseOhlcvBar[]
): BarColumns => {
  const n = bars.length;
  const t = new Float64Array(n);
  const o = new Float64Array(n);
  const h = new Float64Array(n);
  const l = new Float64Array(n);
  const c = new Float64Array(n);
  const v = new Float64Array(n);
  for (const [i, bar] of bars.entries()) {
    t[i] = bar.timestampMs;
    o[i] = bar.open;
    h[i] = bar.high;
    l[i] = bar.low;
    c[i] = bar.close;
    v[i] = bar.volume;
  }
  return { c, h, l, o, t, v };
};
