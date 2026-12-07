import {
  createInitialProviderGateState,
  evaluateProviderGate,
  type ProviderGateState,
  providerGateCooldownSeconds,
  transitionProviderGate,
} from "@darkfactory/state/provider-gate";
import { Effect } from "effect";

import { LSE_DEFAULT_BASE_URL } from "../contracts/lse-data.ts";
import { waitAtMost } from "./bounded-wait.ts";
import {
  fetchWithSignalEffect,
  type PipelineFetch,
  parseJsonEffect,
  readCappedBodyEffect,
  withAbortTimeoutEffect,
} from "./effect-pipeline.ts";
import type {
  LseDataConfig,
  LseDataPort,
  LseDataResult,
  LseQueryParams,
} from "./lse-data-port.ts";
import { parseRetryAfter } from "./quantdata-client.ts";

// Workerd-safe read-only HTTP client for official LSE Data 3.0 (https://download.londonstrategicedge.com/v3/*).
// - Sends X-API-Key header only (never in query string; key never logged or echoed).
// - Reuses effect-pipeline.ts, bounded-wait.ts, and XState ProviderGateState.
// - Time-leased single-step pacer (default 60 req/min matching Free plan).
// - Scoped 403 discipline: only 401 and key-wide 403 (`plan-ended`, `key-withheld`) trip shared
//   AUTH_FAILED cooldown; per-query 403 (`history-limit`, `plan-required`, `market-not-in-plan`,
//   `level-required`, `account-required`) fail immediately without blocking unrelated calls.
// - `redirect: "manual"` treats 3xx as upstream failure so X-API-Key never leaks across redirects.
// - Bounded 200-entry TTL cache stores only settled plain responses (never promises or errors).

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_JSON_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_CSV_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_PER_MINUTE = 60;
const DEFAULT_MIN_INTERVAL_MS = 250;
const MAX_COOLDOWN_S = 3600;
const DEFAULT_AUTH_COOLDOWN_S = 300;
const MAX_CACHE_ENTRIES = 200;
const WINDOW_MS = 60_000;
const STEP_DEADLINE_MARGIN_MS = 2000;
const CLAIM_WINDOW_MS = 2000;

const LOOPBACK_HOSTS: Readonly<Record<string, true>> = {
  "[::1]": true,
  "127.0.0.1": true,
  localhost: true,
};

const KEY_WIDE_FORBIDDEN_CODES: Readonly<Record<string, true>> = {
  "key-withheld": true,
  "plan-ended": true,
};

type Turn = Readonly<{ startedAt: number }>;
const NO_TURN: Turn = Object.freeze({ startedAt: Number.NEGATIVE_INFINITY });

interface TurnWaiter {
  granted: boolean;
  wake: () => void;
}

const createWakeSignal = (): [Promise<void>, () => void] => {
  // Executor form: the repo's ES2023 lib target does not include Promise.withResolvers.
  let wake!: () => void;
  const woken = new Promise<void>((resolve) => {
    wake = resolve;
  });
  return [woken, wake];
};

export type ResolveLseDataConfigOptions = Readonly<{
  allowLoopbackHttp?: boolean;
}>;

/**
 * Validates server-side LSE Data 3.0 URL + key config. Enforces HTTPS and rejects embedded
 * credentials, query strings, or fragments. Loopback HTTP is permitted only when explicitly opted in
 * for local test servers.
 */
