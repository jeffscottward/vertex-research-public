import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import { INSTANT_BACKTEST_EQUITY_MAX_POINTS } from "../contracts/instant-backtest.ts";
import {
  LSE_DEFAULT_BASE_URL,
  LSE_MAX_COLUMNS,
  type LseOhlcvBar,
  type LseScalar,
  type LseTabularRow,
} from "../contracts/lse-data.ts";
import {
  downsampleIndexes,
  type InstantBacktestInputError,
  type InstantRunResult,
  runInstantBacktest,
} from "../instant-backtest-engine.ts";
import type { ApiContext } from "./context.ts";
import { lseDataClientFor } from "./lse-data-client.ts";
import {
  type LseCsvParseError,
  ohlcvBarsToColumns,
  parseLseOhlcvCsv,
  parseLseTabularCsv,
} from "./lse-data-csv.ts";
import type { LseDataPort, LseDataResult } from "./lse-data-port.ts";
import {
  computeLseFactorModel,
  type LseFactorModelError,
} from "./lse-factor-model.ts";
import { requireOperator } from "./operator-access.ts";

// London Strategic Edge (LSE) Data 3.0 & REA-mapped oRPC procedures.
// Strictly research and read-only: zero order paths, zero risk-setting changes,
// zero Postgres writes, zero Nautilus comparison queueing.

const CATALOGUE_TTL_MS = 300_000;
const DATA_TTL_MS = 60_000;

type LseErrorFactories = Readonly<{
  BAD_GATEWAY: (options?: { message?: string }) => Error;
  BAD_REQUEST: (options?: { message?: string }) => Error;
  FORBIDDEN: (options?: { message?: string }) => Error;
  NOT_CONFIGURED: (options?: { message?: string }) => Error;
  NOT_FOUND: (options?: { message?: string }) => Error;
  TOO_MANY_REQUESTS: (options?: { message?: string }) => Error;
  UNAUTHORIZED: (options?: { message?: string }) => Error;
}>;

const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asStringOrNull = (value: unknown, maxLen: number): string | null =>
  typeof value === "string" && value.length > 0 ? value.slice(0, maxLen) : null;

const asIntOrNull = (value: unknown): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const truncated = Math.trunc(value);
  return Number.isSafeInteger(truncated) ? truncated : null;
};

const asNonNegIntOrNull = (value: unknown): number | null => {
  const parsed = asIntOrNull(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
};
const asBoolOrNull = (value: unknown): boolean | null =>
  typeof value === "boolean" ? value : null;

const toScalar = (value: unknown): LseScalar => {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    return value.length > 1024 ? value.slice(0, 1024) : value;
  }
  const serialized = JSON.stringify(value);
  return serialized.length > 1024 ? serialized.slice(0, 1024) : serialized;
};

const toTabularRow = (value: unknown): LseTabularRow => {
  const obj = asObject(value);
  if (obj === null) return {};
  const row: Record<string, LseScalar> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(obj)) {
    if (key.length === 0 || key.length > 64) continue;
    row[key] = toScalar(entry);
    count += 1;
    if (count >= LSE_MAX_COLUMNS) break;
  }
  return row;
};

const toTabularRows = (
  items: unknown,
  limit: number
): Readonly<{ rows: LseTabularRow[]; truncated: boolean }> => {
  if (!Array.isArray(items)) return { rows: [], truncated: false };
  const truncated = items.length > limit;
  const slice = truncated ? items.slice(0, limit) : items;
  return {
    rows: slice.map((item) => toTabularRow(item)),
    truncated,
  };
};

const columnsFromRows = (
  explicitColumns: unknown,
  rows: readonly LseTabularRow[]
): string[] => {
  if (Array.isArray(explicitColumns)) {
    const valid = explicitColumns
      .filter(
        (c): c is string =>
          typeof c === "string" && c.length > 0 && c.length <= 64
      )
      .slice(0, LSE_MAX_COLUMNS);
    if (valid.length > 0) return valid;
  }
  const first = rows[0];
  return first === undefined
    ? []
    : Object.keys(first).slice(0, LSE_MAX_COLUMNS);
};

const portFor = (
  context: ApiContext,
  errors: LseErrorFactories
): LseDataPort => {
  if (context.lseDataPort !== undefined && context.lseDataPort !== null) {
    return context.lseDataPort;
  }
  if (context.lseData === undefined || context.lseData === null) {
    throw errors.NOT_CONFIGURED();
  }
  return lseDataClientFor(context.lseData);
};

