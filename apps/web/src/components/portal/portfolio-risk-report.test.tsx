// @vitest-environment jsdom
import type { PortfolioRiskReportOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const browser = vi.hoisted(() => ({
  report: null as (() => Promise<unknown>) | null,
}));

vi.mock("./portfolio-monitor-client.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./portfolio-monitor-client.ts")>();
  return {
    ...actual,
    createBrowserPortfolioRiskGateway: () => ({
      report: () => (browser.report as () => Promise<unknown>)(),
    }),
  };
});

import { PortfolioRiskReport } from "./portfolio-risk-report.tsx";
import {
  type PortfolioRiskState,
  usePortfolioRiskReport,
} from "./use-portfolio-risk-report.ts";

// Fictional numbers only; no account data.
const report = (
  overrides: Partial<PortfolioRiskReportOutput> = {}
): PortfolioRiskReportOutput => ({
  asOf: "2026-12-22T15:00:00.000Z",
  dataAsOf: "2026-12-22T14:59:00.000Z",
  accountMode: "paper",
  netLiquidation: 50_000,
  summary: [
    "1-day historical VaR 95% $1,200 (2.4% NLV), ES $1,500; 99% VaR $1,900, ES $2,100 (4.2% NLV) over 120 days.",
    "SPY-beta stress: -5% -$800 (-1.6% NLV), -10% -$1,600 (-3.2% NLV), -20% -$3,300 (-6.6% NLV).",
    "1 name over 10% NLV: MOCKA 21.6%; 1 pair above 0.8 correlation: MOCKA/MOCKB 0.97.",
  ],
  valueAtRisk: {
    scenarios: 120,
    from: "2026-01-02",
    to: "2026-05-01",
    levels: [
      {
        confidence: 0.95,
        valueAtRisk: 1200,
        expectedShortfall: 1500,
        valueAtRiskPct: 2.4,
        expectedShortfallPct: 3,
      },
      {
        confidence: 0.99,
        valueAtRisk: 1900,
        expectedShortfall: 2100,
        valueAtRiskPct: 3.8,
        expectedShortfallPct: 4.2,
      },
    ],
  },
  valueAtRiskNote: "Leaves out MOCKE (not enough daily history)",
  shareRisk: { cashSettled: 0, feedProblem: null, notChecked: [], rows: [] },
  concentration: {
    limitPct: 10,
    rows: [
      {
        underlying: "MOCKA",
        positions: 2,
        marketValue: 10_800,
        marketValuePct: 21.6,
        deltaDollars: 17_000,
        deltaPct: 34,
        flagged: true,
      },
      {
        underlying: "MOCKC",
        positions: 1,
        marketValue: 2000,
        marketValuePct: 4,
        deltaDollars: 2000,
        deltaPct: 4,
        flagged: false,
      },
    ],
  },
  correlation: {
    limit: 0.8,
    pairsChecked: 300,
    // More pairs are above the limit than the list holds.
    flaggedCount: 250,
    flagged: [
      { first: "MOCKA", second: "MOCKB", correlation: 0.97, observations: 120 },
    ],
  },
  stress: {
    benchmark: "SPY",
    scenarios: [
      {
        shockPct: -5,
        pnl: -800,
        pnlPct: -1.6,
        worst: [{ underlying: "MOCKA", pnl: -700 }],
      },
    ],
    betas: [
      { underlying: "MOCKA", beta: 1.5, observations: 120 },
      { underlying: "MOCKE", beta: null, observations: 0 },
    ],
  },
  greeks: {
    deltaDollars: 19_000,
    betaWeightedDeltaDollars: 26_000,
    gammaDollarsPer1Pct: 120,
    vegaPerVolPoint: 45,
    thetaPerDay: -12,
    optionsPriced: 2,
  },
  coverage: {
    positions: 5,
    modelled: 4,
    skipped: [
      { id: "9", symbol: "MOCKF", reason: "FUT positions are not modelled" },
    ],
    missingHistory: [
      { symbol: "MOCKE", reason: "Only 20 daily returns; 60 needed" },
    ],
  },
  assumptions: ["Read-only research numbers."],
  ...overrides,
});

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  browser.report = null;
});

