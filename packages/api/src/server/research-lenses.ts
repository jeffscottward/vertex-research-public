import type { SemanticEvent } from "@darkfactory/observability/port";
import {
  evaluateDeepValueHorizonAlignment,
  rotationMatrixHorizonAlignment,
} from "@darkfactory/shared/horizon-drivers";
import { screenWeek52WindowStats } from "@darkfactory/shared/indicators";
import { implement } from "@orpc/server";
import type { z } from "zod";
import { appContract } from "../contract.ts";
import {
  type DeepValueDocument,
  DeepValueDocumentSchema,
  type DeepValueOutput,
  type DeepValueScoreOutput,
  type RotationMatrixDocument,
  RotationMatrixDocumentSchema,
  type RotationMatrixOutput,
  type RotationPeriod,
} from "../contracts/research-lenses.ts";
import type { ValuationScreenRow } from "../contracts/valuation-screen.ts";
import {
  barsFromYahooChart,
  type CompanyFacts,
  CompanyFactsSchema,
  type DailyBar,
  factsFromBars,
  factsFromCompanyFacts,
  type YahooChart,
  YahooChartSchema,
} from "../deep-value-facts.ts";
import {
  type DeepValueFacts,
  scoreDeepValueTicker,
  withDeepValuePeers,
} from "../deep-value-score.ts";
import {
  classifyValuation,
  type ValuationFacts,
  valuationFactsFromCompanyFacts,
} from "../valuation-screen.ts";
import type { ApiContext } from "./context.ts";
import type { DeployStatusConfig, DeployStatusFetch } from "./deploy-status.ts";
import {
  DAILY_HISTORY_DURATION,
  historyDate,
  historyInstrument,
  LIVE_HISTORY_TIMEOUT_MS,
  loadMergedBars,
  windowFillBefore,
} from "./merged-bars.ts";
import { requireOperator } from "./operator-access.ts";
import { readCappedText } from "./portfolio-monitor.ts";
import { researchUserAgent } from "./research-contact.ts";
import { utcClock } from "./status-time.ts";

// Read-only research lenses. The rig data jobs (scripts/research-lenses collect-rotation-matrix.ts and
// collect-deep-value.ts) write JSON documents; they are served on the QuantVPS tailnet under
// VERTEX_RESEARCH_LENSES_URL (bearer VERTEX_DEPLOY_STATUS_TOKEN). GET only, bounded time and size,
// redirects never followed, schema parse, 60 s in-process cache. The on-demand TRUE SLAP score reads
// one year of daily bars (IBKR ADJUSTED_LAST history first, Yahoo Finance when IBKR cannot serve them
// and for days before IBKR's first bar) and SEC EDGAR XBRL facts. Messages never include the token or URL.

const LENS_TIMEOUT_MS = 20_000;
const LENS_DOCUMENT_MAX_BYTES = 16 * 1024 * 1024;
const LENS_CACHE_TTL_MS = 60_000;
// Large filers publish big companyfacts documents (tens of MiB).
const SEC_FACTS_MAX_BYTES = 64 * 1024 * 1024;
const SEC_TICKERS_MAX_BYTES = 8 * 1024 * 1024;
const SEC_TICKERS_TTL_MS = 24 * 60 * 60 * 1000;
const YAHOO_MAX_BYTES = 4 * 1024 * 1024;
// SEC asks automated clients for a descriptive User-Agent with a contact address.
export const secUserAgent = (): string => researchUserAgent("deep-value");
const YAHOO_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) vertex-research/deep-value";

export type ResearchLensErrorCode =
  | "NOT_CONFIGURED"
  | "NOT_FOUND"
  | "UNAVAILABLE"
  | "UPSTREAM_ERROR";

export class ResearchLensError extends Error {
  code: ResearchLensErrorCode;
  /** HTTP status of a non-200 answer; null when no answer arrived or the answer was 200. */
  readonly status: number | null;
  constructor(
    code: ResearchLensErrorCode,
    message: string,
    status: number | null = null
  ) {
    super(message);
    this.name = "ResearchLensError";
    this.code = code;
    this.status = status;
  }
}

export type ResearchLensOptions = Readonly<{
  /** Lens documents, SEC, Yahoo chart and IBKR history fetch. */
  fetch?: DeployStatusFetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => Date;
  /** IBKR history service (context.marketHistory) of the deep value score; absent = Yahoo only. */
  marketHistory?: DeployStatusConfig | null;
}>;

