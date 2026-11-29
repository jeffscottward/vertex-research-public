import { randomUUID } from "node:crypto";

import {
  E2E_IDENTITIES,
  expect,
  SAFE_ACCOUNT_EMAIL_MESSAGE,
  signInAs,
  test,
  waitForPreviewLink,
} from "./fixtures.ts";
import { resetDatabase } from "./helpers/database.ts";

// System status page (/status; read-only, no order path).
// The E2E server (tests/e2e/env.ts) has one upstream setting: ENGINE_STATUS_URL names the capture
// server, which serves the market context file and answers 404 for status.json
// (tests/e2e/helpers/preview-capture.ts). So the rig engines row is an outage in every run, and
// by rule 1 the overall state is `outage`. Each load of /status therefore writes one
// "[preview-capture] rejected 404" line to the runner log; it is this read, not a failed email
// capture. No QuantVPS, IBKR, feed or ntfy setting exists, and the database is seeded and wired.
// - An operator sees the overall outage, the rig engines row in outage, the store row
//   operational and the alert delivery row not configured.
// - A signed-up member is not on VERTEX_OPERATOR_EMAILS: the overview answers 403 and the page
//   shows the operator access panel and no service row.

// Each file starts from the seeded identities, whatever ran before it.
test.beforeAll(() => resetDatabase());

const OVERVIEW_PATH = "/api/orpc/systemStatus/overview";
const MEMBER_PASSWORD = "StatusMember123!";
const memberId = randomUUID();
const member = Object.freeze({
  email: `status-${memberId}@domain.test`,
  name: `Status Member ${memberId.slice(0, 8)}`,
});

test("an operator reads the overall outage, the rig engines outage, the store row and a row that is not configured", async ({
  page,
}) => {
  await signInAs(page, E2E_IDENTITIES.admin);
  await page.goto("/status");
  await expect(
    page.getByRole("heading", { level: 1, name: "System status" })
  ).toBeVisible();

  const overall = page.locator("[data-status-overall]");
  await expect(overall).toHaveAttribute("data-status-overall", "outage");
  await expect(overall.locator('[data-slot="badge"]')).toHaveText(
    "Status:Service outage"
  );

  const stateBadge = (serviceId: string) =>
    page
      .locator(`[data-service-id="${serviceId}"]`)
      .locator('[data-slot="badge"]')
      .first();

  await expect(page.locator('[data-service-id="rig-engines"]')).toHaveAttribute(
    "data-service-state",
    "outage"
  );
  await expect(stateBadge("rig-engines")).toHaveText("Status:Outage");

  await expect(
    page.locator('[data-service-id="postgres-storage"]')
  ).toHaveAttribute("data-service-state", "operational");
  await expect(stateBadge("postgres-storage")).toHaveText("Status:Operational");

  await expect(
    page.locator('[data-service-id="alert-delivery"]')
  ).toHaveAttribute("data-service-state", "unconfigured");
  await expect(stateBadge("alert-delivery")).toHaveText(
    "Status:Not configured"
  );
});

test("a member who is not an operator sees the operator access panel and no service row", async ({
  baseURL,
  browserErrors,
  page,
}) => {
  if (baseURL === undefined) {
    throw new Error(
      "System status E2E requires the canonical Playwright base URL."
    );
  }
  const previewAfter = Date.now() - 1000;

  await page.goto("/sign-up");
  await page.getByLabel("Name", { exact: true }).fill(member.name);
  await page.getByLabel("Email address", { exact: true }).fill(member.email);
  await page.getByLabel("Password", { exact: true }).fill(MEMBER_PASSWORD);
  await page
    .getByLabel("Confirm password", { exact: true })
    .fill(MEMBER_PASSWORD);
  await page
    .getByRole("button", { exact: true, name: "Create account" })
    .click();
  await expect(page.getByRole("status")).toHaveText(SAFE_ACCOUNT_EMAIL_MESSAGE);

  const verificationLink = await waitForPreviewLink({
    after: previewAfter,
    appOrigin: baseURL,
    operation: "verify-email",
    recipient: member,
  });
  await page.evaluate((href) => {
    window.location.assign(href);
  }, verificationLink.href);
  await expect(page).toHaveURL(
    new URL("/verify-email?verified=1", baseURL).href
  );

  // The overview refuses a signed-in member who is not an operator.
  browserErrors.allowHttpError({
    method: "POST",
    pathname: OVERVIEW_PATH,
    status: 403,
  });
  await page.goto(`/sign-in?callbackURL=${encodeURIComponent("/status")}`);
  await page.getByLabel("Email address", { exact: true }).fill(member.email);
  await page.getByLabel("Password", { exact: true }).fill(MEMBER_PASSWORD);
  await page.getByRole("button", { exact: true, name: "Sign in" }).click();
  await expect(page).toHaveURL(new URL("/status", baseURL).href);
  await expect(
    page.getByRole("heading", { level: 1, name: "System status" })
  ).toBeVisible();

  await expect(
    page.locator(
      '[data-operator-access="required"][data-operator-feature="system-status"]'
    )
  ).toBeVisible();
  await expect(page.locator("[data-service-id]")).toHaveCount(0);
  await expect(page.locator("[data-status-overall]")).toHaveCount(0);
});
