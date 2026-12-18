// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DailyBar } from "./watchlist-analytics.ts";
import type { SymbolBarsState, WatchlistBars } from "./watchlist-bars.tsx";
import { WatchlistTechnicals } from "./watchlist-technicals.tsx";

const makeBars = (
  closes: readonly number[],
  volumeFn: (i: number) => number | null = () => 1000
): DailyBar[] =>
  closes.map((close, index) => ({
    close,
    day: 20_000 + index,
    high: close + 1,
    low: Math.max(0.1, close - 1),
    open: close,
    volume: volumeFn(index),
  }));

const makeWatchlistBars = (
  entries: ReadonlyArray<readonly [string, SymbolBarsState]>
): WatchlistBars => ({
  retry: vi.fn(),
  states: new Map(entries),
});

describe("WatchlistTechnicals", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders loading and error states explicitly when no bars are ready", () => {
    // Missing map entry defaults to "loading".
    const loadingBars = makeWatchlistBars([]);
    act(() => {
      root.render(
        <WatchlistTechnicals
          bars={loadingBars}
          symbols={["NVDA"]}
          totalSymbols={1}
        />
      );
    });
    expect(container.textContent).toContain(
      "Waiting for daily bars to finish loading…"
    );

    const failedBars = makeWatchlistBars([
      ["NVDA", { code: "TIMEOUT", message: "IBKR busy", type: "error" }],
    ]);
    act(() => {
      root.render(
        <WatchlistTechnicals
          bars={failedBars}
          symbols={["NVDA"]}
          totalSymbols={1}
        />
      );
    });
    expect(container.textContent).toContain(
      "No symbol bars loaded. Retry failed symbols above."
    );
  });

  it("renders technical indicators, cap disclosure, filter pills, sorting, and chart links", () => {
    const bullish = makeBars(
      Array.from({ length: 65 }, (_, i) => 100 + i * 1.5),
      (i) => (i === 64 ? 2000 : 1000)
    );
    const bearish = makeBars(
      Array.from({ length: 65 }, (_, i) => 200 - i * 1.5),
      () => null
    );
    const shortHistory = makeBars([50]);
    const neutralFlat = makeBars(Array.from({ length: 60 }, () => 100));

    const bars = makeWatchlistBars([
      ["NVDA", { bars: bullish, closes: bullish, type: "ready" }],
      ["BABA", { bars: bearish, closes: bearish, type: "ready" }],
      ["NEW", { bars: shortHistory, closes: shortHistory, type: "ready" }],
      ["FLAT", { bars: neutralFlat, closes: neutralFlat, type: "ready" }],
    ]);

    act(() => {
      root.render(
        <WatchlistTechnicals
          bars={bars}
          symbols={["NVDA", "BABA", "NEW", "FLAT"]}
          totalSymbols={15}
        />
      );
    });

    expect(container.textContent).toContain("first 4 of 15 symbols");
    expect(container.textContent).toContain("4 of 4 ready symbols shown");
    expect(container.textContent).toContain("Strong bullish");
    expect(container.textContent).toContain("Strong bearish");
    expect(container.textContent).toContain("Insufficient history");
    expect(container.textContent).toContain("Overbought (>70)");
    expect(container.textContent).toContain("Oversold (<30)");
    expect(container.textContent).toContain("No volume in bar feed");
    expect(container.textContent).toContain("Flat range");
    expect(container.textContent).toContain("Need 15+ bars");
    expect(container.textContent).toContain("Need 50+ bars");
    expect(container.textContent).toContain("Need 35+ bars");
    expect(container.textContent).toContain("Need 20+ bars");
    expect(container.textContent).toContain("Need 2+ bars");

    const chartLink = container.querySelector<HTMLAnchorElement>(
      'a[aria-label="Open NVDA chart"]'
    );
    expect(chartLink?.getAttribute("href")).toBe("/charts?symbol=NVDA");

    // Click RSI < 30 filter pill.
    const findButton = (text: string) =>
      [...container.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === text
      );

    act(() => {
      findButton("RSI < 30")?.click();
    });
    expect(container.textContent).toContain("1 of 4 ready symbols shown");
    expect(
      container.querySelector('a[aria-label="Open NVDA chart"]')
    ).toBeNull();
    expect(
      container.querySelector('a[aria-label="Open BABA chart"]')
    ).not.toBeNull();

    // Filter to MACD cross -> empty filtered state.
    act(() => {
      findButton("MACD cross")?.click();
    });
    expect(container.textContent).toContain(
      "No symbols match the MACD cross filter."
    );

    // Return to All and click every sortable column header.
    act(() => {
      findButton("All")?.click();
    });
    for (const header of [
      "Symbol",
      "Close",
      "1D %",
      "RSI 14",
      "EMA 20/50",
      "MACD",
      "RVOL 20",
      "BB %B",
      "Regime",
    ]) {
      act(() => {
        findButton(header)?.click();
      });
    }
  });

  it("renders empty-bars symbol row and bullish/bearish MACD cross styles cleanly", () => {
    const empty: DailyBar[] = [];
    const turnUp: number[] = [];
    for (let i = 0; i < 40; i += 1) turnUp.push(200 - i * 1.0 - i * i * 0.02);
    const bottom = turnUp.at(-1) as number;
    for (let i = 1; i <= 25; i += 1) turnUp.push(bottom + i * 3.5);

    const turnDown: number[] = [];
    for (let i = 0; i < 40; i += 1) turnDown.push(100 + i * 1.0 + i * i * 0.02);
    const peak = turnDown.at(-1) as number;
    for (let i = 1; i <= 25; i += 1) turnDown.push(peak - i * 3.5);

    // Find exact prefix lengths that trigger bullish and bearish crosses.
    let bullBars = makeBars(turnUp);
    let bearBars = makeBars(turnDown);
    for (let len = 41; len <= turnUp.length; len += 1) {
      bullBars = makeBars(turnUp.slice(0, len));
      bearBars = makeBars(turnDown.slice(0, len));
      act(() => {
        root.render(
          <WatchlistTechnicals
            bars={makeWatchlistBars([
              ["EMPTY", { bars: empty, closes: empty, type: "ready" }],
              ["UP", { bars: bullBars, closes: bullBars, type: "ready" }],
              ["DN", { bars: bearBars, closes: bearBars, type: "ready" }],
            ])}
            symbols={["EMPTY", "UP", "DN"]}
            totalSymbols={3}
          />
        );
      });
      if (
        container.textContent?.includes("Bullish cross") &&
        container.textContent?.includes("Bearish cross")
      )
        break;
    }
    expect(container.textContent).toContain("No bars");
    expect(container.textContent).toContain("Bullish cross");
    expect(container.textContent).toContain("Bearish cross");
  });
});