const mount = async (
  gateway?: Readonly<{ report: () => Promise<PortfolioRiskReportOutput> }>
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      gateway === undefined ? (
        <PortfolioRiskReport />
      ) : (
        <PortfolioRiskReport gateway={gateway} />
      )
    );
  });
  return container;
};

const refreshButton = (container: HTMLElement): HTMLButtonElement =>
  [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Refresh")
  ) as HTMLButtonElement;

describe("PortfolioRiskReport", () => {
  it("shows the summary and every section of a loaded report", async () => {
    const gateway = { report: vi.fn(async () => report()) };
    const container = await mount(gateway);
    const text = container.textContent ?? "";
    expect(gateway.report).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("ol > li")).toHaveLength(3);
    expect(text).toContain("Positions as of 2026-12-22T14:59:00.000Z");
    expect(text).toContain("95%$1,2002.4%$1,5003.0%");
    expect(text).toContain(
      "120 daily scenarios, 2026-01-02 to 2026-05-01. Losses are positive. Leaves out MOCKE (not enough daily history)."
    );
    expect(text).toContain("-5%-$800-1.6%MOCKA -$700");
    expect(text).toContain("SPY-beta weighted delta+$26,000");
    expect(text).toContain("Gamma (delta change per 1%)+$120");
    expect(text).toContain("Theta (per day)-$12");
    expect(text).toContain("Over 10%");
    expect(text).toContain("Within limit");
    expect(text).toContain("MOCKA / MOCKB0.97120");
    expect(text).toContain("250 of 300 pairs checked are above 0.8.");
    expect(text).toContain("MOCKENo beta0");
    expect(text).toContain("4 of 5 positions modelled.");
    expect(text).toContain("MOCKF: FUT positions are not modelled");
    expect(text).toContain("MOCKE history: Only 20 daily returns; 60 needed");
    expect(
      container.querySelector("[aria-busy]")?.getAttribute("aria-busy")
    ).toBe("false");
  });

  it("states what it could not compute", async () => {
    const container = await mount({
      report: async () =>
        report({
          dataAsOf: null,
          netLiquidation: null,
          valueAtRisk: null,
          valueAtRiskNote: null,
          concentration: { limitPct: 10, rows: [] },
          correlation: {
            limit: 0.8,
            pairsChecked: 0,
            flaggedCount: 0,
            flagged: [],
          },
          stress: { benchmark: "SPY", scenarios: [], betas: [] },
          greeks: {
            deltaDollars: 0,
            betaWeightedDeltaDollars: null,
            gammaDollarsPer1Pct: 0,
            vegaPerVolPoint: 0,
            thetaPerDay: 0,
            optionsPriced: 0,
          },
          coverage: {
            positions: 0,
            modelled: 0,
            skipped: [],
            missingHistory: [],
          },
        }),
    });
    const text = container.textContent ?? "";
    expect(text).toContain("IBKR sent no positions time; built");
    expect(text).toContain("Not computed: no scenarios.");
    expect(text).toContain("Not computed: no name has a beta to SPY.");
    expect(text).toContain("No modelled position.");
    expect(text).toContain("0 of 0 pairs checked are above 0.8.");
    expect(text).toContain("SPY-beta weighted deltaNo beta");
    expect(text).not.toContain("Betas to SPY");
    expect(
      container.querySelector('[aria-label="Positions not modelled"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Missing daily history"]')
    ).toBeNull();
  });

  it("lists options that can turn into shares with status, reasons and shares", async () => {
    const row: PortfolioRiskReportOutput["shareRisk"]["rows"][number] = {
      contracts: 2,
      daysToExpiry: 0,
      expiry: "2026-12-22",
      extrinsic: 0.02,
      id: "7001",
      moneynessPct: 5,
      netSharesAtExpiry: 0,
      nextDividend: { amount: 0.6, earliestExDate: "2027-01-04" },
      price: 100,
      priceSource: "quote",
      reasons: ["Expires today in the money: it is exercised automatically."],
      right: "call",
      shares: -200,
      side: "short",
      status: "high",
      strike: 95,
      underlying: "MOCKA",
    };
    const container = await mount({
      report: async () =>
        report({
          shareRisk: {
            cashSettled: 3,
            feedProblem: "IBKR is not connected.",
            notChecked: ["BRK B", "BRK B"],
            rows: [
              row,
              {
                ...row,
                extrinsic: null,
                id: "7002",
                netSharesAtExpiry: null,
                nextDividend: null,
                shares: null,
                status: "incomplete",
              },
              {
                ...row,
                id: "7003",
                shares: 1200,
                side: "long",
                status: "watch",
              },
              { ...row, id: "7004", status: "clear" },
            ],
          },
        }),
    });
    const table = container.querySelector(
      '[aria-label="Options that can turn into shares table"]'
    );
    const cells = [...(table?.querySelectorAll("tbody tr") ?? [])].map((line) =>
      [...line.querySelectorAll("td")].map((cell) => cell.textContent)
    );
    expect(cells[0]).toEqual([
      "MOCKA 2026-12-22 95 callshort 2: -200 shares if exercised",
      "Status:At risk now",
      "Expires today in the money: it is exercised automatically.",
      "0",
      "$0.02",
      "from 2027-01-04, $0.60",
    ]);
    expect(cells[1]).toEqual([
      "MOCKA 2026-12-22 95 callshort 2: IBKR values do not show 100 shares per contract",
      "Status:Not fully checked",
      "Expires today in the money: it is exercised automatically.",
      "Not calculated",
      "No mark or price",
      "No estimate",
    ]);
    expect(cells[2]?.slice(0, 2)).toEqual([
      "MOCKA 2026-12-22 95 calllong 2: +1,200 shares if exercised",
      "Status:Watch",
    ]);
    expect(cells[3]?.[1]).toBe("Status:Clear");
    const text = container.textContent;
    expect(text).toContain("IBKR is not connected.");
    expect(text).toContain("2 option rows not checked (BRK B):");
    expect(text).toContain("3 index option rows settle in cash");
    expect(text).not.toContain("No short stock or fund option");
  });

  it("says that nothing is at risk only when everything was checked", async () => {
    const quiet = "No short stock or fund option";
    const checked = await mount({ report: async () => report() });
    expect(checked.textContent).toContain(quiet);
    const base = report().shareRisk;
    for (const shareRisk of [
      { ...base, feedProblem: "IBKR is not connected." },
      { ...base, notChecked: ["ES"] },
    ]) {
      const container = await mount({
        report: async () => report({ shareRisk }),
      });
      expect(container.textContent).not.toContain(quiet);
    }
  });

  it("shows the note of a missing VaR and NLV-unknown shares", async () => {
    const base = report();
    const container = await mount({
      report: async () =>
        report({
          valueAtRisk: null,
          valueAtRiskNote: "No position has enough daily history",
          stress: {
            ...base.stress,
            scenarios: [{ shockPct: -5, pnl: 40, pnlPct: null, worst: [] }],
          },
        }),
    });
    expect(container.textContent).toContain(
      "Not computed: No position has enough daily history."
    );
    expect(container.textContent).toContain("No NLV from IBKR");
    expect(container.textContent).toContain("No name loses");
  });

  it("adds no note under a VaR that covers every name", async () => {
    const container = await mount({
      report: async () => report({ valueAtRiskNote: null }),
    });
    expect(container.textContent).toContain(
      "120 daily scenarios, 2026-01-02 to 2026-05-01. Losses are positive.SPY-beta stress"
    );
  });

  it("shows a loading state, then the failure; refresh keeps the last report", async () => {
    let fail: (error: unknown) => void = () => undefined;
    const gateway = {
      report: vi
        .fn<() => Promise<PortfolioRiskReportOutput>>()
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              fail = reject;
            })
        )
        .mockImplementationOnce(async () => report())
        .mockImplementationOnce(async () => {
          throw Object.assign(new Error("down"), {
            code: "UNAVAILABLE",
            message: "ibkr-monitor service did not answer",
          });
        }),
    };
    const container = await mount(gateway);
    expect(
      container.querySelector('[data-testid="risk-loading"]')
    ).not.toBeNull();
    expect(refreshButton(container).disabled).toBe(true);
    await act(async () => {
      fail(
        Object.assign(new Error("x"), {
          code: "NOT_CONFIGURED",
          message: "ibkr-monitor endpoint not configured",
        })
      );
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Risk report not loaded (NOT_CONFIGURED): ibkr-monitor endpoint not configured"
    );
    expect(container.querySelector('[data-testid="risk-loading"]')).toBeNull();
    await act(async () => {
      refreshButton(container).click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelectorAll("ol > li")).toHaveLength(3);
    await act(async () => {
      refreshButton(container).click();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "(UNAVAILABLE)"
    );
    // The last report stays on screen under the failure.
    expect(container.querySelectorAll("ol > li")).toHaveLength(3);
    expect(gateway.report).toHaveBeenCalledTimes(3);
  });

  it("asks a non-operator for operator access", async () => {
    const container = await mount({
      report: async () => {
        throw Object.assign(new Error("Forbidden"), {
          code: "FORBIDDEN",
          status: 403,
        });
      },
    });
    expect(
      container.querySelector('[data-operator-feature="ibkr-monitor"]')
    ).not.toBeNull();
  });

  it("uses the browser gateway when none is supplied", async () => {
    browser.report = vi.fn(async () => report());
    const container = await mount();
    expect(browser.report).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("ol > li")).toHaveLength(3);
  });
});

