// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  calendarReply,
  catalyst,
  catalystReads,
  DOTS,
  fomcReply,
  forensicReply,
  LOCKUP,
  NEW_RISK_FACTORS,
  OFFERING,
  quietSections,
  STATEMENTS,
  squeezeReply,
} from "./catalyst-fixtures.ts";
import { MarketCatalysts, StockCatalysts } from "./catalyst-panels.tsx";
import type { CatalystQuery, OpenbbGateway } from "./gateway.ts";
import type { OpenbbRuns } from "./view-model.ts";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

const now = () => new Date("2026-12-23T15:00:00.000Z");
const notRead = () => Promise.reject(new Error("not read by these panels"));
const gatewayOf = (overrides: Partial<OpenbbGateway> = {}): OpenbbGateway => ({
  cot: notRead,
  events: notRead,
  ivHistory: notRead,
  macro: notRead,
  sec: notRead,
  shorts: notRead,
  status: notRead,
  volContext: notRead,
  ...catalystReads,
  ...overrides,
});
const block = (container: Element, id: string): Element => {
  const found = container.querySelector(`[data-openbb-block="${id}"]`);
  if (found === null) throw new Error(`no block ${id}`);
  return found;
};
const text = (container: Element, id: string) =>
  block(container, id).textContent ?? "";
const bodyRows = (container: Element, id: string) =>
  block(container, id).querySelectorAll("tbody tr");

const runOf = (
  job: string,
  extra: Partial<OpenbbRuns[number]> = {}
): OpenbbRuns[number] => ({
  blocked: null,
  error: null,
  finishedAt: new Date("2026-12-23T11:10:00.000Z"),
  id: `run-${job}`,
  job,
  openbbVersion: "1.4.0",
  rowsReceived: 1,
  rowsWritten: 1,
  startedAt: new Date("2026-12-23T11:09:00.000Z"),
  status: "ok",
  warnings: [],
  ...extra,
});

const markets = (
  overrides: Partial<OpenbbGateway> = {},
  runs: OpenbbRuns = []
) =>
  render(
    <MarketCatalysts gateway={gatewayOf(overrides)} now={now} runs={runs} />
  );
const stock = (overrides: Partial<OpenbbGateway> = {}, runs: OpenbbRuns = []) =>
  render(
    <StockCatalysts
      gateway={gatewayOf(overrides)}
      now={now}
      runs={runs}
      symbol="EXMP"
    />
  );

