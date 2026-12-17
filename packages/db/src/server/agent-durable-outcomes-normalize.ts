// What: Pure normalization, secret/account-ID scrubbing, [0, 1] score clamping, exponential
// decay, trajectory classification, match-key hashing, and UTF-8 byte truncation for durable
// agent outcomes persistence.
// Used by: packages/db/src/server/agent-durable-outcomes.ts.
// See: docs/vertex-rebuild/durable-agent-outcomes-design.md.
import { createHash } from "node:crypto";
import {
  DURABLE_ATTRIBUTES_MAX_BYTES,
  DURABLE_ATTRIBUTES_MAX_KEYS,
  DURABLE_CHAT_SPAN_KINDS,
  DURABLE_CHAT_TRACE_STATUSES,
  DURABLE_OUTCOME_STATUSES,
  type DurableChatAttributes,
  type DurableChatAttributeValue,
  type DurableChatSpanKind,
  type DurableChatTraceStatus,
  type DurableEvalBucket,
  type DurableOutcomeStatus,
} from "../schema/agent-durable-outcomes.ts";
import { InvalidRepositoryInputError } from "./repository-errors.ts";

export const DURABLE_DEFAULT_GOLDEN_MIN_SCORE = 0.85;
export const DURABLE_DEFAULT_FAILURE_MAX_SCORE = 0.4;
const SCORE_SCALE = 10_000;
const ATTRIBUTE_KEY_MAX = 96;
const ATTRIBUTE_TEXT_MAX = 120;
const REDACTED = "[REDACTED]";

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu,
  /\bsk-[A-Za-z0-9_-]{8,}\b/gu,
  /\bor-[A-Za-z0-9_-]{8,}\b/gu,
  /\bgh[pousr]_[A-Za-z0-9]{12,}\b/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
  /\b(?:DU|DF|U)\d{6,9}\b/gu,
  /\b(password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/giu,
];

const SECRET_KEY_TOKENS: readonly string[] = [
  "token",
  "secret",
  "password",
  "passwd",
  "apikey",
  "authorization",
  "cookie",
  "credential",
  "privatekey",
  "accountid",
];

export type DurableTrajectoryBucket =
  | DurableEvalBucket
  | "middling"
  | "pending";

export type DurableTrajectoryThresholds = Readonly<{
  goldenMinScore?: number;
  failureMaxScore?: number;
}>;

export const scrubDurableText = (value: string, maxLength: number): string => {
  if (!Number.isInteger(maxLength) || maxLength <= 0) {
    throw new InvalidRepositoryInputError(
      "maxLength must be a positive integer"
    );
  }
  let cleaned = value
    .replace(CONTROL_CHARS, "")
    .replace(/[\r\n\t]+/gu, " ")
    .trim();
  for (const pattern of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, (_match, keyName?: string) =>
      typeof keyName === "string" ? `${keyName}=${REDACTED}` : REDACTED
    );
  }
  return cleaned.slice(0, maxLength).trim();
};

export const optionalDurableText = (
  value: string | null | undefined,
  maxLength: number
): string | null => {
  if (value === undefined || value === null) return null;
  const cleaned = scrubDurableText(value, maxLength);
  return cleaned.length > 0 ? cleaned : null;
};

export const requireDurableText = (
  value: string,
  field: string,
  maxLength: number
): string => {
  const cleaned = scrubDurableText(value, maxLength);
  if (cleaned.length === 0) {
    throw new InvalidRepositoryInputError(`${field} must not be blank`);
  }
  return cleaned;
};

const isSecretKey = (key: string): boolean => {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, "");
  return SECRET_KEY_TOKENS.some((token) => normalized.includes(token));
};

// Upper bound matching PostgreSQL jsonb::text (jsonb_out): expands scientific-notation numbers
// into full decimal form and adds ": " and ", " spacing between object keys and entries.
const jsonbNumberTextBytes = (value: number): number => {
  const text = String(value);
  const exponent = /e[+-](\d+)$/u.exec(text);
  if (exponent === null) return text.length;
  const digits = text.slice(0, exponent.index).replace(".", "").length;
  return digits + Number(exponent[1]) + 2;
};

const jsonbAttributeValueBytes = (value: DurableChatAttributeValue): number => {
  if (typeof value === "string") {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  }
  if (typeof value === "number") {
    return jsonbNumberTextBytes(value);
  }
  return value ? 4 : 5;
};

const jsonbAttributesTextBytes = (
  record: Readonly<Record<string, DurableChatAttributeValue>>
): number => {
  const entries = Object.entries(record);
  let total = 2;
  for (let i = 0; i < entries.length; i += 1) {
    const [key, value] = entries[i] as [string, DurableChatAttributeValue];
    if (i > 0) total += 2;
    total +=
      Buffer.byteLength(JSON.stringify(key), "utf8") +
      2 +
      jsonbAttributeValueBytes(value);
  }
  return total;
};

export const sanitizeDurableAttributes = (
  input: Readonly<Record<string, unknown>> | undefined
): DurableChatAttributes => {
  if (input === undefined) return {};
  const out: Record<string, DurableChatAttributeValue> = {};
  for (const [rawKey, value] of Object.entries(input)) {
    if (Object.keys(out).length >= DURABLE_ATTRIBUTES_MAX_KEYS) break;
    const key = scrubDurableText(rawKey, ATTRIBUTE_KEY_MAX);
    if (key.length === 0) continue;
    let nextValue: DurableChatAttributeValue | undefined;
    if (isSecretKey(key)) {
      nextValue = REDACTED;
    } else if (typeof value === "string") {
      nextValue = scrubDurableText(value, ATTRIBUTE_TEXT_MAX);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      nextValue = value;
    } else if (typeof value === "boolean") {
      nextValue = value;
    }
    if (nextValue === undefined) continue;
    if (
      jsonbAttributesTextBytes({ ...out, [key]: nextValue }) >
      DURABLE_ATTRIBUTES_MAX_BYTES
    ) {
      break;
    }
    out[key] = nextValue;
  }
  return out;
};

