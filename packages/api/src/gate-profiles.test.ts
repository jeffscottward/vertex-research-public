import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  GATE_PROFILE_VERSION,
  LAYER1_UNIVERSAL_SAFETY_RULES,
  type OptionComboCostModel,
  type OptionComboTrade,
  STRATEGY_FAMILY_GATE_PROFILES,
  STRATEGY_FAMILY_IDS,
} from "./contracts/gate-profiles.ts";
import {
  blockBootstrapDrawdown,
  blockBootstrapMeanCi,
  cvar95,
  evaluateStrategyFamilyGate,
  getGateProfile,
} from "./gate-profiles.ts";
import {
  comboSpreadCostDollars,
  evaluateComboSpreadStress,
} from "./option-combo-stress.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../../..");
const PY_MODULE = resolve(
  REPO_ROOT,
  "services/research/strategies/gate_profiles.py"
);

const ZERO_DTE_MODEL: OptionComboCostModel = {
  commissionPerContract: 0.65,
  exchangeAndOccFeePerContract: 0.0253,
  exitWideningCentsPerLeg: 2,
  multiplier: 100,
  nbboHalfSpreadCentsPerLeg: 5,
  roundTripSides: 2,
};

const makeComboTrades = (count: number, grossPnl: number): OptionComboTrade[] =>
  Array.from({ length: count }, () => ({
    contracts: 1,
    grossPnlDollars: grossPnl,
    legs: 4,
    maxRiskDollars: 1000,
    model: ZERO_DTE_MODEL,
  }));

const positiveReturns = (count: number): number[] =>
  Array.from({ length: count }, (_, index) =>
    index % 9 === 0 ? -0.008 : 0.006
  );

