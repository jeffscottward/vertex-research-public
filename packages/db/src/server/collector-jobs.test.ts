import { readFileSync } from "node:fs";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  COLLECTOR_JOB_PAYLOAD_MAX_BYTES,
  COLLECTOR_JOB_RESULT_MAX_BYTES,
  type CollectorJobRow,
  collectorJobs,
} from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  COLLECTOR_JOB_DEFAULT_ERROR,
  COLLECTOR_JOB_LEASE_TTL_MAX_MS,
  COLLECTOR_JOB_LEASE_TTL_MIN_MS,
  createCollectorJobsRepository,
  sanitizeCollectorJobError,
} from "./collector-jobs.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

const NOW = new Date("2026-12-21T05:00:00.000Z");

type Outcome = { resolve: unknown } | { reject: unknown };

const makeRow = (
  overrides: Partial<CollectorJobRow> = {}
): CollectorJobRow => ({
  collector: "sector_rotation",
  createdAt: NOW,
  error: null,
  finishedAt: null,
  id: "job-1",
  leaseExpiresAt: null,
  leaseOwner: null,
  payload: {},
  prunedAt: null,
  requestedBy: "operator@vertex.test",
  result: null,
  startedAt: null,
  status: "queued",
  trigger: "operator",
  updatedAt: NOW,
  ...overrides,
});

const createFakeDb = (outcomes: Outcome[] = []) => {
  const queue = [...outcomes];
  const calls: string[] = [];
  const sets: unknown[] = [];
  const inserted: unknown[] = [];

  const next = (): Promise<unknown> => {
    const item = queue.shift();
    if (item === undefined) return Promise.resolve([]);
    if ("reject" in item) return Promise.reject(item.reject);
    return Promise.resolve(item.resolve);
  };

  const chain = (op: string) => {
    calls.push(op);
    const self: Record<string, unknown> = {
      for: () => self,
      from: () => self,
      limit: () => self,
      orderBy: () => self,
      returning: () => self,
      set: (values: unknown) => {
        sets.push(values);
        return self;
      },
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown
      ) => next().then(onFulfilled, onRejected),
      values: (values: unknown) => {
        inserted.push(values);
        return self;
      },
      where: () => self,
    };
    return self;
  };

  const db = {
    execute: () => {
      calls.push("execute");
      return next();
    },
    insert: () => chain("insert"),
    select: () => chain("select"),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      calls.push("transaction");
      return fn(db);
    },
    update: () => chain("update"),
  };

  return { calls, db: db as unknown as DatabaseExecutor, inserted, sets };
};

describe("collector_jobs schema and migration", () => {
  it("defines partial unique running, partial queued, recent, and pruned indexes plus guarded GRANT", () => {
    const config = getTableConfig(collectorJobs);
    expect(config.name).toBe("collector_jobs");
    expect(config.indexes.map((index) => index.config.name)).toEqual([
      "collector_jobs_one_running_idx",
      "collector_jobs_queued_idx",
      "collector_jobs_recent_idx",
      "collector_jobs_pruned_idx",
    ]);
    expect(config.checks.map((c) => c.name)).toEqual([
      "collector_jobs_enums_check",
      "collector_jobs_fields_check",
      "collector_jobs_state_check",
    ]);

    const sqlText = readFileSync(
      new URL("../../migrations/0123_collector_jobs.sql", import.meta.url),
      "utf8"
    );
    expect(sqlText).toContain("rolname = 'vertex_research'");
    expect(sqlText).toContain('ON TABLE "collector_jobs" TO "vertex_research"');
  });
});

describe("sanitizeCollectorJobError", () => {
  it("scrubs secrets, trims, falls back on empty input, and caps length", () => {
    expect(sanitizeCollectorJobError("   ")).toBe(COLLECTOR_JOB_DEFAULT_ERROR);
    expect(sanitizeCollectorJobError("Bearer abcdef1234567890 failed")).toBe(
      "[REDACTED] failed"
    );
    expect(sanitizeCollectorJobError("x".repeat(700)).length).toBe(500);
  });
});

