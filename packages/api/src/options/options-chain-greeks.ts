// Black-Scholes-Merton prices and Greeks for European options with a continuous dividend
// yield. Pure math, no I/O. Used by optionsChain.* (server) and the web lab fake.
// Units: delta and gamma per $1 of the underlying; theta per calendar day (365); vega per
// 1 volatility point (0.01); rho per 1 rate point (0.01); lambda (% option move per 1%
// underlying move; null when option price is non-positive or missing). Display values, not trading inputs.

import { isNyseEarlyClose, utcDayOfIso } from "../nyse-calendar.ts";

export type OptionRight = "call" | "put";

export type BlackScholesInput = Readonly<{
  right: OptionRight;
  spot: number;
  strike: number;
  // Years to expiry (ACT/365).
  years: number;
  // Annual decimals: 0.25 = 25 % volatility, 0.04 = 4 % rate.
  volatility: number;
  rate: number;
  dividendYield: number;
}>;

export type BlackScholesResult = Readonly<{
  price: number;
  delta: number;
  gamma: number;
  lambda: number | null;
  theta: number;
  vega: number;
  rho: number;
  higherOrder: HigherOrderGreeks;
}>;

const SQRT_2PI = Math.sqrt(2 * Math.PI);
const DAYS_PER_YEAR = 365;

/** Standard normal density. */
export const normalPdf = (x: number): number =>
  Math.exp(-0.5 * x * x) / SQRT_2PI;

