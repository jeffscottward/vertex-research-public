import type { SafeAuthSession } from "@darkfactory/auth/server";
import type {
  GoLiveDraftRecord,
  GoLivePlanRecord,
  PaperAccountRecord,
  PaperFillRecord,
  PaperLedgerState,
  PaperOrderRecord,
  PaperOrdersRepository,
  PaperPositionRecord,
  Repositories,
} from "@darkfactory/db/server";
import { createRouterClient } from "@orpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GoLiveCollectInputSchema,
  GoLiveDraftCandidateSchema,
  GoLiveOrderSchema,
  GoLivePlanSeedSchema,
  GoLivePlanSleeveSchema,
  goLiveStrikesFitStructure,
} from "./contracts/golive-drafts.ts";
import type { JevVerdictOutput } from "./contracts/jev-verdict.ts";
import { createApiContext } from "./server/context.ts";
import { evaluateFinalOrderGate } from "./server/final-order-gate.ts";
import { setGoLiveDraftsDependenciesForTesting } from "./server/golive-drafts.ts";
import {
  approvedOrderFitsDraft,
  buildCombo,
  exitScheduleOf,
  goLiveDraftShapeFitsStructure,
  limitFromQuote,
  maxLoss,
  sizeDrafts,
  strikeWidth,
} from "./server/golive-drafts-sizing.ts";
import { goLiveSendRefusals } from "./server/golive-send-gate.ts";
import { setPaperOrdersDependenciesForTesting } from "./server/paper-orders.ts";
import { appRouter } from "./server/router.ts";
import { setVertexOrdersDependenciesForTesting } from "./server/vertex-orders.ts";

// Card vertex-calendar-spread-c-golive-wiring: end-to-end tests proving lib/long-calendar-spread-c
// (callCalendar) passes contract, sizing, final order gate, Go-Live queue, and paper combo
// preview/submit while remaining blocked on both live send paths (golive-send-gate.ts and
// direct vertexOrders.comboPreview).

const NOW = new Date("2026-12-16T15:00:00.000Z");
const TRADING_DAY = "2026-12-16";
const NEAR_EXPIRY = "20270319";
const FAR_EXPIRY = "20270618";
const SECRET = "calendar-test-secret-with-at-least-32-chars-000";

const THESIS = {
  ideaDriver:
    "SPY 100/200d 0.30d call calendar: far/near ATM IV <= 1.10x; JEV and GEX checked in preCheck.",
  macroTopDown:
    "VIX 18.0, VIX3M 20.0, VIX6M 21.0, IRX 4.0% term structure in moderate contango.",
  portfolioVolatilityTarget:
    "Defined-risk callCalendar on SPY, max loss = debit inside 1% position and 2% standing NLV caps.",
  systematicProcess:
    "Vertex paper promotion plan calendar-spread-c-paper v1 sleeve calendar-spread-c (lib/long-calendar-spread-c).",
} as const;

const CALENDAR_SLEEVE = {
  anchorDelta: 0.3,
  budgetPct: 1,
  definitionNote:
    "SPY 100/200-day 0.30-delta long call calendar spread (lib/long-calendar-spread-c).",
  definitionVariant: "as_studied" as const,
  dteMin: 80,
  dteTarget: 100,
  farDteMin: 160,
  farDteTarget: 200,
  key: "calendar-spread-c",
  maxTermRatio: 1.1,
  name: "Long calendar spread C",
  runKey: "lib/long-calendar-spread-c",
  structure: "callCalendar" as const,
  symbols: ["SPY"],
  widthSigma: 0,
};

const CALENDAR_SPREAD = {
  expiry: NEAR_EXPIRY,
  farExpiry: FAR_EXPIRY,
  longStrike: 620,
  shortStrike: 620,
  structure: "callCalendar" as const,
  symbol: "SPY",
};

const candidate = (overrides: Record<string, unknown> = {}) => ({
  entryBasis: "signal_today",
  expiry: NEAR_EXPIRY,
  farExpiry: FAR_EXPIRY,
  longStrike: 620,
  quote: null,
  shortStrike: 620,
  signalFacts: [
    "Data last day 2026-12-15.",
    "Term ratio (far/near ATM IV): 1.040 on 2026-12-16 (gate: at most 1.1).",
  ],
  sleeveKey: "calendar-spread-c",
  structure: "callCalendar",
  symbol: "SPY",
  topDownThesis: { ...THESIS },
  ...overrides,
});

