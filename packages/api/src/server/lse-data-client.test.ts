import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearLseDataClientsForTesting,
  createLseDataClient,
  lseDataClientFor,
  resolveLseDataConfig,
} from "./lse-data-client.ts";

const makeResponse = (
  status: number,
  body: string,
  headers: Record<string, string> = {}
): Response => {
  if (status >= 300 && status < 400) {
    return new Response(null, { headers, status });
  }
  return new Response(body, { headers, status });
};

describe("resolveLseDataConfig", () => {
  it("resolves valid HTTPS config, defaults baseUrl, and rejects secrets/non-HTTPS unless loopback opted in", () => {
    expect(resolveLseDataConfig(undefined, undefined)).toBeNull();
    expect(resolveLseDataConfig(undefined, "   ")).toBeNull();
    expect(resolveLseDataConfig(undefined, "test-lse-key")).toEqual({
      apiKey: "test-lse-key",
      baseUrl: "https://download.londonstrategicedge.com",
    });
    expect(
      resolveLseDataConfig("https://example.test/v3", "test-lse-key")
    ).toEqual({
      apiKey: "test-lse-key",
      baseUrl: "https://example.test",
    });
    expect(
      resolveLseDataConfig("https://example.test?key=x", "test-lse-key")
    ).toBeNull();
    expect(resolveLseDataConfig("not a url", "test-lse-key")).toBeNull();
    expect(
      resolveLseDataConfig("https://user:pass@example.test", "test-lse-key")
    ).toBeNull();
    expect(
      resolveLseDataConfig("http://127.0.0.1:9999", "test-lse-key")
    ).toBeNull();
    expect(
      resolveLseDataConfig("http://127.0.0.1:9999", "test-lse-key", {
        allowLoopbackHttp: true,
      })
    ).toEqual({
      apiKey: "test-lse-key",
      baseUrl: "http://127.0.0.1:9999",
    });
    expect(
      resolveLseDataConfig("http://example.test", "test-lse-key", {
        allowLoopbackHttp: true,
      })
    ).toBeNull();
  });
});

