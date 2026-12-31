import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { BACKTEST_RUN_NAUTILUS_ENGINE } from "../../packages/api/src/contracts/backtest-runs.ts";
import { NAUTILUS_GPU_NOTE } from "../../packages/api/src/contracts/engine-comparison.ts";
import {
  AGENT_KEY_LIMIT,
  AGENT_KEY_WINDOW_MS,
  API_STALE_MS,
  batchRequest,
  COMPLETE_ATTEMPTS,
  COMPLETE_RETRY_MS,
  type CommandOutcome,
  DEFAULT_IDLE_MAX_MS,
  DEFAULT_IDLE_MS,
  DEFAULT_PROCESSES,
  DELIVERY_MARGIN_MS,
  DELIVERY_MAX_BYTES,
  DELIVERY_MIN_WAIT_MS,
  deliveryChunks,
  fileAgeMs,
  isExecutableFile,
  type LockState,
  MAX_PROCESSES,
  MAX_REQUEST_BUDGET,
  MIN_QUIET_PAUSE_MS,
  NAUTILUS_RUN_TIMEOUT_MS,
  type NautilusWorkerIo,
  PAUSE_FILE_MAX_AGE_MS,
  PAUSE_POLL_MS,
  QUIET_PAUSE_MS,
  REJECTED_ERROR,
  REQUEST_BUDGET,
  readBatchOutput,
  restartLockState,
  retryAfterMs,
  runCommand,
  runNautilusWorker,
  sleep,
  splitRuns,
  stopSignal,
  TOO_LARGE_ERROR,
  UNDELIVERED_ERROR,
} from "./nautilus-worker.ts";

const engine = BACKTEST_RUN_NAUTILUS_ENGINE;
const PAUSE_FILE = "/state/vertex-nautilus-worker.pause";
const RESTART_LOCK = "/state/vertex-web-restart.lock";
const env = {
  VERTEX_AGENT_API_KEY: "secret-key",
  VERTEX_NAUTILUS_PYTHON: "/venv/bin/python",
  VERTEX_ORIGIN: "https://vertex.example.test/portal",
  VERTEX_WORKER_PAUSE_FILE: PAUSE_FILE,
  VERTEX_WORKER_RESTART_LOCK: RESTART_LOCK,
  // validation-job.test.ts covers the validations; here every request is a backtest request.
  VERTEX_WORKER_VALIDATIONS: "off",
};
const SHA = "b".repeat(64);

const spec = {
  costBps: 5,
  from: "1970-01-01",
  initialCapital: 10_000,
  rule: { fast: 1, kind: "smaCross" as const, slow: 2 },
  stopLossPct: 0,
  symbol: "SPY",
  takeProfitPct: 0,
  timeframe: "1d" as const,
  to: "1970-01-04",
};

const batchRun = (id: string, first = 0, end = 4) => ({
  costs: null,
  end,
  first,
  id,
  sectorQuadrants: null,
  spec,
});

/** A claimed batch of `count` runs (run-1, run-2, ...). */
const claimedBatch = (count = 1) => ({
  bars: {
    c: [10, 11, 12, 13],
    h: [11, 12, 13, 14],
    l: [9, 10, 11, 12],
    o: [10, 10, 11, 12],
    t: [0, 86_400_000, 172_800_000, 259_200_000],
    v: [null, 5, 6, 7],
  },
  runs: Array.from({ length: count }, (_, index) =>
    batchRun(`run-${index + 1}`)
  ),
  seriesSha256: SHA,
});

const caseResult = {
  equity: [1, 1, 1.05, 1.1],
  stats: { bars: 4, trades: 0 },
  trades: [],
};

/** The batch output for the cases of a batch request: every case succeeds. */
const batchOutput = (
  input: string,
  overrides: Partial<{ engine: string; usage: unknown }> = {}
): string => {
  const request = JSON.parse(input) as { cases: { id: string }[] };
  return JSON.stringify({
    engine,
    results: request.cases.map((entry) => ({
      id: entry.id,
      result: caseResult,
      wallMs: 12,
    })),
    usage: { cpuMs: 80, wallMs: 150 },
    ...overrides,
  });
};

const outcome = (overrides: Partial<CommandOutcome> = {}): CommandOutcome => ({
  code: 0,
  stderr: "",
  stdout: "",
  stopped: false,
  timedOut: false,
  ...overrides,
});

type Call = Readonly<{ path: string; input: unknown; init: RequestInit }>;
type Items = { id: string; error?: string }[];

const ALERT_URL = "http://127.0.0.1:8790/post";
const alertEnv = {
  ...env,
  VERTEX_ALERT_CHANNEL: "vertex-ops",
  VERTEX_ALERT_POST_URL: ALERT_URL,
};
const unavailable = () => new Response("unavailable", { status: 503 });

/** Every item stored: a result succeeds, an error fails. */
const stored = (input: unknown) =>
  Response.json({
    json: {
      outcomes: (input as { items: Items }).items.map((item) => ({
        id: item.id,
        status: item.error === undefined ? "succeeded" : "failed",
      })),
    },
  });

/** Fake Vertex API: queued claim batches, then none; completeMany answers per test. */
const harness = (
  options: Readonly<{
    claims?: unknown[];
    complete?: (input: unknown) => Response;
    /** Engine process outcomes in call order; default: every case succeeds. */
    commands?: ((input: string) => CommandOutcome)[];
    env?: Record<string, string | undefined>;
    controller?: AbortController;
    /** Answers by claim number (1-based) that replace the normal claim answer. */
    claimAnswers?: Readonly<Record<number, () => Response>>;
    alert?: () => Response;
    /** Pause file ages (ms, null: absent) in call order; then absent. */
    pauseAges?: (number | null)[];
    /** Restart lock answers in call order; then free. */
    locks?: LockState[];
    /** Whether VERTEX_NAUTILUS_PYTHON is executable; default always true. */
    canExecute?: (path: string) => boolean;
  }> = {}
) => {
  const canExecute = vi.fn(options.canExecute ?? (() => true));
  const locks = [...(options.locks ?? [])];
  const restartLock = vi.fn(
    async (_path: string, _signal: AbortSignal): Promise<LockState> =>
      locks.shift() ?? "free"
  );
  const pauseAges = [...(options.pauseAges ?? [])];
  const fileAge = vi.fn((_path: string) => pauseAges.shift() ?? null);
  const claims = [...(options.claims ?? [])];
  const alerts: unknown[] = [];
  let claimCount = 0;
  const commands = [...(options.commands ?? [])];
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const controller = options.controller ?? new AbortController();
  const post = vi.fn(async (url: string, init: RequestInit) => {
    if (url === ALERT_URL) {
      alerts.push(JSON.parse(String(init.body)));
      return options.alert?.() ?? Response.json({ ok: true });
    }
    const path = new URL(url).pathname.replace("/api/orpc/", "");
    const input = (JSON.parse(String(init.body)) as { json: unknown }).json;
    calls.push({ init, input, path });
    if (path === "backtestRuns/engine/claim") {
      claimCount += 1;
      const answer = options.claimAnswers?.[claimCount];
      if (answer !== undefined) return answer();
      return Response.json({
        json: { batch: claims.shift() ?? null, run: null },
      });
    }
    return options.complete?.(input) ?? stored(input);
  });
  const runCommandFake = vi.fn(
    async (
      _command: string,
      _args: readonly string[],
      options_: { input: string }
    ) =>
      (
        commands.shift() ??
        ((input: string) => outcome({ stdout: batchOutput(input) }))
      )(options_.input)
  );
  const sleepFake = vi.fn(
    async (_ms: number, _signal: AbortSignal): Promise<void> => undefined
  );
  const io: NautilusWorkerIo = {
    canExecute,
    env: options.env ?? env,
    fileAgeMs: fileAge,
    hostname: "rig-1",
    post,
    researchDir: "/repo/services/research",
    restartLock,
    runCommand: runCommandFake,
    signal: controller.signal,
    sleep: sleepFake,
    stderr: { write: (text: string) => err.push(text) },
    stdout: { write: (text: string) => out.push(text) },
  };
  const completes = () =>
    calls.filter((call) => call.path === "backtestRuns/engine/completeMany");
  return {
    alerts,
    calls,
    claimCount: () => claimCount,
    completes,
    controller,
    err,
    fileAge,
    io,
    out,
    paths: () => calls.map((call) => call.path),
    post,
    restartLock,
    runCommand: runCommandFake,
    sleep: sleepFake,
  };
};

