// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ChartVolumeBubble,
  CrosshairDetail,
  FootprintOverlayModel,
  VolumeBubblesConfig,
  VolumeBubblesModel,
} from "./types.ts";
import {
  FootprintStatusBar,
  orderflowDataWindowRows,
  VolumeBubblesBar,
  VolumeBubbleTooltip,
} from "./volume-bubbles-bar.tsx";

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

const SAMPLE_BUBBLE: ChartVolumeBubble = {
  barIndex: 4,
  buyVolume: 900,
  delta: 600,
  id: "bar-4",
  price: 512.25,
  sellVolume: 300,
  side: "buy",
  sizeMultiple: 2.4,
  source: "ohlcv",
  timestamp: 1_700_000_240_000,
  unsignedVolume: 0,
  volume: 1200,
};

const SAMPLE_MODEL: VolumeBubblesModel = {
  bubbles: [SAMPLE_BUBBLE],
  ohlcvP95Volume: 1500,
  p95Volume: 1500,
  referenceVolume: 500,
  source: "ohlcv",
  tickP95Volume: 0,
  totalCount: 10,
  visibleCount: 4,
};

const mountNode = async (element: React.ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return { container, root };
};

const selectOption = async (
  container: HTMLElement,
  triggerAttr: string,
  optionLabel: string
) => {
  const trigger = container.querySelector<HTMLButtonElement>(
    `[${triggerAttr}]`
  );
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.click());
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((item) => item.textContent?.trim() === optionLabel);
  expect(option).not.toBeNull();
  await act(async () => option?.click());
};

describe("VolumeBubblesBar", () => {
  it("renders nothing when disabled", async () => {
    const config: VolumeBubblesConfig = {
      enabled: false,
      minMultiple: 1.5,
      opacity: 0.75,
      side: "all",
    };
    const { container } = await mountNode(
      <VolumeBubblesBar
        config={config}
        hasVolume
        model={SAMPLE_MODEL}
        onChange={vi.fn()}
      />
    );
    expect(
      container.querySelector("[data-volume-bubbles-controls]")
    ).toBeNull();
  });

  it("updates threshold, opacity, side, and handles Load IBKR ticks + error/empty states", async () => {
    const onChange = vi.fn();
    const onLoadTicks = vi.fn();
    const config: VolumeBubblesConfig = {
      enabled: true,
      minMultiple: 1.5,
      opacity: 0.75,
      side: "all",
    };
    const { container, root } = await mountNode(
      <VolumeBubblesBar
        config={config}
        hasVolume
        model={SAMPLE_MODEL}
        onChange={onChange}
        onLoadTicks={onLoadTicks}
        ticksError="IBKR pacing limit"
      />
    );

    expect(
      container.querySelector("[data-bubble-source]")?.textContent
    ).toContain("OHLCV est. · 4/10");
    expect(container.querySelector("[data-ticks-error]")?.textContent).toBe(
      "IBKR pacing limit"
    );

    await selectOption(container, "data-bubble-threshold", "≥ 2×");
    expect(onChange).toHaveBeenCalledWith({ ...config, minMultiple: 2 });

    await selectOption(container, "data-bubble-opacity", "55%");
    expect(onChange).toHaveBeenCalledWith({ ...config, opacity: 0.55 });

    await selectOption(container, "data-bubble-side", "Buy only");
    expect(onChange).toHaveBeenCalledWith({ ...config, side: "buy" });

    const loadBtn = container.querySelector<HTMLButtonElement>(
      "[data-load-ibkr-ticks]"
    );
    await act(async () => loadBtn?.click());
    expect(onLoadTicks).toHaveBeenCalledTimes(1);

    // Loading state + no-volume state
    await act(async () =>
      root.render(
        <VolumeBubblesBar
          config={config}
          hasVolume
          model={SAMPLE_MODEL}
          onChange={onChange}
          onLoadTicks={onLoadTicks}
          ticksLoading
        />
      )
    );
    expect(
      container.querySelector<HTMLButtonElement>("[data-load-ibkr-ticks]")
        ?.textContent
    ).toBe("Loading IBKR ticks…");

    await act(async () =>
      root.render(
        <VolumeBubblesBar
          config={config}
          hasVolume={false}
          model={null}
          onChange={onChange}
        />
      )
    );
    expect(
      container.querySelector("[data-bubble-empty]")?.textContent
    ).toContain("No volume data");
  });
});

