// @vitest-environment jsdom
import {
  BUFFETT_PROXY_NOTE,
  MACRO_SENTIMENT_RESEARCH_GRADE,
  MACRO_SENTIMENT_RESEARCH_ONLY_NOTE,
  type MacroSentimentOutput,
  NAAIM_PUBLIC_DELAY_DAYS,
  NAAIM_PUBLIC_DELAY_NOTE,
  YIELD_CURVE_TIMING_CONTEXT_NOTE,
} from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createBrowserMacroSentimentGateway,
  MacroSentimentCard,
  type MacroSentimentGateway,
} from "./macro-sentiment-card.tsx";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

const readyOutput = (
  overrides: Partial<MacroSentimentOutput> = {}
): MacroSentimentOutput => ({
  asOf: "2026-12-17",
  buffett: {
    alignedQuarters: 304,
    band: "extreme_above_200",
    equitiesUsdTrillions: 84.18,
    gdpUsdTrillions: 33.06,
    ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
    latestDate: "2026-07-01",
    percentile: 99.7,
    proxyNote: BUFFETT_PROXY_NOTE,
    ratioPct: 254.66,
    reason: null,
    stale: false,
    status: "ok",
  },
  consumerStress: {
    bankDeposits: {
      decliningYoy: true,
      ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
      latestDate: "2026-12-02",
      reason: null,
      stale: false,
      status: "ok",
      value: 19_929.2,
      yoyChangePct: -0.85,
    },
    creditCardDelinquency: {
      ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
      latestDate: "2026-07-01",
      reason: null,
      stale: false,
      status: "ok",
      value: 2.83,
      yoyChange: -0.27,
    },
    reason: null,
    revolvingCredit: {
      ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
      latestDate: "2026-10-01",
      reason: null,
      stale: false,
      status: "ok",
      value: 1361.3,
      yoyChangePct: 2.74,
    },
    status: "ok",
    umichSentiment: {
      depressed: true,
      ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
      latestDate: "2026-10-01",
      reason: null,
      stale: false,
      status: "ok",
      value: 48.0,
      yoyChange: -7.2,
    },
    unemployment: {
      ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
      latestDate: "2026-11-01",
      min12m: 3.5,
      reason: null,
      riseFrom12mLow: 0.5,
      stale: false,
      status: "ok",
      turningUp: true,
      value: 4.0,
    },
    yieldCurve: {
      contextNote: YIELD_CURVE_TIMING_CONTEXT_NOTE,
      spread2s10s: {
        daysInState: null,
        daysSinceUninversion: 120,
        ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
        invertedSince: null,
        latestDate: "2026-12-16",
        latestSpread: 0.42,
        stale: false,
        state: "uninverted_recently",
        uninvertedOn: "2026-08-18",
        windowTruncated: false,
      },
      spread3m10y: {
        daysInState: 15,
        daysSinceUninversion: null,
        ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
        invertedSince: "2026-12-01",
        latestDate: "2026-12-16",
        latestSpread: -0.15,
        stale: true,
        state: "inverted",
        uninvertedOn: null,
        windowTruncated: true,
      },
    },
  },
  naaim: {
    band: "extreme_bullish",
    bearish: -50,
    bullish: 200,
    change4w: 18.2,
    delayNote: NAAIM_PUBLIC_DELAY_NOTE,
    ingestUpdatedAt: "2026-12-17T10:00:00.000Z",
    latestDate: "2026-09-16",
    priorDate4w: "2026-08-19",
    publicDelayDays: NAAIM_PUBLIC_DELAY_DAYS,
    reason: null,
    stale: false,
    status: "ok",
    stdDev: 53.76,
    value: 105.2,
  },
  researchGrade: MACRO_SENTIMENT_RESEARCH_GRADE,
  researchOnlyNote: MACRO_SENTIMENT_RESEARCH_ONLY_NOTE,
  ...overrides,
});

const renderCard = async (
  gateway?: MacroSentimentGateway,
  refreshMs?: number
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const props = {
    ...(gateway === undefined ? {} : { gateway }),
    ...(refreshMs === undefined ? {} : { refreshMs }),
  };
  await act(async () => {
    root.render(<MacroSentimentCard {...props} />);
  });
  return container;
};

