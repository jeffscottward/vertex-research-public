// What: pure view-model for the Greek exposure heatmap (strike x expiry) panel: tab
// metadata for GEX / VEX / charm / DEX / Lambda / volume-GEX, diverging color-mix scale,
// mark placement (king, call/put wall, spot and gamma flip dividers), formatting and
// keyboard tab navigation. Pure functions, no React, no I/O.

import {
  GREEK_HEATMAP_METRICS,
  type GreekHeatmapMetric,
  type GreekHeatmapMetricData,
  type GreekHeatmapOutput,
} from "@darkfactory/api";
import {
  type DivergingCellVariant,
  divergingCellBackground,
  GREEK_HEATMAP_PALETTES,
} from "../viz/vertex-viz-tokens.ts";

export type GreekHeatmapTabSpec = Readonly<{
  id: GreekHeatmapMetric;
  label: string;
  fullName: string;
  unitText: string;
  positiveWallLabel: string;
  negativeWallLabel: string;
  positiveBadge: string;
  negativeBadge: string;
}>;

const GREEK_HEATMAP_TAB_BY_ID: Readonly<
  Record<GreekHeatmapMetric, GreekHeatmapTabSpec>
> = {
  charm: {
    fullName: "Charm exposure",
    id: "charm",
    label: "Charm",
    negativeBadge: "Min charm",
    negativeWallLabel: "Most negative charm",
    positiveBadge: "Max charm",
    positiveWallLabel: "Largest positive charm",
    unitText:
      "Estimated dealer charm ($ delta per calendar day as time passes, OI-weighted).",
  },
  dex: {
    fullName: "Delta exposure (DEX)",
    id: "dex",
    label: "DEX",
    negativeBadge: "Min DEX",
    negativeWallLabel: "Most negative DEX",
    positiveBadge: "Max DEX",
    positiveWallLabel: "Largest positive DEX",
    unitText:
      "Net open-interest delta notional ($, holders' side: calls positive, puts negative).",
  },
  gex: {
    fullName: "Gamma exposure (GEX)",
    id: "gex",
    label: "GEX",
    negativeBadge: "Put wall",
    negativeWallLabel: "Put wall (most negative)",
    positiveBadge: "Call wall",
    positiveWallLabel: "Call wall (largest +GEX)",
    unitText:
      "Estimated dealer gamma ($ per 1% move, OI-weighted; dealers long calls, short puts).",
  },
  lambda: {
    fullName: "Lambda elasticity (Λ)",
    id: "lambda",
    label: "Lambda (Λ)",
    negativeBadge: "Max −Λ",
    negativeWallLabel: "Most negative Λ (puts)",
    positiveBadge: "Max +Λ",
    positiveWallLabel: "Largest positive Λ (calls)",
    unitText:
      "OI-premium-weighted net elasticity (% option value move per +1% spot move; calls +, puts −).",
  },
  vex: {
    fullName: "Vanna exposure (VEX)",
    id: "vex",
    label: "VEX",
    negativeBadge: "Min VEX",
    negativeWallLabel: "Most negative VEX",
    positiveBadge: "Max VEX",
    positiveWallLabel: "Largest positive VEX",
    unitText:
      "Estimated dealer vanna ($ delta per +1 IV point, OI-weighted; dealers long calls, short puts).",
  },
  volumeGex: {
    fullName: "Volume-weighted GEX",
    id: "volumeGex",
    label: "Vol-GEX",
    negativeBadge: "Put wall",
    negativeWallLabel: "Vol put wall (most negative)",
    positiveBadge: "Call wall",
    positiveWallLabel: "Vol call wall (largest +GEX)",
    unitText:
      "Estimated gamma ($ per 1% move) weighted by today's session contract volume.",
  },
};

export const GREEK_HEATMAP_TABS: readonly GreekHeatmapTabSpec[] =
  GREEK_HEATMAP_METRICS.map((id) => GREEK_HEATMAP_TAB_BY_ID[id]);

