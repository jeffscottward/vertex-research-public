// Edge test of a portfolio combination: is the return of a run different from the S&P 500, and from
// the other runs of the combination? Runs store at most 2,000 equity points, so two long runs keep
// different days; every comparison first puts its series on one honest time grid. Pure functions;
// research only, no order path. Method: docs/vertex-rebuild/portfolio-combos.md.

import type {
  ComboAlignment,
  ComboEdge,
  ComboEdgeReason,
  ComboEdgeVerdict,
} from "./contracts/backtest-runs.ts";
import { PORTFOLIO_RISK_MIN_OBSERVATIONS } from "./contracts/portfolio-risk.ts";

const DAY_MS = 86_400_000;
const YEAR_DAYS = 365.25;

/** Series "share dates" when at least this share of the sparsest series' times is in all of them. */
export const SHARED_DATE_SHARE = 0.9;
/** An alpha needs at least this many returns and years. The years are a convention. */
export const EDGE_MIN_OBSERVATIONS = PORTFOLIO_RISK_MIN_OBSERVATIONS;
export const EDGE_MIN_YEARS = 3;
/**
 * The t-statistic that passes the screen. 3 instead of the usual 2, because the runs were picked
 * from many tried strategies (Harvey, Liu and Zhu 2016, doi 10.1093/rfs/hhv059). A label on a
 * research page, not a gate.
 */
const EDGE_T_THRESHOLD = 3;
/** The worst market periods: this share of the periods with the lowest benchmark return. */
const WORST_MARKET_SHARE = 0.1;
/** What is left of a series below this share of its variation is rounding, not information. */
const ROUNDING_SHARE = 1e-18;

export type SeriesPoint = Readonly<{ t: number; value: number }>;

export type AlignedSeries = Readonly<{
  alignment: ComboAlignment;
  times: readonly number[];
  /** values[k][i]: series k at times[i]. */
  values: readonly (readonly number[])[];
}>;

/** Value by time in milliseconds, in ascending order; a daily bar is stamped at UTC midnight. */
export type TimeSeries = ReadonlyMap<number, number>;

export const timeSeries = (points: readonly SeriesPoint[]): TimeSeries =>
  new Map(
    [...points]
      .sort((left, right) => left.t - right.t)
      .map((point) => [point.t, point.value])
  );

/** UTC midnights of the calendar month ends from `start` to `end`. */
const monthEnds = (start: number, end: number): number[] => {
  const first = new Date(start);
  const out: number[] = [];
  for (let month = first.getUTCMonth() + 1; ; month += 1) {
    const day = Date.UTC(first.getUTCFullYear(), month, 0);
    if (day > end) return out;
    out.push(day);
  }
};

/**
 * The value at each month end: the last one stamped before the next day starts. `ends` starts on
 * or after the day of the first point.
 */
const valuesAt = (series: TimeSeries, ends: readonly number[]): number[] => {
  const entries = [...series];
  let index = 0;
  return ends.map((end) => {
    while ((entries[index + 1]?.[0] ?? Number.POSITIVE_INFINITY) < end + DAY_MS)
      index += 1;
    return (entries[index] as [number, number])[1];
  });
};

/**
 * Puts two or more series on one grid over the time that all of them cover. Series that store the
 * same times keep them, so each value is exact. Otherwise the grid is the calendar month ends,
 * each with the last known value: filling every gap instead would make series that move together
 * look unrelated, because they would never move on the same row.
 */
export const alignSeries = (series: readonly TimeSeries[]): AlignedSeries => {
  const keys = series.map((one) => [...one.keys()]);
  const start = Math.max(...keys.map((times) => times[0] as number));
  const end = Math.min(...keys.map((times) => times.at(-1) as number));
  const covered = keys.map((times) =>
    times.filter((t) => t >= start && t <= end)
  );
  const shared = (covered[0] as number[]).filter((t) =>
    series.every((one) => one.has(t))
  );
  const sparsest = Math.min(...covered.map((times) => times.length));
  if (shared.length >= SHARED_DATE_SHARE * sparsest)
    return {
      alignment: "shared-dates",
      times: shared,
      values: series.map((one) => shared.map((t) => one.get(t) as number)),
    };
  const ends = monthEnds(start, end);
  return {
    alignment: "month-end",
    times: ends,
    values: series.map((one) => valuesAt(one, ends)),
  };
};

/** Month-end values of one series, from its first point to its last. */
export const sampleMonthEnds = (
  points: readonly SeriesPoint[]
): Readonly<{ times: number[]; values: number[] }> => {
  const series = timeSeries(points);
  const times = [...series.keys()];
  const ends = monthEnds(times[0] as number, times.at(-1) as number);
  return { times: ends, values: valuesAt(series, ends) };
};

