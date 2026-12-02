import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  createNodeDatabase,
  createRepositories,
  DatabaseConflictError,
  type DatabaseResource,
  isSealedHoldoutRetestError,
  SealedHoldoutAlreadyConsumedError,
  SealedHoldoutAlreadyExistsError,
  SealedHoldoutContaminatedError,
  SealedHoldoutNotConsumedError,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Real PostgreSQL integration test for migration 0108_sealed_holdout_ledger.
// Proves every DB-level invariant even when executed as the table owner:
//   1. Anti-retroactive-sealing (sealed_holdout_contaminated)
//   2. One sealed holdout per (scope, scope_key) (unique index)
//   3. Research-phase firewall on backtest_results and backtest_runs
//   4. One-shot consume capturing trialCountAtConsume from backtest_results
//   5. Atomic recordResult via self-destructing SET LOCAL vertex.sealed_holdout_id
//   6. Post-completion re-testing permanently blocked on backtest_results and backtest_runs
//   7. Tamper resistance: UPDATE of seal/consumption metadata, invalid transitions, DELETE, TRUNCATE
//   8. Guarded rollback SQL refuses when rows exist

const SHA256_V1 = "a".repeat(64);
const SHA256_V2 = "b".repeat(64);

let testDatabase: PostgresTestDatabase;
let databaseResource: DatabaseResource;

