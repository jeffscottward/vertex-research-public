import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createNodeDatabase,
  createPickListRepository,
  type DatabaseResource,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MIGRATIONS = fileURLToPath(
  new URL("../../../packages/db/migrations", import.meta.url)
);
const TAG_SUFFIX = "_pick_list_bucket_sectors";

let testDatabase: PostgresTestDatabase | undefined;
let resource: DatabaseResource | undefined;
let previousMigrations: string | undefined;

/** Every migration before the bucket sectors one. */
const writePreviousMigrations = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), "vertex-bucket-sectors-"));
  await cp(MIGRATIONS, folder, { recursive: true });
  const path = join(folder, "meta/_journal.json");
  const journal = JSON.parse(await readFile(path, "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((entry) =>
    entry.tag.endsWith(TAG_SUFFIX)
  );
  expect(index).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, index);
  await writeFile(path, JSON.stringify(journal));
  return folder;
};

describe("pick list bucket sectors migration", { concurrent: false }, () => {
  beforeAll(async () => {
    previousMigrations = await writePreviousMigrations();
    testDatabase = await createPostgresTestDatabase();
    resource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 2,
    });
    await migrate(resource.db, { migrationsFolder: previousMigrations });
  }, 60_000);

  afterAll(async () => {
    try {
      await resource?.close();
    } finally {
      try {
        if (testDatabase !== undefined)
          await dropPostgresTestDatabase(testDatabase);
      } finally {
        if (previousMigrations !== undefined)
          await rm(previousMigrations, { force: true, recursive: true });
      }
    }
  }, 60_000);

  it("backfills each bucket member with the newest named sector of its own list", async () => {
    if (testDatabase === undefined || resource === undefined)
      throw new Error("Database not started");
    const database = testDatabase;
    await database.query(
      `INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
       VALUES ('owner', 'Owner', 'owner@example.test', true, now(), now())`
    );
    await database.query(
      `INSERT INTO baskets (id, user_id, symbol, name) VALUES
         ('basket-core', 'owner', 'CORE', 'Core'),
         ('basket-other', 'owner', 'OTHER', 'Other')`
    );
    await database.query(
      `INSERT INTO basket_members (basket_id, symbol, weight) VALUES
         ('basket-core', 'AAA', 0.25), ('basket-core', 'BBB', 0.25),
         ('basket-core', 'CCC', 0.25), ('basket-core', 'DDD', 0.25),
         ('basket-other', 'AAA', 1)`
    );
    await database.query(
      `INSERT INTO pick_lists (id, user_id, source, source_label, slug, name, bucket_symbol, bucket_basket_id) VALUES
         ('core', 'owner', 'news', 'News', 'core', 'Core', 'CORE', 'basket-core'),
         ('other', 'owner', 'news', 'News', 'other', 'Other', 'OTHER', 'basket-other'),
         ('loose', 'owner', 'news', 'News', 'loose', 'Loose', NULL, NULL)`
    );
    await database.query(
      `INSERT INTO pick_list_snapshots (id, pick_list_id, as_of, method) VALUES
         ('core-1', 'core', '2026-11-01', 'manual'),
         ('core-2', 'core', '2026-12-01', 'manual'),
         ('other-1', 'other', '2026-12-02', 'manual'),
         ('loose-1', 'loose', '2026-12-03', 'manual')`
    );
    await database.query(
      `INSERT INTO pick_list_members (snapshot_id, symbol, sector) VALUES
         ('core-1', 'AAA', 'Energy'), ('core-1', 'BBB', 'Utilities'),
         ('core-1', 'DDD', 'Materials'),
         ('core-2', 'AAA', 'Technology'), ('core-2', 'CCC', NULL),
         ('core-2', 'DDD', ' '), ('core-2', 'NEW', 'Energy'),
         ('other-1', 'AAA', 'Financials'), ('loose-1', 'AAA', 'Industrials')`
    );

    await migrate(resource.db);

    // AAA: newest wins. BBB: only the older snapshot has it. CCC: no sector known. DDD: a blank
    // sector is no sector. NEW: not in the bucket.
    expect(
      await database.query(
        "SELECT pick_list_id, symbol, sector, as_of::text FROM pick_list_bucket_sectors ORDER BY 1, 2"
      )
    ).toEqual([
      {
        as_of: "2026-12-01",
        pick_list_id: "core",
        sector: "Technology",
        symbol: "AAA",
      },
      {
        as_of: "2026-11-01",
        pick_list_id: "core",
        sector: "Utilities",
        symbol: "BBB",
      },
      {
        as_of: "2026-11-01",
        pick_list_id: "core",
        sector: "Materials",
        symbol: "DDD",
      },
      {
        as_of: "2026-12-02",
        pick_list_id: "other",
        sector: "Financials",
        symbol: "AAA",
      },
    ]);
    const lists = await createPickListRepository(resource.db).listByUser(
      "owner"
    );
    expect(
      lists.map((entry) => [entry.list.id, entry.bucketSectors.length])
    ).toEqual([
      ["core", 3],
      ["loose", 0],
      ["other", 1],
    ]);
  });
});
