// Pure assembly and deterministic rules for dayTrading.snapshot.
// Zero I/O. Transforms settled reads from existing Vertex flow, market-context, Breadth-90, and
// sector-breadth readers into the four intraday market-driver pillars. Research context only.
import type { Breadth90GetOutput } from "./contracts/breadth-90.ts";
import {
  DAY_TRADING_RESEARCH_NOTE,
  DAY_TRADING_VERSION,
  type DayTradingAlgosTapePillar,
  type DayTradingIcebergsPillar,
  type DayTradingOptionsGammaPillar,
  type DayTradingPillarStatus,
  type DayTradingProgramBreadthPillar,
  type DayTradingSnapshot,
  type DayTradingSymbol,
} from "./contracts/day-trading.ts";
import type {
  FlowBook,
  FlowControl,
  FlowFreshness,
  FlowGroupId,
  FlowHedgingPressure,
  FlowLiquidityHeatmap,
  FlowSnapshot,
  FlowSnapshotEvent,
  FlowTapeSpeed,
  FlowTapeSymbol,
} from "./contracts/flow.ts";
import type { MarketContextOutput } from "./contracts/market-context.ts";
import type { SectorBreadthCalendar } from "./contracts/sector-breadth.ts";
import { FLOW_GROUPS, FLOW_INSTRUMENTS } from "./flow/flow-features.ts";

export type DayTradingAssemblyInputs = Readonly<{
  breadth90: Breadth90GetOutput | null;
  breadth90Failed: boolean;
  control: FlowControl | null;
  heatmap: FlowLiquidityHeatmap | null;
  hedgingPressure: FlowHedgingPressure | null;
  hedgingPressureFailed: boolean;
  marketContext: MarketContextOutput | null;
  microstructureEvents: readonly FlowSnapshotEvent[] | null;
  minutes: number;
  now: Date;
  offExchangeEvents: readonly FlowSnapshotEvent[] | null;
  offExchangeSnapshot: FlowSnapshot | null;
  orderFlowSnapshot: FlowSnapshot | null;
  sectorBreadth: SectorBreadthCalendar | null;
  sectorBreadthFailed: boolean;
  symbol: DayTradingSymbol;
  symbolSnapshot: FlowSnapshot | null;
  tapeSpeed: FlowTapeSpeed | null;
  windowEnd: Date;
  windowStart: Date;
}>;

/** Paired ETF symbol for an index group. */
export const pairedEtfForGroup = (group: FlowGroupId): "SPY" | "QQQ" =>
  group === "sp500" ? "SPY" : "QQQ";

/** Signed percentage displacement of last price from VWAP, rounded to 3 decimal places. */
export const computeVwapDisplacementPct = (
  lastPrice: number | null,
  vwap: number | null
): number | null => {
  if (lastPrice === null || vwap === null || vwap <= 0) return null;
  return Math.round(((lastPrice - vwap) / vwap) * 100 * 1000) / 1000;
};

const findFreshness = (
  snapshot: FlowSnapshot | null,
  source: FlowFreshness["source"]
): FlowFreshness | null =>
  snapshot?.freshness.find((entry) => entry.source === source) ?? null;

const bookFromHeatmap = (
  heatmap: FlowLiquidityHeatmap | null
): FlowBook | null => {
  if (heatmap === null || heatmap.currentDom.length === 0) return null;
  let bidSize = 0;
  let askSize = 0;
  let bestBid: number | null = null;
  let bestAsk: number | null = null;
  let bidLevels = 0;
  let askLevels = 0;
  for (const level of heatmap.currentDom) {
    if (level.bidSize > 0) {
      bidSize += level.bidSize;
      bidLevels += 1;
      if (bestBid === null || level.price > bestBid) bestBid = level.price;
    }
    if (level.askSize > 0) {
      askSize += level.askSize;
      askLevels += 1;
      if (bestAsk === null || level.price < bestAsk) bestAsk = level.price;
    }
  }
  const total = bidSize + askSize;
  return {
    askSize,
    at: heatmap.depth.lastOkAt ?? heatmap.windowEnd,
    bestAsk,
    bestBid,
    bidSize,
    levels: Math.max(bidLevels, askLevels),
    pressure:
      total > 0
        ? Math.round(((bidSize - askSize) / total) * 1000) / 1000
        : null,
  };
};

