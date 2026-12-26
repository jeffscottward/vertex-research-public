import type {
  AutopilotCampaignRecord,
  Repositories,
} from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";

import { STRATEGY_FAMILY_IDS } from "./contracts/gate-profiles.ts";
import { getGateProfile } from "./gate-profiles.ts";
import { loadMeasured } from "./server/autopilot-measured.ts";

const DAY = 86_400_000;
const START = Date.UTC(2015, 0, 1);
/** 60 returns, 20 days apart: 1,200 days. */
const RETURNS = 60;
const STEP = 20 * DAY;
const YEARS = 1200 / 365.25;

type Point = Readonly<{ equity: number; t: string }>;
type Closes = readonly Readonly<{ close: number; t: number }>[];

const pathOf = (returns: readonly number[]): number[] => {
  const path = [1];
  for (const change of returns)
    path.push((path.at(-1) as number) * (1 + change));
  return path;
};
const curveOf = (returns: readonly number[]): Point[] =>
  pathOf(returns).map((equity, index) => ({
    equity,
    t: new Date(START + index * STEP).toISOString(),
  }));
const closesOf = (returns: readonly number[], offset = 0): Closes =>
  pathOf(returns).map((value, index) => ({
    close: 100 * value,
    t: START + index * STEP + offset,
  }));
const pattern = (cycle: readonly number[]): number[] =>
  Array.from(
    { length: RETURNS },
    (_, index) => cycle[index % cycle.length] as number
  );
/** The given returns, then no change. */
const padded = (...returns: number[]): number[] => [
  ...returns,
  ...Array.from({ length: RETURNS - returns.length }, () => 0),
];

const SPLIT = new Date(START).toISOString();
const campaignOf = (symbol: string, timeframe = "1d") =>
  ({ symbol, timeframe }) as AutopilotCampaignRecord;

const barsStore = (closes: Closes | null) => {
  const getSeries = vi.fn(async () => (closes === null ? null : { id: "s" }));
  const loadColumns = vi.fn(async () => ({
    c: Float64Array.from(closes ?? [], (row) => row.close),
    t: Float64Array.from(closes ?? [], (row) => row.t),
  }));
  return {
    getSeries,
    loadColumns,
    store: { getSeries, loadColumns } as unknown as NonNullable<
      Repositories["marketBars"]
    >,
  };
};
const dailyStore = (closes: Closes) => {
  const loadSeries = vi.fn(
    async () =>
      new Map([
        [
          "SPY",
          {
            close: closes.map((row) => row.close),
            dates: closes.map((row) =>
              new Date(row.t).toISOString().slice(0, 10)
            ),
          },
        ],
      ])
  );
  return {
    loadSeries,
    store: { loadSeries } as unknown as NonNullable<
      Repositories["marketDailySeries"]
    >,
  };
};

const measure = (returns: readonly number[], closes: Closes, symbol = "SPY") =>
  loadMeasured(
    { marketBars: barsStore(closes).store },
    campaignOf(symbol),
    curveOf(returns),
    SPLIT
  );

// Fund returns of +2%, +2%, -2%, -2% have mean 0. The rest of the candidate, +0.2%, -0.2%, +0.2%,
// -0.2%, is uncorrelated with them, so by hand: beta 0.5, alpha 0.1% per return, and
// t = alpha * sqrt(60 - 2) / 0.2% = 3.81.
const FUND = pattern([0.02, 0.02, -0.02, -0.02]);
const REST = pattern([0.002, -0.002, 0.002, -0.002]);
const CANDIDATE = FUND.map(
  (value, index) => 0.5 * value + 0.001 + (REST[index] as number)
);

