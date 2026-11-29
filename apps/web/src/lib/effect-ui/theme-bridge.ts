// What: ShadCn Theme Token Bridge for @effect/ui-kit headless components across all 11 DarkFactory themes.
// Used by: apps/web/src/components/effect-ui/primitives.ts, apps/web/src/components/effect-ui/feature-flags-island.ts.
// See: packages/ui/src/styles.css, packages/ui/src/button.tsx, packages/ui/src/badge.tsx, docs/vertex-rebuild/effect-ui-migration.md.
import { cn } from "@darkfactory/ui";

export type EffectButtonVariant = "default" | "outline";
export type EffectButtonSize = "default" | "sm";
export type EffectBadgeVariant = "default" | "outline" | "secondary";

const BUTTON_BASE =
  "touch-target inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap font-medium text-sm outline-none transition-colors duration-fast ease-out before:rounded-md before:transition-colors before:duration-fast focus-visible:before:border-ring focus-visible:before:ring-[3px] focus-visible:before:ring-ring/50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0";

const BUTTON_VARIANTS: Readonly<Record<EffectButtonVariant, string>> =
  Object.freeze({
    default:
      "text-primary-foreground before:bg-primary hover:before:bg-primary/90",
    outline:
      "text-foreground before:border before:border-border before:bg-background before:shadow-xs hover:text-accent-foreground hover:before:bg-accent dark:before:border-input dark:before:bg-input/30 dark:hover:before:bg-input/50",
  });

const BUTTON_SIZES: Readonly<Record<EffectButtonSize, string>> = Object.freeze({
  default: "px-4 [--chrome-h:2.25rem]",
  sm: "px-3 text-xs [--chrome-h:2rem]",
});

export interface EffectButtonStyleOptions {
  readonly className?: string;
  readonly size?: EffectButtonSize;
  readonly variant?: EffectButtonVariant;
}

/** ShadCn button class recipe matching @darkfactory/ui with 44x44px touch-target hit box and @effect/ui-kit data-disabled state. */
export const effectButtonClass = ({
  className,
  size = "default",
  variant = "default",
}: EffectButtonStyleOptions = {}): string =>
  cn(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], className);

/** 44x44px hit box for @effect/ui-kit Switch root; forwards presence-only data-checked / data-unchecked / data-disabled via group/switch. */
export const effectSwitchRootClass = (className?: string): string =>
  cn(
    "group/switch inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[disabled]:pointer-events-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
    className
  );

/** Visual track inside Switch root; inherits ShadCn --primary / --muted / --border tokens across dark and light themes. */
export const effectSwitchTrackClass = (className?: string): string =>
  cn(
    "inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition-colors duration-fast ease-out group-data-[checked]/switch:border-primary group-data-[unchecked]/switch:border-border group-data-[checked]/switch:bg-primary group-data-[unchecked]/switch:bg-muted",
    className
  );

/**
 * Switch thumb styled via @effect/ui-kit presence-only data-checked / data-unchecked attributes.
 * Checked uses primary-foreground over primary; unchecked uses foreground over muted (>= 7:1 WCAG 1.4.11 contrast across dark and light themes).
 */
export const effectSwitchThumbClass = (className?: string): string =>
  cn(
    "block size-4 rounded-full shadow-xs transition-transform duration-fast ease-out data-[checked]:translate-x-5 data-[unchecked]:translate-x-0 data-[checked]:bg-primary-foreground data-[unchecked]:bg-foreground",
    className
  );

/** ShadCn segmented tab list container; scrolls safely on 375px viewports without page overflow. */
export const effectTabsListClass = (className?: string): string =>
  cn(
    "inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-muted-foreground",
    className
  );

/** ShadCn tab trigger styled via @effect/ui-kit presence-only data-active / data-disabled with 44x44px touch-target hit box. */
export const effectTabsTriggerClass = (className?: string): string =>
  cn(
    "touch-target inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap px-3 font-medium text-muted-foreground text-sm outline-none transition-colors duration-fast ease-out [--chrome-h:2rem] before:rounded-md before:transition-colors before:duration-fast hover:text-foreground focus-visible:before:border-ring focus-visible:before:ring-2 focus-visible:before:ring-ring data-[disabled]:pointer-events-none data-[active]:text-foreground data-[disabled]:opacity-50 data-[active]:before:bg-background data-[active]:before:shadow-xs",
    className
  );

/** Active tabpanel container for @effect/ui-kit Tabs. */
export const effectTabsPanelClass = (className?: string): string =>
  cn(
    "min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring",
    className
  );

/** Hairline divider for @effect/ui-kit Separator using ShadCn --border token. */
export const effectSeparatorClass = (className?: string): string =>
  cn("h-px w-full shrink-0 bg-border", className);

const BADGE_BASE =
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-full border border-transparent px-2 py-0.5 font-medium text-xs transition-[color,box-shadow]";

const BADGE_VARIANTS: Readonly<Record<EffectBadgeVariant, string>> =
  Object.freeze({
    default: "bg-primary text-primary-foreground",
    outline: "border-border text-foreground",
    secondary: "bg-secondary text-secondary-foreground",
  });

/** ShadCn badge class recipe matching @darkfactory/ui Badge. */
export const effectBadgeClass = (
  variant: EffectBadgeVariant = "default",
  className?: string
): string => cn(BADGE_BASE, BADGE_VARIANTS[variant], className);
