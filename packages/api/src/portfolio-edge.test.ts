import { describe, expect, it } from "vitest";

import { createRandom } from "./backtest-analytics.ts";
import { equityIndexes } from "./backtest-run-report.ts";
import { combinePortfolio, pearson } from "./portfolio-combination.ts";
import {
  alignSeries as alignDays,
  timeSeries,
  EDGE_MIN_OBSERVATIONS,
  edgesFor as edgesForDays,
  regress,
  returnsOf,
  type SeriesPoint,
  sampleMonthEnds,
} from "./portfolio-edge.ts";

const DAY = 86_400_000;

const alignSeries = (series: readonly (readonly SeriesPoint[])[]) =>
  alignDays(series.map(timeSeries));
const edgesFor = (
  slots: readonly Readonly<{
    points: readonly SeriesPoint[];
    weight: number;
  }>[],
  benchmark: readonly SeriesPoint[] | null
) =>
  edgesForDays(
    slots.map(({ points, weight }) => ({ series: timeSeries(points), weight })),
    benchmark === null ? null : timeSeries(benchmark)
  );

/** Seeded standard normal numbers (Box-Muller), so every test run sees the same data. */
const normals = (seed: number, count: number): number[] => {
  const uniform = createRandom(seed);
  return Array.from(
    { length: count },
    () =>
      Math.sqrt(-2 * Math.log(1 - uniform())) *
      Math.cos(2 * Math.PI * uniform())
  );
};

/** Weekday timestamps from 1990-01-01 (a Monday). */
const weekdays = (count: number): number[] =>
  Array.from(
    { length: count },
    (_, index) =>
      Date.UTC(1990, 0, 1) + (Math.floor(index / 5) * 7 + (index % 5)) * DAY
  );

const seriesOf = (
  times: readonly number[],
  returns: readonly number[]
): SeriesPoint[] => {
  let value = 1;
  return times.map((t, index) => {
    if (index > 0) value *= 1 + (returns[index - 1] as number);
    return { t, value };
  });
};

/** Every fifth day, starting at `offset`: how two long runs used to be stored. */
const everyFifth = (
  points: readonly SeriesPoint[],
  offset: number
): SeriesPoint[] =>
  points.filter((_, index) => index >= offset && (index - offset) % 5 === 0);

const DAYS = 5200;
const times = weekdays(DAYS);
const marketReturns = normals(1, DAYS).map((z) => 0.0004 + 0.01 * z);
const otherReturns = normals(2, DAYS).map((z) => 0.0004 + 0.006 * z);
const market = seriesOf(times, marketReturns);
const other = seriesOf(times, otherReturns);

const correlationOf = (left: SeriesPoint[], right: SeriesPoint[]) => {
  const { values } = alignSeries([left, right]);
  return pearson(
    returnsOf(values[0] as number[]),
    returnsOf(values[1] as number[])
  );
};

describe("alignSeries", () => {
  it("one asset stored on different days reads as the same asset", () => {
    const left = everyFifth(market, 0);
    const right = everyFifth(market, 3);
    const aligned = alignSeries([left, right]);
    expect(aligned.alignment).toBe("month-end");
    expect(correlationOf(left, right)).toBeGreaterThan(0.8);
  });

  it("keeps the shared days when the series store the same days", () => {
    const aligned = alignSeries([market, everyFifth(market, 4)]);
    expect(aligned.alignment).toBe("shared-dates");
    expect(aligned.times).toHaveLength(DAYS / 5);
    expect(aligned.values[0]).toEqual(aligned.values[1]);
  });

  it("uses only days that every series covers", () => {
    const aligned = alignSeries([market.slice(0, 20), market.slice(10)]);
    expect(aligned.times[0]).toBe(times[10]);
    expect(aligned.times.at(-1)).toBe(times[19]);
    expect(alignSeries([market.slice(0, 5), market.slice(10)]).times).toEqual(
      []
    );
  });

  it("keeps shared intraday times and falls back to months for mixed bars", () => {
    const minute = (count: number) =>
      seriesOf(
        Array.from({ length: count }, (_, index) => index * 60_000),
        normals(3, count).map((z) => 0.001 * z)
      );
    expect(alignSeries([minute(3000), minute(3000)]).times).toHaveLength(3000);
    expect(alignSeries([minute(3000), market]).times).toEqual([]);
  });

  it("takes the last point of a day and the last value before a month end", () => {
    const point = (day: string, value: number) => ({
      t: Date.parse(day),
      value,
    });
    expect(
      sampleMonthEnds([
        point("2024-02-10", 3),
        point("2024-01-05T10:00:00Z", 1),
        point("2024-01-05T20:00:00Z", 2),
        point("2024-02-29", 4),
        point("2024-03-30", 5),
      ])
    ).toEqual({
      times: [Date.parse("2024-01-31"), Date.parse("2024-02-29")],
      values: [2, 4],
    });
  });
});