/** Simple returns between neighbouring values; 0 after a value of 0. */
export const returnsOf = (values: readonly number[]): number[] => {
  const out: number[] = [];
  for (let index = 1; index < values.length; index += 1) {
    const previous = values[index - 1] as number;
    out.push(previous === 0 ? 0 : (values[index] as number) / previous - 1);
  }
  return out;
};

const sumOf = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0);

const dot = (left: readonly number[], right: readonly number[]): number =>
  sumOf(left.map((value, index) => value * (right[index] as number)));

export type Regression = Readonly<{
  /** Intercept per period. */
  alpha: number;
  /** One slope per regressor; 0 for a regressor that the earlier ones already explain. */
  betas: readonly number[];
  /** t-statistic of the intercept; null for an exact fit, which has no residual to compare with. */
  tStat: number | null;
}>;

/**
 * Ordinary least squares of `ys` on the regressors `xs` with an intercept. Null when `ys` or every
 * regressor is flat, or when no degree of freedom is left. Each regressor is first reduced to the
 * part that the earlier ones do not explain, so near-copies cannot blow up the solution.
 */
export const regress = (
  ys: readonly number[],
  xs: readonly (readonly number[])[]
): Regression | null => {
  const count = ys.length;
  const freedom = count - xs.length - 1;
  if (freedom < 1) return null;
  const yMean = sumOf(ys) / count;
  const dy = ys.map((y) => y - yMean);
  const yy = dot(dy, dy);
  if (yy <= 1e-24) return null;
  type Part = Readonly<{
    size: number;
    mean: number;
    own: readonly number[];
    onEarlier: readonly number[];
    slope: number;
  }>;
  const parts: Part[] = [];
  let residuals: readonly number[] = dy;
  for (const x of xs) {
    let mean = sumOf(x) / count;
    const centred = x.map((value) => value - mean);
    let own: readonly number[] = centred;
    const onEarlier = parts.map((part) => {
      const share = part.size === 0 ? 0 : dot(own, part.own) / part.size;
      own = own.map(
        (value, index) => value - share * (part.own[index] as number)
      );
      mean -= share * part.mean;
      return share;
    });
    const raw = dot(own, own);
    const size =
      raw <= Math.max(1e-24, ROUNDING_SHARE * dot(centred, centred)) ? 0 : raw;
    const slope = size === 0 ? 0 : dot(residuals, own) / size;
    residuals = residuals.map(
      (value, index) => value - slope * (own[index] as number)
    );
    parts.push({ mean, onEarlier, own, size, slope });
  }
  if (parts.every((part) => part.size === 0)) return null;
  const betas = parts.map((part) => part.slope);
  for (let index = parts.length - 1; index > 0; index -= 1)
    (parts[index] as Part).onEarlier.forEach((share, earlier) => {
      betas[earlier] =
        (betas[earlier] as number) - share * (betas[index] as number);
    });
  const alpha = yMean - sumOf(parts.map((part) => part.slope * part.mean));
  const squares = dot(residuals, residuals);
  const spread =
    1 / count +
    sumOf(
      parts.map((part) => (part.size === 0 ? 0 : part.mean ** 2 / part.size))
    );
  const exact = squares <= ROUNDING_SHARE * yy;
  return {
    alpha: exact && Math.abs(alpha) < 1e-12 ? 0 : alpha,
    betas,
    tStat: exact ? null : alpha / Math.sqrt((squares / freedom) * spread),
  };
};

export type EdgeSlot = Readonly<{
  series: TimeSeries;
  weight: number;
}>;

type Returns = Readonly<{
  alignment: ComboAlignment;
  benchmark: readonly number[];
  /** Null when no other slot has a weight above 0. */
  rest: readonly number[] | null;
  run: readonly number[];
  years: number;
}>;

/** Returns of the run, the benchmark and the weighted sum of `rest` on one grid. */
const returnsAgainst = (
  run: TimeSeries,
  benchmark: TimeSeries,
  rest: readonly EdgeSlot[]
): Returns => {
  const { alignment, times, values } = alignSeries([
    run,
    benchmark,
    ...rest.map((slot) => slot.series),
  ]);
  const [own, market, ...others] = values as [
    readonly number[],
    readonly number[],
    ...(readonly number[])[],
  ];
  // Buy and hold: each other run keeps its money, so the rest is the sum of weight x value.
  const sum = times.map((_, index) =>
    sumOf(
      others.map(
        (series, slot) =>
          (rest[slot] as EdgeSlot).weight * (series[index] as number)
      )
    )
  );
  return {
    alignment,
    benchmark: returnsOf(market),
    rest: rest.length === 0 ? null : returnsOf(sum),
    run: returnsOf(own),
    years: ((times.at(-1) ?? 0) - (times[0] ?? 0)) / DAY_MS / YEAR_DAYS,
  };
};

