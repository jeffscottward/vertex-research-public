import { afterEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
  let lastOptions: {
    connectionString: string;
    maxConnections?: number;
    onError?: (error: Error) => void;
    queryTimeoutMillis?: number;
  } | null = null;
  const close = vi.fn(async () => undefined);
  return {
    close,
    createCollectorJobsRepository: vi.fn(() => ({ tag: "collectorJobs" })),
    createFlowRepository: vi.fn(() => ({ tag: "flow" })),
    createNodeDatabase: vi.fn((options) => {
      lastOptions = options;
      return { close, db: { tag: "db" } };
    }),
    createSectorBreadthRepository: vi.fn(() => ({ tag: "sectorBreadth" })),
    createSectorRotationRepository: vi.fn(() => ({ tag: "sectorRotation" })),
    getLastOptions: () => lastOptions,
  };
});

vi.mock("@darkfactory/db/server", () => ({
  createCollectorJobsRepository: hoisted.createCollectorJobsRepository,
  createFlowRepository: hoisted.createFlowRepository,
  createNodeDatabase: hoisted.createNodeDatabase,
  createSectorBreadthRepository: hoisted.createSectorBreadthRepository,
  createSectorRotationRepository: hoisted.createSectorRotationRepository,
}));

import {
  createCollectorWorkerCliIo,
  openCollectorWorkerRuntime,
  runCollectorWorkerCli,
  sleepWithSignal,
} from "./cli.ts";

describe("scripts/collector-worker/cli", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sleepWithSignal resolves immediately when aborted, on timer, and on mid-sleep abort", async () => {
    vi.useFakeTimers();

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      sleepWithSignal(1000, preAborted.signal)
    ).resolves.toBeUndefined();

    const timerController = new AbortController();
    const timerPromise = sleepWithSignal(250, timerController.signal);
    await vi.advanceTimersByTimeAsync(250);
    await expect(timerPromise).resolves.toBeUndefined();

    const midController = new AbortController();
    const midPromise = sleepWithSignal(5000, midController.signal);
    midController.abort();
    await expect(midPromise).resolves.toBeUndefined();
  });

  it("openCollectorWorkerRuntime configures pool timeout and stderr pool error logging", async () => {
    const errChunks: string[] = [];
    const runtime = openCollectorWorkerRuntime("postgres://localhost/test", {
      write: (chunk: string) => {
        errChunks.push(chunk);
        return true;
      },
    });
    const opts = hoisted.getLastOptions();
    expect(opts).toMatchObject({
      connectionString: "postgres://localhost/test",
      maxConnections: 6,
      queryTimeoutMillis: 30_000,
    });
    opts?.onError?.(new Error("connection reset"));
    expect(errChunks.join("")).toContain("pool error: connection reset");
    await runtime.close();
    expect(hoisted.close).toHaveBeenCalled();

    // Default stderr path
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    openCollectorWorkerRuntime("postgres://localhost/default-stderr");
    hoisted.getLastOptions()?.onError?.(new Error("idle reset"));
    expect(stderrSpy).toHaveBeenCalledWith(
      "collector worker: pool error: idle reset\n"
    );
  });

  it("createCollectorWorkerCliIo wires default callbacks and runCollectorWorkerCli delegates", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ok"));
    const io = createCollectorWorkerCliIo();
    expect(io.now()).toBeInstanceOf(Date);
    await io.fetch("https://example.test", { method: "GET" });
    expect(fetchSpy).toHaveBeenCalledWith("https://example.test", {
      method: "GET",
    });

    const listener = vi.fn();
    const off = io.registerSignal("SIGTERM", listener);
    off();

    const rt = io.openRuntime("postgres://localhost/from-io");
    await rt.close();

    const err: string[] = [];
    const code = await runCollectorWorkerCli({
      argv: ["--once"],
      env: {},
      stderr: {
        write: (chunk: string) => {
          err.push(chunk);
          return true;
        },
      } as unknown as NodeJS.WriteStream,
    });
    expect(code).toBe(1);
    expect(err.join("")).toContain("DATABASE_URL is required");
  });
});
