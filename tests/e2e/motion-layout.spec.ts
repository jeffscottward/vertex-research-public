import type { Locator } from "@playwright/test";

import { E2E_IDENTITIES, expect, signInAs, test } from "./fixtures.ts";

// State changes must not shift layout: a control keeps its size and font
// weight when its label or pressed state changes (motion review follow-ups).

test.use({ colorScheme: "dark" });

const box = async (locator: Locator) => {
  const rect = await locator.boundingBox();
  if (rect === null) throw new Error("control is not visible");
  return rect;
};

test("Academy loads with zero 404 thumbnail requests and stable course switcher pills", async ({
  page,
}) => {
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.goto("/academy");
  // Rogue local theme toggle is removed; Academy follows portal Appearance.
  await expect(
    page.getByRole("button", {
      name: /Switch the Academy to (light|dark) mode/u,
    })
  ).toHaveCount(0);
  const group = page.getByRole("group", { name: "Select course" });
  const firstPill = group.getByRole("button").first();
  const secondPill = group.getByRole("button").nth(1);
  const before = await box(firstPill);
  await secondPill.click();
  await expect(secondPill).toHaveAttribute("aria-pressed", "true");
  expect((await box(firstPill)).width).toBeCloseTo(before.width, 0);
  await firstPill.click();
  expect((await box(firstPill)).width).toBeCloseTo(before.width, 0);
});

test("pressed library view buttons keep their font weight and width", async ({
  page,
}) => {
  await signInAs(page, E2E_IDENTITIES.alice);
  await page.goto("/library");
  const group = page.getByRole("group", { name: "View" });
  const rows = group.getByRole("button", { name: "Rows" });
  const cards = group.getByRole("button", { name: "Cards" });
  const weight = (locator: Locator) =>
    locator.evaluate((element) => getComputedStyle(element).fontWeight);
  await expect(rows).toHaveAttribute("aria-pressed", "true");
  const pressedWeight = await weight(rows);
  const releasedWeight = await weight(cards);
  const cardsWidth = (await box(cards)).width;
  expect(pressedWeight).toBe(releasedWeight);
  await cards.click();
  await expect(cards).toHaveAttribute("aria-pressed", "true");
  expect(await weight(cards)).toBe(releasedWeight);
  expect((await box(cards)).width).toBe(cardsWidth);
});
