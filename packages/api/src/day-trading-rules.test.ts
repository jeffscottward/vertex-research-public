import { describe, expect, it } from "vitest";

import type { Breadth90GetOutput } from "./contracts/breadth-90.ts";
import { DayTradingSnapshotSchema } from "./contracts/day-trading.ts";
import type {
  FlowControl,
  FlowFreshness,
  FlowHedgingPressure,
  FlowLiquidityHeatmap,
  FlowSnapshot,
  FlowSnapshotEvent,
  FlowTapeSpeed,
} from "./contracts/flow.ts";
import type { MarketContextOutput } from "./contracts/market-context.ts";
import type { SectorBreadthCalendar } from "./contracts/sector-breadth.ts";
import {
  buildDayTradingSnapshot,
  computeVwapDisplacementPct,
  type DayTradingAssemblyInputs,
  pairedEtfForGroup,
  summarizeSectorBreadth,
} from "./day-trading-rules.ts";

const NOW = new Date("2026-12-16T15:30:00.000Z");
const WINDOW_START = new Date("2026-12-16T14:30:00.000Z");

const makeFreshness = (
  source: FlowFreshness["source"],
  state: FlowFreshness["state"] = "fresh"
): FlowFreshness => ({
  ageSeconds: 12,
  lastOkAt: NOW.toISOString(),
  lastStatus: "ok",
  message: null,
  sessionOpen: state !== "closed",
  source,
  state,
});

const makeIceberg = (status: "active" | "exhausted", price: number) => ({
  detectionMethod: "l2_tape_inferred" as const,
  displayedSize: 12,
  estimatedRemaining: status === "active" ? 80 : 0,
  exhaustionProb: status === "active" ? 0.25 : 0.95,
  filledVolume: 140,
  firstSeenAt: WINDOW_START.toISOString(),
  lambdaRate: 1.4,
  lastSeenAt: NOW.toISOString(),
  medianDisplayedSize: 10,
  ofi: 0.42,
  price,
  refillCount: 6,
  refillRate: 0.8,
  side: "bid" as const,
  status,
  survivalModel: "lognormal_prior" as const,
  tickIndex: 24_000,
  tradedToDisplayedRatio: 11.6,
  zone: status === "active" ? ("intact" as const) : ("exhausted" as const),
});

const makeHeatmap = (
  depthState: FlowFreshness["state"] = "fresh"
): FlowLiquidityHeatmap => ({
  axisEnd: NOW.toISOString(),
  axisStart: WINDOW_START.toISOString(),
  bookLevelsPerSide: 10,
  bubbleScale: { maxSize: 0, p95Size: 0, totalBubbles: 0 },
  bubbleSource: "tape_seconds",
  bubbleStepSeconds: 1,
  bubbles: [],
  bubblesTruncated: false,
  capture: "streamed",
  columnSeconds: 60,
  columns: [],
  contract: "ESZ6",
  currentDom: [
    { askSize: 0, bidSize: 80, p: 1, price: 6049.75 },
    { askSize: 0, bidSize: 200, p: 2, price: 6050 },
    { askSize: 0, bidSize: 40, p: 0, price: 6049.5 },
    { askSize: 80, bidSize: 0, p: 4, price: 6050.5 },
    { askSize: 150, bidSize: 0, p: 3, price: 6050.25 },
    { askSize: 30, bidSize: 0, p: 5, price: 6050.75 },
  ],
  depth: makeFreshness("depth", depthState),
  icebergs: [makeIceberg("active", 6050), makeIceberg("exhausted", 6045)],
  minTick: 0.25,
  priceLevels: [],
  priceMax: 6060,
  priceMin: 6040,
  priceStep: 0.25,
  rules: {
    icebergHorizonContracts: 100,
    icebergMinFilled: 20,
    icebergMinRatio: 3,
    icebergRulesVersion: "flow-iceberg-rules.v1",
    intensityQuantile: 0.95,
    largeTradeLimit: 50,
    maxBubbles: 1000,
    maxColumns: 300,
    maxPriceBuckets: 100,
    sampleSeconds: 5,
    version: "flow-liquidity-heatmap-rules.v1",
  },
  scale: { maxSize: 100, p95Size: 80, totalCells: 0 },
  schemaVersion: "flow-liquidity-heatmap.v1",
  symbol: "ES",
  totals: {
    coveragePct: 100,
    largeTrades: 0,
    recordedColumns: 0,
    snapshots: 0,
    totalColumns: 60,
  },
  trades: [],
  tradesTruncated: false,
  walls: [
    {
      columnsPresent: 18,
      persistencePct: 85,
      price: 6050,
      side: "bid",
      size: 240,
    },
  ],
  windowEnd: NOW.toISOString(),
  windowStart: WINDOW_START.toISOString(),
});

