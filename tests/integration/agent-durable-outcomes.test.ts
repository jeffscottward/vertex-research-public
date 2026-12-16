import { AGENT_OUTCOME_WATCHER_TIMEOUT_HANDLER } from "@darkfactory/db/schema";
import {
  createAgentDurableOutcomesRepository,
  createNodeDatabase,
  DatabaseConflictError,
} from "@darkfactory/db/server";
import { migrate } from "@darkfactory/db/server/migration";
import {
  createPostgresTestDatabase,
  dropPostgresTestDatabase,
  type PostgresTestDatabase,
} from "@darkfactory/testkit/postgres";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let testDb: PostgresTestDatabase;

describe("agent durable outcomes PostgreSQL integration", () => {
  beforeAll(async () => {
    testDb = await createPostgresTestDatabase({
      runId: "agent_durable_outcomes",
    });
    const migrationDb = createNodeDatabase({
      connectionString: testDb.databaseUrl,
      maxConnections: 1,
    });
    try {
      await migrate(migrationDb.db);
    } finally {
      await migrationDb.close();
    }
  });

  afterAll(async () => {
    if (testDb !== undefined) {
      await dropPostgresTestDatabase(testDb);
    }
  });

  it("persists redacted traces/spans, enforces single-open-watcher, drains outbox timeouts, enforces cross-isolate leases, and curates eval datasets", async () => {
    const resource = createNodeDatabase({
      connectionString: testDb.databaseUrl,
      maxConnections: 6,
    });
    const inspector = new Client({ connectionString: testDb.databaseUrl });
    await inspector.connect();
    try {
      let currentMs = Date.parse("2026-12-15T12:00:00.000Z");
      const repo = createAgentDurableOutcomesRepository(resource.db, {
        now: () => new Date(currentMs),
      });

      // 1. Upsert trace with spans & secret scrubbing; golden score auto-curates.
      const golden = await repo.upsertTrace({
        traceId: "tr-golden-1",
        sessionId: "thread-alpha",
        name: "assistant.turn",
        requestId: "req-1",
        model: "anthropic/claude-opus",
        promptVersion: "assistant-prompt-v1",
        toolsetVersion: "assistant-tools-v1",
        variant: "control",
        startedAt: new Date(currentMs),
        durationMs: 1200,
        status: "ok",
        outcome: {
          status: "scored",
          score: 0.94,
          reason: "verified Bearer sk-secret-token-12345 for U1234567",
        },
        inputTokens: 150,
        outputTokens: 60,
        attributes: {
          mode: "act",
          apiKey: "sk-must-redact-99999",
          note: "account DU9876543 clean",
        },
        spans: [
          {
            spanId: "sp-1",
            kind: "prompt",
            name: "prompt.build",
            startOffsetMs: 0,
            durationMs: 12,
            status: "ok",
          },
          {
            spanId: "sp-2",
            parentSpanId: "sp-1",
            kind: "model",
            name: "model.call.1",
            startOffsetMs: 12,
            durationMs: 1180,
            status: "ok",
            inputTokens: 150,
            outputTokens: 60,
            attributes: { retries: 1 },
          },
        ],
      });

      expect(golden.outcome.reason).not.toContain("sk-secret-token");
      expect(golden.outcome.reason).not.toContain("U1234567");
      expect(golden.attributes["apiKey"]).toBe("[REDACTED]");
      expect(golden.attributes["note"]).not.toContain("DU9876543");
      expect(golden.spans).toHaveLength(2);

      // Eval dataset auto-curated as golden; annotation persists across re-score.
      const annotated = await repo.annotateEvalEntry({
        traceId: "tr-golden-1",
        curatedNote: "Keep as regression anchor for Bearer secret-token-99999",
      });
      expect(annotated?.bucket).toBe("golden");
      expect(annotated?.curatedNote).not.toContain("secret-token-99999");

      await repo.recordOutcome({
        traceId: "tr-golden-1",
        status: "scored",
        score: 0.91,
        reason: "re-verified",
      });
      const datasetAfterRescore = await repo.listEvalDataset({
        bucket: "golden",
      });
      expect(datasetAfterRescore.counts).toEqual({ golden: 1, failure: 0 });
      expect(datasetAfterRescore.entries[0]?.curatedNote).toContain(
        "Keep as regression anchor"
      );

      // Re-scoring to middling removes stale eval entry.
      await repo.recordOutcome({
        traceId: "tr-golden-1",
        status: "scored",
        score: 0.6,
        reason: "middling",
      });
      const datasetAfterMiddling = await repo.listEvalDataset();
      expect(datasetAfterMiddling.counts).toEqual({ golden: 0, failure: 0 });

      // 2. Outbox-backed deferred watcher: register + conflict + event decay scoring.
      await repo.upsertTrace({
        traceId: "tr-watch-resolve",
        sessionId: "thread-beta",
        parentTraceId: "tr-golden-1",
        name: "assistant.turn",
        variant: "canary",
        startedAt: new Date(currentMs),
        status: "ok",
      });
      const watcher = await repo.registerWatcher({
        traceId: "tr-watch-resolve",
        eventType: "user.feedback",
        matchKey: "U9999999:msg-1",
        timeoutMs: 60_000,
        decayHalfLifeMs: 20_000,
        absentScore: 0.2,
      });
      expect(watcher?.status).toBe("open");

      // Second open watcher on same trace fails with DatabaseConflictError.
      await expect(
        repo.registerWatcher({
          traceId: "tr-watch-resolve",
          eventType: "user.feedback",
          matchKey: "U9999999:msg-2",
          timeoutMs: 60_000,
        })
      ).rejects.toBeInstanceOf(DatabaseConflictError);

      // Verify raw matchKey is NOT stored in agent_outcome_watchers or outbox_events.
      const rawWatcher = await inspector.query<{ match_key_hash: string }>(
        "select match_key_hash from agent_outcome_watchers where watcher_id = $1",
        [watcher?.watcherId]
      );
      expect(rawWatcher.rows[0]?.match_key_hash).toMatch(/^[0-9a-f]{64}$/u);
      const rawOutbox = await inspector.query<{
        handler: string;
        payload: unknown;
        published_at: Date | null;
      }>(
        "select handler, payload, published_at from outbox_events where id = $1",
        [watcher?.outboxEventId]
      );
      expect(rawOutbox.rows[0]?.handler).toBe(
        AGENT_OUTCOME_WATCHER_TIMEOUT_HANDLER
      );
      expect(JSON.stringify(rawOutbox.rows[0]?.payload)).not.toContain(
        "U9999999"
      );

      // Event arrives after 20s (1 half-life): raw 1.0 -> 0.5, outbox marked published.
      currentMs += 20_000;
      const eventResult = await repo.receiveOutcomeEvent({
        eventType: "user.feedback",
        matchKey: "U9999999:msg-1",
        rawScore: 1,
        occurredAt: new Date(currentMs),
        reason: "thumbs_up",
      });
      expect(eventResult.resolved).toHaveLength(1);
      expect(eventResult.resolved[0]?.finalScore).toBe(0.5);

      const settledOutbox = await inspector.query<{
        published_at: Date | null;
      }>("select published_at from outbox_events where id = $1", [
        watcher?.outboxEventId,
      ]);
      expect(settledOutbox.rows[0]?.published_at).not.toBeNull();

      // 3. Outbox timeout worker expires overdue watcher and auto-curates failure dataset.
      await repo.upsertTrace({
        traceId: "tr-watch-expire",
        sessionId: "thread-gamma",
        name: "assistant.turn",
        variant: "canary",
        startedAt: new Date(currentMs),
        status: "ok",
      });
      const expiring = await repo.registerWatcher({
        traceId: "tr-watch-expire",
        eventType: "backtest.finished",
        matchKey: "run-77",
        timeoutMs: 30_000,
        absentScore: 0.15,
      });
      expect(expiring).not.toBeNull();

      currentMs += 31_000;
      const drain = await repo.drainDueWatcherTimeouts({
        leaseOwner: "integration-worker",
        limit: 10,
      });
      expect(drain).toEqual({
        claimed: 1,
        expired: 1,
        alreadySettled: 0,
        failed: 0,
        leaseLost: 0,
      });
      const expiredTrace = await repo.getTrace("tr-watch-expire");
      expect(expiredTrace?.outcome.status).toBe("expired");
      expect(expiredTrace?.outcome.score).toBe(0.15);
      const failureDataset = await repo.listEvalDataset({ bucket: "failure" });
      expect(failureDataset.counts.failure).toBe(1);
      expect(failureDataset.entries[0]?.traceId).toBe("tr-watch-expire");

      // 4. Cross-isolate concurrency leases serialized under concurrent acquisitions.
      const [leaseA, leaseB, leaseC] = await Promise.all([
        repo.acquireConcurrencyLease({
          scopeKey: "assistant:user-1",
          holderId: "iso-a",
          maxConcurrent: 2,
          leaseTtlMs: 60_000,
        }),
        repo.acquireConcurrencyLease({
          scopeKey: "assistant:user-1",
          holderId: "iso-b",
          maxConcurrent: 2,
          leaseTtlMs: 60_000,
        }),
        repo.acquireConcurrencyLease({
          scopeKey: "assistant:user-1",
          holderId: "iso-c",
          maxConcurrent: 2,
          leaseTtlMs: 60_000,
        }),
      ]);
      const acquired = [leaseA, leaseB, leaseC].filter((l) => l !== null);
      expect(acquired).toHaveLength(2);

      const firstLease = acquired[0];
      expect(firstLease).toBeDefined();
      const releasedFirst = await repo.releaseConcurrencyLease(
        firstLease?.leaseId ?? ""
      );
      const releasedAgain = await repo.releaseConcurrencyLease(
        firstLease?.leaseId ?? ""
      );
      expect(releasedFirst).toBe(true);
      expect(releasedAgain).toBe(false);

      const leaseD = await repo.acquireConcurrencyLease({
        scopeKey: "assistant:user-1",
        holderId: "iso-d",
        maxConcurrent: 2,
        leaseTtlMs: 60_000,
      });
      expect(leaseD).not.toBeNull();

      // 5. Retention pruning preserves curated eval trace while deleting old non-curated traces & expired leases.
      currentMs += 100 * 24 * 60 * 60 * 1000;
      const pruned = await repo.pruneRetention({ retentionDays: 90 });
      expect(pruned.prunedLeases).toBe(2);
      expect(pruned.prunedWatchers).toBe(2);
      expect(pruned.prunedTraces).toBe(2);

      const remainingTraces = await inspector.query<{ trace_id: string }>(
        "select trace_id from agent_chat_traces"
      );
      expect(remainingTraces.rows.map((r) => r.trace_id)).toEqual([
        "tr-watch-expire",
      ]);
      const remainingEval = await inspector.query<{ id: string }>(
        "select id from agent_eval_dataset_entries"
      );
      expect(remainingEval.rows).toHaveLength(1);
    } finally {
      await inspector.end();
      await resource.close();
    }
  });
});
