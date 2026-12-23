import { describe, expect, it } from "vitest";

import { newYorkTime } from "../server/merged-bars.ts";
import { dayBars, type Ohlc, sessionsOf } from "./bars.test-support.ts";
import {
  type IntradaySession,
  intradaySessions,
  isWholeSession,
  joinBars,
  type PlannerBar,
  relativeVolume,
  sessionClose,
} from "./sessions.ts";

const FLAT: Ohlc = [100, 101, 99, 100];
// Monday to Friday of one full trading week, then the Monday after it.
const DAYS = [
  "2026-12-07",
  "2026-12-08",
  "2026-12-09",
  "2026-12-10",
  "2026-12-11",
  "2026-12-14",
] as const;
const only = (sessions: readonly IntradaySession[]): IntradaySession => {
  const [session] = sessions;
  if (session === undefined) throw new Error("no session");
  return session;
};

describe("intraday sessions", () => {
  it("joins 1-minute bars into 5-minute buckets on the New York clock", () => {
    const minutes = [1, 2, 3, 4, 5, 6].map(
      (price, index): PlannerBar => ({
        c: price,
        h: price + 0.5,
        l: price - 0.5,
        o: price,
        source: "stored",
        t: newYorkTime("2026-12-07", 571 + index).getTime(),
        v: 10,
      })
    );
    const session = only(intradaySessions(minutes));
    expect(session).toMatchObject({
      closeMinute: 960,
      day: "2026-12-07",
      premarket: [],
      source: "stored",
    });
    // 09:31 opens the first bucket, which still starts at 09:30.
    expect(session.regular).toEqual([
      {
        c: 4,
        h: 4.5,
        l: 0.5,
        minute: 570,
        o: 1,
        t: newYorkTime("2026-12-07", 570).getTime(),
        v: 40,
      },
      expect.objectContaining({ c: 6, minute: 575, o: 5, v: 20 }),
    ]);
    expect(session.last.c).toBe(6);
  });

  it("drops weekends, holidays and the hours before 04:00, and splits premarket from the session", () => {
    const at = (day: string, minute: number): PlannerBar => ({
      c: 1,
      h: 1,
      l: 1,
      o: 1,
      source: "yahoo",
      t: newYorkTime(day, minute).getTime(),
      v: 0,
    });
    const sessions = intradaySessions([
      at("2026-12-05", 600), // Saturday
      at("2026-12-07", 239),
      at("2026-12-07", 240),
      at("2026-12-07", 600),
      at("2026-12-07", 960),
      at("2026-12-25", 600), // Christmas
    ]);
    const session = only(sessions);
    expect(sessions).toHaveLength(1);
    expect(session.premarket.map((bar) => bar.minute)).toEqual([240]);
    expect(session.regular.map((bar) => bar.minute)).toEqual([600]);
    expect(session.last.minute).toBe(960);
  });

  it("follows daylight saving and early closes", () => {
    const july = only(sessionsOf({ day: "2026-07-07", open: [FLAT] }));
    expect(july.regular[0]?.t).toBe(Date.parse("2026-07-07T13:30:00Z"));
    const early = only(sessionsOf({ day: "2026-11-27", open: [FLAT] }));
    expect(early.closeMinute).toBe(780);
    expect(early.regular).toHaveLength(42);
    expect(isWholeSession(early, 15)).toBe(true);
  });

  it("keeps one source per day: the one of the newest bar", () => {
    const bars = [
      ...dayBars({ day: DAYS[0], open: [FLAT], until: 600 }),
      ...dayBars({ day: DAYS[0], open: [FLAT], source: "ibkr" }).slice(7),
    ];
    const session = only(intradaySessions(bars));
    expect(session.source).toBe("ibkr");
    expect(session.regular[0]?.minute).toBe(605);
    expect(isWholeSession(session, 5)).toBe(false);
  });

  it("counts a session as whole only with its range, its close and 90% of its buckets", () => {
    const bars = dayBars({ day: DAYS[0], open: [FLAT] });
    const without = (from: number, to: number) =>
      only(intradaySessions([...bars.slice(0, from), ...bars.slice(to)]));
    expect(isWholeSession(without(0, 0), 60)).toBe(true);
    expect(isWholeSession(without(20, 27), 15)).toBe(true);
    expect(isWholeSession(without(20, 28), 15)).toBe(false);
    expect(isWholeSession(without(1, 2), 15)).toBe(false);
    const running = without(77, 78);
    expect(sessionClose(running)).toBeNull();
    expect(isWholeSession(running, 15)).toBe(false);
  });

  it("joins buckets into longer bars counted from the open", () => {
    const session = only(
      sessionsOf({
        day: DAYS[0],
        open: [
          [1, 2, 0.5, 1.5],
          [1.5, 3, 1, 2],
          [2, 2.5, 0.4, 2.2],
          [2.2, 2.3, 2.1, 2.25],
        ],
        until: 585,
      })
    );
    const joined = joinBars(session.regular.slice(1), 15);
    expect(joined).toEqual([
      {
        c: 2.2,
        h: 3,
        l: 0.4,
        minute: 570,
        o: 1.5,
        t: newYorkTime(DAYS[0], 570).getTime(),
        v: 200,
      },
      expect.objectContaining({ c: 2.25, minute: 585, v: 100 }),
    ]);
  });
});

describe("relative volume", () => {
  const week = (volume: number, source: "ibkr" | "yahoo" = "yahoo") =>
    DAYS.slice(0, 5).map((day) => ({ day, open: [FLAT], source, volume }));

  it("compares a clock window with its average over earlier sessions of the same source", () => {
    const sessions = sessionsOf(...week(100), {
      day: DAYS[5],
      open: [FLAT],
      volume: 250,
    });
    const last = sessions[5] as IntradaySession;
    expect(relativeVolume(last, sessions.slice(0, 5), 570, 585)).toEqual({
      baselineSessions: 5,
      value: 2.5,
    });
    expect(relativeVolume(last, sessions.slice(1, 5), 570, 585)).toBeNull();
    const mixed = sessionsOf(...week(100, "ibkr"));
    expect(relativeVolume(last, mixed, 570, 585)).toBeNull();
  });

  it("does not take a session with missing bars or an early close for a quiet one", () => {
    const days = [...week(100), { day: DAYS[5], open: [FLAT], volume: 100 }];
    const sessions = sessionsOf(...days);
    const last = sessions[5] as IntradaySession;
    const holed = sessions
      .slice(0, 5)
      .map((session, index) =>
        index === 0
          ? { ...session, regular: session.regular.slice(0, 1) }
          : session
      );
    expect(relativeVolume(last, holed, 570, 600)).toBeNull();
    expect(relativeVolume(last, holed, 570, 575)?.value).toBe(1);
    const [early] = sessionsOf({ day: "2026-11-27", open: [FLAT] });
    expect(
      relativeVolume(
        last,
        [early as IntradaySession, ...sessions.slice(1, 5)],
        570,
        960
      )
    ).toBeNull();
  });

  it("treats zero volume as unknown", () => {
    const sessions = sessionsOf(...week(100), {
      day: DAYS[5],
      open: [FLAT],
      volume: 0,
    });
    const last = sessions[5] as IntradaySession;
    expect(relativeVolume(last, sessions.slice(0, 5), 570, 585)).toBeNull();
    const silent = sessionsOf(...week(0), { day: DAYS[5], open: [FLAT] });
    expect(
      relativeVolume(silent[5] as IntradaySession, silent.slice(0, 5), 570, 585)
    ).toBeNull();
  });
});
