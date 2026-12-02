// What: Pure view-model for O26 Flow sentiment semicircular dial gauge.
// Computes bullish share of directional options premium, 3-zone arc geometry (red/gray/green),
// needle tip coordinates, and tone/label matching mocks/O26.svg. Research only.

import { formatCompactUsd } from "./chart-palette.ts";

export const GAUGE_WIDTH = 280;
export const GAUGE_HEIGHT = 166;
export const GAUGE_CX = 140;
export const GAUGE_CY = 120;
const GAUGE_RADIUS = 76;
const NEEDLE_LENGTH = 64;

export type FlowSentimentTone = "bullish" | "bearish" | "neutral";

export type FlowSentimentGaugeModel = Readonly<{
  bearishLabel: string;
  bearishPct: number;
  bullishLabel: string;
  bullishPct: number;
  headline: string;
  needleX: number;
  needleY: number;
  tone: FlowSentimentTone;
}>;

const polarPoint = (
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number
): Readonly<{ x: number; y: number }> => {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: Number((cx + radius * Math.cos(rad)).toFixed(1)),
    y: Number((cy - radius * Math.sin(rad)).toFixed(1)),
  };
};

const arcPath = (startDeg: number, endDeg: number): string => {
  const start = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_RADIUS, startDeg);
  const end = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_RADIUS, endDeg);
  return `M${start.x},${start.y} A${GAUGE_RADIUS},${GAUGE_RADIUS} 0 0 1 ${end.x},${end.y}`;
};

export const GAUGE_ARCS = Object.freeze({
  bearish: arcPath(180, 120),
  bullish: arcPath(60, 0),
  neutral: arcPath(120, 60),
});

export const toFlowSentimentGaugeModel = (
  bullishPremium: number,
  bearishPremium: number
): FlowSentimentGaugeModel | null => {
  const safeBull =
    Number.isFinite(bullishPremium) && bullishPremium > 0 ? bullishPremium : 0;
  const safeBear =
    Number.isFinite(bearishPremium) && bearishPremium > 0 ? bearishPremium : 0;
  const total = safeBull + safeBear;
  if (total <= 0) return null;

  const bullishShare = safeBull / total;
  const bullishPct = Math.round(bullishShare * 100);
  const bearishPct = 100 - bullishPct;
  const angleDeg = 180 * (1 - bullishShare);
  const tip = polarPoint(GAUGE_CX, GAUGE_CY, NEEDLE_LENGTH, angleDeg);

  let tone: FlowSentimentTone = "neutral";
  let headline = `${bullishPct}% bullish · balanced`;
  if (bullishPct >= 55) {
    tone = "bullish";
    headline = `${bullishPct}% bullish premium`;
  } else if (bullishPct <= 45) {
    tone = "bearish";
    headline = `${bearishPct}% bearish premium`;
  }

  return {
    bearishLabel: formatCompactUsd(safeBear),
    bearishPct,
    bullishLabel: formatCompactUsd(safeBull),
    bullishPct,
    headline,
    needleX: tip.x,
    needleY: tip.y,
    tone,
  };
};
