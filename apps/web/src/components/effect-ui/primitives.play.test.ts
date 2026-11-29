import { component } from "@effect/ui/html/Html";
import { role } from "@effect/ui/html/testing/HtmlLocator";
import { make as makePlay } from "@effect/ui/html/testing/HtmlPlay";
import { layer as testHostLayer } from "@effect/ui/testing/TestHost";
import { TaggedEnum } from "@effect/ui/UiSchema";
import { gen, provide, runPromise, scoped } from "effect/Effect";
import {
  Literals,
  Boolean as SchemaBoolean,
  Number as SchemaNumber,
  Struct,
} from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  FeatureFlagsIsland,
  type FeatureFlagsIslandProps,
} from "./feature-flags-island.ts";
import {
  renderEffectBadge,
  renderEffectButton,
  renderEffectSeparator,
  renderEffectSwitch,
  renderEffectTabs,
  renderRotateCcwIcon,
} from "./primitives.ts";

const HarnessMessage = TaggedEnum({
  PressedDisabled: {},
  PressedPrimary: {},
  SelectedTab: { tab: Literals(["one", "two"]) },
  ToggledSwitch: { checked: SchemaBoolean },
});

const PrimitivesHarness = component({
  message: HarnessMessage,
  model: Struct({
    checked: SchemaBoolean,
    clicks: SchemaNumber,
    tab: Literals(["one", "two"]),
  }),
  name: "PrimitivesHarness",
}).make({
  init: () => ({ checked: false, clicks: 0, tab: "one" as const }),
  update: {
    PressedDisabled: ($) => $.evolve({ clicks: (count) => count + 10 }),
    PressedPrimary: ($) => $.evolve({ clicks: (count) => count + 1 }),
    SelectedTab: ($, { tab }) => $.evolve({ tab }),
    ToggledSwitch: ($, { checked }) => $.evolve({ checked }),
  },
  view: (h, model) =>
    h.div.children(
      h.span.id("switch-label").children("Enable telemetry"),
      h.span.id("switch-help").children("Controlled via harness"),
      renderEffectButton(
        h,
        {
          className: "primary-btn",
          onPress: HarnessMessage.PressedPrimary(),
        },
        renderRotateCcwIcon(h),
        h.span(`Clicks: ${model.clicks}`)
      ),
      renderEffectButton(
        h,
        {
          dataAttributes: { "data-disabled-probe": "yes" },
          disabled: true,
          onPress: HarnessMessage.PressedDisabled(),
          size: "sm",
          variant: "outline",
        },
        h.span("Disabled action")
      ),
      renderEffectSwitch(h, {
        ariaDescribedBy: "switch-help",
        ariaLabelledBy: "switch-label",
        checked: model.checked,
        className: "custom-switch",
        dataAttributes: { "data-switch-probe": "telemetry" },
        name: "telemetry",
        onToggle: (checked) => HarnessMessage.ToggledSwitch({ checked }),
      }),
      renderEffectSeparator(h, "my-2"),
      renderEffectBadge(h, "DefaultBadge"),
      renderEffectBadge(h, "OutlineBadge", {
        className: "custom-badge",
        dataAttributes: { "data-badge-probe": "outline" },
        variant: "outline",
      }),
      renderEffectTabs(h, {
        ariaLabel: "Harness tabs",
        key: "harness-tabs",
        onSelect: (tab) => HarnessMessage.SelectedTab({ tab }),
        panelClassName: "p-2",
        renderPanel: (active) =>
          h.p.attr("data-active-panel", active).children(`Panel ${active}`),
        tabs: [
          { label: "One", value: "one" },
          { label: "Two", value: "two" },
        ],
        value: model.tab,
      })
    ),
});

const SAMPLE_PROPS: FeatureFlagsIslandProps = {
  entries: [
    {
      area: "ui",
      description: "UI smoke flag",
      enabled: false,
      label: "UI Experiments Panel",
      name: "ui-experiments-panel",
      source: "default",
    },
    {
      area: "research",
      description: "Research staging slot",
      enabled: true,
      label: "Research Prototype Slot",
      name: "research-prototype-slot",
      source: "query",
    },
  ],
  localOverrideCount: 1,
  queryParam: "ff",
};

