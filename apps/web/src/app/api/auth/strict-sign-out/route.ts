import { waitUntil } from "cloudflare:workers";

import { withApiSecurityHeaders } from "../../../../lib/api-security-headers.ts";
import { handleStrictSignOutRequest } from "./handler.ts";

export const POST = withApiSecurityHeaders((request) =>
  handleStrictSignOutRequest(request, (task) => waitUntil(task))
);
