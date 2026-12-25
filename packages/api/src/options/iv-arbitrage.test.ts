import { describe, expect, it } from "vitest";

import { VolatilitySectionSchema } from "../contracts/options-analytics.ts";
import {
  type ArbitrageCheck,
  checkArbitrage,
  screenedVolatility,
} from "../server/iv-arbitrage.ts";
import type { ChainRow } from "../server/options-analytics-engine.ts";

const TODAY = "2026-10-22";
const DAY_MS = 86_400_000;
const expiryIn = (days: number): string =>
  new Date(Date.parse(TODAY) + days * DAY_MS).toISOString().slice(0, 10);

type Surface = Readonly<{
  spot: number;
  step: number;
  days: readonly number[];
  // ATM IV by years to expiry.
  atm: (years: number) => number;
  rho: number;
  eta: number;
  // Rate less dividend yield: the check does not know it.
  carry: number;
}>;

/**
 * An SSVI surface (Gatheral and Jacquier 2014), which has no static arbitrage, around the
 * forward; IVs are rounded to 0.1 IV points like the provider's.
 */
const cleanChain = (surface: Surface): ChainRow[] => {
  const { spot, step, days, atm, rho, eta, carry } = surface;
  const rows: ChainRow[] = [];
  for (const day of days) {
    const years = day / 365;
    const forward = spot * Math.exp(carry * years);
    const theta = atm(years) ** 2 * years;
    const phi = eta / Math.sqrt(theta * (1 + theta));
    for (
      let strike = Math.ceil((spot * 0.5) / step) * step;
      strike <= spot * 1.5;
      strike += step
    ) {
      const k = phi * Math.log(strike / forward);
      const variance =
        (theta / 2) * (1 + rho * k + Math.sqrt((k + rho) ** 2 + 1 - rho * rho));
      const iv = Math.round(Math.sqrt(variance / years) * 1000) / 1000;
      for (const right of ["call", "put"] as const)
        rows.push({ delta: null, expiry: expiryIn(day), iv, right, strike });
    }
  }
  return rows;
};

const STOCK: Surface = {
  atm: () => 0.3,
  carry: 0.03,
  days: [4, 11, 18, 32, 60, 120],
  eta: 1,
  rho: -0.4,
  spot: 100,
  step: 2.5,
};

type Contract = Readonly<{
  day: number;
  right: ChainRow["right"];
  strike: number;
}>;

/** The chain with the IV of some contracts moved. */
const moved = (
  rows: readonly ChainRow[],
  contracts: readonly Contract[],
  by: number
): ChainRow[] =>
  rows.map((row) =>
    row.iv !== null &&
    contracts.some(
      ({ day, right, strike }) =>
        row.expiry === expiryIn(day) &&
        row.right === right &&
        row.strike === strike
    )
      ? { ...row, iv: row.iv + by }
      : row
  );

const flagged = ({ flags }: ArbitrageCheck): string[] =>
  flags.map(
    ({ limit, row }) => `${limit} ${row.expiry} ${row.right} ${row.strike}`
  );

const check = (rows: readonly ChainRow[], spot = 100): string[] =>
  flagged(checkArbitrage(rows, spot, TODAY));

