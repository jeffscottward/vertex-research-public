// What: pure fill cost math for owner option orders: usable quote, spread, slippage and markout.
// Formulas and worked examples: docs/order-costs.md. Measurement only, no order path reads this.
import type {
  ORDER_COST_STRUCTURES,
  OrderCostGroup,
  OrderCostReport,
} from "./contracts/order-costs.ts";
import { latestExecutions } from "./ibkr-executions.ts";

const CONTRACT_SHARES = 100;
/** A leg quote older than this at the send is not used (the age limit of go-live draft quotes). */
const ORDER_QUOTE_MAX_AGE_MS = 120_000;
/** An order whose last fill is later than this after the send rested in the market. */
const RESTED_AFTER_MS = 5 * 60_000;

type Contract = Readonly<{
  expiry: string;
  right: "C" | "P";
  strike: number;
}>;
type Side = "BUY" | "SELL";

export type MeasuredQuote = Readonly<{
  legs: readonly (Contract &
    Readonly<{
      ask: number | null;
      bid: number | null;
      quoteAt: string | null;
      ratio: number;
      side: Side;
    }>)[];
  orderRef: string;
  submittedAt: Date;
  symbol: string;
}>;
export type MeasuredFill = Contract &
  Readonly<{
    execId: string;
    executedAt: Date | null;
    mark1d: number | null;
    mark30m: number | null;
    orderRef: string;
    price: number;
    quantity: number;
    recordedAt: Date;
    side: Side;
    symbol: string;
  }>;

export type OrderCostStructure = (typeof ORDER_COST_STRUCTURES)[number];
type QuoteIssue = "missing" | "stale" | "oneSided" | "crossed";
type Leg = MeasuredQuote["legs"][number];
type UsableLeg = Omit<Leg, "ask" | "bid" | "quoteAt"> &
  Readonly<{ ask: number; bid: number; quoteAt: number }>;

const legIssue = (
  leg: Leg,
  sentAt: number
): Readonly<{ issue: QuoteIssue }> | UsableLeg => {
  const { ask, bid } = leg;
  if (leg.quoteAt === null) return { issue: "missing" };
  const quoteAt = Date.parse(leg.quoteAt);
  const age = sentAt - quoteAt;
  // Written so that an unreadable quote time counts as stale. A quote from after the send is not
  // the quote of the send.
  if (!(age >= 0 && age <= ORDER_QUOTE_MAX_AGE_MS)) return { issue: "stale" };
  if (bid === null || ask === null || bid <= 0 || ask <= 0)
    return { issue: "oneSided" };
  return bid > ask ? { issue: "crossed" } : { ...leg, ask, bid, quoteAt };
};

const ISSUES = ["missing", "stale", "oneSided", "crossed"] as const;

/** The legs of a usable quote, or why it cannot be used: the first of ISSUES that any leg has. */
const usableLegs = (
  quote: MeasuredQuote
): readonly UsableLeg[] | QuoteIssue => {
  const usable: UsableLeg[] = [];
  const issues = new Set<QuoteIssue>();
  for (const leg of quote.legs) {
    const read = legIssue(leg, quote.submittedAt.getTime());
    if ("issue" in read) issues.add(read.issue);
    else usable.push(read);
  }
  return ISSUES.find((issue) => issues.has(issue)) ?? usable;
};

const sign = (side: Side): number => (side === "BUY" ? 1 : -1);

export const orderStructure = (
  legs: MeasuredQuote["legs"]
): OrderCostStructure => {
  const [first, second] = legs;
  if (first === undefined) return "other combo";
  if (second === undefined)
    return first.right === "C" ? "single call" : "single put";
  if (
    legs.length > 2 ||
    first.side === second.side ||
    first.right !== second.right ||
    first.ratio !== 1 ||
    second.ratio !== 1
  )
    return "other combo";
  const sameExpiry = first.expiry === second.expiry;
  const sameStrike = first.strike === second.strike;
  if (sameExpiry && !sameStrike) return "vertical";
  return sameStrike && !sameExpiry ? "calendar" : "other combo";
};

