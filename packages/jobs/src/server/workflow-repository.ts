import type { JsonValue, OutboxEvent } from "@darkfactory/db/schema";
import type { DatabaseExecutor } from "@darkfactory/db/server";
import type {
  WORKFLOW_EVENT_VERSION,
  WORKFLOW_MACHINE_ID,
  WORKFLOW_MACHINE_VERSION,
  WorkflowApproval,
  WorkflowEvidence,
  WorkflowJournalEntry,
  WorkflowMessage,
  WorkflowPersistedEvent,
  WorkflowRun,
  WorkflowSnapshot,
  WorkflowSnapshotContext,
  WorkflowState,
} from "../schema/workflow.ts";
import {
  canonicalWorkflowJson as canonicalWorkflowJsonImpl,
  decodeWorkflowRunsCursor as decodeWorkflowRunsCursorImpl,
  encodeWorkflowRunsCursor as encodeWorkflowRunsCursorImpl,
  hashWorkflowJournalEntryV1 as hashWorkflowJournalEntryV1Impl,
  resolveOptions,
} from "./workflow-repository/codec.ts";
import { createWorkflowEffectMethods } from "./workflow-repository/effects.ts";
import {
  MAX_ACTIVE_WORKFLOW_RUNS_GLOBAL as MAX_ACTIVE_WORKFLOW_RUNS_GLOBAL_IMPL,
  MAX_ACTIVE_WORKFLOW_RUNS_PER_OWNER as MAX_ACTIVE_WORKFLOW_RUNS_PER_OWNER_IMPL,
  MAX_WORKFLOW_MESSAGES_PER_RUN as MAX_WORKFLOW_MESSAGES_PER_RUN_IMPL,
  MAX_WORKFLOW_RUN_SUBMISSIONS_PER_OWNER as MAX_WORKFLOW_RUN_SUBMISSIONS_PER_OWNER_IMPL,
  StaleWorkflowApprovalError as StaleWorkflowApprovalErrorClass,
  WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS as WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS_IMPL,
  WorkflowConcurrencyError as WorkflowConcurrencyErrorClass,
  WorkflowMessageCapacityError as WorkflowMessageCapacityErrorClass,
  WorkflowPersistenceInputError as WorkflowPersistenceInputErrorClass,
  WorkflowProjectionIntegrityError as WorkflowProjectionIntegrityErrorClass,
  WorkflowRunCapacityError as WorkflowRunCapacityErrorClass,
  WorkflowRunNotFoundError as WorkflowRunNotFoundErrorClass,
  WorkflowRunSubmissionRateError as WorkflowRunSubmissionRateErrorClass,
  WorkflowRunTerminalError as WorkflowRunTerminalErrorClass,
} from "./workflow-repository/errors.ts";
import { createWorkflowQueryMethods } from "./workflow-repository/queries.ts";
import { createWorkflowResourceMethods } from "./workflow-repository/resources.ts";
import { createWorkflowRunMethods } from "./workflow-repository/runs.ts";

export const MAX_ACTIVE_WORKFLOW_RUNS_PER_OWNER =
  MAX_ACTIVE_WORKFLOW_RUNS_PER_OWNER_IMPL;
export const MAX_ACTIVE_WORKFLOW_RUNS_GLOBAL =
  MAX_ACTIVE_WORKFLOW_RUNS_GLOBAL_IMPL;
export const WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS =
  WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS_IMPL;
export const MAX_WORKFLOW_RUN_SUBMISSIONS_PER_OWNER =
  MAX_WORKFLOW_RUN_SUBMISSIONS_PER_OWNER_IMPL;
export const MAX_WORKFLOW_MESSAGES_PER_RUN = MAX_WORKFLOW_MESSAGES_PER_RUN_IMPL;

