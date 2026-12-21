import { describe, expect, it } from "vitest";

import {
  buildGaetanoBasketSeed,
  GAETANO_RESEARCH_SNAPSHOT,
} from "./gaetano-research.ts";

const BASIS_POINTS = 10_000;

describe("GAETANO_RESEARCH_SNAPSHOT", () => {
  it("records the verified 2026-12-18 cash and invested split across 29 unique holdings", () => {
    expect(GAETANO_RESEARCH_SNAPSHOT.presetId).toBe("gaetano-research");
    expect(GAETANO_RESEARCH_SNAPSHOT.bucketSymbol).toBe("GAETANO");
    expect(GAETANO_RESEARCH_SNAPSHOT.bucketName).toBe("Gaetano Research");
    expect(GAETANO_RESEARCH_SNAPSHOT.asOf).toBe("2026-12-18");
    expect(
      GAETANO_RESEARCH_SNAPSHOT.cashPct + GAETANO_RESEARCH_SNAPSHOT.investedPct
    ).toBeCloseTo(100, 2);
    expect(GAETANO_RESEARCH_SNAPSHOT.holdings).toHaveLength(29);
    expect(
      new Set(
        GAETANO_RESEARCH_SNAPSHOT.holdings.map((holding) => holding.symbol)
      ).size
    ).toBe(29);
  });

  it("matches all four printed sleeve totals within screenshot rounding tolerance", () => {
    expect(GAETANO_RESEARCH_SNAPSHOT.sleeves).toHaveLength(4);
    const printedWholeSum = GAETANO_RESEARCH_SNAPSHOT.sleeves.reduce(
      (sum, sleeve) => sum + sleeve.wholePct,
      0
    );
    expect(printedWholeSum).toBeCloseTo(
      GAETANO_RESEARCH_SNAPSHOT.investedPct,
      2
    );

    for (const sleeve of GAETANO_RESEARCH_SNAPSHOT.sleeves) {
      const members = GAETANO_RESEARCH_SNAPSHOT.holdings.filter(
        (holding) => holding.sleeve === sleeve.id
      );
      const wholeSum = members.reduce((sum, item) => sum + item.wholePct, 0);
      const investedSum = members.reduce(
        (sum, item) => sum + item.investedPct,
        0
      );
      expect(Math.abs(wholeSum - sleeve.wholePct)).toBeLessThanOrEqual(0.015);
      expect(Math.abs(investedSum - sleeve.investedPct)).toBeLessThanOrEqual(
        0.015
      );
    }
  });

  it("classifies all 29 holdings by options-only tradability tier and grade", () => {
    const byGrade = new Map<string, number>();
    const byTier = new Map<string, number>();
    for (const holding of GAETANO_RESEARCH_SNAPSHOT.holdings) {
      byGrade.set(
        holding.optionsGrade,
        (byGrade.get(holding.optionsGrade) ?? 0) + 1
      );
      byTier.set(
        holding.tradability,
        (byTier.get(holding.tradability) ?? 0) + 1
      );
    }
    expect(byGrade.get("A")).toBe(8);
    expect(byGrade.get("B")).toBe(9);
    expect(byGrade.get("C")).toBe(8);
    expect(byGrade.get("D")).toBe(4);
    expect(byTier.get("liquid-leaps")).toBe(8);
    expect(byTier.get("tradable-options")).toBe(9);
    expect(byTier.get("watchlist-only")).toBe(12);
  });
});

describe("buildGaetanoBasketSeed", () => {
  it("produces a valid 29-member GAETANO custom basket whose weights sum to exactly 1", () => {
    const seed = buildGaetanoBasketSeed();
    expect(seed.symbol).toBe("GAETANO");
    expect(seed.name).toBe("Gaetano Research");
    expect(seed.members).toHaveLength(29);

    const basisPoints = seed.members.reduce((sum, member) => {
      expect(member.weight).toMatch(/^0\.[0-9]{4}$/u);
      return sum + Number.parseInt(member.weight.slice(2), 10);
    }, 0);
    expect(basisPoints).toBe(BASIS_POINTS);

    // Largest and smallest invested weights match the screenshot verbatim.
    const meta = seed.members.find((member) => member.symbol === "META");
    const almu = seed.members.find((member) => member.symbol === "ALMU");
    expect(meta?.weight).toBe("0.0866");
    expect(almu?.weight).toBe("0.0029");
  });
});
