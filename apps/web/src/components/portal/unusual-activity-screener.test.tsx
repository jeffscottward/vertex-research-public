// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { UnusualActivityRow } from "../../features/viz/unusual-activity-model.ts";
import { UnusualActivityScreener } from "./unusual-activity-screener.tsx";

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

const SAMPLE_ROWS: readonly UnusualActivityRow[] = [
  {
    contract: "AAPL 2026-12-18 200C",
    expiry: "2026-12-18",
    id: "AAPL|2026-12-18|200|call",
    openInterest: 1500,
    premium: 2_100_000,
    premiumLabel: "$2.1M",
    right: "call",
    sentiment: "bullish",
    strikeLabel: "200C",
    ticker: "AAPL",
    trades: 3,
    unusual: true,
    volLabel: "20k",
    volOiLabel: "13.4x",
    volOiRatio: 13.4,
    volOiTitle: "Contract volume is 13.40x open interest",
    volume: 20_100,
    volumeOverOi: true,
  },
  {
    contract: "SPY 2026-12-18 580P",
    expiry: "2026-12-18",
    id: "SPY|2026-12-18|580|put",
    openInterest: null,
    premium: 5_200_000,
    premiumLabel: "$5.2M",
    right: "put",
    sentiment: "bearish",
    strikeLabel: "580P",
    ticker: "SPY",
    trades: 6,
    unusual: true,
    volLabel: "67k",
    volOiLabel: "no OI",
    volOiRatio: null,
    volOiTitle: "Open interest was 0 or not reported by QuantData",
    volume: 67_000,
    volumeOverOi: false,
  },
];

describe("UnusualActivityScreener", () => {
  it("renders a definite empty state when no unusual rows exist", () => {
    const el = render(<UnusualActivityScreener rows={[]} />);
    expect(el.querySelector("[data-unusual-activity-empty]")).not.toBeNull();
    expect(el.textContent).toContain("No unusual option contracts matched");
  });

  it("renders rows sorted by premium, toggles Vol > OI filter and sort order, and links tickers", () => {
    const el = render(
      <UnusualActivityScreener
        linkTickers
        rows={SAMPLE_ROWS}
        subtitle="Last 24 h stored option prints"
      />
    );
    expect(el.textContent).toContain("Last 24 h stored option prints");
    const rowsBefore = [...el.querySelectorAll("[data-unusual-row]")].map(
      (node) => node.getAttribute("data-unusual-row")
    );
    expect(rowsBefore).toEqual([
      "SPY|2026-12-18|580|put",
      "AAPL|2026-12-18|200|call",
    ]);
    expect(
      el.querySelector('a[href="/stock/AAPL?tab=analytics"]')
    ).not.toBeNull();

    const sortBtn = el.querySelector<HTMLButtonElement>("[data-unusual-sort]");
    expect(sortBtn?.className).toContain("min-h-11");
    act(() => {
      sortBtn?.click();
    });
    const rowsByRatio = [...el.querySelectorAll("[data-unusual-row]")].map(
      (node) => node.getAttribute("data-unusual-row")
    );
    expect(rowsByRatio).toEqual([
      "AAPL|2026-12-18|200|call",
      "SPY|2026-12-18|580|put",
    ]);

    const filterBtn = el.querySelector<HTMLButtonElement>(
      "[data-unusual-filter-vol-oi]"
    );
    act(() => {
      filterBtn?.click();
    });
    const filtered = [...el.querySelectorAll("[data-unusual-row]")].map(
      (node) => node.getAttribute("data-unusual-row")
    );
    expect(filtered).toEqual(["AAPL|2026-12-18|200|call"]);

    // Toggle sort back to premium
    act(() => {
      sortBtn?.click();
    });
    expect(sortBtn?.textContent).toContain("Premium");
  });

  it("shows explicit filtered empty message when Vol > OI filter hides all rows", () => {
    const el = render(
      <UnusualActivityScreener rows={[SAMPLE_ROWS[1] as UnusualActivityRow]} />
    );
    const filterBtn = el.querySelector<HTMLButtonElement>(
      "[data-unusual-filter-vol-oi]"
    );
    act(() => {
      filterBtn?.click();
    });
    expect(el.textContent).toContain(
      "No unusual contracts reported volume above open interest"
    );
  });
});
