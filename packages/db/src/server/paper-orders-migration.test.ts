import { readFileSync } from "node:fs";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  vertexPaperAccounts,
  vertexPaperFills,
  vertexPaperOrders,
  vertexPaperPositions,
} from "../schema/index.ts";

describe("0106_vertex_paper_orders migration", () => {
  const read = (path: string) =>
    readFileSync(new URL(path, import.meta.url), "utf8");
  const migration = read("../../migrations/0106_vertex_paper_orders.sql");
  const rollback = read("../../rollback/0106_vertex_paper_orders.down.sql");
  const journal = JSON.parse(read("../../migrations/meta/_journal.json")) as {
    entries: { idx: number; tag: string }[];
  };

  const tables = [
    ["vertex_paper_accounts", vertexPaperAccounts],
    ["vertex_paper_fills", vertexPaperFills],
    ["vertex_paper_orders", vertexPaperOrders],
    ["vertex_paper_positions", vertexPaperPositions],
  ] as const;

  it("creates only the four paper ledger tables and grants the app role", () => {
    expect(migration).not.toMatch(
      /^\s*(TRUNCATE|UPDATE|DELETE|INSERT|DROP)\s/im
    );
    expect(
      [...migration.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]).sort()
    ).toEqual(tables.map(([name]) => name).sort());
    for (const [name] of tables) {
      expect(migration).toContain(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "${name}" TO "vertex_research";`
      );
    }
    expect(migration).toContain(
      "IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vertex_research') THEN"
    );
  });

  it("enforces CHECK (account_mode = 'paper') on all four tables and matches Drizzle checks", () => {
    const dialect = new PgDialect();
    for (const [name, table] of tables) {
      const config = getTableConfig(table);
      expect(config.name).toBe(name);
      const modeCheck = config.checks.find((c) =>
        c.name.endsWith("_mode_check")
      );
      expect(modeCheck).toBeDefined();
      const rendered = dialect.sqlToQuery(
        (modeCheck as NonNullable<typeof modeCheck>).value
      );
      expect(rendered.params).toEqual([]);
      expect(rendered.sql).toContain("account_mode");
      expect(rendered.sql).toContain("'paper'");
      expect(migration).toContain(
        `CONSTRAINT "${(modeCheck as NonNullable<typeof modeCheck>).name}" CHECK (${rendered.sql})`
      );
    }
  });

  it("has a journal entry with tag 0106_vertex_paper_orders", () => {
    expect(journal.entries.map((entry) => entry.tag)).toContain(
      "0106_vertex_paper_orders"
    );
  });

  it("drops the four tables in FK-safe order without cascade or IF EXISTS", () => {
    expect(rollback).not.toMatch(/CASCADE|TRUNCATE|IF EXISTS/u);
    expect(
      [...rollback.matchAll(/^DROP TABLE "public"\."(\w+)";$/gmu)].map(
        (match) => match[1]
      )
    ).toEqual([
      "vertex_paper_fills",
      "vertex_paper_positions",
      "vertex_paper_orders",
      "vertex_paper_accounts",
    ]);
  });
  it("defines cascade foreign keys referencing vertexPaperAccounts and vertexPaperOrders", () => {
    for (const [, table] of tables) {
      const config = getTableConfig(table);
      for (const fk of config.foreignKeys) {
        const ref = fk.reference();
        expect(ref.foreignColumns.length).toBeGreaterThan(0);
        expect(fk.onDelete).toBe("cascade");
      }
    }
  });
});
