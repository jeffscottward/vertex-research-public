// @vitest-environment jsdom

import type { Week52ScreenOutput } from "@darkfactory/api";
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

import type { ResearchLensesGateway } from "./research-lenses-client.ts";
import { Week52ScreenPanel } from "./week52-screen-panel.tsx";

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
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  document.body.replaceChildren();
});

const mount = async (element: ReactElement): Promise<HTMLDivElement> => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(element);
  });
  return container;
};

const baseGateway = (
  week52Screen?: ResearchLensesGateway["week52Screen"]
): ResearchLensesGateway => ({
  deepValue: vi.fn(),
  rotationMatrix: vi.fn(),
  score: vi.fn(),
  ...(week52Screen === undefined ? {} : { week52Screen }),
});

const readyOutput: Week52ScreenOutput = {
  asOf: "2026-12-10",
  generatedAt: "2026-12-10T21:00:00Z",
  limit: 50,
  matchedCount: 1,
  maxPctBelowHigh: null,
  minPctAboveLow: 70,
  rows: [
    {
      asOf: "2026-12-10",
      avgVolume20: 1_500_000,
      barCount: 252,
      close: 190,
      high52: 200,
      latestVolume: 2_200_000,
      low52: 100,
      pctAboveLow: 90,
      pctBelowHigh: 5,
      rangePositionPct: 90,
      symbol: "NVDA",
    },
  ],
  skippedShortSeries: 0,
  sortBy: "volume",
  universeSize: 10,
};

const setInputValue = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("Week52ScreenPanel", () => {
  it("loads and renders stored Postgres 1d matches, supports filter/sort/refresh controls, and handles empty results", async () => {
    const week52Screen = vi.fn(async () => readyOutput);
    const container = await mount(
      <Week52ScreenPanel gateway={baseGateway(week52Screen)} />
    );

    expect(week52Screen).toHaveBeenCalledWith({
      limit: 50,
      minPctAboveLow: 70,
      sortBy: "volume",
    });
    expect(container.querySelector("[data-week52-row='NVDA']")).not.toBeNull();
    expect(
      container.querySelector("[data-week52-summary]")?.textContent
    ).toContain("1 of 10 stored Postgres 1d series matched");

    const minInput = container.querySelector<HTMLInputElement>(
      "[data-week52-min-above-low]"
    )!;
    await setInputValue(minInput, "85");
    // Typing must not fire queries until Apply is submitted
    expect(week52Screen).toHaveBeenCalledTimes(1);

    const maxInput = container.querySelector<HTMLInputElement>(
      "[data-week52-max-below-high]"
    )!;
    await setInputValue(maxInput, "10");
    expect(week52Screen).toHaveBeenCalledTimes(1);

    const applyBtn = container.querySelector<HTMLButtonElement>(
      "[data-week52-apply]"
    )!;
    await act(async () => {
      applyBtn.click();
    });
    expect(week52Screen).toHaveBeenCalledTimes(2);
    expect(week52Screen).toHaveBeenLastCalledWith({
      limit: 50,
      maxPctBelowHigh: 10,
      minPctAboveLow: 85,
      sortBy: "volume",
    });

    // Change sort via TerminalSelect
    const selectTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Sort 52-week screen"]'
    )!;
    await act(async () => {
      selectTrigger.click();
    });
    const option = container.querySelector<HTMLElement>(
      '[data-option-value="pctBelowHigh"]'
    )!;
    await act(async () => {
      option.click();
    });
    expect(week52Screen).toHaveBeenLastCalledWith({
      limit: 50,
      maxPctBelowHigh: 10,
      minPctAboveLow: 85,
      sortBy: "pctBelowHigh",
    });

    // Click Refresh with empty response
    week52Screen.mockResolvedValueOnce({
      ...readyOutput,
      matchedCount: 0,
      rows: [],
    });
    const refreshBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Refresh screen")
    )!;
    await act(async () => {
      refreshBtn.click();
    });
    expect(container.querySelector("[data-week52-empty]")).not.toBeNull();
  });

  it("handles missing gateway method, retryable error + retry button, and non-retryable error", async () => {
    const missing = await mount(<Week52ScreenPanel gateway={baseGateway()} />);
    expect(missing.textContent).toContain("not configured");
    expect(
      Array.from(missing.querySelectorAll("button")).some((b) =>
        b.textContent?.includes("Try again")
      )
    ).toBe(false);

    const retryFn = vi
      .fn<NonNullable<ResearchLensesGateway["week52Screen"]>>()
      .mockRejectedValueOnce(new Error("Gateway timed out"))
      .mockResolvedValueOnce(readyOutput);
    const errored = await mount(
      <Week52ScreenPanel gateway={baseGateway(retryFn)} />
    );
    expect(errored.textContent).toContain("Gateway timed out");
    const retryBtn = Array.from(errored.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Try again")
    )!;
    await act(async () => {
      retryBtn.click();
    });
    expect(errored.querySelector("[data-week52-row='NVDA']")).not.toBeNull();

    // Superseded slow request must not overwrite a newer response
    let resolveFirst: ((value: Week52ScreenOutput) => void) | undefined;
    const raceFn = vi
      .fn<NonNullable<ResearchLensesGateway["week52Screen"]>>()
      .mockImplementationOnce(
        () =>
          new Promise<Week52ScreenOutput>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce({
        ...readyOutput,
        rows: [{ ...readyOutput.rows[0]!, symbol: "NEWER" }],
      });
    const raced = await mount(
      <Week52ScreenPanel gateway={baseGateway(raceFn)} />
    );
    // Switch sort immediately to supersede the pending first request
    const sortTrigger = raced.querySelector<HTMLButtonElement>(
      'button[aria-label="Sort 52-week screen"]'
    )!;
    await act(async () => {
      sortTrigger.click();
    });
    const sortOpt = raced.querySelector<HTMLElement>(
      '[data-option-value="pctAboveLow"]'
    )!;
    await act(async () => {
      sortOpt.click();
    });
    expect(raced.querySelector("[data-week52-row='NEWER']")).not.toBeNull();
    await act(async () => {
      resolveFirst?.(readyOutput);
    });
    expect(raced.querySelector("[data-week52-row='NEWER']")).not.toBeNull();
    expect(raced.querySelector("[data-week52-row='NVDA']")).toBeNull();

    // Keep previously loaded rows mounted with "Updating" badge during reload
    let resolveReload: ((value: Week52ScreenOutput) => void) | undefined;
    raceFn.mockImplementationOnce(
      () =>
        new Promise<Week52ScreenOutput>((resolve) => {
          resolveReload = resolve;
        })
    );
    const racedRefresh = Array.from(raced.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Refresh")
    )!;
    await act(async () => {
      racedRefresh.click();
    });
    expect(raced.querySelector("[data-week52-row='NEWER']")).not.toBeNull();
    expect(raced.textContent).toContain("Updating");
    await act(async () => {
      resolveReload?.(readyOutput);
    });
    expect(raced.querySelector("[data-week52-row='NVDA']")).not.toBeNull();
  });
});
