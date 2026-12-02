// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import QuantLabError from "./error.tsx";
import QuantLabLoading from "./loading.tsx";
import QuantLabPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../../components/portal/quant-lab-workspace.tsx", () => ({
  QuantLabWorkspace: () => <div data-workspace="quant-lab" />,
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

describe("quant lab route files", () => {
  it("renders the workspace", async () => {
    const container = await render(<QuantLabPage />);
    expect(metadata).toEqual({ title: "Quant lab" });
    expect(
      container.querySelector('[data-workspace="quant-lab"]')
    ).not.toBeNull();
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<QuantLabLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading quant lab"
    );
  });

  it("renders a retry action on error", async () => {
    const reset = vi.fn();
    const container = await render(<QuantLabError reset={reset} />);
    await act(async () => container.querySelector("button")?.click());
    expect(reset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Quant lab failed to render at");
  });
});
