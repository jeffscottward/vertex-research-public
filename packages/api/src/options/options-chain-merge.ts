// Pure merge of the options chain sources into one optionsChain.* response: Quant Data
// analytics first, then IBKR live quotes, then Nasdaq open interest, and Yahoo Finance last. Each merged value names the source it came from. The order per
// field is OPTIONS_CHAIN_PRIORITY; nothing else in the code decides which source wins.
// No I/O and no clock reads.

import {
  isPastQuote,
  OPTIONS_CHAIN_MAX_EXPIRIES,
  OPTIONS_CHAIN_MAX_ROWS,
  OPTIONS_CHAIN_SOURCE_LABELS,
  type OptionContract,
  type OptionsChainExpiriesOutput,
  type OptionsChainOutput,
  type OptionsChainPrimarySourceId,
  type OptionsChainRow,
  type OptionsChainSourceId,
} from "../contracts/options-chain.ts";
import type {
  OptionQuote,
  OptionsAnalyticsRow,
  OptionsAnalyticsSnapshot,
  OptionsChainSnapshot,
  OptionsClosingQuote,
  OptionsListedContract,
  OptionsLiveQuote,
  OptionsOpenInterestSnapshot,
  OptionsQuoteSnapshot,
  OptionsStoredQuoteSnapshot,
} from "../server/options-chain-source.ts";
import {
  blackScholes,
  daysToExpiry,
  expiryCloseMs,
  type OptionRight,
  optionLambda,
  optionMarkPrice,
  yearsToExpiry,
} from "./options-chain-greeks.ts";

type ContractSources = OptionContract["sources"];

/**
 * Source order per field (owner decision 2026-11-13: Quant Data first for chains, then IBKR
 * live bid and ask; owner request 2026-12-24: Yahoo only as fallback). For a value the first source that has it wins; the
 * expiry list is the union of the lists, and `expiries` is also the order in which the service
 * tries the nearest expiry of each source.
 */
export const OPTIONS_CHAIN_PRIORITY = {
  // model: Black-Scholes from the chosen IV.
  delta: ["quantdata", "model"],
  expiries: ["quantdata", "ibkr", "yahoo"],
  iv: ["quantdata", "yahoo"],
  // The value on the newest Quant Data print of the contract, then Nasdaq, then Yahoo (positive
  // values only). Quant Data prints and Yahoo Finance can report false 0s for contracts with
  // real OCC open interest (numbers in
  // docs/vertex-rebuild/designs/vertex-chain-oi-yahoo-false-zero/plan.md). Open interest
  // below 1 is read as not reported so the next source fills it or leaves it null ("no OI").
  openInterest: ["quantdata", "nasdaq", "yahoo"],
  // Bid and ask together. Quant Data has no live chain bid and ask: its order-flow prints
  // carry the bid and ask at the time of a past trade, and that is never shown as a quote.
  // closing: IBKR's last quote of the last session, only when the page asked for it and the session is
  // over; a live quote can then still be in the cache of the reads. offHours: IBKR's quote outside the
  // session, in place of a closing one. stored: a past chain snapshot, only when the page asked for it and Yahoo has no quotes.
  quote: ["closing", "offHours", "ibkr", "yahoo", "stored"],
  // The same while the market is closed and the stored quotes are IBKR's of the last session.
  quoteClosed: ["closing", "offHours", "ibkr", "stored", "yahoo"],
  spot: ["quantdata", "ibkr", "yahoo"],
} as const satisfies Readonly<
  {
    [Field in keyof ContractSources]: readonly NonNullable<
      ContractSources[Field]
    >[];
  } & {
    quoteClosed: readonly NonNullable<ContractSources["quote"]>[];
    spot: readonly OptionsChainPrimarySourceId[];
    expiries: readonly OptionsChainPrimarySourceId[];
  }
>;

/** Fixed risk-free rate assumption for the Greeks (continuously compounded, decimal). */
export const OPTIONS_CHAIN_RISK_FREE_RATE = 0.04;
/** Window of the Quant Data order-flow prints behind `flow` and the Quant Data print open interest. */
export const OPTIONS_CHAIN_FLOW_HOURS = 24;

