// @vitest-environment jsdom
import type { FlowLiquidityHeatmap } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  depthStatusLine,
  heatmapRuleLine,
  LIQUIDITY_HEATMAP_EMPTY,
  LIQUIDITY_HEATMAP_LOADING,
} from "../../../features/flow/liquidity-heatmap-view-model.ts";
import {
  labFlowFailedBreaks,
  labFlowLiquidityHeatmap,
} from "../../../lab/fixtures/flow.ts";
import { FlowLiquidityHeatmapPanel } from "./flow-liquidity-heatmap-panel.tsx";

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

const mount = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

const es = labFlowLiquidityHeatmap("ES", 120);
const nq = labFlowLiquidityHeatmap("NQ", 120);
const emptyDoc = labFlowLiquidityHeatmap("NQ", 390);
const failure = {
  code: "SERVICE_UNAVAILABLE",
  failedAt: Date.parse("2026-11-23T15:00:00.000Z"),
  kind: "error" as const,
  message: "history timeout",
};

const stateOf = (container: HTMLElement) =>
  container
    .querySelector("[data-flow-heatmap]")
    ?.getAttribute("data-flow-heatmap-state");

const chooseTerminalSelect = async (
  container: HTMLElement,
  selector: string,
  value: string
) => {
  const trigger = container.querySelector<HTMLButtonElement>(selector);
  if (trigger === null) throw new Error(`missing combobox ${selector}`);
  await act(async () => {
    trigger.click();
  });
  const option = trigger.parentElement?.querySelector<HTMLLIElement>(
    `[role="option"][data-option-value="${value}"]`
  );
  if (option === null || option === undefined)
    throw new Error(`missing option ${value} for ${selector}`);
  await act(async () => {
    option.click();
  });
};

