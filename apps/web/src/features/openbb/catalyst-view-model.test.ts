import { describe, expect, it } from "vitest";

import {
  calendarReply,
  catalyst,
  DOTS,
  FUNDAMENTALS,
  fomcReply,
  forensicReply,
  LOCKUP,
  NEW_RISK_FACTORS,
  OFFERING,
  quietSections,
  STATEMENTS,
  squeezeReply,
} from "./catalyst-fixtures.ts";
import {
  accountingRows,
  calendarCapNotice,
  dotCellText,
  dotTable,
  eventDayText,
  factorLabel,
  flagText,
  horizonLabel,
  lastRunText,
  lockupText,
  missingSectionsText,
  newestEventsFirst,
  offeringText,
  QUADRANT_LABELS,
  scoreView,
  sentenceChangeText,
  signalsText,
  stanceText,
  targetRateText,
  toneText,
  wordCountText,
} from "./catalyst-view-model.ts";
import type { OpenbbRuns } from "./view-model.ts";

const present = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("missing value");
  return value;
};
const statementDiff = present(fomcReply().statementDiff);
const firstStatement = present(fomcReply(STATEMENTS.slice(0, 1)).statementDiff);
const dotShift = present(fomcReply().dotPlotShift);

const runOf = (
  status: OpenbbRuns[number]["status"],
  rowsWritten: number
): OpenbbRuns => [
  {
    blocked: null,
    error: null,
    finishedAt: new Date("2026-12-23T11:10:00.000Z"),
    id: "run-1",
    job: "fed-fomc-text",
    openbbVersion: "1.4.0",
    rowsReceived: 0,
    rowsWritten,
    startedAt: new Date("2026-12-23T11:09:00.000Z"),
    status,
    warnings: [],
  },
];

describe("lastRunText", () => {
  it("calls a run a collection only when it stored rows", () => {
    const run = (
      status: OpenbbRuns[number]["status"],
      rowsWritten: number,
      hasRows = true
    ) => lastRunText(runOf(status, rowsWritten), "fed-fomc-text", hasRows);
    expect(lastRunText([], "fed-fomc-text", true)).toBeNull();
    expect(run("ok", 12)).toBe(
      "The collector job last stored rows Dec 23, 6:10 AM ET."
    );
    expect(run("partial", 12)).toBe(
      "The collector job last stored rows Dec 23, 6:10 AM ET, with warnings."
    );
    for (const status of ["partial", "failed"] as const) {
      expect(run(status, 0)).toBe(
        "The collector run of Dec 23, 6:10 AM ET stored no rows. These rows are from an earlier run."
      );
      expect(run(status, 0, false)).toBe(
        "The collector run of Dec 23, 6:10 AM ET stored no rows."
      );
    }
  });
});

describe("FOMC texts", () => {
  it("shows the target range with its change", () => {
    expect(targetRateText(statementDiff)).toBe(
      "3.50% to 3.75% (-25 bps from 3.75% to 4.00%)"
    );
    expect(targetRateText({ ...statementDiff, targetRateChangeBps: 0 })).toBe(
      "3.50% to 3.75% (no change)"
    );
    expect(targetRateText(firstStatement)).toBe("3.50% to 3.75%");
    expect(targetRateText({ ...statementDiff, targetRateCurrent: null })).toBe(
      "No range found in this statement"
    );
    expect(
      targetRateText({
        ...statementDiff,
        targetRateChangeBps: null,
        targetRatePrevious: null,
      })
    ).toBe("3.50% to 3.75% (no range found in the earlier statement)");
  });

  it("names the term counts behind the tone", () => {
    expect(toneText(statementDiff)).toBe(
      "More hawkish by term count (hawkish +2, dovish 0)"
    );
    expect(toneText(firstStatement)).toBe("No earlier statement to compare");
  });

  it("shows a word count with its change", () => {
    expect(wordCountText(1200, null)).toBe("1,200 words");
    expect(wordCountText(1, 0)).toBe("1 word (no change)");
    expect(wordCountText(1200, 200, 20)).toBe("1,200 words (+200, +20%)");
    expect(wordCountText(1200, -5)).toBe("1,200 words (-5)");
  });

  it("puts the projection medians in rows by variable and columns by year", () => {
    const table = dotTable(dotShift.shifts);
    expect(table.horizons).toEqual(["2027", "2029", "longer_run"]);
    expect(table.horizons.map(horizonLabel)).toEqual([
      "2027",
      "2029",
      "Longer run",
    ]);
    expect(table.rows.map((row) => row.label)).toEqual([
      "Fed funds rate",
      "Core PCE inflation",
    ]);
    const cells = table.rows.map((row) =>
      table.horizons.map((horizon) => dotCellText(row.cells.get(horizon), true))
    );
    expect(cells).toEqual([
      ["3.40% (+30 bps)", "3.10% (new)", "3.00% (no change)"],
      ["2.50% (-10 bps)", "Not projected", "Not projected"],
    ]);
    expect(dotCellText(table.rows[0]?.cells.get("2027"), false)).toBe("3.40%");
  });

  it("explains the fed funds shift or why there is none", () => {
    expect(stanceText(dotShift)).toBe(
      "Fed funds medians moved +15 bps on average against 2026-09-16: hawkish shift."
    );
    const only = present(fomcReply([], DOTS.slice(0, 4)).dotPlotShift);
    expect(stanceText(only)).toBe("No earlier fed funds medians to compare.");
  });
});

