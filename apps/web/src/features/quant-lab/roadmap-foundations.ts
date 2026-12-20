// What: Quant Roadmap Areas 1-3 foundations: returns, time value of money, expected value,
// random walk & square-root scaling, volatility drag, and normal vs Student-t fat tails.
// Used by: apps/web/src/features/quant-lab/calculators.ts and chart-models.ts.
import {
  at,
  gaussian,
  mean,
  normalCdf,
  normalPdf,
  seededRandom,
  stdev,
} from "./stats.ts";

const EPS = 1e-12;
const MAX_TRIALS = 5000;
const MAX_WALK_STEPS = 250;
const MAX_WALK_PATHS = 20;

export type ReturnsReport = Readonly<{
  simpleReturns: readonly number[];
  logReturns: readonly number[];
  arithmeticSumSimple: number;
  compoundedReturn: number;
  cumulativeLogReturn: number;
  meanSimple: number;
  meanLog: number;
  growthPath: readonly number[];
  arithmeticPath: readonly number[];
}>;

/** Simple vs log returns and multi-period compounding from a positive price series. */
export const returnsAnalysis = (prices: readonly number[]): ReturnsReport => {
  if (prices.length < 2) {
    throw new RangeError("Provide at least two prices.");
  }
  for (const p of prices) {
    if (!(p > 0)) {
      throw new RangeError("Every price must be greater than zero.");
    }
  }
  const simpleReturns: number[] = [];
  const logReturns: number[] = [];
  const growthPath: number[] = [1];
  const arithmeticPath: number[] = [1];
  let compound = 1;
  let arithSum = 0;
  let logSum = 0;
  for (let i = 1; i < prices.length; i += 1) {
    const prev = at(prices, i - 1);
    const curr = at(prices, i);
    const simple = curr / prev - 1;
    const logRet = Math.log(curr / prev);
    simpleReturns.push(simple);
    logReturns.push(logRet);
    compound *= 1 + simple;
    arithSum += simple;
    logSum += logRet;
    growthPath.push(compound);
    arithmeticPath.push(1 + arithSum);
  }
  return {
    arithmeticPath,
    arithmeticSumSimple: arithSum,
    compoundedReturn: compound - 1,
    cumulativeLogReturn: logSum,
    growthPath,
    logReturns,
    meanLog: mean(logReturns),
    meanSimple: mean(simpleReturns),
    simpleReturns,
  };
};

export type TimeValueInput = Readonly<{
  principal: number;
  annualRate: number;
  years: number;
  compoundsPerYear: number;
  inflationRate: number;
}>;

export type TimeValuePoint = Readonly<{
  year: number;
  nominalFutureValue: number;
  realFutureValue: number;
  discountFactor: number;
}>;

export type TimeValueReport = Readonly<{
  futureValue: number;
  continuousFutureValue: number;
  presentValueOfPrincipal: number;
  effectiveAnnualRate: number;
  realAnnualRate: number;
  realFutureValue: number;
  discountFactor: number;
  schedule: readonly TimeValuePoint[];
}>;

/** Compounding, discounting, effective annual rate, and Fisher inflation adjustment. */
export const timeValueAnalysis = (input: TimeValueInput): TimeValueReport => {
  if (!(input.principal > 0)) {
    throw new RangeError("Principal must be greater than zero.");
  }
  if (!(input.years > 0 && input.years <= 100)) {
    throw new RangeError("Horizon must be between 0 and 100 years.");
  }
  if (
    !Number.isInteger(input.compoundsPerYear) ||
    input.compoundsPerYear < 1 ||
    input.compoundsPerYear > 365
  ) {
    throw new RangeError(
      "Compounding periods per year must be an integer from 1 to 365."
    );
  }
  if (!(input.annualRate > -0.9 && input.annualRate <= 2)) {
    throw new RangeError("Annual rate must be between -0.9 and 2.0.");
  }
  if (!(input.inflationRate > -0.5 && input.inflationRate <= 1)) {
    throw new RangeError("Inflation rate must be between -0.5 and 1.0.");
  }
  const m = input.compoundsPerYear;
  const ear = (1 + input.annualRate / m) ** m - 1;
  const realAnnualRate = (1 + ear) / (1 + input.inflationRate) - 1;
  const futureValue = input.principal * (1 + ear) ** input.years;
  const continuousFutureValue =
    input.principal * Math.exp(input.annualRate * input.years);
  const discountFactor = 1 / (1 + ear) ** input.years;
  const presentValueOfPrincipal = input.principal * discountFactor;
  const realFutureValue = input.principal * (1 + realAnnualRate) ** input.years;

  const steps = Math.max(2, Math.min(40, Math.round(input.years)));
  const schedule: TimeValuePoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const year = (input.years * i) / steps;
    const growth = (1 + ear) ** year;
    schedule.push({
      discountFactor: 1 / growth,
      nominalFutureValue: input.principal * growth,
      realFutureValue: input.principal * (1 + realAnnualRate) ** year,
      year,
    });
  }
  return {
    continuousFutureValue,
    discountFactor,
    effectiveAnnualRate: ear,
    futureValue,
    presentValueOfPrincipal,
    realAnnualRate,
    realFutureValue,
    schedule,
  };
};

