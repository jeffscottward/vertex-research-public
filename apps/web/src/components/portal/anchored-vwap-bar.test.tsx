// @vitest-environment jsdom

import type { OpenbbShortsOutput } from "@darkfactory/api";
import { act, type ReactElement } from "react";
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

import type { AnchoredVwapBar as Bar } from "../../features/charts/anchored-vwap.ts";
import { AnchoredVwapBar } from "./anchored-vwap-bar.tsx";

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

const mount = async (element: ReactElement): Promise<HTMLDivElement> => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
  });
  return container;
};

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  document.body.innerHTML = "";
});

const sampleBars: Bar[] = [
  {
    close: 100,
    high: 104,
    low: 96,
    timestamp: Date.parse("2026-03-02T21:00:00Z"),
    volume: 100,
  },
  {
    close: 98,
    high: 100,
    low: 96,
    timestamp: Date.parse("2026-03-03T21:00:00Z"),
    volume: 100,
  },
  {
    close: 105,
    high: 106,
    low: 99,
    timestamp: Date.parse("2026-03-04T21:00:00Z"),
    volume: 100,
  },
];

const shortsData: OpenbbShortsOutput = {
  from: "2025-11-01",
  ftd: [],
  otcWeekly: [],
  shortInterest: [
    {
      avgDailyVolume: 2_000_000,
      daysToCover: 4.5,
      previousShortInterest: 9_000_000,
      settlementDate: "2026-02-28",
      shortInterest: 10_000_000,
      symbol: "BYND",
    },
  ],
  shortVolume: [],
  symbol: "BYND",
};

describe("AnchoredVwapBar", () => {
  it("renders YTD AVWAP reclaim, FINRA short interest, partial-year disclosure, and mode switching", async () => {
    const onMode = vi.fn();
    const onCustomDate = vi.fn();
    const container = await mount(
      <AnchoredVwapBar
        bars={sampleBars}
        customDate="2026-03-03"
        mode="ytd"
        onCustomDate={onCustomDate}
        onMode={onMode}
        priceDigits={2}
        shortsState={{ data: shortsData, type: "ready" }}
        symbol="BYND"
      />
    );
    expect(
      container.querySelector("[data-avwap-badge]")?.textContent
    ).toContain("Reclaimed AVWAP");
    expect(container.querySelector("[data-avwap-value]")?.textContent).toBe(
      "$100.44"
    );
    expect(
      container.querySelector("[data-avwap-finra]")?.textContent
    ).toContain("10.00M shs (4.50d DTC)");
    expect(
      container.querySelector("[data-avwap-partial-year]")?.textContent
    ).toContain("partial YTD");
    const disclosure = container.querySelector("[data-avwap-finra-disclosure]");
    expect(disclosure?.textContent).toContain("bi-monthly");
    expect(disclosure?.className).not.toContain("sr-only");
    expect(container.querySelector("[data-avwap-overlay-note]")).toBeNull();
    expect(container.querySelector("[data-avwap-custom-date]")).toBeNull();

    const trigger = container.querySelector<HTMLButtonElement>("button");
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });
    const option = container.querySelector<HTMLElement>(
      '[data-option-value="custom"]'
    );
    expect(option).not.toBeNull();
    await act(async () => {
      option?.click();
    });
    expect(onMode).toHaveBeenCalledWith("custom");
  });

  it("renders custom date input, overlay note, and non-equity FINRA message", async () => {
    const onCustomDate = vi.fn();
    const container = await mount(
      <AnchoredVwapBar
        bars={sampleBars}
        customDate="2026-03-03"
        mode="custom"
        onCustomDate={onCustomDate}
        onMode={vi.fn()}
        priceDigits={2}
        shortsState={{ type: "non-equity" }}
        symbol="ES"
      />
    );
    expect(
      container.querySelector("[data-avwap-overlay-note]")?.textContent
    ).toContain("YTD AVWAP");
    expect(
      container.querySelector("[data-avwap-finra]")?.textContent
    ).toContain("not applicable (non-equity)");
    expect(container.querySelector("[data-avwap-partial-year]")).toBeNull();
    expect(container.querySelector("[data-avwap-finra-disclosure]")).toBeNull();

    const input = container.querySelector(
      "[data-avwap-custom-date]"
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set;
    await act(async () => {
      setter?.call(input, "2026-03-04");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onCustomDate).toHaveBeenCalledWith("2026-03-04");
  });
});
