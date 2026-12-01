import { SectionHeader } from "@darkfactory/ui";
import { headers } from "next/headers";

import { AdminUsersPageClient } from "../../../../components/admin/admin-users-page-client.tsx";
import { AgentViewerGrantsPageClient } from "../../../../components/admin/viewer-grants-page-client.tsx";
import { InlineNotice } from "../../../../components/inline-notice.tsx";
import { getRequestPortalSession } from "../../../../lib/request-portal-session.ts";

export default async function AdministrationSettingsPage() {
  const requestHeaders = await headers();
  const session = await getRequestPortalSession(
    requestHeaders.get("cookie"),
    requestHeaders.get("cf-connecting-ip")
  );
  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <SectionHeader title="Users" />
        <AdminUsersPageClient />
      </div>
      <div className="space-y-4">
        <SectionHeader title="Agent viewer scopes" />
        {session?.isOperator === true ? (
          <AgentViewerGrantsPageClient />
        ) : (
          <InlineNotice
            message="Only administrators listed in VERTEX_OPERATOR_EMAILS can inspect or change read-only agent viewer scope grants."
            title="Operator allow-list required"
          />
        )}
      </div>
    </div>
  );
}
