import { describe, expect, it } from "vitest";

import type { JevVerdictOutput } from "./contracts/jev-verdict.ts";
import {
  classifyStructure,
  evaluateFinalOrderGate,
  isRiskReducing,
  type FinalGateInput,
  type FinalGateLeg,
  type FinalGateNetDriftInput,
  type FinalGateOrder,
} from "./server/final-order-gate.ts";
import type { OrderPosition } from "./server/vertex-orders-rules.ts";

const NOW = new Date("2026-11-05T15:00:00Z");
const EXP = "20261218";

const leg = (
  side: "BUY" | "SELL",
  strike: number,
  right: "C" | "P" | "" = "C",
  extra: Partial<FinalGateLeg> = {}
): FinalGateLeg => ({
  expiry: EXP,
  ratio: 1,
  right,
  secType: "OPT",
  side,
  strike,
  ...extra,
});

const order = (
  legs: FinalGateLeg[],
  limitPrice: number,
  quantity = 1
): FinalGateOrder => ({
  engine: "platform-ticket",
  legs,
  limitPrice,
  quantity,
  reason: "test",
  symbol: "MSFT",
});

const verdict = (
  stance: "BULLISH" | "NEUTRAL" | "BEARISH",
  state: "fresh" | "stale" | "none" = "fresh"
): JevVerdictOutput => ({
  configured: true,
  lastFailure: null,
  minIntervalSeconds: 1800,
  nextRefreshAt: null,
  notes: [],
  refreshed: false,
  staleAfterSeconds: 3600,
  state,
  symbol: "MSFT",
  throttled: false,
  verdict:
    state === "none"
      ? null
      : {
          choice: stance,
          dataAsOf: "2026-11-04",
          decidedAt: "2026-11-05T14:50:00Z",
          factors: [],
          model: "m",
          probabilities: { BEARISH: 0.1, BULLISH: 0.8, NEUTRAL: 0.1 },
          reason: "r",
          sentFields: [],
          stance,
        },
});

const ACCOUNT = 100_000; // 2% = 2000
const HELD_LEG: OrderPosition = {
  expiry: EXP,
  premium: 500,
  quantity: 1,
  right: "C",
  secType: "OPT",
  strike: 400,
  symbol: "MSFT",
};
const HELD: OrderPosition[] = [HELD_LEG];
const ago = (minutes: number): string =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

const makeNetDrift = (
  options: Readonly<{
    callStep?: number;
    putStep?: number;
    price?: number;
    spot?: number;
    callWall?: number;
    putWall?: number;
    flip?: number | null;
    newestAgo?: number;
    gexAgo?: number;
    count?: number;
    ticker?: "SPY" | "SPX" | "QQQ" | "NDX";
  }> = {}
): FinalGateNetDriftInput => {
  const {
    callStep = 100_000,
    putStep = 100_000,
    price = 605,
    spot = 605,
    callWall = 610,
    putWall = 600,
    flip = 590,
    newestAgo = 2,
    gexAgo = 5,
    count = 16,
    ticker = "SPY",
  } = options;
  return {
    drift: {
      kind: "series",
      points: Array.from({ length: count }, (_, index) => ({
        minute: ago(newestAgo + count - 1 - index),
        total: {
          netCallPremiumUsd: index * callStep,
          netPutPremiumUsd: index * putStep,
        },
        underlyingPrice: price,
      })),
      ticker,
    },
    levels: {
      at: ago(gexAgo),
      callWall,
      flip,
      kind: "levels",
      putWall,
      source: "flow_gex",
      spot,
      ticker,
    },
  };
};

// Fresh neutral net drift (not at a wall, balanced call/put flow) for tests covering non-drift rules.
const NEUTRAL_DRIFT = makeNetDrift();

const gate = (
  input: Partial<Omit<FinalGateInput, "order">> & { order: FinalGateOrder }
) =>
  evaluateFinalOrderGate({
    accountValue: ACCOUNT,
    jev: null,
    netDrift: NEUTRAL_DRIFT,
    now: NOW,
    positions: [],
    ...input,
  });

