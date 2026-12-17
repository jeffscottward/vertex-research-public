// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  SegmentedPills,
  TerminalSelect,
  TerminalToggleChip,
  tablistNextIndex,
} from "./terminal-controls.tsx";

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

const mount = async (node: React.ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(node));
  return container;
};

const keyDown = async (element: HTMLElement, key: string) => {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
  });
};

describe("TerminalSelect", () => {
  const options = [
    { label: "Alpha", value: "a" },
    { disabled: true, label: "Disabled", value: "d" },
    { label: "Beta", value: "b" },
    { label: "Gamma", value: "g" },
  ] as const;

  it("opens, selects via mouse, closes on outside pointerdown, and supports prefix/placeholder", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <TerminalSelect
        ariaLabel="Choose item"
        id="sel-1"
        onChange={onChange}
        options={options}
        placeholder="Pick one"
        prefix="Mode"
        size="compact"
        triggerDataAttrs={{ "data-test-sel": "yes" }}
        value=""
      />
    );
    const trigger = container.querySelector(
      '[role="combobox"]'
    ) as HTMLButtonElement;
    expect(trigger.id).toBe("sel-1");
    expect(trigger.getAttribute("data-test-sel")).toBe("yes");
    expect(trigger.textContent).toContain("Mode:");
    expect(trigger.textContent).toContain("Pick one");
    expect(container.querySelector("select")).toBeNull();

    // Open by click, toggle close by second click.
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(4);
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    // Open again, hover options (enabled + disabled), click disabled (no-op), click outside closes.
    await act(async () => trigger.click());
    const items = container.querySelectorAll<HTMLElement>('[role="option"]');
    await act(async () => {
      items[1]?.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      items[1]?.click();
    });
    expect(onChange).not.toHaveBeenCalled();
    // Pointerdown inside root keeps open; pointerdown on body closes.
    await act(async () => {
      trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    // Open, preventDefault on mousedown (keeps focus), and commit Beta by click.
    await act(async () => trigger.click());
    const beta = container.querySelector(
      '[data-option-value="b"]'
    ) as HTMLElement;
    await act(async () => {
      beta.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true })
      );
      beta.click();
    });
    expect(onChange).toHaveBeenCalledWith("b");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("supports full keyboard navigation (ArrowDown, ArrowUp, Home, End, Enter, Space, Escape, Tab)", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <TerminalSelect
        ariaLabel="Key test"
        onChange={onChange}
        options={options}
        value="a"
      />
    );
    const trigger = container.querySelector(
      '[role="combobox"]'
    ) as HTMLButtonElement;

    // Ignored key while closed.
    await keyDown(trigger, "x");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    // Open via ArrowDown, skip disabled item to Beta, then ArrowUp wraps to Alpha, End -> Gamma, Home -> Alpha, Enter commits.
    await keyDown(trigger, "ArrowDown");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await keyDown(trigger, "ArrowDown");
    expect(trigger.getAttribute("aria-activedescendant")).toContain("-opt-2");
    await keyDown(trigger, "ArrowUp");
    expect(trigger.getAttribute("aria-activedescendant")).toContain("-opt-0");
    await keyDown(trigger, "End");
    expect(trigger.getAttribute("aria-activedescendant")).toContain("-opt-3");
    await keyDown(trigger, "Home");
    expect(trigger.getAttribute("aria-activedescendant")).toContain("-opt-0");
    await keyDown(trigger, "Enter");
    expect(onChange).toHaveBeenCalledWith("a");

    // Open via Space, close via Escape, open via ArrowUp, close via Tab, ignore unknown key while open.
    await keyDown(trigger, " ");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await keyDown(trigger, "x");
    await keyDown(trigger, "Escape");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await keyDown(trigger, "ArrowUp");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await keyDown(trigger, "Tab");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await keyDown(trigger, "Enter");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await keyDown(trigger, " ");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("handles disabled state and empty/all-disabled option lists safely", async () => {
    const onChange = vi.fn();
    const disabledHost = await mount(
      <TerminalSelect
        ariaLabel="Disabled select"
        disabled
        onChange={onChange}
        options={options}
        value="a"
      />
    );
    const disabledTrigger = disabledHost.querySelector(
      '[role="combobox"]'
    ) as HTMLButtonElement;
    await act(async () => disabledTrigger.click());
    await keyDown(disabledTrigger, "ArrowDown");
    expect(disabledTrigger.getAttribute("aria-expanded")).toBe("false");

    const emptyHost = await mount(
      <TerminalSelect
        ariaLabel="Empty select"
        onChange={onChange}
        options={[{ disabled: true, label: "Only disabled", value: "d" }]}
        value="d"
      />
    );
    const emptyTrigger = emptyHost.querySelector(
      '[role="combobox"]'
    ) as HTMLButtonElement;
    await keyDown(emptyTrigger, "ArrowDown");
    await keyDown(emptyTrigger, "ArrowDown");
    await keyDown(emptyTrigger, "ArrowUp");
    await keyDown(emptyTrigger, "Home");
    await keyDown(emptyTrigger, "End");
    await keyDown(emptyTrigger, "Enter");
    expect(onChange).not.toHaveBeenCalled();

    // Non-matching value with activeIndex stepping from -1 via ArrowUp/ArrowDown when options exist.
    const unseededHost = await mount(
      <TerminalSelect
        ariaLabel="Unseeded"
        onChange={onChange}
        options={[]}
        value=""
      />
    );
    const unseededTrigger = unseededHost.querySelector(
      '[role="combobox"]'
    ) as HTMLButtonElement;
    await act(async () => unseededTrigger.click());
    await keyDown(unseededTrigger, "ArrowUp");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("TerminalToggleChip", () => {
  it("toggles checked state, forwards disabled/aria-describedby/data attributes, and renders default/compact sizes", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <div>
        <TerminalToggleChip
          checked={false}
          inputDataAttrs={{ "data-chip-a": "" }}
          label="Expected move"
          onChange={onChange}
        />
        <TerminalToggleChip checked label="Gamma levels" onChange={onChange} />
        <TerminalToggleChip
          ariaDescribedBy="hint-1"
          checked
          disabled
          label="Open interest"
          onChange={onChange}
          size="default"
        />
      </div>
    );
    const inputs = container.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]'
    );
    expect(inputs[0]?.hasAttribute("data-chip-a")).toBe(true);
    expect(inputs[0]?.checked).toBe(false);
    await act(async () => inputs[0]?.click());
    expect(onChange).toHaveBeenCalledWith(true);

    expect(inputs[1]?.checked).toBe(true);
    expect(inputs[1]?.disabled).toBe(false);
    expect(inputs[2]?.disabled).toBe(true);
    expect(inputs[2]?.getAttribute("aria-describedby")).toBe("hint-1");
    expect(inputs[2]?.checked).toBe(true);
  });
});

