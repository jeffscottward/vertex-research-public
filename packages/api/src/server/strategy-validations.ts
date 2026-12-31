import type {
  MarketBarColumns,
  MarketBarsRepository,
  StrategyValidationRunRecord,
  StrategyValidationRunsRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { sliceColumnsByDate } from "../bar-slice.ts";
import { canonicalJson, sha256Hex } from "../canonical-json.ts";
import { appContract } from "../contract.ts";
import {
  STRATEGY_VALIDATION_BARS_MAX,
  STRATEGY_VALIDATION_FOLDS_MAX,
  STRATEGY_VALIDATION_LIST_LIMIT,
  type StrategyValidationClaimOutput,
  type StrategyValidationReport,
  type StrategyValidationRun,
  type StrategyValidationSpec,
  type StrategyValidationSummary,
} from "../contracts/strategy-validations.ts";
import { serverStrategyRefusal } from "../strategy-dsl.ts";
import type { ApiContext } from "./context.ts";
import { columnsFor } from "./instant-backtest.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// Sealed strategy validations (backtestRuns.validations.*). submit checks that the stored daily bars
// are enough and queues the run; the Nautilus research worker (scripts/backtest-worker) claims it,
// runs `python -m backtesting.validation` and posts the report. complete accepts only a report of
// the claimed request on unchanged bars. Research only; no order path.

/**
 * A run that is still running after this time has lost its worker. Above VALIDATION_TIMEOUT_MS of
 * the worker (scripts/backtest-worker/validation-job.ts) plus the time to deliver.
 */
export const STRATEGY_VALIDATION_STALE_MS = 75 * 60 * 1000;
export const STRATEGY_VALIDATION_STALE_ERROR =
  "The research worker stopped before the validation finished";
/** Runs one claim may fail while it loads their bars before it returns no run. */
const CLAIM_ATTEMPTS = 5;

type Failures = Readonly<
  Record<
    | "BAD_REQUEST"
    | "CONFLICT"
    | "NOT_FOUND"
    | "STORAGE_ERROR"
    | "VALIDATION_ERROR",
    (options?: { message?: string }) => Error
  >
>;

type Stores = Readonly<{
  bars: MarketBarsRepository;
  runs: StrategyValidationRunsRepository;
}>;

const storesFor = (context: ApiContext, failures: Failures): Stores => {
  const { marketBars: bars, strategyValidationRuns: runs } =
    context.repositories;
  if (bars === undefined || runs === undefined)
    throw failures.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Validation"),
    });
  return { bars, runs };
};

const specOf = (
  run: Pick<StrategyValidationRunRecord, "spec">
): StrategyValidationSpec => run.spec as unknown as StrategyValidationSpec;

const toRun = (run: StrategyValidationRunRecord): StrategyValidationRun => ({
  createdAt: run.createdAt,
  error: run.error,
  finishedAt: run.finishedAt,
  id: run.id,
  report: run.report as unknown as StrategyValidationReport | null,
  spec: specOf(run),
  startedAt: run.startedAt,
  status: run.status,
});

/** The stored daily bars of the run, or why the validation command would refuse them. */
const loadBars = async (
  bars: MarketBarsRepository,
  spec: StrategyValidationSpec
): Promise<MarketBarColumns | string> => {
  const series = await bars.getSeries(spec.symbol, "1d");
  if (series === null) return `No stored daily bars for ${spec.symbol}`;
  const columns = sliceColumnsByDate(
    (await columnsFor(bars, series)).columns,
    spec.from,
    spec.to
  );
  const size = columns.t.length;
  const { testBars, trainBars, warmupBars } = spec.settings;
  const needed = Math.max(trainBars + 2 * testBars, warmupBars);
  if (size < needed)
    return `${size} daily bars are too few: ${needed} are needed (one train window and two test windows, and the warm-up)`;
  if (size > STRATEGY_VALIDATION_BARS_MAX)
    return `${size} daily bars are too many: the limit is ${STRATEGY_VALIDATION_BARS_MAX}`;
  if (Math.floor((size - trainBars) / testBars) > STRATEGY_VALIDATION_FOLDS_MAX)
    return `The test window is too short: at most ${STRATEGY_VALIDATION_FOLDS_MAX} test windows`;
  return columns;
};

const jsonColumn = (values: Float64Array): (number | null)[] =>
  Array.from(values, (value) => (Number.isNaN(value) ? null : value));

type CommandRequest = NonNullable<
  StrategyValidationClaimOutput["run"]
>["request"];

const commandBars = ({
  c,
  h,
  l,
  o,
  t,
  v,
}: MarketBarColumns): CommandRequest["bars"] => ({
  c: jsonColumn(c),
  h: jsonColumn(h),
  l: jsonColumn(l),
  o: jsonColumn(o),
  t: jsonColumn(t),
  ...(v === undefined ? {} : { v: jsonColumn(v) }),
});

/** Hash of the bars of one run. A bar that is stored later, outside its dates, does not change it. */
const barsHash = (bars: CommandRequest["bars"]): Promise<string> =>
  sha256Hex(canonicalJson(bars));

/** The request of the validation command. */
const commandRequest = (
  spec: StrategyValidationSpec,
  bars: CommandRequest["bars"]
): CommandRequest => ({
  bars,
  cases: spec.cases.map((item) => ({
    id: item.id,
    // A fixed rule runs without stops. A definition has its own, and the command ignores these zeros.
    spec: {
      costBps: spec.costBps,
      rule: item.rule,
      stopLossPct: 0,
      takeProfitPct: 0,
    },
  })),
  family: spec.family,
  name: spec.name,
  priorTrials: spec.priorTrials,
  settings: spec.settings,
});

