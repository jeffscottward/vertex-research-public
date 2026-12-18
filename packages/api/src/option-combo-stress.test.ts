import { describe, expect, it } from "vitest";
import {
  type OptionComboCostModel,
  OptionComboCostModelSchema,
  type OptionComboTrade,
  OptionComboTradeSchema,
} from "./contracts/gate-profiles.ts";
import {
  comboSpreadCostDollars,
  evaluateComboSpreadStress,
  requireOptionTwinCostPass,
} from "./option-combo-stress.ts";

const SPX_IC_MODEL: OptionComboCostModel = OptionComboCostModelSchema.parse({
  commissionPerContract: 0.65,
  exchangeAndOccFeePerContract: 0.0253,
  exitWideningCentsPerLeg: 2,
  multiplier: 100,
  nbboHalfSpreadCentsPerLeg: 5,
  roundTripSides: 2,
});

const ENTRY_ONLY_MODEL: OptionComboCostModel = OptionComboCostModelSchema.parse(
  {
    commissionPerContract: 0.65,
    exchangeAndOccFeePerContract: 0.0253,
    exitWideningCentsPerLeg: 0,
    multiplier: 100,
    nbboHalfSpreadCentsPerLeg: 5,
    roundTripSides: 1,
  }
);

describe("option combo spread stress (cents/leg NBBO)", () => {
  it("computes exact 0x, 1x, 1.5x, and 2x spread and fee costs for 4-leg combos", () => {
    const gross = comboSpreadCostDollars({
      contracts: 1,
      legs: 4,
      model: SPX_IC_MODEL,
      spreadMultiplier: 0,
    });
    expect(gross).toEqual({
      feeDollars: 0,
      spreadDollars: 0,
      totalCostDollars: 0,
    });

    // Entry half = $0.05, exit half = $0.05 + $0.02 = $0.07 -> $0.12/leg * 4 legs * 100 = $48 spread
    // Fees = ($0.65 + $0.0253) * 4 legs * 2 sides = $5.4024
    const base1x = comboSpreadCostDollars({
      contracts: 1,
      legs: 4,
      model: SPX_IC_MODEL,
      spreadMultiplier: 1,
    });
    expect(base1x.spreadDollars).toBeCloseTo(48, 8);
    expect(base1x.feeDollars).toBeCloseTo(5.4024, 8);
    expect(base1x.totalCostDollars).toBeCloseTo(53.4024, 8);

    const stress15x = comboSpreadCostDollars({
      contracts: 1,
      legs: 4,
      model: SPX_IC_MODEL,
      spreadMultiplier: 1.5,
    });
    expect(stress15x.spreadDollars).toBeCloseTo(72, 8);
    expect(stress15x.feeDollars).toBeCloseTo(5.4024, 8);

    const stress2x = comboSpreadCostDollars({
      contracts: 1,
      legs: 4,
      model: SPX_IC_MODEL,
      spreadMultiplier: 2,
    });
    expect(stress2x.spreadDollars).toBeCloseTo(96, 8);
    expect(stress2x.feeDollars).toBeCloseTo(5.4024, 8);
  });

  it("handles 1-side entry-only cash-settled combos", () => {
    const oneSide = comboSpreadCostDollars({
      contracts: 2,
      legs: 2,
      model: ENTRY_ONLY_MODEL,
      spreadMultiplier: 1.5,
    });
    // 1.5 * $0.05 * 2 legs * 2 contracts * 100 = $30; fees = 0.6753 * 4 = $2.7012
    expect(oneSide.spreadDollars).toBeCloseTo(30, 8);
    expect(oneSide.feeDollars).toBeCloseTo(2.7012, 8);
  });

  it("passes at 1.5x and emits non-blocking diagnostic warning when 2x turns negative", () => {
    // 1.5x total cost = $77.4024; 2x total cost = $101.4024 -> gross $90 passes 1.5x, fails 2x
    const trades: OptionComboTrade[] = [
      OptionComboTradeSchema.parse({
        contracts: 1,
        grossPnlDollars: 90,
        legs: 4,
        maxRiskDollars: 1000,
      }),
      OptionComboTradeSchema.parse({
        contracts: 1,
        grossPnlDollars: 92,
        legs: 4,
        maxRiskDollars: 1000,
      }),
    ];
    const report = evaluateComboSpreadStress({
      accountNlvDollars: 100_000,
      defaultModel: SPX_IC_MODEL,
      requireExitWidening: true,
      trades,
    });
    expect(report.executionAuthority).toBe("none");
    expect(report.passed).toBe(true);
    expect(report.diagnosticSurvived).toBe(false);
    expect(report.warnings).toContain("diagnostic_2x_spread_stress_negative");
    expect(report.layer1Violations).toEqual([]);
    expect(report.tiers?.gross0x.meanNetPnlDollars).toBeCloseTo(91, 8);
    expect(report.tiers?.base1x.positiveExpectancy).toBe(true);
    expect(report.tiers?.passTier.positiveExpectancy).toBe(true);
    expect(report.tiers?.diagnosticTier?.positiveExpectancy).toBe(false);
  });

  it("passes cleanly with zero warnings when both 1.5x and 2x survive, and supports null diagnostic tier", () => {
    const trades: OptionComboTrade[] = [
      {
        contracts: 1,
        grossPnlDollars: 150,
        legs: 4,
        maxRiskDollars: 1000,
        model: SPX_IC_MODEL,
        nlvDollars: 100_000,
      },
    ];
    const withDiag = evaluateComboSpreadStress({ trades });
    expect(withDiag.passed).toBe(true);
    expect(withDiag.diagnosticSurvived).toBe(true);
    expect(withDiag.warnings).toEqual([]);

    const noDiag = evaluateComboSpreadStress({
      diagnosticStressMultiple: null,
      requireNlvCheck: false,
      trades: [
        {
          contracts: 1,
          grossPnlDollars: 150,
          legs: 4,
          maxRiskDollars: 1000,
          model: SPX_IC_MODEL,
        },
      ],
    });
    expect(noDiag.passed).toBe(true);
    expect(noDiag.diagnosticSurvived).toBeNull();
    expect(noDiag.tiers?.diagnosticTier).toBeNull();
  });

  it("fails when 1.5x turns negative, when trades are empty, or when exit widening is missing", () => {
    const empty = evaluateComboSpreadStress({
      defaultModel: SPX_IC_MODEL,
      trades: [],
    });
    expect(empty.passed).toBe(false);
    expect(empty.failureReasons).toEqual(["empty_trades"]);
    expect(empty.tiers).toBeNull();

    const thinCredit = evaluateComboSpreadStress({
      accountNlvDollars: 100_000,
      defaultModel: SPX_IC_MODEL,
      trades: [
        {
          contracts: 1,
          grossPnlDollars: 60,
          legs: 4,
          maxRiskDollars: 1000,
        },
      ],
    });
    expect(thinCredit.passed).toBe(false);
    expect(thinCredit.failureReasons).toContain("pass_spread_stress_negative");

    const noWidening = evaluateComboSpreadStress({
      accountNlvDollars: 100_000,
      defaultModel: ENTRY_ONLY_MODEL,
      requireExitWidening: true,
      trades: [
        {
          contracts: 1,
          grossPnlDollars: 150,
          legs: 4,
          maxRiskDollars: 1000,
        },
      ],
    });
    expect(noWidening.passed).toBe(false);
    expect(noWidening.failureReasons).toContain("exit_widening_required");
  });

  it("enforces Layer 1 <= 2% NLV cap (including entry costs and realized loss) and missing NLV fail-closed", () => {
    const missingNlv = evaluateComboSpreadStress({
      defaultModel: SPX_IC_MODEL,
      trades: [
        {
          contracts: 1,
          grossPnlDollars: 150,
          legs: 4,
          maxRiskDollars: 1000,
        },
      ],
    });
    expect(missingNlv.passed).toBe(false);
    expect(missingNlv.layer1Violations).toEqual(["missing_nlv"]);

    // NDX 100-wide example from audit report: $8,599 max risk on $100,000 NLV (> 2%)
    const oversized = evaluateComboSpreadStress({
      accountNlvDollars: 100_000,
      defaultModel: SPX_IC_MODEL,
      trades: [
        {
          contracts: 1,
          grossPnlDollars: 500,
          legs: 4,
          maxRiskDollars: 8599,
        },
      ],
    });
    expect(oversized.passed).toBe(false);
    expect(oversized.layer1Violations).toContain(
      "layer1_max_risk_exceeds_2pct_nlv"
    );

    // Realized loss exceeding 2% NLV even if declared maxRiskDollars was under 2%
    const realizedBreach = evaluateComboSpreadStress({
      accountNlvDollars: 100_000,
      defaultModel: SPX_IC_MODEL,
      trades: [
        {
          contracts: 1,
          grossPnlDollars: -2100,
          legs: 4,
          maxRiskDollars: 1500,
        },
      ],
    });
    expect(realizedBreach.passed).toBe(false);
    expect(realizedBreach.layer1Violations).toContain(
      "layer1_max_risk_exceeds_2pct_nlv"
    );
  });

  it("throws RangeError on invalid numeric fields, zero spread, zero fees, or missing cost model", () => {
    expect(() =>
      comboSpreadCostDollars({
        contracts: 1,
        legs: 0,
        model: SPX_IC_MODEL,
        spreadMultiplier: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      comboSpreadCostDollars({
        contracts: 1,
        legs: 4,
        model: SPX_IC_MODEL,
        spreadMultiplier: -0.5,
      })
    ).toThrow(RangeError);
    expect(() =>
      comboSpreadCostDollars({
        contracts: 1,
        legs: 4,
        model: { ...SPX_IC_MODEL, nbboHalfSpreadCentsPerLeg: 0 },
        spreadMultiplier: 0,
      })
    ).toThrow(RangeError);
    expect(() =>
      comboSpreadCostDollars({
        contracts: 1,
        legs: 4,
        model: {
          ...SPX_IC_MODEL,
          commissionPerContract: 0,
          exchangeAndOccFeePerContract: 0,
        },
        spreadMultiplier: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      comboSpreadCostDollars({
        contracts: 1,
        legs: 4,
        model: {
          ...SPX_IC_MODEL,
          roundTripSides: 3 as unknown as 1 | 2,
        },
        spreadMultiplier: 1,
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateComboSpreadStress({
        accountNlvDollars: 100_000,
        trades: [
          {
            contracts: 1,
            grossPnlDollars: Number.NaN,
            legs: 4,
            maxRiskDollars: 1000,
            model: SPX_IC_MODEL,
          },
        ],
      })
    ).toThrow(RangeError);
    expect(() =>
      evaluateComboSpreadStress({
        accountNlvDollars: 100_000,
        trades: [
          {
            contracts: 1,
            grossPnlDollars: 100,
            legs: 4,
            maxRiskDollars: 1000,
          },
        ],
      })
    ).toThrow(RangeError);
  });

  it("enforces Stage-2 Option-Twin NBBO cost gate, intraday spread cap, GATE_V2, and trade-through fills", () => {
    const verticalModel: OptionComboCostModel = {
      commissionPerContract: 0.65,
      exchangeAndOccFeePerContract: 0.0253,
      exitWideningCentsPerLeg: 0,
      multiplier: 100,
      nbboHalfSpreadCentsPerLeg: 2.0,
      roundTripSides: 2,
    };
    const trades = (gross: number): OptionComboTrade[] =>
      Array.from({ length: 10 }, () => ({
        contracts: 1,
        grossPnlDollars: gross,
        legs: 2,
        maxRiskDollars: 1000,
        model: verticalModel,
      }));

    // Intraday non-0DTE: passes when 1.5x NBBO positive, spread share <= 50%, trade-through verified
    const intradayPass = requireOptionTwinCostPass({
      comboStress: { accountNlvDollars: 100_000, trades: trades(100) },
      family: "intraday-non-0dte",
      tradeThroughLimitFillsVerified: true,
    });
    expect(intradayPass.passed).toBe(true);
    expect(intradayPass.family).toBe("intraday-non-0dte");
    expect(intradayPass.maxSpreadShareAllowed).toBe(0.5);
    expect(intradayPass.spreadDragShare).toBeLessThan(0.5);

    // Intraday non-0DTE fails when spread share > 50% of gross edge or trade-through missing
    const intradayFail = requireOptionTwinCostPass({
      comboStress: { accountNlvDollars: 100_000, trades: trades(25) },
      family: "intraday-momentum",
      grossUnderlyingEdgeDollars: 150,
      tradeThroughLimitFillsVerified: false,
    });
    expect(intradayFail.passed).toBe(false);
    expect(intradayFail.family).toBe("intraday-non-0dte");
    expect(intradayFail.failureReasons).toContain(
      "option_spread_exceeds_gross_edge_cap"
    );
    expect(intradayFail.failureReasons).toContain(
      "trade_through_limit_fill_required"
    );

    // Non-positive gross edge fails closed on intraday-non-0dte
    const nonPosGross = requireOptionTwinCostPass({
      comboStress: { accountNlvDollars: 100_000, trades: trades(100) },
      family: "intraday-non-0dte",
      grossUnderlyingEdgeDollars: 0,
      tradeThroughLimitFillsVerified: true,
    });
    expect(nonPosGross.passed).toBe(false);
    expect(nonPosGross.spreadDragShare).toBeNull();
    expect(nonPosGross.failureReasons).toContain("non_positive_gross_edge");

    // Non-positive gross edge on macro-regime (no maxShare) still fails 1.5x stress without non_positive_gross_edge
    const macroNeg = requireOptionTwinCostPass({
      comboStress: { accountNlvDollars: 100_000, trades: trades(-10) },
      family: "macro-regime",
    });
    expect(macroNeg.passed).toBe(false);
    expect(macroNeg.spreadDragShare).toBeNull();
    expect(macroNeg.failureReasons).not.toContain("non_positive_gross_edge");

    // Swing mean-reversion requires GATE_V2 liquidity pass
    const mrFail = requireOptionTwinCostPass({
      comboStress: { accountNlvDollars: 100_000, trades: trades(100) },
      family: "swing-mean-reversion",
      liquidityGateV2Passed: false,
    });
    expect(mrFail.passed).toBe(false);
    expect(mrFail.failureReasons).toContain("liquidity_gate_v2_required");

    const mrPass = requireOptionTwinCostPass({
      comboStress: { accountNlvDollars: 100_000, trades: trades(100) },
      family: "swing-mean-reversion",
      liquidityGateV2Passed: true,
    });
    expect(mrPass.passed).toBe(true);

    // Empty trades fail closed with null spreadDragShare, and option-native fallback uses passStressMultiple
    const emptyOpt = requireOptionTwinCostPass({
      comboStress: { accountNlvDollars: 100_000, trades: [] },
      family: "swing-options-short-medium",
    });
    expect(emptyOpt.passed).toBe(false);
    expect(emptyOpt.spreadDragShare).toBeNull();
    expect(emptyOpt.failureReasons).toContain("empty_trades");
  });
});
