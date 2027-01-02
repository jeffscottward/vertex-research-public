import type { FlowFreshness, FlowOptionPrints } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  countActiveOptionTapeFilters,
  DEFAULT_OPTION_TAPE_FILTERS,
  filterOptionTapePrints,
  isSweepPrint,
  OPTION_TAPE_DTE_LABELS,
  OPTION_TAPE_DTE_OPTIONS,
  OPTION_TAPE_FETCH_LIMIT,
  OPTION_TAPE_HEADERS,
  OPTION_TAPE_KIND_LABELS,
  OPTION_TAPE_KIND_OPTIONS,
  OPTION_TAPE_MIN_PREMIUM_LABELS,
  OPTION_TAPE_MIN_PREMIUM_OPTIONS,
  OPTION_TAPE_RIGHT_LABELS,
  OPTION_TAPE_RIGHT_OPTIONS,
  OPTION_TAPE_SENTIMENT_LABELS,
  OPTION_TAPE_SENTIMENT_OPTIONS,
  OPTION_TAPE_SIDE_LABELS,
  OPTION_TAPE_SIDE_OPTIONS,
  OPTION_TAPE_TICKERS,
  OPTION_TAPE_WINDOWS,
  optionPrintDte,
  optionTapeFreshness,
  optionTapeMetrics,
  optionTapeRows,
  optionTapeSliceMetrics,
  optionTapeUnreadLine,
  optionTapeWindowLabel,
} from "./option-tape-view-model.ts";

const freshness = (overrides: Partial<FlowFreshness>): FlowFreshness => ({
  ageSeconds: null,
  lastOkAt: null,
  lastStatus: null,
  message: null,
  sessionOpen: false,
  source: "options",
  state: "never",
  ...overrides,
});

const printDefaults = {
  expiry: "2026-12-18",
  moneyness: "otm" as const,
  opening: false,
  strike: 230,
  volumeOverOi: false,
};

const sampleData = (
  overrides: Partial<FlowOptionPrints> = {}
): FlowOptionPrints => ({
  asOf: "2026-11-23T15:30:00.000Z",
  delay:
    "Intraday, ~1-2 min cadence (parity staggered, QuantData order-flow/consolidated; market hours 09:30-16:15 ET).",
  freshness: freshness({
    ageSeconds: 45,
    lastOkAt: "2026-11-23T15:29:15.000Z",
    lastStatus: "ok",
    sessionOpen: true,
    state: "fresh",
  }),
  prints: [
    {
      ...printDefaults,
      at: "2026-11-23T15:29:00.000Z",
      consolidation: "sweep",
      contract: "IWM 2026-12-18 230 C",
      goldenSweep: true,
      opening: true,
      premium: 325_000,
      price: 4.5,
      right: "call",
      sentiment: "bullish",
      side: "above_ask",
      size: 722,
      unusual: true,
      volumeOverOi: true,
    },
    {
      ...printDefaults,
      at: "2026-11-23T15:28:00.000Z",
      consolidation: "block",
      contract: "IWM 2026-12-18 220 P",
      goldenSweep: false,
      premium: 180_000,
      price: 2.25,
      right: "put",
      sentiment: "bearish",
      side: "below_bid",
      size: 800,
      strike: 220,
      unusual: false,
    },
    {
      ...printDefaults,
      at: "2026-11-23T15:27:00.000Z",
      consolidation: "split",
      contract: "IWM 2026-12-18 225 C",
      goldenSweep: false,
      moneyness: "atm",
      premium: 95_000,
      price: 3.1,
      right: "call",
      sentiment: "neutral",
      side: "mid",
      size: 306,
      strike: 225,
      unusual: false,
    },
    {
      ...printDefaults,
      at: "2026-11-23T15:26:00.000Z",
      consolidation: "other",
      contract: "IWM 2026-12-18 228 C",
      goldenSweep: false,
      premium: 40_000,
      price: 1.5,
      right: "call",
      sentiment: "bullish",
      side: "ask",
      size: 266,
      strike: 228,
      unusual: false,
    },
    {
      ...printDefaults,
      at: "2026-11-23T15:25:00.000Z",
      consolidation: "sweep",
      contract: "IWM 2026-12-18 215 P",
      goldenSweep: false,
      premium: 25_000,
      price: 1.25,
      right: "put",
      sentiment: "bearish",
      side: "bid",
      size: 200,
      strike: 215,
      unusual: false,
    },
    {
      ...printDefaults,
      at: "2026-11-23T15:24:00.000Z",
      consolidation: "other",
      contract: "IWM 2026-12-18 226 P",
      goldenSweep: false,
      premium: 15_000,
      price: null,
      right: "put",
      sentiment: "neutral",
      side: "not_classified",
      size: 150,
      strike: 226,
      unusual: false,
    },
  ],
  schemaVersion: "flow-option-prints.v1",
  source: "QuantData order-flow/consolidated",
  summary: {
    bearishPremium: 205_000,
    blocks: 1,
    bullishPremium: 365_000,
    callPremium: 460_000,
    goldenSweeps: 1,
    putPremium: 220_000,
    sweeps: 2,
    ticker: "IWM",
    trades: 6,
    unusualCount: 1,
  },
  symbol: "IWM",
  ticker: "IWM",
  unreadRanges: 0,
  windowEnd: "2026-11-23T15:30:00.000Z",
  windowMinutes: 60,
  windowStart: "2026-11-23T14:30:00.000Z",
  ...overrides,
});

