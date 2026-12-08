// What: interactive Call/Put/Net GEX strike-bar profile with hedged dealer regime banner,
// +/-1σ expected move bounds, and clickable strike detail inspector.
// Used by: apps/web/src/components/portal/options-analytics-panel.tsx.
// Research view only: never places, changes, or cancels an order.
"use client";

import type { ExposureSection, GexContext } from "@darkfactory/api";
import { Button, cn } from "@darkfactory/ui";
import { useState } from "react";

import {
  buildGexStrikeProfileView,
  GEX_PROFILE_MODE_LABELS,
  GEX_PROFILE_MODES,
  type GexProfileMode,
  type GexRegimeTone,
  type GexStrikeBadgeKind,
  type GexStrikeRowView,
} from "../../features/options-analytics/gex-strike-profile-model.ts";
import { formatExposure } from "../../features/options-heatmap/view-model.ts";
import {
  VERTEX_VIZ_CANVAS_CLASS,
  VERTEX_VIZ_SURFACE_CLASS,
  VERTEX_VIZ_VARS,
} from "../../features/viz/vertex-viz-tokens.ts";

export interface GexStrikeProfilePanelProps {
  readonly context: GexContext;
  readonly section: ExposureSection;
  readonly spot: number | null;
}

const BANNER_CLASS: Readonly<Record<GexRegimeTone, string>> = {
  negative:
    "border-[var(--vx-viz-bear)]/50 bg-[var(--vx-viz-surface)] text-[var(--vx-viz-ink)]",
  neutral:
    "border-[var(--vx-viz-grid)] bg-[var(--vx-viz-surface)] text-[var(--vx-viz-ink)]",
  positive:
    "border-[var(--vx-viz-bull)]/50 bg-[var(--vx-viz-surface)] text-[var(--vx-viz-ink)]",
};

const BADGE_CLASS: Readonly<Record<GexStrikeBadgeKind, string>> = {
  "call-wall":
    "border-[var(--vx-viz-bull)]/60 text-[var(--vx-viz-bull)] bg-[var(--vx-viz-canvas)]",
  "em-high":
    "border-[var(--vx-viz-cyan)]/50 text-[var(--vx-viz-cyan)] bg-[var(--vx-viz-canvas)]",
  "em-low":
    "border-[var(--vx-viz-cyan)]/50 text-[var(--vx-viz-cyan)] bg-[var(--vx-viz-canvas)]",
  flip: "border-[var(--vx-viz-cyan)] text-[var(--vx-viz-cyan)] bg-[var(--vx-viz-canvas)]",
  king: "border-[var(--vx-viz-gold)] text-[var(--vx-viz-gold)] bg-[var(--vx-viz-canvas)]",
  "put-wall":
    "border-[var(--vx-viz-bear)]/60 text-[var(--vx-viz-bear)] bg-[var(--vx-viz-canvas)]",
  spot: "border-[var(--vx-viz-gold)] bg-[var(--vx-viz-surface)] text-[var(--vx-viz-gold)]",
};

const NOT_COMPUTED = "not computed";

const rowMetricLabel = (
  row: GexStrikeRowView,
  mode: GexProfileMode
): string => {
  if (mode === "call") {
    return row.callGex === null ? NOT_COMPUTED : formatExposure(row.callGex);
  }
  if (mode === "put") {
    return row.putGex === null ? NOT_COMPUTED : formatExposure(row.putGex);
  }
  return row.gex === null ? NOT_COMPUTED : formatExposure(row.gex);
};

