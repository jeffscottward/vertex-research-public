// @vitest-environment jsdom
import type { OpenbbMacroOutput } from "@darkfactory/api";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  QuantLabYieldCurve,
  type YieldCurveGateway,
} from "./quant-lab-yield-curve.tsx";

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

const now = () => new Date("2026-11-28T15:00:00Z");

const point = (
  id: string,
  values: readonly [string, number][]
): OpenbbMacroOutput["series"][number] => ({
  firstDate: values[0]?.[0] ?? "2026-01-01",
  frequency: "daily",
  id,
  lastDate: values.at(-1)?.[0] ?? "2026-01-01",
  name: id,
  pointCount: values.length,
  points: values.map(([date, value]) => ({ date, value })),
  source: "federal_reserve",
  unit: "percent",
  updatedAt: new Date("2026-11-27T12:00:00Z"),
});

const render = async (gateway: YieldCurveGateway) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(<QuantLabYieldCurve gateway={gateway} now={now} />)
  );
  return container;
};

describe("QuantLabYieldCurve", () => {
  it("asks for the Treasury series a year back and draws the curve", async () => {
    const macro = vi.fn<YieldCurveGateway["macro"]>().mockResolvedValue({
      from: "2025-11-13",
      series: [
        point("UST2Y", [
          ["2025-11-20", 4.1],
          ["2026-11-27", 3.9],
        ]),
        point("UST10Y", [["2026-11-27", 4.2]]),
      ],
    });
    const container = await render({ macro });
    expect(macro).toHaveBeenCalledWith(
      "2025-11-13",
      expect.arrayContaining(["UST1M", "UST30Y"])
    );
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(container.textContent).toContain("3.90%");
    expect(container.textContent).toContain("-0.20 pp");
    expect(container.textContent).toContain("No stored point");
    const spreads = container.querySelector(
      '[data-slot="yield-curve-spreads"]'
    )?.textContent;
    expect(spreads).toContain("2s10s +0.30 pp");
    expect(spreads).toContain("3m10y needs 3M and 10Y");
    expect(spreads).not.toContain("inverted");
    expect(
      container.querySelector('svg[aria-label="US Treasury yield curve chart"]')
    ).not.toBeNull();
  });

  it("renders the SVG chart cleanly with a single tenor and two historical year-ago points", async () => {
    const single = await render({
      macro: () =>
        Promise.resolve({
          from: "2025-11-13",
          series: [point("UST10Y", [["2026-11-27", 4.2]])],
        }),
    });
    expect(
      single.querySelector('svg[aria-label="US Treasury yield curve chart"]')
    ).not.toBeNull();

    const both = await render({
      macro: () =>
        Promise.resolve({
          from: "2025-11-13",
          series: [
            point("UST2Y", [
              ["2025-11-20", 4.1],
              ["2026-11-27", 3.9],
            ]),
            point("UST10Y", [
              ["2025-11-20", 4.4],
              ["2026-11-27", 4.3],
            ]),
          ],
        }),
    });
    expect(
      both.querySelectorAll(
        'svg[aria-label="US Treasury yield curve chart"] path'
      )
    ).toHaveLength(2);
  });

  it("marks an inverted curve and displays timing context", async () => {
    const container = await render({
      macro: () =>
        Promise.resolve({
          from: "2025-11-13",
          series: [
            point("UST2Y", [["2026-11-27", 4.5]]),
            point("UST10Y", [["2026-11-27", 4.0]]),
          ],
        }),
    });
    expect(container.textContent).toContain("inverted");
    const timing = container.querySelector(
      '[data-slot="yield-curve-timing"]'
    )?.textContent;
    expect(timing).toContain("2s10s: inverted since at least 2026-11-27");
    expect(timing).toContain("Un-inversion timing context");
  });

  it("displays recent un-inversion timing context", async () => {
    const container = await render({
      macro: () =>
        Promise.resolve({
          from: "2025-11-13",
          series: [
            point("UST2Y", [
              ["2026-09-01", 4.2],
              ["2026-09-02", 4.2],
              ["2026-09-03", 4.2],
              ["2026-09-04", 4.2],
              ["2026-09-05", 4.2],
              ["2026-09-08", 3.9],
              ["2026-11-27", 3.9],
            ]),
            point("UST10Y", [
              ["2026-09-01", 3.8],
              ["2026-09-02", 3.8],
              ["2026-09-03", 3.8],
              ["2026-09-04", 3.8],
              ["2026-09-05", 3.8],
              ["2026-09-08", 4.2],
              ["2026-11-20", 4.2],
              ["2026-11-27", 4.2],
            ]),
            point("UST3M", [
              ["2026-11-20", 3.8],
              ["2026-11-27", 4.4],
            ]),
          ],
        }),
    });
    const timing = container.querySelector(
      '[data-slot="yield-curve-timing"]'
    )?.textContent;
    expect(timing).toContain("2s10s: un-inverted on 2026-09-08");
    expect(timing).toContain("3m10y: inverted since 2026-11-27 (0d)");
  });

  it("says when nothing is stored yet", async () => {
    const container = await render({
      macro: () => Promise.resolve({ from: "2025-11-13", series: [] }),
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "No Treasury series is stored yet"
    );
    expect(container.querySelector("table")).toBeNull();
  });

  it("shows loading, then an error when the read fails", async () => {
    let fail: (reason: Error) => void = () => undefined;
    const container = await render({
      macro: () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    });
    expect(container.textContent).toContain("Loading Treasury yields");
    await act(async () => fail(new Error("forbidden")));
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "could not be read"
    );
  });

  it("ignores a reply that lands after unmount", async () => {
    let succeed: (value: OpenbbMacroOutput) => void = () => undefined;
    let fail: (reason: Error) => void = () => undefined;
    const pending = (): Promise<OpenbbMacroOutput> =>
      new Promise((resolve, reject) => {
        succeed = resolve;
        fail = reject;
      });
    await render({ macro: pending });
    const okLater = succeed;
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => okLater({ from: "2025-11-13", series: [] }));
    await render({ macro: pending });
    const failLater = fail;
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    await act(async () => failLater(new Error("late")));
    expect(document.body.textContent).toBe("");
  });
});
