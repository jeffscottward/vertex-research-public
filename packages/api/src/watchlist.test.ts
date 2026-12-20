import {
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
  type SafeAuthSession,
} from "@darkfactory/auth/server";
import type { WatchlistItem } from "@darkfactory/db/schema";
import {
  DatabaseConflictError,
  DatabasePersistenceError,
  InvalidRepositoryInputError,
  type Repositories,
  type UpdateWatchlistItemInput,
  type WatchlistRepository,
} from "@darkfactory/db/server";
import { ORPCError } from "@orpc/client";
import { call } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";

import { createApiClient } from "./client.ts";
import {
  partitionWatchlistSymbols,
  splitWatchlistPaste,
  WatchlistAddInputSchema,
  WatchlistBuyZoneSchema,
  WatchlistUpdateInputSchema,
} from "./contracts/watchlist.ts";
import { createApiContext } from "./server/context.ts";
import { handleApiRequest } from "./server/handler.ts";
import { appRouter } from "./server/router.ts";

const at = new Date("2026-01-02T03:04:05.000Z");
const row = (
  userId: string,
  symbol: string,
  overrides: Partial<WatchlistItem> = {}
): WatchlistItem => ({
  buyZoneHigh: null,
  buyZoneLow: null,
  createdAt: at,
  id: `${userId}-${symbol}`,
  note: null,
  symbol,
  updatedAt: at,
  userId,
  ...overrides,
});

// In-memory owner-scoped repository standing in for Postgres.
const memoryRepository = (): WatchlistRepository & {
  rows: WatchlistItem[];
} => {
  const rows: WatchlistItem[] = [];
  return {
    addMany: vi.fn(async (userId: string, symbols: readonly string[]) => {
      const added: WatchlistItem[] = [];
      const existing: string[] = [];
      for (const symbol of symbols) {
        if (
          rows.some((item) => item.userId === userId && item.symbol === symbol)
        ) {
          existing.push(symbol);
        } else {
          const item = row(userId, symbol);
          rows.push(item);
          added.push(item);
        }
      }
      return { added, existing };
    }),
    listByUser: vi.fn(async (userId: string) => {
      return rows
        .filter((item) => item.userId === userId)
        .sort((a, b) => a.symbol.localeCompare(b.symbol));
    }),
    remove: vi.fn(async (id: string, userId: string) => {
      const index = rows.findIndex(
        (item) => item.id === id && item.userId === userId
      );
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    }),
    rows,
    update: vi.fn(async (input: UpdateWatchlistItemInput) => {
      const index = rows.findIndex(
        (item) => item.id === input.id && item.userId === input.userId
      );
      if (index < 0) return null;
      const next = {
        ...rows[index]!,
        ...(input.note === undefined ? {} : { note: input.note }),
        ...(input.buyZone === undefined
          ? {}
          : { buyZoneHigh: input.buyZone.high, buyZoneLow: input.buyZone.low }),
      };
      rows[index] = next;
      return next;
    }),
  };
};

const session = (userId: string): SafeAuthSession => ({
  principal: { role: "member", status: "active", userId },
  session: {
    createdAt: at,
    expiresAt: new Date("2026-01-03T03:04:05.000Z"),
    id: `session-${userId}`,
    ipAddress: null,
    updatedAt: at,
    userAgent: null,
    userId,
  },
  user: {
    createdAt: at,
    email: `${userId}@domain.test`,
    emailVerified: true,
    id: userId,
    image: null,
    name: userId,
    role: "member",
    status: "active",
    updatedAt: at,
  },
});

