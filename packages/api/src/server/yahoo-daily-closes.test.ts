import { describe, expect, it, vi } from "vitest";

import type { DeployStatusFetch } from "./deploy-status.ts";
import { fetchDailyBars } from "./yahoo-daily-closes.ts";

// Unix seconds of a New York wall-clock time in November (EST, UTC-5).
const ny = (date: string, hour: number, minute = 0): number =>
  Date.parse(
    `${date}T${String(hour + 5).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`
  ) / 1000;

type Chart = Readonly<{
  dates: readonly string[];
  closes: readonly (number | null)[];
  adjusted?: readonly (number | null)[] | null;
  quotedAt?: number | null;
  price?: number | null;
  shortName?: string | null;
  longName?: string | null;
}>;

const chartOf = (chart: Chart): unknown => ({
  chart: {
    result: [
      {
        indicators: {
          ...(chart.adjusted === null
            ? {}
            : {
                adjclose: [
                  { adjclose: chart.adjusted ?? chart.closes.map((c) => c) },
                ],
              }),
          quote: [{ close: chart.closes, volume: chart.closes.map(() => 1) }],
        },
        meta: {
          longName: chart.longName ?? null,
          regularMarketPrice: chart.price ?? null,
          regularMarketTime: chart.quotedAt ?? null,
          shortName: chart.shortName ?? null,
        },
        timestamp: chart.dates.map((date) => ny(date, 9, 30)),
      },
    ],
  },
});

type Answer = Readonly<{
  status?: number;
  body?: unknown;
  text?: string;
  contentType?: string;
}>;

const fetchOf = (
  answer: Answer | Error,
  seen: { url?: string; agent?: string | null } = {}
): DeployStatusFetch =>
  (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.agent = new Headers(init?.headers).get("user-agent");
    if (answer instanceof Error) throw answer;
    return new Response(answer.text ?? JSON.stringify(answer.body ?? {}), {
      headers: { "content-type": answer.contentType ?? "application/json" },
      status: answer.status ?? 200,
    });
  }) as DeployStatusFetch;

const ok = (chart: Chart): Answer => ({ body: chartOf(chart) });

