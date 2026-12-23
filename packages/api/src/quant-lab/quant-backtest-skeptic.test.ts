import { describe, expect, it } from "vitest";

import {
  type BacktestSkepticInput,
  RESEARCH_RIGOR_VERSION,
  type StrategySpecAuditInput,
} from "../contracts/research-rigor.ts";
import {
  auditStrategySpec,
  evaluateBacktestSkeptic,
  scanBacktestSourceForLookahead,
} from "./quant-backtest-skeptic.ts";

const cleanSpec = (): StrategySpecAuditInput => ({
  costs: { commissionPerContract: 0.65, slippageBps: 5 },
  dataSource:
    "IBKR historical daily bars + options chain snapshots, split-adjusted",
  entryExitRules:
    "Enter debit call spread at t+1 open; close 3 trading days before expiry if red",
  fillTiming: "next-bar-open",
  holdoutFraction: 0.3,
  hypothesis:
    "Post-earnings IV crush creates mean-reverting call spread value on quality names",
  instrumentKind: "debit-spread",
  killSwitchRule:
    "Pause new entries if realized + open daily loss exceeds 1.5% NLV",
  maxLossPctNlv: 1.5,
  outOfSampleSuccessRule:
    "Hold-out Sharpe >= 0.8 and positive under 2x transaction costs",
  pointInTimeUniverse: true,
  signalFormula:
    "20-day realized vol < 0.7 * 30-day IV rank and price > 50-day SMA",
  sizingMethod: "Fixed risk budget of 1% NLV per vertical spread width",
  universe:
    "Point-in-time liquid US large-cap optionable stocks excluding 3x ETFs",
});

const cleanSkepticInput = (): BacktestSkepticInput => ({
  doubledCostSharpe: 0.95,
  hasPinnedDataSnapshot: true,
  hasRandomSeed: true,
  holdoutSharpe: 1.1,
  inSampleSharpe: 1.4,
  lookaheadFindingCount: 0,
  parameterSetsTried: 12,
  paramPerturbation20PctSurvives: true,
  sameBarCloseFill: false,
  sharpeWithoutTop5Trades: 0.85,
  survivorshipBiasPresent: false,
  totalTrades: 140,
});

describe("scanBacktestSourceForLookahead", () => {
  it("returns clean for leak-free code and skips blank lines", () => {
    const res = scanBacktestSourceForLookahead({
      filename: "clean.py",
      source: "\nsignal = df['close'].rolling(20).mean().shift(1)\n",
    });
    expect(res.status).toBe("clean");
    expect(res.findings).toEqual([]);
    expect(res.filename).toBe("clean.py");
    expect(res.version).toBe(RESEARCH_RIGOR_VERSION);
  });

  it("flags all look-ahead, leakage, and survivorship patterns ordered by severity then line", () => {
    const source = [
      "tickers = sp500_tickers()",
      "X_train, X_test = train_test_split(X, y, test_size=0.2)",
      "scaled = StandardScaler().fit_transform(df)",
      "filled = df['px'].bfill()",
      "rolled = df['px'].rolling(10, center=True).mean()",
      "feat = df['close'].shift(-1)",
      "fill_at_signal_close = True",
    ].join("\n");

    const res = scanBacktestSourceForLookahead({ source });
    expect(res.filename).toBeNull();
    expect(res.status).toBe("review-required");
    expect(res.findings.map((f) => f.ruleId)).toEqual([
      "backfill-future",
      "centered-rolling-window",
      "negative-shift",
      "same-bar-close-fill",
      "survivorship-universe",
      "shuffled-time-split",
      "full-sample-scaler",
    ]);
    expect(res.findings[0]?.severity).toBe("critical");
  });

  it("sorts multiple findings on the same line by ruleId", () => {
    const res = scanBacktestSourceForLookahead({
      source: "x = df.bfill().shift(-2)",
    });
    expect(res.findings.map((f) => f.ruleId)).toEqual([
      "backfill-future",
      "negative-shift",
    ]);
  });

  it("allows train_test_split when shuffle=False is explicitly set", () => {
    const res = scanBacktestSourceForLookahead({
      source:
        "X_tr, X_te = train_test_split(X, y, shuffle=False, test_size=0.3)",
    });
    expect(res.status).toBe("clean");
  });
});

