import {
  createNodeDatabase,
  createStrategyValidationRunsRepository,
  STRATEGY_VALIDATION_ATTEMPTS_MAX,
  STRATEGY_VALIDATION_ERROR_MAX,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let testDatabase: PostgresTestDatabase;
let databaseResource: ReturnType<typeof createNodeDatabase>;
let next = 0;
let clock = Date.parse("2026-12-31T12:00:00.000Z");

const repository = () =>
  createStrategyValidationRunsRepository(databaseResource.db, {
    generateId: () => {
      next += 1;
      return `sv-${next}`;
    },
    now: () => {
      clock += 1000;
      return new Date(clock);
    },
  });

const spec = { name: "SMA cross", symbol: "SPY" };
const report = {
  gate: { failed: ["minTrades"], status: "fail" },
  outOfSample: { sharpe: 0.8, totalReturn: 0.21 },
};

describe("strategy validation runs on real Postgres", {
  concurrent: false,
}, () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    databaseResource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 4,
    });
    return await migrate(databaseResource.db);
  }, 60_000);

  afterAll(async () => {
    try {
      if (databaseResource !== undefined) return await databaseResource.close();
      return;
    } finally {
      if (testDatabase !== undefined)
        await dropPostgresTestDatabase(testDatabase);
    }
  }, 60_000);

  it("claims the oldest run once, stores its report and lists the summary", async () => {
    const runs = repository();
    const first = await runs.create({ requestedBy: "operator", spec });
    const second = await runs.create({ requestedBy: "operator", spec });
    expect(first).toMatchObject({ attempts: 0, spec, status: "queued" });

    const claimed = await Promise.all([runs.claimNext(), runs.claimNext()]);
    expect(claimed.map((run) => run?.id).sort()).toEqual([first.id, second.id]);
    await expect(runs.claimNext()).resolves.toBeNull();
    expect(claimed[0]).toMatchObject({ attempts: 1, status: "running" });

    await expect(runs.complete(first.id, report)).resolves.toMatchObject({
      report,
      status: "succeeded",
    });
    await expect(runs.complete(first.id, report)).resolves.toBeNull();
    await expect(runs.fail(first.id, "late")).resolves.toBeNull();
    await expect(runs.fail(second.id, "x".repeat(700))).resolves.toMatchObject({
      error: "x".repeat(STRATEGY_VALIDATION_ERROR_MAX),
      status: "failed",
    });

    await expect(runs.get(first.id)).resolves.toMatchObject({ report });
    await expect(runs.get("missing")).resolves.toBeNull();
    const listed = await runs.list(10);
    expect(listed.map((run) => run.id)).toEqual([second.id, first.id]);
    expect(listed[1]).toMatchObject({
      gateFailed: 1,
      gateStatus: "fail",
      outOfSampleReturn: 0.21,
      outOfSampleSharpe: 0.8,
    });
    expect(listed[1]).not.toHaveProperty("report");
    expect(listed[0]).toMatchObject({
      gateFailed: null,
      gateStatus: null,
      outOfSampleReturn: null,
    });
    await expect(runs.list(0)).resolves.toHaveLength(1);
  });

  it("puts a stopped run back in the queue a limited number of times", async () => {
    const runs = repository();
    const { id } = await runs.create({ requestedBy: "operator", spec });
    await expect(runs.release(id)).resolves.toBeNull();
    for (
      let attempt = 1;
      attempt < STRATEGY_VALIDATION_ATTEMPTS_MAX;
      attempt += 1
    ) {
      expect((await runs.claimNext())?.attempts).toBe(attempt);
      await expect(runs.release(id)).resolves.toMatchObject({
        startedAt: null,
        status: "queued",
      });
    }
    await runs.claimNext();
    await expect(runs.release(id)).resolves.toBeNull();
    await expect(runs.fail(id, "  ")).resolves.toMatchObject({
      error: "Validation failed",
    });
  });

  it("fails only the runs that started before the limit", async () => {
    const runs = repository();
    const old = await runs.create({ requestedBy: "operator", spec });
    const claimedOld = await runs.claimNext();
    const fresh = await runs.create({ requestedBy: "operator", spec });
    const claimedFresh = await runs.claimNext();
    expect(claimedOld?.id).toBe(old.id);
    await expect(
      runs.failStale(claimedFresh?.startedAt as Date, "stopped")
    ).resolves.toBe(1);
    await expect(runs.get(old.id)).resolves.toMatchObject({
      error: "stopped",
      status: "failed",
    });
    await expect(runs.get(fresh.id)).resolves.toMatchObject({
      status: "running",
    });
  });
});
