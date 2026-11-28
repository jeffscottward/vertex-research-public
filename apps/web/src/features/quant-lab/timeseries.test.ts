import { describe, expect, it } from "vitest";

import { gaussian, seededRandom } from "./stats.ts";
import {
  autoregression,
  dickeyFuller,
  fitGarch,
  kalmanFilter,
  walkForwardWindows,
} from "./timeseries.ts";

const noise = gaussian(seededRandom(9));
const whiteNoise = Array.from({ length: 200 }, () => noise() * 0.01);
const randomWalk: number[] = [100];
for (const x of whiteNoise)
  randomWalk.push((randomWalk.at(-1) as number) + x * 100);

describe("Kalman filter", () => {
  it("tracks a constant and its gain settles", () => {
    const r = kalmanFilter([10, 12, 8, 11, 9, 10, 10, 11], {
      measurementVariance: 1,
      processVariance: 0,
    });
    expect(r.estimates.at(-1)).toBeCloseTo(10.125, 3);
    expect(r.gains.at(-1)).toBeLessThan(r.gains[1] as number);
    expect(r.finalVariance).toBeGreaterThan(0);
  });

  it("rejects empty data and bad variances", () => {
    const ok = { measurementVariance: 1, processVariance: 0 };
    expect(() => kalmanFilter([], ok)).toThrow("observations");
    expect(() => kalmanFilter([1], { ...ok, measurementVariance: 0 })).toThrow(
      "variance"
    );
    expect(() => kalmanFilter([1], { ...ok, processVariance: -1 })).toThrow(
      "variance"
    );
  });
});

describe("AR(1)", () => {
  it("recovers phi and forecasts toward the long-run mean", () => {
    const series = [1];
    for (let i = 0; i < 50; i += 1)
      series.push(2 + 0.5 * (series.at(-1) as number));
    series[10] = (series[10] as number) + 0.1;
    const r = autoregression(series, 3);
    expect(r.phi).toBeCloseTo(0.5, 1);
    expect(r.longRunMean).toBeCloseTo(4, 1);
    expect(r.forecast).toHaveLength(3);
  });

  it("reports no long-run mean for a unit root and rejects short or flat data", () => {
    expect(autoregression([1, 2, 3, 4, 5], 1).longRunMean).toBeNull();
    expect(() => autoregression([1, 2, 3], 1)).toThrow("at least 4");
    expect(() => autoregression([1, 1, 1, 1], 1)).toThrow("constant");
  });
});

describe("GARCH(1,1)", () => {
  it("fits a stationary model and forecasts toward the long-run variance", () => {
    const r = fitGarch(whiteNoise, 50);
    expect(r.alpha + r.beta).toBeLessThan(1);
    expect(r.omega).toBeGreaterThan(0);
    expect(r.conditionalVariance).toHaveLength(whiteNoise.length);
    const last = r.forecastVariance.at(-1) as number;
    expect(Math.abs(last - r.longRunVariance)).toBeLessThan(
      Math.abs((r.forecastVariance[0] as number) - r.longRunVariance) + 1e-12
    );
    expect(Number.isFinite(r.logLikelihood)).toBe(true);
  });

  it("flags a fit on the grid edge and accepts one inside it", () => {
    const flatVariance = Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0 ? 0.01 : -0.01
    );
    expect(fitGarch(flatVariance, 1)).toMatchObject({
      alpha: 0,
      beta: 0,
      onGridEdge: true,
    });
    const draw = gaussian(seededRandom(21));
    const clustered: number[] = [];
    let variance = 1e-4;
    let previous = 0;
    for (let i = 0; i < 600; i += 1) {
      variance = 1e-5 + 0.15 * previous ** 2 + 0.75 * variance;
      previous = Math.sqrt(variance) * draw();
      clustered.push(previous);
    }
    const fit = fitGarch(clustered, 1);
    expect(fit.onGridEdge).toBe(false);
    expect(fit.alpha + fit.beta).toBeGreaterThan(0.6);
  });

  it("rejects bad forecast steps", () => {
    expect(() => fitGarch(whiteNoise, 0)).toThrow("forecast steps");
    expect(() => fitGarch(whiteNoise, 251)).toThrow("1 to 250");
    expect(() => autoregression([1, 3, 2, 4, 3], 2.5)).toThrow(
      "forecast steps"
    );
  });

  it("rejects short or constant returns", () => {
    expect(() => fitGarch([0.1, 0.2], 1)).toThrow("at least 10");
    expect(() =>
      fitGarch(
        Array.from({ length: 10 }, () => 0.01),
        1
      )
    ).toThrow("constant");
  });
});

describe("Dickey-Fuller", () => {
  it("rejects a unit root for white noise but not for a random walk", () => {
    expect(dickeyFuller(whiteNoise).stationaryAt5Percent).toBe(true);
    expect(dickeyFuller(randomWalk).stationaryAt5Percent).toBe(false);
    // MacKinnon (2010) finite-sample values: T = 199 here; T = 19 for a 20-point series.
    expect(dickeyFuller(whiteNoise).criticalValues["5%"]).toBeCloseTo(
      -2.876,
      3
    );
    const short = dickeyFuller(randomWalk.slice(0, 20)).criticalValues;
    expect(short["1%"]).toBeCloseTo(-3.8326, 3);
    expect(short["5%"]).toBeCloseTo(-3.0312, 3);
    expect(short["10%"]).toBeCloseTo(-2.6555, 3);
  });

  it("handles a perfect fit and rejects short data", () => {
    const decay = Array.from({ length: 12 }, (_, i) => 0.5 ** i);
    expect(dickeyFuller(decay).statistic).toBe(Number.NEGATIVE_INFINITY);
    expect(() => dickeyFuller([1, 2, 3])).toThrow("at least 10");
  });
});

describe("walk-forward windows", () => {
  it("plans sliding and anchored folds", () => {
    const sliding = walkForwardWindows({
      anchored: false,
      length: 10,
      testSize: 2,
      trainSize: 4,
    });
    expect(sliding).toEqual([
      { fold: 1, testEnd: 6, testStart: 4, trainEnd: 4, trainStart: 0 },
      { fold: 2, testEnd: 8, testStart: 6, trainEnd: 6, trainStart: 2 },
      { fold: 3, testEnd: 10, testStart: 8, trainEnd: 8, trainStart: 4 },
    ]);
    const anchored = walkForwardWindows({
      anchored: true,
      length: 10,
      testSize: 2,
      trainSize: 4,
    });
    expect(anchored.every((w) => w.trainStart === 0)).toBe(true);
  });

  it("caps the number of folds", () => {
    expect(() =>
      walkForwardWindows({
        anchored: false,
        length: 1_000_000,
        testSize: 1,
        trainSize: 10,
      })
    ).toThrow("more than 500 folds");
    expect(
      walkForwardWindows({
        anchored: false,
        length: 510,
        testSize: 1,
        trainSize: 10,
      })
    ).toHaveLength(500);
  });

  it("rejects bad sizes", () => {
    expect(() =>
      walkForwardWindows({
        anchored: false,
        length: 10,
        testSize: 2,
        trainSize: 0,
      })
    ).toThrow();
  });
});
