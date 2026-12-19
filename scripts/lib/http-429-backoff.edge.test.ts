import { describe, expect, it, vi } from "vitest";
import { runAutopilotTick } from "../autopilot/tick.ts";
import {
  AUTOPILOT_429_BACKOFF_POLICY,
  type BackoffRetryEvent,
  format429RetryLog,
  formatHttpError,
  parseRetryAfterMs,
  postWith429Backoff,
} from "./http-429-backoff.ts";

const makeResponse = (
  status: number,
  body: string,
  headers?: Record<string, string>
): Response =>
  new Response(body, headers === undefined ? { status } : { headers, status });

const makeWriters = () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stderr,
    stderrWriter: {
      write: (text: string) => {
        stderr.push(text);
        return true;
      },
    },
    stdout,
    stdoutWriter: {
      write: (text: string) => {
        stdout.push(text);
        return true;
      },
    },
  };
};

describe("AUTOPILOT_429_BACKOFF_POLICY invariants", () => {
  it("preserves the >=35s quiet window within the 60s timer interval", () => {
    expect(AUTOPILOT_429_BACKOFF_POLICY.maxTotalWaitMs).toBeLessThanOrEqual(
      25_000
    );
    expect(AUTOPILOT_429_BACKOFF_POLICY.baseDelayMs).toBeGreaterThan(0);
    expect(AUTOPILOT_429_BACKOFF_POLICY.maxDelayMs).toBeGreaterThanOrEqual(
      AUTOPILOT_429_BACKOFF_POLICY.baseDelayMs
    );
    expect(AUTOPILOT_429_BACKOFF_POLICY.maxRetries).toBeGreaterThanOrEqual(1);
    expect(AUTOPILOT_429_BACKOFF_POLICY.maxTotalWaitMs).toBeGreaterThanOrEqual(
      AUTOPILOT_429_BACKOFF_POLICY.baseDelayMs
    );
  });
});

describe("parseRetryAfterMs edge cases", () => {
  const nowMs = Date.UTC(2026, 11, 16, 21, 1, 0);

  it("returns null for null, empty, and whitespace-only values", () => {
    expect(parseRetryAfterMs(null, nowMs)).toBeNull();
    expect(parseRetryAfterMs("", nowMs)).toBeNull();
    expect(parseRetryAfterMs("   \t  ", nowMs)).toBeNull();
  });

  it("parses zero and whitespace-padded non-negative integer seconds", () => {
    expect(parseRetryAfterMs("0", nowMs)).toBe(0);
    expect(parseRetryAfterMs("  5  ", nowMs)).toBe(5000);
    expect(parseRetryAfterMs("007", nowMs)).toBe(7000);
  });

  it("rejects negative, signed, multi-dot, scientific, and trailing-garbage numeric strings while accepting decimal seconds", () => {
    expect(parseRetryAfterMs("1.5", nowMs)).toBe(1500);
    expect(parseRetryAfterMs("-1", nowMs)).toBeNull();
    expect(parseRetryAfterMs("+5", nowMs)).toBeNull();
    expect(parseRetryAfterMs("1.5.2", nowMs)).toBeNull();
    expect(parseRetryAfterMs("1e2", nowMs)).toBeNull();
    expect(parseRetryAfterMs("10s", nowMs)).toBeNull();
    expect(parseRetryAfterMs("NaN", nowMs)).toBeNull();
    expect(parseRetryAfterMs("Infinity", nowMs)).toBeNull();
  });

  it("parses future, exact-now, and past HTTP-dates", () => {
    const future = new Date(nowMs + 12_000).toUTCString();
    const exact = new Date(nowMs).toUTCString();
    const past = new Date(nowMs - 30_000).toUTCString();

    expect(parseRetryAfterMs(future, nowMs)).toBe(12_000);
    expect(parseRetryAfterMs(exact, nowMs)).toBe(0);
    expect(parseRetryAfterMs(past, nowMs)).toBe(0);
  });

  it("returns null for malformed HTTP-date strings", () => {
    expect(parseRetryAfterMs("not-a-valid-date", nowMs)).toBeNull();
    expect(
      parseRetryAfterMs("Wed, 32 Dec 2026 25:99:99 GMT", nowMs)
    ).toBeNull();
  });
});

