// What: UI lab entries for Markets & Research: research chat, dossiers, watchlist, price alerts,
// news, baskets, pick lists, flow, plays and papers. Each renders the real page body with fake gateways.
// Used by: apps/web/src/lab/entries/index.ts.
"use client";

import { PageHeader } from "@darkfactory/ui";

import type { PapersGateway } from "../../components/portal/agent-ops-client.tsx";
import { BasketWatchlistSection } from "../../components/portal/basket-watchlist-section.tsx";
import type { BasketGateway } from "../../components/portal/baskets-client.ts";
import { BasketsWorkspace } from "../../components/portal/baskets-workspace.tsx";
import type { DayTradingSnapshot } from "@darkfactory/api";
import { CalendarWorkspace } from "../../components/portal/calendar-workspace.tsx";
import {
  type DayTradingGateway,
  DayTradingWorkspace,
} from "../../components/portal/day-trading/day-trading-workspace.tsx";
import {
  type FlowGateway,
  FlowWorkspace,
} from "../../components/portal/flow/flow-workspace.tsx";
import type { MarketDataGateway } from "../../components/portal/market-data-client.ts";
import type { MarketFeedsGateway } from "../../components/portal/market-feeds-workspace.tsx";
import type { MarketNewsGateway } from "../../components/portal/market-news-client.ts";
import { MarketNewsWorkspace } from "../../components/portal/market-news-workspace.tsx";
import { PapersWorkspace } from "../../components/portal/papers-workspace.tsx";
import type { PickListGateway } from "../../components/portal/pick-lists/pick-lists-client.ts";
import { PickListsWorkspace } from "../../components/portal/pick-lists/pick-lists-workspace.tsx";
import {
  type PlaysGateway,
  PlaysWorkspace,
} from "../../components/portal/plays-workspace.tsx";
import type { PortfolioMonitorGateway } from "../../components/portal/portfolio-monitor-client.ts";
import type { PriceAlertsGateway } from "../../components/portal/price-alerts-client.ts";
import { PriceAlertsWorkspace } from "../../components/portal/price-alerts-workspace.tsx";
import {
  ResearchReportDetail,
  ResearchReportsCatalog,
  type ResearchReportsGateway,
} from "../../components/portal/research-reports.tsx";
import {
  type ResearchScreenGateway,
  ResearchScreenWorkspace,
} from "../../components/portal/research-screen.tsx";
import type { WatchlistGateway } from "../../components/portal/watchlist-client.ts";
import { WatchlistWorkspace } from "../../components/portal/watchlist-workspace.tsx";
import {
  createResearchReadScope,
  ResearchReadScopeProvider,
} from "../../components/research/read-scope.tsx";
import type { ExperienceResearchChatPort } from "../../features/experience/ports.ts";
import { ResearchWorkspace } from "../../features/experience/research.tsx";
import {
  createUnavailableExperienceServices,
  ExperienceProvider,
} from "../../features/experience/shared.tsx";
import { labReadOnly } from "../fixtures/core.ts";
import {
  labFlowControl,
  labFlowFailedBreaks,
  labFlowHedgingPressure,
  labFlowLiquidityHeatmap,
  labFlowLiveDomStream,
  labFlowOffExchangeLevels,
  labFlowOptionBubbles,
  labFlowPutCallRatio,
  labFlowSnapshot,
  labFlowStrikeHeatmap,
  labFlowTapeSpeed,
  labFlowTradeBubbles,
} from "../fixtures/flow.ts"; // json-data-ignore: TS lab fixture for the dev lab gallery (fake gateway), not app data
import { LAB_MARKET_CONTEXT } from "../fixtures/lenses.ts";
import { labBarsOutput } from "../fixtures/market.ts";
import {
  labPortfolioMonitorSnapshot,
  labWallClock,
} from "../fixtures/overview.ts";
import {
  LAB_BASKETS,
  LAB_PAPERS,
  LAB_PICK_LIST_PROPOSAL,
  LAB_PICK_LISTS,
  LAB_PRICE_ALERTS,
  LAB_RESEARCH_DEFAULT_REPORT,
  LAB_RESEARCH_REPORTS,
  LAB_RESEARCH_ROSTER,
  LAB_RESEARCH_SCOPE,
  LAB_RESEARCH_SCREEN,
  LAB_RESEARCH_THREAD_ID,
  LAB_RESEARCH_THREAD_PAGE,
  LAB_WATCHLIST,
  labBasketValuation,
  labMarketNews,
  labPickListScreen,
  labResearchDataset,
  labResearchTechnicals,
  labResearchTranscript,
} from "../fixtures/research.ts";
import { readLabSymbol } from "../params.ts";
import type { LabEntry } from "../registry.ts";

