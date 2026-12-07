import {
  FLOW_NET_DRIFT_PART_VALUES,
  FLOW_NET_DRIFT_TICKER_VALUES,
  FLOW_OPTION_TICKER_VALUES,
  FLOW_SOURCE_VALUES,
  FLOW_SYMBOL_VALUES,
} from "@darkfactory/db/schema";
import { describe, expect, it } from "vitest";

import {
  FLOW_EXPIRY_PARTS,
  FLOW_INDEX_OPTION_TICKERS,
  FLOW_OPTION_PRINT_SYMBOLS,
  FLOW_OPTION_TICKERS,
  FLOW_SOURCES,
  FLOW_SYMBOLS,
} from "../contracts/flow.ts";
import {
  absorptionOf,
  buildBook,
  buildMinuteFeatures,
  countStacks,
  findStacks,
  FLOW_GROUPS,
  FLOW_INSTRUMENTS,
  FLOW_OPTION_STREAMS,
  flowOptionStreamForSymbol,
  flowOptionSymbolForTicker,
  isFlowSymbol,
  flowSymbolForTicker,
} from "./flow-features.ts";
import type { SignedTrade } from "./flow-trade-signing.ts";

const T0 = 1_700_000_040; // a minute boundary (divisible by 60)

const signed = (
  t: number,
  price: number,
  size: number,
  side: SignedTrade["side"] = "buy",
  venue: string | null = "ARCA"
): SignedTrade => ({
  ask: null,
  bid: null,
  conditions: null,
  method: "quote",
  price,
  side,
  size,
  t,
  venue,
});

const levels = (
  entries: readonly [number, number, number][]
): Map<number, { buy: number; sell: number }> =>
  new Map(entries.map(([index, buy, sell]) => [index, { buy, sell }]));

describe("FLOW_INSTRUMENTS", () => {
  it("describes SPY and ES", () => {
    expect(FLOW_INSTRUMENTS.SPY).toMatchObject({
      largePrint: 10_000,
      optionsTicker: "SPY",
      secType: "STK",
    });
    expect(FLOW_INSTRUMENTS.ES).toMatchObject({
      deepTradeLimit: 40,
      exchange: "CME",
      largePrint: 50,
      optionsTicker: "SPX",
      secType: "CONTFUT",
    });
  });

  it("ES and NQ carry the measurement date of their deep-trade limit; SPY and QQQ have none", () => {
    expect(FLOW_INSTRUMENTS.ES).toMatchObject({
      deepTradeLimit: 40,
      deepTradeLimitMeasuredOn: "2026-11-13",
      largePrint: 50,
    });
    expect(FLOW_INSTRUMENTS.NQ).toMatchObject({
      deepTradeLimit: 10,
      deepTradeLimitMeasuredOn: "2026-11-13",
      largePrint: 10,
    });
    for (const symbol of ["SPY", "QQQ"] as const)
      expect(FLOW_INSTRUMENTS[symbol]).toMatchObject({
        deepTradeLimit: null,
        deepTradeLimitMeasuredOn: null,
      });
  });

  it("NQ lists the ticks and options sources and reads the streamed tape", () => {
    expect(FLOW_INSTRUMENTS.NQ.sources).toEqual([
      "ticks",
      "depth",
      "options",
      "gex",
      "net_drift",
    ]);
    expect(FLOW_INSTRUMENTS.NQ.ticks).toBe("stream");
  });

  it("ES and NQ read the streamed tape; SPY samples trades and quotes; QQQ reads no print", () => {
    expect(
      Object.fromEntries(
        Object.values(FLOW_INSTRUMENTS).map((instrument) => [
          instrument.symbol,
          instrument.ticks,
        ])
      )
    ).toEqual({
      ES: "stream",
      NQ: "stream",
      QQQ: "none",
      SPY: "trades_and_quotes",
    });
  });
});

