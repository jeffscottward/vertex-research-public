// What: strike-by-expiry Greek exposure heatmap panel (optionsAnalytics.greekHeatmap)
// with GEX, VEX, Charm, DEX and Volume-GEX tabs plus King, Call/Put Wall, Spot and
// Gamma Flip marks. Self-contained loading/error state; works in dark and light modes
// across 375-1440 px. Research view only: no orders, no arming, no risk settings.
// Used by: apps/web/src/components/portal/options-analytics-panel.tsx (/charts & /stock Analytics).
"use client";

import type { GreekHeatmapMetric, GreekHeatmapOutput } from "@darkfactory/api";
import {
  Button,
  cn,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpToLine,
  Crosshair,
  Crown,
  LayoutGrid,
} from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import {
  buildHeatmapGridView,
  cellBackground,
  filterGreekHeatmapByScope,
  formatDistancePct,
  formatExpiryShort,
  formatExposure,
  formatExposureFull,
  formatPrice,
  formatStrike,
  GREEK_HEATMAP_EXPIRY_SCOPE_LABELS,
  GREEK_HEATMAP_EXPIRY_SCOPES,
  GREEK_HEATMAP_TABS,
  type GreekHeatmapExpiryScope,
  type HeatmapGridView,
  type HeatmapRowView,
  nextTabIndex,
} from "../../features/options-heatmap/view-model.ts";
import {
  GREEK_HEATMAP_PALETTES,
  VERTEX_VIZ_CANVAS_CLASS,
  VERTEX_VIZ_SURFACE_CLASS,
  VERTEX_VIZ_VARS,
} from "../../features/viz/vertex-viz-tokens.ts";
import { describeMarketDataFailure } from "./market-data-client.ts";
import type { OptionsAnalyticsGateway } from "./options-analytics-client.ts";
import { ProviderFailureAlert } from "./provider-failure-alert.tsx";

type State =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; data: GreekHeatmapOutput }>
  | Readonly<{ type: "error"; code: string; message: string }>;

const headCell = "px-2 py-1.5 font-normal text-[var(--vx-viz-muted)]";
const numCell =
  "px-2 py-1.5 text-right font-mono tabular-nums text-[var(--vx-viz-ink)]";
const badgeBase =
  "inline-flex items-center whitespace-nowrap rounded-sm border px-1 py-0.5 font-medium font-sans text-[10px] leading-none";
const MarkCard = ({
  testId,
  label,
  icon,
  primary,
  secondary,
}: Readonly<{
  testId: string;
  label: string;
  icon: ReactNode;
  primary: string;
  secondary: string | null;
}>) => (
  <div
    className={`min-w-0 px-2.5 py-2 text-xs ${VERTEX_VIZ_SURFACE_CLASS}`}
    data-heatmap-mark={testId}
  >
    <dt className="flex items-center gap-1 text-[var(--vx-viz-muted)]">
      {icon}
      <span className="truncate">{label}</span>
    </dt>
    <dd className="mt-0.5 font-medium font-mono text-[var(--vx-viz-ink)] tabular-nums">
      {primary}
      {secondary === null ? null : (
        <span className="ml-1.5 font-normal text-[var(--vx-viz-muted)]">
          {secondary}
        </span>
      )}
    </dd>
  </div>
);

