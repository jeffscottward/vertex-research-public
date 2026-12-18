"use client";

// What: Reusable accessible terminal controls (custom combobox select, styled toggle pill
// checkbox, and segmented pill strip) that eliminate raw native <select> elements and visible
// bright-blue browser checkboxes while preserving keyboard accessibility, ARIA roles,
// light/dark/system tokens, and Playwright/unit-test compatibility.
// Used by: Wave 1 P0 portal workspaces (/charts, /stock/[symbol], /flow, /plays, /academy).

import { cn } from "@darkfactory/ui";
import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

export type TerminalSelectOption = Readonly<{
  value: string;
  label: string;
  disabled?: boolean;
}>;

export type TerminalSelectProps = Readonly<{
  id?: string;
  ariaDescribedBy?: string | undefined;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  value: string;
  options: readonly TerminalSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  prefix?: string;
  disabled?: boolean;
  size?: "compact" | "default";
  className?: string;
  menuClassName?: string;
  triggerDataAttrs?: Readonly<Record<string, string>>;
}>;

const enabledIndices = (options: readonly TerminalSelectOption[]): number[] => {
  const result: number[] = [];
  for (let i = 0; i < options.length; i += 1) {
    if (options[i]?.disabled !== true) result.push(i);
  }
  return result;
};

/**
 * Accessible custom combobox replacing raw native <select>.
 * Supports mouse click, Escape, ArrowUp/ArrowDown, Home/End, Enter/Space, and click-outside close.
 */