describe("flow registry", () => {
  const sorted = (values: readonly string[]) => [...values].sort();

  it("lists every flow symbol once and every group names a registry future", () => {
    expect(sorted(Object.keys(FLOW_INSTRUMENTS))).toEqual(sorted(FLOW_SYMBOLS));
    for (const [symbol, instrument] of Object.entries(FLOW_INSTRUMENTS))
      expect(instrument.symbol).toBe(symbol);
    for (const [id, group] of Object.entries(FLOW_GROUPS)) {
      expect(group.id).toBe(id);
      expect(FLOW_INSTRUMENTS[group.future]).toMatchObject({
        group: id,
        kind: "future",
      });
    }
  });

  it("the schema symbol, ticker, source and part tuples equal the contract tuples", () => {
    expect(sorted(FLOW_SYMBOL_VALUES)).toEqual(sorted(FLOW_SYMBOLS));
    expect(sorted(FLOW_OPTION_TICKER_VALUES)).toEqual(
      sorted(FLOW_OPTION_TICKERS)
    );
    expect(sorted(FLOW_SOURCE_VALUES)).toEqual(sorted(FLOW_SOURCES));
    expect(sorted(FLOW_NET_DRIFT_TICKER_VALUES)).toEqual(
      sorted(FLOW_INDEX_OPTION_TICKERS)
    );
    expect(sorted(FLOW_NET_DRIFT_PART_VALUES)).toEqual(
      sorted(FLOW_EXPIRY_PARTS)
    );
  });

  it("maps each index option ticker to one flow symbol and every option ticker to one option stream", () => {
    for (const ticker of FLOW_INDEX_OPTION_TICKERS) {
      const symbol = flowSymbolForTicker(ticker);
      expect(FLOW_INSTRUMENTS[symbol].optionsTicker).toBe(ticker);
    }
    for (const ticker of FLOW_OPTION_TICKERS) {
      const symbol = flowOptionSymbolForTicker(ticker);
      expect(flowOptionStreamForSymbol(symbol).optionsTicker).toBe(ticker);
    }
    expect(sorted(Object.keys(FLOW_OPTION_STREAMS))).toEqual(
      sorted(FLOW_OPTION_PRINT_SYMBOLS)
    );
    expect(flowSymbolForTicker("SPX")).toBe("ES");
    expect(flowSymbolForTicker("NDX")).toBe("NQ");
    expect(flowOptionSymbolForTicker("IWM")).toBe("IWM");
    expect(flowOptionSymbolForTicker("NVDA")).toBe("NVDA");
    expect(isFlowSymbol("SPY")).toBe(true);
    expect(isFlowSymbol("IWM")).toBe(false);
    expect(isFlowSymbol("NVDA")).toBe(false);
  });
});

describe("countStacks", () => {
  it("counts a buy run of three adjacent imbalanced levels once", () => {
    expect(
      countStacks(
        levels([
          [1, 10, 0],
          [2, 10, 0],
          [3, 10, 0],
          [4, 10, 0],
        ])
      )
    ).toEqual({ buy: 1, sell: 0 });
  });

  it("counts a sell run", () => {
    expect(
      countStacks(
        levels([
          [10, 0, 9],
          [11, 0, 9],
          [12, 0, 9],
        ])
      )
    ).toEqual({ buy: 0, sell: 1 });
  });

  it("breaks a run on a price gap or a balanced level", () => {
    expect(
      countStacks(
        levels([
          [1, 10, 0],
          [2, 10, 0],
          [4, 10, 0],
          [5, 10, 0],
        ])
      )
    ).toEqual({ buy: 0, sell: 0 });
    // Level 2 buys 10 against 5 sells at level 1: below the 3:1 ratio.
    expect(
      countStacks(
        levels([
          [1, 10, 5],
          [2, 10, 0],
          [3, 10, 0],
        ])
      )
    ).toEqual({ buy: 0, sell: 0 });
  });

  it("returns zero for an empty map", () => {
    expect(countStacks(new Map())).toEqual({ buy: 0, sell: 0 });
  });
});

