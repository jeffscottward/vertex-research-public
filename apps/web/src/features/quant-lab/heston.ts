// What: Heston (1993) stochastic-volatility call prices and the Black-Scholes implied-volatility surface they imply, for the Quant lab.
// Used by: apps/web/src/features/quant-lab/calculators.ts.
// See: docs/vertex-rebuild/londonstrategicedge-tools.md (LSE tool "Model Visualisation": Heston stochastic volatility and volatility surfaces).
// Theory only: prices are model values from typed parameters; no chain or broker data is read.
import { blackScholes } from "./options.ts";

type Complex = Readonly<{ re: number; im: number }>;

const c = (re: number, im = 0): Complex => ({ im, re });
const add = (a: Complex, b: Complex): Complex => c(a.re + b.re, a.im + b.im);
const sub = (a: Complex, b: Complex): Complex => c(a.re - b.re, a.im - b.im);
const mul = (a: Complex, b: Complex): Complex =>
  c(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a: Complex, b: Complex): Complex => {
  const scale = b.re * b.re + b.im * b.im;
  return c(
    (a.re * b.re + a.im * b.im) / scale,
    (a.im * b.re - a.re * b.im) / scale
  );
};
const exp = (a: Complex): Complex => {
  const size = Math.exp(a.re);
  return c(size * Math.cos(a.im), size * Math.sin(a.im));
};
const log = (a: Complex): Complex =>
  c(Math.log(Math.hypot(a.re, a.im)), Math.atan2(a.im, a.re));
const sqrt = (a: Complex): Complex => {
  const size = Math.sqrt(Math.hypot(a.re, a.im));
  const angle = Math.atan2(a.im, a.re) / 2;
  return c(size * Math.cos(angle), size * Math.sin(angle));
};

export type HestonParameters = Readonly<{
  spot: number;
  rate: number;
  dividendYield: number;
  /** Initial variance v0 (0.04 = 20% volatility). */
  initialVariance: number;
  /** Mean-reversion speed kappa. */
  meanReversion: number;
  /** Long-run variance theta. */
  longRunVariance: number;
  /** Volatility of variance xi (sigma). */
  volOfVol: number;
  /** Correlation rho between price and variance shocks. */
  correlation: number;
}>;

const checkParameters = (p: HestonParameters): void => {
  if (!(p.spot > 0)) throw new RangeError("spot must be > 0");
  if (!(p.initialVariance > 0 && p.longRunVariance > 0)) {
    throw new RangeError("variances must be > 0");
  }
  if (!(p.meanReversion > 0 && p.volOfVol > 0)) {
    throw new RangeError("mean reversion and vol of vol must be > 0");
  }
  if (!(p.correlation > -1 && p.correlation < 1)) {
    throw new RangeError("correlation must be between -1 and 1");
  }
};

/** Characteristic function of ln S_T, in the "little trap" form of Albrecher et al. (2007). */
const characteristic = (
  p: HestonParameters,
  years: number,
  u: Complex
): Complex => {
  const iu = mul(c(0, 1), u);
  const rhoSigmaIu = mul(c(p.correlation * p.volOfVol), iu);
  const kappaMinus = sub(c(p.meanReversion), rhoSigmaIu);
  const d = sqrt(
    add(
      mul(kappaMinus, kappaMinus),
      mul(c(p.volOfVol ** 2), add(iu, mul(u, u)))
    )
  );
  const g = div(sub(kappaMinus, d), add(kappaMinus, d));
  const decay = exp(mul(c(-years), d));
  const oneMinusGDecay = sub(c(1), mul(g, decay));
  const drift = mul(
    iu,
    c(Math.log(p.spot) + (p.rate - p.dividendYield) * years)
  );
  const varianceTerm = mul(
    c((p.meanReversion * p.longRunVariance) / p.volOfVol ** 2),
    sub(
      mul(sub(kappaMinus, d), c(years)),
      mul(c(2), log(div(oneMinusGDecay, sub(c(1), g))))
    )
  );
  const initialTerm = mul(
    c(p.initialVariance / p.volOfVol ** 2),
    div(mul(sub(kappaMinus, d), sub(c(1), decay)), oneMinusGDecay)
  );
  return exp(add(add(drift, varianceTerm), initialTerm));
};

/**
 * Fourier integration grid. The integrand decays like exp(-v T u^2 / 2), so the upper limit grows
 * as the variance or the time to expiry shrinks; the step stays at most 0.1 (for the e^{-iu ln K}
 * oscillation) until the step count cap.
 */