describe("nautilus worker configuration", () => {
  it("refuses missing settings, bad numbers and unknown arguments, and never prints the key", async () => {
    for (const [overrides, message] of [
      [{ VERTEX_AGENT_API_KEY: " " }, "VERTEX_AGENT_API_KEY is required"],
      [{ VERTEX_ORIGIN: undefined }, "VERTEX_ORIGIN is required"],
      [{ VERTEX_NAUTILUS_PYTHON: "" }, "VERTEX_NAUTILUS_PYTHON is required"],
      [{ VERTEX_WORKER_IDLE_MS: "0" }, "VERTEX_WORKER_IDLE_MS must be"],
      [{ VERTEX_WORKER_IDLE_MS: "1.5" }, "VERTEX_WORKER_IDLE_MS must be"],
      [{ VERTEX_WORKER_PROCESSES: "0" }, "VERTEX_WORKER_PROCESSES must be"],
      [
        { VERTEX_WORKER_PROCESSES: String(MAX_PROCESSES + 1) },
        `VERTEX_WORKER_PROCESSES must be at most ${MAX_PROCESSES}`,
      ],
      [
        { VERTEX_WORKER_REQUEST_BUDGET: "0" },
        "VERTEX_WORKER_REQUEST_BUDGET must be",
      ],
      [
        { VERTEX_WORKER_REQUEST_BUDGET: String(MAX_REQUEST_BUDGET + 1) },
        "VERTEX_WORKER_REQUEST_BUDGET must be at most 580",
      ],
      [
        { VERTEX_WORKER_QUIET_PAUSE_MS: String(MIN_QUIET_PAUSE_MS - 1) },
        "VERTEX_WORKER_QUIET_PAUSE_MS must be at least 61000",
      ],
      [
        { VERTEX_WORKER_QUIET_PAUSE_MS: "65s" },
        "VERTEX_WORKER_QUIET_PAUSE_MS must be",
      ],
      [
        { HOME: " ", VERTEX_WORKER_PAUSE_FILE: "" },
        "VERTEX_WORKER_PAUSE_FILE is required when HOME is not set",
      ],
      [
        { VERTEX_WORKER_PAUSE_FILE: "" },
        "VERTEX_WORKER_PAUSE_FILE is required when HOME is not set",
      ],
      [
        { VERTEX_WORKER_RESTART_LOCK: " " },
        "VERTEX_WORKER_RESTART_LOCK is required when HOME is not set",
      ],
    ] as const) {
      const run = harness({ env: { ...env, ...overrides } });
      expect(await runNautilusWorker(["--once"], run.io)).toBe(1);
      expect(run.err.join("")).toContain(message);
      expect(run.post).not.toHaveBeenCalled();
    }
    const unknown = harness();
    expect(await runNautilusWorker(["--loop"], unknown.io)).toBe(1);
    expect(unknown.err.join("")).toContain("Unknown argument --loop");
    expect(unknown.err.join("")).not.toContain("secret-key");
  });

  it("refuses --once when VERTEX_NAUTILUS_PYTHON is missing or not executable without claiming runs", async () => {
    const run = harness({ canExecute: () => false });
    expect(await runNautilusWorker(["--once"], run.io)).toBe(1);
    expect(run.err.join("")).toContain(
      "VERTEX_NAUTILUS_PYTHON (/venv/bin/python) is missing or not executable"
    );
    expect(run.err.join("")).toContain("setup-nautilus-venv.sh");
    expect(run.post).not.toHaveBeenCalled();
    expect(run.runCommand).not.toHaveBeenCalled();
  });

  it("skips claiming and alerts in daemon mode when VERTEX_NAUTILUS_PYTHON is missing, then auto-recovers", async () => {
    const controller = new AbortController();
    const checks = [false, false, false, true];
    let sleepCalls = 0;
    const run = harness({
      canExecute: () => checks.shift() ?? true,
      controller,
      env: alertEnv,
    });
    run.sleep.mockImplementation(async () => {
      sleepCalls += 1;
      if (sleepCalls >= 4) controller.abort();
    });

    expect(await runNautilusWorker([], run.io)).toBe(0);
    // Only the 4th cycle (after recovery) calls claim; the 3 missing-python cycles claim nothing.
    expect(run.claimCount()).toBe(1);
    expect(run.runCommand).not.toHaveBeenCalled();
    expect(run.alerts).toEqual([
      {
        channel: "vertex-ops",
        text: "Vertex Nautilus backtest worker: 3 cycles failed in a row (last: missing python). Research only; see journalctl --user -u vertex-nautilus-worker.",
      },
      {
        channel: "vertex-ops",
        text: "Vertex Nautilus backtest worker recovered after 3 failed cycles.",
      },
    ]);
  });
});

