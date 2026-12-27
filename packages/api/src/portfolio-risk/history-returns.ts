// What: one year of daily returns per symbol from loaded closes, and the symbols that have too few.
// Pure function, no I/O. Used by: portfolio-risk-report.ts, holdings-overlap.ts.
import type { DailyClose } from "../basket-index.ts";
import {
  PORTFOLIO_RISK_MAX_OBSERVATIONS,
  PORTFOLIO_RISK_MIN_OBSERVATIONS,
} from "../contracts/portfolio-risk.ts";
import { dailyReturns } from "./portfolio-risk-math.ts";

export type RiskHistory = Readonly<{
  symbol: string;
  closes: readonly DailyClose[] | null;
  // Why closes is null (from the history loader).
  reason: string | null;
}>;

export type HistoryReturns = Readonly<{
  returns: ReadonlyMap<string, ReadonlyMap<string, number>>;
  missing: { reason: string; symbol: string }[];
}>;

/** Daily returns of each symbol; one with too little history is in `missing` with the reason. */
export const historyReturns = (
  history: ReadonlyMap<string, RiskHistory>,
  symbols: Iterable<string>
): HistoryReturns => {
  const returns = new Map<string, ReadonlyMap<string, number>>();
  const missing: { reason: string; symbol: string }[] = [];
  for (const symbol of new Set(symbols)) {
    const closes = history.get(symbol)?.closes ?? null;
    if (closes === null) {
      missing.push({
        reason: (
          history.get(symbol)?.reason ?? "No daily history loaded"
        ).slice(0, 300),
        symbol,
      });
      continue;
    }
    const series = dailyReturns(closes, PORTFOLIO_RISK_MAX_OBSERVATIONS);
    if (series.size >= PORTFOLIO_RISK_MIN_OBSERVATIONS)
      returns.set(symbol, series);
    else
      missing.push({
        reason: `Only ${series.size} daily returns; ${PORTFOLIO_RISK_MIN_OBSERVATIONS} needed`,
        symbol,
      });
  }
  return { missing, returns };
};
