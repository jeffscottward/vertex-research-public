// @vitest-environment jsdom
import {
  type ApiClient,
  type MarketContextOutput,
  type MarketRegimeOutput,
  type MarketVolatilityOutput,
  REGIME_CREDIT_STALE_SECONDS,
  REGIME_DAILY_STALE_SECONDS,
  REGIME_ETF_VOL_INDEX_IDS,
  REGIME_GAMMA_PUSH_STALE_SECONDS,
  REGIME_INDEX_SYMBOLS,
  REGIME_RESEARCH_ONLY_NOTE,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ client: null as ApiClient | null }));

vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient: vi.fn(() => runtime.client as ApiClient),
}));

import {
  MarketContextPage,
  type MarketContextPageProps,
} from "./market-context-page.tsx";
import { MARKET_CONTEXT_REFRESH_MS } from "./market-context-workspace.tsx";
import { MARKET_FEEDS_REFRESH_MS } from "./market-feeds-workspace.tsx";

// Long enough for both workspace timers to fire once (both are one minute).
const BOTH_TIMERS_MS = Math.max(
  MARKET_CONTEXT_REFRESH_MS,
  MARKET_FEEDS_REFRESH_MS
);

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
  vi.useRealTimers();
});

const VOLATILITY: MarketVolatilityOutput = {
  implied: null,
  sourceErrors: [],
  spread: null,
  spx: null,
  vix: {
    asOf: "2026-10-20",
    change1d: 0.4,
    pct1y: 62,
    stale: false,
    value: 17.2,
  },
  vixeq: null,
  vvix: null,
};

const feeds = (
  stale: boolean,
  overrides: Partial<MarketContextOutput> = {}
): MarketContextOutput => ({
  generatedAt: "2026-11-03T14:59:00.000Z",
  gex: null,
  macro: null,
  missing: [],
  news: null,
  sections: { gex: null, macro: null, news: null },
  stale,
  ...overrides,
});

const regimeSnapshot = (stale = false): MarketRegimeOutput => ({
  etfs: REGIME_INDEX_SYMBOLS.map((symbol) => ({
    breadth90: {
      ageSeconds: 3600,
      armedOn: null,
      asOf: "2026-11-20T21:15:00.000Z",
      detail: "IDLE",
      latestAdvPct: 55,
      latestDate: "2026-11-20",
      latestFinal: true,
      latestKind: "NEUTRAL",
      latestUpPct: 55,
      scope: "market_wide",
      sessionsLeft: null,
      signalState: "IDLE",
      source: "breadth90",
      stale: false,
      staleLimitSeconds: REGIME_DAILY_STALE_SECONDS,
      state: "idle",
      strict: false,
    },
    credit: {
      ageSeconds: 3600,
      asOf: "2026-11-20",
      detail: "Calm",
      hyOas: 3.1,
      hyOasBps: 310,
      hyOasChange20dBps: 0,
      hyOasPct1y: 30,
      igOas: 0.9,
      scope: "market_wide",
      source: "openbb_macro:HY_OAS",
      stale: false,
      staleLimitSeconds: REGIME_CREDIT_STALE_SECONDS,
      state: "calm",
    },
    dealerGamma: {
      ageSeconds: null,
      asOf: null,
      callWall: null,
      detail: "No feed",
      flip: null,
      netGex: null,
      oiSession: null,
      putWall: null,
      scope: "etf",
      source: "none",
      spot: null,
      spotVsFlip: null,
      stale: false,
      staleLimitSeconds: REGIME_GAMMA_PUSH_STALE_SECONDS,
      state: "not_covered",
      upstreamRegime: null,
    },
    hasStaleInputs: stale && symbol === "IWM",
    missingCount: 0,
    mixedDrivers: stale && symbol === "IWM" ? ["Trend input is stale"] : [],
    staleCount: stale && symbol === "IWM" ? 1 : 0,
    summary: stale && symbol === "IWM" ? "mixed" : "risk_on",
    symbol,
    trend: {
      ageSeconds: stale && symbol === "IWM" ? 900_000 : 3600,
      asOf: stale && symbol === "IWM" ? "2026-11-10" : "2026-11-20",
      close: 500,
      detail: "Uptrend",
      pctVsSma50: 2,
      pctVsSma200: 8,
      scope: "etf",
      sessions: 252,
      sma50: 490,
      sma50AboveSma200: true,
      sma200: 460,
      source: "market_daily_series",
      stale: stale && symbol === "IWM",
      staleLimitSeconds: REGIME_DAILY_STALE_SECONDS,
      state: "uptrend",
    },
    volatility: {
      ageSeconds: 3600,
      asOf: "2026-11-20",
      atmIv30d: 0.16,
      detail: "Calm",
      etfVolIndex: 15,
      etfVolIndexId: REGIME_ETF_VOL_INDEX_IDS[symbol],
      ivPercentile: 30,
      scope: "market_wide",
      source: "openbb_vol_context",
      stale: false,
      staleLimitSeconds: REGIME_DAILY_STALE_SECONDS,
      state: "calm",
      termStructure: "contango",
      vix: 15,
      vix3mVix6m: 0.95,
      vix9dVix: 0.9,
      vixVix3m: 0.88,
    },
  })),
  generatedAt: "2026-11-22T18:00:00.000Z",
  overall: {
    missingPillarCount: 0,
    staleEtfs: stale ? ["IWM"] : [],
    stalePillarCount: stale ? 1 : 0,
    summary: stale ? "mixed" : "risk_on",
  },
  researchOnlyNote: REGIME_RESEARCH_ONLY_NOTE,
});