describe("nautilus worker cycle", () => {
  it("claims a batch with the write key and does nothing when no run is queued", async () => {
    const run = harness();
    expect(await runNautilusWorker(["--once"], run.io)).toBe(0);
    expect(run.post).toHaveBeenCalledWith(
      "https://vertex.example.test/api/orpc/backtestRuns/engine/claim",
      expect.objectContaining({
        body: JSON.stringify({ json: { engine, max: 50 } }),
        headers: {
          "content-type": "application/json",
          origin: "https://vertex.example.test",
          "x-api-key": "secret-key",
        },
        method: "POST",
      })
    );
    expect(run.runCommand).not.toHaveBeenCalled();
    expect(run.sleep).not.toHaveBeenCalled();
    expect(run.out).toEqual([]);
    // An answer without the batch field is no work too.
    const old = harness({
      claimAnswers: { 1: () => Response.json({ json: { run: null } }) },
    });
    expect(await runNautilusWorker(["--once"], old.io)).toBe(0);
    expect(old.runCommand).not.toHaveBeenCalled();
  });

  it("splits a batch over engine processes and stores every result in one request", async () => {
    const run = harness({
      claims: [claimedBatch(5)],
      env: { ...env, VERTEX_WORKER_PROCESSES: "2" },
    });
    expect(await runNautilusWorker(["--once"], run.io)).toBe(0);
    expect(run.runCommand).toHaveBeenCalledTimes(2);
    const [first, second] = run.runCommand.mock.calls;
    expect(first?.[0]).toBe("/venv/bin/python");
    expect(first?.[1]).toEqual(["-m", "nautilus_backtest", "batch", "-", "-"]);
    expect(first?.[2]).toMatchObject({
      cwd: "/repo/services/research",
      signal: run.io.signal,
      timeoutMs: NAUTILUS_RUN_TIMEOUT_MS,
    });
    const caseIds = (call: typeof first) =>
      (
        JSON.parse(String(call?.[2].input)) as { cases: { id: string }[] }
      ).cases.map((entry) => entry.id);
    expect([...caseIds(first), ...caseIds(second)]).toEqual([
      "run-1",
      "run-2",
      "run-3",
      "run-4",
      "run-5",
    ]);
    expect(run.paths()).toEqual([
      "backtestRuns/engine/claim",
      "backtestRuns/engine/completeMany",
    ]);
    const [complete] = run.completes();
    const { items } = (complete?.input ?? { items: [] }) as {
      items: unknown[];
    };
    expect(items).toHaveLength(5);
    expect(items[0]).toEqual({
      engineRun: {
        cpuMs: 80,
        gpu: NAUTILUS_GPU_NOTE,
        host: "rig-1",
        processCases: caseIds(first).length,
        processes: 2,
        processWallMs: 150,
        wallMs: 12,
      },
      id: "run-1",
      result: caseResult,
      seriesSha256: SHA,
    });
    expect(run.out).toEqual([
      "run run-1: succeeded\n",
      "run run-2: succeeded\n",
      "run run-3: succeeded\n",
      "run run-4: succeeded\n",
      "run run-5: succeeded\n",
      "batch: 5 runs in 2 engine processes\n",
    ]);
    expect(DEFAULT_PROCESSES).toBe(8);
  });

  it("splits completeMany under the request size limit; an item over it alone fails as too large", async () => {
    // run-1: about 1.1 MB on its own; run-2 and run-3: about 0.6 MB each, so one request each.
    const equityOf = (id: string) =>
      Array.from(
        { length: id === "run-1" ? 100_000 : 55_000 },
        () => 1.234_567_89
      );
    const big = (input: string) => {
      const request = JSON.parse(input) as { cases: { id: string }[] };
      return outcome({
        stdout: JSON.stringify({
          engine,
          results: request.cases.map((entry) => ({
            id: entry.id,
            result: { ...caseResult, equity: equityOf(entry.id) },
            wallMs: 12,
          })),
          usage: { cpuMs: 80, wallMs: 150 },
        }),
      });
    };
    const run = harness({
      claims: [claimedBatch(3)],
      commands: [big],
      // The web app refuses a body over 1 MiB with 413.
      complete: (input) =>
        JSON.stringify({ json: input }).length > 1024 * 1024
          ? new Response("too large", { status: 413 })
          : stored(input),
      env: { ...env, VERTEX_WORKER_PROCESSES: "1" },
    });
    expect(await runNautilusWorker(["--once"], run.io)).toBe(0);
    const bodies = run.completes().map((call) => String(call.init.body));
    // The oversized run alone (413), its fail, then one request per other run.
    expect(bodies).toHaveLength(4);
    expect(
      run.completes().map((call) => (call.input as { items: Items }).items)
    ).toEqual([
      [expect.objectContaining({ id: "run-1" })],
      [{ error: TOO_LARGE_ERROR, id: "run-1" }],
      [expect.objectContaining({ id: "run-2" })],
      [expect.objectContaining({ id: "run-3" })],
    ]);
    for (const body of bodies.slice(1))
      expect(body.length).toBeLessThanOrEqual(DELIVERY_MAX_BYTES);
    expect(run.out.slice(0, 3)).toEqual([
      "run run-1: failed\n",
      "run run-2: succeeded\n",
      "run run-3: succeeded\n",
    ]);
  });

  it("packs items into chunks under the byte limit, in order", () => {
    const item = (id: string, size: number) => ({ id, pad: "x".repeat(size) });
    const items = [item("a", 40), item("b", 40), item("c", 200), item("d", 10)];
    expect(
      deliveryChunks(items, 150).map((chunk) => chunk.map((entry) => entry.id))
    ).toEqual([["a"], ["b"], ["c"], ["d"]]);
    expect(
      deliveryChunks(items, 200).map((chunk) => chunk.map((entry) => entry.id))
    ).toEqual([["a", "b"], ["c"], ["d"]]);
    expect(deliveryChunks([])).toEqual([]);
    expect(deliveryChunks(items).map((chunk) => chunk.length)).toEqual([4]);
  });

  it("builds a process request with each run's slice, costs and only present sector points", () => {
    const batch = claimedBatch(1);
    const points = {
      "XLK:weekly": [{ date: "1970-01-02", quadrant: "leading" }],
    };
    const costs = { capital: 10_000, profile: { id: "p" } };
    const request = JSON.parse(
      batchRequest(batch.bars, [
        batchRun("a", 1, 3),
        {
          ...batchRun("b"),
          costs: costs as never,
          sectorQuadrants: points as never,
        },
      ])
    );
    expect(request.bars).toEqual(batch.bars);
    expect(request.cases[0]).toEqual({
      id: "a",
      slice: [1, 3],
      spec: { ...spec, costs: null },
    });
    expect(request.cases[1].spec).toMatchObject({
      costs,
      sectorQuadrants: points,
    });
  });

  it("adds the batch's daily series rows to the request only when there are rows", () => {
    const batch = claimedBatch(1);
    const rows = {
      VIX: {
        adjClose: [null],
        close: [15],
        dates: ["1970-01-02"],
        high: [null],
        low: [null],
        open: [null],
      },
    };
    const request = JSON.parse(batchRequest(batch.bars, [batchRun("a")], rows));
    expect(request.series).toEqual(rows);
    expect(request.cases).toHaveLength(1);
    for (const none of [null, undefined])
      expect(
        JSON.parse(batchRequest(batch.bars, [batchRun("a")], none))
      ).not.toHaveProperty("series");
  });

  it("splits runs into nearly equal contiguous parts", () => {
    expect(splitRuns([1, 2, 3, 4, 5], 2)).toEqual([
      [1, 2],
      [3, 4, 5],
    ]);
    expect(splitRuns([1, 2], 8)).toEqual([[1], [2]]);
    expect(
      splitRuns([1, 2, 3, 4, 5, 6, 7], 3).map((part) => part.length)
    ).toEqual([2, 2, 3]);
  });

  it("stores input errors as run errors and process failures for every run of the process", async () => {
    const withInputError = (input: string) => {
      const body = JSON.parse(batchOutput(input)) as { results: unknown[] };
      body.results[0] = {
        error: "At least 2 bars needed",
        id: "run-1",
        wallMs: 1,
      };
      return outcome({ stdout: JSON.stringify(body) });
    };
    const run = harness({
      claims: [claimedBatch(2), claimedBatch(2)],
      commands: [
        withInputError,
        () =>
          outcome({
            code: 3,
            stderr: "No module named nautilus_trader",
            stdout: "",
          }),
      ],
      env: { ...env, VERTEX_WORKER_PROCESSES: "1" },
    });
    expect(await runNautilusWorker(["--once"], run.io)).toBe(0);
    expect(await runNautilusWorker(["--once"], run.io)).toBe(0);
    const [first, second] = run
      .completes()
      .map((call) => (call.input as { items: Items }).items);
    expect(first?.[0]).toEqual({
      error: "At least 2 bars needed",
      id: "run-1",
    });
    expect(first?.[1]).toHaveProperty("result");
    expect(second).toEqual([
      {
        error: "Nautilus is not installed on the research worker",
        id: "run-1",
      },
      {
        error: "Nautilus is not installed on the research worker",
        id: "run-2",
      },
    ]);
    expect(run.err).toEqual([
      "engine stderr: No module named nautilus_trader\n",
    ]);
    expect(run.out).toContain("run run-1: failed: At least 2 bars needed\n");
  });

  it("fails every run as rejected when the API refuses the request, and logs a refused fail", async () => {
    let answers = 0;
    const rejected = harness({
      claims: [claimedBatch(2)],
      complete: (input) => {
        answers += 1;
        return answers === 1
          ? Response.json({ json: { code: "BAD_REQUEST" } }, { status: 400 })
          : stored(input);
      },
    });
    expect(await runNautilusWorker(["--once"], rejected.io)).toBe(0);
    expect(rejected.completes()[1]?.input).toEqual({
      engine,
      items: [
        { error: REJECTED_ERROR, id: "run-1" },
        { error: REJECTED_ERROR, id: "run-2" },
      ],
    });
    expect(rejected.err.join("")).toContain(
      "backtestRuns/engine/completeMany returned HTTP 400"
    );
    expect(rejected.sleep).not.toHaveBeenCalled();
    const refused = harness({
      claims: [claimedBatch(1)],
      complete: () => new Response("conflict", { status: 409 }),
    });
    expect(await runNautilusWorker(["--once"], refused.io)).toBe(0);
    expect(refused.completes()).toHaveLength(2);
    expect(refused.out).toContain("run run-1: not stored\n");
  });

  it("reports per-run refusals and unknown outcomes", async () => {
    const run = harness({
      claims: [claimedBatch(3)],
      complete: () =>
        Response.json({
          json: {
            outcomes: [
              { error: "CONFLICT", id: "run-1", status: null },
              { id: "run-2", status: null },
            ],
          },
        }),
    });
    expect(await runNautilusWorker(["--once"], run.io)).toBe(0);
    expect(run.out).toEqual([
      "run run-1: refused (CONFLICT)\n",
      "run run-2: refused (unknown)\n",
      "run run-3: not stored\n",
      "batch: 3 runs in 3 engine processes\n",
    ]);
  });

  it("tries completeMany again after network errors, 429 and 5xx answers", async () => {
    const answers = [
      () => new Response("unavailable", { status: 503 }),
      () => new Response("slow down", { status: 429 }),
      () => {
        throw new Error("socket hang up");
      },
    ];
    const flaky = harness({
      claims: [claimedBatch(1)],
      complete: (input) => (answers.shift() ?? (() => stored(input)))(),
    });
    expect(await runNautilusWorker(["--once"], flaky.io)).toBe(0);
    expect(flaky.completes()).toHaveLength(4);
    expect(flaky.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      COMPLETE_RETRY_MS,
      // The 429 waits for the agent key limiter instead of the short retry wait.
      QUIET_PAUSE_MS,
      4 * COMPLETE_RETRY_MS,
    ]);
    expect(flaky.out[0]).toBe("run run-1: succeeded\n");

    const down = harness({
      claims: [claimedBatch(1)],
      complete: () => new Response("bad gateway", { status: 502 }),
    });
    expect(await runNautilusWorker(["--once"], down.io)).toBe(0);
    expect(down.completes()).toHaveLength(COMPLETE_ATTEMPTS + 1);
    expect(down.completes().at(-1)?.input).toEqual({
      engine,
      items: [{ error: UNDELIVERED_ERROR, id: "run-1" }],
    });
    expect(down.err.join("")).toContain("returned HTTP 502: bad gateway");
  });

  it("waits for the limiter at most once per delivery and never past the stale limit", async () => {
    const limited = () => new Response("slow down", { status: 429 });
    const twice = harness({ claims: [claimedBatch(1)], complete: limited });
    expect(await runNautilusWorker(["--once"], twice.io)).toBe(0);
    // Two tries, then one more request that fails the run as undelivered (refused here too).
    expect(twice.completes()).toHaveLength(3);
    expect(twice.sleep.mock.calls.map(([ms]) => ms)).toEqual([QUIET_PAUSE_MS]);
    expect(twice.completes().at(-1)?.input).toEqual({
      engine,
      items: [{ error: UNDELIVERED_ERROR, id: "run-1" }],
    });
    // A batch claimed long ago waits only for the time left (and not at all once it is past).
    const now = vi.spyOn(Date, "now");
    const claimedAt = 1_000_000;
    const late = (elapsed: number) => {
      now.mockReturnValueOnce(claimedAt).mockReturnValue(claimedAt + elapsed);
      let answers = 0;
      return harness({
        claims: [claimedBatch(1)],
        complete: (input) => {
          answers += 1;
          return answers === 1 ? limited() : stored(input);
        },
      });
    };
    const cut = late(API_STALE_MS - DELIVERY_MARGIN_MS - 20_000);
    expect(await runNautilusWorker(["--once"], cut.io)).toBe(0);
    expect(cut.sleep.mock.calls.map(([ms]) => ms)).toEqual([20_000]);
    expect(cut.out[0]).toBe("run run-1: succeeded\n");
    // Less than DELIVERY_MIN_WAIT_MS left: no second try, the runs fail as undelivered.
    for (const elapsed of [
      API_STALE_MS - DELIVERY_MARGIN_MS - DELIVERY_MIN_WAIT_MS + 1,
      API_STALE_MS,
    ]) {
      const over = late(elapsed);
      expect(await runNautilusWorker(["--once"], over.io)).toBe(0);
      expect(over.sleep).not.toHaveBeenCalled();
      expect(over.completes()).toHaveLength(2);
      expect(over.completes().at(-1)?.input).toEqual({
        engine,
        items: [{ error: UNDELIVERED_ERROR, id: "run-1" }],
      });
    }
    now.mockRestore();
  });

  it("reports claim failures with exit 1 in --once mode, never with the key", async () => {
    const down = harness();
    down.post.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    expect(await runNautilusWorker(["--once"], down.io)).toBe(1);
    expect(down.err.join("")).toContain("connect ECONNREFUSED");
    const noBody = harness();
    noBody.post.mockResolvedValueOnce(Response.json({}));
    expect(await runNautilusWorker(["--once"], noBody.io)).toBe(1);
    const thrown = harness();
    thrown.post.mockRejectedValueOnce("offline");
    expect(await runNautilusWorker(["--once"], thrown.io)).toBe(1);
    expect(thrown.err.join("")).toContain("offline");
    for (const run of [down, noBody, thrown])
      expect(run.err.join("")).not.toContain("secret-key");
  });
});

