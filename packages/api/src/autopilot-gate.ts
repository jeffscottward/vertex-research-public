// Autopilot evaluation and the fixed verification gate. Breeding sees only in-sample results
// (evaluateInSample runs on the in-sample bars alone). The gate runs the same definition over all
// bars once (the engine is causal) and judges the out-of-sample part, forward folds, a Monte Carlo
// trade bootstrap, costs, and the deflated Sharpe ratio and Benjamini-Hochberg q-value over every
// trial of the series. Pure and deterministic. Definitions whose filters read daily series run
// with the campaign's series input (without one they are refused). A passed gate is a research
// result; it never authorizes a trade.

import {
  type AnalyticsEquityPoint,
  createRandom,
  monteCarlo,
  type ReturnStats,
  returnStats,
  seedFrom,
} from "./backtest-analytics.ts";
import type { GateProfile, StrategyFamily } from "./contracts/gate-profiles.ts";
import {
  blockBootstrapDrawdown,
  blockBootstrapMeanCi,
  cvar95,
  evaluateStrategyFamilyGate,
  getGateProfile,
  type StrategyFamilyGateInput,
  type StrategyFamilyGateReport,
} from "./gate-profiles.ts";
import {
  type OptionTwinCostInput,
  requireOptionTwinCostPass,
} from "./option-combo-stress.ts";
import {
  type BarColumns,
  downsampleIndexes,
  InstantBacktestInputError,
  type InstantRunResult,
} from "./instant-backtest-engine.ts";
import { at, mean, stdev } from "./quant-lab/quant-arrays.ts";
import {
  multipleTesting,
  type TrialReturns,
} from "./quant-lab/quant-multiple-testing.ts";
import type { StrategyDefinition } from "./strategy-dsl.ts";
import {
  runStrategyDefinition,
  type SectorQuadrantSeries,
  type StrategySeriesInput,
} from "./strategy-dsl-compile.ts";

export const AUTOPILOT_GATE = Object.freeze({
  costStressMultiple: 2,
  curvePoints: 300,
  deflatedSharpeMin: 0.95,
  fdrAlpha: 0.05,
  forwardFolds: 3,
  /** Share of the bars used for breeding and selection; the rest is out of sample. */
  inSampleFraction: 0.6,
  /** Trades needed for full fitness in sample; fewer trades scale the fitness down. */
  inSampleTradesForFullFitness: 15,
  /** The longest block indicator (250 bars) must fit into the in-sample bars. */
  minBars: 500,
  minCostBps: 1,
  minTradesOos: 8,
  minTradesTotal: 30,
  monteCarloDrawdownP5Min: -0.35,
  monteCarloProfitMin: 0.8,
  neighbourShareMin: 0.75,
  neighbourSharpeRatio: 0.5,
  oosSharpeMin: 0.5,
  version: "autopilot-gate-v1",
});

export type AutopilotGateCheckId =
  | "oosSharpe"
  | "forwardFolds"
  | "monteCarlo"
  | "deflatedSharpe"
  | "fdr"
  | "minTrades"
  | "costs"
  | "neighbours";

export type AutopilotGateCheck = Readonly<{
  id: AutopilotGateCheckId;
  label: string;
  passed: boolean;
  value: number | null;
  threshold: string;
  detail: string;
}>;

export type ReturnSummary = Omit<TrialReturns, "id">;

export type InSampleResult = Readonly<{
  fitness: number | null;
  sharpe: number | null;
  totalReturn: number;
  maxDrawdown: number;
  trades: number;
  periodsPerYear: number;
  skew: number | null;
  excessKurtosis: number | null;
  summary: ReturnSummary;
}>;

export type AutopilotLedger = Readonly<{
  key: string;
  /** Every trial on the series, including the candidate itself. */
  total: number;
  /** Correlation-calibrated effective independent trials in [1, total]; omitted uses raw total. */
  effectiveTrials?: number | null;
  /** A sample of other trials, without the candidate. */
  others: readonly TrialReturns[];
}>;

export type Stage2OptionTwinStatus = "passed" | "failed" | "not-evaluated";

