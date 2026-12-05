import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  classifyStrategyHorizon,
  DEEP_VALUE_CRITERION_DRIVERS,
  evaluateDeepValueHorizonAlignment,
  evaluateOptionDteAlignment,
  HORIZON_DRIVER_WEIGHTS,
  horizonBucketForDte,
  OPTION_HORIZON_BUCKETS,
  OPTION_HORIZON_PROFILES,
  OWNER_EXIT_RULE_SUMMARY,
  PRICE_DRIVER_IDS,
  PRICE_DRIVERS,
  rotationMatrixHorizonAlignment,
  scoreHorizonSignals,
  selectOptionFormForHorizon,
} from "./index.ts";

describe("horizon-drivers canonical taxonomy and weight matrix", () => {
  it("imports nothing, so broker-isolation guards may allow it as a leaf", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*import\b/mu);
  });

  it("maps all 8 infographic drivers and normalizes every horizon column to exact 1.00 (10000 bps)", () => {
    expect(PRICE_DRIVER_IDS).toHaveLength(8);
    expect(Object.keys(PRICE_DRIVERS)).toHaveLength(8);
    expect(OPTION_HORIZON_BUCKETS).toEqual(["1d", "1w", "1m", "1q", "1y+"]);

    for (const bucket of OPTION_HORIZON_BUCKETS) {
      const column = HORIZON_DRIVER_WEIGHTS[bucket];
      const totalBps = PRICE_DRIVER_IDS.reduce(
        (sum, driver) => sum + Math.round(column[driver] * 10_000),
        0
      );
      expect(totalBps).toBe(10_000);
    }
  });

  it("weights each horizon's matching price drivers strictly highest", () => {
    const topDriver = (bucket: (typeof OPTION_HORIZON_BUCKETS)[number]) => {
      const weights = HORIZON_DRIVER_WEIGHTS[bucket];
      const max = Math.max(...Object.values(weights));
      return PRICE_DRIVER_IDS.filter((id) => weights[id] === max);
    };

    expect(topDriver("1d")).toEqual(["news_headlines"]);
    expect(topDriver("1w")).toEqual(["market_sentiment"]);
    expect(topDriver("1m")).toEqual(["macroeconomics"]);
    expect(topDriver("1q")).toEqual(["earnings_guidance"]);
    expect(topDriver("1y+")).toEqual([
      "growth_valuation",
      "earnings_cash_flow_growth",
    ]);
    // All four multi-year drivers (1y, 5y, 10y, decades) dominate 1y+ LEAPS (95% combined).
    const leapsWeights = HORIZON_DRIVER_WEIGHTS["1y+"];
    const multiYearBps = Math.round(
      (leapsWeights.growth_valuation +
        leapsWeights.earnings_cash_flow_growth +
        leapsWeights.competitive_advantages +
        leapsWeights.management_culture) *
        10_000
    );
    expect(multiYearBps).toBe(9500);
    expect(leapsWeights.news_headlines).toBe(0);
    expect(leapsWeights.market_sentiment).toBe(0);
    expect(leapsWeights.macroeconomics).toBe(0);
  });

  it("selects defined-risk option forms and preserves owner exit rule summary verbatim", () => {
    for (const bucket of OPTION_HORIZON_BUCKETS) {
      const profile = selectOptionFormForHorizon(bucket);
      expect(profile).toBe(OPTION_HORIZON_PROFILES[bucket]);
      expect(profile.minDte).toBeLessThanOrEqual(profile.targetDte);
      expect(profile.targetDte).toBeLessThanOrEqual(profile.maxDte);
      expect(profile.exitRuleSummary).toBe(OWNER_EXIT_RULE_SUMMARY);
      expect(profile.exitRuleSummary).toContain("3 NYSE trading days");
      expect(profile.exitRuleSummary).toContain("15:45 ET");
      expect(profile.isLeaps).toBe(bucket === "1y+");
    }
    expect(OPTION_HORIZON_PROFILES["1q"]).toMatchObject({
      maxDte: 180,
      minDte: 90,
      targetDte: 120,
    });
    expect(OPTION_HORIZON_PROFILES["1y+"]).toMatchObject({
      isLeaps: true,
      maxDte: 730,
      minDte: 365,
      targetDte: 450,
    });
  });
});