const clientFor = (
  requestSession: SafeAuthSession | null,
  watchlist?: WatchlistRepository
) => {
  const repositories: Repositories = {
    addresses: {} as Repositories["addresses"],
    adminUsers: {} as Repositories["adminUsers"],
    dashboard: {} as Repositories["dashboard"],
    featureItems: {} as Repositories["featureItems"],
    profiles: {} as Repositories["profiles"],
    userPreferences: {} as Repositories["userPreferences"],
    ...(watchlist === undefined ? {} : { watchlist }),
  };
  const fetch = async (request: Request): Promise<Response> => {
    const denied = () =>
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401);
    const context = createApiContext(request, {
      capabilities: {
        ai: false,
        analytics: false,
        emailDelivery: false,
        telemetryExport: false,
      },
      repositories,
      requestId: "request-1",
      requireRole: async () => {
        throw denied();
      },
      requireSession: async () => {
        if (requestSession === null) throw denied();
        return requestSession;
      },
    });
    return handleApiRequest(request, context);
  };
  return createApiClient({ baseUrl: "https://darkfactory.localhost", fetch });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: string,
  status: number,
  message?: RegExp
): Promise<void> => {
  try {
    await promise;
    throw new Error("Expected the oRPC call to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(ORPCError);
    expect(error).toMatchObject({ code, status });
    if (message !== undefined)
      expect(error).toMatchObject({ message: expect.stringMatching(message) });
  }
};

describe("watchlist contract helpers", () => {
  it("splits pasted text on commas, spaces and newlines", () =>
    expect(splitWatchlistPaste("aaa, bbb.x\nCCC\t ddd;EEE,,")).toEqual([
      "aaa",
      "bbb.x",
      "CCC",
      "ddd",
      "EEE",
    ]));

  it("normalizes, dedupes and reports invalid symbols instead of dropping them", () =>
    expect(
      partitionWatchlistSymbols([
        "aaa",
        "AAA ",
        "bbb.x",
        "1BAD",
        "A$",
        "1BAD",
        "",
      ])
    ).toEqual({
      rejected: ["1BAD", "A$"],
      symbols: ["AAA", "BBB.X"],
    }));

  it("accepts decimal strings or numbers and enforces 0 < low <= high", () => {
    expect(WatchlistBuyZoneSchema.parse({ high: "12", low: 10.5 })).toEqual({
      high: "12",
      low: "10.5",
    });
    expect(WatchlistBuyZoneSchema.parse({ high: "5", low: "5" })).toEqual({
      high: "5",
      low: "5",
    });
    expect(WatchlistBuyZoneSchema.parse({ high: "7", low: null })).toEqual({
      high: "7",
      low: null,
    });

    for (const zone of [
      { high: "10", low: "12" },
      { high: 1, low: 0 },
      { high: null, low: "-1" },
      { high: null, low: "1e3" },
    ]) {
      expect(WatchlistBuyZoneSchema.safeParse(zone).success).toBe(false);
    }
  });

  it("rejects owner fields, empty updates and oversized batches", () => {
    expect(
      WatchlistAddInputSchema.safeParse({ symbols: ["AAA"], userId: "x" })
        .success
    ).toBe(false);
    expect(
      WatchlistAddInputSchema.safeParse({ symbols: new Array(201).fill("AAA") })
        .success
    ).toBe(false);
    expect(WatchlistUpdateInputSchema.safeParse({ id: "a" }).success).toBe(
      false
    );
    expect(
      WatchlistUpdateInputSchema.safeParse({ id: "a", note: "n".repeat(501) })
        .success
    ).toBe(false);
    return expect(
      WatchlistUpdateInputSchema.parse({ id: "a", note: "  " })
    ).toEqual({ id: "a", note: null });
  });
});

describe("watchlist RPC", () => {
  it("rejects unauthenticated calls before touching storage", async () => {
    const repository = memoryRepository();
    const client = clientFor(null, repository);
    await expectCode(client.watchlist.list({}), "UNAUTHORIZED", 401);
    await expectCode(
      client.watchlist.add({ symbols: ["AAA"] }),
      "UNAUTHORIZED",
      401
    );
    await expectCode(
      client.watchlist.update({ id: "x", note: "n" }),
      "UNAUTHORIZED",
      401
    );
    await expectCode(client.watchlist.remove({ id: "x" }), "UNAUTHORIZED", 401);
    expect(repository.listByUser).not.toHaveBeenCalled();
    return expect(repository.addMany).not.toHaveBeenCalled();
  });

  it("adds, dedupes and returns rejected tokens for the session user", async () => {
    const repository = memoryRepository();
    const client = clientFor(session("user-a"), repository);
    const first = await client.watchlist.add({
      symbols: ["aaa", "bbb.x", "AAA", "1BAD"],
    });
    expect(first.added).toEqual(["AAA", "BBB.X"]);
    expect(first.existing).toEqual([]);
    expect(first.rejected).toEqual(["1BAD"]);
    expect(first.items.map((item) => item.symbol)).toEqual(["AAA", "BBB.X"]);
    const second = await client.watchlist.add({ symbols: ["bbb.x", "CCC"] });
    expect(second.added).toEqual(["CCC"]);
    expect(second.existing).toEqual(["BBB.X"]);
    return expect(repository.addMany).toHaveBeenLastCalledWith("user-a", [
      "BBB.X",
      "CCC",
    ]);
  });

  it("does not call storage when every token is invalid", async () => {
    const repository = memoryRepository();
    const result = await clientFor(session("user-a"), repository).watchlist.add(
      { symbols: ["$$", "9"] }
    );
    expect(result).toMatchObject({
      added: [],
      existing: [],
      items: [],
      rejected: ["$$", "9"],
    });
    return expect(repository.addMany).not.toHaveBeenCalled();
  });

  it("isolates users: no cross-user reads, edits or removals", async () => {
    const repository = memoryRepository();
    repository.rows.push(row("user-a", "AAA"), row("user-b", "BBB.X"));
    const clientA = clientFor(session("user-a"), repository);
    expect(
      (await clientA.watchlist.list({})).items.map((item) => item.symbol)
    ).toEqual(["AAA"]);
    await expectCode(
      clientA.watchlist.update({ id: "user-b-BBB.X", note: "x" }),
      "NOT_FOUND",
      404
    );
    await expectCode(
      clientA.watchlist.remove({ id: "user-b-BBB.X" }),
      "NOT_FOUND",
      404
    );
    expect(
      repository.rows.find((item) => item.userId === "user-b")?.note
    ).toBeNull();
    return expect(repository.update).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-a" })
    );
  });

  it("edits note and buy zone, validates bounds and removes", async () => {
    const repository = memoryRepository();
    repository.rows.push(row("user-a", "AAA"));
    const client = clientFor(session("user-a"), repository);
    const updated = await client.watchlist.update({
      buyZone: { high: 12.5, low: "10" },
      id: "user-a-AAA",
      note: "base",
    });
    expect(updated).toMatchObject({
      buyZoneHigh: "12.5",
      buyZoneLow: "10",
      note: "base",
      symbol: "AAA",
    });
    expect(updated).not.toHaveProperty("userId");
    await expectCode(
      client.watchlist.update({
        buyZone: { high: "12", low: "13" },
        id: "user-a-AAA",
      }),
      "BAD_REQUEST",
      400
    );
    await expect(
      client.watchlist.remove({ id: "user-a-AAA" })
    ).resolves.toEqual({ id: "user-a-AAA", removed: true });
    return expect(repository.rows).toEqual([]);
  });

  it("reports storage unavailable when the repository is not wired", async () =>
    await expectCode(
      clientFor(session("user-a")).watchlist.list({}),
      "STORAGE_ERROR",
      503,
      /^Watchlist data could not be read or saved: no database is connected to this server \(checked at \d\d:\d\d UTC\)\. Nothing was changed\./
    ));

  it("names read and change database errors with the UTC time; code faults stay 500", async () => {
    const timeout = {
      ...memoryRepository(),
      listByUser: vi.fn(async () => {
        throw new DatabasePersistenceError("watchlist list");
      }),
    };
    await expectCode(
      clientFor(session("user-a"), timeout).watchlist.list({}),
      "STORAGE_ERROR",
      503,
      /^Watchlist data could not be read: the database returned an error at \d\d:\d\d UTC\. Nothing was changed\. Try again\.$/
    );
    const failedRemove = {
      ...memoryRepository(),
      remove: vi.fn(async () => {
        throw new DatabasePersistenceError("watchlist remove");
      }),
    };
    await expectCode(
      clientFor(session("user-a"), failedRemove).watchlist.remove({
        id: "user-a-AAA",
      }),
      "STORAGE_ERROR",
      503,
      /^Watchlist change failed: the database returned an error at \d\d:\d\d UTC\. Reload to check whether the change was saved\.$/
    );
    const fault = {
      ...memoryRepository(),
      listByUser: vi.fn(async () => {
        throw new Error("boom");
      }),
    };
    await expectCode(
      clientFor(session("user-a"), fault).watchlist.list({}),
      "INTERNAL_SERVER_ERROR",
      500
    );
  });

  it("covers null note normalization, auth error mapping, and repository write error mappings", async () => {
    expect(
      WatchlistUpdateInputSchema.parse({ id: "user-a-AAA", note: null })
    ).toEqual({ id: "user-a-AAA", note: null });

    const repository = memoryRepository();
    repository.rows.push(row("user-a", "AAA"));

    // Update with buyZone only (note omitted)
    const buyZoneOnly = await clientFor(
      session("user-a"),
      repository
    ).watchlist.update({
      buyZone: { high: "12", low: "10" },
      id: "user-a-AAA",
    });
    expect(buyZoneOnly.buyZoneLow).toBe("10");

    // addMany InvalidRepositoryInputError -> VALIDATION_ERROR (400)
    const invalidAdd = {
      ...memoryRepository(),
      addMany: vi.fn(async () => {
        throw new InvalidRepositoryInputError("bad watchlist input");
      }),
    };
    await expectCode(
      clientFor(session("user-a"), invalidAdd).watchlist.add({
        symbols: ["AAA"],
      }),
      "VALIDATION_ERROR",
      422
    );

    // update DatabaseConflictError -> CONFLICT (409)
    const conflictUpdate = {
      ...memoryRepository(),
      update: vi.fn(async () => {
        throw new DatabaseConflictError("duplicate");
      }),
    };
    await expectCode(
      clientFor(session("user-a"), conflictUpdate).watchlist.update({
        id: "user-a-AAA",
        note: "conflict",
      }),
      "CONFLICT",
      409
    );

    const clientWithAuthError = (error: Error) =>
      createApiClient({
        baseUrl: "https://darkfactory.localhost",
        fetch: async (request: Request) =>
          handleApiRequest(
            request,
            createApiContext(request, {
              capabilities: {
                ai: false,
                analytics: false,
                emailDelivery: false,
                telemetryExport: false,
              },
              repositories: {
                addresses: {} as Repositories["addresses"],
                adminUsers: {} as Repositories["adminUsers"],
                dashboard: {} as Repositories["dashboard"],
                featureItems: {} as Repositories["featureItems"],
                profiles: {} as Repositories["profiles"],
                userPreferences: {} as Repositories["userPreferences"],
                watchlist: repository,
              },
              requestId: "request-auth-err",
              requireRole: async () => {
                throw error;
              },
              requireSession: async () => {
                throw error;
              },
            })
          ),
      });
    await expectCode(
      clientWithAuthError(
        new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.FORBIDDEN, 403)
      ).watchlist.list({}),
      "FORBIDDEN",
      403
    );
    await expectCode(
      clientWithAuthError(new Error("unexpected auth fault")).watchlist.list(
        {}
      ),
      "INTERNAL_SERVER_ERROR",
      500
    );
    const directContext = createApiContext(
      new Request("https://darkfactory.localhost/api/orpc/watchlist/list"),
      {
        capabilities: {
          ai: false,
          analytics: false,
          emailDelivery: false,
          telemetryExport: false,
        },
        repositories: {
          addresses: {} as Repositories["addresses"],
          adminUsers: {} as Repositories["adminUsers"],
          dashboard: {} as Repositories["dashboard"],
          featureItems: {} as Repositories["featureItems"],
          profiles: {} as Repositories["profiles"],
          userPreferences: {} as Repositories["userPreferences"],
          watchlist: repository,
        },
        requestId: "request-direct-auth-err",
        requireRole: async () => {
          throw new Error("unexpected auth fault");
        },
        requireSession: async () => {
          throw new Error("unexpected auth fault");
        },
      }
    );
    await expect(
      call(appRouter.watchlist.list, {}, { context: directContext })
    ).rejects.toThrow("unexpected auth fault");
  });
});
