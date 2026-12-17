import { z } from "zod";

// Layer 1 universal hard owner safety floor and Layer 2 strategy-family validation profiles.
// Research and backtest validation contracts only: nothing here routes, arms, or submits orders
// or modifies live risk caps (`final-order-gate.ts` remains untouched).

export const GATE_PROFILE_VERSION = "vertex-gate-profiles-v1" as const;

export const STRATEGY_FAMILY_IDS = [
  "macro-regime",
  "trend-following",
  "swing-options",
  "intraday-momentum",
  "daily-0dte-options",
  "rare-event-options",
] as const;

export type StrategyFamily = (typeof STRATEGY_FAMILY_IDS)[number];

export const StrategyFamilySchema = z.enum(STRATEGY_FAMILY_IDS);

export const RESEARCH_SCOPE_VALUES = [
  "underlying-signal-only",
  "defined-risk-options",
] as const;

export type ResearchScope = (typeof RESEARCH_SCOPE_VALUES)[number];

export const DSR_MODE_VALUES = [
  "gate",
  "diagnostic-when-skewed",
  "exempt",
] as const;

export type DsrMode = (typeof DSR_MODE_VALUES)[number];

export const BOOTSTRAP_METHOD_VALUES = [
  "block",
  "leave-one-out-shock",
] as const;

export type BootstrapMethod = (typeof BOOTSTRAP_METHOD_VALUES)[number];

export const COST_MODEL_KIND_VALUES = [
  "equity-bps",
  "option-combo-cents-per-leg",
] as const;

export type CostModelKind = (typeof COST_MODEL_KIND_VALUES)[number];

export const Layer1SafetyRulesSchema = z
  .object({
    definedRiskAlways: z.literal(true),
    executionAuthority: z.literal("none"),
    failClosedLiveGates: z.tuple([
      z.literal("jev"),
      z.literal("net-drift-gex"),
    ]),
    leapsPremiumCapPctNlv: z.literal(0.06),
    loserExitTradingDaysBeforeExpiry: z.literal(3),
    lowPricedCspPolicyMaxLossPctNlv: z.literal(0.02),
    maxLossPctNlv: z.literal(0.02),
    neverExercise: z.literal(true),
    optionsOnlyNoSharesEver: z.literal(true),
    requiresHumanApprovalForLive: z.literal(true),
    shortDatedPremiumCapPctNlv: z.literal(0.02),
    shortOptionExclusions: z.tuple([
      z.literal("3x-leveraged-etfs"),
      z.literal("earnings-week"),
      z.literal("unacceptable-30pct-drawdown-underlyings"),
    ]),
    version: z.literal("layer1-safety-v1"),
    winnerExpiryCloseEt: z.literal("15:45"),
    zeroDteLiveReadinessGates: z.tuple([
      z.literal("Z01"),
      z.literal("Z02"),
      z.literal("Z03"),
      z.literal("Z04"),
      z.literal("Z05"),
      z.literal("Z06"),
      z.literal("Z07"),
      z.literal("Z08"),
    ]),
  })
  .strict();

export type Layer1SafetyRules = z.infer<typeof Layer1SafetyRulesSchema>;

const signedDrawdownFraction = z.number().min(-1).max(0);

