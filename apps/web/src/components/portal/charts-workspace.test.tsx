// @vitest-environment jsdom
import type {
  BacktestGetOutput,
  BacktestResultSummaryOutput,
  FlowEventsOutput,
  MarketBarSize,
  MarketBarsInput,
  MarketBarsOutput,
  OpenbbMacroOutput,
} from "@darkfactory/api";
import { act, type ReactElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const chartProps = vi.hoisted(() => ({
  last: null as null | Record<string, unknown>,
}));
vi.mock("../../features/charts/market-chart.tsx", () => ({
  MarketBarsChart: (props: Record<string, unknown>) => {
    chartProps.last = props;
    return null;
  },
}));

import type { OpenbbGateway } from "../../features/openbb/gateway.ts";
import type { OrderFlowGateway } from "../../features/order-flow/order-flow-client.ts";
import { createFakeOptionsChainGateway } from "../../features/stock-detail/fake-gateways.ts";
import type { BacktestsGateway } from "./agent-ops-client.tsx";
import { ChartsWorkspace } from "./charts-workspace.tsx";
import type { FlowEventsGateway } from "./flow/flow-events-client.ts";
import type { JevVerdictGateway } from "./jev-verdict-client.ts";
import type { MarketDataGateway } from "./market-data-client.ts";
import type { OptionsAnalyticsGateway } from "./options-analytics-client.ts";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousAct = testGlobal.IS_REACT_ACT_ENVIRONMENT;
// jsdom has no scrollIntoView (so vi.spyOn cannot wrap it): install a mock and
// put the prototype back afterwards.
const scrollDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView"
);
const scrolled = vi.fn();
// No network in a unit test: a gateway that a test does not supply sends a
// request that never settles, so no load ends after the file is torn down.
// The oRPC link keeps the `fetch` it finds when its browser client is built,
// so the stub stays for the whole file.
const offline = vi.fn(() => new Promise<never>(() => undefined));
beforeAll(() => {
  vi.stubGlobal("fetch", offline);
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: scrolled,
    writable: true,
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  if (scrollDescriptor === undefined)
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  else
    Object.defineProperty(
      Element.prototype,
      "scrollIntoView",
      scrollDescriptor
    );
  if (previousAct === undefined) {
    delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
    return;
  }
  testGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
});
const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  scrolled.mockClear();
  window.history.replaceState(null, "", "/");
  document.body.replaceChildren();
  chartProps.last = null;
});
const flush = async () => ({
  ...(await (async () => {
    const results = {};
    for (let i = 0; i < 30; i += 1)
      Object.assign(results, await Promise.resolve());
    return results;
  })()),
});
const mount = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
    return await flush();
  });
  return container;
};

const select = (label: string): HTMLButtonElement => {
  const element = document.querySelector<HTMLButtonElement>(
    `[role="combobox"][aria-label="${label}"]`
  );
  if (element === null) throw new Error(`Missing select ${label}`);
  return element;
};
const selectValue = (label: string): string =>
  select(label).getAttribute("data-value") ?? "";
const selectOptions = async (
  label: string
): Promise<readonly Readonly<{ text: string; value: string }>[]> => {
  const trigger = select(label);
  await act(async () => {
    trigger.click();
    return await flush();
  });
  const listbox = document.getElementById(
    trigger.getAttribute("aria-controls") ?? ""
  );
  const items = [
    ...(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
  ].map((node) => ({
    text: node.textContent ?? "",
    value: node.getAttribute("data-option-value") ?? "",
  }));
  await act(async () => {
    trigger.click();
    return await flush();
  });
  return items;
};
const change = async (
  element: HTMLButtonElement | HTMLInputElement,
  value: string
) => {
  if (element instanceof HTMLButtonElement) {
    await act(async () => {
      element.click();
      return await flush();
    });
    const listbox = document.getElementById(
      element.getAttribute("aria-controls") ?? ""
    );
    const option = listbox?.querySelector<HTMLElement>(
      `[data-option-value="${value}"]`
    );
    return await act(async () => {
      if (option === null || option === undefined) {
        element.click();
      } else {
        option.click();
      }
      return await flush();
    });
  }
  return await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    return await flush();
  });
};
const submit = async () => {
  const button = [...document.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === "Open"
  );
  if (button === undefined) throw new Error("Missing Open");
  return await act(async () => {
    button.click();
    return await flush();
  });
};
const symbolInput = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Symbol"]'
  );
  if (input === null) throw new Error("Missing Symbol");
  return input;
};

const DAY = 86_400;
const t0 = Date.parse("2024-01-01T00:00:00Z") / 1000;
const output = (count = 5): MarketBarsOutput => ({
  asOf: "2024-01-05T00:00:00Z",
  bars: Array.from({ length: count }, (_, index) => ({
    c: 101 + index,
    h: 102 + index,
    l: 99 + index,
    o: 100 + index,
    t: t0 + index * DAY,
    v: index === 0 ? null : 1000,
  })),
  cache: { ageSeconds: 42, hit: true, stale: false, ttlSeconds: 300 },
  contract: {
    conId: 756_733,
    currency: "USD",
    exchange: "SMART",
    lastTradeDateOrContractMonth: null,
    localSymbol: "SPY",
    longName: "SPDR S&P 500 ETF TRUST",
    matches: 1,
    multiplier: null,
    secType: "STK",
    timeZoneId: "US/Eastern",
  },
  count,
  fetchedAt: "2024-01-06T01:00:00Z",
  receivedAt: "2024-01-06T01:00:01Z",
  request: {
    barSize: "1 day",
    contractMonth: null,
    currency: "USD",
    duration: "1 Y",
    exchange: "SMART",
    secType: "STK",
    symbol: "SPY",
    useRTH: true,
    whatToShow: "TRADES",
  },
  source: "ibkr-gateway",
});

const marketGateway = (
  implementation: (input: MarketBarsInput) => Promise<MarketBarsOutput>
) => {
  return { bars: vi.fn(implementation) } satisfies MarketDataGateway;
};

const backtestsGateway = (): BacktestsGateway => ({
  get: vi.fn(
    async () =>
      ({
        backtest: {
          id: "bt-1",
          trades: [
            {
              entry_px: 101.5,
              entry_t: "2024-01-02",
              exit_px: 103,
              exit_t: "2024-01-03",
              pnl: 1.5,
              qty: 1,
              side: "long",
            },
            {
              entry_px: 90,
              entry_t: "2023-06-01",
              exit_px: 89,
              exit_t: "2023-06-02",
              pnl: 1,
              qty: 1,
              side: "short",
            },
          ],
        },
        task: null,
      }) as unknown as BacktestGetOutput
  ),
  list: vi.fn(
    async () =>
      [
        {
          id: "bt-1",
          instruments: "SPY",
          periodEnd: "2024-01-05",
          periodStart: "2024-01-01",
          strategy: "jump-model v1",
        },
      ] as never
  ),
});

// The options panel stays in its loading state, so no test reaches the network.
const optionsGateway = () =>
  ({
    greekHeatmap: vi.fn(() => new Promise<never>(() => undefined)),
    snapshot: vi.fn(() => new Promise<never>(() => undefined)),
  }) satisfies OptionsAnalyticsGateway;

const jevGateway = () =>
  ({
    get: vi.fn(() => new Promise<never>(() => undefined)),
    refresh: vi.fn(() => new Promise<never>(() => undefined)),
  }) satisfies JevVerdictGateway;

const pendingFlowEventsGateway = (): FlowEventsGateway => ({
  events: vi.fn(() => new Promise<never>(() => undefined)),
});

