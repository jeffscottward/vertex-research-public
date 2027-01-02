// What: turns one sample of signed IBKR prints into per-minute order-flow features and derived
// events (large prints, off-exchange prints, absorption, stacked imbalances, exhaustion), and one depth
// snapshot into book pressure. Pure; the collector (server/flow-collect.ts) stores the result.
// Doc: docs/vertex-rebuild/flow-pipeline.md.
import {
  FLOW_SYMBOLS,
  type FlowDirection,
  type FlowEventKind,
  type FlowGroupId,
  type FlowIndexOptionTicker,
  type FlowOptionPrintSymbol,
  type FlowOptionTicker,
  type FlowSource,
  type FlowSymbol,
} from "../contracts/flow.ts";
import { findExhaustion } from "./flow-exhaustion.ts";
import type { SignedTrade } from "./flow-trade-signing.ts";

export type { FlowGroupId } from "../contracts/flow.ts";

export type FlowInstrument = Readonly<{
  symbol: FlowSymbol;
  secType: "STK" | "CONTFUT";
  exchange?: "CME";
  kind: "future" | "etf";
  /** Index group of the instrument (FLOW_GROUPS). */
  group: FlowGroupId;
  /** "stock": 09:30 to 16:00 New York; "globex": the futures week. */
  session: "stock" | "globex";
  minTick: number;
  /** The sources the collector reads for this symbol. */
  sources: readonly FlowSource[];
  /**
   * How the collector reads the prints: "trades_and_quotes" is a sample of the newest prints and
   * quotes; "stream" is the streamed tape of vertex-history (every print); "none" reads no print.
   */
  ticks: "trades_and_quotes" | "stream" | "none";
  /** True when off-exchange prints are part of the tape (stocks and ETFs). */
  offExchange: boolean;
  /** One sentence for the snapshot notes. */
  note: string;
  optionsTicker: FlowIndexOptionTicker;
  /** Prints at or above this size are large prints (shares for SPY, contracts for ES). */
  largePrint: number;
  /** Options prints at or above this premium become events. */
  optionEventPremium: number;
  /**
   * Deep trades: single prints at or above this size (contracts), the size that about the largest
   * 0.1% of prints reach (14 samples of 1000 prints per market, 2026-11-13). Separate from
   * largePrint, which keeps its value and its meaning. Null: no deep trades for this instrument.
   */
  deepTradeLimit: number | null;
  /** ISO date of the deep-trade limit measurement, or null without a limit. */
  deepTradeLimitMeasuredOn: string | null;
}>;

export const FLOW_INSTRUMENTS: Readonly<Record<FlowSymbol, FlowInstrument>> = {
  ES: {
    deepTradeLimit: 40,
    deepTradeLimitMeasuredOn: "2026-11-13",
    exchange: "CME",
    group: "sp500",
    kind: "future",
    largePrint: 50,
    minTick: 0.25,
    note: "ES options context uses SPX options; SPX levels are shifted by the ES − SPX basis.",
    offExchange: false,
    optionEventPremium: 1_000_000,
    optionsTicker: "SPX",
    secType: "CONTFUT",
    session: "globex",
    sources: ["ticks", "depth", "options", "gex", "net_drift"],
    symbol: "ES",
    ticks: "stream",
  },
  NQ: {
    deepTradeLimit: 10,
    deepTradeLimitMeasuredOn: "2026-11-13",
    exchange: "CME",
    group: "nasdaq100",
    kind: "future",
    largePrint: 10,
    minTick: 0.25,
    note: "NQ options context uses NDX options; NDX levels are shifted by the NQ − NDX basis.",
    offExchange: false,
    optionEventPremium: 1_000_000,
    optionsTicker: "NDX",
    secType: "CONTFUT",
    session: "globex",
    sources: ["ticks", "depth", "options", "gex", "net_drift"],
    symbol: "NQ",
    ticks: "stream",
  },
  QQQ: {
    deepTradeLimit: null,
    deepTradeLimitMeasuredOn: null,
    group: "nasdaq100",
    kind: "etf",
    largePrint: 10_000,
    minTick: 0.01,
    note: "QQQ book is IEX depth plus top of book from other venues (no paid venue books).",
    offExchange: true,
    optionEventPremium: 500_000,
    optionsTicker: "QQQ",
    secType: "STK",
    session: "stock",
    sources: ["depth", "options", "gex", "net_drift"],
    symbol: "QQQ",
    ticks: "none",
  },
  SPY: {
    deepTradeLimit: null,
    deepTradeLimitMeasuredOn: null,
    group: "sp500",
    kind: "etf",
    largePrint: 10_000,
    minTick: 0.01,
    note: "SPY book is IEX depth plus top of book from other venues (no paid venue books).",
    offExchange: true,
    optionEventPremium: 500_000,
    optionsTicker: "SPY",
    secType: "STK",
    session: "stock",
    // market_premium and whale_oi cover every ticker; their attempts are recorded under SPY
    // (flow_samples.symbol).
    sources: [
      "ticks",
      "depth",
      "options",
      "gex",
      "net_drift",
      "market_premium",
      "whale_oi",
    ],
    symbol: "SPY",
    ticks: "trades_and_quotes",
  },
};

