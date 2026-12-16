"use client";

import { cn } from "@darkfactory/ui";
import {
  Dialog,
  DialogBody,
  DialogContent,
} from "@darkfactory/ui/client/dialog";
import { Check, ChevronDown } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

export type SelectOption<T extends string = string> = Readonly<{
  value: T;
  label: string;
  disabled?: boolean;
}>;

export type TerminalSelectProps<T extends string = string> = Readonly<{
  id?: string | undefined;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string | undefined;
  ariaDescribedBy?: string | undefined;
  disabled?: boolean | undefined;
  placeholder?: string | undefined;
  className?: string | undefined;
  triggerClassName?: string | undefined;
}>;

const LISTBOX_MAX_HEIGHT = 288;

const computeMenuStyle = (
  trigger: HTMLButtonElement
): CSSProperties | undefined => {
  if (trigger.closest('[role="dialog"]') !== null) {
    return undefined;
  }
  const rect = trigger.getBoundingClientRect();
  const openUp =
    rect.bottom + LISTBOX_MAX_HEIGHT > window.innerHeight &&
    rect.top > LISTBOX_MAX_HEIGHT;
  return openUp
    ? {
        bottom: window.innerHeight - rect.top + 4,
        left: rect.left,
        minWidth: rect.width,
        position: "fixed",
      }
    : {
        left: rect.left,
        minWidth: rect.width,
        position: "fixed",
        top: rect.bottom + 4,
      };
};

export const TerminalSelect = <T extends string = string>({
  id,
  value,
  options,
  onChange,
  ariaLabel,
  ariaDescribedBy,
  disabled = false,
  placeholder = "Select option",
  className,
  triggerClassName,
}: TerminalSelectProps<T>) => {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | undefined>(
    undefined
  );
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const listboxId = `${triggerId}-listbox`;
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const trigger = triggerRef.current as HTMLButtonElement;
    const updatePosition = () => {
      setMenuStyle(computeMenuStyle(trigger));
    };
    updatePosition();
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current !== null &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.focus();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  const selected = options.find((option) => option.value === value);
  const displayLabel = selected ? selected.label : placeholder;

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const enabled = options.filter((option) => !option.disabled);
      if (enabled.length === 0) {
        return;
      }
      const currentIndex = enabled.findIndex(
        (option) => option.value === value
      );
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex =
        currentIndex === -1
          ? 0
          : (currentIndex + delta + enabled.length) % enabled.length;
      onChange((enabled[nextIndex] as SelectOption<T>).value);
    }
  };

  return (
    <div
      className={cn("relative min-w-0", className)}
      data-terminal-select=""
      ref={containerRef}
    >
      <button
        aria-controls={open ? listboxId : undefined}
        aria-describedby={ariaDescribedBy}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        role="combobox"
        className={cn(
          "flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-border bg-background px-3 text-left text-foreground text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
          triggerClassName
        )}
        data-value={value}
        disabled={disabled}
        id={triggerId}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef}
        type="button"
        value={value}
      >
        <span className="truncate">{displayLabel}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180"
          )}
        />
      </button>
      {open ? (
        <div
          aria-label={ariaLabel}
          aria-labelledby={ariaLabel === undefined ? triggerId : undefined}
          className={cn(
            "z-50 max-h-72 overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg",
            menuStyle === undefined && "absolute right-0 left-0 mt-1"
          )}
          id={listboxId}
          role="listbox"
          style={menuStyle}
        >
          {options.map((option) => {
            const isSelected = option.value === value;
            return (
              <button
                aria-selected={isSelected}
                className={cn(
                  "flex min-h-11 w-full items-center justify-between gap-2 rounded-sm px-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
                  isSelected &&
                    "bg-primary-subtle font-medium text-primary-subtle-foreground"
                )}
                data-option-value={option.value}
                disabled={option.disabled}
                key={option.value}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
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

export type SegmentedOption<T extends string = string> = Readonly<{
  value: T;
  label: string;
  count?: number;
  disabled?: boolean;
}>;

export type SegmentedControlProps<T extends string = string> = Readonly<{
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  className?: string;
}>;

export const SegmentedControl = <T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  className,
}: SegmentedControlProps<T>) => (
  <div
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledBy}
    className={cn(
      "inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1",
      className
    )}
    data-segmented-control=""
    role="radiogroup"
  >
    {options.map((option) => {
      const active = option.value === value;
      return (
        <button
          aria-checked={active}
          className={cn(
            "inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 font-medium text-sm transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
            active
              ? "border-primary-border bg-primary-subtle text-primary-subtle-foreground shadow-xs"
              : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
          )}
          data-value={option.value}
          disabled={option.disabled}
          key={option.value}
          onClick={() => onChange(option.value)}
          role="radio"
          type="button"
        >
          <span>{option.label}</span>
          {option.count === undefined ? null : (
            <span className="font-mono text-xs tabular-nums opacity-80">
              ({option.count})
            </span>
          )}
        </button>
      );
    })}
  </div>
);

export type TerminalSwitchProps = Readonly<{
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  disabled?: boolean;
  className?: string;
}>;

export const TerminalSwitch = ({
  id,
  checked,
  onCheckedChange,
  ariaLabel,
  ariaLabelledBy,
  disabled = false,
  className,
}: TerminalSwitchProps) => (
  <button
    aria-checked={checked}
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledBy}
    className={cn(
      "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
      className
    )}
    data-terminal-switch=""
    disabled={disabled}
    id={id}
    onClick={() => onCheckedChange(!checked)}
    role="switch"
    type="button"
  >
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex h-6 w-11 items-center rounded-full border transition-colors",
        checked ? "border-primary bg-primary" : "border-border bg-muted"
      )}
    >
      <span
        className={cn(
          "inline-block size-4 rounded-full bg-background shadow-xs transition-transform",
          checked ? "translate-x-5" : "translate-x-1"
        )}
      />
    </span>
  </button>
);