describe("ChartsWorkspace", () => {
  it("loads the SPY daily defaults and shows source, contract, timing, cache and bar count", async () => {
    const market = marketGateway(async () => output());
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(market.bars).toHaveBeenCalledWith({
      barSize: "1 day",
      currency: "USD",
      duration: "1 Y",
      exchange: "SMART",
      secType: "STK",
      symbol: "SPY",
      useRTH: true,
      whatToShow: "TRADES",
    });
    const text = container.textContent ?? "";
    expect(text).toContain("IBKR Gateway");
    expect(text).toContain("SPDR S&P 500 ETF TRUST");
    expect(text).toContain("756733");
    expect(text).toContain("2024-01-05T00:00:00Z");
    expect(text).toContain("2024-01-06T01:00:00Z");
    expect(text).toContain("hit");
    expect(text).toContain("42 s");
    expect(container.querySelector("[data-bar-count]")?.textContent).toContain(
      "5"
    );
    expect(chartProps.last?.["candles"]).toHaveLength(5);
    // Signal chart defaults: MA on the price, MACD below, volume pane.
    expect(chartProps.last?.["studies"]).toEqual({
      ema: [],
      extra: ["macd"],
      panes: [],
      sma: [20, 50],
      volume: true,
    });
    expect(container.querySelector("h2")?.textContent).toBe("SPY · 1D");
    expect(container.querySelector('a[href="/stock/SPY"]')?.textContent).toBe(
      "Options chain"
    );
    const openMenu = async (label: string) =>
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(`[data-chart-menu="${label}"]`)
          ?.click()
      );
    const indicator = (label: string) =>
      [...container.querySelectorAll<HTMLInputElement>("fieldset input")].find(
        (input) => input.parentElement?.textContent === label
      );
    const click = async (input: HTMLInputElement | undefined) =>
      await act(async () => input?.click());
    await openMenu("Overlay");
    await click(indicator("Bollinger 20, 2"));
    await click(indicator("VWAP 1σ, 2σ"));
    await openMenu("Study");
    await click(indicator("RSI 14"));
    await click(indicator("MACD 12, 26, 9"));
    expect(chartProps.last?.["studies"]).toMatchObject({
      extra: ["boll", "vwap"],
      panes: ["RSI"],
    });
    const volume = [
      ...container.querySelectorAll<HTMLInputElement>("label input"),
    ].find((input) => input.parentElement?.textContent === "Volume");
    await click(volume);
    expect(chartProps.last?.["studies"]).toMatchObject({ volume: false });
    expect(container.querySelector("[data-return-stats]")).not.toBeNull();
    const settings = container.querySelector("[data-bar-settings]");
    expect(settings).not.toBeNull();
    expect(settings?.className).toContain("open:w-full");
    expect(settings?.querySelector("div")?.className).not.toContain("absolute");
    const weekdaySection = container.querySelector("[data-weekday-stats]");
    expect(weekdaySection).not.toBeNull();
    expect(weekdaySection?.className).toContain("min-w-0");
    return expect(container.querySelector("[data-hour-stats]")).toBeNull();
  });

  it("limits durations to the bar size and switches futures to an exchange", async () => {
    const market = marketGateway(async () => output());
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(document.querySelector("select")).toBeNull();
    await change(select("Bar size"), "1 min");
    expect(
      (await selectOptions("Duration")).map((option) => option.value)
    ).toEqual(["1 D", "2 D"]);
    expect(selectValue("Duration")).toBe("2 D");
    await change(select("Security type"), "FUT");
    const exchange = document.querySelector<HTMLInputElement>(
      'input[aria-label="Exchange"]'
    )!;
    expect(exchange.value).toBe("CME");
    await change(
      document.querySelector<HTMLInputElement>('input[aria-label="Symbol"]')!,
      "es"
    );
    await submit();
    return expect(market.bars).toHaveBeenLastCalledWith({
      barSize: "1 min",
      currency: "USD",
      duration: "2 D",
      exchange: "CME",
      secType: "FUT",
      symbol: "ES",
      useRTH: true,
      whatToShow: "TRADES",
    });
  });

  it("offers stock, futures and forex sec types, exchange presets and quick picks", async () => {
    const base = output();
    const market = marketGateway(async (input) => ({
      ...base,
      request: {
        ...base.request,
        currency: input.currency ?? "USD",
        exchange: input.exchange ?? "SMART",
        secType: input.secType ?? "STK",
        symbol: input.symbol,
      },
    }));
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    const exchange = () =>
      document.querySelector<HTMLInputElement>('input[aria-label="Exchange"]')!;
    const dataOptions = async () =>
      (await selectOptions("Data")).map((option) => option.value);
    const secOptions = await selectOptions("Security type");
    expect(secOptions.map((option) => option.value)).toEqual([
      "STK",
      "FUT",
      "CONTFUT",
      "CASH",
    ]);
    expect(secOptions.map((option) => option.text)).toContain("Forex (CASH)");
    expect(await dataOptions()).toEqual(["TRADES", "MIDPOINT"]);
    // Forex is MIDPOINT only on IDEALPRO; the operator's own Data choice comes back after forex.
    await change(select("Security type"), "CASH");
    expect(exchange().value).toBe("IDEALPRO");
    expect(await dataOptions()).toEqual(["MIDPOINT"]);
    expect(selectValue("Data")).toBe("MIDPOINT");
    await change(select("Security type"), "FUT");
    expect(exchange().value).toBe("CME");
    await change(select("Security type"), "CASH");
    await change(select("Security type"), "STK");
    expect(exchange().value).toBe("SMART");
    expect(await dataOptions()).toEqual(["TRADES", "MIDPOINT"]);
    expect(selectValue("Data")).toBe("TRADES");
    // A custom venue survives a sec type switch; presets follow it.
    await change(exchange(), "ARCA");
    await change(select("Security type"), "FUT");
    expect(exchange().value).toBe("ARCA");
    await change(select("Security type"), "CASH");
    expect(exchange().value).toBe("ARCA");
    await change(select("Security type"), "STK");
    expect(exchange().value).toBe("ARCA");
    await change(exchange(), "CME");
    await change(select("Security type"), "STK");
    expect(exchange().value).toBe("SMART");

    expect(
      (await selectOptions("Quick pick")).map((option) => option.value)
    ).toEqual([
      "ES (E-mini S&P)",
      "NQ (E-mini Nasdaq)",
      "SPY",
      "QQQ",
      "EUR.USD",
      "USD.JPY",
      "GBP.USD",
    ]);
    const panelTitle = () =>
      container.querySelector("[data-chart-panel] h2")?.textContent;
    await change(select("Quick pick"), "USD.JPY");
    expect(selectValue("Quick pick")).toBe("");
    await submit();
    expect(market.bars).toHaveBeenLastCalledWith({
      barSize: "1 day",
      currency: "JPY",
      duration: "1 Y",
      exchange: "IDEALPRO",
      secType: "CASH",
      symbol: "USD",
      useRTH: true,
      whatToShow: "MIDPOINT",
    });
    // The title names the pair, not the base currency alone.
    expect(panelTitle()).toBe("USD.JPY · 1D");
    // Forex has no ticks or depth: no order flow panel, and the marks line does not point to one.
    expect(container.querySelector("[data-order-flow]")).toBeNull();
    expect(
      container.querySelector('[data-flow-marks-status="unsupported"]')
        ?.textContent
    ).toBe(
      "Order-flow marks: none for forex (CASH). IBKR gives no ticks or depth for a forex pair."
    );

    await change(select("Quick pick"), "ES (E-mini S&P)");
    await submit();
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({
        exchange: "CME",
        secType: "CONTFUT",
        symbol: "ES",
        whatToShow: "TRADES",
      })
    );
    expect(panelTitle()).toBe("ES · 1D");
    expect(container.querySelector("[data-order-flow]")).not.toBeNull();
    await change(select("Data"), "MIDPOINT");
    expect(selectValue("Data")).toBe("MIDPOINT");
    // An unknown pick changes nothing.
    await change(select("Quick pick"), "BTC");
    expect(symbolInput().value).toBe("ES");
  });

  it("names the forex pair in the title before the first chart is loaded", async () => {
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(() => new Promise(() => undefined))}
        optionsAnalytics={optionsGateway()}
      />
    );
    const panelTitle = () =>
      container.querySelector("[data-chart-panel] h2")?.textContent;
    expect(panelTitle()).toBe("SPY · 1D");
    await change(select("Quick pick"), "GBP.USD");
    expect(panelTitle()).toBe("GBP.USD · 1D");
  });

  it("mounts the options and JEV panels only for USD stock charts", async () => {
    const usd = optionsGateway();
    const usdJev = jevGateway();
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={usdJev}
        marketData={marketGateway(async () => output())}
        optionsAnalytics={usd}
      />
    );
    expect(
      container.querySelector('[data-options-analytics="SPY"]')
    ).not.toBeNull();
    expect(usd.snapshot).toHaveBeenCalledWith({ flowHours: 24, symbol: "SPY" });
    expect(container.querySelector('[data-jev-verdict="SPY"]')).not.toBeNull();
    expect(usdJev.get).toHaveBeenCalledWith({ symbol: "SPY" });
    expect(usdJev.refresh).not.toHaveBeenCalled();

    const eur = optionsGateway();
    const eurJev = jevGateway();
    const base = output();
    const sap = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={eurJev}
        marketData={marketGateway(async () => ({
          ...base,
          request: { ...base.request, currency: "EUR", exchange: "IBIS" },
        }))}
        optionsAnalytics={eur}
      />
    );
    expect(sap.querySelector("[data-options-analytics]")).toBeNull();
    expect(sap.querySelector("[data-jev-verdict]")).toBeNull();
    expect(eurJev.get).not.toHaveBeenCalled();
    return expect(eur.snapshot).not.toHaveBeenCalled();
  });

  it("mounts the lazy order flow panel after Return analysis, futures included", async () => {
    const orderFlow = {
      depth: vi.fn(() => new Promise<never>(() => undefined)),
      // Settles at once: the panel asks for the TPO bars only after the trade prints settle.
      ticks: vi.fn(() => Promise.reject(new Error("ticks off in this test"))),
    } satisfies OrderFlowGateway;
    const base = output();
    const market = marketGateway(async (input) =>
      input.barSize === "30 mins"
        ? new Promise<never>(() => undefined)
        : {
            ...base,
            request: {
              ...base.request,
              contractMonth: "202612",
              exchange: "CME",
              secType: "FUT",
              symbol: "ES",
            },
          }
    );
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        // The open-interest read stays pending, so the test reaches no network.
        openbb={{ macro: vi.fn(() => new Promise<never>(() => undefined)) }}
        optionsAnalytics={optionsGateway()}
        orderFlow={orderFlow}
      />
    );
    const panel = container.querySelector('[data-order-flow="ES"]');
    expect(panel).not.toBeNull();
    expect(panel?.querySelector("h2")?.textContent).toBe("Order flow");
    // Order flow is the default active bottom dock tab; Return analysis switches cleanly on click.
    expect(
      container
        .querySelector('[data-charts-dock-panel="order-flow"]')
        ?.hasAttribute("hidden")
    ).toBe(false);
    expect(
      container
        .querySelector('[data-charts-dock-panel="return-analysis"]')
        ?.hasAttribute("hidden")
    ).toBe(true);
    const returnTab = container.querySelector<HTMLButtonElement>(
      '[data-charts-dock-tab="return-analysis"]'
    );
    await act(async () => {
      returnTab?.click();
      return await flush();
    });
    expect(
      container
        .querySelector('[data-charts-dock-panel="return-analysis"]')
        ?.hasAttribute("hidden")
    ).toBe(false);
    const flowTab = container.querySelector<HTMLButtonElement>(
      '[data-charts-dock-tab="order-flow"]'
    );
    await act(async () => {
      flowTab?.click();
      return await flush();
    });
    // Lazy: the chart load does not fetch order flow.
    expect(orderFlow.ticks).not.toHaveBeenCalled();
    expect(market.bars).toHaveBeenCalledTimes(1);
    const load = [...(panel?.querySelectorAll("button") ?? [])].find(
      (node) => node.textContent === "Load order flow"
    );
    await act(async () => {
      load?.click();
      return await flush();
    });
    const instrument = {
      contractMonth: "202612",
      currency: "USD",
      exchange: "CME",
      secType: "FUT",
      symbol: "ES",
    };
    expect(orderFlow.ticks).toHaveBeenCalledWith({
      ...instrument,
      count: 500,
      quotes: true,
      useRTH: false,
    });
    expect(orderFlow.depth).toHaveBeenCalledWith({ ...instrument, rows: 10 });
    return expect(market.bars).toHaveBeenLastCalledWith({
      ...instrument,
      barSize: "30 mins",
      duration: "5 D",
      useRTH: true,
      whatToShow: "TRADES",
    });
  });

  it("shows the oRPC error code and message", async () => {
    const market = marketGateway(async () => {
      throw Object.assign(new Error("IBKR pacing: retry in 12 s"), {
        code: "PACED",
      });
    });
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    const alert = container.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("PACED");
    return expect(alert?.textContent).toContain("IBKR pacing: retry in 12 s");
  });

  it("names a missing as-of time and the fetch time instead of a dash", async () => {
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => ({ ...output(), asOf: null }))}
        optionsAnalytics={optionsGateway()}
      />
    );
    const asOf = container.querySelector("[data-as-of]");
    expect(asOf?.textContent).toBe("not reported by source");
    return expect(asOf?.getAttribute("title")).toBe(
      "IBKR Gateway sent no as-of time; fetched 2024-01-06 01:00 UTC"
    );
  });

  it.each([
    ["yesterday 14:00", "yesterday 14:00"],
    ["", "time not reported by source"],
  ])(
    "shows a fetch time %j that is not an ISO time as sent",
    async (fetchedAt, shown) => {
      const container = await mount(
        <ChartsWorkspace
          backtests={backtestsGateway()}
          jevVerdict={jevGateway()}
          marketData={marketGateway(async () => ({
            ...output(),
            asOf: null,
            fetchedAt,
          }))}
          optionsAnalytics={optionsGateway()}
        />
      );
      return expect(
        container.querySelector("[data-as-of]")?.getAttribute("title")
      ).toBe(`IBKR Gateway sent no as-of time; fetched ${shown}`);
    }
  );

  it("reports truncation to the renderer cap", async () => {
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output(4100))}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(chartProps.last?.["candles"]).toHaveLength(4096);
    return expect(container.textContent).toContain("last 4096 of 4100");
  });

  return it("overlays a selected backtest's trades and counts markers outside the range", async () => {
    const backtests = backtestsGateway();
    const container = await mount(
      <ChartsWorkspace
        backtests={backtests}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output())}
        optionsAnalytics={optionsGateway()}
      />
    );
    await change(select("Backtest trades"), "bt-1");
    expect(backtests.get).toHaveBeenCalledWith("bt-1");
    expect(chartProps.last?.["markers"]).toHaveLength(2);
    expect(
      container.querySelector("[data-marker-summary]")?.textContent
    ).toContain("2 shown");
    expect(
      container.querySelector("[data-marker-summary]")?.textContent
    ).toContain("2 outside");
    await change(select("Backtest trades"), "");
    return expect(chartProps.last?.["markers"]).toEqual([]);
  });
});

