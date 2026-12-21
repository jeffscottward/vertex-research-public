// What: Shared helper functions and constants for Drizzle repositories.
// Used by: packages/db/src/server/repositories.ts and its domain split modules.
import type { AgentLink, AgentMetrics } from "../schema/index.ts";
import {
  isSealedHoldoutRetestError,
  SealedHoldoutWindowBlockedError,
} from "./sealed-holdout.ts";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
  databaseErrorDetails,
  InvalidRepositoryInputError,
  type RepositoryDependencies,
} from "./repository-errors.ts";

export const nextOptimisticVersion = (
  candidate: Date,
  expected: Date
): Date => {
  return new Date(Math.max(candidate.getTime(), expected.getTime() + 1));
};

export type ResolvedRepositoryDependencies = Readonly<{
  now: () => Date;
  generateId: () => string;
}>;

export const resolveDependencies = (
  dependencies: RepositoryDependencies = {}
): ResolvedRepositoryDependencies => ({
  now: dependencies.now ?? (() => new Date()),
  generateId: dependencies.generateId ?? (() => crypto.randomUUID()),
});

const isUniqueViolation = (error: unknown): boolean => {
  return databaseErrorDetails(error).code === "23505";
};

export const mapConflict = (error: unknown, entity: string): never => {
  if (isUniqueViolation(error)) throw new DatabaseConflictError(entity);
  throw error;
};

// ---------------------------------------------------------------------------
// Agent operations ledger and research paper library (workspace-scoped, no owner column).

const AGENT_METRICS_MAX_KEYS = 40;

const AGENT_METRIC_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

const AGENT_METRIC_STRING_MAX_LENGTH = 200;

const AGENT_LINKS_MAX = 20;

const AGENT_LINK_LABEL_MAX_LENGTH = 100;

export const AGENT_LINK_URL_MAX_LENGTH = 2000;

export const AGENT_TASK_TITLE_MAX_LENGTH = 300;

export const includesValue = <T extends string>(
  values: readonly T[],
  value: unknown
): value is T => {
  return (
    typeof value === "string" && (values as readonly string[]).includes(value)
  );
};

export const boundedText = (
  value: string,
  field: string,
  max: number
): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0)
    throw new InvalidRepositoryInputError(`${field} must not be blank`);
  if (trimmed.length > max)
    throw new InvalidRepositoryInputError(
      `${field} must not exceed ${max} characters`
    );
  return trimmed;
};

export const optionalText = (
  value: string | null | undefined,
  field: string,
  max: number
): string | null | undefined => {
  if (value === undefined || value === null) return value;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > max)
    throw new InvalidRepositoryInputError(
      `${field} must not exceed ${max} characters`
    );
  return trimmed;
};

export const validateAgentMetrics = (
  value: unknown,
  field = "metrics"
): AgentMetrics => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidRepositoryInputError(`${field} must be a flat object`);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > AGENT_METRICS_MAX_KEYS) {
    throw new InvalidRepositoryInputError(
      `${field} must not exceed ${AGENT_METRICS_MAX_KEYS} keys`
    );
  }
  const result: AgentMetrics = {};
  for (const [key, entry] of entries) {
    if (!AGENT_METRIC_KEY_PATTERN.test(key)) {
      throw new InvalidRepositoryInputError(
        `${field} key is invalid: ${key.slice(0, 32)}`
      );
    }
    if (typeof entry === "number") {
      if (!Number.isFinite(entry))
        throw new InvalidRepositoryInputError(`${field}.${key} must be finite`);
      result[key] = entry;
    } else if (typeof entry === "string") {
      if (entry.length > AGENT_METRIC_STRING_MAX_LENGTH) {
        throw new InvalidRepositoryInputError(
          `${field}.${key} must not exceed ${AGENT_METRIC_STRING_MAX_LENGTH} characters`
        );
      }
      result[key] = entry;
    } else {
      throw new InvalidRepositoryInputError(
        `${field}.${key} must be a number or string`
      );
    }
  }
  return result;
};

export const isSafeAgentLinkUrl = (value: string): boolean => {
  if (value.length > AGENT_LINK_URL_MAX_LENGTH) return false;
  // Relative portal paths are allowed; absolute links must be http(s).
  if (/^\/(?!\/)/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};

export const validateAgentLinks = (value: unknown): AgentLink[] => {
  if (!Array.isArray(value))
    throw new InvalidRepositoryInputError("links must be an array");
  if (value.length > AGENT_LINKS_MAX) {
    throw new InvalidRepositoryInputError(
      `links must not exceed ${AGENT_LINKS_MAX} entries`
    );
  }
  return value.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      throw new InvalidRepositoryInputError("each link must be an object");
    }
    const { label, url } = entry as Record<string, unknown>;
    if (typeof label !== "string" || typeof url !== "string") {
      throw new InvalidRepositoryInputError("each link needs a label and url");
    }
    const cleanUrl = url.trim();
    if (!isSafeAgentLinkUrl(cleanUrl)) {
      throw new InvalidRepositoryInputError(
        "link url must be http(s) or a portal path"
      );
    }
    return {
      label: boundedText(label, "link label", AGENT_LINK_LABEL_MAX_LENGTH),
      url: cleanUrl,
    };
  });
};

export const mapAgentOpsMutationError = (
  error: unknown,
  entity: string
): never => {
  if (error instanceof InvalidRepositoryInputError) throw error;
  const details = databaseErrorDetails(error);
  if (details.code === "23514") {
    throw new InvalidRepositoryInputError(
      `${entity} violates a field constraint`
    );
  }
  if (details.code === "23503") {
    throw new InvalidRepositoryInputError(
      `${entity} references a missing record`
    );
  }
  if (details.code === "23505") {
    if (isSealedHoldoutRetestError(error)) {
      throw new SealedHoldoutWindowBlockedError(
        "Backtest overlaps a sealed or completed final holdout"
      );
    }
    throw new DatabaseConflictError(entity);
  }
  if (typeof details.code === "string") {
    throw new DatabasePersistenceError(`${entity} mutation`);
  }
  throw error;
};

export const mapAgentOpsReadError = (error: unknown, entity: string): never => {
  if (typeof databaseErrorDetails(error).code === "string") {
    throw new DatabasePersistenceError(`${entity} read`);
  }
  throw error;
};

export const clampLimit = (
  limit: number | undefined,
  fallback: number,
  max: number
): number => {
  if (limit === undefined) return fallback;
  if (!Number.isInteger(limit) || limit < 1)
    throw new InvalidRepositoryInputError("limit must be a positive integer");
  return Math.min(limit, max);
};