type JsonRequest = Readonly<{
  url: string;
  label: string;
  headers: Record<string, string>;
  maxBytes: number;
}>;

/** One bounded GET returning parsed JSON. HTTP 404 => NOT_FOUND; gateway errors and timeouts => UNAVAILABLE. */
export const fetchBoundedJson = async (
  request: JsonRequest,
  options: ResearchLensOptions = {}
): Promise<unknown> => {
  const doFetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? LENS_TIMEOUT_MS
  );
  const fail = (
    code: ResearchLensErrorCode,
    detail: string,
    status: number | null = null
  ) => new ResearchLensError(code, `${request.label} ${detail}`, status);
  try {
    let response: Response;
    try {
      response = await doFetch(request.url, {
        headers: { accept: "application/json", ...request.headers },
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      throw fail(
        "UNAVAILABLE",
        controller.signal.aborted ? "request timed out" : "request failed"
      );
    }
    if (response.status === 404)
      throw fail("NOT_FOUND", "returned HTTP 404", 404);
    if ([502, 503, 504].includes(response.status))
      throw fail(
        "UNAVAILABLE",
        `returned HTTP ${response.status}`,
        response.status
      );
    if (response.status !== 200)
      throw fail(
        "UPSTREAM_ERROR",
        `returned HTTP ${response.status}`,
        response.status
      );
    if (
      !/^application\/json\b/iu.test(response.headers.get("content-type") ?? "")
    )
      throw fail("UPSTREAM_ERROR", "returned an unexpected content type");
    let body: string;
    try {
      body = await readCappedText(response, request.maxBytes, (message) =>
        fail("UPSTREAM_ERROR", message.toLowerCase())
      );
    } catch (error) {
      if (error instanceof ResearchLensError) throw error;
      throw controller.signal.aborted
        ? fail("UNAVAILABLE", "request timed out")
        : fail("UPSTREAM_ERROR", "response could not be read");
    }
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw fail("UPSTREAM_ERROR", "response is not valid JSON");
    }
  } finally {
    clearTimeout(timer);
  }
};

const parseWith = <T extends z.ZodType>(
  schema: T,
  raw: unknown,
  label: string
): z.infer<T> => {
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw new ResearchLensError(
      "UPSTREAM_ERROR",
      `${label} failed schema validation`
    );
  return parsed.data;
};

type CachedDocument = Readonly<{ at: number; value: unknown }>;
const documentCache = new Map<string, CachedDocument>();
let tickerCache: Readonly<{ at: number; map: Map<string, SecTicker> }> | null =
  null;

export const clearResearchLensCacheForTesting = (): void => {
  yahooNames.clear();
  documentCache.clear();
  tickerCache = null;
};

const LENS_DOCUMENTS = {
  deepValue: {
    file: "deep-value.json",
    label: "Deep value scorecard",
    schema: DeepValueDocumentSchema,
  },
  rotation: {
    file: "rotation-matrix.json",
    label: "Rotation matrix",
    schema: RotationMatrixDocumentSchema,
  },
} as const;

interface LensDocuments {
  deepValue: DeepValueDocument;
  rotation: RotationMatrixDocument;
}

/** Loads one lens document from the tailnet service, with a 60 s cache. `at` is the fetch time. */
const loadLensDocument = async <K extends keyof LensDocuments>(
  config: DeployStatusConfig | null,
  kind: K,
  options: ResearchLensOptions
): Promise<{ at: Date; document: LensDocuments[K] }> => {
  const spec = LENS_DOCUMENTS[kind];
  if (config === null)
    throw new ResearchLensError(
      "NOT_CONFIGURED",
      "Research lens endpoint not configured (VERTEX_RESEARCH_LENSES_URL)"
    );
  const now = (options.now ?? (() => new Date()))().getTime();
  const key = `${config.url}|${kind}`;
  const cached = documentCache.get(key);
  if (cached !== undefined && now - cached.at < LENS_CACHE_TTL_MS)
    return {
      at: new Date(cached.at),
      document: cached.value as LensDocuments[K],
    };
  let raw: unknown;
  try {
    raw = await fetchBoundedJson(
      {
        headers: { authorization: `Bearer ${config.token}` },
        label: spec.label,
        maxBytes: options.maxBytes ?? LENS_DOCUMENT_MAX_BYTES,
        url: `${config.url.replace(/\/+$/u, "")}/${spec.file}`,
      },
      options
    );
  } catch (error) {
    // A missing file means the data job has not published yet.
    if (error instanceof ResearchLensError && error.code === "NOT_FOUND")
      throw new ResearchLensError(
        "NOT_FOUND",
        `${spec.label} not yet collected`
      );
    throw error;
  }
  const document = parseWith(spec.schema, raw, spec.label);
  documentCache.set(key, { at: now, value: document });
  return { at: new Date(now), document: document as LensDocuments[K] };
};

