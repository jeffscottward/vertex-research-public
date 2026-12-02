// What: O18 IV skew / smile curve rendered on /stock/<sym>?tab=analytics alongside
// the skew delta table. Matches mocks/O18.svg in dark mode (#141518 surface, #a855f7
// curve, dashed #38bdf8 ATM line, #9aa0a8 puts/calls labels) while honoring light mode
// and 44x44px interactive targets. Research only.
"use client";

import type { VolatilitySection } from "@darkfactory/api";
import { useId, useState } from "react";

import {
  VIZ_SURFACE_CLASS,
  VIZ_VAR,
} from "../../features/viz/chart-palette.ts";
import {
  IV_SKEW_HEIGHT,
  IV_SKEW_WIDTH,
  toIvSkewChartModel,
} from "../../features/viz/iv-skew-chart-model.ts";

export interface IvSkewChartProps {
  readonly skew: VolatilitySection["skew"];
  readonly termStructure: VolatilitySection["termStructure"];
}

export const IvSkewChart = ({ skew, termStructure }: IvSkewChartProps) => {
  const headingId = useId();
  const selectId = useId();
  const [selectedExpiry, setSelectedExpiry] = useState<string | null>(null);
  const model = toIvSkewChartModel(skew, termStructure, selectedExpiry);

  if (model === null) {
    return (
      <section
        aria-labelledby={headingId}
        className={`${VIZ_SURFACE_CLASS} space-y-1.5 p-3`}
        data-iv-skew-chart="empty"
      >
        <h4 className="font-medium text-xs" id={headingId}>
          IV skew / smile
        </h4>
        <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
          No IV skew curve: QuantData returned fewer than two delta points with
          IV for this symbol.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className={`${VIZ_SURFACE_CLASS} space-y-3 p-3`}
      data-iv-skew-chart={model.expiry}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="font-medium text-xs" id={headingId}>
            IV skew / smile
          </h4>
          <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
            {model.expiry}
            {model.dte === null ? "" : ` (${model.dte} DTE)`}
            {model.atmIvLabel === null ? "" : ` · ATM ${model.atmIvLabel}`}
            {model.skewSpreadLabel === null
              ? ""
              : ` · 25Δ skew ${model.skewSpreadLabel}`}
          </p>
        </div>
        {model.expiries.length > 1 ? (
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor={selectId} style={{ color: VIZ_VAR.muted }}>
              Expiry
            </label>
            <select
              className="min-h-11 rounded-md border border-[#d8dce2] bg-[#ffffff] px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-[#2a2c31] dark:bg-[#1d1f23] dark:text-[#dbdee1]"
              data-iv-skew-expiry=""
              id={selectId}
              onChange={(event) => setSelectedExpiry(event.target.value)}
              value={model.expiry}
            >
              {model.expiries.map((expiry) => (
                <option key={expiry} value={expiry}>
                  {expiry}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      <svg
        aria-label={`IV skew curve for ${model.expiry} from ${model.points[0]?.label} (${model.points[0]?.ivLabel}) to ${model.points.at(-1)?.label} (${model.points.at(-1)?.ivLabel})`}
        className="h-auto w-full"
        data-iv-skew-svg=""
        role="img"
        viewBox={`0 0 ${IV_SKEW_WIDTH} ${IV_SKEW_HEIGHT}`}
      >
        <rect
          fill={VIZ_VAR.surface}
          height={IV_SKEW_HEIGHT}
          rx={6}
          width={IV_SKEW_WIDTH}
          x={0}
          y={0}
        />

        {model.yTicks.map((tick) => (
          <g key={tick.label}>
            <line
              stroke={VIZ_VAR.grid}
              strokeWidth={1}
              x1={model.plotLeft}
              x2={model.plotRight}
              y1={tick.position}
              y2={tick.position}
            />
            <text
              fill={VIZ_VAR.muted}
              fontSize={10}
              textAnchor="end"
              x={model.plotLeft - 8}
              y={tick.position + 3.5}
            >
              {tick.label}
            </text>
          </g>
        ))}

        <line
          data-iv-skew-atm=""
          stroke={VIZ_VAR.cyan}
          strokeDasharray="4,3"
          strokeWidth={1.25}
          x1={model.atmX}
          x2={model.atmX}
          y1={model.plotTop}
          y2={model.plotBottom}
        />
        <text
          fill={VIZ_VAR.cyan}
          fontSize={10}
          fontWeight={600}
          textAnchor="start"
          x={model.atmX + 5}
          y={model.plotTop + 10}
        >
          {model.atmIvLabel === null ? "ATM" : `ATM ${model.atmIvLabel}`}
        </text>

        <polyline
          data-iv-skew-line=""
          fill="none"
          points={model.polyline}
          stroke={VIZ_VAR.purple}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2.4}
        />

        {model.points.map((point) => (
          <g key={`${point.label}-${point.delta}`}>
            <circle
              cx={point.x}
              cy={point.y}
              fill={point.isAtm ? VIZ_VAR.cyan : VIZ_VAR.purple}
              r={point.isAtm ? 4 : 3.2}
              stroke={VIZ_VAR.surface}
              strokeWidth={1.2}
            >
              <title>
                {point.label}: {point.ivLabel} IV
              </title>
            </circle>
          </g>
        ))}

        {model.xTicks.map((tick) => (
          <text
            fill={VIZ_VAR.muted}
            fontSize={10}
            key={tick.label}
            textAnchor="middle"
            x={tick.position}
            y={model.plotBottom + 15}
          >
            {tick.label}
          </text>
        ))}

        <text
          fill={VIZ_VAR.muted}
          fontSize={10}
          textAnchor="start"
          x={model.plotLeft}
          y={IV_SKEW_HEIGHT - 6}
        >
          puts
        </text>
        <text
          fill={VIZ_VAR.muted}
          fontSize={10}
          textAnchor="end"
          x={model.plotRight}
          y={IV_SKEW_HEIGHT - 6}
        >
          calls
        </text>
      </svg>
    </section>
  );
};
