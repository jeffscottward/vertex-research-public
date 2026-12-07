// What: O26 Flow sentiment semicircular dial gauge rendered on /flow and /smart-money.
// Matches mocks/O26.svg (#141518 dark surface, red/gray/green 3-zone arc, crisp needle,
// direct "% bullish/bearish premium" readout). Research only.
"use client";

import { useId } from "react";

import {
  VIZ_SURFACE_CLASS,
  VIZ_VAR,
} from "../../../features/viz/chart-palette.ts";
import {
  type FlowSentimentTone,
  GAUGE_ARCS,
  GAUGE_CX,
  GAUGE_CY,
  GAUGE_HEIGHT,
  GAUGE_WIDTH,
  toFlowSentimentGaugeModel,
} from "../../../features/viz/flow-sentiment-gauge-model.ts";

export interface FlowSentimentGaugeProps {
  readonly bearishPremium: number;
  readonly bullishPremium: number;
  readonly subtitle?: string;
}

const TONE_COLOR: Readonly<Record<FlowSentimentTone, string>> = {
  bearish: VIZ_VAR.red,
  bullish: VIZ_VAR.green,
  neutral: VIZ_VAR.muted,
};

export const FlowSentimentGauge = ({
  bearishPremium,
  bullishPremium,
  subtitle,
}: FlowSentimentGaugeProps) => {
  const headingId = useId();
  const model = toFlowSentimentGaugeModel(bullishPremium, bearishPremium);

  if (model === null) {
    return (
      <section
        aria-labelledby={headingId}
        className={`${VIZ_SURFACE_CLASS} space-y-1.5 p-3`}
        data-flow-sentiment-gauge="empty"
      >
        <h3 className="font-medium text-xs" id={headingId}>
          Flow sentiment
        </h3>
        <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
          No directional options premium recorded in this window.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className={`${VIZ_SURFACE_CLASS} flex flex-col justify-between space-y-2 p-3`}
      data-flow-sentiment-gauge={model.tone}
    >
      <div className="space-y-0.5">
        <h3 className="font-medium text-xs" id={headingId}>
          Flow sentiment
        </h3>
        {subtitle === undefined ? null : (
          <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
            {subtitle}
          </p>
        )}
      </div>

      <svg
        aria-label={`Flow sentiment dial: ${model.headline} (${model.bullishLabel} bullish vs ${model.bearishLabel} bearish)`}
        className="mx-auto h-auto w-full max-w-[280px]"
        data-flow-sentiment-svg=""
        role="img"
        viewBox={`0 0 ${GAUGE_WIDTH} ${GAUGE_HEIGHT}`}
      >
        <rect
          fill={VIZ_VAR.surface}
          height={GAUGE_HEIGHT}
          rx={6}
          width={GAUGE_WIDTH}
          x={0}
          y={0}
        />
        <path
          d={GAUGE_ARCS.bearish}
          fill="none"
          stroke={VIZ_VAR.red}
          strokeWidth={14}
        />
        <path
          d={GAUGE_ARCS.neutral}
          fill="none"
          stroke={VIZ_VAR.neutral}
          strokeWidth={14}
        />
        <path
          d={GAUGE_ARCS.bullish}
          fill="none"
          stroke={VIZ_VAR.green}
          strokeWidth={14}
        />
        <line
          data-flow-sentiment-needle=""
          stroke={VIZ_VAR.needle}
          strokeLinecap="round"
          strokeWidth={2.6}
          x1={GAUGE_CX}
          x2={model.needleX}
          y1={GAUGE_CY}
          y2={model.needleY}
        />
        <circle cx={GAUGE_CX} cy={GAUGE_CY} fill={VIZ_VAR.needle} r={4} />
        <text
          data-flow-sentiment-headline=""
          fill={TONE_COLOR[model.tone]}
          fontSize={12}
          fontWeight={600}
          textAnchor="middle"
          x={GAUGE_CX}
          y={144}
        >
          {model.headline}
        </text>
        <text
          fill={VIZ_VAR.muted}
          fontSize={9.5}
          textAnchor="middle"
          x={GAUGE_CX}
          y={159}
        >
          {model.bullishLabel} bullish · {model.bearishLabel} bearish
        </text>
      </svg>
    </section>
  );
};
