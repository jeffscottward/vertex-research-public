// Layer 2 strategy-family validation evaluator, block bootstrap, CVaR95, and LOO + 2-shock stress.
// Pure and deterministic. Reuses `blockResample`, `createRandom`, `seedFrom` from
// `backtest-analytics.ts` and array/quantile primitives from `quant-lab/quant-arrays.ts`.
// Research validation only: `executionAuthority` is always `"none"` and `operationalReadiness`
// never marks `ZERO_DTE_GATES` (`Z01-Z08`) passed.

import { blockResample, createRandom, seedFrom } from "./backtest-analytics.ts";
import {
  type GateProfile,
  LAYER1_UNIVERSAL_SAFETY_RULES,
  STRATEGY_FAMILY_GATE_PROFILES,
  type StrategyFamily,
  StrategyFamilySchema,
} from "./contracts/gate-profiles.ts";
import {
  type ComboSpreadStressInput,
  type ComboSpreadStressReport,
  evaluateComboSpreadStress,
} from "./option-combo-stress.ts";
import { at, mean, quantile, sorted } from "./quant-lab/quant-arrays.ts";

const DEFAULT_BOOTSTRAP_RESAMPLES = 1000;
const CAP_EPSILON = 1e-6;

export type BlockBootstrapMeanCi = Readonly<{
  effectiveBlockLength: number;
  resamples: number;
  mean: number;
  ciLower: number;
  ciUpper: number;
}>;

export type BlockBootstrapDrawdownResult = Readonly<{
  effectiveBlockLength: number;
  paths: number;
  probabilityOfProfit: number;
  drawdownP5: number;
  finalP5: number;
  finalP50: number;
  worstDrawdown: number;
}>;

export type LeaveOneOutShockResult = Readonly<{
  looMean: number;
  looPassed: boolean;
  shockLossPerEvent: number;
  shockCount: number;
  shockedCumulativeReturn: number;
  shockedMaxDrawdown: number;
  shockPassed: boolean;
}>;

export type StrategyFamilyCheck = Readonly<{
  id: string;
  label: string;
  passed: boolean;
  diagnostic: boolean;
  value: number | null;
  threshold: string;
  detail: string;
}>;

export type MatchedControlInput = Readonly<{
  controlSessionCount: number;
  alphaCiLower: number;
  alphaCiUpper: number;
}>;

export type Layer1AuditInput = Readonly<{
  optionsOnly: boolean;
  definedRiskOnly: boolean;
  usesExcludedShortUnderlying?: boolean;
  worstTradeLossPctNlv?: number;
}>;

export type StrategyFamilyGateInput = Readonly<{
  family: StrategyFamily;
  seed: string;
  tradesTotal: number;
  tradesOos: number;
  regimesCovered: number;
  /** Realized OOS return per trade (as NLV fraction, e.g. +0.005 or -0.02). */
  oosReturns: readonly number[];
  /** Signed non-positive realized OOS maximum drawdown in [-1, 0]. */
  oosMaxDrawdown: number;
  /** Number of bars in underlying daily history when required. */
  barsCount?: number;
  /** Annualized event frequency for rare-event families (guards against family shopping). */
  eventsPerYear?: number;
  /** Total pre-registered / tested trials in ledger (raw trial count). */
  trialsTotal: number;
  oosSharpe?: number | null;
  calmar?: number | null;
  /** Set true when maxDrawdown === 0 && cagr > 0 so Calmar = null does not falsely fail. */
  zeroDrawdownPositiveCagr?: boolean;
  profitFactor?: number | null;
  oosReturnSkew?: number | null;
  deflatedSharpeProbability?: number | null;
  pbo?: number | null;
  fdrQValue?: number | null;
  neighbourPassShare?: number | null;
  profitableFolds?: number;
  regimeSplitValidated?: boolean;
  matchedControl?: MatchedControlInput;
  /** Required for `equity-bps` families; rejected for option families. */
  equityCostStress?: Readonly<{
    costBps: number;
    stressedOosSharpe: number | null;
  }>;
  /** Required for `option-combo-cents-per-leg` families. */
  comboStress?: ComboSpreadStressInput;
  /** Required for option families to verify Layer 1 invariants. */
  layer1Audit?: Layer1AuditInput;
  pinRiskAudited?: boolean;
  settlementType?: "cash" | "physical";
  bootstrapResamples?: number;
}>;

export type OperationalReadinessStatus = Readonly<{
  liveDeploymentBlocked: true;
  paperReady: false;
  liveAllowed: false;
  zeroDteReadinessRequired: boolean;
  missingReadinessGates: readonly string[];
}>;

