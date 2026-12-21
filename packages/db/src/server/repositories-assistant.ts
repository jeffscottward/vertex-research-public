// What: Drizzle repository for assistant threads, messages, and usage.
// Used by: packages/db/src/server/repositories.ts.
import { and, desc, eq, sql } from "drizzle-orm";
import {
  assistantMessages,
  assistantThreads,
  assistantUsage,
  type AssistantMessage,
  type AssistantMessageRole,
  type AssistantMode,
  type AssistantThread,
} from "../schema/index.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";
import { type DatabaseExecutor, withTransaction } from "./client.ts";
import {
  AssistantRecordInputError,
  normalizeAssistantContent,
  normalizeAssistantMode,
  normalizeAssistantRole,
  normalizeAssistantThreadTitle,
  normalizeAssistantTokens,
  normalizeAssistantToolTrace,
} from "./assistant-records.ts";
import {
  resolveDependencies,
  clampLimit,
  mapAgentOpsReadError,
  mapAgentOpsMutationError,
} from "./repositories-shared.ts";

// ---------------------------------------------------------------------------
// Research assistant: owner-scoped threads and messages plus the per-user daily model budget ledger.
// Field rules live in assistant-records.ts. reserveRequest admits one model call atomically (the
// conditional upsert either increments requests or returns nothing), so concurrent turns cannot
// overspend the daily request or token budget.

const ASSISTANT_THREADS_DEFAULT_LISTED = 50;

export const ASSISTANT_THREADS_MAX_LISTED = 100;

const ASSISTANT_MESSAGES_DEFAULT_LISTED = 100;

export const ASSISTANT_MESSAGES_MAX_LISTED = 200;

export type AssistantUsageTotals = Readonly<{
  day: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}>;

export type AppendAssistantMessageInput = Readonly<{
  threadId: string;
  role: AssistantMessageRole;
  mode: AssistantMode;
  content: string;
  toolCalls?: unknown;
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
}>;

export type ReserveAssistantRequestInput = Readonly<{
  userId: string;
  day: string;
  maxRequests: number;
  maxTokens: number;
}>;

export type AssistantRepository = Readonly<{
  listThreads: (userId: string, limit?: number) => Promise<AssistantThread[]>;
  createThread: (
    input: Readonly<{ userId: string; title?: string | null }>
  ) => Promise<AssistantThread>;
  // null when the thread does not exist or belongs to another user.
  getThread: (
    input: Readonly<{ id: string; userId: string }>
  ) => Promise<AssistantThread | null>;
  // The most recent messages, oldest first.
  listMessages: (
    threadId: string,
    limit?: number
  ) => Promise<AssistantMessage[]>;
  appendMessage: (
    input: AppendAssistantMessageInput
  ) => Promise<AssistantMessage>;
  usage: (userId: string, day: string) => Promise<AssistantUsageTotals>;
  // Admits one model call: increments requests when under both limits; null when refused.
  reserveRequest: (
    input: ReserveAssistantRequestInput
  ) => Promise<AssistantUsageTotals | null>;
  recordTokens: (
    input: Readonly<{
      userId: string;
      day: string;
      inputTokens: number;
      outputTokens: number;
    }>
  ) => Promise<void>;
}>;

const assistantInput = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof AssistantRecordInputError)
      throw new InvalidRepositoryInputError(error.message);
    throw error;
  }
};

const ASSISTANT_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const requireAssistantDay = (day: string): void => {
  if (!ASSISTANT_DAY_PATTERN.test(day))
    throw new InvalidRepositoryInputError("day must be YYYY-MM-DD");
};

const usageTotals = (
  day: string,
  row:
    | Readonly<{ requests: number; inputTokens: number; outputTokens: number }>
    | undefined
): AssistantUsageTotals => ({
  day,
  requests: row?.requests ?? 0,
  inputTokens: row?.inputTokens ?? 0,
  outputTokens: row?.outputTokens ?? 0,
});

