import type { Page, Route } from "@playwright/test";

import { E2E_IDENTITIES, expect, signInAs, test } from "./fixtures.ts";
import { resetDatabase } from "./helpers/database.ts";
import {
  EMPTY_GEX_CONTEXT,
  EMPTY_GREEK_HEATMAP,
} from "./helpers/options-snapshot.ts";

// /charts indicator overlays. The IBKR history service is not reachable in a
// browser run, so the bars RPC is answered with clearly fictional bars.
// Display only: no order path exists on this page.

const DAY_SECONDS = 86_400;
const START_SECONDS = Date.UTC(2024, 0, 1) / 1000;

const syntheticBars = (size: number) =>
  Array.from({ length: size }, (_, index) => {
    const close = 100 + 10 * Math.sin(index / 6) + index * 0.1;
    return {
      c: close,
      h: close + 1.2,
      l: close - 1.4,
      o: close - 0.3,
      t: START_SECONDS + index * DAY_SECONDS,
      v: 1000 + ((index * 37) % 400),
    };
  });

const barsResponse = () => {
  const bars = syntheticBars(160);
  const last = bars.at(-1);
  return {
    asOf: last === undefined ? null : new Date(last.t * 1000).toISOString(),
    bars,
    cache: { ageSeconds: 0, hit: false, stale: false, ttlSeconds: 60 },
    contract: {
      conId: 1,
      currency: "USD",
      exchange: "SMART",
      lastTradeDateOrContractMonth: null,
      localSymbol: "SPY",
      longName: "Synthetic E2E bars (fictional)",
      matches: 1,
      multiplier: null,
      secType: "STK",
      timeZoneId: "UTC",
    },
    count: bars.length,
    fetchedAt: "2024-06-09T00:00:00Z",
    receivedAt: "2024-06-09T00:00:01Z",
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
  };
};

const fulfillBars = async (route: Route) =>
  await route.fulfill({
    body: JSON.stringify({ json: barsResponse() }),
    contentType: "application/json",
    status: 200,
  });

// The STK chart also mounts the QuantData options panel. CI has no QuantData
// key, so its snapshot RPC gets a fictional, empty (but schema-valid) answer.
const emptySection = { message: null, status: "empty" } as const;
const fulfillOptionsSnapshot = async (route: Route) =>
  await route.fulfill({
    body: JSON.stringify({
      json: {
        context: EMPTY_GEX_CONTEXT,
        exposure: {
          ...emptySection,
          gexExpiry: null,
          maxPain: null,
          strikes: [],
          totalGex: null,
        },
        flow: {
          ...emptySection,
          buckets: [],
          callPremium: 0,
          events: [],
          hours: 24,
          putPremium: 0,
        },
        notes: [],
        rateLimited: false,
        receivedAt: "2024-06-09T00:00:01Z",
        retryAfterSeconds: null,
        source: "quantdata",
        spot: null,
        strikeProfiles: {
          flow: {
            complete: true,
            newestTradeAt: null,
            offLadderTrades: 0,
            oldestTradeAt: null,
            source: "quantdata_page",
            trades: 0,
          },
          strikes: [],
        },
        symbol: "SPY",
        volatility: {
          ...emptySection,
          skew: [],
          surface: { moneyness: [], rows: [] },
          termStructure: [],
        },
      },
    }),
    contentType: "application/json",
    status: 200,
  });
const fulfillGreekHeatmap = async (route: Route) =>
  await route.fulfill({
    body: JSON.stringify({ json: EMPTY_GREEK_HEATMAP }),
    contentType: "application/json",
    status: 200,
  });

const chartCanvases = (page: Page) =>
  page.locator("[data-chart-canvas] canvas");

test.beforeAll(() => resetDatabase());

test("Overlay and Study menus add and remove Vertex chart studies", async ({
  page,
}, testInfo) => {
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ height: 1100, width: 1440 });
  await page.route("**/api/orpc/marketData/bars", fulfillBars);
  await page.route(
    "**/api/orpc/optionsAnalytics/snapshot",
    fulfillOptionsSnapshot
  );
  await page.route(
    "**/api/orpc/optionsAnalytics/greekHeatmap**",
    fulfillGreekHeatmap
  );
  await page.goto("/charts");

  // Signal-chart menus: Overlay (price) and Study (panes below the price).
  const menu = async (label: "Overlay" | "Study") => {
    const trigger = page.locator(`[data-chart-menu="${label}"]`);
    if ((await trigger.getAttribute("aria-expanded")) !== "true")
      await trigger.click();
    return page.getByRole("group", { name: `${label} indicators` });
  };
  await expect(chartCanvases(page).first()).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-charts-dock-tab="options-analytics"]').click();
  const options = page.locator('[data-options-analytics="SPY"]');
  await expect(options).toBeVisible();
  // The mocked snapshot reached the panel: three empty sections, no error.
  await expect(options.locator('[data-section-status="empty"]')).toHaveCount(3);
  await expect(options.locator("[data-error-code]")).toHaveCount(0);
  // The default MACD pane is removed first so the baseline has no study panes.
  await (await menu("Study"))
    .getByRole("checkbox", { name: "MACD 12, 26, 9" })
    .uncheck();
  const baseline = await chartCanvases(page).count();
  const candlePane = chartCanvases(page).first();
  const before = await candlePane.screenshot();

  // Candle-pane overlays draw on existing canvases (their pixels change);
  // pane studies add panes.
  for (const label of [
    "Bollinger 20, 2",
    "VWAP 1σ, 2σ",
    "Parabolic SAR",
    "SMMA 20",
    "LWMA 20",
  ])
    await (await menu("Overlay"))
      .getByRole("checkbox", { name: label })
      .check();
  await expect(chartCanvases(page)).toHaveCount(baseline);
  await expect
    .poll(async () => (await candlePane.screenshot()).equals(before))
    .toBe(false);

  for (const label of [
    "ATR 14",
    "MACD 12, 26, 9",
    "Stochastic 14, 3, 3",
    "ADX 14",
    "RVOL at time 20",
  ])
    await (await menu("Study")).getByRole("checkbox", { name: label }).check();
  await expect
    .poll(async () => await chartCanvases(page).count())
    .toBeGreaterThan(baseline);
  const withPanes = await chartCanvases(page).count();
  expect((withPanes - baseline) % 5).toBe(0);
  // The chart grows per pane study, so the candle pane keeps a usable height.
  const candleBox = await candlePane.boundingBox();
  expect(candleBox?.height ?? 0).toBeGreaterThan(200);

  const screenshot = testInfo.outputPath("charts-indicators-dark.png");
  await page.locator("main").screenshot({ path: screenshot });
  await testInfo.attach("charts-indicators-dark", {
    contentType: "image/png",
    path: screenshot,
  });

  for (const label of [
    "ATR 14",
    "MACD 12, 26, 9",
    "Stochastic 14, 3, 3",
    "ADX 14",
    "RVOL at time 20",
  ])
    await (await menu("Study"))
      .getByRole("checkbox", { name: label })
      .uncheck();
  await expect(chartCanvases(page)).toHaveCount(baseline);
  await expect(
    (await menu("Overlay")).getByRole("checkbox", { name: "Bollinger 20, 2" })
  ).toBeChecked();
});
