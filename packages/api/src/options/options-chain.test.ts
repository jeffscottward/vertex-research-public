import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  OptionChainSnapshotReadResult,
  OptionChainSnapshotsRepository,
  Repositories,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";

import { createApiClient } from "../client.ts";
import {
  OPTIONS_CHAIN_ERRORS,
  type OptionsChainOutput,
} from "../contracts/options-chain.ts";
import { createApiContext } from "../server/context.ts";
import type { DeployStatusConfig } from "../server/deploy-status.ts";
import { handleApiRequest } from "../server/handler.ts";
import { setOptionsAnalyticsForTesting } from "../server/options-analytics.ts";
import { setOptionsChainForTesting } from "../server/options-chain.ts";
import {
  type OptionsAnalyticsSnapshot,
  type OptionsAnalyticsSource,
  type OptionsChainSnapshot,
  type OptionsChainSource,
  OptionsChainSourceBusy,
  OptionsChainSourceError,
  OptionsChainSourceOff,
  type OptionsClosingQuoteSource,
  type OptionsClosingSnapshot,
  type OptionsOpenInterestSnapshot,
  type OptionsOpenInterestSource,
  type OptionsQuoteSnapshot,
  type OptionsQuoteSource,
} from "../server/options-chain-source.ts";
import fixture from "../server/options-chain-yahoo.fixture.json" with {
  type: "json",
};
import {
  createYahooOptionsSource,
  parseYahooOptions,
  type YahooFetch,
} from "../server/options-chain-yahoo.ts";
import type {
  QuantDataConfig,
  QuantDataFetch,
} from "../server/quantdata-client.ts";
import { OPTIONS_CHAIN_PRIORITY } from "./options-chain-merge.ts";

const NOW = new Date("2026-11-04T20:00:00.000Z");

// Nasdaq is asked when Quant Data misses open interest. A test without a Nasdaq fake must not reach
// the real site: it answers a workstation and hangs on a CI runner.
beforeEach(() => {
  vi.stubGlobal("fetch", () =>
    Promise.reject(new Error("No network in unit tests"))
  );
});

afterEach(() => {
  setOptionsChainForTesting();
  setOptionsAnalyticsForTesting({});
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Recorded-shape Yahoo document with fictional values (symbol DEMO, spot 100).
const json = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status: 200,
    ...init,
  });

const sessionResponse = (): Response =>
  new Response("", {
    headers: [
      ["set-cookie", "A3=d=dummy-cookie; Expires=Thu, 01 Jan 2027; Secure"],
      ["set-cookie", "flag; Secure"],
    ],
    status: 404,
  });

// Routes Yahoo URLs to canned responses; `options` answers the v7 options requests.
const yahooFetch = (
  options: (url: string, call: number) => Response | Promise<Response>,
  crumb = "dummyCrumb1"
) => {
  let optionCalls = 0;
  return vi.fn<YahooFetch>(async (url) => {
    if (url.startsWith("https://fc.yahoo.com")) return sessionResponse();
    if (url.includes("/getcrumb")) return new Response(crumb, { status: 200 });
    optionCalls += 1;
    return options(url, optionCalls);
  });
};

describe("parseYahooOptions", () => {
  it("normalizes the quote, expiries and contracts", () => {
    const snapshot = parseYahooOptions(fixture, "DEMO");
    expect(snapshot).toMatchObject({
      currency: "USD",
      dividendYield: 0.01,
      expiries: ["2026-11-06", "2026-11-20", "2026-12-18", "2027-01-15"],
      expiry: "2026-11-06",
      quoteTime: "2026-11-04T20:00:00.000Z",
      spot: 100,
      symbol: "DEMO",
    });
    expect(snapshot.calls.map((row) => row.strike)).toEqual([90, 100, 110]);
    expect(snapshot.calls[0]).toEqual({
      ask: 10.4,
      bid: 10.1,
      change: 0.4,
      contractSymbol: "DEMO261106C00090000",
      inTheMoney: true,
      iv: 0.41,
      last: 10.2,
      lastTradeAt: "2026-11-04T18:03:05.000Z",
      openInterest: 340,
      strike: 90,
      volume: 12,
    });
    // Placeholder IV, missing change and trade time.
    expect(snapshot.calls[2]).toMatchObject({
      change: null,
      iv: null,
      lastTradeAt: null,
    });
    // Negative and non-numeric values become null; counts are whole numbers.
    expect(snapshot.puts[1]).toMatchObject({
      bid: null,
      openInterest: 1500,
      volume: null,
    });
    expect(snapshot.puts[2]).toMatchObject({ inTheMoney: false, volume: null });
    // Yahoo false 0 (and < 1) open interest is read as not reported; volume 0 stays 0.
    const withZeroOi = parseYahooOptions(
      {
        optionChain: {
          result: [
            {
              expirationDates: [1_793_923_200],
              options: [
                {
                  calls: [
                    {
                      contractSymbol: "NVDA270115C00160000",
                      openInterest: 0,
                      strike: 160,
                      volume: 0,
                    },
                    {
                      contractSymbol: "NVDA270115C00165000",
                      openInterest: 0.9,
                      strike: 165,
                      volume: 12,
                    },
                  ],
                  expirationDate: 1_793_923_200,
                  puts: [],
                },
              ],
              quote: { regularMarketPrice: 150 },
            },
          ],
        },
      },
      "NVDA"
    );
    expect(withZeroOi.calls[0]).toMatchObject({
      openInterest: null,
      volume: 0,
    });
    expect(withZeroOi.calls[1]).toMatchObject({
      openInterest: null,
      volume: 12,
    });
  });

  it("handles sparse documents and reports bad ones", () => {
    expect(
      parseYahooOptions(
        { optionChain: { result: [{ quote: { regularMarketPrice: 0 } }] } },
        "EMPTY"
      )
    ).toEqual({
      calls: [],
      currency: null,
      dividendYield: null,
      expiries: [],
      expiry: null,
      puts: [],
      quoteTime: null,
      spot: null,
      symbol: "EMPTY",
    });
    expect(
      parseYahooOptions(
        {
          optionChain: {
            result: [
              {
                options: [{ expirationDate: 1_793_923_200 }],
                quote: { trailingAnnualDividendYield: -1 },
              },
            ],
          },
        },
        "X"
      )
    ).toMatchObject({ dividendYield: null, expiry: "2026-11-06" });
    expect(() =>
      parseYahooOptions({ optionChain: { result: [] } }, "NONE")
    ).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }) as unknown as Error
    );
    expect(() => parseYahooOptions({ finance: {} }, "X")).toThrow(
      expect.objectContaining({ code: "UPSTREAM_ERROR" }) as unknown as Error
    );
  });
});

describe("createYahooOptionsSource", () => {
  it("opens one session, sends the crumb and cookie, and selects an expiry", async () => {
    const doFetch = yahooFetch(() => json(fixture));
    const source = createYahooOptionsSource({ fetch: doFetch });
    const nearest = await source.read("DEMO");
    expect(nearest.expiry).toBe("2026-11-06");
    await source.read("BRK.B", "2026-11-20");
    const urls = doFetch.mock.calls.map(([url]) => url);
    expect(urls).toEqual([
      "https://fc.yahoo.com/",
      "https://query2.finance.yahoo.com/v1/test/getcrumb",
      "https://query2.finance.yahoo.com/v7/finance/options/DEMO?formatted=false&crumb=dummyCrumb1",
      "https://query2.finance.yahoo.com/v7/finance/options/BRK.B?formatted=false&date=1795132800&crumb=dummyCrumb1",
    ]);
    const headers = doFetch.mock.calls[2]?.[1].headers as Record<
      string,
      string
    >;
    expect(headers["cookie"]).toBe("A3=d=dummy-cookie");
    expect(doFetch.mock.calls[2]?.[1].redirect).toBe("manual");
  });

  it("renews the session once after HTTP 401", async () => {
    const doFetch = yahooFetch((_url, call) =>
      call === 1 ? json({}, { status: 401 }) : json(fixture)
    );
    const source = createYahooOptionsSource({ fetch: doFetch });
    await expect(source.read("DEMO")).resolves.toMatchObject({ spot: 100 });
    expect(
      doFetch.mock.calls.filter(([url]) => url.includes("getcrumb"))
    ).toHaveLength(2);
  });

  it("maps HTTP and body failures to typed errors without secrets", async () => {
    const cases: readonly [Response, string][] = [
      [json({}, { status: 404 }), "NOT_FOUND"],
      [json({}, { status: 429 }), "UNAVAILABLE"],
      [json({}, { status: 503 }), "UNAVAILABLE"],
      [json({}, { status: 403 }), "UPSTREAM_ERROR"],
      [new Response("not json", { status: 200 }), "UPSTREAM_ERROR"],
      [json({ optionChain: { result: [] } }), "NOT_FOUND"],
      [
        new Response("x", {
          headers: { "content-length": String(7 * 1024 * 1024) },
          status: 200,
        }),
        "UPSTREAM_ERROR",
      ],
    ];
    for (const [response, code] of cases) {
      const source = createYahooOptionsSource({
        fetch: yahooFetch(() => response.clone()),
      });
      const error = await source.read("DEMO").catch((failure) => failure);
      expect(error).toBeInstanceOf(OptionsChainSourceError);
      expect(error).toMatchObject({ code });
      expect(String(error.message)).not.toContain("dummy");
    }
  });

  it("fails when the session cannot start, and retries it next time", async () => {
    let cookie = false;
    const doFetch = vi.fn<YahooFetch>(async (url) => {
      if (url.startsWith("https://fc.yahoo.com"))
        return cookie ? sessionResponse() : new Response("", { status: 404 });
      if (url.includes("/getcrumb"))
        return new Response("<html>", { status: 200 });
      return json(fixture);
    });
    const source = createYahooOptionsSource({ fetch: doFetch });
    await expect(source.read("DEMO")).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: "Yahoo did not start a session",
    });
    cookie = true;
    await expect(source.read("DEMO")).rejects.toMatchObject({
      message: "Yahoo did not issue a session token",
    });
    const denied = createYahooOptionsSource({
      fetch: async (url) =>
        url.startsWith("https://fc.yahoo.com")
          ? sessionResponse()
          : new Response("", { status: 401 }),
    });
    await expect(denied.read("DEMO")).rejects.toMatchObject({
      message: "Yahoo did not issue a session token",
    });
  });

  it("sends nothing for a while after Yahoo refuses the session token (HTTP 429)", async () => {
    let time = NOW.getTime();
    let refused = new Response("Too Many Requests", { status: 429 });
    let refuse = true;
    const doFetch = vi.fn<YahooFetch>(async (url) => {
      if (url === "https://fc.yahoo.com/") return sessionResponse();
      if (url.includes("/getcrumb"))
        return refuse
          ? refused.clone()
          : new Response("dummyCrumb1", { status: 200 });
      return json(fixture);
    });
    const source = createYahooOptionsSource({
      fetch: doFetch,
      now: () => new Date(time),
    });
    const expectRefused = async (calls: number): Promise<void> => {
      await expect(source.read("DEMO")).rejects.toMatchObject({
        code: "UNAVAILABLE",
        message:
          "Yahoo refuses requests from this server (HTTP 429); paused, retries later",
      });
      expect(doFetch).toHaveBeenCalledTimes(calls);
    };
    await expectRefused(2);
    time += 10 * 60_000 - 1;
    await expectRefused(2);
    // The pause ends; Yahoo now names its own: 30 seconds.
    refused = new Response("", {
      headers: { "retry-after": "30" },
      status: 429,
    });
    time += 1;
    await expectRefused(4);
    time += 29_999;
    await expectRefused(4);
    // A pause of a day is cut to one hour.
    refused = new Response("", {
      headers: { "retry-after": "86400" },
      status: 429,
    });
    time += 1;
    await expectRefused(6);
    time += 60 * 60_000 - 1;
    await expectRefused(6);
    // A date in Retry-After gets the default pause.
    refused = new Response("", {
      headers: { "retry-after": "Wed, 04 Nov 2026 23:00:00 GMT" },
      status: 429,
    });
    time += 1;
    await expectRefused(8);
    refuse = false;
    time += 10 * 60_000;
    await expect(source.read("DEMO")).resolves.toMatchObject({ spot: 100 });
    // A refusal does not change the user agent.
    for (const [, init] of doFetch.mock.calls)
      expect(new Headers(init.headers).get("user-agent")).toBe(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
      );
  });

  it("pauses after HTTP 429 on the cookie request", async () => {
    const doFetch = vi.fn<YahooFetch>(
      async () =>
        new Response("", {
          headers: { "set-cookie": "A3=d=dummy-cookie" },
          status: 429,
        })
    );
    const source = createYahooOptionsSource({ fetch: doFetch });
    for (const symbol of ["DEMO", "OTHER"])
      await expect(source.read(symbol)).rejects.toThrow("HTTP 429");
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the longest pause of parallel reads and does not renew a session in it", async () => {
    let time = NOW.getTime();
    const answers = new Map<string, (response: Response) => void>();
    const doFetch = yahooFetch(
      (url) =>
        new Promise<Response>((resolve) => {
          answers.set(new URL(url).pathname.split("/").at(-1) ?? "", resolve);
        })
    );
    const source = createYahooOptionsSource({
      fetch: doFetch,
      now: () => new Date(time),
    });
    const reads = ["LONG", "SHORT", "EXPIRED"].map((symbol) =>
      source.read(symbol).catch((error: unknown) => error)
    );
    await vi.waitFor(() => expect(answers.size).toBe(3));
    const refused = (seconds: string) =>
      new Response("", { headers: { "retry-after": seconds }, status: 429 });
    answers.get("LONG")?.(refused("3600"));
    await reads[0];
    answers.get("SHORT")?.(refused("30"));
    await reads[1];
    answers.get("EXPIRED")?.(json({}, { status: 401 }));
    for (const read of reads)
      await expect(read).resolves.toMatchObject({
        message: expect.stringContaining("HTTP 429"),
      });
    time += 31_000;
    await expect(source.read("DEMO")).rejects.toThrow("HTTP 429");
    // Cookie, crumb and the three options requests; nothing after the refusals.
    expect(doFetch).toHaveBeenCalledTimes(5);
  });

  it("stops a session renewal that is running when Yahoo refuses another read", async () => {
    const answers = new Map<string, (response: Response) => void>();
    let cookies = 0;
    let sendCookie = (_response: Response): void => undefined;
    const doFetch = vi.fn<YahooFetch>(async (url) => {
      if (url === "https://fc.yahoo.com/") {
        cookies += 1;
        return cookies === 1
          ? sessionResponse()
          : await new Promise<Response>((resolve) => {
              sendCookie = resolve;
            });
      }
      if (url.includes("/getcrumb"))
        return new Response("dummyCrumb1", { status: 200 });
      return await new Promise<Response>((resolve) => {
        answers.set(new URL(url).pathname.split("/").at(-1) ?? "", resolve);
      });
    });
    const source = createYahooOptionsSource({ fetch: doFetch, now: () => NOW });
    const expired = source.read("EXPIRED").catch((error: unknown) => error);
    const refused = source.read("REFUSED").catch((error: unknown) => error);
    await vi.waitFor(() => expect(answers.size).toBe(2));
    answers.get("EXPIRED")?.(json({}, { status: 401 }));
    await vi.waitFor(() => expect(cookies).toBe(2));
    answers.get("REFUSED")?.(json({}, { status: 429 }));
    await refused;
    const sent = doFetch.mock.calls.length;
    sendCookie(sessionResponse());
    await expect(expired).resolves.toMatchObject({
      message: expect.stringContaining("HTTP 429"),
    });
    // No crumb and no options request after the refusal.
    expect(doFetch).toHaveBeenCalledTimes(sent);
  });

  it("pauses after HTTP 429 on the options request too", async () => {
    const doFetch = yahooFetch(() => json({}, { status: 429 }));
    const source = createYahooOptionsSource({ fetch: doFetch });
    for (const symbol of ["DEMO", "OTHER"])
      await expect(source.read(symbol)).rejects.toMatchObject({
        code: "UNAVAILABLE",
      });
    expect(doFetch).toHaveBeenCalledTimes(3);
  });

  it("reports network failures and timeouts as unavailable", async () => {
    const source = createYahooOptionsSource({
      fetch: async () => {
        throw new TypeError("network down");
      },
      timeoutMs: 5,
    });
    await expect(source.read("DEMO")).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: "Yahoo options request failed or timed out",
    });

    // Stalled / broken response body stream stays inside the timeout scope and maps to UNAVAILABLE
    const brokenBody = createYahooOptionsSource({
      fetch: yahooFetch(
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull() {
                return Promise.reject(new TypeError("stream aborted"));
              },
            }),
            { status: 200 }
          )
      ),
    });
    await expect(brokenBody.read("DEMO")).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: "Yahoo options request failed or timed out",
    });
  });
  it("starts one new session when a shared session start never settles", async () => {
    // A session start of a request whose workerd context ended stays pending, and its own
    // abort timers never fire. The first cookie fetch below ignores its signal to model it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let cookieCalls = 0;
      let failStuck: (error: Error) => void = () => undefined;
      const doFetch = vi.fn<YahooFetch>(async (url) => {
        if (new URL(url).hostname === "fc.yahoo.com") {
          cookieCalls += 1;
          return cookieCalls === 1
            ? await new Promise<Response>((_resolve, reject) => {
                failStuck = reject;
              })
            : sessionResponse();
        }
        if (url.includes("/getcrumb"))
          return new Response("dummyCrumb2", { status: 200 });
        return json(fixture);
      });
      const source = createYahooOptionsSource({ fetch: doFetch });
      const reads = [source.read("DEMO"), source.read("DEMO")];
      let settled = false;
      void Promise.all(reads).then(() => {
        settled = true;
      });
      // Two fetch timeouts (10 s each) plus the 2 s margin.
      await vi.advanceTimersByTimeAsync(21_999);
      expect(settled).toBe(false);
      expect(cookieCalls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(Promise.all(reads)).resolves.toMatchObject([
        { symbol: "DEMO" },
        { symbol: "DEMO" },
      ]);
      // Both reads timed out together, and only one started a new session.
      expect(cookieCalls).toBe(2);
      // A late failure of the replaced start keeps the new session.
      failStuck(new TypeError("socket closed"));
      await vi.advanceTimersByTimeAsync(0);
      await source.read("DEMO");
      return expect(cookieCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses global fetch by default", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        String(input).startsWith("https://fc.yahoo.com")
          ? sessionResponse()
          : String(input).includes("getcrumb")
            ? new Response("c", { status: 200 })
            : json(fixture)
      );
    await expect(
      createYahooOptionsSource().read("DEMO")
    ).resolves.toMatchObject({ symbol: "DEMO" });
    spy.mockRestore();
  });
});

