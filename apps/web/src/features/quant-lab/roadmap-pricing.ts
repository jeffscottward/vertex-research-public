// What: Quant Roadmap Area 7 pricing engines: fixed-rate bond pricing & duration/convexity,
// forward pricing & no-arbitrage carry, and Cox-Ross-Rubinstein (CRR) binomial option tree.
// Used by: apps/web/src/features/quant-lab/calculators.ts and chart-models.ts.
import { blackScholes } from "./options.ts";
import { at } from "./stats.ts";

const MAX_BINOMIAL_STEPS = 80;

export type BondCurvePoint = Readonly<{
  yieldRate: number;
  exactPrice: number;
  durationTangentPrice: number;
}>;

export type BondPricingReport = Readonly<{
  price: number;
  currentYield: number;
  macaulayDuration: number;
  modifiedDuration: number;
  convexity: number;
  dv01: number;
  shockedExactPrice: number;
  shockedApproxPrice: number;
  curve: readonly BondCurvePoint[];
}>;

const priceBond = (
  faceValue: number,
  couponRate: number,
  yieldRate: number,
  years: number,
  paymentsPerYear: number
): number => {
  const totalPeriods = Math.round(years * paymentsPerYear);
  const coupon = (faceValue * couponRate) / paymentsPerYear;
  const r = yieldRate / paymentsPerYear;
  let price = 0;
  for (let t = 1; t <= totalPeriods; t += 1) {
    const cf = t === totalPeriods ? coupon + faceValue : coupon;
    price += cf / (1 + r) ** t;
  }
  return price;
};

/** Fixed-rate bond present value, Macaulay/Modified duration, convexity, DV01, and price-yield curve. */
export const bondPricingAnalysis = (
  input: Readonly<{
    faceValue: number;
    couponRate: number;
    yieldRate: number;
    years: number;
    paymentsPerYear: number;
    yieldShockBps: number;
  }>
): BondPricingReport => {
  if (!(input.faceValue > 0)) {
    throw new RangeError("Face value must be positive.");
  }
  if (!(input.couponRate >= 0 && input.couponRate <= 0.5)) {
    throw new RangeError("Coupon rate must be between 0 and 0.50.");
  }
  if (!(input.yieldRate >= -0.045 && input.yieldRate <= 0.5)) {
    throw new RangeError("Yield to maturity must be between -0.045 and 0.50.");
  }
  if (!(input.years >= 1 && input.years <= 50)) {
    throw new RangeError("Maturity must be between 1 and 50 years.");
  }
  if (
    !Number.isInteger(input.paymentsPerYear) ||
    input.paymentsPerYear < 1 ||
    input.paymentsPerYear > 4
  ) {
    throw new RangeError("Payments per year must be an integer from 1 to 4.");
  }
  if (!(input.yieldShockBps >= -500 && input.yieldShockBps <= 500)) {
    throw new RangeError("Yield shock must be between -500 and 500 bps.");
  }

  const m = input.paymentsPerYear;
  const totalPeriods = Math.round(input.years * m);
  const coupon = (input.faceValue * input.couponRate) / m;
  const r = input.yieldRate / m;
  let price = 0;
  let weightedTime = 0;
  let convexitySum = 0;
  for (let t = 1; t <= totalPeriods; t += 1) {
    const cf = t === totalPeriods ? coupon + input.faceValue : coupon;
    const pv = cf / (1 + r) ** t;
    price += pv;
    weightedTime += (t / m) * pv;
    convexitySum += (t * (t + 1) * pv) / ((1 + r) ** 2 * m * m);
  }
  const macaulayDuration = weightedTime / price;
  const modifiedDuration = macaulayDuration / (1 + r);
  const convexity = convexitySum / price;
  const dv01 = (price * modifiedDuration) / 10_000;
  const dy = input.yieldShockBps / 10_000;
  const shockedYield = Math.max(-0.045, input.yieldRate + dy);
  const effectiveDy = shockedYield - input.yieldRate;
  const shockedExactPrice = priceBond(
    input.faceValue,
    input.couponRate,
    shockedYield,
    input.years,
    m
  );
  const shockedApproxPrice =
    price *
    (1 -
      modifiedDuration * effectiveDy +
      0.5 * convexity * effectiveDy * effectiveDy);

  const curveYields = new Set<number>([input.yieldRate]);
  for (let step = -6; step <= 6; step += 1) {
    curveYields.add(Math.max(-0.045, input.yieldRate + step * 0.005));
  }
  const curve: BondCurvePoint[] = [...curveYields]
    .sort((a, b) => a - b)
    .map((y) => {
      const exactPrice = priceBond(
        input.faceValue,
        input.couponRate,
        y,
        input.years,
        m
      );
      const tangent = price * (1 - modifiedDuration * (y - input.yieldRate));
      return {
        durationTangentPrice: Math.max(0, tangent),
        exactPrice,
        yieldRate: y,
      };
    });
  return {
    convexity,
    currentYield: (input.faceValue * input.couponRate) / price,
    curve,
    dv01,
    macaulayDuration,
    modifiedDuration,
    price,
    shockedApproxPrice,
    shockedExactPrice,
  };
};