export const GateProfileSchema = z
  .object({
    bootstrapAndStress: z
      .object({
        bootstrapMethod: z.enum(BOOTSTRAP_METHOD_VALUES),
        consecutiveMaxLossShockCount: z.number().int().min(1).nullable(),
        defaultBlockLength: z.number().int().min(1),
        drawdownP5Min: signedDrawdownFraction.nullable(),
        probabilityOfProfitMin: z.number().min(0).max(1),
      })
      .strict(),
    costModel: z
      .object({
        diagnosticStressMultiple: z.number().positive().nullable(),
        kind: z.enum(COST_MODEL_KIND_VALUES),
        passStressMultiple: z.number().positive(),
        requireExitWidening: z.boolean(),
        requirePinAudit: z.boolean(),
      })
      .strict(),
    family: StrategyFamilySchema,
    label: z.string().trim().min(1).max(120),
    metrics: z
      .object({
        calmarMin: z.number().positive().nullable(),
        cvar95MinPctNlv: signedDrawdownFraction.nullable(),
        maxOosDrawdownMin: signedDrawdownFraction,
        maxSingleTradeLossPctNlv: z.literal(0.02),
        oosSharpeMin: z.number().positive().nullable(),
        profitFactorMin: z.number().gt(1).nullable(),
        requirePositiveExpectancyCi: z.boolean(),
      })
      .strict(),
    multipleTesting: z
      .object({
        deflatedSharpeMin: z.number().min(0).max(1).nullable(),
        dsrMode: z.enum(DSR_MODE_VALUES),
        dsrSkewDiagnosticThreshold: z.number().nullable(),
        fdrAlpha: z.number().gt(0).lt(1).nullable(),
        maxPreRegisteredHypotheses: z.number().int().min(1).nullable(),
        neighbourShareMin: z.number().min(0).max(1).nullable(),
        pboMax: z.number().gt(0).lt(1).nullable(),
      })
      .strict(),
    oosAndWalkForward: z
      .object({
        forwardFolds: z.number().int().min(0),
        inSampleFraction: z.number().gt(0).lt(1),
        minProfitableFolds: z.number().int().min(0),
        requireMatchedControl: z.boolean(),
        requireRegimeSplit: z.boolean(),
      })
      .strict(),
    operational: z
      .object({
        preferCashSettledIndex: z.boolean(),
        zeroDteReadinessRequired: z.boolean(),
      })
      .strict(),
    researchScope: z.enum(RESEARCH_SCOPE_VALUES),
    sample: z
      .object({
        lowPowerPilotThreshold: z.number().int().min(1).nullable(),
        maxEventsPerYear: z.number().positive().nullable(),
        minBars: z.number().int().min(1).nullable(),
        minControlSessions: z.number().int().min(1).nullable(),
        minRegimes: z.number().int().min(1),
        minTradesOos: z.number().int().min(1),
        minTradesTotal: z.number().int().min(1),
      })
      .strict(),
    version: z.literal(GATE_PROFILE_VERSION),
  })
  .strict();

export type GateProfile = z.infer<typeof GateProfileSchema>;

export const OptionComboCostModelSchema = z
  .object({
    commissionPerContract: z.number().min(0).default(0.65),
    exchangeAndOccFeePerContract: z.number().min(0).default(0.0253),
    exitWideningCentsPerLeg: z.number().min(0).default(0),
    multiplier: z.number().positive().default(100),
    nbboHalfSpreadCentsPerLeg: z.number().positive(),
    roundTripSides: z.union([z.literal(1), z.literal(2)]).default(2),
  })
  .strict();

export type OptionComboCostModel = z.infer<typeof OptionComboCostModelSchema>;

export const OptionComboTradeSchema = z
  .object({
    contracts: z.number().int().min(1).default(1),
    grossPnlDollars: z.number(),
    legs: z.number().int().min(1),
    maxRiskDollars: z.number().positive(),
    model: OptionComboCostModelSchema.optional(),
    nlvDollars: z.number().positive().optional(),
  })
  .strict();

export type OptionComboTrade = z.infer<typeof OptionComboTradeSchema>;

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
    Object.freeze(value);
  }
  return value;
};

/**
 * Layer 1 universal hard owner safety floor. Never relaxed by any Layer 2 strategy-family profile.
 * Note: policy records the low-priced CSP <= 2% NLV cap while live `final-order-gate.ts:143`
 * currently enforces stricter rejection of all 1-leg SELL orders, and `final-order-gate.ts:192`
 * currently rejects 4-leg combos pending explicit owner approval.
 */
