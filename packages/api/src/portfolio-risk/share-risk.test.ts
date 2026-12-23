import { describe, expect, it } from "vitest";

import type {
  PortfolioMonitorOutput,
  PortfolioMonitorPosition,
} from "../contracts/portfolio-monitor.ts";
import {
  type PortfolioShareRisk,
  PortfolioShareRiskSchema,
} from "../contracts/portfolio-risk.ts";
import { position, snapshot } from "./portfolio-risk.test-support.ts";
import { buildShareRisk, shareRiskSymbols } from "./share-risk.ts";
import type { Dividend } from "./underlying-quote.ts";

// Fictional positions and prices only. Tuesday 10:00 New York; the third session after today is
// Monday 28 December (Friday is a holiday).
const now = new Date("2026-12-22T15:00:00.000Z");
const FAR = "20270319";

const option = (
  contract: string,
  quantity: number,
  mark: number | null,
  overrides: Partial<PortfolioMonitorPosition> = {}
): PortfolioMonitorPosition =>
  position({
    description: `AAA ${contract}`,
    id: contract,
    last: mark,
    marketValue: mark === null ? null : mark * quantity * 100,
    position: quantity,
    secType: "OPT",
    ...overrides,
  });

type Options = Readonly<{
  at?: Date;
  dividends?: readonly Dividend[];
  lastPrices?: ReadonlyMap<string, number>;
  price?: number | null;
  status?: Partial<PortfolioMonitorOutput["status"]>;
}>;

const check = (
  positions: readonly PortfolioMonitorPosition[],
  { at = now, dividends = [], lastPrices, price = 100, status }: Options = {}
): PortfolioShareRisk => {
  const base = snapshot(positions);
  const result = buildShareRisk({
    lastPrices: lastPrices ?? new Map(),
    now: at,
    quotes:
      price === null ? new Map() : new Map([["AAA", { dividends, price }]]),
    snapshot: {
      ...base,
      status: { ...base.status, dataAsOf: at.toISOString(), ...status },
    },
  });
  return PortfolioShareRiskSchema.parse(result);
};

const only = (result: PortfolioShareRisk) => {
  expect(result.rows).toHaveLength(1);
  return result.rows[0] as PortfolioShareRisk["rows"][number];
};

describe("early exercise of a short option", () => {
  it("is clear out of the money and with enough time value", () => {
    expect(only(check([option(`${FAR} 110 C`, -2, 3)]))).toEqual({
      contracts: 2,
      daysToExpiry: 87,
      expiry: "2027-03-19",
      extrinsic: 3,
      id: `${FAR} 110 C`,
      moneynessPct: -10,
      netSharesAtExpiry: null,
      nextDividend: null,
      price: 100,
      priceSource: "quote",
      reasons: ["No sign of early exercise at the IBKR mark."],
      right: "call",
      shares: -200,
      side: "short",
      status: "clear",
      strike: 110,
      underlying: "AAA",
    });
    expect(only(check([option(`${FAR} 90 C`, -1, 12)])).status).toBe("clear");
  });

  it("is high when no time value is left, for calls and puts", () => {
    const call = only(check([option(`${FAR} 90 C`, -1, 10.05)]));
    expect(call.status).toBe("high");
    expect(call.shares).toBe(-100);
    expect(call.reasons[0]).toContain("Time value $0.05");
    const put = only(check([option(`${FAR} 110 P`, -1, 9.9)]));
    expect(put.status).toBe("high");
    // A short put receives shares. A mark below intrinsic value has no time value.
    expect(put.shares).toBe(100);
    expect(put.extrinsic).toBeCloseTo(-0.1, 9);
    expect(put.reasons[0]).toContain("Time value $0.00");
  });

  it("is a watch while the bid can be below the intrinsic value", () => {
    const low = only(check([option(`${FAR} 90 C`, -1, 10.06)]));
    expect(low.status).toBe("watch");
    expect(low.reasons).toEqual([
      "Time value $0.06 per share at the mark: at the bid it can be gone.",
    ]);
    // 5% of the mark.
    expect(only(check([option(`${FAR} 90 C`, -1, 10.52)])).status).toBe(
      "watch"
    );
    expect(only(check([option(`${FAR} 90 C`, -1, 10.53)])).status).toBe(
      "clear"
    );
  });

  it("scales the time value limit with the strike", () => {
    const row = (mark: number) =>
      only(check([option(`${FAR} 400 C`, -1, mark)], { price: 500 })).status;
    expect(row(100.2)).toBe("high");
    expect(row(100.21)).toBe("watch");
  });

  it("does not list a long option far from expiry", () => {
    expect(check([option(`${FAR} 90 C`, 1, 10)]).rows).toEqual([]);
  });
});

