import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  GATE_PROFILE_VERSION,
  LAYER1_UNIVERSAL_SAFETY_RULES,
  LEGACY_STRATEGY_FAMILY_ALIASES,
  type OptionComboCostModel,
  type OptionComboTrade,
  resolveStrategyFamily,
  STRATEGY_FAMILY_GATE_PROFILES,
  STRATEGY_FAMILY_IDS,
  StrategyFamilyInputSchema,
  StrategyFamilySchema,
} from "./contracts/gate-profiles.ts";
import {
  blockBootstrapDrawdown,
  blockBootstrapMeanCi,
  clusterEventReturnsByDate,
  cvar95,
  evaluateStrategyFamilyGate,
  getGateProfile,
} from "./gate-profiles.ts";
import {
  comboSpreadCostDollars,
  evaluateComboSpreadStress,
} from "./option-combo-stress.ts";

const ZERO_DTE_MODEL: OptionComboCostModel = {
  commissionPerContract: 0.65,
  exchangeAndOccFeePerContract: 0.0253,
  exitWideningCentsPerLeg: 1.5,
  multiplier: 100,
  nbboHalfSpreadCentsPerLeg: 2.5,
  roundTripSides: 2,
};

const SWING_MODEL: OptionComboCostModel = {
  commissionPerContract: 0.65,
  exchangeAndOccFeePerContract: 0.0253,
  exitWideningCentsPerLeg: 0,
  multiplier: 100,
  nbboHalfSpreadCentsPerLeg: 2.0,
  roundTripSides: 2,
};

const makeComboTrades = (
  count: number,
  grossPnlDollars: number,
  model: OptionComboCostModel = ZERO_DTE_MODEL,
  legs = 4
): OptionComboTrade[] =>
  Array.from({ length: count }, () => ({
    contracts: 1,
    grossPnlDollars,
    legs,
    maxRiskDollars: 1000,
    model,
  }));

const positiveReturns = (count: number, value = 0.008): number[] =>
  Array.from({ length: count }, (_, idx) => (idx % 7 === 0 ? -0.004 : value));