describe("classifyStructure", () => {
  it("accepts a long call, a debit vertical and a defined-width credit vertical", () => {
    expect(classifyStructure(order([leg("BUY", 400)], 5)).kind).toBe(
      "long-option"
    );
    const debit = classifyStructure(
      order([leg("BUY", 400), leg("SELL", 410)], 4)
    );
    expect(debit).toMatchObject({ kind: "debit-vertical", maxLoss: 400 });
    const credit = classifyStructure(
      order([leg("SELL", 400, "P"), leg("BUY", 390, "P")], -3)
    );
    expect(credit).toMatchObject({ kind: "credit-vertical", maxLoss: 700 });
  });

  it("rejects shares, naked shorts and undefined-risk shapes", () => {
    expect(
      classifyStructure(
        order(
          [leg("BUY", 0, "C", { expiry: "", right: "", secType: "STK" })],
          400
        )
      ).kind
    ).toBe("rejected");
    expect(classifyStructure(order([leg("SELL", 400)], -5)).kind).toBe(
      "rejected"
    );
    // ratio spread: one naked extra short
    expect(
      classifyStructure(
        order([leg("BUY", 400), leg("SELL", 410, "C", { ratio: 2 })], 1)
      ).kind
    ).toBe("rejected");
    // mixed rights / expiries
    expect(
      classifyStructure(order([leg("BUY", 400), leg("SELL", 410, "P")], 1)).kind
    ).toBe("rejected");
    expect(
      classifyStructure(
        order(
          [leg("BUY", 400), leg("SELL", 410, "C", { expiry: "20270115" })],
          1
        )
      ).kind
    ).toBe("rejected");
    // a "credit" on a debit-shaped spread is not a valid price
    expect(
      classifyStructure(order([leg("BUY", 400), leg("SELL", 410)], -1)).kind
    ).toBe("rejected");
    // credit >= width is not a real credit spread
    expect(
      classifyStructure(
        order([leg("SELL", 400, "P"), leg("BUY", 390, "P")], -10)
      ).kind
    ).toBe("rejected");
  });
});

describe("evaluateFinalOrderGate", () => {
  const base = { accountValue: ACCOUNT, now: NOW, positions: [] };

  it("allows a valid bullish debit vertical with a fresh agreeing verdict", () => {
    const result = gate({
      ...base,
      jev: verdict("BULLISH"),
      order: order([leg("BUY", 400), leg("SELL", 410)], 4, 5),
    });
    expect(result).toMatchObject({ decision: "allow", maxLoss: 2000 });
  });

  it("denies max loss above 2% of account value", () => {
    const result = gate({
      ...base,
      jev: verdict("BULLISH"),
      order: order([leg("BUY", 400), leg("SELL", 410)], 4, 6),
    });
    expect(result.decision).toBe("deny");
    expect(result.reasons.join(" ")).toMatch(/2% of account value/);
  });

  it("denies when the account value is missing or not above zero, naming which", () => {
    const result = gate({
      ...base,
      accountValue: null,
      jev: verdict("BULLISH"),
      order: order([leg("BUY", 400)], 1),
    });
    expect(result.decision).toBe("deny");
    expect(result.maxLossPct).toBeNull();
    expect(result.reasons).toEqual([
      "Account value (net liquidation) not received from IBKR in the account read at 15:00 UTC: the 2% max-loss gate cannot be checked · no new position · refresh the account",
    ]);
    for (const accountValue of [0, -500]) {
      const zero = gate({
        ...base,
        accountValue,
        jev: verdict("BULLISH"),
        order: order([leg("BUY", 400)], 1),
      });
      expect(zero.decision).toBe("deny");
      expect(zero.maxLossPct).toBeNull();
      expect(zero.reasons).toEqual([
        `Account value (net liquidation) reported as ${accountValue} (not above zero) in the account read at 15:00 UTC: the 2% max-loss gate cannot be checked · no new position`,
      ]);
    }
  });

  it("denies a missing, stale, unreachable or opposing JEV verdict", () => {
    const o = order([leg("BUY", 400)], 1);
    for (const jev of [
      verdict("BULLISH", "none"),
      verdict("BULLISH", "stale"),
      null,
      verdict("BEARISH"),
    ]) {
      expect(gate({ ...base, jev, order: o }).decision).toBe("deny");
    }
  });

  it("reads a put debit vertical and a call credit vertical as bearish", () => {
    const put = order([leg("BUY", 410, "P"), leg("SELL", 400, "P")], 3);
    expect(
      gate({ ...base, jev: verdict("BEARISH"), order: put }).decision
    ).toBe("allow");
    const callCredit = order([leg("SELL", 400), leg("BUY", 410)], -3);
    expect(
      gate({
        ...base,
        jev: verdict("BULLISH"),
        order: callCredit,
      }).decision
    ).toBe("deny");
    expect(
      gate({
        ...base,
        jev: verdict("NEUTRAL"),
        order: callCredit,
      }).decision
    ).toBe("allow");
  });

  it("sends a risk-reducing order when JEV is unreachable, but JEV can still deny it", () => {
    const close = order([leg("SELL", 400)], 2, 1);
    expect(
      gate({ ...base, jev: null, order: close, positions: HELD }).decision
    ).toBe("allow");
    const denied = gate({
      ...base,
      jev: { ...verdict("BULLISH"), state: "fresh" },
      jevDenied: true,
      order: close,
      positions: HELD,
    });
    expect(denied.decision).toBe("deny");
  });

  it("denies an expired or invalid expiry", () => {
    const result = gate({
      ...base,
      jev: verdict("BULLISH"),
      order: order([leg("BUY", 400, "C", { expiry: "20261101" })], 1),
    });
    expect(result.decision).toBe("deny");
  });
});

