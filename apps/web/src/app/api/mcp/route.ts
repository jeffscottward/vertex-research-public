import { waitUntil } from "cloudflare:workers";
import {
  type CallProcedure,
  handleMcpHttp,
  type McpKeyCheckResult,
  procedureResultFromResponse,
} from "@darkfactory/api/server";
import {
  AgentApiKeyRateLimitedError,
  AuthAuthorizationError,
  createAgentApiKeyService,
} from "@darkfactory/auth/server";
import { AGENT_API_KEY_HEADER } from "@darkfactory/auth/types";
import { isOperatorIdentity } from "@darkfactory/config/server";

import { withApiSecurityHeaders } from "../../../lib/api-security-headers.ts";
import { dispatchInternalOrpcRequest } from "../../../lib/server-internal-dispatch.ts";
import { resolvePortalAppUrl } from "../../../lib/server-session.ts";
import {
  type WebRequestScope,
  withRequestScope,
} from "../../../server/request-scope.ts";

// MCP endpoint for agents. Each tool call is an internal oRPC request carrying the
// caller's agent API key, so operator checks, key access level and validation are
// enforced by the existing procedures; this route adds no authority of its own.
const callerFor =
  (appOrigin: string) =>
  (apiKey: string): CallProcedure =>
  async (procedure, input) => {
    const response = await dispatchInternalOrpcRequest(
      new Request(`${appOrigin}/api/orpc/${procedure}`, {
        body: JSON.stringify({ json: input }),
        headers: {
          "content-type": "application/json",
          origin: appOrigin,
          [AGENT_API_KEY_HEADER]: apiKey,
        },
        method: "POST",
      })
    );
    return procedureResultFromResponse(response);
  };

// A key check that could not be completed is recorded (never the key or the error text). A
// failing sink never changes the answer.
const recordKeyCheckFailure = async (
  scope: WebRequestScope,
  error: unknown
): Promise<void> => {
  await Promise.resolve()
    .then(() =>
      scope.sink.emit({
        action: "authenticate",
        correlation: { requestId: scope.requestId, route: "/api/mcp" },
        entityType: "agent-api-key",
        errorCategory: error instanceof Error ? error.name : "non-error-throw",
        eventId: crypto.randomUUID(),
        name: "mcp.key-check.failed",
        occurredAt: new Date().toISOString(),
        outcome: "failure",
        source: "web",
      })
    )
    .catch(() => undefined);
};

// The key rule of the procedure layer (packages/api/src/server/operator-access.ts): the agent API
// key service verifies the key and loads its owner, and the owner must be on the operator list.
// The same service call and the same list decide every tool call again, so this check grants
// nothing by itself. The results follow that layer: a key it does not know is "rejected" (401),
// and a valid key whose owner is suspended, deactivated or not an operator is "forbidden" (403).
// The scope gets a copy of the request without the body. The result stays "check-failed" unless
// the check itself reached an answer about the key.
const authenticateFor =
  (request: Request) =>
  async (apiKey: string): Promise<McpKeyCheckResult> => {
    let result: McpKeyCheckResult = "check-failed";
    await withRequestScope(
      new Request(request.url, {
        headers: request.headers,
        method: request.method,
      }),
      (task) => waitUntil(task),
      async (scope) => {
        try {
          const owner = await createAgentApiKeyService(
            scope.auth,
            scope.db
          ).authenticate(new Headers({ [AGENT_API_KEY_HEADER]: apiKey }));
          result =
            owner.role !== "guest" &&
            isOperatorIdentity(owner, scope.env.VERTEX_OPERATOR_EMAILS)
              ? "accepted"
              : "forbidden";
        } catch (error) {
          if (error instanceof AgentApiKeyRateLimitedError) {
            result = "rate-limited";
          } else if (error instanceof AuthAuthorizationError) {
            result = error.status === 401 ? "rejected" : "forbidden";
          } else {
            await recordKeyCheckFailure(scope, error);
          }
        }
        return new Response(null, { status: 204 });
      }
    );
    return result;
  };

const handle = withApiSecurityHeaders((request) => {
  const appOrigin = resolvePortalAppUrl().origin;
  return handleMcpHttp(request, {
    appOrigin,
    authenticate: authenticateFor(request),
    callerFor: callerFor(appOrigin),
  });
});

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
