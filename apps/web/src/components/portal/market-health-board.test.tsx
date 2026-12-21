// @vitest-environment jsdom
import type { MarketHealthSnapshotOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  MarketHealthBoard,
  summarizeHealthBoardStatus,
} from "./market-health-board.tsx";
import type { MarketHealthGateway } from "./market-health-client.ts";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];

beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

const mount = async (element: React.ReactElement): Promise<HTMLDivElement> => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(element);
  });
  return host;
};

const SAMPLE_SNAPSHOT: MarketHealthSnapshotOutput = {
  generatedAt: "2026-12-03T16:00:00.000Z",
  tickers: [
    {
      asOf: "2026-12-03T15:59:00.000Z",
      dayChange: 18.25,
      dayChangePct: 0.3,
      dayHigh: 6050,
      dayLow: 6010,
      group: "futures",
      href: "/charts?symbol=ES&secType=CONTFUT&exchange=CME",
      lastPrice: 6042.5,
      name: "S&P 500 E-mini",
      note: "IBKR historical bars (delayed)",
      previousClose: 6024.25,
      rangePosition: 0.81,
      source: "ibkr",
      sparkline: [6024.25, 6030, 6042.5],
      status: "ibkr_delayed",
      symbol: "ES",
      unit: "points",
    },
    {
      asOf: "2026-12-03T15:58:00.000Z",
      dayChange: -1.5,
      dayChangePct: -0.25,
      dayHigh: 605,
      dayLow: 599,
      group: "etf",
      href: "/stock/SPY",
      lastPrice: 602.4,
      name: "SPDR S&P 500 ETF",
      note: "Yahoo Finance delayed quote",
      previousClose: 603.9,
      rangePosition: 0.57,
      source: "yahoo",
      sparkline: [603.9, 603.1, 602.4],
      status: "yahoo_delayed",
      symbol: "SPY",
      unit: "price",
    },
    {
      asOf: "2026-12-03T15:58:00.000Z",
      dayChange: 6.5,
      dayChangePct: 1.02,
      dayHigh: 655.06,
      dayLow: 640.93,
      group: "macro",
      href: "/stock/BWET",
      lastPrice: 645,
      name: "Tanker Freight / Shipping (Breakwave ETF)",
      note: "Yahoo Finance delayed quote",
      previousClose: 638.5,
      rangePosition: 0.29,
      source: "yahoo",
      sparkline: [638.5, 641.2, 645],
      status: "yahoo_delayed",
      symbol: "BWET",
      unit: "price",
    },
    {
      asOf: null,
      dayChange: null,
      dayChangePct: null,
      dayHigh: null,
      dayLow: null,
      group: "macro",
      href: null,
      lastPrice: null,
      name: "US Dollar Index",
      note: "No quote returned from IBKR or Yahoo",
      previousClose: null,
      rangePosition: null,
      source: null,
      sparkline: [],
      status: "no_quote",
      symbol: "DXY",
      unit: "points",
    },
    {
      asOf: "2026-12-03T15:55:00.000Z",
      dayChange: 0,
      dayChangePct: 0,
      dayHigh: 4.25,
      dayLow: 4.2,
      group: "macro",
      href: null,
      lastPrice: 4.22,
      name: "10Y Treasury Yield",
      note: null,
      previousClose: 4.22,
      rangePosition: 0.4,
      source: "ibkr",
      sparkline: [4.22, 4.22],
      status: "ibkr_live",
      symbol: "TNX",
      unit: "yield_pct",
    },
    {
      asOf: "2026-12-02",
      dayChange: 0.04,
      dayChangePct: 0.96,
      dayHigh: null,
      dayLow: null,
      group: "macro",
      href: null,
      lastPrice: 4.2,
      name: "US 2Y Treasury Yield (FRED DGS2)",
      note: "Stored daily (FRED DGS2)",
      previousClose: 4.16,
      rangePosition: null,
      source: "stored_daily",
      sparkline: [4.16, 4.2],
      status: "stored_daily",
      symbol: "US02Y",
      unit: "yield_pct",
    },
    {
      asOf: "2026-12-02",
      dayChange: -3.5,
      dayChangePct: null,
      dayHigh: null,
      dayLow: null,
      group: "macro",
      href: null,
      lastPrice: -12.25,
      name: "US 10Y minus 2Y yield spread (bp)",
      note: "Stored daily closes: TNX minus US02Y (bp)",
      previousClose: -8.75,
      rangePosition: null,
      source: "stored_daily",
      sparkline: [-8.75, -12.25],
      status: "stored_daily",
      symbol: "10Y-2Y",
      unit: "spread_bp",
    },
    {
      asOf: null,
      dayChange: null,
      dayChangePct: null,
      dayHigh: null,
      dayLow: null,
      group: "macro",
      href: null,
      lastPrice: 12,
      name: "Spread without a previous close",
      note: null,
      previousClose: null,
      rangePosition: null,
      source: "yahoo",
      sparkline: [],
      status: "yahoo_delayed",
      symbol: "SPRD",
      unit: "spread_bp",
    },
    {
      asOf: "2026-12-02",
      dayChange: 2.25,
      dayChangePct: null,
      dayHigh: null,
      dayLow: null,
      group: "macro",
      href: null,
      lastPrice: 18,
      name: "Positive spread change",
      note: null,
      previousClose: 15.75,
      rangePosition: null,
      source: "stored_daily",
      sparkline: [15.75, 18],
      status: "stored_daily",
      symbol: "SPRDPOS",
      unit: "spread_bp",
    },
  ],
};

