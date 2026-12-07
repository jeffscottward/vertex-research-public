import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  autopilotCampaigns,
  backtestRuns,
  deploymentRequests,
  flowSamples,
  openbbShortVolumeDaily,
  optimizationRuns,
  priceAlertRules,
  signalAlertRules,
  strategies,
} from "../schema/index.ts";
import { createAutopilotRepository } from "./autopilot.ts";
import { createBacktestRunsRepository } from "./backtest-runs.ts";
import type { Database } from "./client.ts";
import { createFlowRepository } from "./flow.ts";
import { createOpenbbRepository } from "./openbb.ts";
import { createPriceAlertRepository } from "./price-alerts/price-alerts.ts";
import {
  countRecordsByStatus,
  decodeRecordTime,
  type RecordStatusCount,
} from "./record-counts.ts";
import {
  createDeploymentRequestsRepository,
  createOptimizationRunsRepository,
  createStrategyLibraryRepository,
} from "./repositories.ts";
import { DatabasePersistenceError } from "./repository-errors.ts";
import { createSignalAlertRepository } from "./signal-alerts.ts";

// The exact count reads of the System Status page. The double records the query shape; the SQL
// itself runs in tests/integration/database/record-status-counts.test.ts.

const dialect = new PgDialect();
const NOW = new Date("2026-11-23T16:00:00.000Z");
const SINCE = new Date("2026-11-22T16:00:00.000Z");
const dependencies = { generateId: () => "id-1", now: () => NOW };

interface Operation {
  fields?: Record<string, unknown>;
  groupBy?: unknown[];
  lateral?: unknown;
  limit?: number;
  orderBy?: unknown[];
  source?: unknown;
  where?: SQL | undefined;
}

// Chainable select double: records each select and resolves the queued outcome.
const createDouble = (outcomes: Array<readonly unknown[] | Error>) => {
  const operations: Operation[] = [];
  const select = (fields?: Record<string, unknown>) => {
    const operation: Operation = fields === undefined ? {} : { fields };
    operations.push(operation);
    const chain: Record<string, unknown> = {
      as: (alias: string) =>
        new Proxy({}, { get: (_target, key) => `${alias}.${String(key)}` }),
      crossJoinLateral: (subquery: unknown) => {
        operation.lateral = subquery;
        return chain;
      },
      from: (source: unknown) => {
        operation.source = source;
        return chain;
      },
      groupBy: (...columns: unknown[]) => {
        operation.groupBy = columns;
        return chain;
      },
      limit: (limit: number) => {
        operation.limit = limit;
        return chain;
      },
      orderBy: (...columns: unknown[]) => {
        operation.orderBy = columns;
        return chain;
      },
      then: (
        resolve: (rows: unknown) => unknown,
        reject: (error: unknown) => unknown
      ) => {
        const outcome = outcomes.shift() ?? [];
        return (
          outcome instanceof Error
            ? Promise.reject(outcome)
            : Promise.resolve(outcome)
        ).then(resolve, reject);
      },
      where: (condition: SQL | undefined) => {
        operation.where = condition;
        return chain;
      },
    };
    return chain;
  };
  const database = { select } as unknown as Database;
  return { database, operations };
};

const render = (value: unknown) => dialect.sqlToQuery(value as SQL);
const fieldSql = (operation: Operation | undefined, key: string) =>
  render(operation?.fields?.[key]);
const driverError = () =>
  Object.assign(new Error("canceling statement due to statement timeout"), {
    code: "57014",
  });

const counts: RecordStatusCount[] = [
  { count: 3, countSince: 1, newestAt: NOW, status: "failed" },
];

describe("countRecordsByStatus", () => {
  it("groups by status and counts the records since the window start in one statement", async () => {
    const double = createDouble([
      [{ count: "3", countSince: "1", newestAt: NOW, status: "failed" }],
    ]);
    await expect(
      countRecordsByStatus(double.database, {
        since: SINCE,
        status: backtestRuns.status,
        table: backtestRuns,
        time: backtestRuns.createdAt,
        timeColumn: backtestRuns.createdAt,
      })
    ).resolves.toEqual(counts);
    const [operation] = double.operations;
    expect(double.operations).toHaveLength(1);
    expect(operation?.source).toBe(backtestRuns);
    expect(operation?.groupBy).toEqual([backtestRuns.status]);
    expect(operation?.where).toBeUndefined();
    const since = fieldSql(operation, "countSince");
    expect(since.sql).toBe(
      '(count(*) filter (where "backtest_runs"."created_at" >= $1::timestamptz))::int'
    );
    expect(since.params).toEqual([SINCE.toISOString()]);
    expect(fieldSql(operation, "newestAt").sql).toBe(
      'max("backtest_runs"."created_at")'
    );
  });

  it("reads a status without a newest time as null", async () => {
    const double = createDouble([[{ count: 0, countSince: 0, status: "x" }]]);
    await expect(
      countRecordsByStatus(double.database, {
        since: SINCE,
        status: strategies.status,
        table: strategies,
        time: strategies.updatedAt,
        timeColumn: strategies.updatedAt,
      })
    ).resolves.toEqual([
      { count: 0, countSince: 0, newestAt: null, status: "x" },
    ]);
  });
});

