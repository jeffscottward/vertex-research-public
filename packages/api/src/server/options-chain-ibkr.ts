// IBKR adapter of the options chain (OptionsQuoteSource): live bid and ask of the strikes nearest
// the money, the live underlying price and the expiry list, from the vertex-history endpoint
// GET /option-chain (schema vertex-history-option-chain-v1, service 1.4.0; more than 12 strikes from
// 1.9.0). Same transport as the
// bars client (fetchHistoryDocument: bearer, GET, timeout, 2 MiB cap, no redirects). The body is
// parsed with Zod and only live values leave createIbkrOptionsQuoteSource. It asks IBKR only while the
// US regular session is open: outside it a snapshot wave waits about 11 s and returns nothing live.
// createIbkrClosingQuoteSource reads the closing quotes (dataType=frozen, service 1.10.0) for the hours
// in which the market is closed: the rows that IBKR marks "frozen", or else its quotes of that moment
// with the time of the read.
// Messages are fixed texts: no URL, no token and nothing from the upstream body.
// Read-only market data; nothing here touches orders, arming or the live engine.

import { z } from "zod";

import {
  expiryCloseMs,
  type OptionRight,
} from "../options/options-chain-greeks.ts";
import {
  isNyseHoliday,
  parseDay,
  weekday,
} from "../options-engine/calendar.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";
import {
  type FetchMarketBarsOptions,
  fetchHistoryDocument,
  MarketDataError,
  type MarketDataErrorCode,
} from "./market-data.ts";
import { historyDate, historyInstrument, sessionOpen } from "./merged-bars.ts";
import { rememberOrderQuotes } from "./order-quote-book.ts";
import {
  OptionsChainSourceBusy,
  OptionsChainSourceError,
  type OptionsChainSourceErrorCode,
  OptionsChainSourceOff,
  type OptionsClosingQuoteSource,
  type OptionsQuoteSource,
} from "./options-chain-source.ts";

// The service answers one /option-chain request within 14 s.
const TIMEOUT_MS = 15_000;
// Strikes nearest the underlying price to ask for (a call and a put each). Service 1.9.0 quotes them
// in waves of 12 until its time budget ends; an older one refuses more than 12 with HTTP 400 before
// any IBKR call and is asked again for 12.
const STRIKES = 60;
const STRIKES_BEFORE_1_9 = 12;
const STALE_WARNING = "IBKR sent an old copy, not live quotes";

const finite = z.number().finite();
// IBKR's YYYYMMDD, as the YYYY-MM-DD the API package uses. Refuses days that do not exist.
const ibkrDate = z
  .string()
  .regex(/^\d{8}$/u)
  .transform(
    (value) => `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`
  )
  .refine((value) => {
    const time = Date.parse(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(time) && new Date(time).toISOString().startsWith(value)
    );
  });
// What IB reported for the request: live, frozen, delayed, delayed-frozen or null.
const dataType = z.string().max(32).nullable();

// Only the fields this adapter uses; the service sends more (request, tradingClass, last, ...).
const OptionChainUpstreamSchema = z
  .object({
    cache: z.object({ stale: z.boolean() }),
    // Only in a frozen answer: false when strikes are missing.
    complete: z.boolean().optional(),
    count: z.number().int().nonnegative(),
    // A sanity bound only: the merge cuts the list to the chain contract's limit.
    expirations: z.array(ibkrDate).max(2000),
    expiry: ibkrDate,
    fetchedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u),
    quotes: z
      .array(
        z.object({
          ask: finite.nullable(),
          bid: finite.nullable(),
          dataType,
          error: z.string().max(64).nullable(),
          right: z.enum(["C", "P"]),
          strike: finite.positive(),
        })
      )
      .max(2 * STRIKES),
    schema: z.literal("vertex-history-option-chain-v1"),
    underlying: z.object({ dataType, price: finite.nullable() }),
  })
  .refine((document) => document.count === document.quotes.length, {
    message: "count mismatch",
  });

type Failure = readonly [OptionsChainSourceErrorCode | "off", string];