describe("calendar texts", () => {
  it("counts the days to and from an event", () => {
    const day = (daysUntilEvent: number | null, eventDate: string | null) =>
      eventDayText({ daysUntilEvent, eventDate });
    expect(day(5, "2026-12-28")).toBe("2026-12-28 (in 5 days)");
    expect(day(0, "2026-12-23")).toBe("2026-12-23 (today)");
    expect(day(-1, "2026-12-22")).toBe("2026-12-22 (1 day ago)");
    expect(day(null, null)).toBe("No date in this filing");
  });

  it("says where a lockup comes from, and why one is missing", () => {
    expect(lockupText(LOCKUP)).toBe("180 days, from the prospectus");
    expect(lockupText(catalyst({ lockupBasis: "assumed_180d" }))).toBe(
      "180 days, assumed (none found)"
    );
    const noWindow = { eventDate: null, lockupBasis: null, lockupDays: null };
    // The collector leaves only a SPAC without a window once the IPO is priced.
    expect(lockupText(catalyst(noWindow))).toBe(
      "Runs from the business combination"
    );
    expect(lockupText(catalyst({ ...noWindow, formType: "S-1" }))).toBe(
      "No window found in this pre-pricing filing"
    );
    expect(lockupText(OFFERING)).toBe("Not an IPO lockup");
  });

  it("shows the parts of the size that the collector found", () => {
    expect(offeringText(LOCKUP)).toBe("$250M, 12.5M shares, ADSs or units");
    expect(offeringText(OFFERING)).toBe("$250M");
    expect(offeringText({ offeringAmountUsd: null, sharesOffered: 5000 })).toBe(
      "5K shares, ADSs or units"
    );
    expect(offeringText({ offeringAmountUsd: null, sharesOffered: null })).toBe(
      "Size not found"
    );
  });

  it("sorts by event day, newest first, and an undated event by its filing day", () => {
    const { items } = calendarReply([
      catalyst({ accessionNumber: "0001999999-26-000003" }),
      catalyst({ accessionNumber: "0001999999-26-000002" }),
      catalyst({
        accessionNumber: "0001999999-26-000004",
        eventDate: null,
        filedOn: "2026-12-30",
      }),
      OFFERING,
    ]);
    expect(
      newestEventsFirst(items).map((item) => item.accessionNumber.slice(-1))
    ).toEqual(["4", "2", "3", "9"]);
  });

  it("says when the list is cut at the row cap", () => {
    expect(calendarCapNotice(499)).toBeNull();
    expect(calendarCapNotice(500)).toBe(
      "Only the first 500 rows by date are listed; later ones are left out."
    );
  });
});