describe("dividend check of a short call", () => {
  // The shortest gap is 91 days: the next ex-date can come from 2026-12-28 on (seven days early).
  const dividends = [
    { amount: 0.5, exDate: "2026-04-06" },
    { amount: 0.7, exDate: "2026-07-06" },
    { amount: 0.6, exDate: "2026-10-05" },
  ];
  const call = (
    mark: number,
    options: Parameters<typeof check>[1] = {},
    expiry = FAR
  ) => only(check([option(`${expiry} 90 C`, -1, mark)], options));

  it("is high when the dividend beats the time value within 14 days", () => {
    const row = call(10.7, { dividends });
    expect(row.status).toBe("high");
    expect(row.nextDividend).toEqual({
      amount: 0.7,
      earliestExDate: "2026-12-28",
    });
    expect(row.reasons).toEqual([
      "The next dividend (about $0.70, ex-date from 2026-12-28) is worth more than the time value $0.70.",
    ]);
  });

  it("is a watch when that date is further away", () => {
    const at = (time: string) =>
      call(10.7, { at: new Date(time), dividends }).status;
    expect(at("2026-12-14T15:00:00Z")).toBe("high");
    expect(at("2026-12-11T15:00:00Z")).toBe("watch");
  });

  it("is incomplete while a larger dividend than usual can beat the time value", () => {
    const row = call(10.71, { dividends });
    expect(row.status).toBe("incomplete");
    expect(row.reasons[0]).toContain("Check the announced dividend");
    // Clear from 1.5 times the largest dividend of two years on.
    expect(call(11.04, { dividends }).status).toBe("incomplete");
    const clear = call(11.06, { dividends });
    expect(clear.status).toBe("clear");
    expect(clear.nextDividend?.amount).toBe(0.7);
  });

  it("does not apply out of the money, to a put, or to a name that pays none", () => {
    expect(
      only(check([option(`${FAR} 110 C`, -1, 0.3)], { dividends })).status
    ).toBe("clear");
    const put = only(check([option(`${FAR} 110 P`, -1, 11)], { dividends }));
    expect(put.status).toBe("clear");
    expect(put.nextDividend).toBeNull();
    expect(call(10.7).status).toBe("clear");
  });

  it("counts an ex-date on the expiry day, but not after it", () => {
    // Expiry 2026-12-29 is one session after the expiry watch.
    const row = (last: string) =>
      call(
        10.7,
        {
          dividends: [
            { amount: 0.7, exDate: "2026-07-01" },
            { amount: 0.7, exDate: last },
          ],
        },
        "20261229"
      );
    // Gap 92 days, then 93 days: 2026-12-25 and 2026-12-27 at the earliest.
    expect(row("2026-10-01").status).toBe("high");
    expect(row("2026-10-02").status).toBe("high");
    const on = row("2026-10-03");
    expect(on.nextDividend?.earliestExDate).toBe("2026-12-29");
    expect(on.status).toBe("high");
    const after = row("2026-10-04");
    expect(after.nextDividend?.earliestExDate).toBe("2026-12-31");
    expect(after.status).toBe("clear");
  });

  it("is incomplete when the next date cannot be estimated", () => {
    const row = call(12, {
      dividends: [{ amount: 0.5, exDate: "2026-10-05" }],
    });
    expect(row.status).toBe("incomplete");
    expect(row.reasons[0]).toContain("cannot be estimated");
  });
});