export type StrategyFamilyGateReport = Readonly<{
  executionAuthority: "none";
  requiresOwnerApproval: true;
  family: StrategyFamily;
  profileVersion: string;
  researchScope: GateProfile["researchScope"];
  researchValidationPassed: boolean;
  status: "pass" | "pilot-only" | "fail";
  pilotStatus: "standard" | "low-power-pilot";
  layer1Violations: readonly string[];
  checks: readonly StrategyFamilyCheck[];
  warnings: readonly string[];
  cvar95: number | null;
  expectancyCi: BlockBootstrapMeanCi | null;
  blockDrawdown: BlockBootstrapDrawdownResult | null;
  looShock: LeaveOneOutShockResult | null;
  comboStressReport: ComboSpreadStressReport | null;
  operationalReadiness: OperationalReadinessStatus;
}>;

/** Returns the frozen Layer 2 `GateProfile` for `family`. */
export const getGateProfile = (family: StrategyFamily): GateProfile => {
  const parsed = StrategyFamilySchema.parse(family);
  return STRATEGY_FAMILY_GATE_PROFILES[parsed];
};

const assertFiniteArray = (values: readonly number[], name: string): void => {
  for (const value of values) {
    if (!Number.isFinite(value)) {
      throw new RangeError(`${name} contains a non-finite value: ${value}`);
    }
  }
};

const assertPositiveInt = (value: number, name: string): void => {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be an integer >= 1; got ${value}`);
  }
};

const assertNonNegativeInt = (value: number, name: string): void => {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be an integer >= 0; got ${value}`);
  }
};

/**
 * Exact finite-sample Expected Shortfall at 95% confidence (`CVaR95`).
 * Sorts values ascending, selects `k = max(1, ceil(0.05 * n))` worst observations,
 * and returns their arithmetic mean. Returns `null` for an empty sequence.
 */
export const cvar95 = (values: readonly number[]): number | null => {
  assertFiniteArray(values, "values");
  if (values.length === 0) return null;
  const ordered = sorted(values);
  const tailCount = Math.max(1, Math.ceil(0.05 * ordered.length));
  return mean(ordered.slice(0, tailCount));
};

const clampBlockLength = (blockLength: number, sampleSize: number): number =>
  Math.max(1, Math.min(blockLength, Math.floor(sampleSize / 3)));

/**
 * Circular fixed-length block bootstrap two-sided 95% confidence interval (`[p2.5, p97.5]`,
 * type-7 linear quantile) for the arithmetic mean. Clamps effective block length to
 * `max(1, min(blockLength, floor(n / 3)))` so blocks never collapse to zero variance.
 */
export const blockBootstrapMeanCi = (
  values: readonly number[],
  blockLength: number,
  resamples = DEFAULT_BOOTSTRAP_RESAMPLES,
  seed = "block-bootstrap-mean"
): BlockBootstrapMeanCi | null => {
  assertFiniteArray(values, "values");
  assertPositiveInt(blockLength, "blockLength");
  assertPositiveInt(resamples, "resamples");
  if (values.length < 3) return null;
  const effectiveBlockLength = clampBlockLength(blockLength, values.length);
  const random = createRandom(seedFrom(seed));
  const sampleMeans: number[] = [];
  for (let index = 0; index < resamples; index += 1) {
    const sample = blockResample(values, effectiveBlockLength, random);
    sampleMeans.push(mean(sample));
  }
  const ordered = sorted(sampleMeans);
  return {
    ciLower: quantile(ordered, 0.025),
    ciUpper: quantile(ordered, 0.975),
    effectiveBlockLength,
    mean: mean(values),
    resamples,
  };
};

const compoundedPathMetrics = (
  returns: readonly number[]
): Readonly<{ finalEquity: number; maxDrawdown: number }> => {
  let equity = 1;
  let peak = 1;
  let worst = 0;
  for (const r of returns) {
    equity = Math.max(0, equity * (1 + r));
    if (equity >= peak) {
      peak = equity;
    } else {
      worst = Math.min(worst, equity / peak - 1);
    }
  }
  return { finalEquity: equity, maxDrawdown: worst };
};

/**
 * Circular block-bootstrap drawdown and final-wealth simulation with multiplicative equity
 * clamped at `>= 0`. Preserves volatility clustering across consecutive trades/sessions.
 */
