// @vitest-environment jsdom
import {
  type ApiClient,
  MACRO_REENTRY_HY_OAS_FRED_ID,
  MACRO_REENTRY_RESEARCH_GRADE,
  MACRO_REENTRY_RESEARCH_ONLY_NOTE,
  type MacroReentryOutput,
} from "@darkfactory/api";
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
  createBrowserMacroReentryGateway,
  MACRO_REENTRY_REFRESH_MS,
  MacroReentryCard,
} from "./macro-reentry-card.tsx";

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

const aligned = (): MacroReentryOutput => ({
  asOf: "2026-12-16",
  generatedAt: "2026-12-16T15:00:00.000Z",
  passedCount: 3,
  reentryActive: true,
  researchGrade: MACRO_REENTRY_RESEARCH_GRADE,
  researchOnlyNote: MACRO_REENTRY_RESEARCH_ONLY_NOTE,
  signals: {
    dxy: {
      ageDays: 1,
      change: -1.25,
      changePct: -1.21,
      conditionMet: true,
      latestValue: 102.25,
      observationDate: "2026-12-15",
      priorDate: "2026-12-08",
      priorValue: 103.5,
      reason: null,
      stale: false,
      status: "pass",
    },
    hyOas: {
      ageDays: 2,
      changeBps: -18,
      changePctPts: -0.18,
      conditionMet: true,
      fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
      latestValue: 3.34,
      observationDate: "2026-12-14",
      priorDate: "2026-12-07",
      priorValue: 3.52,
      reason: null,
      stale: false,
      status: "pass",
    },
    kreVsSpy: {
      ageDays: 1,
      conditionMet: true,
      kreLastDate: "2026-12-15",
      kreLatest: 62.1,
      krePrior: 60,
      kreReturnPct: 3.5,
      kreUp: true,
      observationDate: "2026-12-15",
      outperformingSpy: true,
      priorDate: "2026-12-08",
      reason: null,
      relativeReturnPct: 2.5,
      spyLastDate: "2026-12-15",
      spyLatest: 606,
      spyPrior: 600,
      spyReturnPct: 1,
      stale: false,
      status: "pass",
    },
  },
  skewReason: null,
  staleLimitDays: 5,
  status: "reentry_aligned",
  totalCount: 3,
});