const buildIcebergsPillar = (
  inputs: DayTradingAssemblyInputs,
  pairedFuture: FlowTapeSymbol
): DayTradingIcebergsPillar => {
  const heatmap = inputs.heatmap;
  const events = inputs.microstructureEvents;
  const book = bookFromHeatmap(heatmap);
  const depthFreshness = heatmap?.depth ?? null;
  const icebergs = heatmap?.icebergs ?? [];
  const activeIcebergs = icebergs
    .filter((item) => item.status === "active")
    .slice(0, 20);
  const exhaustedIcebergs = icebergs
    .filter((item) => item.status === "exhausted")
    .slice(0, 20);

  let status: DayTradingPillarStatus = "partial";
  if (heatmap === null && events === null && book === null) {
    status = "offline";
  } else if (
    heatmap !== null &&
    events !== null &&
    (depthFreshness?.state === "fresh" || depthFreshness?.state === "closed")
  ) {
    status = "ok";
  }

  return {
    activeIcebergs,
    book,
    depthFreshness,
    exhaustedIcebergs,
    limitationNote: `Exchanges do not publish resting stop-order books. Stop-run cues are observed from tape absorption, stacked imbalances, exhaustion prints, and resting wall sweeps. L2 depth and iceberg detection come from paired CME future ${pairedFuture}.`,
    pairedFuture,
    recentEvents: (events ?? []).slice(0, 25),
    scope: "paired_future",
    sourceLabel: `CME ${pairedFuture} L2 book snapshots, icebergs, and microstructure tape events`,
    status,
    stopBook: {
      note: "Exchange resting stop-order books are private and not published on any market feed.",
      status: "exchange_hidden",
    },
    topWalls: (heatmap?.walls ?? []).slice(0, 12),
  };
};

const buildEtfZeroDte = (
  marketContext: MarketContextOutput | null,
  pairedEtf: "SPY" | "QQQ"
): DayTradingOptionsGammaPillar["etfZeroDte"] => {
  const gexSection = marketContext?.gex ?? null;
  if (marketContext === null || gexSection === null) return null;
  const row = gexSection.index.find((entry) => entry.symbol === pairedEtf);
  if (row === undefined) return null;
  return {
    asOf: gexSection.asOf,
    fadeNote: row.fadeNote,
    netChex: row.netChex,
    netVex: row.netVex,
    spot: row.spot,
    stale: marketContext.stale,
    ticker: pairedEtf,
    zeroDte: row.zeroDte,
  };
};

const buildHedgingSummary = (
  hedgingSupported: boolean,
  hedging: FlowHedgingPressure | null,
  failed: boolean
): DayTradingOptionsGammaPillar["hedgingPressure"] => {
  if (!hedgingSupported) {
    return {
      asOf: null,
      callNotional: null,
      grossNotional: null,
      netNotional: null,
      putNotional: null,
      reason:
        "Dealer hedging pressure is computed for SPY and ES (SPX) only; not collected for QQQ or NQ.",
      session: null,
      signedPrints: 0,
      status: "not_collected",
      unreadGapRanges: 0,
    };
  }
  if (hedging === null) {
    return {
      asOf: null,
      callNotional: null,
      grossNotional: null,
      netNotional: null,
      putNotional: null,
      reason: failed
        ? "Dealer hedging pressure read failed or flow storage is not configured."
        : "Dealer hedging pressure feed is offline.",
      session: null,
      signedPrints: 0,
      status: "offline",
      unreadGapRanges: 0,
    };
  }
  const empty = hedging.session === null || hedging.totals.signed === 0;
  return {
    asOf: hedging.options.lastOkAt,
    callNotional: hedging.totals.calls,
    grossNotional: hedging.totals.gross,
    netNotional: hedging.totals.net,
    putNotional: hedging.totals.puts,
    reason: empty
      ? "No signed option prints recorded for the newest options session."
      : null,
    session: hedging.session,
    signedPrints: hedging.totals.signed,
    status: empty ? "empty" : "ok",
    unreadGapRanges: hedging.unread?.ranges ?? 0,
  };
};