describe("vertex-gate-profiles-v2 contracts and immutability", () => {
  it("freezes Layer 1 safety rules and all 10 Layer 2 profiles recursively and resolves legacy aliases", () => {
    expect(GATE_PROFILE_VERSION).toBe("vertex-gate-profiles-v2");
    expect(STRATEGY_FAMILY_IDS).toHaveLength(10);
    expect(Object.isFrozen(LAYER1_UNIVERSAL_SAFETY_RULES)).toBe(true);
    expect(
      Object.isFrozen(LAYER1_UNIVERSAL_SAFETY_RULES.shortOptionExclusions)
    ).toBe(true);
    expect(Object.isFrozen(STRATEGY_FAMILY_GATE_PROFILES)).toBe(true);

    for (const family of STRATEGY_FAMILY_IDS) {
      const profile = getGateProfile(family);
      expect(profile.version).toBe(GATE_PROFILE_VERSION);
      expect(profile.metrics.maxSingleTradeLossPctNlv).toBe(0.02);
      expect(Object.isFrozen(profile)).toBe(true);
      expect(Object.isFrozen(profile.metrics)).toBe(true);
      expect(Object.isFrozen(profile.costModel)).toBe(true);
      expect(() => {
        (profile.metrics as { maxOosDrawdownMin: number }).maxOosDrawdownMin =
          -0.5;
      }).toThrow(TypeError);
    }

    // Legacy v1 alias resolution
    expect(LEGACY_STRATEGY_FAMILY_ALIASES["intraday-momentum"]).toBe(
      "intraday-non-0dte"
    );
    expect(LEGACY_STRATEGY_FAMILY_ALIASES["swing-options"]).toBe(
      "swing-options-short-medium"
    );
    expect(LEGACY_STRATEGY_FAMILY_ALIASES["rare-event-options"]).toBe(
      "rare-event-0dte-options"
    );
    expect(resolveStrategyFamily("intraday-momentum")).toBe(
      "intraday-non-0dte"
    );
    expect(resolveStrategyFamily("swing-options")).toBe(
      "swing-options-short-medium"
    );
    expect(resolveStrategyFamily("rare-event-options")).toBe(
      "rare-event-0dte-options"
    );
    expect(StrategyFamilyInputSchema.parse("swing-options")).toBe(
      "swing-options-short-medium"
    );
    expect(StrategyFamilyInputSchema.safeParse(123).success).toBe(false);
    expect(StrategyFamilySchema.safeParse("swing-options").success).toBe(false);
    expect(() => getGateProfile("nonexistent-family")).toThrow();

    // Non-0DTE events drop Z01-Z08 while 0DTE families keep Z01-Z08
    expect(
      getGateProfile("event-calendar-non-0dte").operational
        .zeroDteReadinessRequired
    ).toBe(false);
    expect(
      getGateProfile("daily-0dte-options").operational.zeroDteReadinessRequired
    ).toBe(true);
    expect(
      getGateProfile("rare-event-0dte-options").operational
        .zeroDteReadinessRequired
    ).toBe(true);
    // Swing options widened to 7-75 DTE; LEAPS >= 365 DTE
    expect(getGateProfile("swing-options-short-medium").dteBand).toEqual([
      7, 75,
    ]);
    expect(getGateProfile("leaps-options").dteBand).toEqual([365, 900]);
  });

  it("matches the Python stdlib mirror byte-for-byte via --dump-json", () => {
    const repoRoot = resolve(import.meta.dirname, "../../..");
    const pyScript = resolve(
      repoRoot,
      "services/research/strategies/gate_profiles.py"
    );
    const proc = spawnSync("python3", ["-B", "-I", pyScript, "--dump-json"], {
      encoding: "utf8",
    });
    expect(proc.status).toBe(0);
    const parsed = JSON.parse(proc.stdout) as {
      layer1: unknown;
      legacyAliases: unknown;
      profiles: Record<string, unknown>;
    };
    expect(parsed.layer1).toEqual(LAYER1_UNIVERSAL_SAFETY_RULES);
    expect(parsed.legacyAliases).toEqual(LEGACY_STRATEGY_FAMILY_ALIASES);
    expect(parsed.profiles).toEqual(STRATEGY_FAMILY_GATE_PROFILES);

    // Golden numeric parity on PRNG/bootstrap/combo/date-clustering
    const pyCheck = spawnSync(
      "python3",
      [
        "-B",
        "-I",
        "-c",
        [
          `import json, sys; sys.path.insert(0, ${JSON.stringify(resolve(repoRoot, "services/research"))})`,
          "from strategies.gate_profiles import *",
          "vals = [0.01, -0.02, 0.015, 0.005, -0.01, 0.012, 0.008, -0.005, 0.009]",
          "ci = block_bootstrap_mean_ci(vals, 3, 200, 'parity-seed')",
          "dd = block_bootstrap_drawdown(vals, 3, 200, 'parity-seed')",
          "cl = cluster_event_returns_by_date([",
          "  DateClusteredEventObservation('2026-03-20', 0.02, 0.005),",
          "  DateClusteredEventObservation('2026-03-20', 0.01, 0.003),",
          "  DateClusteredEventObservation('2026-04-17', 0.015, 0.002),",
          "  DateClusteredEventObservation('2026-05-15', 0.012, 0.001),",
          "], resamples=100, seed='cl-seed')",
          "m = OptionComboCostModel(2.5, 1.5, 0.65, 0.0253, 100.0, 2)",
          "c = combo_spread_cost_dollars(4, 2, 1.5, m)",
          "print(json.dumps({'cvar': cvar95(vals), 'ciLo': ci.ci_lower, 'ciHi': ci.ci_upper, 'ddP5': dd.drawdown_p5, 'clDates': cl.unique_event_dates, 'clCiLo': cl.alpha_ci.ci_lower, 'cost': c.total_cost_dollars}))",
        ].join("\n"),
      ],
      { encoding: "utf8" }
    );
    expect(pyCheck.status).toBe(0);
    const pyNum = JSON.parse(pyCheck.stdout) as {
      cvar: number;
      ciLo: number;
      ciHi: number;
      ddP5: number;
      clDates: number;
      clCiLo: number;
      cost: number;
    };
    const vals = [
      0.01, -0.02, 0.015, 0.005, -0.01, 0.012, 0.008, -0.005, 0.009,
    ];
    const tsCi = blockBootstrapMeanCi(vals, 3, 200, "parity-seed");
    const tsDd = blockBootstrapDrawdown(vals, 3, 200, "parity-seed");
    const tsCl = clusterEventReturnsByDate(
      [
        {
          controlReturnValue: 0.005,
          eventDate: "2026-03-20",
          returnValue: 0.02,
        },
        {
          controlReturnValue: 0.003,
          eventDate: "2026-03-20",
          returnValue: 0.01,
        },
        {
          controlReturnValue: 0.002,
          eventDate: "2026-04-17",
          returnValue: 0.015,
        },
        {
          controlReturnValue: 0.001,
          eventDate: "2026-05-15",
          returnValue: 0.012,
        },
      ],
      100,
      "cl-seed"
    );
    const tsCost = comboSpreadCostDollars({
      contracts: 2,
      legs: 4,
      model: ZERO_DTE_MODEL,
      spreadMultiplier: 1.5,
    });
    expect(cvar95(vals)).toBeCloseTo(pyNum.cvar, 12);
    expect(tsCi?.ciLower).toBeCloseTo(pyNum.ciLo, 12);
    expect(tsCi?.ciUpper).toBeCloseTo(pyNum.ciHi, 12);
    expect(tsDd?.drawdownP5).toBeCloseTo(pyNum.ddP5, 12);
    expect(tsCl.uniqueEventDates).toBe(pyNum.clDates);
    expect(tsCl.alphaCi?.ciLower).toBeCloseTo(pyNum.clCiLo, 12);
    expect(tsCost.totalCostDollars).toBeCloseTo(pyNum.cost, 12);
  });
});

