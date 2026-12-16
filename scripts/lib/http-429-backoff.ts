// Bounded exponential backoff helper for HTTP 429 (TOO_MANY_REQUESTS) responses in scheduled
// Vertex tick clients. Retries only HTTP 429; non-429 4xx, 5xx, and transport errors fail
// immediately. Oversized Retry-After headers fail fast instead of sleeping into a premature retry.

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
}>;

export type PostWith429BackoffOptions = Readonly<{
  backoff?: Partial<BackoffPolicy> | undefined;
  monotonicNow?: (() => number) | undefined;
  now?: (() => number) | undefined;
  onRetry?: ((event: BackoffRetryEvent) => void) | undefined;
  random?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}>;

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

/**
 * Executes a POST request with bounded equal-jittered exponential backoff and Retry-After handling
 * strictly for HTTP 429 responses. Reads response.text() only on the final returned response and
 * cancels intermediate 429 bodies before retrying.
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
  const sleep = options?.sleep ?? defaultSleep;
  const maxAttempts = policy.maxRetries + 1;
  const startedAt = monotonicNow();
  let waitedMs = 0;
  let attempt = 1;

  for (;;) {
    const response = await post(url, init);
    const remainingBudgetMs = computeRemainingBudget(
      policy,
      startedAt,
      monotonicNow,
      waitedMs
    );

    if (response.status !== 429) {
      const text = await response.text();
      return {
        attempts: attempt,
        exhaustedReason: null,
        remainingBudgetMs,
        response,
        retryAfterMs: null,
        text,
        totalWaitMs: waitedMs,
      };
    }

    if (attempt > policy.maxRetries) {
      const text = await response.text();
      return {
        attempts: attempt,
        exhaustedReason: "retries",
        remainingBudgetMs,
        response,
        retryAfterMs: null,
        text,
        totalWaitMs: waitedMs,
      };
    }

    if (remainingBudgetMs === 0) {
      const text = await response.text();
      return {
        attempts: attempt,
        exhaustedReason: "budget",
        remainingBudgetMs: 0,
        response,
        retryAfterMs: null,
        text,
        totalWaitMs: waitedMs,
      };
    }

    const retryAfterMs = parseRetryAfterMs(
      response.headers.get("retry-after"),
      now()
    );
    if (retryAfterMs !== null && retryAfterMs > remainingBudgetMs) {
      const text = await response.text();
      return {
        attempts: attempt,
        exhaustedReason: "budget",
        remainingBudgetMs,
        response,
        retryAfterMs,
        text,
        totalWaitMs: waitedMs,
      };
    }

    const { delayMs, source } = chooseBackoffDelay(
      policy,
      attempt,
      remainingBudgetMs,
      retryAfterMs,
      random
    );

    await response.body?.cancel();
    options?.onRetry?.({
      attempt,
      delayMs,
      maxAttempts,
      remainingBudgetMs: Math.max(0, remainingBudgetMs - delayMs),
      source,
    });
    if (delayMs > 0) {
      await sleep(delayMs);
      waitedMs += delayMs;
    }
    attempt += 1;
  }
};

/** Formats one single-line structured stderr retry notice (without trailing newline). */
export const format429RetryLog = (
  label: string,
  event: BackoffRetryEvent
): string =>
  `${label} rate-limited (HTTP 429, attempt ${event.attempt}/${event.maxAttempts}); waiting ${event.delayMs}ms (source=${event.source}, remaining_budget=${event.remainingBudgetMs}ms)`;

const sanitizeSnippet = (text: string, redact?: string): string => {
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

/** Formats an HTTP failure message with attempt count on 429 exhaustion and key redaction. */
export const formatHttpError = (
  label: string,
  result: PostWith429BackoffResult,
  redact?: string
): string => {
  const snippet = sanitizeSnippet(result.text, redact);
  if (result.exhaustedReason === null) {
    return `${label} returned HTTP ${result.response.status}: ${snippet}`;
  }
  const attemptsWord = result.attempts === 1 ? "attempt" : "attempts";
  if (result.exhaustedReason === "retries") {
    return `${label} returned HTTP 429 after ${result.attempts} ${attemptsWord} (retries exhausted): ${snippet}`;
  }
  const detail =
    result.retryAfterMs !== null &&
    result.retryAfterMs > result.remainingBudgetMs
      ? `backoff budget exhausted: retry-after ${result.retryAfterMs}ms > remaining budget ${result.remainingBudgetMs}ms`
      : "backoff budget exhausted";
  return `${label} returned HTTP 429 after ${result.attempts} ${attemptsWord} (${detail}): ${snippet}`;
};
