// Market checks of the order ticket (OrderMarketPort): halt status, live bid and ask and price steps
// of one order, from the vertex-history endpoint GET /order-market (schema
// vertex-history-order-market-v1, service 1.11.0). Same transport as the option chain: bearer, GET,
// timeout, body cap, no redirects. Read-only market data; nothing here touches orders, accounts,
// arming or the live engine. The port never throws: a failure is a named reason on every value.

import { z } from "zod";

import type {
  OrderMarketHalt,
  OrderMarketInstrument,
  OrderMarketRequest,
  OrderMarketUnknown,
} from "../contracts/order-market.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";
import {
  type FetchMarketBarsOptions,
  fetchHistoryDocument,
} from "./market-data.ts";
import { lastUsSession } from "./options-chain-ibkr.ts";
import { rememberOrderQuotes } from "./order-quote-book.ts";

export type OrderMarketRead = Readonly<{
  /** When the halt status and the quotes were read, never later than that; null: nothing live. */
  asOf: Date | null;
  halt: OrderMarketHalt;
  /** In the order of the request. */
  legs: readonly OrderMarketInstrument[];
  underlying: OrderMarketInstrument;
}>;

export interface OrderMarketPort {
  readonly read: (order: OrderMarketRequest) => Promise<OrderMarketRead>;
}

// The service answers one /order-market request within 14 s.
const TIMEOUT_MS = 15_000;
// The service runs on the same host. A read time this far ahead of our clock is not usable: its
// age is not known.
const CLOCK_TOLERANCE_MS = 2000;

const price = z.number().finite().nullable();
const InstrumentSchema = z.object({
  ask: price,
  bid: price,
  dataType: z.string().max(32).nullable(),
  error: z.string().max(64).nullable(),
  increments: z
    .array(
      z.object({
        increment: z.number().finite().positive(),
        lowEdge: z.number().finite().nonnegative(),
      })
    )
    .min(1)
    .max(64)
    .refine(
      (bands) =>
        bands[0]?.lowEdge === 0 &&
        bands.every(
          (band, index) => band.lowEdge > (bands[index - 1]?.lowEdge ?? -1)
        ),
      { message: "price bands must start at 0 and ascend" }
    )
    .nullable(),
});
const UpstreamSchema = z.object({
  fetchedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u),
  legs: z
    .array(
      InstrumentSchema.extend({
        expiry: z.string(),
        right: z.string(),
        strike: z.number(),
      })
    )
    .max(6),
  liveError: z.string().max(64).nullable(),
  schema: z.literal("vertex-history-order-market-v1"),
  underlying: InstrumentSchema.extend({
    halted: z.literal([0, 1, 2]).nullable(),
  }),
});
type Upstream = z.infer<typeof UpstreamSchema>;

const HTTP_REASONS: ReadonlyMap<number | null, OrderMarketUnknown> = new Map([
  [403, "switched-off"],
  [404, "unsupported"],
  [409, "ambiguous-contract"],
  [422, "no-contract"],
  [429, "busy"],
]);
const CONTRACT_ERRORS: ReadonlyMap<string | null, OrderMarketUnknown> = new Map(
  [
    ["ambiguous_contract", "ambiguous-contract"],
    ["no_security_definition", "no-contract"],
  ]
);
const QUOTE_ERRORS: ReadonlyMap<string, OrderMarketUnknown> = new Map([
  ["not_subscribed", "no-permission"],
  ["timeout", "missing"],
]);

const nothing = (
  order: OrderMarketRequest,
  reason: OrderMarketUnknown
): OrderMarketRead => {
  const instrument: OrderMarketInstrument = {
    bands: null,
    bandsReason: reason,
    quote: null,
    quoteReason: reason,
  };
  return {
    asOf: null,
    halt: { kind: null, reason, state: "unconfirmed" },
    legs: order.legs.map(() => instrument),
    underlying: instrument,
  };
};

const quoteProblem = (
  row: Upstream["underlying"] | Upstream["legs"][number]
): OrderMarketUnknown | null => {
  if (row.error !== null)
    return (
      CONTRACT_ERRORS.get(row.error) ??
      QUOTE_ERRORS.get(row.error) ??
      "no-answer"
    );
  const bid = row.bid ?? 0;
  const ask = row.ask ?? 0;
  if (bid <= 0 && ask <= 0) return "missing";
  if (row.dataType !== "live") return "not-live";
  if (bid <= 0 || ask <= 0) return "one-sided";
  return bid > ask ? "crossed" : null;
};

