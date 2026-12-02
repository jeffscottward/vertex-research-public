// Combinatorially Symmetric Cross-Validation (CSCV) and Probability of Backtest Overfitting (PBO)
// per Bailey, Borwein, Lopez de Prado, and Zhu (2017), Journal of Computational Finance 20(4), 39-69.
//
// Evaluates an N x T trial performance matrix (N strategy variants x T aligned per-period returns)
// across all C(S, S/2) symmetric in-sample / out-of-sample splits of S equal contiguous submatrices
// (default S = 16 -> 12,870 combinations).
//
// Research only. PBO diagnoses selection overfitting across a trial matrix; a low PBO never
// authorizes trading, sizes a position, or evaluates an order or risk gate.

import { z } from "zod";

import { at, hasSpread, quantile, sorted, timeMs } from "./quant-arrays.ts";

export const PBO_VERSION = "cscv-pbo-v1" as const;
export const DEFAULT_PBO_PARTITIONS = 16;
export const MIN_PBO_PARTITIONS = 2;
export const MAX_PBO_PARTITIONS = 16;
export const MIN_PBO_TRIALS = 2;
export const MIN_PERIODS_PER_PARTITION = 2;
export const MAX_PBO_WORK = 5_000_000;
export const PBO_METRICS = ["sharpe", "mean"] as const;

export type PboMetric = (typeof PBO_METRICS)[number];

/** Typed error for invalid CSCV / PBO inputs or work-budget overflow. */
export class PboInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PboInputError";
  }
}

// In Zod v4, z.number() rejects NaN and +/-Infinity by default.
const finiteNumber = z.number();

export const PboMetricSchema = z.enum(PBO_METRICS);

export const PboInputSchema = z
  .object({
    includeLogits: z.boolean().optional(),
    metric: PboMetricSchema.optional(),
    partitions: z.number().int().optional(),
    returns: z.array(z.array(finiteNumber)),
  })
  .strict();

export type PboInput = Readonly<{
  returns: readonly (readonly number[])[];
  partitions?: number;
  metric?: PboMetric;
  includeLogits?: boolean;
}>;

export const PboLogitSummarySchema = z
  .object({
    max: finiteNumber,
    mean: finiteNumber,
    median: finiteNumber,
    min: finiteNumber,
    p10: finiteNumber,
    p25: finiteNumber,
    p75: finiteNumber,
    p90: finiteNumber,
  })
  .strict();

export type PboLogitSummary = Readonly<z.infer<typeof PboLogitSummarySchema>>;

export const PboDegradationSchema = z
  .object({
    finitePairs: z.number().int().nonnegative(),
    intercept: finiteNumber.nullable(),
    meanIs: finiteNumber.nullable(),
    meanOos: finiteNumber.nullable(),
    rSquared: finiteNumber.nullable(),
    slope: finiteNumber.nullable(),
  })
  .strict();

export type PboDegradation = Readonly<z.infer<typeof PboDegradationSchema>>;

export const PboStochasticDominanceSchema = z
  .object({
    finiteSplits: z.number().int().nonnegative(),
    meanOosExcess: finiteNumber.nullable(),
    meanOosMedianTrial: finiteNumber.nullable(),
    meanOosOptimal: finiteNumber.nullable(),
    outperformanceRate: finiteNumber.min(0).max(1),
  })
  .strict();

export type PboStochasticDominance = Readonly<
  z.infer<typeof PboStochasticDominanceSchema>
>;

export const PboResultSchema = z
  .object({
    degradation: PboDegradationSchema,
    droppedPeriods: z.number().int().nonnegative(),
    logits: z.array(finiteNumber).nullable(),
    logitSummary: PboLogitSummarySchema,
    metric: PboMetricSchema,
    nCombinations: z.number().int().positive(),
    nPartitions: z
      .number()
      .int()
      .min(MIN_PBO_PARTITIONS)
      .max(MAX_PBO_PARTITIONS),
    nPeriodsInput: z.number().int().positive(),
    nPeriodsUsed: z.number().int().positive(),
    nTrials: z.number().int().min(MIN_PBO_TRIALS),
    pbo: finiteNumber.min(0).max(1),
    periodsPerPartition: z.number().int().min(MIN_PERIODS_PER_PARTITION),
    probabilityOfLoss: finiteNumber.min(0).max(1),
    researchOnly: z.literal(true),
    stochasticDominance: PboStochasticDominanceSchema,
    version: z.literal(PBO_VERSION),
  })
  .strict();

