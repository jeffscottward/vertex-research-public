import { Effect } from "effect";
import { z } from "zod";

import { waitAtMost } from "./bounded-wait.ts";
import {
  fetchWithSignalEffect,
  parseJsonEffect,
  withAbortTimeoutEffect,
} from "./effect-pipeline.ts";
import {
  type OptionQuote,
  type OptionsChainSnapshot,
  type OptionsChainSource,
  OptionsChainSourceError,
} from "./options-chain-source.ts";
import { readCappedText } from "./portfolio-monitor.ts";
// Yahoo Finance adapter for the options chain port (public GET, read-only). Yahoo's options
// endpoint needs a session cookie and a matching "crumb" token: the adapter gets both once,
// keeps them in memory, and renews them once when Yahoo answers HTTP 401. Neither value is
// returned, logged or put into an error message. HTTP 429 is Yahoo's refusal: the adapter then
// sends nothing for a while (Retry-After, else REFUSED_PAUSE_MS) and says so. It never changes its
// user agent to get around a refusal.

export type YahooFetch = (
  input: string,
  init: RequestInit
) => Promise<Response>;

export type YahooOptionsSourceOptions = Readonly<{
  fetch?: YahooFetch;
  now?: () => Date;
  timeoutMs?: number;
}>;

const COOKIE_URL = "https://fc.yahoo.com/";
const CRUMB_URL = "https://query2.finance.yahoo.com/v1/test/getcrumb";
const OPTIONS_URL = "https://query2.finance.yahoo.com/v7/finance/options/";
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const MAX_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
// The pause after HTTP 429 when Yahoo names no Retry-After, and the longest one it can ask for.
const REFUSED_PAUSE_MS = 10 * 60_000;
const REFUSED_PAUSE_MAX_MS = 60 * 60_000;
// Added to two fetch timeouts before a read stops waiting for a session start of another request.
const SESSION_WAIT_MARGIN_MS = 2000;

const optionalNumber = z.number().finite().optional().catch(undefined);

const YahooContractSchema = z.object({
  contractSymbol: z.string().min(1).max(40),
  strike: z.number().finite().positive(),
  bid: optionalNumber,
  ask: optionalNumber,
  lastPrice: optionalNumber,
  change: optionalNumber,
  volume: optionalNumber,
  openInterest: optionalNumber,
  impliedVolatility: optionalNumber,
  inTheMoney: z.boolean().optional().catch(undefined),
  lastTradeDate: optionalNumber,
});

const YahooResultSchema = z.object({
  underlyingSymbol: z.string().optional().catch(undefined),
  expirationDates: z.array(z.number().int()).catch([]),
  quote: z
    .object({
      currency: z.string().max(8).optional().catch(undefined),
      regularMarketPrice: optionalNumber,
      regularMarketTime: optionalNumber,
      trailingAnnualDividendYield: optionalNumber,
    })
    .catch({}),
  options: z
    .array(
      z.object({
        expirationDate: z.number().int(),
        calls: z.array(z.unknown()).catch([]),
        puts: z.array(z.unknown()).catch([]),
      })
    )
    .catch([]),
});

const YahooBodySchema = z.object({
  optionChain: z.object({ result: z.array(z.unknown()) }),
});

const isoDay = (epochSeconds: number): string =>
  new Date(epochSeconds * 1000).toISOString().slice(0, 10);

const nonNegative = (value: number | undefined): number | null =>
  value !== undefined && value >= 0 ? value : null;

const wholeCount = (value: number | undefined): number | null =>
  value !== undefined && value >= 0 ? Math.trunc(value) : null;

// Yahoo reports false 0 open interest on liquid contracts (28 of 28 Yahoo zeros on SPY/NVDA
// flow contracts on 2026-11-27 had positive Nasdaq OI). Read < 1 as not reported.
const positiveCount = (value: number | undefined): number | null =>
  value !== undefined && value >= 1 ? Math.trunc(value) : null;

const contractRows = (rows: readonly unknown[]): OptionQuote[] =>
  rows.flatMap((row) => {
    const parsed = YahooContractSchema.safeParse(row);
    if (!parsed.success) return [];
    const value = parsed.data;
    // Yahoo reports placeholder IVs near zero for contracts without a usable quote.
    const iv =
      value.impliedVolatility !== undefined &&
      value.impliedVolatility >= 0.001 &&
      value.impliedVolatility <= 10
        ? value.impliedVolatility
        : null;
    return [
      {
        ask: nonNegative(value.ask),
        bid: nonNegative(value.bid),
        change: value.change ?? null,
        contractSymbol: value.contractSymbol,
        inTheMoney: value.inTheMoney ?? false,
        iv,
        last: nonNegative(value.lastPrice),
        lastTradeAt:
          value.lastTradeDate === undefined
            ? null
            : new Date(value.lastTradeDate * 1000).toISOString(),
        openInterest: positiveCount(value.openInterest),
        strike: value.strike,
        volume: wholeCount(value.volume),
      },
    ];
  });

