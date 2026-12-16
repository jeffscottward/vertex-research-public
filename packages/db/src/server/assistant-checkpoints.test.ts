import { readFileSync } from "node:fs";
import type { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  type AssistantMessage,
  type AssistantTurnCheckpoint,
  type AssistantTurnCheckpointState,
  assistantMessages,
  assistantThreads,
  assistantTurnCheckpoints,
  users,
} from "../schema/index.ts";
import {
  ASSISTANT_CHECKPOINT_STALE_AFTER_MS,
  AssistantCheckpointLeaseLostError,
  createAssistantCheckpointsRepository,
} from "./assistant-checkpoints.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

const dialect = new PgDialect();
const queryOf = (expression: SQL) => dialect.sqlToQuery(expression);
const sqlText = (expression: SQL): string => queryOf(expression).sql;

const NOW = new Date("2026-12-15T18:00:00.000Z");

type RecordedOp = Readonly<{
  kind: "select" | "insert" | "update" | "execute";
  calls: ReadonlyArray<readonly [string, readonly unknown[]]>;
}>;

const createDouble = (outcomes: Array<readonly unknown[] | Error>) => {
  const operations: RecordedOp[] = [];
  let cursor = 0;
  const nextOutcome = (): readonly unknown[] => {
    const item = outcomes[cursor++];
    if (item instanceof Error) throw item;
    return item ?? [];
  };

  const makeBuilder = (kind: "select" | "insert" | "update") => {
    const calls: Array<readonly [string, readonly unknown[]]> = [];
    const op: RecordedOp = { calls, kind };
    operations.push(op);
    const builder: Record<string, unknown> = {
      then: (
        onFulfilled?: (value: readonly unknown[]) => unknown,
        onRejected?: (reason: unknown) => unknown
      ) => Promise.resolve().then(nextOutcome).then(onFulfilled, onRejected),
    };
    for (const method of [
      "from",
      "where",
      "limit",
      "values",
      "set",
      "returning",
    ]) {
      builder[method] = (...args: unknown[]) => {
        calls.push([method, args]);
        return builder;
      };
    }
    return builder;
  };

  const executor: Record<string, unknown> = {
    execute: (statement: unknown) => {
      operations.push({ calls: [["execute", [statement]]], kind: "execute" });
      return Promise.resolve().then(nextOutcome);
    },
    insert: () => makeBuilder("insert"),
    select: () => makeBuilder("select"),
    transaction: async <T>(
      callback: (tx: DatabaseExecutor) => Promise<T>
    ): Promise<T> => await callback(executor as unknown as DatabaseExecutor),
    update: () => makeBuilder("update"),
  };

  return {
    database: executor as unknown as DatabaseExecutor,
    operations,
  };
};

const argOf = (operation: RecordedOp | undefined, method: string): unknown =>
  operation?.calls.find(([name]) => name === method)?.[1][0];

const sampleState = (): AssistantTurnCheckpointState => ({
  artifactBytesUsed: 0,
  drawingNumber: 0,
  messages: [
    { content: "system prompt", role: "system" },
    { content: "hello", role: "user" },
  ],
  proposals: [],
  schemaVersion: 1,
  trace: [],
});

const sampleMessage = (
  overrides: Partial<AssistantMessage> = {}
): AssistantMessage => ({
  content: "hello",
  createdAt: NOW,
  id: "msg-1",
  inputTokens: 0,
  mode: "plan",
  model: null,
  outputTokens: 0,
  role: "user",
  threadId: "thread-1",
  toolCalls: [],
  ...overrides,
});

const sampleCheckpoint = (
  overrides: Partial<AssistantTurnCheckpoint> = {}
): AssistantTurnCheckpoint => ({
  createdAt: NOW,
  finishedAt: null,
  heartbeatAt: NOW,
  id: "ckpt-1",
  idempotencyKey: "idem-1",
  inputTokens: 0,
  leaseEpoch: 1,
  mode: "plan",
  modelCalls: 0,
  outputTokens: 0,
  replyMessageId: null,
  requestHash: "a".repeat(64),
  resumeToken: "ckp_0123456789abcdef0123456789abcdef",
  state: sampleState(),
  status: "running",
  step: 0,
  stopReason: null,
  threadId: "thread-1",
  updatedAt: NOW,
  userId: "user-1",
  userMessageId: "msg-1",
  ...overrides,
});