export type PboResult = Readonly<z.infer<typeof PboResultSchema>>;

export const OptimizationPboSchema = z
  .object({
    metric: PboMetricSchema,
    nCombinations: z.number().int().positive(),
    nPartitions: z
      .number()
      .int()
      .min(MIN_PBO_PARTITIONS)
      .max(MAX_PBO_PARTITIONS),
    nPeriodsUsed: z.number().int().positive(),
    nTrials: z.number().int().min(MIN_PBO_TRIALS),
    pbo: finiteNumber.min(0).max(1),
  })
  .strict();

export type OptimizationPbo = Readonly<z.infer<typeof OptimizationPboSchema>>;

export const PboAssessmentSchema = z.union([
  z.object({ reason: z.null(), result: PboResultSchema }).strict(),
  z.object({ reason: z.string().min(1), result: z.null() }).strict(),
]);

export type PboAssessment =
  | Readonly<{ result: PboResult; reason: null }>
  | Readonly<{ result: null; reason: string }>;

export const TrialEquityPointSchema = z
  .object({
    equity: finiteNumber.positive(),
    t: z.string().min(1),
  })
  .strict();

export const TrialEquitySeriesSchema = z
  .object({
    equity: z.array(TrialEquityPointSchema),
    id: z.string().min(1),
  })
  .strict();

export type TrialEquityPoint = Readonly<{ t: string; equity: number }>;

export type TrialEquitySeries = Readonly<{
  id: string;
  equity: readonly TrialEquityPoint[];
}>;

export type AlignedTrialReturns = Readonly<{
  trialIds: readonly string[];
  dates: readonly string[];
  returns: readonly (readonly number[])[];
}>;

const requireCondition = (condition: boolean, message: string): void => {
  if (!condition) throw new PboInputError(message);
};

const isValidPartitions = (partitions: number): boolean =>
  Number.isInteger(partitions) &&
  partitions >= MIN_PBO_PARTITIONS &&
  partitions <= MAX_PBO_PARTITIONS &&
  partitions % 2 === 0;

const combinationsUnchecked = (partitions: number): number => {
  const half = partitions / 2;
  let count = 1;
  for (let k = 1; k <= half; k += 1) {
    count = (count * (half + k)) / k;
  }
  return Math.round(count);
};

/** Exact binomial coefficient C(S, S/2) for a valid even partition count S. */
export const pboCombinationCount = (partitions: number): number => {
  requireCondition(
    isValidPartitions(partitions),
    `partitions must be an even integer in [${MIN_PBO_PARTITIONS}, ${MAX_PBO_PARTITIONS}]`
  );
  return combinationsUnchecked(partitions);
};

type ValidatedPboInput = Readonly<{
  returns: readonly (readonly number[])[];
  partitions: number;
  metric: PboMetric;
  includeLogits: boolean;
  nTrials: number;
  nPeriodsInput: number;
  periodsPerPartition: number;
  nCombinations: number;
}>;

type ValidationOutcome =
  | Readonly<{ ok: true; value: ValidatedPboInput }>
  | Readonly<{ ok: false; reason: string }>;

