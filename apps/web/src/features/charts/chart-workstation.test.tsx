// @vitest-environment jsdom
import { act } from "react";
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
import { ChartWorkstation, takeScreenshot } from "./chart-workstation.tsx";
import type {
  CandleRenderer,
  CandleRendererFactory,
  DisplayCandle,
  ExpectedMoveCone,
  GammaLevelsOverlay,
  OrderflowProfilesOverlay,
  OrderflowProfilesSelection,
  SeriesPane,
  StructureStudiesOverlay,
  StructureStudiesSelection,
} from "./types.ts";
import type { Drawing, DrawingPoint } from "./workstation.ts";

const testGlobal = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  delete testGlobal.IS_REACT_ACT_ENVIRONMENT;
});
const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  return document.body.replaceChildren();
});

const candles: readonly DisplayCandle[] = [
  {
    close: 11,
    high: 12,
    id: "a",
    low: 9,
    open: 10,
    timestamp: 1000,
    volume: 5,
  },
  {
    close: 12,
    high: 13,
    id: "b",
    low: 10,
    open: 11,
    timestamp: 2000,
    volume: 7,
  },
];
const level: Drawing = {
  id: "d1",
  points: [{ timestamp: 1000, value: 10 }],
  text: "",
  tool: "level",
};
const captions = { error: "error", loading: "loading", ready: "ready" };

const fakeRenderer = () => {
  let crosshair: ((timestamp: number | null) => void) | undefined;
  let changed: ((drawing: Drawing) => void) | undefined;
  let measureDone:
    | ((start: DrawingPoint, end: DrawingPoint) => void)
    | undefined;
  const renderer = {
    clearMeasure: vi.fn(),
    dispose: vi.fn(),
    onCrosshair: vi.fn((listener: (timestamp: number | null) => void) => {
      crosshair = listener;
    }),
    replace: vi.fn(),
    resize: vi.fn(),
    scrollToLatest: vi.fn(),
    scrollToTimestamp: vi.fn(),
    setChartType: vi.fn(),
    setDrawings: vi.fn(),
    snapshot: vi.fn(() => "data:image/png;base64,AA"),
    startDrawing: vi.fn(
      (_tool: string, _text: string, onChange: (drawing: Drawing) => void) => {
        changed = onChange;
      }
    ),
    startMeasure: vi.fn(
      (onComplete: (start: DrawingPoint, end: DrawingPoint) => void) => {
        measureDone = onComplete;
      }
    ),
  };
  return {
    complete: (drawing: Drawing) => changed?.(drawing),
    completeMeasure: (start: DrawingPoint, end: DrawingPoint) =>
      measureDone?.(start, end),
    hover: (timestamp: number | null) => crosshair?.(timestamp),
    renderer,
  };
};

const mount = async (
  renderer: Partial<CandleRenderer> &
    Pick<CandleRenderer, "replace" | "resize" | "dispose">,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  symbol = "SPY",
  clock: (() => Date) | null = () => new Date("2026-11-04T00:00:00.000Z")
) => {
  const factory: CandleRendererFactory = async () => renderer;
  // The workstation hands its storage to the chart bus, whose port includes removeItem.
  const store =
    storage === null
      ? null
      : {
          getItem: (name: string) => storage.getItem(name),
          removeItem: () => undefined,
          setItem: (name: string, value: string) =>
            storage.setItem(name, value),
        };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const render = (nextSymbol: string) =>
    act(async () =>
      root.render(
        <ChartWorkstation
          candles={candles}
          captions={captions}
          factory={factory}
          label="SPY 1 day bars"
          markers={[{ id: "m", text: "Long", timestamp: 1000, value: 10 }]}
          {...(clock ? { now: clock } : {})}
          pricePrecision={2}
          storage={store}
          studies={{
            ema: [9],
            extra: ["macd"],
            panes: ["RSI"],
            sma: [20],
            volume: true,
          }}
          symbol={nextSymbol}
        />
      )
    );
  await render(symbol);
  await act(async () => {
    await Promise.resolve();
  });
  return { host, render };
};

const memoryStorage = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
};

