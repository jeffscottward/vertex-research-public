import { InstantBacktestInputError } from "../instant-backtest-engine.ts";
import {
  type SectorQuadrantFilter,
  type StrategyRefusal,
  type StrategySeriesReader,
  type StrategyServerSupport,
  serverStrategyRefusal,
} from "../strategy-dsl.ts";

export type SectorQuadrantPoint = Readonly<{
  /** YYYY-MM-DD of the period close. */
  date: string;
  quadrant: SectorQuadrantFilter["quadrants"][number];
}>;

/** Series by `${sector}:${timeframe}` (for example "XLK:weekly"), sorted by date ascending. */
export type SectorQuadrantSeries = Readonly<
  Record<string, readonly SectorQuadrantPoint[]>
>;

/** A definition has a sector filter, but its series was not given. */
export class SectorQuadrantDataError extends InstantBacktestInputError {
  constructor(sector: string, timeframe: string) {
    super(
      `Sector quadrant series for ${sector} (${timeframe}) was not loaded; check the sector or reload the data`
    );
    this.name = "SectorQuadrantDataError";
  }
}

export const sectorQuadrantKey = (filter: SectorQuadrantFilter): string =>
  `${filter.sector}:${filter.timeframe}`;

/**
 * Daily values of external series (STRATEGY_SERIES_IDS): series id → YYYY-MM-DD date → value (the
 * close). Values that are not finite count as missing.
 */
export type StrategySeriesContext = Readonly<
  Record<string, Readonly<Record<string, number>>>
>;

/** What the ivRank, vixTermStructure, volRegime and series filters and series expressions read. */
export type StrategySeriesInput = Readonly<{
  /**
   * Trading dates (YYYY-MM-DD, ascending, no repeats) to align every series on before reading it at
   * the bar dates, so the carry counts calendar dates rather than bars (for example month-end bars).
   * Every bar date must be in it. Without it the series align on the bar dates.
   */
  calendar?: readonly string[];
  context: StrategySeriesContext;
  /**
   * Traded symbol; ivRank reads its implied-volatility index (STRATEGY_IV_INDEX) and the relative
   * refs $tr, $iv and $future resolve with it (resolveStrategySeries).
   */
  symbol?: string;
}>;

/** A definition has a filter on a series that was not given. */
export class StrategySeriesDataError extends InstantBacktestInputError {
  constructor(series: string) {
    super(
      `Series ${series} was not loaded; check the symbol or reload the data`
    );
    this.name = "StrategySeriesDataError";
  }
}

/** An engine refuses the definition: `code` is STRATEGY_OPTIONS_UNSUPPORTED or STRATEGY_SERIES_FILTERS_UNSUPPORTED. */
export class StrategyUnsupportedError extends InstantBacktestInputError {
  readonly code: StrategyRefusal["code"];
  constructor(refusal: StrategyRefusal) {
    super(refusal.message);
    this.name = "StrategyUnsupportedError";
    this.code = refusal.code;
  }
}

/**
 * Throws StrategyUnsupportedError when a server path cannot run the definition or filters (on
 * `timeframe`, when given) with what it loads (`support`, see serverStrategyRefusal). Research
 * runners call compileStrategy instead.
 */
export const assertServerRunnable = (
  definition: StrategySeriesReader,
  timeframe?: string,
  support?: StrategyServerSupport
): void => {
  const refusal = serverStrategyRefusal(definition, timeframe, support);
  if (refusal !== undefined) throw new StrategyUnsupportedError(refusal);
};

/**
 * Most trading days (distinct bar dates) a series value is carried past its date, as in the
 * research loader (qc_ports data.align). Older values are missing.
 */
export const STRATEGY_SERIES_MAX_FILL_DAYS = 5;
