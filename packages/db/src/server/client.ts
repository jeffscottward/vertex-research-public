// What: Postgres clients: createNodeDatabase for scripts/workers, createRequestDatabase with persistent pg.Pool (Node) or bounded per-request Client (Workers).
// Used by: packages/db/src/server/request-scope.ts, scripts/database/index.ts, packages/jobs/src/server/pilot-worker.ts.
// See: docs/debugging.md#symptom--where-to-look (RequestDatabaseCapacityError, REQUEST_DATABASE_POOL_MAX_CONNECTIONS).
import { Client, Pool } from "pg";
import { normalizePlanetScaleSystemRoot } from "./connection-string.ts";
import {
  assertSafeRequestConnectionString,
  assertSupportedRuntimeNegotiation,
  type DatabaseExecutor,
  type DatabaseResource,
  DEFAULT_REQUEST_CONNECTION_TIMEOUT_MILLISECONDS,
  drizzleDatabase,
  emitRequestDatabaseDiagnostic,
  REQUEST_DATABASE_CLIENT_CLOSE_ERROR_DIAGNOSTIC,
  REQUEST_DATABASE_CLIENT_ERROR_DIAGNOSTIC,
  REQUEST_QUERY_TIMEOUT_MILLISECONDS,
  RequestDatabaseCapacityError,
  type RequestDatabaseDiagnosticSink,
  type Transaction,
} from "./request-database-shared.ts";
import { acquirePooledRequestDatabase } from "./request-pool.ts";
import {
  acquireRequestSlot,
  adoptRequestSlot,
  REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS,
  type RequestSlotLease,
  releaseRequestSlot,
} from "./request-slots.ts";

// biome-ignore lint/performance/noBarrelFile: Re-exports shared client types/errors extracted to avoid an import cycle with request-pool.ts.
export {
  type Database,
  type DatabaseExecutor,
  type DatabaseResource,
  RequestDatabaseCapacityError,
  type RequestDatabaseDiagnostic,
  type RequestDatabaseDiagnosticSink,
  type Transaction,
} from "./request-database-shared.ts";

export type DatabaseOptions = Readonly<{
  connectionString: string;
  maxConnections?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  queryTimeoutMillis?: number;
  onError?: (error: Error) => void;
}>;

export type RequestDatabaseOptions = Pick<
  DatabaseOptions,
  "connectionString" | "connectionTimeoutMillis" | "maxConnections"
> &
  Readonly<{
    diagnosticSink?: RequestDatabaseDiagnosticSink;
    /** URL path of the request (no query string); named when its slot is reclaimed. */
    route?: string;
    /** Optional request abort signal forwarded to request-slot admission. */
    signal?: AbortSignal | undefined;
    /** Explicit override for persistent Node pg.Pool mode; defaults to VERTEX_WEB_DB_POOL === "1". */
    usePool?: boolean | undefined;
  }>;

export const createNodeDatabase = (
  options: DatabaseOptions
): DatabaseResource => {
  const connectionString = normalizePlanetScaleSystemRoot(
    options.connectionString
  );
  assertSupportedRuntimeNegotiation(connectionString);
  const pool = new Pool({
    connectionString,
    ...(options.maxConnections === undefined
      ? {}
      : { max: options.maxConnections }),
    ...(options.idleTimeoutMillis === undefined
      ? {}
      : { idleTimeoutMillis: options.idleTimeoutMillis }),
    ...(options.connectionTimeoutMillis === undefined
      ? {}
      : { connectionTimeoutMillis: options.connectionTimeoutMillis }),
    ...(options.queryTimeoutMillis === undefined
      ? {}
      : { query_timeout: options.queryTimeoutMillis }),
  });
  if (options.onError !== undefined) {
    pool.on("error", options.onError);
  }

  return {
    close: async () => {
      await pool.end();
    },
    db: drizzleDatabase(pool),
  };
};

export const REQUEST_DATABASE_CLOSE_TIMEOUT_MILLISECONDS = 5000;
// Reported for a request that names no route (the operator app, direct callers).
const ROUTE_NOT_GIVEN = "route-not-given";

const endWithinCloseTimeout = async (client: Client): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.end(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Request database client end timed out"));
        }, REQUEST_DATABASE_CLOSE_TIMEOUT_MILLISECONDS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

type RequestClientLifecycle = Readonly<{
  close: () => Promise<void>;
  /** True once this request ends its client on purpose: socket errors after that are noise. */
  isClosing: () => boolean;
}>;

