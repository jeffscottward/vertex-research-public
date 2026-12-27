import { describe, expect, it } from "vitest";

import type { DailyClose } from "../basket-index.ts";
import { DailyRedeploymentHoldingsOverlapOutputSchema } from "../contracts/redeployment-overlap.ts";
import type { RiskHistory } from "./history-returns.ts";
import {
  buildHoldingsOverlap,
  type OverlapHoldings,
  overlapSymbols,
} from "./holdings-overlap.ts";
import { position, snapshot } from "./portfolio-risk.test-support.ts";
import { heldUnderlyings, riskReportSymbols } from "./portfolio-risk-report.ts";

// Fictional names and prices only.
const now = new Date("2026-12-22T15:00:00.000Z");

const market = (day: number): number =>
  0.01 * Math.sin(day) + 0.004 * Math.cos(3 * day);
const noise = (day: number): number => 0.006 * Math.sin(1.7 * day + 1);

const closesOf = (
  daily: (day: number) => number,
  { days = 120, offset = 0 } = {}
): DailyClose[] => {
  const dateAt = (day: number) =>
    new Date(Date.UTC(2026, 0, 1 + offset + day)).toISOString().slice(0, 10);
  const closes: DailyClose[] = [{ close: 100, date: dateAt(0) }];
  for (let day = 1; day <= days; day += 1)
    closes.push({
      close: (closes.at(-1) as DailyClose).close * (1 + daily(offset + day)),
      date: dateAt(day),
    });
  return closes;
};

const loaded = (symbol: string, closes: DailyClose[]): RiskHistory => ({
  closes,
  reason: null,
  symbol,
});
const failed = (symbol: string, reason: string | null): RiskHistory => ({
  closes: null,
  reason,
  symbol,
});

const holdingsOf = (
  names: readonly string[] | null,
  overrides: Partial<OverlapHoldings> = {}
): OverlapHoldings => ({
  connected: true,
  dataAsOf: "2026-12-22T14:59:00.000Z",
  names,
  notCompared: 0,
  reason: null,
  ...overrides,
});

const overlapOf = (
  ideas: readonly string[],
  holdings: OverlapHoldings,
  history: readonly RiskHistory[]
) =>
  DailyRedeploymentHoldingsOverlapOutputSchema.parse(
    buildHoldingsOverlap({
      history,
      holdings,
      ideas,
      now,
      planDate: "2026-12-22",
    })
  );

const SPY = loaded("SPY", closesOf(market));
// IDEA moves twice as much as the market; NEAR follows it closely, FAR does not.
const IDEA = loaded(
  "IDEA",
  closesOf((day) => 2 * market(day))
);
const NEAR = loaded(
  "NEAR",
  closesOf((day) => market(day) + 0.1 * noise(day))
);
const FAR = loaded("FAR", closesOf(noise));

describe("overlapSymbols", () => {
  it("loads SPY, then the held names, then the ideas, each once and in one spelling", () => {
    expect(
      overlapSymbols(["BRK-B", "BRK.B", "IDEA", "SPY"], ["near", "BRK B"])
    ).toEqual(["SPY", "NEAR", "BRK B", "IDEA"]);
    expect(overlapSymbols(["IDEA"], null)).toEqual(["SPY", "IDEA"]);
    // The risk report's request for the same holding, so both share one cached history.
    const held = snapshot([position({ symbol: "BRK B" })]);
    expect(overlapSymbols([], heldUnderlyings(held).names)).toEqual(
      riskReportSymbols(held)
    );
  });
});

