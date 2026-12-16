import type {
  FlowGexRecord,
  FlowNetDriftRecord,
  FlowRepository,
  FlowWindowRows,
} from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";

import { FLOW_FILTER_PROFILE } from "./contracts/flow.ts";
import type { JevVerdictOutput } from "./contracts/jev-verdict.ts";
import { evaluateFinalOrderGate } from "./server/final-order-gate.ts";
import { readFinalGateNetDrift } from "./server/final-order-gate-drift.ts";

// Thursday 2026-11-05 10:30 New York (EST = UTC-5) => 15:30 UTC (regular session open).
const OPEN_NOW = new Date("2026-11-05T15:30:00.000Z");
// Thursday 2026-11-05 16:16 New York => 21:16 UTC (off-hours: options session closed at 16:15 ET).
const CLOSED_NOW = new Date("2026-11-05T21:16:00.000Z");
const EXP = "20261218";

const makeGex = (overrides: Partial<FlowGexRecord> = {}): FlowGexRecord => ({
  at: new Date(OPEN_NOW.getTime() - 5 * 60_000),
  basis: null,
  callWall: 610,
  flip: 590,
  ivRegime: "contango",
  kingNode: 605,
  maxPain: 605,
  netDex: 0,
  putWall: 600,
  regime: "positive",
  spot: 600.4,
  symbol: "SPY",
  ticker: "SPY",
  totalGex: 1_000_000,
  zeroDteShare: 0.4,
  ...overrides,
});

const makeDriftRows = (
  options: Readonly<{
    ticker?: "SPY" | "SPX" | "QQQ" | "NDX";
    count?: number;
    newestAgo?: number;
    callPerMinute?: number;
    putPerMinute?: number;
    price?: number;
  }> = {}
): FlowNetDriftRecord[] => {
  const {
    ticker = "SPY",
    count = 17,
    newestAgo = 1,
    callPerMinute = 200_000,
    putPerMinute = 0,
    price = 600.4,
  } = options;
  // Return unsorted so sort stability is exercised; include a zero_dte and foreign filter row.
  const rows: FlowNetDriftRecord[] = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    const minute = new Date(
      OPEN_NOW.getTime() - (newestAgo + count - 1 - index) * 60_000
    );
    rows.push({
      filterProfile: FLOW_FILTER_PROFILE,
      minute,
      netCallPremium: callPerMinute,
      netCallVolume: 100,
      netPutPremium: putPerMinute,
      netPutVolume: 10,
      part: "total",
      ticker,
      underlyingPrice: price,
    });
  }
  rows.push(
    {
      filterProfile: FLOW_FILTER_PROFILE,
      minute: new Date(OPEN_NOW.getTime() - 2 * 60_000),
      netCallPremium: 999_999,
      netCallVolume: 50,
      netPutPremium: 0,
      netPutVolume: 0,
      part: "zero_dte",
      ticker,
      underlyingPrice: price,
    },
    {
      filterProfile: "other-profile.v0",
      minute: new Date(OPEN_NOW.getTime() - 2 * 60_000),
      netCallPremium: 999_999,
      netCallVolume: 50,
      netPutPremium: 0,
      netPutVolume: 0,
      part: "total",
      ticker,
      underlyingPrice: price,
    }
  );
  return rows;
};

const makeFlowRepo = (
  overrides: Readonly<{
    netDrift?: FlowNetDriftRecord[];
    gex?: FlowGexRecord | null;
    throws?: boolean;
  }> = {}
): FlowRepository => {
  const window: FlowWindowRows = {
    books: [],
    events: [],
    gex: overrides.gex === undefined ? makeGex() : overrides.gex,
    minutes: [],
    prints: [],
  };
  return {
    readNetDrift: vi.fn(async () => {
      if (overrides.throws === true) throw new Error("db down");
      return overrides.netDrift ?? makeDriftRows();
    }),
    readWindow: vi.fn(async () => {
      if (overrides.throws === true) throw new Error("db down");
      return window;
    }),
  } as unknown as FlowRepository;
};

const jev = (stance: "BULLISH" | "BEARISH" | "NEUTRAL"): JevVerdictOutput => ({
  configured: true,
  lastFailure: null,
  minIntervalSeconds: 1800,
  nextRefreshAt: null,
  notes: [],
  refreshed: false,
  staleAfterSeconds: 3600,
  state: "fresh",
  symbol: "SPY",
  throttled: false,
  verdict: {
    choice: stance,
    dataAsOf: "2026-11-04",
    decidedAt: "2026-11-05T15:20:00Z",
    factors: [],
    model: "m",
    probabilities: { BEARISH: 0.1, BULLISH: 0.8, NEUTRAL: 0.1 },
    reason: "r",
    sentFields: [],
    stance,
  },
});

const spyBullVertical = {
  engine: "platform-ticket",
  legs: [
    {
      expiry: EXP,
      ratio: 1,
      right: "C" as const,
      secType: "OPT",
      side: "BUY" as const,
      strike: 600,
    },
    {
      expiry: EXP,
      ratio: 1,
      right: "C" as const,
      secType: "OPT",
      side: "SELL" as const,
      strike: 610,
    },
  ],
  limitPrice: 4,
  quantity: 1,
  reason: "test",
  symbol: "SPY",
};