const StrikeBars = ({
  row,
  mode,
}: Readonly<{ row: GexStrikeRowView; mode: GexProfileMode }>) => {
  if (mode === "split") {
    return (
      <div
        aria-hidden="true"
        className="grid flex-1 grid-cols-2 items-center gap-0.5"
      >
        <div className="flex justify-end">
          <div
            className="h-3 rounded-l-sm bg-[var(--vx-viz-bear)]"
            style={{ width: `${row.putBarPct}%` }}
          />
        </div>
        <div className="flex justify-start">
          <div
            className="h-3 rounded-r-sm bg-[var(--vx-viz-bull)]"
            style={{ width: `${row.callBarPct}%` }}
          />
        </div>
      </div>
    );
  }
  if (mode === "call") {
    return (
      <div aria-hidden="true" className="flex flex-1 items-center">
        <div
          className="h-3 rounded-sm bg-[var(--vx-viz-bull)]"
          style={{ width: `${row.callBarPct}%` }}
        />
      </div>
    );
  }
  if (mode === "put") {
    return (
      <div aria-hidden="true" className="flex flex-1 items-center">
        <div
          className="h-3 rounded-sm bg-[var(--vx-viz-bear)]"
          style={{ width: `${row.putBarPct}%` }}
        />
      </div>
    );
  }
  const isNegative = (row.gex ?? 0) < 0;
  return (
    <div
      aria-hidden="true"
      className="grid flex-1 grid-cols-2 items-center gap-0.5"
    >
      <div className="flex justify-end">
        {isNegative ? (
          <div
            className="h-3 rounded-l-sm bg-[var(--vx-viz-bear)]"
            style={{ width: `${row.netBarPct}%` }}
          />
        ) : null}
      </div>
      <div className="flex justify-start">
        {isNegative ? null : (
          <div
            className="h-3 rounded-r-sm bg-[var(--vx-viz-bull)]"
            style={{ width: `${row.netBarPct}%` }}
          />
        )}
      </div>
    </div>
  );
};

