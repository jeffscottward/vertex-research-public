"use client";

import type { OrderPayoffSummary } from "./order-payoff-model.ts";

const CHART_WIDTH = 560;
const CHART_HEIGHT = 240;
const PAD_LEFT = 56;
const PAD_RIGHT = 20;
const PAD_TOP = 24;
const PAD_BOTTOM = 36;

const PLOT_W = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_H = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

const formatUsd = (value: number): string => {
  const abs = Math.abs(Math.round(value)).toLocaleString("en-US");
  if (value > 0) return `+$${abs}`;
  if (value < 0) return `-$${abs}`;
  return `$${abs}`;
};

/**
 * Semantic-token SVG payoff graph for a prepared or submitted option order.
 * Renders cleanly in both light and dark modes and scales down to 375px mobile.
 */
export const OrderPayoffChart = ({
  summary,
}: Readonly<{ summary: OrderPayoffSummary }>) => {
  const prices = summary.points.map((p) => p.price);
  const pnls = summary.points.map((p) => p.pnlUsd);
  const minX = Math.min(...prices);
  const maxX = Math.max(...prices, minX + 0.01);
  const minY = Math.min(...pnls, 0);
  const maxY = Math.max(...pnls, 0, minY + 1);

  const scaleX = (price: number): number =>
    PAD_LEFT + ((price - minX) / (maxX - minX)) * PLOT_W;
  const scaleY = (pnl: number): number =>
    PAD_TOP + PLOT_H - ((pnl - minY) / (maxY - minY)) * PLOT_H;

  const zeroY = scaleY(0);
  const polyline = summary.points
    .map((p) => `${scaleX(p.price).toFixed(1)},${scaleY(p.pnlUsd).toFixed(1)}`)
    .join(" ");

  const profitZone =
    summary.profitRange === null
      ? null
      : {
          width: Math.max(
            2,
            scaleX(summary.profitRange.to) - scaleX(summary.profitRange.from)
          ),
          x: scaleX(summary.profitRange.from),
        };

  const markers = [
    {
      colorClass: "stroke-amber-500 fill-amber-500",
      label: `BE $${summary.breakevenPrice.toFixed(2)}`,
      price: summary.breakevenPrice,
      yOffset: 12,
    },
    ...(summary.profitTargetPrice === null
      ? []
      : [
          {
            colorClass: "stroke-emerald-500 fill-emerald-500",
            label: `TP $${summary.profitTargetPrice.toFixed(2)}`,
            price: summary.profitTargetPrice,
            yOffset: 12,
          },
        ]),
    ...(summary.stopLossPrice === null
      ? []
      : [
          {
            colorClass: "stroke-rose-500 fill-rose-500",
            label: `SL $${summary.stopLossPrice.toFixed(2)}`,
            price: summary.stopLossPrice,
            yOffset: 12,
          },
        ]),
  ];

  return (
    <figure className="space-y-2" data-order-payoff-chart="">
      <svg
        aria-label="Order profit-range and payoff graph"
        className="h-auto w-full rounded-md border border-border bg-card text-card-foreground"
        role="img"
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
      >
        {profitZone === null ? null : (
          <rect
            className="fill-emerald-500/15"
            height={PLOT_H}
            width={profitZone.width}
            x={profitZone.x}
            y={PAD_TOP}
          />
        )}
        <line
          className="stroke-border"
          strokeDasharray="4 4"
          strokeWidth="1"
          x1={PAD_LEFT}
          x2={CHART_WIDTH - PAD_RIGHT}
          y1={zeroY}
          y2={zeroY}
        />
        <polyline
          className="fill-none stroke-primary"
          points={polyline}
          strokeWidth="2.5"
        />
        {markers.map((marker) => {
          const x = scaleX(marker.price);
          return (
            <g key={marker.label}>
              <line
                className={marker.colorClass}
                strokeDasharray="3 3"
                strokeWidth="1.5"
                x1={x}
                x2={x}
                y1={PAD_TOP}
                y2={CHART_HEIGHT - PAD_BOTTOM}
              />
              <text
                className="fill-foreground font-medium text-[10px]"
                textAnchor="middle"
                x={Math.min(
                  Math.max(x, PAD_LEFT + 28),
                  CHART_WIDTH - PAD_RIGHT - 28
                )}
                y={marker.yOffset}
              >
                {marker.label}
              </text>
            </g>
          );
        })}
        <text
          className="fill-muted-foreground text-[10px]"
          textAnchor="end"
          x={PAD_LEFT - 8}
          y={PAD_TOP + 8}
        >
          {formatUsd(maxY)}
        </text>
        <text
          className="fill-muted-foreground text-[10px]"
          textAnchor="end"
          x={PAD_LEFT - 8}
          y={zeroY + 4}
        >
          {formatUsd(0)}
        </text>
        <text
          className="fill-muted-foreground text-[10px]"
          textAnchor="end"
          x={PAD_LEFT - 8}
          y={CHART_HEIGHT - PAD_BOTTOM}
        >
          {formatUsd(minY)}
        </text>
        <text
          className="fill-muted-foreground text-[10px]"
          textAnchor="start"
          x={PAD_LEFT}
          y={CHART_HEIGHT - 12}
        >
          ${minX.toFixed(2)}
        </text>
        <text
          className="fill-muted-foreground text-[10px]"
          textAnchor="middle"
          x={PAD_LEFT + PLOT_W / 2}
          y={CHART_HEIGHT - 12}
        >
          Option / Spread Exit Price
        </text>
        <text
          className="fill-muted-foreground text-[10px]"
          textAnchor="end"
          x={CHART_WIDTH - PAD_RIGHT}
          y={CHART_HEIGHT - 12}
        >
          ${maxX.toFixed(2)}
        </text>
      </svg>
    </figure>
  );
};
