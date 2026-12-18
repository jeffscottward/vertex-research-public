"use client";

import { cn } from "@darkfactory/ui";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { TerminalToggleChip } from "../../components/portal/terminal-controls.tsx";
import {
  type ChartIndicatorKey,
  type ChartIndicatorOption,
  indicatorSummary,
  OVERLAY_OPTIONS,
  STUDY_OPTIONS,
  toggleIndicator,
} from "./chart-indicators.ts";
import { CHART_INTERVALS, type ChartInterval } from "./chart-intervals.ts";
import { CHART_BUTTON } from "./chart-ui.ts";
import {
  ORDERFLOW_PROFILE_KEYS,
  ORDERFLOW_PROFILE_META,
  type OrderflowProfileKey,
  type OrderflowProfilesSelection,
  toggleOrderflowProfile,
} from "./orderflow-profiles-overlay.ts";

// Compact TradingView/Koyfin-inspired chart toolbar: segmented interval strip,
// one-click Orderflow profile toggles (VP = WHERE, Delta = WHO, TPO = HOW LONG),
// compact Overlay and Study disclosure menus, and volume / OI / layer chips.
// Vertex semantic tokens only.

const PROFILE_DOT_CLASS: Readonly<Record<OrderflowProfileKey, string>> =
  Object.freeze({
    deltaProfile:
      "bg-[linear-gradient(90deg,var(--vx-viz-purple)_50%,var(--vx-viz-bull)_50%)]",
    tpoProfile: "bg-[var(--vx-viz-gold)]",
    volumeProfile: "bg-[var(--vx-viz-orange)]",
  });

type MenuProps = Readonly<{
  label: string;
  options: readonly ChartIndicatorOption[];
  selected: readonly ChartIndicatorKey[];
  onToggle: (key: ChartIndicatorKey) => void;
}>;

// Compact disclosure menu with checkboxes. Escape or a click outside closes it.
const IndicatorMenu = ({ label, options, selected, onToggle }: MenuProps) => {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const summary = indicatorSummary(options, selected);
  return (
    <div className="relative" ref={root}>
      <button
        aria-controls={listId}
        aria-expanded={open}
        className={cn(CHART_BUTTON, "gap-1")}
        data-chart-menu={label}
        onClick={() => setOpen(!open)}
        type="button"
      >
        <span className="text-muted-foreground">{label}</span>
        <span className="max-w-28 truncate font-medium">{summary}</span>
        <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
      {open ? (
        <fieldset
          className="absolute top-full left-0 z-20 mt-1 grid max-h-72 min-w-48 gap-0.5 overflow-y-auto rounded-md border border-border-strong bg-popover p-1 text-popover-foreground shadow-md"
          id={listId}
        >
          <legend className="sr-only">{label} indicators</legend>
          {options.map((option) => {
            const active = selected.includes(option.key);
            return (
              <label
                className={cn(
                  "relative flex min-h-11 cursor-pointer select-none items-center gap-2 rounded-sm px-2.5 text-xs transition-colors focus-within:bg-muted hover:bg-muted",
                  active && "bg-[var(--vx-viz-gold-accent)]/10 text-foreground"
                )}
                key={option.key}
              >
                <input
                  checked={active}
                  className="absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0"
                  onChange={() => onToggle(option.key)}
                  type="checkbox"
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-flex size-3.5 shrink-0 items-center justify-center rounded-xs border transition-colors",
                    active
                      ? "border-[var(--vx-viz-gold-accent)] bg-[var(--vx-viz-gold-accent)] text-black"
                      : "border-border-strong bg-background"
                  )}
                >
                  {active ? <Check className="size-2.5 stroke-[3]" /> : null}
                </span>
                <span>{option.label}</span>
              </label>
            );
          })}
        </fieldset>
      ) : null}
    </div>
  );
};

// Open-interest pane toggle of the futures chart page. The hint says why the control is disabled.
export type ChartToolbarOpenInterest = Readonly<{
  checked: boolean;
  disabled: boolean;
  // Shown and linked with aria-describedby when not null.
  hint: string | null;
  onChange: (checked: boolean) => void;
}>;