describe("horizonBucketForDte and evaluateOptionDteAlignment", () => {
  it("maps disjoint DTE intervals cleanly and returns null for invalid DTEs", () => {
    expect(horizonBucketForDte(0)).toBeNull();
    expect(horizonBucketForDte(-5)).toBeNull();
    expect(horizonBucketForDte(Number.NaN)).toBeNull();
    expect(horizonBucketForDte(Number.POSITIVE_INFINITY)).toBeNull();

    expect(horizonBucketForDte(1)).toBe("1d");
    expect(horizonBucketForDte(7)).toBe("1d");
    expect(horizonBucketForDte(14)).toBe("1d");

    expect(horizonBucketForDte(15)).toBe("1w");
    expect(horizonBucketForDte(21)).toBe("1w");
    expect(horizonBucketForDte(30)).toBe("1w");

    expect(horizonBucketForDte(31)).toBe("1m");
    expect(horizonBucketForDte(45)).toBe("1m");
    expect(horizonBucketForDte(75)).toBe("1m");
    expect(horizonBucketForDte(89)).toBe("1m");

    expect(horizonBucketForDte(90)).toBe("1q");
    expect(horizonBucketForDte(120)).toBe("1q");
    expect(horizonBucketForDte(180)).toBe("1q");
    expect(horizonBucketForDte(364)).toBe("1q");

    expect(horizonBucketForDte(365)).toBe("1y+");
    expect(horizonBucketForDte(450)).toBe("1y+");
    expect(horizonBucketForDte(730)).toBe("1y+");
    expect(horizonBucketForDte(900)).toBe("1y+");
  });

  it("evaluates aligned, borderline, mismatched and invalid DTEs across all horizons", () => {
    expect(evaluateOptionDteAlignment("1d", 7)).toMatchObject({
      dteBucket: "1d",
      status: "aligned",
      warning: null,
    });
    expect(evaluateOptionDteAlignment("1w", 21).status).toBe("aligned");
    expect(evaluateOptionDteAlignment("1m", 45).status).toBe("aligned");
    expect(evaluateOptionDteAlignment("1q", 120).status).toBe("aligned");
    expect(evaluateOptionDteAlignment("1y+", 450).status).toBe("aligned");

    // 1-6 DTE on 1d is borderline because of proximity to the 3-trading-day loser-cut rule.
    expect(evaluateOptionDteAlignment("1d", 3)).toMatchObject({
      dteBucket: "1d",
      status: "borderline",
      warning: {
        code: "dte-near-loser-cut",
        severity: "medium",
      },
    });

    // Same bucket outside optimal band (gap regions 76-89, 181-364, > 730).
    expect(evaluateOptionDteAlignment("1m", 80)).toMatchObject({
      dteBucket: "1m",
      status: "borderline",
      warning: { code: "dte-outside-optimal-band", severity: "medium" },
    });
    expect(evaluateOptionDteAlignment("1q", 240)).toMatchObject({
      dteBucket: "1q",
      status: "borderline",
      warning: { code: "dte-outside-optimal-band", severity: "medium" },
    });
    expect(evaluateOptionDteAlignment("1y+", 800)).toMatchObject({
      dteBucket: "1y+",
      status: "borderline",
      warning: { code: "dte-outside-optimal-band", severity: "medium" },
    });

    // Adjacent bucket (distance 1) -> borderline, medium warning (both shorter and longer).
    expect(evaluateOptionDteAlignment("1m", 21)).toMatchObject({
      dteBucket: "1w",
      status: "borderline",
      warning: { code: "dte-horizon-mismatch", severity: "medium" },
    });
    expect(evaluateOptionDteAlignment("1m", 120).warning?.message).toContain(
      "too long"
    );

    // Distant bucket (distance >= 2) -> mismatched, high warning.
    expect(evaluateOptionDteAlignment("1y+", 7)).toMatchObject({
      dteBucket: "1d",
      status: "mismatched",
      warning: { code: "dte-horizon-mismatch", severity: "high" },
    });
    expect(evaluateOptionDteAlignment("1d", 450)).toMatchObject({
      dteBucket: "1y+",
      status: "mismatched",
      warning: { code: "dte-horizon-mismatch", severity: "high" },
    });

    // Invalid DTE -> mismatched, high warning.
    expect(evaluateOptionDteAlignment("1q", 0)).toMatchObject({
      dteBucket: null,
      status: "mismatched",
      warning: { code: "dte-invalid", severity: "high" },
    });
  });
});

