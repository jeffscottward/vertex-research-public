// What: Persistent process-level pg.Pool cache for Node.js web request scopes (QuantVPS P0-1).
// Used by: packages/db/src/server/client.ts#createRequestDatabase when VERTEX_WEB_DB_POOL=1 or usePool=true.
// See: docs/vertex-rebuild/designs/vertex-web-node-runtime/design.md (Section 2).
import { timingSafeEqual } from "node:crypto";
import { Pool } from "pg";
import { normalizePlanetScaleSystemRoot } from "./connection-string.ts";
import {
  assertSafeRequestConnectionString,
  type Database,
  type DatabaseResource,
  drizzleDatabase,
  isCloudflareRuntime,
  REQUEST_QUERY_TIMEOUT_MILLISECONDS,
  RequestDatabaseCapacityError,
} from "./request-database-shared.ts";

/** Default pool size for persistent Node web server (leaves 17+ of 29 non-superuser slots free on QuantVPS). */
export const DEFAULT_REQUEST_POOL_MAX_CONNECTIONS = 12;

/** Hard upper bound on persistent web pool size (budgeted against vertex-postgres max_connections=32). */
export const MAX_REQUEST_POOL_CONNECTIONS = 16;

/** Idle pooled clients close after 30 s to free Postgres backends during quiet windows. */
export const DEFAULT_REQUEST_POOL_IDLE_TIMEOUT_MILLISECONDS = 30_000;

/** Bound pool checkout wait to match the legacy capacity wait before failing fast. */
export const DEFAULT_REQUEST_POOL_CONNECTION_TIMEOUT_MILLISECONDS = 2000;

/** Maximum distinct connectionString/option pools cached in one persistent Node process. */
export const MAX_CACHED_REQUEST_POOLS = 8;

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/u;

declare global {
  var __VERTEX_CLOSE_DB_POOLS__: (() => Promise<void>) | undefined;
}

type SharedPoolEntry = Readonly<{
  db: Database;
  matches: (
    connectionString: string,
    maxConnections: number,
    connectionTimeoutMillis: number
  ) => boolean;
  pool: Pool;
}>;

export type PooledRequestDatabaseOptions = Readonly<{
  connectionString: string;
  connectionTimeoutMillis?: number | undefined;
  maxConnections?: number | undefined;
  signal?: AbortSignal | undefined;
}>;

const sharedPools: SharedPoolEntry[] = [];

const sameConnectionString = (left: string, right: string): boolean => {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
};

export const parseRequestPoolMaxConnections = (
  explicit: number | undefined,
  envValue: string | undefined
): number => {
  if (explicit !== undefined) {
    if (
      !Number.isInteger(explicit) ||
      explicit < 1 ||
      explicit > MAX_REQUEST_POOL_CONNECTIONS
    ) {
      throw new TypeError(
        `Request database pool maxConnections must be an integer between 1 and ${MAX_REQUEST_POOL_CONNECTIONS}`
      );
    }
    return explicit;
  }
  if (envValue === undefined) return DEFAULT_REQUEST_POOL_MAX_CONNECTIONS;
  if (!POSITIVE_INTEGER_PATTERN.test(envValue)) {
    throw new TypeError(
      `VERTEX_WEB_DB_POOL_MAX must be an integer between 1 and ${MAX_REQUEST_POOL_CONNECTIONS}`
    );
  }
  const parsed = Number(envValue);
  if (parsed > MAX_REQUEST_POOL_CONNECTIONS) {
    throw new TypeError(
      `VERTEX_WEB_DB_POOL_MAX must be an integer between 1 and ${MAX_REQUEST_POOL_CONNECTIONS}`
    );
  }
  return parsed;
};

/** Closes every cached request pool during graceful shutdown or test cleanup. */
export const closeAllPooledRequestDatabases = async (): Promise<void> => {
  const entries = sharedPools.splice(0);
  await Promise.allSettled(entries.map((entry) => entry.pool.end()));
};

const noopClose = async (): Promise<void> => undefined;

/**
 * Acquires a Drizzle database handle backed by a process-wide persistent `pg.Pool`.
 * Each query and `db.transaction(...)` checks out and returns a `PoolClient` automatically,
 * so concurrent requests and transactions never interleave and `close()` is a safe no-op.
 */
export const acquirePooledRequestDatabase = (
  options: PooledRequestDatabaseOptions
): DatabaseResource => {
  if (isCloudflareRuntime()) {
    throw new TypeError(
      "Persistent request database pools are not supported in Cloudflare Workers"
    );
  }
  if (options.signal?.aborted === true) {
    throw new RequestDatabaseCapacityError();
  }
  assertSafeRequestConnectionString(options.connectionString);
  const connectionString = normalizePlanetScaleSystemRoot(
    options.connectionString
  );
  const maxConnections = parseRequestPoolMaxConnections(
    options.maxConnections,
    process.env["VERTEX_WEB_DB_POOL_MAX"]
  );
  const connectionTimeoutMillis =
    options.connectionTimeoutMillis ??
    DEFAULT_REQUEST_POOL_CONNECTION_TIMEOUT_MILLISECONDS;
  let entry = sharedPools.find((candidate) =>
    candidate.matches(connectionString, maxConnections, connectionTimeoutMillis)
  );
  if (entry === undefined) {
    if (sharedPools.length >= MAX_CACHED_REQUEST_POOLS) {
      throw new RangeError(
        `Request database pool cache limit (${MAX_CACHED_REQUEST_POOLS}) exceeded`
      );
    }
    const pool = new Pool({
      connectionString,
      connectionTimeoutMillis,
      idleTimeoutMillis: DEFAULT_REQUEST_POOL_IDLE_TIMEOUT_MILLISECONDS,
      max: maxConnections,
      query_timeout: REQUEST_QUERY_TIMEOUT_MILLISECONDS,
    });
    // Stateless process-level listener: never retain a per-request diagnosticSink or Request object.
    pool.on("error", () => {
      process.stderr.write("VERTEX_DB_POOL_IDLE_ERROR\n");
    });
    entry = Object.freeze({
      db: drizzleDatabase(pool),
      matches: (candidateUrl, candidateMax, candidateTimeout) =>
        candidateMax === maxConnections &&
        candidateTimeout === connectionTimeoutMillis &&
        sameConnectionString(candidateUrl, connectionString),
      pool,
    });
    sharedPools.push(entry);
    globalThis.__VERTEX_CLOSE_DB_POOLS__ = closeAllPooledRequestDatabases;
  }

  return {
    close: noopClose,
    db: entry.db,
  };
};