export type ChartToolbarProps = Readonly<{
  // Null when the shown bars match no interval button (custom settings).
  interval: ChartInterval | null;
  onInterval: (interval: ChartInterval) => void;
  indicators: readonly ChartIndicatorKey[];
  onIndicators: (next: ChartIndicatorKey[]) => void;
  volume: boolean;
  onVolume: (volume: boolean) => void;
  // Toggle state for the three IG-reel orderflow overlays (VP, Delta, TPO).
  profiles?: OrderflowProfilesSelection;
  onProfiles?: (next: OrderflowProfilesSelection) => void;
  // Absent on pages without a futures open-interest pane (for example the stock page).
  openInterest?: ChartToolbarOpenInterest;
  // Extra controls placed after the built-in ones (for example a backtest picker).
  children?: ReactNode;
}>;

export const ChartToolbar = ({
  interval,
  onInterval,
  indicators,
  onIndicators,
  volume,
  onVolume,
  profiles,
  onProfiles,
  openInterest,
  children,
}: ChartToolbarProps) => {
  const openInterestHintId = useId();
  const toggle = (key: ChartIndicatorKey) =>
    onIndicators(toggleIndicator(indicators, key));
  return (
    <div
      aria-label="Chart controls"
      className="flex flex-wrap items-center gap-1.5"
      data-chart-toolbar=""
      role="group"
    >
      <fieldset className="inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5">
        <legend className="sr-only">Interval</legend>
        {CHART_INTERVALS.map((option) => (
          <button
            aria-pressed={option === interval}
            className="group/interval -my-2 inline-flex min-h-11 min-w-11 items-center justify-center bg-transparent p-0 focus-visible:outline-none"
            key={option}
            onClick={() => onInterval(option)}
            type="button"
          >
            <span
              className={cn(
                "inline-flex h-7 min-w-9 items-center justify-center rounded-sm px-2 font-medium text-xs tabular-nums transition-colors group-focus-visible/interval:outline-2 group-focus-visible/interval:outline-ring group-focus-visible/interval:outline-offset-1",
                option === interval
                  ? "bg-[var(--vx-viz-gold-accent)]/15 text-foreground shadow-xs ring-1 ring-[var(--vx-viz-gold-accent)]/60"
                  : "text-muted-foreground group-hover/interval:text-foreground"
              )}
            >
              {option}
            </span>
          </button>
        ))}
      </fieldset>
      {profiles !== undefined && onProfiles !== undefined ? (
        <div
          aria-label="Orderflow overlays"
          className="inline-flex items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5"
          data-orderflow-profiles=""
          role="group"
        >
          {ORDERFLOW_PROFILE_KEYS.map((key) => {
            const meta = ORDERFLOW_PROFILE_META[key];
            const active = profiles[key];
            return (
              <label
                className="group/profile relative -my-2 inline-flex min-h-11 min-w-11 cursor-pointer select-none items-center justify-center"
                data-profile-active={active ? "true" : "false"}
                data-profile-toggle={key}
                key={key}
                title={meta.description}
              >
                <input
                  aria-label={`${meta.shortLabel} — ${meta.label} (${meta.axisTag})`}
                  checked={active}
                  className="absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0"
                  onChange={() =>
                    onProfiles(toggleOrderflowProfile(profiles, key))
                  }
                  type="checkbox"
                />
                <span
                  className={cn(
                    "inline-flex h-7 items-center gap-1 rounded-sm px-2 font-medium text-xs transition-colors group-focus-within/profile:outline-2 group-focus-within/profile:outline-ring group-focus-within/profile:outline-offset-1",
                    active
                      ? "bg-[var(--vx-viz-gold-accent)]/15 text-foreground shadow-xs ring-1 ring-[var(--vx-viz-gold-accent)]/60"
                      : "text-muted-foreground group-hover/profile:text-foreground"
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      PROFILE_DOT_CLASS[key],
                      active ? "opacity-100" : "opacity-35"
                    )}
                  />
                  {meta.shortLabel}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
      <IndicatorMenu
        label="Overlay"
        onToggle={toggle}
        options={OVERLAY_OPTIONS}
        selected={indicators}
      />
      <IndicatorMenu
        label="Study"
        onToggle={toggle}
        options={STUDY_OPTIONS}
        selected={indicators}
      />
      <TerminalToggleChip checked={volume} label="Volume" onChange={onVolume} />
      {openInterest === undefined ? null : (
        <>
          <TerminalToggleChip
            ariaDescribedBy={
              openInterest.hint === null ? undefined : openInterestHintId
            }
            checked={openInterest.checked}
            disabled={openInterest.disabled}
            label="Open interest"
            onChange={openInterest.onChange}
          />
          {openInterest.hint === null ? null : (
            <span
              className="text-muted-foreground text-xs"
              id={openInterestHintId}
            >
              {openInterest.hint}
            </span>
          )}
        </>
      )}
      {children}
    </div>
  );
};