const unwrapResult = <T>(
  result: LseDataResult<T>,
  errors: LseErrorFactories
): T => {
  if (result.ok) return result.data;
  switch (result.kind) {
    case "auth_failed":
    case "forbidden":
      throw errors.FORBIDDEN({ message: result.message });
    case "not_found":
      throw errors.NOT_FOUND({ message: result.message });
    case "bad_request":
      throw errors.BAD_REQUEST({ message: result.message });
    case "rate_limited":
      throw errors.TOO_MANY_REQUESTS({ message: result.message });
    case "timeout":
    case "response_too_large":
    case "invalid_response":
    case "transport":
    case "http":
      throw errors.BAD_GATEWAY({ message: result.message });
  }
};

const parseUsageSummary = (payload: unknown) => {
  const obj = asObject(payload);
  if (obj === null) return null;
  const rows = asObject(obj["rows"]);
  const history = asObject(obj["data_history"]);
  return {
    callsPerMinute: asNonNegIntOrNull(obj["calls_per_minute"]),
    historyFirst: asStringOrNull(history?.["first"], 32),
    plan: asStringOrNull(obj["plan"], 64),
    rowsPerDay: asNonNegIntOrNull(rows?.["per_day"]),
    rowsPerExport: asNonNegIntOrNull(rows?.["per_export"]),
    rowsUsedToday: asNonNegIntOrNull(rows?.["used_today"]),
  };
};

const api = implement(appContract).$context<ApiContext>();

const lseStatus = api.lseData.status
  .use(requireOperator)
  .handler(async ({ context, input }) => {
    const port =
      context.lseDataPort ??
      (context.lseData ? lseDataClientFor(context.lseData) : null);
    const baseUrl = context.lseData?.baseUrl ?? LSE_DEFAULT_BASE_URL;
    if (port === null) {
      return {
        baseUrl,
        configured: false,
        researchOnly: true as const,
        upstreamMessage: null,
        upstreamOk: null,
        usage: null,
      };
    }
    if (!input.probe) {
      return {
        baseUrl,
        configured: true,
        researchOnly: true as const,
        upstreamMessage: null,
        upstreamOk: null,
        usage: null,
      };
    }

    const health = await port.getJson("/v3/health", undefined, 0);
    if (!health.ok) {
      return {
        baseUrl,
        configured: true,
        researchOnly: true as const,
        upstreamMessage: health.message.slice(0, 256),
        upstreamOk: false,
        usage: null,
      };
    }
    const usageResult = await port.getJson("/v3/usage", undefined, 30_000);
    const healthObj = asObject(health.data);
    const healthOk =
      healthObj !== null && typeof healthObj["ok"] === "boolean"
        ? healthObj["ok"]
        : true;
    return {
      baseUrl,
      configured: true,
      researchOnly: true as const,
      upstreamMessage: usageResult.ok
        ? null
        : usageResult.message.slice(0, 256),
      upstreamOk: healthOk,
      usage: usageResult.ok ? parseUsageSummary(usageResult.data) : null,
    };
  });

const lseMarkets = api.lseData.markets
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson("/v3/markets", undefined, CATALOGUE_TTL_MS),
      errors
    );
    const obj = asObject(raw);
    const list = Array.isArray(raw)
      ? raw
      : obj !== null && Array.isArray(obj["markets"])
        ? obj["markets"]
        : [];
    const markets = list
      .map(asObject)
      .filter((entry): entry is Record<string, unknown> => entry !== null)
      .slice(0, 64)
      .map((entry) => {
        const folder = asStringOrNull(entry["folder"], 64) ?? "not_reported";
        return {
          allowed: asBoolOrNull(entry["allowed"]),
          code: asStringOrNull(entry["code"], 64),
          folder,
          name: asStringOrNull(entry["name"], 128) ?? folder,
          pairs: asNonNegIntOrNull(entry["pairs"]),
          timeZone: asStringOrNull(entry["time_zone"], 64),
        };
      });
    return { markets, researchOnly: true as const };
  });