export const createAssistantRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): AssistantRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);

  return {
    listThreads: async (userId, limit) => {
      requireNonBlank(userId, "userId");
      const count = clampLimit(
        limit,
        ASSISTANT_THREADS_DEFAULT_LISTED,
        ASSISTANT_THREADS_MAX_LISTED
      );
      try {
        return await database
          .select()
          .from(assistantThreads)
          .where(eq(assistantThreads.userId, userId))
          .orderBy(desc(assistantThreads.updatedAt), desc(assistantThreads.id))
          .limit(count);
      } catch (error) {
        return mapAgentOpsReadError(error, "assistant threads");
      }
    },

    createThread: async (input) => {
      requireNonBlank(input.userId, "userId");
      const title = assistantInput(() =>
        normalizeAssistantThreadTitle(input.title)
      );
      const timestamp = dependencies.now();
      try {
        const [row] = await database
          .insert(assistantThreads)
          .values({
            id: dependencies.generateId(),
            userId: input.userId,
            title,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();
        if (row === undefined)
          throw new DatabasePersistenceError("assistant thread create");
        return row;
      } catch (error) {
        return mapAgentOpsMutationError(error, "assistant thread");
      }
    },

    getThread: async (input) => {
      requireNonBlank(input.id, "id");
      requireNonBlank(input.userId, "userId");
      try {
        const [row] = await database
          .select()
          .from(assistantThreads)
          .where(
            and(
              eq(assistantThreads.id, input.id),
              eq(assistantThreads.userId, input.userId)
            )
          )
          .limit(1);
        return row ?? null;
      } catch (error) {
        return mapAgentOpsReadError(error, "assistant thread");
      }
    },

    listMessages: async (threadId, limit) => {
      requireNonBlank(threadId, "threadId");
      const count = clampLimit(
        limit,
        ASSISTANT_MESSAGES_DEFAULT_LISTED,
        ASSISTANT_MESSAGES_MAX_LISTED
      );
      try {
        const rows = await database
          .select()
          .from(assistantMessages)
          .where(eq(assistantMessages.threadId, threadId))
          .orderBy(
            desc(assistantMessages.createdAt),
            desc(assistantMessages.id)
          )
          .limit(count);
        return [...rows].reverse();
      } catch (error) {
        return mapAgentOpsReadError(error, "assistant messages");
      }
    },
    appendMessage: async (input) => {
      requireNonBlank(input.threadId, "threadId");
      const fields = assistantInput(() => {
        const role = normalizeAssistantRole(input.role);
        return {
          role,
          mode: normalizeAssistantMode(input.mode),
          content: normalizeAssistantContent(input.content, role),
          toolCalls: normalizeAssistantToolTrace(input.toolCalls),
          inputTokens: normalizeAssistantTokens(
            input.inputTokens,
            "inputTokens"
          ),
          outputTokens: normalizeAssistantTokens(
            input.outputTokens,
            "outputTokens"
          ),
        };
      });
      const model =
        input.model === undefined || input.model === null
          ? null
          : input.model.slice(0, 100);
      const timestamp = dependencies.now();
      try {
        return await withTransaction(database, async (transaction) => {
          const [row] = await transaction
            .insert(assistantMessages)
            .values({
              id: dependencies.generateId(),
              threadId: input.threadId,
              ...fields,
              model,
              createdAt: timestamp,
            })
            .returning();
          if (row === undefined)
            throw new DatabasePersistenceError("assistant message append");
          await transaction
            .update(assistantThreads)
            .set({ updatedAt: timestamp })
            .where(eq(assistantThreads.id, input.threadId));
          return row;
        });
      } catch (error) {
        return mapAgentOpsMutationError(error, "assistant message");
      }
    },

    usage: async (userId, day) => {
      requireNonBlank(userId, "userId");
      requireAssistantDay(day);
      try {
        const [row] = await database
          .select({
            requests: assistantUsage.requests,
            inputTokens: assistantUsage.inputTokens,
            outputTokens: assistantUsage.outputTokens,
          })
          .from(assistantUsage)
          .where(
            and(eq(assistantUsage.userId, userId), eq(assistantUsage.day, day))
          )
          .limit(1);
        return usageTotals(day, row);
      } catch (error) {
        return mapAgentOpsReadError(error, "assistant usage");
      }
    },

    reserveRequest: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireAssistantDay(input.day);
      if (
        !Number.isInteger(input.maxRequests) ||
        input.maxRequests < 1 ||
        !Number.isInteger(input.maxTokens) ||
        input.maxTokens < 1
      ) {
        throw new InvalidRepositoryInputError(
          "budget limits must be positive integers"
        );
      }
      const timestamp = dependencies.now();
      try {
        const [row] = await database
          .insert(assistantUsage)
          .values({
            userId: input.userId,
            day: input.day,
            requests: 1,
            inputTokens: 0,
            outputTokens: 0,
            updatedAt: timestamp,
          })
          .onConflictDoUpdate({
            target: [assistantUsage.userId, assistantUsage.day],
            set: {
              requests: sql`${assistantUsage.requests} + 1`,
              updatedAt: timestamp,
            },
            setWhere: sql`${assistantUsage.requests} < ${input.maxRequests} and ${assistantUsage.inputTokens} + ${assistantUsage.outputTokens} < ${input.maxTokens}`,
          })
          .returning({
            requests: assistantUsage.requests,
            inputTokens: assistantUsage.inputTokens,
            outputTokens: assistantUsage.outputTokens,
          });
        return row === undefined ? null : usageTotals(input.day, row);
      } catch (error) {
        return mapAgentOpsMutationError(error, "assistant usage");
      }
    },

    recordTokens: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireAssistantDay(input.day);
      const inputTokens = assistantInput(() =>
        normalizeAssistantTokens(input.inputTokens, "inputTokens")
      );
      const outputTokens = assistantInput(() =>
        normalizeAssistantTokens(input.outputTokens, "outputTokens")
      );
      if (inputTokens === 0 && outputTokens === 0) return;
      try {
        await database
          .update(assistantUsage)
          .set({
            inputTokens: sql`${assistantUsage.inputTokens} + ${inputTokens}`,
            outputTokens: sql`${assistantUsage.outputTokens} + ${outputTokens}`,
            updatedAt: dependencies.now(),
          })
          .where(
            and(
              eq(assistantUsage.userId, input.userId),
              eq(assistantUsage.day, input.day)
            )
          );
        return;
      } catch (error) {
        return mapAgentOpsMutationError(error, "assistant usage");
      }
    },
  };
};