const LevelDividerRow = ({
  colSpan,
  kind,
  label,
}: Readonly<{
  colSpan: number;
  kind: "spot" | "flip";
  label: string;
}>) => (
  <TableRow
    className={cn(
      "border-y hover:bg-transparent",
      kind === "spot"
        ? "border-[var(--vx-viz-gold)] border-dashed text-[var(--vx-viz-gold)]"
        : "border-[var(--vx-viz-cyan)] border-dashed text-[var(--vx-viz-cyan)]"
    )}
    data-heatmap-divider={kind}
    style={{
      backgroundColor:
        kind === "spot"
          ? "color-mix(in srgb, var(--vx-viz-gold-accent) 12%, transparent)"
          : "color-mix(in srgb, var(--vx-viz-cyan) 10%, transparent)",
    }}
  >
    <TableCell
      className="px-2 py-1 font-medium font-mono text-xs"
      colSpan={colSpan}
    >
      <span className="sticky left-2 inline-flex items-center gap-1.5">
        {kind === "flip" ? (
          <ArrowLeftRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <Crosshair aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{label}</span>
      </span>
    </TableCell>
  </TableRow>
);

const StrikeBadges = ({
  row,
  view,
}: Readonly<{ row: HeatmapRowView; view: HeatmapGridView }>) => (
  <span className="ml-1.5 inline-flex flex-wrap items-center gap-1">
    {row.isKing ? (
      <span
        className={cn(
          badgeBase,
          "gap-0.5 border-[var(--vx-viz-gold)]/70 bg-[var(--vx-viz-surface)] text-[var(--vx-viz-gold)]"
        )}
        data-mark-badge="king"
      >
        <Crown aria-hidden="true" className="h-2.5 w-2.5" />
        King
      </span>
    ) : null}
    {row.isCallWall ? (
      <span
        className={cn(
          badgeBase,
          "border-[var(--vx-viz-grid)] bg-[var(--vx-viz-surface)] text-[var(--vx-viz-ink)]"
        )}
        data-mark-badge="call-wall"
      >
        {view.tab.positiveBadge}
      </span>
    ) : null}
    {row.isPutWall ? (
      <span
        className={cn(
          badgeBase,
          "border-[var(--vx-viz-grid)] bg-[var(--vx-viz-surface)] text-[var(--vx-viz-ink)]"
        )}
        data-mark-badge="put-wall"
      >
        {view.tab.negativeBadge}
      </span>
    ) : null}
    {row.spotPosition === "at" ? (
      <span
        className={cn(
          badgeBase,
          "border-[var(--vx-viz-gold)] bg-[var(--vx-viz-canvas)] text-[var(--vx-viz-gold)]"
        )}
        data-mark-badge="spot"
      >
        Spot
      </span>
    ) : null}
    {row.flipPosition === "at" ? (
      <span
        className={cn(
          badgeBase,
          "border-[var(--vx-viz-cyan)] bg-[var(--vx-viz-canvas)] text-[var(--vx-viz-cyan)]"
        )}
        data-mark-badge="flip"
      >
        Flip
      </span>
    ) : null}
  </span>
);

const HeatmapMarksBar = ({
  view,
  spot,
}: Readonly<{ view: HeatmapGridView; spot: number | null }>) => {
  const { marks } = view.metric;
  const kingPrimary =
    marks.kingStrike === null ? "no exposure" : formatPrice(marks.kingStrike);
  const kingSecondary =
    view.kingValue === null
      ? null
      : formatExposure(view.kingValue, view.tab.id);
  const callPrimary =
    marks.callWall === null ? "no positive" : formatPrice(marks.callWall);
  const callSecondary =
    view.callWallValue === null
      ? null
      : formatExposure(view.callWallValue, view.tab.id);
  const putPrimary =
    marks.putWall === null ? "no negative" : formatPrice(marks.putWall);
  const putSecondary =
    view.putWallValue === null
      ? null
      : formatExposure(view.putWallValue, view.tab.id);
  const flipPrimary =
    view.flipLevel === null ? "no zero crossing" : formatPrice(view.flipLevel);
  const flipSecondary =
    view.flipLevel === null ? null : formatDistancePct(view.flipLevel, spot);

  return (
    <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <MarkCard
        icon={<Crown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
        label="King node"
        primary={kingPrimary}
        secondary={kingSecondary}
        testId="king"
      />
      <MarkCard
        icon={
          <ArrowUpToLine aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        }
        label={view.tab.positiveWallLabel}
        primary={callPrimary}
        secondary={callSecondary}
        testId="call-wall"
      />
      <MarkCard
        icon={
          <ArrowDownToLine
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0"
          />
        }
        label={view.tab.negativeWallLabel}
        primary={putPrimary}
        secondary={putSecondary}
        testId="put-wall"
      />
      <MarkCard
        icon={
          <ArrowLeftRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        }
        label={view.flipLabel}
        primary={flipPrimary}
        secondary={flipSecondary}
        testId="flip"
      />
    </dl>
  );
};

const EmptyCellMark = () => (
  <>
    <span aria-hidden="true" className="text-[var(--vx-viz-muted)]/60">
      ·
    </span>
    <span className="sr-only">no exposure</span>
  </>
);

const HeatmapGrid = ({
  data,
  view,
}: Readonly<{ data: GreekHeatmapOutput; view: HeatmapGridView }>) => {
  const colSpan = data.expiries.length + 2;
  const palette = GREEK_HEATMAP_PALETTES[view.tab.id];
  return (
    <div className="space-y-2">
      <TableScroll
        className="max-h-[32rem] overflow-y-auto rounded-md border border-[var(--vx-viz-grid)] bg-[var(--vx-viz-canvas)]"
        label={`${view.tab.fullName} strike by expiry table`}
        minWidth="0px"
      >
        <Table
          className="w-full whitespace-nowrap text-xs"
          containerClassName="overflow-visible"
          data-greek-heatmap-table=""
          data-metric={view.tab.id}
        >
          <TableHeader className="sticky top-0 z-20 bg-[var(--vx-viz-surface)]">
            <TableRow className="border-[var(--vx-viz-grid)] border-b text-left hover:bg-transparent">
              <TableHead
                className={`${headCell} sticky left-0 z-30 bg-[var(--vx-viz-surface)] text-right`}
                scope="col"
              >
                Strike
              </TableHead>
              {data.expiries.map((exp) => (
                <TableHead
                  className={`${headCell} text-right`}
                  key={exp.expiry}
                  scope="col"
                  title={`${exp.expiry} (${exp.dte} DTE)`}
                >
                  <div className="font-mono text-[var(--vx-viz-muted)]">
                    {formatExpiryShort(exp.expiry)}
                  </div>
                  <div className="font-mono text-[10px] text-[var(--vx-viz-muted)]/80">
                    {exp.dte}d
                  </div>
                </TableHead>
              ))}
              <TableHead className={`${headCell} text-right`} scope="col">
                Net
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.rows.map((row) => (
              <Fragment key={row.strike}>
                <TableRow
                  className={cn(
                    "border-[var(--vx-viz-grid)]/70 border-b hover:bg-transparent",
                    row.isKing &&
                      "ring-1 ring-[var(--vx-viz-king-ring)] ring-inset"
                  )}
                  data-king-row={row.isKing ? "" : undefined}
                  data-strike-row={row.strike}
                >
                  <TableHead
                    className="sticky left-0 z-10 h-auto whitespace-normal bg-[var(--vx-viz-surface)] px-2 py-1.5 text-right font-medium font-mono text-[var(--vx-viz-muted)] tabular-nums"
                    scope="row"
                  >
                    <span className="text-[var(--vx-viz-ink)]">
                      {formatStrike(row.strike)}
                    </span>
                    <StrikeBadges row={row} view={view} />
                  </TableHead>
                  {data.expiries.map((exp, colIndex) => {
                    const value = row.values[colIndex] ?? null;
                    return (
                      <TableCell
                        className={`${numCell} border-[var(--vx-viz-canvas)] border-r`}
                        key={exp.expiry}
                        style={{
                          backgroundColor: cellBackground(
                            value,
                            view.maxAbsCell,
                            view.tab.id
                          ),
                        }}
                        title={
                          value === null
                            ? `Strike ${formatStrike(row.strike)} · ${exp.expiry} · no OI, volume or IV`
                            : `Strike ${formatStrike(row.strike)} · ${exp.expiry} · ${formatExposureFull(value, view.tab.id)}`
                        }
                      >
                        {value === null ? (
                          <EmptyCellMark />
                        ) : (
                          formatExposure(value, view.tab.id)
                        )}
                      </TableCell>
                    );
                  })}
                  <TableCell className={`${numCell} min-w-24`}>
                    <div className="flex flex-col items-end gap-0.5">
                      <span>
                        {row.total === null ? (
                          <span className="text-[var(--vx-viz-muted)]">
                            no exposure
                          </span>
                        ) : (
                          formatExposure(row.total, view.tab.id)
                        )}
                      </span>
                      <div
                        aria-hidden="true"
                        className="h-1.5 w-16 overflow-hidden rounded-sm bg-[var(--vx-viz-grid)]"
                      >
                        <div
                          className="h-full rounded-sm"
                          style={{
                            backgroundColor:
                              (row.total ?? 0) < 0
                                ? palette.negative
                                : palette.positive,
                            width: `${row.barWidthPct}%`,
                          }}
                        />
                      </div>
                    </div>
                  </TableCell>
                </TableRow>
                {row.dividers.map((divider) => (
                  <LevelDividerRow
                    colSpan={colSpan}
                    key={divider.kind}
                    kind={divider.kind}
                    label={divider.label}
                  />
                ))}
              </Fragment>
            ))}
            <TableRow
              className="border-[var(--vx-viz-grid)] border-t-2 bg-[var(--vx-viz-surface)] font-medium hover:bg-[var(--vx-viz-surface)]"
              data-heatmap-footer=""
            >
              <TableHead
                className="sticky left-0 z-10 h-auto whitespace-normal bg-[var(--vx-viz-surface)] px-2 py-1.5 text-right font-medium text-[var(--vx-viz-muted)]"
                scope="row"
              >
                Expiry net
              </TableHead>
              {data.expiries.map((exp, colIndex) => {
                const total = view.metric.expiryTotals[colIndex] ?? null;
                return (
                  <TableCell className={numCell} key={exp.expiry}>
                    {total === null ? (
                      <EmptyCellMark />
                    ) : (
                      formatExposure(total, view.tab.id)
                    )}
                  </TableCell>
                );
              })}
              <TableCell className={numCell} data-heatmap-grand-total="">
                {view.metric.grandTotal === null
                  ? "no exposure"
                  : formatExposure(view.metric.grandTotal, view.tab.id)}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </TableScroll>
      <div
        className="flex flex-wrap items-center justify-between gap-2 text-[var(--vx-viz-muted)] text-xs"
        data-heatmap-legend=""
      >
        <span className="inline-flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 rounded-sm border border-[var(--vx-viz-grid)]"
              style={{
                backgroundColor: `color-mix(in srgb, ${palette.negative} 68%, transparent)`,
              }}
            />
            Negative (−)
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 rounded-sm border border-[var(--vx-viz-grid)] bg-[var(--vx-viz-canvas)]"
            />
            Zero / none
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 rounded-sm border border-[var(--vx-viz-grid)]"
              style={{
                backgroundColor: `color-mix(in srgb, ${palette.positive} 68%, transparent)`,
              }}
            />
            Positive (+)
          </span>
        </span>
        <span>
          Net total (50–150% spot):{" "}
          <strong className="font-mono text-[var(--vx-viz-ink)]">
            {view.metric.grandTotal === null
              ? "no exposure"
              : formatExposure(view.metric.grandTotal, view.tab.id)}
          </strong>
        </span>
      </div>
    </div>
  );
};

/** Compact 6-metric comparison grid so GEX, VEX, Charm, DEX, Lambda and Vol-GEX are visible at a glance. */
const HeatmapCompareGrid = ({
  data,
  activeTab,
  onSelectMetric,
}: Readonly<{
  data: GreekHeatmapOutput;
  activeTab: GreekHeatmapMetric;
  onSelectMetric: (metric: GreekHeatmapMetric) => void;
}>) => (
  <div
    className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
    data-heatmap-compare-grid=""
  >
    {GREEK_HEATMAP_TABS.map((tab) => {
      const view = buildHeatmapGridView(data, tab.id);
      const palette = GREEK_HEATMAP_PALETTES[tab.id];
      const selected = tab.id === activeTab;
      const sampleRows = view.rows.slice(0, 8);
      const sampleExpiries = data.expiries.slice(0, 4);
      return (
        <button
          className={cn(
            "flex flex-col gap-1.5 rounded-md border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vx-viz-gold)]",
            selected
              ? "border-[var(--vx-viz-gold)] bg-[var(--vx-viz-surface)]"
              : "border-[var(--vx-viz-grid)] bg-[var(--vx-viz-canvas)] hover:border-[var(--vx-viz-muted)]"
          )}
          data-heatmap-compare-card={tab.id}
          key={tab.id}
          onClick={() => onSelectMetric(tab.id)}
          type="button"
        >
          <div className="flex items-center justify-between gap-1 text-xs">
            <span className="font-semibold text-[var(--vx-viz-ink)]">
              {tab.label}
            </span>
            <span aria-hidden="true" className="inline-flex items-center gap-1">
              <span
                className="h-2.5 w-2.5 rounded-xs"
                style={{ backgroundColor: palette.positive }}
              />
              <span
                className="h-2.5 w-2.5 rounded-xs"
                style={{ backgroundColor: palette.negative }}
              />
            </span>
          </div>
          {view.metric.status === "ok" && sampleRows.length > 0 ? (
            <div aria-hidden="true" className="space-y-0.5">
              {sampleRows.map((row) => (
                <div
                  className={cn(
                    "grid gap-0.5",
                    row.spotPosition === "below" &&
                      "border-[var(--vx-viz-gold)] border-b border-dashed pb-0.5"
                  )}
                  key={row.strike}
                  style={{
                    gridTemplateColumns: `repeat(${Math.max(1, sampleExpiries.length)}, minmax(0, 1fr))`,
                  }}
                >
                  {sampleExpiries.map((exp, idx) => (
                    <span
                      className={cn(
                        "h-2.5 rounded-[2px] border border-[var(--vx-viz-grid)]/40",
                        row.isKing &&
                          "ring-1 ring-[var(--vx-viz-king-ring)] ring-inset"
                      )}
                      key={exp.expiry}
                      style={{
                        backgroundColor:
                          cellBackground(
                            row.values[idx] ?? null,
                            view.maxAbsCell,
                            tab.id,
                            "swatch"
                          ) ?? VERTEX_VIZ_VARS.surface,
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <span className="text-[11px] text-[var(--vx-viz-muted)]">
              {view.metric.status === "failed" ? "Feed failed" : "No rows"}
            </span>
          )}
          <span className="font-mono text-[10px] text-[var(--vx-viz-muted)] tabular-nums">
            {view.metric.grandTotal === null
              ? "no exposure"
              : formatExposure(view.metric.grandTotal, tab.id)}
          </span>
        </button>
      );
    })}
  </div>
);

export interface GreekHeatmapPanelProps {
  readonly gateway: OptionsAnalyticsGateway;
  /** The tab shown first. The parent passes the last selected tab, because it mounts this panel again after a reload. */
  readonly initialTab?: GreekHeatmapMetric;
  readonly onTabChange?: (tab: GreekHeatmapMetric) => void;
  readonly symbol: string;
}

export const GreekHeatmapPanel = ({
  symbol,
  gateway,
  initialTab = "gex",
  onTabChange,
}: GreekHeatmapPanelProps) => {
  const headingId = useId();
  const tabBaseId = useId();
  const [activeTab, setActiveTabState] =
    useState<GreekHeatmapMetric>(initialTab);
  const [expiryScope, setExpiryScope] =
    useState<GreekHeatmapExpiryScope>("all");
  const [compareAll, setCompareAll] = useState(false);
  const [state, setState] = useState<State>({ type: "loading" });
  const generation = useRef(0);
  const setActiveTab = (tab: GreekHeatmapMetric) => {
    setActiveTabState(tab);
    onTabChange?.(tab);
  };
  const load = useCallback(async () => {
    const mine = ++generation.current;
    setState({ type: "loading" });
    try {
      const data = await gateway.greekHeatmap({ symbol });
      if (mine === generation.current) setState({ data, type: "ready" });
    } catch (error) {
      if (mine === generation.current)
        setState({ type: "error", ...describeMarketDataFailure(error) });
    }
  }, [gateway, symbol]);

  useEffect(() => {
    setExpiryScope("all");
    void load();
    return () => {
      generation.current += 1;
    };
  }, [load]);
  const onTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = GREEK_HEATMAP_TABS.findIndex((tab) => tab.id === activeTab);
    const next = nextTabIndex(current, event.key, GREEK_HEATMAP_TABS.length);
    if (next === null) return;
    event.preventDefault();
    const target = GREEK_HEATMAP_TABS[
      next
    ] as (typeof GREEK_HEATMAP_TABS)[number];
    setActiveTab(target.id);
    (event.currentTarget.children[next] as HTMLElement).focus();
  };

  return (
    <section
      aria-labelledby={headingId}
      className={`space-y-3 p-4 ${VERTEX_VIZ_CANVAS_CLASS}`}
      data-greek-heatmap=""
      data-symbol={symbol}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3
            className="font-semibold text-[var(--vx-viz-ink)] text-sm"
            id={headingId}
          >
            Greek exposure heatmap (strike × expiry)
          </h3>
          {state.type === "ready" && state.data.spot !== null ? (
            <p className="text-[var(--vx-viz-muted)] text-xs">
              Spot {formatPrice(state.data.spot)} · {state.data.expiries.length}{" "}
              {state.data.expiries.length === 1 ? "expiry" : "expiries"} ·
              QuantData chain + per-expiry OI &amp; volume
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            aria-label="Greek exposure metric"
            className={`inline-flex flex-wrap gap-1 p-1 ${VERTEX_VIZ_SURFACE_CLASS}`}
            onKeyDown={onTabListKeyDown}
            role="tablist"
          >
            {GREEK_HEATMAP_TABS.map((tab) => {
              const selected = tab.id === activeTab;
              const tabPalette = GREEK_HEATMAP_PALETTES[tab.id];
              return (
                <button
                  aria-controls={
                    state.type === "ready" ? `${tabBaseId}-panel` : undefined
                  }
                  aria-selected={selected}
                  className={cn(
                    "inline-flex min-h-11 items-center gap-1.5 rounded-sm px-3 py-1 font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vx-viz-gold)]",
                    selected
                      ? "border border-[var(--vx-viz-gold)]/70 bg-[var(--vx-viz-canvas)] text-[var(--vx-viz-ink)] shadow-xs"
                      : "border border-transparent text-[var(--vx-viz-muted)] hover:text-[var(--vx-viz-ink)]"
                  )}
                  data-heatmap-tab={tab.id}
                  id={`${tabBaseId}-tab-${tab.id}`}
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex items-center gap-0.5"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: tabPalette.positive }}
                    />
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: tabPalette.negative }}
                    />
                  </span>
                  {tab.label}
                </button>
              );
            })}
          </div>
          {state.type === "ready" ? (
            <button
              aria-pressed={compareAll}
              className={cn(
                "inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 py-1 font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vx-viz-gold)]",
                compareAll
                  ? "border-[var(--vx-viz-gold)] bg-[var(--vx-viz-surface)] text-[var(--vx-viz-gold)]"
                  : "border-[var(--vx-viz-grid)] bg-[var(--vx-viz-surface)] text-[var(--vx-viz-muted)] hover:text-[var(--vx-viz-ink)]"
              )}
              data-heatmap-compare-toggle=""
              onClick={() => setCompareAll((prev) => !prev)}
              type="button"
            >
              <LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />
              Compare all {GREEK_HEATMAP_TABS.length}
            </button>
          ) : null}
        </div>
      </div>

      {state.type === "loading" ? (
        <p
          className="text-muted-foreground text-xs"
          data-heatmap-loading=""
          role="status"
        >
          Loading Greek exposure heatmap for {symbol}
        </p>
      ) : null}

      {state.type === "error" ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-xs"
          data-heatmap-error={state.code}
          role="alert"
        >
          <p>{state.message}</p>
          <Button
            className="min-h-11"
            onClick={() => void load()}
            size="sm"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : null}

      {state.type === "ready"
        ? (() => {
            const scoped = filterGreekHeatmapByScope(state.data, expiryScope);
            const view = buildHeatmapGridView(scoped.data, activeTab);
            return (
              <div
                aria-labelledby={`${tabBaseId}-tab-${activeTab}`}
                className="space-y-3"
                id={`${tabBaseId}-panel`}
                role="tabpanel"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    aria-label="Expiration window"
                    className={`inline-flex flex-wrap gap-1 p-1 ${VERTEX_VIZ_SURFACE_CLASS}`}
                    role="group"
                  >
                    {GREEK_HEATMAP_EXPIRY_SCOPES.map((scope) => (
                      <button
                        aria-pressed={scope === expiryScope}
                        className={cn(
                          "inline-flex min-h-11 items-center rounded-sm px-3 py-1 font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vx-viz-gold)]",
                          scope === expiryScope
                            ? "border border-[var(--vx-viz-gold)]/70 bg-[var(--vx-viz-canvas)] text-[var(--vx-viz-ink)] shadow-xs"
                            : "border border-transparent text-[var(--vx-viz-muted)] hover:text-[var(--vx-viz-ink)]"
                        )}
                        data-heatmap-scope={scope}
                        key={scope}
                        onClick={() => setExpiryScope(scope)}
                        type="button"
                      >
                        {GREEK_HEATMAP_EXPIRY_SCOPE_LABELS[scope]}
                      </button>
                    ))}
                  </div>
                  {scoped.scopeNote === null ? null : (
                    <p
                      className="text-[var(--vx-viz-muted)] text-xs"
                      data-heatmap-scope-note=""
                      role="status"
                    >
                      {scoped.scopeNote}
                    </p>
                  )}
                </div>

                {scoped.data.rateLimited ? (
                  <p
                    className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs"
                    data-heatmap-rate-limited=""
                    role="status"
                  >
                    QuantData rate limit active
                    {scoped.data.retryAfterSeconds === null
                      ? "."
                      : ` · retry in ${scoped.data.retryAfterSeconds} s.`}
                  </p>
                ) : null}

                {compareAll ? (
                  <HeatmapCompareGrid
                    activeTab={activeTab}
                    data={scoped.data}
                    onSelectMetric={(metric) => {
                      setActiveTab(metric);
                      setCompareAll(false);
                    }}
                  />
                ) : null}

                <p
                  className="text-[var(--vx-viz-muted)] text-xs"
                  data-heatmap-unit=""
                >
                  {view.tab.unitText}
                </p>
                {view.metric.status === "ok" ? (
                  <>
                    <HeatmapMarksBar spot={scoped.data.spot} view={view} />
                    <HeatmapGrid data={scoped.data} view={view} />
                  </>
                ) : view.metric.status === "failed" ? (
                  <div data-heatmap-metric-status="failed">
                    <ProviderFailureAlert
                      message={
                        view.metric.message ??
                        "QuantData did not answer for this metric."
                      }
                    />
                  </div>
                ) : (
                  <p
                    className="rounded-md border border-border p-3 text-muted-foreground text-xs"
                    data-heatmap-metric-status="empty"
                    role="status"
                  >
                    {view.metric.message ??
                      "No Greek exposure rows returned for this metric."}
                  </p>
                )}

                <ul className="space-y-0.5 text-muted-foreground text-xs">
                  {scoped.data.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </div>
            );
          })()
        : null}
    </section>
  );
};
