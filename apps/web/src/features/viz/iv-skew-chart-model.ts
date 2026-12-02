// What: Pure view-model for O18 IV skew / smile curve.
// Plots per-expiry implied volatility in strike order from far-OTM puts (-10D) through
// near-ATM puts (-40D), ATM (from termStructure when present), near-ATM calls (+40D), to
// far-OTM calls (+10D), matching mocks/O18.svg. Research only.

import type { VolatilitySection } from "@darkfactory/api";

type SkewPoint = VolatilitySection["skew"][number];
type TermStructurePoint = VolatilitySection["termStructure"][number];

export const IV_SKEW_WIDTH = 560;
export const IV_SKEW_HEIGHT = 220;
const PAD_LEFT = 54;
const PAD_RIGHT = 22;
const PAD_TOP = 26;
const PAD_BOTTOM = 38;
const PLOT_LEFT = PAD_LEFT;
const PLOT_RIGHT = IV_SKEW_WIDTH - PAD_RIGHT;
const PLOT_TOP = PAD_TOP;
const PLOT_BOTTOM = IV_SKEW_HEIGHT - PAD_BOTTOM;
const PLOT_W = PLOT_RIGHT - PLOT_LEFT;
const PLOT_H = PLOT_BOTTOM - PLOT_TOP;
const AXIS_MIN = -50;
const AXIS_MAX = 50;
const MAX_EXPIRIES = 6;

export type IvSkewCurvePoint = Readonly<{
  delta: number;
  isAtm: boolean;
  iv: number;
  ivLabel: string;
  label: string;
  x: number;
  y: number;
}>;

export type IvSkewTick = Readonly<{
  label: string;
  position: number;
}>;

export type IvSkewChartModel = Readonly<{
  atmIvLabel: string | null;
  atmX: number;
  call25IvLabel: string | null;
  dte: number | null;
  expiries: readonly string[];
  expiry: string;
  plotBottom: number;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  points: readonly IvSkewCurvePoint[];
  polyline: string;
  put25IvLabel: string | null;
  skewSpreadLabel: string | null;
  xTicks: readonly IvSkewTick[];
  yTicks: readonly IvSkewTick[];
}>;

const formatIvPct = (iv: number): string => `${(iv * 100).toFixed(1)}%`;

// Strike-ordered signed distance from ATM: far-OTM -10D puts sit at -40, near-ATM -40D puts
// at -10, ATM at 0, near-ATM +40D calls at +10, and far-OTM +10D calls at +40.
const axisForDelta = (delta: number, isAtm: boolean): number => {
  if (isAtm) return 0;
  return delta < 0 ? -(50 + delta) : 50 - delta;
};

const xForAxis = (axis: number): number => {
  const clamped = Math.min(Math.max(axis, AXIS_MIN), AXIS_MAX);
  return PLOT_LEFT + ((clamped - AXIS_MIN) / (AXIS_MAX - AXIS_MIN)) * PLOT_W;
};

const deltaLabel = (delta: number, isAtm: boolean): string => {
  if (isAtm) return "ATM";
  return delta > 0 ? `+${delta}Δ` : `${delta}Δ`;
};

export const listSkewExpiries = (
  skew: readonly SkewPoint[],
  termStructure: readonly TermStructurePoint[]
): readonly string[] => {
  const counts = new Map<string, number>();
  for (const point of skew) {
    if (!Number.isFinite(point.iv) || point.iv <= 0) continue;
    counts.set(point.expiry, (counts.get(point.expiry) ?? 0) + 1);
  }
  const termExpiries = new Set(
    termStructure
      .filter((point) => Number.isFinite(point.atmIv) && point.atmIv > 0)
      .map((point) => point.expiry)
  );
  const expiries: string[] = [];
  for (const [expiry, count] of counts.entries()) {
    const total = count + (termExpiries.has(expiry) ? 1 : 0);
    if (total >= 2) expiries.push(expiry);
  }
  return expiries.sort((a, b) => a.localeCompare(b)).slice(0, MAX_EXPIRIES);
};

