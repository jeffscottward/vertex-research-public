import { describe, expect, it, vi } from "vitest";

import { runAutopilotTick } from "./tick.ts";

const io = (
  env: Record<string, string | undefined>,
  response: Response = Response.json({ json: { results: [] } })
) => {
  const out: string[] = [];
  const err: string[] = [];
  const post = vi.fn(async () => response);
  return {
    err,
    io: {
      env,
      post,
      stderr: { write: (text: string) => err.push(text) },
      stdout: { write: (text: string) => out.push(text) },
    },
    out,
    post,
  };
};

const env = {
  VERTEX_AGENT_API_KEY: "secret-key",
  VERTEX_ORIGIN: "http://vertex.localhost/x",
};

describe("autopilot tick client", () => {
  it("posts one tick request with the write key and prints the result", async () => {
    const run = io(env);
    expect(await runAutopilotTick([], run.io)).toBe(0);
    expect(run.post).toHaveBeenCalledWith(
      "http://vertex.localhost/api/orpc/autopilot/campaigns/tick",
      expect.objectContaining({
        body: JSON.stringify({ json: {} }),
        method: "POST",
      })
    );
    expect(run.out).toEqual(['{"results":[]}\n']);
    const one = io(env, new Response("{}"));
    expect(await runAutopilotTick(["camp-1"], one.io)).toBe(0);
    expect(one.post).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ json: { id: "camp-1" } }),
      })
    );
    expect(one.out).toEqual(["null\n"]);
  });

  it("fails without configuration or on an HTTP error and never prints the key", async () => {
    const missing = io({ VERTEX_ORIGIN: "http://vertex.localhost" });
    expect(await runAutopilotTick([], missing.io)).toBe(1);
    expect(missing.err.join("")).toContain("VERTEX_AGENT_API_KEY is required");
    const blank = io({ ...env, VERTEX_ORIGIN: " " });
    expect(await runAutopilotTick([], blank.io)).toBe(1);
    const badScheme = io({ ...env, VERTEX_ORIGIN: "ftp://vertex.localhost" });
    expect(await runAutopilotTick([], badScheme.io)).toBe(1);
    expect(badScheme.post).not.toHaveBeenCalled();
    expect(badScheme.err.join("")).toContain(
      "VERTEX_ORIGIN must use http or https"
    );
    const badHeader = io({ ...env, VERTEX_AGENT_API_KEY: "bad\nsecret-key" });
    expect(await runAutopilotTick([], badHeader.io)).toBe(1);
    expect(badHeader.post).not.toHaveBeenCalled();
    expect(badHeader.err.join("")).toContain("autopilot tick failed:");
    expect(badHeader.err.join("")).not.toContain("bad\nsecret-key");
    const denied = io(env, new Response("forbidden", { status: 403 }));
    expect(await runAutopilotTick([], denied.io)).toBe(1);
    expect(denied.err.join("")).toContain("HTTP 403: forbidden");
    expect(denied.err.join("")).not.toContain("secret-key");
    const invalidJson = io(env, new Response("not-json"));
    expect(await runAutopilotTick([], invalidJson.io)).toBe(1);
    expect(invalidJson.err.join("")).toContain("autopilot tick failed:");
    const nonErrorThrow = io(env);
    nonErrorThrow.io.stdout = {
      write: () => {
        throw "stdout broken secret-key";
      },
    };
    expect(await runAutopilotTick([], nonErrorThrow.io)).toBe(1);
    expect(nonErrorThrow.err.join("")).toContain(
      "autopilot tick failed: stdout broken [REDACTED]"
    );
    expect(nonErrorThrow.err.join("")).not.toContain("secret-key");
  });

  it("retries HTTP 429 with exponential backoff and Retry-After, logging without leaking the key", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const sleeps: number[] = [];
    const responses = [
      new Response(
        '{"json":{"code":"TOO_MANY_REQUESTS","status":429,"message":"Agent API key rate limit exceeded"}}',
        { status: 429 }
      ),
      new Response("rate limited", {
        headers: { "retry-after": "1" },
        status: 429,
      }),
      Response.json({ json: { results: [{ id: "camp-1" }] } }),
    ];
    let idx = 0;
    const post = vi.fn(async () => responses[idx++] as Response);

    const exitCode = await runAutopilotTick([], {
      env,
      monotonicNow: () => 0,
      post,
      random: () => 1,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      stderr: { write: (text: string) => err.push(text) },
      stdout: { write: (text: string) => out.push(text) },
    });

    expect(exitCode).toBe(0);
    expect(post).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([500, 1000]);
    expect(out).toEqual(['{"results":[{"id":"camp-1"}]}\n']);
    const stderrText = err.join("");
    expect(stderrText).toContain("attempt 1/4");
    expect(stderrText).toContain("source=exponential");
    expect(stderrText).toContain("attempt 2/4");
    expect(stderrText).toContain("source=retry-after");
    expect(stderrText).not.toContain("secret-key");
  });

  it("retries HTTP 503 DATABASE_CAPACITY, 502/504, and network errors with exponential backoff and recovers", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const sleeps: number[] = [];
    let call = 0;
    const post = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return new Response(
          '{"error":"Service temporarily at capacity","code":"DATABASE_CAPACITY"}',
          { status: 503 }
        );
      }
      if (call === 2) {
        throw new TypeError("fetch failed: ECONNRESET");
      }
      if (call === 3) {
        return new Response("upstream timeout", { status: 504 });
      }
      return Response.json({ json: { results: [{ id: "camp-2" }] } });
    });

    const exitCode = await runAutopilotTick([], {
      env,
      monotonicNow: () => 0,
      post,
      random: () => 1,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      stderr: { write: (text: string) => err.push(text) },
      stdout: { write: (text: string) => out.push(text) },
    });

    expect(exitCode).toBe(0);
    expect(post).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([500, 1000, 2000]);
    expect(out).toEqual(['{"results":[{"id":"camp-2"}]}\n']);
    const stderrText = err.join("");
    expect(stderrText).toContain("transient error (HTTP 503, attempt 1/4)");
    expect(stderrText).toContain("transient network error (attempt 2/4)");
    expect(stderrText).toContain("transient error (HTTP 504, attempt 3/4)");
    expect(stderrText).not.toContain("secret-key");
  });

  it("defers cleanly (exit 0) when transient 503, 429, or network retries exhaust, and fails (exit 1) on non-429 4xx", async () => {
    // Exhaust maxRetries on 503 DATABASE_CAPACITY -> deferred (exit 0), not systemd failed
    const capacityErr: string[] = [];
    const capacitySleeps: number[] = [];
    const capacityPost = vi.fn(
      async () =>
        new Response(
          '{"error":"Service temporarily at capacity","code":"DATABASE_CAPACITY"}',
          { status: 503 }
        )
    );
    expect(
      await runAutopilotTick([], {
        env,
        monotonicNow: () => 0,
        post: capacityPost,
        random: () => 0,
        sleep: async (ms) => {
          capacitySleeps.push(ms);
        },
        stderr: { write: (text: string) => capacityErr.push(text) },
        stdout: { write: () => undefined },
      })
    ).toBe(0);
    expect(capacityPost).toHaveBeenCalledTimes(4);
    expect(capacitySleeps).toEqual([250, 500, 1000]);
    expect(capacityErr.join("")).toContain(
      'autopilot tick deferred (will retry next tick): autopilot tick returned HTTP 503 after 4 attempts (retries exhausted): {"error":"Service temporarily at capacity","code":"DATABASE_CAPACITY"}'
    );

    // Exhaust maxRetries on 429 -> deferred (exit 0) with key redaction
    const exhaustErr: string[] = [];
    const exhaustSleeps: number[] = [];
    const exhaustPost = vi.fn(
      async () => new Response("rate limit secret-key", { status: 429 })
    );
    expect(
      await runAutopilotTick([], {
        env,
        monotonicNow: () => 0,
        post: exhaustPost,
        random: () => 0,
        sleep: async (ms) => {
          exhaustSleeps.push(ms);
        },
        stderr: { write: (text: string) => exhaustErr.push(text) },
        stdout: { write: () => undefined },
      })
    ).toBe(0);
    expect(exhaustPost).toHaveBeenCalledTimes(4);
    expect(exhaustSleeps).toEqual([250, 500, 1000]);
    const exhaustLog = exhaustErr.join("");
    expect(exhaustLog).toContain(
      "autopilot tick deferred (will retry next tick): autopilot tick returned HTTP 429 after 4 attempts (retries exhausted): rate limit [REDACTED]"
    );
    expect(exhaustLog).not.toContain("secret-key");

    // Exhaust maxRetries on network error -> deferred (exit 0) with key redaction
    const netErr: string[] = [];
    const netSleeps: number[] = [];
    const netPost = vi.fn(async () => {
      throw new Error("socket closed secret-key\nnext");
    });
    expect(
      await runAutopilotTick([], {
        env,
        monotonicNow: () => 0,
        post: netPost,
        random: () => 0,
        sleep: async (ms) => {
          netSleeps.push(ms);
        },
        stderr: { write: (text: string) => netErr.push(text) },
        stdout: { write: () => undefined },
      })
    ).toBe(0);
    expect(netPost).toHaveBeenCalledTimes(4);
    expect(netSleeps).toEqual([250, 500, 1000]);
    const netLog = netErr.join("");
    expect(netLog).toContain(
      "autopilot tick deferred (will retry next tick): autopilot tick network error after 4 attempts (retries exhausted): socket closed [REDACTED] next"
    );
    expect(netLog).not.toContain("secret-key");

    // Fail fast within tick on oversized Retry-After exceeding budget -> deferred (exit 0)
    const budgetErr: string[] = [];
    const budgetSleep = vi.fn(async () => undefined);
    const budgetPost = vi.fn(
      async () =>
        new Response("long lockout", {
          headers: { "retry-after": "60" },
          status: 429,
        })
    );
    expect(
      await runAutopilotTick([], {
        backoff: { maxTotalWaitMs: 4000 },
        env,
        monotonicNow: () => 0,
        post: budgetPost,
        sleep: budgetSleep,
        stderr: { write: (text: string) => budgetErr.push(text) },
        stdout: { write: () => undefined },
      })
    ).toBe(0);
    expect(budgetPost).toHaveBeenCalledTimes(1);
    expect(budgetSleep).not.toHaveBeenCalled();
    expect(budgetErr.join("")).toContain("backoff budget exhausted");
    expect(budgetErr.join("")).toContain("60000ms > remaining budget 4000ms");

    // Non-429 4xx fails immediately with 0 retries and exit 1
    for (const status of [400, 401, 403]) {
      const err: string[] = [];
      const sleep = vi.fn(async () => undefined);
      const post = vi.fn(async () => new Response("nope", { status }));
      expect(
        await runAutopilotTick([], {
          env,
          post,
          sleep,
          stderr: { write: (text: string) => err.push(text) },
          stdout: { write: () => undefined },
        })
      ).toBe(1);
      expect(post).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(err.join("")).toContain(`HTTP ${status}: nope`);
    }
  });
});