/** Per share and per unit (one contract, or one combo); dollars in `costUsd` only. */
type OrderMeasure = Readonly<{
  costUsd: number;
  effectiveSpread: number;
  fills: number;
  markout1d: number | null;
  markout30m: number | null;
  quoteAgeSeconds: number;
  quotedSpread: number;
  rested: boolean;
  slippage: number;
  structure: OrderCostStructure;
  symbol: string;
  units: number;
}>;

const sum = <T>(rows: readonly T[], value: (row: T) => number): number =>
  rows.reduce((total, row) => total + value(row), 0);

/**
 * The cost of one order from its usable legs and its latest fills. "unevenLegs" when the fills do
 * not have the legs and ratio of the order (a combo that is filled on one leg only).
 */
const measureLegs = (
  quote: MeasuredQuote,
  usable: readonly UsableLeg[],
  fills: readonly MeasuredFill[]
): OrderMeasure | "unevenLegs" => {
  const legs = usable.map((leg) => {
    const own = fills.filter(
      (fill) =>
        fill.expiry === leg.expiry &&
        fill.right === leg.right &&
        fill.side === leg.side &&
        Math.abs(fill.strike - leg.strike) < 1e-6
    );
    return {
      ask: leg.ask,
      bid: leg.bid,
      fills: own.length,
      mid: (leg.bid + leg.ask) / 2,
      quoteAt: leg.quoteAt,
      ratio: leg.ratio,
      sign: sign(leg.side),
      units: sum(own, (fill) => fill.quantity) / leg.ratio,
    };
  });
  const units = legs[0]?.units ?? 0;
  if (
    units <= 0 ||
    legs.some((leg) => Math.abs(leg.units - units) > 1e-9) ||
    sum(legs, (leg) => leg.fills) !== fills.length
  )
    return "unevenLegs";
  // Net cash paid per unit: a debit is positive, a credit is negative.
  const paid =
    sum(fills, (fill) => sign(fill.side) * fill.quantity * fill.price) / units;
  const mid = sum(legs, (leg) => leg.sign * leg.ratio * leg.mid);
  const farSide = sum(
    legs,
    (leg) => leg.sign * leg.ratio * (leg.sign > 0 ? leg.ask : leg.bid)
  );
  const markout = (
    mark: (fill: MeasuredFill) => number | null
  ): number | null => {
    let total = 0;
    for (const fill of fills) {
      const value = mark(fill);
      if (value === null) return null;
      total += sign(fill.side) * fill.quantity * (value - fill.price);
    }
    return total / units;
  };
  const sentAt = quote.submittedAt.getTime();
  return {
    costUsd: (paid - mid) * units * CONTRACT_SHARES,
    effectiveSpread: 2 * (paid - mid),
    fills: fills.length,
    markout1d: markout((fill) => fill.mark1d),
    markout30m: markout((fill) => fill.mark30m),
    quoteAgeSeconds:
      (sentAt - Math.min(...legs.map((leg) => leg.quoteAt))) / 1000,
    quotedSpread: sum(legs, (leg) => leg.ratio * (leg.ask - leg.bid)),
    rested: fills.some(
      (fill) =>
        fill.executedAt !== null &&
        fill.executedAt.getTime() - sentAt > RESTED_AFTER_MS
    ),
    slippage: paid - farSide,
    structure: orderStructure(quote.legs),
    symbol: quote.symbol,
    units,
  };
};

/** The cost of one order from its quote and its latest fills, or why it is not measured. */
export const measureOrder = (
  quote: MeasuredQuote | undefined,
  fills: readonly MeasuredFill[]
): OrderMeasure | QuoteIssue | "unevenLegs" => {
  if (quote === undefined) return "missing";
  const legs = usableLegs(quote);
  return typeof legs === "string" ? legs : measureLegs(quote, legs, fills);
};

const groupBy = <T>(
  rows: readonly T[],
  keyOf: (row: T) => string
): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return groups;
};

const rounded = (value: number, digits: number): number =>
  // `+ 0` turns -0 into 0.
  Math.round(value * 10 ** digits) / 10 ** digits + 0;