describe("ChartsWorkspace ?symbol= deep link", () => {
  it("loads the linked ticker and follows back/forward", async () => {
    window.history.replaceState(null, "", "/charts?symbol=nvda");
    const market = marketGateway(async () => output());
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ secType: "STK", symbol: "NVDA" })
    );
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Symbol"]')
        ?.value
    ).toBe("NVDA");
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith({ block: "start" });
    expect(scrolled.mock.contexts[0]).toBe(
      document.querySelector("[data-chart-results]")
    );

    window.history.pushState(null, "", "/charts?symbol=AAPL");
    await act(async () => {
      window.dispatchEvent(new PopStateEvent("popstate"));
      return await flush();
    });
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ symbol: "AAPL" })
    );
  });

  it("writes the submitted symbol to the URL once", async () => {
    window.history.replaceState(null, "", "/charts?symbol=SPY&x=1");
    const market = marketGateway(async () => output());
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    const length = window.history.length;
    await submit();
    expect(window.history.length).toBe(length);
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Symbol"]'
    );
    if (input === null) throw new Error("Missing Symbol");
    await change(input, "brk.b");
    await submit();
    expect(window.location.search).toBe("?symbol=BRK.B&x=1");
  });

  it("shows a clear message for an invalid ticker and loads the default", async () => {
    window.history.replaceState(null, "", "/charts?symbol=%3Cscript%3E");
    const market = marketGateway(async () => output());
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(container.querySelector("[data-link-error]")?.textContent).toBe(
      '"<script>" is not a valid ticker. Showing SPY.'
    );
    expect(scrolled).not.toHaveBeenCalled();
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ symbol: "SPY" })
    );
  });

  it("ignores back/forward to another route", async () => {
    window.history.replaceState(null, "", "/charts?symbol=NVDA");
    const market = marketGateway(async () => output());
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    const calls = market.bars.mock.calls.length;
    window.history.pushState(null, "", "/elsewhere?symbol=AAPL");
    await act(async () => {
      window.dispatchEvent(new PopStateEvent("popstate"));
      return await flush();
    });
    expect(market.bars).toHaveBeenCalledTimes(calls);
    expect(symbolInput().value).toBe("NVDA");
  });

  it("adds no URL entry for futures or tickers the server would reject", async () => {
    window.history.replaceState(null, "", "/charts?symbol=SPY");
    const market = marketGateway(async () => output());
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    const length = window.history.length;
    await change(symbolInput(), "bf-b");
    await submit();
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ secType: "STK", symbol: "BF-B" })
    );
    await change(select("Security type"), "FUT");
    await change(symbolInput(), "es");
    await submit();
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ secType: "FUT", symbol: "ES" })
    );
    expect(window.history.length).toBe(length);
    expect(window.location.search).toBe("?symbol=SPY");
  });

  it("cancels the pending scroll when the linked load fails", async () => {
    window.history.replaceState(null, "", "/charts?symbol=NVDA");
    const market = marketGateway(async (input) => {
      if (input.symbol === "NVDA") throw new Error("offline");
      return output();
    });
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(container.querySelector("[data-link-error]")).toBeNull();
    await change(symbolInput(), "spy");
    await submit();
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ symbol: "SPY" })
    );
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("cancels the pending scroll on a manual submit", async () => {
    window.history.replaceState(null, "", "/charts?symbol=NVDA");
    // The web tsconfig lib predates Promise.withResolvers.
    let release: (value: MarketBarsOutput) => void = () => undefined;
    const linked = new Promise<MarketBarsOutput>((resolve) => {
      release = resolve;
    });
    const market = marketGateway(async (input) =>
      input.symbol === "NVDA" ? await linked : output()
    );
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    // The button is disabled while loading; submit the form itself.
    await act(async () => {
      document
        .querySelector('form[aria-label="Bar request"]')
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
      return await flush();
    });
    await act(async () => {
      release(output());
      return await flush();
    });
    expect(market.bars).toHaveBeenCalledTimes(2);
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe("ChartsWorkspace intervals", () => {
  const intervalButton = (label: string): HTMLButtonElement => {
    const button = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-chart-toolbar] button"
      ),
    ].find((node) => node.textContent === label);
    if (button === undefined) throw new Error(`Missing interval ${label}`);
    return button;
  };
  const press = async (button: HTMLButtonElement) =>
    await act(async () => {
      button.click();
      return await flush();
    });

  it("loads ?interval= and merges daily bars into weekly candles", async () => {
    window.history.replaceState(null, "", "/charts?symbol=SPY&interval=1W");
    const market = marketGateway(async () => output(10));
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ barSize: "1 day", duration: "1 Y" })
    );
    // 2024-01-01 is a Monday: ten daily bars make two weeks.
    expect(chartProps.last?.["candles"]).toHaveLength(2);
    expect(intervalButton("1W").getAttribute("aria-pressed")).toBe("true");
  });

  it("switches the interval from the toolbar and keeps it in the URL", async () => {
    window.history.replaceState(null, "", "/charts?symbol=SPY");
    const market = marketGateway(async () => output());
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    await press(intervalButton("1h"));
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ barSize: "1 hour", duration: "1 M" })
    );
    expect(window.location.search).toBe("?symbol=SPY&interval=1h");
    expect(container.querySelector("h2")?.textContent).toBe("SPY · 1h");
    await press(intervalButton("1D"));
    expect(window.location.search).toBe("?symbol=SPY");
  });

  it("names a custom bar request and keeps 1W on a plain submit", async () => {
    const market = marketGateway(async () => output());
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    await change(select("Duration"), "6 M");
    await submit();
    expect(market.bars).toHaveBeenLastCalledWith(
      expect.objectContaining({ duration: "6 M" })
    );
    expect(container.querySelector("h2")?.textContent).toBe("SPY · 1 day");
    // Custom settings match no interval button, so none shows as pressed.
    expect(
      document.querySelectorAll(
        '[data-chart-toolbar] button[aria-pressed="true"]'
      )
    ).toHaveLength(0);
    expect(window.location.search).toBe("?symbol=SPY");
    await press(intervalButton("1W"));
    await submit();
    expect(container.querySelector("h2")?.textContent).toBe("SPY · 1W");
    expect(window.location.search).toBe("?symbol=SPY&interval=1W");
  });

  it("places trade markers over a whole merged week", async () => {
    window.history.replaceState(null, "", "/charts?symbol=SPY&interval=1W");
    const backtests: BacktestsGateway = {
      ...backtestsGateway(),
      get: vi.fn(
        async () =>
          ({
            backtest: {
              id: "bt-1",
              trades: [
                {
                  entry_px: 108,
                  entry_t: "2024-01-09",
                  exit_px: 109,
                  exit_t: "2024-01-10",
                  pnl: 1,
                  qty: 1,
                  side: "long",
                },
              ],
            },
            task: null,
          }) as unknown as BacktestGetOutput
      ),
    };
    const container = await mount(
      <ChartsWorkspace
        backtests={backtests}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output(10))}
        optionsAnalytics={optionsGateway()}
      />
    );
    await change(select("Backtest trades"), "bt-1");
    // Both fills fall in the week that starts 2024-01-08 (the last weekly candle).
    expect(
      container.querySelector("[data-marker-summary]")?.textContent
    ).toContain("2 shown · 0 outside");
  });
});