describe("postWith429Backoff boundary and edge cases", () => {
  it("does not retry non-429 4xx or 5xx responses", async () => {
    for (const status of [400, 401, 403, 404, 422, 500, 502, 503]) {
      const sleep = vi.fn(async () => undefined);
      const onRetry = vi.fn();
      const post = vi.fn(async () => makeResponse(status, `err-${status}`));

      const result = await postWith429Backoff(
        post,
        "http://vertex.localhost/api/test",
        { method: "POST" },
        { onRetry, sleep }
      );

      expect(result.attempts).toBe(1);
      expect(result.response.status).toBe(status);
      expect(result.exhaustedReason).toBeNull();
      expect(result.totalWaitMs).toBe(0);
      expect(sleep).not.toHaveBeenCalled();
      expect(onRetry).not.toHaveBeenCalled();
    }
  });

  it("succeeds on the final allowed retry attempt", async () => {
    let clock = 1000;
    const sleeps: number[] = [];
    const events: BackoffRetryEvent[] = [];
    let calls = 0;

    const post = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) {
        return makeResponse(429, "rate limited");
      }
      return makeResponse(200, JSON.stringify({ json: { ok: true } }));
    });

    const result = await postWith429Backoff(
      post,
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: {
          baseDelayMs: 500,
          maxDelayMs: 2000,
          maxRetries: 2,
          maxTotalWaitMs: 5000,
        },
        monotonicNow: () => clock,
        onRetry: (event) => {
          events.push(event);
        },
        random: () => 0.5,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      }
    );

    expect(result.response.status).toBe(200);
    expect(result.attempts).toBe(3);
    expect(result.exhaustedReason).toBeNull();
    expect(sleeps).toHaveLength(2);
    expect(events).toHaveLength(2);
    expect(events[0]?.attempt).toBe(1);
    expect(events[0]?.maxAttempts).toBe(3);
    expect(events[1]?.attempt).toBe(2);
  });

  it("allows Retry-After equal to exact remainingBudgetMs and rejects Retry-After 1ms over budget", async () => {
    // Exact boundary: Retry-After = 5s, budget = 5000ms -> should retry once
    let exactClock = 0;
    const exactSleeps: number[] = [];
    let exactCalls = 0;
    const exactResult = await postWith429Backoff(
      async () => {
        exactCalls += 1;
        return exactCalls === 1
          ? makeResponse(429, "slow down", { "retry-after": "5" })
          : makeResponse(200, '{"ok":true}');
      },
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: { maxRetries: 2, maxTotalWaitMs: 5000 },
        monotonicNow: () => exactClock,
        sleep: async (ms) => {
          exactSleeps.push(ms);
          exactClock += ms;
        },
      }
    );

    expect(exactResult.response.status).toBe(200);
    expect(exactResult.attempts).toBe(2);
    expect(exactSleeps).toEqual([5000]);

    // 1ms over budget: Retry-After = 5s, budget = 4999ms -> should fail immediately with budget
    const overSleeps: number[] = [];
    const overResult = await postWith429Backoff(
      async () => makeResponse(429, "slow down", { "retry-after": "5" }),
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: { maxRetries: 2, maxTotalWaitMs: 4999 },
        monotonicNow: () => 0,
        sleep: async (ms) => {
          overSleeps.push(ms);
        },
      }
    );

    expect(overResult.response.status).toBe(429);
    expect(overResult.attempts).toBe(1);
    expect(overResult.exhaustedReason).toBe("budget");
    expect(overResult.retryAfterMs).toBe(5000);
    expect(overSleeps).toEqual([]);
  });

  it("handles Retry-After: 0 without consuming budget while still enforcing maxRetries", async () => {
    const sleeps: number[] = [];
    const events: BackoffRetryEvent[] = [];

    const result = await postWith429Backoff(
      async () => makeResponse(429, "retry now", { "retry-after": "0" }),
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: { maxRetries: 2, maxTotalWaitMs: 1000 },
        monotonicNow: () => 100,
        onRetry: (event) => {
          events.push(event);
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }
    );

    expect(result.attempts).toBe(3);
    expect(result.exhaustedReason).toBe("retries");
    expect(result.totalWaitMs).toBe(0);
    expect(sleeps).toEqual([]);
    expect(
      events.map((e) => ({ delayMs: e.delayMs, source: e.source }))
    ).toEqual([
      { delayMs: 0, source: "retry-after" },
      { delayMs: 0, source: "retry-after" },
    ]);
  });

  it("accounts for slow request duration via monotonicNow and exhausts budget when elapsed time consumes it", async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const post = vi.fn(async () => {
      // Simulate a slow HTTP 429 response taking 2000ms
      clock += 2000;
      return makeResponse(429, "slow 429");
    });

    const result = await postWith429Backoff(
      post,
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: {
          baseDelayMs: 500,
          maxDelayMs: 1000,
          maxRetries: 5,
          maxTotalWaitMs: 2000,
        },
        monotonicNow: () => clock,
        random: () => 1,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      }
    );

    expect(result.attempts).toBe(1);
    expect(result.exhaustedReason).toBe("budget");
    expect(result.remainingBudgetMs).toBe(0);
    expect(sleeps).toEqual([]);
  });

  it("clamps exponential delay to remainingBudgetMs with exponential-clamped source", async () => {
    let clock = 0;
    const events: BackoffRetryEvent[] = [];
    const sleeps: number[] = [];
    let calls = 0;

    const result = await postWith429Backoff(
      async () => {
        calls += 1;
        return calls === 1
          ? makeResponse(429, "busy")
          : makeResponse(200, '{"ok":true}');
      },
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: {
          baseDelayMs: 5000,
          maxDelayMs: 10_000,
          maxRetries: 3,
          maxTotalWaitMs: 1200,
        },
        monotonicNow: () => clock,
        onRetry: (event) => {
          events.push(event);
        },
        random: () => 1,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      }
    );

    expect(result.response.status).toBe(200);
    expect(sleeps).toEqual([1200]);
    expect(events[0]?.source).toBe("exponential-clamped");
    expect(events[0]?.delayMs).toBe(1200);
  });

  it("handles backward monotonicNow jump defensively without negative totalWaitMs", async () => {
    const ticks = [1000, 500, 400, 300];
    let index = 0;
    const monotonicNow = () => ticks[Math.min(index++, ticks.length - 1)] ?? 0;

    let calls = 0;
    const result = await postWith429Backoff(
      async () => {
        calls += 1;
        return calls === 1
          ? makeResponse(429, "busy")
          : makeResponse(200, '{"ok":true}');
      },
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: {
          baseDelayMs: 100,
          maxDelayMs: 200,
          maxRetries: 2,
          maxTotalWaitMs: 1000,
        },
        monotonicNow,
        random: () => 0.5,
        sleep: async () => undefined,
      }
    );

    expect(result.response.status).toBe(200);
    expect(result.totalWaitMs).toBeGreaterThanOrEqual(0);
    expect(result.remainingBudgetMs).toBeGreaterThanOrEqual(0);
    expect(result.remainingBudgetMs).toBeLessThanOrEqual(1000);
  });

  it("handles zero policy overrides (maxRetries: 0 and maxTotalWaitMs: 0) without hanging", async () => {
    const sleeps: number[] = [];
    const zeroRetries = await postWith429Backoff(
      async () => makeResponse(429, "rate limited"),
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: { maxRetries: 0 },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }
    );

    expect(zeroRetries.attempts).toBe(1);
    expect(zeroRetries.exhaustedReason).toBe("retries");
    expect(sleeps).toEqual([]);

    const zeroBudget = await postWith429Backoff(
      async () => makeResponse(429, "rate limited"),
      "http://vertex.localhost/api/test",
      { method: "POST" },
      {
        backoff: { maxRetries: 3, maxTotalWaitMs: 0 },
        monotonicNow: () => 0,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }
    );

    expect(zeroBudget.attempts).toBe(1);
    expect(zeroBudget.exhaustedReason).toBe("budget");
    expect(sleeps).toEqual([]);
  });

  it("bounds jitter delay when random() returns 0 or 1", async () => {
    for (const randomValue of [0, 1]) {
      const sleeps: number[] = [];
      let clock = 0;
      let calls = 0;
      await postWith429Backoff(
        async () => {
          calls += 1;
          return calls === 1
            ? makeResponse(429, "busy")
            : makeResponse(200, "{}");
        },
        "http://vertex.localhost/api/test",
        { method: "POST" },
        {
          backoff: {
            baseDelayMs: 1000,
            maxDelayMs: 2000,
            maxRetries: 2,
            maxTotalWaitMs: 5000,
          },
          monotonicNow: () => clock,
          random: () => randomValue,
          sleep: async (ms) => {
            sleeps.push(ms);
            clock += ms;
          },
        }
      );

      expect(sleeps).toHaveLength(1);
      expect(sleeps[0]).toBeGreaterThanOrEqual(0);
      expect(sleeps[0]).toBeLessThanOrEqual(2000);
    }
  });

  it("propagates network errors from post without retrying", async () => {
    const sleep = vi.fn(async () => undefined);
    const post = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    await expect(
      postWith429Backoff(
        post,
        "http://vertex.localhost/api/test",
        { method: "POST" },
        { sleep }
      )
    ).rejects.toThrow("fetch failed");

    expect(post).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("format429RetryLog and formatHttpError edge cases", () => {
  it("formats retry log with attempt, delay, budget, and source", () => {
    const line = format429RetryLog("autopilot tick", {
      attempt: 2,
      delayMs: 1500,
      maxAttempts: 5,
      remainingBudgetMs: 18_500,
      source: "exponential",
    });

    expect(line).toContain("autopilot tick");
    expect(line).toContain("429");
    expect(line).toContain("2/5");
    expect(line).toContain("1500");
    expect(line).toContain("exponential");
  });

  it("redacts every occurrence of the secret in formatHttpError and handles empty redact", () => {
    const secret = "vrx_secret_key_12345";
    const result = {
      attempts: 3,
      exhaustedReason: "retries" as const,
      remainingBudgetMs: 4000,
      response: makeResponse(429, ""),
      retryAfterMs: null,
      text: `first=${secret} second=${secret}`,
      totalWaitMs: 2000,
    };

    const redacted = formatHttpError("autopilot tick", result, secret);
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain("429");
    expect(redacted).toContain("3");

    const emptyRedact = formatHttpError("autopilot tick", result, "");
    expect(emptyRedact).toContain("429");
  });
});

describe("runAutopilotTick edge cases", () => {
  const baseEnv = {
    VERTEX_AGENT_API_KEY: "vrx_test_secret_token_999",
    VERTEX_ORIGIN: "http://vertex.localhost:3000",
  };

  it("fails cleanly when required env vars are missing, blank, or invalid URL", async () => {
    const post = vi.fn(async () => makeResponse(200, "{}"));

    for (const env of [
      {},
      { VERTEX_AGENT_API_KEY: "   ", VERTEX_ORIGIN: "http://vertex.localhost" },
      { VERTEX_AGENT_API_KEY: "key", VERTEX_ORIGIN: "not-a-url" },
    ]) {
      const writers = makeWriters();
      const code = await runAutopilotTick([], {
        env,
        post,
        stderr: writers.stderrWriter,
        stdout: writers.stdoutWriter,
      });

      expect(code).not.toBe(0);
      expect(writers.stderr.join("")).not.toBe("");
      expect(post).not.toHaveBeenCalled();
    }
  });

  it("sends campaign id in body when provided and empty object when omitted", async () => {
    const bodies: string[] = [];
    const post = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body ?? ""));
      return makeResponse(200, JSON.stringify({ json: { ticked: 1 } }));
    });

    const w1 = makeWriters();
    const code1 = await runAutopilotTick([], {
      env: baseEnv,
      post,
      stderr: w1.stderrWriter,
      stdout: w1.stdoutWriter,
    });
    expect(code1).toBe(0);

    const w2 = makeWriters();
    const code2 = await runAutopilotTick(["camp_42"], {
      env: baseEnv,
      post,
      stderr: w2.stderrWriter,
      stdout: w2.stdoutWriter,
    });
    expect(code2).toBe(0);

    expect(bodies).toEqual([
      JSON.stringify({ json: {} }),
      JSON.stringify({ json: { id: "camp_42" } }),
    ]);
  });

  it("handles malformed JSON on 200 after 429 recovery without leaking the API key", async () => {
    const writers = makeWriters();
    let calls = 0;
    const post = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return makeResponse(
          429,
          `rate limit for ${baseEnv.VERTEX_AGENT_API_KEY}`
        );
      }
      return makeResponse(200, `<html>${baseEnv.VERTEX_AGENT_API_KEY}</html>`);
    });

    const code = await runAutopilotTick([], {
      backoff: {
        baseDelayMs: 10,
        maxDelayMs: 20,
        maxRetries: 2,
        maxTotalWaitMs: 1000,
      },
      env: baseEnv,
      monotonicNow: () => 0,
      post,
      random: () => 0.5,
      sleep: async () => undefined,
      stderr: writers.stderrWriter,
      stdout: writers.stdoutWriter,
    });

    expect(code).not.toBe(0);
    expect(writers.stdout.join("")).not.toContain(baseEnv.VERTEX_AGENT_API_KEY);
    expect(writers.stderr.join("")).not.toContain(baseEnv.VERTEX_AGENT_API_KEY);
  });

  it("redacts API key echoed in 429 error body with control characters", async () => {
    const writers = makeWriters();
    const post = vi.fn(async () =>
      makeResponse(
        429,
        `denied\r\n\x1b[31mkey=${baseEnv.VERTEX_AGENT_API_KEY}\x1b[0m`
      )
    );

    const code = await runAutopilotTick([], {
      backoff: { maxRetries: 0 },
      env: baseEnv,
      post,
      sleep: async () => undefined,
      stderr: writers.stderrWriter,
      stdout: writers.stdoutWriter,
    });

    expect(code).toBe(0);
    const errOutput = writers.stderr.join("");
    expect(errOutput).not.toContain(baseEnv.VERTEX_AGENT_API_KEY);
    expect(errOutput).toContain("deferred");
    expect(errOutput).toContain("429");
  });

  it("does not retry 401 and redacts echoed API key", async () => {
    const writers = makeWriters();
    const sleep = vi.fn(async () => undefined);
    const post = vi.fn(async () =>
      makeResponse(401, `bad key ${baseEnv.VERTEX_AGENT_API_KEY}`)
    );

    const code = await runAutopilotTick([], {
      env: baseEnv,
      post,
      sleep,
      stderr: writers.stderrWriter,
      stdout: writers.stdoutWriter,
    });

    expect(code).not.toBe(0);
    expect(post).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(writers.stderr.join("")).not.toContain(baseEnv.VERTEX_AGENT_API_KEY);
  });
});