const validatePboInput = (input: PboInput): ValidationOutcome => {
  const partitions = input.partitions ?? DEFAULT_PBO_PARTITIONS;
  const metric = input.metric ?? "sharpe";
  const includeLogits = input.includeLogits ?? false;

  if (metric !== "sharpe" && metric !== "mean") {
    return {
      ok: false,
      reason: `metric must be one of ${PBO_METRICS.join(", ")}`,
    };
  }
  if (!isValidPartitions(partitions)) {
    return {
      ok: false,
      reason: `partitions must be an even integer in [${MIN_PBO_PARTITIONS}, ${MAX_PBO_PARTITIONS}]`,
    };
  }
  const nTrials = input.returns.length;
  if (nTrials < MIN_PBO_TRIALS) {
    return {
      ok: false,
      reason: `CSCV requires at least ${MIN_PBO_TRIALS} trials`,
    };
  }
  const nPeriodsInput = at(input.returns, 0).length;
  for (let i = 0; i < nTrials; i += 1) {
    const row = at(input.returns, i);
    if (row.length !== nPeriodsInput) {
      return {
        ok: false,
        reason: "All trials must have the same number of periods",
      };
    }
    for (let t = 0; t < nPeriodsInput; t += 1) {
      if (!Number.isFinite(at(row, t))) {
        return {
          ok: false,
          reason: "All trial return values must be finite numbers",
        };
      }
    }
  }
  const periodsPerPartition = Math.floor(nPeriodsInput / partitions);
  if (periodsPerPartition < MIN_PERIODS_PER_PARTITION) {
    return {
      ok: false,
      reason: `Each partition requires at least ${MIN_PERIODS_PER_PARTITION} periods (got ${nPeriodsInput} periods for ${partitions} partitions)`,
    };
  }
  const nCombinations = combinationsUnchecked(partitions);
  if (nTrials * nCombinations > MAX_PBO_WORK) {
    return {
      ok: false,
      reason: `PBO work budget exceeded (${nTrials} trials x ${nCombinations} splits > ${MAX_PBO_WORK})`,
    };
  }
  return {
    ok: true,
    value: {
      includeLogits,
      metric,
      nCombinations,
      nPeriodsInput,
      nTrials,
      partitions,
      periodsPerPartition,
      returns: input.returns,
    },
  };
};

// Raw block sums give exact mean parity (no overall-mean round-trip drift breaking ties);
// centered block sums and sums of squares eliminate catastrophic cancellation in variance.
type BlockStats = Readonly<{
  rawSums: Float64Array;
  centeredSums: Float64Array;
  centeredSquares: Float64Array;
}>;

const precomputeBlockStats = (
  returns: readonly (readonly number[])[],
  nTrials: number,
  partitions: number,
  periodsPerPartition: number
): BlockStats => {
  const nPeriodsUsed = periodsPerPartition * partitions;
  const rawSums = new Float64Array(nTrials * partitions);
  const centeredSums = new Float64Array(nTrials * partitions);
  const centeredSquares = new Float64Array(nTrials * partitions);

  for (let i = 0; i < nTrials; i += 1) {
    const row = at(returns, i);
    let total = 0;
    for (let t = 0; t < nPeriodsUsed; t += 1) total += row[t] as number;
    const avg = total / nPeriodsUsed;

    const base = i * partitions;
    for (let b = 0; b < partitions; b += 1) {
      let raw = 0;
      let centered = 0;
      let sq = 0;
      const start = b * periodsPerPartition;
      const end = start + periodsPerPartition;
      for (let t = start; t < end; t += 1) {
        const value = row[t] as number;
        raw += value;
        const diff = value - avg;
        centered += diff;
        sq += diff * diff;
      }
      rawSums[base + b] = raw;
      centeredSums[base + b] = centered;
      centeredSquares[base + b] = sq;
    }
  }
  return { centeredSquares, centeredSums, rawSums };
};

const performanceOf = (
  rawSum: number,
  centeredSum: number,
  centeredSq: number,
  halfCount: number,
  metric: PboMetric
): number => {
  const mean = rawSum / halfCount;
  if (metric === "mean") return mean;
  const sumSq = Math.max(
    0,
    centeredSq - (centeredSum * centeredSum) / halfCount
  );
  const std = Math.sqrt(sumSq / (halfCount - 1));
  if (!hasSpread(mean, std)) {
    if (mean === 0) return 0;
    return mean > 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  }
  return mean / std;
};

const medianOfSorted = (ordered: Float64Array): number => {
  const n = ordered.length;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return ordered[mid] as number;
  return ((ordered[mid - 1] as number) + (ordered[mid] as number)) / 2;
};

interface SplitAccumulator {
  pboHits: number;
  lossHits: number;
  outperformHits: number;
  finitePairCount: number;
  isSum: number;
  oosSum: number;
  finiteSplitCount: number;
  domOptSum: number;
  domMedSum: number;
}