export type WorkflowPersistenceInputError = WorkflowPersistenceInputErrorClass;
export const WorkflowPersistenceInputError = WorkflowPersistenceInputErrorClass;
export type WorkflowRunNotFoundError = WorkflowRunNotFoundErrorClass;
export const WorkflowRunNotFoundError = WorkflowRunNotFoundErrorClass;
export type WorkflowRunCapacityError = WorkflowRunCapacityErrorClass;
export const WorkflowRunCapacityError = WorkflowRunCapacityErrorClass;
export type WorkflowRunSubmissionRateError =
  WorkflowRunSubmissionRateErrorClass;
export const WorkflowRunSubmissionRateError =
  WorkflowRunSubmissionRateErrorClass;
export type WorkflowConcurrencyError = WorkflowConcurrencyErrorClass;
export const WorkflowConcurrencyError = WorkflowConcurrencyErrorClass;
export type WorkflowRunTerminalError = WorkflowRunTerminalErrorClass;
export const WorkflowRunTerminalError = WorkflowRunTerminalErrorClass;
export type WorkflowMessageCapacityError = WorkflowMessageCapacityErrorClass;
export const WorkflowMessageCapacityError = WorkflowMessageCapacityErrorClass;
export type WorkflowProjectionIntegrityError =
  WorkflowProjectionIntegrityErrorClass;
export const WorkflowProjectionIntegrityError =
  WorkflowProjectionIntegrityErrorClass;
export type StaleWorkflowApprovalError = StaleWorkflowApprovalErrorClass;
export const StaleWorkflowApprovalError = StaleWorkflowApprovalErrorClass;

export const encodeWorkflowRunsCursor = encodeWorkflowRunsCursorImpl;
export const decodeWorkflowRunsCursor = decodeWorkflowRunsCursorImpl;
export const canonicalWorkflowJson = canonicalWorkflowJsonImpl;
export const hashWorkflowJournalEntryV1 = hashWorkflowJournalEntryV1Impl;

export type WorkflowRepositoryOptions = Readonly<{
  now?: () => Date;
  generateId?: () => string;
}>;

export type WorkflowRunsCursorKey = Readonly<{
  id: string;
  updatedAt: Date;
  state?: WorkflowState;
}>;

export type WorkflowRecordPageOptions = Readonly<{
  limit?: number;
  cursor?: string;
}>;

export type WorkflowRecordPage<Item> = Readonly<{
  items: readonly Item[];
  nextCursor: string | null;
}>;

export type ResolvedOptions = Readonly<{
  now: () => Date;
  generateId: () => string;
}>;

export type JsonObject = Readonly<Record<string, JsonValue>>;
export type QueryRows<Row> = Readonly<{ rows: Row[] }>;

export type PersistedWorkflowEvent = WorkflowPersistedEvent &
  Readonly<{
    type: string;
    eventId: string;
    eventVersion: 1;
    machineVersion: 1;
    occurredAt: string;
  }>;

export type PersistedWorkflowSnapshot = Readonly<{
  machineId: typeof WORKFLOW_MACHINE_ID;
  machineVersion: typeof WORKFLOW_MACHINE_VERSION;
  state: WorkflowState;
  sequence: number;
  journalHeadHash: string;
  context: WorkflowSnapshotContext;
  effectHash?: string | null;
  effectScope?: string | null;
}>;

export type WorkflowEffectInput = Readonly<{
  id?: string;
  handler: string;
  idempotencyKey: string;
  eventType: string;
  payload: JsonObject;
  availableAt?: Date;
}>;

export type CreateWorkflowRunInput = Readonly<{
  id?: string;
  ownerId: string;
  event: PersistedWorkflowEvent;
  snapshot: PersistedWorkflowSnapshot;
  effects?: readonly WorkflowEffectInput[];
}>;

export type AppendWorkflowInput = Readonly<{
  runId: string;
  ownerId: string;
  expectedSequence: number;
  expectedHeadHash: string;
  event: PersistedWorkflowEvent;
  snapshot: PersistedWorkflowSnapshot;
  effects?: readonly WorkflowEffectInput[];
}>;