describe("nautilus worker loop", () => {
  it("claims again at once after a run, sleeps when idle and stops on abort", async () => {
    const run = harness({
      claims: [claimedBatch(1)],
      env: { ...env, VERTEX_WORKER_IDLE_MS: "250" },
    });
    let sleeps = 0;
    run.sleep.mockImplementation(async () => {
      sleeps += 1;
      if (sleeps === 2) run.controller.abort();
    });
    run.post.mockImplementationOnce(async () => {
      throw new Error("API restarting");
    });
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(run.paths()).toEqual([
      "backtestRuns/engine/claim",
      "backtestRuns/engine/completeMany",
      "backtestRuns/engine/claim",
    ]);
    expect(run.sleep).toHaveBeenCalledTimes(2);
    expect(run.sleep).toHaveBeenCalledWith(250, run.io.signal);
    expect(run.err.join("")).toContain("API restarting");
  });

  it("doubles the idle wait after each empty claim up to the cap and resets it after work", async () => {
    const run = harness({
      claimAnswers: {
        7: () => Response.json({ json: { batch: claimedBatch(1), run: null } }),
      },
      env: {
        ...env,
        VERTEX_WORKER_IDLE_MAX_MS: "20000",
        VERTEX_WORKER_IDLE_MS: "3000",
      },
    });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 9) run.controller.abort();
    });
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(run.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      3000, 6000, 12_000, 20_000, 20_000, 20_000, 3000, 6000,
    ]);
  });

  it("uses a 45 s cap by default, and the floor when the floor is higher", async () => {
    const run = harness();
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 7) run.controller.abort();
    });
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(run.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      3000, 6000, 12_000, 24_000, 45_000, 45_000, 45_000,
    ]);
    const slow = harness({ env: { ...env, VERTEX_WORKER_IDLE_MS: "50000" } });
    slow.sleep.mockImplementation(async () => {
      if (slow.claimCount() >= 2) slow.controller.abort();
    });
    expect(await runNautilusWorker([], slow.io)).toBe(0);
    expect(slow.sleep.mock.calls.map(([ms]) => ms)).toEqual([50_000, 50_000]);
  });

  it("refuses a cap below the floor", async () => {
    const run = harness({
      env: {
        ...env,
        VERTEX_WORKER_IDLE_MAX_MS: "1000",
        VERTEX_WORKER_IDLE_MS: "3000",
      },
    });
    expect(await runNautilusWorker([], run.io)).toBe(1);
    expect(run.err.join("")).toContain(
      "VERTEX_WORKER_IDLE_MAX_MS must not be below VERTEX_WORKER_IDLE_MS"
    );
    const bad = harness({ env: { ...env, VERTEX_WORKER_IDLE_MAX_MS: "-5" } });
    expect(await runNautilusWorker([], bad.io)).toBe(1);
    expect(bad.err.join("")).toContain(
      "VERTEX_WORKER_IDLE_MAX_MS must be a positive whole number"
    );
  });

  it("waits for the limiter after a 429 claim: Retry-After when longer, else the quiet pause", async () => {
    const limited = (retryAfter?: string) => () =>
      new Response("Agent API key rate limit exceeded", {
        status: 429,
        ...(retryAfter === undefined
          ? {}
          : { headers: { "retry-after": retryAfter } }),
      });
    const run = harness({
      claimAnswers: { 1: limited(), 2: limited("600"), 3: limited("5") },
    });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 4) run.controller.abort();
    });
    expect(await runNautilusWorker([], run.io)).toBe(0);
    // After a 429 pause the idle wait starts again at the floor.
    expect(run.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      QUIET_PAUSE_MS,
      600_000,
      QUIET_PAUSE_MS,
      DEFAULT_IDLE_MS,
    ]);
    expect(run.err.join("")).toContain(
      "agent key rate limited; quiet for 125 s"
    );
  });

  it("takes a quiet pause after the request budget and starts a new budget", async () => {
    const run = harness({ env: { ...env, VERTEX_WORKER_IDLE_MAX_MS: "3000" } });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= REQUEST_BUDGET + 3) run.controller.abort();
    });
    expect(await runNautilusWorker([], run.io)).toBe(0);
    const waits = run.sleep.mock.calls.map(([ms]) => ms);
    expect(waits.indexOf(QUIET_PAUSE_MS)).toBe(REQUEST_BUDGET);
    expect(waits.filter((ms) => ms === QUIET_PAUSE_MS)).toHaveLength(1);
    expect(run.out.join("")).toContain(
      `${REQUEST_BUDGET} requests sent; quiet for 125 s`
    );
  });

  it("uses a configured request budget and quiet pause (own key: 550 and 65 s)", async () => {
    const run = harness({
      env: {
        ...env,
        VERTEX_WORKER_IDLE_MAX_MS: "3000",
        VERTEX_WORKER_QUIET_PAUSE_MS: "65000",
        VERTEX_WORKER_REQUEST_BUDGET: "550",
      },
    });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 553) run.controller.abort();
    });
    expect(await runNautilusWorker([], run.io)).toBe(0);
    const waits = run.sleep.mock.calls.map(([ms]) => ms);
    expect(waits.indexOf(65_000)).toBe(550);
    expect(waits.filter((ms) => ms === 65_000)).toHaveLength(1);
    expect(run.out.join("")).toContain("550 requests sent; quiet for 65 s");
    // A 429 waits the configured pause too.
    const limited = harness({
      claimAnswers: { 1: () => new Response("slow down", { status: 429 }) },
      env: { ...env, VERTEX_WORKER_QUIET_PAUSE_MS: "61000" },
    });
    limited.sleep.mockImplementation(async () => {
      limited.controller.abort();
    });
    await runNautilusWorker([], limited.io);
    expect(limited.sleep.mock.calls[0]?.[0]).toBe(61_000);
  });

  it("claims nothing while a fresh pause file exists and logs entering and leaving once", async () => {
    const run = harness({ pauseAges: [1000, 2000, 3000, null] });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 1) run.controller.abort();
    });
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(run.fileAge).toHaveBeenCalledWith(PAUSE_FILE);
    // Three paused looks one second apart, then the claim and its idle wait.
    expect(run.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      PAUSE_POLL_MS,
      PAUSE_POLL_MS,
      PAUSE_POLL_MS,
      DEFAULT_IDLE_MS,
    ]);
    expect(run.claimCount()).toBe(1);
    expect(run.out.filter((line) => line.includes("pause"))).toEqual([
      `nautilus worker: paused while ${PAUSE_FILE} exists (a web restart waits for idle)\n`,
      "nautilus worker: pause ended; claiming again\n",
    ]);
  });

  it("ignores a stale pause file with one log line, and a long pause starts a new budget", async () => {
    const stale = PAUSE_FILE_MAX_AGE_MS;
    const run = harness({ pauseAges: [stale, stale, null, stale] });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 4) run.controller.abort();
    });
    await runNautilusWorker([], run.io);
    expect(run.claimCount()).toBe(4);
    // Logged once while stale, again after the file was gone and came back stale.
    expect(
      run.err.filter((line) => line.includes("ignoring pause file"))
    ).toEqual([
      `nautilus worker: ignoring pause file ${PAUSE_FILE}, older than 90 min\n`,
      `nautilus worker: ignoring pause file ${PAUSE_FILE}, older than 90 min\n`,
    ]);
    expect(run.out.some((line) => line.includes("paused while"))).toBe(false);
    // A pause as long as the quiet pause resets the budget: no quiet pause after it.
    const looks = MIN_QUIET_PAUSE_MS / PAUSE_POLL_MS;
    const long = harness({
      env: {
        ...env,
        VERTEX_WORKER_IDLE_MAX_MS: "3000",
        VERTEX_WORKER_QUIET_PAUSE_MS: String(MIN_QUIET_PAUSE_MS),
        VERTEX_WORKER_REQUEST_BUDGET: "3",
      },
      pauseAges: [null, null, ...Array.from({ length: looks }, () => 5), null],
    });
    long.sleep.mockImplementation(async () => {
      if (long.claimCount() >= 4) long.controller.abort();
    });
    await runNautilusWorker([], long.io);
    expect(
      long.sleep.mock.calls.filter(([ms]) => ms === MIN_QUIET_PAUSE_MS)
    ).toHaveLength(0);
  });

  it("stops while paused on abort, and --once claims nothing while paused", async () => {
    const run = harness({ pauseAges: [1000, 1000] });
    run.sleep.mockImplementation(async () => run.controller.abort());
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(run.claimCount()).toBe(0);
    const once = harness({ pauseAges: [1000] });
    expect(await runNautilusWorker(["--once"], once.io)).toBe(0);
    expect(once.post).not.toHaveBeenCalled();
    expect(once.out.join("")).toContain("paused while");
  });

  it("defaults the pause file to the XDG state directory, else ~/.local/state", async () => {
    const {
      VERTEX_WORKER_PAUSE_FILE: _pause,
      VERTEX_WORKER_RESTART_LOCK: _lock,
      ...base
    } = env;
    const xdg = harness({ env: { ...base, XDG_STATE_HOME: "/xdg" } });
    await runNautilusWorker(["--once"], xdg.io);
    expect(xdg.fileAge).toHaveBeenCalledWith(
      "/xdg/vertex-nautilus-worker.pause"
    );
    const home = harness({ env: { ...base, HOME: "/home/u" } });
    await runNautilusWorker(["--once"], home.io);
    expect(home.fileAge).toHaveBeenCalledWith(
      "/home/u/.local/state/vertex-nautilus-worker.pause"
    );
    expect(xdg.restartLock.mock.calls[0]?.[0]).toBe(
      "/xdg/vertex-web-restart.lock"
    );
    expect(home.restartLock.mock.calls[0]?.[0]).toBe(
      "/home/u/.local/state/vertex-web-restart.lock"
    );
  });

  it("pauses while another process holds the restart lock (an older restart script)", async () => {
    const run = harness({ locks: ["held", "held", "free"] });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 1) run.controller.abort();
    });
    await runNautilusWorker([], run.io);
    expect(run.restartLock).toHaveBeenCalledWith(RESTART_LOCK, run.io.signal);
    expect(run.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      PAUSE_POLL_MS,
      PAUSE_POLL_MS,
      DEFAULT_IDLE_MS,
    ]);
    expect(run.out.filter((line) => line.includes("pause"))).toEqual([
      `nautilus worker: paused while another process holds ${RESTART_LOCK} (a web restart waits for idle)\n`,
      "nautilus worker: pause ended; claiming again\n",
    ]);
    // A fresh pause file is enough: the lock is not checked then.
    const file = harness({ pauseAges: [5] });
    await runNautilusWorker(["--once"], file.io);
    expect(file.restartLock).not.toHaveBeenCalled();
  });

  it("does not pause when the lock cannot be checked, and logs that once per episode", async () => {
    const problem = {
      problem: "flock -n /x failed (exit null): spawn flock ENOENT",
    };
    const run = harness({ locks: [problem, problem, "free", problem] });
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= 4) run.controller.abort();
    });
    await runNautilusWorker([], run.io);
    expect(run.claimCount()).toBe(4);
    expect(
      run.err.filter((line) => line.includes("cannot check the restart lock"))
    ).toEqual([
      `nautilus worker: cannot check the restart lock (${problem.problem}); not pausing for it\n`,
      `nautilus worker: cannot check the restart lock (${problem.problem}); not pausing for it\n`,
    ]);
    expect(run.out.some((line) => line.includes("paused while"))).toBe(false);
  });

  it("checks the restart lock through /proc/locks first and flock -n only on a match", async () => {
    const signal = new AbortController().signal;
    const flockAnswer = (code: number | null, stderr = "") =>
      vi.fn(async () => outcome({ code, stderr }));
    const locks = "1: FLOCK  ADVISORY  WRITE 42 00:1d:777 0 EOF\n";
    const deps = (run: ReturnType<typeof flockAnswer>, text = locks) => ({
      inode: () => 777n,
      readLocks: () => text,
      run,
    });
    // No lock file: free, nothing run.
    const none = flockAnswer(0);
    await expect(
      restartLockState("/l", signal, { ...deps(none), inode: () => null })
    ).resolves.toBe("free");
    expect(none).not.toHaveBeenCalled();
    // No lock on the inode (7770 and 77 are other inodes): free without taking the lock.
    const other = flockAnswer(0);
    await expect(
      restartLockState(
        "/l",
        signal,
        deps(
          other,
          "1: FLOCK  ADVISORY  WRITE 42 00:1d:7770 0 EOF\n2: POSIX  ADVISORY  READ 9 00:37:77 0 EOF\n"
        )
      )
    ).resolves.toBe("free");
    expect(other).not.toHaveBeenCalled();
    // A lock on the inode: flock -n decides.
    const held = flockAnswer(1);
    await expect(restartLockState("/l", signal, deps(held))).resolves.toBe(
      "held"
    );
    expect(held).toHaveBeenCalledWith("flock", ["-n", "/l", "true"], {
      cwd: "/",
      input: "",
      signal,
      timeoutMs: 5000,
    });
    await expect(
      restartLockState("/l", signal, deps(flockAnswer(0)))
    ).resolves.toBe("free");
    await expect(
      restartLockState(
        "/l",
        signal,
        deps(flockAnswer(null, " spawn flock ENOENT "))
      )
    ).resolves.toEqual({
      problem: "flock -n /l failed (exit null): spawn flock ENOENT",
    });
    // /proc/locks unreadable: flock -n decides.
    const unreadable = flockAnswer(1);
    await expect(
      restartLockState("/l", signal, {
        ...deps(unreadable),
        readLocks: () => {
          throw new Error("EACCES");
        },
      })
    ).resolves.toBe("held");
    expect(unreadable).toHaveBeenCalledTimes(1);
  });

  it.skipIf(spawnSync("flock", ["--version"]).status !== 0)(
    "sees a real flock holder and never keeps the lock",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "vertex-lock-"));
      const lock = join(dir, "vertex-web-restart.lock");
      const signal = new AbortController().signal;
      await expect(restartLockState(lock, signal)).resolves.toBe("free");
      writeFileSync(lock, "");
      await expect(restartLockState(lock, signal)).resolves.toBe("free");
      // --no-fork: flock runs sleep itself, so killing it releases the lock.
      const holder = spawn("flock", ["--no-fork", lock, "sleep", "30"], {
        stdio: "ignore",
      });
      try {
        let state = await restartLockState(lock, signal);
        for (let tries = 0; state !== "held" && tries < 50; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          state = await restartLockState(lock, signal);
        }
        expect(state).toBe("held");
      } finally {
        holder.kill("SIGKILL");
        await new Promise((resolve) => holder.once("close", resolve));
      }
      await expect(restartLockState(lock, signal)).resolves.toBe("free");
      // The check left the lock free: a restart script's flock -n gets it at once.
      expect(spawnSync("flock", ["-n", lock, "true"]).status).toBe(0);
      rmSync(dir, { force: true, recursive: true });
    }
  );

  it("reads a file's age, and null for a missing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "vertex-pause-"));
    const path = join(dir, "pause");
    expect(fileAgeMs(path)).toBeNull();
    writeFileSync(path, "pid 1\n");
    const age = fileAgeMs(path);
    expect(age).not.toBeNull();
    expect(age ?? -1).toBeGreaterThanOrEqual(-1000);
    expect(age ?? Number.POSITIVE_INFINITY).toBeLessThan(60_000);
    rmSync(dir, { force: true, recursive: true });
  });

  it("keeps the shared key below half of its limit", () => {
    expect(REQUEST_BUDGET).toBeLessThanOrEqual(AGENT_KEY_LIMIT / 4);
    // With one other request inside the pause, one of the two gaps is longer than a window.
    expect(QUIET_PAUSE_MS / 2).toBeGreaterThan(AGENT_KEY_WINDOW_MS);
    // The cap exceeds the restart script's 30 s quiet window plus one 5 s poll.
    expect(DEFAULT_IDLE_MAX_MS).toBeGreaterThan(35_000);
    // A full limiter wait after a 9-minute run would pass the API stale limit; deliver cuts it.
    expect(NAUTILUS_RUN_TIMEOUT_MS + QUIET_PAUSE_MS).toBeGreaterThan(
      API_STALE_MS - DELIVERY_MARGIN_MS
    );
  });

  it("reads Retry-After as seconds or an HTTP date", () => {
    const now = Date.parse("2026-11-05T12:00:00Z");
    expect(retryAfterMs(null, now)).toBeNull();
    expect(retryAfterMs(" ", now)).toBeNull();
    expect(retryAfterMs("30", now)).toBe(30_000);
    expect(retryAfterMs("Thu, 05 Nov 2026 12:01:00 GMT", now)).toBe(60_000);
    expect(retryAfterMs("Thu, 05 Nov 2026 11:00:00 GMT", now)).toBe(0);
    expect(retryAfterMs("soon", now)).toBeNull();
  });

  it("uses the default idle time and does not start after a stop", async () => {
    const run = harness();
    run.sleep.mockImplementation(async () => run.controller.abort());
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(run.sleep).toHaveBeenCalledWith(DEFAULT_IDLE_MS, run.io.signal);
    const stopped = harness();
    stopped.controller.abort();
    expect(await runNautilusWorker([], stopped.io)).toBe(0);
    expect(stopped.post).not.toHaveBeenCalled();
  });
});

