"use client";

// Modular toolbar popovers and readout bar for ChartWorkstation:
// DrawToolsMenu (8 drawing tools + note text), DateJumpBar (Alt+G jump), and MeasureReadoutBar.
// All controls satisfy design-system/darkfactory/MASTER.md §3.5 (min 44x44 px hit targets).

import { Calendar, ChevronDown, Pencil, Ruler, X } from "lucide-react";
import { type SyntheticEvent, useEffect, useId, useRef, useState } from "react";
import { formatBigNumber } from "./chart-indicators.ts";
import { CHART_BUTTON as BUTTON, CHART_FIELD } from "./chart-ui.ts";
import type { MeasureSummary } from "./measure-ruler.ts";
import { DRAWING_TOOLS, type DrawingTool } from "./workstation.ts";

export type DrawToolsMenuProps = Readonly<{
  disabled: boolean;
  noteText: string;
  onNoteText: (value: string) => void;
  onSelect: (tool: DrawingTool) => void;
}>;

export const DrawToolsMenu = ({
  disabled,
  noteText,
  onNoteText,
  onSelect,
}: DrawToolsMenuProps) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const noteId = useId();

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        aria-controls={menuId}
        aria-expanded={open}
        className={BUTTON}
        data-draw-menu=""
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        ref={triggerRef}
        type="button"
      >
        <Pencil aria-hidden="true" className="size-3.5 shrink-0" />
        <span>Draw</span>
        <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
      {open ? (
        <div
          aria-label="Drawing tools"
          className="absolute top-full right-0 z-30 mt-1 w-60 max-w-[calc(100vw-1.5rem)] space-y-1 rounded-md border border-border-strong bg-popover p-2 text-popover-foreground shadow-md sm:right-auto sm:left-0"
          id={menuId}
          role="dialog"
        >
          <div className="grid gap-1">
            {DRAWING_TOOLS.map((tool) => (
              <button
                className="flex min-h-11 w-full items-center justify-between rounded-sm px-2.5 text-left text-foreground text-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1"
                data-drawing-tool={tool.id}
                key={tool.id}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                  onSelect(tool.id);
                }}
                type="button"
              >
                <span>{tool.label}</span>
                <span className="font-mono text-muted-foreground text-xs">
                  {tool.steps}pt
                </span>
              </button>
            ))}
          </div>
          <div className="border-border border-t pt-2">
            <label
              className="block space-y-1 text-muted-foreground text-xs"
              htmlFor={noteId}
            >
              <span>Note text</span>
              <input
                className={`${CHART_FIELD} w-full`}
                id={noteId}
                maxLength={80}
                onChange={(event) => onNoteText(event.target.value)}
                value={noteText}
              />
            </label>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export type DateJumpBarProps = Readonly<{
  value: string;
  onChange: (value: string) => void;
  onJump: () => void;
  onClose: () => void;
}>;

export const DateJumpBar = ({
  value,
  onChange,
  onJump,
  onClose,
}: DateJumpBarProps) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const onSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    onJump();
  };

  return (
    <form
      aria-label="Go to date"
      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 sm:mx-4"
      data-date-jump-bar=""
      onSubmit={onSubmit}
    >
      <label
        className="inline-flex items-center gap-1.5 text-muted-foreground text-xs"
        htmlFor={inputId}
      >
        <Calendar aria-hidden="true" className="size-3.5" />
        <span>Date (UTC)</span>
      </label>
      <input
        className={CHART_FIELD}
        id={inputId}
        onChange={(event) => onChange(event.target.value)}
        placeholder="YYYY-MM-DD"
        ref={inputRef}
        type="date"
        value={value}
      />
      <button className={BUTTON} data-date-jump-submit="" type="submit">
        Jump
      </button>
      <button
        aria-label="Close go to date"
        className={BUTTON}
        data-date-jump-close=""
        onClick={onClose}
        type="button"
      >
        <X aria-hidden="true" className="size-3.5" />
        <span>Close</span>
      </button>
    </form>
  );
};

export type MeasureReadoutBarProps = Readonly<{
  measuring: boolean;
  summary: MeasureSummary | null;
  pricePrecision: number;
  status: string;
  onClear: () => void;
}>;

// Constant-height status and transient measure slot (min-h-11) so toggling Measure
// causes zero vertical layout shift above the chart canvas (MASTER.md §3.6 rule 8).
export const MeasureReadoutBar = ({
  measuring,
  summary,
  pricePrecision,
  status,
  onClear,
}: MeasureReadoutBarProps) => {
  if (!measuring && summary === null) {
    return (
      <div className="flex min-h-11 items-center px-3 sm:px-4">
        <p aria-live="polite" className="text-muted-foreground text-xs">
          {status}
        </p>
      </div>
    );
  }
  return (
    <div
      aria-live="polite"
      className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 text-xs sm:mx-4"
      data-measure-readout=""
      role="status"
    >
      {summary === null ? (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <Ruler aria-hidden="true" className="size-3.5" />
          <span>
            Measure active — click two points on the chart (Escape to cancel).
          </span>
        </span>
      ) : (
        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
          <span className="inline-flex items-center gap-1.5 font-medium font-sans text-foreground">
            <Ruler aria-hidden="true" className="size-3.5" />
            <span>Measure</span>
          </span>
          <span
            className={
              summary.priceDelta >= 0 ? "text-success" : "text-destructive"
            }
          >
            {summary.priceDelta >= 0 ? "+" : ""}
            {summary.priceDelta.toFixed(pricePrecision)}
            {summary.percentChange === null
              ? ""
              : ` (${summary.percentChange >= 0 ? "+" : ""}${summary.percentChange.toFixed(2)}%)`}
          </span>
          <span className="text-muted-foreground">
            {summary.barCount} {summary.barCount === 1 ? "bar" : "bars"}
          </span>
          <span className="text-muted-foreground">{summary.durationLabel}</span>
          <span className="text-muted-foreground">
            {summary.cumulativeVolume === null
              ? "No volume in selected bars"
              : `Vol ${formatBigNumber(summary.cumulativeVolume)}`}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {status === "" ? null : (
          <span className="text-muted-foreground" data-measure-status="">
            {status}
          </span>
        )}
        <button
          className={BUTTON}
          data-clear-measure=""
          onClick={onClear}
          type="button"
        >
          Clear measure
        </button>
      </div>
    </div>
  );
};
