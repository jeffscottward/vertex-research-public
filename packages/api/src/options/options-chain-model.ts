// Adds the model price and the gap to the contracts of one merged options chain (option-model-gap.ts
// has the method). Pure, no I/O, no clock reads. Research display only.
import type {
  OptionContract,
  OptionsChainOutput,
} from "../contracts/options-chain.ts";
import type { OptionsChainSnapshot } from "../server/options-chain-source.ts";
import { type GapQuote, modelGaps } from "./option-model-gap.ts";
import type { SmileFit } from "./option-smile.ts";
import { yearsToExpiry } from "./options-chain-greeks.ts";

/** The curve of the page: its price lies inside bid and ask most often (see the design document). */
const CHAIN_SMILE_FIT: SmileFit = "local";

type Model = NonNullable<OptionContract["model"]>;
export type ModelsByContract = ReadonlyMap<string, Model>;

/** Model prices by right and strike, one map per quote source. */
export type ChainModelPrices = Readonly<{
  live: ModelsByContract;
  delayed: ModelsByContract;
}>;

const contractKey = (right: "call" | "put", strike: number): string =>
  `${right} ${strike}`;

// The model prices that one set of quotes of the chain's expiry implies, at the time of the quotes.
const modelsOf = (
  { assumptions, expiry }: OptionsChainOutput,
  quotes: readonly GapQuote[],
  spot: number | null,
  time: Date
): ModelsByContract =>
  new Map(
    modelGaps(
      {
        dividendYield: assumptions.dividendYield,
        expiry,
        nowMs: time.getTime(),
        quotes,
        rate: assumptions.riskFreeRate,
        spot,
        today: time.toISOString().slice(0, 10),
        years: yearsToExpiry(expiry, time),
      },
      CHAIN_SMILE_FIT
    ).map(({ gap, price, right, strike }) => [
      contractKey(right, strike),
      { gap, price },
    ])
  );

/** Bid and ask of the past with their time; `spot` null: the forward price comes from put-call parity. */
export type PastQuotes = Readonly<{
  quotes: readonly Omit<GapQuote, "lastTradeAt">[];
  snapshotAt: Date;
  spot: number | null;
}>;

/** Model prices from past quotes alone (stored, closing or off-hours), with their spot and time to expiry. */
export const pastModelPrices = (
  chain: OptionsChainOutput,
  { quotes, snapshotAt, spot }: PastQuotes
): ModelsByContract =>
  modelsOf(
    chain,
    quotes.map((quote) => ({ ...quote, lastTradeAt: null })),
    spot,
    snapshotAt
  );

/**
 * Two sets of model prices: from the live IBKR quotes (the strikes near the money) and from the
 * delayed Yahoo quotes (all strikes). One smile never mixes the two, because their time difference
 * would look like a gap.
 */
export const chainModelPrices = (
  chain: OptionsChainOutput,
  yahoo: OptionsChainSnapshot | null,
  now: Date
): ChainModelPrices => {
  const { expiry, rows, spot } = chain;
  const live = rows.flatMap((row) =>
    (["call", "put"] as const).flatMap((right): GapQuote[] => {
      const contract = row[right];
      return contract?.sources.quote === "ibkr"
        ? [
            {
              ask: contract.ask,
              bid: contract.bid,
              // The last trade comes from Yahoo and says nothing about the age of a live quote.
              lastTradeAt: null,
              right,
              strike: row.strike,
            },
          ]
        : [];
    })
  );
  const delayed =
    yahoo?.expiry === expiry
      ? [
          ...yahoo.calls.map((quote) => ({ ...quote, right: "call" as const })),
          ...yahoo.puts.map((quote) => ({ ...quote, right: "put" as const })),
        ]
      : [];
  return {
    delayed: modelsOf(chain, delayed, spot, now),
    live: modelsOf(chain, live, spot, now),
  };
};

/** The chain with `model` on each contract that has a model price from its own quote source. */
export const withModelPrices = (
  chain: OptionsChainOutput,
  prices: ChainModelPrices,
  past: Readonly<
    Partial<Record<"closing" | "stored", ModelsByContract | null>>
  > = {}
): OptionsChainOutput => {
  const none: ModelsByContract = new Map();
  const bySource = {
    closing: past.closing ?? none,
    ibkr: prices.live,
    // One read has closing or off-hours quotes, never both.
    offHours: past.closing ?? none,
    stored: past.stored ?? none,
    yahoo: prices.delayed,
  } as const;
  const priced = (
    right: "call" | "put",
    strike: number,
    contract: OptionContract | null
  ): OptionContract | null => {
    if (contract === null) return null;
    // A contract without a quote can still have a model price from the delayed set.
    const own = bySource[contract.sources.quote ?? "yahoo"];
    const model = own.get(contractKey(right, strike));
    return model === undefined ? contract : { ...contract, model };
  };
  return {
    ...chain,
    rows: chain.rows.map(({ call, put, strike }) => ({
      call: priced("call", strike, call),
      put: priced("put", strike, put),
      strike,
    })),
  };
};
