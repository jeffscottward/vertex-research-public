import {
  GOLIVE_QUOTE_MAX_SPREAD_SHARE,
  GOLIVE_QUOTE_SPREAD_FLOOR,
} from "./contracts/golive-drafts.ts";
import type {
  OrderMarketInstrument,
  OrderMarketUnknown,
  OrderPriceBand,
} from "./contracts/order-market.ts";

// Price rules of the order ticket's market checks. Pure functions, used in the browser: does a
// limit fit the price step of the contract, and which limits does the live bid and ask suggest.

// Prices are compared as whole millionths, so 0.15 / 0.05 has no binary float error.
const UNIT = 1_000_000;
const toUnits = (value: number): number => Math.round(value * UNIT);

const bandAt = (
  bands: readonly OrderPriceBand[],
  price: number
): OrderPriceBand | undefined => bands.findLast((band) => band.from <= price);

/** The price step at a price (its size: nets can be negative). Null without a band for it. */
export const priceStepAt = (
  bands: readonly OrderPriceBand[],
  price: number
): number | null => bandAt(bands, Math.abs(price))?.increment ?? null;

const fits = (bands: readonly OrderPriceBand[], price: number): boolean => {
  const step = priceStepAt(bands, price);
  return step !== null && toUnits(price) % toUnits(step) === 0;
};

// The multiple of `step` at or below a price of 0 or more, and whether the price is above it. In
// half units, because a middle can lie between two units.
const stepsBelow = (price: number, step: number) => {
  const half = Math.round(price * UNIT * 2);
  const rest = half % (2 * toUnits(step));
  return { above: rest > 0, value: (half - rest) / (2 * UNIT) };
};

// The nearest price that fits, at or below / at or above a price of 0 or more. Null when there is
// none, for example a step that does not divide the start of its band.
const roundDown = (
  bands: readonly OrderPriceBand[],
  price: number
): number | null => {
  const step = priceStepAt(bands, price);
  if (step === null) return null;
  const { value } = stepsBelow(price, step);
  return fits(bands, value) ? value : null;
};

const roundUp = (
  bands: readonly OrderPriceBand[],
  price: number
): number | null => {
  const step = priceStepAt(bands, price);
  if (step === null) return null;
  const { above, value } = stepsBelow(price, step);
  const up = above ? (toUnits(value) + toUnits(step)) / UNIT : value;
  // Rounding up can pass the start of the next band; that start is then the next valid price.
  const next = bands.find((band) => band.from > price)?.from ?? up;
  const nearest = Math.min(up, next);
  return fits(bands, nearest) ? nearest : null;
};

export type LimitFit =
  | Readonly<{ fits: true }>
  | Readonly<{
      fits: false;
      /** The nearest valid prices around the limit; null when there is none above 0. */
      above: number | null;
      below: number | null;
      step: number;
    }>;

/** Whether a limit above 0 fits the price step of its contract. Null for anything else. */
export const limitFit = (
  bands: readonly OrderPriceBand[],
  limit: number
): LimitFit | null => {
  const step = limit > 0 ? priceStepAt(bands, limit) : null;
  if (step === null) return null;
  const units = limit * UNIT;
  // A limit with more decimals than a unit (2.9999999) fits no step.
  const whole = units >= 1 && Math.abs(toUnits(limit) - units) < 1e-3;
  if (whole && fits(bands, limit)) return { fits: true };
  const below = roundDown(bands, Math.floor(units) / UNIT);
  return {
    above: roundUp(bands, Math.ceil(units) / UNIT),
    below: below === 0 ? null : below,
    fits: false,
    step,
  };
};

export type SuggestionLeg = Readonly<{
  instrument: OrderMarketInstrument;
  ratio: number;
  side: "BUY" | "SELL";
}>;

/** wait: on our side of the market. middle: between bid and ask. now: at the other side. */
export type SuggestedLimit = Readonly<{
  kind: "wait" | "middle" | "now";
  price: number;
}>;

export type LimitSuggestions =
  | Readonly<{
      state: "ready";
      /** The net bid and ask of the order as the ticket writes prices (a combo credit is negative). */
      ask: number;
      bid: number;
      prices: readonly SuggestedLimit[];
      /** The step the prices are rounded to: of the contract, or the coarsest one of the legs. */
      step: number;
      /** A leg has a wide market: nobody trades at its middle, so none is suggested. */
      wide: boolean;
    }>
  | Readonly<{
      state: "unknown";
      reason: OrderMarketUnknown | "mixed-steps";
    }>;