const makeSnapshot = (
  symbol: "SPY" | "ES" | "QQQ" | "NQ" = "SPY",
  withGex = true
): FlowSnapshot => ({
  confluence: {
    bearish: 1,
    bullish: 3,
    factors: [
      {
        detail: "Positive tape delta",
        key: "order_flow",
        label: "Order flow",
        value: "+0.28",
        vote: "bullish",
      },
    ],
    known: 4,
    label: "Signals lean bullish",
    summary: "agree_bullish",
  },
  events: [],
  freshness: [
    makeFreshness("ticks"),
    makeFreshness("depth"),
    makeFreshness("options"),
    makeFreshness("gex"),
  ],
  generatedAt: NOW.toISOString(),
  gex: withGex
    ? {
        at: NOW.toISOString(),
        basis: symbol === "ES" ? 12.5 : 0,
        ivRegime: "contango",
        levels: {
          callWall: symbol === "ES" ? 6100 : 610,
          flip: symbol === "ES" ? 6020 : 602,
          kingNode: symbol === "ES" ? 6050 : 605,
          maxPain: symbol === "ES" ? 6040 : 604,
          putWall: symbol === "ES" ? 5980 : 598,
        },
        netDex: 2_400_000_000,
        regime: "positive",
        spot: symbol === "ES" ? 6050 : 605,
        symbolLevels:
          symbol === "ES"
            ? {
                callWall: 6112.5,
                flip: 6032.5,
                kingNode: 6062.5,
                maxPain: 6052.5,
                putWall: 5992.5,
              }
            : null,
        ticker:
          symbol === "ES"
            ? "SPX"
            : symbol === "NQ"
              ? "NDX"
              : symbol === "QQQ"
                ? "QQQ"
                : "SPY",
        totalGex: 4_800_000_000,
        zeroDteShare: 0.54,
      }
    : null,
  minutes: [],
  notes: [],
  optionsFlow: {
    askSidePremium: 9_000_000,
    bearishPremium: 3_500_000,
    bidSidePremium: 3_200_000,
    blockPremium: 4_000_000,
    blocks: 14,
    bullishPremium: 11_000_000,
    callPremium: 12_000_000,
    oiFlagsNotReported: 2,
    openingPremiumShare: 0.41,
    otmPremiumShare: 0.62,
    putCallPremiumRatio: 0.45,
    putPremium: 5_400_000,
    sweepPremium: 7_500_000,
    sweeps: 32,
    ticker:
      symbol === "ES"
        ? "SPX"
        : symbol === "NQ"
          ? "NDX"
          : symbol === "QQQ"
            ? "QQQ"
            : "SPY",
    topPrints: [],
    trades: 210,
    unusual: 18,
    volumeOverOi: 11,
    zeroDtePremiumShare: 0.61,
  },
  orderFlow: {
    book: {
      askSize: 900,
      at: NOW.toISOString(),
      bestAsk: 605.05,
      bestBid: 605.0,
      bidSize: 1350,
      levels: 10,
      pressure: 0.2,
    },
    coveredSeconds: 3600,
    delta: 420_000,
    deltaRatio: 0.21,
    largePrints: 24,
    lastPrice: 606,
    offExchangeShare: symbol === "SPY" ? 0.39 : null,
    volume: 2_000_000,
    vwap: 600,
    windowSeconds: 3600,
  },
  schemaVersion: "flow-snapshot.v1",
  symbol,
  windowEnd: NOW.toISOString(),
  windowStart: WINDOW_START.toISOString(),
});

