import { oc } from "@orpc/contract";
import { z } from "zod";

import {
  FLOW_AGREEMENT_STATES,
  FLOW_CONTROL_STATES,
  FLOW_GROUP_IDS,
  FLOW_INDEX_OPTION_TICKERS,
  FLOW_SESSION_EVENTS,
  FLOW_SYMBOLS,
  FLOW_TAPE_SYMBOLS,
  FlowBookSchema,
  FlowConfluenceSchema,
  FlowFreshnessSchema,
  FlowGexSchema,
  FlowLiquidityHeatmapIcebergSchema,
  FlowLiquidityHeatmapWallSchema,
  FlowOptionsSummarySchema,
  FlowSessionLevelsSchema,
  FlowSnapshotEventSchema,
  FlowTapeSpeedBurstSchema,
} from "./flow.ts";
import { GexZeroDteSchema } from "./market-context.ts";

// Day Trading snapshot (dayTrading.snapshot): read-only intraday view unifying the 4 core drivers
// from existing Postgres flow/breadth tables and optional market-context feeds:
// 1. Icebergs & Stops, 2. Options Flow & 0DTE Gamma, 3. Price-Change Algos & Tape Regime,
// 4. Program Buying/Selling & Breadth Waves. Research only: no orders, no shares, no arming.

export const DAY_TRADING_VERSION = "day-trading-snapshot.v1" as const;
export const DAY_TRADING_SYMBOLS = FLOW_SYMBOLS;
export const DAY_TRADING_WINDOWS = [15, 60, 240, 390] as const;
export const DAY_TRADING_PILLAR_STATUSES = [
  "ok",
  "partial",
  "offline",
] as const;
export const DAY_TRADING_SUBFEED_STATUSES = [
  "ok",
  "empty",
  "not_collected",
  "not_initialized",
  "offline",
] as const;
export const DAY_TRADING_SCOPES = [
  "symbol",
  "paired_future",
  "index_group",
  "market_wide",
] as const;
export const DAY_TRADING_MICROSTRUCTURE_KINDS = [
  "iceberg_detected",
  "iceberg_exhausted",
  "absorption",
  "stacked_imbalance",
  "exhaustion",
  "large_print",
] as const;
export const DAY_TRADING_RESEARCH_NOTE =
  "Research context only. No orders, no share positions, no arming, and no risk changes. Any trade structure uses defined-risk options only." as const;

export type DayTradingSymbol = (typeof DAY_TRADING_SYMBOLS)[number];
export type DayTradingWindowMinutes = (typeof DAY_TRADING_WINDOWS)[number];
export type DayTradingPillarStatus =
  (typeof DAY_TRADING_PILLAR_STATUSES)[number];
export type DayTradingSubfeedStatus =
  (typeof DAY_TRADING_SUBFEED_STATUSES)[number];
export type DayTradingScope = (typeof DAY_TRADING_SCOPES)[number];

const timestamp = z.iso.datetime();
const count = z.number().int().nonnegative();
const finite = z.number().finite();

export const DAY_TRADING_API_ERRORS = {
  BAD_REQUEST: { message: "Invalid day-trading request", status: 400 },
  FORBIDDEN: { message: "Operator access required", status: 403 },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
} as const;

export const DayTradingSnapshotInputSchema = z
  .object({
    minutes: z.coerce.number().int().min(15).max(390).default(60),
    symbol: z.enum(DAY_TRADING_SYMBOLS).default("SPY"),
  })
  .strict();

export const DayTradingSummarySchema = z
  .object({
    offlinePillars: z.number().int().min(0).max(4),
    partialPillars: z.number().int().min(0).max(4),
    readyPillars: z.number().int().min(0).max(4),
  })
  .strict();

export const DayTradingIcebergsPillarSchema = z
  .object({
    activeIcebergs: z.array(FlowLiquidityHeatmapIcebergSchema).max(20),
    book: FlowBookSchema.nullable(),
    depthFreshness: FlowFreshnessSchema.nullable(),
    exhaustedIcebergs: z.array(FlowLiquidityHeatmapIcebergSchema).max(20),
    limitationNote: z.string().min(1).max(400),
    pairedFuture: z.enum(FLOW_TAPE_SYMBOLS),
    recentEvents: z.array(FlowSnapshotEventSchema).max(25),
    scope: z.literal("paired_future"),
    sourceLabel: z.string().min(1).max(120),
    status: z.enum(DAY_TRADING_PILLAR_STATUSES),
    stopBook: z
      .object({
        note: z.string().min(1).max(300),
        status: z.literal("exchange_hidden"),
      })
      .strict(),
    topWalls: z.array(FlowLiquidityHeatmapWallSchema).max(12),
  })
  .strict();

