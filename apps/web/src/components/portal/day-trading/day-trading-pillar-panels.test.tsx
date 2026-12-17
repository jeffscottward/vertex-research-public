// @vitest-environment jsdom
import type { DayTradingSnapshot } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  AlgosTapePanel,
  IcebergsStopsPanel,
  OptionsGammaPanel,
  ProgramBreadthPanel,
} from "./day-trading-pillar-panels.tsx";

const NOW = "2026-12-16T15:30:00.000Z";
const START = "2026-12-16T14:30:00.000Z";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

const fullSnapshot = (): DayTradingSnapshot => ({
  algosAndTape: {
    confluence: {
      bearish: 1,
      bullish: 3,
      factors: [],
      known: 4,
      label: "Signals lean bullish",
      summary: "agree_bullish",
    },
    control: {
      agreementState: "agree",
      futuresState: "buyers",
      levels: {
        previousClose: 601,
        sessionHigh: 607,
        sessionLow: 599,
        sessionOpen: 602,
        source: "one_minute_closes",
        ticker: "SPY",
      },
      optionsState: "buyers",
      sessionEvent: null,
      sessionOpen: true,
    },
    limitationNote: "Algo proxy note.",
    orderFlow: {
      delta: 420_000,
      deltaRatio: 0.21,
      largePrints: 24,
      lastPrice: 606,
      volume: 2_000_000,
      vwap: 600,
      vwapDisplacementPct: 1,
    },
    orderFlowSymbol: "SPY",
    pairedFuture: "ES",
    scope: "index_group",
    sourceLabel: "ES tape speed and SPY flow",
    status: "ok",
    tapeFreshness: {
      ageSeconds: 10,
      lastOkAt: NOW,
      lastStatus: "ok",
      message: null,
      sessionOpen: true,
      source: "ticks",
      state: "fresh",
    },
    tapeSpeed: {
      burstCount: 3,
      contract: "ESZ6",
      coveredSeconds: 3600,
      evaluatedSeconds: 3500,
      recentBursts: [
        {
          baseline: 18,
          contracts: 240,
          multiple: 4.5,
          peakTrades: 82,
          seconds: 4,
          start: NOW,
        },
        {
          baseline: 0,
          contracts: 40,
          multiple: null,
          peakTrades: 10,
          seconds: 2,
          start: START,
        },
      ],
      status: "ok",
    },
  },
  generatedAt: NOW,
  group: "sp500",
  icebergsAndStops: {
    activeIcebergs: [
      {
        detectionMethod: "l2_tape_inferred",
        displayedSize: 12,
        estimatedRemaining: 80,
        exhaustionProb: 0.25,
        filledVolume: 140,
        firstSeenAt: START,
        lambdaRate: 1.4,
        lastSeenAt: NOW,
        medianDisplayedSize: 10,
        ofi: 0.42,
        price: 6050,
        refillCount: 6,
        refillRate: 0.8,
        side: "bid",
        status: "active",
        survivalModel: "lognormal_prior",
        tickIndex: 24_200,
        tradedToDisplayedRatio: 11.6,
        zone: "intact",
      },
    ],
    book: {
      askSize: 900,
      at: NOW,
      bestAsk: 6050.25,
      bestBid: 6050,
      bidSize: 1350,
      levels: 10,
      pressure: 0.2,
    },
    depthFreshness: {
      ageSeconds: 8,
      lastOkAt: NOW,
      lastStatus: "ok",
      message: null,
      sessionOpen: true,
      source: "depth",
      state: "fresh",
    },
    exhaustedIcebergs: [],
    limitationNote: "Stop book note.",
    pairedFuture: "ES",
    recentEvents: [
      {
        at: NOW,
        detail: "Bid absorption at 6050",
        direction: "bullish",
        kind: "absorption",
        premium: null,
        price: 6050,
        size: 120,
      },
    ],
    scope: "paired_future",
    sourceLabel: "CME ES L2 book",
    status: "ok",
    stopBook: {
      note: "Exchange stop books are private.",
      status: "exchange_hidden",
    },
    topWalls: [
      {
        columnsPresent: 18,
        persistencePct: 85,
        price: 6050,
        side: "bid",
        size: 240,
      },
    ],
  },
  minutes: 60,
  optionsAndGamma: {
    etfZeroDte: {
      asOf: NOW,
      fadeNote: "Pinning near 605",
      netChex: 100_000,
      netVex: 200_000,
      spot: 605,
      stale: false,
      ticker: "SPY",
      zeroDte: {
        callWall: 608,
        expiry: "2026-12-16",
        flip: 603,
        netGex: 150_000,
        putWall: 600,
      },
    },
    gex: {
      at: NOW,
      basis: 0,
      ivRegime: "contango",
      levels: {
        callWall: 610,
        flip: 602,
        kingNode: 605,
        maxPain: 604,
        putWall: 598,
      },
      netDex: 2_000_000,
      regime: "positive",
      spot: 605,
      symbolLevels: null,
      ticker: "SPY",
      totalGex: 4_000_000,
      zeroDteShare: 0.55,
    },
    gexFreshness: {
      ageSeconds: 20,
      lastOkAt: NOW,
      lastStatus: "ok",
      message: null,
      sessionOpen: true,
      source: "gex",
      state: "fresh",
    },
    hedgingPressure: {
      asOf: NOW,
      callNotional: 180_000_000,
      grossNotional: 260_000_000,
      netNotional: 100_000_000,
      putNotional: -80_000_000,
      reason: null,
      session: "2026-12-16",
      signedPrints: 450,
      status: "ok",
      unreadGapRanges: 2,
    },
    limitationNote: "Options note.",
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
      ticker: "SPY",
      topPrints: [],
      trades: 210,
      unusual: 18,
      volumeOverOi: 11,
      zeroDtePremiumShare: 0.61,
    },
    optionsFreshness: {
      ageSeconds: 15,
      lastOkAt: NOW,
      lastStatus: "ok",
      message: null,
      sessionOpen: true,
      source: "options",
      state: "fresh",
    },
    optionsTicker: "SPY",
    scope: "symbol",
    sourceLabel: "SPY GEX and options flow",
    status: "ok",
  },
  pairedEtf: "SPY",
  pairedFuture: "ES",
  programAndBreadth: {
    asOf: NOW,
    breadth90: {
      adv: 2100,
      advPct: 74.5,
      decl: 720,
      dvol: 420_000_000,
      final: false,
      recentEvents: [
        {
          date: "2026-12-15",
          detail: "FIRED (major): 91.2% up-vol",
          kind: "FIRED",
          tier: "major",
        },
      ],
      sessionDate: "2026-12-16",
      sourceAsOf: "2026-12-16 10:25 ET",
      state: "FIRED",
      status: "ok",
      upPct: 82.4,
      uvol: 1_960_000_000,
    },
    limitationNote: "Breadth limitation note.",
    netDrift: {
      callMinusPutUsd: 48_000_000,
      netCallPremiumUsd: 82_000_000,
      netPutPremiumUsd: 34_000_000,
      ticker: "SPX",
    },
    nyseTickFeed: {
      note: "Live NYSE $TICK / $ADD stream is not connected.",
      status: "not_connected",
    },
    offExchange: {
      recentPrints: [
        {
          at: NOW,
          detail: "FINRA TRF dark print",
          direction: "neutral",
          kind: "off_exchange_print",
          premium: null,
          price: 605.1,
          size: 50_000,
        },
      ],
      share: 0.39,
      status: "ok",
      symbol: "SPY",
    },
    scope: "market_wide",
    sectorBreadth: {
      asOf: "2026-12-15",
      avgAbove20dPct: 62.5,
      freshness: "current",
      laggard: { name: "Utilities", pct: 30, symbol: "XLU" },
      leader: { name: "Technology", pct: 85, symbol: "XLK" },
      sectorsAboveHalf: 8,
      status: "ok",
      totalSectors: 11,
    },
    sourceLabel: "NYSE Breadth-90 and sector breadth",
    status: "ok",
  },
  researchOnlyNote:
    "Research context only. No orders, no share positions, no arming, and no risk changes. Any trade structure uses defined-risk options only.",
  schemaVersion: "day-trading-snapshot.v1",
  summary: { offlinePillars: 0, partialPillars: 0, readyPillars: 4 },
  symbol: "SPY",
  windowEnd: NOW,
  windowStart: START,
});