const makeJev = (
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
  symbol: "SPY",
  throttled: false,
  verdict:
    state === "none"
      ? null
      : {
          choice: stance,
          dataAsOf: "2026-12-15",
          decidedAt: "2026-12-16T14:30:00Z",
          factors: [],
          model: "m",
          probabilities: { BEARISH: 0.1, BULLISH: 0.8, NEUTRAL: 0.1 },
          reason: "r",
          sentFields: [],
          stance,
        },
});

const spyNetDrift = (direction: "bullish" | "bearish" | "break-risk") => ({
  drift: {
    kind: "series" as const,
    points: Array.from({ length: 16 }, (_, index) => ({
      minute: new Date(NOW.getTime() - (17 - index) * 60_000).toISOString(),
      total:
        direction === "bearish"
          ? { netCallPremiumUsd: 0, netPutPremiumUsd: index * 200_000 }
          : { netCallPremiumUsd: index * 200_000, netPutPremiumUsd: 0 },
      underlyingPrice: direction === "break-risk" ? 620 : 605,
    })),
    ticker: "SPY" as const,
  },
  levels: {
    at: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
    callWall: 620,
    flip: 600,
    kind: "levels" as const,
    putWall: 580,
    source: "flow_gex" as const,
    spot: direction === "break-risk" ? 620 : 605,
    ticker: "SPY" as const,
  },
});

const ownerSession = (): SafeAuthSession => ({
  principal: { role: "admin", status: "active", userId: "owner-1" },
  session: {
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    id: "sess-owner",
    ipAddress: null,
    updatedAt: NOW,
    userAgent: null,
    userId: "owner-1",
  },
  user: {
    createdAt: NOW,
    email: "owner@vertex.test",
    emailVerified: true,
    id: "owner-1",
    image: null,
    name: "Owner",
    role: "admin",
    status: "active",
    updatedAt: NOW,
  },
});

afterEach(() => {
  setGoLiveDraftsDependenciesForTesting({});
  setPaperOrdersDependenciesForTesting(undefined);
  setVertexOrdersDependenciesForTesting(undefined);
});

describe("calendar spread contract and sleeve validation", () => {
  it("accepts valid callCalendar and putCalendar sleeves and candidates", () => {
    expect(GoLivePlanSleeveSchema.safeParse(CALENDAR_SLEEVE).success).toBe(
      true
    );
    expect(
      GoLivePlanSeedSchema.safeParse({
        approvalBasis: null,
        approvedBy: null,
        evidenceUrl: null,
        id: "calendar-spread-c-paper",
        limits: {
          maxPositions: 1,
          nameRiskCapPct: 2,
          openRiskCapPct: 2,
          positionRiskPct: 1,
        },
        name: "Long calendar spread C (paper promotion)",
        ownerMessageUrl: null,
        sleeves: [CALENDAR_SLEEVE],
        status: "proposed",
      }).success
    ).toBe(true);
    expect(GoLiveDraftCandidateSchema.safeParse(candidate()).success).toBe(
      true
    );
    expect(
      GoLiveDraftCandidateSchema.safeParse(
        candidate({ structure: "putCalendar" })
      ).success
    ).toBe(true);
    expect(
      GoLiveCollectInputSchema.safeParse({
        candidates: [candidate()],
        generatedAt: "2026-12-16T14:55:00Z",
        planId: "calendar-spread-c-paper",
        planVersion: 1,
        tradingDay: TRADING_DAY,
      }).success
    ).toBe(true);
  });

  it("rejects invalid calendar sleeve bounds, non-calendar widthSigma=0, and malformed calendar candidates", () => {
    expect(
      GoLivePlanSleeveSchema.safeParse({ ...CALENDAR_SLEEVE, widthSigma: 0.5 })
        .success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...CALENDAR_SLEEVE,
        dteMin: 401,
        dteTarget: 400,
      }).success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...CALENDAR_SLEEVE,
        dteMin: 5,
        dteTarget: 6,
      }).success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...CALENDAR_SLEEVE,
        farDteMin: undefined,
      }).success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...CALENDAR_SLEEVE,
        farDteMin: 210,
        farDteTarget: 200,
      }).success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...CALENDAR_SLEEVE,
        farDteMin: 80,
      }).success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...CALENDAR_SLEEVE,
        farDteMin: 90,
        farDteTarget: 100,
      }).success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        anchorDelta: 0.5,
        budgetPct: 1,
        definitionNote: "Vertical",
        definitionVariant: "as_studied",
        dteMin: 30,
        dteTarget: 45,
        key: "vert",
        name: "Vert",
        runKey: "oil-predicts-equity/B",
        structure: "callDebitVertical",
        symbols: ["SPY"],
        widthSigma: 0,
      }).success
    ).toBe(false);
    expect(
      GoLivePlanSleeveSchema.safeParse({
        anchorDelta: 0.5,
        budgetPct: 1,
        definitionNote: "Vertical",
        definitionVariant: "as_studied",
        dteMin: 30,
        dteTarget: 45,
        farDteMin: 90,
        farDteTarget: 120,
        key: "vert",
        name: "Vert",
        runKey: "oil-predicts-equity/B",
        structure: "callDebitVertical",
        symbols: ["SPY"],
        widthSigma: 1,
      }).success
    ).toBe(false);

    // Calendar candidate failures: missing farExpiry, farExpiry <= expiry, unequal strikes, null shortStrike.
    expect(
      GoLiveDraftCandidateSchema.safeParse(candidate({ farExpiry: null }))
        .success
    ).toBe(false);
    expect(
      GoLiveDraftCandidateSchema.safeParse(
        candidate({ farExpiry: NEAR_EXPIRY })
      ).success
    ).toBe(false);
    expect(
      GoLiveDraftCandidateSchema.safeParse(candidate({ farExpiry: "20270219" }))
        .success
    ).toBe(false);
    expect(
      GoLiveDraftCandidateSchema.safeParse(candidate({ shortStrike: 625 }))
        .success
    ).toBe(false);
    expect(
      GoLiveDraftCandidateSchema.safeParse(candidate({ shortStrike: null }))
        .success
    ).toBe(false);
    // Vertical carrying farExpiry is refused.
    expect(
      GoLiveDraftCandidateSchema.safeParse(
        candidate({
          longStrike: 600,
          shortStrike: 620,
          structure: "callDebitVertical",
        })
      ).success
    ).toBe(false);

    expect(goLiveStrikesFitStructure("callCalendar", 620, 620)).toBe(true);
    expect(goLiveStrikesFitStructure("putCalendar", 620, 620)).toBe(true);
    expect(goLiveStrikesFitStructure("callCalendar", 620, 625)).toBe(false);
    expect(goLiveStrikesFitStructure("callCalendar", 620, null)).toBe(false);
  });
});

