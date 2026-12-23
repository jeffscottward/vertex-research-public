// Static no-arbitrage check of an IV chain. Pure math, no I/O, no clock reads.
//
// The chain has an IV and a delta per contract but no bid or ask, so each IV is turned into a
// Black-Scholes call price with zero rate and dividend (as in the GEX estimate). Two limits:
//   butterfly  within one expiry the call price is convex in the strike: a contract may not cost
//              more than the straight line between its two neighbours. The lowest strike is
//              compared with strike 0 (worth the spot price) and the highest with a call that is
//              worth nothing, so both ends of the smile are checked too.
//   calendar   at one strike the total variance (IV^2 x time) may not fall from one expiry to
//              the next: a later expiry may not cost less than an earlier one.
// Put-call parity makes the convexity test on call prices the same test for puts, so each right
// is checked on its own with its own IVs.

import type { VolatilitySection } from "../contracts/options-analytics.ts";
import { normalCdf, normalPdf } from "../options/options-chain-greeks.ts";
import {
  type ChainRow,
  daysUntil,
  ivSurface,
  skew,
  termStructure,
} from "./options-analytics-engine.ts";

const DAYS_PER_YEAR = 365;
// A break must be larger than one price tick and larger than this many IV points (decimal IV).
// Smaller breaks come from the provider's rounding, the zero rate or the dividend.
const ARBITRAGE_MIN_IV = 0.01;
const ARBITRAGE_MIN_PRICE = 0.01;
// Deep in-the-money contracts are not checked: their IVs are noise and no view needs them. A
// contract counts as deep past all three: this share of spot, this |delta| (the skew stops at
// 58) and the second in-the-money strike (the term structure takes the strike nearest spot, and
// the next one is needed to judge it).
const NEAR_MONEY_BAND = 0.05;
const NEAR_MONEY_DELTA = 0.6;
// One IV point of smile distance decides which of two contracts of a calendar break is wrong.
const BLAME_MARGIN = 0.01;
// Small enough that doubt never outweighs one more kept quote (up to 1,000 strikes).
const DOUBT_WEIGHT = 0.001;
// The most wrong quotes in a row between two good ones. The short search comes first: few smiles
// have more wrong quotes, and the time grows with the square of this number.
const SHORT_RUN = 6;
const LONG_RUN = 24;

type ArbitrageLimit =
  VolatilitySection["arbitrage"]["flagged"][number]["limit"];

export type ArbitrageFlag = Readonly<{
  // The flagged chain row; its IV is never null.
  row: ChainRow & { readonly iv: number };
  limit: ArbitrageLimit;
  // Dollars per share beyond the limit when the contract was flagged.
  excess: number;
}>;

export type ArbitrageCheck = Readonly<{
  // Contracts with an IV and at least one other contract to compare it with.
  checked: number;
  flags: readonly ArbitrageFlag[];
}>;

interface Quote {
  // Distance (IV points) from the line through the two nearest kept strikes of its expiry;
  // null when the expiry has no two other strikes.
  offSmile: number | null;
  price: number;
  row: ArbitrageFlag["row"];
  vega: number;
}

const hasIv = (row: ChainRow): row is Quote["row"] => row.iv !== null;

const toQuote = (row: Quote["row"], spot: number, today: string): Quote => {
  const sqrtT = Math.sqrt(daysUntil(row.expiry, today) / DAYS_PER_YEAR);
  const volT = row.iv * sqrtT;
  const d1 = Math.log(spot / row.strike) / volT + volT / 2;
  return {
    offSmile: null,
    price: spot * normalCdf(d1) - row.strike * normalCdf(d1 - volT),
    row,
    vega: spot * normalPdf(d1) * sqrtT,
  };
};

// Dollars beyond a limit; 0 inside the tolerance. Vega turns the IV tolerance into dollars.
const beyond = (price: number, vega: number): number =>
  price > Math.max(ARBITRAGE_MIN_PRICE, ARBITRAGE_MIN_IV * vega) ? price : 0;