/** One source read: its data, or why there is none (`message` is safe to show). */
export type OptionsSourceRead<Data> =
  | Readonly<{ status: "ok"; data: Data }>
  | Readonly<{ status: "failed" | "off"; message: string }>;

export type OptionsPrimaryChainReads = Readonly<{
  symbol: string;
  quantdata: OptionsSourceRead<OptionsAnalyticsSnapshot>;
  ibkr: OptionsSourceRead<OptionsQuoteSnapshot>;
  yahoo: OptionsSourceRead<OptionsChainSnapshot>;
}>;

export type OptionsChainReads = OptionsPrimaryChainReads &
  Readonly<{
    nasdaq: OptionsSourceRead<OptionsOpenInterestSnapshot>;
    // IBKR's closing quotes of the expiry and their session (YYYY-MM-DD); absent when they were not
    // asked for or did not arrive. With `offHoursAt` they are quotes of that time, not closing quotes.
    // `listed` and `expiries`: what IBKR lists, also without a quote.
    closing?: Readonly<{
      expiries?: readonly string[] | undefined;
      listed?: readonly OptionsListedContract[] | undefined;
      offHoursAt?: string | undefined;
      quotes: readonly OptionsClosingQuote[];
      sessionDate: string;
    }> | null;
    // Past quotes to fill missing bid and ask with; absent when they were not asked for.
    stored?: OptionsStoredQuoteSnapshot | null;
  }>;

const SOURCE_MESSAGE_MAX = 200;
const EMPTY_MESSAGES: Readonly<Record<OptionsChainSourceId, string>> = {
  ibkr: "IBKR answered without a live quote",
  nasdaq: "Nasdaq has no open interest values for this expiry",
  quantdata: "Quant Data answered without a usable value",
  yahoo: "Yahoo Finance has no option rows for this expiry",
};
const NOTE_NAMES: Readonly<
  Record<
    OptionsChainSourceId | "closing" | "model" | "offHours" | "stored",
    string
  >
> = {
  ...OPTIONS_CHAIN_SOURCE_LABELS,
  closing: `${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} closing quotes`,
  ibkr: `${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} live quotes`,
  model: "Black-Scholes",
  offHours: `${OPTIONS_CHAIN_SOURCE_LABELS.ibkr} off-hours quotes`,
  stored: "stored snapshot",
};

const dataOf = <Data>(read: OptionsSourceRead<Data>): Data | null =>
  read.status === "ok" ? read.data : null;

/**
 * The IBKR snapshot when it carries a live value (a quote or the underlying price), else null.
 * An answer without one (frozen or delayed data, no subscription, a stale copy) is not used for
 * anything: the source is reported `empty` and adds no expiry to the list.
 */
export const liveQuotes = (
  read: OptionsSourceRead<OptionsQuoteSnapshot>
): OptionsQuoteSnapshot | null => {
  const data = dataOf(read);
  return data !== null && (data.quotes.length > 0 || data.spot !== null)
    ? data
    : null;
};

/**
 * True when a chain can be served for `expiry`: a source has at least one contract of it
 * (a Quant Data row, an IBKR live quote, a Yahoo call or put). A Yahoo snapshot of the expiry
 * without a call or a put counts only with `allowEmpty` (a requested expiry, or the last resort
 * of the service): without it the service goes on to the next expiry it can try.
 */
export const hasChain = (
  reads: OptionsPrimaryChainReads,
  expiry: string,
  allowEmpty: boolean
): boolean => {
  if (dataOf(reads.quantdata)?.rows.some((row) => row.expiry === expiry))
    return true;
  const ibkr = liveQuotes(reads.ibkr);
  if (ibkr !== null && ibkr.expiry === expiry && ibkr.quotes.length > 0)
    return true;
  const yahoo = dataOf(reads.yahoo);
  return (
    yahoo?.expiry === expiry &&
    (allowEmpty || yahoo.calls.length > 0 || yahoo.puts.length > 0)
  );
};

type Picked<Source extends string, Value> =
  | Readonly<{ source: Source; value: Value }>
  | Readonly<{ source: null; value: null }>;
const NONE = { source: null, value: null } as const;