describe("regress", () => {
  // Expected values: numpy least squares with the classic covariance matrix.
  const x1 = [0.01, -0.02, 0.015, 0.03, -0.01, 0.005, -0.025, 0.02];
  const x2 = [0.004, 0.01, -0.012, 0.007, 0.002, -0.009, 0.011, -0.003];
  const y = [0.012, -0.004, 0.003, 0.021, -0.002, 0.001, -0.006, 0.013];

  it("matches an independent least squares solution", () => {
    const one = regress(y, [x1]);
    expect(one?.alpha).toBeCloseTo(0.003_369_640_788, 10);
    expect(one?.betas[0]).toBeCloseTo(0.441_714_947_856, 10);
    expect(one?.tStat).toBeCloseTo(2.162_094_333_719, 8);
    const two = regress(y, [x1, x2]);
    expect(two?.alpha).toBeCloseTo(0.002_399_901_358, 10);
    expect(two?.betas[0]).toBeCloseTo(0.547_913_241_58, 10);
    expect(two?.betas[1]).toBeCloseTo(0.510_295_810_043, 10);
    expect(two?.tStat).toBeCloseTo(4.456_003_181_969, 8);
  });

  it("gives a copied regressor no slope of its own", () => {
    const copied = regress(y, [x1, x1.map((value) => 2 * value)]);
    expect(copied?.betas[1]).toBe(0);
    expect(copied?.alpha).toBeCloseTo(0.003_369_640_788, 10);
  });

  it("ignores a regressor that never moves", () => {
    const flat = x1.map(() => 0.01);
    for (const regressors of [
      [flat, x1],
      [x1, flat],
    ]) {
      const fit = regress(y, regressors);
      expect(fit?.betas[regressors.indexOf(flat)]).toBe(0);
      expect(fit?.betas[regressors.indexOf(x1)]).toBeCloseTo(
        regress(y, [x1])?.betas[0] as number,
        10
      );
    }
  });

  it("has no t-statistic for an exact fit", () => {
    expect(regress(x1, [x1])).toMatchObject({ alpha: 0, tStat: null });
    const shifted = regress(
      x1.map((value) => value + 0.01),
      [x1]
    );
    expect(shifted?.alpha).toBeCloseTo(0.01, 12);
    expect(shifted?.tStat).toBeNull();
  });

  it("is null without movement or without a degree of freedom", () => {
    const flat = x1.map(() => 0);
    expect(regress(flat, [x1])).toBeNull();
    expect(regress(y, [flat])).toBeNull();
    expect(regress([0.1, 0.2], [[0.1, 0.3]])).toBeNull();
  });
});