// How far `mid` costs more than the line between its neighbours. A missing neighbour is
// strike 0 (worth the spot price) below and a worthless call above.
const butterflyBreak =
  (spot: number) =>
  (low: Quote | undefined, mid: Quote, high: Quote | undefined): number => {
    const lowStrike = low?.row.strike ?? 0;
    const lowPrice = low?.price ?? spot;
    const line =
      high === undefined
        ? lowPrice
        : lowPrice +
          ((high.price - lowPrice) * (mid.row.strike - lowStrike)) /
            (high.row.strike - lowStrike);
    return beyond(mid.price - line, mid.vega);
  };

// How far the earlier expiry costs more than the later one at the same strike.
const calendarBreak = (near: Quote, far: Quote): number =>
  beyond(near.price - far.price, Math.max(near.vega, far.vega));

// Dollars a quote is beyond a limit (0 when it holds), seen with the quotes on both sides of it.
type Rule = (
  before: Quote | undefined,
  quote: Quote,
  after: Quote | undefined
) => number;

interface Chain {
  before?: Chain;
  quote: Quote;
  score: number;
}

const holds = (
  rule: Rule,
  before: Quote | undefined,
  quote: Quote,
  after: Quote | undefined
): boolean => rule(before, quote, after) === 0;

const byScore = (chains: readonly Chain[]): Chain[] =>
  [...chains].sort((a, b) => b.score - a.score);

// The best chain that stays valid with `after` as its next quote; `chains` is sorted by score,
// so the search nearly always ends after a few.
const bestChain = (
  chains: readonly Chain[],
  after: Quote | undefined,
  rule: Rule
): Chain | undefined =>
  chains.find((chain) => holds(rule, chain.before?.quote, chain.quote, after));

const isValid = (quotes: readonly Quote[], rule: Rule): boolean =>
  quotes.every((quote, index) =>
    holds(rule, quotes[index - 1], quote, quotes[index + 1])
  );

/**
 * The most quotes that hold the rule together, in order. The rest is what must go: a wrong quote
 * breaks the limit with all its neighbours, so it is cheaper to leave it out than them. `doubt`
 * (0 to 1) decides between sets of the same size: the set with less doubt stays.
 */
const largestValid = (
  quotes: readonly Quote[],
  rule: Rule,
  doubt: (quote: Quote) => number,
  // The most quotes in a row to leave out between two kept ones.
  maxRun = SHORT_RUN
): Quote[] => {
  if (isValid(quotes, rule)) return [...quotes];
  // ending[i] holds, for each quote that can stand before quotes[i], the best chain that ends
  // with the two.
  const ending: Chain[][] = [];
  for (const [index, quote] of quotes.entries()) {
    const own = 1 - Math.min(doubt(quote), 1) * DOUBT_WEIGHT;
    const chains: Chain[] = [{ quote, score: own }];
    for (const previous of ending.slice(Math.max(0, index - maxRun - 1))) {
      const before = bestChain(previous, quote, rule);
      if (before !== undefined)
        chains.push({ before, quote, score: before.score + own });
    }
    ending.push(byScore(chains));
  }
  const kept: Quote[] = [];
  for (
    let chain = bestChain(byScore(ending.flat()), undefined, rule);
    chain !== undefined;
    chain = chain.before
  )
    kept.push(chain.quote);
  // A longer run can only win when this result took out more quotes than its limit.
  const removed = quotes.length - kept.length;
  return removed > maxRun && maxRun < LONG_RUN
    ? largestValid(quotes, rule, doubt, Math.min(removed, LONG_RUN))
    : kept.reverse();
};

// The largest break (dollars) that putting `quote` back between the kept quotes causes.
const excessOf = (
  quote: Quote,
  quotes: readonly Quote[],
  kept: ReadonlySet<Quote>,
  rule: Rule
): number => {
  const list = quotes.filter((item) => item === quote || kept.has(item));
  const at = list.indexOf(quote);
  return Math.max(
    ...[at - 1, at, at + 1].map((index) => {
      const item = list[index];
      return item === undefined
        ? 0
        : rule(list[index - 1], item, list[index + 1]);
    })
  );
};