// The value of the first source in `order` that has one.
const pick = <Source extends string, Value>(
  order: readonly Source[],
  candidates: Readonly<Record<Source, Value | null | undefined>>
): Picked<Source, Value> => {
  for (const source of order) {
    const value = candidates[source];
    if (value !== null && value !== undefined) return { source, value };
  }
  return NONE;
};

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

const percent = (value: number): string => `${(value * 100).toFixed(2)} %`;

const contractKey = (right: OptionRight, strike: number): string =>
  `${right}|${strike}`;

// OCC-style contract symbol: root, YYMMDD, C or P, strike x 1000 padded to 8 digits.
const occContractSymbol = (
  symbol: string,
  expiry: string,
  right: OptionRight,
  strike: number
): string =>
  `${symbol.replace(/[^A-Z0-9]/gu, "")}${expiry.slice(2).replaceAll("-", "")}${
    right === "call" ? "C" : "P"
  }${String(Math.round(strike * 1000)).padStart(8, "0")}`;

// The contracts of one expiry per source, by right and strike.
type ContractIndex = Readonly<{
  closing: ReadonlyMap<string, OptionsClosingQuote>;
  // The quotes of `closing` are off-hours quotes.
  offHours: boolean;
  live: ReadonlyMap<string, OptionsLiveQuote>;
  // The contracts that IBKR has and, without Yahoo's list, those of the stored chain.
  listed: ReadonlyMap<string, OptionsListedContract>;
  analytics: ReadonlyMap<string, OptionsAnalyticsRow>;
  snapshot: ReadonlyMap<string, OptionQuote>;
  nasdaqOpenInterest: ReadonlyMap<string, number>;
  stored: ReadonlyMap<string, OptionsLiveQuote>;
  // The stored quotes go before Yahoo's (OptionsStoredQuoteSnapshot.beforeYahoo).
  storedFirst: boolean;
}>;

const positiveOpenInterest = (
  value: number | null | undefined
): number | null => {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(value) ||
    value < 1 ||
    value > Number.MAX_SAFE_INTEGER
  )
    return null;
  return Math.trunc(value);
};

type PastReads = Pick<OptionsChainReads, "closing" | "stored">;

// The contracts of IBKR and of the stored chain. `stored` null: Yahoo sent its list, which has every
// contract. Else the stored contracts count: a contract stays listed until its expiry.
const listedContracts = (
  live: ReadonlyMap<string, OptionsLiveQuote>,
  closing: OptionsChainReads["closing"],
  stored: ReadonlyMap<string, OptionsLiveQuote> | null
): ReadonlyMap<string, OptionsListedContract> => {
  const listed = new Map<string, OptionsListedContract>([
    ...(stored ?? []),
    ...live,
  ]);
  for (const contract of [
    ...(closing?.quotes ?? []),
    ...(closing?.listed ?? []),
  ])
    listed.set(contractKey(contract.right, contract.strike), contract);
  return listed;
};

const indexContracts = (
  expiry: string | null,
  ibkr: OptionsQuoteSnapshot | null,
  quantData: OptionsAnalyticsSnapshot | null,
  yahoo: OptionsChainSnapshot | null,
  nasdaq: OptionsOpenInterestSnapshot | null,
  { closing = null, stored: storedQuotes = null }: PastReads = {}
): ContractIndex => {
  const live = new Map<string, OptionsLiveQuote>();
  if (ibkr?.expiry === expiry)
    for (const quote of ibkr.quotes)
      live.set(contractKey(quote.right, quote.strike), quote);
  const analytics = new Map<string, OptionsAnalyticsRow>();
  for (const row of quantData?.rows ?? [])
    if (row.expiry === expiry)
      analytics.set(contractKey(row.right, row.strike), row);
  const snapshot = new Map<string, OptionQuote>();
  if (yahoo?.expiry === expiry) {
    for (const quote of yahoo.calls)
      snapshot.set(contractKey("call", quote.strike), quote);
    for (const quote of yahoo.puts)
      snapshot.set(contractKey("put", quote.strike), quote);
  }
  const nasdaqOpenInterest = new Map<string, number>();
  if (nasdaq?.expiry === expiry)
    for (const row of nasdaq.rows) {
      const count = positiveOpenInterest(row.openInterest);
      if (count !== null)
        nasdaqOpenInterest.set(contractKey(row.right, row.strike), count);
    }
  const stored = new Map<string, OptionsLiveQuote>();
  if (storedQuotes?.expiry === expiry)
    for (const quote of storedQuotes.quotes)
      stored.set(contractKey(quote.right, quote.strike), quote);
  return {
    analytics,
    closing: new Map(
      closing?.quotes.map((quote) => [
        contractKey(quote.right, quote.strike),
        quote,
      ])
    ),
    listed: listedContracts(live, closing, snapshot.size > 0 ? null : stored),
    live,
    nasdaqOpenInterest,
    offHours: closing?.offHoursAt !== undefined,
    snapshot,
    stored,
    storedFirst: storedQuotes?.beforeYahoo ?? false,
  };
};

