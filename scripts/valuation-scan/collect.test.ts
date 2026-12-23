import { describe, expect, it } from "vitest";

import {
  lastSessionDate,
  runValuationScanCollect,
  sessionOpen,
  type ValuationScanCollectIo,
} from "./collect.ts";
import { DURATION_TAGS, INSTANT_TAGS } from "./sec.ts";

// 2026-12-23 17:00 New York, after the close: annual CY2024-CY2026, quarters CY2024Q1-CY2026Q4,
// instants CY2024Q2I-CY2026Q3I.
const NOW = Date.parse("2026-12-23T22:00:00Z");
const KEY = "test-write-key-never-printed";
const ORIGIN = "https://vertex.test";
const PUSH_URL = `${ORIGIN}/api/orpc/valuationScan/collect`;
const FRAME_COUNT = DURATION_TAGS.length * 15 + INSTANT_TAGS.length * 10;

const LOW_FLOORS = {
  equity: 0.2,
  marketCap: 0.2,
  netIncomeTtm: 0.2,
  revenueTtm: 0.2,
  rows: 1,
};

type Fact = Readonly<{ cik: number; start?: string; end: string; val: number }>;
type Step = Response | Error | string | (() => Response);

const nasdaqRow = (symbol: string, lastsale: string, marketCap: string) => ({
  country: "United States",
  industry: "Industrial Machinery",
  lastsale,
  marketCap,
  name: `${symbol} Common Stock`,
  sector: "Industrials",
  symbol,
});

/**
 * SIF (CIK 90168): fiscal year ends September 30 (not the calendar year). FY2025 revenue 100,
 * net income 5; nine months to June 2026 revenue 78 (prior nine months 72), net income 3 (prior
 * 3): trailing twelve months 106 and 5 through 2026-06-30, read from a 3-quarter year-to-date
 * chain. Market cap 50 (millions): P/S 0.47, P/B 1.25, LT debt/equity 0.125 → full.
 * ACME (CIK 1000): calendar year, 2-quarter chain, market cap 1,000: P/S 4.5 → outside.
 */
const M = 1_000_000;
const sifFrames: Record<string, Fact[]> = {
  "LongTermDebtNoncurrent/CY2026Q2I": [
    { cik: 90_168, end: "2026-06-30", val: 5 * M },
  ],
  "NetIncomeLoss/CY2025": [
    { cik: 90_168, end: "2025-09-30", start: "2024-10-01", val: 5 * M },
  ],
  "Revenues/CY2024": [
    { cik: 90_168, end: "2024-09-30", start: "2023-10-01", val: 90 * M },
  ],
  "Revenues/CY2025": [
    { cik: 90_168, end: "2025-09-30", start: "2024-10-01", val: 100 * M },
    { cik: 1000, end: "2025-12-31", start: "2025-01-01", val: 200 * M },
    // An issuer outside the universe.
    { cik: 4242, end: "2025-12-31", start: "2025-01-01", val: 7 * M },
  ],
  "StockholdersEquity/CY2025Q3I": [
    { cik: 90_168, end: "2025-09-30", val: 38 * M },
  ],
  "StockholdersEquity/CY2026Q2I": [
    { cik: 90_168, end: "2026-06-30", val: 40 * M },
  ],
};
const quarters: [string, number, string, string, number][] = [
  // [period, cik, start, end, revenue]
  ["CY2024Q4", 90_168, "2024-10-01", "2024-12-31", 24],
  ["CY2025Q1", 90_168, "2025-01-01", "2025-03-31", 24],
  ["CY2025Q2", 90_168, "2025-04-01", "2025-06-30", 24],
  ["CY2025Q4", 90_168, "2025-10-01", "2025-12-31", 25],
  ["CY2026Q1", 90_168, "2026-01-01", "2026-03-31", 26],
  ["CY2026Q2", 90_168, "2026-04-01", "2026-06-30", 27],
  ["CY2025Q1", 1000, "2025-01-01", "2025-03-31", 50],
  ["CY2025Q2", 1000, "2025-04-01", "2025-06-30", 55],
  ["CY2026Q1", 1000, "2026-01-01", "2026-03-31", 60],
  ["CY2026Q2", 1000, "2026-04-01", "2026-06-30", 65],
];

