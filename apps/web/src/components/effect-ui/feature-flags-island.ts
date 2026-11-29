// What: Effect UI pilot island for FeatureFlagsPanel using @effect/ui-kit Button, Switch, Tabs, and Separator.
// Used by: apps/web/src/components/feature-flags-panel.tsx.
// See: apps/web/src/components/effect-ui/primitives.ts, docs/vertex-rebuild/effect-ui-migration.md.
import { component, type H } from "@effect/ui/html/Html";
import { TaggedEnum } from "@effect/ui/UiSchema";
import {
  Literals,
  Array as SchemaArray,
  Boolean as SchemaBoolean,
  Number as SchemaNumber,
  String as SchemaString,
  Struct,
} from "effect/Schema";

import { createBrowserIslandMounter } from "../../lib/effect-ui/browser-mounter.ts";
import {
  renderEffectBadge,
  renderEffectButton,
  renderEffectSeparator,
  renderEffectSwitch,
  renderEffectTabs,
  renderRotateCcwIcon,
} from "./primitives.ts";

const FeatureFlagAreaFilter = Literals(["all", "ui", "research"]);
type FeatureFlagAreaFilter = typeof FeatureFlagAreaFilter.Type;

const FeatureFlagAreaSchema = Literals(["research", "ui"]);
const FeatureFlagSourceSchema = Literals([
  "default",
  "env",
  "localStorage",
  "query",
]);

const FeatureFlagIslandEntrySchema = Struct({
  area: FeatureFlagAreaSchema,
  description: SchemaString,
  enabled: SchemaBoolean,
  label: SchemaString,
  name: SchemaString,
  source: FeatureFlagSourceSchema,
});
type FeatureFlagIslandEntry = typeof FeatureFlagIslandEntrySchema.Type;

const FeatureFlagsIslandPropsSchema = Struct({
  entries: SchemaArray(FeatureFlagIslandEntrySchema),
  localOverrideCount: SchemaNumber,
  queryParam: SchemaString,
});
export type FeatureFlagsIslandProps = typeof FeatureFlagsIslandPropsSchema.Type;

const FeatureFlagsIslandModel = Struct({
  activeArea: FeatureFlagAreaFilter,
});

const FeatureFlagsIslandMessage = TaggedEnum({
  PressedReset: {},
  SelectedArea: { area: FeatureFlagAreaFilter },
  ToggledFlag: { checked: SchemaBoolean, name: SchemaString },
});

const FeatureFlagsIslandEvents = TaggedEnum({
  RequestedReset: {},
  RequestedToggle: { enabled: SchemaBoolean, name: SchemaString },
});
export type FeatureFlagsIslandEvent = typeof FeatureFlagsIslandEvents.Type;

const AREA_LABELS: Readonly<Record<FeatureFlagIslandEntry["area"], string>> =
  Object.freeze({
    research: "Research",
    ui: "UI",
  });

const SOURCE_LABELS: Readonly<
  Record<FeatureFlagIslandEntry["source"], string>
> = Object.freeze({
  default: "Default",
  env: "Environment",
  localStorage: "Browser override",
  query: "Query param",
});

const AREA_TABS: readonly {
  readonly label: string;
  readonly value: FeatureFlagAreaFilter;
}[] = Object.freeze([
  { label: "All", value: "all" },
  { label: "UI", value: "ui" },
  { label: "Research", value: "research" },
]);

