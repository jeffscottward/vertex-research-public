import { describe, expect, it } from "vitest";

import { latestExecutions, parseIbkrClock } from "./ibkr-executions.ts";

describe("parseIbkrClock", () => {
  it("parses Eastern, UTC, non-Eastern IANA, and fallback zones accurately into America/New_York session time", () => {
    const eastern = parseIbkrClock("20261015 09:45:30 US/Eastern");
    expect(eastern).not.toBeNull();
    expect(eastern?.dateIso).toBe("2026-10-15");
    expect(eastern?.minutesFromMidnight).toBe(9 * 60 + 45);

    // 14:00:00 UTC in October (EDT = UTC-4) is 10:00:00 America/New_York
    const utc = parseIbkrClock("20261015 14:00:00 UTC");
    expect(utc?.dateIso).toBe("2026-10-15");
    expect(utc?.minutesFromMidnight).toBe(10 * 60);

    // 09:00:00 America/Chicago (CDT = UTC-5) is 10:00:00 America/New_York (EDT = UTC-4)
    const chicago = parseIbkrClock("20261015 09:00:00 America/Chicago");
    expect(chicago?.minutesFromMidnight).toBe(10 * 60);
    expect(chicago?.epochMs).toBe(utc?.epochMs);

    // Unknown zone falls back to America/New_York without throwing
    const fallback = parseIbkrClock("20261015 10:00:00 MARS/OLYMPUS");
    expect(fallback?.minutesFromMidnight).toBe(10 * 60);

    // No timezone suffix defaults to America/New_York
    const bare = parseIbkrClock("20261015 10:00:00");
    expect(bare?.minutesFromMidnight).toBe(10 * 60);

    expect(parseIbkrClock("not-a-timestamp")).toBeNull();
  });
});

describe("latestExecutions", () => {
  it("keeps the highest correction of each execution, in arrival order", () => {
    const rows = ["a.01", "b", "c.02", "a.02", ".5", "c.01", "d.x"].map(
      (execId) => ({ execId })
    );
    expect(latestExecutions(rows).map((row) => row.execId)).toEqual([
      "b",
      "c.02",
      "a.02",
      ".5",
      "d.x",
    ]);
  });
});