// The wide-market rule of the go-live drafts, in whole units: exactly 50% is not wide.
const isWide = ({ ask, bid }: Readonly<{ ask: number; bid: number }>) =>
  toUnits(ask) - toUnits(bid) >
  Math.max(
    (GOLIVE_QUOTE_MAX_SPREAD_SHARE * (toUnits(ask) + toUnits(bid))) / 2,
    toUnits(GOLIVE_QUOTE_SPREAD_FLOOR)
  );

// Prices are signed as money paid: a debit is positive, a credit negative. A lower net is always
// better for us, so "down" is the patient direction for buys, sells and combos alike.
const roundNet = (
  bands: readonly OrderPriceBand[],
  net: number,
  direction: "down" | "up"
): number | null => {
  const down = (direction === "down") === net >= 0;
  const size = (down ? roundDown : roundUp)(bands, Math.abs(net));
  return size === null || size === 0 ? null : Math.sign(net) * size;
};

type PricedLeg = Readonly<{
  ask: number;
  bands: readonly OrderPriceBand[];
  bid: number;
  ratio: number;
  side: "BUY" | "SELL";
  step: number;
}>;

// The leg with its quote and the step at its ask (the coarser one when a band starts in between),
// or why there is none.
const pricedLeg = ({
  instrument: { bands, bandsReason, quote, quoteReason },
  ratio,
  side,
}: SuggestionLeg): PricedLeg | OrderMarketUnknown => {
  if (quote === null) return quoteReason ?? "missing";
  const step = bands === null ? null : priceStepAt(bands, quote.ask);
  if (bands === null || step === null) return bandsReason ?? "missing";
  return { ...quote, bands, ratio, side, step };
};

const netOf = (
  legs: readonly PricedLeg[],
  price: (leg: PricedLeg) => number
): number => {
  const paid = legs.reduce(
    (sum, leg) =>
      sum + (leg.side === "BUY" ? 1 : -1) * leg.ratio * toUnits(price(leg)),
    0
  );
  return paid / UNIT;
};

const suggestionsFor = (
  bands: readonly OrderPriceBand[],
  nets: Readonly<{ middle: number; now: number; wait: number }>,
  options: Readonly<{ single: boolean; wide: boolean }>
): readonly SuggestedLimit[] => {
  const prices: SuggestedLimit[] = [];
  for (const kind of ["wait", "middle", "now"] as const) {
    if (kind === "middle" && options.wide) continue;
    // A net on the other side of zero would turn a debit into a credit: never suggested.
    if (Math.sign(nets[kind]) !== Math.sign(nets.middle)) continue;
    const rounded = roundNet(bands, nets[kind], kind === "now" ? "up" : "down");
    if (rounded === null) continue;
    // One contract or share is priced without a sign, bought or sold.
    const price = options.single ? Math.abs(rounded) : rounded;
    if (!prices.some((other) => other.price === price))
      prices.push({ kind, price });
  }
  return prices;
};

/**
 * Suggested limits of one order from the live quotes of all its legs. A combo has no price step of
 * its own at IBKR: its net is rounded to the coarsest step of the legs, which every finer step
 * divides, so the price is valid whichever of them the exchange uses.
 */
export const suggestLimits = (
  legs: readonly SuggestionLeg[]
): LimitSuggestions => {
  const priced: PricedLeg[] = [];
  for (const leg of legs) {
    const result = pricedLeg(leg);
    if (typeof result === "string") return { reason: result, state: "unknown" };
    priced.push(result);
  }
  const [first] = priced;
  if (first === undefined) return { reason: "missing", state: "unknown" };
  const step = Math.max(...priced.map((leg) => leg.step));
  if (priced.some((leg) => toUnits(step) % toUnits(leg.step) !== 0))
    return { reason: "mixed-steps", state: "unknown" };
  const single = priced.length === 1;
  const wide = priced.some(isWide);
  const wait = netOf(priced, (leg) => (leg.side === "BUY" ? leg.bid : leg.ask));
  const now = netOf(priced, (leg) => (leg.side === "BUY" ? leg.ask : leg.bid));
  return {
    ask: single ? first.ask : now,
    bid: single ? first.bid : wait,
    prices: suggestionsFor(
      single ? first.bands : [{ from: 0, increment: step }],
      { middle: (wait + now) / 2, now, wait },
      { single, wide }
    ),
    state: "ready",
    step,
    wide,
  };
};
