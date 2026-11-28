import { describe, expect, it } from "vitest";

import {
  at,
  covariance,
  gaussian,
  mean,
  normalCdf,
  normalInv,
  normalPdf,
  parseNumberList,
  quantile,
  row,
  seededRandom,
  stdev,
  sum,
} from "./stats.ts";

describe("quant lab statistics", () => {
  it("reads list items and matrix rows and rejects bad indexes", () => {
    expect(at([1, 2], 1)).toBe(2);
    expect(() => at([1], 3)).toThrow(RangeError);
    expect(row([[1], [2]], 1)).toEqual([2]);
    expect(() => row([], 0)).toThrow(RangeError);
  });

  it("computes sum, mean, sample deviation and covariance", () => {
    expect(sum([1, 2, 3])).toBe(6);
    expect(mean([1, 2, 3])).toBe(2);
    expect(() => mean([])).toThrow(RangeError);
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(stdev([5])).toBe(0);
    expect(covariance([1, 2, 3], [2, 4, 6])).toBeCloseTo(2);
    expect(() => covariance([1], [1])).toThrow(RangeError);
    expect(() => covariance([1, 2], [1, 2, 3])).toThrow(RangeError);
  });

  it("interpolates quantiles like NumPy and clamps p", () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([4, 1, 3, 2], 0.25)).toBe(1.75);
    expect(quantile([1, 2], -1)).toBe(1);
    expect(quantile([1, 2], 2)).toBe(2);
    expect(() => quantile([], 0.5)).toThrow(RangeError);
  });

  it("matches standard normal tables", () => {
    expect(normalPdf(0)).toBeCloseTo(0.398_942, 6);
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 4);
    expect(normalInv(0.975)).toBeCloseTo(1.959_964, 5);
    expect(normalInv(0.5)).toBeCloseTo(0, 8);
    expect(normalInv(0.001)).toBeCloseTo(-3.090_232, 5);
    expect(normalInv(0.999)).toBeCloseTo(3.090_232, 5);
    expect(() => normalInv(0)).toThrow(RangeError);
    expect(() => normalInv(1)).toThrow(RangeError);
  });

  it("repeats seeded random draws and handles a zero seed", () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    for (const x of first) expect(x > 0 && x < 1).toBe(true);
    expect(seededRandom(0)()).toBeGreaterThan(0);
    const draw = gaussian(seededRandom(3));
    const xs = Array.from({ length: 4000 }, draw);
    expect(mean(xs)).toBeCloseTo(0, 1);
    expect(stdev(xs)).toBeCloseTo(1, 1);
  });

  it("parses number lists with percent signs and rejects bad tokens", () => {
    expect(parseNumberList("0.01, -2% 3;4")).toEqual([0.01, -0.02, 3, 4]);
    expect(parseNumberList("  ")).toEqual([]);
    expect(parseNumberList("1 abc")).toBeNull();
  });
});