/**
 * Reason Nasdaq open-interest fallback is skipped for `expiry`, or `null` when Nasdaq should
 * be queried because at least one contract of `expiry` lacks a positive Quant Data open interest.
 * `moreContracts`: past quotes, read at the same time, can add contracts to these reads.
 */
export const nasdaqSkipReason = (
  reads: OptionsPrimaryChainReads,
  expiry: string | null,
  moreContracts = false
): string | null => {
  if (expiry === null) return "Not asked: no option contracts for this expiry";
  if (moreContracts) return null;
  const index = indexContracts(
    expiry,
    liveQuotes(reads.ibkr),
    dataOf(reads.quantdata),
    dataOf(reads.yahoo),
    null
  );
  const keys = new Set<string>([
    ...index.listed.keys(),
    ...index.analytics.keys(),
    ...index.snapshot.keys(),
  ]);
  if (keys.size === 0) return "Not asked: no option contracts for this expiry";
  for (const key of keys)
    if (positiveOpenInterest(index.analytics.get(key)?.openInterest) === null)
      return null;
  return "Not asked: Quant Data reported open interest for every contract";
};

type ChainFacts = Readonly<{
  symbol: string;
  expiry: string;
  spot: number | null;
  dividendYield: number;
  years: number;
}>;

const inTheMoney = (right: OptionRight, strike: number, spot: number) =>
  right === "call" ? strike < spot : strike > spot;

// Values only Yahoo has; a contract without a Yahoo row shows none.
const NO_YAHOO_ROW = {
  change: null,
  last: null,
  lastTradeAt: null,
  volume: null,
} as const;
const NO_QUOTE = { ask: null, bid: null } as const;

// A provider delta counts only when its sign fits the right: call 0..1, put -1..0.
const fittingDelta = (
  right: OptionRight,
  delta: number | null | undefined
): number | null => {
  if (delta === null || delta === undefined) return null;
  const [low, high] = right === "call" ? [0, 1] : [-1, 0];
  return delta >= low && delta <= high ? delta : null;
};

// Yahoo's bid and ask; null when it has neither side, or when it has no ask above zero (as it can
// outside market hours) and a stored quote can take its place.
const yahooPair = (
  row: OptionQuote | undefined,
  stored: OptionsLiveQuote | undefined
): OptionQuote | null => {
  if (row === undefined || (row.bid === null && row.ask === null)) return null;
  return stored !== undefined && !(row.ask !== null && row.ask > 0)
    ? null
    : row;
};

const quoteOrder = ({ storedFirst }: ContractIndex): "quote" | "quoteClosed" =>
  storedFirst ? "quoteClosed" : "quote";

