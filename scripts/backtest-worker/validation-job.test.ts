import { describe, expect, it } from "vitest";

import { validationReport } from "../../packages/api/src/strategy-validation-report.test-support.ts";
import {
  type CommandOptions,
  type CommandOutcome,
  type NautilusWorkerIo,
  runNautilusWorker,
} from "./nautilus-worker.ts";
import {
  createValidationJob,
  VALIDATION_POLL_MS,
  VALIDATION_TIMEOUT_MS,
  validationDelivery,
} from "./validation-job.ts";

const SHA = "b".repeat(64);

const claimedRun = (id: string) => ({
  id,
  request: {
    bars: { c: [1, 2], h: [1, 2], l: [1, 2], o: [1, 2], t: [0, 86_400_000] },
    cases: [
      {
        id: "fast 5, slow 50",
        spec: {
          costBps: 5,
          rule: { fast: 5, kind: "smaCross", slow: 50 },
          stopLossPct: 0,
          takeProfitPct: 0,
        },
      },
    ],
    family: "trend-following",
    name: "SMA cross",
    priorTrials: { count: 0, sharpeVariance: null },
    settings: {
      blockBars: 21,
      horizonBars: 252,
      paths: 500,
      seed: 1,
      testBars: 252,
      trainBars: 1008,
      warmupBars: 500,
    },
  },
  barsSha256: SHA,
});

const outcome = (overrides: Partial<CommandOutcome> = {}): CommandOutcome => ({
  code: 0,
  stderr: "",
  stdout: JSON.stringify(validationReport),
  stopped: false,
  timedOut: false,
  ...overrides,
});

class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

type Sent = Readonly<{ path: string; input: unknown }>;

/** A job with a fake API (`answers` by call; default: accepted) and a command that tests end. */
const setup = (answers: readonly (unknown | Error)[] = []) => {
  const sent: Sent[] = [];
  const commands: { args: readonly string[]; options: CommandOptions }[] = [];
  const log = { stderr: "", stdout: "" };
  const command = Promise.withResolvers<CommandOutcome>();
  const clock = { now: 0 };
  const queue = [...answers];
  const job = createValidationJob({
    call: async (path, input) => {
      sent.push({ input, path });
      const answer = queue.shift();
      if (answer instanceof Error) throw answer;
      return answer ?? { run: null };
    },
    now: () => clock.now,
    python: "/venv/bin/python",
    researchDir: "/repo/services/research",
    runCommand: async (_command, args, options) => {
      commands.push({ args, options });
      return await command.promise;
    },
    signal: new AbortController().signal,
    statusOf: (error) => (error instanceof HttpError ? error.status : null),
    stderr: { write: (text) => (log.stderr += text) },
    stdout: { write: (text) => (log.stdout += text) },
    workers: 6,
  });
  return { clock, command, commands, job, log, sent };
};

/** A job whose command ended with `result` and whose delivery gets `answers`. */
const finished = async (
  result: CommandOutcome,
  answers: readonly (unknown | Error)[]
) => {
  const harness = setup([{ run: claimedRun("sv-1") }, ...answers]);
  await harness.job.claim();
  harness.command.resolve(result);
  await harness.command.promise;
  await Promise.resolve();
  await Promise.resolve();
  return harness;
};

const paths = (sent: readonly Sent[]) =>
  sent.map(({ path }) => path.replace("backtestRuns/validations/", ""));

describe("validationDelivery", () => {
  const run = { id: "sv-1", barsSha256: SHA };
  const errorOf = (result: Partial<CommandOutcome>) =>
    validationDelivery(run, outcome(result)).body;

  it("sends the report with shorter chart values", () => {
    const long = {
      ...validationReport,
      curve: {
        buyHold: [1, 1.123_456_789],
        strategy: [1, 0.987_654_321],
        t: [1_586_304_000_000, 1_586_390_400_000],
      },
    };
    expect(
      validationDelivery(run, outcome({ stdout: JSON.stringify(long) }))
    ).toEqual({
      body: {
        id: "sv-1",
        report: {
          ...validationReport,
          curve: {
            buyHold: [1, 1.123_46],
            strategy: [1, 0.987_654],
            t: long.curve.t,
          },
        },
        barsSha256: SHA,
      },
      id: "sv-1",
      procedure: "complete",
    });
  });

  it("names why there is no report", () => {
    expect(errorOf({ code: null, stopped: true })).toMatchObject({
      retry: true,
    });
    expect(errorOf({ code: null, timedOut: true })).toMatchObject({
      error: `The validation took longer than ${VALIDATION_TIMEOUT_MS / 60_000} minutes`,
      retry: false,
    });
    expect(
      errorOf({
        code: 2,
        stderr: "a warning\nInputError: warmupBars is too small for case A\n",
      })
    ).toMatchObject({ error: "warmupBars is too small for case A" });
    expect(errorOf({ code: 2 })).toMatchObject({
      error: "The validation command refused the request",
    });
    expect(errorOf({ code: 3 })).toMatchObject({
      error: "Nautilus is not installed on the research worker",
    });
    expect(errorOf({ code: 1 })).toMatchObject({
      error: "The validation command failed (exit 1)",
    });
    expect(errorOf({ stdout: "not JSON" })).toMatchObject({
      error: "The validation command failed (exit 0)",
    });
  });
});