const framesWith = (extra: Record<string, Fact[]> = {}) => {
  const frames = new Map<string, Fact[]>(Object.entries(sifFrames));
  for (const [period, cik, start, end, revenue] of quarters) {
    const add = (tag: string, val: number) => {
      const key = `${tag}/${period}`;
      frames.set(key, [...(frames.get(key) ?? []), { cik, end, start, val }]);
    };
    add("Revenues", revenue * M);
    if (cik === 90_168) add("NetIncomeLoss", M);
  }
  for (const [key, facts] of Object.entries(extra))
    frames.set(key, [...(frames.get(key) ?? []), ...facts]);
  return frames;
};

const tickers = {
  "0": { cik_str: 90_168, ticker: "SIF", title: "SIFCO INDUSTRIES INC" },
  "1": { cik_str: 1000, ticker: "ACME", title: "ACME CORP" },
  "2": { cik_str: 1_067_983, ticker: "BRK-B", title: "BERKSHIRE HATHAWAY INC" },
};

const nasdaq = {
  data: {
    rows: [
      nasdaqRow("SIF", "$8.10", "50000000.00"),
      nasdaqRow("ACME", "$40.00", "1000000000.00"),
      nasdaqRow("BRK/B", "$480.00", ""),
      nasdaqRow("NOCIK", "$1.00", "0.00"),
      nasdaqRow("ABR^D", "$20.00", ""),
    ],
  },
};

type Harness = Readonly<{
  io: ValuationScanCollectIo;
  out: string[];
  err: string[];
  sleeps: number[];
  requests: { url: string; init: RequestInit }[];
}>;

const harness = (
  options: Readonly<{
    argv?: readonly string[];
    env?: Record<string, string | undefined>;
    frames?: Map<string, Fact[]>;
    /** Answers by URL, used in order before the default answer. */
    steps?: Record<string, Step[]>;
    nasdaq?: unknown;
    /** null keeps the real run floors (default LOW_FLOORS: the fixtures are small). */
    floors?: null;
    pushes?: Step[];
    /** Start time of the run (default NOW, after the close). */
    start?: number;
  }> = {}
): Harness => {
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const requests: { url: string; init: RequestInit }[] = [];
  const frames = options.frames ?? framesWith();
  const steps = new Map(
    Object.entries(options.steps ?? {}).map(([url, list]) => [url, [...list]])
  );
  steps.set(PUSH_URL, [...(options.pushes ?? [])]);
  let clock = options.start ?? NOW;
  const answer = (url: string): Response => {
    if (url.startsWith("https://api.nasdaq.com/"))
      return Response.json(options.nasdaq ?? nasdaq);
    if (url === "https://www.sec.gov/files/company_tickers.json")
      return Response.json(tickers);
    const match = /frames\/us-gaap\/(\w+)\/USD\/(\w+)\.json$/u.exec(url);
    const data =
      match === null ? undefined : frames.get(`${match[1]}/${match[2]}`);
    return data === undefined
      ? new Response("not found", { status: 404 })
      : Response.json({ data });
  };
  const io: ValuationScanCollectIo = {
    argv: options.argv ?? [],
    env: options.env ?? {
      VERTEX_AGENT_API_KEY: KEY,
      VERTEX_ORIGIN: `${ORIGIN}/portal`,
      VERTEX_RESEARCH_CONTACT_EMAIL: "research@vertex.test",
    },
    fetch: async (url, init) => {
      requests.push({ init, url });
      const step = steps.get(url)?.shift();
      if (step === undefined) return answer(url);
      if (typeof step === "function") return step();
      if (step instanceof Response) return step;
      throw step;
    },
    ...(options.floors === null ? {} : { floors: LOW_FLOORS }),
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    stderr: { write: (text: string) => err.push(text) },
    stdout: { write: (text: string) => out.push(text) },
  };
  return { err, io, out, requests, sleeps };
};

const ok = () => Response.json({ json: { asOf: "2026-12-23", stored: 4 } });
const pushed = (run: Harness) => {
  const push = run.requests.filter((request) => request.url === PUSH_URL);
  return push.map((request) => JSON.parse(String(request.init.body)).json);
};