const makeControl = (withDrift = true): FlowControl =>
  ({
    agreement: { state: "agree" },
    futures: { state: "buyers" },
    levels: {
      previousClose: 601,
      sessionHigh: 607,
      sessionLow: 599,
      sessionOpen: 602,
      source: "one_minute_closes",
      ticker: "SPY",
    },
    netDrift: withDrift
      ? [
          {
            ticker: "SPX",
            totals: {
              total: {
                callMinusPutUsd: 48_000_000,
                netCallPremiumUsd: 82_000_000,
                netPutPremiumUsd: 34_000_000,
                netCallVolume: 120_000,
                netPutVolume: 65_000,
              },
            },
          },
        ]
      : [
          {
            ticker: "SPX",
            totals: { total: null },
          },
        ],
    options: { state: "buyers" },
    session: {
      date: "2026-12-16",
      event: null,
      futuresOpen: true,
      open: true,
      optionsOpen: true,
    },
  }) as unknown as FlowControl;

const makeTapeSpeed = (coveredSeconds = 3600): FlowTapeSpeed =>
  ({
    bursts: [
      {
        baseline: 18.2,
        contracts: 240,
        multiple: 4.5,
        peakTrades: 82,
        seconds: 4,
        start: NOW.toISOString(),
      },
    ],
    contract: "ESZ6",
    tape: makeFreshness("ticks"),
    totals: {
      bursts: coveredSeconds > 0 ? 5 : 0,
      coveredSeconds,
      evaluatedSeconds: coveredSeconds,
    },
  }) as unknown as FlowTapeSpeed;

const makeHedging = (signed = 450, unread = true): FlowHedgingPressure =>
  ({
    options: makeFreshness("options"),
    session: signed > 0 ? "2026-12-16" : null,
    totals: {
      calls: 180_000_000,
      gross: 260_000_000,
      net: 100_000_000,
      puts: -80_000_000,
      signed,
    },
    unread: unread
      ? {
          from: WINDOW_START.toISOString(),
          ranges: 2,
          to: NOW.toISOString(),
        }
      : null,
  }) as unknown as FlowHedgingPressure;

const makeMarketContext = (
  ticker: "SPY" | "QQQ" = "SPY",
  stale = false
): MarketContextOutput =>
  ({
    generatedAt: NOW.toISOString(),
    gex: {
      asOf: NOW.toISOString(),
      index: [
        {
          callWall: 610,
          fadeNote: "Positive gamma pinning near 605",
          flip: 602,
          netChex: 120_000_000,
          netDex: 1_500_000_000,
          netGex: 2_200_000_000,
          netVex: 340_000_000,
          notes: [],
          putWall: 598,
          regime: "positive",
          spot: 605,
          spotVsFlip: "above",
          status: "ok",
          symbol: ticker,
          zeroDte: {
            callWall: 608,
            expiry: "2026-12-16",
            flip: 603,
            netGex: 1_400_000_000,
            putWall: 600,
          },
        },
      ],
      label: null,
      oiSession: "2026-12-16",
    },
    macro: null,
    missing: [],
    news: null,
    sections: {
      gex: { stateAt: NOW.toISOString(), status: "ok" },
      macro: { stateAt: NOW.toISOString(), status: "ok" },
      news: { stateAt: NOW.toISOString(), status: "ok" },
    },
    stale,
  }) as unknown as MarketContextOutput;

