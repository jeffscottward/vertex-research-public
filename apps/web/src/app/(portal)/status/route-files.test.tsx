// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import SystemStatusError from "./error.tsx";
import SystemStatusLoading from "./loading.tsx";
import SystemStatusPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/status",
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../../components/portal/system-status-workspace.tsx", () => ({
  SystemStatusWorkspace: () => <div data-workspace="system-status" />,
}));

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];

beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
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

describe("system status route files", () => {
  it("renders the page header and workspace", async () => {
    const container = await render(<SystemStatusPage />);
    expect(metadata).toEqual({ title: "System status" });
    expect(container.querySelector("h1")?.textContent).toBe("System status");
    expect(container.querySelector("[data-workspace]")).not.toBeNull();
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<SystemStatusLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading system status"
    );
  });

  it("renders a retry action on error", async () => {
    const reset = vi.fn();
    const container = await render(<SystemStatusError reset={reset} />);
    await act(async () => container.querySelector("button")?.click());
    expect(reset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain(
      "System status failed to render at"
    );
  });
});
