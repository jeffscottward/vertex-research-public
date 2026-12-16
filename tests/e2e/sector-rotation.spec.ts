import { E2E_IDENTITIES, expect, signInAs, test } from "./fixtures.ts";
import { e2eSectorRotationDates } from "./helpers/database.ts";

// Sector rotation map. The E2E seed stores two daily sessions (helpers/database.ts) and no
// weekly rows, so the weekly map answers NOT_FOUND and the page must say so without failing,
// while the daily map draws the stored sectors. Custom lists call Yahoo,
// so none is applied here. Research only; no order path.

test("the sector rotation page reports a map that is not yet collected", async ({
  browserErrors,
  page,
}) => {
  // NOT_FOUND answers HTTP 404; the page shows it as an alert.
  browserErrors.allowHttpError({
    method: "POST",
    pathname: "/api/orpc/sectorRotation/map",
    status: 404,
  });
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.goto("/sector-rotation");
  await expect(
    page.getByRole("heading", { level: 1, name: "Sector rotation" })
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Weekly" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  const rotationMap = page.getByRole("region", { name: "Rotation map" });
  await expect(rotationMap.getByRole("alert")).toContainText(
    "Sector rotation load failed: Sector rotation not yet collected. The nightly job fills it after the US close ·"
  );
  await expect(page.getByText("Not the RRG® / JdK algorithm.")).toBeVisible();
  // The header chip and primary action reflect the failed load.
  await expect(page.getByText(/^Load failed \d\d:\d\d UTC$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
  // The controls live in the map panel header.
  await expect(
    page
      .getByRole("region", { name: "Rotation map" })
      .getByRole("group", { name: "Tail length" })
  ).toBeVisible();
  // The daily map is stored; the tab switch reloads and draws it.
  await page.getByRole("tab", { name: "Daily" }).click();
  await expect(page.getByRole("tab", { name: "Daily" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  const { today } = e2eSectorRotationDates();
  await expect(page.getByText(`As of ${today}`, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { exact: true, name: "Technology" })
  ).toBeVisible();
  // Page-wide: a failure on any card (the breadth calendar included) fails this check.
  await expect(page.getByRole("alert")).toHaveCount(0);
  // Settings are kept in the URL and restored on reload.
  await expect(page).toHaveURL(/[?&]timeframe=daily/u);
  await page
    .getByRole("group", { name: "Tail length" })
    .getByRole("button", { name: "20P" })
    .click();
  await expect(page).toHaveURL(/[?&]tail=20/u);
  await page.reload();
  await expect(page.getByRole("tab", { name: "Daily" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(
    page
      .getByRole("group", { name: "Tail length" })
      .getByRole("button", { name: "20P" })
  ).toHaveAttribute("aria-pressed", "true");
  // A custom list waits for Apply and does not call the map.
  await page.getByRole("combobox", { name: "Universe" }).click();
  await page.locator('[role="listbox"] [data-option-value="custom"]').click();
  await expect(
    page.getByText("Type up to 30 tickers and select Apply to draw them.")
  ).toBeVisible();
  await expect(
    page.getByLabel("Tickers (comma or space separated)")
  ).toBeEditable();
  await expect(page).toHaveURL(/[?&]universe=custom/u);
});

test("the sector rotation page fits a 375px screen", async ({
  browserErrors,
  page,
}) => {
  browserErrors.allowHttpError({
    method: "POST",
    pathname: "/api/orpc/sectorRotation/map",
    status: 404,
  });
  await page.setViewportSize({ height: 800, width: 375 });
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.goto("/sector-rotation");
  await expect(
    page.getByRole("heading", { level: 1, name: "Sector rotation" })
  ).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("the sector rotation page draws the sector breadth heat calendar", async ({
  browserErrors,
  page,
}) => {
  // The weekly map is not seeded, so the rotation map answers 404 (its not-yet-collected state).
  browserErrors.allowHttpError({
    method: "POST",
    pathname: "/api/orpc/sectorRotation/map",
    status: 404,
  });
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.goto("/sector-rotation");
  const card = page.getByRole("region", {
    exact: true,
    name: "Sector breadth heat calendar",
  });
  await expect(card).toBeVisible();
  await expect(card.getByRole("table")).toBeVisible();
  await expect(card.getByRole("row")).toHaveCount(13);
  await expect(card.getByText("Too few members with prices")).toBeVisible();
  await expect(card.locator('td[data-status="ok"]').first()).toHaveAttribute(
    "aria-label",
    /above the 20-day average/u
  );
  await expect(
    card.getByLabel("Sectors on the selected session")
  ).toBeVisible();
});
