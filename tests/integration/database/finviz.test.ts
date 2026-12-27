import { readFileSync } from "node:fs";

import {
  createFinvizRepository,
  createNodeDatabase,
  type Database,
  type FinvizRepository,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const readSql = (path: string) =>
  readFileSync(
    new URL(`../../../packages/db/${path}`, import.meta.url),
    "utf8"
  );

let testDatabase: PostgresTestDatabase | undefined;
const postgres = (): PostgresTestDatabase => {
  if (testDatabase === undefined) throw new Error("Database not started");
  return testDatabase;
};
let resource: { db: Database; close: () => Promise<void> } | undefined;

const repository = (): FinvizRepository => {
  if (resource === undefined) throw new Error("Database not started");
  return createFinvizRepository(resource.db);
};

// 23:59 New York on 2026-12-28 (UTC-5).
const NOW = new Date("2026-12-29T04:59:00.000Z");
const after = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const acquire = (source: string, now: Date, dayLimit = 200) =>
  repository().acquire({ dayLimit, leaseMs: 13_000, now, source });

describe("finviz repository (Postgres)", () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    resource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 8,
    });
    await migrate(resource.db);
  });

  afterAll(async () => {
    try {
      await resource?.close();
    } finally {
      if (testDatabase !== undefined)
        await dropPostgresTestDatabase(testDatabase);
    }
  });

  it("rolls back and applies again, but not during a pause", async () => {
    const rollback = readSql("rollback/0131_finviz_source.down.sql");
    const pause = (until: string) =>
      postgres().query(
        `insert into finviz_request_gate (source, lease_until, paused_until, day, day_count) values ('stop', now(), ${until}, current_date, 0) on conflict (source) do update set paused_until = excluded.paused_until`
      );
    // The design tells an operator to stop the reader this way; "infinity" is not a time in JavaScript.
    await expect(pause("'infinity'")).rejects.toThrow(
      "finviz_request_gate_fields_check"
    );
    await pause("now() + interval '1 day'");
    await expect(postgres().query(rollback)).rejects.toThrow("running pause");
    await postgres()
      .query("rollback")
      .catch(() => undefined);
    await pause("null");
    await postgres().query(rollback);
    await postgres().query(readSql("migrations/0131_finviz_source.sql"));
    expect(await repository().find("EME")).toBeNull();
  });

  it("rolls back the list pages alone and applies them again", async () => {
    const store = repository();
    const page = "groups/industry";
    await store.savePageProblem({ at: NOW, page, problem: "unreadable" });
    const payload = { rows: [] };
    await store.savePage({
      at: after(1),
      page,
      payload,
      source: "finviz_page",
    });
    await store.savePageProblem({ at: after(2), page, problem: "unreadable" });
    expect(await store.findPage(page)).toEqual({
      checkedAt: after(2),
      fetchedAt: after(1),
      page,
      payload,
      problem: "unreadable",
      source: "finviz_page",
    });
    await postgres().query(readSql("rollback/0132_finviz_lists.down.sql"));
    // The request gate and its pause stay.
    expect(await acquire("after-rollback", NOW)).toMatchObject({
      status: "acquired",
    });
    await postgres().query(readSql("migrations/0132_finviz_lists.sql"));
    expect(await store.findPage(page)).toBeNull();
  });

  it("gives the lease to one of many parallel requests", async () => {
    // The row exists, so only its lock keeps the requests apart.
    await acquire("parallel", after(-60));
    const results = await Promise.all(
      Array.from({ length: 12 }, () => acquire("parallel", NOW))
    );
    expect(results.filter(({ status }) => status === "acquired")).toHaveLength(
      1
    );
    expect(results.filter(({ status }) => status === "busy")).toHaveLength(11);
  });

  it("frees the lease at the release time, or when it ends without a release", async () => {
    await acquire("lease", NOW);
    expect(await acquire("lease", after(12))).toEqual({ status: "busy" });
    expect(await acquire("lease", after(13))).toEqual({
      lease: after(26),
      status: "acquired",
    });
    const release = (lease: Date) =>
      repository().release({
        lease,
        nextAt: after(17),
        pause: null,
        source: "lease",
      });
    // The first read ends late: its lease is over, so it must not end the second one.
    await release(after(13));
    expect(await acquire("lease", after(18))).toEqual({ status: "busy" });
    await release(after(26));
    expect(await acquire("lease", after(16))).toEqual({ status: "busy" });
    expect(await acquire("lease", after(17))).toMatchObject({
      status: "acquired",
    });
  });

  it("counts taken leases only and starts again on the next New York day", async () => {
    expect(await acquire("day", NOW, 1)).toMatchObject({
      status: "acquired",
    });
    await repository().release({
      lease: after(13),
      nextAt: NOW,
      pause: null,
      source: "day",
    });
    expect(await acquire("day", after(20), 1)).toEqual({ status: "day_limit" });
    // A higher limit still has reads left: the refused try was not counted.
    expect(await acquire("day", after(21), 2)).toMatchObject({
      status: "acquired",
    });
    // Midnight in New York, not in UTC.
    expect(await acquire("day", after(60), 1)).toMatchObject({
      status: "acquired",
    });
  });

  it("pauses one source and keeps the longer pause with its reason", async () => {
    await acquire("paused", NOW);
    const long = { reason: "Finviz refused (HTTP 403)", until: after(86_400) };
    await repository().release({
      lease: after(13),
      nextAt: NOW,
      pause: long,
      source: "paused",
    });
    await repository().release({
      lease: after(13),
      nextAt: NOW,
      pause: { reason: "timeout", until: after(600) },
      source: "paused",
    });
    expect(await acquire("paused", after(700))).toEqual({
      ...long,
      status: "paused",
    });
    expect(await acquire("other", after(700))).toMatchObject({
      status: "acquired",
    });
    expect(await acquire("paused", after(86_400))).toMatchObject({
      status: "acquired",
    });
  });

  it("keeps the last good detail when a later read has a problem", async () => {
    const store = repository();
    expect(await store.find("EME")).toBeNull();
    await store.saveProblem({ at: NOW, problem: "unreadable", ticker: "EME" });
    expect(await store.find("EME")).toEqual({
      checkedAt: NOW,
      fetchedAt: null,
      payload: null,
      problem: "unreadable",
      source: null,
      ticker: "EME",
    });
    const payload = { name: "Example Corp" };
    await store.saveDetail({
      at: after(1),
      payload,
      source: "finviz_page",
      ticker: "EME",
    });
    await store.saveProblem({
      at: after(2),
      problem: "not_covered",
      ticker: "EME",
    });
    expect(await store.find("EME")).toEqual({
      checkedAt: after(2),
      fetchedAt: after(1),
      payload,
      problem: "not_covered",
      source: "finviz_page",
      ticker: "EME",
    });
  });
});