describe("VolumeBubbleTooltip", () => {
  it("renders null when inactive, and renders buy/sell/neutral tooltips with edge flipping", async () => {
    const detail: CrosshairDetail = {
      dataIndex: 4,
      paneHeight: 400,
      paneWidth: 600,
      price: 512.25,
      timestamp: 1_700_000_240_000,
      x: 100,
      y: 100,
    };
    const { container, root } = await mountNode(
      <VolumeBubbleTooltip bubble={null} detail={detail} pricePrecision={2} />
    );
    expect(container.querySelector("[data-volume-bubble-tooltip]")).toBeNull();

    // Buy bubble (normal placement)
    await act(async () =>
      root.render(
        <VolumeBubbleTooltip
          bubble={SAMPLE_BUBBLE}
          detail={detail}
          pricePrecision={2}
        />
      )
    );
    const tip = container.querySelector<HTMLElement>(
      "[data-volume-bubble-tooltip]"
    );
    expect(tip?.textContent).toContain("▲ Aggressive Buy");
    expect(tip?.textContent).toContain("512.25");
    expect(tip?.textContent).toContain("OHLCV est.");

    // Sell bubble near right/bottom edge (flips left and above) + tick-signed
    const edgeDetail: CrosshairDetail = {
      ...detail,
      x: 560,
      y: 360,
    };
    await act(async () =>
      root.render(
        <VolumeBubbleTooltip
          bubble={{
            ...SAMPLE_BUBBLE,
            delta: -400,
            side: "sell",
            source: "ticks",
          }}
          detail={edgeDetail}
          pricePrecision={2}
        />
      )
    );
    const flipped = container.querySelector<HTMLElement>(
      "[data-volume-bubble-tooltip]"
    );
    expect(flipped?.textContent).toContain("▼ Aggressive Sell");
    expect(flipped?.textContent).toContain("Tick-signed");
    expect(Number.parseInt(flipped?.style.left ?? "0", 10)).toBeLessThan(
      edgeDetail.x
    );
    expect(Number.parseInt(flipped?.style.top ?? "0", 10)).toBeLessThan(
      edgeDetail.y
    );

    // Neutral bubble with unsignedVolume > 0 and midnight UTC timestamp (date-only formatting)
    await act(async () =>
      root.render(
        <VolumeBubbleTooltip
          bubble={{
            ...SAMPLE_BUBBLE,
            delta: 0,
            side: "neutral",
            timestamp: Date.parse("2026-10-30T00:00:00Z"),
            unsignedVolume: 42,
          }}
          detail={detail}
          pricePrecision={2}
        />
      )
    );
    expect(container.textContent).toContain("● Balanced");
    expect(container.textContent).toContain("Unsigned");
    expect(container.textContent).toContain("2026-10-30 UTC");
  });
});