describe("Layer 1 immutability and Layer 2 strategy-family profiles", () => {
  it("deeply freezes Layer 1 safety rules and all 6 Layer 2 profiles", () => {
    expect(STRATEGY_FAMILY_IDS).toHaveLength(6);
    expect(Object.isFrozen(LAYER1_UNIVERSAL_SAFETY_RULES)).toBe(true);
    expect(
      Object.isFrozen(LAYER1_UNIVERSAL_SAFETY_RULES.shortOptionExclusions)
    ).toBe(true);
    expect(
      Object.isFrozen(LAYER1_UNIVERSAL_SAFETY_RULES.zeroDteLiveReadinessGates)
    ).toBe(true);

    for (const family of STRATEGY_FAMILY_IDS) {
      const profile = getGateProfile(family);
      expect(profile.version).toBe(GATE_PROFILE_VERSION);
      expect(Object.isFrozen(profile)).toBe(true);
      expect(Object.isFrozen(profile.metrics)).toBe(true);
      expect(Object.isFrozen(profile.multipleTesting)).toBe(true);
      expect(Object.isFrozen(profile.costModel)).toBe(true);
      expect(profile.metrics.maxSingleTradeLossPctNlv).toBe(0.02);
    }

    expect(() =>
      Object.defineProperty(LAYER1_UNIVERSAL_SAFETY_RULES, "maxLossPctNlv", {
        value: 0.1,
      })
    ).toThrow(TypeError);
    expect(() =>
      Object.defineProperty(
        STRATEGY_FAMILY_GATE_PROFILES["daily-0dte-options"].costModel,
        "passStressMultiple",
        { value: 0.5 }
      )
    ).toThrow(TypeError);
  });

  it("matches Python gate_profiles.py exactly for Layer 1, all 6 profiles, and golden numeric vectors", () => {
    const py = process.env["VERTEX_RESEARCH_PYTHON"] ?? "python3";
    const dump = spawnSync(py, ["-B", "-I", PY_MODULE, "--dump-json"], {
      encoding: "utf8",
    });
    expect(dump.status).toBe(0);
    const parsed = JSON.parse(dump.stdout) as {
      layer1: unknown;
      profiles: unknown;
    };
    expect(parsed.layer1).toEqual(LAYER1_UNIVERSAL_SAFETY_RULES);
    expect(parsed.profiles).toEqual(STRATEGY_FAMILY_GATE_PROFILES);

    // Golden numeric parity across TS and Python (same FNV-1a + mulberry32 PRNG)
    const sampleReturns = [
      0.005, -0.012, 0.007, 0.004, -0.018, 0.006, 0.005, 0.003, -0.005, 0.008,
      0.004, 0.006,
    ];
    const tsCvar = cvar95(sampleReturns);
    const tsMeanCi = blockBootstrapMeanCi(sampleReturns, 5, 200, "parity-seed");
    const tsDrawdown = blockBootstrapDrawdown(
      sampleReturns,
      5,
      200,
      "parity-seed"
    );
    const tsCost = comboSpreadCostDollars({
      contracts: 1,
      legs: 4,
      model: ZERO_DTE_MODEL,
      spreadMultiplier: 1.5,
    });
    const tsStress = evaluateComboSpreadStress({
      accountNlvDollars: 100_000,
      defaultModel: ZERO_DTE_MODEL,
      requireExitWidening: true,
      trades: makeComboTrades(4, 110),
    });

    const script = [
      "import importlib.util, json",
      `spec = importlib.util.spec_from_file_location("gp", ${JSON.stringify(PY_MODULE)})`,
      "mod = importlib.util.module_from_spec(spec)",
      "import sys; sys.modules['gp'] = mod",
      "spec.loader.exec_module(mod)",
      `rets = ${JSON.stringify(sampleReturns)}`,
      "m = mod.OptionComboCostModel(5.0, 2.0, 0.65, 0.0253, 100.0, 2)",
      "trades = [mod.OptionComboTrade(4, 110.0, 1000.0, 1, None, m) for _ in range(4)]",
      "c = mod.combo_spread_cost_dollars(4, 1, 1.5, m)",
      "s = mod.evaluate_combo_spread_stress(trades, default_model=m, account_nlv_dollars=100000.0, require_exit_widening=True)",
      "ci = mod.block_bootstrap_mean_ci(rets, 5, 200, 'parity-seed')",
      "dd = mod.block_bootstrap_drawdown(rets, 5, 200, 'parity-seed')",
      "print(json.dumps({",
      "  'cvar95': mod.cvar95(rets),",
      "  'ciLower': ci.ci_lower, 'ciUpper': ci.ci_upper, 'ciBlock': ci.effective_block_length,",
      "  'ddP5': dd.drawdown_p5, 'ddProb': dd.probability_of_profit, 'ddFinalP50': dd.final_p50,",
      "  'costTotal': c.total_cost_dollars,",
      "  'stressRomr': s.tiers.pass_tier.mean_net_romr,",
      "}))",
    ].join("\n");
    const parity = spawnSync(py, ["-B", "-I", "-c", script], {
      encoding: "utf8",
    });
    expect(parity.status).toBe(0);
    const pyOut = JSON.parse(parity.stdout) as {
      cvar95: number;
      ciLower: number;
      ciUpper: number;
      ciBlock: number;
      ddP5: number;
      ddProb: number;
      ddFinalP50: number;
      costTotal: number;
      stressRomr: number;
    };
    expect(tsCvar).toBeCloseTo(pyOut.cvar95, 12);
    expect(tsMeanCi?.effectiveBlockLength).toBe(pyOut.ciBlock);
    expect(tsMeanCi?.ciLower).toBeCloseTo(pyOut.ciLower, 12);
    expect(tsMeanCi?.ciUpper).toBeCloseTo(pyOut.ciUpper, 12);
    expect(tsDrawdown?.drawdownP5).toBeCloseTo(pyOut.ddP5, 12);
    expect(tsDrawdown?.probabilityOfProfit).toBeCloseTo(pyOut.ddProb, 12);
    expect(tsDrawdown?.finalP50).toBeCloseTo(pyOut.ddFinalP50, 12);
    expect(tsCost.totalCostDollars).toBeCloseTo(pyOut.costTotal, 12);
    expect(tsStress.tiers?.passTier.meanNetRomr).toBeCloseTo(
      pyOut.stressRomr,
      12
    );
  });
});

