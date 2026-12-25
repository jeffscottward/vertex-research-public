import {
  fixturePosition,
  fixtureSnapshot,
} from "../../apps/web/src/components/portal/portfolio-monitor-fixture.ts";
import type { DailyClose } from "../../packages/api/src/basket-index.ts";
import { buildPortfolioRiskReport } from "../../packages/api/src/portfolio-risk/portfolio-risk-report.ts";
import { E2E_IDENTITIES, expect, signInAs, test } from "./fixtures.ts";
import { captureMockEvidence, findLayoutProblems } from "./helpers/evidence.ts";

// Portfolio > Risk (card vertex-quants-md-risk-report). The E2E server has no ibkr-monitor URL, so
// the browser's snapshot and risk report requests are stubbed. The stubbed report is built by the
// real report engine from fictional positions, quotes and made-up daily closes. Read-only page: it has
// no order control.

const snapshot = fixtureSnapshot({
  positions: [
    fixturePosition({
      description: "MOCKA",
      id: "4001",
      last: 100,
      marketValue: 12_000,
      position: 120,
      secType: "STK",
      symbol: "MOCKA",
    }),
    fixturePosition({
      description: "MOCKB 20271217 100 C",
      id: "4002",
      last: 9,
      marketValue: 1800,
      position: 2,
      secType: "OPT",
      symbol: "MOCKB",
    }),
    // A held spread that expires today, and a short put close to an exercise.
    ...(
      [
        ["4004", "MOCKD 20261222 90 C", 2, 10.05],
        ["4005", "MOCKD 20261222 95 C", -2, 5.05],
        ["4006", "MOCKD 20270319 110 P", -1, 10.03],
        ["4007", "MOCKD 20270319 97 C", -1, 6.4],
        ["4008", "MOCKE 20270319 60 C", -1, 1.2],
      ] as const
    ).map(([id, description, quantity, last]) =>
      fixturePosition({
        description,
        id,
        last,
        marketValue: quantity * last * 100,
        position: quantity,
        secType: "OPT",
        symbol: description.slice(0, 5),
      })
    ),
    fixturePosition({
      description: "MOCKC",
      id: "4003",
      last: 50,
      marketValue: 2500,
      position: 50,
      secType: "STK",
      symbol: "MOCKC",
    }),
  ],
});

const day = (index: number): string =>
  new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
const market = (index: number): number =>
  0.01 * Math.sin(index) + 0.004 * Math.cos(3 * index);
const closes = (daily: (index: number) => number): DailyClose[] => {
  const series: DailyClose[] = [{ date: day(0), close: 100 }];
  for (let index = 1; index <= 200; index += 1)
    series.push({
      date: day(index),
      close: (series.at(-1) as DailyClose).close * (1 + daily(index)),
    });
  return series;
};

const report = buildPortfolioRiskReport({
  snapshot: {
    ...snapshot,
    status: { ...snapshot.status, dataAsOf: "2026-12-22T14:59:00.000Z" },
    summary: { ...snapshot.summary, netLiquidation: 60_000 },
  },
  history: [
    { symbol: "SPY", closes: closes(market), reason: null },
    { symbol: "MOCKA", closes: closes((i) => 1.3 * market(i)), reason: null },
    {
      symbol: "MOCKB",
      closes: closes((i) => 1.1 * market(i) + 0.003 * Math.cos(5 * i)),
      reason: null,
    },
    {
      symbol: "MOCKC",
      closes: null,
      reason: "History request deferred for IBKR pacing; reload in a minute",
    },
  ],
  now: new Date("2026-12-22T15:00:00.000Z"),
  quotes: new Map([
    [
      "MOCKD",
      {
        dividends: [
          { amount: 0.6, exDate: "2026-06-22" },
          { amount: 0.6, exDate: "2026-09-21" },
        ],
        price: 100,
      },
    ],
  ]),
});

for (const viewport of [
  { height: 812, name: "phone", width: 375 },
  { height: 900, name: "desktop", width: 1440 },
]) {
  test(`portfolio risk tab shows the read-only report (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.route("**/api/orpc/ibkrMonitor/snapshot", (route) =>
      route.fulfill({ json: { json: snapshot, meta: [] } })
    );
    await page.route("**/api/orpc/ibkrMonitor/riskReport", (route) =>
      route.fulfill({ json: { json: report, meta: [] } })
    );
    await page.setViewportSize({
      height: viewport.height,
      width: viewport.width,
    });
    await signInAs(page, E2E_IDENTITIES.admin);
    await page.goto("/portfolio?tab=risk");

    const view = page.locator("[data-risk-report]");
    await expect(view.getByRole("heading", { name: "Summary" })).toBeVisible();
    await expect(view.locator("ol > li")).toHaveCount(3);
    await expect(view.getByText("Over 10%").first()).toBeVisible();
    const shares = view.getByRole("region", {
      name: "Options that can turn into shares table",
    });
    await expect(shares.getByText("At risk now")).toHaveCount(3);
    await expect(shares.getByText("Not fully checked")).toHaveCount(1);
    await expect(shares.getByText("Clear")).toHaveCount(1);
    await expect(
      view.getByRole("region", { name: "Value at risk table" })
    ).toBeVisible();
    await expect(
      view.getByText("MOCKC history: History request deferred")
    ).toBeVisible();
    // Nothing reaches past the right edge at phone width; wide tables scroll in their region.
    expect(await findLayoutProblems(page)).toEqual([]);
    // Read-only: the Risk view has no order buttons.
    await expect(view.locator("[data-position-action]")).toHaveCount(0);

    await captureMockEvidence(
      page,
      testInfo.outputPath(`portfolio-risk-${viewport.name}.png`)
    );
  });
}
