// What: Drizzle repositories for watchlists and todos.
// Used by: packages/db/src/server/repositories.ts.
import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  watchlistItems,
  todos,
  TODO_MAX_TAGS,
  TODO_NOTE_MAX_LENGTH,
  TODO_STATUSES,
  TODO_TAG_PATTERN,
  TODO_TITLE_MAX_LENGTH,
  WATCHLIST_NOTE_MAX_LENGTH,
  WATCHLIST_SYMBOL_PATTERN,
  type Todo,
  type TodoStatus,
  type WatchlistItem,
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
import type { DatabaseExecutor } from "./client.ts";
import { resolveDependencies } from "./repositories-shared.ts";

export type WatchlistBuyZone = Readonly<{
  low: string | null;
  high: string | null;
}>;

export type UpdateWatchlistItemInput = Readonly<{
  id: string;
  userId: string;
  note?: string | null;
  buyZone?: WatchlistBuyZone;
}>;

export type AddWatchlistSymbolsResult = Readonly<{
  added: WatchlistItem[];
  existing: string[];
}>;

export type WatchlistRepository = Readonly<{
  listByUser: (userId: string) => Promise<WatchlistItem[]>;
  addMany: (
    userId: string,
    symbols: readonly string[]
  ) => Promise<AddWatchlistSymbolsResult>;
  update: (input: UpdateWatchlistItemInput) => Promise<WatchlistItem | null>;
  remove: (id: string, userId: string) => Promise<boolean>;
}>;

const WATCHLIST_MAX_SYMBOLS_PER_ADD = 200;

const WATCHLIST_MAX_ITEMS_LISTED = 1000;

const WATCHLIST_DECIMAL_PATTERN = /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,8})?$/;

export const normalizeWatchlistSymbol = (value: string): string | null => {
  const symbol = value.trim().toUpperCase();
  return WATCHLIST_SYMBOL_PATTERN.test(symbol) ? symbol : null;
};

// Scaled integer comparison avoids binary floating point for price bounds.
const scaledDecimal = (value: string): bigint => {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(required(whole, "whole") + fraction.padEnd(8, "0"));
};

const validateBuyZone = (zone: WatchlistBuyZone): void => {
  for (const [label, value] of [
    ["buy zone low", zone.low],
    ["buy zone high", zone.high],
  ] as const) {
    if (value === null) continue;
    if (!WATCHLIST_DECIMAL_PATTERN.test(value)) {
      throw new InvalidRepositoryInputError(
        `${label} must be a positive decimal`
      );
    }
    if (scaledDecimal(value) <= 0n) {
      throw new InvalidRepositoryInputError(
        `${label} must be greater than zero`
      );
    }
  }
  if (
    zone.low !== null &&
    zone.high !== null &&
    scaledDecimal(zone.low) > scaledDecimal(zone.high)
  ) {
    throw new InvalidRepositoryInputError(
      "buy zone low must not exceed buy zone high"
    );
  }
};

const mapWatchlistMutationError = (error: unknown): never => {
  if (error instanceof InvalidRepositoryInputError) throw error;
  const details = databaseErrorDetails(error);
  if (details.code === "23514") {
    throw new InvalidRepositoryInputError(
      "watchlist item violates a field constraint"
    );
  }
  if (details.code === "23505") {
    throw new DatabaseConflictError("watchlist item");
  }
  if (typeof details.code === "string") {
    throw new DatabasePersistenceError("watchlist mutation");
  }
  throw error;
};

