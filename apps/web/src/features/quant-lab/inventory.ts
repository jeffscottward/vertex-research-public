// What: the inventory of public London Strategic Edge (LSE) tools scraped on 2026-11-28 and where each one lives in Vertex Research.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx (coverage table) and docs/vertex-rebuild/londonstrategicedge-tools.md.
// See: card vertex-londonstrategicedge-tools. Scraped text was treated as untrusted data; only tool names and methods are recorded.

export type ToolHome =
  | Readonly<{ kind: "quant-lab"; section: QuantLabSection }>
  | Readonly<{ kind: "vertex"; href: `/${string}` }>
  | Readonly<{ kind: "data-gap"; note: string }>;

export type QuantLabSection =
  | "value-at-risk"
  | "drawdown"
  | "ratios"
  | "sizing"
  | "correlation"
  | "frontier"
  | "risk-parity"
  | "kalman"
  | "garch"
  | "stationarity"
  | "walk-forward"
  | "options"
  | "parity"
  | "gamma-scalping"
  | "market-making"
  | "model-evaluation";

export type LseTool = Readonly<{
  /** Path on londonstrategicedge.com, without tracking parameters. */
  lsePath: `/${string}`;
  name: string;
  home: ToolHome;
}>;

const lab = (section: QuantLabSection): ToolHome => ({
  kind: "quant-lab",
  section,
});
const page = (href: `/${string}`): ToolHome => ({ href, kind: "vertex" });
const gap = (note: string): ToolHome => ({ kind: "data-gap", note });

export const LSE_TOOLS: readonly LseTool[] = Object.freeze([
  {
    home: lab("value-at-risk"),
    lsePath: "/monte-carlo-var/",
    name: "Monte Carlo VaR calculator",
  },
  {
    home: lab("value-at-risk"),
    lsePath: "/machine-learning/risk-management/var-expected-shortfall/",
    name: "VaR and Expected Shortfall",
  },
  {
    home: lab("drawdown"),
    lsePath: "/machine-learning/risk-management/drawdown-analysis/",
    name: "Drawdown analysis",
  },
  {
    home: lab("ratios"),
    lsePath: "/machine-learning/risk-management/risk-adjusted-returns/",
    name: "Risk-adjusted returns",
  },
  {
    home: lab("sizing"),
    lsePath: "/machine-learning/risk-management/position-sizing/",
    name: "Position sizing (Kelly)",
  },
  {
    home: lab("correlation"),
    lsePath: "/correlation-matrix/",
    name: "Correlation matrix",
  },
  {
    home: lab("correlation"),
    lsePath: "/machine-learning/risk-management/correlation-portfolio-risk/",
    name: "Correlation and portfolio risk",
  },
  {
    home: lab("frontier"),
    lsePath: "/machine-learning/portfolio-optimisation/efficient-frontier/",
    name: "Efficient frontier",
  },
  {
    home: lab("frontier"),
    lsePath:
      "/machine-learning/portfolio-optimisation/modern-portfolio-theory/",
    name: "Modern Portfolio Theory",
  },
  {
    home: lab("risk-parity"),
    lsePath: "/machine-learning/portfolio-optimisation/risk-parity/",
    name: "Risk parity",
  },
  { home: lab("kalman"), lsePath: "/kalman-filter/", name: "Kalman filter" },
  {
    home: lab("garch"),
    lsePath: "/machine-learning/time-series/arima-garch/",
    name: "ARIMA and GARCH",
  },
  {
    home: lab("stationarity"),
    lsePath: "/machine-learning/time-series/stationarity/",
    name: "Stationarity test",
  },
  {
    home: lab("walk-forward"),
    lsePath: "/machine-learning/time-series/walk-forward/",
    name: "Walk-forward analysis",
  },
  {
    home: lab("options"),
    lsePath: "/options/learn/foundations/moneyness-and-time-value/",
    name: "Moneyness, intrinsic and time value",
  },
  {
    home: lab("parity"),
    lsePath: "/options/learn/foundations/put-call-parity/",
    name: "Put-call parity",
  },
  {
    home: lab("gamma-scalping"),
    lsePath: "/gamma-scalping/",
    name: "Gamma scalping",
  },
  {
    home: lab("market-making"),
    lsePath: "/market-making/avellaneda-stoikov/",
    name: "Avellaneda-Stoikov market making",
  },
  {
    home: lab("model-evaluation"),
    lsePath: "/machine-learning/core-concepts/model-evaluation/",
    name: "Model evaluation",
  },
  {
    home: page("/backtests"),
    lsePath: "/backtest/",
    name: "Strategy backtesting and manual replay",
  },
  {
    home: page("/instant-backtest"),
    lsePath: "/backtesting-free/",
    name: "Backtest metrics (equity, drawdown, Sharpe)",
  },
  { home: page("/charts"), lsePath: "/chart/", name: "Live charts" },
  { home: page("/markets"), lsePath: "/markets/", name: "Markets overview" },
  {
    home: page("/markets"),
    lsePath: "/market-overview/",
    name: "Cross-asset performance dashboard",
  },
  { home: page("/charts"), lsePath: "/stocks/", name: "Stock pages" },
  { home: page("/calendar"), lsePath: "/calendar/", name: "Economic calendar" },
  { home: page("/news"), lsePath: "/news/", name: "Financial news" },
  {
    home: page("/deep-value"),
    lsePath: "/stock-screener/",
    name: "Stock screener",
  },
  {
    home: page("/insider-clusters"),
    lsePath: "/insider-trading/",
    name: "Insider trading tracker",
  },
  {
    home: page("/flow"),
    lsePath: "/orderbook/",
    name: "Order book and L2 order flow",
  },
  {
    home: page("/charts"),
    lsePath: "/options/",
    name: "Options analysis and payoff diagrams",
  },
  {
    home: page("/academy"),
    lsePath: "/machine-learning/",
    name: "Machine-learning signals and education",
  },
  {
    home: page("/markets"),
    lsePath: "/macro-data/",
    name: "Macro data dashboard",
  },
  {
    home: gap(
      "No fundamentals feed is configured; needs a statements provider adapter."
    ),
    lsePath: "/financial-statements/",
    name: "Financial statements",
  },
  {
    home: gap("No dividend history feed is configured."),
    lsePath: "/dividend-history/",
    name: "Dividend history",
  },
  {
    home: gap("No sovereign yield-curve feed is configured."),
    lsePath: "/macro-data/government-yields/",
    name: "Government bond yields",
  },
  {
    home: gap("No cross-country macro series feed is configured."),
    lsePath: "/global-economic-heatmap/",
    name: "Global economic heatmap",
  },
  {
    home: gap("Needs an AIS vessel-position feed; none is configured."),
    lsePath: "/ship-tracking/",
    name: "Ship tracking",
  },
  {
    home: gap("LSE's own archive and API; Vertex keeps its own providers."),
    lsePath: "/data/",
    name: "Databank downloads and market data API",
  },
]);