const buildOptionsGammaPillar = (
  inputs: DayTradingAssemblyInputs,
  pairedEtf: "SPY" | "QQQ"
): DayTradingOptionsGammaPillar => {
  const instrument = FLOW_INSTRUMENTS[inputs.symbol];
  const gex = inputs.symbolSnapshot?.gex ?? null;
  const optionsFlow = inputs.symbolSnapshot?.optionsFlow ?? null;
  const etfZeroDte = buildEtfZeroDte(inputs.marketContext, pairedEtf);
  const hedgingSupported = inputs.symbol === "SPY" || inputs.symbol === "ES";
  const hedgingPressure = buildHedgingSummary(
    hedgingSupported,
    inputs.hedgingPressure,
    inputs.hedgingPressureFailed
  );

  let status: DayTradingPillarStatus = "partial";
  if (
    inputs.symbolSnapshot === null &&
    etfZeroDte === null &&
    hedgingPressure.status !== "ok"
  ) {
    status = "offline";
  } else {
    const hedgingOk =
      !hedgingSupported ||
      hedgingPressure.status === "ok" ||
      hedgingPressure.status === "empty";
    if (gex !== null && hedgingOk) status = "ok";
  }

  return {
    etfZeroDte,
    gex,
    gexFreshness: findFreshness(inputs.symbolSnapshot, "gex"),
    hedgingPressure,
    limitationNote: hedgingSupported
      ? `Option prints and dealer hedging pressure come from ${inputs.symbol} (${instrument.optionsTicker}). ETF 0DTE GEX from market-context is reported in ${pairedEtf} ETF prices, separate from ${instrument.optionsTicker} index levels.`
      : `Option prints are collected for ${inputs.symbol} (${instrument.optionsTicker}), while dealer hedging pressure is computed for SPY and ES only. ETF 0DTE GEX from market-context is reported in ${pairedEtf} ETF prices.`,
    optionsFlow,
    optionsFreshness: findFreshness(inputs.symbolSnapshot, "options"),
    optionsTicker: instrument.optionsTicker,
    scope: inputs.symbol === pairedEtf ? "symbol" : "index_group",
    sourceLabel: `${instrument.optionsTicker} GEX, options sweeps/blocks, ${pairedEtf} 0DTE context`,
    status,
  };
};

const buildTapeSpeedSummary = (
  tape: FlowTapeSpeed | null
): DayTradingAlgosTapePillar["tapeSpeed"] => {
  if (tape === null) {
    return {
      burstCount: 0,
      contract: null,
      coveredSeconds: 0,
      evaluatedSeconds: 0,
      recentBursts: [],
      status: "offline",
    };
  }
  return {
    burstCount: tape.totals.bursts,
    contract: tape.contract,
    coveredSeconds: tape.totals.coveredSeconds,
    evaluatedSeconds: tape.totals.evaluatedSeconds,
    recentBursts: tape.bursts.slice(0, 8),
    status: tape.totals.coveredSeconds > 0 ? "ok" : "empty",
  };
};

