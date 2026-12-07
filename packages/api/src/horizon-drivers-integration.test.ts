import { describe, expect, it } from "vitest";

import {
  DeepValueOutputSchema,
  DeepValueRowSchema,
  RotationMatrixOutputSchema,
} from "./contracts/research-lenses.ts";
import { StrategyDefinitionValidateOutputSchema } from "./contracts/strategy-definitions.ts";
import { StrategySummarySchema } from "./contracts/strategy-library.ts";
import { scoreDeepValueTicker } from "./deep-value-score.ts";
import { PROPOSAL_RULES } from "./pick-lists/pick-list-proposal.ts";
import { RESEARCH_SCREEN_HORIZON_ALIGNMENT } from "./research-screen.ts";
import {
  fetchDeepValue,
  fetchRotationMatrix,
  clearResearchLensCacheForTesting,
} from "./server/research-lenses.ts";
import {
  STRATEGY_TEMPLATES,
  StrategyDefinitionSchema,
} from "./strategy-dsl.ts";
import { strategyHorizonAlignment } from "./strategy-library.ts";

describe("horizon-driver integration across Vertex Research surfaces", () => {
  it("derives Strategy Library horizon alignment including DTE params and null defaults", () => {
    const leaps = strategyHorizonAlignment({
      description: "Quality compounders with durable cash flow",
      name: "Quality Compounders",
      params: [{ default: 450, name: "target_dte" }],
      section: "Compounders",
      slug: "quality-compounders",
      tags: ["compounder", "fcf"],
    });
    expect(leaps).toMatchObject({
      dteAlignment: { dte: 450, status: "aligned" },
      horizon: "1y+",
      isLeaps: true,
      status: "aligned",
    });

    const pullbackCompounder = strategyHorizonAlignment({
      description: "Quality compounders bought on short-term pullback",
      name: "Quality Compounders on Pullback",
      params: [{ default: 450, name: "target_dte" }],
      section: "Compounders",
      slug: "quality-compounders-on-pullback",
      tags: ["compounder", "fcf"],
    });
    expect(pullbackCompounder).toMatchObject({
      dteAlignment: { dte: 450, status: "aligned" },
      horizon: "1y+",
      isLeaps: true,
      status: "mixed",
    });
    const mismatched = strategyHorizonAlignment({
      description: "Quality compounders with durable cash flow",
      name: "Quality Compounders",
      params: [
        { default: "yes", name: "mode_dte" },
        { default: 7, name: "entry_dte" },
      ],
      section: null,
      slug: "quality-compounders-short-dte",
      tags: ["compounder"],
    });
    expect(mismatched).toMatchObject({
      dteAlignment: { dte: 7, status: "mismatched" },
      horizon: "1y+",
      status: "mismatched",
    });

    const minimal = strategyHorizonAlignment({
      description: null,
      name: "Bare Strategy",
      params: null,
      section: null,
      slug: "bare-strategy",
      tags: null,
    });
    expect(minimal).toMatchObject({
      dteAlignment: null,
      horizon: "1m",
      status: "aligned",
    });
  });

  it("attaches 1y+ LEAPS horizonAlignment to TRUE SLAP rows while keeping total/normalized intact", () => {
    const scored = scoreDeepValueTicker({
      asOf: "2026-11-01",
      avgVolume: 500_000,
      cash: 80_000_000,
      equity: 120_000_000,
      high52: 12,
      low52: 4,
      marketCap: 200_000_000,
      name: "Compounder Co",
      operatingCashFlow: 25_000_000,
      price: 5,
      revenue: 150_000_000,
      revenuePrior: 120_000_000,
      sharesOutstanding: 40_000_000,
      sharesYearAgo: 41_000_000,
      sma50: 4.8,
      symbol: "CMPD",
      totalDebt: 20_000_000,
      yearsReporting: 12,
    });
    expect(scored.horizonAlignment).toMatchObject({
      alignmentRatio: 1,
      horizon: "1y+",
      isLeaps: true,
      mismatches: [],
      status: "aligned",
      timingDrivers: ["market_sentiment"],
    });
    expect(scored.horizonAlignment?.weightedScore).not.toBeNull();
    expect(DeepValueRowSchema.parse(scored).horizonAlignment?.horizon).toBe(
      "1y+"
    );
  });

  it("attaches period-specific horizonAlignment to Rotation Matrix and document-level 1y+ alignment to Deep Value", async () => {
    clearResearchLensCacheForTesting();
    const emptyPeriod = {
      bars: 21,
      bottom: [],
      industries: [],
      n: 0,
      sectors: [],
      standouts: [],
      top: [],
    };
    const rotationDoc = {
      asOf: "2026-11-01",
      capLabels: { large: "Large", mid: "Mid", small: "Small" },
      generatedAt: "2026-11-01T21:00:00Z",
      ours: [],
      periods: {
        "1D": { ...emptyPeriod, bars: 1 },
        "1M": emptyPeriod,
        "3M": { ...emptyPeriod, bars: 63 },
        "6M": { ...emptyPeriod, bars: 126 },
      },
      universeSize: 0,
    };
    const deepValueDoc = {
      counts: { ours: 0, scored: 0, universe: 0, withErrors: 0 },
      criteria: [],
      cutoffs: {
        flags: {},
        note: "test",
        scoring: {},
        universe: {
          maxMarketCap: 1e9,
          maxPrice: 10,
          minDollarVolume: 1e5,
          minMarketCap: 5e7,
        },
      },
      generatedAt: "2026-11-01T21:00:00Z",
      method: "TRUE SLAP",
      rows: [],
      sources: {},
    };
    const config = { token: "t", url: "https://lenses.example.test" };
    const fakeFetch = async (url: string): Promise<Response> =>
      new Response(
        JSON.stringify(
          url.endsWith("rotation-matrix.json") ? rotationDoc : deepValueDoc
        ),
        { headers: { "content-type": "application/json" }, status: 200 }
      );

    const rot1d = await fetchRotationMatrix(config, "1D", {
      fetch: fakeFetch,
      now: () => new Date("2026-11-01T21:05:00Z"),
    });
    expect(
      RotationMatrixOutputSchema.parse(rot1d).horizonAlignment
    ).toMatchObject({
      horizon: "1d",
      recommendedDte: { max: 14, min: 7, target: 7 },
    });
    const rot3m = await fetchRotationMatrix(config, "3M", {
      fetch: fakeFetch,
      now: () => new Date("2026-11-01T21:05:00Z"),
    });
    expect(rot3m.horizonAlignment?.horizon).toBe("1q");

    const dv = await fetchDeepValue(config, {
      fetch: fakeFetch,
      now: () => new Date("2026-11-01T21:05:00Z"),
    });
    expect(DeepValueOutputSchema.parse(dv).horizonAlignment).toMatchObject({
      horizon: "1y+",
      isLeaps: true,
      recommendedDte: { max: 730, min: 365, target: 450 },
    });
  });

  it("wires pick-list proposal 1q rules and research-screen 1m alignment and stays backwards-compatible when horizonAlignment is omitted", () => {
    expect(PROPOSAL_RULES).toMatchObject({
      dteMax: 180,
      dteMin: 90,
      horizonAlignment: {
        horizon: "1q",
        recommendedDte: { max: 180, min: 90, target: 120 },
        status: "aligned",
      },
      targetDte: 120,
    });
    expect(RESEARCH_SCREEN_HORIZON_ALIGNMENT).toMatchObject({
      horizon: "1m",
      recommendedDte: { max: 75, min: 31, target: 45 },
      timingDrivers: ["market_sentiment"],
    });

    // Backwards compatibility: omitting optional horizonAlignment still parses cleanly.
    const now = new Date("2026-11-01T00:00:00Z");
    expect(
      StrategySummarySchema.parse({
        backtestCount: 0,
        createdAt: now,
        description: null,
        externalValidation: null,
        favorite: false,
        id: "s-1",
        kind: "python",
        latestBacktest: null,
        name: "Legacy",
        params: [],
        presetCount: 0,
        priority: "normal",
        section: null,
        slug: "legacy",
        sourceRef: null,
        status: "idea",
        tags: [],
        updatedAt: now,
        vertexStudy: null,
      }).horizonAlignment
    ).toBeUndefined();

    const parsedDef = StrategyDefinitionSchema.parse(
      STRATEGY_TEMPLATES.smaCross
    );
    expect(
      StrategyDefinitionValidateOutputSchema.parse({
        definition: parsedDef,
        ok: true,
        sha256: "a".repeat(64),
      })
    ).toMatchObject({ ok: true });
  });
});
