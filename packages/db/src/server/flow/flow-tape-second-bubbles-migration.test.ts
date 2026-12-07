import { readFileSync } from "node:fs";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { flowTapeSecondBubbles } from "../../schema/index.ts";

describe("0112_flow_tape_second_bubbles migration", () => {
  const read = (path: string) =>
    readFileSync(new URL(path, import.meta.url), "utf8");
  const migration = read(
    "../../../migrations/0112_flow_tape_second_bubbles.sql"
  );
  const rollback = read(
    "../../../rollback/0112_flow_tape_second_bubbles.down.sql"
  );
  const journal = JSON.parse(
    read("../../../migrations/meta/_journal.json")
  ) as {
    entries: { idx: number; tag: string }[];
  };
  const config = getTableConfig(flowTapeSecondBubbles);

  it("only creates flow_tape_second_bubbles and grants the app role", () => {
    expect(migration).not.toMatch(
      /^\s*(TRUNCATE|UPDATE|DELETE|INSERT|DROP|ALTER)\s/im
    );
    expect(
      [...migration.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1])
    ).toEqual(["flow_tape_second_bubbles"]);
    expect(migration).toContain(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "flow_tape_second_bubbles" TO "vertex_research"'
    );
  });

  it("matches the drizzle columns, key and check of flow_tape_second_bubbles", () => {
    const sqlColumns = [...migration.matchAll(/^\s+"([a-z_0-9]+)" /gm)].map(
      (match) => match[1]
    );
    expect([...sqlColumns].sort()).toEqual(
      config.columns.map((column) => column.name).sort()
    );
    expect(migration).toContain('"buy_contracts" integer[] NOT NULL');
    expect(migration).toContain('"sell_contracts" integer[] NOT NULL');
    expect(migration).toContain('"unknown_contracts" integer[] NOT NULL');
    expect(migration).toContain('"vwap_prices" double precision[] NOT NULL');
    expect(migration).toContain('"trades" integer[] NOT NULL');
    expect(migration).toContain('PRIMARY KEY("symbol","minute")');
    const [check] = config.checks;
    expect(config.checks).toHaveLength(1);
    expect(check?.name).toBe("flow_tape_second_bubbles_check");
    const rendered = new PgDialect().sqlToQuery(
      (check as NonNullable<typeof check>).value
    );
    expect(rendered.params).toEqual([]);
    expect(migration).toContain(
      `CONSTRAINT "flow_tape_second_bubbles_check" CHECK (${rendered.sql})`
    );
  });

  it("checks 1D array dimensionality, cardinality = 60, and finite non-negative vwap_prices", () => {
    expect(migration).not.toContain("array_length");
    for (const col of [
      "trades",
      "buy_contracts",
      "sell_contracts",
      "unknown_contracts",
      "vwap_prices",
    ]) {
      expect(migration).toContain(
        `coalesce(array_ndims("flow_tape_second_bubbles"."${col}"), 0) = 1`
      );
      expect(migration).toContain(
        `cardinality("flow_tape_second_bubbles"."${col}") = 60`
      );
    }
    expect(migration).toContain(
      `'Infinity'::double precision > all("flow_tape_second_bubbles"."vwap_prices")`
    );
  });

  it("has a journal entry with its tag", () => {
    expect(journal.entries.map((entry) => entry.tag)).toContain(
      "0112_flow_tape_second_bubbles"
    );
  });

  it("the rollback drops only flow_tape_second_bubbles, without cascade or IF EXISTS, after the timer stop note", () => {
    expect(rollback).not.toMatch(/CASCADE|TRUNCATE|IF EXISTS/u);
    expect(
      [...rollback.matchAll(/^DROP TABLE "public"\."(\w+)";$/gmu)].map(
        (match) => match[1]
      )
    ).toEqual(["flow_tape_second_bubbles"]);
    expect(rollback).toContain("systemctl stop vertex-flow.timer");
  });
});
