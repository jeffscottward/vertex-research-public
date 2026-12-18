import { describe, expect, it } from "vitest";
import { findBarForDate } from "./chart-navigation.ts";
import type { DisplayCandle } from "./types.ts";

const makeBar = (iso: string): DisplayCandle => ({
  close: 100,
  high: 102,
  id: iso,
  low: 98,
  open: 100,
  timestamp: Date.parse(iso),
});

describe("findBarForDate", () => {
  const bars = [
    makeBar("2026-08-14T14:30:00Z"),
    makeBar("2026-08-14T15:30:00Z"),
    makeBar("2026-08-17T14:30:00Z"),
    makeBar("2026-08-19T14:30:00Z"),
  ];

  it("rejects malformed or nonexistent calendar dates and empty candles", () => {
    expect(findBarForDate(bars, "bad-date")).toEqual({
      message: "Enter a valid calendar date in YYYY-MM-DD format.",
      ok: false,
      reason: "invalid-date",
    });
    expect(findBarForDate(bars, "2026-02-30")).toEqual({
      message: "Enter a valid calendar date in YYYY-MM-DD format.",
      ok: false,
      reason: "invalid-date",
    });
    expect(findBarForDate([], "2026-08-14")).toEqual({
      message: "No bars loaded to jump to.",
      ok: false,
      reason: "empty-candles",
    });
  });

  it("checks range by UTC calendar day and returns the first bar of an exact matching day", () => {
    // First bar is at 14:30Z, not 00:00Z — exact day still matches first bar.
    expect(findBarForDate(bars, "2026-08-14")).toEqual({
      match: "exact",
      matchedDate: "2026-08-14",
      message: "Jumped to 2026-08-14 (exact match).",
      ok: true,
      timestamp: Date.parse("2026-08-14T14:30:00Z"),
    });
    expect(findBarForDate(bars, "2026-08-13")).toEqual({
      message: "Date precedes loaded range (earliest bar 2026-08-14).",
      ok: false,
      reason: "before-range",
    });
    expect(findBarForDate(bars, "2026-08-20")).toEqual({
      message: "Date follows loaded range (latest bar 2026-08-19).",
      ok: false,
      reason: "after-range",
    });
  });

  it("snaps non-trading days to the nearest bar and prefers the earlier day on exact ties", () => {
    // Aug 15 (Sat) is 1 day after Aug 14 and 2 days before Aug 17 -> Aug 14.
    expect(findBarForDate(bars, "2026-08-15")).toEqual({
      match: "nearest",
      matchedDate: "2026-08-14",
      message:
        "2026-08-15 is a non-trading day — jumped to nearest bar 2026-08-14.",
      ok: true,
      timestamp: Date.parse("2026-08-14T14:30:00Z"),
    });
    // Aug 16 (Sun) is 1 day before Aug 17 -> Aug 17.
    expect(findBarForDate(bars, "2026-08-16")).toEqual({
      match: "nearest",
      matchedDate: "2026-08-17",
      message:
        "2026-08-16 is a non-trading day — jumped to nearest bar 2026-08-17.",
      ok: true,
      timestamp: Date.parse("2026-08-17T14:30:00Z"),
    });
    // Aug 18 (Tue holiday) is equidistant from Aug 17 and Aug 19 -> earlier day (Aug 17) wins.
    expect(findBarForDate(bars, "2026-08-18")).toEqual({
      match: "nearest",
      matchedDate: "2026-08-17",
      message:
        "2026-08-18 is a non-trading day — jumped to nearest bar 2026-08-17.",
      ok: true,
      timestamp: Date.parse("2026-08-17T14:30:00Z"),
    });
  });
});