describe("readBatchOutput", () => {
  const runs = [batchRun("run-1"), batchRun("run-2")];
  const context = { host: "rig-1", processes: 3, seriesSha256: SHA };
  const request = batchRequest(claimedBatch().bars, runs);
  const everyRun = (error: string) => [
    { error, id: "run-1" },
    { error, id: "run-2" },
  ];

  it("maps each process outcome to one item per run", () => {
    expect(
      readBatchOutput(outcome({ stdout: batchOutput(request) }), runs, context)
        .items[1]
    ).toMatchObject({
      engineRun: { processCases: 2, processes: 3 },
      id: "run-2",
    });
    expect(readBatchOutput(outcome({ stopped: true }), runs, context)).toEqual({
      failure: null,
      items: everyRun("The Nautilus worker stopped before the run finished"),
    });
    expect(
      readBatchOutput(outcome({ code: null, timedOut: true }), runs, context)
    ).toEqual({
      failure: "engine timeout",
      items: everyRun("The Nautilus backtest took longer than 9 minutes"),
    });
    expect(
      readBatchOutput(outcome({ code: 1, stderr: "trace" }), runs, context)
    ).toEqual({
      detail: "trace",
      failure: "engine exit 1",
      items: everyRun("Nautilus engine failed (exit 1)"),
    });
    expect(
      readBatchOutput(outcome({ stdout: "not json" }), runs, context).failure
    ).toBe("engine exit 0");
    expect(
      readBatchOutput(
        outcome({
          stdout: batchOutput(request, { engine: "nautilus-trader-2" }),
        }),
        runs,
        context
      )
    ).toEqual({
      failure: "engine version mismatch",
      items: everyRun(
        `The worker engine nautilus-trader-2 does not match the run engine ${engine}`
      ),
    });
  });

  it("posts an options runner result as it is, with each run's own series hash", () => {
    const options = {
      bookSkipped: 0,
      capital: 100_000,
      dates: ["1970-01-02", "1970-01-05"],
      equity: [100_000, 100_010],
      kind: "options",
      metrics: { sharpe: 1 },
      nautilusGap: 0,
      openPositions: [0, 1],
      signals: { SPY: 1 },
      skipped: [],
      trades: [],
    };
    const own = "e".repeat(64);
    const stdout = JSON.stringify({
      engine,
      results: [
        { id: "run-1", result: options, wallMs: 3 },
        {
          id: "run-2",
          result: { equity: [1, 1], stats: {}, trades: [] },
          wallMs: 1,
        },
      ],
      usage: { cpuMs: 5, wallMs: 6 },
    });
    const output = readBatchOutput(
      outcome({ stdout }),
      [{ ...batchRun("run-1"), seriesSha256: own }, batchRun("run-2")],
      context
    );
    expect(output.failure).toBeNull();
    expect(output.items[0]).toMatchObject({
      id: "run-1",
      result: options,
      seriesSha256: own,
    });
    expect(output.items[1]).toMatchObject({ id: "run-2", seriesSha256: SHA });
  });

  it("bounds case errors and fails runs the output left out", () => {
    const stdout = JSON.stringify({
      engine,
      results: [{ error: "x".repeat(600), id: "run-1", wallMs: 1 }],
      usage: { cpuMs: 1, wallMs: 1 },
    });
    expect(readBatchOutput(outcome({ stdout }), runs, context)).toEqual({
      failure: "engine output incomplete",
      items: [
        { error: "x".repeat(500), id: "run-1" },
        {
          error: "The Nautilus engine returned no result for the run",
          id: "run-2",
        },
      ],
    });
  });
  it("keeps the other runs of a part when one case crashed (exit 4)", () => {
    const stderr = `Traceback (most recent call last):\nZeroDivisionError: division by zero\ncase "run-1" crashed: ZeroDivisionError: division by zero\n`;
    const stdout = JSON.stringify({
      engine,
      results: [
        {
          crash: "ZeroDivisionError: division by zero",
          id: "run-1",
          wallMs: 1,
        },
        { id: "run-2", result: caseResult, wallMs: 2 },
      ],
      usage: { cpuMs: 5, wallMs: 6 },
    });
    const output = readBatchOutput(
      outcome({ code: 4, stderr, stdout }),
      runs,
      context
    );
    expect(output.failure).toBe("case crash");
    expect(output.detail).toBe(stderr);
    expect(output.items[0]).toEqual({
      error: "Nautilus engine crashed: ZeroDivisionError: division by zero",
      id: "run-1",
    });
    expect(output.items[1]).toMatchObject({
      engineRun: { wallMs: 2 },
      id: "run-2",
      result: caseResult,
    });
  });

  it("reads crash before result and bounds the crash text with its prefix", () => {
    const stdout = JSON.stringify({
      engine,
      results: [
        { crash: "y".repeat(600), id: "run-1", result: caseResult, wallMs: 1 },
        { error: "At least 2 bars needed", id: "run-2", wallMs: 1 },
      ],
      usage: { cpuMs: 1, wallMs: 1 },
    });
    const output = readBatchOutput(outcome({ code: 4, stdout }), runs, context);
    expect(output).toEqual({
      failure: "case crash",
      items: [
        {
          error: `Nautilus engine crashed: ${"y".repeat(475)}`,
          id: "run-1",
        },
        { error: "At least 2 bars needed", id: "run-2" },
      ],
    });
    expect(output.items[0]).toHaveProperty("error.length", 500);
  });

  it("names a missing entry before a crash in one part", () => {
    const stdout = JSON.stringify({
      engine,
      results: [{ crash: "KeyError: 'spec'", id: "run-1", wallMs: 1 }],
      usage: { cpuMs: 1, wallMs: 1 },
    });
    expect(
      readBatchOutput(
        outcome({ code: 4, stderr: "trace", stdout }),
        runs,
        context
      )
    ).toEqual({
      detail: "trace",
      failure: "engine output incomplete",
      items: [
        { error: "Nautilus engine crashed: KeyError: 'spec'", id: "run-1" },
        {
          error: "The Nautilus engine returned no result for the run",
          id: "run-2",
        },
      ],
    });
  });

  it("fails every run when exit 4 comes with output that does not parse", () => {
    expect(
      readBatchOutput(
        outcome({ code: 4, stderr: "trace", stdout: "{" }),
        runs,
        context
      )
    ).toEqual({
      detail: "trace",
      failure: "engine exit 4",
      items: everyRun("Nautilus engine failed (exit 4)"),
    });
  });
});

