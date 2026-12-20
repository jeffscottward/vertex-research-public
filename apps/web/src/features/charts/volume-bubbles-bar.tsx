"use client";

import { cn } from "@darkfactory/ui";
import { TerminalSelect } from "../../components/portal/terminal-controls.tsx";
import { formatBigNumber } from "./chart-indicators.ts";
import { CHART_BUTTON } from "./chart-ui.ts";
import { footprintSourceLabel } from "./footprint-overlay.ts";
import type { DataWindowRow } from "./market-bars.ts";
import type {
  ChartFootprintBar,
  ChartVolumeBubble,
  CrosshairDetail,
  FootprintOverlayModel,
  VolumeBubbleOpacity,
  VolumeBubbleSideFilter,
  VolumeBubblesConfig,
  VolumeBubblesModel,
  VolumeBubbleThreshold,
} from "./types.ts";
import {
  VOLUME_BUBBLE_OPACITIES,
  VOLUME_BUBBLE_SIDES,
  VOLUME_BUBBLE_THRESHOLDS,
} from "./volume-bubbles-overlay.ts";

const THRESHOLD_LABELS: Readonly<Record<VolumeBubbleThreshold, string>> =
  Object.freeze({
    0: "All",
    1.5: "≥ 1.5×",
    2: "≥ 2×",
    3: "≥ 3×",
  });

const SIDE_LABELS: Readonly<Record<VolumeBubbleSideFilter, string>> =
  Object.freeze({
    all: "All sides",
    buy: "Buy only",
    sell: "Sell only",
  });

export type VolumeBubblesBarProps = Readonly<{
  config: VolumeBubblesConfig;
  onChange: (next: VolumeBubblesConfig) => void;
  model: VolumeBubblesModel | null;
  hasVolume: boolean;
  onLoadTicks?: (() => void) | undefined;
  ticksLoading?: boolean | undefined;
  ticksError?: string | null | undefined;
}>;

/**
 * Compact 44x44 px accessible controls for the Orderflow Volume Bubbles overlay:
 * minimum-size threshold, opacity, side filter, honest source disclosure badge,
 * and optional lazy IBKR tick-upgrade button.
 */
export const VolumeBubblesBar = ({
  config,
  onChange,
  model,
  hasVolume,
  onLoadTicks,
  ticksLoading = false,
  ticksError = null,
}: VolumeBubblesBarProps) => {
  if (!config.enabled) return null;

  return (
    <div
      aria-label="Volume bubbles settings"
      className="flex flex-wrap items-center gap-2 border-border border-y bg-muted/25 px-3 py-1.5 text-xs sm:px-4"
      data-volume-bubbles-controls=""
      role="group"
    >
      <div className="flex items-center gap-1.5">
        <span className="text-muted-foreground">Min size</span>
        <TerminalSelect
          ariaLabel="Bubble minimum size"
          className="min-w-20"
          onChange={(value) =>
            onChange({
              ...config,
              minMultiple: Number(value) as VolumeBubbleThreshold,
            })
          }
          options={VOLUME_BUBBLE_THRESHOLDS.map((value) => ({
            label: THRESHOLD_LABELS[value],
            value: String(value),
          }))}
          size="compact"
          triggerDataAttrs={{ "data-bubble-threshold": "" }}
          value={String(config.minMultiple)}
        />
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-muted-foreground">Opacity</span>
        <TerminalSelect
          ariaLabel="Bubble opacity"
          className="min-w-20"
          onChange={(value) =>
            onChange({
              ...config,
              opacity: Number(value) as VolumeBubbleOpacity,
            })
          }
          options={VOLUME_BUBBLE_OPACITIES.map((value) => ({
            label: `${Math.round(value * 100)}%`,
            value: String(value),
          }))}
          size="compact"
          triggerDataAttrs={{ "data-bubble-opacity": "" }}
          value={String(config.opacity)}
        />
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-muted-foreground">Side</span>
        <TerminalSelect
          ariaLabel="Bubble side filter"
          className="min-w-24"
          onChange={(value) =>
            onChange({ ...config, side: value as VolumeBubbleSideFilter })
          }
          options={VOLUME_BUBBLE_SIDES.map((value) => ({
            label: SIDE_LABELS[value],
            value,
          }))}
          size="compact"
          triggerDataAttrs={{ "data-bubble-side": "" }}
          value={config.side}
        />
      </div>
      {hasVolume && model !== null ? (
        <span
          className="rounded border border-border bg-card px-2 py-1 font-mono text-muted-foreground text-xs"
          data-bubble-source={model.source}
          role="status"
        >
          {footprintSourceLabel(model.source)} · {model.visibleCount}/
          {model.totalCount}
        </span>
      ) : (
        <span
          className="text-muted-foreground text-xs"
          data-bubble-empty=""
          role="status"
        >
          No volume data for this instrument
        </span>
      )}
      {onLoadTicks !== undefined && hasVolume && model?.source !== "ticks" ? (
        <button
          className={CHART_BUTTON}
          data-load-ibkr-ticks=""
          disabled={ticksLoading}
          onClick={onLoadTicks}
          type="button"
        >
          {ticksLoading ? "Loading IBKR ticks…" : "Load IBKR ticks"}
        </button>
      ) : null}
      {ticksError !== null && ticksError !== "" ? (
        <span
          className="text-destructive text-xs"
          data-ticks-error=""
          role="alert"
        >
          {ticksError}
        </span>
      ) : null}
    </div>
  );
};

