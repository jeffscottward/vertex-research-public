import { describe, expect, it } from "vitest";
import {
  VertexViewerGrantIssueInputSchema,
  VertexViewerGrantRevokeInputSchema,
  VertexViewerGrantsListInputSchema,
  vertexViewerGrantsContract,
} from "./vertex-viewer-grants.ts";

describe("vertex viewer grants contract", () => {
  it("exposes expected REST routes and strict list input", () => {
    expect(vertexViewerGrantsContract.list["~orpc"].route).toMatchObject({
      method: "GET",
      path: "/vertex/viewer-grants",
      operationId: "vertex.viewerGrants.list",
    });
    expect(vertexViewerGrantsContract.grant["~orpc"].route).toMatchObject({
      method: "POST",
      path: "/vertex/viewer-grants",
      operationId: "vertex.viewerGrants.grant",
    });
    expect(vertexViewerGrantsContract.revoke["~orpc"].route).toMatchObject({
      method: "POST",
      path: "/vertex/viewer-grants/revoke",
      operationId: "vertex.viewerGrants.revoke",
    });
    expect(VertexViewerGrantsListInputSchema.safeParse({}).success).toBe(true);
    expect(
      VertexViewerGrantsListInputSchema.safeParse({ extra: 1 }).success
    ).toBe(false);
  });

  it("normalizes email and enforces paper/live, TTL 1..720, and reason bounds on grant", () => {
    const ok = VertexViewerGrantIssueInputSchema.parse({
      granteeEmail: "  Agent-Viewer@Example.Test ",
      accountAlias: "ibkr-paper",
      environment: "paper",
      ttlHours: 24,
      reason: "  Live portfolio source-state check  ",
      password: "owner-password",
    });
    expect(ok.granteeEmail).toBe("agent-viewer@example.test");
    expect(ok.reason).toBe("Live portfolio source-state check");

    for (const invalid of [
      { environment: "research" },
      { ttlHours: 0 },
      { ttlHours: 721 },
      { ttlHours: 1.5 },
      { reason: "four" },
      { reason: "x".repeat(281) },
      { password: "" },
      { granteeEmail: "not-an-email" },
      { accountAlias: "bad alias!" },
    ]) {
      expect(
        VertexViewerGrantIssueInputSchema.safeParse({
          ...ok,
          ...invalid,
        }).success
      ).toBe(false);
    }
  });

  it("validates revoke input strictly", () => {
    expect(
      VertexViewerGrantRevokeInputSchema.safeParse({
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-live",
        environment: "live",
        reason: "Verification complete",
      }).success
    ).toBe(true);
    expect(
      VertexViewerGrantRevokeInputSchema.safeParse({
        granteeActorId: "viewer-1",
        accountAlias: "ibkr-live",
        environment: "research",
        reason: "Verification complete",
      }).success
    ).toBe(false);
  });
});
