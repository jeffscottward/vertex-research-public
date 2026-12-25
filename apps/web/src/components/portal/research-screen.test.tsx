// @vitest-environment jsdom
import type {
  ApiClient,
  ResearchScreenRow,
  ResearchScreenRun,
  ResearchScreenStatusOutput,
} from "@darkfactory/api";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  client: null as ApiClient | null,
  origins: [] as string[],
}));

vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient: vi.fn((options: Readonly<{ baseUrl: string }>) => {
    runtime.origins.push(options.baseUrl);
    return runtime.client as ApiClient;
  }),
}));

import {
  createBrowserResearchScreenGateway,
  RESEARCH_SCREEN_RELOAD_MS,
  type ResearchScreenGateway,
  ResearchScreenWorkspace,
} from "./research-screen.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  runtime.client = null;
  runtime.origins.length = 0;
  vi.useRealTimers();
});

const mount = async (element: ReactElement) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(element));
  return { host, root };
};

// Synthetic fixtures: fictional symbols and values.
const AT = new Date("2026-11-13T14:30:00.000Z");

const run = (
  overrides: Partial<ResearchScreenRun> = {}
): ResearchScreenRun => ({
  barsFromIbkr: 10,
  barsFromYahoo: 1,
  claimedAt: AT,
  deadlineAt: AT,
  failed: 1,
  finishedAt: null,
  id: "run-1",
  message: null,
  notReached: 46,
  slotAt: AT,
  slotLabels: ["open"],
  status: "running",
  succeeded: 11,
  total: 58,
  ...overrides,
});

const row = (
  overrides: Partial<ResearchScreenRow> = {}
): ResearchScreenRow => ({
  action: "watch",
  barsSource: "ibkr",
  blockingWarnings: [],
  buyZone: { high: 103.5, low: 101 },
  changePercent: 1.2,
  collection: "fresh",
  errorCode: null,
  errorMessage: null,
  historyAt: AT,
  lastAttemptAt: AT,
  lastAttemptRunId: "run-1",
  lastGoodAt: AT,
  lastGoodRunId: "run-1",
  momentumPercent: 4,
  price: 102.5,
  providerSymbol: "AAA",
  quoteAgeMs: 11_520_000,
  quoteAt: AT,
  quoteSource: "yahoo",
  reasons: ["Price is inside the buy zone"],
  reportId: "AAA",
  rewardRisk: 2.5,
  score: 71,
  stop: 98,
  storedAction: "watch",
  storedScore: 70,
  support: 100,
  symbol: "AAA",
  target: 112,
  warnings: [],
  ...overrides,
});

const snapshot: NonNullable<
  NonNullable<ResearchScreenStatusOutput["swinglytics"]>["snapshot"]
> = {
  breadth: {
    above20DayPercent: 60,
    above50DayPercent: 55,
    above200DayPercent: 50,
    regime: "healthy",
    score: 64,
  },
  regime: { label: "Uptrend", riskLevel: "low", trendStrength: "strong" },
  scanner: { bearish: 12, bullish: 40, total: 500, withSetups: 52 },
  setups: [
    {
      direction: "bullish",
      name: "Demo Maker",
      pattern: "flag",
      sector: "Tech",
      ticker: "CCC",
    },
  ],
  themes: [
    { bias: "bullish", changePercent: 1.5, name: "Chips" },
    { bias: null, changePercent: null, name: "Banks" },
  ],
  vix: { level: 15.5, percentile1Year: 20, regime: "calm", trend: "down" },
};

const WARNING = "Third-party context only. Not an order signal.";

