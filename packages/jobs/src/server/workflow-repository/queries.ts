import type { DatabaseExecutor } from "@darkfactory/db/server";
import { and as andWhere, desc, eq, lt, or as orWhere } from "drizzle-orm";
import {
  WORKFLOW_STATES,
  type WorkflowState,
  workflowEvidence,
  workflowMessages,
  workflowRuns,
} from "../../schema/workflow.ts";
import type {
  WorkflowProjection,
  WorkflowRecordPageOptions,
  WorkflowRepository,
} from "../workflow-repository.ts";
import {
  boundedInteger,
  decodeWorkflowRecordCursor,
  decodeWorkflowRunsCursor,
  recordPage,
  requireNonBlank,
} from "./codec.ts";
import { WorkflowPersistenceInputError } from "./errors.ts";
import { readProjection, readProjections } from "./projection.ts";

export const createWorkflowQueryMethods = (
  database: DatabaseExecutor
): Pick<
  WorkflowRepository,
  | "findProjectionByOwner"
  | "listProjectionsByOwner"
  | "listEvidenceByOwner"
  | "findEvidenceByOwner"
  | "listMessagesByOwner"
  | "listRunsByOwner"
> => ({
  findEvidenceByOwner: async (id: string, runId: string, ownerId: string) => {
    requireNonBlank(id, "evidence.id");
    requireNonBlank(runId, "runId");
    requireNonBlank(ownerId, "ownerId");
    const [row] = await database
      .select({ evidence: workflowEvidence })
      .from(workflowEvidence)
      .innerJoin(
        workflowRuns,
        andWhere(
          eq(workflowRuns.id, workflowEvidence.runId),
          eq(workflowRuns.ownerId, ownerId)
        )
      )
      .where(
        andWhere(eq(workflowEvidence.id, id), eq(workflowEvidence.runId, runId))
      )
      .limit(1);
    return row?.evidence ?? null;
  },
  findProjectionByOwner: async (runId: string, ownerId: string) => {
    requireNonBlank(runId, "runId");
    requireNonBlank(ownerId, "ownerId");
    return await database.transaction(
      (transaction) => readProjection(transaction, runId, ownerId),
      { accessMode: "read only", isolationLevel: "repeatable read" }
    );
  },
  listEvidenceByOwner: async (
    runId: string,
    ownerId: string,
    listOptions: WorkflowRecordPageOptions = {}
  ) => {
    requireNonBlank(runId, "runId");
    requireNonBlank(ownerId, "ownerId");
    const limit = boundedInteger(listOptions.limit ?? 100, 1, 100, "limit");
    const cursor =
      listOptions.cursor === undefined
        ? undefined
        : decodeWorkflowRecordCursor(listOptions.cursor);
    if (
      cursor !== undefined &&
      (cursor.kind !== "evidence" || cursor.runId !== runId)
    ) {
      throw new WorkflowPersistenceInputError(
        "workflow record cursor does not match the requested evidence"
      );
    }
    const cursorCondition =
      cursor === undefined
        ? undefined
        : orWhere(
            lt(workflowEvidence.createdAt, cursor.createdAt),
            andWhere(
              eq(workflowEvidence.createdAt, cursor.createdAt),
              lt(workflowEvidence.id, cursor.id)
            )
          );
    const rows = await database
      .select({ evidence: workflowEvidence })
      .from(workflowEvidence)
      .innerJoin(
        workflowRuns,
        andWhere(
          eq(workflowRuns.id, workflowEvidence.runId),
          eq(workflowRuns.ownerId, ownerId)
        )
      )
      .where(
        cursorCondition === undefined
          ? eq(workflowEvidence.runId, runId)
          : andWhere(eq(workflowEvidence.runId, runId), cursorCondition)
      )
      .orderBy(desc(workflowEvidence.createdAt), desc(workflowEvidence.id))
      .limit(limit + 1);
    return recordPage(
      rows.map(({ evidence }) => evidence),
      limit,
      "evidence",
      runId
    );
  },
  listMessagesByOwner: async (
    runId: string,
    ownerId: string,
    listOptions: WorkflowRecordPageOptions = {}
  ) => {
    requireNonBlank(runId, "runId");
    requireNonBlank(ownerId, "ownerId");
    const limit = boundedInteger(listOptions.limit ?? 100, 1, 100, "limit");
    const cursor =
      listOptions.cursor === undefined
        ? undefined
        : decodeWorkflowRecordCursor(listOptions.cursor);
    if (
      cursor !== undefined &&
      (cursor.kind !== "message" || cursor.runId !== runId)
    ) {
      throw new WorkflowPersistenceInputError(
        "workflow record cursor does not match the requested messages"
      );
    }
    const cursorCondition =
      cursor === undefined
        ? undefined
        : orWhere(
            lt(workflowMessages.createdAt, cursor.createdAt),
            andWhere(
              eq(workflowMessages.createdAt, cursor.createdAt),
              lt(workflowMessages.id, cursor.id)
            )
          );
    const rows = await database
      .select({ message: workflowMessages })
      .from(workflowMessages)
      .innerJoin(
        workflowRuns,
        andWhere(
          eq(workflowRuns.id, workflowMessages.runId),
          eq(workflowRuns.ownerId, ownerId)
        )
      )
      .where(
        cursorCondition === undefined
          ? eq(workflowMessages.runId, runId)
          : andWhere(eq(workflowMessages.runId, runId), cursorCondition)
      )
      .orderBy(desc(workflowMessages.createdAt), desc(workflowMessages.id))
      .limit(limit + 1);
    return recordPage(
      rows.map(({ message }) => message),
      limit,
      "message",
      runId
    );
  },
  listProjectionsByOwner: async (
    ownerId: string,
    runIds: readonly string[]
  ): Promise<readonly WorkflowProjection[]> => {
    requireNonBlank(ownerId, "ownerId");
    if (runIds.length === 0) return Object.freeze([]);
    boundedInteger(runIds.length, 1, 100, "runIds.length");
    for (const runId of runIds) requireNonBlank(runId, "runId");
    return await database.transaction(
      (transaction) => readProjections(transaction, ownerId, runIds),
      { accessMode: "read only", isolationLevel: "repeatable read" }
    );
  },
  listRunsByOwner: async (
    ownerId: string,
    listOptions: Readonly<{
      limit?: number;
      cursor?: string;
      state?: WorkflowState;
    }> = {}
  ) => {
    requireNonBlank(ownerId, "ownerId");
    const limit = boundedInteger(listOptions.limit ?? 50, 1, 101, "limit");
    if (
      listOptions.state !== undefined &&
      !(WORKFLOW_STATES as readonly string[]).includes(listOptions.state)
    ) {
      throw new WorkflowPersistenceInputError("state is invalid");
    }
    const ownerAndState =
      listOptions.state === undefined
        ? eq(workflowRuns.ownerId, ownerId)
        : andWhere(
            eq(workflowRuns.ownerId, ownerId),
            eq(workflowRuns.state, listOptions.state)
          );
    const cursor =
      listOptions.cursor === undefined
        ? undefined
        : decodeWorkflowRunsCursor(listOptions.cursor);
    if (cursor !== undefined && cursor.state !== listOptions.state) {
      throw new WorkflowPersistenceInputError(
        "workflow run cursor does not match the requested state"
      );
    }
    if (cursor !== undefined) {
      const [knownCursor] = await database
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(
          andWhere(
            eq(workflowRuns.ownerId, ownerId),
            eq(workflowRuns.id, cursor.id)
          )
        )
        .limit(1);
      if (knownCursor === undefined) {
        throw new WorkflowPersistenceInputError(
          "workflow run cursor is invalid"
        );
      }
    }
    const cursorCondition =
      cursor === undefined
        ? undefined
        : orWhere(
            lt(workflowRuns.updatedAt, cursor.updatedAt),
            andWhere(
              eq(workflowRuns.updatedAt, cursor.updatedAt),
              lt(workflowRuns.id, cursor.id)
            )
          );
    return database
      .select()
      .from(workflowRuns)
      .where(
        cursorCondition === undefined
          ? ownerAndState
          : andWhere(ownerAndState, cursorCondition)
      )
      .orderBy(desc(workflowRuns.updatedAt), desc(workflowRuns.id))
      .limit(limit);
  },
});