const toInstrument = (
  row: Upstream["underlying"] | Upstream["legs"][number],
  notLive: OrderMarketUnknown | null
): OrderMarketInstrument => {
  const contract = CONTRACT_ERRORS.get(row.error) ?? null;
  const problem = contract ?? notLive ?? quoteProblem(row);
  return {
    bands:
      row.increments?.map(({ increment, lowEdge }) => ({
        from: lowEdge,
        increment,
      })) ?? null,
    bandsReason: row.increments === null ? (contract ?? "missing") : null,
    quote:
      problem === null && row.bid !== null && row.ask !== null
        ? { ask: row.ask, bid: row.bid }
        : null,
    quoteReason: problem,
  };
};

const HALT_KINDS = [null, "general", "volatility"] as const;

const toHalt = (
  { dataType, halted }: Upstream["underlying"],
  notLive: OrderMarketUnknown | null
): OrderMarketHalt => {
  if (notLive !== null)
    return { kind: null, reason: notLive, state: "unconfirmed" };
  if (halted === null)
    return { kind: null, reason: "missing", state: "unconfirmed" };
  const kind = HALT_KINDS[halted];
  // A halt in old data is still worth a word; "not halted" in old data is not.
  if (dataType !== "live")
    return { kind, reason: "not-live", state: "unconfirmed" };
  return { kind, reason: null, state: kind === null ? "not-halted" : "halted" };
};

const requestQuery = (order: OrderMarketRequest, live: boolean): string => {
  const params = new URLSearchParams({
    live: live ? "1" : "0",
    // IBKR writes class shares with a space: BRK.B is "BRK B".
    symbol: order.symbol.replace(".", " "),
  });
  if (order.legs.length > 0)
    params.set(
      "legs",
      order.legs
        .map((leg) => `${leg.expiry}:${leg.right}:${leg.strike}`)
        .join(",")
    );
  return params.toString();
};

const answersOrder = (document: Upstream, order: OrderMarketRequest): boolean =>
  document.legs.length === order.legs.length &&
  order.legs.every((want, index) => {
    const got = document.legs[index];
    return (
      got?.expiry === want.expiry &&
      got.right === want.right &&
      got.strike === want.strike
    );
  });

// Why no value of the live part counts, or null when it does.
const liveProblem = (
  liveError: string | null,
  live: boolean,
  aheadMs: number
): OrderMarketUnknown | null => {
  if (!live) return "market-closed";
  if (liveError === "busy") return "busy";
  // NaN (a date that does not exist) is not within the tolerance either.
  return liveError === null && aheadMs <= CLOCK_TOLERANCE_MS
    ? null
    : "no-answer";
};

// The fill cost report (docs/order-costs.md) uses the raw live rows, also a one-sided or crossed one.
const rememberLegs = (
  symbol: string,
  legs: Upstream["legs"],
  quoteAt: Date
): void =>
  rememberOrderQuotes(
    legs
      .filter(({ dataType, error }) => dataType === "live" && error === null)
      .map(({ ask, bid, expiry, right, strike }) => ({
        ask,
        bid,
        expiry,
        quoteAt,
        right: right === "C" ? "C" : "P",
        source: "ibkr-chain",
        strike,
        symbol,
      }))
  );

/** The vertex-history adapter. `config` is the history endpoint (ApiContext.marketHistory). */
export const createHistoryOrderMarket = (
  config: DeployStatusConfig | null,
  options: FetchMarketBarsOptions = {}
): OrderMarketPort => ({
  read: async (order) => {
    if (config === null) return nothing(order, "not-configured");
    const now = options.now ?? (() => new Date());
    const doFetch =
      options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    // Outside the regular session nothing live is asked: only the price steps.
    const live = lastUsSession(now()).running;
    let status: number | null = null;
    let raw: unknown;
    try {
      raw = await fetchHistoryDocument(
        config,
        (base) =>
          `${base.endsWith("/") ? base : `${base}/`}order-market?${requestQuery(order, live)}`,
        TIMEOUT_MS,
        {
          ...options,
          fetch: async (url, init) => {
            const response = await doFetch(url, init);
            status = response.status;
            return response;
          },
        }
      );
    } catch {
      return nothing(order, HTTP_REASONS.get(status) ?? "no-answer");
    }
    const parsed = UpstreamSchema.safeParse(raw);
    if (!parsed.success) return nothing(order, "no-answer");
    if (!answersOrder(parsed.data, order)) return nothing(order, "no-answer");
    const { fetchedAt, legs, liveError, underlying } = parsed.data;
    const asOf = new Date(fetchedAt);
    const problem = liveProblem(
      liveError,
      live,
      asOf.getTime() - now().getTime()
    );
    if (problem === null) rememberLegs(order.symbol, legs, asOf);
    return {
      asOf: problem === null ? asOf : null,
      halt: toHalt(underlying, problem),
      legs: legs.map((leg) => toInstrument(leg, problem)),
      underlying: toInstrument(underlying, problem),
    };
  },
});
