// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import DayTradingError from "./error.tsx";
import DayTradingLoading from "./loading.tsx";
import DayTradingPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/day-trading",
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock(
  "../../../components/portal/day-trading/day-trading-workspace.tsx",
  () => ({
    DayTradingWorkspace: () => <div data-workspace="day-trading" />,
  })
);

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

const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

describe("day-trading route files", () => {
  it("renders the DayTradingWorkspace and exports page metadata", async () => {
    const container = await render(<DayTradingPage />);
    expect(metadata).toEqual({ title: "Day trading" });
    expect(
      container.querySelector('[data-workspace="day-trading"]')
    ).not.toBeNull();
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<DayTradingLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading day trading"
    );
  });

  it("renders a retry action on error", async () => {
    const reset = vi.fn();
    const container = await render(<DayTradingError reset={reset} />);
    await act(async () => container.querySelector("button")?.click());
    expect(reset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toMatch(
      /Day trading failed to render at \d{2}:\d{2} UTC/
    );
  });
});
