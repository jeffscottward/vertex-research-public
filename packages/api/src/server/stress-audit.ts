import type {
  MarketBarColumns,
  MarketBarSeries,
  MarketBarsRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { COST_PROFILE_PRESETS } from "../backtest-costs.ts";
import { appContract } from "../contract.ts";
import type { InstantBacktestSeries } from "../contracts/instant-backtest.ts";
import type { StressAuditResult } from "../contracts/stress-audit.ts";
import { InstantBacktestInputError } from "../instant-backtest-engine.ts";
import {
  runInstantRuleStressAudit,
  runStrategyStressAudit,
} from "../quant-lab/quant-stress-audit.ts";
import type { ApiContext } from "./context.ts";
import { columnsFor } from "./instant-backtest.ts";
import { requireOperator } from "./operator-access.ts";

// Automated backtest stress & concentration audit procedure: runs 1.5x/2.0x transaction-cost
// stress, 1-bar entry execution delay stress, and top-5 trade concentration / directional
// symmetry audit over cached stored bars. Research validation only; no order or risk path.

type StressAuditErrorFactories = Readonly<{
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
  failures: StressAuditErrorFactories
): MarketBarsRepository => {
  const repository = context.repositories?.marketBars;
  if (!repository) throw failures.STORAGE_ERROR();
  return repository;
};

const api = implement(appContract).$context<ApiContext>();

const stressAuditRun = api.stressAudit.run
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const failures = errors as unknown as StressAuditErrorFactories;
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
    const costs =
      input.costProfileId === undefined
        ? undefined
        : {
            capital: input.capital,
            profile: COST_PROFILE_PRESETS[input.costProfileId],
          };
    let result: StressAuditResult;
    try {
      result =
        input.target.kind === "instantRule"
          ? runInstantRuleStressAudit({
              bars: loaded.columns,
              minTrades: input.minTrades,
              params: {
                costBps: input.costBps,
                rule: input.target.rule,
                stopLossPct: input.target.stopLossPct,
                takeProfitPct: input.target.takeProfitPct,
                ...(costs === undefined ? {} : { costs }),
              },
              startIndex,
            })
          : runStrategyStressAudit({
              bars: loaded.columns,
              costBps: input.costBps,
              ...(costs === undefined ? {} : { costs }),
              definition: input.target.definition,
              ...(input.target.maxHoldBars === undefined
                ? {}
                : { maxHoldBars: input.target.maxHoldBars }),
              minTrades: input.minTrades,
              startIndex,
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

export const stressAuditRouter = {
  run: stressAuditRun,
};
