// What: Accessible dark-theme interactive controls (Switch, SegmentedPills, DarkSelect, PaginationBar)
// using MASTER.md shadcn tokens without native OS <select> or browser checkboxes.
// Used by: Wave 4 portal and account settings pages.
"use client";

import { Button, cn } from "@darkfactory/ui";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export interface DarkSwitchProps {
  readonly checked: boolean;
  readonly className?: string | undefined;
  readonly description?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly id: string;
  readonly label: string;
  readonly name?: string | undefined;
  readonly onBlur?: (() => void) | undefined;
  readonly onCheckedChange: (checked: boolean) => void;
}

export const DarkSwitch = ({
  checked,
  className,
  description,
  disabled = false,
  id,
  label,
  name,
  onBlur,
  onCheckedChange,
}: DarkSwitchProps) => {
  const descriptionId = description ? `${id}-description` : undefined;
  return (
    <div
      className={cn(
        "flex min-h-11 items-center justify-between gap-4 py-3",
        className
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <label
          className="block cursor-pointer font-medium text-foreground text-sm"
          htmlFor={id}
        >
          {label}
        </label>
        {description ? (
          <p className="text-muted-foreground text-xs" id={descriptionId}>
            {description}
          </p>
        ) : null}
      </div>
      <button
        aria-checked={checked}
        aria-describedby={descriptionId}
        className={cn(
          "relative inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
        )}
        data-state={checked ? "checked" : "unchecked"}
        disabled={disabled}
        id={id}
        name={name}
        onBlur={onBlur}
        onClick={() => onCheckedChange(!checked)}
        role="switch"
        type="button"
      >
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none flex h-6 w-11 items-center rounded-full border p-0.5 transition-colors",
            checked ? "border-primary bg-primary" : "border-border bg-muted"
          )}
        >
          <span
            className={cn(
              "block size-4.5 rounded-full shadow-xs transition-transform",
              checked
                ? "translate-x-5 bg-primary-foreground"
                : "translate-x-0 bg-foreground/75"
            )}
          />
        </span>
      </button>
    </div>
  );
};

export interface SegmentedPillOption<T extends string> {
  readonly count?: number | undefined;
  readonly label: string;
  readonly value: T;
}

export interface SegmentedPillsProps<T extends string> {
  readonly ariaLabel?: string | undefined;
  readonly ariaLabelledBy?: string | undefined;
  readonly className?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly mode?: "group" | "tablist" | undefined;
  readonly onChange: (value: T) => void;
  readonly options: readonly SegmentedPillOption<T>[];
  readonly value: T;
}

export const SegmentedPills = <T extends string>({
  ariaLabel,
  ariaLabelledBy,
  className,
  disabled = false,
  mode = "group",
  onChange,
  options,
  value,
}: SegmentedPillsProps<T>) => {
  const containerClass = cn(
    "inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1",
    className
  );
  const pillClass = (active: boolean) =>
    cn(
      "inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50",
      active
        ? "bg-primary text-primary-foreground shadow-xs"
        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
    );

  if (mode === "tablist") {
    return (
      <div
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={containerClass}
        role="tablist"
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              aria-selected={active}
              className={pillClass(active)}
              data-pill-value={option.value}
              disabled={disabled}
              key={option.value}
              onClick={() => onChange(option.value)}
              role="tab"
              type="button"
            >
              <span>{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <fieldset
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={containerClass}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            aria-pressed={active}
            className={pillClass(active)}
            data-pill-value={option.value}
            disabled={disabled}
            key={option.value}
            onClick={() => onChange(option.value)}
            type="button"
          >
            <span>{option.label}</span>
            {option.count === undefined ? null : (
              <span
                className={cn(
                  "text-xs tabular-nums",
                  active
                    ? "text-primary-foreground/85"
                    : "text-muted-foreground"
                )}
              >
                ({option.count})
              </span>
            )}
          </button>
        );
      })}
    </fieldset>
  );
};

export interface DarkSelectOption<T extends string> {
  readonly label: string;
  readonly value: T;
}

