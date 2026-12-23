import { describe, expect, it } from "vitest";

import type { OrbFilter, OrbRow } from "../contracts/intraday-planner.ts";
import { type DayPlan, type Ohlc, sessionsOf } from "./bars.test-support.ts";
import {
  firstBreakout,
  openingGapPct,
  openingRange,
  type OrbSettings,
  orbStatistics,
} from "./opening-range.ts";
import type { IntradaySession } from "./sessions.ts";

// Opening range of every plan below: high 102, low 98.
const RANGE: readonly Ohlc[] = [
  [100, 102, 99, 100],
  [100, 101, 98, 100],
  [100, 101, 99, 100],
];
const SETTINGS: OrbSettings = { barMinutes: 5, rangeMinutes: 15, targetR: 1 };
const DAY = "2026-12-08";

const only = (plan: DayPlan): IntradaySession =>
  sessionsOf(plan)[0] as IntradaySession;

const statistics = (
  days: readonly DayPlan[],
  settings = SETTINGS,
  today = "2026-12-31"
) => {
  const result = orbStatistics(sessionsOf(...days), settings, today);
  if (result.status !== "ready") throw new Error(result.reason);
  return result;
};

const rowOf = (
  rows: readonly OrbRow[],
  side: "long" | "short",
  filter: OrbFilter = "all"
): OrbRow =>
  rows.find((row) => row.side === side && row.filter === filter) as OrbRow;

const single = (after: readonly Ohlc[], settings = SETTINGS) =>
  statistics([{ day: DAY, open: [...RANGE, ...after] }], settings).rows;

describe("opening range", () => {
  it("spans the first bars and is null while one is missing", () => {
    expect(openingRange(only({ day: DAY, open: RANGE }), 15)).toEqual({
      high: 102,
      low: 98,
    });
    expect(
      openingRange(only({ day: DAY, open: RANGE, until: 575 }), 15)
    ).toBeNull();
  });

  it("breaks out on the first bar that closes outside, once that bar has ended", () => {
    const session = only({
      day: DAY,
      // A high above the range is no breakout; the close at 103 is.
      open: [...RANGE, [100, 105, 100, 101], [101, 103, 101, 103]],
    });
    const range = { high: 102, low: 98 };
    expect(firstBreakout(session, range, SETTINGS, 594)).toBeNull();
    expect(firstBreakout(session, range, SETTINGS, 595)).toEqual({
      endMinute: 595,
      endsAt: Date.parse("2026-12-08T14:55:00Z"),
      price: 103,
      side: "long",
    });
    // 15-minute bars wait for 10:00.
    expect(
      firstBreakout(session, range, { ...SETTINGS, barMinutes: 15 }, 600)
    ).toMatchObject({ endMinute: 600, side: "long" });
    expect(
      firstBreakout(only({ day: DAY, open: RANGE }), range, SETTINGS, 960)
    ).toBeNull();
  });
});

