// Deterministic Quant Roadmap multi-sleeve portfolio optimizer and fat-tail risk report engine.
// Research math only for defined-risk option-sleeve risk budgeting (no share positions, no orders).
import type {
  QuantRoadmapRiskReportInput,
  QuantRoadmapRiskReportOutput,
} from "../contracts/quant-lab.ts";
import { at, mean, quantile, sorted, stdev } from "./quant-arrays.ts";
import {
  normalQuantile,
  studentTCdf,
  studentTQuantile,
} from "./quant-distributions.ts";

export class QuantRoadmapReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuantRoadmapReportError";
  }
}

const DEFINED_RISK_NOTICE =
  "Research analytics only for defined-risk option-sleeve risk budgeting. No share positions are opened, no orders are placed, and engine risk caps remain unchanged.";

const FRONTIER_SAMPLES = 1500;
const FRONTIER_BUCKETS = 12;
const MAX_MONTE_CARLO_STEPS_WORK = 250_000;
const EPS = 1e-12;

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

const seededRandom = (seed: number): (() => number) => {
  const modulus = 2_147_483_647;
  let state = Math.abs(Math.trunc(seed)) % modulus || 1;
  return () => {
    state = (state * 48_271) % modulus;
    return state / modulus;
  };
};

const gaussian =
  (random: () => number): (() => number) =>
  () => {
    const u = 1 - random();
    const v = random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

/** Gamma(shape, 1) draw via Marsaglia-Tsang for shape >= 1 (df >= 2.5 => df/2 >= 1.25). */
const gammaDraw = (
  shape: number,
  random: () => number,
  gauss: () => number
): number => {
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const z = gauss();
    const x = 1 + c * z;
    if (x <= 0) continue;
    const v = x * x * x;
    const u = random();
    if (
      u < 1 - 0.0331 * z ** 4 ||
      Math.log(u) < 0.5 * z * z + d * (1 - v + Math.log(v))
    ) {
      return d * v;
    }
  }
};

const sampleCovariance = (
  xs: readonly number[],
  ys: readonly number[]
): number => {
  const mx = mean(xs);
  const my = mean(ys);
  let total = 0;
  for (let i = 0; i < xs.length; i += 1) {
    total += (at(xs, i) - mx) * (at(ys, i) - my);
  }
  return total / (xs.length - 1);
};

/** Projects non-negative weights onto { sum w = 1, 0 <= w_i <= cap }. */
export const projectCappedSimplex = (
  raw: readonly number[],
  cap: number
): number[] => {
  const n = raw.length;
  const weights = raw.map((x) => Math.max(0, x));
  const total = weights.reduce((a, b) => a + b, 0);
  const out =
    total <= EPS ? weights.map(() => 1 / n) : weights.map((x) => x / total);
  const fixed = new Array<boolean>(n).fill(false);
  for (let iter = 0; iter <= n; iter += 1) {
    let overflow = 0;
    let freeSum = 0;
    let freeCount = 0;
    for (let i = 0; i < n; i += 1) {
      if (fixed[i]) continue;
      const w = at(out, i);
      if (w > cap) {
        overflow += w - cap;
        out[i] = cap;
        fixed[i] = true;
      } else {
        freeSum += w;
        freeCount += 1;
      }
    }
    if (overflow <= EPS || freeCount === 0) break;
    for (let i = 0; i < n; i += 1) {
      if (fixed[i]) continue;
      const share = freeSum > EPS ? at(out, i) / freeSum : 1 / freeCount;
      out[i] = at(out, i) + overflow * share;
    }
  }
  const finalSum = out.reduce((a, b) => a + b, 0);
  return out.map((x) => x / finalSum);
};

/** Lower-triangular Cholesky with tiny diagonal floor so degenerate series remain stable. */
const choleskyStable = (cov: readonly (readonly number[])[]): number[][] => {
  const n = cov.length;
  const lower = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    const rowI = lower[i] as number[];
    const covRowI = cov[i] as readonly number[];
    for (let j = 0; j <= i; j += 1) {
      const rowJ = lower[j] as number[];
      let total = 0;
      for (let k = 0; k < j; k += 1) {
        total += at(rowI, k) * at(rowJ, k);
      }
      if (i === j) {
        const diag = at(covRowI, i) - total;
        rowI[j] = Math.sqrt(Math.max(diag, 1e-12));
      } else {
        rowI[j] = (at(covRowI, j) - total) / at(rowJ, j);
      }
    }
  }
  return lower;
};

