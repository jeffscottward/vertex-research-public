// What: the Quant lab calculator registry: each entry names its form fields, default values and a compute function that turns the field text into result rows.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: apps/web/src/features/quant-lab/inventory.ts (which LSE tool each section replaces).
// Every calculator runs in the browser on numbers the user types; none reads account, order or engine data.
import { hestonSurface } from "./heston.ts";
import type { QuantLabSection } from "./inventory.ts";
import { avellanedaStoikov, classificationMetrics } from "./models.ts";
import { blackScholes, gammaScalping, putCallParity } from "./options.ts";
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
    if (error instanceof CalculatorInputError || error instanceof RangeError) {
      return { message: error.message, ok: false };
    }
    throw error;
  }
};

export const defaultValues = (calculator: Calculator): Record<string, string> =>
  Object.fromEntries(calculator.fields.map((f) => [f.key, f.defaultValue]));
