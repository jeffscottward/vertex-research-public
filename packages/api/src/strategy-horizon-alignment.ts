import {
  classifyStrategyHorizon,
  type HorizonAlignmentSummary,
  type PriceDriverId,
} from "@darkfactory/shared/horizon-drivers";

import type {
  StrategyCondition,
  StrategyDefinition,
  StrategyExpr,
  StrategyFilter,
} from "./strategy-dsl.ts";

// Evaluates how a validated Strategy DSL definition aligns its signal drivers with its holding
// horizon and defined-risk option DTE configuration. Pure read-only research metadata: never alters
// StrategyOptionsSchema bounds, backtest execution, orders or risk caps.

const addDriver = (drivers: PriceDriverId[], driver: PriceDriverId): void => {
  if (!drivers.includes(driver)) drivers.push(driver);
};

const driverForLookback = (length: number): PriceDriverId => {
  if (length <= 15) return "market_sentiment";
  if (length <= 65) return "macroeconomics";
  if (length <= 150) return "earnings_guidance";
  return "growth_valuation";
};

const collectExprDrivers = (
  expr: StrategyExpr,
  drivers: PriceDriverId[]
): void => {
  if (expr.type === "math") {
    collectExprDrivers(expr.left, drivers);
    collectExprDrivers(expr.right, drivers);
    return;
  }
  if (expr.type === "const" || expr.type === "price") return;
  if (expr.type === "series" || expr.type === "seasonal") {
    addDriver(drivers, "macroeconomics");
    return;
  }
  if (expr.type === "change") {
    addDriver(drivers, driverForLookback(expr.length));
    collectExprDrivers(expr.of, drivers);
    return;
  }
  if (expr.type === "returnStdev" || expr.type === "regression") {
    addDriver(drivers, driverForLookback(expr.length));
    return;
  }
  if (
    "timeframe" in expr &&
    (expr.timeframe === "5m" || expr.timeframe === "15m")
  ) {
    addDriver(drivers, "news_headlines");
    return;
  }
  if (expr.name === "vwap" || expr.name === "sessionReturn") {
    addDriver(drivers, "news_headlines");
    return;
  }
  if (expr.name === "noiseBand" || expr.name === "rvol") {
    addDriver(drivers, "news_headlines");
    return;
  }
  if (expr.name === "rsi" || expr.name === "zscore") {
    addDriver(drivers, "market_sentiment");
    return;
  }
  if (expr.name === "realizedVol") {
    addDriver(drivers, "macroeconomics");
    return;
  }
  addDriver(drivers, driverForLookback(expr.length));
};

const collectConditionDrivers = (
  conditions: readonly StrategyCondition[],
  drivers: PriceDriverId[]
): void => {
  for (const condition of conditions) {
    collectExprDrivers(condition.left, drivers);
    collectExprDrivers(condition.right, drivers);
  }
};

const collectFilterDrivers = (
  filters: readonly StrategyFilter[] | undefined,
  drivers: PriceDriverId[]
): void => {
  if (filters === undefined) return;
  for (const filter of filters) {
    if (filter.type === "calendarWindow") {
      addDriver(drivers, "market_sentiment");
    } else {
      addDriver(drivers, "macroeconomics");
    }
  }
};

export const evaluateStrategyDefinitionHorizonAlignment = (
  definition: StrategyDefinition
): HorizonAlignmentSummary => {
  const drivers: PriceDriverId[] = [];
  if (definition.intraday !== undefined) {
    addDriver(drivers, "news_headlines");
  }
  collectConditionDrivers(definition.entry.all, drivers);
  if (definition.entry.any !== undefined) {
    collectConditionDrivers(definition.entry.any, drivers);
  }
  collectConditionDrivers(definition.exit.any, drivers);
  collectFilterDrivers(definition.filters, drivers);

  for (const leg of definition.portfolio?.legs ?? []) {
    collectConditionDrivers(leg.entry.all, drivers);
    if (leg.exit !== undefined) {
      collectConditionDrivers(leg.exit.any, drivers);
    }
    collectFilterDrivers(leg.filters, drivers);
  }

  return classifyStrategyHorizon({
    declaredDrivers: drivers,
    description: definition.description,
    dteTarget: definition.options?.dte.target ?? null,
    name: definition.name,
    timeframe: definition.intraday === undefined ? "1d" : "5m",
  });
};
