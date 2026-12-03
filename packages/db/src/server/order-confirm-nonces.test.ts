import { describe, expect, it, vi } from "vitest";
import type { DatabaseExecutor } from "./client.ts";
import {
  createInMemoryOrderConfirmNonceRepository,
  createOrderConfirmNonceRepository,
} from "./order-confirm-nonces.ts";

const makeFakeDb = (
  insertRows: readonly { nonce: string }[],
  deleteImpl: () => Promise<unknown> = async () => []
): { db: DatabaseExecutor; deleteMock: ReturnType<typeof vi.fn> } => {
  const deleteMock = vi.fn(deleteImpl);
  const db = {
    delete: vi.fn(() => ({
      where: deleteMock,
    })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        onConflictDoNothing: vi.fn(() => ({
          returning: vi.fn(async () => insertRows),
        })),
      })),
    })),
  } as unknown as DatabaseExecutor;
  return { db, deleteMock };
};

describe("createOrderConfirmNonceRepository", () => {
  it("returns true on first insert and triggers amortized cleanup", async () => {
    let clock = 1_000_000;
    const { db, deleteMock } = makeFakeDb([{ nonce: "n-1" }]);
    const repo = createOrderConfirmNonceRepository(db, {
      cleanupIntervalMs: 300_000,
      now: () => clock,
    });

    expect(await repo.consume("n-1", new Date(clock + 120_000))).toBe(true);
    expect(deleteMock).toHaveBeenCalledTimes(1);

    clock += 60_000;
    expect(await repo.consume("n-2", new Date(clock + 120_000))).toBe(true);
    expect(deleteMock).toHaveBeenCalledTimes(1);

    clock += 300_000;
    expect(await repo.consume("n-3", new Date(clock + 120_000))).toBe(true);
    expect(deleteMock).toHaveBeenCalledTimes(2);
  });

  it("returns false when nonce already exists and skips cleanup", async () => {
    const { db, deleteMock } = makeFakeDb([]);
    const repo = createOrderConfirmNonceRepository(db);
    expect(await repo.consume("dup", new Date())).toBe(false);
    expect(deleteMock).not.toHaveBeenCalled();

    const { db: dbOk } = makeFakeDb([{ nonce: "default-now" }]);
    const repoDefault = createOrderConfirmNonceRepository(dbOk);
    expect(await repoDefault.consume("default-now", new Date())).toBe(true);
  });

  it("returns true even when amortized cleanup fails and invokes onCleanupError", async () => {
    const boom = new Error("cleanup failed");
    const onCleanupError = vi.fn();
    const { db } = makeFakeDb([{ nonce: "n-1" }], async () => {
      throw boom;
    });
    const repo = createOrderConfirmNonceRepository(db, {
      now: () => 1_000_000,
      onCleanupError,
    });

    expect(await repo.consume("n-1", new Date())).toBe(true);
    expect(onCleanupError).toHaveBeenCalledWith(boom);
  });
});

describe("createInMemoryOrderConfirmNonceRepository", () => {
  it("consumes each nonce at most once", async () => {
    const repo = createInMemoryOrderConfirmNonceRepository();
    expect(await repo.consume("abc", new Date())).toBe(true);
    expect(await repo.consume("abc", new Date())).toBe(false);
    expect(await repo.consume("def", new Date())).toBe(true);
  });
});
