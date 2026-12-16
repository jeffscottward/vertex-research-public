// @vitest-environment jsdom
import type { DayTradingSnapshot } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  type DayTradingGateway,
  DayTradingWorkspace,
} from "./day-trading-workspace.tsx";

const createClientSpy = vi.fn();
vi.mock("@darkfactory/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@darkfactory/api")>();
  return {
    ...actual,
    createApiClient: (...args: unknown[]) => {
      createClientSpy(...args);
      return {
        dayTrading: {
          snapshot: vi.fn(async () => makeSnapshot()),
        },
      };
    },
  };
});

const NOW = "2026-12-16T15:30:00.000Z";
const START = "2026-12-16T14:30:00.000Z";

const makeSnapshot = (
  overrides: Partial<DayTradingSnapshot> = {}
): DayTradingSnapshot => ({
  algosAndTape: {
    confluence: null,
    control: null,
    limitationNote: "Algo note.",
    orderFlow: null,
    orderFlowSymbol: "SPY",
    pairedFuture: "ES",
    scope: "symbol",
    sourceLabel: "ES tape",
    status: "ok",
    tapeFreshness: null,
    tapeSpeed: {
      burstCount: 2,
      contract: "ESZ6",
      coveredSeconds: 1200,
      evaluatedSeconds: 1200,
      recentBursts: [],
      status: "ok",
    },
  },
  generatedAt: NOW,
  group: "sp500",
  icebergsAndStops: {
    activeIcebergs: [],
    book: null,
    depthFreshness: null,
    exhaustedIcebergs: [],
    limitationNote: "Stop note.",
    pairedFuture: "ES",
    recentEvents: [],
    scope: "paired_future",
    sourceLabel: "ES L2",
    status: "ok",
    stopBook: { note: "Private.", status: "exchange_hidden" },
    topWalls: [],
  },
  minutes: 60,
  optionsAndGamma: {
    etfZeroDte: null,
    gex: {
      at: NOW,
      basis: 0,
      ivRegime: "contango",
      levels: {
        callWall: 610,
        flip: 602,
        kingNode: 605,
        maxPain: 604,
        putWall: 598,
      },
      netDex: null,
      regime: "positive",
      spot: 605,
      symbolLevels: null,
      ticker: "SPY",
      totalGex: 1_000_000,
      zeroDteShare: 0.5,
    },
    gexFreshness: null,
    hedgingPressure: {
      asOf: null,
      callNotional: null,
      grossNotional: null,
      netNotional: null,
      putNotional: null,
      reason: "None",
      session: null,
      signedPrints: 0,
      status: "empty",
      unreadGapRanges: 0,
    },
    limitationNote: "Opt note.",
    optionsFlow: null,
    optionsFreshness: null,
    optionsTicker: "SPY",
    scope: "symbol",
    sourceLabel: "SPY GEX",
    status: "ok",
  },
  pairedEtf: "SPY",
  pairedFuture: "ES",
  programAndBreadth: {
    asOf: NOW,
    breadth90: {
      adv: 2000,
      advPct: 70,
      decl: 800,
      dvol: 300_000_000,
      final: false,
      recentEvents: [],
      sessionDate: "2026-12-16",
      sourceAsOf: null,
      state: "ARMED",
      status: "ok",
      upPct: 78.5,
      uvol: 1_100_000_000,
    },
    limitationNote: "Breadth note.",
    netDrift: null,
    nyseTickFeed: { note: "Not connected.", status: "not_connected" },
    offExchange: {
      recentPrints: [],
      share: null,
      status: "empty",
      symbol: "SPY",
    },
    scope: "market_wide",
    sectorBreadth: {
      asOf: null,
      avgAbove20dPct: null,
      freshness: null,
      laggard: null,
      leader: null,
      sectorsAboveHalf: 0,
      status: "empty",
      totalSectors: 0,
    },
    sourceLabel: "Breadth-90",
    status: "ok",
  },
  researchOnlyNote:
    "Research context only. No orders, no share positions, no arming, and no risk changes. Any trade structure uses defined-risk options only.",
  schemaVersion: "day-trading-snapshot.v1",
  summary: { offlinePillars: 0, partialPillars: 0, readyPillars: 4 },
  symbol: "SPY",
  windowEnd: NOW,
  windowStart: START,
  ...overrides,
});

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  vi.useRealTimers();
  createClientSpy.mockClear();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

