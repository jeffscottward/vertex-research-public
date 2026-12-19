// Bounded exponential backoff helper for transient HTTP 429, opt-in 5xx (such as 503
// DATABASE_CAPACITY, 502, 504), and opt-in transport/network errors in scheduled Vertex tick
// clients. Non-429 4xx responses always fail immediately. Oversized Retry-After headers fail fast
// within the tick instead of sleeping into a premature retry or starving restart-when-idle.sh.

export type BackoffPolicy = Readonly<{
  baseDelayMs: number;
  maxDelayMs: number;
  maxRetries: number;
  maxTotalWaitMs: number;
}>;

export type BackoffDelaySource =
  | "exponential"
  | "exponential-clamped"
  | "retry-after";

export type BackoffExhaustedReason = "budget" | "retries";

export type BackoffRetryEvent = Readonly<{
  attempt: number;
  delayMs: number;
  maxAttempts: number;
  remainingBudgetMs: number;
  source: BackoffDelaySource;
  /** HTTP status that triggered the retry, or null for a transport/network error. */
  status?: number | null | undefined;
}>;

export type PostWith429BackoffOptions = Readonly<{
  backoff?: Partial<BackoffPolicy> | undefined;
  monotonicNow?: (() => number) | undefined;
  now?: (() => number) | undefined;
  onRetry?: ((event: BackoffRetryEvent) => void) | undefined;
  random?: (() => number) | undefined;
  /** When true, also retry HTTP 5xx responses (500-599, including 503 DATABASE_CAPACITY). */
  retry5xx?: boolean | undefined;
  /** When true, also retry thrown transport/network errors from post(). */
  retryNetworkErrors?: boolean | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}>;

/** Typed error thrown when retries or backoff budget exhaust on transient network errors. */
export class TransientNetworkError extends Error {
  readonly attempts: number;
  readonly exhaustedReason: BackoffExhaustedReason;
  readonly totalWaitMs: number;

  constructor(
    cause: unknown,
    attempts: number,
    exhaustedReason: BackoffExhaustedReason,
    totalWaitMs: number
  ) {
    const raw = cause instanceof Error ? cause.message : String(cause);
    const attemptsWord = attempts === 1 ? "attempt" : "attempts";
    const detail =
      exhaustedReason === "retries"
        ? "retries exhausted"
        : "backoff budget exhausted";
    super(
      `network error after ${attempts} ${attemptsWord} (${detail}): ${raw}`,
      { cause }
    );
    this.name = "TransientNetworkError";
    this.attempts = attempts;
    this.exhaustedReason = exhaustedReason;
    this.totalWaitMs = totalWaitMs;
  }
}

/** Returns true for transient HTTP status codes (429 Too Many Requests and 5xx server errors). */
export const isTransientHttpStatus = (status: number): boolean =>
  status === 429 || (status >= 500 && status <= 599);

export type PostWith429BackoffResult = Readonly<{
  attempts: number;
  exhaustedReason: BackoffExhaustedReason | null;
  remainingBudgetMs: number;
  response: Response;
  retryAfterMs: number | null;
  text: string;
  totalWaitMs: number;
}>;

/**
 * Default backoff budget for vertex-autopilot.timer (60 s :00 boundary, 1 s accuracy, ~20 s
 * campaign slice). Keeps worst-case retry wait <= 4 s so >= 35 s of quiet margin remains for
 * infra/quant-vps/web/restart-when-idle.sh.
 */
export const AUTOPILOT_429_BACKOFF_POLICY: BackoffPolicy = {
  baseDelayMs: 500,
  maxDelayMs: 2000,
  maxRetries: 3,
  maxTotalWaitMs: 4000,
};

const DELTA_SECONDS_PATTERN = /^\d+(?:\.\d+)?$/u;
const HTTP_DATE_WORD_PATTERN = /[A-Za-z]{3}/u;

/**
 * Parses an HTTP Retry-After header into non-negative milliseconds, or returns null when absent
 * or malformed. Supports non-negative delta-seconds (integer RFC 9110 or decimal extension) and
 * valid HTTP-date strings (clamped at >= 0).
 */
export const parseRetryAfterMs = (
  value: string | null,
  nowMs: number
): number | null => {
  const text = value?.trim() ?? "";
  if (text === "") return null;
  if (DELTA_SECONDS_PATTERN.test(text)) {
    const seconds = Number(text);
    if (!Number.isFinite(seconds)) return null;
    return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(seconds * 1000));
  }
  if (!HTTP_DATE_WORD_PATTERN.test(text)) return null;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : Math.max(0, parsed - nowMs);
};

const defaultSleep = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
};

