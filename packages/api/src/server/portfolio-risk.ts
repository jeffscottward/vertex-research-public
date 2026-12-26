// What: server side of ibkrMonitor.riskReport: loads one year of daily closes for the benchmark and
// every underlying of an ibkr-monitor snapshot, and a Yahoo quote with dividends for the options
// that can turn into shares, then builds the read-only risk report.
// History goes through basket-history.ts (shared cache, one request at a time, a per-view time
// budget), so a cold portfolio fills in over a few views; names still missing are listed in the
// report's coverage. Read-only: no order, arming or risk setting is read or changed.
// Used by: packages/api/src/server/ibkr-monitor.ts, packages/api/src/server/daily-redeployment.ts.
import type { PortfolioMonitorOutput } from "../contracts/portfolio-monitor.ts";
import type { PortfolioRiskReportOutput } from "../contracts/portfolio-risk.ts";
import type { RiskHistory } from "../portfolio-risk/history-returns.ts";
import {
  buildPortfolioRiskReport,
  riskReportSymbols,
} from "../portfolio-risk/portfolio-risk-report.ts";
import { shareRiskSymbols } from "../portfolio-risk/share-risk.ts";
import {
  type UnderlyingQuote,
  underlyingQuoteFromYahoo,
  underlyingQuoteUrl,
} from "../portfolio-risk/underlying-quote.ts";
import {
  type DailyClosesFetchOptions,
  loadDailyCloses,
} from "./basket-history.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";
import { fetchBoundedJson } from "./research-lenses.ts";

export type PortfolioRiskOptions = DailyClosesFetchOptions;

let portfolioRiskOptions: PortfolioRiskOptions = {};
export const setPortfolioRiskOptionsForTesting = (
  options: PortfolioRiskOptions
): void => {
  portfolioRiskOptions = options;
};

const YAHOO_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/portfolio-risk";
const QUOTE_MAX_BYTES = 2 * 1024 * 1024;
const QUOTE_CONCURRENCY = 5;
const QUOTE_TIMEOUT_MS = 6000;
// No new request starts after this time; the names left out show as not checked.
const QUOTE_BUDGET_MS = 9000;

const fetchQuote = async (
  symbol: string,
  now: Date
): Promise<UnderlyingQuote | null> => {
  try {
    const raw = await fetchBoundedJson(
      {
        headers: { "user-agent": YAHOO_USER_AGENT },
        label: "Yahoo chart",
        maxBytes: QUOTE_MAX_BYTES,
        url: underlyingQuoteUrl(symbol),
      },
      {
        ...portfolioRiskOptions,
        timeoutMs: QUOTE_TIMEOUT_MS,
      }
    );
    return underlyingQuoteFromYahoo(raw, now);
  } catch {
    // The report then shows the row as incomplete: "No current quote for <name>".
    return null;
  }
};

const loadQuotes = async (
  symbols: readonly string[],
  now: Date
): Promise<ReadonlyMap<string, UnderlyingQuote>> => {
  const quotes = new Map<string, UnderlyingQuote>();
  const deadline = Date.now() + QUOTE_BUDGET_MS;
  for (
    let start = 0;
    start < symbols.length && Date.now() < deadline;
    start += QUOTE_CONCURRENCY
  ) {
    const batch = symbols.slice(start, start + QUOTE_CONCURRENCY);
    const results = await Promise.all(
      batch.map((symbol) => fetchQuote(symbol, now))
    );
    for (const [index, quote] of results.entries())
      if (quote !== null) quotes.set(batch[index] as string, quote);
  }
  return quotes;
};

const reportClock = (): Date =>
  (portfolioRiskOptions.now ?? (() => new Date()))();

/** One year of daily closes per symbol, as the risk report loads them (shared cache and budget). */
export const loadRiskHistory = async (
  history: DeployStatusConfig | null,
  symbols: readonly string[]
): Promise<readonly RiskHistory[]> =>
  await loadDailyCloses(history, symbols, portfolioRiskOptions);

/** Risk report of `snapshot`; `history` null means VERTEX_HISTORY_URL is not configured. */
export const loadPortfolioRiskReport = async (
  snapshot: PortfolioMonitorOutput,
  history: DeployStatusConfig | null
): Promise<PortfolioRiskReportOutput> => {
  const startedAt = reportClock();
  const [closes, quotes] = await Promise.all([
    loadRiskHistory(history, riskReportSymbols(snapshot)),
    loadQuotes(shareRiskSymbols(snapshot, startedAt), startedAt),
  ]);
  return buildPortfolioRiskReport({
    history: closes,
    now: reportClock(),
    quotes,
    snapshot,
  });
};