describe("scoreHorizonSignals", () => {
  it("down-weights 1d news noise to 0 and flags a high-severity mismatch on a 1y+ LEAPS thesis", () => {
    const result = scoreHorizonSignals("1y+", [
      { driver: "growth_valuation", label: "EV/sales", score: 0.9 },
      { driver: "earnings_cash_flow_growth", label: "OCF", score: 0.8 },
      { driver: "news_headlines", label: "Breaking headline", score: 0.1 },
    ]);

    expect(result.status).toBe("mixed");
    expect(result.weightedScore).toBe(0.85);
    expect(result.alignmentRatio).toBe(0.6667);
    expect(result.activeDrivers).toEqual([
      "growth_valuation",
      "earnings_cash_flow_growth",
    ]);
    expect(result.mismatches).toEqual([
      expect.objectContaining({
        code: "signal-horizon-mismatch",
        driver: "news_headlines",
        severity: "high",
      }),
    ]);
    const newsRow = result.signalBreakdown.find(
      (row) => row.driver === "news_headlines"
    );
    expect(newsRow).toMatchObject({
      aligned: false,
      effectiveWeight: 0,
      matrixWeight: 0,
    });
  });

  it("marks pure off-horizon signals (e.g. 5y FCF on 1w swing) as mismatched with null weightedScore", () => {
    const result = scoreHorizonSignals("1w", [
      { driver: "earnings_cash_flow_growth", score: 0.95 },
      { driver: "competitive_advantages", score: 0.9 },
    ]);
    expect(result.status).toBe("mismatched");
    expect(result.weightedScore).toBeNull();
    expect(result.alignmentRatio).toBe(0);
    expect(result.mismatches).toHaveLength(2);
    expect(result.mismatches.every((m) => m.severity === "high")).toBe(true);
  });

  it("handles medium-severity distance-1 mismatch, positive 0.05 tail weights without warnings, duplicates, clamping and entry_timing", () => {
    const medium = scoreHorizonSignals("1q", [
      { driver: "earnings_guidance", score: 0.8 },
      { driver: "market_sentiment", score: 0.6 }, // 0.05 canonical weight -> NO warning
      { driver: "competitive_advantages", score: 0.9 }, // distance 1, weight 0 -> medium
    ]);
    expect(medium.mismatches).toHaveLength(1);
    expect(medium.mismatches[0]).toMatchObject({
      driver: "competitive_advantages",
      severity: "medium",
    });
    expect(medium.status).toBe("mixed");

    // Repeated driver aggregation, score clamping, invalid weights, and entry_timing separation.
    const detailed = scoreHorizonSignals("1y+", [
      { driver: "growth_valuation", label: "EV/sales", score: 1.5, weight: 3 },
      { driver: "growth_valuation", label: "P/B", score: -0.5, weight: 1 },
      {
        driver: "growth_valuation",
        label: "EV/sales",
        score: Number.NaN,
        weight: 0,
      },
      {
        driver: "market_sentiment",
        label: "SMA50 entry",
        role: "entry_timing",
        score: 0.7,
      },
    ]);
    expect(detailed.status).toBe("aligned");
    expect(detailed.mismatches).toEqual([]);
    expect(detailed.timingSignals).toHaveLength(1);
    expect(detailed.timingSignals[0]).toMatchObject({
      aligned: false,
      driver: "market_sentiment",
      effectiveWeight: 0,
      role: "entry_timing",
    });
    // Weighted mean for growth_valuation: (1*3 + 0*1 + 0*1) / (3+1+1) = 0.6
    expect(detailed.weightedScore).toBe(0.6);

    // Empty signals -> aligned with ratio 1 and null score.
    expect(scoreHorizonSignals("1m", [])).toMatchObject({
      alignmentRatio: 1,
      mismatches: [],
      status: "aligned",
      weightedScore: null,
    });

    // High mismatch with alignmentRatio < 0.5 -> mismatched even when one signal is aligned.
    const dominated = scoreHorizonSignals("1w", [
      { driver: "market_sentiment", score: 0.8 },
      { driver: "earnings_cash_flow_growth", score: 0.9 },
      { driver: "competitive_advantages", score: 0.9 },
    ]);
    expect(dominated.status).toBe("mismatched");
  });
});