export type ForwardTermPoint = Readonly<{
  days: number;
  fairForward: number;
}>;

export type ForwardPricingReport = Readonly<{
  fairForward: number;
  basis: number;
  arbitrageGap: number;
  impliedCarryAnnual: number;
  signal: "cash-and-carry" | "reverse-carry" | "inside-tolerance";
  termCurve: readonly ForwardTermPoint[];
}>;

/** Forward no-arbitrage pricing F = S * exp((r - q) * T) and term-structure curve. */
export const forwardPricingAnalysis = (
  input: Readonly<{
    spot: number;
    riskFreeRate: number;
    carryYield: number;
    daysToExpiry: number;
    observedForward: number;
    tolerance: number;
  }>
): ForwardPricingReport => {
  if (!(input.spot > 0 && input.observedForward > 0)) {
    throw new RangeError("Spot and observed forward prices must be positive.");
  }
  if (!(input.daysToExpiry > 0 && input.daysToExpiry <= 3650)) {
    throw new RangeError("Days to expiry must be between 1 and 3650.");
  }
  if (!(input.riskFreeRate >= -0.5 && input.riskFreeRate <= 1)) {
    throw new RangeError("Risk-free rate must be between -0.5 and 1.0.");
  }
  if (!(input.carryYield >= -0.5 && input.carryYield <= 1)) {
    throw new RangeError("Carry yield must be between -0.5 and 1.0.");
  }
  if (!(input.tolerance >= 0)) {
    throw new RangeError("Tolerance must be zero or positive.");
  }
  const years = input.daysToExpiry / 365;
  const fairForward =
    input.spot * Math.exp((input.riskFreeRate - input.carryYield) * years);
  const basis = input.observedForward - input.spot;
  const arbitrageGap = input.observedForward - fairForward;
  const impliedCarryAnnual =
    Math.log(input.observedForward / input.spot) / years;
  const signal =
    Math.abs(arbitrageGap) <= input.tolerance
      ? "inside-tolerance"
      : arbitrageGap > 0
        ? "cash-and-carry"
        : "reverse-carry";

  const horizonSet = new Set([30, 60, 90, 180, 270, 365, input.daysToExpiry]);
  const horizons = [...horizonSet].sort((a, b) => a - b);
  const termCurve = horizons.map((days) => ({
    days,
    fairForward:
      input.spot *
      Math.exp((input.riskFreeRate - input.carryYield) * (days / 365)),
  }));
  return {
    arbitrageGap,
    basis,
    fairForward,
    impliedCarryAnnual,
    signal,
    termCurve,
  };
};

export type BinomialNode = Readonly<{
  step: number;
  upMoves: number;
  spot: number;
  callValue: number;
}>;

export type BinomialConvergencePoint = Readonly<{
  steps: number;
  europeanCall: number;
  bsmCall: number;
}>;

export type BinomialTreeReport = Readonly<{
  upFactor: number;
  downFactor: number;
  riskNeutralProbability: number;
  europeanCall: number;
  europeanPut: number;
  americanCall: number;
  americanPut: number;
  earlyExercisePutPremium: number;
  bsmCall: number;
  bsmPut: number;
  callErrorVsBsm: number;
  latticeDepth: number;
  latticeNodes: readonly BinomialNode[];
  convergence: readonly BinomialConvergencePoint[];
}>;

const crrParams = (
  years: number,
  rate: number,
  dividendYield: number,
  volatility: number,
  steps: number
) => {
  const dt = years / steps;
  const u = Math.exp(volatility * Math.sqrt(dt));
  const d = 1 / u;
  const p = (Math.exp((rate - dividendYield) * dt) - d) / (u - d);
  return { d, disc: Math.exp(-rate * dt), p, u };
};

