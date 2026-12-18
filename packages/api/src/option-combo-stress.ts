// Cents-per-leg NBBO option combo spread stress model for 0DTE, rare-event, and swing options.
// Pure and deterministic. Research validation only: nothing here routes, arms, or submits orders.

import {
  LAYER1_UNIVERSAL_SAFETY_RULES,
  type OptionComboCostModel,
  type OptionComboTrade,
  resolveStrategyFamily,
  STRATEGY_FAMILY_GATE_PROFILES,
  type StrategyFamily,
} from "./contracts/gate-profiles.ts";
import { mean } from "./quant-lab/quant-arrays.ts";

const CENTS_PER_DOLLAR = 100;
const CAP_EPSILON = 1e-6;

export type ComboSpreadCostBreakdown = Readonly<{
  spreadDollars: number;
  feeDollars: number;
  totalCostDollars: number;
}>;

export type ComboSpreadCostInput = Readonly<{
  legs: number;
  contracts: number;
  spreadMultiplier: number;
  model: OptionComboCostModel;
}>;

export type ComboSpreadTierMetrics = Readonly<{
  multiplier: number;
  tradeCount: number;
  totalNetPnlDollars: number;
  meanNetPnlDollars: number;
  meanNetRomr: number;
  aggregateNetRomr: number;
  totalCostDollars: number;
  avgCostPerTradeDollars: number;
  positiveExpectancy: boolean;
}>;

export type ComboSpreadStressInput = Readonly<{
  trades: readonly OptionComboTrade[];
  defaultModel?: OptionComboCostModel;
  accountNlvDollars?: number;
  passStressMultiple?: number;
  diagnosticStressMultiple?: number | null;
  requireExitWidening?: boolean;
  requireNlvCheck?: boolean;
}>;

export type ComboSpreadStressReport = Readonly<{
  executionAuthority: "none";
  passed: boolean;
  passStressMultiple: number;
  diagnosticStressMultiple: number | null;
  diagnosticSurvived: boolean | null;
  failureReasons: readonly string[];
  layer1Violations: readonly string[];
  warnings: readonly string[];
  tiers: Readonly<{
    gross0x: ComboSpreadTierMetrics;
    base1x: ComboSpreadTierMetrics;
    passTier: ComboSpreadTierMetrics;
    diagnosticTier: ComboSpreadTierMetrics | null;
  }> | null;
}>;

const requirePositiveInt = (value: number, name: string): void => {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be an integer >= 1; got ${value}`);
  }
};

const requireFiniteNonNegative = (value: number, name: string): void => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0; got ${value}`);
  }
};

