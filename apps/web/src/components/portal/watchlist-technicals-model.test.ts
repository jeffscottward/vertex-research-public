import { describe, expect, it } from "vitest";
import type { DailyBar } from "./watchlist-analytics.ts";
import {
  computeTechnicalRow,
  filterTechnicalRows,
  REGIME_META,
  type TechnicalRow,
} from "./watchlist-technicals-model.ts";

const makeSeries = (
  closes: readonly number[],
  volumeFn: (index: number) => number | null = () => 1000
): DailyBar[] =>
  closes.map((close, index) => ({
    close,
    day: 20_000 + index,
    high: close + 1,
    low: Math.max(0.01, close - 1),
    open: close,
    volume: volumeFn(index),
  }));

describe("computeTechnicalRow", () => {
  it("handles empty and short histories with explicit insufficient states", () => {
    const empty = computeTechnicalRow("EMPTY", []);
    expect(empty).toMatchObject({
      barCount: 0,
      bollingerPctB: null,
      changePct: null,
      close: null,
      emaTrend: "insufficient",
      macdCross: "insufficient",
      macdHistogram: null,
      regime: "insufficient",
      rsi14: null,
      rsiFlag: null,
      rvol20: null,
      rvolReason: "Need 21 bars with volume",
      score: null,
      symbol: "EMPTY",
    });

    const ten = computeTechnicalRow(
      "SHORT",
      makeSeries(Array.from({ length: 10 }, (_, i) => 100 + i))
    );
    expect(ten.changePct).toBeCloseTo(((109 - 108) / 108) * 100, 6);
    expect(ten.rsi14).toBeNull();
    expect(ten.regime).toBe("insufficient");
  });

  it("identifies strong bullish uptrend, overbought RSI, and RVOL", () => {
    const closes = Array.from(
      { length: 65 },
      (_, i) => 100 + i * 1.2 + i * i * 0.02
    );
    const row = computeTechnicalRow(
      "NVDA",
      makeSeries(closes, (i) => (i === 64 ? 2500 : 1000))
    );
    expect(row.emaTrend).toBe("uptrend");
    expect(row.rsi14).toBeGreaterThan(70);
    expect(row.rsiFlag).toBe("overbought");
    expect(row.rvol20).toBeCloseTo(2.5, 6);
    expect(row.rvolReason).toBeNull();
    expect(row.bollingerPctB).toBeGreaterThan(0.6);
    expect(row.score).toBe(4);
    expect(row.regime).toBe("strong-bullish");
    expect(REGIME_META[row.regime]).toEqual({
      label: "Strong bullish",
      status: "success",
    });
  });

  it("identifies strong bearish downtrend and oversold RSI", () => {
    const closes = Array.from(
      { length: 65 },
      (_, i) => 300 - i * 1.2 - i * i * 0.02
    );
    const row = computeTechnicalRow("BEAR", makeSeries(closes));
    expect(row.emaTrend).toBe("downtrend");
    expect(row.rsi14).toBeLessThan(30);
    expect(row.rsiFlag).toBe("oversold");
    expect(row.bollingerPctB).toBeLessThan(0.4);
    expect(row.score).toBe(-4);
    expect(row.regime).toBe("strong-bearish");
  });

  it("maps flat warmup-complete series to neutral RSI 50 and handles missing/zero volume", () => {
    const flat = makeSeries(Array.from({ length: 60 }, () => 100));
    const flatRow = computeTechnicalRow("FLAT", flat);
    expect(flatRow.rsi14).toBe(50);
    expect(flatRow.rsiFlag).toBeNull();
    expect(flatRow.emaTrend).toBe("mixed");
    expect(flatRow.bollingerPctB).toBeNull();
    expect(flatRow.score).toBe(0);
    expect(flatRow.regime).toBe("neutral");

    const zeroVol = computeTechnicalRow(
      "ZVOL",
      makeSeries(
        Array.from({ length: 30 }, (_, i) => 100 + (i % 2)),
        () => 0
      )
    );
    expect(zeroVol.rvol20).toBeNull();
    expect(zeroVol.rvolReason).toBe("Prior 20-day volume is zero");

    const missingVol = computeTechnicalRow(
      "NVOL",
      makeSeries(
        Array.from({ length: 30 }, (_, i) => 100 + i),
        (i) => (i === 15 ? null : 1000)
      )
    );
    expect(missingVol.rvol20).toBeNull();
    expect(missingVol.rvolReason).toBe("No volume in bar feed");
  });

  it("detects bullish and bearish MACD crossovers and classifies mild bullish/bearish regimes", () => {
    // Downward phase followed by a sharp rally to trigger a fresh bullish MACD histogram cross.
    const turnUp: number[] = [];
    for (let i = 0; i < 40; i += 1) turnUp.push(200 - i * 1.0 - i * i * 0.02);
    const bottom = turnUp.at(-1) as number;
    for (let i = 1; i <= 25; i += 1) turnUp.push(bottom + i * 3.5);
    const foundBull = (() => {
      for (let len = 41; len <= turnUp.length; len += 1) {
        const candidate = computeTechnicalRow(
          "UP",
          makeSeries(turnUp.slice(0, len))
        );
        if (candidate.macdCross === "bullish") return candidate;
      }
      return null;
    })();
    expect(foundBull?.macdCross).toBe("bullish");

    // Upward phase followed by a sharp drop to trigger a fresh bearish MACD histogram cross.
    const turnDown: number[] = [];
    for (let i = 0; i < 40; i += 1) turnDown.push(100 + i * 1.0 + i * i * 0.02);
    const peak = turnDown.at(-1) as number;
    for (let i = 1; i <= 25; i += 1) turnDown.push(peak - i * 3.5);
    const foundBear = (() => {
      for (let len = 41; len <= turnDown.length; len += 1) {
        const candidate = computeTechnicalRow(
          "DN",
          makeSeries(turnDown.slice(0, len))
        );
        if (candidate.macdCross === "bearish") return candidate;
      }
      return null;
    })();
    expect(foundBear?.macdCross).toBe("bearish");

    // Verify 1-bar-ago crossover fallback (prior pair when latest pair did not cross).
    const foundDelayed = (() => {
      for (let len = 42; len <= turnUp.length; len += 1) {
        const prev = computeTechnicalRow(
          "UP",
          makeSeries(turnUp.slice(0, len - 1))
        );
        const curr = computeTechnicalRow(
          "UP",
          makeSeries(turnUp.slice(0, len))
        );
        if (prev.macdCross === "bullish" && curr.macdCross === "bullish")
          return curr;
      }
      return null;
    })();
    expect(foundDelayed?.macdCross).toBe("bullish");

    // Mild bullish (score 1..2) and mild bearish (score -2..-1) regimes.
    const mildUp = computeTechnicalRow(
      "MUP",
      makeSeries([
        ...Array.from({ length: 50 }, () => 100),
        100.2,
        100.4,
        100.3,
      ])
    );
    expect(["bullish", "strong-bullish"]).toContain(mildUp.regime);

    const mildDown = computeTechnicalRow(
      "MDN",
      makeSeries([...Array.from({ length: 50 }, () => 100), 99.8, 99.6, 99.7])
    );
    expect(["bearish", "strong-bearish"]).toContain(mildDown.regime);

    // Exactly 35 bars produces 2 valid MACD histogram points (no 3rd point for prior-pair scan).
    const twoHist = computeTechnicalRow(
      "TWO",
      makeSeries(Array.from({ length: 35 }, (_, i) => 100 + i * 0.5))
    );
    expect(twoHist.macdCross).toBe("none");
  });
});

