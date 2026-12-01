// What: Core shared @effect/ui-kit headless primitives styled with the ShadCn Theme Token Bridge.
// Used by: apps/web/src/components/effect-ui/feature-flags-island.ts.
// See: apps/web/src/lib/effect-ui/theme-bridge.ts, docs/vertex-rebuild/effect-ui-migration.md.
import type { H } from "@effect/ui/html/Html";
import type { Content } from "@effect/ui/View";
import { Button, Separator, Switch, Tabs } from "@effect/ui-kit";

import {
  type EffectBadgeVariant,
  type EffectButtonSize,
  type EffectButtonVariant,
  effectBadgeClass,
  effectButtonClass,
  effectSeparatorClass,
  effectSwitchRootClass,
  effectSwitchThumbClass,
  effectSwitchTrackClass,
  effectTabsListClass,
  effectTabsPanelClass,
  effectTabsTriggerClass,
} from "../../lib/effect-ui/theme-bridge.ts";

export type DataAttributes = Readonly<Record<string, string | undefined>>;

export interface EffectButtonConfig<Msg> {
  readonly className?: string;
  readonly dataAttributes?: DataAttributes;
  readonly disabled?: boolean;
  readonly onPress: Msg;
  readonly size?: EffectButtonSize;
  readonly variant?: EffectButtonVariant;
}

/**
 * Renders a ShadCn-styled `@effect/ui-kit` `Button` with 44x44px touch target and native keyboard handling.
 */
export const renderEffectButton = <Msg>(
  h: H<Msg>,
  config: EffectButtonConfig<Msg>,
  ...children: readonly Content<Msg, never>[]
): Content<Msg, never> => {
  const button = Button(h, {
    onPress: config.onPress,
    ...(config.disabled === undefined
      ? {}
      : { props: { disabled: config.disabled } }),
  }).class(
    effectButtonClass({
      ...(config.className === undefined
        ? {}
        : { className: config.className }),
      ...(config.size === undefined ? {} : { size: config.size }),
      ...(config.variant === undefined ? {} : { variant: config.variant }),
    })
  );

  const withAttrs =
    config.dataAttributes === undefined
      ? button
      : button.attrs(config.dataAttributes);

  return withAttrs.children(...children);
};

export interface EffectSwitchConfig<Msg> {
  readonly ariaDescribedBy?: string;
  readonly ariaLabelledBy: string;
  readonly checked: boolean;
  readonly className?: string;
  readonly dataAttributes?: DataAttributes;
  readonly disabled?: boolean;
  readonly name: string;
  readonly onToggle: (nextChecked: boolean) => Msg;
}

/**
 * Renders a strictly controlled `@effect/ui-kit` `Switch` with native `<button disabled>`,
 * hidden form input, 44x44px touch target, and WCAG 1.4.11 >= 3:1 contrast across dark and light themes.
 */
export const renderEffectSwitch = <Msg>(
  h: H<Msg>,
  config: EffectSwitchConfig<Msg>
): Content<Msg, never> =>
  Switch(h, {
    onToggle: ({ checked }) => config.onToggle(checked),
    props: {
      checked: config.checked,
      name: config.name,
      ...(config.disabled === undefined ? {} : { disabled: config.disabled }),
    },
    view: (parts) => {
      const baseButton = h.button
        .class(effectSwitchRootClass(config.className))
        .attrs({
          "aria-labelledby": config.ariaLabelledBy,
          ...(config.ariaDescribedBy === undefined
            ? {}
            : { "aria-describedby": config.ariaDescribedBy }),
          ...config.dataAttributes,
        });

      return parts.root(baseButton).children(
        h.span
          .attr("aria-hidden", "true")
          .class(effectSwitchTrackClass())
          .children(parts.thumb(h.span.class(effectSwitchThumbClass())))
      );
    },
  });

export interface EffectTabItem<Value extends string> {
  readonly label: string;
  readonly value: Value;
}

export interface EffectTabsConfig<Value extends string, Msg> {
  readonly ariaLabel: string;
  readonly key: string;
  readonly listClassName?: string;
  readonly onSelect: (value: Value) => Msg;
  readonly panelClassName?: string;
  readonly renderPanel: (activeValue: Value) => Content<Msg, never>;
  readonly rootClassName?: string;
  readonly tabs: readonly EffectTabItem<Value>[];
  readonly value: Value;
}

/**
 * Renders an accessible `@effect/ui-kit` `Tabs` control (`tablist`, roving-focus `tab`, and single
 * active `tabpanel` so inactive panels never duplicate DOM IDs).
 */
export const renderEffectTabs = <Value extends string, Msg>(
  h: H<Msg>,
  config: EffectTabsConfig<Value, Msg>
): Content<Msg, never> =>
  Tabs(h, {
    key: config.key,
    onEmit: {
      Selected: ({ value }) => config.onSelect(value as Value),
    },
    props: {
      tabs: config.tabs.map((tab) => ({ value: tab.value })),
      value: config.value,
    },
    view: (tabs) =>
      tabs
        .root(
          h.div
            .class(config.rootClassName ?? "space-y-3")
            .attr("data-slot", "tabs")
        )
        .children(
          tabs
            .list(
              h.div.class(effectTabsListClass(config.listClassName)).attrs({
                "aria-label": config.ariaLabel,
                "data-slot": "tabs-list",
              })
            )
            .children(
              ...config.tabs.map((tab) =>
                tabs
                  .tab({
                    element: h.button.class(effectTabsTriggerClass()).attrs({
                      "data-slot": "tabs-trigger",
                      "data-tab-value": tab.value,
                    }),
                    value: tab.value,
                  })
                  .children(tab.label)
              )
            ),
          tabs
            .panel({
              element: h.div
                .class(effectTabsPanelClass(config.panelClassName))
                .attr("data-slot", "tabs-panel"),
              value: config.value,
            })
            ?.children(config.renderPanel(config.value))
        ),
  });

/** Renders a ShadCn-styled `@effect/ui-kit` horizontal `Separator`. */
export const renderEffectSeparator = <Msg>(
  h: H<Msg>,
  className?: string
): Content<Msg, never> =>
  Separator(h, { props: { orientation: "horizontal" } })
    .class(effectSeparatorClass(className))
    .attr("data-slot", "separator");

/** Renders a ShadCn-styled pill badge inside an Effect UI view. */
export const renderEffectBadge = <Msg>(
  h: H<Msg>,
  label: string,
  options: {
    readonly className?: string;
    readonly dataAttributes?: DataAttributes;
    readonly variant?: EffectBadgeVariant;
  } = {}
): Content<Msg, never> => {
  const variant = options.variant ?? "default";
  const badge = h.span
    .class(effectBadgeClass(variant, options.className))
    .attrs({
      "data-slot": "badge",
      "data-variant": variant,
      ...options.dataAttributes,
    });
  return badge.children(label);
};

/** Pure Effect UI SVG matching Lucide's 24x24 RotateCcw outline geometry (`stroke="currentColor"`). */
export const renderRotateCcwIcon = <Msg>(h: H<Msg>): Content<Msg, never> =>
  h.svg
    .class("size-3.5")
    .attrs({
      "aria-hidden": "true",
      fill: "none",
      height: "24",
      stroke: "currentColor",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": "2",
      viewBox: "0 0 24 24",
      width: "24",
    })
    .children(
      h.path.attr("d", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"),
      h.path.attr("d", "M3 3v5h5")
    );