describe("nautilus worker alerts", () => {
  /** Stops the loop once `claims` claims were made. */
  const stopAfter = (run: ReturnType<typeof harness>, claims: number) =>
    run.sleep.mockImplementation(async () => {
      if (run.claimCount() >= claims) run.controller.abort();
    });
  const texts = (run: ReturnType<typeof harness>) =>
    run.alerts.map((alert) => (alert as { text: string }).text);

  it("alerts once at the third failed cycle and once on recovery", async () => {
    const run = harness({
      claimAnswers: { 1: unavailable, 2: unavailable, 4: unavailable },
      claims: [claimedBatch(1)],
      commands: [() => outcome({ code: 1, stderr: "Traceback" })],
      env: alertEnv,
    });
    stopAfter(run, 6);
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(run.claimCount()).toBe(6);
    expect(texts(run)).toEqual([
      "Vertex Nautilus backtest worker: 3 cycles failed in a row (last: engine exit 1). Research only; see journalctl --user -u vertex-nautilus-worker.",
      "Vertex Nautilus backtest worker recovered after 4 failed cycles.",
    ]);
    expect(run.alerts[0]).toMatchObject({ channel: "vertex-ops" });
    expect(JSON.stringify(run.alerts)).not.toContain("secret-key");
    expect(run.out).toContain("alert posted to vertex-ops\n");
  });

  /** Exit 4: the first case of the part crashed, the others have results. */
  const firstCrashed = (input: string) => {
    const request = JSON.parse(input) as { cases: { id: string }[] };
    return outcome({
      code: 4,
      stderr: `case "${request.cases[0]?.id}" crashed: KeyError: 'spec'\n`,
      stdout: JSON.stringify({
        engine,
        results: request.cases.map((entry, index) =>
          index === 0
            ? { crash: "KeyError: 'spec'", id: entry.id, wallMs: 1 }
            : { id: entry.id, result: caseResult, wallMs: 1 }
        ),
        usage: { cpuMs: 1, wallMs: 1 },
      }),
    });
  };

  it("stores the other runs of a crashed case's part and counts the cycle as failed", async () => {
    const run = harness({
      claims: [claimedBatch(2), claimedBatch(2), claimedBatch(2)],
      commands: [firstCrashed, firstCrashed, firstCrashed],
      env: { ...alertEnv, VERTEX_WORKER_PROCESSES: "1" },
    });
    stopAfter(run, 4);
    expect(await runNautilusWorker([], run.io)).toBe(0);
    const items = run.completes()[0]?.input as { items: Items };
    expect(items.items).toMatchObject([
      { error: "Nautilus engine crashed: KeyError: 'spec'", id: "run-1" },
      { id: "run-2", result: caseResult },
    ]);
    expect(run.out).toContain(
      "run run-1: failed: Nautilus engine crashed: KeyError: 'spec'\n"
    );
    expect(run.out).toContain("run run-2: succeeded\n");
    expect(run.err).toContain(
      `engine stderr: case "run-1" crashed: KeyError: 'spec'\n\n`
    );
    expect(texts(run)).toEqual([
      "Vertex Nautilus backtest worker: 3 cycles failed in a row (last: case crash). Research only; see journalctl --user -u vertex-nautilus-worker.",
      "Vertex Nautilus backtest worker recovered after 3 failed cycles.",
    ]);
  });

  it("names an outage of another part before a case crash", async () => {
    const timedOut = () => outcome({ code: null, timedOut: true });
    const run = harness({
      claims: [claimedBatch(2), claimedBatch(2), claimedBatch(2)],
      commands: [
        firstCrashed,
        timedOut,
        firstCrashed,
        timedOut,
        firstCrashed,
        timedOut,
      ],
      env: { ...alertEnv, VERTEX_WORKER_PROCESSES: "2" },
    });
    stopAfter(run, 4);
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(texts(run)).toEqual([
      "Vertex Nautilus backtest worker: 3 cycles failed in a row (last: engine timeout). Research only; see journalctl --user -u vertex-nautilus-worker.",
      "Vertex Nautilus backtest worker recovered after 3 failed cycles.",
    ]);
  });

  it("names a rejected result before a case crash", async () => {
    const run = harness({
      claims: [claimedBatch(2), claimedBatch(2), claimedBatch(2)],
      commands: [firstCrashed, firstCrashed, firstCrashed],
      complete: (input) =>
        Response.json({
          json: {
            outcomes: (input as { items: Items }).items.map((item) =>
              item.error === undefined
                ? { error: "BAD_REQUEST", id: item.id, status: null }
                : { id: item.id, status: "failed" }
            ),
          },
        }),
      env: { ...alertEnv, VERTEX_WORKER_PROCESSES: "1" },
    });
    stopAfter(run, 4);
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(texts(run)[0]).toBe(
      "Vertex Nautilus backtest worker: 3 cycles failed in a row (last: result rejected). Research only; see journalctl --user -u vertex-nautilus-worker."
    );
  });

  it("counts results the API rejected as failed cycles", async () => {
    const run = harness({
      claims: [claimedBatch(1), claimedBatch(1), claimedBatch(1)],
      complete: () =>
        Response.json({
          json: {
            outcomes: [
              {
                error: "BAD_REQUEST",
                id: "run-1",
                message: "stats",
                status: null,
              },
            ],
          },
        }),
      env: alertEnv,
    });
    stopAfter(run, 4);
    expect(await runNautilusWorker([], run.io)).toBe(0);
    expect(texts(run)).toEqual([
      "Vertex Nautilus backtest worker: 3 cycles failed in a row (last: result rejected). Research only; see journalctl --user -u vertex-nautilus-worker.",
      "Vertex Nautilus backtest worker recovered after 3 failed cycles.",
    ]);
  });

  it("names the last error class: HTTP status, error name or unknown", async () => {
    for (const [answer, last] of [
      [unavailable, "HTTP 503"],
      [
        () => {
          throw new TypeError("fetch failed");
        },
        "TypeError",
      ],
      [
        () => {
          throw "offline";
        },
        "unknown error",
      ],
    ] as const) {
      const run = harness({
        claimAnswers: { 1: answer, 2: answer, 3: answer },
        env: alertEnv,
      });
      stopAfter(run, 3);
      expect(await runNautilusWorker([], run.io)).toBe(0);
      expect(texts(run)).toEqual([
        `Vertex Nautilus backtest worker: 3 cycles failed in a row (last: ${last}). Research only; see journalctl --user -u vertex-nautilus-worker.`,
      ]);
    }
  });

  it("does not count input errors or empty claims, and posts nothing without the settings", async () => {
    const inputError = () =>
      outcome({
        stdout: JSON.stringify({
          engine,
          results: [
            { error: "At least 2 bars needed", id: "run-1", wallMs: 1 },
          ],
          usage: { cpuMs: 1, wallMs: 1 },
        }),
      });
    const inputErrors = harness({
      claims: [claimedBatch(1), claimedBatch(1), claimedBatch(1)],
      commands: [inputError, inputError, inputError],
      env: alertEnv,
    });
    stopAfter(inputErrors, 4);
    expect(await runNautilusWorker([], inputErrors.io)).toBe(0);
    expect(inputErrors.alerts).toEqual([]);

    const unset = harness({
      claimAnswers: { 1: unavailable, 2: unavailable, 3: unavailable },
    });
    stopAfter(unset, 4);
    expect(await runNautilusWorker([], unset.io)).toBe(0);
    expect(unset.alerts).toEqual([]);
    expect(unset.err.join("")).not.toContain("alert post failed");
  });

  it("survives a failing alert post", async () => {
    for (const alert of [
      () => new Response("down", { status: 500 }),
      () => {
        throw new Error("ECONNREFUSED");
      },
      () => Response.json({ ok: false }),
      () => Response.json({}),
      () => Response.json("ok"),
      () => Response.json(null),
      () => new Response("not json"),
    ]) {
      const run = harness({
        alert,
        claimAnswers: { 1: unavailable, 2: unavailable, 3: unavailable },
        env: alertEnv,
      });
      stopAfter(run, 4);
      expect(await runNautilusWorker([], run.io)).toBe(0);
      expect(run.alerts).toHaveLength(2);
      expect(
        run.err.filter((line) => line.includes("alert post failed"))
      ).toHaveLength(2);
    }
  });
});

