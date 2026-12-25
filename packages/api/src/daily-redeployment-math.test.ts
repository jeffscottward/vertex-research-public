import { describe, expect, it } from "vitest";

import { GOLIVE_EXIT_RULE } from "./contracts/golive-drafts.ts";
import {
  computeOptionPayoffProfile,
  evaluateRedeploymentGates,
  type GateEvaluationPositionInput,
  type OptionPayoffLegInput,
  summarizeRedeploymentGates,
  validateOptionStructureLegs,
} from "./daily-redeployment-math.ts";

const EXPIRY = "2027-02-19";

const callDebitLegs: readonly OptionPayoffLegInput[] = [
  {
    delta: 0.52,
    expiry: EXPIRY,
    gamma: 0.02,
    iv: 0.22,
    optionType: "call",
    premium: 14,
    side: "long",
    strike: 700,
    theta: -0.14,
    vega: 0.42,
  },
  {
    delta: 0.3,
    expiry: EXPIRY,
    gamma: 0.015,
    iv: 0.2,
    optionType: "call",
    premium: 8,
    side: "short",
    strike: 720,
    theta: -0.1,
    vega: 0.3,
  },
];

const putCreditLegs: readonly OptionPayoffLegInput[] = [
  {
    delta: -0.25,
    expiry: EXPIRY,
    gamma: 0.01,
    iv: 0.24,
    optionType: "put",
    premium: 5,
    side: "short",
    strike: 690,
    theta: -0.09,
    vega: 0.28,
  },
  {
    delta: -0.15,
    expiry: EXPIRY,
    gamma: 0.008,
    iv: 0.26,
    optionType: "put",
    premium: 2.5,
    side: "long",
    strike: 675,
    theta: -0.06,
    vega: 0.2,
  },
];

describe("validateOptionStructureLegs", () => {
  it("accepts all 6 valid single-expiry defined-risk structures", () => {
    expect(
      validateOptionStructureLegs("callDebitVertical", callDebitLegs)
    ).toEqual({ ok: true });
    expect(
      validateOptionStructureLegs("putCreditVertical", putCreditLegs)
    ).toEqual({ ok: true });
    expect(
      validateOptionStructureLegs("putDebitVertical", [
        { ...putCreditLegs[0]!, side: "long", strike: 700 },
        { ...putCreditLegs[1]!, side: "short", strike: 680 },
      ])
    ).toEqual({ ok: true });
    expect(
      validateOptionStructureLegs("callCreditVertical", [
        { ...callDebitLegs[0]!, side: "short", strike: 710 },
        { ...callDebitLegs[1]!, side: "long", strike: 730 },
      ])
    ).toEqual({ ok: true });
    expect(
      validateOptionStructureLegs("longCall", [callDebitLegs[0]!])
    ).toEqual({ ok: true });
    expect(validateOptionStructureLegs("longPut", [putCreditLegs[1]!])).toEqual(
      { ok: true }
    );
  });

  it("rejects malformed leg counts, sides, option types, expiries, and strike order", () => {
    expect(validateOptionStructureLegs("longCall", []).ok).toBe(false);
    expect(validateOptionStructureLegs("longCall", callDebitLegs).ok).toBe(
      false
    );
    expect(
      validateOptionStructureLegs("longCall", [
        { ...callDebitLegs[0]!, side: "short" },
      ]).ok
    ).toBe(false);
    expect(validateOptionStructureLegs("longPut", [callDebitLegs[0]!]).ok).toBe(
      false
    );

    expect(
      validateOptionStructureLegs("callDebitVertical", [callDebitLegs[0]!]).ok
    ).toBe(false);
    expect(
      validateOptionStructureLegs("callDebitVertical", [
        callDebitLegs[0]!,
        { ...callDebitLegs[0]!, strike: 720 },
      ]).ok
    ).toBe(false);
    expect(
      validateOptionStructureLegs("callDebitVertical", [
        { ...callDebitLegs[0]!, optionType: "put" },
        callDebitLegs[1]!,
      ]).ok
    ).toBe(false);
    expect(
      validateOptionStructureLegs("callDebitVertical", [
        callDebitLegs[0]!,
        { ...callDebitLegs[1]!, expiry: "2027-03-19" },
      ]).ok
    ).toBe(false);
    expect(
      validateOptionStructureLegs("callDebitVertical", [
        { ...callDebitLegs[0]!, strike: 730 },
        { ...callDebitLegs[1]!, strike: 720 },
      ]).ok
    ).toBe(false);
    expect(
      validateOptionStructureLegs("putDebitVertical", [
        { ...putCreditLegs[1]!, side: "long", strike: 675 },
        { ...putCreditLegs[0]!, side: "short", strike: 690 },
      ]).ok
    ).toBe(false);
  });
});