describe("readFinalGateNetDrift", () => {
  it("loads settled net drift and flow GEX during regular hours and allows aligned hold-A", async () => {
    const repo = makeFlowRepo();
    const input = await readFinalGateNetDrift(repo, "spy", OPEN_NOW);
    const decision = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: jev("BULLISH"),
      netDrift: input,
      now: OPEN_NOW,
      order: spyBullVertical,
      positions: [],
    });
    expect(decision).toMatchObject({
      decision: "allow",
      netDriftDirection: "bullish",
      netDriftRead: "hold-A",
      reasons: [],
    });
    expect(repo.readWindow).toHaveBeenCalledWith({
      from: OPEN_NOW,
      gexAt: OPEN_NOW,
      symbol: "SPY",
      to: OPEN_NOW,
    });
  });

  it("maps SPX to ES flow_gex and denies break-risk at the put wall", async () => {
    const repo = makeFlowRepo({
      gex: makeGex({ symbol: "ES", ticker: "SPX" }),
      netDrift: makeDriftRows({
        callPerMinute: 0,
        putPerMinute: 300_000,
        ticker: "SPX",
      }),
    });
    const input = await readFinalGateNetDrift(repo, "SPX", OPEN_NOW);
    const decision = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: jev("BULLISH"),
      netDrift: input,
      now: OPEN_NOW,
      order: { ...spyBullVertical, symbol: "SPX" },
      positions: [],
    });
    expect(decision).toMatchObject({
      decision: "deny",
      netDriftDirection: "bearish",
      netDriftRead: "break-risk",
    });
    expect(repo.readWindow).toHaveBeenCalledWith({
      from: OPEN_NOW,
      gexAt: OPEN_NOW,
      symbol: "ES",
      to: OPEN_NOW,
    });
  });

  it("returns explicit not-applicable for non-index symbols without deadlocking, during and outside market hours", async () => {
    const repo = makeFlowRepo();
    for (const symbol of ["USO", "TLT", "GLD", "XLF", "MSFT"]) {
      for (const when of [OPEN_NOW, CLOSED_NOW]) {
        const input = await readFinalGateNetDrift(repo, symbol, when);
        expect(input).toEqual({ kind: "not-applicable" });
        expect(
          evaluateFinalOrderGate({
            accountValue: 100_000,
            jev: jev("BULLISH"),
            netDrift: input,
            now: when,
            order: { ...spyBullVertical, symbol },
            positions: [],
          })
        ).toMatchObject({
          decision: "allow",
          netDriftDirection: null,
          netDriftRead: "not-applicable",
          reasons: [],
        });
      }
    }
    expect(repo.readNetDrift).not.toHaveBeenCalled();
    expect(repo.readWindow).not.toHaveBeenCalled();
  });

  it("fails closed for collected index tickers on off-hours, missing repository, DB errors, and missing rows", async () => {
    const repo = makeFlowRepo();
    const offHours = await readFinalGateNetDrift(repo, "SPY", CLOSED_NOW);
    expect(
      evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: jev("BULLISH"),
        netDrift: offHours,
        now: CLOSED_NOW,
        order: spyBullVertical,
        positions: [],
      })
    ).toMatchObject({
      decision: "deny",
      netDriftRead: "no-data",
      reasons: [expect.stringMatching(/off-hours/)],
    });
    expect(repo.readNetDrift).not.toHaveBeenCalled();

    const noRepo = await readFinalGateNetDrift(undefined, "SPY", OPEN_NOW);
    expect(
      evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: jev("BULLISH"),
        netDrift: noRepo,
        now: OPEN_NOW,
        order: spyBullVertical,
        positions: [],
      })
    ).toMatchObject({
      decision: "deny",
      netDriftRead: "no-data",
      reasons: [expect.stringMatching(/Flow storage is not configured/)],
    });

    const dbFailed = await readFinalGateNetDrift(
      makeFlowRepo({ throws: true }),
      "SPY",
      OPEN_NOW
    );
    expect(
      evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: jev("BULLISH"),
        netDrift: dbFailed,
        now: OPEN_NOW,
        order: spyBullVertical,
        positions: [],
      })
    ).toMatchObject({
      decision: "deny",
      netDriftRead: "no-data",
      reasons: [expect.stringMatching(/storage read failed/)],
    });

    const noGex = await readFinalGateNetDrift(
      makeFlowRepo({ gex: null }),
      "SPY",
      OPEN_NOW
    );
    expect(
      evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: jev("BULLISH"),
        netDrift: noGex,
        now: OPEN_NOW,
        order: spyBullVertical,
        positions: [],
      })
    ).toMatchObject({
      decision: "deny",
      netDriftRead: "no-data",
      reasons: [expect.stringMatching(/No GEX levels stored/)],
    });

    const noDrift = await readFinalGateNetDrift(
      makeFlowRepo({ netDrift: [] }),
      "SPY",
      OPEN_NOW
    );
    expect(
      evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: jev("BULLISH"),
        netDrift: noDrift,
        now: OPEN_NOW,
        order: spyBullVertical,
        positions: [],
      })
    ).toMatchObject({
      decision: "deny",
      netDriftRead: "no-data",
      reasons: [expect.stringMatching(/No settled net drift rows stored/)],
    });

    const mismatchedGex = await readFinalGateNetDrift(
      makeFlowRepo({ gex: makeGex({ ticker: "QQQ" }) }),
      "SPY",
      OPEN_NOW
    );
    expect(
      evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: jev("BULLISH"),
        netDrift: mismatchedGex,
        now: OPEN_NOW,
        order: spyBullVertical,
        positions: [],
      })
    ).toMatchObject({
      decision: "deny",
      netDriftRead: "no-data",
      reasons: [expect.stringMatching(/ticker_mismatch/)],
    });
  });
});