const MINUS = "\u2212";

/**
 * Formats a signed exposure value in compact US dollars (`+$4.2M`, `−$180K`, `$0`),
 * or as elasticity multiple (`+12.4×`, `−8.1×`, `0.0×`) when `metricKey === "lambda"`.
 * The dollar unit is chosen after rounding, so 999,600 reads `+$1.0M`, not `+$1000K`.
 */
export const formatExposure = (
  value: number | null,
  metricKey: GreekHeatmapMetric = "gex"
): string => {
  if (value === null) return "";
  const abs = Math.abs(value);
  if (metricKey === "lambda") {
    if (abs < 0.05) return "0.0\u00d7";
    const sign = value < 0 ? MINUS : "+";
    return `${sign}${abs.toFixed(1)}\u00d7`;
  }
  if (abs < 0.5) return "$0";
  const sign = value < 0 ? MINUS : "+";
  if (abs >= 999_950_000) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 999_500) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 999.5) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
};

/** Full-precision tooltip value for one heatmap cell. */
export const formatExposureFull = (
  value: number,
  metricKey: GreekHeatmapMetric = "gex"
): string => {
  const abs = Math.abs(value);
  const sign = value < 0 ? MINUS : value > 0 ? "+" : "";
  if (metricKey === "lambda") {
    return `${sign}${abs.toFixed(2)}\u00d7 (% per 1% spot)`;
  }
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
};

export const formatStrike = (strike: number): string =>
  Number.isInteger(strike) ? String(strike) : strike.toFixed(2);

export const formatPrice = (price: number): string => `$${price.toFixed(2)}`;

