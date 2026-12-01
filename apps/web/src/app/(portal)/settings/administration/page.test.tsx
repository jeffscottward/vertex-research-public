import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const getRequestPortalSession = vi.fn();

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: "s=1" }),
}));

vi.mock("../../../../lib/request-portal-session.ts", () => ({
  getRequestPortalSession: (...args: unknown[]) =>
    getRequestPortalSession(...args),
}));

vi.mock("../../../../components/admin/admin-users-page-client.tsx", () => ({
  AdminUsersPageClient: () => <div data-testid="admin-users">Users client</div>,
}));

vi.mock("../../../../components/admin/viewer-grants-page-client.tsx", () => ({
  AgentViewerGrantsPageClient: () => (
    <div data-testid="viewer-grants">Viewer grants client</div>
  ),
}));

import AdministrationSettingsPage from "./page.tsx";

describe("AdministrationSettingsPage", () => {
  it("renders AgentViewerGrantsPageClient when the admin is on VERTEX_OPERATOR_EMAILS", async () => {
    getRequestPortalSession.mockResolvedValueOnce({
      role: "admin",
      isOperator: true,
      isOwner: true,
    });
    const html = renderToStaticMarkup(await AdministrationSettingsPage());
    expect(html).toContain("Users client");
    expect(html).toContain("Agent viewer scopes");
    expect(html).toContain("Viewer grants client");
  });

  it("renders an informational operator-required notice when the admin is not an operator", async () => {
    getRequestPortalSession.mockResolvedValueOnce({
      role: "admin",
      isOperator: false,
      isOwner: false,
    });
    const html = renderToStaticMarkup(await AdministrationSettingsPage());
    expect(html).toContain("Users client");
    expect(html).toContain("Operator allow-list required");
    expect(html).not.toContain("Viewer grants client");
  });
  it("renders the informational notice when an admin is marked isOperator via agent-viewer list but not isOwner", async () => {
    getRequestPortalSession.mockResolvedValueOnce({
      role: "admin",
      isOperator: true,
      isOwner: false,
    });
    const html = renderToStaticMarkup(await AdministrationSettingsPage());
    expect(html).toContain("Users client");
    expect(html).toContain("Operator allow-list required");
    expect(html).not.toContain("Viewer grants client");
  });
});