/** Parses one Yahoo v7 options document. Unusable contracts are left out. */
export const parseYahooOptions = (
  body: unknown,
  symbol: string
): OptionsChainSnapshot => {
  const document = YahooBodySchema.safeParse(body);
  if (!document.success)
    throw new OptionsChainSourceError(
      "UPSTREAM_ERROR",
      "Yahoo options returned an unexpected document"
    );
  const first = document.data.optionChain.result[0];
  if (first === undefined)
    throw new OptionsChainSourceError(
      "NOT_FOUND",
      `Yahoo has no options data for ${symbol}`
    );
  const result = YahooResultSchema.parse(first);
  const { quote } = result;
  const listed = result.options[0];
  const spot = quote.regularMarketPrice;
  const dividend = quote.trailingAnnualDividendYield;
  return {
    calls: contractRows(listed?.calls ?? []),
    currency: quote.currency ?? null,
    dividendYield: dividend !== undefined && dividend >= 0 ? dividend : null,
    expiries: [...new Set(result.expirationDates.map(isoDay))].sort(),
    expiry: listed === undefined ? null : isoDay(listed.expirationDate),
    puts: contractRows(listed?.puts ?? []),
    quoteTime:
      quote.regularMarketTime === undefined
        ? null
        : new Date(quote.regularMarketTime * 1000).toISOString(),
    spot: spot !== undefined && spot > 0 ? spot : null,
    symbol: result.underlyingSymbol ?? symbol,
  };
};

type Session = Readonly<{ cookie: string; crumb: string }>;

// "A3=d=...; Expires=..." -> "A3=d=..."; joins every cookie the response set.
const cookieHeader = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((line) => line.replace(/;.*$/su, "").trim())
    .filter((pair) => pair.includes("="))
    .join("; ");

// Retry-After as a number of seconds; Yahoo's other form (a date) gets the default pause.
const refusedPauseMs = (response: Response): number => {
  const seconds = Number(response.headers.get("retry-after") ?? "");
  return seconds > 0
    ? Math.min(seconds * 1000, REFUSED_PAUSE_MAX_MS)
    : REFUSED_PAUSE_MS;
};

const refusedError = (): OptionsChainSourceError =>
  new OptionsChainSourceError(
    "UNAVAILABLE",
    "Yahoo refuses requests from this server (HTTP 429); paused, retries later"
  );

