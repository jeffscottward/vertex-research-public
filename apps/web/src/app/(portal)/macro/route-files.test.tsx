// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import MacroDashboardError from "./error.tsx";
import MacroDashboardLoading from "./loading.tsx";
import MacroDashboardPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/macro",
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock(
  "../../../features/economic-dashboard/economic-dashboard-workspace.tsx",
  () => ({
    EconomicDashboardWorkspace: () => (
      <div data-workspace="economic-dashboard" />
    ),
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

describe("macro route files", () => {
  it("renders the client workspace", async () => {
    const container = await render(<MacroDashboardPage />);
    expect(metadata).toEqual({ title: "Economic dashboard" });
    expect(
      container.querySelector('[data-workspace="economic-dashboard"]')
    ).not.toBeNull();
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<MacroDashboardLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading economic dashboard"
    );
  });

  it("renders a recoverable error state", async () => {
    const reset = vi.fn();
    const container = await render(
      <MacroDashboardError error={new Error("boom")} reset={reset} />
    );
    expect(container.textContent).toContain("Economic dashboard");
    expect(container.textContent).toContain("No data was changed.");
  });
});
