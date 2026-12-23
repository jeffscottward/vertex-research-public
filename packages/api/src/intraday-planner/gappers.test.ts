import { describe, expect, it } from "vitest";

import type { Gapper, GapperFiling } from "../contracts/intraday-planner.ts";
import type {
  MarketNewsHeadline,
  MarketNewsHeadlineTag,
} from "../contracts/market-news.ts";
import { newYorkTime } from "../server/merged-bars.ts";
import { type DayPlan, type Ohlc, sessionsOf } from "./bars.test-support.ts";
import {
  catalystOf,
  gapperRvol,
  gapperScore,
  rankGappers,
  strongestFirst,
} from "./gappers.ts";
import { plannerClock } from "./today.ts";

const AT = new Date("2026-12-09T13:00:00Z");
const filing = (...codes: readonly string[]): GapperFiling => ({
  dateOnly: false,
  filedAt: AT,
  items: codes.map((code) => ({ code, label: code })),
  source: "edgar",
  title: "Test filed a 8-K",
  url: "https://www.sec.gov/a",
});
const headline = (
  title: string,
  ...tags: MarketNewsHeadlineTag[]
): MarketNewsHeadline => ({
  publishedAt: AT,
  publisher: null,
  source: "reuters",
  tags,
  title,
  url: null,
});

describe("catalyst class", () => {
  it("takes the strongest item and lets an 8-K outrank headlines of its class", () => {
    expect(catalystOf([filing("9.01", "2.02")], [], false)).toEqual({
      kind: "earnings",
      secConfirmed: true,
      status: "found",
    });
    expect(catalystOf([filing("8.01")], [], true)).toMatchObject({
      kind: "other-8k",
      secConfirmed: true,
    });
    expect(
      catalystOf([filing("5.02")], [headline("a", "earnings")], false)
    ).toMatchObject({ kind: "executive", secConfirmed: true });
    expect(catalystOf([], [headline("a", "legal", "guidance")], false)).toEqual(
      { kind: "earnings", secConfirmed: false, status: "found" }
    );
    expect(catalystOf([], [headline("a")], false)).toMatchObject({
      kind: "headline",
    });
  });

  it("separates no catalyst from a source that failed", () => {
    expect(catalystOf([], [], false)).toEqual({ status: "none" });
    expect(catalystOf([], [], true)).toEqual({ status: "unknown" });
  });

  it("lists the headlines that support the class first", () => {
    expect(
      strongestFirst([
        headline("plain"),
        headline("analyst", "analyst"),
        headline("deal", "legal", "deal"),
      ]).map((entry) => entry.title)
    ).toEqual(["deal", "analyst", "plain"]);
  });
});

describe("gapper relative volume", () => {
  const FLAT: Ohlc = [100, 100, 100, 100];
  const days = (premarketVolume: number, volume: number): DayPlan[] =>
    ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"].map(
      (day) => ({
        day,
        open: [FLAT],
        premarket: [FLAT, FLAT],
        premarketVolume,
        volume,
      })
    );
  const today = (premarketVolume: number, volume: number): DayPlan => ({
    day: "2026-12-09",
    open: [FLAT],
    premarket: [FLAT, FLAT],
    premarketVolume,
    until: 580,
    volume,
  });
  const clockAt = (minute: number) =>
    plannerClock(newYorkTime("2026-12-09", minute), 15);

  it("compares the premarket up to the last finished bucket", () => {
    const sessions = sessionsOf(...days(10, 100), today(30, 100));
    expect(gapperRvol(sessions, clockAt(567), "ibkr")).toEqual({
      baselineSessions: 5,
      basis: "premarket",
      source: "ibkr",
      status: "ready",
      value: 3,
    });
    // No session bucket has finished at 09:33.
    expect(gapperRvol(sessions, clockAt(573), "ibkr")).toMatchObject({
      basis: "premarket",
    });
  });

  it("compares the session after the open", () => {
    const sessions = sessionsOf(...days(0, 100), today(0, 50));
    expect(gapperRvol(sessions, clockAt(580), "yahoo")).toMatchObject({
      basis: "session",
      value: 0.5,
    });
  });

  it("says why there is none", () => {
    const sessions = sessionsOf(...days(0, 100), today(0, 100));
    expect(gapperRvol(sessions, clockAt(565), "yahoo")).toEqual({
      reason: "Yahoo has no premarket volume",
      status: "unavailable",
    });
    const reason = "Too little volume history for this time of day";
    expect(gapperRvol(sessions, clockAt(565), "ibkr")).toMatchObject({
      reason,
    });
    expect(gapperRvol([], clockAt(600), "yahoo")).toMatchObject({ reason });
  });
});

describe("gapper score", () => {
  const rvol = (value: number) => ({
    baselineSessions: 20,
    basis: "session" as const,
    source: "yahoo" as const,
    status: "ready" as const,
    value,
  });
  const missing = { reason: "x", status: "unavailable" as const };

  it("adds capped parts and gives no points for missing values", () => {
    expect(
      gapperScore(-25, rvol(9), {
        kind: "earnings",
        secConfirmed: true,
        status: "found",
      })
    ).toEqual({ score: 100, scoreParts: { catalyst: 40, gap: 30, rvol: 30 } });
    expect(
      gapperScore(5, rvol(2.5), {
        kind: "earnings",
        secConfirmed: false,
        status: "found",
      })
    ).toEqual({ score: 50, scoreParts: { catalyst: 20, gap: 15, rvol: 15 } });
    expect(gapperScore(5, missing, { status: "unknown" })).toEqual({
      score: 15,
      scoreParts: { catalyst: 0, gap: 15, rvol: 0 },
    });
  });

  it("ranks by score, then gap size, then name", () => {
    const gapper = (symbol: string, score: number, gapPct: number) =>
      ({ gapPct, score, symbol }) as Gapper;
    expect(
      rankGappers([
        gapper("CCC", 10, 2),
        gapper("BBB", 10, 2),
        gapper("DDD", 10, -3),
        gapper("AAA", 20, 1),
      ]).map((entry) => entry.symbol)
    ).toEqual(["AAA", "DDD", "BBB", "CCC"]);
  });
});