export const fetchRotationMatrix = async (
  config: DeployStatusConfig | null,
  period: RotationPeriod,
  options: ResearchLensOptions = {}
): Promise<RotationMatrixOutput> => {
  const { at, document } = await loadLensDocument(config, "rotation", options);
  return {
    ...document.periods[period],
    asOf: document.asOf,
    capLabels: document.capLabels,
    generatedAt: document.generatedAt,
    horizonAlignment: rotationMatrixHorizonAlignment(period),
    ours: document.ours,
    period,
    receivedAt: at.toISOString(),
    source: document.source ?? null,
    universeSize: document.universeSize,
  };
};

export const fetchDeepValue = async (
  config: DeployStatusConfig | null,
  options: ResearchLensOptions = {}
): Promise<DeepValueOutput> => {
  const { at, document } = await loadLensDocument(config, "deepValue", options);
  // Peer tables stay server-side; they feed the on-demand score only.
  const {
    industryMedians: _medians,
    industryBySymbol: _industries,
    ...view
  } = document;
  return {
    ...view,
    horizonAlignment: evaluateDeepValueHorizonAlignment({}),
    receivedAt: at.toISOString(),
  };
};

export type SecTicker = Readonly<{ cik: number; title: string }>;

/** SEC ticker -> { cik, title } map (company_tickers.json), cached for 24 h. */
export const secTickers = async (
  options: ResearchLensOptions
): Promise<Map<string, SecTicker>> => {
  const now = (options.now ?? (() => new Date()))().getTime();
  if (tickerCache !== null && now - tickerCache.at < SEC_TICKERS_TTL_MS)
    return tickerCache.map;
  const raw = await fetchBoundedJson(
    {
      headers: { "user-agent": secUserAgent() },
      label: "SEC ticker list",
      maxBytes: SEC_TICKERS_MAX_BYTES,
      url: "https://www.sec.gov/files/company_tickers.json",
    },
    options
  );
  const rows =
    typeof raw === "object" && raw !== null ? Object.values(raw) : [];
  const map = new Map<string, SecTicker>();
  for (const row of rows) {
    const { cik_str: cik, ticker, title } = row as Record<string, unknown>;
    if (
      typeof cik === "number" &&
      typeof ticker === "string" &&
      typeof title === "string"
    )
      map.set(ticker.toUpperCase(), { cik, title });
  }
  tickerCache = { at: now, map };
  return map;
};

const reason = (error: unknown): string =>
  error instanceof Error ? error.message : "request failed";

type DatedBar = DailyBar & Readonly<{ date: string }>;
// The last Yahoo display name per symbol (bounded by the operator's own requests).
const yahooNames = new Map<string, string | null>();
type ChartRow = NonNullable<YahooChart["chart"]["result"]>[number];
type ChartQuote = NonNullable<ChartRow["indicators"]["quote"]>[number];

type YahooYear = Readonly<{
  asOf: string | null;
  name: string | null;
  bars: DatedBar[];
}>;

/** One year of Yahoo daily bars with their dates, the chart name and the last bar date. */
const fetchYahooYear = async (
  symbol: string,
  options: ResearchLensOptions
): Promise<YahooYear> => {
  const yahooSymbol = symbol.replace(/[./]/gu, "-");
  const raw = await fetchBoundedJson(
    {
      headers: { "user-agent": YAHOO_USER_AGENT },
      label: "Yahoo chart",
      maxBytes: YAHOO_MAX_BYTES,
      url: `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=1y&interval=1d`,
    },
    options
  );
  const document = parseWith(YahooChartSchema, raw, "Yahoo chart");
  const chart = barsFromYahooChart(document);
  if (chart.bars.length === 0)
    throw new ResearchLensError("NOT_FOUND", "Yahoo chart has no daily bars");
  // Bars exist, so the first result has timestamps and closes. barsFromYahooChart keeps the rows
  // with a (finite) close in order; the same filter dates them.
  const [result] = document.chart.result as ChartRow[];
  const [quote] = (result as ChartRow).indicators.quote as ChartQuote[];
  const closes = (quote as ChartQuote).close as (number | null)[];
  const dates = ((result as ChartRow).timestamp as number[]).flatMap(
    (time, index) =>
      typeof closes[index] === "number" ? [historyDate(time)] : []
  );
  return {
    ...chart,
    bars: chart.bars.map((bar, index) => ({
      ...bar,
      date: dates[index] as string,
    })),
  };
};