const lsePairs = api.lseData.pairs
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson(
        "/v3/pairs",
        {
          cursor: input.cursor,
          expiry: input.expiry,
          group_by: input.groupBy,
          instrument_type: input.instrumentType,
          limit: input.limit,
          market: input.market,
          offset: input.offset,
          option_type: input.optionType,
          q: input.q,
          sort: input.sort,
          symbol: input.symbol,
          underlying: input.underlying,
        },
        CATALOGUE_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    const list = Array.isArray(body["pairs"])
      ? body["pairs"]
      : Array.isArray(body["underlyings"])
        ? body["underlyings"]
        : [];
    const pairs = list
      .map(asObject)
      .filter((entry): entry is Record<string, unknown> => entry !== null)
      .slice(0, input.limit)
      .map((entry) => ({
        currency: asStringOrNull(entry["currency"], 16),
        exchange: asStringOrNull(entry["exchange"], 64),
        market: asStringOrNull(entry["market"], 64),
        name: asStringOrNull(entry["name"] ?? entry["display_name"], 256),
        pairId: asIntOrNull(entry["pair_id"]),
        symbol:
          asStringOrNull(entry["symbol"] ?? entry["id"], 64) ?? "NOT_REPORTED",
      }));
    const nextCursor = asStringOrNull(body["next_cursor"], 256);
    const hasMore =
      typeof body["has_more"] === "boolean"
        ? body["has_more"]
        : nextCursor !== null;
    return {
      hasMore,
      nextCursor,
      pairs,
      researchOnly: true as const,
      total: asNonNegIntOrNull(body["total"]),
    };
  });

const lseOverview = api.lseData.overview
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson(
        "/v3/overview",
        {
          market: input.market,
          pair_id: input.pairId,
          symbol: input.symbol,
        },
        CATALOGUE_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    return {
      fields: toTabularRow(body),
      firstTimestamp: asStringOrNull(body["first"], 64),
      lastTimestamp: asStringOrNull(body["last"], 64),
      market: asStringOrNull(body["market"], 64) ?? input.market,
      pairId: asIntOrNull(body["pair_id"]) ?? input.pairId ?? null,
      researchOnly: true as const,
      rowCount: asNonNegIntOrNull(body["rows"]),
      symbol: asStringOrNull(body["symbol"], 64) ?? input.symbol ?? null,
    };
  });

const lseFactors = api.lseData.factors
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson(
        "/v3/factors",
        {
          market: input.market,
          pair_id: input.pairId,
          symbol: input.symbol,
        },
        CATALOGUE_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    return {
      dividends: toTabularRows(body["dividends"], 2000).rows,
      market: asStringOrNull(body["market"], 64) ?? input.market,
      researchOnly: true as const,
      splits: toTabularRows(body["splits"], 500).rows,
      symbol: asStringOrNull(body["symbol"], 64) ?? input.symbol ?? null,
    };
  });

const lsePreview = api.lseData.preview
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson(
        "/v3/preview",
        {
          adjusted: input.adjusted ? 1 : 0,
          data: input.data,
          from: input.from,
          market: input.market,
          pair_id: input.pairId,
          symbol: input.symbol,
          timeframe: input.timeframe,
          to: input.to,
        },
        DATA_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    const { rows } = toTabularRows(body["rows"], 100);
    return {
      columns: columnsFromRows(body["columns"], rows),
      data: input.data,
      market: asStringOrNull(body["market"], 64) ?? input.market,
      researchOnly: true as const,
      rows,
      symbol: asStringOrNull(body["symbol"], 64) ?? input.symbol ?? null,
      timeframe: input.timeframe,
    };
  });

const lseEstimate = api.lseData.estimate
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson(
        "/v3/estimate",
        {
          adjusted: input.adjusted ? 1 : 0,
          data: input.data,
          format: input.format,
          from: input.from,
          market: input.market,
          pair_id: input.pairId,
          symbol: input.symbol,
          timeframe: input.timeframe,
          to: input.to,
        },
        DATA_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    return {
      estimatedBytes: asNonNegIntOrNull(body["estimated_bytes"]),
      filename: asStringOrNull(body["filename"], 256),
      measuredRows: asNonNegIntOrNull(body["measured_rows"]),
      mode: asStringOrNull(body["mode"], 32),
      researchOnly: true as const,
      rows: asNonNegIntOrNull(body["rows"]),
    };
  });

const lseCandles = api.lseData.candles
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const csv = unwrapResult(
      await port.getCsv(
        "/v3/export",
        {
          adjusted: input.adjusted ? 1 : 0,
          data: "candles",
          format: "csv",
          from: input.from,
          market: input.market,
          symbol: input.symbol,
          timeframe: input.timeframe,
          to: input.to,
        },
        DATA_TTL_MS
      ),
      errors
    );
    try {
      const { bars, truncated } = parseLseOhlcvCsv(csv, input.limit);
      return {
        adjusted: input.adjusted,
        barCount: bars.length,
        bars: [...bars],
        market: input.market,
        researchOnly: true as const,
        symbol: input.symbol,
        timeframe: input.timeframe,
        truncated,
      };
    } catch (error) {
      const message = (error as LseCsvParseError).message;
      throw errors.BAD_GATEWAY({ message });
    }
  });

