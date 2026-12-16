import { describe, expect, it, vi } from "vitest";
import { runAgentOutcomesTick } from "./tick.ts";

const makeWriter = () => {
  let text = "";
  return {
    write: (chunk: string | Uint8Array): boolean => {
      text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
      return true;
    },
    read: () => text,
  };
};

describe("runAgentOutcomesTick", () => {
  it("exits 1 when DATABASE_URL is missing or blank", async () => {
    const stdout = makeWriter();
    const stderr = makeWriter();
    const code = await runAgentOutcomesTick({
      env: { DATABASE_URL: "   " },
      stdout,
      stderr,
    });
    expect(code).toBe(1);
    expect(stderr.read()).toContain("DATABASE_URL is required");
    expect(stdout.read()).toBe("");
  });

  it("exits 1 when AGENT_OUTCOMES_TICK_LIMIT or RETENTION_DAYS is invalid", async () => {
    const stdout = makeWriter();
    const stderr = makeWriter();
    const badLimit = await runAgentOutcomesTick({
      env: {
        DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
        AGENT_OUTCOMES_TICK_LIMIT: "0",
      },
      stdout,
      stderr,
    });
    expect(badLimit).toBe(1);
    expect(stderr.read()).toContain("AGENT_OUTCOMES_TICK_LIMIT");

    const stderr2 = makeWriter();
    const badRetention = await runAgentOutcomesTick({
      env: {
        DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
        AGENT_OUTCOMES_RETENTION_DAYS: "99999",
      },
      stdout,
      stderr: stderr2,
    });
    expect(badRetention).toBe(1);
    expect(stderr2.read()).toContain("AGENT_OUTCOMES_RETENTION_DAYS");
  });

  it("drains due timeouts, prunes retention, prints JSON summary, and closes pool", async () => {
    const stdout = makeWriter();
    const stderr = makeWriter();
    const drainDueWatcherTimeouts = vi.fn().mockResolvedValue({
      claimed: 3,
      expired: 2,
      alreadySettled: 1,
      failed: 0,
      leaseLost: 0,
    });
    const pruneRetention = vi.fn().mockResolvedValue({
      prunedLeases: 4,
      prunedWatchers: 1,
      prunedTraces: 5,
    });
    const close = vi.fn().mockResolvedValue(undefined);

    const code = await runAgentOutcomesTick({
      env: {
        DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
        AGENT_OUTCOMES_TICK_LIMIT: "25",
        AGENT_OUTCOMES_LEASE_OWNER: "quantvps-cron",
        AGENT_OUTCOMES_RETENTION_DAYS: "60",
      },
      openRepository: () => ({
        repository: { drainDueWatcherTimeouts, pruneRetention },
        close,
      }),
      stdout,
      stderr,
    });

    expect(code).toBe(0);
    expect(drainDueWatcherTimeouts).toHaveBeenCalledWith({
      leaseOwner: "quantvps-cron",
      limit: 25,
    });
    expect(pruneRetention).toHaveBeenCalledWith({ retentionDays: 60 });
    expect(close).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stdout.read())).toEqual({
      ok: true,
      claimed: 3,
      expired: 2,
      alreadySettled: 1,
      failed: 0,
      leaseLost: 0,
      prunedLeases: 4,
      prunedWatchers: 1,
      prunedTraces: 5,
    });
    expect(stderr.read()).toBe("");
  });

  it("skips retention pruning when AGENT_OUTCOMES_RETENTION_DAYS is 0 and uses default owner", async () => {
    const stdout = makeWriter();
    const stderr = makeWriter();
    const drainDueWatcherTimeouts = vi.fn().mockResolvedValue({
      claimed: 0,
      expired: 0,
      alreadySettled: 0,
      failed: 0,
      leaseLost: 0,
    });
    const pruneRetention = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);

    const code = await runAgentOutcomesTick({
      env: {
        DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
        AGENT_OUTCOMES_RETENTION_DAYS: "0",
      },
      host: "quantvps",
      pid: 4242,
      openRepository: () => ({
        repository: { drainDueWatcherTimeouts, pruneRetention },
        close,
      }),
      stdout,
      stderr,
    });

    expect(code).toBe(0);
    expect(drainDueWatcherTimeouts).toHaveBeenCalledWith({
      leaseOwner: "agent-outcomes-tick:quantvps:4242",
      limit: 50,
    });
    expect(pruneRetention).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("exits 1 and closes pool when repository throws Error or non-Error", async () => {
    const stdout = makeWriter();
    const stderr = makeWriter();
    const close = vi.fn().mockResolvedValue(undefined);

    const code1 = await runAgentOutcomesTick({
      env: { DATABASE_URL: "postgresql://user:pass@localhost:5432/db" },
      openRepository: () => ({
        repository: {
          drainDueWatcherTimeouts: vi
            .fn()
            .mockRejectedValue(new Error("db connection lost")),
          pruneRetention: vi.fn(),
        },
        close,
      }),
      stdout,
      stderr,
    });
    expect(code1).toBe(1);
    expect(stderr.read()).toContain("db connection lost");
    expect(close).toHaveBeenCalledTimes(1);

    const stderr2 = makeWriter();
    const code2 = await runAgentOutcomesTick({
      env: { DATABASE_URL: "postgresql://user:pass@localhost:5432/db" },
      openRepository: () => ({
        repository: {
          drainDueWatcherTimeouts: vi.fn().mockRejectedValue("raw-failure"),
          pruneRetention: vi.fn(),
        },
        close,
      }),
      stdout,
      stderr: stderr2,
    });
    expect(code2).toBe(1);
    expect(stderr2.read()).toContain("raw-failure");
  });

  it("uses default createNodeDatabase path and exits 1 cleanly on unreachable port", async () => {
    const stdout = makeWriter();
    const stderr = makeWriter();
    const code = await runAgentOutcomesTick({
      env: {
        DATABASE_URL:
          "postgresql://darkfactory:darkfactory@127.0.0.1:1/darkfactory",
        AGENT_OUTCOMES_RETENTION_DAYS: "0",
      },
      stdout,
      stderr,
    });
    expect(code).toBe(1);
    expect(stderr.read()).toContain("agent-outcomes tick failed:");
  });
});
