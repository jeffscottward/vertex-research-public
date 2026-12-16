import type { FlowRepository } from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type { Breadth90GetOutput } from "../contracts/breadth-90.ts";
import {
  DAY_TRADING_MICROSTRUCTURE_KINDS,
  type DayTradingSnapshot,
  DayTradingSnapshotSchema,
  type DayTradingSymbol,
} from "../contracts/day-trading.ts";
import type {
  FlowControl,
  FlowGroupId,
  FlowHedgingPressure,
  FlowLiquidityHeatmap,
  FlowSnapshot,
  FlowSnapshotEvent,
  FlowTapeSpeed,
  FlowTapeSymbol,
} from "../contracts/flow.ts";
import type { MarketContextOutput } from "../contracts/market-context.ts";
import type { SectorBreadthCalendar } from "../contracts/sector-breadth.ts";
import { buildDayTradingSnapshot } from "../day-trading-rules.ts";
import { FLOW_GROUPS, FLOW_INSTRUMENTS } from "../flow/flow-features.ts";
import { readBreadth90 } from "./breadth-90.ts";
import type { ApiContext } from "./context.ts";
import {
  readFlowControl,
  readFlowHedgingPressure,
  readFlowSnapshot,
  readFlowTapeSpeed,
} from "./flow.ts";
import {
  buildFlowLiquidityHeatmapFromRows,
  readFlowLiquidityHeatmapRows,
} from "./flow/flow-liquidity-heatmap.ts";
import { eventView } from "./flow/flow-snapshot.ts";
import type { LoopbackStatusOptions } from "./loopback-status.ts";
import { fetchMarketContext } from "./market-context.ts";
import { requireOperator } from "./operator-access.ts";
import { readSectorBreadthCalendar } from "./sector-breadth.ts";

// Day Trading snapshot procedure (dayTrading.snapshot).
// Reuses existing flow, market-context, Breadth-90, and sector-breadth readers in parallel with
// strict fault isolation: a missing or failing upstream degrades only its pillar and never fails
// the request or interpolates raw upstream error text. Research context only: no order path.

const SECTOR_BREADTH_RECENT_SESSIONS = 2;

export type DayTradingOptions = Readonly<{
  clock?: () => Date;
  marketContext?: LoopbackStatusOptions;
}>;

let dayTradingOptions: DayTradingOptions = {};

/** Test seam: injects clock and market-context fetch options. */
export const setDayTradingOptionsForTesting = (
  options: DayTradingOptions | null
): void => {
  dayTradingOptions = options ?? {};
};

type Settled<T> = Readonly<{ data: T | null; failed: boolean }>;

const emptySettled = <T>(failed: boolean): Promise<Settled<T>> =>
  Promise.resolve({ data: null, failed });

const settleRead = async <T>(read: () => Promise<T>): Promise<Settled<T>> => {
  try {
    return { data: await read(), failed: false };
  } catch {
    return { data: null, failed: true };
  }
};

const resolveWindowEnd = async (
  flow: FlowRepository | undefined,
  anchorSymbol: DayTradingSymbol,
  now: Date
): Promise<Date> => {
  if (flow === undefined) return now;
  const settled = await settleRead(() => flow.newestDataAt(anchorSymbol));
  const newest = settled.data;
  if (newest === null || newest.getTime() > now.getTime()) return now;
  return newest;
};

