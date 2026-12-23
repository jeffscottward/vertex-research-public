// @vitest-environment jsdom
import type {
  ApiClient,
  Gapper,
  GapFillRow,
  InstantBacktestSeriesListOutput,
  IntradayPlannerGappersOutput,
  IntradayPlannerPlanOutput,
  OrbRow,
  PlannerToday,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const gateway = vi.hoisted(() => ({
  gappers: vi.fn(),
  plan: vi.fn(),
  series: vi.fn(),
}));
const createApiClient = vi.hoisted(() => vi.fn());
vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient,
}));

import { createIntradayPlannerGateway } from "./intraday-planner-client.ts";
import {
  countText,
  percentText,
  rateText,
  signedR,
} from "./intraday-planner-format.ts";
import { QuantLabWorkspace } from "./quant-lab-workspace.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.resetAllMocks();
  createApiClient.mockReturnValue({
    instantBacktest: { series: gateway.series },
    intradayPlanner: { gappers: gateway.gappers, plan: gateway.plan },
  } as unknown as ApiClient);
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/quant-lab");
});

const macro = {
  macro: () => Promise.resolve({ from: "2025-11-13", series: [] }),
};
/** Opens the Quant lab on one view, the way a link with a hash does. */
const open = async (view: "gap-orb-planner" | "gapper-triage") => {
  window.history.replaceState(null, "", `/quant-lab#${view}`);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<QuantLabWorkspace gateway={macro} />));
  return container;
};
const textOf = (container: HTMLElement) =>
  (container.textContent ?? "").replace(/\s+/gu, " ");

/** Picks an option of a labelled dark select. */
const choose = async (container: HTMLElement, label: string, text: string) => {
  const labelled = [...container.querySelectorAll("label")].find(
    (element) => element.textContent === label
  );
  const trigger = document.getElementById(labelled?.htmlFor ?? "");
  await act(async () => trigger?.click());
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((element) => element.textContent?.trim() === text);
  if (option === undefined) throw new Error(`no option ${text}`);
  await act(async () => option.click());
};
const optionsOf = async (container: HTMLElement, label: string) => {
  const labelled = [...container.querySelectorAll("label")].find(
    (element) => element.textContent === label
  );
  const trigger = document.getElementById(labelled?.htmlFor ?? "");
  await act(async () => trigger?.click());
  const found = [...document.querySelectorAll('[role="option"]')].map(
    (element) => element.textContent?.trim()
  );
  await act(async () => trigger?.click());
  return found;
};

const seriesOf = (
  ...entries: readonly (readonly [symbol: string, timeframe: "1d" | "1m"])[]
) =>
  ({
    series: entries.map(([symbol, timeframe]) => ({ symbol, timeframe })),
  }) as unknown as InstantBacktestSeriesListOutput;

