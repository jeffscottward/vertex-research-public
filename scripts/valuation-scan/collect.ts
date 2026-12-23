// Whole-market valuation scan collector (QuantVPS timer, weekdays after the close).
// Usage: VERTEX_ORIGIN=https://vertex.example VERTEX_AGENT_API_KEY=... bun run vertex:valuation-scan:collect [--dry-run]
// It reads every US listed stock from the Nasdaq screener (price, market cap), maps tickers to
// SEC CIKs (company_tickers.json), reads revenue, net income, equity and long-term debt for every
// filer from the SEC XBRL frames API (sequential, at most 5 requests a second) and pushes one row
// per stock to valuationScan.collect with an operator agent WRITE key. The server applies the four
// valuation rules and stores the run. asOf is the last completed NYSE session (a catch-up run on a
// weekend or holiday keeps the date of the session before). --dry-run fetches and computes, prints counts and sample
// rows, and pushes nothing. Research only: no orders, nothing here can place or change an order.
// The key is never printed.

import {
  type ValuationScanCollectInput,
  ValuationScanCollectInputSchema,
  type ValuationScanCollectRow,
} from "../../packages/api/src/contracts/valuation-scan.ts";
import { classifyValuation } from "../../packages/api/src/valuation-screen.ts";
import {
  closeMinutes,
  isTradingDay,
  nyTime,
  OPEN_MINUTES,
} from "../breadth-90/calendar.ts";
import {
  addFrame,
  cikFor,
  DURATION_TAGS,
  describePlan,
  type FactStore,
  type FrameKind,
  frameUrl,
  INSTANT_TAGS,
  parseCompanyTickers,
  planFrames,
  SEC_TICKERS_URL,
  secFieldsOf,
  secUserAgent,
} from "./sec.ts";
import {
  describeIssues,
  NASDAQ_HEADERS,
  NASDAQ_SCREENER_URL,
  parseNasdaqScreener,
  type UniverseStock,
} from "./universe.ts";

/** Fewest rows, and the smallest share of rows with each value. */
export type RunFloors = Readonly<{
  rows: number;
  equity: number;
  marketCap: number;
  netIncomeTtm: number;
  revenueTtm: number;
}>;

export type ValuationScanCollectIo = Readonly<{
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Current time in milliseconds (Date.now). */
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Floors of a run to push (default RUN_FLOORS); tests use a small universe. */
  floors?: RunFloors;
  stdout: Readonly<{ write: (text: string) => unknown }>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
}>;

const PROCEDURE = "valuationScan/collect";
const FETCH_TIMEOUT_MS = 120_000;
const PUSH_TIMEOUT_MS = 120_000;
const RETRY_DELAY_MS = 5000;
/** SEC fair access allows 10 requests a second; the scan uses half. */
const SEC_MIN_GAP_MS = 200;
/**
 * Floors of a usable run. The US market has several thousand listed stocks, and most of them report
 * us-gaap figures (2026-12-22: 5,882 rows; 91% with a market cap, 82% equity, 66% revenue, 62% net
 * income). A run below a floor means a source answered short, so it is not pushed: it would replace
 * the run of its date or become the newest one.
 */
const RUN_FLOORS: RunFloors = {
  equity: 0.6,
  marketCap: 0.7,
  netIncomeTtm: 0.45,
  revenueTtm: 0.45,
  rows: 3000,
};
/** Caps of two share classes of one issuer further apart than this are not both the whole company. */
const MAX_CLASS_CAP_RATIO = 1.5;
const SAMPLE_SYMBOLS = ["SIF"];
const SAMPLE_FULL = 3;

const isTransient = (status: number): boolean =>
  status >= 500 || status === 408 || status === 429;

type Answer<T> = Readonly<{ body: T; ok: boolean; status: number }>;

/**
 * One request with its body, retried once after 5 seconds on 5xx, 408, 429 or a network error
 * (also one while the body is read).
 */
const send = async <T>(
  io: ValuationScanCollectIo,
  url: string,
  init: () => RequestInit,
  read: (response: Response) => Promise<T>,
  before?: () => Promise<void>
): Promise<Answer<T>> => {
  for (let attempt = 1; ; attempt += 1) {
    await before?.();
    try {
      const response = await io.fetch(url, init());
      if (attempt === 2 || !isTransient(response.status))
        return {
          body: await read(response),
          ok: response.ok,
          status: response.status,
        };
    } catch (error) {
      if (attempt === 2) throw error;
    }
    await io.sleep(RETRY_DELAY_MS);
  }
};

/** The JSON body of a success; an error answer has no body to read. */
const jsonBody = async (response: Response): Promise<unknown> =>
  response.ok ? await response.json() : null;

const okBody = (answer: Answer<unknown>, label: string): unknown => {
  if (!answer.ok) throw new Error(`${label} returned HTTP ${answer.status}`);
  return answer.body;
};

const DAY_MS = 864e5;

/**
 * Date of the last completed NYSE session at an instant: the New York date once that day's
 * session has closed (13:00 on an early close), else the trading day before it. A catch-up run on
 * a weekend or a holiday reads the prices of the session before.
 */
