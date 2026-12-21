import type { SafeAuthSession } from "@darkfactory/auth/types";
import type {
  GoLiveDraftRecord,
  GoLivePlanRecord,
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
  GOLIVE_IRON_BUTTERFLY_STRUCTURES,
  GOLIVE_PAPER_ONLY_PLAN_IDS,
  GoLivePlanSleeveSchema,
  goLiveStrikesFitStructure,
} from "./contracts/golive-drafts.ts";
import type { JevVerdictOutput } from "./contracts/jev-verdict.ts";
import type { VertexComboInput } from "./contracts/vertex-orders.ts";
import { createApiContext } from "./server/context.ts";
import {
  classifyStructure,
  evaluateFinalOrderGate,
  type FinalGateOrder,
} from "./server/final-order-gate.ts";
import {
  setGoLiveDraftsDependenciesForTesting,
  type GoLiveDraftsRepositoryPort,
} from "./server/golive-drafts.ts";
import {
  buildCombo,
  limitFromQuote,
  strikeWidth,
} from "./server/golive-drafts-sizing.ts";
import { goLiveSendRefusals } from "./server/golive-send-gate.ts";
import { setPaperOrdersDependenciesForTesting } from "./server/paper-orders.ts";
import { appRouter } from "./server/router.ts";
import { setVertexOrdersDependenciesForTesting } from "./server/vertex-orders.ts";
import { evaluateOpeningCombo } from "./server/vertex-orders-rules.ts";

// 2026-12-21 15:00 UTC = 10:00 ET (Monday regular NYSE session)
const NOW = new Date("2026-12-21T15:00:00Z");
const TRADING_DAY = "2026-12-21";
const ZERO_DTE_EXPIRY = "20261221";
const SECRET = "s".repeat(48);

const THESIS = {
  ideaDriver: "SPX 0DTE calm-day iron butterfly / trend-day credit spread.",
  macroTopDown: "Ex-FOMC session with benign intraday vol regime.",
  portfolioVolatilityTarget: "Hard 2% NLV defined-risk cap on $100k paper NLV.",
  systematicProcess: "Zero-lookahead 10:30 ORB / 13:00 MRR2 regime switch.",
} as const;