export interface DarkSelectProps<T extends string> {
  readonly ariaBusy?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly ariaLabelledBy?: string | undefined;
  readonly className?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly onBlur?: (() => void) | undefined;
  readonly onChange: (value: T) => void;
  readonly options: readonly DarkSelectOption<T>[];
  readonly placeholder?: string | undefined;
  readonly value: T;
}

export const DarkSelect = <T extends string>({
  ariaBusy,
  ariaLabel,
  ariaLabelledBy,
  className,
  disabled = false,
  id,
  name,
  onBlur,
  onChange,
  options,
  placeholder = "Select option",
  value,
}: DarkSelectProps<T>) => {
  const [open, setOpen] = useState(false);
  const isOpen = open && !disabled;
  const generatedId = useId();
  const listId = `${id ?? generatedId}-listbox`;
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = options.find((option) => option.value === value);

  useEffect(() => {
    if (!isOpen) return;
    const closeIfOutside = (target: EventTarget | null) => {
      if (
        containerRef.current !== null &&
        !containerRef.current.contains(target as Node)
      ) {
        setOpen(false);
      }
    };
    const onPointerDown = (event: MouseEvent) => closeIfOutside(event.target);
    const onFocusIn = (event: FocusEvent) => closeIfOutside(event.target);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  const stepSelection = (delta: 1 | -1) => {
    if (options.length === 0) return;
    const currentIndex = options.findIndex((option) => option.value === value);
    const nextIndex =
      currentIndex === -1
        ? 0
        : (currentIndex + delta + options.length) % options.length;
    const next = options[nextIndex];
    if (next !== undefined) onChange(next.value);
  };

  return (
    <div className={cn("relative", className)} ref={containerRef}>
      <button
        aria-busy={ariaBusy}
        aria-controls={listId}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-foreground text-sm transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
        data-select-value={value}
        disabled={disabled}
        id={id}
        name={name}
        onBlur={onBlur}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            stepSelection(1);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            stepSelection(-1);
          }
        }}
        ref={triggerRef}
        role="combobox"
        type="button"
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            isOpen && "rotate-180"
          )}
        />
      </button>
      {isOpen ? (
        <div
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className="absolute right-0 left-0 z-30 mt-1 max-h-64 space-y-0.5 overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
          id={listId}
          role="listbox"
        >
          {options.map((option) => {
            const isSelected = option.value === value;
            return (
              <button
                aria-selected={isSelected}
                className={cn(
                  "flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isSelected && "bg-accent/60 font-medium text-foreground"
                )}
                data-option-value={option.value}
                key={option.value}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                role="option"
                type="button"
              >
                <span className="truncate">{option.label}</span>
                {isSelected ? (
                  <Check
                    aria-hidden="true"
                    className="size-4 shrink-0 text-primary"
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

export interface PaginationBarProps {
  readonly ariaLabel: string;
  readonly onPageChange: (page: number) => void;
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export const PaginationBar = ({
  ariaLabel,
  onPageChange,
  page,
  pageSize,
  total,
}: PaginationBarProps) => {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(0, page), pageCount - 1);
  if (total === 0) return null;
  const start = currentPage * pageSize + 1;
  const end = Math.min(total, (currentPage + 1) * pageSize);

  return (
    <nav
      aria-label={ariaLabel}
      className="flex flex-wrap items-center justify-between gap-3 border-border border-t px-4 py-2.5 text-sm"
    >
      <p className="text-muted-foreground tabular-nums" role="status">
        Showing {start} to {end} of {total} · Page {currentPage + 1} of{" "}
        {pageCount}
      </p>
      {pageCount > 1 ? (
        <div className="flex items-center gap-2">
          <Button
            className="min-h-11"
            disabled={currentPage === 0}
            onClick={() => onPageChange(currentPage - 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            Previous
          </Button>
          <Button
            className="min-h-11"
            disabled={currentPage + 1 >= pageCount}
            onClick={() => onPageChange(currentPage + 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            Next
          </Button>
        </div>
      ) : null}
    </nav>
  );
};
