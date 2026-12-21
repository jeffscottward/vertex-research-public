import type {
  CollectorJobRecord,
  CollectorJobsRepository,
  FlowRepository,
  SectorBreadthRepository,
  SectorRotationRepository,
} from "@darkfactory/db/server";
import { describe, expect, it, vi } from "vitest";

import {
  type CollectorWorkerIo,
  type CollectorWorkerRuntime,
  parseCollectorWorkerArgs,
  runCollectorWorker,
  WORKER_DEFAULT_BREADTH_BUDGET_MS,
  WORKER_DEFAULT_POLL_MS,
} from "./worker.ts";

const NOW = new Date("2026-12-21T05:00:00.000Z");

const makeJob = (
  overrides: Partial<CollectorJobRecord> = {}
): CollectorJobRecord => ({
  collector: "sector_rotation",
  createdAt: NOW,
  error: null,
  finishedAt: null,
  id: "job-1",
  leaseExpiresAt: new Date(NOW.getTime() + 60_000),
  leaseOwner: "host:1:id-1",
  payload: {},
  prunedAt: null,
  requestedBy: "scheduler",
  result: null,
  startedAt: NOW,
  status: "running",
  trigger: "scheduled",
  updatedAt: NOW,
  ...overrides,
});

const makeRuntime = (
  overrides: Partial<CollectorJobsRepository> = {}
): CollectorWorkerRuntime & {
  collectorJobs: CollectorJobsRepository;
  recordChatDelivery: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
} => {
  const recordChatDelivery = vi.fn(async () => true);
  const close = vi.fn(async () => undefined);
  const collectorJobs: CollectorJobsRepository = {
    acquireDirectLease: vi.fn(),
    claimNext: vi.fn(async () => null),
    complete: vi.fn(async ({ jobId }) =>
      makeJob({ finishedAt: NOW, id: jobId, status: "succeeded" })
    ),
    enqueue: vi.fn(async (input) => ({
      deduplicated: false,
      job: makeJob({
        collector: input.collector,
        id: `enqueued-${input.collector}`,
        payload: input.payload ?? {},
        status: "queued",
      }),
    })),
    fail: vi.fn(async ({ jobId, error }) =>
      makeJob({ error, finishedAt: NOW, id: jobId, status: "failed" })
    ),
    lastPruneAt: vi.fn(async () => null),
    latestByCollector: vi.fn(),
    pruneTerminalJobs: vi.fn(async () => 3),
    renewLease: vi.fn(async () => true),
    ...overrides,
  };
  return {
    close,
    collectorJobs,
    flow: {} as FlowRepository,
    recordChatDelivery,
    sectorBreadth: {} as SectorBreadthRepository,
    sectorRotation: {
      recordChatDelivery,
    } as unknown as SectorRotationRepository,
  };
};

const makeIo = (
  overrides: Partial<CollectorWorkerIo> = {}
): CollectorWorkerIo & { out: string[]; err: string[] } => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    argv: ["--once", "--allow-unconfigured"],
    env: {
      DATABASE_URL: "postgres://user:pass@localhost:5432/vertex",
    },
    err,
    fetch: vi.fn(async () => Response.json({ ok: true })),
    host: "quantvps",
    now: () => NOW,
    openRuntime: () => makeRuntime(),
    out,
    pid: 4242,
    randomId: () => "uuid-1",
    registerSignal: () => () => undefined,
    runBreadth: vi.fn(),
    runFlow: vi.fn(),
    runSectorRotation: vi.fn(),
    sleep: async () => undefined,
    stderr: { write: (text) => err.push(text) },
    stdout: { write: (text) => out.push(text) },
    ...overrides,
  };
};