// Owns the end of one request client: `close` (end, and destroy when end fails or hangs) and
// the age limit. Both free the slot once.
const manageRequestClient = (
  client: Client,
  lease: RequestSlotLease,
  diagnosticSink: RequestDatabaseDiagnosticSink | undefined
): RequestClientLifecycle => {
  let closing = false;
  let closePromise: Promise<void> | undefined;
  // At the maximum age the request ends its own client. In workerd only the request that
  // opened a socket can end it, and its timers run while it is alive, also when its handler
  // waits for good on something another request owns.
  const ageLimit = setTimeout(() => {
    closing = true;
    // `close` clears this timer, so no close has started: a later close has nothing to end.
    closePromise = Promise.resolve();
    emitRequestDatabaseDiagnostic(diagnosticSink, {
      ageSeconds: REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS / 1000,
      code: "REQUEST_DATABASE_SLOT_RECLAIMED",
      route: lease.route,
    });
    try {
      client.connection.stream.destroy();
    } catch {
      // The socket is already unusable; freeing the slot is what matters.
    }
    releaseRequestSlot(lease);
  }, REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS);
  const close = (): Promise<void> => {
    closing = true;
    clearTimeout(ageLimit);
    closePromise ??= (async (): Promise<void> => {
      try {
        await endWithinCloseTimeout(client);
      } catch (error) {
        emitRequestDatabaseDiagnostic(
          diagnosticSink,
          REQUEST_DATABASE_CLIENT_CLOSE_ERROR_DIAGNOSTIC
        );
        try {
          // The forced disconnect pg's own end() uses for a hung query; nothing waits on the peer.
          client.connection.stream.destroy();
        } catch {
          // The socket is already unusable; releasing admission below is what matters.
        }
        throw error;
      } finally {
        // Release on every path: a rejected or hung end() used to leak the slot for the isolate's
        // lifetime. Release is once per lease, so a slot that was reclaimed is not freed twice.
        releaseRequestSlot(lease);
      }
    })();
    return closePromise;
  };
  return Object.freeze({ close, isClosing: () => closing });
};

export const createRequestDatabase = async (
  options: RequestDatabaseOptions
): Promise<DatabaseResource> => {
  if (options.usePool ?? process.env["VERTEX_WEB_DB_POOL"] === "1") {
    return acquirePooledRequestDatabase(options);
  }
  assertSafeRequestConnectionString(options.connectionString);
  const diagnosticSink = options.diagnosticSink;
  const connectionString = normalizePlanetScaleSystemRoot(
    options.connectionString
  );
  assertSupportedRuntimeNegotiation(connectionString);
  const lease = await acquireRequestSlot({
    onReclaim: ({ ageSeconds, route }) =>
      emitRequestDatabaseDiagnostic(diagnosticSink, {
        ageSeconds,
        code: "REQUEST_DATABASE_SLOT_RECLAIMED",
        route,
      }),
    route: options.route ?? ROUTE_NOT_GIVEN,
    signal: options.signal,
  });
  if (lease === null || !adoptRequestSlot(lease, options.signal)) {
    throw new RequestDatabaseCapacityError();
  }
  const connectionTimeoutMillis =
    options.connectionTimeoutMillis ??
    DEFAULT_REQUEST_CONNECTION_TIMEOUT_MILLISECONDS;
  let client: Client;
  try {
    client = new Client({
      connectionString,
      connectionTimeoutMillis,
      query_timeout: REQUEST_QUERY_TIMEOUT_MILLISECONDS,
    });
  } catch (error) {
    releaseRequestSlot(lease);
    throw error;
  }
  const lifecycle = manageRequestClient(client, lease, diagnosticSink);
  client.on("error", () => {
    // The listener stays attached (an unhandled "error" event throws). Once this
    // request ends its own client, socket errors are teardown noise: on Workers
    // (pg-cloudflare 1.4.1), the read loop rejects "This socket has been closed." after
    // every end(). A real close failure is reported as CLIENT_CLOSE_ERROR instead.
    if (lifecycle.isClosing()) return;
    return emitRequestDatabaseDiagnostic(
      diagnosticSink,
      REQUEST_DATABASE_CLIENT_ERROR_DIAGNOSTIC
    );
  });
  const close = lifecycle.close;
  try {
    await client.connect();
  } catch (error) {
    try {
      await close();
    } catch {
      // The central close path reports the end failure.
    }
    throw error;
  }

  try {
    return {
      close,
      db: drizzleDatabase(client),
    };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
};

export const withTransaction = async <Result>(
  database: DatabaseExecutor,
  operation: (transaction: Transaction) => Promise<Result>
): Promise<Result> => database.transaction(operation);