export const formatExpiryShort = (expiry: string): string =>
  new Date(`${expiry}T12:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

export const formatDistancePct = (
  level: number,
  spot: number | null
): string | null => {
  if (spot === null || spot <= 0) return null;
  const pct = ((level - spot) / spot) * 100;
  if (Math.abs(pct) < 0.05) return "at spot";
  const sign = pct < 0 ? MINUS : "+";
  return `${sign}${Math.abs(pct).toFixed(1)}%`;
};

/**
 * Diverging semantic CSS background using Vertex visualization tokens
 * (`--vx-viz-*`) per Greek metric (GEX/Vol-GEX green/purple, VEX cyan/orange,
 * Charm gold/purple, DEX green/red) so contrast holds in light and dark modes.
 */
export const cellBackground = (
  value: number | null,
  maxAbs: number,
  metricKey: GreekHeatmapMetric = "gex",
  variant: DivergingCellVariant = "text"
): string | undefined =>
  divergingCellBackground(
    value,
    maxAbs,
    GREEK_HEATMAP_PALETTES[metricKey],
    variant
  );

export type LevelPosition = "at" | "below" | null;

type HeatmapDivider = Readonly<{
  kind: "spot" | "flip";
  label: string;
  price: number;
}>;

export type HeatmapRowView = Readonly<{
  strike: number;
  values: readonly (number | null)[];
  total: number | null;
  isKing: boolean;
  isCallWall: boolean;
  isPutWall: boolean;
  spotPosition: LevelPosition;
  flipPosition: LevelPosition;
  dividers: readonly HeatmapDivider[];
  barWidthPct: number;
}>;

export type HeatmapGridView = Readonly<{
  metric: GreekHeatmapMetricData;
  tab: GreekHeatmapTabSpec;
  rows: readonly HeatmapRowView[];
  maxAbsCell: number;
  flipLevel: number | null;
  flipLabel: string;
  flipIsReference: boolean;
  kingValue: number | null;
  callWallValue: number | null;
  putWallValue: number | null;
}>;

const LEVEL_EPS = 1e-6;

const levelPosition = (
  level: number | null,
  strike: number,
  nextStrike: number | undefined
): LevelPosition => {
  if (level === null) return null;
  if (Math.abs(level - strike) <= LEVEL_EPS) return "at";
  if (
    nextStrike !== undefined &&
    strike - LEVEL_EPS > level &&
    level > nextStrike + LEVEL_EPS
  )
    return "below";
  return null;
};

export const buildHeatmapGridView = (
  output: GreekHeatmapOutput,
  metricKey: GreekHeatmapMetric
): HeatmapGridView => {
  const metric = output.metrics[metricKey];
  const tab = GREEK_HEATMAP_TAB_BY_ID[metricKey];
  const maxAbsCell = Math.max(
    0,
    ...metric.rows.flatMap((row) =>
      row.values.map((value) => (value === null ? 0 : Math.abs(value)))
    )
  );
  const maxAbsTotal = Math.max(
    1,
    ...metric.rows.map((row) => (row.total === null ? 0 : Math.abs(row.total)))
  );
  const flipIsReference =
    metric.marks.flip === null && output.metrics.gex.marks.flip !== null;
  const flipLevel = metric.marks.flip ?? output.metrics.gex.marks.flip;
  const flipLabel =
    metricKey === "volumeGex" && !flipIsReference
      ? "Vol-GEX flip"
      : flipIsReference
        ? "GEX flip (ref.)"
        : "Gamma flip";

  const totalByStrike = new Map(
    metric.rows.map((row) => [row.strike, row.total] as const)
  );
  const rows: HeatmapRowView[] = metric.rows.map((row, index) => {
    const nextStrike = metric.rows[index + 1]?.strike;
    const spotPosition = levelPosition(output.spot, row.strike, nextStrike);
    const flipPosition = levelPosition(flipLevel, row.strike, nextStrike);
    const dividers: HeatmapDivider[] = [];
    if (output.spot !== null && spotPosition === "below") {
      dividers.push({
        kind: "spot",
        label: `Spot ${formatPrice(output.spot)}`,
        price: output.spot,
      });
    }
    if (flipLevel !== null && flipPosition === "below") {
      dividers.push({
        kind: "flip",
        label: `${flipLabel} ${formatPrice(flipLevel)}`,
        price: flipLevel,
      });
    }
    dividers.sort((a, b) => b.price - a.price);
    return {
      barWidthPct:
        row.total === null ? 0 : (Math.abs(row.total) / maxAbsTotal) * 100,
      dividers,
      flipPosition,
      isCallWall: row.strike === metric.marks.callWall,
      isKing: row.strike === metric.marks.kingStrike,
      isPutWall: row.strike === metric.marks.putWall,
      spotPosition,
      strike: row.strike,
      total: row.total,
      values: row.values,
    };
  });

  return {
    callWallValue:
      metric.marks.callWall === null
        ? null
        : (totalByStrike.get(metric.marks.callWall) ?? null),
    flipIsReference,
    flipLabel,
    flipLevel,
    kingValue:
      metric.marks.kingStrike === null
        ? null
        : (totalByStrike.get(metric.marks.kingStrike) ?? null),
    maxAbsCell,
    metric,
    putWallValue:
      metric.marks.putWall === null
        ? null
        : (totalByStrike.get(metric.marks.putWall) ?? null),
    rows,
    tab,
  };
};

/** Keyboard navigation for WAI-ARIA tablists (Left/Right/Home/End). */
export const nextTabIndex = (
  current: number,
  key: string,
  count: number
): number | null => {
  if (key === "ArrowRight") return (current + 1) % count;
  if (key === "ArrowLeft") return (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
};

export const GREEK_HEATMAP_EXPIRY_SCOPES = [
  "all",
  "0dte",
  "7d",
  "35d",
] as const;
export type GreekHeatmapExpiryScope =
  (typeof GREEK_HEATMAP_EXPIRY_SCOPES)[number];

export const GREEK_HEATMAP_EXPIRY_SCOPE_LABELS: Readonly<
  Record<GreekHeatmapExpiryScope, string>
> = {
  "0dte": "0DTE",
  "7d": "≤7D",
  "35d": "≤35D",
  all: "All",
};

export type FilteredGreekHeatmap = Readonly<{
  data: GreekHeatmapOutput;
  isEmptyScope: boolean;
  scopeNote: string | null;
}>;

const matchesExpiryScope = (
  dte: number,
  scope: Exclude<GreekHeatmapExpiryScope, "all">
): boolean => {
  if (scope === "0dte") return dte === 0;
  if (scope === "7d") return dte <= 7;
  return dte <= 35;
};

const betterScopeTie = (
  candidate: number,
  incumbent: number,
  spot: number | null,
  preferHigher: boolean
): boolean => {
  if (spot !== null) {
    const candDist = Math.abs(candidate - spot);
    const incDist = Math.abs(incumbent - spot);
    if (Math.abs(candDist - incDist) > LEVEL_EPS) return candDist < incDist;
  }
  return preferHigher ? candidate > incumbent : candidate < incumbent;
};

const recomputeScopedMarks = (
  rows: readonly { strike: number; total: number | null }[],
  spot: number | null
): GreekHeatmapMetricData["marks"] => {
  let king: { strike: number; abs: number } | null = null;
  let callWall: { strike: number; val: number } | null = null;
  let putWall: { strike: number; val: number } | null = null;
  for (const row of rows) {
    if (row.total === null || row.total === 0) continue;
    const abs = Math.abs(row.total);
    if (
      king === null ||
      abs > king.abs + LEVEL_EPS ||
      (Math.abs(abs - king.abs) <= LEVEL_EPS &&
        betterScopeTie(row.strike, king.strike, spot, true))
    ) {
      king = { abs, strike: row.strike };
    }
    if (
      row.total > 0 &&
      (callWall === null ||
        row.total > callWall.val + LEVEL_EPS ||
        (Math.abs(row.total - callWall.val) <= LEVEL_EPS &&
          betterScopeTie(row.strike, callWall.strike, spot, true)))
    ) {
      callWall = { strike: row.strike, val: row.total };
    }
    if (
      row.total < 0 &&
      (putWall === null ||
        row.total < putWall.val - LEVEL_EPS ||
        (Math.abs(row.total - putWall.val) <= LEVEL_EPS &&
          betterScopeTie(row.strike, putWall.strike, spot, false)))
    ) {
      putWall = { strike: row.strike, val: row.total };
    }
  }
  return {
    callWall: callWall?.strike ?? null,
    flip: null,
    kingStrike: king?.strike ?? null,
    putWall: putWall?.strike ?? null,
  };
};

const emptyScopedMetric = (message: string): GreekHeatmapMetricData => ({
  expiryTotals: [],
  grandTotal: null,
  marks: { callWall: null, flip: null, kingStrike: null, putWall: null },
  message,
  rows: [],
  status: "empty",
});

const sumDefined = (
  values: readonly (number | null | undefined)[]
): number | null => {
  let sum = 0;
  let hasValue = false;
  for (const v of values) {
    if (typeof v === "number") {
      sum += v;
      hasValue = true;
    }
  }
  return hasValue ? sum : null;
};

const meanDefined = (
  values: readonly (number | null | undefined)[]
): number | null => {
  let sum = 0;
  let count = 0;
  for (const v of values) {
    if (typeof v === "number") {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
};

const scopeMetric = (
  metric: GreekHeatmapMetricData,
  keepIndexes: readonly number[],
  spot: number | null,
  metricKey: GreekHeatmapMetric
): GreekHeatmapMetricData => {
  if (metric.status !== "ok") {
    return {
      ...metric,
      expiryTotals: keepIndexes.map((idx) => metric.expiryTotals[idx] ?? null),
      marks: { ...metric.marks, flip: null },
    };
  }
  const isRatio = metricKey === "lambda";
  // When every returned expiry stays in scope, preserve the server's OI-premium-weighted
  // Lambda totals and marks verbatim instead of replacing them with unweighted averages.
  if (isRatio && keepIndexes.length === metric.expiryTotals.length) {
    return {
      ...metric,
      marks: { ...metric.marks, flip: null },
    };
  }
  const rows = metric.rows.map((row) => {
    const values = keepIndexes.map((idx) => row.values[idx] ?? null);
    return {
      strike: row.strike,
      total: isRatio ? meanDefined(values) : sumDefined(values),
      values,
    };
  });
  const expiryTotals = isRatio
    ? keepIndexes.map((idx) => metric.expiryTotals[idx] ?? null)
    : keepIndexes.map((_, colIdx) =>
        sumDefined(rows.map((row) => row.values[colIdx]))
      );
  const grandTotal = isRatio
    ? meanDefined(expiryTotals)
    : sumDefined(rows.map((row) => row.total));
  return {
    ...metric,
    expiryTotals,
    grandTotal,
    marks: recomputeScopedMarks(rows, spot),
    rows,
  };
};

/**
 * Filters all six Greek heatmap metrics to a cumulative expiration window.
 * `all` returns the server payload verbatim; narrowed scopes clear `marks.flip` across
 * every metric so the reference-flip fallback never shows an all-expiry flip.
 */
export const filterGreekHeatmapByScope = (
  data: GreekHeatmapOutput,
  scope: GreekHeatmapExpiryScope
): FilteredGreekHeatmap => {
  if (scope === "all") {
    return { data, isEmptyScope: false, scopeNote: null };
  }
  const keepIndexes: number[] = [];
  const expiries = data.expiries.filter((exp, index) => {
    const keep = matchesExpiryScope(exp.dte, scope);
    if (keep) keepIndexes.push(index);
    return keep;
  });
  if (keepIndexes.length === 0) {
    const emptyMessage = "No returned expiries fall inside this window.";
    const emptyMetric = emptyScopedMetric(emptyMessage);
    return {
      data: {
        ...data,
        expiries: [],
        metrics: {
          charm: emptyMetric,
          dex: emptyMetric,
          gex: emptyMetric,
          lambda: emptyMetric,
          vex: emptyMetric,
          volumeGex: emptyMetric,
        },
      },
      isEmptyScope: true,
      scopeNote: emptyMessage,
    };
  }
  const scopedMetrics = {
    charm: scopeMetric(data.metrics.charm, keepIndexes, data.spot, "charm"),
    dex: scopeMetric(data.metrics.dex, keepIndexes, data.spot, "dex"),
    gex: scopeMetric(data.metrics.gex, keepIndexes, data.spot, "gex"),
    lambda: scopeMetric(data.metrics.lambda, keepIndexes, data.spot, "lambda"),
    vex: scopeMetric(data.metrics.vex, keepIndexes, data.spot, "vex"),
    volumeGex: scopeMetric(
      data.metrics.volumeGex,
      keepIndexes,
      data.spot,
      "volumeGex"
    ),
  };
  const rowCount = scopedMetrics.gex.rows.length;
  const scopeNote =
    keepIndexes.length === data.expiries.length
      ? `Showing all ${data.expiries.length} returned ${data.expiries.length === 1 ? "expiry" : "expiries"} (same as All); gamma flip is shown on All expiries only.`
      : keepIndexes.length > 1
        ? `Totals and marks cover the ${rowCount} displayed strikes in the selected expiry window (multi-expiry Lambda totals are unweighted averages of kept expiries); gamma flip is shown on All expiries only.`
        : `Totals and marks cover the ${rowCount} displayed strikes in the selected expiry window; gamma flip is shown on All expiries only.`;
  return {
    data: { ...data, expiries, metrics: scopedMetrics },
    isEmptyScope: false,
    scopeNote,
  };
};