describe("runCommand", () => {
  const node = process.execPath;
  const options = (
    overrides: Partial<Parameters<typeof runCommand>[2]> = {}
  ) => ({
    cwd: process.cwd(),
    input: "",
    signal: new AbortController().signal,
    timeoutMs: 10_000,
    ...overrides,
  });

  it("passes stdin and returns the exit code and output", async () => {
    const echo = await runCommand(
      node,
      [
        "-e",
        "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(s.toUpperCase());process.stderr.write('note');process.exit(2)})",
      ],
      options({ input: "hello" })
    );
    expect(echo).toEqual({
      code: 2,
      stderr: "note",
      stdout: "HELLO",
      stopped: false,
      timedOut: false,
    });
    // A child that never reads its input still finishes.
    const early = await runCommand(
      node,
      ["-e", "process.exit(0)"],
      options({ input: "x".repeat(4_000_000) })
    );
    expect(early.code).toBe(0);
  });

  it("kills the child after the timeout or on abort", async () => {
    // A real child process needs a real clock; the timeout is kept short.
    const forever = ["-e", "setInterval(() => {}, 1000)"];
    const slow = await runCommand(node, forever, options({ timeoutMs: 20 }));
    expect(slow).toMatchObject({ stopped: false, timedOut: true });
    const controller = new AbortController();
    const running = runCommand(
      node,
      forever,
      options({ signal: controller.signal })
    );
    controller.abort();
    expect(await running).toMatchObject({ stopped: true, timedOut: false });
    const aborted = new AbortController();
    aborted.abort();
    expect(
      await runCommand(node, forever, options({ signal: aborted.signal }))
    ).toMatchObject({ stopped: true });
  });

  it("reports a command that cannot start", async () => {
    const missing = await runCommand(
      "/nonexistent/python",
      [],
      options({ input: "{}" })
    );
    expect(missing.code).toBeNull();
    expect(missing.stderr).toContain("ENOENT");
  });
});

