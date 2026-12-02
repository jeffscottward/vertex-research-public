import type {
  FlowSection,
  SmartMoneyUnusualActivityRow,
} from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  filterAndSortUnusualRows,
  fromOptionsAnalyticsFlow,
  fromSmartMoneyUnusual,
} from "./unusual-activity-model.ts";

describe("unusual-activity-model", () => {
  it("aggregates qualifying optionsAnalytics flow events by contract and sorts by premium", () => {
    const events: FlowSection["events"] = [
      {
        contract: "NVDA 2026-12-18 140C",
        expiry: "2026-12-18",
        flowType: "sweep",
        openInterest: 4000,
        premium: 2_000_000,
        right: "call",
        sentiment: "bullish",
        size: 1200,
        strike: 140,
        time: "2026-11-20T15:00:00.000Z",
        unusual: true,
        volume: 50_000,
        volumeOverOi: true,
      },
      {
        contract: "NVDA 2026-12-18 140C",
        expiry: "2026-12-18",
        flowType: "block",
        openInterest: 5000,
        premium: 3_200_000,
        right: "call",
        sentiment: "bullish",
        size: 800,
        strike: 140,
        time: "2026-11-20T15:05:00.000Z",
        unusual: false,
        volume: 67_000,
        volumeOverOi: true,
      },
      {
        contract: "NVDA 2026-12-18 125.5P",
        expiry: "2026-12-18",
        flowType: "sweep",
        openInterest: 6500,
        premium: 1_700_000,
        right: "put",
        sentiment: "bearish",
        size: 500,
        strike: 125.5,
        time: "2026-11-20T15:02:00.000Z",
        unusual: false,
        volume: 62_000,
      },
      {
        contract: "NVDA 2026-12-18 130C",
        expiry: "2026-12-18",
        flowType: "split",
        openInterest: 0,
        premium: 500_000,
        right: "call",
        sentiment: "neutral",
        size: 250,
        strike: 130,
        time: "2026-11-20T15:01:00.000Z",
        unusual: true,
        volumeOverOi: false,
      },
      {
        contract: "NVDA 2026-12-18 135C",
        expiry: "2026-12-18",
        flowType: "split",
        premium: 500_000,
        right: "call",
        sentiment: "neutral",
        size: 150,
        strike: 135,
        time: "2026-11-20T15:01:00.000Z",
        unusual: true,
        volumeOverOi: false,
      },
      {
        // Unusual print with OI present but volume absent: must NOT fall back to print size
        contract: "NVDA 2026-12-18 136C",
        expiry: "2026-12-18",
        flowType: "split",
        openInterest: 50,
        premium: 400_000,
        right: "call",
        sentiment: "neutral",
        size: 120,
        strike: 136,
        time: "2026-11-20T15:01:00.000Z",
        unusual: true,
      },
      {
        // Non-unusual print without optional volume/openInterest fields -> excluded
        contract: "NVDA 2026-12-18 160C",
        expiry: "2026-12-18",
        flowType: "sweep",
        premium: 100_000,
        right: "call",
        sentiment: "bullish",
        size: 50,
        strike: 160,
        time: "2026-11-20T15:00:00.000Z",
        unusual: false,
      },
      {
        // Ordinary print: not unusual, volume <= OI -> excluded
        contract: "NVDA 2026-12-18 150C",
        expiry: "2026-12-18",
        flowType: "sweep",
        openInterest: 10_000,
        premium: 900_000,
        right: "call",
        sentiment: "bullish",
        size: 100,
        strike: 150,
        time: "2026-11-20T15:00:00.000Z",
        unusual: false,
        volume: 2000,
        volumeOverOi: false,
      },
    ];

    const rows = fromOptionsAnalyticsFlow("NVDA", events);
    expect(
      rows.map((r) => [
        r.strikeLabel,
        r.premiumLabel,
        r.volOiLabel,
        r.volLabel,
        r.sentiment,
      ])
    ).toEqual([
      ["140C", "$5.2M", "13.4x", "67k", "bullish"],
      ["125.5P", "$1.7M", "9.5x", "62k", "bearish"],
      ["130C", "$500K", "no OI", "no vol", "neutral"],
      ["135C", "$500K", "no OI", "no vol", "neutral"],
      ["136C", "$400K", "no OI", "no vol", "neutral"],
    ]);
    const nullVolRow = rows.find((r) => r.strikeLabel === "136C");
    expect(nullVolRow?.volume).toBeNull();
    expect(nullVolRow?.volOiRatio).toBeNull();
    expect(nullVolRow?.volumeOverOi).toBeNull();
    expect(
      filterAndSortUnusualRows(rows, {
        onlyVolOverOi: true,
        sortBy: "premium",
      }).map((r) => r.strikeLabel)
    ).toEqual(["140C", "125.5P"]);
  });

  it("maps smartMoney.unusualActivity rows and supports filtering and sorting", () => {
    const smRows: SmartMoneyUnusualActivityRow[] = [
      {
        bearishPremium: 0,
        bullishPremium: 2_100_000,
        contract: "AAPL 2026-12-18 200C",
        expiry: "2026-12-18",
        lastTradedAt: new Date("2026-11-20T15:30:00.000Z"),
        openInterest: 1500,
        premium: 2_100_000,
        right: "call",
        sentiment: "bullish",
        strike: 200,
        ticker: "AAPL",
        trades: 4,
        unusual: true,
        volOiRatio: 13.4,
        volume: 20_100,
        volumeOverOi: true,
      },
      {
        bearishPremium: 5_200_000,
        bullishPremium: 0,
        contract: "SPY 2026-12-18 580P",
        expiry: "2026-12-18",
        lastTradedAt: new Date("2026-11-20T15:30:00.000Z"),
        openInterest: null,
        premium: 5_200_000,
        right: "put",
        sentiment: "bearish",
        strike: 580,
        ticker: "SPY",
        trades: 8,
        unusual: true,
        volOiRatio: null,
        volume: null,
        volumeOverOi: true,
      },
      {
        bearishPremium: 0,
        bullishPremium: 2_100_000,
        contract: "AMD 2026-12-18 150C",
        expiry: "2026-12-18",
        lastTradedAt: new Date("2026-11-20T15:30:00.000Z"),
        openInterest: null,
        premium: 2_100_000,
        right: "call",
        sentiment: "bullish",
        strike: 150,
        ticker: "AMD",
        trades: 2,
        unusual: true,
        volOiRatio: 2.5,
        volume: 5000,
        volumeOverOi: null,
      },
      {
        bearishPremium: 0,
        bullishPremium: 1_000_000,
        contract: "META 2026-12-18 500C",
        expiry: "2026-12-18",
        lastTradedAt: new Date("2026-11-20T15:30:00.000Z"),
        openInterest: null,
        premium: 1_000_000,
        right: "call",
        sentiment: "bullish",
        strike: 500,
        ticker: "META",
        trades: 1,
        unusual: true,
        volOiRatio: null,
        volume: null,
        volumeOverOi: null,
      },
    ];

    const mapped = fromSmartMoneyUnusual(smRows);
    expect(mapped[0]?.ticker).toBe("SPY");
    expect(mapped[0]?.volOiLabel).toBe(">1x");
    expect(mapped[0]?.volLabel).toBe("no vol");
    expect(mapped[1]?.ticker).toBe("AAPL");
    expect(mapped[2]?.ticker).toBe("AMD");

    const volOiOnly = filterAndSortUnusualRows(mapped, {
      onlyVolOverOi: true,
      sortBy: "premium",
    });
    expect(volOiOnly.map((r) => r.ticker)).toEqual(["SPY", "AAPL", "AMD"]);

    const byRatio = filterAndSortUnusualRows(mapped, {
      onlyVolOverOi: false,
      sortBy: "volOi",
    });
    expect(byRatio.map((r) => r.ticker)).toEqual([
      "AAPL",
      "AMD",
      "SPY",
      "META",
    ]);
  });
});