describe("classifyStructure rejection table", () => {
  const cases: [string, FinalGateOrder][] = [
    ["right", order([leg("BUY", 400, "")], 1)],
    ["quantity", order([leg("BUY", 400)], 1, 0)],
    ["debit", order([leg("BUY", 400)], -1)],
    [
      "three legs",
      order([leg("BUY", 400), leg("SELL", 410), leg("BUY", 420)], 1),
    ],
    ["same side", order([leg("BUY", 400), leg("BUY", 410)], 1)],
    ["same strike", order([leg("BUY", 400), leg("SELL", 400)], 1)],
    ["debit too wide", order([leg("SELL", 410), leg("BUY", 400)], 11)],
  ];
  it.each(cases)("rejects %s", (_name, o) => {
    expect(classifyStructure(o).kind).toBe("rejected");
  });

  it("reads a SELL-first debit vertical and a long put", () => {
    expect(
      classifyStructure(order([leg("SELL", 410), leg("BUY", 400)], 4)).kind
    ).toBe("debit-vertical");
    expect(classifyStructure(order([leg("BUY", 400, "P")], 2)).direction).toBe(
      "bearish"
    );
  });

  it("denies a risk-reducing order with an invalid expiry and passes one with a fresh verdict", () => {
    const base = { accountValue: ACCOUNT, now: NOW, positions: [] };
    const bad = order([leg("SELL", 400, "C", { expiry: "2026" })], 2, 1);
    expect(
      gate({
        ...base,
        jev: null,
        order: bad,
        positions: [{ ...HELD_LEG, expiry: "2026" }],
      }).decision
    ).toBe("deny");
    const ok = order([leg("SELL", 400)], 2, 1);
    expect(
      gate({ ...base, jev: verdict("BULLISH"), order: ok, positions: HELD })
        .reasons
    ).toEqual([]);
  });

  it("skips the loss check for a rejected shape but still denies", () => {
    const r = gate({
      accountValue: ACCOUNT,
      jev: verdict("NEUTRAL"),
      now: NOW,
      order: order([leg("SELL", 400)], -1),
    });
    expect(r).toMatchObject({ decision: "deny", maxLossPct: null });
  });
});

it("evaluateFinalOrderGate denies a share order", () => {
  const shares = order(
    [leg("BUY", 0, "", { expiry: "", secType: "STK" })],
    400
  );
  const r = gate({
    accountValue: ACCOUNT,
    jev: verdict("BULLISH"),
    now: NOW,
    order: shares,
  });
  expect(r.decision).toBe("deny");
  expect(r.reasons.join(" ")).toMatch(/Options only/);
});

it("does not trust a close: a SELL with nothing held is a naked short and is denied", () => {
  const r = gate({
    accountValue: ACCOUNT,
    jev: null,
    now: NOW,
    order: order([leg("SELL", 400)], 2, 1),
    positions: [],
  });
  expect(r.decision).toBe("deny");
  expect(r.structure).toBe("rejected");
  // selling more than held is not risk-reducing either
  const over = gate({
    accountValue: ACCOUNT,
    jev: null,
    now: NOW,
    order: order([leg("SELL", 400)], 2, 2),
    positions: HELD,
  });
  expect(over.decision).toBe("deny");
});