export const createWatchlistRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): WatchlistRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);

  return {
    listByUser: async (userId) => {
      requireNonBlank(userId, "userId");
      return await database
        .select()
        .from(watchlistItems)
        .where(eq(watchlistItems.userId, userId))
        .orderBy(asc(watchlistItems.symbol))
        .limit(WATCHLIST_MAX_ITEMS_LISTED);
    },
    addMany: async (userId, rawSymbols) => {
      requireNonBlank(userId, "userId");
      const symbols: string[] = [];
      for (const raw of rawSymbols) {
        const symbol = normalizeWatchlistSymbol(raw);
        if (symbol === null) {
          throw new InvalidRepositoryInputError(
            `invalid symbol: ${raw.trim().slice(0, 16)}`
          );
        }
        if (!symbols.includes(symbol)) symbols.push(symbol);
      }
      if (symbols.length === 0) {
        throw new InvalidRepositoryInputError(
          "at least one symbol is required"
        );
      }
      if (symbols.length > WATCHLIST_MAX_SYMBOLS_PER_ADD) {
        throw new InvalidRepositoryInputError(
          `at most ${WATCHLIST_MAX_SYMBOLS_PER_ADD} symbols per add`
        );
      }
      try {
        const timestamp = dependencies.now();
        const added = await database
          .insert(watchlistItems)
          .values(
            symbols.map((symbol) => ({
              id: dependencies.generateId(),
              userId,
              symbol,
              createdAt: timestamp,
              updatedAt: timestamp,
            }))
          )
          .onConflictDoNothing({
            target: [watchlistItems.userId, watchlistItems.symbol],
          })
          .returning();
        const addedSymbols = new Set(added.map((item) => item.symbol));
        return {
          added,
          existing: symbols.filter((symbol) => !addedSymbols.has(symbol)),
        };
      } catch (error) {
        return mapWatchlistMutationError(error);
      }
    },

    update: async (input) => {
      requireNonBlank(input.id, "id");
      requireNonBlank(input.userId, "userId");
      if (input.note === undefined && input.buyZone === undefined) {
        throw new InvalidRepositoryInputError(
          "watchlist update must change note or buy zone"
        );
      }
      const note =
        input.note === undefined || input.note === null
          ? input.note
          : input.note.trim() === ""
            ? null
            : input.note.trim();
      if (typeof note === "string" && note.length > WATCHLIST_NOTE_MAX_LENGTH) {
        throw new InvalidRepositoryInputError(
          `note must not exceed ${WATCHLIST_NOTE_MAX_LENGTH} characters`
        );
      }
      if (input.buyZone !== undefined) validateBuyZone(input.buyZone);
      try {
        const [item] = await database
          .update(watchlistItems)
          .set({
            ...(note === undefined ? {} : { note }),
            ...(input.buyZone === undefined
              ? {}
              : {
                  buyZoneLow: input.buyZone.low,
                  buyZoneHigh: input.buyZone.high,
                }),
            updatedAt: dependencies.now(),
          })
          .where(
            and(
              eq(watchlistItems.id, input.id),
              eq(watchlistItems.userId, input.userId)
            )
          )
          .returning();
        return item ?? null;
      } catch (error) {
        return mapWatchlistMutationError(error);
      }
    },

    remove: async (id, userId) => {
      requireNonBlank(id, "id");
      requireNonBlank(userId, "userId");
      try {
        const removed = await database
          .delete(watchlistItems)
          .where(
            and(eq(watchlistItems.id, id), eq(watchlistItems.userId, userId))
          )
          .returning({ id: watchlistItems.id });
        return removed.length > 0;
      } catch (error) {
        return mapWatchlistMutationError(error);
      }
    },
  };
};

// ---------------------------------------------------------------------------
// Owner to-do list (portal /todos and the agent API). Owner-scoped like the watchlist.

export type TodoInput = Readonly<{
  title: string;
  note?: string | null;
  dueDate?: string | null;
  tags?: readonly string[];
  sourceUrl?: string | null;
}>;

export type UpdateTodoInput = Readonly<{
  id: string;
  userId: string;
  title?: string;
  note?: string | null;
  status?: TodoStatus;
  dueDate?: string | null;
  tags?: readonly string[];
  sourceUrl?: string | null;
}>;

export type TodoRepository = Readonly<{
  listByUser: (userId: string, tag?: string) => Promise<Todo[]>;
  create: (userId: string, input: TodoInput) => Promise<Todo>;
  update: (input: UpdateTodoInput) => Promise<Todo | null>;
  remove: (id: string, userId: string) => Promise<boolean>;
}>;

const TODO_MAX_ITEMS_LISTED = 1000;

const TODO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const TODO_URL_MAX_LENGTH = 2000;

const normalizeTodoTitle = (value: string): string => {
  const title = value.trim();
  if (title.length === 0 || title.length > TODO_TITLE_MAX_LENGTH) {
    throw new InvalidRepositoryInputError(
      `title must be 1 to ${TODO_TITLE_MAX_LENGTH} characters`
    );
  }
  return title;
};

const normalizeTodoNote = (value: string | null): string | null => {
  if (value === null) return null;
  const note = value.trim();
  if (note.length > TODO_NOTE_MAX_LENGTH) {
    throw new InvalidRepositoryInputError(
      `note must not exceed ${TODO_NOTE_MAX_LENGTH} characters`
    );
  }
  return note === "" ? null : note;
};

export const normalizeTodoDueDate = (value: string | null): string | null => {
  if (value === null || value.trim() === "") return null;
  const date = value.trim();
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (
    !TODO_DATE_PATTERN.test(date) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    throw new InvalidRepositoryInputError("due date must be YYYY-MM-DD");
  }
  return date;
};