const repoFor = (outcomes: Array<readonly unknown[] | Error>) => {
  const double = createDouble(outcomes);
  let seq = 0;
  return {
    ...double,
    repository: createAssistantCheckpointsRepository(double.database, {
      generateId: () => `gen-${++seq}`,
      now: () => NOW,
    }),
  };
};

describe("assistant_turn_checkpoints schema and 0114 migration", () => {
  it("declares foreign keys, indexes, and check constraints", () => {
    const config = getTableConfig(assistantTurnCheckpoints);
    expect(config.foreignKeys.map((fk) => fk.reference().foreignTable)).toEqual(
      [assistantThreads, users, assistantMessages, assistantMessages]
    );
    expect(config.indexes.map((idx) => idx.config.name)).toEqual([
      "assistant_turn_checkpoints_resume_token_idx",
      "assistant_turn_checkpoints_idempotency_idx",
      "assistant_turn_checkpoints_thread_idx",
      "assistant_turn_checkpoints_active_idx",
    ]);
    expect(config.checks.map((c) => c.name)).toEqual([
      "assistant_turn_checkpoints_status_check",
      "assistant_turn_checkpoints_counts_check",
      "assistant_turn_checkpoints_state_check",
      "assistant_turn_checkpoints_finished_check",
    ]);
  });

  it("has migration 0114 with statement-breakpoint grant and guarded rollback", () => {
    const migration = readFileSync(
      new URL(
        "../../migrations/0114_agent_step_checkpoints_reaper.sql",
        import.meta.url
      ),
      "utf8"
    );
    const rollback = readFileSync(
      new URL(
        "../../rollback/0114_agent_step_checkpoints_reaper.down.sql",
        import.meta.url
      ),
      "utf8"
    );
    expect(migration).toContain('CREATE TABLE "assistant_turn_checkpoints"');
    expect(migration).toContain('ADD COLUMN "heartbeat_at"');
    expect(migration).toContain('ADD COLUMN "reaped_at"');
    expect(migration).toContain(
      "--> statement-breakpoint\n-- App-role privileges"
    );
    expect(migration).toContain(
      'GRANT SELECT, INSERT, UPDATE ON TABLE "assistant_turn_checkpoints" TO "vertex_research";'
    );
    expect(rollback).toContain("LOCK TABLE");
    expect(rollback).toContain("0114 rollback refused");
    expect(rollback).toContain(
      'REVOKE SELECT, INSERT, UPDATE ON TABLE "assistant_turn_checkpoints" FROM "vertex_research";'
    );
  });
});