// MarketDataError code -> the chain's error code (or "off") and a fixed message.
const FAILURES: Readonly<Record<MarketDataErrorCode, Failure>> = {
  BAD_REQUEST: ["UPSTREAM_ERROR", "IBKR option quotes request was refused"],
  ENTITLEMENT: ["UNAVAILABLE", "IBKR market data permissions are missing"],
  NOT_CONFIGURED: ["off", "IBKR history service is not configured"],
  NOT_FOUND: ["NOT_FOUND", "IBKR lists no options for this symbol and expiry"],
  PACED: ["UNAVAILABLE", "IBKR option quotes are busy; retry later"],
  UNAVAILABLE: [
    "UNAVAILABLE",
    "IBKR option quotes request failed or timed out",
  ],
  UPSTREAM_ERROR: ["UPSTREAM_ERROR", "IBKR option quotes request failed"],
};
// HTTP statuses with their own meaning here. 401: upstream bearer token rejected.
// 403: the service's option quotes switch is off. 404: unknown symbol or expiry, or a service
// before 1.4.0. The status is read from the response itself: the transport's error message can
// repeat upstream body text, so it is never parsed.
const HTTP_FAILURES: ReadonlyMap<number | null, Failure> = new Map([
  [
    401,
    [
      "UPSTREAM_ERROR",
      "IBKR history service returned HTTP 401 (authentication failed — check VERTEX_DEPLOY_STATUS_TOKEN)",
    ],
  ],
  [403, ["off", "IBKR option quotes are switched off on the history service"]],
  [404, FAILURES.NOT_FOUND],
]);

const failure = (error: unknown, status: number | null): Error => {
  const [code, message] =
    error instanceof MarketDataError
      ? (HTTP_FAILURES.get(status) ?? FAILURES[error.code])
      : FAILURES.UNAVAILABLE;
  return code === "off"
    ? new OptionsChainSourceOff(message)
    : new OptionsChainSourceError(code, message);
};

const DAY_MS = 86_400_000;

/** A US regular session: its New York day (YYYY-MM-DD), open and close, and whether it is running. */
export type UsSession = Readonly<{
  close: Date;
  day: string;
  open: Date;
  running: boolean;
}>;

/**
 * The newest US regular session that has started (09:30 New York on an NYSE trading day). It closes at
 * 16:00 New York, 13:00 on an early close.
 */
export const lastUsSession = (now: Date): UsSession => {
  // At most 3 closed days in a row by the calendar rules; 09:30 of `now` can also be ahead.
  for (let back = 0; ; back += 1) {
    const open = sessionOpen(new Date(now.getTime() - back * DAY_MS));
    // 09:30 New York falls on the same calendar day in UTC.
    const day = historyDate(open.getTime() / 1000);
    const dayNumber = parseDay(day);
    if (
      open.getTime() <= now.getTime() &&
      weekday(dayNumber) < 5 &&
      !isNyseHoliday(dayNumber)
    ) {
      const close = new Date(expiryCloseMs(day));
      return { close, day, open, running: now.getTime() < close.getTime() };
    }
  }
};

type ChainQuery = Readonly<{
  dataType?: "frozen";
  expiry?: string | undefined;
  // Tried in this order; the next one only after HTTP 400.
  strikes: readonly [number, ...number[]];
  symbol: string;
}>;