const rate = { high: 0.66, low: 0.5, rate: 0.58 };
const gapRow = (overrides: Partial<GapFillRow>): GapFillRow => ({
  bucket: "1-2",
  continued: rate,
  count: 47,
  direction: "up",
  filledSameDay: rate,
  filledWithin5: rate,
  medianExtensionPct: 0.68,
  ...overrides,
});
const orbRow = (overrides: Partial<OrbRow>): OrbRow => ({
  averageR: 0.11,
  count: 30,
  filter: "all",
  heldAtClose: rate,
  medianR: -0.2,
  side: "long",
  stopFirst: 10,
  targetFirst: rate,
  timeExit: 5,
  ...overrides,
});
const AT = new Date("2026-12-22T14:55:00Z");
const today: PlannerToday = {
  breakout: { at: AT, price: 726.84, side: "short" },
  bucket: "1-2",
  day: "2026-12-22",
  direction: "up",
  fill: { count: 47, rate },
  filled: false,
  gapPct: 1.25,
  lastAt: AT,
  lastPrice: 729.05,
  open: 728.9,
  openIndicated: false,
  openingRange: { high: 728.95, low: 727.03, rvol: 0.59 },
  phase: "regular",
  priorClose: 720,
  priorDay: "2026-12-21",
  sides: [
    {
      side: "long",
      stop: 727.03,
      structure: "call debit spread",
      target: 730.87,
      trigger: 728.95,
    },
    {
      side: "short",
      stop: 728.95,
      structure: "put debit spread",
      target: 725.11,
      trigger: 727.03,
    },
  ],
  source: "yahoo",
};
const plan = (
  overrides: Partial<IntradayPlannerPlanOutput> = {},
  todayOverrides: Partial<PlannerToday> = {}
): IntradayPlannerPlanOutput => ({
  asOf: AT,
  gapFill: {
    excluded: 1,
    flat: 223,
    from: "2021-12-23",
    rows: [
      gapRow({}),
      gapRow({ direction: "down" }),
      gapRow({
        bucket: "4+",
        continued: null,
        count: 0,
        direction: "down",
        filledSameDay: null,
        filledWithin5: null,
        medianExtensionPct: null,
      }),
    ],
    sessions: 1253,
    source: "Test bars",
    to: "2026-12-21",
  },
  intraday: {
    from: "2026-09-29",
    noBreakout: 3,
    rows: [
      orbRow({}),
      orbRow({
        averageR: null,
        count: 0,
        filter: "high-rvol",
        heldAtClose: null,
        medianR: null,
        side: "short",
        targetFirst: null,
      }),
    ],
    sessions: 57,
    skipped: 2,
    sources: [
      { sessions: 40, source: "stored" },
      { sessions: 17, source: "yahoo" },
    ],
    status: "ready",
    to: "2026-12-21",
  },
  symbol: "SPY",
  today: { plan: { ...today, ...todayOverrides }, status: "ready" },
  ...overrides,
});

describe("planner text", () => {
  it("formats rates, signed numbers and small samples", () => {
    expect(rateText(rate)).toBe("58% (50 to 66)");
    expect(rateText(null)).toBe("No cases");
    expect([percentText(1.234), percentText(-2)]).toEqual(["+1.23%", "-2.00%"]);
    expect([signedR(0.5), signedR(-1), signedR(null)]).toEqual([
      "+0.50R",
      "-1.00R",
      "No cases",
    ]);
    expect([countText(0), countText(19), countText(20)]).toEqual([
      "0",
      "19 (small sample)",
      "20",
    ]);
  });

  it("passes requests to the typed client", async () => {
    const client = {
      instantBacktest: { series: vi.fn(async () => "series") },
      intradayPlanner: {
        gappers: vi.fn(async () => "gappers"),
        plan: vi.fn(async () => "plan"),
      },
    };
    const created = createIntradayPlannerGateway(
      client as unknown as ApiClient
    );
    expect(await created.series()).toBe("series");
    expect(await created.plan({ symbol: "SPY" })).toBe("plan");
    expect(await created.gappers({ minGapPct: 3 })).toBe("gappers");
    expect(client.intradayPlanner.gappers).toHaveBeenCalledWith({
      minGapPct: 3,
    });
  });
});

