// What: US Treasury yield-curve rows for the Quant lab from the stored OpenBB fed-rates series (latest point, the point about a year earlier, the change), plus the 2s10s and 3m10y spreads.
// Used by: apps/web/src/components/portal/quant-lab-yield-curve.tsx.
// See: docs/vertex-rebuild/openbb.md (fed-rates job, macro_points UST*); docs/vertex-rebuild/londonstrategicedge-tools.md (LSE tool "Government Yields").
import {
  computeYieldCurveTiming,
  type OpenbbMacroOutput,
  type YieldCurveTiming,
} from "@darkfactory/api";

/** Tenors in curve order with the macro_points series id of each. */
const TREASURY_TENORS = Object.freeze([
  ["1M", "UST1M"],
  ["3M", "UST3M"],
  ["6M", "UST6M"],
  ["1Y", "UST1Y"],
  ["2Y", "UST2Y"],
  ["5Y", "UST5Y"],
  ["10Y", "UST10Y"],
  ["30Y", "UST30Y"],
] as const);

export const TREASURY_SERIES_IDS: readonly string[] = TREASURY_TENORS.map(
  ([, id]) => id
);

/** Days of history the curve asks for: a year back plus a margin for holidays. */
export const YIELD_CURVE_HISTORY_DAYS = 380;

export type YieldCurveRow = Readonly<{
  tenor: string;
  /** Percent, as stored. */
  latest: number;
  latestDate: string;
  /** Last point on or before latestDate minus 365 days; null without that history. */
  yearAgo: number | null;
  change: number | null;
}>;

export type YieldCurveView = Readonly<{
  rows: readonly YieldCurveRow[];
  /** 10Y minus 2Y and 10Y minus 3M, in percentage points; null when a tenor is missing. */
  spread2s10s: number | null;
  spread3m10y: number | null;
  /** True when either spread is below 0. */
  inverted: boolean;
  /** Inversion and un-inversion timing computed over aligned tenor dates in the loaded window. */
  timing2s10s: YieldCurveTiming;
  timing3m10y: YieldCurveTiming;
}>;

const yearBefore = (date: string): string => {
  const at = new Date(`${date}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() - 365);
  return at.toISOString().slice(0, 10);
};

const alignedSpreadPoints = (
  longPoints: readonly Readonly<{ date: string; value: number }>[],
  shortPoints: readonly Readonly<{ date: string; value: number }>[]
): Readonly<{ date: string; value: number }>[] => {
  const shortByDate = new Map(shortPoints.map((p) => [p.date, p.value]));
  const out: { date: string; value: number }[] = [];
  for (const point of longPoints) {
    const near = shortByDate.get(point.date);
    if (near !== undefined) {
      out.push({ date: point.date, value: point.value - near });
    }
  }
  return out;
};

export const yieldCurveView = (
  series: OpenbbMacroOutput["series"],
  asOf?: string
): YieldCurveView => {
  const byId = new Map(series.map((s) => [s.id, s.points]));
  const rows = TREASURY_TENORS.flatMap(([tenor, id]): YieldCurveRow[] => {
    const points = byId.get(id) ?? [];
    const last = points.at(-1);
    if (last === undefined) return [];
    const cutoff = yearBefore(last.date);
    const earlier = points.filter((p) => p.date <= cutoff).at(-1);
    return [
      {
        change: earlier === undefined ? null : last.value - earlier.value,
        latest: last.value,
        latestDate: last.date,
        tenor,
        yearAgo: earlier === undefined ? null : earlier.value,
      },
    ];
  });
  const latest = (tenor: string) => rows.find((r) => r.tenor === tenor)?.latest;
  const spread = (short: string): number | null => {
    const long = latest("10Y");
    const near = latest(short);
    return long === undefined || near === undefined ? null : long - near;
  };
  const spread2s10s = spread("2Y");
  const spread3m10y = spread("3M");
  const effectiveAsOf =
    asOf ?? [...rows.map((r) => r.latestDate)].sort().at(-1) ?? "9999-12-31";
  const ust10y = byId.get("UST10Y") ?? [];
  const timing2s10s = computeYieldCurveTiming(
    alignedSpreadPoints(ust10y, byId.get("UST2Y") ?? []),
    effectiveAsOf
  );
  const timing3m10y = computeYieldCurveTiming(
    alignedSpreadPoints(ust10y, byId.get("UST3M") ?? []),
    effectiveAsOf
  );
  return {
    inverted: [spread2s10s, spread3m10y].some((s) => s !== null && s < 0),
    rows,
    spread2s10s,
    spread3m10y,
    timing2s10s,
    timing3m10y,
  };
};