const lseDataset = api.lseData.dataset
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const csv = unwrapResult(
      await port.getCsv(
        "/v3/dataset/export",
        {
          adjusted: input.adjusted ? 1 : 0,
          companion_features: input.companion?.features.join(","),
          companion_market: input.companion?.market,
          companion_symbol: input.companion?.symbol,
          corr_window: input.companion?.corrWindow,
          day_of_week: input.session?.daysOfWeek?.join(","),
          format: "csv",
          from: input.from,
          hour_end: input.session?.hourEnd,
          hour_start: input.session?.hourStart,
          indicators:
            input.indicators.length > 0
              ? input.indicators.join(",")
              : undefined,
          market: input.market,
          symbol: input.symbol,
          timeframe: input.timeframe,
          to: input.to,
          tz: input.session?.timezone,
        },
        DATA_TTL_MS
      ),
      errors
    );
    try {
      const parsed = parseLseTabularCsv(csv, input.limit);
      return {
        columns: [...parsed.columns],
        market: input.market,
        researchOnly: true as const,
        rowCount: parsed.rows.length,
        rows: [...parsed.rows],
        symbol: input.symbol,
        timeframe: input.timeframe,
        truncated: parsed.truncated,
      };
    } catch (error) {
      const message = (error as LseCsvParseError).message;
      throw errors.BAD_GATEWAY({ message });
    }
  });

const lseOptionsChain = api.lseData.optionsChain
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson(
        "/v3/options/chain",
        {
          expiry: input.expiry,
          limit: input.limit,
          max_dte: input.maxDte,
          min_dte: input.minDte,
          offset: input.offset,
          strike: input.strike,
          strike_max: input.strikeMax,
          strike_min: input.strikeMin,
          type: input.type,
          underlying: input.underlying,
        },
        DATA_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    const list = body["contracts"] ?? body["rows"] ?? [];
    const { rows } = toTabularRows(list, input.limit);
    return {
      contracts: rows,
      researchOnly: true as const,
      total: asNonNegIntOrNull(body["total"]),
      underlying: input.underlying,
    };
  });

const lseOptionsFlow = api.lseData.optionsFlow
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const raw = unwrapResult(
      await port.getJson(
        "/v3/options/flow",
        {
          expiry: input.expiry,
          from: input.from,
          limit: input.limit,
          max_dte: input.maxDte,
          min_dte: input.minDte,
          min_premium: input.minPremium,
          offset: input.offset,
          order: input.order,
          to: input.to,
          type: input.type,
          underlying: input.underlying,
        },
        DATA_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    const list = body["flows"] ?? body["rows"] ?? [];
    const { rows } = toTabularRows(list, input.limit);
    return {
      prints: rows,
      researchOnly: true as const,
      total: asNonNegIntOrNull(body["total"]),
    };
  });

const lseMacro = api.lseData.macro
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    if (input.mode === "series") {
      const raw = unwrapResult(
        await port.getJson(
          "/v3/macro/series",
          {
            code: input.code,
            from: input.from,
            kind: input.kind,
            to: input.to,
          },
          DATA_TTL_MS
        ),
        errors
      );
      const body = asObject(raw) ?? {};
      const list = body["rows"] ?? body["series"] ?? [];
      const { rows, truncated } = toTabularRows(list, input.limit);
      return {
        code: String(input.code),
        kind: input.kind as "observation" | "release" | "yield",
        mode: "series" as const,
        researchOnly: true as const,
        rowCount: rows.length,
        rows,
        truncated,
      };
    }

    const raw = unwrapResult(
      await port.getJson(
        "/v3/macro",
        {
          code: input.code,
          country: input.country,
          kind: input.kind,
          q: input.q,
        },
        CATALOGUE_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    const list = Array.isArray(raw)
      ? raw
      : (body["series"] ?? body["items"] ?? []);
    const { rows, truncated } = toTabularRows(list, input.limit);
    return {
      code: input.code ?? null,
      kind: input.kind ?? null,
      mode: "catalogue" as const,
      researchOnly: true as const,
      rowCount: rows.length,
      rows,
      truncated,
    };
  });

