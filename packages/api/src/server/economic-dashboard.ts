import type { MarketDailyColumns } from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  type EconomicDashboardOutput,
  EconomicDashboardOutputSchema,
} from "../contracts/economic-dashboard.ts";
import { addDays } from "../cross-asset-readouts.ts";
import {
  computeEconomicDashboard,
  type RawCalendarEventInput,
  type RawCotEsPoint,
  type RawMacroSeriesInput,
} from "../economic-dashboard.ts";
import {
  ECONOMIC_DASHBOARD_DAILY_MACRO_IDS,
  ECONOMIC_DASHBOARD_DAILY_TICKER_IDS,
  ECONOMIC_DASHBOARD_LONG_MACRO_IDS,
} from "../economic-dashboard-catalog.ts";
import type { DatePoint } from "../economic-dashboard-math.ts";
import type { ApiContext } from "./context.ts";
import { newYorkDate } from "./gex-context.ts";
import { requireOperator } from "./operator-access.ts";

// economicDashboard.get: operator-only read-only U.S. Economic Dashboard computed from stored
// PostgreSQL repositories (`openbb` + `marketDailySeries`) using split-horizon single-pass Map
// grouping to stay well below the Cloudflare Worker 500 ms CPU limit. Research context only.

const LONG_HISTORY_DAYS = 4380; // ~12 years: non-repainting 10Y percentiles across a 2Y chart
const DAILY_FRED_HISTORY_DAYS = 1830; // ~5 years for daily FRED series
const DAILY_TICKER_HISTORY_DAYS = 4380; // ~12 years for weekly 52W-MA sentiment + 5Y/Max SPY

export const ECONOMIC_DASHBOARD_OPENBB_UNCONFIGURED_REASON =
  "Missing: OpenBB macro series storage is not configured." as const;
export const ECONOMIC_DASHBOARD_OPENBB_FAILED_REASON =
  "OpenBB macro series query failed; macro series could not be loaded." as const;
export const ECONOMIC_DASHBOARD_DAILY_UNCONFIGURED_REASON =
  "Missing: daily market series storage is not configured." as const;
export const ECONOMIC_DASHBOARD_DAILY_FAILED_REASON =
  "Daily market series query failed; ETF pricing could not be loaded." as const;

export type EconomicDashboardOptions = Readonly<{
  now?: () => Date;
  readExtraCalendarEvents?: () => Promise<readonly RawCalendarEventInput[]>;
}>;

let economicDashboardOptions: EconomicDashboardOptions = {};

/** Test seam: injects request clock and optional external calendar events. */
export const setEconomicDashboardOptionsForTesting = (
  options: EconomicDashboardOptions | null
): void => {
  economicDashboardOptions = options ?? {};
};

const mondayOfWeek = (date: string): string => {
  const parsed = new Date(`${date}T12:00:00Z`);
  const day = parsed.getUTCDay();
  const offset = day === 0 ? -6 : 1 - day;
  return addDays(date, offset);
};

const columnsToDatePoints = (
  columns: MarketDailyColumns | undefined
): DatePoint[] => {
  if (columns === undefined) return [];
  const out: DatePoint[] = [];
  for (let i = 0; i < columns.dates.length; i += 1) {
    const date = columns.dates[i];
    const value = columns.close[i];
    if (date !== undefined && value !== undefined && Number.isFinite(value)) {
      out.push({ date, value });
    }
  }
  return out;
};

type OpenbbBundleResult = Readonly<{
  calendarEvents: readonly RawCalendarEventInput[];
  cotEs: readonly RawCotEsPoint[];
  error?: string;
  macroSeries: ReadonlyMap<string, RawMacroSeriesInput>;
}>;

type DailyBundleResult = Readonly<{
  dailySeries: ReadonlyMap<string, readonly DatePoint[]>;
  error?: string;
}>;