describe("MarketCatalysts", () => {
  it("shows what changed in the FOMC statement, with both sources", async () => {
    const container = await markets();
    const shown = text(container, "fomc-statement");
    expect(shown).toContain("As of 2026-12-09");
    expect(shown).toContain("-25 bps from 3.75% to 4.00%");
    expect(shown).toContain("More hawkish by term count");
    const statement = block(container, "fomc-statement");
    expect(
      statement.querySelector('[data-sentences="added"]')?.textContent
    ).toContain("Inflation remains elevated and progress has stalled.");
    expect(
      statement.querySelector('[data-sentences="removed"]')?.textContent
    ).toContain("Inflation has made progress toward the 2 percent objective.");
    expect(statement.textContent).not.toContain("Economic activity expanded");
    expect(
      [...statement.querySelectorAll("a")].map((link) => link.href)
    ).toEqual(STATEMENTS.map((row) => row.sourceUrl));
  });

  it("shows the projection medians with their change", async () => {
    const container = await markets();
    const shown = text(container, "fomc-projections");
    expect(shown).toContain("3.40% (+30 bps)");
    expect(shown).toContain("Longer run");
    expect(shown).toContain("+15 bps on average against 2026-09-16");
  });

  it("compares nothing when only one meeting is stored", async () => {
    const container = await markets({
      fomcDiff: async () => fomcReply(STATEMENTS.slice(0, 1), DOTS.slice(0, 4)),
    });
    expect(text(container, "fomc-statement")).toContain(
      "No earlier statement to compare"
    );
    expect(container.querySelector("[data-sentences]")).toBeNull();
    expect(text(container, "fomc-projections")).toContain(
      "No earlier fed funds medians to compare."
    );
    expect(text(container, "fomc-projections")).not.toContain("(new)");
  });

  it("names empty panels", async () => {
    const container = await markets({
      fomcDiff: async () => fomcReply([], []),
      ipoLockupCalendar: async () => calendarReply([]),
    });
    expect(
      [...container.querySelectorAll("[data-empty]")].map(
        (empty) => empty.textContent
      )
    ).toEqual([
      "No FOMC statement collected yet.",
      "No Fed projections collected yet.",
      "No stored IPO lockup expires in the next 90 days.",
      "No stored share offering was filed in the last 30 days.",
    ]);
  });

  it("asks for the coming lockups and the recent offerings", async () => {
    const ipoLockupCalendar = vi.fn(async (query: CatalystQuery) =>
      calendarReply(query.toDate === undefined ? [OFFERING] : [LOCKUP])
    );
    const container = await markets({ ipoLockupCalendar });
    expect(ipoLockupCalendar.mock.calls).toEqual([
      [
        {
          fromDate: "2026-12-23",
          kinds: ["ipo_lockup_expiry"],
          toDate: "2027-03-23",
        },
      ],
      [
        {
          fromDate: "2026-11-23",
          kinds: [
            "shelf_registration",
            "atm_offering",
            "secondary_offering",
            "resale_registration",
          ],
        },
      ],
    ]);
    expect(text(container, "ipo-lockups")).toContain("2026-12-28 (in 5 days)");
    expect(text(container, "ipo-lockups")).toContain(
      "180 days, from the prospectus"
    );
    expect(text(container, "share-offerings")).toContain(
      "At-the-market offering"
    );
    expect(
      block(container, "ipo-lockups").querySelector("a")?.getAttribute("href")
    ).toBe("/stock/EXMP?tab=filings");
  });

  it("says that the offerings are not market-wide, with and without rows", async () => {
    const scope =
      "looks for share offerings of the tracked stocks only. This is not a market-wide list.";
    const filled = await markets({
      ipoLockupCalendar: async () => calendarReply([OFFERING]),
    });
    expect(bodyRows(filled, "share-offerings")).toHaveLength(1);
    expect(text(filled, "share-offerings")).toContain(scope);
    // The lockups come from the IPO prospectuses of the whole market.
    expect(text(filled, "ipo-lockups")).not.toContain("tracked stocks");
    const empty = await markets({
      ipoLockupCalendar: async () => calendarReply([]),
    });
    expect(text(empty, "share-offerings")).toContain(scope);
  });

  it("leaves an IPO without an expiry date out of the next 90 days", async () => {
    const container = await markets({
      ipoLockupCalendar: async () =>
        calendarReply([
          LOCKUP,
          catalyst({
            accessionNumber: "0001999999-26-000002",
            companyName: "Blank Check Corp.",
            eventDate: null,
            filedOn: "2026-12-23",
            lockupBasis: null,
            lockupDays: null,
          }),
        ]),
    });
    expect(bodyRows(container, "ipo-lockups")).toHaveLength(1);
    expect(text(container, "ipo-lockups")).not.toContain("Blank Check");
  });

  it("lists 15 rows until Show all, and names a company without a symbol", async () => {
    const rows = Array.from({ length: 16 }, (_, index) =>
      catalyst({
        accessionNumber: `0001999999-26-0001${String(index).padStart(2, "0")}`,
        companyName: `Company ${index}`,
        symbol: null,
      })
    );
    const container = await markets({
      ipoLockupCalendar: async (query) =>
        calendarReply(query.toDate === undefined ? [] : rows),
    });
    expect(bodyRows(container, "ipo-lockups")).toHaveLength(15);
    const button = block(
      container,
      "ipo-lockups"
    ).querySelector<HTMLButtonElement>("button");
    expect(button?.textContent).toBe("Show all 16");
    await act(async () => button?.click());
    expect(bodyRows(container, "ipo-lockups")).toHaveLength(16);
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(button?.textContent).toBe("Show the first 15");
    expect(text(container, "ipo-lockups")).toContain("Company 15");
    expect(
      block(container, "ipo-lockups").querySelector('a[href^="/stock/"]')
    ).toBeNull();
  });

  it("says that the calendar is cut at the row cap", async () => {
    const rows = Array.from({ length: 500 }, (_, index) =>
      catalyst({
        accessionNumber: `0001999999-26-${String(index).padStart(6, "0")}`,
      })
    );
    const container = await markets({
      ipoLockupCalendar: async () => calendarReply(rows),
    });
    expect(text(container, "ipo-lockups")).toContain(
      "Only the first 500 rows by date are listed"
    );
  });

  it("shows when each job last ran, or its blocked streak", async () => {
    const container = await markets({}, [
      runOf("fed-fomc-text"),
      runOf("sec-equity-catalysts", {
        blocked: {
          attempts: 2,
          nextRetryAt: new Date("2026-12-23T18:00:00.000Z"),
          since: new Date("2026-12-23T10:00:00.000Z"),
        },
        error: "HTTP 403 from efts.sec.gov",
        status: "blocked_upstream",
      }),
    ]);
    expect(text(container, "fomc-statement")).toContain(
      "The collector job last stored rows Dec 23, 6:10 AM ET."
    );
    expect(text(container, "fomc-projections")).toContain(
      "job last stored rows"
    );
    const lockups = text(container, "ipo-lockups");
    // The day the server counts from is not the age of the rows.
    expect(lockups).toContain("Days counted from 2026-12-23");
    expect(lockups).not.toContain("As of");
    expect(lockups).toContain(
      "Blocked upstream: HTTP 403 from efts.sec.gov since Dec 23, 5:00 AM ET."
    );
    expect(lockups).not.toContain("The collector run of");
  });

  it("keeps the other panels when one read fails", async () => {
    const container = await markets({
      fomcDiff: () =>
        Promise.reject({ code: "STORAGE_ERROR", message: "down" }),
    });
    expect(
      [...container.querySelectorAll("[data-openbb-error]")].map(
        (error) => error.textContent
      )
    ).toEqual(["FOMC changes unavailable. STORAGE_ERROR: down"]);
    expect(bodyRows(container, "ipo-lockups")).toHaveLength(1);
    const noCalendar = await markets({
      ipoLockupCalendar: () => Promise.reject(new Error("down")),
    });
    expect(noCalendar.querySelectorAll("[data-openbb-error]")).toHaveLength(2);
    expect(text(noCalendar, "fomc-statement")).toContain("Target range");
  });
});