export const blockBootstrapDrawdown = (
  returns: readonly number[],
  blockLength: number,
  paths = DEFAULT_BOOTSTRAP_RESAMPLES,
  seed = "block-bootstrap-dd"
): BlockBootstrapDrawdownResult | null => {
  assertFiniteArray(returns, "returns");
  assertPositiveInt(blockLength, "blockLength");
  assertPositiveInt(paths, "paths");
  if (returns.length < 3) return null;
  const effectiveBlockLength = clampBlockLength(blockLength, returns.length);
  const random = createRandom(seedFrom(seed));
  const finals: number[] = [];
  const drawdowns: number[] = [];
  let profitable = 0;
  let worstDrawdown = 0;

  for (let index = 0; index < paths; index += 1) {
    const sample = blockResample(returns, effectiveBlockLength, random);
    const metrics = compoundedPathMetrics(sample);
    finals.push(metrics.finalEquity);
    drawdowns.push(metrics.maxDrawdown);
    if (metrics.finalEquity > 1) profitable += 1;
    worstDrawdown = Math.min(worstDrawdown, metrics.maxDrawdown);
  }

  const orderedFinals = sorted(finals);
  const orderedDrawdowns = sorted(drawdowns);
  return {
    drawdownP5: quantile(orderedDrawdowns, 0.05),
    effectiveBlockLength,
    finalP5: quantile(orderedFinals, 0.05),
    finalP50: quantile(orderedFinals, 0.5),
    paths,
    probabilityOfProfit: profitable / paths,
    worstDrawdown,
  };
};

const evaluateLooAndShock = (
  returns: readonly number[],
  shockLossPerEvent: number,
  shockCount: number,
  maxOosDrawdownMin: number
): LeaveOneOutShockResult | null => {
  if (returns.length < 2) return null;
  let maxIndex = 0;
  for (let index = 1; index < returns.length; index += 1) {
    if (at(returns, index) > at(returns, maxIndex)) {
      maxIndex = index;
    }
  }
  const withoutBest = returns.filter((_, index) => index !== maxIndex);
  const looMean = mean(withoutBest);
  const shockedSequence = [
    ...returns,
    ...Array.from({ length: shockCount }, () => shockLossPerEvent),
  ];
  const shocked = compoundedPathMetrics(shockedSequence);
  const shockedCumulativeReturn = shocked.finalEquity - 1;
  return {
    looMean,
    looPassed: looMean > 0,
    shockCount,
    shockedCumulativeReturn,
    shockedMaxDrawdown: shocked.maxDrawdown,
    shockLossPerEvent,
    shockPassed:
      shockedCumulativeReturn > 0 && shocked.maxDrawdown >= maxOosDrawdownMin,
  };
};

const makeCheck = (
  id: string,
  label: string,
  passed: boolean,
  value: number | null,
  threshold: string,
  detail: string,
  diagnostic = false
): StrategyFamilyCheck => ({
  detail,
  diagnostic,
  id,
  label,
  passed,
  threshold,
  value,
});

const isUnitProbability = (value: number | null): value is number =>
  value !== null && Number.isFinite(value) && value >= 0 && value <= 1;

const validateGateInput = (input: StrategyFamilyGateInput): void => {
  assertFiniteArray(input.oosReturns, "oosReturns");
  if (
    !Number.isFinite(input.oosMaxDrawdown) ||
    input.oosMaxDrawdown > 0 ||
    input.oosMaxDrawdown < -1
  ) {
    throw new RangeError(
      `oosMaxDrawdown must be a signed fraction in [-1, 0]; got ${input.oosMaxDrawdown}`
    );
  }
  const worstLoss = input.layer1Audit?.worstTradeLossPctNlv;
  if (
    worstLoss !== undefined &&
    (!Number.isFinite(worstLoss) || worstLoss < 0)
  ) {
    throw new RangeError(
      `layer1Audit.worstTradeLossPctNlv must be a finite number >= 0; got ${worstLoss}`
    );
  }
  assertNonNegativeInt(input.tradesTotal, "tradesTotal");
  assertNonNegativeInt(input.tradesOos, "tradesOos");
  assertNonNegativeInt(input.regimesCovered, "regimesCovered");
  assertPositiveInt(input.trialsTotal, "trialsTotal");
};

const collectLayer1Violations = (
  profile: GateProfile,
  audit: Layer1AuditInput | undefined,
  violations: Set<string>
): void => {
  const cap = LAYER1_UNIVERSAL_SAFETY_RULES.maxLossPctNlv + CAP_EPSILON;
  if (profile.researchScope === "defined-risk-options") {
    if (audit === undefined) {
      violations.add("missing_layer1_audit");
      return;
    }
    if (!audit.optionsOnly) violations.add("layer1_options_only_violated");
    if (!audit.definedRiskOnly) violations.add("layer1_defined_risk_violated");
    if (audit.usesExcludedShortUnderlying === true) {
      violations.add("layer1_short_option_exclusion_violated");
    }
  }
  if (
    audit?.worstTradeLossPctNlv !== undefined &&
    audit.worstTradeLossPctNlv > cap
  ) {
    violations.add("layer1_max_loss_exceeds_2pct_nlv");
  }
};