/**
 * One year of daily price facts: IBKR ADJUSTED_LAST first (its newest close is the unadjusted last
 * price, and range and average use adjusted closes, as with Yahoo's adjclose), Yahoo for the whole
 * year when IBKR cannot serve it and for the days before IBKR's first bar.
 */
const priceFacts = async (
  symbol: string,
  options: ResearchLensOptions
): Promise<Partial<DeepValueFacts>> => {
  const instrument = historyInstrument(symbol);
  const config = options.marketHistory ?? null;
  // The clock is read only when IBKR may be asked (Yahoo-only reads never needed it).
  const now = config === null ? null : (options.now ?? (() => new Date()))();
  let yahoo: YahooYear | null = null;
  const merged = await loadMergedBars<DatedBar>({
    config,
    request:
      instrument?.secType === "STK"
        ? {
            ...instrument,
            barSize: "1 day",
            duration: DAILY_HISTORY_DURATION["1y"],
            whatToShow: "ADJUSTED_LAST",
          }
        : null,
    site: "research-lenses",
    ...(now === null
      ? {}
      : {
          fillBefore: historyDate(windowFillBefore(now, 365).getTime() / 1000),
          options: {
            ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            now: () => now,
            timeoutMs: LIVE_HISTORY_TIMEOUT_MS,
          },
        }),
    fromIbkr: (bar) => ({
      adj: bar.c,
      close: bar.c,
      date: historyDate(bar.t),
      volume: bar.v,
    }),
    keyOf: (bar) => bar.date,
    yahoo: async () => {
      yahoo = await fetchYahooYear(symbol, options);
      return yahoo.bars;
    },
  });
  const read = yahoo as YahooYear | null;
  // One name rule: the last Yahoo name for the symbol (never IBKR's contract name), else the SEC title.
  if (read !== null) yahooNames.set(symbol, read.name);
  const name = read?.name ?? yahooNames.get(symbol) ?? null;
  return {
    ...factsFromBars(merged.bars),
    asOf:
      merged.history === null
        ? (read as YahooYear).asOf
        : (merged.bars.at(-1) as DatedBar).date,
    ...(name === null ? {} : { name }),
  };
};

/**
 * Gather price facts and SEC fundamentals for one ticker. Errors per source are recorded. The parsed
 * SEC document is returned too, for screens that read more tags (the valuation screen).
 */
export const gatherDeepValueFacts = async (
  symbol: string,
  industry: string | undefined,
  options: ResearchLensOptions = {}
): Promise<{
  facts: DeepValueFacts;
  errors: string[];
  companyFacts: CompanyFacts | null;
}> => {
  const errors: string[] = [];
  let companyFacts: CompanyFacts | null = null;
  let facts: DeepValueFacts = {
    roles: ["requested"],
    symbol,
    ...(industry === undefined ? {} : { industry }),
  };
  try {
    facts = { ...facts, ...(await priceFacts(symbol, options)) };
  } catch (error) {
    errors.push(`prices: ${reason(error)}`);
  }
  try {
    const tickers = await secTickers(options);
    const hit = tickers.get(symbol.replace(".", "-")) ?? tickers.get(symbol);
    if (hit !== undefined) {
      facts = { ...facts, cik: hit.cik, name: facts.name ?? hit.title };
      const raw = await fetchBoundedJson(
        {
          headers: { "user-agent": secUserAgent() },
          label: "SEC companyfacts",
          maxBytes: SEC_FACTS_MAX_BYTES,
          url: `https://data.sec.gov/api/xbrl/companyfacts/CIK${String(hit.cik).padStart(10, "0")}.json`,
        },
        options
      ).catch((error: unknown) => {
        // A listed issuer without XBRL facts answers 404: score from prices only.
        if (error instanceof ResearchLensError && error.code === "NOT_FOUND")
          return null;
        throw error;
      });
      if (raw !== null) {
        companyFacts = parseWith(CompanyFactsSchema, raw, "SEC companyfacts");
        facts = {
          ...facts,
          ...factsFromCompanyFacts(
            companyFacts,
            (options.now ?? (() => new Date()))()
          ),
        };
      }
    }
  } catch (error) {
    errors.push(`sec: ${reason(error)}`);
  }
  return { companyFacts, errors, facts };
};