export type GateReport = Readonly<{
  version: string;
  passed: boolean;
  strategyFamily?: StrategyFamily;
  stage2OptionTwinStatus?: Stage2OptionTwinStatus;
  strategyFamilyReport?: StrategyFamilyGateReport;
  checks: readonly AutopilotGateCheck[];
  splitT: string;
  oos: Readonly<{
    sharpe: number | null;
    totalReturn: number;
    cagr: number | null;
    maxDrawdown: number;
    trades: number;
  }>;
  folds: readonly Readonly<{ from: string; to: string; totalReturn: number }>[];
  monteCarlo: Readonly<{
    probabilityOfProfit: number;
    drawdownP5: number;
    finalP5: number;
    finalP50: number;
  }> | null;
  deflatedSharpe: Readonly<{
    effectiveTrials?: number;
    probability: number;
    sharpe: number;
    expectedMaxSharpe: number;
    trials: number;
  }> | null;
  fdr: Readonly<{ qValue: number; tested: number; discoveries: number }> | null;
  costStress: Readonly<{ costBps: number; oosSharpe: number | null }>;
  tradesTotal: number;
  curve: readonly AnalyticsEquityPoint[];
}>;

export const splitIndex = (size: number): number =>
  Math.floor(size * AUTOPILOT_GATE.inSampleFraction);

const iso = (bars: BarColumns, index: number): string =>
  new Date(bars.t[index] as number).toISOString();

const slice = (bars: BarColumns, end: number): BarColumns => ({
  c: bars.c.subarray(0, end),
  h: bars.h.subarray(0, end),
  l: bars.l.subarray(0, end),
  o: bars.o.subarray(0, end),
  t: bars.t.subarray(0, end),
});

const points = (
  bars: BarColumns,
  equity: Float64Array,
  from: number,
  to: number
): AnalyticsEquityPoint[] => {
  const result: AnalyticsEquityPoint[] = [];
  for (let index = from; index < to; index += 1)
    result.push({ equity: equity[index] as number, t: iso(bars, index) });
  return result;
};

const statsOf = (series: readonly AnalyticsEquityPoint[]) => {
  const stats = returnStats(series);
  if (stats === null)
    throw new InstantBacktestInputError("Bar times must increase");
  return stats;
};

// Engine equity starts at 1 and stays above 0 (long only, no leverage).
const summaryOf = (series: readonly AnalyticsEquityPoint[]): ReturnSummary => {
  const returns = series
    .slice(1)
    .map((point, index) => point.equity / at(series, index).equity - 1);
  return {
    firstT: at(series, 0).t,
    lastT: at(series, series.length - 1).t,
    meanReturn: mean(returns),
    returns: returns.length,
    stdReturn: stdev(returns),
  };
};

const requireBars = (bars: BarColumns): void => {
  if (bars.c.length < AUTOPILOT_GATE.minBars)
    throw new InstantBacktestInputError(
      `Autopilot needs at least ${AUTOPILOT_GATE.minBars} bars; got ${bars.c.length}`
    );
};

/**
 * One engine run of a candidate: with `series` (the campaign filters' daily series) the engine
 * reads series filters, without it it refuses them.
 */
const runDefinition = (
  bars: BarColumns,
  definition: StrategyDefinition,
  costBps: number,
  sectorQuadrants: SectorQuadrantSeries | undefined,
  series: StrategySeriesInput | undefined
): InstantRunResult =>
  runStrategyDefinition(
    bars,
    definition,
    costBps,
    undefined,
    sectorQuadrants,
    undefined,
    series === undefined ? {} : { series: true },
    series
  );

/** Per-bar in-sample returns of one definition; used for correlation calibration of N_eff. */
export const inSampleReturns = (
  bars: BarColumns,
  definition: StrategyDefinition,
  costBps: number,
  sectorQuadrants?: SectorQuadrantSeries,
  dailySeries?: StrategySeriesInput
): number[] => {
  requireBars(bars);
  const end = splitIndex(bars.c.length);
  const inSample = slice(bars, end);
  const run = runDefinition(
    inSample,
    definition,
    costBps,
    sectorQuadrants,
    dailySeries
  );
  const returns: number[] = [];
  for (let index = 1; index < end; index += 1) {
    returns.push(
      (run.equity[index] as number) / (run.equity[index - 1] as number) - 1
    );
  }
  return returns;
};

/** Runs the definition on the in-sample bars only and scores it. Breeding uses nothing else. */
export const evaluateInSample = (
  bars: BarColumns,
  definition: StrategyDefinition,
  costBps: number,
  sectorQuadrants?: SectorQuadrantSeries,
  dailySeries?: StrategySeriesInput
): InSampleResult => {
  requireBars(bars);
  const end = splitIndex(bars.c.length);
  const inSample = slice(bars, end);
  const run = runDefinition(
    inSample,
    definition,
    costBps,
    sectorQuadrants,
    dailySeries
  );
  const series = points(inSample, run.equity, 0, end);
  const stats = statsOf(series);
  const trades = run.trades.length;
  return {
    excessKurtosis: stats.excessKurtosis,
    fitness:
      stats.sharpe === null || trades === 0
        ? null
        : stats.sharpe *
          Math.min(1, trades / AUTOPILOT_GATE.inSampleTradesForFullFitness),
    maxDrawdown: stats.maxDrawdown,
    periodsPerYear: stats.periodsPerYear,
    sharpe: stats.sharpe,
    skew: stats.skew,
    summary: summaryOf(series),
    totalReturn: stats.totalReturn,
    trades,
  };
};