const evaluateCostCheck = (
  profile: GateProfile,
  input: StrategyFamilyGateInput,
  layer1Violations: Set<string>,
  warnings: Set<string>
): Readonly<{
  check: StrategyFamilyCheck;
  comboStressReport: ComboSpreadStressReport | null;
}> => {
  if (profile.costModel.kind === "equity-bps") {
    if (input.equityCostStress === undefined) {
      return {
        check: makeCheck(
          "costStress",
          "Equity bps cost stress",
          false,
          null,
          `cost >= 1 bps; OOS Sharpe > 0 at ${profile.costModel.passStressMultiple}x`,
          "Missing required equityCostStress input."
        ),
        comboStressReport: null,
      };
    }
    const { costBps, stressedOosSharpe } = input.equityCostStress;
    const passed =
      Number.isFinite(costBps) &&
      costBps >= 1 &&
      stressedOosSharpe !== null &&
      Number.isFinite(stressedOosSharpe) &&
      stressedOosSharpe > 0;
    return {
      check: makeCheck(
        "costStress",
        "Equity bps cost stress",
        passed,
        stressedOosSharpe,
        `cost >= 1 bps; OOS Sharpe > 0 at ${profile.costModel.passStressMultiple}x`,
        `Base ${costBps} bps; stressed OOS Sharpe ${stressedOosSharpe === null ? "not computed (no return variance)" : stressedOosSharpe.toFixed(2)}.`
      ),
      comboStressReport: null,
    };
  }

  if (input.comboStress === undefined) {
    return {
      check: makeCheck(
        "costStress",
        "NBBO combo spread stress",
        false,
        null,
        `cents/leg NBBO >= ${profile.costModel.passStressMultiple}x`,
        input.equityCostStress === undefined
          ? "Missing required cents/leg NBBO comboStress input."
          : "Equity bps cost stress is refused for option families; supply cents/leg NBBO comboStress."
      ),
      comboStressReport: null,
    };
  }

  const report = evaluateComboSpreadStress({
    ...input.comboStress,
    diagnosticStressMultiple: profile.costModel.diagnosticStressMultiple,
    passStressMultiple: profile.costModel.passStressMultiple,
    requireExitWidening: profile.costModel.requireExitWidening,
    requireNlvCheck: true,
  });
  for (const violation of report.layer1Violations) {
    layer1Violations.add(violation);
  }
  for (const warning of report.warnings) {
    warnings.add(warning);
  }
  const romr = report.tiers === null ? null : report.tiers.passTier.meanNetRomr;
  const detail =
    report.passed && romr !== null
      ? `Survived ${profile.costModel.passStressMultiple}x NBBO combo stress (mean net ROMR ${(romr * 100).toFixed(2)}%; 2x diagnostic ${report.diagnosticSurvived ? "positive" : "negative warning"}).`
      : `Failed NBBO combo spread stress: ${[...report.failureReasons, ...report.layer1Violations].join(", ")}.`;
  return {
    check: makeCheck(
      "costStress",
      "NBBO combo spread stress",
      report.passed,
      romr,
      `+EV at ${profile.costModel.passStressMultiple}x NBBO (${profile.costModel.diagnosticStressMultiple}x diagnostic)`,
      detail
    ),
    comboStressReport: report,
  };
};

const evaluateSampleChecks = (
  profile: GateProfile,
  input: StrategyFamilyGateInput
): StrategyFamilyCheck[] => {
  const checks: StrategyFamilyCheck[] = [
    makeCheck(
      "minTrades",
      "Minimum sample size",
      input.tradesTotal >= profile.sample.minTradesTotal &&
        input.tradesOos >= profile.sample.minTradesOos,
      input.tradesTotal,
      `>= ${profile.sample.minTradesTotal} total, >= ${profile.sample.minTradesOos} OOS`,
      `${input.tradesTotal} total trades, ${input.tradesOos} OOS trades.`
    ),
  ];
  if (profile.sample.minBars !== null) {
    const barsOk =
      input.barsCount !== undefined &&
      input.barsCount >= profile.sample.minBars;
    checks.push(
      makeCheck(
        "minBars",
        "Minimum underlying history bars",
        barsOk,
        input.barsCount ?? null,
        `>= ${profile.sample.minBars} bars`,
        input.barsCount === undefined
          ? "Missing required barsCount."
          : `${input.barsCount} bars available.`
      )
    );
  }
  checks.push(
    makeCheck(
      "minRegimes",
      "Regime coverage",
      input.regimesCovered >= profile.sample.minRegimes,
      input.regimesCovered,
      `>= ${profile.sample.minRegimes} regime(s)`,
      `Covered ${input.regimesCovered} distinct market/volatility regime(s).`
    )
  );
  if (profile.sample.maxEventsPerYear !== null) {
    const rateOk =
      input.eventsPerYear !== undefined &&
      Number.isFinite(input.eventsPerYear) &&
      input.eventsPerYear > 0 &&
      input.eventsPerYear <= profile.sample.maxEventsPerYear;
    checks.push(
      makeCheck(
        "eventFrequencyCap",
        "Rare-event annual frequency cap",
        rateOk,
        input.eventsPerYear ?? null,
        `<= ${profile.sample.maxEventsPerYear} events/year`,
        input.eventsPerYear === undefined
          ? "Missing required eventsPerYear for rare-event classification."
          : `${input.eventsPerYear} events/year (guards against high-frequency family shopping).`
      )
    );
  }
  return checks;
};