/** One index group: its future, the options ticker that decides the options side, and its check ticker. */
export type FlowGroup = Readonly<{
  id: FlowGroupId;
  label: string;
  future: FlowSymbol;
  primaryTicker: FlowIndexOptionTicker;
  checkTicker: FlowIndexOptionTicker;
}>;

export const FLOW_GROUPS: Readonly<Record<FlowGroupId, FlowGroup>> = {
  nasdaq100: {
    checkTicker: "NDX",
    future: "NQ",
    id: "nasdaq100",
    label: "Nasdaq 100",
    primaryTicker: "QQQ",
  },
  sp500: {
    checkTicker: "SPY",
    future: "ES",
    id: "sp500",
    label: "S&P 500",
    primaryTicker: "SPX",
  },
};

/** The one flow symbol whose options ticker is the ticker (SPX: ES, NDX: NQ). */
const SYMBOL_OF_TICKER: Readonly<Record<FlowIndexOptionTicker, FlowSymbol>> = {
  NDX: "NQ",
  QQQ: "QQQ",
  SPX: "ES",
  SPY: "SPY",
};
export const flowSymbolForTicker = (
  ticker: FlowIndexOptionTicker
): FlowSymbol => SYMBOL_OF_TICKER[ticker];

export type FlowOptionParity = "even" | "odd";
/**
 * One live QuantData option-print stream. Separate from FLOW_INSTRUMENTS so option-only tickers
 * (IWM, NVDA) add zero IBKR requests and carry their own close hour (16:15 ET for index/broad-ETF
 * options, 16:00 ET for single-stock equity options).
 */
export type FlowOptionStream = Readonly<{
  symbol: FlowOptionPrintSymbol;
  optionsTicker: FlowOptionTicker;
  parity: FlowOptionParity;
  optionEventPremium: number;
  closeMinuteEt: number;
}>;

export const FLOW_OPTION_STREAMS: Readonly<
  Record<FlowOptionPrintSymbol, FlowOptionStream>
> = {
  ES: {
    closeMinuteEt: 16 * 60 + 15,
    optionEventPremium: 1_000_000,
    optionsTicker: "SPX",
    parity: "even",
    symbol: "ES",
  },
  IWM: {
    closeMinuteEt: 16 * 60 + 15,
    optionEventPremium: 500_000,
    optionsTicker: "IWM",
    parity: "even",
    symbol: "IWM",
  },
  NQ: {
    closeMinuteEt: 16 * 60 + 15,
    optionEventPremium: 1_000_000,
    optionsTicker: "NDX",
    parity: "odd",
    symbol: "NQ",
  },
  NVDA: {
    closeMinuteEt: 16 * 60,
    optionEventPremium: 500_000,
    optionsTicker: "NVDA",
    parity: "odd",
    symbol: "NVDA",
  },
  QQQ: {
    closeMinuteEt: 16 * 60 + 15,
    optionEventPremium: 500_000,
    optionsTicker: "QQQ",
    parity: "odd",
    symbol: "QQQ",
  },
  SPY: {
    closeMinuteEt: 16 * 60 + 15,
    optionEventPremium: 500_000,
    optionsTicker: "SPY",
    parity: "even",
    symbol: "SPY",
  },
};

const OPTION_SYMBOL_OF_TICKER: Readonly<
  Record<FlowOptionTicker, FlowOptionPrintSymbol>
> = {
  IWM: "IWM",
  NDX: "NQ",
  NVDA: "NVDA",
  QQQ: "QQQ",
  SPX: "ES",
  SPY: "SPY",
};

export const flowOptionSymbolForTicker = (
  ticker: FlowOptionTicker
): FlowOptionPrintSymbol => OPTION_SYMBOL_OF_TICKER[ticker];

export const flowOptionStreamForSymbol = (
  symbol: FlowOptionPrintSymbol
): FlowOptionStream => FLOW_OPTION_STREAMS[symbol];

