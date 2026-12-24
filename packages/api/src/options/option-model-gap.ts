// Model price of each listed option from the smile of the OTHER strikes of its expiry, and the gap
// to the market mid. Pure math, no I/O, no clock reads. Research display only: a gap is not a
// trading signal, and nothing here places, changes or cancels orders.
//
// For each strike K the two quotes at K (call and put) are left out first. Everything the model
// price of K uses then comes from the other strikes:
//   1. usable quotes: a bid, no crossed or very wide market, a recent last trade
//   2. the forward price, from put-call parity near the money
//   3. the implied volatility of each out-of-the-money quote, without its early-exercise premium
//   4. quotes that break the butterfly limit are dropped (iv-arbitrage.ts)
//   5. the smile, fitted across the strikes that are left
// The American price at K is Black-Scholes at the smile's volatility plus the early-exercise
// premium of the Cox-Ross-Rubinstein tree (the tree's own step error cancels in that difference).
// So a change of the quotes at K can change the gap at K, never the model price at K.

import { median } from "../intraday-planner/statistics.ts";
import {
  impliedVolatility,
  MIN_VOLATILITY,
  RISK_FREE_RATE,
} from "../portfolio-risk/portfolio-risk-math.ts";
import { checkArbitrage } from "../server/iv-arbitrage.ts";
import { crrParams, priceCrr } from "./binomial-tree.ts";
import { fitSmile, type SmileFit, type SmilePoint } from "./option-smile.ts";
import {
  blackScholes,
  normalPdf,
  type OptionRight,
} from "./options-chain-greeks.ts";

const DAY_MS = 86_400_000;
const TREE_STEPS = 50;
/** Rounds of "remove the early-exercise premium, solve the volatility again". */
const PREMIUM_ROUNDS = 3;
/** Dollars per share; a smaller change of the premium does not need another round. */
const SETTLED_PREMIUM = 0.0005;
/** A quote wider than this share of its mid says too little about the price. */
const MAX_RELATIVE_SPREAD = 0.5;
/** A contract whose last trade is older than this many calendar days counts as stale. */
const STALE_AFTER_DAYS = 7;
/** Strikes nearest the forward that set it. */
const PARITY_STRIKES = 5;
/** The parity forward must be this close to the one from the spot price, else the inputs disagree. */
const MAX_FORWARD_ERROR = 0.1;
/** One volatility quote is never trusted to better than 0.2 volatility points. */
const MIN_VOL_ERROR = 0.002;

export type GapQuote = Readonly<{
  right: OptionRight;
  strike: number;
  bid: number | null;
  ask: number | null;
  // ISO time of the last trade; null when the source does not send one.
  lastTradeAt: string | null;
}>;

export type GapInput = Readonly<{
  quotes: readonly GapQuote[];
  // Spot price: a cross-check of the parity forward, and the fallback without call-put pairs.
  // Null when there is none: then the forward comes from parity alone.
  spot: number | null;
  expiry: string;
  // The day (YYYY-MM-DD) and time of the quotes.
  today: string;
  nowMs: number;
  years: number;
  rate: number;
  dividendYield: number;
}>;

export type UsableQuote = Readonly<{
  right: OptionRight;
  strike: number;
  bid: number;
  ask: number;
  mid: number;
}>;

export type ModelGap = Readonly<{
  right: OptionRight;
  strike: number;
  // Dollars per share.
  price: number;
  // Model price minus market mid; null when the contract has no usable quote of its own.
  gap: number | null;
}>;

/** The quote when its market can be used, else null. */
export const usableQuote = (
  quote: GapQuote,
  nowMs: number
): UsableQuote | null => {
  const { ask, bid, lastTradeAt, right, strike } = quote;
  if (bid === null || ask === null || !(bid > 0) || !(ask > bid)) return null;
  const mid = (bid + ask) / 2;
  if (ask - bid > MAX_RELATIVE_SPREAD * mid) return null;
  if (
    lastTradeAt !== null &&
    !(nowMs - Date.parse(lastTradeAt) <= STALE_AFTER_DAYS * DAY_MS)
  )
    return null;
  return { ask, bid, mid, right, strike };
};

type Market = Readonly<{
  forward: number;
  years: number;
  rate: number;
  dividendYield: number;
}>;

