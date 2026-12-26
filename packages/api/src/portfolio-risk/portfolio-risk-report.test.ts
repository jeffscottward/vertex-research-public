import { describe, expect, it } from "vitest";

import type { DailyClose } from "../basket-index.ts";
import { PortfolioRiskReportOutputSchema } from "../contracts/portfolio-risk.ts";
import type { RiskHistory } from "./history-returns.ts";
import { position, snapshot } from "./portfolio-risk.test-support.ts";
import {
  buildPortfolioRiskReport,
  riskReportSymbols,
} from "./portfolio-risk-report.ts";

// Fictional positions and prices only.
const now = new Date("2026-12-22T15:00:00.000Z");
const DAYS = 120;

const dateAt = (day: number): string =>
  new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10);

// Deterministic market returns with an up-and-down pattern.
const market = (day: number): number =>
  0.01 * Math.sin(day) + 0.004 * Math.cos(3 * day);

const closesOf = (
  daily: (day: number) => number,
  days = DAYS,
  offset = 0
): DailyClose[] => {
  const closes: DailyClose[] = [{ close: 100, date: dateAt(offset) }];
  for (let day = 1; day <= days; day += 1)
    closes.push({
      close: (closes.at(-1) as DailyClose).close * (1 + daily(day)),
      date: dateAt(offset + day),
    });
  return closes;
};

const history = (
  symbol: string,
  closes: DailyClose[] | null,
  reason: string | null = null
): RiskHistory => ({ closes, reason, symbol });

describe("riskReportSymbols", () => {
  it("lists the benchmark and each underlying once", () => {
    expect(
      riskReportSymbols(
        snapshot([
          position({ symbol: "aaa" }),
          position({ id: "2", symbol: "AAA" }),
          position({ id: "3", symbol: " " }),
          position({ id: "4", position: 0, symbol: "ZZZ" }),
          position({ id: "5", secType: "FUT", symbol: "FUT1" }),
          position({
            description: "BBB 20270115 100 C",
            id: "6",
            secType: "OPT",
            symbol: "BBB",
          }),
          position({
            description: "unreadable",
            id: "7",
            secType: "OPT",
            symbol: "CCC",
          }),
        ])
      )
    ).toEqual(["SPY", "AAA", "BBB"]);
  });
});