/** Yahoo options adapter. One session (cookie + crumb) per adapter instance. */
export const createYahooOptionsSource = (
  options: YahooOptionsSourceOptions = {}
): OptionsChainSource => {
  const doFetch: YahooFetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const now = options.now ?? (() => new Date());
  let refusedUntilMs = 0;
  const refuse = (
    response: Response
  ): Effect.Effect<never, OptionsChainSourceError> => {
    // Reads run in parallel: a shorter pause never ends a longer one early.
    refusedUntilMs = Math.max(
      refusedUntilMs,
      now().getTime() + refusedPauseMs(response)
    );
    return Effect.fail(refusedError());
  };
  let session: Promise<Session> | null = null;
  const requestFailedError = () =>
    new OptionsChainSourceError(
      "UNAVAILABLE",
      "Yahoo options request failed or timed out"
    );

  const readTextEffect = (
    response: Response
  ): Effect.Effect<string, OptionsChainSourceError> =>
    Effect.tryPromise({
      catch: (error) =>
        error instanceof OptionsChainSourceError ? error : requestFailedError(),
      try: () =>
        readCappedText(
          response,
          MAX_BYTES,
          (message) =>
            new OptionsChainSourceError(
              "UPSTREAM_ERROR",
              `Yahoo options: ${message}`
            )
        ),
    });

  /**
   * Keeps one timeout scope active across both response headers and body streaming. Every request
   * goes through here, so none leaves during a pause after HTTP 429.
   */
  const scopedGetEffect = <A>(
    url: string,
    headers: Record<string, string>,
    consume: (response: Response) => Effect.Effect<A, OptionsChainSourceError>
  ): Effect.Effect<A, OptionsChainSourceError> =>
    Effect.suspend(() =>
      now().getTime() < refusedUntilMs
        ? Effect.fail(refusedError())
        : withAbortTimeoutEffect(timeoutMs, (signal) =>
            fetchWithSignalEffect(
              doFetch,
              url,
              {
                headers: { "user-agent": USER_AGENT, ...headers },
                method: "GET",
                redirect: "manual",
              },
              signal
            ).pipe(Effect.mapError(requestFailedError), Effect.flatMap(consume))
          )
    );
  const openSessionEffect: Effect.Effect<Session, OptionsChainSourceError> =
    Effect.gen(function* () {
      // fc.yahoo.com answers 404 but sets the session cookie.
      const cookie = yield* scopedGetEffect(
        COOKIE_URL,
        {},
        (response): Effect.Effect<string, OptionsChainSourceError> =>
          response.status === 429
            ? refuse(response)
            : Effect.succeed(cookieHeader(response))
      );
      if (cookie === "") {
        return yield* Effect.fail(
          new OptionsChainSourceError(
            "UNAVAILABLE",
            "Yahoo did not start a session"
          )
        );
      }
      const crumb = yield* scopedGetEffect(
        CRUMB_URL,
        { cookie },
        (response): Effect.Effect<string, OptionsChainSourceError> => {
          if (response.status === 429) return refuse(response);
          return response.status === 200
            ? readTextEffect(response).pipe(Effect.map((text) => text.trim()))
            : Effect.succeed("");
        }
      );
      if (!/^[\w./-]{1,64}$/u.test(crumb)) {
        return yield* Effect.fail(
          new OptionsChainSourceError(
            "UNAVAILABLE",
            "Yahoo did not issue a session token"
          )
        );
      }
      return { cookie, crumb };
    });

  const sessionFor = (renew: boolean): Promise<Session> => {
    if (renew || session === null) {
      const next = Effect.runPromise(openSessionEffect);
      // A failed session start is not cached: the next request tries again. A late failure of
      // a replaced start must not drop the newer session.
      next.catch(() => {
        if (session === next) session = null;
      });
      session = next;
    }
    return session;
  };

  // The session start may belong to another request. In workerd it can stay pending for good
  // when that request's context ends (bounded-wait.ts), so a read waits for it at most two
  // fetch timeouts (cookie, then crumb) plus a margin. Then it replaces that start, unless
  // another read already did: it waits for the newer one instead, so reads that time out
  // together start one new session, not one each.
  const sessionWaitMs = 2 * timeoutMs + SESSION_WAIT_MARGIN_MS;
  const currentSession = async (renew: boolean): Promise<Session> => {
    const shared = sessionFor(renew);
    const waited = await waitAtMost(shared, sessionWaitMs);
    if (!waited.timedOut) return waited.value;
    return await currentSession(session === shared);
  };

  type YahooBodyResult =
    | Readonly<{ kind: "retry_401" }>
    | Readonly<{ kind: "text"; text: string }>;

  const fetchBodyEffect = (
    url: string,
    symbol: string,
    renew: boolean
  ): Effect.Effect<YahooBodyResult, OptionsChainSourceError> =>
    Effect.gen(function* () {
      const current = yield* Effect.tryPromise({
        catch: (error) => error as OptionsChainSourceError,
        try: () => currentSession(renew),
      });
      return yield* scopedGetEffect<YahooBodyResult>(
        `${url}&crumb=${encodeURIComponent(current.crumb)}`,
        {
          accept: "application/json",
          cookie: current.cookie,
        },
        (response): Effect.Effect<YahooBodyResult, OptionsChainSourceError> => {
          if (!renew && response.status === 401) {
            return Effect.succeed({ kind: "retry_401" as const });
          }
          if (response.status === 404) {
            return Effect.fail(
              new OptionsChainSourceError(
                "NOT_FOUND",
                `Yahoo has no options data for ${symbol}`
              )
            );
          }
          if (response.status === 429) return refuse(response);
          if (response.status >= 500) {
            return Effect.fail(
              new OptionsChainSourceError(
                "UNAVAILABLE",
                `Yahoo options returned HTTP ${response.status}`
              )
            );
          }
          if (response.status !== 200) {
            return Effect.fail(
              new OptionsChainSourceError(
                "UPSTREAM_ERROR",
                `Yahoo options returned HTTP ${response.status}`
              )
            );
          }
          return readTextEffect(response).pipe(
            Effect.map((text) => ({ kind: "text" as const, text }))
          );
        }
      );
    });

  const read = (
    symbol: string,
    expiry?: string
  ): Promise<OptionsChainSnapshot> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const date =
          expiry === undefined
            ? ""
            : `&date=${Date.parse(`${expiry}T00:00:00Z`) / 1000}`;
        const url = `${OPTIONS_URL}${encodeURIComponent(symbol)}?formatted=false${date}`;
        const first = yield* fetchBodyEffect(url, symbol, false);
        const settled =
          first.kind === "retry_401"
            ? yield* fetchBodyEffect(url, symbol, true)
            : first;
        const body = yield* parseJsonEffect(
          (settled as Readonly<{ kind: "text"; text: string }>).text
        ).pipe(
          Effect.mapError(
            () =>
              new OptionsChainSourceError(
                "UPSTREAM_ERROR",
                "Yahoo options returned invalid JSON"
              )
          )
        );
        return yield* Effect.try({
          catch: (error) => error,
          try: () => parseYahooOptions(body, symbol),
        });
      })
    );

  return Object.freeze({ read });
};
