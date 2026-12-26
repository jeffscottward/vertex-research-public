import { describe, expect, it } from "vitest";

import { createRandom } from "./backtest-analytics.ts";
import {
  MARKET_EDGE_GAPS_MAX,
  RunMarketEdgeSchema,
} from "./contracts/market-edge.ts";
import { isNyseTradingDay } from "./nyse-calendar.ts";
import { edgesFor, type SeriesPoint, timeSeries } from "./portfolio-edge.ts";
import { closePoints, runMarketEdge } from "./run-market-edge.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const START = Date.UTC(2015, 0, 2) / DAY;

/** The first `count` NYSE trading days from 2015-01-02, at UTC midnight. */
const tradingDays = (count: number): number[] => {
  const days: number[] = [];
  for (let day = START; days.length < count; day += 1)
    if (isNyseTradingDay(day)) days.push(day * DAY);
  return days;
};

/** Seeded market closes, and a run with beta 0.5 and its own noise. */
const pair = (times: readonly number[]) => {
  const random = createRandom(7);
  let [close, equity] = [200, 10_000];
  const market: SeriesPoint[] = [];
  const run: SeriesPoint[] = [];
  for (const t of times) {
    const move = 0.0004 + 0.02 * (random() - 0.5);
    close *= 1 + move;
    equity *= 1 + 0.5 * move + 0.0001 + 0.01 * (random() - 0.5);
    market.push({ t, value: close });
    run.push({ t, value: equity });
  }
  return { market, run };
};

const iso = (t: number | undefined) =>
  new Date(t as number).toISOString().slice(0, 10);
const { market, run } = pair(tradingDays(1000));