export const scoreDeepValueSymbol = async (
  config: DeployStatusConfig | null,
  symbol: string,
  options: ResearchLensOptions = {}
): Promise<DeepValueScoreOutput> => {
  // Peer medians and industry come from the last stored run, when present; otherwise score without peers.
  let stored: DeepValueDocument | null = null;
  try {
    stored = (await loadLensDocument(config, "deepValue", options)).document;
  } catch {
    stored = null;
  }
  const { facts, errors } = await gatherDeepValueFacts(
    symbol,
    stored?.industryBySymbol?.[symbol],
    options
  );
  if (errors.length === 2)
    throw new ResearchLensError(
      "NOT_FOUND",
      `No price or SEC data for ${symbol} (${errors.join("; ")})`
    );
  const peered = withDeepValuePeers(facts, stored?.industryMedians);
  const median =
    peered.peerEvSales === undefined
      ? null
      : { evSales: peered.peerEvSales, n: peered.peerCount as number };
  return { ...scoreDeepValueTicker(peered), errors, peerMedian: median };
};

/** One ticker on the valuation screen (reel DeuEgdKxJMe), from the same SEC and price fetch. */
export const screenValuationSymbol = async (
  symbol: string,
  options: ResearchLensOptions = {}
): Promise<ValuationScreenRow> => {
  const { facts, errors, companyFacts } = await gatherDeepValueFacts(
    symbol,
    undefined,
    options
  );
  if (errors.length === 2)
    throw new ResearchLensError(
      "NOT_FOUND",
      `No price or SEC data for ${symbol} (${errors.join("; ")})`
    );
  // A filer that reports mainly in another currency gets no fundamentals (as in the deep value score).
  const sec: ValuationFacts =
    companyFacts === null || facts.nonUsdFiler === true
      ? {}
      : valuationFactsFromCompanyFacts(companyFacts);
  const metrics = classifyValuation({
    equity: sec.equity ?? null,
    longTermDebt: sec.longTermDebt ?? null,
    netIncomeTtm: sec.netIncomeTtm?.value ?? null,
    price: facts.price ?? null,
    revenueTtm: sec.revenueTtm?.value ?? null,
    sharesOutstanding: facts.sharesOutstanding ?? null,
  });
  return {
    ...metrics,
    balanceDate: sec.balanceDate ?? null,
    equity: sec.equity ?? null,
    errors,
    longTermDebt: sec.longTermDebt ?? null,
    longTermDebtReported: sec.longTermDebtReported ?? null,
    name: facts.name ?? null,
    netIncomeTtm: sec.netIncomeTtm?.value ?? null,
    nonUsdFiler: facts.nonUsdFiler === true,
    price: facts.price ?? null,
    priceAsOf: facts.asOf ?? null,
    return1y: facts.return1y ?? null,
    revenueTtm: sec.revenueTtm?.value ?? null,
    rules: [...metrics.rules],
    symbol,
    ttmThrough: sec.revenueTtm?.through ?? null,
  };
};

const api = implement(appContract).$context<ApiContext>();

type ResearchLensErrorFactories = Readonly<
  Record<ResearchLensErrorCode, (options?: { message?: string }) => Error>
>;

let researchLensOptions: ResearchLensOptions = {};
export const setResearchLensOptionsForTesting = (
  options: ResearchLensOptions
): void => {
  researchLensOptions = options;
};

const mapFailure = (
  errors: unknown,
  error: unknown,
  fallback: string
): Error => {
  const failures = errors as ResearchLensErrorFactories;
  // The source did not answer or its gateway failed: name the time and the next step. Read-only.
  if (error instanceof ResearchLensError && error.code === "UNAVAILABLE")
    return failures.UNAVAILABLE({
      message: `${error.message} at ${utcClock(Date.now())}. Nothing was changed. Try again.`,
    });
  if (error instanceof ResearchLensError)
    return failures[error.code]({ message: error.message });
  return failures.UPSTREAM_ERROR({ message: fallback });
};

