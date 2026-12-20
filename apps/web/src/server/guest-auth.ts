import { canonicalRequestPath } from "@darkfactory/auth/server";
import type { StructuredEventSink } from "@darkfactory/observability/port";

// Isolated guest guard on the Better Auth routes (owner decision 2026-12-20, owner Discord
// message (private)). A guest session may sign in, read its session, and sign out. Every
// other auth route (change password or email, update or delete the user, passkeys, API
// keys, password reset) is refused with 403. Every successful guest sign-in is written to
// the audit sink as `vertex.guest.sign-in` (email, outcome, HTTP status; never the password).

export const GUEST_AUTH_READ_ONLY_MESSAGE = "Guest account access is read-only";

const GUEST_AUTH_PATHS: ReadonlySet<string> = new Set([
  "/sign-in/email",
  "/sign-out",
  "/get-session",
]);
const AUTH_PREFIX = "/api/auth";

export type GuestAuthOptions = Readonly<{
  request: Request;
  sessionRole: () => Promise<string | null>;
  sink: StructuredEventSink;
  requestId: string;
  run: () => Promise<Response>;
}>;

const authPath = (request: Request): string | null =>
  canonicalRequestPath(new URL(request.url).pathname)?.replace(
    /^\/api\/auth/u,
    ""
  ) ?? null;

const signedInGuestEmail = async (
  response: Response
): Promise<string | null> => {
  if (!response.ok) return null;
  try {
    const body: unknown = await response.clone().json();
    if (typeof body !== "object" || body === null || !("user" in body))
      return null;
    const user: unknown = body.user;
    if (typeof user !== "object" || user === null) return null;
    const role = "role" in user ? user.role : null;
    const email = "email" in user ? user.email : null;
    if (role !== "guest" || typeof email !== "string") return null;
    const normalized = email.trim().toLowerCase();
    return normalized === "" ? null : normalized;
  } catch {
    return null;
  }
};

export const guardGuestAuth = async (
  options: GuestAuthOptions
): Promise<Response> => {
  const path = authPath(options.request);
  if (path === null || !GUEST_AUTH_PATHS.has(path)) {
    if ((await options.sessionRole()) === "guest")
      return Response.json(
        { error: GUEST_AUTH_READ_ONLY_MESSAGE },
        { status: 403 }
      );
    return await options.run();
  }
  const response = await options.run();
  if (path !== "/sign-in/email") return response;
  const email = await signedInGuestEmail(response);
  if (email !== null) {
    // A failing sink (sync throw or rejection) never blocks the sign-in.
    await Promise.resolve()
      .then(() =>
        options.sink.emit({
          action: "sign-in",
          attributes: {
            email,
            status: response.status,
          },
          correlation: {
            requestId: options.requestId,
            route: `${AUTH_PREFIX}${path}`,
          },
          entityType: "guest",
          eventId: crypto.randomUUID(),
          name: "vertex.guest.sign-in",
          occurredAt: new Date().toISOString(),
          outcome: "success",
          source: "web",
        })
      )
      .catch(() => undefined);
  }
  return response;
};