const evaluateSplitChecks = (
  profile: GateProfile,
  input: StrategyFamilyGateInput
): StrategyFamilyCheck[] => {
  const checks: StrategyFamilyCheck[] = [];
  if (profile.oosAndWalkForward.forwardFolds > 0) {
    const foldsOk =
      input.profitableFolds !== undefined &&
      input.profitableFolds >= profile.oosAndWalkForward.minProfitableFolds;
    checks.push(
      makeCheck(
        "forwardFolds",
        "Walk-forward profitable folds",
        foldsOk,
        input.profitableFolds ?? null,
        `>= ${profile.oosAndWalkForward.minProfitableFolds} of ${profile.oosAndWalkForward.forwardFolds}`,
        input.profitableFolds === undefined
          ? "Missing required profitableFolds."
          : `${input.profitableFolds} of ${profile.oosAndWalkForward.forwardFolds} folds profitable.`
      )
    );
  }
  if (profile.oosAndWalkForward.requireRegimeSplit) {
    const splitOk = input.regimeSplitValidated === true;
    checks.push(
      makeCheck(
        "regimeSplit",
        "Regime-stratified OOS split",
        splitOk,
        splitOk ? 1 : 0,
        "regimeSplitValidated === true",
        splitOk
          ? "Regime-stratified OOS evaluation supplied."
          : "Missing required regime-stratified OOS validation."
      )
    );
  }
  if (
    profile.oosAndWalkForward.requireMatchedControl &&
    profile.sample.minControlSessions !== null
  ) {
    const minControls = profile.sample.minControlSessions;
    const ctrl = input.matchedControl;
    const ctrlOk =
      ctrl !== undefined &&
      ctrl.controlSessionCount >= minControls &&
      Number.isFinite(ctrl.alphaCiLower) &&
      Number.isFinite(ctrl.alphaCiUpper) &&
      ctrl.alphaCiLower <= ctrl.alphaCiUpper &&
      ctrl.alphaCiLower > 0;
    checks.push(
      makeCheck(
        "matchedControl",
        "Paired alpha vs matched control",
        ctrlOk,
        ctrl?.alphaCiLower ?? null,
        `control sessions >= ${minControls} and 95% CI lower > 0`,
        ctrl === undefined
          ? "Missing required matchedControl comparison."
          : `${ctrl.controlSessionCount} control sessions; paired alpha 95% CI [${ctrl.alphaCiLower.toFixed(4)}, ${ctrl.alphaCiUpper.toFixed(4)}].`
      )
    );
  }
  return checks;
};

const evaluateReturnMetricChecks = (
  profile: GateProfile,
  input: StrategyFamilyGateInput
): StrategyFamilyCheck[] => {
  const checks: StrategyFamilyCheck[] = [];
  if (profile.metrics.oosSharpeMin !== null) {
    const sharpe = input.oosSharpe ?? null;
    checks.push(
      makeCheck(
        "oosSharpe",
        "Out-of-sample Sharpe",
        sharpe !== null &&
          Number.isFinite(sharpe) &&
          sharpe >= profile.metrics.oosSharpeMin,
        sharpe,
        `>= ${profile.metrics.oosSharpeMin}`,
        sharpe === null
          ? "Missing required OOS Sharpe."
          : `OOS Sharpe ${sharpe.toFixed(2)}.`
      )
    );
  }
  if (profile.metrics.calmarMin !== null) {
    const calmar = input.calmar ?? null;
    const calmarOk =
      input.zeroDrawdownPositiveCagr === true ||
      (calmar !== null &&
        Number.isFinite(calmar) &&
        calmar >= profile.metrics.calmarMin);
    const detail =
      input.zeroDrawdownPositiveCagr === true
        ? "Zero realized drawdown with positive CAGR."
        : calmar === null
          ? "Missing required Calmar ratio."
          : `OOS Calmar ${calmar.toFixed(2)}.`;
    checks.push(
      makeCheck(
        "calmar",
        "Out-of-sample Calmar ratio",
        calmarOk,
        calmar,
        `>= ${profile.metrics.calmarMin}`,
        detail
      )
    );
  }
  if (profile.metrics.profitFactorMin !== null) {
    const pf = input.profitFactor ?? null;
    checks.push(
      makeCheck(
        "profitFactor",
        "Out-of-sample Profit Factor",
        pf !== null &&
          Number.isFinite(pf) &&
          pf >= profile.metrics.profitFactorMin,
        pf,
        `>= ${profile.metrics.profitFactorMin}`,
        pf === null
          ? "Missing required Profit Factor."
          : `OOS Profit Factor ${pf.toFixed(2)}.`
      )
    );
  }
  return checks;
};

