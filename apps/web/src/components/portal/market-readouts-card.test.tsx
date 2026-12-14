// @vitest-environment jsdom
import type { ApiClient, MarketReadoutsGetOutput } from "@darkfactory/api";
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
  createBrowserMarketReadoutsGateway,
  MarketReadoutsCard,
  type MarketReadoutsGateway,
} from "./market-readouts-card.tsx";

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
});

const render = async (gateway?: MarketReadoutsGateway) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      gateway === undefined ? (
        <MarketReadoutsCard />
      ) : (
        <MarketReadoutsCard gateway={gateway} />
      )
    )
  );
  return container;
};

const ready = (
  overrides: Partial<MarketReadoutsGetOutput> = {}
): MarketReadoutsGetOutput => ({
  generatedAt: "2026-12-14T15:00:00.000Z",
  gradesAsOf: "2026-12-14",
  ndxCorrections: {
    asOf: "2026-12-11",
    corrections: [
      {
        confirmedDate: "2026-03-02",
        topClose: 520.1,
        topDate: "2026-02-10",
      },
    ],
    count: 1,
    grade: "descriptive",
    reason: null,
    stale: false,
    state: "fewer_than_three",
    year: 2026,
  },
  postMidterm: {
    anchorDate: "2026-09-30",
    asOf: "2026-12-11",
    endDate: "2027-06-30",
    grade: "weak",
    reason: null,
    returnPct: -0.0765,
    stale: false,
    startDate: "2026-09-30",
    state: "active",
  },
  qqqIvHv: {
    asOf: "2026-12-11",
    grade: "not_supported",
    ratio: 0.82,
    realizedVol: 22.1,
    reason: null,
    stale: false,
    state: "at_or_above",
    threshold: 0.65,
    vxn: 18.12,
  },
  santaClaus: {
    anchorDate: "2026-12-23",
    asOf: "2026-12-11",
    endDate: "2027-01-05",
    firstDate: "2026-12-24",
    grade: "strong",
    reason: null,
    result: null,
    returnPct: null,
    season: 2026,
    stale: false,
    state: "upcoming",
    warningGrade: "not_supported",
  },
  spyTrend: {
    asOf: "2026-12-11",
    gammaFlip: {
      asOf: "2026-12-11T21:00:00.000Z",
      flip: 580,
      reason: null,
      spot: 590,
      spotVsFlip: "above",
      stale: false,
    },
    grade: "not_tested",
    reason: null,
    slopePct: 0.0012,
    sma5: 600.12,
    sma5Previous: 599.4,
    stale: false,
    state: "rising",
  },
  today: "2026-12-14",
  ...overrides,
});

const row = (container: HTMLElement, id: string): HTMLElement =>
  container.querySelector(`[data-readout="${id}"]`) as HTMLElement;
const stateOf = (container: HTMLElement, id: string): string | null =>
  row(container, id).querySelector("[data-readout-state]")?.textContent ?? null;

