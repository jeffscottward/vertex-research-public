import { createHash } from "node:crypto";
import type { JsonValue, OutboxEvent } from "@darkfactory/db/schema";
import { redact } from "@darkfactory/observability/redaction";
import type { WorkflowSnapshotContext } from "../../schema/workflow.ts";
import {
  WORKFLOW_EVENT_VERSION,
  WORKFLOW_MACHINE_ID,
  WORKFLOW_MACHINE_VERSION,
  WORKFLOW_STATES,
  type WorkflowState,
} from "../../schema/workflow.ts";
import { isWorkflowError } from "../workflow-error.ts";
import type {
  AddWorkflowEvidenceInput,
  AppendWorkflowInput,
  JsonObject,
  PersistedWorkflowEvent,
  PersistedWorkflowSnapshot,
  ResolvedOptions,
  WorkflowRecordPage,
  WorkflowRepositoryOptions,
  WorkflowRunsCursorKey,
} from "../workflow-repository.ts";
import {
  DEFAULT_LEASE_MILLISECONDS,
  HASH_PATTERN,
  MAX_EVENT_BYTES,
  MAX_LEASE_MILLISECONDS,
  MAX_REDACTION_DEPTH,
  MAX_SNAPSHOT_BYTES,
  WorkflowPersistenceInputError,
  WorkflowProjectionIntegrityError,
} from "./errors.ts";

export const requireNonBlank = (value: string, field: string): void => {
  if (value.trim().length === 0) {
    throw new WorkflowPersistenceInputError(`${field} must not be blank`);
  }
};

export const requireHash = (value: string, field: string): void => {
  if (!HASH_PATTERN.test(value)) {
    throw new WorkflowPersistenceInputError(
      `${field} must be a lowercase SHA-256 hash`
    );
  }
};

export const boundedInteger = (
  value: number,
  minimum: number,
  maximum: number,
  field: string
): number => {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new WorkflowPersistenceInputError(
      `${field} must be an integer between ${minimum} and ${maximum}`
    );
  }
  return value;
};

export const databaseNonNegativeInteger = (
  value: unknown,
  integrityMessage: string
): number => {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(?:0|[1-9]\d*)$/u.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new WorkflowProjectionIntegrityError(integrityMessage);
  }
  return parsed;
};

export const toBase64Url = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");
};

export const fromBase64Url = (value: string): string => {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
  const standard = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0))
    );
  } catch {
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
};