const mount = async (element: React.ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

describe("MacroReentryCard", () => {
  it("renders aligned 3/3 Turn / Risk-On Re-Entry state with guardrail and FRED date", async () => {
    const get = vi.fn(async () => aligned());
    const container = await mount(<MacroReentryCard gateway={{ get }} />);

    expect(
      container
        .querySelector('[data-workspace="macro-reentry"]')
        ?.getAttribute("data-macro-reentry-status")
    ).toBe("reentry_aligned");
    expect(container.textContent).toContain("3/3 Turn / Risk-On Re-Entry");
    expect(container.textContent).toContain("FRED BAMLH0A0HYM2");
    expect(container.textContent).toContain(
      "FRED obs: 2026-12-07 → 2026-12-14"
    );
    expect(container.textContent).toContain("1w -18.0 bps (-0.180% pts)");
    expect(container.textContent).toContain("KRE +3.50%");
    expect(container.textContent).toContain("SPY +1.00%");
    expect(container.textContent).toContain("Rel +2.50%");
    expect(container.textContent).toContain("Fresh (1 day old)");
    expect(container.textContent).toContain("Fresh (2 days old)");
    expect(container.textContent).toContain("Research grade: not graded");
    expect(
      container.querySelector("[data-macro-reentry-guardrail]")?.textContent
    ).toBe(MACRO_REENTRY_RESEARCH_ONLY_NOTE);
  });

  it("renders partial not_aligned, stale with skew/lag warnings, and incomplete missing states", async () => {
    const partial: MacroReentryOutput = {
      ...aligned(),
      passedCount: 1,
      reentryActive: false,
      signals: {
        ...aligned().signals,
        dxy: {
          ...aligned().signals.dxy,
          change: 0.4,
          changePct: 0.39,
          conditionMet: false,
          status: "fail",
        },
        hyOas: {
          ...aligned().signals.hyOas,
          changeBps: 12.5,
          changePctPts: 0.125,
          conditionMet: false,
          status: "fail",
        },
      },
      status: "not_aligned",
    };
    const partialEl = await mount(
      <MacroReentryCard gateway={{ get: async () => partial }} />
    );
    expect(partialEl.textContent).toContain("1/3 Not Aligned");
    expect(partialEl.textContent).toContain("1w +0.40 (+0.39%)");
    expect(partialEl.textContent).toContain("1w +12.5 bps (+0.125% pts)");

    const staleAndSkewed: MacroReentryOutput = {
      ...aligned(),
      passedCount: 1,
      reentryActive: false,
      signals: {
        dxy: {
          ...aligned().signals.dxy,
          ageDays: 7,
          reason: "Stale: DXY observation (2026-12-09) is 7 calendar days old.",
          stale: true,
          status: "stale",
        },
        hyOas: {
          ...aligned().signals.hyOas,
          ageDays: 6,
          reason:
            "Stale: FRED HY_OAS observation (2026-12-10) is 6 calendar days old.",
          stale: true,
          status: "stale",
        },
        kreVsSpy: {
          ...aligned().signals.kreVsSpy,
          kreLastDate: "2026-12-11",
          reason: "Stale: KRE and SPY latest dates do not match.",
          spyLastDate: "2026-12-15",
          stale: true,
          status: "stale",
        },
      },
      skewReason: "Cross-signal skew: DXY lags KRE/SPY by 4 days.",
      status: "stale",
    };
    const staleEl = await mount(
      <MacroReentryCard gateway={{ get: async () => staleAndSkewed }} />
    );
    expect(staleEl.textContent).toContain("Stale (1/3)");
    expect(staleEl.textContent).toContain("Stale (7 days old; limit 5d)");
    expect(staleEl.textContent).toContain("Latest stored dates differ");
    expect(
      staleEl.querySelector("[data-macro-reentry-skew]")?.textContent
    ).toBe(staleAndSkewed.skewReason);

    const incomplete: MacroReentryOutput = {
      ...aligned(),
      passedCount: 0,
      reentryActive: false,
      signals: {
        dxy: {
          ageDays: null,
          change: null,
          changePct: null,
          conditionMet: null,
          latestValue: null,
          observationDate: null,
          priorDate: null,
          priorValue: null,
          reason: "Missing: no stored DXY daily closes available.",
          stale: false,
          status: "missing",
        },
        hyOas: {
          ageDays: 2,
          changeBps: null,
          changePctPts: null,
          conditionMet: null,
          fredSeriesId: MACRO_REENTRY_HY_OAS_FRED_ID,
          latestValue: null,
          observationDate: "2026-12-14",
          priorDate: null,
          priorValue: null,
          reason: "Missing: no HY_OAS 1w prior.",
          stale: false,
          status: "missing",
        },
        kreVsSpy: {
          ageDays: null,
          conditionMet: null,
          kreLastDate: null,
          kreLatest: null,
          krePrior: null,
          kreReturnPct: null,
          kreUp: null,
          observationDate: null,
          outperformingSpy: null,
          priorDate: null,
          reason: "Missing: KRE daily series is not stored yet.",
          relativeReturnPct: null,
          spyLastDate: "2026-12-15",
          spyLatest: null,
          spyPrior: null,
          spyReturnPct: null,
          stale: false,
          status: "missing",
        },
      },
      status: "incomplete",
    };
    const incEl = await mount(
      <MacroReentryCard gateway={{ get: async () => incomplete }} />
    );
    expect(incEl.textContent).toContain("Incomplete (0/3)");
    expect(incEl.textContent).toContain("Obs: no stored observation");
    expect(incEl.textContent).toContain("FRED obs: 2026-12-14 (no 1w prior)");
    expect(incEl.textContent).toContain("No observation date stored");
    expect(incEl.textContent).toContain("KRE none vs SPY 2026-12-15");

    // Also cover spyLastDate === null when kreLastDate !== null
    const noSpy: MacroReentryOutput = {
      ...incomplete,
      signals: {
        ...incomplete.signals,
        kreVsSpy: {
          ...incomplete.signals.kreVsSpy,
          kreLastDate: "2026-12-15",
          spyLastDate: null,
        },
      },
    };
    const noSpyEl = await mount(
      <MacroReentryCard gateway={{ get: async () => noSpy }} />
    );
    expect(noSpyEl.textContent).toContain("KRE 2026-12-15 vs SPY none");
  });

  it("handles loading, forbidden, error with retry, manual refresh, periodic refresh, and stale overlapping responses", async () => {
    vi.useFakeTimers();
    let resolveFirst!: (value: MacroReentryOutput) => void;
    let rejectSecond!: (error: unknown) => void;
    const get = vi
      .fn<() => Promise<MacroReentryOutput>>()
      .mockImplementationOnce(
        () =>
          new Promise<MacroReentryOutput>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(aligned())
      .mockImplementationOnce(
        () =>
          new Promise<MacroReentryOutput>((_, reject) => {
            rejectSecond = reject;
          })
      )
      .mockResolvedValueOnce(aligned());

    const container = await mount(<MacroReentryCard gateway={{ get }} />);
    expect(container.textContent).toContain(
      "Loading weekly macro re-entry checklist"
    );

    // Resolve initial load -> ready
    await act(async () => {
      resolveFirst(aligned());
      await Promise.resolve();
    });
    expect(container.textContent).toContain("3/3 Turn / Risk-On Re-Entry");

    // Periodic refresh fails -> retains last loaded data with refresh error banner
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MACRO_REENTRY_REFRESH_MS);
    });
    expect(container.textContent).toContain(
      "Refresh failed; showing the last loaded data."
    );

    // Click Refresh button -> clears refresh error
    const refreshBtn = container.querySelector("button");
    expect(refreshBtn?.textContent).toContain("Refresh");
    await act(async () => {
      refreshBtn?.click();
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain("Refresh failed");

    // Overlap: start slow rejecting request, then trigger newer request that succeeds first
    await act(async () => {
      refreshBtn?.click();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MACRO_REENTRY_REFRESH_MS);
    });
    await act(async () => {
      rejectSecond(new Error("late failure ignored"));
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain("late failure ignored");
  });

  it("ignores late resolving response when superseded and handles initial error + retry + forbidden", async () => {
    let resolveFirst!: (value: MacroReentryOutput) => void;
    const get = vi
      .fn<() => Promise<MacroReentryOutput>>()
      .mockRejectedValueOnce(new Error("initial boom"))
      .mockImplementationOnce(
        () =>
          new Promise<MacroReentryOutput>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(aligned());

    const container = await mount(<MacroReentryCard gateway={{ get }} />);
    expect(container.textContent).toContain(
      "Macro re-entry checklist did not load"
    );

    const retryBtn = container.querySelector("button");
    await act(async () => {
      retryBtn?.click();
      await Promise.resolve();
    });
    // Click Retry again before first resolves so first resolution is superseded
    await act(async () => {
      container.querySelector("button")?.click();
      await Promise.resolve();
    });
    await act(async () => {
      resolveFirst(aligned());
      await Promise.resolve();
    });
    expect(container.textContent).toContain("3/3 Turn / Risk-On Re-Entry");

    // Forbidden renders OperatorAccessRequired
    const forbiddenEl = await mount(
      <MacroReentryCard
        gateway={{
          get: async () => {
            throw Object.assign(new Error("Forbidden"), { code: "FORBIDDEN" });
          },
        }}
      />
    );
    expect(
      forbiddenEl
        .querySelector('[data-workspace="macro-reentry"]')
        ?.getAttribute("data-macro-reentry-status")
    ).toBe("forbidden");
  });

  it("constructs default browser gateway via createApiClient and calls macroReentry.get", async () => {
    const getMock = vi.fn(async () => aligned());
    runtime.client = {
      macroReentry: { get: getMock },
    } as unknown as ApiClient;

    const gw = createBrowserMacroReentryGateway();
    expect(await gw.get()).toEqual(aligned());
    expect(await gw.get()).toEqual(aligned());
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(getMock).toHaveBeenCalledTimes(2);

    const container = await mount(<MacroReentryCard />);
    expect(container.textContent).toContain("3/3 Turn / Risk-On Re-Entry");
  });
});
