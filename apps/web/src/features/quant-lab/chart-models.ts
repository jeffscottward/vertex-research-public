// What: Pure chart view-model builders for every Quant Lab calculator (33 calculators across
// Foundations, Risk & Portfolio, Statistics & Validation, and Pricing & Derivatives).
// Used by: apps/web/src/components/portal/quant-lab-charts.tsx.
import {
  computeQuantRoadmapRiskReport,
  QuantRoadmapRiskReportInputSchema,
} from "@darkfactory/api";

import {
  type FieldValues,
  readNumber,
  readPercentPointsSeries,
  readSeries,
} from "./calculators.ts";
import { hestonSurface } from "./heston.ts";
import type { QuantLabSection } from "./inventory.ts";
import { avellanedaStoikov, classificationMetrics } from "./models.ts";
import { blackScholes, gammaScalping, putCallParity } from "./options.ts";
import {
  deltaNeutralHedgeAnalysis,
  earningsIvCrushAnalysis,
  optionScalingPlanAnalysis,
  pmccDiagonalAnalysis,
  vixTailHedgeComparison,
} from "./options-desk.ts";
import {
  correlationMatrix,
  efficientFrontier,
  riskParity,
} from "./portfolio.ts";
import {
  drawdownAnalysis,
  positionSizing,
  riskAdjustedReturns,
  valueAtRisk,
} from "./risk.ts";
import {
  expectedValueAnalysis,
  fatTailsAnalysis,
  randomWalkAnalysis,
  returnsAnalysis,
  timeValueAnalysis,
  volatilityDragAnalysis,
} from "./roadmap-foundations.ts";
import {
  autocorrelationMeanReversion,
  backtestOverfittingAnalysis,
  capmRegressionAnalysis,
  confidenceHypothesisAnalysis,
  diversificationAnalysis,
  monteCarloPortfolio,
} from "./roadmap-inference.ts";
import {
  type BinomialNode,
  binomialOptionTree,
  bondPricingAnalysis,
  forwardPricingAnalysis,
} from "./roadmap-pricing.ts";
import { at, mean, normalPdf, stdev } from "./stats.ts";
import {
  dickeyFuller,
  fitGarch,
  kalmanFilter,
  walkForwardWindows,
} from "./timeseries.ts";

export type ChartToken =
  | "chart-1"
  | "chart-2"
  | "chart-3"
  | "chart-4"
  | "chart-5"
  | "info"
  | "success"
  | "warning"
  | "destructive"
  | "muted";

export type ChartPoint = Readonly<{ x: number; y: number }>;

export type LineSeries = Readonly<{
  label: string;
  token: ChartToken;
  dashed?: boolean;
  area?: boolean;
  points: readonly ChartPoint[];
}>;

export type ReferenceLine = Readonly<{
  label: string;
  axis: "x" | "y";
  value: number;
  token: ChartToken;
}>;

export type HighlightPoint = Readonly<{
  label: string;
  x: number;
  y: number;
  token: ChartToken;
}>;

export type MultiLineChartModel = Readonly<{
  kind: "multi-line";
  title: string;
  subtitle: string;
  ariaLabel: string;
  xLabel: string;
  yLabel: string;
  series: readonly LineSeries[];
  references: readonly ReferenceLine[];
  highlights: readonly HighlightPoint[];
}>;

export type FanChartModel = Readonly<{
  kind: "fan";
  title: string;
  subtitle: string;
  ariaLabel: string;
  xLabel: string;
  yLabel: string;
  steps: readonly number[];
  outerLow: readonly number[];
  outerHigh: readonly number[];
  innerLow: readonly number[];
  innerHigh: readonly number[];
  median: readonly number[];
  samplePaths: readonly (readonly number[])[];
  baselineValue: number;
  baselineLabel: string;
}>;

export type DistributionChartModel = Readonly<{
  kind: "distribution";
  title: string;
  subtitle: string;
  ariaLabel: string;
  xLabel: string;
  bars: readonly Readonly<{
    x0: number;
    x1: number;
    height: number;
    tail: boolean;
  }>[];
  curves: readonly LineSeries[];
  cutoffs: readonly Readonly<{ label: string; x: number; token: ChartToken }>[];
}>;

export type ScatterChartModel = Readonly<{
  kind: "scatter";
  title: string;
  subtitle: string;
  ariaLabel: string;
  xLabel: string;
  yLabel: string;
  cloud: readonly ChartPoint[];
  curve: readonly ChartPoint[];
  curveLabel: string;
  highlights: readonly HighlightPoint[];
}>;

export type BarChartModel = Readonly<{
  kind: "bars";
  title: string;
  subtitle: string;
  ariaLabel: string;
  yLabel: string;
  items: readonly Readonly<{
    label: string;
    value: number;
    secondaryValue?: number;
    token: ChartToken;
  }>[];
  primaryLegend: string;
  secondaryLegend?: string;
  band?: number;
}>;

export type HeatmapCell = Readonly<{
  value: number;
  display: string;
  tone: "pos" | "neg" | "neutral";
}>;

export type HeatmapChartModel = Readonly<{
  kind: "heatmap";
  title: string;
  subtitle: string;
  ariaLabel: string;
  rowLabels: readonly string[];
  colLabels: readonly string[];
  cells: readonly (readonly HeatmapCell[])[];
}>;

export type BinomialTreeChartModel = Readonly<{
  kind: "binomial-tree";
  title: string;
  subtitle: string;
  ariaLabel: string;
  depth: number;
  nodes: readonly BinomialNode[];
  convergenceLabel: string;
}>;

export type QuantLabChartModel =
  | MultiLineChartModel
  | FanChartModel
  | DistributionChartModel
  | ScatterChartModel
  | BarChartModel
  | HeatmapChartModel
  | BinomialTreeChartModel;

