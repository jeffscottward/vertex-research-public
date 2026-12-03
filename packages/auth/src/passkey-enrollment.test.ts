import type { DatabaseExecutor } from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";
import {
  enrollmentIdentifier,
  factorChallengeIdentifier,
  generateEnrollmentCode,
  hashCredentialId,
  hashEnrollmentCode,
  issueEnrollmentCode,
  resetSecondFactor,
} from "./passkey-enrollment.ts";

const makeDb = (config: {
  selectQueue: unknown[];
  deleteReturningQueue?: unknown[];
}) => {
  const selectQueue = [...config.selectQueue];
  const deleteReturningQueue = [...(config.deleteReturningQueue ?? [])];
  const insertedValues: unknown[] = [];

  const db = {
    delete: vi.fn(() => ({
      where: vi.fn(() => {
        const result = Promise.resolve([]);
        return Object.assign(result, {
          returning: vi.fn(async () => deleteReturningQueue.shift() ?? []),
        });
      }),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(async (vals: unknown) => {
        insertedValues.push(vals);
      }),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => {
          const next = selectQueue.shift();
          const result = Promise.resolve(next);
          return Object.assign(result, {
            limit: vi.fn(async () => next),
          });
        }),
      })),
    })),
  } as unknown as DatabaseExecutor;

  return { db, insertedValues };
};

describe("passkey-enrollment helpers", () => {
  it("generates 20-char RFC 4648 base32 codes and hashes deterministically", () => {
    const code = generateEnrollmentCode();
    expect(code).toMatch(/^[A-Z2-7]{20}$/);
    expect(hashEnrollmentCode(` ${code.toLowerCase()} `)).toBe(
      hashEnrollmentCode(code)
    );
    expect(hashCredentialId("cred-1")).toHaveLength(64);
    expect(enrollmentIdentifier("u1")).toBe("passkey-enroll:u1");
    expect(factorChallengeIdentifier("s1")).toBe("passkey-factor:s1");
  });

  it("issues an enrollment code for an active user and writes verification + audit rows", async () => {
    const fixedNow = new Date("2026-12-03T12:00:00.000Z");
    const { db, insertedValues } = makeDb({
      selectQueue: [
        [{ email: "owner@example.test", id: "u1", status: "active" }],
      ],
    });
    const res = await issueEnrollmentCode(db, " Owner@Example.Test ", {
      now: () => fixedNow,
    });
    expect(res.userId).toBe("u1");
    expect(res.code).toMatch(/^[A-Z2-7]{20}$/);
    expect(res.expiresAt.toISOString()).toBe("2026-12-03T12:30:00.000Z");
    expect(insertedValues).toHaveLength(2);

    const { db: dbDefaultNow } = makeDb({
      selectQueue: [
        [{ email: "owner@example.test", id: "u1", status: "active" }],
      ],
    });
    const resDefault = await issueEnrollmentCode(
      dbDefaultNow,
      "owner@example.test"
    );
    expect(resDefault.code).toMatch(/^[A-Z2-7]{20}$/);
    expect(res.expiresAt.toISOString()).toBe("2026-12-03T12:30:00.000Z");
    expect(insertedValues).toHaveLength(2);
  });

  it("throws when issuing a code for a missing or inactive user", async () => {
    const { db: dbMissing } = makeDb({ selectQueue: [[]] });
    await expect(
      issueEnrollmentCode(dbMissing, "nobody@example.test")
    ).rejects.toThrow("User not found");

    const { db: dbInactive } = makeDb({
      selectQueue: [
        [{ email: "s@example.test", id: "u1", status: "suspended" }],
      ],
    });
    await expect(
      issueEnrollmentCode(dbInactive, "s@example.test")
    ).rejects.toThrow("User is not active");
  });

  it("resets second factor in transaction order and audits deleted counts", async () => {
    const { db, insertedValues } = makeDb({
      deleteReturningQueue: [[{ id: "pk1" }], [{ id: "s1" }, { id: "s2" }]],
      selectQueue: [
        [{ email: "owner@example.test", id: "u1" }],
        [{ id: "s1" }, { id: "s2" }],
      ],
    });

    const res = await resetSecondFactor(db, "owner@example.test");
    expect(res).toEqual({
      deletedPasskeys: 1,
      deletedSessions: 2,
      email: "owner@example.test",
      userId: "u1",
    });
    expect(insertedValues).toHaveLength(1);
  });

  it("resets second factor when user has no sessions and throws for unknown user", async () => {
    const { db } = makeDb({
      deleteReturningQueue: [[], []],
      selectQueue: [[{ email: "owner@example.test", id: "u1" }], []],
    });
    const res = await resetSecondFactor(db, "owner@example.test", {
      now: () => new Date("2026-12-03T12:00:00.000Z"),
    });
    expect(res.deletedPasskeys).toBe(0);
    expect(res.deletedSessions).toBe(0);

    const { db: dbMissing } = makeDb({ selectQueue: [[]] });
    await expect(
      resetSecondFactor(dbMissing, "missing@example.test")
    ).rejects.toThrow("User not found");
  });
});
