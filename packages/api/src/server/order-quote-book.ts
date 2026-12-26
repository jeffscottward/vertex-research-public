// What: the last live IBKR bid and ask that this server process read for each option contract.
// Why: the order capture (order-quote-capture.ts) may use only a quote the server already had. A
// quote request at the send would share the IBKR client lock with the order and delay it.
// In memory only: empty after a restart. The web app on QuantVPS is one process.

export type OrderQuoteContract = Readonly<{
  /** YYYYMMDD or YYYY-MM-DD. */
  expiry: string;
  right: "C" | "P" | "call" | "put";
  strike: number;
  symbol: string;
}>;

/**
 * ibkr-chain: vertex-history /option-chain and /order-market. ibkr-bridge: the order bridge POST
 * /quotes.
 */
export type OrderQuoteSource = "ibkr-chain" | "ibkr-bridge";

export type SeenQuote = Readonly<{
  ask: number | null;
  /** Null: the reader does not report sizes. */
  askSize?: number | null;
  bid: number | null;
  bidSize?: number | null;
  quoteAt: Date;
  source: OrderQuoteSource;
}>;

const MAX_CONTRACTS = 5000;
const book = new Map<string, SeenQuote>();

const keyOf = (contract: OrderQuoteContract): string =>
  [
    // IBKR writes a class share as "BRK B", the order screen as "BRK.B".
    contract.symbol.trim().toUpperCase().replace(" ", "."),
    contract.expiry.replaceAll("-", ""),
    contract.right.slice(0, 1).toUpperCase(),
    contract.strike,
  ].join("|");

const remember = (quote: OrderQuoteContract & SeenQuote): void => {
  const time = quote.quoteAt.getTime();
  if (Number.isNaN(time)) return;
  const key = keyOf(quote);
  const known = book.get(key);
  if (known !== undefined && known.quoteAt.getTime() > time) return;
  // Inserted again, so the contract that was read longest ago is the first one to go.
  book.delete(key);
  book.set(key, {
    ask: quote.ask,
    askSize: quote.askSize ?? null,
    bid: quote.bid,
    bidSize: quote.bidSize ?? null,
    quoteAt: quote.quoteAt,
    source: quote.source,
  });
};

/**
 * Keeps the newest quote of each contract. Only quotes that IBKR marked live belong here. Never
 * throws: a quote reader must not fail because of the fill cost measurement.
 */
export const rememberOrderQuotes = (
  quotes: readonly (OrderQuoteContract & SeenQuote)[]
): void => {
  try {
    for (const quote of quotes) remember(quote);
  } catch {
    // The rest of this read is not used for an order.
  }
  for (const key of book.keys()) {
    if (book.size <= MAX_CONTRACTS) break;
    book.delete(key);
  }
};

/** The last quote seen for a contract; null when there is none from `at` or before. */
export const lastOrderQuote = (
  contract: OrderQuoteContract,
  at: Date
): SeenQuote | null => {
  const quote = book.get(keyOf(contract));
  return quote === undefined || quote.quoteAt > at ? null : quote;
};

export const clearOrderQuotesForTesting = (): void => {
  book.clear();
};
