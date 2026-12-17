"use client";

// What: Reusable Wave 3 terminal UI primitives (segmented pill bars, themed toggle switches,
// slide-over form drawers, pagination bar, risk-cap gauge bars, and master-detail split panes)
// built strictly over MASTER.md and Vertex semantic tokens with 44px minimum touch targets.
// Used by: Wave 3 portal workspaces (/dashboard, /portfolio, /drafts, /watchlist, /price-alerts,
// /pick-lists, /papers, /deep-value, /smart-money, /markets, /library, /semantic-terms).

import { Button, cn } from "@darkfactory/ui";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

export interface SegmentedOption<T extends string = string> {
  readonly count?: number | undefined;
  readonly label: string;
  readonly value: T;
}

export interface SegmentedPillsProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly className?: string;
  readonly onChange: (value: T) => void;
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
}

/** Accessible segmented pill bar replacing native <select> and stacked filter controls. */
export const SegmentedPills = <T extends string>({
  ariaLabel,
  className,
  onChange,
  options,
  value,
}: SegmentedPillsProps<T>) => (
  <div
    aria-label={ariaLabel}
    className={cn(
      "inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-card p-1",
      className
    )}
    data-slot="segmented-pills"
    role="group"
  >
    {options.map((option) => {
      const active = option.value === value;
      return (
        <button
          aria-pressed={active}
          className={cn(
            "inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 font-medium text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            active
              ? "border-primary bg-primary text-primary-foreground shadow-xs"
              : "border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          )}
          data-value={option.value}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          <span>{option.label}</span>
          {option.count === undefined ? null : (
            <span className="font-mono text-[11px] tabular-nums">
              ({option.count})
            </span>
          )}
        </button>
      );
    })}
  </div>
);

export interface TerminalSwitchProps {
  readonly checked: boolean;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly label: string;
  readonly onCheckedChange: (checked: boolean) => void;
}

/** Accessible themed switch replacing native blue browser checkboxes. */
export const TerminalSwitch = ({
  checked,
  className,
  disabled = false,
  id,
  label,
  onCheckedChange,
}: TerminalSwitchProps) => {
  const fallbackId = useId();
  const controlId = id ?? fallbackId;
  return (
    <button
      aria-checked={checked}
      aria-label={label}
      className={cn(
        "inline-flex min-h-11 items-center gap-2.5 rounded-lg border px-3 py-1.5 font-medium text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        checked
          ? "border-[var(--vx-viz-gold-accent)]/60 bg-[var(--vx-viz-gold-accent)]/10 text-foreground"
          : "border-border bg-card text-muted-foreground hover:text-foreground",
        className
      )}
      data-slot="terminal-switch"
      disabled={disabled}
      id={controlId}
      onClick={() => onCheckedChange(!checked)}
      role="switch"
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors",
          checked
            ? "border-[var(--vx-viz-gold)] bg-[var(--vx-viz-gold)]"
            : "border-border-strong bg-muted"
        )}
      >
        <span
          className={cn(
            "block size-3.5 rounded-full shadow-xs transition-transform",
            checked
              ? "translate-x-4 bg-background"
              : "translate-x-0.5 bg-muted-foreground"
          )}
        />
      </span>
      <span>{label}</span>
    </button>
  );
};

export interface TerminalDrawerProps {
  readonly children: ReactNode;
  readonly description?: string;
  readonly onClose: () => void;
  readonly open: boolean;
  readonly title: string;
}

/** Slide-over drawer for secondary creation/import forms so primary data sits above the fold. */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const TerminalDrawer = ({
  children,
  description,
  onClose,
  open,
  title,
}: TerminalDrawerProps) => {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const previous = document.activeElement;
    panel?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusables = [
        ...document.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ].filter((el) => panel?.contains(el));
      const first = focusables[0];
      const last = focusables.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === panel)
      ) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        aria-label={`Dismiss ${title}`}
        className="fixed inset-0 bg-black/60"
        data-slot="terminal-drawer-backdrop"
        onClick={onClose}
        tabIndex={-1}
        type="button"
      />
      <div
        aria-labelledby={titleId}
        aria-modal="true"
        className="relative z-10 flex h-full w-full max-w-lg flex-col border-border border-l bg-background shadow-lg outline-none"
        data-slot="terminal-drawer"
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <div className="flex items-start justify-between gap-3 border-border border-b px-5 py-4">
          <div className="min-w-0">
            <h2
              className="font-semibold text-base text-foreground"
              id={titleId}
            >
              {title}
            </h2>
            {description ? (
              <p className="mt-0.5 text-muted-foreground text-xs">
                {description}
              </p>
            ) : null}
          </div>
          <Button
            aria-label={`Close ${title}`}
            onClick={onClose}
            size="icon"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
};

