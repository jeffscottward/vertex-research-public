// What: UI lab entries for the research lens pages (rotation matrix, sector rotation, deep value,
// congress trades, smart money, risk allocator, market context): the real workspaces with fake
// gateways.
// Used by: apps/web/src/lab/entries/index.ts.
"use client";

import {
  OWNER_RISK_CAPS,
  RiskAllocatorInputSchema,
  suggestAllocation,
} from "@darkfactory/api";
import { parseDeepValueParams } from "../../components/portal/deep-value-params.ts";
import { DeepValueWorkspace } from "../../components/portal/deep-value-workspace.tsx";
import type { IntradayPlannerGateway } from "../../components/portal/intraday-planner-client.ts";
import { MarketContextPage } from "../../components/portal/market-context-page.tsx";
import type { MarketContextGateway } from "../../components/portal/market-context-workspace.tsx";
import type { MarketFeedsGateway } from "../../components/portal/market-feeds-workspace.tsx";
import type { MarketRegimeGateway } from "../../components/portal/market-regime-section.tsx";
import { QuantLabWorkspace } from "../../components/portal/quant-lab-workspace.tsx";
import type { YieldCurveGateway } from "../../components/portal/quant-lab-yield-curve.tsx";
import type { ResearchLensesGateway } from "../../components/portal/research-lenses-client.ts";
import type { RiskAllocatorGateway } from "../../components/portal/risk-allocator-client.ts";
import { parseRiskAllocatorParams } from "../../components/portal/risk-allocator-params.ts";
import {
  type RiskAllocatorWatchlist,
  RiskAllocatorWorkspace,
} from "../../components/portal/risk-allocator-workspace.tsx";
import { parseRotationMatrixParams } from "../../components/portal/rotation-matrix-params.ts";
import { RotationMatrixWorkspace } from "../../components/portal/rotation-matrix-workspace.tsx";
import type { SectorBreadthGateway } from "../../components/portal/sector-rotation/sector-breadth-client.ts";
import type { SectorRotationGateway } from "../../components/portal/sector-rotation/sector-rotation-client.ts";
import { parseSectorRotationParams } from "../../components/portal/sector-rotation/sector-rotation-params.ts";
import { SectorRotationWorkspace } from "../../components/portal/sector-rotation/sector-rotation-workspace.tsx";
import type { CongressTradesGateway } from "../../components/portal/smart-money/congress-trades-client.ts";
import { parseCongressTradesParams } from "../../components/portal/smart-money/congress-trades-params.ts";
import { CongressTradesWorkspace } from "../../components/portal/smart-money/congress-trades-workspace.tsx";
import type { InsiderClustersGateway } from "../../components/portal/smart-money/insider-clusters-client.ts";
import { parseInsiderClustersParams } from "../../components/portal/smart-money/insider-clusters-params.ts";
import { InsiderClustersWorkspace } from "../../components/portal/smart-money/insider-clusters-workspace.tsx";
import type { SmartMoneyGateway } from "../../components/portal/smart-money/smart-money-client.ts";
import { parseSmartMoneyParams } from "../../components/portal/smart-money/smart-money-params.ts";
import { SmartMoneyWorkspace } from "../../components/portal/smart-money/smart-money-workspace.tsx";
import { ValuationScreenWorkspace } from "../../components/portal/valuation-screen-workspace.tsx";
import type { EconomicDashboardGateway } from "../../features/economic-dashboard/economic-dashboard-gateway.ts";
import { EconomicDashboardWorkspace } from "../../features/economic-dashboard/economic-dashboard-workspace.tsx";
import { parseFinvizView } from "../../features/finviz/finviz-views.ts";
import { FinvizWorkspace } from "../../features/finviz/finviz-workspace.tsx";
import { createFakeFinvizGateway } from "../../features/stock-detail/fake-gateways.ts";
import { LAB_NOW, labDaysAgo } from "../fixtures/core.ts";
import { LAB_ECONOMIC_DASHBOARD } from "../fixtures/economic-dashboard.ts"; // json-data-ignore: TS lab fixture for the dev lab gallery (fake gateway), not app data
import {
  LAB_GAPPERS,
  LAB_INTRADAY_PLAN,
  LAB_PLANNER_SERIES,
} from "../fixtures/intraday-planner.ts"; // json-data-ignore: TS lab fixture for the dev lab gallery (fake gateway), not app data
import {
  LAB_MARKET_CONTEXT,
  LAB_MARKET_REGIME,
  LAB_MARKET_VOLATILITY,
  LAB_SECTOR_UNIVERSES,
  labCongressFeed,
  labDeepValue,
  labDeepValueScore,
  labRotationMatrix,
  labSectorBreadthCalendar,
  labSectorRotationMap,
  labSmartMoneyRanking,
  labSmartMoneyUnusualActivity,
  labValuationScanGateway,
  labValuationScreenGateway,
} from "../fixtures/lenses.ts";
import { LAB_WATCHLIST } from "../fixtures/research.ts";
import type { LabEntry } from "../registry.ts";