const computeRemainingBudget = (
  policy: BackoffPolicy,
  startedAt: number,
  monotonicNow: () => number,
  waitedMs: number
): number => {
  const elapsedMs = Math.max(0, monotonicNow() - startedAt);
  const consumedMs = Math.max(waitedMs, elapsedMs);
  return Math.floor(Math.max(0, policy.maxTotalWaitMs - consumedMs));
};

const chooseBackoffDelay = (
  policy: BackoffPolicy,
  attempt: number,
  remainingBudgetMs: number,
  retryAfterMs: number | null,
  random: () => number
): Readonly<{ delayMs: number; source: BackoffDelaySource }> => {
  if (retryAfterMs !== null) {
    return { delayMs: retryAfterMs, source: "retry-after" };
  }
  const step = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * 2 ** (attempt - 1)
  );
  const rawRandom = random();
  const unitRandom = Number.isFinite(rawRandom)
    ? Math.min(1, Math.max(0, rawRandom))
    : 1;
  const jittered = Math.round(step * (0.5 + 0.5 * unitRandom));
  if (jittered > remainingBudgetMs) {
    return { delayMs: remainingBudgetMs, source: "exponential-clamped" };
  }
  return { delayMs: jittered, source: "exponential" };
};

const emitAndSleep = async (
  event: BackoffRetryEvent,
  options: PostWith429BackoffOptions | undefined,
  sleep: (ms: number) => Promise<void>
): Promise<number> => {
  options?.onRetry?.(event);
  if (event.delayMs > 0) {
    await sleep(event.delayMs);
    return event.delayMs;
  }
  return 0;
};

type NetworkRetryContext = Readonly<{
  attempt: number;
  maxAttempts: number;
  monotonicNow: () => number;
  options: PostWith429BackoffOptions | undefined;
  policy: BackoffPolicy;
  random: () => number;
  sleep: (ms: number) => Promise<void>;
  startedAt: number;
  waitedMs: number;
}>;

const handleNetworkErrorRetry = (
  error: unknown,
  ctx: NetworkRetryContext
): Promise<number> => {
  const remainingBudgetMs = computeRemainingBudget(
    ctx.policy,
    ctx.startedAt,
    ctx.monotonicNow,
    ctx.waitedMs
  );
  if (ctx.attempt > ctx.policy.maxRetries) {
    throw new TransientNetworkError(
      error,
      ctx.attempt,
      "retries",
      ctx.waitedMs
    );
  }
  if (remainingBudgetMs === 0) {
    throw new TransientNetworkError(error, ctx.attempt, "budget", ctx.waitedMs);
  }
  const { delayMs, source } = chooseBackoffDelay(
    ctx.policy,
    ctx.attempt,
    remainingBudgetMs,
    null,
    ctx.random
  );
  return emitAndSleep(
    {
      attempt: ctx.attempt,
      delayMs,
      maxAttempts: ctx.maxAttempts,
      remainingBudgetMs: Math.max(0, remainingBudgetMs - delayMs),
      source,
      status: null,
    },
    ctx.options,
    ctx.sleep
  );
};

type StopDecision = Readonly<{
  exhaustedReason: BackoffExhaustedReason | null;
  retryAfterMs: number | null;
}>;

const evaluateResponseStop = (
  response: Response,
  attempt: number,
  policy: BackoffPolicy,
  remainingBudgetMs: number,
  retry5xx: boolean,
  now: () => number
):
  | Readonly<{ kind: "stop"; stop: StopDecision }>
  | Readonly<{ kind: "retry"; retryAfterMs: number | null }> => {
  const retryable =
    response.status === 429 ||
    (retry5xx && response.status >= 500 && response.status <= 599);
  if (!retryable) {
    return {
      kind: "stop",
      stop: { exhaustedReason: null, retryAfterMs: null },
    };
  }
  if (attempt > policy.maxRetries) {
    return {
      kind: "stop",
      stop: { exhaustedReason: "retries", retryAfterMs: null },
    };
  }
  if (remainingBudgetMs === 0) {
    return {
      kind: "stop",
      stop: { exhaustedReason: "budget", retryAfterMs: null },
    };
  }
  const retryAfterMs = parseRetryAfterMs(
    response.headers.get("retry-after"),
    now()
  );
  if (retryAfterMs !== null && retryAfterMs > remainingBudgetMs) {
    return {
      kind: "stop",
      stop: { exhaustedReason: "budget", retryAfterMs },
    };
  }
  return { kind: "retry", retryAfterMs };
};

/**
 * Executes a POST request with bounded equal-jittered exponential backoff and Retry-After handling
 * for HTTP 429 responses, and optionally for HTTP 5xx responses and transient transport/network
 * errors. Reads response.text() only on the final returned response and cancels intermediate
 * retryable response bodies before retrying.
 */
