import {
  AgentApiKeyRateLimitedError,
  AUTHORIZATION_ERROR_CODES,
  AuthAuthorizationError,
} from "@darkfactory/auth/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://vertex.example.test";
const OPERATOR_EMAIL = "operator@example.test";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  createAgentApiKeyService: vi.fn(),
  dispatchInternalOrpcRequest: vi.fn(),
  emit: vi.fn(),
  operatorEmails: ["operator@example.test"] as readonly string[],
  waitUntil: vi.fn(),
  withRequestScope: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: mocks.waitUntil }));
// The real MCP entry, so the tests cover what a client receives for each key state.
vi.mock("@darkfactory/api/server", async () => {
  const mcp = await import("../../../../../../packages/api/src/server/mcp.ts");
  return {
    handleMcpHttp: mcp.handleMcpHttp,
    procedureResultFromResponse: mcp.procedureResultFromResponse,
  };
});
vi.mock("@darkfactory/auth/server", async () => ({
  ...(await import("@darkfactory/auth/types")),
  createAgentApiKeyService: mocks.createAgentApiKeyService,
}));
vi.mock("../../../lib/server-internal-dispatch.ts", () => ({
  dispatchInternalOrpcRequest: mocks.dispatchInternalOrpcRequest,
}));
vi.mock("../../../lib/server-session.ts", () => ({
  resolvePortalAppUrl: () => new URL("https://vertex.example.test"),
}));
vi.mock("../../../server/request-scope.ts", () => ({
  withRequestScope: mocks.withRequestScope,
}));

import { DELETE, GET, POST } from "./route.ts";

const SCOPE = {
  auth: { name: "auth" },
  db: { name: "db" },
  requestId: "request-1",
  sink: { emit: mocks.emit },
};

const owner = (overrides: Record<string, unknown> = {}) => ({
  access: "read",
  apiKeyId: "key-1",
  email: OPERATOR_EMAIL,
  emailVerified: true,
  role: "user",
  status: "active",
  userId: "user-1",
  ...overrides,
});

const post = (
  body: unknown,
  headers: Record<string, string> = { "x-api-key": "vrk_presented" }
): Request =>
  new Request(`${ORIGIN}/api/mcp`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
  });

const PING = { id: 1, jsonrpc: "2.0", method: "ping" };

const KEY_REQUIRED = {
  error: {
    code: -32_001,
    message: "Agent API key required (x-api-key or Authorization: Bearer)",
  },
  id: null,
  jsonrpc: "2.0",
};

// The message of the procedure layer for a caller that is not an operator.
const FORBIDDEN = {
  error: { code: -32_000, message: "Operator access required" },
  id: null,
  jsonrpc: "2.0",
};

const RATE_LIMITED = {
  error: { code: -32_000, message: "Agent API key rate limit exceeded" },
  id: null,
  jsonrpc: "2.0",
};

const CHECK_FAILED = {
  error: {
    code: -32_000,
    message: "Agent API key check failed; retry later",
  },
  id: null,
  jsonrpc: "2.0",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.operatorEmails = [OPERATOR_EMAIL];
  mocks.authenticate.mockResolvedValue(owner());
  mocks.createAgentApiKeyService.mockReturnValue({
    authenticate: mocks.authenticate,
  });
  mocks.withRequestScope.mockImplementation(
    async (
      _request: Request,
      _waitUntil: unknown,
      run: (scope: unknown) => Promise<Response>
    ) =>
      await run({
        ...SCOPE,
        env: { VERTEX_OPERATOR_EMAILS: mocks.operatorEmails },
      })
  );
  mocks.dispatchInternalOrpcRequest.mockResolvedValue(
    Response.json({ json: { tasks: [] } })
  );
});

