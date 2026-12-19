// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import DailyRedeploymentPage, { metadata } from "./page.tsx";

vi.mock("../../../components/portal/daily-redeployment-workspace.tsx", () => ({
  DailyRedeploymentWorkspace: () => (
    <div data-testid="redeployment-workspace-stub" />
  ),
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

describe("/redeployment route", () => {
  it("exports metadata title and renders DailyRedeploymentWorkspace", async () => {
    expect(metadata).toEqual({ title: "Daily redeployment" });
    const container = await render(<DailyRedeploymentPage />);
    expect(
      container.querySelector('[data-testid="redeployment-workspace-stub"]')
    ).not.toBeNull();
  });
});