describe("calendar spread sizing, combo building, and exit schedule", () => {
  it("builds BUY far / SELL near combo with right C/P, prices debit mid, sizes under caps, and closes on near expiry", () => {
    expect(goLiveDraftShapeFitsStructure(CALENDAR_SPREAD)).toBe(true);
    expect(
      goLiveDraftShapeFitsStructure({ ...CALENDAR_SPREAD, farExpiry: null })
    ).toBe(false);
    expect(
      goLiveDraftShapeFitsStructure({
        ...CALENDAR_SPREAD,
        farExpiry: NEAR_EXPIRY,
      })
    ).toBe(false);
    expect(
      goLiveDraftShapeFitsStructure({
        expiry: NEAR_EXPIRY,
        farExpiry: FAR_EXPIRY,
        longStrike: 600,
        shortStrike: 620,
        structure: "callDebitVertical",
      })
    ).toBe(false);

    expect(strikeWidth(CALENDAR_SPREAD)).toBe(Number.POSITIVE_INFINITY);
    expect(strikeWidth({ ...CALENDAR_SPREAD, structure: "putCalendar" })).toBe(
      Number.POSITIVE_INFINITY
    );

    const callOrder = buildCombo(CALENDAR_SPREAD, 2, 4.75);
    expect(callOrder.legs).toEqual([
      { expiry: FAR_EXPIRY, ratio: 1, right: "C", side: "BUY", strike: 620 },
      { expiry: NEAR_EXPIRY, ratio: 1, right: "C", side: "SELL", strike: 620 },
    ]);
    expect(GoLiveOrderSchema.safeParse(callOrder).success).toBe(true);
    expect(
      buildCombo({ ...CALENDAR_SPREAD, structure: "putCalendar" }, 1, 4.5).legs
    ).toEqual([
      { expiry: FAR_EXPIRY, ratio: 1, right: "P", side: "BUY", strike: 620 },
      { expiry: NEAR_EXPIRY, ratio: 1, right: "P", side: "SELL", strike: 620 },
    ]);

    // Far mid 14.55 - near mid 9.80 = 4.75 debit; max loss = 475 per spread.
    const limit = limitFromQuote(
      "callCalendar",
      { longAsk: 14.6, longBid: 14.5, shortAsk: 9.85, shortBid: 9.75 },
      strikeWidth(CALENDAR_SPREAD)
    );
    expect(limit).toBe(4.75);
    expect(maxLoss("callCalendar", 4.75, strikeWidth(CALENDAR_SPREAD), 2)).toBe(
      950
    );

    expect(approvedOrderFitsDraft(CALENDAR_SPREAD, callOrder)).toBe(true);
    expect(
      approvedOrderFitsDraft({ ...CALENDAR_SPREAD, farExpiry: null }, callOrder)
    ).toBe(false);
    expect(
      approvedOrderFitsDraft(CALENDAR_SPREAD, {
        ...callOrder,
        limitPrice: -1,
      })
    ).toBe(false);

    // Sizes cleanly inside 1% position cap on $100,000 NLV: budget $1,000 -> 2 spreads ($950 max loss).
    const sized = sizeDrafts(
      {
        limits: {
          maxPositions: 1,
          nameRiskCapPct: 2,
          openRiskCapPct: 2,
          positionRiskPct: 1,
        },
        sleeves: [{ budgetPct: 1, key: "calendar-spread-c" }],
      },
      [
        {
          ...CALENDAR_SPREAD,
          approvedOrder: null,
          entryBasis: "signal_today",
          id: "cal-1",
          quote: {
            longAsk: 14.6,
            longBid: 14.5,
            shortAsk: 9.85,
            shortBid: 9.75,
          },
          sleeveKey: "calendar-spread-c",
          state: "proposed",
        },
      ],
      100_000
    );
    expect(sized[0]?.sizing).toMatchObject({
      budget: 1000,
      limitPrice: 4.75,
      maxLoss: 950,
      maxLossPctNlv: 0.95,
      maxLossPerSpread: 475,
      quantity: 2,
      reason: "sized",
    });

    // Exit schedule keys off near expiry (2027-03-19 -> 3 NYSE days before = 2027-03-16) and reverses both legs.
    const schedule = exitScheduleOf({
      approvedOrder: callOrder,
      expiry: NEAR_EXPIRY,
      kind: "entry",
      state: "approved",
    });
    expect(schedule).toEqual({
      closeOrder: {
        legs: [
          {
            expiry: FAR_EXPIRY,
            ratio: 1,
            right: "C",
            side: "SELL",
            strike: 620,
          },
          {
            expiry: NEAR_EXPIRY,
            ratio: 1,
            right: "C",
            side: "BUY",
            strike: 620,
          },
        ],
        quantity: 2,
        symbol: "SPY",
      },
      loserCloseDay: "2027-03-16",
      winnerCloseAt: new Date("2027-03-19T19:45:00.000Z"),
    });
  });
});