const status = (
  overrides: Partial<ResearchScreenStatusOutput> = {}
): ResearchScreenStatusOutput => ({
  activeRun: null,
  evaluatedAt: AT,
  lastRun: null,
  limitations: ["Screen values are research only."],
  missedSlots: [],
  nextSlots: Array.from({ length: 12 }, (_, index) => ({
    at: new Date(AT.getTime() + index * 1_800_000),
    labels: index === 0 ? ["open"] : [],
  })),
  rows: [row()],
  scheduler: { lastTickAt: AT, lastTickDecision: "not-due", state: "ok" },
  swinglytics: {
    generatedAt: AT,
    lastAttemptAt: AT,
    lastAttemptStatus: "ok",
    lastError: null,
    retrievedAt: AT,
    snapshot,
    stale: false,
    warning: WARNING,
  },
  ...overrides,
});

const full = (): ResearchScreenStatusOutput =>
  status({
    lastRun: run({
      finishedAt: AT,
      id: "run-0",
      message: "One provider timed out",
      slotLabels: [],
      status: "partial",
    }),
    missedSlots: [{ at: AT, labels: ["open"] }],
    rows: [
      row({ action: "review-entry", storedAction: "wait" }),
      row({
        action: "unavailable",
        blockingWarnings: [{ code: "old", text: "Quote is too old" }],
        collection: "failed",
        errorCode: "provider-timeout",
        reportId: "BBB",
        score: 0,
        storedAction: "review-entry",
        storedScore: 71,
        symbol: "BBB",
        warnings: ["Earnings in 3 days"],
      }),
    ],
    swinglytics: {
      generatedAt: AT,
      lastAttemptAt: AT,
      lastAttemptStatus: "error",
      lastError: "HTTP 503",
      retrievedAt: AT,
      snapshot,
      stale: true,
      warning: WARNING,
    },
  });

const gatewayOf = (
  read: ResearchScreenGateway["status"]
): ResearchScreenGateway => ({ status: read });

// The TypeScript lib of this app has no Promise.withResolvers.
const deferred = () => {
  let resolve: (value: ResearchScreenStatusOutput) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<ResearchScreenStatusOutput>(
    (onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    }
  );
  return { promise, reject, resolve };
};

const chip = (host: HTMLElement) =>
  host
    .querySelector('[data-slot="page-status"]')
    ?.textContent?.replace("Status:", "");
const stateOf = (host: HTMLElement) =>
  host
    .querySelector("[data-research-screen-state]")
    ?.getAttribute("data-research-screen-state");

const asOf = (host: HTMLElement) =>
  host.querySelector("[data-research-screen-as-of]")?.textContent ?? undefined;
const note = (host: HTMLElement) =>
  host.querySelector("[data-research-screen-reload-note]")?.textContent ??
  undefined;
const reloadButton = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Reload"
  );

const VAGUE =
  /\b(unknown|n\/a|unavailable|not available|not known|not set|unspecified|undetermined|tbd)\b/i;