const makeBreadth90 = (withDays = true): Breadth90GetOutput => ({
  days: withDays
    ? [
        {
          adv: 2100,
          advPct: 74.5,
          date: "2026-12-16",
          decl: 720,
          dvol: 420_000_000,
          final: false,
          kind: "UP_80",
          source: "eodhd",
          sourceAsOf: "2026-12-16 10:25 ET",
          updatedAt: NOW.toISOString(),
          upPct: 82.4,
          uvol: 1_960_000_000,
        },
      ]
    : [],
  events: [
    {
      advPct: 88.2,
      armedOn: "2026-12-10",
      createdAt: NOW.toISOString(),
      date: "2026-12-15",
      grade: "major",
      kind: "FIRED",
      strict: true,
      tier: "major",
      trigger: "UP_90",
      upPct: 91.2,
    },
    {
      advPct: null,
      armedOn: null,
      createdAt: NOW.toISOString(),
      date: "2026-12-12",
      grade: "volume-only",
      kind: "THRUST",
      strict: false,
      tier: "volume-only",
      trigger: "UP_90",
      upPct: 90.4,
    },
  ],
  status: withDays
    ? {
        armedOn: "2026-12-10",
        asOf: NOW.toISOString(),
        basket: null,
        sessionsLeft: 24,
        state: "FIRED",
        strict: true,
      }
    : null,
  thresholds: { down80: 20, down90: 10, up80: 80, up90: 90 },
});

const makeSectorCalendar = (
  asOf: string | null = "2026-12-15",
  cellsOk = true
): SectorBreadthCalendar =>
  ({
    asOf,
    expectedSession: "2026-12-16",
    freshness: "current",
    lastRun: null,
    launchSession: "2026-01-01",
    membership: {
      acceptedAt: NOW.toISOString(),
      lastAttempt: { at: NOW.toISOString(), reason: null, status: "accepted" },
      memberCount: 500,
      revisionId: 1,
    },
    sectors: [
      {
        cells: [
          {
            above: 5,
            eligible: 10,
            members: 10,
            session: "2026-12-15",
            status: cellsOk ? "ok" : "no-data",
            value: cellsOk ? 80 : null,
          },
          {
            above: 0,
            eligible: 10,
            members: 10,
            session: "2026-12-16",
            status: "no-data",
            value: null,
          },
        ],
        name: "Technology",
        symbol: "XLK",
      },
      {
        cells: [
          {
            above: 8,
            eligible: 10,
            members: 10,
            session: "2026-12-15",
            status: cellsOk ? "ok" : "no-data",
            value: cellsOk ? 80 : null,
          },
          {
            above: 0,
            eligible: 10,
            members: 10,
            session: "2026-12-16",
            status: "no-data",
            value: null,
          },
        ],
        name: "Communications",
        symbol: "XLC",
      },
      {
        cells: [
          {
            above: 3,
            eligible: 10,
            members: 10,
            session: "2026-12-15",
            status: cellsOk ? "ok" : "no-data",
            value: cellsOk ? 30 : null,
          },
          {
            above: 0,
            eligible: 10,
            members: 10,
            session: "2026-12-16",
            status: "no-data",
            value: null,
          },
        ],
        name: "Utilities",
        symbol: "XLU",
      },
      {
        cells: [
          {
            above: 3,
            eligible: 10,
            members: 10,
            session: "2026-12-15",
            status: cellsOk ? "ok" : "no-data",
            value: cellsOk ? 30 : null,
          },
          {
            above: 0,
            eligible: 10,
            members: 10,
            session: "2026-12-16",
            status: "no-data",
            value: null,
          },
        ],
        name: "Energy",
        symbol: "XLE",
      },
    ],
    sessions: ["2026-12-15", "2026-12-16"],
  }) as unknown as SectorBreadthCalendar;

const microEvent: FlowSnapshotEvent = {
  at: NOW.toISOString(),
  detail: "Bid absorption at 6050",
  direction: "bullish",
  kind: "absorption",
  price: 6050,
  size: 120,
  premium: null,
};

const offExchangeEvent: FlowSnapshotEvent = {
  at: NOW.toISOString(),
  detail: "FINRA TRF dark print",
  direction: "neutral",
  kind: "off_exchange_print",
  price: 605.1,
  size: 50_000,
  premium: null,
};

