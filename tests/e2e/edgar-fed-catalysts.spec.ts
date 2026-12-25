import type { Page } from "@playwright/test";

import {
  createNodeDatabase,
  createOpenbbRepository,
} from "@darkfactory/db/server";

import { e2eEnvironment } from "./env.ts";
import { E2E_IDENTITIES, expect, signInAs, test } from "./fixtures.ts";

// Fed and SEC catalyst panels on /markets and on the /stock/<SYMBOL> filings tab. The rows are made
// up, but the reads are real: page -> oRPC -> Postgres.

const DAY_MS = 86_400_000;
const day = (offset: number): string =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const accession = (number: number): string =>
  `0009999999-26-${String(number).padStart(6, "0")}`;
const SHA = { new: "a".repeat(64), old: "b".repeat(64) } as const;
const SYMBOL = "DEMO";

const statement = (
  meetingDate: string,
  bodyText: string,
  low: number,
  high: number
) => ({
  bodySha256: SHA.new,
  bodyText,
  meetingDate,
  source: "federal_reserve" as const,
  sourceUrl: `https://www.federalreserve.gov/demo/${meetingDate}.htm`,
  targetRateHigh: high,
  targetRateLow: low,
  title: "Federal Reserve issues FOMC statement",
  wordCount: bodyText.split(" ").length,
});

const FED_FUNDS_NOW = { "2027": 3.4, "2028": 3.1, longer_run: 3 };
const FED_FUNDS_BEFORE = { "2027": 3.1, "2028": 3.1, longer_run: 3 };
const dots = (meetingDate: string, medians: Record<string, number>) =>
  (["fed_funds_rate", "core_pce_inflation"] as const).flatMap((variable) =>
    Object.entries(medians).map(([horizon, median]) => ({
      horizon,
      median,
      meetingDate,
      rangeHigh: median + 0.5,
      rangeLow: median - 0.5,
      source: "federal_reserve" as const,
      sourceUrl: `https://www.federalreserve.gov/demo/sep-${meetingDate}.htm`,
      variable,
    }))
  );

const catalyst = (
  number: number,
  kind: "atm_offering" | "ipo_lockup_expiry",
  symbol: string | null
) => {
  const lockup = kind === "ipo_lockup_expiry";
  return {
    accessionNumber: accession(number),
    catalystKind: kind,
    cik: "9999999",
    companyName: `Demo Company ${number}`,
    eventDate: lockup ? day(number) : day(-10),
    filedOn: lockup ? day(number - 180) : day(-10),
    formType: lockup ? ("424B4" as const) : ("424B5" as const),
    lockupBasis: lockup ? ("assumed_180d" as const) : null,
    lockupDays: lockup ? 180 : null,
    offeringAmountUsd: 250_000_000,
    sharesOffered: lockup ? 12_500_000 : null,
    source: "sec_edgar" as const,
    sourceUrl: `https://www.sec.gov/demo/${number}.htm`,
    summary: "Made-up filing.",
    symbol,
  };
};

const section = (
  number: number,
  filedOn: string,
  excerpt: string,
  goingConcernHits: number
) => ({
  accessionNumber: accession(number),
  auditorChangeHits: 0,
  cik: "9999999",
  excerpt,
  filedOn,
  formType: "10-K" as const,
  goingConcernHits,
  liquidityStressHits: 0,
  materialWeaknessHits: 0,
  offBalanceSheetHits: 0,
  relatedPartyHits: 0,
  reportDate: null,
  restatementHits: 0,
  secInquiryHits: 0,
  sectionKey: "risk_factors" as const,
  sectionSha256: goingConcernHits === 0 ? SHA.old : SHA.new,
  source: "sec_edgar" as const,
  sourceUrl: `https://www.sec.gov/demo/10k-${number}.htm`,
  symbol: SYMBOL,
  wordCount: 1000 + goingConcernHits * 100,
});

