import { readFileSync } from "node:fs";

import {
  createNodeDatabase,
  createStrategyLibraryRepository,
  type Database,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  QUANT_16_MARKET_NOTE_ID,
  QUANT_16_MODELS,
  QUANT_16_SECTION,
  seedQuant16Models,
} from "../../../scripts/strategy-library/quant-16-models.ts";

// Data migration 0109 (16 quantfinance.ai quant models), its guarded rollback, and the
// repository-backed seeder (seedQuant16Models) against a real Postgres database.
const migrationSql = readFileSync(
  new URL(
    "../../../packages/db/migrations/0109_strategy_catalog_quant_16_models.sql",
    import.meta.url
  ),
  "utf8"
);
const rollbackSql = readFileSync(
  new URL(
    "../../../packages/db/rollback/0109_strategy_catalog_quant_16_models.down.sql",
    import.meta.url
  ),
  "utf8"
);

const SLUGS = QUANT_16_MODELS.map((entry) => entry.slug);

let testDatabase: PostgresTestDatabase | undefined;
let resource: { db: Database; close: () => Promise<void> } | undefined;

const postgres = (): PostgresTestDatabase => {
  if (testDatabase === undefined) throw new Error("Database not started");
  return testDatabase;
};

const countCatalogRows = async (): Promise<number> => {
  const placeholders = SLUGS.map((slug) => `'${slug}'`).join(", ");
  const result = await postgres().query<{ n: number }>(
    `select count(*)::int as n from strategies where slug in (${placeholders})`
  );
  return result[0]?.n ?? Number.NaN;
};

describe("0109 16 quant models catalog + repository seeder (Postgres)", () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    resource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 2,
    });
    await migrate(resource.db);
  }, 60_000);

  afterAll(async () => {
    await resource?.close();
    if (testDatabase !== undefined)
      await dropPostgresTestDatabase(testDatabase);
  });

  it("seeds all 16 research-only instagram-carousel ideas idempotently and lists them through the repository", async () => {
    if (resource === undefined) throw new Error("Database resource missing");
    expect(await countCatalogRows()).toBe(16);

    const repository = createStrategyLibraryRepository(resource.db);
    const carouselRows = await repository.list({
      limit: 500,
      tag: "instagram-carousel",
    });
    // 4 validated carousel rows from 0032 + 16 new quant model ideas from 0109 = 20 total.
    const quantRows = carouselRows.filter((row) => SLUGS.includes(row.slug));
    expect(quantRows).toHaveLength(16);
    expect(carouselRows.length).toBeGreaterThanOrEqual(20);

    for (const row of quantRows) {
      expect(row.status).toBe("idea");
      expect(row.kind).toBe("python");
      expect(row.section).toBe(QUANT_16_SECTION);
      expect(row.tags).toContain("instagram-carousel");
      expect(row.tags).toContain("research-only");
      expect(row.tags).toContain("quant-model");
      expect(row.description).toContain(QUANT_16_MARKET_NOTE_ID);
      expect(row.presetCount).toBe(0);
      expect(row.backtestCount).toBe(0);
      expect(row.externalValidation).toBeNull();
    }

    // Re-running migration SQL and running the repository seeder are both idempotent.
    await postgres().query(migrationSql);
    expect(await countCatalogRows()).toBe(16);

    const seedResult = await seedQuant16Models(repository);
    expect(seedResult.created).toEqual([]);
    expect(seedResult.skipped).toEqual(SLUGS);
  });

  it("refuses rollback while a row was edited", async () => {
    await postgres().query(
      "update strategies set updated_at = updated_at + interval '1 second' where slug = 'kalman-filter'"
    );
    await expect(postgres().query(rollbackSql)).rejects.toThrow(
      /refusing rollback/u
    );
    await postgres().query("ROLLBACK");
    expect(await countCatalogRows()).toBe(16);
    await postgres().query(
      "update strategies set updated_at = created_at where slug = 'kalman-filter'"
    );
  });

  it("refuses rollback while a backtest run references any catalog row", async () => {
    await postgres().query(
      "insert into backtest_runs (id, status, spec, engine_version, requested_by, strategy_id) values ('q16-guard-run', 'queued', '{}'::jsonb, 'test', 'test', 'strategy-seed-garch-1-1')"
    );
    await expect(postgres().query(rollbackSql)).rejects.toThrow(
      /refusing rollback/u
    );
    await postgres().query("ROLLBACK");
    expect(await countCatalogRows()).toBe(16);
    await postgres().query(
      "delete from backtest_runs where id = 'q16-guard-run'"
    );
  });

  it("deletes all 16 untouched rows on rollback and re-seeds all 16 cleanly via StrategyLibraryRepository", async () => {
    if (resource === undefined) throw new Error("Database resource missing");
    await postgres().query(rollbackSql);
    expect(await countCatalogRows()).toBe(0);

    // Documented repository write path (zero raw SQL) re-creates all 16 entries cleanly.
    const repository = createStrategyLibraryRepository(resource.db);
    const first = await seedQuant16Models(repository);
    expect(first.created).toEqual(SLUGS);
    expect(first.skipped).toEqual([]);
    expect(await countCatalogRows()).toBe(16);

    const second = await seedQuant16Models(repository);
    expect(second.created).toEqual([]);
    expect(second.skipped).toEqual(SLUGS);
  });
});