describe("validation job", () => {
  it("runs one validation at a time and delivers its report", async () => {
    const harness = setup([{ run: claimedRun("sv-1") }]);
    const { clock, command, commands, job, log, sent } = harness;
    await job.claim();
    expect(commands[0]?.args).toEqual([
      "-m",
      "backtesting.validation",
      "-",
      "-",
    ]);
    expect(commands[0]?.options).toMatchObject({
      cwd: "/repo/services/research",
      timeoutMs: VALIDATION_TIMEOUT_MS,
    });
    expect(JSON.parse(commands[0]?.options.input as string)).toMatchObject({
      name: "SMA cross",
      settings: { trainBars: 1008, workers: 6 },
    });

    // Nothing to deliver and no second claim while the command runs.
    clock.now = 10 * VALIDATION_POLL_MS;
    await job.deliver();
    await job.claim();
    expect(paths(sent)).toEqual(["claim"]);

    command.resolve(outcome());
    await job.finish();
    expect(paths(sent)).toEqual(["claim", "complete"]);
    expect(log.stdout).toBe(
      "validation sv-1: started, 1 cases\nvalidation sv-1: stored\n"
    );
    await job.claim();
    expect(paths(sent)).toEqual(["claim", "complete", "claim"]);
  });

  it("asks for a run at most once a minute", async () => {
    const { clock, job, sent } = setup();
    await job.claim();
    clock.now = VALIDATION_POLL_MS - 1;
    await job.claim();
    expect(sent).toHaveLength(1);
    clock.now = VALIDATION_POLL_MS;
    await job.claim();
    expect(sent).toHaveLength(2);
  });

  it("keeps the report until the API takes it", async () => {
    const offline = new Error("connection refused");
    const { clock, job, log, sent } = await finished(outcome(), [
      offline,
      new HttpError(503),
      new HttpError(429),
    ]);
    await expect(job.deliver()).rejects.toBe(offline);
    await expect(job.deliver()).rejects.toMatchObject({ status: 503 });
    await expect(job.deliver()).rejects.toMatchObject({ status: 429 });
    // No new claim while a report waits.
    clock.now = VALIDATION_POLL_MS;
    await job.claim();
    await job.deliver();
    expect(paths(sent)).toEqual([
      "claim",
      "complete",
      "complete",
      "complete",
      "complete",
    ]);
    expect(log.stdout).toContain("validation sv-1: stored");
  });

  it("stores an error for a report that the API refuses", async () => {
    const { job, log, sent } = await finished(outcome(), [
      new HttpError(413),
      new HttpError(409),
    ]);
    await job.deliver();
    expect(sent.at(-1)).toEqual({
      input: {
        error: "The API refused the validation report (HTTP 413)",
        id: "sv-1",
      },
      path: "backtestRuns/validations/fail",
    });
    expect(log.stdout).toContain("validation sv-1: refused (HTTP 413)");
  });

  it("reports a failed command and does not repeat a refused error", async () => {
    const failed = outcome({ code: 1, stderr: "Traceback" });
    const accepted = await finished(failed, []);
    await accepted.job.deliver();
    expect(paths(accepted.sent)).toEqual(["claim", "fail"]);
    expect(accepted.log).toEqual({
      stderr: "validation stderr: Traceback\n",
      stdout: "validation sv-1: started, 1 cases\nvalidation sv-1: failed\n",
    });

    // The answer of an earlier try was lost: the report is there, so no error follows.
    const repeated = await finished(outcome(), [new HttpError(409)]);
    await repeated.job.deliver();
    expect(paths(repeated.sent)).toEqual(["claim", "complete"]);
    expect(repeated.log.stdout).toContain("validation sv-1: already finished");

    const refused = await finished(failed, [new HttpError(409)]);
    await refused.job.deliver();
    expect(paths(refused.sent)).toEqual(["claim", "fail"]);
  });

  it("does not throw when the last delivery fails", async () => {
    const { job, log } = await finished(outcome(), [new HttpError(503)]);
    await job.finish();
    expect(log.stderr).toContain("validation result not delivered");
  });
});