export type ExpectedValueInput = Readonly<{
  winProbability: number;
  winPayoff: number;
  lossPayoff: number;
  trials: number;
  seed: number;
}>;

export type ExpectedValueReport = Readonly<{
  expectedValue: number;
  standardDeviation: number;
  breakEvenWinRate: number;
  sampleMean: number;
  runningAverages: readonly number[];
}>;

/** Two-outcome payoff expected value, spread, break-even probability, and LLN convergence. */
export const expectedValueAnalysis = (
  input: ExpectedValueInput
): ExpectedValueReport => {
  if (!(input.winProbability >= 0 && input.winProbability <= 1)) {
    throw new RangeError("Win probability must be between 0 and 1.");
  }
  if (!(input.winPayoff > 0 && input.lossPayoff > 0)) {
    throw new RangeError("Win payoff and loss size must be positive.");
  }
  if (
    !Number.isInteger(input.trials) ||
    input.trials < 10 ||
    input.trials > MAX_TRIALS
  ) {
    throw new RangeError(`Trials must be an integer from 10 to ${MAX_TRIALS}.`);
  }
  const p = input.winProbability;
  const expectedValue = p * input.winPayoff - (1 - p) * input.lossPayoff;
  const secondMoment =
    p * input.winPayoff ** 2 + (1 - p) * input.lossPayoff ** 2;
  const standardDeviation = Math.sqrt(
    Math.max(0, secondMoment - expectedValue ** 2)
  );
  const breakEvenWinRate =
    input.lossPayoff / (input.winPayoff + input.lossPayoff);

  const random = seededRandom(input.seed);
  const runningAverages: number[] = [];
  let cumulative = 0;
  for (let i = 1; i <= input.trials; i += 1) {
    cumulative += random() < p ? input.winPayoff : -input.lossPayoff;
    runningAverages.push(cumulative / i);
  }
  return {
    breakEvenWinRate,
    expectedValue,
    runningAverages,
    sampleMean: at(runningAverages, runningAverages.length - 1),
    standardDeviation,
  };
};

export type RandomWalkInput = Readonly<{
  startPrice: number;
  driftPerStep: number;
  stepVolatility: number;
  steps: number;
  paths: number;
  seed: number;
}>;

export type RandomWalkReport = Readonly<{
  paths: readonly (readonly number[])[];
  meanLine: readonly number[];
  upperOneSigma: readonly number[];
  lowerOneSigma: readonly number[];
  upperTwoSigma: readonly number[];
  lowerTwoSigma: readonly number[];
  horizonVol5: number;
  horizonVol21: number;
  horizonVol252: number;
  terminalSpreadOneSigma: number;
}>;