describe("findStacks", () => {
  it("returns start/end index and level count for contiguous buy and sell runs", () => {
    expect(
      findStacks(
        levels([
          [1, 10, 0],
          [2, 10, 0],
          [3, 10, 0],
          [4, 10, 0],
          [7, 0, 9],
          [8, 0, 9],
          [9, 0, 9],
        ])
      )
    ).toEqual([
      { endIndex: 4, levels: 4, side: "buy", startIndex: 1 },
      { endIndex: 9, levels: 3, side: "sell", startIndex: 7 },
    ]);
  });

  it("emits two distinct runs when separated by a price gap or balanced level", () => {
    expect(
      findStacks(
        levels([
          [1, 10, 0],
          [2, 10, 0],
          [3, 10, 0],
          [5, 10, 0],
          [6, 10, 0],
          [7, 10, 0],
        ])
      )
    ).toEqual([
      { endIndex: 3, levels: 3, side: "buy", startIndex: 1 },
      { endIndex: 7, levels: 3, side: "buy", startIndex: 5 },
    ]);
  });
});

describe("absorptionOf", () => {
  it("needs enough trades, volume and one-sided delta", () => {
    expect(absorptionOf(29, 100, 100, 1, 1)).toBeNull();
    expect(absorptionOf(30, 0, 0, 1, 1)).toBeNull();
    expect(absorptionOf(30, 100, 39, 1, 1)).toBeNull();
  });

  it("reads buy and sell absorption only when price did not follow", () => {
    expect(absorptionOf(30, 100, 50, 2, 2)).toBe("buy");
    expect(absorptionOf(30, 100, 50, 1, 2)).toBeNull();
    expect(absorptionOf(30, 100, -50, 2, 2)).toBe("sell");
    expect(absorptionOf(30, 100, -50, 2, 1)).toBeNull();
  });
});

