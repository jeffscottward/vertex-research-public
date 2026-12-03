import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  normalizeStrategyDescription,
  normalizeStrategyName,
  normalizeStrategyParams,
  normalizeStrategySection,
  normalizeStrategySlug,
  normalizeStrategySourceRef,
  normalizeStrategyTags,
  slugifyStrategyName,
} from "./strategy-library.ts";

// Data migration 0109: 16 quant models from the quantfinance.ai Instagram carousel
// (card vertex-quant-16-models-catalog). Research only.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const TAG = "0109_strategy_catalog_quant_16_models";
const migration = read(`../../migrations/${TAG}.sql`);
const rollback = read(`../../rollback/${TAG}.down.sql`);
const journal = JSON.parse(read("../../migrations/meta/_journal.json")) as {
  entries: { idx: number; tag: string }[];
};
const repoFile = (path: string) =>
  existsSync(new URL(`../../../../${path}`, import.meta.url));

const ROW =
  /\('(strategy-seed-[a-z0-9-]+)', '([a-z0-9-]+)', '((?:[^']|'')+)', '((?:[^']|'')+)', '(python)', '(idea)', '([^']+)', '(\[[^\]]*\])'::jsonb, '([^']+)', '(\[(?:[^']|'')*\])'::jsonb\)/g;
const rows = [...migration.matchAll(ROW)];

describe(TAG, () => {
  it("inserts 16 research-only instagram-carousel idea rows that pass repository field rules", () => {
    expect(rows).toHaveLength(16);
    const seenSlugs = new Set<string>();
    let withParams = 0;

    for (const [
      ,
      id,
      slug,
      rawName,
      rawDescription,
      kind,
      status,
      sourceRef,
      rawTags,
      section,
      rawParams,
    ] of rows) {
      expect(id).toBe(`strategy-seed-${slug}`);
      expect(kind).toBe("python");
      expect(status).toBe("idea");
      expect(section).toBe("Quant models");
      expect(normalizeStrategySlug(slug)).toBe(slug);
      const name = rawName?.replaceAll("''", "'") ?? "";
      expect(normalizeStrategyName(name)).toBe(name);
      expect(slugifyStrategyName(name)).toBe(slug);
      expect(seenSlugs.has(slug ?? "")).toBe(false);
      seenSlugs.add(slug ?? "");

      const description = rawDescription?.replaceAll("''", "'") ?? "";
      expect(normalizeStrategyDescription(description)).toBe(description);
      expect(description).toContain("Where it breaks:");
      expect(description).toContain("How to validate:");
      expect(description).toContain("https://www.instagram.com/p/DfhdwYLISKb/");
      expect(description).toContain("b947ef4a-1183-4949-9968-c726005ccfd8");
      expect(description).toContain("Research only.");

      expect(normalizeStrategySourceRef(sourceRef)).toBe(sourceRef);
      expect(repoFile(sourceRef ?? "")).toBe(true);
      expect(normalizeStrategySection(section)).toBe(section);

      const parsedTags = JSON.parse(rawTags ?? "[]") as string[];
      expect(normalizeStrategyTags(parsedTags)).toEqual(parsedTags);
      expect(parsedTags).toContain("instagram-carousel");
      expect(parsedTags).toContain("research-only");
      expect(parsedTags).toContain("quant-model");
      for (const forbidden of [
        "validated",
        "backtest-study",
        "quantconnect-idea",
        "failed",
      ]) {
        expect(parsedTags).not.toContain(forbidden);
      }

      const parsedParams = JSON.parse(rawParams ?? "null");
      expect(Array.isArray(parsedParams)).toBe(true);
      expect(normalizeStrategyParams(parsedParams)).toEqual(parsedParams);
      if ((parsedParams as unknown[]).length > 0) withParams += 1;
    }

    expect(seenSlugs.size).toBe(16);
    expect(withParams).toBe(15);
  });

  it("never overwrites an existing slug", () => {
    return expect(migration).toContain('ON CONFLICT ("slug") DO NOTHING');
  });

  it("is journaled under its own number right after the entry before it", () => {
    const number = Number.parseInt(TAG.slice(0, 4), 10);
    const index = journal.entries.findIndex((entry) => entry.tag === TAG);
    expect(journal.entries[index]).toMatchObject({ idx: number });
    return expect(journal.entries[index - 1]).toMatchObject({
      idx: number - 1,
    });
  });

  return it("rolls back only unedited, unreferenced rows and never cascades", () => {
    expect(rollback).toContain(
      'LOCK TABLE "public"."strategies" IN ACCESS EXCLUSIVE MODE'
    );
    expect(rollback).toContain("refusing rollback");
    expect(rollback).toContain('"updated_at" <> s."created_at"');
    expect(rollback).not.toMatch(/CASCADE|TRUNCATE|DROP/i);
    for (const table of [
      "strategy_presets",
      "backtest_results",
      "backtest_runs",
      "optimization_runs",
      "strategy_specs",
      "deployment_requests",
      "sealed_holdout_ledger",
      "autopilot_candidates",
    ]) {
      expect(rollback).toContain(`"public"."${table}"`);
    }
    for (const [, id] of rows) {
      expect(rollback.match(new RegExp(`'${id}'`, "g"))).toHaveLength(2);
    }
  });
});