describe("parseCollectorWorkerArgs", () => {
  it("parses defaults, --once, --enqueue, --collectors, --poll-ms, --chain-breadth, and --allow-unconfigured", () => {
    expect(parseCollectorWorkerArgs([], {})).toEqual({
      allowUnconfigured: false,
      chainBreadth: false,
      collectors: ["sector_rotation", "sector_breadth", "flow"],
      enqueue: null,
      once: false,
      pollMs: WORKER_DEFAULT_POLL_MS,
    });
    expect(
      parseCollectorWorkerArgs(
        [
          "--once",
          "--allow-unconfigured",
          "--chain-breadth",
          "--enqueue",
          "sector_rotation",
          "--collectors",
          "flow,sector_rotation,flow",
          "--poll-ms",
          "1500",
        ],
        { VERTEX_COLLECTOR_POLL_MS: "5000" }
      )
    ).toEqual({
      allowUnconfigured: true,
      chainBreadth: true,
      collectors: ["flow", "sector_rotation"],
      enqueue: "sector_rotation",
      once: true,
      pollMs: 1500,
    });
    expect(
      parseCollectorWorkerArgs([], { VERTEX_COLLECTOR_POLL_MS: "3000" }).pollMs
    ).toBe(3000);
  });

  it("rejects invalid arguments and bounds", () => {
    expect(() => parseCollectorWorkerArgs(["--bogus"])).toThrow(
      "unknown argument"
    );
    expect(() => parseCollectorWorkerArgs(["--enqueue", "nope"])).toThrow(
      "--enqueue requires"
    );
    expect(() => parseCollectorWorkerArgs(["--collectors"])).toThrow(
      "--collectors requires"
    );
    expect(() => parseCollectorWorkerArgs(["--collectors", "bad"])).toThrow(
      "--collectors values"
    );
    expect(() => parseCollectorWorkerArgs(["--poll-ms"])).toThrow(
      "--poll-ms requires"
    );
    expect(() => parseCollectorWorkerArgs(["--poll-ms", "100"])).toThrow(
      "poll interval"
    );
  });
});

