// What: Shared Postgres request-database helpers, types, and runtime/URL guards.
// Used by: packages/db/src/server/client.ts, packages/db/src/server/request-pool.ts.
// See: docs/vertex-rebuild/designs/vertex-web-node-runtime/design.md (Section 2).
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Client, Pool } from "pg";
// biome-ignore lint/performance/noNamespaceImport: Drizzle consumes the complete schema module object as its relational schema.
import * as schema from "../schema/index.ts";

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DatabaseExecutor = Database | Transaction;

export type DatabaseResource = Readonly<{
  db: Database;
  close: () => Promise<void>;
}>;

export type RequestDatabaseDiagnostic =
  | Readonly<{
      code:
        | "REQUEST_DATABASE_CLIENT_ERROR"
        | "REQUEST_DATABASE_CLIENT_CLOSE_ERROR";
    }>
  | Readonly<{
      /** A slot older than REQUEST_DATABASE_SLOT_MAX_AGE_MILLISECONDS was taken back. */
      code: "REQUEST_DATABASE_SLOT_RECLAIMED";
      /** URL path of the request that held the slot; never a query string. */
      route: string;
      ageSeconds: number;
    }>;

export type RequestDatabaseDiagnosticSink = (
  diagnostic: RequestDatabaseDiagnostic
) => void;

export const DEFAULT_REQUEST_CONNECTION_TIMEOUT_MILLISECONDS = 10_000;
export const REQUEST_QUERY_TIMEOUT_MILLISECONDS = 10_000;

const UNSAFE_REQUEST_CONNECTION_STRING_PATTERN = /[\u0000-\u001f]|\u0020$/u;

export const REQUEST_DATABASE_CLIENT_ERROR_DIAGNOSTIC =
  Object.freeze<RequestDatabaseDiagnostic>({
    code: "REQUEST_DATABASE_CLIENT_ERROR",
  });

export const REQUEST_DATABASE_CLIENT_CLOSE_ERROR_DIAGNOSTIC =
  Object.freeze<RequestDatabaseDiagnostic>({
    code: "REQUEST_DATABASE_CLIENT_CLOSE_ERROR",
  });

export class RequestDatabaseCapacityError extends Error {
  override readonly name = "RequestDatabaseCapacityError";

  constructor() {
    super("Request database capacity is exhausted");
  }
}

export const drizzleDatabase = (client: Client | Pool): Database => {
  return drizzle({ client, schema });
};

export const isCloudflareRuntime = (): boolean => {
  // Match pg 8.22's transport selection, including its legacy Response probe.
  if (
    typeof navigator === "object" &&
    navigator !== null &&
    typeof navigator.userAgent === "string"
  ) {
    return navigator.userAgent === "Cloudflare-Workers";
  }
  if (typeof Response !== "function") return false;
  const probeOptions = { cf: { thing: true }, status: 200 };
  const response = new Response(null, probeOptions);
  return (
    "cf" in response &&
    typeof response.cf === "object" &&
    response.cf !== null &&
    "thing" in response.cf &&
    Boolean(response.cf.thing)
  );
};

const parseSslNegotiation = (connectionString: string): string | undefined => {
  let negotiation: string | undefined;
  // Mirror pg-connection-string 2.14's URL preparation and last-value wins.
  // Do not invoke its full parser: that can read certificate files.
  if (connectionString.startsWith("/")) return negotiation;
  try {
    const prepared = / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/iu.test(connectionString)
      ? encodeURI(connectionString).replace(/%25(\d\d)/gu, "%$1")
      : connectionString;
    let parsed: URL;
    try {
      parsed = new URL(prepared, "postgres://base");
    } catch {
      parsed = new URL(
        prepared.replace("@/", "@___DUMMY___/"),
        "postgres://base"
      );
    }
    for (const [key, value] of parsed.searchParams) {
      if (key === "sslnegotiation") negotiation = value;
    }
  } catch {
    throw new TypeError("Cloudflare database connection string is invalid");
  }
  return negotiation;
};

export const assertSupportedRuntimeNegotiation = (
  connectionString: string
): void => {
  if (!isCloudflareRuntime()) return;

  const negotiation = parseSslNegotiation(connectionString);
  // pg also uses this environment fallback for an absent or empty URL value.
  if ((negotiation || process.env["PGSSLNEGOTIATION"]) === "direct") {
    // pg-cloudflare 1.4 releases an outstanding reader during direct TLS.
    // Reject before Client/Pool construction; never weaken or rewrite TLS.
    throw new TypeError(
      "Cloudflare database connections do not support sslnegotiation=direct with the pinned pg driver"
    );
  }
};

export const assertSafeRequestConnectionString = (
  connectionString: string
): void => {
  if (UNSAFE_REQUEST_CONNECTION_STRING_PATTERN.test(connectionString)) {
    throw new TypeError(
      "Request database connection strings cannot contain raw URL controls"
    );
  }

  const queryStart = connectionString.indexOf("?");
  if (queryStart === -1) return;

  const fragmentStart = connectionString.indexOf("#", queryStart + 1);
  const queryEnd =
    fragmentStart === -1 ? connectionString.length : fragmentStart;
  const queryParameters = new URLSearchParams(
    connectionString.slice(queryStart + 1, queryEnd)
  );
  if (queryParameters.has("query_timeout")) {
    throw new TypeError(
      "Request database connection strings cannot set query_timeout"
    );
  }
};

export const emitRequestDatabaseDiagnostic = (
  diagnosticSink: RequestDatabaseDiagnosticSink | undefined,
  diagnostic: RequestDatabaseDiagnostic
): void => {
  try {
    diagnosticSink?.(diagnostic);
  } catch {
    // A diagnostic failure must not turn a handled driver event into a crash.
  }
};
