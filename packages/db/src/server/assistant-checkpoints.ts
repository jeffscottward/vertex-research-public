import {
  assistantTurnCheckpointClaimableStates,
  nextAssistantTurnCheckpointState,
} from "@darkfactory/state/assistant-turn-checkpoint";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";

import {
  type AssistantCheckpointStopReason,
  type AssistantMessage,
  type AssistantMode,
  type AssistantToolTraceEntry,
  type AssistantTurnCheckpoint,
  type AssistantTurnCheckpointState,
  assistantActions,
  assistantMessages,
  assistantThreads,
  assistantTurnCheckpoints,
} from "../schema/index.ts";
import {
  ASSISTANT_ACTION_SUMMARY_MAX_LENGTH,
  type AssistantActionRecord,
  boundAssistantActionText,
} from "./assistant-actions.ts";
import {
  AssistantRecordInputError,
  normalizeAssistantContent,
  normalizeAssistantMode,
  normalizeAssistantTokens,
  normalizeAssistantToolTrace,
} from "./assistant-records.ts";
import type { DatabaseExecutor } from "./client.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
} from "./repository-errors.ts";

// Durable per-step assistant turn checkpoints with monotonic lease_epoch fencing and atomic
// client idempotencyKey deduplication. All methods run local Postgres SQL only; no network,
// model or tool I/O executes inside any transaction.

/** Default staleness window for reclaiming an in-flight turn (3x 60s model timeout). */
export const ASSISTANT_CHECKPOINT_STALE_AFTER_MS = 180_000;
export const ASSISTANT_CHECKPOINT_STALE_MIN_MS = 1000;
export const ASSISTANT_CHECKPOINT_MESSAGES_FETCH_MAX = 16;

export class AssistantCheckpointLeaseLostError extends Error {
  readonly checkpointId: string;
  readonly expectedLeaseEpoch: number;

  constructor(checkpointId: string, expectedLeaseEpoch: number) {
    super(
      `assistant checkpoint ${checkpointId} lease epoch ${expectedLeaseEpoch} was superseded`
    );
    this.name = "AssistantCheckpointLeaseLostError";
    this.checkpointId = checkpointId;
    this.expectedLeaseEpoch = expectedLeaseEpoch;
  }
}

export type AssistantCheckpointProposalInput = Readonly<{
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}>;

export type CreateOrFindAssistantCheckpointInput = Readonly<{
  threadId: string;
  userId: string;
  mode: AssistantMode;
  messageContent: string;
  idempotencyKey?: string | null;
  resumeToken: string;
  requestHash: string;
  initialState: AssistantTurnCheckpointState;
}>;

export type CreateOrFindAssistantCheckpointResult = Readonly<{
  created: boolean;
  checkpoint: AssistantTurnCheckpoint;
  userMessage: AssistantMessage;
}>;

export type SaveAssistantCheckpointStepInput = Readonly<{
  id: string;
  leaseEpoch: number;
  step: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  state: AssistantTurnCheckpointState;
}>;

export type MarkAssistantCheckpointFailedInput = Readonly<{
  id: string;
  leaseEpoch: number;
  step: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  state: AssistantTurnCheckpointState;
}>;

export type CommitAssistantTurnCompletionInput = Readonly<{
  id: string;
  leaseEpoch: number;
  threadId: string;
  userId: string;
  mode: AssistantMode;
  replyContent: string;
  toolCalls: readonly AssistantToolTraceEntry[];
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  proposals: readonly AssistantCheckpointProposalInput[];
  stopReason: AssistantCheckpointStopReason;
  step: number;
  modelCalls: number;
  state: AssistantTurnCheckpointState;
}>;

export type CommitAssistantTurnCompletionResult = Readonly<{
  checkpoint: AssistantTurnCheckpoint;
  reply: AssistantMessage;
  actions: AssistantActionRecord[];
}>;

