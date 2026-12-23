import type { PortfolioMonitorExecution } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  buildTradeJournalAutopsy,
  DEFAULT_TILT_COOLDOWN_MINUTES,
  parseIbkrClock,
  US_WASH_SALE_WINDOW_DAYS,
} from "./trade-journal-autopsy.ts";
import type { JournalAttachedTradePlan } from "./trade-journal-model.ts";

const makeFill = (
  overrides: Partial<PortfolioMonitorExecution> = {}
): PortfolioMonitorExecution => ({
  avgPrice: 5,
  commission: 1,
  exchange: "SMART",
  execId: "e1",
  localSymbol: "",
  orderRef: "",
  permId: null,
  price: 5,
  realized: 0,
  secType: "OPT",
  shares: 1,
  side: "SLD",
  symbol: "SPY",
  time: "20261015 10:00:00 US/Eastern",
  ...overrides,
});

describe("parseIbkrClock", () => {
  it("parses Eastern, UTC, non-Eastern IANA, and fallback zones accurately into America/New_York session time", () => {
    const eastern = parseIbkrClock("20261015 09:45:30 US/Eastern");
    expect(eastern).not.toBeNull();
    expect(eastern?.dateIso).toBe("2026-10-15");
    expect(eastern?.minutesFromMidnight).toBe(9 * 60 + 45);

    // 14:00:00 UTC in October (EDT = UTC-4) is 10:00:00 America/New_York
    const utc = parseIbkrClock("20261015 14:00:00 UTC");
    expect(utc?.dateIso).toBe("2026-10-15");
    expect(utc?.minutesFromMidnight).toBe(10 * 60);

    // 09:00:00 America/Chicago (CDT = UTC-5) is 10:00:00 America/New_York (EDT = UTC-4)
    const chicago = parseIbkrClock("20261015 09:00:00 America/Chicago");
    expect(chicago?.minutesFromMidnight).toBe(10 * 60);
    expect(chicago?.epochMs).toBe(utc?.epochMs);

    // Unknown zone falls back to America/New_York without throwing
    const fallback = parseIbkrClock("20261015 10:00:00 MARS/OLYMPUS");
    expect(fallback?.minutesFromMidnight).toBe(10 * 60);

    // No timezone suffix defaults to America/New_York
    const bare = parseIbkrClock("20261015 10:00:00");
    expect(bare?.minutesFromMidnight).toBe(10 * 60);

    expect(parseIbkrClock("not-a-timestamp")).toBeNull();
  });
});