describe("cvar95 and block bootstrap helpers", () => {
  it("computes exact finite-sample cvar95 including small n and ties, and validates inputs", () => {
    expect(cvar95([])).toBeNull();
    // n=8 -> k = ceil(0.4) = 1 -> single worst observation
    expect(
      cvar95([0.01, -0.02, -0.02, 0.005, 0.004, 0.003, 0.002, 0.001])
    ).toBe(-0.02);
    // n=21 -> k = ceil(1.05) = 2 -> average of 2 worst observations
    const twentyOne = [-0.02, -0.01, ...Array.from({ length: 19 }, () => 0.01)];
    expect(cvar95(twentyOne)).toBeCloseTo(-0.015, 12);
    expect(() => cvar95([0.01, Number.NaN])).toThrow(RangeError);
  });

  it("clamps block length so block bootstrap never collapses to zero variance", () => {
    // n=10 with requested blockLength=20 (macro-regime) -> clamped to floor(10/3)=3
    const rets = [
      0.01, -0.005, 0.008, 0.004, -0.003, 0.009, 0.002, -0.004, 0.007, 0.005,
    ];
    const ci = blockBootstrapMeanCi(rets, 20, 200, "clamp-test");
    expect(ci?.effectiveBlockLength).toBe(3);
    expect(ci?.ciUpper).toBeGreaterThan(ci?.ciLower ?? 0);

    const dd = blockBootstrapDrawdown(rets, 20, 200, "clamp-test");
    expect(dd?.effectiveBlockLength).toBe(3);
    expect(dd?.drawdownP5).toBeLessThanOrEqual(0);
    expect(dd?.worstDrawdown).toBeLessThanOrEqual(dd?.drawdownP5 ?? 0);

    expect(blockBootstrapMeanCi([0.01, 0.02], 5)).toBeNull();
    expect(blockBootstrapDrawdown([0.01, 0.02], 5)).toBeNull();
    expect(() => blockBootstrapMeanCi(rets, 0)).toThrow(RangeError);
    expect(() => blockBootstrapDrawdown(rets, 5, 0)).toThrow(RangeError);
  });
});