describe("decodeRecordTime", () => {
  it("decodes a driver time like the column and refuses a value that is not a time", () => {
    const decode = decodeRecordTime(backtestRuns.createdAt);
    expect(decode("2026-11-23 16:00:00+00")).toEqual(NOW);
    expect(decode(NOW)).toEqual(NOW);
    expect(() => decode("not a time")).toThrow(DatabasePersistenceError);
    expect(() => decode("not a time")).toThrow(
      "record counts read (stored created_at is not a time)"
    );
  });
});

describe("count reads of the record repositories", () => {
  it("counts strategies and deployment requests by status on their update time", async () => {
    const double = createDouble([counts, counts]);
    await expect(
      createStrategyLibraryRepository(
        double.database,
        dependencies
      ).countByStatus(SINCE)
    ).resolves.toEqual(counts);
    await expect(
      createDeploymentRequestsRepository(
        double.database,
        dependencies
      ).countByStatus(SINCE)
    ).resolves.toEqual(counts);
    expect(double.operations[0]?.source).toBe(strategies);
    expect(double.operations[0]?.groupBy).toEqual([strategies.status]);
    expect(fieldSql(double.operations[0], "newestAt").sql).toBe(
      'max("strategies"."updated_at")'
    );
    expect(double.operations[1]?.source).toBe(deploymentRequests);
    expect(fieldSql(double.operations[1], "newestAt").sql).toBe(
      'max("deployment_requests"."updated_at")'
    );
  });

  it("maps a driver error of a count read to a storage error", async () => {
    const double = createDouble([driverError(), driverError(), driverError()]);
    await expect(
      createStrategyLibraryRepository(
        double.database,
        dependencies
      ).countByStatus(SINCE)
    ).rejects.toThrow(new DatabasePersistenceError("strategy counts read"));
    await expect(
      createDeploymentRequestsRepository(
        double.database,
        dependencies
      ).countByStatus(SINCE)
    ).rejects.toThrow(
      new DatabasePersistenceError("deployment request counts read")
    );
    await expect(
      createOptimizationRunsRepository(double.database, dependencies).totals()
    ).rejects.toThrow(
      new DatabasePersistenceError("optimization run totals read")
    );
  });

  it("counts backtest runs without comparison runs on finish, else start, else creation", async () => {
    const double = createDouble([counts]);
    await expect(
      createBacktestRunsRepository(double.database, dependencies).countByStatus(
        SINCE
      )
    ).resolves.toEqual(counts);
    const [operation] = double.operations;
    expect(operation?.source).toBe(backtestRuns);
    expect(render(operation?.where).sql).toBe(
      `"backtest_runs"."spec"->'comparison' is null`
    );
    // A count has no row limit and no order.
    expect(operation?.limit).toBeUndefined();
    expect(operation?.orderBy).toBeUndefined();
    expect(fieldSql(operation, "newestAt").sql).toBe(
      'max(coalesce("backtest_runs"."finished_at", "backtest_runs"."started_at", "backtest_runs"."created_at"))'
    );
  });

  it("counts autopilot campaigns by status on their update time", async () => {
    const double = createDouble([counts]);
    await expect(
      createAutopilotRepository(
        double.database,
        dependencies
      ).countCampaignsByStatus(SINCE)
    ).resolves.toEqual(counts);
    expect(double.operations[0]?.source).toBe(autopilotCampaigns);
    expect(double.operations[0]?.groupBy).toEqual([autopilotCampaigns.status]);
  });

  it("totals the optimization runs and their stored trials, zero for an empty answer", async () => {
    const double = createDouble([
      [{ count: "4", newestAt: NOW, trialCount: "90" }],
      [],
    ]);
    const runs = createOptimizationRunsRepository(
      double.database,
      dependencies
    );
    await expect(runs.totals()).resolves.toEqual({
      count: 4,
      newestAt: NOW,
      trialCount: 90,
    });
    await expect(runs.totals()).resolves.toEqual({
      count: 0,
      newestAt: null,
      trialCount: 0,
    });
    expect(double.operations[0]?.source).toBe(optimizationRuns);
    expect(fieldSql(double.operations[0], "trialCount").sql).toBe(
      'coalesce(sum(jsonb_array_length("optimization_runs"."trials")), 0)::int'
    );
  });
});

