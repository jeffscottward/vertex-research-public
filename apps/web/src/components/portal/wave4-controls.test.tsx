// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DarkSelect,
  DarkSwitch,
  PaginationBar,
  SegmentedPills,
} from "./wave4-controls.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement | null = null;
let root: Root | null = null;

const render = (element: React.ReactNode): HTMLDivElement => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(element);
  });
  return host;
};

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  host = null;
  root = null;
});

describe("wave4-controls", () => {
  it("toggles DarkSwitch with accessible state, description, and blur callback", () => {
    const onCheckedChange = vi.fn();
    const onBlur = vi.fn();
    const container = render(
      <DarkSwitch
        checked={false}
        description="Account alerts and digests"
        id="email-alerts"
        label="Email notifications"
        name="emailNotifications"
        onBlur={onBlur}
        onCheckedChange={onCheckedChange}
      />
    );

    const toggle = container.querySelector<HTMLButtonElement>(
      'button[role="switch"]'
    );
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(toggle?.getAttribute("aria-describedby")).toBe(
      "email-alerts-description"
    );
    expect(container.querySelector("input[type='checkbox']")).toBeNull();

    act(() => {
      toggle?.click();
      toggle?.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });
    expect(onCheckedChange).toHaveBeenCalledWith(true);

    const checkedContainer = render(
      <DarkSwitch
        checked={true}
        id="email-alerts-2"
        label="Checked switch"
        onCheckedChange={onCheckedChange}
      />
    );
    const checkedToggle = checkedContainer.querySelector<HTMLButtonElement>(
      'button[role="switch"]'
    );
    expect(checkedToggle?.getAttribute("aria-checked")).toBe("true");
    expect(checkedToggle?.getAttribute("aria-describedby")).toBeNull();
  });

  it("renders SegmentedPills in both group and tablist modes with optional counts", () => {
    const onChange = vi.fn();
    const container = render(
      <SegmentedPills
        ariaLabel="Status filter"
        onChange={onChange}
        options={[
          { count: 10, label: "All", value: "all" },
          { count: 3, label: "Fresh", value: "fresh" },
          { label: "Other", value: "other" },
        ]}
        value="all"
      />
    );

    const buttons = container.querySelectorAll<HTMLButtonElement>("button");
    expect(buttons).toHaveLength(3);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(buttons[0]?.textContent).toContain("(10)");

    act(() => {
      buttons[1]?.click();
    });
    expect(onChange).toHaveBeenCalledWith("fresh");

    const tabContainer = render(
      <SegmentedPills
        ariaLabel="Timeframe"
        mode="tablist"
        onChange={onChange}
        options={[
          { label: "Daily", value: "daily" },
          { label: "Weekly", value: "weekly" },
        ]}
        value="weekly"
      />
    );
    const tabs =
      tabContainer.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("false");
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    act(() => {
      tabs[0]?.click();
    });
    expect(onChange).toHaveBeenCalledWith("daily");
  });

  it("opens, selects, navigates with keyboard, and closes DarkSelect on outside click", () => {
    const onChange = vi.fn();
    const container = render(
      <DarkSelect
        ariaLabel="Visibility"
        id="visibility"
        onChange={onChange}
        options={[
          { label: "Private", value: "private" },
          { label: "Members", value: "members" },
          { label: "Public", value: "public" },
        ]}
        value="private"
      />
    );

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[role="combobox"]'
    );
    expect(trigger?.textContent).toContain("Private");
    expect(container.querySelector("select")).toBeNull();

    // Open listbox and select an option.
    act(() => {
      trigger?.click();
    });
    const options = container.querySelectorAll<HTMLButtonElement>(
      'button[role="option"]'
    );
    expect(options).toHaveLength(3);

    act(() => {
      options[1]?.focus();
      options[1]?.click();
    });
    expect(onChange).toHaveBeenCalledWith("members");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Keyboard stepping (ArrowDown, ArrowUp, Escape from focused option) and outside focus/mousedown.
    act(() => {
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" })
      );
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Tab" })
      );
      trigger?.click();
    });
    expect(onChange).toHaveBeenCalledWith("members");
    expect(onChange).toHaveBeenCalledWith("public");
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();

    const firstOption = container.querySelector<HTMLButtonElement>(
      'button[role="option"]'
    );
    act(() => {
      firstOption?.focus();
      firstOption?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Tab" })
      );
      firstOption?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      );
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Re-open and close by clicking or focusing outside; inside click/focus keeps it open.
    act(() => {
      trigger?.click();
    });
    act(() => {
      trigger?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      trigger?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();

    const outsideButton = document.createElement("button");
    document.body.appendChild(outsideButton);
    act(() => {
      outsideButton.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();

    act(() => {
      trigger?.click();
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true })
      );
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();

    // Disabling an open DarkSelect hides its listbox immediately.
    act(() => {
      trigger?.click();
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    act(() => {
      root?.render(
        <DarkSelect
          ariaLabel="Visibility"
          disabled={true}
          id="visibility"
          onChange={onChange}
          options={[
            { label: "Private", value: "private" },
            { label: "Members", value: "members" },
            { label: "Public", value: "public" },
          ]}
          value="private"
        />
      );
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    outsideButton.remove();
  });

  it("handles DarkSelect placeholder and empty options edge cases", () => {
    const onChange = vi.fn();
    const emptyContainer = render(
      <DarkSelect
        ariaLabel="Empty"
        onChange={onChange}
        options={[]}
        placeholder="No choices"
        value="missing"
      />
    );
    const trigger = emptyContainer.querySelector<HTMLButtonElement>(
      'button[role="combobox"]'
    );
    expect(trigger?.textContent).toContain("No choices");
    act(() => {
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    expect(onChange).not.toHaveBeenCalled();

    const unmatchedContainer = render(
      <DarkSelect
        ariaLabel="Unmatched"
        onChange={onChange}
        options={[{ label: "Alpha", value: "alpha" }]}
        placeholder="Pick one"
        value="unknown"
      />
    );
    const unmatchedTrigger =
      unmatchedContainer.querySelector<HTMLButtonElement>(
        'button[role="combobox"]'
      );
    act(() => {
      unmatchedTrigger?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    expect(onChange).toHaveBeenCalledWith("alpha");
  });

  it("renders PaginationBar and handles empty, single-page, and multi-page navigation", () => {
    const onPageChange = vi.fn();
    const empty = render(
      <PaginationBar
        ariaLabel="Pages"
        onPageChange={onPageChange}
        page={0}
        pageSize={25}
        total={0}
      />
    );
    expect(empty.querySelector("nav")).toBeNull();

    const single = render(
      <PaginationBar
        ariaLabel="Pages"
        onPageChange={onPageChange}
        page={0}
        pageSize={25}
        total={12}
      />
    );
    expect(single.textContent).toContain("Showing 1 to 12 of 12 · Page 1 of 1");
    expect(single.querySelectorAll("button")).toHaveLength(0);

    const multi = render(
      <PaginationBar
        ariaLabel="Pages"
        onPageChange={onPageChange}
        page={1}
        pageSize={25}
        total={60}
      />
    );
    expect(multi.textContent).toContain("Showing 26 to 50 of 60 · Page 2 of 3");
    const buttons = multi.querySelectorAll<HTMLButtonElement>("button");
    act(() => {
      buttons[0]?.click();
      buttons[1]?.click();
    });
    expect(onPageChange).toHaveBeenNthCalledWith(1, 0);
    expect(onPageChange).toHaveBeenNthCalledWith(2, 2);
  });
});
