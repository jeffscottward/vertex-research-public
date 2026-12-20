import { bufferBoundedRequest } from "@darkfactory/api/server";
import { createAuthHandler } from "@darkfactory/auth/server";
import type { BackgroundTaskScheduler } from "@darkfactory/db/server";

import { guardAgentViewerAuth } from "../../../../server/agent-viewer-auth.ts";
import { guardGuestAuth } from "../../../../server/guest-auth.ts";
import { withRequestScope } from "../../../../server/request-scope.ts";

const AUTH_BODY_METHODS: readonly string[] = ["POST", "PUT", "PATCH", "DELETE"];
export const AUTH_REQUEST_MAX_BYTES = 64 * 1024;

export const handleAuthRequest = async (
  request: Request,
  waitUntil: BackgroundTaskScheduler,
  internalParentRequestId?: string
): Promise<Response> => {
  // Bound the body before the scope opens a connection, so oversized input never costs a DB slot.
  const bounded = AUTH_BODY_METHODS.includes(request.method.toUpperCase())
    ? await bufferBoundedRequest(request, AUTH_REQUEST_MAX_BYTES)
    : { request, tooLarge: false };
  if (bounded.tooLarge) {
    return Response.json({ error: "Payload Too Large" }, { status: 413 });
  }
  return await withRequestScope(
    bounded.request,
    waitUntil,
    ({ auth, env, sink, requestId }) => {
      let cachedSession:
        | Promise<Readonly<{
            user: Readonly<{ email: string; role: string }>;
          }> | null>
        | undefined;
      const loadSession = () => {
        cachedSession ??= auth.api
          .getSession({ headers: bounded.request.headers })
          .then((result) =>
            result === null
              ? null
              : { user: { email: result.user.email, role: result.user.role } }
          );
        return cachedSession;
      };
      return guardGuestAuth({
        request: bounded.request,
        requestId,
        run: () =>
          guardAgentViewerAuth({
            request: bounded.request,
            requestId,
            run: () => createAuthHandler(auth)(bounded.request),
            sessionEmail: async () => (await loadSession())?.user.email ?? null,
            sink,
            viewerEmails: env.VERTEX_AGENT_VIEWER_EMAILS,
          }),
        sessionRole: async () => (await loadSession())?.user.role ?? null,
        sink,
      });
    },
    internalParentRequestId
  );
};
