import { describe, expect, it } from "vitest";

import {
  STAPLES_RELATIVE_LOOKBACK_SESSIONS,
  StaplesRelativeSchema,
} from "./contracts/sector-rotation.ts";
import type { ClosePoint } from "./sector-rotation.ts";
import { staplesRelative } from "./staples-relative.ts";

// Fixtures are synthetic: weekday dates from 2025-01-06 and flat prices except the newest close.
const weekdays = (count: number, start = "2025-01-06"): string[] => {
  const out: string[] = [];
  const day = new Date(`${start}T00:00:00Z`);
  while (out.length < count) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6)
      out.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return out;
};

const NEEDED = STAPLES_RELATIVE_LOOKBACK_SESSIONS + 1;

/** `count` closes at `flat`, the newest one at `last`. */
const series = (
  dates: readonly string[],
  flat: number,
  last: number
): ClosePoint[] =>
  dates.map((date, index) => ({
    close: index === dates.length - 1 ? last : flat,
    date,
  }));

/** XLP and SPY over `count` sessions: both start at 100, the newest XLP and SPY closes given. */
const readout = (xlpLast: number, spyLast = 100, count = NEEDED) => {
  const dates = weekdays(count);
  return staplesRelative(
    series(dates, 100, xlpLast),
    series(dates, 100, spyLast)
  );
};

describe("staplesRelative", () => {
  it("is the warning zone above +5%, with the from and as-of dates", () => {
    const dates = weekdays(NEEDED);
    const result = readout(106);
    expect(result).toEqual({
      asOf: dates.at(-1),
      changePct: 6,
      fromDate: dates[0],
      reason: `XLP/SPY changed +6.00% over 252 sessions (${dates[0]} to ${dates.at(-1)}): above +5%, the warning zone.`,
      sessions: NEEDED,
      state: "staples_warning",
    });
    expect(StaplesRelativeSchema.parse(result)).toEqual(result);
  });

  it("counts exactly +5% as staples ahead and +5.01% as the warning zone", () => {
    expect(readout(105)).toMatchObject({
      changePct: 5,
      state: "staples_ahead",
    });
    expect(readout(105).reason).toMatch(/: above 0% and at or below \+5%\.$/u);
    expect(readout(105.01)).toMatchObject({
      changePct: 5.01,
      state: "staples_warning",
    });
  });

  it("is staples ahead just above 0% and S&P 500 ahead at exactly 0%", () => {
    expect(readout(100.01)).toMatchObject({
      changePct: 0.01,
      state: "staples_ahead",
    });
    const flat = readout(100);
    expect(flat).toMatchObject({ changePct: 0, state: "sp500_ahead" });
    expect(flat.reason).toMatch(/changed 0\.00% .*: at or below 0%\.$/u);
  });

  it("is S&P 500 ahead when the ratio fell, including a rise in SPY alone", () => {
    expect(readout(97)).toMatchObject({
      changePct: -3,
      state: "sp500_ahead",
    });
    const spyUp = readout(100, 110);
    expect(spyUp).toMatchObject({ changePct: -9.09, state: "sp500_ahead" });
    expect(spyUp.reason).toContain("changed -9.09%");
  });

  it("rounds a change smaller than 0.005 percentage point to 0, never -0", () => {
    const result = readout(99.999);
    expect(Object.is(result.changePct, 0)).toBe(true);
    expect(result.state).toBe("sp500_ahead");
  });

  it("counts only dates where both closes exist and are usable", () => {
    const dates = weekdays(NEEDED + 3);
    // XLP misses the first date, SPY misses the second, and the third has a zero XLP close: three
    // dates drop out, which leaves exactly 253 common sessions.
    const xlp = series(dates, 100, 108)
      .filter((point) => point.date !== dates[0])
      .map((point) =>
        point.date === dates[2] ? { ...point, close: 0 } : point
      );
    const spy = series(dates, 100, 100).filter(
      (point) => point.date !== dates[1]
    );
    // Unsorted input is accepted.
    const result = staplesRelative([...xlp].reverse(), spy);
    expect(result).toMatchObject({
      asOf: dates.at(-1),
      changePct: 8,
      fromDate: dates[3],
      sessions: NEEDED,
      state: "staples_warning",
    });
    // A newest XLP close without a SPY close is not the as-of date.
    const extra = staplesRelative(
      [...xlp, { close: 200, date: "2099-01-01" }],
      spy
    );
    expect(extra.asOf).toBe(dates.at(-1));
  });

  it("is insufficient history below 253 common sessions and says how many exist", () => {
    const dates = weekdays(STAPLES_RELATIVE_LOOKBACK_SESSIONS);
    const result = readout(120, 100, STAPLES_RELATIVE_LOOKBACK_SESSIONS);
    expect(result).toEqual({
      asOf: dates.at(-1),
      changePct: null,
      fromDate: null,
      reason:
        "252 common XLP and SPY sessions; 253 needed for a 252-session change.",
      sessions: 252,
      state: "insufficient_history",
    });
    expect(StaplesRelativeSchema.parse(result)).toEqual(result);
  });

  it("is insufficient history with no as-of date when nothing is shared", () => {
    expect(staplesRelative([], [])).toEqual({
      asOf: null,
      changePct: null,
      fromDate: null,
      reason:
        "0 common XLP and SPY sessions; 253 needed for a 252-session change.",
      sessions: 0,
      state: "insufficient_history",
    });
  });
});
