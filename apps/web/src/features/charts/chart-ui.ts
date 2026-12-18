// Accessible chart toolbar control classes following design-system/darkfactory/MASTER.md §3.5:
// minimum 44x44 px interactive hit box (min-h-11 min-w-11) using semantic shadcn tokens,
// visible focus rings, press feedback, and zero hover translation.
export const CHART_BUTTON =
  "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-foreground text-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50 motion-safe:active:scale-(--press-scale) aria-pressed:border-foreground aria-pressed:bg-muted";
export const CHART_FIELD =
  "min-h-11 rounded-md border border-border bg-background px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1";