export const normalizeTodoTags = (values: readonly string[]): string[] => {
  const tags: string[] = [];
  for (const raw of values) {
    const tag = raw.trim().toLowerCase();
    if (tag === "") continue;
    if (!TODO_TAG_PATTERN.test(tag)) {
      throw new InvalidRepositoryInputError(
        `invalid tag: ${raw.trim().slice(0, 32)}`
      );
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > TODO_MAX_TAGS) {
    throw new InvalidRepositoryInputError(
      `at most ${TODO_MAX_TAGS} tags per to-do`
    );
  }
  return tags;
};

const normalizeTodoSourceUrl = (value: string | null): string | null => {
  if (value === null || value.trim() === "") return null;
  const url = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new InvalidRepositoryInputError("source URL is not a valid URL");
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    url.length > TODO_URL_MAX_LENGTH
  ) {
    throw new InvalidRepositoryInputError(
      "source URL must be an http(s) URL of at most 2000 characters"
    );
  }
  return url;
};

const mapTodoMutationError = (error: unknown): never => {
  const details = databaseErrorDetails(error);
  if (details.code === "23514") {
    throw new InvalidRepositoryInputError("to-do violates a field constraint");
  }
  if (typeof details.code === "string") {
    throw new DatabasePersistenceError("to-do mutation");
  }
  throw error;
};

export const createTodoRepository = (
  database: DatabaseExecutor,
  repositoryDependencies: RepositoryDependencies = {}
): TodoRepository => {
  const dependencies = resolveDependencies(repositoryDependencies);

  return {
    create: async (userId, input) => {
      requireNonBlank(userId, "userId");
      const values = {
        dueDate: normalizeTodoDueDate(input.dueDate ?? null),
        note: normalizeTodoNote(input.note ?? null),
        sourceUrl: normalizeTodoSourceUrl(input.sourceUrl ?? null),
        tags: normalizeTodoTags(input.tags ?? []),
        title: normalizeTodoTitle(input.title),
      };
      try {
        const timestamp = dependencies.now();
        const [item] = await database
          .insert(todos)
          .values({
            id: dependencies.generateId(),
            status: "open",
            userId,
            ...values,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();
        return required(item, "inserted to-do");
      } catch (error) {
        return mapTodoMutationError(error);
      }
    },
    // Open first, then earliest due date (no date last), then newest.
    listByUser: async (userId, tag) => {
      requireNonBlank(userId, "userId");
      const ownerOnly = eq(todos.userId, userId);
      // A blank tag means no filter.
      const [tagFilter] = normalizeTodoTags(tag === undefined ? [] : [tag]);
      const filter =
        tagFilter === undefined
          ? ownerOnly
          : and(ownerOnly, sql`${tagFilter} = any(${todos.tags})`);
      try {
        return await database
          .select()
          .from(todos)
          .where(filter)
          .orderBy(
            sql`case when ${todos.status} = 'open' then 0 else 1 end`,
            sql`${todos.dueDate} asc nulls last`,
            desc(todos.createdAt)
          )
          .limit(TODO_MAX_ITEMS_LISTED);
      } catch (error) {
        return mapTodoMutationError(error);
      }
    },

    remove: async (id, userId) => {
      requireNonBlank(id, "id");
      requireNonBlank(userId, "userId");
      try {
        const removed = await database
          .delete(todos)
          .where(and(eq(todos.id, id), eq(todos.userId, userId)))
          .returning({ id: todos.id });
        return removed.length > 0;
      } catch (error) {
        return mapTodoMutationError(error);
      }
    },

    update: async (input) => {
      requireNonBlank(input.id, "id");
      requireNonBlank(input.userId, "userId");
      const changes = {
        ...(input.title === undefined
          ? {}
          : { title: normalizeTodoTitle(input.title) }),
        ...(input.note === undefined
          ? {}
          : { note: normalizeTodoNote(input.note) }),
        ...(input.dueDate === undefined
          ? {}
          : { dueDate: normalizeTodoDueDate(input.dueDate) }),
        ...(input.tags === undefined
          ? {}
          : { tags: normalizeTodoTags(input.tags) }),
        ...(input.sourceUrl === undefined
          ? {}
          : { sourceUrl: normalizeTodoSourceUrl(input.sourceUrl) }),
        ...(input.status === undefined ? {} : { status: input.status }),
      };
      if (Object.keys(changes).length === 0) {
        throw new InvalidRepositoryInputError("to-do update changes nothing");
      }
      if (input.status !== undefined && !TODO_STATUSES.includes(input.status)) {
        throw new InvalidRepositoryInputError("status must be open or done");
      }
      try {
        const [item] = await database
          .update(todos)
          .set({ ...changes, updatedAt: dependencies.now() })
          .where(and(eq(todos.id, input.id), eq(todos.userId, input.userId)))
          .returning();
        return item ?? null;
      } catch (error) {
        return mapTodoMutationError(error);
      }
    },
  };
};