const snapshot: OptionsChainSnapshot = parseYahooOptions(fixture, "DEMO");

// Quant Data and IBKR values that differ from the Yahoo fixture (call 100: bid 1.3, ask 1.4,
// IV 0.28, open interest 2210; spot 100). Quant Data is the first source: spot 100.5.
const ibkrSnapshot: OptionsQuoteSnapshot = {
  asOf: "2026-11-04T19:59:58Z",
  expiries: ["2026-11-06", "2026-11-13", "2026-11-20"],
  expiry: "2026-11-06",
  quotes: [{ ask: 1.42, bid: 1.38, right: "call", strike: 100 }],
  spot: 100.2,
  warning: null,
};
const quantDataRow = {
  delta: 0.55,
  expiry: "2026-11-06",
  flow: { premium: 125_000, trades: 3, volume: 410 },
  iv: 0.31,
  openInterest: 2500,
  right: "call",
  strike: 100,
} as const;
const quantDataSnapshot: OptionsAnalyticsSnapshot = {
  expiries: ["2026-11-06", "2026-11-27"],
  flowFirstPageOnly: false,
  rows: [
    quantDataRow,
    // Another expiry, which only Quant Data lists.
    { ...quantDataRow, expiry: "2026-11-27", flow: null, iv: 0.4 },
  ],
  spot: 100.5,
  warning: null,
};
const HISTORY: DeployStatusConfig = {
  token: "h".repeat(43),
  url: "https://history.domain.test",
};
const QUANTDATA: QuantDataConfig = {
  apiKey: "not-a-real-key",
  baseUrl: "https://quantdata.domain.test",
};

// The vertex-history /option-chain body of the IBKR snapshot above.
const historyDocument = (overrides: Record<string, unknown> = {}) => ({
  cache: { ageSeconds: 0, hit: false, stale: false, ttlSeconds: 5 },
  count: 1,
  expirations: ["20261106", "20261113", "20261120"],
  expiry: "20261106",
  fetchedAt: "2026-11-04T19:59:58Z",
  quotes: [
    {
      ask: 1.42,
      bid: 1.38,
      dataType: "live",
      error: null,
      right: "C",
      strike: 100,
    },
  ],
  schema: "vertex-history-option-chain-v1",
  underlying: { dataType: "live", price: 100.2 },
  ...overrides,
});

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: NOW,
    expiresAt: new Date("2026-11-05T12:00:00.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: NOW,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: NOW,
  },
});

const apiFor = (
  requestSession: SafeAuthSession | null,
  configured: Readonly<{
    marketHistory?: DeployStatusConfig;
    quantData?: QuantDataConfig;
  }> = {},
  repositories = {} as unknown as Repositories
) => {
  const fetch = async (request: Request): Promise<Response> => {
    const denied = () =>
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
    const context = createApiContext(request, {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      operatorEmails: ["operator@domain.test"],
      repositories,
      requestId: "request-1",
      requireRole: async () => {
        throw denied();
      },
      requireSession: async () => {
        if (requestSession === null) throw denied();
        return requestSession;
      },
      ...configured,
    });
    return handleApiRequest(request, context);
  };
  return createApiClient({ baseUrl: "https://darkfactory.localhost", fetch });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: string
): Promise<void> => {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect(error).toMatchObject({ code });
};

const yahooFake = (
  read: OptionsChainSource["read"]
): { read: Mock<OptionsChainSource["read"]> } => ({ read: vi.fn(read) });
const ibkrFake = (
  read: OptionsQuoteSource["read"]
): { read: Mock<OptionsQuoteSource["read"]> } => ({ read: vi.fn(read) });
const quantDataFake = (
  read: OptionsAnalyticsSource["read"]
): { read: Mock<OptionsAnalyticsSource["read"]> } => ({ read: vi.fn(read) });
const nasdaqFake = (
  read: OptionsOpenInterestSource["read"]
): { read: Mock<OptionsOpenInterestSource["read"]> } => ({ read: vi.fn(read) });
const nasdaqOff = () =>
  nasdaqFake(async () => {
    throw new OptionsChainSourceOff("Nasdaq disabled in test");
  });

const operator = () => apiFor(session("operator"));
const atmCall = (chain: OptionsChainOutput) =>
  chain.rows.find((row) => row.strike === 100)?.call;