export const encodeWorkflowRunsCursor = (
  key: WorkflowRunsCursorKey
): string => {
  requireNonBlank(key.id, "cursor.id");
  if (
    !Number.isFinite(key.updatedAt.getTime()) ||
    (key.state !== undefined &&
      !(WORKFLOW_STATES as readonly string[]).includes(key.state))
  ) {
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
  const encoded = toBase64Url(
    JSON.stringify({
      id: key.id,
      state: key.state ?? null,
      updatedAt: key.updatedAt.toISOString(),
      v: 1,
    })
  );
  if (encoded.length > 256) {
    throw new WorkflowPersistenceInputError("workflow run cursor is too long");
  }
  return encoded;
};

export const decodeWorkflowRunsCursor = (
  cursor: string
): WorkflowRunsCursorKey => {
  requireNonBlank(cursor, "cursor");
  if (cursor.length > 256) {
    throw new WorkflowPersistenceInputError("workflow run cursor is too long");
  }
  let value: unknown;
  try {
    value = JSON.parse(fromBase64Url(cursor));
  } catch (error) {
    if (isWorkflowError(error, "PERSISTENCE_INPUT")) throw error;
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(",") !== "id,state,updatedAt,v" ||
    record["v"] !== 1 ||
    typeof record["id"] !== "string" ||
    record["id"].trim().length === 0 ||
    typeof record["updatedAt"] !== "string" ||
    !(
      record["state"] === null ||
      (WORKFLOW_STATES as readonly unknown[]).includes(record["state"])
    )
  ) {
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
  const updatedAt = new Date(record["updatedAt"]);
  if (
    !Number.isFinite(updatedAt.getTime()) ||
    updatedAt.toISOString() !== record["updatedAt"]
  ) {
    throw new WorkflowPersistenceInputError("workflow run cursor is invalid");
  }
  return {
    id: record["id"],
    updatedAt,
    ...(record["state"] === null
      ? {}
      : { state: record["state"] as WorkflowState }),
  };
};

export type WorkflowRecordCursorKind = "evidence" | "message";

export type WorkflowRecordCursorKey = Readonly<{
  kind: WorkflowRecordCursorKind;
  runId: string;
  id: string;
  createdAt: Date;
}>;

export const encodeWorkflowRecordCursor = (
  key: WorkflowRecordCursorKey
): string => {
  const encoded = toBase64Url(
    JSON.stringify({
      createdAt: key.createdAt.toISOString(),
      id: key.id,
      kind: key.kind,
      runId: key.runId,
      v: 1,
    })
  );
  if (encoded.length > 256) {
    throw new WorkflowPersistenceInputError(
      "workflow record cursor is too long"
    );
  }
  return encoded;
};

export const decodeWorkflowRecordCursor = (
  cursor: string
): WorkflowRecordCursorKey => {
  requireNonBlank(cursor, "cursor");
  if (cursor.length > 256) {
    throw new WorkflowPersistenceInputError(
      "workflow record cursor is too long"
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(fromBase64Url(cursor));
  } catch {
    throw new WorkflowPersistenceInputError(
      "workflow record cursor is invalid"
    );
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WorkflowPersistenceInputError(
      "workflow record cursor is invalid"
    );
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(",") !== "createdAt,id,kind,runId,v" ||
    record["v"] !== 1 ||
    !(record["kind"] === "evidence" || record["kind"] === "message") ||
    typeof record["runId"] !== "string" ||
    record["runId"].trim().length === 0 ||
    typeof record["id"] !== "string" ||
    record["id"].trim().length === 0 ||
    typeof record["createdAt"] !== "string"
  ) {
    throw new WorkflowPersistenceInputError(
      "workflow record cursor is invalid"
    );
  }
  const createdAt = new Date(record["createdAt"]);
  if (
    !Number.isFinite(createdAt.getTime()) ||
    createdAt.toISOString() !== record["createdAt"]
  ) {
    throw new WorkflowPersistenceInputError(
      "workflow record cursor is invalid"
    );
  }
  return {
    createdAt,
    id: record["id"],
    kind: record["kind"],
    runId: record["runId"],
  };
};

export const recordPage = <
  Item extends Readonly<{ id: string; createdAt: Date }>,
>(
  rows: readonly Item[],
  limit: number,
  kind: WorkflowRecordCursorKind,
  runId: string
): WorkflowRecordPage<Item> => {
  const items = Object.freeze(rows.slice(0, limit));
  const last = items.at(-1);
  return Object.freeze({
    items,
    nextCursor:
      rows.length > limit && last !== undefined
        ? encodeWorkflowRecordCursor({
            createdAt: last.createdAt,
            id: last.id,
            kind,
            runId,
          })
        : null,
  });
};

export const canonicalize = (
  value: unknown,
  ancestors: Set<object>
): JsonValue => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new WorkflowPersistenceInputError("JSON numbers must be finite");
    }
    return value;
  }
  if (typeof value !== "object" || value === null) {
    throw new WorkflowPersistenceInputError("values must be strict JSON");
  }
  if (ancestors.has(value)) {
    throw new WorkflowPersistenceInputError("JSON values must not be cyclic");
  }

  if (Array.isArray(value)) {
    ancestors.add(value);
    const normalized = value.map((entry) => canonicalize(entry, ancestors));
    ancestors.delete(value);
    return normalized;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new WorkflowPersistenceInputError(
      "JSON objects must be plain objects"
    );
  }
  ancestors.add(value);
  const normalized: Record<string, JsonValue> = {};
  for (const key of Object.keys(value).sort()) {
    normalized[key] = canonicalize(
      (value as Record<string, unknown>)[key],
      ancestors
    );
  }
  ancestors.delete(value);
  return normalized;
};

export const canonicalWorkflowJson = (value: unknown): string => {
  return JSON.stringify(canonicalize(value, new Set()));
};

export const hashWorkflowJournalEntryV1 = (
  input: Readonly<{
    sequence: number;
    previousHash: string;
    event: PersistedWorkflowEvent;
  }>
): string => {
  requireHash(input.previousHash, "previousHash");
  boundedInteger(input.sequence, 1, Number.MAX_SAFE_INTEGER, "sequence");
  return createHash("sha256")
    .update(
      canonicalWorkflowJson({
        event: input.event,
        machineId: WORKFLOW_MACHINE_ID,
        machineVersion: WORKFLOW_MACHINE_VERSION,
        previousHash: input.previousHash,
        sequence: input.sequence,
      })
    )
    .digest("hex");
};

export const byteLength = (value: string): number =>
  new TextEncoder().encode(value).byteLength;

export const isJsonObject = (value: JsonValue): value is JsonObject => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

