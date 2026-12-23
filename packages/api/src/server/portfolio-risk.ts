// What: server side of ibkrMonitor.riskReport: loads one year of daily closes for the benchmark and
// every underlying of an ibkr-monitor snapshot, then builds the read-only risk report.
// History goes through basket-history.ts (shared cache, one request at a time, a per-view time
// budget), so a cold portfolio fills in over a few views; names still missing are listed in the
// report's coverage. Read-only: no order, arming or risk setting is read or changed.
// Used by: packages/api/src/server/ibkr-monitor.ts.
import type { PortfolioMonitorOutput } from "../contracts/portfolio-monitor.ts";
import type { PortfolioRiskReportOutput } from "../contracts/portfolio-risk.ts";
import {
  buildPortfolioRiskReport,
  riskReportSymbols,
} from "../portfolio-risk/portfolio-risk-report.ts";
import {
  type DailyClosesFetchOptions,
  loadDailyCloses,
} from "./basket-history.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";

export type PortfolioRiskOptions = DailyClosesFetchOptions;

let portfolioRiskOptions: PortfolioRiskOptions = {};
export const setPortfolioRiskOptionsForTesting = (
  options: PortfolioRiskOptions
): void => {
  portfolioRiskOptions = options;
};

/** Risk report of `snapshot`; `history` null means VERTEX_HISTORY_URL is not configured. */
export const loadPortfolioRiskReport = async (
  snapshot: PortfolioMonitorOutput,
  history: DeployStatusConfig | null
): Promise<PortfolioRiskReportOutput> => {
  const closes = await loadDailyCloses(
    history,
    riskReportSymbols(snapshot),
    portfolioRiskOptions
  );
  return buildPortfolioRiskReport({
    history: closes,
    now: (portfolioRiskOptions.now ?? (() => new Date()))(),
    snapshot,
  });
};