const loadOpenbbBundleSafe = async (
  context: ApiContext,
  asOf: string
): Promise<OpenbbBundleResult> => {
  const openbb = context.repositories.openbb;
  if (openbb === undefined) {
    return {
      calendarEvents: [],
      cotEs: [],
      error: ECONOMIC_DASHBOARD_OPENBB_UNCONFIGURED_REASON,
      macroSeries: new Map(),
    };
  }
  const longFrom = addDays(asOf, -LONG_HISTORY_DAYS);
  const dailyFredFrom = addDays(asOf, -DAILY_FRED_HISTORY_DAYS);
  const thisMonday = mondayOfWeek(asOf);
  const nextSunday = addDays(thisMonday, 13);

  try {
    const [seriesRows, longPoints, dailyPoints, cotRows, eventRows] =
      await Promise.all([
        openbb.macroSeries([
          ...ECONOMIC_DASHBOARD_LONG_MACRO_IDS,
          ...ECONOMIC_DASHBOARD_DAILY_MACRO_IDS,
        ]),
        openbb.macroPoints(ECONOMIC_DASHBOARD_LONG_MACRO_IDS, longFrom),
        openbb.macroPoints(ECONOMIC_DASHBOARD_DAILY_MACRO_IDS, dailyFredFrom),
        openbb.cot("ES", longFrom),
        openbb.events(thisMonday, nextSunday, null),
      ]);

    const unitById = new Map<string, string | null>();
    for (const s of seriesRows) {
      unitById.set(s.id, s.unit);
    }

    // Single-pass O(N) Map grouping (avoids O(S x P) nested filtering)
    const pointsById = new Map<string, DatePoint[]>();
    const appendPoint = (seriesId: string, date: string, value: number) => {
      if (date > asOf) return;
      let list = pointsById.get(seriesId);
      if (list === undefined) {
        list = [];
        pointsById.set(seriesId, list);
      }
      list.push({ date, value });
    };
    for (const pt of longPoints) appendPoint(pt.seriesId, pt.date, pt.value);
    for (const pt of dailyPoints) appendPoint(pt.seriesId, pt.date, pt.value);

    const macroSeries = new Map<string, RawMacroSeriesInput>();
    for (const [id, pts] of pointsById.entries()) {
      macroSeries.set(id, { points: pts, unit: unitById.get(id) ?? null });
    }

    // Group CFTC ES Asset Manager net long rows by reportDate
    const cotByDate = new Map<
      string,
      { long: number | null; oi: number | null; short: number | null }
    >();
    for (const row of cotRows) {
      if (row.category !== "asset_manager") continue;
      cotByDate.set(row.reportDate, {
        long: row.long,
        oi: row.openInterest,
        short: row.short,
      });
    }
    const cotEs: RawCotEsPoint[] = [...cotByDate.entries()].map(
      ([reportDate, v]) => ({
        assetManagerLong: v.long,
        assetManagerShort: v.short,
        openInterest: v.oi,
        reportDate,
      })
    );

    const calendarEvents: RawCalendarEventInput[] = eventRows.map((ev) => ({
      date: ev.date,
      name: ev.title,
      source: ev.source,
      time: ev.time,
    }));

    return { calendarEvents, cotEs, macroSeries };
  } catch {
    return {
      calendarEvents: [],
      cotEs: [],
      error: ECONOMIC_DASHBOARD_OPENBB_FAILED_REASON,
      macroSeries: new Map(),
    };
  }
};

const loadDailyBundleSafe = async (
  context: ApiContext,
  asOf: string
): Promise<DailyBundleResult> => {
  const repo = context.repositories.marketDailySeries;
  if (repo === undefined) {
    return {
      dailySeries: new Map(),
      error: ECONOMIC_DASHBOARD_DAILY_UNCONFIGURED_REASON,
    };
  }
  const from = addDays(asOf, -DAILY_TICKER_HISTORY_DAYS);
  try {
    const loaded = await repo.loadSeries(ECONOMIC_DASHBOARD_DAILY_TICKER_IDS, {
      from,
      to: asOf,
    });
    const dailySeries = new Map<string, readonly DatePoint[]>();
    for (const id of ECONOMIC_DASHBOARD_DAILY_TICKER_IDS) {
      const pts = columnsToDatePoints(loaded.get(id));
      if (pts.length > 0) dailySeries.set(id, pts);
    }
    return { dailySeries };
  } catch {
    return {
      dailySeries: new Map(),
      error: ECONOMIC_DASHBOARD_DAILY_FAILED_REASON,
    };
  }
};

const loadExtraEventsSafe = async (): Promise<
  readonly RawCalendarEventInput[]
> => {
  const reader = economicDashboardOptions.readExtraCalendarEvents;
  if (reader === undefined) return [];
  try {
    return await reader();
  } catch {
    return [];
  }
};

const api = implement(appContract).$context<ApiContext>();

const get = api.economicDashboard.get
  .use(requireOperator)
  .handler(async ({ context }): Promise<EconomicDashboardOutput> => {
    const now = (economicDashboardOptions.now ?? (() => new Date()))();
    const asOf = newYorkDate(now);

    const [openbb, daily, extraEvents] = await Promise.all([
      loadOpenbbBundleSafe(context, asOf),
      loadDailyBundleSafe(context, asOf),
      loadExtraEventsSafe(),
    ]);

    return EconomicDashboardOutputSchema.parse(
      computeEconomicDashboard({
        asOf,
        calendarEvents: [...openbb.calendarEvents, ...extraEvents],
        cotEs: openbb.cotEs,
        dailySeries: daily.dailySeries,
        generatedAt: now.toISOString(),
        macroSeries: openbb.macroSeries,
        marketDailyError: daily.error,
        openbbError: openbb.error,
      })
    );
  });

export const economicDashboardRouter = { get };