const groupsOf = <Item>(
  items: readonly Item[],
  key: (item: Item) => string
): Item[][] => {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const list = groups.get(key(item)) ?? [];
    list.push(item);
    groups.set(key(item), list);
  }
  return [...groups.values()];
};

// Sets offSmile.
const measureOffSmile = (quotes: readonly Quote[]): void => {
  for (const [index, quote] of quotes.entries()) {
    const first = index === 0 ? 1 : index - 1;
    const second =
      index === 0 ? 2 : index === quotes.length - 1 ? index - 2 : index + 1;
    const a = quotes[first];
    const b = quotes[second];
    if (a === undefined || b === undefined) continue;
    const slope = (b.row.iv - a.row.iv) / (b.row.strike - a.row.strike);
    const line = a.row.iv + slope * (quote.row.strike - a.row.strike);
    quote.offSmile = Math.abs(line - quote.row.iv);
  }
};

const calendar: Rule = (near, far) =>
  near === undefined ? 0 : calendarBreak(near, far);

// Dollars by which two expiries of one strike break the limit; 0 when they agree.
const conflict = (a: Quote, b: Quote): number =>
  a.row.expiry < b.row.expiry ? calendarBreak(a, b) : calendarBreak(b, a);

// Quotes left out and the kept quotes they conflict with.
type Dispute = Readonly<{ kept: readonly Quote[]; out: readonly Quote[] }>;

const disputesOf = (
  out: readonly Quote[],
  kept: readonly Quote[]
): Dispute[] => {
  let disputes: Dispute[] = [];
  for (const quote of out) {
    const against = kept.filter((other) => conflict(quote, other) > 0);
    const joined = disputes.filter((dispute) =>
      dispute.kept.some((other) => against.includes(other))
    );
    disputes = [
      ...disputes.filter((dispute) => !joined.includes(dispute)),
      {
        kept: [
          ...new Set([
            ...joined.flatMap((dispute) => dispute.kept),
            ...against,
          ]),
        ],
        out: [...joined.flatMap((dispute) => dispute.out), quote],
      },
    ];
  }
  return disputes;
};

// The largest distance from the smile on one side of a dispute; null when one has no smile.
const worstOffSmile = (quotes: readonly Quote[]): number | null =>
  quotes.reduce<number | null>(
    (worst, { offSmile }) =>
      worst === null || offSmile === null ? null : Math.max(worst, offSmile),
    0
  );

// The wrong quotes of one strike, with dollars beyond the limit. Most expiries win. When the
// other side of a dispute is as large and would hold the limit too, the side that leaves the line
// of its own smile is wrong; when the smiles do not tell, neither side can be trusted.
const calendarFlags = (column: readonly Quote[]): Map<Quote, number> => {
  const kept = largestValid(column, calendar, (quote) => quote.offSmile ?? 0);
  const flagged = new Map<Quote, number>();
  const flag = (quotes: readonly Quote[], against: readonly Quote[]): void => {
    for (const quote of quotes)
      flagged.set(
        quote,
        Math.max(...against.map((other) => conflict(quote, other)))
      );
  };
  const out = column.filter((quote) => !kept.includes(quote));
  for (const dispute of disputesOf(out, kept)) {
    flag(dispute.out, dispute.kept);
    const swapped = column.filter(
      (quote) =>
        dispute.out.includes(quote) ||
        (kept.includes(quote) && !dispute.kept.includes(quote))
    );
    const outside = worstOffSmile(dispute.out);
    const inside = worstOffSmile(dispute.kept);
    if (
      dispute.out.length === dispute.kept.length &&
      isValid(swapped, calendar) &&
      (outside === null || inside === null || outside - inside < BLAME_MARGIN)
    )
      flag(dispute.kept, dispute.out);
  }
  return flagged;
};

// The contracts of one expiry and right that are not deep in the money, one per strike.
const nearSmile = (
  rows: readonly Quote["row"][],
  spot: number
): Quote["row"][] => {
  const intoMoney = (row: ChainRow): number =>
    row.right === "call" ? spot - row.strike : row.strike - spot;
  const unique = rows.filter(
    (row, index) => row.strike !== rows[index - 1]?.strike
  );
  const [, second = Number.POSITIVE_INFINITY] = unique
    .map(intoMoney)
    .filter((distance) => distance >= 0)
    .sort((a, b) => a - b);
  return unique.filter(
    (row) =>
      intoMoney(row) <= Math.max(second, spot * NEAR_MONEY_BAND) ||
      (row.delta !== null && Math.abs(row.delta) <= NEAR_MONEY_DELTA)
  );
};