it("reads a BUY against a held short as risk-reducing", () => {
  const short = [{ ...HELD_LEG, quantity: -1 }];
  const r = gate({
    accountValue: ACCOUNT,
    jev: null,
    now: NOW,
    order: order([leg("BUY", 400)], 2, 1),
    positions: short,
  });
  expect(r).toMatchObject({ decision: "allow", structure: "risk-reducing" });
});

it("never treats two legs on one contract as risk-reducing", () => {
  const twice = order([leg("SELL", 400), leg("SELL", 400)], 2, 1);
  expect(isRiskReducing(twice, HELD)).toBe(false);
  expect(isRiskReducing(order([], 1), HELD)).toBe(false);
});

it("reads a share sale against held shares as risk-reducing", () => {
  const shares: OrderPosition = {
    expiry: "",
    premium: 9000,
    quantity: 100,
    right: "",
    secType: "STK",
    strike: 0,
    symbol: "MSFT",
  };
  const sale = order(
    [leg("SELL", 0, "", { expiry: "", secType: "STK" })],
    90,
    100
  );
  expect(isRiskReducing(sale, [shares])).toBe(true);
  expect(isRiskReducing(sale, [])).toBe(false);
});

it("refuses a new short share sale and allows covering a held short share position", () => {
  const shortSale = order(
    [leg("SELL", 0, "", { expiry: "", secType: "STK" })],
    90,
    100
  );
  const deniedShort = gate({
    jev: verdict("BEARISH"),
    order: shortSale,
    positions: [],
  });
  expect(deniedShort.decision).toBe("deny");
  const heldShort: OrderPosition = {
    expiry: "",
    premium: 9000,
    quantity: -100,
    right: "",
    secType: "STK",
    strike: 0,
    symbol: "MSFT",
  };
  const coverBuy = order(
    [leg("BUY", 0, "", { expiry: "", secType: "STK" })],
    90,
    100
  );
  expect(isRiskReducing(coverBuy, [heldShort])).toBe(true);
  expect(gate({ order: coverBuy, positions: [heldShort] }).decision).toBe(
    "allow"
  );
});

it("applies the account gates to new positions but never to closes", () => {
  const open = gate({
    accountGates: { killSwitch: true, optionsOnly: false },
    jev: verdict("BULLISH"),
    order: order([leg("BUY", 400)], 1),
  });
  expect(open.decision).toBe("deny");
  expect(open.reasons.join(" ")).toMatch(/Kill switch/);
  expect(open.reasons.join(" ")).toMatch(/OPTIONS_ONLY/);
  const close = gate({
    accountGates: { killSwitch: true, optionsOnly: false },
    order: order([leg("SELL", 400)], 2, 1),
    positions: HELD,
  });
  expect(close.decision).toBe("allow");
});