describe("ChartsWorkspace futures open interest", () => {
  const HINT =
    "Open interest is a daily figure. Choose the 1D interval to see it.";
  const esOutput = (barSize: MarketBarSize = "1 day"): MarketBarsOutput => {
    const base = output();
    return {
      ...base,
      contract: { ...base.contract, localSymbol: "ESZ6", secType: "CONTFUT" },
      request: {
        ...base.request,
        barSize,
        exchange: "CME",
        secType: "CONTFUT",
        symbol: "ES",
      },
    };
  };
  // Made-up figures for the candles 2024-01-01 to 2024-01-05; the last candle has no figure.
  const macroReply = (): OpenbbMacroOutput => ({
    from: "2023-12-22",
    series: [
      {
        firstDate: "2023-12-29",
        frequency: "daily",
        id: "CME_ES_OI",
        lastDate: "2024-01-04",
        name: "ES open interest (made-up)",
        pointCount: 5,
        points: [
          { date: "2023-12-29", value: 100 },
          { date: "2024-01-01", value: 110 },
          { date: "2024-01-02", value: 105 },
          { date: "2024-01-03", value: 120 },
          { date: "2024-01-04", value: 118 },
        ],
        source: "CME",
        unit: "contracts",
        updatedAt: new Date("2024-01-05T10:02:00Z"),
      },
    ],
  });
  const openbbGateway = (
    implementation: () => Promise<OpenbbMacroOutput> = async () => macroReply()
  ) =>
    ({ macro: vi.fn(implementation) }) satisfies Pick<OpenbbGateway, "macro">;
  const mountWith = async (
    bars: MarketBarsOutput,
    openbb: Pick<OpenbbGateway, "macro">
  ) =>
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => bars)}
        openbb={openbb}
        optionsAnalytics={optionsGateway()}
        orderFlow={{
          depth: vi.fn(() => new Promise<never>(() => undefined)),
          ticks: vi.fn(() => new Promise<never>(() => undefined)),
        }}
      />
    );
  const control = (container: HTMLElement) =>
    [...container.querySelectorAll("[data-chart-toolbar] label")]
      .find((label) => label.textContent === "Open interest")
      ?.querySelector("input") ?? null;
  // The hint id is generated: the checkbox names its hint with aria-describedby.
  const hintText = (container: HTMLElement): string | null => {
    const id = control(container)?.getAttribute("aria-describedby");
    return typeof id === "string"
      ? (document.getElementById(id)?.textContent ?? null)
      : null;
  };
  const toggle = async (input: HTMLInputElement | null) =>
    await act(async () => {
      input?.click();
      return await flush();
    });

  it("passes the control and the pane and renders the panel for ES daily bars", async () => {
    const openbb = openbbGateway();
    const container = await mountWith(esOutput(), openbb);
    expect(openbb.macro).toHaveBeenCalledTimes(1);
    expect(openbb.macro).toHaveBeenCalledWith("2023-12-22", ["CME_ES_OI"]);
    const input = control(container);
    expect(input?.checked).toBe(true);
    expect(input?.disabled).toBe(false);
    expect(hintText(container)).toBeNull();
    expect(container.textContent).not.toContain(HINT);
    expect(chartProps.last?.["seriesPane"]).toEqual({
      // The first candle (2024-01-01) gets no bar from the stored day before the loaded range.
      points: [
        { timestamp: (t0 + DAY) * 1000, value: -5 },
        { timestamp: (t0 + 2 * DAY) * 1000, value: 15 },
        { timestamp: (t0 + 3 * DAY) * 1000, value: -2 },
      ],
      precision: 0,
      title: "OI change",
    });
    const panel = container.querySelector('[data-futures-oi="ES"]');
    expect(panel).not.toBeNull();
    expect(
      container.querySelector('[data-charts-dock-tab="futures-oi"]')
    ).not.toBeNull();
    expect(panel?.textContent).toContain(
      "Open interest, ES futures, all contract months (CME, preliminary): 118 contracts on 2024-01-04, -2 against 2024-01-03."
    );
    expect(panel?.textContent).toContain(
      "Figures last written 2024-01-05 10:02 UTC."
    );
    expect(panel?.textContent).toContain(
      "1 loaded trading day after 2024-01-04 has no CME figure yet."
    );
    expect(panel?.querySelectorAll("tbody tr")).toHaveLength(4);
    expect(
      [...(panel?.querySelectorAll("tbody tr:last-child > *") ?? [])].map(
        (node) => node.textContent
      )
    ).toEqual(["2024-01-01", "110", "first loaded candle"]);
  });

  it("passes no control and reads nothing for SPY", async () => {
    const openbb = openbbGateway();
    const container = await mountWith(output(), openbb);
    expect(control(container)).toBeNull();
    expect(openbb.macro).not.toHaveBeenCalled();
    expect(chartProps.last?.["seriesPane"]).toBeNull();
    expect(container.querySelector("[data-futures-oi]")).toBeNull();
  });

  it("disables the control with the hint and draws no pane on 5-minute bars", async () => {
    const openbb = openbbGateway();
    const container = await mountWith(esOutput("5 mins"), openbb);
    const input = control(container);
    expect(input?.checked).toBe(true);
    expect(input?.disabled).toBe(true);
    expect(hintText(container)).toBe(HINT);
    expect(openbb.macro).not.toHaveBeenCalled();
    expect(chartProps.last?.["seriesPane"]).toBeNull();
    expect(container.querySelector("[data-futures-oi]")).toBeNull();
  });

  it("disables the control on weekly candles merged from daily bars", async () => {
    window.history.replaceState(null, "", "/charts?interval=1W");
    const openbb = openbbGateway();
    const container = await mountWith(esOutput(), openbb);
    expect(control(container)?.disabled).toBe(true);
    expect(hintText(container)).toBe(HINT);
    expect(openbb.macro).not.toHaveBeenCalled();
    expect(chartProps.last?.["seriesPane"]).toBeNull();
  });

  it("removes the pane and the panel when the control is unchecked and reuses the series", async () => {
    const openbb = openbbGateway();
    const container = await mountWith(esOutput(), openbb);
    await toggle(control(container));
    expect(control(container)?.checked).toBe(false);
    expect(chartProps.last?.["seriesPane"]).toBeNull();
    expect(container.querySelector("[data-futures-oi]")).toBeNull();
    await toggle(control(container));
    expect(chartProps.last?.["seriesPane"]).toMatchObject({
      title: "OI change",
    });
    expect(container.querySelector("[data-futures-oi]")).not.toBeNull();
    expect(openbb.macro).toHaveBeenCalledTimes(1);
  });

  it("ends the pane, the text and the table at the bar replay position", async () => {
    const openbb = openbbGateway();
    const container = await mountWith(esOutput(), openbb);
    const press = async (label: string) =>
      await act(async () => {
        [...container.querySelectorAll("button")]
          .find((node) => node.textContent?.trim() === label)
          ?.click();
        return await flush();
      });
    // The replay starts at the middle candle (2024-01-03); one step back shows 2 candles.
    await press("Start bar replay");
    await press("Step back");
    expect(chartProps.last?.["candles"]).toHaveLength(2);
    expect(chartProps.last?.["seriesPane"]).toEqual({
      points: [{ timestamp: (t0 + DAY) * 1000, value: -5 }],
      precision: 0,
      title: "OI change",
    });
    const panel = container.querySelector('[data-futures-oi="ES"]');
    expect(panel?.querySelector("[data-futures-oi-newest]")?.textContent).toBe(
      "Open interest, ES futures, all contract months (CME, preliminary): 105 contracts on 2024-01-02, -5 against 2024-01-01."
    );
    expect(
      [...(panel?.querySelectorAll("tbody tr") ?? [])].map(
        (row) => row.firstElementChild?.textContent
      )
    ).toEqual(["2024-01-02", "2024-01-01"]);
    // The stored figures after the replay position are not listed and not counted as missing.
    expect(panel?.textContent).not.toContain("2024-01-03");
    expect(panel?.textContent).not.toContain("has no CME figure yet");
    // The replay cuts only the end of the candles, so the series is not read again.
    expect(openbb.macro).toHaveBeenCalledTimes(1);
  });

  it("shows the error text and still renders the chart when the read is rejected", async () => {
    const openbb = openbbGateway(() => Promise.reject(new Error("read off")));
    const container = await mountWith(esOutput(), openbb);
    expect(
      container.querySelector('[data-futures-oi] [role="alert"]')?.textContent
    ).toBe("Open interest could not be read. The price chart is not affected.");
    expect(chartProps.last?.["candles"]).toHaveLength(5);
    expect(chartProps.last?.["seriesPane"]).toBeNull();
    expect(control(container)?.checked).toBe(true);
  });

  it("makes no read and renders no panel when no bars are returned", async () => {
    const openbb = openbbGateway();
    const container = await mountWith(
      { ...esOutput(), bars: [], count: 0 },
      openbb
    );
    expect(control(container)?.disabled).toBe(false);
    expect(openbb.macro).not.toHaveBeenCalled();
    expect(container.querySelector("[data-futures-oi]")).toBeNull();
  });
});