const mergeContract = (
  facts: ChainFacts,
  index: ContractIndex,
  right: OptionRight,
  strike: number
): OptionContract | null => {
  const key = contractKey(right, strike);
  const quoteRow = index.live.get(key);
  const analyticsRow = index.analytics.get(key);
  const yahooRow = index.snapshot.get(key);
  const storedRow = index.stored.get(key);
  const closingRow = index.closing.get(key);
  // Every contract that a source lists is one, also without a quote or an IV.
  if (
    !index.listed.has(key) &&
    analyticsRow === undefined &&
    yahooRow === undefined
  )
    return null;
  const quote = pick(OPTIONS_CHAIN_PRIORITY[quoteOrder(index)], {
    closing: index.offHours ? null : closingRow,
    ibkr: quoteRow,
    offHours: index.offHours ? closingRow : null,
    stored: storedRow,
    yahoo: yahooPair(yahooRow, storedRow),
  });
  const iv = pick(OPTIONS_CHAIN_PRIORITY.iv, {
    quantdata: analyticsRow?.iv,
    yahoo: yahooRow?.iv,
  });
  const openInterest = pick(OPTIONS_CHAIN_PRIORITY.openInterest, {
    nasdaq: index.nasdaqOpenInterest.get(key),
    quantdata: positiveOpenInterest(analyticsRow?.openInterest),
    yahoo: positiveOpenInterest(yahooRow?.openInterest),
  });
  const model =
    facts.spot === null || iv.value === null
      ? null
      : blackScholes({
          dividendYield: facts.dividendYield,
          rate: OPTIONS_CHAIN_RISK_FREE_RATE,
          right,
          spot: facts.spot,
          strike,
          volatility: iv.value,
          years: facts.years,
        });
  // Without the model there are no Greeks to put a provider delta into.
  const delta =
    model === null
      ? NONE
      : pick(OPTIONS_CHAIN_PRIORITY.delta, {
          model: model.delta,
          quantdata: fittingDelta(right, analyticsRow?.delta),
        });
  const { ask, bid } = quote.value ?? NO_QUOTE;
  const { change, last, lastTradeAt, volume } = yahooRow ?? NO_YAHOO_ROW;
  // Lambda divides today's delta and spot by the option price: a past price does not fit them.
  const priced = isPastQuote(quote.source) ? NO_QUOTE : { ask, bid };
  const mark = optionMarkPrice(priced.bid, priced.ask, last);
  return {
    ask,
    bid,
    change,
    contractSymbol:
      yahooRow?.contractSymbol ??
      occContractSymbol(facts.symbol, facts.expiry, right, strike),
    flow: analyticsRow?.flow ?? null,
    greeks:
      model === null || delta.value === null
        ? null
        : {
            ...model.higherOrder,
            delta: delta.value,
            gamma: model.gamma,
            lambda: optionLambda(delta.value, facts.spot, mark),
            rho: model.rho,
            theta: model.theta,
            vega: model.vega,
          },
    // From the spot shown in the response; Yahoo's flag only without a spot.
    inTheMoney:
      facts.spot === null
        ? (yahooRow?.inTheMoney ?? false)
        : inTheMoney(right, strike, facts.spot),
    iv: iv.value,
    last,
    lastTradeAt,
    openInterest: openInterest.value,
    sources: {
      delta: delta.source,
      iv: iv.source,
      openInterest: openInterest.source,
      quote: quote.source,
    },
    volume,
  };
};

const sourceStatus = <Source extends OptionsChainSourceId>(
  source: Source,
  read: OptionsSourceRead<unknown>,
  used: ReadonlySet<unknown>,
  warning: string | null | undefined
) => {
  if (read.status !== "ok")
    return {
      message: read.message.slice(0, SOURCE_MESSAGE_MAX),
      source,
      status: read.status,
    };
  const shown = warning?.slice(0, SOURCE_MESSAGE_MAX) ?? null;
  return used.has(source)
    ? { message: shown, source, status: "used" as const }
    : {
        message: shown ?? EMPTY_MESSAGES[source],
        source,
        status: "empty" as const,
      };
};

// The age of the values of each source, one sentence each; together they are one note.
// Quant Data: the term-structure answer is cached for 5 minutes, shared with /charts, and
// this API caches the merged read for 60 s.
const QUANT_DATA_AGE_NOTE =
  "Quant Data IV, delta and spot can be up to about 6 minutes old (5 min shared cache plus 60 s here).";
// The service caches an answer for 30 s and this API caches the merged read for 60 s.
const IBKR_AGE_NOTE =
  "IBKR live quotes and spot can be about 90 seconds old (30 s service cache plus 60 s here).";
const YAHOO_DELAY_NOTE =
  "Yahoo Finance values can be delayed by 15 minutes or more; its bid and ask can show 0 outside market hours.";
const FLOW_FIRST_PAGE_NOTE =
  "Only the first provider page of prints was read: flow totals can be too low and contracts can be missing.";