describe("computeOptionPayoffProfile", () => {
  it("computes exact both-sides curves, breakevens, max profit/loss, and Greeks for call debit vertical", () => {
    const profile = computeOptionPayoffProfile({
      contracts: 2,
      legs: callDebitLegs,
      spotPrice: 710,
      structure: "callDebitVertical",
    });

    expect(profile.scaleMode).toBe("position");
    expect(profile.effectiveContracts).toBe(2);
    expect(profile.netDebitOrCreditUsd).toBe(-1200); // ($8 - $14) * 100 * 2
    expect(profile.perContractMaxLossUsd).toBe(600);
    expect(profile.maxLossUsd).toBe(1200);
    expect(profile.maxProfitUsd).toBe(2800); // ($20 width - $6 debit) * 100 * 2
    expect(profile.breakevens).toEqual([706]);
    expect(profile.greeks.delta).toBeCloseTo(0.44, 4);
    expect(profile.greeks.ivAvg).toBeCloseTo(0.21, 4);
    expect(profile.points.length).toBeGreaterThanOrEqual(40);

    const at700 = profile.points.find((pt) => pt.underlyingPrice === 700);
    expect(at700).toEqual({
      longLegPnlUsd: -2800,
      netPnlUsd: -1200,
      shortLegPnlUsd: 1600,
      underlyingPrice: 700,
    });
    const at720 = profile.points.find((pt) => pt.underlyingPrice === 720);
    expect(at720).toEqual({
      longLegPnlUsd: 1200,
      netPnlUsd: 2800,
      shortLegPnlUsd: 1600,
      underlyingPrice: 720,
    });
  });

  it("handles put credit vertical, longCall uncapped profit, contracts === 0 per-contract preview, and null Greeks", () => {
    const credit = computeOptionPayoffProfile({
      contracts: 0,
      legs: putCreditLegs.map((leg) => ({
        ...leg,
        delta: null,
        gamma: null,
        iv: null,
        theta: null,
        vega: null,
      })),
      spotPrice: 710,
      structure: "putCreditVertical",
    });
    expect(credit.scaleMode).toBe("per_contract");
    expect(credit.effectiveContracts).toBe(1);
    expect(credit.perContractNetDebitOrCreditUsd).toBe(250); // ($5 - $2.50) * 100
    expect(credit.netDebitOrCreditUsd).toBe(0); // 0 staged contracts
    expect(credit.perContractMaxLossUsd).toBe(1250); // ($15 - $2.50) * 100
    expect(credit.maxLossUsd).toBe(0); // 0 staged contracts
    expect(credit.perContractMaxProfitUsd).toBe(250);
    expect(credit.maxProfitUsd).toBe(0);
    expect(credit.breakevens).toEqual([687.5]);
    expect(credit.greeks).toEqual({
      delta: null,
      gamma: null,
      ivAvg: null,
      theta: null,
      vega: null,
    });

    const longCall = computeOptionPayoffProfile({
      contracts: 1,
      legs: [{ ...callDebitLegs[0]!, premium: 10, strike: 700 }],
      spotPrice: 700,
      structure: "longCall",
    });
    expect(longCall.maxProfitUsd).toBeNull();
    expect(longCall.maxLossUsd).toBe(1000);
    expect(longCall.breakevens).toEqual([710]);

    // Exact knot landing on zero P&L (strike = 700, net P&L at 710 = 0 when short strike is 710)
    const exactKnotZero = computeOptionPayoffProfile({
      contracts: 1,
      legs: [
        { ...callDebitLegs[0]!, premium: 10, strike: 700 },
        { ...callDebitLegs[1]!, premium: 5, strike: 705 },
      ],
      spotPrice: 702,
      structure: "callDebitVertical",
    });
    expect(exactKnotZero.breakevens).toEqual([705]);
  });
});

