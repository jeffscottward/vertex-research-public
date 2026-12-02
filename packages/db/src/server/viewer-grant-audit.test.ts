import { describe, expect, it, vi } from "vitest";

import type { DatabaseExecutor } from "./client.ts";
import {
  createViewerGrantAuditRepository,
  VIEWER_GRANT_AUDIT_ENTITY_TYPE,
} from "./viewer-grant-audit.ts";

const now = new Date("2026-12-01T14:00:00.000Z");

const fakeDatabase = (rows: readonly unknown[] = [{ value: 0 }]) => {
  const inserted: unknown[] = [];
  const where = vi.fn(async () => rows);
  const database = {
    insert: () => ({ values: async (row: unknown) => inserted.push(row) }),
    select: () => ({ from: () => ({ where }) }),
  } as unknown as DatabaseExecutor;
  return { database, inserted, where };
};

describe("viewer grant audit repository", () => {
  it("records audit rows with expected entityType and metadata", async () => {
    const { database, inserted } = fakeDatabase();
    const repo = createViewerGrantAuditRepository(database, {
      now: () => now,
      generateId: () => "audit-vg-1",
    });
    await expect(
      repo.record({
        action: "vertex.viewer-grant.issue.intent",
        actorUserId: "owner-1",
        entityId: "mut-1",
        requestId: "req-1",
        metadata: {
          accountAlias: "ibkr-paper",
          environment: "paper",
          granteeActorId: "viewer-1",
          ttlHours: 24,
          reason: "Live portfolio source-state verification",
        },
      })
    ).resolves.toEqual({ id: "audit-vg-1" });
    expect(inserted).toEqual([
      expect.objectContaining({
        id: "audit-vg-1",
        action: "vertex.viewer-grant.issue.intent",
        entityType: VIEWER_GRANT_AUDIT_ENTITY_TYPE,
        entityId: "mut-1",
        actorUserId: "owner-1",
        requestId: "req-1",
        createdAt: now,
      }),
    ]);
  });

  it("refuses unknown actions, blank requestId, blank entityId, and credential keys", async () => {
    const { database, inserted } = fakeDatabase();
    const repo = createViewerGrantAuditRepository(database, {
      now: () => now,
      generateId: () => "audit-vg-1",
    });
    const base = {
      actorUserId: "owner-1",
      entityId: "mut-1",
      requestId: "req-1",
    };
    await expect(
      repo.record({ ...base, action: "invalid" as never, metadata: {} })
    ).rejects.toThrow(/unknown audit action/u);
    await expect(
      repo.record({
        ...base,
        action: "vertex.viewer-grant.revoke.intent",
        requestId: "   ",
        metadata: {},
      })
    ).rejects.toThrow(/requestId/u);
    await expect(
      repo.record({
        ...base,
        action: "vertex.viewer-grant.revoke.intent",
        entityId: "   ",
        metadata: {},
      })
    ).rejects.toThrow(/entityId/u);
    await expect(
      repo.record({
        ...base,
        action: "vertex.viewer-grant.password-attempt",
        metadata: { password: "secret" },
      })
    ).rejects.toThrow(/credential/u);
    expect(inserted).toHaveLength(0);
  });

  it("counts recent step-up rows and defaults to 0 when empty", async () => {
    const { database, where } = fakeDatabase([{ value: 4 }]);
    const repo = createViewerGrantAuditRepository(database, {
      now: () => now,
      generateId: () => "audit-1",
    });
    await expect(
      repo.countSince({
        actorUserId: "owner-1",
        action: "vertex.viewer-grant.password-failed",
        since: now,
      })
    ).resolves.toBe(4);
    expect(where).toHaveBeenCalledTimes(1);

    const empty = createViewerGrantAuditRepository(fakeDatabase([]).database, {
      now: () => now,
      generateId: () => "audit-1",
    });
    await expect(
      empty.countSince({
        actorUserId: "owner-1",
        action: "vertex.viewer-grant.password-failed",
        since: now,
      })
    ).resolves.toBe(0);
  });

  it("finds users by normalized emails and by ids, skipping queries for empty inputs", async () => {
    const users = [
      {
        id: "viewer-1",
        email: "Agent-Viewer@example.test",
        status: "active",
        emailVerified: true,
        role: "member",
      },
    ];
    const { database, where } = fakeDatabase(users);
    const repo = createViewerGrantAuditRepository(database, {
      now: () => now,
      generateId: () => "audit-1",
    });

    await expect(repo.findUsersByNormalizedEmails(["   "])).resolves.toEqual(
      []
    );
    await expect(repo.findUsersByIds(["  "])).resolves.toEqual([]);
    expect(where).not.toHaveBeenCalled();

    await expect(
      repo.findUsersByNormalizedEmails([
        " Agent-Viewer@example.test ",
        "agent-viewer@example.test",
      ])
    ).resolves.toEqual(users);
    await expect(
      repo.findUsersByIds([" viewer-1 ", "viewer-1"])
    ).resolves.toEqual(users);
    expect(where).toHaveBeenCalledTimes(2);
  });
});