export type FootprintStatusBarProps = Readonly<{
  model: FootprintOverlayModel | null;
  hasVolume: boolean;
  pricePrecision: number;
  onLoadTicks?: (() => void) | undefined;
  ticksLoading?: boolean | undefined;
  ticksError?: string | null | undefined;
}>;

/** Compact status & lazy IBKR tick-upgrade strip shown in Footprint mode when Bubbles bar is hidden. */
export const FootprintStatusBar = ({
  model,
  hasVolume,
  pricePrecision,
  onLoadTicks,
  ticksLoading = false,
  ticksError = null,
}: FootprintStatusBarProps) => (
  <div
    aria-label="Footprint status"
    className="flex flex-wrap items-center gap-2 border-border border-y bg-muted/25 px-3 py-1.5 text-xs sm:px-4"
    data-footprint-status-bar=""
    role="group"
  >
    {hasVolume && model !== null ? (
      <span
        className="rounded border border-border bg-card px-2 py-1 font-mono text-muted-foreground text-xs"
        data-footprint-source={model.source}
        role="status"
      >
        Footprint · {footprintSourceLabel(model.source)}
        {model.sessionProfile.poc === null
          ? ""
          : ` · Session POC ${model.sessionProfile.poc.toFixed(pricePrecision)}`}
      </span>
    ) : (
      <span
        className="text-muted-foreground text-xs"
        data-footprint-empty=""
        role="status"
      >
        No volume data for this instrument
      </span>
    )}
    {onLoadTicks !== undefined && hasVolume && model?.source !== "ticks" ? (
      <button
        className={CHART_BUTTON}
        data-load-ibkr-ticks=""
        disabled={ticksLoading}
        onClick={onLoadTicks}
        type="button"
      >
        {ticksLoading ? "Loading IBKR ticks…" : "Load IBKR ticks"}
      </button>
    ) : null}
    {ticksError !== null && ticksError !== "" ? (
      <span
        className="text-destructive text-xs"
        data-ticks-error=""
        role="alert"
      >
        {ticksError}
      </span>
    ) : null}
  </div>
);

/**
 * Keyboard & screen-reader parity rows appended to the Data Window for active
 * Footprint bar and hovered/active Volume Bubble details.
 */
export const orderflowDataWindowRows = (
  footprintModel: FootprintOverlayModel | null,
  activeBarIndex: number,
  hoveredBubble: ChartVolumeBubble | null,
  bubblesModel: VolumeBubblesModel | null,
  pricePrecision: number
): readonly DataWindowRow[] => {
  const rows: DataWindowRow[] = [];
  if (footprintModel !== null) {
    const bar: ChartFootprintBar | undefined = footprintModel.bars.find(
      (entry) => entry.barIndex === activeBarIndex
    );
    rows.push({
      label: "Footprint source",
      value: footprintSourceLabel(footprintModel.source),
    });
    if (bar !== undefined) {
      const sign = bar.delta > 0 ? "+" : "";
      rows.push(
        {
          label: "Bar buy / sell",
          value: `${formatBigNumber(Math.round(bar.buyVolume))} / ${formatBigNumber(Math.round(bar.sellVolume))}`,
        },
        {
          label: "Bar delta",
          value: `${sign}${formatBigNumber(Math.round(bar.delta))}`,
        },
        {
          label: "Bar POC",
          value:
            bar.poc === null
              ? "no volume at bar levels"
              : bar.poc.toFixed(pricePrecision),
        }
      );
      if (bar.stackedImbalanceCount > 0) {
        rows.push({
          label: "Stacked imbalances",
          value: String(bar.stackedImbalanceCount),
        });
      }
    }
    if (footprintModel.sessionProfile.poc !== null) {
      const { poc, val, vah } = footprintModel.sessionProfile;
      rows.push({
        label: "Session VP",
        value:
          val !== null && vah !== null
            ? `POC ${poc.toFixed(pricePrecision)} · VA ${val.toFixed(pricePrecision)}–${vah.toFixed(pricePrecision)}`
            : `POC ${poc.toFixed(pricePrecision)}`,
      });
    }
  }
  const activeBubble =
    hoveredBubble ??
    bubblesModel?.bubbles.find((entry) => entry.barIndex === activeBarIndex) ??
    null;
  if (activeBubble !== null) {
    const sign = activeBubble.delta > 0 ? "+" : "";
    const sideLabel =
      activeBubble.side === "buy"
        ? "Buy"
        : activeBubble.side === "sell"
          ? "Sell"
          : "Balanced";
    rows.push({
      label: "Volume bubble",
      value: `${sideLabel} ${formatBigNumber(Math.round(activeBubble.volume))} (${activeBubble.sizeMultiple.toFixed(1)}× · Δ ${sign}${formatBigNumber(Math.round(activeBubble.delta))} · ${activeBubble.source === "ticks" ? "Tick-signed" : "OHLCV est."})`,
    });
  }
  return rows;
};
export type VolumeBubbleTooltipProps = Readonly<{
  bubble: ChartVolumeBubble | null;
  detail: CrosshairDetail | null;
  pricePrecision: number;
}>;