/** A gateway call per load; the test settles each answer later, in any order.
 * Executor form: the web tsconfig lib predates Promise.withResolvers. */
const queued = <Value,>() => {
  const answers: ((value: Value) => void)[] = [];
  const call = vi.fn(
    () =>
      new Promise<Value>((resolve) => {
        answers.push(resolve);
      })
  );
  return { answers, call };
};

const LIVE_HEALTH_SNAPSHOT = {
  generatedAt: "2026-12-03T16:00:00.000Z",
  tickers: [
    {
      asOf: "2026-12-03T16:00:00.000Z",
      dayChange: 10,
      dayChangePct: 0.2,
      dayHigh: 6050,
      dayLow: 6000,
      group: "futures" as const,
      href: "/charts?symbol=ES&secType=CONTFUT&exchange=CME",
      lastPrice: 6040,
      name: "S&P 500 E-mini",
      note: null,
      previousClose: 6030,
      rangePosition: 0.8,
      source: "ibkr" as const,
      sparkline: [6030, 6040],
      status: "ibkr_live" as const,
      symbol: "ES",
      unit: "points" as const,
    },
  ],
};

const mount = async (
  props: MarketContextPageProps = {}
): Promise<HTMLElement> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const resolvedProps: MarketContextPageProps =
    runtime.client === null && props.healthGateway === undefined
      ? {
          ...props,
          healthGateway: { snapshot: vi.fn(async () => LIVE_HEALTH_SNAPSHOT) },
        }
      : props;
  await act(async () => root.render(<MarketContextPage {...resolvedProps} />));
  return container;
};

/** Header chip text without StatusBadge's screen-reader "Status:" prefix. */
const chip = (container: HTMLElement) =>
  container
    .querySelector("[data-market-status]")
    ?.textContent?.replace(/^Status:\s*/u, "");

const refreshButton = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Refresh"
  );

const refreshDisabled = (container: HTMLElement) =>
  refreshButton(container)?.disabled;

