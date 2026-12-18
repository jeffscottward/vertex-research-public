// Multiple-testing corrections for a set of backtests of one strategy (or one ledger task):
// the deflated Sharpe ratio (Bailey and Lopez de Prado 2014) and Benjamini-Hochberg q-values.

import { LEGACY_STRATEGY_FAMILY_ALIASES } from "../contracts/gate-profiles.ts";
import { at, hasSpread, mean, timeMs } from "./quant-arrays.ts";
import {
  normalCdfPrecise,
  normalQuantile,
  studentTCdf,
} from "./quant-distributions.ts";

const EULER_GAMMA = 0.577_215_664_901_532_9;
const YEAR_MS = 365.25 * 24 * 60 * 60 * 1000;
const FDR_ALPHA = 0.05;
export const MAX_EFFECTIVE_TRIALS_MATRIX = 500;
const DEFAULT_EFFECTIVE_TRIALS_MIN_OVERLAP = 20;
const MIN_OVERLAP_FLOOR = 3;
const JACOBI_TOLERANCE = 1e-10;
const JACOBI_MAX_SWEEPS = 100;

// Pearson correlation over overlapping finite index positions; null when fewer than minOverlap
// finite observations overlap or either overlapping slice has zero variance.
export const pairwiseCorrelation = (
  left: readonly number[],
  right: readonly number[],
  minOverlap = DEFAULT_EFFECTIVE_TRIALS_MIN_OVERLAP
): number | null => {
  const limit = Math.min(left.length, right.length);
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let index = 0; index < limit; index += 1) {
    const x = at(left, index);
    const y = at(right, index);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      count += 1;
      sumX += x;
      sumY += y;
    }
  }
  if (count < minOverlap) return null;
  const meanX = sumX / count;
  const meanY = sumY / count;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let index = 0; index < limit; index += 1) {
    const x = at(left, index);
    const y = at(right, index);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const dx = x - meanX;
      const dy = y - meanY;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
  }
  if (
    !(
      hasSpread(meanX, Math.sqrt(sxx / count)) &&
      hasSpread(meanY, Math.sqrt(syy / count))
    )
  )
    return null;
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
};

const jacobiRotate = (work: number[][], p: number, q: number): void => {
  const rowP = at(work, p);
  const rowQ = at(work, q);
  const app = at(rowP, p);
  const aqq = at(rowQ, q);
  const apq = at(rowP, q);
  const tau = (aqq - app) / (2 * apq);
  const t =
    tau >= 0
      ? 1 / (tau + Math.sqrt(1 + tau * tau))
      : -1 / (-tau + Math.sqrt(1 + tau * tau));
  const c = 1 / Math.sqrt(1 + t * t);
  const s = t * c;
  rowP[p] = app - t * apq;
  rowQ[q] = aqq + t * apq;
  rowP[q] = 0;
  rowQ[p] = 0;
  for (let k = 0; k < work.length; k += 1) {
    if (k === p || k === q) continue;
    const rowK = at(work, k);
    const akp = at(rowK, p);
    const akq = at(rowK, q);
    const nextP = c * akp - s * akq;
    const nextQ = s * akp + c * akq;
    rowK[p] = nextP;
    rowP[k] = nextP;
    rowK[q] = nextQ;
    rowQ[k] = nextQ;
  }
};

const jacobiSweep = (work: number[][]): number => {
  const n = work.length;
  let maxOff = 0;
  for (let p = 0; p < n - 1; p += 1) {
    const rowP = at(work, p);
    for (let q = p + 1; q < n; q += 1) {
      const absApq = Math.abs(at(rowP, q));
      if (absApq > maxOff) maxOff = absApq;
      if (absApq > JACOBI_TOLERANCE) jacobiRotate(work, p, q);
    }
  }
  return maxOff;
};

// Deterministic upper-triangular cyclic Jacobi eigenvalues of a symmetric matrix, sorted descending.
export const symmetricEigenvalues = (
  matrix: readonly (readonly number[])[]
): number[] => {
  const n = matrix.length;
  if (n === 0) return [];
  if (n === 1) return [at(at(matrix, 0), 0)];
  const work = matrix.map((row) => [...row]);
  for (let sweep = 0; sweep < JACOBI_MAX_SWEEPS; sweep += 1) {
    if (jacobiSweep(work) <= JACOBI_TOLERANCE) break;
  }
  return work
    .map((row, index) => at(row, index))
    .sort((left, right) => right - left);
};