// Abramowitz and Stegun 7.1.26 erf, absolute error below 1.5e-7.
const erf = (x: number): number => {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.327_591_1 * a);
  const poly =
    t *
    (0.254_829_592 +
      t *
        (-0.284_496_736 +
          t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
  return sign * (1 - poly * Math.exp(-a * a));
};

/** Standard normal cumulative distribution. */
export const normalCdf = (x: number): number => 0.5 * (1 + erf(x / Math.SQRT2));

const positive = (value: number): boolean =>
  Number.isFinite(value) && value > 0;

/**
 * Option mark price from a contract quote: mid of bid and ask when both are present and
 * their average is positive, else last trade price when positive, else null.
 */
export const optionMarkPrice = (
  bid: number | null,
  ask: number | null,
  last: number | null
): number | null => {
  if (
    bid !== null &&
    ask !== null &&
    Number.isFinite(bid) &&
    Number.isFinite(ask) &&
    bid >= 0 &&
    ask >= 0
  ) {
    const mid = (bid + ask) / 2;
    if (positive(mid)) return mid;
  }
  return last !== null && positive(last) ? last : null;
};

/**
 * Options Lambda (elasticity / omega): `delta * (spot / optionPrice)`, the percentage move
 * in the option price per 1% move in the underlying. Null when any input is missing,
 * non-finite, or when spot or optionPrice is non-positive.
 */
export const optionLambda = (
  delta: number | null,
  spot: number | null,
  optionPrice: number | null
): number | null => {
  if (
    delta === null ||
    !Number.isFinite(delta) ||
    spot === null ||
    !positive(spot) ||
    optionPrice === null ||
    !positive(optionPrice)
  )
    return null;
  const value = (delta * spot) / optionPrice;
  return Number.isFinite(value) ? value : null;
};
// Higher-order and secondary Black-Scholes-Merton Greeks for European options with a
// continuous dividend yield. Pure math, no I/O. Formulas: Haug, "The Complete Guide to
// Option Pricing Formulas" (2nd ed., ch. 2.3) and https://en.wikipedia.org/wiki/Greeks_(finance).
// Units (display scaling, the same style as blackScholes below):
//   epsilon (psi)  price change per +1 dividend-yield point (0.01)
//   vanna          delta change per +1 volatility point (0.01)
//   charm          delta change per calendar day as time passes (365)
//   vomma (volga)  vega change per +1 volatility point
//   veta           vega change per calendar day as time passes
//   vera           rho change per +1 volatility point
//   speed          gamma change per $1 of the underlying
//   zomma          gamma change per +1 volatility point
//   color          gamma change per calendar day as time passes
//   ultima         vomma change per +1 volatility point
//   dualDelta      price change per $1 of strike
//   dualGamma      dualDelta change per $1 of strike
// Display values, not trading inputs.

export type HigherOrderGreeks = Readonly<{
  epsilon: number;
  vanna: number;
  charm: number;
  vomma: number;
  veta: number;
  vera: number;
  speed: number;
  zomma: number;
  color: number;
  ultima: number;
  dualDelta: number;
  dualGamma: number;
}>;

const POINT = 0.01;

/** Null when an input is outside the model's domain (non-positive or non-finite). */
export const blackScholesHigherOrder = (
  input: BlackScholesInput
): HigherOrderGreeks | null => {
  const { right, spot, strike, years, volatility, rate, dividendYield } = input;
  if (
    !(
      [spot, strike, years, volatility].every(positive) &&
      Number.isFinite(rate) &&
      Number.isFinite(dividendYield) &&
      dividendYield >= 0
    )
  )
    return null;
  const sqrtT = Math.sqrt(years);
  const volT = volatility * sqrtT;
  const carryRate = rate - dividendYield;
  const d1 =
    (Math.log(spot / strike) +
      (carryRate + 0.5 * volatility * volatility) * years) /
    volT;
  const d2 = d1 - volT;
  const carry = Math.exp(-dividendYield * years);
  const discount = Math.exp(-rate * years);
  const density = normalPdf(d1);
  // d(d1)/d(years) at fixed spot, strike and volatility.
  const d1PerYear = (2 * carryRate * years - d2 * volT) / (2 * years * volT);
  const gamma = (carry * density) / (spot * volT);
  const vega = spot * carry * density * sqrtT;
  const vomma = (vega * d1 * d2) / volatility;
  const call = right === "call";
  const sign = call ? 1 : -1;
  // N(d1) for a call, N(-d1) for a put; N(d2) / N(-d2) likewise.
  const nd1 = normalCdf(sign * d1);
  const nd2 = normalCdf(sign * d2);
  const greeks: HigherOrderGreeks = {
    charm:
      (sign * dividendYield * carry * nd1 - carry * density * d1PerYear) /
      DAYS_PER_YEAR,
    color:
      (gamma * (dividendYield + d1 * d1PerYear + 1 / (2 * years))) /
      DAYS_PER_YEAR,
    dualDelta: -sign * discount * nd2,
    dualGamma: (discount * normalPdf(d2)) / (strike * volT),
    epsilon: -sign * spot * years * carry * nd1 * POINT,
    speed: (-gamma / spot) * (d1 / volT + 1),
    ultima:
      (-vega / (volatility * volatility)) *
      (d1 * d2 * (1 - d1 * d2) + d1 * d1 + d2 * d2) *
      POINT ** 3,
    vanna: ((-carry * density * d2) / volatility) * POINT,
    vera:
      ((-strike * years * discount * normalPdf(d2) * d1) / volatility) *
      POINT ** 2,
    veta:
      (vega * (dividendYield + d1 * d1PerYear - 1 / (2 * years)) * POINT) /
      DAYS_PER_YEAR,
    vomma: vomma * POINT ** 2,
    zomma: ((gamma * (d1 * d2 - 1)) / volatility) * POINT,
  };
  return Object.values(greeks).every(Number.isFinite) ? greeks : null;
};

/** Null when an input is outside the model's domain (non-positive or non-finite). */
export const blackScholes = (
  input: BlackScholesInput
): BlackScholesResult | null => {
  const { right, spot, strike, years, volatility, rate, dividendYield } = input;
  if (
    !(
      [spot, strike, years, volatility].every(positive) &&
      Number.isFinite(rate) &&
      Number.isFinite(dividendYield) &&
      dividendYield >= 0
    )
  )
    return null;
  const higherOrder = blackScholesHigherOrder(input);
  if (higherOrder === null) return null;
  const sqrtT = Math.sqrt(years);
  const volT = volatility * sqrtT;
  const d1 =
    (Math.log(spot / strike) +
      (rate - dividendYield + 0.5 * volatility * volatility) * years) /
    volT;
  const d2 = d1 - volT;
  const carry = Math.exp(-dividendYield * years);
  const discount = Math.exp(-rate * years);
  const density = normalPdf(d1);
  const gamma = (carry * density) / (spot * volT);
  const vega = (spot * carry * density * sqrtT) / 100;
  const decay = -(spot * carry * density * volatility) / (2 * sqrtT);
  if (right === "call") {
    const nd1 = normalCdf(d1);
    const nd2 = normalCdf(d2);
    const price = spot * carry * nd1 - strike * discount * nd2;
    const delta = carry * nd1;
    return {
      price,
      higherOrder,
      delta,
      gamma,
      lambda: optionLambda(delta, spot, price),
      theta:
        (decay -
          rate * strike * discount * nd2 +
          dividendYield * spot * carry * nd1) /
        DAYS_PER_YEAR,
      vega,
      rho: (strike * years * discount * nd2) / 100,
    };
  }
  const nNegD1 = normalCdf(-d1);
  const nNegD2 = normalCdf(-d2);
  const price = strike * discount * nNegD2 - spot * carry * nNegD1;
  const delta = -carry * nNegD1;
  return {
    price,
    higherOrder,
    delta,
    gamma,
    lambda: optionLambda(delta, spot, price),
    theta:
      (decay +
        rate * strike * discount * nNegD2 -
        dividendYield * spot * carry * nNegD1) /
      DAYS_PER_YEAR,
    vega,
    rho: -(strike * years * discount * nNegD2) / 100,
  };
};

const MS_PER_YEAR = DAYS_PER_YEAR * 86_400_000;
// 13:00 instead of 16:00.
const EARLY_CLOSE_SHIFT_MS = 3 * 60 * 60_000;

// Day of month of the nth Sunday in a UTC month (month is 0-based).
const nthSunday = (year: number, month: number, nth: number): number =>
  1 +
  ((7 - new Date(Date.UTC(year, month, 1)).getUTCDay()) % 7) +
  7 * (nth - 1);

// US daylight saving time (since 2007): second Sunday in March to first Sunday in November.
const usDaylightTime = (expiry: string): boolean => {
  const year = Number(expiry.slice(0, 4));
  const month = Number(expiry.slice(5, 7));
  const day = Number(expiry.slice(8, 10));
  if (month === 3) return day >= nthSunday(year, 2, 2);
  if (month === 11) return day < nthSunday(year, 10, 1);
  return month > 3 && month < 11;
};

/**
 * The NYSE close on an ISO expiry date (YYYY-MM-DD), as epoch milliseconds: 16:00 New York, or
 * 13:00 on an early close. Index options that settle on the opening price expire earlier.
 */
export const expiryCloseMs = (expiry: string): number => {
  // 16:00 New York is 20:00 UTC in daylight time and 21:00 UTC in standard time.
  const closeUtc = usDaylightTime(expiry) ? "20:00" : "21:00";
  const regularClose = Date.parse(`${expiry}T${closeUtc}:00Z`);
  return isNyseEarlyClose(utcDayOfIso(expiry))
    ? regularClose - EARLY_CLOSE_SHIFT_MS
    : regularClose;
};

/** Years (ACT/365) from `now` to the expiry close; zero or less once it has passed. */
export const yearsToExpiry = (expiry: string, now: Date): number =>
  (expiryCloseMs(expiry) - now.getTime()) / MS_PER_YEAR;

/** Whole calendar days from `today` (YYYY-MM-DD) to the expiry date, never negative. */
export const daysToExpiry = (expiry: string, today: string): number =>
  Math.max(
    0,
    Math.round(
      (Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
        86_400_000
    )
  );
