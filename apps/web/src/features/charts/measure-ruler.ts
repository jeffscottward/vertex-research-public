// Pure transient measure-ruler math for chart workstations (display only).
// Computes price delta, percent change, inclusive bar count, duration, and cumulative volume.

import type { DisplayCandle } from "./types.ts";
import type { DrawingPoint } from "./workstation.ts";

export type MeasureSummary = Readonly<{
  startTimestamp: number;
  endTimestamp: number;
  startPrice: number;
  endPrice: number;
  priceDelta: number;
  percentChange: number | null;
  barCount: number;
  durationLabel: string;
  cumulativeVolume: number | null;
}>;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const formatDurationMs = (ms: number): string => {
  const safe = Math.max(0, Math.round(ms));
  if (safe < MINUTE_MS) return "0m";
  if (safe < HOUR_MS) return `${Math.floor(safe / MINUTE_MS)}m`;
  if (safe < DAY_MS) {
    const hours = Math.floor(safe / HOUR_MS);
    const minutes = Math.floor((safe % HOUR_MS) / MINUTE_MS);
    return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  }
  const days = Math.floor(safe / DAY_MS);
  const hours = Math.floor((safe % DAY_MS) / HOUR_MS);
  return hours === 0 || days >= 7 ? `${days}d` : `${days}d ${hours}h`;
};

const validMeasurePoint = (point: DrawingPoint): boolean =>
  Number.isSafeInteger(point.timestamp) && Number.isFinite(point.value);

export const computeMeasurement = (
  candles: readonly DisplayCandle[],
  start: DrawingPoint,
  end: DrawingPoint
): MeasureSummary | null => {
  if (
    candles.length === 0 ||
    !validMeasurePoint(start) ||
    !validMeasurePoint(end)
  )
    return null;

  const t0 = Math.min(start.timestamp, end.timestamp);
  const t1 = Math.max(start.timestamp, end.timestamp);
  const priceDelta = end.value - start.value;
  const percentChange =
    start.value > 0 ? (priceDelta / start.value) * 100 : null;

  let barCount = 0;
  let volumeSum = 0;
  let missingVolume = false;

  for (const candle of candles) {
    if (candle.timestamp < t0 || candle.timestamp > t1) continue;
    barCount += 1;
    if (candle.volume === undefined || !Number.isFinite(candle.volume)) {
      missingVolume = true;
    } else {
      volumeSum += candle.volume;
    }
  }

  return {
    barCount,
    cumulativeVolume: barCount === 0 || missingVolume ? null : volumeSum,
    durationLabel: formatDurationMs(t1 - t0),
    endPrice: end.value,
    endTimestamp: end.timestamp,
    percentChange,
    priceDelta,
    startPrice: start.value,
    startTimestamp: start.timestamp,
  };
};
