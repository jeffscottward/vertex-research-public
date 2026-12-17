// @vitest-environment jsdom
import type { ApiClient, PickListOutput } from "@darkfactory/api";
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

import { labValuationRow } from "../../lab/fixtures/lenses.ts";
import {
  createBrowserValuationScreenGateway,
  createValuationScreenGateway,
  favoritesOf,
} from "./valuation-screen-client.ts";

afterEach(() => {
  runtime.client = null;
  runtime.origins.length = 0;
});

const pickList = (
  source: string,
  slug: string,
  symbols: readonly string[]
): PickListOutput => ({
  bucketSymbol: null,
  id: `${source}-${slug}`,
  latest: {
    asOf: "2026-12-14",
    id: "snapshot-1",
    importedAt: "2026-12-14T12:00:00.000Z",
    members: symbols.map((symbol) => ({
      addedOn: null,
      rank: null,
      rating: null,
      sector: null,
      symbol,
      targetPrice: null,
      thesis: null,
      weight: null,
    })),
    method: "manual",
  },
  name: slug,
  slug,
  snapshotCount: 1,
  source,
  sourceLabel: source,
});

const fakeClient = (lists: readonly PickListOutput[]) => {
  const valuationScreen = vi.fn(async ({ symbol }: { symbol: string }) =>
    labValuationRow(symbol)
  );
  const list = vi.fn(async () => ({ items: lists }));
  const importSnapshot = vi.fn(async () => lists[0]);
  return {
    client: {
      pickLists: { import: importSnapshot, list },
      researchLenses: { valuationScreen },
    } as unknown as ApiClient,
    importSnapshot,
    list,
    valuationScreen,
  };
};

describe("valuation screen gateway", () => {
  it("finds the owner's favorites list and reads its latest members", () => {
    expect(
      favoritesOf([
        pickList("newsletter", "consumer-favorites", ["AAA"]),
        pickList("owner", "consumer-favorites", ["MNST", "CAKE"]),
      ])
    ).toEqual(["MNST", "CAKE"]);
    expect(favoritesOf([pickList("owner", "other", ["AAA"])])).toBeNull();
  });

  it("maps each call to its procedure input", async () => {
    const fake = fakeClient([pickList("owner", "consumer-favorites", ["KO"])]);
    const gateway = createValuationScreenGateway(fake.client);
    expect((await gateway.screen("KO")).symbol).toBe("KO");
    expect(fake.valuationScreen).toHaveBeenCalledWith({ symbol: "KO" });
    expect(await gateway.favorites()).toEqual(["KO"]);
    expect(fake.list).toHaveBeenCalledWith({});
    await gateway.saveFavorites(["MNST", "VSXY"], "2026-12-15");
    expect(fake.importSnapshot).toHaveBeenCalledWith({
      asOf: "2026-12-15",
      list: { name: "Consumer favorites", slug: "consumer-favorites" },
      members: [
        { rank: 1, symbol: "MNST" },
        { rank: 2, symbol: "VSXY" },
      ],
      method: "manual",
      source: "owner",
      sourceLabel: "Owner",
    });
  });

  it("creates the browser client lazily, once, on the page origin", async () => {
    runtime.client = fakeClient([]).client;
    const gateway = createBrowserValuationScreenGateway();
    expect(runtime.origins).toEqual([]);
    await gateway.screen("AAA");
    expect(await gateway.favorites()).toBeNull();
    await gateway.saveFavorites(["AAA"], "2026-12-15");
    expect(runtime.origins).toEqual([window.location.origin]);
    expect(Object.isFrozen(gateway)).toBe(true);
  });
});
