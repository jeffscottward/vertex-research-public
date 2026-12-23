import { describe, expect, it } from "vitest";

import { newYorkTime } from "../server/merged-bars.ts";
import {
  dailyColumns,
  dayBars,
  type DayPlan,
  type Ohlc,
  sessionsOf,
} from "./bars.test-support.ts";
import { gapFillStatistics } from "./gap-fill.ts";
import type { OrbSettings } from "./opening-range.ts";
import { barsUntil, plannerClock, todayPlan } from "./today.ts";

const SETTINGS: OrbSettings = { barMinutes: 5, rangeMinutes: 15, targetR: 2 };
const FLAT: Ohlc = [100, 100, 100, 100];
const PRIOR: DayPlan = { day: "2026-12-08", open: [FLAT] };
const DAY = "2026-12-09";
const RANGE: readonly Ohlc[] = [
  [101, 103, 100.5, 102],
  [102, 104, 101, 102],
  [102, 103, 101, 102],
];

// One past gap up of 1% that filled the same day.
const ROWS =
  gapFillStatistics(
    dailyColumns([FLAT, [101, 102, 99, 101]]),
    "2026-10-01",
    DAY
  )?.rows ?? [];

const planAt = (
  minute: number,
  days: readonly DayPlan[],
  settings = SETTINGS,
  day = DAY
) => {
  const asOf = newYorkTime(day, minute);
  return todayPlan(
    sessionsOf(...days),
    plannerClock(asOf, settings.rangeMinutes),
    ROWS,
    settings,
    asOf
  );
};

const ready = (result: ReturnType<typeof planAt>) => {
  if (result.status !== "ready") throw new Error(result.reason);
  return result.plan;
};

describe("planner clock", () => {
  const at = (day: string, minute: number) =>
    plannerClock(newYorkTime(day, minute), 15);

  it("names the running session and its phase from 04:00 New York", () => {
    expect(at(DAY, 239)).toEqual({
      day: "2026-12-08",
      minute: 960,
      phase: "closed",
      priorDay: "2026-12-07",
    });
    expect(at(DAY, 240)).toMatchObject({ day: DAY, phase: "premarket" });
    expect(at(DAY, 570)).toMatchObject({ phase: "opening-range" });
    expect(at(DAY, 585)).toEqual({
      day: DAY,
      minute: 585,
      phase: "regular",
      priorDay: "2026-12-08",
    });
    expect(at(DAY, 960)).toMatchObject({ minute: 960, phase: "closed" });
  });

  it("uses the last session on weekends and the 13:00 close of early closes", () => {
    expect(at("2026-12-13", 600)).toMatchObject({
      day: "2026-12-11",
      phase: "closed",
      priorDay: "2026-12-10",
    });
    expect(at("2026-11-27", 780)).toMatchObject({
      day: "2026-11-27",
      minute: 780,
      phase: "closed",
      priorDay: "2026-11-25",
    });
  });
});