const requireFinitePositive = (value: number, name: string): void => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0; got ${value}`);
  }
};

const validateCostModel = (model: OptionComboCostModel): void => {
  requireFinitePositive(
    model.nbboHalfSpreadCentsPerLeg,
    "nbboHalfSpreadCentsPerLeg"
  );
  requireFiniteNonNegative(
    model.exitWideningCentsPerLeg,
    "exitWideningCentsPerLeg"
  );
  requireFiniteNonNegative(
    model.commissionPerContract,
    "commissionPerContract"
  );
  requireFiniteNonNegative(
    model.exchangeAndOccFeePerContract,
    "exchangeAndOccFeePerContract"
  );
  if (model.commissionPerContract + model.exchangeAndOccFeePerContract <= 0) {
    throw new RangeError(
      "commissionPerContract + exchangeAndOccFeePerContract must be > 0 for calibrated option costs"
    );
  }
  requireFinitePositive(model.multiplier, "multiplier");
  if (model.roundTripSides !== 1 && model.roundTripSides !== 2) {
    throw new RangeError(
      `roundTripSides must be 1 or 2; got ${String(model.roundTripSides)}`
    );
  }
};

/**
 * Total dollar cost of one option combo trade at a given NBBO spread multiplier (`0`, `1`, `1.5`, `2`).
 * At `spreadMultiplier === 0` (frictionless mid baseline), spread and fees are both 0, while the
 * underlying cost model is still validated so zero-spread / zero-fee models are never accepted.
 */
export const comboSpreadCostDollars = (
  input: ComboSpreadCostInput
): ComboSpreadCostBreakdown => {
  requirePositiveInt(input.legs, "legs");
  requirePositiveInt(input.contracts, "contracts");
  requireFiniteNonNegative(input.spreadMultiplier, "spreadMultiplier");
  validateCostModel(input.model);

  if (input.spreadMultiplier === 0) {
    return { feeDollars: 0, spreadDollars: 0, totalCostDollars: 0 };
  }

  const entryHalfDollarsPerLeg =
    input.model.nbboHalfSpreadCentsPerLeg / CENTS_PER_DOLLAR;
  const exitHalfDollarsPerLeg =
    input.model.roundTripSides === 2
      ? (input.model.nbboHalfSpreadCentsPerLeg +
          input.model.exitWideningCentsPerLeg) /
        CENTS_PER_DOLLAR
      : 0;
  const spreadDollars =
    input.spreadMultiplier *
    (entryHalfDollarsPerLeg + exitHalfDollarsPerLeg) *
    input.legs *
    input.contracts *
    input.model.multiplier;
  const feeDollars =
    (input.model.commissionPerContract +
      input.model.exchangeAndOccFeePerContract) *
    input.legs *
    input.contracts *
    input.model.roundTripSides;
  return {
    feeDollars,
    spreadDollars,
    totalCostDollars: spreadDollars + feeDollars,
  };
};

const entryOnlyCostAt1xDollars = (
  legs: number,
  contracts: number,
  model: OptionComboCostModel
): number => {
  const entrySpread =
    (model.nbboHalfSpreadCentsPerLeg / CENTS_PER_DOLLAR) *
    legs *
    contracts *
    model.multiplier;
  const entryFees =
    (model.commissionPerContract + model.exchangeAndOccFeePerContract) *
    legs *
    contracts;
  return entrySpread + entryFees;
};

type ResolvedTrade = Readonly<{
  legs: number;
  contracts: number;
  grossPnlDollars: number;
  maxRiskDollars: number;
  nlvDollars: number | undefined;
  model: OptionComboCostModel;
}>;

const evaluateTier = (
  trades: readonly ResolvedTrade[],
  multiplier: number
): ComboSpreadTierMetrics => {
  const netPnls: number[] = [];
  const netRomrs: number[] = [];
  let totalNetPnlDollars = 0;
  let totalMaxRiskDollars = 0;
  let totalCostDollars = 0;
  for (const trade of trades) {
    const cost = comboSpreadCostDollars({
      contracts: trade.contracts,
      legs: trade.legs,
      model: trade.model,
      spreadMultiplier: multiplier,
    });
    const netPnl = trade.grossPnlDollars - cost.totalCostDollars;
    netPnls.push(netPnl);
    netRomrs.push(netPnl / trade.maxRiskDollars);
    totalNetPnlDollars += netPnl;
    totalMaxRiskDollars += trade.maxRiskDollars;
    totalCostDollars += cost.totalCostDollars;
  }
  const meanNetPnlDollars = mean(netPnls);
  const meanNetRomr = mean(netRomrs);
  const aggregateNetRomr = totalNetPnlDollars / totalMaxRiskDollars;
  return {
    aggregateNetRomr,
    avgCostPerTradeDollars: totalCostDollars / trades.length,
    meanNetPnlDollars,
    meanNetRomr,
    multiplier,
    positiveExpectancy:
      meanNetPnlDollars > 0 && meanNetRomr > 0 && aggregateNetRomr > 0,
    totalCostDollars,
    totalNetPnlDollars,
    tradeCount: trades.length,
  };
};

const auditTradeNlv = (
  trade: ResolvedTrade,
  requireNlvCheck: boolean,
  layer1Violations: Set<string>
): void => {
  if (trade.nlvDollars === undefined) {
    if (requireNlvCheck) layer1Violations.add("missing_nlv");
    return;
  }
  const costAt1x = comboSpreadCostDollars({
    contracts: trade.contracts,
    legs: trade.legs,
    model: trade.model,
    spreadMultiplier: 1,
  });
  const entryCost = entryOnlyCostAt1xDollars(
    trade.legs,
    trade.contracts,
    trade.model
  );
  const netPnlAt1x = trade.grossPnlDollars - costAt1x.totalCostDollars;
  const cap = LAYER1_UNIVERSAL_SAFETY_RULES.maxLossPctNlv + CAP_EPSILON;
  if (
    (trade.maxRiskDollars + entryCost) / trade.nlvDollars > cap ||
    Math.max(0, -netPnlAt1x) / trade.nlvDollars > cap
  ) {
    layer1Violations.add("layer1_max_risk_exceeds_2pct_nlv");
  }
};

const resolveComboTrades = (
  trades: readonly OptionComboTrade[],
  defaultModel: OptionComboCostModel | undefined,
  accountNlvDollars: number | undefined,
  requireExitWidening: boolean,
  requireNlvCheck: boolean
): Readonly<{
  resolved: ResolvedTrade[];
  failureReasons: Set<string>;
  layer1Violations: Set<string>;
}> => {
  const resolved: ResolvedTrade[] = [];
  const failureReasons = new Set<string>();
  const layer1Violations = new Set<string>();
  for (const trade of trades) {
    requirePositiveInt(trade.legs, "trade.legs");
    requirePositiveInt(trade.contracts, "trade.contracts");
    if (!Number.isFinite(trade.grossPnlDollars)) {
      throw new RangeError(
        `trade.grossPnlDollars must be finite; got ${trade.grossPnlDollars}`
      );
    }
    requireFinitePositive(trade.maxRiskDollars, "trade.maxRiskDollars");
    if (trade.nlvDollars !== undefined) {
      requireFinitePositive(trade.nlvDollars, "trade.nlvDollars");
    }
    const model = trade.model ?? defaultModel;
    if (model === undefined) {
      throw new RangeError(
        "Each option combo trade requires either trade.model or defaultModel"
      );
    }
    validateCostModel(model);
    if (
      requireExitWidening &&
      (model.roundTripSides !== 2 || model.exitWideningCentsPerLeg <= 0)
    ) {
      failureReasons.add("exit_widening_required");
    }
    const resolvedTrade: ResolvedTrade = {
      contracts: trade.contracts,
      grossPnlDollars: trade.grossPnlDollars,
      legs: trade.legs,
      maxRiskDollars: trade.maxRiskDollars,
      model,
      nlvDollars: trade.nlvDollars ?? accountNlvDollars,
    };
    auditTradeNlv(resolvedTrade, requireNlvCheck, layer1Violations);
    resolved.push(resolvedTrade);
  }
  return { failureReasons, layer1Violations, resolved };
};

/**
 * Evaluates an option-combo trade sequence across `0x` (gross mid), `1x` (calibrated NBBO),
 * `passStressMultiple` (default `1.5x` mandatory gate), and `diagnosticStressMultiple` (default
 * `2.0x` non-blocking diagnostic). Enforces Layer 1 `<= 2%` NLV max loss on both cost-adjusted
 * risk and realized 1x net loss.
 */
export const evaluateComboSpreadStress = (
  input: ComboSpreadStressInput
): ComboSpreadStressReport => {
  const passStressMultiple = input.passStressMultiple ?? 1.5;
  const diagnosticStressMultiple =
    input.diagnosticStressMultiple === undefined
      ? 2.0
      : input.diagnosticStressMultiple;
  requireFinitePositive(passStressMultiple, "passStressMultiple");
  if (diagnosticStressMultiple !== null) {
    requireFinitePositive(diagnosticStressMultiple, "diagnosticStressMultiple");
  }
  if (input.accountNlvDollars !== undefined) {
    requireFinitePositive(input.accountNlvDollars, "accountNlvDollars");
  }
  if (input.defaultModel !== undefined) {
    validateCostModel(input.defaultModel);
  }

  if (input.trades.length === 0) {
    return {
      diagnosticStressMultiple,
      diagnosticSurvived: null,
      executionAuthority: "none",
      failureReasons: ["empty_trades"],
      layer1Violations: [],
      passed: false,
      passStressMultiple,
      tiers: null,
      warnings: [],
    };
  }

  const { failureReasons, layer1Violations, resolved } = resolveComboTrades(
    input.trades,
    input.defaultModel,
    input.accountNlvDollars,
    input.requireExitWidening ?? false,
    input.requireNlvCheck ?? true
  );
  const warnings = new Set<string>();

  const gross0x = evaluateTier(resolved, 0);
  const base1x = evaluateTier(resolved, 1);
  const passTier = evaluateTier(resolved, passStressMultiple);
  const diagnosticTier =
    diagnosticStressMultiple === null
      ? null
      : evaluateTier(resolved, diagnosticStressMultiple);

  if (!passTier.positiveExpectancy) {
    failureReasons.add("pass_spread_stress_negative");
  }
  const diagnosticSurvived =
    diagnosticTier === null ? null : diagnosticTier.positiveExpectancy;
  const passed = failureReasons.size === 0 && layer1Violations.size === 0;
  if (passed && diagnosticSurvived === false) {
    warnings.add("diagnostic_2x_spread_stress_negative");
  }

  return {
    diagnosticStressMultiple,
    diagnosticSurvived,
    executionAuthority: "none",
    failureReasons: [...failureReasons],
    layer1Violations: [...layer1Violations],
    passed,
    passStressMultiple,
    tiers: {
      base1x,
      diagnosticTier,
      gross0x,
      passTier,
    },
    warnings: [...warnings],
  };
};

export type OptionTwinCostInput = Readonly<{
  family: string;
  comboStress: ComboSpreadStressInput;
  /** Optional gross underlying edge ($) used as denominator for maxOptionSpreadShareOfGrossEdge; defaults to gross0x.totalNetPnlDollars. */
  grossUnderlyingEdgeDollars?: number;
  /** Required when profile.costModel.requireLiquidityGateV2 is true (swing-mean-reversion). */
  liquidityGateV2Passed?: boolean;
  /** Required when profile.costModel.requireTradeThroughLimitFill is true (intraday-non-0dte). */
  tradeThroughLimitFillsVerified?: boolean;
}>;

export type OptionTwinCostReport = Readonly<{
  executionAuthority: "none";
  family: StrategyFamily;
  passed: boolean;
  spreadDragShare: number | null;
  maxSpreadShareAllowed: number | null;
  comboStressReport: ComboSpreadStressReport;
  failureReasons: readonly string[];
  layer1Violations: readonly string[];
  warnings: readonly string[];
}>;

/**
 * Shared Stage-2 Option-Twin NBBO cost gate for underlying-signal-only families
 * (`macro-regime`, `trend-following`, `swing-mean-reversion`, `intraday-non-0dte`).
 * Enforces 1.5x NBBO combo stress pass (2x diagnostic), Layer 1 <= 2% NLV cap, optional
 * intraday spread-share cap (base1x.totalCostDollars / grossEdgeDollars <= 0.50), GATE_V2
 * liquidity, and trade-through limit-fill verification.
 */
export const requireOptionTwinCostPass = (
  input: OptionTwinCostInput
): OptionTwinCostReport => {
  const family = resolveStrategyFamily(input.family);
  const profile = STRATEGY_FAMILY_GATE_PROFILES[family];
  const passMultiple =
    profile.costModel.optionTwinPassStressMultiple ??
    profile.costModel.passStressMultiple;
  const diagMultiple =
    profile.costModel.optionTwinDiagnosticStressMultiple ??
    profile.costModel.diagnosticStressMultiple;

  const comboStressReport = evaluateComboSpreadStress({
    ...input.comboStress,
    diagnosticStressMultiple: diagMultiple,
    passStressMultiple: passMultiple,
    requireNlvCheck: true,
  });

  const failureReasons = new Set<string>(comboStressReport.failureReasons);
  const layer1Violations = new Set<string>(comboStressReport.layer1Violations);
  const warnings = new Set<string>(comboStressReport.warnings);

  let spreadDragShare: number | null = null;
  const maxShare = profile.costModel.maxOptionSpreadShareOfGrossEdge;
  if (comboStressReport.tiers !== null) {
    const grossEdge =
      input.grossUnderlyingEdgeDollars ??
      comboStressReport.tiers.gross0x.totalNetPnlDollars;
    if (!Number.isFinite(grossEdge) || grossEdge <= 0) {
      if (maxShare !== null) {
        failureReasons.add("non_positive_gross_edge");
      }
    } else {
      spreadDragShare =
        comboStressReport.tiers.base1x.totalCostDollars / grossEdge;
      if (maxShare !== null && spreadDragShare > maxShare + CAP_EPSILON) {
        failureReasons.add("option_spread_exceeds_gross_edge_cap");
      }
    }
  }

  if (
    profile.costModel.requireLiquidityGateV2 &&
    input.liquidityGateV2Passed !== true
  ) {
    failureReasons.add("liquidity_gate_v2_required");
  }
  if (
    profile.costModel.requireTradeThroughLimitFill &&
    input.tradeThroughLimitFillsVerified !== true
  ) {
    failureReasons.add("trade_through_limit_fill_required");
  }

  return {
    comboStressReport,
    executionAuthority: "none",
    failureReasons: [...failureReasons],
    family,
    layer1Violations: [...layer1Violations],
    maxSpreadShareAllowed: maxShare,
    passed: failureReasons.size === 0 && layer1Violations.size === 0,
    spreadDragShare,
    warnings: [...warnings],
  };
};
