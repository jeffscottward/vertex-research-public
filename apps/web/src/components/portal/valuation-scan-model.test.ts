import { describe, expect, it } from "vitest";

import { LAB_VALUATION_SCAN } from "../../lab/fixtures/lenses.ts";
import {
  DEFAULT_SCAN_FILTERS,
  formatInsiderValue,
  formatRuleValue,
  insiderNote,
  insiderSummary,
  matchedSummary,
  runSummary,
  scanDataDates,
  scanListInput,
  sectorLine,
  VALUATION_SCAN_PAGE_LIMIT,
} from "./valuation-scan-model.ts";

const [sif] = LAB_VALUATION_SCAN.rows;
if (sif === undefined) throw new Error("lab scan has rows");

const insider = {
  buyers: 1,
  cluster: false,
  filings: 1,
  lastAcceptedAt: "2026-12-02T02:30:00.000Z",
  value: 950,
  valueIncomplete: false,
};

describe("valuation scan model", () => {
  it("turns the filters into the list input with the page limit", () => {
    expect(scanListInput(DEFAULT_SCAN_FILTERS)).toEqual({
      insider: "any",
      limit: VALUATION_SCAN_PAGE_LIMIT,
      list: "fullAndWide",
      priceToSalesUnder: "2",
      smallCapOnly: false,
    });
  });

  it("formats rule values: margin as a percent, ratios with two decimals", () => {
    expect(formatRuleValue("netMargin", 0.0612)).toBe("6.1%");
    expect(formatRuleValue("priceToSales", 0.456)).toBe("0.46");
    expect(formatRuleValue("priceToBook", null)).toBe("no data");
  });

  it("formats insider dollar values", () => {
    expect(formatInsiderValue(1_250_000)).toBe("$1.3M");
    expect(formatInsiderValue(412_000)).toBe("$412K");
    expect(formatInsiderValue(950.4)).toBe("$950");
  });

  it("summarizes insider buying with the New York date of the last filing", () => {
    // 02:30 UTC on Dec 2 is the evening of Dec 1 in New York.
    expect(insiderSummary(insider)).toBe("1 buyer, $950, last 2026-12-01");
    expect(
      insiderSummary({
        ...insider,
        buyers: 3,
        value: 2e6,
        valueIncomplete: true,
      })
    ).toBe("3 buyers, at least $2.0M, last 2026-12-01");
  });

  it("summarizes the run and the matched rows", () => {
    const { run } = LAB_VALUATION_SCAN;
    if (run === null) throw new Error("lab scan has a run");
    expect(runSummary(run)).toBe(
      "Scan of 2026-12-14: 2 full, 1 wide, 4100 outside, 900 missing data; 5003 of 5600 listed stocks screened (warrants, units and preferreds left out)."
    );
    expect(matchedSummary(812, 500)).toBe(
      "Showing 500 of 812 stocks that match the filters."
    );
    expect(matchedSummary(1, 1)).toBe("1 stock matches the filters.");
    expect(matchedSummary(0, 0)).toBe("0 stocks match the filters.");
  });

  it("describes insider coverage, a late Form 4 feed and a failed read", () => {
    const coverage = LAB_VALUATION_SCAN.insider;
    expect(insiderNote(coverage)).toEqual({
      text: "Insider buying: open-market purchases (SEC Form 4, code P) in the last 30 days.",
      tone: "info",
    });
    const late = insiderNote({ ...coverage, overdue: true });
    expect(late.tone).toBe("warning");
    expect(late.text).toContain(
      "The Form 4 data is behind (newest complete day 2026-12-13)"
    );
    expect(
      insiderNote({ ...coverage, newestCompleteDay: null, overdue: true }).text
    ).toContain("(no complete day stored yet)");
    const failed = insiderNote({ ...coverage, available: false });
    expect(failed.tone).toBe("warning");
    expect(failed.text).toContain("Insider data could not be read");
  });

  it("lists data dates and sector and industry, skipping missing parts", () => {
    expect(scanDataDates(sif)).toBe("TTM to 2026-09-30, balance 2026-09-30");
    expect(scanDataDates({ ...sif, balanceDate: null, ttmThrough: null })).toBe(
      ""
    );
    expect(sectorLine(sif)).toBe("Demo sector (fake) · Demo industry (fake)");
    expect(sectorLine({ ...sif, industry: null })).toBe("Demo sector (fake)");
  });
});
