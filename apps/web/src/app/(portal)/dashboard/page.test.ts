import {
  createEvlogSink,
  initializeEvlog,
} from "@darkfactory/observability/server/evlog";
import { Children, isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  dispatchInternalOrpcRequest: vi.fn(),
  emit: vi.fn(async () => undefined),
  getRequestPortalSession: vi.fn(async () => ({ isOperator: true })),
  headers: vi.fn(),
  parseServerEnv: vi.fn(() => ({
    APP_URL: "https://darkfactory.localhost",
    OTEL_SERVICE_NAME: "darkfactory-web",
  })),
  portalSignInHref: vi.fn(() => "/sign-in?callbackURL=%2Fdashboard"),
  redirect: vi.fn((href: string): never => {
    throw new Error(`REDIRECT:${href}`);
  }),
  resolvePortalAppUrl: vi.fn(() => new URL("https://darkfactory.localhost")),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@darkfactory/config/server", () => ({
  parseServerEnv: mocks.parseServerEnv,
}));
vi.mock("@darkfactory/observability/server/evlog", () => ({
  createEvlogSink: vi.fn(() => ({ emit: mocks.emit })),
  initializeEvlog: vi.fn(() => ({})),
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("../../../lib/server-session.ts", () => ({
  portalSignInHref: mocks.portalSignInHref,
  resolvePortalAppUrl: mocks.resolvePortalAppUrl,
}));
vi.mock("../../../lib/request-portal-session.ts", () => ({
  getRequestPortalSession: mocks.getRequestPortalSession,
}));
vi.mock("../../../lib/server-internal-dispatch.ts", () => ({
  dispatchInternalOrpcRequest: mocks.dispatchInternalOrpcRequest,
}));

import { DashboardWidgets } from "../../../components/portal/dashboard-widgets.tsx";
import { DashboardViews } from "../../../components/portal/portfolio-monitor-dashboard.tsx";
import type { DashboardSummary } from "../../../features/dashboard/view-model.ts";
import { isIbkrRecoveryConfigured } from "../../../lib/ibkr-recovery-config.ts";
import DashboardPage, {
  isIbkrMonitorConfigured,
  loadDashboardSummaryState,
  metadata,
} from "./page.tsx";

const DASHBOARD_EXPIRY = new Date("2030-01-01T00:00:00.000Z");
const dashboardSummary: DashboardSummary = {
  capabilities: {
    ai: false,
    analytics: false,
    emailDelivery: false,
    telemetryExport: false,
  },
  featureItems: {
    active: 0,
    archived: 0,
    draft: 0,
    recent: [],
    total: 0,
  },
  session: {
    expiresAt: DASHBOARD_EXPIRY,
    name: "Example Member",
    role: "member",
    status: "active",
    userId: "user-1",
  },
};

const dashboardResponse = (): Response =>
  Response.json({
    json: {
      ...dashboardSummary,
      session: {
        ...dashboardSummary.session,
        expiresAt: DASHBOARD_EXPIRY.toISOString(),
      },
    },
    meta: [[1, "session", "expiresAt"]],
  });

const dashboardErrorResponse = (
  error: Readonly<Record<string, unknown>>,
  responseStatus: number
): Response =>
  Response.json(
    {
      json: { message: "Dashboard request failed", ...error },
    },
    { status: responseStatus }
  );

const dashboardCapacityResponse = (): Response =>
  Response.json(
    { code: "DATABASE_CAPACITY", error: "Service temporarily at capacity" },
    { headers: { "retry-after": "1" }, status: 503 }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.headers.mockResolvedValue(
    new Headers({
      "cf-connecting-ip": "203.0.113.42",
      cookie: "better-auth.session_token=opaque",
    })
  );
  return mocks.dispatchInternalOrpcRequest.mockImplementation(async () =>
    dashboardResponse()
  );
});

afterEach(() => {
  vi.useRealTimers();
  return vi.unstubAllGlobals();
});

describe("dashboard summary loader", () => {
  it("fails closed to an unavailable state when the internal oRPC request stalls", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(
      (request: Request) =>
        new Promise<Response>((resolve) => {
          return request.signal.addEventListener(
            "abort",
            () => resolve(new Response(null, { status: 504 })),
            { once: true }
          );
        })
    );

    const result = loadDashboardSummaryState(
      "better-auth.session_token=opaque",
      fetcher,
      5
    );
    await vi.advanceTimersByTimeAsync(6);

    await expect(result).resolves.toMatchObject({
      failure: {
        at: expect.any(String),
        code: null,
        kind: "timeout",
        timeoutMs: 5,
      },
      type: "error",
    });
    return expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "timeout",
        name: "dashboard.summary-failed",
      })
    );
  });

  it("fails closed to an unavailable state when a chunked oRPC response exceeds the byte cap", async () => {
    const oversized = new ReadableStream<Uint8Array>({
      cancel: vi.fn(),
      start: (controller) => {
        controller.enqueue(new Uint8Array(40_000));
        return controller.enqueue(new Uint8Array(40_000));
      },
    });
    const fetcher = vi.fn(async () => {
      return new Response(oversized, {
        headers: { "content-type": "application/json" },
      });
    });

    return await expect(
      loadDashboardSummaryState("better-auth.session_token=opaque", fetcher)
    ).resolves.toMatchObject({ type: "error" });
  });

  it("keeps request-local oRPC work inside its longer bounded deadline", async () => {
    vi.useFakeTimers();
    mocks.dispatchInternalOrpcRequest.mockImplementationOnce(async () => {
      return await new Promise<Response>((resolve) => {
        return setTimeout(() => resolve(dashboardResponse()), 3001);
      });
    });

    const resultPromise = DashboardPage();
    await vi.advanceTimersByTimeAsync(3001);
    const result = await resultPromise;
    const content = Children.toArray(result.props.children).find(
      (child): child is ReactElement =>
        isValidElement(child) && child.type === DashboardViews
    );

    expect(content?.props).toMatchObject({
      summaryState: { summary: dashboardSummary, type: "ready" },
    });
    return expect(mocks.dispatchInternalOrpcRequest).toHaveBeenCalledOnce();
  });

  it("returns a ready state for one bounded oRPC dashboard response", async () => {
    const fetcher = vi.fn(async () => dashboardResponse());

    await expect(
      loadDashboardSummaryState("better-auth.session_token=opaque", fetcher)
    ).resolves.toEqual({ summary: dashboardSummary, type: "ready" });
    expect(fetcher).toHaveBeenCalledOnce();
    return expect(mocks.emit).not.toHaveBeenCalled();
  });

  it("honors capacity backpressure and serializes a fresh authenticated summary request for each attempt", async () => {
    vi.useFakeTimers();
    const requests: Request[] = [];
    const bodies: unknown[] = [];
    const fetcher = vi.fn(async (request: Request) => {
      requests.push(request);
      bodies.push(await request.json());
      return requests.length === 1
        ? dashboardCapacityResponse()
        : dashboardResponse();
    });
    const result = loadDashboardSummaryState(
      "better-auth.session_token=opaque",
      fetcher
    );

    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({
      summary: dashboardSummary,
      type: "ready",
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(requests[0]).not.toBe(requests[1]);
    expect(bodies).toEqual([{ json: {} }, { json: {} }]);
    for (const request of requests) {
      expect(request.bodyUsed).toBe(true);
      expect(request.method).toBe("POST");
      expect(new URL(request.url).pathname).toBe("/api/orpc/dashboard/summary");
      expect(request.headers.get("cookie")).toBe(
        "better-auth.session_token=opaque"
      );
    }
    expect(mocks.emit).not.toHaveBeenCalled();
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("stops persistent capacity backpressure after exactly three attempts and diagnoses only the final failure", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => dashboardCapacityResponse());
    const result = loadDashboardSummaryState(null, fetcher);

    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ type: "error" });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(mocks.emit).toHaveBeenCalledOnce();
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "orpc.undeclared.SERVICE_UNAVAILABLE.503",
      })
    );
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("does not dispatch when the original deadline has already elapsed during request construction", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => dashboardResponse());

    await expect(
      loadDashboardSummaryState(null, fetcher, 0)
    ).resolves.toMatchObject({
      // Our own deadline ran out: a timeout, not a cancellation.
      failure: { code: null, kind: "timeout", timeoutMs: 0 },
      type: "error",
    });
    expect(fetcher).not.toHaveBeenCalled();
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("spends the original default deadline across the request and capacity wait without starting another request", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 2500));
      return dashboardCapacityResponse();
    });
    const result = loadDashboardSummaryState(null, fetcher);

    await vi.advanceTimersByTimeAsync(2999);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ type: "error" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledOnce();
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a later attempt inside the original request deadline rather than resetting its transport budget", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(async () => dashboardCapacityResponse())
      .mockImplementationOnce(
        (request: Request) =>
          new Promise<Response>((resolve) => {
            return request.signal.addEventListener(
              "abort",
              () => resolve(new Response(null, { status: 504 })),
              { once: true }
            );
          })
      );
    const result = loadDashboardSummaryState(null, fetcher, 1500);

    await vi.advanceTimersByTimeAsync(1499);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ type: "error" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels the capacity wait immediately without any later summary request", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetcher = vi.fn(async () => dashboardCapacityResponse());
    const result = loadDashboardSummaryState(
      null,
      fetcher,
      undefined,
      controller.signal
    );

    await vi.advanceTimersByTimeAsync(500);
    expect(fetcher).toHaveBeenCalledOnce();
    controller.abort();
    await expect(result).resolves.toMatchObject({ type: "error" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetcher).toHaveBeenCalledOnce();
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("does not dispatch when the caller has already cancelled", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn(async () => dashboardResponse());

    await expect(
      loadDashboardSummaryState(null, fetcher, undefined, controller.signal)
    ).resolves.toMatchObject({
      failure: { code: null, kind: "cancelled" },
      type: "error",
    });
    expect(fetcher).not.toHaveBeenCalled();
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("never retries noncapacity errors or a missing, malformed, or different Retry-After", async () => {
    vi.useFakeTimers();
    const responses = [
      dashboardErrorResponse(
        { code: "STORAGE_ERROR", defined: true, status: 503 },
        503
      ),
      dashboardErrorResponse(
        { code: "SERVICE_UNAVAILABLE", defined: true, status: 503 },
        503
      ),
      dashboardErrorResponse(
        { code: "INTERNAL_SERVER_ERROR", defined: false, status: 503 },
        503
      ),
      dashboardErrorResponse(
        { code: "SERVICE_UNAVAILABLE", defined: false, status: 500 },
        503
      ),
      dashboardErrorResponse(
        { code: "SERVICE_UNAVAILABLE", defined: false, status: 503 },
        500
      ),
      dashboardErrorResponse(
        { code: "FORBIDDEN", defined: true, status: 403 },
        403
      ),
      dashboardErrorResponse(
        { code: "VALIDATION_ERROR", defined: true, status: 400 },
        400
      ),
      dashboardErrorResponse(
        { code: "INTERNAL_SERVER_ERROR", defined: true, status: 500 },
        500
      ),
      dashboardErrorResponse(
        { code: "UNAUTHORIZED", defined: false, status: 401 },
        401
      ),
    ];
    for (const response of responses) {
      response.headers.set("retry-after", "1");
    }
    for (const retryAfter of [
      null,
      "",
      "invalid",
      "0",
      "2",
      "1.0",
      "Thu, 01 Jan 2030 00:00:00 GMT",
    ]) {
      const response = dashboardCapacityResponse();
      if (retryAfter === null) {
        response.headers.delete("retry-after");
      } else {
        response.headers.set("retry-after", retryAfter);
      }
      responses.push(response);
    }
    for (const response of responses) {
      const fetcher = vi.fn(async () => response);
      await expect(
        loadDashboardSummaryState(null, fetcher)
      ).resolves.toMatchObject({
        type: "error",
      });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("immediately honors authentication invalidation after an initial capacity response", async () => {
    vi.useFakeTimers();
    const unauthorized = dashboardErrorResponse(
      { code: "UNAUTHORIZED", defined: true, status: 401 },
      401
    );
    unauthorized.headers.set("retry-after", "1");
    const fetcher = vi
      .fn()
      .mockImplementationOnce(async () => dashboardCapacityResponse())
      .mockResolvedValueOnce(unauthorized);
    const result = loadDashboardSummaryState(null, fetcher);

    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toEqual({ type: "unauthorized" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(mocks.emit).toHaveBeenCalledOnce();
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "orpc.UNAUTHORIZED.401",
      })
    );
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("does not reuse an earlier capacity response when the next dispatch fails", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(async () => dashboardCapacityResponse())
      .mockImplementationOnce(async () => {
        throw { code: "SERVICE_UNAVAILABLE", defined: false, status: 503 };
      });
    const result = loadDashboardSummaryState(null, fetcher);

    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toMatchObject({ type: "error" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(mocks.emit).toHaveBeenCalledOnce();
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "orpc.undeclared.SERVICE_UNAVAILABLE.503",
      })
    );
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a capacity body failure with hostile descriptor traps without retrying or leaking it", async () => {
    vi.useFakeTimers();
    const failure = new Proxy(
      {
        code: "SERVICE_UNAVAILABLE",
        defined: false,
        status: 503,
      },
      {
        getOwnPropertyDescriptor: () => {
          throw new Error("private-descriptor-trap");
        },
      }
    );
    const fetcher = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(failure),
          }),
          {
            headers: { "retry-after": "1" },
            status: 503,
          }
        )
    );

    await expect(
      loadDashboardSummaryState(null, fetcher)
    ).resolves.toMatchObject({
      type: "error",
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCategory: "unknown",
      })
    );
    expect(JSON.stringify(mocks.emit.mock.calls)).not.toContain("private-");
    return expect(vi.getTimerCount()).toBe(0);
  });

  it("classifies only an exact defined oRPC 401 as unauthorized", async () =>
    await expect(
      loadDashboardSummaryState(null, async () =>
        dashboardErrorResponse(
          {
            code: "UNAUTHORIZED",
            defined: true,
            status: 401,
          },
          401
        )
      )
    ).resolves.toEqual({ type: "unauthorized" }));

  it("classifies every non-exact oRPC or transport failure as generic error", async () => {
    const failures = [
      [{ code: "UNAUTHORIZED", defined: false, status: 401 }, 401],
      [{ code: "FORBIDDEN", defined: true, status: 401 }, 401],
      [{ code: "UNAUTHORIZED", defined: true, status: 403 }, 403],
      [{ code: "UNAUTHORIZED", status: 401 }, 401],
      [{ code: "INTERNAL_SERVER_ERROR", defined: false, status: 503 }, 503],
    ] as const;

    for (const [failure, responseStatus] of failures) {
      await expect(
        loadDashboardSummaryState(
          "better-auth.session_token=opaque",
          async () => dashboardErrorResponse(failure, responseStatus)
        )
      ).resolves.toMatchObject({ type: "error" });
    }
    for (const failure of [null, "private transport failure"]) {
      await expect(
        loadDashboardSummaryState(
          "better-auth.session_token=opaque",
          async () => {
            throw failure;
          }
        )
      ).resolves.toMatchObject({ type: "error" });
    }
  });

  it.each([
    ["BAD_REQUEST", 400],
    ["UNAUTHORIZED", 401],
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
    ["CONFLICT", 409],
    ["VALIDATION_ERROR", 422],
    ["STORAGE_ERROR", 503],
  ] as const)(
    "reports only the defined %s status without private error data",
    async (code, status) => {
      await loadDashboardSummaryState(
        "better-auth.session_token=private-cookie",
        async () =>
          dashboardErrorResponse(
            {
              code,
              data: { token: "private-token", user: "private-user" },
              defined: true,
              message: "private-error-message",
              status,
            },
            status
          )
      );

      expect(mocks.emit).toHaveBeenCalledWith({
        correlation: {
          procedure: "dashboard.summary",
          requestId: expect.any(String),
          route: "/dashboard",
        },
        errorCategory: `orpc.${code}.${status}`,
        eventId: expect.any(String),
        name: "dashboard.summary-failed",
        occurredAt: expect.any(String),
        outcome: "failure",
        source: "web",
      });
      return expect(JSON.stringify(mocks.emit.mock.calls)).not.toContain(
        "private-"
      );
    }
  );

  it("distinguishes raw capacity responses from decoded undeclared server failures", async () => {
    for (const [response, category] of [
      [
        Response.json(
          { error: "Service Unavailable" },
          {
            headers: { "retry-after": "1" },
            status: 503,
          }
        ),
        "orpc.undeclared.SERVICE_UNAVAILABLE.503",
      ],
      [
        new Response("private-capacity-body", { status: 503 }),
        "orpc.undeclared.SERVICE_UNAVAILABLE.503",
      ],
      [
        dashboardErrorResponse(
          {
            code: "INTERNAL_SERVER_ERROR",
            data: { token: "private-token" },
            defined: false,
            message: "private-server-error",
            status: 500,
          },
          500
        ),
        "orpc.undeclared.INTERNAL_SERVER_ERROR.500",
      ],
    ] as const) {
      await expect(
        loadDashboardSummaryState(
          "better-auth.session_token=private-cookie",
          async () => response
        )
      ).resolves.toMatchObject({
        // The member view names the failure class: the server's code and HTTP status.
        failure: {
          code: category.split(".").slice(-2).join(" "),
          kind: "request-failed",
        },
        type: "error",
      });
      expect(mocks.emit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          errorCategory: category,
        })
      );
    }
    return expect(JSON.stringify(mocks.emit.mock.calls)).not.toContain(
      "private-"
    );
  });

  it.each([
    [null, "unknown"],
    ["private-error-message", "unknown"],
    [{ code: 401, defined: true, status: 401 }, "unknown"],
    [{ code: "private-token", defined: true, status: 503 }, "unknown"],
    [{ code: "toString", defined: true, status: 503 }, "unknown"],
    [{ code: "UNAUTHORIZED", defined: false, status: 401 }, "unknown"],
    [{ code: "UNAUTHORIZED", defined: true, status: 403 }, "unknown"],
    [{ code: "SERVICE_UNAVAILABLE", defined: true, status: 503 }, "unknown"],
    [{ code: "INTERNAL_SERVER_ERROR", defined: true, status: 500 }, "unknown"],
    [{ code: "SERVICE_UNAVAILABLE", defined: false, status: 500 }, "unknown"],
    [{ code: "INTERNAL_SERVER_ERROR", defined: false, status: 503 }, "unknown"],
    [
      Object.create({
        code: "SERVICE_UNAVAILABLE",
        defined: false,
        status: 503,
      }),
      "unknown",
    ],
    [new Error("private-error-message"), "unknown"],
    [
      Object.assign(new Error("private-error-message"), {
        name: "TimeoutError",
      }),
      "timeout",
    ],
    [
      Object.assign(new Error("private-error-message"), { name: "AbortError" }),
      "abort",
    ],
    [new DOMException("private-error-message", "TimeoutError"), "unknown"],
    [new DOMException("private-error-message", "AbortError"), "unknown"],
    [new Error("Dashboard request was cancelled"), "abort"],
  ] as const)(
    "bounds transport failure classification %# without forwarding its contents",
    async (failure, category) => {
      await expect(
        loadDashboardSummaryState(
          "better-auth.session_token=private-cookie",
          async () => {
            throw failure;
          }
        )
      ).resolves.toMatchObject({ type: "error" });

      expect(mocks.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCategory: category,
          name: "dashboard.summary-failed",
        })
      );
      return expect(JSON.stringify(mocks.emit.mock.calls)).not.toContain(
        "private-"
      );
    }
  );

  it.each(["own", "inherited"])(
    "preserves the original authorization decision with %s accessors",
    async (location) => {
      const reads = { code: 0, defined: 0, status: 0 };
      const properties = {
        code: {
          get: () => {
            reads.code += 1;
            if (reads.code > 1) throw new Error("private-second-read");
            return "UNAUTHORIZED";
          },
        },
        defined: {
          get: () => {
            reads.defined += 1;
            return true;
          },
        },
        status: {
          get: () => {
            reads.status += 1;
            return 401;
          },
        },
      };
      const accessors = Object.defineProperties({}, properties);
      const failure = location === "own" ? accessors : Object.create(accessors);

      await expect(
        loadDashboardSummaryState(null, async () => {
          throw failure;
        })
      ).resolves.toEqual({ type: "unauthorized" });
      expect(reads).toEqual({ code: 1, defined: 1, status: 1 });
      return expect(mocks.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCategory: "unknown",
        })
      );
    }
  );

  it("ignores inherited data and diagnostic-only getters", async () => {
    const inherited = Object.create({
      code: "UNAUTHORIZED",
      defined: true,
      status: 401,
    });
    await expect(
      loadDashboardSummaryState(null, async () => {
        throw inherited;
      })
    ).resolves.toEqual({ type: "unauthorized" });
    expect(mocks.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        errorCategory: "unknown",
      })
    );

    const getter = vi.fn(() => {
      throw new Error("private-accessor");
    });
    const failure = new Error();
    Object.defineProperties(failure, {
      code: { get: getter },
      defined: { value: false },
      message: { get: getter },
      name: { get: getter },
      status: { get: getter },
    });
    await expect(
      loadDashboardSummaryState(null, async () => {
        throw failure;
      })
    ).resolves.toMatchObject({ type: "error" });
    expect(getter).not.toHaveBeenCalled();
    expect(mocks.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        errorCategory: "unknown",
      })
    );
    return expect(JSON.stringify(mocks.emit.mock.calls)).not.toContain(
      "private-"
    );
  });

  it("creates a header-free fixed-route diagnostic request", async () => {
    await loadDashboardSummaryState(
      "better-auth.session_token=private-cookie",
      async () => {
        throw new Error("private-error-message");
      }
    );

    const request = vi.mocked(createEvlogSink).mock.calls[0]?.[0].request;
    expect(request?.url).toBe("https://darkfactory.localhost/dashboard");
    expect(request?.method).toBe("GET");
    expect(Array.from(request?.headers.entries() ?? [])).toEqual([]);
    return expect(request?.body).toBeNull();
  });

  it.each(["runtime", "sink"])(
    "preserves the original decision when diagnostic %s creation fails",
    async (stage) => {
      const failure = () => {
        throw new Error("private-diagnostic-setup");
      };
      if (stage === "runtime") {
        vi.mocked(initializeEvlog).mockImplementationOnce(failure);
      } else {
        vi.mocked(createEvlogSink).mockImplementationOnce(failure);
      }

      await expect(
        loadDashboardSummaryState(null, async () =>
          dashboardErrorResponse(
            {
              code: "UNAUTHORIZED",
              defined: true,
              status: 401,
            },
            401
          )
        )
      ).resolves.toEqual({ type: "unauthorized" });
      return expect(mocks.emit).not.toHaveBeenCalled();
    }
  );

  it("preserves the summary failure when diagnostic configuration or emission fails", async () => {
    mocks.parseServerEnv.mockImplementationOnce(() => {
      throw new Error("private-configuration");
    });
    await expect(
      loadDashboardSummaryState(null, async () => {
        throw new Error("private-transport");
      })
    ).resolves.toMatchObject({ type: "error" });
    expect(mocks.emit).not.toHaveBeenCalled();

    mocks.emit.mockRejectedValueOnce(new Error("private-emission"));
    await expect(
      loadDashboardSummaryState(null, async () =>
        dashboardErrorResponse(
          {
            code: "UNAUTHORIZED",
            defined: true,
            status: 401,
          },
          401
        )
      )
    ).resolves.toEqual({ type: "unauthorized" });
    return expect(JSON.stringify(mocks.emit.mock.calls)).not.toContain(
      "private-"
    );
  });

  it("redirects only an exact defined unauthorized summary response", async () => {
    mocks.dispatchInternalOrpcRequest.mockResolvedValueOnce(
      dashboardErrorResponse(
        {
          code: "UNAUTHORIZED",
          defined: true,
          status: 401,
        },
        401
      )
    );

    await expect(DashboardPage()).rejects.toThrow(
      "REDIRECT:/sign-in?callbackURL=%2Fdashboard"
    );
    expect(mocks.portalSignInHref).toHaveBeenCalledWith(expect.any(Headers));
    expect(mocks.redirect).toHaveBeenCalledWith(
      "/sign-in?callbackURL=%2Fdashboard"
    );
    return expect(mocks.dispatchInternalOrpcRequest).toHaveBeenCalledOnce();
  });

  it("makes the summary request without a cookie and redirects its typed 401", async () => {
    mocks.headers.mockResolvedValueOnce(new Headers());
    mocks.dispatchInternalOrpcRequest.mockImplementationOnce(
      async (request: Request) => {
        expect(request.headers.get("cookie")).toBeNull();
        return dashboardErrorResponse(
          {
            code: "UNAUTHORIZED",
            defined: true,
            status: 401,
          },
          401
        );
      }
    );

    await expect(DashboardPage()).rejects.toThrow(
      "REDIRECT:/sign-in?callbackURL=%2Fdashboard"
    );
    return expect(mocks.dispatchInternalOrpcRequest).toHaveBeenCalledOnce();
  });

  it("renders a generic error instead of redirecting another failure", async () => {
    mocks.dispatchInternalOrpcRequest.mockResolvedValueOnce(
      dashboardErrorResponse(
        {
          code: "UNAUTHORIZED",
          defined: true,
          status: 403,
        },
        403
      )
    );

    const result = await DashboardPage();
    const content = Children.toArray(result.props.children).find(
      (child): child is ReactElement =>
        isValidElement(child) && child.type === DashboardViews
    );

    expect(content?.props).toMatchObject({
      summaryState: { type: "error" },
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    return expect(mocks.dispatchInternalOrpcRequest).toHaveBeenCalledOnce();
  });

  it("DashboardPage loads identity and summary through one internal oRPC request without public fetch", async () => {
    const publicFetch = vi.fn(async (): Promise<Response> => {
      throw new Error("public fetch must not serve request-local SSR");
    });
    vi.stubGlobal("fetch", publicFetch);

    const result = await DashboardPage();
    const content = Children.toArray(result.props.children).find(
      (child): child is ReactElement =>
        isValidElement(child) && child.type === DashboardViews
    );

    expect(metadata).toEqual({ title: "Mission control" });
    expect(content?.props).toMatchObject({
      account: {
        configured: false,
        nautilus: { configured: false },
        recovery: { configured: false },
      },
      operator: true,
      summaryState: { summary: dashboardSummary, type: "ready" },
    });
    expect(content?.props).not.toHaveProperty("session");
    const widgets = Children.toArray(result.props.children).find(
      (child): child is ReactElement =>
        isValidElement(child) && child.type === DashboardWidgets
    );
    // No snapshot service in this environment: the journal widget sends nothing.
    expect(widgets?.props).toEqual({
      guest: false,
      journalSource: null,
      operator: true,
    });
    expect(mocks.dispatchInternalOrpcRequest).toHaveBeenCalledOnce();
    return expect(publicFetch).not.toHaveBeenCalled();
  });

  it("passes guest=true and null journalSource for a guest session", async () => {
    mocks.getRequestPortalSession.mockResolvedValueOnce({
      isGuest: true,
      isOperator: false,
      role: "guest",
    } as { isGuest?: boolean; isOperator: boolean; role?: string });
    const result = await DashboardPage();
    const content = Children.toArray(result.props.children).find(
      (child): child is ReactElement =>
        isValidElement(child) && child.type === DashboardViews
    );
    expect(content?.props).toMatchObject({ guest: true, operator: false });
    const widgets = Children.toArray(result.props.children).find(
      (child): child is ReactElement =>
        isValidElement(child) && child.type === DashboardWidgets
    );
    expect(widgets?.props).toMatchObject({
      guest: true,
      journalSource: null,
      operator: false,
    });
    return expect(mocks.redirect).not.toHaveBeenCalled();
  });

  return it("passes operator=false for a non-operator or a missing session", async () => {
    for (const session of [{ isOperator: false }, null]) {
      mocks.getRequestPortalSession.mockResolvedValueOnce(
        session as { isOperator: boolean }
      );
      const result = await DashboardPage();
      const content = Children.toArray(result.props.children).find(
        (child): child is ReactElement =>
          isValidElement(child) && child.type === DashboardViews
      );
      expect(content?.props).toMatchObject({ guest: false, operator: false });
      const widgets = Children.toArray(result.props.children).find(
        (child): child is ReactElement =>
          isValidElement(child) && child.type === DashboardWidgets
      );
      expect(widgets?.props).toMatchObject({ guest: false, operator: false });
    }
    return expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe("IBKR account card configuration", () => {
  const TOKEN = "t".repeat(32);
  const withEnv = (extra: Record<string, string | undefined>) =>
    mocks.parseServerEnv.mockImplementationOnce(() => ({
      APP_URL: "https://darkfactory.localhost",
      OTEL_SERVICE_NAME: "darkfactory-web",
      ...extra,
    }));

  it("is configured only with the ibkr-monitor URL that /portfolio reads", () => {
    withEnv({ IBKR_MONITOR_URL: "http://127.0.0.1:3461" });
    expect(isIbkrMonitorConfigured({})).toBe(true);
    // The vertex-portfolio reader (client 78) no longer feeds Mission control.
    withEnv({
      VERTEX_DEPLOY_STATUS_TOKEN: TOKEN,
      VERTEX_PORTFOLIO_URL: "https://quantvps.tailnet.test/vertex-portfolio/v1",
    });
    return expect(isIbkrMonitorConfigured({})).toBe(false);
  });

  it("is not configured when the server environment is invalid", () => {
    mocks.parseServerEnv.mockImplementationOnce(() => {
      throw new Error("invalid environment");
    });
    return expect(isIbkrMonitorConfigured()).toBe(false);
  });
});

describe("IBKR 2FA recovery configuration", () => {
  const TOKEN = "r".repeat(48);
  const withEnv = (extra: Record<string, string | undefined>) =>
    mocks.parseServerEnv.mockImplementationOnce(() => ({
      APP_URL: "https://darkfactory.localhost",
      OTEL_SERVICE_NAME: "darkfactory-web",
      ...extra,
    }));

  it("needs the recovery URL and its own token", () => {
    withEnv({
      VERTEX_IBKR_RECOVERY_TOKEN: TOKEN,
      VERTEX_IBKR_RECOVERY_URL:
        "https://quantvps.tailnet.test:8443/vertex-ibkr-recovery/v1",
    });
    expect(isIbkrRecoveryConfigured({})).toBe(true);
    withEnv({
      VERTEX_DEPLOY_STATUS_TOKEN: TOKEN,
      VERTEX_IBKR_RECOVERY_URL:
        "https://quantvps.tailnet.test:8443/vertex-ibkr-recovery/v1",
    });
    expect(isIbkrRecoveryConfigured({})).toBe(false);
    mocks.parseServerEnv.mockImplementationOnce(() => {
      throw new Error("invalid environment");
    });
    return expect(isIbkrRecoveryConfigured()).toBe(false);
  });
});
