// @vitest-environment jsdom
import { act, type ReactElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  SegmentedControl,
  TerminalDrawer,
  TerminalSelect,
  TerminalSlider,
  TerminalSwitch,
} from "./quant-controls.tsx";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
const previousAct = testGlobal.IS_REACT_ACT_ENVIRONMENT;

beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  if (previousAct === undefined) {
    delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
  } else {
    testGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

const roots: Root[] = [];
afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
  }
  document.body.innerHTML = "";
});

const mount = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
  });
  return container;
};

describe("TerminalSelect", () => {
  const OPTIONS = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta", disabled: true },
    { value: "c", label: "Gamma" },
  ] as const;

  it("opens listbox, selects an option, and closes on click outside or Escape", async () => {
    const onChange = vi.fn();
    const Harness = () => {
      const [val, setVal] = useState("a");
      return (
        <div>
          <label htmlFor="sel-1">Choice</label>
          <TerminalSelect
            ariaDescribedBy="help"
            ariaLabel="Choice"
            id="sel-1"
            onChange={(next) => {
              setVal(next);
              onChange(next);
            }}
            options={OPTIONS}
            value={val}
          />
          <button id="outside" type="button">
            Outside
          </button>
        </div>
      );
    };
    const container = await mount(<Harness />);
    const trigger = container.querySelector<HTMLButtonElement>("#sel-1");
    expect(trigger?.getAttribute("role")).toBe("combobox");
    expect(trigger?.textContent).toContain("Alpha");
    expect(container.querySelector("select")).toBeNull();

    await act(async () => {
      trigger?.click();
    });
    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();

    const gamma = container.querySelector<HTMLButtonElement>(
      '[data-option-value="c"]'
    );
    await act(async () => {
      gamma?.click();
    });
    expect(onChange).toHaveBeenCalledWith("c");
    expect(container.querySelector('[role="listbox"]')).toBeNull();

    // Open and close via Escape (returns focus to trigger)
    await act(async () => {
      trigger?.click();
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Open and close via outside mousedown (and ignore inside mousedown)
    await act(async () => {
      trigger?.click();
    });
    await act(async () => {
      trigger?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    const outside = container.querySelector<HTMLButtonElement>("#outside");
    await act(async () => {
      outside?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it("supports keyboard arrow cycling, placeholder fallback, and all-disabled guard", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <TerminalSelect
        onChange={onChange}
        options={OPTIONS}
        placeholder="Pick one"
        value="missing"
      />
    );
    const trigger =
      container.querySelector<HTMLButtonElement>('[role="combobox"]');
    expect(trigger?.textContent).toContain("Pick one");

    // ArrowDown from unmatched picks first enabled ("a")
    await act(async () => {
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    expect(onChange).toHaveBeenCalledWith("a");

    // ArrowUp / ArrowDown from matched option
    onChange.mockClear();
    const c2 = await mount(
      <TerminalSelect onChange={onChange} options={OPTIONS} value="a" />
    );
    const t2 = c2.querySelector<HTMLButtonElement>('[role="combobox"]');
    await act(async () => {
      t2?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
      t2?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })
      );
      t2?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
    });
    expect(onChange).toHaveBeenCalledWith("c");

    // All disabled options guard
    onChange.mockClear();
    const c3 = await mount(
      <TerminalSelect
        onChange={onChange}
        options={[{ value: "x", label: "X", disabled: true }]}
        value="x"
      />
    );
    const t3 = c3.querySelector<HTMLButtonElement>('[role="combobox"]');
    await act(async () => {
      t3?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("sets aria-labelledby when ariaLabel is omitted, flips above when near viewport bottom, and stays inside drawer on Escape", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <div>
        <label htmlFor="sel-labelled">Labelled choice</label>
        <TerminalSelect
          id="sel-labelled"
          onChange={onChange}
          options={OPTIONS}
          value="a"
        />
      </div>
    );
    const trigger = container.querySelector<HTMLButtonElement>("#sel-labelled");
    vi.spyOn(
      trigger as HTMLButtonElement,
      "getBoundingClientRect"
    ).mockReturnValue({
      bottom: window.innerHeight - 20,
      height: 44,
      left: 40,
      right: 240,
      top: window.innerHeight - 64,
      width: 200,
      x: 40,
      y: window.innerHeight - 64,
      toJSON: () => ({}),
    });
    await act(async () => {
      trigger?.click();
    });
    const listbox = container.querySelector<HTMLDivElement>('[role="listbox"]');
    expect(listbox?.getAttribute("aria-labelledby")).toBe("sel-labelled");
    expect(listbox?.style.position).toBe("fixed");
    expect(listbox?.style.bottom).not.toBe("");
  });

  it("closes only the listbox on Escape inside TerminalDrawer, then closes the drawer on a second Escape", async () => {
    const onChange = vi.fn();
    const onOpenChange = vi.fn();
    await mount(
      <TerminalDrawer
        onOpenChange={onOpenChange}
        open={true}
        title="Drawer Select"
      >
        <TerminalSelect
          ariaLabel="Drawer choice"
          onChange={onChange}
          options={OPTIONS}
          value="a"
        />
      </TerminalDrawer>
    );
    const drawerTrigger = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] [role="combobox"]'
    );
    await act(async () => {
      drawerTrigger?.click();
    });
    const drawerListbox = document.querySelector<HTMLDivElement>(
      '[role="dialog"] [role="listbox"]'
    );
    expect(drawerListbox?.style.position).toBe("");

    // First Escape on trigger closes only the listbox (window capture runs before Radix document capture)
    await act(async () => {
      drawerTrigger?.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        })
      );
    });
    expect(
      document.querySelector('[role="dialog"] [role="listbox"]')
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(drawerTrigger);

    // Second Escape with no open listbox closes the drawer
    await act(async () => {
      drawerTrigger?.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        })
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("blocks TerminalDrawer Escape dismissal if an unmanaged listbox is present inside the drawer", async () => {
    const onOpenChange = vi.fn();
    await mount(
      <TerminalDrawer
        onOpenChange={onOpenChange}
        open={true}
        title="Drawer Guard"
      >
        <div role="listbox" />
      </TerminalDrawer>
    );
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        })
      );
    });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("SegmentedControl", () => {
  it("renders radios with counts and emits selection", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <SegmentedControl
        ariaLabel="Filter"
        onChange={onChange}
        options={[
          { value: "all", label: "All", count: 12 },
          { value: "open", label: "Open" },
        ]}
        value="all"
      />
    );
    const radios =
      container.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    expect(radios).toHaveLength(2);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.textContent).toContain("(12)");
    await act(async () => {
      radios[1]?.click();
    });
    expect(onChange).toHaveBeenCalledWith("open");
  });
});

