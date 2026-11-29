import type { SectorBreadthCalendar } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import { labSectorBreadthCalendar } from "../../lab/fixtures/lenses.ts";
import {
  bandFill,
  bandOf,
  cellText,
  dataDateText,
  footerText,
  freshnessBadge,
  lastRunText,
  monthSpans,
  SECTOR_BREADTH_BANDS,
  sessionRows,
} from "./view-model.ts";

const cell = (
  overrides: Partial<SectorBreadthCalendar["sectors"][number]["cells"][number]>
) => ({
  above: 49,
  eligible: 76,
  members: 76,
  session: "2026-11-27",
  status: "ok" as const,
  value: 64,
  ...overrides,
});

describe("bands", () => {
  it("puts each edge value in the upper band", () => {
    expect(
      [0, 19, 20, 39, 40, 59, 60, 79, 80, 100].map(
        (value) => bandOf(value).label
      )
    ).toEqual([
      "0 to 19%",
      "0 to 19%",
      "20 to 39%",
      "20 to 39%",
      "40 to 59%",
      "40 to 59%",
      "60 to 79%",
      "60 to 79%",
      "80 to 100%",
      "80 to 100%",
    ]);
    expect(bandOf(101).label).toBe("80 to 100%");
  });

  it("mixes a theme token at 45% or less", () => {
    expect(bandFill(bandOf(10))).toBe(
      "color-mix(in oklab, var(--color-destructive) 45%, transparent)"
    );
    for (const band of SECTOR_BREADTH_BANDS)
      expect(band.mix).toBeLessThanOrEqual(45);
  });
});

describe("cellText", () => {
  it("names the value and counts, or why there is no value", () => {
    expect(cellText("Technology", cell({}))).toBe(
      "Technology, 2026-11-27: 64% above the 20-day average (49 of 76 eligible, 76 members)"
    );
    expect(
      cellText(
        "Energy",
        cell({ eligible: 17, members: 21, status: "low-coverage", value: null })
      )
    ).toBe(
      "Energy, 2026-11-27: not enough prices, 17 of 21 members (needs 19)"
    );
    expect(
      cellText(
        "Energy",
        cell({ above: 0, eligible: 0, status: "no-data", value: null })
      )
    ).toBe("Energy, 2026-11-27: no stored prices");
  });
});

describe("monthSpans", () => {
  it("labels the first month and each January with the year", () => {
    expect(
      monthSpans([
        "2026-11-27",
        "2026-11-30",
        "2026-12-01",
        "2026-12-31",
        "2027-01-04",
      ])
    ).toEqual([
      { key: "2026-11", label: "Nov 2026", span: 2 },
      { key: "2026-12", label: "Dec", span: 2 },
      { key: "2027-01", label: "Jan 2027", span: 1 },
    ]);
  });
});

describe("calendar texts", () => {
  const calendar = labSectorBreadthCalendar();

  it("lists the sectors of one session with values or gap texts", () => {
    const third = calendar.sessions.at(-3) as string;
    const rows = sessionRows(calendar, third);
    expect(rows).toHaveLength(11);
    expect(rows[0]?.value).toMatch(/^\d+%$/u);
    expect(rows[2]?.value).toBe("Not enough prices");
    const gap = sessionRows(calendar, calendar.sessions[30] as string);
    expect(gap[0]).toMatchObject({ value: "No stored prices" });
    expect(gap[0]?.counts).toMatch(/^0 of 0 above, \d+ members$/u);
  });

  it("names freshness, the data date and the last run", () => {
    expect(freshnessBadge(calendar)).toEqual({
      label: "Current",
      tone: "success",
    });
    expect(
      freshnessBadge({
        ...calendar,
        expectedSession: "2026-11-30",
        freshness: "pending",
      })
    ).toEqual({
      label: "Pending: 2026-11-30 is stored by 19:30 ET",
      tone: "neutral",
    });
    expect(
      freshnessBadge({
        ...calendar,
        expectedSession: "2026-11-30",
        freshness: "stale",
      })
    ).toEqual({ label: "Stale: expected 2026-11-30", tone: "warning" });
    expect(dataDateText(calendar)).toBe(`Data through ${calendar.asOf}`);
    expect(dataDateText({ ...calendar, asOf: null })).toBe(
      "No session in the window has prices for every sector yet"
    );
    expect(lastRunText(calendar)).toBe(
      "Last run 2026-10-30 20:00 UTC: complete. 503 of 503 due members read, 0 failed, 0 not reached"
    );
    expect(lastRunText({ ...calendar, lastRun: null })).toBe(
      "No collection run recorded yet"
    );
  });

  it("states the sources, a failed list check and the backfill", () => {
    expect(footerText(calendar)).toBe(
      `Prices: Yahoo daily adjusted closes (raw closes when Yahoo sends none). Members: Wikipedia S&P 500 list, revision 1000001, accepted 2026-10-30 (503 members). Sessions before ${calendar.launchSession} use the member list of ${calendar.launchSession}. Research only.`
    );
    const rejected = {
      ...calendar,
      launchSession: calendar.sessions[0] as string,
      membership: {
        ...calendar.membership,
        lastAttempt: {
          at: "2026-11-01T21:00:00.000Z",
          reason: "380 rows (expected 495 to 510)",
          status: "rejected" as const,
        },
      },
    };
    expect(footerText(rejected)).toContain(
      "Last check 2026-11-01: rejected (380 rows (expected 495 to 510))."
    );
    expect(footerText(rejected)).not.toContain("Sessions before");
    const failed = {
      ...rejected,
      membership: {
        ...rejected.membership,
        lastAttempt: {
          at: "2026-11-02T02:00:00.000Z",
          reason: null,
          status: "failed" as const,
        },
      },
    };
    expect(footerText(failed)).toContain("Last check 2026-11-01: failed.");
    expect(footerText({ ...calendar, sessions: [] })).not.toContain(
      "Sessions before"
    );
  });
});