describe("auditStrategySpec", () => {
  it("returns ready with 100% completeness for a compliant defined-risk options spec", () => {
    const res = auditStrategySpec(cleanSpec());
    expect(res.verdict).toBe("ready");
    expect(res.completenessScore).toBe(100);
    expect(res.blockers).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(res.authorizesTrading).toBe(false);
  });

  it("rejects share-opening specs, naked short options, >2% max loss, and same-bar close fills", () => {
    const sharesRes = auditStrategySpec({
      ...cleanSpec(),
      fillTiming: "same-bar-close",
      instrumentKind: "shares",
      maxLossPctNlv: 5,
    });
    expect(sharesRes.verdict).toBe("rejected");
    expect(sharesRes.blockers.map((b) => b.code)).toEqual([
      "no-shares-ever",
      "max-loss-cap-exceeded",
      "same-bar-close-fill",
    ]);

    const nakedRes = auditStrategySpec({
      ...cleanSpec(),
      instrumentKind: "naked-short-option",
      maxLossPctNlv: 0,
    });
    expect(nakedRes.verdict).toBe("rejected");
    expect(nakedRes.blockers.map((b) => b.code)).toEqual([
      "undefined-risk-structure",
      "max-loss-cap-exceeded",
    ]);
  });

  it("returns incomplete with warnings when required fields, PIT universe, holdout, or costs are missing", () => {
    const res = auditStrategySpec({
      ...cleanSpec(),
      costs: { commissionPerContract: 0, slippageBps: 0 },
      dataSource: "short",
      holdoutFraction: 0.1,
      hypothesis: "",
      pointInTimeUniverse: false,
    });
    expect(res.verdict).toBe("incomplete");
    expect(res.blockers).toEqual([]);
    expect(res.warnings.map((w) => w.code)).toEqual([
      "missing-hypothesis",
      "missing-data-source",
      "non-pit-universe",
      "small-holdout",
      "zero-cost-assumption",
    ]);
    expect(res.completenessScore).toBeLessThan(100);
  });
});

describe("evaluateBacktestSkeptic", () => {
  it("passes a clean, robust, reproducible backtest", () => {
    const res = evaluateBacktestSkeptic(cleanSkepticInput());
    expect(res.verdict).toBe("pass");
    expect(res.findings).toEqual([]);
    expect(res.authorizesTrading).toBe(false);
    expect(res.nextFalsificationTest).toContain("20-day paper-trading");
  });

  it("rejects on critical lookahead, same-bar fill, 2x cost failure, holdout collapse, or <30 trades", () => {
    const res = evaluateBacktestSkeptic({
      ...cleanSkepticInput(),
      doubledCostSharpe: -0.2,
      holdoutSharpe: 0.4,
      inSampleSharpe: 3.5,
      lookaheadFindingCount: 2,
      parameterSetsTried: 80,
      paramPerturbation20PctSurvives: false,
      sameBarCloseFill: true,
      sharpeWithoutTop5Trades: -0.1,
      survivorshipBiasPresent: true,
      totalTrades: 18,
    });
    expect(res.verdict).toBe("reject");
    expect(res.findings.some((f) => f.code === "lookahead-leakage")).toBe(true);
    expect(res.findings.some((f) => f.code === "fails-2x-cost-stress")).toBe(
      true
    );
    expect(res.findings.some((f) => f.code === "holdout-collapse")).toBe(true);
    expect(res.findings.some((f) => f.code === "very-thin-sample")).toBe(true);
    expect(res.findings.some((f) => f.code === "high-multiple-testing")).toBe(
      true
    );
  });

  it("picks the targeted falsification test for each top-finding category", () => {
    expect(
      evaluateBacktestSkeptic({
        ...cleanSkepticInput(),
        lookaheadFindingCount: 1,
      }).nextFalsificationTest
    ).toContain("future-peeking");

    expect(
      evaluateBacktestSkeptic({
        ...cleanSkepticInput(),
        sameBarCloseFill: true,
      }).nextFalsificationTest
    ).toContain("next-bar open");

    expect(
      evaluateBacktestSkeptic({
        ...cleanSkepticInput(),
        paramPerturbation20PctSurvives: false,
      })
    ).toMatchObject({
      nextFalsificationTest: expect.stringContaining("CSCV PBO"),
      verdict: "fix",
    });

    expect(
      evaluateBacktestSkeptic({
        ...cleanSkepticInput(),
        survivorshipBiasPresent: true,
      })
    ).toMatchObject({
      nextFalsificationTest: expect.stringContaining("point-in-time"),
      verdict: "fix",
    });

    expect(
      evaluateBacktestSkeptic({
        ...cleanSkepticInput(),
        totalTrades: 60,
      })
    ).toMatchObject({
      nextFalsificationTest: expect.stringContaining(">=100 trades"),
      verdict: "fix",
    });

    expect(
      evaluateBacktestSkeptic({
        ...cleanSkepticInput(),
        hasRandomSeed: false,
      })
    ).toMatchObject({
      nextFalsificationTest: expect.stringContaining("snapshot SHA-256"),
      verdict: "fix",
    });
  });

  it("rejects non-positive holdoutSharpe even when inSampleSharpe is non-positive", () => {
    const positiveHo = evaluateBacktestSkeptic({
      ...cleanSkepticInput(),
      holdoutSharpe: 0.1,
      inSampleSharpe: 0,
    });
    expect(positiveHo.verdict).toBe("pass");

    const negativeHo = evaluateBacktestSkeptic({
      ...cleanSkepticInput(),
      holdoutSharpe: -2,
      inSampleSharpe: -0.5,
    });
    expect(negativeHo.verdict).toBe("reject");
    expect(negativeHo.findings[0]?.code).toBe("holdout-collapse");
  });
});