describe("evaluateStrategyFamilyGate across all 6 families", () => {
  it("validates macro-regime (Calmar, 2/3 folds, DSR>=0.90, equity-bps)", () => {
    const pass = evaluateStrategyFamilyGate({
      barsCount: 600,
      bootstrapResamples: 200,
      calmar: 0.75,
      deflatedSharpeProbability: 0.91,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.6 },
      family: "macro-regime",
      fdrQValue: 0.02,
      neighbourPassShare: 0.8,
      oosMaxDrawdown: -0.14,
      oosReturns: positiveReturns(15),
      profitableFolds: 2,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "macro-1",
      tradesOos: 12,
      tradesTotal: 35,
      trialsTotal: 10,
    });
    expect(pass.researchValidationPassed).toBe(true);
    expect(pass.status).toBe("pass");
    expect(pass.executionAuthority).toBe("none");
    expect(pass.operationalReadiness.missingReadinessGates).toEqual([]);

    // Zero-drawdown positive CAGR passes Calmar even when calmar is null
    const zeroDd = evaluateStrategyFamilyGate({
      barsCount: 600,
      bootstrapResamples: 200,
      calmar: null,
      deflatedSharpeProbability: 0.92,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.6 },
      family: "macro-regime",
      fdrQValue: 0.01,
      layer1Audit: {
        definedRiskOnly: true,
        optionsOnly: true,
        worstTradeLossPctNlv: 0.015,
      },
      neighbourPassShare: 0.8,
      oosMaxDrawdown: 0,
      oosReturns: Array.from({ length: 12 }, () => 0.01),
      profitableFolds: 3,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "macro-zero-dd",
      tradesOos: 12,
      tradesTotal: 35,
      trialsTotal: 5,
      zeroDrawdownPositiveCagr: true,
    });
    expect(zeroDd.researchValidationPassed).toBe(true);
  });

  it("validates trend-following (PF>=1.25, PBO<=0.25, Calmar>=0.5, no neighbour gate)", () => {
    const pass = evaluateStrategyFamilyGate({
      barsCount: 800,
      bootstrapResamples: 200,
      calmar: 0.8,
      deflatedSharpeProbability: 0.96,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.7 },
      family: "trend-following",
      fdrQValue: 0.03,
      oosMaxDrawdown: -0.18,
      oosReturns: positiveReturns(20),
      pbo: 0.18,
      profitableFolds: 2,
      profitFactor: 1.45,
      regimesCovered: 3,
      regimeSplitValidated: true,
      seed: "trend-1",
      tradesOos: 18,
      tradesTotal: 60,
      trialsTotal: 15,
    });
    expect(pass.researchValidationPassed).toBe(true);
    expect(pass.checks.some((c) => c.id === "neighbours")).toBe(false);
  });

  it("validates swing-options (NBBO cents/leg 1.5x pass, refuses equity bps)", () => {
    const refusedEquity = evaluateStrategyFamilyGate({
      barsCount: 600,
      bootstrapResamples: 100,
      deflatedSharpeProbability: 0.96,
      equityCostStress: { costBps: 5, stressedOosSharpe: 0.9 },
      family: "swing-options",
      fdrQValue: 0.01,
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      neighbourPassShare: 0.85,
      oosMaxDrawdown: -0.12,
      oosReturns: positiveReturns(24),
      oosSharpe: 0.9,
      profitableFolds: 2,
      regimesCovered: 2,
      seed: "swing-refuse",
      tradesOos: 24,
      tradesTotal: 70,
      trialsTotal: 10,
    });
    expect(refusedEquity.researchValidationPassed).toBe(false);
    expect(
      refusedEquity.checks.find((c) => c.id === "costStress")?.detail
    ).toContain("Equity bps cost stress is refused");

    const pass = evaluateStrategyFamilyGate({
      barsCount: 600,
      bootstrapResamples: 200,
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(24, 140),
      },
      deflatedSharpeProbability: 0.97,
      family: "swing-options",
      fdrQValue: 0.02,
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      neighbourPassShare: 0.85,
      oosMaxDrawdown: -0.12,
      oosReturns: positiveReturns(24),
      oosSharpe: 0.85,
      profitableFolds: 2,
      regimesCovered: 2,
      seed: "swing-pass",
      tradesOos: 24,
      tradesTotal: 70,
      trialsTotal: 10,
    });
    expect(pass.researchValidationPassed).toBe(true);
    expect(pass.comboStressReport?.passed).toBe(true);
  });

  it("validates intraday-momentum (N>=200, SR>=0.75, PF>=1.2, PBO<=0.20)", () => {
    const pass = evaluateStrategyFamilyGate({
      barsCount: 1000,
      bootstrapResamples: 200,
      deflatedSharpeProbability: 0.97,
      equityCostStress: { costBps: 3, stressedOosSharpe: 0.8 },
      family: "intraday-momentum",
      fdrQValue: 0.01,
      neighbourPassShare: 0.8,
      oosMaxDrawdown: -0.09,
      oosReturns: positiveReturns(65),
      oosSharpe: 1.1,
      pbo: 0.12,
      profitableFolds: 2,
      profitFactor: 1.35,
      regimesCovered: 2,
      seed: "intraday-1",
      tradesOos: 65,
      tradesTotal: 220,
      trialsTotal: 25,
    });
    expect(pass.researchValidationPassed).toBe(true);
  });

  it("validates daily-0dte-options (skewed DSR diagnostic with hard M<=5/PBO/CVaR95/control floors, symmetric DSR gate, and Z01-Z08 operational separation)", () => {
    const skewedPass = evaluateStrategyFamilyGate({
      bootstrapResamples: 200,
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(55, 92), // passes 1.5x, warns at 2x
      },
      deflatedSharpeProbability: 0.4, // would fail naive DSR >= 0.95
      family: "daily-0dte-options",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.001,
        alphaCiUpper: 0.005,
        controlSessionCount: 55,
      },
      oosMaxDrawdown: -0.07,
      oosReturns: positiveReturns(55),
      oosReturnSkew: -2.2,
      pbo: 0.15,
      pinRiskAudited: true,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "0dte-skew",
      settlementType: "physical",
      tradesOos: 55,
      tradesTotal: 160,
      trialsTotal: 4,
    });
    expect(skewedPass.researchValidationPassed).toBe(true);
    expect(skewedPass.warnings).toContain(
      "dsr_diagnostic_due_to_negative_skew"
    );
    expect(skewedPass.warnings).toContain(
      "diagnostic_2x_spread_stress_negative"
    );
    expect(skewedPass.warnings).toContain("prefer_cash_settled_index");
    expect(skewedPass.operationalReadiness.liveDeploymentBlocked).toBe(true);
    expect(skewedPass.operationalReadiness.missingReadinessGates).toEqual([
      "Z01",
      "Z02",
      "Z03",
      "Z04",
      "Z05",
      "Z06",
      "Z07",
      "Z08",
    ]);

    // Non-skewed daily 0DTE (or missing skew) enforces DSR >= 0.95 strictly
    const symmetricFail = evaluateStrategyFamilyGate({
      bootstrapResamples: 100,
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(55, 140),
      },
      deflatedSharpeProbability: 0.7,
      family: "daily-0dte-options",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.001,
        alphaCiUpper: 0.005,
        controlSessionCount: 55,
      },
      oosMaxDrawdown: -0.07,
      oosReturns: positiveReturns(55),
      oosReturnSkew: -0.4,
      pbo: 0.15,
      pinRiskAudited: true,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "0dte-sym-fail",
      tradesOos: 55,
      tradesTotal: 160,
      trialsTotal: 4,
    });
    expect(symmetricFail.researchValidationPassed).toBe(false);
    expect(
      symmetricFail.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);

    // Null skew on daily 0DTE also enforces DSR strictly (and tests default bootstrapResamples + failing comboStress)
    const comboL1Fail = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      comboStress: {
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(4, 140),
      },
      deflatedSharpeProbability: 0.96,
      family: "swing-options",
      fdrQValue: 0.01,
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      neighbourPassShare: 0.8,
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(20),
      oosSharpe: 0.9,
      profitableFolds: 2,
      regimesCovered: 2,
      seed: "combo-l1-fail",
      tradesOos: 20,
      tradesTotal: 60,
      trialsTotal: 5,
    });
    expect(comboL1Fail.layer1Violations).toContain("missing_nlv");

    const nullSkewFail = evaluateStrategyFamilyGate({
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: [],
      },
      deflatedSharpeProbability: 0.7,
      family: "daily-0dte-options",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.001,
        alphaCiUpper: 0.005,
        controlSessionCount: 55,
      },
      oosMaxDrawdown: -0.07,
      oosReturns: positiveReturns(55),
      oosReturnSkew: null,
      pbo: 0.15,
      pinRiskAudited: true,
      regimesCovered: 2,
      regimeSplitValidated: true,
      seed: "0dte-null-skew",
      tradesOos: 55,
      tradesTotal: 160,
      trialsTotal: 4,
    });
    expect(
      nullSkewFail.checks.find((c) => c.id === "deflatedSharpe")?.detail
    ).toContain("skew missing");
    expect(nullSkewFail.checks.find((c) => c.id === "costStress")?.passed).toBe(
      false
    );
  });

  it("validates rare-event-options (DSR exempt, n=27 low-power pilot, M<=3, event cap<=24, LOO + 2-shock stress)", () => {
    const oosEventReturns = Array.from({ length: 12 }, (_, i) =>
      i === 4 ? 0.018 : 0.012
    );
    const pilotPass = evaluateStrategyFamilyGate({
      bootstrapResamples: 200,
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(12, 130),
      },
      deflatedSharpeProbability: 0.016, // triple-witching audit value: exempt!
      eventsPerYear: 4,
      family: "rare-event-options",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.002,
        alphaCiUpper: 0.009,
        controlSessionCount: 120,
      },
      oosMaxDrawdown: -0.04,
      oosReturns: oosEventReturns,
      pinRiskAudited: true,
      regimesCovered: 1,
      seed: "rare-tw",
      settlementType: "cash",
      tradesOos: 12,
      tradesTotal: 27, // 20 <= 27 < 40 -> pilot-only
      trialsTotal: 3,
    });
    expect(pilotPass.researchValidationPassed).toBe(true);
    expect(pilotPass.status).toBe("pilot-only");
    expect(pilotPass.pilotStatus).toBe("low-power-pilot");
    expect(pilotPass.warnings).toContain("low_power_pilot");
    expect(
      pilotPass.checks.find((c) => c.id === "deflatedSharpe")?.diagnostic
    ).toBe(true);
    expect(pilotPass.looShock?.looPassed).toBe(true);
    expect(pilotPass.looShock?.shockPassed).toBe(true);

    // Blocks family-shopping (eventsPerYear > 24) and sweep M > 3
    const shoppedFail = evaluateStrategyFamilyGate({
      bootstrapResamples: 100,
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(12, 130),
      },
      eventsPerYear: 250,
      family: "rare-event-options",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.002,
        alphaCiUpper: 0.009,
        controlSessionCount: 120,
      },
      oosMaxDrawdown: -0.04,
      oosReturns: oosEventReturns,
      pinRiskAudited: true,
      regimesCovered: 1,
      seed: "rare-shop",
      tradesOos: 12,
      tradesTotal: 45,
      trialsTotal: 70,
    });
    expect(shoppedFail.researchValidationPassed).toBe(false);
    expect(shoppedFail.status).toBe("fail");
    expect(
      shoppedFail.checks.find((c) => c.id === "eventFrequencyCap")?.passed
    ).toBe(false);
    expect(
      shoppedFail.checks.find((c) => c.id === "hypothesisBudget")?.passed
    ).toBe(false);
  });

  it("fails closed on Layer 1 violations, missing required fields, and invalid bounds", () => {
    const missingInputs = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      family: "daily-0dte-options",
      oosMaxDrawdown: -0.05,
      oosReturns: [],
      regimesCovered: 1,
      seed: "missing-0dte",
      tradesOos: 0,
      tradesTotal: 0,
      trialsTotal: 1,
    });
    expect(missingInputs.researchValidationPassed).toBe(false);
    expect(missingInputs.layer1Violations).toContain("missing_layer1_audit");
    expect(missingInputs.checks.find((c) => c.id === "cvar95")?.passed).toBe(
      false
    );
    expect(
      missingInputs.checks.find((c) => c.id === "expectancyCi")?.passed
    ).toBe(false);
    expect(
      missingInputs.checks.find((c) => c.id === "blockBootstrap")?.passed
    ).toBe(false);
    expect(missingInputs.checks.find((c) => c.id === "pinAudit")?.passed).toBe(
      false
    );
    expect(
      missingInputs.checks.find((c) => c.id === "matchedControl")?.passed
    ).toBe(false);
    expect(
      missingInputs.checks.find((c) => c.id === "regimeSplit")?.passed
    ).toBe(false);
    expect(missingInputs.checks.find((c) => c.id === "pbo")?.passed).toBe(
      false
    );

    const layer1Breach = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(10, 120),
      },
      family: "rare-event-options",
      layer1Audit: {
        definedRiskOnly: false,
        optionsOnly: false,
        usesExcludedShortUnderlying: true,
        worstTradeLossPctNlv: 0.05,
      },
      oosMaxDrawdown: -0.05,
      oosReturns: [0.001],
      regimesCovered: 1,
      seed: "breach",
      tradesOos: 1,
      tradesTotal: 1,
      trialsTotal: 1,
    });
    expect(layer1Breach.layer1Violations).toEqual([
      "layer1_options_only_violated",
      "layer1_defined_risk_violated",
      "layer1_short_option_exclusion_violated",
      "layer1_max_loss_exceeds_2pct_nlv",
    ]);
    expect(
      layer1Breach.checks.find((c) => c.id === "looShockStress")?.passed
    ).toBe(false);

    // Missing required bar/equity/metric fields fail closed
    const missingMacro = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      family: "macro-regime",
      layer1Audit: {
        definedRiskOnly: true,
        optionsOnly: true,
        worstTradeLossPctNlv: 0.05,
      },
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(5),
      regimesCovered: 3,
      seed: "missing-macro",
      tradesOos: 10,
      tradesTotal: 30,
      trialsTotal: 1,
    });
    expect(missingMacro.layer1Violations).toContain(
      "layer1_max_loss_exceeds_2pct_nlv"
    );
    expect(missingMacro.checks.find((c) => c.id === "costStress")?.passed).toBe(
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
      missingMacro.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);
    expect(missingMacro.checks.find((c) => c.id === "fdr")?.passed).toBe(false);
    expect(missingMacro.checks.find((c) => c.id === "neighbours")?.passed).toBe(
      false
    );

    // Missing Sharpe / PF / stressed Sharpe null fail closed
    const missingIntraday = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      equityCostStress: { costBps: 2, stressedOosSharpe: null },
      family: "intraday-momentum",
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(5),
      regimesCovered: 2,
      seed: "missing-intraday",
      tradesOos: 60,
      tradesTotal: 200,
      trialsTotal: 1,
    });
    expect(
      missingIntraday.checks.find((c) => c.id === "oosSharpe")?.passed
    ).toBe(false);
    expect(
      missingIntraday.checks.find((c) => c.id === "profitFactor")?.passed
    ).toBe(false);
    expect(
      missingIntraday.checks.find((c) => c.id === "costStress")?.passed
    ).toBe(false);

    // Rejects positive drawdown (wrong sign) and negative trade counts
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "macro-regime",
        oosMaxDrawdown: 0.1,
        oosReturns: positiveReturns(5),
        regimesCovered: 3,
        seed: "bad-dd",
        tradesOos: 10,
        tradesTotal: 30,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "macro-regime",
        oosMaxDrawdown: -0.05,
        oosReturns: positiveReturns(5),
        regimesCovered: 3,
        seed: "bad-trades",
        tradesOos: 10,
        tradesTotal: -1,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);

    // Rejects NaN and negative signed worstTradeLossPctNlv so Layer 1 2% NLV cap cannot be bypassed
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "daily-0dte-options",
        layer1Audit: {
          definedRiskOnly: true,
          optionsOnly: true,
          worstTradeLossPctNlv: -0.05,
        },
        oosMaxDrawdown: -0.05,
        oosReturns: positiveReturns(5),
        regimesCovered: 2,
        seed: "neg-loss",
        tradesOos: 5,
        tradesTotal: 10,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateStrategyFamilyGate({
        family: "daily-0dte-options",
        layer1Audit: {
          definedRiskOnly: true,
          optionsOnly: true,
          worstTradeLossPctNlv: Number.NaN,
        },
        oosMaxDrawdown: -0.05,
        oosReturns: positiveReturns(5),
        regimesCovered: 2,
        seed: "nan-loss",
        tradesOos: 5,
        tradesTotal: 10,
        trialsTotal: 1,
      })
    ).toThrow(RangeError);

    // Rejects out-of-domain probabilities (-Infinity, >1), non-finite ratios (+Infinity), and inverted matched-control CI
    const badMetrics = evaluateStrategyFamilyGate({
      barsCount: 600,
      bootstrapResamples: 50,
      calmar: Number.POSITIVE_INFINITY,
      deflatedSharpeProbability: 1.5,
      equityCostStress: {
        costBps: 5,
        stressedOosSharpe: Number.POSITIVE_INFINITY,
      },
      family: "intraday-momentum",
      fdrQValue: Number.NEGATIVE_INFINITY,
      neighbourPassShare: Number.POSITIVE_INFINITY,
      oosMaxDrawdown: -0.05,
      oosReturns: positiveReturns(20),
      oosSharpe: Number.POSITIVE_INFINITY,
      pbo: -0.1,
      profitableFolds: 2,
      profitFactor: Number.POSITIVE_INFINITY,
      regimesCovered: 2,
      seed: "bad-metrics",
      tradesOos: 60,
      tradesTotal: 200,
      trialsTotal: 5,
    });
    expect(badMetrics.checks.find((c) => c.id === "oosSharpe")?.passed).toBe(
      false
    );
    expect(badMetrics.checks.find((c) => c.id === "profitFactor")?.passed).toBe(
      false
    );
    expect(
      badMetrics.checks.find((c) => c.id === "deflatedSharpe")?.passed
    ).toBe(false);
    expect(badMetrics.checks.find((c) => c.id === "pbo")?.passed).toBe(false);
    expect(badMetrics.checks.find((c) => c.id === "fdr")?.passed).toBe(false);
    expect(badMetrics.checks.find((c) => c.id === "neighbours")?.passed).toBe(
      false
    );
    expect(badMetrics.checks.find((c) => c.id === "costStress")?.passed).toBe(
      false
    );

    const invertedCi = evaluateStrategyFamilyGate({
      bootstrapResamples: 50,
      comboStress: {
        accountNlvDollars: 100_000,
        defaultModel: ZERO_DTE_MODEL,
        trades: makeComboTrades(10, 130),
      },
      eventsPerYear: 4,
      family: "rare-event-options",
      layer1Audit: { definedRiskOnly: true, optionsOnly: true },
      matchedControl: {
        alphaCiLower: 0.05,
        alphaCiUpper: 0.01,
        controlSessionCount: 120,
      },
      oosMaxDrawdown: -0.04,
      oosReturns: positiveReturns(12),
      pinRiskAudited: true,
      regimesCovered: 1,
      seed: "inverted-ci",
      tradesOos: 12,
      tradesTotal: 27,
      trialsTotal: 2,
    });
    expect(
      invertedCi.checks.find((c) => c.id === "matchedControl")?.passed
    ).toBe(false);
  });
});