describe("gap-fill and ORB planner view", () => {
  it("opens on SPY and shows levels, structures, history and breakout statistics", async () => {
    const consoleError = vi.spyOn(console, "error");
    gateway.series.mockResolvedValue(
      seriesOf(["AAPL", "1d"], ["SPY", "1d"], ["SPY", "1m"], ["ES=F", "1d"])
    );
    gateway.plan.mockResolvedValue(plan());
    const container = await open("gap-orb-planner");
    expect(gateway.plan).toHaveBeenCalledWith({
      barMinutes: 5,
      rangeMinutes: 15,
      symbol: "SPY",
      targetR: 1,
      years: 5,
    });
    const text = textOf(container);
    for (const part of [
      "SPY session plan",
      "Regular session",
      "+1.25%",
      "Open 728.90, prior close 720.00",
      "Last price, gap open",
      "727.03 to 728.95",
      "Volume 0.59x its average",
      "First close outside the range: short at 726.84, Dec 22, 09:55 ET.",
      "call debit spread: buy the strike near 728.95, sell the strike near 730.87",
      "No shares, no order",
      "1,253 sessions, 2021-12-23 to 2026-12-21",
      "stored 40, yahoo 17",
      "Short: Opening volume 1.5x or more",
    ])
      expect(text).toContain(part);
    expect(
      container.querySelector('[data-gap-bar="up:1-2"] rect')
    ).not.toBeNull();
    expect(container.querySelector('[data-gap-bar="down:4+"]')).toBeNull();
    // A bucket has an up and a down bar: their keys must differ.
    expect(consoleError).not.toHaveBeenCalled();
    // Futures have no 09:30 gap here, and a 1-minute series is no second symbol.
    expect(await optionsOf(container, "Symbol")).toEqual(["AAPL", "SPY"]);
  });

  it("reads again for each choice, keeps the old plan meanwhile and drops late answers", async () => {
    gateway.series.mockResolvedValue(seriesOf(["AAPL", "1d"]));
    gateway.plan.mockResolvedValueOnce(plan({ symbol: "AAPL" }));
    const container = await open("gap-orb-planner");
    expect(gateway.plan.mock.lastCall?.[0]).toMatchObject({ symbol: "AAPL" });
    let late: (value: IntradayPlannerPlanOutput) => void = () => undefined;
    let fail: (reason: Error) => void = () => undefined;
    gateway.plan.mockReturnValueOnce(
      new Promise((resolve) => {
        late = resolve;
      })
    );
    await choose(container, "Breakout bar", "15-minute close");
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(textOf(container)).toContain("Reading AAPL bars…");
    gateway.plan.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    // A second change during a read keeps the shown plan.
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    // A 5-minute range resets the 15-minute bar and offers only 5 minutes.
    await choose(container, "Opening range", "5 minutes");
    expect(gateway.plan.mock.lastCall?.[0]).toMatchObject({
      barMinutes: 5,
      rangeMinutes: 5,
    });
    gateway.plan.mockResolvedValue(plan({ symbol: "NEWEST" }));
    await choose(container, "Gap history", "1 year");
    await act(async () => {
      late(plan({ symbol: "LATE" }));
      fail(new Error("late failure"));
    });
    expect(container.querySelector("[data-intraday-plan]")).toHaveProperty(
      "dataset.intradayPlan",
      "NEWEST"
    );
    expect(await optionsOf(container, "Breakout bar")).toEqual([
      "5-minute close",
    ]);
    await choose(container, "Opening range", "30 minutes");
    await choose(container, "Target", "2R");
    await choose(container, "Symbol", "AAPL");
    expect(gateway.plan.mock.lastCall?.[0]).toEqual({
      barMinutes: 5,
      rangeMinutes: 30,
      symbol: "AAPL",
      targetR: 2,
      years: 1,
    });
    const form = container.querySelector("form");
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    form?.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
  });

  it("shows a premarket plan without levels", async () => {
    gateway.series.mockResolvedValue(seriesOf(["SPY", "1d"]));
    gateway.plan.mockResolvedValue(
      plan(
        {
          intraday: {
            reason: "No whole intraday session",
            status: "missing",
          },
        },
        {
          breakout: null,
          bucket: null,
          fill: null,
          filled: true,
          openIndicated: true,
          openingRange: null,
          phase: "premarket",
          sides: [],
        }
      )
    );
    const text = textOf(await open("gap-orb-planner"));
    for (const part of [
      "Premarket",
      "Indicated open 728.90",
      "No bucket",
      "The gap is under 0.1% or over 40%",
      "Last price, gap filled",
      "Not complete yet",
      "No whole intraday session.",
    ])
      expect(text).toContain(part);
    expect(text).not.toContain("Defined-risk structure");
  });

  it("shows a running range without a breakout or volume, and a missing session", async () => {
    gateway.series.mockResolvedValue(seriesOf(["SPY", "1d"]));
    gateway.plan.mockResolvedValueOnce(
      plan(
        {},
        { breakout: null, openingRange: { high: 2, low: 1, rvol: null } }
      )
    );
    const container = await open("gap-orb-planner");
    expect(textOf(container)).toContain("No close outside the range so far.");
    expect(textOf(container)).toContain(
      "Fewer than 5 sessions to compare its volume with"
    );
    gateway.plan.mockResolvedValueOnce(
      plan({
        today: { reason: "No bar for 2026-12-23 yet", status: "missing" },
      })
    );
    await choose(container, "Target", "3R");
    expect(textOf(container)).toContain(
      "No session plan: No bar for 2026-12-23 yet."
    );
    gateway.plan.mockResolvedValueOnce(
      plan({}, { breakout: null, openingRange: null, sides: [] })
    );
    await choose(container, "Target", "2R");
    expect(textOf(container)).toContain("No rangeOpening bars are missing");
  });

  it("explains failures and an empty store", async () => {
    gateway.series.mockResolvedValueOnce(seriesOf(["SPY", "1d"]));
    gateway.plan.mockRejectedValue(new Error("Bar storage: down"));
    const container = await open("gap-orb-planner");
    expect(textOf(container)).toContain("Bar storage: down");
    gateway.plan.mockResolvedValue(plan());
    await choose(container, "Target", "2R");
    expect(textOf(container)).toContain("SPY session plan");
    expect(textOf(container)).not.toContain("Bar storage: down");
    gateway.series.mockResolvedValueOnce(seriesOf(["ES=F", "1d"]));
    expect(textOf(await open("gap-orb-planner"))).toContain(
      "No stored daily bars of a US stock or ETF."
    );
    gateway.series.mockRejectedValueOnce(new Error("Series read failed"));
    expect(textOf(await open("gap-orb-planner"))).toContain(
      "Series read failed"
    );
    gateway.series.mockReturnValueOnce(new Promise(() => undefined));
    expect(textOf(await open("gap-orb-planner"))).toContain(
      "Reading the stored series…"
    );
  });
});