const labEconomicDashboardGateway: EconomicDashboardGateway = {
  get: () => Promise.resolve(LAB_ECONOMIC_DASHBOARD),
};

export const labResearchLensesGateway: ResearchLensesGateway = {
  deepValue: () => Promise.resolve(labDeepValue()),
  rotationMatrix: (period) => Promise.resolve(labRotationMatrix(period)),
  score: (symbol) => Promise.resolve(labDeepValueScore(symbol)),
  week52Screen: (input) => {
    const minAbove = input?.minPctAboveLow ?? 70;
    const maxBelow = input?.maxPctBelowHigh ?? null;
    const allRows = [
      {
        asOf: "2026-11-19",
        avgVolume20: 54_200_000,
        barCount: 252,
        close: 148.6,
        high52: 152.9,
        latestVolume: 68_400_000,
        low52: 75.6,
        pctAboveLow: 96.56,
        pctBelowHigh: 2.81,
        rangePositionPct: 94.44,
        symbol: "NVDA",
      },
      {
        asOf: "2026-11-19",
        avgVolume20: 18_400_000,
        barCount: 252,
        close: 604.2,
        high52: 615.0,
        latestVolume: 22_900_000,
        low52: 340.5,
        pctAboveLow: 77.44,
        pctBelowHigh: 1.76,
        rangePositionPct: 96.07,
        symbol: "META",
      },
      {
        asOf: "2026-11-19",
        avgVolume20: 12_100_000,
        barCount: 252,
        close: 212.4,
        high52: 229.8,
        latestVolume: 15_300_000,
        low52: 118.2,
        pctAboveLow: 79.7,
        pctBelowHigh: 7.57,
        rangePositionPct: 84.41,
        symbol: "AVGO",
      },
    ];
    const rows = allRows.filter(
      (row) =>
        row.pctAboveLow >= minAbove &&
        (maxBelow === null || row.pctBelowHigh <= maxBelow)
    );
    return Promise.resolve({
      asOf: "2026-11-19",
      generatedAt: "2026-11-19T21:30:00.000Z",
      limit: input?.limit ?? 50,
      matchedCount: rows.length,
      maxPctBelowHigh: maxBelow,
      minPctAboveLow: minAbove,
      rows,
      skippedShortSeries: 1,
      sortBy: input?.sortBy ?? "volume",
      universeSize: 18,
    });
  },
};

export const labSectorBreadthGateway: SectorBreadthGateway = {
  calendar: () => Promise.resolve(labSectorBreadthCalendar()),
};

export const labSectorRotationGateway: SectorRotationGateway = {
  map: (input) => Promise.resolve(labSectorRotationMap(input)),
  universes: () => Promise.resolve(LAB_SECTOR_UNIVERSES),
};

const labFinvizGateway = createFakeFinvizGateway();

export const labCongressTradesGateway: CongressTradesGateway = {
  // Filters run on the server in production; the lab applies them to the fake feed.
  feed: ({ chamber, days, member, ticker }) => {
    const all = labCongressFeed(days);
    const keep = (row: Readonly<{ chamber: string; member: string }>) =>
      (chamber === "" || row.chamber === chamber) &&
      (member === "" || row.member === member);
    return Promise.resolve({
      ...all,
      filings: all.filings.filter(keep),
      trades: all.trades.filter(
        (row) => keep(row) && (ticker === "" || row.ticker === ticker)
      ),
    });
  },
};

