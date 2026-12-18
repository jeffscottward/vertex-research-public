import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  createPickListSourceRegistry,
  jsonFileSource,
  type PickListSource,
  PickListSourceError,
  WISHLIST_SOURCE,
  wishlistTomlSource,
} from "./pick-list-sources.ts";

const sourceWith = (id: string): PickListSource => ({
  id,
  label: `${id} label`,
  load: async () => [],
});

const jsonSource = (text: string, asOf?: string) =>
  jsonFileSource({
    id: "json",
    label: "JSON file",
    read: async () => text,
    ...(asOf === undefined ? {} : { asOf }),
  });

describe("createPickListSourceRegistry", () => {
  it("finds sources by id and lists the ids", () => {
    const registry = createPickListSourceRegistry([
      sourceWith("json"),
      sourceWith("wishlist"),
    ]);
    expect(registry.ids()).toEqual(["json", "wishlist"]);
    expect(registry.get("wishlist")?.label).toBe("wishlist label");
    expect(registry.get("missing")).toBeNull();
  });

  it("rejects duplicate and malformed ids", () => {
    expect(() =>
      createPickListSourceRegistry([sourceWith("json"), sourceWith("json")])
    ).toThrow(new PickListSourceError("Duplicate source id: json"));
    expect(() => createPickListSourceRegistry([sourceWith("Bad Id")])).toThrow(
      "Invalid source id: Bad Id"
    );
  });
});

describe("jsonFileSource", () => {
  it("reads a lists document as manual snapshots", async () => {
    const source = jsonSource(
      JSON.stringify({
        lists: [
          {
            asOf: "2026-11-01",
            members: [{ rank: 1, symbol: "aapl", targetPrice: 250 }],
            method: "adapter",
            name: "Core picks",
            slug: "core",
          },
          {
            members: [{ symbol: "MSFT" }],
            name: "Growth",
            slug: "growth",
          },
        ],
        source: "newsletter",
        sourceLabel: "Monthly newsletter",
      }),
      "2026-11-04"
    );
    expect(source.id).toBe("json");
    expect(source.label).toBe("JSON file");
    await expect(source.load()).resolves.toEqual([
      {
        asOf: "2026-11-01",
        list: { name: "Core picks", slug: "core" },
        members: [{ rank: 1, symbol: "AAPL", targetPrice: 250 }],
        method: "manual",
        source: "newsletter",
        sourceLabel: "Monthly newsletter",
      },
      {
        asOf: "2026-11-04",
        list: { name: "Growth", slug: "growth" },
        members: [{ symbol: "MSFT" }],
        method: "manual",
        source: "newsletter",
        sourceLabel: "Monthly newsletter",
      },
    ]);
  });

  it("reads one snapshot in the import shape", async () => {
    const snapshot = {
      asOf: "2026-10-31",
      list: { name: "Value", slug: "value" },
      members: [{ sector: "Energy", symbol: "XOM" }],
      method: "adapter",
      source: "strategy",
      sourceLabel: "Strategy holdings",
    };
    await expect(jsonSource(JSON.stringify(snapshot)).load()).resolves.toEqual([
      { ...snapshot, method: "manual" },
    ]);
  });

  it("applies an explicit adapter method to multi-list and single-snapshot documents", async () => {
    const multi = jsonFileSource({
      asOf: "2026-12-17",
      id: "json",
      label: "JSON file",
      method: "adapter",
      read: async () =>
        JSON.stringify({
          lists: [
            {
              members: [{ rank: 1, symbol: "IBM" }],
              method: "manual",
              name: "Value picks",
              slug: "value",
            },
          ],
          source: "feed",
          sourceLabel: "Research feed",
        }),
    });
    await expect(multi.load()).resolves.toEqual([
      {
        asOf: "2026-12-17",
        list: { name: "Value picks", slug: "value" },
        members: [{ rank: 1, symbol: "IBM" }],
        method: "adapter",
        source: "feed",
        sourceLabel: "Research feed",
      },
    ]);

    const single = jsonFileSource({
      id: "json",
      label: "JSON file",
      method: "adapter",
      read: async () =>
        JSON.stringify({
          asOf: "2026-12-17",
          list: { name: "Core picks", slug: "core" },
          members: [{ symbol: "RJF" }],
          method: "manual",
          source: "feed",
          sourceLabel: "Research feed",
        }),
    });
    await expect(single.load()).resolves.toEqual([
      {
        asOf: "2026-12-17",
        list: { name: "Core picks", slug: "core" },
        members: [{ symbol: "RJF" }],
        method: "adapter",
        source: "feed",
        sourceLabel: "Research feed",
      },
    ]);
  });

  it("names the invalid list and field", async () => {
    await expect(
      jsonSource(
        JSON.stringify({
          lists: [{ members: [], name: "Core", slug: "core" }],
          source: "newsletter",
          sourceLabel: "Monthly newsletter",
        })
      ).load()
    ).rejects.toThrow(
      /^lists\[0\] is not a valid pick list: asOf: .+; members: /u
    );
    await expect(jsonSource("{}").load()).rejects.toThrow(
      /^The file is not a valid pick list: /u
    );
  });

  it("reports the root of a document that is not an object", async () => {
    await expect(jsonSource("[1]").load()).rejects.toThrow(
      "The file must hold a JSON object (a lists document or one snapshot)"
    );
    await expect(jsonSource("not json").load()).rejects.toThrow(
      new PickListSourceError("The file is not valid JSON")
    );
  });

  it("passes read failures through", async () => {
    const failing = jsonFileSource({
      id: "json",
      label: "JSON file",
      read: async () => {
        throw new Error("ENOENT: no such file");
      },
    });
    await expect(failing.load()).rejects.toThrow("ENOENT: no such file");
  });
});