const gapper = (overrides: Partial<Gapper>): Gapper => ({
  catalyst: { kind: "earnings", secConfirmed: true, status: "found" },
  direction: "up",
  filings: [
    {
      dateOnly: false,
      filedAt: AT,
      items: [{ code: "2.02", label: "earnings results" }],
      source: "edgar",
      title: "Aaa Corp filed a 8-K",
      url: "https://www.sec.gov/a",
    },
  ],
  fill: { bucket: "4+", count: 12, rate },
  gapPct: 5.5,
  headlines: [
    {
      publishedAt: AT,
      publisher: null,
      source: "reuters",
      tags: ["earnings"],
      title: "Aaa beats estimates",
      url: "https://news.example.test/a",
    },
  ],
  lastAt: AT,
  lastPrice: 105.5,
  openIndicated: false,
  priorClose: 100,
  rvol: {
    baselineSessions: 20,
    basis: "session",
    source: "yahoo",
    status: "ready",
    value: 3.25,
  },
  score: 76,
  scoreParts: { catalyst: 40, gap: 16.5, rvol: 19.5 },
  sourceErrors: [],
  symbol: "AAA",
  ...overrides,
});
const gappersOutput = (
  overrides: Partial<IntradayPlannerGappersOutput>
): IntradayPlannerGappersOutput => ({
  asOf: AT,
  day: "2026-12-22",
  gappers: [],
  phase: "regular",
  quoteErrors: [],
  scanned: 4,
  watchlistSize: 4,
  ...overrides,
});