const GROUP = "Markets & Research";

const labResearchChatPort: ExperienceResearchChatPort = {
  appendResponse: labReadOnly,
  approveAndRequestDebateStep: labReadOnly,
  approveAndRequestNativeEvidence: labReadOnly,
  approveAndRequestResponse: labReadOnly,
  createThread: labReadOnly,
  listMessages: labReadOnly,
  listThreads: () => Promise.resolve(LAB_RESEARCH_THREAD_PAGE),
  prepareDebateStep: labReadOnly,
  prepareNativeEvidence: labReadOnly,
  prepareResponse: labReadOnly,
  readDebateRun: labReadOnly,
  readResponse: labReadOnly,
  readResponseContent: labReadOnly,
  readThread: labReadOnly,
  readTranscriptPage: (input) =>
    Promise.resolve(labResearchTranscript(input.threadId)),
  roster: () => Promise.resolve(LAB_RESEARCH_ROSTER),
  sendMessage: labReadOnly,
};

const labResearchServices = {
  ...createUnavailableExperienceServices(),
  reads: {
    ...createUnavailableExperienceServices().reads,
    scopes: () => Promise.resolve([LAB_RESEARCH_SCOPE]),
  },
  researchChat: labResearchChatPort,
};

const labResearchReportsGateway: ResearchReportsGateway = {
  dataset: (reportId, dataset) =>
    Promise.resolve(labResearchDataset(reportId, dataset)),
  list: () => Promise.resolve(LAB_RESEARCH_REPORTS),
  technicals: (reportId) => Promise.resolve(labResearchTechnicals(reportId)),
};

const labResearchScreenGateway: ResearchScreenGateway = {
  status: () => Promise.resolve(LAB_RESEARCH_SCREEN),
};

const labWatchlistGateway: WatchlistGateway = {
  add: labReadOnly,
  list: () => Promise.resolve(LAB_WATCHLIST),
  remove: labReadOnly,
  update: labReadOnly,
};

const labBasketGateway: BasketGateway = {
  create: labReadOnly,
  list: () => Promise.resolve(LAB_BASKETS),
  remove: labReadOnly,
  update: labReadOnly,
  valuation: (id) => Promise.resolve(labBasketValuation(id)),
};

const labPriceAlertsGateway: PriceAlertsGateway = {
  check: labReadOnly,
  create: labReadOnly,
  list: () => Promise.resolve(LAB_PRICE_ALERTS),
  remove: labReadOnly,
};

const labMarketNewsGateway: MarketNewsGateway = {
  watchlist: (hours) => Promise.resolve(labMarketNews(hours)),
};

const labMarketFeedsGateway: MarketFeedsGateway = {
  context: () => Promise.resolve(LAB_MARKET_CONTEXT),
};

const labWatchlistMarketData: MarketDataGateway = {
  bars: (input) => Promise.resolve(labBarsOutput(input)),
};

const labWatchlistPortfolio: PortfolioMonitorGateway = {
  snapshot: () => Promise.resolve(labPortfolioMonitorSnapshot(labWallClock())),
};

const labPickListGateway: PickListGateway = {
  import: labReadOnly,
  list: () => Promise.resolve(LAB_PICK_LISTS),
  proposal: () => Promise.resolve(LAB_PICK_LIST_PROPOSAL),
  screen: (id) => Promise.resolve(labPickListScreen(id)),
  syncBucket: labReadOnly,
};