const FLOW_SYMBOL_SET = new Set<string>(FLOW_SYMBOLS);
export const isFlowSymbol = (
  symbol: FlowOptionPrintSymbol
): symbol is FlowSymbol => FLOW_SYMBOL_SET.has(symbol);

export type FlowMinuteRow = Readonly<{
  symbol: FlowSymbol;
  minute: Date;
  trades: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  open: number;
  high: number;
  low: number;
  close: number;
  vwap: number;
  coveredSeconds: number;
  largePrints: number;
  largePrintVolume: number;
  offExchangeVolume: number;
  stackedBuy: number;
  stackedSell: number;
  absorption: "buy" | "sell" | null;
}>;

export type FlowEventRow = Readonly<{
  symbol: FlowOptionPrintSymbol;
  key: string;
  at: Date;
  kind: FlowEventKind;
  direction: FlowDirection;
  price: number | null;
  size: number | null;
  premium: number | null;
  detail: string;
  source: "ibkr" | "quantdata";
}>;

export const IMBALANCE_RATIO = 3;
export const STACK_LEVELS = 3;
export const ABSORPTION_DELTA_RATIO = 0.4;
export const ABSORPTION_MIN_TRADES = 30;

export type LevelCell = Readonly<{
  buy: number;
  sell: number;
}>;
interface Stacks {
  buy: number;
  sell: number;
}
export type AbsorptionSide = "buy" | "sell";
type Absorption = AbsorptionSide | null;

export type StackedImbalanceRun = Readonly<{
  side: "buy" | "sell";
  /** Lowest tick index in the contiguous stack (inclusive). */
  startIndex: number;
  /** Highest tick index in the contiguous stack (inclusive). */
  endIndex: number;
  /** Number of contiguous imbalanced levels (>= STACK_LEVELS). */
  levels: number;
}>;

const sideDirection = (side: SignedTrade["side"]): FlowDirection => {
  if (side === "buy") return "bullish";
  if (side === "sell") return "bearish";
  return "neutral";
};

// Diagonal imbalance stacks on integer tick indexes: buy volume at level i against sell volume at
// i − 1 (buy side), sell volume at i against buy volume at i + 1 (sell side). A run of 3+
// adjacent imbalanced levels counts as one stack; a price gap breaks the run.
export const findStacks = (
  levels: ReadonlyMap<number, LevelCell>
): StackedImbalanceRun[] => {
  const rows = [...levels.entries()].sort((a, b) => a[0] - b[0]);
  const runs: StackedImbalanceRun[] = [];
  for (const side of ["buy", "sell"] as const) {
    const step = side === "buy" ? -1 : 1;
    const opposite = side === "buy" ? "sell" : "buy";
    let runStart = Number.NaN;
    let runEnd = Number.NaN;
    let run = 0;
    let previous = Number.NaN;
    const flush = () => {
      if (run >= STACK_LEVELS)
        runs.push({
          endIndex: runEnd,
          levels: run,
          side,
          startIndex: runStart,
        });
    };
    for (const [index, cell] of rows) {
      const theirs = levels.get(index + step)?.[opposite] ?? 0;
      const hit =
        cell[side] > 0 && cell[side] >= IMBALANCE_RATIO * Math.max(theirs, 1);
      const adjacent = index === previous + 1;
      if (hit) {
        if (adjacent && run > 0) {
          run += 1;
          runEnd = index;
        } else {
          flush();
          runStart = index;
          runEnd = index;
          run = 1;
        }
      } else {
        flush();
        run = 0;
      }
      previous = index;
    }
    flush();
  }
  return runs;
};

export const countStacks = (levels: ReadonlyMap<number, LevelCell>): Stacks => {
  const stacks = { buy: 0, sell: 0 };
  for (const run of findStacks(levels)) stacks[run.side] += 1;
  return stacks;
};

/** Strong one-sided aggression (30+ trades, |delta| ≥ 40% of volume) that did not move price its way. */
export const absorptionOf = (
  trades: number,
  volume: number,
  delta: number,
  open: number,
  close: number
): Absorption => {
  if (trades < ABSORPTION_MIN_TRADES || volume <= 0) return null;
  if (Math.abs(delta) / volume < ABSORPTION_DELTA_RATIO) return null;
  if (delta > 0) return close <= open ? "buy" : null;
  return close >= open ? "sell" : null;
};

const venueLabel = (venue: string | null): string => {
  if (venue === "FINRA") return " off-exchange (FINRA TRF)";
  return venue ? ` on ${venue}` : "";
};

