// @vitest-environment jsdom
import {
  CongressTradesFeedOutputSchema,
  DeepValueOutputSchema,
  DeepValueScoreOutputSchema,
  EconomicDashboardOutputSchema,
  IntradayPlannerGappersOutputSchema,
  IntradayPlannerPlanOutputSchema,
  MarketContextOutputSchema,
  MarketVolatilityOutputSchema,
  RotationMatrixOutputSchema,
  SectorRotationMapOutputSchema,
  SmartMoneyRankingOutputSchema,
  SmartMoneyUnusualActivityOutputSchema,
  ValuationScanListOutputSchema,
  ValuationScreenRowSchema,
  Week52ScreenOutputSchema,
} from "@darkfactory/api";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LAB_ECONOMIC_DASHBOARD } from "../fixtures/economic-dashboard.ts";
import {
  LAB_GAPPERS,
  LAB_INTRADAY_PLAN,
} from "../fixtures/intraday-planner.ts";
import {
  LAB_MARKET_CONTEXT,
  LAB_MARKET_VOLATILITY,
  labQuadrant,
  labValuationScanGateway,
  labValuationScreenGateway,
} from "../fixtures/lenses.ts";
import { mountLab, unmountLab } from "../test-support.tsx";
import {
  LENSES_LAB_ENTRIES,
  labCongressTradesGateway,
  labResearchLensesGateway,
  labRiskAllocatorGateway,
  labSectorBreadthGateway,
  labSectorRotationGateway,
  labSmartMoneyGateway,
} from "./lenses.tsx";

beforeEach(() => {
  const guard = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : "url" in input
            ? input.url
            : input.href;
      return url.includes("marketHealth/snapshot")
        ? new Promise<never>(() => undefined)
        : guard(input, init);
    })
  );
});

afterEach(async () => {
  await unmountLab();
  vi.unstubAllGlobals();
});

const EXPECTED: Readonly<Record<string, readonly [string, string]>> = {
  "congress-trades": ["Congress trades", "Rep. Demo Member (fake)"],
  "deep-value": ["Deep value screen", "SLV"],
  "insider-clusters": ["Insider cluster buys", "Demo Widgets Inc (fake)"],
  macro: ["Economic dashboard", "Economic Index Summary"],
  markets: ["Market context", "Demo headline"],
  "quant-lab": ["Quant lab", "Value at Risk and Expected Shortfall"],
  "risk-allocator": ["Risk allocator", "Owner risk caps"],
  "rotation-matrix": ["Rotation matrix", "Demo Semiconductors"],
  "sector-rotation": ["Sector rotation", "Technology"],
  "smart-money": ["Smart money", "Demo large options trades (fake data)"],
  "valuation-screen": ["Valuation screen", "MNST Demo Co (fake)"],
  finviz: ["Finviz lists", "ACME Example Inc"],
};

