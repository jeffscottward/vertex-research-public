import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type {
  MarketBarColumns,
  MarketBarSeries,
  Repositories,
} from "@darkfactory/db/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApiClient } from "../client.ts";
import {
  dailyColumns,
  dayBars,
  type DayPlan,
  type Ohlc,
} from "../intraday-planner/bars.test-support.ts";
import type { PlannerBar } from "../intraday-planner/sessions.ts";
import { createApiContext } from "./context.ts";
import type { DeployStatusConfig } from "./deploy-status.ts";
import { handleApiRequest } from "./handler.ts";
import { clearInstantBacktestCacheForTesting } from "./instant-backtest.ts";
import { setIntradayPlannerOptionsForTesting } from "./intraday-planner.ts";
import {
  clearMarketNewsCacheForTesting,
  NO_SEC_FILER_REASON,
} from "./market-news.ts";
import { IBKR_PACING, newYorkTime, resetIbkrPacing } from "./merged-bars.ts";
import { HISTORY_CONFIG, historyResponse } from "./merged-bars.test-support.ts";
import { clearResearchLensCacheForTesting } from "./research-lenses.ts";

const FLAT: Ohlc = [100, 100, 100, 100];
const UP: Ohlc = [103, 104, 102, 103];
const PAST = [
  "2026-12-01",
  "2026-12-02",
  "2026-12-03",
  "2026-12-04",
  "2026-12-07",
  "2026-12-08",
] as const;
const DAY = "2026-12-09";
const AFTER_OPEN = newYorkTime(DAY, 600);
const PREMARKET = newYorkTime(DAY, 540);

const past = (overrides: Partial<DayPlan> = {}): DayPlan[] =>
  PAST.map((day) => ({
    day,
    open: [FLAT],
    premarket: [FLAT, FLAT, FLAT, FLAT, FLAT, FLAT, FLAT],
    ...overrides,
  }));
const bars = (...days: readonly DayPlan[]): PlannerBar[] =>
  days.flatMap(dayBars);
/** Six flat sessions, then a gap of `open` that is still running. */
const gapped = (open: Ohlc, volume = 200): PlannerBar[] =>
  bars(...past(), { day: DAY, open: [open], until: 595, volume });
/** Six flat sessions, then premarket prices up to 09:00. */
const indicated = (price: Ohlc, overrides: Partial<DayPlan> = {}) =>
  bars(...past(overrides), {
    day: DAY,
    open: [],
    until: 0,
    ...overrides,
    premarket: [price, price, price, price, price, price, price],
    premarketVolume: (overrides.premarketVolume ?? 0) * 4,
  }).filter((bar) => bar.t < PREMARKET.getTime());

const yahooChart = (rows: readonly PlannerBar[]): Response => {
  const pick = (key: "c" | "h" | "l" | "o" | "v") =>
    rows.map((row) => row[key]);
  return Response.json({
    chart: {
      result: [
        {
          indicators: {
            quote: [
              {
                close: pick("c"),
                high: pick("h"),
                low: pick("l"),
                open: pick("o"),
                volume: pick("v"),
              },
            ],
          },
          timestamp: rows.map((row) => row.t / 1000),
        },
      ],
    },
  });
};

const xml = (body: string) =>
  new Response(body, { headers: { "content-type": "application/xml" } });
const secFeed = (updated: string, items: string) =>
  xml(
    `<feed><entry><filing-type>8-K</filing-type><items-desc>${items}</items-desc><updated>${updated}</updated><link href="https://www.sec.gov/Archives/x.htm"/></entry></feed>`
  );
const rss = (title: string, published: string) =>
  xml(
    `<rss><channel><item><title>${title}</title><link>https://news.example.test/a</link><pubDate>${published}</pubDate></item></channel></rss>`
  );

type Upstream = Readonly<{
  charts: Readonly<Record<string, () => Response>>;
  history?: (url: string) => Response;
  sec?: () => Response;
  headlines?: () => Response;
}>;