describe("Market context page", () => {
  it("shows one header with a loading chip and a disabled Refresh until both feeds answer", async () => {
    const container = await mount({
      contextGateway: { volatility: () => new Promise(() => undefined) },
      feedsGateway: { context: () => new Promise(() => undefined) },
      regimeGateway: { get: () => new Promise(() => undefined) },
    });
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Market context");
    expect(chip(container)).toBe("Loading");
    expect(refreshButton(container)?.disabled).toBe(true);
  });

  it("renders sticky category tabs with Market Health active first and switches between panels", async () => {
    const container = await mount({
      belowHeader: <section data-slot="below-header" />,
      contextGateway: { volatility: () => new Promise(() => undefined) },
      feedsGateway: { context: () => new Promise(() => undefined) },
      macroCurves: <section data-slot="macro-curves" />,
      regimeGateway: { get: () => new Promise(() => undefined) },
    });
    expect(container.querySelector("h1")?.textContent).toBe("Market context");
    const healthPanel = container.querySelector(
      "[data-market-panel='health']"
    ) as HTMLElement;
    const volPanel = container.querySelector(
      "[data-market-panel='volatility']"
    ) as HTMLElement;
    const macroPanel = container.querySelector(
      "[data-market-panel='macro']"
    ) as HTMLElement;
    const newsPanel = container.querySelector(
      "[data-market-panel='news']"
    ) as HTMLElement;

    expect(healthPanel.hidden).toBe(false);
    expect(
      healthPanel.querySelector("[data-market-health-board]")
    ).not.toBeNull();
    expect(
      healthPanel.querySelector("[data-regime-state='loading']")
    ).not.toBeNull();
    expect(volPanel.hidden).toBe(true);
    expect(volPanel.querySelector("[data-slot='below-header']")).not.toBeNull();
    expect(macroPanel.hidden).toBe(true);
    expect(
      macroPanel.querySelector("[data-slot='macro-curves']")
    ).not.toBeNull();
    expect(newsPanel.hidden).toBe(true);

    const buttons = [
      ...container.querySelectorAll("[data-slot='segmented-pills'] button"),
    ];
    const clickTab = async (label: string) => {
      const btn = buttons.find(
        (b) => b.textContent === label
      ) as HTMLButtonElement;
      await act(async () => btn.click());
    };
    await clickTab("Volatility & Gamma");
    expect(healthPanel.hidden).toBe(true);
    expect(volPanel.hidden).toBe(false);
    await clickTab("Macro Curves");
    expect(macroPanel.hidden).toBe(false);
    await clickTab("Macro News");
    expect(newsPanel.hidden).toBe(false);
  });

  it("sums regime and both feeds into the chip and refreshes all on Refresh", async () => {
    let stale = false;
    const volatility = vi.fn(async () => VOLATILITY);
    const context = vi.fn(async () => feeds(stale));
    const regime = vi.fn(async () => regimeSnapshot(false));
    const container = await mount({
      contextGateway: { volatility },
      feedsGateway: { context },
      regimeGateway: { get: regime },
    });
    expect(chip(container)).toBe("Live");
    expect(refreshButton(container)?.disabled).toBe(false);
    stale = true;
    await act(async () => refreshButton(container)?.click());
    expect(volatility).toHaveBeenCalledTimes(2);
    expect(context).toHaveBeenCalledTimes(2);
    expect(regime).toHaveBeenCalledTimes(2);
    expect(chip(container)).toBe("Stale");
    // Loads that settle before the busy render must not leave Refresh disabled.
    expect(refreshButton(container)?.disabled).toBe(false);
    await act(async () => refreshButton(container)?.click());
    expect(volatility).toHaveBeenCalledTimes(3);
    expect(refreshButton(container)?.disabled).toBe(false);
  });

  it("shows Stale in the page header when regime inputs are stale even if other feeds are live", async () => {
    const container = await mount({
      contextGateway: { volatility: async () => VOLATILITY },
      feedsGateway: { context: async () => feeds(false) },
      regimeGateway: { get: async () => regimeSnapshot(true) },
    });
    expect(chip(container)).toBe("Stale");
  });

  it.each<[string, MarketVolatilityOutput, MarketContextOutput, string]>([
    ["fresh, complete data", VOLATILITY, feeds(false), "Live"],
    [
      "a stale volatility series",
      {
        ...VOLATILITY,
        vvix: {
          asOf: "2026-10-17",
          change1d: null,
          pct1y: null,
          stale: true,
          value: 95,
        },
      },
      feeds(false),
      "Stale",
    ],
    [
      "a volatility source error",
      { ...VOLATILITY, sourceErrors: ["Cboe: HTTP 503"] },
      feeds(false),
      "Partial",
    ],
    [
      "a feed section the rig could not read",
      VOLATILITY,
      feeds(false, { missing: ["gex"] }),
      "Partial",
    ],
  ])("says %s → %s", async (_case, volatility, context, label) => {
    const container = await mount({
      contextGateway: { volatility: async () => volatility },
      feedsGateway: { context: async () => context },
      regimeGateway: { get: async () => regimeSnapshot(false) },
    });
    expect(chip(container)).toBe(label);
  });

  it("holds Refresh while any load is in flight, from Refresh or the timer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const volatility = queued<MarketVolatilityOutput>();
    const context = queued<MarketContextOutput>();
    const container = await mount({
      contextGateway: { volatility: volatility.call },
      feedsGateway: { context: context.call },
      regimeGateway: { get: async () => regimeSnapshot(false) },
    });
    expect(refreshDisabled(container)).toBe(true);
    await act(async () => volatility.answers[0]?.(VOLATILITY));
    // GEX, macro and news are still out.
    expect(refreshDisabled(container)).toBe(true);
    await act(async () => context.answers[0]?.(feeds(false)));
    expect(refreshDisabled(container)).toBe(false);
    expect(chip(container)).toBe("Live");

    await act(async () => refreshButton(container)?.click());
    expect(volatility.call).toHaveBeenCalledTimes(2);
    expect(context.call).toHaveBeenCalledTimes(2);
    expect(refreshDisabled(container)).toBe(true);
    // The data on screen stays while the refresh is out.
    expect(chip(container)).toBe("Live");
    await act(async () => context.answers[1]?.(feeds(false)));
    expect(refreshDisabled(container)).toBe(true);
    await act(async () => volatility.answers[1]?.(VOLATILITY));
    expect(refreshDisabled(container)).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(BOTH_TIMERS_MS);
    });
    expect(volatility.call).toHaveBeenCalledTimes(3);
    expect(context.call).toHaveBeenCalledTimes(3);
    expect(refreshDisabled(container)).toBe(true);
    await act(async () => {
      volatility.answers[2]?.(VOLATILITY);
      context.answers[2]?.(feeds(false));
    });
    expect(refreshDisabled(container)).toBe(false);
  });

  it("keeps the newer answer in the chip when an older load settles last", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const volatility = queued<MarketVolatilityOutput>();
    const context = queued<MarketContextOutput>();
    const container = await mount({
      contextGateway: { volatility: volatility.call },
      feedsGateway: { context: context.call },
      regimeGateway: { get: async () => regimeSnapshot(false) },
    });
    await act(async () => {
      volatility.answers[0]?.(VOLATILITY);
      context.answers[0]?.(feeds(false));
    });
    await act(async () => refreshButton(container)?.click());
    // The minute timer fires while the Refresh loads are still out.
    await act(async () => {
      vi.advanceTimersByTime(BOTH_TIMERS_MS);
    });
    expect(volatility.call).toHaveBeenCalledTimes(3);
    expect(context.call).toHaveBeenCalledTimes(3);
    await act(async () => {
      volatility.answers[2]?.(VOLATILITY);
      context.answers[2]?.(feeds(false));
    });
    expect(chip(container)).toBe("Live");
    expect(refreshDisabled(container)).toBe(false);
    await act(async () => {
      volatility.answers[1]?.({ ...VOLATILITY, sourceErrors: ["Cboe: 503"] });
      context.answers[1]?.(feeds(true));
    });
    expect(chip(container)).toBe("Live");
    expect(refreshDisabled(container)).toBe(false);
  });

  it("passes its clock to the S&P 500 quote age", async () => {
    const now = new Date("2026-11-19T20:00:00.000Z");
    const container = await mount({
      contextGateway: {
        volatility: async () => ({
          ...VOLATILITY,
          spx: {
            movePct: 0.1,
            price: 5800,
            quoteTime: new Date(now.getTime() - 3 * 60_000).toISOString(),
            sessionDate: "2026-11-19",
            sessionOpen: true,
          },
        }),
      },
      feedsGateway: { context: async () => feeds(false) },
      now: () => now,
      regimeGateway: { get: async () => regimeSnapshot(false) },
    });
    expect(
      container.querySelector("[data-spx-quote-time]")?.textContent
    ).toContain("(3m ago)");
    expect(container.querySelector("[data-spx-stale]")).toBeNull();
    expect(chip(container)).toBe("Live");
  });

  it("says Partial when one feed fails and uses the browser clients by default", async () => {
    runtime.client = {
      ibkrMonitor: { volatility: vi.fn(async () => VOLATILITY) },
      marketContext: {
        get: vi.fn(async () => {
          throw {
            code: "UNAVAILABLE",
            message: "No market context pushed yet",
          };
        }),
      },
      marketHealth: { snapshot: vi.fn(async () => LIVE_HEALTH_SNAPSHOT) },
      marketRegime: { get: vi.fn(async () => regimeSnapshot(false)) },
    } as unknown as ApiClient;
    const container = await mount();
    expect(
      container.querySelector('[data-market-state="ready"]')
    ).not.toBeNull();
    expect(
      container.querySelector('[data-feeds-state="error"]')
    ).not.toBeNull();
    expect(chip(container)).toBe("Partial");
  });
});