describe("stopSignal", () => {
  it("aborts on SIGTERM and on SIGINT", () => {
    for (const name of ["SIGTERM", "SIGINT"] as const) {
      const listeners = new Map<string, () => void>();
      const signal = stopSignal({
        on: (event, listener) => listeners.set(event, listener),
      });
      expect([...listeners.keys()]).toEqual(["SIGTERM", "SIGINT"]);
      expect(signal.aborted).toBe(false);
      listeners.get(name)?.();
      expect(signal.aborted).toBe(true);
    }
  });
});

describe("isExecutableFile", () => {
  it("accepts executable files and valid symlinks, and rejects missing, broken, directory and non-executable paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "vertex-exec-check-"));
    try {
      const execFile = join(dir, "python");
      writeFileSync(execFile, "#!/bin/sh\n", "utf8");
      chmodSync(execFile, 0o755);
      const validLink = join(dir, "python-link");
      symlinkSync(execFile, validLink);
      const brokenLink = join(dir, "broken-link");
      symlinkSync(join(dir, "vanished"), brokenLink);
      const nonExec = join(dir, "plain.txt");
      writeFileSync(nonExec, "hello\n", "utf8");
      chmodSync(nonExec, 0o644);
      const subDir = join(dir, "subdir");
      mkdirSync(subDir);

      expect(isExecutableFile(execFile)).toBe(true);
      expect(isExecutableFile(validLink)).toBe(true);
      expect(isExecutableFile(brokenLink)).toBe(false);
      expect(isExecutableFile(nonExec)).toBe(false);
      expect(isExecutableFile(subDir)).toBe(false);
      expect(isExecutableFile(join(dir, "missing"))).toBe(false);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
describe("sleep", () => {
  it("waits, or returns early on abort", async () => {
    vi.useFakeTimers();
    let done = false;
    const timed = sleep(1000, new AbortController().signal).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await timed;
    expect(done).toBe(true);
    vi.useRealTimers();
    const controller = new AbortController();
    const waiting = sleep(60_000, controller.signal);
    controller.abort();
    await waiting;
    const aborted = new AbortController();
    aborted.abort();
    await sleep(60_000, aborted.signal);
  });
});