const printEvent = (symbol: FlowSymbol, trade: SignedTrade): FlowEventRow => ({
  at: new Date(trade.t * 1000),
  detail: `${trade.size} @ ${trade.price}${venueLabel(trade.venue)}, ${trade.side === "unknown" ? "unsigned" : trade.side} (${trade.method} rule)`,
  direction: sideDirection(trade.side),
  key: `print:${trade.t}:${trade.price}:${trade.size}:${trade.venue ?? ""}`,
  kind: trade.venue === "FINRA" ? "off_exchange_print" : "large_print",
  premium: null,
  price: trade.price,
  size: trade.size,
  source: "ibkr",
  symbol,
});

interface MinuteTotals {
  buy: number;
  /** Prints at or above the deep-trade limit, in time order (empty without a limit). */
  deep: SignedTrade[];
  high: number;
  large: number;
  largeVolume: number;
  levels: Map<number, { buy: number; sell: number }>;
  low: number;
  notional: number;
  offExchange: number;
  prints: FlowEventRow[];
  sell: number;
  volume: number;
}

const totalMinute = (
  instrument: FlowInstrument,
  group: readonly SignedTrade[],
  minTick: number
): MinuteTotals => {
  const totals: MinuteTotals = {
    buy: 0,
    deep: [],
    high: Number.NEGATIVE_INFINITY,
    large: 0,
    largeVolume: 0,
    levels: new Map(),
    low: Number.POSITIVE_INFINITY,
    notional: 0,
    offExchange: 0,
    prints: [],
    sell: 0,
    volume: 0,
  };
  for (const trade of group) {
    totals.volume += trade.size;
    totals.notional += trade.size * trade.price;
    totals.high = Math.max(totals.high, trade.price);
    totals.low = Math.min(totals.low, trade.price);
    if (trade.venue === "FINRA") totals.offExchange += trade.size;
    if (trade.side !== "unknown") {
      totals[trade.side] += trade.size;
      const index = Math.round(trade.price / minTick);
      const cell = totals.levels.get(index) ?? { buy: 0, sell: 0 };
      cell[trade.side] += trade.size;
      totals.levels.set(index, cell);
    }
    if (trade.size >= instrument.largePrint) {
      totals.large += 1;
      totals.largeVolume += trade.size;
      totals.prints.push(printEvent(instrument.symbol, trade));
    }
    if (
      instrument.deepTradeLimit !== null &&
      trade.size >= instrument.deepTradeLimit
    )
      totals.deep.push(trade);
  }
  return totals;
};

const minuteEvents = (
  symbol: FlowSymbol,
  minute: number,
  close: number,
  totals: MinuteTotals,
  absorption: Absorption,
  stacks: Stacks
): FlowEventRow[] => {
  const at = new Date(minute * 1000);
  const delta = totals.buy - totals.sell;
  const events: FlowEventRow[] = [...totals.prints];
  if (absorption !== null)
    events.push({
      at,
      detail: `${absorption === "buy" ? "Buying" : "Selling"} absorbed: delta ${delta} of ${totals.volume}`,
      direction: absorption === "buy" ? "bearish" : "bullish",
      key: `absorption:${minute}`,
      kind: "absorption",
      premium: null,
      price: close,
      size: totals.volume,
      source: "ibkr",
      symbol,
    });
  for (const side of ["buy", "sell"] as const)
    if (stacks[side] > 0)
      events.push({
        at,
        detail: `${stacks[side]} stacked ${side} imbalance${stacks[side] > 1 ? "s" : ""} (≥${IMBALANCE_RATIO}:1 on ≥${STACK_LEVELS} levels)`,
        direction: side === "buy" ? "bullish" : "bearish",
        key: `stack:${side}:${minute}`,
        kind: "stacked_imbalance",
        premium: null,
        price: close,
        size: null,
        source: "ibkr",
        symbol,
      });
  return events;
};

export type MinuteFeatures = Readonly<{
  minutes: FlowMinuteRow[];
  events: FlowEventRow[];
  /** Prints of the sample at or above the deep-trade limit, in time order; empty without a limit. */
  deepPrints: readonly SignedTrade[];
}>;

const groupByMinute = (
  trades: readonly SignedTrade[]
): Map<number, SignedTrade[]> => {
  const groups = new Map<number, SignedTrade[]>();
  for (const trade of trades) {
    const minute = Math.floor(trade.t / 60) * 60;
    const group = groups.get(minute);
    if (group) group.push(trade);
    else groups.set(minute, [trade]);
  }
  return groups;
};

/**
 * Per-minute features of one tick sample. The sample covers [first print, last print]; each
 * minute records how many of its seconds lie inside that window (coveredSeconds), so a reader can
 * tell a quiet minute from an unsampled one. The streamed tape passes covered: it gets the epoch
 * second of the minute start and returns the covered seconds of that minute (0 to 60), which
 * replace the first-print to last-print rule.
 */