export const DayTradingEtfZeroDteSchema = z
  .object({
    asOf: timestamp.nullable(),
    fadeNote: z.string().max(200).nullable(),
    netChex: finite.nullable(),
    netVex: finite.nullable(),
    spot: finite.nullable(),
    stale: z.boolean(),
    ticker: z.enum(["SPY", "QQQ"]),
    zeroDte: GexZeroDteSchema.nullable(),
  })
  .strict();

export const DayTradingHedgingPressureSummarySchema = z
  .object({
    asOf: timestamp.nullable(),
    callNotional: finite.nullable(),
    grossNotional: finite.nullable(),
    netNotional: finite.nullable(),
    putNotional: finite.nullable(),
    reason: z.string().max(240).nullable(),
    session: z.string().max(10).nullable(),
    signedPrints: count,
    status: z.enum(DAY_TRADING_SUBFEED_STATUSES),
    unreadGapRanges: count,
  })
  .strict();

export const DayTradingOptionsGammaPillarSchema = z
  .object({
    etfZeroDte: DayTradingEtfZeroDteSchema.nullable(),
    gex: FlowGexSchema.nullable(),
    gexFreshness: FlowFreshnessSchema.nullable(),
    hedgingPressure: DayTradingHedgingPressureSummarySchema,
    limitationNote: z.string().min(1).max(400),
    optionsFlow: FlowOptionsSummarySchema.nullable(),
    optionsFreshness: FlowFreshnessSchema.nullable(),
    optionsTicker: z.enum(FLOW_INDEX_OPTION_TICKERS),
    scope: z.enum(["symbol", "index_group"]),
    sourceLabel: z.string().min(1).max(120),
    status: z.enum(DAY_TRADING_PILLAR_STATUSES),
  })
  .strict();

export const DayTradingTapeSpeedSummarySchema = z
  .object({
    burstCount: count,
    contract: z.string().max(20).nullable(),
    coveredSeconds: count,
    evaluatedSeconds: count,
    recentBursts: z.array(FlowTapeSpeedBurstSchema).max(8),
    status: z.enum(DAY_TRADING_SUBFEED_STATUSES),
  })
  .strict();

export const DayTradingControlSummarySchema = z
  .object({
    agreementState: z.enum(FLOW_AGREEMENT_STATES),
    futuresState: z.enum(FLOW_CONTROL_STATES),
    levels: FlowSessionLevelsSchema.nullable(),
    optionsState: z.enum(FLOW_CONTROL_STATES),
    sessionEvent: z.enum(FLOW_SESSION_EVENTS).nullable(),
    sessionOpen: z.boolean(),
  })
  .strict();

export const DayTradingOrderFlowSummarySchema = z
  .object({
    delta: finite,
    deltaRatio: finite.nullable(),
    largePrints: count,
    lastPrice: finite.nullable(),
    volume: z.number().nonnegative(),
    vwap: finite.nullable(),
    vwapDisplacementPct: finite.nullable(),
  })
  .strict();

export const DayTradingAlgosTapePillarSchema = z
  .object({
    confluence: FlowConfluenceSchema.nullable(),
    control: DayTradingControlSummarySchema.nullable(),
    limitationNote: z.string().min(1).max(400),
    orderFlow: DayTradingOrderFlowSummarySchema.nullable(),
    orderFlowSymbol: z.enum(DAY_TRADING_SYMBOLS),
    pairedFuture: z.enum(FLOW_TAPE_SYMBOLS),
    scope: z.enum(["symbol", "paired_future", "index_group"]),
    sourceLabel: z.string().min(1).max(120),
    status: z.enum(DAY_TRADING_PILLAR_STATUSES),
    tapeFreshness: FlowFreshnessSchema.nullable(),
    tapeSpeed: DayTradingTapeSpeedSummarySchema,
  })
  .strict();

export const DayTradingBreadthEventSchema = z
  .object({
    date: z.string().max(10),
    detail: z.string().max(200),
    kind: z.string().max(32),
    tier: z.string().max(32),
  })
  .strict();

export const DayTradingSectorMoverSchema = z
  .object({
    name: z.string().max(80),
    pct: z.number().int().min(0).max(100),
    symbol: z.string().max(16),
  })
  .strict();

