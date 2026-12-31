// Sealed strategy validations of the Nautilus research worker (backtestRuns.validations.*). One
// validation runs beside the backtest batches: the worker claims it when no backtest waits, runs
// `python -m backtesting.validation - -` in the background (about 15 minutes) and keeps claiming
// backtests. Every API request of this job is sent by the worker loop (claim and deliver), so the
// request budget and the quiet pauses of the loop also hold for it. A worker stop kills the command
// and puts the run back in the queue. Research only: no order path.

import type { StrategyValidationClaimOutput } from "../../packages/api/src/contracts/strategy-validations.ts";
import {
  STRATEGY_VALIDATION_ERROR_LIMIT,
  StrategyValidationClaimOutputSchema,
} from "../../packages/api/src/contracts/strategy-validations.ts";
import type { CommandOutcome, RunCommand } from "./nautilus-worker.ts";

/** Limit of one command. Below STRATEGY_VALIDATION_STALE_MS of the API, so the worker reports it. */
export const VALIDATION_TIMEOUT_MS = 60 * 60 * 1000;
/** Shortest time between two claims, so an idle worker keeps its request budget for backtests. */
export const VALIDATION_POLL_MS = 60 * 1000;
/** Digits of the chart values: 20,000 bars then stay below the API request size limit. */
const CURVE_DIGITS = 6;
const STDERR_LOG_MAX = 2000;

type ClaimedRun = NonNullable<StrategyValidationClaimOutput["run"]>;

type Delivery = Readonly<{
  id: string;
  body: Readonly<Record<string, unknown>>;
  procedure: "complete" | "fail";
}>;

export type ValidationJobDependencies = Readonly<{
  /** Calls one oRPC procedure (`backtestRuns/validations/...`) with the write key. */
  call: (path: string, input: unknown) => Promise<unknown>;
  /** The HTTP status of an API error; null for a network error. */
  statusOf: (error: unknown) => number | null;
  python: string;
  researchDir: string;
  runCommand: RunCommand;
  signal: AbortSignal;
  /** Milliseconds of a clock (Date.now). */
  now: () => number;
  /** Processes of the command (settings.workers). */
  workers: number;
  stdout: Readonly<{ write: (text: string) => unknown }>;
  stderr: Readonly<{ write: (text: string) => unknown }>;
}>;

export type ValidationJob = Readonly<{
  /**
   * Claims a run and starts it. Does nothing while a run is active, or when the last claim is less
   * than VALIDATION_POLL_MS ago.
   */
  claim: () => Promise<void>;
  /** Sends the finished run, if there is one. Throws when the API must be tried again later. */
  deliver: () => Promise<void>;
  /** Waits for the running command, then sends its result once. Never throws. */
  finish: () => Promise<void>;
}>;

/** The report as sent: the chart columns with fewer digits. Null when the text is not a report. */
const readReport = (text: string): Record<string, unknown> | null => {
  try {
    const report = JSON.parse(text) as Record<string, unknown>;
    const curve = report["curve"] as Record<string, number[]>;
    const rounded = (values: readonly number[]) =>
      values.map((value) => Number(value.toPrecision(CURVE_DIGITS)));
    return {
      ...report,
      curve: {
        buyHold: rounded(curve["buyHold"] as number[]),
        strategy: rounded(curve["strategy"] as number[]),
        t: curve["t"],
      },
    };
  } catch {
    return null;
  }
};

/** The last line of an input error without its Python class, for example "SealError: ...". */
const inputError = (stderr: string): string => {
  const line = stderr.trim().split("\n").at(-1) as string;
  return (
    line.replace(/^\w+: /u, "").slice(0, STRATEGY_VALIDATION_ERROR_LIMIT) ||
    "The validation command refused the request"
  );
};

/** What the API gets for one outcome of the command (exit status: see validation.py). */
export const validationDelivery = (
  run: Pick<ClaimedRun, "barsSha256" | "id">,
  outcome: CommandOutcome
): Delivery => {
  const { id } = run;
  const fail = (error: string, retry = false): Delivery => ({
    body: { error, id, retry },
    id,
    procedure: "fail",
  });
  if (outcome.stopped)
    return fail(
      "The research worker stopped before the validation finished",
      true
    );
  if (outcome.timedOut)
    return fail(
      `The validation took longer than ${VALIDATION_TIMEOUT_MS / 60_000} minutes`
    );
  if (outcome.code === 2) return fail(inputError(outcome.stderr));
  if (outcome.code === 3)
    return fail("Nautilus is not installed on the research worker");
  const report = outcome.code === 0 ? readReport(outcome.stdout) : null;
  return report === null
    ? fail(`The validation command failed (exit ${outcome.code})`)
    : {
        body: { barsSha256: run.barsSha256, id, report },
        id,
        procedure: "complete",
      };
};

export const createValidationJob = (
  dependencies: ValidationJobDependencies
): ValidationJob => {
  const { call, signal, statusOf, stderr, stdout } = dependencies;
  let running: Promise<void> | null = null;
  let delivery: Delivery | null = null;
  let lastClaim = Number.NEGATIVE_INFINITY;

  const start = async (run: ClaimedRun): Promise<void> => {
    const outcome = await dependencies.runCommand(
      dependencies.python,
      ["-m", "backtesting.validation", "-", "-"],
      {
        cwd: dependencies.researchDir,
        input: JSON.stringify({
          ...run.request,
          settings: {
            ...run.request.settings,
            workers: dependencies.workers,
          },
        }),
        signal,
        timeoutMs: VALIDATION_TIMEOUT_MS,
      }
    );
    if (outcome.code !== 0 && outcome.stderr !== "")
      stderr.write(
        `validation stderr: ${outcome.stderr.slice(-STDERR_LOG_MAX)}\n`
      );
    delivery = validationDelivery(run, outcome);
    running = null;
  };

  const send = (item: Delivery): Promise<unknown> =>
    call(`backtestRuns/validations/${item.procedure}`, item.body);

  const deliver = async (): Promise<void> => {
    if (delivery === null) return;
    const item = delivery;
    let result = item.procedure === "complete" ? "stored" : "failed";
    try {
      await send(item);
    } catch (error) {
      const status = statusOf(error);
      // The network, the server or the key limit: the loop tries again after its wait.
      if (status === null || status >= 500 || status === 429) throw error;
      // A conflict: the run is not running any more. For example, the answer of an earlier try was lost.
      // Any other refusal is final. The API already failed a run whose report does not fit (then the
      // second call is a conflict); a report that breaks the contract still needs its error.
      result = status === 409 ? "already finished" : `refused (HTTP ${status})`;
      if (item.procedure === "complete" && status !== 409)
        await send({
          body: {
            error: `The API refused the validation report (HTTP ${status})`,
            id: item.id,
          },
          id: item.id,
          procedure: "fail",
        }).catch(() => undefined);
    }
    delivery = null;
    stdout.write(`validation ${item.id}: ${result}\n`);
  };

  return {
    claim: async () => {
      if (running !== null || delivery !== null) return;
      if (dependencies.now() - lastClaim < VALIDATION_POLL_MS) return;
      lastClaim = dependencies.now();
      const { run } = StrategyValidationClaimOutputSchema.parse(
        await call("backtestRuns/validations/claim", {})
      );
      if (run === null) return;
      stdout.write(
        `validation ${run.id}: started, ${run.request.cases.length} cases\n`
      );
      running = start(run);
    },
    deliver,
    finish: async () => {
      await running;
      try {
        await deliver();
      } catch (error) {
        stderr.write(
          `nautilus worker: validation result not delivered: ${String(error)}\n`
        );
      }
    },
  };
};
