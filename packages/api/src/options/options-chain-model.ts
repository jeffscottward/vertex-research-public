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
type ModelsByContract = ReadonlyMap<string, Model>;

/** Model prices by right and strike, one map per quote source. */
export type ChainModelPrices = Readonly<{
  live: ModelsByContract;
  delayed: ModelsByContract;
}>;

const contractKey = (right: "call" | "put", strike: number): string =>
  `${right} ${strike}`;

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
  const { assumptions, expiry, rows, spot } = chain;
  const models = (quotes: readonly GapQuote[]): ModelsByContract =>
    new Map(
      modelGaps(
        {
          dividendYield: assumptions.dividendYield,
          expiry,
          nowMs: now.getTime(),
          quotes,
          rate: assumptions.riskFreeRate,
          spot,
          today: now.toISOString().slice(0, 10),
          years: yearsToExpiry(expiry, now),
        },
        CHAIN_SMILE_FIT
      ).map(({ gap, price, right, strike }) => [
        contractKey(right, strike),
        { gap, price },
      ])
    );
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
  return { delayed: models(delayed), live: models(live) };
};

/** The chain with `model` on each contract that has a model price from its own quote source. */
export const withModelPrices = (
  chain: OptionsChainOutput,
  prices: ChainModelPrices
): OptionsChainOutput => {
  const priced = (
    right: "call" | "put",
    strike: number,
    contract: OptionContract | null
  ): OptionContract | null => {
    if (contract === null) return null;
    const own =
      contract.sources.quote === "ibkr" ? prices.live : prices.delayed;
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