const loadFlowReads = async (
  context: ApiContext,
  params: Readonly<{
    group: FlowGroupId;
    minutes: number;
    now: Date;
    orderFlowSymbol: DayTradingSymbol;
    pairedFuture: FlowTapeSymbol;
    spyWindowEnd: Date;
    spyWindowStart: Date;
    symbol: DayTradingSymbol;
    windowEnd: Date;
    windowStart: Date;
  }>
) => {
  const flow = context.repositories.flow;
  const hedgingSymbol: "SPY" | "ES" | null =
    params.symbol === "SPY" || params.symbol === "ES" ? params.symbol : null;
  const offExchangeSupported = params.group === "sp500";
  if (flow === undefined) {
    return {
      control: { data: null, failed: true } as Settled<FlowControl>,
      heatmap: { data: null, failed: true } as Settled<FlowLiquidityHeatmap>,
      hedgingPressure: {
        data: null,
        failed: hedgingSymbol !== null,
      } as Settled<FlowHedgingPressure>,
      microstructureEvents: {
        data: null,
        failed: true,
      } as Settled<FlowSnapshotEvent[]>,
      offExchangeEvents: {
        data: null,
        failed: false,
      } as Settled<FlowSnapshotEvent[]>,
      offExchangeSnapshot: null as FlowSnapshot | null,
      orderFlowSnapshot: null as FlowSnapshot | null,
      symbolSnapshot: { data: null, failed: true } as Settled<FlowSnapshot>,
      tapeSpeed: { data: null, failed: true } as Settled<FlowTapeSpeed>,
    };
  }

  const [
    symbolSnapshot,
    orderFlowExtra,
    offExchangeExtra,
    heatmap,
    microstructureEvents,
    offExchangeEvents,
    control,
    tapeSpeed,
    hedgingPressure,
  ] = await Promise.all([
    settleRead(() =>
      readFlowSnapshot(
        flow,
        { minutes: params.minutes, symbol: params.symbol },
        params.now
      )
    ),
    params.orderFlowSymbol === params.symbol
      ? emptySettled<FlowSnapshot>(false)
      : settleRead(() =>
          readFlowSnapshot(
            flow,
            { minutes: params.minutes, symbol: params.orderFlowSymbol },
            params.now
          )
        ),
    offExchangeSupported && params.symbol !== "SPY"
      ? settleRead(() =>
          readFlowSnapshot(
            flow,
            { minutes: params.minutes, symbol: "SPY" },
            params.now
          )
        )
      : emptySettled<FlowSnapshot>(false),
    settleRead(async () =>
      buildFlowLiquidityHeatmapFromRows(
        await readFlowLiquidityHeatmapRows(
          flow,
          { minutes: params.minutes, symbol: params.pairedFuture },
          params.now,
          params.windowEnd
        )
      )
    ),
    settleRead(async () =>
      (
        await flow.readEvents({
          from: params.windowStart,
          kinds: [...DAY_TRADING_MICROSTRUCTURE_KINDS],
          limit: 25,
          symbol: params.pairedFuture,
          to: params.windowEnd,
        })
      ).map(eventView)
    ),
    offExchangeSupported
      ? settleRead(async () =>
          (
            await flow.readEvents({
              from: params.spyWindowStart,
              kinds: ["off_exchange_print"],
              limit: 6,
              symbol: "SPY",
              to: params.spyWindowEnd,
            })
          ).map(eventView)
        )
      : emptySettled<FlowSnapshotEvent[]>(false),
    settleRead(() =>
      readFlowControl(
        {
          flow,
          openbb: context.repositories.openbb,
          researchStudies: context.repositories.researchStudies,
        },
        { group: params.group },
        params.now
      )
    ),
    settleRead(() =>
      readFlowTapeSpeed(
        flow,
        { minutes: params.minutes, symbol: params.pairedFuture },
        params.now
      )
    ),
    hedgingSymbol === null
      ? emptySettled<FlowHedgingPressure>(false)
      : settleRead(() =>
          readFlowHedgingPressure(flow, { symbol: hedgingSymbol }, params.now)
        ),
  ]);

  const orderFlowSnapshot =
    params.orderFlowSymbol === params.symbol
      ? symbolSnapshot.data
      : orderFlowExtra.data;
  const offExchangeSnapshot = offExchangeSupported
    ? params.symbol === "SPY"
      ? symbolSnapshot.data
      : offExchangeExtra.data
    : null;

  return {
    control,
    heatmap,
    hedgingPressure,
    microstructureEvents,
    offExchangeEvents,
    offExchangeSnapshot,
    orderFlowSnapshot,
    symbolSnapshot,
    tapeSpeed,
  };
};