const ownerSession = (): SafeAuthSession => ({
  principal: { role: "admin", status: "active", userId: "owner-1" },
  session: {
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    id: "sess-spx0dte",
    ipAddress: "127.0.0.1",
    updatedAt: NOW,
    userAgent: "vitest",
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

const makeJev = (
  stance: "BULLISH" | "NEUTRAL" | "BEARISH"
): JevVerdictOutput => ({
  configured: true,
  lastFailure: null,
  minIntervalSeconds: 1800,
  nextRefreshAt: null,
  notes: [],
  refreshed: false,
  staleAfterSeconds: 3600,
  state: "fresh",
  symbol: "SPX",
  throttled: false,
  verdict: {
    choice: stance,
    dataAsOf: TRADING_DAY,
    decidedAt: NOW.toISOString(),
    factors: [],
    model: "m",
    probabilities: { BEARISH: 0.1, BULLISH: 0.1, NEUTRAL: 0.8 },
    reason: "fresh test verdict",
    sentFields: [],
    stance,
  },
});

const makeIronButterflyOrder = (
  expiry = ZERO_DTE_EXPIRY,
  center = 6000,
  wing = 20,
  limitPrice = -10.5
): VertexComboInput => ({
  legs: [
    { expiry, ratio: 1, right: "P", side: "SELL", strike: center },
    { expiry, ratio: 1, right: "C", side: "SELL", strike: center },
    { expiry, ratio: 1, right: "P", side: "BUY", strike: center - wing },
    { expiry, ratio: 1, right: "C", side: "BUY", strike: center + wing },
  ],
  limitPrice,
  quantity: 1,
  symbol: "SPX",
});

const makePaperRepo = (startingCash = 100_000) => {
  let state: PaperLedgerState = {
    account: {
      accountMode: "paper",
      cash: startingCash,
      createdAt: NOW,
      reservedCollateral: 0,
      resetCount: 0,
      startingCash,
      updatedAt: NOW,
      userId: "owner-1",
    },
    fills: [],
    orders: [],
    positions: [],
  };
  let seq = 0;

  const repo: PaperOrdersRepository = {
    cancelOrder: async () => {
      throw new Error("unused");
    },
    createOrder: async (input) => {
      seq += 1;
      const orderId = `ord-${seq}`;
      const fillPrice = input.limitPrice;
      const netCashDelta =
        Math.round(-fillPrice * input.quantity * 100 * 100) / 100;
      const allReducing =
        input.legs.length > 0 &&
        input.legs.every((leg) => {
          const pos = state.positions.find(
            (p) =>
              p.symbol === input.symbol &&
              p.expiry === leg.expiry &&
              p.strike === leg.strike &&
              p.right === leg.right
          );
          const delta =
            (leg.side === "BUY" ? 1 : -1) * leg.ratio * input.quantity;
          return (
            pos !== undefined && Math.sign(pos.quantity) !== Math.sign(delta)
          );
        });

      let closedSignedBasis = 0;
      const nextPositions: PaperPositionRecord[] = [...state.positions];
      const pairs = Math.max(1, input.legs.length / 2);
      const absNetPerPair = Math.abs(fillPrice) / pairs;
      const base = Math.max(
        0.01,
        Math.round(absNetPerPair * 0.25 * 10_000) / 10_000
      );

      for (const leg of input.legs) {
        const delta =
          (leg.side === "BUY" ? 1 : -1) * leg.ratio * input.quantity;
        const idx = nextPositions.findIndex(
          (p) =>
            p.symbol === input.symbol &&
            p.expiry === leg.expiry &&
            p.strike === leg.strike &&
            p.right === leg.right
        );
        if (allReducing && idx >= 0) {
          const existing = nextPositions[idx] as PaperPositionRecord;
          closedSignedBasis += -delta * existing.avgPrice * 100;
          const nextQty = existing.quantity + delta;
          if (nextQty === 0) nextPositions.splice(idx, 1);
          else nextPositions[idx] = { ...existing, quantity: nextQty };
        } else {
          const legPrice =
            fillPrice >= 0
              ? leg.side === "BUY"
                ? base + absNetPerPair
                : base
              : leg.side === "SELL"
                ? base + absNetPerPair
                : base;
          nextPositions.push({
            accountMode: "paper",
            avgPrice: legPrice,
            expiry: leg.expiry,
            id: `pos-${seq}-${leg.strike}-${leg.right}`,
            quantity: delta,
            right: leg.right,
            strike: leg.strike,
            symbol: input.symbol,
            updatedAt: NOW,
            userId: "owner-1",
          });
        }
      }

      const realizedPnl = allReducing
        ? Math.round((netCashDelta - closedSignedBasis) * 100) / 100
        : null;
      const order: PaperOrderRecord = {
        accountMode: "paper",
        collateralDelta: input.collateralDelta,
        createdAt: NOW,
        fillPrice,
        id: orderId,
        kind: input.kind,
        legs: input.legs.map((l) => ({ ...l })),
        limitPrice: input.limitPrice,
        maxLoss: input.maxLoss,
        orderRef: input.orderRef,
        quantity: input.quantity,
        side: input.side,
        status: "filled",
        structure: input.structure,
        symbol: input.symbol,
        updatedAt: NOW,
        userId: "owner-1",
      };
      const fill: PaperFillRecord = {
        accountMode: "paper",
        filledAt: NOW,
        fillPrice,
        id: `fill-${seq}`,
        kind: input.kind,
        label: input.label,
        netCashDelta,
        orderId,
        quantity: input.quantity,
        realizedPnl,
        symbol: input.symbol,
        userId: "owner-1",
      };
      state = {
        account: {
          ...state.account,
          cash: Math.round((state.account.cash + netCashDelta) * 100) / 100,
          reservedCollateral: Math.max(
            0,
            Math.round(
              (state.account.reservedCollateral + input.collateralDelta) * 100
            ) / 100
          ),
        },
        fills: [...state.fills, fill],
        orders: [...state.orders, order],
        positions: nextPositions,
      };
      return { fill, order };
    },
    fillOrder: async () => {
      throw new Error("unused");
    },
    getState: async () => state,
    resetAccount: async () => state.account,
  };
  return { getState: () => state, repo };
};

afterEach(() => {
  setGoLiveDraftsDependenciesForTesting({});
  setPaperOrdersDependenciesForTesting(undefined);
  setVertexOrdersDependenciesForTesting(undefined);
});

describe("SPX 0DTE paper-only contracts, sizing, and live-send guards", () => {
  it("validates 0DTE fixed-point sleeves and rejects malformed 0DTE/calendar/widthPoints shapes", () => {
    expect(GOLIVE_IRON_BUTTERFLY_STRUCTURES.has("ironButterfly")).toBe(true);
    expect(
      GOLIVE_PAPER_ONLY_PLAN_IDS.has("spx-0dte-regime-switch-mrr075-paper")
    ).toBe(true);
    expect(
      GOLIVE_PAPER_ONLY_PLAN_IDS.has("spx-0dte-regime-switch-mrr090-paper")
    ).toBe(true);
    expect(
      GOLIVE_PAPER_ONLY_PLAN_IDS.has("spx-0dte-edge2-standalone-1545-paper")
    ).toBe(true);

    const validFly = {
      anchorDelta: 0.5,
      budgetPct: 1,
      definitionNote: "SPX 0DTE calm ATM iron butterfly",
      definitionVariant: "as_studied" as const,
      dteMin: 0,
      dteTarget: 0,
      key: "edge1-calm-fly",
      name: "Edge 1 Calm Fly",
      runKey: "reel-dhn6hagl45/edge1",
      structure: "ironButterfly" as const,
      symbols: ["SPX"],
      widthPoints: 20,
      widthSigma: 0,
    };
    expect(GoLivePlanSleeveSchema.safeParse(validFly).success).toBe(true);

    // Calendar with dteMin === 0 or widthPoints -> refused
    expect(
      GoLivePlanSleeveSchema.safeParse({
        anchorDelta: 0.3,
        budgetPct: 1,
        definitionNote: "bad cal",
        definitionVariant: "as_studied",
        dteMin: 0,
        dteTarget: 100,
        farDteMin: 160,
        farDteTarget: 200,
        key: "bad-cal",
        name: "Bad cal",
        runKey: "lib/cal",
        structure: "callCalendar",
        symbols: ["SPY"],
        widthPoints: 10,
        widthSigma: 0,
      }).success
    ).toBe(false);

    // Mismatched 0DTE (dteMin 0, dteTarget 5) -> refused
    expect(
      GoLivePlanSleeveSchema.safeParse({ ...validFly, dteTarget: 5 }).success
    ).toBe(false);

    // 0DTE without widthPoints or with positive widthSigma -> refused
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...validFly,
        widthPoints: undefined,
        widthSigma: 1,
      }).success
    ).toBe(false);

    // Non-0DTE ironButterfly -> refused
    expect(
      GoLivePlanSleeveSchema.safeParse({
        ...validFly,
        dteMin: 10,
        dteTarget: 20,
        widthPoints: undefined,
        widthSigma: 1,
      }).success
    ).toBe(false);

    // Non-0DTE vertical with widthPoints -> refused
    expect(
      GoLivePlanSleeveSchema.safeParse({
        anchorDelta: 0.25,
        budgetPct: 1,
        definitionNote: "bad",
        definitionVariant: "as_studied",
        dteMin: 30,
        dteTarget: 45,
        key: "bad-vert",
        name: "Bad vert",
        runKey: "lib/vert",
        structure: "putCreditVertical",
        symbols: ["SPY"],
        widthPoints: 10,
        widthSigma: 1,
      }).success
    ).toBe(false);

    expect(goLiveStrikesFitStructure("ironButterfly", 5980, 6000)).toBe(true);
    expect(goLiveStrikesFitStructure("ironButterfly", 6000, 6000)).toBe(false);
    expect(goLiveStrikesFitStructure("ironButterfly", 6020, 6000)).toBe(false);
  });

  it("builds deterministic 4-leg iron butterfly combos and fails closed on 2-leg quotes", () => {
    const spread = {
      expiry: ZERO_DTE_EXPIRY,
      longStrike: 5980,
      shortStrike: 6000,
      structure: "ironButterfly" as const,
      symbol: "SPX",
    };
    expect(strikeWidth(spread)).toBe(20);
    expect(buildCombo(spread, 1, -10.5)).toEqual(makeIronButterflyOrder());
    expect(
      limitFromQuote(
        "ironButterfly",
        { longAsk: 2, longBid: 1.8, shortAsk: 12.5, shortBid: 12.2 },
        20
      )
    ).toBeNull();
  });

  it("skips live 2-leg quote lookup for ironButterfly drafts in goLiveDrafts.queue", async () => {
    const liveQuotes = vi.fn(async () => []);
    const flyDraft: GoLiveDraftRecord = {
      approvedOrder: null,
      createdAt: NOW,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      entryBasis: "signal_today",
      exitReason: null,
      exitRule: "owner_standing_rule_v1",
      expiry: ZERO_DTE_EXPIRY,
      farExpiry: null,
      id: "draft-fly-1",
      kind: "entry",
      longStrike: 5980,
      nodeBadgeAtDecision: null,
      parentDraftId: null,
      planId: "spx-0dte-regime-switch-mrr075-paper",
      planVersion: 1,
      quote: null,
      revision: 1,
      shortStrike: 6000,
      signalFacts: ["MRR2 0.62"],
      sleeveKey: "edge1-calm-fly-mrr075",
      state: "proposed",
      structure: "ironButterfly",
      symbol: "SPX",
      topDownThesis: { ...THESIS },
      tradingDay: TRADING_DAY,
      updatedAt: NOW,
    };
    const repo: GoLiveDraftsRepositoryPort = {
      collect: async () => {
        throw new Error("unused");
      },
      decide: async () => {
        throw new Error("unused");
      },
      lastRun: async () => null,
      listDrafts: async () => [flyDraft],
      planInForce: async () => ({
        approvalBasis: null,
        approvedAt: null,
        approvedBy: null,
        createdAt: NOW,
        evidenceUrl: null,
        exitRule: "owner_standing_rule_v1",
        id: "spx-0dte-regime-switch-mrr075-paper",
        limits: {
          maxPositions: 1,
          nameRiskCapPct: 2,
          openRiskCapPct: 2,
          positionRiskPct: 2,
        },
        name: "SPX 0DTE Paper",
        ownerMessageUrl: null,
        retiredAt: null,
        sleeves: [
          {
            anchorDelta: 0.5,
            budgetPct: 2,
            definitionNote: "Paper only",
            definitionVariant: "as_studied",
            dteMin: 0,
            dteTarget: 0,
            key: "edge1-calm-fly-mrr075",
            name: "Edge 1",
            runKey: "reel-dhn6hagl45/edge1",
            structure: "ironButterfly",
            symbols: ["SPX"],
            widthPoints: 20,
            widthSigma: 0,
          },
        ],
        status: "proposed",
        updatedAt: NOW,
        version: 1,
      }),
    };
    setGoLiveDraftsDependenciesForTesting({
      account: async () => ({
        asOf: NOW,
        netLiquidation: 100_000,
        unavailableReason: null,
      }),
      liveQuotes,
      node: async () => ({ armedAt: null, badge: "running-disarmed" }),
      now: () => NOW,
    });
    const session = ownerSession();
    const context = createApiContext(
      new Request("https://vertex.test/api/orpc/go-live-drafts/queue"),
      {
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: [session.user.email],
        repositories: { goLiveDrafts: repo } as unknown as Repositories,
        requestId: "req-fly-q",
        requireRole: async () => session,
        requireSession: async () => session,
      }
    );
    const client = createRouterClient(appRouter, { context });
    const queue = await client.goLiveDrafts.queue({ tradingDay: TRADING_DAY });
    expect(liveQuotes).not.toHaveBeenCalled();
    expect(queue.drafts[0]?.sizing.reason).toBe("no_quote");
  });

  it("classifies 4-leg iron butterflies ONLY when allowIronButterfly is true and rejects every invalid shape", () => {
    const order: FinalGateOrder = {
      engine: "paper-ticket",
      legs: makeIronButterflyOrder().legs.map((l) => ({
        ...l,
        secType: "OPT",
      })),
      limitPrice: -10.5,
      quantity: 1,
      reason: "test",
      symbol: "SPX",
    };

    // Default (live callers): REJECTED
    expect(classifyStructure(order).kind).toBe("rejected");
    const liveGate = evaluateFinalOrderGate({
      accountValue: 100_000,
      jev: makeJev("NEUTRAL"),
      netDrift: { kind: "not-applicable" },
      now: NOW,
      order,
      positions: [],
    });
    expect(liveGate.decision).toBe("deny");
    expect(liveGate.structure).toBe("rejected");

    // Opt-in paper path: ACCEPTED with exact max loss = (20 - 10.5) * 100 = $950
    const paperClass = classifyStructure(order, { allowIronButterfly: true });
    expect(paperClass).toEqual({
      direction: null,
      kind: "iron-butterfly",
      maxLoss: 950,
      reasons: [],
    });

    // Invalid shapes rejected even with allowIronButterfly: true
    expect(
      classifyStructure(
        {
          ...order,
          legs: order.legs.map((l, i) =>
            i === 0 ? { ...l, expiry: "20261222" } : l
          ),
        },
        { allowIronButterfly: true }
      ).kind
    ).toBe("rejected");
    expect(
      classifyStructure(
        {
          ...order,
          legs: order.legs.map((l, i) => (i === 0 ? { ...l, right: "C" } : l)),
        },
        { allowIronButterfly: true }
      ).kind
    ).toBe("rejected");
    expect(
      classifyStructure(
        {
          ...order,
          legs: order.legs.map((l, i) =>
            i === 1 ? { ...l, strike: 6005 } : l
          ),
        },
        { allowIronButterfly: true }
      ).kind
    ).toBe("rejected");
    expect(
      classifyStructure(
        {
          ...order,
          legs: order.legs.map((l, i) =>
            i === 3 ? { ...l, strike: 6030 } : l
          ),
        },
        { allowIronButterfly: true }
      ).kind
    ).toBe("rejected");
    expect(
      classifyStructure(
        { ...order, limitPrice: 2.0 },
        { allowIronButterfly: true }
      ).kind
    ).toBe("rejected");
    expect(
      classifyStructure(
        { ...order, limitPrice: -20.0 },
        { allowIronButterfly: true }
      ).kind
    ).toBe("rejected");
  });

  it("refuses ironButterfly, 0DTE, and PAPER_ONLY_PLAN_IDS on golive-send-gate and live vertexOrders even after 16:00 ET", async () => {
    const combo = makeIronButterflyOrder();
    const draft: GoLiveDraftRecord = {
      approvedOrder: combo,
      createdAt: NOW,
      decidedAt: NOW,
      decidedBy: "owner",
      decisionNote: null,
      entryBasis: "signal_today",
      exitReason: null,
      exitRule: "owner_standing_rule_v1",
      expiry: ZERO_DTE_EXPIRY,
      farExpiry: null,
      id: "draft-spx-0dte",
      kind: "entry",
      longStrike: 5980,
      nodeBadgeAtDecision: "running-armed",
      parentDraftId: null,
      planId: "spx-0dte-regime-switch-mrr075-paper",
      planVersion: 1,
      quote: null,
      revision: 2,
      shortStrike: 6000,
      signalFacts: [],
      sleeveKey: "edge1-calm-fly-mrr075",
      state: "approved",
      structure: "ironButterfly",
      symbol: "SPX",
      topDownThesis: { ...THESIS },
      tradingDay: TRADING_DAY,
      updatedAt: NOW,
    };
    const plan: GoLivePlanRecord = {
      approvalBasis: "owner_decision",
      approvedAt: NOW,
      approvedBy: "Owner",
      createdAt: NOW,
      evidenceUrl: null,
      exitRule: "owner_standing_rule_v1",
      id: "spx-0dte-regime-switch-mrr075-paper",
      limits: {
        maxPositions: 1,
        nameRiskCapPct: 2,
        openRiskCapPct: 2,
        positionRiskPct: 2,
      },
      name: "SPX 0DTE Paper",
      ownerMessageUrl: "https://discord.com/channels/1/2/3",
      retiredAt: null,
      sleeves: [],
      status: "approved",
      updatedAt: NOW,
      version: 1,
    };

    const refusals = goLiveSendRefusals({
      account: { netLiquidation: 100_000, openOrders: [], positions: [] },
      draftId: draft.id,
      drafts: [draft],
      node: { arm: null, badge: "running-armed", checkedAt: NOW.toISOString() },
      now: NOW,
      order: combo,
      plan,
      sendEnabled: true,
    });
    expect(refusals).toEqual(
      expect.arrayContaining([
        expect.stringContaining("GO-LIVE IRON_BUTTERFLY_NOT_ON_SEND_PATH"),
        expect.stringContaining("GO-LIVE ZERO_DTE_NOT_ON_SEND_PATH"),
        expect.stringContaining("GO-LIVE PAPER_ONLY_PLAN_NOT_ON_SEND_PATH"),
      ])
    );

    // Post-16:00 ET timezone check (2026-12-21 16:30 ET = 21:30 UTC): active NY session is 2026-12-22!
    // Live evaluateOpeningCombo must reject 20261222 as 0DTE even though UTC date is still 2026-12-21!
    const afterCloseEt = new Date("2026-12-21T21:30:00Z");
    const nextDayVertical: VertexComboInput = {
      legs: [
        {
          expiry: "20261222",
          ratio: 1,
          right: "P",
          side: "SELL",
          strike: 5950,
        },
        { expiry: "20261222", ratio: 1, right: "P", side: "BUY", strike: 5930 },
      ],
      limitPrice: -2.5,
      quantity: 1,
      symbol: "SPX",
    };
    const liveAccount = {
      caps: { leapsMinDays: 365, leapsPct: 6, shortPct: 2 },
      gates: { killSwitch: false, optionsOnly: true },
      netLiquidation: 100_000,
      openOrders: [],
      positions: [],
    };
    const liveEval = evaluateOpeningCombo(
      nextDayVertical,
      liveAccount,
      afterCloseEt
    );
    expect(liveEval.accepted).toBe(false);
    expect(liveEval.reasons.join(" ")).toContain("expiry must be after today");

    // With allowZeroDte: true (isolated paper path), same-session 0DTE passes while past expiry fails.
    const paperEvalOk = evaluateOpeningCombo(
      nextDayVertical,
      liveAccount,
      afterCloseEt,
      {
        allowZeroDte: true,
      }
    );
    expect(paperEvalOk.accepted).toBe(true);
    const paperEvalPast = evaluateOpeningCombo(
      {
        ...nextDayVertical,
        legs: nextDayVertical.legs.map((l) => ({ ...l, expiry: "20261221" })),
      },
      liveAccount,
      afterCloseEt,
      { allowZeroDte: true }
    );
    expect(paperEvalPast.accepted).toBe(false);
    expect(paperEvalPast.reasons.join(" ")).toContain(
      "expiry must not be in the past"
    );

    // Friday 16:30 ET rolls across Sat+Sun to Monday (2026-12-21): covers non-trading-day advance.
    const fridayAfterCloseEt = new Date("2026-12-18T21:30:00Z");
    const monday0dte = evaluateOpeningCombo(
      {
        ...nextDayVertical,
        legs: nextDayVertical.legs.map((l) => ({ ...l, expiry: "20261221" })),
      },
      liveAccount,
      fridayAfterCloseEt
    );
    expect(monday0dte.accepted).toBe(false);
    expect(monday0dte.reasons.join(" ")).toContain(
      "expiry must be after today"
    );
  });

  it("allows SPX 0DTE iron butterflies and credit spreads in paperOrders with exact collateral and 2% cap", async () => {
    const { repo } = makePaperRepo(100_000);
    setPaperOrdersDependenciesForTesting({
      jevVerdict: () => makeJev("NEUTRAL"),
      now: () => NOW,
    });
    const session = ownerSession();
    const context = createApiContext(
      new Request("https://vertex.test/api/orpc/paper-orders/combo-preview"),
      {
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        operatorEmails: [session.user.email],
        paperOrdersConfirmSecret: SECRET,
        repositories: { paperOrders: repo } as unknown as Repositories,
        requestId: "req-paper-fly",
        requireRole: async () => session,
        requireSession: async () => session,
      }
    );
    const client = createRouterClient(appRouter, { context });

    // 1. Open 0DTE SPX 20-pt iron butterfly at -$10.50 credit -> maxLoss $950 <= $2,000 (2% cap), collateral +$2,000
    const fly = makeIronButterflyOrder(ZERO_DTE_EXPIRY, 6000, 20, -10.5);
    const openPreview = await client.paperOrders.comboPreview(fly);
    expect(openPreview.review.accepted).toBe(true);
    expect(openPreview.structure).toBe("iron-butterfly");
    expect(openPreview.maxLoss).toBe(950);
    expect(openPreview.confirmToken).not.toBeNull();

    const openSubmit = await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: openPreview.confirmToken as string,
      fillImmediately: true,
      order: fly,
    });
    expect(openSubmit.order.collateralDelta).toBe(2000);
    const midStatus = await client.paperOrders.status({});
    expect(midStatus.account.reservedCollateral).toBe(2000);
    // Entry must be NLV-neutral ($100,000)
    expect(midStatus.account.netLiquidation).toBe(100_000);

    // 2. Risk-reducing close at +$4.50 debit -> releases -$2,000 collateral, realized P&L = +$600
    const closeOrder: VertexComboInput = {
      legs: fly.legs.map((l) => ({
        ...l,
        side: l.side === "BUY" ? "SELL" : "BUY",
      })),
      limitPrice: 4.5,
      quantity: 1,
      symbol: "SPX",
    };
    const closePreview = await client.paperOrders.comboPreview(closeOrder);
    expect(closePreview.review.accepted).toBe(true);
    expect(closePreview.structure).toBe("risk-reducing");

    const closeSubmit = await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: closePreview.confirmToken as string,
      fillImmediately: true,
      order: closeOrder,
    });
    expect(closeSubmit.order.collateralDelta).toBe(-2000);
    expect(closeSubmit.fill?.realizedPnl).toBe(600);
    const finalStatus = await client.paperOrders.status({});
    expect(finalStatus.account.reservedCollateral).toBe(0);
    expect(finalStatus.account.realizedPnl).toBe(600);
    expect(finalStatus.account.netLiquidation).toBe(100_600);

    // 3. 30-pt wing iron butterfly with $5 credit -> maxLoss $2,500 > 2% NLV ($2,012) -> rejected!
    const tooWide = makeIronButterflyOrder(ZERO_DTE_EXPIRY, 6000, 30, -5.0);
    const widePreview = await client.paperOrders.comboPreview(tooWide);
    expect(widePreview.review.accepted).toBe(false);
    expect(widePreview.review.reasons.join(" ")).toMatch(/limit is 2%/);

    // 4. Closing two separate credit verticals (5900P/5920P + 6100C/6120C) in one 4-leg combo
    // releases ONLY -$4,000 collateral (20w + 20w), NOT -$11,000 ((6120-5900)/2 * 100)!
    const putSpread: VertexComboInput = {
      legs: [
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "P",
          side: "SELL",
          strike: 5920,
        },
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "P",
          side: "BUY",
          strike: 5900,
        },
      ],
      limitPrice: -2.0,
      quantity: 1,
      symbol: "SPX",
    };
    const callSpread: VertexComboInput = {
      legs: [
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "C",
          side: "SELL",
          strike: 6100,
        },
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "C",
          side: "BUY",
          strike: 6120,
        },
      ],
      limitPrice: -2.0,
      quantity: 1,
      symbol: "SPX",
    };
    const pPrev = await client.paperOrders.comboPreview(putSpread);
    expect(pPrev.review.accepted).toBe(true);
    await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: pPrev.confirmToken as string,
      fillImmediately: true,
      order: putSpread,
    });
    const cPrev = await client.paperOrders.comboPreview(callSpread);
    expect(cPrev.review.accepted).toBe(true);
    await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: cPrev.confirmToken as string,
      fillImmediately: true,
      order: callSpread,
    });
    expect(
      (await client.paperOrders.status({})).account.reservedCollateral
    ).toBe(4000);

    const closeBoth: VertexComboInput = {
      legs: [
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "P",
          side: "BUY",
          strike: 5920,
        },
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "P",
          side: "SELL",
          strike: 5900,
        },
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "C",
          side: "BUY",
          strike: 6100,
        },
        {
          expiry: ZERO_DTE_EXPIRY,
          ratio: 1,
          right: "C",
          side: "SELL",
          strike: 6120,
        },
      ],
      limitPrice: 1.0,
      quantity: 1,
      symbol: "SPX",
    };
    const closeBothPrev = await client.paperOrders.comboPreview(closeBoth);
    expect(closeBothPrev.review.accepted).toBe(true);
    expect(closeBothPrev.structure).toBe("risk-reducing");
    const closeBothSub = await client.paperOrders.comboSubmit({
      confirm: true,
      confirmToken: closeBothPrev.confirmToken as string,
      fillImmediately: true,
      order: closeBoth,
    });
    expect(closeBothSub.order.collateralDelta).toBe(-4000);
    expect(
      (await client.paperOrders.status({})).account.reservedCollateral
    ).toBe(0);
  });
});
