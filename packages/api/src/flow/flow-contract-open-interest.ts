// What: the QuantData open-interest-over-time request of one option contract and the mapper of the
// answer into one open interest count per session. Pure; the whale_oi source of flow.collect
// (server/flow/flow-whale-oi-collect.ts) sends the request.
// Vendor shape: a map keyed by session date with the call and the put open interest of the strike
// and expiry. The answer holds every session with data, so one request gives the count of the
// whale's session and of the session after it, also for past sessions.
// Doc: docs/vertex-rebuild/flow-pipeline.md (section "Whale open interest").
import { z } from "zod";

/** One option contract. Dates are YYYY-MM-DD. */
export type FlowOptionContract = Readonly<{
  ticker: string;
  expiry: string;
  right: "call" | "put";
  strike: number;
}>;

/** The open interest of one contract per session date (YYYY-MM-DD). */
export type ContractOpenInterestHistory = ReadonlyMap<string, number>;

export type ContractOpenInterestParse =
  | Readonly<{ ok: true; history: ContractOpenInterestHistory }>
  | Readonly<{ ok: false; message: string }>;

/** The request body of one contract (the answer holds both rights of the strike). */
export const contractOpenInterestRequest = (
  contract: FlowOptionContract
): Readonly<Record<string, unknown>> => ({
  filter: {
    expirationDate: contract.expiry,
    strikePrice: contract.strike,
    ticker: contract.ticker,
  },
});

const count = z.number().int().nonnegative().nullish();
const HistorySchema = z.record(
  z.iso.date(),
  z.object({ callOpenInterest: count, putOpenInterest: count })
);

/**
 * Maps an open-interest-over-time answer to the sessions that report a count for `right`. The
 * message never holds payload text.
 */
export const parseContractOpenInterest = (
  data: unknown,
  right: FlowOptionContract["right"]
): ContractOpenInterestParse => {
  const parsed = HistorySchema.safeParse(data);
  if (!parsed.success)
    return {
      message: "open-interest-over-time answer has an unexpected shape",
      ok: false,
    };
  const history = new Map<string, number>();
  for (const [session, cell] of Object.entries(parsed.data)) {
    const value =
      right === "call" ? cell.callOpenInterest : cell.putOpenInterest;
    if (typeof value === "number") history.set(session, value);
  }
  return { history, ok: true };
};