describe("evaluateRedeploymentGates", () => {
  const NLV = 360_000;

  const basePos = (
    overrides: Partial<GateEvaluationPositionInput> = {}
  ): GateEvaluationPositionInput => ({
    contracts: 3,
    dte: 45,
    exitRule: GOLIVE_EXIT_RULE,
    gateInputs: {
      earningsWithin7Days: false,
      existingOpenPremiumUsd: 0,
      qualityHoldPassed: true,
    },
    legs: callDebitLegs,
    positionKey: "spy-call-debit",
    spotPrice: 710,
    structure: "callDebitVertical",
    symbol: "SPY",
    ...overrides,
  });

  it("passes all 5 standing gates for a valid defined-risk spread within limits", () => {
    const [result] = evaluateRedeploymentGates([basePos()], NLV);
    expect(result?.allGatesPassed).toBe(true);
    expect(result?.maxLossUsd).toBe(1800);
    expect(result?.maxLossNlvPct).toBeCloseTo(0.5, 4);
    expect(result?.gates).toHaveLength(5);
    expect(result?.gates.every((g) => g.passed)).toBe(true);
  });

  it.each([
    { allGatesPassed: true, status: "pass" },
    { allGatesPassed: false, status: "blocked" },
    { allGatesPassed: false, status: "not_live" },
  ] as const)(
    "adds the reported $status bid/ask verdict as the sixth gate",
    ({ allGatesPassed, status }) => {
      const [result] = evaluateRedeploymentGates(
        [basePos({ bidAskCheck: { detail: "quote detail", status } })],
        NLV
      );
      expect(result?.gates).toHaveLength(6);
      expect(result?.gates[5]).toEqual({
        detail: "quote detail",
        id: "bid_ask_spread",
        label: "Bid/ask spread",
        passed: status === "pass",
        status,
      });
      expect(result?.allGatesPassed).toBe(allGatesPassed);
      expect(summarizeRedeploymentGates(result?.gates ?? [])).toBe(status);
    }
  );

  it("summarizes a blocked gate ahead of quotes that were not live", () => {
    const [result] = evaluateRedeploymentGates(
      [
        basePos({
          bidAskCheck: { detail: "market closed", status: "not_live" },
          contracts: 20,
        }),
      ],
      NLV
    );
    expect(summarizeRedeploymentGates(result?.gates ?? [])).toBe("blocked");
  });

  it("enforces LEAPS 6% cap vs <365 DTE 2% cumulative per-name cap and 2% max-loss cap", () => {
    // Two <365 DTE SPY spreads: inconsistent existingOpenPremiumUsd reconciles via Math.max
    const [first, second] = evaluateRedeploymentGates(
      [
        basePos({
          contracts: 7,
          gateInputs: {
            earningsWithin7Days: false,
            existingOpenPremiumUsd: 2000,
            qualityHoldPassed: true,
          },
          positionKey: "spy-1",
        }),
        basePos({
          contracts: 6,
          gateInputs: {
            earningsWithin7Days: false,
            existingOpenPremiumUsd: 0,
            qualityHoldPassed: true,
          },
          positionKey: "spy-2",
        }),
      ],
      NLV
    );
    expect(
      first?.gates.find((g) => g.id === "premium_cap_per_name")?.passed
    ).toBe(false);
    expect(
      second?.gates.find((g) => g.id === "premium_cap_per_name")?.passed
    ).toBe(false);

    // Single LEAPS longCall (>= 365 DTE): $5,000 debit + $14,000 open = $19,000 (5.28% <= 6% LEAPS cap)
    const [leaps] = evaluateRedeploymentGates(
      [
        basePos({
          contracts: 1,
          dte: 400,
          gateInputs: {
            earningsWithin7Days: false,
            existingOpenPremiumUsd: 14_000,
            qualityHoldPassed: true,
          },
          legs: [{ ...callDebitLegs[0]!, premium: 50, strike: 680 }],
          positionKey: "spy-leaps",
          structure: "longCall",
        }),
      ],
      NLV
    );
    expect(leaps?.allGatesPassed).toBe(true);
    expect(
      leaps?.gates.find((g) => g.id === "premium_cap_per_name")?.detail
    ).toContain("LEAPS");

    // Breaches hard 2% max-loss gate ($9,000 = 2.5% NLV)
    const [tooBig] = evaluateRedeploymentGates(
      [basePos({ contracts: 15, positionKey: "spy-too-big" })],
      NLV
    );
    expect(tooBig?.allGatesPassed).toBe(false);
    expect(
      tooBig?.gates.find((g) => g.id === "max_loss_2pct_nlv")?.passed
    ).toBe(false);

    // Zero contracts evaluates 1-contract preview risk
    const [previewZero] = evaluateRedeploymentGates(
      [basePos({ contracts: 0, positionKey: "spy-preview" })],
      NLV
    );
    expect(previewZero?.maxLossUsd).toBe(0);
    expect(
      previewZero?.gates.find((g) => g.id === "max_loss_2pct_nlv")?.detail
    ).toContain("per 1c preview");
  });

  it("enforces short-option selling exclusions (3x ETF + DB extra 3x + earnings + quality) and invalid geometry/exit rule", () => {
    // Valid put credit spread on SPY passes
    const [validCredit] = evaluateRedeploymentGates(
      [
        basePos({
          contracts: 2,
          legs: putCreditLegs,
          positionKey: "spy-put-credit",
          structure: "putCreditVertical",
          symbol: "SPY",
        }),
      ],
      NLV
    );
    expect(validCredit?.allGatesPassed).toBe(true);

    // Blocked put credit spread on 3x ETF (from extra3xSymbols), earnings week, and failed quality screen
    const [blockedCredit] = evaluateRedeploymentGates(
      [
        basePos({
          contracts: 1,
          exitRule: "custom_invalid_rule",
          gateInputs: {
            earningsWithin7Days: true,
            existingOpenPremiumUsd: 0,
            qualityHoldPassed: false,
          },
          legs: [putCreditLegs[0]!], // also fails geometry (1 leg for vertical)
          positionKey: "custom3x-credit",
          structure: "putCreditVertical",
          symbol: "XYZ",
        }),
      ],
      NLV,
      ["xyz"]
    );
    expect(blockedCredit?.allGatesPassed).toBe(false);
    expect(
      blockedCredit?.gates.find((g) => g.id === "defined_risk_options_only")
        ?.passed
    ).toBe(false);
    const gate4 = blockedCredit?.gates.find(
      (g) => g.id === "short_option_exclusions"
    );
    expect(gate4?.passed).toBe(false);
    expect(gate4?.detail).toContain("3x leveraged");
    expect(gate4?.detail).toContain("earnings week");
    expect(gate4?.detail).toContain("30% drawdown");
    expect(
      blockedCredit?.gates.find((g) => g.id === "standing_exit_rule")?.passed
    ).toBe(false);
  });
});