export const DayTradingProgramBreadthPillarSchema = z
  .object({
    asOf: timestamp.nullable(),
    breadth90: z
      .object({
        adv: z.number().int().nonnegative().nullable(),
        advPct: finite.nullable(),
        decl: z.number().int().nonnegative().nullable(),
        dvol: z.number().nonnegative().nullable(),
        final: z.boolean().nullable(),
        recentEvents: z.array(DayTradingBreadthEventSchema).max(5),
        sessionDate: z.string().max(10).nullable(),
        sourceAsOf: z.string().max(64).nullable(),
        state: z.string().max(32).nullable(),
        status: z.enum(DAY_TRADING_SUBFEED_STATUSES),
        upPct: finite.nullable(),
        uvol: z.number().nonnegative().nullable(),
      })
      .strict(),
    limitationNote: z.string().min(1).max(400),
    netDrift: z
      .object({
        callMinusPutUsd: finite,
        netCallPremiumUsd: finite,
        netPutPremiumUsd: finite,
        ticker: z.string().max(16),
      })
      .strict()
      .nullable(),
    nyseTickFeed: z
      .object({
        note: z.string().min(1).max(300),
        status: z.literal("not_connected"),
      })
      .strict(),
    offExchange: z
      .object({
        recentPrints: z.array(FlowSnapshotEventSchema).max(6),
        share: finite.nullable(),
        status: z.enum(DAY_TRADING_SUBFEED_STATUSES),
        symbol: z.enum(["SPY", "QQQ"]),
      })
      .strict(),
    scope: z.literal("market_wide"),
    sectorBreadth: z
      .object({
        asOf: z.string().max(10).nullable(),
        avgAbove20dPct: finite.nullable(),
        freshness: z.string().max(24).nullable(),
        laggard: DayTradingSectorMoverSchema.nullable(),
        leader: DayTradingSectorMoverSchema.nullable(),
        sectorsAboveHalf: z.number().int().min(0).max(11),
        status: z.enum(DAY_TRADING_SUBFEED_STATUSES),
        totalSectors: z.number().int().min(0).max(11),
      })
      .strict(),
    sourceLabel: z.string().min(1).max(120),
    status: z.enum(DAY_TRADING_PILLAR_STATUSES),
  })
  .strict();

export const DayTradingSnapshotSchema = z
  .object({
    algosAndTape: DayTradingAlgosTapePillarSchema,
    generatedAt: timestamp,
    group: z.enum(FLOW_GROUP_IDS),
    icebergsAndStops: DayTradingIcebergsPillarSchema,
    minutes: z.number().int().min(15).max(390),
    optionsAndGamma: DayTradingOptionsGammaPillarSchema,
    pairedEtf: z.enum(["SPY", "QQQ"]),
    pairedFuture: z.enum(FLOW_TAPE_SYMBOLS),
    programAndBreadth: DayTradingProgramBreadthPillarSchema,
    researchOnlyNote: z.literal(DAY_TRADING_RESEARCH_NOTE),
    schemaVersion: z.literal(DAY_TRADING_VERSION),
    summary: DayTradingSummarySchema,
    symbol: z.enum(DAY_TRADING_SYMBOLS),
    windowEnd: timestamp,
    windowStart: timestamp,
  })
  .strict();

const snapshot = oc
  .errors(DAY_TRADING_API_ERRORS)
  .route({
    method: "GET",
    operationId: "dayTrading.snapshot",
    path: "/day-trading/snapshot",
    summary:
      "Read-only intraday snapshot unifying Icebergs & Stops, Options Flow & 0DTE Gamma, Price-Change Algos & Tape Regime, and Program Buying/Selling & Breadth Waves",
    tags: ["Day trading"],
  })
  .input(DayTradingSnapshotInputSchema)
  .output(DayTradingSnapshotSchema);

export const dayTradingContract = { snapshot };

export type DayTradingSnapshotInput = z.input<
  typeof DayTradingSnapshotInputSchema
>;
export type DayTradingSnapshotParsedInput = z.output<
  typeof DayTradingSnapshotInputSchema
>;
export type DayTradingSnapshot = z.infer<typeof DayTradingSnapshotSchema>;
export type DayTradingIcebergsPillar = z.infer<
  typeof DayTradingIcebergsPillarSchema
>;
export type DayTradingOptionsGammaPillar = z.infer<
  typeof DayTradingOptionsGammaPillarSchema
>;
export type DayTradingAlgosTapePillar = z.infer<
  typeof DayTradingAlgosTapePillarSchema
>;
export type DayTradingProgramBreadthPillar = z.infer<
  typeof DayTradingProgramBreadthPillarSchema
>;