export const requireBoundedJsonObject = (
  value: unknown,
  maximumBytes: number,
  field: string
): JsonObject => {
  const normalized = canonicalize(value, new Set());
  if (!isJsonObject(normalized)) {
    throw new WorkflowPersistenceInputError(`${field} must be a JSON object`);
  }
  if (byteLength(JSON.stringify(normalized)) > maximumBytes) {
    throw new WorkflowPersistenceInputError(
      `${field} exceeds its storage limit`
    );
  }
  return normalized;
};

export const hardenedRedact = (
  value: JsonValue,
  maximumBytes: number
): JsonValue => {
  return redact(value, {
    maxDepth: MAX_REDACTION_DEPTH,
    maxEntries: maximumBytes,
    maxKeyLength: maximumBytes,
    maxObjectKeys: maximumBytes,
    maxStringLength: maximumBytes,
    maxTotalNodes: maximumBytes,
  }) as JsonValue;
};

export const redactText = (
  value: string,
  maximumBytes: number,
  field: string
): string => {
  if (byteLength(value) < 1 || byteLength(value) > maximumBytes) {
    throw new WorkflowPersistenceInputError(
      `${field} exceeds its storage limit`
    );
  }
  const redacted = hardenedRedact(value, maximumBytes);
  if (typeof redacted !== "string") {
    throw new WorkflowPersistenceInputError(`${field} must be text`);
  }
  if (byteLength(redacted) < 1 || byteLength(redacted) > maximumBytes) {
    throw new WorkflowPersistenceInputError(
      `${field} exceeds its storage limit`
    );
  }
  return redacted;
};

export const redactBoundedObject = (
  value: unknown,
  maximumBytes: number,
  field: string
): JsonObject => {
  const normalized = requireBoundedJsonObject(value, maximumBytes, field);
  return requireBoundedJsonObject(
    hardenedRedact(normalized, maximumBytes),
    maximumBytes,
    field
  );
};

export const requireSafeBoundedObject = (
  value: unknown,
  maximumBytes: number,
  field: string
): JsonObject => {
  const normalized = requireBoundedJsonObject(value, maximumBytes, field);
  const redacted = redactBoundedObject(normalized, maximumBytes, field);
  if (canonicalWorkflowJson(redacted) !== canonicalWorkflowJson(normalized)) {
    throw new WorkflowPersistenceInputError(
      `${field} contains sensitive or unsafe persistence data`
    );
  }
  return normalized;
};

export const validateEvent = (event: PersistedWorkflowEvent): JsonObject => {
  requireNonBlank(event.type, "event.type");
  requireNonBlank(event.eventId, "event.eventId");
  if (event.eventVersion !== WORKFLOW_EVENT_VERSION) {
    throw new WorkflowPersistenceInputError("event.eventVersion must be 1");
  }
  if (event.machineVersion !== WORKFLOW_MACHINE_VERSION) {
    throw new WorkflowPersistenceInputError("event.machineVersion must be 1");
  }
  if (!Number.isFinite(Date.parse(event.occurredAt))) {
    throw new WorkflowPersistenceInputError(
      "event.occurredAt must be an ISO timestamp"
    );
  }
  return requireSafeBoundedObject(event, MAX_EVENT_BYTES, "event");
};

export const validateSnapshot = (
  snapshot: PersistedWorkflowSnapshot,
  expectedSequence: number,
  expectedHash: string
): WorkflowSnapshotContext => {
  if (
    snapshot.machineId !== WORKFLOW_MACHINE_ID ||
    snapshot.machineVersion !== WORKFLOW_MACHINE_VERSION
  ) {
    throw new WorkflowPersistenceInputError(
      "snapshot machine identity is unsupported"
    );
  }
  if (
    snapshot.sequence !== expectedSequence ||
    snapshot.journalHeadHash !== expectedHash
  ) {
    throw new WorkflowPersistenceInputError(
      "snapshot must bind the appended journal head"
    );
  }
  const effectHash = snapshot.effectHash ?? null;
  const effectScope = snapshot.effectScope ?? null;
  if ((effectHash === null) !== (effectScope === null)) {
    throw new WorkflowPersistenceInputError(
      "snapshot effect hash and scope must be paired"
    );
  }
  if (effectHash !== null) requireHash(effectHash, "snapshot.effectHash");
  if (effectScope !== null)
    requireNonBlank(effectScope, "snapshot.effectScope");
  return requireSafeBoundedObject(
    snapshot.context,
    MAX_SNAPSHOT_BYTES,
    "snapshot.context"
  ) as WorkflowSnapshotContext;
};

