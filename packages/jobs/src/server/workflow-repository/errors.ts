export const HASH_PATTERN = /^[0-9a-f]{64}$/;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
export const MAX_REDACTION_DEPTH = 32;
export const MAX_EVENT_BYTES = 48 * 1024;
export const MAX_SNAPSHOT_BYTES = 48 * 1024;
export const MAX_EFFECT_BYTES = 48 * 1024;
export const MAX_EVIDENCE_BYTES = 48 * 1024;
export const MAX_SUMMARY_BYTES = 4 * 1024;
export const MAX_MESSAGE_BYTES = 8 * 1024;
export const MAX_IDEMPOTENCY_KEY_BYTES = 128;
export const MAX_ERROR_BYTES = 4 * 1024;
export const DEFAULT_LEASE_MILLISECONDS = 30_000;
export const DEFAULT_CLAIM_LIMIT = 10;
export const MAX_CLAIM_LIMIT = 100;
export const MAX_LEASE_MILLISECONDS = 5 * 60_000;
export const WORKFLOW_CAPACITY_GLOBAL_LOCK_CLASS = 1_464_210_001;
export const WORKFLOW_CAPACITY_OWNER_LOCK_CLASS = 1_464_210_002;

export const MAX_ACTIVE_WORKFLOW_RUNS_PER_OWNER = 20;
export const MAX_ACTIVE_WORKFLOW_RUNS_GLOBAL = 200;

export const WORKFLOW_RUN_SUBMISSION_WINDOW_SECONDS = 60 * 60;
export const MAX_WORKFLOW_RUN_SUBMISSIONS_PER_OWNER = 20;

export const MAX_WORKFLOW_MESSAGES_PER_RUN = 100;

export class WorkflowPersistenceInputError extends Error {
  readonly workflowErrorCode = "PERSISTENCE_INPUT" as const;
  constructor(message: string) {
    super(`Invalid workflow persistence input: ${message}`);
    this.name = "WorkflowPersistenceInputError";
  }
}

export class WorkflowRunNotFoundError extends Error {
  readonly workflowErrorCode = "RUN_NOT_FOUND" as const;
  constructor() {
    super("Workflow run was not found for this owner");
    this.name = "WorkflowRunNotFoundError";
  }
}

export class WorkflowRunCapacityError extends Error {
  readonly workflowErrorCode = "RUN_CAPACITY" as const;
  constructor() {
    super("Workflow run admission is temporarily unavailable");
    this.name = "WorkflowRunCapacityError";
  }
}

export class WorkflowRunSubmissionRateError extends Error {
  readonly workflowErrorCode = "RUN_SUBMISSION_RATE" as const;
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("Workflow run submission is temporarily limited; retry later");
    this.name = "WorkflowRunSubmissionRateError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class WorkflowConcurrencyError extends Error {
  readonly workflowErrorCode = "CONCURRENCY" as const;
  constructor() {
    super("Workflow run changed before the event could be appended");
    this.name = "WorkflowConcurrencyError";
  }
}

export class WorkflowRunTerminalError extends Error {
  readonly workflowErrorCode = "RUN_TERMINAL" as const;
  readonly state: "completed" | "cancelled";

  constructor(state: "completed" | "cancelled") {
    super(`Workflow run is ${state} and cannot accept operator messages`);
    this.name = "WorkflowRunTerminalError";
    this.state = state;
  }
}

export class WorkflowMessageCapacityError extends Error {
  readonly workflowErrorCode = "MESSAGE_CAPACITY" as const;
  constructor() {
    super("Workflow run has reached the operator message limit");
    this.name = "WorkflowMessageCapacityError";
  }
}

export class WorkflowProjectionIntegrityError extends Error {
  readonly workflowErrorCode = "PROJECTION_INTEGRITY" as const;
  constructor(message: string) {
    super(`Workflow projection integrity check failed: ${message}`);
    this.name = "WorkflowProjectionIntegrityError";
  }
}

export class StaleWorkflowApprovalError extends Error {
  readonly workflowErrorCode = "STALE_APPROVAL" as const;
  constructor() {
    super("Workflow approval no longer matches the current projection");
    this.name = "StaleWorkflowApprovalError";
  }
}