export type AssistantCheckpointsRepository = Readonly<{
  createOrFind: (
    input: CreateOrFindAssistantCheckpointInput
  ) => Promise<CreateOrFindAssistantCheckpointResult>;
  getByResumeToken: (
    input: Readonly<{ resumeToken: string; userId: string; threadId: string }>
  ) => Promise<AssistantTurnCheckpoint | null>;
  getByIdempotencyKey: (
    input: Readonly<{
      idempotencyKey: string;
      userId: string;
      threadId: string;
    }>
  ) => Promise<AssistantTurnCheckpoint | null>;
  getMessagesByIds: (
    input: Readonly<{ threadId: string; ids: readonly string[] }>
  ) => Promise<AssistantMessage[]>;
  claimForResume: (
    input: Readonly<{
      id: string;
      userId: string;
      threadId: string;
      staleAfterMs?: number;
    }>
  ) => Promise<AssistantTurnCheckpoint | null>;
  heartbeat: (
    input: Readonly<{ id: string; leaseEpoch: number }>
  ) => Promise<boolean>;
  saveStep: (
    input: SaveAssistantCheckpointStepInput
  ) => Promise<AssistantTurnCheckpoint | null>;
  markFailed: (
    input: MarkAssistantCheckpointFailedInput
  ) => Promise<AssistantTurnCheckpoint | null>;
  commitTurnCompletion: (
    input: CommitAssistantTurnCompletionInput
  ) => Promise<CommitAssistantTurnCompletionResult>;
}>;

const checkpoints = assistantTurnCheckpoints;

const normalizedStaleAfterMs = (staleAfterMs: number | undefined): number => {
  const value = staleAfterMs ?? ASSISTANT_CHECKPOINT_STALE_AFTER_MS;
  return Math.max(ASSISTANT_CHECKPOINT_STALE_MIN_MS, Math.trunc(value));
};

const runCheckpointQuery = async <T>(
  operation: string,
  work: () => Promise<T>
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AssistantRecordInputError)
      throw new InvalidRepositoryInputError(error.message);
    if (error instanceof AssistantCheckpointLeaseLostError) throw error;
    throw new DatabasePersistenceError(`assistant checkpoint ${operation}`);
  }
};