const renderFlagRow = (
  h: H<typeof FeatureFlagsIslandMessage.Type>,
  entry: FeatureFlagIslandEntry,
  queryParam: string
) => {
  const lockedByQuery = entry.source === "query";
  const labelId = `feature-flag-label-${entry.name}`;
  const noteId = `feature-flag-note-${entry.name}`;

  return h.li
    .key(entry.name)
    .class(
      "flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
    )
    .attr("data-feature-flag-row", entry.name)
    .children(
      h.div.class("min-w-0 space-y-1").children(
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.span
            .class("font-medium text-foreground text-sm")
            .id(labelId)
            .children(entry.label),
          renderEffectBadge(h, AREA_LABELS[entry.area], {
            variant: "secondary",
          }),
          renderEffectBadge(h, SOURCE_LABELS[entry.source], {
            dataAttributes: { "data-feature-flag-source": entry.source },
            variant: entry.enabled ? "default" : "outline",
          })
        ),
        h.p.class("text-muted-foreground text-xs").children(entry.description),
        h.p
          .class("font-mono text-muted-foreground text-xs")
          .id(noteId)
          .children(
            lockedByQuery
              ? `${entry.name} · controlled by ?${queryParam}= query param`
              : entry.name
          )
      ),
      h.div
        .class(
          "flex shrink-0 items-center justify-between gap-3 sm:justify-end"
        )
        .children(
          h.span
            .class(
              entry.enabled
                ? "font-medium text-foreground text-xs"
                : "font-medium text-muted-foreground text-xs"
            )
            .attr("data-feature-flag-state", entry.enabled ? "on" : "off")
            .children(entry.enabled ? "On" : "Off"),
          renderEffectSwitch(h, {
            ...(lockedByQuery ? { ariaDescribedBy: noteId } : {}),
            ariaLabelledBy: labelId,
            checked: entry.enabled,
            dataAttributes: { "data-feature-flag-toggle": entry.name },
            disabled: lockedByQuery,
            name: `feature-flag-${entry.name}`,
            onToggle: (checked) =>
              FeatureFlagsIslandMessage.ToggledFlag({
                checked,
                name: entry.name,
              }),
          })
        )
    );
};

export const FeatureFlagsIsland = component({
  events: FeatureFlagsIslandEvents,
  message: FeatureFlagsIslandMessage,
  model: FeatureFlagsIslandModel,
  name: "FeatureFlagsIsland",
  props: FeatureFlagsIslandPropsSchema,
}).make({
  init: () => ({ activeArea: "all" as const }),
  update: {
    PressedReset: ($) => $.emit(FeatureFlagsIslandEvents.RequestedReset()),
    SelectedArea: ($, { area }) => $.evolve({ activeArea: area }),
    ToggledFlag: ($, { checked, name }) =>
      $.emit(
        FeatureFlagsIslandEvents.RequestedToggle({ enabled: checked, name })
      ),
  },
  view: (h, model) => {
    const { entries, localOverrideCount, queryParam } = h.props;
    return h.section
      .class(
        "min-w-0 overflow-clip rounded-xl border bg-card text-card-foreground shadow-xs"
      )
      .attrs({
        "aria-labelledby": "experimental-ui-flags-heading",
        "data-feature-flags-panel": "",
        "data-slot": "panel",
      })
      .children(
        h.header
          .class(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-3"
          )
          .attr("data-slot", "panel-header")
          .children(
            h.div
              .class("min-w-0 space-y-0.5")
              .children(
                h.h2
                  .class("font-semibold text-base leading-snug")
                  .id("experimental-ui-flags-heading")
                  .children("Experimental UI flags"),
                h.p
                  .class("text-muted-foreground text-sm")
                  .children(
                    `UI and research views only. Flags default off and never gate execution, live orders, arming, or risk settings. Override in this browser or via ?${queryParam}=<flag>.`
                  )
              ),
            localOverrideCount > 0
              ? h.div
                  .class("flex min-w-0 max-w-full flex-wrap items-center gap-2")
                  .attr("data-slot", "panel-actions")
                  .children(
                    renderEffectButton(
                      h,
                      {
                        dataAttributes: { "data-feature-flags-reset": "" },
                        onPress: FeatureFlagsIslandMessage.PressedReset(),
                        size: "sm",
                        variant: "outline",
                      },
                      renderRotateCcwIcon(h),
                      h.span("Reset overrides")
                    )
                  )
              : undefined
          ),
        h.div.attr("data-slot", "panel-content").children(
          renderEffectTabs(h, {
            ariaLabel: "Filter feature flags by area",
            key: "feature-flags-area-tabs",
            listClassName: "mx-4 mt-3",
            onSelect: (area) =>
              FeatureFlagsIslandMessage.SelectedArea({ area }),
            renderPanel: (activeArea) => {
              const visible =
                activeArea === "all"
                  ? entries
                  : entries.filter((entry) => entry.area === activeArea);
              return h.div.children(
                renderEffectSeparator(h),
                h.ul
                  .class("divide-y divide-border")
                  .children(
                    ...visible.map((entry) =>
                      renderFlagRow(h, entry, queryParam)
                    )
                  )
              );
            },
            rootClassName: "space-y-3",
            tabs: AREA_TABS,
            value: model.activeArea,
          })
        )
      );
  },
});

export const mountFeatureFlagsIsland =
  createBrowserIslandMounter(FeatureFlagsIsland);
