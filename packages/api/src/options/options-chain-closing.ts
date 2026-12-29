// What the options chain says about IBKR's closing bid and ask (contracts/options-chain.ts,
// OptionsClosingQuotesSchema): the last quotes of the last US session, shown while the market is closed.
// IBKR sends no time with them, so the text says where the date comes from. While IBKR has no closing quotes
// to send (before the open, and minutes after the close) it sends its quotes of that moment: the text then
// gives the time of the read and says that they are not closing quotes. Pure, no I/O, no clock reads.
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

const newYorkTime = new Intl.DateTimeFormat("sv-SE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/New_York",
});
/** "2026-12-29 09:00 New York time". */
export const at = (date: Date): string =>
  `${newYorkTime.format(date)} New York time`;

const CLOSED = "The US regular session is over.";

/** Contracts of the chain that show a quote of this past source. */
export const pastQuoteCount = (
  { rows }: OptionsChainOutput,
  source: "closing" | "offHours" | "stored"
): number =>
  rows
    .flatMap(({ call, put }) => [call, put])
    .filter((contract) => contract?.sources.quote === source).length;

const okText = (
  sessionDate: string,
  { offHoursAt, quotes }: OptionsClosingSnapshot,
  quoteCount: number
): string => {
  const name =
    offHoursAt === undefined
      ? `IBKR's closing quotes of the ${sessionDate} session`
      : "IBKR's quotes from outside the regular stock session";
  if (quoteCount === 0)
    return quotes.length === 0
      ? `IBKR sent no closing quotes of the ${sessionDate} session for this expiry.`
      : `${name} are for other strikes than those in this table.`;
  return offHoursAt === undefined
    ? `${quoteCount} contracts show IBKR's closing bid and ask of the ${sessionDate} session. They are not live quotes. IBKR sends no quote time: the date is the last US session.`
    : `IBKR sends no closing quotes now: it has none before the open and in the first minutes after the close. ${quoteCount} contracts show the bid and ask that IBKR gave at ${at(new Date(offHoursAt))}, outside the regular stock session. They are not closing quotes.`;
};

/** Not read yet (null) or busy: the caller can ask (again) with `quoteFallback: "closing"`. */
export const closingQuotesInfo = (
  sessionDate: string,
  read: ClosingQuotesRead | null,
  chain: OptionsChainOutput
): OptionsClosingQuotes => {
  const quoteCount =
    pastQuoteCount(chain, "closing") + pastQuoteCount(chain, "offHours");
  const pending = read === null || read.status === "busy";
  const text = pending
    ? `IBKR's closing quotes of the ${sessionDate} session are loading.`
    : read.status === "failed"
      ? `IBKR's closing quotes of the ${sessionDate} session did not arrive: ${read.message}.`
      : okText(sessionDate, read.data, quoteCount);
  return { message: `${CLOSED} ${text}`, pending, quoteCount, sessionDate };
};
