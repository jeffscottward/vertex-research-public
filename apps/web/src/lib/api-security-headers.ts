// What: Wraps an API route handler so that every response carries the API security headers.
// Used by: every apps/web/src/app/api/**/route.ts (checked by api-security-headers.test.ts).
// See: apps/web/src/security-headers.ts#applyApiSecurityHeaders. The proxy matcher excludes /api,
// so page headers never reach these responses.
import { applyApiSecurityHeaders } from "../security-headers.ts";

type ApiRouteHandler = (request: Request) => Response | Promise<Response>;

// A new Response is built because a handler may return one whose headers cannot be changed.
// Status, status text, body stream and every existing header (each Set-Cookie included) are kept;
// a response without a body (202, 204, 302, 304) stays without one. Upgrade responses (status
// 101) are not supported: a Response cannot be built with that status, and no API route sends one.
export const withApiSecurityHeaders =
  (handle: ApiRouteHandler) =>
  async (request: Request): Promise<Response> => {
    const response = await handle(request);
    const headers = new Headers(response.headers);
    applyApiSecurityHeaders(
      headers,
      new URL(request.url).protocol,
      request.headers.get("x-forwarded-proto")
    );
    return new Response(response.body, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  };