export type WorkflowProjection = Readonly<{
  run: WorkflowRun;
  snapshot: WorkflowSnapshot;
  journal: readonly WorkflowJournalEntry[];
}>;

export type WorkflowAppendResult = Readonly<{
  duplicate: boolean;
  projection: WorkflowProjection;
}>;

export type CreateWorkflowApprovalInput = Readonly<{
  id?: string;
  runId: string;
  ownerId: string;
  machineId: typeof WORKFLOW_MACHINE_ID;
  machineVersion: typeof WORKFLOW_MACHINE_VERSION;
  eventVersion: typeof WORKFLOW_EVENT_VERSION;
  snapshotSequence: number;
  journalHeadHash: string;
  effectHash: string;
  effectScope: string;
}>;

export type DecideWorkflowApprovalInput = Readonly<{
  id: string;
  runId: string;
  ownerId: string;
  decidedBy: string;
  decision: "granted" | "rejected";
  reason?: string | null;
}>;
export type DecideWorkflowApprovalAndAppendInput = Readonly<{
  approval: DecideWorkflowApprovalInput;
  append: AppendWorkflowInput;
}>;

export type AddWorkflowEvidenceInput = Readonly<{
  id?: string;
  runId: string;
  ownerId: string;
  kind: string;
  summary: string;
  data: JsonObject;
}>;
export type AddWorkflowEvidenceWithIdInput = AddWorkflowEvidenceInput &
  Readonly<{ id: string }>;

export type AddWorkflowMessageInput = Readonly<{
  idempotencyKey: string;
  runId: string;
  ownerId: string;
  authorId: string | null;
  content: string;
}>;
export type AddWorkflowMessageAndAppendInput = AddWorkflowMessageInput &
  Readonly<{
    id: string;
    event: PersistedWorkflowEvent;
    append: AppendWorkflowInput | null;
  }>;
export type WorkflowMessageAppendResult = Readonly<{
  duplicate: boolean;
  message: WorkflowMessage;
  projection: WorkflowProjection;
}>;
export type CreateWorkflowApprovalWithIdInput = CreateWorkflowApprovalInput &
  Readonly<{ id: string }>;

export type ClaimDueWorkflowEffectsInput = Readonly<{
  handler: string;
  leaseOwner: string;
  limit?: number;
  leaseMilliseconds?: number;
}>;

export type WorkflowEffectLeaseInput = Readonly<{
  id: string;
  leaseOwner: string;
  fence: number;
}>;

export type HeartbeatWorkflowEffectInput = WorkflowEffectLeaseInput &
  Readonly<{ leaseMilliseconds?: number }>;

export type FailWorkflowEffectInput = WorkflowEffectLeaseInput &
  Readonly<{
    error: string;
    retryAt: Date;
  }>;

export type FinalizeWorkflowEffectInput = WorkflowEffectLeaseInput &
  Readonly<{
    ownerId: string;
    append: AppendWorkflowInput;
    evidence: AddWorkflowEvidenceWithIdInput;
    approval?: CreateWorkflowApprovalWithIdInput;
    terminal: "completed" | "dead";
    error?: string;
  }>;

export type WorkflowEffectFinalizationResult =
  | Readonly<{
      status: "applied" | "already-applied";
      projection: WorkflowProjection;
    }>
  | Readonly<{ status: "stale"; projection: null }>;

export type ClaimWorkflowRetainedResourcesInput = Readonly<{
  leaseOwner: string;
  limit?: number;
  leaseMilliseconds?: number;
}>;

export type WorkflowRetainedResourceClaim = Readonly<{
  runId: string;
  ownerId: string;
  evidenceId: string;
  evidenceData: JsonObject;
  leaseOwner: string;
  fence: number;
}>;

export type WorkflowRetainedResourceLeaseInput = Readonly<{
  runId: string;
  leaseOwner: string;
  fence: number;
}>;

