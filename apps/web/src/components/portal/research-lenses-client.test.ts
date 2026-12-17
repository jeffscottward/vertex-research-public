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
      return runtime.client as ApiClient;
    }),
  };
});

import {
  createBrowserResearchLensesGateway,
  createResearchLensesGateway,
  describeResearchLensFailure,
  isRetryableResearchLensFailure,
} from "./research-lenses-client.ts";
import {
  deepValueFixture,
  deepValueScore,
  rotationFixture,
} from "./research-lenses-test-fixtures.ts";

afterEach(() => {
  runtime.client = null;
  runtime.origins.length = 0;
  return;
});

const fakeClient = () => {
  const rotationMatrix = vi.fn(async () => rotationFixture("3M"));
  const deepValue = vi.fn(async () => deepValueFixture());
  const deepValueScore$ = vi.fn(async () => deepValueScore());
  const week52Screen = vi.fn(async () => ({
    asOf: "2026-12-10",
    generatedAt: "2026-12-10T21:00:00Z",
    limit: 50,
    matchedCount: 0,
    maxPctBelowHigh: null,
    minPctAboveLow: 70,
    rows: [],
    skippedShortSeries: 0,
    sortBy: "volume" as const,
    universeSize: 0,
  }));
  return {
    client: {
      researchLenses: {
        deepValue,
        deepValueScore: deepValueScore$,
        rotationMatrix,
        week52Screen,
      },
    } as unknown as ApiClient,
    deepValue,
    deepValueScore: deepValueScore$,
    rotationMatrix,
    week52Screen,
  };
};

describe("research lenses gateway", () => {
  it("maps each call to its researchLenses procedure input", async () => {
    const fake = fakeClient();
    const gateway = createResearchLensesGateway(fake.client);
    expect((await gateway.rotationMatrix("3M")).period).toBe("3M");
    expect(fake.rotationMatrix).toHaveBeenCalledWith({ period: "3M" });
    await gateway.deepValue();
    expect(fake.deepValue).toHaveBeenCalledWith({});
    await gateway.score("SIRI");
    expect(fake.deepValueScore).toHaveBeenCalledWith({ symbol: "SIRI" });
    await gateway.week52Screen?.();
    expect(fake.week52Screen).toHaveBeenCalledWith({});
    await gateway.week52Screen?.({ minPctAboveLow: 80, sortBy: "pctAboveLow" });
    return expect(fake.week52Screen).toHaveBeenLastCalledWith({
      minPctAboveLow: 80,
      sortBy: "pctAboveLow",
    });
  });

  return it("creates the browser client lazily, once, on the page origin", async () => {
    const fake = fakeClient();
    runtime.client = fake.client;
    const gateway = createBrowserResearchLensesGateway();
    expect(runtime.origins).toEqual([]);
    await gateway.rotationMatrix("1M");
    await gateway.deepValue();
    await gateway.score("AAA");
    await gateway.week52Screen?.({ limit: 25 });
    expect(fake.week52Screen).toHaveBeenCalledWith({ limit: 25 });
    expect(runtime.origins).toEqual([window.location.origin]);
    return expect(Object.isFrozen(gateway)).toBe(true);
  });
});

describe("research lens failure text", () => {
  it("keeps the server message and names operator access", () => {
    expect(
      describeResearchLensFailure({
        code: "FORBIDDEN",
        message: "Operator access required",
        status: 403,
      })
    ).toBe("Operator access required.");
    expect(
      describeResearchLensFailure({
        message: "  Deep value scorecard not yet collected ",
      })
    ).toBe("Deep value scorecard not yet collected");
    expect(describeResearchLensFailure({ message: " " })).toBe(
      "Request failed."
    );
    return expect(describeResearchLensFailure("boom")).toBe("Request failed.");
  });

  it("offers no retry for answers that the same request cannot change", () => {
    for (const code of [
      "BAD_REQUEST",
      "FORBIDDEN",
      "NOT_CONFIGURED",
      "UNAUTHORIZED",
    ])
      expect(isRetryableResearchLensFailure({ code })).toBe(false);
    // NOT_FOUND on the score path also covers source timeouts and 5xx, so it keeps Retry.
    for (const failure of [
      { code: "NOT_FOUND" },
      { code: "UNAVAILABLE" },
      { code: "UPSTREAM_ERROR" },
      { code: 503 },
      { message: "No answer after 30 s." },
      "boom",
    ])
      expect(isRetryableResearchLensFailure(failure)).toBe(true);
    return;
  });
});