describe("nautilus worker with validations", () => {
  const worker = (
    claims: readonly unknown[],
    answer: (path: string) => Response | null = () => null
  ) => {
    const sent: Sent[] = [];
    const controller = new AbortController();
    const queue = [...claims];
    const log: string[] = [];
    const io: NautilusWorkerIo = {
      canExecute: () => true,
      env: {
        VERTEX_AGENT_API_KEY: "secret-key",
        VERTEX_NAUTILUS_PYTHON: "/venv/bin/python",
        VERTEX_ORIGIN: "https://vertex.example.test",
        VERTEX_WORKER_PAUSE_FILE: "/state/pause",
        VERTEX_WORKER_RESTART_LOCK: "/state/lock",
      },
      fileAgeMs: () => null,
      hostname: "rig",
      post: async (url, init) => {
        const path = url.replace("https://vertex.example.test/api/orpc/", "");
        const input = (JSON.parse(init.body as string) as { json: unknown })
          .json;
        sent.push({ input, path });
        const special = answer(path);
        if (special !== null) return special;
        if (path === "backtestRuns/engine/claim")
          return Response.json({ json: { batch: null, run: null } });
        return Response.json({
          json: path.endsWith("validations/claim")
            ? { run: queue.shift() ?? null }
            : { id: "sv-1", status: "succeeded" },
        });
      },
      researchDir: "/repo/services/research",
      restartLock: async () => "free",
      runCommand: async (_command, _args, options) =>
        options.signal.aborted
          ? outcome({ code: null, stopped: true })
          : outcome(),
      signal: controller.signal,
      sleep: async () => controller.abort(),
      stderr: { write: (text) => log.push(text) },
      stdout: { write: (text) => log.push(text) },
    };
    return { controller, io, log, sent };
  };

  it("--once claims a validation when no backtest waits and stores its report", async () => {
    const { io, sent } = worker([claimedRun("sv-1")]);
    await expect(runNautilusWorker(["--once"], io)).resolves.toBe(0);
    expect(sent.map(({ path }) => path)).toEqual([
      "backtestRuns/engine/claim",
      "backtestRuns/validations/claim",
      "backtestRuns/validations/complete",
    ]);
  });

  it("puts a validation back in the queue when the worker stops", async () => {
    const { controller, io, sent } = worker([claimedRun("sv-1")]);
    const stopping: NautilusWorkerIo = {
      ...io,
      runCommand: async (_command, _args, options) => {
        const stopped = Promise.withResolvers<CommandOutcome>();
        options.signal.addEventListener("abort", () =>
          stopped.resolve(outcome({ code: null, stopped: true }))
        );
        return await stopped.promise;
      },
      sleep: async () => controller.abort(),
    };
    await expect(runNautilusWorker([], stopping)).resolves.toBe(0);
    expect(sent.at(-1)).toMatchObject({
      input: { id: "sv-1", retry: true },
      path: "backtestRuns/validations/fail",
    });
  });

  it("claims the next backtest at once when a delivery fails", async () => {
    const batch = {
      bars: { c: [1, 2], h: [1, 2], l: [1, 2], o: [1, 2], t: [0, 86_400_000] },
      runs: [
        {
          costs: null,
          end: 2,
          first: 0,
          id: "run-1",
          sectorQuadrants: null,
          spec: {
            costBps: 5,
            from: "1970-01-01",
            initialCapital: 10_000,
            rule: { fast: 1, kind: "smaCross", slow: 2 },
            stopLossPct: 0,
            symbol: "SPY",
            takeProfitPct: 0,
            timeframe: "1d",
            to: "1970-01-02",
          },
        },
      ],
      seriesSha256: SHA,
    };
    let claims = 0;
    const { controller, io, sent } = worker([claimedRun("sv-1")], (path) => {
      if (path.endsWith("validations/complete"))
        return new Response("unavailable", { status: 503 });
      if (path === "backtestRuns/engine/completeMany")
        return Response.json({
          json: { outcomes: [{ id: "run-1", status: "failed" }] },
        });
      claims += path === "backtestRuns/engine/claim" ? 1 : 0;
      return path === "backtestRuns/engine/claim" && claims === 2
        ? Response.json({ json: { batch, run: null } })
        : null;
    });
    const waits: number[] = [];
    await runNautilusWorker([], {
      ...io,
      sleep: async () => {
        waits.push(claims);
        if (waits.length === 2) controller.abort();
      },
    });
    // It waits after the empty claims 1 and 3, not after claim 2 with its failed delivery.
    expect(waits).toEqual([1, 3]);
    expect(sent.map(({ path }) => path)).toContain(
      "backtestRuns/validations/complete"
    );
  });

  it("treats a network error and an HTTP error of a delivery as not delivered", async () => {
    for (const answer of [
      () => new Response("unavailable", { status: 503 }),
      () => {
        throw new TypeError("fetch failed");
      },
    ]) {
      const { io, log } = worker([claimedRun("sv-1")], (path) =>
        path.endsWith("validations/complete") ? answer() : null
      );
      await expect(runNautilusWorker(["--once"], io)).resolves.toBe(0);
      expect(log.join("")).toContain("validation result not delivered");
    }
  });
});