export type EffectiveTrialsResult = Readonly<{
  effectiveTrials: number;
  rawTrials: number;
  sampled: number;
  averageCorrelation: number;
  averagePositiveCorrelation: number;
}>;

// Linear clipped-trace scaling from a correlation sample of size `sampleSize` to `totalTrials`.
export const scaleEffectiveTrials = (
  sampleEffective: number,
  sampleSize: number,
  totalTrials: number
): number => {
  if (!(Number.isFinite(totalTrials) && totalTrials >= 1)) return 0;
  if (
    !(
      Number.isFinite(sampleSize) &&
      sampleSize >= 2 &&
      Number.isFinite(sampleEffective)
    )
  )
    return totalTrials;
  const clampedSample = Math.max(1, Math.min(sampleSize, sampleEffective));
  if (totalTrials <= sampleSize) return Math.min(clampedSample, totalTrials);
  const noveltyRatio = (clampedSample - 1) / (sampleSize - 1);
  const scaled = 1 + noveltyRatio * (totalTrials - 1);
  return Math.max(clampedSample, Math.min(totalTrials, scaled));
};

// Monotone clipped-trace PSD spectral effective trials: sum_k min(1, max(0, lambda_k)) of R+,
// where R+[i][j] = max(0, corr(r_i, r_j)). Negative correlations clip to 0 so opposite-sign
// pairs never collapse below 2 independent trials.
export const effectiveTrialsFromSeries = (
  series: readonly (readonly number[])[],
  options?: Readonly<{ totalTrials?: number; minOverlap?: number }>
): EffectiveTrialsResult => {
  const m = series.length;
  if (m > MAX_EFFECTIVE_TRIALS_MATRIX) {
    throw new RangeError(
      `At most ${MAX_EFFECTIVE_TRIALS_MATRIX} return series are supported; got ${m}`
    );
  }
  const minOverlap =
    options?.minOverlap !== undefined && Number.isFinite(options.minOverlap)
      ? Math.max(MIN_OVERLAP_FLOOR, Math.floor(options.minOverlap))
      : DEFAULT_EFFECTIVE_TRIALS_MIN_OVERLAP;
  const rawTrials = options?.totalTrials ?? m;
  if (m === 0) {
    return {
      averageCorrelation: 0,
      averagePositiveCorrelation: 0,
      effectiveTrials:
        Number.isFinite(rawTrials) && rawTrials >= 1 ? rawTrials : 0,
      rawTrials,
      sampled: 0,
    };
  }
  if (m === 1) {
    return {
      averageCorrelation: 0,
      averagePositiveCorrelation: 0,
      effectiveTrials:
        Number.isFinite(rawTrials) && rawTrials > 1 ? rawTrials : 1,
      rawTrials,
      sampled: 1,
    };
  }
  const rPos: number[][] = Array.from({ length: m }, (_row, rowIdx) =>
    Array.from({ length: m }, (_col, colIdx) => (rowIdx === colIdx ? 1 : 0))
  );
  let sumRho = 0;
  let sumPosRho = 0;
  const pairs = (m * (m - 1)) / 2;
  for (let i = 0; i < m - 1; i += 1) {
    const left = at(series, i);
    const rowI = at(rPos, i);
    for (let j = i + 1; j < m; j += 1) {
      const rho = pairwiseCorrelation(left, at(series, j), minOverlap) ?? 0;
      const pos = Math.max(0, rho);
      sumRho += rho;
      sumPosRho += pos;
      rowI[j] = pos;
      at(rPos, j)[i] = pos;
    }
  }
  const eigenvalues = symmetricEigenvalues(rPos);
  const clipped = eigenvalues.reduce(
    (total, value) => total + Math.min(1, Math.max(0, value)),
    0
  );
  const sampleEffective = Math.max(1, Math.min(m, clipped));
  const effectiveTrials =
    options?.totalTrials === undefined
      ? sampleEffective
      : scaleEffectiveTrials(sampleEffective, m, options.totalTrials);
  return {
    averageCorrelation: sumRho / pairs,
    averagePositiveCorrelation: sumPosRho / pairs,
    effectiveTrials,
    rawTrials,
    sampled: m,
  };
};