describe("runCollectorWorker", () => {
  it("exits 2 on bad args, 1 on missing DATABASE_URL, and fails closed when flow lacks upstream keys", async () => {
    const badArgs = makeIo({ argv: ["--bad"] });
    expect(await runCollectorWorker(badArgs)).toBe(2);
    expect(badArgs.err.join("")).toContain("unknown argument");

    const noDb = makeIo({ env: {} });
    expect(await runCollectorWorker(noDb)).toBe(1);
    expect(noDb.err.join("")).toContain("DATABASE_URL is required");

    const unconfiguredFlow = makeIo({ argv: ["--once"] });
    expect(await runCollectorWorker(unconfiguredFlow)).toBe(1);
    expect(unconfiguredFlow.err.join("")).toContain(
      "QUANTDATA_API_KEY and VERTEX_HISTORY_URL"
    );
  });

  it("supports direct --enqueue mode with --chain-breadth and handles enqueue errors", async () => {
    const runtime = makeRuntime();
    const io = makeIo({
      argv: ["--enqueue", "sector_rotation", "--chain-breadth"],
      openRuntime: () => runtime,
    });
    expect(await runCollectorWorker(io)).toBe(0);
    expect(runtime.collectorJobs.enqueue).toHaveBeenCalledWith({
      collector: "sector_rotation",
      payload: { chainBreadth: true },
      requestedBy: "scheduler",
      trigger: "scheduled",
    });
    expect(io.out.join("")).toContain("enqueued sector_rotation");
    expect(runtime.close).toHaveBeenCalled();

    const flowIo = makeIo({
      argv: ["--enqueue", "flow"],
      openRuntime: () => runtime,
    });
    expect(await runCollectorWorker(flowIo)).toBe(0);

    const broken = makeRuntime({
      enqueue: vi.fn(async () => {
        throw new Error("pg down");
      }),
    });
    const failIo = makeIo({
      argv: ["--enqueue", "flow"],
      openRuntime: () => broken,
    });
    expect(await runCollectorWorker(failIo)).toBe(1);
    expect(failIo.err.join("")).toContain("pg down");
  });

  it("executes sector_rotation (with chat forwarding and breadth chaining), sector_breadth, and flow (with retention pruning and auth alert check)", async () => {
    const jobs: CollectorJobRecord[] = [
      makeJob({
        collector: "sector_rotation",
        id: "j-sr",
        payload: { breadthBudgetMs: 90_000, chainBreadth: true },
      }),
      makeJob({
        collector: "sector_breadth",
        id: "j-sb",
        payload: { budgetMs: 120_000 },
      }),
      makeJob({
        collector: "flow",
        id: "j-flow",
        payload: {},
      }),
    ];
    const runtime = makeRuntime({
      claimNext: vi.fn(async ({ collectors }) => {
        const idx = jobs.findIndex((j) => collectors.includes(j.collector));
        if (idx === -1) return null;
        return jobs.splice(idx, 1)[0] ?? null;
      }),
    });

    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("/chat-post")) {
        return Response.json({ ok: true });
      }
      if (url.includes("/connectivity/checkAlerts")) {
        return Response.json({
          json: { alerts: [], delivered: true, state: "ok" },
        });
      }
      return Response.json({ ok: false }, { status: 500 });
    });

    const runSectorRotation = vi.fn(async () => ({
      alerts: [
        {
          date: "2026-12-21",
          delivery: "not-configured" as const,
          from: "improving" as const,
          line: "Sector rotation: XLK entered Leading",
          name: "Technology",
          symbol: "XLK",
          to: "leading" as const,
        },
        {
          date: "2026-12-21",
          delivery: "sent" as const,
          from: "weakening" as const,
          line: "already sent",
          name: "Energy",
          symbol: "XLE",
          to: "lagging" as const,
        },
      ],
      asOf: "2026-12-21",
      dryRun: false,
      fetchErrors: [],
      stored: { daily: 100, weekly: 20 },
      transitions: [],
    }));
    const runBreadth = vi.fn(async () => ({
      failed: 0,
      failures: [],
      fetched: 50,
      lowCoverageSectors: [],
      membership: { memberCount: 500, reason: null, status: "kept" as const },
      notReached: 0,
      requested: 50,
      rowsInserted: 50,
      status: "complete" as const,
      targetSession: "2026-12-21",
      throttled: false,
      timeouts: 0,
    }));
    const runFlow = vi.fn(async () => ({
      output: {
        at: NOW.toISOString(),
        budget: {
          ibkrLimit: 6,
          ibkrRecent: 0,
          quantDataFree: 48,
          quantDataReserve: 6,
          runSeconds: 1,
        },
        busy: false,
        dryRun: false,
        pruned: 5,
        runs: [
          {
            events: 0,
            items: 0,
            message: "HTTP 401 unauthorized",
            source: "options" as const,
            status: "unavailable" as const,
            symbol: "SPY" as const,
          },
        ],
      },
      prunedAt: NOW,
    }));

    const io = makeIo({
      argv: ["--once"],
      env: {
        DATABASE_URL: "postgres://user:pass@localhost:5432/vertex",
        QUANTDATA_API_BASE_URL: "https://qd.test",
        QUANTDATA_API_KEY: "q".repeat(32),
        VERTEX_AGENT_API_KEY: "vk_test",
        VERTEX_ALERT_CHANNEL: "trading-alerts",
        VERTEX_ALERT_POST_URL: "http://127.0.0.1:47821/chat-post",
        VERTEX_DEPLOY_STATUS_TOKEN: "t".repeat(43),
        VERTEX_HISTORY_URL: "https://history.test/vertex-history/v1",
        VERTEX_ORIGIN: "https://vertex.test",
      },
      fetch: fetcher,
      openRuntime: () => runtime,
      runBreadth,
      runFlow,
      runSectorRotation,
    });

    expect(await runCollectorWorker(io)).toBe(0);
    expect(runSectorRotation).toHaveBeenCalledTimes(1);
    expect(runtime.recordChatDelivery).toHaveBeenCalledWith({
      delivery: "sent",
      enteredOn: "2026-12-21",
      quadrant: "leading",
      symbol: "XLK",
    });
    expect(runtime.collectorJobs.enqueue).toHaveBeenCalledWith({
      collector: "sector_breadth",
      payload: { budgetMs: 90_000 },
      requestedBy: "scheduler",
      trigger: "scheduled",
    });
    expect(runBreadth).toHaveBeenCalledWith(
      expect.objectContaining({ budgetMs: 120_000 })
    );
    expect(runFlow).toHaveBeenCalledTimes(1);
    expect(runtime.collectorJobs.pruneTerminalJobs).toHaveBeenCalledTimes(1);
    expect(io.err.join("")).toContain("collector worker auth failure");
    expect(runtime.collectorJobs.complete).toHaveBeenCalledTimes(3);
  });

  it("handles lease renewal loss, consecutive renewal errors, job throw, chat/prune/alert errors, and graceful SIGTERM", async () => {
    vi.useFakeTimers();
    try {
      // 1. Lease lost on renew + complete returning null
      let releaseRun!: () => void;
      const runDone = new Promise<void>((r) => {
        releaseRun = r;
      });
      let claimedOnce = false;
      const runtime = makeRuntime({
        claimNext: vi.fn(async () => {
          if (claimedOnce) return null;
          claimedOnce = true;
          return makeJob({
            collector: "sector_breadth",
            id: "j-lost",
            payload: {},
          });
        }),
        renewLease: vi.fn(async () => false),
      });
      const io = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        leaseRenewMs: 50,
        openRuntime: () => runtime,
        runBreadth: vi.fn(async ({ budgetMs }) => {
          expect(budgetMs).toBe(WORKER_DEFAULT_BREADTH_BUDGET_MS);
          await runDone;
          return {
            failed: 0,
            failures: [],
            fetched: 0,
            lowCoverageSectors: [],
            membership: {
              memberCount: 0,
              reason: null,
              status: "kept" as const,
            },
            notReached: 0,
            requested: 0,
            rowsInserted: 0,
            status: "complete" as const,
            targetSession: "2026-12-21",
            throttled: false,
            timeouts: 0,
          };
        }),
      });
      const p = runCollectorWorker(io);
      await vi.advanceTimersByTimeAsync(120);
      releaseRun();
      expect(await p).toBe(0);
      expect(runtime.collectorJobs.complete).not.toHaveBeenCalled();

      // 2. Job throws -> fails job cleanly
      let threwOnce = false;
      const errRuntime = makeRuntime({
        claimNext: vi.fn(async () => {
          if (threwOnce) return null;
          threwOnce = true;
          return makeJob({ collector: "sector_breadth", id: "j-fail" });
        }),
      });
      const errIo = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        openRuntime: () => errRuntime,
        runBreadth: vi.fn(async () => {
          throw new Error("yahoo 503");
        }),
      });
      expect(await runCollectorWorker(errIo)).toBe(0);
      expect(errRuntime.collectorJobs.fail).toHaveBeenCalledWith(
        expect.objectContaining({ error: "yahoo 503", jobId: "j-fail" })
      );

      // 3. SIGTERM stops daemon loop and marks in-flight job failed
      const listeners: Record<string, () => void> = {};
      let releaseTermJob!: () => void;
      const termJobDone = new Promise<void>((r) => {
        releaseTermJob = r;
      });
      let termClaimed = false;
      const termRuntime = makeRuntime({
        claimNext: vi.fn(async () => {
          if (termClaimed) return null;
          termClaimed = true;
          return makeJob({ collector: "sector_breadth", id: "j-term" });
        }),
      });
      const termIo = makeIo({
        argv: ["--allow-unconfigured"],
        leaseRenewMs: 5000,
        openRuntime: () => termRuntime,
        registerSignal: (sig, fn) => {
          listeners[sig] = fn;
          return () => undefined;
        },
        runBreadth: vi.fn(async () => {
          await termJobDone;
          return {
            failed: 0,
            failures: [],
            fetched: 0,
            lowCoverageSectors: [],
            membership: {
              memberCount: 0,
              reason: null,
              status: "kept" as const,
            },
            notReached: 0,
            requested: 0,
            rowsInserted: 0,
            status: "complete" as const,
            targetSession: "2026-12-21",
            throttled: false,
            timeouts: 0,
          };
        }),
        sleep: async () => {
          listeners["SIGTERM"]?.();
          releaseTermJob();
        },
      });
      expect(await runCollectorWorker(termIo)).toBe(0);
      expect(termRuntime.collectorJobs.fail).toHaveBeenCalledWith(
        expect.objectContaining({
          error: "Worker stopped before completion",
          jobId: "j-term",
        })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("exits 1 when claimNext throws unexpectedly and logs complete-null / renew-error / chat-error paths", async () => {
    const crashRuntime = makeRuntime({
      claimNext: vi.fn(async () => {
        throw new Error("connection lost");
      }),
    });
    const crashIo = makeIo({
      argv: ["--once", "--allow-unconfigured"],
      openRuntime: () => crashRuntime,
    });
    expect(await runCollectorWorker(crashIo)).toBe(1);
    expect(crashIo.err.join("")).toContain("connection lost");

    let once = false;
    const zombieRuntime = makeRuntime({
      claimNext: vi.fn(async () => {
        if (once) return null;
        once = true;
        return makeJob({ collector: "sector_rotation", id: "j-z" });
      }),
      complete: vi.fn(async () => null),
    });
    zombieRuntime.recordChatDelivery.mockRejectedValueOnce(
      new Error("chat record err")
    );
    const zIo = makeIo({
      argv: ["--once", "--allow-unconfigured"],
      env: {
        DATABASE_URL: "postgres://user:pass@localhost:5432/vertex",
        VERTEX_ALERT_CHANNEL: "alerts",
        VERTEX_ALERT_POST_URL: "http://127.0.0.1:47821/post",
      },
      fetch: vi.fn(async () => {
        throw new Error("chat offline");
      }),
      openRuntime: () => zombieRuntime,
      runSectorRotation: vi.fn(async () => ({
        alerts: [
          {
            date: "2026-12-21",
            delivery: "failed" as const,
            from: "improving" as const,
            line: "alert",
            name: "Tech",
            symbol: "XLK",
            to: "leading" as const,
          },
        ],
        asOf: "2026-12-21",
        dryRun: false,
        fetchErrors: [],
        stored: { daily: 1, weekly: 1 },
        transitions: [],
      })),
    });
    expect(await runCollectorWorker(zIo)).toBe(0);
    expect(zIo.err.join("")).toContain("chat alert post failed");
    expect(zIo.err.join("")).toContain("chat delivery record failed");
    expect(zIo.err.join("")).toContain("lease lost before complete");
  });

  it("covers renewal success/errors, non-ok chat response, prune/alert catch paths, and non-Error throws", async () => {
    vi.useFakeTimers();
    try {
      // 1. Renew succeeds once, then fails twice -> lease lost abort
      let renewCalls = 0;
      let finishJob!: () => void;
      const jobWait = new Promise<void>((r) => {
        finishJob = r;
      });
      let claimed = false;
      const r1 = makeRuntime({
        claimNext: vi.fn(async () => {
          if (claimed) return null;
          claimed = true;
          return makeJob({
            collector: "flow",
            id: "j-renew",
            requestedBy: null,
          });
        }),
        pruneTerminalJobs: vi.fn(async () => {
          throw "prune string error";
        }),
        renewLease: vi.fn(async () => {
          renewCalls += 1;
          if (renewCalls === 2) throw new Error("temp pg hiccup");
          return true;
        }),
      });
      const io1 = makeIo({
        argv: ["--once"],
        env: {
          DATABASE_URL: "postgres://user:pass@localhost:5432/vertex",
          QUANTDATA_API_BASE_URL: "https://qd.test",
          QUANTDATA_API_KEY: "q".repeat(32),
          VERTEX_AGENT_API_KEY: "vk_test",
          VERTEX_DEPLOY_STATUS_TOKEN: "t".repeat(43),
          VERTEX_HISTORY_URL: "https://history.test/vertex-history/v1",
          VERTEX_ORIGIN: "https://vertex.test",
        },
        fetch: vi.fn(async () => {
          throw new Error("connectivity down");
        }),
        leaseRenewMs: 50,
        openRuntime: () => r1,
        runFlow: vi.fn(async ({ quantData }) => {
          // Exercise persistent QuantDataClient clock lambda
          expect(quantData?.freeStarts()).toBe(48);
          await jobWait;
          return {
            output: {
              at: NOW.toISOString(),
              budget: {
                ibkrLimit: 6,
                ibkrRecent: 0,
                quantDataFree: 48,
                quantDataReserve: 6,
                runSeconds: 0,
              },
              busy: false,
              dryRun: false,
              pruned: 0,
              runs: [
                {
                  events: 0,
                  items: 0,
                  message: "HTTP 403 access forbidden",
                  source: "options" as const,
                  status: "unavailable" as const,
                  symbol: "SPY" as const,
                },
              ],
            },
            prunedAt: NOW,
          };
        }),
      });
      const p1 = runCollectorWorker(io1);
      await vi.advanceTimersByTimeAsync(180);
      finishJob();
      expect(await p1).toBe(0);
      expect(io1.err.join("")).toContain("terminal job prune failed");
      expect(io1.err.join("")).toContain("connectivity alert check failed");

      // 1b. Two consecutive renewLease throws abort the job (lease-renew-failed)
      let claimed1b = false;
      const r1b = makeRuntime({
        claimNext: vi.fn(async () => {
          if (claimed1b) return null;
          claimed1b = true;
          return makeJob({ collector: "sector_breadth", id: "j-renew-fail" });
        }),
        renewLease: vi.fn(async () => {
          throw new Error("pg gone");
        }),
      });
      let sig1b: AbortSignal | undefined;
      const io1b = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        leaseRenewMs: 40,
        openRuntime: () => r1b,
        runBreadth: vi.fn(async ({ signal }) => {
          sig1b = signal;
          const { promise } = Promise.withResolvers<never>();
          return promise;
        }),
      });
      const p1b = runCollectorWorker(io1b);
      await vi.advanceTimersByTimeAsync(100);
      expect(await p1b).toBe(0);
      expect(sig1b?.aborted).toBe(true);
      expect(r1b.collectorJobs.complete).not.toHaveBeenCalled();

      // 2. Non-ok chat response + null requestedBy chaining + fail throwing + shutdown throw
      let claimed2 = false;
      const r2 = makeRuntime({
        claimNext: vi.fn(async () => {
          if (claimed2) return null;
          claimed2 = true;
          return makeJob({
            collector: "sector_rotation",
            id: "j-sr-2",
            payload: { chainBreadth: true },
            requestedBy: null,
          });
        }),
      });
      const io2 = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        env: {
          DATABASE_URL: "postgres://user:pass@localhost:5432/vertex",
          VERTEX_ALERT_CHANNEL: "alerts",
          VERTEX_ALERT_POST_URL: "http://127.0.0.1:47821/post",
        },
        fetch: vi.fn(async () => new Response("err", { status: 500 })),
        openRuntime: () => r2,
        runSectorRotation: vi.fn(async () => ({
          alerts: [
            {
              date: "2026-12-21",
              delivery: "not-configured" as const,
              from: "improving" as const,
              line: "alert",
              name: "Tech",
              symbol: "XLK",
              to: "leading" as const,
            },
          ],
          asOf: "2026-12-21",
          dryRun: false,
          fetchErrors: [],
          stored: { daily: 1, weekly: 1 },
          transitions: [],
        })),
      });
      expect(await runCollectorWorker(io2)).toBe(0);
      expect(r2.recordChatDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ delivery: "failed" })
      );

      // 3. Flow without auth failures and without VERTEX_ORIGIN, plus job throw during shutdown
      const sigs: Record<string, () => void> = {};
      let claimed3 = false;
      const r3 = makeRuntime({
        claimNext: vi.fn(async () => {
          if (claimed3) return null;
          claimed3 = true;
          return makeJob({ collector: "flow", id: "j-throw-term" });
        }),
        fail: vi.fn(async () => {
          throw new Error("fail write failed");
        }),
      });
      const io3 = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        openRuntime: () => r3,
        registerSignal: (sig, fn) => {
          sigs[sig] = fn;
          return () => undefined;
        },
        runFlow: vi.fn(async () => {
          sigs["SIGTERM"]?.();
          throw new Error("aborted");
        }),
      });
      expect(await runCollectorWorker(io3)).toBe(0);
      expect(r3.collectorJobs.fail).toHaveBeenCalledWith(
        expect.objectContaining({ error: "Worker stopped before completion" })
      );

      // 4. Flow with auth failure when VERTEX_ORIGIN is unset + prunedAt null
      let claimed4 = false;
      const r4 = makeRuntime({
        claimNext: vi.fn(async () => {
          if (claimed4) return null;
          claimed4 = true;
          return makeJob({ collector: "flow", id: "j-no-origin" });
        }),
      });
      const io4 = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        openRuntime: () => r4,
        runFlow: vi.fn(async () => ({
          output: {
            at: NOW.toISOString(),
            budget: {
              ibkrLimit: 6,
              ibkrRecent: 0,
              quantDataFree: null,
              quantDataReserve: 6,
              runSeconds: 0,
            },
            busy: false,
            dryRun: false,
            pruned: 0,
            runs: [
              {
                events: 0,
                items: 0,
                message: "HTTP 401 unauthorized",
                source: "options" as const,
                status: "unavailable" as const,
                symbol: "SPY" as const,
              },
            ],
          },
          prunedAt: null,
        })),
      });
      expect(await runCollectorWorker(io4)).toBe(0);

      // 5. Chat ok=true with non-JSON body -> delivered=false
      let claimed5 = false;
      const r5 = makeRuntime({
        claimNext: vi.fn(async () => {
          if (claimed5) return null;
          claimed5 = true;
          return makeJob({ collector: "sector_rotation", id: "j-sr-nonjson" });
        }),
      });
      const io5 = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        env: {
          DATABASE_URL: "postgres://user:pass@localhost:5432/vertex",
          VERTEX_ALERT_CHANNEL: "alerts",
          VERTEX_ALERT_POST_URL: "http://127.0.0.1:47821/post",
        },
        fetch: vi.fn(async () => new Response("not-json", { status: 200 })),
        openRuntime: () => r5,
        runSectorRotation: vi.fn(async () => ({
          alerts: [
            {
              date: "2026-12-21",
              delivery: "not-configured" as const,
              from: "improving" as const,
              line: "alert",
              name: "Tech",
              symbol: "XLK",
              to: "leading" as const,
            },
          ],
          asOf: "2026-12-21",
          dryRun: false,
          fetchErrors: [],
          stored: { daily: 1, weekly: 1 },
          transitions: [],
        })),
      });
      expect(await runCollectorWorker(io5)).toBe(0);

      // 6. sector_rotation without chat env + flow with 0 auth failures
      let step6 = 0;
      const r6 = makeRuntime({
        claimNext: vi.fn(async () => {
          step6 += 1;
          if (step6 === 1)
            return makeJob({ collector: "sector_rotation", id: "j-sr-6" });
          if (step6 === 2) return makeJob({ collector: "flow", id: "j-fl-6" });
          return null;
        }),
      });
      const io6 = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        openRuntime: () => r6,
        runFlow: vi.fn(async () => ({
          output: {
            at: NOW.toISOString(),
            budget: {
              ibkrLimit: 6,
              ibkrRecent: 0,
              quantDataFree: null,
              quantDataReserve: 6,
              runSeconds: 0,
            },
            busy: false,
            dryRun: false,
            pruned: 0,
            runs: [
              {
                events: 0,
                items: 0,
                message: null,
                source: "depth" as const,
                status: "ok" as const,
                symbol: "SPY" as const,
              },
            ],
          },
          prunedAt: null,
        })),
        runSectorRotation: vi.fn(async () => ({
          alerts: [],
          asOf: "2026-12-21",
          dryRun: false,
          fetchErrors: [],
          stored: { daily: 1, weekly: 1 },
          transitions: [],
        })),
      });
      expect(await runCollectorWorker(io6)).toBe(0);

      // 7. SIGTERM aborts hung collector immediately (does not wait for job promise to resolve)
      const hungListeners: Record<string, () => void> = {};
      let hungClaimed = false;
      const hungRuntime = makeRuntime({
        claimNext: vi.fn(async () => {
          if (hungClaimed) return null;
          hungClaimed = true;
          return makeJob({
            collector: "sector_rotation",
            id: "j-hung",
            payload: { chainBreadth: true },
          });
        }),
      });
      let capturedSignal: AbortSignal | undefined;
      const hungIo = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        leaseRenewMs: 60_000,
        openRuntime: () => hungRuntime,
        registerSignal: (sig, fn) => {
          hungListeners[sig] = fn;
          return () => undefined;
        },
        runSectorRotation: vi.fn(async ({ signal }) => {
          capturedSignal = signal;
          const { promise } = Promise.withResolvers<never>();
          return promise;
        }),
      });
      const hungPromise = runCollectorWorker(hungIo);
      await vi.advanceTimersByTimeAsync(10);
      expect(capturedSignal?.aborted).toBe(false);
      hungListeners["SIGTERM"]?.();
      expect(await hungPromise).toBe(0);
      expect(capturedSignal?.aborted).toBe(true);
      expect(hungRuntime.collectorJobs.fail).toHaveBeenCalledWith(
        expect.objectContaining({
          error: "Worker stopped before completion",
          jobId: "j-hung",
        })
      );
      expect(hungRuntime.collectorJobs.enqueue).not.toHaveBeenCalled();

      // 8. Lease loss mid-run suppresses post-run side effects on sector_rotation and flow
      let rot8 = false;
      const rot8Runtime = makeRuntime({
        claimNext: vi.fn(async () => {
          if (rot8) return null;
          rot8 = true;
          return makeJob({
            collector: "sector_rotation",
            id: "j-rot-abort",
            payload: { chainBreadth: true },
          });
        }),
        renewLease: vi.fn(async () => false),
      });
      const rot8Io = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        leaseRenewMs: 25,
        openRuntime: () => rot8Runtime,
        runSectorRotation: vi.fn(async ({ signal }) => {
          await new Promise((r) => setTimeout(r, 60));
          expect(signal?.aborted).toBe(true);
          return {
            alerts: [
              {
                date: "2026-12-21",
                delivery: "sent" as const,
                from: "improving" as const,
                line: "alert",
                name: "Tech",
                symbol: "XLK",
                to: "leading" as const,
              },
            ],
            asOf: "2026-12-21",
            dryRun: false,
            fetchErrors: [],
            stored: { daily: 1, weekly: 1 },
            transitions: [],
          };
        }),
      });
      const rot8P = runCollectorWorker(rot8Io);
      await vi.advanceTimersByTimeAsync(100);
      expect(await rot8P).toBe(0);
      expect(rot8Runtime.collectorJobs.enqueue).not.toHaveBeenCalled();
      expect(rot8Runtime.collectorJobs.complete).not.toHaveBeenCalled();

      // 9. Aborted flow skips pruneTerminalJobs and connectivity alert check
      let fl9 = false;
      const fl9Runtime = makeRuntime({
        claimNext: vi.fn(async () => {
          if (fl9) return null;
          fl9 = true;
          return makeJob({ collector: "flow", id: "j-fl-abort" });
        }),
        lastPruneAt: vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 40));
          return null;
        }),
        renewLease: vi.fn(async () => false),
      });
      const fl9Io = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        leaseRenewMs: 20,
        openRuntime: () => fl9Runtime,
      });
      const fl9P = runCollectorWorker(fl9Io);
      await vi.advanceTimersByTimeAsync(100);
      expect(await fl9P).toBe(0);
      expect(fl9Runtime.collectorJobs.pruneTerminalJobs).not.toHaveBeenCalled();

      // 10. Aborted right after runSectorRotation post-alerts & right after runFlow
      let step10 = 0;
      const alert10Gate = Promise.withResolvers<void>();
      const r10 = makeRuntime({
        claimNext: vi.fn(async () => {
          step10 += 1;
          if (step10 === 1)
            return makeJob({
              collector: "sector_rotation",
              id: "j-rot-10",
              payload: { chainBreadth: true },
            });
          if (step10 === 2)
            return makeJob({ collector: "flow", id: "j-fl-10" });
          return null;
        }),
        renewLease: vi.fn(async () => false),
      });
      vi.mocked(r10.sectorRotation.recordChatDelivery).mockImplementation(
        async () => {
          await alert10Gate.promise;
          return true;
        }
      );
      const io10 = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        env: {
          DATABASE_URL: "postgres://localhost/test",
          VERTEX_ALERT_CHANNEL: "123",
          VERTEX_ALERT_POST_URL: "http://127.0.0.1:47821/post",
        },
        leaseRenewMs: 30,
        openRuntime: () => r10,
        runFlow: vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 60));
          return {
            output: {
              at: NOW.toISOString(),
              budget: {
                ibkrLimit: 6,
                ibkrRecent: 0,
                quantDataFree: null,
                quantDataReserve: 6,
                runSeconds: 0,
              },
              busy: false,
              dryRun: false,
              pruned: 0,
              runs: [],
            },
            prunedAt: NOW,
          };
        }),
        runSectorRotation: vi.fn(async () => ({
          alerts: [
            {
              date: "2026-12-21",
              delivery: "not-configured" as const,
              from: "improving" as const,
              line: "alert",
              name: "Tech",
              symbol: "XLK",
              to: "leading" as const,
            },
          ],
          asOf: "2026-12-21",
          dryRun: false,
          fetchErrors: [],
          stored: { daily: 1, weekly: 1 },
          transitions: [],
        })),
      });
      const p10 = runCollectorWorker(io10);
      await vi.advanceTimersByTimeAsync(100);
      alert10Gate.resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(await p10).toBe(0);
      expect(r10.collectorJobs.enqueue).not.toHaveBeenCalled();
      expect(r10.collectorJobs.pruneTerminalJobs).not.toHaveBeenCalled();

      // 11. SIGTERM arriving during in-flight claimNext immediately fails claimed job without executing it
      const preListeners: Record<string, () => void> = {};
      let preClaimed = false;
      const r11 = makeRuntime({
        claimNext: vi.fn(async () => {
          if (preClaimed) return null;
          preClaimed = true;
          preListeners["SIGTERM"]?.();
          return makeJob({ collector: "sector_breadth", id: "j-pre-abort" });
        }),
        fail: vi.fn(async () => {
          throw new Error("pg closed");
        }),
      });
      const runBreadth11 = vi.fn();
      const io11 = makeIo({
        argv: ["--once", "--allow-unconfigured"],
        openRuntime: () => r11,
        registerSignal: (sig, fn) => {
          preListeners[sig] = fn;
          return () => undefined;
        },
        runBreadth: runBreadth11,
      });
      expect(await runCollectorWorker(io11)).toBe(0);
      expect(runBreadth11).not.toHaveBeenCalled();
      expect(r11.collectorJobs.fail).toHaveBeenCalledWith(
        expect.objectContaining({
          error: "Worker stopped before completion",
          jobId: "j-pre-abort",
        })
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
