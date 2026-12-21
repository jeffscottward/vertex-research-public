// @vitest-environment jsdom
import type { CollectorJob } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { CollectorJobsGateway } from "../../features/collector-jobs/polling.ts";
import { CollectorJobControl } from "./collector-job-control.tsx";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousAct = testGlobal.IS_REACT_ACT_ENVIRONMENT;
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  if (previousAct === undefined) delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
  else testGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
  document.body.replaceChildren();
});

const mount = async (element: React.ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
  });
  return container;
};

const makeJob = (overrides: Partial<CollectorJob> = {}): CollectorJob => ({
  collector: "flow",
  createdAt: "2026-12-21T05:00:00.000Z",
  error: null,
  finishedAt: null,
  id: "job-1",
  requestedBy: "op@vertex.test",
  result: null,
  startedAt: null,
  status: "queued",
  trigger: "operator",
  updatedAt: "2026-12-21T05:00:00.000Z",
  ...overrides,
});

describe("CollectorJobControl", () => {
  it("enqueues on click, polls while active, pauses when hidden, and calls onCompleted on success", async () => {
    vi.useFakeTimers();
    const onCompleted = vi.fn();
    let pollCount = 0;
    const gateway: CollectorJobsGateway = {
      enqueue: vi.fn(async () => ({
        deduplicated: false,
        job: makeJob({ collector: "flow", id: "j-run", status: "queued" }),
      })),
      latest: vi.fn(async () => {
        pollCount += 1;
        if (pollCount === 1) {
          return {
            jobs: { flow: null, sector_breadth: null, sector_rotation: null },
          };
        }
        if (pollCount === 2) {
          return {
            jobs: {
              flow: makeJob({
                collector: "flow",
                id: "j-run",
                status: "running",
              }),
              sector_breadth: null,
              sector_rotation: null,
            },
          };
        }
        return {
          jobs: {
            flow: makeJob({
              collector: "flow",
              finishedAt: "2026-12-21T05:00:10.000Z",
              id: "j-run",
              status: "succeeded",
            }),
            sector_breadth: null,
            sector_rotation: null,
          },
        };
      }),
    };

    const container = await mount(
      <CollectorJobControl
        collector="flow"
        gateway={gateway}
        now={() => Date.parse("2026-12-21T05:00:10.000Z")}
        onCompleted={onCompleted}
        pollIntervalMs={1000}
        trackedCollectors={["flow"]}
      />
    );
    expect(container.textContent).toContain("No recent run");

    const button = container.querySelector(
      "[data-collector-enqueue='flow']"
    ) as HTMLButtonElement;
    await act(async () => {
      button.click();
    });
    expect(gateway.enqueue).toHaveBeenCalledWith({ collector: "flow" });
    expect(container.textContent).toContain("Queued");

    // While hidden, neither poll timer nor visibilitychange fetches
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(pollCount).toBe(1);

    // Becoming visible immediately triggers poll (running), next tick succeeds and stops
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(pollCount).toBe(2);
    expect(container.textContent).toContain("Collecting");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(onCompleted).toHaveBeenCalledWith("flow");
    expect(container.textContent).toContain("Collected");

    // Polling stopped after completion
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(pollCount).toBe(3);
  });

  it("detects offline worker after 60 s queued and stops polling", async () => {
    vi.useFakeTimers();
    const queued = makeJob({
      collector: "sector_rotation",
      createdAt: "2026-12-21T05:00:00.000Z",
      id: "j-q",
      status: "queued",
    });
    const gateway: CollectorJobsGateway = {
      enqueue: vi.fn(async () => ({ deduplicated: false, job: queued })),
      latest: vi.fn(async () => ({
        jobs: { flow: null, sector_breadth: null, sector_rotation: queued },
      })),
    };
    const container = await mount(
      <CollectorJobControl
        chainBreadth
        collector="sector_rotation"
        gateway={gateway}
        now={() => Date.parse("2026-12-21T05:01:05.000Z")}
        onCompleted={vi.fn()}
        pollIntervalMs={500}
        trackedCollectors={["sector_rotation", "sector_breadth"]}
      />
    );
    const button = container.querySelector(
      "[data-collector-enqueue='sector_rotation']"
    ) as HTMLButtonElement;
    await act(async () => {
      button.click();
    });
    expect(gateway.enqueue).toHaveBeenCalledWith({
      chainBreadth: true,
      collector: "sector_rotation",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(container.textContent).toContain("Worker offline");
  });

  it("hides cleanly for guests (403 on latest), hides button for viewers (403 on enqueue), and surfaces errors after 3 transient poll failures", async () => {
    vi.useFakeTimers();
    const guestGw: CollectorJobsGateway = {
      enqueue: vi.fn(),
      latest: vi.fn(async () => {
        throw { status: 403 };
      }),
    };
    const guestContainer = await mount(
      <CollectorJobControl
        collector="flow"
        gateway={guestGw}
        onCompleted={vi.fn()}
        trackedCollectors={["flow"]}
      />
    );
    expect(guestContainer.innerHTML).toBe("");

    // Viewer gets 403 on enqueue -> hides button, keeps badge
    const viewerGw: CollectorJobsGateway = {
      enqueue: vi.fn(async () => {
        throw { code: "FORBIDDEN" };
      }),
      latest: vi.fn(async () => ({
        jobs: { flow: null, sector_breadth: null, sector_rotation: null },
      })),
    };
    const viewerContainer = await mount(
      <CollectorJobControl
        collector="sector_breadth"
        gateway={viewerGw}
        onCompleted={vi.fn()}
        trackedCollectors={["sector_breadth"]}
      />
    );
    await act(async () => {
      (
        viewerContainer.querySelector(
          "[data-collector-enqueue='sector_breadth']"
        ) as HTMLButtonElement
      ).click();
    });
    expect(
      viewerContainer.querySelector("[data-collector-enqueue='sector_breadth']")
    ).toBeNull();
    expect(viewerContainer.textContent).toContain("No recent run");

    // Enqueue non-403 failure shows inline error
    const errEnqueueGw: CollectorJobsGateway = {
      enqueue: vi.fn(async () => {
        throw new Error("storage offline");
      }),
      latest: vi.fn(async () => {
        throw new Error("initial transient");
      }),
    };
    const errContainer = await mount(
      <CollectorJobControl
        collector="sector_rotation"
        gateway={errEnqueueGw}
        onCompleted={vi.fn()}
        trackedCollectors={["sector_rotation"]}
      />
    );
    await act(async () => {
      (
        errContainer.querySelector(
          "[data-collector-enqueue='sector_rotation']"
        ) as HTMLButtonElement
      ).click();
    });
    expect(errContainer.textContent).toContain("storage offline");

    // 3 transient poll failures stop polling and show alert
    let calls = 0;
    const flakyGw: CollectorJobsGateway = {
      enqueue: vi.fn(async () => ({
        deduplicated: false,
        job: makeJob({ collector: "flow", status: "running" }),
      })),
      latest: vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return {
            jobs: { flow: null, sector_breadth: null, sector_rotation: null },
          };
        }
        throw new Error("gateway 503");
      }),
    };
    const flakyContainer = await mount(
      <CollectorJobControl
        collector="flow"
        gateway={flakyGw}
        onCompleted={vi.fn()}
        pollIntervalMs={500}
        trackedCollectors={["flow"]}
      />
    );
    await act(async () => {
      (
        flakyContainer.querySelector(
          "[data-collector-enqueue='flow']"
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(flakyContainer.textContent).toContain("gateway 503");

    // Uses default browser gateway when none is passed
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      })
    );
    try {
      const defContainer = await mount(
        <CollectorJobControl
          collector="flow"
          onCompleted={vi.fn()}
          trackedCollectors={["flow"]}
        />
      );
      expect(defContainer.textContent).toContain("No recent run");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