describe("edgesFor", () => {
  const blend = seriesOf(
    times,
    marketReturns.map(
      (value, index) => 0.5 * value + 0.5 * (otherReturns[index] as number)
    )
  );
  const verdicts = (
    slots: readonly (readonly [number, readonly SeriesPoint[]])[]
  ) =>
    edgesFor(
      slots.map(([weight, points]) => ({ points, weight })),
      market
    ).map((edge) => edge.verdict);

  it("the market itself has beta 1, alpha 0 and no edge", () => {
    const [edge] = edgesFor([{ points: market, weight: 1 }], market);
    expect(edge).toMatchObject({
      combined: null,
      reason: null,
      verdict: "no-edge",
    });
    expect(edge?.benchmark?.beta).toBeCloseTo(1, 10);
    expect(edge?.benchmark?.alphaPerYear).toBe(0);
    expect(edge?.worstMarket?.runMeanReturn).toBe(
      edge?.worstMarket?.benchmarkMeanReturn
    );
    expect(edge?.worstMarket?.observations).toBe(Math.ceil((DAYS - 1) / 10));
  });

  it("a return that is not in the market passes", () => {
    const [edge] = edgesFor([{ points: other, weight: 1 }], market);
    expect(edge?.verdict).toBe("passes");
    expect(edge?.benchmark?.beta).toBeCloseTo(0, 1);
    // 0.0004 per day on 5 weekdays of a 7-day week.
    expect(edge?.benchmark?.alphaPerYear).toBeGreaterThan(0.05);
    expect(edge?.benchmark?.years).toBeCloseTo(DAYS / 5 / 52.18, 1);
  });

  it("a blend of the market and another run does not pass, although it beats each alone", () => {
    const [edge] = edgesFor(
      [
        { points: blend, weight: 0 },
        { points: other, weight: 1 },
      ],
      market
    );
    expect(edge?.benchmark?.tStat).toBeGreaterThan(3);
    expect(edge?.combined?.betaToBenchmark).toBeCloseTo(0.5, 1);
    expect(edge?.combined?.betaToRest).toBeCloseTo(0.5, 1);
    expect(edge?.combined?.tStat ?? 0).toBeLessThan(3);
    expect(edge?.verdict).not.toBe("passes");
  });

  it("a weight of 0 keeps a candidate out of the rest", () => {
    const edges = edgesFor(
      [
        { points: other, weight: 1 },
        { points: blend, weight: 0 },
      ],
      market
    );
    expect(edges[0]?.combined).toBeNull();
    expect(edges[0]?.verdict).toBe("passes");
    expect(edges[1]?.combined).not.toBeNull();
  });

  it("gives no verdict to runs that stored different days", () => {
    const edges = edgesFor(
      [
        { points: everyFifth(other, 0), weight: 0.5 },
        { points: everyFifth(other, 3), weight: 0.5 },
      ],
      market
    );
    for (const edge of edges) {
      expect(edge).toMatchObject({
        combined: null,
        reason: "different-dates",
        verdict: "insufficient",
      });
      expect(edge.benchmark).not.toBeNull();
    }
  });

  it("states why a verdict is missing", () => {
    const short = (count: number) => other.slice(0, count);
    const reasonOf = (points: readonly SeriesPoint[]) =>
      edgesFor([{ points, weight: 1 }], market)[0];
    // 3 years of weekdays are about 783 days.
    expect(reasonOf(short(700))).toMatchObject({
      benchmark: null,
      reason: "too-short",
      verdict: "insufficient",
      worstMarket: null,
    });
    expect(reasonOf(short(800))?.reason).toBeNull();
    const sparse = other.filter((_, index) => index % 80 === 0);
    expect(sparse.length - 1).toBeGreaterThanOrEqual(EDGE_MIN_OBSERVATIONS);
    expect(reasonOf(sparse)?.reason).toBeNull();
    expect(reasonOf(sparse.slice(0, EDGE_MIN_OBSERVATIONS))?.reason).toBe(
      "too-short"
    );
    const later = other.map(({ t, value }) => ({ t: t + 40_000 * DAY, value }));
    expect(reasonOf(later)?.reason).toBe("too-short");
    const flat = other.map(({ t }) => ({ t, value: 1 }));
    expect(reasonOf(flat)).toMatchObject({
      reason: "flat",
      verdict: "insufficient",
    });
    expect(
      edgesFor(
        [
          { points: flat, weight: 0.5 },
          { points: other, weight: 0.5 },
        ],
        market
      )[0]
    ).toMatchObject({ combined: null, reason: "flat" });
    for (const missing of [null, []])
      expect(
        edgesFor([{ points: other, weight: 1 }], missing)[0]
      ).toMatchObject({ reason: "no-benchmark", verdict: "insufficient" });
  });

  it("alpha above 0 with a small t is unproven", () => {
    const noisy = seriesOf(
      times,
      normals(2, DAYS).map((z) => 0.0004 + 0.02 * z)
    );
    expect(verdicts([[1, noisy]])).toEqual(["unproven"]);
  });
});