export const TerminalSelect = ({
  id,
  ariaDescribedBy,
  ariaLabel,
  ariaLabelledBy,
  value,
  options,
  onChange,
  placeholder = "Select…",
  prefix,
  disabled = false,
  size = "default",
  className,
  menuClassName,
  triggerDataAttrs,
}: TerminalSelectProps) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const listboxId = `${triggerId}-listbox`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption =
    selectedIndex >= 0 ? options[selectedIndex] : undefined;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const openMenu = () => {
    const enabled = enabledIndices(options);
    const initial =
      selectedIndex >= 0 && options[selectedIndex]?.disabled !== true
        ? selectedIndex
        : (enabled[0] ?? -1);
    setActiveIndex(initial);
    setOpen(true);
  };

  const closeMenu = (restoreFocus: boolean) => {
    setOpen(false);
    setActiveIndex(-1);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const commit = (option: TerminalSelectOption) => {
    if (option.disabled === true) return;
    onChange(option.value);
    closeMenu(true);
  };

  const stepActive = (direction: 1 | -1) => {
    const enabled = enabledIndices(options);
    if (enabled.length === 0) return;
    const pos = enabled.indexOf(activeIndex);
    const nextIndex = enabled[
      (pos + direction + enabled.length) % enabled.length
    ] as number;
    setActiveIndex(nextIndex);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      stepActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      stepActive(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      const first = enabledIndices(options)[0];
      if (first !== undefined) setActiveIndex(first);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      const enabled = enabledIndices(options);
      const last = enabled.at(-1);
      if (last !== undefined) setActiveIndex(last);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = options[activeIndex];
      if (option !== undefined) commit(option);
      return;
    }
    if (event.key === "Tab") setOpen(false);
  };

  const activeOptionId =
    open && activeIndex >= 0 ? `${triggerId}-opt-${activeIndex}` : undefined;

  return (
    <div className={cn("relative inline-block", className)} ref={rootRef}>
      <button
        aria-activedescendant={activeOptionId}
        aria-controls={listboxId}
        aria-describedby={ariaDescribedBy}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn(
          "inline-flex min-h-11 w-full min-w-11 items-center justify-between gap-2 rounded-md border border-border-strong bg-card text-left text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50",
          size === "compact" ? "px-2.5 text-xs" : "px-3 text-sm",
          open &&
            "border-[var(--vx-viz-gold-accent)] ring-1 ring-[var(--vx-viz-gold-accent)]/40"
        )}
        data-terminal-select=""
        data-value={value}
        disabled={disabled}
        id={triggerId}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={onKeyDown}
        ref={triggerRef}
        role="combobox"
        type="button"
        {...triggerDataAttrs}
      >
        <span className="min-w-0 truncate">
          {prefix === undefined ? null : (
            <span className="mr-1 text-muted-foreground">{prefix}:</span>
          )}
          <span
            className={
              selectedOption === undefined
                ? "text-muted-foreground"
                : "font-medium"
            }
          >
            {selectedOption?.label ?? placeholder}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180"
          )}
        />
      </button>
      {open ? (
        <div
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={cn(
            "absolute top-full left-0 z-30 mt-1 max-h-64 min-w-full overflow-y-auto rounded-md border border-border-strong bg-popover p-1 text-popover-foreground shadow-md",
            menuClassName
          )}
          id={listboxId}
          role="listbox"
        >
          {options.map((option, index) => {
            const selected = option.value === value;
            const highlighted = index === activeIndex;
            return (
              <button
                aria-disabled={option.disabled === true ? true : undefined}
                aria-selected={selected}
                className={cn(
                  "flex w-full cursor-pointer select-none items-center justify-between gap-2 rounded-sm px-2.5 text-left text-xs transition-colors",
                  size === "compact"
                    ? "min-h-11 py-1"
                    : "min-h-11 py-1.5 text-sm",
                  option.disabled === true &&
                    "pointer-events-none text-muted-foreground opacity-50",
                  selected &&
                    "bg-[var(--vx-viz-gold-accent)]/15 font-medium text-foreground",
                  highlighted && !selected && "bg-muted text-foreground",
                  !(selected || highlighted) && "hover:bg-muted"
                )}
                data-option-value={option.value}
                id={`${triggerId}-opt-${index}`}
                key={option.value}
                onClick={() => commit(option)}
                onMouseDown={(event) => event.preventDefault()}
                role="option"
                tabIndex={-1}
                type="button"
              >
                <span className="truncate">{option.label}</span>
                {selected ? (
                  <Check
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-[var(--vx-viz-gold)]"
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

export type TerminalToggleChipProps = Readonly<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  ariaDescribedBy?: string | undefined;
  size?: "compact" | "default";
  className?: string;
  inputDataAttrs?: Readonly<Record<string, string>>;
}>;

/**
 * Styled checkbox pill that overlays a full-box transparent native <input type="checkbox">
 * so Playwright .check()/.uncheck(), keyboard Space, aria-describedby, and role="checkbox"
 * stay native while zero bright-blue browser checkboxes appear visually.
 */
export const TerminalToggleChip = ({
  checked,
  onChange,
  label,
  disabled = false,
  ariaDescribedBy,
  size = "compact",
  className,
  inputDataAttrs,
}: TerminalToggleChipProps) => (
  <label
    className={cn(
      "relative inline-flex min-h-11 min-w-11 select-none items-center gap-1.5 rounded-md border font-medium transition-colors focus-within:outline-2 focus-within:outline-ring focus-within:outline-offset-1",
      size === "compact" ? "px-2.5 text-xs" : "px-3 text-sm",
      disabled
        ? "cursor-not-allowed border-border bg-muted/40 text-muted-foreground opacity-60"
        : checked
          ? "cursor-pointer border-[var(--vx-viz-gold-accent)]/70 bg-[var(--vx-viz-gold-accent)]/15 text-foreground"
          : "cursor-pointer border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
      className
    )}
    data-toggle-active={checked ? "true" : "false"}
  >
    <input
      aria-describedby={ariaDescribedBy}
      checked={checked}
      className="absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      type="checkbox"
      {...inputDataAttrs}
    />
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center rounded-xs border transition-colors",
        checked
          ? "border-[var(--vx-viz-gold-accent)] bg-[var(--vx-viz-gold-accent)] text-black"
          : "border-border-strong bg-background"
      )}
    >
      {checked ? <Check className="size-2.5 stroke-[3]" /> : null}
    </span>
    <span>{label}</span>
  </label>
);

export type SegmentedPillOption<Value extends string> = Readonly<{
  value: Value;
  label: string;
  count?: number;
  badge?: string;
}>;

export type SegmentedPillsProps<Value extends string> = Readonly<{
  ariaLabel: string;
  options: readonly SegmentedPillOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  size?: "compact" | "default";
  className?: string;
  groupDataAttrs?: Readonly<Record<string, string>>;
}>;

/** Next tab index for WAI-ARIA horizontal tablist navigation, or null for unhandled keys. */
export const tablistNextIndex = (
  current: number,
  count: number,
  key: string
): number | null => {
  if (count <= 0) return null;
  if (key === "ArrowRight") return (current + 1) % count;
  if (key === "ArrowLeft") return (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
};

/** Compact segmented pill selector with gold/primary active terminal highlight. */
export const SegmentedPills = <Value extends string>({
  ariaLabel,
  options,
  value,
  onChange,
  size = "compact",
  className,
  groupDataAttrs,
}: SegmentedPillsProps<Value>) => (
  <div
    aria-label={ariaLabel}
    className={cn(
      "inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5",
      className
    )}
    role="group"
    {...groupDataAttrs}
  >
    {options.map((option) => {
      const active = option.value === value;
      return (
        <button
          aria-pressed={active}
          className={cn(
            "inline-flex items-center justify-center gap-1.5 rounded-sm font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1",
            size === "compact" ? "h-7 px-2 text-xs" : "min-h-10 px-3 text-sm",
            active
              ? "bg-[var(--vx-viz-gold-accent)]/15 text-foreground shadow-xs ring-1 ring-[var(--vx-viz-gold-accent)]/60"
              : "text-muted-foreground hover:text-foreground"
          )}
          data-pill-value={option.value}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          <span>{option.label}</span>
          {option.count === undefined ? null : (
            <span className="text-[11px] opacity-75">({option.count})</span>
          )}
          {option.badge === undefined ? null : (
            <span className="rounded bg-destructive/20 px-1 text-[10px] text-destructive">
              {option.badge}
            </span>
          )}
        </button>
      );
    })}
  </div>
);
