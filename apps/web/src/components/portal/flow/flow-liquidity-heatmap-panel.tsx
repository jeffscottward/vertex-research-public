// What: the Bookmap-style liquidity heatmap panel of /flow (flow.liquidityHeatmap): recorded CME
// L2 resting depth over time, green best-bid and red best-offer step lines, translucent relative-
// sized all-tape bubbles (buy / sell / unknown), right-edge current DOM bars, indicator controls
// (heatmap visibility, bubble size, colour palette), hover/keyboard column inspection, persistent
// resting walls, and recent large prints.
// A view switch shows "Persistent levels" instead of raw depth: only price bins above the column
// average, heated by how long they have rested (persistent-liquidity-view-model.ts).
// On NQ it also marks failed breaks of a session level (flow.failedBreaks), with the study verdict.
// It has its own loading and failure state, so a fault of its call changes no other panel.
// Research only: resting depth and tape bubbles describe the book and tape, never a trade signal.
// Used by: apps/web/src/components/portal/flow-workspace.tsx.
// See: apps/web/src/features/flow/liquidity-heatmap-view-model.ts;
// docs/vertex-rebuild/designs/vertex-bookmap-tape-bubbles/design.md;
// docs/vertex-rebuild/persistent-liquidity-levels.md.
"use client";