const labPapersGateway: PapersGateway = {
  add: labReadOnly,
  addFromArxiv: labReadOnly,
  list: () => Promise.resolve(LAB_PAPERS),
  update: labReadOnly,
};

const labFlowGateway: FlowGateway = {
  control: ({ group }) => Promise.resolve(labFlowControl(group)),
  failedBreaks: () => Promise.resolve(labFlowFailedBreaks()),
  hedgingPressure: ({ symbol }) =>
    Promise.resolve(labFlowHedgingPressure(symbol)),
  liquidityHeatmap: ({ minutes, symbol }) =>
    Promise.resolve(labFlowLiquidityHeatmap(symbol, minutes)),
  liveDomStream: ({ since, symbol, windowSeconds }, options) =>
    Promise.resolve(
      labFlowLiveDomStream(
        symbol,
        windowSeconds,
        since ?? null,
        options?.signal
      )
    ),
  offExchangeLevels: ({ range }) =>
    Promise.resolve(labFlowOffExchangeLevels(range)),
  optionBubbles: ({ minPremiumUsd, symbol }) =>
    Promise.resolve(labFlowOptionBubbles(symbol, minPremiumUsd)),
  putCallRatio: ({ symbol }) => Promise.resolve(labFlowPutCallRatio(symbol)),
  snapshot: ({ minutes, symbol }) =>
    Promise.resolve(labFlowSnapshot(symbol, minutes)),
  strikeHeatmap: ({ bucketMinutes, symbol }) =>
    Promise.resolve(labFlowStrikeHeatmap(symbol, bucketMinutes)),
  tapeSpeed: ({ minutes, symbol }) =>
    Promise.resolve(labFlowTapeSpeed(symbol, minutes)),
  tradeBubbles: ({ minutes, symbol }) =>
    Promise.resolve(labFlowTradeBubbles(symbol, minutes)),
};

