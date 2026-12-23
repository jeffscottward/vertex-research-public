import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { FLOW_FAILED_BREAK_LEVELS } from "../contracts/flow-failed-breaks.ts";
import {
  type FailedBreakBar,
  type FailedBreakLevels,
  findFailedBreaks,
} from "./flow-failed-break-rules.ts";

const FixtureSchema = z.object({
  bars: z.array(
    z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()])
  ),
  levels: z.object({
    onh: z.number(),
    onl: z.number(),
    pdh: z.number(),
    pdl: z.number(),
  }),
  signals: z.array(
    z.tuple([
      z.number(),
      z.enum(["long", "short"]),
      z.array(z.enum(FLOW_FAILED_BREAK_LEVELS)),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
    ])
  ),
});

const NONE: FailedBreakLevels = { onh: null, onl: null, pdh: null, pdl: null };

/** Flat bars at 100 with a 1 point range; `changes` replaces [high, low, close] of single minutes. */
const bars = (
  changes: Readonly<Record<number, readonly [number, number, number]>>,
  from = 0,
  to = 445
): FailedBreakBar[] =>
  Array.from({ length: to - from }, (_, index) => {
    const minute = from + index;
    const [high, low, close] = changes[minute] ?? [101, 99, 100];
    return { close, high, low, minute };
  });

const minutesOf = (
  changes: Parameters<typeof bars>[0],
  levels: Partial<FailedBreakLevels>,
  through = 450
) =>
  findFailedBreaks(bars(changes), { ...NONE, ...levels }, through).map(
    (signal) => [signal.minute, signal.side, signal.levels.join("+")]
  );

describe("failed-break rules", () => {
  it("returns the signals of the Python study on the shared fixture", () => {
    const fixture = FixtureSchema.parse(
      JSON.parse(
        readFileSync(
          new URL(
            "../fixtures/flow-failed-break/session.json",
            import.meta.url
          ),
          "utf8"
        )
      )
    );
    const found = findFailedBreaks(
      fixture.bars.map(([minute, , high, low, close]) => ({
        close,
        high,
        low,
        minute,
      })),
      fixture.levels,
      450
    );
    expect(
      found.map((signal) => [
        signal.minute,
        signal.side,
        signal.levels,
        signal.level,
        signal.extreme,
        signal.extremeMinute,
        signal.close,
      ])
    ).toEqual(fixture.signals);
    expect(found.length).toBeGreaterThan(5);
  });

  it("marks a sweep that closes back inside, once per fixed level", () => {
    expect(
      findFailedBreaks(
        bars({ 32: [112, 99, 100], 92: [112, 99, 100] }),
        { ...NONE, pdh: 110 },
        450
      ).filter((signal) => signal.levels.includes("PDH"))
    ).toEqual([
      {
        close: 100,
        extreme: 112,
        extremeMinute: 32,
        level: 110,
        levels: ["PDH", "SH"],
        minute: 35,
        side: "short",
      },
    ]);
  });

  it("needs one tick beyond the level and a close inside within three candles", () => {
    expect(minutesOf({ 2: [110, 99, 100] }, { pdh: 110 })).toEqual([]);
    const outside = (to: number) =>
      Object.fromEntries(
        Array.from({ length: to }, (_, index) => [
          index,
          [113, 111, 112] as const,
        ])
      );
    expect(minutesOf(outside(10), { pdh: 110 })[0]).toEqual([
      15,
      "short",
      "PDH",
    ]);
    expect(
      minutesOf(outside(15), { pdh: 110 }).filter(([, , l]) => l === "PDH")
    ).toEqual([]);
  });

  it("keeps the farthest extreme and the nearest level when several levels confirm", () => {
    const [signal] = findFailedBreaks(
      bars({ 2: [109, 99, 108.5], 4: [109, 99, 108.5], 7: [112, 99, 100] }),
      { ...NONE, onh: 108, pdh: 110 },
      450
    );
    expect(signal).toMatchObject({
      extreme: 112,
      extremeMinute: 7,
      level: 110,
      levels: ["PDH", "ONH"],
      minute: 10,
    });
    const [low] = findFailedBreaks(
      bars({ 2: [101, 91, 91.5], 4: [101, 91, 91.5], 7: [101, 88, 100] }),
      { ...NONE, onl: 90, pdl: 92 },
      450
    );
    expect(low).toMatchObject({
      extreme: 88,
      level: 90,
      levels: ["PDL", "ONL"],
      side: "long",
    });
  });

  it("uses a session extreme only after 15 minutes and lets it form again", () => {
    expect(minutesOf({ 20: [101, 90, 100], 32: [101, 88, 100] }, {})).toEqual([
      [25, "long", "SL"],
    ]);
    expect(
      minutesOf(
        { 20: [101, 90, 100], 37: [101, 88, 100], 60: [101, 86, 100] },
        {}
      )
    ).toEqual([
      [25, "long", "SL"],
      [40, "long", "SL"],
      [65, "long", "SL"],
    ]);
  });

  it("drops a candle that confirms both sides", () => {
    expect(minutesOf({ 2: [112, 88, 100] }, { pdh: 110, pdl: 90 })).toEqual([]);
  });

  it("never uses a candle that is still forming or ends after 16:25", () => {
    const sweep = { 2: [112, 99, 100] as const };
    expect(minutesOf(sweep, { pdh: 110 }, 4)).toEqual([]);
    expect(minutesOf(sweep, { pdh: 110 }, 5)).toEqual([[5, "short", "PDH"]]);
    expect(minutesOf({ 416: [112, 99, 100] }, { pdh: 110 })).toEqual([]);
  });

  it("ignores overnight bars and freezes the session extreme, used once, at 16:00", () => {
    expect(
      findFailedBreaks(bars({ [-10]: [200, 1, 100] }, -30, 30), NONE, 30)
    ).toEqual([]);
    const late = findFailedBreaks(
      bars({ 100: [105, 99, 100], 401: [106, 99, 100], 411: [106, 99, 100] }),
      NONE,
      450
    ).filter((signal) => signal.minute > 390);
    expect(late.map((signal) => [signal.minute, signal.level])).toEqual([
      [405, 105],
    ]);
  });
});
