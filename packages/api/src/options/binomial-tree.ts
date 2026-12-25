// Cox-Ross-Rubinstein binomial tree for European and American calls and puts with a continuous
// dividend yield. Pure math, no I/O. Used by the option model gap (option-model-gap.ts) and the
// Quant lab calculator (apps/web roadmap-pricing.ts).

import { at } from "../quant-lab/quant-arrays.ts";

/** Up and down factor, up probability and one-step discount of the tree. */
export const crrParams = (
  years: number,
  rate: number,
  dividendYield: number,
  volatility: number,
  steps: number
) => {
  const dt = years / steps;
  const u = Math.exp(volatility * Math.sqrt(dt));
  const d = 1 / u;
  const p = (Math.exp((rate - dividendYield) * dt) - d) / (u - d);
  return { d, disc: Math.exp(-rate * dt), p, u };
};

/** The four option values at the root; `captureDepth` also keeps the call values of the first steps. */
export const priceCrr = (
  spot: number,
  strike: number,
  years: number,
  rate: number,
  dividendYield: number,
  volatility: number,
  steps: number,
  captureDepth = 0
) => {
  const { u, d, p, disc } = crrParams(
    years,
    rate,
    dividendYield,
    volatility,
    steps
  );
  if (!(p > 0 && p < 1)) {
    throw new RangeError(
      "Risk-neutral probability left (0, 1); increase steps or volatility."
    );
  }

  // Spot after k net up moves is prices[k + steps]: the nodes of every step share these values.
  const prices = Array.from(
    { length: 2 * steps + 1 },
    (_, index) => spot * u ** (index - steps)
  );
  const euroCalls: number[] = [];
  const euroPuts: number[] = [];
  const amerCalls: number[] = [];
  const amerPuts: number[] = [];
  const capturedLevels = new Map<number, readonly number[]>();
  for (let j = 0; j <= steps; j += 1) {
    const s = at(prices, 2 * j);
    const c = Math.max(0, s - strike);
    const put = Math.max(0, strike - s);
    euroCalls.push(c);
    euroPuts.push(put);
    amerCalls.push(c);
    amerPuts.push(put);
  }
  if (steps <= captureDepth) {
    capturedLevels.set(steps, euroCalls.slice(0, steps + 1));
  }
  for (let step = steps - 1; step >= 0; step -= 1) {
    for (let j = 0; j <= step; j += 1) {
      const s = at(prices, 2 * j - step + steps);
      const ec = disc * (p * at(euroCalls, j + 1) + (1 - p) * at(euroCalls, j));
      const ep = disc * (p * at(euroPuts, j + 1) + (1 - p) * at(euroPuts, j));
      const ac = Math.max(
        Math.max(0, s - strike),
        disc * (p * at(amerCalls, j + 1) + (1 - p) * at(amerCalls, j))
      );
      const ap = Math.max(
        Math.max(0, strike - s),
        disc * (p * at(amerPuts, j + 1) + (1 - p) * at(amerPuts, j))
      );
      euroCalls[j] = ec;
      euroPuts[j] = ep;
      amerCalls[j] = ac;
      amerPuts[j] = ap;
    }
    if (step <= captureDepth) {
      capturedLevels.set(step, euroCalls.slice(0, step + 1));
    }
  }
  return {
    americanCall: at(amerCalls, 0),
    americanPut: at(amerPuts, 0),
    capturedLevels,
    downFactor: d,
    europeanCall: at(euroCalls, 0),
    europeanPut: at(euroPuts, 0),
    riskNeutralProbability: p,
    upFactor: u,
  };
};