describe("createLseDataClient", () => {
  afterEach(() => {
    clearLseDataClientsForTesting();
  });

  it("sends X-API-Key header only (never query string), normalizes sorted params, caches JSON/CSV, and bypasses cache at ttlMs=0", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let clock = 10_000;
    const client = createLseDataClient(
      { apiKey: "secret-key-1234", baseUrl: "https://download.test" },
      {
        fetch: async (url, init) => {
          calls.push({ init, url });
          if (url.includes("/v3/export")) {
            return makeResponse(200, "date,close\n2026-10-01,100\n");
          }
          return makeResponse(200, JSON.stringify({ ok: true }));
        },
        minIntervalMs: 0,
        now: () => clock,
        sleep: async () => undefined,
      }
    );

    const first = await client.getJson("/v3/markets", {
      a: "1",
      b: "2",
      skip: undefined,
    });
    expect(first).toEqual({ cached: false, data: { ok: true }, ok: true });
    expect(calls[0]?.url).toBe("https://download.test/v3/markets?a=1&b=2");
    expect(calls[0]?.url).not.toContain("secret-key-1234");
    expect(calls[0]?.init.redirect).toBe("manual");
    const firstHeaders = calls[0]?.init.headers as
      | Record<string, string>
      | undefined;
    expect(firstHeaders?.["X-API-Key"]).toBe("secret-key-1234");

    // Cache hit
    const second = await client.getJson("/v3/markets", { a: "1", b: "2" });
    expect(second).toEqual({ cached: true, data: { ok: true }, ok: true });
    expect(calls).toHaveLength(1);

    // Expired cache triggers fresh fetch
    clock += 120_000;
    const third = await client.getJson("/v3/markets", { a: "1", b: "2" });
    expect(third).toEqual({ cached: false, data: { ok: true }, ok: true });
    expect(calls).toHaveLength(2);

    // CSV fetch + ttlMs 0 bypass
    const csv1 = await client.getCsv("/v3/export", { symbol: "AAPL" }, 0);
    expect(csv1).toEqual({
      cached: false,
      data: "date,close\n2026-10-01,100\n",
      ok: true,
    });
    const csv2 = await client.getCsv("/v3/export", { symbol: "AAPL" }, 0);
    expect(csv2.ok && csv2.cached).toBe(false);
    expect(calls).toHaveLength(4);
    expect(client.cooldownSeconds()).toBe(0);
  });

  it("evicts oldest cache entry past 200 items", async () => {
    let fetches = 0;
    const client = createLseDataClient(
      { apiKey: "key-evict", baseUrl: "https://download.test" },
      {
        fetch: async () => {
          fetches += 1;
          return makeResponse(200, JSON.stringify({ n: fetches }));
        },
        maxRequestsPerMinute: 500,
        minIntervalMs: 0,
        sleep: async () => undefined,
      }
    );

    for (let i = 0; i < 201; i += 1) {
      await client.getJson("/v3/pairs", { offset: i }, 60_000);
    }
    // Entry 0 was evicted, so fetching offset=0 misses cache
    const refetch0 = await client.getJson("/v3/pairs", { offset: 0 }, 60_000);
    expect(refetch0.ok && refetch0.cached).toBe(false);
    expect(fetches).toBe(202);
  });

  it("paces concurrent callers, serves post-turn cache hits, and enforces spacing + local per-minute cap", async () => {
    let clock = 1000;
    const sleeps: number[] = [];
    let releaseFirst!: () => void;
    let fetchCount = 0;

    const client = createLseDataClient(
      { apiKey: "key-pace", baseUrl: "https://download.test" },
      {
        fetch: async (url) => {
          fetchCount += 1;
          if (fetchCount === 1) {
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return makeResponse(200, JSON.stringify({ url }));
        },
        maxRequestsPerMinute: 2,
        minIntervalMs: 100,
        now: () => clock,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      }
    );

    const p1 = client.getJson("/v3/markets", undefined, 60_000);
    const p2 = client.getJson("/v3/markets", undefined, 60_000);
    const p3 = client.getJson("/v3/markets", undefined, 60_000);
    // Let p1 start, then resolve it so p2 & p3 wake in FIFO order (exercising multi-waiter wake) and hit cache
    await Promise.resolve();
    releaseFirst();
    const [r1, r2, r3Cached] = await Promise.all([p1, p2, p3]);
    expect(r1.ok && r1.cached).toBe(false);
    expect(r2.ok && r2.cached).toBe(true);
    expect(r3Cached.ok && r3Cached.cached).toBe(true);
    expect(fetchCount).toBe(1);

    // Second distinct call waits for minIntervalMs spacing
    clock += 20;
    const r3 = await client.getJson("/v3/health", undefined, 0);
    expect(r3.ok).toBe(true);
    expect(sleeps).toEqual([80]);

    // Third call within 60s window hits local rate cap (maxRequestsPerMinute=2)
    clock += 100;
    const r4 = await client.getJson("/v3/usage", undefined, 0);
    expect(r4).toMatchObject({
      code: "local-rate-limit",
      kind: "rate_limited",
      ok: false,
      status: 429,
    });

    // Advancing past 60s prunes old starts and allows requests again
    clock += 61_000;
    const r5 = await client.getJson("/v3/usage", undefined, 0);
    expect(r5.ok).toBe(true);
  });

  it("handles waiter timeout when active turn stalls past stepDeadlineMs", async () => {
    let clock = 0;
    let firstFetchResolve!: (res: Response) => void;
    let callNum = 0;
    const client = createLseDataClient(
      { apiKey: "key-stall", baseUrl: "https://download.test" },
      {
        fetch: async () => {
          callNum += 1;
          if (callNum === 1) {
            return new Promise<Response>((resolve) => {
              firstFetchResolve = resolve;
            });
          }
          return makeResponse(200, JSON.stringify({ recovered: true }));
        },
        minIntervalMs: 1,
        now: () => {
          if (clock >= 2004) {
            clockCalls += 1;
            if (clockCalls > 3) clock = 2010;
          }
          return clock;
        },
        sleep: async () => undefined,
        timeoutMs: 5,
      }
    );

    let clockCalls = 0;
    const stalled = client.getJson("/v3/health", undefined, 0);
    await Promise.resolve();
    // Advance clock to 2004 (2ms left on 2006ms deadline); after waitAtMost times out, clock jumps to 2010
    clock = 2004;
    const second = await client.getJson("/v3/markets", undefined, 0);
    expect(second).toEqual({
      cached: false,
      data: { recovered: true },
      ok: true,
    });
    // Resolve stalled first call cleanly (releaseTurn ignores stale turn)
    firstFetchResolve(makeResponse(200, JSON.stringify({ late: true })));
    await stalled;
  });

  it("trips global AUTH_FAILED cooldown on 401 and key-wide 403, but NOT on per-query 403", async () => {
    let clock = 50_000;
    let calls = 0;
    const responses: Response[] = [
      makeResponse(
        403,
        JSON.stringify({
          code: "history-limit",
          message: "Free plan includes 10 years",
        })
      ),
      makeResponse(200, JSON.stringify({ ok: true })),
      makeResponse(
        403,
        JSON.stringify({
          code: "plan-ended",
          message: "Subscription ended",
        })
      ),
    ];

    const client = createLseDataClient(
      { apiKey: "key-auth", baseUrl: "https://download.test" },
      {
        authCooldownSeconds: 300,
        fetch: async () => {
          calls += 1;
          return responses[calls - 1] ?? makeResponse(200, "{}");
        },
        minIntervalMs: 0,
        now: () => clock,
        sleep: async () => undefined,
      }
    );

    // Per-query 403 does NOT trip shared auth cooldown
    const historyErr = await client.getJson(
      "/v3/export",
      { from: "1990-01-01" },
      0
    );
    expect(historyErr).toMatchObject({
      code: "history-limit",
      kind: "forbidden",
      ok: false,
      retryAfterSeconds: null,
      status: 403,
    });
    const nextOk = await client.getJson("/v3/health", undefined, 0);
    expect(nextOk.ok).toBe(true);

    // Key-wide 403 (plan-ended) DOES trip shared auth cooldown
    const ended = await client.getJson("/v3/markets", undefined, 0);
    expect(ended).toMatchObject({
      code: "plan-ended",
      kind: "auth_failed",
      ok: false,
      retryAfterSeconds: 300,
      status: 403,
    });

    // Subsequent call fails fast from auth cooldown without invoking fetch
    const blocked = await client.getJson("/v3/usage", undefined, 0);
    expect(blocked).toMatchObject({
      code: "auth-cooldown",
      kind: "auth_failed",
      ok: false,
      status: 403,
    });
    expect(calls).toBe(3);

    // After cooldown expires, 401 trips cooldown again
    clock += 301_000;
    const unauthClient = createLseDataClient(
      { apiKey: "bad-key", baseUrl: "https://download.test" },
      {
        fetch: async () =>
          makeResponse(
            401,
            JSON.stringify({ code: "key-unknown", message: "Unknown key" })
          ),
        minIntervalMs: 0,
        now: () => clock,
        sleep: async () => undefined,
      }
    );
    const unauth = await unauthClient.getJson("/v3/health", undefined, 0);
    expect(unauth).toMatchObject({
      code: "key-unknown",
      kind: "auth_failed",
      ok: false,
      status: 401,
    });
  });

  it("maps 429 cooldown, 404, 400, 413, 5xx, 3xx redirect, invalid JSON, timeout, oversize, and transport errors cleanly", async () => {
    const clock = 10_000;
    const makeSingle = (
      fn: (url: string, init: RequestInit) => Promise<Response>,
      extra: { maxJsonBytes?: number; timeoutMs?: number } = {}
    ) =>
      createLseDataClient(
        { apiKey: "key-err", baseUrl: "https://download.test" },
        {
          fetch: fn,
          minIntervalMs: 0,
          now: () => clock,
          sleep: async () => undefined,
          ...extra,
        }
      );

    // 429 with retry_after in body + fail-fast second call
    const rlClient = makeSingle(async () =>
      makeResponse(
        429,
        JSON.stringify({
          code: "calls-exhausted",
          message: "60 calls/min",
          retry_after: 42,
        })
      )
    );
    const rl1 = await rlClient.getJson("/v3/health", undefined, 0);
    expect(rl1).toMatchObject({
      code: "calls-exhausted",
      kind: "rate_limited",
      ok: false,
      retryAfterSeconds: 42,
      status: 429,
    });
    expect(rlClient.cooldownSeconds()).toBe(42);
    const rl2 = await rlClient.getJson("/v3/markets", undefined, 0);
    expect(rl2).toMatchObject({
      code: "calls-exhausted",
      kind: "rate_limited",
      ok: false,
      status: 429,
    });

    // 429 fallback to Retry-After header when body is non-JSON
    const rlHeader = makeSingle(async () =>
      makeResponse(429, "Too Many Requests", { "retry-after": "17" })
    );
    expect(await rlHeader.getJson("/v3/health", undefined, 0)).toMatchObject({
      code: "calls-exhausted",
      kind: "rate_limited",
      retryAfterSeconds: 17,
      status: 429,
    });

    // 429 body retry_after is clamped to [1, 3600]
    const rlClampedMax = makeSingle(async () =>
      makeResponse(
        429,
        JSON.stringify({ code: "calls-exhausted", retry_after: 999_999 })
      )
    );
    expect(
      await rlClampedMax.getJson("/v3/health", undefined, 0)
    ).toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: 3600,
      status: 429,
    });
    const rlClampedMin = makeSingle(async () =>
      makeResponse(
        429,
        JSON.stringify({ code: "calls-exhausted", retry_after: 0 })
      )
    );
    expect(
      await rlClampedMin.getJson("/v3/health", undefined, 0)
    ).toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: 1,
      status: 429,
    });

    // 404, 400, 413, 502 (with detail, with code-only, with plain HTML, with array JSON)
    expect(
      await makeSingle(async () =>
        makeResponse(404, JSON.stringify({ code: "symbol-unknown" }))
      ).getJson("/v3/overview", undefined, 0)
    ).toMatchObject({
      code: "symbol-unknown",
      kind: "not_found",
      message: "LSE Data 3.0 HTTP 404 (symbol-unknown)",
      status: 404,
    });
    expect(
      await makeSingle(async () =>
        makeResponse(400, JSON.stringify({ detail: "bad range" }))
      ).getJson("/v3/estimate", undefined, 0)
    ).toMatchObject({ code: "bad-request", kind: "bad_request", status: 400 });
    expect(
      await makeSingle(async () =>
        makeResponse(413, JSON.stringify({ code: "export-too-wide" }))
      ).getJson("/v3/export", undefined, 0)
    ).toMatchObject({
      code: "export-too-wide",
      kind: "bad_request",
      status: 413,
    });
    expect(
      await makeSingle(async () =>
        makeResponse(503, "<html>down</html>")
      ).getJson("/v3/health", undefined, 0)
    ).toMatchObject({
      code: null,
      kind: "http",
      message: "LSE Data 3.0 upstream returned HTTP 503",
      status: 503,
    });
    // 5xx JSON error with code never echoes raw upstream message text
    expect(
      await makeSingle(async () =>
        makeResponse(
          502,
          JSON.stringify({
            code: "backend-crash",
            message: "secret internal stack",
          })
        )
      ).getJson("/v3/health", undefined, 0)
    ).toMatchObject({
      code: "backend-crash",
      kind: "http",
      message: "LSE Data 3.0 HTTP 502 (backend-crash)",
      status: 502,
    });
    // Unhandled 4xx (e.g. 422) preserves parsed safe message
    expect(
      await makeSingle(async () =>
        makeResponse(
          422,
          JSON.stringify({ code: "unprocessable", message: "invalid range" })
        )
      ).getJson("/v3/health", undefined, 0)
    ).toMatchObject({
      code: "unprocessable",
      kind: "http",
      message: "LSE Data 3.0 HTTP 422 (unprocessable): invalid range",
      status: 422,
    });
    expect(
      await makeSingle(async () =>
        makeResponse(403, JSON.stringify([1, 2]))
      ).getJson("/v3/health", undefined, 0)
    ).toMatchObject({ code: "forbidden", kind: "forbidden", status: 403 });
    expect(
      await makeSingle(async () => makeResponse(401, "unauthorized")).getJson(
        "/v3/health",
        undefined,
        0
      )
    ).toMatchObject({
      code: "auth-rejected",
      kind: "auth_failed",
      status: 401,
    });
    expect(
      await makeSingle(async () => makeResponse(404, "missing")).getJson(
        "/v3/health",
        undefined,
        0
      )
    ).toMatchObject({ code: "not-found", kind: "not_found", status: 404 });

    // 3xx redirect blocked
    expect(
      await makeSingle(async () =>
        makeResponse(302, "", { location: "https://evil.example" })
      ).getJson("/v3/health", undefined, 0)
    ).toMatchObject({
      code: "unexpected-redirect",
      kind: "invalid_response",
      status: 302,
    });

    // Malformed JSON
    expect(
      await makeSingle(async () => makeResponse(200, "not json")).getJson(
        "/v3/health",
        undefined,
        0
      )
    ).toMatchObject({ code: "invalid-json", kind: "invalid_response" });

    // Response too large
    expect(
      await makeSingle(async () => makeResponse(200, "x".repeat(200)), {
        maxJsonBytes: 50,
      }).getJson("/v3/health", undefined, 0)
    ).toMatchObject({ code: "response-too-large", kind: "response_too_large" });

    // Transport error
    expect(
      await makeSingle(async () => {
        throw new Error("ECONNRESET");
      }).getJson("/v3/health", undefined, 0)
    ).toMatchObject({ code: "transport-error", kind: "transport" });

    // Timeout
    expect(
      await makeSingle(
        async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError"))
            );
          }),
        { timeoutMs: 10 }
      ).getJson("/v3/health", undefined, 0)
    ).toMatchObject({ code: "timeout", kind: "timeout" });

    // Post-turn gate check blocks a queued caller when earlier request tripped rate-limit
    let firstBlockedResolve!: () => void;
    let seq = 0;
    const queuedRl = createLseDataClient(
      { apiKey: "key-q", baseUrl: "https://download.test" },
      {
        fetch: async () => {
          seq += 1;
          await new Promise<void>((r) => {
            firstBlockedResolve = r;
          });
          return makeResponse(429, JSON.stringify({ retry_after: 30 }));
        },
        minIntervalMs: 0,
        now: () => clock,
        sleep: async () => undefined,
      }
    );
    const q1 = queuedRl.getJson("/v3/health", undefined, 0);
    const q2 = queuedRl.getJson("/v3/markets", undefined, 0);
    await Promise.resolve();
    firstBlockedResolve();
    const [qr1, qr2] = await Promise.all([q1, q2]);
    expect(qr1.ok).toBe(false);
    expect(qr2).toMatchObject({ kind: "rate_limited", ok: false });
    expect(seq).toBe(1);
  });

  it("memoizes clients per (baseUrl, apiKey), rotates on key change, and exercises default fetch/sleep wiring", async () => {
    const a1 = lseDataClientFor({
      apiKey: "key-a",
      baseUrl: "https://download.test",
    });
    const a2 = lseDataClientFor({
      apiKey: "key-a",
      baseUrl: "https://download.test",
    });
    const b1 = lseDataClientFor({
      apiKey: "key-b",
      baseUrl: "https://download.test",
    });
    expect(a1).toBe(a2);
    expect(b1).not.toBe(a1);

    // Fill past 8 entries to exercise map reset branch
    for (let i = 0; i < 9; i += 1) {
      lseDataClientFor({
        apiKey: `key-${i}`,
        baseUrl: "https://download.test",
      });
    }

    // Exercise default globalThis.fetch + defaultSleep path safely with stubbed global fetch
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        makeResponse(200, JSON.stringify({ ok: true }))
      );
    try {
      const def = createLseDataClient(
        { apiKey: "default-wiring", baseUrl: "https://download.test" },
        { minIntervalMs: 15 }
      );
      expect((await def.getJson("/v3/health", undefined, 0)).ok).toBe(true);
      expect((await def.getJson("/v3/usage", undefined, 0)).ok).toBe(true);
      expect((await def.getCsv("/v3/export", { symbol: "AAPL" })).ok).toBe(
        true
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects non-200 and JSON content-type responses in CSV mode without caching", async () => {
    let calls = 0;
    const responses = [
      makeResponse(202, JSON.stringify({ status: "queued" }), {
        "content-type": "application/json",
      }),
      makeResponse(200, JSON.stringify({ error: "unexpected" }), {
        "content-type": "application/json; charset=utf-8",
      }),
      makeResponse(200, JSON.stringify({ detail: "problem" }), {
        "content-type": "application/problem+json",
      }),
      makeResponse(200, "time,close\n2026-10-01 04:00:00,100\n", {
        "content-type": "text/csv; charset=utf-8",
      }),
    ];
    const client = createLseDataClient(
      { apiKey: "csv-guard-key", baseUrl: "https://download.test" },
      {
        fetch: async () => {
          calls += 1;
          return responses[calls - 1] ?? makeResponse(200, "");
        },
        minIntervalMs: 0,
        now: () => 1_700_000_000_000,
      }
    );

    const r202 = await client.getCsv("/v3/export", { symbol: "AAPL" }, 60_000);
    expect(r202).toMatchObject({
      code: "invalid-csv",
      kind: "invalid_response",
      ok: false,
      status: 202,
    });

    const rJson = await client.getCsv("/v3/export", { symbol: "AAPL" }, 60_000);
    expect(rJson).toMatchObject({
      code: "invalid-csv",
      kind: "invalid_response",
      ok: false,
      status: 200,
    });

    const rProblem = await client.getCsv(
      "/v3/export",
      { symbol: "AAPL" },
      60_000
    );
    expect(rProblem).toMatchObject({
      code: "invalid-csv",
      kind: "invalid_response",
      ok: false,
      status: 200,
    });

    // None of the invalid responses were cached, so the 4th call reaches upstream and caches clean CSV.
    const rOk = await client.getCsv("/v3/export", { symbol: "AAPL" }, 60_000);
    expect(rOk).toEqual({
      cached: false,
      data: "time,close\n2026-10-01 04:00:00,100\n",
      ok: true,
    });
    expect(calls).toBe(4);

    // A 200 CSV response with no content-type header is accepted.
    const headerlessClient = createLseDataClient(
      { apiKey: "csv-headerless-key", baseUrl: "https://download.test" },
      {
        fetch: async () => {
          const res = new Response("a,b\n1,2\n", { status: 200 });
          res.headers.delete("content-type");
          return res;
        },
        minIntervalMs: 0,
      }
    );
    expect(
      await headerlessClient.getCsv("/v3/export", { symbol: "MSFT" }, 0)
    ).toEqual({
      cached: false,
      data: "a,b\n1,2\n",
      ok: true,
    });
  });
});
