import { describe, expect, it, vi } from "vitest";

import { JEV_MAX_CALLS_PER_HOUR } from "../../packages/api/src/contracts/jev-verdict.ts";
import { type JevRefreshIo, runJevRefreshTick } from "./refresh-active.ts";

const KEY = "vk_test_secret_key_0123456789";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const makeIo = (
  overrides: Partial<JevRefreshIo> & {
    fetch?: JevRefreshIo["fetch"];
  } = {}
) => {
  let out = "";
  let err = "";
  const io: JevRefreshIo = {
    argv: [],
    env: {
      VERTEX_AGENT_API_KEY: KEY,
      VERTEX_ORIGIN: "https://vertex.example",
    },
    fetch: vi.fn(async () => jsonResponse({ json: {} })),
    stderr: { write: (text) => (err += text) },
    stdout: { write: (text) => (out += text) },
    ...overrides,
  };
  return {
    err: () => err,
    io,
    out: () => out,
  };
};

describe("runJevRefreshTick", () => {
  it("refreshes active Go-Live draft symbols (proposed before approved, capped at hourly limit)", async () => {
    const calls: Array<{ init: RequestInit; url: string }> = [];
    const extraApproved = Array.from({ length: 15 }, (_, index) => ({
      kind: "entry",
      state: "approved",
      symbol: `SYM${String(index).padStart(2, "0")}`,
    }));
    const harness = makeIo({
      fetch: vi.fn(async (url, init) => {
        calls.push({ init, url });
        if (url.includes("/goLiveDrafts/queue")) {
          return jsonResponse({
            json: {
              drafts: [
                { kind: "exit", state: "proposed", symbol: "IGNORED_EXIT" },
                { kind: "entry", state: "rejected", symbol: "IGNORED_REJ" },
                { kind: "entry", state: "proposed", symbol: "uso" },
                { kind: "entry", state: "proposed", symbol: "SPY" },
                { kind: "entry", state: "approved", symbol: "SPY" },
                { kind: "entry", state: "approved", symbol: "QQQ" },
                ...extraApproved,
              ],
              tradingDay: "2026-12-15",
            },
          });
        }
        const body = JSON.parse(String(init.body)) as {
          json: { symbol: string };
        };
        const symbol = body.json.symbol;
        return jsonResponse({
          json: {
            lastFailure:
              symbol === "USO"
                ? { code: "JEV_HTTP", message: "upstream 500" }
                : null,
            refreshed: symbol !== "USO",
            state: symbol === "USO" ? "none" : "fresh",
            symbol,
            throttled: false,
          },
        });
      }),
    });

    const code = await runJevRefreshTick(harness.io);
    expect(code).toBe(0);
    expect(harness.err()).toBe("");
    // 1 queue GET + JEV_MAX_CALLS_PER_HOUR (12) refresh POSTs.
    expect(calls).toHaveLength(1 + JEV_MAX_CALLS_PER_HOUR);
    expect(calls[0]?.url).toBe(
      `https://vertex.example/api/orpc/goLiveDrafts/queue?data=${encodeURIComponent(JSON.stringify({ json: {} }))}`
    );
    const refreshedSymbols = calls.slice(1).map((call) => {
      const parsed = JSON.parse(String(call.init.body)) as {
        json: { symbol: string };
      };
      return parsed.json.symbol;
    });
    // Proposed symbols come first (sorted), then non-duplicate approved symbols (sorted), capped.
    expect(refreshedSymbols.slice(0, 3)).toEqual(["SPY", "USO", "QQQ"]);
    expect(refreshedSymbols).not.toContain("IGNORED_EXIT");
    expect(refreshedSymbols).not.toContain("IGNORED_REJ");
    expect(harness.out()).toContain("SPY fresh refreshed=true throttled=false");
    expect(harness.out()).toContain(
      "USO none refreshed=false throttled=false failure=JEV_HTTP"
    );
  });

  it("supports --dry-run and exits 0 when no active drafts exist", async () => {
    const empty = makeIo({
      fetch: vi.fn(async () =>
        jsonResponse({ json: { drafts: [], tradingDay: "2026-12-15" } })
      ),
    });
    expect(await runJevRefreshTick(empty.io)).toBe(0);
    expect(empty.out()).toBe(
      "jev refresh 2026-12-15: no active Go-Live drafts\n"
    );

    const dryFetch = vi.fn(async () =>
      jsonResponse({
        json: {
          drafts: [
            { kind: "entry", state: "proposed", symbol: "SPY" },
            { kind: "entry", state: "proposed", symbol: "USO" },
          ],
          tradingDay: "2026-12-15",
        },
      })
    );
    const dry = makeIo({ argv: ["--dry-run"], fetch: dryFetch });
    expect(await runJevRefreshTick(dry.io)).toBe(0);
    expect(dryFetch).toHaveBeenCalledTimes(1);
    expect(dry.out()).toBe("jev refresh 2026-12-15 (dry-run): SPY, USO\n");
  });

  it("accepts loopback http origins with optional trailing slash and rejects invalid origins or args (exit 2)", async () => {
    const loopback = makeIo({
      env: {
        VERTEX_AGENT_API_KEY: KEY,
        VERTEX_ORIGIN: "http://127.0.0.1:3450/",
      },
      fetch: vi.fn(async () =>
        jsonResponse({ json: { drafts: [], tradingDay: "2026-12-15" } })
      ),
    });
    expect(await runJevRefreshTick(loopback.io)).toBe(0);

    const badCases: Partial<JevRefreshIo>[] = [
      { argv: ["--unknown"] },
      { env: {} },
      { env: { VERTEX_AGENT_API_KEY: KEY, VERTEX_ORIGIN: "not a url" } },
      { env: { VERTEX_AGENT_API_KEY: KEY, VERTEX_ORIGIN: "ftp://example" } },
      {
        env: {
          VERTEX_AGENT_API_KEY: KEY,
          VERTEX_ORIGIN: "https://user:pass@vertex.example",
        },
      },
      {
        env: {
          VERTEX_AGENT_API_KEY: KEY,
          VERTEX_ORIGIN: "https://vertex.example/path",
        },
      },
      {
        env: {
          VERTEX_AGENT_API_KEY: KEY,
          VERTEX_ORIGIN: "https://VERTEX.EXAMPLE",
        },
      },
      {
        env: {
          VERTEX_AGENT_API_KEY: KEY,
          VERTEX_ORIGIN: "http://vertex.example",
        },
      },
    ];
    for (const bad of badCases) {
      const h = makeIo(bad);
      expect(await runJevRefreshTick(h.io)).toBe(2);
      expect(h.err()).toContain("vertex-jev-refresh:");
    }
  });

  it("exits 0 on transient HTTP 502/503/504 or network errors and redacts the API key", async () => {
    const netFail = makeIo({
      fetch: vi.fn(async () => {
        throw new Error(`network fail with ${KEY}`);
      }),
    });
    expect(await runJevRefreshTick(netFail.io)).toBe(0);
    expect(netFail.err()).toContain("transient failure");
    expect(netFail.err()).toContain("[key hidden]");
    expect(netFail.err()).not.toContain(KEY);

    const nonErrorThrow = makeIo({
      fetch: vi.fn(async () => {
        throw "plain string timeout";
      }),
    });
    expect(await runJevRefreshTick(nonErrorThrow.io)).toBe(0);
    expect(nonErrorThrow.err()).toContain("plain string timeout");

    const badGateway = makeIo({
      fetch: vi.fn(async () => new Response(`bad gw ${KEY}`, { status: 503 })),
    });
    expect(await runJevRefreshTick(badGateway.io)).toBe(0);
    expect(badGateway.err()).toContain("HTTP 503");
    expect(badGateway.err()).not.toContain(KEY);
  });

  it("exits 1 on auth errors, non-JSON, bad schemas, and handles surrogate keys safely", async () => {
    const forbidden = makeIo({
      fetch: vi.fn(async () => new Response(`denied ${KEY}`, { status: 403 })),
    });
    expect(await runJevRefreshTick(forbidden.io)).toBe(1);
    expect(forbidden.err()).toContain("HTTP 403");
    expect(forbidden.err()).not.toContain(KEY);

    const nonJson = makeIo({
      fetch: vi.fn(async () => new Response("<html>oops</html>")),
    });
    expect(await runJevRefreshTick(nonJson.io)).toBe(1);
    expect(nonJson.err()).toContain("returned non-JSON");

    const badQueue = makeIo({
      fetch: vi.fn(async () => jsonResponse({ json: { wrong: true } })),
    });
    expect(await runJevRefreshTick(badQueue.io)).toBe(1);
    expect(badQueue.err()).toContain(
      "goLiveDrafts.queue returned an unexpected shape"
    );

    const badRefresh = makeIo({
      fetch: vi.fn(async (url) =>
        url.includes("/goLiveDrafts/queue")
          ? jsonResponse({
              json: {
                drafts: [{ kind: "entry", state: "proposed", symbol: "SPY" }],
                tradingDay: "2026-12-15",
              },
            })
          : jsonResponse({ json: { broken: true } })
      ),
    });
    expect(await runJevRefreshTick(badRefresh.io)).toBe(1);
    expect(badRefresh.err()).toContain(
      "jevVerdict.refresh(SPY) returned an unexpected shape"
    );

    // Lone surrogate in key exercises encodeURIComponent catch safely, and non-Error catch path.
    const loneSurrogateKey = "\uD800secret";
    const weird = makeIo({
      env: {
        VERTEX_AGENT_API_KEY: loneSurrogateKey,
        VERTEX_ORIGIN: "https://vertex.example",
      },
      fetch: vi.fn(async () => jsonResponse({ json: { bad: true } })),
      stdout: {
        write: () => {
          throw "stdout broken";
        },
      },
    });
    expect(await runJevRefreshTick(weird.io)).toBe(1);
    expect(weird.err()).not.toContain(loneSurrogateKey);

    const nonErrorMain = makeIo({
      fetch: vi.fn(async () =>
        jsonResponse({ json: { drafts: [], tradingDay: "2026-12-15" } })
      ),
      stdout: {
        write: () => {
          throw "non-error write failure";
        },
      },
    });
    expect(await runJevRefreshTick(nonErrorMain.io)).toBe(1);
    expect(nonErrorMain.err()).toContain("non-error write failure");
  });
});