const lseReference = api.lseData.reference
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    if (input.mode === "rows") {
      const csv = unwrapResult(
        await port.getCsv(
          "/v3/reference/export",
          {
            country: input.country,
            dataset: input.dataset,
            format: "csv",
            from: input.from,
            q: input.q,
            symbol: input.symbol,
            to: input.to,
          },
          DATA_TTL_MS
        ),
        errors
      );
      try {
        const parsed = parseLseTabularCsv(csv, input.limit);
        return {
          columns: [...parsed.columns],
          dataset: String(input.dataset),
          mode: "rows" as const,
          researchOnly: true as const,
          rowCount: parsed.rows.length,
          rows: [...parsed.rows],
          truncated: parsed.truncated,
        };
      } catch (error) {
        const message = (error as LseCsvParseError).message;
        throw errors.BAD_GATEWAY({ message });
      }
    }

    if (input.mode === "preview") {
      const raw = unwrapResult(
        await port.getJson(
          "/v3/reference/preview",
          {
            country: input.country,
            dataset: input.dataset,
            from: input.from,
            q: input.q,
            symbol: input.symbol,
            to: input.to,
          },
          DATA_TTL_MS
        ),
        errors
      );
      const body = asObject(raw) ?? {};
      const { rows, truncated } = toTabularRows(body["rows"], input.limit);
      return {
        columns: columnsFromRows(body["columns"], rows),
        dataset: String(input.dataset),
        mode: "preview" as const,
        researchOnly: true as const,
        rowCount: rows.length,
        rows,
        truncated,
      };
    }

    const raw = unwrapResult(
      await port.getJson(
        "/v3/reference",
        {
          country: input.country,
          dataset: input.dataset,
          limit: input.limit,
          offset: input.offset,
          q: input.q,
          symbol: input.symbol,
        },
        CATALOGUE_TTL_MS
      ),
      errors
    );
    const body = asObject(raw) ?? {};
    const list = body["datasets"] ?? body["series"] ?? [];
    const { rows, truncated } = toTabularRows(list, input.limit);
    return {
      columns: columnsFromRows(body["columns"], rows),
      dataset: input.dataset ?? null,
      mode: "catalogue" as const,
      researchOnly: true as const,
      rowCount: rows.length,
      rows,
      truncated,
    };
  });

const lseBacktest = api.lseData.backtest
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const port = portFor(context, errors);
    const csv = unwrapResult(
      await port.getCsv(
        "/v3/export",
        {
          adjusted: input.adjusted ? 1 : 0,
          data: "candles",
          format: "csv",
          from: input.from,
          market: input.market,
          symbol: input.symbol,
          timeframe: input.timeframe,
          to: input.to,
        },
        DATA_TTL_MS
      ),
      errors
    );

    let bars: readonly LseOhlcvBar[];
    try {
      ({ bars } = parseLseOhlcvCsv(csv, 50_000));
    } catch (error) {
      const message = (error as LseCsvParseError).message;
      throw errors.BAD_GATEWAY({ message });
    }

    if (bars.length < 2) {
      throw errors.BAD_REQUEST({
        message: "At least 2 OHLCV bars are required to run a backtest",
      });
    }

    const columns = ohlcvBarsToColumns(bars);
    let result: InstantRunResult;
    try {
      // Purely stateless in-memory run: never writes to Postgres or enqueues Nautilus comparisons.
      result = runInstantBacktest(columns, {
        costBps: input.costBps,
        rule: input.rule,
        stopLossPct: input.stopLossPct,
        takeProfitPct: input.takeProfitPct,
      });
    } catch (error) {
      const message = (error as InstantBacktestInputError).message;
      throw errors.BAD_REQUEST({ message });
    }

    const indexes = downsampleIndexes(
      bars.length,
      INSTANT_BACKTEST_EQUITY_MAX_POINTS
    );
    const equity = indexes.map((idx) => ({
      equity: Number(result.equity[idx]),
      timestampMs: Number(columns.t[idx]),
    }));

    return {
      barCount: bars.length,
      equity,
      firstTimestampMs: Number(columns.t[0]),
      lastTimestampMs: Number(columns.t[bars.length - 1]),
      market: input.market,
      researchOnly: true as const,
      stats: result.stats,
      symbol: input.symbol,
      timeframe: input.timeframe,
    };
  });

const lseFactorModel = api.lseData.factorModel
  .use(requireOperator)
  .handler(({ errors, input }) => {
    try {
      return computeLseFactorModel(input);
    } catch (error) {
      const message = (error as LseFactorModelError).message;
      throw errors.BAD_REQUEST({ message });
    }
  });

export const lseDataRouter = {
  backtest: lseBacktest,
  candles: lseCandles,
  dataset: lseDataset,
  estimate: lseEstimate,
  factorModel: lseFactorModel,
  factors: lseFactors,
  macro: lseMacro,
  markets: lseMarkets,
  optionsChain: lseOptionsChain,
  optionsFlow: lseOptionsFlow,
  overview: lseOverview,
  pairs: lsePairs,
  preview: lsePreview,
  reference: lseReference,
  status: lseStatus,
};
