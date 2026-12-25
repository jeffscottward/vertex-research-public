import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  type CalendarResult,
  newYorkTime,
  parseNyseCalendar,
  restartWindow,
  type WindowDecision,
} from "./market-window.ts";

const REAL = readFileSync(
  fileURLToPath(
    new URL("../../infra/quant-vps/web/nyse-calendar.txt", import.meta.url)
  ),
  "utf8"
);
const calendar = parseNyseCalendar(REAL);
const at = (iso: string): WindowDecision =>
  restartWindow(new Date(iso), calendar);

describe("parseNyseCalendar", () => {
  it("reads the tracked NYSE calendar", () => {
    expect(calendar.ok).toBe(true);
    if (!calendar.ok) return;
    expect(calendar.calendar.firstYear).toBe(2025);
    expect(calendar.calendar.lastYear).toBe(2028);
    expect(calendar.calendar.closed.has("2026-11-26")).toBe(true);
    expect(calendar.calendar.closed.has("2026-11-27")).toBe(false);
  });

  it.each([
    ["", "no years line"],
    ["years 2026-2026\nyears 2026-2026", "line 2: second years line"],
    ["years 2027-2026", "line 1: years range is reversed"],
    [
      "years 2026-2026\n2026-01-01 open",
      'line 2: cannot read "2026-01-01 open"',
    ],
    [
      "years 2026-2026\n2026-02-30 closed",
      "line 2: 2026-02-30 is not a calendar date",
    ],
    [
      "years 2026-2026\n2026-12-24 early:2400",
      "line 2: early close time is not a time",
    ],
    [
      "years 2026-2026\n2026-12-24 early:1360",
      "line 2: early close time is not a time",
    ],
    [
      "# c\n\n2025-12-25 closed # x\nyears 2026-2026",
      "line 3: date outside the years range",
    ],
  ])("fails the whole file on a bad line: %j", (text, error) => {
    expect(parseNyseCalendar(text)).toEqual({ error, ok: false });
  });
});

describe("newYorkTime", () => {
  it("names the New York wall clock in summer and winter time", () => {
    expect(newYorkTime(new Date("2026-07-01T11:00:00Z"))).toMatchObject({
      date: "2026-07-01",
      hhmm: 700,
      weekday: 3,
    });
    expect(newYorkTime(new Date("2026-11-29T21:05:00Z"))).toMatchObject({
      date: "2026-11-29",
      hhmm: 1605,
      label: "2026-11-29 Sun 16:05 EST",
      weekday: 7,
    });
  });
});

describe("restartWindow", () => {
  it("allows a restart off hours on a trading day", () => {
    expect(at("2026-12-01T11:59:00Z")).toMatchObject({ allowed: true }); // Tue 06:59 EST
    expect(at("2026-12-02T00:00:00Z")).toMatchObject({ allowed: true }); // Tue 19:00 EST
    expect(at("2026-12-02T03:00:00Z").reason).toMatch(/^outside 07:00-19:00/u);
  });

  it("blocks 07:00-19:00 New York time on a trading day, early close days included", () => {
    expect(at("2026-12-01T12:00:00Z")).toMatchObject({ allowed: false }); // Tue 07:00
    expect(at("2026-12-01T23:59:00Z").reason).toMatch(/^NYSE trading day/u); // Tue 18:59
    expect(at("2026-11-27T19:00:00Z")).toMatchObject({ allowed: false }); // early close, 14:00
    expect(at("2026-11-27T23:59:00Z")).toMatchObject({ allowed: false }); // early close, 18:59
  });

  it("allows weekends and NYSE full-day closures", () => {
    expect(at("2026-11-28T15:00:00Z").reason).toMatch(/^weekend/u); // Saturday
    expect(at("2026-11-29T15:00:00Z").reason).toMatch(/^weekend/u); // Sunday
    expect(at("2026-11-26T15:00:00Z").reason).toMatch(/^NYSE closed all day/u); // Thanksgiving
  });

  it("fails closed when the calendar is unreadable or does not cover the year", () => {
    const broken: CalendarResult = { error: "no years line", ok: false };
    expect(
      restartWindow(new Date("2026-11-26T15:00:00Z"), broken)
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining("cannot be read (no years line)"),
    });
    expect(at("2029-01-03T15:00:00Z")).toMatchObject({
      allowed: false,
      reason: expect.stringContaining("covers 2025-2028 only"),
    });
    expect(at("2024-01-03T15:00:00Z")).toMatchObject({ allowed: false });
  });
});