export const clampDurableUnitScore = (score: number): number => {
  if (!Number.isFinite(score)) {
    throw new InvalidRepositoryInputError("score must be a finite number");
  }
  const clamped = Math.min(1, Math.max(0, score));
  const rounded = Math.round(clamped * SCORE_SCALE) / SCORE_SCALE;
  return rounded === 0 ? 0 : rounded;
};

export const computeDurableDecayedScore = (
  rawScore: number,
  elapsedMs: number,
  decayHalfLifeMs?: number | null
): number => {
  const base = clampDurableUnitScore(rawScore);
  if (!Number.isFinite(elapsedMs)) {
    throw new InvalidRepositoryInputError("elapsedMs must be a finite number");
  }
  const effectiveElapsed = Math.max(0, elapsedMs);
  if (decayHalfLifeMs === undefined || decayHalfLifeMs === null) return base;
  if (!Number.isFinite(decayHalfLifeMs) || decayHalfLifeMs <= 0) {
    throw new InvalidRepositoryInputError(
      "decayHalfLifeMs must be a finite positive number"
    );
  }
  if (effectiveElapsed === 0) return base;
  return clampDurableUnitScore(
    base * 0.5 ** (effectiveElapsed / decayHalfLifeMs)
  );
};

export const classifyDurableTrajectory = (
  input: Readonly<{
    status: DurableChatTraceStatus;
    outcomeStatus: DurableOutcomeStatus;
    outcomeScore: number | null;
  }>,
  thresholds?: DurableTrajectoryThresholds
): DurableTrajectoryBucket => {
  const goldenMinScore =
    thresholds?.goldenMinScore ?? DURABLE_DEFAULT_GOLDEN_MIN_SCORE;
  const failureMaxScore =
    thresholds?.failureMaxScore ?? DURABLE_DEFAULT_FAILURE_MAX_SCORE;
  const finite =
    Number.isFinite(goldenMinScore) && Number.isFinite(failureMaxScore);
  if (
    !finite ||
    failureMaxScore < 0 ||
    goldenMinScore > 1 ||
    failureMaxScore >= goldenMinScore
  ) {
    throw new InvalidRepositoryInputError(
      "thresholds must satisfy 0 <= failureMaxScore < goldenMinScore <= 1"
    );
  }
  if (input.status === "error") return "failure";
  if (input.outcomeStatus === "expired") return "failure";
  if (input.outcomeScore !== null && input.outcomeScore <= failureMaxScore) {
    return "failure";
  }
  if (input.status === "open" || input.outcomeStatus === "pending") {
    return "pending";
  }
  if (input.outcomeScore !== null && input.outcomeScore >= goldenMinScore) {
    return "golden";
  }
  return "middling";
};

export const hashWatcherMatchKey = (
  eventType: string,
  matchKey: string
): string => {
  const cleanEvent = requireDurableText(eventType, "eventType", 96);
  const cleanMatch = matchKey.trim();
  if (cleanMatch.length === 0) {
    throw new InvalidRepositoryInputError("matchKey must not be blank");
  }
  return createHash("sha256")
    .update(`${cleanEvent}\u0000${cleanMatch}`)
    .digest("hex");
};

export const truncateUtf8Bytes = (value: string, maxBytes: number): string => {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new InvalidRepositoryInputError(
      "maxBytes must be a positive integer"
    );
  }
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let out = "";
  let used = 0;
  for (const ch of value) {
    const size = Buffer.byteLength(ch, "utf8");
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
};

export const requireTraceStatus = (
  value: string,
  field: string
): DurableChatTraceStatus => {
  if (!(DURABLE_CHAT_TRACE_STATUSES as readonly string[]).includes(value)) {
    throw new InvalidRepositoryInputError(
      `${field} must be one of ${DURABLE_CHAT_TRACE_STATUSES.join(", ")}`
    );
  }
  return value as DurableChatTraceStatus;
};

export const requireSpanKind = (value: string): DurableChatSpanKind => {
  if (!(DURABLE_CHAT_SPAN_KINDS as readonly string[]).includes(value)) {
    throw new InvalidRepositoryInputError(
      `span.kind must be one of ${DURABLE_CHAT_SPAN_KINDS.join(", ")}`
    );
  }
  return value as DurableChatSpanKind;
};

export const requireOutcomeStatus = (value: string): DurableOutcomeStatus => {
  if (!(DURABLE_OUTCOME_STATUSES as readonly string[]).includes(value)) {
    throw new InvalidRepositoryInputError(
      `outcomeStatus must be one of ${DURABLE_OUTCOME_STATUSES.join(", ")}`
    );
  }
  return value as DurableOutcomeStatus;
};

export const nonNegativeInt = (
  value: number | undefined,
  field: string
): number => {
  const actual = value ?? 0;
  if (!Number.isInteger(actual) || actual < 0) {
    throw new InvalidRepositoryInputError(
      `${field} must be a non-negative integer`
    );
  }
  return actual;
};

export const optionalNonNegativeMs = (
  value: number | null | undefined,
  field: string
): number | null => {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value) || value < 0) {
    throw new InvalidRepositoryInputError(
      `${field} must be a finite non-negative number`
    );
  }
  return value;
};

export const boundedPositiveInt = (
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  field: string
): number => {
  const actual = value ?? fallback;
  if (!Number.isInteger(actual) || actual < min || actual > max) {
    throw new InvalidRepositoryInputError(
      `${field} must be an integer between ${min} and ${max}`
    );
  }
  return actual;
};