describe("expiry", () => {
  const today = (contract: string, quantity = -1) =>
    check([option(`20261222 ${contract}`, quantity, 5.5)]).rows[0];

  it("is high today in the money or within 1% of the strike", () => {
    expect(today("95 C")?.status).toBe("high");
    expect(today("95 C")?.reasons[0]).toBe(
      "Expires today, in the money: it is exercised automatically."
    );
    expect(today("101 C")?.status).toBe("high");
    expect(today("101 C")?.reasons[0]).toBe(
      "Expires today, within 1% of the strike: the last price decides if it is exercised."
    );
  });

  it("is never clear on expiry day, for short and long options", () => {
    for (const quantity of [-1, 1]) {
      const row = today("101.1 C", quantity);
      expect(row?.status).toBe("watch");
      expect(row?.reasons[0]).toBe("Expires today, 1.1% out of the money.");
      expect(today("130 C", quantity)?.status).toBe("watch");
    }
  });

  it("is a watch up to the third session after today, within 5% of the money", () => {
    const row = (contract: string, quantity = -1) =>
      check([option(contract, quantity, 6)]).rows[0];
    expect(row("20261228 95 C")?.reasons).toEqual([
      "Expires within 3 sessions, in the money.",
    ]);
    expect(row("20261228 95 C")?.status).toBe("watch");
    expect(row("20261228 105 C", 1)?.status).toBe("watch");
    expect(row("20261229 95 C")?.status).toBe("clear");
    expect(row("20261229 95 C", 1)).toBeUndefined();
    // Further away a short option keeps its row and says how far, a long one needs no row.
    expect(row("20261228 105.3 C")).toMatchObject({
      reasons: ["Expires within 3 sessions, 5.3% out of the money."],
      status: "clear",
    });
    expect(row("20261228 105.3 C", 1)).toBeUndefined();
    // The distance is a share of the strike: 4.9% here, but 5.2% of the price.
    const near = check([option("20261228 100 C", -1, 1)], { price: 95.1 });
    expect(only(near).status).toBe("watch");
  });

  it("adds up the shares of a spread at expiry", () => {
    const spread = (price: number) =>
      check(
        [
          option("20261222 90 C", 2, Math.max(0, price - 90) + 0.05),
          option("20261222 95 C", -2, Math.max(0, price - 95) + 0.05),
        ],
        { price }
      );
    const net = (price: number) =>
      spread(price).rows.map((row) => row.netSharesAtExpiry);
    const both = spread(100);
    expect(both.rows.map((row) => [row.side, row.shares])).toEqual([
      ["long", 200],
      ["short", -200],
    ]);
    expect(net(100)).toEqual([0, 0]);
    // Between the strikes only the long call is exercised.
    expect(net(92.5)).toEqual([200, 200]);
    // Below both strikes nothing is exercised.
    expect(net(85)).toEqual([0, 0]);
    // Near a strike the result is open.
    expect(net(94.1)).toEqual([null, null]);
  });

  it("leaves the later leg of a calendar out of the sum", () => {
    const rows = check([
      option("20261222 95 C", -1, 5.05),
      option(`${FAR} 95 C`, 1, 9),
    ]);
    expect(only(rows).netSharesAtExpiry).toBe(-100);
  });

  it("does not add up the shares with old data", () => {
    const expiring = [option("20261222 104 C", -1, 1)];
    const old = check(expiring, {
      lastPrices: new Map([["AAA", 100]]),
      price: null,
    });
    expect(only(old).netSharesAtExpiry).toBeNull();
    const off = check(expiring, { status: { connected: false } });
    expect(only(off).netSharesAtExpiry).toBeNull();
    expect(only(check(expiring)).netSharesAtExpiry).toBe(0);
  });

  it("does not add up the shares when a leg cannot be read", () => {
    const rows = check([
      option("20261222 90 C", -1, 10),
      option("20261222 95 C", 1, 5, { description: "no contract" }),
    ]);
    expect(rows.notChecked).toEqual(["AAA"]);
    expect(only(rows).netSharesAtExpiry).toBeNull();
  });

  it("asks for the exercise result after the close and on later days", () => {
    const at = new Date("2026-12-22T21:00:00Z");
    const high = only(check([option("20261222 95 C", -1, 5)], { at }));
    expect(high.status).toBe("high");
    expect(high.reasons).toEqual([
      "Expired in the money. IBKR still lists it: check the exercise result there.",
    ]);
    const saturday = new Date("2026-12-19T17:00:00Z");
    const out = only(
      check([option("20261218 120 C", -1, 0.01)], { at: saturday })
    );
    expect(out.status).toBe("incomplete");
    expect(out.daysToExpiry).toBe(0);
    expect(out.reasons).toEqual([
      "Expired 20.0% out of the money. IBKR still lists it: check the exercise result there.",
    ]);
  });

  it("uses the 13:00 close of an early close", () => {
    const row = (time: string) =>
      only(
        check([option("20261224 95 C", -1, 5.5)], {
          at: new Date(`2026-12-24T${time}Z`),
        })
      ).reasons[0];
    expect(row("17:59:00")).toContain("Expires today");
    expect(row("18:00:00")).toContain("Expired");
  });
});