describe("SegmentedPills", () => {
  it("renders pills with optional counts and badges and calls onChange", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <div>
        <SegmentedPills
          ariaLabel="Status filter"
          groupDataAttrs={{ "data-pills": "status" }}
          onChange={onChange}
          options={[
            { count: 10, label: "All", value: "all" },
            { badge: "Err", label: "Failed", value: "failed" },
          ]}
          size="default"
          value="all"
        />
        <SegmentedPills
          ariaLabel="Compact filter"
          onChange={onChange}
          options={[{ label: "1D", value: "1D" }]}
          value="1D"
        />
      </div>
    );
    const buttons = container.querySelectorAll("button");
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0]?.textContent).toContain("(10)");
    expect(buttons[1]?.textContent).toContain("Err");
    await act(async () => buttons[1]?.click());
    expect(onChange).toHaveBeenCalledWith("failed");
  });
});

describe("tablistNextIndex", () => {
  it("computes next index for ArrowRight, ArrowLeft, Home, End, and ignores others/empty", () => {
    expect(tablistNextIndex(0, 0, "ArrowRight")).toBeNull();
    expect(tablistNextIndex(0, 4, "ArrowRight")).toBe(1);
    expect(tablistNextIndex(3, 4, "ArrowRight")).toBe(0);
    expect(tablistNextIndex(0, 4, "ArrowLeft")).toBe(3);
    expect(tablistNextIndex(2, 4, "Home")).toBe(0);
    expect(tablistNextIndex(1, 4, "End")).toBe(3);
    expect(tablistNextIndex(1, 4, "x")).toBeNull();
  });
});
