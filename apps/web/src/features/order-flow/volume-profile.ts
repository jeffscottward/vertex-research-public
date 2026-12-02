// What: F7 Live Volume Profile (volume-by-price horizontal bars with POC, VAH, VAL)
// computed from 30-minute intraday bars per exchange session, alongside TPO in /charts.
// Distributes each bar's volume evenly across the price levels touched by [low, high],
// marks POC (highest-volume level) and the 70% Value Area (VAH..VAL). Research only.

import type { MarketBar } from "@darkfactory/api";

import { defined } from "./defined.ts";
import { pointOfControl } from "./footprint.ts";
import {
  autoPriceStep,
  decimalsOf,
  deriveTickSize,
  groupPrice,
  roundPrice,
} from "./price-grid.ts";
import { valueAreaRange } from "./tpo.ts";

const VALUE_AREA_SHARE = 0.7;
const VOLUME_PROFILE_MAX_LEVELS = 40;

type PricedVolumeBar = MarketBar & Readonly<{ v: number }>;

const isPricedVolumeBar = (bar: MarketBar): bar is PricedVolumeBar =>
  Number.isFinite(bar.h) &&
  Number.isFinite(bar.l) &&
  bar.v !== null &&
  Number.isFinite(bar.v) &&
  bar.h >= bar.l &&
  bar.v > 0;

export type VolumeProfileLevel = Readonly<{
  inValueArea: boolean;
  isPoc: boolean;
  isVah: boolean;
  isVal: boolean;
  price: number;
  shareOfMax: number;
  volume: number;
}>;

export type VolumeProfileSession = Readonly<{
  barCount: number;
  date: string;
  high: number;
  levels: readonly VolumeProfileLevel[];
  low: number;
  maxLevelVolume: number;
  poc: number;
  totalVolume: number;
  valueAreaHigh: number;
  valueAreaLow: number;
  valueAreaVolume: number;
}>;

export type VolumeProfile = Readonly<{
  priceStep: number;
  sessions: readonly VolumeProfileSession[];
  tickSize: number;
  timeZone: string;
}>;

const sessionFormatters = new Map<string, Intl.DateTimeFormat>();

const sessionDateOf = (t: number, timeZone: string): string => {
  let formatter = sessionFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      day: "2-digit",
      month: "2-digit",
      timeZone,
      year: "numeric",
    });
    sessionFormatters.set(timeZone, formatter);
  }
  return formatter.format(new Date(t * 1000));
};

const buildSessionVolumeProfile = (
  date: string,
  bars: readonly PricedVolumeBar[],
  step: number,
  share: number
): VolumeProfileSession => {
  const digits = decimalsOf(step);
  const volumeAt = new Map<number, number>();
  let bottom = Number.POSITIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;

  for (const bar of bars) {
    const from = Math.round(groupPrice(bar.l, step) / step);
    const to = Math.round(groupPrice(bar.h, step) / step);
    bottom = Math.min(bottom, from);
    top = Math.max(top, to);
    const touched = to - from + 1;
    const perLevel = bar.v / touched;
    for (let index = from; index <= to; index += 1) {
      volumeAt.set(index, (volumeAt.get(index) ?? 0) + perLevel);
    }
  }

  const ascending: Array<{ price: number; volume: number }> = [];
  for (let index = bottom; index <= top; index += 1) {
    ascending.push({
      price: roundPrice(index * step, digits),
      volume: volumeAt.get(index) ?? 0,
    });
  }

  const volumes = ascending.map((row) => row.volume);
  const totalVolume = volumes.reduce((sum, value) => sum + value, 0);
  const maxLevelVolume = Math.max(...volumes);
  const poc = pointOfControl(ascending) as number;
  const pocIndex = ascending.findIndex((row) => row.price === poc);
  const area = valueAreaRange(volumes, pocIndex, share);
  const valueAreaHigh = defined(ascending[area.high], "VAH level").price;
  const valueAreaLow = defined(ascending[area.low], "VAL level").price;

  const levels: VolumeProfileLevel[] = [...ascending].reverse().map((row) => ({
    inValueArea: row.price >= valueAreaLow && row.price <= valueAreaHigh,
    isPoc: row.price === poc,
    isVah: row.price === valueAreaHigh,
    isVal: row.price === valueAreaLow,
    price: row.price,
    shareOfMax: row.volume / maxLevelVolume,
    volume: row.volume,
  }));

  return {
    barCount: bars.length,
    date,
    high: Math.max(...bars.map((bar) => bar.h)),
    levels,
    low: Math.min(...bars.map((bar) => bar.l)),
    maxLevelVolume,
    poc,
    totalVolume,
    valueAreaHigh,
    valueAreaLow,
    valueAreaVolume: area.tpos,
  };
};

/** Builds per-session volume profiles from intraday bars with positive volume. */
export const buildVolumeProfile = (
  bars: readonly MarketBar[],
  timeZone: string,
  share = VALUE_AREA_SHARE
): VolumeProfile | null => {
  const usable = bars.filter(isPricedVolumeBar).sort((a, b) => a.t - b.t);
  if (usable.length === 0) return null;

  const groups = new Map<string, PricedVolumeBar[]>();
  for (const bar of usable) {
    const date = sessionDateOf(bar.t, timeZone);
    const group = groups.get(date) ?? [];
    group.push(bar);
    groups.set(date, group);
  }

  const tickSize = deriveTickSize(
    usable.flatMap((bar) => [bar.h, bar.l])
  ) as number;
  const priceStep = Math.max(
    ...[...groups.values()].map((group) =>
      autoPriceStep(
        tickSize,
        Math.min(...group.map((bar) => bar.l)),
        Math.max(...group.map((bar) => bar.h)),
        VOLUME_PROFILE_MAX_LEVELS
      )
    )
  );

  return {
    priceStep,
    sessions: [...groups.entries()].map(([date, group]) =>
      buildSessionVolumeProfile(date, group, priceStep, share)
    ),
    tickSize,
    timeZone,
  };
};