describe("ChartsWorkspace order-flow marks", () => {
  it("loads stored flow_events onto the price chart, combines with trade markers, and toggles off/on", async () => {
    const flowEvents: FlowEventsGateway = {
      events: vi.fn(async () => ({
        events: [
          {
            at: "2024-01-02T15:00:00.000Z",
            detail: "1 stacked buy imbalance (≥3:1 on ≥3 levels)",
            direction: "bullish" as const,
            kind: "stacked_imbalance" as const,
            premium: null,
            price: 101.2,
            size: null,
          },
          {
            at: "2024-01-03T15:00:00.000Z",
            detail: "Buying absorbed: delta +500 of 900",
            direction: "bearish" as const,
            kind: "absorption" as const,
            premium: null,
            price: 103.8,
            size: 900,
          },
        ],
        from: "2024-01-01T00:00:00.000Z",
        schemaVersion: "flow-events.v1" as const,
        symbol: "SPY" as const,
        to: "2024-01-06T00:00:00.000Z",
        truncated: false,
      })),
    };
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={flowEvents}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output())}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(flowEvents.events).toHaveBeenCalledWith(
      expect.objectContaining({
        kinds: ["stacked_imbalance", "absorption"],
        symbol: "SPY",
      })
    );
    expect(
      container.querySelector("[data-flow-marks-summary]")?.textContent
    ).toContain("▲ SI buy: 1");
    expect(
      container.querySelector("[data-flow-marks-summary]")?.textContent
    ).toContain("◆ ABS bearish: 1");
    const markers = chartProps.last?.["markers"] as {
      text: string;
      shape?: string;
      tone?: string;
    }[];
    expect(markers).toEqual([
      expect.objectContaining({ shape: "arrow", text: "SI", tone: "bullish" }),
      expect.objectContaining({
        shape: "diamond",
        text: "ABS",
        tone: "bearish",
      }),
    ]);

    const toggle = container.querySelector<HTMLInputElement>(
      "[data-flow-marks-toggle]"
    );
    expect(toggle?.checked).toBe(true);
    await act(async () => {
      toggle?.click();
      await flush();
    });
    expect(container.querySelector("[data-flow-marks-summary]")).toBeNull();
    expect(chartProps.last?.["markers"]).toEqual([]);
  });

  it("reports unsupported symbols without calling flow.events and handles forbidden/error responses", async () => {
    const flowEvents: FlowEventsGateway = {
      events: vi.fn(async () => {
        throw Object.assign(new Error("Operator access required"), {
          code: "FORBIDDEN",
          status: 403,
        });
      }),
    };
    const nvda = output();
    const container = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={flowEvents}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async (input) => ({
          ...nvda,
          contract: { ...nvda.contract, localSymbol: input.symbol },
          request: { ...nvda.request, symbol: input.symbol },
        }))}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(
      container.querySelector('[data-flow-marks-status="forbidden"]')
    ).not.toBeNull();

    await change(symbolInput(), "NVDA");
    await submit();
    expect(
      container.querySelector('[data-flow-marks-status="unsupported"]')
        ?.textContent
    ).toContain("NVDA");
    // Called only for SPY, never for NVDA.
    expect(flowEvents.events).toHaveBeenCalledTimes(1);

    const failingGateway: FlowEventsGateway = {
      events: vi.fn(async () => {
        throw new Error("flow db down");
      }),
    };
    const host = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={failingGateway}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output())}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(
      host.querySelector('[data-flow-marks-status="error"]')?.textContent
    ).toContain("Request failed. Retry.");
  });

  it("does not overlay futures flow_events when ES is loaded as an equity (STK)", async () => {
    const flowEventsGateway: FlowEventsGateway = {
      events: vi.fn(async () => ({
        events: [],
        from: "2024-01-01T00:00:00.000Z",
        schemaVersion: "flow-events.v1" as const,
        symbol: "ES" as const,
        to: "2024-01-06T00:00:00.000Z",
        truncated: false,
      })),
    };
    const base = output();
    const esStock: MarketBarsOutput = {
      ...base,
      contract: { ...base.contract, localSymbol: "ES", secType: "STK" },
      request: { ...base.request, secType: "STK", symbol: "ES" },
    };
    const host = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={flowEventsGateway}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => esStock)}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(flowEventsGateway.events).not.toHaveBeenCalled();
    expect(
      host.querySelector('[data-flow-marks-status="unsupported"]')?.textContent
    ).toContain("ES STK");
  });

  it("ignores stale out-of-order flow.events responses after switching symbols", async () => {
    let resolveSpy!: (value: FlowEventsOutput) => void;
    const flowEventsGateway: FlowEventsGateway = {
      events: vi.fn((input): Promise<FlowEventsOutput> => {
        if (input.symbol === "SPY") {
          return new Promise<FlowEventsOutput>((resolve) => {
            resolveSpy = resolve;
          });
        }
        return Promise.resolve({
          events: [
            {
              at: "2024-01-03T15:00:00.000Z",
              detail: "QQQ stacked sell imbalance",
              direction: "bearish" as const,
              kind: "stacked_imbalance" as const,
              premium: null,
              price: 400,
              size: null,
            },
          ],
          from: input.from,
          schemaVersion: "flow-events.v1" as const,
          symbol: "QQQ" as const,
          to: input.to,
          truncated: false,
        });
      }),
    };
    const market = marketGateway(async (input) => {
      const base = output();
      return {
        ...base,
        contract: { ...base.contract, localSymbol: input.symbol },
        request: { ...base.request, symbol: input.symbol },
      };
    });
    const host = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={flowEventsGateway}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(
      host.querySelector('[data-flow-marks-status="loading"]')
    ).not.toBeNull();
    await change(symbolInput(), "QQQ");
    await submit();
    expect(
      host.querySelector("[data-flow-marks-summary]")?.textContent
    ).toContain("▼ SI sell: 1");

    // Resolve the older SPY request after QQQ already settled; QQQ summary must stay intact.
    await act(async () => {
      resolveSpy({
        events: [
          {
            at: "2024-01-02T15:00:00.000Z",
            detail: "Stale SPY stacked buy",
            direction: "bullish",
            kind: "stacked_imbalance",
            premium: null,
            price: 590,
            size: null,
          },
        ],
        from: "2024-01-01T00:00:00.000Z",
        schemaVersion: "flow-events.v1",
        symbol: "SPY",
        to: "2024-01-06T00:00:00.000Z",
        truncated: false,
      });
      await flush();
    });
    const summaryText =
      host.querySelector("[data-flow-marks-summary]")?.textContent ?? "";
    expect(summaryText).toContain("▼ SI sell: 1");
    expect(summaryText).toContain("▲ SI buy: 0");
  });

  it("mounts IvRankHistoryPanel with the supplied openbb gateway for USD stocks", async () => {
    window.history.replaceState(null, "", "/charts?symbol=SPY");
    const ivHistory = vi.fn(async () => ({
      asOf: null,
      basis: null,
      latest: null,
      minSessions: 252 as const,
      own: {
        asOf: null,
        ivPercentile: null,
        ivRank: null,
        latestValue: null,
        minSessions: 252 as const,
        reason: "No ATM IV sessions stored",
        sessions: 0,
        windowSessions: 252 as const,
      },
      points: [],
      proxy: null,
      proxyIndex: null,
      reason: "Own ATM IV: No ATM IV sessions stored",
      requestedSessions: 252 as const,
      symbol: "SPY",
      unit: null,
      windowSessions: 252 as const,
    }));
    const market = marketGateway(async () => output());
    const host = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        ivHistory={{ ivHistory }}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(ivHistory).toHaveBeenCalledWith("SPY", 252);
    expect(host.querySelector('[data-iv-history="SPY"]')).not.toBeNull();
  });

  it("toggles expected move bands on a US equity chart and passes the cone to MarketBarsChart", async () => {
    const fakeChain = createFakeOptionsChainGateway();
    const expectedMove = vi.fn(fakeChain.expectedMove);
    const market = marketGateway(async () => output());
    const host = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
        optionsChain={{ expectedMove }}
      />
    );
    const toggle = host.querySelector<HTMLInputElement>(
      "[data-expected-move-toggle]"
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.checked).toBe(false);
    expect(expectedMove).not.toHaveBeenCalled();

    await act(async () => {
      toggle?.click();
      await flush();
    });
    expect(expectedMove).toHaveBeenCalledWith({ symbol: "SPY" });
    expect(host.querySelector("[data-expected-move-bar]")).not.toBeNull();
    expect(chartProps.last?.["expectedMove"]).not.toBeNull();
  });

  it("passes QuantData gamma levels from OptionsAnalyticsPanel to MarketBarsChart and toggles them off", async () => {
    const market = marketGateway(async () => output());
    const analytics: OptionsAnalyticsGateway = {
      greekHeatmap: vi.fn(() => new Promise<never>(() => undefined)),
      snapshot: vi.fn(async () => ({
        context: {
          dealerSignAssumption: "dealers long calls, short puts" as const,
          expiry: {
            monthlyOpexDays: 10,
            nextExpiry: "2026-11-27",
            nextExpiryDte: 2,
            nextMonthlyOpex: "2026-12-18",
          },
          factors: [],
          flow: {
            bearishPremium: 0,
            bias: "balanced" as const,
            bullishPremium: 0,
            newestTradeAt: null,
            weekShare: null,
            zeroDteShare: null,
          },
          greeks: {
            netCharm: null,
            netDex: null,
            netLambda: null,
            netVanna: null,
          },
          iv: { backIv: null, frontIv: null, regime: "no_term_data" as const },
          levels: {
            callWall: 615,
            callWallMoves: 1.5,
            dailyMove: 6,
            flip: 602.5,
            flipMoves: -0.4,
            kingNode: 615,
            putWall: 590,
            putWallMoves: -2.5,
          },
          profile: [],
          regime: "positive" as const,
          session: "midday" as const,
        },
        exposure: {
          gexExpiry: "2026-11-27",
          maxPain: 600,
          message: null,
          status: "ok" as const,
          strikes: [],
          totalCallGex: 1.4e9,
          totalGex: 1e9,
          totalPutGex: -4e8,
        },
        flow: {
          buckets: [],
          callPremium: 0,
          events: [],
          hours: 24,
          message: null,
          putPremium: 0,
          status: "empty" as const,
        },
        notes: [],
        rateLimited: false,
        receivedAt: "2026-11-25T15:30:00Z",
        retryAfterSeconds: null,
        source: "quantdata" as const,
        spot: 605,
        strikeProfiles: {
          flow: {
            complete: true,
            newestTradeAt: null,
            offLadderTrades: 0,
            oldestTradeAt: null,
            source: "quantdata_page" as const,
            trades: 0,
          },
          strikes: [],
        },
        symbol: "SPY",
        volatility: {
          arbitrage: {
            checked: 0,
            flagged: [],
            flaggedCount: 0,
            hiddenSkew: [],
            hiddenSurface: [],
            hiddenTerm: [],
          },
          message: null,
          skew: [],
          status: "empty" as const,
          surface: { moneyness: [], rows: [] },
          termStructure: [],
        },
      })),
    };
    const host = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={analytics}
      />
    );
    const toggle = host.querySelector<HTMLInputElement>(
      "[data-gamma-levels-toggle]"
    );
    expect(toggle?.checked).toBe(true);
    expect(analytics.snapshot).toHaveBeenCalledTimes(1);
    expect(
      host.querySelector('[data-gamma-levels-status="ready"]')
    ).not.toBeNull();
    expect(chartProps.last?.["gammaLevels"]).toMatchObject({
      callWall: 615,
      flip: 602.5,
      kingNode: 615,
      maxPain: 600,
      putWall: 590,
      source: "optionsAnalytics",
      symbol: "SPY",
    });

    await act(async () => {
      toggle?.click();
      await flush();
    });
    expect(toggle?.checked).toBe(false);
    expect(chartProps.last?.["gammaLevels"]).toBeNull();
    expect(host.querySelector("[data-gamma-levels-bar]")).toBeNull();
  });

  it("opens the Trade (Paper) drawer and loads a replay option setup into the paper ticket", async () => {
    const paperOrders = {
      cancel: vi.fn(),
      comboPreview: vi.fn(),
      comboSubmit: vi.fn(),
      fill: vi.fn(),
      preview: vi.fn(),
      reset: vi.fn(),
      status: vi.fn(async () => ({
        account: {
          buyingPower: 100_000,
          cash: 100_000,
          identity: "paper" as const,
          netLiquidation: 100_000,
          openPositionValue: 0,
          realizedPnl: 0,
          reservedCollateral: 0,
          resetCount: 0,
          startingCash: 100_000,
          valuationNote: "Marked at entry · no live IBKR option feed",
        },
        fills: [],
        identity: "paper" as const,
        orders: [],
        positions: [],
      })),
      submit: vi.fn(),
    };
    const market = marketGateway(async () => output());
    const host = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={market}
        optionsAnalytics={optionsGateway()}
        paperOrders={paperOrders}
      />
    );
    const tradeBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Trade (Paper)")
    );
    expect(tradeBtn).toBeDefined();
    await act(async () => {
      tradeBtn?.click();
      await flush();
    });
    expect(host.querySelector("[data-chart-paper-drawer]")).not.toBeNull();
    expect(paperOrders.status).toHaveBeenCalled();

    // Close drawer, start bar replay, verify ReplayTradingPanel appears and Load into Paper ticket opens drawer
    await act(async () => {
      tradeBtn?.click();
      await flush();
    });
    expect(host.querySelector("[data-chart-paper-drawer]")).toBeNull();

    const startReplay = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Start bar replay")
    );
    await act(async () => {
      startReplay?.click();
      await flush();
    });
    expect(host.querySelector('[data-replay-trading="active"]')).not.toBeNull();

    const loadBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Load into Paper ticket")
    );
    await act(async () => {
      loadBtn?.click();
      await flush();
    });
    expect(host.querySelector("[data-chart-paper-drawer]")).not.toBeNull();
  });

  it("loads a CONTFUT deep link with exchange and preserves secType/exchange in URL", async () => {
    window.history.replaceState(
      null,
      "",
      "/charts?symbol=YM&secType=CONTFUT&exchange=CBOT"
    );
    const market = marketGateway(async () => output());
    await mount(<ChartsWorkspace marketData={market} />);
    expect(market.bars).toHaveBeenCalledWith(
      expect.objectContaining({
        exchange: "CBOT",
        secType: "CONTFUT",
        symbol: "YM",
      })
    );
    expect(window.location.search).toContain("symbol=YM");
    expect(window.location.search).toContain("secType=CONTFUT");
    expect(window.location.search).toContain("exchange=CBOT");
  });

  it("defaults CONTFUT deep link without exchange to CME", async () => {
    window.history.replaceState(null, "", "/charts?symbol=ES&secType=CONTFUT");
    const market = marketGateway(async () => output());
    await mount(<ChartsWorkspace marketData={market} />);
    expect(market.bars).toHaveBeenCalledWith(
      expect.objectContaining({
        exchange: "CME",
        secType: "CONTFUT",
        symbol: "ES",
      })
    );
  });
});

