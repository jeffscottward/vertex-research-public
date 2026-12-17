// @vitest-environment jsdom
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import MarketsError from "./error.tsx";
import MarketsLoading from "./loading.tsx";
import MarketsPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../../components/portal/breadth-90-card.tsx", () => ({
  Breadth90Card: () => <div data-workspace="breadth-90" />,
}));

vi.mock("../../../components/portal/cross-asset-card.tsx", () => ({
  CrossAssetCard: () => <div data-workspace="cross-asset" />,
}));

vi.mock("../../../components/portal/macro-reentry-card.tsx", () => ({
  MacroReentryCard: () => <div data-workspace="macro-reentry" />,
}));

vi.mock("../../../components/portal/macro-sentiment-card.tsx", () => ({
  MacroSentimentCard: () => <div data-workspace="macro-sentiment" />,
}));

vi.mock("../../../components/portal/market-context-page.tsx", () => ({
  MarketContextPage: (props: {
    belowHeader?: ReactNode;
    macroCurves?: ReactNode;
  }) => (
    <div data-workspace="markets">
      {props.belowHeader}
      {props.macroCurves}
    </div>
  ),
}));

vi.mock("../../../components/portal/market-readouts-card.tsx", () => ({
  MarketReadoutsCard: () => <div data-workspace="market-readouts" />,
}));

vi.mock("../../../components/portal/owner-market-notes-card.tsx", () => ({
  OwnerMarketNotesCard: () => <div data-workspace="owner-market-notes" />,
}));

vi.mock("../../../features/openbb/openbb-panels.tsx", () => ({
  OpenbbMarketsSection: (props: { symbol?: string }) => (
    <div data-openbb="markets" data-symbol={props.symbol} />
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

describe("market context route files", () => {
  it("renders the client page, which owns the header and both workspaces", async () => {
    const container = await render(<MarketsPage />);
    expect(metadata).toEqual({ title: "Market context" });
    expect(
      container.querySelector('[data-workspace="markets"]')
    ).not.toBeNull();
    // The slot under the client page's header holds the owner market notes card, then the
    // breadth-90 signal card, the seasonal and volatility readouts card, and the cross-asset
    // readouts card, as direct children (the page spaces its children).
    expect(
      [
        ...container.querySelectorAll<HTMLElement>(
          '[data-workspace="markets"] > [data-workspace]'
        ),
      ].map((child) => child.dataset["workspace"])
    ).toEqual([
      "owner-market-notes",
      "breadth-90",
      "macro-reentry",
      "market-readouts",
      "cross-asset",
      "macro-sentiment",
    ]);
    expect(container.querySelector('[data-openbb="markets"]')).not.toBeNull();
  });

  it("renders an accessible loading state", async () => {
    const container = await render(<MarketsLoading />);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading market context"
    );
  });

  it("renders a retry action on error", async () => {
    const reset = vi.fn();
    const container = await render(<MarketsError reset={reset} />);
    await act(async () => container.querySelector("button")?.click());
    expect(reset).toHaveBeenCalledTimes(1);
    expect(container.textContent).toMatch(
      /Market context failed to render at \d{2}:\d{2} UTC/
    );
  });
});