describe("filterTechnicalRows", () => {
  const row = (overrides: Partial<TechnicalRow>): TechnicalRow => ({
    barCount: 60,
    bollingerPctB: 0.5,
    changePct: 0,
    close: 100,
    emaTrend: "mixed",
    macdCross: "none",
    macdHistogram: 0,
    regime: "neutral",
    rsi14: 50,
    rsiFlag: null,
    rvol20: 1,
    rvolReason: null,
    score: 0,
    symbol: "AAA",
    ...overrides,
  });

  const rows: readonly TechnicalRow[] = [
    row({
      regime: "strong-bullish",
      rsi14: 75,
      rsiFlag: "overbought",
      symbol: "NVDA",
    }),
    row({ macdCross: "bullish", regime: "bullish", rsi14: 58, symbol: "MSFT" }),
    row({ regime: "neutral", rsi14: 50, symbol: "SPY" }),
    row({ macdCross: "bearish", regime: "bearish", rsi14: 40, symbol: "IWM" }),
    row({
      regime: "strong-bearish",
      rsi14: 24,
      rsiFlag: "oversold",
      symbol: "BABA",
    }),
  ];

  it("filters by every pill predicate accurately", () => {
    expect(filterTechnicalRows(rows, "all").map((r) => r.symbol)).toEqual([
      "NVDA",
      "MSFT",
      "SPY",
      "IWM",
      "BABA",
    ]);
    expect(filterTechnicalRows(rows, "bullish").map((r) => r.symbol)).toEqual([
      "NVDA",
      "MSFT",
    ]);
    expect(filterTechnicalRows(rows, "bearish").map((r) => r.symbol)).toEqual([
      "IWM",
      "BABA",
    ]);
    expect(filterTechnicalRows(rows, "oversold").map((r) => r.symbol)).toEqual([
      "BABA",
    ]);
    expect(
      filterTechnicalRows(rows, "overbought").map((r) => r.symbol)
    ).toEqual(["NVDA"]);
    expect(
      filterTechnicalRows(rows, "macd-cross").map((r) => r.symbol)
    ).toEqual(["MSFT", "IWM"]);
  });
});
