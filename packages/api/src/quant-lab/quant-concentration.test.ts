import { describe, expect, it } from "vitest";

import { TradeConcentrationAuditSchema } from "../contracts/stress-audit.ts";
import {
  auditTradeConcentration,
  type ConcentrationTradeInput,
} from "./quant-concentration.ts";

describe("auditTradeConcentration", () => {
  it("returns null for an empty trade list", () => {
    expect(auditTradeConcentration([])).toBeNull();
  });

  it("reproduces the Kwaant Guide 04 concentrated example ($18,400 net, top 5 = $21,000 over 200 trades)", () => {
    // 5 big winners of $4,200 each ($21,000) + 95 small winners of $100 ($9,500)
    // + 100 losers of -$121 (-$12,100) => net = $21,000 + $9,500 - $12,100 = $18,400.
    const trades: ConcentrationTradeInput[] = [
      ...Array.from({ length: 5 }, (_, i) => ({
        entryT: `2025-01-0${i + 1}T00:00:00.000Z`,
        exitT: `2025-01-0${i + 2}T00:00:00.000Z`,
        pnl: 4200,
        side: "long" as const,
      })),
      ...Array.from({ length: 95 }, () => ({
        pnl: 100,
        side: "long" as const,
      })),
      ...Array.from({ length: 100 }, () => ({
        pnl: -121,
        side: "long" as const,
      })),
    ];

    const audit = auditTradeConcentration(trades);
    expect(audit).not.toBeNull();
    const parsed = TradeConcentrationAuditSchema.parse(audit);
    expect(parsed.advisoryOnly).toBe(true);
    expect(parsed.totalTrades).toBe(200);
    expect(parsed.totalNetPnl).toBeCloseTo(18_400, 9);
    expect(parsed.top5.count).toBe(5);
    expect(parsed.top5.pnl).toBeCloseTo(21_000, 9);
    expect(parsed.top5.netPnlExcludingTop).toBeCloseTo(-2600, 9);
    expect(parsed.top5.shareOfNetProfit).toBeCloseTo(21_000 / 18_400, 9);
    expect(parsed.top5Pct.limit).toBe(10); // 5% of 200 trades = 10
    expect(parsed.top5Pct.count).toBe(10);
    expect(parsed.top5Pct.pnl).toBeCloseTo(21_500, 9);
    expect(parsed.status).toBe("fail");
    expect(parsed.hardFail).toBe(true);
    expect(parsed.passesStrictThreshold).toBe(false);
    expect(parsed.flags).toContain("top5_concentration_fail");
    expect(parsed.directional.mode).toBe("long_only");
    expect(parsed.directional.dominantSide).toBe("long");
    expect(parsed.directional.asymmetric).toBe(false);
    expect(parsed.topTrades[0]).toMatchObject({
      entryT: "2025-01-01T00:00:00.000Z",
      exitT: "2025-01-02T00:00:00.000Z",
      pnl: 4200,
      rank: 1,
      tradeIndex: 0,
    });
    expect(parsed.summary).toContain("Concentration fail");
  });

  it("detects directional asymmetry (Guide 04: longs +$31,200, shorts -$12,800)", () => {
    const trades: ConcentrationTradeInput[] = [
      // 39 long winners of +$800 = +$31,200 (top 5 = $4,000 -> 4000 / 18400 = 21.7% < 50%)
      ...Array.from({ length: 39 }, () => ({
        pnl: 800,
        side: "long" as const,
      })),
      // 16 short losers of -$800 = -$12,800
      ...Array.from({ length: 16 }, () => ({
        pnl: -800,
        side: "short" as const,
      })),
    ];

    const audit = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(trades)
    );
    expect(audit.totalNetPnl).toBeCloseTo(18_400, 9);
    expect(audit.status).toBe("pass");
    expect(audit.hardFail).toBe(false);
    expect(audit.passesStrictThreshold).toBe(true);
    expect(audit.directional.mode).toBe("both");
    expect(audit.directional.asymmetric).toBe(true);
    expect(audit.directional.dominantSide).toBe("long");
    expect(audit.directional.long.netPnl).toBeCloseTo(31_200, 9);
    expect(audit.directional.short.netPnl).toBeCloseTo(-12_800, 9);
    expect(audit.flags).toEqual(["directional_asymmetry"]);
    expect(audit.summary).toContain("Directional asymmetry: Long trades carry");
  });

  it("detects short-carried directional asymmetry and short-only strategies", () => {
    const shortCarried: ConcentrationTradeInput[] = [
      ...Array.from({ length: 20 }, () => ({
        pnl: 500,
        side: "short" as const,
      })),
      ...Array.from({ length: 5 }, () => ({
        pnl: -200,
        side: "long" as const,
      })),
    ];
    const asym = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(shortCarried)
    );
    expect(asym.directional.asymmetric).toBe(true);
    expect(asym.directional.dominantSide).toBe("short");
    expect(asym.summary).toContain("Short trades carry");

    const shortOnly: ConcentrationTradeInput[] = Array.from(
      { length: 20 },
      (_, i) => ({
        entryT: Date.UTC(2025, 0, i + 1),
        exitT: i === 0 ? Number.NaN : 1e16,
        pnl: 100,
        side: "short" as const,
      })
    );
    const only = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(shortOnly)
    );
    expect(only.directional.mode).toBe("short_only");
    expect(only.directional.dominantSide).toBe("short");
    expect(only.directional.long.winRate).toBeNull();
    expect(only.directional.long.expectancy).toBeNull();
    expect(only.topTrades[0]?.entryT).toBe("2025-01-01T00:00:00.000Z");
    expect(only.topTrades[0]?.exitT).toBeNull();
    expect(only.topTrades[1]?.exitT).toBeNull();
  });

  it("flags caution when top-5 share is in [50%, 100%) and reports balanced directional legs", () => {
    // 5 winners of 120 (= 600) + 5 winners of 80 (= 400) => net = 1000, top5 share = 0.60
    const trades: ConcentrationTradeInput[] = [
      ...Array.from({ length: 5 }, () => ({ pnl: 120, side: "long" as const })),
      ...Array.from({ length: 5 }, () => ({ pnl: 80, side: "short" as const })),
    ];
    const audit = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(trades)
    );
    expect(audit.status).toBe("caution");
    expect(audit.hardFail).toBe(false);
    expect(audit.passesStrictThreshold).toBe(false);
    expect(audit.top5.shareOfNetProfit).toBeCloseTo(0.6, 9);
    expect(audit.directional.mode).toBe("both");
    expect(audit.directional.asymmetric).toBe(false);
    expect(audit.directional.dominantSide).toBe("balanced");
    expect(audit.flags).toEqual(["top5_concentration_caution"]);
    expect(audit.summary).toContain("Concentration caution");
  });

  it("handles unprofitable and all-loss / breakeven trade lists cleanly", () => {
    const losingWithWinner: ConcentrationTradeInput[] = [
      { pnl: 50, side: "long" },
      { pnl: -200, side: "long" },
      { pnl: 0, side: "short" },
    ];
    const audit1 = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(losingWithWinner)
    );
    expect(audit1.status).toBe("unprofitable");
    expect(audit1.hardFail).toBe(true);
    expect(audit1.top5.shareOfNetProfit).toBeNull();
    expect(audit1.top5.shareOfGrossProfit).toBeCloseTo(1, 9);
    expect(audit1.largestTradePnl).toBe(50);
    expect(audit1.largestTradeShareOfNetProfit).toBeNull();
    expect(audit1.directional.dominantSide).toBe("none");
    expect(audit1.directional.short.breakeven).toBe(1);
    expect(audit1.flags).toEqual(["unprofitable"]);
    expect(audit1.summary).toContain("net unprofitable");

    const allLosses: ConcentrationTradeInput[] = [
      { pnl: -100, side: "long" },
      { pnl: -50, side: "short" },
    ];
    const audit2 = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(allLosses)
    );
    expect(audit2.winningTrades).toBe(0);
    expect(audit2.largestTradePnl).toBeNull();
    expect(audit2.top5.count).toBe(0);
    expect(audit2.top5.shareOfGrossProfit).toBeNull();
    expect(audit2.topTrades).toEqual([]);
  });

  it("recognizes short-dominant non-asymmetric and long-dominant non-asymmetric balanced splits", () => {
    // Long +800 (80%), Short +200 (20%): both positive, not asymmetric, long dominant (>= 75%).
    const longDom: ConcentrationTradeInput[] = [
      ...Array.from({ length: 16 }, () => ({ pnl: 50, side: "long" as const })),
      ...Array.from({ length: 4 }, () => ({ pnl: 50, side: "short" as const })),
    ];
    const r1 = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(longDom)
    );
    expect(r1.directional.asymmetric).toBe(false);
    expect(r1.directional.dominantSide).toBe("long");

    // Short +800 (80%), Long +200 (20%): both positive, not asymmetric, short dominant (>= 75%).
    const shortDom: ConcentrationTradeInput[] = [
      ...Array.from({ length: 4 }, () => ({ pnl: 50, side: "long" as const })),
      ...Array.from({ length: 16 }, () => ({
        pnl: 50,
        side: "short" as const,
      })),
    ];
    const r2 = TradeConcentrationAuditSchema.parse(
      auditTradeConcentration(shortDom)
    );
    expect(r2.directional.asymmetric).toBe(false);
    expect(r2.directional.dominantSide).toBe("short");
  });
});
