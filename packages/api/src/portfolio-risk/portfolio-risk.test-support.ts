// Fictional IBKR positions and snapshot shared by the tests of the portfolio risk report.
import type {
  PortfolioMonitorOutput,
  PortfolioMonitorPosition,
} from "../contracts/portfolio-monitor.ts";

export const position = (
  overrides: Partial<PortfolioMonitorPosition> = {}
): PortfolioMonitorPosition => ({
  avgPrice: null,
  costBasis: null,
  currency: "USD",
  dailyPnl: null,
  description: "AAA",
  id: "1",
  last: 100,
  marketValue: 10_000,
  position: 100,
  realized: null,
  secType: "STK",
  symbol: "AAA",
  unrealized: null,
  unrealizedPct: null,
  weightPct: null,
  ...overrides,
});

export const snapshot = (
  positions: readonly PortfolioMonitorPosition[],
  netLiquidation: number | null = 50_000
): PortfolioMonitorOutput => ({
  account: {
    count: 1,
    mode: "paper",
    modeConfirmedAt: null,
    modeError: null,
    modeSource: "confirmed",
  },
  completed: [],
  executions: [],
  messages: [],
  orders: [],
  pnl: { daily: null, realized: null, unrealized: null },
  positions: [...positions],
  readOnly: true,
  source: "ibkr-gateway",
  status: {
    clientId: 195,
    connected: true,
    dataAsOf: "2026-12-22T14:59:00.000Z",
    gateway: "live",
    generatedAt: "2026-12-22T14:59:30.000Z",
    lastError: null,
    ordersAsOf: null,
    receivedAt: "2026-12-22T14:59:31.000Z",
    since: null,
  },
  summary: {
    availableFunds: null,
    buyingPower: null,
    cushion: null,
    equityWithLoanValue: null,
    excessLiquidity: null,
    grossPositionValue: null,
    initMarginReq: null,
    leverage: null,
    lookAheadExcessLiquidity: null,
    maintMarginReq: null,
    netLiquidation,
    settledCash: null,
    totalCashValue: null,
  },
});