describe("FlowLiquidityHeatmapPanel", () => {
  it("renders loading state with reserved height and group title for SPY/ES", async () => {
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={null}
        failure={null}
        refreshMs={60_000}
        symbol="SPY"
      />
    );
    expect(stateOf(container)).toBe("loading");
    expect(container.textContent).toContain(
      "Liquidity heatmap (ES, the future of the S&P 500 group)"
    );
    expect(container.textContent).toContain(LIQUIDITY_HEATMAP_LOADING);
    expect(container.querySelector("[data-flow-heatmap]")?.className).toContain(
      "min-h-96"
    );
  });

  it("renders failed state alone and keeps the last document below when present", async () => {
    const failedOnly = await mount(
      <FlowLiquidityHeatmapPanel
        document={null}
        failure={failure}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(stateOf(failedOnly)).toBe("failed");
    expect(
      failedOnly.querySelector("[data-flow-heatmap-error]")?.textContent
    ).toContain("SERVICE_UNAVAILABLE: history timeout");
    expect(failedOnly.querySelector("[data-flow-heatmap-svg]")).toBeNull();

    const failedWithDoc = await mount(
      <FlowLiquidityHeatmapPanel
        document={es}
        failure={failure}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(stateOf(failedWithDoc)).toBe("failed");
    expect(
      failedWithDoc.querySelector("[data-flow-heatmap-error]")?.textContent
    ).toContain("retrying every 60 s");
    expect(
      failedWithDoc.querySelector("[data-flow-heatmap-svg]")
    ).not.toBeNull();
  });

  it("renders empty recorded-depth state honestly without SVG chart or tables", async () => {
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={emptyDoc}
        failure={null}
        refreshMs={60_000}
        symbol="QQQ"
      />
    );
    expect(stateOf(container)).toBe("document");
    expect(
      container.querySelector("[data-flow-heatmap-empty]")?.textContent
    ).toBe(LIQUIDITY_HEATMAP_EMPTY);
    expect(container.querySelector("[data-flow-heatmap-svg]")).toBeNull();
    expect(
      container.querySelectorAll("[data-flow-heatmap-wall-row]")
    ).toHaveLength(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-trade-row]")
    ).toHaveLength(0);
  });

  it("renders full ES streamed heatmap with cells, gaps, mid/BBO lines, trade dots, DOM bars, walls, trades, and interactive keyboard/pointer inspection", async () => {
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={es}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(stateOf(container)).toBe("document");
    expect(
      container.querySelector("[data-flow-heatmap-status]")?.textContent
    ).toBe(depthStatusLine(es));
    expect(
      container.querySelector("[data-flow-heatmap-rule]")?.textContent
    ).toBe(heatmapRuleLine(es));
    expect(
      container.querySelectorAll("[data-flow-heatmap-cell]").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-gap]").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-bbo='bid']").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-bbo='ask']").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-bubble='buy']").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-bubble='sell']").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-bubble='unsigned']").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-dom]").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-wall-row]").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelectorAll("[data-flow-heatmap-trade-row]").length
    ).toBeGreaterThan(0);

    const slider = container.querySelector<HTMLDivElement>(
      "[data-flow-heatmap-interactive]"
    );
    expect(slider).not.toBeNull();
    expect(slider?.getAttribute("role")).toBe("slider");
    const caption = container.querySelector("[data-flow-heatmap-caption]");
    expect(caption?.textContent).toContain(
      "ES Bookmap-style liquidity heatmap"
    );
    expect(slider?.getAttribute("aria-describedby")).toBe(caption?.id);
    expect(slider?.getAttribute("aria-valuetext")).toContain("top wall");

    const inspectText = () =>
      container.querySelector("[data-flow-heatmap-inspect]")?.textContent ?? "";
    const initialInspect = inspectText();
    expect(initialInspect.length).toBeGreaterThan(0);

    // Keyboard scrubbing: Home -> ArrowRight -> End -> ArrowLeft -> ignored key -> Escape
    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Home" })
      );
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe("1");

    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })
      );
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe("2");

    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "End" })
      );
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe(
      String(es.columns.length)
    );

    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" })
      );
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe(
      String(es.columns.length - 1)
    );

    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Tab" })
      );
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe(
      String(es.columns.length - 1)
    );

    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      );
    });
    expect(inspectText()).toBe(initialInspect);

    // Pointer hover measures the SVG rect (honoring scroll offset and min-width on narrow viewports)
    const svg = container.querySelector<SVGSVGElement>(
      "[data-flow-heatmap-svg]"
    );
    expect(svg).not.toBeNull();
    const zeroRectSpy = vi
      .spyOn(svg as SVGSVGElement, "getBoundingClientRect")
      .mockReturnValue({
        bottom: 0,
        height: 0,
        left: 0,
        right: 0,
        toJSON: () => ({}),
        top: 0,
        width: 0,
        x: 0,
        y: 0,
      });
    await act(async () => {
      svg?.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 200 })
      );
    });
    zeroRectSpy.mockReturnValue({
      bottom: 340,
      height: 340,
      left: -80,
      right: 840,
      toJSON: () => ({}),
      top: 0,
      width: 920,
      x: -80,
      y: 0,
    });
    await act(async () => {
      svg?.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 40 })
      );
    });
    expect(Number(slider?.getAttribute("aria-valuenow"))).toBeLessThan(30);

    await act(async () => {
      slider?.dispatchEvent(
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: null })
      );
    });
    expect(inspectText()).toBe(initialInspect);
  });

  it("handles sampled NQ fixture, isolated mid dots, and empty-columns edge cases safely", async () => {
    const nqContainer = await mount(
      <FlowLiquidityHeatmapPanel
        document={nq}
        failure={null}
        refreshMs={60_000}
        symbol="NQ"
      />
    );
    expect(nqContainer.textContent).toContain("Sampled 1m");

    // Synthetic document with isolated single mid dot, no walls, no trades, and no recorded cols edge
    const isolatedDotDoc: FlowLiquidityHeatmap = {
      ...es,
      columns: [
        {
          bestAsk: 6001.25,
          bestBid: 6001,
          capture: "streamed",
          cells: [{ p: 0, s: 50, side: "bid" }],
          mid: 6001.125,
          state: "recorded",
          t: es.axisStart,
        },
      ],
      currentDom: [],
      priceLevels: [6001],
      priceMax: 6001,
      priceMin: 6001,
      totals: {
        coveragePct: 100,
        largeTrades: 0,
        recordedColumns: 1,
        snapshots: 1,
        totalColumns: 1,
      },
      trades: [],
      walls: [],
    };
    const dotContainer = await mount(
      <FlowLiquidityHeatmapPanel
        document={isolatedDotDoc}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(
      dotContainer.querySelectorAll("[data-flow-heatmap-bbo='bid']")
    ).toHaveLength(1);
    expect(
      dotContainer.querySelectorAll("[data-flow-heatmap-bbo='ask']")
    ).toHaveLength(1);
    expect(
      dotContainer.querySelectorAll("[data-flow-heatmap-wall-row]")
    ).toHaveLength(0);

    // Defensive edge: recordedColumns > 0 with columns=[] (no activeIndex, no crosshair, no inspect strip)
    // Walls-only doc covers TradesTable empty branch; trades-only doc covers WallsTable empty branch
    const wallsOnly = await mount(
      <FlowLiquidityHeatmapPanel
        document={{ ...es, trades: [] }}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(
      wallsOnly.querySelectorAll("[data-flow-heatmap-wall-row]").length
    ).toBeGreaterThan(0);
    expect(
      wallsOnly.querySelectorAll("[data-flow-heatmap-trade-row]")
    ).toHaveLength(0);

    const tradesOnly = await mount(
      <FlowLiquidityHeatmapPanel
        document={{ ...es, walls: [] }}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(
      tradesOnly.querySelectorAll("[data-flow-heatmap-wall-row]")
    ).toHaveLength(0);
    expect(
      tradesOnly.querySelectorAll("[data-flow-heatmap-trade-row]").length
    ).toBeGreaterThan(0);

    // Defensive doc where columns has only no_data (defaultInspectIndex === null) for activeIndex ?? 0
    const noDataColsDoc: FlowLiquidityHeatmap = {
      ...isolatedDotDoc,
      columns: [
        {
          bestAsk: null,
          bestBid: null,
          capture: null,
          cells: [],
          mid: null,
          state: "no_data",
          t: es.axisStart,
        },
      ],
    };
    const noDataSliderContainer = await mount(
      <FlowLiquidityHeatmapPanel
        document={noDataColsDoc}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    await act(async () => {
      noDataSliderContainer
        .querySelector("[data-flow-heatmap-interactive]")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })
        );
    });

    const zeroColsDoc: FlowLiquidityHeatmap = {
      ...isolatedDotDoc,
      columns: [],
    };
    const zeroColsContainer = await mount(
      <FlowLiquidityHeatmapPanel
        document={zeroColsDoc}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    const slider = zeroColsContainer.querySelector<HTMLDivElement>(
      "[data-flow-heatmap-interactive]"
    );
    expect(
      zeroColsContainer.querySelector("[data-flow-heatmap-crosshair]")
    ).toBeNull();
    expect(
      zeroColsContainer.querySelector("[data-flow-heatmap-inspect]")
    ).toBeNull();
    await act(async () => {
      slider?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })
      );
      slider?.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 200 })
      );
    });
  });

  it("switches to persistent levels, changes its settings, and switches back", async () => {
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={es}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    const viewButton = (value: string) =>
      container.querySelector<HTMLButtonElement>(
        `[data-flow-heatmap-view="${value}"]`
      );
    const depthCells = container.querySelectorAll(
      "[data-flow-heatmap-cell]"
    ).length;
    expect(viewButton("depth")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("[data-flow-heatmap-horizon]")).toBeNull();
    expect(
      container.querySelector("[data-flow-heatmap-wall-row]")
    ).not.toBeNull();

    await act(async () => viewButton("persistent")?.click());
    expect(viewButton("persistent")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("Persistence");
    expect(
      container.querySelector("[data-flow-heatmap-legend]")?.textContent
    ).toContain("Hottest");
    expect(
      container.querySelector("[data-flow-heatmap-rule]")?.textContent
    ).toContain("Persistent levels:");
    expect(container.querySelector("[data-flow-heatmap-wall-row]")).toBeNull();
    expect(
      container.querySelector("[data-flow-heatmap-caption]")?.textContent
    ).toContain("ES persistent levels:");
    // The 2 h window is longer than the default 1 h horizon: no note.
    expect(
      container.querySelector("[data-flow-heatmap-horizon-note]")
    ).toBeNull();
    const persistentCells = container.querySelectorAll(
      "[data-flow-heatmap-cell]"
    ).length;
    expect(persistentCells).toBeLessThan(depthCells);
    expect(persistentCells).toBeGreaterThan(0);
    expect(container.querySelector("select")).toBeNull();
    const combobox = (name: string) =>
      container.querySelector<HTMLButtonElement>(`[data-flow-heatmap-${name}]`);
    const choose = (name: string, value: string) =>
      chooseTerminalSelect(container, `[data-flow-heatmap-${name}]`, value);
    // The fixture's price swings flip sides often: a 30 min horizon shows levels in its last column.
    await choose("horizon", "30");
    expect(
      container.querySelectorAll("[data-flow-heatmap-persistent-row]").length
    ).toBeGreaterThan(0);
    expect(
      container.querySelector("[data-flow-heatmap-levels-note]")?.textContent
    ).toContain("in the newest recorded column");
    expect(
      container.querySelector("[data-flow-heatmap-inspect-persistent]")
        ?.textContent
    ).toContain("Hottest level");
    expect(
      container
        .querySelector("[data-flow-heatmap-interactive]")
        ?.getAttribute("aria-valuetext")
    ).toContain("hottest level");

    await choose("horizon", "360");
    expect(combobox("horizon")?.getAttribute("data-value")).toBe("360");
    expect(
      container.querySelector("[data-flow-heatmap-horizon-note]")?.textContent
    ).toContain("shorter than the 6h horizon");
    await choose("bin", "0");
    expect(combobox("bin")?.getAttribute("data-value")).toBe("0");
    expect(
      container.querySelector("[data-flow-heatmap-rule]")?.textContent
    ).toContain("0.25 price bins");
    await choose("threshold", "2");
    expect(combobox("threshold")?.getAttribute("data-value")).toBe("2");
    expect(
      container.querySelector("[data-flow-heatmap-rule]")?.textContent
    ).toContain("more than 2× the average bin size");

    await act(async () => viewButton("depth")?.click());
    expect(container.querySelectorAll("[data-flow-heatmap-cell]").length).toBe(
      depthCells
    );
    expect(container.querySelector("[data-flow-heatmap-horizon]")).toBeNull();
  });

  it("shows no persistent table when no bin is above the threshold and keeps print rows", async () => {
    const flat: FlowLiquidityHeatmap = {
      ...es,
      columns: es.columns.map((column) => ({
        ...column,
        // One cell per column: one bin is its own average, so none is above it.
        cells: column.cells.slice(0, 1),
      })),
    };
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={flat}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[data-flow-heatmap-view="persistent"]'
        )
        ?.click()
    );
    expect(container.querySelectorAll("[data-flow-heatmap-cell]").length).toBe(
      0
    );
    expect(
      container.querySelector("[data-flow-heatmap-persistent-row]")
    ).toBeNull();
    expect(
      container.querySelector("[data-flow-heatmap-levels-note]")?.textContent
    ).toContain("No price bin is above the threshold");
    expect(
      container.querySelector("[data-flow-heatmap-trade-row]")
    ).not.toBeNull();
    const noTrades = await mount(
      <FlowLiquidityHeatmapPanel
        document={{ ...flat, icebergs: [], trades: [] }}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    await act(async () =>
      noTrades
        .querySelector<HTMLButtonElement>(
          '[data-flow-heatmap-view="persistent"]'
        )
        ?.click()
    );
    expect(noTrades.querySelector("table")).toBeNull();
  });

  it("keeps the view switch when a refresh brings an empty window", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    const render = (doc: FlowLiquidityHeatmap) =>
      act(async () =>
        root.render(
          <FlowLiquidityHeatmapPanel
            document={doc}
            failure={null}
            refreshMs={60_000}
            symbol="ES"
          />
        )
      );
    const button = (value: string) =>
      container.querySelector<HTMLButtonElement>(
        `[data-flow-heatmap-view="${value}"]`
      );
    await render(es);
    await act(async () => button("persistent")?.click());
    await render(emptyDoc);
    expect(container.querySelector("[data-flow-heatmap-empty]")).not.toBeNull();
    expect(button("persistent")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("[data-flow-heatmap-bin]")).not.toBeNull();
    expect(
      container.querySelector("[data-flow-heatmap-horizon-note]")
    ).toBeNull();
    expect(
      container.querySelector("[data-flow-heatmap-levels-note]")
    ).toBeNull();
    await act(async () => button("depth")?.click());
    expect(button("depth")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("toggles heatmap visibility, changes bubble size scale, and switches colour palettes", async () => {
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={es}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(container.querySelector("select")).toBeNull();
    const toggle = container.querySelector<HTMLButtonElement>(
      "[data-flow-heatmap-visibility]"
    );
    expect(toggle?.textContent).toBe("Heatmap: On");
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    const initialCells = container.querySelectorAll(
      "[data-flow-heatmap-cell]"
    ).length;
    expect(initialCells).toBeGreaterThan(0);
    const initialBubbles = container.querySelectorAll(
      "[data-flow-heatmap-bubble]"
    ).length;
    expect(initialBubbles).toBeGreaterThan(0);

    // Toggle heatmap off: cells hide, BBO step lines & bubbles stay visible
    await act(async () => {
      toggle?.click();
    });
    expect(toggle?.textContent).toBe("Heatmap: Off");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelectorAll("[data-flow-heatmap-cell]")).toHaveLength(
      0
    );
    expect(
      container.querySelectorAll("[data-flow-heatmap-bubble]").length
    ).toBe(initialBubbles);

    // Toggle heatmap back on
    await act(async () => {
      toggle?.click();
    });
    expect(container.querySelectorAll("[data-flow-heatmap-cell]").length).toBe(
      initialCells
    );

    // Change bubble size -> Large then Hidden
    const firstRadius = () =>
      Number(
        container
          .querySelector("[data-flow-heatmap-bubble]")
          ?.getAttribute("r") ?? "0"
      );
    const standardR = firstRadius();
    await chooseTerminalSelect(
      container,
      "[data-flow-heatmap-bubble-size]",
      "large"
    );
    expect(firstRadius()).toBeGreaterThan(standardR);

    await chooseTerminalSelect(
      container,
      "[data-flow-heatmap-bubble-size]",
      "hidden"
    );
    expect(
      container.querySelectorAll("[data-flow-heatmap-bubble]")
    ).toHaveLength(0);

    // Switch colour palette -> colorblind
    await chooseTerminalSelect(
      container,
      "[data-flow-heatmap-palette]",
      "colorblind"
    );
    expect(
      container
        .querySelector("[data-flow-heatmap-bbo='bid']")
        ?.getAttribute("stroke")
    ).toBe("var(--vx-viz-cyan)");
  });

  it("toggles inferred iceberg bands and renders active/exhausted iceberg rows", async () => {
    const exhaustedAsk = {
      detectionMethod: "l2_tape_inferred" as const,
      displayedSize: 0,
      estimatedRemaining: 0,
      exhaustionProb: 1,
      filledVolume: 110,
      firstSeenAt: es.axisStart,
      lambdaRate: 0,
      lastSeenAt: es.axisEnd,
      medianDisplayedSize: 10,
      ofi: 0,
      price: es.priceMax!,
      refillCount: 5,
      refillRate: 0,
      side: "ask" as const,
      status: "exhausted" as const,
      survivalModel: "lognormal_prior" as const,
      tickIndex: Math.round(es.priceMax! / 0.25),
      tradedToDisplayedRatio: 11,
      zone: "exhausted" as const,
    };
    const docWithIcebergs: FlowLiquidityHeatmap = {
      ...es,
      icebergs: [...es.icebergs, exhaustedAsk],
    };
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={docWithIcebergs}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(
      container.querySelectorAll("[data-flow-heatmap-iceberg]").length
    ).toBeGreaterThanOrEqual(2);
    expect(container.textContent).toContain("RAN OUT");
    expect(
      container.querySelectorAll("[data-flow-heatmap-iceberg-row]").length
    ).toBeGreaterThanOrEqual(2);

    const toggle = container.querySelector<HTMLButtonElement>(
      "[data-flow-heatmap-icebergs-toggle]"
    );
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      toggle?.click();
    });
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(
      container.querySelectorAll("[data-flow-heatmap-iceberg]")
    ).toHaveLength(0);
    await act(async () => {
      toggle?.click();
    });
    expect(
      container.querySelectorAll("[data-flow-heatmap-iceberg]").length
    ).toBeGreaterThanOrEqual(2);
  });

  it("marks failed breaks on NQ, lists the session, shows the verdict, and hides on request", async () => {
    const hour = labFlowLiquidityHeatmap("NQ", 60);
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={hour}
        failedBreaks={{ document: labFlowFailedBreaks(), failure: null }}
        failure={null}
        refreshMs={60_000}
        symbol="NQ"
      />
    );
    const marks = [...container.querySelectorAll("[data-flow-failed-break]")];
    expect(
      marks.map((mark) => mark.getAttribute("data-flow-failed-break"))
    ).toEqual(["down", "up"]);
    const fills = marks.map((mark) =>
      mark.querySelector("polygon")?.getAttribute("fill")
    );
    expect(fills).toEqual(["var(--vx-viz-bear)", "var(--vx-viz-canvas)"]);
    expect(
      container.querySelectorAll("[data-flow-failed-breaks-row]")
    ).toHaveLength(3);
    expect(
      container.querySelector("[data-flow-failed-breaks-verdict]")?.textContent
    ).toContain("Study result:");
    expect(
      container.querySelector("[data-flow-failed-breaks-status]")?.textContent
    ).toContain("Session 2026-10-30");

    const toggle = container.querySelector<HTMLButtonElement>(
      "[data-flow-heatmap-failed-breaks-toggle]"
    );
    expect(toggle?.textContent).toBe("Failed breaks: On");
    await act(async () => toggle?.click());
    expect(toggle?.textContent).toBe("Failed breaks: Off");
    expect(container.querySelector("[data-flow-failed-break]")).toBeNull();
    expect(container.querySelector("[data-flow-failed-breaks]")).toBeNull();
  });

  it("draws a mark without its line when the level is off the chart, and reports a failed read", async () => {
    const breaks = labFlowFailedBreaks();
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={labFlowLiquidityHeatmap("NQ", 60)}
        failedBreaks={{
          document: {
            ...breaks,
            signals: breaks.signals
              .slice(1, 2)
              .map((signal) => ({ ...signal, level: 1 })),
          },
          failure,
        }}
        failure={null}
        refreshMs={60_000}
        symbol="NQ"
      />
    );
    expect(
      container.querySelectorAll("[data-flow-failed-break] line")
    ).toHaveLength(0);
    expect(
      container.querySelector("[data-flow-failed-breaks-error]")?.textContent
    ).toBe(
      "Failed breaks not loaded: SERVICE_UNAVAILABLE: history timeout · retrying every 60 s"
    );
  });

  it("shows only the verdict and the error while no failed-break document is loaded", async () => {
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={nq}
        failedBreaks={{ document: null, failure }}
        failure={null}
        refreshMs={60_000}
        symbol="NQ"
      />
    );
    const section = container.querySelector("[data-flow-failed-breaks]");
    expect(section?.getAttribute("data-flow-failed-breaks")).toBe("loading");
    expect(section?.querySelector("table")).toBeNull();
    expect(
      section?.querySelector("[data-flow-failed-breaks-status]")
    ).toBeNull();
  });

  it("has no failed-break toggle for a symbol without the rule", async () => {
    const container = await mount(
      <FlowLiquidityHeatmapPanel
        document={es}
        failure={null}
        refreshMs={60_000}
        symbol="ES"
      />
    );
    expect(
      container.querySelector("[data-flow-heatmap-failed-breaks-toggle]")
    ).toBeNull();
  });
});
