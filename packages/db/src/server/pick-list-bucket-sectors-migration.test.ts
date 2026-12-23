import { readFileSync } from "node:fs";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { pickListBucketSectors } from "../schema/index.ts";

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

describe("pick_list_bucket_sectors migration", () => {
  const journal = JSON.parse(read("../../migrations/meta/_journal.json")) as {
    entries: { tag: string }[];
  };
  const tag = journal.entries.find((entry) =>
    entry.tag.endsWith("_pick_list_bucket_sectors")
  )?.tag;
  const migration = read(`../../migrations/${tag}.sql`);

  it("matches the drizzle table", () => {
    const config = getTableConfig(pickListBucketSectors);
    const body = migration.slice(0, migration.indexOf("\n);"));
    expect(
      [...body.matchAll(/^\s+"([a-z_]+)" /gmu)].map((match) => match[1])
    ).toEqual(config.columns.map((column) => column.name));
    for (const check of config.checks)
      expect(body).toContain(
        `CONSTRAINT "${check.name}" CHECK (${new PgDialect().sqlToQuery(check.value).sql})`
      );
    expect(config.foreignKeys.map((key) => key.onDelete)).toEqual(["cascade"]);
  });

  it("grants the app role what the repository uses and changes no existing table", () => {
    expect(migration).toContain(
      'GRANT SELECT, INSERT, DELETE ON TABLE "pick_list_bucket_sectors" TO "vertex_research"'
    );
    expect(migration).not.toMatch(/^\s*(TRUNCATE|UPDATE|DELETE|DROP)\s/imu);
    expect(migration.match(/INSERT INTO "public"\."(\w+)"/gu)).toEqual([
      'INSERT INTO "public"."pick_list_bucket_sectors"',
    ]);
  });

  it("has a rollback that drops only this table", () => {
    const rollback = read(`../../rollback/${tag}.down.sql`);
    expect(rollback.match(/DROP TABLE.*/gu)).toEqual([
      'DROP TABLE IF EXISTS "public"."pick_list_bucket_sectors";',
    ]);
    expect(rollback).not.toMatch(/CASCADE|TRUNCATE|DELETE FROM/u);
  });
});