// Expected maximum Sharpe ratio of nTrials unskilled trials whose Sharpe ratios have the given
// variance (same units as the variance). One trial gives 0: nothing was selected. Fractional
// effective trial counts in (1, 2) interpolate linearly from 0 to expectedMaxSharpe(2, V).
export const expectedMaxSharpe = (
  nTrials: number,
  sharpeVariance: number
): number => {
  if (nTrials <= 1) return 0;
  if (nTrials < 2) return (nTrials - 1) * expectedMaxSharpe(2, sharpeVariance);
  return (
    Math.sqrt(sharpeVariance) *
    ((1 - EULER_GAMMA) * normalQuantile(1 - 1 / nTrials) +
      EULER_GAMMA * normalQuantile(1 - 1 / (nTrials * Math.E)))
  );
};

export type DeflatedSharpe = Readonly<{
  sharpe: number;
  trials: number;
  effectiveTrials?: number;
  sharpeVariance: number;
  observations: number;
  expectedMaxSharpe: number;
  z: number;
  probability: number;
}>;

// All Sharpe inputs per observation (not annualized). kurtosis is raw (3 for normal returns).
export const deflatedSharpe = (
  input: Readonly<{
    sharpe: number;
    trials: number;
    effectiveTrials?: number;
    sharpeVariance: number;
    observations: number;
    skew: number;
    kurtosis: number;
  }>
): DeflatedSharpe | null => {
  const activeTrials = input.effectiveTrials ?? input.trials;
  const benchmark = expectedMaxSharpe(activeTrials, input.sharpeVariance);
  const radicand =
    1 -
    input.skew * input.sharpe +
    ((input.kurtosis - 1) / 4) * input.sharpe ** 2;
  if (input.observations < 2 || !(radicand > 0)) return null;
  const z =
    ((input.sharpe - benchmark) * Math.sqrt(input.observations - 1)) /
    Math.sqrt(radicand);
  return {
    ...(input.effectiveTrials === undefined
      ? {}
      : { effectiveTrials: input.effectiveTrials }),
    expectedMaxSharpe: benchmark,
    observations: input.observations,
    probability: normalCdfPrecise(z),
    sharpe: input.sharpe,
    sharpeVariance: input.sharpeVariance,
    trials: input.trials,
    z,
  };
};

// Benjamini-Hochberg (1995) adjusted p-values (q-values), in input order.
export const benjaminiHochberg = (pValues: readonly number[]): number[] => {
  const m = pValues.length;
  const order = pValues
    .map((value, index) => ({ index, value }))
    .sort((left, right) => left.value - right.value);
  const adjusted = new Array<number>(m).fill(1);
  let running = 1;
  for (let rank = m; rank >= 1; rank -= 1) {
    const entry = at(order, rank - 1);
    running = Math.min(running, (entry.value * m) / rank);
    adjusted[entry.index] = running;
  }
  return adjusted;
};

// Per-period return summary of one trial in the ledger (computed by the database for other trials).
export type TrialReturns = Readonly<{
  id: string;
  returns: number;
  meanReturn: number | null;
  stdReturn: number | null;
  firstT: string | null;
  lastT: string | null;
  /** Optional strategy family tag for per-family DSR scoping (untagged trials stay included fail-closed). */
  strategyFamily?: string;
}>;

// Ledger scopes: one strategy or task of the agent ledger, or one Autopilot series (every
// candidate bred, mutated or tested on a symbol and timeframe).
export type LedgerScope = "strategy" | "task" | "autopilot";

export type TrialLedger<Scope extends LedgerScope = "strategy" | "task"> =
  Readonly<{
    scope: Scope;
    key: string;
    total: number;
    /** Optional strategy family for per-family DSR scoping (excludes trials tagged with other families). */
    strategyFamily?: string;
    // Correlation-calibrated effective independent trials in [1, total]; omitted uses raw total.
    effectiveTrials?: number | null;
    // Other trials in the scope, newest first; at most a bounded number.
    others: readonly TrialReturns[];
  }>;