describe("final order gate for calendar spreads", () => {
  const calendarLegs = (
    overrides: Partial<{
      buyExpiry: string;
      buyRight: "C" | "P";
      buyStrike: number;
      sellExpiry: string;
      sellRight: "C" | "P";
      sellStrike: number;
    }> = {}
  ) => [
    {
      expiry: overrides.buyExpiry ?? FAR_EXPIRY,
      ratio: 1,
      right: overrides.buyRight ?? ("C" as const),
      secType: "OPT",
      side: "BUY" as const,
      strike: overrides.buyStrike ?? 620,
    },
    {
      expiry: overrides.sellExpiry ?? NEAR_EXPIRY,
      ratio: 1,
      right: overrides.sellRight ?? ("C" as const),
      secType: "OPT",
      side: "SELL" as const,
      strike: overrides.sellStrike ?? 620,
    },
  ];

  it("allows defined-risk long callCalendar within 2% NLV with fresh BULLISH/NEUTRAL JEV and non-bearish SPY flow", () => {
    for (const stance of ["BULLISH", "NEUTRAL"] as const) {
      const decision = evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: makeJev(stance),
        netDrift: spyNetDrift("bullish"),
        now: NOW,
        order: {
          engine: "golive-draft-queue",
          legs: calendarLegs(),
          limitPrice: 4.75,
          quantity: 2,
          reason: "dry pre-check",
          symbol: "SPY",
        },
        positions: [],
      });
      expect(decision).toMatchObject({
        decision: "allow",
        maxLoss: 950,
        maxLossPct: 0.95,
        reasons: [],
        structure: "debit-calendar",
      });
    }
  });

  it("denies callCalendar on >2% max loss, BEARISH JEV, bearish net drift, break-risk, short calendar, diagonal, bad date, or non-finite debit", () => {
    // > 2% NLV
    const overCap = evaluateFinalOrderGate({
      accountValue: 40_000,
      jev: makeJev("BULLISH"),
      netDrift: spyNetDrift("bullish"),
      now: NOW,
      order: {
        engine: "golive",
        legs: calendarLegs(),
        limitPrice: 4.75,
        quantity: 2,
        reason: "dry",
        symbol: "SPY",
      },
      positions: [],
    });
    expect(overCap.decision).toBe("deny");
    expect(overCap.reasons.join(" ")).toMatch(/limit is 2%/);

    // BEARISH JEV opposes bullish callCalendar
    const oppJev = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: makeJev("BEARISH"),
      netDrift: spyNetDrift("bullish"),
      now: NOW,
      order: {
        engine: "golive",
        legs: calendarLegs(),
        limitPrice: 4.75,
        quantity: 1,
        reason: "dry",
        symbol: "SPY",
      },
      positions: [],
    });
    expect(oppJev.decision).toBe("deny");
    expect(oppJev.reasons.join(" ")).toMatch(/opposes this bullish structure/);

    // Bearish net drift opposes bullish callCalendar
    const oppDrift = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: makeJev("NEUTRAL"),
      netDrift: spyNetDrift("bearish"),
      now: NOW,
      order: {
        engine: "golive",
        legs: calendarLegs(),
        limitPrice: 4.75,
        quantity: 1,
        reason: "dry",
        symbol: "SPY",
      },
      positions: [],
    });
    expect(oppDrift.decision).toBe("deny");
    expect(oppDrift.reasons.join(" ")).toMatch(
      /opposes this bullish structure/
    );

    // Break-risk denies
    const breakRisk = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: makeJev("BULLISH"),
      netDrift: spyNetDrift("break-risk"),
      now: NOW,
      order: {
        engine: "golive",
        legs: calendarLegs(),
        limitPrice: 4.75,
        quantity: 1,
        reason: "dry",
        symbol: "SPY",
      },
      positions: [],
    });
    expect(breakRisk.decision).toBe("deny");
    expect(breakRisk.reasons.join(" ")).toMatch(/break-risk/);

    // Short calendar (BUY near, SELL far) rejected as undefined risk
    const shortCal = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: makeJev("BULLISH"),
      netDrift: spyNetDrift("bullish"),
      now: NOW,
      order: {
        engine: "golive",
        legs: calendarLegs({ buyExpiry: NEAR_EXPIRY, sellExpiry: FAR_EXPIRY }),
        limitPrice: 4.75,
        quantity: 1,
        reason: "dry",
        symbol: "SPY",
      },
      positions: [],
    });
    expect(shortCal.structure).toBe("rejected");
    expect(shortCal.reasons.join(" ")).toMatch(/short calendar spread/i);

    // Diagonal (different strikes across expiries) rejected
    const diagonal = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: makeJev("BULLISH"),
      netDrift: spyNetDrift("bullish"),
      now: NOW,
      order: {
        engine: "golive",
        legs: calendarLegs({ buyStrike: 620, sellStrike: 625 }),
        limitPrice: 4.75,
        quantity: 1,
        reason: "dry",
        symbol: "SPY",
      },
      positions: [],
    });
    expect(diagonal.structure).toBe("rejected");
    expect(diagonal.reasons.join(" ")).toMatch(/same strike/i);

    // Mixed right, same side, invalid expiry date, non-finite debit, non-positive debit all rejected
    const badCases = [
      {
        legs: calendarLegs({ buyRight: "C", sellRight: "P" }),
        limitPrice: 4.75,
        match: /one right/i,
      },
      {
        legs: [
          { ...calendarLegs()[0]!, side: "BUY" as const },
          { ...calendarLegs()[1]!, side: "BUY" as const },
        ],
        limitPrice: 4.75,
        match: /one BUY leg and one SELL leg/i,
      },
      {
        legs: calendarLegs({ buyExpiry: "20270230" }),
        limitPrice: 4.75,
        match: /valid YYYYMMDD/i,
      },
      {
        legs: calendarLegs(),
        limitPrice: Number.POSITIVE_INFINITY,
        match: /finite debit limit/i,
      },
      {
        legs: calendarLegs(),
        limitPrice: -1,
        match: /finite debit limit/i,
      },
    ];
    for (const c of badCases) {
      const res = evaluateFinalOrderGate({
        accountValue: 100_000,
        jev: makeJev("BULLISH"),
        netDrift: spyNetDrift("bullish"),
        now: NOW,
        order: {
          engine: "golive",
          legs: c.legs,
          limitPrice: c.limitPrice,
          quantity: 1,
          reason: "dry",
          symbol: "SPY",
        },
        positions: [],
      });
      expect(res.structure).toBe("rejected");
      expect(res.reasons.join(" ")).toMatch(c.match);
    }

    // Put calendar with [SELL, BUY] leg order classifies as bearish debit-calendar (denied by BULLISH JEV)
    const [putBuy, putSell] = calendarLegs({ buyRight: "P", sellRight: "P" });
    const putCal = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: makeJev("BULLISH"),
      netDrift: spyNetDrift("bearish"),
      now: NOW,
      order: {
        engine: "golive",
        legs: [putSell!, putBuy!],
        limitPrice: 4.5,
        quantity: 1,
        reason: "dry",
        symbol: "SPY",
      },
      positions: [],
    });
    expect(putCal.structure).toBe("debit-calendar");
    expect(putCal.decision).toBe("deny");
    expect(putCal.reasons.join(" ")).toMatch(/opposes this bearish structure/);
  });
});