describe("DayTradingWorkspace", () => {
  it("uses the default API gateway when none is injected and renders all 4 pillars", async () => {
    const container = await render(<DayTradingWorkspace />);
    expect(createClientSpy).toHaveBeenCalledWith({
      baseUrl: window.location.origin,
    });
    expect(container.querySelector("h1")?.textContent).toBe("Day trading");
    expect(container.querySelectorAll("[data-pillar]")).toHaveLength(4);
    expect(container.textContent).toContain("4/4 Live");
  });

  it("shows loading skeletons, supports symbol/window switching, ignores stale responses, and handles Refresh", async () => {
    let resolveFirst!: (value: DayTradingSnapshot) => void;
    let resolveSecond!: (value: DayTradingSnapshot) => void;
    let callCount = 0;
    const gateway: DayTradingGateway = {
      snapshot: vi.fn((input) => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise<DayTradingSnapshot>((resolve) => {
            resolveFirst = resolve;
          });
        }
        if (callCount === 2) {
          return new Promise<DayTradingSnapshot>((resolve) => {
            resolveSecond = resolve;
          });
        }
        return Promise.resolve(
          makeSnapshot({
            minutes: input.minutes,
            optionsAndGamma: { ...makeSnapshot().optionsAndGamma, gex: null },
            programAndBreadth: {
              ...makeSnapshot().programAndBreadth,
              breadth90: {
                ...makeSnapshot().programAndBreadth.breadth90,
                upPct: null,
              },
            },
            symbol: input.symbol,
          })
        );
      }),
    };

    const container = await render(<DayTradingWorkspace gateway={gateway} />);
    expect(
      container.querySelector('[data-day-trading-loading="true"]')
    ).not.toBeNull();

    // Switch symbol to QQQ while first request is still pending
    const buttons = Array.from(container.querySelectorAll("button"));
    const qqqBtn = buttons.find((b) => b.textContent === "QQQ");
    await act(async () => qqqBtn?.click());

    // Resolve second (current) request first, then stale first request
    await act(async () => {
      resolveSecond(makeSnapshot({ group: "nasdaq100", symbol: "QQQ" }));
    });
    await act(async () => {
      resolveFirst(makeSnapshot({ symbol: "SPY" }));
    });
    expect(container.textContent).toContain("Intraday driver summary · QQQ");

    // Switch window to 4h and click Refresh
    const win4h = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "4h"
    );
    await act(async () => win4h?.click());
    expect(container.textContent).toContain("No GEX stored");
    expect(container.textContent).toContain("No breadth rows");

    const refreshBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Refresh")
    );
    await act(async () => refreshBtn?.click());
    expect(gateway.snapshot).toHaveBeenCalledTimes(4);
  });

  it("handles stale rejection, 403 OperatorAccessRequired, 401 session expiry, generic retry, and visibility/interval polling", async () => {
    vi.useFakeTimers();

    // 1. Stale rejection ignored
    let rejectFirst!: (reason?: unknown) => void;
    let seq = 0;
    const staleRejectGateway: DayTradingGateway = {
      snapshot: vi.fn(() => {
        seq += 1;
        if (seq === 1) {
          return new Promise<DayTradingSnapshot>((_, reject) => {
            rejectFirst = reject;
          });
        }
        return Promise.resolve(makeSnapshot({ symbol: "ES" }));
      }),
    };
    const c1 = await render(
      <DayTradingWorkspace gateway={staleRejectGateway} refreshMs={1000} />
    );
    const esBtn = Array.from(c1.querySelectorAll("button")).find(
      (b) => b.textContent === "ES"
    );
    await act(async () => esBtn?.click());
    await act(async () => rejectFirst(new Error("aborted")));
    expect(c1.querySelector('[role="alert"]')).toBeNull();

    // Interval tick fires when visible, skips when hidden, resumes on visibilitychange
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(staleRejectGateway.snapshot).toHaveBeenCalledTimes(3);

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(1000);
    });
    expect(staleRejectGateway.snapshot).toHaveBeenCalledTimes(3);

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(staleRejectGateway.snapshot).toHaveBeenCalledTimes(4);

    // 2. 403 Forbidden halts polling and renders OperatorAccessRequired
    const forbiddenGateway: DayTradingGateway = {
      snapshot: vi.fn(async () => {
        throw { code: "FORBIDDEN", message: "Operator access required" };
      }),
    };
    const c2 = await render(
      <DayTradingWorkspace gateway={forbiddenGateway} refreshMs={1000} />
    );
    expect(
      c2.querySelector('[data-operator-feature="day-trading"]')
    ).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(forbiddenGateway.snapshot).toHaveBeenCalledTimes(1);

    // 3. 401 Unauthorized halts polling and renders session expired alert with Retry
    let failMode: "unauthorized" | "error" | "ok" = "unauthorized";
    const authGateway: DayTradingGateway = {
      snapshot: vi.fn(async () => {
        if (failMode === "unauthorized")
          throw { code: "UNAUTHORIZED", message: "Auth required" };
        if (failMode === "error")
          throw { code: "INTERNAL", message: "Temporary failure" };
        return makeSnapshot();
      }),
    };
    const c3 = await render(
      <DayTradingWorkspace gateway={authGateway} refreshMs={1000} />
    );
    expect(c3.textContent).toContain("Session expired");
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(authGateway.snapshot).toHaveBeenCalledTimes(1);

    failMode = "error";
    const retryBtn1 = Array.from(c3.querySelectorAll("button")).find(
      (b) => b.textContent === "Retry"
    );
    await act(async () => retryBtn1?.click());
    expect(c3.textContent).toContain("Temporary failure");

    failMode = "ok";
    const retryBtn2 = Array.from(c3.querySelectorAll("button")).find(
      (b) => b.textContent === "Retry"
    );
    await act(async () => retryBtn2?.click());
    expect(c3.textContent).toContain("4/4 Live");
  });
});