describe("cvar95, block bootstrap, and date clustering primitives", () => {
  it("computes exact cvar95, block bootstrap, and date clustering with validation", () => {
    expect(cvar95([])).toBeNull();
    expect(cvar95([-0.02, -0.01, 0.01, 0.02])).toBeCloseTo(-0.02, 12);
    expect(() => cvar95([Number.NaN])).toThrow(RangeError);

    expect(blockBootstrapMeanCi([0.01, 0.02], 2, 100)).toBeNull();
    expect(blockBootstrapDrawdown([0.01, 0.02], 2, 100)).toBeNull();
    expect(() => blockBootstrapMeanCi([0.01, 0.02, 0.03], 0)).toThrow(
      RangeError
    );
    expect(() => blockBootstrapDrawdown([0.01, 0.02, 0.03], 1, 0)).toThrow(
      RangeError
    );
    const ci = blockBootstrapMeanCi([0.01, 0.02, 0.015, 0.012], 50);
    expect(ci?.effectiveBlockLength).toBe(1);
    const dd = blockBootstrapDrawdown([0.01, -0.02, 0.015, 0.012], 50);
    expect(dd?.effectiveBlockLength).toBe(1);

    // Date clustering: empty, unsorted, without control, with control, and invalid inputs
    const emptyCl = clusterEventReturnsByDate([]);
    expect(emptyCl.uniqueEventDates).toBe(0);
    expect(emptyCl.meanReturn).toBeNull();
    expect(emptyCl.alphaCi).toBeNull();

    const noCtrl = clusterEventReturnsByDate([
      { eventDate: "2026-05-15", returnValue: 0.01 },
      { eventDate: "2026-03-20", returnValue: 0.02 },
      { eventDate: "2026-03-20", returnValue: 0.04 },
    ]);
    expect(noCtrl.rawObservations).toBe(3);
    expect(noCtrl.uniqueEventDates).toBe(2);
    expect(noCtrl.eventDates).toEqual(["2026-03-20", "2026-05-15"]);
    expect(noCtrl.clusteredReturns).toEqual([0.03, 0.01]);
    expect(noCtrl.clusteredAlphaReturns).toBeNull();

    const withCtrl = clusterEventReturnsByDate(
      [
        {
          controlReturnValue: 0.001,
          eventDate: "2026-03-20",
          returnValue: 0.02,
        },
        {
          controlReturnValue: 0.001,
          eventDate: "2026-03-20",
          returnValue: 0.02,
        },
        {
          controlReturnValue: 0.001,
          eventDate: "2026-04-17",
          returnValue: 0.018,
        },
        {
          controlReturnValue: 0.001,
          eventDate: "2026-05-15",
          returnValue: 0.016,
        },
        {
          controlReturnValue: 0.001,
          eventDate: "2026-06-19",
          returnValue: 0.019,
        },
      ],
      100,
      "ctrl-cl"
    );
    expect(withCtrl.rawObservations).toBe(5);
    expect(withCtrl.uniqueEventDates).toBe(4);
    expect(withCtrl.alphaCi?.ciLower).toBeGreaterThan(0);

    expect(() =>
      clusterEventReturnsByDate([{ eventDate: "  ", returnValue: 0.01 }])
    ).toThrow(RangeError);
    expect(() =>
      clusterEventReturnsByDate([
        { eventDate: "2026-03-20", returnValue: Number.NaN },
      ])
    ).toThrow(RangeError);
    expect(() =>
      clusterEventReturnsByDate([
        {
          controlReturnValue: Number.POSITIVE_INFINITY,
          eventDate: "2026-03-20",
          returnValue: 0.01,
        },
      ])
    ).toThrow(RangeError);

    // Evaluate combo spread stress smoke check
    const stress = evaluateComboSpreadStress({
      accountNlvDollars: 100_000,
      trades: makeComboTrades(6, 150),
    });
    expect(stress.passed).toBe(true);
  });
});

