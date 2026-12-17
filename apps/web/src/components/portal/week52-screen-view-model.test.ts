import type { Week52ScreenOutput } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  formatWeek52Row,
  formatWeek52Volume,
  parseMinAboveLow,
  parseOptionalPct,
  WEEK52_SORT_OPTIONS,
  week52SummaryLine,
} from "./week52-screen-view-model.ts";

describe("week52-screen-view-model", () => {
  it("formats volumes across null, raw, K, M, and B magnitudes", () => {
    expect(WEEK52_SORT_OPTIONS.map((opt) => opt.value)).toEqual([
      "volume",
      "pctAboveLow",
      "pctBelowHigh",
    ]);
    expect(formatWeek52Volume(null)).toBe("Not reported");
    expect(formatWeek52Volume(520)).toBe("520");
    expect(formatWeek52Volume(12_400)).toBe("12.4K");
    expect(formatWeek52Volume(3_450_000)).toBe("3.45M");
    expect(formatWeek52Volume(1_250_000_000)).toBe("1.25B");
  });

  it("formats rows and summary lines cleanly", () => {
    const formatted = formatWeek52Row({
      asOf: "2026-12-10",
      avgVolume20: 1_500_000,
      barCount: 252,
      close: 190,
      high52: 200,
      latestVolume: 2_100_000,
      low52: 100,
      pctAboveLow: 90,
      pctBelowHigh: 5,
      rangePositionPct: 90,
      symbol: "NVDA",
    });
    expect(formatted).toEqual({
      asOf: "2026-12-10",
      avgVolume20Text: "1.50M",
      closeText: "$190.00",
      high52Text: "$200.00",
      latestVolumeText: "2.10M",
      low52Text: "$100.00",
      pctAboveLowText: "+90.0%",
      pctBelowHighText: "-5.0%",
      rangePositionText: "90%",
      symbol: "NVDA",
    });

    const flat = formatWeek52Row({
      asOf: "2026-12-10",
      avgVolume20: null,
      barCount: 252,
      close: 100,
      high52: 100,
      latestVolume: null,
      low52: 100,
      pctAboveLow: 0,
      pctBelowHigh: 0,
      rangePositionPct: null,
      symbol: "FLAT",
    });
    expect(flat.rangePositionText).toBe("Flat range");

    const base: Week52ScreenOutput = {
      asOf: "2026-12-10",
      generatedAt: "2026-12-10T21:00:00Z",
      limit: 50,
      matchedCount: 4,
      maxPctBelowHigh: null,
      minPctAboveLow: 70,
      rows: [],
      skippedShortSeries: 2,
      sortBy: "volume",
      universeSize: 12,
    };
    expect(week52SummaryLine(base)).toBe(
      "4 of 12 stored Postgres 1d series matched · 2 short/invalid skipped · as of 2026-12-10"
    );
    expect(
      week52SummaryLine({ ...base, asOf: null, skippedShortSeries: 0 })
    ).toBe("4 of 12 stored Postgres 1d series matched · no eligible dates");
  });

  it("parses numeric filter inputs safely with fallbacks", () => {
    expect(parseOptionalPct("")).toBeUndefined();
    expect(parseOptionalPct("15")).toBe(15);
    expect(parseOptionalPct("-1")).toBeUndefined();
    expect(parseOptionalPct("150")).toBeUndefined();
    expect(parseOptionalPct("abc")).toBeUndefined();

    expect(parseMinAboveLow("")).toBe(70);
    expect(parseMinAboveLow("85")).toBe(85);
    expect(parseMinAboveLow("-5", 50)).toBe(50);
    expect(parseMinAboveLow("1200")).toBe(70);
  });
});