const portfolioVar = (
  weights: readonly number[],
  cov: readonly (readonly number[])[]
): number => {
  let total = 0;
  for (let i = 0; i < weights.length; i += 1) {
    const wi = at(weights, i);
    const covRowI = cov[i] as readonly number[];
    for (let j = 0; j < weights.length; j += 1) {
      total += wi * at(weights, j) * at(covRowI, j);
    }
  }
  return Math.max(0, total);
};

const evaluateMix = (
  weights: readonly number[],
  annualMeans: readonly number[],
  annualCov: readonly (readonly number[])[],
  betas: readonly number[],
  riskFreeAnnual: number
) => {
  let annualReturn = 0;
  let betaToFirst = 0;
  for (let i = 0; i < weights.length; i += 1) {
    annualReturn += at(weights, i) * at(annualMeans, i);
    betaToFirst += at(weights, i) * at(betas, i);
  }
  const annualVolatility = Math.sqrt(portfolioVar(weights, annualCov));
  const sharpe =
    annualVolatility <= EPS
      ? 0
      : (annualReturn - riskFreeAnnual) / annualVolatility;
  return {
    annualReturn: round6(annualReturn),
    annualVolatility: round6(annualVolatility),
    betaToFirst: round6(betaToFirst),
    sharpe: round6(sharpe),
    weights: weights.map(round6),
  };
};