describe("fetchDailyBars", () => {
  it("reads adjusted closes, oldest first, with the symbol separator replaced", async () => {
    const seen: { url?: string; agent?: string | null } = {};
    const result = await fetchDailyBars("BRK.B", "6mo", {
      fetch: fetchOf(
        ok({
          adjusted: [10, null, 12],
          closes: [11, 11.5, 13],
          dates: ["2026-11-24", "2026-11-25", "2026-11-26"],
          quotedAt: ny("2026-11-27", 8),
          shortName: "  Berkshire  ",
        }),
        seen
      ),
    });
    expect(seen.url).toContain("/chart/BRK-B?range=6mo&interval=1d");
    expect(seen.agent).toContain("vertex-research/sector-rotation");
    expect(result).toEqual({
      bars: {
        basis: "adjclose",
        closes: [
          { close: 10, date: "2026-11-24" },
          { close: 12, date: "2026-11-26" },
        ],
        name: "Berkshire",
      },
      ok: true,
    });
  });

  it("uses closes when the chart has no adjusted series and sends the caller's agent", async () => {
    const seen: { url?: string; agent?: string | null } = {};
    const result = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(
        ok({
          adjusted: null,
          closes: [5, 6],
          dates: ["2026-11-24", "2026-11-25"],
          longName: "x".repeat(90),
        }),
        seen
      ),
      userAgent: "agent/test",
    });
    expect(seen.agent).toBe("agent/test");
    expect(result).toMatchObject({
      bars: { basis: "close", name: "x".repeat(80) },
      ok: true,
    });
  });

  it("returns a null name when the chart has none", async () => {
    const result = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(
        ok({ closes: [5], dates: ["2026-11-24"], shortName: " " })
      ),
    });
    expect(result).toMatchObject({ bars: { name: null }, ok: true });
  });

  it("drops the newest bar before the NYSE close and keeps it after", async () => {
    const dates = ["2026-11-24", "2026-11-25"];
    const before = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(
        ok({ closes: [5, 6], dates, quotedAt: ny("2026-11-25", 15, 59) })
      ),
    });
    expect(before).toMatchObject({
      bars: { closes: [{ date: "2026-11-24" }] },
    });
    const after = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(
        ok({ closes: [5, 6], dates, quotedAt: ny("2026-11-25", 16, 0) })
      ),
    });
    expect(after).toMatchObject({
      bars: { closes: [{ date: "2026-11-24" }, { date: "2026-11-25" }] },
    });
  });

  it("keeps the final bar of an early-close day (13:00) after 13:00", async () => {
    // 2026-11-27 is the day after Thanksgiving: the NYSE closes at 13:00.
    const dates = ["2026-11-25", "2026-11-27"];
    const atClose = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(
        ok({ closes: [5, 6], dates, quotedAt: ny("2026-11-27", 13, 5) })
      ),
    });
    expect(atClose).toMatchObject({
      bars: { closes: [{ date: "2026-11-25" }, { date: "2026-11-27" }] },
    });
    const beforeClose = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(
        ok({ closes: [5, 6], dates, quotedAt: ny("2026-11-27", 12, 55) })
      ),
    });
    expect(beforeClose).toMatchObject({
      bars: { closes: [{ date: "2026-11-25" }] },
    });
  });

  it("fills an empty final close from the quote unless the caller turns it off", async () => {
    const chart = ok({
      adjusted: [5, null],
      closes: [5, null],
      dates: ["2026-11-24", "2026-11-25"],
      price: 7,
      quotedAt: ny("2026-11-25", 16, 30),
    });
    const filled = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(chart),
    });
    expect(filled).toMatchObject({
      bars: { closes: [{ close: 5 }, { close: 7, date: "2026-11-25" }] },
    });
    const plain = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(chart),
      fillFromQuote: false,
    });
    expect(plain).toMatchObject({ bars: { closes: [{ close: 5 }] } });
    const noPrice = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(
        ok({
          closes: [5, null],
          dates: ["2026-11-24", "2026-11-25"],
          price: 0,
          quotedAt: ny("2026-11-25", 16, 30),
        })
      ),
    });
    expect(noPrice).toMatchObject({ bars: { closes: [{ close: 5 }] } });
  });

  it.each([
    [{ status: 429 }, "throttle", false],
    [{ status: 403 }, "throttle", false],
    [{ status: 302 }, "throttle", false],
    [{ contentType: "text/html", text: "<html>" }, "throttle", false],
    [{ text: "{not json" }, "throttle", false],
    [{ status: 503 }, "server-error", false],
    [{ status: 500 }, "server-error", false],
    [{ status: 404 }, "not-found", true],
    [{ status: 400 }, "bad-document", false],
    [{ body: { chart: { result: "x" } } }, "bad-document", false],
  ] as const)("maps %o to %s", async (answer, kind, unknown) => {
    const result = await fetchDailyBars("AAPL", "1y", {
      fetch: fetchOf(answer),
    });
    expect(result).toMatchObject({ kind, ok: false, unknown });
  });

  it("maps a failed connection to server-error and an empty chart to not-found", async () => {
    expect(
      await fetchDailyBars("AAPL", "1y", { fetch: fetchOf(new Error("down")) })
    ).toMatchObject({ kind: "server-error", ok: false });
    expect(
      await fetchDailyBars("AAPL", "1y", {
        fetch: fetchOf({ body: { chart: { result: null } } }),
      })
    ).toMatchObject({ kind: "not-found", ok: false, unknown: true });
  });

  it("maps a request that runs out of time to timeout", async () => {
    vi.useFakeTimers();
    try {
      // The package's lib target predates Promise.withResolvers.
      const hanging = ((_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted"))
          );
        })) as DeployStatusFetch;
      const pending = fetchDailyBars("AAPL", "1y", { fetch: hanging });
      await vi.advanceTimersByTimeAsync(10_001);
      expect(await pending).toMatchObject({ kind: "timeout", ok: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the global fetch when the caller passes none", async () => {
    vi.stubGlobal("fetch", fetchOf(ok({ closes: [5], dates: ["2026-11-24"] })));
    try {
      expect(await fetchDailyBars("AAPL", "1y")).toMatchObject({ ok: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
