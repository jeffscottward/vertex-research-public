import { describe, expect, it } from "vitest";
import { compileScript, opsBudget, runScript } from "./interpreter.ts";
import {
  clip,
  SCRIPT_LABEL_MAX,
  SCRIPT_OPS_CEILING_FACTOR,
  SCRIPT_OPS_DEFAULT,
  SCRIPT_PLOTS_MAX,
  SCRIPT_SIGNALS_MAX,
  SCRIPT_SOURCE_MAX,
  SCRIPT_TITLE_MAX,
} from "./limits.ts";
import type { ScriptBar } from "./types.ts";

interface SeededRng {
  readonly nextInt: (bound: number) => number;
  readonly pick: <T>(items: readonly T[]) => T;
}

// Deterministic Park-Miller LCG (zero external dependencies, no bitwise operators).
const createRng = (seed: number): SeededRng => {
  let state = seed % 2_147_483_647;
  if (state <= 0) state += 2_147_483_646;
  const nextInt = (bound: number): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
  const pick = <T>(items: readonly T[]): T => items[nextInt(items.length)]!;
  return { nextInt, pick };
};

const isHighSurrogate = (codeUnit: number): boolean =>
  codeUnit >= 0xd8_00 && codeUnit <= 0xdb_ff;

const isLowSurrogate = (codeUnit: number): boolean =>
  codeUnit >= 0xdc_00 && codeUnit <= 0xdf_ff;

const makeSeededBars = (rng: SeededRng, count: number): ScriptBar[] => {
  const bars: ScriptBar[] = [];
  let price = 100 + rng.nextInt(200);
  for (let i = 0; i < count; i += 1) {
    const delta = rng.nextInt(11) - 5;
    const open = Math.max(1, price);
    const close = Math.max(1, open + delta);
    const high = Math.max(open, close) + rng.nextInt(5);
    const low = Math.max(0.5, Math.min(open, close) - rng.nextInt(5));
    bars.push({
      close,
      high,
      low,
      open,
      timestamp: 1_700_000_000 + i * 86_400,
      volume: 1000 + rng.nextInt(50_000),
    });
    price = close;
  }
  return bars;
};

describe("scripting limits & UTF-16 surrogate-safe clip properties", () => {
  it("never exceeds max UTF-16 length, never splits surrogate pairs, and is idempotent across 400 seeded strings", () => {
    const rng = createRng(60_417);
    const glyphs = [
      "a",
      "Z",
      " ",
      "é",
      "Ω",
      "中",
      "🚀",
      "📈",
      "🐘",
      "🐟",
      "🧪",
    ] as const;

    for (let trial = 0; trial < 400; trial += 1) {
      const glyphCount = rng.nextInt(40);
      let text = "";
      for (let g = 0; g < glyphCount; g += 1) {
        text += rng.pick(glyphs);
      }
      const max = rng.nextInt(60);
      const clipped = clip(text, max);

      expect(clipped.length).toBeLessThanOrEqual(max);
      if (text.length <= max) {
        expect(clipped).toBe(text);
      }
      // Surrogate pair integrity: no trailing lone high surrogate or leading lone low surrogate.
      if (clipped.length > 0) {
        expect(isHighSurrogate(clipped.charCodeAt(clipped.length - 1))).toBe(
          false
        );
        expect(isLowSurrogate(clipped.charCodeAt(0))).toBe(false);
      }
      // Every valid prefix character matches the source verbatim.
      expect(text.startsWith(clipped)).toBe(true);
      // Idempotence.
      expect(clip(clipped, max)).toBe(clipped);
    }
  });

  it("clamps opsBudget to an integer in [1, ceiling] for every edge and seeded numeric input", () => {
    const ceiling = SCRIPT_OPS_CEILING_FACTOR * SCRIPT_OPS_DEFAULT;
    const edgeInputs: readonly unknown[] = [
      undefined,
      null,
      "1000",
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -100,
      0,
      0.5,
      1,
      1.9,
      ceiling - 1,
      ceiling,
      ceiling + 1,
      ceiling * 100,
    ];
    for (const input of edgeInputs) {
      const budget = opsBudget(input);
      expect(Number.isInteger(budget)).toBe(true);
      expect(budget).toBeGreaterThanOrEqual(1);
      expect(budget).toBeLessThanOrEqual(ceiling);
    }
  });
});

describe("scripting compiler & interpreter fuzz safety and determinism properties", () => {
  it("never throws unhandled exceptions across 300 seeded malformed/adversarial inputs", () => {
    const rng = createRng(13_579);
    const fragments = [
      "//@version=5\n",
      'indicator("t")\n',
      'strategy("s")\n',
      "plot(close)\n",
      "if close > open\n",
      "for i = 0 to 10000\n",
      "while true\n",
      "x = x + 1\n",
      "ta.sma(close, ",
      "(((",
      ")))",
      "[0]",
      "na",
      '"unterminated',
      "/* unclosed",
      "\u0000\u0007\n",
      "🚀📈",
      "a := b ? c : d\n",
    ] as const;
    const bars = makeSeededBars(rng, 12);

    for (let trial = 0; trial < 300; trial += 1) {
      const count = 1 + rng.nextInt(14);
      let source = "";
      for (let i = 0; i < count; i += 1) {
        source += rng.pick(fragments);
      }

      const compiled = compileScript(source);
      if (!compiled.ok) {
        expect(compiled.errors.length).toBeGreaterThan(0);
      }

      const ran = runScript(source, bars, { maxOps: 500 });
      if (!ran.ok) {
        expect(ran.errors.length).toBeGreaterThan(0);
      }
    }

    // Oversized source fails closed cleanly.
    const huge = `//@version=5\nindicator("big")\n${"x = 1\n".repeat(SCRIPT_SOURCE_MAX)}`;
    const hugeResult = compileScript(huge);
    expect(hugeResult.ok).toBe(false);
  });

  it("executes generated indicator scripts deterministically within plot/label/title bounds across 100 seeded runs", () => {
    const rng = createRng(24_680);

    for (let trial = 0; trial < 100; trial += 1) {
      const fastLen = 2 + rng.nextInt(6);
      const slowLen = fastLen + 2 + rng.nextInt(8);
      const title = `Title_${trial}_${"X".repeat(rng.nextInt(100))}`;
      const label = `Label_${trial}_${"Y".repeat(rng.nextInt(80))}`;
      const bars = makeSeededBars(rng, 15 + rng.nextInt(35));

      const source = [
        "//@version=5",
        `indicator("${title}", overlay=true)`,
        `fast = ta.sma(close, ${fastLen})`,
        `slow = ta.sma(close, ${slowLen})`,
        `plot(fast, title="${label}")`,
        'plot(slow, title="Slow")',
        'plotshape(fast > slow, title="Bull", text="UP")',
      ].join("\n");

      const compiled = compileScript(source);
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        expect(compiled.title.length).toBeLessThanOrEqual(SCRIPT_TITLE_MAX);
      }

      const first = runScript(source, bars);
      const second = runScript(source, bars);
      expect(first.ok).toBe(true);
      expect(second).toEqual(first);

      if (first.ok) {
        expect(first.plots.length).toBeLessThanOrEqual(SCRIPT_PLOTS_MAX);
        expect(first.signals.length).toBeLessThanOrEqual(SCRIPT_SIGNALS_MAX);
        for (const plot of first.plots) {
          expect(plot.title.length).toBeLessThanOrEqual(SCRIPT_LABEL_MAX);
        }
      }
    }
  });
});