export const lastSessionDate = (ms: number): string => {
  const { date, minutes } = nyTime(new Date(ms));
  if (isTradingDay(date) && minutes >= closeMinutes(date)) return date;
  let day = date;
  do {
    day = new Date(Date.parse(`${day}T12:00:00Z`) - DAY_MS)
      .toISOString()
      .slice(0, 10);
  } while (!isTradingDay(day));
  return day;
};

/** True while an NYSE session is open: Nasdaq prices are intraday, not the close of `asOf`. */
export const sessionOpen = (ms: number): boolean => {
  const { date, minutes } = nyTime(new Date(ms));
  return (
    isTradingDay(date) &&
    minutes >= OPEN_MINUTES &&
    minutes < closeMinutes(date)
  );
};

/**
 * Issuers whose share classes have market caps too far apart (UONE $8M and UONEK $4M on 2026-12-22):
 * at least one is the cap of the class only, and against the revenue of the whole company it shows a
 * false low P/S. The caps of these issuers are unknown.
 */
const mixedClassCaps = (
  matched: readonly Readonly<{ cik: string | null; stock: UniverseStock }>[]
): ReadonlySet<string> => {
  const range = new Map<string, readonly [low: number, high: number]>();
  for (const { cik, stock } of matched) {
    if (cik === null || stock.marketCap === null) continue;
    const [low, high] = range.get(cik) ?? [stock.marketCap, stock.marketCap];
    range.set(cik, [
      Math.min(low, stock.marketCap),
      Math.max(high, stock.marketCap),
    ]);
  }
  return new Set(
    [...range]
      .filter(([, [low, high]]) => high / low > MAX_CLASS_CAP_RATIO)
      .map(([cik]) => cik)
  );
};

const collect = async (
  io: ValuationScanCollectIo
): Promise<
  Readonly<{
    input: ValuationScanCollectInput;
    summary: Record<string, unknown>;
  }>