const priceCrr = (
  spot: number,
  strike: number,
  years: number,
  rate: number,
  dividendYield: number,
  volatility: number,
  steps: number,
  captureDepth = 0
) => {
  const { u, d, p, disc } = crrParams(
    years,
    rate,
    dividendYield,
    volatility,
    steps
  );
  if (!(p > 0 && p < 1)) {
    throw new RangeError(
      "Risk-neutral probability left (0, 1); increase steps or volatility."
    );
  }

  const euroCalls: number[] = [];
  const euroPuts: number[] = [];
  const amerCalls: number[] = [];
  const amerPuts: number[] = [];
  const capturedLevels = new Map<number, readonly number[]>();
  for (let j = 0; j <= steps; j += 1) {
    const s = spot * u ** j * d ** (steps - j);
    const c = Math.max(0, s - strike);
    const put = Math.max(0, strike - s);
    euroCalls.push(c);
    euroPuts.push(put);
    amerCalls.push(c);
    amerPuts.push(put);
  }
  if (steps <= captureDepth) {
    capturedLevels.set(steps, euroCalls.slice(0, steps + 1));
  }
  for (let step = steps - 1; step >= 0; step -= 1) {
    for (let j = 0; j <= step; j += 1) {
      const s = spot * u ** j * d ** (step - j);
      const ec = disc * (p * at(euroCalls, j + 1) + (1 - p) * at(euroCalls, j));
      const ep = disc * (p * at(euroPuts, j + 1) + (1 - p) * at(euroPuts, j));
      const ac = Math.max(
        Math.max(0, s - strike),
        disc * (p * at(amerCalls, j + 1) + (1 - p) * at(amerCalls, j))
      );
      const ap = Math.max(
        Math.max(0, strike - s),
        disc * (p * at(amerPuts, j + 1) + (1 - p) * at(amerPuts, j))
      );
      euroCalls[j] = ec;
      euroPuts[j] = ep;
      amerCalls[j] = ac;
      amerPuts[j] = ap;
    }
    if (step <= captureDepth) {
      capturedLevels.set(step, euroCalls.slice(0, step + 1));
    }
  }
  return {
    americanCall: at(amerCalls, 0),
    americanPut: at(amerPuts, 0),
    capturedLevels,
    downFactor: d,
    europeanCall: at(euroCalls, 0),
    europeanPut: at(euroPuts, 0),
    riskNeutralProbability: p,
    upFactor: u,
  };
};

/** Cox-Ross-Rubinstein binomial option pricing tree with American early exercise and BSM convergence. */
export const binomialOptionTree = (
  input: Readonly<{
    spot: number;
    strike: number;
    daysToExpiry: number;
    rate: number;
    dividendYield: number;
    volatility: number;
    steps: number;
  }>
): BinomialTreeReport => {
  if (!(input.spot > 0 && input.strike > 0)) {
    throw new RangeError("Spot and strike must be positive.");
  }
  if (!(input.daysToExpiry > 0 && input.daysToExpiry <= 3650)) {
    throw new RangeError("Days to expiry must be between 1 and 3650.");
  }
  if (!(input.rate >= -0.5 && input.rate <= 1)) {
    throw new RangeError("Risk-free rate must be between -0.5 and 1.0.");
  }
  if (!(input.dividendYield >= -0.5 && input.dividendYield <= 1)) {
    throw new RangeError("Dividend yield must be between -0.5 and 1.0.");
  }
  if (!(input.volatility > 0 && input.volatility <= 3)) {
    throw new RangeError("Volatility must be between 0 and 3.");
  }
  if (
    !Number.isInteger(input.steps) ||
    input.steps < 1 ||
    input.steps > MAX_BINOMIAL_STEPS
  ) {
    throw new RangeError(
      `Tree steps must be an integer from 1 to ${MAX_BINOMIAL_STEPS}.`
    );
  }
  const years = input.daysToExpiry / 365;
  const latticeDepth = Math.min(4, input.steps);
  const full = priceCrr(
    input.spot,
    input.strike,
    years,
    input.rate,
    input.dividendYield,
    input.volatility,
    input.steps,
    latticeDepth
  );
  const bsm = blackScholes({
    dividendYield: input.dividendYield,
    rate: input.rate,
    spot: input.spot,
    strike: input.strike,
    volatility: input.volatility,
    years,
  });

  // Extract the first min(4, steps) steps directly from the validated full CRR tree so p in (0, 1) holds everywhere.
  const latticeNodes: BinomialNode[] = [];
  for (let step = 0; step <= latticeDepth; step += 1) {
    const rowVals = full.capturedLevels.get(step) as readonly number[];
    for (let j = 0; j <= step; j += 1) {
      latticeNodes.push({
        callValue: at(rowVals, j),
        spot: input.spot * full.upFactor ** j * full.downFactor ** (step - j),
        step,
        upMoves: j,
      });
    }
  }

  const convergenceSteps = [2, 4, 8, 12, 20, 35, 50].filter((s) => {
    if (s >= input.steps) return false;
    const { p } = crrParams(
      years,
      input.rate,
      input.dividendYield,
      input.volatility,
      s
    );
    return p > 0 && p < 1;
  });
  convergenceSteps.push(input.steps);
  const convergence = convergenceSteps.map((s) => ({
    bsmCall: bsm.call.price,
    europeanCall:
      s === input.steps
        ? full.europeanCall
        : priceCrr(
            input.spot,
            input.strike,
            years,
            input.rate,
            input.dividendYield,
            input.volatility,
            s
          ).europeanCall,
    steps: s,
  }));

  return {
    americanCall: full.americanCall,
    americanPut: full.americanPut,
    bsmCall: bsm.call.price,
    bsmPut: bsm.put.price,
    callErrorVsBsm: full.europeanCall - bsm.call.price,
    convergence,
    downFactor: full.downFactor,
    earlyExercisePutPremium: Math.max(0, full.americanPut - full.europeanPut),
    europeanCall: full.europeanCall,
    europeanPut: full.europeanPut,
    latticeDepth,
    latticeNodes,
    riskNeutralProbability: full.riskNeutralProbability,
    upFactor: full.upFactor,
  };
};