const LAB_DAY_TRADING_SNAPSHOT: DayTradingSnapshot = {
  algosAndTape: {
    confluence: {
      bearish: 1,
      bullish: 3,
      factors: [],
      known: 4,
      label: "Fictional lab sample: bullish lean",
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
    limitationNote:
      "Fictional lab fixture: exchange feeds do not tag fills as algorithmic or human.",
    orderFlow: {
      delta: 185_000,
      deltaRatio: 0.19,
      largePrints: 16,
      lastPrice: 605.4,
      volume: 970_000,
      vwap: 602.1,
      vwapDisplacementPct: 0.548,
    },
    orderFlowSymbol: "SPY",
    pairedFuture: "ES",
    scope: "index_group",
    sourceLabel: "ES tape speed and SPY intraday order flow (lab fixture)",
    status: "ok",
    tapeFreshness: {
      ageSeconds: 8,
      lastOkAt: "2026-12-16T15:30:00.000Z",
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
          contracts: 210,
          multiple: 4.2,
          peakTrades: 76,
          seconds: 4,
          start: "2026-12-16T15:24:00.000Z",
        },
      ],
      status: "ok",
    },
  },
  generatedAt: "2026-12-16T15:30:00.000Z",
  group: "sp500",
  icebergsAndStops: {
    activeIcebergs: [
      {
        detectionMethod: "l2_tape_inferred",
        displayedSize: 12,
        estimatedRemaining: 64,
        exhaustionProb: 0.28,
        filledVolume: 140,
        firstSeenAt: "2026-12-16T14:40:00.000Z",
        lambdaRate: 1.2,
        lastSeenAt: "2026-12-16T15:29:00.000Z",
        medianDisplayedSize: 10,
        ofi: 0.35,
        price: 6050,
        refillCount: 5,
        refillRate: 0.7,
        side: "bid",
        status: "active",
        survivalModel: "lognormal_prior",
        tickIndex: 24_200,
        tradedToDisplayedRatio: 11.6,
        zone: "intact",
      },
    ],
    book: {
      askSize: 820,
      at: "2026-12-16T15:30:00.000Z",
      bestAsk: 6050.25,
      bestBid: 6050,
      bidSize: 1180,
      levels: 10,
      pressure: 0.18,
    },
    depthFreshness: {
      ageSeconds: 6,
      lastOkAt: "2026-12-16T15:30:00.000Z",
      lastStatus: "ok",
      message: null,
      sessionOpen: true,
      source: "depth",
      state: "fresh",
    },
    exhaustedIcebergs: [],
    limitationNote:
      "Fictional lab fixture: exchanges do not publish resting stop-order books.",
    pairedFuture: "ES",
    recentEvents: [
      {
        at: "2026-12-16T15:26:00.000Z",
        detail: "Lab bid absorption near 6050",
        direction: "bullish",
        kind: "absorption",
        premium: null,
        price: 6050,
        size: 110,
      },
    ],
    scope: "paired_future",
    sourceLabel: "CME ES L2 book snapshots and microstructure events (lab)",
    status: "ok",
    stopBook: {
      note: "Exchange resting stop-order books are private.",
      status: "exchange_hidden",
    },
    topWalls: [
      {
        columnsPresent: 18,
        persistencePct: 86,
        price: 6050,
        side: "bid",
        size: 220,
      },
    ],
  },
  minutes: 60,
  optionsAndGamma: {
    etfZeroDte: {
      asOf: "2026-12-16T15:30:00.000Z",
      fadeNote: "Fictional lab note: positive gamma near 605",
      netChex: 110_000,
      netVex: 220_000,
      spot: 605.4,
      stale: false,
      ticker: "SPY",
      zeroDte: {
        callWall: 608,
        expiry: "2026-12-16",
        flip: 603,
        netGex: 140_000,
        putWall: 600,
      },
    },
    gex: {
      at: "2026-12-16T15:30:00.000Z",
      basis: 0,
      ivRegime: "contango",
      levels: {
        callWall: 610,
        flip: 602,
        kingNode: 605,
        maxPain: 604,
        putWall: 598,
      },
      netDex: 1_800_000,
      regime: "positive",
      spot: 605.4,
      symbolLevels: null,
      ticker: "SPY",
      totalGex: 3_600_000,
      zeroDteShare: 0.56,
    },
    gexFreshness: {
      ageSeconds: 18,
      lastOkAt: "2026-12-16T15:30:00.000Z",
      lastStatus: "ok",
      message: null,
      sessionOpen: true,
      source: "gex",
      state: "fresh",
    },
    hedgingPressure: {
      asOf: "2026-12-16T15:30:00.000Z",
      callNotional: 145_000_000,
      grossNotional: 215_000_000,
      netNotional: 75_000_000,
      putNotional: -70_000_000,
      reason: null,
      session: "2026-12-16",
      signedPrints: 380,
      status: "ok",
      unreadGapRanges: 0,
    },
    limitationNote:
      "Fictional lab fixture: ETF 0DTE levels are shown in SPY ETF price scale.",
    optionsFlow: {
      askSidePremium: 7_200_000,
      bearishPremium: 2_900_000,
      bidSidePremium: 2_600_000,
      blockPremium: 3_100_000,
      blocks: 11,
      bullishPremium: 8_900_000,
      callPremium: 9_600_000,
      oiFlagsNotReported: 1,
      openingPremiumShare: 0.42,
      otmPremiumShare: 0.6,
      putCallPremiumRatio: 0.46,
      putPremium: 4_400_000,
      sweepPremium: 5_800_000,
      sweeps: 26,
      ticker: "SPY",
      topPrints: [],
      trades: 185,
      unusual: 14,
      volumeOverOi: 9,
      zeroDtePremiumShare: 0.58,
    },
    optionsFreshness: {
      ageSeconds: 14,
      lastOkAt: "2026-12-16T15:30:00.000Z",
      lastStatus: "ok",
      message: null,
      sessionOpen: true,
      source: "options",
      state: "fresh",
    },
    optionsTicker: "SPY",
    scope: "symbol",
    sourceLabel: "SPY GEX, options sweeps/blocks, and 0DTE context (lab)",
    status: "ok",
  },
  pairedEtf: "SPY",
  pairedFuture: "ES",
  programAndBreadth: {
    asOf: "2026-12-16T15:30:00.000Z",
    breadth90: {
      adv: 2050,
      advPct: 72.1,
      decl: 790,
      dvol: 410_000_000,
      final: false,
      recentEvents: [
        {
          date: "2026-12-15",
          detail: "FIRED (major): 90.8% up-vol, 86.1% adv",
          kind: "FIRED",
          tier: "major",
        },
      ],
      sessionDate: "2026-12-16",
      sourceAsOf: "2026-12-16 10:25 ET",
      state: "FIRED",
      status: "ok",
      upPct: 81.2,
      uvol: 1_780_000_000,
    },
    limitationNote:
      "Fictional lab fixture: live NYSE $TICK / $ADD stream is not connected.",
    netDrift: {
      callMinusPutUsd: 42_000_000,
      netCallPremiumUsd: 76_000_000,
      netPutPremiumUsd: 34_000_000,
      ticker: "SPX",
    },
    nyseTickFeed: {
      note: "Live NYSE $TICK / $ADD intraday tick stream is not connected in Vertex.",
      status: "not_connected",
    },
    offExchange: {
      recentPrints: [],
      share: 0.38,
      status: "ok",
      symbol: "SPY",
    },
    scope: "market_wide",
    sectorBreadth: {
      asOf: "2026-12-15",
      avgAbove20dPct: 61.4,
      freshness: "current",
      laggard: { name: "Utilities", pct: 32, symbol: "XLU" },
      leader: { name: "Technology", pct: 84, symbol: "XLK" },
      sectorsAboveHalf: 8,
      status: "ok",
      totalSectors: 11,
    },
    sourceLabel: "NYSE Breadth-90, index net drift, and GICS sector breadth",
    status: "ok",
  },
  researchOnlyNote:
    "Research context only. No orders, no share positions, no arming, and no risk changes. Any trade structure uses defined-risk options only.",
  schemaVersion: "day-trading-snapshot.v1",
  summary: { offlinePillars: 0, partialPillars: 0, readyPillars: 4 },
  symbol: "SPY",
  windowEnd: "2026-12-16T15:30:00.000Z",
  windowStart: "2026-12-16T14:30:00.000Z",
};

