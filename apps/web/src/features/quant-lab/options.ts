// What: option-theory calculators for the Quant lab: Black-Scholes-Merton prices and greeks, a put-call parity check and gamma-scalping breakeven math.
// Used by: apps/web/src/components/portal/quant-lab-workspace.tsx.
// See: docs/vertex-rebuild/londonstrategicedge-tools.md (LSE tools "Options course: put-call parity, moneyness and time value", "Gamma Scalping").
// Theory only: no chain, broker or order data is read, and nothing here places or prices a live order.
import { optionLambda } from "@darkfactory/api";

import { normalCdf, normalPdf } from "./stats.ts";
export type OptionInput = Readonly<{
  spot: number;
  strike: number;
  /** Years to expiry. */
  years: number;
  /** Annual rates as fractions. */
  rate: number;
  dividendYield: number;
  volatility: number;
}>;

export type OptionSide = Readonly<{
  price: number;
  delta: number;
  /** Lambda (elasticity/omega): % option move per 1% spot move; null when price <= 0. */
  lambda: number | null;
  /** Theta per calendar day. */
  theta: number;
  /** Rho per 1 percentage point of rate. */
  rho: number;
  intrinsic: number;
  timeValue: number;
}>;

export type OptionReport = Readonly<{
  call: OptionSide;
  put: OptionSide;
  gamma: number;
  /** Vega per 1 volatility point. */
  vega: number;
  d1: number;
  d2: number;
}>;

const check = (input: OptionInput): void => {
  const { spot, strike, volatility, years } = input;
  if (!(spot > 0 && strike > 0))
    throw new RangeError("spot and strike must be > 0");
  if (!(years > 0)) throw new RangeError("time to expiry must be > 0");
  if (!(volatility > 0)) throw new RangeError("volatility must be > 0");
};

export const blackScholes = (input: OptionInput): OptionReport => {
  check(input);
  const {
    dividendYield: q,
    rate: r,
    spot: s,
    strike: k,
    volatility: v,
    years: t,
  } = input;
  const root = v * Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r - q + (v * v) / 2) * t) / root;
  const d2 = d1 - root;
  const carry = Math.exp(-q * t);
  const discount = Math.exp(-r * t);
  const callPrice = s * carry * normalCdf(d1) - k * discount * normalCdf(d2);
  const putPrice = k * discount * normalCdf(-d2) - s * carry * normalCdf(-d1);
  const decay = (-s * carry * normalPdf(d1) * v) / (2 * Math.sqrt(t));
  const callTheta =
    decay - r * k * discount * normalCdf(d2) + q * s * carry * normalCdf(d1);
  const putTheta =
    decay + r * k * discount * normalCdf(-d2) - q * s * carry * normalCdf(-d1);
  const callIntrinsic = Math.max(0, s - k);
  const putIntrinsic = Math.max(0, k - s);
  const callDelta = carry * normalCdf(d1);
  const putDelta = -carry * normalCdf(-d1);
  return {
    call: {
      delta: callDelta,
      intrinsic: callIntrinsic,
      lambda: optionLambda(callDelta, s, callPrice),
      price: callPrice,
      rho: (k * t * discount * normalCdf(d2)) / 100,
      theta: callTheta / 365,
      timeValue: callPrice - callIntrinsic,
    },
    d1,
    d2,
    gamma: (carry * normalPdf(d1)) / (s * root),
    put: {
      delta: putDelta,
      intrinsic: putIntrinsic,
      lambda: optionLambda(putDelta, s, putPrice),
      price: putPrice,
      rho: (-k * t * discount * normalCdf(-d2)) / 100,
      theta: putTheta / 365,
      timeValue: putPrice - putIntrinsic,
    },
    vega: (s * carry * normalPdf(d1) * Math.sqrt(t)) / 100,
  };
};

export type ParityReport = Readonly<{
  /** C - P observed. */
  observed: number;
  /** S e^{-qT} - K e^{-rT}, what C - P should be. */
  theoretical: number;
  /** observed - theoretical; positive means calls are rich against puts. */
  gap: number;
  /** The textbook trade that would capture the gap before costs (conversion sells the rich call). */
  textbookTrade: "conversion" | "reversal" | "none";
}>;

/** Put-call parity for European options; gaps inside `tolerance` count as none. */
export const putCallParity = (
  input: Readonly<{
    callPrice: number;
    putPrice: number;
    spot: number;
    strike: number;
    years: number;
    rate: number;
    dividendYield: number;
    tolerance: number;
  }>
): ParityReport => {
  const {
    callPrice,
    dividendYield,
    putPrice,
    rate,
    spot,
    strike,
    tolerance,
    years,
  } = input;
  const observed = callPrice - putPrice;
  const theoretical =
    spot * Math.exp(-dividendYield * years) - strike * Math.exp(-rate * years);
  const gap = observed - theoretical;
  let textbookTrade: ParityReport["textbookTrade"] = "none";
  if (gap > tolerance) textbookTrade = "conversion";
  else if (gap < -tolerance) textbookTrade = "reversal";
  return { gap, observed, textbookTrade, theoretical };
};

export type GammaScalpReport = Readonly<{
  /** Gamma and theta of one long straddle (call + put). */
  gamma: number;
  thetaPerDay: number;
  /** Daily move in price units at which gamma gains equal theta: sqrt(2 |theta| / gamma). */
  breakevenMove: number;
  /** The same move as a fraction of spot, and as the annualised volatility it implies. */
  breakevenMovePercent: number;
  breakevenVolatility: number;
  /** Expected daily P&L of a delta-hedged straddle: 0.5 * gamma * S^2 * (realised^2 - implied^2) / 365. */
  expectedDailyPnl: number;
}>;

export const gammaScalping = (
  input: OptionInput & Readonly<{ realisedVolatility: number }>
): GammaScalpReport => {
  const { call, gamma, put } = blackScholes(input);
  const straddleGamma = 2 * gamma;
  const thetaPerDay = call.theta + put.theta;
  const breakevenMove = Math.sqrt((2 * Math.abs(thetaPerDay)) / straddleGamma);
  const breakevenMovePercent = breakevenMove / input.spot;
  return {
    breakevenMove,
    breakevenMovePercent,
    breakevenVolatility: breakevenMovePercent * Math.sqrt(365),
    expectedDailyPnl:
      (0.5 *
        straddleGamma *
        input.spot ** 2 *
        (input.realisedVolatility ** 2 - input.volatility ** 2)) /
      365,
    gamma: straddleGamma,
    thetaPerDay,
  };
};
