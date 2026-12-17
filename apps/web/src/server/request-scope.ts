// What: Per-request composition root: env, database scope, auth and email port for one web request.
// Used by: apps/web/src/app/api/orpc/[...rest]/route.ts, app/api/auth/[...all]/handler.ts, app/api/auth/strict-sign-out/handler.ts.
// See: docs/debugging.md#symptom--where-to-look; packages/db/src/server/request-scope.ts#openRequestScope.
import { resolveApiRequestId } from "@darkfactory/api/server";
import { createAuth, type DarkFactoryAuth } from "@darkfactory/auth/server";
import { composeDatabaseProfile } from "@darkfactory/config/database";
import { parseServerEnv, type ServerEnv } from "@darkfactory/config/server";
import {
  type BackgroundTaskScheduler,
  type Database,
  type DatabaseRequestScope,
  openRequestScope,
  RequestDatabaseCapacityError,
  requestDatabaseCapacityResponse,
} from "@darkfactory/db/server";
import { selectEmailPort } from "@darkfactory/email/server";
import type { StructuredEventSink } from "@darkfactory/observability";
import {
  createEvlogSink,
  initializeEvlog,
} from "@darkfactory/observability/server/evlog";

import { resolveEmailPreviewOptions } from "../lib/email-preview-options.ts";
import { createRequestDatabaseDiagnosticSink } from "../lib/request-database-diagnostics.ts";
import { resolveDatabaseRequestBinding } from "./database-binding.ts";

export type WebRequestScope = Readonly<{
  env: ServerEnv;
  /** Also used for the span, context and `x-request-id` response header. */
  requestId: string;
  sink: StructuredEventSink;
  db: Database;
  auth: DarkFactoryAuth;
  /** Tracked: drained before the connection closes. Use the raw `waitUntil` for non-DB work. */
  schedule: BackgroundTaskScheduler;
  /** Releases the request DB connection and concurrency slot early before slow non-DB HTTP waits. */
  releaseDatabaseScope?: () => Promise<void>;
}>;

const withRequestIdHeader = (
  response: Response,
  requestId: string
): Response => {
  // Copy rather than mutate: platform and redirect responses carry immutable headers.
  const headers = new Headers(response.headers);
  headers.set("x-request-id", requestId);
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};

const ORPC_PATH_PREFIX = "/api/orpc/";
const ROUTE_SEGMENT = /^[A-Za-z0-9_.-]{1,64}$/u;

/**
 * Names a request in request-database.slot-reclaimed without anything secret: oRPC paths are
 * procedure names; any other path keeps its first three segments, so a token in a path (Better
 * Auth's /api/auth/reset-password/<token>) never reaches a log. A segment that is not a plain
 * name becomes ":param"; the query string is never used.
 */
export const requestRouteLabel = (url: string): string => {
  const { pathname } = new URL(url);
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const kept = pathname.startsWith(ORPC_PATH_PREFIX)
    ? segments.slice(0, 6)
    : segments.slice(0, 3);
  const named = kept.map((segment) =>
    ROUTE_SEGMENT.test(segment) ? segment : ":param"
  );
  return `/${named.join("/")}`;
};

/**
 * The single composition root for a DB-backed web request: env, request id,
 * evlog sink, request database (Hyperdrive-aware, capped in
 * packages/db/src/server/client.ts), email, Better Auth, then `run`.
 * Capacity exhaustion becomes the shared 503; finalization (drain tracked
 * tasks, close once) goes to `waitUntil` and falls back to being awaited.
 */
export const withRequestScope = async (
  request: Request,
  waitUntil: BackgroundTaskScheduler,
  run: (scope: WebRequestScope) => Promise<Response>,
  /**
   * The parent page's id, passed only by in-process dispatch
   * (apps/web/src/lib/server-internal-dispatch.ts). Route exports never
   * forward a third argument, so a network client cannot set it.
   */
  internalParentRequestId?: string
): Promise<Response> => {
  const env = parseServerEnv(process.env);
  const requestId = resolveApiRequestId(
    request,
    internalParentRequestId === undefined
      ? {}
      : { requestId: internalParentRequestId }
  );
  const connectionString = composeDatabaseProfile(
    env,
    resolveDatabaseRequestBinding()
  ).connection.connectionString;
  const sink = createEvlogSink({
    executionContext: { waitUntil },
    request,
    runtime: initializeEvlog({ serviceName: env.OTEL_SERVICE_NAME }),
  });

  let database: DatabaseRequestScope;
  try {
    database = await openRequestScope({
      connectionString,
      diagnosticSink: createRequestDatabaseDiagnosticSink({
        requestId,
        scheduleBackgroundTask: waitUntil,
        sink,
      }),
      // Named in request-database.slot-reclaimed when this slot is reclaimed.
      route: requestRouteLabel(request.url),
      schedule: waitUntil,
      signal: request.signal,
    });
  } catch (error) {
    if (error instanceof RequestDatabaseCapacityError) {
      return withRequestIdHeader(requestDatabaseCapacityResponse(), requestId);
    }
    throw error;
  }

  try {
    const previewOptions = resolveEmailPreviewOptions(env);
    const email = selectEmailPort({
      environment: env.APP_ENV,
      from: env.EMAIL_FROM,
      previewBinding: previewOptions?.binding,
      previewCaptureEndpoint: previewOptions?.captureEndpoint,
      previewDirectory: previewOptions?.authDirectory,
      resendApiKey: env.RESEND_API_KEY,
      transport: env.EMAIL_TRANSPORT,
      trustedAppOrigin: env.APP_URL,
    });
    const auth = createAuth({
      baseURL: env.BETTER_AUTH_URL,
      database: database.db,
      email,
      observability: { requestId, sink },
      operatorEmails: env.VERTEX_OPERATOR_EMAILS,
      passwordBreachCheck: env.APP_ENV !== "test",
      rateLimitEnabled: env.APP_ENV !== "test",
      scheduleBackgroundTask: database.schedule,
      secondFactor: env.AUTH_SECOND_FACTOR,
      secret: env.BETTER_AUTH_SECRET,
      signUp: env.AUTH_SIGN_UP,
      trustedOrigins: [env.APP_URL],
    });
    const response = await run({
      auth,
      db: database.db,
      env,
      releaseDatabaseScope: database.finalize,
      requestId,
      schedule: database.schedule,
      sink,
    });
    return withRequestIdHeader(response, requestId);
  } finally {
    // Scheduling (not awaiting) keeps drain+close off the response path, so
    // response timing does not reveal whether auth scheduled email work.
    const finalization = database.finalize();
    try {
      waitUntil(finalization);
    } catch {
      await finalization;
    }
  }
};
