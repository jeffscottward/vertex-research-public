// @vitest-environment jsdom

import type { SmartMoneyRankingRow } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { PremiumTreemapChart } from "./premium-treemap-chart.tsx";

const testGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const render = (element: React.ReactElement) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
};

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

const makeRow = (
  ticker: string,
  premium: number,
  bullishPremium: number,
  bearishPremium: number,
  rank: number
): SmartMoneyRankingRow => ({
  bearishPremium,
  bullishPremium,
  netPremium: bullishPremium - bearishPremium,
  premium,
  rank,
  sessionsPresent: 1,
  ticker,
  tradeCount: 4,
  volume: 500,
});

describe("PremiumTreemapChart", () => {
  it("renders a definite empty state when no rows have positive premium", () => {
    const el = render(<PremiumTreemapChart rows={[]} />);
    expect(el.querySelector('[data-premium-treemap="empty"]')).not.toBeNull();
    expect(el.textContent).toContain(
      "No tickers with large-trade option premium"
    );
  });

  it("renders bullish and bearish tiles with direct ticker and premium labels", () => {
    const el = render(
      <PremiumTreemapChart
        rows={[
          makeRow("NVDA", 120_000_000, 95_000_000, 25_000_000, 1),
          makeRow("AMD", 55_000_000, 12_000_000, 43_000_000, 2),
          makeRow("TINY", 400_000, 300_000, 100_000, 3),
        ]}
      />
    );
    expect(el.querySelector('[data-treemap-tile="NVDA"]')).not.toBeNull();
    expect(
      el
        .querySelector('[data-treemap-tile="NVDA"]')
        ?.getAttribute("data-treemap-direction")
    ).toBe("bullish");
    expect(
      el
        .querySelector('[data-treemap-tile="AMD"]')
        ?.getAttribute("data-treemap-direction")
    ).toBe("bearish");
    expect(el.textContent).toContain("NVDA");
    expect(el.textContent).toContain("$120.0M");
    expect(el.textContent).toContain("AMD");
  });

  it("shows omitted count note when more than 18 tickers are passed", () => {
    const rows = Array.from({ length: 20 }, (_, i) =>
      makeRow(
        `S${i + 1}`,
        10_000_000 - i * 100_000,
        6_000_000,
        4_000_000,
        i + 1
      )
    );
    const el = render(<PremiumTreemapChart rows={rows} />);
    expect(el.textContent).toContain("top 18 shown (2 more in table)");
  });
});