const outOfSample = (bars: BarColumns, run: InstantRunResult, end: number) =>
  statsOf(points(bars, run.equity, end - 1, bars.c.length));

/** Annualized out-of-sample Sharpe ratio of a full run; used for parameter neighbours. */
export const outOfSampleSharpe = (
  bars: BarColumns,
  definition: StrategyDefinition,
  costBps: number,
  sectorQuadrants?: SectorQuadrantSeries,
  series?: StrategySeriesInput
): number | null => {
  requireBars(bars);
  return outOfSample(
    bars,
    runDefinition(bars, definition, costBps, sectorQuadrants, series),
    splitIndex(bars.c.length)
  ).sharpe;
};

// A null Sharpe means the window's returns had no variance (flat equity, no trades); say so instead of "n/a".
const SHARPE_NOT_COMPUTED =
  "not computed: the out-of-sample equity did not move, so there is no return variance";

const format = (
  value: number | null,
  digits = 2,
  missing = SHARPE_NOT_COMPUTED
): string => (value === null ? missing : value.toFixed(digits));

const check = (
  id: AutopilotGateCheckId,
  label: string,
  passed: boolean,
  value: number | null,
  threshold: string,
  detail: string
): AutopilotGateCheck => ({ detail, id, label, passed, threshold, value });

const foldsOf = (bars: BarColumns, equity: Float64Array, end: number) => {
  const size = bars.c.length;
  const width = Math.floor((size - end) / AUTOPILOT_GATE.forwardFolds);
  return Array.from({ length: AUTOPILOT_GATE.forwardFolds }, (_, fold) => {
    const from = end + fold * width;
    const to = fold === AUTOPILOT_GATE.forwardFolds - 1 ? size : from + width;
    return {
      from: iso(bars, from),
      to: iso(bars, to - 1),
      totalReturn:
        (equity[to - 1] as number) / (equity[from - 1] as number) - 1,
    };
  });
};

const curveOf = (bars: BarColumns, equity: Float64Array) =>
  downsampleIndexes(bars.c.length, AUTOPILOT_GATE.curvePoints).map((index) => ({
    equity: equity[index] as number,
    t: iso(bars, index),
  }));

const dsrCheckDetail = (
  dsr: Readonly<{
    effectiveTrials?: number;
    expectedMaxSharpe: number;
  }> | null,
  reason: string | null,
  total: number
): string => {
  if (dsr === null) return String(reason);
  if (
    dsr.effectiveTrials !== undefined &&
    Math.abs(dsr.effectiveTrials - total) >= 0.05
  ) {
    return `In-sample Sharpe deflated for ${dsr.effectiveTrials.toFixed(1)} effective independent trials (from ${total} raw trials) on this series (expected maximum ${format(dsr.expectedMaxSharpe, 4)} per bar).`;
  }
  return `In-sample Sharpe deflated for ${total} trials on this series (expected maximum ${format(dsr.expectedMaxSharpe, 4)} per bar).`;
};

type GateMonteSummary = NonNullable<GateReport["monteCarlo"]>;

const resolveMonteSummary = (
  oosTradeReturns: readonly number[],
  profile: GateProfile | null,
  seed: string
): GateMonteSummary | null => {
  if (oosTradeReturns.length === 0) return null;
  if (profile === null) {
    const monte = monteCarlo(
      oosTradeReturns,
      1,
      "bootstrap",
      createRandom(seedFrom(seed))
    );
    return {
      drawdownP5: monte.maxDrawdown.p5,
      finalP5: monte.finalPnl.p5,
      finalP50: monte.finalPnl.p50,
      probabilityOfProfit: monte.probabilityOfProfit,
    };
  }
  const block = blockBootstrapDrawdown(
    oosTradeReturns,
    profile.bootstrapAndStress.defaultBlockLength,
    1000,
    seed
  );
  if (block === null) return null;
  return {
    drawdownP5: block.drawdownP5,
    finalP5: block.finalP5 - 1,
    finalP50: block.finalP50 - 1,
    probabilityOfProfit: block.probabilityOfProfit,
  };
};