export type HeartbeatWorkflowRetainedResourceInput =
  WorkflowRetainedResourceLeaseInput & Readonly<{ leaseMilliseconds?: number }>;

export type ReleaseWorkflowRetainedResourceInput =
  WorkflowRetainedResourceLeaseInput & Readonly<{ retryAt?: Date }>;

export type FailWorkflowRetainedResourceInput =
  WorkflowRetainedResourceLeaseInput & Readonly<{ error: string }>;

export interface WorkflowRepository {
  readonly addEvidence: (
    input: AddWorkflowEvidenceInput
  ) => Promise<WorkflowEvidence>;
  readonly addMessageAndAppend: (
    input: AddWorkflowMessageAndAppendInput
  ) => Promise<WorkflowMessageAppendResult>;
  readonly append: (
    input: AppendWorkflowInput
  ) => Promise<WorkflowAppendResult>;
  readonly claimDueEffects: (
    input: ClaimDueWorkflowEffectsInput
  ) => Promise<readonly OutboxEvent[]>;
  readonly claimRetainedResources: (
    input: ClaimWorkflowRetainedResourcesInput
  ) => Promise<readonly WorkflowRetainedResourceClaim[]>;
  readonly completeRetainedResource: (
    input: WorkflowRetainedResourceLeaseInput
  ) => Promise<boolean>;
  readonly createApproval: (
    input: CreateWorkflowApprovalInput
  ) => Promise<WorkflowApproval>;
  readonly createRun: (
    input: CreateWorkflowRunInput
  ) => Promise<WorkflowProjection>;
  readonly decideApprovalAndAppend: (
    input: DecideWorkflowApprovalAndAppendInput
  ) => Promise<WorkflowAppendResult>;
  readonly failEffect: (input: FailWorkflowEffectInput) => Promise<boolean>;
  readonly failRetainedResource: (
    input: FailWorkflowRetainedResourceInput
  ) => Promise<boolean>;
  readonly finalizeEffect: (
    input: FinalizeWorkflowEffectInput
  ) => Promise<WorkflowEffectFinalizationResult>;
  readonly findEvidenceByOwner: (
    id: string,
    runId: string,
    ownerId: string
  ) => Promise<WorkflowEvidence | null>;
  readonly findProjectionByOwner: (
    runId: string,
    ownerId: string
  ) => Promise<WorkflowProjection | null>;
  readonly heartbeatEffect: (
    input: HeartbeatWorkflowEffectInput
  ) => Promise<boolean>;
  readonly heartbeatRetainedResource: (
    input: HeartbeatWorkflowRetainedResourceInput
  ) => Promise<boolean>;
  readonly listEvidenceByOwner: (
    runId: string,
    ownerId: string,
    options?: WorkflowRecordPageOptions
  ) => Promise<WorkflowRecordPage<WorkflowEvidence>>;
  readonly listMessagesByOwner: (
    runId: string,
    ownerId: string,
    options?: WorkflowRecordPageOptions
  ) => Promise<WorkflowRecordPage<WorkflowMessage>>;
  readonly listProjectionsByOwner: (
    ownerId: string,
    runIds: readonly string[]
  ) => Promise<readonly WorkflowProjection[]>;
  readonly listRunsByOwner: (
    ownerId: string,
    options?: Readonly<{
      limit?: number;
      cursor?: string;
      state?: WorkflowState;
    }>
  ) => Promise<readonly WorkflowRun[]>;
  readonly releaseRetainedResource: (
    input: ReleaseWorkflowRetainedResourceInput
  ) => Promise<boolean>;
}

export const createWorkflowRepository = (
  database: DatabaseExecutor,
  repositoryOptions: WorkflowRepositoryOptions = {}
): WorkflowRepository => {
  const options = resolveOptions(repositoryOptions);
  return Object.freeze({
    ...createWorkflowRunMethods(database, options),
    ...createWorkflowQueryMethods(database),
    ...createWorkflowEffectMethods(database, options),
    ...createWorkflowResourceMethods(database),
  });
};
