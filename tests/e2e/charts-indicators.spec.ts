import type { Page, Route } from "@playwright/test";

import { E2E_IDENTITIES, expect, signInAs, test } from "./fixtures.ts";
import { resetDatabase } from "./helpers/database.ts";
import { captureMockEvidence } from "./helpers/evidence.ts";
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

// Seeded random walk: swings, gaps and ranges for the structure studies.
const randomWalkBars = (size: number) => {
  let state = 11;
  const random = () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  let close = 100;
  return Array.from({ length: size }, (_, index) => {
    const open = close;
    close += (random() + random() + random() - 1.5) * 3;
    return {
      c: close,
      h: Math.max(open, close) + random(),
      l: Math.min(open, close) - random(),
      o: open,
      t: START_SECONDS + index * DAY_SECONDS,
      v: 500 + Math.round(random() * 1500),
    };
  });
};

const barsResponse = (bars: ReturnType<typeof syntheticBars>) => {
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

const fulfillBars =
  (bars: ReturnType<typeof syntheticBars>) => async (route: Route) =>
    await route.fulfill({
      body: JSON.stringify({ json: barsResponse(bars) }),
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
          arbitrage: {
            checked: 0,
            flagged: [],
            flaggedCount: 0,
            hiddenSkew: [],
            hiddenSurface: [],
            hiddenTerm: [],
          },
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

/** Signs in and opens /charts in dark mode with the given fictional bars. */
const openCharts = async (
  page: Page,
  bars: ReturnType<typeof syntheticBars>
): Promise<void> => {
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.route("**/api/orpc/marketData/bars", fulfillBars(bars));
  await page.route(
    "**/api/orpc/optionsAnalytics/snapshot",
    fulfillOptionsSnapshot
  );
  await page.route(
    "**/api/orpc/optionsAnalytics/greekHeatmap**",
    fulfillGreekHeatmap
  );
  await page.goto("/charts");
};

test.beforeAll(() => resetDatabase());

test("Overlay and Study menus add and remove Vertex chart studies", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 1100, width: 1440 });
  await openCharts(page, syntheticBars(160));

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

test("Structure menu draws the six studies and stays on screen at every width", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 1100, width: 1440 });
  await openCharts(page, randomWalkBars(250));
  const candlePane = chartCanvases(page).first();
  await expect(candlePane).toBeVisible({ timeout: 20_000 });
  const before = await candlePane.screenshot();

  const trigger = page.locator('[data-chart-menu="Structure"]');
  const group = page.getByRole("group", { name: "Structure indicators" });
  await trigger.click();
  const studies = [
    "MTF Market Structure",
    "SMC Order Blocks & FVG",
    "Liquidity Sweeps (EQH/EQL)",
    "Wyckoff Phase Mapper",
    "Harmonic & Fib Confluence",
    "Multi-Osc Divergence",
  ];
  for (const name of studies)
    await group.getByRole("checkbox", { exact: true, name }).check();
  await expect
    .poll(async () => (await candlePane.screenshot()).equals(before))
    .toBe(false);
  // Daily bars: the badge and data window name the real timeframes.
  await expect(page.locator("main")).toContainText(/MTF 1M. 1W. 1D./u);

  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const desktop = testInfo.outputPath("charts-structure-1440.png");
  await captureMockEvidence(page, desktop);
  await testInfo.attach("charts-structure-1440", {
    contentType: "image/png",
    path: desktop,
  });

  // The open menu fits the window at every supported width.
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ height: 900, width });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    await expect(group).toBeVisible();
    const box = await group.boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? width + 1)).toBeLessThanOrEqual(
      width
    );
    // The last row is reachable, so the panel does not cut the menu off.
    const last = group.getByRole("checkbox", { name: "Multi-Osc Divergence" });
    await last.uncheck();
    await last.check();
    const path = testInfo.outputPath(`charts-structure-menu-${width}.png`);
    await page.screenshot({ animations: "disabled", path });
    await testInfo.attach(`charts-structure-menu-${width}`, {
      contentType: "image/png",
      path,
    });
    await page.keyboard.press("Escape");
  }

  // The selection is kept per symbol after a reload.
  await page.reload();
  await expect(trigger).toContainText("MTF");
});
