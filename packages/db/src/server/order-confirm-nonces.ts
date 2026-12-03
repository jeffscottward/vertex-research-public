// What: PostgreSQL-backed single-use nonce store for order confirmation tokens.
// Used by: packages/db/src/server/repositories.ts, packages/api/src/server/vertex-orders.ts.
import { lt, sql } from "drizzle-orm";
import { vertexOrderConfirmNonces } from "../schema/index.ts";
import type { DatabaseExecutor } from "./client.ts";

export interface OrderConfirmNonceRepository {
  consume: (nonce: string, expiresAt: Date) => Promise<boolean>;
}

export interface OrderConfirmNonceRepositoryOptions {
  readonly cleanupIntervalMs?: number;
  readonly now?: () => number;
  readonly onCleanupError?: (error: unknown) => void;
}

const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

export const createOrderConfirmNonceRepository = (
  database: DatabaseExecutor,
  options: OrderConfirmNonceRepositoryOptions = {}
): OrderConfirmNonceRepository => {
  const cleanupIntervalMs =
    options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const onCleanupError = options.onCleanupError;
  let lastCleanupAt = 0;

  return {
    async consume(nonce: string, expiresAt: Date): Promise<boolean> {
      const inserted = await database
        .insert(vertexOrderConfirmNonces)
        .values({ nonce, expiresAt })
        .onConflictDoNothing({ target: vertexOrderConfirmNonces.nonce })
        .returning({ nonce: vertexOrderConfirmNonces.nonce });

      if (inserted.length === 0) {
        return false;
      }

      const currentMs = now();
      if (currentMs - lastCleanupAt >= cleanupIntervalMs) {
        lastCleanupAt = currentMs;
        try {
          await database
            .delete(vertexOrderConfirmNonces)
            .where(
              lt(
                vertexOrderConfirmNonces.expiresAt,
                sql`now() - interval '1 hour'`
              )
            );
        } catch (error) {
          onCleanupError?.(error);
        }
      }

      return true;
    },
  };
};

export const createInMemoryOrderConfirmNonceRepository =
  (): OrderConfirmNonceRepository => {
    const seen = new Set<string>();
    return {
      consume(nonce: string): Promise<boolean> {
        if (seen.has(nonce)) {
          return Promise.resolve(false);
        }
        seen.add(nonce);
        return Promise.resolve(true);
      },
    };
  };