describe("createAssistantCheckpointsRepository", () => {
  it("createOrFind acquires advisory lock and returns existing row on idempotency hit", async () => {
    const existing = sampleCheckpoint();
    const userMessage = sampleMessage();
    const { repository, operations } = repoFor([[], [existing], [userMessage]]);

    const result = await repository.createOrFind({
      idempotencyKey: "idem-1",
      initialState: sampleState(),
      messageContent: "hello",
      mode: "plan",
      requestHash: "a".repeat(64),
      resumeToken: existing.resumeToken,
      threadId: "thread-1",
      userId: "user-1",
    });

    expect(result).toEqual({
      checkpoint: existing,
      created: false,
      userMessage,
    });
    expect(operations[0]?.kind).toBe("execute");
    expect(sqlText(argOf(operations[0], "execute") as SQL)).toContain(
      "pg_advisory_xact_lock"
    );
  });

  it("createOrFind throws if an existing checkpoint references a missing user message", async () => {
    const { repository } = repoFor([[], [sampleCheckpoint()], []]);
    await expect(
      repository.createOrFind({
        idempotencyKey: "idem-1",
        initialState: sampleState(),
        messageContent: "hello",
        mode: "plan",
        requestHash: "a".repeat(64),
        resumeToken: "ckp_0123456789abcdef0123456789abcdef",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("createOrFind inserts user message, bumps thread, and creates checkpoint atomically", async () => {
    const userMessage = sampleMessage({ id: "gen-1" });
    const checkpoint = sampleCheckpoint({
      id: "gen-2",
      idempotencyKey: null,
      userMessageId: "gen-1",
    });
    const { repository, operations } = repoFor([
      [userMessage],
      [],
      [checkpoint],
    ]);

    const result = await repository.createOrFind({
      initialState: sampleState(),
      messageContent: "hello",
      mode: "plan",
      requestHash: "a".repeat(64),
      resumeToken: checkpoint.resumeToken,
      threadId: "thread-1",
      userId: "user-1",
    });

    expect(result).toEqual({ checkpoint, created: true, userMessage });
    expect(operations.map((op) => op.kind)).toEqual([
      "insert",
      "update",
      "insert",
    ]);

    // Also cover idempotencyKey miss -> advisory lock -> empty select -> insert
    const keyedMsg = sampleMessage({ id: "gen-1" });
    const keyedCkpt = sampleCheckpoint({
      id: "gen-2",
      idempotencyKey: "idem-fresh",
      userMessageId: "gen-1",
    });
    const keyed = repoFor([[], [], [keyedMsg], [], [keyedCkpt]]);
    const keyedResult = await keyed.repository.createOrFind({
      idempotencyKey: "idem-fresh",
      initialState: sampleState(),
      messageContent: "hello",
      mode: "plan",
      requestHash: "a".repeat(64),
      resumeToken: keyedCkpt.resumeToken,
      threadId: "thread-1",
      userId: "user-1",
    });
    expect(keyedResult).toEqual({
      checkpoint: keyedCkpt,
      created: true,
      userMessage: keyedMsg,
    });
  });

  it("createOrFind throws when insert returning yields empty rows", async () => {
    const noMsg = repoFor([[]]);
    await expect(
      noMsg.repository.createOrFind({
        initialState: sampleState(),
        messageContent: "hello",
        mode: "plan",
        requestHash: "a".repeat(64),
        resumeToken: "ckp_0123456789abcdef0123456789abcdef",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);

    const noCkpt = repoFor([[sampleMessage()], [], []]);
    await expect(
      noCkpt.repository.createOrFind({
        initialState: sampleState(),
        messageContent: "hello",
        mode: "plan",
        requestHash: "a".repeat(64),
        resumeToken: "ckp_0123456789abcdef0123456789abcdef",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("getByResumeToken and getMessagesByIds scope lookups cleanly", async () => {
    const ckpt = sampleCheckpoint();
    const found = repoFor([[ckpt]]);
    await expect(
      found.repository.getByResumeToken({
        resumeToken: ckpt.resumeToken,
        threadId: "thread-1",
        userId: "user-1",
      })
    ).resolves.toEqual(ckpt);

    const missing = repoFor([[]]);
    await expect(
      missing.repository.getByResumeToken({
        resumeToken: ckpt.resumeToken,
        threadId: "thread-1",
        userId: "user-2",
      })
    ).resolves.toBeNull();

    const byIdem = repoFor([[ckpt]]);
    await expect(
      byIdem.repository.getByIdempotencyKey({
        idempotencyKey: "idem-1",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).resolves.toEqual(ckpt);

    const byIdemMissing = repoFor([[]]);
    await expect(
      byIdemMissing.repository.getByIdempotencyKey({
        idempotencyKey: "idem-missing",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).resolves.toBeNull();

    const emptyMsgs = repoFor([]);
    await expect(
      emptyMsgs.repository.getMessagesByIds({ ids: [], threadId: "thread-1" })
    ).resolves.toEqual([]);

    const msg = sampleMessage();
    const someMsgs = repoFor([[msg]]);
    await expect(
      someMsgs.repository.getMessagesByIds({
        ids: ["msg-1", "msg-1"],
        threadId: "thread-1",
      })
    ).resolves.toEqual([msg]);
  });

  it("claimForResume increments lease_epoch and respects default/custom staleAfterMs", async () => {
    const claimed = sampleCheckpoint({ leaseEpoch: 2 });
    const { repository, operations } = repoFor([[claimed]]);
    await expect(
      repository.claimForResume({
        id: "ckpt-1",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).resolves.toEqual(claimed);
    const setPayload = argOf(operations[0], "set") as Record<string, unknown>;
    expect(sqlText(setPayload["leaseEpoch"] as SQL)).toContain("+ 1");
    expect(sqlText(argOf(operations[0], "where") as SQL)).toContain(
      '"assistant_turn_checkpoints"."reply_message_id" is null'
    );
    expect(ASSISTANT_CHECKPOINT_STALE_AFTER_MS).toBe(180_000);

    const busy = repoFor([[]]);
    await expect(
      busy.repository.claimForResume({
        id: "ckpt-1",
        staleAfterMs: 500,
        threadId: "thread-1",
        userId: "user-1",
      })
    ).resolves.toBeNull();
  });

  it("heartbeat, saveStep, and markFailed enforce leaseEpoch fencing", async () => {
    const hbOk = repoFor([[{ id: "ckpt-1" }]]);
    await expect(
      hbOk.repository.heartbeat({ id: "ckpt-1", leaseEpoch: 1 })
    ).resolves.toBe(true);
    const hbLost = repoFor([[]]);
    await expect(
      hbLost.repository.heartbeat({ id: "ckpt-1", leaseEpoch: 1 })
    ).resolves.toBe(false);

    const saved = sampleCheckpoint({ step: 1 });
    const stepOk = repoFor([[saved]]);
    await expect(
      stepOk.repository.saveStep({
        id: "ckpt-1",
        inputTokens: 10,
        leaseEpoch: 1,
        modelCalls: 1,
        outputTokens: 5,
        state: sampleState(),
        step: 1,
      })
    ).resolves.toEqual(saved);
    const stepLost = repoFor([[]]);
    await expect(
      stepLost.repository.saveStep({
        id: "ckpt-1",
        inputTokens: 10,
        leaseEpoch: 1,
        modelCalls: 1,
        outputTokens: 5,
        state: sampleState(),
        step: 1,
      })
    ).resolves.toBeNull();

    const failedRow = sampleCheckpoint({ finishedAt: NOW, status: "failed" });
    const failOk = repoFor([[failedRow]]);
    await expect(
      failOk.repository.markFailed({
        id: "ckpt-1",
        inputTokens: 10,
        leaseEpoch: 1,
        modelCalls: 1,
        outputTokens: 5,
        state: sampleState(),
        step: 1,
      })
    ).resolves.toEqual(failedRow);
    const failLost = repoFor([[]]);
    await expect(
      failLost.repository.markFailed({
        id: "ckpt-1",
        inputTokens: 10,
        leaseEpoch: 1,
        modelCalls: 1,
        outputTokens: 5,
        state: sampleState(),
        step: 1,
      })
    ).resolves.toBeNull();
  });

  it("commitTurnCompletion writes reply, actions, and checkpoint atomically and rolls back on lease loss", async () => {
    const reply = sampleMessage({
      content: "Done.",
      id: "gen-1",
      role: "assistant",
    });
    const action = {
      args: { name: "strat" },
      createdAt: NOW,
      decidedAt: null,
      error: null,
      finishedAt: null,
      id: "gen-2",
      messageId: "gen-1",
      result: null,
      status: "pending" as const,
      summary: "Save strategy",
      threadId: "thread-1",
      tool: "strategy_definition_save",
      userId: "user-1",
    };
    const finished = sampleCheckpoint({
      finishedAt: NOW,
      replyMessageId: "gen-1",
      status: "completed",
      stopReason: "completed",
    });

    const ok = repoFor([[reply], [], [action], [finished]]);
    const res = await ok.repository.commitTurnCompletion({
      id: "ckpt-1",
      inputTokens: 20,
      leaseEpoch: 1,
      mode: "act",
      model: "openai/gpt-4o-mini",
      modelCalls: 2,
      outputTokens: 15,
      proposals: [
        {
          args: { name: "strat" },
          summary: "Save strategy",
          tool: "strategy_definition_save",
        },
      ],
      replyContent: "Done.",
      state: sampleState(),
      step: 1,
      stopReason: "completed",
      threadId: "thread-1",
      toolCalls: [],
      userId: "user-1",
    });
    expect(res).toEqual({ actions: [action], checkpoint: finished, reply });

    // Stopped turn with zero proposals and null model
    const stoppedCkpt = sampleCheckpoint({
      finishedAt: NOW,
      replyMessageId: "gen-1",
      status: "stopped",
      stopReason: "stopped",
    });
    const stopped = repoFor([[reply], [], [stoppedCkpt]]);
    const stoppedRes = await stopped.repository.commitTurnCompletion({
      id: "ckpt-1",
      inputTokens: 5,
      leaseEpoch: 1,
      mode: "plan",
      model: null,
      modelCalls: 1,
      outputTokens: 2,
      proposals: [],
      replyContent: "Stopped.",
      state: sampleState(),
      step: 0,
      stopReason: "stopped",
      threadId: "thread-1",
      toolCalls: [],
      userId: "user-1",
    });
    expect(stoppedRes.actions).toEqual([]);
    expect(stoppedRes.checkpoint.status).toBe("stopped");

    // Lease lost -> throws AssistantCheckpointLeaseLostError (aborting transaction)
    const lost = repoFor([[reply], [], []]);
    await expect(
      lost.repository.commitTurnCompletion({
        id: "ckpt-1",
        inputTokens: 5,
        leaseEpoch: 1,
        mode: "plan",
        model: null,
        modelCalls: 1,
        outputTokens: 2,
        proposals: [],
        replyContent: "Stale.",
        state: sampleState(),
        step: 1,
        stopReason: "completed",
        threadId: "thread-1",
        toolCalls: [],
        userId: "user-1",
      })
    ).rejects.toBeInstanceOf(AssistantCheckpointLeaseLostError);

    // Reply insert returning empty throws
    const noReply = repoFor([[]]);
    await expect(
      noReply.repository.commitTurnCompletion({
        id: "ckpt-1",
        inputTokens: 0,
        leaseEpoch: 1,
        mode: "plan",
        model: null,
        modelCalls: 0,
        outputTokens: 0,
        proposals: [],
        replyContent: "x",
        state: sampleState(),
        step: 0,
        stopReason: "completed",
        threadId: "thread-1",
        toolCalls: [],
        userId: "user-1",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("maps AssistantRecordInputError to InvalidRepositoryInputError and driver errors to DatabasePersistenceError", async () => {
    const { repository } = repoFor([]);
    await expect(
      repository.createOrFind({
        idempotencyKey: null,
        initialState: sampleState(),
        messageContent: "\u0000\u0007",
        mode: "plan",
        requestHash: "a".repeat(64),
        resumeToken: "ckp_0123456789abcdef0123456789abcdef",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);

    await expect(
      repository.saveStep({
        id: "ckpt-1",
        inputTokens: -1,
        leaseEpoch: 1,
        modelCalls: 1,
        outputTokens: 0,
        state: sampleState(),
        step: 1,
      })
    ).rejects.toBeInstanceOf(InvalidRepositoryInputError);

    const brokenDb = {
      select: () => {
        throw new Error("connection reset by peer");
      },
      update: () => {
        throw new Error("relation assistant_turn_checkpoints does not exist");
      },
    } as unknown as DatabaseExecutor;
    const brokenRepo = createAssistantCheckpointsRepository(brokenDb, {
      generateId: () => "id-1",
      now: () => NOW,
    });
    await expect(
      brokenRepo.getByResumeToken({
        resumeToken: "ckp_0123456789abcdef0123456789abcdef",
        threadId: "thread-1",
        userId: "user-1",
      })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
    await expect(
      brokenRepo.heartbeat({ id: "ckpt-1", leaseEpoch: 1 })
    ).rejects.toBeInstanceOf(DatabasePersistenceError);
  });

  it("uses ON DELETE cascade on reply_message_id in migration 0114 so deletes never violate finished_check", () => {
    const sql = readFileSync(
      new URL(
        "../../migrations/0114_agent_step_checkpoints_reaper.sql",
        import.meta.url
      ),
      "utf8"
    );
    expect(sql).toContain(
      'FOREIGN KEY ("reply_message_id") REFERENCES "public"."assistant_messages"("id") ON DELETE cascade'
    );
    expect(sql).not.toContain("ON DELETE set null");
  });
});