export const computeQuantRoadmapRiskReport = (
  input: QuantRoadmapRiskReportInput
): QuantRoadmapRiskReportOutput => {
  const n = input.sleeves.length;
  const firstSleeve = input.sleeves[0];
  if (firstSleeve === undefined || n < 2) {
    throw new QuantRoadmapReportError("At least two sleeves are required.");
  }
  if (input.maxWeight * n < 1 - 1e-9) {
    throw new QuantRoadmapReportError(
      `Max weight (${input.maxWeight}) times ${n} sleeves must be at least 1.0 so weights can sum to 100%.`
    );
  }
  if (input.simulations * input.horizonPeriods > MAX_MONTE_CARLO_STEPS_WORK) {
    throw new QuantRoadmapReportError(
      `Simulations (${input.simulations}) times horizon (${input.horizonPeriods}) exceeds the ${MAX_MONTE_CARLO_STEPS_WORK} step budget.`
    );
  }
  const observations = firstSleeve.returns.length;
  for (const sleeve of input.sleeves) {
    if (sleeve.returns.length !== observations) {
      throw new QuantRoadmapReportError(
        `All sleeves must have the same observation count (expected ${observations}, got ${sleeve.returns.length} for ${sleeve.name}).`
      );
    }
  }

  const periodsPerYear = input.periodsPerYear;
  const periodMeans = input.sleeves.map((s) => mean(s.returns));
  const periodStds = input.sleeves.map((s) => stdev(s.returns));
  const periodCov = input.sleeves.map((a) =>
    input.sleeves.map((b) => sampleCovariance(a.returns, b.returns))
  );
  const annualCov = periodCov.map((r) => r.map((v) => v * periodsPerYear));
  const annualMeans = periodMeans.map((m) => m * periodsPerYear);

  const correlationMatrix = input.sleeves.map((_, i) =>
    input.sleeves.map((__, j) => {
      if (i === j) return 1;
      const denom = at(periodStds, i) * at(periodStds, j);
      const covRow = periodCov[i] as readonly number[];
      return denom <= EPS ? 0 : round6(at(covRow, j) / denom);
    })
  );

  const firstVar = at(periodCov[0] as readonly number[], 0);
  const betas = input.sleeves.map((_, i) => {
    if (i === 0) return 1;
    const covRow = periodCov[i] as readonly number[];
    return firstVar <= EPS ? 0 : at(covRow, 0) / firstVar;
  });

  const tCrit95 = studentTQuantile(0.975, observations - 1);
  const sleeves = input.sleeves.map((sleeve, i) => {
    const pm = at(periodMeans, i);
    const ps = at(periodStds, i);
    const annMean = at(annualMeans, i);
    const annVol = ps * Math.sqrt(periodsPerYear);
    const seAnnual = (ps / Math.sqrt(observations)) * periodsPerYear;
    const marginOfError95 = tCrit95 * seAnnual;
    const tStat = ps <= EPS ? 0 : pm / (ps / Math.sqrt(observations));
    const pValue =
      ps <= EPS ? 1 : 2 * (1 - studentTCdf(Math.abs(tStat), observations - 1));
    let sumLog = 0;
    let m3 = 0;
    let m4 = 0;
    for (const r of sleeve.returns) {
      sumLog += Math.log1p(r);
      const d = r - pm;
      m3 += d ** 3;
      m4 += d ** 4;
    }
    const years = observations / periodsPerYear;
    const annualCagr = Math.expm1(sumLog / years);
    const skewness = ps <= EPS ? 0 : m3 / observations / ps ** 3;
    const excessKurtosis = ps <= EPS ? 0 : m4 / observations / ps ** 4 - 3;
    const sharpe =
      annVol <= EPS ? 0 : (annMean - input.riskFreeAnnual) / annVol;
    return {
      annualCagr: round6(annualCagr),
      annualMean: round6(annMean),
      annualVolatility: round6(annVol),
      betaToFirst: round6(at(betas, i)),
      ci95High: round6(annMean + marginOfError95),
      ci95Low: round6(annMean - marginOfError95),
      excessKurtosis: round6(excessKurtosis),
      marginOfError95: round6(marginOfError95),
      name: sleeve.name,
      pValue: round6(Math.max(0, Math.min(1, pValue))),
      sharpe: round6(sharpe),
      skewness: round6(skewness),
      tStatistic: round6(tStat),
      volatilityDrag: round6(annMean - annualCagr),
    };
  });

  const equalWeights = Array.from({ length: n }, () => 1 / n);
  const equalWeight = evaluateMix(
    equalWeights,
    annualMeans,
    annualCov,
    betas,
    input.riskFreeAnnual
  );

  const random = seededRandom(input.seed);
  const gauss = gaussian(random);
  const candidates = [equalWeight];

  for (let i = 0; i < n; i += 1) {
    const tilted = Array.from({ length: n }, (_, j) => (j === i ? 10 : 1));
    candidates.push(
      evaluateMix(
        projectCappedSimplex(tilted, input.maxWeight),
        annualMeans,
        annualCov,
        betas,
        input.riskFreeAnnual
      )
    );
  }
  for (let s = 0; s < FRONTIER_SAMPLES; s += 1) {
    const raw = Array.from({ length: n }, () => -Math.log(1 - random()));
    candidates.push(
      evaluateMix(
        projectCappedSimplex(raw, input.maxWeight),
        annualMeans,
        annualCov,
        betas,
        input.riskFreeAnnual
      )
    );
  }

  let minVariance = equalWeight;
  let maxSharpe = equalWeight;
  let minVol = equalWeight.annualVolatility;
  let maxVol = equalWeight.annualVolatility;
  for (const c of candidates) {
    if (c.annualVolatility < minVariance.annualVolatility) minVariance = c;
    if (c.sharpe > maxSharpe.sharpe) maxSharpe = c;
    if (c.annualVolatility < minVol) minVol = c.annualVolatility;
    if (c.annualVolatility > maxVol) maxVol = c.annualVolatility;
  }

  const volSpan = Math.max(EPS, maxVol - minVol);
  const bucketBest = new Map<number, typeof equalWeight>();
  for (const c of candidates) {
    const idx = Math.min(
      FRONTIER_BUCKETS - 1,
      Math.floor(((c.annualVolatility - minVol) / volSpan) * FRONTIER_BUCKETS)
    );
    const prev = bucketBest.get(idx);
    if (prev === undefined || c.annualReturn > prev.annualReturn) {
      bucketBest.set(idx, c);
    }
  }
  const frontier = [...bucketBest.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, p]) => ({
      annualReturn: p.annualReturn,
      annualVolatility: p.annualVolatility,
      sharpe: p.sharpe,
      weights: p.weights,
    }));

  const cholesky = choleskyStable(periodCov);
  const optWeights = maxSharpe.weights;
  const horizon = input.horizonPeriods;
  const sims = input.simulations;
  const df = input.tailDf;
  const stepValues: number[][] = Array.from(
    { length: horizon + 1 },
    () => new Array<number>(sims)
  );
  (stepValues[0] as number[]).fill(1);

  const terminalReturns = new Array<number>(sims);
  for (let s = 0; s < sims; s += 1) {
    let wealth = 1;
    for (let t = 1; t <= horizon; t += 1) {
      const z = Array.from({ length: n }, () => gauss());
      const chiSq = 2 * gammaDraw(df / 2, random, gauss);
      const tScale = Math.sqrt((df - 2) / Math.max(chiSq, EPS));
      let portRet = 0;
      for (let i = 0; i < n; i += 1) {
        const rowI = cholesky[i] as number[];
        let corrShock = 0;
        for (let j = 0; j <= i; j += 1) {
          corrShock += at(rowI, j) * at(z, j);
        }
        const sleeveRet = Math.max(
          -0.95,
          at(periodMeans, i) + corrShock * tScale
        );
        portRet += at(optWeights, i) * sleeveRet;
      }
      wealth *= Math.max(0.01, 1 + portRet);
      (stepValues[t] as number[])[s] = wealth;
    }
    terminalReturns[s] = wealth - 1;
  }

  const fanSteps = stepValues.map((vals, step) => {
    const ordered = sorted(vals);
    return {
      p5: round6(quantile(ordered, 0.05)),
      p25: round6(quantile(ordered, 0.25)),
      p50: round6(quantile(ordered, 0.5)),
      p75: round6(quantile(ordered, 0.75)),
      p95: round6(quantile(ordered, 0.95)),
      step,
    };
  });

  const terminalMultiples = sorted(stepValues[horizon] as number[]);
  const terminalRetSorted = sorted(terminalReturns);
  const alpha = 1 - input.confidence;
  const studentTVar = Math.max(0, -quantile(terminalRetSorted, alpha));
  const tailCutoff = Math.max(1, Math.floor(alpha * sims));
  let tailSum = 0;
  for (let i = 0; i < tailCutoff; i += 1) {
    tailSum += -at(terminalRetSorted, i);
  }
  const studentTEs = Math.max(studentTVar, tailSum / tailCutoff);

  const horizonMean =
    optWeights.reduce((acc, w, i) => acc + w * at(periodMeans, i), 0) * horizon;
  const horizonVol = Math.sqrt(portfolioVar(optWeights, periodCov) * horizon);
  const zAlpha = normalQuantile(input.confidence);
  const phiZ = Math.exp(-0.5 * zAlpha * zAlpha) / Math.sqrt(2 * Math.PI);
  const normalVar = Math.max(0, -(horizonMean - zAlpha * horizonVol));
  const normalEs = Math.max(
    normalVar,
    -(horizonMean - (horizonVol * phiZ) / alpha)
  );
  const lossCount = terminalMultiples.filter((w) => w < 1).length;

  return {
    correlationMatrix,
    definedRiskNotice: DEFINED_RISK_NOTICE,
    equalWeight,
    frontier,
    maxSharpe,
    minVariance,
    monteCarlo: {
      confidence: input.confidence,
      fanSteps,
      horizonPeriods: horizon,
      lossProbability: round6(lossCount / sims),
      meanMultiple: round6(mean(terminalMultiples)),
      medianMultiple: round6(quantile(terminalMultiples, 0.5)),
      normalEs: round6(normalEs),
      normalVar: round6(normalVar),
      p5Multiple: round6(quantile(terminalMultiples, 0.05)),
      p25Multiple: round6(quantile(terminalMultiples, 0.25)),
      p75Multiple: round6(quantile(terminalMultiples, 0.75)),
      p95Multiple: round6(quantile(terminalMultiples, 0.95)),
      simulations: sims,
      studentTEs: round6(studentTEs),
      studentTVar: round6(studentTVar),
      tailDf: df,
    },
    observations,
    periodsPerYear,
    researchOnly: true,
    sleeves,
  };
};