describe("buildPortfolioRiskReport", () => {
  const portfolio = snapshot([
    position({ id: "1", last: 100, marketValue: 10_000, symbol: "AAA" }),
    // Option on a held stock, from the structured IBKR fields; multiplier from market value.
    position({
      description: "AAA call",
      id: "2",
      last: 4,
      marketValue: 800,
      option: { expiry: "20270319", right: "C", strike: 105 },
      position: 2,
      secType: "OPT",
      symbol: "AAA",
    }),
    // Short put on an unheld name: priced from its last daily close; no market value.
    position({
      description: "BBB 20270319 95 P",
      id: "3",
      last: 3,
      marketValue: null,
      position: -1,
      secType: "OPT",
      symbol: "BBB",
    }),
    position({ id: "4", last: 20, marketValue: 2000, symbol: "CCC" }),
    // Held stock without enough history: in concentration, out of VaR, beta and stress.
    position({ id: "5", last: 10, marketValue: null, symbol: "EEE" }),
    position({ id: "6", secType: "FUT", symbol: "FUT1" }),
    position({ id: "7", secType: " ", symbol: "GGG" }),
    position({ id: "8", position: 0, symbol: "HHH" }),
    position({ id: "9", last: null, marketValue: null, symbol: "III" }),
    position({
      description: "unreadable",
      id: "10",
      secType: "OPT",
      symbol: "BBB",
    }),
    position({
      description: "BBB 20270319 95 P",
      id: "11",
      last: null,
      secType: "OPT",
      symbol: "BBB",
    }),
    position({
      description: "BBB 20270319 95 P",
      id: "12",
      last: 0,
      secType: "OPT",
      symbol: "BBB",
    }),
    position({
      description: "BBB 20200117 95 P",
      id: "13",
      last: 1,
      secType: "OPT",
      symbol: "BBB",
    }),
    position({
      description: "JJJ 20270319 95 P",
      id: "14",
      last: 1,
      secType: "OPT",
      symbol: "JJJ",
    }),
    // Strike 0 is outside the model.
    position({
      description: "EEE 20270319 0 C",
      id: "15",
      last: 1,
      secType: "OPT",
      symbol: "EEE",
    }),
    // A stale mark below intrinsic value: priced at the lowest volatility.
    position({
      description: "CCC 20270319 10 C",
      id: "16",
      last: 1,
      marketValue: 100,
      position: 1,
      secType: "OPT",
      symbol: "CCC",
    }),
  ]);
  const histories = [
    history("SPY", closesOf(market)),
    history(
      "AAA",
      closesOf((day) => 1.5 * market(day))
    ),
    history(
      "BBB",
      closesOf((day) => 1.4 * market(day) + 0.002 * Math.cos(5 * day))
    ),
    history(
      "CCC",
      closesOf((day) => 0.01 * Math.cos(7 * day + 1))
    ),
    history("EEE", closesOf(market, 20)),
    history("JJJ", null, "History request deferred for IBKR pacing"),
  ];
  const report = buildPortfolioRiskReport({
    history: histories,
    now,
    quotes: new Map(),
    snapshot: portfolio,
  });

  it("returns a report that matches the contract", () => {
    expect(PortfolioRiskReportOutputSchema.parse(report)).toEqual(report);
    expect(report).toMatchObject({
      accountMode: "paper",
      asOf: now.toISOString(),
      dataAsOf: "2026-12-22T14:59:00.000Z",
      netLiquidation: 50_000,
    });
  });

  it("lists every position it leaves out, with the reason", () => {
    expect(
      report.coverage.skipped.map((skip) => [skip.id, skip.reason])
    ).toEqual([
      ["6", "FUT positions are not modelled (stocks and options only)"],
      ["7", "IBKR sent no security type; only stocks and options are modelled"],
      ["8", "Flat position (quantity 0)"],
      ["9", "No market value or last price"],
      ["10", "Option contract not recognized"],
      ["11", "No option mark price"],
      ["12", "No option mark price"],
      ["13", "Option at or past expiry"],
      ["14", "No price for underlying JJJ"],
      ["15", "Option could not be priced"],
    ]);
    expect(report.coverage).toMatchObject({ modelled: 6, positions: 16 });
    expect(report.coverage.missingHistory).toEqual([
      { reason: "Only 20 daily returns; 60 needed", symbol: "EEE" },
    ]);
  });

  it("flags names over 10% of net liquidation", () => {
    const aaa = report.concentration.rows[0];
    expect(aaa).toMatchObject({
      flagged: true,
      marketValue: 10_800,
      positions: 2,
      underlying: "AAA",
    });
    expect(aaa?.marketValuePct).toBeCloseTo(21.6, 10);
    expect(
      report.concentration.rows.find((row) => row.underlying === "EEE")
    ).toMatchObject({ flagged: false, marketValue: 1000 });
    // The short put has positive delta; its market value is mark x 100 x quantity.
    expect(
      report.concentration.rows.find((row) => row.underlying === "BBB")
    ).toMatchObject({ marketValue: -300 });
  });

  it("flags pairs above 0.8 correlation", () => {
    expect(report.correlation.pairsChecked).toBe(3);
    expect(report.correlation.flagged).toHaveLength(1);
    expect(report.correlation.flagged[0]).toMatchObject({
      first: "AAA",
      observations: DAYS,
      second: "BBB",
    });
  });

  it("stresses each name by its SPY beta", () => {
    const aaa = report.stress.betas.find((row) => row.underlying === "AAA");
    expect(aaa?.beta).toBeCloseTo(1.5, 10);
    expect(report.stress.betas.find((row) => row.underlying === "EEE")).toEqual(
      { beta: null, observations: 0, underlying: "EEE" }
    );
    expect(report.stress.scenarios.map((row) => row.shockPct)).toEqual([
      -5, -10, -20,
    ]);
    const [five, ten, twenty] = report.stress.scenarios;
    expect((five?.pnl ?? 0) > (ten?.pnl ?? 0)).toBe(true);
    expect((ten?.pnl ?? 0) > (twenty?.pnl ?? 0)).toBe(true);
    expect(twenty?.worst[0]?.underlying).toBe("AAA");
    expect(report.stress.scenarios[1]?.pnlPct).toBeCloseTo(
      ((ten?.pnl ?? 0) / 50_000) * 100,
      10
    );
  });

  it("computes historical VaR and ES and names what it leaves out", () => {
    expect(report.valueAtRisk).toMatchObject({
      from: dateAt(1),
      scenarios: DAYS,
      to: dateAt(DAYS),
    });
    const [ninetyFive, ninetyNine] = report.valueAtRisk?.levels ?? [];
    expect(ninetyFive?.confidence).toBe(0.95);
    expect(ninetyNine?.confidence).toBe(0.99);
    expect(ninetyFive?.valueAtRisk ?? 0).toBeGreaterThan(0);
    expect(ninetyFive?.expectedShortfall ?? 0).toBeGreaterThanOrEqual(
      ninetyFive?.valueAtRisk ?? 0
    );
    expect(ninetyNine?.valueAtRisk ?? 0).toBeGreaterThanOrEqual(
      ninetyFive?.valueAtRisk ?? 0
    );
    expect(report.valueAtRiskNote).toBe(
      "Leaves out EEE (not enough daily history)"
    );
  });

  it("adds up net Greeks", () => {
    expect(report.greeks.optionsPriced).toBe(3);
    expect(report.greeks.deltaDollars).toBeGreaterThan(10_000);
    expect(report.greeks.betaWeightedDeltaDollars).not.toBeNull();
    // Long call, short put: vega and theta partly offset; values are finite.
    expect(Number.isFinite(report.greeks.vegaPerVolPoint)).toBe(true);
    expect(Number.isFinite(report.greeks.thetaPerDay)).toBe(true);
    expect(report.greeks.gammaDollarsPer1Pct).not.toBe(0);
  });

  it("writes a 3-line summary and states its assumptions", () => {
    const [risk, stress, flags] = report.summary;
    expect(risk).toMatch(
      /^1-day historical VaR 95% \$[\d,]+ \(\d+\.\d% NLV\), ES \$[\d,]+; 99% VaR \$[\d,]+, ES \$[\d,]+ \(\d+\.\d% NLV\) over 120 days\.$/u
    );
    expect(stress).toMatch(
      /^SPY-beta stress: -5% -\$[\d,]+ \(-\d+\.\d% NLV\), -10% .*, -20% .*\. Net delta \$[\d,]+ \(SPY-beta weighted \$[\d,]+\), gamma .* per 1%, vega .* per vol point, theta .* per day\.$/u
    );
    expect(flags).toMatch(
      /^1 name over 10% NLV: AAA \d+\.\d%; 1 pair above 0\.8 correlation: AAA\/BBB (0\.\d\d|1\.00)\. 10 positions not modelled\. Options that can turn into shares: 4 not fully checked\.$/u
    );
    expect(report.assumptions).toContain(
      "1 option had a mark outside the model range; volatility was set to the 1% or 500% bound."
    );
  });
});