/** One /option-chain answer, parsed. Throws the errors of FAILURES, with `failures` before them. */
const readOptionChain = async (
  config: DeployStatusConfig,
  options: FetchMarketBarsOptions,
  { dataType: kind, expiry, strikes, symbol }: ChainQuery,
  failures: ReadonlyMap<number | null, Error> = new Map()
): Promise<UpstreamDocument> => {
  const doFetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  let status: number | null = null;
  const ask = async ([
    count,
    ...others
  ]: ChainQuery["strikes"]): Promise<unknown> => {
    const params = new URLSearchParams({
      strikes: String(count),
      symbol: symbol.toUpperCase(),
    });
    if (expiry !== undefined) params.set("expiry", expiry.replaceAll("-", ""));
    if (kind !== undefined) params.set("dataType", kind);
    try {
      return await fetchHistoryDocument(
        config,
        (base) =>
          `${base.replace(/\/+$/u, "")}/option-chain?${params.toString()}`,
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
    } catch (error) {
      const [next, ...rest] = others;
      if (status === 400 && next !== undefined) return ask([next, ...rest]);
      throw failures.get(status) ?? failure(error, status);
    }
  };
  const parsed = OptionChainUpstreamSchema.safeParse(await ask(strikes));
  if (!parsed.success)
    throw new OptionsChainSourceError(
      "UPSTREAM_ERROR",
      "IBKR option quotes failed schema validation"
    );
  return parsed.data;
};

type UpstreamDocument = z.infer<typeof OptionChainUpstreamSchema>;

const sideOf = (right: "C" | "P"): OptionRight =>
  right === "C" ? "call" : "put";

/** True for the symbols whose options the service quotes: plain US stock and ETF tickers. */
export const hasIbkrOptionQuotes = (symbol: string): boolean =>
  historyInstrument(symbol)?.secType === "STK";

/**
 * IBKR live option quotes. `config` is the vertex-history endpoint (ApiContext.marketHistory);
 * `options.now` is the request clock. Not asked (OptionsChainSourceOff, no request sent) when the
 * endpoint is not configured, for symbols that are not plain US stock tickers and outside the US
 * regular session.
 */
export const createIbkrOptionsQuoteSource = (
  config: DeployStatusConfig | null,
  options: FetchMarketBarsOptions & Readonly<{ now: () => Date }>
): OptionsQuoteSource => ({
  read: async (symbol, expiry) => {
    if (config === null)
      throw new OptionsChainSourceOff(FAILURES.NOT_CONFIGURED[1]);
    if (!hasIbkrOptionQuotes(symbol))
      throw new OptionsChainSourceOff(
        "IBKR option quotes cover plain US stock tickers only"
      );
    if (!lastUsSession(options.now()).running)
      throw new OptionsChainSourceOff(
        "IBKR live quotes are asked only during the US regular session (09:30 to 16:00 New York)"
      );
    const document = await readOptionChain(config, options, {
      expiry,
      strikes: [STRIKES, STRIKES_BEFORE_1_9],
      symbol,
    });
    // A stale copy (the service's answer when IB fails) holds old prices: nothing in it is live.
    const stale = document.cache.stale;
    const { price } = document.underlying;
    // The order capture uses the raw live rows, also a one-sided or crossed one.
    if (!stale)
      rememberOrderQuotes(
        document.quotes.flatMap((quote) =>
          quote.dataType === "live" && quote.error === null
            ? [
                {
                  ask: quote.ask,
                  bid: quote.bid,
                  expiry: document.expiry,
                  quoteAt: new Date(document.fetchedAt),
                  right: quote.right,
                  source: "ibkr-chain" as const,
                  strike: quote.strike,
                  symbol,
                },
              ]
            : []
        )
      );
    return {
      asOf: document.fetchedAt,
      expiries: [...new Set(document.expirations)].sort(),
      expiry: document.expiry,
      quotes: stale
        ? []
        : document.quotes.flatMap((quote) =>
            quote.dataType === "live" &&
            quote.error === null &&
            quote.bid !== null &&
            quote.ask !== null &&
            quote.bid >= 0 &&
            quote.ask > 0 &&
            quote.ask >= quote.bid
              ? [
                  {
                    ask: quote.ask,
                    bid: quote.bid,
                    right: sideOf(quote.right),
                    strike: quote.strike,
                  },
                ]
              : []
          ),
      spot:
        !stale &&
        document.underlying.dataType === "live" &&
        price !== null &&
        price > 0
          ? price
          : null,
      warning: stale ? STALE_WARNING : null,
    };
  },
});

type UpstreamQuote = UpstreamDocument["quotes"][number];

const midOf = (quote: UpstreamQuote | undefined): number | null =>
  quote === undefined || quote.bid === null || quote.ask === null
    ? null
    : (quote.bid + quote.ask) / 2;

/**
 * The strike at which the call and the put were worth the most alike at the close: about the forward
 * price. Null without a strike that has a bid and an ask on both sides. IBKR's underlying price of a
 * frozen answer is from after hours and can be far from the close.
 */
const strikeAtTheMoney = (quotes: readonly UpstreamQuote[]): number | null => {
  const puts = new Map(
    quotes.flatMap((quote) =>
      quote.right === "P" ? [[quote.strike, quote] as const] : []
    )
  );
  let best: Readonly<{ gap: number; strike: number }> | null = null;
  for (const call of quotes) {
    const callMid = call.right === "C" ? midOf(call) : null;
    const putMid = midOf(puts.get(call.strike));
    if (callMid === null || putMid === null) continue;
    const gap = Math.abs(callMid - putMid);
    if (best === null || gap < best.gap) best = { gap, strike: call.strike };
  }
  return best?.strike ?? null;
};

/**
 * IBKR closing option quotes of the last session (market data type "frozen"): the caller asks only while
 * no regular session is running. A row counts when IBKR marks it frozen and it has an ask above 0. A
 * missing bid of an out-of-the-money contract says that there was none at the close; an in-the-money
 * contract has a value, so its missing bid says nothing and the row is not used. Before the open and for
 * some minutes after the close (an ETF option trades until 16:15) IBKR marks the rows "live": when more
 * rows are live than frozen, the live ones are returned with `offHoursAt`. They are not closing quotes, and
 * a missing bid says nothing there. Quotes from inside the session are for the live source: ask again.
 */
export const createIbkrClosingQuoteSource = (
  config: DeployStatusConfig,
  options: FetchMarketBarsOptions = {}
): OptionsClosingQuoteSource => ({
  read: async (symbol, expiry) => {
    const document = await readOptionChain(
      config,
      options,
      { dataType: "frozen", expiry, strikes: [STRIKES], symbol },
      new Map<number, Error>([
        [
          400,
          new OptionsChainSourceError(
            "UPSTREAM_ERROR",
            "the IBKR history service does not offer them yet"
          ),
        ],
        [429, new OptionsChainSourceBusy(FAILURES.PACED[1])],
      ])
    );
    const rowsOf = (type: "frozen" | "live") =>
      document.quotes.flatMap(({ ask, ...quote }) =>
        quote.error === null &&
        quote.dataType === type &&
        ask !== null &&
        ask > 0
          ? [{ ...quote, ask }]
          : []
      );
    const frozen = rowsOf("frozen");
    const live = rowsOf("live").filter(({ bid }) => bid !== null);
    const offHours = live.length > frozen.length;
    if (offHours && lastUsSession(new Date(document.fetchedAt)).running)
      throw new OptionsChainSourceBusy("These quotes are of the open session");
    const rows = offHours ? live : frozen;
    const price = strikeAtTheMoney(rows);
    return {
      ...(offHours ? { offHoursAt: document.fetchedAt } : {}),
      complete: document.complete ?? false,
      expiries: [...new Set(document.expirations)].sort(),
      expiry: document.expiry,
      // A row without a quote (a timeout) is still a contract when IBKR gave its data type.
      listed: document.quotes.flatMap(
        ({ dataType: type, error, right, strike }) =>
          error === null ||
          (type !== null && error !== "no_security_definition")
            ? [{ right: sideOf(right), strike }]
            : []
      ),
      quotes: rows.flatMap((quote) =>
        (
          quote.bid === null
            ? price !== null &&
              (quote.right === "C"
                ? quote.strike > price
                : quote.strike < price)
            : quote.bid >= 0 && quote.ask >= quote.bid
        )
          ? [
              {
                ask: quote.ask,
                bid: quote.bid,
                right: sideOf(quote.right),
                strike: quote.strike,
              },
            ]
          : []
      ),
    };
  },
});