describe("active alert counts", () => {
  it("counts the active price alert rules of operators without a row limit", async () => {
    const double = createDouble([[{ count: "2", newestAt: NOW }], []]);
    const alerts = createPriceAlertRepository(double.database, dependencies);
    await expect(
      alerts.countActive([" Owner@Domain.test ", ""])
    ).resolves.toEqual({ count: 2, newestAt: NOW });
    await expect(alerts.countActive(["owner@domain.test"])).resolves.toEqual({
      count: 0,
      newestAt: null,
    });
    // No operator: no query.
    await expect(alerts.countActive(undefined)).resolves.toEqual({
      count: 0,
      newestAt: null,
    });
    expect(double.operations).toHaveLength(2);
    const [operation] = double.operations;
    expect(operation?.source).toBe(priceAlertRules);
    expect(operation?.limit).toBeUndefined();
    const where = render(operation?.where);
    expect(where.sql).toContain('"price_alert_rules"."status" = $1');
    expect(where.params).toEqual(["active", "owner@domain.test"]);
    expect(fieldSql(operation, "newestAt").sql).toBe(
      'max(coalesce("price_alert_rules"."last_checked_at", "price_alert_rules"."created_at"))'
    );
  });

  it("counts the active signal alert rules of operators and their recorded fires", async () => {
    const double = createDouble([
      [{ count: "3", fireCount: "7", newestAt: NOW }],
      [],
    ]);
    const alerts = createSignalAlertRepository(double.database, dependencies);
    await expect(alerts.countActive(["owner@domain.test"])).resolves.toEqual({
      count: 3,
      fireCount: 7,
      newestAt: NOW,
    });
    await expect(alerts.countActive(["owner@domain.test"])).resolves.toEqual({
      count: 0,
      fireCount: 0,
      newestAt: null,
    });
    await expect(alerts.countActive([])).resolves.toEqual({
      count: 0,
      fireCount: 0,
      newestAt: null,
    });
    expect(double.operations).toHaveLength(2);
    const [operation] = double.operations;
    expect(operation?.source).toBe(signalAlertRules);
    expect(fieldSql(operation, "fireCount").sql).toBe(
      'coalesce(sum("signal_alert_rules"."fire_count"), 0)::int'
    );
    expect(fieldSql(operation, "newestAt").sql).toBe(
      'max(coalesce("signal_alert_rules"."last_fired_at", "signal_alert_rules"."last_checked_at", "signal_alert_rules"."created_at"))'
    );
  });
});

describe("narrow reads of the connectivity and OpenBB probes", () => {
  it("reads the newest date of the named OpenBB tables only, without a row count", async () => {
    const double = createDouble([[{ newestDate: "2026-11-20" }], []]);
    const openbb = createOpenbbRepository(double.database, () => NOW);
    await expect(
      openbb.tableNewestDates(["openbb_short_volume_daily", "not_a_table"])
    ).resolves.toEqual([
      { newestDate: "2026-11-20", table: "openbb_short_volume_daily" },
    ]);
    await expect(
      openbb.tableNewestDates(["openbb_short_volume_daily"])
    ).resolves.toEqual([
      { newestDate: null, table: "openbb_short_volume_daily" },
    ]);
    expect(double.operations).toHaveLength(2);
    expect(double.operations[0]?.source).toBe(openbbShortVolumeDaily);
    expect(Object.keys(double.operations[0]?.fields ?? {})).toEqual([
      "newestDate",
    ]);
  });

  it("reads the recent flow samples of every pair in one lateral statement", async () => {
    const rows = [{ at: NOW, source: "ticks", symbol: "SPY" }];
    const double = createDouble([rows, [], []]);
    const flow = createFlowRepository(double.database);
    await expect(flow.recentSamples(5)).resolves.toEqual(rows);
    await flow.recentSamples(0);
    await flow.recentSamples(999);

    // One inner select (the lateral subquery) and one outer select for each call.
    expect(double.operations).toHaveLength(6);
    const [inner, outer] = double.operations;
    expect(inner?.source).toBe(flowSamples);
    expect(inner?.limit).toBe(5);
    expect(render(inner?.where).sql).toBe(
      '("flow_samples"."symbol" = "pair"."symbol" and "flow_samples"."source" = "pair"."source")'
    );
    expect(outer?.lateral).toBeDefined();
    const pairs = render(outer?.source);
    expect(pairs.sql).toMatch(
      /^\(values \(\$1::int, \$2::text, \$3::text\), /u
    );
    expect(pairs.sql).toContain('as "pair"("ord", "symbol", "source")');
    // 4 symbols x 6 sources, in symbol then source order.
    expect(pairs.params).toHaveLength(72);
    expect(pairs.params.slice(0, 6)).toEqual([
      0,
      "SPY",
      "ticks",
      1,
      "SPY",
      "depth",
    ]);
    expect(render(outer?.orderBy?.[0]).sql).toBe('"pair"."ord"');
    expect(double.operations[2]?.limit).toBe(1);
    expect(double.operations[4]?.limit).toBe(20);
  });
});