describe("red flag texts", () => {
  it("writes section keys as names", () => {
    expect(forensicReply().redFlags.map(flagText)).toEqual([
      "NEW Going concern / substantial doubt disclosure in Risk factors (2 hits).",
      "Off-balance-sheet / unconsolidated entity present in Risk factors (1 hit, delta +0).",
      "Item 1A Risk Factors expanded by +20% (200 words).",
      "High positive Sloan accruals ratio (0.12; net income exceeds operating cash flow by >= 5% of total assets). From the accounting checks (XBRL), not from the text of this filing.",
    ]);
  });

  it("gives no number when the score rests on too little data", () => {
    expect(scoreView(63, "high")).toEqual({
      text: "High, 63 of 100",
      tone: "destructive",
    });
    expect(scoreView(0, "insufficient_data")).toEqual({
      text: "Not scored",
      tone: "neutral",
    });
    expect(scoreView(null, "low").text).toBe("Low");
  });

  it("names the sections that were not read", () => {
    expect(missingSectionsText([])).toBeNull();
    expect(missingSectionsText(["risk_factors", "mda"])).toBe(
      "Not read in this filing: Risk factors, MD&A. A flag there would not show."
    );
  });

  it("tells changed, equal and uncompared sections apart", () => {
    const texts = Object.fromEntries(
      forensicReply().sectionDiffs.map((row) => [
        row.sectionKey,
        sentenceChangeText(row),
      ])
    );
    expect(texts).toEqual({
      auditor_controls: "Same text",
      mda: "Same text",
      risk_factors: "1 added, 1 removed",
    });
    // Only a page number moved: the section hash differs, but no sentence does.
    const [pageMoved] = forensicReply(
      quietSections("mda").map((row, index) =>
        index === 0
          ? {
              ...row,
              excerpt: `${row.excerpt}\n34`,
              sectionSha256: "c".repeat(64),
            }
          : row
      )
    ).sectionDiffs;
    expect(present(pageMoved).contentChanged).toBe(true);
    expect(sentenceChangeText(present(pageMoved))).toBe(
      "No full sentence added or removed"
    );
    const [alone] = forensicReply([NEW_RISK_FACTORS]).sectionDiffs;
    expect(sentenceChangeText(present(alone))).toBe(
      "No earlier section to compare"
    );
  });

  it("lists the accounting checks and names what cannot be computed", () => {
    expect(accountingRows(forensicReply().quantitativeChecks)).toEqual([
      ["Net income", "$90M"],
      ["Operating cash flow", "-$30M"],
      ["Accruals / total assets", "12.00% (flagged, limit 5%)"],
      ["Cash / long-term debt", "0.25"],
      ["Share count, 1 year", "Not computable from the stored filings"],
    ]);
    const checks = forensicReply([], []).quantitativeChecks;
    expect(new Set(accountingRows(checks).map(([, value]) => value))).toEqual(
      new Set(["Not computable from the stored filings"])
    );
    expect(
      accountingRows({
        ...checks,
        accrualsRatio: 0.0496,
        shareDilutionYoYPct: 4.5,
      }).slice(2)
    ).toEqual([
      ["Accruals / total assets", "4.96% (not flagged, limit 5%)"],
      ["Cash / long-term debt", "Not computable from the stored filings"],
      ["Share count, 1 year", "+4.5%"],
    ]);
  });
});

describe("squeeze and dilution texts", () => {
  it("does not call a moderate dilution score low", () => {
    const reply = squeezeReply({ catalysts: [OFFERING], fundamentals: [] });
    expect(reply.dilutionBand).toBe("moderate");
    expect(reply.quadrant).toBe("squeeze_with_low_dilution");
    expect(QUADRANT_LABELS[reply.quadrant]).toBe(
      "Squeeze pressure, dilution not elevated"
    );
  });

  it("names every factor of the scorer and keeps a code it has no name for", () => {
    const { factors } = squeezeReply({
      ftd: [
        {
          cusip: "000000000",
          price: 10,
          quantity: 1000,
          settlementDate: "2026-12-15",
          symbol: "EXMP",
        },
      ],
      fundamentals: [
        ...FUNDAMENTALS,
        ...(["2026-09-26", "2025-09-27"] as const).map((periodEnd, index) => ({
          ...present(FUNDAMENTALS[0]),
          filedOn: periodEnd,
          metric: "shares_outstanding" as const,
          periodEnd,
          value: index === 0 ? 110_000_000 : 100_000_000,
        })),
      ],
    });
    expect(factors).toHaveLength(8);
    for (const { code } of factors) expect(factorLabel(code)).not.toBe(code);
    expect(factorLabel("sec:later")).toBe("sec:later");
  });

  it("counts the signals with data and names the others", () => {
    expect(signalsText(squeezeReply())).toBe(
      "4 of 7 signals have data. Not used: short interest as % of shares, fails to deliver, share count growth."
    );
    expect(
      signalsText({ availableSignals: ["sec_ftd"], missingSignals: [] })
    ).toBe("1 of 1 signals have data.");
    expect(
      signalsText({ availableSignals: [], missingSignals: ["later_signal"] })
    ).toBe("0 of 1 signals have data. Not used: later_signal.");
    const none = squeezeReply({
      catalysts: [],
      fundamentals: [],
      shortInterest: [],
      shortVolume: [],
    });
    // Every signal of the scorer has a name here.
    expect(signalsText(none)).not.toContain("_");
  });
});