describe("optionsChain procedures", () => {
  it("are operator-only and validate input", async () => {
    const source = yahooFake(async () => snapshot);
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    await expectCode(
      apiFor(null).optionsChain.expiries({ symbol: "DEMO" }),
      "UNAUTHORIZED"
    );
    await expectCode(
      apiFor(session("outsider")).optionsChain.chain({ symbol: "DEMO" }),
      "FORBIDDEN"
    );
    await expectCode(
      operator().optionsChain.chain({ expiry: "2026-13-40", symbol: "DEMO" }),
      "BAD_REQUEST"
    );
    await expectCode(
      operator().optionsChain.expiries({ symbol: "1BAD" }),
      "BAD_REQUEST"
    );
    expect(source.read).not.toHaveBeenCalled();
  });

  it("lists expiries and returns the nearest chain from one cached read", async () => {
    const source = yahooFake(async () => snapshot);
    let now = NOW;
    setOptionsChainForTesting({
      nasdaq: nasdaqOff(),
      now: () => now,
      yahoo: source,
    });
    const api = operator();
    const listed = await api.optionsChain.expiries({ symbol: "demo" });
    expect(listed.expiries[0]).toEqual({ date: "2026-11-06", dte: 2 });
    expect(listed).not.toHaveProperty("rows");
    expect(listed).toMatchObject({
      expiriesSources: ["yahoo"],
      sources: [
        { source: "quantdata", status: "off" },
        { source: "ibkr", status: "off" },
        { message: null, source: "yahoo", status: "used" },
        {
          message: "Not asked: endpoint does not display open interest",
          source: "nasdaq",
          status: "off",
        },
      ],
      spot: 100,
      spotSource: "yahoo",
    });
    const chain = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(chain.expiry).toBe("2026-11-06");
    expect(chain.rows).toHaveLength(5);
    expect(chain.sources.slice(0, 3)).toEqual(listed.sources.slice(0, 3));
    expect(chain.sources[3]).toMatchObject({ source: "nasdaq", status: "off" });
    expect(source.read).toHaveBeenCalledTimes(1);
    expect(source.read).toHaveBeenCalledWith("DEMO", undefined);
    now = new Date(NOW.getTime() + 61_000);
    await api.optionsChain.chain({ symbol: "DEMO" });
    expect(source.read).toHaveBeenCalledTimes(2);
  });

  it("sends model prices with the chain, computed once per cached read", async () => {
    const strikes = Array.from({ length: 15 }, (_, index) => 86 + 2 * index);
    const template = snapshot.calls[0] as OptionsChainSnapshot["calls"][number];
    // Parity holds on a forward of 100, with a time value that falls away from it.
    const quotes = (sign: 1 | -1) =>
      strikes.map((strike) => {
        const price =
          Math.max(0, sign * (100 - strike)) +
          3 * Math.exp(-(((strike - 100) / 12) ** 2));
        return {
          ...template,
          ask: price + 0.02,
          bid: price - 0.02,
          contractSymbol: `DEMO${sign}${strike}`,
          lastTradeAt: NOW.toISOString(),
          strike,
        };
      });
    const wide = {
      ...snapshot,
      calls: quotes(1),
      expiries: ["2026-11-20"],
      expiry: "2026-11-20",
      puts: quotes(-1),
    };
    let now = NOW;
    setOptionsChainForTesting({
      now: () => now,
      yahoo: yahooFake(async () => wide),
    });
    const api = operator();
    const first = await api.optionsChain.chain({ symbol: "DEMO" });
    const model = atmCall(first)?.model;
    expect(model?.price).toBeGreaterThan(2);
    expect(model?.gap).toBeCloseTo((model?.price ?? 0) - 3, 9);
    now = new Date(NOW.getTime() + 30_000);
    const second = await api.optionsChain.chain({ symbol: "DEMO" });
    // The same numbers although the time to expiry is shorter.
    expect(atmCall(second)?.model).toEqual(model);
  });

  it("returns a selected expiry and refuses one that is not listed", async () => {
    const source = yahooFake(async (_symbol, expiry) => ({
      ...snapshot,
      expiry: expiry === "2026-11-20" ? "2026-11-20" : "2026-11-06",
    }));
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    const api = operator();
    await expect(
      api.optionsChain.chain({ expiry: "2026-11-20", symbol: "DEMO" })
    ).resolves.toMatchObject({ dte: 16, expiry: "2026-11-20" });
    await expectCode(
      api.optionsChain.chain({ expiry: "2026-11-27", symbol: "DEMO" }),
      "NOT_FOUND"
    );
    // The answer for the unlisted expiry is cached like any other.
    await expectCode(
      api.optionsChain.chain({ expiry: "2026-11-27", symbol: "DEMO" }),
      "NOT_FOUND"
    );
    expect(source.read).toHaveBeenCalledTimes(2);
    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => ({ ...snapshot, expiry: null })),
    });
    await expectCode(
      operator().optionsChain.chain({ symbol: "NOOPT" }),
      "NOT_FOUND"
    );
    // The quote fields of a symbol without options are still served.
    await expect(
      operator().optionsChain.expiries({ symbol: "NOOPT" })
    ).resolves.toMatchObject({ spot: 100, spotSource: "yahoo" });
  });

  it("moves past an expiry that closed today and explains a closed expiry", async () => {
    const afterClose = new Date("2026-11-06T22:00:00.000Z");
    const source = yahooFake(async (_symbol, expiry) => ({
      ...snapshot,
      expiry: expiry ?? "2026-11-06",
    }));
    setOptionsChainForTesting({ now: () => afterClose, yahoo: source });
    const api = operator();
    const nearest = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(source.read).toHaveBeenLastCalledWith("DEMO", "2026-11-20");
    expect(nearest.expiry).toBe("2026-11-20");
    expect(nearest.expiries.map((item) => item.date)).not.toContain(
      "2026-11-06"
    );
    const closed = await api.optionsChain.chain({
      expiry: "2026-11-06",
      symbol: "DEMO",
    });
    expect(closed.expiries[0]?.date).toBe("2026-11-06");
    expect(closed.notes.join(" ")).toContain("This expiry has closed");
    expect(
      closed.rows.every((row) => (row.call?.greeks ?? null) === null)
    ).toBe(true);
    // Nothing later is listed: the closed expiry stays.
    setOptionsChainForTesting({
      now: () => afterClose,
      yahoo: yahooFake(async () => ({
        ...snapshot,
        expiries: ["2026-11-06"],
        expiry: "2026-11-06",
      })),
    });
    const only = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(only.expiry).toBe("2026-11-06");
  });

  it("maps adapter failures and does not cache them", async () => {
    const source = yahooFake(async (symbol) => {
      if (symbol === "BAD")
        throw new OptionsChainSourceError(
          "UPSTREAM_ERROR",
          "Yahoo options returned HTTP 403"
        );
      if (symbol === "ODD") throw new Error("unexpected");
      throw new OptionsChainSourceError(
        "UNAVAILABLE",
        "Yahoo options returned HTTP 503"
      );
    });
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    const api = operator();
    await expectCode(
      api.optionsChain.chain({ symbol: "BAD" }),
      "UPSTREAM_ERROR"
    );
    // An error that is not a source error is a defect in the API, not a source outage.
    await expect(
      api.optionsChain.expiries({ symbol: "ODD" })
    ).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message:
        "Options chain request failed inside the API (unexpected error); retry, and report it if it repeats",
    });
    // Every throw site passes its own message; this is the contract's default text.
    expect(OPTIONS_CHAIN_ERRORS.UNAVAILABLE).toEqual({
      message: "Options data source request failed; retry",
      status: 503,
    });
    await expectCode(
      api.optionsChain.expiries({ symbol: "DOWN" }),
      "UNAVAILABLE"
    );
    await expectCode(
      api.optionsChain.expiries({ symbol: "DOWN" }),
      "UNAVAILABLE"
    );
    expect(source.read).toHaveBeenCalledTimes(4);
  });

  it("evicts the oldest cache entries past 200 and defaults to Yahoo", async () => {
    const source = yahooFake(async () => snapshot);
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    const api = operator();
    for (let index = 0; index < 202; index += 1)
      await api.optionsChain.expiries({ symbol: `S${index}` });
    await api.optionsChain.expiries({ symbol: "S0" });
    expect(source.read).toHaveBeenCalledTimes(203);
    setOptionsChainForTesting();
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new TypeError("offline");
    });
    await expectCode(
      api.optionsChain.expiries({ symbol: "DEMO" }),
      "UNAVAILABLE"
    );
    expect(spy).toHaveBeenCalled();
  });

  it("stops waiting for another request's chain read that never settles", async () => {
    // The first read models a read whose workerd request context ended: it stays pending.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let calls = 0;
      const source = yahooFake(async () => {
        calls += 1;
        return calls === 1
          ? await new Promise<OptionsChainSnapshot>(() => undefined)
          : snapshot;
      });
      setOptionsChainForTesting({ now: () => NOW, yahoo: source });
      const api = operator();
      void api.optionsChain.chain({ symbol: "DEMO" });
      await vi.advanceTimersByTimeAsync(0);
      const waiting = api.optionsChain.chain({ symbol: "DEMO" });
      const outcome = waiting.then(
        () => "answered",
        (error: unknown) => error
      );
      await vi.advanceTimersByTimeAsync(1);
      const second = api.optionsChain.chain({ symbol: "DEMO" });
      const secondOutcome = second.then(
        () => "answered",
        (error: unknown) => error
      );
      await vi.advanceTimersByTimeAsync(44_998);
      let settled = false;
      void outcome.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(outcome).resolves.toMatchObject({
        code: "UNAVAILABLE",
        message: "Options chain read did not finish in time; retry",
      });
      // A second waiter on the same read finds the entry already dropped.
      await vi.advanceTimersByTimeAsync(1);
      await expect(secondOutcome).resolves.toMatchObject({
        code: "UNAVAILABLE",
      });
      // The next read starts fresh.
      await expect(
        api.optionsChain.chain({ symbol: "DEMO" })
      ).resolves.toMatchObject({ expiry: "2026-11-06" });
      return expect(source.read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("optionsChain source fallback", () => {
  const yahoo = () => yahooFake(async () => snapshot);
  const yahooDown = () =>
    yahooFake(async () => {
      throw new OptionsChainSourceError(
        "UNAVAILABLE",
        "Yahoo options returned HTTP 503"
      );
    });

  describe("stored quotes", () => {
    const SNAPSHOT_AT = new Date("2026-11-04T19:00:00.000Z");
    const storedRead: OptionChainSnapshotReadResult = {
      availableDays: ["2026-11-04"],
      availableSnapshots: [],
      expiries: [
        {
          expiry: "2026-11-06",
          quoteCount: 1,
          quotes: [
            {
              ask: 1.6,
              bid: 1.5,
              iv: 0.3,
              last: null,
              openInterest: null,
              quoteSource: null,
              right: "call",
              source: "yahoo",
              strike: 100,
              volume: null,
            },
          ],
          source: "yahoo",
          spot: 100,
        },
      ],
      snapshotAt: SNAPSHOT_AT,
      tradingDay: "2026-11-04",
      underlying: "DEMO",
    };
    const storeFake = (
      read: OptionChainSnapshotsRepository["readSnapshot"]
    ) => ({
      ingestSnapshot: vi.fn(),
      readOpenInterest: vi.fn(async () => []),
      readSnapshot: vi.fn(read),
    });
    const withStore = (optionChainSnapshots?: OptionChainSnapshotsRepository) =>
      apiFor(session("operator"), {}, {
        optionChainSnapshots,
      } as unknown as Repositories);
    const quantData = () => quantDataFake(async () => quantDataSnapshot);
    const input = { quoteFallback: "stored", symbol: "DEMO" } as const;

    it("fills bid and ask with their age when Yahoo refuses, read once per cached chain", async () => {
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => NOW,
        quantData: quantData(),
        yahoo: yahooDown(),
      });
      const store = storeFake(async () => storedRead);
      const api = withStore(store);
      const chain = await api.optionsChain.chain(input);
      expect(atmCall(chain)).toMatchObject({
        ask: 1.6,
        bid: 1.5,
        sources: { iv: "quantdata", quote: "stored" },
      });
      expect(chain.storedQuotes).toMatchObject({
        quoteCount: 1,
        snapshotAt: "2026-11-04T19:00:00.000Z",
        source: "yahoo",
      });
      expect(chain.storedQuotes?.message).toContain("60 min old");
      expect(chain.sources[2]).toMatchObject({ status: "failed" });
      expect(await api.optionsChain.chain(input)).toEqual(chain);
      expect(store.readSnapshot).toHaveBeenCalledTimes(1);
      expect(store.readSnapshot).toHaveBeenCalledWith({
        expiry: "2026-11-06",
        underlying: "DEMO",
      });
      // The snapshot collector does not ask for past quotes, so it never stores one again.
      const plain = await api.optionsChain.chain({ symbol: "DEMO" });
      expect(atmCall(plain)).toMatchObject({
        ask: null,
        bid: null,
        sources: { quote: null },
      });
      expect(plain).not.toHaveProperty("storedQuotes");
    });

    // 17:00 New York, after the session that the snapshot belongs to.
    const EVENING = new Date("2026-11-04T22:00:00.000Z");
    const ibkrRead = (at: Date): OptionChainSnapshotReadResult => ({
      ...storedRead,
      expiries: storedRead.expiries.map((item) => ({
        ...item,
        quotes: item.quotes.map((quote) => ({
          ...quote,
          quoteSource: "ibkr",
        })),
      })),
      snapshotAt: at,
    });

    it("shows stored IBKR quotes of the last session before Yahoo's while the market is closed", async () => {
      let now = EVENING;
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => now,
        yahoo: yahoo(),
      });
      const store = storeFake(async () => ibkrRead(SNAPSHOT_AT));
      const api = withStore(store);
      const chain = await api.optionsChain.chain(input);
      expect(atmCall(chain)).toMatchObject({
        ask: 1.6,
        bid: 1.5,
        sources: { quote: "stored" },
      });
      expect(chain.storedQuotes).toMatchObject({
        quoteCount: 1,
        source: "ibkr",
      });
      expect(chain.rows.some(({ put }) => put?.sources.quote === "yahoo")).toBe(
        true
      );
      await api.optionsChain.chain(input);
      expect(store.readSnapshot).toHaveBeenCalledTimes(1);
      // The collector does not ask for them, and in the session Yahoo's newer quote wins.
      const plain = await api.optionsChain.chain({ symbol: "DEMO" });
      expect(atmCall(plain)?.sources.quote).toBe("yahoo");
      now = new Date("2026-11-05T15:00:00.000Z");
      const open = await api.optionsChain.chain(input);
      expect(atmCall(open)?.sources.quote).toBe("yahoo");
      expect(open).not.toHaveProperty("storedQuotes");
      expect(store.readSnapshot).toHaveBeenCalledTimes(1);
    });

    const closingInput = { quoteFallback: "closing", symbol: "DEMO" } as const;
    const DAY = "2026-11-04";
    const closingData = (
      overrides: Partial<OptionsClosingSnapshot> = {}
    ): OptionsClosingSnapshot => ({
      complete: true,
      expiry: "2026-11-06",
      quotes: [{ ask: 1.9, bid: 1.8, right: "call", strike: 100 }],
      ...overrides,
    });
    const closingFake = (read: OptionsClosingQuoteSource["read"]) => ({
      read: vi.fn(read),
    });

    it("shows IBKR's closing quotes first, only when they are asked for", async () => {
      let now = EVENING;
      const closing = closingFake(async () => closingData());
      setOptionsChainForTesting({
        closing,
        nasdaq: nasdaqOff(),
        now: () => now,
        yahoo: yahoo(),
      });
      const api = withStore(storeFake(async () => ibkrRead(SNAPSHOT_AT)));
      // "stored" does not wait for IBKR: it says that closing quotes can be asked for.
      const first = await api.optionsChain.chain(input);
      expect(atmCall(first)?.sources.quote).toBe("stored");
      expect(first.closingQuotes).toMatchObject({
        pending: true,
        quoteCount: 0,
        sessionDate: DAY,
      });
      expect(first).toHaveProperty("storedQuotes");
      expect(closing.read).not.toHaveBeenCalled();
      const chain = await api.optionsChain.chain(closingInput);
      expect(atmCall(chain)).toMatchObject({
        ask: 1.9,
        bid: 1.8,
        sources: { quote: "closing" },
      });
      expect(chain.closingQuotes).toMatchObject({
        pending: false,
        quoteCount: 1,
        sessionDate: DAY,
      });
      // No contract shows a stored quote now, so nothing explains them.
      expect(chain).not.toHaveProperty("storedQuotes");
      expect(closing.read).toHaveBeenCalledWith("DEMO", "2026-11-06");
      // The collector, the expected move, the spread and an open session never see them.
      const plain = await api.optionsChain.chain({ symbol: "DEMO" });
      expect(atmCall(plain)?.sources.quote).toBe("yahoo");
      expect(plain).not.toHaveProperty("closingQuotes");
      const move = await api.optionsChain.expectedMove({ symbol: "DEMO" });
      expect(move.expiry).toBe(chain.expiry);
      const spread = await api.optionsChain.spread({
        expiry: "2026-11-06",
        longStrike: 100,
        right: "call",
        shortStrike: 105,
        symbol: "DEMO",
      });
      expect(JSON.stringify([move, spread])).not.toContain("closing");
      now = new Date("2026-11-05T15:00:00.000Z");
      const open = await api.optionsChain.chain(closingInput);
      expect(open).not.toHaveProperty("closingQuotes");
      expect(atmCall(open)?.sources.quote).toBe("yahoo");
      expect(closing.read).toHaveBeenCalledTimes(1);
    });

    it("shows quotes from before the open with their time, and asks again after a minute", async () => {
      // Wednesday 16:03 New York time, after the close, then Thursday 09:00 and 09:02.
      let now = new Date("2026-11-04T21:03:00.000Z");
      const closing = closingFake(async () =>
        closingData({
          complete: false,
          offHoursAt: now.toISOString(),
          quotes: [86, 90, 94, 98, 100, 102, 106, 110].flatMap((strike) =>
            (["call", "put"] as const).map((right) => {
              const price = Math.max(
                0.5,
                right === "call" ? 100 - strike : strike - 100
              );
              return { ask: price + 0.02, bid: price - 0.02, right, strike };
            })
          ),
        })
      );
      setOptionsChainForTesting({
        closing,
        nasdaq: nasdaqOff(),
        now: () => now,
        yahoo: yahoo(),
      });
      const api = withStore(storeFake(async () => ibkrRead(SNAPSHOT_AT)));
      for (const [time, text, reads] of [
        ["2026-11-04T21:03:00.000Z", "2026-11-04 16:03", 1],
        ["2026-11-05T14:00:00.000Z", "2026-11-05 09:00", 2],
        ["2026-11-05T14:00:30.000Z", "2026-11-05 09:00", 2],
        ["2026-11-05T14:02:00.000Z", "2026-11-05 09:02", 3],
      ] as const) {
        now = new Date(time);
        const chain = await api.optionsChain.chain(closingInput);
        expect(atmCall(chain)?.sources.quote, time).toBe("offHours");
        expect(chain.closingQuotes?.message, time).toContain(
          `${text} New York time`
        );
        expect(chain.closingQuotes?.pending).toBe(false);
        expect(closing.read, time).toHaveBeenCalledTimes(reads);
      }
      const move = await api.optionsChain.expectedMove({ symbol: "DEMO" });
      expect(JSON.stringify(move)).not.toContain("offHours");
    });

    it("keeps the closing quotes of the evening for the time before the open", async () => {
      let now = EVENING;
      let answer: Partial<OptionsClosingSnapshot> | Error = {};
      const closing = closingFake(async () => {
        if (answer instanceof Error) throw answer;
        return closingData({ complete: false, ...answer });
      });
      setOptionsChainForTesting({
        closing,
        ibkr: ibkrFake(async () => {
          if (now.toISOString() < "2026-11-06T14:30")
            throw new OptionsChainSourceOff("closed");
          return ibkrSnapshot;
        }),
        nasdaq: nasdaqOff(),
        now: () => now,
        yahoo: yahoo(),
      });
      const api = withStore();
      const at = async (time: string, next: typeof answer) => {
        now = new Date(time);
        answer = next;
        const contract = atmCall(await api.optionsChain.chain(closingInput));
        return [contract?.sources.quote, contract?.bid];
      };
      expect(await at(EVENING.toISOString(), {})).toEqual(["closing", 1.8]);
      // A later answer adds strikes and takes none away, also an empty and a failed one.
      const other = { ask: 9, bid: 8, right: "put", strike: 100 } as const;
      for (const [time, next] of [
        ["2026-11-05T09:00:00.000Z", { quotes: [other] }],
        ["2026-11-05T09:02:00.000Z", { quotes: [] }],
        [
          "2026-11-05T09:04:00.000Z",
          new OptionsChainSourceError("UNAVAILABLE", "IBKR is down"),
        ],
        ["2026-11-05T09:06:00.000Z", new OptionsChainSourceBusy("busy")],
        [
          "2026-11-05T14:00:00.000Z",
          { offHoursAt: "2026-11-05T14:00:00.000Z" },
        ],
      ] as const)
        expect(await at(time, next), time).toEqual(["closing", 1.8]);
      // The evening after: another session, nothing kept for it yet.
      const offHoursAt = "2026-11-05T21:03:00.000Z";
      expect(await at(offHoursAt, { offHoursAt })).toEqual(["offHours", 1.8]);
      expect(closing.read).toHaveBeenCalledTimes(7);
      expect(await at("2026-11-05T22:00:00.000Z", {})).toEqual([
        "closing",
        1.8,
      ]);
      // A read that ends after the next open: the page asks again for the live chain, whatever IBKR sent.
      for (const next of [closingData(), new Error("down")]) {
        closing.read.mockImplementation(async () => {
          now = new Date("2026-11-06T14:30:05.000Z");
          if (next instanceof Error) throw next;
          return next;
        });
        now = new Date("2026-11-06T14:29:55.000Z");
        const crossing = await api.optionsChain.chain(closingInput);
        expect(crossing.closingQuotes?.pending).toBe(true);
      }
      now = new Date("2026-11-06T14:30:10.000Z");
      const live = await api.optionsChain.chain(closingInput);
      expect(live).not.toHaveProperty("closingQuotes");
      expect(atmCall(live)?.sources.quote).toBe("ibkr");
    });

    it("reads them once for simultaneous requests and keeps a complete answer 15 minutes", async () => {
      let now = EVENING;
      let complete = true;
      const closing = closingFake(async () => closingData({ complete }));
      const start = () => {
        now = EVENING;
        closing.read.mockClear();
        setOptionsChainForTesting({
          closing,
          nasdaq: nasdaqOff(),
          now: () => now,
          yahoo: yahoo(),
        });
      };
      const api = withStore();
      const later = async (minutes: number) => {
        now = new Date(EVENING.getTime() + minutes * 60_000);
        const chain = await api.optionsChain.chain(closingInput);
        expect(atmCall(chain)?.sources.quote).toBe("closing");
        return closing.read.mock.calls.length;
      };
      start();
      await Promise.all([
        api.optionsChain.chain(closingInput),
        api.optionsChain.chain(closingInput),
      ]);
      expect(await later(0)).toBe(1);
      expect(await later(14)).toBe(1);
      expect(await later(15)).toBe(2);
      // Strikes are missing: asked again after a minute.
      complete = false;
      start();
      expect(await later(0)).toBe(1);
      expect(await later(0.9)).toBe(1);
      expect(await later(1)).toBe(2);
    });

    it("computes their model price again when the dividend yield changes", async () => {
      const strikes = Array.from({ length: 15 }, (_, index) => 86 + 2 * index);
      const expiry = "2026-11-20";
      const contracts = strikes.flatMap((strike) =>
        (["call", "put"] as const).map((right) => ({ right, strike }))
      );
      let now = EVENING;
      let dividendYield: number | null = null;
      setOptionsChainForTesting({
        closing: closingFake(async () =>
          closingData({
            expiry,
            quotes: contracts.map(({ right, strike }) => {
              const price =
                Math.max(0, right === "call" ? 100 - strike : strike - 100) +
                3 * Math.exp(-(((strike - 100) / 12) ** 2));
              return { ask: price + 0.02, bid: price - 0.02, right, strike };
            }),
          })
        ),
        nasdaq: nasdaqOff(),
        now: () => now,
        quantData: quantDataFake(async () => ({
          ...quantDataSnapshot,
          expiries: [expiry],
          rows: contracts.map((contract) => ({
            ...quantDataRow,
            ...contract,
            expiry,
          })),
        })),
        yahoo: yahooFake(async () => ({
          ...snapshot,
          calls: [],
          dividendYield,
          expiry,
          puts: [],
        })),
      });
      const api = withStore();
      const models = async () => {
        const chain = await api.optionsChain.chain({ ...closingInput, expiry });
        expect(chain.closingQuotes?.quoteCount).toBe(30);
        return chain.rows.map(({ put }) => put?.model?.price);
      };
      const first = await models();
      expect(first[7]).toBeGreaterThan(2);
      expect(await models()).toEqual(first);
      now = new Date(EVENING.getTime() + 2 * 60_000);
      dividendYield = 0.3;
      expect(await models()).not.toEqual(first);
    });

    const listed = [95, 100, 105].flatMap((strike) =>
      (["call", "put"] as const).map((right) => ({ right, strike }))
    );
    const noQuantData = () =>
      quantDataFake(async () => ({
        ...quantDataSnapshot,
        expiries: [],
        rows: [],
      }));

    it("keeps the contracts that IBKR lists, also from an answer without quotes", async () => {
      let now = EVENING;
      let answer: Partial<OptionsClosingSnapshot> = { listed, quotes: [] };
      const closing = closingFake(async () => closingData(answer));
      const nasdaq = nasdaqOff();
      setOptionsChainForTesting({
        closing,
        nasdaq,
        now: () => now,
        quantData: quantData(),
        yahoo: yahooDown(),
      });
      const api = withStore();
      const count = async (minutes: number) => {
        now = new Date(EVENING.getTime() + minutes * 60_000);
        const { rows } = await api.optionsChain.chain(closingInput);
        return [
          rows.flatMap(({ call, put }) => [call, put]).filter(Boolean).length,
          closing.read.mock.calls.length,
        ];
      };
      const all = listed.length;
      expect(await count(0)).toEqual([all, 1]);
      // Asked again after a minute, not on each view.
      expect(await count(0.5)).toEqual([all, 1]);
      // A shorter list takes no contract away, before and after the closing quotes came.
      answer = { listed: listed.slice(2) };
      expect(await count(1)).toEqual([all, 2]);
      answer = { listed: listed.slice(0, 1), quotes: [] };
      expect(await count(17)).toEqual([all, 3]);
      const chain = await api.optionsChain.chain(closingInput);
      expect(atmCall(chain)?.sources.quote).toBe("closing");
      // The contracts that IBKR adds have no Quant Data open interest.
      expect(nasdaq.read).toHaveBeenCalled();
    });

    it("shows IBKR's contracts when no other source has a chain, for the requested or the nearest expiry", async () => {
      const closing = closingFake(async (_symbol, expiry) =>
        closingData({
          expiries: ["2026-11-06", "2026-11-13"],
          expiry: expiry ?? "2026-11-06",
          listed,
          quotes: [],
        })
      );
      setOptionsChainForTesting({
        closing,
        nasdaq: nasdaqOff(),
        now: () => EVENING,
        quantData: noQuantData(),
        yahoo: yahooDown(),
      });
      const api = withStore();
      for (const [request, expiry] of [
        [{ ...input, expiry: "2026-11-13" }, "2026-11-13"],
        [input, "2026-11-06"],
        [closingInput, "2026-11-06"],
      ] as const) {
        const chain = await api.optionsChain.chain(request);
        expect(chain.expiry).toBe(expiry);
        expect(chain.rows.map(({ strike }) => strike)).toEqual([95, 100, 105]);
        expect(chain.expiries.map(({ date }) => date)).toEqual([
          "2026-11-06",
          "2026-11-13",
        ]);
        expect(chain.closingQuotes?.pending).toBe(false);
        expect(chain.sources[2]).toMatchObject({ status: "failed" });
      }
      expect(closing.read.mock.calls).toEqual([
        ["DEMO", "2026-11-13"],
        ["DEMO", undefined],
      ]);
      // The collector and the other procedures do not ask for past quotes: they still get the failure.
      const failed = { code: "UNAVAILABLE", message: /HTTP 503/u };
      for (const call of [
        api.optionsChain.chain({ symbol: "DEMO" }),
        api.optionsChain.expiries({ symbol: "DEMO" }),
        api.optionsChain.expectedMove({ symbol: "DEMO" }),
      ])
        await expect(call).rejects.toMatchObject({
          ...failed,
          message: expect.stringMatching(failed.message),
        });
      expect(closing.read).toHaveBeenCalledTimes(2);
    });

    it("keeps IBKR's list while IBKR is busy, and never mixes two nearest expiries", async () => {
      // The day after Thanksgiving: the session ends at 13:00, IBKR ends the expiry at 16:00.
      let now = new Date("2026-11-27T22:00:00.000Z");
      let expiry = "2026-11-30";
      let error: Error | null = null;
      const closing = closingFake(async () => {
        if (error !== null) throw error;
        const strike = expiry === "2026-11-30" ? 100 : 105;
        return closingData({
          expiry,
          listed: [{ right: "call", strike }],
          quotes: [],
        });
      });
      setOptionsChainForTesting({
        closing,
        nasdaq: nasdaqOff(),
        now: () => now,
        quantData: noQuantData(),
        yahoo: yahooDown(),
      });
      const api = withStore();
      const shown = async (minutes: number) => {
        now = new Date(now.getTime() + minutes * 60_000);
        const chain = await api.optionsChain.chain(closingInput);
        return [
          chain.expiry,
          chain.rows.map(({ strike }) => strike),
          chain.closingQuotes?.pending,
        ];
      };
      expect(await shown(0)).toEqual(["2026-11-30", [100], false]);
      error = new OptionsChainSourceBusy("busy");
      expect(await shown(2)).toEqual(["2026-11-30", [100], true]);
      error = null;
      expiry = "2026-12-04";
      expect(await shown(2)).toEqual(["2026-12-04", [105], false]);
      // An expiry that has closed is not the nearest one.
      expiry = "2026-11-27";
      await expect(shown(2)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    });

    it("goes on to the next open expiry of IBKR, or else of the stored chain", async () => {
      // 13:30 on an early-close day: IBKR's nearest expiry is still that day.
      const now = new Date("2026-11-27T18:30:00.000Z");
      let error: Error | null = null;
      const closing = closingFake(async (_symbol, expiry) => {
        if (error !== null) throw error;
        return closingData({
          expiries: ["2026-11-27", "2026-12-04"],
          expiry: expiry ?? "2026-11-27",
          listed,
          quotes: [],
        });
      });
      const start = () =>
        setOptionsChainForTesting({
          closing,
          nasdaq: nasdaqOff(),
          now: () => now,
          quantData: noQuantData(),
          yahoo: yahooDown(),
        });
      start();
      const [first, asked] = [
        await withStore().optionsChain.chain(closingInput),
        await withStore().optionsChain.chain({
          ...closingInput,
          expiry: "2026-11-27",
        }),
      ];
      expect(first.expiry).toBe("2026-12-04");
      expect(first.rows).toHaveLength(3);
      // The closed one is still shown when the user asks for it.
      expect(asked.expiry).toBe("2026-11-27");
      error = new OptionsChainSourceBusy("busy");
      start();
      const store = storeFake(async () => ({
        ...storedRead,
        availableSnapshots: [
          {
            expiries: ["2026-11-27", "2026-12-11"],
            quoteCount: 1,
            snapshotAt: now,
            source: "yahoo",
            spot: 100,
            tradingDay: "2026-11-27",
          },
        ],
        expiries: storedRead.expiries.map((item) => ({
          ...item,
          expiry: "2026-12-11",
        })),
        snapshotAt: now,
      }));
      closing.read.mockClear();
      for (const request of [input, closingInput]) {
        const chain = await withStore(store).optionsChain.chain(request);
        expect(chain.expiry).toBe("2026-12-11");
        expect(atmCall(chain)?.sources.quote).toBe("stored");
        expect(chain.closingQuotes?.pending).toBe(true);
      }
      // One wait for IBKR per request.
      expect(closing.read).toHaveBeenCalledTimes(2);
      // A failure is not asked again and says why.
      error = new OptionsChainSourceError("UNAVAILABLE", "IBKR is down");
      const { closingQuotes, expiry } =
        await withStore(store).optionsChain.chain(closingInput);
      expect(expiry).toBe("2026-12-11");
      expect(closingQuotes?.pending).toBe(false);
      expect(closingQuotes?.message).toContain("IBKR is down");
      const old = storeFake(async () => {
        const read = await store.readSnapshot({ underlying: "DEMO" });
        return {
          ...read,
          availableSnapshots: read.availableSnapshots.map((run) => ({
            ...run,
            snapshotAt: new Date("2026-11-20T18:30:00.000Z"),
          })),
        };
      });
      await expect(
        withStore(old).optionsChain.chain(input)
      ).rejects.toMatchObject({ code: "UNAVAILABLE" });
      const broken = storeFake(async () => {
        throw new Error("database down");
      });
      await expect(
        withStore(broken).optionsChain.chain(input)
      ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    });

    it("asks a complete evening answer again only after 15 minutes, whatever came later", async () => {
      let now = EVENING;
      let answer: Partial<OptionsClosingSnapshot> = {};
      const closing = closingFake(async () => closingData(answer));
      setOptionsChainForTesting({
        closing,
        nasdaq: nasdaqOff(),
        now: () => now,
        yahoo: yahoo(),
      });
      const reads = async (minutes: number) => {
        now = new Date(EVENING.getTime() + minutes * 60_000);
        await withStore().optionsChain.chain(closingInput);
        return closing.read.mock.calls.length;
      };
      expect(await reads(0)).toBe(1);
      // Before the open: a part of the rows, off-hours.
      answer = { complete: false, offHoursAt: "2026-11-05T14:00:00.000Z" };
      expect(await reads(960)).toBe(2);
      expect(await reads(970)).toBe(2);
      expect(await reads(976)).toBe(3);
    });

    it("does not ask Nasdaq when Yahoo lists the chain and Quant Data has each open interest", async () => {
      const nasdaq = nasdaqOff();
      setOptionsChainForTesting({
        nasdaq,
        now: () => NOW,
        quantData: quantData(),
        yahoo: yahooFake(async () => ({
          ...snapshot,
          calls: snapshot.calls.filter(({ strike }) => strike === 100),
          puts: [],
        })),
      });
      await withStore().optionsChain.chain(input);
      expect(nasdaq.read).not.toHaveBeenCalled();
    });

    it("fails as before when the past sources have no contract either", async () => {
      const closing = closingFake(async () => {
        throw new OptionsChainSourceBusy("busy");
      });
      const start = (yahooSource = yahooDown()) =>
        setOptionsChainForTesting({
          closing,
          nasdaq: nasdaqOff(),
          now: () => EVENING,
          quantData: noQuantData(),
          yahoo: yahooSource,
        });
      start();
      const requested = { ...input, expiry: "2026-11-06" } as const;
      for (const request of [input, requested])
        await expect(
          withStore().optionsChain.chain(request)
        ).rejects.toMatchObject({
          code: "UNAVAILABLE",
          message: "Yahoo options returned HTTP 503",
        });
      expect(closing.read).toHaveBeenCalledTimes(2);
      // Stored contracts are shown at once, and the page can ask IBKR next.
      const store = storeFake(async () => storedRead);
      const chain = await withStore(store).optionsChain.chain(requested);
      expect(atmCall(chain)?.sources.quote).toBe("stored");
      expect(chain.closingQuotes?.pending).toBe(true);
      expect(store.readSnapshot).toHaveBeenCalledTimes(1);
      expect(closing.read).toHaveBeenCalledTimes(2);
      // Yahoo answers that there is no such chain: IBKR is not asked.
      start(
        yahooFake(async () => {
          throw new OptionsChainSourceError("NOT_FOUND", "No such symbol");
        })
      );
      await expect(withStore().optionsChain.chain(input)).rejects.toMatchObject(
        { code: "NOT_FOUND" }
      );
      expect(closing.read).toHaveBeenCalledTimes(2);
    });

    it("says why there are none, keeps the other quotes and asks again the next time", async () => {
      const reads: OptionsClosingQuoteSource["read"][] = [
        async () => {
          throw new OptionsChainSourceBusy("IBKR option quotes are busy");
        },
        async () => {
          throw new OptionsChainSourceError("UNAVAILABLE", "IBKR is down");
        },
        async () => {
          throw new Error("secret detail");
        },
        async () => closingData({ expiry: "2026-11-13" }),
        async () => closingData({ quotes: [] }),
      ];
      const closing = closingFake((...args) =>
        (reads.shift() as OptionsClosingQuoteSource["read"])(...args)
      );
      setOptionsChainForTesting({
        closing,
        nasdaq: nasdaqOff(),
        now: () => EVENING,
        yahoo: yahoo(),
      });
      const api = withStore();
      const answers: [boolean | undefined, string | undefined][] = [];
      for (let index = 0; index < 5; index += 1) {
        const chain = await api.optionsChain.chain(closingInput);
        expect(atmCall(chain)?.sources.quote).toBe("yahoo");
        expect(chain.closingQuotes?.quoteCount).toBe(0);
        answers.push([
          chain.closingQuotes?.pending,
          chain.closingQuotes?.message.split("04 session ")[1],
        ]);
      }
      expect(answers).toEqual([
        [true, "are loading."],
        [false, "did not arrive: IBKR is down."],
        [false, "did not arrive: IBKR request failed."],
        [false, "did not arrive: IBKR answered for another expiry."],
        [false, "for this expiry."],
      ]);
      expect(closing.read).toHaveBeenCalledTimes(5);
    });

    it("gives up on a shared read that does not end, and the next request starts a new one", async () => {
      vi.useFakeTimers();
      try {
        let fail = (_error: Error): void => undefined;
        const closing = closingFake(
          () =>
            new Promise((_resolve, reject) => {
              fail = reject;
            })
        );
        setOptionsChainForTesting({
          closing,
          nasdaq: nasdaqOff(),
          now: () => EVENING,
          yahoo: yahoo(),
        });
        const api = withStore();
        const started = api.optionsChain.chain(closingInput);
        await vi.advanceTimersByTimeAsync(10);
        const waiting = [1, 2].map(() => api.optionsChain.chain(closingInput));
        await vi.advanceTimersByTimeAsync(17_100);
        for (const chain of await Promise.all(waiting))
          expect(chain.closingQuotes?.pending).toBe(true);
        let answer = (_data: OptionsClosingSnapshot): void => undefined;
        closing.read.mockImplementation(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            })
        );
        const fresh = api.optionsChain.chain(closingInput);
        await vi.advanceTimersByTimeAsync(10);
        // The late failure of the first read does not drop the new one.
        fail(new Error("late"));
        await vi.advanceTimersByTimeAsync(10);
        await started;
        answer(closingData());
        await vi.advanceTimersByTimeAsync(10);
        expect((await fresh).closingQuotes?.quoteCount).toBe(1);
        const again = api.optionsChain.chain(closingInput);
        await vi.advanceTimersByTimeAsync(10);
        expect((await again).closingQuotes?.quoteCount).toBe(1);
        expect(closing.read).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("reads them from the history service, and offers none without it or for other symbols", async () => {
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => EVENING,
        yahoo: yahoo(),
      });
      const urls: string[] = [];
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (url) => {
          urls.push(String(url));
          return json(
            historyDocument({
              complete: true,
              quotes: [
                {
                  ask: 1.9,
                  bid: 1.8,
                  dataType: "frozen",
                  error: null,
                  right: "C",
                  strike: 100,
                },
              ],
            })
          );
        });
      const configured = apiFor(session("operator"), {
        marketHistory: HISTORY,
      });
      const chain = await configured.optionsChain.chain(closingInput);
      spy.mockRestore();
      expect(atmCall(chain)).toMatchObject({
        ask: 1.9,
        bid: 1.8,
        sources: { quote: "closing" },
      });
      expect(urls).toEqual([
        "https://history.domain.test/option-chain?strikes=60&symbol=DEMO&expiry=20261106&dataType=frozen",
      ]);
      for (const [api, symbol] of [
        [withStore(), "DEMO"],
        [configured, "BRK.B1"],
      ] as const)
        expect(
          await api.optionsChain.chain({ ...closingInput, symbol })
        ).not.toHaveProperty("closingQuotes");
    });

    it("keeps at most 200 closing answers", async () => {
      const closing = closingFake(async () => closingData());
      setOptionsChainForTesting({
        closing,
        nasdaq: nasdaqOff(),
        now: () => EVENING,
        yahoo: yahoo(),
      });
      const api = withStore();
      const symbols = Array.from(
        { length: 201 },
        (_, index) =>
          `D${String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26))}`
      );
      for (const symbol of symbols)
        await api.optionsChain.chain({ ...closingInput, symbol });
      await api.optionsChain.chain({ ...closingInput, symbol: "DHS" });
      expect(closing.read).toHaveBeenCalledTimes(201);
      await api.optionsChain.chain({ ...closingInput, symbol: "DAA" });
      expect(closing.read).toHaveBeenCalledTimes(202);
    });

    it("looks for IBKR quotes in the older runs of the session, and keeps Yahoo's without them", async () => {
      const earlier = new Date("2026-11-04T17:30:00.000Z");
      const dayBefore = new Date("2026-11-03T20:30:00.000Z");
      const run = (snapshotAt: Date) => ({
        expiries: ["2026-11-06"],
        quoteCount: 1,
        snapshotAt,
        source: "yahoo",
        spot: 100,
        tradingDay: "2026-11-04",
      });
      const quoteOf = async (
        runs: readonly Date[],
        readOlder: (at: Date) => OptionChainSnapshotReadResult
      ) => {
        setOptionsChainForTesting({
          nasdaq: nasdaqOff(),
          now: () => EVENING,
          yahoo: yahoo(),
        });
        const store = storeFake(async ({ snapshotAt }) =>
          snapshotAt === undefined
            ? { ...storedRead, availableSnapshots: runs.map(run) }
            : readOlder(snapshotAt)
        );
        const chain = await withStore(store).optionsChain.chain(input);
        return [
          atmCall(chain)?.sources.quote,
          chain.storedQuotes?.snapshotAt,
          store.readSnapshot.mock.calls.length,
        ];
      };
      expect(
        await quoteOf([SNAPSHOT_AT, earlier, dayBefore], ibkrRead)
      ).toEqual(["stored", earlier.toISOString(), 2]);
      // Only a run of an older session has them.
      expect(await quoteOf([SNAPSHOT_AT, dayBefore], ibkrRead)).toEqual([
        "yahoo",
        undefined,
        1,
      ]);
    });

    it("says nothing about stored quotes when Yahoo has quotes and none can be shown", async () => {
      const chainWith = async (store?: OptionChainSnapshotsRepository) => {
        setOptionsChainForTesting({
          nasdaq: nasdaqOff(),
          now: () => EVENING,
          yahoo: yahoo(),
        });
        const chain = await withStore(store).optionsChain.chain(input);
        expect(atmCall(chain)?.sources.quote).toBe("yahoo");
        return chain;
      };
      expect(await chainWith()).not.toHaveProperty("storedQuotes");
      const failing = storeFake(async () => {
        throw new Error("database down");
      });
      expect(await chainWith(failing)).not.toHaveProperty("storedQuotes");
      // The stored contract is not in the chain of today.
      const unlisted = ibkrRead(SNAPSHOT_AT);
      const store = storeFake(async () => ({
        ...unlisted,
        expiries: unlisted.expiries.map((item) => ({
          ...item,
          quotes: item.quotes.map((quote) => ({ ...quote, strike: 101 })),
        })),
      }));
      expect(await chainWith(store)).not.toHaveProperty("storedQuotes");
    });

    it("adds the model price and gap of the stored quotes", async () => {
      const strikes = Array.from({ length: 15 }, (_, index) => 86 + 2 * index);
      const expiry = "2026-11-20";
      const contracts = strikes.flatMap((strike) =>
        (["call", "put"] as const).map((right) => ({ right, strike }))
      );
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => NOW,
        quantData: quantDataFake(async () => ({
          ...quantDataSnapshot,
          expiries: [expiry],
          rows: contracts.map((contract) => ({
            ...quantDataRow,
            ...contract,
            expiry,
          })),
        })),
        yahoo: yahooDown(),
      });
      const [template] = storedRead.expiries[0]?.quotes ?? [];
      // Parity holds on a forward of 100, with a time value that falls away from it.
      const quotes = contracts.map(({ right, strike }) => {
        const price =
          Math.max(0, right === "call" ? 100 - strike : strike - 100) +
          3 * Math.exp(-(((strike - 100) / 12) ** 2));
        return {
          ...(template as NonNullable<typeof template>),
          ask: price + 0.02,
          bid: price - 0.02,
          right,
          strike,
        };
      });
      const store = storeFake(async () => ({
        ...storedRead,
        expiries: [
          { expiry, quoteCount: 30, quotes, source: "yahoo", spot: 100 },
        ],
      }));
      const api = withStore(store);
      const chain = await api.optionsChain.chain(input);
      const model = atmCall(chain)?.model;
      expect(atmCall(chain)?.sources.quote).toBe("stored");
      expect(model?.price).toBeGreaterThan(2);
      expect(model?.gap).toBeCloseTo((model?.price ?? 0) - 3, 9);
      expect(await api.optionsChain.chain(input)).toEqual(chain);
    });

    it("tries older snapshots when the newest has no usable quote", async () => {
      const runAt = (hours: number) =>
        new Date(SNAPSHOT_AT.getTime() - hours * 3_600_000);
      const availableSnapshots = [0, 3, 24, 27].map((hours) => ({
        expiries: ["2026-11-06"],
        quoteCount: 1,
        snapshotAt: runAt(hours),
        source: "yahoo",
        spot: 100,
        tradingDay: "2026-11-04",
      }));
      const bare = {
        ...storedRead,
        availableSnapshots,
        expiries: storedRead.expiries.map((item) => ({
          ...item,
          quotes: item.quotes.map((quote) => ({
            ...quote,
            ask: null,
            bid: null,
          })),
        })),
      };
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => NOW,
        quantData: quantData(),
        yahoo: yahooDown(),
      });
      // The run of 24 hours before is the newest with a quote.
      const store = storeFake(async ({ snapshotAt }) =>
        snapshotAt?.getTime() === runAt(24).getTime()
          ? { ...storedRead, availableSnapshots, snapshotAt }
          : { ...bare, snapshotAt: snapshotAt ?? SNAPSHOT_AT }
      );
      const chain = await withStore(store).optionsChain.chain(input);
      expect(atmCall(chain)?.sources.quote).toBe("stored");
      expect(chain.storedQuotes?.snapshotAt).toBe("2026-11-03T19:00:00.000Z");
      expect(store.readSnapshot).toHaveBeenCalledTimes(3);
      // None has one: the reason names the newest.
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => NOW,
        quantData: quantData(),
        yahoo: yahooDown(),
      });
      const none = storeFake(async ({ snapshotAt }) => ({
        ...bare,
        snapshotAt: snapshotAt ?? SNAPSHOT_AT,
      }));
      const empty = await withStore(none).optionsChain.chain(input);
      expect(empty.storedQuotes?.message).toContain(
        "The stored chain of 2026-11-04 14:00 New York time has none either."
      );
      expect(none.readSnapshot).toHaveBeenCalledTimes(4);
    });

    it("does not say stored quotes are shown when every contract has a live one", async () => {
      setOptionsChainForTesting({
        ibkr: ibkrFake(async () => ibkrSnapshot),
        nasdaq: nasdaqOff(),
        now: () => NOW,
        yahoo: yahooDown(),
      });
      const chain = await withStore(
        storeFake(async () => storedRead)
      ).optionsChain.chain(input);
      expect(atmCall(chain)?.sources.quote).toBe("ibkr");
      expect(chain.storedQuotes).toEqual({
        message:
          "Yahoo Finance gave no bid and ask for this expiry. No stored ones are shown: each listed contract has a live quote or is not in the stored chain.",
        quoteCount: 0,
        snapshotAt: "2026-11-04T19:00:00.000Z",
        source: null,
      });
    });

    it("does not read the store while Yahoo has quotes", async () => {
      setOptionsChainForTesting({ now: () => NOW, yahoo: yahoo() });
      const store = storeFake(async () => storedRead);
      const chain = await withStore(store).optionsChain.chain(input);
      expect(atmCall(chain)?.sources.quote).toBe("yahoo");
      expect(chain).not.toHaveProperty("storedQuotes");
      expect(store.readSnapshot).not.toHaveBeenCalled();
    });

    it("serves the chain with the reason when the store is missing, fails or is empty", async () => {
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => NOW,
        quantData: quantData(),
        yahoo: yahooDown(),
      });
      const messageOf = async (
        store?: OptionChainSnapshotsRepository
      ): Promise<string | undefined> => {
        const chain = await withStore(store).optionsChain.chain(input);
        expect(atmCall(chain)?.sources.quote).toBeNull();
        return chain.storedQuotes?.message;
      };
      const reason = "Yahoo Finance gave no bid and ask for this expiry.";
      expect(await messageOf()).toBe(
        `${reason} This server has no store of past chains.`
      );
      const failing = storeFake(async () => {
        throw new Error("connection string with a secret");
      });
      expect(await messageOf(failing)).toBe(
        `${reason} Reading the stored chain failed; retry.`
      );
      // A failure is not kept: the next request reads again.
      const empty = storeFake(async () => ({
        ...storedRead,
        expiries: [],
        snapshotAt: null,
      }));
      expect(await messageOf(empty)).toBe(
        `${reason} No stored chain of DEMO with an open expiry either.`
      );
      expect(empty.readSnapshot).toHaveBeenCalledTimes(1);
    });
  });

  it("IBKR live quote present: bid and ask are the IBKR values", async () => {
    const ibkr = ibkrFake(async () => ibkrSnapshot);
    setOptionsChainForTesting({ ibkr, now: () => NOW, yahoo: yahoo() });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(chain)).toMatchObject({
      ask: 1.42,
      bid: 1.38,
      sources: { quote: "ibkr" },
    });
    expect(chain.sources[1]).toEqual({
      message: null,
      source: "ibkr",
      status: "used",
    });
    // A contract without an IBKR quote keeps the Yahoo pair.
    expect(chain.rows[0]?.call).toMatchObject({
      ask: 10.4,
      bid: 10.1,
      sources: { quote: "yahoo" },
    });
    expect(ibkr.read).toHaveBeenCalledWith("DEMO", undefined);
    expect(chain.notes.join(" ")).toContain("IBKR live quotes for 1");
  });

  it("IBKR failed: bid and ask are the Yahoo values and the status says failed", async () => {
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => {
        throw new OptionsChainSourceError(
          "UNAVAILABLE",
          "IBKR option quotes request failed or timed out"
        );
      }),
      now: () => NOW,
      yahoo: yahoo(),
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(chain)).toMatchObject({
      ask: 1.4,
      bid: 1.3,
      sources: { quote: "yahoo" },
    });
    expect(chain.sources[1]).toEqual({
      message: "IBKR option quotes request failed or timed out",
      source: "ibkr",
      status: "failed",
    });
  });

  it("IBKR off (not configured): bid and ask are the Yahoo values and the status says off", async () => {
    setOptionsChainForTesting({ now: () => NOW, yahoo: yahoo() });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(chain)).toMatchObject({
      ask: 1.4,
      bid: 1.3,
      sources: { quote: "yahoo" },
    });
    expect(chain.sources[1]).toEqual({
      message: "IBKR history service is not configured",
      source: "ibkr",
      status: "off",
    });
  });

  it("IBKR outside the session: no IBKR request, Yahoo bid and ask, status off", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    // 17:00 New York: the regular session has closed.
    const evening = new Date("2026-11-04T22:00:00.000Z");
    setOptionsChainForTesting({
      nasdaq: nasdaqOff(),
      now: () => evening,
      yahoo: yahoo(),
    });
    const chain = await apiFor(session("operator"), {
      marketHistory: HISTORY,
    }).optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(chain)).toMatchObject({
      ask: 1.4,
      bid: 1.3,
      sources: { quote: "yahoo" },
    });
    expect(chain.sources[1]).toEqual({
      message:
        "IBKR live quotes are asked only during the US regular session (09:30 to 16:00 New York)",
      source: "ibkr",
      status: "off",
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("IBKR quote not live: bid and ask are the Yahoo values and the status says empty", async () => {
    const frozen = historyDocument({
      quotes: [{ ...historyDocument().quotes[0], dataType: "frozen" }],
      underlying: { dataType: "frozen", price: 100.2 },
    });
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => json(frozen));
    setOptionsChainForTesting({ now: () => NOW, yahoo: yahoo() });
    const chain = await apiFor(session("operator"), {
      marketHistory: HISTORY,
    }).optionsChain.chain({ symbol: "DEMO" });
    expect(String(spy.mock.calls[0]?.[0])).toBe(
      "https://history.domain.test/option-chain?strikes=60&symbol=DEMO"
    );
    expect(atmCall(chain)).toMatchObject({
      ask: 1.4,
      bid: 1.3,
      sources: { quote: "yahoo" },
    });
    expect(chain.sources[1]).toEqual({
      message: "IBKR answered without a live quote",
      source: "ibkr",
      status: "empty",
    });
    // Nothing of that answer is used: Yahoo also gives the spot and the expiry list.
    expect(chain).toMatchObject({
      expiriesSources: ["yahoo"],
      spot: 100,
      spotSource: "yahoo",
    });
  });

  it("IBKR stale copy: bid and ask are the Yahoo values and the status says empty with the reason", async () => {
    const stale = historyDocument({
      cache: { ageSeconds: 120, hit: true, stale: true, ttlSeconds: 5 },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json(stale));
    setOptionsChainForTesting({ now: () => NOW, yahoo: yahoo() });
    const chain = await apiFor(session("operator"), {
      marketHistory: HISTORY,
    }).optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(chain)?.sources.quote).toBe("yahoo");
    expect(chain.sources[1]).toEqual({
      message: "IBKR sent an old copy, not live quotes",
      source: "ibkr",
      status: "empty",
    });
    expect(chain.spotSource).toBe("yahoo");
  });

  it("Quant Data present: IV and delta are tagged quantdata, flow and open interest are set", async () => {
    const quantData = quantDataFake(async () => quantDataSnapshot);
    setOptionsChainForTesting({ now: () => NOW, quantData, yahoo: yahoo() });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    const call = atmCall(chain);
    expect(call).toMatchObject({
      flow: { premium: 125_000, trades: 3, volume: 410 },
      iv: 0.31,
      openInterest: 2500,
      sources: {
        delta: "quantdata",
        iv: "quantdata",
        openInterest: "quantdata",
        quote: "yahoo",
      },
    });
    expect(call?.greeks?.delta).toBe(0.55);
    expect(chain.sources[0]).toEqual({
      message: null,
      source: "quantdata",
      status: "used",
    });
    expect(quantData.read).toHaveBeenCalledWith("DEMO");
  });

  it("Quant Data off: IV and open interest are tagged yahoo and delta model", async () => {
    setOptionsChainForTesting({ now: () => NOW, yahoo: yahoo() });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    const call = atmCall(chain);
    expect(call).toMatchObject({
      flow: null,
      iv: 0.28,
      openInterest: 2210,
      sources: { delta: "model", iv: "yahoo", openInterest: "yahoo" },
    });
    expect(call?.greeks?.delta).not.toBe(0.55);
    expect(chain.sources[0]).toEqual({
      message: "Quant Data is not configured",
      source: "quantdata",
      status: "off",
    });
  });

  it("Quant Data failed: IV and open interest are tagged yahoo and delta model", async () => {
    setOptionsChainForTesting({
      now: () => NOW,
      quantData: quantDataFake(async () => {
        throw new OptionsChainSourceError(
          "UNAVAILABLE",
          "QuantData termStructure: HTTP 500."
        );
      }),
      yahoo: yahoo(),
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(chain)).toMatchObject({
      flow: null,
      iv: 0.28,
      openInterest: 2210,
      sources: { delta: "model", iv: "yahoo", openInterest: "yahoo" },
    });
    expect(chain.sources[0]).toEqual({
      message: "QuantData termStructure: HTTP 500.",
      source: "quantdata",
      status: "failed",
    });
  });

  it("bid and ask: Quant Data has none, so IBKR live quotes come first and Yahoo fills", async () => {
    const quantData = quantDataFake(async () => ({
      ...quantDataSnapshot,
      rows: [
        quantDataRow,
        // A contract only Quant Data knows.
        { ...quantDataRow, right: "put", strike: 120 },
      ],
    }));
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ibkrSnapshot),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      quantData,
      yahoo: yahoo(),
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    // Call 100: Quant Data has the row, the quote is the IBKR live pair.
    expect(atmCall(chain)).toMatchObject({
      ask: 1.42,
      bid: 1.38,
      sources: { iv: "quantdata", quote: "ibkr" },
    });
    // Call 90: no IBKR quote, Yahoo fills.
    expect(chain.rows[0]?.call).toMatchObject({
      ask: 10.4,
      bid: 10.1,
      sources: { quote: "yahoo" },
    });
    // Put 120: only Quant Data knows it, so it has no bid and ask.
    expect(chain.rows.at(-1)).toMatchObject({
      put: { ask: null, bid: null, iv: 0.31, sources: { quote: null } },
      strike: 120,
    });
    expect(chain.notes[0]).toContain(
      "Bid and ask: IBKR live quotes for 1, Yahoo Finance for 5 (of 7 contracts)."
    );
  });

  it("spot price: Quant Data, then IBKR, then Yahoo, with spotSource", async () => {
    const read = async (
      quantData: OptionsAnalyticsSnapshot | null,
      ibkr: OptionsQuoteSnapshot
    ) => {
      setOptionsChainForTesting({
        ibkr: ibkrFake(async () => ibkr),
        now: () => NOW,
        yahoo: yahoo(),
        ...(quantData === null
          ? {}
          : { quantData: quantDataFake(async () => quantData) }),
      });
      return await operator().optionsChain.chain({ symbol: "DEMO" });
    };
    // Quant Data sends no quote time.
    await expect(read(quantDataSnapshot, ibkrSnapshot)).resolves.toMatchObject({
      quoteTime: null,
      spot: 100.5,
      spotSource: "quantdata",
    });
    const noQuantDataSpot = { ...quantDataSnapshot, spot: null };
    await expect(read(noQuantDataSpot, ibkrSnapshot)).resolves.toMatchObject({
      quoteTime: "2026-11-04T19:59:58Z",
      spot: 100.2,
      spotSource: "ibkr",
    });
    // Quant Data off: IBKR is next.
    await expect(read(null, ibkrSnapshot)).resolves.toMatchObject({
      spot: 100.2,
      spotSource: "ibkr",
    });
    const noLiveSpot = { ...ibkrSnapshot, spot: null };
    await expect(read(noQuantDataSpot, noLiveSpot)).resolves.toMatchObject({
      quoteTime: "2026-11-04T20:00:00.000Z",
      spot: 100,
      spotSource: "yahoo",
    });
  });

  it("expiries: the union of the lists with expiriesSources in priority order", async () => {
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ibkrSnapshot),
      now: () => NOW,
      quantData: quantDataFake(async () => quantDataSnapshot),
      yahoo: yahoo(),
    });
    const api = operator();
    const listed = await api.optionsChain.expiries({ symbol: "DEMO" });
    expect(listed.expiriesSources).toEqual(["quantdata", "ibkr", "yahoo"]);
    // Quant Data: 11-06, 11-27. IBKR: 11-06, 11-13, 11-20. Yahoo: 11-06, 11-20, 12-18, 01-15.
    expect(listed.expiries.map((item) => item.date)).toEqual([
      "2026-11-06",
      "2026-11-13",
      "2026-11-20",
      "2026-11-27",
      "2026-12-18",
      "2027-01-15",
    ]);
    const chain = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(chain.expiriesSources).toEqual(listed.expiriesSources);
    expect(chain.expiries).toEqual(listed.expiries);
    expect(chain.notes[0]).toContain(
      "Expiry list: Quant Data, IBKR, Yahoo Finance."
    );
  });

  it("expiries: each source alone lists its own expiries", async () => {
    const down = <Read extends (...args: never[]) => Promise<unknown>>() =>
      (async () => {
        throw new OptionsChainSourceError("UNAVAILABLE", "Source is down");
      }) as unknown as Read;
    const listed = async (sources: {
      quantData?: OptionsAnalyticsSource["read"];
      ibkr?: OptionsQuoteSource["read"];
      yahoo?: OptionsChainSource["read"];
    }) => {
      setOptionsChainForTesting({
        ibkr: ibkrFake(sources.ibkr ?? down()),
        nasdaq: nasdaqOff(),
        now: () => NOW,
        quantData: quantDataFake(sources.quantData ?? down()),
        yahoo: yahooFake(sources.yahoo ?? down()),
      });
      const output = await operator().optionsChain.chain({ symbol: "DEMO" });
      return [output.expiriesSources, output.expiries.map((item) => item.date)];
    };
    await expect(
      listed({ quantData: async () => quantDataSnapshot })
    ).resolves.toEqual([["quantdata"], quantDataSnapshot.expiries]);
    await expect(listed({ ibkr: async () => ibkrSnapshot })).resolves.toEqual([
      ["ibkr"],
      ibkrSnapshot.expiries,
    ]);
    await expect(listed({ yahoo: async () => snapshot })).resolves.toEqual([
      ["yahoo"],
      snapshot.expiries,
    ]);
  });

  it("target expiry: Quant Data's first open expiry, then IBKR's, then Yahoo's", async () => {
    // Each source has a chain for another expiry: Quant Data 11-13, IBKR 11-20, Yahoo 11-06.
    const quantData = {
      ...quantDataSnapshot,
      // 11-03 has closed: the first open expiry with a row is 11-13.
      expiries: ["2026-11-03", "2026-11-13", "2026-11-27"],
      rows: [
        { ...quantDataRow, expiry: "2026-11-03" },
        { ...quantDataRow, expiry: "2026-11-13" },
        { ...quantDataRow, expiry: "2026-11-27" },
      ],
    };
    const shown = async (
      with_: Readonly<{ quantData: boolean; ibkr: boolean }>
    ) => {
      const source = yahooFake(async (_symbol, expiry) => ({
        ...snapshot,
        expiry: expiry ?? "2026-11-06",
      }));
      setOptionsChainForTesting({
        nasdaq: nasdaqOff(),
        now: () => NOW,
        yahoo: source,
        ...(with_.ibkr
          ? {
              ibkr: ibkrFake(async () => ({
                ...ibkrSnapshot,
                expiry: "2026-11-20",
              })),
            }
          : {}),
        ...(with_.quantData
          ? { quantData: quantDataFake(async () => quantData) }
          : {}),
      });
      const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
      return [chain.expiry, source.read.mock.calls.length];
    };
    // Quant Data's expiry wins. Yahoo does not list 11-13, so it is not read again.
    await expect(shown({ ibkr: true, quantData: true })).resolves.toEqual([
      "2026-11-13",
      1,
    ]);
    // Without Quant Data: IBKR's expiry, and Yahoo is read again for it.
    await expect(shown({ ibkr: true, quantData: false })).resolves.toEqual([
      "2026-11-20",
      2,
    ]);
    // Without both: Yahoo's own nearest expiry.
    await expect(shown({ ibkr: false, quantData: false })).resolves.toEqual([
      "2026-11-06",
      1,
    ]);
    // A Quant Data answer without an open expiry gives no candidate: IBKR is next.
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ({ ...ibkrSnapshot, expiry: "2026-11-20" })),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      quantData: quantDataFake(async () => ({
        ...quantData,
        expiries: ["2026-11-03"],
        rows: [{ ...quantDataRow, expiry: "2026-11-03" }],
      })),
      yahoo: yahoo(),
    });
    await expect(
      operator().optionsChain.chain({ symbol: "DEMO" })
    ).resolves.toMatchObject({ expiry: "2026-11-20" });
  });

  it("IBKR is read once: its quotes of another expiry than the target are ignored", async () => {
    const ibkr = ibkrFake(async () => ({
      ...ibkrSnapshot,
      expiry: "2026-11-20",
    }));
    setOptionsChainForTesting({
      ibkr,
      now: () => NOW,
      quantData: quantDataFake(async () => quantDataSnapshot),
      yahoo: yahoo(),
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    // The target is Quant Data's 11-06; the IBKR quote is for 11-20.
    expect(chain.expiry).toBe("2026-11-06");
    expect(atmCall(chain)).toMatchObject({
      ask: 1.4,
      bid: 1.3,
      sources: { iv: "quantdata", quote: "yahoo" },
    });
    expect(ibkr.read.mock.calls).toEqual([["DEMO", undefined]]);
    // Its expiry list is still part of the union.
    expect(chain.expiriesSources).toEqual(["quantdata", "ibkr", "yahoo"]);
  });

  it("Yahoo failing with IBKR up: the chain is still served", async () => {
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ibkrSnapshot),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      quantData: quantDataFake(async () => quantDataSnapshot),
      yahoo: yahooDown(),
    });
    const api = operator();
    const chain = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(chain).toMatchObject({
      currency: null,
      expiriesSources: ["quantdata", "ibkr"],
      expiry: "2026-11-06",
      sources: [
        { source: "quantdata", status: "used" },
        { source: "ibkr", status: "used" },
        {
          message: "Yahoo options returned HTTP 503",
          source: "yahoo",
          status: "failed",
        },
        { source: "nasdaq", status: "off" },
      ],
      spotSource: "quantdata",
    });
    expect(chain.rows).toEqual([
      {
        call: expect.objectContaining({
          ask: 1.42,
          bid: 1.38,
          contractSymbol: "DEMO261106C00100000",
          inTheMoney: true,
          last: null,
          openInterest: 2500,
          sources: {
            delta: "quantdata",
            iv: "quantdata",
            openInterest: "quantdata",
            quote: "ibkr",
          },
          volume: null,
        }) as unknown,
        put: null,
        strike: 100,
      },
    ]);
    await expect(
      api.optionsChain.expiries({ symbol: "DEMO" })
    ).resolves.toMatchObject({
      expiriesSources: ["quantdata", "ibkr"],
      spot: 100.5,
    });
    // An unexpected Yahoo error gets a fixed text, never the error's own.
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ibkrSnapshot),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      yahoo: yahooFake(async () => {
        throw new Error("https://internal.example/?crumb=secret");
      }),
    });
    const odd = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(odd.sources[2]).toEqual({
      message: "Yahoo Finance request failed",
      source: "yahoo",
      status: "failed",
    });
    expect(JSON.stringify(odd)).not.toContain("secret");
  });

  it("Quant Data alone serves the chain when IBKR and Yahoo both fail", async () => {
    const source = yahooDown();
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => {
        throw new OptionsChainSourceError(
          "UNAVAILABLE",
          "IBKR option quotes request failed or timed out"
        );
      }),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      quantData: quantDataFake(async () => quantDataSnapshot),
      yahoo: source,
    });
    const api = operator();
    const chain = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(chain).toMatchObject({
      currency: null,
      expiriesSources: ["quantdata"],
      expiry: "2026-11-06",
      sources: [
        { message: null, source: "quantdata", status: "used" },
        {
          message: "IBKR option quotes request failed or timed out",
          source: "ibkr",
          status: "failed",
        },
        {
          message: "Yahoo options returned HTTP 503",
          source: "yahoo",
          status: "failed",
        },
        { source: "nasdaq", status: "off" },
      ],
      spot: 100.5,
      spotSource: "quantdata",
    });
    expect(chain.expiries.map((item) => item.date)).toEqual(
      quantDataSnapshot.expiries
    );
    // IV, delta, open interest and flow from Quant Data; no quote, so the tags are null.
    expect(chain.rows).toHaveLength(1);
    const call = atmCall(chain);
    expect(call).toMatchObject({
      ask: null,
      bid: null,
      change: null,
      contractSymbol: "DEMO261106C00100000",
      flow: { premium: 125_000, trades: 3, volume: 410 },
      inTheMoney: true,
      iv: 0.31,
      last: null,
      lastTradeAt: null,
      openInterest: 2500,
      sources: {
        delta: "quantdata",
        iv: "quantdata",
        openInterest: "quantdata",
        quote: null,
      },
      volume: null,
    });
    expect(call?.greeks?.delta).toBe(0.55);
    expect(chain.notes[0]).toContain(
      "Bid and ask: no source (of 1 contracts)."
    );
    // A requested expiry that only Quant Data has is served the same way.
    const later = await api.optionsChain.chain({
      expiry: "2026-11-27",
      symbol: "DEMO",
    });
    expect(later).toMatchObject({ expiry: "2026-11-27" });
    expect(atmCall(later)).toMatchObject({
      iv: 0.4,
      sources: { iv: "quantdata", quote: null },
    });
    // The expiry list comes from the same cached read.
    await expect(
      api.optionsChain.expiries({ symbol: "DEMO" })
    ).resolves.toMatchObject({ expiriesSources: ["quantdata"], spot: 100.5 });
    expect(source.read).toHaveBeenCalledTimes(2);
  });

  it("Yahoo failing with Quant Data up and IBKR off: the chain is still served", async () => {
    setOptionsChainForTesting({
      nasdaq: nasdaqOff(),
      now: () => NOW,
      quantData: quantDataFake(async () => quantDataSnapshot),
      yahoo: yahooDown(),
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(chain.expiry).toBe("2026-11-06");
    expect(chain.sources.map((item) => item.status)).toEqual([
      "used",
      "off",
      "failed",
      "off",
    ]);
    expect(atmCall(chain)?.sources).toEqual({
      delta: "quantdata",
      iv: "quantdata",
      openInterest: "quantdata",
      quote: null,
    });
  });

  it("all three sources failing: the call fails with the typed error", async () => {
    const quantData = quantDataFake(async () => {
      throw new OptionsChainSourceError(
        "UNAVAILABLE",
        "QuantData termStructure: HTTP 500."
      );
    });
    const source = yahooFake(async () => {
      throw new OptionsChainSourceError(
        "UPSTREAM_ERROR",
        "Yahoo options returned HTTP 403"
      );
    });
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => {
        throw new OptionsChainSourceError(
          "NOT_FOUND",
          "IBKR lists no options for this symbol and expiry"
        );
      }),
      now: () => NOW,
      quantData,
      yahoo: source,
    });
    const api = operator();
    // Yahoo's code wins.
    await expectCode(
      api.optionsChain.chain({ symbol: "DEMO" }),
      "UPSTREAM_ERROR"
    );
    await expectCode(
      api.optionsChain.expiries({ symbol: "DEMO" }),
      "UPSTREAM_ERROR"
    );
    // Not cached: every source is read again.
    expect(source.read).toHaveBeenCalledTimes(2);
    expect(quantData.read).toHaveBeenCalledTimes(2);
    // Quant Data answering without a row does not change that.
    setOptionsChainForTesting({
      now: () => NOW,
      quantData: quantDataFake(async () => ({
        ...quantDataSnapshot,
        expiries: [],
        rows: [],
      })),
      yahoo: yahooDown(),
    });
    await expectCode(
      operator().optionsChain.chain({ symbol: "DEMO" }),
      "UNAVAILABLE"
    );
  });

  it("both quote sources failing: the call fails with the typed error", async () => {
    const ibkrDown = (code: "NOT_FOUND" | "UPSTREAM_ERROR") =>
      ibkrFake(async () => {
        throw new OptionsChainSourceError(code, "IBKR option quotes failed");
      });
    // Yahoo's code wins when it has one.
    const source = yahooDown();
    setOptionsChainForTesting({
      ibkr: ibkrDown("NOT_FOUND"),
      now: () => NOW,
      yahoo: source,
    });
    const api = operator();
    await expectCode(api.optionsChain.chain({ symbol: "DEMO" }), "UNAVAILABLE");
    await expectCode(
      api.optionsChain.expiries({ symbol: "DEMO" }),
      "UNAVAILABLE"
    );
    // Not cached: both calls read Yahoo.
    expect(source.read).toHaveBeenCalledTimes(2);
    // Yahoo failed without a code: IBKR's code is used.
    setOptionsChainForTesting({
      ibkr: ibkrDown("UPSTREAM_ERROR"),
      now: () => NOW,
      yahoo: yahooFake(async () => {
        throw new Error("unexpected");
      }),
    });
    await expectCode(
      operator().optionsChain.chain({ symbol: "DEMO" }),
      "UPSTREAM_ERROR"
    );
    // IBKR answered without a live quote and Yahoo is not asked: nothing to serve.
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ({ ...ibkrSnapshot, quotes: [], spot: null })),
      now: () => NOW,
      yahoo: yahooFake(async () => {
        throw new OptionsChainSourceOff("Not asked");
      }),
    });
    await expectCode(
      operator().optionsChain.chain({ symbol: "DEMO" }),
      "UNAVAILABLE"
    );
  });

  it("shows the IBKR expiry and reads Yahoo again for it", async () => {
    const later = { ...ibkrSnapshot, expiry: "2026-11-20", quotes: [] };
    const source = yahooFake(async (_symbol, expiry) => ({
      ...snapshot,
      expiry: expiry ?? "2026-11-06",
    }));
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => later),
      now: () => NOW,
      yahoo: source,
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(chain).toMatchObject({ dte: 16, expiry: "2026-11-20" });
    expect(source.read.mock.calls).toEqual([
      ["DEMO", undefined],
      ["DEMO", "2026-11-20"],
    ]);
    expect(atmCall(chain)?.sources.quote).toBe("yahoo");
    // Yahoo does not list the IBKR expiry: no second read, the chain comes from IBKR.
    const unlisted = yahooFake(async () => snapshot);
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ({ ...ibkrSnapshot, expiry: "2026-11-13" })),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      yahoo: unlisted,
    });
    const ibkrOnly = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(ibkrOnly.expiry).toBe("2026-11-13");
    expect(ibkrOnly.rows.map((row) => row.strike)).toEqual([100]);
    expect(unlisted.read).toHaveBeenCalledTimes(1);
    // The second Yahoo read fails: IBKR still serves the chain.
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ({ ...ibkrSnapshot, expiry: "2026-11-20" })),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      yahoo: yahooFake(async (_symbol, expiry) => {
        if (expiry !== undefined)
          throw new OptionsChainSourceError(
            "UNAVAILABLE",
            "Yahoo options returned HTTP 503"
          );
        return snapshot;
      }),
    });
    const served = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(served.expiry).toBe("2026-11-20");
    expect(served.sources[2].status).toBe("failed");
    // An IBKR answer for another expiry than the requested one gives no quotes.
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ibkrSnapshot),
      now: () => NOW,
      yahoo: yahooFake(async () => ({ ...snapshot, expiry: "2026-11-20" })),
    });
    const requested = await operator().optionsChain.chain({
      expiry: "2026-11-20",
      symbol: "DEMO",
    });
    expect(atmCall(requested)?.sources.quote).toBe("yahoo");
  });

  it("IBKR live spot but no live option quote, for an expiry Yahoo does not list: the Yahoo chain is served", async () => {
    const source = yahoo();
    setOptionsChainForTesting({
      // Yahoo lists 2026-11-06 and 2026-11-20, not 2026-11-13.
      ibkr: ibkrFake(async () => ({
        ...ibkrSnapshot,
        expiry: "2026-11-13",
        quotes: [],
      })),
      nasdaq: nasdaqOff(),
      now: () => NOW,
      yahoo: source,
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(chain).toMatchObject({
      expiriesSources: ["ibkr", "yahoo"],
      expiry: "2026-11-06",
      spot: 100.2,
      spotSource: "ibkr",
    });
    expect(chain.rows).toHaveLength(5);
    expect(atmCall(chain)).toMatchObject({
      ask: 1.4,
      bid: 1.3,
      sources: { quote: "yahoo" },
    });
    // Quant Data off, IBKR used (spot and expiry list), Yahoo used.
    expect(chain.sources.map((item) => item.status)).toEqual([
      "off",
      "used",
      "used",
      "off",
    ]);
    expect(source.read.mock.calls).toEqual([["DEMO", undefined]]);
  });

  it("the second Yahoo read fails and IBKR has no live quote: the first Yahoo chain is served", async () => {
    const source = yahooFake(async (_symbol, expiry) => {
      if (expiry !== undefined)
        throw new OptionsChainSourceError(
          "UNAVAILABLE",
          "Yahoo options returned HTTP 503"
        );
      return snapshot;
    });
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ({
        ...ibkrSnapshot,
        expiry: "2026-11-20",
        quotes: [],
      })),
      now: () => NOW,
      yahoo: source,
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(chain.expiry).toBe("2026-11-06");
    expect(chain.rows).toHaveLength(5);
    expect(chain.sources[2]).toEqual({
      message: null,
      source: "yahoo",
      status: "used",
    });
    expect(chain.spotSource).toBe("ibkr");
    expect(source.read.mock.calls).toEqual([
      ["DEMO", undefined],
      ["DEMO", "2026-11-20"],
    ]);
  });

  it("an empty second Yahoo answer for the IBKR expiry: the first Yahoo chain is served", async () => {
    const source = yahooFake(async (_symbol, expiry) =>
      expiry === undefined
        ? snapshot
        : { ...snapshot, calls: [], expiry, puts: [] }
    );
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ({
        ...ibkrSnapshot,
        expiry: "2026-11-20",
        quotes: [],
      })),
      now: () => NOW,
      yahoo: source,
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(chain.expiry).toBe("2026-11-06");
    expect(chain.rows).toHaveLength(5);
    expect(source.read.mock.calls).toEqual([
      ["DEMO", undefined],
      ["DEMO", "2026-11-20"],
    ]);
    // A requested expiry that lists no contracts is still served, empty.
    const requested = await operator().optionsChain.chain({
      expiry: "2026-11-20",
      symbol: "DEMO",
    });
    expect(requested).toMatchObject({ expiry: "2026-11-20", rows: [] });
  });

  it("no expiry requested and no candidate has a contract: Yahoo's empty chain is served with the expiry list", async () => {
    const empty = { ...snapshot, calls: [], puts: [] };
    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => empty),
    });
    const chain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(chain).toMatchObject({ expiry: "2026-11-06", rows: [] });
    expect(chain.expiries.map((item) => item.date)).toEqual(snapshot.expiries);
    // The same last resort after the IBKR expiry had no contract either; each expiry is read
    // from Yahoo once.
    const source = yahooFake(async (_symbol, expiry) => ({
      ...empty,
      expiry: expiry ?? "2026-11-06",
    }));
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => ({
        ...ibkrSnapshot,
        expiry: "2026-11-20",
        quotes: [],
      })),
      now: () => NOW,
      yahoo: source,
    });
    const afterIbkr = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(afterIbkr).toMatchObject({
      expiry: "2026-11-06",
      rows: [],
      spotSource: "ibkr",
    });
    expect(source.read.mock.calls).toEqual([
      ["DEMO", undefined],
      ["DEMO", "2026-11-20"],
    ]);
    // NOT_FOUND only when no source lists an expiry.
    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => ({ ...empty, expiries: [], expiry: null })),
    });
    await expectCode(
      operator().optionsChain.chain({ symbol: "DEMO" }),
      "NOT_FOUND"
    );
  });

  it("after the close, a failed read of the next open expiry fails the call with its typed error and is not cached", async () => {
    const afterClose = new Date("2026-11-06T22:00:00.000Z");
    let down = true;
    // Yahoo still lists today's closed expiry first; the read of the next open one fails.
    const source = yahooFake(async (_symbol, expiry) => {
      if (expiry !== undefined && down)
        throw new OptionsChainSourceError(
          "UPSTREAM_ERROR",
          "Yahoo options returned HTTP 403"
        );
      return { ...snapshot, expiry: expiry ?? "2026-11-06" };
    });
    setOptionsChainForTesting({ now: () => afterClose, yahoo: source });
    const api = operator();
    await expectCode(
      api.optionsChain.chain({ symbol: "DEMO" }),
      "UPSTREAM_ERROR"
    );
    expect(source.read.mock.calls).toEqual([
      ["DEMO", undefined],
      ["DEMO", "2026-11-20"],
    ]);
    // The expiry list does not disagree with the chain: the same read, the same error.
    await expectCode(
      api.optionsChain.expiries({ symbol: "DEMO" }),
      "UPSTREAM_ERROR"
    );
    // Nothing was cached: each call read Yahoo again.
    expect(source.read).toHaveBeenCalledTimes(4);
    down = false;
    const chain = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(chain).toMatchObject({ expiry: "2026-11-20" });
    expect(chain.rows).toHaveLength(5);
    expect(source.read).toHaveBeenCalledTimes(6);
    const listed = await api.optionsChain.expiries({ symbol: "DEMO" });
    expect(listed.expiries[0]?.date).toBe("2026-11-20");
    expect(source.read).toHaveBeenCalledTimes(6);
  });

  it("a failure that arrives late does not remove a newer cached answer", async () => {
    let now = NOW;
    // The first Yahoo read stays open until `fail` is called.
    let fail: (error: Error) => void = () => undefined;
    const pending = new Promise<OptionsChainSnapshot>((_resolve, reject) => {
      fail = reject;
    });
    let calls = 0;
    const source = yahooFake(async () => {
      calls += 1;
      return calls === 1 ? await pending : snapshot;
    });
    setOptionsChainForTesting({ now: () => now, yahoo: source });
    const api = operator();
    const slow = expectCode(
      api.optionsChain.chain({ symbol: "DEMO" }),
      "UNAVAILABLE"
    );
    await vi.waitFor(() => expect(source.read).toHaveBeenCalledTimes(1));
    // The entry of the slow read expires; a second read answers and is cached.
    now = new Date(NOW.getTime() + 61_000);
    await expect(
      api.optionsChain.chain({ symbol: "DEMO" })
    ).resolves.toMatchObject({ expiry: "2026-11-06" });
    expect(source.read).toHaveBeenCalledTimes(2);
    fail(
      new OptionsChainSourceError(
        "UNAVAILABLE",
        "Yahoo options request failed or timed out"
      )
    );
    await slow;
    // The newer answer is still cached.
    await api.optionsChain.chain({ symbol: "DEMO" });
    expect(source.read).toHaveBeenCalledTimes(2);
  });

  it("tries the expiry of each source in the order of OPTIONS_CHAIN_PRIORITY.expiries", async () => {
    // Quant Data has rows for 2026-11-27, IBKR has quotes for 2026-11-20 and the Yahoo
    // snapshot is for 2026-11-06: all three are chains. Only Quant Data lists expiries here,
    // so the response stays valid while the table is reversed below.
    const shown = async (): Promise<string> => {
      setOptionsChainForTesting({
        ibkr: ibkrFake(async () => ({
          ...ibkrSnapshot,
          expiries: [],
          expiry: "2026-11-20",
        })),
        nasdaq: nasdaqOff(),
        now: () => NOW,
        quantData: quantDataFake(async () => ({
          ...quantDataSnapshot,
          expiries: ["2026-11-27"],
          rows: [{ ...quantDataRow, expiry: "2026-11-27" }],
        })),
        yahoo: yahooFake(async () => ({ ...snapshot, expiries: [] })),
      });
      return (await operator().optionsChain.chain({ symbol: "DEMO" })).expiry;
    };
    expect(OPTIONS_CHAIN_PRIORITY.expiries).toEqual([
      "quantdata",
      "ibkr",
      "yahoo",
    ]);
    await expect(shown()).resolves.toBe("2026-11-27");
    // The table is the only place that sets the order: with it reversed, Yahoo's expiry wins.
    const order = OPTIONS_CHAIN_PRIORITY.expiries as unknown as string[];
    order.reverse();
    try {
      await expect(shown()).resolves.toBe("2026-11-06");
    } finally {
      order.reverse();
    }
    expect(OPTIONS_CHAIN_PRIORITY.expiries).toEqual([
      "quantdata",
      "ibkr",
      "yahoo",
    ]);
  });

  it("the cache key includes the configured sources", async () => {
    const source = yahoo();
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    const plain = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(plain.sources[1]).toMatchObject({
      message: "IBKR history service is not configured",
      status: "off",
    });
    // The same symbol with IBKR configured is a new read, not the cached answer without it.
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      json(historyDocument())
    );
    const withIbkr = apiFor(session("operator"), { marketHistory: HISTORY });
    const live = await withIbkr.optionsChain.chain({ symbol: "DEMO" });
    expect(live.sources[1]).toEqual({
      message: null,
      source: "ibkr",
      status: "used",
    });
    expect(atmCall(live)?.sources.quote).toBe("ibkr");
    expect(source.read).toHaveBeenCalledTimes(2);
    // Each configuration keeps its own cached answer.
    await withIbkr.optionsChain.chain({ symbol: "DEMO" });
    const again = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(again.sources[1].status).toBe("off");
    expect(source.read).toHaveBeenCalledTimes(2);
    // Quant Data configured is a third key.
    setOptionsAnalyticsForTesting({
      fetch: async () => json({ data: {} }),
      minIntervalMs: 0,
    });
    const withQuantData = await apiFor(session("operator"), {
      quantData: QUANTDATA,
    }).optionsChain.chain({ symbol: "DEMO" });
    expect(withQuantData.sources[0].message).not.toBe(
      "Quant Data is not configured"
    );
    expect(source.read).toHaveBeenCalledTimes(3);
  });

  it("reads Quant Data first through the configured client, also when Yahoo lists no options", async () => {
    const doFetch = vi.fn<QuantDataFetch>(
      async (url) =>
        new Response(
          JSON.stringify(
            url.endsWith("term-structure")
              ? {
                  data: {
                    "2026-11-06": {
                      "100": { CALL: { delta: 0.55, iv: 31 } },
                    },
                  },
                  stockPrice: 100.5,
                }
              : { data: [] }
          ),
          { headers: { "content-type": "application/json" }, status: 200 }
        )
    );
    setOptionsAnalyticsForTesting({ fetch: doFetch, minIntervalMs: 0 });
    setOptionsChainForTesting({ now: () => NOW, yahoo: yahoo() });
    const api = apiFor(session("operator"), { quantData: QUANTDATA });
    const chain = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(chain)).toMatchObject({
      iv: 0.31,
      sources: { delta: "quantdata", iv: "quantdata", openInterest: "yahoo" },
    });
    expect(chain).toMatchObject({ spot: 100.5, spotSource: "quantdata" });
    expect(chain.sources[0].status).toBe("used");
    // The two shared requests: term-structure and order-flow.
    expect(doFetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(chain)).not.toContain(QUANTDATA.apiKey);
    // Yahoo lists no options: Quant Data is still asked, and its chain is served.
    setOptionsChainForTesting({
      nasdaq: nasdaqOff(),
      now: () => NOW,
      yahoo: yahooFake(async () => ({
        ...snapshot,
        calls: [],
        expiries: [],
        expiry: null,
        puts: [],
      })),
    });
    const listed = await api.optionsChain.expiries({ symbol: "NOOPT" });
    expect(listed.sources[0]).toEqual({
      message: null,
      source: "quantdata",
      status: "used",
    });
    expect(listed.expiriesSources).toEqual(["quantdata"]);
    expect(doFetch).toHaveBeenCalledTimes(4);
    const served = await api.optionsChain.chain({ symbol: "NOOPT" });
    expect(served).toMatchObject({ expiry: "2026-11-06" });
    expect(served.rows.map((row) => row.strike)).toEqual([100]);
    expect(doFetch).toHaveBeenCalledTimes(4);
    // An unexpected error of a source gets a fixed text.
    setOptionsChainForTesting({
      ibkr: ibkrFake(async () => {
        throw new Error("https://internal.example/?token=secret");
      }),
      nasdaq: nasdaqFake(async () => {
        throw new Error("https://internal.example/?token=secret");
      }),
      now: () => NOW,
      quantData: quantDataFake(async () => {
        throw new Error("https://internal.example/?token=secret");
      }),
      yahoo: yahoo(),
    });
    const odd = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(odd.sources.map((item) => item.message)).toEqual([
      "Quant Data request failed",
      "IBKR request failed",
      null,
      "Nasdaq request failed",
    ]);
  });

  it("open interest: the Quant Data print value first; Yahoo fills a contract whose print carries 0", async () => {
    const flowPrint = (
      right: "CALL" | "PUT",
      strike: number,
      openInterest: number
    ) => ({
      contractType: right,
      expirationDate: "2026-11-06",
      openInterest,
      premium: 67_600,
      size: 200,
      strikePrice: strike,
      tradeTime: Date.parse("2026-11-04T19:59:00Z"),
    });
    const doFetch = vi.fn<QuantDataFetch>(
      async (url) =>
        new Response(
          JSON.stringify(
            url.endsWith("term-structure")
              ? { data: {}, stockPrice: 100.5 }
              : {
                  data: [
                    flowPrint("CALL", 100, 0),
                    flowPrint("PUT", 100, 1554),
                    // Yahoo lists the strikes 90, 100 and 110 only.
                    flowPrint("PUT", 60, 4786),
                    flowPrint("PUT", 61, 0),
                  ],
                }
          ),
          { headers: { "content-type": "application/json" }, status: 200 }
        )
    );
    setOptionsAnalyticsForTesting({ fetch: doFetch, minIntervalMs: 0 });
    setOptionsChainForTesting({
      nasdaq: nasdaqOff(),
      now: () => NOW,
      yahoo: yahoo(),
    });
    const api = apiFor(session("operator"), { quantData: QUANTDATA });
    const chain = await api.optionsChain.chain({ symbol: "DEMO" });
    const put = (strike: number) =>
      chain.rows.find((row) => row.strike === strike)?.put;
    const flow = { premium: 67_600, trades: 1, volume: 200 };
    // Quant Data sent 0 and Yahoo has 2210: the Yahoo value shows, with the flow.
    expect(atmCall(chain)).toMatchObject({
      flow,
      openInterest: 2210,
      sources: { openInterest: "yahoo" },
    });
    // Both have a value: the print's 1554 shows, not Yahoo's 1500.
    expect(put(100)).toMatchObject({
      flow,
      openInterest: 1554,
      sources: { openInterest: "quantdata" },
    });
    // Yahoo does not list the contract: the print value fills it.
    expect(put(60)).toMatchObject({
      flow,
      openInterest: 4786,
      sources: { openInterest: "quantdata" },
    });
    // Yahoo does not list the contract and the print carries 0: no open interest is shown.
    expect(put(61)).toMatchObject({
      flow,
      openInterest: null,
      sources: { openInterest: null },
    });
  });

  it("open interest: Nasdaq gives what Quant Data has not, is skipped on complete chains and non-OI endpoints, caches by (symbol, expiry), and never caches failures", async () => {
    const zeroedYahoo = yahooFake(async () => ({
      ...snapshot,
      calls: snapshot.calls.map((quote) =>
        quote.strike === 100 ? { ...quote, openInterest: 0 } : quote
      ),
      puts: snapshot.puts.map((quote) =>
        quote.strike === 100 ? { ...quote, openInterest: 0 } : quote
      ),
    }));
    let now = NOW;
    const nasdaq = nasdaqFake(async (_symbol, expiry) => ({
      expiry,
      rows: [
        { openInterest: 79_198, right: "call", strike: 100 },
        { openInterest: 21_685, right: "put", strike: 100 },
      ],
    }));
    setOptionsChainForTesting({
      nasdaq,
      now: () => now,
      yahoo: zeroedYahoo,
    });
    const api = operator();

    // Non-OI endpoints never call Nasdaq.
    const listed = await api.optionsChain.expiries({ symbol: "DEMO" });
    expect(listed.sources[3]).toEqual({
      message: "Not asked: endpoint does not display open interest",
      source: "nasdaq",
      status: "off",
    });
    await api.optionsChain.expectedMove({ symbol: "DEMO" });
    expect(nasdaq.read).toHaveBeenCalledTimes(0);

    // A chain without Quant Data open interest calls Nasdaq once and fills both legs.
    const nearest = await api.optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(nearest)).toMatchObject({
      openInterest: 79_198,
      sources: { openInterest: "nasdaq" },
    });
    expect(nearest.rows.find((row) => row.strike === 100)?.put).toMatchObject({
      openInterest: 21_685,
      sources: { openInterest: "nasdaq" },
    });
    expect(nearest.sources[3]).toEqual({
      message: null,
      source: "nasdaq",
      status: "used",
    });
    expect(nasdaq.read).toHaveBeenCalledTimes(1);

    // Explicit expiry matching nearest reuses the (symbol, expiry) Nasdaq cache.
    await api.optionsChain.chain({ expiry: "2026-11-06", symbol: "DEMO" });
    expect(nasdaq.read).toHaveBeenCalledTimes(1);

    // After TTL (61 s), Nasdaq is read again.
    now = new Date(NOW.getTime() + 61_000);
    await api.optionsChain.chain({ expiry: "2026-11-06", symbol: "DEMO" });
    expect(nasdaq.read).toHaveBeenCalledTimes(2);

    // Failed Nasdaq read is not cached and leaves the open interest null (never 0) without another one.
    let failOnce = true;
    const flakyNasdaq = nasdaqFake(async (_symbol, expiry) => {
      if (failOnce) {
        failOnce = false;
        throw new OptionsChainSourceError(
          "UNAVAILABLE",
          "Nasdaq options returned HTTP 503"
        );
      }
      return {
        expiry,
        rows: [{ openInterest: 21_685, right: "put", strike: 100 }],
      };
    });
    setOptionsChainForTesting({
      nasdaq: flakyNasdaq,
      now: () => NOW,
      quantData: quantDataFake(async () => quantDataSnapshot),
      yahoo: zeroedYahoo,
    });
    const firstTry = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(firstTry.sources[3]).toEqual({
      message: "Nasdaq options returned HTTP 503",
      source: "nasdaq",
      status: "failed",
    });
    expect(atmCall(firstTry)).toMatchObject({
      openInterest: 2500,
      sources: { openInterest: "quantdata" },
    });
    expect(firstTry.rows.find((row) => row.strike === 100)?.put).toMatchObject({
      openInterest: null,
      sources: { openInterest: null },
    });
    // Retry immediately hits Nasdaq again because failed reads are not cached.
    const secondTry = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(atmCall(secondTry)?.sources.openInterest).toBe("quantdata");
    expect(secondTry.rows.find((row) => row.strike === 100)?.put).toMatchObject(
      { openInterest: 21_685, sources: { openInterest: "nasdaq" } }
    );
    expect(flakyNasdaq.read).toHaveBeenCalledTimes(2);

    // Quant Data open interest for every contract: Nasdaq is not asked.
    const neverAsked = nasdaqFake(async () => ({
      expiry: "2026-11-06",
      rows: [],
    }));
    setOptionsChainForTesting({
      nasdaq: neverAsked,
      now: () => NOW,
      quantData: quantDataFake(async () => quantDataSnapshot),
      yahoo: yahooDown(),
    });
    const complete = await operator().optionsChain.chain({ symbol: "DEMO" });
    expect(complete.sources[3].status).toBe("off");
    expect(neverAsked.read).toHaveBeenCalledTimes(0);

    // Default (uninjected) Nasdaq source path + cache eviction beyond 200 entries.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        json({
          data: {
            table: {
              rows: [
                {
                  c_Openinterest: "79198",
                  drillDownURL: null,
                  expirygroup: "",
                  p_Openinterest: "21685",
                  strike: "100.00",
                },
              ],
            },
          },
          status: { rCode: 200 },
        })
      );
    setOptionsChainForTesting({ now: () => NOW, yahoo: zeroedYahoo });
    const uninjectedApi = operator();
    for (let index = 0; index < 201; index += 1)
      await uninjectedApi.optionsChain.chain({ symbol: `SYM${index}` });
    expect(fetchSpy).toHaveBeenCalledTimes(201);
  });

  it("open interest: stops waiting for another request's Nasdaq read that never settles and serves the chain without it", async () => {
    // The first Nasdaq read models a read whose workerd request context ended: it stays pending.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const zeroedYahoo = yahooFake(async () => ({
        ...snapshot,
        calls: snapshot.calls.map((quote) =>
          quote.strike === 100 ? { ...quote, openInterest: 0 } : quote
        ),
      }));
      let calls = 0;
      const nasdaq = nasdaqFake(async (_symbol, expiry) => {
        calls += 1;
        return calls === 1
          ? await new Promise<OptionsOpenInterestSnapshot>(() => undefined)
          : {
              expiry,
              rows: [{ openInterest: 79_198, right: "call", strike: 100 }],
            };
      });
      setOptionsChainForTesting({ nasdaq, now: () => NOW, yahoo: zeroedYahoo });
      const api = operator();
      void api.optionsChain.chain({ symbol: "DEMO" });
      await vi.advanceTimersByTimeAsync(0);
      expect(nasdaq.read).toHaveBeenCalledTimes(1);
      const waiting = api.optionsChain.chain({ symbol: "DEMO" });
      let settled = false;
      void waiting.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(1);
      const second = api.optionsChain.chain({ symbol: "DEMO" });
      await vi.advanceTimersByTimeAsync(9998);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const degraded = await waiting;
      expect(degraded.sources[3]).toEqual({
        message:
          "Nasdaq open interest read did not finish in 10 s; chain shown without it",
        source: "nasdaq",
        status: "failed",
      });
      // Yahoo's false 0 is still not shown.
      expect(atmCall(degraded)).toMatchObject({
        openInterest: null,
        sources: { openInterest: null },
      });
      // A second waiter on the same read finds the entry already dropped.
      await vi.advanceTimersByTimeAsync(1);
      await expect(second).resolves.toMatchObject({
        sources: [{}, {}, {}, { source: "nasdaq", status: "failed" }],
      });
      expect(nasdaq.read).toHaveBeenCalledTimes(1);
      // The entry was dropped: the next request reads Nasdaq again.
      const next = await api.optionsChain.chain({ symbol: "DEMO" });
      expect(atmCall(next)).toMatchObject({
        openInterest: 79_198,
        sources: { openInterest: "nasdaq" },
      });
      return expect(nasdaq.read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("optionsChain.spread", () => {
  const latest = vi.fn(async (ids: readonly string[]) =>
    ids.map((id) => ({
      adjClose: null,
      close: id === "IRX" ? 4 : 25,
      id,
      lastDate: "2026-11-03",
    }))
  );
  const store = (latestPoints = latest) =>
    ({ marketDailySeries: { latestPoints } }) as unknown as Repositories;
  const bearPut = {
    expiry: "2026-11-06",
    longStrike: 105,
    right: "put",
    shortStrike: 95,
    symbol: "DEMO",
  } as const;

  it("is operator-only and validates the strikes before reading", async () => {
    const source = yahooFake(async () => snapshot);
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    await expectCode(apiFor(null).optionsChain.spread(bearPut), "UNAUTHORIZED");
    await expectCode(
      operator().optionsChain.spread({ ...bearPut, shortStrike: 105 }),
      "BAD_REQUEST"
    );
    expect(source.read).not.toHaveBeenCalled();
  });

  it("prices the quotes of one cached chain read and explains a missing model", async () => {
    const source = yahooFake(async () => snapshot);
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    const api = apiFor(session("operator"), {}, store());
    await api.optionsChain.chain({ expiry: "2026-11-06", symbol: "DEMO" });
    const answer = await api.optionsChain.spread(bearPut);
    expect(source.read).toHaveBeenCalledTimes(1);
    expect(answer).toMatchObject({
      dte: 2,
      expiry: "2026-11-06",
      model: null,
      modelUnavailable:
        "No option model for DEMO; it covers DIA, GLD, IWM, QQQ, SLV, SPY, USO",
      quotesUnavailable: null,
      right: "put",
      spot: 100,
    });
    expect(answer.quotes?.structure).toBe("putDebitVertical");
    expect(answer.quotes?.netMid).toBeCloseTo(5.15 - 0.315, 10);
    expect(latest).toHaveBeenLastCalledWith(["IRX"]);
  });

  it("prices the model of a Core 7 symbol from the stored closes", async () => {
    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => snapshot),
    });
    const answer = await apiFor(
      session("operator"),
      {},
      store()
    ).optionsChain.spread({
      ...bearPut,
      symbol: "QQQ",
    });
    expect(latest).toHaveBeenLastCalledWith(["VXN", "IRX"]);
    expect(answer.modelUnavailable).toBeNull();
    expect(answer.model?.inputs).toMatchObject({
      days: 2,
      ivIndex: "VXN",
      ivIndexAsOf: "2026-11-03",
      ivIndexLevel: 25,
      rate: 0.04,
      spot: 100,
    });
    expect(answer.modelVsMidPct).not.toBeNull();
  });

  it("gives no model when the store is missing or fails, and maps chain failures", async () => {
    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => snapshot),
    });
    const qqq = { ...bearPut, symbol: "QQQ" };
    await expect(operator().optionsChain.spread(qqq)).resolves.toMatchObject({
      model: null,
      modelUnavailable: "This server has no daily series store",
    });
    const failing = vi.fn(async () => {
      throw new Error("database down");
    });
    await expect(
      apiFor(session("operator"), {}, store(failing)).optionsChain.spread(qqq)
    ).resolves.toMatchObject({
      modelUnavailable: "Reading the stored VXN and IRX closes failed; retry",
    });
    await expectCode(
      operator().optionsChain.spread({ ...bearPut, expiry: "2026-11-27" }),
      "NOT_FOUND"
    );
    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => {
        throw new OptionsChainSourceError(
          "UNAVAILABLE",
          "Yahoo did not answer"
        );
      }),
    });
    await expectCode(operator().optionsChain.spread(bearPut), "UNAVAILABLE");
  });
});

