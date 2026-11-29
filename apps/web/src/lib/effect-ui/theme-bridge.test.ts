import { describe, expect, it } from "vitest";

import {
  effectBadgeClass,
  effectButtonClass,
  effectSeparatorClass,
  effectSwitchRootClass,
  effectSwitchThumbClass,
  effectSwitchTrackClass,
  effectTabsListClass,
  effectTabsPanelClass,
  effectTabsTriggerClass,
} from "./theme-bridge.ts";

describe("effect-ui ShadCn theme token bridge", () => {
  it("builds ShadCn button recipes with touch-target hit box and data-disabled styling", () => {
    const defaultBtn = effectButtonClass();
    expect(defaultBtn).toContain("touch-target");
    expect(defaultBtn).toContain("before:bg-primary");
    expect(defaultBtn).toContain("text-primary-foreground");
    expect(defaultBtn).toContain("data-[disabled]:opacity-50");
    expect(defaultBtn).toContain("[--chrome-h:2.25rem]");

    const outlineSm = effectButtonClass({
      className: "custom-btn",
      size: "sm",
      variant: "outline",
    });
    expect(outlineSm).toContain("before:border-border");
    expect(outlineSm).toContain("dark:before:bg-input/30");
    expect(outlineSm).toContain("[--chrome-h:2rem]");
    expect(outlineSm).toContain("custom-btn");
  });

  it("builds WCAG 1.4.11 switch recipes using presence-only data-checked/data-unchecked", () => {
    const root = effectSwitchRootClass("extra-root");
    expect(root).toContain("min-h-11");
    expect(root).toContain("min-w-11");
    expect(root).toContain("group/switch");
    expect(root).toContain("data-[disabled]:opacity-50");
    expect(root).toContain("extra-root");

    const track = effectSwitchTrackClass("extra-track");
    expect(track).toContain("group-data-[checked]/switch:bg-primary");
    expect(track).toContain("group-data-[unchecked]/switch:bg-muted");
    expect(track).toContain("extra-track");

    const thumb = effectSwitchThumbClass("extra-thumb");
    expect(thumb).toContain("data-[checked]:bg-primary-foreground");
    expect(thumb).toContain("data-[unchecked]:bg-foreground");
    expect(thumb).toContain("data-[checked]:translate-x-5");
    expect(thumb).toContain("data-[unchecked]:translate-x-0");
    expect(thumb).toContain("extra-thumb");
  });

  it("builds responsive tabs, separator, and badge recipes with semantic tokens", () => {
    const list = effectTabsListClass("mx-4");
    expect(list).toContain("max-w-full");
    expect(list).toContain("overflow-x-auto");
    expect(list).toContain("bg-muted");
    expect(list).toContain("mx-4");

    const trigger = effectTabsTriggerClass("tab-extra");
    expect(trigger).toContain("touch-target");
    expect(trigger).toContain("data-[active]:before:bg-background");
    expect(trigger).toContain("data-[active]:text-foreground");
    expect(trigger).toContain("tab-extra");

    const panel = effectTabsPanelClass("panel-extra");
    expect(panel).toContain("min-w-0");
    expect(panel).toContain("panel-extra");

    const separator = effectSeparatorClass("sep-extra");
    expect(separator).toContain("bg-border");
    expect(separator).toContain("sep-extra");

    expect(effectBadgeClass()).toContain("bg-primary");
    expect(effectBadgeClass("secondary", "sec")).toContain("bg-secondary");
    expect(effectBadgeClass("secondary", "sec")).toContain("sec");
    expect(effectBadgeClass("outline")).toContain("border-border");
  });
});