/** The fake ranking sorts and filters like the server does. */
export const labSmartMoneyGateway: SmartMoneyGateway = {
  ranking: (settings) => Promise.resolve(labSmartMoneyRanking(settings)),
  unusualActivity: (ticker) =>
    Promise.resolve(labSmartMoneyUnusualActivity(ticker)),
};
const LAB_AT = "2026-11-19T21:30:00.000Z";
/** One fake cluster (fictional issuer and insiders); the lab never reads EDGAR. */
const labInsiderClustersGateway: InsiderClustersGateway = {
  clusters: ({ days }) =>
    Promise.resolve({
      clusters: [
        {
          filings: ["1", "2", "3"].map((n) => ({
            acceptedAt: LAB_AT,
            accessionNumber: `000090000${n}-26-000001`,
            owners: [
              {
                cik: `70${n}`,
                name: `Demo Insider ${n} (fake)`,
                title: "Director",
              },
            ],
            plan10b51: false,
            shares: 1000,
            url: "https://placehold.co/",
            value: 10_000,
            valueIncomplete: false,
          })),
          firstAcceptedAt: LAB_AT,
          issuerCik: "800001",
          issuerName: "Demo Widgets Inc (fake)",
          issuerSymbol: "DEMO",
          lastAcceptedAt: LAB_AT,
          persons: 3,
          shares: 3000,
          value: 30_000,
          valueIncomplete: false,
        },
      ],
      coverage: {
        incompleteDays: [],
        lastOkAt: LAB_AT,
        lastRunAt: LAB_AT,
        lastStatus: "ok",
        newestCompleteDay: "2026-11-19",
        overdue: false,
      },
      days,
      delay: "Previous business day (fake data)",
      receivedAt: LAB_AT,
      source: "Lab fixture",
    }),
};

/** Caps and suggestions are pure, local computations: the lab runs the real allocator on fake input. */
export const labRiskAllocatorGateway: RiskAllocatorGateway = {
  caps: () => Promise.resolve(OWNER_RISK_CAPS),
  suggest: (input) =>
    Promise.resolve(suggestAllocation(RiskAllocatorInputSchema.parse(input))),
};

/** Read-only fake watchlist for the risk allocator's default suggestion (first symbol: SPY). */
const labRiskAllocatorWatchlist: RiskAllocatorWatchlist = {
  list: () => Promise.resolve(LAB_WATCHLIST),
};

const labMarketContextGateway: MarketContextGateway = {
  volatility: () => Promise.resolve(LAB_MARKET_VOLATILITY),
};

const labMarketFeedsGateway: MarketFeedsGateway = {
  context: () => Promise.resolve(LAB_MARKET_CONTEXT),
};

const labMarketRegimeGateway: MarketRegimeGateway = {
  get: () => Promise.resolve(LAB_MARKET_REGIME),
};

/** Fictional Treasury yields (percent): latest, then a year earlier. */
const LAB_TREASURY: readonly (readonly [string, number, number])[] = [
  ["UST1M", 4.31, 5.52],
  ["UST3M", 4.22, 5.45],
  ["UST6M", 4.05, 5.3],
  ["UST1Y", 3.86, 5.02],
  ["UST2Y", 3.62, 4.71],
  ["UST5Y", 3.71, 4.38],
  ["UST10Y", 4.12, 4.45],
  ["UST30Y", 4.58, 4.63],
];

const labIntradayPlannerGateway: IntradayPlannerGateway = {
  gappers: () => Promise.resolve(LAB_GAPPERS),
  plan: ({ symbol }) => Promise.resolve({ ...LAB_INTRADAY_PLAN, symbol }),
  series: () => Promise.resolve(LAB_PLANNER_SERIES),
};

const labYieldCurveGateway: YieldCurveGateway = {
  macro: (from) =>
    Promise.resolve({
      from,
      series: LAB_TREASURY.map(([id, latest, yearAgo]) => ({
        firstDate: labDaysAgo(366),
        frequency: "daily",
        id,
        lastDate: labDaysAgo(1),
        name: `${id} (fake)`,
        pointCount: 2,
        points: [
          { date: labDaysAgo(366), value: yearAgo },
          { date: labDaysAgo(1), value: latest },
        ],
        source: "lab",
        unit: "percent",
        updatedAt: LAB_NOW,
      })),
    }),
};

