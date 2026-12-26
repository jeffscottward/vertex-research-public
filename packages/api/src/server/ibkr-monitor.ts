import { implement } from "@orpc/server";
import { z } from "zod";

import { appContract } from "../contract.ts";
import {
  type MarketVolatilityOutput,
  MarketVolatilityOutputSchema,
  type RoundHandleCheckOutput,
  RoundHandleCheckOutputSchema,
} from "../contracts/ibkr-monitor.ts";
import {
  IBKR_SCANNER_MAX_ROWS,
  IBKR_SCANNER_PRESET_INFO,
  IBKR_SCANNER_SYMBOL_PATTERN,
  type IbkrScannerOutput,
  IbkrScannerOutputSchema,
  type IbkrScannerPreset,
} from "../contracts/ibkr-scanner.ts";
import {
  PORTFOLIO_MONITOR_MAX_MESSAGES,
  PORTFOLIO_MONITOR_MAX_ROWS,
  type PortfolioGatewayState,
  type PortfolioMonitorExecution,
  type PortfolioMonitorOrder,
  type PortfolioMonitorOutput,
  PortfolioMonitorOutputSchema,
  type PortfolioMonitorPosition,
} from "../contracts/portfolio-monitor.ts";
import { type ApiContext, releaseRequestDatabase } from "./context.ts";
import type { DeployStatusFetch } from "./deploy-status.ts";
import { requireOperator } from "./operator-access.ts";
import {
  readCappedText,
  scrubPortfolioText,
  toPortfolioAccount,
  withholdOnModeMismatch,
} from "./portfolio-monitor.ts";
import { loadPortfolioRiskReport } from "./portfolio-risk.ts";

// Read-only proxy to the running ibkr-monitor server (IB client 195) on the Vertex host's loopback.
// ibkr-monitor stays the single IBKR reader: this module never opens an IB connection.
// Only the GET endpoints in IBKR_MONITOR_ALLOWED_PATHS can be requested. The 2FA/gateway-restart
// endpoint (/api/ibkr-2fa) and every POST are refused before any network call.

const IBKR_MONITOR_CLIENT_ID = 195;
const IBKR_MONITOR_TIMEOUT_MS = 10_000;
const IBKR_MONITOR_MAX_BYTES = 4 * 1024 * 1024;
export const IBKR_MONITOR_ALLOWED_PATHS = Object.freeze([
  "/api/snapshot",
  "/api/health",
  "/api/volatility",
  "/api/scanner",
] as const);
type IbkrMonitorPath = (typeof IBKR_MONITOR_ALLOWED_PATHS)[number];

type IbkrMonitorErrorCode = "NOT_CONFIGURED" | "UNAVAILABLE" | "UPSTREAM_ERROR";

export class IbkrMonitorError extends Error {
  code: IbkrMonitorErrorCode;
  constructor(code: IbkrMonitorErrorCode, message: string) {
    super(message);
    this.name = "IbkrMonitorError";
    this.code = code;
  }
}

