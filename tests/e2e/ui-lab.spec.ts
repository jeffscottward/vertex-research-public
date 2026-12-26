// UI lab (/lab): component browser with dummy data. The E2E server sets VERTEX_UI_LAB=on
// (tests/e2e/env.ts); the lab needs no sign-in. Not run locally (browser tests run in CI only).
import {
  type BrowserErrorGuard,
  expect,
  expectHydrated,
  test,
} from "./fixtures.ts";

test("lab index lists portal pages by group", async ({ page }) => {
  await page.goto("/lab");
  await expectHydrated(page.locator("[data-lab-frame]"));
  await expect(
    page.getByRole("heading", { level: 1, name: "UI lab" })
  ).toBeVisible();
  await expect(page.locator("[data-lab-group]").first()).toBeVisible();
  await expect(page.locator('[data-lab-entry="charts"]')).toHaveAttribute(
    "href",
    "/lab/charts"
  );
  await expect(page.getByText("Demo data")).toBeVisible();
});

test("charts entry renders the workspace with dummy NVDA data", async ({
  page,
}) => {
  await page.goto("/lab/charts?symbol=NVDA");
  await expectHydrated(page.locator("[data-lab-frame]"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Charts" })
  ).toBeVisible();
  await expect(page.locator('[data-lab-entry-view="charts"]')).toBeVisible();
  await expect(page.getByText("NVDA Demo Listing (fake data)")).toBeVisible();
});

test("panel actions, settings drawer and return analysis fit at 375 px without horizontal scroll after submit", async ({
  page,
}) => {
  await page.setViewportSize({ height: 812, width: 375 });
  await page.goto("/lab/charts");
  await expectHydrated(page.locator("[data-lab-frame]"));

  const chartPanel = page.locator('[data-chart-panel][data-slot="panel"]');
  await page.locator('[data-charts-dock-tab="return-analysis"]').click();
  const returnAnalysis = page.locator(
    '[data-return-analysis][data-slot="panel"]'
  );
  await expect(
    chartPanel.getByRole("link", { name: "Options chain" })
  ).toBeVisible();
  await expect(returnAnalysis).toBeVisible();

  const measure = async () => {
    const chart = await chartPanel.evaluate((section) => {
      const header = section.querySelector<HTMLElement>(
        '[data-slot="panel-header"]'
      );
      const actions = section.querySelector<HTMLElement>(
        '[data-slot="panel-actions"]'
      );
      if (header === null || actions === null) {
        throw new Error("Expected panel-header and panel-actions slots");
      }
      const sectionRect = section.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      return {
        actionsOverflowRight: Math.round(actionsRect.right - sectionRect.right),
        headerOverflow: header.scrollWidth - header.clientWidth,
        panelOverflow: section.scrollWidth - section.clientWidth,
        panelScrollLeft: section.scrollLeft,
      };
    });
    const analysis = await returnAnalysis.evaluate((section) => ({
      bodyOverflow: section.scrollWidth - section.clientWidth,
      panelScrollLeft: section.scrollLeft,
    }));
    const docOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    return { analysis, chart, docOverflow };
  };

  const beforeSubmit = await measure();
  expect(beforeSubmit.chart.headerOverflow).toBe(0);
  expect(beforeSubmit.chart.panelOverflow).toBe(0);
  expect(beforeSubmit.chart.actionsOverflowRight).toBeLessThanOrEqual(0);
  expect(beforeSubmit.chart.panelScrollLeft).toBe(0);
  expect(beforeSubmit.analysis.bodyOverflow).toBe(0);
  expect(beforeSubmit.analysis.panelScrollLeft).toBe(0);
  expect(beforeSubmit.docOverflow).toBe(0);

  await chartPanel.getByLabel("Symbol").fill("NVDA");
  await chartPanel.getByRole("button", { exact: true, name: "Open" }).click();
  await expect(
    chartPanel.getByRole("heading", { name: "NVDA · 1D" })
  ).toBeVisible();
  await expect(
    chartPanel.getByRole("link", { name: "Options chain" })
  ).toBeVisible();
  await expect(returnAnalysis).toBeVisible();

  const afterSubmit = await measure();
  expect(afterSubmit.chart.headerOverflow).toBe(0);
  expect(afterSubmit.chart.panelOverflow).toBe(0);
  expect(afterSubmit.chart.actionsOverflowRight).toBeLessThanOrEqual(0);
  expect(afterSubmit.chart.panelScrollLeft).toBe(0);
  expect(afterSubmit.analysis.bodyOverflow).toBe(0);
  expect(afterSubmit.analysis.panelScrollLeft).toBe(0);
  expect(afterSubmit.docOverflow).toBe(0);

  await chartPanel.locator("[data-bar-settings] summary").click();
  await expect(chartPanel.getByLabel("Security type")).toBeVisible();
  const drawerBounds = await chartPanel.evaluate((section) => {
    const drawer = section.querySelector<HTMLElement>(
      "[data-bar-settings] > div"
    );
    if (drawer === null) {
      throw new Error("Expected bar-settings drawer");
    }
    const sectionRect = section.getBoundingClientRect();
    const drawerRect = drawer.getBoundingClientRect();
    return {
      clippedLeft: Math.round(sectionRect.left - drawerRect.left),
      clippedRight: Math.round(drawerRect.right - sectionRect.right),
      panelOverflow: section.scrollWidth - section.clientWidth,
      panelScrollLeft: section.scrollLeft,
    };
  });
  expect(drawerBounds.clippedLeft).toBeLessThanOrEqual(0);
  expect(drawerBounds.clippedRight).toBeLessThanOrEqual(0);
  expect(drawerBounds.panelOverflow).toBe(0);
  expect(drawerBounds.panelScrollLeft).toBe(0);
});

test("options chain with stored quotes does not scroll the page sideways", async ({
  page,
}) => {
  // 1024 px: the split table shows, and without its scroll box the labels pass the page edge.
  await page.setViewportSize({ height: 812, width: 1024 });
  await page.goto("/lab/stock?symbol=STORED&tab=options&expiry=2026-12-18");
  await expectHydrated(page.locator("[data-lab-frame]"));
  await expect(
    page.locator("td[data-quote-source=stored]:visible").first()
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
  ).toBe(0);
});

test("status rows at 375 px put Details and Open below the summary instead of squeezing it", async ({
  page,
}) => {
  await page.setViewportSize({ height: 812, width: 375 });
  await page.goto("/lab/status");
  await expectHydrated(page.locator("[data-lab-frame]"));
  const hostRow = page.locator('[data-service-id="demo-execution-host"]');
  await expect(hostRow.getByRole("button", { name: /Details/ })).toBeVisible();
  await expect(
    hostRow.getByRole("link", { name: "Open Demo execution host" })
  ).toBeVisible();

  const measure = () =>
    hostRow.evaluate((article) => {
      const summary = article.querySelector<HTMLElement>(
        "[data-service-summary]"
      );
      const actions = article.querySelector<HTMLElement>(
        "[data-service-actions]"
      );
      if (summary === null || actions === null) {
        throw new Error(
          "Expected data-service-summary and data-service-actions"
        );
      }
      const articleRect = article.getBoundingClientRect();
      const summaryRect = summary.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      return {
        actionsBelowSummary: actionsRect.top >= summaryRect.bottom,
        actionsOverflowRight: Math.round(actionsRect.right - articleRect.right),
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        summaryWidth: summaryRect.width,
      };
    });

  // 16rem: the summary keeps a readable width, and the buttons take the next line.
  const narrow = await measure();
  expect(narrow.summaryWidth).toBeGreaterThanOrEqual(256);
  expect(narrow.actionsBelowSummary).toBe(true);
  expect(narrow.actionsOverflowRight).toBeLessThanOrEqual(0);
  expect(narrow.docOverflow).toBe(0);

  // On a wide screen the buttons stay beside the summary.
  await page.setViewportSize({ height: 812, width: 1024 });
  const wide = await measure();
  expect(wide.actionsBelowSummary).toBe(false);
  expect(wide.actionsOverflowRight).toBeLessThanOrEqual(0);
});

const TICKET_VIEWPORTS = [
  { height: 667, width: 375 },
  { height: 1024, width: 768 },
  { height: 800, width: 1440 },
];

// The go-live drafts above the portfolio read the real API; the lab has no session.
const allowSignedOutDrafts = (browserErrors: BrowserErrorGuard): void => {
  browserErrors.allowHttpError({
    method: "POST",
    pathname: "/api/orpc/goLiveDrafts/queue",
    status: 401,
  });
};

for (const viewport of TICKET_VIEWPORTS) {
  const size = `${viewport.width}x${viewport.height}`;

  // The market check panel made the dialog taller than the screen (review of 2026-12-25): the result
  // of a review or a send must stay in view. The lab refuses each single order with five reasons.
  test(`position dialog keeps every reason and its buttons in view at ${size}`, async ({
    browserErrors,
    page,
  }) => {
    allowSignedOutDrafts(browserErrors);
    await page.setViewportSize(viewport);
    await page.goto("/lab/portfolio?tab=positions");
    await expectHydrated(page.locator("[data-lab-frame]"));
    await page
      .locator('[data-position-action="close"]:visible')
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("is not halted")).toBeVisible();
    const review = dialog.getByRole("button", { name: "Review order" });
    await expect(review).toBeInViewport({ ratio: 1 });
    await review.click();
    const reasons = dialog.getByRole("listitem");
    await expect(reasons).toHaveCount(5);
    for (const reason of await reasons.all())
      await expect(reason).toBeInViewport({ ratio: 1 });
    await expect(review).toBeInViewport({ ratio: 1 });
  });

  // Review of 2026-12-25: the answer moved the cancel buttons by 170 to 230 px.
  test(`a late market check does not move the cancel buttons at ${size}`, async ({
    browserErrors,
    page,
  }) => {
    allowSignedOutDrafts(browserErrors);
    await page.clock.install();
    await page.setViewportSize(viewport);
    await page.goto("/lab/portfolio?tab=orders");
    await expectHydrated(page.locator("[data-lab-frame]"));
    const cancel = page.getByRole("button", { name: "Cancel…" }).first();
    await expect(cancel).toBeVisible();
    // Appearance > Font size > Large: the reserved space must grow with the text.
    await page.evaluate(() => {
      document.documentElement.dataset["fontSize"] = "large";
    });
    // The panels wait for the contract to settle; the stopped clock holds their reads back.
    await page.clock.pauseAt(Date.now() + 60_000);
    const fill = (label: string, value: string) =>
      page.getByLabel(label, { exact: true }).fill(value);
    await fill("Underlying symbol", "WIDE");
    await fill("Expiry", "2028-01-21");
    await fill("Strike", "100");
    // The tallest usual answer: the limit does not fit the $0.05 step (a note with two buttons) and
    // the bid and ask are far apart (one more line).
    await fill("Limit price per share", "11.11");
    await fill("Spread underlying symbol", "WIDE");
    await fill("Spread expiry", "2028-01-21");
    await fill("Buy strike", "100");
    await fill("Sell strike", "110");
    const panels = page.getByRole("region", { name: "Market check" });
    await expect(panels.getByText("not read yet")).toHaveCount(2);
    const top = () =>
      cancel.evaluate(
        (button) => button.getBoundingClientRect().top + window.scrollY
      );
    const before = await top();
    await page.clock.runFor(1000);
    await expect(panels.getByText("Halt status unknown")).toHaveCount(2);
    await expect(panels.getByText("does not fit the")).toBeVisible();
    await expect(panels.getByText("are far apart")).toHaveCount(2);
    expect(await top()).toBe(before);

    // A failed re-read adds an error line above the older data.
    await page.context().setOffline(true);
    for (const again of await panels
      .getByRole("button", { name: "Check again" })
      .all())
      await again.click();
    await expect(panels.getByText("Market check failed")).toHaveCount(2);
    expect(await top()).toBe(before);
    await page.context().setOffline(false);
  });
}