export const postWith429Backoff = async (
  post: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit,
  options?: PostWith429BackoffOptions
): Promise<PostWith429BackoffResult> => {
  const policy: BackoffPolicy = {
    ...AUTOPILOT_429_BACKOFF_POLICY,
    ...options?.backoff,
  };
  const monotonicNow = options?.monotonicNow ?? (() => performance.now());
  const now = options?.now ?? Date.now;
  const random = options?.random ?? Math.random;
  const retry5xx = options?.retry5xx ?? false;
  const retryNetworkErrors = options?.retryNetworkErrors ?? false;
  const sleep = options?.sleep ?? defaultSleep;
  const maxAttempts = policy.maxRetries + 1;
  const startedAt = monotonicNow();
  let waitedMs = 0;
  let attempt = 1;

  for (;;) {
    let response: Response;
    try {
      response = await post(url, init);
    } catch (error) {
      if (!retryNetworkErrors) {
        throw error;
      }
      waitedMs += await handleNetworkErrorRetry(error, {
        attempt,
        maxAttempts,
        monotonicNow,
        options,
        policy,
        random,
        sleep,
        startedAt,
        waitedMs,
      });
      attempt += 1;
      continue;
    }

    const remainingBudgetMs = computeRemainingBudget(
      policy,
      startedAt,
      monotonicNow,
      waitedMs
    );

    const decision = evaluateResponseStop(
      response,
      attempt,
      policy,
      remainingBudgetMs,
      retry5xx,
      now
    );
    if (decision.kind === "stop") {
      const text = await response.text();
      return {
        attempts: attempt,
        exhaustedReason: decision.stop.exhaustedReason,
        remainingBudgetMs,
        response,
        retryAfterMs: decision.stop.retryAfterMs,
        text,
        totalWaitMs: waitedMs,
      };
    }

    const { delayMs, source } = chooseBackoffDelay(
      policy,
      attempt,
      remainingBudgetMs,
      decision.retryAfterMs,
      random
    );

    await response.body?.cancel();
    waitedMs += await emitAndSleep(
      {
        attempt,
        delayMs,
        maxAttempts,
        remainingBudgetMs: Math.max(0, remainingBudgetMs - delayMs),
        source,
        status: response.status,
      },
      options,
      sleep
    );
    attempt += 1;
  }
};

/** Formats one single-line structured stderr retry notice (without trailing newline). */
export const format429RetryLog = (
  label: string,
  event: BackoffRetryEvent
): string => {
  const { status } = event;
  const prefix =
    status === null
      ? `${label} transient network error (attempt ${event.attempt}/${event.maxAttempts})`
      : status === undefined || status === 429
        ? `${label} rate-limited (HTTP 429, attempt ${event.attempt}/${event.maxAttempts})`
        : `${label} transient error (HTTP ${status}, attempt ${event.attempt}/${event.maxAttempts})`;
  return `${prefix}; waiting ${event.delayMs}ms (source=${event.source}, remaining_budget=${event.remainingBudgetMs}ms)`;
};

/** Redacts an optional secret before truncating to 300 chars and collapsing control characters. */
export const sanitizeErrorText = (text: string, redact?: string): string => {
  const redacted =
    redact !== undefined && redact !== ""
      ? text.replaceAll(redact, "[REDACTED]")
      : text;
  const raw = redacted.slice(0, 300);
  let cleaned = "";
  let inControl = false;
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) {
      if (!inControl) {
        cleaned += " ";
        inControl = true;
      }
    } else {
      cleaned += ch;
      inControl = false;
    }
  }
  return cleaned;
};

/** Formats an HTTP failure message with attempt count on retry exhaustion and key redaction. */
export const formatHttpError = (
  label: string,
  result: PostWith429BackoffResult,
  redact?: string
): string => {
  const snippet = sanitizeErrorText(result.text, redact);
  if (result.exhaustedReason === null) {
    return `${label} returned HTTP ${result.response.status}: ${snippet}`;
  }
  const attemptsWord = result.attempts === 1 ? "attempt" : "attempts";
  if (result.exhaustedReason === "retries") {
    return `${label} returned HTTP ${result.response.status} after ${result.attempts} ${attemptsWord} (retries exhausted): ${snippet}`;
  }
  const detail =
    result.retryAfterMs !== null &&
    result.retryAfterMs > result.remainingBudgetMs
      ? `backoff budget exhausted: retry-after ${result.retryAfterMs}ms > remaining budget ${result.remainingBudgetMs}ms`
      : "backoff budget exhausted";
  return `${label} returned HTTP ${result.response.status} after ${result.attempts} ${attemptsWord} (${detail}): ${snippet}`;
};