const upstream = ({ charts, headlines, history, sec }: Upstream) => {
  const urls: string[] = [];
  const fetch = async (url: string): Promise<Response> => {
    urls.push(url);
    const { hostname, pathname } = new URL(url);
    if (url.startsWith(HISTORY_CONFIG.url))
      return (
        (pathname.endsWith("/bars") ? history?.(url) : undefined) ??
        new Response("no", { status: 503 })
      );
    if (hostname === "query1.finance.yahoo.com")
      return (
        charts[pathname.split("/").at(-1) as string]?.() ??
        new Response("missing", { status: 404 })
      );
    if (pathname === "/files/company_tickers.json")
      return Response.json({
        "0": { cik_str: 1, ticker: "AAA", title: "Aaa Corp" },
        "1": { cik_str: 2, ticker: "BBB", title: "Bbb Corp" },
      });
    if (hostname === "www.sec.gov") return sec?.() ?? xml("<feed></feed>");
    if (hostname === "feeds.finance.yahoo.com" && headlines !== undefined)
      return headlines();
    return xml("<rss><channel></channel></rss>");
  };
  return { fetch, urls };
};

const SERIES: MarketBarSeries = {
  barCount: 3,
  firstT: 0,
  id: "AAA:1d",
  importedAt: AFTER_OPEN,
  lastT: 1,
  source: "Test daily bars",
  sourceSha256: "c".repeat(64),
  symbol: "AAA",
  timeframe: "1d",
};
// Two past gaps up of 3%: one filled the same day.
const DAILY = dailyColumns([FLAT, [103, 104, 99, 100], [103, 104, 102, 103]]);

type Stored = Readonly<Record<string, MarketBarColumns>>;
const marketBars = (stored: Stored) => ({
  getSeries: vi.fn(async (symbol: string, timeframe: "1d" | "1m") => {
    const id = `${symbol}:${timeframe}`;
    return stored[id] === undefined
      ? null
      : { ...SERIES, id, symbol, timeframe };
  }),
  loadColumns: vi.fn(async (id: string) => stored[id] as MarketBarColumns),
});
const watchlist = (...symbols: readonly string[]) => ({
  listByUser: vi.fn(async () =>
    symbols.map((symbol, index) => ({
      createdAt: new Date(1000 - index),
      symbol,
    }))
  ),
});

const SESSION = {
  principal: { role: "member", status: "active", userId: "operator" },
  session: {},
  user: {
    email: "operator@domain.test",
    emailVerified: true,
    id: "operator",
    role: "member",
    status: "active",
  },
} as unknown as SafeAuthSession;

const clientFor = (
  repositories: Readonly<Record<string, unknown>>,
  marketHistory: DeployStatusConfig | null = null,
  operatorEmails: readonly string[] = ["operator@domain.test"]
) =>
  createApiClient({
    baseUrl: "https://darkfactory.localhost",
    fetch: async (request: Request) =>
      handleApiRequest(
        request,
        createApiContext(request, {
          capabilities: {
            ai: false,
            analytics: false,
            emailDelivery: false,
            telemetryExport: false,
          },
          marketHistory,
          operatorEmails,
          repositories: repositories as unknown as Repositories,
          requestId: "request-1",
          requireRole: async () => {
            throw new AuthAuthorizationError(
              AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED,
              401
            );
          },
          requireSession: async () => SESSION,
        })
      ),
  }).intradayPlanner;

const useUpstream = (sources: Upstream, now: Date) => {
  const { fetch, urls } = upstream(sources);
  setIntradayPlannerOptionsForTesting({ fetch, now: () => now });
  return urls;
};

const reset = () => {
  setIntradayPlannerOptionsForTesting({});
  clearInstantBacktestCacheForTesting();
  clearMarketNewsCacheForTesting();
  clearResearchLensCacheForTesting();
  resetIbkrPacing();
  vi.unstubAllGlobals();
};
beforeEach(reset);
afterEach(reset);

const toHistory = (rows: readonly PlannerBar[]) =>
  rows.map(({ c, h, l, o, t, v }) => ({ c, h, l, o, t: t / 1000, v }));