describe("ChartsWorkspace loads that settle after the page is gone", () => {
  // Unmounts every mounted page, then settles the loads as after the jsdom
  // teardown: there is no usable `window`. React reads `window.event` in a
  // state update made outside a React event, so a late update throws and
  // rejects its load with nobody to catch it. Returns the unhandled rejections.
  const settleAfterTeardown = async (
    settlers: readonly (() => void)[]
  ): Promise<unknown[]> => {
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", record);
    const page = window;
    vi.stubGlobal("window", undefined);
    try {
      for (const settle of settlers) settle();
      // Node reports an unhandled rejection after the microtask queue drains.
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    } finally {
      // Puts back only `window`: the file keeps its `fetch` stub.
      vi.stubGlobal("window", page);
      process.off("unhandledRejection", record);
    }
    return unhandled;
  };
  // One load that succeeds late and one that fails late.
  const lateLoads = <T,>(value: T) => {
    // Executor form: the web TypeScript lib has no Promise.withResolvers.
    const settlers: (() => void)[] = [];
    const loads = [
      new Promise<T>((resolve) => {
        settlers.push(() => resolve(value));
      }),
      new Promise<T>((_resolve, reject) => {
        settlers.push(() => reject({ code: "STORAGE_ERROR" }));
      }),
    ];
    return { loads, settlers };
  };
  const workspace = (
    overrides: Partial<{
      backtests: BacktestsGateway;
      marketData: MarketDataGateway;
    }>
  ) => (
    <ChartsWorkspace
      backtests={overrides.backtests ?? backtestsGateway()}
      flowEvents={pendingFlowEventsGateway()}
      jevVerdict={jevGateway()}
      marketData={overrides.marketData ?? marketGateway(async () => output())}
      optionsAnalytics={optionsGateway()}
    />
  );

  it("sends the requests of the default gateways to the file's fetch stub", async () => {
    offline.mockClear();
    await mount(
      <ChartsWorkspace marketData={marketGateway(async () => output())} />
    );
    // At least the backtest list request; none reaches the network.
    expect(offline).toHaveBeenCalled();
  });

  it("shows the bars and backtest list it loads once under StrictMode", async () => {
    // StrictMode runs each effect's setup, cleanup and setup again: the loads
    // still run once, and their results still show.
    const market = marketGateway(async () => output());
    const backtests = backtestsGateway();
    const container = await mount(
      <StrictMode>{workspace({ backtests, marketData: market })}</StrictMode>
    );
    expect(market.bars).toHaveBeenCalledOnce();
    expect(backtests.list).toHaveBeenCalledOnce();
    expect(container.querySelector("[data-bar-count]")?.textContent).toContain(
      "5"
    );
    expect(
      (await selectOptions("Backtest trades")).map((option) => option.value)
    ).toEqual(["", "bt-1"]);
  });

  it.each([
    [{ code: "FORBIDDEN" }, "Operator access required"],
    [
      { code: "STORAGE_ERROR", message: "database did not answer" },
      "Storage error (503): database did not answer",
    ],
  ])(
    "shows a backtest list failure in place of the picker (%o)",
    async (error, text) => {
      const container = await mount(
        workspace({
          backtests: {
            ...backtestsGateway(),
            list: vi.fn(() => Promise.reject(error)),
          },
        })
      );
      expect(
        container.querySelector(
          '[role="combobox"][aria-label="Backtest trades"]'
        )
      ).toBeNull();
      // Exact text: the error branch would print "Operator access required."
      expect(
        [...container.querySelectorAll('[role="status"]')].map(
          (node) => node.textContent
        )
      ).toContain(text);
    }
  );

  it("ignores a backtest list load that settles after unmount", async () => {
    const { loads, settlers } = lateLoads<BacktestResultSummaryOutput[]>([]);
    for (const list of loads)
      await mount(
        workspace({
          backtests: { ...backtestsGateway(), list: vi.fn(() => list) },
        })
      );
    expect(await settleAfterTeardown(settlers)).toEqual([]);
  });

  it("ignores a bars load that settles after unmount", async () => {
    const { loads, settlers } = lateLoads(output());
    for (const bars of loads)
      await mount(workspace({ marketData: { bars: vi.fn(() => bars) } }));
    expect(await settleAfterTeardown(settlers)).toEqual([]);
  });

  it("ignores a backtest trades load that settles after unmount", async () => {
    const { loads, settlers } = lateLoads(await backtestsGateway().get("bt-1"));
    for (const detail of loads) {
      const container = await mount(
        workspace({
          backtests: { ...backtestsGateway(), get: vi.fn(() => detail) },
        })
      );
      const picker = container.querySelector<HTMLButtonElement>(
        '[role="combobox"][aria-label="Backtest trades"]'
      );
      if (picker === null) throw new Error("Missing Backtest trades");
      await change(picker, "bt-1");
      expect(picker.getAttribute("data-value")).toBe("bt-1");
    }
    expect(await settleAfterTeardown(settlers)).toEqual([]);
  });

  it("supports keyboard navigation and matching aria-controls on the bottom dock tablist", async () => {
    const container = await mount(workspace({}));
    const tabs = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[data-charts-dock] [role="tab"]'
      ),
    ];
    expect(tabs.length).toBeGreaterThanOrEqual(2);
    const firstTab = tabs[0];
    const secondTab = tabs[1];
    if (firstTab === undefined || secondTab === undefined)
      throw new Error("Missing dock tabs");
    const firstPanelId = firstTab.getAttribute("aria-controls");
    expect(firstPanelId).toBeTruthy();
    expect(
      container
        .querySelector(`#${firstPanelId}`)
        ?.getAttribute("aria-labelledby")
    ).toBe(firstTab.id);

    await act(async () => {
      firstTab.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "a" })
      );
    });
    expect(firstTab.getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      firstTab.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })
      );
    });
    expect(secondTab.getAttribute("aria-selected")).toBe("true");
  });

  it("renders AnchoredVwapBar with FINRA short interest on STK (ready + error) and skips FINRA fetch on FUT", async () => {
    const shortsOk = vi.fn(async () => ({
      from: "2026-08-01",
      ftd: [],
      otcWeekly: [],
      shortInterest: [
        {
          avgDailyVolume: 2_000_000,
          daysToCover: 3.5,
          previousShortInterest: 9_000_000,
          settlementDate: "2026-10-15",
          shortInterest: 10_000_000,
          symbol: "SPY",
        },
      ],
      shortVolume: [],
      symbol: "SPY",
    }));
    const okContainer = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output())}
        openbb={{
          macro: vi.fn(async () => ({ asOf: null, from: "", series: [] })),
          shorts: shortsOk,
        }}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(shortsOk).toHaveBeenCalledWith("SPY", 120);
    expect(
      okContainer.querySelector("[data-avwap-finra]")?.textContent
    ).toContain("10.00M shs (3.50d DTC)");

    const shortsErr = vi.fn(async () => {
      throw new Error("FINRA offline");
    });
    const errContainer = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output())}
        openbb={{
          macro: vi.fn(async () => ({ asOf: null, from: "", series: [] })),
          shorts: shortsErr,
        }}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(
      errContainer.querySelector("[data-avwap-finra]")?.textContent
    ).toContain("FINRA short interest failed to load");

    const shortsFut = vi.fn();
    const baseOut = output();
    const futContainer = await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => ({
          ...baseOut,
          request: {
            ...baseOut.request,
            exchange: "CME",
            secType: "FUT",
            symbol: "ES",
          },
        }))}
        openbb={{
          macro: vi.fn(async () => ({ asOf: null, from: "", series: [] })),
          shorts: shortsFut,
        }}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(shortsFut).not.toHaveBeenCalled();
    expect(
      futContainer.querySelector("[data-avwap-finra]")?.textContent
    ).toContain("not applicable (non-equity)");
  });

  it("wires lazy IBKR tick loading into MarketBarsChart for non-CASH instruments", async () => {
    const ticks = vi.fn().mockRejectedValue(new Error("paced"));
    await mount(
      <ChartsWorkspace
        backtests={backtestsGateway()}
        flowEvents={pendingFlowEventsGateway()}
        jevVerdict={jevGateway()}
        marketData={marketGateway(async () => output())}
        optionsAnalytics={optionsGateway()}
        orderFlow={{ depth: vi.fn(), ticks }}
      />
    );
    const props = chartProps.last as { onLoadTicks?: () => void } | undefined;
    expect(props?.onLoadTicks).toBeTypeOf("function");
    await act(async () => {
      props?.onLoadTicks?.();
    });
    expect(ticks).toHaveBeenCalledTimes(1);
  });

  it("skips operator backtests list and hides JEV verdict and Trade (Paper) in guestMode", async () => {
    const backtests = backtestsGateway();
    const jev = jevGateway();
    const container = await mount(
      <ChartsWorkspace
        backtests={backtests}
        flowEvents={pendingFlowEventsGateway()}
        guestMode
        jevVerdict={jev}
        marketData={marketGateway(async () => output())}
        optionsAnalytics={optionsGateway()}
      />
    );
    expect(backtests.list).not.toHaveBeenCalled();
    expect(container.querySelector("#charts-dock-tab-jev-verdict")).toBeNull();
    expect(container.textContent).not.toContain("Trade (Paper)");
    expect(container.textContent).not.toContain("Backtest trades");
  });
});
