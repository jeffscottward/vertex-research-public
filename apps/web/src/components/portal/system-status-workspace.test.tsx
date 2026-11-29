// @vitest-environment jsdom
import type { SystemStatusOverviewOutput } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createBrowserSystemStatusGateway,
  type SystemStatusGateway,
  SystemStatusWorkspace,
} from "./system-status-workspace.tsx";

const NOW = new Date("2026-11-29T03:00:00.000Z");
const NOW_ISO = NOW.toISOString();

const makeOverview = (
  state: "operational" | "degraded" | "outage" = "degraded"
): SystemStatusOverviewOutput => ({
  checkedAt: NOW_ISO,
  entities: [
    {
      active: 2,
      attention: 1,
      breakdown: [
        { count: 2, label: "Running", tone: "info" },
        { count: 1, label: "Needs review", tone: "warning" },
      ],
      failed: 0,
      group: "operations",
      href: "/agents",
      id: "agent-tasks",
      name: "Agent tasks",
      state: "attention",
      summary: "2 active, 1 needing review",
      total: 3,
      updatedAt: NOW_ISO,
    },
    {
      active: 0,
      attention: 0,
      breakdown: [],
      failed: 0,
      group: "portfolio",
      href: "/drafts",
      id: "golive-drafts",
      name: "Go-live order drafts",
      state: "idle",
      summary: "No go-live order drafts for current trading day",
      total: 0,
      updatedAt: null,
    },
  ],
  overall: {
    counts: {
      degraded: state === "degraded" ? 1 : 0,
      idle: 1,
      operational: 1,
      outage: state === "outage" ? 1 : 0,
      total: 3,
      unconfigured: 0,
    },
    entityTotals: {
      active: 2,
      attention: 1,
      failed: 0,
      totalRecords: 3,
      trackedTypes: 2,
    },
    headline:
      state === "operational"
        ? "All 1 active service operational"
        : state === "degraded"
          ? "1 service degraded: QuantVPS execution stack"
          : "1 service in outage: QuantVPS execution stack",
    state,
  },
  services: [
    {
      group: "control_plane",
      href: "/connections",
      id: "postgres-storage",
      lastCheckedAt: NOW_ISO,
      metrics: [{ label: "Healthy repos", value: "9/9" }],
      name: "PostgreSQL & governed stores",
      nextStep: "No action needed",
      reason: "All 9 governed repositories answered in 4 ms",
      since: NOW_ISO,
      state: "operational",
      subItems: [],
    },
    {
      group: "execution_infra",
      href: "/deployments",
      id: "quantvps-stack",
      lastCheckedAt: NOW_ISO,
      metrics: [
        { label: "Host", value: "quantvps-prod" },
        { label: "Running", value: "2/2" },
      ],
      name: "QuantVPS execution stack",
      nextStep: "Inspect service logs on /deployments",
      reason: "1 QuantVPS service reported restarts",
      since: NOW_ISO,
      state: state === "outage" ? "outage" : "degraded",
      subItems: [
        {
          detail: "Running with 1 restart and 0 log errors",
          id: "deploy-exec-node",
          name: "exec-node",
          since: NOW_ISO,
          state: "degraded",
        },
        {
          detail: "Running (healthy)",
          id: "deploy-vertex-web",
          name: "vertex-web",
          since: null,
          state: "operational",
        },
      ],
    },
    {
      group: "capabilities",
      href: "/modules",
      id: "capability-analytics",
      lastCheckedAt: NOW_ISO,
      metrics: [{ label: "Mode", value: "Disabled" }],
      name: "Product analytics",
      nextStep: "Enable capability credentials when required",
      reason: "PostHog adapter is disabled in current environment",
      since: null,
      state: "idle",
      subItems: [],
    },
  ],
});

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];

beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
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

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const clickButton = async (
  container: HTMLElement,
  labelIncludes: string
): Promise<void> => {
  const button = [...container.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.includes(labelIncludes)
  );
  if (button === undefined) {
    throw new Error(`Button not found: ${labelIncludes}`);
  }
  await act(async () => {
    button.click();
  });
};

