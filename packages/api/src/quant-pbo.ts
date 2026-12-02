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
// Keeps centered squares and sums strictly below float64 overflow (~1.8e308) up to MAX_PBO_WORK periods.
export const MAX_PBO_RETURN_MAGNITUDE = 1e140;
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

const validPartitionCountSchema = z
  .number()
  .int()
  .min(MIN_PBO_PARTITIONS)
  .max(MAX_PBO_PARTITIONS)
  .multipleOf(2);

export const PboMetricSchema = z.enum(PBO_METRICS);

export const PboInputSchema = z
  .object({
    includeLogits: z.boolean().optional(),
    metric: PboMetricSchema.optional(),
    partitions: validPartitionCountSchema.optional(),
    returns: z.array(z.array(finiteNumber)).min(MIN_PBO_TRIALS),
  })
  .strict();

export type PboInput = Readonly<{
  returns: readonly (readonly number[])[];
  partitions?: number | undefined;
  metric?: PboMetric | undefined;
  includeLogits?: boolean | undefined;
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
    nPartitions: validPartitionCountSchema,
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
    nPartitions: validPartitionCountSchema,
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
      const value = at(row, t);
      if (
        !Number.isFinite(value) ||
        Math.abs(value) > MAX_PBO_RETURN_MAGNITUDE
      ) {
        return {
          ok: false,
          reason: `All trial return values must be finite numbers with magnitude <= ${MAX_PBO_RETURN_MAGNITUDE}`,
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

// Per-block sufficient statistics (Chan, Golub, LeVeque 1979 parallel variance):
// Each block stores its own mean and within-block sum of squared deviations M2.
// Combining any half-subset A depends solely on blocks in A (preserving exact ties
// regardless of returns outside A) and sums only non-negative squares (no cancellation).
type BlockStats = Readonly<{
  means: Float64Array;
  m2: Float64Array;
}>;

const precomputeBlockStats = (
  returns: readonly (readonly number[])[],
  nTrials: number,
  partitions: number,
  periodsPerPartition: number
): BlockStats => {
  const means = new Float64Array(nTrials * partitions);
  const m2 = new Float64Array(nTrials * partitions);

  for (let i = 0; i < nTrials; i += 1) {
    const row = at(returns, i);
    const base = i * partitions;
    for (let b = 0; b < partitions; b += 1) {
      const start = b * periodsPerPartition;
      const end = start + periodsPerPartition;
      let sum = 0;
      for (let t = start; t < end; t += 1) sum += row[t] as number;
      const blockMean = sum / periodsPerPartition;
      let sq = 0;
      for (let t = start; t < end; t += 1) {
        const diff = (row[t] as number) - blockMean;
        sq += diff * diff;
      }
      means[base + b] = blockMean;
      m2[base + b] = sq;
    }
  }
  return { m2, means };
};

const subsetPerformance = (
  stats: BlockStats,
  base: number,
  combo: Int32Array,
  periodsPerPartition: number,
  halfPeriods: number,
  metric: PboMetric
): number => {
  const halfPartitions = combo.length;
  let meanSum = 0;
  for (let k = 0; k < halfPartitions; k += 1) {
    meanSum += stats.means[base + (combo[k] as number)] as number;
  }
  const mean = meanSum / halfPartitions;
  if (metric === "mean") return mean;
  let sumSq = 0;
  for (let k = 0; k < halfPartitions; k += 1) {
    const idx = base + (combo[k] as number);
    const diff = (stats.means[idx] as number) - mean;
    sumSq += (stats.m2[idx] as number) + periodsPerPartition * diff * diff;
  }
  const std = Math.sqrt(sumSq / (halfPeriods - 1));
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
  // For any y* in a sorted array y of length N >= 2 (including +/-Infinity),
  // y* > median(y) iff y* > y[floor((N - 1) / 2)], avoiding (-Inf + +Inf)/2 NaN.
  const lowerMedian = scratch[Math.floor((nTrials - 1) / 2)] as number;
  if (targetOos > lowerMedian) acc.outperformHits += 1;
  const medianOos = medianOfSorted(scratch);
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

// Scale-invariant OLS over finite (IS, OOS) winner pairs: normalizes centered deviations by their
// max absolute value so neither tiny (~1e-160) nor huge (~1e80) return scales underflow/overflow.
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
  let scaleX = 0;
  let scaleY = 0;
  for (let i = 0; i < isBests.length; i += 1) {
    const x = isBests[i] as number;
    const y = oosBests[i] as number;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const ax = Math.abs(x - meanIs);
      const ay = Math.abs(y - meanOos);
      if (ax > scaleX) scaleX = ax;
      if (ay > scaleY) scaleY = ay;
    }
  }
  if (!hasSpread(meanIs, scaleX)) {
    return {
      finitePairs: acc.finitePairCount,
      intercept: null,
      meanIs,
      meanOos,
      rSquared: null,
      slope: null,
    };
  }
  if (!hasSpread(meanOos, scaleY)) {
    return {
      finitePairs: acc.finitePairCount,
      intercept: meanOos,
      meanIs,
      meanOos,
      rSquared: null,
      slope: 0,
    };
  }
  let sxxNorm = 0;
  let syyNorm = 0;
  let sxyNorm = 0;
  for (let i = 0; i < isBests.length; i += 1) {
    const x = isBests[i] as number;
    const y = oosBests[i] as number;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const nx = (x - meanIs) / scaleX;
      const ny = (y - meanOos) / scaleY;
      sxxNorm += nx * nx;
      syyNorm += ny * ny;
      sxyNorm += nx * ny;
    }
  }
  const corr = sxyNorm / Math.sqrt(sxxNorm) / Math.sqrt(syyNorm);
  const rSquared = Math.min(1, Math.max(0, corr * corr));
  const rawSlope = (sxyNorm / sxxNorm) * (scaleY / scaleX);
  const rawIntercept = meanOos - rawSlope * meanIs;
  const finiteFit = Number.isFinite(rawSlope) && Number.isFinite(rawIntercept);
  return {
    finitePairs: acc.finitePairCount,
    intercept: finiteFit ? rawIntercept : null,
    meanIs,
    meanOos,
    rSquared,
    slope: finiteFit ? rawSlope : null,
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
  periodsPerPartition: number,
  halfPeriods: number,
  metric: PboMetric,
  perfA: Float64Array,
  perfB: Float64Array
): void => {
  for (let i = 0; i < perfA.length; i += 1) {
    const base = i * partitions;
    perfA[i] = subsetPerformance(
      stats,
      base,
      comboA,
      periodsPerPartition,
      halfPeriods,
      metric
    );
    perfB[i] = subsetPerformance(
      stats,
      base,
      comboB,
      periodsPerPartition,
      halfPeriods,
      metric
    );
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
      periodsPerPartition,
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
 * Aligns dated equity curves from multiple trials onto their common UTC timestamps
 * and computes the aligned N x (M - 1) simple per-period return matrix for CSCV / PBO.
 */
export const alignTrialReturns = (
  trials: readonly TrialEquitySeries[]
): AlignedTrialReturns => {
  requireCondition(
    trials.length >= MIN_PBO_TRIALS,
    `Trial return alignment requires at least ${MIN_PBO_TRIALS} trials`
  );

  const maps: Map<number, number>[] = [];
  const trialIds: string[] = [];
  const baseTimestamps: { ms: number; t: string }[] = [];

  for (let trialIndex = 0; trialIndex < trials.length; trialIndex += 1) {
    const trial = at(trials, trialIndex);
    requireCondition(
      trial.id.trim().length > 0,
      "Each trial must have a non-empty id"
    );
    trialIds.push(trial.id);
    const map = new Map<number, number>();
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
      map.set(ms, point.equity);
      if (trialIndex === 0) baseTimestamps.push({ ms, t: point.t });
    }
    maps.push(map);
  }

  const alignedEquities: number[][] = maps.map(() => []);
  const commonDates: string[] = [];
  for (const entry of baseTimestamps) {
    const values: number[] = [];
    let presentInAll = true;
    for (let i = 0; i < maps.length; i += 1) {
      const equity = at(maps, i).get(entry.ms);
      if (equity === undefined) {
        presentInAll = false;
        break;
      }
      values.push(equity);
    }
    if (presentInAll) {
      commonDates.push(entry.t);
      for (let i = 0; i < alignedEquities.length; i += 1) {
        at(alignedEquities, i).push(at(values, i));
      }
    }
  }

  requireCondition(
    commonDates.length >= 2,
    "Trials must share at least 2 common timestamps to compute aligned returns"
  );

  const returns = alignedEquities.map((equities, trialIndex) => {
    const id = at(trialIds, trialIndex);
    const series: number[] = [];
    let previous = at(equities, 0);
    for (let k = 1; k < equities.length; k += 1) {
      const current = at(equities, k);
      const ret = (current - previous) / previous;
      requireCondition(
        Number.isFinite(ret),
        `Trial ${id} produced a non-finite return ratio`
      );
      series.push(ret);
      previous = current;
    }
    return series;
  });

  return {
    dates: commonDates.slice(1),
    returns,
    trialIds,
  };
};