const tradeProfitFactor = (returns: readonly number[]): number | null => {
  let grossProfit = 0;
  let grossLoss = 0;
  for (const r of returns) {
    if (r > 0) grossProfit += r;
    else grossLoss += Math.abs(r);
  }
  if (grossLoss === 0) return grossProfit > 0 ? Number.POSITIVE_INFINITY : null;
  return grossProfit / grossLoss;
};

const tradeAvgWinToLoss = (returns: readonly number[]): number | null => {
  const wins = returns.filter((r) => r > 0);
  const losses = returns.filter((r) => r < 0);
  if (wins.length === 0) return null;
  if (losses.length === 0) return Number.POSITIVE_INFINITY;
  return mean(wins) / mean(losses.map((r) => Math.abs(r)));
};

const primaryMetricCheck = (
  oos: ReturnStats,
  oosTradeReturns: readonly number[],
  profile: GateProfile | null,
  seed: string
): AutopilotGateCheck => {
  const gate = AUTOPILOT_GATE;
  if (profile === null) {
    return check(
      "oosSharpe",
      "Out-of-sample Sharpe",
      oos.sharpe !== null && oos.sharpe >= gate.oosSharpeMin,
      oos.sharpe,
      `>= ${gate.oosSharpeMin}`,
      `Annualized Sharpe ratio on the last ${Math.round((1 - gate.inSampleFraction) * 100)}% of the bars: ${format(oos.sharpe)}.`
    );
  }
  const pf = tradeProfitFactor(oosTradeReturns);
  const pfOk =
    profile.metrics.profitFactorMin === null ||
    (pf !== null && pf >= profile.metrics.profitFactorMin);
  const ddOk = oos.maxDrawdown >= profile.metrics.maxOosDrawdownMin;
  const cvar =
    profile.metrics.cvar95MinPctNlv === null ? null : cvar95(oosTradeReturns);
  const cvarOk =
    profile.metrics.cvar95MinPctNlv === null ||
    (cvar !== null && cvar >= profile.metrics.cvar95MinPctNlv - 1e-6);
  const expCi = profile.metrics.requirePositiveExpectancyCi
    ? blockBootstrapMeanCi(
        oosTradeReturns,
        profile.bootstrapAndStress.defaultBlockLength,
        1000,
        `${seed}:expectancy`
      )
    : null;
  const expCiOk =
    !profile.metrics.requirePositiveExpectancyCi ||
    (expCi !== null && expCi.mean > 0 && expCi.ciLower > 0);

  if (profile.metrics.oosSharpeMin !== null) {
    const pfMin = profile.metrics.profitFactorMin as number;
    return check(
      "oosSharpe",
      "Out-of-sample Sharpe",
      oos.sharpe !== null &&
        oos.sharpe >= profile.metrics.oosSharpeMin &&
        ddOk &&
        pfOk &&
        cvarOk &&
        expCiOk,
      oos.sharpe,
      `>= ${profile.metrics.oosSharpeMin} (DD >= ${profile.metrics.maxOosDrawdownMin * 100}%, PF >= ${pfMin})`,
      `Annualized Sharpe ratio on the last ${Math.round((1 - gate.inSampleFraction) * 100)}% of the bars: ${format(oos.sharpe)}.`
    );
  }
  const calmarMin = profile.metrics.calmarMin as number;
  const zeroDdWinner = oos.maxDrawdown === 0 && oos.cagr > 0;
  const calmarOk =
    zeroDdWinner || (oos.calmar !== null && oos.calmar >= calmarMin);
  const winLoss =
    profile.metrics.avgWinToLossMin === null
      ? null
      : tradeAvgWinToLoss(oosTradeReturns);
  const winLossOk =
    profile.metrics.avgWinToLossMin === null ||
    (winLoss !== null && winLoss >= profile.metrics.avgWinToLossMin);
  return check(
    "oosSharpe",
    `Primary OOS metric (${profile.family})`,
    calmarOk && pfOk && ddOk && winLossOk && cvarOk && expCiOk,
    oos.calmar,
    `Calmar >= ${calmarMin}${profile.metrics.profitFactorMin === null ? "" : `, PF >= ${profile.metrics.profitFactorMin}`}${profile.metrics.avgWinToLossMin === null ? "" : `, Win/Loss >= ${profile.metrics.avgWinToLossMin}`}, DD >= ${profile.metrics.maxOosDrawdownMin * 100}%`,
    `Calmar ${zeroDdWinner ? "zero-DD positive CAGR" : format(oos.calmar)}, DD ${(oos.maxDrawdown * 100).toFixed(1)}%.`
  );
};

