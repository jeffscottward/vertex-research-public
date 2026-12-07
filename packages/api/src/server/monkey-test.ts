import type {
  MarketBarColumns,
  MarketBarSeries,
  MarketBarsRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import type { InstantBacktestSeries } from "../contracts/instant-backtest.ts";
import type { MonkeyTestResult } from "../contracts/monkey-test.ts";
import { InstantBacktestInputError } from "../instant-backtest-engine.ts";
import {
  runInstantRuleMonkeyTest,
  runStrategyMonkeyTest,
} from "../quant-lab/quant-monkey-test.ts";
import type { ApiContext } from "./context.ts";
import { columnsFor } from "./instant-backtest.ts";
import { requireOperator } from "./operator-access.ts";

// Monkey-Test entry randomizer procedure: runs a deterministic 1,000-draw random-entry
// control over cached stored bars. Research validation only; no order or risk path.

type MonkeyTestErrorFactories = Readonly<{
  BAD_REQUEST: (options?: { message?: string }) => Error;
  NOT_FOUND: () => Error;
  STORAGE_ERROR: () => Error;
}>;

const toSeriesOutput = (series: MarketBarSeries): InstantBacktestSeries => ({
  barCount: series.barCount,
  firstT: series.firstT,
  importedAt: series.importedAt.toISOString(),
  lastT: series.lastT,
  source: series.source,
  sourceSha256: series.sourceSha256,
  symbol: series.symbol,
  timeframe: series.timeframe as InstantBacktestSeries["timeframe"],
});

const repositoryFor = (
  context: ApiContext,
  failures: MonkeyTestErrorFactories
): MarketBarsRepository => {
  const repository = context.repositories?.marketBars;
  if (!repository) throw failures.STORAGE_ERROR();
  return repository;
};

const api = implement(appContract).$context<ApiContext>();

const monkeyTestRun = api.monkeyTest.run
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as MonkeyTestErrorFactories;
    const repository = repositoryFor(context, failures);
    const loadStarted = performance.now();
    let series: MarketBarSeries | null;
    try {
      series = await repository.getSeries(input.symbol, input.timeframe);
    } catch {
      throw failures.STORAGE_ERROR();
    }
    if (series === null) throw failures.NOT_FOUND();
    let loaded: { columns: MarketBarColumns; hit: boolean };
    try {
      loaded = await columnsFor(repository, series);
    } catch {
      throw failures.STORAGE_ERROR();
    }
    const computeStarted = performance.now();
    const startIndex = Math.floor(
      loaded.columns.c.length * input.inSampleFraction
    );
    const common = {
      bars: loaded.columns,
      draws: input.draws,
      metric: input.metric,
      minTrades: input.minTrades,
      mode: input.mode,
      passPercentile: input.passPercentile,
      ...(input.seed === undefined ? {} : { seed: input.seed }),
      startIndex,
    };
    let result: MonkeyTestResult;
    try {
      result =
        input.target.kind === "instantRule"
          ? runInstantRuleMonkeyTest({
              ...common,
              params: {
                costBps: input.costBps,
                rule: input.target.rule,
                stopLossPct: input.target.stopLossPct,
                takeProfitPct: input.target.takeProfitPct,
              },
            })
          : runStrategyMonkeyTest({
              ...common,
              costBps: input.costBps,
              definition: input.target.definition,
              ...(input.target.maxHoldBars === undefined
                ? {}
                : { maxHoldBars: input.target.maxHoldBars }),
              timeframe: input.timeframe,
            });
    } catch (error) {
      if (error instanceof InstantBacktestInputError) {
        throw failures.BAD_REQUEST({ message: error.message });
      }
      throw error;
    }
    const finished = performance.now();
    return {
      result,
      series: toSeriesOutput(series),
      timing: {
        cache: loaded.hit ? ("hit" as const) : ("miss" as const),
        computeMs: finished - computeStarted,
        loadMs: computeStarted - loadStarted,
      },
    };
  });

export const monkeyTestRouter = {
  run: monkeyTestRun,
};