describe("FootprintStatusBar & orderflowDataWindowRows", () => {
  const sampleFootprint: FootprintOverlayModel = {
    bars: [
      {
        barIndex: 4,
        buyVolume: 700,
        close: 512.5,
        delta: 400,
        high: 513,
        levels: [
          {
            buy: 700,
            delta: 400,
            imbalance: "buy",
            isPoc: true,
            price: 512,
            sell: 300,
            stackedImbalance: "buy",
            unsigned: 0,
            volume: 1000,
          },
        ],
        low: 511,
        open: 511.5,
        poc: 512,
        sellVolume: 300,
        source: "ticks",
        stackedImbalanceCount: 2,
        timestamp: 1_700_000_240_000,
        unsignedVolume: 0,
        volume: 1000,
      },
      {
        barIndex: 5,
        buyVolume: 200,
        close: 511,
        delta: -100,
        high: 512,
        levels: [
          {
            buy: 200,
            delta: -100,
            imbalance: null,
            isPoc: false,
            price: 511,
            sell: 300,
            stackedImbalance: null,
            unsigned: 0,
            volume: 500,
          },
        ],
        low: 510,
        open: 512,
        poc: null,
        sellVolume: 300,
        source: "ohlcv",
        stackedImbalanceCount: 0,
        timestamp: 1_700_000_300_000,
        unsignedVolume: 0,
        volume: 500,
      },
    ],
    maxLevelVolume: 1000,
    ohlcvBarCount: 1,
    ohlcvMaxLevelVolume: 500,
    priceStep: 1,
    sessionProfile: {
      bins: [],
      maxVolume: 1000,
      poc: 512,
      vah: 513,
      val: 511,
    },
    source: "mixed",
    suppressSessionGuides: false,
    tickBarCount: 1,
    tickMaxLevelVolume: 1000,
  };

  it("renders FootprintStatusBar for ready, no-POC, loading, error, and no-volume states", async () => {
    const onLoadTicks = vi.fn();
    const { container, root } = await mountNode(
      <FootprintStatusBar
        hasVolume
        model={sampleFootprint}
        onLoadTicks={onLoadTicks}
        pricePrecision={2}
        ticksError="Ticks unavailable"
      />
    );
    expect(
      container.querySelector("[data-footprint-source]")?.textContent
    ).toContain("Session POC 512.00");
    expect(container.querySelector("[data-ticks-error]")?.textContent).toBe(
      "Ticks unavailable"
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>("[data-load-ibkr-ticks]")
        ?.click()
    );
    expect(onLoadTicks).toHaveBeenCalledTimes(1);

    await act(async () =>
      root.render(
        <FootprintStatusBar
          hasVolume
          model={{
            ...sampleFootprint,
            sessionProfile: { ...sampleFootprint.sessionProfile, poc: null },
          }}
          onLoadTicks={onLoadTicks}
          pricePrecision={2}
          ticksLoading
        />
      )
    );
    expect(container.querySelector("[data-load-ibkr-ticks]")?.textContent).toBe(
      "Loading IBKR ticks…"
    );

    await act(async () =>
      root.render(
        <FootprintStatusBar hasVolume={false} model={null} pricePrecision={2} />
      )
    );
    expect(
      container.querySelector("[data-footprint-empty]")?.textContent
    ).toContain("No volume data");
  });

  it("builds Data Window rows for footprint bars, session VP, and hovered/active bubbles", () => {
    const rows = orderflowDataWindowRows(
      sampleFootprint,
      4,
      SAMPLE_BUBBLE,
      SAMPLE_MODEL,
      2
    );
    expect(rows.some((r) => r.label === "Footprint source")).toBe(true);
    expect(
      rows.some((r) => r.label === "Stacked imbalances" && r.value === "2")
    ).toBe(true);
    expect(
      rows.some(
        (r) => r.label === "Session VP" && r.value.includes("VA 511.00–513.00")
      )
    ).toBe(true);
    expect(
      rows.some((r) => r.label === "Volume bubble" && r.value.includes("Buy"))
    ).toBe(true);

    // Negative delta, null POC, POC-only session VP, and fallback to active-bar bubble (sell/neutral/ticks)
    const sellRows = orderflowDataWindowRows(
      {
        ...sampleFootprint,
        sessionProfile: {
          ...sampleFootprint.sessionProfile,
          vah: null,
          val: null,
        },
      },
      5,
      null,
      {
        ...SAMPLE_MODEL,
        bubbles: [
          {
            ...SAMPLE_BUBBLE,
            barIndex: 5,
            delta: -50,
            side: "sell",
            source: "ticks",
          },
        ],
      },
      2
    );
    expect(
      sellRows.some(
        (r) => r.label === "Bar POC" && r.value === "no volume at bar levels"
      )
    ).toBe(true);
    expect(
      sellRows.some((r) => r.label === "Session VP" && r.value === "POC 512.00")
    ).toBe(true);
    expect(
      sellRows.some(
        (r) =>
          r.label === "Volume bubble" &&
          r.value.includes("Sell") &&
          r.value.includes("Tick-signed")
      )
    ).toBe(true);

    // Neutral bubble + missing bar + footprint with null session POC
    const neutralRows = orderflowDataWindowRows(
      {
        ...sampleFootprint,
        sessionProfile: { ...sampleFootprint.sessionProfile, poc: null },
      },
      99,
      { ...SAMPLE_BUBBLE, delta: 0, side: "neutral" },
      null,
      2
    );
    expect(neutralRows).toHaveLength(2);
    expect(neutralRows[1]?.value).toContain("Balanced");
  });
});
