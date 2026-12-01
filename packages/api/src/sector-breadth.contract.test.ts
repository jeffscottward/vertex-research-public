import { describe, expect, it } from "vitest";

import { appContract } from "./contract.ts";
import {
  SECTOR_BREADTH_CALENDAR_SESSIONS,
  SectorBreadthCalendarInputSchema,
  SectorBreadthCalendarSchema,
  SectorBreadthCollectInputSchema,
  SectorBreadthCollectOutputSchema,
} from "./contracts/sector-breadth.ts";
import { SECTOR_ROTATION_SECTORS } from "./contracts/sector-rotation.ts";
import { calendarSessions } from "./sector-breadth.ts";

const SESSIONS = calendarSessions(
  "2026-11-27",
  SECTOR_BREADTH_CALENDAR_SESSIONS
);

const calendar = (cell: Record<string, unknown> = {}) => ({
  asOf: "2026-11-27",
  expectedSession: "2026-11-27",
  freshness: "current",
  lastRun: {
    at: "2026-11-27T21:51:00.000Z",
    status: "complete",
    summary: "503 of 503 members fetched",
  },
  launchSession: "2026-11-30",
  membership: {
    acceptedAt: "2026-11-30T21:50:00.000Z",
    lastAttempt: {
      at: "2026-11-30T21:50:00.000Z",
      reason: null,
      status: "accepted",
    },
    memberCount: 503,
    revisionId: 1_384_572_480,
  },
  sectors: SECTOR_ROTATION_SECTORS.map((sector) => ({
    cells: SESSIONS.map((session) => ({
      above: 12,
      eligible: 20,
      members: 21,
      session,
      status: "ok",
      value: 60,
      ...cell,
    })),
    name: sector.name,
    symbol: sector.symbol,
  })),
  sessions: SESSIONS,
});

describe("sectorBreadth contract", () => {
  it("is registered with calendar and collect", () => {
    expect(Object.keys(appContract.sectorBreadth).sort()).toEqual([
      "calendar",
      "collect",
    ]);
  });

  it("accepts a full calendar and every cell state", () => {
    expect(SectorBreadthCalendarSchema.parse(calendar()).sectors).toHaveLength(
      11
    );
    expect(
      SectorBreadthCalendarSchema.safeParse(
        calendar({ status: "low-coverage", value: null })
      ).success
    ).toBe(true);
    expect(
      SectorBreadthCalendarSchema.safeParse(
        calendar({ above: 0, eligible: 0, status: "no-data", value: null })
      ).success
    ).toBe(true);
    expect(
      SectorBreadthCalendarSchema.safeParse({ ...calendar(), lastRun: null })
        .success
    ).toBe(true);
    expect(SectorBreadthCalendarInputSchema.parse({})).toEqual({});
  });

  it.each([
    ["a value above 100", { value: 101 }],
    ["above greater than eligible", { above: 21 }],
    ["eligible greater than members", { eligible: 22 }],
    ["a value on a gap", { status: "low-coverage" }],
    ["an ok cell without a value", { value: null }],
  ])("refuses %s", (_name, cell) => {
    expect(SectorBreadthCalendarSchema.safeParse(calendar(cell)).success).toBe(
      false
    );
  });

  it("refuses an unknown sector key and a short window", () => {
    const unknown = calendar();
    unknown.sectors[0] = {
      ...(unknown.sectors[0] as (typeof unknown.sectors)[number]),
      symbol: "XLZ" as never,
    };
    expect(SectorBreadthCalendarSchema.safeParse(unknown).success).toBe(false);
    expect(
      SectorBreadthCalendarSchema.safeParse({
        ...calendar(),
        sessions: SESSIONS.slice(1),
      }).success
    ).toBe(false);
  });

  it("defaults the budget and pins an override to one revision", () => {
    expect(SectorBreadthCollectInputSchema.parse({})).toEqual({
      budgetMs: 240_000,
    });
    expect(
      SectorBreadthCollectInputSchema.parse({
        acceptMembershipChanges: { revisionId: 5 },
        budgetMs: 30_000,
      })
    ).toEqual({ acceptMembershipChanges: { revisionId: 5 }, budgetMs: 30_000 });
    for (const input of [
      { budgetMs: 29_999 },
      { budgetMs: 300_001 },
      { acceptMembershipChanges: {} },
      { dryRun: true },
    ])
      expect(SectorBreadthCollectInputSchema.safeParse(input).success).toBe(
        false
      );
  });

  it("describes a collect run", () => {
    expect(
      SectorBreadthCollectOutputSchema.parse({
        failed: 1,
        failures: [{ reason: "Yahoo chart returned HTTP 500", symbol: "XOM" }],
        fetched: 502,
        lowCoverageSectors: ["XLE"],
        membership: { memberCount: 503, reason: null, status: "kept" },
        notReached: 0,
        requested: 503,
        rowsInserted: 54_000,
        status: "complete",
        targetSession: "2026-11-27",
        throttled: false,
        timeouts: 0,
      }).lowCoverageSectors
    ).toEqual(["XLE"]);
  });
});