export const buildMinuteFeatures = (
  instrument: FlowInstrument,
  trades: readonly SignedTrade[],
  minTick: number,
  covered?: (minuteStart: number) => number
): MinuteFeatures => {
  const ordered = [...trades].sort((a, b) => a.t - b.t);
  const first = ordered[0]?.t ?? 0;
  const last = ordered.at(-1)?.t ?? 0;
  const minutes: FlowMinuteRow[] = [];
  const events: FlowEventRow[] = [];
  const deepPrints: SignedTrade[] = [];
  const { symbol } = instrument;
  for (const [minute, group] of groupByMinute(ordered)) {
    const totals = totalMinute(instrument, group, minTick);
    deepPrints.push(...totals.deep);
    const open = (group[0] as SignedTrade).price;
    const close = (group.at(-1) as SignedTrade).price;
    const delta = totals.buy - totals.sell;
    const stacks = countStacks(totals.levels);
    const absorption = absorptionOf(
      group.length,
      totals.volume,
      delta,
      open,
      close
    );
    events.push(
      ...minuteEvents(symbol, minute, close, totals, absorption, stacks)
    );
    minutes.push({
      absorption,
      buyVolume: totals.buy,
      close,
      coveredSeconds:
        covered === undefined
          ? Math.min(minute + 60, last + 1) - Math.max(minute, first)
          : covered(minute),
      delta,
      high: totals.high,
      largePrints: totals.large,
      largePrintVolume: totals.largeVolume,
      low: totals.low,
      minute: new Date(minute * 1000),
      offExchangeVolume: totals.offExchange,
      open,
      sellVolume: totals.sell,
      stackedBuy: stacks.buy,
      stackedSell: stacks.sell,
      symbol,
      trades: group.length,
      volume: totals.volume,
      vwap: totals.volume > 0 ? totals.notional / totals.volume : close,
    });
  }
  // Exhaustion only over fully covered minutes, and only for runs with a full minute on both
  // sides: such a run cannot grow either way in a later sample, so its key (start) is stable.
  const full = minutes.filter((row) => row.coveredSeconds === 60);
  const closes = new Map(full.map((row) => [row.minute.getTime(), row.close]));
  const fullStarts = [...closes.keys()].map((ms) => ms / 1000);
  const firstFull = Math.min(...fullStarts);
  const lastFull = Math.max(...fullStarts);
  const fullTrades = ordered.filter((trade) =>
    closes.has(Math.floor(trade.t / 60) * 60_000)
  );
  for (const run of findExhaustion(fullTrades, 60))
    if (run.start > firstFull && run.end < lastFull)
      events.push({
        at: new Date(run.end * 1000),
        detail: `${run.direction === "up" ? "Higher highs" : "Lower lows"} on less fuel for ${run.buckets} min: volume ${run.firstVolume} → ${run.lastVolume}, delta ${run.firstDelta} → ${run.lastDelta}`,
        direction: run.direction === "up" ? "bearish" : "bullish",
        key: `exhaustion:${run.direction}:${run.start}`,
        kind: "exhaustion",
        premium: null,
        price: closes.get(run.end * 1000) as number,
        size: run.lastVolume,
        source: "ibkr",
        symbol,
      });
  return { deepPrints, events, minutes };
};

export type FlowBookRow = Readonly<{
  symbol: FlowSymbol;
  at: Date;
  bestBid: number | null;
  bestAsk: number | null;
  bidSize: number;
  askSize: number;
  pressure: number | null;
  levels: number;
}>;

type DepthLevel = Readonly<{ price: number; size: number }>;

/** Book pressure of one depth snapshot: (bid size − ask size) ÷ total, −1..1. */
export const buildBook = (
  symbol: FlowSymbol,
  at: Date,
  bids: readonly DepthLevel[],
  asks: readonly DepthLevel[],
  sizeMultiplier: number
): FlowBookRow => {
  const bidSize =
    bids.reduce((sum, level) => sum + level.size, 0) * sizeMultiplier;
  const askSize =
    asks.reduce((sum, level) => sum + level.size, 0) * sizeMultiplier;
  const total = bidSize + askSize;
  return {
    askSize,
    at,
    bestAsk:
      asks.length > 0 ? Math.min(...asks.map((level) => level.price)) : null,
    bestBid:
      bids.length > 0 ? Math.max(...bids.map((level) => level.price)) : null,
    bidSize,
    levels: bids.length + asks.length,
    pressure: total > 0 ? (bidSize - askSize) / total : null,
    symbol,
  };
};