describe("today's plan", () => {
  it("shows an indicated gap with its fill history before the open", () => {
    const plan = ready(
      planAt(560, [
        PRIOR,
        {
          day: DAY,
          open: [],
          premarket: [
            [100, 101, 100, 100.5],
            [100.5, 101, 100, 101],
          ],
          until: 0,
        },
      ])
    );
    expect(plan).toMatchObject({
      breakout: null,
      bucket: "1-2",
      day: DAY,
      direction: "up",
      fill: { count: 1, rate: { rate: 1 } },
      filled: false,
      lastPrice: 101,
      open: 101,
      openIndicated: true,
      openingRange: null,
      phase: "premarket",
      priorClose: 100,
      priorDay: "2026-12-08",
      sides: [],
      source: "yahoo",
    });
    expect(plan.gapPct).toBeCloseTo(1, 10);
    // The last bucket runs to 09:30; the price is known at 09:20.
    expect(plan.lastAt).toEqual(newYorkTime(DAY, 560));
  });

  it("gives levels and structures once the range is complete, and the breakout that ended", () => {
    const today: DayPlan = {
      day: DAY,
      open: [...RANGE, [102, 105, 102, 105]],
      until: 585,
    };
    expect(ready(planAt(584, [PRIOR, today])).openingRange).toBeNull();
    const plan = ready(planAt(590, [PRIOR, today]));
    expect(plan).toMatchObject({
      breakout: { at: newYorkTime(DAY, 590), price: 105, side: "long" },
      openIndicated: false,
      openingRange: { high: 104, low: 100.5, rvol: null },
      phase: "regular",
    });
    expect(plan.lastAt).toEqual(newYorkTime(DAY, 590));
    expect(plan.sides).toEqual([
      {
        side: "long",
        stop: 100.5,
        structure: "call debit spread",
        target: 111,
        trigger: 104,
      },
      {
        side: "short",
        stop: 104,
        structure: "put debit spread",
        target: 93.5,
        trigger: 100.5,
      },
    ]);
    expect(ready(planAt(589, [PRIOR, today])).breakout).toBeNull();
  });

  it("reads the opening volume against earlier sessions", () => {
    const days = [
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-07",
      "2026-12-08",
    ].map((day): DayPlan => ({ day, open: [FLAT] }));
    const plan = ready(
      planAt(960, [...days, { day: DAY, open: RANGE, volume: 150 }])
    );
    expect(plan.openingRange?.rvol).toBe(1.5);
  });

  it("marks a gap as filled when the session trades back to the prior close", () => {
    const filledBy = (open: readonly Ohlc[]) =>
      ready(planAt(960, [PRIOR, { day: DAY, open }])).filled;
    expect(filledBy([[101, 102, 100, 101]])).toBe(true);
    expect(filledBy([[101, 102, 100.1, 101]])).toBe(false);
    expect(filledBy([[99, 100, 98, 99]])).toBe(true);
    expect(filledBy([[99, 99.9, 98, 99]])).toBe(false);
  });

  it("has no fill rate for a flat open, no side without a range and no short target under zero", () => {
    const flat = ready(planAt(960, [PRIOR, { day: DAY, open: [FLAT] }]));
    expect(flat).toMatchObject({ bucket: null, fill: null, sides: [] });
    const wide = ready(
      planAt(960, [PRIOR, { day: DAY, open: [[100, 150, 60, 100]] }], {
        ...SETTINGS,
        targetR: 3,
      })
    );
    expect(wide.sides.map((side) => side.side)).toEqual(["long"]);
  });

  it("says which bar is missing", () => {
    const reason = (days: readonly DayPlan[]) => planAt(600, days);
    expect(reason([PRIOR])).toEqual({
      reason: `No bar for ${DAY} yet`,
      status: "unavailable",
    });
    expect(reason([{ day: DAY, open: RANGE, until: 590 }])).toEqual({
      reason: "No closing bar for 2026-12-08",
      status: "unavailable",
    });
    expect(
      reason([
        { ...PRIOR, until: 700 },
        { day: DAY, open: RANGE },
      ])
    ).toMatchObject({ reason: "No closing bar for 2026-12-08" });
    // An after-hours print only.
    const [evening] = sessionsOf({ day: DAY, open: [FLAT], until: 570 });
    const [prior] = sessionsOf(PRIOR);
    if (evening === undefined || prior === undefined) throw new Error("days");
    const asOf = newYorkTime(DAY, 1000);
    expect(
      todayPlan(
        [prior, { ...evening, regular: [] }],
        plannerClock(asOf, 15),
        ROWS,
        SETTINGS,
        asOf
      )
    ).toEqual({ reason: `No session price for ${DAY}`, status: "unavailable" });
  });

  it("drops bars that start at or after the read", () => {
    const bars = dayBars({ day: DAY, open: [FLAT], until: 580 });
    expect(barsUntil(bars, newYorkTime(DAY, 580))).toHaveLength(2);
  });
});