describe("buildMinuteFeatures", () => {
  it("returns nothing for no trades", () => {
    expect(buildMinuteFeatures(FLOW_INSTRUMENTS.SPY, [], 0.01)).toEqual({
      deepPrints: [],
      events: [],
      minutes: [],
    });
  });

  it("buildMinuteFeatures returns the deep prints at or above the deep-trade limit, and none without a limit", () => {
    const trades = [
      signed(T0 + 70, 6870, 40),
      signed(T0 + 5, 6869, 39),
      signed(T0 + 10, 6869.25, 41, "sell"),
    ];
    expect(
      buildMinuteFeatures(FLOW_INSTRUMENTS.ES, trades, 0.25).deepPrints
    ).toEqual([trades[2], trades[0]]);
    expect(
      buildMinuteFeatures(FLOW_INSTRUMENTS.SPY, trades, 0.01).deepPrints
    ).toEqual([]);
  });

  it("aggregates a minute with large, off-exchange and unlabelled prints", () => {
    const trades = [
      signed(T0 + 50, 101, 20_000, "sell", "FINRA"),
      signed(T0 + 10, 100, 100, "buy", "ARCA"),
      signed(T0 + 20, 102, 10_000, "buy", null),
      signed(T0 + 30, 99, 300, "unknown", "IEX"),
      signed(T0 + 40, 100, 10_000, "unknown", "XYZ"),
    ];
    const { events, minutes } = buildMinuteFeatures(
      FLOW_INSTRUMENTS.SPY,
      trades,
      0.01
    );
    expect(minutes).toHaveLength(1);
    const [row] = minutes;
    expect(row).toMatchObject({
      absorption: null,
      buyVolume: 10_100,
      close: 101,
      coveredSeconds: 41,
      delta: 10_100 - 20_000,
      high: 102,
      largePrints: 3,
      largePrintVolume: 40_000,
      low: 99,
      offExchangeVolume: 20_000,
      open: 100,
      sellVolume: 20_000,
      stackedBuy: 0,
      stackedSell: 0,
      symbol: "SPY",
      trades: 5,
      volume: 40_400,
    });
    expect(row?.minute).toEqual(new Date(T0 * 1000));
    expect(row?.vwap).toBeCloseTo(
      (100 * 100 + 102 * 10_000 + 99 * 300 + 100 * 10_000 + 101 * 20_000) /
        40_400
    );
    expect(events.map((event) => [event.kind, event.direction])).toEqual([
      ["large_print", "bullish"],
      ["large_print", "neutral"],
      ["off_exchange_print", "bearish"],
    ]);
    expect(events[0]).toMatchObject({
      detail: "10000 @ 102, buy (quote rule)",
      key: `print:${T0 + 20}:102:10000:`,
      premium: null,
      source: "ibkr",
    });
    expect(events[1]?.detail).toBe("10000 @ 100 on XYZ, unsigned (quote rule)");
    expect(events[2]?.detail).toBe(
      "20000 @ 101 off-exchange (FINRA TRF), sell (quote rule)"
    );
    expect(events[2]?.key).toBe(`print:${T0 + 50}:101:20000:FINRA`);
  });

  it("covers partial first and last minutes and falls back to close for vwap", () => {
    const { minutes } = buildMinuteFeatures(
      FLOW_INSTRUMENTS.ES,
      [signed(T0 + 30, 5000, 0, "unknown"), signed(T0 + 65, 5001, 1)],
      0.25
    );
    expect(minutes.map((row) => row.coveredSeconds)).toEqual([30, 6]);
    expect(minutes[0]?.vwap).toBe(5000);
  });

  it("takes the covered seconds from the covered function in place of the first-to-last rule", () => {
    const asked: number[] = [];
    const coveredByMinute = new Map([
      [T0, 60],
      [T0 + 60, 12],
    ]);
    const { minutes } = buildMinuteFeatures(
      FLOW_INSTRUMENTS.ES,
      [signed(T0 + 30, 5000, 1), signed(T0 + 65, 5001, 1)],
      0.25,
      (minuteStart) => {
        asked.push(minuteStart);
        return coveredByMinute.get(minuteStart) ?? 0;
      }
    );
    // The function gets the epoch second of each minute start; the first-to-last rule gives 30 and 6.
    expect(asked).toEqual([T0, T0 + 60]);
    expect(minutes.map((row) => row.coveredSeconds)).toEqual([60, 12]);
  });

  it("flags exhaustion: higher highs on shrinking volume and delta", () => {
    const { events } = buildMinuteFeatures(
      FLOW_INSTRUMENTS.ES,
      [
        signed(T0, 100, 1),
        signed(T0 + 60, 100, 3),
        signed(T0 + 120, 101, 2),
        signed(T0 + 180, 102, 1),
        signed(T0 + 240, 101, 5),
        signed(T0 + 300, 100, 1),
      ],
      0.25
    );
    expect(events.filter((event) => event.kind === "exhaustion")).toEqual([
      {
        at: new Date((T0 + 180) * 1000),
        detail:
          "Higher highs on less fuel for 3 min: volume 3 → 1, delta 3 → 1",
        direction: "bearish",
        key: `exhaustion:up:${T0 + 60}`,
        kind: "exhaustion",
        premium: null,
        price: 102,
        size: 1,
        source: "ibkr",
        symbol: "ES",
      },
    ]);
  });

  it("holds back an exhaustion run that may still grow at either edge", () => {
    const atEdge = buildMinuteFeatures(
      FLOW_INSTRUMENTS.ES,
      [
        signed(T0, 100, 3),
        signed(T0 + 60, 101, 2),
        signed(T0 + 120, 102, 1),
        signed(T0 + 180, 101, 5),
        signed(T0 + 240, 100, 1),
      ],
      0.25
    );
    expect(atEdge.events.some((event) => event.kind === "exhaustion")).toBe(
      false
    );
  });

  it("flags bullish exhaustion after lower lows on fading selling", () => {
    const { events } = buildMinuteFeatures(
      FLOW_INSTRUMENTS.ES,
      [
        signed(T0, 100, 1, "sell"),
        signed(T0 + 60, 100, 3, "sell"),
        signed(T0 + 120, 99, 2, "sell"),
        signed(T0 + 180, 98, 1, "sell"),
        signed(T0 + 240, 99, 5, "sell"),
        signed(T0 + 300, 100, 1, "sell"),
      ],
      0.25
    );
    expect(
      events
        .filter((event) => event.kind === "exhaustion")
        .map(({ direction, detail, key }) => ({ detail, direction, key }))
    ).toEqual([
      {
        detail: "Lower lows on less fuel for 3 min: volume 3 → 1, delta 3 → 1",
        direction: "bullish",
        key: `exhaustion:down:${T0 + 60}`,
      },
    ]);
  });

  it("flags buy absorption", () => {
    const trades = Array.from({ length: 30 }, (_, index) =>
      signed(T0 + index, 100, 1, "buy")
    );
    const { events, minutes } = buildMinuteFeatures(
      FLOW_INSTRUMENTS.ES,
      trades,
      0.25
    );
    expect(minutes[0]?.absorption).toBe("buy");
    expect(events).toEqual([
      {
        at: new Date(T0 * 1000),
        detail: "Buying absorbed: delta 30 of 30",
        direction: "bearish",
        key: `absorption:${T0}`,
        kind: "absorption",
        premium: null,
        price: 100,
        size: 30,
        source: "ibkr",
        symbol: "ES",
      },
    ]);
  });

  it("flags sell absorption", () => {
    const trades = Array.from({ length: 30 }, (_, index) =>
      signed(T0 + index, 100, 1, "sell")
    );
    const { events } = buildMinuteFeatures(FLOW_INSTRUMENTS.ES, trades, 0.25);
    expect(events[0]).toMatchObject({
      detail: "Selling absorbed: delta -30 of 30",
      direction: "bullish",
      kind: "absorption",
    });
  });

  it("emits stacked imbalance events with singular and plural detail", () => {
    const buys = [1, 2, 3, 5, 6, 7].map((price, index) =>
      signed(T0 + index, price, 3, "buy")
    );
    const sells = [20, 21, 22].map((price, index) =>
      signed(T0 + 10 + index, price, 3, "sell")
    );
    const { events, minutes } = buildMinuteFeatures(
      FLOW_INSTRUMENTS.ES,
      [...buys, ...sells],
      1
    );
    expect(minutes[0]).toMatchObject({ stackedBuy: 2, stackedSell: 1 });
    const stacks = events.filter((event) => event.kind === "stacked_imbalance");
    expect(stacks).toEqual([
      expect.objectContaining({
        detail: "2 stacked buy imbalances (≥3:1 on ≥3 levels)",
        direction: "bullish",
        key: `stack:buy:${T0}`,
        price: 22,
        size: null,
      }),
      expect.objectContaining({
        detail: "1 stacked sell imbalance (≥3:1 on ≥3 levels)",
        direction: "bearish",
        key: `stack:sell:${T0}`,
      }),
    ]);
  });
});

describe("buildBook", () => {
  const at = new Date("2026-11-09T15:00:00Z");

  it("computes best prices, sizes and pressure", () => {
    expect(
      buildBook(
        "SPY",
        at,
        [
          { price: 99, size: 3 },
          { price: 100, size: 1 },
        ],
        [
          { price: 101, size: 2 },
          { price: 102, size: 2 },
        ],
        100
      )
    ).toEqual({
      askSize: 400,
      at,
      bestAsk: 101,
      bestBid: 100,
      bidSize: 400,
      levels: 4,
      pressure: 0,
      symbol: "SPY",
    });
  });

  it("handles empty sides", () => {
    expect(buildBook("ES", at, [], [], 1)).toEqual({
      askSize: 0,
      at,
      bestAsk: null,
      bestBid: null,
      bidSize: 0,
      levels: 0,
      pressure: null,
      symbol: "ES",
    });
    expect(buildBook("ES", at, [{ price: 1, size: 2 }], [], 1).pressure).toBe(
      1
    );
  });
});