describe("optionsChain.expectedMove", () => {
  it("computes expected move bands from the cached chain and maps missing/failed sources", async () => {
    const source = yahooFake(async () => snapshot);
    setOptionsChainForTesting({ now: () => NOW, yahoo: source });
    await expectCode(
      apiFor(null).optionsChain.expectedMove({ symbol: "DEMO" }),
      "UNAUTHORIZED"
    );
    await expectCode(
      apiFor(session("outsider")).optionsChain.expectedMove({ symbol: "DEMO" }),
      "FORBIDDEN"
    );
    const api = operator();
    const em = await api.optionsChain.expectedMove({ symbol: "DEMO" });
    expect(em.expiry).toBe("2026-11-06");
    expect(em.band).not.toBeNull();
    expect(em.band?.atmStrike).toBe(100);
    expect(em.band?.basis).toBe("atm_straddle_last");
    expect(em.band?.upperBand).toBeGreaterThan(100);
    expect(em.band?.lowerBand).toBeLessThan(100);
    // Shares the 60 s cache with optionsChain.chain
    await api.optionsChain.chain({ symbol: "DEMO" });
    expect(source.read).toHaveBeenCalledTimes(1);

    await expectCode(
      api.optionsChain.expectedMove({ expiry: "2026-11-27", symbol: "DEMO" }),
      "NOT_FOUND"
    );

    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => ({
        ...snapshot,
        calls: [],
        expiries: [],
        expiry: null,
        puts: [],
      })),
    });
    await expectCode(
      operator().optionsChain.expectedMove({ symbol: "NONE" }),
      "NOT_FOUND"
    );

    setOptionsChainForTesting({
      now: () => NOW,
      yahoo: yahooFake(async () => {
        throw new OptionsChainSourceError(
          "UNAVAILABLE",
          "Yahoo did not answer"
        );
      }),
    });
    await expectCode(
      operator().optionsChain.expectedMove({ symbol: "DEMO" }),
      "UNAVAILABLE"
    );
  });
});