const TOOLTIP_WIDTH = 224;
const TOOLTIP_HEIGHT = 144;

const formatBubbleTimestampUtc = (timestamp: number): string => {
  const iso = new Date(timestamp).toISOString();
  const date = iso.slice(0, 10);
  const clock = iso.slice(11, 19);
  return clock === "00:00:00" ? `${date} UTC` : `${date} ${clock} UTC`;
};

/**
 * Non-blocking floating hover card positioned inside the outer chart wrapper (never clipped
 * by CandleCanvas's overflow-hidden container). Clamps to pane bounds and auto-flips near
 * right/bottom edges.
 */
export const VolumeBubbleTooltip = ({
  bubble,
  detail,
  pricePrecision,
}: VolumeBubbleTooltipProps) => {
  if (bubble === null || detail === null) return null;

  const preferLeft =
    detail.paneWidth > 0 && detail.x + TOOLTIP_WIDTH + 20 > detail.paneWidth;
  const left = Math.max(
    8,
    preferLeft ? detail.x - TOOLTIP_WIDTH - 14 : detail.x + 14
  );
  const preferAbove =
    detail.paneHeight > 0 && detail.y + TOOLTIP_HEIGHT + 16 > detail.paneHeight;
  const top = Math.max(
    8,
    preferAbove ? detail.y - TOOLTIP_HEIGHT - 12 : detail.y + 12
  );

  const sideTitle =
    bubble.side === "buy"
      ? "▲ Aggressive Buy"
      : bubble.side === "sell"
        ? "▼ Aggressive Sell"
        : "● Balanced";
  const sideClass =
    bubble.side === "buy"
      ? "text-[var(--vx-viz-bull)]"
      : bubble.side === "sell"
        ? "text-[var(--vx-viz-bear)]"
        : "text-muted-foreground";
  const deltaSign = bubble.delta > 0 ? "+" : "";
  const sourceLabel = bubble.source === "ticks" ? "Tick-signed" : "OHLCV est.";

  return (
    <div
      className="pointer-events-none absolute z-30 w-56 rounded-md border border-border-strong bg-popover/95 p-2.5 text-popover-foreground text-xs shadow-md"
      data-volume-bubble-tooltip={bubble.id}
      style={{ left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={cn("font-semibold", sideClass)}>{sideTitle}</span>
        <span className="font-mono text-muted-foreground">
          {bubble.sizeMultiple.toFixed(1)}× med
        </span>
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums">
        <dt className="text-muted-foreground">Price</dt>
        <dd className="text-right">{bubble.price.toFixed(pricePrecision)}</dd>
        <dt className="text-muted-foreground">Volume</dt>
        <dd className="text-right">
          {formatBigNumber(Math.round(bubble.volume))}
        </dd>
        <dt className="text-muted-foreground">Buy / Sell</dt>
        <dd className="text-right">
          {formatBigNumber(Math.round(bubble.buyVolume))} /{" "}
          {formatBigNumber(Math.round(bubble.sellVolume))}
        </dd>
        {bubble.unsignedVolume > 0 ? (
          <>
            <dt className="text-muted-foreground">Unsigned</dt>
            <dd className="text-right">
              {formatBigNumber(Math.round(bubble.unsignedVolume))}
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Delta</dt>
        <dd className={cn("text-right", sideClass)}>
          {deltaSign}
          {formatBigNumber(Math.round(bubble.delta))}
        </dd>
        <dt className="text-muted-foreground">Time</dt>
        <dd className="text-right">
          {formatBubbleTimestampUtc(bubble.timestamp)}
        </dd>
        <dt className="text-muted-foreground">Source</dt>
        <dd className="text-right text-muted-foreground">{sourceLabel}</dd>
      </dl>
    </div>
  );
};