describe("MarketReadoutsCard", () => {
  it("shows each readout's state, numbers, data date and evidence grade", async () => {
    const container = await render({ get: async () => ready() });
    expect(stateOf(container, "qqq-iv-hv")).toBe("At or above 0.65");
    expect(row(container, "qqq-iv-hv").textContent).toContain(
      "VXN 18.12 / QQQ 21-day realized 22.10% = 0.82"
    );
    expect(row(container, "qqq-iv-hv").textContent).toContain(
      "Evidence: not supported"
    );
    expect(stateOf(container, "santa-claus")).toBe("Upcoming");
    expect(row(container, "santa-claus").textContent).toContain(
      "window 2026-12-24 to 2027-01-05"
    );
    expect(row(container, "santa-claus").textContent).toContain(
      "Evidence: strong"
    );
    expect(stateOf(container, "post-midterm")).toBe("Active");
    expect(row(container, "post-midterm").textContent).toContain(
      "Since the 2026-09-30 close: -7.65%"
    );
    expect(stateOf(container, "ndx-corrections")).toBe("Fewer than 3");
    expect(row(container, "ndx-corrections").textContent).toContain(
      "2026: 1 correction of 10% or more."
    );
    expect(row(container, "ndx-corrections").textContent).toContain(
      "Top 2026-02-10 at 520.10, confirmed 2026-03-02"
    );
    expect(stateOf(container, "spy-trend")).toBe("Rising");
    expect(row(container, "spy-trend").textContent).toContain("(+0.12%)");
    expect(
      row(container, "spy-trend").querySelector("[data-readout-gamma]")
        ?.textContent
    ).toBe(
      "SPY spot 590.00 is above the gamma flip 580.00 (gamma 2026-12-11 21:00 UTC)."
    );
    expect(row(container, "spy-trend").textContent).toContain(
      "Data to 2026-12-11."
    );
    expect(container.querySelector("[data-readout-stale]")).toBeNull();
    expect(container.textContent).toContain(
      "Research readouts only. Not a trade signal."
    );
  });

  it("shows unavailable, stale, closed and inactive states", async () => {
    const base = ready();
    const container = await render({
      get: async () =>
        ready({
          ndxCorrections: {
            ...base.ndxCorrections,
            asOf: null,
            corrections: [],
            count: null,
            reason: "No stored QQQ closes.",
            stale: true,
            state: "unavailable",
            year: null,
          },
          postMidterm: {
            ...base.postMidterm,
            anchorDate: null,
            endDate: "2031-06-30",
            returnPct: null,
            startDate: "2030-09-30",
            state: "inactive",
          },
          qqqIvHv: {
            ...base.qqqIvHv,
            ratio: null,
            realizedVol: null,
            reason: "No stored VXN closes.",
            state: "unavailable",
            vxn: null,
          },
          santaClaus: {
            ...base.santaClaus,
            result: "no_rally",
            returnPct: -0.004,
            stale: true,
            state: "closed",
          },
          spyTrend: {
            ...base.spyTrend,
            gammaFlip: {
              asOf: null,
              flip: null,
              reason: "Market context read failed.",
              spot: null,
              spotVsFlip: null,
              stale: false,
            },
            slopePct: null,
            sma5: null,
            sma5Previous: null,
            state: "unavailable",
          },
        }),
    });
    expect(stateOf(container, "qqq-iv-hv")).toBe("No reading");
    expect(row(container, "qqq-iv-hv").textContent).toContain(
      "No stored VXN closes."
    );
    expect(stateOf(container, "santa-claus")).toBe("Closed: no rally");
    expect(row(container, "santa-claus").textContent).toContain(
      "Return -0.40%."
    );
    expect(row(container, "santa-claus").textContent).toContain(
      "A missing rally as a warning: Evidence: not supported."
    );
    expect(
      row(container, "santa-claus").querySelector("[data-readout-stale]")
    ).not.toBeNull();
    expect(stateOf(container, "post-midterm")).toBe("Inactive");
    expect(row(container, "post-midterm").textContent).toContain(
      "Next window 2030-09-30 to 2031-06-30."
    );
    expect(stateOf(container, "ndx-corrections")).toBe("No reading");
    expect(row(container, "ndx-corrections").textContent).toContain(
      "No data date."
    );
    expect(stateOf(container, "spy-trend")).toBe("No reading");
    expect(row(container, "spy-trend").textContent).toContain(
      "Gamma flip: Market context read failed."
    );
  });

  it("labels the other states", async () => {
    const base = ready();
    const container = await render({
      get: async () =>
        ready({
          ndxCorrections: {
            ...base.ndxCorrections,
            corrections: [],
            count: 3,
            state: "three_or_more",
          },
          postMidterm: {
            ...base.postMidterm,
            returnPct: null,
            state: "unavailable",
          },
          qqqIvHv: { ...base.qqqIvHv, state: "below_threshold" },
          santaClaus: {
            ...base.santaClaus,
            result: "rally",
            returnPct: 0.012,
            state: "closed",
          },
          spyTrend: {
            ...base.spyTrend,
            gammaFlip: {
              ...base.spyTrend.gammaFlip,
              asOf: null,
              stale: true,
            },
            state: "falling",
          },
        }),
    });
    expect(stateOf(container, "qqq-iv-hv")).toBe("Below 0.65");
    expect(stateOf(container, "santa-claus")).toBe("Closed: rally");
    expect(row(container, "santa-claus").textContent).toContain(
      "Return +1.20%."
    );
    expect(stateOf(container, "post-midterm")).toBe("No reading");
    expect(stateOf(container, "ndx-corrections")).toBe("3 or more");
    expect(row(container, "ndx-corrections").textContent).toContain(
      "2026: 3 corrections"
    );
    expect(stateOf(container, "spy-trend")).toBe("Falling");
    expect(row(container, "spy-trend").textContent).toContain(
      "the gamma flip 580.00. Market context is stale."
    );

    const flat = await render({
      get: async () =>
        ready({
          santaClaus: {
            ...base.santaClaus,
            returnPct: 0.002,
            state: "open",
          },
          spyTrend: {
            ...base.spyTrend,
            gammaFlip: {
              ...base.spyTrend.gammaFlip,
              reason: null,
              spotVsFlip: null,
            },
            state: "flat",
          },
        }),
    });
    expect(stateOf(flat, "santa-claus")).toBe("Open");
    expect(row(flat, "santa-claus").textContent).toContain(
      "Return so far +0.20%."
    );
    expect(stateOf(flat, "spy-trend")).toBe("Flat");
    expect(row(flat, "spy-trend").textContent).toContain(
      "Gamma flip: no reading"
    );
    const unavailableSanta = await render({
      get: async () =>
        ready({ santaClaus: { ...base.santaClaus, state: "unavailable" } }),
    });
    expect(stateOf(unavailableSanta, "santa-claus")).toBe("No reading");

    // A label from markets.json without a spot price.
    const noSpot = await render({
      get: async () =>
        ready({
          spyTrend: {
            ...base.spyTrend,
            gammaFlip: { ...base.spyTrend.gammaFlip, spot: null },
          },
        }),
    });
    expect(row(noSpot, "spy-trend").textContent).toContain(
      "SPY spot not received is above the gamma flip 580.00"
    );
  });

  it("shows loading, then an operator notice on FORBIDDEN", async () => {
    // The web tsconfig library has no Promise.withResolvers, so keep the executor form.
    let reject: (error: unknown) => void = () => undefined;
    const pending = new Promise<MarketReadoutsGetOutput>((_resolve, fail) => {
      reject = fail;
    });
    const container = await render({ get: () => pending });
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Loading readouts…"
    );
    await act(async () => reject({ code: "FORBIDDEN" }));
    expect(container.textContent).toContain("Operator access required.");
  });

  it("shows an error with a retry that loads again", async () => {
    const get = vi
      .fn<MarketReadoutsGateway["get"]>()
      .mockRejectedValueOnce(new Error("Gateway timed out"))
      .mockRejectedValueOnce("boom")
      .mockResolvedValueOnce(ready());
    const container = await render({ get });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Readouts could not load: Gateway timed out"
    );
    const retry = () =>
      act(async () => {
        container.querySelector("button")?.click();
      });
    await retry();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Readouts could not load: Request failed."
    );
    await retry();
    expect(stateOf(container, "qqq-iv-hv")).toBe("At or above 0.65");
  });

  it("creates the browser client once and uses it by default", async () => {
    const get = vi.fn(async () => ready());
    runtime.client = { marketReadouts: { get } } as unknown as ApiClient;
    const gateway = createBrowserMarketReadoutsGateway();
    expect(runtime.origins).toEqual([]);
    await gateway.get();
    await gateway.get();
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(get).toHaveBeenCalledWith({});

    const container = await render();
    expect(stateOf(container, "spy-trend")).toBe("Rising");
  });
});