describe("chart workstation", () => {
  it("shows the data window, object tree and restores saved drawings", async () => {
    const fake = fakeRenderer();
    const storage = memoryStorage({
      "vx.charts.drawings.SPY": JSON.stringify([level]),
    });
    const { host } = await mount(fake.renderer, storage);
    expect(fake.renderer.setChartType).toHaveBeenCalledWith("candles");
    expect(fake.renderer.setDrawings).toHaveBeenLastCalledWith(
      [level],
      expect.any(Function)
    );
    // Open Draw menu and check every drawing tool button avoids layout-shifting font weight.
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-draw-menu]")?.click()
    );
    const toggles = [...host.querySelectorAll("button[data-drawing-tool]")];
    expect(toggles).toHaveLength(8);
    for (const toggle of toggles) {
      expect(toggle.className).not.toMatch(/font-(semibold|bold|medium)/);
    }
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-draw-menu]")?.click()
    );
    const window = host.querySelector("[data-data-window]");
    expect(window?.textContent).toContain("12.00");
    expect(window?.textContent).toContain("+1.00 (+9.09%)");
    expect(host.querySelector("[data-no-volume]")).toBeNull();
    await act(async () => fake.hover(1000));
    expect(window?.textContent).toContain("1970-01-01T00:00:01.000Z");
    await act(async () => fake.hover(null));
    expect(window?.textContent).toContain("1970-01-01T00:00:02.000Z");
    const tree = host.querySelector("[data-object-tree]")?.textContent ?? "";
    for (const entry of [
      "Candles",
      "Volume",
      "SMA 20",
      "EMA 9",
      "MACD",
      "RSI",
      "Trade markers (1)",
      "Horizontal level 10.00",
    ])
      expect(tree).toContain(entry);
    const remove = host.querySelector<HTMLButtonElement>(
      "[data-drawing-id='d1'] button"
    );
    await act(async () => remove?.click());
    expect(storage.data.get("vx.charts.drawings.SPY")).toBe("[]");
    return expect(host.querySelector("[data-drawing-id]")).toBeNull();
  });
  it("resets the data window on pointer leave, a symbol change and an unknown time", async () => {
    const fake = fakeRenderer();
    const { host, render } = await mount(fake.renderer, memoryStorage());
    const dataWindow = host.querySelector("[data-data-window]");
    const latest = "1970-01-01T00:00:02.000Z";
    const first = "1970-01-01T00:00:01.000Z";
    await act(async () => fake.hover(1000));
    expect(dataWindow?.textContent).toContain(first);
    // KLineCharts sends no crosshair event when the pointer leaves the chart.
    // React builds onPointerLeave from pointerout with a target outside the element.
    const canvasHost = host.querySelector("figure")?.parentElement;
    const leave = async (pointerType: string) =>
      await act(async () => {
        const event = new MouseEvent("pointerout", {
          bubbles: true,
          relatedTarget: document.body,
        });
        Object.defineProperty(event, "pointerType", { value: pointerType });
        canvasHost?.dispatchEvent(event);
      });
    // A lifted touch keeps the tapped bar, as KLineCharts keeps its crosshair there.
    await leave("touch");
    expect(host.querySelector("[data-data-window]")?.textContent).toContain(
      first
    );
    await leave("mouse");
    expect(host.querySelector("[data-data-window]")?.textContent).toContain(
      latest
    );
    // A hovered time that is not in the series falls back to the latest bar.
    await act(async () => fake.hover(5000));
    expect(host.querySelector("[data-data-window]")?.textContent).toContain(
      latest
    );
    // A hover from the previous symbol does not carry over.
    await act(async () => fake.hover(1000));
    await render("QQQ");
    expect(host.querySelector("[data-data-window]")?.textContent).toContain(
      latest
    );
  });
  it("switches chart type to Heikin Ashi and draws tools", async () => {
    const fake = fakeRenderer();
    const storage = memoryStorage();
    const { host } = await mount(fake.renderer, storage);
    expect(host.querySelector("select")).toBeNull();
    const select = host.querySelector<HTMLButtonElement>("[data-chart-type]");
    await act(async () => select?.click());
    const heikin = host.querySelector<HTMLElement>(
      '[data-option-value="heikin-ashi"]'
    );
    await act(async () => {
      heikin?.click();
    });
    expect(fake.renderer.setChartType).toHaveBeenLastCalledWith("heikin-ashi");
    expect(fake.renderer.replace).toHaveBeenLastCalledWith([
      expect.objectContaining({ close: 10.5, id: "a", open: 10.5 }),
      expect.objectContaining({ close: 11.5, id: "b", open: 10.5 }),
    ]);
    expect(select?.getAttribute("data-value")).toBe("heikin-ashi");
    const openDraw = async () =>
      await act(async () =>
        host.querySelector<HTMLButtonElement>("[data-draw-menu]")?.click()
      );
    await openDraw();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("[data-drawing-tool='text']")
        ?.click()
    );
    expect(fake.renderer.startDrawing).toHaveBeenLastCalledWith(
      "text",
      "Note",
      expect.any(Function)
    );
    expect(host.textContent).toContain("place the text note");
    await openDraw();
    const input = host.querySelector<HTMLInputElement>("input[maxlength='80']");
    await act(async () => {
      if (input === null) return;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set;
      setter?.call(input, "Breakout");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("[data-drawing-tool='text']")
        ?.click()
    );
    expect(fake.renderer.startDrawing).toHaveBeenLastCalledWith(
      "text",
      "Breakout",
      expect.any(Function)
    );
    await openDraw();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("[data-drawing-tool='trend']")
        ?.click()
    );
    expect(fake.renderer.startDrawing).toHaveBeenLastCalledWith(
      "trend",
      "",
      expect.any(Function)
    );
    await act(async () => fake.complete(level));
    expect(
      JSON.parse(storage.data.get("vx.charts.drawings.SPY") ?? "[]")
    ).toEqual([level]);
    return expect(host.querySelector("[data-drawing-id='d1']")).not.toBeNull();
  });
  it("exports a PNG screenshot and reports missing snapshots", async () => {
    const fake = fakeRenderer();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    const { host } = await mount(fake.renderer, null, "SPY", null);
    const button = host.querySelector<HTMLButtonElement>(
      "[data-chart-screenshot]"
    );
    await act(async () => button?.click());
    expect(click).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Screenshot saved as PNG.");
    fake.renderer.snapshot.mockReturnValue("");
    await act(async () => button?.click());
    expect(host.textContent).toContain(
      "Screenshot not saved: the renderer returned an empty image · try again when bars are drawn"
    );
    return click.mockRestore();
  });
  it("names why no screenshot can be taken before a renderer exists", () => {
    expect(takeScreenshot(null)).toEqual({
      message:
        "Screenshot not saved: the chart is not drawn (see the caption under the chart) · try again when bars are drawn",
      saved: false,
    });
    expect(takeScreenshot({})).toEqual({
      message: "Screenshot not saved: this chart renderer has no image export",
      saved: false,
    });
    return expect(takeScreenshot({ snapshot: () => "data:x" })).toEqual({
      saved: true,
      url: "data:x",
    });
  });
  it("reloads drawings per symbol and survives storage failures", async () => {
    const fake = fakeRenderer();
    const storage = {
      getItem: (key: string) =>
        key.endsWith("QQQ") ? JSON.stringify([level]) : null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    const { host, render } = await mount(fake.renderer, storage);
    expect(host.querySelector("[data-drawing-id]")).toBeNull();
    await render("QQQ");
    expect(host.querySelector("[data-drawing-id='d1']")).not.toBeNull();
    await render("QQQ");
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("[data-drawing-id='d1'] button")
        ?.click()
    );
    return expect(host.textContent).toContain("could not be saved");
  });
  it("works with a minimal renderer and the default browser storage", async () => {
    const renderer = { dispose: vi.fn(), replace: vi.fn(), resize: vi.fn() };
    const factory: CandleRendererFactory = async () => renderer;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={[]}
          captions={captions}
          factory={factory}
          label="Empty"
          markers={[]}
          pricePrecision={2}
          studies={{ ema: [], sma: [], volume: false }}
          symbol="SPY"
        />
      )
    );
    await act(async () => {
      await Promise.resolve();
    });
    const button = (selector: string) => {
      const found = host.querySelector<HTMLButtonElement>(selector);
      if (found === null) throw new Error(`${selector} missing`);
      return found;
    };
    // A renderer without startDrawing or scrollToTimestamp: Draw tool and Alt+G do nothing.
    await act(async () => button("[data-draw-menu]").click());
    await act(async () => button("[data-drawing-tool='trend']").click());
    expect(host.textContent).not.toContain("Click on the chart");
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { altKey: true, code: "KeyG", key: "g" })
      );
    });
    expect(host.querySelector("[data-date-jump-bar]")).toBeNull();
    await act(async () => button("[data-chart-screenshot]").click());
    expect(host.textContent).toContain(
      "Screenshot not saved: this chart renderer has no image export"
    );
    const getter = vi
      .spyOn(window, "localStorage", "get")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={[]}
          captions={captions}
          factory={factory}
          label="Empty"
          markers={[]}
          pricePrecision={2}
          studies={{ ema: [], sma: [], volume: false }}
          symbol="IWM"
        />
      )
    );
    getter.mockRestore();
    expect(host.querySelector("[data-data-window] dl")?.textContent).toBe("");
    return expect(
      host.querySelector("[data-object-tree]")?.textContent
    ).toContain("Candles");
  });

  it("supports undo/redo, keyboard shortcuts, lock drawings, measure ruler, CSV export, Go to date, Latest, and LinReg R²", async () => {
    const fake = fakeRenderer();
    const storage = memoryStorage();
    const datedCandles: DisplayCandle[] = Array.from(
      { length: 105 },
      (_, i) => ({
        close: 100 + i * 2,
        high: 102 + i * 2,
        id: `c-${i}`,
        low: 99 + i * 2,
        open: 100 + i * 2,
        timestamp: Date.UTC(2026, 0, 1 + i, 14, 30),
        volume: 1000 + i * 10,
      })
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={datedCandles}
          captions={captions}
          factory={async () => fake.renderer}
          label="NVDA 1D"
          markers={[]}
          now={() => new Date("2026-06-01T12:00:00.000Z")}
          pricePrecision={2}
          storage={storage}
          studies={{ ema: [], extra: ["linreg"], sma: [], volume: true }}
          symbol="NVDA"
        />
      )
    );
    await act(async () => {
      await Promise.resolve();
    });

    // LinReg R² appears in Data window (1.000 on linear trend; warmup text on bar 0).
    expect(host.querySelector("[data-data-window]")?.textContent).toContain(
      "LinReg R²"
    );
    expect(host.querySelector("[data-data-window]")?.textContent).toContain(
      "1.000"
    );
    await act(async () => fake.hover(datedCandles[0]?.timestamp ?? null));
    expect(host.querySelector("[data-data-window]")?.textContent).toContain(
      "Need 100+ bars"
    );

    // Draw menu ignores non-Escape keys and inside pointerdowns, closes on Escape, outside pointerdown, and lock.
    const drawBtn = host.querySelector<HTMLButtonElement>("[data-draw-menu]");
    await act(async () => drawBtn?.click());
    expect(host.querySelector("[data-drawing-tool='ray']")).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      host
        .querySelector("[data-drawing-tool='ray']")
        ?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(host.querySelector("[data-drawing-tool='ray']")).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(host.querySelector("[data-drawing-tool='ray']")).toBeNull();

    await act(async () => drawBtn?.click());
    await act(async () => {
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(host.querySelector("[data-drawing-tool='ray']")).toBeNull();

    // Add a drawing, undo via Ctrl+Z, redo via Ctrl+Shift+Z, and lock drawings.
    await act(async () => drawBtn?.click());
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("[data-drawing-tool='ray']")
        ?.click()
    );
    const ray: Drawing = {
      id: "r1",
      points: [
        { timestamp: datedCandles[0]?.timestamp ?? 0, value: 100 },
        { timestamp: datedCandles[10]?.timestamp ?? 0, value: 120 },
      ],
      text: "",
      tool: "ray",
    };
    await act(async () => fake.complete(ray));
    expect(host.querySelector("[data-drawing-id='r1']")).not.toBeNull();

    // Typing inside an input suppresses Ctrl+Z.
    const dummyInput = document.createElement("input");
    host.append(dummyInput);
    await act(async () => {
      dummyInput.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, ctrlKey: true, key: "z" })
      );
    });
    expect(host.querySelector("[data-drawing-id='r1']")).not.toBeNull();
    dummyInput.remove();

    // Ctrl+Z undoes and persists to storage; a second Ctrl+Z at empty past is a no-op.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "z" })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "z" })
      );
    });
    expect(host.querySelector("[data-drawing-id='r1']")).toBeNull();
    expect(storage.data.get("vx.charts.drawings.NVDA")).toBe("[]");

    // Ctrl+Shift+Z redoes and persists to storage.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          ctrlKey: true,
          key: "Z",
          shiftKey: true,
        })
      );
    });
    expect(host.querySelector("[data-drawing-id='r1']")).not.toBeNull();

    // When storage refuses a write on undo, the storage error status is preserved (not overwritten).
    const origSetItem = storage.setItem;
    storage.setItem = () => {
      throw new Error("quota");
    };
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-drawing-undo]")?.click()
    );
    expect(host.textContent).toContain(
      "Drawings could not be saved in this browser."
    );
    storage.setItem = origSetItem;
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-drawing-redo]")?.click()
    );
    expect(host.textContent).toContain("Redid drawing change.");

    // Duplicate completion is a no-op; Ctrl+Z / Ctrl+Y while locked are no-ops; locking closes an open Draw menu.
    await act(async () => fake.complete(ray));
    await act(async () => drawBtn?.click());
    const lockBtn = host.querySelector<HTMLButtonElement>(
      "[data-drawings-lock]"
    );
    await act(async () => lockBtn?.click());
    expect(host.querySelector("[data-drawing-tool='ray']")).toBeNull();
    expect(fake.renderer.setDrawings).toHaveBeenLastCalledWith(
      [ray],
      expect.any(Function),
      { locked: true }
    );
    expect(host.querySelector("[data-object-tree-locked]")).not.toBeNull();
    expect(drawBtn?.disabled).toBe(true);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "z" })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "y" })
      );
    });
    expect(host.querySelector("[data-drawing-id='r1']")).not.toBeNull();
    await act(async () => lockBtn?.click());
    expect(host.querySelector("[data-object-tree-locked]")).toBeNull();
    // Plain key, Ctrl+Alt+Z, Ctrl+Y at empty future, and unrelated Ctrl+K are no-ops.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      window.dispatchEvent(
        new KeyboardEvent("keydown", { altKey: true, ctrlKey: true, key: "z" })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "y" })
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "k" })
      );
    });

    // Measure ruler: activate, complete, see readout, clear with Escape and button.
    const measureBtn = host.querySelector<HTMLButtonElement>(
      "[data-chart-measure]"
    );
    await act(async () => measureBtn?.click());
    expect(host.querySelector("[data-measure-readout]")?.textContent).toContain(
      "Measure active"
    );
    await act(async () =>
      fake.completeMeasure(
        { timestamp: datedCandles[0]?.timestamp ?? 0, value: 100 },
        { timestamp: datedCandles[5]?.timestamp ?? 0, value: 110 }
      )
    );
    expect(host.querySelector("[data-measure-readout]")?.textContent).toContain(
      "+10.00 (+10.00%)"
    );
    expect(host.querySelector("[data-measure-readout]")?.textContent).toContain(
      "6 bars"
    );
    // Status/error updates remain visible while a measurement readout is active.
    await act(async () => lockBtn?.click());
    expect(host.querySelector("[data-measure-status]")?.textContent).toContain(
      "Drawings locked"
    );
    await act(async () => lockBtn?.click());
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(host.querySelector("[data-measure-readout]")).toBeNull();
    expect(fake.renderer.clearMeasure).toHaveBeenCalled();

    // Toggle Measure on then off via button.
    await act(async () => measureBtn?.click());
    await act(async () => measureBtn?.click());
    expect(host.querySelector("[data-measure-readout]")).toBeNull();

    // Negative 1-bar measure with startPrice=0 and missing volume covers all MeasureReadoutBar branches.
    await act(async () => measureBtn?.click());
    await act(async () =>
      fake.completeMeasure(
        { timestamp: datedCandles[0]?.timestamp ?? 0, value: 0 },
        { timestamp: datedCandles[0]?.timestamp ?? 0, value: -5 }
      )
    );
    expect(host.querySelector("[data-measure-readout]")?.textContent).toContain(
      "-5.00"
    );
    expect(host.querySelector("[data-measure-readout]")?.textContent).toContain(
      "1 bar"
    );
    // Starting a drawing clears active measure.
    await act(async () => drawBtn?.click());
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("[data-drawing-tool='ray']")
        ?.click()
    );
    expect(host.querySelector("[data-measure-readout]")).toBeNull();

    // Missing-volume measure renders "Volume unavailable" and Clear measure button clears it.
    await act(async () => measureBtn?.click());
    await act(async () =>
      fake.completeMeasure(
        { timestamp: Date.UTC(2030, 0, 1), value: 10 },
        { timestamp: Date.UTC(2030, 0, 2), value: 8 }
      )
    );
    expect(host.querySelector("[data-measure-readout]")?.textContent).toContain(
      "No volume in selected bars"
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-clear-measure]")?.click()
    );
    expect(host.querySelector("[data-measure-readout]")).toBeNull();

    // Go to date via Alt+G (KeyG), submit invalid and valid date, close with Escape, and jump to Latest.
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { altKey: true, code: "KeyG", key: "©" })
      );
    });
    expect(host.querySelector("[data-date-jump-bar]")).not.toBeNull();
    const dateInput = host.querySelector<HTMLInputElement>(
      "[data-date-jump-bar] input"
    );
    const setDate = async (val: string) =>
      await act(async () => {
        if (dateInput === null) return;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set;
        setter?.call(dateInput, val);
        dateInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await setDate("2025-01-01");
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-date-jump-submit]")?.click()
    );
    expect(host.textContent).toContain("Date precedes loaded range");

    await setDate("2026-01-10");
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-date-jump-submit]")?.click()
    );
    expect(fake.renderer.scrollToTimestamp).toHaveBeenCalledWith(
      datedCandles[9]?.timestamp
    );
    expect(host.querySelector("[data-date-jump-bar]")).toBeNull();

    // Open and close Go to date via Close button and Escape.
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chart-goto-date]")?.click()
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-date-jump-close]")?.click()
    );
    expect(host.querySelector("[data-date-jump-bar]")).toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chart-goto-date]")?.click()
    );
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(host.querySelector("[data-date-jump-bar]")).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(host.querySelector("[data-date-jump-bar]")).toBeNull();

    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chart-latest]")?.click()
    );
    expect(fake.renderer.scrollToLatest).toHaveBeenCalledTimes(1);

    // Alt+G with empty candles is a no-op.
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={[]}
          captions={captions}
          factory={async () => fake.renderer}
          label="NVDA 1D"
          markers={[]}
          now={() => new Date("2026-06-01T12:00:00.000Z")}
          pricePrecision={2}
          storage={storage}
          studies={{ ema: [], extra: ["linreg"], sma: [], volume: true }}
          symbol="NVDA"
        />
      )
    );
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { altKey: true, code: "KeyG", key: "g" })
      );
    });
    expect(host.querySelector("[data-date-jump-bar]")).toBeNull();
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={datedCandles}
          captions={captions}
          factory={async () => fake.renderer}
          label="NVDA 1D"
          markers={[]}
          now={() => new Date("2026-06-01T12:00:00.000Z")}
          pricePrecision={2}
          storage={storage}
          studies={{ ema: [], extra: ["linreg"], sma: [], volume: true }}
          symbol="NVDA"
        />
      )
    );
    // Export CSV success and failure.
    const createUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:nvda");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      () => undefined
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chart-csv]")?.click()
    );
    expect(host.textContent).toContain("Exported 105 bars as CSV.");
    createUrl.mockImplementation(() => {
      throw new Error("blocked");
    });
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chart-csv]")?.click()
    );
    expect(host.textContent).toContain(
      "CSV export failed: this browser blocked Blob download."
    );
    vi.restoreAllMocks();
  });
  it("shows No volume and keeps the volume pane and volume studies off for bars without volume", async () => {
    const renderer = {
      dispose: vi.fn(),
      replace: vi.fn(),
      resize: vi.fn(),
      setStudies: vi.fn(),
    };
    const factory: CandleRendererFactory = async () => renderer;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const forex = candles.map(({ volume: _, ...bar }) => bar);
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={forex}
          captions={captions}
          factory={factory}
          label="EUR.USD 1 day bars"
          markers={[]}
          pricePrecision={5}
          storage={null}
          studies={{
            ema: [],
            extra: ["vwap", "rvol", "alphatrend", "macd"],
            panes: ["OBV", "RSI"],
            sma: [],
            volume: true,
          }}
          symbol="EUR.USD"
        />
      )
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(renderer.setStudies).toHaveBeenLastCalledWith({
      ema: [],
      extra: ["alphatrend", "macd"],
      panes: ["RSI"],
      sma: [],
      volume: false,
    });
    expect(host.querySelector("[data-data-window] dl")?.textContent).toContain(
      "VolumeNo volume"
    );
    expect(host.querySelector("[data-no-volume]")?.textContent).toContain(
      "No volume for this instrument"
    );
    const tree = host.querySelector("[data-object-tree]")?.textContent ?? "";
    expect(tree).toContain("AlphaTrend 14, 1 (RSI)");
    expect(tree).not.toContain("VWAP");
    expect(tree).not.toContain("OBV");
    return expect(tree).not.toMatch(/Volume/);
  });
  it("keeps the volume pane but turns off VWAP and RVOL when only some bars have volume", async () => {
    const renderer = {
      dispose: vi.fn(),
      replace: vi.fn(),
      resize: vi.fn(),
      setStudies: vi.fn(),
    };
    const factory: CandleRendererFactory = async () => renderer;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const [first, second] = candles;
    if (first === undefined || second === undefined) throw new Error("bars");
    const { volume: _, ...noVolume } = first;
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={[noVolume, second]}
          captions={captions}
          factory={factory}
          label="Mixed 1 day bars"
          markers={[]}
          pricePrecision={2}
          storage={null}
          studies={{
            ema: [],
            extra: ["vwap", "rvol", "alphatrend"],
            panes: ["OBV"],
            sma: [],
            volume: true,
          }}
          symbol="MIX"
        />
      )
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(renderer.setStudies).toHaveBeenLastCalledWith({
      ema: [],
      extra: ["alphatrend"],
      panes: ["OBV"],
      sma: [],
      volume: true,
    });
    expect(
      host.querySelector("[data-no-volume='some']")?.textContent
    ).toContain("Some bars have no volume");
    return expect(
      host.querySelector("[data-object-tree]")?.textContent
    ).toContain("AlphaTrend 14, 1 (RSI)");
  });
});