export const createAssistantCheckpointsRepository = (
  database: DatabaseExecutor,
  dependencies: Readonly<{ now: () => Date; generateId: () => string }>
): AssistantCheckpointsRepository => ({
  claimForResume: async ({ id, userId, threadId, staleAfterMs }) =>
    runCheckpointQuery("claim", async () => {
      const now = dependencies.now();
      const cutoff = new Date(
        now.getTime() - normalizedStaleAfterMs(staleAfterMs)
      );
      const stateClauses = assistantTurnCheckpointClaimableStates().map(
        (state) =>
          state === "running"
            ? and(
                eq(checkpoints.status, "running"),
                lt(checkpoints.heartbeatAt, cutoff)
              )
            : eq(checkpoints.status, state)
      );
      const [claimed] = await database
        .update(checkpoints)
        .set({
          finishedAt: null,
          heartbeatAt: now,
          leaseEpoch: sql`${checkpoints.leaseEpoch} + 1`,
          status: "running",
          stopReason: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(checkpoints.id, id),
            eq(checkpoints.userId, userId),
            eq(checkpoints.threadId, threadId),
            isNull(checkpoints.replyMessageId),
            or(...stateClauses)
          )
        )
        .returning();
      return claimed ?? null;
    }),

  commitTurnCompletion: async (input) =>
    runCheckpointQuery("commit", () =>
      database.transaction(async (transaction) => {
        const eventType = input.stopReason === "stopped" ? "STOP" : "COMPLETE";
        const nextStatus = nextAssistantTurnCheckpointState("running", {
          type: eventType,
        }) as "completed" | "stopped";

        const mode = normalizeAssistantMode(input.mode);
        const content = normalizeAssistantContent(
          input.replyContent,
          "assistant"
        );
        const toolCalls = normalizeAssistantToolTrace(input.toolCalls);
        const inputTokens = normalizeAssistantTokens(
          input.inputTokens,
          "inputTokens"
        );
        const outputTokens = normalizeAssistantTokens(
          input.outputTokens,
          "outputTokens"
        );
        const modelCalls = normalizeAssistantTokens(
          input.modelCalls,
          "modelCalls"
        );
        const model = input.model === null ? null : input.model.slice(0, 100);
        const now = dependencies.now();

        const [reply] = await transaction
          .insert(assistantMessages)
          .values({
            content,
            createdAt: now,
            id: dependencies.generateId(),
            inputTokens,
            mode,
            model,
            outputTokens,
            role: "assistant",
            threadId: input.threadId,
            toolCalls,
          })
          .returning();
        if (reply === undefined)
          throw new Error("assistant checkpoint reply insert failed");

        await transaction
          .update(assistantThreads)
          .set({ updatedAt: now })
          .where(eq(assistantThreads.id, input.threadId));

        const actions: AssistantActionRecord[] =
          input.proposals.length === 0
            ? []
            : ((await transaction
                .insert(assistantActions)
                .values(
                  input.proposals.map((proposal, index) => ({
                    args: proposal.args,
                    createdAt: new Date(now.getTime() + index),
                    id: dependencies.generateId(),
                    messageId: reply.id,
                    status: "pending" as const,
                    summary: boundAssistantActionText(
                      proposal.summary,
                      ASSISTANT_ACTION_SUMMARY_MAX_LENGTH,
                      proposal.tool
                    ),
                    threadId: input.threadId,
                    tool: proposal.tool,
                    userId: input.userId,
                  }))
                )
                .returning()) as AssistantActionRecord[]);

        const [checkpoint] = await transaction
          .update(checkpoints)
          .set({
            finishedAt: now,
            inputTokens,
            modelCalls,
            outputTokens,
            replyMessageId: reply.id,
            state: input.state,
            status: nextStatus,
            step: input.step,
            stopReason: input.stopReason,
            updatedAt: now,
          })
          .where(
            and(
              eq(checkpoints.id, input.id),
              eq(checkpoints.status, "running"),
              eq(checkpoints.leaseEpoch, input.leaseEpoch)
            )
          )
          .returning();

        if (checkpoint === undefined)
          throw new AssistantCheckpointLeaseLostError(
            input.id,
            input.leaseEpoch
          );

        return { actions, checkpoint, reply };
      })
    ),
  createOrFind: async (input) =>
    runCheckpointQuery("create", () =>
      database.transaction(async (transaction) => {
        const mode = normalizeAssistantMode(input.mode);
        const content = normalizeAssistantContent(input.messageContent, "user");
        const idempotencyKey = input.idempotencyKey ?? null;

        if (idempotencyKey !== null) {
          // Serialize concurrent retries on the same (user, thread, idempotencyKey) so only one
          // user message and one checkpoint row are ever created.
          const lockKey = `assistant_idem:${input.userId}:${input.threadId}:${idempotencyKey}`;
          await transaction.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`
          );
          const [existing] = await transaction
            .select()
            .from(checkpoints)
            .where(
              and(
                eq(checkpoints.userId, input.userId),
                eq(checkpoints.threadId, input.threadId),
                eq(checkpoints.idempotencyKey, idempotencyKey)
              )
            )
            .limit(1);
          if (existing !== undefined) {
            const [existingMessage] = await transaction
              .select()
              .from(assistantMessages)
              .where(
                and(
                  eq(assistantMessages.threadId, input.threadId),
                  eq(assistantMessages.id, existing.userMessageId)
                )
              )
              .limit(1);
            if (existingMessage === undefined)
              throw new Error(
                `assistant checkpoint ${existing.id} references missing user message`
              );
            return {
              checkpoint: existing,
              created: false,
              userMessage: existingMessage,
            };
          }
        }

        const now = dependencies.now();
        const [userMessage] = await transaction
          .insert(assistantMessages)
          .values({
            content,
            createdAt: now,
            id: dependencies.generateId(),
            inputTokens: 0,
            mode,
            model: null,
            outputTokens: 0,
            role: "user",
            threadId: input.threadId,
            toolCalls: [],
          })
          .returning();
        if (userMessage === undefined)
          throw new Error("assistant checkpoint user message insert failed");

        await transaction
          .update(assistantThreads)
          .set({ updatedAt: now })
          .where(eq(assistantThreads.id, input.threadId));

        const [checkpoint] = await transaction
          .insert(checkpoints)
          .values({
            createdAt: now,
            finishedAt: null,
            heartbeatAt: now,
            id: dependencies.generateId(),
            idempotencyKey,
            inputTokens: 0,
            leaseEpoch: 1,
            mode,
            modelCalls: 0,
            outputTokens: 0,
            replyMessageId: null,
            requestHash: input.requestHash,
            resumeToken: input.resumeToken,
            state: input.initialState,
            status: "running",
            step: 0,
            stopReason: null,
            threadId: input.threadId,
            updatedAt: now,
            userId: input.userId,
            userMessageId: userMessage.id,
          })
          .returning();
        if (checkpoint === undefined)
          throw new Error("assistant checkpoint insert failed");

        return { checkpoint, created: true, userMessage };
      })
    ),

  getByIdempotencyKey: async ({ idempotencyKey, userId, threadId }) =>
    runCheckpointQuery("lookup by idempotency key", async () => {
      const [row] = await database
        .select()
        .from(checkpoints)
        .where(
          and(
            eq(checkpoints.idempotencyKey, idempotencyKey),
            eq(checkpoints.userId, userId),
            eq(checkpoints.threadId, threadId)
          )
        )
        .limit(1);
      return row ?? null;
    }),

  getByResumeToken: async ({ resumeToken, userId, threadId }) =>
    runCheckpointQuery("lookup by resume token", async () => {
      const [row] = await database
        .select()
        .from(checkpoints)
        .where(
          and(
            eq(checkpoints.resumeToken, resumeToken),
            eq(checkpoints.userId, userId),
            eq(checkpoints.threadId, threadId)
          )
        )
        .limit(1);
      return row ?? null;
    }),

  getMessagesByIds: async ({ threadId, ids }) =>
    runCheckpointQuery("message lookup", async () => {
      const uniqueIds = [...new Set(ids)].slice(
        0,
        ASSISTANT_CHECKPOINT_MESSAGES_FETCH_MAX
      );
      if (uniqueIds.length === 0) return [];
      return await database
        .select()
        .from(assistantMessages)
        .where(
          and(
            eq(assistantMessages.threadId, threadId),
            inArray(assistantMessages.id, uniqueIds)
          )
        );
    }),

  heartbeat: async ({ id, leaseEpoch }) =>
    runCheckpointQuery("heartbeat", async () => {
      const now = dependencies.now();
      const [updated] = await database
        .update(checkpoints)
        .set({ heartbeatAt: now, updatedAt: now })
        .where(
          and(
            eq(checkpoints.id, id),
            eq(checkpoints.status, "running"),
            eq(checkpoints.leaseEpoch, leaseEpoch)
          )
        )
        .returning({ id: checkpoints.id });
      return updated !== undefined;
    }),

  markFailed: async (input) =>
    runCheckpointQuery("mark failed", async () => {
      const nextStatus = nextAssistantTurnCheckpointState("running", {
        type: "FAIL",
      }) as "failed";
      const now = dependencies.now();
      const [updated] = await database
        .update(checkpoints)
        .set({
          finishedAt: now,
          inputTokens: normalizeAssistantTokens(
            input.inputTokens,
            "inputTokens"
          ),
          modelCalls: normalizeAssistantTokens(input.modelCalls, "modelCalls"),
          outputTokens: normalizeAssistantTokens(
            input.outputTokens,
            "outputTokens"
          ),
          state: input.state,
          status: nextStatus,
          step: input.step,
          stopReason: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(checkpoints.id, input.id),
            eq(checkpoints.status, "running"),
            eq(checkpoints.leaseEpoch, input.leaseEpoch)
          )
        )
        .returning();
      return updated ?? null;
    }),

  saveStep: async (input) =>
    runCheckpointQuery("save step", async () => {
      const now = dependencies.now();
      const [updated] = await database
        .update(checkpoints)
        .set({
          heartbeatAt: now,
          inputTokens: normalizeAssistantTokens(
            input.inputTokens,
            "inputTokens"
          ),
          modelCalls: normalizeAssistantTokens(input.modelCalls, "modelCalls"),
          outputTokens: normalizeAssistantTokens(
            input.outputTokens,
            "outputTokens"
          ),
          state: input.state,
          step: input.step,
          updatedAt: now,
        })
        .where(
          and(
            eq(checkpoints.id, input.id),
            eq(checkpoints.status, "running"),
            eq(checkpoints.leaseEpoch, input.leaseEpoch),
            lt(checkpoints.step, input.step)
          )
        )
        .returning();
      return updated ?? null;
    }),
});