const seed = async (): Promise<void> => {
  const resource = createNodeDatabase({
    connectionString: e2eEnvironment().databaseUrl,
    maxConnections: 1,
  });
  try {
    const repository = createOpenbbRepository(resource.db);
    await repository.upsertRows("fomc_statements", [
      statement(
        day(-14),
        "Recent indicators suggest that economic activity has continued to expand at a solid pace. Inflation remains elevated and progress toward the objective has stalled. The Committee decided to lower the target range for the federal funds rate by 1/4 percentage point.",
        3.5,
        3.75
      ),
      statement(
        day(-56),
        "Recent indicators suggest that economic activity has continued to expand at a solid pace. Inflation has eased over the past year. The Committee decided to maintain the target range for the federal funds rate.",
        3.75,
        4
      ),
    ]);
    await repository.upsertRows("fomc_dot_plot", [
      ...dots(day(-14), FED_FUNDS_NOW),
      ...dots(day(-98), FED_FUNDS_BEFORE),
    ]);
    await repository.upsertRows("sec_equity_catalysts", [
      ...Array.from({ length: 18 }, (_, index) =>
        catalyst(index + 2, "ipo_lockup_expiry", index === 0 ? SYMBOL : null)
      ),
      catalyst(90, "atm_offering", SYMBOL),
    ]);
    await repository.upsertRows("sec_forensic_sections", [
      section(
        201,
        day(-30),
        "Our auditors raised substantial doubt about our ability to continue as a going concern. Supply chains stay tight.",
        2
      ),
      section(
        101,
        day(-395),
        "Supply chains stay tight. Demand was firm across all regions.",
        0
      ),
    ]);
    await repository.upsertRows("short_interest", [
      {
        avgDailyVolume: 1_000_000,
        daysToCover: 9,
        previousShortInterest: 5_000_000,
        settlementDate: day(-10),
        shortInterest: 6_000_000,
        symbol: SYMBOL,
      },
    ]);
    await repository.upsertRows("short_volume_daily", [
      {
        date: day(-1),
        shortExemptVolume: 0,
        shortVolume: 60,
        symbol: SYMBOL,
        totalVolume: 100,
      },
    ]);
  } finally {
    await resource.close();
  }
};

const block = (page: Page, id: string) =>
  page.locator(`[data-openbb-block="${id}"]`);

/** The page never scrolls sideways at the four target widths; only the tables do. */
const expectNoPageOverflow = async (page: Page) => {
  for (const [width, height] of [
    [375, 812],
    [768, 1024],
    [1024, 900],
    [1440, 1000],
  ] as const) {
    await page.setViewportSize({ height, width });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        )
      )
      .toBeLessThanOrEqual(1);
  }
};

test.beforeAll(async () => {
  await seed();
});

test("markets shows the FOMC changes, coming lockups and share offerings", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await signInAs(page, E2E_IDENTITIES.alice);
  // The volatility monitor has no service in a browser run; it stays pending.
  await page.route("**/api/orpc/ibkrMonitor/**", () => undefined);
  await page.goto("/markets");
  // Retry the first click until React hydrates the pill bar.
  const macroTab = page.locator(
    '[aria-label="Market context sections"] button[data-value="macro"]'
  );
  await expect(async () => {
    await macroTab.click();
    await expect(macroTab).toHaveAttribute("aria-pressed", "true");
  }).toPass();

  const fomc = block(page, "fomc-statement");
  await expect(fomc).toContainText(
    "3.50% to 3.75% (-25 bps from 3.75% to 4.00%)"
  );
  await expect(fomc.locator('[data-sentences="added"]')).toContainText(
    "progress toward the objective has stalled"
  );
  await expect(fomc.locator('[data-sentences="removed"]')).toContainText(
    "Inflation has eased over the past year."
  );
  await expect(block(page, "fomc-projections")).toContainText(
    "3.40% (+30 bps)"
  );

  const lockups = block(page, "ipo-lockups");
  await expect(lockups.locator("tbody tr")).toHaveCount(15);
  await lockups.getByRole("button", { name: "Show all 18" }).click();
  await expect(lockups.locator("tbody tr")).toHaveCount(18);
  await expect(lockups).toContainText("180 days, assumed (none found)");
  await expect(
    lockups.getByRole("link", { name: `(${SYMBOL})` })
  ).toHaveAttribute("href", `/stock/${SYMBOL}?tab=filings`);
  const offerings = block(page, "share-offerings");
  await expect(offerings).toContainText("At-the-market offering");
  await expect(offerings).toContainText("of the tracked stocks only");
  await expectNoPageOverflow(page);
});

test("the stock filings tab shows red flags, scores and share events", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await signInAs(page, E2E_IDENTITIES.alice);
  // The options chain comes from a live provider that a browser run cannot reach.
  await page.route("**/api/orpc/optionsChain/**", () => undefined);
  await page.goto(`/stock/${SYMBOL}?tab=filings`);

  const score = block(page, "squeeze-dilution");
  await expect(score).toContainText("Days to cover is 9d");
  await expect(score).toContainText("signals have data");
  const annual = block(page, "red-flags-10-k");
  await expect(annual).toContainText("Going concern / substantial doubt");
  await expect(annual).toContainText(
    "Not read in this filing: MD&A, Auditor and controls."
  );
  await annual.getByText("Changed sentences: Risk factors").click();
  await expect(annual.locator('[data-sentences="added"]')).toContainText(
    "Our auditors raised substantial doubt"
  );
  await expect(block(page, "red-flags-10-q")).toContainText(
    `No 10-Q of ${SYMBOL} is stored.`
  );
  await expect(block(page, "symbol-offerings").locator("tbody tr")).toHaveCount(
    2
  );
  await expectNoPageOverflow(page);
});
