import { describe, expect, it } from "vitest";

import { appContract } from "./contract.ts";
import {
  SECTOR_ROTATION_MAX_CUSTOM_SYMBOLS,
  SECTOR_ROTATION_SECTORS,
  SectorRotationChatDeliveryInputSchema,
  SectorRotationCollectInputSchema,
  SectorRotationCollectOutputSchema,
  SectorRotationMapInputSchema,
  SectorRotationMapOutputSchema,
  SectorRotationSnapshotInputSchema,
  STAPLES_RELATIVE_AHEAD_PCT,
  STAPLES_RELATIVE_LOOKBACK_SESSIONS,
  STAPLES_RELATIVE_REASON_MAX,
  STAPLES_RELATIVE_SYMBOL,
  STAPLES_RELATIVE_WARNING_PCT,
  StaplesRelativeSchema,
} from "./contracts/sector-rotation.ts";

describe("sectorRotation contract", () => {
  it("is registered with four procedures", () => {
    expect(Object.keys(appContract.sectorRotation).sort()).toEqual([
      "collect",
      "map",
      "recordChatDelivery",
      "snapshot",
    ]);
  });

  it("accepts a chat delivery result for one alert key and rejects anything else", () => {
    expect(
      SectorRotationChatDeliveryInputSchema.parse({
        delivery: "sent",
        enteredOn: "2026-11-02",
        quadrant: "leading",
        symbol: " xlk ",
      })
    ).toEqual({
      delivery: "sent",
      enteredOn: "2026-11-02",
      quadrant: "leading",
      symbol: "XLK",
    });
    const base = {
      delivery: "failed",
      enteredOn: "2026-11-02",
      quadrant: "lagging",
      symbol: "XLE",
    };
    for (const bad of [
      { ...base, delivery: "not-configured" },
      { ...base, delivery: "dry-run" },
      { ...base, enteredOn: "11/02/2026" },
      { ...base, quadrant: "sideways" },
      { ...base, line: "x" },
    ])
      expect(SectorRotationChatDeliveryInputSchema.safeParse(bad).success).toBe(
        false
      );
  });

  it("lists the 11 Select Sector SPDR ETFs once each", () => {
    const symbols = SECTOR_ROTATION_SECTORS.map((sector) => sector.symbol);
    expect(symbols).toHaveLength(11);
    expect(new Set(symbols).size).toBe(11);
  });

  it("defaults the map to weekly sectors against SPY", () => {
    expect(SectorRotationMapInputSchema.parse({})).toEqual({
      benchmark: "SPY",
      timeframe: "weekly",
      universe: { kind: "sectors" },
    });
  });

  it("normalizes and de-duplicates a custom list", () => {
    expect(
      SectorRotationMapInputSchema.parse({
        benchmark: " qqq ",
        timeframe: "daily",
        universe: { kind: "custom", symbols: ["nvda", " NVDA", "brk.b"] },
      })
    ).toEqual({
      benchmark: "QQQ",
      timeframe: "daily",
      universe: { kind: "custom", symbols: ["NVDA", "BRK.B"] },
    });
  });

  it("rejects bad custom lists and unknown keys", () => {
    const tooMany = Array.from(
      { length: SECTOR_ROTATION_MAX_CUSTOM_SYMBOLS + 1 },
      (_, index) => `A${index}`
    );
    for (const input of [
      { universe: { kind: "custom", symbols: [] } },
      { universe: { kind: "custom", symbols: tooMany } },
      { universe: { kind: "custom", symbols: ["$BAD"] } },
      { universe: { kind: "sectors", symbols: ["XLK"] } },
      { timeframe: "monthly" },
      { extra: true },
    ])
      expect(SectorRotationMapInputSchema.safeParse(input).success).toBe(false);
  });

  it("defaults collect to a real run and the snapshot to daily", () => {
    expect(SectorRotationCollectInputSchema.parse({})).toEqual({
      dryRun: false,
    });
    expect(SectorRotationSnapshotInputSchema.parse({})).toEqual({
      timeframe: "daily",
    });
  });

  it("accepts a map output and rejects non-finite values", () => {
    const output = {
      asOf: "2026-10-30",
      benchmark: "SPY",
      errors: [{ reason: "no bars", symbol: "ZZZZ" }],
      generatedAt: "2026-10-30T21:00:00.000Z",
      params: {
        momentumLag: 4,
        momentumSmoothing: 3,
        rsSmoothing: 4,
        trendWindow: 26,
      },
      series: [
        {
          latest: {
            date: "2026-10-30",
            momentum: 100.4,
            periods: 3,
            quadrant: "leading",
            ratio: 101.2,
            since: "2026-10-16",
          },
          name: "Technology",
          points: [
            {
              date: "2026-10-30",
              momentum: 100.4,
              quadrant: "leading",
              ratio: 101.2,
            },
          ],
          symbol: "XLK",
        },
      ],
      source: "stored",
      timeframe: "weekly",
      universe: "sectors",
    };
    expect(SectorRotationMapOutputSchema.parse(output)).toEqual(output);
    const broken = {
      ...output,
      series: output.series.map((series) => ({
        ...series,
        points: [{ ...series.points[0], ratio: Number.POSITIVE_INFINITY }],
      })),
    };
    expect(SectorRotationMapOutputSchema.safeParse(broken).success).toBe(false);
  });

  it("names the Staples vs S&P 500 thresholds: XLP, 252 sessions, 0% and +5%", () => {
    expect(STAPLES_RELATIVE_SYMBOL).toBe("XLP");
    expect(STAPLES_RELATIVE_LOOKBACK_SESSIONS).toBe(252);
    expect(STAPLES_RELATIVE_AHEAD_PCT).toBe(0);
    expect(STAPLES_RELATIVE_WARNING_PCT).toBe(5);
    expect(STAPLES_RELATIVE_REASON_MAX).toBe(300);
  });

  it("accepts a map output with a definite Staples vs S&P 500 readout", () => {
    const readout = {
      asOf: "2026-10-30",
      changePct: 6.25,
      fromDate: "2025-10-30",
      reason: "XLP/SPY rose 6.25% over 252 sessions.",
      sessions: 300,
      state: "staples_warning",
    };
    const insufficient = {
      asOf: null,
      changePct: null,
      fromDate: null,
      reason: "0 common XLP and SPY sessions; 253 needed.",
      sessions: 0,
      state: "insufficient_history",
    };
    const readFailed = {
      asOf: null,
      changePct: null,
      fromDate: null,
      reason: "XLP closes could not be read: Yahoo chart returned HTTP 503.",
      sessions: 0,
      state: "read_failed",
    };
    for (const staplesVsSp500 of [readout, insufficient, readFailed]) {
      const output = {
        asOf: "2026-10-30",
        benchmark: "SPY",
        errors: [],
        generatedAt: "2026-10-30T21:00:00.000Z",
        params: {
          momentumLag: 5,
          momentumSmoothing: 5,
          rsSmoothing: 10,
          trendWindow: 50,
        },
        series: [],
        source: "stored",
        staplesVsSp500,
        timeframe: "daily",
        universe: "sectors",
      };
      expect(SectorRotationMapOutputSchema.parse(output)).toEqual(output);
    }
    for (const bad of [
      { ...readout, state: "unknown" },
      { ...readout, changePct: null },
      { ...readout, sessions: 252 },
      { ...readout, changePct: Number.NaN },
      { ...insufficient, sessions: 253 },
      { ...insufficient, changePct: 1 },
      { ...insufficient, fromDate: "2025-10-30" },
      { ...readout, reason: "x".repeat(STAPLES_RELATIVE_REASON_MAX + 1) },
      { ...readFailed, sessions: 1 },
      { ...readFailed, asOf: "2026-10-30" },
      { ...readFailed, reason: "" },
    ])
      expect(StaplesRelativeSchema.safeParse(bad).success).toBe(false);
  });

  it("accepts a collect output with dry-run alerts", () => {
    const output = {
      alerts: [
        {
          date: "2026-10-30",
          delivery: "dry-run",
          from: "improving",
          line: "Sector rotation: XLK (Technology) entered Leading on 2026-10-30. Research only.",
          name: "Technology",
          symbol: "XLK",
          to: "leading",
        },
      ],
      asOf: "2026-10-30",
      dryRun: true,
      fetchErrors: [],
      stored: { daily: 0, weekly: 0 },
      transitions: [],
    };
    expect(SectorRotationCollectOutputSchema.parse(output)).toEqual(output);
  });
});