// The spot price that has this forward. It takes the place of a quoted spot that is older or
// newer than the option quotes.
const spotOf = ({ dividendYield, forward, rate, years }: Market): number =>
  forward * Math.exp((dividendYield - rate) * years);

/** Value of the right to exercise early: American minus European price of the same tree. */
const exercisePremium = (
  market: Market,
  right: OptionRight,
  strike: number,
  volatility: number
): number => {
  const { dividendYield, rate, years } = market;
  const { p } = crrParams(years, rate, dividendYield, volatility, TREE_STEPS);
  // The tree cannot carry a volatility this small against the interest rate.
  if (!(p > 0 && p < 1)) return 0;
  const tree = priceCrr(
    spotOf(market),
    strike,
    years,
    rate,
    dividendYield,
    volatility,
    TREE_STEPS
  );
  return right === "call"
    ? tree.americanCall - tree.europeanCall
    : tree.americanPut - tree.europeanPut;
};

const americanPrice = (
  market: Market,
  right: OptionRight,
  strike: number,
  volatility: number
): number | null => {
  const european = blackScholes({
    dividendYield: market.dividendYield,
    rate: market.rate,
    right,
    spot: spotOf(market),
    strike,
    volatility,
    years: market.years,
  });
  return european === null
    ? null
    : // Rounding can leave a worthless option a hair below zero.
      Math.max(
        0,
        european.price + exercisePremium(market, right, strike, volatility)
      );
};

type QuoteVolatility = Readonly<{ volatility: number; premium: number }>;

// Volatility whose American price is the mid of the quote; null when no volatility gives it.
const quoteVolatility = (
  market: Market,
  { mid, right, strike }: UsableQuote
): QuoteVolatility | null => {
  // impliedVolatility has its own fixed rate and no dividend yield. A European price is the
  // discount factor times a function of the forward, so spot and price are restated at that rate.
  const spot = market.forward * Math.exp(-RISK_FREE_RATE * market.years);
  const restated = Math.exp((market.rate - RISK_FREE_RATE) * market.years);
  let premium = 0;
  let volatility = 0;
  for (let round = 0; round < PREMIUM_ROUNDS; round += 1) {
    const solved = impliedVolatility(
      right,
      (mid - premium) * restated,
      spot,
      strike,
      market.years
    );
    if (solved.clamped) return null;
    volatility = solved.volatility;
    const next = exercisePremium(market, right, strike, volatility);
    const settled = Math.abs(next - premium) < SETTLED_PREMIUM;
    premium = next;
    if (settled) break;
  }
  return { premium, volatility };
};

type Pair = Readonly<{ call: UsableQuote; put: UsableQuote }>;

const pairsNearForward = (quotes: readonly UsableQuote[]): readonly Pair[] => {
  const puts = new Map(
    quotes
      .filter(({ right }) => right === "put")
      .map((quote) => [quote.strike, quote])
  );
  const apart = ({ call, put }: Pair): number => Math.abs(call.mid - put.mid);
  return quotes
    .flatMap((call): Pair[] => {
      const put = call.right === "call" ? puts.get(call.strike) : undefined;
      return put === undefined ? [] : [{ call, put }];
    })
    .sort((a, b) => apart(a) - apart(b))
    .slice(0, PARITY_STRIKES);
};

// Forward price from put-call parity; from the spot without a pair; null when the two disagree.
// Parity holds for European prices, so a second pass takes the early-exercise premiums out.
const forwardOf = (pairs: readonly Pair[], input: GapInput): number | null => {
  const { dividendYield, rate, spot, years } = input;
  const fromSpot =
    spot === null ? null : spot * Math.exp((rate - dividendYield) * years);
  const growth = Math.exp(rate * years);
  const parity = (premiumGap: (pair: Pair) => number): number | null =>
    median(
      pairs.map(
        (pair) =>
          pair.call.strike +
          growth * (pair.call.mid - pair.put.mid - premiumGap(pair))
      )
    );
  const rough = parity(() => 0);
  if (rough === null) return fromSpot;
  const market = { dividendYield, forward: rough, rate, years };
  const forward = parity(({ call, put }) => {
    const a = quoteVolatility(market, call);
    const b = quoteVolatility(market, put);
    return a === null || b === null ? 0 : a.premium - b.premium;
  }) as number;
  return fromSpot === null ||
    Math.abs(forward / fromSpot - 1) <= MAX_FORWARD_ERROR
    ? forward
    : null;
};

