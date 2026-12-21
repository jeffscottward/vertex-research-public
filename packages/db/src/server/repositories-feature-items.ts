// What: Drizzle repository and JSON metadata validation for feature items.
// Used by: packages/db/src/server/repositories.ts.
import { and, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import {
  auditRecords,
  type FeatureItem,
  type FeatureItemMetadata,
  type FeatureItemStatus,
  featureItems,
  type JsonValue,
  outboxEvents,
} from "../schema/index.ts";
import { required } from "./required.ts";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
  databaseErrorDetails,
  InvalidRepositoryInputError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";
import {
  type DatabaseExecutor,
  type Transaction,
  withTransaction,
} from "./client.ts";
import {
  type ResolvedRepositoryDependencies,
  resolveDependencies,
} from "./repositories-shared.ts";

const FEATURE_METADATA_LIMIT_BYTES = 16_384;

const mapFeatureMutationError = (error: unknown): never => {
  const details = databaseErrorDetails(error);
  if (details.code === "23505" && details.constraint === "feature_items_pkey") {
    throw new DatabaseConflictError("feature item");
  }
  if (
    details.code === "23514" &&
    details.constraint === "feature_items_metadata_check"
  ) {
    throw new InvalidRepositoryInputError("metadata must not exceed 16 KiB");
  }
  if (typeof details.code === "string") {
    throw new DatabasePersistenceError("feature item mutation");
  }
  throw error;
};

const invalidJsonMetadata = (): never => {
  throw new InvalidRepositoryInputError(
    "metadata must contain only strict JSON values"
  );
};

const normalizeJsonValue = (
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
    if (!Number.isFinite(value)) return invalidJsonMetadata();
    return value;
  }

  if (typeof value !== "object" || value === null) {
    return invalidJsonMetadata();
  }
  if (ancestors.has(value)) return invalidJsonMetadata();

  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value).filter((key) => key !== "length");
    if (
      keys.length !== value.length ||
      keys.some((key, index) => key !== String(index))
    ) {
      return invalidJsonMetadata();
    }

    ancestors.add(value);
    const normalized: JsonValue[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable
      ) {
        return invalidJsonMetadata();
      }
      normalized.push(normalizeJsonValue(descriptor.value, ancestors));
    }
    ancestors.delete(value);
    return normalized;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalidJsonMetadata();
  }
  if (Object.hasOwn(value, "toJSON")) {
    return invalidJsonMetadata();
  }

  ancestors.add(value);
  const normalized: Record<string, JsonValue> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return invalidJsonMetadata();
    if (key === "__proto__" || key === "prototype" || key === "constructor") {
      return invalidJsonMetadata();
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable
    ) {
      return invalidJsonMetadata();
    }
    normalized[key] = normalizeJsonValue(descriptor.value, ancestors);
  }
  ancestors.delete(value);
  return normalized;
};

const jsonbNumberText = (value: number): string => {
  const source = String(value);
  if (!(source.includes("e") || source.includes("E"))) return source;

  const match = required(
    /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(source),
    "exponent notation"
  );
  const sign = required(match[1], "exponent sign");
  const whole = required(match[2], "exponent mantissa");
  const fraction = match[3] ?? "";
  const exponent = Number(match[4]);
  const digits = whole + fraction;
  const decimalIndex = whole.length + exponent;

  if (decimalIndex <= 0) {
    return `${sign}0.${"0".repeat(-decimalIndex)}${digits}`;
  }
  return `${sign}${digits}${"0".repeat(decimalIndex - digits.length)}`;
};

