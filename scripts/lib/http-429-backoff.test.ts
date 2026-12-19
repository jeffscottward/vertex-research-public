import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AUTOPILOT_429_BACKOFF_POLICY,
  type BackoffRetryEvent,
  format429RetryLog,
  formatHttpError,
  isTransientHttpStatus,
  parseRetryAfterMs,
  postWith429Backoff,
  sanitizeErrorText,
  TransientNetworkError,
} from "./http-429-backoff.ts";

const URL_TARGET = "http://vertex.localhost/api/orpc/autopilot/campaigns/tick";
const INIT: RequestInit = {
  body: JSON.stringify({ json: {} }),
  headers: {
    "content-type": "application/json",
    "x-api-key": "secret-key",
  },
  method: "POST",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("parseRetryAfterMs", () => {
  const nowMs = Date.parse("2026-12-16T21:01:00.000Z");

  it("returns null for null, empty, negative, malformed, or overflowing values", () => {
    expect(parseRetryAfterMs(null, nowMs)).toBeNull();
    expect(parseRetryAfterMs("", nowMs)).toBeNull();
    expect(parseRetryAfterMs("   ", nowMs)).toBeNull();
    expect(parseRetryAfterMs("-5", nowMs)).toBeNull();
    expect(parseRetryAfterMs("+5", nowMs)).toBeNull();
    expect(parseRetryAfterMs("2026-12-16", nowMs)).toBeNull();
    expect(parseRetryAfterMs("NaN", nowMs)).toBeNull();
    expect(parseRetryAfterMs("Infinity", nowMs)).toBeNull();
    expect(parseRetryAfterMs("not a real date", nowMs)).toBeNull();
    expect(parseRetryAfterMs("9".repeat(400), nowMs)).toBeNull();
  });

  it("parses non-negative integer and decimal delta-seconds", () => {
    expect(parseRetryAfterMs("0", nowMs)).toBe(0);
    expect(parseRetryAfterMs(" 2 ", nowMs)).toBe(2000);
    expect(parseRetryAfterMs("1.5", nowMs)).toBe(1500);
    expect(parseRetryAfterMs("0.001", nowMs)).toBe(1);
  });

  it("parses valid HTTP-date headers and clamps past dates to 0", () => {
    expect(parseRetryAfterMs("Wed, 16 Dec 2026 21:01:03 GMT", nowMs)).toBe(
      3000
    );
    expect(parseRetryAfterMs("Wed, 16 Dec 2026 21:00:50 GMT", nowMs)).toBe(0);
  });
});

describe("postWith429Backoff", () => {
  it("exposes quiet-window-safe default policy for autopilot", () => {
    expect(AUTOPILOT_429_BACKOFF_POLICY).toEqual({
      baseDelayMs: 500,
      maxDelayMs: 2000,
      maxRetries: 3,
      maxTotalWaitMs: 4000,
    });
  });

  it("returns immediately on HTTP 200 without sleeping", async () => {
    const post = vi.fn(async () => Response.json({ json: { ok: true } }));
    const sleep = vi.fn(async () => undefined);
    const events: BackoffRetryEvent[] = [];

    const result = await postWith429Backoff(post, URL_TARGET, INIT, {
      monotonicNow: () => 100,
      onRetry: (event) => events.push(event),
      sleep,
    });

    expect(result.response.status).toBe(200);
    expect(result.attempts).toBe(1);
    expect(result.exhaustedReason).toBeNull();
    expect(result.totalWaitMs).toBe(0);
    expect(result.text).toBe('{"json":{"ok":true}}');
    expect(post).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("retries HTTP 429 without Retry-After using equal-jittered exponential backoff and succeeds", async () => {
    const responses = [
      new Response("rate limited 1", { status: 429 }),
      new Response(null, { status: 429 }),
      new Response("rate limited 3", { status: 429 }),
      Response.json({ json: { results: ["ok"] } }),
    ];
    let index = 0;
    const post = vi.fn(async () => responses[index++] as Response);
    const sleeps: number[] = [];
    const events: BackoffRetryEvent[] = [];
    // Exercise out-of-range random values (<0, >1, NaN) to verify clamp01 guards.
    const randomValues = [-0.5, 1.5, Number.NaN];
    let rIndex = 0;

    const result = await postWith429Backoff(post, URL_TARGET, INIT, {
      monotonicNow: () => 0,
      onRetry: (event) => events.push(event),
      random: () => randomValues[rIndex++] ?? 0.5,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.response.status).toBe(200);
    expect(result.attempts).toBe(4);
    expect(result.exhaustedReason).toBeNull();
    // retry 1: step 500 * (0.5 + 0.5 * 0) = 250
    // retry 2: step 1000 * (0.5 + 0.5 * 1) = 1000
    // retry 3: step 2000 * (0.5 + 0.5 * 1) = 2000 (NaN -> 1)
    expect(sleeps).toEqual([250, 1000, 2000]);
    expect(result.totalWaitMs).toBe(3250);
    expect(events).toEqual([
      {
        attempt: 1,
        delayMs: 250,
        maxAttempts: 4,
        remainingBudgetMs: 3750,
        source: "exponential",
        status: 429,
      },
      {
        attempt: 2,
        delayMs: 1000,
        maxAttempts: 4,
        remainingBudgetMs: 2750,
        source: "exponential",
        status: 429,
      },
      {
        attempt: 3,
        delayMs: 2000,
        maxAttempts: 4,
        remainingBudgetMs: 750,
        source: "exponential",
        status: 429,
      },
    ]);
  });

  it("honors numeric and HTTP-date Retry-After headers within remaining budget", async () => {
    const baseNow = Date.parse("2026-12-16T21:01:00.000Z");
    const responses = [
      new Response("limit 1", {
        headers: { "retry-after": "1.2" },
        status: 429,
      }),
      new Response("limit 2", {
        headers: { "retry-after": "Wed, 16 Dec 2026 21:01:02 GMT" },
        status: 429,
      }),
      new Response("limit 3", { headers: { "retry-after": "0" }, status: 429 }),
      Response.json({ json: { recovered: true } }),
    ];
    let index = 0;
    const post = vi.fn(async () => responses[index++] as Response);
    const sleeps: number[] = [];
    const events: BackoffRetryEvent[] = [];

    const result = await postWith429Backoff(post, URL_TARGET, INIT, {
      monotonicNow: () => 0,
      now: () => baseNow,
      onRetry: (event) => events.push(event),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.response.status).toBe(200);
    expect(result.attempts).toBe(4);
    expect(sleeps).toEqual([1200, 2000]);
    expect(result.totalWaitMs).toBe(3200);
    expect(events).toEqual([
      {
        attempt: 1,
        delayMs: 1200,
        maxAttempts: 4,
        remainingBudgetMs: 2800,
        source: "retry-after",
        status: 429,
      },
      {
        attempt: 2,
        delayMs: 2000,
        maxAttempts: 4,
        remainingBudgetMs: 800,
        source: "retry-after",
        status: 429,
      },
      {
        attempt: 3,
        delayMs: 0,
        maxAttempts: 4,
        remainingBudgetMs: 800,
        source: "retry-after",
        status: 429,
      },
    ]);
  });

  it("fails fast without sleeping when Retry-After exceeds remaining budget", async () => {
    const post = vi.fn(
      async () =>
        new Response("long lockout", {
          headers: { "retry-after": "60" },
          status: 429,
        })
    );
    const sleep = vi.fn(async () => undefined);

    const result = await postWith429Backoff(post, URL_TARGET, INIT, {
      monotonicNow: () => 0,
      sleep,
    });

    expect(result.response.status).toBe(429);
    expect(result.attempts).toBe(1);
    expect(result.exhaustedReason).toBe("budget");
    expect(result.retryAfterMs).toBe(60_000);
    expect(result.remainingBudgetMs).toBe(4000);
    expect(result.totalWaitMs).toBe(0);
    expect(post).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("clamps exponential backoff to remaining budget and stops once budget is exhausted", async () => {
    const post = vi.fn(async () => new Response("busy", { status: 429 }));
    const sleeps: number[] = [];
    const events: BackoffRetryEvent[] = [];

    const result = await postWith429Backoff(post, URL_TARGET, INIT, {
      backoff: {
        baseDelayMs: 1000,
        maxDelayMs: 4000,
        maxRetries: 3,
        maxTotalWaitMs: 1500,
      },
      monotonicNow: () => 0,
      onRetry: (event) => events.push(event),
      random: () => 1,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.response.status).toBe(429);
    expect(result.attempts).toBe(3);
    expect(result.exhaustedReason).toBe("budget");
    expect(result.retryAfterMs).toBeNull();
    expect(result.remainingBudgetMs).toBe(0);
    expect(sleeps).toEqual([1000, 500]);
    expect(result.totalWaitMs).toBe(1500);
    expect(events[1]).toEqual({
      attempt: 2,
      delayMs: 500,
      maxAttempts: 4,
      remainingBudgetMs: 0,
      source: "exponential-clamped",
      status: 429,
    });
  });

  it("exhausts maxRetries and prioritizes retries over budget when both reach zero together", async () => {
    const post = vi.fn(async () => new Response("still 429", { status: 429 }));
    const sleeps: number[] = [];

    const exhausted = await postWith429Backoff(post, URL_TARGET, INIT, {
      backoff: {
        baseDelayMs: 500,
        maxDelayMs: 2000,
        maxRetries: 1,
        maxTotalWaitMs: 500,
      },
      monotonicNow: () => 0,
      random: () => 1,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(exhausted.attempts).toBe(2);
    expect(exhausted.exhaustedReason).toBe("retries");
    expect(exhausted.remainingBudgetMs).toBe(0);
    expect(sleeps).toEqual([500]);

    const zeroRetries = await postWith429Backoff(post, URL_TARGET, INIT, {
      backoff: { maxRetries: 0, maxTotalWaitMs: 0 },
      monotonicNow: () => 0,
      sleep: async () => undefined,
    });
    expect(zeroRetries.attempts).toBe(1);
    expect(zeroRetries.exhaustedReason).toBe("retries");
  });

  it("enforces monotonic elapsed budget, handles backward clock skew, and stops on maxTotalWaitMs=0", async () => {
    const post = vi.fn(
      async () =>
        new Response("slow 429", {
          headers: { "retry-after": "0" },
          status: 429,
        })
    );
    const sleep = vi.fn(async () => undefined);

    // Zero budget fails fast even with Retry-After: 0.
    const zeroBudget = await postWith429Backoff(post, URL_TARGET, INIT, {
      backoff: { maxTotalWaitMs: 0 },
      monotonicNow: () => 0,
      sleep,
    });
    expect(zeroBudget.attempts).toBe(1);
    expect(zeroBudget.exhaustedReason).toBe("budget");
    expect(sleep).not.toHaveBeenCalled();

    // Monotonic elapsed time consumes full budget during attempt 1 (including sub-ms float floor).
    const ticks = [1000, 4999.6];
    let tickIdx = 0;
    const elapsedExhausted = await postWith429Backoff(post, URL_TARGET, INIT, {
      backoff: { maxTotalWaitMs: 4000 },
      monotonicNow: () => ticks[tickIdx++] ?? 4999.6,
      sleep,
    });
    expect(elapsedExhausted.attempts).toBe(1);
    expect(elapsedExhausted.exhaustedReason).toBe("budget");
    expect(elapsedExhausted.remainingBudgetMs).toBe(0);
    expect(sleep).not.toHaveBeenCalled();

    // Backward clock skew (monotonicNow < startedAt) clamps elapsed to 0 and succeeds on retry.
    const skewResponses = [
      new Response("skew 429", { status: 429 }),
      Response.json({ json: { skewOk: true } }),
    ];
    let skewRespIdx = 0;
    const skewPost = vi.fn(
      async () => skewResponses[skewRespIdx++] as Response
    );
    const skewClock = [1000, 500];
    let skewClockIdx = 0;
    const skewResult = await postWith429Backoff(skewPost, URL_TARGET, INIT, {
      monotonicNow: () => skewClock[skewClockIdx++] ?? 500,
      random: () => 1,
      sleep,
    });
    expect(skewResult.response.status).toBe(200);
    expect(skewResult.attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(500);
  });

  it("does not retry non-429 4xx, 5xx, or thrown network errors", async () => {
    const sleep = vi.fn(async () => undefined);
    for (const status of [400, 401, 403, 404, 503]) {
      const post = vi.fn(async () => new Response(`err-${status}`, { status }));
      const result = await postWith429Backoff(post, URL_TARGET, INIT, {
        monotonicNow: () => 0,
        sleep,
      });
      expect(result.response.status).toBe(status);
      expect(result.attempts).toBe(1);
      expect(result.exhaustedReason).toBeNull();
      expect(post).toHaveBeenCalledTimes(1);
    }
    expect(sleep).not.toHaveBeenCalled();

    const offline = vi.fn(async () => {
      throw new Error("socket closed");
    });
    await expect(
      postWith429Backoff(offline, URL_TARGET, INIT, { sleep })
    ).rejects.toThrow("socket closed");
    expect(offline).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("uses default clocks, random, and setTimeout sleep when options are omitted", async () => {
    vi.useFakeTimers();
    const responses = [
      new Response("retry once", {
        headers: { "retry-after": "1" },
        status: 429,
      }),
      Response.json({ json: { ok: true } }),
    ];
    let idx = 0;
    const post = vi.fn(async () => responses[idx++] as Response);

    const promise = postWith429Backoff(post, URL_TARGET, INIT);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result.response.status).toBe(200);
    expect(result.attempts).toBe(2);
    expect(result.totalWaitMs).toBe(1000);
  });

  it("falls back to exponential backoff when Retry-After header is invalid", async () => {
    vi.useFakeTimers();
    const responses = [
      new Response("bad header", {
        headers: { "retry-after": "not-valid" },
        status: 429,
      }),
      Response.json({ json: { ok: true } }),
    ];
    let idx = 0;
    const post = vi.fn(async () => responses[idx++] as Response);

    const promise = postWith429Backoff(post, URL_TARGET, INIT);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result.response.status).toBe(200);
    expect(result.attempts).toBe(2);
    expect(result.totalWaitMs).toBeGreaterThanOrEqual(250);
    expect(result.totalWaitMs).toBeLessThanOrEqual(500);
  });

  it("retries HTTP 503 DATABASE_CAPACITY and other 5xx responses with exponential backoff when retry5xx is enabled", async () => {
    const responses = [
      new Response(
        '{"error":"Service temporarily at capacity","code":"DATABASE_CAPACITY"}',
        { status: 503 }
      ),
      new Response("bad gateway", { status: 502 }),
      new Response("gateway timeout", {
        headers: { "retry-after": "1" },
        status: 504,
      }),
      Response.json({ json: { results: [] } }),
    ];
    let index = 0;
    const post = vi.fn(async () => responses[index++] as Response);
    const sleeps: number[] = [];
    const events: BackoffRetryEvent[] = [];

    const result = await postWith429Backoff(post, URL_TARGET, INIT, {
      monotonicNow: () => 0,
      onRetry: (event) => events.push(event),
      random: () => 1,
      retry5xx: true,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.response.status).toBe(200);
    expect(result.attempts).toBe(4);
    expect(result.exhaustedReason).toBeNull();
    expect(sleeps).toEqual([500, 1000, 1000]);
    expect(events).toEqual([
      {
        attempt: 1,
        delayMs: 500,
        maxAttempts: 4,
        remainingBudgetMs: 3500,
        source: "exponential",
        status: 503,
      },
      {
        attempt: 2,
        delayMs: 1000,
        maxAttempts: 4,
        remainingBudgetMs: 2500,
        source: "exponential",
        status: 502,
      },
      {
        attempt: 3,
        delayMs: 1000,
        maxAttempts: 4,
        remainingBudgetMs: 1500,
        source: "retry-after",
        status: 504,
      },
    ]);
  });

  it("retries transient network errors with exponential backoff and throws TransientNetworkError on exhaustion", async () => {
    // Recovers after 2 network errors
    let attempt = 0;
    const recoveringPost = vi.fn(async () => {
      attempt += 1;
      if (attempt <= 2) throw new TypeError("fetch failed: ECONNRESET");
      return Response.json({ json: { recovered: true } });
    });
    const sleeps: number[] = [];
    const events: BackoffRetryEvent[] = [];

    const recovered = await postWith429Backoff(
      recoveringPost,
      URL_TARGET,
      INIT,
      {
        monotonicNow: () => 0,
        onRetry: (event) => events.push(event),
        random: () => 1,
        retryNetworkErrors: true,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }
    );

    expect(recovered.response.status).toBe(200);
    expect(recovered.attempts).toBe(3);
    expect(sleeps).toEqual([500, 1000]);
    expect(events.map((e) => e.status)).toEqual([null, null]);

    // Exhausts maxRetries on Error and non-Error throws
    const alwaysFail = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    await expect(
      postWith429Backoff(alwaysFail, URL_TARGET, INIT, {
        backoff: { maxRetries: 2 },
        monotonicNow: () => 0,
        random: () => 0,
        retryNetworkErrors: true,
        sleep: async () => undefined,
      })
    ).rejects.toThrow(
      "network error after 3 attempts (retries exhausted): ECONNREFUSED"
    );

    const singleFail = vi.fn(async () => {
      throw "socket hang up";
    });
    try {
      await postWith429Backoff(singleFail, URL_TARGET, INIT, {
        backoff: { maxRetries: 0 },
        monotonicNow: () => 0,
        retryNetworkErrors: true,
        sleep: async () => undefined,
      });
      expect.unreachable("should throw TransientNetworkError");
    } catch (error) {
      expect(error).toBeInstanceOf(TransientNetworkError);
      const netErr = error as TransientNetworkError;
      expect(netErr.attempts).toBe(1);
      expect(netErr.exhaustedReason).toBe("retries");
      expect(netErr.totalWaitMs).toBe(0);
      expect(netErr.message).toBe(
        "network error after 1 attempt (retries exhausted): socket hang up"
      );
    }

    // Exhausts budget on network errors
    const budgetFail = vi.fn(async () => {
      throw new Error("ETIMEDOUT");
    });
    try {
      await postWith429Backoff(budgetFail, URL_TARGET, INIT, {
        backoff: { maxRetries: 3, maxTotalWaitMs: 0 },
        monotonicNow: () => 0,
        retryNetworkErrors: true,
        sleep: async () => undefined,
      });
      expect.unreachable("should throw TransientNetworkError");
    } catch (error) {
      expect(error).toBeInstanceOf(TransientNetworkError);
      const netErr = error as TransientNetworkError;
      expect(netErr.attempts).toBe(1);
      expect(netErr.exhaustedReason).toBe("budget");
      expect(netErr.message).toBe(
        "network error after 1 attempt (backoff budget exhausted): ETIMEDOUT"
      );
    }
  });
});

describe("isTransientHttpStatus and sanitizeErrorText", () => {
  it("classifies 429 and 5xx as transient and other statuses as non-transient", () => {
    expect(isTransientHttpStatus(429)).toBe(true);
    expect(isTransientHttpStatus(500)).toBe(true);
    expect(isTransientHttpStatus(502)).toBe(true);
    expect(isTransientHttpStatus(503)).toBe(true);
    expect(isTransientHttpStatus(504)).toBe(true);
    expect(isTransientHttpStatus(599)).toBe(true);
    expect(isTransientHttpStatus(200)).toBe(false);
    expect(isTransientHttpStatus(400)).toBe(false);
    expect(isTransientHttpStatus(401)).toBe(false);
    expect(isTransientHttpStatus(403)).toBe(false);
    expect(isTransientHttpStatus(404)).toBe(false);
    expect(isTransientHttpStatus(600)).toBe(false);
  });

  it("redacts secrets and replaces control characters", () => {
    expect(sanitizeErrorText("err\r\nsecret-key\t!", "secret-key")).toBe(
      "err [REDACTED] !"
    );
  });
});

describe("format429RetryLog and formatHttpError", () => {
  it("formats a single-line structured retry notice without a trailing newline", () => {
    const line = format429RetryLog("autopilot tick", {
      attempt: 1,
      delayMs: 500,
      maxAttempts: 4,
      remainingBudgetMs: 3500,
      source: "exponential",
    });
    expect(line).toBe(
      "autopilot tick rate-limited (HTTP 429, attempt 1/4); waiting 500ms (source=exponential, remaining_budget=3500ms)"
    );
    expect(line.endsWith("\n")).toBe(false);

    expect(
      format429RetryLog("autopilot tick", {
        attempt: 2,
        delayMs: 1000,
        maxAttempts: 4,
        remainingBudgetMs: 2500,
        source: "exponential",
        status: 503,
      })
    ).toBe(
      "autopilot tick transient error (HTTP 503, attempt 2/4); waiting 1000ms (source=exponential, remaining_budget=2500ms)"
    );

    expect(
      format429RetryLog("autopilot tick", {
        attempt: 1,
        delayMs: 500,
        maxAttempts: 4,
        remainingBudgetMs: 3500,
        source: "exponential",
        status: null,
      })
    ).toBe(
      "autopilot tick transient network error (attempt 1/4); waiting 500ms (source=exponential, remaining_budget=3500ms)"
    );
  });

  it("formats non-429 errors, exhaustion errors, truncation, sanitization, and secret redaction", () => {
    const longBody = `echoed secret-key\r\n\t\x7f${"x".repeat(350)}`;
    const non429 = formatHttpError(
      "autopilot tick",
      {
        attempts: 1,
        exhaustedReason: null,
        remainingBudgetMs: 4000,
        response: new Response(longBody, { status: 403 }),
        retryAfterMs: null,
        text: longBody,
        totalWaitMs: 0,
      },
      "secret-key"
    );
    expect(non429).toContain(
      "autopilot tick returned HTTP 403: echoed [REDACTED] "
    );
    expect(non429).not.toContain("secret-key");
    expect(non429).not.toContain("\n");
    expect(non429).not.toContain("\r");
    expect(non429).not.toContain("\x7f");
    expect(non429.length).toBeLessThan(360);

    // A secret straddling the 300-character slice boundary must be redacted before slicing.
    const boundaryBody = `${"a".repeat(295)}secret-key-tail`;
    const boundaryErr = formatHttpError(
      "autopilot tick",
      {
        attempts: 1,
        exhaustedReason: null,
        remainingBudgetMs: 4000,
        response: new Response(boundaryBody, { status: 403 }),
        retryAfterMs: null,
        text: boundaryBody,
        totalWaitMs: 0,
      },
      "secret-key"
    );
    expect(boundaryErr).not.toContain("secret");
    expect(boundaryErr).toContain("[REDA");

    const retriesPlural = formatHttpError("autopilot tick", {
      attempts: 4,
      exhaustedReason: "retries",
      remainingBudgetMs: 750,
      response: new Response("too many", { status: 429 }),
      retryAfterMs: null,
      text: "too many",
      totalWaitMs: 3250,
    });
    expect(retriesPlural).toBe(
      "autopilot tick returned HTTP 429 after 4 attempts (retries exhausted): too many"
    );

    const retriesSingular = formatHttpError(
      "autopilot tick",
      {
        attempts: 1,
        exhaustedReason: "retries",
        remainingBudgetMs: 4000,
        response: new Response("too many", { status: 429 }),
        retryAfterMs: null,
        text: "too many",
        totalWaitMs: 0,
      },
      ""
    );
    expect(retriesSingular).toBe(
      "autopilot tick returned HTTP 429 after 1 attempt (retries exhausted): too many"
    );

    const budgetGeneric = formatHttpError("autopilot tick", {
      attempts: 3,
      exhaustedReason: "budget",
      remainingBudgetMs: 0,
      response: new Response("busy", { status: 429 }),
      retryAfterMs: null,
      text: "busy",
      totalWaitMs: 4000,
    });
    expect(budgetGeneric).toBe(
      "autopilot tick returned HTTP 429 after 3 attempts (backoff budget exhausted): busy"
    );

    const budgetRetryAfter = formatHttpError("autopilot tick", {
      attempts: 1,
      exhaustedReason: "budget",
      remainingBudgetMs: 4000,
      response: new Response("locked", { status: 429 }),
      retryAfterMs: 60_000,
      text: "locked",
      totalWaitMs: 0,
    });
    expect(budgetRetryAfter).toBe(
      "autopilot tick returned HTTP 429 after 1 attempt (backoff budget exhausted: retry-after 60000ms > remaining budget 4000ms): locked"
    );

    const capacity503 = formatHttpError("autopilot tick", {
      attempts: 4,
      exhaustedReason: "retries",
      remainingBudgetMs: 750,
      response: new Response(
        '{"error":"Service temporarily at capacity","code":"DATABASE_CAPACITY"}',
        { status: 503 }
      ),
      retryAfterMs: null,
      text: '{"error":"Service temporarily at capacity","code":"DATABASE_CAPACITY"}',
      totalWaitMs: 3250,
    });
    expect(capacity503).toBe(
      'autopilot tick returned HTTP 503 after 4 attempts (retries exhausted): {"error":"Service temporarily at capacity","code":"DATABASE_CAPACITY"}'
    );
  });
});