describe("createCollectorJobsRepository", () => {
  it("enqueues a new job and canonicalizes nested payload keys", async () => {
    const row = makeRow({
      id: "job-new",
      payload: { a: [1, { x: 2 }], b: true },
      requestedBy: "op@vertex.test",
    });
    const fake = createFakeDb([
      { resolve: [] }, // set local lock_timeout
      { resolve: [] }, // pg_advisory_xact_lock
      { resolve: [] }, // reapExpiredRunning
      { resolve: [] }, // queued select
      { resolve: [] }, // running select (operator trigger)
      { resolve: [row] }, // insert returning
    ]);
    const repo = createCollectorJobsRepository(fake.db, {
      generateId: () => "job-new",
      now: () => NOW,
    });
    const result = await repo.enqueue({
      collector: "sector_rotation",
      payload: { b: true, a: [1, { x: 2, ignored: undefined }] },
      requestedBy: "  op@vertex.test  ",
      trigger: "operator",
    });
    expect(result).toEqual({
      deduplicated: false,
      job: expect.objectContaining({ id: "job-new", status: "queued" }),
    });
  });

  it("deduplicates against an existing queued job with identical payload", async () => {
    const existing = makeRow({
      id: "job-queued",
      payload: { budgetMs: 60_000 },
    });
    const other = makeRow({ id: "job-other", payload: { budgetMs: 90_000 } });
    const fake = createFakeDb([
      { resolve: [] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [other, existing] },
    ]);
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });
    const result = await repo.enqueue({
      collector: "sector_breadth",
      payload: { budgetMs: 60_000 },
      requestedBy: "   ",
      trigger: "scheduled",
    });
    expect(result.deduplicated).toBe(true);
    expect(result.job.id).toBe("job-queued");
  });

  it("deduplicates operator enqueue against a live running job with identical payload", async () => {
    const running = makeRow({
      id: "job-running",
      leaseExpiresAt: new Date(NOW.getTime() + 30_000),
      leaseOwner: "worker:1",
      payload: {},
      startedAt: NOW,
      status: "running",
    });
    const fake = createFakeDb([
      { resolve: [] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [] }, // queued
      { resolve: [running] }, // running
    ]);
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });
    const result = await repo.enqueue({
      collector: "flow",
      trigger: "operator",
    });
    expect(result).toEqual({
      deduplicated: true,
      job: expect.objectContaining({ id: "job-running", status: "running" }),
    });
  });

  it("allows scheduled enqueue when no queued job matches and uses default dependencies", async () => {
    const row = makeRow({
      collector: "flow",
      id: "auto-id",
      requestedBy: null,
      trigger: "scheduled",
    });
    const fake = createFakeDb([
      { resolve: [] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [row] },
    ]);
    const repo = createCollectorJobsRepository(fake.db);
    const result = await repo.enqueue({
      collector: "flow",
      requestedBy: null,
      trigger: "scheduled",
    });
    expect(result.deduplicated).toBe(false);
    expect(result.job.trigger).toBe("scheduled");
  });

  it("rejects oversized payload and wraps unexpected DB errors in DatabasePersistenceError", async () => {
    const fake = createFakeDb([{ reject: new Error("boom") }]);
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });
    await expect(
      repo.enqueue({
        collector: "flow",
        payload: { big: "x".repeat(COLLECTOR_JOB_PAYLOAD_MAX_BYTES + 10) },
        trigger: "operator",
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);

    await expect(
      repo.enqueue({ collector: "flow", trigger: "operator" })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("claims next queued job with try-advisory-lock, skipping locked, busy, and empty collectors", async () => {
    const queued = makeRow({ collector: "sector_rotation", id: "job-sr" });
    const claimed = makeRow({
      collector: "sector_rotation",
      id: "job-sr",
      leaseExpiresAt: new Date(NOW.getTime() + 60_000),
      leaseOwner: "worker:1",
      startedAt: NOW,
      status: "running",
    });
    // Sorted collectors: flow, sector_breadth, sector_rotation
    const fake = createFakeDb([
      // flow: lock busy (null result -> false)
      { resolve: null },
      // sector_breadth: lock acquired via { rows }, reaped, active running row found -> skip
      { resolve: { rows: [{ locked: true }] } },
      { resolve: [] }, // reap
      { resolve: [{ id: "active-sb" }] }, // active running
      // sector_rotation: lock acquired via array, reaped, no active, candidate found, claimed
      { resolve: [{ locked: true }] },
      { resolve: [] }, // reap
      { resolve: [] }, // active
      { resolve: [queued] }, // candidate
      { resolve: [claimed] }, // update returning
    ]);
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });
    const job = await repo.claimNext({
      collectors: ["sector_rotation", "flow", "sector_breadth", "flow"],
      leaseOwner: "worker:1",
    });
    expect(job?.id).toBe("job-sr");
    expect(job?.status).toBe("running");
  });

  it("returns null on empty collectors, no queued candidates, or raced update", async () => {
    const fake = createFakeDb([
      { resolve: [{ locked: true }] },
      { resolve: [] }, // reap
      { resolve: [] }, // active
      { resolve: [] }, // no queued candidate
    ]);
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });
    expect(
      await repo.claimNext({ collectors: [], leaseOwner: "worker:1" })
    ).toBeNull();
    expect(
      await repo.claimNext({ collectors: ["flow"], leaseOwner: "worker:1" })
    ).toBeNull();

    const racedFake = createFakeDb([
      { resolve: [{ locked: true }] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [makeRow({ collector: "flow", id: "raced" })] },
      { resolve: [] }, // update returned 0 rows
    ]);
    const racedRepo = createCollectorJobsRepository(racedFake.db, {
      now: () => NOW,
    });
    expect(
      await racedRepo.claimNext({
        collectors: ["flow"],
        leaseOwner: "worker:1",
        leaseTtlMs: 30_000,
      })
    ).toBeNull();

    const errFake = createFakeDb([{ reject: new Error("db down") }]);
    const errRepo = createCollectorJobsRepository(errFake.db, {
      now: () => NOW,
    });
    await expect(
      errRepo.claimNext({ collectors: ["flow"], leaseOwner: "worker:1" })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("validates leaseOwner and leaseTtlMs bounds", async () => {
    const fake = createFakeDb();
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });
    await expect(
      repo.claimNext({ collectors: ["flow"], leaseOwner: "   " })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo.claimNext({
        collectors: ["flow"],
        leaseOwner: "w",
        leaseTtlMs: COLLECTOR_JOB_LEASE_TTL_MIN_MS - 1,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo.claimNext({
        collectors: ["flow"],
        leaseOwner: "w",
        leaseTtlMs: COLLECTOR_JOB_LEASE_TTL_MAX_MS + 1,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
  });

  it("acquires direct lease or reports activeJob when busy", async () => {
    const active = makeRow({
      collector: "flow",
      id: "active-1",
      leaseExpiresAt: new Date(NOW.getTime() + 30_000),
      leaseOwner: "other",
      startedAt: NOW,
      status: "running",
    });
    const busyFake = createFakeDb([
      { resolve: [] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [active] },
    ]);
    const busyRepo = createCollectorJobsRepository(busyFake.db, {
      now: () => NOW,
    });
    expect(
      await busyRepo.acquireDirectLease({
        collector: "flow",
        leaseOwner: "http:1",
        trigger: "api",
      })
    ).toEqual({
      acquired: false,
      activeJob: expect.objectContaining({ id: "active-1" }),
    });

    const created = makeRow({
      collector: "flow",
      id: "direct-1",
      leaseExpiresAt: new Date(NOW.getTime() + 60_000),
      leaseOwner: "http:1",
      startedAt: NOW,
      status: "running",
    });
    const okFake = createFakeDb([
      { resolve: [] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [] },
      { resolve: [created] },
    ]);
    const okRepo = createCollectorJobsRepository(okFake.db, {
      generateId: () => "direct-1",
      now: () => NOW,
    });
    expect(
      await okRepo.acquireDirectLease({
        collector: "flow",
        leaseOwner: "http:1",
        trigger: "api",
      })
    ).toEqual({
      acquired: true,
      job: expect.objectContaining({ id: "direct-1", status: "running" }),
    });

    const errFake = createFakeDb([{ reject: new Error("err") }]);
    await expect(
      createCollectorJobsRepository(errFake.db, {
        now: () => NOW,
      }).acquireDirectLease({
        collector: "flow",
        leaseOwner: "http:1",
        trigger: "api",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("renews leases, completes with result capping/prunedAt, fails with redaction, and rejects zombies", async () => {
    const fake = createFakeDb([
      { resolve: [{ id: "j1" }] }, // renew ok
      { resolve: [] }, // renew lost
      {
        resolve: [
          makeRow({
            finishedAt: NOW,
            id: "j1",
            prunedAt: NOW,
            result: { ok: true },
            startedAt: NOW,
            status: "succeeded",
          }),
        ],
      }, // complete ok
      { resolve: [] }, // complete lost (zombie)
      {
        resolve: [
          makeRow({
            error: "[REDACTED]",
            finishedAt: NOW,
            id: "j2",
            startedAt: NOW,
            status: "failed",
          }),
        ],
      }, // fail ok
      { resolve: [] }, // fail lost (zombie)
    ]);
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });

    expect(
      await repo.renewLease({ jobId: "j1", leaseOwner: "w1", leaseTtlMs: 5000 })
    ).toBe(true);
    expect(await repo.renewLease({ jobId: "j1", leaseOwner: "w2" })).toBe(
      false
    );

    const completed = await repo.complete({
      jobId: "j1",
      leaseOwner: "w1",
      prunedAt: NOW,
      result: { ok: true },
    });
    expect(completed?.status).toBe("succeeded");
    expect(completed?.prunedAt).toEqual(NOW);

    // Oversized result gets capped to { truncated: true } and zombie returns null
    const zombie = await repo.complete({
      jobId: "j1",
      leaseOwner: "stale",
      result: { huge: "y".repeat(COLLECTOR_JOB_RESULT_MAX_BYTES + 100) },
    });
    expect(zombie).toBeNull();
    expect(fake.sets.at(-1)).toEqual(
      expect.objectContaining({ result: { truncated: true } })
    );

    // jsonb::text spacing & scientific-notation expansion are accounted for
    const spacingEntries = Object.fromEntries(
      Array.from({ length: 370 }, (_, i) => [
        `k${String(i).padStart(3, "0")}`,
        i,
      ])
    );
    expect(
      Buffer.byteLength(JSON.stringify(spacingEntries), "utf8")
    ).toBeLessThanOrEqual(COLLECTOR_JOB_PAYLOAD_MAX_BYTES);
    await expect(
      repo.enqueue({
        collector: "flow",
        payload: spacingEntries,
        trigger: "api",
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);
    await expect(
      repo.enqueue({
        collector: "flow",
        payload: {
          arr: [
            null,
            true,
            false,
            Number.NaN,
            ...Array.from({ length: 15 }, () => 1e300),
          ],
          nested: { a: [1, 2], x: 1e300 },
        },
        trigger: "api",
      })
    ).rejects.toThrow("payload exceeds");

    const failed = await repo.fail({
      error: "Bearer supersecrettoken123",
      jobId: "j2",
      leaseOwner: "w1",
    });
    expect(failed?.status).toBe("failed");
    expect(
      await repo.fail({ error: "", jobId: "j2", leaseOwner: "stale" })
    ).toBeNull();

    // Error propagation
    for (const op of [
      () =>
        createCollectorJobsRepository(
          createFakeDb([{ reject: new Error("x") }]).db
        ).renewLease({ jobId: "j", leaseOwner: "w" }),
      () =>
        createCollectorJobsRepository(
          createFakeDb([{ reject: new Error("x") }]).db
        ).complete({ jobId: "j", leaseOwner: "w", result: {} }),
      () =>
        createCollectorJobsRepository(
          createFakeDb([{ reject: new Error("x") }]).db
        ).fail({ error: "e", jobId: "j", leaseOwner: "w" }),
    ]) {
      await expect(op()).rejects.toBeInstanceOf(DatabasePersistenceError);
    }
  });

  it("reads latestByCollector, lastPruneAt, and prunes terminal jobs with retention validation", async () => {
    const flowRow = makeRow({ collector: "flow", id: "f1" });
    const fake = createFakeDb([
      { resolve: [flowRow] }, // sector_rotation? No: default order is sector_rotation, sector_breadth, flow
      { resolve: [] },
      { resolve: [flowRow] },
      { resolve: [{ prunedAt: NOW }] }, // lastPruneAt hit
      { resolve: [] }, // lastPruneAt miss
      { resolve: { rows: [{ id: "old-1" }, { id: "old-2" }] } }, // pruneTerminalJobs
    ]);
    const repo = createCollectorJobsRepository(fake.db, { now: () => NOW });

    const latest = await repo.latestByCollector();
    expect(latest.sector_rotation?.id).toBe("f1");
    expect(latest.sector_breadth).toBeNull();
    expect(latest.flow?.id).toBe("f1");

    expect(await repo.lastPruneAt("flow")).toEqual(NOW);
    expect(await repo.lastPruneAt("flow")).toBeNull();
    expect(await repo.pruneTerminalJobs({ retentionDays: 7 })).toBe(2);
    expect(
      await createCollectorJobsRepository(
        createFakeDb([{ resolve: { rows: "not-an-array" } }]).db,
        { now: () => NOW }
      ).pruneTerminalJobs()
    ).toBe(0);

    await expect(
      repo.pruneTerminalJobs({ retentionDays: 0 })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);

    for (const op of [
      () =>
        createCollectorJobsRepository(
          createFakeDb([{ reject: new Error("x") }]).db
        ).latestByCollector(["flow"]),
      () =>
        createCollectorJobsRepository(
          createFakeDb([{ reject: new Error("x") }]).db
        ).lastPruneAt("flow"),
      () =>
        createCollectorJobsRepository(
          createFakeDb([{ reject: new Error("x") }]).db
        ).pruneTerminalJobs(),
    ]) {
      await expect(op()).rejects.toBeInstanceOf(DatabasePersistenceError);
    }
  });
});