const buildAlgosTapePillar = (
  inputs: DayTradingAssemblyInputs,
  pairedFuture: FlowTapeSymbol,
  orderFlowSymbol: DayTradingSymbol
): DayTradingAlgosTapePillar => {
  const tapeSpeed = buildTapeSpeedSummary(inputs.tapeSpeed);
  const control =
    inputs.control === null
      ? null
      : {
          agreementState: inputs.control.agreement.state,
          futuresState: inputs.control.futures.state,
          levels: inputs.control.levels,
          optionsState: inputs.control.options.state,
          sessionEvent: inputs.control.session.event,
          sessionOpen: inputs.control.session.open,
        };
  const rawOrderFlow = inputs.orderFlowSnapshot?.orderFlow ?? null;
  const orderFlow =
    rawOrderFlow === null
      ? null
      : {
          delta: rawOrderFlow.delta,
          deltaRatio: rawOrderFlow.deltaRatio,
          largePrints: rawOrderFlow.largePrints,
          lastPrice: rawOrderFlow.lastPrice,
          volume: rawOrderFlow.volume,
          vwap: rawOrderFlow.vwap,
          vwapDisplacementPct: computeVwapDisplacementPct(
            rawOrderFlow.lastPrice,
            rawOrderFlow.vwap
          ),
        };

  let status: DayTradingPillarStatus = "partial";
  if (inputs.tapeSpeed === null && control === null && orderFlow === null) {
    status = "offline";
  } else if (
    tapeSpeed.status === "ok" &&
    control !== null &&
    orderFlow !== null
  ) {
    status = "ok";
  }

  const sameOrderFlow = orderFlowSymbol === inputs.symbol;
  const pairedFallbackNote = sameOrderFlow
    ? ""
    : ` ${inputs.symbol} ticks are not collected, so tape delta and VWAP displacement come from paired future ${orderFlowSymbol}.`;
  const scope: DayTradingAlgosTapePillar["scope"] = sameOrderFlow
    ? control === null
      ? "symbol"
      : "index_group"
    : "paired_future";

  return {
    confluence: inputs.symbolSnapshot?.confluence ?? null,
    control,
    limitationNote: `Exchange feeds do not tag fills as algorithmic or human. Algorithmic pressure is proxied by ${pairedFuture} per-second tape speed bursts, VWAP displacement, delta ratio, and futures-vs-options control agreement.${pairedFallbackNote}`,
    orderFlow,
    orderFlowSymbol,
    pairedFuture,
    scope,
    sourceLabel: `${pairedFuture} tape speed, index control state, and ${orderFlowSymbol} intraday order flow`,
    status,
    tapeFreshness: inputs.tapeSpeed?.tape ?? null,
    tapeSpeed,
  };
};

const findLatestSectorSessionIndex = (
  calendar: SectorBreadthCalendar
): number => {
  if (calendar.asOf !== null) {
    const direct = calendar.sessions.indexOf(calendar.asOf);
    if (direct >= 0) return direct;
  }
  for (let idx = calendar.sessions.length - 1; idx >= 0; idx -= 1) {
    if (calendar.sectors.some((sector) => sector.cells[idx]?.status === "ok"))
      return idx;
  }
  return -1;
};