describe("evaluateStrategyFamilyGate across all 10 v2 profiles", () => {
  it("validates macro-regime (pilot 8-19 episodes, full >=20, Stage-2 Option-Twin required, zero-DD Calmar)", () => {
    const pilot = evaluateStrategyFamilyGate({
      barsCount: 2500,
      binomialBaselinePValue: 0.02,
      bootstrapResamples: 100,
      calmar: null,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.6 },
      family: "macro-regime",
      oosMaxDrawdown: 0,
      oosReturns: positiveReturns(12, 0.015),
      optionTwin: {
        comboStress: {
          accountNlvDollars: 100_000,
          trades: makeComboTrades(10, 120, SWING_MODEL, 2),
        },
      },
      profitableFolds: 2,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "macro-pilot",
      tradesOos: 4,
      tradesTotal: 12,
      trialsTotal: 3,
      yearsCovered: 12,
      zeroDrawdownPositiveCagr: true,
    });
    expect(pilot.researchValidationPassed).toBe(true);
    expect(pilot.status).toBe("pilot-only");
    expect(pilot.pilotStatus).toBe("low-power-pilot");
    expect(pilot.warnings).toContain("low_power_pilot");

    // Full pass with >= 20 episodes, and fail closed without Stage-2 Option-Twin
    const missingTwin = evaluateStrategyFamilyGate({
      barsCount: 2500,
      binomialBaselinePValue: 0.02,
      bootstrapResamples: 100,
      calmar: 0.8,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.6 },
      family: "macro-regime",
      oosMaxDrawdown: -0.08,
      oosReturns: positiveReturns(22, 0.015),
      profitableFolds: 2,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "macro-no-twin",
      tradesOos: 8,
      tradesTotal: 22,
      trialsTotal: 3,
      yearsCovered: 12,
    });
    expect(missingTwin.researchValidationPassed).toBe(false);
    expect(
      missingTwin.checks.find((c) => c.id === "stage2OptionTwin")?.passed
    ).toBe(false);
  });

  it("validates trend-following, swing-mean-reversion, and intraday-non-0dte with Stage-2 Option-Twin", () => {
    const trend = evaluateStrategyFamilyGate({
      avgWinToLossRatio: 1.8,
      barsCount: 2600,
      bootstrapResamples: 100,
      calmar: 0.75,
      deflatedSharpeProbability: 0.97,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.5 },
      family: "trend-following",
      fdrQValue: 0.02,
      oosMaxDrawdown: -0.14,
      oosReturns: positiveReturns(25, 0.012),
      optionTwin: {
        comboStress: {
          accountNlvDollars: 100_000,
          trades: makeComboTrades(10, 120, SWING_MODEL, 2),
        },
      },
      pbo: 0.15,
      profitFactor: 1.45,
      profitableFolds: 2,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "trend-v2",
      tradesOos: 20,
      tradesTotal: 60,
      trialsTotal: 10,
      yearsCovered: 12,
    });
    expect(trend.status).toBe("pass");

    const mr = evaluateStrategyFamilyGate({
      barsCount: 1500,
      blockLengthOverride: 10,
      bootstrapResamples: 100,
      deflatedSharpeProbability: 0.96,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.7 },
      family: "swing-mean-reversion",
      fdrQValue: 0.01,
      neighbourPassShare: 0.85,
      oosMaxDrawdown: -0.09,
      oosReturns: positiveReturns(30, 0.01),
      oosSharpe: 0.85,
      optionTwin: {
        comboStress: {
          accountNlvDollars: 100_000,
          trades: makeComboTrades(10, 120, SWING_MODEL, 2),
        },
        liquidityGateV2Passed: true,
      },
      pbo: 0.12,
      profitFactor: 1.4,
      profitableFolds: 2,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "mr-v2",
      tradesOos: 30,
      tradesTotal: 90,
      trialsTotal: 10,
      yearsCovered: 6,
    });
    expect(mr.status).toBe("pass");

    const intraday = evaluateStrategyFamilyGate({
      barsCount: 1500,
      bootstrapResamples: 100,
      deflatedSharpeProbability: 0.96,
      equityCostStress: { costBps: 2, stressedOosSharpe: 0.8 },
      family: "intraday-non-0dte",
      fdrQValue: 0.01,
      intradayQuoteFreshnessVerified: true,
      neighbourPassShare: 0.8,
      oosMaxDrawdown: -0.08,
      oosReturns: positiveReturns(65, 0.006),
      oosSharpe: 1.05,
      optionTwin: {
        comboStress: {
          accountNlvDollars: 100_000,
          trades: makeComboTrades(10, 120, SWING_MODEL, 2),
        },
        tradeThroughLimitFillsVerified: true,
      },
      pbo: 0.1,
      profitFactor: 1.35,
      profitableFolds: 2,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "intraday-v2",
      tradesOos: 65,
      tradesTotal: 220,
      trialsTotal: 5,
      yearsCovered: 3,
    });
    expect(intraday.status).toBe("pass");

    // Failed Stage-2 Option-Twin propagates Layer 1 violations and warnings cleanly
    const failedTwin = evaluateStrategyFamilyGate({
      barsCount: 1500,
      bootstrapResamples: 50,
      equityCostStress: { costBps: 2, stressedOosSharpe: null },
      family: "intraday-non-0dte",
      oosMaxDrawdown: -0.08,
      oosReturns: positiveReturns(10, 0.006),
      optionTwin: {
        comboStress: {
          trades: [
            {
              contracts: 1,
              grossPnlDollars: 15,
              legs: 2,
              maxRiskDollars: 3000,
              model: SWING_MODEL,
              nlvDollars: 100_000,
            },
          ],
        },
        tradeThroughLimitFillsVerified: false,
      },
      regimesCovered: 1,
      seed: "intraday-fail-twin",
      tradesOos: 10,
      tradesTotal: 50,
      trialsTotal: 5,
    });
    expect(failedTwin.status).toBe("fail");
    expect(failedTwin.layer1Violations).toContain(
      "layer1_max_risk_exceeds_2pct_nlv"
    );
    expect(
      failedTwin.checks.find((c) => c.id === "intradayQuoteFreshness")?.passed
    ).toBe(false);

    // Stage-2 Option-Twin: empty trades + diagnostic 2x negative warning propagation
    const emptyTwin = evaluateStrategyFamilyGate({
      barsCount: 1500,
      bootstrapResamples: 20,
      equityCostStress: { costBps: 2, stressedOosSharpe: 0.8 },
      family: "macro-regime",
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(10, 0.01),
      optionTwin: {
        comboStress: { accountNlvDollars: 100_000, trades: [] },
      },
      regimesCovered: 3,
      seed: "empty-twin",
      tradesOos: 5,
      tradesTotal: 10,
      trialsTotal: 2,
      yearsCovered: 12,
    });
    expect(emptyTwin.status).toBe("fail");

    const warnTwin = evaluateStrategyFamilyGate({
      barsCount: 1500,
      bootstrapResamples: 20,
      equityCostStress: { costBps: 2, stressedOosSharpe: 0.8 },
      family: "macro-regime",
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(10, 0.01),
      optionTwin: {
        comboStress: {
          accountNlvDollars: 100_000,
          trades: makeComboTrades(6, 17, SWING_MODEL, 2),
        },
      },
      regimesCovered: 3,
      seed: "warn-twin",
      tradesOos: 5,
      tradesTotal: 10,
      trialsTotal: 2,
      yearsCovered: 12,
    });
    expect(warnTwin.warnings).toContain("diagnostic_2x_spread_stress_negative");
  });

  it("validates swing-options-short-medium, leaps-options, bearish-hedge-sleeve, event-calendar-non-0dte, and both 0DTE families", () => {
    // 5. swing-options-short-medium (7-75 DTE)
    const swingOpt = evaluateStrategyFamilyGate({
      barsCount: 1500,
      bootstrapResamples: 100,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(10, 120, SWING_MODEL, 2),
      },
      deflatedSharpeProbability: 0.96,
      family: "swing-options-short-medium",
      fdrQValue: 0.02,
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      neighbourPassShare: 0.8,
      oosMaxDrawdown: -0.1,
      oosReturns: positiveReturns(24, 0.01),
      oosSharpe: 0.85,
      profitableFolds: 2,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "swing-opt",
      tradesOos: 24,
      tradesTotal: 70,
      trialsTotal: 4,
      yearsCovered: 6,
    });
    expect(swingOpt.status).toBe("pass");

    // 6. leaps-options (>= 365 DTE): 6% premium cap separated from 2% max loss
    const leapsPass = evaluateStrategyFamilyGate({
      annualRollFrictionIncluded: true,
      bootstrapResamples: 100,
      calmar: 0.7,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(8, 180, SWING_MODEL, 2),
      },
      family: "leaps-options",
      layer1Audit: {
        definedRiskOnly: true,
        leapsPremiumPctNlv: 0.055,
        optionsOnly: true,
        worstTradeLossPctNlv: 0.018,
      },
      netAlphaOverUnderlying: 0.03,
      oosMaxDrawdown: -0.18,
      oosReturns: positiveReturns(16, 0.04),
      parameterPlateauPassed: true,
      profitableFolds: 2,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "leaps-pass",
      tradesOos: 6,
      tradesTotal: 16,
      trialsTotal: 3,
      yearsCovered: 12,
    });
    expect(leapsPass.status).toBe("pass");

    const leapsOverPrem = evaluateStrategyFamilyGate({
      annualRollFrictionIncluded: false,
      bootstrapResamples: 50,
      calmar: 0.7,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(6, 180, SWING_MODEL, 2),
      },
      family: "leaps-options",
      layer1Audit: {
        definedRiskOnly: true,
        leapsPremiumPctNlv: 0.08,
        optionsOnly: true,
      },
      oosMaxDrawdown: -0.18,
      oosReturns: positiveReturns(8, 0.04),
      profitableFolds: 2,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "leaps-over",
      tradesOos: 4,
      tradesTotal: 8,
      trialsTotal: 3,
      yearsCovered: 12,
    });
    expect(leapsOverPrem.status).toBe("fail");
    expect(leapsOverPrem.layer1Violations).toContain(
      "layer1_leaps_premium_exceeds_6pct_nlv"
    );

    // 7. bearish-hedge-sleeve (portfolio-marginal, drops bull Sharpe)
    const bearPass = evaluateStrategyFamilyGate({
      bearishHedge: {
        alwaysOnPutBaselineSharpeDelta: 0.58,
        annualBullCarryDragPctNlv: 0.012,
        antiChaseBounceVerified: true,
        portfolioCalmarLiftRel: 0.14,
        portfolioMaxDdReductionRel: 0.18,
        positiveBearRegimes: 3,
        totalBearRegimes: 3,
        vixSpikeStressPassed: true,
      },
      bootstrapResamples: 100,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(10, 140, ZERO_DTE_MODEL, 2),
      },
      family: "bearish-hedge-sleeve",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      oosMaxDrawdown: -0.12,
      oosReturns: positiveReturns(15, 0.012),
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "bear-pass",
      tradesOos: 15,
      tradesTotal: 35,
      trialsTotal: 6,
      yearsCovered: 20,
    });
    expect(bearPass.status).toBe("pass");
    expect(bearPass.operationalReadiness.zeroDteReadinessRequired).toBe(false);

    const bearMissing = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(4, 140, ZERO_DTE_MODEL, 2),
      },
      family: "bearish-hedge-sleeve",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      oosMaxDrawdown: -0.12,
      oosReturns: positiveReturns(10, 0.012),
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "bear-missing",
      tradesOos: 10,
      tradesTotal: 30,
      trialsTotal: 4,
      yearsCovered: 15,
    });
    expect(bearMissing.status).toBe("fail");
    expect(
      bearMissing.checks.find((c) => c.id === "bearishPortfolioMarginal")
        ?.passed
    ).toBe(false);

    // 8. event-calendar-non-0dte (date-clustered N_events, drops Z01-Z08, blocks earnings-week short)
    const eventObs = Array.from({ length: 24 }, (_, idx) => {
      const month = String((idx % 12) + 1).padStart(2, "0");
      const year = 2024 + Math.floor(idx / 12);
      const day = `${year}-${month}-15`;
      return [
        { controlReturnValue: 0.001, eventDate: day, returnValue: 0.012 },
        { controlReturnValue: 0.001, eventDate: day, returnValue: 0.014 },
      ];
    }).flat();
    const eventPilot = evaluateStrategyFamilyGate({
      bootstrapResamples: 100,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(10, 120, SWING_MODEL, 2),
      },
      eventObservations: eventObs,
      eventWideningVerified: true,
      family: "event-calendar-non-0dte",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.005,
        alphaCiUpper: 0.015,
        controlSessionCount: 120,
      },
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(10, 0.012),
      placeboDateTestPassed: true,
      regimesCovered: 1,
      seed: "event-cal-pilot",
      tradesOos: 10,
      tradesTotal: 48,
      trialsTotal: 3,
    });
    expect(eventPilot.status).toBe("pilot-only");
    expect(eventPilot.clusteredEvents?.rawObservations).toBe(48);
    expect(eventPilot.clusteredEvents?.uniqueEventDates).toBe(24);
    expect(eventPilot.operationalReadiness.zeroDteReadinessRequired).toBe(
      false
    );
    expect(eventPilot.operationalReadiness.missingReadinessGates).toEqual([]);

    // Earnings-week short option violation fails Layer 1 on event-calendar-non-0dte
    const earningsShort = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(6, 120, SWING_MODEL, 2),
      },
      eventWideningVerified: false,
      family: "event-calendar-non-0dte",
      layer1Audit: {
        definedRiskOnly: true,
        earningsWeekShortOptionUsed: true,
        optionsOnly: true,
      },
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(10, 0.012),
      placeboDateTestPassed: false,
      regimesCovered: 1,
      seed: "earnings-short",
      tradesOos: 10,
      tradesTotal: 25,
      trialsTotal: 3,
    });
    expect(earningsShort.status).toBe("fail");
    expect(earningsShort.layer1Violations).toContain(
      "layer1_earnings_week_short_option_violated"
    );

    // 9a. daily-0dte-options (skew < -1.5 diagnostic DSR, Z01-Z08 required)
    const daily0dte = evaluateStrategyFamilyGate({
      bootstrapResamples: 100,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(10, 140, ZERO_DTE_MODEL, 4),
      },
      deflatedSharpeProbability: 0.4,
      family: "daily-0dte-options",
      intradayQuoteFreshnessVerified: true,
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.002,
        alphaCiUpper: 0.01,
        controlSessionCount: 60,
      },
      oosMaxDrawdown: -0.06,
      oosReturns: positiveReturns(55, 0.008),
      oosReturnSkew: -2.1,
      pbo: 0.15,
      pinRiskAudited: true,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "daily-0dte",
      settlementType: "physical",
      tradesOos: 55,
      tradesTotal: 160,
      trialsTotal: 4,
    });
    expect(daily0dte.status).toBe("pass");
    expect(daily0dte.warnings).toContain("dsr_diagnostic_due_to_negative_skew");
    expect(daily0dte.warnings).toContain("prefer_cash_settled_index");
    expect(daily0dte.operationalReadiness.zeroDteReadinessRequired).toBe(true);
    expect(daily0dte.operationalReadiness.missingReadinessGates).toHaveLength(
      8
    );

    // daily-0dte with non-skewed returns gates DSR strictly
    const daily0dteUnskewed = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(6, 140, ZERO_DTE_MODEL, 4),
      },
      deflatedSharpeProbability: 0.4,
      family: "daily-0dte-options",
      intradayQuoteFreshnessVerified: true,
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.002,
        alphaCiUpper: 0.01,
        controlSessionCount: 60,
      },
      oosMaxDrawdown: -0.06,
      oosReturns: positiveReturns(55, 0.008),
      oosReturnSkew: -0.5,
      pbo: 0.15,
      pinRiskAudited: true,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "daily-0dte-unskewed",
      tradesOos: 55,
      tradesTotal: 160,
      trialsTotal: 4,
    });
    expect(daily0dteUnskewed.status).toBe("fail");
    expect(
      daily0dteUnskewed.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);

    // 9b. rare-event-0dte-options (via legacy alias "rare-event-options")
    const rare0dte = evaluateStrategyFamilyGate({
      bootstrapResamples: 100,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(10, 140, ZERO_DTE_MODEL, 4),
      },
      eventsPerYear: 4,
      family: "rare-event-options",
      intradayQuoteFreshnessVerified: true,
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.004,
        alphaCiUpper: 0.015,
        controlSessionCount: 120,
      },
      oosMaxDrawdown: -0.04,
      oosReturns: positiveReturns(12, 0.012),
      pinRiskAudited: true,
      regimesCovered: 1,
      seed: "rare-0dte",
      tradesOos: 12,
      tradesTotal: 27,
      trialsTotal: 2,
    });
    expect(rare0dte.family).toBe("rare-event-0dte-options");
    expect(rare0dte.status).toBe("pilot-only");
    expect(rare0dte.operationalReadiness.zeroDteReadinessRequired).toBe(true);
  });

  it("enforces input validation, Layer 1 missing/violated audits, equity refusal on option families, and missing metrics", () => {
    // Validation throws
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "macro-regime",
        oosMaxDrawdown: 0.1,
        oosReturns: [],
        regimesCovered: 1,
        seed: "bad-dd",
        tradesOos: 1,
        tradesTotal: 1,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "macro-regime",
        layer1Audit: {
          definedRiskOnly: true,
          optionsOnly: true,
          worstTradeLossPctNlv: -0.01,
        },
        oosMaxDrawdown: -0.05,
        oosReturns: [],
        regimesCovered: 1,
        seed: "bad-loss",
        tradesOos: 1,
        tradesTotal: 1,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "leaps-options",
        layer1Audit: {
          definedRiskOnly: true,
          leapsPremiumPctNlv: -0.01,
          optionsOnly: true,
        },
        oosMaxDrawdown: -0.05,
        oosReturns: [],
        regimesCovered: 1,
        seed: "bad-leaps-prem",
        tradesOos: 1,
        tradesTotal: 1,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateStrategyFamilyGate({
        blockLengthOverride: 0,
        family: "macro-regime",
        oosMaxDrawdown: -0.05,
        oosReturns: [],
        regimesCovered: 1,
        seed: "bad-block",
        tradesOos: 1,
        tradesTotal: 1,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "macro-regime",
        oosMaxDrawdown: -0.05,
        oosReturns: [],
        regimesCovered: 1,
        seed: "bad-trades",
        tradesOos: -1,
        tradesTotal: 1,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);

    // Missing equityCostStress, missing metrics, missing years/bars/folds
    const missingMacro = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      family: "macro-regime",
      oosMaxDrawdown: -0.05,
      oosReturns: [],
      regimesCovered: 1,
      seed: "missing-macro",
      tradesOos: 1,
      tradesTotal: 1,
      trialsTotal: 1,
    });
    expect(missingMacro.status).toBe("fail");
    expect(missingMacro.checks.find((c) => c.id === "costStress")?.passed).toBe(
      false
    );
    expect(missingMacro.checks.find((c) => c.id === "minYears")?.passed).toBe(
      false
    );
    expect(missingMacro.checks.find((c) => c.id === "minBars")?.passed).toBe(
      false
    );
    expect(
      missingMacro.checks.find((c) => c.id === "forwardFolds")?.passed
    ).toBe(false);
    expect(missingMacro.checks.find((c) => c.id === "calmar")?.passed).toBe(
      false
    );
    expect(
      missingMacro.checks.find((c) => c.id === "binomialBaseline")?.passed
    ).toBe(false);
    expect(
      missingMacro.checks.find((c) => c.id === "blockBootstrap")?.passed
    ).toBe(false);

    // Equity cost refused on option family + Layer 1 violations + missing combo
    const badOpt = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      equityCostStress: { costBps: 2, stressedOosSharpe: 1.0 },
      family: "rare-event-0dte-options",
      layer1Audit: {
        definedRiskOnly: false,
        optionsOnly: false,
        usesExcludedShortUnderlying: true,
        worstTradeLossPctNlv: 0.05,
      },
      oosMaxDrawdown: -0.05,
      oosReturns: [0.01],
      regimesCovered: 1,
      seed: "bad-opt",
      tradesOos: 1,
      tradesTotal: 1,
      trialsTotal: 1,
    });
    expect(badOpt.status).toBe("fail");
    expect(badOpt.layer1Violations).toEqual(
      expect.arrayContaining([
        "layer1_options_only_violated",
        "layer1_defined_risk_violated",
        "layer1_short_option_exclusion_violated",
        "layer1_max_loss_exceeds_2pct_nlv",
      ])
    );
    expect(badOpt.checks.find((c) => c.id === "costStress")?.detail).toContain(
      "refused"
    );
    expect(
      badOpt.checks.find((c) => c.id === "eventFrequencyCap")?.passed
    ).toBe(false);
    expect(badOpt.checks.find((c) => c.id === "pinAudit")?.passed).toBe(false);
    expect(badOpt.checks.find((c) => c.id === "looShockStress")?.passed).toBe(
      false
    );
    expect(badOpt.checks.find((c) => c.id === "expectancyCi")?.passed).toBe(
      false
    );

    // Missing layer1Audit on leaps-options triggers both missing_layer1_audit and missing_leaps_premium_cap_audit
    const missingLeaps = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: [],
      },
      family: "leaps-options",
      oosMaxDrawdown: -0.05,
      oosReturns: [],
      regimesCovered: 1,
      seed: "missing-leaps",
      tradesOos: 1,
      tradesTotal: 1,
      trialsTotal: 1,
    });
    expect(missingLeaps.layer1Violations).toContain("missing_layer1_audit");
    expect(missingLeaps.layer1Violations).toContain(
      "missing_leaps_premium_cap_audit"
    );
    expect(
      missingLeaps.checks.find((c) => c.id === "netAlphaOverUnderlying")?.passed
    ).toBe(false);

    // Missing trend-following & intraday metrics + diagnostic 2x negative warning on combo
    const missingTrend = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      family: "trend-following",
      oosMaxDrawdown: -0.05,
      oosReturns: [0.01, 0.02, 0.01],
      regimesCovered: 1,
      seed: "missing-trend",
      tradesOos: 1,
      tradesTotal: 1,
      trialsTotal: 1,
    });
    expect(
      missingTrend.checks.find((c) => c.id === "avgWinToLoss")?.passed
    ).toBe(false);
    expect(
      missingTrend.checks.find((c) => c.id === "profitFactor")?.passed
    ).toBe(false);
    expect(
      missingTrend.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);
    expect(missingTrend.checks.find((c) => c.id === "pbo")?.passed).toBe(false);
    expect(missingTrend.checks.find((c) => c.id === "fdr")?.passed).toBe(false);

    const missingMr = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      family: "swing-mean-reversion",
      oosMaxDrawdown: -0.05,
      oosReturns: [],
      regimesCovered: 1,
      seed: "missing-mr",
      tradesOos: 1,
      tradesTotal: 1,
      trialsTotal: 1,
    });
    expect(missingMr.checks.find((c) => c.id === "oosSharpe")?.passed).toBe(
      false
    );
    expect(missingMr.checks.find((c) => c.id === "cvar95")?.passed).toBe(false);
    expect(missingMr.checks.find((c) => c.id === "neighbours")?.passed).toBe(
      false
    );

    // Bearish hedge with all failures exercised + combo 2x negative diagnostic warning
    const bearFail = evaluateStrategyFamilyGate({
      bearishHedge: {
        alwaysOnPutBaselineSharpeDelta: 0.1,
        annualBullCarryDragPctNlv: 0.04,
        antiChaseBounceVerified: false,
        portfolioCalmarLiftRel: 0.02,
        portfolioMaxDdReductionRel: 0.05,
        positiveBearRegimes: 1,
        totalBearRegimes: 3,
        vixSpikeStressPassed: false,
      },
      bootstrapResamples: 20,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(6, 23, ZERO_DTE_MODEL, 2),
      },
      family: "bearish-hedge-sleeve",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(10, 0.01),
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "bear-fail",
      tradesOos: 10,
      tradesTotal: 30,
      trialsTotal: 4,
      yearsCovered: 15,
    });
    expect(bearFail.status).toBe("fail");
    expect(bearFail.warnings).toContain("diagnostic_2x_spread_stress_negative");
    expect(
      bearFail.checks.find((c) => c.id === "costStress")?.detail
    ).toContain("negative warning");

    // Combo trade violating Layer 1 <= 2% NLV propagates into report.layer1Violations
    const comboL1Fail = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      comboStress: {
        trades: [
          {
            contracts: 1,
            grossPnlDollars: 100,
            legs: 2,
            maxRiskDollars: 3000,
            model: SWING_MODEL,
            nlvDollars: 100_000,
          },
        ],
      },
      family: "swing-options-short-medium",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(5, 0.01),
      regimesCovered: 2,
      seed: "combo-l1-fail",
      tradesOos: 5,
      tradesTotal: 60,
      trialsTotal: 2,
      yearsCovered: 6,
    });
    expect(comboL1Fail.layer1Violations).toContain(
      "layer1_max_risk_exceeds_2pct_nlv"
    );

    // Daily 0DTE missing DSR & skew null + missing combo
    const missing0dte = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      family: "daily-0dte-options",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(5, 0.01),
      regimesCovered: 1,
      seed: "missing-0dte",
      tradesOos: 5,
      tradesTotal: 5,
      trialsTotal: 2,
    });
    expect(
      missing0dte.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);
    expect(missing0dte.checks.find((c) => c.id === "costStress")?.passed).toBe(
      false
    );

    // Event calendar with empty eventObservations falls back to oosReturns, and missing matchedControl
    const emptyEvents = evaluateStrategyFamilyGate({
      bootstrapResamples: 20,
      comboStress: {
        accountNlvDollars: 100_000,
        trades: makeComboTrades(4, 100, SWING_MODEL, 2),
      },
      eventObservations: [],
      family: "event-calendar-non-0dte",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: Number.NaN,
        alphaCiUpper: Number.NaN,
        controlSessionCount: 120,
      },
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(6, 0.01),
      regimesCovered: 1,
      seed: "empty-events",
      tradesOos: 6,
      tradesTotal: 20,
      trialsTotal: 2,
    });
    expect(emptyEvents.status).toBe("fail");
    expect(
      emptyEvents.checks.find((c) => c.id === "matchedControl")?.passed
    ).toBe(false);
  });
});
