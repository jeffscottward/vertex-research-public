// What: O24 Premium by ticker squarified treemap rendered on /smart-money above the
// ranking table. Matches mocks/O24.svg (#141518 dark surface, proportional tiles colored
// #22c55e bullish / #ef4444 bearish with conviction opacity and direct ticker + $ labels).
"use client";

import type { SmartMoneyRankingRow } from "@darkfactory/api";
import { useId } from "react";

import {
  VIZ_SURFACE_CLASS,
  VIZ_VAR,
} from "../../features/viz/chart-palette.ts";
import {
  TREEMAP_HEIGHT,
  TREEMAP_WIDTH,
  toPremiumTreemapModel,
} from "../../features/viz/premium-treemap-model.ts";

export interface PremiumTreemapChartProps {
  readonly rows: readonly SmartMoneyRankingRow[];
}

export const PremiumTreemapChart = ({ rows }: PremiumTreemapChartProps) => {
  const headingId = useId();
  const model = toPremiumTreemapModel(rows);

  if (model === null) {
    return (
      <section
        aria-labelledby={headingId}
        className={`${VIZ_SURFACE_CLASS} space-y-1.5 p-3`}
        data-premium-treemap="empty"
      >
        <h3 className="font-medium text-xs" id={headingId}>
          Premium by ticker
        </h3>
        <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
          No tickers with large-trade option premium in this window.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className={`${VIZ_SURFACE_CLASS} space-y-2.5 p-3`}
      data-premium-treemap=""
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="font-medium text-xs" id={headingId}>
            Premium by ticker
          </h3>
          <p className="text-xs" style={{ color: VIZ_VAR.muted }}>
            Area = total premium ({model.totalPremiumLabel})
            {model.omittedCount > 0
              ? ` · top ${model.tiles.length} shown (${model.omittedCount} more in table)`
              : ""}
          </p>
        </div>
        <div
          className="flex items-center gap-3 text-xs"
          style={{ color: VIZ_VAR.muted }}
        >
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block size-2.5 rounded-xs"
              style={{ backgroundColor: VIZ_VAR.green }}
            />
            Bullish net
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block size-2.5 rounded-xs"
              style={{ backgroundColor: VIZ_VAR.red }}
            />
            Bearish net
          </span>
        </div>
      </div>

      <svg
        aria-label={`Option premium treemap for ${model.tiles.length} tickers totaling ${model.totalPremiumLabel}`}
        className="h-auto w-full"
        data-premium-treemap-svg=""
        role="img"
        viewBox={`0 0 ${TREEMAP_WIDTH} ${TREEMAP_HEIGHT}`}
      >
        <rect
          fill={VIZ_VAR.surface}
          height={TREEMAP_HEIGHT}
          rx={6}
          width={TREEMAP_WIDTH}
          x={0}
          y={0}
        />
        {model.tiles.map((tile) => (
          <g
            data-treemap-direction={tile.direction}
            data-treemap-tile={tile.ticker}
            key={tile.ticker}
          >
            <rect
              fill={tile.direction === "bullish" ? VIZ_VAR.green : VIZ_VAR.red}
              fillOpacity={tile.opacity}
              height={tile.height}
              rx={4}
              width={tile.width}
              x={tile.x}
              y={tile.y}
            >
              <title>
                {tile.ticker}: {tile.premiumLabel} total ({tile.bullishLabel}{" "}
                bullish / {tile.bearishLabel} bearish, net {tile.netLabel})
              </title>
            </rect>
            {tile.showTicker ? (
              <text
                fill={VIZ_VAR.needle}
                fontSize={12}
                fontWeight={700}
                textAnchor="start"
                x={tile.x + 7}
                y={tile.y + 17}
              >
                {tile.ticker}
              </text>
            ) : null}
            {tile.showPremium ? (
              <text
                fill={VIZ_VAR.needle}
                fillOpacity={0.92}
                fontSize={10}
                textAnchor="start"
                x={tile.x + 7}
                y={tile.y + 31}
              >
                {tile.premiumLabel}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
    </section>
  );
};