describe("evaluateFinalOrderGate net drift + gamma validation", () => {
  const bullishOrder = order([leg("BUY", 600), leg("SELL", 610)], 4, 2);
  const bearishOrder = order(
    [leg("BUY", 610, "P"), leg("SELL", 600, "P")],
    4,
    2
  );
  const closeOrder = order([leg("SELL", 400)], 2, 1);

  it("allows opening orders on hold-A aligned with trade direction (put wall bullish, call wall bearish)", () => {
    const putHoldBullish = makeNetDrift({
      callStep: 500_000,
      price: 600.4,
      putStep: 0,
      spot: 600.4,
    });
    const bullish = gate({
      jev: verdict("BULLISH"),
      netDrift: putHoldBullish,
      order: bullishOrder,
    });
    expect(bullish).toMatchObject({
      decision: "allow",
      netDriftDirection: "bullish",
      netDriftRead: "hold-A",
      reasons: [],
    });

    const callHoldBearish = makeNetDrift({
      callStep: 0,
      price: 609.6,
      putStep: 500_000,
      spot: 609.6,
    });
    const bearish = gate({
      jev: verdict("BEARISH"),
      netDrift: callHoldBearish,
      order: bearishOrder,
    });
    expect(bearish).toMatchObject({
      decision: "allow",
      netDriftDirection: "bearish",
      netDriftRead: "hold-A",
      reasons: [],
    });
  });

  it("denies opening orders when GEX wall x net drift reads break-risk at put wall or call wall", () => {
    const putWallBreak = makeNetDrift({
      callStep: 0,
      price: 600.4,
      putStep: 500_000,
      spot: 600.4,
    });
    const bullishAtPutBreak = gate({
      jev: verdict("BULLISH"),
      netDrift: putWallBreak,
      order: bullishOrder,
    });
    expect(bullishAtPutBreak).toMatchObject({
      decision: "deny",
      netDriftDirection: "bearish",
      netDriftRead: "break-risk",
    });
    expect(bullishAtPutBreak.reasons.join(" ")).toMatch(/break-risk/);
    expect(bullishAtPutBreak.reasons.join(" ")).toMatch(/opposes/);

    const bearishAtPutBreak = gate({
      jev: verdict("BEARISH"),
      netDrift: putWallBreak,
      order: bearishOrder,
    });
    expect(bearishAtPutBreak).toMatchObject({
      decision: "deny",
      netDriftDirection: "bearish",
      netDriftRead: "break-risk",
    });
    expect(bearishAtPutBreak.reasons.join(" ")).toMatch(/break-risk/);

    const callWallBreak = makeNetDrift({
      callStep: 500_000,
      price: 609.6,
      putStep: 0,
      spot: 609.6,
    });
    const bullishAtCallBreak = gate({
      jev: verdict("BULLISH"),
      netDrift: callWallBreak,
      order: bullishOrder,
    });
    expect(bullishAtCallBreak).toMatchObject({
      decision: "deny",
      netDriftDirection: "bullish",
      netDriftRead: "break-risk",
    });
    expect(bullishAtCallBreak.reasons.join(" ")).toMatch(/break-risk/);

    const bearishAtCallBreak = gate({
      jev: verdict("BEARISH"),
      netDrift: callWallBreak,
      order: bearishOrder,
    });
    expect(bearishAtCallBreak).toMatchObject({
      decision: "deny",
      netDriftDirection: "bullish",
      netDriftRead: "break-risk",
    });
    expect(bearishAtCallBreak.reasons.join(" ")).toMatch(/break-risk/);
    expect(bearishAtCallBreak.reasons.join(" ")).toMatch(/opposes/);
  });

  it("denies opening orders when net drift direction opposes the order direction even away from a wall", () => {
    const bearishMidRange = makeNetDrift({
      callStep: 0,
      price: 605,
      putStep: 500_000,
      spot: 605,
    });
    const deniedBull = gate({
      jev: verdict("BULLISH"),
      netDrift: bearishMidRange,
      order: bullishOrder,
    });
    expect(deniedBull).toMatchObject({
      decision: "deny",
      netDriftDirection: "bearish",
      netDriftRead: "no-read",
    });
    expect(deniedBull.reasons.join(" ")).toMatch(
      /Net drift direction bearish opposes this bullish structure/
    );

    const bullishMidRange = makeNetDrift({
      callStep: 500_000,
      price: 605,
      putStep: 0,
      spot: 605,
    });
    const deniedBear = gate({
      jev: verdict("BEARISH"),
      netDrift: bullishMidRange,
      order: bearishOrder,
    });
    expect(deniedBear).toMatchObject({
      decision: "deny",
      netDriftDirection: "bullish",
      netDriftRead: "no-read",
    });
    expect(deniedBear.reasons.join(" ")).toMatch(
      /Net drift direction bullish opposes this bearish structure/
    );
  });

  it("fails closed when net drift is missing, null, stale (>5 min), off-hours, or GEX is stale", () => {
    const missingOmitted = evaluateFinalOrderGate({
      accountValue: ACCOUNT,
      jev: verdict("BULLISH"),
      now: NOW,
      order: bullishOrder,
      positions: [],
    });
    expect(missingOmitted).toMatchObject({
      decision: "deny",
      netDriftDirection: null,
      netDriftRead: "no-data",
    });
    expect(missingOmitted.reasons.join(" ")).toMatch(
      /Net drift \+ gamma validation missing/
    );

    const missingNull = gate({
      jev: verdict("BULLISH"),
      netDrift: null,
      order: bullishOrder,
    });
    expect(missingNull).toMatchObject({
      decision: "deny",
      netDriftDirection: null,
      netDriftRead: "no-data",
    });

    // Settled at newestMinute + 1 min: newestAgo=7 => 6 min old (> 5 min limit).
    const staleDrift = gate({
      jev: verdict("BULLISH"),
      netDrift: makeNetDrift({
        callStep: 500_000,
        newestAgo: 7,
        price: 600.4,
        putStep: 0,
        spot: 600.4,
      }),
      order: bullishOrder,
    });
    expect(staleDrift).toMatchObject({
      decision: "deny",
      netDriftDirection: null,
      netDriftRead: "no-data",
    });
    expect(staleDrift.reasons.join(" ")).toMatch(/drift_stale/);

    const staleGex = gate({
      jev: verdict("BULLISH"),
      netDrift: makeNetDrift({
        callStep: 500_000,
        gexAgo: 31,
        price: 600.4,
        putStep: 0,
        spot: 600.4,
      }),
      order: bullishOrder,
    });
    expect(staleGex).toMatchObject({
      decision: "deny",
      netDriftDirection: null,
      netDriftRead: "no-data",
    });
    expect(staleGex.reasons.join(" ")).toMatch(/gex_stale/);

    const offHours = gate({
      jev: verdict("BULLISH"),
      netDrift: {
        drift: {
          code: "drift_missing",
          detail: "Net drift market session is closed for SPY (off-hours)",
          kind: "missing",
        },
        levels: {
          code: "gex_missing",
          detail: "Net drift market session is closed for SPY (off-hours)",
          kind: "missing",
        },
      },
      order: bullishOrder,
    });
    expect(offHours).toMatchObject({
      decision: "deny",
      netDriftDirection: null,
      netDriftRead: "no-data",
    });
    expect(offHours.reasons.join(" ")).toMatch(/off-hours/);
  });

  it("never blocks risk-reducing closes or protective stops regardless of net drift state or outage", () => {
    const putWallBreak = makeNetDrift({
      callStep: 0,
      price: 600.4,
      putStep: 500_000,
      spot: 600.4,
    });
    for (const netDrift of [null, undefined, putWallBreak]) {
      const result = evaluateFinalOrderGate({
        accountValue: ACCOUNT,
        jev: verdict("BULLISH"),
        netDrift,
        now: NOW,
        order: closeOrder,
        positions: HELD,
      });
      expect(result).toMatchObject({
        decision: "allow",
        netDriftDirection: null,
        netDriftRead: "skipped",
        reasons: [],
        structure: "risk-reducing",
      });
    }
  });

  it("allows non-index symbols with explicit not-applicable while keeping 2% max-loss, no-shares, and JEV gates", () => {
    const usoOrder = { ...bullishOrder, symbol: "USO" };
    const allowed = gate({
      jev: verdict("BULLISH"),
      netDrift: { kind: "not-applicable" },
      order: usoOrder,
    });
    expect(allowed).toMatchObject({
      decision: "allow",
      netDriftDirection: null,
      netDriftRead: "not-applicable",
      reasons: [],
    });

    const overMaxLoss = gate({
      accountValue: 10_000,
      jev: verdict("BULLISH"),
      netDrift: { kind: "not-applicable" },
      order: usoOrder,
    });
    expect(overMaxLoss).toMatchObject({
      decision: "deny",
      netDriftRead: "not-applicable",
    });
    expect(overMaxLoss.reasons.join(" ")).toMatch(/limit is 2%/);

    const opposingJev = gate({
      jev: verdict("BEARISH"),
      netDrift: { kind: "not-applicable" },
      order: usoOrder,
    });
    expect(opposingJev).toMatchObject({
      decision: "deny",
      netDriftRead: "not-applicable",
    });
    expect(opposingJev.reasons.join(" ")).toMatch(/JEV stance BEARISH opposes/);
  });

  it("fails closed if not-applicable is passed for any collected index ticker or empty symbol", () => {
    for (const symbol of ["SPY", "spy ", "SPX", "QQQ", "NDX", "", "   "]) {
      const denied = gate({
        jev: verdict("BULLISH"),
        netDrift: { kind: "not-applicable" },
        order: { ...bullishOrder, symbol },
      });
      expect(denied).toMatchObject({
        decision: "deny",
        netDriftDirection: null,
        netDriftRead: "no-data",
      });
      expect(denied.reasons.join(" ")).toMatch(
        /cannot be marked not-applicable for collected index symbol/
      );
    }
  });
});