// Open-interest zero and Quant Data print rules, said to the reader. Shares the IV and
// open interest note so total notes stay <= 10 and every note stays <= 300 characters
// (note: the age note above is already 297/300 chars; never append Nasdaq text to `age`).
const ZERO_OPEN_INTEREST_NOTE = "Open interest of 0 is read as not reported.";
const PRINT_OPEN_INTEREST_NOTE =
  "Quant Data OI is the value on the contract's newest print.";

type NoteFacts = Readonly<{
  contracts: readonly OptionContract[];
  spotSource: OptionsChainPrimarySourceId | null;
  expiriesSources: readonly OptionsChainPrimarySourceId[];
  // Delayed Yahoo market values are in the response.
  yahooValues: boolean;
  // Quant Data has contracts of this expiry.
  quantDataRows: boolean;
  flowFirstPageOnly: boolean;
  dividendYield: number;
  hasDividendData: boolean;
  years: number;
}>;

const chainNotes = (facts: NoteFacts): string[] => {
  const { contracts } = facts;
  const count = (
    field: keyof ContractSources,
    source: keyof typeof NOTE_NAMES
  ): number =>
    contracts.filter((item) => item.sources[field] === source).length;
  // "IBKR live quotes for 12, Yahoo Finance for 28", in priority order.
  const split = (field: keyof ContractSources): string =>
    OPTIONS_CHAIN_PRIORITY[field]
      .map((source) => [NOTE_NAMES[source], count(field, source)] as const)
      .filter(([, total]) => total > 0)
      .map(([name, total]) => `${name} for ${total}`)
      .join(", ") || "no source";
  const missingIv = contracts.filter((item) => item.iv === null).length;
  const quantDataDelta = count("delta", "quantdata");
  const spotNote =
    facts.spotSource === null
      ? ""
      : `Spot price: ${OPTIONS_CHAIN_SOURCE_LABELS[facts.spotSource]}. `;
  const expiriesNote =
    facts.expiriesSources.length === 0
      ? ""
      : `Expiry list: ${facts.expiriesSources
          .map((source) => OPTIONS_CHAIN_SOURCE_LABELS[source])
          .join(", ")}. `;
  const deltaNote =
    quantDataDelta > 0
      ? ` Delta comes from Quant Data for ${quantDataDelta} contracts.`
      : "";
  const optional = (shown: boolean, note: string): string[] =>
    shown ? [note] : [];
  // One note on the age of the values, a sentence per source with a market value in the
  // response, in priority order.
  const age = [
    ...optional(
      facts.spotSource === "quantdata" ||
        count("iv", "quantdata") > 0 ||
        quantDataDelta > 0,
      QUANT_DATA_AGE_NOTE
    ),
    ...optional(
      facts.spotSource === "ibkr" || count("quote", "ibkr") > 0,
      IBKR_AGE_NOTE
    ),
    ...optional(facts.yahooValues, YAHOO_DELAY_NOTE),
  ].join(" ");
  return [
    `${spotNote}${expiriesNote}Bid and ask: ${split("quote")} (of ${contracts.length} contracts).`,
    ...optional(age !== "", age),
    `IV: ${split("iv")}. Open interest: ${split("openInterest")}.${
      contracts.length > 0 ? ` ${ZERO_OPEN_INTEREST_NOTE}` : ""
    }${facts.quantDataRows ? ` ${PRINT_OPEN_INTEREST_NOTE}` : ""}`,
    ...optional(
      facts.quantDataRows,
      `Quant Data flow and print open interest come from the order-flow prints of the last ${OPTIONS_CHAIN_FLOW_HOURS} hours, so a contract without a print has neither.${
        facts.flowFirstPageOnly ? ` ${FLOW_FIRST_PAGE_NOTE}` : ""
      }`
    ),
    `Greeks are calculated here with Black-Scholes (European exercise) from the chosen IV: risk-free rate ${percent(OPTIONS_CHAIN_RISK_FREE_RATE)} (fixed assumption), dividend yield ${percent(facts.dividendYield)} (${
      facts.hasDividendData ? "trailing" : "no dividend data"
    }), time to the NYSE close on the expiry day.${deltaNote}`,
    "US stock options are American-style. The model does not include early exercise.",
    ...optional(
      missingIv > 0,
      `${missingIv} contracts have no usable IV, so they show no Greeks.`
    ),
    ...optional(
      facts.spotSource === null,
      "No spot price is available, so no Greeks are shown."
    ),
    ...optional(
      facts.years <= 0,
      "This expiry has closed, so no Greeks are shown."
    ),
    "Read-only market data for research. It is not a trading signal.",
  ];
};