describe("alpha of a stored candidate", () => {
  it("equals the values worked out by hand", async () => {
    const { alphas } = await measure(CANDIDATE, closesOf(FUND));
    expect(alphas).toHaveLength(1);
    const [{ estimate, reason, symbol }] = alphas as [(typeof alphas)[number]];
    expect({ reason, symbol }).toEqual({ reason: null, symbol: "SPY" });
    expect(estimate?.observations).toBe(RETURNS);
    expect(estimate?.years).toBeCloseTo(YEARS, 10);
    expect(estimate?.beta).toBeCloseTo(0.5, 10);
    expect(estimate?.alphaPerYear).toBeCloseTo((0.001 * RETURNS) / YEARS, 10);
    expect(estimate?.tStat).toBeCloseTo(0.5 * Math.sqrt(58), 8);
  });

  it("compares with the underlying first and then with the S&P 500 fund", async () => {
    const bars = barsStore(closesOf(CANDIDATE));
    const daily = dailyStore(closesOf(FUND));
    const { alphas, drawdown } = await loadMeasured(
      { marketBars: bars.store, marketDailySeries: daily.store },
      campaignOf("QQQ"),
      curveOf(CANDIDATE),
      SPLIT
    );
    expect(alphas.map((row) => row.symbol)).toEqual(["QQQ", "SPY"]);
    // A candidate that always holds its underlying has alpha 0 and beta 1 against it.
    expect(alphas[0]?.estimate?.alphaPerYear).toBeCloseTo(0, 10);
    expect(alphas[0]?.estimate?.beta).toBeCloseTo(1, 10);
    expect(alphas[1]?.estimate?.beta).toBeCloseTo(0.5, 10);
    expect(drawdown.symbol).toBe("SPY");
    expect(daily.loadSeries).toHaveBeenCalledWith(["SPY"], {
      from: "2015-01-01",
      to: "2018-04-15",
    });
  });

  it("uses only the returns after the out-of-sample split", async () => {
    const early = curveOf(padded(0.5, 0.5)).map((point) => ({
      ...point,
      t: new Date(Date.parse(point.t) - 2000 * DAY).toISOString(),
    }));
    const { alphas } = await loadMeasured(
      { marketBars: barsStore(closesOf(FUND)).store },
      campaignOf("SPY"),
      [...early, ...curveOf(CANDIDATE)],
      SPLIT
    );
    expect(alphas[0]?.estimate?.observations).toBe(RETURNS);
    expect(alphas[0]?.estimate?.beta).toBeCloseTo(0.5, 10);
  });

  it("matches daily bars that are stamped at the session open", async () => {
    const { alphas } = await measure(CANDIDATE, closesOf(FUND, 14.5 * 3600e3));
    expect(alphas[0]?.estimate?.beta).toBeCloseTo(0.5, 10);
  });
});

describe("drawdown of a portfolio with a stored candidate", () => {
  // The fund doubles, then halves. Half in cash: 2, 3, 2, a fall of 1/3.
  const fund = closesOf(padded(1, -0.5));

  it("equals the value worked out by hand", async () => {
    // The candidate gains 50% while the fund halves: 2, 3, 2.5, a fall of 1/6.
    const { drawdown } = await measure(padded(0, 0.5), fund);
    expect(drawdown.reason).toBeNull();
    expect(drawdown.estimate?.maxDrawdownWithCash).toBeCloseTo(-1 / 3, 12);
    expect(drawdown.estimate?.maxDrawdownWithCandidate).toBeCloseTo(-1 / 6, 12);
    expect(drawdown.estimate?.reduction).toBeCloseTo(0.5, 12);
    expect(drawdown.estimate?.observations).toBe(RETURNS);
    expect(drawdown.estimate?.years).toBeCloseTo(YEARS, 10);
  });

  it("is below 0 when the candidate falls with the fund", async () => {
    // A copy of the fund: 2, 4, 2, a fall of 1/2.
    const { drawdown } = await measure(padded(1, -0.5), fund);
    expect(drawdown.estimate?.reduction).toBeCloseTo(-0.5, 12);
  });

  it("has no estimate when the fund never fell", async () => {
    const { alphas, drawdown } = await measure(
      CANDIDATE,
      closesOf(pattern([0.01, 0.02]))
    );
    expect(alphas[0]?.estimate).not.toBeNull();
    expect(drawdown.estimate).toBeNull();
    expect(drawdown.reason).toContain("SPY did not fall");
  });
});