describe("runs with different start dates", () => {
  const stored = (from: number) => {
    const kept = market.slice(from);
    return equityIndexes(kept.map((point) => point.t)).map((index) => {
      const point = kept[index] as SeriesPoint;
      const first = (kept[0] as SeriesPoint).value;
      return { equity: (point.value / first) * 1000, t: point.t };
    });
  };
  const combine = (left: number, right: number) =>
    combinePortfolio(
      1000,
      [left, right].map((from, index) => ({
        equity: stored(from),
        initialCapital: 1000,
        label: `run ${index}`,
        weight: 0.5,
      })),
      market
    );

  it("store the last bar of each week, so the same asset has correlation 1", () => {
    const result = combine(0, 1203);
    expect(result.alignment).toBe("shared-dates");
    expect(result.correlation[0]?.[1]).toBeCloseTo(1, 9);
    expect(result.correlationObservations[0]?.[1]).toBeGreaterThan(700);
    expect(result.slots.map((slot) => slot.edge.verdict)).toEqual([
      "no-edge",
      "no-edge",
    ]);
  });

  it("compares a weekly and a daily run of the same asset week by week", () => {
    const result = combine(0, 3700);
    expect(result.alignment).toBe("shared-dates");
    expect(result.correlation[0]?.[1]).toBeCloseTo(1, 9);
    // One asset held twice does not diversify.
    expect(result.diversification.ratio).toBeLessThan(1.05);
  });

  it("gives no correlation, Sharpe or volatility ratio from a few month ends", () => {
    const part = (offset: number) =>
      everyFifth(market.slice(0, 200), offset).map((point) => ({
        equity: point.value,
        t: point.t,
      }));
    const result = combinePortfolio(
      1000,
      [0, 3].map((offset) => ({
        equity: part(offset),
        initialCapital: 1,
        label: `short ${offset}`,
        weight: 0.5,
      }))
    );
    expect(result.alignment).toBe("month-end");
    expect(result.correlation[0]?.[1]).toBeNull();
    expect(result.correlationReasons[0]?.[1]).toBe("short-span");
    expect(result.stats).toMatchObject({
      sharpe: null,
      sharpeReason: "short-span",
    });
    expect(result.diversification).toMatchObject({
      diversified: false,
      ratio: null,
      ratioReason: "short-span",
    });
  });

  it("old samples use month ends for the combined numbers too", () => {
    const old = [0, 3].map((offset, index) => ({
      equity: everyFifth(market, offset).map((point) => ({
        equity: point.value,
        t: point.t,
      })),
      initialCapital: 1,
      label: `old ${index}`,
      weight: 0.5,
    }));
    const result = combinePortfolio(1000, old);
    expect(result.alignment).toBe("month-end");
    // The same asset twice does not diversify; the union of dates gave a ratio near 1.4.
    expect(result.diversification.ratio).toBeLessThan(1.05);
    const alone = combinePortfolio(1000, [
      { ...(old[0] as (typeof old)[number]), weight: 1 },
    ]);
    expect(result.stats.sharpe).toBeCloseTo(alone.stats.sharpe as number, 0);
  });
});

describe("equityIndexes", () => {
  it("keeps every bar of a short run", () => {
    expect(equityIndexes(times.slice(0, 2000))).toHaveLength(2000);
  });

  it("keeps the first bar, each week's last bar and the last bar of a long run", () => {
    const indexes = equityIndexes(times.slice(0, 2003));
    expect(indexes.slice(0, 3)).toEqual([0, 4, 9]);
    expect(indexes.slice(-2)).toEqual([1999, 2002]);
  });

  it("keeps equal buckets for intraday bars", () => {
    const minutes = Array.from({ length: 3900 }, (_, index) => index * 60_000);
    expect(equityIndexes(minutes)).toHaveLength(1951);
  });

  it("falls back to equal buckets when there are more than 2,000 weeks", () => {
    const weekly = Array.from({ length: 2500 }, (_, index) => index * 7 * DAY);
    const indexes = equityIndexes(weekly);
    expect(indexes.length).toBeLessThanOrEqual(2000);
    expect(indexes.at(-1)).toBe(2499);
  });
});