const GROUP = "Markets & Research";

export const LENSES_LAB_ENTRIES: readonly LabEntry[] = [
  {
    group: "Strategies & Backtests",
    id: "quant-lab",
    render: () => (
      <QuantLabWorkspace
        gateway={labYieldCurveGateway}
        now={() => LAB_NOW}
        planner={labIntradayPlannerGateway}
      />
    ),
    route: "/quant-lab",
    title: "Quant lab",
  },
  {
    group: GROUP,
    id: "rotation-matrix",
    render: (params) => (
      <RotationMatrixWorkspace
        gateway={labResearchLensesGateway}
        initial={parseRotationMatrixParams(Object.fromEntries(params))}
      />
    ),
    route: "/rotation-matrix",
    title: "Rotation matrix",
  },
  {
    group: GROUP,
    id: "sector-rotation",
    render: (params) => (
      <SectorRotationWorkspace
        breadthGateway={labSectorBreadthGateway}
        gateway={labSectorRotationGateway}
        initial={parseSectorRotationParams(Object.fromEntries(params))}
      />
    ),
    route: "/sector-rotation",
    title: "Sector rotation",
  },
  {
    group: GROUP,
    id: "deep-value",
    render: (params) => (
      <DeepValueWorkspace
        gateway={labResearchLensesGateway}
        initial={parseDeepValueParams(Object.fromEntries(params))}
      />
    ),
    route: "/deep-value",
    title: "Deep value screen",
  },
  {
    group: GROUP,
    id: "valuation-screen",
    render: () => (
      <ValuationScreenWorkspace
        gateway={labValuationScreenGateway}
        scanGateway={labValuationScanGateway}
      />
    ),
    route: "/valuation-screen",
    title: "Valuation screen",
  },
  {
    group: GROUP,
    id: "finviz",
    render: (params) => (
      <FinvizWorkspace
        gateway={labFinvizGateway}
        initial={parseFinvizView(Object.fromEntries(params))}
      />
    ),
    route: "/finviz",
    title: "Finviz lists",
  },
  {
    group: GROUP,
    id: "congress-trades",
    render: (params) => (
      <CongressTradesWorkspace
        gateway={labCongressTradesGateway}
        initial={parseCongressTradesParams(Object.fromEntries(params))}
      />
    ),
    route: "/congress-trades",
    title: "Congress trades",
  },
  {
    group: GROUP,
    id: "smart-money",
    render: (params) => (
      <SmartMoneyWorkspace
        gateway={labSmartMoneyGateway}
        initial={parseSmartMoneyParams(Object.fromEntries(params))}
      />
    ),
    route: "/smart-money",
    title: "Smart money",
  },
  {
    group: GROUP,
    id: "insider-clusters",
    render: (params) => (
      <InsiderClustersWorkspace
        gateway={labInsiderClustersGateway}
        initial={parseInsiderClustersParams(Object.fromEntries(params))}
      />
    ),
    route: "/insider-clusters",
    title: "Insider cluster buys",
  },
  {
    group: GROUP,
    id: "risk-allocator",
    render: (params) => (
      <RiskAllocatorWorkspace
        gateway={labRiskAllocatorGateway}
        initial={parseRiskAllocatorParams(Object.fromEntries(params))}
        initialAsOf={labDaysAgo(0)}
        watchlist={labRiskAllocatorWatchlist}
      />
    ),
    route: "/risk-allocator",
    title: "Risk allocator",
  },
  {
    group: GROUP,
    id: "markets",
    render: () => (
      <MarketContextPage
        contextGateway={labMarketContextGateway}
        feedsGateway={labMarketFeedsGateway}
        now={() => LAB_NOW}
        regimeGateway={labMarketRegimeGateway}
      />
    ),
    route: "/markets",
    title: "Market context",
  },
  {
    group: GROUP,
    id: "macro",
    render: () => (
      <EconomicDashboardWorkspace gateway={labEconomicDashboardGateway} />
    ),
    route: "/macro",
    title: "Economic dashboard",
  },
];