describe("@effect/ui-kit core primitives (HtmlPlay)", () => {
  it("exercises Button, Switch, Tabs, Separator, Badge, and SVG icon end to end without a browser", async () => {
    await runPromise(
      scoped(
        gen(function* () {
          const play = yield* makePlay(PrimitivesHarness, {});

          const primaryBtn = role("button", { name: "Clicks: 0" });
          yield* play.click(primaryBtn);
          yield* play.expect(role("button", { name: "Clicks: 1" })).toExist();

          const disabledBtn = role("button", {
            name: "Disabled action",
          });
          yield* play.expect(disabledBtn).toHaveAttribute("disabled");
          yield* play.expect(disabledBtn).toHaveAttribute("data-disabled");

          const toggle = role("switch", {
            name: "Enable telemetry",
          });
          yield* play.expect(toggle).toHaveAttribute("aria-checked", "false");
          yield* play.expect(toggle).toHaveAttribute("data-unchecked");
          yield* play
            .expect(toggle)
            .toHaveAttribute("aria-describedby", "switch-help");

          yield* play.click(toggle);
          yield* play.expect(toggle).toHaveAttribute("aria-checked", "true");
          yield* play.expect(toggle).toHaveAttribute("data-checked");

          const separator = role("separator");
          yield* play
            .expect(separator)
            .toHaveAttribute("aria-orientation", "horizontal");

          const tablist = role("tablist", { name: "Harness tabs" });
          yield* play.expect(tablist).toExist();

          const tabOne = role("tab", { name: "One" });
          const tabTwo = role("tab", { name: "Two" });
          yield* play.expect(tabOne).toHaveAttribute("aria-selected", "true");
          yield* play.expect(tabOne).toHaveAttribute("data-active");
          yield* play.expect(role("tabpanel")).toHaveText("Panel one");

          yield* play.click(tabTwo);
          yield* play.expect(tabTwo).toHaveAttribute("aria-selected", "true");
          yield* play.expect(tabTwo).toHaveAttribute("data-active");
          yield* play.expect(role("tabpanel")).toHaveText("Panel two");
        }).pipe(provide(testHostLayer()))
      )
    );
  });

  it("exercises FeatureFlagsIsland area tabs, controlled switches, query lock, and emitted events", async () => {
    await runPromise(
      scoped(
        gen(function* () {
          const play = yield* makePlay(FeatureFlagsIsland, SAMPLE_PROPS);

          const uiSwitch = role("switch", {
            name: "UI Experiments Panel",
          });
          const researchSwitch = role("switch", {
            name: "Research Prototype Slot",
          });

          yield* play.expect(uiSwitch).toHaveAttribute("aria-checked", "false");
          yield* play.expect(uiSwitch).toHaveAttribute("data-unchecked");
          yield* play
            .expect(researchSwitch)
            .toHaveAttribute("aria-checked", "true");
          yield* play.expect(researchSwitch).toHaveAttribute("data-checked");
          yield* play.expect(researchSwitch).toHaveAttribute("disabled");
          yield* play
            .expect(researchSwitch)
            .toHaveAttribute(
              "aria-describedby",
              "feature-flag-note-research-prototype-slot"
            );

          yield* play.click(uiSwitch);
          const resetBtn = role("button", {
            name: "Reset overrides",
          });
          yield* play.click(resetBtn);

          expect(play.root.emitted).toEqual([
            {
              _tag: "RequestedToggle",
              enabled: true,
              name: "ui-experiments-panel",
            },
            { _tag: "RequestedReset" },
          ]);

          yield* play.click(role("tab", { name: "UI" }));
          yield* play.expect(uiSwitch).toExist();
          yield* play.expect(researchSwitch).toBeAbsent();

          yield* play.click(role("tab", { name: "Research" }));
          yield* play.expect(researchSwitch).toExist();
          yield* play.expect(uiSwitch).toBeAbsent();

          play.root.setProps({
            ...SAMPLE_PROPS,
            localOverrideCount: 0,
          });
          yield* play.expect(resetBtn).toBeAbsent();
        }).pipe(provide(testHostLayer()))
      )
    );
  });
});