export const LAYER1_UNIVERSAL_SAFETY_RULES: Layer1SafetyRules = deepFreeze(
  Layer1SafetyRulesSchema.parse({
    definedRiskAlways: true,
    executionAuthority: "none",
    failClosedLiveGates: ["jev", "net-drift-gex"],
    leapsPremiumCapPctNlv: 0.06,
    loserExitTradingDaysBeforeExpiry: 3,
    lowPricedCspPolicyMaxLossPctNlv: 0.02,
    maxLossPctNlv: 0.02,
    neverExercise: true,
    optionsOnlyNoSharesEver: true,
    requiresHumanApprovalForLive: true,
    shortDatedPremiumCapPctNlv: 0.02,
    shortOptionExclusions: [
      "3x-leveraged-etfs",
      "earnings-week",
      "unacceptable-30pct-drawdown-underlyings",
    ],
    version: "layer1-safety-v1",
    winnerExpiryCloseEt: "15:45",
    zeroDteLiveReadinessGates: [
      "Z01",
      "Z02",
      "Z03",
      "Z04",
      "Z05",
      "Z06",
      "Z07",
      "Z08",
    ],
  })
);

/**
 * Layer 2 canonical strategy-family validation profiles. Every profile is validated by
 * `GateProfileSchema` and recursively frozen so thresholds cannot be mutated at runtime.
 */
export const STRATEGY_FAMILY_GATE_PROFILES: Readonly<
  Record<StrategyFamily, GateProfile>