describe("option-tape-view-model", () => {
  it("exposes all 6 option tickers, window choices, and column headers", () => {
    expect(OPTION_TAPE_TICKERS).toEqual([
      "SPY",
      "SPX",
      "QQQ",
      "NDX",
      "IWM",
      "NVDA",
    ]);
    expect(OPTION_TAPE_WINDOWS).toEqual([15, 60, 390]);
    expect(OPTION_TAPE_HEADERS).toHaveLength(10);
    expect(OPTION_TAPE_FETCH_LIMIT).toBe(200);
    expect(OPTION_TAPE_RIGHT_OPTIONS).toHaveLength(3);
    expect(OPTION_TAPE_RIGHT_LABELS.call).toBe("Calls");
    expect(OPTION_TAPE_SENTIMENT_OPTIONS).toHaveLength(4);
    expect(OPTION_TAPE_SENTIMENT_LABELS.bullish).toBe("Bullish");
    expect(OPTION_TAPE_KIND_OPTIONS).toHaveLength(7);
    expect(OPTION_TAPE_KIND_LABELS.golden).toBe("Golden");
    expect(OPTION_TAPE_SIDE_OPTIONS).toHaveLength(7);
    expect(OPTION_TAPE_SIDE_LABELS.above_ask).toBe("Above ask");
    expect(OPTION_TAPE_MIN_PREMIUM_OPTIONS).toHaveLength(6);
    expect(OPTION_TAPE_MIN_PREMIUM_LABELS[100_000]).toBe("$100K+");
    expect(OPTION_TAPE_DTE_OPTIONS).toHaveLength(6);
    expect(OPTION_TAPE_DTE_LABELS.leaps).toBe("LEAPS (≥365D)");
  });

  it("formats all freshness states with and without age", () => {
    expect(
      optionTapeFreshness(freshness({ ageSeconds: 45, state: "fresh" }))
    ).toEqual({
      label: "Live · 45s",
      tone: "success",
    });
    expect(
      optionTapeFreshness(freshness({ ageSeconds: 300, state: "stale" }))
    ).toEqual({
      label: "Stale · 5m",
      tone: "warning",
    });
    expect(
      optionTapeFreshness(freshness({ ageSeconds: null, state: "closed" }))
    ).toEqual({
      label: "Closed",
      tone: "neutral",
    });
    expect(
      optionTapeFreshness(freshness({ ageSeconds: null, state: "never" }))
    ).toEqual({
      label: "No data yet",
      tone: "warning",
    });
  });

  it("formats unread gap counts for zero, singular, and plural ranges", () => {
    expect(optionTapeUnreadLine(0)).toBe("0 unread gap ranges");
    expect(optionTapeUnreadLine(1)).toBe("1 unread gap range catching up");
    expect(optionTapeUnreadLine(3)).toBe("3 unread gap ranges catching up");
  });

  it("formats full-window summary metrics", () => {
    const metrics = optionTapeMetrics(sampleData());
    expect(metrics).toEqual([
      { label: "Trades", value: "6" },
      { label: "Call premium", value: "$460K" },
      { label: "Put premium", value: "$220K" },
      { label: "Bullish", value: "$365K" },
      { label: "Bearish", value: "$205K" },
      { label: "Sweeps / Golden", value: "2 / 1" },
      { label: "Blocks / Unusual", value: "1 / 1" },
    ]);
  });

  it("formats all print sides, sentiments, consolidations, and golden sweep badges", () => {
    const rows = optionTapeRows(sampleData());
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({
      contract: "IWM 2026-12-18 230 C",
      kind: "Golden sweep",
      premium: "$325K",
      price: "4.50",
      sentiment: "Bullish",
      side: "Above ask",
      size: "722",
    });
    expect(rows[1]).toMatchObject({
      kind: "Block",
      sentiment: "Bearish",
      side: "Below bid",
    });
    expect(rows[2]).toMatchObject({
      kind: "Split",
      sentiment: "Neutral",
      side: "Mid",
    });
    expect(rows[3]).toMatchObject({
      kind: "Print",
      side: "Ask",
    });
    expect(rows[4]).toMatchObject({
      kind: "Sweep",
      side: "Bid",
    });
    expect(rows[5]).toMatchObject({
      kind: "Print",
      price: "no value",
      side: "Unclassified",
    });
  });

  it("formats window button labels", () => {
    expect(optionTapeWindowLabel(15)).toBe("15m");
    expect(optionTapeWindowLabel(60)).toBe("60m");
    expect(optionTapeWindowLabel(390)).toBe("Session");
  });

  it("computes DTE, BEP, active filter count, multi-filter predicates, and slice metrics", () => {
    // DTE calculation in NY calendar days + unreadable date / invalid expiry edge cases.
    expect(optionPrintDte("2026-11-23", "2026-11-23T15:29:00.000Z")).toBe(0);
    expect(optionPrintDte("2026-11-20", "2026-11-23T15:29:00.000Z")).toBe(0);
    expect(optionPrintDte("2026-11-23", "bad-ts")).toBeNull();
    expect(
      optionPrintDte("not-an-expiry", "2026-11-23T15:29:00.000Z")
    ).toBeNull();

    const base = sampleData();
    const prints: FlowOptionPrints["prints"] = [
      {
        ...printDefaults,
        at: "2026-11-23T15:29:00.000Z",
        consolidation: "other",
        contract: "SPY 2026-11-23 600 C",
        expiry: "2026-11-23",
        goldenSweep: true,
        premium: 600_000,
        price: 2.5,
        right: "call",
        sentiment: "bullish",
        side: "above_ask",
        size: 200,
        strike: 600,
        unusual: true,
      },
      {
        ...printDefaults,
        at: "2026-11-23T15:28:00.000Z",
        consolidation: "block",
        contract: "SPY 2026-11-28 595 P",
        expiry: "2026-11-28",
        goldenSweep: false,
        premium: 120_000,
        price: 3.0,
        right: "put",
        sentiment: "bearish",
        side: "below_bid",
        size: 100,
        strike: 595,
        unusual: false,
      },
      {
        ...printDefaults,
        at: "2026-11-23T15:27:00.000Z",
        consolidation: "split",
        contract: "SPY 2026-12-18 610 C",
        expiry: "2026-12-18",
        goldenSweep: false,
        premium: 40_000,
        price: null,
        right: "call",
        sentiment: "neutral",
        side: "not_classified",
        size: 50,
        strike: 610,
        unusual: false,
      },
      {
        ...printDefaults,
        at: "2026-11-23T15:26:00.000Z",
        consolidation: "sweep",
        contract: "SPY 2027-12-17 650 C",
        expiry: "2027-12-17",
        goldenSweep: false,
        premium: 80_000,
        price: 10,
        right: "call",
        sentiment: "bullish",
        side: "ask",
        size: 80,
        strike: 650,
        unusual: true,
      },
      {
        ...printDefaults,
        at: "bad-time",
        consolidation: "other",
        contract: "SPY BAD",
        expiry: "2026-12-18",
        goldenSweep: false,
        premium: 10_000,
        price: 1,
        right: "put",
        sentiment: "neutral",
        side: "mid",
        size: 10,
        strike: 580,
        unusual: false,
      },
    ];

    expect(countActiveOptionTapeFilters(DEFAULT_OPTION_TAPE_FILTERS)).toBe(0);
    expect(
      countActiveOptionTapeFilters({
        dte: "0dte",
        kind: "sweep",
        minPremium: 100_000,
        right: "call",
        sentiment: "bullish",
        side: "above_ask",
      })
    ).toBe(6);

    expect(prints[0] ? isSweepPrint(prints[0]) : false).toBe(true);
    expect(prints[1] ? isSweepPrint(prints[1]) : true).toBe(false);

    expect(
      filterOptionTapePrints(prints, DEFAULT_OPTION_TAPE_FILTERS)
    ).toHaveLength(5);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        right: "put",
      })
    ).toHaveLength(2);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        sentiment: "bearish",
      })
    ).toHaveLength(1);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        kind: "sweep",
      })
    ).toHaveLength(2);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        kind: "block",
      })
    ).toHaveLength(1);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        kind: "split",
      })
    ).toHaveLength(1);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        kind: "unusual",
      })
    ).toHaveLength(2);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        kind: "golden",
      })
    ).toHaveLength(1);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        side: "not_classified",
      })
    ).toHaveLength(1);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        minPremium: 100_000,
      })
    ).toHaveLength(2);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        dte: "0dte",
      })
    ).toHaveLength(1);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        dte: "7d",
      })
    ).toHaveLength(2);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        dte: "30d",
      })
    ).toHaveLength(3);
    expect(
      filterOptionTapePrints(prints, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        dte: "leaps",
      })
    ).toHaveLength(1);

    // 30 to 365 days, both ends included.
    const dated = ["2026-12-22", "2026-12-23", "2027-11-23", "2027-11-24"].map(
      (expiry) => ({
        ...(prints[0] as (typeof prints)[number]),
        at: "2026-11-23T15:00:00.000Z",
        expiry,
      })
    );
    expect(
      filterOptionTapePrints(dated, {
        ...DEFAULT_OPTION_TAPE_FILTERS,
        dte: "30d_to_365d",
      }).map((print) => print.expiry)
    ).toEqual(["2026-12-23", "2027-11-23"]);

    // BEP and DTE formatting on rows (call = strike + price, put = strike - price, null price = "—", bad time DTE = "—").
    const rows = optionTapeRows({ ...base, prints });
    expect(rows[0]).toMatchObject({ bep: "602.50", dte: "0d" });
    expect(rows[1]).toMatchObject({ bep: "592.00", dte: "5d" });
    expect(rows[2]).toMatchObject({ bep: "no price", dte: "25d" });
    expect(rows[4]).toMatchObject({ dte: "no date" });

    // Slice metrics with calls + puts + sweeps, and empty slice fallback ("—").
    const slice = optionTapeSliceMetrics(prints.slice(0, 2), prints.length);
    expect(slice).toEqual([
      { label: "Matched", value: "2 / 5" },
      { label: "Slice net prem", value: "+$480K" },
      { label: "Slice P/C vol", value: "0.50x" },
      { label: "Slice sweep share", value: "83.3%" },
    ]);
    const emptySlice = optionTapeSliceMetrics([], prints.length);
    expect(emptySlice).toEqual([
      { label: "Matched", value: "0 / 5" },
      { label: "Slice net prem", value: "$0" },
      { label: "Slice P/C vol", value: "no calls" },
      { label: "Slice sweep share", value: "no premium" },
    ]);
  });
});
