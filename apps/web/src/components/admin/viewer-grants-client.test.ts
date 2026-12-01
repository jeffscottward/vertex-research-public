import { describe, expect, it, vi } from "vitest";
import {
  createBrowserViewerGrantsGateway,
  createViewerGrantsGateway,
  safeViewerGrantsFeedback,
} from "./viewer-grants-client.ts";

describe("viewer grants client helpers", () => {
  it("delegates list, grant, and revoke through the API client", async () => {
    const list = vi.fn(async () => ({
      viewers: [],
      knownScopes: [],
      grants: [],
    }));
    const grant = vi.fn(async () => ({
      status: "granted" as const,
      granteeEmail: "viewer@example.test",
      granteeActorId: "v1",
      accountAlias: "ibkr-paper",
      environment: "paper" as const,
      validFrom: "2026-12-01T14:00:00.000Z",
      expiresAt: "2026-12-02T14:00:00.000Z",
      grants: [],
    }));
    const revoke = vi.fn(async () => ({
      status: "revoked" as const,
      granteeActorId: "v1",
      granteeEmail: "viewer@example.test",
      accountAlias: "ibkr-paper",
      environment: "paper" as const,
      revokedAt: "2026-12-01T15:00:00.000Z",
      grants: [],
    }));
    const gateway = createViewerGrantsGateway({
      vertex: { viewerGrants: { list, grant, revoke } },
    } as never);

    await gateway.list();
    await gateway.grant({
      granteeEmail: "viewer@example.test",
      accountAlias: "ibkr-paper",
      environment: "paper",
      ttlHours: 24,
      reason: "Live check",
      password: "pw",
    });
    await gateway.revoke({
      granteeActorId: "v1",
      accountAlias: "ibkr-paper",
      environment: "paper",
      reason: "Done checking",
    });
    expect(list).toHaveBeenCalledWith({});
    expect(grant).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("creates a lazy browser gateway using window.location.origin", async () => {
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { origin: "https://vertex.example.test" } },
    });
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            json: { viewers: [], knownScopes: [], grants: [] },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          }
        )
    ) as typeof fetch;
    try {
      const gateway = createBrowserViewerGrantsGateway();
      await expect(gateway.list()).resolves.toEqual({
        viewers: [],
        knownScopes: [],
        grants: [],
      });
      await gateway
        .grant({
          granteeEmail: "viewer@example.test",
          accountAlias: "ibkr-paper",
          environment: "paper",
          ttlHours: 24,
          reason: "Live check",
          password: "pw",
        })
        .catch(() => undefined);
      await gateway
        .revoke({
          granteeActorId: "v1",
          accountAlias: "ibkr-paper",
          environment: "paper",
          reason: "Done checking",
        })
        .catch(() => undefined);
      expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: prevWindow,
      });
      globalThis.fetch = prevFetch;
    }
  });

  it("maps every error code and safe message to plain-English feedback", () => {
    expect(safeViewerGrantsFeedback(null)).toContain("could not be completed");
    expect(safeViewerGrantsFeedback({ code: "UNAUTHORIZED" })).toContain(
      "session ended"
    );
    expect(
      safeViewerGrantsFeedback({
        code: "FORBIDDEN",
        message: "Wrong password (4 tries left)",
      })
    ).toBe("Wrong password (4 tries left)");
    expect(
      safeViewerGrantsFeedback({ code: "FORBIDDEN", message: 42 })
    ).toContain("Owner (admin operator) access");
    expect(
      safeViewerGrantsFeedback({ code: "FORBIDDEN", message: "   " })
    ).toContain("Owner (admin operator) access");
    expect(
      safeViewerGrantsFeedback({ code: "FORBIDDEN", message: "x".repeat(201) })
    ).toContain("Owner (admin operator) access");
    expect(
      safeViewerGrantsFeedback({ data: { code: "BAD_REQUEST" } })
    ).toContain("Check the viewer email");
    expect(
      safeViewerGrantsFeedback({ data: { code: "VALIDATION_ERROR" } })
    ).toContain("Check the viewer email");
    expect(safeViewerGrantsFeedback({ code: "NOT_FOUND" })).toContain(
      "No managed agent viewer grant"
    );
    expect(safeViewerGrantsFeedback({ code: "CONFLICT" })).toContain(
      "changed or was already revoked"
    );
    expect(safeViewerGrantsFeedback({ code: "SERVICE_UNAVAILABLE" })).toContain(
      "temporarily unavailable"
    );
    expect(safeViewerGrantsFeedback({ data: null })).toContain(
      "could not be completed"
    );
    expect(safeViewerGrantsFeedback({ data: { code: 123 } })).toContain(
      "could not be completed"
    );
  });
});