/**
 * Flags the contracts whose IV breaks the butterfly or the calendar limit. `rows` is sorted by
 * expiry and strike, as parseChain returns it. Without a spot price nothing can be checked.
 */
export const checkArbitrage = (
  rows: readonly ChainRow[],
  spot: number | null,
  today: string
): ArbitrageCheck => {
  if (spot === null || spot <= 0) return { checked: 0, flags: [] };
  const flags: ArbitrageFlag[] = [];
  const compared = new Set<Quote>();
  const compare = (quotes: readonly Quote[]): void => {
    if (quotes.length > 1) for (const quote of quotes) compared.add(quote);
  };

  // The expiry day is left out: its time to expiry changes by the minute and the provider does
  // not say which time it used.
  const smiles = groupsOf(
    rows.filter(hasIv).filter((row) => daysUntil(row.expiry, today) >= 1),
    (row) => `${row.expiry} ${row.right}`
  );
  // Butterfly first, so one wrong quote does not also count as a calendar break. In doubt the
  // quote further from the money goes: it is the one with the wider market.
  const butterfly = butterflyBreak(spot);
  const survivors: Quote[] = [];
  for (const group of smiles) {
    const smile = nearSmile(group, spot).map((row) =>
      toQuote(row, spot, today)
    );
    compare(smile);
    const kept = largestValid(smile, butterfly, (quote) =>
      Math.abs(Math.log(quote.row.strike / spot))
    );
    const keptSet = new Set(kept);
    for (const quote of smile)
      if (!keptSet.has(quote))
        flags.push({
          excess: excessOf(quote, smile, keptSet, butterfly),
          limit: "butterfly",
          row: quote.row,
        });
    survivors.push(...kept);
    measureOffSmile(kept);
  }

  for (const column of groupsOf(
    survivors,
    ({ row }) => `${row.right} ${row.strike}`
  )) {
    compare(column);
    for (const [quote, excess] of calendarFlags(column))
      flags.push({ excess, limit: "calendar", row: quote.row });
  }
  return { checked: compared.size, flags };
};

const MAX_LISTED_FLAGS = 50;

type IvViews = Pick<VolatilitySection, "skew" | "surface" | "termStructure">;
type Arbitrage = VolatilitySection["arbitrage"];

// The ATM IVs without the flagged contracts. termStructure takes the nearest strike however far
// it is; one that stands in for a flagged contract must be near the money or as near as any.
const screenedTerm = (
  raw: IvViews["termStructure"],
  rows: readonly ChainRow[],
  clean: readonly ChainRow[],
  spot: number,
  today: string
): Pick<IvViews, "termStructure"> & Pick<Arbitrage, "hiddenTerm"> => {
  const unflagged = new Map(
    termStructure(clean, spot, today).map((point) => [
      point.expiry,
      point.atmIv,
    ])
  );
  const fromSpot = (row: ChainRow): number => Math.abs(row.strike - spot);
  const shown: IvViews["termStructure"] = [];
  const hiddenTerm: Arbitrage["hiddenTerm"] = [];
  for (const point of raw) {
    const { atmIv, dte, expiry } = point;
    if (unflagged.get(expiry) === atmIv) {
      shown.push(point);
      continue;
    }
    const own = rows.filter((row) => row.expiry === expiry && hasIv(row));
    const limit = Math.max(
      spot * NEAR_MONEY_BAND,
      Math.min(...own.map(fromSpot))
    );
    const [next] = termStructure(
      clean.filter((row) => row.expiry === expiry && fromSpot(row) <= limit),
      spot,
      today
    );
    if (next === undefined) hiddenTerm.push({ dte, expiry });
    else shown.push(next);
  }
  return { hiddenTerm, termStructure: shown };
};

