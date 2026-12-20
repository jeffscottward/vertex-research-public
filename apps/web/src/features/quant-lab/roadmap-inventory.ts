// What: Coverage inventory mapping every area and topic of the Quantitative Finance Roadmap
// (25 core topics across 7 areas + the multi-sleeve portfolio risk report capstone) to its
// interactive Quant Lab calculator, chart, and companion Vertex Research surface.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
import type { QuantLabSection } from "./inventory.ts";

export type RoadmapCoverageRow = Readonly<{
  area: string;
  chapter: string;
  topic: string;
  section: QuantLabSection;
  chartLabel: string;
  vertexCompanion: `/${string}`;
}>;

export const QUANT_ROADMAP_COVERAGE: readonly RoadmapCoverageRow[] =
  Object.freeze([
    {
      area: "1. Money & Time",
      chapter: "01",
      chartLabel: "Simple vs log compounding curve",
      section: "returns",
      topic: "Returns (simple vs log)",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "1. Money & Time",
      chapter: "02",
      chartLabel: "Nominal vs real compounding & discount curve",
      section: "time-value",
      topic: "Interest, discounting & present value",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "2. Chance",
      chapter: "03",
      chartLabel: "Law of Large Numbers convergence path",
      section: "expected-value",
      topic: "Expected value & long-run edge",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "2. Chance",
      chapter: "04",
      chartLabel: "Simulated random-walk paths",
      section: "random-walk",
      topic: "The random walk",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "2. Chance",
      chapter: "05",
      chartLabel: "Square-root-of-time ±1σ and ±2σ cone",
      section: "random-walk",
      topic: "The square root rule",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "2. Chance",
      chapter: "06",
      chartLabel: "Normal bell curve vs empirical histogram",
      section: "fat-tails",
      topic: "The bell curve (normal distribution)",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "3. Risk & Reward",
      chapter: "07",
      chartLabel: "Return volatility & equity curve",
      section: "ratios",
      topic: "Volatility",
      vertexCompanion: "/charts",
    },
    {
      area: "3. Risk & Reward",
      chapter: "08",
      chartLabel: "Strategy vs benchmark cumulative curve",
      section: "ratios",
      topic: "The Sharpe ratio",
      vertexCompanion: "/backtests",
    },
    {
      area: "3. Risk & Reward",
      chapter: "09",
      chartLabel: "Multi-volatility wealth erosion curves",
      section: "volatility-drag",
      topic: "Volatility drag",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "4. Mixing Investments",
      chapter: "10",
      chartLabel: "Pairwise correlation heatmap",
      section: "correlation",
      topic: "Correlation",
      vertexCompanion: "/markets",
    },
    {
      area: "4. Mixing Investments",
      chapter: "11",
      chartLabel: "N-asset volatility decay to systematic floor",
      section: "diversification",
      topic: "Diversification & systematic risk floor",
      vertexCompanion: "/risk-allocator",
    },
    {
      area: "4. Mixing Investments",
      chapter: "12",
      chartLabel: "Markowitz efficient frontier & CAL",
      section: "frontier",
      topic: "The efficient frontier",
      vertexCompanion: "/portfolio-combos",
    },
    {
      area: "4. Mixing Investments",
      chapter: "13",
      chartLabel: "Asset vs market scatter & OLS slope (β)",
      section: "capm-regression",
      topic: "Beta and the CAPM",
      vertexCompanion: "/markets",
    },
    {
      area: "5. Bets, Simulation & Bad Days",
      chapter: "14",
      chartLabel: "Kelly growth rate g(f) & overbetting cliff",
      section: "sizing",
      topic: "The Kelly criterion",
      vertexCompanion: "/risk-allocator",
    },
    {
      area: "5. Bets, Simulation & Bad Days",
      chapter: "15",
      chartLabel: "Monte Carlo P5-P95 percentile fan",
      section: "monte-carlo",
      topic: "Monte Carlo simulation",
      vertexCompanion: "/backtests",
    },
    {
      area: "5. Bets, Simulation & Bad Days",
      chapter: "16",
      chartLabel: "Student-t vs Normal tail overlay",
      section: "fat-tails",
      topic: "Fat tails",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "5. Bets, Simulation & Bad Days",
      chapter: "17",
      chartLabel: "Return distribution with VaR & ES tail region",
      section: "value-at-risk",
      topic: "Value at Risk & Expected Shortfall",
      vertexCompanion: "/risk-allocator",
    },
    {
      area: "6. Evidence from Data",
      chapter: "18",
      chartLabel: "Confidence interval error bar & t-distribution",
      section: "hypothesis-test",
      topic: "Confidence intervals",
      vertexCompanion: "/backtest-runs",
    },
    {
      area: "6. Evidence from Data",
      chapter: "19",
      chartLabel: "Two-sided t-test rejection curve & t=3 bar",
      section: "hypothesis-test",
      topic: "Hypothesis testing",
      vertexCompanion: "/backtest-runs",
    },
    {
      area: "6. Evidence from Data",
      chapter: "20",
      chartLabel: "OLS regression scatter & fitted line",
      section: "capm-regression",
      topic: "Linear regression",
      vertexCompanion: "/academy/c/quantfinancetogo",
    },
    {
      area: "6. Evidence from Data",
      chapter: "21",
      chartLabel: "ACF correlogram with ±1.96/√n bands",
      section: "autocorrelation",
      topic: "Autocorrelation & mean reversion",
      vertexCompanion: "/charts",
    },
    {
      area: "6. Evidence from Data",
      chapter: "22",
      chartLabel: "Expected max noise Sharpe vs trials curve",
      section: "overfitting",
      topic: "Backtesting & overfitting (DSR)",
      vertexCompanion: "/backtest-sweeps",
    },
    {
      area: "7. Pricing",
      chapter: "23",
      chartLabel: "Bond price-yield convexity + live US Treasury curve",
      section: "bond-pricing",
      topic: "Bonds, yields & the yield curve",
      vertexCompanion: "/macro",
    },
    {
      area: "7. Pricing",
      chapter: "24",
      chartLabel: "Forward term structure & carry parity",
      section: "forward-pricing",
      topic: "Forwards & the law of one price",
      vertexCompanion: "/markets",
    },
    {
      area: "7. Pricing",
      chapter: "25",
      chartLabel: "CRR binomial price lattice & BSM convergence",
      section: "binomial-tree",
      topic: "The binomial option pricing tree",
      vertexCompanion: "/charts",
    },
    {
      area: "Capstone",
      chapter: "Project",
      chartLabel: "Capped frontier, sleeve error bars & fat-tail MC fan",
      section: "roadmap-report",
      topic:
        "Multi-sleeve portfolio optimizer & risk report (defined-risk only)",
      vertexCompanion: "/quant-lab",
    },
  ]);