const scoreSplit = (
  inSample: Float64Array,
  outSample: Float64Array,
  scratch: Float64Array,
  slot: number,
  logits: Float64Array,
  isBests: Float64Array,
  oosBests: Float64Array,
  acc: SplitAccumulator
): void => {
  const nTrials = inSample.length;
  let bestIndex = 0;
  let bestIs = inSample[0] as number;
  for (let i = 1; i < nTrials; i += 1) {
    const value = inSample[i] as number;
    if (value > bestIs) {
      bestIs = value;
      bestIndex = i;
    }
  }
  const targetOos = outSample[bestIndex] as number;
  let below = 0;
  let equal = 0;
  for (let i = 0; i < nTrials; i += 1) {
    const value = outSample[i] as number;
    scratch[i] = value;
    if (value < targetOos) below += 1;
    else if (value === targetOos) equal += 1;
  }
  const rank = below + (equal + 1) / 2;
  const omega = rank / (nTrials + 1);
  const logit = Math.log(omega / (1 - omega));
  logits[slot] = logit;
  if (logit <= 0) acc.pboHits += 1;
  if (targetOos < 0) acc.lossHits += 1;

  isBests[slot] = bestIs;
  oosBests[slot] = targetOos;
  if (Number.isFinite(bestIs) && Number.isFinite(targetOos)) {
    acc.finitePairCount += 1;
    acc.isSum += bestIs;
    acc.oosSum += targetOos;
  }

  scratch.sort();
  const medianOos = medianOfSorted(scratch);
  if (targetOos > medianOos) acc.outperformHits += 1;
  if (Number.isFinite(targetOos) && Number.isFinite(medianOos)) {
    acc.finiteSplitCount += 1;
    acc.domOptSum += targetOos;
    acc.domMedSum += medianOos;
  }
};

const summarizeLogits = (logits: Float64Array): PboLogitSummary => {
  const ordered = sorted(Array.from(logits));
  let total = 0;
  for (const value of ordered) total += value;
  return {
    max: at(ordered, ordered.length - 1),
    mean: total / ordered.length,
    median: quantile(ordered, 0.5),
    min: at(ordered, 0),
    p10: quantile(ordered, 0.1),
    p25: quantile(ordered, 0.25),
    p75: quantile(ordered, 0.75),
    p90: quantile(ordered, 0.9),
  };
};

const summarizeDegradation = (
  isBests: Float64Array,
  oosBests: Float64Array,
  acc: SplitAccumulator
): PboDegradation => {
  if (acc.finitePairCount === 0) {
    return {
      finitePairs: 0,
      intercept: null,
      meanIs: null,
      meanOos: null,
      rSquared: null,
      slope: null,
    };
  }
  const meanIs = acc.isSum / acc.finitePairCount;
  const meanOos = acc.oosSum / acc.finitePairCount;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < isBests.length; i += 1) {
    const x = isBests[i] as number;
    const y = oosBests[i] as number;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const dx = x - meanIs;
      const dy = y - meanOos;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
  }
  if (!hasSpread(meanIs, Math.sqrt(sxx / acc.finitePairCount))) {
    return {
      finitePairs: acc.finitePairCount,
      intercept: null,
      meanIs,
      meanOos,
      rSquared: null,
      slope: null,
    };
  }
  const slope = sxy / sxx;
  const intercept = meanOos - slope * meanIs;
  const rSquared = hasSpread(meanOos, Math.sqrt(syy / acc.finitePairCount))
    ? Math.min(1, Math.max(0, (sxy * sxy) / (sxx * syy)))
    : null;
  return {
    finitePairs: acc.finitePairCount,
    intercept,
    meanIs,
    meanOos,
    rSquared,
    slope,
  };
};

// Advance a lexicographic (k-1)-combination stored in combo[1..k-1] over {1..partitions-1}.
// Returns false once the final combination has been consumed.
const nextHalfCombination = (
  combo: Int32Array,
  partitions: number
): boolean => {
  const half = combo.length;
  for (let pos = half - 1; pos >= 1; pos -= 1) {
    const maxAtPos = partitions - half + pos;
    if ((combo[pos] as number) < maxAtPos) {
      const next = (combo[pos] as number) + 1;
      combo[pos] = next;
      for (let fill = pos + 1; fill < half; fill += 1) {
        combo[fill] = (combo[fill - 1] as number) + 1;
      }
      return true;
    }
  }
  return false;
};

