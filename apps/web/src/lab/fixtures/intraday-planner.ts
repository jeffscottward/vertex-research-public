// What: UI lab fixtures for the Quant lab intraday views: a session plan and a gapper list.
// Fictional and deterministic.
// Used by: apps/web/src/lab/entries/lenses.tsx.
import {
  GAP_BUCKETS,
  type Gapper,
  type InstantBacktestSeriesListOutput,
  type IntradayPlannerGappersOutput,
  type IntradayPlannerPlanOutput,
  ORB_FILTERS,
  type PlannerRate,
} from "@darkfactory/api";

import { LAB_NOW } from "./core.ts";

const FETCHED_AT = LAB_NOW.toISOString();
export const LAB_PLANNER_SERIES: InstantBacktestSeriesListOutput = {
  series: ["AAPL", "QQQ", "SPY"].map((symbol) => ({
    barCount: 1255,
    firstT: Date.parse("2021-10-29"),
    importedAt: FETCHED_AT,
    lastT: Date.parse("2026-10-29"),
    source: "Demo daily bars (fictional)",
    sourceSha256: "0123456789abcdef".repeat(4),
    symbol,
    timeframe: "1d",
  })),
};

const rate = (value: number, width: number): PlannerRate => ({
  high: Math.min(1, value + width),
  low: Math.max(0, value - width),
  rate: value,
});

/** Falling fill rates and growing intervals from the smallest gap to the largest. */
const FILLS = [0.77, 0.59, 0.4, 0.3, 0.2, 0.1] as const;
const COUNTS = [168, 190, 140, 52, 14, 6] as const;

export const LAB_INTRADAY_PLAN: IntradayPlannerPlanOutput = {
  asOf: LAB_NOW,
  gapFill: {
    excluded: 0,
    flat: 215,
    from: "2021-10-29",
    rows: (["up", "down"] as const).flatMap((direction) =>
      GAP_BUCKETS.map(({ id }, index) => {
        const filled = FILLS[index] as number;
        const width = 0.06 + index * 0.05;
        return {
          bucket: id,
          continued: rate(0.5, width),
          count: COUNTS[index] as number,
          direction,
          filledSameDay: rate(filled, width),
          filledWithin5: rate(Math.min(1, filled + 0.2), width),
          medianExtensionPct: 0.3 + index * 0.15,
        };
      })
    ),
    sessions: 1355,
    source: "Demo daily bars (fictional)",
    to: "2026-10-29",
  },
  intraday: {
    from: "2026-08-05",
    noBreakout: 4,
    rows: (["long", "short"] as const).flatMap((side) =>
      ORB_FILTERS.map((filter, index) => ({
        averageR: 0.12 - index * 0.08,
        count: 28 - index * 6,
        filter,
        heldAtClose: rate(0.5, 0.18),
        medianR: 0.1,
        side,
        stopFirst: 10 - index * 2,
        targetFirst: rate(0.48, 0.18),
        timeExit: 4,
      }))
    ),
    sessions: 60,
    skipped: 1,
    sources: [{ sessions: 60, source: "yahoo" }],
    status: "ready",
    to: "2026-10-29",
  },
  symbol: "SPY",
  today: {
    plan: {
      breakout: {
        at: new Date("2026-10-30T14:05:00Z"),
        price: 583.1,
        side: "long",
      },
      bucket: "0.25-0.5",
      day: "2026-10-30",
      direction: "up",
      fill: { count: 190, rate: rate(0.59, 0.11) },
      filled: false,
      gapPct: 0.34,
      lastAt: LAB_NOW,
      lastPrice: 584.2,
      open: 581.4,
      openIndicated: false,
      openingRange: { high: 582.6, low: 580.2, rvol: 1.32 },
      phase: "closed",
      priorClose: 579.43,
      priorDay: "2026-10-29",
      sides: [
        {
          side: "long",
          stop: 580.2,
          structure: "call debit spread",
          target: 585,
          trigger: 582.6,
        },
        {
          side: "short",
          stop: 582.6,
          structure: "put debit spread",
          target: 577.8,
          trigger: 580.2,
        },
      ],
      source: "yahoo",
    },
    status: "ready",
  },
};

const NVDA: Gapper = {
  catalyst: { kind: "earnings", secConfirmed: true, status: "found" },
  direction: "up",
  filings: [
    {
      dateOnly: false,
      filedAt: new Date("2026-10-29T20:20:00Z"),
      items: [{ code: "2.02", label: "earnings results" }],
      source: "edgar",
      title: "Demo Semi filed a 8-K: earnings results",
      url: "https://example.test/filings/demo-semi-8k",
    },
  ],
  fill: { bucket: "4+", count: 31, rate: rate(0.16, 0.12) },
  gapPct: 6.4,
  headlines: [
    {
      publishedAt: new Date("2026-10-29T20:25:00Z"),
      publisher: "Demo Wire",
      source: "reuters",
      tags: ["earnings"],
      title: "Demo Semi files results (fictional)",
      url: "https://example.test/news/demo-semi",
    },
  ],
  lastAt: LAB_NOW,
  lastPrice: 147.04,
  openIndicated: false,
  priorClose: 138.2,
  rvol: {
    baselineSessions: 20,
    basis: "session",
    source: "yahoo",
    status: "ready",
    value: 3.4,
  },
  score: 79.6,
  scoreParts: { catalyst: 40, gap: 19.2, rvol: 20.4 },
  sourceErrors: [],
  symbol: "NVDA",
};

export const LAB_GAPPERS: IntradayPlannerGappersOutput = {
  asOf: LAB_NOW,
  day: "2026-10-30",
  gappers: [
    NVDA,
    {
      ...NVDA,
      catalyst: { status: "unknown" },
      direction: "down",
      filings: [],
      fill: null,
      gapPct: -2.7,
      headlines: [],
      lastPrice: 246.07,
      priorClose: 252.9,
      rvol: {
        reason: "Too little volume history for this time of day",
        status: "unavailable",
      },
      score: 8.1,
      scoreParts: { catalyst: 0, gap: 8.1, rvol: 0 },
      sourceErrors: ["filings: SEC 8-K feed returned HTTP 503"],
      symbol: "TSLA",
    },
  ],
  phase: "closed",
  quoteErrors: [{ reason: "Not a US stock or ETF ticker", symbol: "ES=F" }],
  scanned: 12,
  watchlistSize: 12,
};