type FetchIbkrMonitorOptions = Readonly<{
  fetch?: DeployStatusFetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => Date;
  /** Query of the request; the path stays on the allow-list. */
  query?: Readonly<Record<string, string>>;
  /** Text of an UNAVAILABLE answer by HTTP status, when the path gives the status one meaning. */
  unavailable?: Readonly<Record<number, string>>;
}>;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Returns the full URL for an allow-listed GET path on a loopback http base. Throws otherwise.
export const buildIbkrMonitorUrl = (base: string, path: string): string => {
  if (!(IBKR_MONITOR_ALLOWED_PATHS as readonly string[]).includes(path))
    throw new IbkrMonitorError(
      "UPSTREAM_ERROR",
      "ibkr-monitor path is not on the read-only allow-list"
    );
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    throw new IbkrMonitorError(
      "NOT_CONFIGURED",
      "ibkr-monitor endpoint is not a valid URL (IBKR_MONITOR_URL)"
    );
  }
  if (
    parsed.protocol !== "http:" ||
    !LOOPBACK_HOSTS.has(parsed.hostname) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  )
    throw new IbkrMonitorError(
      "NOT_CONFIGURED",
      "ibkr-monitor endpoint must be a plain loopback http URL (IBKR_MONITOR_URL)"
    );
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${path}`;
};

const num = z.number().finite().nullable().optional();
const str = z.string().max(400);
const ms = z.number().finite().nonnegative();

const UpstreamPositionSchema = z.object({
  avgPrice: num,
  costBasis: num,
  currency: str.optional().default(""),
  dailyPnl: num,
  desc: str.optional().default(""),
  id: z.union([z.string().max(40), z.number()]),
  last: num,
  marketValue: num,
  position: z.number().finite(),
  realized: num,
  secType: str,
  symbol: str,
  unrealized: num,
  unrealizedPct: num,
  weightPct: num,
});

const UpstreamOrderSchema = z.object({
  action: str,
  avgFill: num,
  clientId: z.number().int(),
  completedStatus: str.optional().default(""),
  completedTime: str.optional().default(""),
  conId: z.union([z.string().max(40), z.number()]),
  filledQty: num,
  key: str,
  lmt: num,
  ocaGroup: str.optional().default(""),
  orderId: z.number().int(),
  orderRef: str.optional().default(""),
  orderType: str,
  outsideRth: z.boolean().optional().default(false),
  parentKey: str.nullable().optional(),
  permId: z.number().int(),
  qty: num,
  remaining: num,
  secType: str,
  status: str,
  stop: num,
  symbol: str,
  tif: str.optional().default(""),
  trailPct: num,
});

const UpstreamExecutionSchema = z.object({
  avgPrice: num,
  commission: num,
  exchange: str.optional().default(""),
  execId: str,
  localSymbol: str.optional().default(""),
  orderRef: str.optional().default(""),
  permId: z.number().int().nullable().optional().default(null),
  price: num,
  realized: num,
  secType: str,
  shares: num,
  side: str,
  symbol: str,
  time: str,
});

// Only the fields the Portfolio tab uses are read; other ibkr-monitor fields are dropped.
const IbkrMonitorSnapshotSchema = z.object({
  // Absent from an ibkr-monitor version that does not report the account mode.
  account: z
    .object({
      mode: z.string().max(16).nullable(),
      modeConfirmedAt: ms.nullable(),
      modeError: z.string().max(32).nullable(),
      modeSource: z.string().max(16).nullable(),
    })
    .optional(),
  accountCount: z.number().int().nonnegative().optional(),
  completed: z.array(UpstreamOrderSchema).max(PORTFOLIO_MONITOR_MAX_ROWS),
  errors: z
    .array(
      z.object({ code: z.number().int(), msg: z.string().max(2000), t: ms })
    )
    .max(200)
    .optional()
    .default([]),
  executions: z.array(UpstreamExecutionSchema).max(PORTFOLIO_MONITOR_MAX_ROWS),
  orders: z.array(UpstreamOrderSchema).max(PORTFOLIO_MONITOR_MAX_ROWS),
  ordersAsOf: ms.nullable().optional(),
  pnl: z.object({ daily: num, realized: num, unrealized: num }),
  positions: z.array(UpstreamPositionSchema).max(PORTFOLIO_MONITOR_MAX_ROWS),
  status: z.object({
    bridge: z.string().max(40),
    dataAsOf: ms.nullable(),
    lastError: z.string().max(2000).nullable().optional(),
    serverTime: ms,
    // Start of the current bridge state (live since / down since). ibkr-monitor with account mode.
    since: ms.nullable().optional(),
    stale: z.boolean(),
  }),
  summary: z.record(z.string().max(60), z.number().finite().nullable()),
});

/** IBKR sends Double.MAX (~1.8e308) for "unset" values such as realized P&L on opening fills. */
const IBKR_UNSET = 1e300;
const nn = (value: number | null | undefined): number | null =>
  value === undefined ||
  value === null ||
  !Number.isFinite(value) ||
  Math.abs(value) >= IBKR_UNSET
    ? null
    : value;
const isoMs = (value: number): string =>
  new Date(Math.round(value)).toISOString();

// ibkr-monitor bridge states: connecting, live, disconnected, restarting.
export const ibkrBridgeGateway = (bridge: string): PortfolioGatewayState => {
  if (bridge === "live") return "live";
  if (
    bridge === "connecting" ||
    bridge === "restarting" ||
    bridge === "starting"
  )
    return "starting";
  return "disconnected";
};

const mapPosition = (
  row: z.infer<typeof UpstreamPositionSchema>
): PortfolioMonitorPosition => ({
  avgPrice: nn(row.avgPrice),
  costBasis: nn(row.costBasis),
  currency: scrubPortfolioText(row.currency, 8),
  dailyPnl: nn(row.dailyPnl),
  description: scrubPortfolioText(row.desc === "" ? row.symbol : row.desc, 80),
  id: scrubPortfolioText(String(row.id), 24),
  last: nn(row.last),
  marketValue: nn(row.marketValue),
  position: row.position,
  realized: nn(row.realized),
  secType: scrubPortfolioText(row.secType, 12),
  symbol: scrubPortfolioText(row.symbol, 24),
  unrealized: nn(row.unrealized),
  unrealizedPct: nn(row.unrealizedPct),
  weightPct: nn(row.weightPct),
});

const mapOrder = (
  order: z.infer<typeof UpstreamOrderSchema>
): PortfolioMonitorOrder => ({
  action: scrubPortfolioText(order.action, 8),
  avgFill: nn(order.avgFill),
  clientId: order.clientId,
  completedStatus: scrubPortfolioText(order.completedStatus, 200),
  completedTime: scrubPortfolioText(order.completedTime, 40),
  conId: scrubPortfolioText(String(order.conId), 24),
  filledQty: nn(order.filledQty),
  key: scrubPortfolioText(order.key, 80),
  limitPrice: nn(order.lmt),
  ocaGroup: scrubPortfolioText(order.ocaGroup, 80),
  orderId: order.orderId,
  orderRef: scrubPortfolioText(order.orderRef, 80),
  orderType: scrubPortfolioText(order.orderType, 24),
  outsideRth: order.outsideRth,
  parentKey:
    order.parentKey === null ||
    order.parentKey === undefined ||
    order.parentKey === ""
      ? null
      : scrubPortfolioText(order.parentKey, 80),
  permId: order.permId,
  qty: nn(order.qty),
  remaining: nn(order.remaining),
  secType: scrubPortfolioText(order.secType, 12),
  status: scrubPortfolioText(order.status, 40),
  stopPrice: nn(order.stop),
  symbol: scrubPortfolioText(order.symbol, 24),
  tif: scrubPortfolioText(order.tif, 12),
  trailPct: nn(order.trailPct),
});

// A parent key that points at no listed order is dropped, so the table never nests under a ghost.
const linkOrders = (
  orders: readonly PortfolioMonitorOrder[]
): PortfolioMonitorOrder[] => {
  const keys = new Set(orders.map((order) => order.key));
  return orders.map((order) =>
    order.parentKey === null ||
    (keys.has(order.parentKey) && order.parentKey !== order.key)
      ? order
      : { ...order, parentKey: null }
  );
};

const mapExecution = (
  execution: z.infer<typeof UpstreamExecutionSchema>
): PortfolioMonitorExecution => ({
  avgPrice: nn(execution.avgPrice),
  commission: nn(execution.commission),
  exchange: scrubPortfolioText(execution.exchange, 24),
  execId: scrubPortfolioText(execution.execId, 80),
  localSymbol: scrubPortfolioText(execution.localSymbol, 40),
  orderRef: scrubPortfolioText(execution.orderRef, 80),
  permId:
    execution.permId !== null && execution.permId > 0 ? execution.permId : null,
  price: nn(execution.price),
  realized: nn(execution.realized),
  secType: scrubPortfolioText(execution.secType, 12),
  shares: nn(execution.shares),
  side: scrubPortfolioText(execution.side, 8),
  symbol: scrubPortfolioText(execution.symbol, 24),
  time: scrubPortfolioText(execution.time, 40),
});

const summaryValue = (
  summary: Record<string, number | null>,
  tag: string
): number | null => nn(summary[tag]);

// Maps an ibkr-monitor /api/snapshot document to the Portfolio tab view. ibkr-monitor already
// derives per-share prices, P&L %, weights and parent keys; this keeps its values unchanged.
export const toIbkrMonitorOutput = (
  raw: unknown,
  receivedAt: Date
): PortfolioMonitorOutput => {
  const parsed = IbkrMonitorSnapshotSchema.safeParse(raw);
  if (!parsed.success)
    throw new IbkrMonitorError(
      "UPSTREAM_ERROR",
      "ibkr-monitor response failed schema validation"
    );
  const document = parsed.data;
  const gateway = ibkrBridgeGateway(document.status.bridge);
  const positions = document.positions.map(mapPosition);
  positions.sort(
    (left, right) =>
      Math.abs(right.marketValue ?? 0) - Math.abs(left.marketValue ?? 0)
  );
  const { summary } = document;
  const lastError = document.status.lastError;
  const output: PortfolioMonitorOutput = {
    // ibkr-monitor derives live/paper on the VPS (gateway trading mode + account code prefixes) and
    // sends only the word; account codes never reach this server.
    account: toPortfolioAccount({
      count: document.accountCount ?? 0,
      mode: document.account?.mode,
      modeConfirmedAt:
        document.account?.modeConfirmedAt === null ||
        document.account?.modeConfirmedAt === undefined
          ? null
          : isoMs(document.account.modeConfirmedAt),
      modeError: document.account?.modeError,
      modeSource: document.account?.modeSource,
      reported: document.account !== undefined,
    }),
    completed: linkOrders(document.completed.map(mapOrder)),
    executions: [...document.executions]
      .sort((left, right) => left.time.localeCompare(right.time))
      .map(mapExecution),
    messages: document.errors
      .slice(-PORTFOLIO_MONITOR_MAX_MESSAGES)
      .map((entry) => ({
        at: new Date(Math.round(entry.t * 1000)).toISOString(),
        code: entry.code,
        message: scrubPortfolioText(entry.msg, 200),
      })),
    orders: linkOrders(document.orders.map(mapOrder)),
    pnl: {
      daily: nn(document.pnl.daily),
      realized: nn(document.pnl.realized),
      unrealized: nn(document.pnl.unrealized),
    },
    positions,
    readOnly: true,
    source: "ibkr-gateway",
    status: {
      clientId: IBKR_MONITOR_CLIENT_ID,
      connected: gateway === "live",
      dataAsOf:
        document.status.dataAsOf === null
          ? null
          : isoMs(document.status.dataAsOf),
      gateway,
      generatedAt: isoMs(document.status.serverTime),
      lastError:
        lastError === null || lastError === undefined || lastError === ""
          ? null
          : scrubPortfolioText(lastError, 300),
      ordersAsOf:
        document.ordersAsOf === null || document.ordersAsOf === undefined
          ? null
          : isoMs(document.ordersAsOf),
      receivedAt: receivedAt.toISOString(),
      since:
        document.status.since === null || document.status.since === undefined
          ? null
          : isoMs(document.status.since),
    },
    summary: {
      availableFunds: summaryValue(summary, "AvailableFunds"),
      buyingPower: summaryValue(summary, "BuyingPower"),
      cushion: summaryValue(summary, "Cushion"),
      equityWithLoanValue: summaryValue(summary, "EquityWithLoanValue"),
      excessLiquidity: summaryValue(summary, "ExcessLiquidity"),
      grossPositionValue: summaryValue(summary, "GrossPositionValue"),
      initMarginReq: summaryValue(summary, "InitMarginReq"),
      leverage: summaryValue(summary, "Leverage"),
      lookAheadExcessLiquidity: summaryValue(
        summary,
        "LookAheadExcessLiquidity"
      ),
      maintMarginReq: summaryValue(summary, "MaintMarginReq"),
      netLiquidation: summaryValue(summary, "NetLiquidation"),
      settledCash: summaryValue(summary, "SettledCash"),
      totalCashValue: summaryValue(summary, "TotalCashValue"),
    },
  };
  return PortfolioMonitorOutputSchema.parse(withholdOnModeMismatch(output));
};

const upstreamFailure = (message: string) =>
  new IbkrMonitorError("UPSTREAM_ERROR", message);

// Only a 200 JSON answer is read; gateway errors mean the service is down.
const assertJsonResponse = (
  response: Response,
  unavailable: FetchIbkrMonitorOptions["unavailable"]
): void => {
  if (
    response.status === 502 ||
    response.status === 503 ||
    response.status === 504
  )
    throw new IbkrMonitorError(
      "UNAVAILABLE",
      unavailable?.[response.status] ??
        `ibkr-monitor returned HTTP ${response.status}`
    );
  if (response.status !== 200)
    throw upstreamFailure(`ibkr-monitor returned HTTP ${response.status}`);
  if (!/^application\/json\b/i.test(response.headers.get("content-type") ?? ""))
    throw upstreamFailure("ibkr-monitor returned an unexpected content type");
};

// GET one allow-listed ibkr-monitor endpoint and return its parsed JSON. No other method exists.
export const fetchIbkrMonitorJson = async (
  base: string | null,
  path: IbkrMonitorPath,
  options: FetchIbkrMonitorOptions = {}
): Promise<unknown> => {
  if (base === null || base === "")
    throw new IbkrMonitorError(
      "NOT_CONFIGURED",
      "ibkr-monitor endpoint not configured (IBKR_MONITOR_URL)"
    );
  const search = new URLSearchParams(options.query).toString();
  const url = `${buildIbkrMonitorUrl(base, path)}${search === "" ? "" : `?${search}`}`;
  const doFetch: DeployStatusFetch =
    options.fetch ?? ((target, init) => globalThis.fetch(target, init));
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? IBKR_MONITOR_TIMEOUT_MS
  );
  try {
    let response: Response;
    try {
      response = await doFetch(url, {
        headers: { accept: "application/json" },
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      throw new IbkrMonitorError(
        "UNAVAILABLE",
        controller.signal.aborted
          ? "ibkr-monitor request timed out"
          : "ibkr-monitor request failed"
      );
    }
    assertJsonResponse(response, options.unavailable);
    let body: string;
    try {
      body = await readCappedText(
        response,
        options.maxBytes ?? IBKR_MONITOR_MAX_BYTES,
        (message) => upstreamFailure(`ibkr-monitor ${message.toLowerCase()}`)
      );
    } catch (error) {
      if (error instanceof IbkrMonitorError) throw error;
      const aborted = controller.signal.aborted;
      throw new IbkrMonitorError(
        aborted ? "UNAVAILABLE" : "UPSTREAM_ERROR",
        aborted
          ? "ibkr-monitor request timed out"
          : "ibkr-monitor response could not be read"
      );
    }
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw upstreamFailure("ibkr-monitor response is not valid JSON");
    }
  } finally {
    clearTimeout(timer);
  }
};

export const fetchIbkrMonitorSnapshot = async (
  base: string | null,
  options: FetchIbkrMonitorOptions = {}
): Promise<PortfolioMonitorOutput> => {
  const raw = await fetchIbkrMonitorJson(base, "/api/snapshot", options);
  return toIbkrMonitorOutput(raw, (options.now ?? (() => new Date()))());
};

// Only orderCheck is read from GET /api/volatility; market series and ATR fields are dropped.
const UpstreamVolatilitySchema = z.object({
  orderCheck: z.object({
    checked: z.number().int().nonnegative(),
    flagged: z
      .array(
        z.object({
          handle: str,
          key: str,
          kind: z.enum(["stop", "limit"]),
          offset: z.number().finite(),
          price: z.number().finite(),
          side: z.enum(["below", "above"]),
          suggested: z.number().finite(),
        })
      )
      .max(PORTFOLIO_MONITOR_MAX_ROWS * 2),
    skippedTrailing: z.number().int().nonnegative(),
  }),
});

export const toRoundHandleCheck = (raw: unknown): RoundHandleCheckOutput => {
  const parsed = UpstreamVolatilitySchema.safeParse(raw);
  if (!parsed.success)
    throw upstreamFailure(
      "ibkr-monitor volatility response has an unexpected shape"
    );
  const { checked, skippedTrailing, flagged } = parsed.data.orderCheck;
  return RoundHandleCheckOutputSchema.parse({
    checked,
    flags: flagged.map((flag) => ({
      handle: scrubPortfolioText(flag.handle, 80),
      key: scrubPortfolioText(flag.key, 80),
      kind: flag.kind,
      offset: flag.offset,
      price: flag.price,
      side: flag.side,
      suggested: flag.suggested,
    })),
    skippedTrailing,
  });
};

export const fetchIbkrMonitorRoundHandles = async (
  base: string | null,
  options: FetchIbkrMonitorOptions = {}
): Promise<RoundHandleCheckOutput> =>
  toRoundHandleCheck(
    await fetchIbkrMonitorJson(base, "/api/volatility", options)
  );

const UpstreamSeriesSchema = z
  .object({
    asOf: z.string().max(40),
    change1d: num,
    pct1y: num,
    stale: z.boolean(),
    value: z.number().finite(),
  })
  .nullable()
  .optional();

const UpstreamSourceSchema = z
  .object({ error: z.string().max(2000).nullable().optional() })
  .optional();

// Only market fields are read from GET /api/volatility; orderCheck stays with roundHandles.
const UpstreamMarketVolatilitySchema = z.object({
  implied: z
    .object({
      band: z.enum(["normal", "notable", "review"]).nullable().optional(),
      impliedPct: num,
      multiple: num,
    })
    .nullable()
    .optional(),
  sources: z
    .object({ cboe: UpstreamSourceSchema, spx: UpstreamSourceSchema })
    .optional(),
  spread: UpstreamSeriesSchema,
  spx: z
    .object({
      movePct: num,
      price: z.number().finite(),
      quoteTime: ms.max(8.64e15).nullable().optional(),
      sessionDate: z.string().max(40).nullable().optional(),
      sessionOpen: z.boolean(),
    })
    .nullable()
    .optional(),
  vix: UpstreamSeriesSchema,
  vixeq: UpstreamSeriesSchema,
  vvix: UpstreamSeriesSchema,
});

type UpstreamSeries = z.infer<typeof UpstreamSeriesSchema>;
const series = (value: UpstreamSeries) =>
  value
    ? {
        asOf: value.asOf,
        change1d: nn(value.change1d),
        pct1y: nn(value.pct1y),
        stale: value.stale,
        value: value.value,
      }
    : null;

export const toMarketVolatility = (raw: unknown): MarketVolatilityOutput => {
  const parsed = UpstreamMarketVolatilitySchema.safeParse(raw);
  if (!parsed.success)
    throw upstreamFailure(
      "ibkr-monitor volatility response has an unexpected shape"
    );
  const data = parsed.data;
  const sourceErrors = [
    ["Cboe", data.sources?.cboe?.error],
    ["S&P 500", data.sources?.spx?.error],
  ].flatMap(([label, error]) =>
    error ? [`${label}: ${scrubPortfolioText(error, 180)}`] : []
  );
  return MarketVolatilityOutputSchema.parse({
    implied: data.implied
      ? {
          band: data.implied.band ?? null,
          impliedPct: nn(data.implied.impliedPct),
          multiple: nn(data.implied.multiple),
        }
      : null,
    sourceErrors,
    spread: series(data.spread),
    spx: data.spx
      ? {
          movePct: nn(data.spx.movePct),
          price: data.spx.price,
          quoteTime:
            data.spx.quoteTime === null ||
            data.spx.quoteTime === undefined ||
            data.spx.quoteTime === 0
              ? null
              : isoMs(data.spx.quoteTime),
          sessionDate:
            data.spx.sessionDate === null || data.spx.sessionDate === undefined
              ? null
              : scrubPortfolioText(data.spx.sessionDate, 40) || null,
          sessionOpen: data.spx.sessionOpen,
        }
      : null,
    vix: series(data.vix),
    vixeq: series(data.vixeq),
    vvix: series(data.vvix),
  });
};

export const fetchIbkrMonitorVolatility = async (
  base: string | null,
  options: FetchIbkrMonitorOptions = {}
): Promise<MarketVolatilityOutput> =>
  toMarketVolatility(
    await fetchIbkrMonitorJson(base, "/api/volatility", options)
  );

// GET /api/scanner. A scan that did not run is a 200 with `error`, no items and `stale: true`.
const UpstreamScannerSchema = z.object({
  asOf: z.iso.datetime(),
  error: z.string().max(2000).nullable(),
  items: z
    .array(
      z.object({
        exchange: str.nullable(),
        industry: str.nullable(),
        rank: z.number().int().min(1).max(IBKR_SCANNER_MAX_ROWS),
        sector: str.nullable(),
        symbol: z.string().regex(IBKR_SCANNER_SYMBOL_PATTERN),
      })
    )
    .max(IBKR_SCANNER_MAX_ROWS),
  status: z.object({ stale: z.boolean() }),
});

const textOrNull = (value: string | null, max: number): string | null =>
  value === null ? null : scrubPortfolioText(value, max) || null;

export const toIbkrScannerOutput = (
  raw: unknown,
  preset: IbkrScannerPreset,
  receivedAt: Date
): IbkrScannerOutput => {
  const parsed = UpstreamScannerSchema.safeParse(raw);
  if (!parsed.success)
    throw upstreamFailure(
      "ibkr-monitor scanner response has an unexpected shape"
    );
  const { asOf, error, items, status } = parsed.data;
  const { minPrice, minVolume, scanCode } = IBKR_SCANNER_PRESET_INFO[preset];
  return IbkrScannerOutputSchema.parse({
    asOf,
    error:
      textOrNull(error, 400) ??
      (status.stale ? "ibkr-monitor marked the scan as stale" : null),
    filters: { minPrice, minVolume, rows: IBKR_SCANNER_MAX_ROWS },
    items: items.map((item) => ({
      exchange: textOrNull(item.exchange, 40),
      industry: textOrNull(item.industry, 80),
      rank: item.rank,
      sector: textOrNull(item.sector, 60),
      symbol: item.symbol,
    })),
    preset,
    receivedAt: receivedAt.toISOString(),
    scanCode,
  });
};

// Statuses of GET /api/scanner: at most 2 scans run at a time, and each has 8 seconds.
const SCANNER_UNAVAILABLE = {
  503: "ibkr-monitor already runs 2 scans; run the scan again in some seconds",
  504: "IBKR did not answer the scan in time; run it again",
} as const;

export const fetchIbkrScanner = async (
  base: string | null,
  preset: IbkrScannerPreset,
  options: FetchIbkrMonitorOptions = {}
): Promise<IbkrScannerOutput> => {
  const { minPrice, minVolume } = IBKR_SCANNER_PRESET_INFO[preset];
  const raw = await fetchIbkrMonitorJson(base, "/api/scanner", {
    ...options,
    query: {
      abovePrice: String(minPrice),
      aboveVolume: String(minVolume),
      preset,
      rows: String(IBKR_SCANNER_MAX_ROWS),
    },
    unavailable: SCANNER_UNAVAILABLE,
  });
  return toIbkrScannerOutput(
    raw,
    preset,
    (options.now ?? (() => new Date()))()
  );
};

const api = implement(appContract).$context<ApiContext>();

type IbkrMonitorErrorFactories = Readonly<
  Record<IbkrMonitorErrorCode, (options?: { message?: string }) => Error>
>;

let ibkrMonitorFetchOptions: FetchIbkrMonitorOptions = {};
export const setIbkrMonitorFetchOptionsForTesting = (
  options: FetchIbkrMonitorOptions
): void => {
  ibkrMonitorFetchOptions = options;
};

/** The snapshot of ibkrMonitor.snapshot for another read-only procedure; throws IbkrMonitorError. */
export const readIbkrMonitorSnapshot = async (
  context: Pick<ApiContext, "ibkrMonitor">
): Promise<PortfolioMonitorOutput> =>
  await fetchIbkrMonitorSnapshot(
    context.ibkrMonitor ?? null,
    ibkrMonitorFetchOptions
  );

// Maps typed proxy failures to the contract errors once for every ibkrMonitor procedure.
const viaProxy = async <T>(
  context: ApiContext,
  errors: unknown,
  read: () => Promise<T>
): Promise<T> => {
  const failures = errors as IbkrMonitorErrorFactories;
  await releaseRequestDatabase(context);
  try {
    return await read();
  } catch (error) {
    if (error instanceof IbkrMonitorError)
      throw failures[error.code]({ message: error.message });
    throw failures.UPSTREAM_ERROR({ message: "ibkr-monitor request failed" });
  }
};

const ibkrMonitorSnapshot = api.ibkrMonitor.snapshot
  .use(requireOperator)
  .handler(({ context, errors }) =>
    viaProxy(context, errors, () => readIbkrMonitorSnapshot(context))
  );

const ibkrMonitorRoundHandles = api.ibkrMonitor.roundHandles
  .use(requireOperator)
  .handler(({ context, errors }) =>
    viaProxy(context, errors, () =>
      fetchIbkrMonitorRoundHandles(
        context.ibkrMonitor ?? null,
        ibkrMonitorFetchOptions
      )
    )
  );

const ibkrMonitorVolatility = api.ibkrMonitor.volatility
  .use(requireOperator)
  .handler(({ context, errors }) =>
    viaProxy(context, errors, () =>
      fetchIbkrMonitorVolatility(
        context.ibkrMonitor ?? null,
        ibkrMonitorFetchOptions
      )
    )
  );

// Read-only risk report of the same snapshot plus daily closes (server/portfolio-risk.ts).
const ibkrMonitorRiskReport = api.ibkrMonitor.riskReport
  .use(requireOperator)
  .handler(async ({ context, errors }) =>
    // Only the snapshot read maps to the ibkr-monitor errors; a report failure stays its own error.
    loadPortfolioRiskReport(
      await viaProxy(context, errors, () => readIbkrMonitorSnapshot(context)),
      context.marketHistory ?? null
    )
  );

const ibkrMonitorScanner = api.ibkrMonitor.scanner
  .use(requireOperator)
  .handler(({ context, errors, input }) =>
    viaProxy(context, errors, () =>
      fetchIbkrScanner(
        context.ibkrMonitor ?? null,
        input.preset,
        ibkrMonitorFetchOptions
      )
    )
  );

export const ibkrMonitorRouter = {
  riskReport: ibkrMonitorRiskReport,
  roundHandles: ibkrMonitorRoundHandles,
  scanner: ibkrMonitorScanner,
  snapshot: ibkrMonitorSnapshot,
  volatility: ibkrMonitorVolatility,
};