describe("chart workstation series pane", () => {
  const pane: SeriesPane = {
    points: [{ timestamp: 1000, value: 5 }],
    precision: 0,
    title: "OI change",
  };
  const seriesRenderer = (
    setSeriesPane = vi.fn(),
    setExpectedMove = vi.fn(),
    setGammaLevels = vi.fn(),
    setOrderflowProfiles = vi.fn()
  ) => ({
    dispose: vi.fn(),
    replace: vi.fn(),
    resize: vi.fn(),
    setExpectedMove,
    setGammaLevels,
    setOrderflowProfiles,
    setSeriesPane,
  });
  // Each factory call takes the next renderer; the last one is used again.
  const mountSeries = async (
    renderers: readonly ReturnType<typeof seriesRenderer>[]
  ) => {
    let built = 0;
    const factory: CandleRendererFactory = async () => {
      const next = renderers[Math.min(built, renderers.length - 1)];
      built += 1;
      if (next === undefined) throw new Error("no renderer");
      return next;
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const render = async (props: {
      expectedMove?: ExpectedMoveCone | null;
      gammaLevels?: GammaLevelsOverlay | null;
      orderflowProfiles?: OrderflowProfilesSelection;
      seriesPane?: SeriesPane | null;
    }) => {
      await act(async () =>
        root.render(
          <ChartWorkstation
            candles={candles}
            captions={captions}
            factory={factory}
            label="ES 1 day bars"
            markers={[]}
            pricePrecision={2}
            storage={null}
            studies={{ ema: [], sma: [], volume: false }}
            symbol="ES"
            {...props}
          />
        )
      );
      await act(async () => {
        await Promise.resolve();
      });
    };
    const subPanes = () =>
      host
        .querySelector<HTMLElement>("[data-chart-canvas]")
        ?.style.getPropertyValue("--vx-chart-sub-panes");
    return { host, render, subPanes };
  };

  it("applies the pane, clears it on null and counts it in the chart height", async () => {
    const renderer = seriesRenderer();
    const { render, subPanes } = await mountSeries([renderer]);
    await render({ seriesPane: pane });
    expect(renderer.setSeriesPane).toHaveBeenLastCalledWith(pane);
    expect(subPanes()).toBe("1");
    await render({ seriesPane: null });
    expect(renderer.setSeriesPane).toHaveBeenLastCalledWith(null);
    expect(subPanes()).toBe("0");
    // A caller without the prop clears the pane too and adds no height.
    await render({ seriesPane: pane });
    renderer.setSeriesPane.mockClear();
    await render({});
    expect(renderer.setSeriesPane).toHaveBeenLastCalledWith(null);
    expect(subPanes()).toBe("0");
  });
  it("applies the pane again after a renderer rebuild", async () => {
    const first = seriesRenderer();
    const second = seriesRenderer();
    const { render } = await mountSeries([first, second]);
    await render({ seriesPane: pane });
    expect(first.setSeriesPane).toHaveBeenLastCalledWith(pane);
    expect(second.setSeriesPane).not.toHaveBeenCalled();
    // A theme change on the root element makes the host build a new renderer.
    await act(async () => {
      document.documentElement.setAttribute("data-theme", "dark");
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    document.documentElement.removeAttribute("data-theme");
    expect(first.dispose).toHaveBeenCalled();
    expect(second.setSeriesPane).toHaveBeenLastCalledWith(pane);
  });
  it("shows a status text when the renderer cannot draw the pane", async () => {
    const renderer = seriesRenderer(
      vi.fn((next: SeriesPane | null) => {
        if (next !== null) throw new TypeError("Invalid series pane");
      })
    );
    const { host, render } = await mountSeries([renderer]);
    await render({});
    expect(host.textContent).not.toContain("A data pane could not be drawn");
    await render({ seriesPane: pane });
    expect(host.textContent).toContain(
      "A data pane could not be drawn on the chart."
    );
  });

  it("applies expected move cone, lists it in the object tree, and handles renderer errors", async () => {
    const cone: ExpectedMoveCone = {
      basis: "atm_straddle_mid",
      dte: 10,
      expectedMove: 12,
      expectedMovePct: 0.02,
      expiry: "2026-11-20",
      expiryCloseMs: Date.parse("2026-11-20T21:00:00.000Z"),
      lowerBand: 588,
      spot: 600,
      straddleLower: 590,
      straddlePrice: 10,
      straddleUpper: 610,
      upperBand: 612,
    };
    const failing = seriesRenderer(
      vi.fn(),
      vi.fn((next: ExpectedMoveCone | null) => {
        if (next !== null) throw new TypeError("Bad cone");
      })
    );
    const ok = seriesRenderer();
    const { host, render } = await mountSeries([ok]);
    await render({ expectedMove: cone });
    expect(ok.setExpectedMove).toHaveBeenLastCalledWith(cone);
    const inspectorBtn = Array.from(host.querySelectorAll("button")).find(
      (btn) =>
        btn.textContent?.includes("Object tree") ||
        btn.textContent?.includes("Inspector")
    );
    if (inspectorBtn) {
      await act(async () => inspectorBtn.click());
    }
    expect(host.textContent).toContain("Expected move (2026-11-20)");

    const { host: errHost, render: renderErr } = await mountSeries([failing]);
    await renderErr({ expectedMove: cone });
    expect(errHost.textContent).toContain(
      "Expected move cone could not be drawn on the chart."
    );
  });

  it("applies gamma levels, lists them in the object tree, and handles renderer errors", async () => {
    const levels: GammaLevelsOverlay = {
      asOf: "2026-11-25T15:30:00Z",
      basis: 0,
      callWall: 615,
      flip: 602.5,
      kingNode: 615,
      maxPain: 600,
      putWall: 590,
      regime: "positive",
      source: "optionsAnalytics",
      spot: 605,
      symbol: "SPY",
      underlyingTicker: "SPY",
    };
    const ok = seriesRenderer();
    const { host, render } = await mountSeries([ok]);
    await render({ gammaLevels: levels });
    expect(ok.setGammaLevels).toHaveBeenLastCalledWith(levels);
    expect(host.textContent).toContain("Gamma levels (5)");

    const failing = seriesRenderer(
      vi.fn(),
      vi.fn(),
      vi.fn((next: GammaLevelsOverlay | null) => {
        if (next !== null) throw new TypeError("Bad levels");
      })
    );
    const { host: errHost, render: renderErr } = await mountSeries([failing]);
    await renderErr({ gammaLevels: levels });
    expect(errHost.textContent).toContain(
      "Gamma levels could not be drawn on the chart."
    );
  });

  it("stacks the chart full-bleed above the data window and object tree with no side column", async () => {
    const ok = seriesRenderer();
    const { host, render } = await mountSeries([ok]);
    await render({});
    const layout = host.querySelector("[data-chart-layout='full-bleed']");
    expect(layout).not.toBeNull();
    expect(layout?.className).not.toContain("lg:grid-cols");
    const chartContainer = layout?.firstElementChild;
    const aside = layout?.querySelector("aside");
    expect(chartContainer?.className).toContain("w-full");
    expect(aside).not.toBeNull();
    expect(aside?.previousElementSibling).toBe(chartContainer);
    expect(aside?.querySelector("[data-data-window]")).not.toBeNull();
    expect(aside?.querySelector("[data-object-tree]")).not.toBeNull();
  });

  it("computes and applies orderflow profiles, lists them in the object tree, and handles renderer errors", async () => {
    const selection: OrderflowProfilesSelection = {
      deltaProfile: true,
      tpoProfile: true,
      volumeProfile: true,
    };
    const ok = seriesRenderer();
    const { host, render } = await mountSeries([ok]);
    await render({ orderflowProfiles: selection });
    const lastCall = ok.setOrderflowProfiles.mock.calls.at(-1)?.[0] as
      | OrderflowProfilesOverlay
      | null
      | undefined;
    expect(lastCall?.selection).toEqual(selection);
    expect(host.textContent).toContain("Volume Profile (POC");
    expect(host.textContent).toContain("Delta Profile (OHLCV est.)");
    expect(host.textContent).toContain("TPO Profile (POC");
    await render({
      orderflowProfiles: {
        deltaProfile: false,
        tpoProfile: false,
        volumeProfile: false,
      },
    });
    expect(ok.setOrderflowProfiles).toHaveBeenLastCalledWith(null);

    const failing = seriesRenderer(
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn((next: OrderflowProfilesOverlay | null) => {
        if (next !== null) throw new TypeError("Bad profiles");
      })
    );
    const { host: errHost, render: renderErr } = await mountSeries([failing]);
    await renderErr({ orderflowProfiles: selection });
    expect(errHost.textContent).toContain(
      "Orderflow profile overlays could not be drawn on the chart."
    );
  });

  it("toggles Footprint and Volume Bubbles modes, shows floating hover tooltip, clears on pointer leave, and handles renderer errors", async () => {
    let detailCb:
      | ((
          detail: {
            dataIndex: number;
            paneHeight: number;
            paneWidth: number;
            price: number | null;
            timestamp: number;
            x: number;
            y: number;
          } | null
        ) => void)
      | undefined;
    const unsub = vi.fn();
    const ok = {
      ...fakeRenderer().renderer,
      onCrosshairDetail: vi.fn((cb: typeof detailCb) => {
        detailCb = cb;
        return unsub;
      }),
      projectPoint: vi.fn(() => ({ x: 120, y: 150 })),
      setFootprint: vi.fn(),
      setVolumeBubbles: vi.fn(),
    };
    const { host } = await mount(ok, null, "SPY");

    // Change chart type to hollow, toggle Footprint on -> enters footprint -> toggle off restores hollow
    const typeTrigger =
      host.querySelector<HTMLButtonElement>("[data-chart-type]");
    await act(async () => typeTrigger?.click());
    const hollowOpt = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((opt) => opt.textContent?.trim() === "Hollow candles");
    await act(async () => hollowOpt?.click());
    expect(ok.setChartType).toHaveBeenLastCalledWith("hollow");

    const fpBtn = host.querySelector<HTMLButtonElement>(
      "[data-chart-footprint-toggle]"
    );
    await act(async () => fpBtn?.click());
    expect(ok.setChartType).toHaveBeenLastCalledWith("footprint");
    expect(ok.setFootprint).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "ohlcv" })
    );
    expect(host.querySelector("[data-footprint-status-bar]")).not.toBeNull();
    expect(host.textContent).toContain("Footprint (OHLCV est.");

    // Enable Volume Bubbles while Footprint is active (replaces FootprintStatusBar with VolumeBubblesBar)
    const vbBtn = host.querySelector<HTMLButtonElement>(
      "[data-chart-bubbles-toggle]"
    );
    await act(async () => vbBtn?.click());
    expect(host.querySelector("[data-volume-bubbles-controls]")).not.toBeNull();
    expect(host.querySelector("[data-footprint-status-bar]")).toBeNull();
    expect(ok.setVolumeBubbles).toHaveBeenLastCalledWith(
      expect.objectContaining({ stackBadge: true })
    );

    // Lower threshold to All so sample candles definitely have bubbles, then trigger hover tooltip
    const thresholdTrigger = host.querySelector<HTMLButtonElement>(
      "[data-bubble-threshold]"
    );
    await act(async () => thresholdTrigger?.click());
    const allOpt = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((opt) => opt.textContent?.trim() === "All");
    await act(async () => allOpt?.click());

    await act(async () => {
      detailCb?.({
        dataIndex: 0,
        paneHeight: 400,
        paneWidth: 800,
        price: 100,
        timestamp: candles[0]!.timestamp,
        x: 120,
        y: 150,
      });
    });
    expect(host.querySelector("[data-volume-bubble-tooltip]")).not.toBeNull();
    expect(host.textContent).toContain("Volume bubbles (OHLCV est.");

    // Non-touch pointer leave clears tooltip (React builds onPointerLeave from pointerout).
    const wrapper = host.querySelector(
      "[data-chart-layout='full-bleed'] > div"
    );
    await act(async () => {
      const event = new MouseEvent("pointerout", {
        bubbles: true,
        relatedTarget: document.body,
      });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      wrapper?.dispatchEvent(event);
    });
    expect(host.querySelector("[data-volume-bubble-tooltip]")).toBeNull();

    // Toggle Footprint off restores previous non-footprint chart type ("hollow")
    await act(async () => fpBtn?.click());
    expect(ok.setChartType).toHaveBeenLastCalledWith("hollow");

    // Selecting Footprint directly via Chart type dropdown preserves prior non-footprint type
    await act(async () => typeTrigger?.click());
    const fpOpt = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((opt) => opt.textContent?.trim() === "Footprint");
    await act(async () => fpOpt?.click());
    expect(ok.setChartType).toHaveBeenLastCalledWith("footprint");

    // Renderer errors on setFootprint and setVolumeBubbles surface in status without throwing
    const throwing = {
      ...fakeRenderer().renderer,
      setFootprint: vi.fn((next: unknown) => {
        if (next !== null) throw new Error("fp fail");
      }),
      setVolumeBubbles: vi.fn((next: unknown) => {
        if (next !== null) throw new Error("vb fail");
      }),
    };
    const { host: errHost } = await mount(throwing, null, "SPY");
    await act(async () =>
      errHost
        .querySelector<HTMLButtonElement>("[data-chart-bubbles-toggle]")
        ?.click()
    );
    expect(errHost.textContent).toContain(
      "Volume bubbles overlay could not be drawn on the chart."
    );
    await act(async () =>
      errHost
        .querySelector<HTMLButtonElement>("[data-chart-bubbles-toggle]")
        ?.click()
    );
    await act(async () =>
      errHost
        .querySelector<HTMLButtonElement>("[data-chart-footprint-toggle]")
        ?.click()
    );
    expect(errHost.textContent).toContain(
      "Footprint overlay could not be drawn on the chart."
    );
    expect(unsub).not.toHaveBeenCalled();
  });

  it("wires structureStudies to renderer, data window, and object tree and catches errors", async () => {
    const setStructureStudies = vi.fn(
      (_overlay: StructureStudiesOverlay | null) => undefined
    );
    const ok = { ...fakeRenderer().renderer, setStructureStudies };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const selection: StructureStudiesSelection = {
      harmonicFib: false,
      liquiditySweep: false,
      mtfStructure: true,
      multiOscDiv: false,
      smcObFvg: true,
      wyckoff: false,
    };
    await act(async () =>
      root.render(
        <ChartWorkstation
          candles={candles}
          captions={captions}
          factory={async () => ok}
          label="SPY 1 day bars"
          markers={[]}
          pricePrecision={2}
          storage={null}
          structureStudies={selection}
          studies={{ ema: [], sma: [], volume: true }}
          symbol="SPY"
        />
      )
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(setStructureStudies).toHaveBeenCalledWith(
      expect.objectContaining({ selection })
    );
    expect(host.textContent).toContain("MTF Structure");
    expect(host.textContent).toContain("SMC ·");

    // Renderer error surfaces in status without crashing
    const throwing = {
      ...fakeRenderer().renderer,
      setStructureStudies: vi.fn((next: StructureStudiesOverlay | null) => {
        if (next !== null) throw new Error("structure fail");
      }),
    };
    const errHost = document.createElement("div");
    document.body.append(errHost);
    const errRoot = createRoot(errHost);
    roots.push(errRoot);
    await act(async () =>
      errRoot.render(
        <ChartWorkstation
          candles={candles}
          captions={captions}
          factory={async () => throwing}
          label="SPY 1 day bars"
          markers={[]}
          pricePrecision={2}
          storage={null}
          structureStudies={selection}
          studies={{ ema: [], sma: [], volume: true }}
          symbol="SPY"
        />
      )
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(errHost.textContent).toContain(
      "Structure study overlays could not be drawn on the chart."
    );
  });
});