describe("arbitrage check of an IV chain", () => {
  it.each<[string, Surface]>([
    ["a stock", STOCK],
    [
      "an index with a steep skew and dense strikes",
      {
        ...STOCK,
        atm: () => 0.15,
        days: [1, 2, 3, 4, 7, 11, 32, 180, 365, 730],
        rho: -0.7,
        spot: 700,
        step: 1,
      },
    ],
    [
      "an inverted term structure before an event",
      { ...STOCK, atm: (years) => Math.sqrt(0.0025 / years + 0.09) },
    ],
    ["a dividend payer", { ...STOCK, atm: () => 0.18, carry: -0.03 }],
    [
      "a high-volatility stock",
      { ...STOCK, atm: () => 1.2, eta: 0.8, rho: 0.2, spot: 20, step: 0.5 },
    ],
  ])("flags nothing on a clean surface of %s", (_name, surface) => {
    const result = checkArbitrage(cleanChain(surface), surface.spot, TODAY);
    expect(result.checked).toBeGreaterThan(200);
    expect(flagged(result)).toEqual([]);
  });

  it("flags only the wrong quote of a smile, too high or too low", () => {
    const rows = cleanChain(STOCK);
    const put: Contract = { day: 32, right: "put", strike: 90 };
    const expected = [`butterfly ${expiryIn(32)} put 90`];
    expect(check(moved(rows, [put], 0.08))).toEqual(expected);
    expect(check(moved(rows, [put], -0.08))).toEqual(expected);
    // The amount beyond the limit is in dollars per share.
    const [flag] = checkArbitrage(moved(rows, [put], 0.08), 100, TODAY).flags;
    expect(flag?.excess).toBeGreaterThan(0.2);
    expect(flag?.excess).toBeLessThan(1);
  });

  it("accepts a break of less than one IV point or one cent", () => {
    // Strikes $1 apart: a move of 0.6 IV points already bends the price curve.
    const dense = cleanChain({ ...STOCK, days: [60], step: 1 });
    const call: Contract = { day: 60, right: "call", strike: 105 };
    expect(check(moved(dense, [call], 0.006))).toEqual([]);
    expect(check(moved(dense, [call], 0.02))).toEqual([
      `butterfly ${expiryIn(60)} call 105`,
    ]);
    // Three points on a contract worth less than a cent.
    const far: Contract = { day: 4, right: "put", strike: 80 };
    const near = cleanChain(STOCK);
    expect(check(moved(near, [far], 0.03))).toEqual([]);
    return expect(check(moved(near, [far], 0.6))).toEqual([
      `butterfly ${expiryIn(4)} put 80`,
    ]);
  });

  it("flags a long run of wrong quotes, not the good ones around it", () => {
    const rows = cleanChain({ ...STOCK, days: [30], spot: 130, step: 1 });
    const run = Array.from(
      { length: 14 },
      (_, index): Contract => ({ day: 30, right: "put", strike: 100 + index })
    );
    return expect(check(moved(rows, run, 0.3), 130)).toEqual(
      run.map(({ strike }) => `butterfly ${expiryIn(30)} put ${strike}`)
    );
  });

  it("flags two wrong neighbours", () => {
    const pair: Contract[] = [
      { day: 32, right: "call", strike: 107.5 },
      { day: 32, right: "call", strike: 110 },
    ];
    expect(check(moved(cleanChain(STOCK), pair, 0.15)).sort()).toEqual([
      `butterfly ${expiryIn(32)} call 107.5`,
      `butterfly ${expiryIn(32)} call 110`,
    ]);
  });

  it("flags a wrong quote at each end of the strikes", () => {
    const near = cleanChain(STOCK).filter(
      (row) => row.strike >= 85 && row.strike <= 115
    );
    const high: Contract = { day: 32, right: "call", strike: 115 };
    const low: Contract = { day: 32, right: "put", strike: 85 };
    expect(check(moved(near, [high], 0.2))).toEqual([
      `butterfly ${expiryIn(32)} call 115`,
    ]);
    expect(check(moved(near, [low], 0.2))).toEqual([
      `butterfly ${expiryIn(32)} put 85`,
    ]);
    // Too low at the end: the last two strikes repair the break equally; the outer one goes.
    expect(check(moved(near, [low], -0.1))).toEqual([
      `butterfly ${expiryIn(32)} put 85`,
    ]);
  });

  // Strikes so far apart that a wrong IV does not bend the price curve.
  const sparse = (ivs: Readonly<Record<number, readonly number[]>>) =>
    Object.entries(ivs).flatMap(([day, row]) =>
      row.map(
        (iv, index): ChainRow => ({
          delta: null,
          expiry: expiryIn(Number(day)),
          iv,
          right: "call",
          strike: 100 + index * 10,
        })
      )
    );

  it("flags the calendar quote that leaves the line of its own smile", () => {
    // Variance x time at 110: 0.5^2 x 30 is above 0.3^2 x 60; only the first is off its smile.
    expect(
      check(sparse({ 30: [0.3, 0.45, 0.3], 60: [0.3, 0.3, 0.3] }))
    ).toEqual([`calendar ${expiryIn(30)} call 110`]);
    expect(
      check(sparse({ 30: [0.3, 0.3, 0.3], 60: [0.3, 0.19, 0.3] }))
    ).toEqual([`calendar ${expiryIn(60)} call 110`]);
    // At the ends of the strikes the line runs through the next two.
    expect(
      check(sparse({ 30: [0.3, 0.3, 0.3], 60: [0.3, 0.3, 0.19] }))
    ).toEqual([`calendar ${expiryIn(60)} call 120`]);
    expect(check(sparse({ 30: [0.3, 0.3, 0.3], 60: [0.2, 0.3, 0.3] }))).toEqual(
      [`calendar ${expiryIn(60)} call 100`]
    );
  });

  it("flags both calendar quotes when the smiles cannot tell which is wrong", () => {
    expect(check(sparse({ 30: [0.3], 60: [0.15] })).sort()).toEqual([
      `calendar ${expiryIn(30)} call 100`,
      `calendar ${expiryIn(60)} call 100`,
    ]);
    // A third expiry settles it: the high one also breaks the limit with the last.
    expect(
      check(sparse({ 30: [0.3], 60: [0.6], 90: [0.3], 120: [0.3] }))
    ).toEqual([`calendar ${expiryIn(60)} call 100`]);
  });

  it("flags both calendar quotes when one of them has no smile to compare with", () => {
    const later = sparse({ 60: [0.3, 0.28, 0.285] });
    expect(check([...sparse({ 30: [0.6] }), ...later]).sort()).toEqual([
      `calendar ${expiryIn(30)} call 100`,
      `calendar ${expiryIn(60)} call 100`,
    ]);
    // Every contract is less than one IV point off its smile: the smiles do not tell.
    return expect(
      check(sparse({ 30: [0.3, 0.3, 0.3], 60: [0.18, 0.182, 0.18] })).sort()
    ).toEqual(
      [30, 60].flatMap((day) =>
        [100, 110, 120].map(
          (strike) => `calendar ${expiryIn(day)} call ${strike}`
        )
      )
    );
  });

  it("flags two expiries against two when the smiles do not tell", () => {
    const flat = (iv: number): number[] => [iv, iv, iv];
    const days = {
      30: flat(0.6),
      40: flat(0.6),
      90: flat(0.2),
      120: flat(0.2),
    };
    expect(check(sparse(days))).toHaveLength(12);
    // The smiles tell when one side leaves its own line.
    const bent = [0.28, 0.4, 0.28];
    expect(check(sparse({ ...days, 30: bent, 40: bent }))).toEqual([
      `calendar ${expiryIn(30)} call 110`,
      `calendar ${expiryIn(40)} call 110`,
    ]);
    // Three expiries that all contradict each other: none can be trusted, also next to good ones.
    const three = { 30: flat(0.9), 60: flat(0.4), 90: flat(0.2) };
    const expected = [30, 60, 90].flatMap((day) =>
      [100, 110, 120].map(
        (strike) => `calendar ${expiryIn(day)} call ${strike}`
      )
    );
    expect(check(sparse(three)).sort()).toEqual(expected);
    expect(
      check(sparse({ ...three, 200: flat(0.4), 300: flat(0.4) })).sort()
    ).toEqual(expected);
    // Three against two: the majority stands, and two breaks that share no expiry stay apart.
    return expect(
      check(
        sparse({
          30: [0.6],
          40: [0.6],
          90: [0.2],
          120: [0.2],
          150: [0.2],
          700: [0.5],
          730: [0.9],
          740: [0.5],
          750: [0.5],
        })
      )
    ).toEqual([30, 40, 730].map((day) => `calendar ${expiryIn(day)} call 100`));
  });

  it("checks in-the-money contracts that a view can show", () => {
    // Two years at 55 %: the -40 delta put is 10 % in the money.
    const long = cleanChain({
      ...STOCK,
      atm: () => 0.55,
      days: [730],
      spot: 400,
      step: 10,
    }).map((row) => ({
      ...row,
      delta: row.right === "put" && row.strike === 440 ? -0.4 : null,
    }));
    expect(
      check(moved(long, [{ day: 730, right: "put", strike: 440 }], 0.35), 400)
    ).toEqual([`butterfly ${expiryIn(730)} put 440`]);
    // The strike next to spot, 11 % in the money.
    const cheap = [1, 2, 2.5, 3].map(
      (strike): ChainRow => ({
        delta: null,
        expiry: expiryIn(30),
        iv: strike === 2.5 ? 1.8 : 0.7,
        right: "put",
        strike,
      })
    );
    return expect(check(cheap, 2.25)).toEqual([
      `butterfly ${expiryIn(30)} put 2.5`,
    ]);
  });

  it("reads one row per contract", () => {
    const rows = cleanChain(STOCK);
    const twice = rows.flatMap((row) => [row, { ...row }]);
    twice.sort(
      (a, b) =>
        a.expiry.localeCompare(b.expiry) ||
        a.strike - b.strike ||
        a.right.localeCompare(b.right)
    );
    return expect(checkArbitrage(twice, 100, TODAY)).toEqual(
      checkArbitrage(rows, 100, TODAY)
    );
  });

  it("does not check the expiry day, contracts deep in the money or rows without IV", () => {
    const row = (day: number, strike: number, iv: number | null): ChainRow => ({
      delta: null,
      expiry: expiryIn(day),
      iv,
      right: "call",
      strike,
    });
    const smile = [row(0, 100, 0.3), row(0, 105, 0.9), row(0, 110, 0.3)];
    expect(checkArbitrage(smile, 100, TODAY)).toEqual({
      checked: 0,
      flags: [],
    });
    // Compared: 95, 100 and 110. The 80 call is deep in the money and 105 has no IV.
    const chain = [80, 95, 100, 105, 110].map((strike) =>
      row(30, strike, strike === 80 ? 4 : strike === 105 ? null : 0.3)
    );
    expect(checkArbitrage(chain, 100, TODAY)).toEqual({
      checked: 3,
      flags: [],
    });
    // A contract with nothing to compare it with does not count.
    expect(checkArbitrage([row(30, 100, 3)], 100, TODAY).checked).toBe(0);
    const later = cleanChain(STOCK);
    expect(checkArbitrage(later, null, TODAY).checked).toBe(0);
    return expect(checkArbitrage(later, 0, TODAY).checked).toBe(0);
  });

  it("removes rows until both limits hold on a chain with many wrong quotes", () => {
    const rows = cleanChain(STOCK).map((row, index) =>
      row.iv !== null && index % 7 === 0
        ? { ...row, iv: row.iv * (index % 2 === 0 ? 1.6 : 0.6) }
        : row
    );
    const { flags } = checkArbitrage(rows, 100, TODAY);
    expect(flags.length).toBeGreaterThan(20);
    const bad = new Set<ChainRow>(flags.map((flag) => flag.row));
    expect(check(rows.filter((row) => !bad.has(row)))).toEqual([]);
  });
});

