// What: F7 Live Volume Profile horizontal bar chart rendered on /charts in OrderFlowPanel
// alongside TPO. Matches mocks/F7.svg (#141518 dark surface, #eab308 gold POC bar + label,
// #38bdf8 bright cyan inside 70% Value Area, muted #38bdf8 outside VA, VAH/VAL direct labels).
"use client";

import type { MarketBarsOutput } from "@darkfactory/api";
import { useId, useState } from "react";

import { decimalsOf } from "../../features/order-flow/price-grid.ts";
import type {
  VolumeProfile,
  VolumeProfileLevel,
} from "../../features/order-flow/volume-profile.ts";
import {
  formatCompactCount,
  VIZ_SURFACE_CLASS,
  VIZ_VAR,
} from "../../features/viz/chart-palette.ts";

export interface VolumeProfileViewProps {
  readonly data: MarketBarsOutput;
  readonly profile: VolumeProfile | null;
}

const CHART_WIDTH = 560;
const LEFT_LABEL_X = 6;
const PRICE_LABEL_X = 96;
const BAR_START_X = 104;
const BAR_MAX_W = 392;
const ROW_STEP = 11;
const BAR_HEIGHT = 8.4;
const TOP_PAD = 24;
const BOTTOM_PAD = 14;

const levelTag = (level: VolumeProfileLevel): "POC" | "VAH" | "VAL" | null => {
  if (level.isPoc) return "POC";
  if (level.isVah) return "VAH";
  if (level.isVal) return "VAL";
  return null;
};

const VolumeProfileBarRow = ({
  digits,
  index,
  level,
  totalLevels,
}: Readonly<{
  digits: number;
  index: number;
  level: VolumeProfileLevel;
  totalLevels: number;
}>) => {
  const y = TOP_PAD + index * ROW_STEP;
  const barW = Math.max(2, Number((level.shareOfMax * BAR_MAX_W).toFixed(1)));
  const barFill = level.isPoc ? VIZ_VAR.gold : VIZ_VAR.cyan;
  const barOpacity = level.isPoc || level.inValueArea ? 0.85 : 0.35;
  const tag = levelTag(level);
  const priceText = level.price.toFixed(digits);
  const showPrice =
    tag !== null || index === 0 || index === totalLevels - 1 || index % 4 === 0;
  const accentColor = level.isPoc ? VIZ_VAR.gold : VIZ_VAR.muted;

  return (
    <g data-vp-level={priceText} data-vp-poc={level.isPoc ? "true" : undefined}>
      {tag === null ? null : (
        <>
          <line
            stroke={level.isPoc ? VIZ_VAR.gold : VIZ_VAR.grid}
            strokeDasharray="3,2"
            strokeOpacity={level.isPoc ? 0.55 : 0.8}
            strokeWidth={1}
            x1={BAR_START_X}
            x2={CHART_WIDTH - 10}
            y1={y + BAR_HEIGHT / 2}
            y2={y + BAR_HEIGHT / 2}
          />
          <text
            fill={accentColor}
            fontSize={9}
            fontWeight={level.isPoc ? 700 : 600}
            textAnchor="start"
            x={LEFT_LABEL_X}
            y={y + BAR_HEIGHT - 0.8}
          >
            {tag}
          </text>
        </>
      )}

      {showPrice ? (
        <text
          fill={accentColor}
          fontSize={9}
          textAnchor="end"
          x={PRICE_LABEL_X}
          y={y + BAR_HEIGHT - 0.8}
        >
          {priceText}
        </text>
      ) : null}

      <rect
        fill={barFill}
        fillOpacity={barOpacity}
        height={BAR_HEIGHT}
        rx={1.5}
        width={barW}
        x={BAR_START_X}
        y={y}
      >
        <title>
          {priceText}: {formatCompactCount(level.volume)} volume
          {level.isPoc ? " (POC)" : level.inValueArea ? " (Value area)" : ""}
        </title>
      </rect>

      {level.isPoc ? (
        <text
          fill={VIZ_VAR.gold}
          fontSize={9}
          fontWeight={600}
          textAnchor="start"
          x={Math.min(BAR_START_X + barW + 6, CHART_WIDTH - 48)}
          y={y + BAR_HEIGHT - 0.8}
        >
          {formatCompactCount(level.volume)}
        </text>
      ) : null}
    </g>
  );
};