/** What in the report is not from the claimed request, or null. */
const reportMismatch = (
  spec: StrategyValidationSpec,
  report: StrategyValidationReport
): string | null => {
  const pairs: readonly (readonly [string, unknown, unknown])[] = [
    ["name", report.name, spec.name],
    ["family", report.gate.family, spec.family],
    ["cost", report.costBps, spec.costBps],
    [
      "cases",
      report.cases.map((item) => item.id),
      spec.cases.map((item) => item.id),
    ],
    ...Object.entries(spec.settings).map(
      ([key, value]) =>
        [
          `setting ${key}`,
          report.settings[key as keyof typeof spec.settings],
          value,
        ] as const
    ),
  ];
  const different = pairs.find(
    ([, sent, expected]) => JSON.stringify(sent) !== JSON.stringify(expected)
  );
  return different === undefined ? null : different[0];
};

const api = implement(appContract).$context<ApiContext>();
const procedures = api.backtestRuns.validations;

const submit = procedures.submit
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const { bars, runs } = storesFor(context, failures);
    for (const { id, rule } of input.cases) {
      if (rule.kind !== "dsl") continue;
      // No support flags: a sealed strategy gets the daily bars of one instrument and nothing else.
      const refusal =
        serverStrategyRefusal(rule.definition, "1d")?.message ??
        (rule.definition.filters?.some(({ type }) => type === "sectorQuadrant")
          ? "a sealed validation does not load sector data; remove the sectorQuadrant filter."
          : undefined);
      if (refusal !== undefined)
        throw failures.VALIDATION_ERROR({ message: `Case ${id}: ${refusal}` });
    }
    const loaded = await loadBars(bars, input);
    if (typeof loaded === "string")
      throw failures.BAD_REQUEST({ message: loaded });
    // The run ends at the last stored day: a day that is stored during the run must not join it.
    const last = new Date(loaded.t.at(-1) as number).toISOString().slice(0, 10);
    return toRun(
      await runs.create({
        requestedBy: context.principal.userId,
        spec: { ...input, to: last },
      })
    );
  });

const failStale = (runs: StrategyValidationRunsRepository): Promise<number> =>
  runs.failStale(
    new Date(Date.now() - STRATEGY_VALIDATION_STALE_MS),
    STRATEGY_VALIDATION_STALE_ERROR
  );

const get = procedures.get
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const { runs } = storesFor(context, failures);
    await failStale(runs);
    const run = await runs.get(input.id);
    if (run === null) throw failures.NOT_FOUND();
    return toRun(run);
  });

const list = procedures.list
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const { runs } = storesFor(context, errors as unknown as Failures);
    await failStale(runs);
    const rows = await runs.list(STRATEGY_VALIDATION_LIST_LIMIT);
    return {
      runs: rows.map((run) => {
        const spec = specOf(run);
        return {
          caseCount: spec.cases.length,
          createdAt: run.createdAt,
          error: run.error,
          family: spec.family,
          finishedAt: run.finishedAt,
          from: spec.from,
          gateFailed: run.gateFailed,
          gateStatus: run.gateStatus as StrategyValidationSummary["gateStatus"],
          id: run.id,
          name: spec.name,
          outOfSampleReturn: run.outOfSampleReturn,
          outOfSampleSharpe: run.outOfSampleSharpe,
          startedAt: run.startedAt,
          status: run.status,
          symbol: spec.symbol,
          to: spec.to,
        };
      }),
    };
  });

const claim = procedures.claim
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const { bars, runs } = storesFor(context, errors as unknown as Failures);
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
      const run = await runs.claimNext();
      if (run === null) break;
      const spec = specOf(run);
      let loaded: MarketBarColumns | string;
      try {
        loaded = await loadBars(bars, spec);
      } catch {
        loaded = "The stored daily bars could not be read; start the run again";
      }
      if (typeof loaded !== "string") {
        const columns = commandBars(loaded);
        return {
          run: {
            barsSha256: await barsHash(columns),
            id: run.id,
            request: commandRequest(spec, columns),
          },
        };
      }
      await runs.fail(run.id, loaded);
    }
    return { run: null };
  });

const complete = procedures.complete
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const { bars, runs } = storesFor(context, failures);
    const run = await runs.get(input.id);
    if (run === null) throw failures.NOT_FOUND();
    if (run.status !== "running") throw failures.CONFLICT();
    const spec = specOf(run);
    const reject = async (message: string): Promise<Error> => {
      await runs.fail(run.id, message);
      return failures.BAD_REQUEST({ message });
    };
    const loaded = await loadBars(bars, spec);
    if (
      typeof loaded === "string" ||
      (await barsHash(commandBars(loaded))) !== input.barsSha256
    )
      throw await reject(
        "The stored bars changed while the validation was running; start it again"
      );
    const mismatch = reportMismatch(spec, input.report);
    if (mismatch !== null)
      throw await reject(
        `The report is not from this validation run (different ${mismatch})`
      );
    const stored = await runs.complete(run.id, input.report);
    if (stored === null) throw failures.CONFLICT();
    return { id: stored.id, status: stored.status };
  });

const fail = procedures.fail
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as Failures;
    const { runs } = storesFor(context, failures);
    const stored =
      (input.retry ? await runs.release(input.id) : null) ??
      (await runs.fail(input.id, input.error));
    if (stored === null) throw failures.CONFLICT();
    return { id: stored.id, status: stored.status };
  });

export const strategyValidationsRouter = {
  claim,
  complete,
  fail,
  get,
  list,
  submit,
};