export const GexStrikeProfilePanel = ({
  section,
  context,
  spot,
}: GexStrikeProfilePanelProps) => {
  const [mode, setMode] = useState<GexProfileMode>("split");
  const [selectedStrike, setSelectedStrike] = useState<number | null>(null);

  const view = buildGexStrikeProfileView(section, context, spot, mode);
  const inspected =
    selectedStrike === null
      ? null
      : (view.rows.find((row) => row.strike === selectedStrike) ?? null);

  return (
    <div
      className={`space-y-3 p-3 ${VERTEX_VIZ_CANVAS_CLASS}`}
      data-gex-strike-profile=""
      style={VERTEX_VIZ_VARS}
    >
      <div
        className={cn(
          "rounded-md border px-3 py-2 text-xs",
          BANNER_CLASS[view.banner.tone]
        )}
        data-gex-regime-banner=""
      >
        <p className="font-semibold text-[var(--vx-viz-ink)]">
          {view.banner.headline}
        </p>
        {view.banner.flipNote === null &&
        view.banner.expectedMoveNote === null ? null : (
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[var(--vx-viz-muted)]">
            {view.banner.flipNote === null ? null : (
              <span>{view.banner.flipNote}</span>
            )}
            {view.banner.expectedMoveNote === null ? null : (
              <span>{view.banner.expectedMoveNote}</span>
            )}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <dl className="flex flex-wrap gap-3 text-xs">
          <div className={`px-2.5 py-1.5 ${VERTEX_VIZ_SURFACE_CLASS}`}>
            <dt className="text-[var(--vx-viz-muted)]">Call GEX</dt>
            <dd
              className="font-mono font-semibold text-[var(--vx-viz-bull)] tabular-nums"
              data-total-call-gex=""
            >
              {view.totalCallGexLabel}
            </dd>
          </div>
          <div className={`px-2.5 py-1.5 ${VERTEX_VIZ_SURFACE_CLASS}`}>
            <dt className="text-[var(--vx-viz-muted)]">Put GEX</dt>
            <dd
              className="font-mono font-semibold text-[var(--vx-viz-bear)] tabular-nums"
              data-total-put-gex=""
            >
              {view.totalPutGexLabel}
            </dd>
          </div>
          <div className={`px-2.5 py-1.5 ${VERTEX_VIZ_SURFACE_CLASS}`}>
            <dt className="text-[var(--vx-viz-muted)]">Net GEX</dt>
            <dd className="font-mono font-semibold text-[var(--vx-viz-ink)] tabular-nums">
              {view.totalGexLabel}
            </dd>
          </div>
        </dl>

        <div
          aria-label="GEX strike bar mode"
          className="flex flex-wrap gap-1.5"
          role="group"
        >
          {GEX_PROFILE_MODES.map((item) => (
            <Button
              aria-pressed={item === mode}
              className="min-h-11 min-w-11"
              key={item}
              onClick={() => setMode(item)}
              size="sm"
              type="button"
              variant={item === mode ? "default" : "outline"}
            >
              {GEX_PROFILE_MODE_LABELS[item]}
            </Button>
          ))}
        </div>
      </div>

      {view.hasPricedRows ? (
        <div
          className="max-h-80 space-y-1 overflow-y-auto pr-1"
          data-gex-strike-bars=""
        >
          {view.rows.map((row) => {
            const isSelected = selectedStrike === row.strike;
            return (
              <button
                aria-pressed={isSelected}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2 rounded-md border px-2 py-1 text-left text-xs transition-colors",
                  isSelected
                    ? "border-[var(--vx-viz-gold)] bg-[var(--vx-viz-surface)]"
                    : "border-transparent hover:border-[var(--vx-viz-grid)] hover:bg-[var(--vx-viz-surface)]/70"
                )}
                data-gex-profile-row={row.strike}
                key={row.strike}
                onClick={() =>
                  setSelectedStrike(isSelected ? null : row.strike)
                }
                type="button"
              >
                <span className="w-16 shrink-0 text-right font-medium font-mono text-[var(--vx-viz-ink)] tabular-nums">
                  {row.strikeLabel}
                </span>
                <span className="hidden w-28 shrink-0 flex-wrap gap-1 sm:inline-flex">
                  {row.badges.map((badge) => (
                    <span
                      className={cn(
                        "rounded-sm border px-1 py-0.5 font-sans text-[10px] leading-none",
                        BADGE_CLASS[badge.kind]
                      )}
                      data-profile-badge={badge.kind}
                      key={badge.kind}
                    >
                      {badge.label}
                    </span>
                  ))}
                </span>
                <StrikeBars mode={mode} row={row} />
                <span className="w-16 shrink-0 text-right font-mono text-[var(--vx-viz-ink)] tabular-nums">
                  {rowMetricLabel(row, mode)}
                </span>
                <span className="w-12 shrink-0 text-right font-mono text-[var(--vx-viz-muted)] tabular-nums">
                  {row.shareLabel}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-[var(--vx-viz-muted)] text-xs">
          No priced strikes with option-chain IV are available for the GEX bar
          profile.
        </p>
      )}

      {inspected === null ? null : (
        <dl
          className={`grid grid-cols-2 gap-2 p-2.5 text-xs sm:grid-cols-4 ${VERTEX_VIZ_SURFACE_CLASS}`}
          data-gex-strike-inspector=""
        >
          <div>
            <dt className="text-[var(--vx-viz-muted)]">Strike</dt>
            <dd className="font-mono font-semibold text-[var(--vx-viz-ink)]">
              ${inspected.strikeLabel}
              {inspected.distanceLabel === null
                ? ""
                : ` (${inspected.distanceLabel})`}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--vx-viz-muted)]">Call / Put GEX</dt>
            <dd className="font-mono text-[var(--vx-viz-ink)] tabular-nums">
              {inspected.callGex === null
                ? NOT_COMPUTED
                : formatExposure(inspected.callGex)}{" "}
              /{" "}
              {inspected.putGex === null
                ? NOT_COMPUTED
                : formatExposure(inspected.putGex)}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--vx-viz-muted)]">
              Net GEX · Gross share
            </dt>
            <dd className="font-mono text-[var(--vx-viz-ink)] tabular-nums">
              {inspected.gex === null
                ? NOT_COMPUTED
                : formatExposure(inspected.gex)}{" "}
              · {inspected.shareLabel}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--vx-viz-muted)]">Call / Put OI</dt>
            <dd className="font-mono text-[var(--vx-viz-ink)] tabular-nums">
              {inspected.callOpenInterest.toLocaleString("en-US")} /{" "}
              {inspected.putOpenInterest.toLocaleString("en-US")}
            </dd>
          </div>
        </dl>
      )}

      <p className="text-[11px] text-[var(--vx-viz-muted)]">
        Displayed strikes are a subset of in-range strikes (50%–150% of spot);
        gross gamma share (%) uses all in-range strikes as its denominator, so
        displayed percentages may sum to less than 100%. Click any strike row to
        inspect Call/Put GEX and open interest.
      </p>
    </div>
  );
};