describe("gapper catalyst triage view", () => {
  it("ranks gappers with their evidence", async () => {
    gateway.gappers.mockResolvedValue(
      gappersOutput({
        gappers: [
          gapper({}),
          gapper({
            catalyst: { kind: "deal", secConfirmed: false, status: "found" },
            filings: [
              {
                dateOnly: true,
                filedAt: new Date("2026-12-22T00:00:00Z"),
                items: [],
                source: "openbb",
                title: "BBB filed a 8-K",
                url: "https://www.sec.gov/b",
              },
            ],
            fill: null,
            headlines: [
              {
                publishedAt: AT,
                publisher: null,
                source: "ibkr",
                tags: [],
                title: "Bbb headline without a link",
                url: null,
              },
            ],
            openIndicated: true,
            rvol: {
              reason: "Yahoo has no premarket volume",
              status: "missing",
            },
            symbol: "BBB",
          }),
          gapper({ catalyst: { status: "none" }, symbol: "CCC" }),
          gapper({
            catalyst: { status: "not-read" },
            sourceErrors: ["filings: SEC 8-K feed returned HTTP 503"],
            symbol: "DDD",
          }),
        ],
        quoteErrors: [
          { reason: "Yahoo chart returned HTTP 404", symbol: "GONE" },
        ],
      })
    );
    const container = await open("gapper-triage");
    const row = (symbol: string) =>
      (
        container.querySelector(`[data-gapper="${symbol}"]`)?.textContent ?? ""
      ).replace(/\s+/gu, " ");
    expect(row("AAA")).toContain("+5.50%At the open");
    expect(row("AAA")).toContain("Gap 16.5, volume 19.5, catalyst 40");
    expect(row("AAA")).toContain("Earnings or guidance8-K filed");
    expect(row("AAA")).toContain(
      "Aaa Corp filed a 8-K (2.02), Dec 22, 09:55 ET"
    );
    expect(row("AAA")).toContain("3.25x session (20 sessions, yahoo)");
    expect(row("AAA")).toContain(
      "58% (50 to 66), 12 (small sample) past gaps of 4+%"
    );
    expect(row("BBB")).toContain("DealHeadlines only");
    expect(row("BBB")).toContain(
      "BBB filed a 8-K, 2026-12-22, time not stored"
    );
    expect(row("BBB")).toContain("Bbb headline without a link");
    expect(row("BBB")).toContain(
      "No volume ratio: Yahoo has no premarket volume"
    );
    expect(row("BBB")).toContain("No stored daily bars for this gap");
    expect(row("BBB")).toContain("Indicated");
    expect(row("CCC")).toContain("None since the prior close");
    expect(row("DDD")).toContain("None found, but not every source was read");
    expect(row("DDD")).toContain("Not read: filings: SEC 8-K feed");
    expect(textOf(container)).toContain(
      "No quote: GONE (Yahoo chart returned HTTP 404)."
    );
    expect(textOf(container)).toContain("do not predict direction");
  });

  it("reads again on Refresh and for another gap size, and explains empty lists", async () => {
    gateway.gappers.mockResolvedValue(gappersOutput({}));
    const container = await open("gapper-triage");
    expect(textOf(container)).toContain(
      "No gap of 2% or more in 4 quoted symbols."
    );
    const refresh = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Refresh"
    );
    await act(async () => refresh?.click());
    expect(gateway.gappers).toHaveBeenCalledTimes(2);
    gateway.gappers.mockResolvedValue(
      gappersOutput({ scanned: 0, watchlistSize: 0 })
    );
    await choose(container, "Gap", "5% or more");
    expect(gateway.gappers).toHaveBeenLastCalledWith({ minGapPct: 5 });
    expect(textOf(container)).toContain("The watchlist is empty.");
    gateway.gappers.mockRejectedValue(new Error("Watchlist storage: down"));
    await act(async () => refresh?.click());
    expect(textOf(container)).toContain("Watchlist storage: down");
  });

  it("says what it reads while it waits", async () => {
    gateway.gappers.mockReturnValue(new Promise(() => undefined));
    expect(textOf(await open("gapper-triage"))).toContain(
      "Reading quotes, filings and headlines…"
    );
  });
});
