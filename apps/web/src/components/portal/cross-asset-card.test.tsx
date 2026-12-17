// @vitest-environment jsdom
import type { ApiClient, CrossAssetOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  client: null as ApiClient | null,
  origins: [] as string[],
}));

vi.mock("@darkfactory/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@darkfactory/api")>()),
  createApiClient: vi.fn((options: Readonly<{ baseUrl: string }>) => {
    runtime.origins.push(options.baseUrl);
    return runtime.client as ApiClient;
  }),
}));

import {
  CROSS_ASSET_REFRESH_MS,
  CrossAssetCard,
  createBrowserCrossAssetGateway,
} from "./cross-asset-card.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  runtime.client = null;
  runtime.origins.length = 0;
  vi.useRealTimers();
});

const inputs = (...pairs: [string, string | null][]) =>
  pairs.map(([id, lastDate]) => ({ id, lastDate }));
const common = { reason: null, stale: false, status: "ok" as const };

const ready = (): CrossAssetOutput => ({
  asOf: "2026-12-14",
  btcGold: {
    ...common,
    cross: "up",
    grade: "not supported",
    inputs: inputs(["BTC-USD", "2026-12-13"], ["GC=F", "2026-12-11"]),
    lastDownCross: { btcLow: 76_189.88, lowBroken: true, week: "2026-10-26" },
    previousRoc4: -3.1,
    ratio: 12.7,
    roc4: 2.5,
    side: "above",
    week: "2026-12-07",
  },
  hgxPeak: {
    ...common,
    grade: "not graded",
    hgxChangePct: -24.72,
    inputs: inputs(["HGX", "2026-12-11"], ["SPX", "2026-12-11"]),
    peakClose: 834.81,
    peakDate: "2024-10-18",
    spxChangePct: 20.49,
    tradingDaysSincePeak: 538,
  },
  kwebDxy: {
    ...common,
    correlation20: -0.1,
    correlation60: -0.85,
    date: "2026-12-11",
    dxyChange20Pct: 2.27,
    dxyDown: true,
    dxyStretched: true,
    grade: "not graded",
    inputs: inputs(["KWEB", "2026-12-11"], ["DXY", "2026-12-11"]),
    kwebBullishReversal: true,
    kwebNewLow: false,
    setup: false,
  },
  researchOnlyNote: "Research context only. Not a trade signal.",
  spxDbc: {
    ...common,
    change52wPct: null,
    distancePct: -65.6,
    grade: "not graded",
    inputs: inputs(["SPX", "2026-12-11"], ["DBC", "2026-12-11"]),
    ratio: 245.95,
    side: "below",
    trend: 714.99,
    week: "2026-12-07",
  },
  spxHgx: {
    ...common,
    correlation: -0.46,
    grade: "weak",
    inputs: inputs(["SPX", "2026-12-11"], ["HGX", "2026-12-11"]),
    previousCorrelation: -0.56,
    week: "2026-12-07",
    weeksBelowZero: 8,
  },
  usoScan: {
    ...common,
    date: "2026-12-11",
    flaggedCount: 1,
    grade: "not graded",
    inputs: inputs(["USO", "2026-12-11"], ["SOXX", null]),
    rows: [
      { correlation: -0.8, flagged: true, id: "JETS" },
      { correlation: 0.05, flagged: false, id: "XLC" },
      { correlation: null, flagged: false, id: "SOXX" },
    ],
  },
});

/** Every other branch: down cross, unbroken low, no streak, above the line, null values. */
const variant = (): CrossAssetOutput => {
  const base = ready();
  return {
    ...base,
    btcGold: {
      ...base.btcGold,
      cross: null,
      lastDownCross: null,
      roc4: -1,
      side: "below",
    },
    kwebDxy: {
      ...base.kwebDxy,
      correlation20: null,
      dxyDown: null,
      setup: true,
    },
    spxDbc: {
      ...base.spxDbc,
      change52wPct: 4.5,
      distancePct: 0,
      side: "above",
      stale: true,
    },
    spxHgx: { ...base.spxHgx, correlation: 0.3, weeksBelowZero: 0 },
    usoScan: {
      ...base.usoScan,
      flaggedCount: 0,
      inputs: inputs(["USO", null]),
      rows: [{ correlation: null, flagged: false, id: "XLE" }],
    },
  };
};