/** Why these returns cannot carry an alpha, or null when they can. */
const blockerOf = (
  returns: Returns
): "different-dates" | "too-short" | null => {
  if (returns.years < EDGE_MIN_YEARS) return "too-short";
  // Month-end values are up to one sample step old. That lowers beta and moves the missing part
  // into alpha, so a copy of another run would look like new return.
  if (returns.alignment === "month-end") return "different-dates";
  return returns.run.length < EDGE_MIN_OBSERVATIONS ? "too-short" : null;
};

const worstMarketOf = (returns: Returns): ComboEdge["worstMarket"] => {
  const count = Math.ceil(returns.run.length * WORST_MARKET_SHARE);
  const worst = returns.benchmark
    .map((benchmark, index) => ({
      benchmark,
      run: returns.run[index] as number,
    }))
    .sort((left, right) => left.benchmark - right.benchmark)
    .slice(0, count);
  return {
    benchmarkMeanReturn: sumOf(worst.map((period) => period.benchmark)) / count,
    observations: count,
    runMeanReturn: sumOf(worst.map((period) => period.run)) / count,
  };
};

const verdictOf = (alpha: number, tStat: number | null): ComboEdgeVerdict => {
  if (alpha <= 0) return "no-edge";
  return tStat !== null && tStat >= EDGE_T_THRESHOLD ? "passes" : "unproven";
};

export type BenchmarkComparison = Returns &
  Readonly<{
    /** Beta and alpha against the benchmark alone; set only when `reason` is null. */
    alpha: ComboEdge["benchmark"];
    reason: Exclude<ComboEdgeReason, "no-benchmark"> | null;
  }>;

/** One run against one benchmark. Neither series may be empty. */
export const compareWithBenchmark = (
  run: TimeSeries,
  benchmark: TimeSeries
): BenchmarkComparison => {
  const returns = returnsAgainst(run, benchmark, []);
  const blocker = blockerOf(returns);
  const fit =
    blocker === null ? regress(returns.run, [returns.benchmark]) : null;
  if (fit === null)
    return { ...returns, alpha: null, reason: blocker ?? "flat" };
  return {
    ...returns,
    alpha: {
      alphaPerYear: fit.alpha * (returns.run.length / returns.years),
      beta: fit.betas[0] as number,
      observations: returns.run.length,
      tStat: fit.tStat,
      years: returns.years,
    },
    reason: null,
  };
};

const edgeOf = (
  slot: EdgeSlot,
  rest: readonly EdgeSlot[],
  benchmark: TimeSeries
): ComboEdge => {
  const market = compareWithBenchmark(slot.series, benchmark);
  const { alpha, reason } = market;
  const benchmarkPart: Pick<ComboEdge, "benchmark" | "worstMarket"> = {
    benchmark: alpha,
    worstMarket:
      reason === null || reason === "flat" ? worstMarketOf(market) : null,
  };
  if (rest.length === 0)
    return {
      ...benchmarkPart,
      combined: null,
      reason,
      verdict:
        alpha === null
          ? "insufficient"
          : verdictOf(alpha.alphaPerYear, alpha.tStat),
    };
  const all = returnsAgainst(slot.series, benchmark, rest);
  const blocker = blockerOf(all);
  const fit =
    blocker === null
      ? regress(all.run, [all.benchmark, all.rest as readonly number[]])
      : null;
  if (fit === null)
    return {
      ...benchmarkPart,
      combined: null,
      reason: blocker ?? "flat",
      verdict: "insufficient",
    };
  return {
    ...benchmarkPart,
    combined: {
      alphaPerYear: (fit.alpha * all.run.length) / all.years,
      betaToBenchmark: fit.betas[0] as number,
      betaToRest: fit.betas[1] as number,
      observations: all.run.length,
      tStat: fit.tStat,
      years: all.years,
    },
    reason: null,
    verdict: verdictOf(fit.alpha, fit.tStat),
  };
};

/**
 * One edge per slot, in slot order. The verdict comes from one regression on the benchmark and the
 * rest together: a run that is only a blend of the two must not pass. The rest is the weighted sum
 * of the other slots with a weight above 0, so a slot with weight 0 is tested as a candidate.
 * `benchmark` is null when its prices are not available; then no slot gets a verdict.
 */
export const edgesFor = (
  slots: readonly EdgeSlot[],
  benchmark: TimeSeries | null
): ComboEdge[] =>
  slots.map((slot, index) =>
    benchmark === null || benchmark.size === 0
      ? {
          benchmark: null,
          combined: null,
          reason: "no-benchmark",
          verdict: "insufficient",
          worstMarket: null,
        }
      : edgeOf(
          slot,
          slots.filter(
            (other, position) => position !== index && other.weight > 0
          ),
          benchmark
        )
  );