> => {
  let lastSecAt = Number.NEGATIVE_INFINITY;
  const paceSec = async () => {
    const wait = lastSecAt + SEC_MIN_GAP_MS - io.now();
    if (wait > 0) await io.sleep(wait);
    lastSecAt = io.now();
  };
  const secHeaders = {
    accept: "application/json",
    "user-agent": secUserAgent(io.env),
  };
  const get = (headers: Record<string, string>) => () => ({
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  const now = io.now();
  const asOf = lastSessionDate(now);
  const universe = parseNasdaqScreener(
    okBody(
      await send(io, NASDAQ_SCREENER_URL, get(NASDAQ_HEADERS), jsonBody),
      "Nasdaq screener"
    )
  );
  const tickers = parseCompanyTickers(
    okBody(
      await send(io, SEC_TICKERS_URL, get(secHeaders), jsonBody, paceSec),
      "SEC company_tickers"
    )
  );
  const matched = universe.stocks.map((stock) => ({
    cik: cikFor(stock.symbol, tickers),
    stock,
  }));
  const wanted = new Set(
    matched.flatMap(({ cik }) => (cik === null ? [] : [cik]))
  );

  const plan = planFrames(asOf);
  const frames: [string, FrameKind, readonly string[]][] = [
    ...DURATION_TAGS.flatMap((tag): [string, FrameKind, string[]][] => [
      [tag, "annual", [...plan.annual]],
      [tag, "quarter", [...plan.quarters]],
    ]),
    ...INSTANT_TAGS.map((tag): [string, FrameKind, string[]] => [
      tag,
      "instant",
      [...plan.instants],
    ]),
  ];
  const store: FactStore = new Map();
  const counts = { facts: 0, fetched: 0, missing: 0 };
  for (const [tag, kind, periods] of frames)
    for (const period of periods) {
      const url = frameUrl(tag, period);
      const answer = await send(io, url, get(secHeaders), jsonBody, paceSec);
      if (answer.status === 404) {
        counts.missing += 1;
        continue;
      }
      const body = okBody(answer, `SEC frame ${tag}/${period}`);
      counts.fetched += 1;
      counts.facts += addFrame(store, wanted, tag, kind, body);
    }

  const mixed = mixedClassCaps(matched);
  const rows: ValuationScanCollectRow[] = matched.map(({ cik, stock }) => ({
    ...stock,
    cik,
    marketCap: cik !== null && mixed.has(cik) ? null : stock.marketCap,
    ...secFieldsOf(cik === null ? undefined : store.get(cik)),
  }));
  const input = ValuationScanCollectInputSchema.safeParse({
    asOf,
    collectedAt: new Date(now).toISOString(),
    rows,
    source: `Nasdaq screener; SEC XBRL frames ${describePlan(plan)}; company_tickers`,
    universe: universe.universe,
  });
  if (!input.success)
    throw new Error(
      `collect input is invalid (${describeIssues(input.error)})`
    );
  const summary = {
    asOf,
    frames: counts,
    rows: rows.length,
    skipped: universe.skipped,
    universe: universe.universe,
    withCik: rows.filter((row) => row.cik !== null).length,
    withEquity: rows.filter((row) => row.equity !== null).length,
    withRevenue: rows.filter((row) => row.revenueTtm !== null).length,
  };
  return { input: input.data, summary };
};

const classify = (row: ValuationScanCollectRow) =>
  classifyValuation({
    equity: row.equity,
    longTermDebt: row.longTermDebt,
    marketCap: row.marketCap,
    netIncomeTtm: row.netIncomeTtm,
    price: row.price,
    revenueTtm: row.revenueTtm,
  });

/** Counts by list and a few sample rows (SIF when present, then the first full-list rows). */
const dryRunReport = (rows: readonly ValuationScanCollectRow[]): string[] => {
  const lists = { full: 0, outside: 0, undecided: 0, wide: 0 };
  let priceToSalesUnderOne = 0;
  const samples: unknown[] = [];
  const full: unknown[] = [];
  for (const row of rows) {
    const metrics = classify(row);
    lists[metrics.list] += 1;
    for (const rule of metrics.rules)
      if (rule.id === "priceToSales" && rule.value !== null && rule.value < 1)
        priceToSalesUnderOne += 1;
    const sample = {
      ...row,
      list: metrics.list,
      rules: Object.fromEntries(
        metrics.rules.map((rule) => [rule.id, rule.value])
      ),
    };
    if (SAMPLE_SYMBOLS.includes(row.symbol)) samples.push(sample);
    else if (metrics.list === "full" && full.length < SAMPLE_FULL)
      full.push(sample);
  }
  return [
    JSON.stringify({ lists, priceToSalesUnderOne }),
    ...[...samples, ...full].map((sample) => JSON.stringify({ sample })),
  ];
};

const push = async (
  io: ValuationScanCollectIo,
  origin: string,
  apiKey: string,
  body: ValuationScanCollectInput
): Promise<boolean> => {
  const payload = JSON.stringify({ json: body });
  const answer = await send(
    io,
    `${origin}/api/orpc/${PROCEDURE}`,
    () => ({
      body: payload,
      headers: {
        "content-type": "application/json",
        origin,
        "x-api-key": apiKey,
      },
      method: "POST",
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    }),
    (response) => response.text()
  );
  const text = answer.body.slice(0, 300);
  if (answer.ok) io.stdout.write(`push: ok ${text}\n`);
  else io.stderr.write(`push: HTTP ${answer.status} ${text}\n`);
  return answer.ok;
};

/** Why a run is too thin to push, or null when it is usable. */
const thinRun = (
  rows: readonly ValuationScanCollectRow[],
  floors: RunFloors
): string | null => {
  if (rows.length < floors.rows)
    return `${rows.length} rows, need ${floors.rows}`;
  for (const field of [
    "marketCap",
    "revenueTtm",
    "netIncomeTtm",
    "equity",
  ] as const) {
    const need = Math.ceil(rows.length * floors[field]);
    const known = rows.filter((row) => row[field] !== null).length;
    if (known < need)
      return `${known} of ${rows.length} rows have ${field}, need ${need}`;
  }
  return null;
};

const USAGE = "usage: vertex-valuation-scan-collect [--dry-run]";

/**
 * Runs one whole-market collect. Returns the process exit code: 0 on success, 1 on a failed
 * fetch, a changed response shape, missing configuration, a run too thin to push or a failed push,
 * 2 on a bad argument.
 */
export const runValuationScanCollect = async (
  io: ValuationScanCollectIo
): Promise<number> => {
  const unknown = io.argv.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) {
    io.stderr.write(`unknown argument ${unknown[0]}\n${USAGE}\n`);
    return 2;
  }
  const dryRun = io.argv.includes("--dry-run");
  const originText = io.env["VERTEX_ORIGIN"]?.trim() ?? "";
  const apiKey = io.env["VERTEX_AGENT_API_KEY"]?.trim() ?? "";
  if (!dryRun && (originText === "" || apiKey === "")) {
    io.stderr.write(
      "valuation scan collect: VERTEX_ORIGIN and VERTEX_AGENT_API_KEY are required (or use --dry-run)\n"
    );
    return 1;
  }
  // A manual run or a boot catch-up during the session would store intraday prices under the
  // previous session's date and replace its after-close run: skip it (the timer runs after the close).
  if (!dryRun && sessionOpen(io.now())) {
    io.stdout.write(
      "valuation scan collect: the NYSE session is open; nothing pushed (the scan runs after the close)\n"
    );
    return 0;
  }
  try {
    const origin = dryRun ? "" : new URL(originText).origin;
    const { input, summary } = await collect(io);
    io.stdout.write(`${JSON.stringify({ dryRun, ...summary })}\n`);
    const thin = thinRun(input.rows, io.floors ?? RUN_FLOORS);
    if (dryRun) {
      for (const line of dryRunReport(input.rows)) io.stdout.write(`${line}\n`);
      if (thin !== null)
        io.stdout.write(`${JSON.stringify({ thin, wouldPush: false })}\n`);
      return 0;
    }
    if (thin !== null)
      throw new Error(`the run is too thin, nothing pushed (${thin})`);
    return (await push(io, origin, apiKey, input)) ? 0 : 1;
  } catch (error) {
    io.stderr.write(
      `valuation scan collect failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return 1;
  }
};