// Unexpected and gateway failures are reported as a semantic event with the
// request context, so a 502/503 from a lens is never silent. Reporting never
// fails the request.
const reportLensFailure = async (
  context: ApiContext,
  procedure:
    | "rotationMatrix"
    | "deepValue"
    | "deepValueScore"
    | "valuationScreen"
    | "week52Screen",
  error: unknown,
  attributes: Readonly<Record<string, string>> = {}
): Promise<void> => {
  if (context.semanticEvents === undefined) return;
  const code = error instanceof ResearchLensError ? error.code : null;
  // NOT_FOUND and NOT_CONFIGURED are typed answers, not failures.
  if (code === "NOT_FOUND" || code === "NOT_CONFIGURED") return;
  const event: SemanticEvent = {
    action: procedure,
    attributes,
    correlation: {
      ...(context.span?.correlation ?? {}),
      procedure: `researchLenses.${procedure}`,
      requestId: context.requestId,
    },
    entityType: "research-lens",
    errorCategory:
      code === "UNAVAILABLE"
        ? "source-down"
        : code === "UPSTREAM_ERROR"
          ? "upstream"
          : "unexpected",
    eventId: crypto.randomUUID(),
    name: `vertex.researchLenses.${procedure}`,
    occurredAt: new Date().toISOString(),
    outcome: "failure",
    source: "api",
  };
  try {
    await context.semanticEvents.emit(event);
  } catch {
    // Reporting never fails the request.
  }
};

const rotationMatrix = api.researchLenses.rotationMatrix
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    try {
      return await fetchRotationMatrix(
        context.researchLenses ?? null,
        input.period,
        researchLensOptions
      );
    } catch (error) {
      await reportLensFailure(context, "rotationMatrix", error);
      throw mapFailure(errors, error, "Rotation matrix request failed");
    }
  });

const deepValue = api.researchLenses.deepValue
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    try {
      return await fetchDeepValue(
        context.researchLenses ?? null,
        researchLensOptions
      );
    } catch (error) {
      await reportLensFailure(context, "deepValue", error);
      throw mapFailure(errors, error, "Deep value request failed");
    }
  });

const deepValueScore = api.researchLenses.deepValueScore
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    try {
      return await scoreDeepValueSymbol(
        context.researchLenses ?? null,
        input.symbol,
        { ...researchLensOptions, marketHistory: context.marketHistory ?? null }
      );
    } catch (error) {
      await reportLensFailure(context, "deepValueScore", error, {
        symbol: input.symbol,
      });
      throw mapFailure(errors, error, "Scoring failed");
    }
  });

const valuationScreen = api.researchLenses.valuationScreen
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    try {
      return await screenValuationSymbol(input.symbol, {
        ...researchLensOptions,
        marketHistory: context.marketHistory ?? null,
      });
    } catch (error) {
      await reportLensFailure(context, "valuationScreen", error, {
        symbol: input.symbol,
      });
      throw mapFailure(errors, error, "Valuation screen failed");
    }
  });

const week52Screen = api.researchLenses.week52Screen
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    try {
      const marketBars = context.repositories.marketBars;
      if (marketBars?.trailingWindowStats === undefined) {
        throw new ResearchLensError(
          "NOT_CONFIGURED",
          "Market bars repository not configured for 52-week proximity screen"
        );
      }
      const stats = await marketBars.trailingWindowStats("1d", 252, 20);
      const screened = screenWeek52WindowStats(
        stats.map((row) => ({
          asOf: new Date(row.asOfT).toISOString().slice(0, 10),
          avgVolume20: row.avgVolume20,
          barCount: row.barCount,
          close: row.close,
          high52: row.high52,
          latestVolume: row.latestVolume,
          low52: row.low52,
          symbol: row.symbol,
        })),
        {
          limit: input.limit,
          ...(input.maxPctBelowHigh === undefined
            ? {}
            : { maxPctBelowHigh: input.maxPctBelowHigh }),
          minPctAboveLow: input.minPctAboveLow,
          sortBy: input.sortBy,
        }
      );
      return {
        ...screened,
        generatedAt: (
          researchLensOptions.now ?? (() => new Date())
        )().toISOString(),
      };
    } catch (error) {
      await reportLensFailure(context, "week52Screen", error);
      throw mapFailure(errors, error, "52-week proximity screen failed");
    }
  });

export const researchLensesRouter = {
  deepValue,
  deepValueScore,
  rotationMatrix,
  valuationScreen,
  week52Screen,
};
