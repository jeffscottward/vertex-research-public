import { flowSamples, users } from "@darkfactory/db/schema";
import {
  createAutopilotRepository,
  createBacktestRunsRepository,
  createDeploymentRequestsRepository,
  createFlowRepository,
  createNodeDatabase,
  createOpenbbRepository,
  createOptimizationRunsRepository,
  createPriceAlertRepository,
  createSignalAlertRepository,
  createStrategyLibraryRepository,
  type DatabaseResource,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The exact count reads of systemStatus.overview on real Postgres: one grouped statement for each
// record type, the 24-hour failure window, the newest time, the operator owner rule of the alert
// counts, and the one-statement reads of the flow samples and the OpenBB table dates. The unit
// tests check the SQL shape with doubles; this suite runs the SQL.

const HOUR_MS = 3_600_000;
const T0 = Date.parse("2026-11-20T12:00:00.000Z");

let testDatabase: PostgresTestDatabase;
let databaseResource: DatabaseResource;
let clock = T0;
let next = 0;
const dependencies = {
  generateId: () => {
    next += 1;
    return `rc-${String(next).padStart(4, "0")}`;
  },
  now: () => new Date(clock),
};

const at = (ms: number): Date => new Date(ms);

describe("exact record counts on real Postgres", { concurrent: false }, () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    databaseResource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 4,
    });
    await migrate(databaseResource.db);
    return await databaseResource.db.insert(users).values([
      {
        email: "Operator@Domain.test",
        emailVerified: true,
        id: "operator",
        name: "operator",
        status: "active",
      },
      {
        email: "member@domain.test",
        emailVerified: true,
        id: "member",
        name: "member",
        status: "active",
      },
    ]);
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

  it("reads every count read of an empty database as zero, with no time", async () => {
    const { db } = databaseResource;
    const since = at(T0 - 24 * HOUR_MS);
    await expect(
      createDeploymentRequestsRepository(db, dependencies).countByStatus(since)
    ).resolves.toEqual([]);
    await expect(
      createOptimizationRunsRepository(db, dependencies).totals()
    ).resolves.toEqual({ count: 0, newestAt: null, trialCount: 0 });
    await expect(
      createSignalAlertRepository(db, dependencies).countActive([
        "operator@domain.test",
      ])
    ).resolves.toEqual({ count: 0, fireCount: 0, newestAt: null });
    await expect(
      createOpenbbRepository(db).tableNewestDates([
        "openbb_short_volume_daily",
        "not_an_openbb_table",
      ])
    ).resolves.toEqual([
      { newestDate: null, table: "openbb_short_volume_daily" },
    ]);
  });

  it("counts strategies by status with the newest update time", async () => {
    // The migrations seed the strategy catalog, so the test reads the change of the counts and
    // writes its strategies after the seed time.
    const strategies = createStrategyLibraryRepository(
      databaseResource.db,
      dependencies
    );
    const LATER = Date.parse("2030-01-01T12:00:00.000Z");
    const countOf = (
      counts: readonly Readonly<{ count: number; status: string }>[],
      status: string
    ) => counts.find((entry) => entry.status === status)?.count ?? 0;
    const before = await strategies.countByStatus(at(LATER));
    clock = LATER + HOUR_MS;
    await strategies.create({ kind: "native", name: "Alpha", status: "paper" });
    clock = LATER + 2 * HOUR_MS;
    await strategies.create({ kind: "native", name: "Beta", status: "paper" });
    await strategies.create({
      kind: "native",
      name: "Gamma",
      status: "live_candidate",
    });

    const after = await strategies.countByStatus(at(LATER + 90 * 60_000));
    expect(countOf(after, "paper") - countOf(before, "paper")).toBe(2);
    expect(
      countOf(after, "live_candidate") - countOf(before, "live_candidate")
    ).toBe(1);
    expect(after.find((entry) => entry.status === "paper")).toMatchObject({
      countSince: 1,
      newestAt: at(LATER + 2 * HOUR_MS),
    });
    expect(after.reduce((sum, entry) => sum + entry.countSince, 0)).toBe(2);
  });

  it("counts backtest runs without comparison runs, with failures in the window", async () => {
    const runs = createBacktestRunsRepository(
      databaseResource.db,
      dependencies
    );
    const spec = (comparison?: Readonly<{ groupId: string }>) => ({
      ...(comparison === undefined
        ? {}
        : {
            comparison: {
              feature: "engine-compare",
              groupId: comparison.groupId,
              label: "cell",
            },
          }),
      costBps: 0,
      from: "2020-01-01",
      initialCapital: 10_000,
      rule: { fast: 5, kind: "smaCross" as const, slow: 20 },
      stopLossPct: 0,
      symbol: "SPY",
      takeProfitPct: 0,
      timeframe: "1d" as const,
      to: "2020-12-31",
    });
    const create = async (time: number, comparison?: { groupId: string }) => {
      clock = time;
      return await runs.create({
        engineVersion: "engine-a",
        requestedBy: "operator",
        spec: spec(comparison),
        strategyId: null,
        strategyRevision: null,
        strategySnapshot: null,
      });
    };
    const old = await create(T0 - 48 * HOUR_MS);
    clock = T0 - 47 * HOUR_MS;
    await runs.fail(old.id, "old failure");
    // Failed exactly at the window start: inside the window (`>=`).
    const boundary = await create(T0 - 30 * HOUR_MS);
    clock = T0 - 24 * HOUR_MS;
    await runs.fail(boundary.id, "boundary failure");
    const recent = await create(T0 - 2 * HOUR_MS);
    clock = T0 - HOUR_MS;
    await runs.fail(recent.id, "recent failure");
    await create(T0 - 30 * 60_000);
    const comparison = await create(T0 - 10 * 60_000, { groupId: "group-1" });
    await runs.fail(comparison.id, "comparison failure");

    const counts = await runs.countByStatus(at(T0 - 24 * HOUR_MS));
    expect(
      [...counts].sort((left, right) => left.status.localeCompare(right.status))
    ).toEqual([
      {
        count: 3,
        countSince: 2,
        newestAt: at(T0 - HOUR_MS),
        status: "failed",
      },
      {
        count: 1,
        countSince: 1,
        newestAt: at(T0 - 30 * 60_000),
        status: "queued",
      },
    ]);
  });

  it("counts autopilot campaigns by status with the newest update", async () => {
    const autopilot = createAutopilotRepository(
      databaseResource.db,
      dependencies
    );
    clock = T0 - 3 * HOUR_MS;
    const first = await autopilot.createCampaign({
      config: {},
      createdBy: "operator",
      name: "SPY daily",
      symbol: "SPY",
      timeframe: "1d",
    });
    clock = T0 - 2 * HOUR_MS;
    await autopilot.createCampaign({
      config: {},
      createdBy: "operator",
      name: "QQQ daily",
      symbol: "QQQ",
      timeframe: "1d",
    });
    clock = T0 - HOUR_MS;
    await autopilot.transitionCampaign({ id: first.id, to: "failed" });

    const counts = await autopilot.countCampaignsByStatus(
      at(T0 - 24 * HOUR_MS)
    );
    expect(
      [...counts].sort((left, right) => left.status.localeCompare(right.status))
    ).toEqual([
      {
        count: 1,
        countSince: 1,
        newestAt: at(T0 - HOUR_MS),
        status: "failed",
      },
      {
        count: 1,
        countSince: 1,
        newestAt: at(T0 - 2 * HOUR_MS),
        status: "running",
      },
    ]);
  });

  it("counts only the active price alert rules of operators, without a row limit", async () => {
    const alerts = createPriceAlertRepository(
      databaseResource.db,
      dependencies
    );
    const rule = (userId: string, symbol: string) =>
      alerts.create({
        kind: "above",
        level: "100",
        note: null,
        role: "price",
        symbol,
        userId,
      });
    clock = T0 - 3 * HOUR_MS;
    const checked = await rule("operator", "SPY");
    clock = T0 - 2 * HOUR_MS;
    await rule("operator", "QQQ");
    await rule("member", "IWM");
    await alerts.markChecked([checked.id], at(T0 - 30 * 60_000));

    await expect(
      alerts.countActive([" OPERATOR@domain.test "])
    ).resolves.toEqual({ count: 2, newestAt: at(T0 - 30 * 60_000) });
    await expect(alerts.countActive([])).resolves.toEqual({
      count: 0,
      newestAt: null,
    });
  });

  it("counts deployment requests by status with the newest update", async () => {
    const { db } = databaseResource;
    const strategies = createStrategyLibraryRepository(db, dependencies);
    const requests = createDeploymentRequestsRepository(db, dependencies);
    clock = T0 - 5 * HOUR_MS;
    const strategy = await strategies.create({
      kind: "native",
      name: "Deploy target",
    });
    const draft = (symbol: string) =>
      requests.create({
        limits: {
          dailyLossLimit: 500,
          maxOrderSize: 1,
          maxOrdersPerMinute: 5,
          maxPosition: 2,
        },
        requestedBy: "operator",
        strategyId: strategy.id,
        symbol,
        timeframe: "5m",
      });
    await draft("SPY");
    clock = T0 - 4 * HOUR_MS;
    const submitted = await draft("QQQ");
    if (submitted === null) throw new Error("no deployment request");
    clock = T0 - 3 * HOUR_MS;
    await requests.transition({
      action: "submit",
      actorId: "operator",
      id: submitted.id,
    });

    const counts = await requests.countByStatus(at(T0 - 24 * HOUR_MS));
    expect(
      [...counts].sort((left, right) => left.status.localeCompare(right.status))
    ).toEqual([
      {
        count: 1,
        countSince: 1,
        newestAt: at(T0 - 5 * HOUR_MS),
        status: "draft",
      },
      {
        count: 1,
        countSince: 1,
        newestAt: at(T0 - 3 * HOUR_MS),
        status: "requested",
      },
    ]);
  });

  it("counts only the active signal alert rules of operators, with their recorded fires", async () => {
    const { db } = databaseResource;
    const alerts = createSignalAlertRepository(db, dependencies);
    const rule = (
      userId: string,
      symbol: string,
      status: "active" | "proposed"
    ) =>
      alerts.create({
        condition: { kind: "price-above", level: 100 },
        frequency: "once",
        kind: "alert",
        name: `${symbol} rule`,
        origin: "manual",
        status,
        symbol,
        timeframe: "1d",
        userId,
      });
    clock = T0 - 6 * HOUR_MS;
    const fired = await rule("operator", "SPY", "active");
    const checked = await rule("operator", "QQQ", "active");
    const memberRule = await rule("member", "IWM", "active");
    const proposed = await rule("operator", "DIA", "proposed");
    // The fire counters are set directly: a recorded fire takes the database clock.
    const setFires = (
      id: string,
      fireCount: number,
      column: "last_checked_at" | "last_fired_at",
      time: Date
    ) =>
      db.execute(
        `update signal_alert_rules set fire_count = ${fireCount}, ${column} = '${time.toISOString()}' where id = '${id}'`
      );
    await setFires(fired.id, 3, "last_fired_at", at(T0 - 2 * HOUR_MS));
    await setFires(checked.id, 4, "last_checked_at", at(T0 - HOUR_MS));
    // Neither the rule of a member nor a proposed rule is counted.
    await setFires(memberRule.id, 50, "last_fired_at", at(T0));
    await setFires(proposed.id, 50, "last_fired_at", at(T0));

    await expect(alerts.countActive(["operator@domain.test"])).resolves.toEqual(
      {
        count: 2,
        fireCount: 7,
        newestAt: at(T0 - HOUR_MS),
      }
    );
  });

  it("reads the newest flow samples of every pair in one statement, in symbol then source order", async () => {
    const { db } = databaseResource;
    const sample = (
      symbol: "SPY" | "QQQ",
      source: "ticks" | "options",
      minutes: number
    ) => ({
      at: at(T0 - minutes * 60_000),
      items: 1,
      message: null,
      source,
      status: "ok" as const,
      symbol,
    });
    await db
      .insert(flowSamples)
      .values([
        sample("QQQ", "ticks", 5),
        sample("SPY", "options", 1),
        sample("SPY", "ticks", 3),
        sample("SPY", "ticks", 2),
        sample("SPY", "ticks", 1),
      ]);

    const rows = await createFlowRepository(db).recentSamples(2);
    expect(
      rows.map((row) => [row.symbol, row.source, row.at.toISOString()])
    ).toEqual([
      ["SPY", "ticks", at(T0 - 60_000).toISOString()],
      ["SPY", "ticks", at(T0 - 2 * 60_000).toISOString()],
      ["SPY", "options", at(T0 - 60_000).toISOString()],
      ["QQQ", "ticks", at(T0 - 5 * 60_000).toISOString()],
    ]);
  });
});