const labDayTradingGateway: DayTradingGateway = {
  snapshot: ({ minutes, symbol }) =>
    Promise.resolve({ ...LAB_DAY_TRADING_SNAPSHOT, minutes, symbol }),
};

const labPlaysGateway: PlaysGateway = {
  list: () =>
    Promise.resolve({
      plays: [
        {
          createdAt: "2026-01-02T12:00:00.000Z",
          definedRisk: true,
          exitRule: "Close at 50% loss or 3 days before the front expiry",
          id: "mockx-cal-50",
          legs: [
            {
              expiry: "2099-12-18",
              quantity: 1,
              right: "call",
              side: "sell",
              strike: 50,
            },
            {
              expiry: "2100-01-15",
              quantity: 1,
              right: "call",
              side: "buy",
              strike: 50,
            },
          ],
          maxLossUsd: 300,
          notes: null,
          sourceUrl: null,
          status: "idea",
          structure: "call calendar",
          thesis: "Fictional lab example: range-bound into earnings",
          ticker: "MOCKX",
          trigger: "MOCKX trades near 50",
          updatedAt: "2026-01-02T12:00:00.000Z",
        },
      ],
    }),
};

export const RESEARCH_LAB_ENTRIES: readonly LabEntry[] = [
  {
    group: GROUP,
    id: "research",
    render: () => (
      <ResearchReadScopeProvider scope={createResearchReadScope()}>
        <ExperienceProvider services={labResearchServices}>
          <ResearchWorkspace initialThreadId={LAB_RESEARCH_THREAD_ID} />
        </ExperienceProvider>
      </ResearchReadScopeProvider>
    ),
    route: "/research",
    title: "Research",
  },
  {
    group: GROUP,
    id: "research-reports",
    render: () => (
      <ResearchReportsCatalog gateway={labResearchReportsGateway} />
    ),
    route: "/research/reports",
    title: "Research dossiers",
  },
  {
    group: GROUP,
    id: "research-report",
    render: (params) => (
      <ResearchReportDetail
        gateway={labResearchReportsGateway}
        initialTab={params.get("tab") ?? undefined}
        reportId={readLabSymbol(params, LAB_RESEARCH_DEFAULT_REPORT, "id")}
      />
    ),
    route: "/research/reports/[reportId]",
    title: "Research dossier",
  },
  {
    group: GROUP,
    id: "research-screen",
    render: () => (
      <ResearchScreenWorkspace gateway={labResearchScreenGateway} />
    ),
    route: "/research/screen",
    title: "Research screen",
  },
  {
    group: GROUP,
    id: "watchlist",
    render: () => (
      <div className="space-y-8">
        <PageHeader title="Watchlist" />
        <BasketWatchlistSection gateway={labBasketGateway} />
        <WatchlistWorkspace
          gateway={labWatchlistGateway}
          marketData={labWatchlistMarketData}
          operator
          portfolio={labWatchlistPortfolio}
        />
      </div>
    ),
    route: "/watchlist",
    title: "Watchlist",
  },
  {
    group: GROUP,
    id: "price-alerts",
    render: () => (
      <div className="space-y-8">
        <PageHeader title="Price alerts" />
        <PriceAlertsWorkspace gateway={labPriceAlertsGateway} />
      </div>
    ),
    route: "/price-alerts",
    title: "Price alerts",
  },
  {
    group: GROUP,
    id: "news",
    render: (params) => (
      <MarketNewsWorkspace
        gateway={labMarketNewsGateway}
        initialDays={params.get("days") ?? ""}
      />
    ),
    route: "/news",
    title: "News monitor",
  },
  {
    group: GROUP,
    id: "calendar",
    render: () => (
      <CalendarWorkspace
        contextGateway={labMarketFeedsGateway}
        newsGateway={labMarketNewsGateway}
      />
    ),
    route: "/calendar",
    title: "Calendar",
  },
  {
    group: GROUP,
    id: "baskets",
    render: (params) => (
      <div className="space-y-8">
        <BasketsWorkspace
          gateway={labBasketGateway}
          initialBasket={params.get("basket") ?? params.get("symbol")}
        />
      </div>
    ),
    route: "/baskets",
    title: "Baskets",
  },
  {
    group: GROUP,
    id: "pick-lists",
    render: () => (
      <div className="space-y-8">
        <PageHeader title="Pick lists" />
        <PickListsWorkspace gateway={labPickListGateway} />
      </div>
    ),
    route: "/pick-lists",
    title: "Pick lists",
  },
  {
    group: GROUP,
    id: "flow",
    render: () => (
      <div className="space-y-8">
        <PageHeader title="Flow" />
        <FlowWorkspace gateway={labFlowGateway} />
      </div>
    ),
    route: "/flow",
    title: "Flow",
  },
  {
    group: GROUP,
    id: "day-trading",
    render: () => <DayTradingWorkspace gateway={labDayTradingGateway} />,
    route: "/day-trading",
    title: "Day trading",
  },
  {
    group: GROUP,
    id: "plays",
    render: () => (
      <div className="space-y-8">
        <PageHeader title="Plays" />
        <PlaysWorkspace gateway={labPlaysGateway} />
      </div>
    ),
    route: "/plays",
    title: "Plays",
  },
  {
    group: GROUP,
    id: "papers",
    render: (params) => (
      <div className="space-y-8">
        <PapersWorkspace
          gateway={labPapersGateway}
          initialStatus={params.get("status")}
        />
      </div>
    ),
    route: "/papers",
    title: "Papers",
  },
];
