import { describe, expect, it } from "vitest";

import {
  fitSmile,
  MIN_SMILE_POINTS,
  SMILE_FITS,
  type SmilePoint,
} from "./option-smile.ts";

const pointsOf = (
  smile: (x: number) => number,
  count = 21,
  error = 0.005
): SmilePoint[] =>
  Array.from({ length: count }, (_, index) => {
    const x = -0.4 + (0.8 * index) / (count - 1);
    return {
      error,
      right: x < 0 ? "put" : "call",
      strike: 100 * Math.exp(x),
      volatility: smile(x),
      x,
    };
  });
const parabola = (x: number): number => 0.25 - 0.1 * x + 0.4 * x * x;
const sviSmile = (x: number): number =>
  Math.sqrt(0.02 + 0.1 * (-0.4 * (x - 0.05) + Math.hypot(x - 0.05, 0.1)));

describe("fitSmile", () => {
  it.each(["quadratic", "local"] as const)(
    "%s finds a parabola exactly",
    (fit) => {
      expect(fitSmile(fit, pointsOf(parabola), 0.123)).toBeCloseTo(
        parabola(0.123),
        10
      );
    }
  );

  it("svi finds an SVI smile", () => {
    for (const x of [-0.35, -0.1, 0.02, 0.3])
      expect(fitSmile("svi", pointsOf(sviSmile), x)).toBeCloseTo(
        sviSmile(x),
        2
      );
  });

  it("svi keeps both wings from turning down", () => {
    // A smile that is bent the wrong way gets a flat line.
    const volatility = fitSmile(
      "svi",
      pointsOf((x) => 0.4 - x * x),
      0.3
    );
    expect(volatility).toBeGreaterThan(0.32);
    expect(volatility).toBeLessThan(0.4);
  });

  it.each(SMILE_FITS)("%s trusts a wide quote less", (fit) => {
    const flat = pointsOf(() => 0.3);
    const shifted = (error: number) =>
      flat.map((point, index) =>
        index === 12 ? { ...point, error, volatility: 0.4 } : point
      );
    const at = (flat[11] as SmilePoint).x + 0.01;
    const tight = Math.abs((fitSmile(fit, shifted(0.005), at) ?? 9) - 0.3);
    const wide = Math.abs((fitSmile(fit, shifted(0.1), at) ?? 9) - 0.3);
    expect(tight).toBeGreaterThan(0.002);
    expect(wide).toBeLessThan(tight / 10);
  });

  it.each(SMILE_FITS)(
    "%s needs enough points and never extends them",
    (fit) => {
      const enough = pointsOf(parabola, MIN_SMILE_POINTS[fit]);
      expect(fitSmile(fit, enough, 0.05)).not.toBeNull();
      expect(fitSmile(fit, enough.slice(1), 0.05)).toBeNull();
      expect(fitSmile(fit, enough, -0.4)).toBeNull();
      expect(fitSmile(fit, enough, 0.4)).toBeNull();
      expect(fitSmile(fit, [], 0)).toBeNull();
    }
  );

  it("svi gives a flat line for points that carry no shape", () => {
    const points = pointsOf(() => 0.3, 10).map((point, index) => ({
      ...point,
      x: index % 2 === 0 ? -0.1 : 0.1,
    }));
    expect(fitSmile("svi", points, 0)).toBeCloseTo(0.3, 9);
  });

  it.each(["quadratic", "local"] as const)(
    "%s has no answer for points that carry no shape",
    (fit) => {
      // Two different strikes only: a curve with three numbers is not determined.
      const points = pointsOf(parabola, 10).map((point, index) => ({
        ...point,
        x: index % 2 === 0 ? -0.1 : 0.1,
      }));
      expect(fitSmile(fit, points, 0)).toBeNull();
    }
  );
});