describe("breakout statistics", () => {
  it("ends a long at the target, one risk above the entry", () => {
    // Entry 103, stop 98, risk 5, target 108.
    expect(
      rowOf(
        single([
          [101, 103, 101, 103],
          [103, 108, 102, 107],
        ]),
        "long"
      )
    ).toMatchObject({
      averageR: 1,
      count: 1,
      heldAtClose: { rate: 1 },
      medianR: 1,
      stopFirst: 0,
      targetFirst: { rate: 1 },
      timeExit: 0,
    });
  });

  it("counts the stop when one bucket touches both levels, and fills a gap at the open", () => {
    const both = rowOf(
      single([
        [101, 103, 101, 103],
        [103, 109, 97, 100],
      ]),
      "long"
    );
    expect(both).toMatchObject({
      averageR: -1,
      heldAtClose: { rate: 0 },
      stopFirst: 1,
      targetFirst: { rate: 0 },
    });
    // Opens at 95.5, beyond the stop at 98: the loss is 7.5 on a risk of 5.
    expect(
      rowOf(
        single([
          [101, 103, 101, 103],
          [95.5, 96, 95, 96],
        ]),
        "long"
      ).averageR
    ).toBeCloseTo(-1.5, 10);
  });

  it("mirrors the short side", () => {
    // Entry 97, stop 102, risk 5, target 92.
    expect(
      rowOf(
        single([
          [99, 99, 97, 97],
          [97, 98, 92, 93],
        ]),
        "short"
      )
    ).toMatchObject({ averageR: 1, heldAtClose: { rate: 1 } });
    expect(
      rowOf(
        single([
          [99, 99, 97, 97],
          [97, 102, 96, 100],
        ]),
        "short"
      )
    ).toMatchObject({
      averageR: -1,
      heldAtClose: { rate: 0 },
      stopFirst: 1,
    });
  });

  it("exits at the close when neither level is reached", () => {
    const row = rowOf(
      single([
        [101, 103, 101, 103],
        [103, 105, 102, 104],
      ]),
      "long"
    );
    expect(row).toMatchObject({ stopFirst: 0, timeExit: 1 });
    expect(row.averageR).toBeCloseTo(0.2, 10);
  });

  it("uses the target multiple and checks exits after a 15-minute breakout bar ends", () => {
    const rows = single(
      [
        [101, 103, 101, 103],
        // Inside the 15-minute breakout bar: not an exit.
        [103, 120, 97, 103],
        [103, 103, 103, 103],
        [103, 113, 103, 113],
      ],
      { barMinutes: 15, rangeMinutes: 15, targetR: 2 }
    );
    expect(rowOf(rows, "long")).toMatchObject({
      averageR: 2,
      targetFirst: { rate: 1 },
    });
  });

  it("splits by gap direction and opening volume", () => {
    const quiet = (day: string): DayPlan => ({ day, open: RANGE });
    const result = statistics([
      ...[
        "2026-12-01",
        "2026-12-02",
        "2026-12-03",
        "2026-12-04",
        "2026-12-07",
      ].map(quiet),
      // Prior close 100, open 101: a 1% gap up, on twice the usual volume.
      {
        day: "2026-12-08",
        open: [[101, 102, 98, 100], ...RANGE.slice(1), [101, 103, 101, 103]],
        volume: 200,
      },
      // Prior close 103, open 100: a 2.9% gap down, then a long breakout.
      { day: "2026-12-09", open: [...RANGE, [101, 103, 101, 103]] },
      // Short with the gap down.
      { day: "2026-12-10", open: [...RANGE, [99, 99, 97, 97]] },
    ]);
    expect(result).toMatchObject({
      from: "2026-12-01",
      noBreakout: 5,
      sessions: 8,
      skipped: 0,
      sources: [{ sessions: 8, source: "yahoo" }],
      to: "2026-12-10",
    });
    const counts = (side: "long" | "short") =>
      (["all", "high-rvol", "with-gap", "against-gap"] as const).map(
        (filter) => rowOf(result.rows, side, filter).count
      );
    expect(counts("long")).toEqual([2, 1, 1, 1]);
    expect(counts("short")).toEqual([1, 0, 1, 0]);
    expect(rowOf(result.rows, "short", "high-rvol")).toMatchObject({
      averageR: null,
      heldAtClose: null,
      medianR: null,
      targetFirst: null,
    });
  });

  it("leaves out the planned day and broken sessions, and names the sources", () => {
    const days: DayPlan[] = [
      { day: "2026-12-07", open: RANGE, source: "stored" },
      { day: "2026-12-08", open: RANGE, until: 700 },
      { day: "2026-12-09", open: RANGE },
      { day: "2026-12-10", open: RANGE },
    ];
    expect(statistics(days, SETTINGS, "2026-12-10")).toMatchObject({
      sessions: 2,
      skipped: 1,
      sources: [
        { sessions: 1, source: "stored" },
        { sessions: 1, source: "yahoo" },
      ],
      to: "2026-12-09",
    });
    expect(orbStatistics([], SETTINGS, "2026-12-10")).toEqual({
      reason: "No whole intraday session in the available bars",
      status: "unavailable",
    });
  });

  it("measures a gap only against the session right before", () => {
    const [monday, tuesday, thursday] = sessionsOf(
      { day: "2026-12-07", open: RANGE },
      { day: "2026-12-08", open: [[103, 103, 103, 103]], until: 700 },
      { day: "2026-12-10", open: RANGE }
    ) as [IntradaySession, IntradaySession, IntradaySession];
    expect(openingGapPct(tuesday, monday)).toBeCloseTo(3, 10);
    expect(openingGapPct(thursday, tuesday)).toBeNull();
    expect(openingGapPct(monday, undefined)).toBeNull();
    expect(openingGapPct({ ...tuesday, regular: [] }, monday)).toBeNull();
    // Tuesday has no closing bar.
    expect(
      openingGapPct({ ...thursday, day: "2026-12-09" }, tuesday)
    ).toBeNull();
  });
});