export type FamilyTrialSeriesEntry = Readonly<{
  id: string;
  strategyFamily?: string;
  returns: readonly number[];
  annualSharpe: number;
}>;

export type PerFamilyEffectiveTrialsResult = Readonly<{
  family: string;
  rawTrials: number;
  effectiveTrials: number;
  sharpeVariance: number;
  averageCorrelation: number;
  averagePositiveCorrelation: number;
  excludedTrials: number;
}>;

/**
 * Filters a trial list to a target strategy family. Untagged trials (`strategyFamily === undefined`)
 * are kept fail-closed so callers cannot collapse N_eff by omitting tags on legacy rows.
 */
const normalizeFamilyTag = (family: string): string =>
  LEGACY_STRATEGY_FAMILY_ALIASES[family] ?? family;

export const scopeTrialsToFamily = <
  T extends Readonly<{ strategyFamily?: string }>,
>(
  trials: readonly T[],
  family: string
): Readonly<{ matched: readonly T[]; excluded: number }> => {
  const target = normalizeFamilyTag(family);
  const matched: T[] = [];
  let excluded = 0;
  for (const trial of trials) {
    if (
      trial.strategyFamily === undefined ||
      normalizeFamilyTag(trial.strategyFamily) === target
    ) {
      matched.push(trial);
    } else {
      excluded += 1;
    }
  }
  return { excluded, matched };
};

/**
 * Computes correlation-calibrated effective trials (`N_eff`) and cross-trial annualized Sharpe
 * variance strictly within `targetFamily` so broken strategies from unrelated families never
 * inflate the DSR null hurdle. Untagged entries stay included fail-closed.
 */
export const perFamilyEffectiveTrials = (
  entries: readonly FamilyTrialSeriesEntry[],
  targetFamily: string,
  options?: Readonly<{ totalFamilyTrials?: number; minOverlap?: number }>
): PerFamilyEffectiveTrialsResult => {
  const canonicalFamily = normalizeFamilyTag(targetFamily);
  const { excluded, matched } = scopeTrialsToFamily(entries, canonicalFamily);
  const series = matched.map((entry) => entry.returns);
  const rawTrials = options?.totalFamilyTrials ?? matched.length;
  const eff = effectiveTrialsFromSeries(series, {
    ...(options?.minOverlap === undefined
      ? {}
      : { minOverlap: options.minOverlap }),
    totalTrials: rawTrials,
  });
  const sharpes = matched
    .map((entry) => entry.annualSharpe)
    .filter((value) => Number.isFinite(value));
  const avg = sharpes.length > 0 ? mean(sharpes) : 0;
  const sharpeVariance =
    sharpes.length < 2
      ? 0
      : sharpes.reduce((sum, value) => sum + (value - avg) ** 2, 0) /
        (sharpes.length - 1);
  return {
    averageCorrelation: eff.averageCorrelation,
    averagePositiveCorrelation: eff.averagePositiveCorrelation,
    effectiveTrials: eff.effectiveTrials,
    excludedTrials: excluded,
    family: canonicalFamily,
    rawTrials,
    sharpeVariance,
  };
};

type UsableTrial = Readonly<{
  id: string;
  annualSharpe: number;
  pValue: number;
}>;

// A trial is usable with three or more returns, spread and a positive elapsed time.
export const usableTrial = (trial: TrialReturns): UsableTrial | null => {
  const { meanReturn, stdReturn, firstT, lastT } = trial;
  if (
    trial.returns < 3 ||
    meanReturn === null ||
    stdReturn === null ||
    !hasSpread(meanReturn, stdReturn) ||
    firstT === null ||
    lastT === null
  )
    return null;
  const years = (timeMs(lastT) - timeMs(firstT)) / YEAR_MS;
  if (!(years > 0)) return null;
  const perPeriod = meanReturn / stdReturn;
  return {
    annualSharpe: perPeriod * Math.sqrt(trial.returns / years),
    id: trial.id,
    pValue:
      1 - studentTCdf(perPeriod * Math.sqrt(trial.returns), trial.returns - 1),
  };
};