export const summarizeSectorBreadth = (
  calendar: SectorBreadthCalendar | null,
  failed: boolean
): DayTradingProgramBreadthPillar["sectorBreadth"] => {
  if (calendar === null) {
    return {
      asOf: null,
      avgAbove20dPct: null,
      freshness: null,
      laggard: null,
      leader: null,
      sectorsAboveHalf: 0,
      status: failed ? "offline" : "not_initialized",
      totalSectors: 0,
    };
  }

  const sessionIndex = findLatestSectorSessionIndex(calendar);
  if (sessionIndex < 0) {
    return {
      asOf: calendar.asOf,
      avgAbove20dPct: null,
      freshness: calendar.freshness,
      laggard: null,
      leader: null,
      sectorsAboveHalf: 0,
      status: "empty",
      totalSectors: calendar.sectors.length,
    };
  }

  const okRows = calendar.sectors
    .map((sector) => {
      const cell = sector.cells[sessionIndex];
      return cell?.status === "ok" && cell.value !== null
        ? { name: sector.name, pct: cell.value, symbol: sector.symbol }
        : null;
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  const sectorsAboveHalf = okRows.filter((row) => row.pct >= 50).length;
  const avgAbove20dPct =
    Math.round(
      (okRows.reduce((sum, row) => sum + row.pct, 0) / okRows.length) * 10
    ) / 10;

  const sortedHigh = [...okRows].sort(
    (a, b) => b.pct - a.pct || a.symbol.localeCompare(b.symbol)
  );
  const sortedLow = [...okRows].sort(
    (a, b) => a.pct - b.pct || a.symbol.localeCompare(b.symbol)
  );

  return {
    asOf: calendar.sessions[sessionIndex] as string,
    avgAbove20dPct,
    freshness: calendar.freshness,
    laggard: sortedLow[0] as (typeof okRows)[number],
    leader: sortedHigh[0] as (typeof okRows)[number],
    sectorsAboveHalf,
    status: "ok",
    totalSectors: okRows.length,
  };
};

const buildBreadth90Summary = (
  b90: Breadth90GetOutput | null,
  failed: boolean
): DayTradingProgramBreadthPillar["breadth90"] => {
  const latestDay = b90?.days.at(-1) ?? null;
  const status =
    b90 === null
      ? failed
        ? "offline"
        : "empty"
      : latestDay === null
        ? "empty"
        : "ok";
  return {
    adv: latestDay?.adv ?? null,
    advPct: latestDay?.advPct ?? null,
    decl: latestDay?.decl ?? null,
    dvol: latestDay?.dvol ?? null,
    final: latestDay?.final ?? null,
    recentEvents: (b90?.events ?? []).slice(0, 5).map((event) => ({
      date: event.date,
      detail: `${event.kind} (${event.tier}): ${event.upPct.toFixed(1)}% up-vol${event.advPct === null ? "" : `, ${event.advPct.toFixed(1)}% adv`}`,
      kind: event.kind,
      tier: event.tier,
    })),
    sessionDate: latestDay?.date ?? null,
    sourceAsOf: latestDay?.sourceAsOf ?? null,
    state: b90?.status?.state ?? null,
    status,
    upPct: latestDay?.upPct ?? null,
    uvol: latestDay?.uvol ?? null,
  };
};

const buildNetDriftSummary = (
  control: FlowControl | null
): DayTradingProgramBreadthPillar["netDrift"] => {
  const primaryDrift = control?.netDrift[0] ?? null;
  const total = primaryDrift?.totals.total ?? null;
  if (primaryDrift === null || total === null) return null;
  return {
    callMinusPutUsd: total.callMinusPutUsd,
    netCallPremiumUsd: total.netCallPremiumUsd,
    netPutPremiumUsd: total.netPutPremiumUsd,
    ticker: primaryDrift.ticker,
  };
};

const buildOffExchangeSummary = (
  group: FlowGroupId,
  pairedEtf: "SPY" | "QQQ",
  snapshot: FlowSnapshot | null,
  events: readonly FlowSnapshotEvent[] | null
): DayTradingProgramBreadthPillar["offExchange"] => {
  if (group !== "sp500") {
    return {
      recentPrints: [],
      share: null,
      status: "not_collected",
      symbol: pairedEtf,
    };
  }
  if (snapshot === null && events === null) {
    return {
      recentPrints: [],
      share: null,
      status: "offline",
      symbol: "SPY",
    };
  }
  const recentPrints = (events ?? []).slice(0, 6);
  const share = snapshot?.orderFlow.offExchangeShare ?? null;
  return {
    recentPrints,
    share,
    status: share !== null || recentPrints.length > 0 ? "ok" : "empty",
    symbol: "SPY",
  };
};

const buildProgramBreadthPillar = (
  inputs: DayTradingAssemblyInputs,
  group: FlowGroupId,
  pairedEtf: "SPY" | "QQQ"
): DayTradingProgramBreadthPillar => {
  const breadth90 = buildBreadth90Summary(
    inputs.breadth90,
    inputs.breadth90Failed
  );
  const netDrift = buildNetDriftSummary(inputs.control);
  const offExchange = buildOffExchangeSummary(
    group,
    pairedEtf,
    inputs.offExchangeSnapshot,
    inputs.offExchangeEvents
  );
  const sectorBreadth = summarizeSectorBreadth(
    inputs.sectorBreadth,
    inputs.sectorBreadthFailed
  );

  const allOffline =
    breadth90.status === "offline" &&
    netDrift === null &&
    (offExchange.status === "offline" ||
      offExchange.status === "not_collected") &&
    (sectorBreadth.status === "offline" ||
      sectorBreadth.status === "not_initialized");
  let status: DayTradingPillarStatus = "partial";
  if (allOffline) {
    status = "offline";
  } else if (
    breadth90.status === "ok" &&
    (netDrift !== null || sectorBreadth.status === "ok")
  ) {
    status = "ok";
  }

  return {
    asOf:
      inputs.breadth90?.status?.asOf ??
      inputs.breadth90?.days.at(-1)?.updatedAt ??
      null,
    breadth90,
    limitationNote:
      "Live intraday NYSE $TICK and $ADD 1-minute feeds are not connected in Vertex. Program wave context uses NYSE Breadth-90 UVOL/DVOL, intraday index net drift, SPY FINRA TRF off-exchange prints (S&P 500 group only), and daily GICS sector breadth.",
    netDrift,
    nyseTickFeed: {
      note: "Live NYSE $TICK / $ADD intraday tick stream is not connected in Vertex.",
      status: "not_connected",
    },
    offExchange,
    scope: "market_wide",
    sectorBreadth,
    sourceLabel:
      "NYSE Breadth-90 UVOL/DVOL, index net drift, SPY off-exchange prints, and GICS sector breadth",
    status,
  };
};

/** Pure deterministic assembly of day-trading-snapshot.v1 across all four intraday drivers. */
export const buildDayTradingSnapshot = (
  inputs: DayTradingAssemblyInputs
): DayTradingSnapshot => {
  const instrument = FLOW_INSTRUMENTS[inputs.symbol];
  const group = instrument.group;
  const pairedFuture = FLOW_GROUPS[group].future as FlowTapeSymbol;
  const pairedEtf = pairedEtfForGroup(group);
  const orderFlowSymbol: DayTradingSymbol =
    instrument.ticks === "none" ? pairedFuture : inputs.symbol;

  const icebergsAndStops = buildIcebergsPillar(inputs, pairedFuture);
  const optionsAndGamma = buildOptionsGammaPillar(inputs, pairedEtf);
  const algosAndTape = buildAlgosTapePillar(
    inputs,
    pairedFuture,
    orderFlowSymbol
  );
  const programAndBreadth = buildProgramBreadthPillar(inputs, group, pairedEtf);

  const statuses: readonly DayTradingPillarStatus[] = [
    icebergsAndStops.status,
    optionsAndGamma.status,
    algosAndTape.status,
    programAndBreadth.status,
  ];

  return {
    algosAndTape,
    generatedAt: inputs.now.toISOString(),
    group,
    icebergsAndStops,
    minutes: inputs.minutes,
    optionsAndGamma,
    pairedEtf,
    pairedFuture,
    programAndBreadth,
    researchOnlyNote: DAY_TRADING_RESEARCH_NOTE,
    schemaVersion: DAY_TRADING_VERSION,
    summary: {
      offlinePillars: statuses.filter((s) => s === "offline").length,
      partialPillars: statuses.filter((s) => s === "partial").length,
      readyPillars: statuses.filter((s) => s === "ok").length,
    },
    symbol: inputs.symbol,
    windowEnd: inputs.windowEnd.toISOString(),
    windowStart: inputs.windowStart.toISOString(),
  };
};
