// @vitest-environment jsdom
import type { ApiClient, CollectorJob } from "@darkfactory/api";
import { describe, expect, it, vi } from "vitest";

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
  COLLECTOR_QUEUED_OFFLINE_MS,
  collectorJobBadge,
  collectorJobSummary,
  completedCollectorsBetween,
  createBrowserCollectorJobsGateway,
  createCollectorJobsGateway,
  describeCollectorError,
  isForbiddenCollectorError,
  isJobActive,
  isQueuedOffline,
} from "./polling.ts";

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

describe("collector-jobs polling helpers", () => {
  it("delegates gateway calls to ApiClient and caches browser gateway", async () => {
    const enqueue = vi.fn(async () => ({
      deduplicated: false,
      job: makeJob(),
    }));
    const latest = vi.fn(async () => ({
      jobs: { flow: makeJob(), sector_breadth: null, sector_rotation: null },
    }));
    const fakeClient = {
      collectorJobs: { enqueue, latest },
    } as unknown as ApiClient;

    const gw = createCollectorJobsGateway(fakeClient);
    await gw.enqueue({ collector: "flow" });
    await gw.latest({ collectors: ["flow"] });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledTimes(1);

    runtime.client = fakeClient;
    const browserGw = createBrowserCollectorJobsGateway();
    await browserGw.enqueue({ collector: "flow" });
    await browserGw.latest({});
    expect(runtime.origins).toHaveLength(1);
  });

  it("classifies active, queued-offline, forbidden, and error descriptions", () => {
    expect(isJobActive(null)).toBe(false);
    expect(isJobActive(makeJob({ status: "queued" }))).toBe(true);
    expect(isJobActive(makeJob({ status: "running" }))).toBe(true);
    expect(isJobActive(makeJob({ status: "succeeded" }))).toBe(false);

    const createdMs = Date.parse("2026-12-21T05:00:00.000Z");
    expect(isQueuedOffline(null, createdMs + 90_000)).toBe(false);
    expect(
      isQueuedOffline(makeJob({ status: "running" }), createdMs + 90_000)
    ).toBe(false);
    expect(
      isQueuedOffline(
        makeJob({ status: "queued" }),
        createdMs + COLLECTOR_QUEUED_OFFLINE_MS - 1
      )
    ).toBe(false);
    expect(
      isQueuedOffline(
        makeJob({ status: "queued" }),
        createdMs + COLLECTOR_QUEUED_OFFLINE_MS
      )
    ).toBe(true);

    expect(isForbiddenCollectorError(null)).toBe(false);
    expect(isForbiddenCollectorError("nope")).toBe(false);
    expect(isForbiddenCollectorError({ status: 403 })).toBe(true);
    expect(isForbiddenCollectorError({ code: "FORBIDDEN" })).toBe(true);
    expect(isForbiddenCollectorError({ status: 500 })).toBe(false);

    expect(describeCollectorError(new Error("network down"))).toBe(
      "network down"
    );
    expect(describeCollectorError({ message: "db busy" })).toBe("db busy");
    expect(describeCollectorError({})).toBe(
      "Background collector request failed."
    );
  });

  it("formats badges, summaries, and detects completed collectors", () => {
    expect(collectorJobBadge(null, true)).toEqual({
      label: "Worker offline",
      tone: "warning",
    });
    expect(collectorJobBadge(null, false)).toEqual({
      label: "No recent run",
      tone: "neutral",
    });
    expect(collectorJobBadge(makeJob({ status: "queued" }), false).label).toBe(
      "Queued"
    );
    expect(collectorJobBadge(makeJob({ status: "running" }), false).label).toBe(
      "Collecting"
    );
    expect(
      collectorJobBadge(makeJob({ status: "succeeded" }), false).tone
    ).toBe("success");
    expect(collectorJobBadge(makeJob({ status: "failed" }), false).tone).toBe(
      "destructive"
    );

    expect(collectorJobSummary(null, true)).toContain("Worker offline");
    expect(collectorJobSummary(null, false)).toBe("Background worker ready.");
    expect(collectorJobSummary(makeJob({ status: "queued" }), false)).toContain(
      "Queued"
    );
    expect(
      collectorJobSummary(makeJob({ status: "running" }), false)
    ).toContain("collecting");
    expect(
      collectorJobSummary(
        makeJob({
          finishedAt: "2026-12-21T05:14:00.000Z",
          status: "succeeded",
        }),
        false
      )
    ).toBe("Last background run finished at 05:14 UTC.");
    expect(
      collectorJobSummary(
        makeJob({
          finishedAt: null,
          status: "succeeded",
          updatedAt: "2026-12-21T05:15:00.000Z",
        }),
        false
      )
    ).toBe("Last background run finished at 05:15 UTC.");
    expect(
      collectorJobSummary(
        makeJob({ error: "IBKR timeout", status: "failed" }),
        false
      )
    ).toBe("IBKR timeout");
    expect(
      collectorJobSummary(makeJob({ error: null, status: "failed" }), false)
    ).toBe("Background collector run failed.");

    const prev = {
      flow: makeJob({ collector: "flow", id: "f1", status: "running" }),
      sector_breadth: null,
      sector_rotation: makeJob({
        collector: "sector_rotation",
        finishedAt: "2026-12-21T05:00:00.000Z",
        id: "sr1",
        status: "succeeded",
      }),
    };
    const next = {
      flow: makeJob({
        collector: "flow",
        finishedAt: "2026-12-21T05:01:00.000Z",
        id: "f1",
        status: "succeeded",
      }),
      sector_breadth: makeJob({
        collector: "sector_breadth",
        finishedAt: "2026-12-21T05:01:00.000Z",
        id: "sb1",
        status: "succeeded",
      }),
      sector_rotation: prev.sector_rotation,
    };
    expect(
      completedCollectorsBetween(prev, next, [
        "flow",
        "sector_breadth",
        "sector_rotation",
      ])
    ).toEqual(["flow", "sector_breadth"]);
  });
});
