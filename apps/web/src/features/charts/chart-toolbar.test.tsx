// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ChartIndicatorKey } from "./chart-indicators.ts";
import {
  ChartToolbar,
  type ChartToolbarOpenInterest,
} from "./chart-toolbar.tsx";
import type {
  OrderflowProfilesSelection,
  StructureStudiesSelection,
} from "./types.ts";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

const mount = async (
  indicators: readonly ChartIndicatorKey[] = ["MA"],
  openInterest?: ChartToolbarOpenInterest,
  profiles?: OrderflowProfilesSelection,
  structureStudies?: StructureStudiesSelection
) => {
  const handlers = {
    onIndicators: vi.fn(),
    onInterval: vi.fn(),
    onProfiles: vi.fn(),
    onStructureStudies: vi.fn(),
    onVolume: vi.fn(),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      <ChartToolbar
        indicators={indicators}
        interval="1D"
        onIndicators={handlers.onIndicators}
        onInterval={handlers.onInterval}
        onVolume={handlers.onVolume}
        volume
        {...(openInterest === undefined ? {} : { openInterest })}
        {...(profiles === undefined
          ? {}
          : { onProfiles: handlers.onProfiles, profiles })}
        {...(structureStudies === undefined
          ? {}
          : {
              onStructureStudies: handlers.onStructureStudies,
              structureStudies,
            })}
      >
        <span data-extra="">extra</span>
      </ChartToolbar>
    )
  );
  return { container, handlers };
};

const menu = (container: HTMLElement, label: string) =>
  container.querySelector<HTMLButtonElement>(`[data-chart-menu="${label}"]`);

