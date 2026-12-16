import type { MarketDailyColumns } from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  type MacroReentryOutput,
  MacroReentryOutputSchema,
} from "../contracts/macro-reentry.ts";
import { addDays } from "../cross-asset-readouts.ts";
import {
  computeMacroReentryChecklist,
  MACRO_REENTRY_DAILY_FAILED_REASON,
  MACRO_REENTRY_DAILY_UNCONFIGURED_REASON,
  MACRO_REENTRY_OPENBB_FAILED_REASON,
  MACRO_REENTRY_OPENBB_UNCONFIGURED_REASON,
  type MacroReentryHyOasInput,
} from "../macro-reentry.ts";
import type { ApiContext } from "./context.ts";
import { newYorkDate } from "./gex-context.ts";
import { readOpenbbMacro } from "./openbb.ts";
import { requireOperator } from "./operator-access.ts";

// macroReentry.get: weekly broad macro re-entry checklist (DXY, HY_OAS, KRE vs SPY) from stored
// PostgreSQL repositories with strict per-repository fault isolation. Research context only.

const DAILY_SERIES_IDS = ["DXY", "KRE", "SPY"] as const;
const HY_OAS_SERIES_ID = "HY_OAS" as const;
const LOOKBACK_WINDOW_DAYS = 90;

export type MacroReentryOptions = Readonly<{ now?: () => Date }>;

let macroReentryOptions: MacroReentryOptions = {};

/** Test seam: injects the request clock. */
export const setMacroReentryOptionsForTesting = (
  options: MacroReentryOptions | null
): void => {
  macroReentryOptions = options ?? {};
};

type DailyReadResult = Readonly<{
  error?: string;
  latestDates: ReadonlyMap<string, string>;
  series: ReadonlyMap<string, MarketDailyColumns>;
}>;

type HyOasReadResult = Readonly<{
  error?: string;
  hyOas?: MacroReentryHyOasInput;
}>;

const loadDailySeriesSafe = async (
  context: ApiContext,
  from: string,
  asOf: string
): Promise<DailyReadResult> => {
  const repo = context.repositories.marketDailySeries;
  if (repo === undefined) {
    return {
      error: MACRO_REENTRY_DAILY_UNCONFIGURED_REASON,
      latestDates: new Map(),
      series: new Map(),
    };
  }
  try {
    const series = await repo.loadSeries(DAILY_SERIES_IDS, { from, to: asOf });
    const emptyIds = DAILY_SERIES_IDS.filter(
      (id) => (series.get(id)?.dates.length ?? 0) === 0
    );
    const latestDates = new Map<string, string>();
    if (emptyIds.length > 0) {
      const latest = await repo.latestPoints(emptyIds);
      for (const point of latest) {
        latestDates.set(point.id, point.lastDate);
      }
    }
    return { latestDates, series };
  } catch {
    return {
      error: MACRO_REENTRY_DAILY_FAILED_REASON,
      latestDates: new Map(),
      series: new Map(),
    };
  }
};

const loadHyOasSafe = async (
  context: ApiContext,
  from: string,
  now: Date
): Promise<HyOasReadResult> => {
  const openbb = context.repositories.openbb;
  if (openbb === undefined) {
    return { error: MACRO_REENTRY_OPENBB_UNCONFIGURED_REASON };
  }
  try {
    const macro = await readOpenbbMacro(openbb, [HY_OAS_SERIES_ID], from, now);
    const row = macro.series.find((item) => item.id === HY_OAS_SERIES_ID);
    if (row === undefined) return {};
    return {
      hyOas: {
        lastDate: row.lastDate,
        points: row.points,
        unit: row.unit,
      },
    };
  } catch {
    return { error: MACRO_REENTRY_OPENBB_FAILED_REASON };
  }
};

const api = implement(appContract).$context<ApiContext>();

const get = api.macroReentry.get
  .use(requireOperator)
  .handler(async ({ context }): Promise<MacroReentryOutput> => {
    const now = (macroReentryOptions.now ?? (() => new Date()))();
    const asOf = newYorkDate(now);
    const from = addDays(asOf, -LOOKBACK_WINDOW_DAYS);

    const [daily, hy] = await Promise.all([
      loadDailySeriesSafe(context, from, asOf),
      loadHyOasSafe(context, from, now),
    ]);

    return MacroReentryOutputSchema.parse(
      computeMacroReentryChecklist({
        asOf,
        dxy: daily.series.get("DXY"),
        dxyLatestDate: daily.latestDates.get("DXY") ?? null,
        generatedAt: now.toISOString(),
        hyOas: hy.hyOas,
        hyOasError: hy.error,
        kre: daily.series.get("KRE"),
        kreLatestDate: daily.latestDates.get("KRE") ?? null,
        marketSeriesError: daily.error,
        spy: daily.series.get("SPY"),
        spyLatestDate: daily.latestDates.get("SPY") ?? null,
      })
    );
  });

export const macroReentryRouter = { get };