const evaluateTailAndExpectancyChecks = (
  profile: GateProfile,
  input: StrategyFamilyGateInput,
  computedCvar95: number | null,
  expectancyCi: BlockBootstrapMeanCi | null
): StrategyFamilyCheck[] => {
  const checks: StrategyFamilyCheck[] = [
    makeCheck(
      "oosMaxDrawdown",
      "Realized OOS max drawdown",
      input.oosMaxDrawdown >= profile.metrics.maxOosDrawdownMin,
      input.oosMaxDrawdown,
      `>= ${(profile.metrics.maxOosDrawdownMin * 100).toFixed(0)}%`,
      `Realized OOS max drawdown ${(input.oosMaxDrawdown * 100).toFixed(2)}%.`
    ),
  ];
  if (profile.metrics.cvar95MinPctNlv !== null) {
    checks.push(
      makeCheck(
        "cvar95",
        "OOS CVaR95 (Expected Shortfall)",
        computedCvar95 !== null &&
          computedCvar95 >= profile.metrics.cvar95MinPctNlv - CAP_EPSILON,
        computedCvar95,
        `>= ${(profile.metrics.cvar95MinPctNlv * 100).toFixed(1)}% NLV`,
        computedCvar95 === null
          ? "Missing OOS returns to compute CVaR95."
          : `OOS CVaR95 ${(computedCvar95 * 100).toFixed(2)}% NLV.`
      )
    );
  }
  if (profile.metrics.requirePositiveExpectancyCi) {
    checks.push(
      makeCheck(
        "expectancyCi",
        "OOS net expectancy 95% block-bootstrap CI",
        expectancyCi !== null &&
          expectancyCi.mean > 0 &&
          expectancyCi.ciLower > 0,
        expectancyCi?.ciLower ?? null,
        "mean > 0 and 95% CI lower > 0",
        expectancyCi === null
          ? "Need at least 3 OOS returns for block-bootstrap CI."
          : `Mean ${(expectancyCi.mean * 100).toFixed(3)}%, 95% CI [${(expectancyCi.ciLower * 100).toFixed(3)}%, ${(expectancyCi.ciUpper * 100).toFixed(3)}%] (block ${expectancyCi.effectiveBlockLength}).`
      )
    );
  }
  return checks;
};

const evaluateDsrCheck = (
  profile: GateProfile,
  input: StrategyFamilyGateInput,
  warnings: Set<string>
): StrategyFamilyCheck => {
  const dsr = input.deflatedSharpeProbability ?? null;
  if (profile.multipleTesting.dsrMode === "exempt") {
    return makeCheck(
      "deflatedSharpe",
      "Deflated Sharpe ratio (rare-event exempt)",
      true,
      dsr,
      "exempt (diagnostic only)",
      "DSR >= 0.95 binary gate dropped for rare-event options; governed by hypothesis budget and matched-control CI.",
      true
    );
  }
  const dsrMin = profile.multipleTesting.deflatedSharpeMin as number;
  if (profile.multipleTesting.dsrMode === "diagnostic-when-skewed") {
    const skewFloor = profile.multipleTesting
      .dsrSkewDiagnosticThreshold as number;
    const skew = input.oosReturnSkew ?? null;
    if (skew !== null && Number.isFinite(skew) && skew < skewFloor) {
      warnings.add("dsr_diagnostic_due_to_negative_skew");
      return makeCheck(
        "deflatedSharpe",
        "Deflated Sharpe ratio (diagnostic for skewed 0DTE)",
        true,
        dsr,
        `diagnostic (skew ${skew.toFixed(2)} < ${skewFloor})`,
        "Skewed short-option return profile: DSR recorded diagnostically; enforced via hypothesis budget, PBO, CVaR95, and matched-control CI.",
        true
      );
    }
    return makeCheck(
      "deflatedSharpe",
      "Deflated Sharpe ratio",
      isUnitProbability(dsr) && dsr >= dsrMin,
      dsr,
      `>= ${dsrMin}`,
      dsr === null
        ? "Missing required Deflated Sharpe probability."
        : `DSR ${dsr.toFixed(3)} (skew ${skew === null ? "missing" : skew.toFixed(2)}).`
    );
  }
  return makeCheck(
    "deflatedSharpe",
    "Deflated Sharpe ratio",
    isUnitProbability(dsr) && dsr >= dsrMin,
    dsr,
    `>= ${dsrMin}`,
    dsr === null
      ? "Missing required Deflated Sharpe probability."
      : `DSR ${dsr.toFixed(3)}.`
  );
};