// The out-of-the-money quote of each strike as a point of the smile, by strike.
const smilePoints = (
  quotes: readonly UsableQuote[],
  market: Market
): readonly SmilePoint[] => {
  const { forward, rate, years } = market;
  return quotes
    .filter(({ right, strike }) => (right === "call") === strike >= forward)
    .flatMap((quote) => {
      const solved = quoteVolatility(market, quote);
      if (solved === null) return [];
      const { right, strike } = quote;
      const { volatility } = solved;
      const deviation = volatility * Math.sqrt(years);
      const d1 = Math.log(forward / strike) / deviation + deviation / 2;
      // Price change per 1.00 of volatility.
      const vega =
        forward * Math.exp(-rate * years) * normalPdf(d1) * Math.sqrt(years);
      // Half of the bid-ask spread, in volatility.
      const halfSpread = (quote.ask - quote.bid) / 2 / vega;
      return [
        {
          error: Math.max(halfSpread, MIN_VOL_ERROR),
          right,
          strike,
          volatility,
          x: Math.log(strike / forward),
        },
      ];
    })
    .sort((a, b) => a.strike - b.strike);
};

// The points without the ones that break the butterfly limit.
const withoutArbitrage = (
  points: readonly SmilePoint[],
  forward: number,
  { expiry, today }: GapInput
): readonly SmilePoint[] => {
  // With the forward in place of the spot, the zero-rate prices of the check are exact.
  const { flags } = checkArbitrage(
    points.map(({ right, strike, volatility }) => ({
      delta: null,
      expiry,
      iv: volatility,
      right,
      strike,
    })),
    forward,
    today
  );
  const broken = new Set(flags.map(({ row }) => row.strike));
  return points.filter(({ strike }) => !broken.has(strike));
};

type MarketSmile = Readonly<{
  // Null without a forward price.
  market: Market | null;
  points: readonly SmilePoint[];
}>;

/** Model price and gap of every contract whose strike lies inside the smile of the others. */
export const modelGaps = (
  input: GapInput,
  fit: SmileFit
): readonly ModelGap[] => {
  const { dividendYield, expiry, nowMs, quotes, rate, today, years } = input;
  // On the expiry day the arbitrage check does not run and minutes decide the volatility.
  if (!(years > 0) || expiry <= today) return [];
  const usable = quotes.flatMap((quote) => usableQuote(quote, nowMs) ?? []);
  const strikes = [...new Set(quotes.map(({ strike }) => strike))].sort(
    (a, b) => a - b
  );
  // Solving the volatilities is the slow part. It depends only on the pairs that set the forward,
  // and most strikes leave the same pairs, so the result is kept per set of pairs. The strike being
  // judged is left out of the points afterwards.
  const marketByPairs = new Map<string, MarketSmile>();
  const marketOf = (pairs: readonly Pair[]): MarketSmile => {
    const key = pairs.map(({ call }) => call.strike).join(" ");
    const known = marketByPairs.get(key);
    if (known !== undefined) return known;
    const forward = forwardOf(pairs, input);
    const market =
      forward === null ? null : { dividendYield, forward, rate, years };
    const result = {
      market,
      points: market === null ? [] : smilePoints(usable, market),
    };
    marketByPairs.set(key, result);
    return result;
  };
  return strikes.flatMap((strike): ModelGap[] => {
    const { market, points: all } = marketOf(
      pairsNearForward(usable.filter((quote) => quote.strike !== strike))
    );
    if (market === null) return [];
    const { forward } = market;
    const points = withoutArbitrage(
      all.filter((point) => point.strike !== strike),
      forward,
      input
    );
    const volatility = fitSmile(fit, points, Math.log(strike / forward));
    if (volatility === null || !(volatility >= MIN_VOLATILITY)) return [];
    return quotes
      .filter((quote) => quote.strike === strike)
      .flatMap(({ right }): ModelGap[] => {
        const price = americanPrice(market, right, strike, volatility);
        if (price === null) return [];
        const own = usable.find(
          (quote) => quote.right === right && quote.strike === strike
        );
        return [
          {
            gap: own === undefined ? null : price - own.mid,
            price,
            right,
            strike,
          },
        ];
      });
  });
};