const fillComplement = (
  combo: Int32Array,
  complement: Int32Array,
  partitions: number
): void => {
  let cIdx = 0;
  let outIdx = 0;
  for (let b = 0; b < partitions; b += 1) {
    if (cIdx < combo.length && combo[cIdx] === b) cIdx += 1;
    else {
      complement[outIdx] = b;
      outIdx += 1;
    }
  }
};

const fillSplitPerformances = (
  stats: BlockStats,
  comboA: Int32Array,
  comboB: Int32Array,
  partitions: number,
  halfPeriods: number,
  metric: PboMetric,
  perfA: Float64Array,
  perfB: Float64Array
): void => {
  const halfPartitions = comboA.length;
  for (let i = 0; i < perfA.length; i += 1) {
    const base = i * partitions;
    let rawA = 0;
    let sumA = 0;
    let sqA = 0;
    let rawB = 0;
    let sumB = 0;
    let sqB = 0;
    for (let k = 0; k < halfPartitions; k += 1) {
      const idxA = base + (comboA[k] as number);
      const idxB = base + (comboB[k] as number);
      rawA += stats.rawSums[idxA] as number;
      sumA += stats.centeredSums[idxA] as number;
      sqA += stats.centeredSquares[idxA] as number;
      rawB += stats.rawSums[idxB] as number;
      sumB += stats.centeredSums[idxB] as number;
      sqB += stats.centeredSquares[idxB] as number;
    }
    perfA[i] = performanceOf(rawA, sumA, sqA, halfPeriods, metric);
    perfB[i] = performanceOf(rawB, sumB, sqB, halfPeriods, metric);
  }
};

const computeValidatedPbo = (valid: ValidatedPboInput): PboResult => {
  const {
    includeLogits,
    metric,
    nCombinations,
    nPeriodsInput,
    nTrials,
    partitions,
    periodsPerPartition,
    returns,
  } = valid;
  const nPeriodsUsed = periodsPerPartition * partitions;
  const droppedPeriods = nPeriodsInput - nPeriodsUsed;
  const halfPartitions = partitions / 2;
  const halfPeriods = periodsPerPartition * halfPartitions;
  const stats = precomputeBlockStats(
    returns,
    nTrials,
    partitions,
    periodsPerPartition
  );

  // Visit every complementary pair (A, B) with 0 in A. By lexicographic reversal of
  // complements, A sits at canonical index k and B at (nCombinations - 1 - k).
  const comboA = new Int32Array(halfPartitions);
  for (let k = 0; k < halfPartitions; k += 1) comboA[k] = k;
  const comboB = new Int32Array(halfPartitions);

  const perfA = new Float64Array(nTrials);
  const perfB = new Float64Array(nTrials);
  const scratch = new Float64Array(nTrials);
  const logits = new Float64Array(nCombinations);
  const isBests = new Float64Array(nCombinations);
  const oosBests = new Float64Array(nCombinations);

  const acc: SplitAccumulator = {
    domMedSum: 0,
    domOptSum: 0,
    finitePairCount: 0,
    finiteSplitCount: 0,
    isSum: 0,
    lossHits: 0,
    oosSum: 0,
    outperformHits: 0,
    pboHits: 0,
  };

  let pairIndex = 0;
  do {
    fillComplement(comboA, comboB, partitions);
    fillSplitPerformances(
      stats,
      comboA,
      comboB,
      partitions,
      halfPeriods,
      metric,
      perfA,
      perfB
    );
    scoreSplit(
      perfA,
      perfB,
      scratch,
      pairIndex,
      logits,
      isBests,
      oosBests,
      acc
    );
    scoreSplit(
      perfB,
      perfA,
      scratch,
      nCombinations - 1 - pairIndex,
      logits,
      isBests,
      oosBests,
      acc
    );
    pairIndex += 1;
  } while (nextHalfCombination(comboA, partitions));

  const hasFiniteSplits = acc.finiteSplitCount > 0;
  const meanOosOptimal = hasFiniteSplits
    ? acc.domOptSum / acc.finiteSplitCount
    : null;
  const meanOosMedianTrial = hasFiniteSplits
    ? acc.domMedSum / acc.finiteSplitCount
    : null;
  const meanOosExcess = hasFiniteSplits
    ? (acc.domOptSum - acc.domMedSum) / acc.finiteSplitCount
    : null;
  return {
    degradation: summarizeDegradation(isBests, oosBests, acc),
    droppedPeriods,
    logits: includeLogits ? Array.from(logits) : null,
    logitSummary: summarizeLogits(logits),
    metric,
    nCombinations,
    nPartitions: partitions,
    nPeriodsInput,
    nPeriodsUsed,
    nTrials,
    pbo: acc.pboHits / nCombinations,
    periodsPerPartition,
    probabilityOfLoss: acc.lossHits / nCombinations,
    researchOnly: true,
    stochasticDominance: {
      finiteSplits: acc.finiteSplitCount,
      meanOosExcess,
      meanOosMedianTrial,
      meanOosOptimal,
      outperformanceRate: acc.outperformHits / nCombinations,
    },
    version: PBO_VERSION,
  };
};