const fullInputs = (
  overrides: Partial<DayTradingAssemblyInputs> = {}
): DayTradingAssemblyInputs => ({
  breadth90: makeBreadth90(),
  breadth90Failed: false,
  control: makeControl(),
  heatmap: makeHeatmap(),
  hedgingPressure: makeHedging(),
  hedgingPressureFailed: false,
  marketContext: makeMarketContext("SPY"),
  microstructureEvents: [microEvent],
  minutes: 60,
  now: NOW,
  offExchangeEvents: [offExchangeEvent],
  offExchangeSnapshot: makeSnapshot("SPY"),
  orderFlowSnapshot: makeSnapshot("SPY"),
  sectorBreadth: makeSectorCalendar(),
  sectorBreadthFailed: false,
  symbol: "SPY",
  symbolSnapshot: makeSnapshot("SPY"),
  tapeSpeed: makeTapeSpeed(),
  windowEnd: NOW,
  windowStart: WINDOW_START,
  ...overrides,
});

describe("day-trading-rules", () => {
  it("maps index groups to their paired ETF and computes VWAP displacement safely", () => {
    expect(pairedEtfForGroup("sp500")).toBe("SPY");
    expect(pairedEtfForGroup("nasdaq100")).toBe("QQQ");
    expect(computeVwapDisplacementPct(606, 600)).toBe(1);
    expect(computeVwapDisplacementPct(597, 600)).toBe(-0.5);
    expect(computeVwapDisplacementPct(600, 0)).toBeNull();
    expect(computeVwapDisplacementPct(600, -10)).toBeNull();
    expect(computeVwapDisplacementPct(null, 600)).toBeNull();
    expect(computeVwapDisplacementPct(600, null)).toBeNull();
  });

  it("summarizes sector breadth for full session, fallback session, empty, tie-break, uninitialized, and failure", () => {
    expect(summarizeSectorBreadth(null, false).status).toBe("not_initialized");
    expect(summarizeSectorBreadth(null, true).status).toBe("offline");

    const full = summarizeSectorBreadth(
      makeSectorCalendar("2026-12-15"),
      false
    );
    expect(full).toMatchObject({
      asOf: "2026-12-15",
      avgAbove20dPct: 55,
      laggard: { pct: 30, symbol: "XLE" },
      leader: { pct: 80, symbol: "XLC" },
      sectorsAboveHalf: 2,
      status: "ok",
      totalSectors: 4,
    });

    // Fallback when calendar.asOf is null or absent from sessions
    const fallback = summarizeSectorBreadth(makeSectorCalendar(null), false);
    expect(fallback.asOf).toBe("2026-12-15");
    expect(fallback.status).toBe("ok");

    const missingAsOf = summarizeSectorBreadth(
      makeSectorCalendar("2025-01-01"),
      false
    );
    expect(missingAsOf.asOf).toBe("2026-12-15");

    const empty = summarizeSectorBreadth(
      makeSectorCalendar(null, false),
      false
    );
    expect(empty.status).toBe("empty");
    expect(empty.leader).toBeNull();
  });

  it("assembles a valid all-ok SPY snapshot with all 4 pillars live", () => {
    const result = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot(fullInputs())
    );
    expect(result.summary).toEqual({
      offlinePillars: 0,
      partialPillars: 0,
      readyPillars: 4,
    });
    expect(result.group).toBe("sp500");
    expect(result.pairedFuture).toBe("ES");
    expect(result.pairedEtf).toBe("SPY");
    expect(result.icebergsAndStops.activeIcebergs).toHaveLength(1);
    expect(result.icebergsAndStops.exhaustedIcebergs).toHaveLength(1);
    expect(result.icebergsAndStops.topWalls).toHaveLength(1);
    expect(result.icebergsAndStops.book).toMatchObject({
      askSize: 260,
      bestAsk: 6050.25,
      bestBid: 6050,
      bidSize: 320,
      levels: 3,
    });
    expect(result.optionsAndGamma.etfZeroDte?.ticker).toBe("SPY");
    expect(result.optionsAndGamma.hedgingPressure.status).toBe("ok");
    expect(result.optionsAndGamma.hedgingPressure.unreadGapRanges).toBe(2);
    expect(result.algosAndTape.orderFlow?.vwapDisplacementPct).toBe(1);
    expect(result.programAndBreadth.breadth90.recentEvents).toHaveLength(2);
    expect(result.programAndBreadth.offExchange.status).toBe("ok");
    expect(result.programAndBreadth.netDrift?.ticker).toBe("SPX");
  });

  it("handles QQQ paired_future orderFlow fallback, not_collected hedging/offExchange, and ES scale separation", () => {
    const qqq = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot(
        fullInputs({
          hedgingPressure: null,
          marketContext: makeMarketContext("QQQ", true),
          offExchangeEvents: null,
          offExchangeSnapshot: null,
          orderFlowSnapshot: makeSnapshot("NQ"),
          symbol: "QQQ",
          symbolSnapshot: makeSnapshot("QQQ"),
        })
      )
    );
    expect(qqq.group).toBe("nasdaq100");
    expect(qqq.pairedFuture).toBe("NQ");
    expect(qqq.optionsAndGamma.status).toBe("ok");
    expect(qqq.optionsAndGamma.hedgingPressure.status).toBe("not_collected");
    expect(qqq.optionsAndGamma.etfZeroDte?.stale).toBe(true);
    expect(qqq.algosAndTape.scope).toBe("paired_future");
    expect(qqq.algosAndTape.orderFlowSymbol).toBe("NQ");
    expect(qqq.algosAndTape.limitationNote).toContain("paired future NQ");
    expect(qqq.programAndBreadth.offExchange.status).toBe("not_collected");

    const es = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot(
        fullInputs({
          hedgingPressure: makeHedging(0, false),
          marketContext: makeMarketContext("SPY"),
          orderFlowSnapshot: makeSnapshot("ES"),
          symbol: "ES",
          symbolSnapshot: makeSnapshot("ES"),
        })
      )
    );
    expect(es.optionsAndGamma.scope).toBe("index_group");
    expect(es.optionsAndGamma.gex?.levels.callWall).toBe(6100);
    expect(es.optionsAndGamma.etfZeroDte?.zeroDte?.callWall).toBe(608);
    expect(es.optionsAndGamma.hedgingPressure.status).toBe("empty");
    expect(es.optionsAndGamma.hedgingPressure.unreadGapRanges).toBe(0);
  });

  it("classifies partial and unavailable pillar states across edge cases", () => {
    // Partial pillars: stale depth, missing GEX, empty tapeSpeed, empty breadth90 & offExchange
    const partial = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot(
        fullInputs({
          breadth90: makeBreadth90(false),
          control: null,
          heatmap: makeHeatmap("stale"),
          hedgingPressure: null,
          hedgingPressureFailed: false,
          marketContext: null,
          offExchangeEvents: [],
          offExchangeSnapshot: {
            ...makeSnapshot("SPY"),
            orderFlow: {
              ...makeSnapshot("SPY").orderFlow,
              offExchangeShare: null,
            },
          },
          sectorBreadth: null,
          symbolSnapshot: makeSnapshot("SPY", false),
          tapeSpeed: makeTapeSpeed(0),
        })
      )
    );
    expect(partial.summary).toEqual({
      offlinePillars: 0,
      partialPillars: 4,
      readyPillars: 0,
    });
    expect(partial.algosAndTape.scope).toBe("symbol");
    expect(partial.optionsAndGamma.hedgingPressure.status).toBe("offline");
    expect(partial.programAndBreadth.offExchange.status).toBe("empty");
    expect(partial.programAndBreadth.breadth90.status).toBe("empty");

    // Closed depth counts as ok for Pillar 1; missing netDrift total returns null
    const closed = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot(
        fullInputs({
          breadth90: null,
          breadth90Failed: false,
          control: makeControl(false),
          heatmap: makeHeatmap("closed"),
          marketContext: makeMarketContext("QQQ"), // mismatch for SPY -> null etfZeroDte
        })
      )
    );
    expect(closed.icebergsAndStops.status).toBe("ok");
    expect(closed.optionsAndGamma.etfZeroDte).toBeNull();
    expect(closed.programAndBreadth.netDrift).toBeNull();
    expect(closed.programAndBreadth.breadth90.status).toBe("empty");

    // All unavailable
    const allDown = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot({
        breadth90: null,
        breadth90Failed: true,
        control: null,
        heatmap: null,
        hedgingPressure: null,
        hedgingPressureFailed: true,
        marketContext: null,
        microstructureEvents: null,
        minutes: 60,
        now: NOW,
        offExchangeEvents: null,
        offExchangeSnapshot: null,
        orderFlowSnapshot: null,
        sectorBreadth: null,
        sectorBreadthFailed: true,
        symbol: "SPY",
        symbolSnapshot: null,
        tapeSpeed: null,
        windowEnd: NOW,
        windowStart: WINDOW_START,
      })
    );
    expect(allDown.summary).toEqual({
      offlinePillars: 4,
      partialPillars: 0,
      readyPillars: 0,
    });
    expect(allDown.icebergsAndStops.stopBook.status).toBe("exchange_hidden");
    expect(allDown.programAndBreadth.nyseTickFeed.status).toBe("not_connected");
    expect(allDown.programAndBreadth.asOf).toBeNull();

    // Cover mixed ok/no-data sector cell, offExchange snapshot without events, breadth90 ok + sectorBreadth ok with null netDrift, and nasdaq100 unavailable with not_initialized sectorBreadth
    const mixedCalendar = makeSectorCalendar("2026-12-15", true);
    mixedCalendar.sectors[0]!.cells[0] = {
      above: 0,
      eligible: 10,
      members: 10,
      session: "2026-12-15",
      status: "no-data",
      value: null,
    };
    const mixed = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot(
        fullInputs({
          control: null,
          offExchangeEvents: null,
          sectorBreadth: mixedCalendar,
        })
      )
    );
    expect(mixed.programAndBreadth.status).toBe("ok");
    expect(mixed.programAndBreadth.sectorBreadth.totalSectors).toBe(3);

    const nqDown = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot({
        breadth90: null,
        breadth90Failed: true,
        control: null,
        heatmap: null,
        hedgingPressure: null,
        hedgingPressureFailed: false,
        marketContext: null,
        microstructureEvents: null,
        minutes: 60,
        now: NOW,
        offExchangeEvents: null,
        offExchangeSnapshot: null,
        orderFlowSnapshot: null,
        sectorBreadth: null,
        sectorBreadthFailed: false,
        symbol: "NQ",
        symbolSnapshot: null,
        tapeSpeed: null,
        windowEnd: NOW,
        windowStart: WINDOW_START,
      })
    );
    expect(nqDown.programAndBreadth.status).toBe("offline");

    // Pillar 2 stays partial (not offline) when only hedgingPressure is live;
    // bookFromHeatmap handles zero-total DOM and null lastOkAt cleanly.
    const hedgeOnly = DayTradingSnapshotSchema.parse(
      buildDayTradingSnapshot({
        ...fullInputs({
          heatmap: {
            ...makeHeatmap("fresh"),
            currentDom: [{ askSize: 0, bidSize: 0, p: 0, price: 6050 }],
            depth: { ...makeFreshness("depth", "fresh"), lastOkAt: null },
          },
          marketContext: null,
          symbolSnapshot: null,
        }),
      })
    );
    expect(hedgeOnly.optionsAndGamma.status).toBe("partial");
    expect(hedgeOnly.icebergsAndStops.book?.pressure).toBeNull();
    expect(hedgeOnly.icebergsAndStops.book?.at).toBe(NOW.toISOString());
  });
});