describe("lastSessionDate", () => {
  const at = (iso: string) => lastSessionDate(Date.parse(iso));

  it("is the New York date once its session has closed", () => {
    // 16:00 and 23:00 New York on Wednesday 2026-12-23.
    expect(at("2026-12-23T21:00:00Z")).toBe("2026-12-23");
    expect(at("2026-12-24T04:00:00Z")).toBe("2026-12-23");
  });

  it("is the session before while the market is open or not yet open", () => {
    // 15:59 and 08:00 New York on 2026-12-23.
    expect(at("2026-12-23T20:59:00Z")).toBe("2026-12-22");
    expect(at("2026-12-23T13:00:00Z")).toBe("2026-12-22");
    // 01:00 New York on Monday 2026-12-21: the Friday before.
    expect(at("2026-12-21T06:00:00Z")).toBe("2026-12-18");
  });

  it("closes at 13:00 on an early close", () => {
    expect(at("2026-12-24T17:59:00Z")).toBe("2026-12-23");
    expect(at("2026-12-24T18:00:00Z")).toBe("2026-12-24");
  });

  it("walks back over a holiday and a weekend", () => {
    // Christmas 2026-12-25 (Friday) and the weekend after: the early-close session of 12-24.
    expect(at("2026-12-25T23:00:00Z")).toBe("2026-12-24");
    expect(at("2026-12-26T20:00:00Z")).toBe("2026-12-24");
    expect(at("2026-12-28T14:00:00Z")).toBe("2026-12-24");
  });
});

describe("sessionOpen", () => {
  const at = (iso: string) => sessionOpen(Date.parse(iso));

  it("is true from the open to the close of a trading day only", () => {
    // 09:29, 09:30, 15:59 and 16:00 New York on 2026-12-23.
    expect(at("2026-12-23T14:29:00Z")).toBe(false);
    expect(at("2026-12-23T14:30:00Z")).toBe(true);
    expect(at("2026-12-23T20:59:00Z")).toBe(true);
    expect(at("2026-12-23T21:00:00Z")).toBe(false);
    // Early close 13:00 on 2026-12-24, Christmas and a Saturday.
    expect(at("2026-12-24T18:00:00Z")).toBe(false);
    expect(at("2026-12-25T16:00:00Z")).toBe(false);
    expect(at("2026-12-26T16:00:00Z")).toBe(false);
  });
});