export const resolveOptions = (
  options: WorkflowRepositoryOptions
): ResolvedOptions => ({
  generateId: options.generateId ?? (() => crypto.randomUUID()),
  now: options.now ?? (() => new Date()),
});

export const hashWorkflowEffectRequest = (
  input: Readonly<{
    handler: string;
    idempotencyKey: string;
    eventType: string;
    runId: string;
    payload: JsonObject;
    availableAt: string | null;
  }>
): string => {
  return createHash("sha256")
    .update(
      canonicalWorkflowJson({
        aggregateId: input.runId,
        aggregateType: "workflow_run",
        availableAt: input.availableAt,
        eventType: input.eventType,
        handler: input.handler,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload,
      })
    )
    .digest("hex");
};

export const hashWorkflowAppendRequest = (
  input: AppendWorkflowInput,
  event: JsonObject
): string => {
  const requestedEffects = input.effects ?? [];
  for (const effect of requestedEffects) {
    requireNonBlank(effect.handler, "effect.handler");
    requireNonBlank(effect.idempotencyKey, "effect.idempotencyKey");
    requireNonBlank(effect.eventType, "effect.eventType");
    if (effect.availableAt !== undefined) {
      if (!(effect.availableAt instanceof Date)) {
        throw new WorkflowPersistenceInputError(
          "effect.availableAt must be a valid date"
        );
      }
      if (!Number.isFinite(effect.availableAt.getTime())) {
        throw new WorkflowPersistenceInputError(
          "effect.availableAt must be a valid date"
        );
      }
    }
  }
  const effects = requestedEffects.map((effect) => {
    return {
      availableAt: effect.availableAt?.toISOString() ?? null,
      eventType: effect.eventType,
      handler: effect.handler,
      id: effect.id ?? null,
      idempotencyKey: effect.idempotencyKey,
      payload: effect.payload,
    };
  });
  return createHash("sha256")
    .update(
      canonicalWorkflowJson({
        effects,
        event,
        expectedHeadHash: input.expectedHeadHash,
        expectedSequence: input.expectedSequence,
        ownerId: input.ownerId,
        runId: input.runId,
        snapshot: {
          context: input.snapshot.context,
          effectHash: input.snapshot.effectHash ?? null,
          effectScope: input.snapshot.effectScope ?? null,
          journalHeadHash: input.snapshot.journalHeadHash,
          machineId: input.snapshot.machineId,
          machineVersion: input.snapshot.machineVersion,
          state: input.snapshot.state,
        },
      })
    )
    .digest("hex");
};

export const hashWorkflowEvidenceRequest = (
  input: AddWorkflowEvidenceInput
): Readonly<{
  kind: string;
  normalizedRawSummary: string;
  requestHash: string;
}> => {
  const kind = input.kind.trim();
  const normalizedRawSummary = input.summary.trim();
  return Object.freeze({
    kind,
    normalizedRawSummary,
    requestHash: createHash("sha256")
      .update(
        canonicalWorkflowJson({
          data: input.data,
          kind,
          ownerId: input.ownerId,
          runId: input.runId,
          summary: normalizedRawSummary,
        })
      )
      .digest("hex"),
  });
};

export const mapOutboxRow = (
  row: Readonly<{
    id: string;
    event_type: string;
    aggregate_type: string;
    aggregate_id: string;
    payload: JsonObject;
    occurred_at: Date;
    published_at: Date | null;
    attempt_count: number;
    handler: string;
    idempotency_key: string | null;
    request_hash: string | null;
    available_at: Date;
    lease_owner: string | null;
    lease_expires_at: Date | null;
    fence: number | string;
    last_error: string | null;
    dead_at: Date | null;
  }>
): OutboxEvent => ({
  aggregateId: row.aggregate_id,
  aggregateType: row.aggregate_type,
  attemptCount: row.attempt_count,
  availableAt: row.available_at,
  deadAt: row.dead_at,
  eventType: row.event_type,
  fence: Number(row.fence),
  handler: row.handler,
  id: row.id,
  idempotencyKey: row.idempotency_key,
  lastError: row.last_error,
  leaseExpiresAt: row.lease_expires_at,
  leaseOwner: row.lease_owner,
  occurredAt: row.occurred_at,
  payload: row.payload,
  publishedAt: row.published_at,
  requestHash: row.request_hash,
});

export const validateLease = (
  leaseMilliseconds: number | undefined
): number => {
  return boundedInteger(
    leaseMilliseconds ?? DEFAULT_LEASE_MILLISECONDS,
    1,
    MAX_LEASE_MILLISECONDS,
    "leaseMilliseconds"
  );
};