export const VolumeProfileView = ({
  data,
  profile,
}: VolumeProfileViewProps) => {
  const headingId = useId();
  const selectId = useId();
  const sessions = profile?.sessions ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const session =
    sessions.find((item) => item.date === chosen) ?? sessions.at(-1) ?? null;

  if (profile === null || session === null) {
    return (
      <section
        aria-labelledby={headingId}
        className={`${VIZ_SURFACE_CLASS} space-y-1.5 p-3`}
        data-volume-profile="empty"
      >
        <h4 className="font-medium text-xs" id={headingId}>
          Volume profile
        </h4>
        <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
          No positive bar volume returned for these 30-minute bars to build a
          volume profile.
        </p>
      </section>
    );
  }

  const digits = Math.max(2, decimalsOf(profile.priceStep));
  const chartHeight = TOP_PAD + session.levels.length * ROW_STEP + BOTTOM_PAD;
  const vaSharePct = Math.round(
    (session.valueAreaVolume / session.totalVolume) * 100
  );

  return (
    <section
      aria-labelledby={headingId}
      className={`${VIZ_SURFACE_CLASS} space-y-3 p-3`}
      data-volume-profile={session.date}
    >
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="font-medium text-xs" id={headingId}>
            Volume profile
          </h4>
          <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
            {data.count} {data.request.barSize} bars · row step{" "}
            {profile.priceStep.toFixed(digits)} · {session.barCount} session
            bars · {formatCompactCount(session.totalVolume)} total volume
          </p>
        </div>
        {sessions.length > 1 ? (
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor={selectId} style={{ color: VIZ_VAR.muted }}>
              Session
            </label>
            <select
              className="min-h-11 rounded-md border border-[#d8dce2] bg-[#ffffff] px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-[#2a2c31] dark:bg-[#1d1f23] dark:text-[#dbdee1]"
              data-volume-profile-session=""
              id={selectId}
              onChange={(event) => setChosen(event.target.value)}
              value={session.date}
            >
              {[...sessions].reverse().map((item) => (
                <option key={item.date} value={item.date}>
                  {item.date}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      <dl
        className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4"
        data-volume-profile-summary=""
      >
        <div>
          <dt style={{ color: VIZ_VAR.gold }}>POC</dt>
          <dd className="font-medium font-mono tabular-nums">
            {session.poc.toFixed(digits)}
          </dd>
        </div>
        <div>
          <dt style={{ color: VIZ_VAR.muted }}>VAH (70% VA)</dt>
          <dd className="font-mono tabular-nums">
            {session.valueAreaHigh.toFixed(digits)}
          </dd>
        </div>
        <div>
          <dt style={{ color: VIZ_VAR.muted }}>VAL (70% VA)</dt>
          <dd className="font-mono tabular-nums">
            {session.valueAreaLow.toFixed(digits)}
          </dd>
        </div>
        <div>
          <dt style={{ color: VIZ_VAR.muted }}>Value area share</dt>
          <dd className="font-mono tabular-nums">{vaSharePct}%</dd>
        </div>
      </dl>

      <svg
        aria-label={`Volume profile for ${session.date}: POC ${session.poc.toFixed(digits)}, VAH ${session.valueAreaHigh.toFixed(digits)}, VAL ${session.valueAreaLow.toFixed(digits)}`}
        className="h-auto w-full"
        data-volume-profile-svg=""
        role="img"
        viewBox={`0 0 ${CHART_WIDTH} ${chartHeight}`}
      >
        <rect
          fill={VIZ_VAR.surface}
          height={chartHeight}
          rx={6}
          width={CHART_WIDTH}
          x={0}
          y={0}
        />
        <text
          fill={VIZ_VAR.muted}
          fontSize={9}
          textAnchor="end"
          x={PRICE_LABEL_X}
          y={15}
        >
          Price
        </text>
        <text
          fill={VIZ_VAR.muted}
          fontSize={9}
          textAnchor="start"
          x={BAR_START_X}
          y={15}
        >
          Volume by price (bar-distributed)
        </text>

        {session.levels.map((level, index) => (
          <VolumeProfileBarRow
            digits={digits}
            index={index}
            key={level.price}
            level={level}
            totalLevels={session.levels.length}
          />
        ))}
      </svg>
    </section>
  );
};
