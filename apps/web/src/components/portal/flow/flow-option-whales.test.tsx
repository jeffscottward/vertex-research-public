// @vitest-environment jsdom
import type { FlowOptionWhales } from "@darkfactory/api";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { FlowOptionWhalesView } from "./flow-option-whales.tsx";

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
  const show = async (next: ReactElement) => {
    await act(async () => root.render(next));
  };
  await show(element);
  return { container, show };
};

const response = (
  ticker: FlowOptionWhales["ticker"],
  strikes: readonly number[]
): FlowOptionWhales => ({
  asOf: "2026-12-14T15:00:00.000Z",
  fromDay: "2026-12-01",
  incompleteDays: ticker === "SPY" ? ["2026-12-10"] : [],
  rulesVersion: "flow-whale-rules.v1",
  schemaVersion: "flow-option-whales.v1",
  ticker,
  truncated: false,
  whales: strikes.map((strike) => ({
    contract: `${ticker} 2027-06-18 ${strike}C`,
    dte: 190,
    early: strike !== 710,
    expiry: "2027-06-18",
    nextDay: {
      day: "2026-12-11",
      keptShare: 0.4,
      openInterest: 9000,
      source: "prints",
      state: "partly_open",
    },
    openInterest: 5000,
    otherPremium: 0,
    right: "call",
    sentiment: "bullish",
    strike,
    sweepPremium: 2_000_000,
    sweepSize: 10_000,
    sweeps: 2,
    tradeDay: "2026-12-10",
  })),
  withinOpenInterest: 3,
});

describe("FlowOptionWhalesView", () => {
  it("shows the caution, one row per contract and its next-day result", async () => {
    const loadWhales = vi.fn(async () => response("SPY", [700, 710]));
    const { container } = await mount(
      <FlowOptionWhalesView loadWhales={loadWhales} refresh={0} ticker="SPY" />
    );
    expect(loadWhales).toHaveBeenCalledWith({ ticker: "SPY" });
    expect(container.textContent).toContain("no trade advice");
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("SPY 2027-06-18 700C");
    expect(rows[0]?.textContent).toContain("Partly open");
    expect(rows[0]?.textContent).toContain("5,000 → 9,000, 40% left");
    expect(rows[0]?.textContent).toContain("can lose before it gains");
    expect(rows[1]?.textContent).not.toContain("can lose before it gains");
    expect(container.textContent).toContain("3 more with enough premium");
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Dec 10"
    );
  });

  it("explains an empty list and reads again on a new ticker or refresh", async () => {
    const loadWhales = vi.fn(async ({ ticker }: { ticker?: unknown } = {}) =>
      response(ticker === "SPX" ? "SPX" : "SPY", [])
    );
    const { container, show } = await mount(
      <FlowOptionWhalesView loadWhales={loadWhales} refresh={0} ticker="SPY" />
    );
    expect(container.textContent).toContain("No SPY contract met");
    expect(container.textContent).toContain("3 more with enough premium");
    await show(
      <FlowOptionWhalesView loadWhales={loadWhales} refresh={0} ticker="SPX" />
    );
    expect(container.textContent).toContain("No SPX whales");
    await show(
      <FlowOptionWhalesView loadWhales={loadWhales} refresh={1} ticker="SPX" />
    );
    expect(loadWhales).toHaveBeenCalledTimes(3);
  });

  it("ignores an answer for a ticker that is no longer selected", async () => {
    const answers: Array<{
      reject: (cause: unknown) => void;
      resolve: (value: FlowOptionWhales) => void;
    }> = [];
    const loadWhales = vi.fn(
      () =>
        new Promise<FlowOptionWhales>((resolve, reject) => {
          answers.push({ reject, resolve });
        })
    );
    const { container, show } = await mount(
      <FlowOptionWhalesView loadWhales={loadWhales} refresh={0} ticker="SPY" />
    );
    expect(container.textContent).toContain("Loading whale contracts for SPY");
    await show(
      <FlowOptionWhalesView loadWhales={loadWhales} refresh={0} ticker="QQQ" />
    );
    await show(
      <FlowOptionWhalesView loadWhales={loadWhales} refresh={0} ticker="IWM" />
    );
    await act(async () => {
      answers[0]?.resolve(response("SPY", [700]));
      answers[1]?.reject(new Error("late failure"));
    });
    expect(container.textContent).toContain("Loading whale contracts for IWM");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => answers[2]?.resolve(response("IWM", [250])));
    expect(container.textContent).toContain("IWM 2027-06-18 250C");
  });

  it.each([
    [new Error("down"), "down"],
    ["down", "Could not load the whale contracts."],
  ])("shows a failed read (%s)", async (cause, message) => {
    const { container } = await mount(
      <FlowOptionWhalesView
        loadWhales={vi.fn(async () => await Promise.reject(cause))}
        refresh={0}
        ticker="SPY"
      />
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      message
    );
    expect(container.textContent).not.toContain("Loading");
  });
});