const pickFamilyCheck = (
  report: StrategyFamilyGateReport,
  ids: readonly string[],
  fallbackId: AutopilotGateCheckId,
  fallbackLabel: string
): AutopilotGateCheck => {
  const matched = report.checks.filter((item) => ids.includes(item.id));
  if (matched.length === 0) {
    return check(
      fallbackId,
      fallbackLabel,
      true,
      null,
      `diagnostic (${report.family})`,
      `Not required for ${report.family}.`
    );
  }
  const first = matched[0] as StrategyFamilyGateReport["checks"][number];
  const allOk = matched.every((item) => item.diagnostic || item.passed);
  const detail = matched.map((item) => item.detail).join(" ");
  return check(
    fallbackId,
    first.label,
    allOk,
    first.value,
    first.threshold,
    detail
  );
};

export type OptionFamilyGateOverride = Omit<
  StrategyFamilyGateInput,
  | "family"
  | "seed"
  | "tradesTotal"
  | "tradesOos"
  | "oosReturns"
  | "oosMaxDrawdown"
  | "trialsTotal"
> &
  Readonly<{
    tradesTotal?: number;
    tradesOos?: number;
    oosReturns?: readonly number[];
    oosMaxDrawdown?: number;
    trialsTotal?: number;
  }>;

/**
 * Runs the fixed gate (all checks except the neighbour check, which the refine step adds). The
 * ledger total must count every trial on the series: every bred, random and neighbour candidate.
 */