> = deepFreeze({
  "daily-0dte-options": GateProfileSchema.parse({
    bootstrapAndStress: {
      bootstrapMethod: "block",
      consecutiveMaxLossShockCount: null,
      defaultBlockLength: 5,
      drawdownP5Min: -0.15,
      probabilityOfProfitMin: 0.8,
    },
    costModel: {
      diagnosticStressMultiple: 2.0,
      kind: "option-combo-cents-per-leg",
      passStressMultiple: 1.5,
      requireExitWidening: true,
      requirePinAudit: true,
    },
    family: "daily-0dte-options",
    label: "Daily 0DTE Defined-Risk Options",
    metrics: {
      calmarMin: null,
      cvar95MinPctNlv: -0.02,
      maxOosDrawdownMin: -0.1,
      maxSingleTradeLossPctNlv: 0.02,
      oosSharpeMin: null,
      profitFactorMin: null,
      requirePositiveExpectancyCi: true,
    },
    multipleTesting: {
      deflatedSharpeMin: 0.95,
      dsrMode: "diagnostic-when-skewed",
      dsrSkewDiagnosticThreshold: -1.5,
      fdrAlpha: null,
      maxPreRegisteredHypotheses: 5,
      neighbourShareMin: null,
      pboMax: 0.25,
    },
    oosAndWalkForward: {
      forwardFolds: 0,
      inSampleFraction: 0.6,
      minProfitableFolds: 0,
      requireMatchedControl: true,
      requireRegimeSplit: true,
    },
    operational: {
      preferCashSettledIndex: true,
      zeroDteReadinessRequired: true,
    },
    researchScope: "defined-risk-options",
    sample: {
      lowPowerPilotThreshold: null,
      maxEventsPerYear: null,
      minBars: null,
      minControlSessions: 50,
      minRegimes: 2,
      minTradesOos: 50,
      minTradesTotal: 150,
    },
    version: GATE_PROFILE_VERSION,
  }),
  "intraday-momentum": GateProfileSchema.parse({
    bootstrapAndStress: {
      bootstrapMethod: "block",
      consecutiveMaxLossShockCount: null,
      defaultBlockLength: 5,
      drawdownP5Min: -0.2,
      probabilityOfProfitMin: 0.8,
    },
    costModel: {
      diagnosticStressMultiple: null,
      kind: "equity-bps",
      passStressMultiple: 2.0,
      requireExitWidening: false,
      requirePinAudit: false,
    },
    family: "intraday-momentum",
    label: "Intraday Momentum / Directional",
    metrics: {
      calmarMin: null,
      cvar95MinPctNlv: null,
      maxOosDrawdownMin: -0.15,
      maxSingleTradeLossPctNlv: 0.02,
      oosSharpeMin: 0.75,
      profitFactorMin: 1.2,
      requirePositiveExpectancyCi: false,
    },
    multipleTesting: {
      deflatedSharpeMin: 0.95,
      dsrMode: "gate",
      dsrSkewDiagnosticThreshold: null,
      fdrAlpha: 0.05,
      maxPreRegisteredHypotheses: null,
      neighbourShareMin: 0.75,
      pboMax: 0.2,
    },
    oosAndWalkForward: {
      forwardFolds: 3,
      inSampleFraction: 0.6,
      minProfitableFolds: 2,
      requireMatchedControl: false,
      requireRegimeSplit: false,
    },
    operational: {
      preferCashSettledIndex: false,
      zeroDteReadinessRequired: false,
    },
    researchScope: "underlying-signal-only",
    sample: {
      lowPowerPilotThreshold: null,
      maxEventsPerYear: null,
      minBars: 500,
      minControlSessions: null,
      minRegimes: 2,
      minTradesOos: 60,
      minTradesTotal: 200,
    },
    version: GATE_PROFILE_VERSION,
  }),
  "macro-regime": GateProfileSchema.parse({
    bootstrapAndStress: {
      bootstrapMethod: "block",
      consecutiveMaxLossShockCount: null,
      defaultBlockLength: 20,
      drawdownP5Min: -0.2,
      probabilityOfProfitMin: 0.8,
    },
    costModel: {
      diagnosticStressMultiple: null,
      kind: "equity-bps",
      passStressMultiple: 2.0,
      requireExitWidening: false,
      requirePinAudit: false,
    },
    family: "macro-regime",
    label: "Macro / Regime",
    metrics: {
      calmarMin: 0.5,
      cvar95MinPctNlv: null,
      maxOosDrawdownMin: -0.2,
      maxSingleTradeLossPctNlv: 0.02,
      oosSharpeMin: null,
      profitFactorMin: null,
      requirePositiveExpectancyCi: false,
    },
    multipleTesting: {
      deflatedSharpeMin: 0.9,
      dsrMode: "gate",
      dsrSkewDiagnosticThreshold: null,
      fdrAlpha: 0.05,
      maxPreRegisteredHypotheses: null,
      neighbourShareMin: 0.75,
      pboMax: null,
    },
    oosAndWalkForward: {
      forwardFolds: 3,
      inSampleFraction: 0.6,
      minProfitableFolds: 2,
      requireMatchedControl: false,
      requireRegimeSplit: true,
    },
    operational: {
      preferCashSettledIndex: false,
      zeroDteReadinessRequired: false,
    },
    researchScope: "underlying-signal-only",
    sample: {
      lowPowerPilotThreshold: null,
      maxEventsPerYear: null,
      minBars: 500,
      minControlSessions: null,
      minRegimes: 3,
      minTradesOos: 10,
      minTradesTotal: 30,
    },
    version: GATE_PROFILE_VERSION,
  }),
  "rare-event-options": GateProfileSchema.parse({
    bootstrapAndStress: {
      bootstrapMethod: "leave-one-out-shock",
      consecutiveMaxLossShockCount: 2,
      defaultBlockLength: 1,
      drawdownP5Min: null,
      probabilityOfProfitMin: 0.5,
    },
    costModel: {
      diagnosticStressMultiple: 2.0,
      kind: "option-combo-cents-per-leg",
      passStressMultiple: 1.5,
      requireExitWidening: true,
      requirePinAudit: true,
    },
    family: "rare-event-options",
    label: "Rare Event-Driven Options (Triple Witching / FOMC)",
    metrics: {
      calmarMin: null,
      cvar95MinPctNlv: -0.02,
      maxOosDrawdownMin: -0.15,
      maxSingleTradeLossPctNlv: 0.02,
      oosSharpeMin: null,
      profitFactorMin: null,
      requirePositiveExpectancyCi: true,
    },
    multipleTesting: {
      deflatedSharpeMin: null,
      dsrMode: "exempt",
      dsrSkewDiagnosticThreshold: null,
      fdrAlpha: null,
      maxPreRegisteredHypotheses: 3,
      neighbourShareMin: null,
      pboMax: null,
    },
    oosAndWalkForward: {
      forwardFolds: 0,
      inSampleFraction: 0.6,
      minProfitableFolds: 0,
      requireMatchedControl: true,
      requireRegimeSplit: false,
    },
    operational: {
      preferCashSettledIndex: true,
      zeroDteReadinessRequired: true,
    },
    researchScope: "defined-risk-options",
    sample: {
      lowPowerPilotThreshold: 40,
      maxEventsPerYear: 24,
      minBars: null,
      minControlSessions: 100,
      minRegimes: 1,
      minTradesOos: 8,
      minTradesTotal: 20,
    },
    version: GATE_PROFILE_VERSION,
  }),
  "swing-options": GateProfileSchema.parse({
    bootstrapAndStress: {
      bootstrapMethod: "block",
      consecutiveMaxLossShockCount: null,
      defaultBlockLength: 5,
      drawdownP5Min: -0.25,
      probabilityOfProfitMin: 0.8,
    },
    costModel: {
      diagnosticStressMultiple: 2.0,
      kind: "option-combo-cents-per-leg",
      passStressMultiple: 1.5,
      requireExitWidening: false,
      requirePinAudit: false,
    },
    family: "swing-options",
    label: "Swing & Multi-Day Options (21-75 DTE)",
    metrics: {
      calmarMin: null,
      cvar95MinPctNlv: null,
      maxOosDrawdownMin: -0.2,
      maxSingleTradeLossPctNlv: 0.02,
      oosSharpeMin: 0.5,
      profitFactorMin: null,
      requirePositiveExpectancyCi: false,
    },
    multipleTesting: {
      deflatedSharpeMin: 0.95,
      dsrMode: "gate",
      dsrSkewDiagnosticThreshold: null,
      fdrAlpha: 0.05,
      maxPreRegisteredHypotheses: null,
      neighbourShareMin: 0.75,
      pboMax: null,
    },
    oosAndWalkForward: {
      forwardFolds: 3,
      inSampleFraction: 0.6,
      minProfitableFolds: 2,
      requireMatchedControl: false,
      requireRegimeSplit: false,
    },
    operational: {
      preferCashSettledIndex: false,
      zeroDteReadinessRequired: false,
    },
    researchScope: "defined-risk-options",
    sample: {
      lowPowerPilotThreshold: null,
      maxEventsPerYear: null,
      minBars: 500,
      minControlSessions: null,
      minRegimes: 2,
      minTradesOos: 20,
      minTradesTotal: 60,
    },
    version: GATE_PROFILE_VERSION,
  }),
  "trend-following": GateProfileSchema.parse({
    bootstrapAndStress: {
      bootstrapMethod: "block",
      consecutiveMaxLossShockCount: null,
      defaultBlockLength: 5,
      drawdownP5Min: -0.25,
      probabilityOfProfitMin: 0.8,
    },
    costModel: {
      diagnosticStressMultiple: null,
      kind: "equity-bps",
      passStressMultiple: 2.0,
      requireExitWidening: false,
      requirePinAudit: false,
    },
    family: "trend-following",
    label: "Trend-Following (CTA / Breakout)",
    metrics: {
      calmarMin: 0.5,
      cvar95MinPctNlv: null,
      maxOosDrawdownMin: -0.25,
      maxSingleTradeLossPctNlv: 0.02,
      oosSharpeMin: null,
      profitFactorMin: 1.25,
      requirePositiveExpectancyCi: false,
    },
    multipleTesting: {
      deflatedSharpeMin: 0.95,
      dsrMode: "gate",
      dsrSkewDiagnosticThreshold: null,
      fdrAlpha: 0.05,
      maxPreRegisteredHypotheses: null,
      neighbourShareMin: null,
      pboMax: 0.25,
    },
    oosAndWalkForward: {
      forwardFolds: 3,
      inSampleFraction: 0.6,
      minProfitableFolds: 2,
      requireMatchedControl: false,
      requireRegimeSplit: true,
    },
    operational: {
      preferCashSettledIndex: false,
      zeroDteReadinessRequired: false,
    },
    researchScope: "underlying-signal-only",
    sample: {
      lowPowerPilotThreshold: null,
      maxEventsPerYear: null,
      minBars: 500,
      minControlSessions: null,
      minRegimes: 3,
      minTradesOos: 15,
      minTradesTotal: 50,
    },
    version: GATE_PROFILE_VERSION,
  }),
});