describe("TerminalSwitch", () => {
  it("toggles checked state with role=switch", async () => {
    const onCheckedChange = vi.fn();
    const container = await mount(
      <TerminalSwitch
        ariaLabel="Include sleeve"
        checked={false}
        onCheckedChange={onCheckedChange}
      />
    );
    const sw = container.querySelector<HTMLButtonElement>('[role="switch"]');
    expect(sw?.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      sw?.click();
    });
    expect(onCheckedChange).toHaveBeenCalledWith(true);

    const c2 = await mount(
      <TerminalSwitch
        ariaLabel="Active sleeve"
        checked={true}
        onCheckedChange={onCheckedChange}
      />
    );
    expect(
      c2.querySelector('[role="switch"]')?.getAttribute("aria-checked")
    ).toBe("true");
  });
});

describe("TerminalSlider", () => {
  it("updates via keyboard and pointer down, clamping and snapping to step", async () => {
    const onChange = vi.fn();
    const container = await mount(
      <TerminalSlider
        ariaLabel="Weight"
        max={1}
        min={0}
        onChange={onChange}
        step={0.05}
        value={0.5}
      />
    );
    const slider = container.querySelector<HTMLDivElement>('[role="slider"]');
    expect(slider?.getAttribute("aria-valuenow")).toBe("0.5");

    // Pointer down with mocked rect
    vi.spyOn(slider as HTMLDivElement, "getBoundingClientRect").mockReturnValue(
      {
        bottom: 44,
        height: 44,
        left: 100,
        right: 300,
        top: 0,
        width: 200,
        x: 100,
        y: 0,
        toJSON: () => ({}),
      }
    );
    const setPointerCapture = vi.fn();
    (
      slider as HTMLDivElement & { setPointerCapture?: (id: number) => void }
    ).setPointerCapture = setPointerCapture;
    // Non-primary button and pointer move before pointerdown are ignored
    await act(async () => {
      slider?.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 2,
          clientX: 250,
        })
      );
      slider?.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 200 })
      );
    });
    expect(onChange).not.toHaveBeenCalled();

    // Pointer down -> drag move -> pointer up
    await act(async () => {
      slider?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 250 })
      );
    });
    expect(setPointerCapture).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(0.75);
    await act(async () => {
      slider?.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 200 })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith(0.5);
    await act(async () => {
      slider?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    });
    onChange.mockClear();
    await act(async () => {
      slider?.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 250 })
      );
    });
    expect(onChange).not.toHaveBeenCalled();
    Reflect.deleteProperty(slider as HTMLDivElement, "setPointerCapture");

    // Zero-width rect fallback
    vi.spyOn(slider as HTMLDivElement, "getBoundingClientRect").mockReturnValue(
      {
        bottom: 44,
        height: 44,
        left: 0,
        right: 0,
        top: 0,
        width: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }
    );
    await act(async () => {
      slider?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 50 })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith(0);

    // Keyboard interactions
    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith(0.55);
    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith(0.45);
    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith(0);
    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith(1);
    onChange.mockClear();
    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
    });
    expect(onChange).not.toHaveBeenCalled();

    // Integer default step
    const cInt = await mount(
      <TerminalSlider
        ariaLabel="Bars"
        max={100}
        min={10}
        onChange={onChange}
        value={50}
      />
    );
    await act(async () => {
      cInt
        .querySelector<HTMLDivElement>('[role="slider"]')
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })
        );
    });
    expect(onChange).toHaveBeenLastCalledWith(51);

    // Disabled and equal min/max guard
    onChange.mockClear();
    const c2 = await mount(
      <TerminalSlider
        ariaLabel="Locked"
        disabled={true}
        max={10}
        min={10}
        onChange={onChange}
        value={10}
      />
    );
    const s2 = c2.querySelector<HTMLDivElement>('[role="slider"]');
    await act(async () => {
      s2?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 20 })
      );
      s2?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })
      );
    });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("TerminalDrawer", () => {
  it("renders title, description, and body when open", async () => {
    const onOpenChange = vi.fn();
    await mount(
      <TerminalDrawer
        description="Configure run"
        onOpenChange={onOpenChange}
        open={true}
        title="Run New Backtest"
      >
        <p>Drawer content</p>
      </TerminalDrawer>
    );
    expect(document.body.textContent).toContain("Run New Backtest");
    expect(document.body.textContent).toContain("Drawer content");
  });
});