export const evaluateGate = (
  input: Readonly<{
    bars: BarColumns;
    definition: StrategyDefinition;
    costBps: number;
    inSample: InSampleResult;
    ledger: AutopilotLedger;
    seed: string;
    /** Series for the definition's sector filters, when it has any. */
    sectorQuadrants?: SectorQuadrantSeries | undefined;
    /** Daily series of the definition's series filters, when it has any. */
    series?: StrategySeriesInput | undefined;
    /** Optional Layer 2 strategy family (canonical v2 ID or legacy v1 alias). */
    strategyFamily?: string | undefined;
    /** Optional Stage-2 Option-Twin input for underlying-signal-only v2 families. */
    optionTwin?: Omit<OptionTwinCostInput, "family"> | undefined;
    /** Optional options-family gate input (comboStress, layer1Audit, etc.) dispatched to evaluateStrategyFamilyGate. */
    optionGateInput?: OptionFamilyGateOverride | undefined;
  }>
): GateReport => {
  const {
    bars,
    costBps,
    definition,
    inSample,
    ledger,
    optionGateInput,
    optionTwin,
    sectorQuadrants,
    series,
    strategyFamily,
  } = input;
  const profile =
    strategyFamily === undefined ? null : getGateProfile(strategyFamily);
  const gate = AUTOPILOT_GATE;
  requireBars(bars);
  const end = splitIndex(bars.c.length);
  const run = runDefinition(bars, definition, costBps, sectorQuadrants, series);
  const oos = outOfSample(bars, run, end);
  const oosTrades = run.trades.filter((trade) => trade.entryIndex >= end);
  const folds = foldsOf(bars, run.equity, end);
  const oosTradeReturns = oosTrades.map((trade) => trade.netReturn);
  const testing = multipleTesting(
    {
      ...(ledger.effectiveTrials === undefined
        ? {}
        : { effectiveTrials: ledger.effectiveTrials }),
      ...(profile === null ? {} : { strategyFamily: profile.family }),
      key: ledger.key,
      others: ledger.others,
      scope: "autopilot",
      total: ledger.total,
    },
    {
      excessKurtosis: inSample.excessKurtosis ?? 0,
      periodsPerYear: inSample.periodsPerYear,
      returns: { id: "candidate", ...inSample.summary },
      skew: inSample.skew ?? 0,
    }
  );
  const dsr = testing.deflatedSharpe;
  const fdr = testing.benjaminiHochberg;
  const oosSharpe = oos.sharpe;
  const profitableFolds = folds.filter((fold) => fold.totalReturn > 0).length;

  // Dispatch options-native profiles directly to evaluateStrategyFamilyGate (fail-closed when
  // comboStress / layer1Audit are absent) instead of throwing on equity costBps.
  if (profile !== null && profile.costModel.kind !== "equity-bps") {
    const familyReport = evaluateStrategyFamilyGate({
      barsCount: bars.c.length,
      calmar: oos.calmar,
      deflatedSharpeProbability: dsr?.probability ?? null,
      fdrQValue: fdr?.qValue ?? null,
      oosSharpe,
      profitableFolds,
      regimesCovered: optionGateInput?.regimesCovered ?? 0,
      ...optionGateInput,
      family: profile.family,
      oosMaxDrawdown: optionGateInput?.oosMaxDrawdown ?? oos.maxDrawdown,
      oosReturns: optionGateInput?.oosReturns ?? oosTradeReturns,
      seed: input.seed,
      tradesOos: optionGateInput?.tradesOos ?? oosTrades.length,
      tradesTotal: optionGateInput?.tradesTotal ?? run.trades.length,
      trialsTotal: optionGateInput?.trialsTotal ?? ledger.total,
    });
    const blockDd = familyReport.blockDrawdown;
    const optionMonte: GateMonteSummary | null =
      blockDd === null
        ? null
        : {
            drawdownP5: blockDd.drawdownP5,
            finalP5: blockDd.finalP5 - 1,
            finalP50: blockDd.finalP50 - 1,
            probabilityOfProfit: blockDd.probabilityOfProfit,
          };
    const optionChecks: AutopilotGateCheck[] = [
      pickFamilyCheck(
        familyReport,
        [
          "oosSharpe",
          "calmar",
          "profitFactor",
          "netAlphaOverUnderlying",
          "bearishPortfolioMarginal",
          "portfolioMarginalDelta",
          "beatAlwaysOnPutBaseline",
          "bullCarryDrag",
          "expectancyCi",
          "cvar95",
          "oosMaxDrawdown",
        ],
        "oosSharpe",
        `Primary OOS metric (${profile.family})`
      ),
      pickFamilyCheck(
        familyReport,
        [
          "forwardFolds",
          "bearRegimeConditional",
          "regimeSplit",
          "matchedControl",
        ],
        "forwardFolds",
        `OOS / regime split (${profile.family})`
      ),
      pickFamilyCheck(
        familyReport,
        ["blockBootstrap", "looShockStress", "vixSpikeStress"],
        "monteCarlo",
        `Bootstrap / stress (${profile.family})`
      ),
      pickFamilyCheck(
        familyReport,
        [
          "deflatedSharpe",
          "hypothesisBudget",
          "pbo",
          "neighbours",
          "parameterPlateau",
          "placeboDateTest",
        ],
        "deflatedSharpe",
        `Multiple testing (${profile.family})`
      ),
      pickFamilyCheck(
        familyReport,
        ["fdr"],
        "fdr",
        "Benjamini-Hochberg q-value"
      ),
      pickFamilyCheck(
        familyReport,
        ["minTrades", "minYears", "minBars", "minRegimes", "eventFrequencyCap"],
        "minTrades",
        `Sample requirements (${profile.family})`
      ),
      pickFamilyCheck(
        familyReport,
        [
          "layer1Safety",
          "costStress",
          "eventWidening",
          "annualRollFriction",
          "pinAudit",
          "intradayQuoteFreshness",
          "antiChaseBounceCheck",
        ],
        "costs",
        `Layer 1 & NBBO combo cost stress (${profile.family})`
      ),
    ];
    return {
      checks: optionChecks,
      costStress: { costBps, oosSharpe },
      curve: curveOf(bars, run.equity),
      deflatedSharpe:
        dsr === null
          ? null
          : {
              ...(dsr.effectiveTrials === undefined
                ? {}
                : { effectiveTrials: dsr.effectiveTrials }),
              expectedMaxSharpe: dsr.expectedMaxSharpe,
              probability: dsr.probability,
              sharpe: dsr.sharpe,
              trials: dsr.trials,
            },
      fdr:
        fdr === null
          ? null
          : {
              discoveries: fdr.discoveries,
              qValue: fdr.qValue,
              tested: fdr.tested,
            },
      folds,
      monteCarlo: optionMonte,
      oos: {
        cagr: oos.cagr,
        maxDrawdown: oos.maxDrawdown,
        sharpe: oosSharpe,
        totalReturn: oos.totalReturn,
        trades: oosTrades.length,
      },
      passed: familyReport.researchValidationPassed,
      splitT: iso(bars, end),
      strategyFamily: profile.family,
      strategyFamilyReport: familyReport,
      tradesTotal: optionGateInput?.tradesTotal ?? run.trades.length,
      version: profile.version,
    };
  }

  const monteSummary = resolveMonteSummary(
    oosTradeReturns,
    profile,
    input.seed
  );
  const stressBps =
    Math.max(costBps, gate.minCostBps) * gate.costStressMultiple;
  const stressed = outOfSample(
    bars,
    runDefinition(bars, definition, stressBps, sectorQuadrants, series),
    end
  );
  const minFolds =
    profile === null
      ? gate.forwardFolds
      : profile.oosAndWalkForward.minProfitableFolds;
  const minTradesTotal = profile?.sample.minTradesTotal ?? gate.minTradesTotal;
  const minTradesOos = profile?.sample.minTradesOos ?? gate.minTradesOos;
  const ddP5Min =
    profile?.bootstrapAndStress.drawdownP5Min ?? gate.monteCarloDrawdownP5Min;
  const profitMin =
    profile?.bootstrapAndStress.probabilityOfProfitMin ??
    gate.monteCarloProfitMin;

  let dsrCheck: AutopilotGateCheck;
  if (
    profile !== null &&
    profile.multipleTesting.dsrMode === "exempt-low-frequency"
  ) {
    const budget = profile.multipleTesting.maxPreRegisteredHypotheses as number;
    const budgetOk = ledger.total <= budget;
    dsrCheck = check(
      "deflatedSharpe",
      "Deflated Sharpe ratio (low-frequency hypothesis budget)",
      budgetOk,
      ledger.total,
      `<= ${budget} pre-registered hypotheses (DSR exempt)`,
      budgetOk
        ? `${ledger.total} trials within pre-registered budget (${budget}) for ${profile.family}; DSR >= 0.95 dropped.`
        : `${ledger.total} trials exceed pre-registered hypothesis budget (${budget}) for ${profile.family}.`
    );
  } else {
    const dsrMin =
      profile === null
        ? gate.deflatedSharpeMin
        : (profile.multipleTesting.deflatedSharpeMin as number);
    dsrCheck = check(
      "deflatedSharpe",
      "Deflated Sharpe ratio",
      dsr !== null && dsr.probability >= dsrMin,
      dsr?.probability ?? null,
      `>= ${dsrMin}`,
      dsrCheckDetail(dsr, testing.deflatedSharpeReason, testing.ledger.trials)
    );
  }

  let fdrCheck: AutopilotGateCheck;
  if (profile !== null && profile.multipleTesting.fdrAlpha === null) {
    fdrCheck = check(
      "fdr",
      "Benjamini-Hochberg q-value (exempt)",
      true,
      fdr?.qValue ?? null,
      "not required for low-frequency macro-regime",
      `BH q-value recorded diagnostically for ${profile.family}.`
    );
  } else {
    const fdrAlpha =
      profile === null
        ? gate.fdrAlpha
        : (profile.multipleTesting.fdrAlpha as number);
    fdrCheck = check(
      "fdr",
      "Benjamini-Hochberg q-value",
      fdr !== null && fdr.qValue <= fdrAlpha,
      fdr?.qValue ?? null,
      `<= ${fdrAlpha}`,
      fdr === null
        ? String(testing.benjaminiHochbergReason)
        : `${fdr.tested} tests, ${fdr.discoveries} discoveries at ${fdrAlpha}.`
    );
  }

  const stage1CostOk =
    costBps >= gate.minCostBps &&
    stressed.sharpe !== null &&
    stressed.sharpe > 0;
  let stage2OptionTwinStatus: Stage2OptionTwinStatus | undefined;
  let costPassed = stage1CostOk;
  let costDetail = `Run cost ${costBps} bps per side; at ${stressBps} bps the out-of-sample Sharpe is ${format(stressed.sharpe)}.`;
  if (profile?.costModel.stage2OptionTwinRequired) {
    if (optionTwin === undefined) {
      stage2OptionTwinStatus = "not-evaluated";
      costDetail = `${costDetail} Stage-2 Option-Twin NBBO cost check not-evaluated (required before paper/live promotion).`;
    } else {
      const twinReport = requireOptionTwinCostPass({
        ...optionTwin,
        family: profile.family,
      });
      stage2OptionTwinStatus = twinReport.passed ? "passed" : "failed";
      costPassed = stage1CostOk && twinReport.passed;
      costDetail = twinReport.passed
        ? `${costDetail} Stage-2 Option-Twin passed at ${profile.costModel.optionTwinPassStressMultiple}x NBBO.`
        : `${costDetail} Stage-2 Option-Twin failed: ${[...twinReport.failureReasons, ...twinReport.layer1Violations].join(", ")}.`;
    }
  }

  const checks: AutopilotGateCheck[] = [
    primaryMetricCheck(oos, oosTradeReturns, profile, input.seed),
    check(
      "forwardFolds",
      "Forward folds profitable",
      profitableFolds >= minFolds,
      profitableFolds,
      profile === null
        ? `${gate.forwardFolds} of ${gate.forwardFolds}`
        : `>= ${minFolds} of ${gate.forwardFolds}`,
      `Fold returns: ${folds.map((fold) => `${(fold.totalReturn * 100).toFixed(1)}%`).join(", ")}.`
    ),
    check(
      "monteCarlo",
      profile === null
        ? "Monte Carlo trade bootstrap"
        : "Block-bootstrap trade Monte Carlo",
      monteSummary !== null &&
        monteSummary.probabilityOfProfit >= profitMin &&
        monteSummary.drawdownP5 >= ddP5Min,
      monteSummary?.probabilityOfProfit ?? null,
      `P(profit) >= ${profitMin}, 5th percentile drawdown >= ${ddP5Min * 100}%`,
      monteSummary === null
        ? "No out-of-sample trades to resample."
        : `P(profit) ${format(monteSummary.probabilityOfProfit)}, 5th percentile drawdown ${(monteSummary.drawdownP5 * 100).toFixed(1)}% over 1000 bootstrap paths of ${oosTrades.length} trades.`
    ),
    dsrCheck,
    fdrCheck,
    check(
      "minTrades",
      "Minimum trades",
      run.trades.length >= minTradesTotal && oosTrades.length >= minTradesOos,
      run.trades.length,
      `>= ${minTradesTotal} in total, >= ${minTradesOos} out of sample`,
      `${run.trades.length} trades in total, ${oosTrades.length} out of sample.`
    ),
    check(
      "costs",
      "Costs and cost stress",
      costPassed,
      stressed.sharpe,
      `cost >= ${gate.minCostBps} bps per side; out-of-sample Sharpe > 0 at ${gate.costStressMultiple}x cost`,
      costDetail
    ),
  ];
  return {
    checks,
    costStress: { costBps: stressBps, oosSharpe: stressed.sharpe },
    curve: curveOf(bars, run.equity),
    deflatedSharpe:
      dsr === null
        ? null
        : {
            ...(dsr.effectiveTrials === undefined
              ? {}
              : { effectiveTrials: dsr.effectiveTrials }),
            expectedMaxSharpe: dsr.expectedMaxSharpe,
            probability: dsr.probability,
            sharpe: dsr.sharpe,
            trials: dsr.trials,
          },
    fdr:
      fdr === null
        ? null
        : {
            discoveries: fdr.discoveries,
            qValue: fdr.qValue,
            tested: fdr.tested,
          },
    folds,
    monteCarlo: monteSummary,
    oos: {
      cagr: oos.cagr,
      maxDrawdown: oos.maxDrawdown,
      sharpe: oosSharpe,
      totalReturn: oos.totalReturn,
      trades: oosTrades.length,
    },
    passed: checks.every((item) => item.passed),
    splitT: iso(bars, end),
    ...(stage2OptionTwinStatus === undefined ? {} : { stage2OptionTwinStatus }),
    ...(profile === null ? {} : { strategyFamily: profile.family }),
    tradesTotal: run.trades.length,
    version: gate.version,
  };
};