describe("lenses lab entries", () => {
  it.each(LENSES_LAB_ENTRIES)("renders $id with fake data", async (entry) => {
    const [title, fake] = EXPECTED[entry.id] ?? ["?", "?"];
    const host = await mountLab(entry.render(new URLSearchParams()));
    expect(host.querySelector("h1")?.textContent).toBe(title);
    expect(entry.title).toBe(title);
    expect(host.textContent).toContain(fake);
    if (entry.id === "quant-lab") {
      const yieldNav = host.querySelector<HTMLButtonElement>(
        '[data-calculator-nav="yield-curve"]'
      );
      expect(yieldNav).not.toBeNull();
      await act(async () => {
        yieldNav?.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain("US Treasury yield curve");
      for (const [view, text] of [
        ["gap-orb-planner", "SPY session plan"],
        ["gapper-triage", "Demo Semi files results (fictional)"],
      ]) {
        const nav = host.querySelector<HTMLButtonElement>(
          `[data-calculator-nav="${view}"]`
        );
        await act(async () => {
          nav?.click();
          await Promise.resolve();
        });
        expect(host.textContent).toContain(text);
      }
    }
  });

  it("serves contract-valid intraday planner fixtures", () => {
    expect(IntradayPlannerPlanOutputSchema.parse(LAB_INTRADAY_PLAN)).toEqual(
      LAB_INTRADAY_PLAN
    );
    expect(IntradayPlannerGappersOutputSchema.parse(LAB_GAPPERS)).toEqual(
      LAB_GAPPERS
    );
  });

  it("serves contract-valid research lens fixtures", async () => {
    for (const period of ["1D", "1M", "3M", "6M"] as const)
      RotationMatrixOutputSchema.parse(
        await labResearchLensesGateway.rotationMatrix(period)
      );
    DeepValueOutputSchema.parse(await labResearchLensesGateway.deepValue());
    const score = DeepValueScoreOutputSchema.parse(
      await labResearchLensesGateway.score("NVDA")
    );
    expect(score.symbol).toBe("NVDA");
    const defaultWeek52 = Week52ScreenOutputSchema.parse(
      await labResearchLensesGateway.week52Screen?.()
    );
    expect(defaultWeek52.rows).toHaveLength(3);
    const filteredWeek52 = Week52ScreenOutputSchema.parse(
      await labResearchLensesGateway.week52Screen?.({
        limit: 10,
        maxPctBelowHigh: 3,
        minPctAboveLow: 75,
        sortBy: "pctBelowHigh",
      })
    );
    expect(filteredWeek52.rows.map((row) => row.symbol)).toEqual([
      "NVDA",
      "META",
    ]);
    MarketVolatilityOutputSchema.parse(LAB_MARKET_VOLATILITY);
    MarketContextOutputSchema.parse(LAB_MARKET_CONTEXT);
    EconomicDashboardOutputSchema.parse(LAB_ECONOMIC_DASHBOARD);
    for (const symbol of ["MNST", "VSXY", "CAKE", "KO", "PEP", "DECK"])
      ValuationScreenRowSchema.parse(
        await labValuationScreenGateway.screen(symbol)
      );
    expect(await labValuationScreenGateway.favorites()).toBeNull();
    await expect(
      labValuationScreenGateway.saveFavorites(["MNST"], "2026-10-30")
    ).resolves.toBeUndefined();
    const scan = ValuationScanListOutputSchema.parse(
      await labValuationScanGateway.list({})
    );
    expect(scan.rows.map((row) => row.list)).toEqual(["full", "full", "wide"]);
  });

  it("maps stored sectors and custom lists daily or weekly", async () => {
    const sectors = SectorRotationMapOutputSchema.parse(
      await labSectorRotationGateway.map({})
    );
    expect(sectors.source).toBe("stored");
    const custom = SectorRotationMapOutputSchema.parse(
      await labSectorRotationGateway.map({
        benchmark: "QQQ",
        timeframe: "daily",
        universe: { kind: "custom", symbols: ["GLD", "SLV"] },
      })
    );
    expect(custom.series.map((series) => series.symbol)).toEqual([
      "GLD",
      "SLV",
    ]);
    expect(await labSectorRotationGateway.universes()).toHaveLength(3);
    expect((await labSectorBreadthGateway.calendar()).sessions).toHaveLength(
      65
    );
    expect([
      labQuadrant(101, 101),
      labQuadrant(101, 99),
      labQuadrant(99, 101),
      labQuadrant(99, 99),
    ]).toEqual(["leading", "weakening", "improving", "lagging"]);
  });

  it("serves congress feeds for every window", async () => {
    for (const days of [7, 30, 90] as const) {
      const feed = CongressTradesFeedOutputSchema.parse(
        await labCongressTradesGateway.feed({
          chamber: "",
          days,
          member: "",
          ticker: "",
        })
      );
      expect(feed.members).toContain("Rep. Demo Member (fake)");
      expect(feed.trades.length).toBeGreaterThan(0);
    }
  });

  it("applies the congress filters to the fake feed", async () => {
    const feed = await labCongressTradesGateway.feed({
      chamber: "senate",
      days: 90,
      member: "Sen. Sample Legislator (fake)",
      ticker: "FAKE",
    });
    expect(feed.trades.length).toBeGreaterThan(0);
    expect(
      feed.trades.every(
        (row) =>
          row.chamber === "senate" &&
          row.member === "Sen. Sample Legislator (fake)" &&
          row.ticker === "FAKE"
      )
    ).toBe(true);
    return expect(feed.filings.every((row) => row.chamber === "senate")).toBe(
      true
    );
  });

  it("serves contract-valid smart-money rankings for every window and sort", async () => {
    for (const sessions of [1, 5, 20] as const)
      for (const sort of ["net_bullish", "net_bearish", "total"] as const) {
        const ranking = SmartMoneyRankingOutputSchema.parse(
          await labSmartMoneyGateway.ranking({ sessions, sort, ticker: "" })
        );
        expect(ranking.sessions).toHaveLength(sessions);
        expect(ranking.rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(ranking.totals.tickers).toBe(6);
      }
    const bearish = await labSmartMoneyGateway.ranking({
      sessions: 1,
      sort: "net_bearish",
      ticker: "",
    });
    expect(bearish.rows[0]?.ticker).toBe("FAKE");
    const total = await labSmartMoneyGateway.ranking({
      sessions: 1,
      sort: "total",
      ticker: "",
    });
    expect(total.rows[0]?.ticker).toBe("DEMO");
    const one = await labSmartMoneyGateway.ranking({
      sessions: 5,
      sort: "net_bullish",
      ticker: "SMPL",
    });
    expect(one.rows.map((row) => [row.ticker, row.rank])).toEqual([
      ["SMPL", 1],
    ]);
    expect(one.totals.premium).toBe(one.rows[0]?.premium);
    expect(labSmartMoneyGateway.unusualActivity).toBeDefined();
    const unusualFn = labSmartMoneyGateway.unusualActivity;
    if (unusualFn === undefined) throw new Error("unusualActivity missing");
    const allUnusual = SmartMoneyUnusualActivityOutputSchema.parse(
      await unusualFn("")
    );
    expect(allUnusual.rows).toHaveLength(6);
    const nvdaUnusual = SmartMoneyUnusualActivityOutputSchema.parse(
      await unusualFn("NVDA")
    );
    expect(nvdaUnusual.rows.map((row) => row.ticker)).toEqual(["NVDA"]);
  });

  it("suggests an allocation with the real allocator", async () => {
    const caps = await labRiskAllocatorGateway.caps();
    expect(caps.leapsPremiumPct).toBeGreaterThan(0);
    const suggestion = await labRiskAllocatorGateway.suggest({
      asOf: "2026-10-30",
      candidates: [
        { expiry: "2027-12-17", kind: "option", symbol: "NVDA", unitCost: 500 },
      ],
      nlv: 250_000,
    });
    expect(suggestion.rows[0]?.symbol).toBe("NVDA");
  });
});