export interface TerminalPaginationProps {
  readonly onPageChange: (page: number) => void;
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
}

/** Compact Koyfin-style pagination strip for long tables. */
export const TerminalPagination = ({
  onPageChange,
  page,
  pageSize,
  totalItems,
}: TerminalPaginationProps) => {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const clampedPage = Math.min(Math.max(1, page), totalPages);
  const start = totalItems === 0 ? 0 : (clampedPage - 1) * pageSize + 1;
  const end = Math.min(totalItems, clampedPage * pageSize);

  return (
    <nav
      aria-label="Table pagination"
      className="flex flex-wrap items-center justify-between gap-2 border-border border-t px-4 py-2.5 text-muted-foreground text-xs"
      data-slot="terminal-pagination"
    >
      <span className="font-mono tabular-nums">
        {totalItems === 0
          ? "0 rows"
          : `Showing ${start}–${end} of ${totalItems} · Page ${clampedPage} of ${totalPages}`}
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          disabled={clampedPage <= 1}
          onClick={() => onPageChange(clampedPage - 1)}
          size="sm"
          type="button"
          variant="outline"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          Prev
        </Button>
        <Button
          disabled={clampedPage >= totalPages}
          onClick={() => onPageChange(clampedPage + 1)}
          size="sm"
          type="button"
          variant="outline"
        >
          Next
          <ChevronRight aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </nav>
  );
};

export interface RiskCapBarProps {
  readonly currentPct: number;
  readonly label: string;
  readonly limitPct: number;
  readonly tone?: "auto" | "gold" | "info";
}

const riskBarColor = (
  ratio: number,
  tone: "auto" | "gold" | "info"
): string => {
  if (tone === "gold") return "bg-[var(--vx-viz-gold)]";
  if (tone === "info") return "bg-[var(--vx-viz-cyan)]";
  if (ratio >= 0.9) return "bg-destructive";
  if (ratio >= 0.65) return "bg-[var(--vx-viz-gold)]";
  return "bg-[var(--vx-viz-bull)]";
};

/** Visual 2% / 6% NLV or budget utilization gauge bar. */
export const RiskCapBar = ({
  currentPct,
  label,
  limitPct,
  tone = "auto",
}: RiskCapBarProps) => {
  const safeLimit = limitPct > 0 ? limitPct : 1;
  const ratio = Math.max(0, Math.min(1, currentPct / safeLimit));
  const widthPct = `${Math.round(ratio * 100)}%`;

  return (
    <div className="space-y-1.5" data-slot="risk-cap-bar">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium font-mono text-foreground tabular-nums">
          {currentPct.toFixed(2)}% / {limitPct.toFixed(2)}%
        </span>
      </div>
      <div
        aria-label={`${label}: ${currentPct.toFixed(2)}% of ${limitPct.toFixed(2)}%`}
        aria-valuemax={limitPct}
        aria-valuemin={0}
        aria-valuenow={currentPct}
        className="h-2 w-full overflow-hidden rounded-full border border-border-strong bg-background"
        role="progressbar"
      >
        <div
          className={cn(
            "h-full rounded-full transition-all",
            riskBarColor(ratio, tone)
          )}
          style={{ width: widthPct }}
        />
      </div>
    </div>
  );
};

export interface TerminalSplitPaneProps {
  readonly className?: string;
  readonly detail: ReactNode;
  readonly main: ReactNode;
}

/** Full-bleed responsive master-detail 2-pane workspace with 1px hairline border. */
export const TerminalSplitPane = ({
  className,
  detail,
  main,
}: TerminalSplitPaneProps) => (
  <div
    className={cn(
      "grid min-w-0 grid-cols-1 overflow-x-clip rounded-xl border border-border bg-card xl:grid-cols-[minmax(0,1fr)_380px]",
      className
    )}
    data-slot="terminal-split-pane"
  >
    <div className="min-w-0 overflow-x-clip">{main}</div>
    <aside className="min-w-0 border-border border-t bg-background/40 p-4 xl:border-t-0 xl:border-l">
      {detail}
    </aside>
  </div>
);