describe("usePortfolioRiskReport", () => {
  it("drops a late reply of an older request and replies after unmount", async () => {
    const pending: ((value: PortfolioRiskReportOutput) => void)[] = [];
    const gateway = {
      report: vi.fn(
        () =>
          new Promise<PortfolioRiskReportOutput>((resolve) => {
            pending.push(resolve);
          })
      ),
    };
    const seen: { state: PortfolioRiskState | null; refresh: () => void } = {
      state: null,
      refresh: () => undefined,
    };
    const Probe = () => {
      const result = usePortfolioRiskReport(gateway);
      seen.state = result.state;
      seen.refresh = result.refresh;
      return null;
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Probe />));
    await act(async () => seen.refresh());
    expect(gateway.report).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending[0]?.(report({ summary: ["old", "old", "old"] }));
    });
    expect(seen.state).toMatchObject({ report: null, loading: true });
    await act(async () => {
      pending[1]?.(report());
    });
    expect(seen.state?.loading).toBe(false);
    expect(seen.state?.report?.summary).toHaveLength(3);
    await act(async () => seen.refresh());
    expect(seen.state?.loading).toBe(true);
    await act(async () => root.unmount());
    await act(async () => {
      pending[2]?.(report({ summary: ["late", "late", "late"] }));
    });
    expect(seen.state?.loading).toBe(true);
  });

  it("drops a late failure of an older request", async () => {
    const pending: ((error: unknown) => void)[] = [];
    const gateway = {
      report: vi
        .fn<() => Promise<PortfolioRiskReportOutput>>()
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              pending.push(reject);
            })
        )
        .mockImplementationOnce(async () => report()),
    };
    const seen: { state: PortfolioRiskState | null; refresh: () => void } = {
      state: null,
      refresh: () => undefined,
    };
    const Probe = () => {
      const result = usePortfolioRiskReport(gateway);
      seen.state = result.state;
      seen.refresh = result.refresh;
      return null;
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<Probe />));
    await act(async () => seen.refresh());
    await act(async () => {
      pending[0]?.(new Error("late"));
    });
    expect(seen.state?.failure).toBeNull();
    expect(seen.state?.report?.summary).toHaveLength(3);
  });
});