const jsonbText = (value: JsonValue): string => {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return jsonbNumberText(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => jsonbText(entry)).join(", ")}]`;
  }

  return `{${Object.entries(value)
    .map(([key, entry]) => `${JSON.stringify(key)}: ${jsonbText(entry)}`)
    .join(", ")}}`;
};

const validateFeatureMetadata = (metadata: unknown): FeatureItemMetadata => {
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    Array.isArray(metadata)
  ) {
    throw new InvalidRepositoryInputError("metadata must be a JSON object");
  }

  let normalized: JsonValue;
  try {
    normalized = normalizeJsonValue(metadata, new Set());
  } catch (error) {
    if (error instanceof InvalidRepositoryInputError) throw error;
    return invalidJsonMetadata();
  }

  const serialized = jsonbText(normalized);
  if (
    new TextEncoder().encode(serialized).byteLength >
    FEATURE_METADATA_LIMIT_BYTES
  ) {
    throw new InvalidRepositoryInputError("metadata must not exceed 16 KiB");
  }
  return normalized as FeatureItemMetadata;
};

export type FeatureMutationContext = Readonly<{
  actorUserId: string | null;
  requestId: string;
}>;

export type CreateFeatureItemInput = Readonly<{
  id?: string;
  ownerId: string;
  name: string;
  description: string;
  status?: FeatureItemStatus;
  metadata?: FeatureItemMetadata;
}>;

export type UpdateFeatureItemInput = Readonly<{
  id: string;
  ownerId: string;
  name?: string;
  description?: string;
  status?: FeatureItemStatus;
  metadata?: FeatureItemMetadata;
}>;

export type FeatureListFilters = Readonly<{
  query?: string;
  status?: FeatureItemStatus;
  limit?: number;
}>;

export type FeatureItemRepository = Readonly<{
  listByOwner: (
    ownerId: string,
    filters?: FeatureListFilters
  ) => Promise<FeatureItem[]>;
  findByIdForOwner: (
    id: string,
    ownerId: string
  ) => Promise<FeatureItem | null>;
  create: (
    input: CreateFeatureItemInput,
    context: FeatureMutationContext
  ) => Promise<FeatureItem>;
  update: (
    input: UpdateFeatureItemInput,
    context: FeatureMutationContext
  ) => Promise<FeatureItem | null>;
  archive: (
    id: string,
    ownerId: string,
    context: FeatureMutationContext
  ) => Promise<FeatureItem | null>;
}>;

type FeatureMutationAction =
  | "feature_item.created"
  | "feature_item.updated"
  | "feature_item.archived";

const validateMutationContext = (context: FeatureMutationContext): void => {
  requireNonBlank(context.requestId, "requestId");
  if (context.actorUserId !== null) {
    requireNonBlank(context.actorUserId, "actorUserId");
  }
};

const writeMutationRecords = async (
  transaction: Transaction,
  item: FeatureItem,
  action: FeatureMutationAction,
  context: FeatureMutationContext,
  metadata: FeatureItemMetadata,
  dependencies: ResolvedRepositoryDependencies,
  occurredAt: Date
): Promise<void> => {
  await transaction.insert(auditRecords).values({
    id: dependencies.generateId(),
    actorUserId: context.actorUserId,
    action,
    entityType: "feature_item",
    entityId: item.id,
    metadata,
    requestId: context.requestId,
    createdAt: occurredAt,
  });

  await transaction.insert(outboxEvents).values({
    id: dependencies.generateId(),
    eventType: action,
    aggregateType: "feature_item",
    aggregateId: item.id,
    payload: {
      id: item.id,
      ownerId: item.ownerId,
      status: item.status,
    },
    occurredAt,
    attemptCount: 0,
  });
};

const findFeatureItem = async (
  database: DatabaseExecutor,
  id: string,
  ownerId: string
): Promise<FeatureItem | null> => {
  const [item] = await database
    .select()
    .from(featureItems)
    .where(and(eq(featureItems.id, id), eq(featureItems.ownerId, ownerId)))
    .limit(1);
  return item ?? null;
};

export const createFeatureItemRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): FeatureItemRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);

  return {
    listByOwner: async (ownerId, filters = {}) => {
      const limit = filters.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new InvalidRepositoryInputError(
          "feature list limit must be 1-100"
        );
      }
      if (filters.query !== undefined) {
        requireNonBlank(filters.query, "query");
        if (filters.query.length > 200) {
          throw new InvalidRepositoryInputError(
            "query must not exceed 200 characters"
          );
        }
      }
      const conditions: (SQL | undefined)[] = [
        eq(featureItems.ownerId, ownerId),
      ];
      if (filters.query !== undefined) {
        const escaped = filters.query
          .replaceAll("\\", "\\\\")
          .replaceAll("%", "\\%")
          .replaceAll("_", "\\_");
        const pattern = `%${escaped}%`;
        conditions.push(
          or(
            ilike(featureItems.name, pattern),
            ilike(featureItems.description, pattern)
          )
        );
      }
      if (filters.status !== undefined) {
        conditions.push(eq(featureItems.status, filters.status));
      }
      return await database
        .select()
        .from(featureItems)
        .where(and(...conditions))
        .orderBy(desc(featureItems.updatedAt), desc(featureItems.id))
        .limit(limit);
    },

    findByIdForOwner: async (id, ownerId) => {
      return await findFeatureItem(database, id, ownerId);
    },

    create: async (input, context) => {
      requireNonBlank(input.ownerId, "ownerId");
      requireNonBlank(input.name, "name");
      validateMutationContext(context);
      const metadata = validateFeatureMetadata(
        input.metadata === undefined ? {} : input.metadata
      );

      try {
        return await withTransaction(database, async (transaction) => {
          const timestamp = dependencies.now();
          const [item] = await transaction
            .insert(featureItems)
            .values({
              id: input.id ?? dependencies.generateId(),
              ownerId: input.ownerId,
              name: input.name,
              description: input.description,
              status: input.status ?? "draft",
              metadata,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning();
          const createdItem = required(item, "feature item row");
          await writeMutationRecords(
            transaction,
            createdItem,
            "feature_item.created",
            context,
            { status: createdItem.status },
            dependencies,
            timestamp
          );
          return createdItem;
        });
      } catch (error) {
        return mapFeatureMutationError(error);
      }
    },

    update: async (input, context) => {
      requireNonBlank(input.id, "id");
      requireNonBlank(input.ownerId, "ownerId");
      if (input.name !== undefined) requireNonBlank(input.name, "name");
      validateMutationContext(context);
      const metadata =
        input.metadata === undefined
          ? undefined
          : validateFeatureMetadata(input.metadata);

      const changedFields = [
        input.name === undefined ? null : "name",
        input.description === undefined ? null : "description",
        input.status === undefined ? null : "status",
        input.metadata === undefined ? null : "metadata",
      ].filter((field): field is string => field !== null);
      if (changedFields.length === 0) {
        throw new InvalidRepositoryInputError(
          "feature item update must change at least one field"
        );
      }

      try {
        return await withTransaction(database, async (transaction) => {
          const timestamp = dependencies.now();
          const [item] = await transaction
            .update(featureItems)
            .set({
              ...(input.name === undefined ? {} : { name: input.name }),
              ...(input.description === undefined
                ? {}
                : { description: input.description }),
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(metadata === undefined ? {} : { metadata }),
              updatedAt: timestamp,
            })
            .where(
              and(
                eq(featureItems.id, input.id),
                eq(featureItems.ownerId, input.ownerId)
              )
            )
            .returning();
          if (!item) return null;

          await writeMutationRecords(
            transaction,
            item,
            "feature_item.updated",
            context,
            { changedFields },
            dependencies,
            timestamp
          );
          return item;
        });
      } catch (error) {
        return mapFeatureMutationError(error);
      }
    },

    archive: async (id, ownerId, context) => {
      requireNonBlank(id, "id");
      requireNonBlank(ownerId, "ownerId");
      validateMutationContext(context);

      try {
        return await withTransaction(database, async (transaction) => {
          const timestamp = dependencies.now();
          const [item] = await transaction
            .update(featureItems)
            .set({ status: "archived", updatedAt: timestamp })
            .where(
              and(eq(featureItems.id, id), eq(featureItems.ownerId, ownerId))
            )
            .returning();
          if (!item) return null;

          await writeMutationRecords(
            transaction,
            item,
            "feature_item.archived",
            context,
            { status: "archived" },
            dependencies,
            timestamp
          );
          return item;
        });
      } catch (error) {
        return mapFeatureMutationError(error);
      }
    },
  };
};
