import { describe, expect, it } from "vitest";

import {
  correlationMatrix,
  covarianceMatrix,
  efficientFrontier,
  portfolioVariance,
  riskParity,
} from "./portfolio.ts";

const a = [0.01, -0.02, 0.015, -0.005, 0.02, -0.01];
const b = [0.005, -0.01, 0.007, -0.002, 0.01, -0.006];
const c = [-0.004, 0.006, 0.002, -0.007, 0.003, 0.005];
const options = {
  buckets: 8,
  periodsPerYear: 252,
  riskFree: 0,
  samples: 400,
  seed: 5,
};

describe("covariance and correlation", () => {
  it("builds symmetric matrices with a unit diagonal", () => {
    const corr = correlationMatrix([a, b, c]);
    expect(corr[0]?.[0]).toBe(1);
    expect(corr[0]?.[1]).toBeCloseTo(corr[1]?.[0] as number, 12);
    expect(corr[0]?.[1]).toBeGreaterThan(0.9);
    expect(correlationMatrix([a, a.map((x) => -x)])[0]?.[1]).toBeCloseTo(
      -1,
      12
    );
  });

  it("gives a flat series zero correlation", () => {
    expect(correlationMatrix([a, [0, 0, 0, 0, 0, 0]])[0]?.[1]).toBe(0);
  });

  it("rejects too few assets, short or uneven series", () => {
    expect(() => covarianceMatrix([a])).toThrow("2 assets");
    expect(() =>
      covarianceMatrix([
        [1, 2],
        [1, 2],
      ])
    ).toThrow("3 returns");
    expect(() => covarianceMatrix([a, [1, 2, 3]])).toThrow("same number");
  });

  it("computes portfolio variance as w'Σw", () => {
    const cov = covarianceMatrix([a, b]);
    expect(portfolioVariance(cov, [1, 0])).toBeCloseTo(
      cov[0]?.[0] as number,
      15
    );
  });
});

describe("efficient frontier", () => {
  it("returns a rising frontier whose ends bound the cloud", () => {
    const r = efficientFrontier([a, b, c], options);
    expect(r.samples).toBe(400);
    expect(r.minimumVariance.weights.reduce((x, y) => x + y, 0)).toBeCloseTo(1);
    expect(r.maximumSharpe.sharpe).toBeGreaterThanOrEqual(
      r.minimumVariance.sharpe
    );
    for (let i = 1; i < r.frontier.length; i += 1) {
      expect(r.frontier[i]?.annualReturn).toBeGreaterThan(
        r.frontier[i - 1]?.annualReturn as number
      );
    }
  });

  it("handles identical assets (zero volatility spread) and zero volatility", () => {
    const flat = [0, 0, 0, 0];
    const r = efficientFrontier([flat, flat], { ...options, samples: 10 });
    expect(r.minimumVariance.sharpe).toBe(0);
    expect(r.frontier).toHaveLength(1);
  });

  it("rejects too few samples", () => {
    expect(() => efficientFrontier([a, b], { ...options, samples: 5 })).toThrow(
      "samples"
    );
    expect(() =>
      efficientFrontier([a, b], { ...options, samples: 10.5 })
    ).toThrow("samples");
    expect(() =>
      efficientFrontier([a, b], { ...options, samples: 20_001 })
    ).toThrow("20000");
  });
});

describe("risk parity", () => {
  it("equalises risk contributions", () => {
    const r = riskParity([a, b, c]);
    expect(r.inverseVolatility.reduce((x, y) => x + y, 0)).toBeCloseTo(1);
    for (const share of r.riskContributions)
      expect(share).toBeCloseTo(1 / 3, 6);
    expect(r.iterations).toBeGreaterThan(0);
  });

  it("stops at once when inverse volatility is already equal risk", () => {
    expect(riskParity([a, a.map((x) => x * 2)]).iterations).toBe(0);
  });

  it("converges when an asset hedges the others", () => {
    const r = riskParity([a, b, c]);
    expect(Math.min(...r.equalRiskContribution)).toBeGreaterThan(0);
    for (const share of r.riskContributions)
      expect(share).toBeCloseTo(1 / 3, 6);
  });

  it("throws when the sweep budget runs out", () => {
    expect(() => riskParity([a, b, c], 0)).toThrow("did not converge");
    expect(() => riskParity([a, b, c], -1)).toThrow("did not converge");
    expect(() => riskParity([a, b, c], 2.5)).toThrow("did not converge");
  });

  it("rejects a flat asset", () => {
    expect(() => riskParity([a, [0, 0, 0, 0, 0, 0]])).toThrow("volatility > 0");
  });
});
