import { afterEach, describe, expect, it, vi } from "vitest";
import { runPasskeyHostCli } from "./cli.ts";

const issueMock = vi.fn();
const resetMock = vi.fn();
const finalizeMock = vi.fn();
const openScopeMock = vi.fn();

vi.mock("@darkfactory/auth/server", () => ({
  issueEnrollmentCode: (...args: unknown[]) => issueMock(...args),
  resetSecondFactor: (...args: unknown[]) => resetMock(...args),
}));

vi.mock("@darkfactory/db/server", () => ({
  openRequestScope: (...args: unknown[]) => openScopeMock(...args),
}));

describe("runPasskeyHostCli", () => {
  const originalDbUrl = process.env["DATABASE_URL"];

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalDbUrl === undefined) {
      delete process.env["DATABASE_URL"];
    } else {
      process.env["DATABASE_URL"] = originalDbUrl;
    }
  });

  it("fails when DATABASE_URL is missing", async () => {
    delete process.env["DATABASE_URL"];
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    expect(await runPasskeyHostCli(["issue-code", "--email", "a@b.test"])).toBe(
      1
    );
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("DATABASE_URL is required")
    );
  });

  it("fails on invalid command or missing email", async () => {
    process.env["DATABASE_URL"] = "postgresql://local/db";
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(await runPasskeyHostCli(["unknown"])).toBe(1);
    expect(await runPasskeyHostCli(["issue-code"])).toBe(1);
  });

  it("runs issue-code and reset commands and finalizes scope", async () => {
    process.env["DATABASE_URL"] = "postgresql://local/db";
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    openScopeMock.mockImplementation(
      async (opts: { schedule: (t: Promise<unknown>) => void }) => {
        opts.schedule(Promise.reject(new Error("ignored")));
        return { db: {}, finalize: finalizeMock };
      }
    );
    issueMock.mockResolvedValueOnce({
      code: "AAAAAAAAAAAAAAAAAAAA",
      email: "owner@example.test",
      expiresAt: new Date("2026-12-03T12:30:00.000Z"),
    });
    expect(
      await runPasskeyHostCli(["issue-code", "--email", "owner@example.test"])
    ).toBe(0);
    expect(stdout).toHaveBeenCalledWith(
      expect.stringContaining("AAAAAAAAAAAAAAAAAAAA")
    );

    resetMock.mockResolvedValueOnce({
      deletedPasskeys: 1,
      deletedSessions: 2,
      email: "owner@example.test",
    });
    expect(
      await runPasskeyHostCli(["reset", "--email", "owner@example.test"])
    ).toBe(0);
    expect(finalizeMock).toHaveBeenCalledTimes(2);

    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    issueMock.mockRejectedValueOnce("non-error-failure");
    expect(
      await runPasskeyHostCli(["issue-code", "--email", "owner@example.test"])
    ).toBe(1);
  });
});