describe("no estimate", () => {
  const reasonsOf = async (measured: ReturnType<typeof loadMeasured>) => {
    const { alphas, drawdown } = await measured;
    for (const row of [...alphas, drawdown]) expect(row.estimate).toBeNull();
    return [...alphas, drawdown].map((row) => row.reason);
  };

  it("names the count when there are too few returns and reads no prices", async () => {
    const bars = barsStore(closesOf(FUND));
    const daily = dailyStore(closesOf(FUND));
    const stores = { marketBars: bars.store, marketDailySeries: daily.store };
    const few =
      "Too short: 59 returns over 3.2 years. An estimate needs at least 60 returns and 3 years.";
    expect(
      await reasonsOf(
        loadMeasured(
          stores,
          campaignOf("QQQ"),
          curveOf(CANDIDATE).slice(1),
          SPLIT
        )
      )
    ).toEqual([few, few, few]);
    // Enough returns, too few years.
    const daysApart = pathOf(CANDIDATE).map((equity, index) => ({
      equity,
      t: new Date(START + index * DAY).toISOString(),
    }));
    expect(
      (
        await reasonsOf(
          loadMeasured(stores, campaignOf("QQQ"), daysApart, SPLIT)
        )
      )[0]
    ).toContain("60 returns over 0.1 years");
    // A gate record without a stored curve.
    expect(
      (await reasonsOf(loadMeasured(stores, campaignOf("QQQ"), [], SPLIT)))[0]
    ).toContain("0 returns over 0.0 years");
    expect(bars.getSeries).not.toHaveBeenCalled();
    expect(daily.loadSeries).not.toHaveBeenCalled();
  });

  it("names the count when the prices cover too little of the period", async () => {
    expect(
      (await reasonsOf(measure(CANDIDATE, closesOf(FUND).slice(30))))[0]
    ).toBe(
      "Too short: 30 returns over 1.6 years. An estimate needs at least 60 returns and 3 years."
    );
  });

  it("says that the gate has not run", async () => {
    const reasons = await reasonsOf(
      loadMeasured({}, campaignOf("SPY"), [], null)
    );
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toContain("The gate has not run");
  });

  it("names the missing prices of the underlying and keeps the other numbers", async () => {
    const marketDailySeries = dailyStore(closesOf(FUND)).store;
    const readWith = async (marketBars?: Repositories["marketBars"]) => {
      const { alphas, drawdown } = await loadMeasured(
        { marketDailySeries, ...(marketBars && { marketBars }) },
        campaignOf("QQQ"),
        curveOf(CANDIDATE),
        SPLIT
      );
      expect(alphas[1]?.estimate?.beta).toBeCloseTo(0.5, 10);
      expect(drawdown.estimate).not.toBeNull();
      expect(alphas[0]?.estimate).toBeNull();
      return alphas[0]?.reason;
    };
    expect(await readWith()).toContain("Market bar storage is not configured");
    expect(await readWith(barsStore(null).store)).toBe(
      "No stored 1d bars for QQQ."
    );
    expect(await readWith(barsStore([]).store)).toBe("No stored QQQ prices.");
    const down = barsStore(closesOf(FUND));
    down.loadColumns.mockRejectedValue(new Error("password=secret"));
    const failed = await readWith(down.store);
    expect(failed).toContain("Market bar storage request failed");
    expect(failed).not.toContain("secret");
  });

  it("names the missing prices of the S&P 500 fund and keeps the other number", async () => {
    const { alphas, drawdown } = await measure(
      CANDIDATE,
      closesOf(FUND),
      "QQQ"
    );
    expect(alphas[0]?.estimate?.beta).toBeCloseTo(0.5, 10);
    expect(alphas[1]?.reason).toContain("Daily series storage");
    expect(drawdown.reason).toBe(alphas[1]?.reason);
  });

  it("refuses prices of other days and a candidate that never moved", async () => {
    expect(
      await reasonsOf(measure(CANDIDATE, closesOf(FUND, 3 * DAY)))
    ).toEqual([
      "The stored returns and the SPY prices are from different times.",
      "The stored returns and the SPY prices are from different times.",
    ]);
    expect(await reasonsOf(measure(padded(), closesOf(FUND)))).toEqual([
      "The candidate or SPY did not move in this period.",
      "The candidate or SPY did not move in this period.",
    ]);
  });

  it("keeps the times of intraday returns", async () => {
    const reasons = await reasonsOf(
      loadMeasured(
        { marketBars: barsStore(closesOf(FUND, 3600e3)).store },
        campaignOf("SPY", "1m"),
        curveOf(CANDIDATE),
        SPLIT
      )
    );
    expect(reasons[0]).toContain("different times");
  });
});

describe("gate checks", () => {
  it("no family that Autopilot accepts has a check for these numbers", () => {
    const accepted = STRATEGY_FAMILY_IDS.map(getGateProfile).filter(
      (profile) => profile.researchScope === "underlying-signal-only"
    );
    expect(accepted.length).toBeGreaterThan(0);
    for (const profile of accepted) {
      expect(profile.metrics.requirePositiveAlphaNetOfRoll).toBe(false);
      expect(profile.evaluationMode).toBe("standalone");
    }
  });
});