describe("migration 0108 sealed_holdout_ledger one-shot guard on real Postgres", {
  concurrent: false,
}, () => {
  beforeAll(async () => {
    testDatabase = await createPostgresTestDatabase();
    databaseResource = createNodeDatabase({
      connectionString: testDatabase.databaseUrl,
      maxConnections: 2,
    });
    await migrate(databaseResource.db);
  }, 60_000);

  afterAll(async () => {
    try {
      if (databaseResource !== undefined) await databaseResource.close();
    } finally {
      if (testDatabase !== undefined) {
        await dropPostgresTestDatabase(testDatabase);
      }
    }
  }, 60_000);

  it("enforces anti-retroactive-sealing, research firewall, one-shot consume/recordResult, and tamper resistance", async () => {
    const repositories = createRepositories(databaseResource.db);
    const agentOps = repositories.agentOps!;
    const strategies = repositories.strategyLibrary!;
    const backtestResults = repositories.backtestResults!;
    const backtestRuns = repositories.backtestRuns!;
    const sealedHoldout = repositories.sealedHoldout!;

    // Confirm test role owns sealed_holdout_ledger (same as app role in prod).
    const owner = await testDatabase.query<{ owned: boolean }>(
      "SELECT tableowner = current_user AS owned FROM pg_tables WHERE tablename = 'sealed_holdout_ledger'"
    );
    expect(owner[0]?.owned).toBe(true);

    // Seed tasks and strategies.
    const task1 = await agentOps.createTask({
      kind: "backtest",
      agent: "research-agent",
      title: "Holdout guard test task 1",
    });
    const task2 = await agentOps.createTask({
      kind: "backtest",
      agent: "research-agent",
      title: "Holdout guard test task 2",
    });
    const stratClean = await strategies.create({
      slug: "holdout-clean-strat",
      name: "Holdout Clean Strategy",
      kind: "native",
    });
    const stratPeeked = await strategies.create({
      slug: "holdout-peeked-strat",
      name: "Holdout Peeked Strategy",
      kind: "native",
    });
    const stratRunPeeked = await strategies.create({
      slug: "holdout-run-peeked-strat",
      name: "Holdout Run Peeked Strategy",
      kind: "native",
    });

    // 1. Anti-retroactive-sealing: prior backtest_results overlapping [2024-01-01, 2025-12-31] blocks seal().
    await backtestResults.record({
      taskId: task1.id,
      strategyId: stratPeeked.id,
      strategy: stratPeeked.name,
      instruments: "SPY",
      periodStart: "2023-01-01",
      periodEnd: "2024-06-30",
      dataSource: "ibkr-daily",
    });
    await expect(
      sealedHoldout.seal({
        scope: "strategy",
        scopeKey: stratPeeked.id,
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
        sealedBy: "owner",
      })
    ).rejects.toThrow(SealedHoldoutContaminatedError);

    // Anti-retroactive-sealing also catches prior backtest_runs overlapping the holdout window.
    await backtestRuns.create({
      engineVersion: "instant-2",
      requestedBy: "owner",
      spec: {
        costBps: 5,
        from: "2024-02-01",
        initialCapital: 10_000,
        rule: { fast: 10, kind: "smaCross", slow: 30 },
        stopLossPct: 0,
        symbol: "SPY",
        takeProfitPct: 0,
        timeframe: "1d",
        to: "2024-12-31",
      },
      strategyId: stratRunPeeked.id,
      strategyRevision: null,
      strategySnapshot: null,
    });
    await expect(
      sealedHoldout.seal({
        scope: "strategy",
        scopeKey: stratRunPeeked.id,
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2024-01-01",
        holdoutEnd: "2025-12-31",
        sealedBy: "owner",
      })
    ).rejects.toThrow(SealedHoldoutContaminatedError);

    // 2. Clean strategy: record two in-sample trials BEFORE sealing (disjoint from holdout).
    await backtestResults.record({
      taskId: task1.id,
      strategyId: stratClean.id,
      strategy: stratClean.name,
      instruments: "SPY",
      periodStart: "2018-01-01",
      periodEnd: "2022-12-31",
      dataSource: "ibkr-daily",
    });
    await backtestResults.record({
      taskId: task1.id,
      strategyId: stratClean.id,
      strategy: stratClean.name,
      instruments: "SPY",
      periodStart: "2019-01-01",
      periodEnd: "2023-12-31",
      dataSource: "ibkr-daily",
    });

    const sealed = await sealedHoldout.seal({
      scope: "strategy",
      scopeKey: stratClean.id,
      instruments: "SPY",
      dataSource: "ibkr-daily",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealedBy: "owner",
      sealNotes: "Pre-registered 2-year unseen holdout",
    });
    expect(sealed.status).toBe("sealed");

    // Duplicate seal for same strategy rejected.
    await expect(
      sealedHoldout.seal({
        scope: "strategy",
        scopeKey: stratClean.id,
        instruments: "SPY",
        dataSource: "ibkr-daily",
        holdoutStart: "2026-01-01",
        holdoutEnd: "2026-12-31",
        sealedBy: "owner",
      })
    ).rejects.toThrow(SealedHoldoutAlreadyExistsError);

    // 3. Research-phase firewall: disjoint in-sample backtest succeeds; overlapping holdout fails at DB trigger.
    const inSample3 = await backtestResults.record({
      taskId: task1.id,
      strategyId: stratClean.id,
      strategy: stratClean.name,
      instruments: "SPY",
      periodStart: "2020-01-01",
      periodEnd: "2023-12-31",
      dataSource: "ibkr-daily",
    });
    expect(inSample3.id).toBeTruthy();

    await expect(
      backtestResults.record({
        taskId: task1.id,
        strategyId: stratClean.id,
        strategy: stratClean.name,
        instruments: "SPY",
        periodStart: "2023-06-01",
        periodEnd: "2024-01-01",
        dataSource: "ibkr-daily",
      })
    ).rejects.toThrow(DatabaseConflictError);

    // backtest_runs overlapping sealed window is also blocked by trigger.
    let runError: unknown;
    try {
      await backtestRuns.create({
        engineVersion: "instant-2",
        requestedBy: "owner",
        spec: {
          costBps: 5,
          from: "2023-06-01",
          initialCapital: 10_000,
          rule: { fast: 10, kind: "smaCross", slow: 30 },
          stopLossPct: 0,
          symbol: "SPY",
          takeProfitPct: 0,
          timeframe: "1d",
          to: "2024-03-01",
        },
        strategyId: stratClean.id,
        strategyRevision: null,
        strategySnapshot: null,
      });
    } catch (error) {
      runError = error;
    }
    expect(isSealedHoldoutRetestError(runError)).toBe(true);

    // Disjoint backtest_runs succeeds and can be updated (status transition) without trigger interference.
    const disjointRun = await backtestRuns.create({
      engineVersion: "instant-2",
      requestedBy: "owner",
      spec: {
        costBps: 5,
        from: "2020-01-01",
        initialCapital: 10_000,
        rule: { fast: 10, kind: "smaCross", slow: 30 },
        stopLossPct: 0,
        symbol: "SPY",
        takeProfitPct: 0,
        timeframe: "1d",
        to: "2023-12-31",
      },
      strategyId: stratClean.id,
      strategyRevision: null,
      strategySnapshot: null,
    });
    expect(disjointRun.status).toBe("queued");

    // Mutating an existing in-sample backtest_results row to slide into holdout window is blocked.
    await expect(
      testDatabase.query(
        `UPDATE backtest_results SET period_end = '2024-06-01' WHERE id = $1`,
        [inSample3.id]
      )
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "sealed_holdout_retest_blocked",
    });

    // 4. Cannot recordResult before consuming.
    await expect(
      sealedHoldout.recordResult({
        id: sealed.id,
        verdict: "passed",
        backtest: {
          taskId: task1.id,
          strategyId: stratClean.id,
          strategy: stratClean.name,
          instruments: "SPY",
          periodStart: "2024-01-01",
          periodEnd: "2025-12-31",
          dataSource: "ibkr-daily",
        },
      })
    ).rejects.toThrow(SealedHoldoutNotConsumedError);

    // 5. One-shot consume captures trialCountAtConsume = 3 (the 3 in-sample trials).
    const consumed = await sealedHoldout.consume({
      id: sealed.id,
      specHash: SHA256_V1,
      consumedBy: "owner",
      consumedByTaskId: task1.id,
      consumeNotes: "Frozen spec after DSR pass",
    });
    expect(consumed?.status).toBe("consumed");
    expect(consumed?.trialCountAtConsume).toBe(3);

    // Re-consuming fails.
    await expect(
      sealedHoldout.consume({
        id: sealed.id,
        specHash: SHA256_V2,
        consumedBy: "owner",
      })
    ).rejects.toThrow(SealedHoldoutAlreadyConsumedError);

    // Even while consumed, raw backtestResults.record (without transaction-local token) is blocked!
    await expect(
      backtestResults.record({
        taskId: task1.id,
        strategyId: stratClean.id,
        strategy: stratClean.name,
        instruments: "SPY",
        periodStart: "2024-01-01",
        periodEnd: "2025-12-31",
        dataSource: "ibkr-daily",
      })
    ).rejects.toThrow(DatabaseConflictError);

    // 6. Atomic recordResult succeeds ONCE and transitions to completed.
    const recorded = await sealedHoldout.recordResult({
      id: sealed.id,
      verdict: "passed",
      verdictSummary: "Holdout Sharpe 1.28 over 2024-2025",
      backtest: {
        taskId: task1.id,
        strategyId: stratClean.id,
        strategy: stratClean.name,
        instruments: "SPY",
        periodStart: "2024-01-01",
        periodEnd: "2025-12-31",
        dataSource: "ibkr-daily",
      },
    });
    expect(recorded?.holdout.status).toBe("completed");
    expect(recorded?.holdout.resultBacktestId).toBe(recorded?.backtestId);
    expect(recorded?.holdout.verdict).toBe("passed");

    // Post-completion re-testing is permanently blocked across both backtest_results and backtest_runs!
    await expect(
      backtestResults.record({
        taskId: task1.id,
        strategyId: stratClean.id,
        strategy: stratClean.name,
        instruments: "SPY",
        periodStart: "2024-06-01",
        periodEnd: "2025-06-01",
        dataSource: "ibkr-daily",
      })
    ).rejects.toThrow(DatabaseConflictError);

    // 7. Tamper resistance even as table owner: UPDATE, DELETE, TRUNCATE all rejected!
    for (const statement of [
      `UPDATE sealed_holdout_ledger SET status = 'sealed' WHERE id = '${sealed.id}'`,
      `UPDATE sealed_holdout_ledger SET verdict = 'failed' WHERE id = '${sealed.id}'`,
      `UPDATE sealed_holdout_ledger SET holdout_start = '2025-01-01' WHERE id = '${sealed.id}'`,
      `DELETE FROM sealed_holdout_ledger WHERE id = '${sealed.id}'`,
      "TRUNCATE sealed_holdout_ledger",
    ]) {
      await expect(testDatabase.query(statement)).rejects.toMatchObject({
        code: "23514",
        constraint: "sealed_holdout_immutable",
      });
    }

    // Bound holdout backtest_results row cannot be detached or mutated in place (High #1).
    for (const tamper of [
      `UPDATE backtest_results SET period_start = '2020-01-01', period_end = '2020-01-02' WHERE id = '${recorded!.backtestId}'`,
      `UPDATE backtest_results SET strategy_id = NULL WHERE id = '${recorded!.backtestId}'`,
      `UPDATE backtest_results SET task_id = '${task2.id}' WHERE id = '${recorded!.backtestId}'`,
      `UPDATE backtest_results SET notes = 'falsified', metrics = '{"sharpe": 99}'::jsonb WHERE id = '${recorded!.backtestId}'`,
    ]) {
      await expect(testDatabase.query(tamper)).rejects.toMatchObject({
        code: "23514",
        constraint: "sealed_holdout_immutable",
      });
    }

    // Malformed / missing / inverted spec dates on backtest_runs fail CLOSED for a sealed strategy (Medium #4).
    for (const badSpec of [
      '{"symbol":"SPY","timeframe":"1d","costBps":5,"initialCapital":10000,"stopLossPct":0,"takeProfitPct":0,"rule":{"kind":"smaCross","fast":10,"slow":30}}',
      '{"from":"2023-12-31","to":"2020-01-01","symbol":"SPY","timeframe":"1d","costBps":5,"initialCapital":10000,"stopLossPct":0,"takeProfitPct":0,"rule":{"kind":"smaCross","fast":10,"slow":30}}',
      '{"from":" 2020-01-01","to":"2023-01-01","symbol":"SPY","timeframe":"1d","costBps":5,"initialCapital":10000,"stopLossPct":0,"takeProfitPct":0,"rule":{"kind":"smaCross","fast":10,"slow":30}}',
    ]) {
      await expect(
        testDatabase.query(
          `INSERT INTO backtest_runs (id, status, strategy_id, spec, engine_version, requested_by)
           VALUES ($1, 'queued', $2, $3::jsonb, 'instant-2', 'owner')`,
          [
            `bad-run-${Math.random().toString(36).slice(2)}`,
            stratClean.id,
            badSpec,
          ]
        )
      ).rejects.toMatchObject({
        code: "23505",
        constraint: "sealed_holdout_retest_blocked",
      });
    }

    // pg_temp.to_char function shadowing attack fails because all trigger functions pin search_path (High #3).
    await expect(
      testDatabase.query(`
        DO $$
        BEGIN
          PERFORM set_config('search_path', 'pg_temp, pg_catalog, public', true);
          CREATE FUNCTION pg_temp.to_char(date, text) RETURNS text LANGUAGE sql AS 'SELECT ''0000-00-00''';
          INSERT INTO backtest_runs (id, status, strategy_id, spec, engine_version, requested_by)
          VALUES (
            'shadow-attack-run',
            'queued',
            '${stratClean.id}',
            '{"from":"2024-01-01","to":"2025-12-31","symbol":"SPY","timeframe":"1d","costBps":5,"initialCapital":10000,"stopLossPct":0,"takeProfitPct":0,"rule":{"kind":"smaCross","fast":10,"slow":30}}'::jsonb,
            'instant-2',
            'owner'
          );
        END
        $$;
      `)
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "sealed_holdout_retest_blocked",
    });

    // Direct SQL binding of an unrelated/in-sample backtest_results row on consumed -> completed is rejected,
    // and a second overlapping insert while still consumed (even with re-armed GUC) is blocked (High #2).
    const stratBypass = await strategies.create({
      slug: "holdout-bypass-check-strat",
      name: "Holdout Bypass Check Strategy",
      kind: "native",
    });
    const bypassHoldout = await sealedHoldout.seal({
      scope: "strategy",
      scopeKey: stratBypass.id,
      instruments: "SPY",
      dataSource: "ibkr-daily",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealedBy: "owner",
    });
    await sealedHoldout.consume({
      id: bypassHoldout.id,
      specHash: SHA256_V1,
      consumedBy: "owner",
    });
    // Cannot bind an in-sample / other-strategy backtest_results row to bypassHoldout.
    await expect(
      testDatabase.query(
        `UPDATE sealed_holdout_ledger
         SET status = 'completed', result_backtest_id = $1, verdict = 'passed', completed_at = now()
         WHERE id = $2`,
        [inSample3.id, bypassHoldout.id]
      )
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "sealed_holdout_result_mismatch",
    });
    // Even if a raw SQL caller inserts one overlapping row while consumed without completing,
    // a second overlapping insert (even with re-armed set_config) is blocked by NOT EXISTS!
    await testDatabase.query(`
      DO $$
      BEGIN
        PERFORM set_config('vertex.sealed_holdout_id', '${bypassHoldout.id}', true);
        INSERT INTO backtest_results (id, task_id, strategy_id, strategy, instruments, period_start, period_end, data_source)
        VALUES ('bt-bypass-1', '${task1.id}', '${stratBypass.id}', 'Bypass', 'SPY', '2024-01-01', '2025-12-31', 'ibkr-daily');
      END
      $$;
    `);
    await expect(
      testDatabase.query(`
        DO $$
        BEGIN
          PERFORM set_config('vertex.sealed_holdout_id', '${bypassHoldout.id}', true);
          INSERT INTO backtest_results (id, task_id, strategy_id, strategy, instruments, period_start, period_end, data_source)
          VALUES ('bt-bypass-2', '${task1.id}', '${stratBypass.id}', 'Bypass', 'SPY', '2024-06-01', '2025-06-01', 'ibkr-daily');
        END
        $$;
      `)
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "sealed_holdout_retest_blocked",
    });

    // Deleting or shifting/detaching the unbound overlapping row 'bt-bypass-1' while
    // bypassHoldout is still consumed is also blocked (prevents resetting NOT EXISTS).
    for (const resetAttempt of [
      "DELETE FROM backtest_results WHERE id = 'bt-bypass-1'",
      "UPDATE backtest_results SET period_start = '2020-01-01', period_end = '2020-01-02' WHERE id = 'bt-bypass-1'",
      "UPDATE backtest_results SET strategy_id = NULL WHERE id = 'bt-bypass-1'",
      `UPDATE backtest_results SET task_id = '${task2.id}' WHERE id = 'bt-bypass-1'`,
    ]) {
      await expect(testDatabase.query(resetAttempt)).rejects.toMatchObject({
        code: "23514",
        constraint: "sealed_holdout_immutable",
      });
    }

    // Deleting an unrelated disjoint in-sample backtest_results row still succeeds (RETURN OLD).
    const disposableInSample = await backtestResults.record({
      taskId: task1.id,
      strategyId: stratBypass.id,
      strategy: stratBypass.name,
      instruments: "SPY",
      periodStart: "2019-01-01",
      periodEnd: "2020-12-31",
      dataSource: "ibkr-daily",
    });
    await testDatabase.query("DELETE FROM backtest_results WHERE id = $1", [
      disposableInSample.id,
    ]);
    const afterDelete = await testDatabase.query<{ id: string }>(
      "SELECT id FROM backtest_results WHERE id = $1",
      [disposableInSample.id]
    );
    expect(afterDelete).toEqual([]);

    // Deleting the bound holdout backtest result is blocked by the BEFORE DELETE trigger
    // (and backed by ON DELETE RESTRICT FK).
    await expect(
      testDatabase.query("DELETE FROM backtest_results WHERE id = $1", [
        recorded!.backtestId,
      ])
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "sealed_holdout_immutable",
    });

    // 8. Task-scope abandon path permanently closes holdout without resultBacktestId.
    const taskHoldout = await sealedHoldout.seal({
      scope: "task",
      scopeKey: task2.id,
      instruments: "QQQ",
      dataSource: "polygon",
      holdoutStart: "2024-01-01",
      holdoutEnd: "2025-12-31",
      sealedBy: "owner",
    });
    await sealedHoldout.consume({
      id: taskHoldout.id,
      specHash: SHA256_V2,
      consumedBy: "owner",
    });
    const abandoned = await sealedHoldout.abandon({
      id: taskHoldout.id,
      verdictSummary: "External data feed outage mid-run; holdout burned",
    });
    expect(abandoned?.status).toBe("completed");
    expect(abandoned?.verdict).toBe("abandoned");
    expect(abandoned?.resultBacktestId).toBeNull();

    // Abandoned task holdout still permanently blocks holdout re-testing!
    await expect(
      backtestResults.record({
        taskId: task2.id,
        strategyId: null,
        strategy: "Abandoned Task Strat",
        instruments: "QQQ",
        periodStart: "2024-06-01",
        periodEnd: "2024-12-31",
        dataSource: "polygon",
      })
    ).rejects.toThrow(DatabaseConflictError);

    // 9. Guarded rollback refuses while rows exist in sealed_holdout_ledger.
    const rollbackSql = readFileSync(
      resolve("packages/db/rollback/0108_sealed_holdout_ledger.down.sql"),
      "utf8"
    );
    await expect(testDatabase.query(rollbackSql)).rejects.toThrow(
      /sealed_holdout_ledger is not empty; refusing rollback/
    );
  }, 30_000);

  it("executes guarded rollback cleanly on an empty sealed_holdout_ledger table", async () => {
    const emptyDb = await createPostgresTestDatabase();
    const emptyResource = createNodeDatabase({
      connectionString: emptyDb.databaseUrl,
      maxConnections: 2,
    });
    try {
      await migrate(emptyResource.db);
      const rollbackSql = readFileSync(
        resolve("packages/db/rollback/0108_sealed_holdout_ledger.down.sql"),
        "utf8"
      );
      await emptyDb.query(rollbackSql);
      const remaining = await emptyDb.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE tablename = 'sealed_holdout_ledger'"
      );
      expect(remaining).toEqual([]);
    } finally {
      await emptyResource.close();
      await dropPostgresTestDatabase(emptyDb);
    }
  }, 60_000);
});
