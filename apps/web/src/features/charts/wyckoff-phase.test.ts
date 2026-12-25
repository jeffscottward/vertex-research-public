import { describe, expect, it } from "vitest";
import type { DisplayCandle } from "./types.ts";
import { detectWyckoffPhase } from "./wyckoff-phase.ts";

const bar = (
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number | undefined = 100
): DisplayCandle => ({
  close,
  high,
  id: `wyk-${index}`,
  low,
  open,
  timestamp: 1_700_000_000_000 + index * 3_600_000,
  ...(volume === undefined ? {} : { volume }),
});

describe("wyckoff-phase", () => {
  it("returns none for short, flat, or trendless ranges", () => {
    expect(detectWyckoffPhase([bar(0, 10, 11, 9, 10)]).schematic).toBe("none");
    const flat = Array.from({ length: 20 }, (_, i) =>
      bar(i, 100, 100, 100, 100)
    );
    expect(detectWyckoffPhase(flat).schematic).toBe("none");
    const tight = Array.from({ length: 20 }, (_, i) =>
      bar(i, 100, 101, 99, 100)
    );
    expect(detectWyckoffPhase(tight).schematic).toBe("none");
  });

  it("maps Accumulation schematic across Phases A, B, C (Spring), D (SOS + LPS), and E", () => {
    const base: DisplayCandle[] = [
      // Prior downtrend into SC
      bar(0, 130, 131, 127, 128, 100),
      bar(1, 128, 129, 122, 123, 120),
      bar(2, 123, 124, 116, 117, 140),
      bar(3, 117, 118, 108, 110, 180),
      bar(4, 110, 111, 100, 104, 300), // SC at 100
      bar(5, 104, 109, 103, 108, 180),
      bar(6, 108, 114, 107, 113, 160), // AR at 114 -> TR [100, 114]
      bar(7, 113, 113.5, 109, 110, 120),
      bar(8, 110, 111, 106, 107, 110),
      bar(9, 107, 108, 105, 106, 100),
      bar(10, 106, 109, 105.5, 108, 100),
      bar(11, 108, 109, 105, 106, 100),
      bar(12, 106, 108, 105, 107, 100),
      bar(13, 107, 109, 106, 108, 100),
      bar(14, 108, 109, 106, 107, 100),
      bar(15, 107, 108, 106, 107, 100),
    ];
    // Phase A only (SC + AR, no ST yet)
    const phaseA = detectWyckoffPhase(base);
    expect(phaseA.tradingAuthority).toBe(false);
    expect(phaseA.schematic).toBe("accumulation");
    expect(phaseA.phase).toBe("A");
    expect(phaseA.events.map((e) => e.kind)).toEqual(["SC", "AR"]);

    // Add ST -> Phase B
    const withSt = [...base, bar(16, 106, 107, 101.5, 103, 110)];
    const phaseB = detectWyckoffPhase(withSt);
    expect(phaseB.phase).toBe("B");
    expect(phaseB.events.map((e) => e.kind)).toEqual(["SC", "AR", "ST"]);

    // Add Spring -> Phase C
    const withSpring = [...withSt, bar(17, 103, 105, 98.5, 102, 130)];
    const phaseC = detectWyckoffPhase(withSpring);
    expect(phaseC.phase).toBe("C");
    expect(phaseC.events.map((e) => e.kind)).toContain("Spring");

    // Add SOS -> Phase D
    const withSos = [...withSpring, bar(18, 104, 117, 104, 116, 220)];
    const phaseD = detectWyckoffPhase(withSos);
    expect(phaseD.phase).toBe("D");
    expect(phaseD.events.map((e) => e.kind)).toContain("SOS");

    // Add LPS + sustained markup -> Phase E
    const withLpsAndE = [
      ...withSos,
      bar(19, 113.5, 115.5, 113, 115, 130), // LPS pullback holding above midpoint
      bar(20, 115, 120, 114.5, 119, 160),
      bar(21, 119, 123, 118, 122, 180),
    ];
    const phaseE = detectWyckoffPhase(withLpsAndE);
    expect(phaseE.phase).toBe("E");
    expect(phaseE.events.map((e) => e.kind)).toEqual([
      "SC",
      "AR",
      "ST",
      "Spring",
      "SOS",
      "LPS",
    ]);
    expect(phaseE.range?.support).toBe(100);
    expect(phaseE.range?.resistance).toBe(114);
  });

  it("maps Distribution schematic across Phases A, B, C (UTAD), D (SOW + LPSY), and E", () => {
    const base: DisplayCandle[] = [
      // Prior uptrend into BC
      bar(0, 70, 73, 69, 72, 100),
      bar(1, 72, 78, 71, 77, 120),
      bar(2, 77, 84, 76, 83, 140),
      bar(3, 83, 92, 82, 90, 180),
      bar(4, 90, 100, 89, 96, 300), // BC at 100
      bar(5, 96, 97, 91, 92, 180),
      bar(6, 92, 93, 86, 87, 160), // AR at 86 -> TR [86, 100]
      bar(7, 87, 91, 86.5, 90, 120),
      bar(8, 90, 94, 89, 93, 110),
      bar(9, 93, 95, 92, 94, 100),
      bar(10, 94, 94.5, 91, 92, 100),
      bar(11, 92, 94, 91, 93, 100),
      bar(12, 93, 94, 91, 92, 100),
      bar(13, 92, 94, 91, 92, 100),
      bar(14, 92, 94, 91, 93, 100),
      bar(15, 93, 94, 92, 93, 100),
    ];
    expect(detectWyckoffPhase(base).phase).toBe("A");

    const withSt = [...base, bar(16, 94, 98.5, 93, 96, 110)];
    expect(detectWyckoffPhase(withSt).phase).toBe("B");

    const withUtad = [...withSt, bar(17, 96, 101.5, 95, 98, 140)];
    expect(detectWyckoffPhase(withUtad).phase).toBe("C");

    const withSow = [...withUtad, bar(18, 96, 96, 83, 84, 220)];
    const phaseD = detectWyckoffPhase(withSow);
    expect(phaseD.schematic).toBe("distribution");
    expect(phaseD.phase).toBe("D");

    const withLpsyAndE = [
      ...withSow,
      bar(19, 87, 87.5, 84.5, 85, 130), // LPSY rally failing below midpoint (93)
      bar(20, 85, 85.5, 80, 81, 160),
      bar(21, 81, 81.5, 76, 77, 180),
    ];
    const phaseE = detectWyckoffPhase(withLpsyAndE);
    expect(phaseE.phase).toBe("E");
    expect(phaseE.events.map((e) => e.kind)).toEqual([
      "BC",
      "AR",
      "ST",
      "UTAD",
      "SOW",
      "LPSY",
    ]);
    // Highs above the range and lows below it, in real (positive) prices.
    expect(phaseE.events.map((e) => e.price)).toEqual([
      100, 86, 98.5, 101.5, 83, 87.5,
    ]);
    expect(phaseE.range).toMatchObject({ resistance: 100, support: 86 });
  });

  // Decline into a climax at 100 (bar 4), reaction to 114 (bar 6), then a quiet range.
  const rangeAfterClimax = (volume?: number): DisplayCandle[] => [
    bar(0, 130, 131, 127, 128, volume),
    bar(1, 128, 129, 122, 123, volume),
    bar(2, 123, 124, 116, 117, volume),
    bar(3, 117, 118, 108, 110, volume),
    bar(4, 110, 111, 100, 104, volume),
    bar(5, 104, 109, 103, 108, volume),
    bar(6, 108, 114, 107, 113, volume),
    ...Array.from({ length: 8 }, (_, k) =>
      bar(7 + k, 107, 109, 106, 108, volume)
    ),
  ];
  const kinds = (candles: readonly DisplayCandle[]) =>
    detectWyckoffPhase(candles).events.map((event) => event.kind);

  it("finds no range in a steady trend, in either direction", () => {
    for (const slope of [1, -1]) {
      const trend = Array.from({ length: 160 }, (_, i) => {
        const open = 300 + slope * (i - 1) + Math.sin(i - 1) * 1.5;
        const close = 300 + slope * i + Math.sin(i) * 1.5;
        return bar(
          i,
          open,
          Math.max(open, close) + 0.5,
          Math.min(open, close) - 0.5,
          close
        );
      });
      expect(detectWyckoffPhase(trend).schematic).toBe("none");
    }
  });

  it("drops a range when price leaves it through the climax side", () => {
    const candles = rangeAfterClimax();
    expect(detectWyckoffPhase(candles).phase).toBe("A");
    // One deep close is enough; three shallow closes in a row are too.
    expect(
      detectWyckoffPhase([...candles, bar(15, 106, 106, 90, 91)]).schematic
    ).toBe("none");
    const slipping = [
      ...candles,
      bar(15, 104, 105, 98, 99),
      bar(16, 99, 101, 97, 98.5),
    ];
    expect(detectWyckoffPhase(slipping).schematic).toBe("accumulation");
    expect(
      detectWyckoffPhase([...slipping, bar(17, 98, 100, 97, 98)]).schematic
    ).toBe("none");
  });

  it("requires climax volume when the feed has volume", () => {
    expect(kinds(rangeAfterClimax())).toEqual(["SC", "AR"]);
    const noVolume = rangeAfterClimax().map(({ volume: _, ...rest }) => rest);
    expect(kinds(noVolume)).toEqual(["SC", "AR"]);
    const quietLow = rangeAfterClimax().map((candle, i) =>
      i === 4 ? { ...candle, volume: 10 } : candle
    );
    expect(detectWyckoffPhase(quietLow).schematic).toBe("none");
  });

  it("reports a Spring before any test and demotes a failed breakout", () => {
    const spring = [...rangeAfterClimax(), bar(15, 105, 106, 98.5, 102)];
    expect(detectWyckoffPhase(spring).phase).toBe("C");
    expect(kinds(spring)).toEqual(["SC", "AR", "Spring"]);
    const breakout = [...spring, bar(16, 104, 116, 104, 115)];
    expect(detectWyckoffPhase(breakout).phase).toBe("D");
    const failed = [...breakout, bar(17, 115, 115, 101, 102)];
    expect(detectWyckoffPhase(failed).phase).toBe("C");
    // Back inside the upper half after a sustained markup: Phase D again, not E.
    const markup = [
      ...breakout,
      bar(17, 115, 118, 114.5, 117),
      bar(18, 117, 119, 116, 118),
    ];
    expect(detectWyckoffPhase(markup).phase).toBe("E");
    expect(
      detectWyckoffPhase([...markup, bar(19, 118, 118, 109, 110)]).phase
    ).toBe("D");
  });

  it("closes the box at the breakout and retires it long after", () => {
    const markup = [
      ...rangeAfterClimax(),
      bar(15, 108, 116, 108, 115),
      bar(16, 115, 117, 114.5, 116),
      bar(17, 116, 118, 115.5, 117),
    ];
    const flatAbove = (count: number) => [
      ...markup,
      ...Array.from({ length: count }, (_, k) =>
        bar(18 + k, 117, 118, 116, 117)
      ),
    ];
    const held = detectWyckoffPhase(flatAbove(100));
    expect(held.phase).toBe("E");
    expect(held.range?.endIndex).toBe(17);
    expect(detectWyckoffPhase(flatAbove(170)).schematic).toBe("none");
  });

  it("moves on to the distribution range that follows an accumulation", () => {
    const top = [
      ...rangeAfterClimax(),
      bar(15, 108, 116, 108, 115),
      bar(16, 115, 120, 114, 119),
      bar(17, 119, 126, 118, 125),
      bar(18, 125, 134, 124, 131, 200), // buying climax at 134
      bar(19, 131, 132, 124, 125),
      bar(20, 125, 126, 117, 119), // reaction to 117
      ...Array.from({ length: 9 }, (_, k) => bar(21 + k, 121, 126, 120, 123)),
    ];
    const res = detectWyckoffPhase(top);
    expect(res.schematic).toBe("distribution");
    expect(res.range).toMatchObject({
      midpoint: 125.5,
      resistance: 134,
      startIndex: 18,
      support: 117,
    });
  });

  it("ignores a low that a deeper low replaces before any reaction", () => {
    const candles = rangeAfterClimax();
    const deeper = [
      bar(0, 150, 151, 147, 148),
      bar(1, 148, 149, 142, 143),
      bar(2, 143, 144, 134, 136),
      bar(3, 136, 138, 135, 137),
      bar(4, 137, 138, 135, 136),
      ...candles.map((candle, i) => ({
        ...candle,
        id: `deep-${i}`,
        timestamp: candle.timestamp + 5 * 3_600_000,
      })),
    ];
    expect(detectWyckoffPhase(deeper).range?.startIndex).toBe(9);
  });

  it("returns no range when a candle is not finite", () => {
    const candles = [...rangeAfterClimax(), bar(15, 107, Number.NaN, 106, 108)];
    expect(detectWyckoffPhase(candles).schematic).toBe("none");
  });

  // Down by 1.5 a bar for 30 bars, up for `rally` bars, a small dip, then up again.
  const reversal = (rally: number, sign: 1 | -1) => {
    const moves = [
      ...Array.from({ length: 30 }, () => -1.5),
      ...Array.from({ length: rally }, () => 1.5),
      -0.7,
      -0.7,
      ...Array.from({ length: 20 }, () => 1.5),
    ];
    let close = 300;
    return moves.map((move, i) => {
      const open = close;
      close += move * sign;
      return bar(
        i,
        open,
        Math.max(open, close) + 0.3,
        Math.min(open, close) - 0.3,
        close
      );
    });
  };

  it.each([
    [3, 1],
    [6, 1],
    [8, 1],
    [20, 1],
    [8, -1],
    [20, -1],
  ] as const)(
    "does not call a V-shaped reversal a range (%i-bar reaction, side %i)",
    (rally, sign) => {
      const candles = reversal(rally, sign);
      for (let end = 30; end <= candles.length; end += 1)
        expect(detectWyckoffPhase(candles.slice(0, end)).schematic).toBe(
          "none"
        );
    }
  );

  it("ignores a range that price has left before it is known", () => {
    // Bars 7 and 8 return to the middle, then two closes pass 114 by bar 12.
    const candles = [
      ...rangeAfterClimax().slice(0, 9),
      bar(9, 108, 113, 107, 112),
      bar(10, 112, 116, 111, 115),
      bar(11, 115, 117, 114, 116),
      ...Array.from({ length: 6 }, (_, k) => bar(12 + k, 116, 118, 115, 117)),
    ];
    for (let end = 12; end <= candles.length; end += 1)
      expect(detectWyckoffPhase(candles.slice(0, end)).schematic).toBe("none");

    // The same when the first return to the middle comes after the breakout.
    const lateReturn = [
      ...rangeAfterClimax().slice(0, 7),
      ...Array.from({ length: 8 }, (_, k) => bar(7 + k, 111, 113, 109, 112)),
      bar(15, 112, 116, 111, 115),
      bar(16, 115, 117, 114, 116),
      bar(17, 116, 116, 105, 106),
      ...Array.from({ length: 4 }, (_, k) => bar(18 + k, 106, 109, 105, 108)),
    ];
    for (let end = 12; end <= lateReturn.length; end += 1)
      expect(detectWyckoffPhase(lateReturn.slice(0, end)).schematic).toBe(
        "none"
      );
  });

  it("needs a real decline, a real reaction and time inside the range", () => {
    const candles = rangeAfterClimax();
    // Known only 10 bars after the climax at bar 4.
    expect(detectWyckoffPhase(candles.slice(0, 14)).schematic).toBe("none");
    expect(detectWyckoffPhase(candles).schematic).toBe("accumulation");
    // The same low without the decline before it.
    const noDecline = candles.map((candle, i) =>
      i < 4 ? bar(i, 107, 111, 104, 108) : candle
    );
    expect(detectWyckoffPhase(noDecline).schematic).toBe("none");
    // The same decline with a reaction of less than 1.5 ATR.
    const noReaction = candles.map((candle, i) =>
      i > 4 ? bar(i, 103, i === 7 ? 106 : 105, 101, 104) : candle
    );
    expect(detectWyckoffPhase(noReaction).schematic).toBe("none");
  });
});