describe("missing or old data is never clear", () => {
  const safe = option(`${FAR} 110 C`, -1, 3);

  it("without any price", () => {
    const row = only(check([safe], { price: null }));
    expect(row.status).toBe("incomplete");
    expect(row).toMatchObject({
      extrinsic: null,
      moneynessPct: null,
      price: null,
      priceSource: null,
    });
    expect(row.reasons).toEqual(["No price for AAA: nothing checked."]);
    const expiring = only(
      check([option("20261222 110 C", -1, 3)], { price: null })
    );
    expect(expiring.netSharesAtExpiry).toBeNull();
  });

  it("with the last known price only", () => {
    const lastPrices = new Map([["AAA", 100]]);
    const row = only(check([safe], { lastPrices, price: null }));
    expect(row.status).toBe("incomplete");
    expect(row.priceSource).toBe("last-known");
    const call = only(
      check([option(`${FAR} 90 C`, -1, 12)], { lastPrices, price: null })
    );
    expect(call.reasons).toEqual([
      "Dividends not loaded: dividend check not done.",
      "No current quote for AAA: the last known price can be old.",
    ]);
  });

  it("in the money without a mark, also when another check already warns", () => {
    const row = only(check([option(`${FAR} 90 C`, -1, null)]));
    expect(row.status).toBe("incomplete");
    expect(row.extrinsic).toBeNull();
    const watch = only(check([option("20261228 90 C", -1, null)]));
    expect(watch.status).toBe("watch");
    expect(watch.reasons.join(" ")).toContain("No option mark");
  });

  it("when IBKR is not connected or its data is old", () => {
    const off = check([safe], { status: { connected: false } });
    expect(off.feedProblem).toContain("not connected");
    expect(only(off).status).toBe("incomplete");
    // An account mismatch withholds every position; the section still says so.
    const none = check([], { status: { connected: false, dataAsOf: null } });
    expect(none.rows).toEqual([]);
    expect(none.feedProblem).not.toBeNull();
    const old = check([safe], {
      status: { dataAsOf: "2026-12-22T14:54:59.000Z" },
    });
    expect(old.feedProblem).toContain("2026-12-22T14:54:59.000Z");
    expect(
      check([safe], { status: { dataAsOf: "2026-12-22T14:55:00.000Z" } })
        .feedProblem
    ).toBeNull();
  });

  it("for an adjusted contract", () => {
    const row = only(
      check([option(`${FAR} 110 C`, -1, 3, { marketValue: -450 })])
    );
    expect(row.status).toBe("incomplete");
    expect(row.shares).toBeNull();
    expect(row.reasons).toEqual([
      "IBKR values do not show 100 shares per contract: no value sent, or an adjusted contract.",
    ]);
    const expiring = check([
      option("20261222 95 C", -1, 5, { marketValue: -750 }),
    ]);
    expect(only(expiring).netSharesAtExpiry).toBeNull();
  });

  it("without the values that prove 100 shares per contract", () => {
    for (const values of [{ last: null }, { marketValue: null }]) {
      const row = only(check([option(`${FAR} 110 C`, -1, 3, values)]));
      expect(row.status).toBe("incomplete");
      expect(row.shares).toBeNull();
    }
  });

  it("when the mark does not fit the price", () => {
    // A strike from before a 1:10 reverse split: 5 against a share price of 40.
    const row = only(check([option(`${FAR} 5 P`, -1, 1)], { price: 40 }));
    expect(row.status).toBe("incomplete");
    expect(row.reasons[0]).toContain("does not fit the price");
    // The same contract as a call: a mark far below the intrinsic value of 35.
    const call = only(check([option("20261224 5 C", -1, 0.1)], { price: 40 }));
    expect(call.netSharesAtExpiry).toBeNull();
    expect(call.reasons.join(" ")).toContain("does not fit the price");
    // $0.50 below the intrinsic value is still a normal mark.
    const usual = only(check([option("20261224 95 C", -1, 4.5)]));
    expect(usual.netSharesAtExpiry).toBe(-100);
    const spread = check(
      [option("20261222 5 P", -1, 1), option("20261222 4 P", 1, 0.1)],
      { price: 40 }
    );
    expect(spread.rows.map((leg) => leg.netSharesAtExpiry)).toEqual([
      null,
      null,
    ]);
  });
});