const screenedSkew = (
  raw: IvViews["skew"],
  clean: readonly ChainRow[],
  flags: readonly ArbitrageFlag[]
): Pick<IvViews, "skew"> & Pick<Arbitrage, "hiddenSkew"> => {
  const points = skew(clean);
  const shown = new Set(
    points.map((point) => `${point.expiry} ${point.target}`)
  );
  const contract = (
    expiry: string,
    right: ChainRow["right"],
    delta: number,
    iv: number
  ): string => `${expiry} ${right} ${delta} ${iv}`;
  // A skew point has no strike: its expiry, side, rounded delta and IV name the contract.
  const flagged = new Set(
    flags.map(({ row }) =>
      contract(
        row.expiry,
        row.right,
        Math.round((row.delta ?? 0) * 100),
        row.iv
      )
    )
  );
  return {
    hiddenSkew: raw
      .filter(
        ({ delta, expiry, iv, target }) =>
          !shown.has(`${expiry} ${target}`) &&
          flagged.has(contract(expiry, target < 0 ? "put" : "call", delta, iv))
      )
      .map(({ expiry, target }) => ({ expiry, target })),
    skew: points,
  };
};

const screenedSurface = (
  raw: IvViews["surface"],
  clean: readonly ChainRow[],
  spot: number,
  today: string
): Pick<IvViews, "surface"> & Pick<Arbitrage, "hiddenSurface"> => {
  const cleanIvs = new Map(
    ivSurface(clean, spot, today).rows.map((row) => [row.expiry, row.ivs])
  );
  const hiddenSurface: Arbitrage["hiddenSurface"] = [];
  const rows = raw.rows.map((row) => ({
    ...row,
    ivs: raw.moneyness.map((moneyness, index) => {
      const iv = cleanIvs.get(row.expiry)?.[index] ?? null;
      if (iv === null && row.ivs[index] !== null)
        hiddenSurface.push({ expiry: row.expiry, moneyness });
      return iv;
    }),
  }));
  return { hiddenSurface, surface: { moneyness: raw.moneyness, rows } };
};

/**
 * The IV views of the snapshot without the flagged contracts. A view then takes the next
 * contract that is close enough; where there is none, the cell is listed as hidden so the page
 * can name the cause.
 */
export const screenedVolatility = (
  rows: readonly ChainRow[],
  spot: number | null,
  today: string
): Omit<VolatilitySection, "message" | "status"> => {
  const { checked, flags } = checkArbitrage(rows, spot, today);
  const raw: IvViews = {
    skew: skew(rows),
    surface: ivSurface(rows, spot, today),
    termStructure: termStructure(rows, spot, today),
  };
  const none = { hiddenSkew: [], hiddenSurface: [], hiddenTerm: [] };
  if (spot === null || flags.length === 0)
    return {
      ...raw,
      arbitrage: { ...none, checked, flagged: [], flaggedCount: 0 },
    };

  // By name, not by row: a second row of a flagged contract must not take its place.
  const contract = ({ expiry, right, strike }: ChainRow): string =>
    `${expiry} ${right} ${strike}`;
  const flagged = new Set(flags.map((flag) => contract(flag.row)));
  const clean = rows.filter((row) => !flagged.has(contract(row)));
  const { hiddenTerm, termStructure: term } = screenedTerm(
    raw.termStructure,
    rows,
    clean,
    spot,
    today
  );
  const { hiddenSkew, skew: points } = screenedSkew(raw.skew, clean, flags);
  const { hiddenSurface, surface } = screenedSurface(
    raw.surface,
    clean,
    spot,
    today
  );
  return {
    arbitrage: {
      checked,
      flagged: [...flags]
        .sort((a, b) => b.excess - a.excess)
        .slice(0, MAX_LISTED_FLAGS)
        .map(({ excess, limit, row }) => ({
          excess,
          expiry: row.expiry,
          iv: row.iv,
          limit,
          right: row.right,
          strike: row.strike,
        })),
      flaggedCount: flags.length,
      hiddenSkew,
      hiddenSurface,
      hiddenTerm,
    },
    skew: points,
    surface,
    termStructure: term,
  };
};