describe("buildTradeJournalAutopsy", () => {
  it("returns empty neutral autopsy when there are no closed trades", () => {
    const res = buildTradeJournalAutopsy([
      makeFill({ execId: "open1", realized: 0, side: "BOT" }),
      makeFill({
        commission: null,
        execId: "open2",
        price: null,
        realized: null,
        shares: null,
        side: "BOT",
      }),
    ]);
    expect(res.closedTradeCount).toBe(0);
    expect(res.profitFactor).toBeNull();
    expect(res.expectancy).toBeNull();
    expect(res.lossAsymmetryRatio).toBeNull();
    expect(res.feeDragPct).toBeNull();
    expect(res.sessionBuckets).toEqual([]);
    expect(res.tiltFlags).toEqual([]);
    expect(res.washSaleFlags).toEqual([]);
    expect(res.postMortems).toEqual([]);
    expect(res.topLeaks).toEqual([]);
  });

  it("groups multi-fill permId closes, covers all session buckets, and ranks top leaks", () => {
    const fills: PortfolioMonitorExecution[] = [
      // Premarket winner (two partial fills same permId)
      makeFill({
        commission: 1,
        execId: "p1",
        localSymbol: "SPY 261030C580",
        permId: 100,
        price: 4,
        realized: 60,
        shares: 1,
        symbol: "SPY",
        time: "20261015 08:30:00 US/Eastern",
      }),
      makeFill({
        commission: 1,
        execId: "p2",
        localSymbol: "SPY 261030C580",
        permId: 100,
        price: 4,
        realized: 40,
        shares: 1,
        symbol: "SPY",
        time: "20261015 08:31:00 US/Eastern",
      }),
      // Open clean loss
      makeFill({
        commission: 1,
        execId: "o1",
        permId: 101,
        price: 2,
        realized: -30,
        shares: 1,
        symbol: "QQQ",
        time: "20261015 09:45:00 US/Eastern",
      }),
      // Rapid re-entry tilt within 10 min (also Open)
      makeFill({
        commission: 1,
        execId: "o2",
        permId: 102,
        price: 2,
        realized: -250,
        shares: 1,
        symbol: "QQQ",
        time: "20261015 09:55:00 US/Eastern",
      }),
      // Midday streak-creep size escalation after 2 consecutive losses (>15 min later)
      makeFill({
        commission: 2,
        execId: "m1",
        permId: 103,
        price: 5,
        realized: -120,
        shares: 2,
        symbol: "IWM",
        time: "20261015 11:30:00 US/Eastern",
      }),
      // Power hour winner
      makeFill({
        commission: 20,
        execId: "ph1",
        permId: 104,
        price: 2,
        realized: 50,
        shares: 1,
        symbol: "AAPL",
        time: "20261015 15:00:00 US/Eastern",
      }),
      // After-hours loss with high commission drag
      makeFill({
        commission: 10,
        execId: "ah1",
        permId: 105,
        price: 2,
        realized: -20,
        shares: 1,
        symbol: "MSFT",
        time: "20261015 16:30:00 US/Eastern",
      }),
      // Unparsed timestamp loss after a loss with size escalation
      makeFill({
        commission: 1,
        execId: "u1",
        permId: 106,
        price: 10,
        realized: -50,
        secType: "STK",
        shares: 500,
        symbol: "NVDA",
        time: "unparsed",
      }),
    ];

    const autopsy = buildTradeJournalAutopsy(fills);
    expect(autopsy.closedTradeCount).toBe(7);
    expect(autopsy.profitFactor).toBeCloseTo(150 / 470, 4);
    expect(autopsy.expectancy).toBeCloseTo((150 - 470) / 7, 4);
    expect(autopsy.lossAsymmetryRatio).toBeCloseTo(250 / 75, 4);
    expect(autopsy.feeDragPct).toBeCloseTo(37 / 150, 4);

    // Every session bucket represented in canonical order
    expect(autopsy.sessionBuckets.map((b) => b.id)).toEqual([
      "premarket",
      "open",
      "midday",
      "power-hour",
      "after-hours",
      "unparsed",
    ]);

    // Tilt flags: rapid-reentry (o2), streak-creep (m1), size-escalation (u1 after ah1)
    expect(autopsy.tiltFlags.map((f) => f.kind)).toEqual([
      "rapid-reentry",
      "streak-creep",
      "size-escalation",
    ]);
    expect(autopsy.tiltPnlImpact).toBe(-420);

    // Top leaks capped at 3 and sorted descending by impact
    expect(autopsy.topLeaks).toHaveLength(3);
    expect(autopsy.topLeaks[0]?.impactDollars).toBeGreaterThanOrEqual(
      autopsy.topLeaks[1]?.impactDollars ?? 0
    );
    expect(autopsy.topLeaks[1]?.impactDollars).toBeGreaterThanOrEqual(
      autopsy.topLeaks[2]?.impactDollars ?? 0
    );
  });

  it("enforces exact tilt cooldown boundary (15m flagged vs 16m clean) and single-loss size escalation", () => {
    const baseLoss = makeFill({
      execId: "loss1",
      permId: 1,
      price: 2,
      realized: -100,
      shares: 1,
      time: "20261015 10:00:00 US/Eastern",
    });

    // Exactly 15 minutes later -> rapid-reentry
    const atBoundary = buildTradeJournalAutopsy([
      baseLoss,
      makeFill({
        execId: "t15",
        permId: 2,
        price: 2,
        realized: -50,
        shares: 1,
        time: "20261015 10:15:00 US/Eastern",
      }),
    ]);
    expect(atBoundary.tiltFlags).toHaveLength(1);
    expect(atBoundary.tiltFlags[0]?.kind).toBe("rapid-reentry");
    expect(atBoundary.tiltFlags[0]?.minutesSincePriorLoss).toBe(
      DEFAULT_TILT_COOLDOWN_MINUTES
    );

    // 16 minutes later with same size -> clean (no tilt)
    const pastBoundary = buildTradeJournalAutopsy([
      baseLoss,
      makeFill({
        execId: "t16",
        permId: 3,
        price: 2,
        realized: -50,
        shares: 1,
        time: "20261015 10:16:00 US/Eastern",
      }),
    ]);
    expect(pastBoundary.tiltFlags).toHaveLength(0);

    // 30 minutes later with 2x notional after 1 loss -> size-escalation
    const escalated = buildTradeJournalAutopsy([
      baseLoss,
      makeFill({
        execId: "esc",
        permId: 4,
        price: 4,
        realized: 50,
        shares: 1,
        time: "20261015 10:30:00 US/Eastern",
      }),
    ]);
    expect(escalated.tiltFlags).toHaveLength(1);
    expect(escalated.tiltFlags[0]?.kind).toBe("size-escalation");
  });

  it("enforces exact US 30-day wash-sale boundary (day 30 flagged vs day 31 clear)", () => {
    const lossFill = makeFill({
      execId: "sell-loss",
      permId: 10,
      price: 3,
      realized: -200,
      shares: 1,
      side: "SLD",
      symbol: "AAPL",
      time: "20261001 11:00:00 US/Eastern",
    });

    // Same-permId buy and earlier buy before loss should NOT trigger wash sale; buy on day 30 MUST trigger.
    const day30 = buildTradeJournalAutopsy([
      makeFill({
        execId: "orig-buy",
        permId: 9,
        realized: 0,
        side: "BOT",
        symbol: "AAPL",
        time: "20261001 10:00:00 US/Eastern",
      }),
      lossFill,
      makeFill({
        execId: "other-sym-buy",
        permId: 11,
        realized: 0,
        side: "BOT",
        symbol: "MSFT",
        time: "20261010 10:00:00 US/Eastern",
      }),
      makeFill({
        execId: "rebuy-30",
        permId: 12,
        realized: 0,
        side: "BUY",
        symbol: "AAPL",
        time: "20261031 10:00:00 US/Eastern",
      }),
    ]);
    expect(day30.washSaleFlags).toHaveLength(1);
    expect(day30.washSaleFlags[0]).toEqual({
      clearDate: "2026-11-01",
      daysApart: US_WASH_SALE_WINDOW_DAYS,
      lossAmount: 200,
      lossDate: "2026-10-01",
      repurchaseDate: "2026-10-31",
      symbol: "AAPL",
      tradeKey: "perm:10",
    });
    expect(day30.washSaleAtRiskLoss).toBe(200);
    expect(day30.topLeaks.some((l) => l.id === "wash-sale")).toBe(true);

    // Repurchase on day 31 -> clear
    const day31 = buildTradeJournalAutopsy([
      lossFill,
      makeFill({
        execId: "rebuy-31",
        permId: 13,
        realized: 0,
        side: "BOT",
        symbol: "AAPL",
        time: "20261101 10:00:00 US/Eastern",
      }),
    ]);
    expect(day31.washSaleFlags).toHaveLength(0);
    expect(day31.washSaleAtRiskLoss).toBe(0);
  });

  it("classifies plan-breach, oversized, fee-drag, tilt-reentry, and clean-process-loss post-mortems", () => {
    const plan: JournalAttachedTradePlan = {
      attachedExitPlan: {
        entryThesis: "SPY debit call",
        profitTargetPrice: 8,
        stopLossPrice: 4,
      },
      contractLabel: "SPY 261030C580",
      entryPrice: 5,
      id: "plan-1",
      permId: 201,
      quantity: 1,
      status: "closed",
      symbol: "SPY",
    };

    const fills: PortfolioMonitorExecution[] = [
      // Trade 1: small clean win (notional 200)
      makeFill({
        commission: 1,
        execId: "w1",
        permId: 200,
        price: 2,
        realized: 80,
        shares: 1,
        symbol: "AMD",
        time: "20261015 09:35:00 US/Eastern",
      }),
      // Trade 2: plan breach (realized -150 exceeds planned stop risk 1 * 1 = 1)
      makeFill({
        commission: 1,
        execId: "pb1",
        localSymbol: "SPY 261030C580",
        permId: 201,
        price: 2,
        realized: -150,
        shares: 1,
        symbol: "SPY",
        time: "20261015 10:00:00 US/Eastern",
      }),
      // Trade 3: clean win to reset tilt streak (notional 200)
      makeFill({
        commission: 1,
        execId: "w2",
        permId: 202,
        price: 2,
        realized: 90,
        shares: 1,
        symbol: "AMD",
        time: "20261015 11:00:00 US/Eastern",
      }),
      // Trade 4: oversized loss (notional 1000 vs median 200 -> 5x)
      makeFill({
        commission: 1,
        execId: "ov1",
        permId: 203,
        price: 10,
        realized: -80,
        shares: 1,
        symbol: "NVDA",
        time: "20261015 12:00:00 US/Eastern",
      }),
      // Trade 5: clean win to reset tilt (notional 200)
      makeFill({
        commission: 1,
        execId: "w3",
        permId: 204,
        price: 2,
        realized: 50,
        shares: 1,
        symbol: "META",
        time: "20261015 13:00:00 US/Eastern",
      }),
      // Trade 6: fee-drag loss (commission 10 vs loss 20 -> 50%)
      makeFill({
        commission: 10,
        execId: "fd1",
        permId: 205,
        price: 2,
        realized: -20,
        shares: 1,
        symbol: "TSLA",
        time: "20261015 14:00:00 US/Eastern",
      }),
      // Trade 7: clean win to reset tilt
      makeFill({
        commission: 1,
        execId: "w4",
        permId: 206,
        price: 2,
        realized: 50,
        shares: 1,
        symbol: "META",
        time: "20261015 14:30:00 US/Eastern",
      }),
      // Trade 8: clean process loss (normal size, low fees, no tilt, no plan breach)
      makeFill({
        commission: 1,
        execId: "cl1",
        permId: 207,
        price: 2,
        realized: -40,
        shares: 1,
        symbol: "GOOG",
        time: "20261015 15:10:00 US/Eastern",
      }),
      // Trade 9: rapid re-entry tilt loss (5 min after Trade 8)
      makeFill({
        commission: 1,
        execId: "tr1",
        permId: 208,
        price: 2,
        realized: -35,
        shares: 1,
        symbol: "GOOG",
        time: "20261015 15:15:00 US/Eastern",
      }),
    ];

    const autopsy = buildTradeJournalAutopsy(fills, [plan]);
    expect(autopsy.postMortems.map((p) => p.category)).toEqual([
      "plan-breach",
      "oversized",
      "fee-drag",
      "clean-process-loss",
      "tilt-reentry",
    ]);
    expect(autopsy.processLossCount).toBe(4);
    expect(autopsy.cleanLossCount).toBe(1);
  });

  it("handles even-length median and zero-notional closed trades without NaN", () => {
    const fills: PortfolioMonitorExecution[] = [
      makeFill({
        execId: "a",
        permId: 301,
        price: 0,
        realized: -10,
        shares: 0,
      }),
      makeFill({ execId: "b", permId: 302, price: 2, realized: 20, shares: 1 }),
      makeFill({ execId: "c", permId: 303, price: 4, realized: 30, shares: 1 }),
      makeFill({
        execId: "d",
        permId: 304,
        price: 6,
        realized: -15,
        shares: 1,
        time: "20261015 12:00:00 US/Eastern",
      }),
      makeFill({
        execId: "e",
        permId: 305,
        price: 8,
        realized: -15,
        shares: 1,
        time: "20261015 13:00:00 US/Eastern",
      }),
    ];
    const res = buildTradeJournalAutopsy(fills);
    expect(res.closedTradeCount).toBe(5);
    expect(res.postMortems.length).toBe(3);
  });

  it("filters out wash-sale buy events with unparsed timestamps, same-permId later buys, nullable fill pricing, and non-breaching plans", () => {
    const nonBreachPlan: JournalAttachedTradePlan = {
      attachedExitPlan: {
        entryThesis: "Within stop",
        profitTargetPrice: 8,
        stopLossPrice: 2,
      },
      contractLabel: "QQQ 261030C500",
      entryPrice: 5,
      id: "plan-ok",
      permId: 405,
      quantity: 100,
      status: "closed",
      symbol: "QQQ",
    };

    const res = buildTradeJournalAutopsy(
      [
        makeFill({
          execId: "unparsed-buy",
          permId: 400,
          realized: 0,
          side: "BOT",
          time: "bad",
        }),
        makeFill({ execId: "net1", permId: 401, realized: 50 }),
        makeFill({ execId: "net2", permId: 401, realized: -50 }),
        makeFill({
          commission: null,
          execId: "null-notional-loss",
          permId: 405,
          price: null,
          realized: -25,
          shares: null,
          side: "SLD",
          symbol: "QQQ",
          time: "20261001 10:00:00 US/Eastern",
        }),
        // Same permId buy after the loss should be excluded from wash-sale matching
        makeFill({
          execId: "same-perm-buy",
          permId: 405,
          realized: 0,
          side: "BOT",
          symbol: "QQQ",
          time: "20261002 10:00:00 US/Eastern",
        }),
      ],
      [nonBreachPlan]
    );
    expect(res.closedTradeCount).toBe(1);
    expect(res.washSaleFlags).toEqual([]);
    expect(res.postMortems[0]?.category).toBe("clean-process-loss");

    // Plan matched via orderRef (no permId): 1 contract * |$5 - $4| * 100 = $100 planned stop risk.
    // -$80 is inside the $100 stop (clean), while -$150 breaches the $100 stop (plan-breach).
    const orderRefPlan: JournalAttachedTradePlan = {
      attachedExitPlan: {
        entryThesis: "OrderRef credit/debit stop breach",
        profitTargetPrice: 1,
        stopLossPrice: 4,
      },
      contractLabel: "IWM 261030C220",
      entryPrice: -2,
      id: "plan-ref",
      orderRef: "ref-99",
      permId: null,
      quantity: 1,
      status: "closed",
      symbol: "IWM",
    };
    // Credit spread: |-2| = 2, stop = 4 -> $2/sh * 1 * 100 = $200 planned stop risk.
    const withinCreditStop = buildTradeJournalAutopsy(
      [
        makeFill({
          execId: "ref-within",
          localSymbol: "IWM 261030C220",
          orderRef: "ref-99",
          permId: null,
          realized: -150,
          symbol: "IWM",
          time: "20261001 10:00:00 US/Eastern",
        }),
      ],
      [orderRefPlan]
    );
    expect(withinCreditStop.postMortems[0]?.category).toBe(
      "clean-process-loss"
    );

    const breachCreditStop = buildTradeJournalAutopsy(
      [
        makeFill({
          execId: "ref-breach",
          localSymbol: "IWM 261030C220",
          orderRef: "ref-99",
          permId: null,
          realized: -250,
          symbol: "IWM",
          time: "20261001 10:00:00 US/Eastern",
        }),
      ],
      [orderRefPlan]
    );
    expect(breachCreditStop.postMortems[0]?.category).toBe("plan-breach");
  });
});