describe("end-to-end paper/forward promotion and live send fail-closed guards", () => {
  it("quotes calendar drafts on far/near expiries in goLiveDrafts.queue, passes dry preCheck, and refuses corrupt calendar rows", async () => {
    const plan: GoLivePlanRecord = {
      approvalBasis: null,
      approvedAt: null,
      approvedBy: null,
      createdAt: NOW,
      evidenceUrl: null,
      exitRule: "owner_standing_rule_v1",
      id: "calendar-spread-c-paper",
      limits: {
        maxPositions: 1,
        nameRiskCapPct: 2,
        openRiskCapPct: 2,
        positionRiskPct: 1,
      },
      name: "Long calendar spread C (paper promotion)",
      ownerMessageUrl: null,
      retiredAt: null,
      sleeves: [CALENDAR_SLEEVE],
      status: "proposed",
      updatedAt: NOW,
      version: 1,
    };
    const draftRecord: GoLiveDraftRecord = {
      approvedOrder: null,
      createdAt: NOW,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      entryBasis: "signal_today",
      exitReason: null,
      exitRule: "owner_standing_rule_v1",
      expiry: NEAR_EXPIRY,
      farExpiry: FAR_EXPIRY,
      id: "cal-draft-1",
      kind: "entry",
      longStrike: 620,
      nodeBadgeAtDecision: null,
      parentDraftId: null,
      planId: plan.id,
      planVersion: plan.version,
      quote: null,
      revision: 1,
      shortStrike: 620,
      signalFacts: ["Term ratio 1.04 <= 1.1."],
      sleeveKey: "calendar-spread-c",
      state: "proposed",
      structure: "callCalendar",
      symbol: "SPY",
      topDownThesis: { ...THESIS },
      tradingDay: TRADING_DAY,
      updatedAt: NOW,
    };

    const liveQuotes = vi.fn(async (spreads) =>
      spreads.map(() => ({
        asOf: NOW,
        longAsk: 14.6,
        longBid: 14.5,
        shortAsk: 9.85,
        shortBid: 9.75,
        source: "ibkr_live" as const,
      }))
    );

    setGoLiveDraftsDependenciesForTesting({
      account: async () => ({
        asOf: NOW,
        netLiquidation: 100_000,
        unavailableReason: null,
      }),
      jevVerdict: () => makeJev("BULLISH"),
      liveQuotes,
      netDrift: async () => spyNetDrift("bullish"),
      node: async () => ({ armedAt: null, badge: "running-disarmed" }),
      now: () => NOW,
    });

    const session = ownerSession();
    const baseContextDeps = {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      operatorEmails: [session.user.email],
      requestId: "req-cal-1",
      requireRole: async () => session,
      requireSession: async () => session,
    };
    const context = createApiContext(
      new Request("https://vertex.test/api/orpc/golive-drafts/queue"),
      {
        ...baseContextDeps,
        repositories: {
          goLiveDrafts: {
            collect: async () => ({
              created: 0,
              expired: 0,
              unchanged: 0,
              updated: 0,
            }),
            decide: async () => draftRecord,
            lastRun: async () => ({
              candidateCount: 1,
              generatedAt: NOW,
              planId: plan.id,
              planVersion: plan.version,
            }),
            listDrafts: async () => [draftRecord],
            planInForce: async () => plan,
          },
        } as unknown as Repositories,
      }
    );
    const client = createRouterClient(appRouter, { context });
    const queue = await client.goLiveDrafts.queue({ tradingDay: TRADING_DAY });

    // Live quotes queried BUY far expiry (20270618) and SELL near expiry (20270319) on strike 620C.
    expect(liveQuotes).toHaveBeenCalledWith([
      {
        long: { expiry: FAR_EXPIRY, right: "C", strike: 620, symbol: "SPY" },
        short: { expiry: NEAR_EXPIRY, right: "C", strike: 620, symbol: "SPY" },
      },
    ]);
    expect(queue.drafts).toHaveLength(1);
    const out = queue.drafts[0]!;
    expect(out.farExpiry).toBe(FAR_EXPIRY);
    expect(out.sizing.quantity).toBe(2);
    expect(out.preCheck.webFinalGate).toMatchObject({
      decision: "allow",
      maxLoss: 950,
      maxLossPct: 0.95,
      structure: "debit-calendar",
    });
    // Paper plan is status: "proposed", so PLAN_NOT_APPROVED stays set (never live-approvable).
    expect(out.notApprovable).toEqual(["PLAN_NOT_APPROVED"]);

    // Corrupt stored calendar row (farExpiry: null) is NOT sent to liveQuotes and fails loud with STORAGE_ERROR.
    liveQuotes.mockClear();
    const corruptContext = createApiContext(
      new Request("https://vertex.test/api/orpc/golive-drafts/queue"),
      {
        ...baseContextDeps,
        repositories: {
          goLiveDrafts: {
            collect: async () => ({
              created: 0,
              expired: 0,
              unchanged: 0,
              updated: 0,
            }),
            decide: async () => draftRecord,
            lastRun: async () => null,
            listDrafts: async () => [{ ...draftRecord, farExpiry: null }],
            planInForce: async () => plan,
          },
        } as unknown as Repositories,
      }
    );
    const corruptClient = createRouterClient(appRouter, {
      context: corruptContext,
    });
    await expect(
      corruptClient.goLiveDrafts.queue({ tradingDay: TRADING_DAY })
    ).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    expect(liveQuotes).not.toHaveBeenCalled();
  });

  it("allows callCalendar in isolated paperOrders.comboPreview and comboSubmit", async () => {
    let seq = 0;
    let account: PaperAccountRecord = {
      accountMode: "paper",
      cash: 100_000,
      createdAt: NOW,
      reservedCollateral: 0,
      resetCount: 0,
      startingCash: 100_000,
      updatedAt: NOW,
      userId: "owner-1",
    };
    let orders: PaperOrderRecord[] = [];
    const positions: PaperPositionRecord[] = [];
    let fills: PaperFillRecord[] = [];

    const paperRepo: PaperOrdersRepository = {
      cancelOrder: async () => {
        throw new Error("unused");
      },
      createOrder: async (input) => {
        const order: PaperOrderRecord = {
          accountMode: "paper",
          collateralDelta: input.collateralDelta,
          createdAt: NOW,
          fillPrice: input.limitPrice,
          id: `pord-${++seq}`,
          kind: input.kind,
          legs: input.legs,
          limitPrice: input.limitPrice,
          maxLoss: input.maxLoss,
          orderRef: input.orderRef,
          quantity: input.quantity,
          side: input.side,
          status: "filled",
          structure: input.structure,
          symbol: input.symbol,
          updatedAt: NOW,
          userId: input.userId,
        };
        orders = [order, ...orders];
        const fill: PaperFillRecord = {
          accountMode: "paper",
          filledAt: NOW,
          fillPrice: input.limitPrice,
          id: `pfill-${++seq}`,
          kind: input.kind,
          label: input.label,
          netCashDelta: -input.limitPrice * input.quantity * 100,
          orderId: order.id,
          quantity: input.quantity,
          realizedPnl: null,
          symbol: input.symbol,
          userId: input.userId,
        };
        fills = [fill, ...fills];
        account = { ...account, cash: account.cash + fill.netCashDelta };
        return { fill, order };
      },
      fillOrder: async () => {
        throw new Error("unused");
      },
      getState: async (): Promise<PaperLedgerState> => ({
        account,
        fills,
        orders,
        positions,
      }),
      resetAccount: async () => {
        throw new Error("unused");
      },
    };

    setPaperOrdersDependenciesForTesting({
      jevVerdict: () => makeJev("BULLISH"),
      now: () => NOW,
    });

    const session = ownerSession();
    const context = createApiContext(
      new Request("https://vertex.test/api/orpc/paper-orders"),
      {
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: [session.user.email],
        paperOrdersConfirmSecret: SECRET,
        repositories: { paperOrders: paperRepo } as unknown as Repositories,
        requestId: "req-paper-cal-1",
        requireRole: async () => session,
        requireSession: async () => session,
      }
    );
    const client = createRouterClient(appRouter, { context });
    const combo = buildCombo(CALENDAR_SPREAD, 2, 4.75);

    const preview = await client.paperOrders.comboPreview(combo);
    expect(preview).toMatchObject({
      identity: "paper",
      maxLoss: 950,
      maxLossPct: 0.95,
      structure: "debit-calendar",
    });
    expect(preview.review.accepted).toBe(true);
    expect(preview.confirmToken).toBeTruthy();

    const submitted = await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: preview.confirmToken!,
      fillImmediately: true,
      order: combo,
    });
    expect(submitted.identity).toBe("paper");
    expect(submitted.order.structure).toBe("debit-calendar");
    expect(submitted.order.status).toBe("filled");
  });

  it("refuses live calendar sends on BOTH golive-send-gate.ts and direct vertexOrders.comboPreview", async () => {
    const combo = buildCombo(CALENDAR_SPREAD, 2, 4.75);
    const approvedDraft: GoLiveDraftRecord = {
      approvedOrder: combo,
      createdAt: NOW,
      decidedAt: NOW,
      decidedBy: "owner-1",
      decisionNote: null,
      entryBasis: "signal_today",
      exitReason: null,
      exitRule: "owner_standing_rule_v1",
      expiry: NEAR_EXPIRY,
      farExpiry: FAR_EXPIRY,
      id: "cal-approved-1",
      kind: "entry",
      longStrike: 620,
      nodeBadgeAtDecision: "running-armed",
      parentDraftId: null,
      planId: "pie",
      planVersion: 1,
      quote: null,
      revision: 2,
      shortStrike: 620,
      signalFacts: [],
      sleeveKey: "calendar-spread-c",
      state: "approved",
      structure: "callCalendar",
      symbol: "SPY",
      topDownThesis: { ...THESIS },
      tradingDay: TRADING_DAY,
      updatedAt: NOW,
    };
    const approvedPlan: GoLivePlanRecord = {
      approvalBasis: "owner_decision",
      approvedAt: NOW,
      approvedBy: "Owner",
      createdAt: NOW,
      evidenceUrl: null,
      exitRule: "owner_standing_rule_v1",
      id: "pie",
      limits: {
        maxPositions: 4,
        nameRiskCapPct: 2,
        openRiskCapPct: 4,
        positionRiskPct: 1,
      },
      name: "Pie",
      ownerMessageUrl: "https://discord.com/channels/1/2/3",
      retiredAt: null,
      sleeves: [CALENDAR_SLEEVE],
      status: "approved",
      updatedAt: NOW,
      version: 1,
    };

    // Gate 1: golive-send-gate.ts refuses with CALENDAR_NOT_ON_SEND_PATH even when armed & v3 enabled.
    const refusals = goLiveSendRefusals({
      account: {
        netLiquidation: 100_000,
        openOrders: [],
        positions: [],
      },
      draftId: approvedDraft.id,
      drafts: [approvedDraft],
      node: {
        arm: null,
        badge: "running-armed",
        checkedAt: NOW.toISOString(),
      },
      now: NOW,
      order: combo,
      plan: approvedPlan,
      sendEnabled: true,
    });
    expect(refusals).toEqual([
      expect.stringContaining("GO-LIVE CALENDAR_NOT_ON_SEND_PATH"),
    ]);

    // Gate 2: direct vertexOrders.comboPreview (without goLiveDraftId) refuses opening debit-calendar.
    setVertexOrdersDependenciesForTesting({
      jevVerdict: () => makeJev("BULLISH"),
      mock: {
        account: async () => ({
          accountId: "DU123",
          caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
          connected: true,
          dataAsOf: NOW.toISOString(),
          gates: {
            killSwitch: false,
            optionsOnly: true,
            orderPolicy: "options_only_defined_risk_v3",
          },
          netLiquidation: 100_000,
          openOrders: [],
          positions: [],
        }),
        cancel: async () => {
          throw new Error("unused");
        },
        mode: "simulated",
        place: async () => {
          throw new Error("must never submit live calendar");
        },
        placeCombo: async () => {
          throw new Error("must never submit live calendar combo");
        },
      },
      netDrift: async () => spyNetDrift("bullish"),
      now: () => NOW,
    });
    const session = ownerSession();
    const context = createApiContext(
      new Request("https://vertex.test/api/orpc/vertex-orders/combo-preview"),
      {
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: [session.user.email],
        repositories: {} as Repositories,
        requestId: "req-live-cal-1",
        requireRole: async () => session,
        requireSession: async () => session,
        vertexOrders: {
          bridgeToken: "b".repeat(40),
          bridgeUrl: "http://127.0.0.1:3470",
          confirmSecret: SECRET,
          enabled: false,
          submission: "disabled",
        },
      }
    );
    const client = createRouterClient(appRouter, { context });
    const livePreview = await client.vertexOrders.comboPreview(combo);
    expect(livePreview.review.accepted).toBe(false);
    expect(livePreview.review.finalGate?.structure).toBe("debit-calendar");
    expect(livePreview.review.reasons.join(" ")).toMatch(
      /Opening calendar spreads are not enabled on the live order path yet/
    );
    expect(livePreview.confirmToken).toBeNull();
  });
});