const loadMarketAndBreadthReads = async (context: ApiContext, now: Date) => {
  const engineStatus = context.engineStatus ?? null;
  const breadthRepo = context.repositories.breadth90;
  const sectorRepo = context.repositories.sectorBreadth;
  const [marketContext, breadth90, sectorBreadth] = await Promise.all([
    engineStatus === null
      ? emptySettled<MarketContextOutput>(false)
      : settleRead(() =>
          fetchMarketContext(engineStatus, {
            ...dayTradingOptions.marketContext,
            now: () => now,
          })
        ),
    breadthRepo === undefined
      ? emptySettled<Breadth90GetOutput>(true)
      : settleRead(() => readBreadth90(breadthRepo)),
    sectorRepo === undefined
      ? emptySettled<SectorBreadthCalendar | null>(true)
      : settleRead(() =>
          readSectorBreadthCalendar(
            sectorRepo,
            now,
            SECTOR_BREADTH_RECENT_SESSIONS
          )
        ),
  ]);
  return { breadth90, marketContext, sectorBreadth };
};

const loadDayTradingSnapshot = async (
  context: ApiContext,
  symbol: DayTradingSymbol,
  minutes: number,
  now: Date
): Promise<DayTradingSnapshot> => {
  const instrument = FLOW_INSTRUMENTS[symbol];
  const group = instrument.group;
  const pairedFuture = FLOW_GROUPS[group].future as FlowTapeSymbol;
  const orderFlowSymbol: DayTradingSymbol =
    instrument.ticks === "none" ? pairedFuture : symbol;

  const [windowEnd, spyWindowEnd] = await Promise.all([
    resolveWindowEnd(context.repositories.flow, pairedFuture, now),
    group === "sp500"
      ? resolveWindowEnd(context.repositories.flow, "SPY", now)
      : Promise.resolve(now),
  ]);
  const windowStart = new Date(windowEnd.getTime() - minutes * 60_000);
  const spyWindowStart = new Date(spyWindowEnd.getTime() - minutes * 60_000);

  const [flowReads, breadthReads] = await Promise.all([
    loadFlowReads(context, {
      group,
      minutes,
      now,
      orderFlowSymbol,
      pairedFuture,
      spyWindowEnd,
      spyWindowStart,
      symbol,
      windowEnd,
      windowStart,
    }),
    loadMarketAndBreadthReads(context, now),
  ]);

  const snapshot = buildDayTradingSnapshot({
    breadth90: breadthReads.breadth90.data,
    breadth90Failed: breadthReads.breadth90.failed,
    control: flowReads.control.data,
    heatmap: flowReads.heatmap.data,
    hedgingPressure: flowReads.hedgingPressure.data,
    hedgingPressureFailed: flowReads.hedgingPressure.failed,
    marketContext: breadthReads.marketContext.data,
    microstructureEvents: flowReads.microstructureEvents.data,
    minutes,
    now,
    offExchangeEvents:
      group === "sp500" ? flowReads.offExchangeEvents.data : null,
    offExchangeSnapshot: flowReads.offExchangeSnapshot,
    orderFlowSnapshot: flowReads.orderFlowSnapshot,
    sectorBreadth: breadthReads.sectorBreadth.data,
    sectorBreadthFailed: breadthReads.sectorBreadth.failed,
    symbol,
    symbolSnapshot: flowReads.symbolSnapshot.data,
    tapeSpeed: flowReads.tapeSpeed.data,
    windowEnd,
    windowStart,
  });

  return DayTradingSnapshotSchema.parse(snapshot);
};

const api = implement(appContract).$context<ApiContext>();

const snapshot = api.dayTrading.snapshot
  .use(requireOperator)
  .handler(async ({ context, input }) => {
    const now = (dayTradingOptions.clock ?? (() => new Date()))();
    return await loadDayTradingSnapshot(
      context,
      input.symbol,
      input.minutes,
      now
    );
  });

export const dayTradingRouter = { snapshot };