describe("MarketHealthBoard", () => {
  it("summarizes board status honestly without claiming Live over delayed quotes", () => {
    const [es, spy, bwet, dxy, tnx, us02y] = SAMPLE_SNAPSHOT.tickers;
    if (
      es === undefined ||
      spy === undefined ||
      bwet === undefined ||
      dxy === undefined ||
      tnx === undefined ||
      us02y === undefined
    ) {
      throw new Error("missing sample tickers");
    }
    expect(summarizeHealthBoardStatus([])).toBe("error");
    expect(summarizeHealthBoardStatus([dxy])).toBe("error");
    expect(summarizeHealthBoardStatus(SAMPLE_SNAPSHOT.tickers)).toBe("partial");
    expect(summarizeHealthBoardStatus([es, spy, bwet])).toBe("stale");
    expect(summarizeHealthBoardStatus([us02y])).toBe("stale");
    expect(summarizeHealthBoardStatus([tnx, us02y])).toBe("stale");
    expect(summarizeHealthBoardStatus([tnx])).toBe("ready");
  });

  it("renders all three groups, honest status badges, formatted prices, and links", async () => {
    const onStatusChange = vi.fn();
    const onBusyChange = vi.fn();
    const gateway: MarketHealthGateway = {
      snapshot: vi.fn(async () => SAMPLE_SNAPSHOT),
    };

    const host = await mount(
      <MarketHealthBoard
        gateway={gateway}
        onBusyChange={onBusyChange}
        onStatusChange={onStatusChange}
      />
    );

    const text = host.textContent ?? "";
    expect(text).toContain("Index Futures (CME / CBOT)");
    expect(text).toContain("Index ETFs");
    expect(text).toContain("Volatility & Cross-Asset Macro");
    expect(text).toContain("6,042.50");
    expect(text).toContain("$602.40");
    expect(text).toContain("BWET");
    expect(text).toContain("Tanker Freight / Shipping (Breakwave ETF)");
    expect(text).toContain("$645.00");
    expect(
      host.querySelector('p[title="Tanker Freight / Shipping (Breakwave ETF)"]')
        ?.textContent
    ).toBe("Tanker Freight / Shipping (Breakwave ETF)");
    expect(text).toContain("4.22%");
    expect(text).toContain("US02Y");
    expect(text).toContain("4.20%");
    expect(text).toContain("Stored daily (FRED DGS2)");
    expect(text).toContain("10Y-2Y");
    expect(text).toContain("-12.25 bp");
    expect(text).toContain("-3.50 bp");
    expect(text).toContain("12-03 15:55 UTC");
    expect(text).toContain("2026-12-02 daily");
    expect(text).toContain("Stored daily closes: TNX minus US02Y (bp)");
    expect(text).toContain("No quote returned from IBKR or Yahoo");
    expect(text).toContain("12.00 bp");
    expect(text).toContain("+2.25 bp");
    const sprd = Array.from(host.querySelectorAll("span")).find(
      (span) => span.textContent === "SPRD"
    );
    const sprdCard = sprd?.closest(".flex-col");
    expect(sprdCard?.textContent).toContain("No change");
    expect(sprdCard?.textContent).not.toContain("bp)");
    expect(text).toContain("IBKR Delayed");
    expect(text).toContain("Yahoo Delayed");
    expect(text).toContain("Stored Daily");
    expect(text).toContain("IBKR Live");
    expect(text).toContain("No quote");
    expect(
      host.querySelectorAll('[data-health-status="stored_daily"]').length
    ).toBe(3);

    const links = Array.from(host.querySelectorAll("a"));
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/charts?symbol=ES&secType=CONTFUT&exchange=CME",
      "/stock/SPY",
      "/stock/BWET",
    ]);

    expect(onStatusChange).toHaveBeenCalledWith("partial");
    expect(onBusyChange).toHaveBeenCalledWith(true);
    expect(onBusyChange).toHaveBeenCalledWith(false);
  });

  it("renders operator access notice and reports forbidden status on FORBIDDEN", async () => {
    const onStatusChange = vi.fn();
    const gateway: MarketHealthGateway = {
      snapshot: vi.fn(async () => {
        throw { code: "FORBIDDEN", message: "Operator required" };
      }),
    };

    const host = await mount(
      <MarketHealthBoard gateway={gateway} onStatusChange={onStatusChange} />
    );

    expect(host.textContent).toContain("Operator access required");
    expect(onStatusChange).toHaveBeenCalledWith("forbidden");
  });

  it("renders error alert and retries on click", async () => {
    const snapshot = vi
      .fn<() => Promise<MarketHealthSnapshotOutput>>()
      .mockRejectedValueOnce(new Error("Upstream timeout"))
      .mockResolvedValueOnce(SAMPLE_SNAPSHOT);

    const host = await mount(<MarketHealthBoard gateway={{ snapshot }} />);

    expect(host.textContent).toContain(
      "Market health load failed: Upstream timeout"
    );

    const retry = host.querySelector("button");
    expect(retry).not.toBeNull();
    await act(async () => {
      retry?.click();
    });

    expect(host.textContent).toContain("6,042.50");
    expect(snapshot).toHaveBeenCalledTimes(2);
  });

  it("ignores late resolved or rejected snapshots after unmount", async () => {
    let resolveFirst: ((value: MarketHealthSnapshotOutput) => void) | undefined;
    const firstPromise = new Promise<MarketHealthSnapshotOutput>((resolve) => {
      resolveFirst = resolve;
    });
    const onStatusChange = vi.fn();
    const onBusyChange = vi.fn();
    await mount(
      <MarketHealthBoard
        gateway={{ snapshot: () => firstPromise }}
        onBusyChange={onBusyChange}
        onStatusChange={onStatusChange}
      />
    );
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => {
      resolveFirst?.(SAMPLE_SNAPSHOT);
      await firstPromise;
    });
    expect(onStatusChange).not.toHaveBeenCalled();

    let rejectSecond: ((reason?: unknown) => void) | undefined;
    const secondPromise = new Promise<MarketHealthSnapshotOutput>(
      (_, reject) => {
        rejectSecond = reject;
      }
    );
    await mount(
      <MarketHealthBoard
        gateway={{ snapshot: () => secondPromise }}
        onStatusChange={onStatusChange}
      />
    );
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => {
      rejectSecond?.(new Error("late failure"));
      await secondPromise.catch(() => undefined);
    });
    expect(onStatusChange).not.toHaveBeenCalled();
  });
});
