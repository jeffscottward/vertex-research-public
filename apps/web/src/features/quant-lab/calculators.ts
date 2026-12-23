// What: the Quant lab calculator registry: each entry names its form fields, default values and a compute function that turns the field text into result rows.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: apps/web/src/features/quant-lab/inventory.ts (which LSE tool each section replaces).
// Every calculator runs in the browser on numbers the user types; none reads account, order or engine data.
import {
  computeQuantRoadmapRiskReport,
  QuantRoadmapReportError,
  QuantRoadmapRiskReportInputSchema,
} from "@darkfactory/api";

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
  binomialOptionTree,
  bondPricingAnalysis,
  forwardPricingAnalysis,
} from "./roadmap-pricing.ts";
import { parseNumberList } from "./stats.ts";
import {
  autoregression,
  dickeyFuller,
  fitGarch,
  kalmanFilter,
  walkForwardWindows,
} from "./timeseries.ts";

export type FieldKind = "number" | "series";

export type CalculatorField = Readonly<{
  key: string;
  label: string;
  kind: FieldKind;
  defaultValue: string;
  hint?: string;
}>;

export type ResultRow = Readonly<{ label: string; value: string }>;

export type FieldValues = Readonly<Record<string, string>>;

export type Calculator = Readonly<{
  section: QuantLabSection;
  title: string;
  description: string;
  fields: readonly CalculatorField[];
  compute: (values: FieldValues) => readonly ResultRow[];
}>;

/** Illustrative daily returns (fictional sample data, not a real instrument). */
const SAMPLE_RETURNS_A =
  "0.012 -0.008 0.004 0.015 -0.021 0.007 0.003 -0.012 0.018 -0.004 0.009 -0.015 0.006 0.011 -0.007 0.002 -0.019 0.013 0.005 -0.003 0.008 -0.010 0.014 -0.006";
const SAMPLE_RETURNS_B =
  "0.006 -0.004 0.001 0.009 -0.012 0.002 0.004 -0.005 0.010 -0.001 0.003 -0.009 0.004 0.007 -0.002 0.001 -0.011 0.006 0.003 -0.002 0.005 -0.004 0.008 -0.003";
const SAMPLE_RETURNS_C =
  "-0.003 0.005 0.002 -0.006 0.008 -0.001 0.004 0.006 -0.007 0.003 -0.002 0.007 -0.004 0.001 0.005 -0.003 0.009 -0.005 0.002 0.004 -0.006 0.003 -0.001 0.006";
const SAMPLE_PRICES =
  "100 101.2 100.6 101.9 101.1 102.4 101.8 102.9 102.2 103.5 102.7 103.9 103.1 104.4 103.6 104.8 104.0 105.3 104.5 105.9";

class CalculatorInputError extends Error {}

/** Reads a finite number from a field; the error names the field for the user. */
export const readNumber = (
  values: FieldValues,
  key: string,
  label: string
): number => {
  const text = (values[key] ?? "").trim();
  const value = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(value))
    throw new CalculatorInputError(`${label} must be a number.`);
  return value;
};

/** Reads a number list from a field. */
export const readSeries = (
  values: FieldValues,
  key: string,
  label: string
): number[] => {
  const series = parseNumberList(values[key] ?? "");
  if (series === null || series.length === 0) {
    throw new CalculatorInputError(`${label} must be a list of numbers.`);
  }
  return series;
};

/** Reads percentage-point values ("4.2 6.8" or "4.2% 6.8%") without dividing by 100. */
export const readPercentPointsSeries = (
  values: FieldValues,
  key: string,
  label: string
): number[] => {
  const stripped = (values[key] ?? "").replaceAll("%", "");
  const series = parseNumberList(stripped);
  if (series === null || series.length === 0) {
    throw new CalculatorInputError(`${label} must be a list of numbers.`);
  }
  return series;
};

const pct = (x: number, digits = 2) => `${(x * 100).toFixed(digits)}%`;
const fixed = (x: number, digits = 4) => x.toFixed(digits);
const list = (xs: readonly number[], format: (x: number) => string) =>
  xs.map(format).join(", ");

const field = (
  key: string,
  label: string,
  defaultValue: string,
  kind: FieldKind = "number",
  hint?: string
): CalculatorField =>
  hint === undefined
    ? { defaultValue, key, kind, label }
    : { defaultValue, hint, key, kind, label };

const RETURNS_HINT = "Space or comma separated; 1.2% or 0.012 both work.";
const returnsField = (key: string, label: string, value: string) =>
  field(key, label, value, "series", RETURNS_HINT);

const threeAssets = [
  returnsField("a", "Asset A returns", SAMPLE_RETURNS_A),
  returnsField("b", "Asset B returns", SAMPLE_RETURNS_B),
  returnsField("c", "Asset C returns", SAMPLE_RETURNS_C),
];
const readAssets = (v: FieldValues) => [
  readSeries(v, "a", "Asset A returns"),
  readSeries(v, "b", "Asset B returns"),
  readSeries(v, "c", "Asset C returns"),
];

const optionFields = [
  field("spot", "Spot", "100"),
  field("strike", "Strike", "100"),
  field("days", "Days to expiry", "30"),
  field("rate", "Risk-free rate (annual)", "0.04"),
  field("dividend", "Dividend yield (annual)", "0"),
  field("vol", "Implied volatility (annual)", "0.25"),
];
const readOption = (v: FieldValues) => ({
  dividendYield: readNumber(v, "dividend", "Dividend yield"),
  rate: readNumber(v, "rate", "Risk-free rate"),
  spot: readNumber(v, "spot", "Spot"),
  strike: readNumber(v, "strike", "Strike"),
  volatility: readNumber(v, "vol", "Implied volatility"),
  years: readNumber(v, "days", "Days to expiry") / 365,
});