describe("buildHoldingsOverlap", () => {
  it("names the held name with the highest correlation and gives the beta to SPY", () => {
    const { ideas, holdings } = overlapOf(
      ["IDEA"],
      holdingsOf(["FAR", "NEAR"]),
      [SPY, FAR, NEAR, IDEA]
    );
    expect(ideas).toEqual([
      {
        alreadyHeld: false,
        beta: {
          beta: expect.closeTo(2, 9),
          observations: 120,
          status: "estimate",
        },
        correlation: {
          comparedNames: 2,
          correlation: expect.closeTo(0.996, 2),
          heldSymbol: "NEAR",
          observations: 120,
          status: "estimate",
        },
        symbol: "IDEA",
      },
    ]);
    expect(holdings).toEqual({
      connected: true,
      dataAsOf: "2026-12-22T14:59:00.000Z",
      missingHistory: [],
      names: 2,
      notCompared: 0,
      reason: null,
    });
  });

  it("lists each symbol of the plan once and marks a name that is already held", () => {
    const { ideas } = overlapOf(
      ["BRK-B", "IDEA", "IDEA"],
      holdingsOf(["BRK B", "FAR"]),
      [SPY, FAR, IDEA, loaded("BRK B", closesOf(market))]
    );
    expect(ideas.map((idea) => [idea.symbol, idea.alreadyHeld])).toEqual([
      ["BRK-B", true],
      ["IDEA", false],
    ]);
    expect(ideas[0]?.correlation).toMatchObject({
      correlation: 1,
      heldSymbol: "BRK B",
    });
  });

  it("says which history of the idea is missing, for the correlation and the beta", () => {
    const { ideas } = overlapOf(
      ["GONE", "NEW", "UNLOADED"],
      holdingsOf(["NEAR"]),
      [
        SPY,
        NEAR,
        failed("GONE", "pacing"),
        loaded("NEW", closesOf(market, { days: 41 })),
      ]
    );
    const reasons = [
      "GONE: pacing",
      "NEW: Only 41 daily returns; 60 needed",
      "UNLOADED: No daily history loaded",
    ];
    for (const [index, reason] of reasons.entries())
      expect(ideas[index]).toMatchObject({
        alreadyHeld: false,
        beta: { reason, status: "no_estimate" },
        correlation: { reason, status: "no_estimate" },
      });
  });

  it("keeps the beta when the held names are unknown, and never reads that as nothing held", () => {
    const unknown = overlapOf(
      ["IDEA"],
      holdingsOf(null, { connected: false, reason: "monitor is down" }),
      [SPY, IDEA]
    );
    expect(unknown.holdings.names).toBeNull();
    expect(unknown.ideas[0]).toMatchObject({
      alreadyHeld: null,
      beta: { status: "estimate" },
      correlation: { reason: "monitor is down", status: "no_estimate" },
    });
    expect(
      overlapOf(["IDEA"], holdingsOf(null), [SPY, IDEA]).ideas[0]?.correlation
    ).toEqual({
      reason: "The held names were not read",
      status: "no_estimate",
    });
    expect(
      overlapOf(["IDEA"], holdingsOf([]), [SPY, IDEA]).ideas[0]
    ).toMatchObject({
      alreadyHeld: false,
      correlation: {
        reason: "No stock or option is held",
        status: "no_estimate",
      },
    });
  });

  it("does not say that nothing is held when held rows could not be read", () => {
    expect(
      overlapOf(["IDEA"], holdingsOf([], { notCompared: 1 }), [SPY, IDEA])
        .ideas[0]?.correlation
    ).toEqual({
      reason: "No held row could be read as a stock or option",
      status: "no_estimate",
    });
  });

  it("counts the held names it could compare and lists the ones without history", () => {
    const partial = overlapOf(["IDEA"], holdingsOf(["GONE", "FAR"]), [
      SPY,
      FAR,
      IDEA,
      failed("GONE", "pacing"),
    ]);
    expect(partial.ideas[0]?.correlation).toMatchObject({
      comparedNames: 1,
      heldSymbol: "FAR",
    });
    expect(partial.holdings).toMatchObject({
      missingHistory: [{ reason: "pacing", symbol: "GONE" }],
      names: 2,
    });
    expect(
      overlapOf(["IDEA"], holdingsOf(["GONE"]), [SPY, IDEA]).ideas[0]
        ?.correlation
    ).toEqual({
      reason: "No held name has enough daily history",
      status: "no_estimate",
    });
  });

  it("gives no number from flat prices or too few common days", () => {
    const flat = loaded(
      "FLAT",
      closesOf(() => 0)
    );
    const late = loaded("LATE", closesOf(noise, { offset: 100 }));
    const { ideas } = overlapOf(["IDEA", "LATE"], holdingsOf(["FLAT"]), [
      SPY,
      IDEA,
      flat,
      late,
    ]);
    expect(ideas[0]?.correlation).toEqual({
      reason:
        "No held name has 60 comparable daily returns in common with IDEA",
      status: "no_estimate",
    });
    expect(ideas[1]).toMatchObject({
      beta: {
        reason:
          "LATE and SPY have fewer than 60 comparable daily returns in common",
        status: "no_estimate",
      },
      correlation: { status: "no_estimate" },
    });
    // A flat benchmark has no beta, and a benchmark without history says why.
    expect(
      overlapOf(["IDEA"], holdingsOf(["NEAR"]), [
        loaded(
          "SPY",
          closesOf(() => 0)
        ),
        NEAR,
        IDEA,
      ]).ideas[0]
    ).toMatchObject({
      beta: { status: "no_estimate" },
      correlation: { heldSymbol: "NEAR", status: "estimate" },
    });
    expect(
      overlapOf(["IDEA"], holdingsOf(["NEAR"]), [
        failed("SPY", "pacing"),
        NEAR,
        IDEA,
      ]).ideas[0]?.beta
    ).toEqual({ reason: "SPY: pacing", status: "no_estimate" });
  });
});
