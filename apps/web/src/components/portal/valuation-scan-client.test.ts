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

import { LAB_VALUATION_SCAN } from "../../lab/fixtures/lenses.ts";
import {
  createBrowserValuationScanGateway,
  createValuationScanGateway,
} from "./valuation-scan-client.ts";

afterEach(() => {
  runtime.client = null;
  runtime.origins.length = 0;
});

const fakeClient = () => {
  const list = vi.fn(async () => LAB_VALUATION_SCAN);
  return {
    client: { valuationScan: { list } } as unknown as ApiClient,
    list,
  };
};

describe("valuation scan gateway", () => {
  it("passes the filters to valuationScan.list", async () => {
    const fake = fakeClient();
    const gateway = createValuationScanGateway(fake.client);
    const input = {
      insider: "buying",
      limit: 500,
      list: "full",
      priceToSalesUnder: "1",
      smallCapOnly: true,
    } as const;
    expect(await gateway.list(input)).toBe(LAB_VALUATION_SCAN);
    expect(fake.list).toHaveBeenCalledWith(input);
  });

  it("creates the browser client lazily, once, on the page origin", async () => {
    const fake = fakeClient();
    runtime.client = fake.client;
    const gateway = createBrowserValuationScanGateway();
    expect(runtime.origins).toEqual([]);
    await gateway.list({});
    await gateway.list({ list: "wide" });
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(fake.list).toHaveBeenCalledTimes(2);
    expect(Object.isFrozen(gateway)).toBe(true);
  });
});
