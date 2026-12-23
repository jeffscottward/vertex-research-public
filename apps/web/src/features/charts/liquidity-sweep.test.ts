import { describe, expect, it } from "vitest";
import { detectLiquiditySweeps } from "./liquidity-sweep.ts";
import type { DisplayCandle } from "./types.ts";

const bar = (
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume?: number
): DisplayCandle => ({
  close,
  high,
  id: `liq-${index}`,
  low,
  open,
  timestamp: 1_700_000_000_000 + index * 300_000,
  ...(volume === undefined ? {} : { volume }),
});

describe("liquidity-sweep", () => {
  it("returns empty output on short or invalid series", () => {
    const res = detectLiquiditySweeps([bar(0, 10, 11, 9, 10)]);
    expect(res.tradingAuthority).toBe(false);
    expect(res.pools).toEqual([]);
    expect(res.sweeps).toEqual([]);
  });

  it("clusters EQH buy-side pool and detects high-quality bearish liquidity sweep", () => {
    const candles = [
      bar(0, 95, 97, 94, 96, 100),
      bar(1, 96, 99, 95, 98, 100),
      bar(2, 98, 105.0, 97, 103, 100), // Swing high 1 at 105.0
      bar(3, 103, 103.5, 99, 100, 100),
      bar(4, 100, 101, 96, 98, 100),
      bar(5, 98, 102, 97, 101, 100),
      bar(6, 101, 105.1, 100, 104, 100), // Swing high 2 at 105.1 -> EQH cluster
      bar(7, 104, 104.5, 100, 101, 100),
      bar(8, 101, 102, 99, 100, 100),
      bar(9, 100, 107.2, 99.5, 102, 250), // Wicks above 105.1 and closes back at 102 -> Bearish sweep!
      bar(10, 102, 102.5, 97, 98, 120),
    ];
    const res = detectLiquiditySweeps(candles);
    const eqh = res.pools.find((p) => p.side === "buy_side" && p.equalLevel);
    expect(eqh?.touches).toBe(2);
    expect(eqh?.sweptIndex).toBe(9);
    const bearSweep = res.sweeps.find((s) => s.direction === "bearish");
    expect(bearSweep?.barIndex).toBe(9);
    expect(bearSweep?.equalLevel).toBe(true);
    expect(bearSweep?.quality).toBe("high");
  });

  it("clusters EQL sell-side pool and detects bullish liquidity sweep", () => {
    const candles = [
      bar(0, 108, 109, 105, 106, 100),
      bar(1, 106, 107, 102, 103, 100),
      bar(2, 103, 104, 95.0, 97, 100), // Swing low 1 at 95.0
      bar(3, 97, 101, 96, 100, 100),
      bar(4, 100, 103, 99, 102, 100),
      bar(5, 102, 102.5, 97, 98, 100),
      bar(6, 98, 99, 94.9, 96, 100), // Swing low 2 at 94.9 -> EQL cluster
      bar(7, 96, 100, 95.5, 99, 100),
      bar(8, 99, 101, 97, 100, 100),
      bar(9, 100, 101, 92.8, 98, 250), // Wicks below 94.9 and reclaims 98 -> Bullish sweep!
      bar(10, 98, 104, 97.5, 103, 120),
    ];
    const res = detectLiquiditySweeps(candles);
    const eql = res.pools.find((p) => p.side === "sell_side" && p.equalLevel);
    expect(eql?.touches).toBe(2);
    expect(eql?.sweptIndex).toBe(9);
    const bullSweep = res.sweeps.find((s) => s.direction === "bullish");
    expect(bullSweep?.barIndex).toBe(9);
    expect(bullSweep?.quality).toBe("high");
  });

  it("scores isolated sweeps via wick ratio, volume spike, and standard quality, and invalidates close-through pools", () => {
    // Isolated swing high swept on volume spike (small wick ratio, high volume) -> high
    const volSpike = [
      bar(0, 98, 99, 97, 98, 100),
      bar(1, 98, 100, 97.5, 99, 100),
      bar(2, 99, 103, 98.5, 101, 100), // Swing high at 103
      bar(3, 101, 101.5, 99, 100, 100),
      bar(4, 100, 101, 98, 99, 100),
      bar(5, 99, 104.2, 98, 102.5, 300), // Small upper wick (1.7/6.2 < 0.45) but 3x volume -> high
    ];
    const volRes = detectLiquiditySweeps(volSpike);
    expect(volRes.sweeps.find((s) => s.direction === "bearish")?.quality).toBe(
      "high"
    );

    // Isolated swing low swept with large rejection wick (> 45%) and no volume -> high
    const wickSweep = [
      bar(0, 104, 105, 103, 104),
      bar(1, 104, 104.5, 102, 103),
      bar(2, 103, 103.5, 99, 101), // Swing low at 99
      bar(3, 101, 102.5, 100, 102),
      bar(4, 102, 103, 100.5, 102),
      bar(5, 101.5, 102, 96, 101.8), // Lower wick = 5.5 / 6.0 > 0.45 -> high
    ];
    expect(
      detectLiquiditySweeps(wickSweep).sweeps.find(
        (s) => s.direction === "bullish"
      )?.quality
    ).toBe("high");

    // Standard quality isolated sweep (no volume spike, moderate wick) + close-through invalidation
    const stdAndCloseThrough = [
      bar(0, 100, 101, 99, 100, 100),
      bar(1, 100, 102, 99.5, 101, 100),
      bar(2, 101, 105, 100, 103, 100), // Swing high 105
      bar(3, 103, 103.5, 97, 99, 100), // Swing low 97
      bar(4, 99, 102, 98, 101, 100),
      bar(5, 101, 104, 99, 103, 100),
      bar(6, 103, 108, 102, 107, 100), // Closes ABOVE 105 -> invalidates BSL without sweep
      bar(7, 107, 107.5, 96, 98, 100), // Small lower wick (2 / 11.5 < 0.45), normal volume -> standard bullish sweep
      bar(8, 98, 99, 94, 95, 100), // Closes BELOW 97
    ];
    const stdRes = detectLiquiditySweeps(stdAndCloseThrough);
    expect(stdRes.sweeps.find((s) => s.direction === "bullish")?.quality).toBe(
      "standard"
    );
    // BSL pool at 105 was closed above at bar 6 -> broken (NOT unswept!)
    const brokenBsl = stdRes.pools.find((p) => p.price === 105);
    expect(brokenBsl?.status).toBe("broken");
    expect(brokenBsl?.brokenIndex).toBe(6);
    // Bar 6 itself forms an unswept swing high at 108 -> exactly 1 unswept BSL, 0 unswept SSL
    expect(stdRes.unsweptBuySideCount).toBe(1);
    expect(stdRes.unsweptSellSideCount).toBe(0);

    // Standard quality isolated sweep with no volume at all (avgVol === 0)
    const noVolStd = [
      bar(0, 100, 101, 99, 100),
      bar(1, 100, 102, 99.5, 101),
      bar(2, 101, 105, 100, 103), // Swing high 105
      bar(3, 103, 103.5, 99, 100),
      bar(4, 100, 102, 98, 101),
      bar(5, 100, 106, 98, 104.5), // Upper wick 1.5 / range 8 < 0.45, no volume -> standard
    ];
    expect(detectLiquiditySweeps(noVolStd).sweeps[0]?.quality).toBe("standard");

    // Close-through on sell-side pool without sweeping marks pool broken with 0 unswept SSL
    const sslBreak = [
      bar(0, 105, 106, 104, 105),
      bar(1, 105, 105.5, 103, 104),
      bar(2, 104, 104.5, 100, 102), // Swing low 100
      bar(3, 102, 104, 101, 103),
      bar(4, 103, 105, 102, 104),
      bar(5, 104, 104.5, 97, 98), // Closes below 100 -> breaks SSL
    ];
    const sslBreakRes = detectLiquiditySweeps(sslBreak);
    expect(sslBreakRes.sweeps).toEqual([]);
    expect(sslBreakRes.pools[0]?.status).toBe("broken");
    expect(sslBreakRes.pools[0]?.brokenIndex).toBe(5);
    expect(sslBreakRes.unsweptSellSideCount).toBe(0);

    // Incremental sweep detection: EQH swept at bar 9 is NOT erased by a later swing high at bar 14 near the same price
    const incremental = [
      bar(0, 95, 97, 94, 96, 100),
      bar(1, 96, 99, 95, 98, 100),
      bar(2, 98, 105.0, 97, 103, 100), // Swing high 1
      bar(3, 103, 103.5, 99, 100, 100),
      bar(4, 100, 101, 96, 98, 100),
      bar(5, 98, 102, 97, 101, 100),
      bar(6, 101, 105.1, 100, 104, 100), // Swing high 2 -> EQH
      bar(7, 104, 104.5, 100, 101, 100),
      bar(8, 101, 102, 99, 100, 100),
      bar(9, 100, 107.2, 99.5, 102, 250), // Sweeps EQH at bar 9!
      bar(10, 102, 102.5, 98, 99, 100),
      bar(11, 99, 101, 97, 100, 100),
      bar(12, 100, 105.05, 99, 103, 100), // Later swing high near 105 -> starts fresh pool
      bar(13, 103, 103.5, 99, 100, 100),
      bar(14, 100, 101, 98, 99, 100),
    ];
    const incRes = detectLiquiditySweeps(incremental);
    expect(
      incRes.sweeps.some((s) => s.barIndex === 9 && s.direction === "bearish")
    ).toBe(true);

    // Chronological ordering: newer SSL pool swept at bar 7 precedes older BSL pool swept at bar 8
    const ordered = [
      bar(0, 100, 101, 99, 100, 100),
      bar(1, 100, 102, 99.5, 101, 100),
      bar(2, 101, 106, 100, 103, 100), // Older BSL pool at 106
      bar(3, 103, 104, 100, 101, 100),
      bar(4, 101, 102, 97, 99, 100), // Newer SSL pool at 97
      bar(5, 99, 102, 98, 101, 100),
      bar(6, 101, 103, 99, 102, 100),
      bar(7, 102, 103, 95, 100, 100), // Sweeps newer SSL at bar 7
      bar(8, 100, 108, 99, 103, 100), // Sweeps older BSL at bar 8
    ];
    const orderedRes = detectLiquiditySweeps(ordered);
    expect(orderedRes.sweeps.map((s) => s.barIndex)).toEqual([7, 8]);
  });

  // Highs at 105; bar 9 pierces them by less than the equal-high tolerance.
  const beforeSweep = [
    bar(0, 95, 97, 94, 96),
    bar(1, 96, 99, 95, 98),
    bar(2, 98, 105, 97, 103),
    bar(3, 103, 103.5, 99, 100),
    bar(4, 100, 101, 96, 98),
    bar(5, 98, 102, 97, 101),
    bar(6, 101, 103, 100, 102),
    bar(7, 102, 103.5, 100, 101),
    bar(8, 101, 102, 99, 100),
  ];
  const afterSweep = [
    bar(10, 101, 102.5, 97, 98),
    bar(11, 98, 101, 96, 97),
    bar(12, 97, 100, 95, 96),
  ];

  it("keeps a shallow sweep after its bar becomes a swing high itself", () => {
    const candles = [...beforeSweep, bar(9, 100, 105.9, 99, 101)];
    for (const count of [0, 1, 2, 3]) {
      const res = detectLiquiditySweeps([
        ...candles,
        ...afterSweep.slice(0, count),
      ]);
      expect(res.sweeps.map((s) => [s.barIndex, s.levelPrice])).toContainEqual([
        9, 105,
      ]);
      expect(res.pools.find((p) => p.price === 105)?.status).toBe("swept");
    }
  });

  it("does not revive a level that a close has broken, and keeps one closed at the level", () => {
    const broken = detectLiquiditySweeps([
      ...beforeSweep,
      bar(9, 100, 105.9, 99, 105.5),
      ...afterSweep,
    ]);
    expect(broken.pools.find((p) => p.price === 105)?.status).toBe("broken");
    const touched = detectLiquiditySweeps([
      ...beforeSweep,
      bar(9, 100, 105, 99, 105),
      ...afterSweep,
    ]);
    expect(touched.pools.find((p) => p.price === 105)).toMatchObject({
      equalLevel: true,
      status: "unswept",
      touches: 2,
    });
  });
});
