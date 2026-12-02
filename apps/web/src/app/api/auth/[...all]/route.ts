import { waitUntil } from "cloudflare:workers";

import { withApiSecurityHeaders } from "../../../../lib/api-security-headers.ts";
import { handleAuthRequest } from "./handler.ts";

const handleAuth = withApiSecurityHeaders((request) =>
  handleAuthRequest(request, (task) => waitUntil(task))
);

export const GET = handleAuth;
export const POST = handleAuth;