export type TerminalSliderProps = Readonly<{
  id?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
}>;

const clampSnap = (
  raw: number,
  min: number,
  max: number,
  step: number
): number => {
  const clamped = Math.min(max, Math.max(min, raw));
  const steps = Math.round((clamped - min) / step);
  const snapped = min + steps * step;
  const stepText = step.toString();
  const dotIndex = stepText.indexOf(".");
  const decimals = dotIndex === -1 ? 0 : stepText.length - dotIndex - 1;
  return Number(Math.min(max, Math.max(min, snapped)).toFixed(decimals));
};

export const TerminalSlider = ({
  id,
  value,
  min,
  max,
  step = 1,
  onChange,
  ariaLabel,
  disabled = false,
  className,
}: TerminalSliderProps) => {
  const draggingRef = useRef(false);
  const pct =
    max > min
      ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))
      : 0;

  const emitFromPointer = (element: HTMLDivElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
    onChange(clampSnap(min + ratio * (max - min), min, max, step));
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) {
      return;
    }
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    emitFromPointer(event.currentTarget, event.clientX);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || !draggingRef.current) {
      return;
    }
    emitFromPointer(event.currentTarget, event.clientX);
  };

  const handlePointerEnd = () => {
    draggingRef.current = false;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) {
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      onChange(clampSnap(value + step, min, max, step));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      onChange(clampSnap(value - step, min, max, step));
    } else if (event.key === "Home") {
      event.preventDefault();
      onChange(min);
    } else if (event.key === "End") {
      event.preventDefault();
      onChange(max);
    }
  };

  return (
    <div
      aria-disabled={disabled || undefined}
      aria-label={ariaLabel}
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={value}
      className={cn(
        "relative flex min-h-11 w-full cursor-pointer touch-none select-none items-center focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        disabled && "cursor-not-allowed opacity-50",
        className
      )}
      data-terminal-slider=""
      id={id}
      onKeyDown={handleKeyDown}
      onLostPointerCapture={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      role="slider"
      tabIndex={disabled ? -1 : 0}
    >
      <div className="relative h-1.5 w-full rounded-full bg-muted">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-primary"
          style={{ width: `${pct}%` }}
        />
        <span
          aria-hidden="true"
          className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary shadow-sm"
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  );
};

export type TerminalDrawerProps = Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}>;

export const TerminalDrawer = ({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
}: TerminalDrawerProps) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent
      className={cn(
        "fixed inset-y-0 top-0 right-0 left-auto flex h-dvh max-h-dvh w-full max-w-xl translate-x-0 translate-y-0 flex-col overflow-y-auto rounded-none border-border border-y-0 border-r-0 border-l bg-card p-6 sm:max-w-xl",
        className
      )}
      closeLabel="Close drawer"
      description={description}
      onEscapeKeyDown={(event) => {
        if (
          document.querySelector('[role="dialog"] [role="listbox"]') !== null
        ) {
          event.preventDefault();
        }
      }}
      title={title}
    >
      <DialogBody className="flex-1 overflow-y-auto pt-2">
        {children}
      </DialogBody>
    </DialogContent>
  </Dialog>
);
