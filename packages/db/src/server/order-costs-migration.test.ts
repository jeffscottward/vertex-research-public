import { readFileSync } from "node:fs";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { vertexOrderFills, vertexOrderQuotes } from "../schema/index.ts";

const TAG = "0130_vertex_order_costs";
const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe(`${TAG} migration`, () => {
  const migration = read(`migrations/${TAG}.sql`);
  const rollback = read(`rollback/${TAG}.down.sql`);
  const dialect = new PgDialect();

  it.each(
    [vertexOrderFills, vertexOrderQuotes].map((table) => getTableConfig(table))
  )("matches the drizzle columns, checks and indexes of $name", (config) => {
    const start = migration.indexOf(`CREATE TABLE "${config.name}" (`);
    expect(start).toBeGreaterThanOrEqual(0);
    const body = migration.slice(start, migration.indexOf("\n);", start));
    expect(
      [...body.matchAll(/^\s+"([a-z_0-9]+)" /gm)].map((match) => match[1])
    ).toEqual(config.columns.map((column) => column.name).sort());
    for (const check of config.checks)
      expect(body).toContain(
        `CONSTRAINT "${check.name}" CHECK (${dialect.sqlToQuery(check.value).sql})`
      );
    for (const index of config.indexes)
      expect(migration).toContain(
        `CREATE INDEX "${index.config.name}" ON "${config.name}"`
      );
  });

  it("only creates tables, with table-level grants for the app role", () => {
    expect(migration).not.toMatch(
      /^\s*(TRUNCATE|UPDATE|DELETE|INSERT|DROP|ALTER)\s/im
    );
    expect(migration.match(/GRANT .*;/gu)).toEqual([
      'GRANT SELECT, INSERT ON TABLE "vertex_order_quotes" TO "vertex_research";',
      'GRANT SELECT, INSERT, UPDATE ON TABLE "vertex_order_fills" TO "vertex_research";',
    ]);
  });

  it("has a guarded rollback that refuses while rows exist and never cascades", () => {
    expect(rollback).toContain(
      "RAISE EXCEPTION 'vertex_order_fills or vertex_order_quotes is not empty; refusing rollback';"
    );
    expect(rollback.match(/^DROP .*;/gmu)).toEqual([
      'DROP TABLE "public"."vertex_order_fills";',
      'DROP TABLE "public"."vertex_order_quotes";',
    ]);
    expect(rollback).not.toMatch(/CASCADE|TRUNCATE/u);
    expect(rollback.trimEnd().endsWith("COMMIT;")).toBe(true);
  });
});