describe("runValuationScanCollect", () => {
  it("pushes nothing while the session is open, but a dry run still reads", async () => {
    const start = Date.parse("2026-12-23T16:00:00Z");
    const run = harness({ start });
    expect(await runValuationScanCollect(run.io)).toBe(0);
    expect(run.requests).toEqual([]);
    expect(run.out.join("")).toContain("the NYSE session is open");
    const dry = harness({ argv: ["--dry-run"], start });
    expect(await runValuationScanCollect(dry.io)).toBe(0);
    expect(dry.requests.length).toBeGreaterThan(0);
    expect(pushed(dry)).toEqual([]);
  });

  it("pushes one row per stock with the SEC fields of its CIK", async () => {
    const run = harness({ pushes: [ok()] });
    expect(await runValuationScanCollect(run.io)).toBe(0);
    expect(run.err).toEqual([]);
    const [body] = pushed(run);
    expect(body).toMatchObject({
      asOf: "2026-12-23",
      collectedAt: "2026-12-23T22:00:00.000Z",
      source:
        "Nasdaq screener; SEC XBRL frames CY2024-CY2026, CY2024Q1-CY2026Q4, CY2024Q2I-CY2026Q3I; company_tickers",
      universe: 5,
    });
    expect(body.rows).toEqual([
      {
        balanceDate: "2026-06-30",
        cik: "90168",
        equity: 40 * M,
        industry: "Industrial Machinery",
        longTermDebt: 5 * M,
        longTermDebtReported: true,
        marketCap: 50 * M,
        name: "SIF Common Stock",
        netIncomeTtm: 5 * M,
        price: 8.1,
        revenueTtm: 106 * M,
        sector: "Industrials",
        symbol: "SIF",
        ttmThrough: "2026-06-30",
      },
      {
        balanceDate: null,
        cik: "1000",
        equity: null,
        industry: "Industrial Machinery",
        longTermDebt: null,
        longTermDebtReported: null,
        marketCap: 1000 * M,
        name: "ACME Common Stock",
        netIncomeTtm: null,
        price: 40,
        // 200 + (60 + 65) - (50 + 55)
        revenueTtm: 220 * M,
        sector: "Industrials",
        symbol: "ACME",
        ttmThrough: "2026-06-30",
      },
      expect.objectContaining({
        cik: "1067983",
        marketCap: null,
        revenueTtm: null,
        symbol: "BRK-B",
      }),
      expect.objectContaining({
        cik: null,
        equity: null,
        marketCap: null,
        revenueTtm: null,
        symbol: "NOCIK",
      }),
    ]);

    const push = run.requests.find((request) => request.url === PUSH_URL);
    expect(push?.init.method).toBe("POST");
    expect(push?.init.headers).toEqual({
      "content-type": "application/json",
      origin: ORIGIN,
      "x-api-key": KEY,
    });
    const sec = run.requests.filter((request) =>
      ["www.sec.gov", "data.sec.gov"].includes(new URL(request.url).hostname)
    );
    expect(sec).toHaveLength(1 + FRAME_COUNT);
    for (const request of sec)
      expect(request.init.headers).toEqual({
        accept: "application/json",
        "user-agent": "Vertex Research research@vertex.test",
      });
    const nasdaqRequest = run.requests[0];
    expect(nasdaqRequest?.init.headers).toMatchObject({
      "user-agent": expect.stringMatching(/^Mozilla\/5\.0 /u),
    });
    // Sequential SEC requests, at most 5 a second.
    expect(run.sleeps).toEqual(new Array(FRAME_COUNT).fill(200));

    const summary = JSON.parse(run.out[0] ?? "");
    expect(summary).toEqual({
      asOf: "2026-12-23",
      dryRun: false,
      frames: {
        facts: expect.any(Number),
        fetched: 18,
        missing: FRAME_COUNT - 18,
      },
      rows: 4,
      skipped: 1,
      universe: 5,
      withCik: 3,
      withEquity: 1,
      withRevenue: 2,
    });
    expect(run.out[1]).toBe(
      'push: ok {"json":{"asOf":"2026-12-23","stored":4}}\n'
    );
    expect([...run.out, ...run.err].join("")).not.toContain(KEY);
  });

  it("prints counts and the SIF sample on a dry run without a key, and pushes nothing", async () => {
    // Four more full-list issuers: only the first three are printed as samples.
    const extra: Record<string, Fact[]> = {};
    const names: Record<
      string,
      { cik_str: number; ticker: string; title: string }
    > = {
      ...tickers,
    };
    const rows = [...nasdaq.data.rows];
    for (const [index, symbol] of ["FULA", "FULB", "FULC", "FULD"].entries()) {
      const cik = 2000 + index;
      names[symbol] = { cik_str: cik, ticker: symbol, title: symbol };
      rows.push(nasdaqRow(symbol, "$5.00", "10000000.00"));
      const add = (key: string, fact: Fact) => {
        extra[key] = [...(extra[key] ?? []), fact];
      };
      add("Revenues/CY2025", {
        cik,
        end: "2025-12-31",
        start: "2025-01-01",
        val: 20 * M,
      });
      add("NetIncomeLoss/CY2025", {
        cik,
        end: "2025-12-31",
        start: "2025-01-01",
        val: M,
      });
      add("StockholdersEquity/CY2025Q4I", {
        cik,
        end: "2025-12-31",
        val: 10 * M,
      });
    }
    const run = harness({
      argv: ["--dry-run"],
      env: {},
      frames: framesWith(extra),
      nasdaq: { data: { rows } },
      steps: {
        "https://www.sec.gov/files/company_tickers.json": [
          Response.json(names),
        ],
      },
    });
    expect(await runValuationScanCollect(run.io)).toBe(0);
    expect(run.err).toEqual([]);
    expect(run.requests.some((request) => request.url === PUSH_URL)).toBe(
      false
    );
    expect(run.requests[1]?.init.headers).toMatchObject({
      "user-agent": "Vertex Research owner@example.com",
    });
    const lines = run.out.map((line) => JSON.parse(line));
    expect(lines[0]).toMatchObject({ dryRun: true, rows: 8, withRevenue: 6 });
    // SIF and FULA-FULD full, ACME outside (P/S 4.5), BRK-B and NOCIK undecided (no data).
    expect(lines[1]).toEqual({
      lists: { full: 5, outside: 1, undecided: 2, wide: 0 },
      priceToSalesUnderOne: 5,
    });
    expect(lines.slice(2).map((line) => line.sample.symbol)).toEqual([
      "SIF",
      "FULA",
      "FULB",
      "FULC",
    ]);
    expect(lines[2].sample).toMatchObject({
      list: "full",
      revenueTtm: 106 * M,
      rules: {
        longTermDebtToEquity: 0.125,
        netMargin: 5 / 106,
        priceToBook: 1.25,
        priceToSales: 50 / 106,
      },
    });
  });

  it("retries a push once after 5 seconds on 5xx, 408, 429 or a network error", async () => {
    for (const first of [
      new Response("busy", { status: 503 }),
      new Response("timeout", { status: 408 }),
      new Response("slow down", { status: 429 }),
      new Error("socket hang up"),
    ]) {
      const run = harness({ pushes: [first, ok()] });
      expect(await runValuationScanCollect(run.io)).toBe(0);
      expect(pushed(run)).toHaveLength(2);
      expect(run.sleeps.at(-1)).toBe(5000);
      expect(run.out.at(-1)).toMatch(/^push: ok /u);
    }
  });

  it("fails when the push fails twice or is refused", async () => {
    const twice = harness({
      pushes: [
        new Response("a", { status: 500 }),
        new Response("b", { status: 502 }),
      ],
    });
    expect(await runValuationScanCollect(twice.io)).toBe(1);
    expect(twice.err).toEqual(["push: HTTP 502 b\n"]);

    const refused = harness({
      pushes: [() => new Response("bad input", { status: 400 })],
    });
    expect(await runValuationScanCollect(refused.io)).toBe(1);
    expect(pushed(refused)).toHaveLength(1);
    expect(refused.err).toEqual(["push: HTTP 400 bad input\n"]);

    const network = harness({
      pushes: [new Error("reset"), new Error("reset again")],
    });
    expect(await runValuationScanCollect(network.io)).toBe(1);
    expect(network.err).toEqual([
      "valuation scan collect failed: reset again\n",
    ]);
    expect([...network.out, ...network.err].join("")).not.toContain(KEY);
  });

  it("needs VERTEX_ORIGIN and VERTEX_AGENT_API_KEY for a real run", async () => {
    for (const env of [
      { VERTEX_AGENT_API_KEY: KEY },
      { VERTEX_ORIGIN: ORIGIN },
      { VERTEX_AGENT_API_KEY: " ", VERTEX_ORIGIN: ORIGIN },
    ]) {
      const run = harness({ env });
      expect(await runValuationScanCollect(run.io)).toBe(1);
      expect(run.requests).toEqual([]);
      expect(run.err).toEqual([
        "valuation scan collect: VERTEX_ORIGIN and VERTEX_AGENT_API_KEY are required (or use --dry-run)\n",
      ]);
    }
    const badOrigin = harness({
      env: { VERTEX_AGENT_API_KEY: KEY, VERTEX_ORIGIN: "not a url" },
    });
    expect(await runValuationScanCollect(badOrigin.io)).toBe(1);
    expect(badOrigin.err[0]).toMatch(/^valuation scan collect failed: /u);
  });

  it("rejects an unknown argument", async () => {
    const run = harness({ argv: ["--push-now"] });
    expect(await runValuationScanCollect(run.io)).toBe(2);
    expect(run.err).toEqual([
      "unknown argument --push-now\nusage: vertex-valuation-scan-collect [--dry-run]\n",
    ]);
  });

  it("fails with a clear message when a source changes shape or fails", async () => {
    const cases: [Parameters<typeof harness>[0], RegExp][] = [
      [
        { nasdaq: { data: null } },
        /^valuation scan collect failed: Nasdaq screener response changed shape \(data: /u,
      ],
      [
        {
          steps: {
            "https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true":
              [new Response("denied", { status: 403 })],
          },
        },
        /Nasdaq screener returned HTTP 403/u,
      ],
      [
        {
          steps: {
            "https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true":
              ["offline", "still offline"],
          },
        },
        /^valuation scan collect failed: still offline\n$/u,
      ],
      [
        {
          steps: {
            "https://www.sec.gov/files/company_tickers.json": [
              Response.json({ "0": { ticker: "SIF" } }),
            ],
          },
        },
        /SEC company_tickers changed shape/u,
      ],
      [
        {
          steps: {
            "https://data.sec.gov/api/xbrl/frames/us-gaap/Revenues/USD/CY2024.json":
              [
                new Response("busy", { status: 500 }),
                new Response("busy", { status: 500 }),
              ],
          },
        },
        /SEC frame Revenues\/CY2024 returned HTTP 500/u,
      ],
      [
        {
          steps: {
            "https://data.sec.gov/api/xbrl/frames/us-gaap/Revenues/USD/CY2024.json":
              [Response.json({ rows: [] })],
          },
        },
        /SEC frame Revenues changed shape \(data: /u,
      ],
      [
        { nasdaq: { data: { rows: [] } } },
        /collect input is invalid \(rows: /u,
      ],
    ];
    for (const [options, message] of cases) {
      const run = harness({ ...options, pushes: [ok()] });
      expect(await runValuationScanCollect(run.io)).toBe(1);
      expect(run.err.join("")).toMatch(message);
      expect(pushed(run)).toEqual([]);
    }
  });

  it("pushes nothing when a source answered short", async () => {
    const short = harness({ floors: null, pushes: [ok()] });
    expect(await runValuationScanCollect(short.io)).toBe(1);
    expect(short.err).toEqual([
      "valuation scan collect failed: the run is too thin, nothing pushed (4 rows, need 3000)\n",
    ]);
    expect(pushed(short)).toEqual([]);

    // Every SEC frame answers 404: no fundamentals at all.
    const noFrames = harness({ frames: new Map(), pushes: [ok()] });
    expect(await runValuationScanCollect(noFrames.io)).toBe(1);
    expect(noFrames.err.join("")).toContain(
      "0 of 4 rows have revenueTtm, need 1"
    );
    expect(pushed(noFrames)).toEqual([]);

    const noEquity = framesWith();
    for (const key of [...noEquity.keys()])
      if (key.startsWith("StockholdersEquity/")) noEquity.delete(key);
    const half = harness({ frames: noEquity, pushes: [ok()] });
    expect(await runValuationScanCollect(half.io)).toBe(1);
    expect(half.err.join("")).toContain("0 of 4 rows have equity, need 1");
    expect(pushed(half)).toEqual([]);

    // Nasdaq blanks every market cap.
    const noCaps = harness({
      nasdaq: {
        data: {
          rows: nasdaq.data.rows.map((row) => ({ ...row, marketCap: "" })),
        },
      },
      pushes: [ok()],
    });
    expect(await runValuationScanCollect(noCaps.io)).toBe(1);
    expect(noCaps.err.join("")).toContain("0 of 4 rows have marketCap, need 1");
    expect(pushed(noCaps)).toEqual([]);

    // A dry run says that a real run would push nothing.
    const dry = harness({ argv: ["--dry-run"], floors: null });
    expect(await runValuationScanCollect(dry.io)).toBe(0);
    expect(JSON.parse(dry.out.at(-1) ?? "")).toEqual({
      thin: "4 rows, need 3000",
      wouldPush: false,
    });
  });

  it("keeps close share-class caps and drops caps too far apart to be one company", async () => {
    const capsOf = async (classCap: string) => {
      const run = harness({
        nasdaq: {
          data: {
            rows: [
              ...nasdaq.data.rows,
              // Same CIK as ACME (market cap 1,000 million).
              nasdaqRow("ACME/B", "$41.00", classCap),
            ],
          },
        },
        pushes: [ok()],
      });
      expect(await runValuationScanCollect(run.io)).toBe(0);
      return pushed(run)[0]
        .rows.filter((row: { cik: string | null }) => row.cik === "1000")
        .map((row: { marketCap: number | null }) => row.marketCap);
    };
    expect(await capsOf("1500000000.00")).toEqual([1000 * M, 1500 * M]);
    expect(await capsOf("400000000.00")).toEqual([null, null]);
  });

  it("retries once when the connection drops while a body is read", async () => {
    const dropped = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("terminated"));
          },
        })
      );
    const run = harness({
      pushes: [ok()],
      steps: {
        "https://data.sec.gov/api/xbrl/frames/us-gaap/Revenues/USD/CY2025.json":
          [dropped],
      },
    });
    expect(await runValuationScanCollect(run.io)).toBe(0);
    expect(run.sleeps).toContain(5000);
    expect(pushed(run)[0].rows[0].revenueTtm).toBe(106 * M);
  });

  it("retries a SEC frame once after a transient answer", async () => {
    const run = harness({
      pushes: [ok()],
      steps: {
        "https://data.sec.gov/api/xbrl/frames/us-gaap/Revenues/USD/CY2025.json":
          [new Response("timeout", { status: 408 })],
      },
    });
    expect(await runValuationScanCollect(run.io)).toBe(0);
    expect(run.sleeps).toContain(5000);
    expect(pushed(run)[0].rows[0].revenueTtm).toBe(106 * M);
  });
});