// At most OPTIONS_CHAIN_MAX_ROWS strikes, ascending: the ones nearest the spot, or the lowest
// ones without a spot.
const shownStrikes = (
  strikes: readonly number[],
  spot: number | null
): readonly number[] => {
  if (strikes.length <= OPTIONS_CHAIN_MAX_ROWS) return strikes;
  if (spot === null) return strikes.slice(0, OPTIONS_CHAIN_MAX_ROWS);
  return [...strikes]
    .sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot))
    .slice(0, OPTIONS_CHAIN_MAX_ROWS)
    .sort((a, b) => a - b);
};

// The union of `dates`: expiries that have not closed yet (NYSE close), plus the expiry
// being shown, ascending; at most OPTIONS_CHAIN_MAX_EXPIRIES (the nearest ones and the expiry
// being shown).
const shownExpiries = (
  dates: readonly string[],
  expiry: string | null,
  now: Date
): readonly string[] => {
  const open = [...new Set(dates)]
    .filter((date) => date === expiry || expiryCloseMs(date) > now.getTime())
    .sort();
  // A source can show an expiry that no list has.
  const all =
    expiry === null || open.includes(expiry) ? open : [...open, expiry].sort();
  const first = all.slice(0, OPTIONS_CHAIN_MAX_EXPIRIES);
  return expiry === null || first.includes(expiry)
    ? first
    : [...first.slice(0, -1), expiry];
};

type Merged = Readonly<{
  listing: OptionsChainExpiriesOutput;
  rows: OptionsChainRow[];
  dividendYield: number;
  flowFirstPageOnly: boolean;
  notes: string[];
}>;

// The IBKR status when the answer has its quotes or contracts from outside the session, else null.
const closedQuotesMessage = (
  used: ReadonlySet<unknown>,
  closing: OptionsChainReads["closing"]
): string | null => {
  if (used.has("closing"))
    return `Closing quotes of the ${closing?.sessionDate} session, not live`;
  if (used.has("offHours"))
    return "Quotes from outside the regular stock session, not closing quotes";
  return closing?.listed?.length
    ? "Listed contracts only: no closing or off-hours quotes from IBKR"
    : null;
};

