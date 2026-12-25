// What the options chain says about IBKR's closing bid and ask (contracts/options-chain.ts,
// OptionsClosingQuotesSchema): the last quotes of the last US session, shown while the market is closed.
// IBKR sends no time with them, so the text says where the date comes from. Pure, no I/O, no clock reads.
// Read-only research display: nothing here places, changes or cancels orders.

import type {
  OptionsChainOutput,
  OptionsClosingQuotes,
} from "../contracts/options-chain.ts";
import type { OptionsClosingSnapshot } from "../server/options-chain-source.ts";

/** One read of the closing quotes: the quotes, "ask again", or why there are none. */
export type ClosingQuotesRead =
  | Readonly<{ status: "ok"; data: OptionsClosingSnapshot }>
  | Readonly<{ status: "busy" }>
  | Readonly<{ status: "failed"; message: string }>;

const CLOSED = "The US regular session is over.";

/** Contracts of the chain that show a quote of this past source. */
export const pastQuoteCount = (
  { rows }: OptionsChainOutput,
  source: "closing" | "stored"
): number =>
  rows
    .flatMap(({ call, put }) => [call, put])
    .filter((contract) => contract?.sources.quote === source).length;

/** Not read yet (null) or busy: the caller can ask (again) with `quoteFallback: "closing"`. */
export const closingQuotesInfo = (
  sessionDate: string,
  read: ClosingQuotesRead | null,
  chain: OptionsChainOutput
): OptionsClosingQuotes => {
  const quoteCount = pastQuoteCount(chain, "closing");
  const pending = read === null || read.status === "busy";
  const text = pending
    ? `IBKR's closing quotes of the ${sessionDate} session are loading.`
    : read.status === "failed"
      ? `IBKR's closing quotes of the ${sessionDate} session are not available: ${read.message}.`
      : quoteCount === 0
        ? read.data.quotes.length === 0
          ? `IBKR sent no closing quotes of the ${sessionDate} session for this expiry.`
          : `IBKR's closing quotes of the ${sessionDate} session are for other strikes than those in this table.`
        : `${quoteCount} contracts show IBKR's closing bid and ask of the ${sessionDate} session. They are not live quotes. IBKR sends no quote time: the date is the last US session.`;
  return { message: `${CLOSED} ${text}`, pending, quoteCount, sessionDate };
};
