// What: pure view-model for the GEX Strike Profile panel (Call GEX, Put GEX, Net GEX bars,
// hedged dealer regime banner, +/-1σ expected move bounds, and per-strike detail metrics).
// Pure functions, no React, no I/O. Research only; never a trade signal.

import type { ExposureSection, GexContext } from "@darkfactory/api";

import {
  formatDistancePct,
  formatExposure,
  formatPrice,
  formatStrike,
} from "../options-heatmap/view-model.ts";

export const GEX_PROFILE_MODES = ["net", "split", "call", "put"] as const;
export type GexProfileMode = (typeof GEX_PROFILE_MODES)[number];

export const GEX_PROFILE_MODE_LABELS: Readonly<Record<GexProfileMode, string>> =
  {
    call: "Call GEX",
    net: "Net GEX",
    put: "Put GEX",
    split: "Call vs Put",
  };

export type GexRegimeTone = "neutral" | "positive" | "negative";

export type GexRegimeBanner = Readonly<{
  headline: string;
  tone: GexRegimeTone;
  flipNote: string | null;
  expectedMoveNote: string | null;
  expectedMoveHigh: number | null;
  expectedMoveLow: number | null;
}>;

export type GexStrikeBadgeKind =
  | "spot"
  | "flip"
  | "call-wall"
  | "put-wall"
  | "king"
  | "em-high"
  | "em-low";

export type GexStrikeBadge = Readonly<{
  kind: GexStrikeBadgeKind;
  label: string;
}>;

export type GexStrikeRowView = Readonly<{
  strike: number;
  strikeLabel: string;
  callOpenInterest: number;
  putOpenInterest: number;
  gex: number | null;
  callGex: number | null;
  putGex: number | null;
  shareOfGrossGammaPct: number | null;
  shareLabel: string;
  distanceLabel: string | null;
  netBarPct: number;
  callBarPct: number;
  putBarPct: number;
  badges: readonly GexStrikeBadge[];
}>;

export type GexStrikeProfileView = Readonly<{
  banner: GexRegimeBanner;
  mode: GexProfileMode;
  totalGexLabel: string;
  totalCallGexLabel: string;
  totalPutGexLabel: string;
  rows: readonly GexStrikeRowView[];
  hasPricedRows: boolean;
}>;

const REGIME_HEADLINES: Readonly<Record<GexContext["regime"], string>> = {
  negative:
    "Negative GEX — dealer hedging tends to amplify moves (estimate, not a trend promise)",
  no_data: "No GEX estimate (missing spot or option-chain IV)",
  positive:
    "Positive GEX — dealer hedging tends to dampen moves (estimate, not a range promise)",
  zero: "Net GEX is exactly $0",
};

const REGIME_TONES: Readonly<Record<GexContext["regime"], GexRegimeTone>> = {
  negative: "negative",
  no_data: "neutral",
  positive: "positive",
  zero: "neutral",
};

const NOT_COMPUTED = "not computed";

const formatNullableExposure = (value: number | null): string =>
  value === null ? NOT_COMPUTED : formatExposure(value);

const nearestStrike = (
  strikes: readonly { strike: number }[],
  target: number | null
): number | null => {
  const first = strikes[0];
  if (target === null || first === undefined) return null;
  let best = first.strike;
  let bestDist = Math.abs(best - target);
  for (const row of strikes) {
    const dist = Math.abs(row.strike - target);
    if (dist < bestDist) {
      best = row.strike;
      bestDist = dist;
    }
  }
  return best;
};

export const buildGexRegimeBanner = (
  context: GexContext,
  spot: number | null
): GexRegimeBanner => {
  const { flip, dailyMove } = context.levels;
  let flipNote: string | null = null;
  if (spot !== null && spot > 0 && flip !== null) {
    const threshold =
      dailyMove !== null && dailyMove > 0 ? 0.25 * dailyMove : spot * 0.0025;
    const diff = spot - flip;
    const relation =
      Math.abs(diff) <= threshold ? "near" : diff > 0 ? "above" : "below";
    flipNote = `Spot is ${relation} Gamma flip (${formatPrice(flip)})`;
  }
  const hasEm =
    spot !== null && spot > 0 && dailyMove !== null && dailyMove > 0;
  const expectedMoveHigh = hasEm ? spot + dailyMove : null;
  const expectedMoveLow = hasEm ? spot - dailyMove : null;
  const expectedMoveNote =
    expectedMoveHigh !== null && expectedMoveLow !== null
      ? `±1σ daily expected move: ${formatPrice(expectedMoveLow)} – ${formatPrice(expectedMoveHigh)}`
      : null;

  return {
    expectedMoveHigh,
    expectedMoveLow,
    expectedMoveNote,
    flipNote,
    headline: REGIME_HEADLINES[context.regime],
    tone: REGIME_TONES[context.regime],
  };
};

