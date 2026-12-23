import { describe, expect, it } from "vitest";
import { detectHarmonicFib } from "./harmonic-fib.ts";
import { detectLiquiditySweeps } from "./liquidity-sweep.ts";
import { detectMtfMarketStructure } from "./mtf-market-structure.ts";
import { detectMultiOscDivergence } from "./multi-osc-divergence.ts";
import { detectSmcOrderBlocksFvg } from "./smc-order-blocks-fvg.ts";
import type { DisplayCandle } from "./types.ts";
import { detectWyckoffPhase } from "./wyckoff-phase.ts";

// A study that is replayed bar by bar must never take back an event it has already
// shown: a sweep, break or divergence that vanishes later was read from the future.

/** Seeded random walk, so a failure always reproduces. */
const randomWalk = (length: number, seed: number): DisplayCandle[] => {
  let state = seed;
  const random = () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  let price = 100;
  return Array.from({ length }, (_, index) => {
    const open = price;
    price += (random() + random() + random() - 1.5) * 1.6;
    return {
      close: price,
      high: Math.max(open, price) + random() * 0.6,
      id: `rw-${index}`,
      low: Math.min(open, price) - random() * 0.6,
      open,
      timestamp: Date.UTC(2026, 9, 19, 13, 30) + index * 300_000,
      volume: 500 + random() * 1500,
    };
  });
};

const BARS = 420;
const keys = (items: readonly unknown[]): Set<string> =>
  new Set(items.map((item) => JSON.stringify(item)));

/** Replays every prefix and returns the events that the full history no longer has. */
const withdrawn = (
  candles: readonly DisplayCandle[],
  events: (shown: readonly DisplayCandle[]) => readonly unknown[]
): string[] => {
  const final = keys(events(candles));
  const lost = new Set<string>();
  for (let end = 20; end < candles.length; end += 1) {
    for (const key of keys(events(candles.slice(0, end))))
      if (!final.has(key)) lost.add(key);
  }
  return [...lost];
};

describe.each([7, 11, 23])("structure studies replayed on walk %i", (seed) => {
  const candles = randomWalk(BARS, seed);

  it("never withdraws a structure break on any timeframe", () => {
    const breaks = (shown: readonly DisplayCandle[]) => {
      const { htf, ltf, mtf } = detectMtfMarketStructure(shown);
      return [...ltf.breaks, ...mtf.breaks, ...htf.breaks];
    };
    expect(new Set(breaks(candles).map((brk) => brk.tier)).size).toBe(3);
    expect(withdrawn(candles, breaks)).toEqual([]);
  });

  it("never withdraws a liquidity sweep or a broken pool", () => {
    const events = (shown: readonly DisplayCandle[]) => {
      const { pools, sweeps } = detectLiquiditySweeps(shown);
      return [...sweeps, ...pools.filter((pool) => pool.status !== "unswept")];
    };
    expect(detectLiquiditySweeps(candles).sweeps.length).toBeGreaterThan(5);
    expect(withdrawn(candles, events)).toEqual([]);
  });

  it("never withdraws a filled gap, a broken block or a divergence", () => {
    const events = (shown: readonly DisplayCandle[]) => [
      ...detectSmcOrderBlocksFvg(shown).fairValueGaps.filter(
        (gap) => gap.status === "filled"
      ),
      ...detectSmcOrderBlocksFvg(shown).orderBlocks.map((block) => [
        block.id,
        block.low,
        block.high,
      ]),
      ...detectMultiOscDivergence(shown).divergences,
    ];
    expect(events(candles).length).toBeGreaterThan(10);
    expect(withdrawn(candles, events)).toEqual([]);
  });

  it("never moves or withdraws a printed harmonic pattern", () => {
    const patterns = (shown: readonly DisplayCandle[]) =>
      detectHarmonicFib(shown, { maxPatterns: 99 }).patterns.map(
        ({ failedIndex: _, ...printed }) => printed
      );
    expect(withdrawn(candles, patterns)).toEqual([]);
  });

  it("only appends events to a Wyckoff range and never moves its levels", () => {
    let previous = detectWyckoffPhase(candles.slice(0, 20));
    let compared = 0;
    for (let end = 21; end <= candles.length; end += 1) {
      const current = detectWyckoffPhase(candles.slice(0, end));
      const sameRange =
        previous.range !== null &&
        previous.schematic === current.schematic &&
        previous.range.startIndex === current.range?.startIndex;
      if (sameRange) {
        compared += 1;
        expect(current.range?.support).toBe(previous.range?.support);
        expect(current.range?.resistance).toBe(previous.range?.resistance);
        expect(current.events.slice(0, previous.events.length)).toEqual(
          previous.events
        );
      }
      previous = current;
    }
    expect(compared).toBeGreaterThan(50);
  });
});