describe("research screen workspace", () => {
  it("shows the loading state, then the full page", async () => {
    const pending = deferred();
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(() => pending.promise)} />
    );
    expect(stateOf(host)).toBe("loading");
    expect(asOf(host)).toBeUndefined();
    expect(reloadButton(host)).toBeUndefined();
    expect(host.querySelector("h1")?.textContent).toBe("Research screen");
    expect(chip(host)).toBe("Loading");
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(
      host.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href")
    ).toBe("/research");

    await act(async () => pending.resolve(full()));
    expect(stateOf(host)).toBe("ready");
    expect(chip(host)).toBe("Scheduler running");
    expect(asOf(host)).toBe("As of Nov 13, 09:30 ET (14:30 UTC)");
    expect(note(host)).toBeUndefined();
    const text = host.textContent ?? "";
    expect(text).toContain(
      "Last run: Run of Nov 13, 09:30 ET (14:30 UTC): 12 of 58 reports"
    );
    expect(text).toContain("Partial");
    expect(text).toContain("One provider timed out");
    expect(text).toContain("Missed in the last 24 hours");
    expect(host.querySelector("progress")).toBeNull();

    const table = host.querySelector("table");
    expect(table?.querySelector("caption")?.textContent).toContain(
      "Screen result per report"
    );
    expect(table?.querySelectorAll('th[scope="col"]')).toHaveLength(13);
    expect(
      [...(table?.querySelectorAll('th[scope="row"]') ?? [])].map(
        (cell) => cell.textContent
      )
    ).toEqual(["AAA", "BBB"]);
    expect(host.querySelector('[data-slot="table-scroll"]')).not.toBeNull();
    const first = host.querySelector('[data-research-screen-row="AAA"]');
    expect(first?.textContent).toContain("Review entry");
    expect(first?.textContent).toContain("Last action: Wait");
    expect(first?.textContent).toContain("3 h 12 min");
    expect(first?.textContent).toContain("IBKR bars, Yahoo quote");
    expect(first?.textContent).toContain("Reasons: Price is inside");
    const second = host.querySelector('[data-research-screen-row="BBB"]');
    expect(second?.textContent).toContain("No current data");
    expect(second?.textContent).toContain(
      "Latest collection failed; values are from Nov 13, 09:30 ET (14:30 UTC)"
    );
    expect(second?.textContent).toContain("Last action: Review entry");
    expect(second?.textContent).toContain("102.50");
    expect(second?.textContent).toContain("Error code: provider-timeout");
    expect(second?.textContent).toContain("Blocking: Quote is too old");
    expect(second?.textContent).toContain("Warnings: Earnings in 3 days");

    const panel = host.querySelector("[data-research-screen-context]");
    expect(panel?.querySelector("h2")?.textContent).toBe("Third-party context");
    expect(panel?.textContent).toContain(WARNING);
    expect(panel?.textContent).toContain("Stale");
    expect(panel?.textContent).toContain("Last retrieval error: HTTP 503");
    const group = (title: string) =>
      [
        ...(panel
          ?.querySelector(`[data-research-screen-group="${title}"]`)
          ?.querySelectorAll("dl > div") ?? []),
      ].map((item) => [
        item.querySelector("dt")?.textContent,
        item.querySelector("dd")?.textContent,
      ]);
    expect(group("Regime")).toEqual([
      ["Label", "Uptrend"],
      ["Trend strength", "strong"],
      ["Risk level", "low"],
    ]);
    expect(group("Breadth")).toEqual([
      ["Score", "64"],
      ["Regime", "healthy"],
      ["Above 20-day average", "60.0 %"],
      ["Above 50-day average", "55.0 %"],
      ["Above 200-day average", "50.0 %"],
    ]);
    expect(group("VIX")).toEqual([
      ["Level", "15.50"],
      ["1-year percentile", "20"],
      ["Regime", "calm"],
      ["Trend", "down"],
    ]);
    expect(group("Scanner")).toEqual([
      ["Scanned", "500"],
      ["With setups", "52"],
      ["Bullish", "40"],
      ["Bearish", "12"],
    ]);
    const cells = (slot: string) =>
      [
        ...(panel?.querySelectorAll(
          `[data-research-screen-${slot}] tbody tr`
        ) ?? []),
      ].map((line) => [...line.children].map((cell) => cell.textContent));
    expect(cells("themes")).toEqual([
      ["Chips", "+1.50 %", "bullish"],
      ["Banks", "none", "none"],
    ]);
    expect(cells("setups")).toEqual([
      ["CCC", "Bullish", "Demo Maker", "flag", "Tech"],
    ]);
    for (const slot of ["themes", "setups"]) {
      const inner = panel?.querySelector(`[data-research-screen-${slot}]`);
      expect(inner?.querySelector("caption")).not.toBeNull();
      expect(inner?.querySelector('[data-slot="table-scroll"]')).not.toBeNull();
      expect(inner?.querySelector('th[scope="row"]')).not.toBeNull();
    }
    expect(text).toContain("Screen values are research only.");
    expect(text).not.toMatch(VAGUE);

    // Exercise action pills, symbol search, and sorting on the compact tabular grid.
    const sortButtons = [
      ...host.querySelectorAll<HTMLButtonElement>("thead th button"),
    ];
    for (const button of sortButtons) {
      await act(async () => button.click());
      await act(async () => button.click());
    }
    const filterInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Filter screened symbols"]'
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set;
    await act(async () => {
      setter?.call(filterInput, "zzz");
      filterInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain(
      "No screened symbol matches the active filter."
    );
    await act(async () => {
      setter?.call(filterInput, "");
      filterInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const actionPill = host.querySelector<HTMLButtonElement>(
      '[aria-label="Filter screen rows by action"] [data-pill-value="Review entry"]'
    );
    await act(async () => actionPill?.click());
    expect(host.querySelector('[data-research-screen-row="BBB"]')).toBeNull();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          '[aria-label="Filter screen rows by action"] [data-pill-value="all"]'
        )
        ?.click()
    );
  });

  it("renders dash when a screened row has no notes or warnings and sorts missing numbers last", async () => {
    const cleanRow = row({
      blockingWarnings: [],
      errorCode: null,
      reasons: [],
      warnings: [],
    });
    const missingPriceRowA = row({
      action: "wait",
      price: null,
      reportId: "MISSING_A",
      symbol: "YYY",
    });
    const missingPriceRowB = row({
      action: "wait",
      price: null,
      reportId: "MISSING_B",
      symbol: "ZZZ",
    });
    vi.useFakeTimers();
    try {
      let phase = 0;
      const { host } = await mount(
        <ResearchScreenWorkspace
          gateway={gatewayOf(async () =>
            phase === 0
              ? status({ rows: [missingPriceRowA, cleanRow, missingPriceRowB] })
              : status({ rows: [cleanRow] })
          )}
        />
      );
      expect(
        host.querySelector('[data-research-screen-row="AAA"] details')
      ).toBeNull();
      const priceSort = [
        ...host.querySelectorAll<HTMLButtonElement>("thead th button"),
      ].find((button) => button.textContent?.includes("Price"));
      // Desc then asc: missing prices stay last in both directions and tie cleanly.
      await act(async () => priceSort?.click());
      expect(
        [...host.querySelectorAll("tr[data-research-screen-row]")].map((tr) =>
          tr.getAttribute("data-research-screen-row")
        )
      ).toEqual(["AAA", "MISSING_A", "MISSING_B"]);
      await act(async () => priceSort?.click());
      expect(
        [...host.querySelectorAll("tr[data-research-screen-row]")].map((tr) =>
          tr.getAttribute("data-research-screen-row")
        )
      ).toEqual(["AAA", "MISSING_A", "MISSING_B"]);

      // Selecting an action pill that vanishes after a quiet background refresh falls back cleanly to "all".
      const waitPill = host.querySelector<HTMLButtonElement>(
        '[aria-label="Filter screen rows by action"] [data-pill-value="Wait"]'
      );
      await act(async () => waitPill?.click());
      expect(host.querySelector('[data-research-screen-row="AAA"]')).toBeNull();
      phase = 1;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * RESEARCH_SCREEN_RELOAD_MS);
      });
      expect(
        host.querySelector('[data-research-screen-row="AAA"]')
      ).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the empty parts of an idle screen without a snapshot", async () => {
    const { host } = await mount(
      <ResearchScreenWorkspace
        gateway={gatewayOf(async () =>
          status({
            nextSlots: [],
            rows: [],
            scheduler: {
              lastTickAt: null,
              lastTickDecision: null,
              state: "never",
            },
            swinglytics: {
              generatedAt: null,
              lastAttemptAt: null,
              lastAttemptStatus: null,
              lastError: null,
              retrievedAt: null,
              snapshot: null,
              stale: false,
              warning: WARNING,
            },
          })
        )}
      />
    );
    const text = host.textContent ?? "";
    expect(chip(host)).toBe("No tick yet");
    expect(text).toContain("No run is stored yet.");
    expect(text).toContain("No slot is planned.");
    expect(text).toContain("No slot was missed.");
    expect(text).toContain("No row is stored yet.");
    expect(text).toContain("No snapshot is stored yet.");
    expect(host.querySelector("table")).toBeNull();
    expect(text).not.toMatch(VAGUE);
  });

  it("names empty themes and setups and leaves the panel out without context", async () => {
    const { host } = await mount(
      <ResearchScreenWorkspace
        gateway={gatewayOf(async () =>
          status({
            swinglytics: {
              generatedAt: AT,
              lastAttemptAt: AT,
              lastAttemptStatus: "ok",
              lastError: null,
              retrievedAt: AT,
              snapshot: { ...snapshot, setups: [], themes: [] },
              stale: false,
              warning: WARNING,
            },
          })
        )}
      />
    );
    const panel = host.querySelector("[data-research-screen-context]");
    expect(panel?.textContent).toContain("No theme is in the snapshot.");
    expect(panel?.textContent).toContain("No setup is in the snapshot.");
    expect(panel?.querySelector("table")).toBeNull();
    const none = await mount(
      <ResearchScreenWorkspace
        gateway={gatewayOf(async () => status({ swinglytics: null }))}
      />
    );
    expect(
      none.host.querySelector("[data-research-screen-context]")
    ).toBeNull();
  });

  it("shows the stored row of each scanned name, without a save control", async () => {
    let answer: (value: ResearchScreenStatusOutput) => void = () => undefined;
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status())
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        })
      );
    const { host } = await mount(
      <ResearchScreenWorkspace
        gateway={{ status: read }}
        scannerGateway={{
          scan: async (preset) => ({
            asOf: "2026-11-13T14:30:00.000Z",
            error: null,
            filters: { minPrice: 10, minVolume: 500_000, rows: 50 },
            items: ["AAA", "ZZZ"].map((symbol, index) => ({
              exchange: null,
              industry: null,
              rank: index + 1,
              sector: null,
              symbol,
            })),
            preset,
            receivedAt: "2026-11-13T14:30:01.000Z",
            scanCode: "TOP_PERC_GAIN",
          }),
          sectors: async () => ({ asOf: null, items: [] }),
        }}
      />
    );
    const panel = host.querySelector('[aria-label="IBKR scanner"]');
    expect(panel?.textContent).not.toContain("Save as pick list");
    const run = [...(panel?.querySelectorAll("button") ?? [])].find((entry) =>
      entry.textContent?.includes("Run scan")
    );
    await act(async () => run?.click());
    const cells = () =>
      [...(panel?.querySelectorAll("tbody tr") ?? [])].map(
        (entry) => entry.children[2]?.textContent
      );
    expect(cells()).toEqual(["Status:WatchScore 71.0", "No report"]);

    // A manual reload keeps the scan; the report column returns with the rows.
    const reload = [...host.querySelectorAll("button")].find((entry) =>
      entry.textContent?.includes("Reload")
    );
    await act(async () => reload?.click());
    expect(stateOf(host)).toBe("loading");
    expect(panel?.textContent).toContain("AAA");
    expect(panel?.textContent).not.toContain("No report");
    await act(async () => answer(status({ rows: [row({ score: 80 })] })));
    expect(cells()).toEqual(["Status:WatchScore 80.0", "No report"]);
  });

  it("shows the operator-only state", async () => {
    const { host } = await mount(
      <ResearchScreenWorkspace
        gateway={gatewayOf(async () => {
          throw { code: "FORBIDDEN", message: "Forbidden", status: 403 };
        })}
      />
    );
    expect(stateOf(host)).toBe("forbidden");
    expect(chip(host)).toBe("Operator only");
    expect(host.textContent).toContain("limited to operators");
  });

  it("shows an error and loads again on retry", async () => {
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(status());
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    expect(stateOf(host)).toBe("error");
    expect(chip(host)).toBe("Load failed");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "The research screen did not load."
    );
    await act(async () => host.querySelector("button")?.click());
    expect(stateOf(host)).toBe("ready");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("loads again from the Reload button and keeps the error state of a manual load", async () => {
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status())
      .mockResolvedValueOnce(
        status({ evaluatedAt: new Date("2026-11-13T15:00:00.000Z") })
      )
      .mockRejectedValue(new Error("down"));
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    expect(asOf(host)).toBe("As of Nov 13, 09:30 ET (14:30 UTC)");
    expect(reloadButton(host)?.className).toContain("min-h-11");

    await act(async () => reloadButton(host)?.click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(stateOf(host)).toBe("ready");
    expect(asOf(host)).toBe("As of Nov 13, 10:00 ET (15:00 UTC)");

    await act(async () => reloadButton(host)?.click());
    expect(read).toHaveBeenCalledTimes(3);
    expect(stateOf(host)).toBe("error");
    expect(chip(host)).toBe("Load failed");
    expect(asOf(host)).toBeUndefined();
    expect(note(host)).toBeUndefined();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "The research screen did not load."
    );
  });

  it("shows the loading state while a manual reload is pending", async () => {
    const pending = deferred();
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status())
      .mockReturnValueOnce(pending.promise);
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    await act(async () => reloadButton(host)?.click());
    expect(stateOf(host)).toBe("loading");
    expect(chip(host)).toBe("Loading");
    await act(async () => pending.resolve(status()));
    expect(stateOf(host)).toBe("ready");
  });

  it("reloads an idle screen every 5 minutes", async () => {
    vi.useFakeTimers();
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status())
      .mockResolvedValueOnce(
        status({ evaluatedAt: new Date("2026-11-13T14:35:00.000Z") })
      )
      .mockResolvedValue(status({ activeRun: run() }));
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 5 - 1)
    );
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(2);
    // A quiet reload: the page never went back to the loading state.
    expect(stateOf(host)).toBe("ready");
    expect(asOf(host)).toBe("As of Nov 13, 09:35 ET (14:35 UTC)");

    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 5)
    );
    expect(read).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain("Active run");
    // A run is active now, so the next reload comes after one minute.
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS)
    );
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("keeps the shown data and adds a note when a timer reload fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-13T15:00:00.000Z"));
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status())
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(
        status({ evaluatedAt: new Date("2026-11-13T15:10:00.000Z") })
      )
      .mockRejectedValueOnce(new Error("down again"))
      .mockRejectedValue({
        code: "FORBIDDEN",
        message: "Forbidden",
        status: 403,
      });
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    expect(note(host)).toBeUndefined();

    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 5)
    );
    expect(read).toHaveBeenCalledTimes(2);
    expect(stateOf(host)).toBe("ready");
    expect(chip(host)).toBe("Scheduler running");
    expect(
      host.querySelector('[data-research-screen-row="AAA"]')
    ).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(note(host)).toBe(
      "Reload failed at Nov 13, 10:05 ET (15:05 UTC); showing data as of Nov 13, 09:30 ET (14:30 UTC)"
    );
    expect(note(host)).not.toMatch(VAGUE);

    // The timer goes on after a failure, and a good answer removes the note.
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 5)
    );
    expect(read).toHaveBeenCalledTimes(3);
    expect(note(host)).toBeUndefined();
    expect(asOf(host)).toBe("As of Nov 13, 10:10 ET (15:10 UTC)");

    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 5)
    );
    expect(note(host)).toBe(
      "Reload failed at Nov 13, 10:15 ET (15:15 UTC); showing data as of Nov 13, 10:10 ET (15:10 UTC)"
    );

    // An operator-only answer to a timer reload still ends the page, and the timer with it.
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 5)
    );
    expect(read).toHaveBeenCalledTimes(5);
    expect(stateOf(host)).toBe("forbidden");
    expect(chip(host)).toBe("Operator only");
    expect(note(host)).toBeUndefined();
    expect(asOf(host)).toBeUndefined();
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 10)
    );
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("removes the note of a failed timer reload on a manual reload", async () => {
    vi.useFakeTimers();
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status())
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(status());
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 5)
    );
    expect(note(host)).toContain("Reload failed at");
    await act(async () => reloadButton(host)?.click());
    expect(read).toHaveBeenCalledTimes(3);
    expect(stateOf(host)).toBe("ready");
    expect(note(host)).toBeUndefined();
  });

  it("reloads every minute while a run is active and slower when idle", async () => {
    vi.useFakeTimers();
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status({ activeRun: run() }))
      .mockResolvedValueOnce(
        status({ activeRun: run({ failed: 2, succeeded: 27 }) })
      )
      .mockResolvedValue(status({ lastRun: run({ status: "completed" }) }));
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    expect(host.textContent).toContain("Active run: Run of");
    expect(host.textContent).toContain("12 of 58 reports");
    expect(host.querySelector("progress")?.getAttribute("value")).toBe("21");
    expect(read).toHaveBeenCalledTimes(1);

    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS)
    );
    expect(read).toHaveBeenCalledTimes(2);
    // A quiet reload: the page never went back to the loading state.
    expect(stateOf(host)).toBe("ready");
    expect(host.textContent).toContain("29 of 58 reports");

    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS)
    );
    expect(read).toHaveBeenCalledTimes(3);
    expect(host.textContent).not.toContain("Active run");
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 3)
    );
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("does not reload an idle screen each minute and clears the timers on unmount", async () => {
    vi.useFakeTimers();
    const idle = vi.fn(async () => status());
    await mount(<ResearchScreenWorkspace gateway={gatewayOf(idle)} />);
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 2)
    );
    expect(idle).toHaveBeenCalledTimes(1);

    const active = vi.fn(async () => status({ activeRun: run() }));
    const { root } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(active)} />
    );
    await act(async () => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    await vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 2);
    expect(active).toHaveBeenCalledTimes(1);

    const idleRoot = roots[0];
    await act(async () => idleRoot?.unmount());
    roots.splice(0, 1);
    await vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 10);
    expect(idle).toHaveBeenCalledTimes(1);
  });

  it("ignores a slow older response after a newer one", async () => {
    vi.useFakeTimers();
    const slow = deferred();
    const slowFailure = deferred();
    const read = vi
      .fn<ResearchScreenGateway["status"]>()
      .mockResolvedValueOnce(status({ activeRun: run() }))
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(slowFailure.promise)
      .mockResolvedValue(
        status({ activeRun: run({ failed: 0, succeeded: 40 }) })
      );
    const { host } = await mount(
      <ResearchScreenWorkspace gateway={gatewayOf(read)} />
    );
    await act(async () =>
      vi.advanceTimersByTimeAsync(RESEARCH_SCREEN_RELOAD_MS * 3)
    );
    expect(read).toHaveBeenCalledTimes(4);
    expect(host.textContent).toContain("40 of 58 reports");
    await act(async () => {
      slow.resolve(status({ activeRun: run({ failed: 0, succeeded: 5 }) }));
      slowFailure.reject(new Error("late failure"));
      await Promise.resolve();
    });
    expect(stateOf(host)).toBe("ready");
    expect(host.textContent).toContain("40 of 58 reports");
    expect(note(host)).toBeUndefined();
  });
});

describe("research screen gateway and entry point", () => {
  it("creates the browser client lazily, once, on the page origin", async () => {
    const read = vi.fn(async () => status());
    runtime.client = {
      researchScreen: { status: read },
    } as unknown as ApiClient;
    const gateway = createBrowserResearchScreenGateway();
    expect(runtime.origins).toEqual([]);
    await gateway.status();
    await gateway.status();
    expect(read).toHaveBeenCalledWith({});
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(Object.isFrozen(gateway)).toBe(true);
    const { host } = await mount(<ResearchScreenWorkspace />);
    expect(stateOf(host)).toBe("ready");
    expect(read).toHaveBeenCalledTimes(3);
  });
});