const scaleForMode = (
  strikes: ExposureSection["strikes"],
  mode: GexProfileMode
): number => {
  let maxAbs = 0;
  for (const row of strikes) {
    if (mode === "net") {
      maxAbs = Math.max(maxAbs, Math.abs(row.gex ?? 0));
    } else if (mode === "call") {
      maxAbs = Math.max(maxAbs, Math.abs(row.callGex ?? 0));
    } else if (mode === "put") {
      maxAbs = Math.max(maxAbs, Math.abs(row.putGex ?? 0));
    } else {
      maxAbs = Math.max(
        maxAbs,
        Math.abs(row.callGex ?? 0),
        Math.abs(row.putGex ?? 0)
      );
    }
  }
  return maxAbs > 0 ? maxAbs : 1;
};

export const buildGexStrikeProfileView = (
  section: ExposureSection,
  context: GexContext,
  spot: number | null,
  mode: GexProfileMode
): GexStrikeProfileView => {
  const banner = buildGexRegimeBanner(context, spot);
  const descending = [...section.strikes].sort((a, b) => b.strike - a.strike);
  const spotRow = nearestStrike(descending, spot);
  const flipRow = nearestStrike(descending, context.levels.flip);
  const emHighRow = nearestStrike(descending, banner.expectedMoveHigh);
  const emLowRow = nearestStrike(descending, banner.expectedMoveLow);
  const maxAbs = scaleForMode(descending, mode);

  const rows: GexStrikeRowView[] = descending.map((row) => {
    const badges: GexStrikeBadge[] = [];
    if (row.strike === spotRow) badges.push({ kind: "spot", label: "Spot" });
    if (row.strike === context.levels.kingNode) {
      badges.push({ kind: "king", label: "King" });
    }
    if (row.strike === context.levels.callWall) {
      badges.push({ kind: "call-wall", label: "Call wall" });
    }
    if (row.strike === context.levels.putWall) {
      badges.push({ kind: "put-wall", label: "Put wall" });
    }
    if (row.strike === flipRow) badges.push({ kind: "flip", label: "Flip" });
    if (row.strike === emHighRow) {
      badges.push({ kind: "em-high", label: "+1σ EM" });
    }
    if (row.strike === emLowRow) {
      badges.push({ kind: "em-low", label: "−1σ EM" });
    }

    return {
      badges,
      callBarPct: (Math.abs(row.callGex ?? 0) / maxAbs) * 100,
      callGex: row.callGex,
      callOpenInterest: row.callOpenInterest,
      distanceLabel: formatDistancePct(row.strike, spot),
      gex: row.gex,
      netBarPct: (Math.abs(row.gex ?? 0) / maxAbs) * 100,
      putBarPct: (Math.abs(row.putGex ?? 0) / maxAbs) * 100,
      putGex: row.putGex,
      putOpenInterest: row.putOpenInterest,
      shareLabel:
        row.shareOfGrossGammaPct === null
          ? NOT_COMPUTED
          : `${row.shareOfGrossGammaPct.toFixed(1)}%`,
      shareOfGrossGammaPct: row.shareOfGrossGammaPct,
      strike: row.strike,
      strikeLabel: formatStrike(row.strike),
    };
  });

  return {
    banner,
    hasPricedRows: rows.some((row) => row.gex !== null),
    mode,
    rows,
    totalCallGexLabel: formatNullableExposure(section.totalCallGex),
    totalGexLabel: formatNullableExposure(section.totalGex),
    totalPutGexLabel: formatNullableExposure(section.totalPutGex),
  };
};