/**
 * Computes CSCV / PBO (Bailey et al. 2017) on an N x T trial return matrix.
 * Defaults to S = 16 partitions (12,870 symmetric splits) and the per-period Sharpe metric.
 */
export const computePbo = (input: PboInput): PboResult => {
  const checked = validatePboInput(input);
  if (!checked.ok) throw new PboInputError(checked.reason);
  return computeValidatedPbo(checked.value);
};

/** Safe diagnostic wrapper: returns `{ result, reason: null }` or `{ result: null, reason }`. */
export const assessPbo = (input: PboInput): PboAssessment => {
  const checked = validatePboInput(input);
  if (!checked.ok) return { reason: checked.reason, result: null };
  return { reason: null, result: computeValidatedPbo(checked.value) };
};

/** Projects a full PboResult onto the compact optimization diagnostics contract shape. */
export const toOptimizationPbo = (result: PboResult): OptimizationPbo => ({
  metric: result.metric,
  nCombinations: result.nCombinations,
  nPartitions: result.nPartitions,
  nPeriodsUsed: result.nPeriodsUsed,
  nTrials: result.nTrials,
  pbo: result.pbo,
});

/**
 * Aligns dated equity curves from multiple trials onto their common chronological timestamps
 * and computes the aligned N x (M - 1) simple per-period return matrix for CSCV / PBO.
 */
export const alignTrialReturns = (
  trials: readonly TrialEquitySeries[]
): AlignedTrialReturns => {
  requireCondition(
    trials.length >= MIN_PBO_TRIALS,
    `Trial return alignment requires at least ${MIN_PBO_TRIALS} trials`
  );

  const maps: Map<string, number>[] = [];
  const trialIds: string[] = [];

  for (const trial of trials) {
    trialIds.push(trial.id);
    const map = new Map<string, number>();
    let previousMs = Number.NEGATIVE_INFINITY;
    for (const point of trial.equity) {
      const ms = timeMs(point.t);
      requireCondition(
        Number.isFinite(ms),
        `Trial ${trial.id} has an invalid timestamp: ${point.t}`
      );
      requireCondition(
        ms > previousMs,
        `Trial ${trial.id} equity timestamps must be strictly increasing`
      );
      requireCondition(
        Number.isFinite(point.equity) && point.equity > 0,
        `Trial ${trial.id} equity values must be finite positive numbers`
      );
      previousMs = ms;
      map.set(point.t, point.equity);
    }
    maps.push(map);
  }

  const commonTimestamps: string[] = [];
  for (const point of at(trials, 0).equity) {
    let presentInAll = true;
    for (let i = 1; i < maps.length; i += 1) {
      if (!at(maps, i).has(point.t)) {
        presentInAll = false;
        break;
      }
    }
    if (presentInAll) commonTimestamps.push(point.t);
  }

  requireCondition(
    commonTimestamps.length >= 2,
    "Trials must share at least 2 common timestamps to compute aligned returns"
  );

  const returns = maps.map((map) => {
    const series: number[] = [];
    let previous = map.get(at(commonTimestamps, 0)) as number;
    for (let k = 1; k < commonTimestamps.length; k += 1) {
      const current = map.get(at(commonTimestamps, k)) as number;
      series.push((current - previous) / previous);
      previous = current;
    }
    return series;
  });

  return {
    dates: commonTimestamps.slice(1),
    returns,
    trialIds,
  };
};
