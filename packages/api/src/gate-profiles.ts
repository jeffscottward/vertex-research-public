// Layer 2 strategy-family validation evaluator (`vertex-gate-profiles-v2`), block bootstrap,
// CVaR95, date-clustered event returns, Stage-2 option-twin integration, bearish portfolio-marginal
// checks, and LOO + 2-shock stress. Pure and deterministic. Reuses `blockResample`, `createRandom`,
// `seedFrom` from `backtest-analytics.ts` and array/quantile primitives from `quant-arrays.ts`.
// Research validation only: `executionAuthority` is always `"none"` and `operationalReadiness`
// never marks `ZERO_DTE_GATES` (`Z01-Z08`) passed.

import { blockResample, createRandom, seedFrom } from "./backtest-analytics.ts";
import {
  type GateProfile,
  LAYER1_UNIVERSAL_SAFETY_RULES,
  resolveStrategyFamily,
  STRATEGY_FAMILY_GATE_PROFILES,
  type StrategyFamily,
} from "./contracts/gate-profiles.ts";
import {
  type ComboSpreadStressInput,
  type ComboSpreadStressReport,
  evaluateComboSpreadStress,
  type OptionTwinCostInput,
  type OptionTwinCostReport,
  requireOptionTwinCostPass,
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

export type DateClusteredEventObservation = Readonly<{
  eventDate: string;
  returnValue: number;
  controlReturnValue?: number;
}>;

export type DateClusteredEventsResult = Readonly<{
  rawObservations: number;
  uniqueEventDates: number;
  eventDates: readonly string[];
  clusteredReturns: readonly number[];
  clusteredAlphaReturns: readonly number[] | null;
  meanReturn: number | null;
  alphaCi: BlockBootstrapMeanCi | null;
}>;

export type BearishHedgeInput = Readonly<{
  positiveBearRegimes: number;
  totalBearRegimes: number;
  portfolioMaxDdReductionRel: number;
  portfolioCalmarLiftRel: number;
  alwaysOnPutBaselineSharpeDelta: number;
  annualBullCarryDragPctNlv: number;
  antiChaseBounceVerified: boolean;
  vixSpikeStressPassed: boolean;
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
  earningsWeekShortOptionUsed?: boolean;
  worstTradeLossPctNlv?: number;
  /** Separate LEAPS premium outlay fraction of NLV (must be <= 0.06 on leaps-options). */
  leapsPremiumPctNlv?: number;
}>;

export type StrategyFamilyGateInput = Readonly<{
  family: string;
  seed: string;
  tradesTotal: number;
  tradesOos: number;
  regimesCovered: number;
  /** Realized OOS return per trade (as NLV fraction, e.g. +0.005 or -0.02). */
  oosReturns: readonly number[];
  /** Signed non-positive realized OOS maximum drawdown in [-1, 0]. */
  oosMaxDrawdown: number;
  /** Calendar years covered by the backtest history (required when profile.sample.minYears != null). */
  yearsCovered?: number;
  /** Number of bars in underlying daily history when required. */
  barsCount?: number;
  /** Annualized event frequency for rare-event families (guards against family shopping). */
  eventsPerYear?: number;
  /** Total pre-registered / tested trials in the family ledger (raw trial count). */
  trialsTotal: number;
  oosSharpe?: number | null;
  calmar?: number | null;
  /** Set true when maxDrawdown === 0 && cagr > 0 so Calmar = null does not falsely fail. */
  zeroDrawdownPositiveCagr?: boolean;
  profitFactor?: number | null;
  /** Ratio of average winning trade to average losing trade (required by trend-following). */
  avgWinToLossRatio?: number | null;
  /** Net annualized alpha vs underlying after theta/financing/roll (required by leaps-options). */
  netAlphaOverUnderlying?: number | null;
  oosReturnSkew?: number | null;
  deflatedSharpeProbability?: number | null;
  binomialBaselinePValue?: number | null;
  pbo?: number | null;
  fdrQValue?: number | null;
  neighbourPassShare?: number | null;
  parameterPlateauPassed?: boolean;
  placeboDateTestPassed?: boolean;
  profitableFolds?: number;
  regimeSplitValidated?: boolean;
  matchedControl?: MatchedControlInput;
  /** Multi-symbol event observations clustered by eventDate for event-calendar-non-0dte. */
  eventObservations?: readonly DateClusteredEventObservation[];
  /** Portfolio-marginal metrics for bearish-hedge-sleeve. */
  bearishHedge?: BearishHedgeInput;
  /** Required for `equity-bps` families; rejected for option families. */
  equityCostStress?: Readonly<{
    costBps: number;
    stressedOosSharpe: number | null;
  }>;
  /** Mandatory Stage-2 Option-Twin input for underlying-signal-only families in v2. */
  optionTwin?: Omit<OptionTwinCostInput, "family">;
  /** Required for `option-combo-cents-per-leg` families. */
  comboStress?: ComboSpreadStressInput;
  /** Required for option families to verify Layer 1 invariants. */
  layer1Audit?: Layer1AuditInput;
  pinRiskAudited?: boolean;
  eventWideningVerified?: boolean;
  annualRollFrictionIncluded?: boolean;
  intradayQuoteFreshnessVerified?: boolean;
  settlementType?: "cash" | "physical";
  /** Optional override for dynamic block lengths (`max-hold-days`, `max-dte-hold`). */
  blockLengthOverride?: number;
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
  optionTwinReport: OptionTwinCostReport | null;
  clusteredEvents: DateClusteredEventsResult | null;
  operationalReadiness: OperationalReadinessStatus;
}>;

/** Returns the frozen Layer 2 `GateProfile` for a canonical v2 ID or legacy v1 alias. */
export const getGateProfile = (family: string): GateProfile => {
  const canonical = resolveStrategyFamily(family);
  return STRATEGY_FAMILY_GATE_PROFILES[canonical];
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

/**
 * Clusters multi-symbol event observations by unique `eventDate` (`N_events`, never
 * `N_symbols * N_events`), computing equal-weight cross-sectional mean returns per date,
 * optional paired excess returns vs matched controls, and a date-clustered 95% bootstrap CI
 * (`blockLength = 1` over unique event dates).
 */
export const clusterEventReturnsByDate = (
  observations: readonly DateClusteredEventObservation[],
  resamples = DEFAULT_BOOTSTRAP_RESAMPLES,
  seed = "event-date-cluster"
): DateClusteredEventsResult => {
  assertPositiveInt(resamples, "resamples");
  if (observations.length === 0) {
    return {
      alphaCi: null,
      clusteredAlphaReturns: null,
      clusteredReturns: [],
      eventDates: [],
      meanReturn: null,
      rawObservations: 0,
      uniqueEventDates: 0,
    };
  }
  const byDate = new Map<
    string,
    { returns: number[]; alphas: number[]; hasControl: boolean }
  >();
  let allHaveControl = true;
  for (const obs of observations) {
    const trimmed = obs.eventDate.trim();
    if (trimmed.length === 0) {
      throw new RangeError("eventDate must be a non-empty string");
    }
    if (!Number.isFinite(obs.returnValue)) {
      throw new RangeError(
        `returnValue must be finite; got ${obs.returnValue}`
      );
    }
    let entry = byDate.get(trimmed);
    if (entry === undefined) {
      entry = { alphas: [], hasControl: true, returns: [] };
      byDate.set(trimmed, entry);
    }
    entry.returns.push(obs.returnValue);
    if (obs.controlReturnValue === undefined) {
      allHaveControl = false;
      entry.hasControl = false;
    } else {
      if (!Number.isFinite(obs.controlReturnValue)) {
        throw new RangeError(
          `controlReturnValue must be finite; got ${obs.controlReturnValue}`
        );
      }
      entry.alphas.push(obs.returnValue - obs.controlReturnValue);
    }
  }
  const sortedEntries = [...byDate.entries()].sort(([left], [right]) =>
    left < right ? -1 : 1
  );
  const eventDates = sortedEntries.map(([day]) => day);
  const clusteredReturns = sortedEntries.map(([, entry]) =>
    mean(entry.returns)
  );
  const clusteredAlphaReturns = allHaveControl
    ? sortedEntries.map(([, entry]) => mean(entry.alphas))
    : null;
  const alphaCi =
    clusteredAlphaReturns === null
      ? null
      : blockBootstrapMeanCi(clusteredAlphaReturns, 1, resamples, seed);
  return {
    alphaCi,
    clusteredAlphaReturns,
    clusteredReturns,
    eventDates,
    meanReturn: mean(clusteredReturns),
    rawObservations: observations.length,
    uniqueEventDates: eventDates.length,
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
  const leapsPrem = input.layer1Audit?.leapsPremiumPctNlv;
  if (
    leapsPrem !== undefined &&
    (!Number.isFinite(leapsPrem) || leapsPrem < 0)
  ) {
    throw new RangeError(
      `layer1Audit.leapsPremiumPctNlv must be a finite number >= 0; got ${leapsPrem}`
    );
  }
  if (input.blockLengthOverride !== undefined) {
    assertPositiveInt(input.blockLengthOverride, "blockLengthOverride");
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
    } else {
      if (!audit.optionsOnly) violations.add("layer1_options_only_violated");
      if (!audit.definedRiskOnly) {
        violations.add("layer1_defined_risk_violated");
      }
      if (audit.usesExcludedShortUnderlying === true) {
        violations.add("layer1_short_option_exclusion_violated");
      }
      if (
        profile.operational.blockShortOptionsInEarningsWeek &&
        audit.earningsWeekShortOptionUsed === true
      ) {
        violations.add("layer1_earnings_week_short_option_violated");
      }
    }
  }
  if (
    audit?.worstTradeLossPctNlv !== undefined &&
    audit.worstTradeLossPctNlv > cap
  ) {
    violations.add("layer1_max_loss_exceeds_2pct_nlv");
  }
  if (profile.operational.leapsPremiumCapPctNlv !== null) {
    const leapsCap = profile.operational.leapsPremiumCapPctNlv + CAP_EPSILON;
    if (audit?.leapsPremiumPctNlv === undefined) {
      violations.add("missing_leaps_premium_cap_audit");
    } else if (audit.leapsPremiumPctNlv > leapsCap) {
      violations.add("layer1_leaps_premium_exceeds_6pct_nlv");
    }
  }
};

const evaluateCostChecks = (
  profile: GateProfile,
  input: StrategyFamilyGateInput,
  layer1Violations: Set<string>,
  warnings: Set<string>
): Readonly<{
  checks: StrategyFamilyCheck[];
  comboStressReport: ComboSpreadStressReport | null;
  optionTwinReport: OptionTwinCostReport | null;
}> => {
  if (profile.costModel.kind === "equity-bps") {
    const checks: StrategyFamilyCheck[] = [];
    if (input.equityCostStress === undefined) {
      checks.push(
        makeCheck(
          "costStress",
          "Stage-1 equity bps cost stress",
          false,
          null,
          `cost >= 1 bps; OOS Sharpe > 0 at ${profile.costModel.passStressMultiple}x`,
          "Missing required equityCostStress input."
        )
      );
    } else {
      const { costBps, stressedOosSharpe } = input.equityCostStress;
      const passed =
        Number.isFinite(costBps) &&
        costBps >= 1 &&
        stressedOosSharpe !== null &&
        Number.isFinite(stressedOosSharpe) &&
        stressedOosSharpe > 0;
      checks.push(
        makeCheck(
          "costStress",
          "Stage-1 equity bps cost stress",
          passed,
          stressedOosSharpe,
          `cost >= 1 bps; OOS Sharpe > 0 at ${profile.costModel.passStressMultiple}x`,
          `Base ${costBps} bps; stressed OOS Sharpe ${stressedOosSharpe === null ? "not computed (no return variance)" : stressedOosSharpe.toFixed(2)}.`
        )
      );
    }

    // All v2 equity-bps underlying-signal-only profiles enforce Stage-2 Option-Twin NBBO verification.
    let optionTwinReport: OptionTwinCostReport | null = null;
    const twinThreshold = `+EV at ${profile.costModel.optionTwinPassStressMultiple}x NBBO${profile.costModel.maxOptionSpreadShareOfGrossEdge === null ? "" : ` and spread <= ${(profile.costModel.maxOptionSpreadShareOfGrossEdge * 100).toFixed(0)}% gross edge`}`;
    if (input.optionTwin === undefined) {
      checks.push(
        makeCheck(
          "stage2OptionTwin",
          "Stage-2 Option-Twin NBBO cost gate",
          false,
          null,
          twinThreshold,
          "Missing required Stage-2 Option-Twin combo stress input (Vertex enforces No Shares Ever)."
        )
      );
    } else {
      optionTwinReport = requireOptionTwinCostPass({
        ...input.optionTwin,
        family: profile.family,
      });
      for (const violation of optionTwinReport.layer1Violations) {
        layer1Violations.add(violation);
      }
      for (const warning of optionTwinReport.warnings) {
        warnings.add(warning);
      }
      const romr =
        optionTwinReport.comboStressReport.tiers === null
          ? null
          : optionTwinReport.comboStressReport.tiers.passTier.meanNetRomr;
      const shareText =
        optionTwinReport.spreadDragShare === null
          ? ""
          : `; spread share ${(optionTwinReport.spreadDragShare * 100).toFixed(1)}%`;
      checks.push(
        makeCheck(
          "stage2OptionTwin",
          "Stage-2 Option-Twin NBBO cost gate",
          optionTwinReport.passed,
          romr,
          twinThreshold,
          optionTwinReport.passed && romr !== null
            ? `Passed Stage-2 Option-Twin at ${profile.costModel.optionTwinPassStressMultiple}x NBBO (mean net ROMR ${(romr * 100).toFixed(2)}%${shareText}).`
            : `Failed Stage-2 Option-Twin: ${[...optionTwinReport.failureReasons, ...optionTwinReport.layer1Violations].join(", ")}.`
        )
      );
    }
    return { checks, comboStressReport: null, optionTwinReport };
  }

  if (input.comboStress === undefined) {
    return {
      checks: [
        makeCheck(
          "costStress",
          "NBBO combo spread stress",
          false,
          null,
          `cents/leg NBBO >= ${profile.costModel.passStressMultiple}x`,
          input.equityCostStress === undefined
            ? "Missing required cents/leg NBBO comboStress input."
            : "Equity bps cost stress is refused for option families; supply cents/leg NBBO comboStress."
        ),
      ],
      comboStressReport: null,
      optionTwinReport: null,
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
  const checks = [
    makeCheck(
      "costStress",
      "NBBO combo spread stress",
      report.passed,
      romr,
      `+EV at ${profile.costModel.passStressMultiple}x NBBO (${profile.costModel.diagnosticStressMultiple}x diagnostic)`,
      detail
    ),
  ];
  if (profile.costModel.requireEventWidening) {
    const ok = input.eventWideningVerified === true;
    checks.push(
      makeCheck(
        "eventWidening",
        "Event-day spread widening stress",
        ok,
        ok ? 1 : 0,
        "eventWideningVerified === true",
        ok
          ? "Event-day NBBO spread widening verified."
          : "Missing required event-day NBBO spread widening check."
      )
    );
  }
  if (profile.costModel.includeAnnualRollFriction) {
    const ok = input.annualRollFrictionIncluded === true;
    checks.push(
      makeCheck(
        "annualRollFriction",
        "LEAPS annual strike/expiry roll friction",
        ok,
        ok ? 1 : 0,
        "annualRollFrictionIncluded === true",
        ok
          ? "Annual LEAPS roll friction included in cost model."
          : "Missing required annual LEAPS strike/expiry roll friction."
      )
    );
  }
  return { checks, comboStressReport: report, optionTwinReport: null };
};

const evaluateSampleChecks = (
  profile: GateProfile,
  input: StrategyFamilyGateInput,
  effectiveTradesTotal: number,
  clusteredEvents: DateClusteredEventsResult | null
): StrategyFamilyCheck[] => {
  const unitLabel = profile.sample.clusterByEventDate
    ? "unique event dates (N_events)"
    : "trades/episodes";
  const checks: StrategyFamilyCheck[] = [
    makeCheck(
      "minTrades",
      profile.sample.clusterByEventDate
        ? "Minimum unique event dates (date-clustered)"
        : "Minimum sample size",
      effectiveTradesTotal >= profile.sample.minTradesTotal &&
        input.tradesOos >= profile.sample.minTradesOos,
      effectiveTradesTotal,
      `>= ${profile.sample.minTradesTotal} total ${unitLabel}, >= ${profile.sample.minTradesOos} OOS`,
      clusteredEvents === null
        ? `${effectiveTradesTotal} total ${unitLabel}, ${input.tradesOos} OOS.`
        : `${effectiveTradesTotal} unique event dates (clustered from ${clusteredEvents.rawObservations} raw symbol-event observations), ${input.tradesOos} OOS.`
    ),
  ];
  if (profile.sample.minYears !== null) {
    const yearsOk =
      input.yearsCovered !== undefined &&
      Number.isFinite(input.yearsCovered) &&
      input.yearsCovered >= profile.sample.minYears;
    checks.push(
      makeCheck(
        "minYears",
        "Minimum calendar history horizon",
        yearsOk,
        input.yearsCovered ?? null,
        `>= ${profile.sample.minYears} years`,
        input.yearsCovered === undefined
          ? "Missing required yearsCovered."
          : `${input.yearsCovered} years covered.`
      )
    );
  }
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
  input: StrategyFamilyGateInput,
  clusteredEvents: DateClusteredEventsResult | null
): StrategyFamilyCheck[] => {
  const checks: StrategyFamilyCheck[] = [];
  if (
    profile.oosAndWalkForward.forwardFolds > 0 &&
    !profile.oosAndWalkForward.dropStandaloneBullFolds
  ) {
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
    const dims = profile.oosAndWalkForward.regimeSplitDimensions;
    const dimsText = dims.length === 0 ? "" : ` (${dims.join(", ")})`;
    checks.push(
      makeCheck(
        "regimeSplit",
        `Regime-stratified OOS split${dimsText}`,
        splitOk,
        splitOk ? 1 : 0,
        "regimeSplitValidated === true",
        splitOk
          ? `Regime-stratified OOS evaluation supplied${dimsText}.`
          : `Missing required regime-stratified OOS validation${dimsText}.`
      )
    );
  }
  if (
    profile.oosAndWalkForward.requireMatchedControl &&
    profile.sample.minControlSessions !== null
  ) {
    const minControls = profile.sample.minControlSessions;
    const ctrl = input.matchedControl;
    if (ctrl === undefined) {
      checks.push(
        makeCheck(
          "matchedControl",
          "Paired alpha vs matched control",
          false,
          null,
          `control sessions >= ${minControls} and 95% CI lower > 0`,
          "Missing required matchedControl comparison."
        )
      );
    } else {
      const effectiveLower =
        clusteredEvents?.alphaCi?.ciLower ?? ctrl.alphaCiLower;
      const effectiveUpper =
        clusteredEvents?.alphaCi?.ciUpper ?? ctrl.alphaCiUpper;
      const ctrlOk =
        ctrl.controlSessionCount >= minControls &&
        Number.isFinite(effectiveLower) &&
        Number.isFinite(effectiveUpper) &&
        effectiveLower <= effectiveUpper &&
        effectiveLower > 0;
      checks.push(
        makeCheck(
          "matchedControl",
          "Paired alpha vs matched control",
          ctrlOk,
          effectiveLower,
          `control sessions >= ${minControls} and 95% CI lower > 0`,
          `${ctrl.controlSessionCount} control sessions; paired alpha 95% CI [${effectiveLower.toFixed(4)}, ${effectiveUpper.toFixed(4)}].`
        )
      );
    }
  }
  return checks;
};

const evaluateBearishHedgeChecks = (
  profile: GateProfile,
  hedge: BearishHedgeInput | undefined
): StrategyFamilyCheck[] => {
  const minBearPos = profile.oosAndWalkForward.minProfitableFolds;
  const minBearTotal = profile.sample.minRegimes;
  const ddRedMin = profile.metrics.portfolioMaxDdReductionRelMin as number;
  const calmarLiftMin = profile.metrics.portfolioCalmarLiftRelMin as number;
  const baselineDeltaMin = profile.metrics
    .beatAlwaysOnPutBaselineSharpeDeltaMin as number;
  const dragMax = profile.metrics.maxAnnualBullCarryDragPctNlv as number;

  if (hedge === undefined) {
    return [
      makeCheck(
        "bearishPortfolioMarginal",
        "Bearish hedge portfolio-marginal and crisis-alpha checks",
        false,
        null,
        `>= ${minBearPos}/${minBearTotal} bear regimes positive; DD red >= ${(ddRedMin * 100).toFixed(0)}% OR Calmar >= +${(calmarLiftMin * 100).toFixed(0)}%; beat put >= +${baselineDeltaMin} SR; bull drag <= ${(dragMax * 100).toFixed(1)}%/yr`,
        "Missing required bearishHedge portfolio-marginal metrics."
      ),
    ];
  }

  const bearRegimesOk =
    Number.isInteger(hedge.positiveBearRegimes) &&
    Number.isInteger(hedge.totalBearRegimes) &&
    hedge.totalBearRegimes >= minBearTotal &&
    hedge.positiveBearRegimes >= minBearPos;
  const portfolioDeltaOk =
    (Number.isFinite(hedge.portfolioMaxDdReductionRel) &&
      hedge.portfolioMaxDdReductionRel >= ddRedMin - CAP_EPSILON) ||
    (Number.isFinite(hedge.portfolioCalmarLiftRel) &&
      hedge.portfolioCalmarLiftRel >= calmarLiftMin - CAP_EPSILON);
  const beatPutOk =
    Number.isFinite(hedge.alwaysOnPutBaselineSharpeDelta) &&
    hedge.alwaysOnPutBaselineSharpeDelta >= baselineDeltaMin - CAP_EPSILON;
  const carryOk =
    Number.isFinite(hedge.annualBullCarryDragPctNlv) &&
    hedge.annualBullCarryDragPctNlv >= 0 &&
    hedge.annualBullCarryDragPctNlv <= dragMax + CAP_EPSILON;

  return [
    makeCheck(
      "bearRegimeConditional",
      "Bear-regime conditional OOS performance",
      bearRegimesOk,
      hedge.positiveBearRegimes,
      `>= ${minBearPos} of >= ${minBearTotal} bear regimes positive`,
      `${hedge.positiveBearRegimes} of ${hedge.totalBearRegimes} bear regimes positive (standalone bull folds dropped).`
    ),
    makeCheck(
      "portfolioMarginalDelta",
      "Portfolio marginal Max DD or Calmar improvement",
      portfolioDeltaOk,
      Math.max(hedge.portfolioMaxDdReductionRel, hedge.portfolioCalmarLiftRel),
      `Max DD reduced >= ${(ddRedMin * 100).toFixed(0)}% rel OR Calmar >= +${(calmarLiftMin * 100).toFixed(0)}% rel`,
      `Portfolio Max DD reduction ${(hedge.portfolioMaxDdReductionRel * 100).toFixed(1)}%, Calmar lift ${(hedge.portfolioCalmarLiftRel * 100).toFixed(1)}%.`
    ),
    makeCheck(
      "beatAlwaysOnPutBaseline",
      "Beats always-on put baseline",
      beatPutOk,
      hedge.alwaysOnPutBaselineSharpeDelta,
      `>= +${baselineDeltaMin} Sharpe delta vs always-on put`,
      `Sharpe delta vs always-on put baseline: ${hedge.alwaysOnPutBaselineSharpeDelta.toFixed(2)}.`
    ),
    makeCheck(
      "bullCarryDrag",
      "Bull-market annual carry drag cap",
      carryOk,
      hedge.annualBullCarryDragPctNlv,
      `<= ${(dragMax * 100).toFixed(1)}% NLV/yr`,
      `Annual bull carry drag ${(hedge.annualBullCarryDragPctNlv * 100).toFixed(2)}% NLV/yr.`
    ),
    makeCheck(
      "antiChaseBounceCheck",
      "Anti-chase relief-bounce entry verification",
      hedge.antiChaseBounceVerified === true,
      hedge.antiChaseBounceVerified ? 1 : 0,
      "antiChaseBounceVerified === true",
      hedge.antiChaseBounceVerified
        ? "Entry verified on relief bounce rather than peak-VIX flush."
        : "Missing required anti-chase relief-bounce entry verification."
    ),
    makeCheck(
      "vixSpikeStress",
      "VIX-spike gap and widening stress",
      hedge.vixSpikeStressPassed === true,
      hedge.vixSpikeStressPassed ? 1 : 0,
      "vixSpikeStressPassed === true",
      hedge.vixSpikeStressPassed
        ? "Survived VIX-spike widening and gap stress."
        : "Missing or failed VIX-spike widening stress."
    ),
  ];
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
  if (profile.metrics.avgWinToLossMin !== null) {
    const ratio = input.avgWinToLossRatio ?? null;
    checks.push(
      makeCheck(
        "avgWinToLoss",
        "Positive-skew avgWin / avgLoss payoff ratio",
        ratio !== null &&
          Number.isFinite(ratio) &&
          ratio >= profile.metrics.avgWinToLossMin,
        ratio,
        `>= ${profile.metrics.avgWinToLossMin}`,
        ratio === null
          ? "Missing required avgWinToLossRatio."
          : `avgWin/avgLoss ratio ${ratio.toFixed(2)}.`
      )
    );
  }
  if (profile.metrics.requirePositiveAlphaNetOfRoll) {
    const alpha = input.netAlphaOverUnderlying ?? null;
    checks.push(
      makeCheck(
        "netAlphaOverUnderlying",
        "Net alpha vs underlying after theta/financing/roll",
        alpha !== null && Number.isFinite(alpha) && alpha > 0,
        alpha,
        "> 0",
        alpha === null
          ? "Missing required netAlphaOverUnderlying."
          : `Net alpha over underlying ${(alpha * 100).toFixed(2)}%.`
      )
    );
  }
  if (profile.evaluationMode === "portfolio-marginal-and-crisis-alpha") {
    checks.push(...evaluateBearishHedgeChecks(profile, input.bearishHedge));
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
  if (
    profile.multipleTesting.dsrMode === "exempt" ||
    profile.multipleTesting.dsrMode === "exempt-low-frequency" ||
    profile.multipleTesting.dsrMode === "active-regime-or-portfolio-delta"
  ) {
    return makeCheck(
      "deflatedSharpe",
      `Deflated Sharpe ratio (${profile.multipleTesting.dsrMode})`,
      true,
      dsr,
      `${profile.multipleTesting.dsrMode} (diagnostic only)`,
      `Standalone pooled DSR >= 0.95 dropped for ${profile.family} (${profile.multipleTesting.dsrMode}); governed by pre-registered hypothesis budget and family-specific tests.`,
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
    "Per-family N_eff Deflated Sharpe ratio",
    isUnitProbability(dsr) && dsr >= dsrMin,
    dsr,
    `>= ${dsrMin} (per-family N_eff)`,
    dsr === null
      ? "Missing required per-family N_eff Deflated Sharpe probability."
      : `Per-family N_eff DSR ${dsr.toFixed(3)}.`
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
        `${input.trialsTotal} total trials in family ledger.`
      )
    );
  }
  checks.push(evaluateDsrCheck(profile, input, warnings));
  if (profile.multipleTesting.binomialBaselinePMax !== null) {
    const pValue = input.binomialBaselinePValue ?? null;
    checks.push(
      makeCheck(
        "binomialBaseline",
        "Binomial / bootstrap p-value vs baseline",
        isUnitProbability(pValue) &&
          pValue <= profile.multipleTesting.binomialBaselinePMax,
        pValue,
        `<= ${profile.multipleTesting.binomialBaselinePMax}`,
        pValue === null
          ? "Missing required binomialBaselinePValue."
          : `Baseline p-value ${pValue.toFixed(4)}.`
      )
    );
  }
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
  if (profile.multipleTesting.requireParameterPlateau) {
    const ok = input.parameterPlateauPassed === true;
    checks.push(
      makeCheck(
        "parameterPlateau",
        "Parameter plateau stability",
        ok,
        ok ? 1 : 0,
        "parameterPlateauPassed === true",
        ok
          ? "Parameter plateau verified across adjacent settings."
          : "Missing required parameter plateau verification."
      )
    );
  }
  if (profile.multipleTesting.requirePlaceboDateTest) {
    const ok = input.placeboDateTestPassed === true;
    checks.push(
      makeCheck(
        "placeboDateTest",
        "Placebo event-date falsification test",
        ok,
        ok ? 1 : 0,
        "placeboDateTestPassed === true",
        ok
          ? "Placebo date falsification test passed."
          : "Missing required placebo event-date test."
      )
    );
  }
  return checks;
};

const evaluateBootstrapCheck = (
  profile: GateProfile,
  returnsForStress: readonly number[],
  blockDrawdown: BlockBootstrapDrawdownResult | null
): Readonly<{
  check: StrategyFamilyCheck;
  looShock: LeaveOneOutShockResult | null;
}> => {
  if (profile.bootstrapAndStress.bootstrapMethod !== "leave-one-out-shock") {
    const ddFloor = profile.bootstrapAndStress.drawdownP5Min as number;
    const passed =
      blockDrawdown !== null &&
      blockDrawdown.probabilityOfProfit >=
        profile.bootstrapAndStress.probabilityOfProfitMin &&
      blockDrawdown.drawdownP5 >= ddFloor;
    return {
      check: makeCheck(
        "blockBootstrap",
        `Block-bootstrap (${profile.bootstrapAndStress.bootstrapMethod}) drawdown and profit probability`,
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
    returnsForStress,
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
 * Evaluates a strategy study against its Layer 2 `GateProfile` (`vertex-gate-profiles-v2`) while
 * enforcing immutable Layer 1 hard owner safety rules. Research validation only: returns
 * `executionAuthority: "none"` and separates `researchValidationPassed` from `operationalReadiness`.
 */
export const evaluateStrategyFamilyGate = (
  input: StrategyFamilyGateInput
): StrategyFamilyGateReport => {
  const profile = getGateProfile(input.family);
  validateGateInput(input);
  const resamples = input.bootstrapResamples ?? DEFAULT_BOOTSTRAP_RESAMPLES;
  const layer1Violations = new Set<string>();
  const warnings = new Set<string>();

  const clusteredEvents =
    profile.sample.clusterByEventDate && input.eventObservations !== undefined
      ? clusterEventReturnsByDate(
          input.eventObservations,
          resamples,
          `${input.seed}:event-cluster`
        )
      : null;

  const effectiveTradesTotal =
    clusteredEvents === null
      ? input.tradesTotal
      : clusteredEvents.uniqueEventDates;
  const effectiveReturns =
    clusteredEvents !== null && clusteredEvents.clusteredReturns.length > 0
      ? clusteredEvents.clusteredReturns
      : input.oosReturns;

  collectLayer1Violations(profile, input.layer1Audit, layer1Violations);
  const {
    checks: costChecks,
    comboStressReport,
    optionTwinReport,
  } = evaluateCostChecks(profile, input, layer1Violations, warnings);

  const blockLength =
    input.blockLengthOverride ?? profile.bootstrapAndStress.defaultBlockLength;
  const computedCvar95 = cvar95(effectiveReturns);
  const expectancyCi = blockBootstrapMeanCi(
    effectiveReturns,
    blockLength,
    resamples,
    `${input.seed}:expectancy`
  );
  const blockDrawdown = blockBootstrapDrawdown(
    effectiveReturns,
    blockLength,
    resamples,
    `${input.seed}:drawdown`
  );
  const { check: bootstrapCheck, looShock } = evaluateBootstrapCheck(
    profile,
    effectiveReturns,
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
    ...costChecks,
    ...evaluateSampleChecks(
      profile,
      input,
      effectiveTradesTotal,
      clusteredEvents
    ),
    ...evaluateSplitChecks(profile, input, clusteredEvents),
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
  if (profile.operational.requireIntradayQuoteFreshness) {
    const freshOk = input.intradayQuoteFreshnessVerified === true;
    checks.push(
      makeCheck(
        "intradayQuoteFreshness",
        "Intraday quote freshness verification",
        freshOk,
        freshOk ? 1 : 0,
        "intradayQuoteFreshnessVerified === true",
        freshOk
          ? "Intraday quote freshness verified."
          : "Missing required intraday quote freshness verification."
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
    effectiveTradesTotal < profile.sample.lowPowerPilotThreshold;
  if (isLowPowerPilot) warnings.add("low_power_pilot");

  const status: StrategyFamilyGateReport["status"] = researchValidationPassed
    ? isLowPowerPilot
      ? "pilot-only"
      : "pass"
    : "fail";

  return {
    blockDrawdown,
    checks,
    clusteredEvents,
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
    optionTwinReport,
    pilotStatus: isLowPowerPilot ? "low-power-pilot" : "standard",
    profileVersion: profile.version,
    requiresOwnerApproval: true,
    researchScope: profile.researchScope,
    researchValidationPassed,
    status,
    warnings: [...warnings],
  };
};