describe("intradayPlanner.plan", () => {
  it("joins stored daily and 1-minute bars with live Yahoo bars", async () => {
    const urls = useUpstream(
      { charts: { AAA: () => yahooChart(gapped(UP)) } },
      AFTER_OPEN
    );
    const older = bars({ day: "2026-11-30", open: [FLAT], source: "stored" });
    const column = (key: "c" | "h" | "l" | "o" | "t") =>
      Float64Array.from([
        // Older than the two-year window.
        key === "t" ? Date.parse("2020-01-02T15:00:00Z") : 1,
        ...older.map((bar) => bar[key]),
      ]);
    const minute = {
      c: column("c"),
      h: column("h"),
      l: column("l"),
      o: column("o"),
      t: column("t"),
    };
    const client = clientFor({
      marketBars: marketBars({ "AAA:1d": DAILY, "AAA:1m": minute }),
    });
    const plan = await client.plan({ symbol: "aaa" });
    expect(plan).toMatchObject({
      asOf: AFTER_OPEN,
      gapFill: { sessions: 2, source: "Test daily bars" },
      intraday: {
        from: "2026-11-30",
        sessions: 7,
        sources: [
          { sessions: 1, source: "stored" },
          { sessions: 6, source: "yahoo" },
        ],
        status: "ready",
      },
      symbol: "AAA",
      today: {
        plan: {
          bucket: "2-4",
          fill: { count: 2, rate: { rate: 0.5 } },
          openingRange: { high: 104, low: 102, rvol: 2 },
          phase: "regular",
          priorClose: 100,
        },
        status: "ready",
      },
    });
    // A changed setting within a minute reuses the live bars.
    await client.plan({ rangeMinutes: 30, symbol: "AAA" });
    expect(urls).toHaveLength(1);
  });

  it("reads stored volumes, and unknown ones as none", async () => {
    useUpstream({ charts: {} }, AFTER_OPEN);
    const stored = bars(
      ...PAST.map((day): DayPlan => ({ day, open: [FLAT] })),
      {
        day: "2026-12-08",
        open: [FLAT, FLAT, FLAT, UP],
        source: "stored",
        volume: 300,
      }
    );
    const column = (key: "c" | "h" | "l" | "o" | "t" | "v") =>
      Float64Array.from(stored.map((bar) => bar[key]));
    const volumes = column("v");
    volumes[0] = Number.NaN;
    const plan = await clientFor({
      marketBars: marketBars({
        "AAA:1d": DAILY,
        "AAA:1m": {
          c: column("c"),
          h: column("h"),
          l: column("l"),
          o: column("o"),
          t: column("t"),
          v: volumes,
        },
      }),
    }).plan({ symbol: "AAA" });
    // Without a live quote the stored history still answers.
    expect(plan.today).toEqual({
      reason: "Yahoo chart returned HTTP 404",
      status: "missing",
    });
    expect(plan.intraday).toMatchObject({ sessions: 6, status: "ready" });
  });

  it("reads IBKR first, as of its fetch time", async () => {
    const rows = gapped(UP).map((bar) => ({ ...bar, v: 7 }));
    const urls = useUpstream(
      {
        charts: { AAA: () => yahooChart(bars(...past())) },
        history: (url) =>
          historyResponse(
            url,
            [{ c: 0, h: 0, l: 0, o: 0, t: 1, v: 0 }, ...toHistory(rows)].map(
              (bar, index) => (index === 1 ? { ...bar, v: null } : bar)
            ),
            { fetchedAt: "2026-12-09T14:51:00Z" }
          ),
      },
      AFTER_OPEN
    );
    const plan = await clientFor(
      { marketBars: marketBars({ "AAA:1d": DAILY }) },
      HISTORY_CONFIG
    ).plan({ symbol: "AAA" });
    expect(plan.asOf).toEqual(new Date("2026-12-09T14:51:00Z"));
    expect(plan.today).toMatchObject({
      plan: { openingRange: { rvol: 1 }, source: "ibkr" },
    });
    expect(plan.intraday).toMatchObject({
      sources: [{ sessions: 6, source: "ibkr" }],
    });
    const history = urls.filter((url) => url.startsWith(HISTORY_CONFIG.url));
    expect(new URL(history[0] as string).searchParams.get("useRTH")).toBe("0");
  });

  it("leaves the planned session out of its own gap history", async () => {
    useUpstream({ charts: { AAA: () => yahooChart(gapped(UP)) } }, AFTER_OPEN);
    const plan = await clientFor({
      marketBars: marketBars({
        // The third bar is the planned day.
        "AAA:1d": dailyColumns([FLAT, UP, UP], "2026-12-07"),
      }),
    }).plan({ symbol: "AAA" });
    expect(plan.gapFill).toMatchObject({ sessions: 1, to: "2026-12-08" });
  });

  it("shares a read that still runs", async () => {
    let answer: (response: Response) => void = () => undefined;
    let calls = 0;
    const { fetch } = upstream({
      charts: { AAA: () => yahooChart(gapped(UP)) },
    });
    setIntradayPlannerOptionsForTesting({
      fetch: (url) => {
        calls += 1;
        return calls === 1
          ? new Promise((resolve) => {
              answer = resolve;
            })
          : fetch(url);
      },
      now: () => AFTER_OPEN,
    });
    const client = clientFor({ marketBars: marketBars({ "AAA:1d": DAILY }) });
    vi.useFakeTimers();
    try {
      const first = client.plan({ symbol: "AAA" });
      await vi.waitFor(() => expect(calls).toBe(1));
      const second = client.plan({ symbol: "AAA", targetR: 2 });
      await vi.advanceTimersByTimeAsync(7000);
      expect(calls).toBe(1);
      answer(yahooChart(gapped(UP)));
      expect((await first).today.status).toBe("ready");
      expect((await second).today.status).toBe("ready");
      expect(calls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts its own read when a shared one hangs", async () => {
    const { fetch } = upstream({
      charts: { AAA: () => yahooChart(gapped(UP)) },
    });
    let calls = 0;
    setIntradayPlannerOptionsForTesting({
      // The first read never answers and never sees its abort, like a request that ended.
      fetch: (url) => {
        calls += 1;
        return calls === 1 ? new Promise(() => undefined) : fetch(url);
      },
      now: () => AFTER_OPEN,
    });
    const client = clientFor({ marketBars: marketBars({ "AAA:1d": DAILY }) });
    vi.useFakeTimers();
    try {
      void client.plan({ symbol: "AAA" });
      await vi.waitFor(() => expect(calls).toBe(1));
      const second = client.plan({ symbol: "AAA" });
      await vi.advanceTimersByTimeAsync(41_000);
      expect((await second).today.status).toBe("ready");
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names a document without bars, and keeps at most eight live series", async () => {
    const names = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
    const urls = useUpstream(
      {
        charts: {
          ...Object.fromEntries(
            names.map((name) => [name, () => yahooChart(gapped(UP))])
          ),
          EMPTY: () => yahooChart([]),
          NONE: () => Response.json({}),
        },
      },
      AFTER_OPEN
    );
    const client = clientFor({
      marketBars: marketBars(
        Object.fromEntries(
          [...names, "EMPTY", "NONE", "BRK.B"].map((name) => [
            `${name}:1d`,
            DAILY,
          ])
        )
      ),
    });
    expect((await client.plan({ symbol: "NONE" })).today).toMatchObject({
      reason: "Yahoo has no bars for this symbol",
    });
    expect((await client.plan({ symbol: "EMPTY" })).today).toMatchObject({
      reason: "Yahoo has no bars for this symbol",
    });
    expect((await client.plan({ symbol: "BRK.B" })).intraday).toEqual({
      reason: "No whole intraday session in the available bars",
      status: "missing",
    });
    for (const symbol of names) await client.plan({ symbol });
    const before = urls.length;
    await client.plan({ symbol: "I" });
    expect(urls).toHaveLength(before);
    await client.plan({ symbol: "A" });
    expect(urls).toHaveLength(before + 1);
  });

  it("uses the real clock and fetch by default", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 503 }))
    );
    const t = Date.now() - (Date.now() % 86_400_000);
    const day = new Date(t).toISOString().slice(0, 10);
    const recent = dailyColumns(
      Array.from({ length: 30 }, () => FLAT),
      new Date(t - 60 * 86_400_000).toISOString().slice(0, 10)
    );
    const plan = await clientFor({
      marketBars: marketBars({ "AAA:1d": recent }),
    }).plan({ symbol: "AAA" });
    expect(plan.asOf.toISOString() >= day).toBe(true);
    expect(plan.today).toMatchObject({
      reason: "Yahoo chart returned HTTP 503",
    });
  });

  it("maps missing and failing storage", async () => {
    useUpstream({ charts: {} }, AFTER_OPEN);
    await expect(clientFor({}).plan({ symbol: "AAA" })).rejects.toMatchObject({
      code: "STORAGE_ERROR",
      message: expect.stringContaining("Bar storage is not configured"),
    });
    await expect(
      clientFor({ marketBars: marketBars({}) }).plan({ symbol: "AAA" })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "No stored daily bars for this symbol",
    });
    await expect(
      clientFor({
        marketBars: marketBars({
          "AAA:1d": dailyColumns([FLAT, FLAT], "2016-01-04"),
        }),
      }).plan({ symbol: "AAA" })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "The stored daily bars hold no session of the chosen history",
    });
    await expect(
      clientFor({
        marketBars: {
          getSeries: async () => {
            throw new Error("database password leaked");
          },
        },
      }).plan({ symbol: "AAA" })
    ).rejects.toMatchObject({
      code: "STORAGE_ERROR",
      message:
        "Bar storage: the read of the stored bars failed; no plan was made; retry",
    });
  });

  it("refuses other symbols, settings and callers", async () => {
    const client = clientFor({ marketBars: marketBars({ "AAA:1d": DAILY }) });
    for (const input of [
      { symbol: "ES=F" },
      { symbol: "^GSPC" },
      { barMinutes: 15 as const, rangeMinutes: 5 as const, symbol: "AAA" },
      { rangeMinutes: 7 as 5, symbol: "AAA" },
    ])
      await expect(client.plan(input)).rejects.toMatchObject({ status: 400 });
    await expect(
      clientFor({}, null, []).plan({ symbol: "AAA" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("intradayPlanner.gappers", () => {
  const SINCE_CLOSE = "2026-12-08T21:30:00Z";

  it("ranks the session's gappers with volume, 8-K, headline and fill history", async () => {
    useUpstream(
      {
        charts: {
          AAA: () => yahooChart(gapped(UP)),
          BBB: () => yahooChart(gapped([95, 96, 94, 95], 100)),
          FLAT: () => yahooChart(gapped(FLAT)),
          NEW: () => yahooChart(bars({ day: DAY, open: [UP], until: 595 })),
        },
        headlines: () =>
          rss(
            "Aaa Corp and Bbb Corp agree to a merger",
            "Tue, 08 Dec 2026 22:00:00 GMT"
          ),
        sec: () => secFeed(SINCE_CLOSE, "items 2.02 and 9.01"),
      },
      AFTER_OPEN
    );
    const output = await clientFor({
      marketBars: marketBars({ "AAA:1d": DAILY }),
      watchlist: watchlist("AAA", "BBB", "FLAT", "NEW", "GONE", "ES=F"),
    }).gappers({});
    expect(output).toMatchObject({
      asOf: AFTER_OPEN,
      day: DAY,
      phase: "regular",
      quoteErrors: [
        { reason: "No closing bar for 2026-12-08", symbol: "NEW" },
        { reason: "Yahoo chart returned HTTP 404", symbol: "GONE" },
        { reason: "Not a US stock or ETF ticker", symbol: "ES=F" },
      ],
      scanned: 6,
      watchlistSize: 6,
    });
    expect(output.gappers.map((gapper) => gapper.symbol)).toEqual([
      "BBB",
      "AAA",
    ]);
    expect(output.gappers[1]).toMatchObject({
      catalyst: { kind: "earnings", secConfirmed: true, status: "found" },
      direction: "up",
      filings: [{ dateOnly: false, source: "edgar" }],
      fill: { bucket: "2-4", count: 2, rate: { rate: 0.5 } },
      headlines: [{ tags: expect.arrayContaining(["deal"]) }],
      openIndicated: false,
      priorClose: 100,
      rvol: { basis: "session", source: "yahoo", value: 2 },
      scoreParts: { catalyst: 40, gap: 9, rvol: 12 },
      sourceErrors: [],
    });
    expect(output.gappers[0]).toMatchObject({ direction: "down", fill: null });
  });

  it("drops items from before the prior close, or after a finished session", async () => {
    const run = async (updated: string, now: Date) => {
      reset();
      useUpstream(
        {
          charts: {
            AAA: () => yahooChart(bars(...past(), { day: DAY, open: [UP] })),
          },
          sec: () => secFeed(updated, "2.02"),
        },
        now
      );
      const { gappers } = await clientFor({
        watchlist: watchlist("AAA"),
      }).gappers({ minGapPct: 1 });
      return gappers[0]?.catalyst;
    };
    const evening = newYorkTime(DAY, 1100);
    expect(await run("2026-12-08T20:59:00Z", AFTER_OPEN)).toEqual({
      status: "none",
    });
    expect(await run("2026-12-08T21:00:00Z", AFTER_OPEN)).toMatchObject({
      status: "found",
    });
    expect(await run("2026-12-09T21:00:00Z", evening)).toMatchObject({
      status: "found",
    });
    expect(await run("2026-12-09T21:30:00Z", evening)).toEqual({
      status: "none",
    });
  });

  it("reads premarket volume from IBKR for the two largest gappers only", async () => {
    const charts = {
      AAA: () => yahooChart(indicated([110, 110, 110, 110])),
      BBB: () => yahooChart(indicated([92, 92, 92, 92])),
      CCC: () => yahooChart(indicated([103, 103, 103, 103])),
    };
    const urls = useUpstream(
      {
        charts,
        history: (url) =>
          new URL(url).searchParams.get("symbol") === "AAA"
            ? historyResponse(
                url,
                toHistory(
                  indicated([110, 110, 110, 110], { premarketVolume: 50 })
                ),
                { fetchedAt: "2026-12-09T14:00:00Z" }
              )
            : new Response("no", { status: 503 }),
      },
      PREMARKET
    );
    const { gappers, phase } = await clientFor(
      { watchlist: watchlist("CCC", "BBB", "AAA") },
      HISTORY_CONFIG
    ).gappers({});
    expect(phase).toBe("premarket");
    const rvol = Object.fromEntries(
      gappers.map((gapper) => [gapper.symbol, gapper.rvol])
    );
    expect(rvol).toEqual({
      AAA: {
        baselineSessions: 6,
        basis: "premarket",
        source: "ibkr",
        status: "ready",
        value: 4,
      },
      BBB: { reason: expect.any(String), status: "missing" },
      CCC: { reason: "Yahoo has no premarket volume", status: "missing" },
    });
    expect(gappers.every((gapper) => gapper.openIndicated)).toBe(true);
    const asked = urls.filter((url) =>
      url.startsWith(`${HISTORY_CONFIG.url}/bars`)
    );
    expect(asked).toHaveLength(2);
  });

  it("keeps the IBKR volume on a refresh, and names the pacing limit", async () => {
    let now = PREMARKET;
    const price: Ohlc = [110, 110, 110, 110];
    const { fetch, urls } = upstream({
      charts: Object.fromEntries(
        ["AAA", "BBB", "CCC", "DDD"].map((symbol) => [
          symbol,
          () => yahooChart(indicated(price)),
        ])
      ),
      history: (url) =>
        historyResponse(
          url,
          toHistory(indicated(price, { premarketVolume: 50 })),
          { fetchedAt: "2026-12-09T14:00:00Z" }
        ),
    });
    setIntradayPlannerOptionsForTesting({ fetch, now: () => now });
    const asked = () =>
      urls.filter((url) => url.startsWith(`${HISTORY_CONFIG.url}/bars`)).length;
    const read = async (...symbols: string[]) =>
      (
        await clientFor(
          { watchlist: watchlist(...symbols) },
          HISTORY_CONFIG
        ).gappers({})
      ).gappers.map((gapper) => gapper.rvol);
    const first = await read("AAA", "BBB");
    expect(first).toMatchObject([{ value: 4 }, { value: 4 }]);
    now = new Date(PREMARKET.getTime() + IBKR_PACING.windowMs - 1);
    expect(await read("AAA", "BBB")).toEqual(first);
    expect(asked()).toBe(2);
    expect(await read("CCC", "DDD")).toEqual(
      new Array(2).fill({
        reason: "IBKR allows two history requests a minute; refresh later",
        status: "missing",
      })
    );
  });

  it("counts the pacing window from the IBKR call, not from the start of the request", async () => {
    let now = PREMARKET;
    const price: Ohlc = [110, 110, 110, 110];
    const slowQuotes = 30_000;
    const { fetch, urls } = upstream({
      charts: {
        AAA: () => {
          now = new Date(PREMARKET.getTime() + slowQuotes);
          return yahooChart(indicated(price));
        },
      },
      history: (url) =>
        historyResponse(
          url,
          toHistory(indicated(price, { premarketVolume: 50 })),
          { fetchedAt: "2026-12-09T14:00:00Z" }
        ),
    });
    setIntradayPlannerOptionsForTesting({ fetch, now: () => now });
    const client = clientFor({ watchlist: watchlist("AAA") }, HISTORY_CONFIG);
    await client.gappers({});
    // A minute after the request, but only half a minute after the IBKR call: still shared.
    now = new Date(PREMARKET.getTime() + IBKR_PACING.windowMs + 1);
    await client.gappers({});
    expect(
      urls.filter((url) => url.startsWith(`${HISTORY_CONFIG.url}/bars`))
    ).toHaveLength(1);
  });

  it("does not use an IBKR copy of the day before", async () => {
    const early = newYorkTime(DAY, 242);
    const price: Ohlc = [110, 110, 110, 110];
    const first: PlannerBar = {
      c: 110,
      h: 110,
      l: 110,
      o: 110,
      source: "yahoo",
      t: newYorkTime(DAY, 240).getTime(),
      v: 0,
    };
    useUpstream(
      {
        charts: { AAA: () => yahooChart([...bars(...past()), first]) },
        history: (url) =>
          historyResponse(url, toHistory(indicated(price)), {
            fetchedAt: "2026-12-09T08:59:00Z",
          }),
      },
      early
    );
    const { gappers } = await clientFor(
      { watchlist: watchlist("AAA") },
      HISTORY_CONFIG
    ).gappers({});
    expect(gappers[0]?.rvol).toEqual({
      reason: `No IBKR bars for ${DAY} yet`,
      status: "missing",
    });
  });

  it("calls the catalyst unknown when IBKR headlines were not asked", async () => {
    const symbols = ["AAA", "BBB", "CCC"];
    useUpstream(
      {
        charts: Object.fromEntries(
          symbols.map((symbol) => [symbol, () => yahooChart(gapped(UP))])
        ),
      },
      AFTER_OPEN
    );
    const { gappers } = await clientFor(
      { watchlist: watchlist(...symbols) },
      HISTORY_CONFIG
    ).gappers({});
    // The first answer is HTTP 503, which ends IBKR for this load.
    expect(gappers.map((gapper) => gapper.catalyst)).toEqual(
      new Array(3).fill({ status: "not-read" })
    );
    expect(gappers.flatMap((gapper) => gapper.sourceErrors)).toContain(
      "IBKR news: no answer on this load"
    );
  });

  it("falls back to stored OpenBB 8-K filings when EDGAR fails, and stays honest about it", async () => {
    const row = (
      formType: string,
      filingDate: string,
      description: string
    ) => ({
      accessionNumber: "0000000001-26-000001",
      cik: "1",
      description,
      filingDate,
      formType,
      reportDate: null,
      symbol: "AAA",
      url: "https://www.sec.gov/Archives/stored.htm",
    });
    const failing = {
      charts: { AAA: () => yahooChart(gapped(UP)) },
      sec: () => new Response("busy", { status: 503 }),
    };
    useUpstream(failing, AFTER_OPEN);
    const secFilings = vi.fn(async () => [
      row("8-K", DAY, "8-K (items 1.01,9.01)"),
      row("8-K", "2026-12-07", "too old"),
      row("8-K", "2026-12-10", "too new"),
      row("8-K", "2026-12-08", "items 2.02"),
    ]);
    const stored = await clientFor({
      openbb: { secFilings },
      watchlist: watchlist("AAA"),
    }).gappers({});
    expect(secFilings).toHaveBeenCalledWith("AAA", 10, ["8-K", "8-K/A"]);
    expect(stored.gappers[0]).toMatchObject({
      catalyst: { kind: "deal", secConfirmed: true },
      filings: [
        {
          dateOnly: true,
          filedAt: new Date("2026-12-09T00:00:00Z"),
          source: "openbb",
          title: "AAA filed a 8-K",
        },
        // Dated on the prior day, maybe before its close: shown, but it does not make earnings.
        {
          filedAt: new Date("2026-12-08T00:00:00Z"),
          items: [{ code: "2.02" }],
        },
      ],
      sourceErrors: [expect.stringMatching(/^filings: /u)],
    });
    // After the close the same filing may be younger than the session: shown, not scored.
    useUpstream(
      {
        ...failing,
        charts: {
          AAA: () => yahooChart(bars(...past(), { day: DAY, open: [UP] })),
        },
      },
      newYorkTime(DAY, 1100)
    );
    const evening = await clientFor({
      openbb: { secFilings },
      watchlist: watchlist("AAA"),
    }).gappers({});
    expect(evening.gappers[0]).toMatchObject({
      catalyst: { status: "not-read" },
      filings: [{ dateOnly: true }, { dateOnly: true }],
    });
    useUpstream(failing, AFTER_OPEN);
    // Neither OpenBB nor daily storage is wired: the catalyst is unknown, not absent.
    const bare = await clientFor({ watchlist: watchlist("AAA") }).gappers({});
    expect(bare.gappers[0]).toMatchObject({
      catalyst: { status: "not-read" },
      fill: null,
    });
  });

  it("reports a failed storage read per gapper", async () => {
    useUpstream(
      {
        charts: { AAA: () => yahooChart(gapped(UP)) },
        sec: () => new Response("busy", { status: 503 }),
      },
      AFTER_OPEN
    );
    const down = async () => {
      throw new Error("connection string leaked");
    };
    const { gappers } = await clientFor({
      marketBars: { getSeries: down },
      openbb: { secFilings: down },
      watchlist: watchlist("AAA"),
    }).gappers({});
    expect(gappers[0]?.sourceErrors.slice(1)).toEqual([
      "stored filings: database request failed",
      "stored daily bars: database request failed",
    ]);
  });

  it("treats a fund without SEC filer as answered, and has no fill rate for a suspect gap or old bars", async () => {
    useUpstream(
      {
        charts: {
          AAA: () => yahooChart(gapped(UP)),
          FUND: () => yahooChart(gapped([150, 151, 149, 150])),
        },
      },
      AFTER_OPEN
    );
    const { gappers } = await clientFor({
      marketBars: marketBars({
        "AAA:1d": dailyColumns([FLAT, FLAT], "2016-01-04"),
        "FUND:1d": DAILY,
      }),
      watchlist: watchlist("FUND", "AAA"),
    }).gappers({});
    const fund = gappers.find((gapper) => gapper.symbol === "FUND");
    expect(fund).toMatchObject({
      catalyst: { status: "none" },
      fill: null,
      sourceErrors: [],
    });
    expect(gappers.find((gapper) => gapper.symbol === "AAA")?.fill).toBeNull();
    expect(NO_SEC_FILER_REASON).toBe("no SEC filer matches this symbol");
  });

  it("maps missing and failing watchlist storage", async () => {
    await expect(clientFor({}).gappers({})).rejects.toMatchObject({
      code: "STORAGE_ERROR",
      message: expect.stringContaining("Watchlist storage is not configured"),
    });
    await expect(
      clientFor({
        watchlist: {
          listByUser: async () => {
            throw new Error("down");
          },
        },
      }).gappers({})
    ).rejects.toMatchObject({
      code: "STORAGE_ERROR",
      message:
        "Watchlist storage: the read failed; no gapper was ranked; retry",
    });
    await expect(
      clientFor({}).gappers({ minGapPct: 4 as 5 })
    ).rejects.toMatchObject({ status: 400 });
  });
});