describe("wishlistTomlSource", () => {
  const load = (document: unknown) =>
    wishlistTomlSource({ asOf: "2026-11-05", read: async () => document });

  it("imports enabled symbols with notes as the thesis", async () => {
    const source = load({
      symbol: [
        { budget_usd: 5000, enabled: true, note: " dip ", symbol: "META" },
        { note: "", symbol: "tsla" },
        { enabled: false, note: "paused", symbol: "LRCX" },
        { enabled: true, note: "x".repeat(2100), symbol: "QQQ" },
      ],
    });
    expect(source.id).toBe(WISHLIST_SOURCE.source);
    expect(source.label).toBe("Owner wish list");
    const [snapshot] = await source.load();
    expect(snapshot).toEqual({
      asOf: "2026-11-05",
      list: { name: "Wish list", slug: "wishlist" },
      members: [
        { symbol: "META", thesis: "dip" },
        { symbol: "TSLA" },
        { symbol: "QQQ", thesis: "x".repeat(2000) },
      ],
      method: "manual",
      source: "wishlist",
      sourceLabel: "Owner wish list",
    });
  });

  it("rejects a malformed or empty wish list", async () => {
    await expect(load({ symbol: [{ enabled: true }] }).load()).rejects.toThrow(
      /^The wish list is not valid: symbol\.0\.symbol: /u
    );
    await expect(load({}).load()).rejects.toThrow(
      "The wish list has no enabled symbols"
    );
    await expect(load(null).load()).rejects.toThrow(
      /^The wish list is not valid: \(root\): /u
    );
  });

  it("validates the snapshot", async () => {
    await expect(
      wishlistTomlSource({
        asOf: "yesterday",
        read: async () => ({ symbol: [{ symbol: "META" }] }),
      }).load()
    ).rejects.toThrow(/^The wish list is not a valid pick list: asOf: /u);
  });
});

describe("vendor-free core pick-list modules", () => {
  it("contains no vendor names in core pick-list contracts, sources, server, repository, or importer", () => {
    const repoRoot = resolve(import.meta.dirname, "../../../..");
    const coreFiles = [
      "packages/api/src/contracts/pick-lists.ts",
      "packages/api/src/pick-lists/pick-list-sources.ts",
      "packages/api/src/server/pick-lists.ts",
      "packages/db/src/server/pick-list-repository.ts",
      "scripts/pick-lists/import.ts",
    ];
    for (const rel of coreFiles) {
      const content = readFileSync(resolve(repoRoot, rel), "utf8");
      expect(content, rel).not.toMatch(/\b(moby|propicks)\b/iu);
    }
  });
});