describe("IV views without the flagged contracts", () => {
  const withDelta = (rows: readonly ChainRow[]): ChainRow[] =>
    rows.map((row) => ({
      ...row,
      delta:
        row.right === "put"
          ? -Math.max(0.01, Math.min(0.99, 0.5 - (100 - row.strike) / 40))
          : Math.max(0.01, Math.min(0.99, 0.5 - (row.strike - 100) / 40)),
    }));
  const DAY = 32;
  const EXPIRY = expiryIn(DAY);
  const base = withDelta(cleanChain({ ...STOCK, days: [DAY], step: 1 }));

  it("shows the next clean contract instead of a flagged one", () => {
    const clean = screenedVolatility(base, 100, TODAY);
    const views = screenedVolatility(
      moved(base, [{ day: DAY, right: "put", strike: 90 }], 0.3),
      100,
      TODAY
    );
    expect(views.arbitrage).toMatchObject({
      flagged: [
        { expiry: EXPIRY, limit: "butterfly", right: "put", strike: 90 },
      ],
      flaggedCount: 1,
      hiddenSkew: [],
      hiddenSurface: [],
    });
    // Strike 89 or 91 replaces strike 90: within 2.5 % of the 90 % target.
    const before = clean.surface.rows[0]?.ivs[1] ?? 0;
    const after = views.surface.rows[0]?.ivs[1] ?? 0;
    expect(Math.abs(after - before)).toBeLessThan(0.02);
    const point = (section: typeof views) =>
      section.skew.find((item) => item.target === -25);
    expect(point(clean)?.delta).toBe(-25);
    expect(point(views)?.delta).toBe(-22);
    return expect(point(views)?.iv).toBeLessThan(0.45);
  });

  it("lists the cells that have no clean contract", () => {
    const strikes = new Set([85, 90, 100, 110]);
    const thin = base.filter(
      (row) =>
        strikes.has(row.strike) && !(row.right === "call" && row.strike < 100)
    );
    const views = screenedVolatility(
      moved(thin, [{ day: DAY, right: "put", strike: 90 }], 0.3).map((row) =>
        row.strike === 85 ? { ...row, delta: null } : row
      ),
      100,
      TODAY
    );
    expect(views.arbitrage.flaggedCount).toBe(1);
    expect(views.arbitrage.hiddenSurface).toEqual([
      { expiry: EXPIRY, moneyness: 0.9 },
    ]);
    expect(views.surface.rows[0]?.ivs[1]).toBeNull();
    expect(views.arbitrage.hiddenSkew).toEqual([
      { expiry: EXPIRY, target: -25 },
    ]);
    return expect(
      views.skew.find((item) => item.target === -25)
    ).toBeUndefined();
  });

  it("keeps a wrong ATM quote out of the term structure", () => {
    const wrong = moved(
      base,
      [
        { day: DAY, right: "call", strike: 100 },
        { day: DAY, right: "put", strike: 100 },
      ],
      0.4
    );
    const views = screenedVolatility(wrong, 100, TODAY);
    expect(views.arbitrage.flaggedCount).toBe(2);
    return expect(views.termStructure[0]?.atmIv).toBeLessThan(0.33);
  });

  it("keeps the row of an expiry whose contracts are all flagged", () => {
    const row = (day: number, iv: number): ChainRow => ({
      delta: 0.5,
      expiry: expiryIn(day),
      iv,
      right: "call",
      strike: 100,
    });
    const views = screenedVolatility([row(30, 0.3), row(60, 0.15)], 100, TODAY);
    expect(views.surface.rows).toEqual(
      [30, 60].map((dte) => ({
        dte,
        expiry: expiryIn(dte),
        ivs: [null, null, null, null, null, null, null],
      }))
    );
    expect(views.arbitrage.hiddenSurface).toHaveLength(2);
    expect(views.termStructure).toEqual([]);
    return expect(views.arbitrage.hiddenTerm).toEqual(
      [30, 60].map((dte) => ({ dte, expiry: expiryIn(dte) }))
    );
  });

  it("does not take a far strike for a flagged ATM contract", () => {
    const row = (
      day: number,
      right: ChainRow["right"],
      strike: number,
      iv: number
    ): ChainRow => ({ delta: null, expiry: expiryIn(day), iv, right, strike });
    const views = screenedVolatility(
      [
        row(30, "put", 60, 0.9),
        row(30, "call", 100, 0.6),
        row(60, "call", 100, 0.3),
        row(90, "put", 60, 0.7),
      ],
      100,
      TODAY
    );
    expect(views.arbitrage.hiddenTerm.map(({ dte }) => dte)).toEqual([30, 60]);
    // Without a flag the nearest strike stands, as before the check.
    return expect(views.termStructure).toEqual([
      { atmIv: 0.7, dte: 90, expiry: expiryIn(90) },
    ]);
  });

  it("does not take a far contract that has the same IV as the flagged one", () => {
    const rows = [30, 60].flatMap((day) =>
      [90, 95, 100, 105].map(
        (strike): ChainRow => ({
          delta: null,
          expiry: expiryIn(day),
          iv: day === 30 ? 0.9 : 0.4,
          right: "call",
          strike,
        })
      )
    );
    const views = screenedVolatility(rows, 100, TODAY);
    expect(views.termStructure).toEqual([]);
    return expect(views.arbitrage.hiddenTerm).toHaveLength(2);
  });

  it("takes a clean contract of the same strike for a flagged ATM contract", () => {
    // Strikes $0.50 apart at $2.27: the strike nearest spot is 10 % away.
    const rows = [1.5, 2, 2.5, 3, 3.5].flatMap((strike) =>
      (["call", "put"] as const).map(
        (right): ChainRow => ({
          delta: null,
          expiry: EXPIRY,
          iv: right === "put" ? 0.72 : strike === 2.5 ? 1.8 : 0.7,
          right,
          strike,
        })
      )
    );
    const views = screenedVolatility(rows, 2.27, TODAY);
    expect(views.arbitrage.flaggedCount).toBe(1);
    expect(views.arbitrage.hiddenTerm).toEqual([]);
    return expect(views.termStructure[0]?.atmIv).toBe(0.72);
  });

  it("does not take a second row of a flagged contract", () => {
    const wrong = moved(base, [{ day: DAY, right: "call", strike: 105 }], 0.6);
    const twice = wrong.flatMap((row) => [row, { ...row }]);
    twice.sort((a, b) => a.strike - b.strike || a.right.localeCompare(b.right));
    return expect(screenedVolatility(twice, 100, TODAY).surface).toEqual(
      screenedVolatility(wrong, 100, TODAY).surface
    );
  });

  it("calls a skew cell flagged only when its own contract was", () => {
    // The -25 column takes the -32 put from the -40 column; the -32 put itself is fine.
    const put = (strike: number, delta: number, iv: number): ChainRow => ({
      delta,
      expiry: EXPIRY,
      iv,
      right: "put",
      strike,
    });
    const views = screenedVolatility(
      [
        put(80, -0.02, 0.3),
        put(88, -0.1, 0.3),
        put(94, -0.26, 0.6),
        put(96, -0.32, 0.3),
      ],
      100,
      TODAY
    );
    expect(views.arbitrage.flagged.map((item) => item.strike)).toEqual([94]);
    expect(views.skew.map(({ delta, target }) => [target, delta])).toEqual([
      [-25, -32],
      [-10, -10],
    ]);
    return expect(views.arbitrage.hiddenSkew).toEqual([]);
  });

  it("lists the 50 largest breaks and counts all of them", () => {
    const rows = cleanChain({ ...STOCK, step: 1 }).map((item, index) =>
      item.iv !== null && Math.floor(index / 2) % 4 === 0
        ? { ...item, iv: item.iv + 0.2 }
        : item
    );
    const { arbitrage, ...views } = screenedVolatility(rows, 100, TODAY);
    expect(arbitrage.flaggedCount).toBeGreaterThan(50);
    expect(arbitrage.flagged).toHaveLength(50);
    const sizes = arbitrage.flagged.map((item) => item.excess);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    return expect(
      VolatilitySectionSchema.safeParse({
        ...views,
        arbitrage,
        message: null,
        status: "ok",
      }).success
    ).toBe(true);
  });
});
