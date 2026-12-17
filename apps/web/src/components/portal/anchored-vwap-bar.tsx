"use client";

// Compact Anchored VWAP (YTD / Swing Low / Swing High / Custom Date) + FINRA short-interest strip
// for /charts. Research and display context only; never authorizes or places an order.

import { Input, StatusBadge } from "@darkfactory/ui";
import { useId, useMemo } from "react";

import {
  type AnchoredVwapAnchor,
  type AnchoredVwapTimeZone,
  type AnchoredVwapBar as AvwapBar,
  summarizeAnchoredVwap,
} from "../../features/charts/anchored-vwap.ts";
import {
  ANCHOR_MODE_OPTIONS,
  type AnchoredVwapMode,
  buildAnchoredVwapView,
  type FinraShortsLoadState,
} from "./anchored-vwap-view-model.ts";
import { TerminalSelect } from "./terminal-controls.tsx";

export interface AnchoredVwapBarProps {
  readonly bars: readonly AvwapBar[];
  readonly customDate: string;
  readonly mode: AnchoredVwapMode;
  readonly onCustomDate: (date: string) => void;
  readonly onMode: (mode: AnchoredVwapMode) => void;
  readonly priceDigits: number;
  readonly shortsState: FinraShortsLoadState;
  readonly symbol: string;
  readonly timeZone?: AnchoredVwapTimeZone;
}

export const AnchoredVwapBar = ({
  bars,
  customDate,
  mode,
  onCustomDate,
  onMode,
  priceDigits,
  shortsState,
  symbol,
  timeZone,
}: AnchoredVwapBarProps) => {
  const modeId = useId();
  const dateId = useId();
  const anchor = useMemo<AnchoredVwapAnchor>(
    () =>
      mode === "custom" ? { date: customDate, kind: "custom" } : { kind: mode },
    [customDate, mode]
  );
  const summary = useMemo(
    () => summarizeAnchoredVwap(bars, anchor, timeZone),
    [bars, anchor, timeZone]
  );
  const view = useMemo(
    () =>
      buildAnchoredVwapView({
        mode,
        priceDigits,
        shortsState,
        summary,
        symbol,
      }),
    [mode, priceDigits, shortsState, summary, symbol]
  );

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-border border-b px-3 py-2 text-xs sm:px-4"
      data-anchored-vwap-bar=""
    >
      <div className="flex flex-wrap items-center gap-2">
        <label
          className="whitespace-nowrap font-medium text-muted-foreground"
          htmlFor={modeId}
        >
          Anchored VWAP
        </label>
        <TerminalSelect
          ariaLabel="Anchored VWAP anchor"
          id={modeId}
          onChange={(value) => onMode(value as AnchoredVwapMode)}
          options={ANCHOR_MODE_OPTIONS}
          size="compact"
          value={mode}
        />
        {mode === "custom" ? (
          <Input
            aria-label="Custom AVWAP anchor date"
            className="h-8 w-36 font-mono text-xs"
            data-avwap-custom-date=""
            id={dateId}
            onChange={(event) => onCustomDate(event.target.value)}
            placeholder="YYYY-MM-DD"
            type="date"
            value={customDate}
          />
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge data-avwap-badge="" status={view.badgeTone}>
          {view.badgeText}
        </StatusBadge>
        <span className="font-mono font-semibold" data-avwap-value="">
          {view.avwapText}
        </span>
        <span
          className="font-mono text-muted-foreground"
          data-avwap-distance=""
        >
          {view.distanceText}
        </span>
        <span className="text-muted-foreground" data-avwap-anchor="">
          {view.anchorLabel}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
        <span data-avwap-finra="">{view.finraText}</span>
        {view.overlayNote === null ? null : (
          <span data-avwap-overlay-note="">{view.overlayNote}</span>
        )}
        {view.partialYearNote === null ? null : (
          <span data-avwap-partial-year="">{view.partialYearNote}</span>
        )}
        {view.finraDisclosure === null ? null : (
          <span
            className="text-muted-foreground"
            data-avwap-finra-disclosure=""
          >
            {view.finraDisclosure}
          </span>
        )}
      </div>
    </div>
  );
};