const MIN_UPPER = 200;
const MAX_STEP = 0.1;
const MAX_STEPS = 20_000;

const integrationGrid = (
  p: HestonParameters,
  years: number
): Readonly<{ steps: number; upper: number }> => {
  const variance = Math.min(p.initialVariance, p.longRunVariance);
  const upper = Math.max(MIN_UPPER, 10 / Math.sqrt(variance * years));
  const wanted = 2 * Math.ceil(upper / MAX_STEP / 2);
  return { steps: Math.min(wanted, MAX_STEPS), upper };
};

/** European call price under Heston: S e^{-qT} P1 - K e^{-rT} P2. */
export const hestonCall = (
  p: HestonParameters,
  strike: number,
  years: number
): number => {
  checkParameters(p);
  if (!(strike > 0 && years > 0)) {
    throw new RangeError("strike and time to expiry must be > 0");
  }
  const lnK = Math.log(strike);
  const forward = characteristic(p, years, c(0, -1));
  const { steps, upper } = integrationGrid(p, years);
  const h = upper / steps;
  let p1 = 0;
  let p2 = 0;
  for (let k = 0; k <= steps; k += 1) {
    const u = k === 0 ? 1e-8 : k * h;
    const weight = k === 0 || k === steps ? 1 : k % 2 === 1 ? 4 : 2;
    const shift = exp(c(0, -u * lnK));
    const iu = c(0, u);
    const f2 = div(mul(shift, characteristic(p, years, c(u))), iu);
    const f1 = div(
      mul(shift, characteristic(p, years, c(u, -1))),
      mul(iu, forward)
    );
    p1 += weight * f1.re;
    p2 += weight * f2.re;
  }
  const factor = h / 3 / Math.PI;
  const prob1 = 0.5 + factor * p1;
  const prob2 = 0.5 + factor * p2;
  return (
    p.spot * Math.exp(-p.dividendYield * years) * prob1 -
    strike * Math.exp(-p.rate * years) * prob2
  );
};

/** Black-Scholes implied volatility of a call price by bisection; null when no volatility in (0.1%, 500%) fits. */
export const impliedVolatility = (
  price: number,
  input: Readonly<{
    spot: number;
    strike: number;
    years: number;
    rate: number;
    dividendYield: number;
  }>
): number | null => {
  const callAt = (volatility: number) =>
    blackScholes({ ...input, volatility }).call.price;
  let low = 0.001;
  let high = 5;
  if (!(price > callAt(low) && price < callAt(high))) return null;
  for (let i = 0; i < 100; i += 1) {
    const mid = (low + high) / 2;
    if (callAt(mid) < price) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
};

/** Time values under this fraction of spot get no implied volatility. */
const PRICE_FLOOR = 1e-4;

export type SurfaceRow = Readonly<{
  days: number;
  /** Implied volatility per strike; null where the time value is under 0.01% of spot or no volatility fits. */
  vols: readonly (number | null)[];
}>;

export type HestonSurface = Readonly<{
  strikes: readonly number[];
  rows: readonly SurfaceRow[];
  /** Feller condition 2 kappa theta > xi^2 keeps the variance away from 0. */
  fellerSatisfied: boolean;
}>;

/** Implied-volatility surface of Heston prices over strikes and expiries (days). */
export const hestonSurface = (
  p: HestonParameters,
  strikes: readonly number[],
  days: readonly number[]
): HestonSurface => {
  if (strikes.length === 0 || strikes.length > 15) {
    throw new RangeError("give 1 to 15 strikes");
  }
  if (days.length === 0 || days.length > 6) {
    throw new RangeError("give 1 to 6 expiries");
  }
  return {
    fellerSatisfied: 2 * p.meanReversion * p.longRunVariance > p.volOfVol ** 2,
    rows: days.map((d) => {
      const years = d / 365;
      return {
        days: d,
        vols: strikes.map((strike) => {
          const price = hestonCall(p, strike, years);
          const lowerBound = Math.max(
            0,
            p.spot * Math.exp(-p.dividendYield * years) -
              strike * Math.exp(-p.rate * years)
          );
          // Below 0.01% of spot the Fourier integral's error is the same size as the time value.
          if (price - lowerBound < PRICE_FLOOR * p.spot) return null;
          return impliedVolatility(price, {
            dividendYield: p.dividendYield,
            rate: p.rate,
            spot: p.spot,
            strike,
            years,
          });
        }),
      };
    }),
    strikes,
  };
};