describe("buildPortfolioRiskReport edge cases", () => {
  it("counts the options that can turn into shares in the summary", () => {
    const short = (id: string, contract: string, last: number) =>
      position({
        description: `AAA ${contract}`,
        id,
        last,
        marketValue: -100 * last,
        position: -1,
        secType: "OPT",
      });
    const report = buildPortfolioRiskReport({
      history: [],
      now,
      quotes: new Map([["AAA", { dividends: [], price: 100 }]]),
      snapshot: snapshot([
        short("1", "20261222 95 C", 5.5),
        short("2", "20261224 90 C", 10.5),
        short("3", "20270319 110 C", 3),
        short("4", "no contract", 3),
      ]),
    });
    expect(report.shareRisk.rows.map((row) => row.status)).toEqual([
      "high",
      "watch",
      "clear",
    ]);
    // The longest line that the limits of the snapshot allow still fits the contract.
    const long = (index: number) =>
      `${String(index).padStart(2, "0")}${"W".repeat(22)}`;
    const names = Array.from({ length: 60 }, (_, index) => long(index));
    const closes = Array.from({ length: 80 }, (_, index) => ({
      close: 100 * (1 + 0.01 * Math.sin(index)),
      date: dateAt(index),
    }));
    const longest = buildPortfolioRiskReport({
      history: names.map((symbol) => ({ closes, reason: null, symbol })),
      now,
      quotes: new Map(),
      snapshot: snapshot([
        ...names.map((symbol, index) =>
          position({ id: `s${index}`, marketValue: 500_000_000, symbol })
        ),
        ...Array.from({ length: 440 }, (_, index) =>
          short(`o${index}`, "no contract", 3)
        ),
      ]),
    });
    expect(longest.summary[2]?.length).toBeGreaterThan(400);
    expect(PortfolioRiskReportOutputSchema.safeParse(longest).success).toBe(
      true
    );
    expect(report.summary[2]).toMatch(
      / Options that can turn into shares: 1 at risk now, 1 to watch, 1 not fully checked\.$/u
    );
  });

  it("reports an empty account without numbers it cannot know", () => {
    const report = buildPortfolioRiskReport({
      history: [],
      now,
      quotes: new Map(),
      snapshot: snapshot([], null),
    });
    expect(report.valueAtRisk).toBeNull();
    expect(report.summary).toEqual([
      "1-day VaR and ES not computed: No stock or option position to model.",
      "SPY-beta stress not computed: no name has a beta to SPY. Net delta $0, gamma $0 per 1%, vega $0 per vol point, theta $0 per day.",
      "Concentration not checked: IBKR sent no positive net liquidation; no pair above 0.8 correlation.",
    ]);
    expect(report.greeks.betaWeightedDeltaDollars).toBeNull();
    expect(report.coverage.missingHistory).toEqual([
      { reason: "No daily history loaded", symbol: "SPY" },
    ]);
    expect(report.assumptions).toHaveLength(6);
  });

  it("names the history failures when no closes load", () => {
    const report = buildPortfolioRiskReport({
      history: [
        history("SPY", null, "Market history endpoint not configured"),
        history("AAA", null),
      ],
      now,
      quotes: new Map(),
      snapshot: snapshot([position({ marketValue: 1000 })], 0),
    });
    expect(report.valueAtRiskNote).toBe("No position has enough daily history");
    expect(report.coverage.missingHistory).toEqual([
      { reason: "Market history endpoint not configured", symbol: "SPY" },
      { reason: "No daily history loaded", symbol: "AAA" },
    ]);
    expect(report.concentration.rows[0]).toMatchObject({
      deltaPct: null,
      flagged: false,
      marketValuePct: null,
    });
    expect(report.summary[2]).toBe(
      "Concentration not checked: IBKR sent no positive net liquidation; no pair above 0.8 correlation."
    );
  });

  it("needs enough common dates for VaR, correlation and beta", () => {
    const report = buildPortfolioRiskReport({
      history: [
        history("SPY", closesOf(market, 100, 70)),
        history("AAA", closesOf(market, 100)),
        history("BBB", closesOf(market, 100, 70)),
      ],
      now,
      quotes: new Map(),
      snapshot: snapshot([
        position({ id: "1", marketValue: 1000, symbol: "AAA" }),
        position({ id: "2", marketValue: 1000, symbol: "BBB" }),
      ]),
    });
    expect(report.valueAtRiskNote).toBe(
      "Only 30 daily returns are common to all names; 60 needed"
    );
    expect(report.summary[0]).toBe(
      "1-day VaR and ES not computed: Only 30 daily returns are common to all names; 60 needed."
    );
    expect(report.correlation.pairsChecked).toBe(0);
    expect(report.stress.betas.find((row) => row.underlying === "AAA")).toEqual(
      { beta: null, observations: 30, underlying: "AAA" }
    );
    expect(report.summary[2]).toBe(
      "No name over 10% NLV; no pair above 0.8 correlation."
    );
  });

  it("reports money without NLV shares when net liquidation is unknown", () => {
    const report = buildPortfolioRiskReport({
      history: [
        history("SPY", closesOf(market)),
        history("AAA", [{ close: 0, date: "2026-01-01" }]),
      ],
      now,
      quotes: new Map(),
      snapshot: snapshot(
        [
          position({ id: "1", marketValue: 5000, symbol: "SPY" }),
          position({ id: "2", marketValue: 1000, symbol: "AAA" }),
        ],
        null
      ),
    });
    expect(report.summary[0]).toMatch(
      /^1-day historical VaR 95% \$[\d,]+, ES \$[\d,]+; 99% VaR \$[\d,]+, ES \$[\d,]+ over 120 days\.$/u
    );
    expect(report.summary[1]).toMatch(
      /^SPY-beta stress: -5% -\$250, -10% -\$500, -20% -\$1,000\. Net delta \$6,000 \(SPY-beta weighted \$5,000\),/u
    );
    expect(report.coverage.missingHistory).toEqual([
      { reason: "Only 0 daily returns; 60 needed", symbol: "AAA" },
    ]);
  });

  it("lists a held benchmark without history once", () => {
    const report = buildPortfolioRiskReport({
      history: [history("SPY", null, "Market history endpoint not configured")],
      now,
      quotes: new Map(),
      snapshot: snapshot([position({ marketValue: 5000, symbol: "SPY" })]),
    });
    expect(report.coverage.missingHistory).toEqual([
      { reason: "Market history endpoint not configured", symbol: "SPY" },
    ]);
  });

  it("caps listed names, limits a stressed price and skips flat series", () => {
    const names = ["AAA", "BBB", "CCC", "DDD"];
    const report = buildPortfolioRiskReport({
      history: [
        history("SPY", closesOf(market)),
        ...names.map((symbol, index) =>
          history(
            symbol,
            closesOf((day) => (index === 3 ? 6 : index + 1) * market(day))
          )
        ),
        history(
          "FLAT",
          closesOf(() => 0)
        ),
      ],
      now,
      quotes: new Map(),
      snapshot: snapshot([
        ...names.map((symbol, index) =>
          position({ id: String(index), marketValue: 20_000, symbol })
        ),
        position({ id: "9", marketValue: 100, symbol: "FLAT" }),
      ]),
    });
    expect(report.summary[2]).toMatch(
      /^4 names over 10% NLV: [A-D]{3} 40\.0%, [A-D]{3} 40\.0%, [A-D]{3} 40\.0%, \+1 more; 6 pairs above 0\.8 correlation: .*, \+3 more\.$/u
    );
    // Beta 6 at -20% would be -120%; the price falls at most 99%.
    const twenty = report.stress.scenarios[2];
    expect(
      twenty?.worst.find((row) => row.underlying === "DDD")?.pnl
    ).toBeCloseTo(-19_800, 6);
    // FLAT has beta 0, so it neither gains nor loses: only losing names are listed.
    expect(twenty?.worst.map((row) => row.underlying).toSorted()).toEqual(
      names
    );
    expect(report.correlation.flaggedCount).toBe(6);
    // FLAT has no variance, so it correlates with nothing.
    expect(report.correlation.pairsChecked).toBe(10);
  });

  it("counts every flagged pair but lists the strongest 200", () => {
    const names = Array.from({ length: 21 }, (_, index) => `N${index + 10}`);
    const report = buildPortfolioRiskReport({
      history: [
        history("SPY", closesOf(market)),
        ...names.map((symbol, index) =>
          history(
            symbol,
            closesOf((day) => (1 + index / 10) * market(day))
          )
        ),
      ],
      now,
      quotes: new Map(),
      snapshot: snapshot(
        names.map((symbol, index) =>
          position({ id: String(index), marketValue: 1000, symbol })
        )
      ),
    });
    expect(report.correlation.flaggedCount).toBe(210);
    expect(report.correlation.flagged).toHaveLength(200);
    expect(report.summary[2]).toMatch(
      /; 210 pairs above 0\.8 correlation: .*, \+207 more\.$/u
    );
  });
});