describe("MacroSentimentCard", () => {
  it("renders Buffett, Consumer Stress, Yield-Curve Timing, and NAAIM readouts", async () => {
    const gateway: MacroSentimentGateway = {
      get: vi.fn().mockResolvedValue(readyOutput()),
    };
    const container = await renderCard(gateway);
    expect(
      container.querySelector('[data-workspace="macro-sentiment"]')
    ).not.toBeNull();
    expect(container.textContent).toContain("254.66%");
    expect(container.textContent).toContain("99.7th percentile");
    expect(container.textContent).toContain("Extreme (>=200%)");
    expect(container.textContent).toContain("Depressed (<65)");
    expect(container.textContent).toContain("+0.5 pp off 12m low");
    expect(container.textContent).toContain("YoY contracting");
    expect(container.textContent).toContain("un-inverted 2026-08-18");
    expect(container.textContent).toContain(
      "inverted since at least 2026-12-01"
    );
    expect(container.textContent).toContain("90d public delay");
    expect(container.textContent).toContain("Extreme Bullish (>100)");
    expect(container.textContent).toContain("research grade: not graded");
  });

  it("renders partial/unavailable, stale, normal timing, and no-percentile states", async () => {
    const base = readyOutput();
    const partial = readyOutput({
      buffett: {
        ...base.buffett,
        alignedQuarters: 4,
        band: "below_80",
        percentile: null,
        stale: true,
      },
      consumerStress: {
        ...base.consumerStress,
        bankDeposits: {
          ...base.consumerStress.bankDeposits,
          decliningYoy: null,
          reason: null,
          stale: true,
          status: "insufficient_data",
          value: null,
          yoyChangePct: null,
        },
        creditCardDelinquency: {
          ...base.consumerStress.creditCardDelinquency,
          reason: null,
          status: "insufficient_data",
          value: null,
        },
        revolvingCredit: {
          ...base.consumerStress.revolvingCredit,
          reason: null,
          status: "insufficient_data",
          value: null,
        },
        umichSentiment: {
          ...base.consumerStress.umichSentiment,
          depressed: null,
          reason: null,
          status: "insufficient_data",
          value: null,
        },
        unemployment: {
          ...base.consumerStress.unemployment,
          reason: null,
          status: "insufficient_data",
          turningUp: null,
          value: null,
        },
        yieldCurve: {
          ...base.consumerStress.yieldCurve,
          spread2s10s: {
            ...base.consumerStress.yieldCurve.spread2s10s,
            daysSinceUninversion: null,
            state: "normal",
            uninvertedOn: null,
          },
          spread3m10y: {
            ...base.consumerStress.yieldCurve.spread3m10y,
            daysInState: null,
            invertedSince: null,
            latestDate: null,
            latestSpread: null,
            stale: false,
            state: "no_reading",
            windowTruncated: false,
          },
        },
      },
      naaim: {
        ...base.naaim,
        band: null,
        change4w: null,
        priorDate4w: null,
        reason: "Missing: NAAIM_EXPOSURE not stored yet.",
        stale: true,
        status: "insufficient_data",
        value: null,
      },
    });
    const container = await renderCard({
      get: vi.fn().mockResolvedValue(partial),
    });
    expect(container.textContent).toContain("Percentile needs 20 quarters");
    expect(container.textContent).toContain("as of 2026-12-16");
    expect(container.textContent).toContain("No spread series stored yet.");
    expect(container.textContent).toContain(
      "Missing: NAAIM_EXPOSURE not stored yet."
    );

    const buffettUnavailable = readyOutput({
      buffett: {
        ...base.buffett,
        band: null,
        reason: "Missing: no aligned quarters.",
        status: "insufficient_data",
      },
      consumerStress: {
        ...base.consumerStress,
        yieldCurve: {
          ...base.consumerStress.yieldCurve,
          spread2s10s: {
            ...base.consumerStress.yieldCurve.spread2s10s,
            daysInState: 3,
            daysSinceUninversion: null,
            invertedSince: "2026-12-13",
            state: "inverted",
            uninvertedOn: null,
            windowTruncated: false,
          },
          spread3m10y: {
            ...base.consumerStress.yieldCurve.spread3m10y,
            daysInState: null,
            invertedSince: null,
            latestDate: null,
            state: "normal",
            uninvertedOn: null,
            windowTruncated: false,
          },
        },
      },
      naaim: {
        ...base.naaim,
        band: "neutral",
        change4w: null,
        priorDate4w: null,
        stale: false,
        status: "ok",
        value: 75,
      },
    });
    const c2 = await renderCard({
      get: vi.fn().mockResolvedValue(buffettUnavailable),
    });
    expect(c2.textContent).toContain("Missing: no aligned quarters.");
    expect(c2.textContent).toContain("inverted since 2026-12-13 (3d)");
    expect(c2.textContent).toContain("no observation date");

    // Consumer stress whole-section unavailable renders its reason instead of yield-curve empty text.
    const consumerUnavailable = readyOutput({
      consumerStress: {
        ...base.consumerStress,
        reason: "Missing: OpenBB macro series read failed.",
        status: "insufficient_data",
      },
    });
    const c3 = await renderCard({
      get: vi.fn().mockResolvedValue(consumerUnavailable),
    });
    expect(c3.textContent).toContain(
      "Missing: OpenBB macro series read failed."
    );
    expect(c3.textContent).not.toContain("No spread series stored yet.");
  });

  it("ignores stale out-of-order responses and post-unmount resolutions/rejections", async () => {
    let resolveSlow: (value: MacroSentimentOutput) => void = () => undefined;
    let rejectStale: (reason: Error) => void = () => undefined;
    const slowPromise = new Promise<MacroSentimentOutput>((resolve) => {
      resolveSlow = resolve;
    });
    const staleReject = new Promise<MacroSentimentOutput>((_, reject) => {
      rejectStale = reject;
    });
    const freshData = readyOutput({
      buffett: { ...readyOutput().buffett, ratioPct: 190.5 },
    });
    const get = vi
      .fn<MacroSentimentGateway["get"]>()
      .mockImplementationOnce(() => slowPromise)
      .mockResolvedValueOnce(freshData)
      .mockImplementationOnce(() => staleReject);

    vi.useFakeTimers();
    const container = await renderCard({ get }, 5000);
    // Advance interval while first request is still pending -> second request resolves with freshData.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(container.textContent).toContain("190.50%");

    // Now the older slow request resolves -> must be ignored (does not overwrite 190.50% with 254.66%).
    await act(async () => {
      resolveSlow(readyOutput());
    });
    expect(container.textContent).toContain("190.50%");

    // Manual refresh superseded by interval poll must still re-enable the refresh button.
    const btn = container.querySelector<HTMLButtonElement>("button");
    await act(async () => {
      btn?.click();
    });
    expect(btn?.disabled).toBe(true);
    get.mockResolvedValueOnce(freshData);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(btn?.disabled).toBe(false);
    await act(async () => {
      rejectStale(new Error("late failure"));
    });

    // Unmount with a pending manual refresh ignores post-unmount settlement.
    let resolveUnmounted: (value: MacroSentimentOutput) => void = () =>
      undefined;
    get.mockImplementationOnce(
      () =>
        new Promise<MacroSentimentOutput>((resolve) => {
          resolveUnmounted = resolve;
        })
    );
    await act(async () => {
      btn?.click();
    });
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => {
      resolveUnmounted(freshData);
    });
    expect(document.body.textContent).toBe("");
    vi.useRealTimers();
  });

  it("handles loading, forbidden, error, manual refresh error, and interval polling", async () => {
    let resolveFirst: (value: MacroSentimentOutput) => void = () => undefined;
    const firstPromise = new Promise<MacroSentimentOutput>((resolve) => {
      resolveFirst = resolve;
    });
    const get = vi
      .fn<MacroSentimentGateway["get"]>()
      .mockImplementationOnce(() => firstPromise)
      .mockRejectedValueOnce(new Error("temporary timeout"))
      .mockResolvedValueOnce(readyOutput());

    vi.useFakeTimers();
    const container = await renderCard({ get }, 10_000);
    expect(container.textContent).toContain(
      "Loading macro and sentiment readouts"
    );

    await act(async () => {
      resolveFirst(readyOutput());
    });
    expect(container.textContent).toContain("254.66%");

    // Manual refresh fails -> keeps ready data and displays refreshError.
    const button = container.querySelector<HTMLButtonElement>("button");
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
    });
    expect(container.textContent).toContain("Refresh failed");
    expect(container.textContent).toContain("254.66%");

    // Interval tick recovers cleanly.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(container.textContent).not.toContain("Refresh failed");
    vi.useRealTimers();

    // Forbidden state.
    const forbiddenErr = Object.assign(new Error("Forbidden"), {
      code: "FORBIDDEN",
      status: 403,
    });
    const cForbidden = await renderCard({
      get: vi.fn().mockRejectedValue(forbiddenErr),
    });
    expect(cForbidden.textContent).toContain("Operator access");

    // Initial error state.
    const cErr = await renderCard({
      get: vi.fn().mockRejectedValue(new Error("boom")),
    });
    expect(cErr.querySelector('[role="alert"]')?.textContent).toContain("boom");

    // Default browser gateway path (no gateway prop passed).
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(JSON.stringify({ json: readyOutput() }), {
          headers: { "content-type": "application/json" },
          status: 200,
        })
    );
    const cDefault = await renderCard();
    expect(cDefault.textContent).toContain("254.66%");
    const browserGw = createBrowserMacroSentimentGateway();
    await expect(browserGw.get()).resolves.toMatchObject({
      asOf: "2026-12-17",
    });
    fetchSpy.mockRestore();
  });
});