/** Additive/log-scaled random walk simulation paired with the analytical √t spread envelope. */
export const randomWalkAnalysis = (
  input: RandomWalkInput
): RandomWalkReport => {
  if (!(input.startPrice > 0)) {
    throw new RangeError("Start price must be greater than zero.");
  }
  if (!(input.driftPerStep >= -0.5 && input.driftPerStep <= 0.5)) {
    throw new RangeError("Drift per step must be between -0.5 and 0.5.");
  }
  if (!(input.stepVolatility > 0 && input.stepVolatility <= 1)) {
    throw new RangeError("Step volatility must be between 0 and 1.");
  }
  if (
    !Number.isInteger(input.steps) ||
    input.steps < 5 ||
    input.steps > MAX_WALK_STEPS
  ) {
    throw new RangeError(
      `Steps must be an integer from 5 to ${MAX_WALK_STEPS}.`
    );
  }
  if (
    !Number.isInteger(input.paths) ||
    input.paths < 1 ||
    input.paths > MAX_WALK_PATHS
  ) {
    throw new RangeError(
      `Paths must be an integer from 1 to ${MAX_WALK_PATHS}.`
    );
  }
  const gauss = gaussian(seededRandom(input.seed));
  const paths: number[][] = [];
  for (let p = 0; p < input.paths; p += 1) {
    const series = [input.startPrice];
    let logPrice = Math.log(input.startPrice);
    for (let t = 1; t <= input.steps; t += 1) {
      logPrice +=
        input.driftPerStep -
        0.5 * input.stepVolatility ** 2 +
        input.stepVolatility * gauss();
      series.push(Math.exp(logPrice));
    }
    paths.push(series);
  }
  const meanLine: number[] = [];
  const upperOneSigma: number[] = [];
  const lowerOneSigma: number[] = [];
  const upperTwoSigma: number[] = [];
  const lowerTwoSigma: number[] = [];
  for (let t = 0; t <= input.steps; t += 1) {
    const medianLog =
      Math.log(input.startPrice) +
      (input.driftPerStep - 0.5 * input.stepVolatility ** 2) * t;
    const spread = input.stepVolatility * Math.sqrt(t);
    meanLine.push(Math.exp(medianLog));
    upperOneSigma.push(Math.exp(medianLog + spread));
    lowerOneSigma.push(Math.exp(medianLog - spread));
    upperTwoSigma.push(Math.exp(medianLog + 2 * spread));
    lowerTwoSigma.push(Math.exp(medianLog - 2 * spread));
  }
  return {
    horizonVol21: input.stepVolatility * Math.sqrt(21),
    horizonVol252: input.stepVolatility * Math.sqrt(252),
    horizonVol5: input.stepVolatility * Math.sqrt(5),
    lowerOneSigma,
    lowerTwoSigma,
    meanLine,
    paths,
    terminalSpreadOneSigma: input.stepVolatility * Math.sqrt(input.steps),
    upperOneSigma,
    upperTwoSigma,
  };
};

export type VolatilityDragInput = Readonly<{
  arithmeticMean: number;
  volatility: number;
  years: number;
}>;

export type VolatilityDragCurve = Readonly<{
  label: string;
  volatility: number;
  cagr: number;
  points: readonly number[];
}>;

export type VolatilityDragReport = Readonly<{
  arithmeticMean: number;
  geometricCagr: number;
  annualDrag: number;
  terminalWealthZeroVol: number;
  terminalWealthWithVol: number;
  wealthLostToDrag: number;
  curves: readonly VolatilityDragCurve[];
}>;

/** Exact continuous-time volatility drag (g = mu - 0.5*sigma^2) and wealth curves across regimes. */
export const volatilityDragAnalysis = (
  input: VolatilityDragInput
): VolatilityDragReport => {
  if (!(input.volatility >= 0 && input.volatility <= 2)) {
    throw new RangeError("Annual volatility must be between 0 and 2.");
  }
  if (!(input.years >= 1 && input.years <= 60)) {
    throw new RangeError("Horizon must be between 1 and 60 years.");
  }
  if (!(input.arithmeticMean > -0.8 && input.arithmeticMean <= 2)) {
    throw new RangeError("Arithmetic mean must be between -0.8 and 2.0.");
  }
  const steps = Math.min(30, Math.round(input.years));
  const cagrFor = (vol: number) =>
    Math.exp(input.arithmeticMean - 0.5 * vol * vol) - 1;
  const buildCurve = (label: string, vol: number): VolatilityDragCurve => {
    const cagr = cagrFor(vol);
    const points: number[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const yr = (input.years * i) / steps;
      points.push(Math.exp((input.arithmeticMean - 0.5 * vol * vol) * yr));
    }
    return { cagr, label, points, volatility: vol };
  };
  const geometricCagr = cagrFor(input.volatility);
  const zeroVolCagr = cagrFor(0);
  const terminalWealthZeroVol = Math.exp(input.arithmeticMean * input.years);
  const terminalWealthWithVol = Math.exp(
    (input.arithmeticMean - 0.5 * input.volatility ** 2) * input.years
  );
  return {
    annualDrag: zeroVolCagr - geometricCagr,
    arithmeticMean: input.arithmeticMean,
    curves: [
      buildCurve("0% vol", 0),
      buildCurve("0.5× vol", input.volatility * 0.5),
      buildCurve("1× vol", input.volatility),
      buildCurve("1.5× vol", input.volatility * 1.5),
    ],
    geometricCagr,
    terminalWealthWithVol,
    terminalWealthZeroVol,
    wealthLostToDrag: terminalWealthZeroVol - terminalWealthWithVol,
  };
};

