import { IBKR_SCANNER_PRESET_INFO } from "../../packages/api/src/contracts/ibkr-scanner.ts";
import { toIbkrScannerOutput } from "../../packages/api/src/server/ibkr-monitor.ts";
import {
  E2E_IDENTITIES,
  expect,
  expectHydrated,
  signInAs,
  test,
} from "./fixtures.ts";
import { captureMockEvidence, findLayoutProblems } from "./helpers/evidence.ts";

// IBKR scanner (card vertex-quants-md-ibkr-scanner). The E2E server has no ibkr-monitor URL, so
// only the browser's scan request is stubbed; the stub is the real mapping of a fictional
// ibkr-monitor answer. The sector lookup, the saved pick list and its reload use the real server
// and database.

const at = new Date("2026-12-22T19:30:00.000Z");
const row = (
  symbol: string,
  index: number,
  sector: string | null,
  industry: string | null
) => ({ exchange: "NASDAQ", industry, rank: index + 1, sector, symbol });

const answer = toIbkrScannerOutput(
  {
    asOf: at.toISOString(),
    error: null,
    items: [
      row("MOCKA", 0, "Technology", "Semiconductors"),
      row("MOCKB", 1, "Technology", "Software"),
      row("MOCKC", 2, "Energy", "Oil and gas"),
      row("MOCKD", 3, null, null),
    ],
    status: { bridge: "live", stale: false },
  },
  "top-momentum",
  at
);

for (const viewport of [
  { height: 812, name: "phone", width: 375 },
  { height: 900, name: "desktop", width: 1440 },
]) {
  test(`IBKR scan becomes a pick list and shows on the research screen (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.route("**/api/orpc/ibkrMonitor/scanner**", (route) =>
      route.fulfill({ json: { json: answer, meta: [] } })
    );
    await page.setViewportSize({
      height: viewport.height,
      width: viewport.width,
    });
    await signInAs(page, E2E_IDENTITIES.admin);

    await page.goto("/pick-lists");
    const scanner = page.getByRole("region", { name: "IBKR scanner" });
    const runScan = scanner.getByRole("button", { name: "Run scan" });
    await expectHydrated(runScan);
    await runScan.click();
    await expect(
      scanner.getByRole("list", { name: "Themes" }).getByRole("listitem")
    ).toHaveText([/Technology 2/u, /Energy 1/u, /No stored sector 1/u]);
    await scanner.getByRole("button", { name: "Save as pick list" }).click();
    const { label } = IBKR_SCANNER_PRESET_INFO["top-momentum"];
    await expect(
      scanner.getByText(`Saved 4 names to "IBKR scan: ${label}"`)
    ).toBeVisible();
    const saved = page.getByRole("region", { name: `IBKR scan: ${label}` });
    await expect(saved.getByText("IBKR market scanner")).toBeVisible();
    await expect(saved.getByRole("rowheader", { name: "MOCKA" })).toBeVisible();
    expect(await findLayoutProblems(page)).toEqual([]);
    await captureMockEvidence(
      page,
      testInfo.outputPath(`ibkr-scanner-pick-lists-${viewport.name}.png`)
    );

    await page.goto("/research/screen");
    const panel = page.getByRole("region", { name: "IBKR scanner" });
    const runScreenScan = panel.getByRole("button", { name: "Run scan" });
    await expectHydrated(runScreenScan);
    await runScreenScan.click();
    await expect(
      panel.getByRole("columnheader", { name: "Research screen" })
    ).toBeVisible();
    await expect(panel.getByText("No report")).toHaveCount(4);
    await expect(
      panel.getByRole("button", { name: "Save as pick list" })
    ).toHaveCount(0);
    expect(await findLayoutProblems(page)).toEqual([]);
    await captureMockEvidence(
      page,
      testInfo.outputPath(`ibkr-scanner-research-screen-${viewport.name}.png`)
    );
  });
}
