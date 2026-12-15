// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import ValuationScreenError from "./error.tsx";
import ValuationScreenLoading from "./loading.tsx";
import ValuationScreenPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/valuation-screen",
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock(
  "../../../components/portal/valuation-screen-workspace.tsx",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../components/portal/valuation-screen-workspace.tsx")
    >()),
    ValuationScreenWorkspace: () => <div data-workspace="valuation" />,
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
  vi.useRealTimers();
});

const render = async (element: ReactElement) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(element));
  return container;
};

describe("valuation screen route files", () => {
  it("renders the workspace", async () => {
    const container = await render(<ValuationScreenPage />);
    expect(metadata).toEqual({ title: "Valuation screen" });
    expect(container.querySelector("[data-workspace]")).not.toBeNull();
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<ValuationScreenLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading valuation screen"
    );
  });

  it("names the failure time and retries on error", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-15T14:02:30Z") });
    const reset = vi.fn();
    const container = await render(
      <ValuationScreenError error={new Error("boom")} reset={reset} />
    );
    expect(container.textContent).toContain(
      "Valuation screen failed to render at 14:02 UTC"
    );
    await act(async () => container.querySelector("button")?.click());
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