export const resolveLseDataConfig = (
  baseUrl: string | undefined,
  apiKey: string | undefined,
  options: ResolveLseDataConfigOptions = {}
): LseDataConfig | null => {
  const key = apiKey?.trim() ?? "";
  if (key.length === 0) return null;
  const rawUrl = baseUrl?.trim() || LSE_DEFAULT_BASE_URL;
  if (/[?#]/u.test(rawUrl)) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  const isHttps = url.protocol === "https:";
  const isAllowedLoopback =
    options.allowLoopbackHttp === true &&
    url.protocol === "http:" &&
    Object.hasOwn(LOOPBACK_HOSTS, url.hostname);
  if (!(isHttps || isAllowedLoopback)) return null;
  return { apiKey: key, baseUrl: url.origin };
};

export type LseDataClientOptions = Readonly<{
  fetch?: PipelineFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxJsonBytes?: number;
  maxCsvBytes?: number;
  maxRequestsPerMinute?: number;
  minIntervalMs?: number;
  authCooldownSeconds?: number;
}>;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const normalizeUrl = (
  baseUrl: string,
  path: string,
  params?: LseQueryParams
): string => {
  const url = new URL(`${baseUrl}${path}`);
  if (params !== undefined) {
    const keys = Object.keys(params).sort();
    for (const key of keys) {
      const value = params[key];
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
};

const parseRefusalBody = (
  bodyText: string
): Readonly<{
  code: string | null;
  message: string | null;
  retryAfter: number | null;
}> => {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return { code: null, message: null, retryAfter: null };
    }
    const obj = parsed as Record<string, unknown>;
    const rawCode = obj["code"];
    const code =
      typeof rawCode === "string" && rawCode.length > 0
        ? rawCode.slice(0, 64)
        : null;
    const rawMsgField = obj["message"];
    const rawDetailField = obj["detail"];
    const rawMsg =
      typeof rawMsgField === "string"
        ? rawMsgField
        : typeof rawDetailField === "string"
          ? rawDetailField
          : null;
    const message =
      rawMsg !== null && rawMsg.length > 0 ? rawMsg.slice(0, 200) : null;
    const rawRetry = obj["retry_after"];
    const retryAfter =
      typeof rawRetry === "number" && Number.isFinite(rawRetry) && rawRetry >= 0
        ? rawRetry
        : null;
    return { code, message, retryAfter };
  } catch {
    return { code: null, message: null, retryAfter: null };
  }
};

const safeErrorMessage = (
  status: number,
  code: string | null,
  bodyMessage: string | null
): string => {
  if (code !== null && bodyMessage !== null) {
    return `LSE Data 3.0 HTTP ${status} (${code}): ${bodyMessage}`;
  }
  if (code !== null) {
    return `LSE Data 3.0 HTTP ${status} (${code})`;
  }
  return `LSE Data 3.0 upstream returned HTTP ${status}`;
};

const defaultSleep = (ms: number): Promise<void> =>
  // Executor form: the repo's ES2023 lib target does not include Promise.withResolvers.
  new Promise((resolve) => setTimeout(resolve, ms));

export const createLseDataClient = (
  config: LseDataConfig,
  options: LseDataClientOptions = {}
): LseDataPort => {
  const doFetch: PipelineFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxJsonBytes = options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
  const maxCsvBytes = options.maxCsvBytes ?? DEFAULT_MAX_CSV_BYTES;
  const maxPerMinute = options.maxRequestsPerMinute ?? DEFAULT_MAX_PER_MINUTE;
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const authCooldownS = options.authCooldownSeconds ?? DEFAULT_AUTH_COOLDOWN_S;
  const stepDeadlineMs = minIntervalMs + timeoutMs + STEP_DEADLINE_MARGIN_MS;

  let gateState: ProviderGateState = createInitialProviderGateState();
  let lastStartAt = Number.NEGATIVE_INFINITY;
  let activeTurn: Turn = NO_TURN;
  const waiters: TurnWaiter[] = [];
  const requestStarts: number[] = [];
  const cache = new Map<string, CacheEntry<unknown>>();

  const pruneStarts = (nowMs: number) => {
    const cutoff = nowMs - WINDOW_MS;
    while (requestStarts.length > 0 && Number(requestStarts[0]) <= cutoff) {
      requestStarts.shift();
    }
  };

  const readCache = <T>(key: string, ttlMs: number): T | undefined => {
    if (ttlMs <= 0) return undefined;
    const entry = cache.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= now()) {
      cache.delete(key);
      return undefined;
    }
    return entry.value as T;
  };

  const writeCache = (key: string, value: unknown, ttlMs: number) => {
    if (ttlMs <= 0) return;
    if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
      const oldest = cache.keys().next().value;
      cache.delete(String(oldest));
    }
    cache.set(key, { expiresAt: now() + ttlMs, value });
  };

  const acquireTurn = async (): Promise<Turn> => {
    if (now() - activeTurn.startedAt >= stepDeadlineMs) {
      const turn: Turn = { startedAt: now() };
      activeTurn = turn;
      return turn;
    }
    let [woken, wake] = createWakeSignal();
    const waiter: TurnWaiter = { granted: false, wake };
    waiters.push(waiter);
    try {
      while (now() - activeTurn.startedAt < stepDeadlineMs) {
        const remaining = Math.max(
          1,
          stepDeadlineMs - (now() - activeTurn.startedAt)
        );
        await waitAtMost(woken, remaining);
        if (waiter.granted) break;
        [woken, wake] = createWakeSignal();
        waiter.wake = wake;
      }
    } finally {
      const idx = waiters.indexOf(waiter);
      if (idx !== -1) waiters.splice(idx, 1);
    }
    const turn: Turn = { startedAt: now() };
    activeTurn = turn;
    return turn;
  };

  const releaseTurn = (turn: Turn) => {
    if (activeTurn !== turn) return;
    activeTurn = NO_TURN;
    const next = waiters.shift();
    if (next !== undefined) {
      activeTurn = {
        startedAt: now() - stepDeadlineMs + CLAIM_WINDOW_MS,
      };
      next.granted = true;
      next.wake();
      // Wake remaining waiters so they re-arm their timers for the shorter CLAIM_WINDOW_MS lease.
      for (const other of waiters) other.wake();
    }
  };

  const checkGate = (nowMs: number): LseDataResult<never> | null => {
    const evaluated = evaluateProviderGate(gateState, nowMs);
    gateState = evaluated.state;
    if (evaluated.block === null) return null;
    if (evaluated.block.kind === "auth_failed") {
      return {
        code: "auth-cooldown",
        kind: "auth_failed",
        message: `LSE Data 3.0 authentication cooldown active (HTTP ${evaluated.block.status}); retry in ${Math.ceil(evaluated.block.retryAfterSeconds)}s`,
        ok: false,
        retryAfterSeconds: Math.ceil(evaluated.block.retryAfterSeconds),
        status: evaluated.block.status,
      };
    }
    return {
      code: "calls-exhausted",
      kind: "rate_limited",
      message: `LSE Data 3.0 rate limit cooldown active; retry in ${Math.ceil(evaluated.block.retryAfterSeconds)}s`,
      ok: false,
      retryAfterSeconds: Math.ceil(evaluated.block.retryAfterSeconds),
      status: 429,
    };
  };

  const execute = async <T>(
    mode: "json" | "csv",
    path: string,
    params: LseQueryParams | undefined,
    ttlMs: number
  ): Promise<LseDataResult<T>> => {
    const url = normalizeUrl(config.baseUrl, path, params);
    const cacheKey = `${mode}:${url}`;

    const initialHit = readCache<T>(cacheKey, ttlMs);
    if (initialHit !== undefined) {
      return { cached: true, data: initialHit, ok: true };
    }

    const preGate = checkGate(now());
    if (preGate !== null) return preGate;

    const turn = await acquireTurn();
    try {
      const postTurnHit = readCache<T>(cacheKey, ttlMs);
      if (postTurnHit !== undefined) {
        return { cached: true, data: postTurnHit, ok: true };
      }

      const gate = checkGate(now());
      if (gate !== null) return gate;

      const waitForSpacing = lastStartAt + minIntervalMs - now();
      if (waitForSpacing > 0) {
        await sleep(waitForSpacing);
      }

      const startMs = now();
      pruneStarts(startMs);
      if (requestStarts.length >= maxPerMinute) {
        const oldest = Number(requestStarts[0]);
        const retryAfter = Math.max(
          1,
          Math.ceil((oldest + WINDOW_MS - startMs) / 1000)
        );
        return {
          code: "local-rate-limit",
          kind: "rate_limited",
          message: `LSE Data 3.0 local rate budget (${maxPerMinute}/min) reached; retry in ${retryAfter}s`,
          ok: false,
          retryAfterSeconds: retryAfter,
          status: 429,
        };
      }

      lastStartAt = startMs;
      requestStarts.push(startMs);

      const maxBytes = mode === "json" ? maxJsonBytes : maxCsvBytes;
      const responseEffect = withAbortTimeoutEffect(timeoutMs, (signal) =>
        Effect.gen(function* () {
          const response = yield* fetchWithSignalEffect(
            doFetch,
            url,
            {
              headers: {
                Accept: mode === "json" ? "application/json" : "text/csv",
                "X-API-Key": config.apiKey,
              },
              method: "GET",
              redirect: "manual",
            },
            signal
          );
          if (response.status >= 300 && response.status < 400) {
            return {
              bodyText: "",
              headers: response.headers,
              redirected: true,
              status: response.status,
            };
          }
          const bodyText = yield* readCappedBodyEffect(
            response,
            maxBytes,
            signal
          );
          return {
            bodyText,
            headers: response.headers,
            redirected: false,
            status: response.status,
          };
        })
      );

      const settled = await Effect.runPromise(Effect.result(responseEffect));
      if (settled._tag === "Failure") {
        const err = settled.failure;
        if (err._tag === "PipelineTimeoutError") {
          return {
            code: "timeout",
            kind: "timeout",
            message: `LSE Data 3.0 request timed out after ${timeoutMs}ms`,
            ok: false,
            retryAfterSeconds: null,
            status: null,
          };
        }
        if (err._tag === "PipelineResponseTooLargeError") {
          return {
            code: "response-too-large",
            kind: "response_too_large",
            message: `LSE Data 3.0 response exceeded ${err.maxBytes} byte cap`,
            ok: false,
            retryAfterSeconds: null,
            status: null,
          };
        }
        return {
          code: "transport-error",
          kind: "transport",
          message: "LSE Data 3.0 network request failed",
          ok: false,
          retryAfterSeconds: null,
          status: null,
        };
      }

      const { status, bodyText, headers, redirected } = settled.success;
      if (redirected) {
        return {
          code: "unexpected-redirect",
          kind: "invalid_response",
          message: `LSE Data 3.0 returned unexpected redirect HTTP ${status}`,
          ok: false,
          retryAfterSeconds: null,
          status,
        };
      }

      const endMs = now();
      if (status === 429) {
        const parsed = parseRefusalBody(bodyText);
        const headerRetry = headers.get("retry-after");
        const rawRetryAfter =
          parsed.retryAfter ?? parseRetryAfter(headerRetry, endMs);
        const retryAfter = Math.min(Math.max(1, rawRetryAfter), MAX_COOLDOWN_S);
        gateState = transitionProviderGate(gateState, {
          nowMs: endMs,
          retryAfterSeconds: retryAfter,
          type: "RATE_LIMITED",
        });
        return {
          code: parsed.code ?? "calls-exhausted",
          kind: "rate_limited",
          message: safeErrorMessage(status, parsed.code, parsed.message),
          ok: false,
          retryAfterSeconds: Math.ceil(retryAfter),
          status,
        };
      }

      if (status === 401) {
        const parsed = parseRefusalBody(bodyText);
        gateState = transitionProviderGate(gateState, {
          cooldownSeconds: authCooldownS,
          nowMs: endMs,
          status: 401,
          type: "AUTH_FAILED",
        });
        return {
          code: parsed.code ?? "auth-rejected",
          kind: "auth_failed",
          message: safeErrorMessage(status, parsed.code, parsed.message),
          ok: false,
          retryAfterSeconds: authCooldownS,
          status,
        };
      }

      if (status === 403) {
        const parsed = parseRefusalBody(bodyText);
        const isKeyWide =
          parsed.code !== null &&
          Object.hasOwn(KEY_WIDE_FORBIDDEN_CODES, parsed.code);
        if (isKeyWide) {
          gateState = transitionProviderGate(gateState, {
            cooldownSeconds: authCooldownS,
            nowMs: endMs,
            status: 403,
            type: "AUTH_FAILED",
          });
          return {
            code: parsed.code,
            kind: "auth_failed",
            message: safeErrorMessage(status, parsed.code, parsed.message),
            ok: false,
            retryAfterSeconds: authCooldownS,
            status,
          };
        }
        return {
          code: parsed.code ?? "forbidden",
          kind: "forbidden",
          message: safeErrorMessage(status, parsed.code, parsed.message),
          ok: false,
          retryAfterSeconds: null,
          status,
        };
      }

      if (status === 404) {
        const parsed = parseRefusalBody(bodyText);
        return {
          code: parsed.code ?? "not-found",
          kind: "not_found",
          message: safeErrorMessage(status, parsed.code, parsed.message),
          ok: false,
          retryAfterSeconds: null,
          status,
        };
      }

      if (status === 400 || status === 413) {
        const parsed = parseRefusalBody(bodyText);
        return {
          code: parsed.code ?? "bad-request",
          kind: "bad_request",
          message: safeErrorMessage(status, parsed.code, parsed.message),
          ok: false,
          retryAfterSeconds: null,
          status,
        };
      }

      if (status < 200 || status >= 300) {
        const parsed = parseRefusalBody(bodyText);
        return {
          code: parsed.code,
          kind: "http",
          message: safeErrorMessage(
            status,
            parsed.code,
            status >= 500 ? null : parsed.message
          ),
          ok: false,
          retryAfterSeconds: null,
          status,
        };
      }

      if (mode === "json") {
        const jsonSettled = await Effect.runPromise(
          Effect.result(parseJsonEffect(bodyText))
        );
        if (jsonSettled._tag === "Failure") {
          return {
            code: "invalid-json",
            kind: "invalid_response",
            message: "LSE Data 3.0 returned malformed JSON",
            ok: false,
            retryAfterSeconds: null,
            status,
          };
        }
        gateState = transitionProviderGate(gateState, {
          nowMs: endMs,
          type: "SUCCEEDED",
        });
        writeCache(cacheKey, jsonSettled.success, ttlMs);
        return { cached: false, data: jsonSettled.success as T, ok: true };
      }

      const contentType = (headers.get("content-type") ?? "").toLowerCase();
      if (
        status !== 200 ||
        contentType.includes("application/json") ||
        contentType.includes("+json")
      ) {
        return {
          code: "invalid-csv",
          kind: "invalid_response",
          message: `LSE Data 3.0 returned non-CSV response (HTTP ${status})`,
          ok: false,
          retryAfterSeconds: null,
          status,
        };
      }

      gateState = transitionProviderGate(gateState, {
        nowMs: endMs,
        type: "SUCCEEDED",
      });
      writeCache(cacheKey, bodyText, ttlMs);
      return { cached: false, data: bodyText as T, ok: true };
    } finally {
      releaseTurn(turn);
    }
  };

  return {
    cooldownSeconds: () => providerGateCooldownSeconds(gateState, now()),
    getCsv: (path, params, ttlMs = 60_000) =>
      execute<string>("csv", path, params, ttlMs),
    getJson: (path, params, ttlMs = 60_000) =>
      execute<unknown>("json", path, params, ttlMs),
  };
};

// Config-keyed memoization so each process shares one rate-limit/cache client per (baseUrl, key)
// while cleanly swapping on key rotation.
const memoizedClients = new Map<string, LseDataPort>();

export const lseDataClientFor = (config: LseDataConfig): LseDataPort => {
  const key = `${config.baseUrl}\0${config.apiKey}`;
  const existing = memoizedClients.get(key);
  if (existing !== undefined) return existing;
  if (memoizedClients.size >= 8) {
    memoizedClients.clear();
  }
  const client = createLseDataClient(config);
  memoizedClients.set(key, client);
  return client;
};

export const clearLseDataClientsForTesting = (): void => {
  memoizedClients.clear();
};