export type MultipleTesting<Scope extends LedgerScope = "strategy" | "task"> =
  Readonly<{
    ledger: Readonly<{
      scope: Scope;
      key: string;
      trials: number;
      usableTrials: number;
      sampled: number;
      strategyFamily?: string;
      excludedOtherFamilyTrials?: number;
    }>;
    deflatedSharpe: DeflatedSharpe | null;
    deflatedSharpeReason: string | null;
    benjaminiHochberg: Readonly<{
      alpha: number;
      tested: number;
      discoveries: number;
      qValue: number;
    }> | null;
    benjaminiHochbergReason: string | null;
  }>;

// The current backtest's own figures, from its equity series.
export type CurrentTrial = Readonly<{
  returns: TrialReturns;
  periodsPerYear: number;
  skew: number;
  excessKurtosis: number;
}>;

export const multipleTesting = <Scope extends LedgerScope>(
  ledger: TrialLedger<Scope>,
  current: CurrentTrial | null
): MultipleTesting<Scope> => {
  const self = current === null ? null : usableTrial(current.returns);
  const scoped =
    ledger.strategyFamily === undefined
      ? { excluded: 0, matched: ledger.others }
      : scopeTrialsToFamily(ledger.others, ledger.strategyFamily);
  const scopedTotal = Math.max(
    scoped.matched.length + 1,
    ledger.total - scoped.excluded
  );
  const usable = scoped.matched.flatMap((trial) => {
    const result = usableTrial(trial);
    return result === null ? [] : [result];
  });
  const all = self === null ? usable : [self, ...usable];
  const summary = {
    ...(ledger.strategyFamily === undefined
      ? {}
      : {
          excludedOtherFamilyTrials: scoped.excluded,
          strategyFamily: ledger.strategyFamily,
        }),
    key: ledger.key,
    sampled: scoped.matched.length + 1,
    scope: ledger.scope,
    trials: scopedTotal,
    usableTrials: all.length,
  };
  if (current === null || self === null) {
    const reason =
      "This backtest needs at least three equity returns with variation and elapsed time.";
    return {
      benjaminiHochberg: null,
      benjaminiHochbergReason: reason,
      deflatedSharpe: null,
      deflatedSharpeReason: reason,
      ledger: summary,
    };
  }
  const annual = all.map((trial) => trial.annualSharpe);
  const average = mean(annual);
  const variance =
    annual.length < 2
      ? 0
      : annual.reduce((total, value) => total + (value - average) ** 2, 0) /
        (annual.length - 1);
  const varianceKnown = scopedTotal === 1 || annual.length >= 2;
  // Discard unscoped effectiveTrials when cross-family trials were excluded so stale pooled N_eff
  // never mixes with family-scoped Sharpe variance.
  const calibratedTrials =
    scoped.excluded === 0 &&
    ledger.effectiveTrials !== undefined &&
    ledger.effectiveTrials !== null &&
    Number.isFinite(ledger.effectiveTrials) &&
    ledger.effectiveTrials >= 1 &&
    ledger.effectiveTrials <= scopedTotal
      ? ledger.effectiveTrials
      : undefined;
  const dsr = varianceKnown
    ? deflatedSharpe({
        ...(calibratedTrials === undefined
          ? {}
          : { effectiveTrials: calibratedTrials }),
        kurtosis: current.excessKurtosis + 3,
        observations: current.returns.returns,
        sharpe: self.annualSharpe / Math.sqrt(current.periodsPerYear),
        sharpeVariance: variance / current.periodsPerYear,
        skew: current.skew,
        trials: scopedTotal,
      })
    : null;
  // Results outside the sampled set count as tests with p = 1, which keeps q conservative.
  const unseen = Math.max(0, scopedTotal - summary.sampled);
  const qValues = benjaminiHochberg([
    ...all.map((trial) => trial.pValue),
    ...new Array<number>(unseen).fill(1),
  ]);
  return {
    benjaminiHochberg: {
      alpha: FDR_ALPHA,
      discoveries: qValues.filter((value) => value <= FDR_ALPHA).length,
      qValue: at(qValues, 0),
      tested: qValues.length,
    },
    benjaminiHochbergReason: null,
    deflatedSharpe: dsr,
    deflatedSharpeReason: varianceKnown
      ? dsr === null
        ? "The skew and kurtosis of the returns make the deflation term undefined."
        : null
      : "Other trials exist, but none has usable returns, so the Sharpe variance across trials is unknown.",
    ledger: summary,
  };
};
