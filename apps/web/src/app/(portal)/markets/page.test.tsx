import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRequestPortalSession: vi.fn(),
  headers: vi.fn(async () => new Headers({ cookie: "s=1" })),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("../../../lib/request-portal-session.ts", () => ({
  getRequestPortalSession: mocks.getRequestPortalSession,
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
  OpenbbMarketsSection: () => <div data-openbb="markets" />,
}));

import MarketsPage, { metadata } from "./page.tsx";

afterEach(() => {
  vi.clearAllMocks();
});

const workspaceOrder = (markup: string): string[] =>
  [...markup.matchAll(/data-workspace="([^"]+)"/gu)]
    .map((match) => match[1] ?? "")
    .filter((name) => name !== "markets");

describe("MarketsPage", () => {
  it("renders owner market notes alongside public cards for operators", async () => {
    mocks.getRequestPortalSession.mockResolvedValueOnce({
      isOperator: true,
      role: "admin",
    });
    const markup = renderToStaticMarkup(await MarketsPage());
    expect(metadata).toEqual({ title: "Market context" });
    expect(workspaceOrder(markup)).toEqual([
      "owner-market-notes",
      "breadth-90",
      "macro-reentry",
      "market-readouts",
      "cross-asset",
      "macro-sentiment",
    ]);
    expect(markup).toContain('data-openbb="markets"');
  });

  it("omits owner market notes for guest sessions", async () => {
    mocks.getRequestPortalSession.mockResolvedValueOnce({
      isGuest: true,
      isOperator: false,
      role: "guest",
    });
    const markup = renderToStaticMarkup(await MarketsPage());
    expect(workspaceOrder(markup)).toEqual([
      "breadth-90",
      "macro-reentry",
      "market-readouts",
      "cross-asset",
      "macro-sentiment",
    ]);
    expect(markup).toContain('data-openbb="markets"');
  });
});