export const toIvSkewChartModel = (
  skew: readonly SkewPoint[],
  termStructure: readonly TermStructurePoint[],
  selectedExpiry?: string | null
): IvSkewChartModel | null => {
  const expiries = listSkewExpiries(skew, termStructure);
  if (expiries.length === 0) return null;
  const expiry =
    selectedExpiry !== undefined &&
    selectedExpiry !== null &&
    expiries.includes(selectedExpiry)
      ? selectedExpiry
      : (expiries[0] as string);

  const term = termStructure.find(
    (item) =>
      item.expiry === expiry && Number.isFinite(item.atmIv) && item.atmIv > 0
  );

  const rawPoints: Array<{
    axis: number;
    delta: number;
    isAtm: boolean;
    iv: number;
    target: number;
  }> = [];
  for (const point of skew) {
    if (point.expiry !== expiry || !Number.isFinite(point.iv) || point.iv <= 0)
      continue;
    rawPoints.push({
      axis: axisForDelta(point.delta, false),
      delta: point.delta,
      isAtm: false,
      iv: point.iv,
      target: point.target,
    });
  }
  if (term !== undefined) {
    rawPoints.push({
      axis: 0,
      delta: 0,
      isAtm: true,
      iv: term.atmIv,
      target: 0,
    });
  }
  rawPoints.sort((a, b) => a.axis - b.axis);

  const ivs = rawPoints.map((point) => point.iv);
  const rawMin = Math.min(...ivs);
  const rawMax = Math.max(...ivs);
  const span = rawMax - rawMin;
  const pad = span > 0 ? span * 0.16 : Math.max(rawMin * 0.1, 0.02);
  const minIv = Math.max(0, rawMin - pad);
  const maxIv = rawMax + pad;
  const ivSpan = maxIv - minIv;

  const yForIv = (iv: number): number =>
    PLOT_BOTTOM - ((iv - minIv) / ivSpan) * PLOT_H;

  const points: IvSkewCurvePoint[] = rawPoints.map((point) => ({
    delta: point.delta,
    isAtm: point.isAtm,
    iv: point.iv,
    ivLabel: formatIvPct(point.iv),
    label: deltaLabel(point.delta, point.isAtm),
    x: Number(xForAxis(point.axis).toFixed(1)),
    y: Number(yForIv(point.iv).toFixed(1)),
  }));

  const put25 = rawPoints.find((point) => point.target === -25);
  const call25 = rawPoints.find((point) => point.target === 25);
  const skewSpread =
    put25 !== undefined && call25 !== undefined
      ? (put25.iv - call25.iv) * 100
      : null;

  const yTickRatios = [0, 0.5, 1] as const;
  const yTicks: IvSkewTick[] = yTickRatios.map((ratio) => {
    const iv = minIv + ratio * ivSpan;
    return {
      label: formatIvPct(iv),
      position: Number(yForIv(iv).toFixed(1)),
    };
  });

  const xTickDeltas = [-10, -25, 0, 25, 10] as const;
  const xTicks: IvSkewTick[] = xTickDeltas.map((delta) => ({
    label: deltaLabel(delta, delta === 0),
    position: Number(xForAxis(axisForDelta(delta, delta === 0)).toFixed(1)),
  }));

  return {
    atmIvLabel: term === undefined ? null : formatIvPct(term.atmIv),
    atmX: Number(xForAxis(0).toFixed(1)),
    call25IvLabel: call25 === undefined ? null : formatIvPct(call25.iv),
    dte: term === undefined ? null : term.dte,
    expiries,
    expiry,
    plotBottom: PLOT_BOTTOM,
    plotLeft: PLOT_LEFT,
    plotRight: PLOT_RIGHT,
    plotTop: PLOT_TOP,
    points,
    polyline: points.map((point) => `${point.x},${point.y}`).join(" "),
    put25IvLabel: put25 === undefined ? null : formatIvPct(put25.iv),
    skewSpreadLabel:
      skewSpread === null
        ? null
        : `${skewSpread >= 0 ? "+" : ""}${skewSpread.toFixed(1)} pts`,
    xTicks,
    yTicks,
  };
};
