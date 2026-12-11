import type { ExposureSection, GexContext } from "@darkfactory/api";
import { describe, expect, it } from "vitest";

import {
  buildGexRegimeBanner,
  buildGexStrikeProfileView,
  GEX_PROFILE_MODE_LABELS,
  GEX_PROFILE_MODES,
} from "./gex-strike-profile-model.ts";

const makeContext = (
  over: Partial<GexContext> = {},
  levelsOver: Partial<GexContext["levels"]> = {}
): GexContext => ({
  dealerSignAssumption: "dealers long calls, short puts",
  expiry: {
    monthlyOpexDays: 10,
    nextExpiry: "2026-12-11",
    nextExpiryDte: 4,
    nextMonthlyOpex: "2026-12-18",
  },
  factors: [],
  flow: {
    bearishPremium: 0,
    bias: "balanced",
    bullishPremium: 0,
    newestTradeAt: null,
    weekShare: null,
    zeroDteShare: null,
  },
  greeks: { netCharm: null, netDex: null, netLambda: null, netVanna: null },
  iv: { backIv: null, frontIv: null, regime: "no_term_data" },
  levels: {
    callWall: 110,
    callWallMoves: 1,
    dailyMove: 5,
    flip: 95,
    flipMoves: -1,
    kingNode: 100,
    putWall: 90,
    putWallMoves: -2,
    ...levelsOver,
  },
  profile: [],
  regime: "positive",
  session: "midday",
  ...over,
});

const makeExposure = (
  over: Partial<ExposureSection> = {}
): ExposureSection => ({
  gexExpiry: "2026-12-11",
  maxPain: 100,
  message: null,
  status: "ok",
  strikes: [
    {
      callGex: 200_000,
      callOpenInterest: 500,
      gex: -1_800_000,
      putGex: -2_000_000,
      putOpenInterest: 4000,
      shareOfGrossGammaPct: 35.5,
      strike: 90,
    },
    {
      callGex: 1_500_000,
      callOpenInterest: 2500,
      gex: 500_000,
      putGex: -1_000_000,
      putOpenInterest: 1800,
      shareOfGrossGammaPct: 40.3,
      strike: 100,
    },
    {
      callGex: 1_500_000,
      callOpenInterest: 3000,
      gex: 1_500_000,
      putGex: 0,
      putOpenInterest: 0,
      shareOfGrossGammaPct: 24.2,
      strike: 110,
    },
  ],
  totalCallGex: 3_200_000,
  totalGex: 200_000,
  totalPutGex: -3_000_000,
  ...over,
});

describe("buildGexRegimeBanner", () => {
  it("formats hedged headlines, flip placement (above/below/near), and expected move band", () => {
    const pos = buildGexRegimeBanner(makeContext({ regime: "positive" }), 100);
    expect(pos.tone).toBe("positive");
    expect(pos.headline).toContain("not a range promise");
    expect(pos.flipNote).toBe("Spot is above Gamma flip ($95.00)");
    expect(pos.expectedMoveHigh).toBe(105);
    expect(pos.expectedMoveLow).toBe(95);
    expect(pos.expectedMoveNote).toBe(
      "±1σ daily expected move: $95.00 – $105.00"
    );

    const neg = buildGexRegimeBanner(
      makeContext({ regime: "negative" }, { dailyMove: null, flip: 105 }),
      100
    );
    expect(neg.tone).toBe("negative");
    expect(neg.headline).toContain("not a trend promise");
    expect(neg.flipNote).toBe("Spot is below Gamma flip ($105.00)");
    expect(neg.expectedMoveNote).toBeNull();

    // Near threshold uses 0.25 * dailyMove (1.25) when dailyMove > 0, or 0.25% of spot when null.
    const nearWithMove = buildGexRegimeBanner(
      makeContext({ regime: "zero" }, { dailyMove: 4, flip: 100.5 }),
      100
    );
    expect(nearWithMove.headline).toBe("Net GEX is exactly $0");
    expect(nearWithMove.flipNote).toBe("Spot is near Gamma flip ($100.50)");

    const nearWithoutMove = buildGexRegimeBanner(
      makeContext({ regime: "no_data" }, { dailyMove: null, flip: 100.1 }),
      100
    );
    expect(nearWithoutMove.tone).toBe("neutral");
    expect(nearWithoutMove.headline).toBe(
      "No GEX estimate (missing spot or option-chain IV)"
    );
    expect(nearWithoutMove.flipNote).toBe("Spot is near Gamma flip ($100.10)");

    // Missing spot or flip omits notes.
    const noSpot = buildGexRegimeBanner(
      makeContext({ regime: "no_data" }, { flip: null }),
      null
    );
    expect(noSpot.flipNote).toBeNull();
    expect(noSpot.expectedMoveHigh).toBeNull();
    expect(noSpot.expectedMoveLow).toBeNull();
  });
});