describe("ChartToolbar", () => {
  it("picks an interval and toggles volume", async () => {
    const { container, handlers } = await mount();
    const buttons = [...container.querySelectorAll("fieldset button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "1m",
      "5m",
      "15m",
      "30m",
      "1h",
      "1D",
      "1W",
      "1M",
    ]);
    expect(
      buttons
        .find((button) => button.textContent === "1D")
        ?.getAttribute("aria-pressed")
    ).toBe("true");
    await act(async () =>
      (
        buttons.find((button) => button.textContent === "5m") as HTMLElement
      ).click()
    );
    expect(handlers.onInterval).toHaveBeenCalledWith("5m");
    const volume = [...container.querySelectorAll("label")].find(
      (label) => label.textContent === "Volume"
    );
    await act(async () => volume?.querySelector("input")?.click());
    expect(handlers.onVolume).toHaveBeenCalledWith(false);
    expect(container.querySelector("[data-extra]")).not.toBeNull();
  });

  it("opens a menu, toggles an indicator and closes on Escape or outside click", async () => {
    const { container, handlers } = await mount();
    const overlay = menu(container, "Overlay");
    expect(overlay?.textContent).toContain("MA");
    expect(menu(container, "Study")?.textContent).toContain("None");
    await act(async () => overlay?.click());
    expect(overlay?.getAttribute("aria-expanded")).toBe("true");
    const ema = [...container.querySelectorAll("label")].find(
      (label) => label.textContent === "EMA 20"
    );
    await act(async () => ema?.querySelector("input")?.click());
    expect(handlers.onIndicators).toHaveBeenCalledWith(["MA", "EMA"]);
    // A click inside the menu keeps it open.
    await act(async () =>
      ema?.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    );
    expect(overlay?.getAttribute("aria-expanded")).toBe("true");
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
    );
    expect(overlay?.getAttribute("aria-expanded")).toBe("true");
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    );
    expect(overlay?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => overlay?.click());
    await act(async () =>
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    );
    expect(overlay?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => overlay?.click());
    await act(async () => overlay?.click());
    expect(overlay?.getAttribute("aria-expanded")).toBe("false");
  });

  const openInterestInput = (container: HTMLElement) =>
    [...container.querySelectorAll("label")]
      .find((label) => label.textContent === "Open interest")
      ?.querySelector("input") ?? null;

  // The hint id is generated: the checkbox names its hint with aria-describedby.
  const openInterestHint = (container: HTMLElement) => {
    const id = openInterestInput(container)?.getAttribute("aria-describedby");
    return typeof id === "string" ? document.getElementById(id) : null;
  };

  it("has no open-interest control without the prop", async () => {
    const { container } = await mount();
    expect(openInterestInput(container)).toBeNull();
    expect(container.textContent).not.toContain("Open interest");
  });

  it("shows a checked open-interest control after Volume and reports a change", async () => {
    const onChange = vi.fn();
    const { container } = await mount(["MA"], {
      checked: true,
      disabled: false,
      hint: null,
      onChange,
    });
    const input = openInterestInput(container);
    expect(input?.checked).toBe(true);
    expect(input?.disabled).toBe(false);
    expect(input?.hasAttribute("aria-describedby")).toBe(false);
    expect(openInterestHint(container)).toBeNull();
    // No hint element sits between the control and the extra controls.
    expect(input?.parentElement?.nextElementSibling).toBe(
      container.querySelector("[data-extra]")
    );
    const labels = [...container.querySelectorAll("label")].map(
      (label) => label.textContent
    );
    expect(labels.indexOf("Open interest")).toBe(labels.indexOf("Volume") + 1);
    await act(async () => input?.click());
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("disables the open-interest control and links its hint", async () => {
    const hint =
      "Open interest is a daily figure. Choose the 1D interval to see it.";
    const { container } = await mount(["MA"], {
      checked: true,
      disabled: true,
      hint,
      onChange: vi.fn(),
    });
    const input = openInterestInput(container);
    expect(input?.disabled).toBe(true);
    const described = openInterestHint(container);
    expect(described?.tagName).toBe("SPAN");
    expect(described?.textContent).toBe(hint);
    expect(input?.parentElement?.nextElementSibling).toBe(described);
  });

  it("renders compact orderflow profile toggles (VP, Delta, TPO) and reports toggles", async () => {
    const { container: without } = await mount();
    expect(without.querySelector("[data-orderflow-profiles]")).toBeNull();

    const { container, handlers } = await mount(["MA"], undefined, {
      deltaProfile: false,
      tpoProfile: true,
      volumeProfile: true,
    });
    const group = container.querySelector("[data-orderflow-profiles]");
    expect(group).not.toBeNull();
    const vp = group?.querySelector<HTMLLabelElement>(
      '[data-profile-toggle="volumeProfile"]'
    );
    const delta = group?.querySelector<HTMLLabelElement>(
      '[data-profile-toggle="deltaProfile"]'
    );
    const tpo = group?.querySelector<HTMLLabelElement>(
      '[data-profile-toggle="tpoProfile"]'
    );
    expect(vp?.dataset["profileActive"]).toBe("true");
    expect(vp?.className).toContain("relative");
    expect(vp?.querySelector("input")?.getAttribute("aria-label")).toBe(
      "VP — Volume Profile (WHERE)"
    );
    expect(delta?.dataset["profileActive"]).toBe("false");
    expect(delta?.querySelector("input")?.getAttribute("aria-label")).toBe(
      "Delta — Delta Profile (WHO)"
    );
    expect(tpo?.dataset["profileActive"]).toBe("true");
    expect(tpo?.querySelector("input")?.getAttribute("aria-label")).toBe(
      "TPO — TPO Profile (HOW LONG)"
    );

    await act(async () => delta?.querySelector("input")?.click());
    expect(handlers.onProfiles).toHaveBeenCalledWith({
      deltaProfile: true,
      tpoProfile: true,
      volumeProfile: true,
    });
  });

  it("renders Structure disclosure menu and reports toggles for the 6 structure studies", async () => {
    const { container: without } = await mount();
    expect(menu(without, "Structure")).toBeNull();

    const { container, handlers } = await mount(["MA"], undefined, undefined, {
      harmonicFib: false,
      liquiditySweep: false,
      mtfStructure: true,
      multiOscDiv: false,
      smcObFvg: false,
      wyckoff: false,
    });
    const trigger = menu(container, "Structure");
    expect(trigger?.textContent).toContain("MTF");
    await act(async () => trigger?.click());
    const checkboxes = [
      ...container.querySelectorAll<HTMLInputElement>("input[type='checkbox']"),
    ];
    const smcInput = checkboxes.find((input) =>
      input.parentElement?.textContent?.includes("SMC Order Blocks & FVG")
    );
    expect(smcInput).toBeDefined();
    await act(async () => smcInput?.click());
    expect(handlers.onStructureStudies).toHaveBeenCalledWith({
      harmonicFib: false,
      liquiditySweep: false,
      mtfStructure: true,
      multiOscDiv: false,
      smcObFvg: true,
      wyckoff: false,
    });
    // Pressing Escape closes the menu and restores focus to the trigger button
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("describes each structure study and opens towards the free side", async () => {
    const { container } = await mount(["MA"], undefined, undefined, {
      harmonicFib: false,
      liquiditySweep: false,
      mtfStructure: false,
      multiOscDiv: false,
      smcObFvg: false,
      wyckoff: false,
    });
    const trigger = menu(container, "Structure");
    const openAt = async (left: number) => {
      if (trigger === null) throw new Error("Expected the Structure menu");
      trigger.getBoundingClientRect = () => new DOMRect(left, 0, 90, 44);
      await act(async () => trigger.click());
      const list = container.querySelector("fieldset.absolute");
      const { className } = list ?? { className: "" };
      const input = list?.querySelector("input");
      const text = (attribute: string) =>
        document.getElementById(input?.getAttribute(attribute) ?? "")
          ?.textContent;
      const described = [text("aria-labelledby"), text("aria-describedby")];
      await act(async () => trigger.click());
      return { className, described };
    };
    const near = await openAt(20);
    expect(near.className).toContain("sm:right-auto");
    expect(near.described[0]).toBe("MTF Market Structure");
    expect(near.described[1]).toContain("trend on three timeframes");
    const far = await openAt(window.innerWidth - 100);
    expect(far.className).toContain("sm:left-auto");
  });
});