/** Log Gamma (Lanczos approximation) for Student-t PDF scaling. */
const logGamma = (z: number): number => {
  const g = 7;
  const p = [
    0.999_999_999_999_809_9, 676.520_368_121_885_1, -1259.139_216_722_402_8,
    771.323_428_777_653_1, -176.615_029_162_140_6, 12.507_343_278_686_905,
    -0.138_571_095_265_720_12, 9.984_369_578_019_572e-6,
    1.505_632_735_149_311_6e-7,
  ] as const;
  const shifted = z - 1;
  let x = p[0];
  for (let i = 1; i < p.length; i += 1) {
    x += (p[i] as number) / (shifted + i);
  }
  const t = shifted + g + 0.5;
  return (
    0.5 * Math.log(2 * Math.PI) +
    (shifted + 0.5) * Math.log(t) -
    t +
    Math.log(x)
  );
};

/** Unit-variance Student-t density for df > 2 at standardized z-score. */
export const unitStudentTPdf = (z: number, df: number): number => {
  const scale = Math.sqrt(df / (df - 2));
  const t = z * scale;
  const logConst =
    logGamma((df + 1) / 2) -
    logGamma(df / 2) -
    0.5 * Math.log(df * Math.PI) +
    Math.log(scale);
  return Math.exp(logConst - ((df + 1) / 2) * Math.log(1 + (t * t) / df));
};

/** Two-sided tail probability P(|Z| > k) for unit-variance Student-t via composite Simpson integration. */
const studentTTailProb = (k: number, df: number): number => {
  const steps = 120;
  const h = k / steps;
  let integral = unitStudentTPdf(0, df) + unitStudentTPdf(k, df);
  for (let i = 1; i < steps; i += 1) {
    integral += (i % 2 === 0 ? 2 : 4) * unitStudentTPdf(i * h, df);
  }
  const center = (2 * h * integral) / 3;
  return Math.max(0, Math.min(1, 1 - center));
};

export type FatTailsDensityPoint = Readonly<{
  z: number;
  normalPdf: number;
  studentTPdf: number;
}>;

export type FatTailsReport = Readonly<{
  mean: number;
  stdev: number;
  skewness: number;
  excessKurtosis: number;
  jarqueBera: number;
  empiricalTwoSigmaCount: number;
  empiricalThreeSigmaCount: number;
  normalThreeSigmaProb: number;
  studentTThreeSigmaProb: number;
  normalFourSigmaProb: number;
  studentTFourSigmaProb: number;
  tailRiskMultiplier3Sigma: number;
  zScores: readonly number[];
  densityCurve: readonly FatTailsDensityPoint[];
}>;

/** Normal vs Student-t fat-tail diagnostics on a return series. */
export const fatTailsAnalysis = (
  returns: readonly number[],
  degreesOfFreedom: number
): FatTailsReport => {
  if (returns.length < 5) {
    throw new RangeError("Provide at least 5 return observations.");
  }
  if (!(degreesOfFreedom > 2.2 && degreesOfFreedom <= 100)) {
    throw new RangeError("Degrees of freedom must be between 2.2 and 100.");
  }
  const m = mean(returns);
  const s = stdev(returns);
  if (s <= EPS) {
    throw new RangeError("Returns must have non-zero standard deviation.");
  }
  const n = returns.length;
  const zScores = returns.map((r) => (r - m) / s);
  let m3 = 0;
  let m4 = 0;
  let twoSigma = 0;
  let threeSigma = 0;
  for (const z of zScores) {
    m3 += z ** 3;
    m4 += z ** 4;
    if (Math.abs(z) >= 2) twoSigma += 1;
    if (Math.abs(z) >= 3) threeSigma += 1;
  }
  const skewness = m3 / n;
  const excessKurtosis = m4 / n - 3;
  const jarqueBera = (n / 6) * (skewness ** 2 + excessKurtosis ** 2 / 4);
  const normalThreeSigmaProb = 2 * (1 - normalCdf(3));
  const studentTThreeSigmaProb = studentTTailProb(3, degreesOfFreedom);
  const normalFourSigmaProb = 2 * (1 - normalCdf(4));
  const studentTFourSigmaProb = studentTTailProb(4, degreesOfFreedom);
  const densityCurve: FatTailsDensityPoint[] = [];
  for (let i = -40; i <= 40; i += 2) {
    const z = i / 10;
    densityCurve.push({
      normalPdf: normalPdf(z),
      studentTPdf: unitStudentTPdf(z, degreesOfFreedom),
      z,
    });
  }
  return {
    densityCurve,
    empiricalThreeSigmaCount: threeSigma,
    empiricalTwoSigmaCount: twoSigma,
    excessKurtosis,
    jarqueBera,
    mean: m,
    normalFourSigmaProb,
    normalThreeSigmaProb,
    skewness,
    stdev: s,
    studentTFourSigmaProb,
    studentTThreeSigmaProb,
    tailRiskMultiplier3Sigma: studentTThreeSigmaProb / normalThreeSigmaProb,
    zScores,
  };
};