describe("buildGexStrikeProfileView", () => {
  it("orders strikes descending, attaches level badges, and scales across all 4 modes", () => {
    expect(GEX_PROFILE_MODES).toEqual(["net", "split", "call", "put"]);
    expect(GEX_PROFILE_MODE_LABELS.split).toBe("Call vs Put");

    const section = makeExposure();
    const ctx = makeContext({}, { dailyMove: 10, flip: 95 });

    const split = buildGexStrikeProfileView(section, ctx, 100, "split");
    expect(split.rows.map((r) => r.strike)).toEqual([110, 100, 90]);
    expect(split.hasPricedRows).toBe(true);
    expect(split.totalCallGexLabel).toBe("+$3.2M");
    expect(split.totalPutGexLabel).toBe("−$3.0M");
    expect(split.totalGexLabel).toBe("+$200K");
    // 110 has Call wall + +1σ EM (100 + 10 = 110).
    expect(split.rows[0]?.badges.map((b) => b.kind)).toContain("call-wall");
    expect(split.rows[0]?.badges.map((b) => b.kind)).toContain("em-high");
    // 100 has Spot + King.
    expect(split.rows[1]?.badges.map((b) => b.kind)).toContain("spot");
    expect(split.rows[1]?.badges.map((b) => b.kind)).toContain("king");
    // 90 has Put wall + −1σ EM.
    expect(split.rows[2]?.badges.map((b) => b.kind)).toContain("put-wall");
    expect(split.rows[2]?.badges.map((b) => b.kind)).toContain("em-low");
    // Put bar on 90 reaches 100% since |-2M| is maxAbs in split mode.
    expect(split.rows[2]?.putBarPct).toBe(100);

    const net = buildGexStrikeProfileView(section, ctx, 100, "net");
    expect(net.rows[2]?.netBarPct).toBe(100);

    const call = buildGexStrikeProfileView(section, ctx, 100, "call");
    expect(call.rows[0]?.callBarPct).toBe(100);

    const put = buildGexStrikeProfileView(section, ctx, 100, "put");
    expect(put.rows[2]?.putBarPct).toBe(100);
  });

  it("handles unpriced rows, null totals, and empty strikes cleanly", () => {
    const empty = buildGexStrikeProfileView(
      makeExposure({
        strikes: [],
        totalCallGex: null,
        totalGex: null,
        totalPutGex: null,
      }),
      makeContext({ regime: "no_data" }, { dailyMove: null, flip: null }),
      null,
      "net"
    );
    expect(empty.hasPricedRows).toBe(false);
    expect(empty.totalCallGexLabel).toBe("not computed");
    expect(empty.totalPutGexLabel).toBe("not computed");
    expect(empty.totalGexLabel).toBe("not computed");
    expect(empty.rows).toEqual([]);

    const unpriced = buildGexStrikeProfileView(
      makeExposure({
        strikes: [
          {
            callGex: null,
            callOpenInterest: 100,
            gex: null,
            putGex: null,
            putOpenInterest: 100,
            shareOfGrossGammaPct: null,
            strike: 100,
          },
        ],
        totalCallGex: null,
        totalGex: null,
        totalPutGex: null,
      }),
      makeContext({ regime: "no_data" }, { dailyMove: null, flip: null }),
      100,
      "split"
    );
    expect(unpriced.hasPricedRows).toBe(false);
    expect(unpriced.rows[0]?.shareLabel).toBe("not computed");
    expect(unpriced.rows[0]?.netBarPct).toBe(0);
    expect(unpriced.rows[0]?.callBarPct).toBe(0);
    expect(unpriced.rows[0]?.putBarPct).toBe(0);
    // Test net/call/put modes with null rows too so maxAbs fallback (= 1) is covered in every branch.
    expect(
      buildGexStrikeProfileView(
        makeExposure({
          strikes: unpriced.rows.map((r) => ({
            callGex: r.callGex,
            callOpenInterest: r.callOpenInterest,
            gex: r.gex,
            putGex: r.putGex,
            putOpenInterest: r.putOpenInterest,
            shareOfGrossGammaPct: r.shareOfGrossGammaPct,
            strike: r.strike,
          })),
        }),
        makeContext({ regime: "no_data" }, { dailyMove: null, flip: null }),
        100,
        "call"
      ).rows[0]?.callBarPct
    ).toBe(0);
    expect(
      buildGexStrikeProfileView(
        makeExposure({
          strikes: unpriced.rows.map((r) => ({
            callGex: r.callGex,
            callOpenInterest: r.callOpenInterest,
            gex: r.gex,
            putGex: r.putGex,
            putOpenInterest: r.putOpenInterest,
            shareOfGrossGammaPct: r.shareOfGrossGammaPct,
            strike: r.strike,
          })),
        }),
        makeContext({ regime: "no_data" }, { dailyMove: null, flip: null }),
        100,
        "put"
      ).rows[0]?.putBarPct
    ).toBe(0);
  });
});