/**
 * Refine step: the parameter neighbours must hold up. A neighbour passes when its out-of-sample
 * Sharpe is at least half of the candidate's and above 0. The check passes when at least 75% of the
 * neighbours pass. A candidate without neighbours fails: nothing shows that it is stable.
 */
export const neighbourCheck = (
  candidateSharpe: number | null,
  neighbours: readonly (number | null)[],
  strategyFamily?: StrategyFamily
): AutopilotGateCheck => {
  const gate = AUTOPILOT_GATE;
  const profile =
    strategyFamily === undefined ? null : getGateProfile(strategyFamily);
  const shareMin =
    profile === null
      ? gate.neighbourShareMin
      : profile.multipleTesting.neighbourShareMin;
  const floor =
    candidateSharpe === null
      ? null
      : candidateSharpe * gate.neighbourSharpeRatio;
  const held = neighbours.filter(
    (sharpe) =>
      floor !== null && sharpe !== null && sharpe > 0 && sharpe >= floor
  ).length;
  const share = neighbours.length === 0 ? 0 : held / neighbours.length;
  if (shareMin === null) {
    return check(
      "neighbours",
      "Parameter neighbourhood (diagnostic)",
      true,
      share,
      "not required for this strategy family",
      `${held} of ${neighbours.length} neighbours hold up (diagnostic only for ${profile?.family}).`
    );
  }
  return check(
    "neighbours",
    "Parameter neighbourhood",
    neighbours.length > 0 && share >= shareMin,
    share,
    `>= ${shareMin * 100}% of neighbours keep >= ${gate.neighbourSharpeRatio * 100}% of the out-of-sample Sharpe`,
    `${held} of ${neighbours.length} neighbours hold up.`
  );
};