const groupOf = (orders: readonly OrderMeasure[]): OrderCostGroup => {
  // Every group has at least one order.
  const [first] = orders as [OrderMeasure, ...OrderMeasure[]];
  const units = sum(orders, (order) => order.units);
  const average = (value: (order: OrderMeasure) => number) =>
    sum(orders, (order) => value(order) * order.units) / units;
  const markout = (value: (order: OrderMeasure) => number | null) => {
    const marked = orders.flatMap((order) => {
      const perUnit = value(order);
      return perUnit === null ? [] : [{ perUnit, units: order.units }];
    });
    if (marked.length === 0) return { average: null, orders: 0, usd: null };
    const total = sum(marked, (order) => order.perUnit * order.units);
    return {
      average: rounded(total / sum(marked, (order) => order.units), 4),
      orders: marked.length,
      usd: rounded(total * CONTRACT_SHARES, 2),
    };
  };
  const effective = average((order) => order.effectiveSpread);
  const quoted = average((order) => order.quotedSpread);
  return {
    costUsd: rounded(
      sum(orders, (order) => order.costUsd),
      2
    ),
    effectiveSpread: rounded(effective, 4),
    fills: sum(orders, (order) => order.fills),
    markout1d: markout((order) => order.markout1d),
    markout30m: markout((order) => order.markout30m),
    orders: orders.length,
    quoteAgeSeconds: rounded(
      sum(orders, (order) => order.quoteAgeSeconds) / orders.length,
      0
    ),
    quotedSpread: rounded(quoted, 4),
    // A locked quote (bid = ask) has no spread to share.
    quotedSpreadPaidPct:
      quoted > 0 ? rounded((effective / quoted) * 100, 1) : null,
    restedOrders: orders.filter((order) => order.rested).length,
    slippage: rounded(
      average((order) => order.slippage),
      4
    ),
    structure: first.structure,
    symbol: first.symbol,
    units,
  };
};

/** Joins fills to the quote of their order and averages per symbol and structure. */
export const buildOrderCostReport = (
  rows: Readonly<{
    fills: readonly MeasuredFill[];
    quotes: readonly MeasuredQuote[];
  }>
): Pick<OrderCostReport, "coverage" | "groups" | "lastFillStoredAt"> => {
  // The newest send of a ref counts: an earlier one was refused before IBKR.
  const quotes = new Map<string, MeasuredQuote>();
  for (const quote of rows.quotes) {
    const known = quotes.get(quote.orderRef);
    if (known === undefined || known.submittedAt < quote.submittedAt)
      quotes.set(quote.orderRef, quote);
  }
  const latest = latestExecutions(rows.fills);
  const fillsByRef = groupBy(latest, (fill) => fill.orderRef);
  const excluded = {
    crossed: 0,
    missing: 0,
    oneSided: 0,
    stale: 0,
    unevenLegs: 0,
  };
  let fillsWithoutUsableQuote = 0;
  const measured: OrderMeasure[] = [];
  for (const [orderRef, fills] of fillsByRef) {
    const measure = measureOrder(quotes.get(orderRef), fills);
    if (typeof measure !== "string") {
      measured.push(measure);
      continue;
    }
    excluded[measure] += 1;
    if (measure !== "unevenLegs") fillsWithoutUsableQuote += fills.length;
  }
  const groups = [
    ...groupBy(
      measured,
      (order) => `${order.symbol}|${order.structure}`
    ).values(),
  ].map(groupOf);
  const lastFillStoredAt = rows.fills.reduce<Date | null>(
    (last, fill) =>
      last === null || fill.recordedAt > last ? fill.recordedAt : last,
    null
  );
  return {
    coverage: {
      excludedOrders: excluded,
      fills: latest.length,
      fillsMeasured: sum(measured, (order) => order.fills),
      fillsWithoutUsableQuote,
      ordersMeasured: measured.length,
      ordersWithFills: fillsByRef.size,
      ordersWithoutFill: [...quotes.keys()].filter(
        (orderRef) => !fillsByRef.has(orderRef)
      ).length,
    },
    groups: groups.sort((left, right) => right.costUsd - left.costUsd),
    lastFillStoredAt: lastFillStoredAt?.toISOString() ?? null,
  };
};
