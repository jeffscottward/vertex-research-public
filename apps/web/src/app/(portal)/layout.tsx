import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { PortalShell } from "../../components/portal-shell.tsx";
import { parseAssistantPanelCookie } from "../../lib/assistant-panel-cookie.ts";
import { portalRoutePathsFor } from "../../lib/navigation.ts";
import { getRequestPortalSession } from "../../lib/request-portal-session.ts";
import { portalSignInHref } from "../../lib/server-session.ts";

export default async function PortalLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie");
  const session = await getRequestPortalSession(
    cookieHeader,
    requestHeaders.get("cf-connecting-ip")
  );

  if (session === null) redirect(portalSignInHref(requestHeaders));

  const isAdmin = session.role === "admin";
  const isGuest = session.isGuest === true || session.role === "guest";
  if (
    process.env["AUTH_SECOND_FACTOR"] !== "off" &&
    !isGuest &&
    (isAdmin || (session.isOperator && session.isAgentViewer !== true)) &&
    (session.factorVerifiedAt === undefined ||
      session.factorVerifiedAt === null)
  ) {
    redirect("/sign-in/passkey");
  }
  const sessionScopeKey = JSON.stringify([
    session.userId,
    session.role,
    session.expiresAt.toISOString(),
  ]);
  return (
    <PortalShell
      availableRoutes={portalRoutePathsFor({
        isAdmin,
        isGuest,
        isOperator: session.isOperator,
      })}
      // The saved assistant panel choice, so the server renders the panel as the browser will.
      initialAssistantPanelOpen={parseAssistantPanelCookie(cookieHeader)}
      isAdmin={isAdmin}
      isGuest={isGuest}
      key={sessionScopeKey}
      sessionScopeKey={sessionScopeKey}
      userName={session.name}
    >
      {children}
    </PortalShell>
  );
}