describe("StockCatalysts", () => {
  it("shows both scores, their factors and the no-shares note", async () => {
    const container = await stock();
    const shown = text(container, "squeeze-dilution");
    const reply = squeezeReply();
    expect(shown).toContain(`${reply.squeezeScore} of 100`);
    expect(shown).toContain(`${reply.dilutionScore} of 100`);
    expect(shown).toContain("Days to cover is 9d (settlement 2026-12-15).");
    expect(shown).toContain("27 of 30");
    expect(shown).toContain("Vertex does not open share positions");
    expect(bodyRows(container, "squeeze-dilution")).toHaveLength(
      reply.factors.length
    );
  });

  it("does not present unread offering filings as a clean check", async () => {
    // A recent IPO of an untracked stock: the API leaves its offering filings out and says why.
    const container = await stock({
      shortSqueezeDilution: async () => squeezeReply({ catalysts: [LOCKUP] }),
    });
    const shown = text(container, "squeeze-dilution");
    expect(shown).not.toContain("of 40");
    expect(shown).toMatch(/Not used: [^.]*offering filings/u);
    expect(shown).toContain("No stored S-3 or 424B5 offering filings for");
    // With a filing list that was read, there is nothing to explain.
    expect(text(await stock(), "squeeze-dilution")).not.toContain("No stored");
  });

  it("names the source of a flag that is not in the text of the 10-Q", async () => {
    const container = await stock({
      secForensicDiff: async () =>
        forensicReply([
          ...quietSections("risk_factors"),
          ...quietSections("mda"),
          ...quietSections("auditor_controls"),
        ]),
    });
    const flags = block(container, "red-flags-10-q").querySelectorAll(
      "[data-red-flags] li"
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]?.textContent).toContain(
      "From the accounting checks (XBRL), not from the text of this filing."
    );
  });

  it("shows no number without signals", async () => {
    const container = await stock({
      shortSqueezeDilution: async () =>
        squeezeReply({
          catalysts: [],
          fundamentals: [],
          shortInterest: [],
          shortVolume: [],
        }),
    });
    const shown = text(container, "squeeze-dilution");
    expect(shown).toContain("Not scored");
    expect(shown).not.toContain("of 100");
    expect(shown).toContain(
      "No squeeze or dilution signal stored for this symbol."
    );
  });

  it("shows the flags, section changes and sources of each form", async () => {
    const secForensicDiff = vi.fn(async () => forensicReply());
    const container = await stock({ secForensicDiff });
    expect(secForensicDiff.mock.calls).toEqual([
      ["EXMP", "10-K"],
      ["EXMP", "10-Q"],
    ]);
    const annual = block(container, "red-flags-10-k");
    expect(annual.textContent).toContain("As of 2026-11-03");
    expect(annual.textContent).toContain("60 of 100");
    expect(annual.textContent).toContain("Compared with 2025-11-04");
    expect(annual.querySelectorAll("[data-red-flags] li")).toHaveLength(4);
    expect(annual.textContent).toContain("1,200 words (+200, +20%)");
    // Only the section whose text changed has sentences to open.
    const details = [...annual.querySelectorAll("details")];
    expect(details).toHaveLength(1);
    expect(details[0]?.textContent).toContain(
      "Our auditors raised substantial doubt about our ability to continue."
    );
    expect(text(container, "accounting-checks")).toContain("12.00% (flagged");
  });

  it("does not call an unread filing clean", async () => {
    const quiet = await stock({
      secForensicDiff: async () =>
        forensicReply(
          [
            ...quietSections("risk_factors"),
            ...quietSections("mda"),
            ...quietSections("auditor_controls"),
          ],
          []
        ),
    });
    expect(text(quiet, "red-flags-10-k")).toContain("Low, 0 of 100");
    expect(text(quiet, "red-flags-10-k")).toContain(
      "No red flag found in the sections read."
    );
    expect(text(quiet, "accounting-checks")).toContain(
      "No XBRL fundamentals of EXMP are stored."
    );
    const partly = await stock({
      secForensicDiff: async () => forensicReply(quietSections("mda"), []),
    });
    const shown = text(partly, "red-flags-10-k");
    expect(shown).toContain("Not scored");
    expect(shown).toContain(
      "Not read in this filing: Risk factors, Auditor and controls."
    );
    const none = await stock({
      secForensicDiff: async () => forensicReply([], []),
    });
    expect(text(none, "red-flags-10-q")).toContain(
      "No 10-Q of EXMP is stored. The SEC collector reads the tracked stocks only."
    );
    expect(text(none, "red-flags-10-q")).not.toContain(
      "Not read in this filing"
    );
  });

  it("offers no sentences to open when only a page number moved", async () => {
    const [current, earlier] = quietSections("mda");
    if (current === undefined || earlier === undefined)
      throw new Error("two filings expected");
    const container = await stock({
      secForensicDiff: async () =>
        forensicReply([
          {
            ...current,
            excerpt: `${current.excerpt}\n34`,
            sectionSha256: "c".repeat(64),
          },
          earlier,
        ]),
    });
    const annual = block(container, "red-flags-10-k");
    expect(annual.textContent).toContain("No full sentence added or removed");
    expect(annual.querySelector("details")).toBeNull();
  });

  it("says that a first filing has nothing to compare", async () => {
    const container = await stock({
      secForensicDiff: async () => forensicReply([NEW_RISK_FACTORS]),
    });
    const annual = block(container, "red-flags-10-k");
    expect(annual.textContent).toContain("No earlier 10-K to compare");
    expect(annual.querySelector("details")).toBeNull();
  });

  it("names how many sentences the reply leaves out", async () => {
    const reply = forensicReply();
    const container = await stock({
      secForensicDiff: async () => ({
        ...reply,
        sectionDiffs: reply.sectionDiffs.map((section) => ({
          ...section,
          addedCount: 40,
          contentChanged: true,
          removedCount: 0,
          removedSentences: [],
        })),
      }),
    });
    const [annual] = block(container, "red-flags-10-k").querySelectorAll(
      '[data-sentences="added"]'
    );
    expect(annual?.textContent).toMatch(/First \d+ of 40 listed\./u);
    expect(
      block(container, "red-flags-10-k").querySelector(
        '[data-sentences="removed"]'
      )?.textContent
    ).toBe("Removed (0)None");
  });

  it("lists the lockups and offerings of the symbol, newest first", async () => {
    const ipoLockupCalendar = vi.fn(async () =>
      calendarReply([OFFERING, LOCKUP])
    );
    const container = await stock({ ipoLockupCalendar });
    expect(ipoLockupCalendar).toHaveBeenCalledWith({
      fromDate: "2025-12-23",
      symbol: "EXMP",
    });
    const rows = [...bodyRows(container, "symbol-offerings")].map(
      (row) => row.textContent
    );
    expect(rows[0]).toContain("2026-12-28 (in 5 days)IPO lockup expiry");
    expect(rows[1]).toContain("2026-12-14 (9 days ago)At-the-market offering");
    expect(rows[1]).toContain("Not an IPO lockup");
  });

  it("shows when the SEC jobs last stored rows", async () => {
    const container = await stock(
      { ipoLockupCalendar: async () => calendarReply([]) },
      [
        runOf("sec-forensic-filings"),
        runOf("sec-equity-catalysts", { rowsWritten: 0, status: "partial" }),
      ]
    );
    expect(text(container, "red-flags-10-k")).toContain(
      "The collector job last stored rows Dec 23, 6:10 AM ET."
    );
    expect(text(container, "symbol-offerings")).toMatch(
      /stored for the last 365 days\..*The collector run of Dec 23, 6:10 AM ET stored no rows\.$/u
    );
  });

  it("names the stocks that the offerings cover, with and without rows", async () => {
    const scope =
      "looks for share offerings of the tracked stocks only. For other stocks it reads recent IPO prospectuses.";
    // A recent IPO of an untracked stock has a lockup row and no offering rows.
    const lockupOnly = await stock({
      ipoLockupCalendar: async () => calendarReply([LOCKUP]),
    });
    expect(bodyRows(lockupOnly, "symbol-offerings")).toHaveLength(1);
    expect(text(lockupOnly, "symbol-offerings")).toContain(scope);
    const empty = await stock({
      ipoLockupCalendar: async () => calendarReply([]),
    });
    expect(text(empty, "symbol-offerings")).toContain(scope);
  });

  it("describes a pre-pricing filing beside the priced one of the same company", async () => {
    const container = await stock({
      ipoLockupCalendar: async () =>
        calendarReply([
          LOCKUP,
          catalyst({
            accessionNumber: "0001999999-26-000002",
            eventDate: null,
            filedOn: "2026-06-01",
            formType: "S-1",
            lockupBasis: null,
            lockupDays: null,
          }),
        ]),
    });
    const [priced, registration] = [
      ...bodyRows(container, "symbol-offerings"),
    ].map((row) => row.textContent);
    expect(priced).toContain("2026-12-28 (in 5 days)");
    expect(registration).toContain("No date in this filing");
    expect(registration).toContain(
      "No window found in this pre-pricing filing"
    );
  });

  it("does not speak of rows below when a blocked job left the panel empty", async () => {
    const blocked = {
      blocked: {
        attempts: 2,
        nextRetryAt: new Date("2026-12-23T18:00:00.000Z"),
        since: new Date("2026-12-23T10:00:00.000Z"),
      },
      rowsWritten: 0,
      status: "blocked_upstream" as const,
    };
    const runs = [runOf("sec-forensic-filings", blocked)];
    const shown = text(await stock({}, runs), "red-flags-10-k");
    expect(shown).toContain("The rows below are from the last good run.");
    const empty = text(
      await stock({ secForensicDiff: async () => forensicReply([], []) }, runs),
      "red-flags-10-k"
    );
    expect(empty).toContain("Blocked upstream:");
    expect(empty).not.toContain("The rows below");
  });

  it("keeps one form and the accounting checks when the other form fails", async () => {
    const container = await stock({
      secForensicDiff: (_symbol, form) =>
        form === "10-K"
          ? Promise.reject(new Error("down"))
          : Promise.resolve(forensicReply()),
    });
    expect(container.querySelectorAll("[data-openbb-error]")).toHaveLength(1);
    expect(text(container, "red-flags-10-q")).toContain("60 of 100");
    expect(text(container, "accounting-checks")).toContain("$90M");
  });

  it("names each failed read with the symbol", async () => {
    const down = () =>
      Promise.reject({ code: "STORAGE_ERROR", message: "down" });
    const container = await stock({
      ipoLockupCalendar: down,
      secForensicDiff: down,
      shortSqueezeDilution: down,
    });
    expect(
      [...container.querySelectorAll("[data-openbb-error]")].map(
        (error) => error.textContent
      )
    ).toEqual([
      "EXMP squeeze and dilution score unavailable. STORAGE_ERROR: down",
      "EXMP 10-K red flags unavailable. STORAGE_ERROR: down",
      "EXMP 10-Q red flags unavailable. STORAGE_ERROR: down",
      "EXMP lockups and offerings unavailable. STORAGE_ERROR: down",
    ]);
  });
});
