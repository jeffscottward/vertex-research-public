import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  normalizeStrategyDescription,
  normalizeStrategyName,
  normalizeStrategySection,
  normalizeStrategySlug,
  normalizeStrategySourceRef,
  normalizeStrategyTags,
} from "./strategy-library.ts";

// Data migration 0111: QQQ 25-30d monthly defined-risk bull put credit spread (card vertex-qqq-25-30d-monthly-put-idea).
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read(
  "../../migrations/0111_strategy_catalog_qqq_25_30d_monthly_put.sql"
);
const rollback = read(
  "../../rollback/0111_strategy_catalog_qqq_25_30d_monthly_put.down.sql"
);
const journal = JSON.parse(read("../../migrations/meta/_journal.json"));
const snap110 = JSON.parse(read("../../migrations/meta/0110_snapshot.json"));
const snap111 = JSON.parse(read("../../migrations/meta/0111_snapshot.json"));
const results = read(
  "../../../../research/backtests/qqq-25-30d-monthly-put-spread/results.md"
);
const spec = read(
  "../../../../docs/specs/strategies/qqq-25-30d-monthly-put-spread.md"
);

const ROW =
  /\('(strategy-seed-[a-z0-9-]+)', '([a-z0-9-]+)', '((?:[^']|'')+)', '((?:[^']|'')+)', '(python)', '(idea)', '([^']+)', '(\[[^\]]*\])'::jsonb, '([^']+)', '\[\]'::jsonb\)/g;
const rows = [...migration.matchAll(ROW)];

describe("0111_strategy_catalog_qqq_25_30d_monthly_put", () => {
  it("inserts 1 idea row that passes the repository field rules", () => {
    expect(rows).toHaveLength(1);
    const [
      ,
      id,
      slug,
      name,
      description,
      kind,
      status,
      sourceRef,
      tags,
      section,
    ] = rows[0] ?? [];
    expect(id).toBe("strategy-seed-qqq-25-30d-monthly-put-spread");
    expect(slug).toBe("qqq-25-30d-monthly-put-spread");
    expect(kind).toBe("python");
    expect(status).toBe("idea");
    expect(section).toBe("Options income");
    expect(normalizeStrategySlug(slug)).toBe(slug);
    const cleanName = name?.replaceAll("''", "'");
    expect(normalizeStrategyName(cleanName)).toBe(cleanName);
    const text = description?.replaceAll("''", "'");
    expect(normalizeStrategyDescription(text)).toBe(text);
    expect(normalizeStrategySourceRef(sourceRef)).toBe(sourceRef);
    expect(normalizeStrategySection(section)).toBe(section);
    expect(normalizeStrategyTags(JSON.parse(tags ?? "[]"))).toEqual(
      JSON.parse(tags ?? "[]")
    );
    expect(
      existsSync(new URL(`../../../../${sourceRef ?? ""}`, import.meta.url))
    ).toBe(true);
    expect(
      existsSync(
        new URL(
          "../../../../research/backtests/qqq-25-30d-monthly-put-spread/backtest.py",
          import.meta.url
        )
      )
    ).toBe(true);
  });

  it("states the modeled verdict, defined-risk rules, and idea-only status", () => {
    const description = rows[0]?.[4] ?? "";
    expect(results).toContain("## Verdict: IDEA ONLY (MODELED)");
    expect(spec).toContain("## Verdict: IDEA ONLY");
    expect(description).toContain("MODELED");
    expect(description).toContain("IDEA ONLY");
    expect(description).toContain("2% NLV");
    expect(rows[0]?.[8]).toContain('"idea"');
    expect(rows[0]?.[8]).toContain('"defined-risk"');
  });

  it("never overwrites an existing slug", () => {
    return expect(migration).toContain('ON CONFLICT ("slug") DO NOTHING');
  });

  it("is journaled as idx 111 after 0110 with chained snapshot", () => {
    const index = journal.entries.findIndex(
      (entry: { tag: string }) =>
        entry.tag === "0111_strategy_catalog_qqq_25_30d_monthly_put"
    );
    expect(journal.entries[index]).toMatchObject({ idx: 111 });
    expect(journal.entries[index - 1]).toMatchObject({
      tag: "0110_dapper_betty_brant",
    });
    expect(snap111.prevId).toBe(snap110.id);
  });

  it("rollback deletes only the untouched catalog row and guards all 8 FK tables", () => {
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
      expect(rollback).toContain(`"${table}"`);
    }
    return expect(rollback).toContain(
      "'strategy-seed-qqq-25-30d-monthly-put-spread'"
    );
  });
});