describe("runMarketEdge", () => {
  it("gives the numbers of the combination edge test for the same run", () => {
    const result = runMarketEdge(run, market, null);
    const [expected] = edgesFor(
      [{ series: timeSeries(run), weight: 1 }],
      timeSeries(market)
    );
    expect(result.edge).toEqual(expected?.benchmark);
    expect(result.edge?.beta).toBeCloseTo(0.5, 1);
    expect(result).toMatchObject({
      edge: { observations: 999 },
      missing: { days: 0, gaps: [], gapsTotal: 0, runDays: 1000 },
      reason: null,
      shared: { from: "2015-01-02", returns: 999, to: iso(run.at(-1)?.t) },
      sourceReason: null,
      symbol: "SPY",
    });
    expect(RunMarketEdgeSchema.parse(result)).toEqual(result);
  });

  it("names missing closes with their dates and never fills them", () => {
    // Three neighbouring days and one single day have no close.
    const holes = new Set([100, 101, 102, 500]);
    const closes = market.filter((_, index) => !holes.has(index));
    const result = runMarketEdge(run, closes, null);
    expect(result.missing).toEqual({
      days: 4,
      gaps: [
        { days: 3, from: iso(run[100]?.t), to: iso(run[102]?.t) },
        { days: 1, from: iso(run[500]?.t), to: iso(run[500]?.t) },
      ],
      gapsTotal: 2,
      runDays: 1000,
    });
    // The missing days are out of both series: the same numbers as a run without those days.
    const without = runMarketEdge(
      run.filter((_, index) => !holes.has(index)),
      closes,
      null
    );
    expect(result.edge).toEqual(without.edge);
    expect(result.edge?.observations).toBe(995);
  });

  it("starts at the first close when the closes start after the run", () => {
    const result = runMarketEdge(run, market.slice(50), null);
    expect(result.missing.gaps).toEqual([
      { days: 50, from: iso(run[0]?.t), to: iso(run[49]?.t) },
    ]);
    expect(result.shared?.from).toBe(iso(run[50]?.t));
    expect(result.edge?.observations).toBe(949);
  });

  it("gives no alpha when more than 10% of the closes inside are missing", () => {
    // 100 of 1,000 is the limit; 101 is above it.
    const without = (count: number) =>
      runMarketEdge(
        run,
        market.filter((_, index) => index < 200 || index >= 200 + count),
        null
      );
    expect(without(100).edge?.observations).toBe(899);
    expect(without(101)).toMatchObject({
      edge: null,
      missing: { days: 101, gapsTotal: 1 },
      reason: "benchmark-gaps",
      shared: null,
    });
    // Many single gaps: every gap counts, the first ones are listed.
    const scattered = runMarketEdge(
      run,
      market.filter((_, index) => index % 5 !== 2),
      null
    );
    expect(scattered).toMatchObject({
      missing: { days: 200, gapsTotal: 200 },
      reason: "benchmark-gaps",
    });
    expect(scattered.missing.gaps).toHaveLength(MARKET_EDGE_GAPS_MAX);
  });

  it("reports too few returns with the days it found", () => {
    expect(runMarketEdge(run.slice(0, 40), market, null)).toMatchObject({
      edge: null,
      reason: "too-short",
      shared: { from: "2015-01-02", returns: 39 },
    });
    expect(runMarketEdge(run.slice(0, 1), market, null)).toMatchObject({
      reason: "too-short",
      shared: { returns: 0 },
    });
    // The run ends before the first close.
    expect(
      runMarketEdge(run.slice(0, 40), market.slice(50), null)
    ).toMatchObject({
      edge: null,
      missing: { days: 40 },
      reason: "too-short",
      shared: null,
    });
  });

  it("gives no alpha for month ends that fall on closed days", () => {
    const monthEnds = Array.from({ length: 47 }, (_, month) => ({
      t: Date.UTC(2015, month + 1, 0),
      value: 100 + month + 5 * Math.sin(month),
    }));
    expect(runMarketEdge(monthEnds, market, null)).toMatchObject({
      edge: null,
      missing: { days: 0 },
      reason: "different-dates",
      shared: null,
    });
  });

  it("refuses a result without equity or without one close per day", () => {
    expect(runMarketEdge([], market, null)).toMatchObject({
      edge: null,
      reason: "no-equity",
    });
    // Marked at the open: the value is not the one at the close.
    const atOpen = run.map((point) => ({ ...point, t: point.t + 15 * HOUR }));
    expect(runMarketEdge(atOpen, market, null)).toMatchObject({
      edge: null,
      missing: { days: 0, runDays: 0 },
      reason: "not-daily",
    });
  });

  it("gives the reason when the store has no closes, and a flat run", () => {
    expect(runMarketEdge(run, null, "store is down")).toMatchObject({
      edge: null,
      missing: { days: 0, gapsTotal: 0 },
      reason: "no-benchmark",
      sourceReason: "store is down",
    });
    expect(
      runMarketEdge(
        run.map((point) => ({ ...point, value: 1 })),
        market,
        null
      )
    ).toMatchObject({ edge: null, reason: "flat" });
  });

  it("does not count a day without NYSE trading as a missing close", () => {
    // Every calendar day, as a crypto run stores them.
    const last = run.at(-1)?.t as number;
    const daily = Array.from(
      { length: (last - START * DAY) / DAY + 1 },
      (_, index) => ({ t: (START + index) * DAY, value: 100 + (index % 7) })
    );
    const result = runMarketEdge(daily, market, null);
    expect(result.missing).toMatchObject({ days: 0, runDays: 1000 });
    expect(result.edge?.observations).toBe(999);
  });
});

describe("closePoints", () => {
  const at = (...times: string[]) =>
    closePoints(times.map((t, value) => ({ t: Date.parse(t), value })))?.map(
      (point) => iso(point.t)
    ) ?? null;

  it("takes dates, New York midnights and times from the close on", () => {
    expect(at("2024-01-02", "2024-01-03")).toEqual([
      "2024-01-02",
      "2024-01-03",
    ]);
    expect(
      at(
        "2024-01-02T00:00:00-05:00",
        "2024-07-02T16:00:00-04:00",
        // An early close at 13:00, and an evening that is the next day in UTC.
        "2024-07-03T13:00:00-04:00",
        "2024-07-05T20:30:00-04:00"
      )
    ).toEqual(["2024-01-02", "2024-07-02", "2024-07-03", "2024-07-05"]);
  });

  it("refuses values from inside the day and two values of one day", () => {
    expect(at("2024-01-02T09:30:00-05:00")).toBeNull();
    expect(at("2024-01-02T15:59:00-05:00")).toBeNull();
    expect(
      at("2024-01-02T16:00:00-05:00", "2024-01-02T17:00:00-05:00")
    ).toBeNull();
  });

  it("refuses dates mixed with times, like 19:00 New York over a year", () => {
    // Midnight UTC in winter, 23:00 UTC in summer.
    expect(
      at("2024-01-02T19:00:00-05:00", "2024-07-02T19:00:00-04:00")
    ).toBeNull();
  });
});
