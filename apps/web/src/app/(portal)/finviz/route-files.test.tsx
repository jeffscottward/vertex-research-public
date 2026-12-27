// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import FinvizError from "./error.tsx";
import FinvizLoading from "./loading.tsx";
import FinvizPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/finviz",
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock(
  "../../../features/finviz/finviz-workspace.tsx",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../features/finviz/finviz-workspace.tsx")
    >()),
    FinvizWorkspace: ({ initial }: { initial: string }) => (
      <div data-workspace={initial} />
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

describe("Finviz lists route files", () => {
  it("renders the workspace", async () => {
    const container = await render(
      await FinvizPage({ searchParams: Promise.resolve({ view: "new_highs" }) })
    );
    expect(metadata).toEqual({ title: "Finviz lists" });
    expect(
      container.querySelector('[data-workspace="new_highs"]')
    ).not.toBeNull();
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<FinvizLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading Finviz lists"
    );
  });

  it("names the failure time and retries on error", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-15T14:02:30Z") });
    const reset = vi.fn();
    const container = await render(
      <FinvizError error={new Error("boom")} reset={reset} />
    );
    expect(container.textContent).toContain(
      "Finviz lists failed to render at 14:02 UTC"
    );
    await act(async () => container.querySelector("button")?.click());
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