const unavailable = (): CrossAssetOutput => {
  const base = ready();
  const off = {
    reason: "HGX not stored",
    status: "insufficient_data" as const,
  };
  return {
    ...base,
    btcGold: {
      ...base.btcGold,
      ...off,
      lastDownCross: { btcLow: 1, lowBroken: false, week: "2026-10-26" },
    },
    hgxPeak: { ...base.hgxPeak, ...off, tradingDaysSincePeak: null },
    kwebDxy: { ...base.kwebDxy, ...off },
    spxDbc: { ...base.spxDbc, ...off },
    spxHgx: { ...base.spxHgx, ...off, weeksBelowZero: null },
    usoScan: { ...base.usoScan, ...off, flaggedCount: null, rows: [] },
  };
};

const mount = async (get: () => Promise<CrossAssetOutput>) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<CrossAssetCard gateway={{ get }} />));
  return container;
};

const row = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-cross-asset-row="${id}"]`)?.textContent ?? "";

describe("CrossAssetCard", () => {
  it("shows the six readouts with their grades and input dates", async () => {
    const container = await mount(async () => ready());
    expect(container.querySelector("h2")?.textContent).toBe(
      "Cross-asset readouts"
    );
    expect(row(container, "btc-gold")).toContain("+2.50%");
    expect(row(container, "btc-gold")).toContain("above 0, crossed up");
    expect(row(container, "btc-gold")).toContain("BTC low 76189.88: broken");
    expect(row(container, "btc-gold")).toContain(
      "Data to 2026-12-11 · research grade: not supported"
    );
    expect(row(container, "spx-hgx")).toContain("below 0 for 8 weeks");
    expect(row(container, "hgx-peak")).toContain("538 trading days");
    expect(row(container, "hgx-peak")).toContain("HGX -24.72%, SPX +20.49%");
    expect(row(container, "uso-scan")).toContain("1 of 3 at -0.75 or lower");
    expect(row(container, "uso-scan")).toContain("lowest JETS -0.80, XLC 0.05");
    expect(row(container, "kweb-dxy")).toContain("setup: no");
    expect(row(container, "spx-dbc")).toContain("-65.60%");
    expect(row(container, "spx-dbc")).toContain(
      "below the line; 52-week change not computed (no week 52 weeks earlier)"
    );
    expect(container.textContent).toContain(
      "Research context only. Not a trade signal."
    );
  });

  it("shows the other states and the unavailable reason", async () => {
    const other = await mount(async () => variant());
    expect(row(other, "btc-gold")).toContain("below 0");
    expect(row(other, "btc-gold")).not.toContain("crossed");
    expect(row(other, "spx-hgx")).toContain("at or above 0");
    expect(row(other, "uso-scan")).toContain(
      "lowest none: no ETF has 20 shared dates"
    );
    expect(row(other, "uso-scan")).toContain("Data to no data");
    expect(row(other, "kweb-dxy")).toContain("setup: yes");
    expect(row(other, "kweb-dxy")).toContain("DXY down not computed");
    expect(row(other, "spx-dbc")).toContain(
      "above the line; 52-week change +4.50%"
    );
    expect(row(other, "spx-dbc")).toContain("· stale");
    const off = await mount(async () => unavailable());
    expect(
      off.querySelectorAll('[data-cross-asset-status="insufficient_data"]')
    ).toHaveLength(6);
    expect(row(off, "hgx-peak")).toContain("not computedHGX not stored");
  });

  it("shows loading, then an operator notice on FORBIDDEN", async () => {
    let reject: (error: unknown) => void = () => undefined;
    const container = await mount(
      () =>
        new Promise<CrossAssetOutput>((_resolve, fail) => {
          reject = fail;
        })
    );
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Loading cross-asset readouts…"
    );
    await act(async () => reject({ code: "FORBIDDEN" }));
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Operator access required."
    );
  });

  it("retries after an error and keeps the last data when a refresh fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const get = vi
      .fn<() => Promise<CrossAssetOutput>>()
      .mockRejectedValueOnce(new Error(" Storage down "))
      .mockResolvedValueOnce(ready())
      .mockRejectedValueOnce(null)
      .mockResolvedValue(ready());
    const container = await mount(get);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Cross-asset readouts did not load: Storage down"
    );
    await act(async () => container.querySelector("button")?.click());
    expect(row(container, "btc-gold")).toContain("+2.50%");
    await act(async () => {
      vi.advanceTimersByTime(CROSS_ASSET_REFRESH_MS);
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Refresh failed; showing the last loaded data. Request failed."
    );
    expect(row(container, "btc-gold")).toContain("+2.50%");
  });

  it("creates the browser client once and uses it by default", async () => {
    const get = vi.fn(async () => ready());
    runtime.client = { crossAsset: { get } } as unknown as ApiClient;
    const gateway = createBrowserCrossAssetGateway();
    await gateway.get();
    await gateway.get();
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(get).toHaveBeenCalledWith({});
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<CrossAssetCard />));
    expect(row(container, "spx-hgx")).toContain("-0.46");
  });
});