const merge = (
  reads: OptionsChainReads,
  expiry: string | null,
  now: Date
): Merged => {
  const ibkr = liveQuotes(reads.ibkr);
  const quantData = dataOf(reads.quantdata);
  const yahoo = dataOf(reads.yahoo);
  const nasdaq = dataOf(reads.nasdaq);
  const trailingYield = yahoo?.dividendYield ?? null;
  const dividendYield = trailingYield ?? 0;

  const spot = pick(OPTIONS_CHAIN_PRIORITY.spot, {
    ibkr: ibkr?.spot,
    quantdata: quantData?.spot,
    yahoo: yahoo?.spot,
  });
  // The expiry list is the union of the lists; a source that gave one of the shown expiries
  // is named, in priority order.
  const listed: Readonly<
    Record<OptionsChainPrimarySourceId, readonly string[]>
  > = {
    ibkr: ibkr?.expiries ?? reads.closing?.expiries ?? [],
    quantdata: quantData?.expiries ?? [],
    yahoo: yahoo?.expiries ?? [],
  };
  const expiries = shownExpiries(
    OPTIONS_CHAIN_PRIORITY.expiries.flatMap((source) => listed[source]),
    expiry,
    now
  );
  const expiriesSources = OPTIONS_CHAIN_PRIORITY.expiries.filter((source) =>
    listed[source].some((date) => expiries.includes(date))
  );
  // The time of the spot quote, from the source of the spot. Quant Data sends none: its
  // client result does not carry the time the (cached) answer was fetched.
  const quoteTimes: Readonly<
    Record<OptionsChainPrimarySourceId, string | null>
  > = {
    ibkr: ibkr?.asOf ?? null,
    quantdata: null,
    yahoo: yahoo?.quoteTime ?? null,
  };

  const index = indexContracts(expiry, ibkr, quantData, yahoo, nasdaq, reads);
  const years = expiry === null ? 0 : yearsToExpiry(expiry, now);
  const strikes = shownStrikes(
    [
      ...new Set(
        [
          ...index.listed.values(),
          ...index.analytics.values(),
          ...index.snapshot.values(),
        ].map((row) => row.strike)
      ),
    ].sort((a, b) => a - b),
    spot.value
  );
  const rows: OptionsChainRow[] =
    expiry === null
      ? []
      : strikes.map((strike) => {
          const facts = {
            dividendYield,
            expiry,
            spot: spot.value,
            symbol: reads.symbol,
            years,
          };
          return {
            call: mergeContract(facts, index, "call", strike),
            put: mergeContract(facts, index, "put", strike),
            strike,
          };
        });
  const contracts = rows
    .flatMap((row) => [row.call, row.put])
    .filter((item) => item !== null);

  // Every source that gave the response a value.
  const used = new Set<string | null>([
    spot.source,
    ...expiriesSources,
    ...contracts.flatMap((item) => Object.values(item.sources)),
  ]);
  if (contracts.some((item) => item.flow !== null)) used.add("quantdata");
  const closedQuotes = closedQuotesMessage(used, reads.closing);
  // Delayed Yahoo market values in the response (the currency alone is not one).
  const yahooValues = index.snapshot.size > 0 || spot.source === "yahoo";
  const currency = yahoo?.currency ?? null;
  if (yahooValues || currency !== null) used.add("yahoo");

  const today = isoDay(now);
  const flowFirstPageOnly = quantData?.flowFirstPageOnly ?? false;
  return {
    dividendYield,
    flowFirstPageOnly,
    listing: {
      currency,
      expiries: expiries.map((date) => ({
        date,
        dte: daysToExpiry(date, today),
      })),
      expiriesSources,
      quoteTime: spot.source === null ? null : quoteTimes[spot.source],
      receivedAt: now.toISOString(),
      sources: [
        sourceStatus("quantdata", reads.quantdata, used, quantData?.warning),
        // The live read is off while the market is closed, but the answer shows quotes of IBKR.
        closedQuotes === null
          ? sourceStatus("ibkr", reads.ibkr, used, dataOf(reads.ibkr)?.warning)
          : {
              message: closedQuotes,
              source: "ibkr",
              status: "used",
            },
        sourceStatus("yahoo", reads.yahoo, used, null),
        sourceStatus("nasdaq", reads.nasdaq, used, null),
      ],
      spot: spot.value,
      spotSource: spot.source,
      symbol: yahoo?.symbol ?? reads.symbol,
    },
    notes: chainNotes({
      contracts,
      dividendYield,
      expiriesSources,
      flowFirstPageOnly,
      hasDividendData: trailingYield !== null,
      quantDataRows: index.analytics.size > 0,
      spotSource: spot.source,
      yahooValues,
      years,
    }),
    rows,
  };
};

/** The quote fields and expiry list; `expiry` (the expiry being shown) stays listed after its close. */
export const mergeOptionsExpiries = (
  reads: OptionsChainReads,
  expiry: string | null,
  now: Date
): OptionsChainExpiriesOutput => merge(reads, expiry, now).listing;

/** The chain response of one expiry: rows by strike, calls and puts side by side, with Greeks. */
export const mergeOptionsChain = (
  reads: OptionsChainReads,
  expiry: string,
  now: Date
): OptionsChainOutput => {
  const merged = merge(reads, expiry, now);
  return {
    ...merged.listing,
    assumptions: {
      dayCount: "act/365",
      dividendYield: merged.dividendYield,
      model: "black-scholes-european",
      riskFreeRate: OPTIONS_CHAIN_RISK_FREE_RATE,
    },
    dte: daysToExpiry(expiry, isoDay(now)),
    expiry,
    flowFirstPageOnly: merged.flowFirstPageOnly,
    notes: merged.notes,
    rows: merged.rows,
  };
};
