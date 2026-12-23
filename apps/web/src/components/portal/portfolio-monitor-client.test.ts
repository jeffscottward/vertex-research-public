// @vitest-environment jsdom
import type { ApiClient } from "@darkfactory/api";
import { afterEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  client: null as ApiClient | null,
  origins: [] as string[],
}));

vi.mock("@darkfactory/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@darkfactory/api")>();
  return {
    ...actual,
    createApiClient: vi.fn((options: Readonly<{ baseUrl: string }>) => {
      runtime.origins.push(options.baseUrl);
      return runtime.client!;
    }),
  };
});

import { fixtureSnapshot } from "./portfolio-monitor-fixture.ts";
import {
  createBrowserPortfolioMonitorGateway,
  createBrowserPortfolioRiskGateway,
  createPortfolioMonitorGateway,
} from "./portfolio-monitor-client.ts";

afterEach(() => {
  runtime.client = null;
  runtime.origins.length = 0;
  return;
});

const fakeClient = () => {
  const snapshot = vi.fn(async () => fixtureSnapshot());
  return {
    snapshot,
    client: { portfolioMonitor: { snapshot } } as unknown as ApiClient,
  };
};

describe("portfolio monitor gateway", () => {
  it("reads portfolioMonitor.snapshot with an empty input", async () => {
    const { client, snapshot } = fakeClient();
    const result = await createPortfolioMonitorGateway(client).snapshot();
    expect(snapshot).toHaveBeenCalledWith({});
    return expect(result.readOnly).toBe(true);
  });

  return it("creates the browser client lazily, once, on the page origin", async () => {
    const { client, snapshot } = fakeClient();
    runtime.client = client;
    const gateway = createBrowserPortfolioMonitorGateway();
    expect(runtime.origins).toEqual([]);
    await gateway.snapshot();
    await gateway.snapshot();
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(snapshot).toHaveBeenCalledTimes(2);
    return expect(Object.isFrozen(gateway)).toBe(true);
  });
});

describe("portfolio risk gateway", () => {
  it("reads ibkrMonitor.riskReport lazily, once per page, with an empty input", async () => {
    const riskReport = vi.fn(async () => ({ summary: ["a", "b", "c"] }));
    runtime.client = { ibkrMonitor: { riskReport } } as unknown as ApiClient;
    const gateway = createBrowserPortfolioRiskGateway();
    expect(runtime.origins).toEqual([]);
    await gateway.report();
    const result = await gateway.report();
    expect(riskReport).toHaveBeenCalledWith({});
    expect(result.summary).toHaveLength(3);
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(Object.isFrozen(gateway)).toBe(true);
  });
});
