import type { SmartMoneyRankingRow } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  TREEMAP_HEIGHT,
  TREEMAP_WIDTH,
  toPremiumTreemapModel,
} from "./premium-treemap-model.ts";

const makeRow = (
  ticker: string,
  premium: number,
  bullishPremium: number,
  bearishPremium: number,
  rank = 1
): SmartMoneyRankingRow => ({
  bearishPremium,
  bullishPremium,
  netPremium: bullishPremium - bearishPremium,
  premium,
  rank,
  sessionsPresent: 1,
  ticker,
  tradeCount: 10,
  volume: 1000,
});

describe("premium-treemap-model", () => {
  it("returns null when no positive premium rows exist", () => {
    expect(toPremiumTreemapModel([])).toBeNull();
    expect(toPremiumTreemapModel([makeRow("SPY", 0, 0, 0)])).toBeNull();
  });

  it("lays out bullish and bearish tiles proportionally inside bounds without overflow", () => {
    const rows = [
      makeRow("NVDA", 120_000_000, 95_000_000, 25_000_000, 1),
      makeRow("TSLA", 80_000_000, 62_000_000, 18_000_000, 2),
      makeRow("AMD", 55_000_000, 15_000_000, 40_000_000, 3),
      makeRow("AAPL", 45_000_000, 40_000_000, 5_000_000, 4),
      makeRow("MSFT", 40_000_000, 10_000_000, 30_000_000, 5),
      makeRow("SPY", 38_000_000, 24_000_000, 14_000_000, 6),
      makeRow("QQQ", 32_000_000, 8_000_000, 24_000_000, 7),
      makeRow("META", 28_000_000, 0, 0, 8),
    ];
    const model = toPremiumTreemapModel(rows);
    expect(model).not.toBeNull();
    expect(model?.omittedCount).toBe(0);
    expect(model?.tiles).toHaveLength(8);
    expect(model?.totalPremiumLabel).toBe("$438.0M");

    const nvda = model?.tiles.find((t) => t.ticker === "NVDA");
    const amd = model?.tiles.find((t) => t.ticker === "AMD");
    const meta = model?.tiles.find((t) => t.ticker === "META");
    expect(nvda?.direction).toBe("bullish");
    expect(nvda?.showTicker).toBe(true);
    expect(nvda?.showPremium).toBe(true);
    expect(amd?.direction).toBe("bearish");
    expect(amd?.netLabel).toBe("-$25.0M");
    expect(meta?.bullishPct).toBe(50);

    for (const tile of model?.tiles ?? []) {
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.x + tile.width).toBeLessThanOrEqual(TREEMAP_WIDTH);
      expect(tile.y + tile.height).toBeLessThanOrEqual(TREEMAP_HEIGHT);
      expect(tile.opacity).toBeGreaterThanOrEqual(0.42);
      expect(tile.opacity).toBeLessThanOrEqual(0.78);
    }
  });

  it("caps tiles at 18 and reports omittedCount plus tie-breaks by ticker", () => {
    const rows = Array.from({ length: 21 }, (_, idx) =>
      makeRow(
        `T${String(21 - idx).padStart(2, "0")}`,
        10_000_000,
        7_000_000,
        3_000_000,
        idx + 1
      )
    );
    const model = toPremiumTreemapModel(rows);
    expect(model?.tiles).toHaveLength(18);
    expect(model?.omittedCount).toBe(3);
    expect(model?.tiles[0]?.ticker).toBe("T01");
  });
});