describe("day-trading pillar panels", () => {
  it("renders all 4 populated pillar panels with tables, metrics, and limitation notes", async () => {
    const snap = fullSnapshot();
    const container = await render(
      <div>
        <IcebergsStopsPanel pillar={snap.icebergsAndStops} />
        <OptionsGammaPanel pillar={snap.optionsAndGamma} />
        <AlgosTapePanel pillar={snap.algosAndTape} />
        <ProgramBreadthPanel pillar={snap.programAndBreadth} />
      </div>
    );
    const text = container.textContent ?? "";
    expect(text).toContain("Icebergs & Stops");
    expect(text).toContain("Exchange hidden");
    expect(text).toContain("6,050.00");
    expect(text).toContain("Options Flow & 0DTE Gamma");
    expect(text).toContain("+$100M");
    expect(text).toContain("(2 gap)");
    expect(text).toContain("Pinning near 605");
    expect(text).toContain("Price-Change Algos & Tape Regime");
    expect(text).toContain("SPY session");
    expect(text).toContain("4.5x");
    expect(text).toContain("Signals lean bullish");
    expect(text).toContain("Program Buying & Breadth Waves");
    expect(text).toContain("Not connected");
    expect(text).toContain("8/11 sectors");
    expect(text).toContain("FINRA TRF dark print");
  });

  it("renders empty, stale, null, and unavailable states across all 4 panels cleanly", async () => {
    const snap = fullSnapshot();
    const container = await render(
      <div>
        <IcebergsStopsPanel
          pillar={{
            ...snap.icebergsAndStops,
            activeIcebergs: [],
            book: null,
            depthFreshness: null,
            recentEvents: [],
            status: "offline",
            topWalls: [],
          }}
        />
        <OptionsGammaPanel
          pillar={{
            ...snap.optionsAndGamma,
            etfZeroDte: null,
            gex: null,
            gexFreshness: null,
            hedgingPressure: {
              ...snap.optionsAndGamma.hedgingPressure,
              reason: "Not collected for QQQ.",
              status: "not_collected",
            },
            optionsFlow: null,
            optionsFreshness: null,
            status: "partial",
          }}
        />
        <OptionsGammaPanel
          pillar={{
            ...snap.optionsAndGamma,
            etfZeroDte: {
              ...snap.optionsAndGamma.etfZeroDte!,
              fadeNote: null,
              stale: true,
              zeroDte: null,
            },
            hedgingPressure: {
              ...snap.optionsAndGamma.hedgingPressure,
              callNotional: null,
              netNotional: null,
              putNotional: null,
              status: "ok",
              unreadGapRanges: 0,
            },
            optionsFlow: {
              ...snap.optionsAndGamma.optionsFlow!,
              zeroDtePremiumShare: null,
            },
          }}
        />
        <OptionsGammaPanel
          pillar={{
            ...snap.optionsAndGamma,
            etfZeroDte: {
              ...snap.optionsAndGamma.etfZeroDte!,
              zeroDte: {
                callWall: null,
                expiry: null,
                flip: null,
                netGex: null,
                putWall: null,
              },
            },
          }}
        />
        <AlgosTapePanel
          pillar={{
            ...snap.algosAndTape,
            confluence: null,
            control: null,
            orderFlow: null,
            status: "offline",
            tapeFreshness: null,
            tapeSpeed: {
              burstCount: 0,
              contract: null,
              coveredSeconds: 0,
              evaluatedSeconds: 0,
              recentBursts: [],
              status: "empty",
            },
          }}
        />
        <ProgramBreadthPanel
          pillar={{
            ...snap.programAndBreadth,
            asOf: null,
            breadth90: {
              adv: null,
              advPct: null,
              decl: null,
              dvol: null,
              final: true,
              recentEvents: [],
              sessionDate: null,
              sourceAsOf: null,
              state: null,
              status: "offline",
              upPct: null,
              uvol: null,
            },
            netDrift: null,
            offExchange: {
              recentPrints: [],
              share: null,
              status: "not_collected",
              symbol: "QQQ",
            },
            sectorBreadth: {
              asOf: null,
              avgAbove20dPct: null,
              freshness: null,
              laggard: null,
              leader: null,
              sectorsAboveHalf: 0,
              status: "not_initialized",
              totalSectors: 0,
            },
            status: "offline",
          }}
        />
        <ProgramBreadthPanel
          pillar={{
            ...snap.programAndBreadth,
            breadth90: { ...snap.programAndBreadth.breadth90, final: true },
            sectorBreadth: {
              ...snap.programAndBreadth.sectorBreadth,
              laggard: null,
              leader: null,
            },
          }}
        />
      </div>
    );
    const text = container.textContent ?? "";
    expect(text).toContain("No active icebergs detected");
    expect(text).toContain("Not collected for QQQ.");
    expect(text).toContain("ETF 0DTE market-context feed is not configured");
    expect(text).toContain("No 0DTE expiry breakdown reported");
    expect(text).toContain("No tape velocity bursts detected");
    expect(text).toContain("No breadth timestamp stored");
    expect(text).toContain("No recent 90% thrust events recorded.");
    expect(text).toContain("currently not initialized");
  });
});