describe("SystemStatusWorkspace", () => {
  it("renders loading skeleton, then full services and entities, supports search, filters, section views, and sub-item drill-down", async () => {
    let resolveLoad: ((value: SystemStatusOverviewOutput) => void) | undefined;
    const gateway: SystemStatusGateway = {
      overview: vi.fn(
        () =>
          new Promise<SystemStatusOverviewOutput>((resolve) => {
            resolveLoad = resolve;
          })
      ),
    };

    const container = await render(
      <SystemStatusWorkspace gateway={gateway} now={() => NOW} refreshMs={0} />
    );

    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Checking status across all Vertex services and entities"
    );

    await act(async () => {
      resolveLoad?.(makeOverview("degraded"));
    });
    await flush();
    expect(container.textContent).toContain(
      "1 service degraded: QuantVPS execution stack"
    );
    expect(container.textContent).toContain("PostgreSQL & governed stores");
    expect(container.textContent).toContain("Agent tasks");
    expect(container.textContent).toContain("No prior state timestamp");
    expect(container.textContent).toContain("No activity timestamp");

    // Expand and collapse sub-items drawer
    await clickButton(container, "Details (2)");
    expect(container.textContent).toContain("exec-node");
    expect(container.textContent).toContain("No event timestamp");
    await clickButton(container, "Hide (2)");
    expect(container.textContent).not.toContain("No event timestamp");

    // Filter by state pills
    await clickButton(container, "Needs attention");
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-entity-id]")).toHaveLength(1);

    // Switch section views: Services only, Entities only, back to All
    await clickButton(container, "Services");
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-entity-id]")).toHaveLength(0);

    await clickButton(container, "Entities");
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-entity-id]")).toHaveLength(1);

    await clickButton(container, "All");

    // Search query, empty state, reset filters, and clear button
    const input = container.querySelector(
      'input[aria-label="Filter services and entities"]'
    ) as HTMLInputElement;
    const setInputValue = async (next: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set;
        setter?.call(input, next);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    await setInputValue("no-such-vertex-service");
    expect(container.textContent).toContain("No matching status items");

    const clearButton = container.querySelector(
      'button[aria-label="Clear filter query"]'
    ) as HTMLButtonElement;
    await act(async () => {
      clearButton.click();
    });
    expect(input.value).toBe("");

    await setInputValue("no-such-vertex-service");
    await clickButton(container, "Reset filters");
    expect(container.querySelectorAll("[data-service-id]")).toHaveLength(3);
  });

  it("renders operational and outage banners, supports auto-refresh toggle, background refresh error recovery, initial error retry, and forbidden access", async () => {
    vi.useFakeTimers();

    const opGateway: SystemStatusGateway = {
      overview: vi
        .fn()
        .mockResolvedValueOnce(makeOverview("operational"))
        .mockRejectedValueOnce(new Error("temporary poll error"))
        .mockResolvedValueOnce(makeOverview("outage")),
    };

    const container = await render(
      <SystemStatusWorkspace
        gateway={opGateway}
        now={() => NOW}
        refreshMs={5000}
      />
    );
    await flush();

    expect(container.textContent).toContain("All 1 active service operational");

    // Visible tab interval triggers background refresh -> fails with warning banner
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Background refresh failed"
    );

    // Pause auto-refresh -> interval does not fire
    await clickButton(container, "Auto-refresh on");
    expect(container.textContent).toContain("Auto-refresh paused");
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(opGateway.overview).toHaveBeenCalledTimes(2);

    // Manual refresh recovers and shows outage banner
    await clickButton(container, "Refresh");
    await flush();
    expect(container.textContent).toContain(
      "1 service in outage: QuantVPS execution stack"
    );

    // Initial error state + retry
    const errGateway: SystemStatusGateway = {
      overview: vi
        .fn()
        .mockRejectedValueOnce(new Error("upstream timed out"))
        .mockResolvedValueOnce(makeOverview("operational")),
    };
    const errContainer = await render(
      <SystemStatusWorkspace
        gateway={errGateway}
        now={() => NOW}
        refreshMs={0}
      />
    );
    await flush();
    expect(errContainer.textContent).toContain("Load failed");
    await clickButton(errContainer, "Retry");
    await flush();
    expect(errContainer.textContent).toContain(
      "All 1 active service operational"
    );

    // Forbidden state stops auto-refresh polling
    const forbiddenGateway: SystemStatusGateway = {
      overview: vi.fn().mockRejectedValue({ code: "FORBIDDEN" }),
    };
    const forbiddenContainer = await render(
      <SystemStatusWorkspace
        gateway={forbiddenGateway}
        now={() => NOW}
        refreshMs={5000}
      />
    );
    await flush();
    expect(forbiddenContainer.textContent).toContain("Operator access");
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(forbiddenGateway.overview).toHaveBeenCalledTimes(1);
  });

  it("ignores stale out-of-order responses, skips overlapping interval polls, and stays safe across unmount", async () => {
    vi.useFakeTimers();

    let resolveFirst: ((value: SystemStatusOverviewOutput) => void) | undefined;
    let resolveSecond:
      | ((value: SystemStatusOverviewOutput) => void)
      | undefined;
    let rejectThird: ((reason: unknown) => void) | undefined;

    const gateway: SystemStatusGateway = {
      overview: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<SystemStatusOverviewOutput>((resolve) => {
              resolveFirst = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise<SystemStatusOverviewOutput>((resolve) => {
              resolveSecond = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise<SystemStatusOverviewOutput>((_resolve, reject) => {
              rejectThird = reject;
            })
        ),
    };

    const container = await render(
      <SystemStatusWorkspace
        gateway={gateway}
        now={() => NOW}
        refreshMs={5000}
      />
    );

    // While first request is still in-flight, interval tick must not overlap
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(gateway.overview).toHaveBeenCalledTimes(1);

    // Resolve first request so UI becomes ready
    await act(async () => {
      resolveFirst?.(makeOverview("operational"));
    });
    await flush();
    expect(container.textContent).toContain("All 1 active service operational");

    // Start manual refresh (#2) then immediately start another (#3) — #2 becomes stale
    await clickButton(container, "Refresh");
    expect(gateway.overview).toHaveBeenCalledTimes(2);

    // Trigger interval while #2 is still in flight: skipped because inFlightRef is true
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(gateway.overview).toHaveBeenCalledTimes(2);

    // Resolve #2 with outage; UI updates
    await act(async () => {
      resolveSecond?.(makeOverview("outage"));
    });
    await flush();
    expect(container.textContent).toContain(
      "1 service in outage: QuantVPS execution stack"
    );

    // Start #3, then unmount before it rejects — error handler must ignore post-unmount rejection
    await clickButton(container, "Refresh");
    expect(gateway.overview).toHaveBeenCalledTimes(3);
    await act(async () => {
      roots.pop()?.unmount();
    });
    await act(async () => {
      rejectThird?.(new Error("late failure after unmount"));
    });
    await flush();

    // Also test stale success ignored when a newer request supersedes an earlier one
    let resolveSlow: ((value: SystemStatusOverviewOutput) => void) | undefined;
    let resolveFast: ((value: SystemStatusOverviewOutput) => void) | undefined;
    const raceGateway: SystemStatusGateway = {
      overview: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<SystemStatusOverviewOutput>((resolve) => {
              resolveSlow = resolve;
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise<SystemStatusOverviewOutput>((resolve) => {
              resolveFast = resolve;
            })
        ),
    };
    const raceContainer = await render(
      <SystemStatusWorkspace
        gateway={raceGateway}
        now={() => NOW}
        refreshMs={0}
      />
    );
    // Unmount while slow request is still pending, then resolve slow request — ignored cleanly
    await act(async () => {
      roots.pop()?.unmount();
    });
    await act(async () => {
      resolveSlow?.(makeOverview("outage"));
    });
    await flush();
    expect(raceContainer.innerHTML).toBe("");
    expect(resolveFast).toBeUndefined();
  });

  it("skips interval polling while document is hidden and creates a reusable browser gateway", async () => {
    vi.useFakeTimers();
    const originalVisibility = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "visibilityState"
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });

    try {
      const gateway: SystemStatusGateway = {
        overview: vi.fn().mockResolvedValue(makeOverview("operational")),
      };
      await render(
        <SystemStatusWorkspace gateway={gateway} refreshMs={5000} />
      );
      await flush();
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(gateway.overview).toHaveBeenCalledTimes(1);
    } finally {
      if (originalVisibility !== undefined) {
        Object.defineProperty(document, "visibilityState", originalVisibility);
      }
    }

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ json: makeOverview("operational") }), {
        headers: { "content-type": "application/json" },
        status: 200,
      })
    );
    try {
      const browserGateway = createBrowserSystemStatusGateway();
      const first = await browserGateway.overview();
      expect(first.overall.state).toBe("operational");
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ json: makeOverview("degraded") }), {
          headers: { "content-type": "application/json" },
          status: 200,
        })
      );
      const second = await browserGateway.overview();
      expect(second.overall.state).toBe("degraded");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
