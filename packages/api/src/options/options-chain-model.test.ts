import { describe, expect, it } from "vitest";

import { OptionsChainOutputSchema } from "../contracts/options-chain.ts";
import type {
  OptionQuote,
  OptionsChainSnapshot,
  OptionsQuoteSnapshot,
} from "../server/options-chain-source.ts";
import { priceCrr } from "./binomial-tree.ts";
import { mergeOptionsChain } from "./options-chain-merge.ts";
import { chainModelPrices, withModelPrices } from "./options-chain-model.ts";

const NOW = new Date("2026-11-04T16:00:00.000Z");
const EXPIRY = "2026-12-18";
const OFF = { message: "off in test", status: "off" } as const;
const STRIKES = Array.from({ length: 17 }, (_, index) => 80 + 2.5 * index);

// American prices at 30 % volatility.
const mid = (right: "call" | "put", strike: number, spot: number): number => {
  const tree = priceCrr(spot, strike, 44 / 365, 0.04, 0, 0.3, 200);
  return right === "call" ? tree.americanCall : tree.americanPut;
};
const yahooQuote = (right: "call" | "put", strike: number): OptionQuote => ({
  ask: mid(right, strike, 100) + 0.01,
  bid: mid(right, strike, 100) - 0.01,
  change: null,
  contractSymbol: `DEMO${right}${strike}`,
  inTheMoney: false,
  iv: 0.3,
  last: null,
  lastTradeAt: "2026-11-04T15:00:00.000Z",
  openInterest: 10,
  strike,
  volume: 1,
});
const yahoo: OptionsChainSnapshot = {
  calls: STRIKES.map((strike) => yahooQuote("call", strike)),
  currency: "USD",
  dividendYield: null,
  expiries: [EXPIRY],
  expiry: EXPIRY,
  puts: STRIKES.map((strike) => yahooQuote("put", strike)),
  quoteTime: "2026-11-04T15:45:00.000Z",
  spot: 100,
  symbol: "DEMO",
};
// Live quotes near the money, after the stock moved from 100 to 102.
const ibkr: OptionsQuoteSnapshot = {
  asOf: "2026-11-04T16:00:00.000Z",
  expiries: [EXPIRY],
  expiry: EXPIRY,
  quotes: STRIKES.filter((strike) => strike >= 87.5 && strike <= 115).flatMap(
    (strike) =>
      (["call", "put"] as const).map((right) => ({
        ask: mid(right, strike, 102) + 0.01,
        bid: mid(right, strike, 102) - 0.01,
        right,
        strike,
      }))
  ),
  spot: 102,
  warning: null,
};
const merged = (live: OptionsQuoteSnapshot | null) =>
  mergeOptionsChain(
    {
      ibkr: live === null ? OFF : { data: live, status: "ok" },
      nasdaq: OFF,
      quantdata: OFF,
      symbol: "DEMO",
      yahoo: { data: yahoo, status: "ok" },
    },
    EXPIRY,
    NOW
  );

describe("chain model prices", () => {
  it("adds a price and a gap to the contracts inside the smile", () => {
    const chain = merged(null);
    const priced = withModelPrices(chain, chainModelPrices(chain, yahoo, NOW));
    expect(OptionsChainOutputSchema.parse(priced)).toEqual(priced);
    const withModel = priced.rows.filter((row) => row.call?.model);
    expect(withModel).toHaveLength(STRIKES.length - 2);
    for (const { call, put } of withModel) {
      expect(Math.abs(call?.model?.gap ?? 9)).toBeLessThan(0.03);
      expect(Math.abs(put?.model?.gap ?? 9)).toBeLessThan(0.03);
    }
    // Nothing else changes, and the edge strikes stay without a model.
    expect(priced.rows[0]).toEqual(chain.rows[0]);
    expect({ ...priced.rows[5]?.call, model: undefined }).toEqual({
      ...chain.rows[5]?.call,
      model: undefined,
    });
  });

  it("never mixes live and delayed quotes in one smile", () => {
    const chain = merged(ibkr);
    const priced = withModelPrices(chain, chainModelPrices(chain, yahoo, NOW));
    const contracts = priced.rows.flatMap(({ call, put }) => [call, put]);
    for (const source of ["ibkr", "yahoo"] as const) {
      const gaps = contracts.flatMap((contract) =>
        contract?.sources.quote === source && contract.model
          ? [contract.model.gap ?? 9]
          : []
      );
      // The 2 dollar move between the two sources is not a gap in either of them.
      expect(gaps.length).toBeGreaterThan(5);
      for (const gap of gaps) expect(Math.abs(gap)).toBeLessThan(0.03);
    }
  });

  it("has no delayed prices without a Yahoo chain of this expiry", () => {
    const chain = merged(null);
    const none = { delayed: new Map(), live: new Map() };
    expect(chainModelPrices(chain, null, NOW)).toEqual(none);
    expect(
      chainModelPrices(chain, { ...yahoo, expiry: "2027-01-15" }, NOW)
    ).toEqual(none);
    expect(withModelPrices(chain, none)).toEqual(chain);
  });

  it("keeps an empty side empty", () => {
    const calls = { ...yahoo, puts: [] };
    const chain = mergeOptionsChain(
      {
        ibkr: OFF,
        nasdaq: OFF,
        quantdata: OFF,
        symbol: "DEMO",
        yahoo: { data: calls, status: "ok" },
      },
      EXPIRY,
      NOW
    );
    const priced = withModelPrices(chain, chainModelPrices(chain, calls, NOW));
    expect(priced.rows.every(({ put }) => put === null)).toBe(true);
  });
});