describe("/api/mcp route", () => {
  it("checks the presented key with the agent API key service and the operator list", async () => {
    const response = await POST(post(PING, { authorization: "Bearer vrk_b" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: 1,
      jsonrpc: "2.0",
      result: {},
    });
    expect(mocks.createAgentApiKeyService).toHaveBeenCalledWith(
      SCOPE.auth,
      SCOPE.db
    );
    expect(mocks.authenticate).toHaveBeenCalledTimes(1);
    const [headers] = mocks.authenticate.mock.calls[0] as [Headers];
    expect([...headers]).toEqual([["x-api-key", "vrk_b"]]);
  });

  it("opens the key check scope on a copy of the request that has no body", async () => {
    const request = post(PING);
    await POST(request);
    const [scoped, waitUntil] = mocks.withRequestScope.mock.calls[0] as [
      Request,
      (task: Promise<unknown>) => void,
    ];
    expect(scoped).not.toBe(request);
    expect(scoped.url).toBe(request.url);
    expect(scoped.method).toBe("POST");
    expect(scoped.body).toBeNull();
    expect(scoped.headers.get("x-api-key")).toBe("vrk_presented");
    const task = Promise.resolve();
    waitUntil(task);
    expect(mocks.waitUntil).toHaveBeenCalledWith(task);
  });

  it("answers 401 without an event for a key that is unknown, revoked, expired or disabled", async () => {
    mocks.authenticate.mockRejectedValue(
      new AuthAuthorizationError(AUTHORIZATION_ERROR_CODES.AUTH_REQUIRED, 401)
    );
    const response = await POST(post(PING));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer realm="vertex-research"'
    );
    expect(await response.json()).toEqual(KEY_REQUIRED);
    expect(mocks.emit).not.toHaveBeenCalled();
    expect(mocks.dispatchInternalOrpcRequest).not.toHaveBeenCalled();
  });

  it.each([
    [
      "is suspended",
      () =>
        mocks.authenticate.mockRejectedValue(
          new AuthAuthorizationError(
            AUTHORIZATION_ERROR_CODES.ACCOUNT_SUSPENDED,
            403
          )
        ),
    ],
    [
      "is deactivated",
      () =>
        mocks.authenticate.mockRejectedValue(
          new AuthAuthorizationError(
            AUTHORIZATION_ERROR_CODES.ACCOUNT_DEACTIVATED,
            403
          )
        ),
    ],
    [
      "is not on the operator list",
      () =>
        mocks.authenticate.mockResolvedValue(
          owner({ email: "other@example.test" })
        ),
    ],
    [
      "has an unverified email",
      () =>
        mocks.authenticate.mockResolvedValue(owner({ emailVerified: false })),
    ],
    [
      "is on an empty operator list",
      () => {
        mocks.operatorEmails = [];
      },
    ],
  ])(
    "answers 403 with the operator message and no key challenge for a valid key whose owner %s",
    async (_label, arrange) => {
      arrange();
      const response = await POST(post({ ...PING, method: "tools/list" }));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(FORBIDDEN);
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(response.headers.get("retry-after")).toBeNull();
      expect(mocks.emit).not.toHaveBeenCalled();
      expect(mocks.dispatchInternalOrpcRequest).not.toHaveBeenCalled();
    }
  );

  it("answers 429 without an event or a key challenge for a valid key over its rate limit", async () => {
    mocks.authenticate.mockRejectedValue(new AgentApiKeyRateLimitedError());
    const response = await POST(post({ ...PING, method: "tools/list" }));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual(RATE_LIMITED);
    expect(response.headers.get("www-authenticate")).toBeNull();
    // The limit error carries no retry time, so none is stated.
    expect(response.headers.get("retry-after")).toBeNull();
    expect(mocks.emit).not.toHaveBeenCalled();
    expect(mocks.dispatchInternalOrpcRequest).not.toHaveBeenCalled();
  });

  it("answers 503 and records an event without the key when the key check fails for another reason", async () => {
    mocks.authenticate.mockRejectedValue(new Error("connection lost vrk_x"));
    const response = await POST(post(PING));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await response.json()).toEqual(CHECK_FAILED);
    expect(mocks.emit).toHaveBeenCalledTimes(1);
    const [event] = mocks.emit.mock.calls[0] as [Record<string, unknown>];
    expect(event).toMatchObject({
      action: "authenticate",
      correlation: { requestId: "request-1", route: "/api/mcp" },
      entityType: "agent-api-key",
      errorCategory: "Error",
      name: "mcp.key-check.failed",
      outcome: "failure",
      source: "web",
    });
    expect(JSON.stringify(event)).not.toContain("vrk_");
    expect(mocks.dispatchInternalOrpcRequest).not.toHaveBeenCalled();
  });

  it("still answers 503 when recording the event fails", async () => {
    mocks.authenticate.mockRejectedValue("not an error object");
    mocks.emit.mockImplementation(() => {
      throw new Error("sink unavailable");
    });
    const first = await POST(post(PING));
    mocks.emit.mockRejectedValue(new Error("sink unavailable"));
    const second = await POST(post(PING));
    expect([first.status, second.status]).toEqual([503, 503]);
    const [event] = mocks.emit.mock.calls[0] as [Record<string, unknown>];
    expect(event["errorCategory"]).toBe("non-error-throw");
  });

  it("answers 503 when the request scope cannot open", async () => {
    mocks.withRequestScope.mockResolvedValue(
      Response.json({ error: "capacity" }, { status: 503 })
    );
    const atCapacity = await POST(post(PING));
    mocks.withRequestScope.mockRejectedValue(new Error("no database"));
    const failed = await POST(post(PING));
    for (const response of [atCapacity, failed]) {
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("5");
      expect(await response.json()).toEqual(CHECK_FAILED);
    }
    expect(mocks.authenticate).not.toHaveBeenCalled();
    expect(mocks.dispatchInternalOrpcRequest).not.toHaveBeenCalled();
  });

  it("does not open a scope when no key is presented", async () => {
    const response = await POST(post(PING, {}));
    expect(response.status).toBe(401);
    expect(mocks.withRequestScope).not.toHaveBeenCalled();
  });

  it("forwards a tool call as an internal procedure request that carries the presented key", async () => {
    const response = await POST(
      post({
        id: 2,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: { limit: 5 }, name: "tasks_list" },
      })
    );
    expect(response.status).toBe(200);
    // The route adds no key verification to a forwarded tool call: the procedure request, which
    // carries the key, is the one place where it is verified.
    expect(mocks.withRequestScope).not.toHaveBeenCalled();
    expect(mocks.authenticate).not.toHaveBeenCalled();
    expect(mocks.dispatchInternalOrpcRequest).toHaveBeenCalledTimes(1);
    const [internal] = mocks.dispatchInternalOrpcRequest.mock.calls[0] as [
      Request,
    ];
    expect(new URL(internal.url).origin).toBe(ORIGIN);
    expect(new URL(internal.url).pathname).toMatch(/^\/api\/orpc\//u);
    expect(internal.method).toBe("POST");
    expect(internal.headers.get("x-api-key")).toBe("vrk_presented");
    expect(internal.headers.get("origin")).toBe(ORIGIN);
    expect(await internal.json()).toEqual({ json: { limit: 5 } });
  });

  it("verifies the key once in the route for a request that mixes a forwarded tool call with another message", async () => {
    const response = await POST(
      post([
        PING,
        {
          id: 2,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { arguments: {}, name: "tasks_list" },
        },
      ])
    );
    expect(response.status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchInternalOrpcRequest).toHaveBeenCalledTimes(1);
  });

  it("rejects an API key owned by a guest user with 403 even when listed on VERTEX_OPERATOR_EMAILS", async () => {
    mocks.authenticate.mockResolvedValueOnce(owner({ role: "guest" }));
    const response = await POST(post(PING));
    expect(response.status).toBe(403);
  });

  it("answers GET and DELETE with 405 and adds the API response headers to every answer", async () => {
    const get = await GET(new Request(`${ORIGIN}/api/mcp`));
    const remove = await DELETE(
      new Request(`${ORIGIN}/api/mcp`, { method: "DELETE" })
    );
    const ok = await POST(post(PING));
    expect([get.status, remove.status, ok.status]).toEqual([405, 405, 200]);
    for (const response of [get, remove, ok]) {
      expect(response.headers.get("Content-Security-Policy")).toBe(
        "default-src 'none'; frame-ancestors 'none'"
      );
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("X-Frame-Options")).toBe("DENY");
      expect(response.headers.get("Referrer-Policy")).toBe(
        "strict-origin-when-cross-origin"
      );
      expect(response.headers.get("Strict-Transport-Security")).toBe(
        "max-age=31536000; includeSubDomains"
      );
    }
    expect(ok.headers.get("cache-control")).toBe("no-store");
  });
});
