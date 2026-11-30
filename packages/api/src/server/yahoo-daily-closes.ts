// What: daily closes of one symbol from one Yahoo chart request (adjusted closes when Yahoo sends
// them, else closes; never mixed row by row), with the live bar of a running session dropped.
// Failures carry a kind, so a caller can stop a batch when Yahoo throttles.
// Used by: sector rotation (server/sector-rotation.ts), sector breadth (server/sector-breadth.ts).
// pick-lists.ts fetchDailyOhlcv is a second Yahoo chart reader (unadjusted OHLCV), not merged here.
// Research only: no order path. See: docs/vertex-rebuild/sector-rotation.md.
import { YahooChartSchema } from "../deep-value-facts.ts";
import { nyseCloseMinute, utcDayOfIso } from "../nyse-calendar.ts";
import type { ClosePoint } from "../sector-rotation.ts";
import { newYorkClock } from "../signal-alerts.ts";
import type { DeployStatusFetch } from "./deploy-status.ts";
import { fetchBoundedJson, type ResearchLensError } from "./research-lenses.ts";

const SECTOR_ROTATION_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/sector-rotation";
const YAHOO_MAX_BYTES = 4 * 1024 * 1024;
const YAHOO_TIMEOUT_MS = 10_000;
/** The NYSE regular close, New York minutes after midnight (13:00 on early-close days). */
const REGULAR_CLOSE_MINUTE = 16 * 60;

export type DailyBars = Readonly<{
  /** Which chart series the closes come from; one series per fetch. */
  basis: "adjclose" | "close";
  closes: ClosePoint[];
  name: string | null;
}>;

/**
 * Why a fetch failed. throttle: HTTP 429, 403 or a redirect, or a page that is not JSON (Yahoo's
 * rate limit and consent answers); timeout: no answer in time; server-error: a 5xx answer or a failed
 * connection; not-found: HTTP 404 or no bars; bad-document: JSON that is not a chart.
 */
export type DailyBarsFailureKind =
  | "throttle"
  | "timeout"
  | "server-error"
  | "not-found"
  | "bad-document";

export type BarsResult =
  | Readonly<{ ok: true; bars: DailyBars }>
  | Readonly<{
      ok: false;
      reason: string;
      unknown: boolean;
      kind: DailyBarsFailureKind;
    }>;

export type DailyBarsOptions = Readonly<{
  /** Yahoo chart fetch (test seam); the global fetch when absent. */
  fetch?: DeployStatusFetch;
  /**
   * Fill an empty close of the newest, finished session with the quote price (default true). Sector
   * breadth turns it off: a quote is not a chart close, and its rows are never rewritten.
   */
  fillFromQuote?: boolean;
  /** User-Agent of the request (default: the sector rotation agent). */
  userAgent?: string;
}>;

const failureKind = (error: ResearchLensError): DailyBarsFailureKind => {
  const status = error.status;
  if (error.code === "NOT_FOUND") return "not-found";
  if (
    status === 429 ||
    status === 403 ||
    (status !== null && status >= 300 && status < 400) ||
    error.message.endsWith("returned an unexpected content type") ||
    error.message.endsWith("response is not valid JSON")
  )
    return "throttle";
  if (error.message.endsWith("request timed out")) return "timeout";
  if (
    error.code === "UNAVAILABLE" ||
    (status !== null && status >= 500) ||
    error.message.endsWith("request failed")
  )
    return "server-error";
  return "bad-document";
};

/**
 * Daily closes from one Yahoo chart, oldest first, one per UTC date. The adjusted close is used when
 * present (dividends and splits), otherwise the close. Rows without a positive finite value are dropped.
 */
export const fetchDailyBars = async (
  symbol: string,
  range: string,
  options: DailyBarsOptions = {}
): Promise<BarsResult> => {
  let raw: unknown;
  try {
    raw = await fetchBoundedJson(
      {
        headers: {
          "user-agent": options.userAgent ?? SECTOR_ROTATION_USER_AGENT,
        },
        label: "Yahoo chart",
        maxBytes: YAHOO_MAX_BYTES,
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace(/[./]/gu, "-"))}?range=${range}&interval=1d`,
      },
      {
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        timeoutMs: YAHOO_TIMEOUT_MS,
      }
    );
  } catch (error) {
    // fetchBoundedJson reports every failure as a ResearchLensError without the URL.
    const lens = error as ResearchLensError;
    return {
      kind: failureKind(lens),
      ok: false,
      reason: lens.message,
      unknown: lens.code === "NOT_FOUND",
    };
  }
  const parsed = YahooChartSchema.safeParse(raw);
  if (!parsed.success)
    return {
      kind: "bad-document",
      ok: false,
      reason: "Yahoo returned an unexpected document",
      unknown: false,
    };
  const result = parsed.data.chart.result?.[0];
  // Adjusted closes when Yahoo sends them (never mixed with raw closes row by row), else closes.
  const adjusted = result?.indicators.adjclose?.[0]?.adjclose;
  const values = adjusted ?? result?.indicators.quote?.[0]?.close ?? [];
  const byDate = new Map<string, number>();
  (result?.timestamp ?? []).forEach((time, index) => {
    const value = values[index];
    // The chart schema admits only finite numbers.
    if (typeof value === "number" && value > 0)
      byDate.set(new Date(time * 1000).toISOString().slice(0, 10), value);
  });
  // The newest daily bar holds a live price while the regular session runs, and Yahoo leaves its
  // close empty for some hours after the session. When the quote time is on the newest bar's New
  // York date: before that day's NYSE close (13:00 on an early-close day) the bar is dropped, so an
  // intraday price never becomes a close; after it an empty close may be filled with the quote price.
  const opened = result?.timestamp?.at(-1) ?? 0;
  const quoted = result?.meta?.regularMarketTime ?? 0;
  const price = result?.meta?.regularMarketPrice ?? 0;
  const day = new Date(opened * 1000).toISOString().slice(0, 10);
  const quote = newYorkClock(new Date(quoted * 1000));
  if (quote.day === day) {
    if (quote.minute < nyseCloseMinute(utcDayOfIso(day), REGULAR_CLOSE_MINUTE))
      byDate.delete(day);
    else if (options.fillFromQuote !== false && price > 0 && !byDate.has(day))
      byDate.set(day, price);
  }
  if (byDate.size === 0)
    return {
      kind: "not-found",
      ok: false,
      reason: "Yahoo has no daily bars for this symbol",
      unknown: true,
    };
  return {
    bars: {
      basis: adjusted === undefined ? "close" : "adjclose",
      closes: [...byDate]
        .map(([date, close]) => ({ close, date }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      name: displayName(result?.meta?.shortName ?? result?.meta?.longName),
    },
    ok: true,
  };
};

/** A trimmed name of at most 80 characters; null when absent or blank. */
const displayName = (raw: string | null | undefined): string | null => {
  const name = raw?.trim();
  return name === undefined || name === "" ? null : name.slice(0, 80);
};