const evaluateMultipleTestingChecks = (
  profile: GateProfile,
  input: StrategyFamilyGateInput,
  warnings: Set<string>
): StrategyFamilyCheck[] => {
  const checks: StrategyFamilyCheck[] = [];
  if (profile.multipleTesting.maxPreRegisteredHypotheses !== null) {
    checks.push(
      makeCheck(
        "hypothesisBudget",
        "Pre-registered hypothesis budget",
        input.trialsTotal <= profile.multipleTesting.maxPreRegisteredHypotheses,
        input.trialsTotal,
        `<= ${profile.multipleTesting.maxPreRegisteredHypotheses} trials`,
        `${input.trialsTotal} total trials in ledger.`
      )
    );
  }
  checks.push(evaluateDsrCheck(profile, input, warnings));
  if (profile.multipleTesting.pboMax !== null) {
    const pbo = input.pbo ?? null;
    checks.push(
      makeCheck(
        "pbo",
        "Probability of Backtest Overfitting (PBO)",
        isUnitProbability(pbo) && pbo <= profile.multipleTesting.pboMax,
        pbo,
        `<= ${profile.multipleTesting.pboMax}`,
        pbo === null ? "Missing required PBO metric." : `PBO ${pbo.toFixed(3)}.`
      )
    );
  }
  if (profile.multipleTesting.fdrAlpha !== null) {
    const qValue = input.fdrQValue ?? null;
    checks.push(
      makeCheck(
        "fdr",
        "Benjamini-Hochberg q-value",
        isUnitProbability(qValue) && qValue <= profile.multipleTesting.fdrAlpha,
        qValue,
        `<= ${profile.multipleTesting.fdrAlpha}`,
        qValue === null
          ? "Missing required FDR q-value."
          : `BH q-value ${qValue.toFixed(4)}.`
      )
    );
  }
  if (profile.multipleTesting.neighbourShareMin !== null) {
    const share = input.neighbourPassShare ?? null;
    checks.push(
      makeCheck(
        "neighbours",
        "Parameter neighbourhood stability",
        isUnitProbability(share) &&
          share >= profile.multipleTesting.neighbourShareMin,
        share,
        `>= ${(profile.multipleTesting.neighbourShareMin * 100).toFixed(0)}%`,
        share === null
          ? "Missing required neighbourPassShare."
          : `${(share * 100).toFixed(1)}% of neighbours held.`
      )
    );
  }
  return checks;
};

const evaluateBootstrapCheck = (
  profile: GateProfile,
  input: StrategyFamilyGateInput,
  blockDrawdown: BlockBootstrapDrawdownResult | null
): Readonly<{
  check: StrategyFamilyCheck;
  looShock: LeaveOneOutShockResult | null;
}> => {
  if (
    profile.bootstrapAndStress.bootstrapMethod === "block" &&
    profile.bootstrapAndStress.drawdownP5Min !== null
  ) {
    const ddFloor = profile.bootstrapAndStress.drawdownP5Min;
    const passed =
      blockDrawdown !== null &&
      blockDrawdown.probabilityOfProfit >=
        profile.bootstrapAndStress.probabilityOfProfitMin &&
      blockDrawdown.drawdownP5 >= ddFloor;
    return {
      check: makeCheck(
        "blockBootstrap",
        "Block-bootstrap drawdown and profit probability",
        passed,
        blockDrawdown?.drawdownP5 ?? null,
        `P(profit) >= ${profile.bootstrapAndStress.probabilityOfProfitMin}, p5 DD >= ${(ddFloor * 100).toFixed(0)}%`,
        blockDrawdown === null
          ? "Need at least 3 OOS returns for block bootstrap."
          : `P(profit) ${blockDrawdown.probabilityOfProfit.toFixed(3)}, p5 DD ${(blockDrawdown.drawdownP5 * 100).toFixed(2)}% (block ${blockDrawdown.effectiveBlockLength}).`
      ),
      looShock: null,
    };
  }
  const shockCount = profile.bootstrapAndStress
    .consecutiveMaxLossShockCount as number;
  const looShock = evaluateLooAndShock(
    input.oosReturns,
    -profile.metrics.maxSingleTradeLossPctNlv,
    shockCount,
    profile.metrics.maxOosDrawdownMin
  );
  const passed =
    looShock !== null &&
    blockDrawdown !== null &&
    looShock.looPassed &&
    looShock.shockPassed &&
    blockDrawdown.probabilityOfProfit >=
      profile.bootstrapAndStress.probabilityOfProfitMin;
  return {
    check: makeCheck(
      "looShockStress",
      "Leave-one-out and consecutive max-loss shock stress",
      passed,
      looShock?.shockedCumulativeReturn ?? null,
      `LOO mean > 0, survives ${shockCount}x max-loss shocks, P(profit) >= ${profile.bootstrapAndStress.probabilityOfProfitMin}`,
      looShock === null || blockDrawdown === null
        ? "Need at least 3 OOS returns for LOO + shock stress."
        : `LOO mean ${(looShock.looMean * 100).toFixed(3)}%, shocked cum return ${(looShock.shockedCumulativeReturn * 100).toFixed(2)}%, shocked max DD ${(looShock.shockedMaxDrawdown * 100).toFixed(2)}%, P(profit) ${blockDrawdown.probabilityOfProfit.toFixed(3)}.`
    ),
    looShock,
  };
};