export const CALCULATORS: readonly Calculator[] = Object.freeze([
  {
    compute: (v) => {
      const report = valueAtRisk({
        confidence: readNumber(v, "confidence", "Confidence"),
        horizonDays: readNumber(v, "horizon", "Horizon"),
        returns: readSeries(v, "returns", "Daily returns"),
        seed: readNumber(v, "seed", "Random seed"),
        simulations: readNumber(v, "simulations", "Monte Carlo paths"),
      });
      return (["historical", "parametric", "monteCarlo"] as const).map(
        (method) => ({
          label: {
            historical: "Historical",
            monteCarlo: "Monte Carlo",
            parametric: "Parametric",
          }[method],
          value: `VaR ${pct(report[method].valueAtRisk)} · ES ${pct(report[method].expectedShortfall)}`,
        })
      );
    },
    description:
      "Historical, parametric (normal) and seeded Monte Carlo VaR with the mean loss beyond it.",
    fields: [
      returnsField("returns", "Daily returns", SAMPLE_RETURNS_A),
      field("confidence", "Confidence", "0.95"),
      field("horizon", "Horizon (days)", "1"),
      field("simulations", "Monte Carlo paths", "10000"),
      field("seed", "Random seed", "7"),
    ],
    section: "value-at-risk",
    title: "Value at Risk and Expected Shortfall",
  },
  {
    compute: (v) => {
      const r = drawdownAnalysis(readSeries(v, "returns", "Period returns"));
      return [
        { label: "Maximum drawdown", value: pct(r.maxDrawdown) },
        {
          label: "Peak → trough (point)",
          value: `${r.peakIndex} → ${r.troughIndex}`,
        },
        {
          label: "Recovered at point",
          value:
            r.recoveryIndex === null
              ? "Not recovered"
              : String(r.recoveryIndex),
        },
        {
          label: "Longest time under water",
          value: `${r.longestDurationPoints} points`,
        },
        {
          label: "Final equity (start = 1)",
          value: fixed(r.equity.at(-1) as number),
        },
      ];
    },
    description:
      "Maximum drawdown, where it started and ended, recovery and the longest time under water.",
    fields: [returnsField("returns", "Period returns", SAMPLE_RETURNS_A)],
    section: "drawdown",
    title: "Drawdown analysis",
  },
  {
    compute: (v) => {
      const r = riskAdjustedReturns(
        readSeries(v, "returns", "Strategy returns"),
        {
          benchmark: readSeries(v, "benchmark", "Benchmark returns"),
          periodsPerYear: readNumber(v, "periods", "Periods per year"),
          riskFree: readNumber(v, "rf", "Risk-free rate"),
        }
      );
      return [
        { label: "Annual return", value: pct(r.annualReturn) },
        { label: "Annual volatility", value: pct(r.annualVolatility) },
        { label: "Sharpe", value: fixed(r.sharpe, 2) },
        { label: "Sortino", value: fixed(r.sortino, 2) },
        { label: "Calmar", value: fixed(r.calmar, 2) },
        {
          label: "Information ratio",
          value: fixed(r.informationRatio as number, 2),
        },
      ];
    },
    description:
      "Annualised Sharpe, Sortino, Calmar and information ratio against a benchmark series.",
    fields: [
      returnsField("returns", "Strategy returns", SAMPLE_RETURNS_A),
      returnsField("benchmark", "Benchmark returns", SAMPLE_RETURNS_B),
      field("rf", "Risk-free rate (annual)", "0.04"),
      field("periods", "Periods per year", "252"),
    ],
    section: "ratios",
    title: "Risk-adjusted returns",
  },
  {
    compute: (v) => {
      const r = positionSizing({
        assetVolatility: readNumber(v, "assetVol", "Asset volatility"),
        kellyFraction: readNumber(v, "fraction", "Kelly fraction"),
        payoffRatio: readNumber(v, "payoff", "Payoff ratio"),
        riskPerTrade: readNumber(v, "risk", "Risk per trade"),
        stopDistance: readNumber(v, "stop", "Stop distance"),
        targetVolatility: readNumber(v, "target", "Target volatility"),
        winRate: readNumber(v, "win", "Win rate"),
      });
      return [
        { label: "Edge per unit risked", value: fixed(r.edge, 3) },
        { label: "Full Kelly", value: pct(r.fullKelly) },
        { label: "Fractional Kelly", value: pct(r.fractionalKelly) },
        {
          label: "Fixed-fractional exposure",
          value: pct(r.fixedFractionalExposure),
        },
        {
          label: "Volatility-target exposure",
          value: pct(r.volatilityTargetExposure),
        },
      ];
    },
    description:
      "Kelly, fractional Kelly, fixed-fractional and volatility-target exposure. Research math only; engine risk caps are unchanged.",
    fields: [
      field("win", "Win rate", "0.55"),
      field("payoff", "Average win ÷ average loss", "1.5"),
      field("fraction", "Kelly fraction", "0.5"),
      field("risk", "Risk per trade", "0.01"),
      field("stop", "Stop distance (fraction of price)", "0.05"),
      field("target", "Target volatility (annual)", "0.15"),
      field("assetVol", "Asset volatility (annual)", "0.3"),
    ],
    section: "sizing",
    title: "Position sizing math",
  },
  {
    compute: (v) => {
      const m = correlationMatrix(readAssets(v));
      return m.map((values, i) => ({
        label: `Asset ${"ABC"[i]}`,
        value: list(values, (x) => x.toFixed(2)),
      }));
    },
    description: "Pearson correlation between three return series.",
    fields: threeAssets,
    section: "correlation",
    title: "Correlation matrix",
  },
  {
    compute: (v) => {
      const r = efficientFrontier(readAssets(v), {
        buckets: 12,
        periodsPerYear: 252,
        riskFree: readNumber(v, "rf", "Risk-free rate"),
        samples: readNumber(v, "samples", "Portfolios sampled"),
        seed: readNumber(v, "seed", "Random seed"),
      });
      const describe = (label: string, p: (typeof r)["minimumVariance"]) => ({
        label,
        value: `weights ${list(p.weights, (x) => pct(x, 0))} · return ${pct(p.annualReturn)} · vol ${pct(p.annualVolatility)} · Sharpe ${fixed(p.sharpe, 2)}`,
      });
      return [
        describe("Minimum variance", r.minimumVariance),
        describe("Maximum Sharpe", r.maximumSharpe),
        { label: "Frontier points", value: String(r.frontier.length) },
      ];
    },
    description:
      "Long-only Modern Portfolio Theory frontier from seeded random portfolios.",
    fields: [
      ...threeAssets,
      field("rf", "Risk-free rate (annual)", "0.04"),
      field("samples", "Portfolios sampled", "3000"),
      field("seed", "Random seed", "11"),
    ],
    section: "frontier",
    title: "Efficient frontier",
  },
  {
    compute: (v) => {
      const r = riskParity(readAssets(v));
      return [
        {
          label: "Inverse volatility",
          value: list(r.inverseVolatility, (x) => pct(x, 1)),
        },
        {
          label: "Equal risk contribution",
          value: list(r.equalRiskContribution, (x) => pct(x, 1)),
        },
        {
          label: "Risk shares (ERC)",
          value: list(r.riskContributions, (x) => pct(x, 1)),
        },
      ];
    },
    description: "Inverse-volatility and equal-risk-contribution weights.",
    fields: threeAssets,
    section: "risk-parity",
    title: "Risk parity",
  },
  {
    compute: (v) => {
      const r = kalmanFilter(readSeries(v, "prices", "Prices"), {
        measurementVariance: readNumber(v, "r", "Measurement variance"),
        processVariance: readNumber(v, "q", "Process variance"),
      });
      return [
        {
          label: "Last estimate",
          value: fixed(r.estimates.at(-1) as number, 3),
        },
        { label: "Final gain", value: fixed(r.gains.at(-1) as number, 3) },
        { label: "Estimate variance", value: fixed(r.finalVariance, 4) },
      ];
    },
    description: "Local-level filter that smooths a noisy price series.",
    fields: [
      field("prices", "Prices", SAMPLE_PRICES, "series"),
      field("q", "Process variance", "0.05"),
      field("r", "Measurement variance", "0.5"),
    ],
    section: "kalman",
    title: "Kalman filter",
  },
  {
    compute: (v) => {
      const returns = readSeries(v, "returns", "Daily returns");
      const steps = readNumber(v, "steps", "Forecast steps");
      const ar = autoregression(returns, steps);
      const g = fitGarch(returns, steps);
      return [
        { label: "AR(1) phi", value: fixed(ar.phi, 3) },
        { label: "AR(1) forecast", value: list(ar.forecast, (x) => pct(x, 3)) },
        {
          label: "GARCH alpha · beta",
          value: `${fixed(g.alpha, 2)} · ${fixed(g.beta, 2)}${g.onGridEdge ? " (grid edge: weak fit)" : ""}`,
        },
        {
          label: "Forecast daily vol",
          value: list(g.forecastVariance, (x) => pct(Math.sqrt(x))),
        },
        {
          label: "Long-run daily vol",
          value: pct(Math.sqrt(g.longRunVariance)),
        },
      ];
    },
    description:
      "AR(1) mean forecast fitted by least squares and GARCH(1,1) volatility forecast fitted by grid likelihood.",
    fields: [
      returnsField("returns", "Daily returns", SAMPLE_RETURNS_A),
      field("steps", "Forecast steps", "5"),
    ],
    section: "garch",
    title: "ARIMA and GARCH",
  },
  {
    compute: (v) => {
      const r = dickeyFuller(readSeries(v, "series", "Series"));
      return [
        { label: "Test statistic", value: fixed(r.statistic, 3) },
        {
          label: "Critical values 1% · 5% · 10%",
          value: `${r.criticalValues["1%"]} · ${r.criticalValues["5%"]} · ${r.criticalValues["10%"]}`,
        },
        {
          label: "Verdict at 5%",
          value: r.stationaryAt5Percent
            ? "Stationary (unit root rejected)"
            : "Not shown stationary",
        },
      ];
    },
    description:
      "Unit-root test with a constant; prices are usually not stationary, returns usually are.",
    fields: [field("series", "Series", SAMPLE_PRICES, "series")],
    section: "stationarity",
    title: "Stationarity (Dickey-Fuller)",
  },
  {
    compute: (v) => {
      const windows = walkForwardWindows({
        anchored: readNumber(v, "anchored", "Anchored") === 1,
        length: readNumber(v, "length", "Data points"),
        testSize: readNumber(v, "test", "Test size"),
        trainSize: readNumber(v, "train", "Train size"),
      });
      if (windows.length === 0) {
        throw new CalculatorInputError(
          "Train plus test size is longer than the data."
        );
      }
      return windows.map((w) => ({
        label: `Fold ${w.fold}`,
        value: `train ${w.trainStart}–${w.trainEnd - 1} · test ${w.testStart}–${w.testEnd - 1}`,
      }));
    },
    description:
      "Train and test windows (inclusive point ranges) for out-of-sample validation, anchored or sliding.",
    fields: [
      field("length", "Data points", "1000"),
      field("train", "Train size", "500"),
      field("test", "Test size", "100"),
      field("anchored", "Anchored (1 = yes, 0 = sliding)", "0"),
    ],
    section: "walk-forward",
    title: "Walk-forward plan",
  },
  {
    compute: (v) => {
      const r = blackScholes(readOption(v));
      return [
        {
          label: "Call · put price",
          value: `${fixed(r.call.price, 2)} · ${fixed(r.put.price, 2)}`,
        },
        {
          label: "Call intrinsic · time value",
          value: `${fixed(r.call.intrinsic, 2)} · ${fixed(r.call.timeValue, 2)}`,
        },
        {
          label: "Put intrinsic · time value",
          value: `${fixed(r.put.intrinsic, 2)} · ${fixed(r.put.timeValue, 2)}`,
        },
        {
          label: "Delta call · put",
          value: `${fixed(r.call.delta, 3)} · ${fixed(r.put.delta, 3)}`,
        },
        {
          label: "Lambda (Λ) call · put (% option / 1% spot)",
          value: `${r.call.lambda === null ? "no price" : fixed(r.call.lambda, 2)} · ${r.put.lambda === null ? "no price" : fixed(r.put.lambda, 2)}`,
        },
        {
          label: "Gamma · vega (per vol pt)",
          value: `${fixed(r.gamma, 4)} · ${fixed(r.vega, 3)}`,
        },
        {
          label: "Theta per day call · put",
          value: `${fixed(r.call.theta, 3)} · ${fixed(r.put.theta, 3)}`,
        },
      ];
    },
    description:
      "Black-Scholes-Merton prices, intrinsic and time value, and greeks for a European call and put.",
    fields: optionFields,
    section: "options",
    title: "Option price and greeks",
  },
  {
    compute: (v) => {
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
      return [
        { label: "Observed C − P", value: fixed(r.observed, 3) },
        { label: "Parity value", value: fixed(r.theoretical, 3) },
        { label: "Gap", value: fixed(r.gap, 3) },
        {
          label: "Textbook trade",
          value: {
            conversion: "Conversion (calls rich)",
            none: "None inside tolerance",
            reversal: "Reversal (puts rich)",
          }[r.textbookTrade],
        },
      ];
    },
    description:
      "Compares C − P with S·e^(−qT) − K·e^(−rT) and names the textbook trade before costs.",
    fields: [
      field("call", "Call price", "3.10"),
      field("put", "Put price", "2.70"),
      field("spot", "Spot", "100"),
      field("strike", "Strike", "100"),
      field("days", "Days to expiry", "30"),
      field("rate", "Risk-free rate (annual)", "0.04"),
      field("dividend", "Dividend yield (annual)", "0"),
      field("tolerance", "Tolerance", "0.05"),
    ],
    section: "parity",
    title: "Put-call parity check",
  },
  {
    compute: (v) => {
      const r = gammaScalping({
        ...readOption(v),
        realisedVolatility: readNumber(v, "realised", "Realised volatility"),
      });
      return [
        { label: "Straddle gamma", value: fixed(r.gamma, 4) },
        { label: "Straddle theta per day", value: fixed(r.thetaPerDay, 3) },
        {
          label: "Breakeven daily move",
          value: `${fixed(r.breakevenMove, 3)} (${pct(r.breakevenMovePercent)})`,
        },
        { label: "Breakeven volatility", value: pct(r.breakevenVolatility, 1) },
        { label: "Expected daily P&L", value: fixed(r.expectedDailyPnl, 3) },
      ];
    },
    description:
      "Theta breakeven move of a delta-hedged straddle and its expected daily P&L at a realised volatility.",
    fields: [
      ...optionFields,
      field("realised", "Expected realised volatility (annual)", "0.3"),
    ],
    section: "gamma-scalping",
    title: "Gamma scalping",
  },
  {
    compute: (v) => {
      const r = avellanedaStoikov({
        arrivalDecay: readNumber(v, "k", "Arrival decay"),
        inventory: readNumber(v, "inventory", "Inventory"),
        mid: readNumber(v, "mid", "Mid price"),
        riskAversion: readNumber(v, "gamma", "Risk aversion"),
        timeLeft: readNumber(v, "time", "Time left"),
        volatility: readNumber(v, "sigma", "Volatility"),
      });
      return [
        { label: "Reservation price", value: fixed(r.reservationPrice, 3) },
        { label: "Optimal spread", value: fixed(r.spread, 3) },
        {
          label: "Bid · ask",
          value: `${fixed(r.bid, 3)} · ${fixed(r.ask, 3)}`,
        },
      ];
    },
    description:
      "Reservation price and optimal spread for an inventory-averse market maker. Theory only; nothing is quoted.",
    fields: [
      field("mid", "Mid price", "100"),
      field("inventory", "Inventory (units)", "3"),
      field("gamma", "Risk aversion γ", "0.1"),
      field("sigma", "Volatility σ (per unit time)", "2"),
      field("time", "Time left (T − t)", "1"),
      field("k", "Arrival decay k", "1.5"),
    ],
    section: "market-making",
    title: "Avellaneda-Stoikov quotes",
  },
  {
    compute: (v) => {
      const strikes = readSeries(v, "strikes", "Strikes");
      const days = readSeries(v, "days", "Expiries (days)");
      if (new Set(strikes).size !== strikes.length) {
        throw new CalculatorInputError("Strikes must differ.");
      }
      if (new Set(days).size !== days.length) {
        throw new CalculatorInputError("Expiries must differ.");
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
      return [
        {
          label: "Feller condition (2κθ > ξ²)",
          value: surface.fellerSatisfied
            ? "Met: variance stays above 0"
            : "Not met: variance can touch 0",
        },
        ...surface.rows.map((row) => ({
          label: `Implied vol, ${row.days} days`,
          value: row.vols
            .map(
              (vol, i) =>
                `K${surface.strikes[i]} ${vol === null ? "no IV" : pct(vol, 1)}`
            )
            .join(" · "),
        })),
      ];
    },
    description:
      "Heston (1993) stochastic-volatility prices turned into a Black-Scholes implied-volatility surface over strikes and expiries. “no IV” marks a time value under 0.01% of spot or a price with no implied volatility.",
    fields: [
      field("spot", "Spot", "100"),
      field("rate", "Risk-free rate (annual)", "0.03"),
      field("dividend", "Dividend yield (annual)", "0"),
      field("v0", "Initial variance v₀", "0.04"),
      field("kappa", "Mean reversion κ", "2"),
      field("theta", "Long-run variance θ", "0.04"),
      field("xi", "Vol of vol ξ", "0.3"),
      field("rho", "Correlation ρ", "-0.7"),
      field("strikes", "Strikes", "80 90 100 110 120", "series"),
      field("days", "Expiries (days)", "30 90 365", "series"),
    ],
    section: "heston",
    title: "Heston volatility surface",
  },
  {
    compute: (v) => {
      const r = classificationMetrics({
        falseNegative: readNumber(v, "fn", "False negatives"),
        falsePositive: readNumber(v, "fp", "False positives"),
        trueNegative: readNumber(v, "tn", "True negatives"),
        truePositive: readNumber(v, "tp", "True positives"),
      });
      return [
        { label: "Accuracy", value: pct(r.accuracy, 1) },
        {
          label: "Precision · recall",
          value: `${pct(r.precision, 1)} · ${pct(r.recall, 1)}`,
        },
        { label: "F1", value: fixed(r.f1, 3) },
        { label: "Specificity", value: pct(r.specificity, 1) },
        { label: "Matthews correlation", value: fixed(r.mcc, 3) },
      ];
    },
    description:
      "Classification metrics from a confusion matrix of a direction model.",
    fields: [
      field("tp", "True positives", "60"),
      field("fp", "False positives", "40"),
      field("tn", "True negatives", "55"),
      field("fn", "False negatives", "45"),
    ],
    section: "model-evaluation",
    title: "Model evaluation",
  },
  {
    compute: (v) => {
      const r = returnsAnalysis(readSeries(v, "prices", "Prices"));
      return [
        { label: "Compounded simple return", value: pct(r.compoundedReturn) },
        {
          label: "Cumulative log return",
          value: pct(r.cumulativeLogReturn),
        },
        {
          label: "Arithmetic sum of returns",
          value: pct(r.arithmeticSumSimple),
        },
        {
          label: "Mean simple · log per step",
          value: `${pct(r.meanSimple, 3)} · ${pct(r.meanLog, 3)}`,
        },
        {
          label: "Final multiple (start = 1)",
          value: fixed(r.growthPath.at(-1) as number, 4),
        },
      ];
    },
    description:
      "Compares simple percentage returns against additive log returns and multi-period compounding.",
    fields: [field("prices", "Prices", SAMPLE_PRICES, "series")],
    section: "returns",
    title: "Returns: simple vs log",
  },
  {
    compute: (v) => {
      const r = timeValueAnalysis({
        annualRate: readNumber(v, "rate", "Annual rate"),
        compoundsPerYear: readNumber(v, "compounds", "Compounding per year"),
        inflationRate: readNumber(v, "inflation", "Inflation rate"),
        principal: readNumber(v, "principal", "Principal"),
        years: readNumber(v, "years", "Years"),
      });
      return [
        { label: "Future value (nominal)", value: fixed(r.futureValue, 2) },
        {
          label: "Future value (real, inflation-adjusted)",
          value: fixed(r.realFutureValue, 2),
        },
        {
          label: "Continuous compounding FV",
          value: fixed(r.continuousFutureValue, 2),
        },
        {
          label: "Present value of principal at horizon",
          value: fixed(r.presentValueOfPrincipal, 2),
        },
        {
          label: "Effective annual · real rate",
          value: `${pct(r.effectiveAnnualRate)} · ${pct(r.realAnnualRate)}`,
        },
        { label: "Discount factor", value: fixed(r.discountFactor, 4) },
      ];
    },
    description:
      "Time value of money: discrete vs continuous compounding, discounting, and Fisher real returns.",
    fields: [
      field("principal", "Principal", "1000"),
      field("rate", "Annual rate", "0.06"),
      field("years", "Horizon (years)", "10"),
      field("compounds", "Compounding periods / year", "12"),
      field("inflation", "Inflation rate (annual)", "0.025"),
    ],
    section: "time-value",
    title: "Interest and present value",
  },
  {
    compute: (v) => {
      const r = expectedValueAnalysis({
        lossPayoff: readNumber(v, "loss", "Loss size"),
        seed: readNumber(v, "seed", "Random seed"),
        trials: readNumber(v, "trials", "Trials"),
        winPayoff: readNumber(v, "win", "Win payoff"),
        winProbability: readNumber(v, "prob", "Win probability"),
      });
      return [
        { label: "Expected value per trial", value: fixed(r.expectedValue, 3) },
        {
          label: "Per-trial standard deviation",
          value: fixed(r.standardDeviation, 3),
        },
        {
          label: "Break-even win probability",
          value: pct(r.breakEvenWinRate, 2),
        },
        {
          label: "Simulated sample mean",
          value: fixed(r.sampleMean, 3),
        },
      ];
    },
    description:
      "Expected value, break-even win rate, and seeded Law of Large Numbers convergence.",
    fields: [
      field("prob", "Win probability", "0.55"),
      field("win", "Win payoff", "1.4"),
      field("loss", "Loss size", "1.0"),
      field("trials", "Simulated trials", "250"),
      field("seed", "Random seed", "17"),
    ],
    section: "expected-value",
    title: "Expected value and LLN",
  },
  {
    compute: (v) => {
      const r = randomWalkAnalysis({
        driftPerStep: readNumber(v, "drift", "Drift per step"),
        paths: readNumber(v, "paths", "Sample paths"),
        seed: readNumber(v, "seed", "Random seed"),
        startPrice: readNumber(v, "start", "Start price"),
        steps: readNumber(v, "steps", "Steps"),
        stepVolatility: readNumber(v, "vol", "Step volatility"),
      });
      return [
        {
          label: "Terminal 1σ spread (√T rule)",
          value: pct(r.terminalSpreadOneSigma, 2),
        },
        {
          label: "5-step · 21-step scaled vol",
          value: `${pct(r.horizonVol5, 2)} · ${pct(r.horizonVol21, 2)}`,
        },
        {
          label: "252-step annualised vol",
          value: pct(r.horizonVol252, 2),
        },
        {
          label: "Terminal ±1σ price band",
          value: `${fixed(r.lowerOneSigma.at(-1) as number, 2)} to ${fixed(r.upperOneSigma.at(-1) as number, 2)}`,
        },
      ];
    },
    description:
      "Seeded random walk paths paired with the analytical ±1σ and ±2σ square-root-of-time cone.",
    fields: [
      field("start", "Start price", "100"),
      field("drift", "Drift per step", "0.0003"),
      field("vol", "Step volatility", "0.012"),
      field("steps", "Steps", "60"),
      field("paths", "Sample paths", "6"),
      field("seed", "Random seed", "23"),
    ],
    section: "random-walk",
    title: "Random walk and √t rule",
  },
  {
    compute: (v) => {
      const r = volatilityDragAnalysis({
        arithmeticMean: readNumber(v, "mean", "Arithmetic annual return"),
        volatility: readNumber(v, "vol", "Annual volatility"),
        years: readNumber(v, "years", "Horizon (years)"),
      });
      return [
        { label: "Geometric CAGR", value: pct(r.geometricCagr, 2) },
        { label: "Annual volatility drag", value: pct(r.annualDrag, 2) },
        {
          label: "Terminal multiple (0% vol)",
          value: `${fixed(r.terminalWealthZeroVol, 2)}×`,
        },
        {
          label: "Terminal multiple (with vol)",
          value: `${fixed(r.terminalWealthWithVol, 2)}×`,
        },
        {
          label: "Multiple lost to drag",
          value: `${fixed(r.wealthLostToDrag, 2)}×`,
        },
      ];
    },
    description:
      "How volatility erodes compounded growth (g ≈ μ − ½σ²) across low, medium, and high swing regimes.",
    fields: [
      field("mean", "Arithmetic annual return", "0.10"),
      field("vol", "Annual volatility", "0.25"),
      field("years", "Horizon (years)", "15"),
    ],
    section: "volatility-drag",
    title: "Volatility drag",
  },
  {
    compute: (v) => {
      const r = fatTailsAnalysis(
        readSeries(v, "returns", "Period returns"),
        readNumber(v, "df", "Student-t degrees of freedom")
      );
      return [
        {
          label: "Skewness · excess kurtosis",
          value: `${fixed(r.skewness, 2)} · ${fixed(r.excessKurtosis, 2)}`,
        },
        { label: "Jarque-Bera statistic", value: fixed(r.jarqueBera, 2) },
        {
          label: "Empirical |z| ≥ 2 · |z| ≥ 3 days",
          value: `${r.empiricalTwoSigmaCount} · ${r.empiricalThreeSigmaCount}`,
        },
        {
          label: "3σ event prob: Normal vs Student-t",
          value: `${pct(r.normalThreeSigmaProb, 3)} vs ${pct(r.studentTThreeSigmaProb, 3)}`,
        },
        {
          label: "4σ event prob: Normal vs Student-t",
          value: `${pct(r.normalFourSigmaProb, 4)} vs ${pct(r.studentTFourSigmaProb, 4)}`,
        },
        {
          label: "3σ tail risk multiplier (t / Normal)",
          value: `${fixed(r.tailRiskMultiplier3Sigma, 2)}×`,
        },
      ];
    },
    description:
      "Compares the normal bell curve against a heavy-tailed Student-t model and measures sample skewness and excess kurtosis.",
    fields: [
      returnsField("returns", "Period returns", SAMPLE_RETURNS_A),
      field("df", "Student-t degrees of freedom (ν)", "4"),
    ],
    section: "fat-tails",
    title: "Bell curve vs fat tails",
  },
  {
    compute: (v) => {
      const r = diversificationAnalysis({
        averageCorrelation: readNumber(
          v,
          "corr",
          "Average pairwise correlation"
        ),
        maxAssets: readNumber(v, "maxAssets", "Maximum sleeves"),
        singleAssetVol: readNumber(v, "vol", "Single-sleeve annual vol"),
      });
      return [
        {
          label: "Systematic risk floor (σ√ρ)",
          value: pct(r.systematicFloorVol, 2),
        },
        {
          label: "Volatility at 10 sleeves",
          value: pct(r.volAt10Assets, 2),
        },
        {
          label: "Volatility at max sleeves",
          value: pct(r.volAtMaxAssets, 2),
        },
        {
          label: "Maximum vol reduction possible",
          value: pct(r.maxReductionFraction, 1),
        },
      ];
    },
    description:
      "Idiosyncratic variance decays with 1/N while average correlation sets the undiversifiable systematic floor. Research math only (defined-risk sleeves).",
    fields: [
      field("vol", "Single-sleeve annual vol", "0.24"),
      field("corr", "Average pairwise correlation ρ", "0.25"),
      field("maxAssets", "Maximum sleeves (N)", "30"),
    ],
    section: "diversification",
    title: "Diversification and risk floor",
  },
  {
    compute: (v) => {
      const r = capmRegressionAnalysis({
        assetReturns: readSeries(v, "asset", "Sleeve returns"),
        marketReturns: readSeries(v, "market", "Market benchmark returns"),
        periodsPerYear: readNumber(v, "periods", "Periods per year"),
        riskFreeAnnual: readNumber(v, "rf", "Risk-free rate (annual)"),
      });
      return [
        { label: "Beta (OLS slope)", value: fixed(r.beta, 3) },
        {
          label: "Jensen's alpha (annual)",
          value: pct(r.jensensAlphaAnnual, 2),
        },
        {
          label: "R² · correlation",
          value: `${pct(r.rSquared, 1)} · ${fixed(r.correlation, 3)}`,
        },
        {
          label: "CAPM expected annual return",
          value: pct(r.capmExpectedAnnual, 2),
        },
        {
          label: "t-stat beta · alpha",
          value: `${fixed(r.tStatBeta, 2)} · ${fixed(r.tStatAlpha, 2)}`,
        },
        {
          label: "Residual standard error",
          value: pct(r.residualStdError, 3),
        },
      ];
    },
    description:
      "Ordinary least squares regression of sleeve returns on market returns: beta, R², t-statistics, CAPM expected return, and Jensen's alpha.",
    fields: [
      returnsField("asset", "Sleeve returns", SAMPLE_RETURNS_A),
      returnsField("market", "Market benchmark returns", SAMPLE_RETURNS_B),
      field("rf", "Risk-free rate (annual)", "0.04"),
      field("periods", "Periods per year", "252"),
    ],
    section: "capm-regression",
    title: "CAPM, beta and linear regression",
  },
  {
    compute: (v) => {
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
      return [
        { label: "Median terminal value", value: fixed(r.medianTerminal, 2) },
        { label: "Mean terminal value", value: fixed(r.meanTerminal, 2) },
        {
          label: "P5 to P95 terminal band",
          value: `${fixed(r.p5Terminal, 2)} to ${fixed(r.p95Terminal, 2)}`,
        },
        {
          label: "Probability of finishing below start",
          value: pct(r.lossProbability, 1),
        },
        {
          label: "95% horizon VaR · ES loss",
          value: `${fixed(r.var95Loss, 2)} · ${fixed(r.es95Loss, 2)}`,
        },
      ];
    },
    description:
      "Multi-horizon seeded Monte Carlo simulator with optional Student-t fat-tail shocks (< 50 df) and P5-P95 percentile fan.",
    fields: [
      field("capital", "Starting capital", "10000"),
      field("mu", "Expected annual return", "0.08"),
      field("sigma", "Annual volatility", "0.18"),
      field("years", "Horizon (years)", "5"),
      field("steps", "Steps per year", "12"),
      field("paths", "Simulated paths", "500"),
      field("df", "Tail degrees of freedom (50+ = normal)", "5"),
      field("seed", "Random seed", "31"),
    ],
    section: "monte-carlo",
    title: "Monte Carlo portfolio simulator",
  },
  {
    compute: (v) => {
      const r = confidenceHypothesisAnalysis({
        confidenceLevel: readNumber(v, "conf", "Confidence level"),
        nullMeanAnnual: readNumber(v, "nullMean", "Null annual return"),
        periodsPerYear: readNumber(v, "periods", "Periods per year"),
        returns: readSeries(v, "returns", "Period returns"),
      });
      return [
        {
          label: "Annualised mean ± SE",
          value: `${pct(r.annualMean, 2)} ± ${pct(r.standardErrorAnnual, 2)}`,
        },
        {
          label: "Confidence interval",
          value: `${pct(r.ciLow, 2)} to ${pct(r.ciHigh, 2)}`,
        },
        {
          label: "t-statistic · two-sided p-value",
          value: `${fixed(r.tStatistic, 2)} · ${fixed(r.pValueTwoSided, 4)}`,
        },
        {
          label: "Sharpe ± standard error",
          value: `${fixed(r.annualSharpe, 2)} ± ${fixed(r.sharpeStandardError, 2)}`,
        },
        {
          label: "Years needed for t = 2 · t = 3",
          value:
            r.yearsForT2 === null || r.yearsForT3 === null
              ? "Zero edge: cannot estimate"
              : `${fixed(r.yearsForT2, 1)}y · ${fixed(r.yearsForT3, 1)}y`,
        },
        {
          label: "Multiple-testing bar (|t| ≥ 3)",
          value: r.passesT3MultipleTesting
            ? "Clears t ≥ 3 threshold"
            : "Below t = 3 threshold",
        },
      ];
    },
    description:
      "Confidence interval for mean return, two-sided hypothesis test, Sharpe standard error, and track-record years required to pass t = 2 and t = 3.",
    fields: [
      returnsField("returns", "Period returns", SAMPLE_RETURNS_A),
      field("periods", "Periods per year", "252"),
      field("conf", "Confidence level", "0.95"),
      field("nullMean", "Null annual return", "0"),
    ],
    section: "hypothesis-test",
    title: "Confidence intervals and hypothesis test",
  },
  {
    compute: (v) => {
      const r = autocorrelationMeanReversion({
        maxLag: readNumber(v, "maxLag", "Maximum lag"),
        series: readSeries(v, "series", "Series"),
      });
      return [
        { label: "Lag-1 autocorrelation", value: fixed(r.lag1Phi, 3) },
        {
          label: "95% white-noise band (±1.96/√n)",
          value: `±${fixed(r.significanceBand, 3)}`,
        },
        {
          label: "Estimated OU half-life",
          value:
            r.halfLifePeriods === null
              ? "Not mean-reverting"
              : `${fixed(r.halfLifePeriods, 2)} periods`,
        },
        {
          label: "Lag-1 memory regime",
          value: {
            "mean-reverting": "Negative lag-1 autocorrelation (oscillating)",
            momentum: "Positive lag-1 autocorrelation (persistent)",
            "near-random": "Inside noise band (near random walk)",
          }[r.regime],
        },
      ];
    },
    description:
      "Sample autocorrelation function (ACF) across lags with ±1.96/√n significance bands and Ornstein-Uhlenbeck mean-reversion half-life.",
    fields: [
      returnsField("series", "Series (returns or spread)", SAMPLE_RETURNS_A),
      field("maxLag", "Maximum lag", "8"),
    ],
    section: "autocorrelation",
    title: "Autocorrelation and mean reversion",
  },
  {
    compute: (v) => {
      const r = backtestOverfittingAnalysis({
        excessKurtosis: readNumber(v, "kurt", "Excess kurtosis"),
        inSampleSharpe: readNumber(v, "isSharpe", "In-sample Sharpe"),
        observations: readNumber(v, "obs", "Daily observations"),
        outOfSampleSharpe: readNumber(v, "oosSharpe", "Out-of-sample Sharpe"),
        skewness: readNumber(v, "skew", "Return skewness"),
        trialsTested: readNumber(v, "trials", "Independent trials tested"),
      });
      return [
        {
          label: "Expected max noise Sharpe (N trials)",
          value: fixed(r.expectedMaxNoiseSharpe, 2),
        },
        {
          label: "Deflated Sharpe probability",
          value: pct(r.deflatedSharpeProbability, 1),
        },
        {
          label: "In-sample → out-of-sample decay",
          value: pct(r.sharpeDecayFraction, 1),
        },
        {
          label: "Overfitting risk tier",
          value: {
            high: "High overfitting risk",
            low: "Low overfitting risk",
            moderate: "Moderate overfitting risk",
          }[r.riskTier],
        },
      ];
    },
    description:
      "Bailey–López de Prado multiple-testing haircut (Deflated Sharpe Ratio) and in-sample vs out-of-sample Sharpe decay.",
    fields: [
      field("isSharpe", "In-sample Sharpe", "1.6"),
      field("oosSharpe", "Out-of-sample Sharpe", "0.75"),
      field("trials", "Independent trials tested", "40"),
      field("obs", "Daily observations", "504"),
      field("skew", "Return skewness", "-0.3"),
      field("kurt", "Excess kurtosis", "2.0"),
    ],
    section: "overfitting",
    title: "Backtest overfitting and DSR",
  },
  {
    compute: (v) => {
      const r = bondPricingAnalysis({
        couponRate: readNumber(v, "coupon", "Coupon rate"),
        faceValue: readNumber(v, "face", "Face value"),
        paymentsPerYear: readNumber(v, "freq", "Coupons per year"),
        years: readNumber(v, "years", "Years to maturity"),
        yieldRate: readNumber(v, "ytm", "Yield to maturity"),
        yieldShockBps: readNumber(v, "shock", "Yield shock (bps)"),
      });
      return [
        { label: "Bond price", value: fixed(r.price, 2) },
        { label: "Current yield", value: pct(r.currentYield, 2) },
        {
          label: "Macaulay · Modified duration",
          value: `${fixed(r.macaulayDuration, 2)}y · ${fixed(r.modifiedDuration, 2)}y`,
        },
        {
          label: "Convexity · DV01",
          value: `${fixed(r.convexity, 2)} · ${fixed(r.dv01, 4)}`,
        },
        {
          label: "Shocked price (exact vs approx)",
          value: `${fixed(r.shockedExactPrice, 2)} vs ${fixed(r.shockedApproxPrice, 2)}`,
        },
      ];
    },
    description:
      "Fixed-rate bond present value, Macaulay and Modified duration, convexity, DV01, and yield-shock sensitivity curve.",
    fields: [
      field("face", "Face value", "1000"),
      field("coupon", "Annual coupon rate", "0.05"),
      field("ytm", "Yield to maturity", "0.045"),
      field("years", "Years to maturity", "10"),
      field("freq", "Coupons per year (1, 2, 4)", "2"),
      field("shock", "Yield shock (bps)", "100"),
    ],
    section: "bond-pricing",
    title: "Bond pricing, duration and convexity",
  },
  {
    compute: (v) => {
      const r = forwardPricingAnalysis({
        carryYield: readNumber(v, "carry", "Dividend or carry yield"),
        daysToExpiry: readNumber(v, "days", "Days to expiry"),
        observedForward: readNumber(v, "observed", "Observed forward price"),
        riskFreeRate: readNumber(v, "rate", "Risk-free rate (annual)"),
        spot: readNumber(v, "spot", "Spot price"),
        tolerance: readNumber(v, "tolerance", "Tolerance"),
      });
      return [
        { label: "Fair forward price", value: fixed(r.fairForward, 3) },
        { label: "Observed basis (F − S)", value: fixed(r.basis, 3) },
        {
          label: "Arbitrage gap (obs − fair)",
          value: fixed(r.arbitrageGap, 3),
        },
        {
          label: "Implied annualised carry",
          value: pct(r.impliedCarryAnnual, 2),
        },
        {
          label: "No-arbitrage check",
          value: {
            "cash-and-carry": "Forward rich (cash-and-carry parity gap)",
            "inside-tolerance": "Inside no-arbitrage tolerance",
            "reverse-carry": "Forward cheap (reverse carry parity gap)",
          }[r.signal],
        },
      ];
    },
    description:
      "Law of One Price forward valuation F = S·e^((r − q)T), implied carry, and term structure across horizons.",
    fields: [
      field("spot", "Spot price", "100"),
      field("rate", "Risk-free rate (annual)", "0.045"),
      field("carry", "Dividend or carry yield", "0.015"),
      field("days", "Days to expiry", "180"),
      field("observed", "Observed forward price", "101.8"),
      field("tolerance", "Tolerance", "0.10"),
    ],
    section: "forward-pricing",
    title: "Forwards and law of one price",
  },
  {
    compute: (v) => {
      const r = binomialOptionTree({
        daysToExpiry: readNumber(v, "days", "Days to expiry"),
        dividendYield: readNumber(v, "dividend", "Dividend yield"),
        rate: readNumber(v, "rate", "Risk-free rate"),
        spot: readNumber(v, "spot", "Spot"),
        steps: readNumber(v, "steps", "Tree steps"),
        strike: readNumber(v, "strike", "Strike"),
        volatility: readNumber(v, "vol", "Implied volatility"),
      });
      return [
        {
          label: "European call · put (CRR)",
          value: `${fixed(r.europeanCall, 3)} · ${fixed(r.europeanPut, 3)}`,
        },
        {
          label: "American call · put (CRR)",
          value: `${fixed(r.americanCall, 3)} · ${fixed(r.americanPut, 3)}`,
        },
        {
          label: "Early-exercise put premium",
          value: fixed(r.earlyExercisePutPremium, 4),
        },
        {
          label: "Black-Scholes call · tree error",
          value: `${fixed(r.bsmCall, 3)} · ${fixed(r.callErrorVsBsm, 4)}`,
        },
        {
          label: "Up factor u · down factor d · risk-neutral p",
          value: `${fixed(r.upFactor, 4)} · ${fixed(r.downFactor, 4)} · ${fixed(r.riskNeutralProbability, 4)}`,
        },
      ];
    },
    description:
      "Cox-Ross-Rubinstein binomial tree for European and American options, early-exercise premium, and convergence to Black-Scholes.",
    fields: [...optionFields, field("steps", "Tree steps (1 to 80)", "25")],
    section: "binomial-tree",
    title: "Binomial option tree (CRR)",
  },
  {
    compute: (v) => {
      const parsed = QuantRoadmapRiskReportInputSchema.safeParse({
        confidence: readNumber(v, "confidence", "VaR confidence"),
        horizonPeriods: readNumber(v, "horizon", "Horizon periods"),
        maxWeight: readNumber(v, "maxWeight", "Max sleeve weight"),
        periodsPerYear: readNumber(v, "periods", "Periods per year"),
        riskFreeAnnual: readNumber(v, "rf", "Risk-free rate"),
        seed: readNumber(v, "seed", "Random seed"),
        simulations: readNumber(v, "simulations", "Monte Carlo scenarios"),
        sleeves: [
          {
            name: "Defined-risk Sleeve A",
            returns: readSeries(v, "a", "Sleeve A returns"),
          },
          {
            name: "Defined-risk Sleeve B",
            returns: readSeries(v, "b", "Sleeve B returns"),
          },
          {
            name: "Defined-risk Sleeve C",
            returns: readSeries(v, "c", "Sleeve C returns"),
          },
        ],
        tailDf: readNumber(v, "df", "Student-t degrees of freedom"),
      });
      if (!parsed.success) {
        const summary = parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; ");
        throw new CalculatorInputError(summary);
      }
      const report = computeQuantRoadmapRiskReport(parsed.data);
      return [
        {
          label: "Max-Sharpe capped weights",
          value: `${list(report.maxSharpe.weights, (x) => pct(x, 0))} · Sharpe ${fixed(report.maxSharpe.sharpe, 2)}`,
        },
        {
          label: "Min-variance vs equal-weight vol",
          value: `${pct(report.minVariance.annualVolatility)} vs ${pct(report.equalWeight.annualVolatility)}`,
        },
        {
          label: "Student-t vs Normal VaR",
          value: `${pct(report.monteCarlo.studentTVar)} vs ${pct(report.monteCarlo.normalVar)}`,
        },
        {
          label: "Student-t vs Normal ES",
          value: `${pct(report.monteCarlo.studentTEs)} vs ${pct(report.monteCarlo.normalEs)}`,
        },
        {
          label: "Horizon median · P5–P95 multiple",
          value: `${fixed(report.monteCarlo.medianMultiple, 2)}× · ${fixed(report.monteCarlo.p5Multiple, 2)}× to ${fixed(report.monteCarlo.p95Multiple, 2)}×`,
        },
        {
          label: "Probability of horizon loss",
          value: pct(report.monteCarlo.lossProbability, 1),
        },
      ];
    },
    description:
      "Capstone Quant Roadmap optimizer and risk report: sleeve mean error bars, capped-weight Markowitz frontier, and Student-t fat-tail Monte Carlo VaR/ES. Defined-risk options sleeves only (no shares, no orders).",
    fields: [
      ...threeAssets,
      field("periods", "Periods per year", "252"),
      field("rf", "Risk-free rate (annual)", "0.04"),
      field("maxWeight", "Max sleeve weight cap", "0.50"),
      field("df", "Student-t tail df", "5"),
      field("horizon", "Forecast horizon (periods)", "21"),
      field("simulations", "Monte Carlo scenarios", "1000"),
      field("confidence", "VaR confidence", "0.95"),
      field("seed", "Random seed", "19"),
    ],
    section: "roadmap-report",
    title: "Portfolio optimizer and risk report",
  },
  {
    compute: (v) => {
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
      return [
        {
          label: "Net debit · total spend",
          value: `$${fixed(r.netDebitPerShare, 2)}/sh · $${fixed(r.totalDebitDollars, 0)} (${pct(r.debitNlvPct)} NLV)`,
        },
        {
          label: "Upside rally safety margin",
          value: `${r.rallySafe ? "Safe" : "At risk"} (${r.upsideSafetyMargin >= 0 ? "+" : ""}$${fixed(r.upsideSafetyMargin, 2)}/sh)`,
        },
        {
          label: "Long intrinsic · extrinsic",
          value: `$${fixed(r.longIntrinsic, 2)} · $${fixed(r.longExtrinsic, 2)}`,
        },
        {
          label: "IV term spread · annualized short yield",
          value: `${r.ivTermSpread >= 0 ? "+" : ""}${pct(r.ivTermSpread)} · ${pct(r.annualizedShortYield)}`,
        },
        {
          label: "Net Delta · Theta/d · Vega",
          value: `${fixed(r.netDelta, 2)} · $${fixed(r.netThetaPerDay, 2)}/d · $${fixed(r.netVega, 2)}`,
        },
        {
          label: "Vertex policy check",
          value: r.policyPassed
            ? `Pass (${r.isLeaps ? "LEAPS <=6%" : "Short <=2%"} & <=2% max-loss)`
            : r.policyReasons.join(" "),
        },
      ];
    },
    description:
      "Poor Man's Covered Call (PMCC) diagonal and calendar term-structure analyzer. Checks upside rally safety margin, IV differential, Greeks, and Vertex defined-risk / earnings-week / 3x-ETF exclusions.",
    fields: [
      field("spot", "Spot", "100"),
      field("longStrike", "Long call strike (deep ITM)", "80"),
      field("longDays", "Long LEAPS days", "400"),
      field("longIv", "Long IV (annual)", "0.24"),
      field("shortStrike", "Short call strike (OTM)", "110"),
      field("shortDays", "Short call days", "30"),
      field("shortIv", "Short IV (annual)", "0.27"),
      field("rate", "Risk-free rate", "0.04"),
      field("dividend", "Dividend yield", "0"),
      field("nlv", "Account NLV ($)", "250000"),
      field("contracts", "Contracts", "1"),
      field("earnings", "Earnings in short window (0=no, 1=yes)", "0"),
      field("leveraged", "3x leveraged ETF (0=no, 1=yes)", "0"),
    ],
    section: "pmcc-diagonal",
    title: "PMCC diagonal & calendar term structure",
  },
  {
    compute: (v) => {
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
      return [
        {
          label: "Defined-risk hedge structure",
          value:
            r.direction === "balanced"
              ? "Balanced (no hedge needed)"
              : `${r.direction === "put-debit-spread" ? "SPY Put Debit Spread" : "SPY Call Debit Spread"} · ${r.recommendedContracts} contract(s)`,
        },
        {
          label: "Hedge debit · max payoff",
          value: `$${fixed(r.hedgeCostDollars, 0)} (${pct(r.hedgeCostNlvPct)} NLV) · max +$${fixed(r.maxHedgePayoffDollars, 0)}`,
        },
        {
          label: "Residual SPY beta-delta",
          value: `${fixed(r.residualBetaDelta, 1)} sh (${pct(r.hedgeEfficiencyPct, 0)} neutralized)`,
        },
        {
          label: "SPY-equivalent exposure · +1% SPY Δ shift",
          value: `$${fixed(r.spyNotionalExposure, 0)} · ${r.onePctSpyDeltaShift >= 0 ? "+" : ""}${fixed(r.onePctSpyDeltaShift, 1)} sh`,
        },
        {
          label: "Portfolio Gamma · Theta/d · Vega",
          value: `${fixed(r.portfolioGamma, 2)} · $${fixed(r.portfolioTheta, 0)}/d · $${fixed(r.portfolioVega, 0)}`,
        },
        {
          label: "2% NLV max-loss gate",
          value: r.cappedByRiskGate
            ? `Capped from ${r.rawContracts} to ${r.capContracts} contract(s) (no shares ever)`
            : `Within 2% NLV cap (max ${r.capContracts} contracts; no shares ever)`,
        },
      ];
    },
    description:
      "Aggregates SPY beta-weighted portfolio Greeks and sizes a defined-risk vertical debit spread hedge inside the 2% NLV max-loss gate. Never proposes short shares.",
    fields: [
      field("spySpot", "SPY spot ($)", "580"),
      field("betaDelta", "Portfolio SPY beta-delta (sh)", "250"),
      field("gamma", "Portfolio gamma", "4.5"),
      field("theta", "Portfolio theta ($/day)", "-45"),
      field("vega", "Portfolio vega ($/1% IV)", "180"),
      field("width", "Hedge spread width ($)", "15"),
      field("debit", "Hedge spread debit ($)", "4.5"),
      field("spreadDelta", "Hedge spread |net delta|", "0.25"),
      field("nlv", "Account NLV ($)", "250000"),
    ],
    section: "delta-neutral-hedge",
    title: "Portfolio Greeks & defined-risk delta hedge",
  },
  {
    compute: (v) => {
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
      return [
        {
          label: "VIX curve regime",
          value: `${r.regime} (VIX/VIX3M ${fixed(r.vixRatio, 2)})`,
        },
        {
          label: "Effective hedge budget",
          value: `$${fixed(r.budgetDollars, 0)} (${pct(r.effectiveBudgetPct)} NLV${r.budgetCappedByPolicy ? ", capped at 2%" : ""})`,
        },
        {
          label: "Strongest at -20% SPY crash",
          value: r.bestAt20Drop,
        },
        ...r.strategies.map((s) => ({
          label: s.label,
          value: `${s.contracts} ct ($${fixed(s.spendDollars, 0)}) · -20% payoff $${fixed(s.payoffAt20Drop, 0)} (${fixed(s.multipleAt20Drop, 1)}x) · -30% $${fixed(s.payoffAt30Drop, 0)}`,
        })),
      ];
    },
    description:
      "Classifies VIX contango/backwardation and compares three defined-risk crash hedges inside a <=2% NLV budget across -10%, -20%, and -30% SPY shocks.",
    fields: [
      field("portfolio", "Portfolio value ($)", "250000"),
      field("budgetPct", "Hedge budget (fraction of NLV)", "0.015"),
      field("vixSpot", "VIX spot", "16"),
      field("vix3m", "VIX3M (3-month vol)", "19"),
      field("spySpot", "SPY spot ($)", "580"),
      field("spyIv", "SPY IV (annual)", "0.17"),
      field("days", "Hedge horizon (days)", "60"),
      field("rate", "Risk-free rate", "0.04"),
    ],
    section: "tail-hedge-compare",
    title: "VIX term-structure & tail-hedge comparator",
  },
  {
    compute: (v) => {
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
      return [
        {
          label: "Implied vs median historical move",
          value: `±${fixed(r.impliedMovePct, 2)}% vs ±${fixed(r.historicalMedianMovePct, 2)}% (${fixed(r.impliedToRealizedRatio, 2)}x · ${r.pricingStance})`,
        },
        {
          label: "ATM straddle · historical mean",
          value: `$${fixed(r.atmStraddlePrice, 2)} · ±${fixed(r.historicalMeanMovePct, 2)}%`,
        },
        {
          label: "Long debit spread cost · 2% NLV max size",
          value: `$${fixed(r.debitSpreadEntryCost, 2)}/sh · max ${r.maxContractsWithin2PctNlv} contract(s)`,
        },
        {
          label: "Short options / credit spreads",
          value: `${r.shortOptionsPolicyStatus}: no short options during earnings week (2026-12-12)`,
        },
        ...r.scenarios.map((s) => ({
          label: `Post-crush debit spread at +${fixed(s.moveMultiple, 1)}x implied`,
          value: `Spot $${fixed(s.spotAfter, 2)} · value $${fixed(s.debitSpreadValue, 2)} (${s.debitSpreadPnlPct >= 0 ? "+" : ""}${pct(s.debitSpreadPnlPct, 1)})`,
        })),
      ];
    },
    description:
      "Compares ATM straddle implied move against historical realized earnings moves and models post-earnings IV crush on a defined-risk debit spread. Blocks short options during earnings week per owner policy.",
    fields: [
      field("spot", "Spot ($)", "200"),
      field("days", "Days to expiry", "5"),
      field("preIv", "Pre-earnings IV (annual)", "0.85"),
      field("postIv", "Post-earnings IV (annual)", "0.35"),
      field(
        "histMoves",
        "Historical absolute earnings moves (%)",
        "4.2 6.8 3.1 8.5 5.4 6.1",
        "series"
      ),
      field("rate", "Risk-free rate", "0.04"),
      field("dividend", "Dividend yield", "0"),
      field("nlv", "Account NLV ($)", "250000"),
    ],
    section: "earnings-iv-crush",
    title: "Earnings implied-move & IV-crush analyzer",
  },
  {
    compute: (v) => {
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
      return [
        {
          label: "Total contracts · full premium (gap risk)",
          value: `${r.totalContracts} contract(s) · $${fixed(r.totalPremiumDollars, 0)} (${pct(r.actualPremiumNlvPct)} NLV${r.cappedBy2PctGate ? ", capped at 2%" : ""})`,
        },
        {
          label: "Planned stop risk · trailing trigger",
          value: `$${fixed(r.totalStopRiskDollars, 0)} · trail stop $${fixed(r.trailingStopTriggerPrice, 2)}`,
        },
        {
          label: "Loser exit deadline (3d before expiry)",
          value: `${r.loserExitDte} trading day(s) remaining max hold`,
        },
        ...r.tranches.map((t) => ({
          label: `Tranche ${t.tranche}`,
          value: `${t.contracts} ct ($${fixed(t.entryCostDollars, 0)}) · target $${fixed(t.targetPrice, 2)} (${fixed(t.rMultiple, 2)}R)`,
        })),
      ];
    },
    description:
      "Plans 3-tranche defined-risk option scaling, partial profit targets, and trailing stop while enforcing the 2% NLV gap-risk cap and 3-days-before-expiry loser exit rule.",
    fields: [
      field("nlv", "Account NLV ($)", "250000"),
      field("budgetPct", "Risk budget (fraction of NLV)", "0.02"),
      field("entry", "Option entry price ($)", "4.00"),
      field("stop", "Option stop price ($)", "2.50"),
      field("target1", "Target 1 price ($)", "6.00"),
      field("target2", "Target 2 price ($)", "8.50"),
      field("trailPct", "Trailing stop from T2 (fraction)", "0.20"),
      field("days", "Days to expiry", "45"),
    ],
    section: "option-scaling-plan",
    title: "Fixed-risk option scaling & trailing planner",
  },
]);

export type CalculatorOutcome =
  | Readonly<{ ok: true; rows: readonly ResultRow[] }>
  | Readonly<{ ok: false; message: string }>;

/** Runs a calculator and turns input and range errors into a message for the user. */
export const runCalculator = (
  calculator: Calculator,
  values: FieldValues
): CalculatorOutcome => {
  try {
    return { ok: true, rows: calculator.compute(values) };
  } catch (error) {
    if (
      error instanceof CalculatorInputError ||
      error instanceof RangeError ||
      error instanceof QuantRoadmapReportError
    ) {
      return { message: error.message, ok: false };
    }
    throw error;
  }
};

export const defaultValues = (calculator: Calculator): Record<string, string> =>
  Object.fromEntries(calculator.fields.map((f) => [f.key, f.defaultValue]));
