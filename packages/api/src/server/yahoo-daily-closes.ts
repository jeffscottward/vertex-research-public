// What: daily closes of one symbol from one Yahoo chart request (adjusted closes when Yahoo sends
// them, else closes; never mixed row by row), with the live bar of a running session dropped.
// Used by: sector rotation (server/sector-rotation.ts). Research only: no order path.
// See: docs/vertex-rebuild/sector-rotation.md.
import { YahooChartSchema } from "../deep-value-facts.ts";
import type { ClosePoint } from "../sector-rotation.ts";
import type { DeployStatusFetch } from "./deploy-status.ts";
import { fetchBoundedJson, type ResearchLensError } from "./research-lenses.ts";

const YAHOO_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/sector-rotation";
const YAHOO_MAX_BYTES = 4 * 1024 * 1024;
const YAHOO_TIMEOUT_MS = 10_000;
/** US regular session length; a quote after it is the closing price. */
const REGULAR_SESSION_SECONDS = 6.5 * 60 * 60;

export type DailyBars = Readonly<{ closes: ClosePoint[]; name: string | null }>;

export type BarsResult =
  | Readonly<{ ok: true; bars: DailyBars }>
  | Readonly<{ ok: false; reason: string; unknown: boolean }>;

export type DailyBarsOptions = Readonly<{
  /** Yahoo chart fetch (test seam); the global fetch when absent. */
  fetch?: DeployStatusFetch;
}>;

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
        headers: { "user-agent": YAHOO_USER_AGENT },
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
      ok: false,
      reason: lens.message,
      unknown: lens.code === "NOT_FOUND",
    };
  }
  const parsed = YahooChartSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      reason: "Yahoo returned an unexpected document",
      unknown: false,
    };
  const result = parsed.data.chart.result?.[0];
  // Adjusted closes when Yahoo sends them (never mixed with raw closes row by row), else closes.
  const values =
    result?.indicators.adjclose?.[0]?.adjclose ??
    result?.indicators.quote?.[0]?.close ??
    [];
  const byDate = new Map<string, number>();
  (result?.timestamp ?? []).forEach((time, index) => {
    const value = values[index];
    // The chart schema admits only finite numbers.
    if (typeof value === "number" && value > 0)
      byDate.set(new Date(time * 1000).toISOString().slice(0, 10), value);
  });
  // The newest daily bar holds a live price while the regular session runs (6.5 hours after the
  // bar opens), and Yahoo leaves its close empty for some hours after the session. When the quote
  // time is on the newest bar's date: before the session end that bar is dropped (an intraday price
  // never becomes a close); after it an empty close is filled with the quote price.
  const opened = result?.timestamp?.at(-1) ?? 0;
  const quoted = result?.meta?.regularMarketTime ?? 0;
  const price = result?.meta?.regularMarketPrice ?? 0;
  const day = new Date(opened * 1000).toISOString().slice(0, 10);
  if (new Date(quoted * 1000).toISOString().slice(0, 10) === day) {
    if (quoted < opened + REGULAR_SESSION_SECONDS) byDate.delete(day);
    else if (price > 0 && !byDate.has(day)) byDate.set(day, price);
  }
  if (byDate.size === 0)
    return {
      ok: false,
      reason: "Yahoo has no daily bars for this symbol",
      unknown: true,
    };
  return {
    bars: {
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