describe("which positions are checked", () => {
  it("counts every option it does not check", () => {
    const result = check([
      option("20261222 6000 C", -1, 5, { symbol: "SPX" }),
      option("20261222 6000 C", 1, 5, { symbol: "XSP" }),
      option(`${FAR} 95 C`, -1, 5, { description: "no contract" }),
      option("20269999 95 C", -1, 5),
      option(`${FAR} 95 C`, -1, 5, { secType: "FOP" }),
      option(`${FAR} 95 C`, 1, 5, { secType: "FOP" }),
      option(`${FAR} 95 C`, 0, 5),
      position(),
    ]);
    expect(result).toEqual({
      cashSettled: 2,
      feedProblem: null,
      notChecked: ["AAA", "AAA", "AAA", "AAA"],
      rows: [],
    });
  });

  it("asks for quotes of short and expiring fund and stock options only", () => {
    const named = (symbol: string, contract: string, quantity: number) =>
      option(contract, quantity, 5, { symbol });
    expect(
      shareRiskSymbols(
        snapshot([
          named("SPY", `${FAR} 95 C`, -1),
          named("SPY", `${FAR} 90 C`, -1),
          named("IWM", "20261222 95 C", 1),
          named("QQQ", `${FAR} 95 C`, 1),
          named("SPX", "20261222 95 C", -1),
          named("VIXY", `${FAR} 95 P`, -1),
          position(),
        ]),
        now
      )
    ).toEqual(["SPY", "IWM", "VIXY"]);
  });

  it("sorts the worst first, then by expiry, name and strike", () => {
    const result = check([
      option(`${FAR} 120 C`, -1, 3),
      option(`${FAR} 110 C`, -1, 3),
      option("20270115 110 C", -1, 3),
      option(`${FAR} 90 C`, -1, 10),
    ]);
    expect(result.rows.map((row) => row.id)).toEqual([
      `${FAR} 90 C`,
      "20270115 110 C",
      `${FAR} 110 C`,
      `${FAR} 120 C`,
    ]);
  });
});
