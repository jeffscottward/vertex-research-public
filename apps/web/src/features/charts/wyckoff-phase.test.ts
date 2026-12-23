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
  });

  it("handles zero-volume feeds, Phase D without sustained Phase E, and non-bouncing monotonic trends", () => {
    const noVol = Array.from({ length: 20 }, (_, i) => {
      if (i < 5)
        return bar(
          i,
          120 - i * 4,
          121 - i * 4,
          116 - i * 4,
          117 - i * 4,
          undefined
        );
      if (i === 5) return bar(i, 100, 101, 95, 98, undefined);
      if (i === 7) return bar(i, 102, 112, 101, 111, undefined);
      if (i === 12) return bar(i, 100, 101, 96, 98, undefined);
      if (i === 17) return bar(i, 111, 116, 110, 115, undefined);
      if (i >= 18) return bar(i, 112, 113, 108, 110, undefined);
      return bar(i, 103, 106, 101, 104, undefined);
    });
    const res = detectWyckoffPhase(noVol);
    expect(res.schematic).toBe("accumulation");
    expect(res.phase).toBe("D");

    // Monotonic gap-down after SC so AR high <= SC low -> height <= 0 -> none
    const crash = Array.from({ length: 20 }, (_, i) =>
      bar(i, 200 - i * 10, 201 - i * 10, 198 - i * 10, 199 - i * 10)
    );
    expect(detectWyckoffPhase(crash).schematic).toBe("none");

    // Monotonic gap-up after BC so AR low >= BC high -> height <= 0 -> none
    const meltUp = Array.from({ length: 20 }, (_, i) =>
      bar(i, 100 + i * 10, 101 + i * 10, 98 + i * 10, 99 + i * 10)
    );
    expect(detectWyckoffPhase(meltUp).schematic).toBe("none");

    // Spring occurring BEFORE any ST is classified as Spring (Phase C), not stolen by ST
    const directSpring = [
      bar(0, 130, 131, 127, 128, 100),
      bar(1, 128, 129, 122, 123, 120),
      bar(2, 123, 124, 116, 117, 140),
      bar(3, 117, 118, 108, 110, 180),
      bar(4, 110, 111, 100, 104, 300), // SC at 100
      bar(5, 104, 109, 103, 108, 180),
      bar(6, 108, 114, 107, 113, 160), // AR at 114
      ...Array.from({ length: 8 }, (_, k) =>
        bar(7 + k, 107, 109, 106, 108, 100)
      ),
      bar(15, 105, 106, 98.5, 102, 100), // Low volume Spring before any ST!
    ];
    const directSpringRes = detectWyckoffPhase(directSpring, {
      maxLookbackBars: 1, // Also verifies clamping small maxLookbackBars never throws
    });
    expect(directSpringRes.phase).toBe("C");
    expect(directSpringRes.events.map((e) => e.kind)).toEqual([
      "SC",
      "AR",
      "Spring",
    ]);

    // Failed breakout collapsing back below midpoint demotes out of Phase D
    const failedBreakout = [
      ...directSpring,
      bar(16, 104, 116, 104, 115, 200), // SOS
      bar(17, 115, 115, 101, 102, 200), // Collapse below midpoint (107)
    ];
    expect(detectWyckoffPhase(failedBreakout).phase).toBe("C");

    // UTAD occurring BEFORE any ST in distribution is classified as UTAD (Phase C)
    const directUtad = [
      bar(0, 70, 73, 69, 72, 100),
      bar(1, 72, 78, 71, 77, 120),
      bar(2, 77, 84, 76, 83, 140),
      bar(3, 83, 92, 82, 90, 180),
      bar(4, 90, 100, 89, 96, 300), // BC at 100
      bar(5, 96, 97, 91, 92, 180),
      bar(6, 92, 93, 86, 87, 160), // AR at 86
      ...Array.from({ length: 8 }, (_, k) => bar(7 + k, 92, 94, 91, 93, 100)),
      bar(15, 95, 101.5, 94, 98, 100), // Low volume UTAD before any ST!
    ];
    const directUtadRes = detectWyckoffPhase(directUtad);
    expect(directUtadRes.phase).toBe("C");
    expect(directUtadRes.events.map((e) => e.kind)).toEqual([
      "BC",
      "AR",
      "UTAD",
    ]);
  });
});
