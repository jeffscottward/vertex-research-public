// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  RiskCapBar,
  SegmentedPills,
  TerminalDrawer,
  TerminalPagination,
  TerminalSplitPane,
  TerminalSwitch,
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

const mount = async (node: React.ReactNode) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return { host, root };
};

describe("terminal-controls", () => {
  it("renders SegmentedPills with counts and invokes onChange", async () => {
    const onChange = vi.fn();
    const { host } = await mount(
      <SegmentedPills
        ariaLabel="Filter stage"
        onChange={onChange}
        options={[
          { count: 20, label: "All", value: "all" },
          { label: "Active", value: "active" },
        ]}
        value="all"
      />
    );
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0]?.textContent).toContain("(20)");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      buttons[1]?.click();
    });
    expect(onChange).toHaveBeenCalledWith("active");
  });

  it("toggles TerminalSwitch and respects checked/disabled states", async () => {
    const onCheckedChange = vi.fn();
    const { host, root } = await mount(
      <TerminalSwitch
        checked={false}
        id="hide-illiquid"
        label="Hide penny"
        onCheckedChange={onCheckedChange}
      />
    );
    const sw = host.querySelector("button[role='switch']") as HTMLButtonElement;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      sw.click();
    });
    expect(onCheckedChange).toHaveBeenCalledWith(true);

    await act(async () =>
      root.render(
        <TerminalSwitch
          checked={true}
          disabled
          label="Hide penny"
          onCheckedChange={onCheckedChange}
        />
      )
    );
    expect(
      host.querySelector("button[role='switch']")?.getAttribute("aria-checked")
    ).toBe("true");
  });

  it("opens and closes TerminalDrawer on Escape, backdrop click, and close button", async () => {
    const onClose = vi.fn();
    const { host, root } = await mount(
      <TerminalDrawer onClose={onClose} open={false} title="Add Symbol">
        <p>Body</p>
      </TerminalDrawer>
    );
    expect(host.querySelector("[role='dialog']")).toBeNull();

    await act(async () =>
      root.render(
        <TerminalDrawer
          description="Enter symbols"
          onClose={onClose}
          open={true}
          title="Add Symbol"
        >
          <p>Body</p>
        </TerminalDrawer>
      )
    );
    expect(host.querySelector("[role='dialog']")).toBeTruthy();
    expect(host.textContent).toContain("Enter symbols");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      (host.querySelector("p") as HTMLElement).click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      (
        host.querySelector(
          "[data-slot='terminal-drawer-backdrop']"
        ) as HTMLElement
      ).click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    await act(async () => {
      (
        host.querySelector(
          "button[aria-label='Close Add Symbol']"
        ) as HTMLButtonElement
      ).click();
    });
    expect(onClose).toHaveBeenCalledTimes(3);

    await act(async () =>
      root.render(
        <TerminalDrawer onClose={onClose} open={true} title="No Desc">
          <button type="button">Action</button>
        </TerminalDrawer>
      )
    );
    expect(host.textContent).toContain("Action");
    const dialog = host.querySelector("[role='dialog']") as HTMLDivElement;
    const closeBtn = host.querySelector(
      "button[aria-label='Close No Desc']"
    ) as HTMLButtonElement;
    const actionBtn = host.querySelectorAll("button")[2] as HTMLButtonElement;

    // Non-Tab key inside dialog is ignored by the Tab trap.
    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
      );
    });
    // Tab when focus is not on first/last does not wrap.
    dialog.focus();
    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Tab" })
      );
    });
    // Tab on last focusable wraps to first.
    actionBtn.focus();
    await act(async () => {
      actionBtn.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Tab" })
      );
    });
    expect(document.activeElement).toBe(closeBtn);
    // Shift+Tab on first focusable wraps to last.
    await act(async () => {
      closeBtn.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "Tab",
          shiftKey: true,
        })
      );
    });
    expect(document.activeElement).toBe(actionBtn);
    // Shift+Tab while dialog container itself holds focus wraps to last.
    dialog.focus();
    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "Tab",
          shiftKey: true,
        })
      );
    });
    expect(document.activeElement).toBe(actionBtn);

    // Re-rendering with a new inline onClose callback preserves focus inside inputs.
    await act(async () =>
      root.render(
        <TerminalDrawer onClose={() => onClose()} open={true} title="Typing">
          <input aria-label="Ticker" value="A" onChange={() => undefined} />
        </TerminalDrawer>
      )
    );
    const input = host.querySelector("input") as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);
    await act(async () =>
      root.render(
        <TerminalDrawer onClose={() => onClose()} open={true} title="Typing">
          <input aria-label="Ticker" value="AA" onChange={() => undefined} />
        </TerminalDrawer>
      )
    );
    expect(document.activeElement).toBe(input);

    // Focus restores to the trigger button when closing.
    const trigger = document.createElement("button");
    document.body.append(trigger);
    await act(async () =>
      root.render(
        <TerminalDrawer onClose={onClose} open={false} title="Restore">
          <p>Closed</p>
        </TerminalDrawer>
      )
    );
    trigger.focus();
    await act(async () =>
      root.render(
        <TerminalDrawer onClose={onClose} open={true} title="Restore">
          <p>Open</p>
        </TerminalDrawer>
      )
    );
    expect(document.activeElement).toBe(host.querySelector("[role='dialog']"));
    await act(async () =>
      root.render(
        <TerminalDrawer onClose={onClose} open={false} title="Restore">
          <p>Closed</p>
        </TerminalDrawer>
      )
    );
    expect(document.activeElement).toBe(trigger);

    // Non-HTMLElement activeElement (e.g. SVG) does not fail on close.
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("tabindex", "0");
    document.body.append(svg);
    svg.focus();
    await act(async () =>
      root.render(
        <TerminalDrawer onClose={onClose} open={true} title="SvgRestore">
          <p>Open</p>
        </TerminalDrawer>
      )
    );
    await act(async () =>
      root.render(
        <TerminalDrawer onClose={onClose} open={false} title="SvgRestore">
          <p>Closed</p>
        </TerminalDrawer>
      )
    );
  });

  it("renders TerminalPagination for zero and multi-page datasets", async () => {
    const onPageChange = vi.fn();
    const { host, root } = await mount(
      <TerminalPagination
        onPageChange={onPageChange}
        page={1}
        pageSize={25}
        totalItems={0}
      />
    );
    expect(host.textContent).toContain("0 rows");

    await act(async () =>
      root.render(
        <TerminalPagination
          onPageChange={onPageChange}
          page={2}
          pageSize={25}
          totalItems={60}
        />
      )
    );
    expect(host.textContent).toContain("Showing 26–50 of 60 · Page 2 of 3");
    const buttons = host.querySelectorAll("button");
    await act(async () => {
      buttons[0]?.click();
      buttons[1]?.click();
    });
    expect(onPageChange).toHaveBeenCalledWith(1);
    expect(onPageChange).toHaveBeenCalledWith(3);
  });

  it("renders RiskCapBar across tones and thresholds", async () => {
    const { host } = await mount(
      <div>
        <RiskCapBar currentPct={0.5} label="Low" limitPct={2} />
        <RiskCapBar currentPct={1.5} label="Mid" limitPct={2} />
        <RiskCapBar currentPct={1.95} label="High" limitPct={2} />
        <RiskCapBar currentPct={1} label="Gold" limitPct={4} tone="gold" />
        <RiskCapBar currentPct={1} label="Info" limitPct={0} tone="info" />
      </div>
    );
    expect(host.querySelectorAll("[role='progressbar']")).toHaveLength(5);
  });

  it("renders TerminalSplitPane main and detail regions", async () => {
    const { host } = await mount(
      <TerminalSplitPane detail={<p>Detail pane</p>} main={<p>Main pane</p>} />
    );
    expect(host.textContent).toContain("Main pane");
    expect(host.textContent).toContain("Detail pane");
  });
});