const pct = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`;

const buildHistogramBars = (
  values: readonly number[],
  bins: number,
  tailCutoffX?: number
) => {
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(1e-9, maxVal - minVal);
  const width = span / bins;
  const counts = Array.from({ length: bins }, () => 0);
  for (const val of values) {
    const idx = Math.min(bins - 1, Math.floor(((val - minVal) / span) * bins));
    counts[idx] = at(counts, idx) + 1;
  }
  const total = values.length * width;
  return counts.map((count, i) => {
    const x0 = minVal + i * width;
    const x1 = x0 + width;
    return {
      height: count / total,
      tail: tailCutoffX !== undefined && x0 + width * 0.5 <= tailCutoffX,
      x0,
      x1,
    };
  });
};

const readAssets = (v: FieldValues) => [
  readSeries(v, "a", "Asset A returns"),
  readSeries(v, "b", "Asset B returns"),
  readSeries(v, "c", "Asset C returns"),
];

const readOption = (v: FieldValues) => ({
  dividendYield: readNumber(v, "dividend", "Dividend yield"),
  rate: readNumber(v, "rate", "Risk-free rate"),
  spot: readNumber(v, "spot", "Spot"),
  strike: readNumber(v, "strike", "Strike"),
  volatility: readNumber(v, "vol", "Implied volatility"),
  years: readNumber(v, "days", "Days to expiry") / 365,
});

const buildFoundationsChart = (
  section: QuantLabSection,
  v: FieldValues
): QuantLabChartModel | null => {
  if (section === "returns") {
    const r = returnsAnalysis(readSeries(v, "prices", "Prices"));
    return {
      ariaLabel: "Simple vs log compounding return curve",
      highlights: [],
      kind: "multi-line",
      references: [
        { axis: "y", label: "Start (1.0)", token: "muted", value: 1 },
      ],
      series: [
        {
          area: true,
          label: "Compounded growth",
          points: r.growthPath.map((y, x) => ({ x, y })),
          token: "chart-1",
        },
        {
          dashed: true,
          label: "Arithmetic sum (1 + Σr)",
          points: r.arithmeticPath.map((y, x) => ({ x, y })),
          token: "chart-2",
        },
      ],
      subtitle: `Compounded ${pct(r.compoundedReturn, 2)} vs sum ${pct(r.arithmeticSumSimple, 2)}`,
      title: "Compounded growth vs arithmetic return sum",
      xLabel: "Period",
      yLabel: "Multiple",
    };
  }
  if (section === "time-value") {
    const r = timeValueAnalysis({
      annualRate: readNumber(v, "rate", "Annual rate"),
      compoundsPerYear: readNumber(v, "compounds", "Compounding per year"),
      inflationRate: readNumber(v, "inflation", "Inflation rate"),
      principal: readNumber(v, "principal", "Principal"),
      years: readNumber(v, "years", "Years"),
    });
    return {
      ariaLabel: "Nominal vs real compounding growth curve",
      highlights: [],
      kind: "multi-line",
      references: [],
      series: [
        {
          area: true,
          label: "Nominal future value",
          points: r.schedule.map((p) => ({
            x: p.year,
            y: p.nominalFutureValue,
          })),
          token: "chart-1",
        },
        {
          dashed: true,
          label: "Real (inflation-adjusted)",
          points: r.schedule.map((p) => ({ x: p.year, y: p.realFutureValue })),
          token: "chart-2",
        },
      ],
      subtitle: `EAR ${pct(r.effectiveAnnualRate, 2)} · Real ${pct(r.realAnnualRate, 2)}`,
      title: "Nominal vs real compounding trajectory",
      xLabel: "Years",
      yLabel: "Value",
    };
  }
  if (section === "expected-value") {
    const r = expectedValueAnalysis({
      lossPayoff: readNumber(v, "loss", "Loss size"),
      seed: readNumber(v, "seed", "Random seed"),
      trials: readNumber(v, "trials", "Trials"),
      winPayoff: readNumber(v, "win", "Win payoff"),
      winProbability: readNumber(v, "prob", "Win probability"),
    });
    const stride = Math.max(1, Math.floor(r.runningAverages.length / 80));
    const sampled: ChartPoint[] = [];
    for (let i = 0; i < r.runningAverages.length; i += stride) {
      sampled.push({ x: i + 1, y: at(r.runningAverages, i) });
    }
    return {
      ariaLabel: "Law of Large Numbers convergence chart",
      highlights: [],
      kind: "multi-line",
      references: [
        {
          axis: "y",
          label: `EV ${r.expectedValue.toFixed(3)}`,
          token: "success",
          value: r.expectedValue,
        },
      ],
      series: [
        {
          label: "Running sample average",
          points: sampled,
          token: "info",
        },
      ],
      subtitle: `Break-even win rate ${pct(r.breakEvenWinRate, 1)} · Sample mean ${r.sampleMean.toFixed(3)}`,
      title: "Law of Large Numbers convergence",
      xLabel: "Trial",
      yLabel: "Average payoff",
    };
  }
  if (section === "random-walk") {
    const r = randomWalkAnalysis({
      driftPerStep: readNumber(v, "drift", "Drift per step"),
      paths: readNumber(v, "paths", "Sample paths"),
      seed: readNumber(v, "seed", "Random seed"),
      startPrice: readNumber(v, "start", "Start price"),
      steps: readNumber(v, "steps", "Steps"),
      stepVolatility: readNumber(v, "vol", "Step volatility"),
    });
    return {
      ariaLabel: "Random walk paths and square root of time cone",
      baselineLabel: "Start",
      baselineValue: at(r.meanLine, 0),
      innerHigh: r.upperOneSigma,
      innerLow: r.lowerOneSigma,
      kind: "fan",
      median: r.meanLine,
      outerHigh: r.upperTwoSigma,
      outerLow: r.lowerTwoSigma,
      samplePaths: r.paths,
      steps: r.meanLine.map((_, i) => i),
      subtitle: `Terminal 1σ spread ${pct(r.terminalSpreadOneSigma, 1)} · 252-step vol ${pct(r.horizonVol252, 1)}`,
      title: "Random walk paths and ±1σ / ±2σ √t cone",
      xLabel: "Step",
      yLabel: "Price",
    };
  }
  if (section === "volatility-drag") {
    const r = volatilityDragAnalysis({
      arithmeticMean: readNumber(v, "mean", "Arithmetic annual return"),
      volatility: readNumber(v, "vol", "Annual volatility"),
      years: readNumber(v, "years", "Horizon (years)"),
    });
    const tokens: readonly ChartToken[] = [
      "muted",
      "success",
      "chart-1",
      "destructive",
    ];
    return {
      ariaLabel: "Volatility drag compounding curves across volatility regimes",
      highlights: [],
      kind: "multi-line",
      references: [],
      series: r.curves.map((c, idx) => ({
        dashed: idx === 0,
        label: `${c.label} (${pct(c.cagr, 1)})`,
        points: c.points.map((y, x) => ({ x, y })),
        token: tokens[idx] as ChartToken,
      })),
      subtitle: `Annual drag ${pct(r.annualDrag, 2)} · Lost multiple ${r.wealthLostToDrag.toFixed(2)}×`,
      title: "Compounded wealth erosion from volatility drag",
      xLabel: "Step",
      yLabel: "Wealth multiple",
    };
  }
  if (section === "fat-tails") {
    const df = readNumber(v, "df", "Student-t degrees of freedom");
    const r = fatTailsAnalysis(readSeries(v, "returns", "Period returns"), df);
    return {
      ariaLabel: "Normal bell curve vs Student-t fat tails distribution chart",
      bars: buildHistogramBars(r.zScores, 10, -2),
      curves: [
        {
          dashed: true,
          label: "Normal bell curve",
          points: r.densityCurve.map((p) => ({ x: p.z, y: p.normalPdf })),
          token: "muted",
        },
        {
          area: true,
          label: `Student-t (ν=${df})`,
          points: r.densityCurve.map((p) => ({ x: p.z, y: p.studentTPdf })),
          token: "destructive",
        },
      ],
      cutoffs: [
        { label: "-3σ", token: "destructive", x: -3 },
        { label: "+3σ", token: "warning", x: 3 },
      ],
      kind: "distribution",
      subtitle: `Excess kurtosis ${r.excessKurtosis.toFixed(2)} · 3σ tail multiplier ${r.tailRiskMultiplier3Sigma.toFixed(2)}×`,
      title: "Standardized returns: Normal vs Student-t fat tails",
      xLabel: "Standard deviations (z)",
    };
  }
  return null;
};

const buildRiskPortfolioChart = (
  section: QuantLabSection,
  v: FieldValues
): QuantLabChartModel | null => {
  if (section === "value-at-risk") {
    const returns = readSeries(v, "returns", "Daily returns");
    const horizonDays = readNumber(v, "horizon", "Horizon");
    const report = valueAtRisk({
      confidence: readNumber(v, "confidence", "Confidence"),
      horizonDays,
      returns,
      seed: readNumber(v, "seed", "Random seed"),
      simulations: readNumber(v, "simulations", "Monte Carlo paths"),
    });
    const horizonSeries: number[] =
      horizonDays === 1
        ? returns
        : Array.from({ length: returns.length - horizonDays + 1 }, (_, i) =>
            returns.slice(i, i + horizonDays).reduce((a, b) => a + b, 0)
          );
    const varCut = -report.historical.valueAtRisk;
    const esCut = -report.historical.expectedShortfall;
    return {
      ariaLabel:
        "Value at Risk and Expected Shortfall return distribution chart",
      bars: buildHistogramBars(horizonSeries, 10, varCut),
      curves: [],
      cutoffs: [
        {
          label: `VaR ${pct(report.historical.valueAtRisk, 2)}`,
          token: "warning",
          x: varCut,
        },
        {
          label: `ES ${pct(report.historical.expectedShortfall, 2)}`,
          token: "destructive",
          x: esCut,
        },
      ],
      kind: "distribution",
      subtitle: `n=${horizonSeries.length} (${horizonDays}d) · Parametric VaR ${pct(report.parametric.valueAtRisk, 2)} · MC VaR ${pct(report.monteCarlo.valueAtRisk, 2)}`,
      title: "Return distribution with VaR and Expected Shortfall tail",
      xLabel: `${horizonDays}-day return`,
    };
  }
  if (section === "drawdown") {
    const r = drawdownAnalysis(readSeries(v, "returns", "Period returns"));
    return {
      ariaLabel: "Drawdown underwater curve chart",
      highlights: [
        {
          label: `Max DD ${pct(r.maxDrawdown, 1)}`,
          token: "destructive",
          x: r.troughIndex,
          y: -r.maxDrawdown * 100,
        },
      ],
      kind: "multi-line",
      references: [{ axis: "y", label: "0% peak", token: "muted", value: 0 }],
      series: [
        {
          area: true,
          label: "Drawdown (%)",
          points: r.underwater.map((d, x) => ({ x, y: d * 100 })),
          token: "destructive",
        },
      ],
      subtitle: `Peak ${r.peakIndex} → Trough ${r.troughIndex} · Longest underwater ${r.longestDurationPoints} pts`,
      title: "Underwater drawdown curve",
      xLabel: "Period",
      yLabel: "Drawdown (%)",
    };
  }
  if (section === "ratios") {
    const strat = readSeries(v, "returns", "Strategy returns");
    const bench = readSeries(v, "benchmark", "Benchmark returns");
    const r = riskAdjustedReturns(strat, {
      benchmark: bench,
      periodsPerYear: readNumber(v, "periods", "Periods per year"),
      riskFree: readNumber(v, "rf", "Risk-free rate"),
    });
    const toEq = (xs: readonly number[]) => {
      let eq = 1;
      const out: ChartPoint[] = [{ x: 0, y: 1 }];
      for (let i = 0; i < xs.length; i += 1) {
        eq *= 1 + at(xs, i);
        out.push({ x: i + 1, y: eq });
      }
      return out;
    };
    return {
      ariaLabel: "Strategy vs benchmark cumulative equity chart",
      highlights: [],
      kind: "multi-line",
      references: [{ axis: "y", label: "1.0×", token: "muted", value: 1 }],
      series: [
        {
          area: true,
          label: "Strategy",
          points: toEq(strat),
          token: "chart-1",
        },
        {
          dashed: true,
          label: "Benchmark",
          points: toEq(bench),
          token: "chart-2",
        },
      ],
      subtitle: `Sharpe ${r.sharpe.toFixed(2)} · Sortino ${r.sortino.toFixed(2)} · Calmar ${r.calmar.toFixed(2)}`,
      title: "Cumulative strategy vs benchmark growth",
      xLabel: "Period",
      yLabel: "Equity multiple",
    };
  }
  if (section === "sizing") {
    const win = readNumber(v, "win", "Win rate");
    const payoff = readNumber(v, "payoff", "Payoff ratio");
    const r = positionSizing({
      assetVolatility: readNumber(v, "assetVol", "Asset volatility"),
      kellyFraction: readNumber(v, "fraction", "Kelly fraction"),
      payoffRatio: payoff,
      riskPerTrade: readNumber(v, "risk", "Risk per trade"),
      stopDistance: readNumber(v, "stop", "Stop distance"),
      targetVolatility: readNumber(v, "target", "Target volatility"),
      winRate: win,
    });
    const maxF = Math.min(0.95, Math.max(0.35, r.fullKelly * 2.3));
    const points: ChartPoint[] = [];
    for (let i = 0; i <= 40; i += 1) {
      const f = (maxF * i) / 40;
      const g =
        win * Math.log(Math.max(1e-6, 1 + f * payoff)) +
        (1 - win) * Math.log(Math.max(1e-6, 1 - f));
      points.push({ x: f * 100, y: g * 100 });
    }
    const growthAt = (f: number) =>
      (win * Math.log(Math.max(1e-6, 1 + f * payoff)) +
        (1 - win) * Math.log(Math.max(1e-6, 1 - f))) *
      100;
    return {
      ariaLabel: "Kelly criterion expected log-growth curve",
      highlights: [
        {
          label: `Full Kelly ${pct(r.fullKelly, 1)}`,
          token: "success",
          x: r.fullKelly * 100,
          y: growthAt(r.fullKelly),
        },
        {
          label: `Fractional ${pct(r.fractionalKelly, 1)}`,
          token: "info",
          x: r.fractionalKelly * 100,
          y: growthAt(r.fractionalKelly),
        },
      ],
      kind: "multi-line",
      references: [
        { axis: "y", label: "0% growth", token: "destructive", value: 0 },
      ],
      series: [
        {
          area: true,
          label: "Log growth rate g(f) %",
          points,
          token: "chart-1",
        },
      ],
      subtitle: `Edge ${r.edge.toFixed(3)} · Betting past 2× Kelly destroys long-run wealth`,
      title: "Kelly log-growth curve vs bet fraction",
      xLabel: "Bet fraction (%)",
      yLabel: "Expected log growth (%)",
    };
  }
  if (section === "correlation") {
    const m = correlationMatrix(readAssets(v));
    const labels = ["Asset A", "Asset B", "Asset C"];
    return {
      ariaLabel: "Pairwise correlation matrix heatmap",
      cells: m.map((rowVals) =>
        rowVals.map((val) => ({
          display: val.toFixed(2),
          tone: val >= 0.25 ? "pos" : val <= -0.25 ? "neg" : "neutral",
          value: val,
        }))
      ),
      colLabels: labels,
      kind: "heatmap",
      rowLabels: labels,
      subtitle: "Pearson correlation from −1.00 (hedge) to +1.00 (co-moving)",
      title: "Pairwise correlation heatmap",
    };
  }
  if (section === "diversification") {
    const r = diversificationAnalysis({
      averageCorrelation: readNumber(v, "corr", "Average pairwise correlation"),
      maxAssets: readNumber(v, "maxAssets", "Maximum sleeves"),
      singleAssetVol: readNumber(v, "vol", "Single-sleeve annual vol"),
    });
    return {
      ariaLabel: "Diversification portfolio volatility decay curve",
      highlights: [],
      kind: "multi-line",
      references: [
        {
          axis: "y",
          label: `Systematic floor ${pct(r.systematicFloorVol, 1)}`,
          token: "destructive",
          value: r.systematicFloorVol * 100,
        },
      ],
      series: [
        {
          area: true,
          label: "Portfolio volatility (%)",
          points: r.curve.map((p) => ({
            x: p.assets,
            y: p.portfolioVolatility * 100,
          })),
          token: "chart-1",
        },
      ],
      subtitle: `Max reduction ${pct(r.maxReductionFraction, 1)} · 10-sleeve vol ${pct(r.volAt10Assets, 1)}`,
      title: "Volatility decay toward the systematic risk floor",
      xLabel: "Number of sleeves (N)",
      yLabel: "Annual vol (%)",
    };
  }
  if (section === "frontier") {
    const r = efficientFrontier(readAssets(v), {
      buckets: 12,
      periodsPerYear: 252,
      riskFree: readNumber(v, "rf", "Risk-free rate"),
      samples: readNumber(v, "samples", "Portfolios sampled"),
      seed: readNumber(v, "seed", "Random seed"),
    });
    return {
      ariaLabel: "Markowitz efficient frontier scatter and curve chart",
      cloud: r.frontier.map((p) => ({
        x: p.annualVolatility * 100,
        y: p.annualReturn * 100,
      })),
      curve: r.frontier.map((p) => ({
        x: p.annualVolatility * 100,
        y: p.annualReturn * 100,
      })),
      curveLabel: "Efficient frontier",
      highlights: [
        {
          label: `Min Vol (${pct(r.minimumVariance.annualVolatility, 1)})`,
          token: "info",
          x: r.minimumVariance.annualVolatility * 100,
          y: r.minimumVariance.annualReturn * 100,
        },
        {
          label: `Max Sharpe (${r.maximumSharpe.sharpe.toFixed(2)})`,
          token: "success",
          x: r.maximumSharpe.annualVolatility * 100,
          y: r.maximumSharpe.annualReturn * 100,
        },
      ],
      kind: "scatter",
      subtitle: `${r.frontier.length} frontier portfolios · Min-vol & Max-Sharpe highlighted`,
      title: "Markowitz efficient frontier",
      xLabel: "Annual volatility (%)",
      yLabel: "Annual return (%)",
    };
  }
  if (section === "risk-parity") {
    const r = riskParity(readAssets(v));
    const names = ["Asset A", "Asset B", "Asset C"];
    return {
      ariaLabel: "Risk parity capital weights vs risk shares chart",
      items: names.map((label, i) => ({
        label,
        secondaryValue: at(r.riskContributions, i) * 100,
        token: "chart-1",
        value: at(r.equalRiskContribution, i) * 100,
      })),
      kind: "bars",
      primaryLegend: "ERC capital weight (%)",
      secondaryLegend: "Risk contribution (%)",
      subtitle:
        "Equal risk contribution equalizes each sleeve's share of total risk",
      title: "Risk parity weights vs risk contribution",
      yLabel: "Percent (%)",
    };
  }
  if (section === "capm-regression") {
    const r = capmRegressionAnalysis({
      assetReturns: readSeries(v, "asset", "Sleeve returns"),
      marketReturns: readSeries(v, "market", "Market benchmark returns"),
      periodsPerYear: readNumber(v, "periods", "Periods per year"),
      riskFreeAnnual: readNumber(v, "rf", "Risk-free rate (annual)"),
    });
    const xs = r.points.map((p) => p.market);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    return {
      ariaLabel: "CAPM and OLS linear regression scatter plot",
      cloud: r.points.map((p) => ({ x: p.market * 100, y: p.asset * 100 })),
      curve: [
        { x: minX * 100, y: (r.alphaPeriod + r.beta * minX) * 100 },
        { x: maxX * 100, y: (r.alphaPeriod + r.beta * maxX) * 100 },
      ],
      curveLabel: `OLS fit (β=${r.beta.toFixed(2)})`,
      highlights: [],
      kind: "scatter",
      subtitle: `R² ${pct(r.rSquared, 1)} · Jensen α ${pct(r.jensensAlphaAnnual, 2)} · t(β) ${r.tStatBeta.toFixed(2)}`,
      title: "Sleeve vs market return regression (CAPM)",
      xLabel: "Market return (%)",
      yLabel: "Sleeve return (%)",
    };
  }
  if (section === "monte-carlo") {
    const r = monteCarloPortfolio({
      annualReturn: readNumber(v, "mu", "Expected annual return"),
      annualVolatility: readNumber(v, "sigma", "Annual volatility"),
      degreesOfFreedom: readNumber(v, "df", "Tail degrees of freedom"),
      initialCapital: readNumber(v, "capital", "Starting capital"),
      paths: readNumber(v, "paths", "Simulated paths"),
      seed: readNumber(v, "seed", "Random seed"),
      stepsPerYear: readNumber(v, "steps", "Steps per year"),
      years: readNumber(v, "years", "Horizon (years)"),
    });
    return {
      ariaLabel: "Monte Carlo portfolio percentile fan chart",
      baselineLabel: "Start capital",
      baselineValue: r.initialCapital,
      innerHigh: r.fan.map((p) => p.p75),
      innerLow: r.fan.map((p) => p.p25),
      kind: "fan",
      median: r.fan.map((p) => p.p50),
      outerHigh: r.fan.map((p) => p.p95),
      outerLow: r.fan.map((p) => p.p5),
      samplePaths: r.samplePaths,
      steps: r.fan.map((p) => p.step),
      subtitle: `Median ${r.medianTerminal.toFixed(0)} · P5 ${r.p5Terminal.toFixed(0)} · Loss prob ${pct(r.lossProbability, 1)}`,
      title: "Monte Carlo P5–P95 wealth fan",
      xLabel: "Step",
      yLabel: "Portfolio value",
    };
  }
  if (section === "roadmap-report") {
    const parsed = QuantRoadmapRiskReportInputSchema.safeParse({
      confidence: readNumber(v, "confidence", "VaR confidence"),
      horizonPeriods: readNumber(v, "horizon", "Horizon periods"),
      maxWeight: readNumber(v, "maxWeight", "Max sleeve weight"),
      periodsPerYear: readNumber(v, "periods", "Periods per year"),
      riskFreeAnnual: readNumber(v, "rf", "Risk-free rate"),
      seed: readNumber(v, "seed", "Random seed"),
      simulations: readNumber(v, "simulations", "Monte Carlo scenarios"),
      sleeves: [
        { name: "Sleeve A", returns: readSeries(v, "a", "Sleeve A returns") },
        { name: "Sleeve B", returns: readSeries(v, "b", "Sleeve B returns") },
        { name: "Sleeve C", returns: readSeries(v, "c", "Sleeve C returns") },
      ],
      tailDf: readNumber(v, "df", "Student-t degrees of freedom"),
    });
    if (!parsed.success) return null;
    const report = computeQuantRoadmapRiskReport(parsed.data);
    return {
      ariaLabel: "Multi-sleeve Student-t Monte Carlo fan chart",
      baselineLabel: "1.0× start",
      baselineValue: 1,
      innerHigh: report.monteCarlo.fanSteps.map((p) => p.p75),
      innerLow: report.monteCarlo.fanSteps.map((p) => p.p25),
      kind: "fan",
      median: report.monteCarlo.fanSteps.map((p) => p.p50),
      outerHigh: report.monteCarlo.fanSteps.map((p) => p.p95),
      outerLow: report.monteCarlo.fanSteps.map((p) => p.p5),
      samplePaths: [],
      steps: report.monteCarlo.fanSteps.map((p) => p.step),
      subtitle: `Capped max-Sharpe (${report.maxSharpe.sharpe.toFixed(2)}) · Student-t VaR ${pct(report.monteCarlo.studentTVar, 1)} vs Normal ${pct(report.monteCarlo.normalVar, 1)}`,
      title: "Capstone portfolio Student-t wealth fan (defined-risk sleeves)",
      xLabel: "Horizon period",
      yLabel: "Wealth multiple",
    };
  }
  return null;
};

const buildStatsValidationChart = (
  section: QuantLabSection,
  v: FieldValues
): QuantLabChartModel | null => {
  if (section === "hypothesis-test") {
    const conf = readNumber(v, "conf", "Confidence level");
    const r = confidenceHypothesisAnalysis({
      confidenceLevel: conf,
      nullMeanAnnual: readNumber(v, "nullMean", "Null annual return"),
      periodsPerYear: readNumber(v, "periods", "Periods per year"),
      returns: readSeries(v, "returns", "Period returns"),
    });
    const curve: ChartPoint[] = [];
    const maxAbs = Math.max(4, Math.min(8, Math.abs(r.tStatistic) + 1));
    for (let i = -40; i <= 40; i += 2) {
      const z = (maxAbs * i) / 40;
      curve.push({ x: z, y: normalPdf(z) });
    }
    return {
      ariaLabel: "Hypothesis test t-statistic distribution chart",
      bars: [],
      curves: [
        {
          area: true,
          label: "Null distribution",
          points: curve,
          token: "info",
        },
      ],
      cutoffs: [
        {
          label: `−t (${(-r.criticalZ).toFixed(2)})`,
          token: "muted",
          x: -r.criticalZ,
        },
        {
          label: `+t (${r.criticalZ.toFixed(2)})`,
          token: "muted",
          x: r.criticalZ,
        },
        {
          label: `t = ${r.tStatistic.toFixed(2)}`,
          token: r.passesT3MultipleTesting ? "success" : "warning",
          x: Math.max(-maxAbs, Math.min(maxAbs, r.tStatistic)),
        },
      ],
      kind: "distribution",
      subtitle: `${(conf * 100).toFixed(0)}% CI ${pct(r.ciLow, 1)} to ${pct(r.ciHigh, 1)} · p = ${r.pValueTwoSided.toFixed(4)}`,
      title: "Hypothesis test statistic vs null distribution",
      xLabel: "t-statistic",
    };
  }
  if (section === "autocorrelation") {
    const r = autocorrelationMeanReversion({
      maxLag: readNumber(v, "maxLag", "Maximum lag"),
      series: readSeries(v, "series", "Series"),
    });
    return {
      ariaLabel: "Autocorrelation function correlogram chart",
      band: r.significanceBand,
      items: r.lags.map((item) => ({
        label: `L${item.lag}`,
        token:
          Math.abs(item.acf) > r.significanceBand
            ? item.acf < 0
              ? "info"
              : "warning"
            : "muted",
        value: item.acf,
      })),
      kind: "bars",
      primaryLegend: "Autocorrelation (ACF)",
      subtitle: `Lag-1 φ = ${r.lag1Phi.toFixed(3)} · 95% noise band ±${r.significanceBand.toFixed(3)}`,
      title: "Autocorrelation correlogram (ACF)",
      yLabel: "Correlation",
    };
  }
  if (section === "overfitting") {
    const r = backtestOverfittingAnalysis({
      excessKurtosis: readNumber(v, "kurt", "Excess kurtosis"),
      inSampleSharpe: readNumber(v, "isSharpe", "In-sample Sharpe"),
      observations: readNumber(v, "obs", "Daily observations"),
      outOfSampleSharpe: readNumber(v, "oosSharpe", "Out-of-sample Sharpe"),
      skewness: readNumber(v, "skew", "Return skewness"),
      trialsTested: readNumber(v, "trials", "Independent trials tested"),
    });
    const trialsTested = readNumber(v, "trials", "Independent trials tested");
    return {
      ariaLabel: "Backtest overfitting expected noise Sharpe vs trials chart",
      highlights: [
        {
          label: `Tested N=${trialsTested}`,
          token: "destructive",
          x: trialsTested,
          y: r.expectedMaxNoiseSharpe,
        },
      ],
      kind: "multi-line",
      references: [
        {
          axis: "y",
          label: `IS ${r.inSampleSharpe.toFixed(2)}`,
          token: "chart-1",
          value: r.inSampleSharpe,
        },
        {
          axis: "y",
          label: `OOS ${r.outOfSampleSharpe.toFixed(2)}`,
          token: "success",
          value: r.outOfSampleSharpe,
        },
      ],
      series: [
        {
          area: true,
          label: "Expected max noise Sharpe",
          points: r.noiseCurve.map((p) => ({
            x: p.trials,
            y: p.expectedNoiseSharpe,
          })),
          token: "destructive",
        },
      ],
      subtitle: `DSR prob ${pct(r.deflatedSharpeProbability, 1)} · IS→OOS decay ${pct(r.sharpeDecayFraction, 1)}`,
      title: "Multiple-testing noise hurdle vs trials searched",
      xLabel: "Independent trials (N)",
      yLabel: "Annualised Sharpe",
    };
  }
  if (section === "kalman") {
    const prices = readSeries(v, "prices", "Prices");
    const r = kalmanFilter(prices, {
      measurementVariance: readNumber(v, "r", "Measurement variance"),
      processVariance: readNumber(v, "q", "Process variance"),
    });
    return {
      ariaLabel: "Kalman filter observed vs smoothed series chart",
      highlights: [],
      kind: "multi-line",
      references: [],
      series: [
        {
          dashed: true,
          label: "Observed price",
          points: prices.map((y, x) => ({ x, y })),
          token: "muted",
        },
        {
          label: "Kalman estimate",
          points: r.estimates.map((y, x) => ({ x, y })),
          token: "chart-1",
        },
      ],
      subtitle: `Final gain ${at(r.gains, r.gains.length - 1).toFixed(3)} · Estimate var ${r.finalVariance.toFixed(4)}`,
      title: "Kalman smoothed estimate vs noisy prices",
      xLabel: "Step",
      yLabel: "Price",
    };
  }
  if (section === "garch") {
    const returns = readSeries(v, "returns", "Daily returns");
    const g = fitGarch(returns, readNumber(v, "steps", "Forecast steps"));
    const histVol = stdev(returns) * 100;
    const lrVol = Math.sqrt(g.longRunVariance) * 100;
    return {
      ariaLabel: "GARCH volatility forecast curve",
      highlights: [],
      kind: "multi-line",
      references: [
        {
          axis: "y",
          label: `Long-run ${lrVol.toFixed(2)}%`,
          token: "muted",
          value: lrVol,
        },
      ],
      series: [
        {
          area: true,
          label: "Forecast daily vol (%)",
          points: [
            { x: 0, y: histVol },
            ...g.forecastVariance.map((vr, i) => ({
              x: i + 1,
              y: Math.sqrt(vr) * 100,
            })),
          ],
          token: "warning",
        },
      ],
      subtitle: `α ${g.alpha.toFixed(2)} · β ${g.beta.toFixed(2)} · Sample vol ${histVol.toFixed(2)}%`,
      title: "GARCH(1,1) multi-step volatility forecast",
      xLabel: "Forecast step",
      yLabel: "Daily vol (%)",
    };
  }
  if (section === "stationarity") {
    const series = readSeries(v, "series", "Series");
    const r = dickeyFuller(series);
    const avg = mean(series);
    return {
      ariaLabel: "Stationarity series level chart",
      highlights: [],
      kind: "multi-line",
      references: [
        {
          axis: "y",
          label: `Mean ${avg.toFixed(2)}`,
          token: "muted",
          value: avg,
        },
      ],
      series: [
        {
          label: "Series",
          points: series.map((y, x) => ({ x, y })),
          token: r.stationaryAt5Percent ? "success" : "warning",
        },
      ],
      subtitle: `DF stat ${r.statistic.toFixed(2)} vs 5% critical ${r.criticalValues["5%"]}`,
      title: "Series level and Dickey-Fuller mean anchor",
      xLabel: "Observation",
      yLabel: "Value",
    };
  }
  if (section === "walk-forward") {
    const windows = walkForwardWindows({
      anchored: readNumber(v, "anchored", "Anchored") === 1,
      length: readNumber(v, "length", "Data points"),
      testSize: readNumber(v, "test", "Test size"),
      trainSize: readNumber(v, "train", "Train size"),
    });
    if (windows.length === 0) return null;
    const shown = windows.slice(0, 8);
    return {
      ariaLabel: "Walk-forward train and test fold size chart",
      items: shown.map((w) => ({
        label: `F${w.fold}`,
        secondaryValue: w.testEnd - w.testStart,
        token: "info",
        value: w.trainEnd - w.trainStart,
      })),
      kind: "bars",
      primaryLegend: "Train window (pts)",
      secondaryLegend: "Test window (pts)",
      subtitle: `${windows.length} total folds (${shown.length} shown)`,
      title: "Walk-forward train vs test windows",
      yLabel: "Data points",
    };
  }
  if (section === "model-evaluation") {
    const tp = readNumber(v, "tp", "True positives");
    const fp = readNumber(v, "fp", "False positives");
    const tn = readNumber(v, "tn", "True negatives");
    const fn = readNumber(v, "fn", "False negatives");
    const r = classificationMetrics({
      falseNegative: fn,
      falsePositive: fp,
      trueNegative: tn,
      truePositive: tp,
    });
    return {
      ariaLabel: "Model evaluation confusion matrix heatmap",
      cells: [
        [
          { display: `TP ${tp}`, tone: "pos", value: tp },
          { display: `FP ${fp}`, tone: "neg", value: fp },
        ],
        [
          { display: `FN ${fn}`, tone: "neg", value: fn },
          { display: `TN ${tn}`, tone: "pos", value: tn },
        ],
      ],
      colLabels: ["Actual Up", "Actual Down"],
      kind: "heatmap",
      rowLabels: ["Predicted Up", "Predicted Down"],
      subtitle: `Accuracy ${pct(r.accuracy, 1)} · F1 ${r.f1.toFixed(3)} · MCC ${r.mcc.toFixed(3)}`,
      title: "Direction model confusion matrix",
    };
  }
  return null;
};

const buildFixedIncomeAndTreeChart = (
  section: QuantLabSection,
  v: FieldValues
): QuantLabChartModel | null => {
  if (section === "bond-pricing") {
    const r = bondPricingAnalysis({
      couponRate: readNumber(v, "coupon", "Coupon rate"),
      faceValue: readNumber(v, "face", "Face value"),
      paymentsPerYear: readNumber(v, "freq", "Coupons per year"),
      years: readNumber(v, "years", "Years to maturity"),
      yieldRate: readNumber(v, "ytm", "Yield to maturity"),
      yieldShockBps: readNumber(v, "shock", "Yield shock (bps)"),
    });
    const ytm = readNumber(v, "ytm", "Yield to maturity");
    return {
      ariaLabel: "Bond price vs yield convexity curve",
      highlights: [
        {
          label: `Current (${pct(ytm, 2)})`,
          token: "success",
          x: ytm * 100,
          y: r.price,
        },
      ],
      kind: "multi-line",
      references: [],
      series: [
        {
          area: true,
          label: "Exact bond price",
          points: r.curve.map((p) => ({
            x: p.yieldRate * 100,
            y: p.exactPrice,
          })),
          token: "chart-1",
        },
        {
          dashed: true,
          label: "Duration linear tangent",
          points: r.curve.map((p) => ({
            x: p.yieldRate * 100,
            y: p.durationTangentPrice,
          })),
          token: "warning",
        },
      ],
      subtitle: `Mod duration ${r.modifiedDuration.toFixed(2)}y · Convexity ${r.convexity.toFixed(1)} · DV01 ${r.dv01.toFixed(3)}`,
      title: "Bond price–yield convexity vs linear duration",
      xLabel: "Yield to maturity (%)",
      yLabel: "Bond price",
    };
  }
  if (section === "forward-pricing") {
    const r = forwardPricingAnalysis({
      carryYield: readNumber(v, "carry", "Dividend or carry yield"),
      daysToExpiry: readNumber(v, "days", "Days to expiry"),
      observedForward: readNumber(v, "observed", "Observed forward price"),
      riskFreeRate: readNumber(v, "rate", "Risk-free rate (annual)"),
      spot: readNumber(v, "spot", "Spot price"),
      tolerance: readNumber(v, "tolerance", "Tolerance"),
    });
    const spot = readNumber(v, "spot", "Spot price");
    return {
      ariaLabel: "Forward fair value term structure curve",
      highlights: [
        {
          label: "Observed F",
          token: r.signal === "inside-tolerance" ? "success" : "destructive",
          x: readNumber(v, "days", "Days to expiry"),
          y: readNumber(v, "observed", "Observed forward price"),
        },
      ],
      kind: "multi-line",
      references: [
        { axis: "y", label: `Spot ${spot}`, token: "muted", value: spot },
      ],
      series: [
        {
          area: true,
          label: "Fair forward S·e^((r−q)T)",
          points: r.termCurve.map((p) => ({ x: p.days, y: p.fairForward })),
          token: "chart-1",
        },
      ],
      subtitle: `Fair ${r.fairForward.toFixed(2)} · Gap ${r.arbitrageGap.toFixed(3)} · Implied carry ${pct(r.impliedCarryAnnual, 2)}`,
      title: "No-arbitrage forward term structure",
      xLabel: "Days to expiry",
      yLabel: "Forward price",
    };
  }
  if (section === "binomial-tree") {
    const r = binomialOptionTree({
      daysToExpiry: readNumber(v, "days", "Days to expiry"),
      dividendYield: readNumber(v, "dividend", "Dividend yield"),
      rate: readNumber(v, "rate", "Risk-free rate"),
      spot: readNumber(v, "spot", "Spot"),
      steps: readNumber(v, "steps", "Tree steps"),
      strike: readNumber(v, "strike", "Strike"),
      volatility: readNumber(v, "vol", "Implied volatility"),
    });
    return {
      ariaLabel: "Cox-Ross-Rubinstein binomial option pricing lattice",
      convergenceLabel: `CRR ${r.europeanCall.toFixed(3)} vs BSM ${r.bsmCall.toFixed(3)} (err ${r.callErrorVsBsm.toFixed(4)}) · American put +${r.earlyExercisePutPremium.toFixed(3)}`,
      depth: r.latticeDepth,
      kind: "binomial-tree",
      nodes: r.latticeNodes,
      subtitle: `u=${r.upFactor.toFixed(3)} · d=${r.downFactor.toFixed(3)} · risk-neutral p=${r.riskNeutralProbability.toFixed(3)}`,
      title: `Binomial option lattice (${r.latticeDepth}-step visual preview)`,
    };
  }
  return null;
};

const buildPricingChart = (
  section: QuantLabSection,
  v: FieldValues
): QuantLabChartModel | null => {
  if (section === "options") {
    const opt = readOption(v);
    const center = blackScholes(opt);
    const callCurve: ChartPoint[] = [];
    const intrinsicCurve: ChartPoint[] = [];
    for (let i = 0; i <= 24; i += 1) {
      const s = opt.spot * (0.75 + (0.5 * i) / 24);
      callCurve.push({ x: s, y: blackScholes({ ...opt, spot: s }).call.price });
      intrinsicCurve.push({ x: s, y: Math.max(0, s - opt.strike) });
    }
    return {
      ariaLabel: "Black-Scholes call value vs expiry payoff curve",
      highlights: [
        {
          label: `Spot ${opt.spot}`,
          token: "success",
          x: opt.spot,
          y: center.call.price,
        },
      ],
      kind: "multi-line",
      references: [
        {
          axis: "x",
          label: `Strike ${opt.strike}`,
          token: "muted",
          value: opt.strike,
        },
      ],
      series: [
        {
          area: true,
          label: "BSM call price",
          points: callCurve,
          token: "chart-1",
        },
        {
          dashed: true,
          label: "Intrinsic payoff",
          points: intrinsicCurve,
          token: "muted",
        },
      ],
      subtitle: `Call ${center.call.price.toFixed(2)} (Δ ${center.call.delta.toFixed(2)}) · Put ${center.put.price.toFixed(2)}`,
      title: "Option price vs intrinsic value across spot",
      xLabel: "Underlying spot",
      yLabel: "Call value",
    };
  }
  if (section === "parity") {
    const r = putCallParity({
      callPrice: readNumber(v, "call", "Call price"),
      dividendYield: readNumber(v, "dividend", "Dividend yield"),
      putPrice: readNumber(v, "put", "Put price"),
      rate: readNumber(v, "rate", "Risk-free rate"),
      spot: readNumber(v, "spot", "Spot"),
      strike: readNumber(v, "strike", "Strike"),
      tolerance: readNumber(v, "tolerance", "Tolerance"),
      years: readNumber(v, "days", "Days to expiry") / 365,
    });
    return {
      ariaLabel: "Put-call parity observed vs theoretical bar chart",
      items: [
        { label: "Observed C−P", token: "chart-1", value: r.observed },
        { label: "Theoretical", token: "success", value: r.theoretical },
        {
          label: "Gap",
          token: r.textbookTrade === "none" ? "muted" : "destructive",
          value: r.gap,
        },
      ],
      kind: "bars",
      primaryLegend: "Parity value",
      subtitle: `Gap ${r.gap.toFixed(3)} · Signal: ${r.textbookTrade}`,
      title: "Put-call parity comparison",
      yLabel: "Price difference",
    };
  }
  if (section === "gamma-scalping") {
    const opt = readOption(v);
    const realised = readNumber(v, "realised", "Realised volatility");
    const r = gammaScalping({ ...opt, realisedVolatility: realised });
    const maxMove = Math.max(opt.spot * 0.04, r.breakevenMove * 2);
    const points: ChartPoint[] = [];
    for (let i = -20; i <= 20; i += 1) {
      const ds = (maxMove * i) / 20;
      const pnl = 0.5 * r.gamma * ds * ds + r.thetaPerDay;
      points.push({ x: ds, y: pnl });
    }
    return {
      ariaLabel: "Gamma scalping daily PnL vs spot move parabola",
      highlights: [
        {
          label: `+BE ${r.breakevenMove.toFixed(2)}`,
          token: "success",
          x: r.breakevenMove,
          y: 0,
        },
        {
          label: `−BE ${(-r.breakevenMove).toFixed(2)}`,
          token: "success",
          x: -r.breakevenMove,
          y: 0,
        },
      ],
      kind: "multi-line",
      references: [{ axis: "y", label: "0 P&L", token: "muted", value: 0 }],
      series: [
        {
          area: true,
          label: "Daily P&L (½Γ·ΔS² + Θ)",
          points,
          token: "chart-1",
        },
      ],
      subtitle: `Theta/day ${r.thetaPerDay.toFixed(3)} · Breakeven vol ${pct(r.breakevenVolatility, 1)}`,
      title: "Delta-hedged straddle daily P&L vs move",
      xLabel: "Daily spot move (ΔS)",
      yLabel: "Daily P&L",
    };
  }
  if (section === "market-making") {
    const r = avellanedaStoikov({
      arrivalDecay: readNumber(v, "k", "Arrival decay"),
      inventory: readNumber(v, "inventory", "Inventory"),
      mid: readNumber(v, "mid", "Mid price"),
      riskAversion: readNumber(v, "gamma", "Risk aversion"),
      timeLeft: readNumber(v, "time", "Time left"),
      volatility: readNumber(v, "sigma", "Volatility"),
    });
    const mid = readNumber(v, "mid", "Mid price");
    return {
      ariaLabel: "Avellaneda-Stoikov quote ladder chart",
      items: [
        { label: "Bid", token: "success", value: r.bid - mid },
        {
          label: "Reservation",
          token: "warning",
          value: r.reservationPrice - mid,
        },
        { label: "Mid", token: "muted", value: 0 },
        { label: "Ask", token: "destructive", value: r.ask - mid },
      ],
      kind: "bars",
      primaryLegend: "Offset from mid price",
      subtitle: `Spread ${r.spread.toFixed(3)} · Bid ${r.bid.toFixed(2)} / Ask ${r.ask.toFixed(2)}`,
      title: "Inventory-skewed quote offsets from mid",
      yLabel: "Price offset",
    };
  }
  if (section === "heston") {
    const strikes = readSeries(v, "strikes", "Strikes");
    const days = readSeries(v, "days", "Expiries (days)");
    if (
      new Set(strikes).size !== strikes.length ||
      new Set(days).size !== days.length
    ) {
      return null;
    }
    const surface = hestonSurface(
      {
        correlation: readNumber(v, "rho", "Correlation"),
        dividendYield: readNumber(v, "dividend", "Dividend yield"),
        initialVariance: readNumber(v, "v0", "Initial variance"),
        longRunVariance: readNumber(v, "theta", "Long-run variance"),
        meanReversion: readNumber(v, "kappa", "Mean reversion"),
        rate: readNumber(v, "rate", "Risk-free rate"),
        spot: readNumber(v, "spot", "Spot"),
        volOfVol: readNumber(v, "xi", "Vol of vol"),
      },
      strikes,
      days
    );
    const tokens: readonly ChartToken[] = [
      "chart-1",
      "chart-2",
      "chart-3",
      "chart-4",
    ];
    const series: LineSeries[] = surface.rows
      .map((row, idx) => ({
        label: `${row.days}d IV (%)`,
        points: row.vols.flatMap((vol, i) =>
          vol === null ? [] : [{ x: at(surface.strikes, i), y: vol * 100 }]
        ),
        token: tokens[idx % tokens.length] as ChartToken,
      }))
      .filter((s) => s.points.length >= 2);
    if (series.length === 0) return null;
    return {
      ariaLabel: "Heston implied volatility smile across strikes",
      highlights: [],
      kind: "multi-line",
      references: [
        {
          axis: "x",
          label: `Spot ${readNumber(v, "spot", "Spot")}`,
          token: "muted",
          value: readNumber(v, "spot", "Spot"),
        },
      ],
      series,
      subtitle: surface.fellerSatisfied
        ? "Feller condition met (2κθ > ξ²)"
        : "Feller condition not met",
      title: "Heston implied volatility smile by expiry",
      xLabel: "Strike",
      yLabel: "Implied vol (%)",
    };
  }
  return null;
};

const buildOptionsDeskChart = (
  section: QuantLabSection,
  v: FieldValues
): QuantLabChartModel | null => {
  if (section === "pmcc-diagonal") {
    const r = pmccDiagonalAnalysis({
      accountNlv: readNumber(v, "nlv", "Account NLV"),
      contracts: readNumber(v, "contracts", "Contracts"),
      dividendYield: readNumber(v, "dividend", "Dividend yield"),
      earningsInShortWindow: readNumber(
        v,
        "earnings",
        "Earnings in short window"
      ),
      leveragedEtf: readNumber(v, "leveraged", "3x leveraged ETF"),
      longDays: readNumber(v, "longDays", "Long LEAPS days"),
      longIv: readNumber(v, "longIv", "Long IV"),
      longStrike: readNumber(v, "longStrike", "Long call strike"),
      rate: readNumber(v, "rate", "Risk-free rate"),
      shortDays: readNumber(v, "shortDays", "Short call days"),
      shortIv: readNumber(v, "shortIv", "Short IV"),
      shortStrike: readNumber(v, "shortStrike", "Short call strike"),
      spot: readNumber(v, "spot", "Spot"),
    });
    const spot = readNumber(v, "spot", "Spot");
    const longStrike = readNumber(v, "longStrike", "Long call strike");
    const shortStrike = readNumber(v, "shortStrike", "Short call strike");
    const longDays = readNumber(v, "longDays", "Long LEAPS days");
    const shortDays = readNumber(v, "shortDays", "Short call days");
    const remYears = Math.max(1, longDays - shortDays) / 365;
    const points: ChartPoint[] = [];
    for (let i = 0; i <= 20; i += 1) {
      const s = spot * (0.75 + (i * 0.5) / 20);
      const longVal = blackScholes({
        dividendYield: readNumber(v, "dividend", "Dividend yield"),
        rate: readNumber(v, "rate", "Risk-free rate"),
        spot: s,
        strike: longStrike,
        volatility: readNumber(v, "longIv", "Long IV"),
        years: remYears,
      }).call.price;
      const shortIntrinsic = Math.max(0, s - shortStrike);
      points.push({
        x: s,
        y: (longVal - shortIntrinsic - r.netDebitPerShare) * 100,
      });
    }
    return {
      ariaLabel: "PMCC diagonal P&L at short-call expiry",
      highlights: [],
      kind: "multi-line",
      references: [
        { axis: "y", label: "Breakeven", token: "muted", value: 0 },
        {
          axis: "x",
          label: `Short K ${shortStrike}`,
          token: "chart-2",
          value: shortStrike,
        },
      ],
      series: [
        {
          area: true,
          label: "P&L per contract ($)",
          points,
          token: r.rallySafe ? "success" : "warning",
        },
      ],
      subtitle: r.rallySafe
        ? `Upside rally safe (+$${r.upsideSafetyMargin.toFixed(2)}/sh margin)`
        : `Upside risk ($${r.upsideSafetyMargin.toFixed(2)}/sh deficit)`,
      title: "PMCC diagonal payoff at short expiry",
      xLabel: "Underlying price ($)",
      yLabel: "P&L per contract ($)",
    };
  }
  if (section === "delta-neutral-hedge") {
    const r = deltaNeutralHedgeAnalysis({
      accountNlv: readNumber(v, "nlv", "Account NLV"),
      hedgeSpreadDebit: readNumber(v, "debit", "Hedge spread debit"),
      hedgeSpreadNetDelta: readNumber(v, "spreadDelta", "Spread net delta"),
      hedgeSpreadWidth: readNumber(v, "width", "Hedge spread width"),
      portfolioBetaDelta: readNumber(v, "betaDelta", "Portfolio beta-delta"),
      portfolioGamma: readNumber(v, "gamma", "Portfolio gamma"),
      portfolioTheta: readNumber(v, "theta", "Portfolio theta"),
      portfolioVega: readNumber(v, "vega", "Portfolio vega"),
      spySpot: readNumber(v, "spySpot", "SPY spot"),
    });
    const initialDelta = readNumber(v, "betaDelta", "Portfolio beta-delta");
    return {
      ariaLabel:
        "Portfolio SPY beta-delta before and after defined-risk option hedge",
      items: [
        { label: "Unhedged delta", token: "warning", value: initialDelta },
        {
          label: "Hedge offset",
          token: "chart-1",
          value: r.residualBetaDelta - initialDelta,
        },
        {
          label: "Residual delta",
          token: "success",
          value: r.residualBetaDelta,
        },
      ],
      kind: "bars",
      primaryLegend: "SPY-equivalent delta shares",
      subtitle: `${r.recommendedContracts} defined-risk spread contract(s) · cost $${r.hedgeCostDollars.toFixed(0)}`,
      title: "Beta-weighted delta neutralization",
      yLabel: "SPY beta-delta (sh)",
    };
  }
  if (section === "tail-hedge-compare") {
    const r = vixTailHedgeComparison({
      budgetPct: readNumber(v, "budgetPct", "Hedge budget fraction"),
      hedgeDays: readNumber(v, "days", "Hedge window days"),
      portfolioValue: readNumber(v, "portfolio", "Portfolio value"),
      rate: readNumber(v, "rate", "Risk-free rate"),
      spyIv: readNumber(v, "spyIv", "SPY IV"),
      spySpot: readNumber(v, "spySpot", "SPY spot"),
      vix3m: readNumber(v, "vix3m", "VIX3M"),
      vixSpot: readNumber(v, "vixSpot", "VIX spot"),
    });
    return {
      ariaLabel: "Crash-hedge payoff comparison at -20% and -30% SPY shocks",
      items: r.strategies.map((s) => ({
        label: s.label,
        secondaryValue: s.payoffAt30Drop,
        token: s.label === r.bestAt20Drop ? "success" : "chart-1",
        value: s.payoffAt20Drop,
      })),
      kind: "bars",
      primaryLegend: "Payoff at -20% SPY ($)",
      secondaryLegend: "Payoff at -30% SPY ($)",
      subtitle: `VIX ${r.regime} (${r.vixRatio.toFixed(2)}) · budget $${r.budgetDollars.toFixed(0)}`,
      title: "Defined-risk tail-hedge crash payoffs",
      yLabel: "Payoff ($)",
    };
  }
  if (section === "earnings-iv-crush") {
    const r = earningsIvCrushAnalysis({
      accountNlv: readNumber(v, "nlv", "Account NLV"),
      daysToExpiry: readNumber(v, "days", "Days to expiry"),
      dividendYield: readNumber(v, "dividend", "Dividend yield"),
      historicalMovesPct: readPercentPointsSeries(
        v,
        "histMoves",
        "Historical earnings moves (%)"
      ),
      postEarningsIv: readNumber(v, "postIv", "Post-earnings IV"),
      preEarningsIv: readNumber(v, "preIv", "Pre-earnings IV"),
      rate: readNumber(v, "rate", "Risk-free rate"),
      spot: readNumber(v, "spot", "Spot"),
    });
    return {
      ariaLabel:
        "Post-earnings IV-crush debit spread P&L by realized move multiple",
      items: r.scenarios.map((s) => ({
        label: `+${s.moveMultiple.toFixed(1)}x move`,
        token: s.debitSpreadPnlPct >= 0 ? "success" : "destructive",
        value: s.debitSpreadPnlPct * 100,
      })),
      kind: "bars",
      primaryLegend: "Debit spread post-crush return (%)",
      subtitle: `Implied ±${r.impliedMovePct.toFixed(1)}% vs median ±${r.historicalMedianMovePct.toFixed(1)}% (short options blocked)`,
      title: "Post-earnings IV-crush debit spread scenarios",
      yLabel: "Return (%)",
    };
  }
  if (section === "option-scaling-plan") {
    const r = optionScalingPlanAnalysis({
      accountNlv: readNumber(v, "nlv", "Account NLV"),
      daysToExpiry: readNumber(v, "days", "Days to expiry"),
      entryPrice: readNumber(v, "entry", "Option entry price"),
      riskBudgetPct: readNumber(v, "budgetPct", "Risk budget fraction"),
      stopPrice: readNumber(v, "stop", "Option stop price"),
      target1Price: readNumber(v, "target1", "Target 1 price"),
      target2Price: readNumber(v, "target2", "Target 2 price"),
      trailingStopPct: readNumber(v, "trailPct", "Trailing stop fraction"),
    });
    return {
      ariaLabel: "Tranche allocation and planned stop risk per scaling tranche",
      items: r.tranches.map((t) => ({
        label: `Tranche ${t.tranche} (${t.contracts} ct)`,
        secondaryValue: t.stopRiskDollars,
        token: "chart-1",
        value: t.entryCostDollars,
      })),
      kind: "bars",
      primaryLegend: "Entry premium ($)",
      secondaryLegend: "Stop risk ($)",
      subtitle: `${r.totalContracts} total contract(s) · gap risk <= ${(r.effectiveBudgetPct * 100).toFixed(2)}% NLV`,
      title: "Multi-tranche defined-risk option scaling",
      yLabel: "Dollars ($)",
    };
  }
  return null;
};

/** Builds a domain-specific chart model for any Quant Lab calculator, or null if inputs are invalid. */
export const buildQuantLabChartModel = (
  section: QuantLabSection,
  values: FieldValues
): QuantLabChartModel | null => {
  try {
    return (
      buildFoundationsChart(section, values) ??
      buildRiskPortfolioChart(section, values) ??
      buildStatsValidationChart(section, values) ??
      buildPricingChart(section, values) ??
      buildFixedIncomeAndTreeChart(section, values) ??
      buildOptionsDeskChart(section, values)
    );
  } catch {
    return null;
  }
};