describe("classifyStrategyHorizon and lens alignment helpers", () => {
  it("classifies representative Vertex strategy catalog archetypes across all 5 horizons", () => {
    expect(
      classifyStrategyHorizon({
        name: "Market Intraday Momentum",
        slug: "market-intraday-momentum",
        tags: ["intraday", "options"],
      })
    ).toMatchObject({
      horizon: "1d",
      isLeaps: false,
      recommendedDte: { max: 14, min: 7, target: 7 },
      status: "aligned",
    });

    expect(
      classifyStrategyHorizon({
        name: "Triple RSI",
        slug: "triple-rsi",
        tags: ["meanrev", "daily"],
      })
    ).toMatchObject({
      horizon: "1w",
      recommendedDte: { max: 30, min: 15, target: 21 },
    });

    expect(
      classifyStrategyHorizon({
        description: "Macro volatility regime filter using VIX term structure",
        name: "QC VIX Term Gate",
        slug: "qc-vix-term-gate",
        tags: ["macro", "options"],
      })
    ).toMatchObject({
      horizon: "1m",
      recommendedDte: { max: 75, min: 31, target: 45 },
    });

    expect(
      classifyStrategyHorizon({
        description: "Post-earnings drift following quarterly guidance beat",
        name: "Post-Earnings Strength Radar",
        slug: "post-earnings-strength-radar",
        tags: ["earnings"],
      })
    ).toMatchObject({
      horizon: "1q",
      recommendedDte: { max: 180, min: 90, target: 120 },
    });

    expect(
      classifyStrategyHorizon({
        description: "Multi-year quality compounders with durable cash flow",
        name: "Quality Compounders on Pullback",
        slug: "quality-compounders-on-pullback",
        tags: ["compounder", "fcf"],
      })
    ).toMatchObject({
      horizon: "1y+",
      isLeaps: true,
      recommendedDte: { max: 730, min: 365, target: 450 },
    });
  });

  it("handles explicit horizon, intraday timeframe, DTE target fallback, default fallback, and DTE mismatches", () => {
    expect(
      classifyStrategyHorizon({
        declaredDrivers: ["earnings_cash_flow_growth"],
        declaredHorizon: "1y+",
        dteTarget: 7,
        timingDrivers: ["market_sentiment"],
      })
    ).toMatchObject({
      confidence: "explicit",
      dteAlignment: { status: "mismatched" },
      horizon: "1y+",
      status: "mismatched",
      timingDrivers: ["market_sentiment"],
    });

    expect(
      classifyStrategyHorizon({
        dteTarget: 21,
        slug: "generic-strategy",
        timeframe: "5m",
      })
    ).toMatchObject({
      confidence: "explicit",
      dteAlignment: { status: "borderline" },
      horizon: "1d",
      status: "mixed",
    });

    expect(
      classifyStrategyHorizon({
        dteTarget: 120,
        name: "Custom Basket",
      })
    ).toMatchObject({
      confidence: "explicit",
      dteAlignment: { status: "aligned" },
      horizon: "1q",
      status: "aligned",
    });

    const fallback = classifyStrategyHorizon({
      description: "Plain custom rules with no keywords",
      name: "Untitled",
      paramNames: ["lookback"],
    });
    expect(fallback).toMatchObject({
      confidence: "inferred",
      dteAlignment: null,
      horizon: "1m",
      status: "aligned",
    });
    expect(fallback.note).toContain("defaulted to 1m");

    // Description-only keyword match (branch where tagText and coreText do not match).
    expect(
      classifyStrategyHorizon({
        description: "Tracks moat and competitive advantage durability",
        name: "Alpha Study",
      }).horizon
    ).toBe("1y+");
  });

  it("scores TRUE SLAP Deep Value criteria on 1y+ LEAPS and flags mismatched horizons", () => {
    expect(Object.keys(DEEP_VALUE_CRITERION_DRIVERS)).toHaveLength(8);
    expect(DEEP_VALUE_CRITERION_DRIVERS.entry).toEqual({
      driver: "market_sentiment",
      role: "entry_timing",
    });

    const leaps = evaluateDeepValueHorizonAlignment({
      alignment: { score: 2 },
      entry: { score: 0 },
      longevity: { score: 2 },
      price: { score: 2 },
      risk: { score: 2 },
      substance: { score: 2 },
      timeHorizon: { score: 2 },
      upside: { score: null },
    });
    expect(leaps).toMatchObject({
      alignmentRatio: 1,
      horizon: "1y+",
      isLeaps: true,
      mismatches: [],
      status: "aligned",
      timingDrivers: ["market_sentiment"],
      weightedScore: 1,
    });

    // Evaluating TRUE SLAP against a 1w swing horizon flags multi-year drivers as mismatched!
    const swing = evaluateDeepValueHorizonAlignment(
      {
        alignment: { score: 2 },
        longevity: { score: 2 },
        timeHorizon: { score: 2 },
      },
      "1w"
    );
    expect(swing.status).toBe("mismatched");
    expect(swing.weightedScore).toBeNull();
    expect(swing.mismatches).toHaveLength(3);
  });

  it("maps all four Rotation Matrix periods cleanly", () => {
    expect(rotationMatrixHorizonAlignment("1D")).toMatchObject({
      horizon: "1d",
      recommendedDte: { max: 14, min: 7, target: 7 },
      status: "aligned",
    });
    expect(rotationMatrixHorizonAlignment("1M").horizon).toBe("1m");
    expect(rotationMatrixHorizonAlignment("3M").horizon).toBe("1q");
    expect(rotationMatrixHorizonAlignment("6M")).toMatchObject({
      detectedDrivers: ["earnings_guidance", "growth_valuation"],
      horizon: "1q",
    });
  });
});