/**
 * Evaluates a strategy study against its Layer 2 `GateProfile` while enforcing immutable Layer 1
 * hard owner safety rules. Research validation only: returns `executionAuthority: "none"` and
 * separates `researchValidationPassed` from `operationalReadiness`.
 */
export const evaluateStrategyFamilyGate = (
  input: StrategyFamilyGateInput
): StrategyFamilyGateReport => {
  const profile = getGateProfile(input.family);
  validateGateInput(input);
  const resamples = input.bootstrapResamples ?? DEFAULT_BOOTSTRAP_RESAMPLES;
  const layer1Violations = new Set<string>();
  const warnings = new Set<string>();

  collectLayer1Violations(profile, input.layer1Audit, layer1Violations);
  const { check: costCheck, comboStressReport } = evaluateCostCheck(
    profile,
    input,
    layer1Violations,
    warnings
  );
  const computedCvar95 = cvar95(input.oosReturns);
  const expectancyCi = blockBootstrapMeanCi(
    input.oosReturns,
    profile.bootstrapAndStress.defaultBlockLength,
    resamples,
    `${input.seed}:expectancy`
  );
  const blockDrawdown = blockBootstrapDrawdown(
    input.oosReturns,
    profile.bootstrapAndStress.defaultBlockLength,
    resamples,
    `${input.seed}:drawdown`
  );
  const { check: bootstrapCheck, looShock } = evaluateBootstrapCheck(
    profile,
    input,
    blockDrawdown
  );

  const checks: StrategyFamilyCheck[] = [
    makeCheck(
      "layer1Safety",
      "Layer 1 universal owner safety floor",
      layer1Violations.size === 0,
      layer1Violations.size,
      "0 Layer 1 violations",
      layer1Violations.size === 0
        ? "All Layer 1 safety checks satisfied (executionAuthority: none)."
        : `Layer 1 violations: ${[...layer1Violations].join(", ")}.`
    ),
    costCheck,
    ...evaluateSampleChecks(profile, input),
    ...evaluateSplitChecks(profile, input),
    ...evaluateReturnMetricChecks(profile, input),
    ...evaluateTailAndExpectancyChecks(
      profile,
      input,
      computedCvar95,
      expectancyCi
    ),
    ...evaluateMultipleTestingChecks(profile, input, warnings),
    bootstrapCheck,
  ];

  if (profile.costModel.requirePinAudit) {
    const pinOk = input.pinRiskAudited === true;
    checks.push(
      makeCheck(
        "pinAudit",
        "Pin and assignment risk audit",
        pinOk,
        pinOk ? 1 : 0,
        "pinRiskAudited === true",
        pinOk
          ? "Pin/assignment exposure audited."
          : "Missing required pin/assignment risk audit."
      )
    );
  }
  if (
    profile.operational.preferCashSettledIndex &&
    input.settlementType === "physical"
  ) {
    warnings.add("prefer_cash_settled_index");
  }

  const researchValidationPassed = checks.every(
    (item) => item.diagnostic || item.passed
  );
  const isLowPowerPilot =
    researchValidationPassed &&
    profile.sample.lowPowerPilotThreshold !== null &&
    input.tradesTotal < profile.sample.lowPowerPilotThreshold;
  if (isLowPowerPilot) warnings.add("low_power_pilot");

  const status: StrategyFamilyGateReport["status"] = researchValidationPassed
    ? isLowPowerPilot
      ? "pilot-only"
      : "pass"
    : "fail";

  return {
    blockDrawdown,
    checks,
    comboStressReport,
    cvar95: computedCvar95,
    executionAuthority: "none",
    expectancyCi,
    family: profile.family,
    layer1Violations: [...layer1Violations],
    looShock,
    operationalReadiness: {
      liveAllowed: false,
      liveDeploymentBlocked: true,
      missingReadinessGates: profile.operational.zeroDteReadinessRequired
        ? [...LAYER1_UNIVERSAL_SAFETY_RULES.zeroDteLiveReadinessGates]
        : [],
      paperReady: false,
      zeroDteReadinessRequired: profile.operational.zeroDteReadinessRequired,
    },
    pilotStatus: isLowPowerPilot ? "low-power-pilot" : "standard",
    profileVersion: profile.version,
    requiresOwnerApproval: true,
    researchScope: profile.researchScope,
    researchValidationPassed,
    status,
    warnings: [...warnings],
  };
};