import type { FlowIcebergZone, FlowLiquidityHeatmap } from "@darkfactory/api";
import {
  Button,
  Panel,
  StatusBadge,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import {
  type KeyboardEvent,
  type PointerEvent,
  useId,
  useMemo,
  useState,
} from "react";

import type { FlowControlFailure } from "../../../features/flow/control-view-model.ts";
import {
  type FailedBreakMark,
  type FailedBreaksView,
  failedBreakMarks,
} from "../../../features/flow/failed-break-view-model.ts";
import {
  BUBBLE_SIZE_OPTIONS,
  type BubbleSizeScale,
  buildLiquidityHeatmapPlot,
  type ColumnInspection,
  captureBadge,
  columnCenterX,
  columnIndexFromRatio,
  depthStatusLine,
  HEATMAP_PALETTE_OPTIONS,
  HEATMAP_PALETTES,
  type HeatmapPalette,
  type HeatmapPaletteTheme,
  type HeatTierStop,
  heatmapSymbolOf,
  icebergRows,
  inspectColumnSummary,
  LIQUIDITY_HEATMAP_EMPTY,
  LIQUIDITY_HEATMAP_ICEBERG_HEADERS,
  LIQUIDITY_HEATMAP_LOADING,
  LIQUIDITY_HEATMAP_TRADE_HEADERS,
  LIQUIDITY_HEATMAP_WALL_HEADERS,
  type LiquidityHeatmapPlot,
  type LiquidityIcebergRow,
  type LiquidityTradeRow,
  type LiquidityWallRow,
  liquidityHeatmapTitle,
  tradeRows,
  wallRows,
} from "../../../features/flow/liquidity-heatmap-view-model.ts";
import {
  DEFAULT_PERSISTENCE_SETTINGS,
  HEATMAP_VIEW_OPTIONS,
  type HeatmapView,
  heatmapLayer,
  PERSISTENCE_BIN_OPTIONS,
  PERSISTENCE_HORIZON_OPTIONS,
  PERSISTENCE_THRESHOLD_OPTIONS,
  PERSISTENT_LEVEL_HEADERS,
  type PersistenceBinPoints,
  type PersistenceHorizonMinutes,
  type PersistenceSettings,
  type PersistenceThresholdRatio,
  type PersistentLevelRow,
  persistenceBinLabel,
  persistentInspectLabel,
} from "../../../features/flow/persistent-liquidity-view-model.ts";
import type { FlowSymbol } from "../../../features/flow/view-model.ts";
import { loadFailedLabel } from "../../status-time.ts";
import { TerminalSelect } from "../terminal-controls.tsx";
import {
  FailedBreakLegend,
  FailedBreakMarks,
  FailedBreaksSection,
} from "./flow-failed-breaks-section.tsx";

/** A failed flow.liquidityHeatmap call: error code, message, and timestamp. */
export type FlowLiquidityHeatmapFailure = FlowControlFailure &
  Readonly<{ failedAt: number }>;

const nextKeyIndex = (
  key: string,
  current: number,
  columnCount: number
): number | "clear" | null => {
  if (key === "ArrowLeft") return Math.max(0, current - 1);
  if (key === "ArrowRight") return Math.min(columnCount - 1, current + 1);
  if (key === "Home") return 0;
  if (key === "End") return columnCount - 1;
  if (key === "Escape") return "clear";
  return null;
};

const bubbleColor = (
  side: LiquidityHeatmapPlot["tapeBubbles"][number]["side"],
  paletteTheme: HeatmapPaletteTheme
): string => {
  if (side === "buy") return paletteTheme.buyBubble;
  if (side === "sell") return paletteTheme.sellBubble;
  return paletteTheme.unknownBubble;
};

const ICEBERG_BAND_STROKE: Readonly<Record<FlowIcebergZone, string>> =
  Object.freeze({
    break_risk: "var(--vx-viz-orange)",
    exhausted: "var(--vx-viz-bear)",
    intact: "var(--vx-viz-bull)",
    watch: "var(--vx-viz-gold)",
  });

const HeatmapLegend = ({
  failedBreaks,
  paletteTheme,
  showHeatmap,
  stops,
  title,
}: Readonly<{
  failedBreaks: boolean;
  paletteTheme: HeatmapPaletteTheme;
  showHeatmap: boolean;
  stops: readonly HeatTierStop[];
  title: string;
}>) => (
  <div
    className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-muted-foreground text-xs"
    data-flow-heatmap-legend=""
  >
    {showHeatmap ? (
      <div className="flex flex-wrap items-center gap-1.5">
        <span>{title}</span>
        {stops.map((stop) => (
          <span className="inline-flex items-center gap-1" key={stop.tier}>
            <span
              aria-hidden="true"
              className="inline-block size-3 rounded-xs border border-border"
              style={{ backgroundColor: stop.fill, opacity: stop.opacity }}
            />
            <span>{stop.label}</span>
          </span>
        ))}
      </div>
    ) : null}
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block h-0.5 w-3.5"
        style={{ backgroundColor: paletteTheme.bidLine }}
      />
      <span>Best bid</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block h-0.5 w-3.5"
        style={{ backgroundColor: paletteTheme.askLine }}
      />
      <span>Best offer</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block size-2.5 rounded-full border"
        style={{
          backgroundColor: paletteTheme.buyBubble,
          borderColor: paletteTheme.buyBubble,
          opacity: 0.72,
        }}
      />
      <span>Buy bubble</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block size-2.5 rounded-full border"
        style={{
          backgroundColor: paletteTheme.sellBubble,
          borderColor: paletteTheme.sellBubble,
          opacity: 0.72,
        }}
      />
      <span>Sell bubble</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block size-2.5 rounded-full border"
        style={{
          backgroundColor: paletteTheme.unknownBubble,
          borderColor: paletteTheme.unknownBubble,
          opacity: 0.72,
        }}
      />
      <span>Unsigned / balanced</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block size-3 rounded-xs border border-[var(--vx-viz-grid)] bg-[var(--vx-viz-muted)] opacity-25"
      />
      <span>No-data gap</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block h-2 w-3 rounded-xs"
        style={{ backgroundColor: paletteTheme.bidDom }}
      />
      <span>Bid DOM</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block h-2 w-3 rounded-xs"
        style={{ backgroundColor: paletteTheme.askDom }}
      />
      <span>Ask DOM</span>
    </span>
    {failedBreaks ? <FailedBreakLegend /> : null}
  </div>
);

const InspectionStrip = ({
  inspection,
  persistentLabel,
}: Readonly<{
  inspection: ColumnInspection | null;
  persistentLabel: string | null;
}>) => {
  if (inspection === null) return null;
  return (
    <div
      aria-live="polite"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs tabular-nums"
      data-flow-heatmap-inspect=""
    >
      <span className="font-medium text-foreground">
        {inspection.timeLabel}
      </span>
      <span className="text-muted-foreground">{inspection.captureLabel}</span>
      <span>
        Bid{" "}
        <strong className="font-medium text-foreground">
          {inspection.bestBidLabel}
        </strong>
      </span>
      <span>
        Ask{" "}
        <strong className="font-medium text-foreground">
          {inspection.bestAskLabel}
        </strong>
      </span>
      <span>
        Spread{" "}
        <strong className="font-medium text-foreground">
          {inspection.spreadLabel}
        </strong>
      </span>
      <span>
        Mid{" "}
        <strong className="font-medium text-foreground">
          {inspection.midLabel}
        </strong>
      </span>
      <span data-flow-heatmap-inspect-tape="">
        Tape{" "}
        <strong className="font-medium text-foreground">
          {inspection.bubbleSummaryLabel}
        </strong>
      </span>
      <span>
        Top wall{" "}
        <strong className="font-medium text-foreground">
          {inspection.topLevelLabel}
        </strong>
      </span>
      {persistentLabel === null ? null : (
        <span data-flow-heatmap-inspect-persistent="">
          Hottest level{" "}
          <strong className="font-medium text-foreground">
            {persistentLabel}
          </strong>
        </span>
      )}
    </div>
  );
};

const HeatmapSvg = ({
  failedBreaks,
  inspectIndex,
  onPointerMove,
  paletteTheme,
  plot,
  showHeatmap,
  showIcebergs,
}: Readonly<{
  failedBreaks: readonly FailedBreakMark[];
  inspectIndex: number | null;
  onPointerMove: (event: PointerEvent<SVGSVGElement>) => void;
  paletteTheme: HeatmapPaletteTheme;
  plot: LiquidityHeatmapPlot;
  showHeatmap: boolean;
  showIcebergs: boolean;
}>) => {
  const clipId = useId();
  const crosshairX =
    inspectIndex === null || plot.columnCount === 0
      ? null
      : columnCenterX(plot, inspectIndex);
  return (
    <svg
      aria-hidden="true"
      className="block h-auto w-full min-w-[540px] select-none rounded-md border border-[var(--vx-viz-grid)] bg-[var(--vx-viz-canvas)] text-[var(--vx-viz-ink)]"
      data-flow-heatmap-svg=""
      onPointerMove={onPointerMove}
      viewBox={`0 0 ${plot.width} ${plot.height}`}
    >
      <defs>
        <clipPath id={clipId}>
          <rect
            height={plot.chartHeight}
            width={plot.chartWidth}
            x={plot.chartX}
            y={plot.chartY}
          />
        </clipPath>
      </defs>
      <rect
        fill="var(--vx-viz-canvas)"
        height={plot.height}
        rx={6}
        width={plot.width}
        x={0}
        y={0}
      />
      {/* Chart plot frame */}
      <rect
        fill="none"
        height={plot.chartHeight}
        stroke="var(--vx-viz-grid)"
        strokeOpacity={0.9}
        width={plot.chartWidth}
        x={plot.chartX}
        y={plot.chartY}
      />

      {/* Horizontal price gridlines */}
      {plot.priceTicks.map((tick) => (
        <g key={tick.price}>
          <line
            stroke="var(--vx-viz-grid)"
            strokeDasharray="2 3"
            strokeOpacity={0.75}
            x1={plot.chartX}
            x2={plot.chartX + plot.chartWidth}
            y1={tick.y}
            y2={tick.y}
          />
          <text
            className="font-mono"
            dominantBaseline="middle"
            fill="var(--vx-viz-muted)"
            fontSize={10}
            textAnchor="end"
            x={plot.chartX - 6}
            y={tick.y}
          >
            {tick.label}
          </text>
        </g>
      ))}

      <g clipPath={`url(#${clipId})`}>
        {/* No-data gap shading */}
        {plot.gapRects.map((gap) => (
          <rect
            data-flow-heatmap-gap=""
            fill="var(--vx-viz-muted)"
            fillOpacity={0.14}
            height={plot.chartHeight}
            key={`${gap.startIndex}-${gap.endIndex}`}
            width={gap.width}
            x={gap.x}
            y={plot.chartY}
          />
        ))}

        {/* Resting liquidity heatmap cells (toggleable) */}
        {showHeatmap
          ? plot.cells.map((cell) => {
              const stop = paletteTheme.tierStyles[cell.tier];
              return (
                <rect
                  data-flow-heatmap-cell={cell.tier}
                  fill={stop.fill}
                  fillOpacity={stop.opacity}
                  height={cell.height}
                  key={cell.key}
                  width={cell.width}
                  x={cell.x}
                  y={cell.y}
                />
              );
            })
          : null}

        {/* Best bid / best offer horizontal-then-vertical step lines with contrast casing */}
        {plot.bestBidSegments.map((points, idx) => (
          <g key={`bid-${idx}`}>
            <polyline
              fill="none"
              points={points}
              stroke="var(--vx-viz-canvas)"
              strokeLinejoin="miter"
              strokeOpacity={0.72}
              strokeWidth={3.2}
            />
            <polyline
              data-flow-heatmap-bbo="bid"
              fill="none"
              points={points}
              stroke={paletteTheme.bidLine}
              strokeLinejoin="miter"
              strokeOpacity={0.95}
              strokeWidth={1.65}
            />
          </g>
        ))}
        {plot.bestAskSegments.map((points, idx) => (
          <g key={`ask-${idx}`}>
            <polyline
              fill="none"
              points={points}
              stroke="var(--vx-viz-canvas)"
              strokeLinejoin="miter"
              strokeOpacity={0.72}
              strokeWidth={3.2}
            />
            <polyline
              data-flow-heatmap-bbo="ask"
              fill="none"
              points={points}
              stroke={paletteTheme.askLine}
              strokeLinejoin="miter"
              strokeOpacity={0.95}
              strokeWidth={1.65}
            />
          </g>
        ))}

        {/* Translucent relative-sized tape bubbles (buy / sell / unknown) */}
        {plot.tapeBubbles.map((bubble) => {
          const color = bubbleColor(bubble.side, paletteTheme);
          return (
            <circle
              cx={bubble.cx}
              cy={bubble.cy}
              data-flow-heatmap-bubble={bubble.side}
              fill={color}
              fillOpacity={plot.bubbleFillOpacity}
              key={bubble.key}
              r={bubble.r}
              stroke={color}
              strokeOpacity={0.9}
              strokeWidth={1.15}
            >
              <title>{bubble.label}</title>
            </circle>
          );
        })}

        {/* Inferred iceberg defense bands & RAN OUT break markers */}
        {showIcebergs
          ? plot.icebergBands.map((band) => {
              const stroke = ICEBERG_BAND_STROKE[band.zone];
              return (
                <g data-flow-heatmap-iceberg={band.zone} key={band.key}>
                  <title>{band.label}</title>
                  <line
                    stroke={stroke}
                    strokeDasharray="6 3"
                    strokeOpacity={0.92}
                    strokeWidth={2}
                    x1={band.x1}
                    x2={band.x2}
                    y1={band.y}
                    y2={band.y}
                  />
                  <polygon
                    fill={stroke}
                    points={`${band.x1},${band.y - 4} ${band.x1 + 4},${band.y} ${band.x1},${band.y + 4} ${band.x1 - 4},${band.y}`}
                    stroke="var(--vx-viz-canvas)"
                    strokeWidth={1}
                  />
                  {band.ranOutLabelX === null ? null : (
                    <text
                      className="font-mono font-semibold"
                      fill={stroke}
                      fontSize={9}
                      x={band.ranOutLabelX}
                      y={Math.max(plot.chartY + 10, band.y - 4)}
                    >
                      RAN OUT
                    </text>
                  )}
                </g>
              );
            })
          : null}
        <FailedBreakMarks marks={failedBreaks} />
      </g>

      {/* Right-edge current DOM bars */}
      <text
        className="font-mono"
        fill="var(--vx-viz-muted)"
        fontSize={9}
        textAnchor="start"
        x={plot.domX}
        y={plot.chartY - 3}
      >
        DOM
      </text>
      {plot.domBars.map((bar) => (
        <rect
          data-flow-heatmap-dom={bar.side}
          fill={bar.side === "bid" ? paletteTheme.bidDom : paletteTheme.askDom}
          fillOpacity={0.8}
          height={bar.height}
          key={bar.key}
          width={bar.width}
          x={bar.x}
          y={bar.y}
        />
      ))}

      {/* Inspection crosshair */}
      {crosshairX === null ? null : (
        <line
          data-flow-heatmap-crosshair=""
          stroke="currentColor"
          strokeDasharray="3 2"
          strokeOpacity={0.55}
          x1={crosshairX}
          x2={crosshairX}
          y1={plot.chartY}
          y2={plot.chartY + plot.chartHeight}
        />
      )}

      {/* Time axis ticks */}
      {plot.timeTicks.map((tick, idx) => (
        <text
          fill="currentColor"
          fillOpacity={0.72}
          fontSize={10}
          key={`${tick.label}-${idx}`}
          textAnchor="middle"
          x={tick.x}
          y={plot.chartY + plot.chartHeight + 16}
        >
          {tick.label}
        </text>
      ))}
    </svg>
  );
};

const WallsTable = ({
  rows,
  symbol,
}: Readonly<{ rows: readonly LiquidityWallRow[]; symbol: string }>) => {
  if (rows.length === 0) return null;
  return (
    <Table
      className="text-sm"
      containerClassName="max-h-64 max-w-full overflow-auto"
      containerProps={{
        "aria-label": `Persistent resting walls for ${symbol}`,
        role: "region",
        tabIndex: 0,
      }}
    >
      <TableCaption className="sr-only">
        Persistent resting liquidity walls of {symbol} in this window
      </TableCaption>
      <TableHeader>
        <TableRow>
          {LIQUIDITY_HEATMAP_WALL_HEADERS.map((header, index) => (
            <TableHead
              className={index >= 2 ? "text-right" : undefined}
              key={header}
              scope="col"
            >
              {header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow data-flow-heatmap-wall-row="" key={row.key}>
            <TableCell className="tabular-nums">{row.price}</TableCell>
            <TableCell>{row.side}</TableCell>
            <TableCell className="text-right tabular-nums">
              {row.size}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.persistence}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

const IcebergsTable = ({
  rows,
  symbol,
}: Readonly<{ rows: readonly LiquidityIcebergRow[]; symbol: string }>) => {
  if (rows.length === 0) return null;
  return (
    <div className="min-w-0 space-y-1.5" data-flow-heatmap-icebergs-table="">
      <p className="text-muted-foreground text-xs">
        Detected icebergs ({symbol}) · Heuristic Log-Normal prior · L2+tape
        inferred (no MBO) · research only
      </p>
      <Table
        className="text-sm"
        containerClassName="max-h-64 max-w-full overflow-auto"
        containerProps={{
          "aria-label": `Detected icebergs for ${symbol}`,
          role: "region",
          tabIndex: 0,
        }}
      >
        <TableCaption className="sr-only">
          Detected icebergs for {symbol}: Heuristic Log-Normal prior, L2+tape
          inferred (no MBO), research only
        </TableCaption>
        <TableHeader>
          <TableRow>
            {LIQUIDITY_HEATMAP_ICEBERG_HEADERS.map((header, index) => (
              <TableHead
                className={index >= 2 && index <= 3 ? "text-right" : undefined}
                key={header}
                scope="col"
              >
                {header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow data-flow-heatmap-iceberg-row={row.zone} key={row.key}>
              <TableCell className="tabular-nums">{row.price}</TableCell>
              <TableCell>{row.side}</TableCell>
              <TableCell className="text-right tabular-nums">
                {row.filledVsShown}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {row.estimatedHidden}
              </TableCell>
              <TableCell
                className="font-mono text-xs tabular-nums"
                style={{ color: ICEBERG_BAND_STROKE[row.zone] }}
              >
                {row.zoneStatus}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
};

const TradesTable = ({
  rows,
  symbol,
}: Readonly<{ rows: readonly LiquidityTradeRow[]; symbol: string }>) => {
  if (rows.length === 0) return null;
  return (
    <Table
      className="text-sm"
      containerClassName="max-h-64 max-w-full overflow-auto"
      containerProps={{
        "aria-label": `Recent large futures prints for ${symbol}`,
        role: "region",
        tabIndex: 0,
      }}
    >
      <TableCaption className="sr-only">
        Recent large futures prints of {symbol} in this window, newest first
      </TableCaption>
      <TableHeader>
        <TableRow>
          {LIQUIDITY_HEATMAP_TRADE_HEADERS.map((header, index) => (
            <TableHead
              className={index === 2 || index === 3 ? "text-right" : undefined}
              key={header}
              scope="col"
            >
              {header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow data-flow-heatmap-trade-row="" key={row.key}>
            <TableCell className="tabular-nums">{row.time}</TableCell>
            <TableCell>{row.side}</TableCell>
            <TableCell className="text-right tabular-nums">
              {row.price}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.size}
            </TableCell>
            <TableCell>{row.signing}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

const PersistentLevelsTable = ({
  rows,
  symbol,
}: Readonly<{ rows: readonly PersistentLevelRow[]; symbol: string }>) => {
  if (rows.length === 0) return null;
  return (
    <Table
      className="text-sm"
      containerClassName="max-h-64 max-w-full overflow-auto"
      containerProps={{
        "aria-label": `Persistent price levels for ${symbol}`,
        role: "region",
        tabIndex: 0,
      }}
    >
      <TableCaption className="sr-only">
        Price bins of {symbol} whose resting size is above the threshold in the
        newest column, hottest first
      </TableCaption>
      <TableHeader>
        <TableRow>
          {PERSISTENT_LEVEL_HEADERS.map((header, index) => (
            <TableHead
              className={index >= 2 ? "text-right" : undefined}
              key={header}
              scope="col"
            >
              {header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow data-flow-heatmap-persistent-row="" key={row.key}>
            <TableCell className="tabular-nums">{row.price}</TableCell>
            <TableCell>{row.side}</TableCell>
            <TableCell className="text-right tabular-nums">
              {row.size}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.relative}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.resting}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.weight}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

const ViewControls = ({
  bubbleSize,
  onBubbleSizeChange,
  onPaletteChange,
  onSettingsChange,
  onToggleFailedBreaks,
  onToggleHeatmap,
  onToggleIcebergs,
  onViewChange,
  palette,
  priceStep,
  settings,
  showFailedBreaks,
  showHeatmap,
  showIcebergs,
  view,
}: Readonly<{
  bubbleSize: BubbleSizeScale;
  onBubbleSizeChange: (next: BubbleSizeScale) => void;
  onPaletteChange: (next: HeatmapPalette) => void;
  onSettingsChange: (next: PersistenceSettings) => void;
  onToggleFailedBreaks: () => void;
  onToggleHeatmap: () => void;
  onToggleIcebergs: () => void;
  onViewChange: (next: HeatmapView) => void;
  palette: HeatmapPalette;
  priceStep: number;
  settings: PersistenceSettings;
  /** Null hides the toggle: the symbol has no failed-break rule. */
  showFailedBreaks: boolean | null;
  showHeatmap: boolean;
  showIcebergs: boolean;
  view: HeatmapView;
}>) => {
  const horizonId = useId();
  const binId = useId();
  const thresholdId = useId();
  const bubbleSizeId = useId();
  const paletteId = useId();
  return (
    <div
      className="flex flex-wrap items-end gap-3"
      data-flow-heatmap-controls=""
    >
      <fieldset className="inline-flex gap-1 rounded-md border border-border p-0.5">
        <legend className="sr-only">Heatmap view</legend>
        {HEATMAP_VIEW_OPTIONS.map((option) => (
          <Button
            aria-pressed={option.value === view}
            className="min-h-11"
            data-flow-heatmap-view={option.value}
            key={option.value}
            onClick={() => onViewChange(option.value)}
            size="sm"
            type="button"
            variant={option.value === view ? "secondary" : "ghost"}
          >
            {option.label}
          </Button>
        ))}
      </fieldset>
      <Button
        aria-pressed={showHeatmap}
        className="min-h-11 min-w-11"
        data-flow-heatmap-visibility=""
        onClick={onToggleHeatmap}
        size="sm"
        type="button"
        variant={showHeatmap ? "secondary" : "outline"}
      >
        {showHeatmap ? "Heatmap: On" : "Heatmap: Off"}
      </Button>
      <Button
        aria-pressed={showIcebergs}
        className="min-h-11 min-w-11"
        data-flow-heatmap-icebergs-toggle=""
        onClick={onToggleIcebergs}
        size="sm"
        type="button"
        variant={showIcebergs ? "secondary" : "outline"}
      >
        {showIcebergs ? "Icebergs: On" : "Icebergs: Off"}
      </Button>
      {showFailedBreaks === null ? null : (
        <Button
          aria-pressed={showFailedBreaks}
          className="min-h-11 min-w-11"
          data-flow-heatmap-failed-breaks-toggle=""
          onClick={onToggleFailedBreaks}
          size="sm"
          type="button"
          variant={showFailedBreaks ? "secondary" : "outline"}
        >
          {showFailedBreaks ? "Failed breaks: On" : "Failed breaks: Off"}
        </Button>
      )}
      <div className="space-y-1">
        <label
          className="block text-muted-foreground text-xs"
          htmlFor={bubbleSizeId}
        >
          Bubble size
        </label>
        <TerminalSelect
          ariaLabel="Bubble size"
          id={bubbleSizeId}
          onChange={(next) => onBubbleSizeChange(next as BubbleSizeScale)}
          options={BUBBLE_SIZE_OPTIONS.map((option) => ({
            label: option.label,
            value: option.value,
          }))}
          size="compact"
          triggerDataAttrs={{ "data-flow-heatmap-bubble-size": "" }}
          value={bubbleSize}
        />
      </div>
      <div className="space-y-1">
        <label
          className="block text-muted-foreground text-xs"
          htmlFor={paletteId}
        >
          Palette
        </label>
        <TerminalSelect
          ariaLabel="Palette"
          id={paletteId}
          onChange={(next) => onPaletteChange(next as HeatmapPalette)}
          options={HEATMAP_PALETTE_OPTIONS.map((option) => ({
            label: option.label,
            value: option.value,
          }))}
          size="compact"
          triggerDataAttrs={{ "data-flow-heatmap-palette": "" }}
          value={palette}
        />
      </div>
      {view === "persistent" ? (
        <>
          <div className="space-y-1">
            <label
              className="block text-muted-foreground text-xs"
              htmlFor={horizonId}
            >
              Full heat after
            </label>
            <TerminalSelect
              ariaLabel="Full heat after"
              id={horizonId}
              onChange={(next) =>
                onSettingsChange({
                  ...settings,
                  horizonMinutes: Number(next) as PersistenceHorizonMinutes,
                })
              }
              options={PERSISTENCE_HORIZON_OPTIONS.map((option) => ({
                label: option.label,
                value: String(option.minutes),
              }))}
              size="compact"
              triggerDataAttrs={{ "data-flow-heatmap-horizon": "" }}
              value={String(settings.horizonMinutes)}
            />
          </div>
          <div className="space-y-1">
            <label
              className="block text-muted-foreground text-xs"
              htmlFor={binId}
            >
              Price bin
            </label>
            <TerminalSelect
              ariaLabel="Price bin"
              id={binId}
              onChange={(next) =>
                onSettingsChange({
                  ...settings,
                  binPoints: Number(next) as PersistenceBinPoints,
                })
              }
              options={PERSISTENCE_BIN_OPTIONS.map((option) => ({
                label: persistenceBinLabel(option, priceStep),
                value: String(option.points),
              }))}
              size="compact"
              triggerDataAttrs={{ "data-flow-heatmap-bin": "" }}
              value={String(settings.binPoints)}
            />
          </div>
          <div className="space-y-1">
            <label
              className="block text-muted-foreground text-xs"
              htmlFor={thresholdId}
            >
              Show bins
            </label>
            <TerminalSelect
              ariaLabel="Show bins"
              id={thresholdId}
              onChange={(next) =>
                onSettingsChange({
                  ...settings,
                  thresholdRatio: Number(next) as PersistenceThresholdRatio,
                })
              }
              options={PERSISTENCE_THRESHOLD_OPTIONS.map((option) => ({
                label: option.label,
                value: String(option.ratio),
              }))}
              size="compact"
              triggerDataAttrs={{ "data-flow-heatmap-threshold": "" }}
              value={String(settings.thresholdRatio)}
            />
          </div>
        </>
      ) : null}
    </div>
  );
};

/** The toggle and the marks of the failed-break layer; `shown` is null when the symbol has no rule. */
const useFailedBreakLayer = (
  document: FlowLiquidityHeatmap,
  plot: LiquidityHeatmapPlot,
  view: FailedBreaksView | null
) => {
  const [on, setOn] = useState(true);
  const visible = on ? view : null;
  const marks = useMemo(
    () => failedBreakMarks(document, plot, visible?.document ?? null),
    [document, plot, visible]
  );
  return {
    marks,
    shown: view === null ? null : on,
    toggle: () => setOn((current) => !current),
    view: visible,
  };
};

const HeatmapDocument = ({
  document,
  failedBreaks,
  refreshMs,
}: Readonly<{
  document: FlowLiquidityHeatmap;
  failedBreaks: FailedBreaksView | null;
  refreshMs: number;
}>) => {
  const captionId = useId();
  const [view, setView] = useState<HeatmapView>("depth");
  const [settings, setSettings] = useState<PersistenceSettings>(
    DEFAULT_PERSISTENCE_SETTINGS
  );
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showIcebergs, setShowIcebergs] = useState(true);
  const [bubbleSize, setBubbleSize] = useState<BubbleSizeScale>("standard");
  const [palette, setPalette] = useState<HeatmapPalette>("bookmap");
  const paletteTheme = HEATMAP_PALETTES[palette];
  const depthPlot = useMemo(
    () => buildLiquidityHeatmapPlot(document, bubbleSize),
    [bubbleSize, document]
  );
  const layer = useMemo(
    () => heatmapLayer(document, depthPlot, view, settings, palette),
    [depthPlot, document, palette, settings, view]
  );
  const plot = useMemo(
    () => ({ ...depthPlot, cells: layer.cells }),
    [depthPlot, layer.cells]
  );
  const breaks = useFailedBreakLayer(document, depthPlot, failedBreaks);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const badge = captureBadge(document.capture);
  const walls = useMemo(() => wallRows(document), [document]);
  const trades = useMemo(() => tradeRows(document), [document]);
  const icebergs = useMemo(() => icebergRows(document), [document]);
  const activeIndex =
    selectedIndex !== null && selectedIndex < plot.columnCount
      ? selectedIndex
      : plot.defaultInspectIndex;
  const inspection =
    activeIndex === null ? null : inspectColumnSummary(document, activeIndex);
  const persistentLabel =
    layer.persistent === null || activeIndex === null
      ? null
      : persistentInspectLabel(layer.persistent, activeIndex);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (plot.columnCount === 0) return;
    const base = activeIndex ?? 0;
    const next = nextKeyIndex(event.key, base, plot.columnCount);
    if (next === null) return;
    event.preventDefault();
    setSelectedIndex(next === "clear" ? null : next);
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || plot.columnCount === 0) return;
    const leftRatio = plot.chartX / plot.width;
    const spanRatio = plot.chartWidth / plot.width;
    const relX = (event.clientX - rect.left) / rect.width;
    const chartRatio = (relX - leftRatio) / spanRatio;
    setSelectedIndex(columnIndexFromRatio(plot.columnCount, chartRatio));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={badge.tone}>{badge.label}</StatusBadge>
        <p className="text-muted-foreground" data-flow-heatmap-status="">
          {depthStatusLine(document)}
        </p>
      </div>

      <ViewControls
        bubbleSize={bubbleSize}
        onBubbleSizeChange={setBubbleSize}
        onPaletteChange={setPalette}
        onSettingsChange={setSettings}
        onToggleFailedBreaks={breaks.toggle}
        onToggleHeatmap={() => setShowHeatmap((current) => !current)}
        onToggleIcebergs={() => setShowIcebergs((current) => !current)}
        onViewChange={setView}
        palette={palette}
        priceStep={document.priceStep}
        settings={settings}
        showFailedBreaks={breaks.shown}
        showHeatmap={showHeatmap}
        showIcebergs={showIcebergs}
        view={view}
      />
      {layer.horizonNote === null ? null : (
        <p
          className="text-muted-foreground text-xs"
          data-flow-heatmap-horizon-note=""
          role="status"
        >
          {layer.horizonNote}
        </p>
      )}

      {document.totals.recordedColumns === 0 ? (
        <p className="text-sm" data-flow-heatmap-empty="" role="status">
          {LIQUIDITY_HEATMAP_EMPTY}
        </p>
      ) : (
        <figure className="space-y-2">
          <figcaption
            className="sr-only"
            data-flow-heatmap-caption=""
            id={captionId}
          >
            {layer.caption}
          </figcaption>
          <HeatmapLegend
            failedBreaks={breaks.view !== null}
            paletteTheme={paletteTheme}
            showHeatmap={showHeatmap}
            stops={layer.legendStops}
            title={layer.legendTitle}
          />
          <div
            aria-describedby={captionId}
            aria-label={`Inspect ${document.symbol} liquidity heatmap columns with Left, Right, Home, End, or Escape`}
            aria-valuemax={plot.columnCount}
            aria-valuemin={1}
            aria-valuenow={(activeIndex ?? 0) + 1}
            aria-valuetext={
              inspection === null
                ? undefined
                : `${inspection.timeLabel}, ${inspection.captureLabel}, bid ${inspection.bestBidLabel}, ask ${inspection.bestAskLabel}, mid ${inspection.midLabel}, tape ${inspection.bubbleSummaryLabel}, top wall ${inspection.topLevelLabel}${persistentLabel === null ? "" : `, hottest level ${persistentLabel}`}`
            }
            className="overflow-x-auto rounded-md border border-border bg-card p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-flow-heatmap-interactive=""
            onKeyDown={handleKeyDown}
            onPointerLeave={() => setSelectedIndex(null)}
            role="slider"
            tabIndex={0}
          >
            <HeatmapSvg
              failedBreaks={breaks.marks}
              inspectIndex={activeIndex}
              onPointerMove={handlePointerMove}
              paletteTheme={paletteTheme}
              plot={plot}
              showHeatmap={showHeatmap}
              showIcebergs={showIcebergs}
            />
          </div>
          <InspectionStrip
            inspection={inspection}
            persistentLabel={persistentLabel}
          />
        </figure>
      )}

      <p className="text-muted-foreground text-xs" data-flow-heatmap-rule="">
        {layer.ruleLine}
      </p>

      <FailedBreaksSection refreshMs={refreshMs} view={breaks.view} />

      {layer.levelsNote === null ||
      document.totals.recordedColumns === 0 ? null : (
        <p className="text-sm" data-flow-heatmap-levels-note="">
          {layer.levelsNote}
        </p>
      )}

      {(layer.persistentRows ?? walls).length > 0 || trades.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="min-w-0">
            {layer.persistentRows === null ? (
              <WallsTable rows={walls} symbol={document.symbol} />
            ) : (
              <PersistentLevelsTable
                rows={layer.persistentRows}
                symbol={document.symbol}
              />
            )}
          </div>
          <div className="min-w-0">
            <TradesTable rows={trades} symbol={document.symbol} />
          </div>
        </div>
      ) : null}

      <IcebergsTable rows={icebergs} symbol={document.symbol} />
    </div>
  );
};

/**
 * Three states: loading (no document and no failure), failed (error alert; last document stays
 * below when present), and document.
 */
export const FlowLiquidityHeatmapPanel = ({
  document,
  failedBreaks = null,
  failure,
  refreshMs,
  symbol,
}: Readonly<{
  document: FlowLiquidityHeatmap | null;
  /** Null when the symbol has no failed-break rule or the reader may not see it. */
  failedBreaks?: FailedBreaksView | null;
  failure: FlowLiquidityHeatmapFailure | null;
  refreshMs: number;
  symbol: FlowSymbol;
}>) => {
  const state = ((): "failed" | "document" | "loading" => {
    if (failure !== null) return "failed";
    return document === null ? "loading" : "document";
  })();

  return (
    <Panel title={liquidityHeatmapTitle(symbol)}>
      <div
        className={document === null ? "min-h-96 space-y-4" : "space-y-4"}
        data-flow-heatmap={heatmapSymbolOf(symbol)}
        data-flow-heatmap-state={state}
      >
        {failure === null ? null : (
          <p className="text-sm" data-flow-heatmap-error="" role="alert">
            {`${loadFailedLabel(failure.failedAt)} · Liquidity heatmap not loaded: ${failure.code}: ${failure.message} · retrying every ${Math.round(refreshMs / 1000)} s`}
          </p>
        )}
        {state === "loading" ? (
          <p className="text-muted-foreground text-sm" role="status">
            {LIQUIDITY_HEATMAP_LOADING}
          </p>
        ) : null}
        {document === null ? null : (
          <HeatmapDocument
            document={document}
            failedBreaks={failedBreaks}
            refreshMs={refreshMs}
          />
        )}
      </div>
    </Panel>
  );
};
