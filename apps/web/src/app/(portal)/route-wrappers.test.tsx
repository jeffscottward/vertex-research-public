import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The portal route files below only place a workspace under a page header or
// show a loading state. Each workspace has its own tests, so here a stub
// stands in for it and the test checks the route file's own output.
// Hoisted with the mocks below; the stub renders only later, in a test.
const { stub, getRequestPortalSession, headersMock } = vi.hoisted(() => ({
  getRequestPortalSession: vi.fn(),
  headersMock: vi.fn(async () => new Headers()),
  stub: (name: string) => () => <div data-workspace={name} />,
}));

vi.mock("next/headers", () => ({ headers: headersMock }));
vi.mock("../../lib/request-portal-session.ts", () => ({
  getRequestPortalSession,
}));
vi.mock("../../components/portal/agent-api-keys-section.tsx", () => ({
  AgentApiKeysSection: stub("agent-api-keys"),
}));
vi.mock("../../components/portal/agent-model-runs-workspace.tsx", () => ({
  AgentModelRunsWorkspace: stub("agent-model-runs"),
}));
vi.mock("../../components/portal/agent-runs-workspace.tsx", () => ({
  AgentRunsWorkspace: stub("agent-runs"),
}));
vi.mock("../../components/portal/assistant-workspace.tsx", () => ({
  AssistantWorkspace: stub("assistant"),
}));
vi.mock("../../components/portal/charts-workspace.tsx", () => ({
  ChartsWorkspace: (props: { guestMode?: boolean }) => (
    <div
      data-guest-mode={String(props.guestMode === true)}
      data-workspace="charts"
    />
  ),
}));
vi.mock("../../components/portal/connectivity-health-panel.tsx", () => ({
  ConnectivityHealthPanel: stub("connectivity-health"),
}));
vi.mock("../../components/portal/deployments-view.tsx", () => ({
  DeploymentsView: stub("deployments"),
}));
vi.mock("../../components/portal/strategy-validations.tsx", () => ({
  StrategyValidations: stub("strategy-validations"),
}));
vi.mock("../../components/portal/optimizations-workspace.tsx", () => ({
  OptimizationsWorkspace: stub("optimizations"),
}));
vi.mock("../../components/portal/strategy-library-workspace.tsx", () => ({
  StrategyLibraryWorkspace: stub("strategy-library"),
}));
vi.mock("../../features/experience/utilities.tsx", () => ({
  AuditWorkspace: stub("audit"),
  ConnectionsWorkspace: stub("connections"),
}));
vi.mock("../../features/experience/strategies.tsx", () => ({
  StrategiesWorkspace: stub("strategies"),
}));
vi.mock("../../features/experience/today.tsx", () => ({
  TodayWorkspace: stub("today"),
}));

import AgentsPage, { metadata as agentsMetadata } from "./agents/page.tsx";
import AssistantLoading from "./assistant/loading.tsx";
import AssistantPage, {
  metadata as assistantMetadata,
} from "./assistant/page.tsx";
import AuditPage, { metadata as auditMetadata } from "./audit/page.tsx";
import BacktestsLoading from "./backtests/loading.tsx";
import ChartsLoading from "./charts/loading.tsx";
import ChartsPage, { metadata as chartsMetadata } from "./charts/page.tsx";
import ConnectionsPage, {
  metadata as connectionsMetadata,
} from "./connections/page.tsx";
import DeploymentsLoading from "./deployments/loading.tsx";
import DeploymentsPage, {
  metadata as deploymentsMetadata,
} from "./deployments/page.tsx";
import LibraryLoading from "./library/loading.tsx";
import LibraryPage, { metadata as libraryMetadata } from "./library/page.tsx";
import OptimizationsLoading from "./optimizations/loading.tsx";
import OptimizationsPage, {
  metadata as optimizationsMetadata,
} from "./optimizations/page.tsx";
import StrategiesPage, {
  metadata as strategiesMetadata,
} from "./strategies/page.tsx";
import TodayPage, { metadata as todayMetadata } from "./today/page.tsx";
import WatchlistLoading from "./watchlist/loading.tsx";

const html = (Component: ComponentType) => renderToStaticMarkup(<Component />);

const workspaces = (markup: string) =>
  [...markup.matchAll(/data-workspace="([^"]+)"/gu)].map((match) => match[1]);

describe("portal route wrappers", () => {
  it.each([
    [
      AgentsPage,
      agentsMetadata,
      "Agent runs",
      ["agent-runs", "agent-model-runs", "agent-api-keys"],
    ],
    [AssistantPage, assistantMetadata, "Assistant", ["assistant"]],
    [DeploymentsPage, deploymentsMetadata, "Deployments", ["deployments"]],
    [LibraryPage, libraryMetadata, "Strategy library", ["strategy-library"]],
    [
      OptimizationsPage,
      optimizationsMetadata,
      "Optimizations",
      ["optimizations", "strategy-validations"],
    ],
  ] as const)(
    "renders %o with its title as heading and its workspaces in order",
    (Page, metadata, title, expected) => {
      const markup = html(Page);
      expect(metadata).toEqual({ title });
      expect(markup).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`, "u"));
      expect(workspaces(markup)).toEqual(expected);
    }
  );

  it.each([
    [AuditPage, auditMetadata, "Audit", ["audit"]],
    [
      ConnectionsPage,
      connectionsMetadata,
      "Connections",
      ["connections", "connectivity-health"],
    ],
    [StrategiesPage, strategiesMetadata, "Strategy reviews", ["strategies"]],
    [TodayPage, todayMetadata, "Decision inbox", ["today"]],
  ] as const)(
    "renders %o as its workspaces only",
    (Page, metadata, title, expected) => {
      expect(metadata).toEqual({ title });
      expect(workspaces(html(Page))).toEqual(expected);
    }
  );

  it("renders ChartsPage with guestMode based on the request session", async () => {
    expect(chartsMetadata).toEqual({ title: "Charts" });
    getRequestPortalSession.mockResolvedValueOnce({
      isOperator: true,
      role: "admin",
    });
    const operatorMarkup = renderToStaticMarkup(await ChartsPage());
    expect(operatorMarkup).toMatch(/<h1[^>]*>Charts<\/h1>/u);
    expect(operatorMarkup).toContain('data-guest-mode="false"');

    getRequestPortalSession.mockResolvedValueOnce({
      isGuest: true,
      isOperator: false,
      role: "guest",
    });
    const guestMarkup = renderToStaticMarkup(await ChartsPage());
    expect(guestMarkup).toContain('data-guest-mode="true"');
  });

  it("fills the viewport below the header on the assistant page", () => {
    expect(html(AssistantPage)).toContain("data-assistant-page");
  });

  it("links the strategy library to the academy lessons", () => {
    const markup = html(LibraryPage);
    expect(markup).toMatch(/<a[^>]*href="\/academy"/u);
    expect(markup).toContain("Academy lessons");
  });

  it.each([
    [AssistantLoading, "Loading assistant"],
    [BacktestsLoading, "Loading backtests"],
    [ChartsLoading, "Loading charts"],
    [DeploymentsLoading, "Loading deployments"],
    [LibraryLoading, "Loading strategy library"],
    [OptimizationsLoading, "Loading optimizations"],
    [WatchlistLoading, "Loading watchlist"],
  ] as const)(
    "renders %o as a busy status with a screen-reader label",
    (Loading, label) => {
      const markup = html(Loading);
      expect(markup).toMatch(/^<div aria-busy="true"[^>]*role="status"/u);
      expect(markup).toContain(`<span class="sr-only">${label}</span>`);
    }
  );
});
