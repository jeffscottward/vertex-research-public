// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import FlowError from "./error.tsx";
import FlowLoading from "./loading.tsx";
import FlowPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../../../components/portal/flow/flow-option-tape-panel.tsx", () => ({
  FlowOptionTapePanel: () => <div data-panel="option-tape" />,
}));

vi.mock("../../../components/portal/flow/flow-workspace.tsx", () => ({
  FlowWorkspace: () => <div data-workspace="flow" />,
}));
vi.mock("../../../features/openbb/openbb-panels.tsx", () => ({
  OpenbbShortsPanel: (props: { symbol?: string }) => (
    <div data-openbb="shorts" data-symbol={props.symbol} />
  ),
}));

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

describe("flow route files", () => {
  it("renders the page header and workspace", async () => {
    const container = await render(<FlowPage />);
    expect(metadata).toEqual({ title: "Flow" });
    expect(container.querySelector("h1")?.textContent).toBe("Flow");
    expect(container.querySelector("[data-workspace]")).not.toBeNull();
    expect(
      container.querySelector('[data-panel="option-tape"]')
    ).not.toBeNull();
    expect(
      container
        .querySelector('[data-openbb="shorts"]')
        ?.getAttribute("data-symbol")
    ).toBe("SPY");
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<FlowLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading flow"
    );
  });

  it("renders a retry action on error", async () => {
    const reset = vi.fn();
    const container = await render(<FlowError reset={reset} />);
    await act(async () => container.querySelector("button")?.click());
    expect(reset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toMatch(
      /Flow failed to render at \d{2}:\d{2} UTC/
    );
  });
});
